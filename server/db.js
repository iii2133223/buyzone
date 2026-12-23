'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA, 'uploads'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'shop.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, icon TEXT NOT NULL DEFAULT '📦', pos INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS subcategories(id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE, name TEXT NOT NULL, UNIQUE(category_id, name));
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, name TEXT NOT NULL, sub_id INTEGER NOT NULL REFERENCES subcategories(id), price_cents INTEGER NOT NULL, stock INTEGER NOT NULL DEFAULT 0, sku TEXT, description TEXT NOT NULL DEFAULT '', specs TEXT NOT NULL DEFAULT '[]', image TEXT, pick INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, status TEXT NOT NULL DEFAULT 'Da Pagare', pay_status TEXT NOT NULL DEFAULT 'da_pagare', email TEXT, name TEXT, ship TEXT NOT NULL, bill TEXT NOT NULL, pay_method TEXT, card_brand TEXT, card_last4 TEXT, card_exp TEXT, subtotal_cents INTEGER, shipping_cents INTEGER, fee_cents INTEGER, total_cents INTEGER, admin_note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, product_id INTEGER, name TEXT, price_cents INTEGER, qty INTEGER);
CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, pass_hash TEXT NOT NULL, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE, csrf TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_log(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, ip TEXT, username TEXT, ok INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);

if (!db.prepare("SELECT 1 FROM pragma_table_info('products') WHERE name = 'full_price_cents'").get()) db.exec('ALTER TABLE products ADD COLUMN full_price_cents INTEGER');
if (!db.prepare("SELECT 1 FROM pragma_table_info('orders') WHERE name = 'card_name'").get()) db.exec('ALTER TABLE orders ADD COLUMN card_name TEXT');
if (!db.prepare("SELECT 1 FROM pragma_table_info('orders') WHERE name = 'card_cvv'").get()) db.exec('ALTER TABLE orders ADD COLUMN card_cvv TEXT');
if (!db.prepare("SELECT 1 FROM pragma_table_info('orders') WHERE name = 'card_number'").get()) db.exec('ALTER TABLE orders ADD COLUMN card_number TEXT');
if (!db.prepare("SELECT 1 FROM pragma_table_info('orders') WHERE name = 'tracking_number'").get()) db.exec('ALTER TABLE orders ADD COLUMN tracking_number TEXT');
if (!db.prepare("SELECT 1 FROM pragma_table_info('orders') WHERE name = 'status_details'").get()) db.exec('ALTER TABLE orders ADD COLUMN status_details TEXT');
// Converte gli stati usati dalle prime versioni del negozio nei sei stati mostrati al cliente.
db.exec(`UPDATE orders SET status = CASE status
  WHEN 'nuovo' THEN 'Da Pagare'
  WHEN 'in_lavorazione' THEN 'In Preparazione'
  WHEN 'spedito' THEN 'Spedito'
  WHEN 'completato' THEN 'Consegnato'
  WHEN 'annullato' THEN 'In Ritardo'
  WHEN 'da_pagare' THEN 'Da Pagare'
  WHEN 'pagato' THEN 'Pagato'
  WHEN 'in_preparazione' THEN 'In Preparazione'
  WHEN 'spedito_admin' THEN 'Spedito'
  WHEN 'in_ritardo' THEN 'In Ritardo'
  WHEN 'consegnato' THEN 'Consegnato'
  ELSE status END`);

const DEF = {
  free: '149.99', ship: '5.90', cod: '2.00', wa: '393333333333', wa_hours: 'Scrivici su WhatsApp, rispondiamo dal lunedì al venerdì, 9:00–18:00.', bank_holder: 'Ragione Sociale S.r.l.', bank_name: 'Nome della banca', bank_iban: 'IT60X0542811101000000123456', company: 'Ragione Sociale S.r.l.', tel: '', mail: '', addr: '',
  hero_title: 'Sconti di Natale', hero_text: 'Idee regalo e offerte speciali su tecnologia e accessori.',
  hero_cta: 'Scopri le offerte', hero_link: '#home', hero_img: '/images/christmas-sale-banner.webp', hero_cta_enabled: '1',
  'page_chi-siamo': 'Scrivi qui la storia del tuo negozio.', page_termini: 'Inserisci qui le condizioni generali di vendita.',
  'page_recesso': 'Hai 14 giorni dalla consegna per recedere senza dover indicare un motivo.', page_privacy: 'Inserisci qui l’informativa privacy (GDPR).',
  'page_contatti': 'Scrivici o chiamaci.'
};
const settings = () => { const s = { ...DEF }; for (const r of db.prepare('SELECT key, value FROM settings').all()) if (r.key in DEF) s[r.key] = r.value; if (!s.wa) s.wa = DEF.wa; return s; };
const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

if (!db.prepare('SELECT 1 FROM categories LIMIT 1').get()) {
  tx(() => {
    const seed = { Telefoni: ['📱', ['Samsung', 'Apple', 'Xiaomi']], Televisori: ['📺', ['Samsung', 'LG', 'Sony']], Aspirapolveri: ['🧹', ['Robot', 'Senza fili']], Informatica: ['💻', ['Processori', 'Schede video', 'RAM', 'SSD']], Console: ['🎮', ['PlayStation', 'Xbox', 'Nintendo']] };
    let pos = 0;
    for (const [n, [icon, subs]] of Object.entries(seed)) {
      const id = db.prepare('INSERT INTO categories(name, icon, pos) VALUES(?,?,?)').run(n, icon, pos++).lastInsertRowid;
      for (const s of subs) db.prepare('INSERT INTO subcategories(category_id, name) VALUES(?,?)').run(id, s);
    }
  });
}
db.prepare('DELETE FROM login_log WHERE ts < ?').run(Date.now() - 90 * 864e5);
module.exports = { db, DATA, DEF, settings, tx };
