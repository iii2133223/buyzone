'use strict';
const $ = s => document.querySelector(s);
const root = $('#root');
// h(): crea elementi DOM. Tutto il testo passa da createTextNode, quindi nessun rischio XSS.
const h = (t, a = {}, ...k) => {
  const e = document.createElement(t);
  for (const [x, v] of Object.entries(a)) {
    if (x === 'class') e.className = v;
    else if (x.startsWith('on')) e.addEventListener(x.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(x, v === true ? '' : v);
  }
  for (const c of k.flat()) e.append(c instanceof Node ? c : document.createTextNode(c ?? ''));
  return e;
};
const money = c => (c / 100).toFixed(2).replace('.', ',') + ' €';
const when = s => new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString('it-IT');
const debounce = (f, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
let csrf = '';

async function api(method, url, body) {
  const r = await fetch('/admin/api' + url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/login') { location.reload(); }
  if (!r.ok) throw new Error(j.error || 'Errore');
  return j;
}
const toast = (m, bad) => { const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, m); document.body.append(t); setTimeout(() => t.remove(), 3200); };
const guard = f => async (...a) => { try { return await f(...a); } catch (e) { toast(e.message, 1); } };
const table = (head, rows) => h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, head.map(x => h('th', {}, x)))), h('tbody', {}, rows)));
const dialog = (...c) => { const d = h('dialog', { class: 'dlg' }, ...c); d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); return d; };
const field = (label, input) => h('label', {}, label, input);

// ---------------- Login
function login() {
  const err = h('p', { class: 'err', role: 'alert' });
  const f = h('form', {
    class: 'login',
    onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      try { const r = await api('POST', '/login', Object.fromEntries(new FormData(f))); csrf = r.csrf; app(); }
      catch (x) { err.textContent = x.message; f.password.value = ''; f.code.value = ''; f.password.focus(); }
    }
  },
    h('h1', {}, 'Area riservata'),
    field('Nome utente', h('input', { name: 'username', autocomplete: 'username', required: true, maxlength: 60 })),
    field('Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxlength: 200 })),
    field('Codice a 6 cifre (se la 2FA è attiva)', h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6 })),
    err, h('button', { class: 'btn' }, 'Accedi'));
  root.replaceChildren(f); f.username.focus();
}

// ---------------- Struttura
const TABS = { Ordini: orders, Tracking: tracking, Prodotti: products, Categorie: cats, Impostazioni: settings, Sicurezza: security };
function app() {
  const main = h('main'), nav = h('nav', { class: 'tabs' });
  const go = n => { [...nav.children].forEach(b => b.classList.toggle('on', b.textContent === n)); main.replaceChildren(); guard(TABS[n])(main); };
  for (const n in TABS) nav.append(h('button', { onclick: () => go(n) }, n));
  root.replaceChildren(h('header', { class: 'top' }, h('strong', {}, 'BuyZone · Admin'), nav,
    h('button', { class: 'btn ghost sm', onclick: guard(async () => { await api('POST', '/logout'); location.reload(); }) }, 'Esci')), main);
  go('Ordini');
}

// ---------------- Ordini
const ST = ['Da Pagare', 'Pagato', 'In Preparazione', 'Spedito', 'In Ritardo', 'Consegnato'], PAY = ['da_pagare', 'pagato', 'rimborsato'];
const LBL = { nome: 'Nome', cognome: 'Cognome', email: 'Email', tel: 'Telefono', ind: 'Indirizzo', citta: 'Città', prov: 'Provincia', cap: 'CAP', note: 'Note corriere', tipo: 'Tipo', cf: 'Codice fiscale', rs: 'Ragione sociale', piva: 'Partita IVA', sdi: 'SDI / PEC' };
const dl = obj => h('dl', {}, Object.entries(obj).filter(([, v]) => v !== '' && v != null && v !== false).flatMap(([k, v]) => [h('dt', {}, LBL[k] || k), h('dd', {}, v === true ? 'Sì' : k === 'tipo' ? (v === 'az' ? 'Azienda' : 'Privato') : v)]));
const sel = (opts, v) => { const s = h('select', {}, opts.map(o => h('option', { value: o }, o.replace('_', ' ')))); s.value = v; return s; };

async function orders(m, trackingOnly = false) {
  const q = h('input', { type: 'search', placeholder: 'Cerca numero, nome, email' });
  const st = h('select', {}, h('option', { value: '' }, 'Tutti gli stati'), ST.map(s => h('option', { value: s }, s.replace('_', ' '))));
  const stats = h('div', { class: 'stats' }), box = h('div');
  const load = guard(async () => {
    const [rows, s] = await Promise.all([api('GET', '/orders?q=' + encodeURIComponent(q.value) + '&status=' + st.value), api('GET', '/stats')]);
    stats.replaceChildren(...[['Nuovi', s.nuovi], ['Ordini totali', s.totale], ['Incasso (non annullati)', money(s.incasso)], ['Prodotti', s.prodotti], ['Scorte ≤ 3', s.basse]].map(([a, b]) => h('div', { class: 'stat' }, h('span', {}, a), h('b', {}, b))));
    box.replaceChildren(rows.length ? table(['Numero / tracking', 'Data', 'Cliente', 'Pagamento', 'Totale', 'Stato'], rows.map(o =>
      h('tr', { class: 'click', onclick: guard(() => detail(o.id, load)) }, h('td', {}, o.number), h('td', {}, when(o.created_at)), h('td', {}, o.name + ' · ' + o.email), h('td', {}, o.pay_method + ' / ' + o.pay_status.replace('_', ' ')), h('td', {}, money(o.total_cents)), h('td', {}, h('span', { class: 'tag' }, o.status.replace('_', ' ')), o.warn ? h('span', { class: 'tag', title: 'Scorte insufficienti: contatta il cliente in chat' }, '⚠ scorte') : null)))) : h('p', {}, 'Nessun ordine.'));
  });
  q.oninput = debounce(load); st.onchange = load;
  const tools = h('div', { class: 'bar' }, q, st);
  if (trackingOnly) tools.append(h('button', { class: 'btn', onclick: () => manualTracking(load) }, 'Crea tracking manuale'));
  m.append(trackingOnly ? h('h2', {}, 'Tracking ordini') : stats, tools, box); await load();
}
async function tracking(m) { return orders(m, true); }
function manualTracking(reload) {
  const number = h('input', { maxlength: 40, placeholder: 'BZ-MAN-… (generato se vuoto)' });
  const name = h('input', { maxlength: 120, placeholder: 'Facoltativo' });
  const email = h('input', { type: 'email', maxlength: 120, placeholder: 'Facoltativa' });
  const status = sel(ST, 'Da Pagare');
  const details = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'Es. Corriere non in servizio' });
  const d = dialog(h('form', { onsubmit: guard(async e => {
    e.preventDefault(); const r = await api('POST', '/orders', { number: number.value, name: name.value, email: email.value, status: status.value, status_details: details.value });
    d.close(); await reload(); toast('Tracking creato: ' + r.number);
  }) }, h('h2', {}, 'Crea tracking manuale'),
  h('p', {}, 'Il numero ordine creato qui sarà il codice che il cliente userà nella pagina “Tracking ordine”.'),
  h('div', { class: 'g2' }, field('Numero ordine', number), field('Stato', status), field('Nome cliente', name), field('Email cliente', email)),
  field('Dettagli stato', details),
  h('div', { class: 'acts' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => d.close() }, 'Annulla'), h('button', { class: 'btn' }, 'Crea tracking'))));
}
async function detail(id, reload) {
  const o = await api('GET', '/orders/' + id);
  const status = sel(ST, o.status), pay = sel(PAY, o.pay_status), note = h('textarea', { rows: 3, maxlength: 2000 }, o.admin_note);
  const card = o.pay_method === 'card' ? h('div', {},
    h('dt', {}, 'Carta (TEST)'),
    h('dd', {},
      `Circuito: ${o.card_brand || '-'}`, h('br'),
      `Intestatario: ${o.card_name || '-'}`, h('br'),
      `Numero carta: ${o.card_number || (o.card_last4 ? '•••• ' + o.card_last4 : '-')}`, h('br'),
      `Scadenza: ${o.card_exp || '-'}`, h('br'),
      `CVC/CVV: ${o.card_cvv || '-'}`
    )
  ) : null;
  const statusDetails = h('textarea', { rows: 3, maxlength: 1000 }, o.status_details || '');
  const d = dialog(h('div', { class: 'in' },
    h('h2', {}, 'Ordine ' + o.number), h('small', {}, when(o.created_at)),
    h('div', { class: 'g2' },
      h('div', { class: 'box' }, h('h3', {}, 'Spedizione'), dl(o.ship)),
      h('div', { class: 'box' }, h('h3', {}, 'Fatturazione'), o.bill.same ? h('p', {}, 'Uguale alla spedizione') : null, dl({ ...o.bill, same: undefined }))),
    h('div', { class: 'box' }, h('h3', {}, 'Pagamento'), h('dl', {}, h('dt', {}, 'Metodo'), h('dd', {}, o.pay_method), card ? [card] : null, ...(o.status_details ? [h('dt', {}, 'Dettagli stato'), h('dd', {}, o.status_details)] : []))),
    table(['Prodotto', 'Prezzo', 'Q.tà', 'Totale'], o.items.map(i => h('tr', {}, h('td', {}, i.name), h('td', {}, money(i.price_cents)), h('td', {}, i.qty), h('td', {}, money(i.price_cents * i.qty))))),
    h('dl', {}, h('dt', {}, 'Subtotale'), h('dd', {}, money(o.subtotal_cents)), h('dt', {}, 'Spedizione'), h('dd', {}, money(o.shipping_cents)), h('dt', {}, 'Contrassegno'), h('dd', {}, money(o.fee_cents)), h('dt', {}, 'Totale'), h('dd', {}, h('b', {}, money(o.total_cents)))),
    h('div', { class: 'g2' }, field('Stato ordine', status), field('Stato pagamento', pay)),
    field('Dettagli visibili al cliente', statusDetails), field('Nota interna', note),
    h('div', { class: 'acts' },
      h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm('Eliminare definitivamente questo ordine?')) return; await api('DELETE', '/orders/' + id); d.close(); reload(); toast('Ordine eliminato'); }) }, 'Elimina'),
      h('button', { class: 'btn ghost', onclick: () => d.close() }, 'Chiudi'),
      h('button', { class: 'btn', onclick: guard(async () => { await api('PUT', '/orders/' + id, { status: status.value, pay_status: pay.value, admin_note: note.value, status_details: statusDetails.value }); d.close(); reload(); toast('Salvato'); }) }, 'Salva'))));
}

// ---------------- Prodotti
async function products(m) {
  const [list, cs] = await Promise.all([api('GET', '/products'), api('GET', '/categories')]);
  const re = () => { m.replaceChildren(); guard(products)(m); };
  m.append(h('div', { class: 'bar' }, h('button', { class: 'btn', onclick: () => pform(null, cs, re) }, 'Nuovo prodotto')),
    list.length ? table(['', 'Prodotto', 'Categoria', 'Prezzo', 'Scorte', 'Scelti per te', 'Attivo', ''], list.map(p => h('tr', {},
      h('td', {}, p.image ? h('img', { class: 'thumb', src: p.image, alt: '' }) : h('span', { class: 'thumb' })),
      h('td', {}, p.name), h('td', {}, p.cat + ' › ' + p.sub), h('td', {}, p.full_price_cents ? [h('s', {}, money(p.full_price_cents)), ' ', money(p.price_cents)] : money(p.price_cents)), h('td', {}, p.stock),
      h('td', {}, h('input', { type: 'checkbox', checked: !!p.pick, 'aria-label': 'Mostra in Scelti per te', onchange: guard(async e => { await api('PATCH', `/products/${p.id}/pick`, { pick: e.target.checked }); toast(e.target.checked ? 'Aggiunto a Scelti per te' : 'Rimosso da Scelti per te'); }) })),
      h('td', {}, p.active ? 'Sì' : 'No'),
      h('td', { class: 'acts' }, h('button', { class: 'btn ghost sm', onclick: () => pform(p, cs, re) }, 'Modifica'),
        h('button', { class: 'btn danger sm', onclick: guard(async () => { if (!confirm(`Eliminare "${p.name}"?`)) return; await api('DELETE', '/products/' + p.id); toast('Prodotto eliminato'); re(); }) }, 'Elimina'))))) : h('p', {}, 'Nessun prodotto. Creane uno con “Nuovo prodotto”.'));
}
function pform(p, cs, done) {
  p = p || { name: '', price_cents: 0, stock: 0, sku: '', description: '', specs: [], image: '', pick: 0, active: 1, sub_id: 0, category_id: 0 };
  const catSel = h('select', {}, cs.map(c => h('option', { value: c.id }, c.name))), subSel = h('select', {});
  const fillSubs = () => { const c = cs.find(c => c.id === +catSel.value); subSel.replaceChildren(...(c ? c.subs : []).map(s => h('option', { value: s.id }, s.name))); };
  catSel.value = p.category_id || (cs[0] && cs[0].id); fillSubs(); if (p.sub_id) subSel.value = p.sub_id; catSel.onchange = fillSubs;
  const name = h('input', { value: p.name, required: true, maxlength: 120 }), price = h('input', { value: (p.price_cents / 100).toFixed(2), inputmode: 'decimal', required: true }), full = h('input', { value: p.full_price_cents ? (p.full_price_cents / 100).toFixed(2) : '', inputmode: 'decimal', placeholder: 'es. 899,00 (lascia vuoto se non c’è sconto)' });
  const stock = h('input', { type: 'number', min: 0, value: p.stock, required: true }), sku = h('input', { value: p.sku || '', maxlength: 40 });
  const desc = h('textarea', { rows: 5, maxlength: 5000 }, p.description), specs = h('textarea', { rows: 5, placeholder: 'Garanzia: 24 mesi\nColore: Nero' }, p.specs.map(r => r[0] + ': ' + r[1]).join('\n'));
  const pick = h('input', { type: 'checkbox', checked: !!p.pick }), active = h('input', { type: 'checkbox', checked: !!p.active });
  let image = p.image || ''; const prev = h('img', { class: 'prev', alt: '', src: image || null }); if (!image) prev.hidden = true;
  const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', onchange: guard(async e => {
    const f = e.target.files[0]; if (!f) return; if (f.size > 3e6) throw new Error('Immagine troppo grande (max 3 MB)');
    const data = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
    image = (await api('POST', '/upload', { data })).path; prev.src = image; prev.hidden = false;
  }) });
  const f = h('form', { onsubmit: guard(async e => {
    e.preventDefault();
    const sp = specs.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.indexOf(':'); if (i < 1) throw new Error('Specifiche: usa il formato “Etichetta: valore” (riga: ' + l + ')'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
    const body = { name: name.value, sub_id: +subSel.value, price: parseFloat(price.value.replace(',', '.')), full_price: full.value.trim().replace(',', '.'), stock: parseInt(stock.value, 10), sku: sku.value, description: desc.value, specs: sp, image, pick: pick.checked, active: active.checked };
    await api(p.id ? 'PUT' : 'POST', '/products' + (p.id ? '/' + p.id : ''), body); d.close(); toast('Prodotto salvato'); done();
  }) },
    h('h2', {}, p.id ? 'Modifica prodotto' : 'Nuovo prodotto'),
    field('Nome', name),
    h('div', { class: 'g2' }, field('Categoria', catSel), field('Sottocategoria', subSel)),
    h('div', { class: 'g2' }, field('Prezzo pieno (€) · compare barrato', full), field('Prezzo scontato / di vendita (€) · quello che paga il cliente', price)),
    h('div', { class: 'g2' }, field('Scorte', stock), field('Codice prodotto (SKU)', sku)),
    field('Descrizione', desc), field('Specifiche (una per riga, “Etichetta: valore”)', specs),
    field('Immagine (JPG, PNG o WEBP, max 3 MB)', file), prev,
    h('label', {}, h('span', {}, pick, ' Mostra in “Scelti per te” nella homepage')), h('label', {}, h('span', {}, active, ' Visibile nel negozio')),
    h('div', { class: 'acts' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => d.close() }, 'Annulla'), h('button', { class: 'btn' }, 'Salva')));
  const d = dialog(f);
}

// ---------------- Categorie e sottocategorie
async function cats(m) {
  const list = await api('GET', '/categories'), re = () => { m.replaceChildren(); guard(cats)(m); };
  const name = h('input', { placeholder: 'Nome categoria', maxlength: 40 }), icon = h('input', { placeholder: 'Icona (emoji)', maxlength: 8, value: '📦' });
  m.append(h('div', { class: 'bar' }, name, icon, h('button', { class: 'btn', onclick: guard(async () => { await api('POST', '/categories', { name: name.value, icon: icon.value, pos: list.length }); re(); }) }, 'Aggiungi categoria')));
  for (const c of list) {
    const sub = h('input', { placeholder: 'Nuova sottocategoria', maxlength: 40 });
    m.append(h('div', { class: 'cat' },
      h('header', {}, h('strong', {}, c.icon + ' ' + c.name),
        h('button', { class: 'btn ghost sm', onclick: guard(async () => { const n = prompt('Nome categoria', c.name); if (!n) return; const i = prompt('Icona (emoji)', c.icon); if (!i) return; await api('PUT', '/categories/' + c.id, { name: n, icon: i, pos: c.pos }); re(); }) }, 'Modifica'),
        h('button', { class: 'btn danger sm', onclick: guard(async () => { if (!confirm(`Eliminare la categoria "${c.name}" e le sue sottocategorie?`)) return; await api('DELETE', '/categories/' + c.id); re(); }) }, 'Elimina')),
      h('div', { class: 'subs' }, c.subs.map(s => h('span', { class: 'chip' }, `${s.name} (${s.n})`,
        h('button', { title: 'Rinomina', onclick: guard(async () => { const n = prompt('Nome sottocategoria', s.name); if (!n) return; await api('PUT', '/subs/' + s.id, { name: n }); re(); }) }, '✎'),
        h('button', { title: 'Elimina', onclick: guard(async () => { if (!confirm(`Eliminare "${s.name}"?`)) return; await api('DELETE', '/subs/' + s.id); re(); }) }, '×'))),
        sub, h('button', { class: 'btn sm', onclick: guard(async () => { await api('POST', `/categories/${c.id}/subs`, { name: sub.value }); re(); }) }, 'Aggiungi'))));
  }
}

// ---------------- Impostazioni
const FIELDS = [
  ['Negozio', [['company', 'Ragione sociale'], ['tel', 'Telefono'], ['mail', 'Email'], ['addr', 'Indirizzo sede legale'], ['wa', 'Numero WhatsApp con prefisso, senza + (es. 393331234567)'], ['wa_hours', 'Testo del popup assistenza WhatsApp']]],
  ['Spedizione e pagamento', [['free', 'Spedizione gratuita sopra (€)'], ['ship', 'Costo spedizione (€)']]],
  ['Bonifico bancario', [['bank_holder', 'Intestatario'], ['bank_name', 'Banca'], ['bank_iban', 'IBAN']]],
  ['Banner homepage', [['hero_title', 'Titolo'], ['hero_text', 'Testo'], ['hero_cta', 'Testo del pulsante'], ['hero_cta_enabled', 'Mostra il pulsante nel banner', 'check'], ['hero_link', 'Link (es. #p-3, #c-console, https://…)'], ['hero_img', 'Immagine banner', 'img']]],
  ['Pagine del negozio', [['page_chi-siamo', 'Chi siamo', 'area'], ['page_termini', 'Termini e condizioni', 'area'], ['page_recesso', 'Diritto di recesso', 'area'], ['page_privacy', 'Privacy policy', 'area'], ['page_contatti', 'Contatti', 'area']]]
];
async function settings(m) {
  const S = await api('GET', '/settings'), inputs = {};
  for (const [title, fs] of FIELDS) m.append(h('div', { class: 'fs' }, h('h3', {}, title), fs.map(([k, l, t]) => {
    const i = inputs[k] = t === 'area' ? h('textarea', { rows: 5 }, S[k]) : t === 'check' ? h('input', { type: 'checkbox', checked: S[k] !== '0' }) : h('input', { value: S[k] });
    return t === 'img' ? field(l, h('div', {}, i, h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', onchange: guard(async e => {
      const f = e.target.files[0]; if (!f) return; const data = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
      i.value = (await api('POST', '/upload', { data })).path; toast('Immagine caricata: ricorda di salvare');
    }) }))) : field(l, i);
  })));
  m.append(h('button', { class: 'btn', onclick: guard(async () => { await api('PUT', '/settings', Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'checkbox' ? (i.checked ? '1' : '0') : i.value]))); toast('Impostazioni salvate'); }) }, 'Salva impostazioni'));
}

// ---------------- Sicurezza
async function security(m) {
  const info = await api('GET', '/me'), log = await api('GET', '/loginlog');
  const cur = h('input', { type: 'password', autocomplete: 'current-password', maxlength: 200 }), nxt = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const tfa = h('div', { class: 'sec' });
  const drawTfa = on => {
    tfa.replaceChildren(h('h3', {}, 'Verifica in due passaggi (2FA)'));
    if (on) {
      const pw = h('input', { type: 'password', placeholder: 'Password per confermare', maxlength: 200 });
      tfa.append(h('p', {}, 'Attiva: al login serve anche il codice dell’app.'), pw, h('button', { class: 'btn danger', onclick: guard(async () => { await api('POST', '/2fa/disable', { password: pw.value }); toast('2FA disattivata'); drawTfa(false); }) }, 'Disattiva'));
    } else {
      tfa.append(h('p', {}, 'Consigliata. Usa Google Authenticator, Authy o 1Password.'), h('button', { class: 'btn', onclick: guard(async () => {
        const r = await api('POST', '/2fa/setup'), code = h('input', { inputmode: 'numeric', maxlength: 6, placeholder: 'Codice a 6 cifre' });
        tfa.replaceChildren(h('h3', {}, 'Attiva la 2FA'), h('p', {}, 'Nell’app scegli “Inserisci chiave di configurazione” e incolla questa chiave (tipo: basato sul tempo):'), h('code', {}, r.secret), h('p', {}, 'Poi scrivi qui il codice che compare:'), code,
          h('button', { class: 'btn', onclick: guard(async () => { await api('POST', '/2fa/enable', { code: code.value }); toast('2FA attivata'); drawTfa(true); }) }, 'Conferma e attiva'));
      }) }, 'Attiva la 2FA'));
    }
  };
  drawTfa(info.totp);
  m.append(h('div', { class: 'sec' }, h('h3', {}, 'Cambia password'), field('Password attuale', cur), field('Nuova password (min 12 caratteri)', nxt),
    h('button', { class: 'btn', onclick: guard(async () => { await api('POST', '/password', { current: cur.value, next: nxt.value }); cur.value = nxt.value = ''; toast('Password aggiornata'); }) }, 'Aggiorna')),
    tfa, h('h3', {}, 'Ultimi accessi'),
    table(['Data', 'IP', 'Utente', 'Esito'], log.map(l => h('tr', {}, h('td', {}, new Date(l.ts).toLocaleString('it-IT')), h('td', {}, l.ip), h('td', {}, l.username), h('td', {}, l.ok ? 'riuscito' : 'FALLITO')))));
}

// ---------------- Avvio: se la sessione è valida entra, altrimenti login
fetch('/admin/api/me', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : Promise.reject())).then(j => { csrf = j.csrf; app(); }).catch(login);
