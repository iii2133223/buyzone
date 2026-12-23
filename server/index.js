'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA } = require('./db');
const { getSession } = require('./auth');
const { PROD, fail, ip, send, readJson, cookies, same } = require('./http');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public'), ADM = path.join(ROOT, 'admin');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const CSP_STORE = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const CSP_ADMIN = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const ADMIN_FILES = { '/admin': 'index.html', '/admin/': 'index.html', '/admin/admin.js': 'admin.js', '/admin/admin.css': 'admin.css' };

const routes = [...require('./routes/public'), ...require('./routes/admin')].map(([m, p, f, o]) => ({ m, f, o, rx: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') }));

const headers = (req, res, admin) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', admin ? CSP_ADMIN : CSP_STORE);
  if (PROD && req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (admin) { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex'); }
};
const file = (res, f, cache) => fs.readFile(f, (e, d) => {
  if (e) return send(res, 404, 'Non trovato');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': cache || res.getHeader('Cache-Control') || 'no-cache' });
  res.end(d);
});

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname);
    const admin = p === '/admin' || p.startsWith('/admin/');
    headers(req, res, admin);

    const r = routes.find(r => r.m === req.method && r.rx.test(p));
    if (r) {
      const ctx = { req, res, ip: ip(req), query: Object.fromEntries(u.searchParams), params: r.rx.exec(p).groups || {} };
      if (req.method !== 'GET') {
        const o = req.headers.origin; // difesa CSRF: l'origine deve coincidere con l'host
        if (o && new URL(o).host !== req.headers.host) throw fail(403, 'Origine non valida');
      }
      if (r.o === 'auth') {
        const s = getSession(cookies(req).sid);
        if (!s) throw fail(401, 'Non autorizzato');
        if (req.method !== 'GET' && !same(req.headers['x-csrf-token'] || '', s.csrf)) throw fail(403, 'Token CSRF non valido');
        ctx.s = s;
      }
      if (req.method !== 'GET') ctx.body = await readJson(req, p === '/admin/api/upload' ? 5e6 : 3e5);
      return send(res, 200, (await r.f(ctx)) ?? { ok: true });
    }
    if (p.startsWith('/api/') || p.startsWith('/admin/api/')) return send(res, 404, { error: 'Non trovato' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Metodo non consentito');

    if (admin) return ADMIN_FILES[p] ? file(res, path.join(ADM, ADMIN_FILES[p])) : send(res, 404, 'Non trovato');
    if (/^\/uploads\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(p)) return file(res, path.join(DATA, p), 'public, max-age=2592000, immutable');
    const f = path.join(PUB, p === '/' ? 'index.html' : p);
    if (!f.startsWith(PUB + path.sep)) return send(res, 404, 'Non trovato');
    return file(res, f);
  } catch (e) {
    const status = e.status || (e instanceof URIError ? 400 : 500);
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: e.status ? e.message : status === 400 ? 'Richiesta non valida' : 'Errore interno' });
  }
});
server.requestTimeout = 30000; server.headersTimeout = 15000;
setInterval(() => db.prepare('DELETE FROM sessions WHERE seen < ?').run(Date.now() - 8 * 3600e3), 36e5).unref();
const port = Number(process.env.PORT) || 3000;
server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`BuyZone attivo su http://localhost:${port}  (admin: /admin)`));
