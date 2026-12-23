'use strict';

// Importa prodotti da un JSON nel formato prodotti_ecommerce_informatica_telefonia.json.
// Non sovrascrive prodotti esistenti: salta quelli con SKU già presente.
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA, tx } = require('../db');

const input = process.argv[2];
if (!input) throw new Error('Uso: node server/scripts/import-products.js <file.json>');
const products = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8'));
if (!Array.isArray(products)) throw new Error('Il JSON deve contenere un array di prodotti.');

const backup = path.join(DATA, `shop-before-import-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);

const catMap = {
  Smartphone: 'Smartphone',
  'Componenti PC': 'Informatica',
  Televisori: 'Televisori',
  Console: 'Console',
  Elettrodomestici: 'Elettrodomestici'
};
const iconMap = { Smartphone: '📱', 'Componenti PC': '💻', Televisori: '📺', Console: '🎮', Elettrodomestici: '🏠' };
const findSub = db.prepare('SELECT s.id FROM subcategories s JOIN categories c ON c.id=s.category_id WHERE c.name=? AND s.name=?');
const addCat = db.prepare('INSERT INTO categories(name,icon,pos) VALUES(?,?,?)');
const addSub = db.prepare('INSERT INTO subcategories(category_id,name) VALUES(?,?)');
const insert = db.prepare(`INSERT INTO products(name,sub_id,price_cents,full_price_cents,stock,sku,description,specs,image,pick,active)
  VALUES(?,?,?,?,?,?,?,?,NULL,0,1)`);
const exists = db.prepare('SELECT id FROM products WHERE sku=? OR name=?');
let added = 0, skipped = 0;

tx(() => {
  for (const p of products) {
    if (!p || typeof p.nome_prodotto !== 'string' || !Number.isFinite(Number(p.prezzo_vendita))) throw new Error('Prodotto senza nome o prezzo valido.');
    const category = catMap[p.categoria] || p.categoria;
    if (!category || !p.sottocategoria) throw new Error(`Categoria mancante per ${p.nome_prodotto}`);
    let c = db.prepare('SELECT id FROM categories WHERE name=?').get(category);
    if (!c) c = { id: Number(addCat.run(category, iconMap[p.categoria] || '📦', db.prepare('SELECT COALESCE(MAX(pos),-1)+1 n FROM categories').get().n).lastInsertRowid) };
    let s = findSub.get(category, p.sottocategoria);
    if (!s) s = { id: Number(addSub.run(c.id, p.sottocategoria).lastInsertRowid) };
    if (p.sku && exists.get(p.sku, p.nome_prodotto)) { skipped++; continue; }
    const specs = [
      ['Marca', p.marca], ['Categoria', p.sottocategoria], ['Punti di forza', p.punti_di_forza],
      ['Materiali', p.materiali], ['Dimensioni e peso', p.dimensioni_peso], ['Varianti', p.colore_varianti],
      ['Contenuto confezione', p.contenuto_confezione], ['Garanzia', p.garanzia], ['Paese di produzione', p.paese_produzione],
      ['EAN', p.ean], ['Peso pacco', p.peso_pacco == null ? '' : `${p.peso_pacco} kg`],
      ['Dimensioni pacco', p.dimensioni_pacco], ['Spedizione', p.classe_spedizione], ['Preparazione', p.tempi_preparazione]
    ].filter(([, v]) => v !== null && v !== undefined && String(v).trim());
    const price = Math.round(Number(p.prezzo_vendita) * 100);
    const old = Number(p.prezzo_precedente);
    const full = Number.isFinite(old) && Math.round(old * 100) > price ? Math.round(old * 100) : null;
    const description = [p.descrizione_breve, p.descrizione_completa].filter(Boolean).join('\n\n');
    insert.run(p.nome_prodotto, s.id, price, full, Math.max(0, Math.trunc(Number(p.quantita_disponibile) || 0)), p.sku || '', description, JSON.stringify(specs));
    added++;
  }
});

console.log(JSON.stringify({ added, skipped, backup }, null, 2));
db.close();
