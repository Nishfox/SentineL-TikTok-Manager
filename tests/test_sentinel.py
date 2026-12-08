"""Test automatici per SentineL TikTok Manager."""

from __future__ import annotations

import base64
import json
import tempfile
import threading
import unittest
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

from sentinel_tiktok.db import Database
from sentinel_tiktok.parser import generate_demo_archive, normalize_username, parse_tiktok_archive
from sentinel_tiktok.server import create_server
from sentinel_tiktok.tiktok_api import TikTokApiError, TikTokOfficialClient


class TestParserAndDb(unittest.TestCase):
    def test_normalize_username(self) -> None:
        self.assertEqual(normalize_username("@Mario.Rossi "), "mario.rossi")
        self.assertEqual(normalize_username("https://www.tiktok.com/@Luca_99?lang=it"), "luca_99")
        self.assertEqual(normalize_username(""), "")

    def test_parse_demo_archive_and_diff(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            db = Database(tmp_path / "test.db")

            zip1 = generate_demo_archive(tmp_path / "snap1.zip", following_total=40, followers_total=20, seed=1)
            f1, g1, files1 = parse_tiktok_archive(zip1)
            self.assertEqual(len(g1), 40)
            self.assertEqual(len(f1), 20)
            self.assertIn("user_data_tiktok.json", files1)

            snap1 = db.create_snapshot("demo", "Snap 1", f1, g1)
            self.assertGreater(snap1["non_followers_count"], 0)

            zip2 = generate_demo_archive(
                tmp_path / "snap2.zip",
                following_total=40,
                followers_total=20,
                seed=1,
                drop_some_followers=3,
            )
            f2, g2, _ = parse_tiktok_archive(zip2)
            snap2 = db.create_snapshot("demo", "Snap 2", f2, g2)

            diff = db.get_snapshot_diff(snap2["id"])
            self.assertTrue(diff["has_previous"])
            self.assertEqual(len(diff["recent_unfollowers"]), 3)

            nf = db.get_snapshot_accounts(snap2["id"], category="non_followers", limit=5)
            target_user = nf["items"][0]["username"]
            db.set_account_flags([target_user], "whitelist", "Amico")
            wl = db.get_snapshot_accounts(snap2["id"], category="non_followers", flag_filter="whitelist")
            self.assertEqual(wl["total"], 1)
            self.assertEqual(wl["items"][0]["username"], target_user)

    def test_parse_split_zip_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            zip_path = Path(tmp) / "split.zip"
            with zipfile.ZipFile(zip_path, "w") as zf:
                zf.writestr("Profile/Follower.json", json.dumps([{"UserName": "@Alpha_1"}]))
                zf.writestr("Activity/Following.json", json.dumps([{"UserName": "@Alpha_1"}, {"UserName": "@Beta_2"}]))
            followers, following, _ = parse_tiktok_archive(zip_path)
            self.assertEqual(set(followers.keys()), {"alpha_1"})
            self.assertEqual(set(following.keys()), {"alpha_1", "beta_2"})


class TestTikTokOAuthClient(unittest.TestCase):
    def test_authorize_url_and_state(self) -> None:
        client = TikTokOfficialClient()
        with self.assertRaises(TikTokApiError):
            client.build_authorize_url("key123", "http://insecure.example.com/cb")

        loopback_url, loopback_state = client.build_authorize_url(
            client_key="aw_test_key",
            redirect_uri="http://127.0.0.1:8942/oauth/tiktok/callback",
            scope="user.info.basic",
        )
        self.assertIn("127.0.0.1", loopback_url)
        self.assertIsNotNone(client.consume_state(loopback_state))

        url, state = client.build_authorize_url(
            client_key="aw_test_key",
            redirect_uri="https://example.com/oauth/tiktok/callback",
            scope="portability.postsandprofile.ongoing",
        )
        parsed = urllib.parse.urlparse(url)
        qs = urllib.parse.parse_qs(parsed.query)
        self.assertEqual(qs["client_key"][0], "aw_test_key")
        self.assertEqual(qs["code_challenge_method"][0], "S256")
        self.assertEqual(qs["state"][0], state)

        session = client.consume_state(state)
        self.assertIsNotNone(session)
        self.assertIsNone(client.consume_state(state))


class TestLocalHttpServer(unittest.TestCase):
    def test_end_to_end_http_flow(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            server, _ctx = create_server(base_dir=tmp_path, host="127.0.0.1", port=0)
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{port}"
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            try:
                with opener.open(f"{base_url}/") as resp:
                    html_body = resp.read().decode("utf-8")
                    self.assertIn("SentineL TikTok Manager", html_body)

                req = urllib.request.Request(
                    f"{base_url}/api/settings",
                    data=json.dumps({
                        "client_key": "aw_key_demo",
                        "client_secret": "super_secret_val",
                        "redirect_uri": "https://example.org/oauth/tiktok/callback",
                    }).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with opener.open(req) as resp:
                    settings_res = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(settings_res["bootstrap"]["settings"]["has_client_secret"])
                    self.assertNotIn("super_secret_val", json.dumps(settings_res))

                archive_zip = generate_demo_archive(tmp_path / "real_like.zip", following_total=60, followers_total=30)
                archive_b64 = base64.b64encode(archive_zip.read_bytes()).decode("ascii")
                import_req = urllib.request.Request(
                    f"{base_url}/api/archive/import-upload",
                    data=json.dumps({"filename": "real_like.zip", "content_base64": archive_b64}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with opener.open(import_req) as resp:
                    import_res = json.loads(resp.read().decode("utf-8"))
                    snap_id = import_res["snapshot"]["id"]
                    self.assertEqual(import_res["snapshot"]["following_count"], 60)
                    self.assertEqual(import_res["snapshot"]["followers_count"], 30)

                with opener.open(f"{base_url}/api/accounts?snapshot_id={snap_id}&category=non_followers") as resp:
                    acc_res = json.loads(resp.read().decode("utf-8"))
                    self.assertGreater(acc_res["total"], 0)
                    first_user = acc_res["items"][0]["username"]

                flag_req = urllib.request.Request(
                    f"{base_url}/api/accounts/flags",
                    data=json.dumps({"usernames": [first_user], "status": "removed"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with opener.open(flag_req) as resp:
                    flag_res = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(flag_res["updated"], 1)

                with opener.open(f"{base_url}/api/export.csv?snapshot_id={snap_id}&category=non_followers") as resp:
                    csv_text = resp.read().decode("utf-8-sig")
                    self.assertIn("username,display_name", csv_text)
                    self.assertIn(first_user, csv_text)
            finally:
                server.shutdown()
                server.server_close()

    def test_skips_occupied_port(self) -> None:
        with tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            srv1, _ = create_server(base_dir=Path(tmp1), host="127.0.0.1", port=0)
            occupied_port = srv1.server_address[1]
            try:
                srv2, _ = create_server(base_dir=Path(tmp2), host="127.0.0.1", port=occupied_port)
                try:
                    self.assertNotEqual(srv2.server_address[1], occupied_port)
                finally:
                    srv2.server_close()
            finally:
                srv1.server_close()


if __name__ == "__main__":
    unittest.main()
