# SentineL TikTok Manager — Official Connect V1.0

Dashboard web locale (`localhost` + `SQLite`) predisposta per l'integrazione ufficiale con **TikTok Login Kit** e **TikTok Data Portability API (EEA)**.

## Come avviare l'app

- Doppio click su `AVVIA_SENTINEL.cmd`, oppure da terminale:
  ```powershell
  python app.py
  ```
- Si aprirà automaticamente la dashboard su `http://127.0.0.1:8942/` (o sulla prima porta libera successiva se occupata).

## Come funziona

- Nella scheda **Official Connect** puoi configurare `Client Key`, `Client Secret` e `Redirect URI` (sia HTTPS pubblico sia `http://127.0.0.1:8943/oauth/tiktok/callback` per Login Kit Desktop), collegare il tuo account e gestire richieste/download dalla Data Portability API, oppure importare direttamente l'archivio `.zip` / `.json` esportato da TikTok.
- Nella scheda **Chi non ti segue & Rimozione** trovi il confronto **Seguiti vs Follower**, filtri, ricerca per `@username`, Whitelist, stato `Rimosso`, apertura controllata nel browser (max 5 profili per lotto) ed export CSV.
- Nella scheda **Storico & Unfollower recenti** trovi il confronto automatico tra snapshot successivi salvati in SQLite.

## Uso pubblico, accesso individuale e TikTok Developer

SentineL puo essere utilizzato da persone diverse. L'utente finale:
- apre il sito pubblico o usa il proprio deployment;
- preme **Connetti con TikTok**;
- accede con il proprio account TikTok, mai con credenziali inserite in SentineL;
- approva solo gli scope richiesti;
- puo revocare i permessi dalle impostazioni TikTok.

Il proprietario del sito, invece, registra e mantiene l'app TikTok per conto del servizio. Questa separazione usa un solo `Client Key`/`Client Secret` dell'app nel Worker, mentre i dati OAuth vengono restituiti al browser del singolo utente e sigillati in sessione.

## Come attivare Official Connect su TikTok for Developers

1. Apri `https://developers.tiktok.com/` (puoi usare `APRI_PORTALE_TIKTOK.cmd`).
2. Crea la tua app e aggiungi **Login Kit**, **Webhooks** e **Data Portability API**.
3. Configura una **Redirect URI HTTPS** valida (es. dominio personale con backend HTTPS o tunnel HTTPS verso `/oauth/tiktok/callback`).
4. Richiedi lo scope `portability.postsandprofile.ongoing` (oppure `.single`) e completa l'App Review TikTok.
5. Inserisci `Client Key`, `Client Secret` e `Redirect URI` nella scheda **2. Official Connect (OAuth2 & API)** (o in un file `.env` locale).

## Limiti ufficiali della piattaforma

- La **Data Portability API** è **solo in lettura**: TikTok non offre endpoint ufficiali per eseguire *unfollow* automatici.
- Per evitare blocchi, CAPTCHA e restrizioni sull'account, la rimozione avviene nella scheda **1. Chi non ti segue & Rimozione** aprendo i profili selezionati direttamente nel tuo browser loggato e tracciando lo stato in SQLite.
