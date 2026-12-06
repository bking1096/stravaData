"""Minimal zero-dependency Strava API v3 client with OAuth token refresh."""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Optional

BASE_DIR = Path(__file__).resolve().parent
ENV_PATH = BASE_DIR / ".env"
TOKENS_PATH = BASE_DIR / "tokens.json"

STRAVA_AUTH_URL = "https://www.strava.com/oauth/authorize"
STRAVA_TOKEN_URL = "https://www.strava.com/oauth/token"
STRAVA_API_BASE = "https://www.strava.com/api/v3"

DEFAULT_STREAM_KEYS = [
    "time",
    "distance",
    "velocity_smooth",
    "heartrate",
    "cadence",
    "altitude",
    "grade_smooth",
    "latlng",
]


def load_env(env_path: Path = ENV_PATH) -> dict[str, str]:
    """Load key=value pairs from .env into a dict and os.environ."""
    values: dict[str, str] = {}
    if not env_path.exists():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        values[key] = val
        os.environ.setdefault(key, val)
    return values


def get_credentials() -> tuple[str, str, Optional[str]]:
    """Return (client_id, client_secret, optional_refresh_token) from .env or environment."""
    load_env()
    client_id = os.environ.get("STRAVA_CLIENT_ID", "").strip()
    client_secret = os.environ.get("STRAVA_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("STRAVA_REFRESH_TOKEN", "").strip() or None
    if not client_id or client_id == "your_client_id_here":
        raise RuntimeError("Missing STRAVA_CLIENT_ID in strava-running/.env")
    if not client_secret or client_secret == "your_client_secret_here":
        raise RuntimeError("Missing STRAVA_CLIENT_SECRET in strava-running/.env")
    return client_id, client_secret, refresh_token


def _post_form(url: str, data: dict[str, str]) -> dict[str, Any]:
    encoded = urllib.parse.urlencode(data).encode("utf-8")
    req = urllib.request.Request(url, data=encoded, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Strava HTTP {exc.code} on {url}: {body}") from exc


def save_tokens(token_payload: dict[str, Any], path: Path = TOKENS_PATH) -> dict[str, Any]:
    """Persist OAuth tokens to tokens.json."""
    data = {
        "access_token": token_payload["access_token"],
        "refresh_token": token_payload["refresh_token"],
        "expires_at": token_payload["expires_at"],
        "token_type": token_payload.get("token_type", "Bearer"),
    }
    if "athlete" in token_payload:
        data["athlete"] = {
            "id": token_payload["athlete"].get("id"),
            "username": token_payload["athlete"].get("username"),
            "firstname": token_payload["athlete"].get("firstname"),
            "lastname": token_payload["athlete"].get("lastname"),
        }
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return data


def exchange_code(code: str) -> dict[str, Any]:
    """Exchange a one-time authorization code for access and refresh tokens."""
    client_id, client_secret, _ = get_credentials()
    payload = _post_form(
        STRAVA_TOKEN_URL,
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "code": code,
            "grant_type": "authorization_code",
        },
    )
    return save_tokens(payload)


def refresh_access_token(refresh_token: str) -> dict[str, Any]:
    """Refresh the Strava access token using a refresh_token."""
    client_id, client_secret, _ = get_credentials()
    payload = _post_form(
        STRAVA_TOKEN_URL,
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
    )
    return save_tokens(payload)


def get_valid_access_token() -> str:
    """Return a valid access token, refreshing automatically if expired."""
    if TOKENS_PATH.exists():
        tokens = json.loads(TOKENS_PATH.read_text(encoding="utf-8"))
        if tokens.get("expires_at", 0) > time.time() + 60:
            return tokens["access_token"]
        if tokens.get("refresh_token"):
            refreshed = refresh_access_token(tokens["refresh_token"])
            return refreshed["access_token"]

    _, _, env_refresh = get_credentials()
    if env_refresh:
        refreshed = refresh_access_token(env_refresh)
        return refreshed["access_token"]

    raise RuntimeError(
        "No valid Strava tokens found. Run `python3 auth.py` first to authorize."
    )


def api_get(endpoint: str, params: Optional[dict[str, Any]] = None) -> Any:
    """Perform an authenticated GET request against Strava API v3."""
    token = get_valid_access_token()
    url = f"{STRAVA_API_BASE}{endpoint}"
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Strava API HTTP {exc.code} on {endpoint}: {body}") from exc


def list_activities(
    page: int = 1,
    per_page: int = 30,
    after: Optional[int] = None,
    before: Optional[int] = None,
) -> list[dict[str, Any]]:
    """Fetch a page of the authenticated athlete's activities."""
    params: dict[str, Any] = {"page": page, "per_page": per_page}
    if after is not None:
        params["after"] = after
    if before is not None:
        params["before"] = before
    return api_get("/athlete/activities", params)


def get_activity_streams(
    activity_id: int,
    keys: Optional[list[str]] = None,
) -> dict[str, Any]:
    """Fetch time-series streams (pace, heartrate, etc.) for an activity."""
    stream_keys = keys or DEFAULT_STREAM_KEYS
    return api_get(
        f"/activities/{activity_id}/streams",
        {
            "keys": ",".join(stream_keys),
            "key_by_type": "true",
        },
    )
