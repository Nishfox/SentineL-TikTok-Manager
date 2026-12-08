<p align="center">
  <img src="assets/sentinel_icon_1024.png" alt="SentineL TikTok Manager Logo" width="120" height="120" />
</p>

<h1 align="center">SentineL TikTok Manager — Official Connect</h1>

<p align="center">
  Local-first web dashboard and SQLite tracker for TikTok <strong>Login Kit (OAuth 2.0 + PKCE)</strong> and <strong>Data Portability API (EEA)</strong>.
</p>

<p align="center">
  <a href="https://nishfox.github.io/SentineL-TikTok-Manager/">Documentation &amp; Legal Pages</a> •
  <a href="README_ITALIANO.md">Guida in Italiano</a> •
  <a href="LICENSE">MIT License</a>
</p>

---

## Overview

**SentineL TikTok Manager** is a zero-dependency Python 3 local web application + SQLite database built to help TikTok creators inspect and compare their **Following** vs **Followers** lists cleanly and safely on their own computer.

- **Official TikTok API Ready:** Implements Login Kit OAuth 2.0 (PKCE S256 + CSRF `state`) and the TikTok Data Portability API lifecycle (`/v2/user/data/add/`, `/check/`, `/download/`).
- **Direct Archive Import:** Also supports importing official `.zip` / `.json` TikTok data exports locally.
- **Snapshot History & Diffing:** Stores snapshots in local SQLite (`sentinel_tiktok_history.db`) to track **non-followers**, **mutuals**, **new followers**, and **recent unfollowers** over time.
- **Safe Assisted Cleanup:** Filter, search, export CSV, maintain a **Whitelist**, and open selected profiles in small controlled batches (max 5 tabs) in your own logged-in browser — no risky bots or credential sharing.
- **Privacy First:** Credentials, tokens, and follower history never leave your machine.

## Quick Start

Requires **Python 3.10+** (tested on Python 3.14, standard library only — no `pip install` needed).

```bash
python app.py
```

Or on Windows, double-click `AVVIA_SENTINEL.cmd`.
The dashboard starts locally at `http://127.0.0.1:8942/` (automatically picking the next free port if busy).

## Project Structure

```text
app.py                      # Entrypoint & local server launcher
sentinel_tiktok/
  db.py                     # SQLite persistence, snapshots, diffs, whitelist & audit logs
  parser.py                 # TikTok Data Portability ZIP/JSON archive parser
  tiktok_api.py             # OAuth 2.0 (PKCE) & Data Portability API client
  server.py                 # Local HTTP server & REST API
  static/                   # Dark-mode web dashboard (HTML/CSS/JS)
docs/                       # GitHub Pages (index, Terms of Service, Privacy Policy)
tests/test_sentinel.py      # Unit & end-to-end HTTP tests
```

## Running Tests

```bash
python -m unittest discover -s tests -v
```

## Disclaimer

TikTok does not provide an official API endpoint for automated unfollowing, and TikTok's Data Portability API requires App Review approval on [TikTok for Developers](https://developers.tiktok.com/). SentineL TikTok Manager is strictly an authorized read-only analytics and local history tool.

## License

Released under the [MIT License](LICENSE).
