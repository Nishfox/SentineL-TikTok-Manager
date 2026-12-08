"""Entrypoint per SentineL TikTok Manager — Official Connect V1.0."""

from __future__ import annotations

import argparse
import threading
import webbrowser
from pathlib import Path

from sentinel_tiktok.server import create_server


def main() -> None:
    parser = argparse.ArgumentParser(description="SentineL TikTok Manager — Official Connect V1.0")
    parser.add_argument("--host", default="127.0.0.1", help="Host locale (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8942, help="Porta HTTP locale preferita (default: 8942)")
    parser.add_argument("--no-browser", action="store_true", help="Non aprire automaticamente il browser")
    args = parser.parse_args()

    base_dir = Path(__file__).resolve().parent
    server, _ctx = create_server(base_dir=base_dir, host=args.host, port=args.port)
    actual_port = server.server_address[1]
    url = f"http://{args.host}:{actual_port}/"

    print("============================================================")
    print(" SentineL TikTok Manager — Official Connect V1.0")
    print(f" Dashboard attiva su: {url}")
    print(" Premi CTRL+C per chiudere il server.")
    print("============================================================")

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open_new_tab(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nChiusura server in corso...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
