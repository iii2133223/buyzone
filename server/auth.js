'use strict';
const crypto = require('node:crypto');
const { db } = require('./db');

// --- Password: scrypt (N=32768) con salt casuale
const sc = (p, s) => new Promise((ok, no) => crypto.scrypt(p, s, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(k))));
const hash = async p => { const s = crypto.randomBytes(16); return 'scrypt$' + s.toString('base64') + '$' + (await sc(p, s)).toString('base64'); };
const verify = async (p, h) => { const [, s, k] = h.split('$'); const a = await sc(p, Buffer.from(s, 'base64')); const b = Buffer.from(k, 'base64'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
let dummy; const dummyHash = async () => (dummy ||= await hash('password-fittizia'));

// --- Sessioni: token casuale nel cookie, nel DB solo lo SHA-256
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const IDLE = 30 * 60e3, MAX = 8 * 3600e3;
const newSession = adminId => {
  const t = crypto.randomBytes(32).toString('base64url'), csrf = crypto.randomBytes(24).toString('base64url'), n = Date.now();
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?)').run(sha(t), adminId, csrf, n, n);
  return { t, csrf };
};
const getSession = t => {
  if (!t) return null;
  const s = db.prepare('SELECT s.*, a.username, a.totp_enabled FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.id = ?').get(sha(t));
  if (!s) return null;
  const n = Date.now();
  if (n - s.seen > IDLE || n - s.created > MAX) { db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id); return null; }
  db.prepare('UPDATE sessions SET seen = ? WHERE id = ?').run(n, s.id);
  return s;
};
const endSession = t => db.prepare('DELETE FROM sessions WHERE id = ?').run(sha(t));

// --- 2FA TOTP (RFC 6238), compatibile con Google Authenticator, Authy, 1Password...
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32e = b => { let bits = '', o = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) o += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return o; };
const b32d = s => { let bits = ''; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const o = []; for (let i = 0; i + 8 <= bits.length; i += 8) o.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(o); };
const hotp = (k, c) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(c)); const h = crypto.createHmac('sha1', k).update(b).digest(); const o = h[19] & 15; return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0'); };
const newSecret = () => b32e(crypto.randomBytes(20));
const totpOk = (secret, code) => { if (!/^\d{6}$/.test(code || '')) return false; const k = b32d(secret), c = Math.floor(Date.now() / 30000); return [-1, 0, 1].some(d => crypto.timingSafeEqual(Buffer.from(hotp(k, c + d)), Buffer.from(code))); };

// --- Limite tentativi: 10 errori/15 min per IP, 5 errori/15 min per nome utente
const tooMany = (ip, u) => {
  const since = Date.now() - 15 * 60e3;
  const a = db.prepare('SELECT COUNT(*) n FROM login_log WHERE ok = 0 AND ts > ? AND ip = ?').get(since, ip).n;
  const b = db.prepare('SELECT COUNT(*) n FROM login_log WHERE ok = 0 AND ts > ? AND username = ?').get(since, u).n;
  return a >= 10 || b >= 5;
};
const logLogin = (ip, u, ok) => db.prepare('INSERT INTO login_log(ts, ip, username, ok) VALUES(?,?,?,?)').run(Date.now(), ip, u.slice(0, 60), ok ? 1 : 0);
module.exports = { hash, verify, dummyHash, newSession, getSession, endSession, newSecret, totpOk, tooMany, logLogin };
