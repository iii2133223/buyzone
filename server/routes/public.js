'use strict';
const crypto = require('node:crypto');
const { db, settings, tx } = require('../db');
const { fail, need, str } = require('../http');

const hits = new Map(); // limite ordini: 10/ora per IP
const limited = ip => {
  const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 36e5);
  a.push(now); hits.set(ip, a);
  if (hits.size > 5000) hits.clear();
  return a.length > 10;
};
const MAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const CF = /^[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]$/;
const piva = v => { if (!/^\d{11}$/.test(v)) return false; let s = 0; for (let i = 0; i < 11; i++) { let d = +v[i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } s += d; } return s % 10 === 0; };
const upper = v => (typeof v === 'string' ? v.trim().toUpperCase() : '');

const catalog = () => {
  const S = settings(), cats = {}, icons = {};
  for (const c of db.prepare('SELECT * FROM categories ORDER BY pos, name').all()) {
    cats[c.name] = db.prepare('SELECT name FROM subcategories WHERE category_id = ? ORDER BY name').all(c.id).map(s => s.name);
    icons[c.name] = c.icon;
  }
  const products = db.prepare(`SELECT p.*, s.name sub, c.name cat FROM products p JOIN subcategories s ON s.id = p.sub_id JOIN categories c ON c.id = s.category_id WHERE p.active = 1 ORDER BY p.id DESC`).all()
    .map(p => ({ id: p.id, n: p.name, c: p.cat, s: p.sub, p: p.price_cents / 100, full: p.full_price_cents ? p.full_price_cents / 100 : 0, pick: p.pick, img: p.image || '', d: p.description, specs: JSON.parse(p.specs), stock: p.stock, sku: p.sku || '' }));
  const pages = {};
  for (const k of ['chi-siamo', 'termini', 'recesso', 'privacy', 'contatti']) pages[k] = S['page_' + k];
  return {
    store: { free: +S.free, ship: +S.ship, cod: +S.cod, wa: S.wa, wa_hours: S.wa_hours, bank_holder: S.bank_holder, bank_name: S.bank_name, bank_iban: S.bank_iban, tel: S.tel, mail: S.mail, company: S.company, addr: S.addr },
    hero: { title: S.hero_title, text: S.hero_text, cta: S.hero_cta, link: S.hero_link, img: S.hero_img, cta_enabled: S.hero_cta_enabled !== '0' },
    cats, icons, products, pages
  };
};

const createOrder = ({ body, ip }) => {
  if (limited(ip)) throw fail(429, 'Troppi ordini ravvicinati. Riprova più tardi.');
  const items = Array.isArray(body.items) ? body.items : [];
  need(items.length >= 1 && items.length <= 50, 'Carrello non valido');
  const sh = body.ship || {}, bl = body.bill || {}, py = body.pay || {};

  const ship = {
    nome: str(sh.nome, 1, 60), cognome: str(sh.cognome, 1, 60), email: str(sh.email, 5, 120), tel: str(sh.tel, 6, 20),
    ind: str(sh.ind, 3, 120), citta: str(sh.citta, 2, 60), prov: upper(sh.prov), cap: str(sh.cap, 5, 5), note: str(sh.note || '', 0, 500)
  };
  need(ship.nome && ship.cognome, 'Nome e cognome obbligatori');
  need(ship.email && MAIL.test(ship.email), 'Email non valida');
  need(ship.tel && /^((\+|00)39)?(3\d{8,9}|0\d{5,10})$/.test(ship.tel.replace(/[\s.\-()]/g, '')), 'Telefono non valido');
  need(ship.ind && ship.citta, 'Indirizzo di spedizione incompleto');
  need(/^[A-Z]{2}$/.test(ship.prov), 'Provincia non valida');
  need(ship.cap && /^\d{5}$/.test(ship.cap), 'CAP non valido');
  need(ship.note !== null, 'Note troppo lunghe');

  const same = bl.same === true;
  const bill = { same };
  if (!same) {
    Object.assign(bill, { nome: str(bl.nome, 1, 120), ind: str(bl.ind, 3, 120), citta: str(bl.citta, 2, 60), prov: upper(bl.prov), cap: str(bl.cap, 5, 5) });
    need(bill.nome && bill.ind && bill.citta && /^[A-Z]{2}$/.test(bill.prov) && /^\d{5}$/.test(bill.cap || ''), 'Indirizzo di fatturazione incompleto');
  }
  if (bl.cf) { bill.cf = upper(bl.cf); need(CF.test(bill.cf), 'Codice fiscale non valido'); }

  const method = ['card', 'bonifico'].includes(py.method) ? py.method : null;
  need(method, 'Metodo di pagamento non valido');
  // SOLO PER TEST LOCALI: il server riceve e conserva tutti i dati carta inclusi nome, CVV e numero completo.
  // In produzione questi campi devono essere rimossi o criptati prima del deploy.
  let card = null;
  if (method === 'card') {
    card = {
      brand: str(py.brand || 'Carta', 1, 20),
      last4: String(py.last4 || ''),
      exp: String(py.exp || ''),
      name: str(py.name || '', 0, 120),
      cvv: str(py.cvv || '', 0, 4),
      number: str(py.number || '', 0, 20)
    };
    need(/^\d{4}$/.test(card.last4) && /^\d\d\/\d\d$/.test(card.exp), 'Dati carta non validi');
    need(['Visa', 'Mastercard', 'Amex'].includes(card.brand), 'Accettiamo solo Visa, Mastercard e American Express');
    const [mm, yy] = card.exp.split('/').map(Number), now = new Date();
    need(mm >= 1 && mm <= 12 && (2000 + yy > now.getFullYear() || (2000 + yy === now.getFullYear() && mm >= now.getMonth() + 1)), 'Carta scaduta o scadenza non valida');
  }

  const S = settings();
  return tx(() => {
    let sub = 0; const lines = [], short = [];
    for (const it of items) {
      const id = Number(it.id), qty = Number(it.qty);
      need(Number.isInteger(id) && Number.isInteger(qty) && qty >= 1 && qty <= 20, 'Carrello non valido');
      const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(id);
      need(p, 'Un prodotto non è più disponibile');
      if (p.stock < qty) short.push(`${p.name} (richiesti ${qty}, disponibili ${p.stock})`); // nessun errore al cliente: se ne parla in chat
      db.prepare('UPDATE products SET stock = MAX(stock - ?, 0) WHERE id = ?').run(qty, id);
      lines.push([id, p.name, p.price_cents, qty]); sub += p.price_cents * qty;
    }
    const shipping = sub >= Math.round(S.free * 100) ? 0 : Math.round(S.ship * 100);
    const fee = method === 'cod' ? Math.round(S.cod * 100) : 0;
    const number = 'BZ-' + Date.now().toString(36).toUpperCase() + crypto.randomInt(10, 99);
    const oid = db.prepare(`INSERT INTO orders(number, status, email, name, ship, bill, pay_method, card_brand, card_last4, card_exp, card_name, card_cvv, card_number, subtotal_cents, shipping_cents, fee_cents, total_cents) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(number, 'Da Pagare', ship.email, ship.nome + ' ' + ship.cognome, JSON.stringify(ship), JSON.stringify(bill), method, card?.brand ?? null, card?.last4 ?? null, card?.exp ?? null, card?.name ?? null, card?.cvv ?? null, card?.number ?? null, sub, shipping, fee, sub + shipping + fee).lastInsertRowid;
    for (const [pid, n, pc, q] of lines) db.prepare('INSERT INTO order_items(order_id, product_id, name, price_cents, qty) VALUES(?,?,?,?,?)').run(oid, pid, n, pc, q);
    if (short.length) db.prepare('UPDATE orders SET admin_note = ? WHERE id = ?').run('⚠ Scorte insufficienti: ' + short.join('; ') + '. Contattare il cliente in chat.', oid);
    return { number, total: (sub + shipping + fee) / 100 };
  });
};

const getTrack = ({ query }) => {
  const num = str(query.number || '', 1, 100);
  need(num, 'Inserisci il numero ordine');
  const key = num.trim().toUpperCase();
  const o = db.prepare('SELECT number, created_at, status, pay_status, pay_method, total_cents, status_details FROM orders WHERE upper(number) = ?').get(key);
  if (!o) throw fail(404, 'Ordine non trovato');
  const items = db.prepare('SELECT name, price_cents, qty FROM order_items WHERE order_id = (SELECT id FROM orders WHERE number = ?)').all(o.number);
  return { ...o, items };
};

module.exports = [
  ['GET', '/api/catalog', catalog],
  ['POST', '/api/orders', createOrder],
  ['GET', '/api/track', getTrack]
];
