"""Gestione persistenza SQLite locale per SentineL TikTok Manager."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


def utc_now_iso() -> str:
    """Restituisce il timestamp UTC corrente in formato ISO 8601."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Database:
    """Wrapper thread-safe su SQLite per storico follower/following e stato OAuth."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=15.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            with conn:
                yield conn
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS oauth_tokens (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    open_id TEXT,
                    access_token TEXT,
                    refresh_token TEXT,
                    token_type TEXT,
                    scope TEXT,
                    expires_at TEXT,
                    refresh_expires_at TEXT,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS data_requests (
                    request_id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    data_format TEXT NOT NULL,
                    categories_json TEXT NOT NULL,
                    apply_time TEXT,
                    collect_time TEXT,
                    zip_path TEXT,
                    error_message TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source TEXT NOT NULL,
                    request_id TEXT,
                    label TEXT NOT NULL,
                    followers_count INTEGER NOT NULL,
                    following_count INTEGER NOT NULL,
                    mutual_count INTEGER NOT NULL,
                    non_followers_count INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS snapshot_accounts (
                    snapshot_id INTEGER NOT NULL,
                    username TEXT NOT NULL,
                    display_name TEXT NOT NULL DEFAULT '',
                    profile_url TEXT NOT NULL,
                    is_follower INTEGER NOT NULL DEFAULT 0,
                    is_following INTEGER NOT NULL DEFAULT 0,
                    follower_at TEXT NOT NULL DEFAULT '',
                    following_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (snapshot_id, username),
                    FOREIGN KEY (snapshot_id) REFERENCES snapshots(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_snapshot_accounts_lookup
                    ON snapshot_accounts(snapshot_id, is_following, is_follower);

                CREATE TABLE IF NOT EXISTS account_flags (
                    username TEXT PRIMARY KEY,
                    status TEXT NOT NULL DEFAULT 'active',
                    note TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_type TEXT NOT NULL,
                    message TEXT NOT NULL,
                    details_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                """
            )

    # --- Settings ---

    def get_settings(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        return {row["key"]: row["value"] for row in rows}

    def save_settings(self, values: dict[str, str]) -> None:
        now = utc_now_iso()
        with self._connect() as conn:
            for key, value in values.items():
                conn.execute(
                    """
                    INSERT INTO settings(key, value, updated_at)
                    VALUES(?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value = excluded.value,
                        updated_at = excluded.updated_at
                    """,
                    (key, value, now),
                )

    # --- OAuth Tokens ---

    def save_token(self, token_data: dict[str, Any]) -> None:
        now = utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO oauth_tokens(
                    id, open_id, access_token, refresh_token, token_type,
                    scope, expires_at, refresh_expires_at, updated_at
                )
                VALUES(1, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    open_id = excluded.open_id,
                    access_token = excluded.access_token,
                    refresh_token = excluded.refresh_token,
                    token_type = excluded.token_type,
                    scope = excluded.scope,
                    expires_at = excluded.expires_at,
                    refresh_expires_at = excluded.refresh_expires_at,
                    updated_at = excluded.updated_at
                """,
                (
                    str(token_data.get("open_id", "")),
                    str(token_data.get("access_token", "")),
                    str(token_data.get("refresh_token", "")),
                    str(token_data.get("token_type", "Bearer")),
                    str(token_data.get("scope", "")),
                    str(token_data.get("expires_at", "")),
                    str(token_data.get("refresh_expires_at", "")),
                    now,
                ),
            )

    def get_token(self) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM oauth_tokens WHERE id = 1").fetchone()
        return dict(row) if row else None

    def clear_token(self) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM oauth_tokens WHERE id = 1")

    # --- Data Requests ---

    def upsert_data_request(
        self,
        request_id: str,
        status: str,
        data_format: str = "json",
        categories: list[str] | None = None,
        apply_time: str = "",
        collect_time: str = "",
        zip_path: str = "",
        error_message: str = "",
    ) -> None:
        now = utc_now_iso()
        cats_json = json.dumps(categories or ["profile", "activity"])
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO data_requests(
                    request_id, status, data_format, categories_json,
                    apply_time, collect_time, zip_path, error_message,
                    created_at, updated_at
                )
                VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(request_id) DO UPDATE SET
                    status = excluded.status,
                    apply_time = CASE WHEN excluded.apply_time <> '' THEN excluded.apply_time ELSE data_requests.apply_time END,
                    collect_time = CASE WHEN excluded.collect_time <> '' THEN excluded.collect_time ELSE data_requests.collect_time END,
                    zip_path = CASE WHEN excluded.zip_path <> '' THEN excluded.zip_path ELSE data_requests.zip_path END,
                    error_message = excluded.error_message,
                    updated_at = excluded.updated_at
                """,
                (
                    str(request_id),
                    status,
                    data_format,
                    cats_json,
                    apply_time,
                    collect_time,
                    zip_path,
                    error_message,
                    now,
                    now,
                ),
            )

    def list_data_requests(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM data_requests ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        result = []
        for r in rows:
            item = dict(r)
            try:
                item["categories"] = json.loads(item.pop("categories_json", "[]"))
            except json.JSONDecodeError:
                item["categories"] = []
            result.append(item)
        return result

    # --- Snapshots & Accounts ---

    def create_snapshot(
        self,
        source: str,
        label: str,
        followers: dict[str, dict[str, str]],
        following: dict[str, dict[str, str]],
        request_id: str | None = None,
    ) -> dict[str, Any]:
        """Salva un nuovo snapshot unificando follower e following per username normalizzato."""
        all_usernames = set(followers.keys()) | set(following.keys())
        mutual_count = len(set(followers.keys()) & set(following.keys()))
        non_followers_count = len(set(following.keys()) - set(followers.keys()))
        now = utc_now_iso()

        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO snapshots(
                    source, request_id, label,
                    followers_count, following_count,
                    mutual_count, non_followers_count, created_at
                )
                VALUES(?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    source,
                    request_id,
                    label,
                    len(followers),
                    len(following),
                    mutual_count,
                    non_followers_count,
                    now,
                ),
            )
            snapshot_id = int(cur.lastrowid)

            rows = []
            for uname in sorted(all_usernames):
                f_info = followers.get(uname, {})
                g_info = following.get(uname, {})
                display_name = g_info.get("display_name") or f_info.get("display_name") or uname
                profile_url = (
                    g_info.get("profile_url")
                    or f_info.get("profile_url")
                    or f"https://www.tiktok.com/@{uname}"
                )
                rows.append(
                    (
                        snapshot_id,
                        uname,
                        display_name,
                        profile_url,
                        1 if uname in followers else 0,
                        1 if uname in following else 0,
                        f_info.get("date", ""),
                        g_info.get("date", ""),
                    )
                )

            conn.executemany(
                """
                INSERT INTO snapshot_accounts(
                    snapshot_id, username, display_name, profile_url,
                    is_follower, is_following, follower_at, following_at
                )
                VALUES(?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )

        self.log_event(
            "snapshot_created",
            f"Snapshot #{snapshot_id} ({label}): {len(following)} seguiti, {len(followers)} follower, {non_followers_count} non ti seguono.",
            {"snapshot_id": snapshot_id, "source": source},
        )
        return self.get_snapshot(snapshot_id)  # type: ignore[return-value]

    def get_snapshot(self, snapshot_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM snapshots WHERE id = ?", (snapshot_id,)).fetchone()
        return dict(row) if row else None

    def get_latest_snapshot(self) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM snapshots ORDER BY id DESC LIMIT 1").fetchone()
        return dict(row) if row else None

    def list_snapshots(self, limit: int = 25) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM snapshots ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_snapshot_accounts(
        self,
        snapshot_id: int,
        category: str = "non_followers",
        flag_filter: str = "all",
        query: str = "",
        limit: int = 200,
        offset: int = 0,
    ) -> dict[str, Any]:
        """Restituisce gli account filtrati per categoria, stato flag e ricerca testuale."""
        where_clauses = ["sa.snapshot_id = ?"]
        params: list[Any] = [snapshot_id]

        if category == "non_followers":
            where_clauses.append("sa.is_following = 1 AND sa.is_follower = 0")
        elif category == "mutual":
            where_clauses.append("sa.is_following = 1 AND sa.is_follower = 1")
        elif category == "followers_only":
            where_clauses.append("sa.is_following = 0 AND sa.is_follower = 1")
        elif category == "all_following":
            where_clauses.append("sa.is_following = 1")
        elif category == "all_followers":
            where_clauses.append("sa.is_follower = 1")

        if flag_filter != "all":
            if flag_filter == "active":
                where_clauses.append("COALESCE(af.status, 'active') = 'active'")
            else:
                where_clauses.append("COALESCE(af.status, 'active') = ?")
                params.append(flag_filter)

        clean_q = query.strip().lstrip("@").lower()
        if clean_q:
            where_clauses.append("(LOWER(sa.username) LIKE ? OR LOWER(sa.display_name) LIKE ?)")
            like_q = f"%{clean_q}%"
            params.extend([like_q, like_q])

        where_sql = " AND ".join(where_clauses)

        with self._connect() as conn:
            total_row = conn.execute(
                f"""
                SELECT COUNT(*) AS cnt
                FROM snapshot_accounts sa
                LEFT JOIN account_flags af ON af.username = sa.username
                WHERE {where_sql}
                """,
                params,
            ).fetchone()
            total = int(total_row["cnt"]) if total_row else 0

            rows = conn.execute(
                f"""
                SELECT
                    sa.username,
                    sa.display_name,
                    sa.profile_url,
                    sa.is_follower,
                    sa.is_following,
                    sa.follower_at,
                    sa.following_at,
                    COALESCE(af.status, 'active') AS flag_status,
                    COALESCE(af.note, '') AS note,
                    COALESCE(af.updated_at, '') AS flag_updated_at
                FROM snapshot_accounts sa
                LEFT JOIN account_flags af ON af.username = sa.username
                WHERE {where_sql}
                ORDER BY sa.following_at DESC, sa.username ASC
                LIMIT ? OFFSET ?
                """,
                [*params, limit, offset],
            ).fetchall()

        return {
            "total": total,
            "items": [dict(r) for r in rows],
        }

    def get_flag_counts(self, snapshot_id: int) -> dict[str, int]:
        """Conta i non-follower per stato locale (active, queued, removed, whitelist)."""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT COALESCE(af.status, 'active') AS status, COUNT(*) AS cnt
                FROM snapshot_accounts sa
                LEFT JOIN account_flags af ON af.username = sa.username
                WHERE sa.snapshot_id = ? AND sa.is_following = 1 AND sa.is_follower = 0
                GROUP BY COALESCE(af.status, 'active')
                """,
                (snapshot_id,),
            ).fetchall()
        counts = {"active": 0, "queued": 0, "removed": 0, "whitelist": 0}
        for row in rows:
            status = row["status"]
            if status in counts:
                counts[status] = int(row["cnt"])
        return counts

    def get_snapshot_diff(self, snapshot_id: int) -> dict[str, Any]:
        """Confronta lo snapshot corrente con quello immediatamente precedente."""
        with self._connect() as conn:
            prev = conn.execute(
                "SELECT id, label, created_at FROM snapshots WHERE id < ? ORDER BY id DESC LIMIT 1",
                (snapshot_id,),
            ).fetchone()
            if not prev:
                return {"has_previous": False, "recent_unfollowers": [], "new_followers": []}

            prev_id = int(prev["id"])
            unfollowers = conn.execute(
                """
                SELECT p.username, p.display_name, p.profile_url, p.follower_at
                FROM snapshot_accounts p
                LEFT JOIN snapshot_accounts c
                    ON c.snapshot_id = ? AND c.username = p.username
                WHERE p.snapshot_id = ?
                  AND p.is_follower = 1
                  AND COALESCE(c.is_follower, 0) = 0
                ORDER BY p.username ASC
                """,
                (snapshot_id, prev_id),
            ).fetchall()

            new_followers = conn.execute(
                """
                SELECT c.username, c.display_name, c.profile_url, c.follower_at
                FROM snapshot_accounts c
                LEFT JOIN snapshot_accounts p
                    ON p.snapshot_id = ? AND p.username = c.username
                WHERE c.snapshot_id = ?
                  AND c.is_follower = 1
                  AND COALESCE(p.is_follower, 0) = 0
                ORDER BY c.username ASC
                """,
                (prev_id, snapshot_id),
            ).fetchall()

        return {
            "has_previous": True,
            "previous_snapshot": dict(prev),
            "recent_unfollowers": [dict(r) for r in unfollowers],
            "new_followers": [dict(r) for r in new_followers],
        }

    # --- Flags (Whitelist / Queued / Removed) ---

    def set_account_flags(
        self,
        usernames: list[str],
        status: str,
        note: str | None = None,
    ) -> int:
        allowed = {"active", "whitelist", "queued", "removed"}
        if status not in allowed:
            raise ValueError(f"Stato non valido: {status}")
        cleaned = [u.strip().lstrip("@").lower() for u in usernames if u.strip()]
        if not cleaned:
            return 0
        now = utc_now_iso()
        with self._connect() as conn:
            for uname in cleaned:
                if note is None:
                    conn.execute(
                        """
                        INSERT INTO account_flags(username, status, note, updated_at)
                        VALUES(?, ?, '', ?)
                        ON CONFLICT(username) DO UPDATE SET
                            status = excluded.status,
                            updated_at = excluded.updated_at
                        """,
                        (uname, status, now),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO account_flags(username, status, note, updated_at)
                        VALUES(?, ?, ?, ?)
                        ON CONFLICT(username) DO UPDATE SET
                            status = excluded.status,
                            note = excluded.note,
                            updated_at = excluded.updated_at
                        """,
                        (uname, status, note, now),
                    )
        self.log_event(
            "flags_updated",
            f"Aggiornati {len(cleaned)} account a stato '{status}'.",
            {"count": len(cleaned), "status": status},
        )
        return len(cleaned)

    # --- Audit Log ---

    def log_event(
        self,
        event_type: str,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        now = utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO audit_log(event_type, message, details_json, created_at) VALUES(?, ?, ?, ?)",
                (event_type, message, json.dumps(details or {}), now),
            )

    def get_logs(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]
