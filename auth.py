"""One-time OAuth setup script for Strava (activity:read_all)."""

import http.server
import socketserver
import urllib.parse
import webbrowser
from pathlib import Path

from strava_client import (
    ENV_PATH,
    STRAVA_AUTH_URL,
    TOKENS_PATH,
    exchange_code,
    get_credentials,
    refresh_access_token,
)

REDIRECT_PORT = 8000
REDIRECT_URI = f"http://localhost:{REDIRECT_PORT}/exchange_token"


def ensure_env_file() -> None:
    """Ensure .env exists and has Client ID and Secret."""
    if not ENV_PATH.exists():
        print("Creating strava-running/.env ...")
        client_id = input("Enter your Strava Client ID: ").strip()
        client_secret = input("Enter your Strava Client Secret: ").strip()
        refresh_token = input(
            "Optional: paste existing STRAVA_REFRESH_TOKEN (or press Enter to login via browser): "
        ).strip()
        lines = [
            f"STRAVA_CLIENT_ID={client_id}",
            f"STRAVA_CLIENT_SECRET={client_secret}",
        ]
        if refresh_token:
            lines.append(f"STRAVA_REFRESH_TOKEN={refresh_token}")
        ENV_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")


class _CallbackHandler(http.server.BaseHTTPRequestHandler):
    auth_code: str = ""
    auth_error: str = ""

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/exchange_token":
            self.send_response(404)
            self.end_headers()
            return

        params = urllib.parse.parse_qs(parsed.query)
        if "error" in params:
            _CallbackHandler.auth_error = params["error"][0]
            body = b"<h2>Strava authorization cancelled or failed. You can close this tab.</h2>"
        elif "code" in params:
            _CallbackHandler.auth_code = params["code"][0]
            body = b"<h2>Strava connected! You can close this tab and return to your terminal.</h2>"
        else:
            _CallbackHandler.auth_error = "missing_code"
            body = b"<h2>Missing authorization code.</h2>"

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        return  # Keep terminal output clean


def main() -> None:
    ensure_env_file()
    client_id, _, env_refresh = get_credentials()

    if env_refresh:
        print("Found STRAVA_REFRESH_TOKEN in .env — refreshing access token...")
        tokens = refresh_access_token(env_refresh)
        print(f"Success! Tokens saved to {TOKENS_PATH}")
        if "athlete" in tokens:
            a = tokens["athlete"]
            print(f"Connected as: {a.get('firstname', '')} {a.get('lastname', '')} (ID: {a.get('id')})")
        return

    auth_params = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "response_type": "code",
            "redirect_uri": REDIRECT_URI,
            "approval_prompt": "force",
            "scope": "activity:read_all",
        }
    )
    auth_url = f"{STRAVA_AUTH_URL}?{auth_params}"

    print("\n1. Opening Strava authorization in your browser...")
    print(f"   If it doesn't open automatically, visit:\n   {auth_url}\n")
    print(f"2. Waiting for Strava callback on {REDIRECT_URI} ...")
    webbrowser.open(auth_url)

    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", REDIRECT_PORT), _CallbackHandler) as httpd:
        while not _CallbackHandler.auth_code and not _CallbackHandler.auth_error:
            httpd.handle_request()

    if _CallbackHandler.auth_error:
        raise RuntimeError(f"Authorization failed: {_CallbackHandler.auth_error}")

    print("3. Exchanging authorization code for tokens...")
    tokens = exchange_code(_CallbackHandler.auth_code)
    print(f"Success! Tokens saved to {TOKENS_PATH}")
    if "athlete" in tokens:
        a = tokens["athlete"]
        print(f"Connected as: {a.get('firstname', '')} {a.get('lastname', '')} (ID: {a.get('id')})")


if __name__ == "__main__":
    main()
