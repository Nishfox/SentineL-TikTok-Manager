"""Server HTTP locale per SentineL TikTok Manager — Official Connect Edition."""

from __future__ import annotations

import base64
import csv
import html
import io
import json
import mimetypes
import socket
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .db import Database
from .parser import parse_tiktok_archive
from .tiktok_api import TikTokApiError, TikTokOfficialClient

STATIC_DIR = Path(__file__).resolve().parent / "static"

DEFAULT_SETTINGS = {
    "client_key": "",
    "client_secret": "",
    "redirect_uri": "http://127.0.0.1:8943/oauth/tiktok/callback",
    "scope": "portability.postsandprofile.ongoing",
    "data_format": "json",
    "categories": "profile,activity",
}


def load_env_file(env_path: Path) -> dict[str, str]:
    """Legge eventuali variabili iniziali da un file .env locale."""
    if not env_path.exists():
        return {}
    mapping = {
        "TIKTOK_CLIENT_KEY": "client_key",
        "TIKTOK_CLIENT_SECRET": "client_secret",
        "TIKTOK_REDIRECT_URI": "redirect_uri",
        "TIKTOK_SCOPE": "scope",
    }
    parsed: dict[str, str] = {}
    for line in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
        clean = line.strip()
        if not clean or clean.startswith("#") or "=" not in clean:
            continue
        k, v = clean.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k in mapping and v and "INSERIRE" not in v:
            parsed[mapping[k]] = v
    return parsed


class AppContext:
    """Contesto condiviso dal server HTTP locale."""

    def __init__(self, base_dir: Path, db_path: Path | None = None) -> None:
        self.base_dir = base_dir
        self.downloads_dir = base_dir / "downloads"
        self.downloads_dir.mkdir(parents=True, exist_ok=True)
        self.db = Database(db_path or (base_dir / "sentinel_tiktok_history.db"))
        self.tiktok = TikTokOfficialClient()
        self._seed_defaults()

    def _seed_defaults(self) -> None:
        current = self.db.get_settings()
        env_vals = load_env_file(self.base_dir / ".env")
        merged = {**DEFAULT_SETTINGS, **env_vals, **current}
        missing = {k: v for k, v in merged.items() if k not in current}
        if missing:
            self.db.save_settings(missing)

    def get_effective_settings(self) -> dict[str, str]:
        return {**DEFAULT_SETTINGS, **self.db.get_settings()}


def _mask_secret(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 6:
        return "*" * len(value)
    return f"{value[:3]}***{value[-3:]}"


def _build_bootstrap_payload(ctx: AppContext) -> dict[str, Any]:
    raw_settings = ctx.get_effective_settings()
    safe_settings = {
        "client_key": raw_settings.get("client_key", ""),
        "has_client_secret": bool(raw_settings.get("client_secret", "").strip()),
        "client_secret_masked": _mask_secret(raw_settings.get("client_secret", "")),
        "redirect_uri": raw_settings.get("redirect_uri", ""),
        "scope": raw_settings.get("scope", "portability.postsandprofile.ongoing"),
        "data_format": raw_settings.get("data_format", "json"),
        "categories": raw_settings.get("categories", "profile,activity"),
    }

    token = ctx.db.get_token()
    safe_token = None
    if token and token.get("access_token"):
        safe_token = {
            "connected": True,
            "open_id": token.get("open_id", ""),
            "scope": token.get("scope", ""),
            "expires_at": token.get("expires_at", ""),
            "refresh_expires_at": token.get("refresh_expires_at", ""),
            "has_refresh_token": bool(token.get("refresh_token")),
            "access_token_masked": _mask_secret(token.get("access_token", "")),
            "updated_at": token.get("updated_at", ""),
        }

    latest = ctx.db.get_latest_snapshot()
    snapshots = ctx.db.list_snapshots(limit=20)
    diff = ctx.db.get_snapshot_diff(int(latest["id"])) if latest else {"has_previous": False}
    flag_counts = ctx.db.get_flag_counts(int(latest["id"])) if latest else {
        "active": 0,
        "queued": 0,
        "removed": 0,
        "whitelist": 0,
    }

    return {
        "settings": safe_settings,
        "oauth": safe_token or {"connected": False},
        "data_requests": ctx.db.list_data_requests(limit=15),
        "latest_snapshot": latest,
        "snapshots": snapshots,
        "diff": diff,
        "flag_counts": flag_counts,
        "logs": ctx.db.get_logs(limit=25),
    }


def make_handler(ctx: AppContext) -> type[BaseHTTPRequestHandler]:
    """Costruisce la classe handler HTTP associata al contesto applicativo."""

    class SentinelHandler(BaseHTTPRequestHandler):
        server_version = "SentineLTikTokManager/2.0"

        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, status: int, data: Any) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_html(self, status: int, content: str) -> None:
            body = content.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or 0)
            if length > 25 * 1024 * 1024:
                raise ValueError("Payload troppo grande (limite 25 MB).")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            if not raw:
                return {}
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("Il body JSON deve essere un oggetto.")
            return data

        def _serve_static(self, rel_path: str) -> None:
            target = (STATIC_DIR / rel_path).resolve()
            if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Risorsa non trovata"})
                return
            mime, _ = mimetypes.guess_type(str(target))
            data = target.read_bytes()
            content_type = mime or "application/octet-stream"
            if content_type.startswith("text/") or "javascript" in content_type:
                content_type = f"{content_type}; charset=utf-8"
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            try:
                if path == "/":
                    self._serve_static("index.html")
                    return
                if path in ("/styles.css", "/app.js", "/logo.jpg"):
                    self._serve_static(path.lstrip("/"))
                    return
                if path == "/oauth/tiktok/callback":
                    self._handle_oauth_callback(qs)
                    return
                if path == "/api/bootstrap":
                    self._send_json(HTTPStatus.OK, _build_bootstrap_payload(ctx))
                    return
                if path == "/api/accounts":
                    self._handle_get_accounts(qs)
                    return
                if path == "/api/export.csv":
                    self._handle_export_csv(qs)
                    return
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Endpoint non trovato: {path}"})
            except TikTokApiError as exc:
                self._send_json(exc.status_code, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path

            try:
                body = self._read_json_body()
                if path == "/api/settings":
                    self._handle_save_settings(body)
                elif path == "/api/oauth/start":
                    self._handle_oauth_start(body)
                elif path == "/api/oauth/exchange":
                    self._handle_oauth_exchange(body)
                elif path == "/api/oauth/refresh":
                    self._handle_oauth_refresh()
                elif path == "/api/oauth/logout":
                    ctx.db.clear_token()
                    ctx.db.log_event("oauth_logout", "Sessione OAuth rimossa localmente.")
                    self._send_json(HTTPStatus.OK, {"ok": True, "bootstrap": _build_bootstrap_payload(ctx)})
                elif path == "/api/portability/request":
                    self._handle_portability_request(body)
                elif path == "/api/portability/check":
                    self._handle_portability_check(body)
                elif path == "/api/portability/download":
                    self._handle_portability_download(body)
                elif path == "/api/archive/import-upload":
                    self._handle_import_upload(body)
                elif path == "/api/accounts/flags":
                    self._handle_account_flags(body)
                elif path == "/api/accounts/open-batch":
                    self._handle_open_batch(body)
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Endpoint non trovato: {path}"})
            except TikTokApiError as exc:
                ctx.db.log_event("tiktok_api_error", str(exc))
                self._send_json(exc.status_code, {"error": str(exc)})
            except (ValueError, FileNotFoundError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        # --- Handlers ---

        def _handle_oauth_callback(self, qs: dict[str, list[str]]) -> None:
            err = qs.get("error", [""])[0]
            err_desc = qs.get("error_description", [""])[0]
            if err:
                safe_msg = html.escape(f"{err}: {err_desc}")
                self._send_html(
                    HTTPStatus.BAD_REQUEST,
                    f"<h2>Autorizzazione TikTok rifiutata</h2><p>{safe_msg}</p><p><a href='/'>Torna a SentineL</a></p>",
                )
                return

            code = qs.get("code", [""])[0]
            state = qs.get("state", [""])[0]
            if not code or not state:
                self._send_html(
                    HTTPStatus.BAD_REQUEST,
                    "<h2>Parametri OAuth mancanti</h2><p>Servono <code>code</code> e <code>state</code>.</p><p><a href='/'>Torna a SentineL</a></p>",
                )
                return

            session = ctx.tiktok.consume_state(state)
            if not session:
                self._send_html(
                    HTTPStatus.BAD_REQUEST,
                    "<h2>State OAuth non valido o scaduto</h2><p><a href='/'>Torna a SentineL</a></p>",
                )
                return

            settings = ctx.get_effective_settings()
            token = ctx.tiktok.exchange_code(
                client_key=settings["client_key"],
                client_secret=settings["client_secret"],
                code=code,
                redirect_uri=session.redirect_uri,
                code_verifier=session.code_verifier,
            )
            ctx.db.save_token(token)
            ctx.db.log_event("oauth_connected", "Autorizzazione TikTok Official Connect completata.")
            self._send_html(
                HTTPStatus.OK,
                """
                <!doctype html><html lang="it"><head><meta charset="utf-8">
                <title>TikTok Connesso — SentineL</title>
                <meta http-equiv="refresh" content="2;url=/" />
                <style>body{font-family:system-ui,sans-serif;background:#0b101b;color:#e2e8f0;display:grid;place-items:center;height:100vh;margin:0}
                .card{background:#12192b;padding:2rem;border-radius:14px;border:1px solid #26324d;text-align:center;max-width:440px}
                a{color:#25f4ee}</style></head>
                <body><div class="card"><h2>TikTok autorizzato con successo</h2>
                <p>Token salvato in sicurezza nel database locale. Reindirizzamento alla dashboard...</p>
                <p><a href="/">Apri subito la dashboard</a></p></div></body></html>
                """,
            )

        def _handle_save_settings(self, body: dict[str, Any]) -> None:
            updates: dict[str, str] = {}
            for key in ("client_key", "redirect_uri", "scope", "data_format", "categories"):
                if key in body:
                    updates[key] = str(body[key]).strip()
            if body.get("clear_client_secret"):
                updates["client_secret"] = ""
            elif body.get("client_secret"):
                updates["client_secret"] = str(body["client_secret"]).strip()

            ctx.db.save_settings(updates)
            ctx.db.log_event("settings_saved", "Configurazione Official Connect aggiornata.")
            self._send_json(HTTPStatus.OK, {"ok": True, "bootstrap": _build_bootstrap_payload(ctx)})

        def _handle_oauth_start(self, body: dict[str, Any]) -> None:
            settings = ctx.get_effective_settings()
            url, state = ctx.tiktok.build_authorize_url(
                client_key=settings["client_key"],
                redirect_uri=settings["redirect_uri"],
                scope=settings["scope"],
                use_pkce=bool(body.get("use_pkce", True)),
            )
            if body.get("open_browser", True):
                webbrowser.open_new_tab(url)
            ctx.db.log_event("oauth_started", "Avviato flusso OAuth2 Login Kit verso TikTok.")
            self._send_json(HTTPStatus.OK, {"authorize_url": url, "state": state})

        def _handle_oauth_exchange(self, body: dict[str, Any]) -> None:
            raw_input = str(body.get("callback_url_or_code", "")).strip()
            if not raw_input:
                raise ValueError("Incolla l'URL di callback completo oppure l'authorization code.")

            code = raw_input
            state = str(body.get("state", "")).strip()
            if raw_input.startswith("http"):
                parsed = urllib.parse.urlparse(raw_input)
                q = urllib.parse.parse_qs(parsed.query)
                code = q.get("code", [""])[0]
                state = state or q.get("state", [""])[0]

            session = ctx.tiktok.consume_state(state) if state else None
            settings = ctx.get_effective_settings()
            redirect_uri = session.redirect_uri if session else settings["redirect_uri"]
            verifier = session.code_verifier if session else None

            token = ctx.tiktok.exchange_code(
                client_key=settings["client_key"],
                client_secret=settings["client_secret"],
                code=code,
                redirect_uri=redirect_uri,
                code_verifier=verifier,
            )
            ctx.db.save_token(token)
            ctx.db.log_event("oauth_connected", "Token OAuth2 scambiato e salvato localmente.")
            self._send_json(HTTPStatus.OK, {"ok": True, "bootstrap": _build_bootstrap_payload(ctx)})

        def _handle_oauth_refresh(self) -> None:
            token = ctx.db.get_token()
            if not token or not token.get("refresh_token"):
                raise ValueError("Nessun refresh token disponibile.")
            settings = ctx.get_effective_settings()
            refreshed = ctx.tiktok.refresh_token(
                client_key=settings["client_key"],
                client_secret=settings["client_secret"],
                refresh_token_value=token["refresh_token"],
            )
            ctx.db.save_token(refreshed)
            ctx.db.log_event("oauth_refreshed", "Access token TikTok rinnovato.")
            self._send_json(HTTPStatus.OK, {"ok": True, "bootstrap": _build_bootstrap_payload(ctx)})

        def _handle_portability_request(self, body: dict[str, Any]) -> None:
            token = ctx.db.get_token()
            if not token or not token.get("access_token"):
                raise ValueError("Connetti prima TikTok tramite Login Kit OAuth2.")
            settings = ctx.get_effective_settings()
            data_format = str(body.get("data_format") or settings.get("data_format") or "json")
            raw_cats = body.get("categories") or settings.get("categories", "profile,activity").split(",")
            categories = [str(c).strip() for c in raw_cats if str(c).strip()]

            data = ctx.tiktok.add_data_request(token["access_token"], data_format=data_format, categories=categories)
            request_id = str(data.get("request_id", ""))
            if not request_id:
                raise TikTokApiError("TikTok non ha restituito un request_id valido.")
            ctx.db.upsert_data_request(
                request_id=request_id,
                status="pending",
                data_format=data_format,
                categories=categories,
            )
            ctx.db.log_event("portability_requested", f"Richiesta Data Portability creata: {request_id}")
            self._send_json(HTTPStatus.OK, {"request_id": request_id, "bootstrap": _build_bootstrap_payload(ctx)})

        def _handle_portability_check(self, body: dict[str, Any]) -> None:
            request_id = str(body.get("request_id", "")).strip()
            if not request_id:
                raise ValueError("Specifica un request_id da controllare.")
            token = ctx.db.get_token()
            if not token or not token.get("access_token"):
                raise ValueError("Access token mancante.")
            data = ctx.tiktok.check_data_request(token["access_token"], request_id)
            ctx.db.upsert_data_request(
                request_id=request_id,
                status=str(data.get("status", "unknown")),
                data_format=str(data.get("data_format", "json")),
                categories=data.get("category_selection_list") or [],
                apply_time=str(data.get("apply_time", "")),
                collect_time=str(data.get("collect_time", "")),
            )
            ctx.db.log_event("portability_checked", f"Stato richiesta {request_id}: {data.get('status')}")
            self._send_json(HTTPStatus.OK, {"data": data, "bootstrap": _build_bootstrap_payload(ctx)})

        def _handle_portability_download(self, body: dict[str, Any]) -> None:
            request_id = str(body.get("request_id", "")).strip()
            if not request_id:
                raise ValueError("Specifica un request_id da scaricare.")
            token = ctx.db.get_token()
            if not token or not token.get("access_token"):
                raise ValueError("Access token mancante.")

            dest_zip = ctx.downloads_dir / f"tiktok_portability_{request_id}.zip"
            ctx.tiktok.download_data_archive(token["access_token"], request_id, dest_zip)
            followers, following, files = parse_tiktok_archive(dest_zip)
            snap = ctx.db.create_snapshot(
                source="official_portability_api",
                label=f"Official Connect #{request_id}",
                followers=followers,
                following=following,
                request_id=request_id,
            )
            ctx.db.upsert_data_request(
                request_id=request_id,
                status="downloaded",
                zip_path=str(dest_zip),
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "snapshot": snap,
                    "parsed_files": files,
                    "bootstrap": _build_bootstrap_payload(ctx),
                },
            )

        def _handle_import_upload(self, body: dict[str, Any]) -> None:
            filename = Path(str(body.get("filename", "archive.zip"))).name
            content_b64 = str(body.get("content_base64", "")).strip()
            if not content_b64:
                raise ValueError("Contenuto archivio vuoto.")
            raw_bytes = base64.b64decode(content_b64)
            target = ctx.downloads_dir / f"imported_{filename}"
            target.write_bytes(raw_bytes)

            followers, following, files = parse_tiktok_archive(target)
            snap = ctx.db.create_snapshot(
                source="portability_archive_upload",
                label=f"Archivio {filename}",
                followers=followers,
                following=following,
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "snapshot": snap,
                    "parsed_files": files,
                    "bootstrap": _build_bootstrap_payload(ctx),
                },
            )

        def _handle_get_accounts(self, qs: dict[str, list[str]]) -> None:
            latest = ctx.db.get_latest_snapshot()
            snap_id_str = qs.get("snapshot_id", [""])[0]
            snapshot_id = int(snap_id_str) if snap_id_str.isdigit() else (int(latest["id"]) if latest else 0)
            if not snapshot_id:
                self._send_json(HTTPStatus.OK, {"total": 0, "items": [], "flag_counts": {}})
                return

            category = qs.get("category", ["non_followers"])[0]
            flag_filter = qs.get("flag_filter", ["all"])[0]
            query = qs.get("q", [""])[0]
            limit = max(1, min(500, int(qs.get("limit", ["100"])[0])))
            offset = max(0, int(qs.get("offset", ["0"])[0]))

            data = ctx.db.get_snapshot_accounts(
                snapshot_id=snapshot_id,
                category=category,
                flag_filter=flag_filter,
                query=query,
                limit=limit,
                offset=offset,
            )
            data["flag_counts"] = ctx.db.get_flag_counts(snapshot_id)
            data["snapshot_id"] = snapshot_id
            self._send_json(HTTPStatus.OK, data)

        def _handle_account_flags(self, body: dict[str, Any]) -> None:
            usernames = body.get("usernames") or []
            if not isinstance(usernames, list) or not usernames:
                raise ValueError("Seleziona almeno un account.")
            status = str(body.get("status", "")).strip()
            note = body.get("note")
            updated = ctx.db.set_account_flags(
                [str(u) for u in usernames],
                status=status,
                note=str(note) if note is not None else None,
            )
            self._send_json(HTTPStatus.OK, {"updated": updated, "bootstrap": _build_bootstrap_payload(ctx)})

        def _handle_open_batch(self, body: dict[str, Any]) -> None:
            usernames = [str(u).strip().lstrip("@").lower() for u in (body.get("usernames") or []) if str(u).strip()]
            if not usernames:
                raise ValueError("Seleziona almeno un account da aprire.")
            # Massimo 5 schede per lotto per non bloccare il browser e ridurre il rischio di rate-limit TikTok
            batch = usernames[:5]
            opened_urls: list[str] = []
            for uname in batch:
                url = f"https://www.tiktok.com/@{uname}"
                webbrowser.open_new_tab(url)
                opened_urls.append(url)
            if body.get("mark_queued", True):
                ctx.db.set_account_flags(batch, status="queued")
            ctx.db.log_event("open_batch", f"Aperti {len(opened_urls)} profili nel browser predefinito.")
            self._send_json(
                HTTPStatus.OK,
                {
                    "opened_urls": opened_urls,
                    "truncated": len(usernames) > len(batch),
                    "bootstrap": _build_bootstrap_payload(ctx),
                },
            )

        def _handle_export_csv(self, qs: dict[str, list[str]]) -> None:
            latest = ctx.db.get_latest_snapshot()
            snap_id_str = qs.get("snapshot_id", [""])[0]
            snapshot_id = int(snap_id_str) if snap_id_str.isdigit() else (int(latest["id"]) if latest else 0)
            if not snapshot_id:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Nessuno snapshot disponibile."})
                return

            category = qs.get("category", ["non_followers"])[0]
            flag_filter = qs.get("flag_filter", ["all"])[0]
            query = qs.get("q", [""])[0]

            data = ctx.db.get_snapshot_accounts(
                snapshot_id=snapshot_id,
                category=category,
                flag_filter=flag_filter,
                query=query,
                limit=20000,
                offset=0,
            )

            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["username", "display_name", "profile_url", "is_following", "is_follower", "flag_status", "following_at", "follower_at", "note"])
            for row in data["items"]:
                writer.writerow([
                    row["username"],
                    row["display_name"],
                    row["profile_url"],
                    row["is_following"],
                    row["is_follower"],
                    row["flag_status"],
                    row["following_at"],
                    row["follower_at"],
                    row["note"],
                ])
            csv_bytes = buf.getvalue().encode("utf-8-sig")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", f'attachment; filename="sentinel_{category}_snap{snapshot_id}.csv"')
            self.send_header("Content-Length", str(len(csv_bytes)))
            self.end_headers()
            self.wfile.write(csv_bytes)

    return SentinelHandler


class ExclusiveThreadingHTTPServer(ThreadingHTTPServer):
    """Server HTTP locale che non sovrascrive porte già occupate su Windows."""

    allow_reuse_address = False


def _is_port_free(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.2)
        if probe.connect_ex((host, port)) == 0:
            return False
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as test_bind:
        try:
            test_bind.bind((host, port))
            return True
        except OSError:
            return False


def find_available_port(host: str, preferred_port: int = 8942) -> int:
    """Trova la prima porta libera a partire da preferred_port."""
    if preferred_port == 0:
        return 0
    for candidate in range(preferred_port, preferred_port + 30):
        if _is_port_free(host, candidate):
            return candidate
    return 0


def create_server(base_dir: Path, host: str = "127.0.0.1", port: int = 8942, db_path: Path | None = None) -> tuple[ThreadingHTTPServer, AppContext]:
    """Crea un'istanza configurata del server HTTP locale su una porta libera."""
    ctx = AppContext(base_dir=base_dir, db_path=db_path)
    chosen_port = find_available_port(host, port)
    server = ExclusiveThreadingHTTPServer((host, chosen_port), make_handler(ctx))
    return server, ctx
