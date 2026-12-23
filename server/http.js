'use strict';
const crypto = require('node:crypto');
const PROD = process.env.NODE_ENV === 'production';
const TRUST = process.env.TRUST_PROXY === 'true';
const SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : PROD;

const fail = (status, message) => Object.assign(new Error(message), { status });
const ip = req => (TRUST ? (req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '';
const send = (res, code, body) => {
  const obj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': obj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8' });
  res.end(obj ? JSON.stringify(body) : body);
};
const readJson = (req, max) => new Promise((ok, no) => {
  let n = 0; const c = [];
  req.on('data', d => { n += d.length; if (n > max) { no(fail(413, 'Richiesta troppo grande')); req.destroy(); } else c.push(d); });
  req.on('end', () => { try { ok(JSON.parse(Buffer.concat(c).toString() || '{}')); } catch { no(fail(400, 'JSON non valido')); } });
  req.on('error', no);
});
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; }));
const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const str = (v, min, max) => { if (typeof v !== 'string') return null; v = v.trim(); return v.length >= min && v.length <= max ? v : null; };
const need = (ok, msg) => { if (!ok) throw fail(400, msg); };
module.exports = { PROD, TRUST, SECURE, fail, ip, send, readJson, cookies, same, str, need };
