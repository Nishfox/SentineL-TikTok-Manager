"""Parser archivi ZIP/JSON TikTok Data Portability e generatore dataset Demo."""

from __future__ import annotations

import json
import random
import re
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

USERNAME_KEYS = ("UserName", "username", "user_name", "unique_id", "handle", "Handle", "name")
DISPLAY_KEYS = ("DisplayName", "display_name", "nickname", "NickName")
DATE_KEYS = ("Date", "date", "Timestamp", "timestamp", "created_at")
URL_KEYS = ("Link", "link", "profile_url", "url")

FOLLOWER_HINTS = ("follower", "followers", "fanslist", "fans_list", "follower_list")
FOLLOWING_HINTS = ("following", "following_list", "followinglist")


def normalize_username(raw: str) -> str:
    """Normalizza un handle TikTok (rimuove URL, @, spazi, converte in minuscolo)."""
    text = str(raw or "").strip()
    if not text:
        return ""
    match = re.search(r"tiktok\.com/@([A-Za-z0-9._]+)", text)
    if match:
        text = match.group(1)
    text = text.lstrip("@").strip().lower()
    if not re.match(r"^[a-z0-9._]{1,64}$", text):
        return ""
    return text


def _extract_entry(item: Any) -> tuple[str, dict[str, str]] | None:
    if isinstance(item, str):
        uname = normalize_username(item)
        if not uname:
            return None
        return uname, {
            "display_name": uname,
            "date": "",
            "profile_url": f"https://www.tiktok.com/@{uname}",
        }

    if not isinstance(item, dict):
        return None

    raw_user = ""
    for key in USERNAME_KEYS:
        if item.get(key):
            raw_user = str(item[key])
            break

    raw_url = ""
    for key in URL_KEYS:
        if item.get(key):
            raw_url = str(item[key])
            break

    uname = normalize_username(raw_user) or normalize_username(raw_url)
    if not uname:
        return None

    display_name = ""
    for key in DISPLAY_KEYS:
        if item.get(key):
            display_name = str(item[key]).strip()
            break

    date_val = ""
    for key in DATE_KEYS:
        if item.get(key):
            date_val = str(item[key]).strip()
            break

    profile_url = raw_url if raw_url.startswith("http") else f"https://www.tiktok.com/@{uname}"
    return uname, {
        "display_name": display_name or uname,
        "date": date_val,
        "profile_url": profile_url,
    }


def _classify_path(path_parts: list[str]) -> str | None:
    joined = "/".join(p.lower().replace(" ", "_") for p in path_parts)
    # Controllo più specifico prima: "following" vs "follower"
    if any(hint in joined for hint in FOLLOWING_HINTS):
        return "following"
    if any(hint in joined for hint in FOLLOWER_HINTS):
        return "followers"
    return None


def _walk_json(
    node: Any,
    path_parts: list[str],
    followers: dict[str, dict[str, str]],
    following: dict[str, dict[str, str]],
) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            _walk_json(value, [*path_parts, str(key)], followers, following)
    elif isinstance(node, list):
        bucket = _classify_path(path_parts)
        if bucket is None:
            return
        target = followers if bucket == "followers" else following
        for item in node:
            parsed = _extract_entry(item)
            if parsed:
                uname, info = parsed
                if uname not in target or (info["date"] and not target[uname]["date"]):
                    target[uname] = info


def parse_tiktok_archive(file_path: str | Path) -> tuple[dict[str, dict[str, str]], dict[str, dict[str, str]], list[str]]:
    """
    Estrae follower e following da un file .zip o .json restituito da TikTok Data Portability API.
    Restituisce (followers_dict, following_dict, parsed_files).
    """
    path = Path(file_path)
    if not path.exists():
        raise FileNotFoundError(f"File non trovato: {path}")

    followers: dict[str, dict[str, str]] = {}
    following: dict[str, dict[str, str]] = {}
    parsed_files: list[str] = []

    if path.suffix.lower() == ".json":
        data = json.loads(path.read_text(encoding="utf-8"))
        _walk_json(data, [path.stem], followers, following)
        parsed_files.append(path.name)
    elif path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path, "r") as zf:
            for member in zf.namelist():
                if not member.lower().endswith(".json"):
                    continue
                try:
                    raw = zf.read(member).decode("utf-8")
                    data = json.loads(raw)
                except (UnicodeDecodeError, json.JSONDecodeError):
                    continue
                hint_parts = [p for p in Path(member).with_suffix("").parts if p]
                _walk_json(data, hint_parts, followers, following)
                parsed_files.append(member)
    else:
        raise ValueError("Formato file non supportato: usare un archivio .zip o .json di TikTok.")

    if not parsed_files:
        raise ValueError("Nessun file JSON valido trovato nell'archivio.")

    if not followers and not following:
        raise ValueError(
            "Archivio letto, ma non sono stati trovati elenchi Follower o Following riconoscibili."
        )

    return followers, following, parsed_files


def generate_demo_archive(
    output_zip: str | Path,
    following_total: int = 400,
    followers_total: int = 200,
    seed: int = 42,
    drop_some_followers: int = 0,
) -> Path:
    """
    Genera un archivio .zip compatibile con la struttura TikTok Data Portability JSON
    per testare la dashboard localmente prima dell'approvazione su TikTok for Developers.
    """
    rng = random.Random(seed)
    out = Path(output_zip)
    out.parent.mkdir(parents=True, exist_ok=True)

    mutual_target = min(following_total, followers_total) - max(0, int(followers_total * 0.15))
    mutual_target = max(1, mutual_target)
    only_following = max(0, following_total - mutual_target)
    only_followers = max(0, followers_total - mutual_target)

    base_dt = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)

    def make_date(idx: int) -> str:
        dt = base_dt - timedelta(days=rng.randint(1, 360), minutes=idx % 60)
        return dt.strftime("%Y-%m-%d %H:%M:%S")

    prefixes = ["marco", "giulia", "luca", "sofia", "ale", "chiara", "matte", "fede", "vale", "nik", "teo", "elena"]
    topics = ["tech", "music", "fit", "cook", "travel", "art", "gaming", "vlog", "photo", "studio", "daily", "beats"]

    used: set[str] = set()

    def next_handle(i: int, tag: str) -> str:
        while True:
            handle = f"{prefixes[i % len(prefixes)]}.{topics[(i * 3) % len(topics)]}.{tag}{i:04d}"
            if handle not in used:
                used.add(handle)
                return handle

    mutual_handles = [next_handle(i, "m") for i in range(mutual_target)]
    non_follower_handles = [next_handle(i, "nf") for i in range(only_following)]
    fan_handles = [next_handle(i, "fan") for i in range(only_followers)]

    active_mutuals = mutual_handles[drop_some_followers:] if drop_some_followers > 0 else mutual_handles

    fans_list = [
        {"Date": make_date(i), "UserName": h}
        for i, h in enumerate([*active_mutuals, *fan_handles])
    ]
    following_list = [
        {"Date": make_date(i), "UserName": h}
        for i, h in enumerate([*mutual_handles, *non_follower_handles])
    ]

    payload = {
        "Activity": {
            "Follower List": {"FansList": fans_list},
            "Following List": {"Following": following_list},
        },
        "Profile": {
            "Profile Information": {
                "ProfileMap": {
                    "userName": "sentinel_demo_account",
                    "displayName": "SentineL Demo User",
                }
            }
        },
    }

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("user_data_tiktok.json", json.dumps(payload, indent=2))

    return out
