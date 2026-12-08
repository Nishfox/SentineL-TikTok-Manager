# SentineL TikTok Manager — Cloudflare Worker (Fase 2)

Worker **stateless** (zero database, zero log di token/dati) che fa da ponte sicuro per **TikTok Login Kit (OAuth 2.0 + PKCE)** e **TikTok Data Portability API (EEA)** verso il frontend su GitHub Pages (`https://nishfox.github.io/SentineL-TikTok-Manager/app.html`).

## Architettura di Privacy
- `TIKTOK_CLIENT_KEY` e `TIKTOK_CLIENT_SECRET` vivono **solo** nei Cloudflare Secrets (mai nel codice su GitHub).
- I token OAuth dell'utente vengono cifrati con **AES-256-GCM** dal Worker e conservati solo nella `sessionStorage` della scheda browser dell'utente (mai salvati su Cloudflare).
- Gli archivi `.zip` di Data Portability vengono inviati in streaming al browser dell'utente, dove vengono analizzati in RAM.
- Ogni visitatore usa il proprio account TikTok. Le credenziali dell'app appartengono al deployer e vengono conservate nei Secrets; password e cookie TikTok degli utenti non vengono raccolti o memorizzati dal Worker.

## Modalità Sandbox e account tester

Prima del test pubblico:

1. Nell'app TikTok for Developers seleziona la modalità Sandbox disponibile per Login Kit.
2. Aggiungi l'account TikTok che effettuerà il login nell'elenco degli account tester/Sandbox autorizzati.
3. Usa lo scope `user.info.basic` nella scheda **Official Connect** per il test iniziale.
4. `portability.postsandprofile.ongoing` e `.single` richiedono i permessi Data Portability approvati e non funzionano con ogni app Sandbox.
5. Se TikTok restituisce `non_sandbox_target`, verifica che l'utente sia presente nella lista Sandbox dell'app e che la Developer App abbia Login Kit attivo per il Redirect URI corretto.

## Registrazione dell'app su TikTok for Developers

L'operatore del Worker deve registrare l'app una sola volta:

1. Accedi a `https://developers.tiktok.com/` con l'account progettato per gestire l'app.
2. Crea un'app, indicandone il tipo, il dominio pubblico e la politica di privacy.
3. Abilita Login Kit e, se previsto dal caso d'uso, la Data Portability API.
4. Configura come Redirect URI:
   `https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev/oauth/callback`
5. Richiedi gli scope necessari e supera l'App Review quando richiesto da TikTok.
6. Inserisci nel Worker solo `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` e `SESSION_SIGNING_SECRET`.

Gli utenti finali non devono registrare un'app TikTok Developer: premono **Connetti con TikTok**, accedono con il proprio account e autorizzano l'app operatoria.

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
4. Worker pubblicato su:
   `https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev`
   - Su **TikTok For Developers → Login Kit → Web → Redirect URI**, aggiungi:
     `https://sentinel-tiktok-oauth-worker.ghost-messenger.workers.dev/oauth/callback`
   - Nella Web App (`https://nishfox.github.io/SentineL-TikTok-Manager/app.html`), scheda **Official Connect (Cloudflare Worker)**, l'URL è già precompilato.
