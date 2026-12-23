'use strict';
// Uso:  npm run create-admin            (chiede nome utente e password, la password non viene mostrata)
//       docker compose exec app node server/scripts/create-admin.js
const readline = require('node:readline');
const { db } = require('../db');
const { hash } = require('../auth');

const ask = (q, hidden) => new Promise(ok => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) rl._writeToOutput = s => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, a => { rl.close(); if (hidden) process.stdout.write('\n'); ok(a); });
});

(async () => {
  const user = (process.env.ADMIN_USER || (await ask('Nome utente: '))).trim();
  const pass = process.env.ADMIN_PASS || (await ask('Password (min 12 caratteri): ', true));
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(user)) { console.error('Nome utente: 3-40 caratteri (lettere, numeri, . _ -)'); process.exit(1); }
  if (pass.length < 12 || pass.toLowerCase() === user.toLowerCase()) { console.error('La password deve avere almeno 12 caratteri.'); process.exit(1); }
  if (!process.env.ADMIN_PASS && (await ask('Ripeti la password: ', true)) !== pass) { console.error('Le password non coincidono.'); process.exit(1); }
  const h = await hash(pass);
  db.prepare('INSERT INTO admins(username, pass_hash) VALUES(?,?) ON CONFLICT(username) DO UPDATE SET pass_hash = excluded.pass_hash').run(user, h);
  db.prepare('DELETE FROM sessions WHERE admin_id = (SELECT id FROM admins WHERE username = ?)').run(user);
  console.log(`Amministratore "${user}" pronto. Accedi da /admin`);
})();
