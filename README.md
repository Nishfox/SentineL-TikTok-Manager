<p align="center">
  <img src="assets/sentinel_icon_1024.png" alt="SentineL TikTok Manager Logo" width="132" height="132" />
</p>

<h1 align="center">SentineL TikTok Manager — Official Connect</h1>

<p align="center">
  <strong>Local-first TikTok analytics &amp; follower history tracker built with zero external dependencies.</strong><br/>
  Powered by Python 3, local SQLite, TikTok <strong>Login Kit (OAuth 2.0 + PKCE)</strong>, and <strong>Data Portability API (EEA)</strong>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.10%2B-25F4EE?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.10+" />
  <img src="https://img.shields.io/badge/Dependencies-Zero%20(Stdlib)-101727?style=for-the-badge" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Storage-Local%20SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" alt="Local SQLite" />
  <img src="https://img.shields.io/badge/OAuth%202.0-PKCE%20S256-FE2C55?style=for-the-badge" alt="OAuth 2.0 PKCE" />
  <img src="https://img.shields.io/badge/License-Personal%20Use%20Only-f59e0b?style=for-the-badge" alt="Personal Use Only License" />
</p>

<p align="center">
  <a href="https://nishfox.github.io/SentineL-TikTok-Manager/">Live Landing Page</a> •
  <a href="https://nishfox.github.io/SentineL-TikTok-Manager/terms.html">Terms of Service</a> •
  <a href="https://nishfox.github.io/SentineL-TikTok-Manager/privacy.html">Privacy Policy</a> •
  <a href="README_ITALIANO.md">Guida in Italiano</a>
</p>

---

## Why SentineL TikTok Manager?

Managing thousands of connections on TikTok is hard when you want to know **who follows you back**, **who unfollowed you recently**, and **which accounts you want to protect in a Whitelist** — without handing your TikTok password or cookies to shady third-party websites or risking account bans with aggressive automation bots.

**SentineL TikTok Manager** runs 100% locally on your PC:

| Capability | How SentineL Handles It |
| :--- | :--- |
| **Authentication** | Official **TikTok Login Kit (OAuth 2.0 + PKCE S256 + CSRF `state`)** — no password ever stored |
| **Data Acquisition** | Official **TikTok Data Portability API (EEA)** (`/add/`, `/check/`, `/download/`) + direct `.zip`/`.json` archive import |
| **Historical Tracking** | Local **SQLite** database (`sentinel_tiktok_history.db`) tracks snapshots over time |
| **Diff & Insights** | Instantly computes **Non-Followers**, **Mutuals**, **New Followers**, and **Recent Unfollowers** |
| **Safe Cleanup Workflow** | Searchable filters, persistent **Whitelist**, **CSV export**, and controlled batch opening (max 5 tabs) in your own logged-in browser |
| **Zero Bloat** | Pure Python 3 standard library (`http.server`, `sqlite3`, `zipfile`, `urllib`) — zero `pip` packages required |

---

## Architecture

```text
+----------------------------------+         HTTPS / OAuth 2.0 + PKCE
|   Local Web Dashboard (Browser)  | -----------------------------------+
|  http://127.0.0.1:8942 (HTML/JS) |                                    v
+----------------+-----------------+                      +---------------------------+
                 | REST JSON / CSV                        |    TikTok Official APIs   |
                 v                                        | - Login Kit (/v2/oauth)   |
+----------------+-----------------+                      | - Data Portability (/v2)  |
|   Python Local Server (Stdlib)   | <--------------------+---------------------------+
|  server.py / tiktok_api.py       |
+----------------+-----------------+
                 |
                 v
+----------------+-----------------+
|     SQLite + ZIP Parser          |
|  db.py / parser.py -> .db file   |
+----------------------------------+
```

---

## Quick Start

### Prerequisites
- **Python 3.10+** (tested on **Python 3.14**)
- No external packages required

### Run Locally

```bash
git clone https://github.com/Nishfox/SentineL-TikTok-Manager.git
cd SentineL-TikTok-Manager
python app.py
```

On Windows, you can also double-click **`AVVIA_SENTINEL.cmd`**.

The server starts on `http://127.0.0.1:8942/` (and automatically selects the next available port if `8942` is already in use).

---

## Operator vs. End-User Setup (TikTok for Developers)

- **End users:** Open the public app and select **Connetti con TikTok**. They authenticate with their own TikTok account; no Developer registration or app secret is needed from them.
- **Site/Worker operator:** Register the service app once on TikTok for Developers, enable the required Login Kit/Data Portability products, complete app review, and configure the Worker callback URL.

## Configuration (TikTok for Developers)

1. Open the [TikTok for Developers](https://developers.tiktok.com/) portal and create/select your app (**Other**).
2. Add **Login Kit**, **Webhooks**, and **Data Portability API**.
3. Configure your Redirect URI:
   - **Desktop Sandbox / Local Flow:** `http://127.0.0.1:8943/oauth/tiktok/callback` (or your active port)
   - **Production Web Flow:** `https://your-domain.example/oauth/tiktok/callback`
4. Enter your **Client Key** and **Client Secret** inside the **Official Connect** tab of the local dashboard (stored strictly in your local SQLite database; `.gitignore` excludes all `*.db` and `.env` files).

> **Important Note on TikTok APIs:** TikTok's Data Portability API requires App Review approval (not enabled in Sandbox) and is strictly read-only. TikTok does not provide an official API endpoint to automate unfollowing; SentineL keeps your account safe by letting you review and open selected profiles in small batches in your own browser.

---

## Project Structure

```text
app.py                      # Local server entrypoint & auto port selection
AVVIA_SENTINEL.cmd          # Windows one-click launcher
APRI_PORTALE_TIKTOK.cmd     # Shortcut to TikTok for Developers
sentinel_tiktok/
  db.py                     # Thread-safe SQLite manager, snapshots, diffs & flags
  parser.py                 # TikTok Data Portability ZIP/JSON parser
  tiktok_api.py             # OAuth 2.0 (PKCE) & Data Portability API client
  server.py                 # Local HTTP server & JSON/CSV endpoints
  static/                   # Dark-theme web UI (HTML, CSS, JS, logo)
docs/                       # GitHub Pages landing page, client-side Web App & legal docs
cloudflare-worker/          # Stateless Cloudflare Worker OAuth 2.0 + Portability bridge
assets/                     # 1024x1024 app icons (PNG & JPG)
tests/test_sentinel.py      # Python unit & end-to-end HTTP test suite
tests/test_web_js.mjs       # Client-side browser ZIP/JSON parser tests
tests/test_worker_js.mjs    # Cloudflare Worker OAuth & Portability tests
```

### Public Web App + Cloudflare Worker (Multi-User Zero-Data Mode)
- **Web App (`docs/app.html`):** Runs 100% client-side on GitHub Pages / Cloudflare Pages using native `DecompressionStream` and `IndexedDB`. Zero user data leaves the browser.
- **Stateless OAuth Bridge (`cloudflare-worker/worker.js`):** Keeps `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` in Cloudflare Secrets, seals user OAuth sessions with **AES-256-GCM** into browser `sessionStorage`, and streams Data Portability `.zip` archives straight to RAM without any server database. See [cloudflare-worker/README_CLOUDFLARE.md](cloudflare-worker/README_CLOUDFLARE.md).
- **Multi-user access:** Each visitor signs in with their own TikTok account and grants their own OAuth consent. Visitors do not register a TikTok Developer app and never enter TikTok passwords or cookies in SentineL. The deployment operator registers the app once in [TikTok for Developers](https://developers.tiktok.com/) and stores only the app credentials in Cloudflare Secrets.

---

## Verification & Tests

Run the full unit and end-to-end local HTTP test suite:

```bash
python -m unittest discover -s tests -v
node tests/test_web_js.mjs
node tests/test_worker_js.mjs
```

---

## License — Single-User Personal Use Only

Copyright &copy; 2026 **Nishfox**. All Rights Reserved.

This repository is published for **transparency, portfolio showcase, and single-user personal use only**:
- **Allowed:** Inspecting the source code and running it locally for your own personal, non-commercial TikTok account.
- **Not Allowed:** Commercial use, resale, SaaS hosting, sublicensing, or republishing as your own product without explicit written permission from the author.

See the full [LICENSE](LICENSE) file for details.
