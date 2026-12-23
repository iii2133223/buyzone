# BuyZone — e-commerce con area admin

Vetrina + API + area admin in un unico progetto **Node.js senza dipendenze npm** (database SQLite incluso in Node).
Niente `npm install`, niente build: si avvia e basta.

## Struttura delle cartelle

```
buyzone/
├── package.json            script: start, create-admin (Node >= 22.13)
├── Dockerfile              immagine dell'app (node:24-alpine, utente non root)
├── docker-compose.yml      app + Caddy (HTTPS automatico)
├── Caddyfile               reverse proxy sul tuo dominio
├── .env.example            copia in .env e compila
├── server/
│   ├── index.js            server HTTP: router, header di sicurezza, file statici
│   ├── db.js               schema SQLite, impostazioni predefinite, categorie iniziali
│   ├── auth.js             password (scrypt), sessioni, 2FA TOTP, limite tentativi
│   ├── http.js             funzioni di utilità (cookie, JSON, errori)
│   ├── routes/
│   │   ├── public.js       GET /api/catalog · POST /api/orders (validazione + prezzi lato server)
│   │   └── admin.js        tutte le API /admin/api/* (CRUD)
│   └── scripts/
│       └── create-admin.js crea o reimposta l'amministratore da terminale
├── public/
│   └── index.html          la vetrina (usa le API)
├── admin/                  raggiungibile SOLO scrivendo /admin nell'URL
│   ├── index.html          nessun link dalla vetrina
│   ├── admin.js
│   └── admin.css
└── data/                   (creata da sola) shop.db + uploads/  ← da salvare nei backup
```

## Avvio in locale

```bash
npm run create-admin          # chiede utente e password (min 12 caratteri)
COOKIE_SECURE=false npm start # senza HTTPS in locale il cookie "Secure" non funzionerebbe
```
Vetrina: http://localhost:3000 · Admin: http://localhost:3000/admin

## Messa online su VPS (Docker)

1. Punta il DNS del dominio all'IP della VPS (record A). Servono le porte 80 e 443 aperte.
2. Installa Docker, copia il progetto sulla VPS, poi: `cp .env.example .env` e inserisci `DOMAIN=tuodominio.it`.
3. `docker compose up -d --build` (Caddy ottiene da solo il certificato HTTPS).
4. Crea l'amministratore: `docker compose exec app node server/scripts/create-admin.js`
5. Entra su `https://tuodominio.it/admin`, vai in **Sicurezza** e attiva la **2FA**.

Backup: `docker compose cp app:/data ./backup-$(date +%F)` (contiene database e immagini).
Aggiornamenti: `git pull` (o copia i file) e `docker compose up -d --build`.

## Cosa puoi fare dall'admin

- **Ordini**: elenco con ricerca e filtro stato; dettaglio con dati di spedizione, fatturazione (privato/azienda, CF, P.IVA, SDI), metodo di pagamento, righe e totali; cambio stato ordine/pagamento, nota interna, eliminazione.
- **Categorie e sottocategorie**: crea, rinomina, elimina (non si eliminano se contengono prodotti).
- **Prodotti**: crea, modifica, elimina con nome, categoria/sottocategoria, prezzo, scorte, SKU, descrizione, specifiche (le righe della tabella "Dettagli prodotto"), immagine, visibilità.
- **Scelti per te**: la casella nella tabella prodotti decide cosa compare in homepage.
- **Impostazioni**: dati del negozio, soglia e costo spedizione, supplemento contrassegno, banner della homepage (testo, link, immagine) e testi delle pagine (Chi siamo, Termini, Recesso, Privacy, Contatti).
- **Sicurezza**: cambio password, 2FA, registro degli ultimi accessi.

Nota: le scorte partono da 0. Un prodotto con scorte 0 appare come "Esaurito" e non si può ordinare.

## Misure di sicurezza implementate

- Password con **scrypt** e salt casuale; minimo 12 caratteri; messaggio di errore identico per utente o password sbagliati.
- **Blocco tentativi**: 10 errori/15 min per IP e 5 errori/15 min per nome utente (risposta 429). Tutti gli accessi sono registrati.
- **2FA TOTP** (Google Authenticator, Authy, 1Password).
- Sessioni con token casuale (nel DB solo l'hash), cookie `HttpOnly`, `SameSite=Strict`, `Secure`, limitato al percorso `/admin`; scadenza dopo 30 min di inattività e comunque dopo 8 ore.
- **CSRF**: token per sessione su ogni richiesta che modifica dati + controllo dell'header `Origin`.
- Header di sicurezza: CSP molto restrittiva per l'admin (nessuno script inline), `X-Frame-Options`, `nosniff`, HSTS dietro HTTPS, `no-store` sulle pagine admin.
- Query SQL sempre parametrizzate; tutti i dati validati lato server; l'admin costruisce l'interfaccia senza `innerHTML`.
- Upload immagini: solo JPG/PNG/WEBP verificati dai primi byte, nome casuale, niente SVG.
- Il prezzo degli ordini è **calcolato dal server**: il browser non può modificarlo.
- Limite di 10 ordini/ora per IP.

## Pagamenti con carta: cosa fa e cosa NON fa

Il modulo carta della vetrina è quello già realizzato, ma **non addebita nulla**: il browser invia al server solo **marca, ultime 4 cifre e scadenza**. Numero completo e CVC non lasciano mai il browser e non vengono salvati. L'ordine resta in stato "da pagare" finché non lo imposti tu come "pagato".

Salvare il numero completo o il CVC è vietato dalle regole PCI-DSS (il CVC non si può conservare mai) e ti esporrebbe a gravi responsabilità. Per addebitare davvero le carte (anche per pagamenti successivi) serve un gestore di pagamenti: lo si collega in `server/routes/public.js`, nella funzione `createOrder`, dopo il calcolo del totale.

## Non incluso

- Invio di email di conferma ordine (serve un servizio SMTP: si aggiunge in `createOrder`).
- Archivio completo di comuni e CAP per l'autocompletamento (ora: 107 capoluoghi).
- Test con browser reale: il backend è stato collaudato via HTTP, l'interfaccia no.

## Dati personali (GDPR)

Gli ordini contengono dati personali: tieni il `.env` e i backup al sicuro, definisci un tempo di conservazione e compila la Privacy policy dall'admin.

## Metodi di pagamento (aggiornamento)

- **Carta di credito**: crea l'ordine "da pagare" (al server arrivano solo marca, ultime 4 cifre e scadenza).
- **Bonifico bancario**: crea l'ordine e mostra IBAN e causale con il numero ordine. Intestatario, banca e IBAN si modificano da Impostazioni > Bonifico bancario.
- **Ritiro in negozio** e **Ordina tramite WhatsApp**: sono solo redirect a `wa.me` con un messaggio già scritto. Non creano un ordine nel database: l'ordine si conclude in chat.
- Il numero WhatsApp si imposta da Impostazioni. Finché non lo cambi vale quello fittizio `393333333333`.
