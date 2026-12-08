"""Client ufficiale TikTok OAuth 2.0 (Login Kit) + Data Portability API (EEA)."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/"
TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
TIKTOK_DATA_ADD_URL = "https://open.tiktokapis.com/v2/user/data/add/?fields=request_id"
TIKTOK_DATA_CHECK_URL = (
    "https://open.tiktokapis.com/v2/user/data/check/"
    "?fields=request_id,status,apply_time,collect_time,data_format,category_selection_list"
)
TIKTOK_DATA_DOWNLOAD_URL = "https://open.tiktokapis.com/v2/user/data/download/"


class TikTokApiError(Exception):
    """Errore restituito dalle API TikTok o di configurazione OAuth."""

    def __init__(self, message: str, status_code: int = 400, raw_body: str = "") -> None:
        super().__init__(message)
        self.status_code = status_code
        self.raw_body = raw_body


@dataclass
class OAuthPendingSession:
    """Stato temporaneo PKCE + CSRF per validare il callback OAuth2."""

    state: str
    code_verifier: str
    redirect_uri: str
    created_at: datetime


def generate_pkce_pair() -> tuple[str, str]:
    """Genera (code_verifier, code_challenge) conforme a PKCE S256."""
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _iso_from_ttl(seconds: int | None) -> str:
    if not seconds:
        return ""
    return (datetime.now(timezone.utc) + timedelta(seconds=int(seconds))).replace(microsecond=0).isoformat()


def _parse_json_response(resp_bytes: bytes, status_code: int) -> dict[str, Any]:
    text = resp_bytes.decode("utf-8", errors="replace")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise TikTokApiError(f"Risposta non JSON da TikTok ({status_code}): {text[:300]}", status_code, text) from exc

    err_obj = payload.get("error")
    if isinstance(err_obj, dict) and err_obj.get("code") not in (None, "", "ok"):
        code = err_obj.get("code")
        msg = err_obj.get("message") or payload.get("error_description") or "Errore API TikTok"
        raise TikTokApiError(f"TikTok API [{code}]: {msg}", status_code, text)
    if isinstance(err_obj, str) and err_obj:
        desc = payload.get("error_description") or err_obj
        raise TikTokApiError(f"TikTok OAuth [{err_obj}]: {desc}", status_code, text)
    return payload


def _http_post_form(url: str, data: dict[str, str], timeout: int = 30) -> dict[str, Any]:
    encoded = urllib.parse.urlencode(data).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=encoded,
        method="POST",
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return _parse_json_response(resp.read(), resp.status)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            return _parse_json_response(body.encode("utf-8"), exc.code)
        except TikTokApiError as api_err:
            raise api_err
    except urllib.error.URLError as exc:
        raise TikTokApiError(f"Errore di rete verso TikTok: {exc.reason}", 502) from exc


def _http_post_json(url: str, access_token: str, body: dict[str, Any], timeout: int = 30) -> dict[str, Any]:
    payload = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return _parse_json_response(resp.read(), resp.status)
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        return _parse_json_response(err_body.encode("utf-8"), exc.code)
    except urllib.error.URLError as exc:
        raise TikTokApiError(f"Errore di rete verso TikTok: {exc.reason}", 502) from exc


class TikTokOfficialClient:
    """Gestisce OAuth2 e chiamate Data Portability API ufficiali di TikTok."""

    def __init__(self) -> None:
        self._pending: dict[str, OAuthPendingSession] = {}

    def build_authorize_url(
        self,
        client_key: str,
        redirect_uri: str,
        scope: str = "portability.postsandprofile.ongoing",
        use_pkce: bool = True,
    ) -> tuple[str, str]:
        """Crea la URL di autorizzazione Login Kit e registra lo state anti-CSRF."""
        clean_key = client_key.strip()
        clean_redirect = redirect_uri.strip()
        clean_scope = scope.strip() or "portability.postsandprofile.ongoing"

        if not clean_key or "INSERIRE" in clean_key:
            raise TikTokApiError("Inserisci una Client Key TikTok valida nelle impostazioni.")
        is_loopback = clean_redirect.startswith(("http://127.0.0.1:", "http://localhost:"))
        if not (clean_redirect.startswith("https://") or is_loopback):
            raise TikTokApiError(
                "Redirect URI non valida: usa una URI HTTPS pubblica oppure http://127.0.0.1:8942/oauth/tiktok/callback (Login Kit Desktop)."
            )

        state = secrets.token_urlsafe(24)
        verifier, challenge = generate_pkce_pair()
        self._pending[state] = OAuthPendingSession(
            state=state,
            code_verifier=verifier,
            redirect_uri=clean_redirect,
            created_at=datetime.now(timezone.utc),
        )

        params: dict[str, str] = {
            "client_key": clean_key,
            "scope": clean_scope,
            "response_type": "code",
            "redirect_uri": clean_redirect,
            "state": state,
        }
        if use_pkce:
            params["code_challenge"] = challenge
            params["code_challenge_method"] = "S256"

        query = urllib.parse.urlencode(params)
        return f"{TIKTOK_AUTH_URL}?{query}", state

    def consume_state(self, state: str) -> OAuthPendingSession | None:
        """Recupera e invalida la sessione OAuth associata allo state."""
        session = self._pending.pop(state, None)
        if not session:
            return None
        if datetime.now(timezone.utc) - session.created_at > timedelta(minutes=20):
            return None
        return session

    def exchange_code(
        self,
        client_key: str,
        client_secret: str,
        code: str,
        redirect_uri: str,
        code_verifier: str | None = None,
    ) -> dict[str, Any]:
        """Scambia il codice OAuth con access_token e refresh_token."""
        if not client_key.strip() or not client_secret.strip():
            raise TikTokApiError("Client Key e Client Secret sono obbligatori per lo scambio token.")
        if not code.strip():
            raise TikTokApiError("Authorization code mancante.")

        form: dict[str, str] = {
            "client_key": client_key.strip(),
            "client_secret": client_secret.strip(),
            "code": code.strip(),
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri.strip(),
        }
        if code_verifier:
            form["code_verifier"] = code_verifier

        payload = _http_post_form(TIKTOK_TOKEN_URL, form)
        return {
            "open_id": payload.get("open_id", ""),
            "access_token": payload.get("access_token", ""),
            "refresh_token": payload.get("refresh_token", ""),
            "token_type": payload.get("token_type", "Bearer"),
            "scope": payload.get("scope", ""),
            "expires_at": _iso_from_ttl(payload.get("expires_in")),
            "refresh_expires_at": _iso_from_ttl(payload.get("refresh_expires_in")),
        }

    def refresh_token(
        self,
        client_key: str,
        client_secret: str,
        refresh_token_value: str,
    ) -> dict[str, Any]:
        """Rinnova l'access_token usando il refresh_token."""
        if not refresh_token_value.strip():
            raise TikTokApiError("Refresh token non presente.")
        payload = _http_post_form(
            TIKTOK_TOKEN_URL,
            {
                "client_key": client_key.strip(),
                "client_secret": client_secret.strip(),
                "grant_type": "refresh_token",
                "refresh_token": refresh_token_value.strip(),
            },
        )
        return {
            "open_id": payload.get("open_id", ""),
            "access_token": payload.get("access_token", ""),
            "refresh_token": payload.get("refresh_token", refresh_token_value),
            "token_type": payload.get("token_type", "Bearer"),
            "scope": payload.get("scope", ""),
            "expires_at": _iso_from_ttl(payload.get("expires_in")),
            "refresh_expires_at": _iso_from_ttl(payload.get("refresh_expires_in")),
        }

    def add_data_request(
        self,
        access_token: str,
        data_format: str = "json",
        categories: list[str] | None = None,
    ) -> dict[str, Any]:
        """Invia richiesta di esportazione Data Portability API (/v2/user/data/add/)."""
        if not access_token.strip():
            raise TikTokApiError("Access token mancante: completa prima il login OAuth2.")
        body = {
            "data_format": data_format,
            "category_selection_list": categories or ["profile", "activity"],
        }
        res = _http_post_json(TIKTOK_DATA_ADD_URL, access_token.strip(), body)
        return res.get("data", res)

    def check_data_request(self, access_token: str, request_id: str) -> dict[str, Any]:
        """Verifica lo stato di preparazione dell'archivio (/v2/user/data/check/)."""
        if not access_token.strip():
            raise TikTokApiError("Access token mancante.")
        req_id_val: int | str = int(request_id) if str(request_id).isdigit() else str(request_id)
        res = _http_post_json(
            TIKTOK_DATA_CHECK_URL,
            access_token.strip(),
            {"request_id": req_id_val},
        )
        return res.get("data", res)

    def download_data_archive(
        self,
        access_token: str,
        request_id: str,
        destination_zip: str | Path,
        timeout: int = 120,
    ) -> Path:
        """Scarica lo stream ZIP dell'archivio pronto (/v2/user/data/download/)."""
        if not access_token.strip():
            raise TikTokApiError("Access token mancante.")
        req_id_val: int | str = int(request_id) if str(request_id).isdigit() else str(request_id)
        payload = json.dumps({"request_id": req_id_val}).encode("utf-8")
        req = urllib.request.Request(
            TIKTOK_DATA_DOWNLOAD_URL,
            data=payload,
            method="POST",
            headers={
                "Authorization": f"Bearer {access_token.strip()}",
                "Content-Type": "application/json",
            },
        )
        dest = Path(destination_zip)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                content_type = resp.headers.get("Content-Type", "").lower()
                if "application/json" in content_type:
                    _parse_json_response(resp.read(), resp.status)
                with dest.open("wb") as f:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        f.write(chunk)
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            _parse_json_response(err_body.encode("utf-8"), exc.code)
        except urllib.error.URLError as exc:
            raise TikTokApiError(f"Errore download archivio TikTok: {exc.reason}", 502) from exc

        return dest
