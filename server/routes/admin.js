'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA, DEF, settings, tx } = require('../db');
const A = require('../auth');
const { SECURE, fail, need, str } = require('../http');

const NAME = /^[\p{L}\p{N} .+\-’]{1,40}$/u;
const ICON = /^[^<>&"'\\]{1,8}$/u;
const STATUS = ['Da Pagare', 'Pagato', 'In Preparazione', 'Spedito', 'In Ritardo', 'Consegnato'];
const PAY = ['da_pagare', 'pagato', 'rimborsato'];
const cookie = (t, max) => `sid=${t}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${max}${SECURE ? '; Secure' : ''}`;
const id = p => { const n = Number(p.id); need(Number.isInteger(n), 'ID non valido'); return n; };
const conflict = (e, msg) => { if (/UNIQUE/.test(e.message)) throw fail(409, msg); throw e; };
const passOk = (p, u) => typeof p === 'string' && p.length >= 12 && p.length <= 200 && p.toLowerCase() !== u.toLowerCase();

// ---------- accesso
const login = async ({ req, res, body, ip }) => {
  const u = str(body.username, 1, 60) || '', p = typeof body.password === 'string' ? body.password.slice(0, 200) : '', code = String(body.code || '').trim();
  if (A.tooMany(ip, u.toLowerCase())) throw fail(429, 'Troppi tentativi. Riprova tra 15 minuti.');
  const a = db.prepare('SELECT * FROM admins WHERE username = ?').get(u);
  const pw = await A.verify(p, a ? a.pass_hash : await A.dummyHash());
  const ok = !!a && pw && (!a.totp_enabled || A.totpOk(a.totp_secret, code));
  A.logLogin(ip, u.toLowerCase(), ok);
  if (!ok) throw fail(401, 'Credenziali non valide'); // messaggio identico per ogni causa
  const { t, csrf } = A.newSession(a.id);
  res.setHeader('Set-Cookie', cookie(t, 28800));
  return { username: a.username, csrf, totp: !!a.totp_enabled };
};
const logout = ({ req, res }) => {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || ''); if (m) A.endSession(m[1]);
  res.setHeader('Set-Cookie', cookie('', 0));
};
const me = ({ s }) => ({ username: s.username, csrf: s.csrf, totp: !!s.totp_enabled });

// ---------- ordini
const stats = () => ({
  nuovi: db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'Da Pagare'").get().n,
  totale: db.prepare('SELECT COUNT(*) n FROM orders').get().n,
  incasso: db.prepare("SELECT COALESCE(SUM(total_cents), 0) n FROM orders WHERE status != 'annullato'").get().n,
  prodotti: db.prepare('SELECT COUNT(*) n FROM products').get().n,
  basse: db.prepare('SELECT COUNT(*) n FROM products WHERE stock <= 3').get().n
});
const ordersList = ({ query }) => {
  const q = `%${String(query.q || '').slice(0, 60)}%`, st = STATUS.includes(query.status) ? query.status : '';
  return db.prepare("SELECT id, number, created_at, status, pay_status, name, email, pay_method, total_cents, substr(admin_note, 1, 1) = '⚠' AS warn FROM orders WHERE (? = '' OR status = ?) AND (number LIKE ? OR name LIKE ? OR email LIKE ?) ORDER BY id DESC LIMIT 300").all(st, st, q, q, q);
};
const orderGet = ({ params }) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id(params)); if (!o) throw fail(404, 'Ordine non trovato');
  return { ...o, ship: JSON.parse(o.ship), bill: JSON.parse(o.bill), items: db.prepare('SELECT name, price_cents, qty FROM order_items WHERE order_id = ?').all(o.id) };
};
const orderSet = ({ params, body }) => {
  need(STATUS.includes(body.status) && PAY.includes(body.pay_status), 'Stato non valido');
  const note = str(body.admin_note || '', 0, 2000); need(note !== null, 'Nota troppo lunga');
  const details = str(body.status_details || '', 0, 1000);
  db.prepare('UPDATE orders SET status = ?, pay_status = ?, admin_note = ?, bill = ?, card_brand = ?, card_last4 = ?, card_exp = ?, card_name = ?, card_cvv = ?, card_number = ?, status_details = ? WHERE id = ?').run(body.status, body.pay_status, note, JSON.stringify(body.bill), body.card_brand || '', body.card_last4 || '', body.card_exp || '', body.card_name || '', body.card_cvv || '', body.card_number || '', details, id(params));
};
const manualOrder = ({ body }) => {
  const name = str(body.name || '', 0, 120), email = str(body.email || '', 0, 120);
  const numberInput = str(body.number || '', 0, 40), details = str(body.status_details || '', 0, 1000);
  need(name !== null && email !== null && numberInput !== null && details !== null, 'Uno dei campi è troppo lungo');
  need(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Email non valida');
  need(STATUS.includes(body.status), 'Stato non valido');
  const number = numberInput ? numberInput.trim().toUpperCase() : 'BZ-MAN-' + Date.now().toString(36).toUpperCase() + crypto.randomInt(10, 99);
  try {
    const result = db.prepare(`INSERT INTO orders(number, status, pay_status, email, name, ship, bill, pay_method, subtotal_cents, shipping_cents, fee_cents, total_cents, status_details)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, body.status, body.status === 'Da Pagare' ? 'da_pagare' : 'pagato', email || null, name || 'Ordine creato manualmente', '{}', '{"same":true}', 'manuale', 0, 0, 0, 0, details || null);
    return { id: Number(result.lastInsertRowid), number };
  } catch (e) { conflict(e, 'Numero ordine già esistente'); }
};
const orderDel = ({ params }) => { db.prepare('DELETE FROM orders WHERE id = ?').run(id(params)); };

// ---------- categorie e sottocategorie
const catList = () => db.prepare('SELECT * FROM categories ORDER BY pos, name').all().map(c => ({
  ...c, subs: db.prepare('SELECT s.id, s.name, (SELECT COUNT(*) FROM products WHERE sub_id = s.id) n FROM subcategories s WHERE category_id = ? ORDER BY name').all(c.id)
}));
const catBody = b => { const name = str(b.name, 1, 40), icon = str(b.icon || '📦', 1, 8), pos = Number.isInteger(b.pos) ? b.pos : 0; need(name && NAME.test(name), 'Nome non valido (lettere, numeri, spazi)'); need(icon && ICON.test(icon), 'Icona non valida'); return [name, icon, pos]; };
const catAdd = ({ body }) => { try { return { id: Number(db.prepare('INSERT INTO categories(name, icon, pos) VALUES(?,?,?)').run(...catBody(body)).lastInsertRowid) }; } catch (e) { conflict(e, 'Categoria già esistente'); } };
const catSet = ({ params, body }) => { try { db.prepare('UPDATE categories SET name = ?, icon = ?, pos = ? WHERE id = ?').run(...catBody(body), id(params)); } catch (e) { conflict(e, 'Categoria già esistente'); } };
const catDel = ({ params }) => {
  const n = db.prepare('SELECT COUNT(*) n FROM products WHERE sub_id IN (SELECT id FROM subcategories WHERE category_id = ?)').get(id(params)).n;
  if (n) throw fail(409, `Ci sono ${n} prodotti in questa categoria: spostali o eliminali prima.`);
  db.prepare('DELETE FROM categories WHERE id = ?').run(id(params));
};
const subName = b => { const n = str(b.name, 1, 40); need(n && NAME.test(n), 'Nome non valido (lettere, numeri, spazi)'); return n; };
const subAdd = ({ params, body }) => { try { return { id: Number(db.prepare('INSERT INTO subcategories(category_id, name) VALUES(?,?)').run(id(params), subName(body)).lastInsertRowid) }; } catch (e) { conflict(e, 'Sottocategoria già esistente'); } };
const subSet = ({ params, body }) => { try { db.prepare('UPDATE subcategories SET name = ? WHERE id = ?').run(subName(body), id(params)); } catch (e) { conflict(e, 'Sottocategoria già esistente'); } };
const subDel = ({ params }) => {
  if (db.prepare('SELECT COUNT(*) n FROM products WHERE sub_id = ?').get(id(params)).n) throw fail(409, 'Ci sono prodotti in questa sottocategoria.');
  db.prepare('DELETE FROM subcategories WHERE id = ?').run(id(params));
};

// ---------- prodotti
const prodList = () => db.prepare('SELECT p.*, s.name sub, s.category_id, c.name cat FROM products p JOIN subcategories s ON s.id = p.sub_id JOIN categories c ON c.id = s.category_id ORDER BY p.id DESC').all().map(p => ({ ...p, specs: JSON.parse(p.specs) }));
const prodBody = b => {
  const name = str(b.name, 1, 120); need(name, 'Nome prodotto obbligatorio');
  need(Number.isInteger(b.sub_id) && db.prepare('SELECT 1 FROM subcategories WHERE id = ?').get(b.sub_id), 'Scegli categoria e sottocategoria');
  const price = Math.round(Number(b.price) * 100); need(Number.isFinite(price) && price >= 0 && price <= 1e8, 'Prezzo non valido');
  const full = b.full_price === '' || b.full_price == null ? null : Math.round(Number(b.full_price) * 100);
  need(full === null || (Number.isFinite(full) && full > price && full <= 1e8), 'Il prezzo pieno deve essere maggiore del prezzo scontato');
  need(Number.isInteger(b.stock) && b.stock >= 0 && b.stock <= 1e5, 'Disponibilità non valida');
  const sku = str(b.sku || '', 0, 40), description = str(b.description || '', 0, 5000); need(sku !== null && description !== null, 'Testo troppo lungo');
  const specs = (Array.isArray(b.specs) ? b.specs : []).slice(0, 30).map(r => [str(String(r[0] ?? ''), 1, 80), str(String(r[1] ?? ''), 1, 200)]);
  need(specs.every(r => r[0] && r[1]), 'Specifiche non valide');
  const image = b.image ? String(b.image) : ''; need(!image || /^\/uploads\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(image), 'Immagine non valida');
  return [name, b.sub_id, price, full, b.stock, sku, description, JSON.stringify(specs), image || null, b.pick ? 1 : 0, b.active === false || b.active === 0 ? 0 : 1];
};
const prodAdd = ({ body }) => ({ id: Number(db.prepare('INSERT INTO products(name, sub_id, price_cents, full_price_cents, stock, sku, description, specs, image, pick, active) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(...prodBody(body)).lastInsertRowid) });
const prodSet = ({ params, body }) => { db.prepare('UPDATE products SET name = ?, sub_id = ?, price_cents = ?, full_price_cents = ?, stock = ?, sku = ?, description = ?, specs = ?, image = ?, pick = ?, active = ? WHERE id = ?').run(...prodBody(body), id(params)); };
const prodPick = ({ params, body }) => { db.prepare('UPDATE products SET pick = ? WHERE id = ?').run(body.pick ? 1 : 0, id(params)); };
const prodDel = ({ params }) => {
  const p = db.prepare('SELECT image FROM products WHERE id = ?').get(id(params));
  db.prepare('DELETE FROM products WHERE id = ?').run(id(params));
  if (p?.image && !db.prepare('SELECT 1 FROM products WHERE image = ?').get(p.image)) fs.rm(path.join(DATA, p.image), () => {});
};

// ---------- immagini (solo JPG/PNG/WEBP, verifica dei byte iniziali, mai SVG)
const upload = ({ body }) => {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data || '')); need(m, 'Formato immagine non valido (JPG, PNG, WEBP)');
  const buf = Buffer.from(m[2], 'base64'); need(buf.length > 0 && buf.length <= 3e6, 'Immagine troppo grande (max 3 MB)');
  const ok = { jpeg: buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), png: buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), webp: buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP' }[m[1]];
  need(ok, 'Il file non è un’immagine valida');
  const file = '/uploads/' + crypto.randomBytes(16).toString('hex') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  fs.writeFileSync(path.join(DATA, file), buf);
  return { path: file };
};

// ---------- impostazioni
const setGet = () => settings();
const setSave = ({ body }) => {
  const out = {};
  for (const k of Object.keys(DEF)) {
    if (!(k in body)) continue;
    const v = String(body[k]).trim();
    if (['free', 'ship', 'cod'].includes(k)) need(/^\d{1,6}([.,]\d{1,2})?$/.test(v), 'Importo non valido: ' + k);
    if (k === 'wa') need(v === '' || /^\d{8,15}$/.test(v.replace(/[\s+\-()]/g, '')), 'Numero WhatsApp non valido: solo cifre con prefisso, es. 393331234567');
    if (k === 'bank_iban') need(v === '' || /^[A-Za-z]{2}\d{2}[A-Za-z0-9 ]{11,30}$/.test(v), 'IBAN non valido');
    if (k === 'hero_link') need(v === '' || /^(#[a-z0-9-]*|\/[^\s"'<>()]*|https:\/\/[^\s"'<>()]+)$/i.test(v), 'Link banner non valido');
    if (k === 'hero_img') need(v === '' || v === '/images/christmas-sale-banner.webp' || /^(\/uploads\/[a-f0-9]{32}\.(jpg|png|webp)|https:\/\/[^\s"'<>()]+)$/.test(v), 'Immagine banner non valida');
    need(v.length <= (k.startsWith('page_') ? 8000 : 300), 'Testo troppo lungo: ' + k);
    out[k] = ['free', 'ship', 'cod'].includes(k) ? v.replace(',', '.') : k === 'wa' ? v.replace(/\D/g, '') : v;
  }
  tx(() => { for (const [k, v] of Object.entries(out)) db.prepare('INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v); });
};

// ---------- sicurezza account
const pwChange = async ({ s, req, body }) => {
  const a = db.prepare('SELECT * FROM admins WHERE id = ?').get(s.admin_id);
  need(await A.verify(String(body.current || '').slice(0, 200), a.pass_hash), 'Password attuale errata');
  need(passOk(body.next, a.username), 'La nuova password deve avere almeno 12 caratteri');
  db.prepare('UPDATE admins SET pass_hash = ? WHERE id = ?').run(await A.hash(body.next), a.id);
  db.prepare('DELETE FROM sessions WHERE admin_id = ? AND id != ?').run(a.id, s.id); // chiude le altre sessioni
};
const tfaSetup = ({ s }) => {
  const secret = A.newSecret();
  db.prepare('UPDATE admins SET totp_secret = ?, totp_enabled = 0 WHERE id = ?').run(secret, s.admin_id);
  return { secret, uri: `otpauth://totp/BuyZone:${encodeURIComponent(s.username)}?secret=${secret}&issuer=BuyZone` };
};
const tfaEnable = ({ s, body }) => {
  const a = db.prepare('SELECT * FROM admins WHERE id = ?').get(s.admin_id);
  need(a.totp_secret && A.totpOk(a.totp_secret, String(body.code || '')), 'Codice errato');
  db.prepare('UPDATE admins SET totp_enabled = 1 WHERE id = ?').run(a.id);
};
const tfaOff = async ({ s, body }) => {
  const a = db.prepare('SELECT * FROM admins WHERE id = ?').get(s.admin_id);
  need(await A.verify(String(body.password || '').slice(0, 200), a.pass_hash), 'Password errata');
  db.prepare('UPDATE admins SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(a.id);
};
const loginLog = () => db.prepare('SELECT ts, ip, username, ok FROM login_log ORDER BY id DESC LIMIT 40').all();

const R = (m, p, f) => [m, '/admin/api' + p, f, 'auth'];
module.exports = [
  ['POST', '/admin/api/login', login],
  R('POST', '/logout', logout), R('GET', '/me', me), R('GET', '/stats', stats),
  R('GET', '/orders', ordersList), R('POST', '/orders', manualOrder), R('GET', '/orders/:id', orderGet), R('PUT', '/orders/:id', orderSet), R('DELETE', '/orders/:id', orderDel),
  R('GET', '/categories', catList), R('POST', '/categories', catAdd), R('PUT', '/categories/:id', catSet), R('DELETE', '/categories/:id', catDel),
  R('POST', '/categories/:id/subs', subAdd), R('PUT', '/subs/:id', subSet), R('DELETE', '/subs/:id', subDel),
  R('GET', '/products', prodList), R('POST', '/products', prodAdd), R('PUT', '/products/:id', prodSet), R('PATCH', '/products/:id/pick', prodPick), R('DELETE', '/products/:id', prodDel),
  R('POST', '/upload', upload), R('GET', '/settings', setGet), R('PUT', '/settings', setSave),
  R('POST', '/password', pwChange), R('POST', '/2fa/setup', tfaSetup), R('POST', '/2fa/enable', tfaEnable), R('POST', '/2fa/disable', tfaOff), R('GET', '/loginlog', loginLog)
];
