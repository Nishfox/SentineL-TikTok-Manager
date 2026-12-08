# SentineL TikTok Manager — Cloudflare Worker (Fase 2)

Worker **stateless** (zero database, zero log di token/dati) che fa da ponte sicuro per **TikTok Login Kit (OAuth 2.0 + PKCE)** e **TikTok Data Portability API (EEA)** verso il frontend su GitHub Pages (`https://nishfox.github.io/SentineL-TikTok-Manager/app.html`).

## Architettura di Privacy
- `TIKTOK_CLIENT_KEY` e `TIKTOK_CLIENT_SECRET` vivono **solo** nei Cloudflare Secrets (mai nel codice su GitHub).
- I token OAuth dell'utente vengono cifrati con **AES-256-GCM** dal Worker e conservati solo nella `sessionStorage` della scheda browser dell'utente (mai salvati su Cloudflare).
- Gli archivi `.zip` di Data Portability vengono inviati in streaming al browser dell'utente, dove vengono analizzati in RAM.

## Deploy in 3 minuti

1. Installa Wrangler (oppure usa `npx wrangler`):
   ```bash
   cd cloudflare-worker
   npx wrangler login
   ```
2. Imposta i segreti su Cloudflare (non vengono mai committati):
   ```bash
   npx wrangler secret put TIKTOK_CLIENT_KEY
   npx wrangler secret put TIKTOK_CLIENT_SECRET
   npx wrangler secret put SESSION_SIGNING_SECRET
   ```
   *(Per `SESSION_SIGNING_SECRET` inserisci una stringa casuale lunga, es. 32+ caratteri).*
3. Pubblica il Worker:
   ```bash
   npx wrangler deploy
   ```
4. Copia l'URL HTTPS generato da Cloudflare (es. `https://sentinel-tiktok-oauth-worker.<tuo-account>.workers.dev`):
   - Su **TikTok For Developers → Login Kit → Web → Redirect URI**, aggiungi:
     `https://sentinel-tiktok-oauth-worker.<tuo-account>.workers.dev/oauth/callback`
   - Nella Web App (`https://nishfox.github.io/SentineL-TikTok-Manager/app.html`), scheda **Official Connect (Cloudflare Worker)**, incolla l'URL base del Worker!
