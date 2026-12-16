"""
Lightweight HTTP client for PrintIt Supabase Edge Functions and signed Storage downloads.
Uses Python standard library urllib to avoid extra dependencies.
"""

import json
import urllib.request
import urllib.error
from typing import Any, Dict, Optional


class EdgeFunctionError(RuntimeError):
    """Raised when a Supabase Edge Function returns an HTTP error status."""

    def __init__(self, status_code: int, message: str, code: Optional[str] = None):
        super().__init__(f"Edge Function HTTP {status_code}: {message}")
        self.status_code = status_code
        self.message = message
        self.code = code


def resolve_supabase_credentials(supabase_client: Any = None) -> tuple[Optional[str], Optional[str]]:
    """Extracts Supabase URL and anon/publishable key from environment or client object."""
    import os

    url = os.environ.get("SUPABASE_URL") or os.environ.get("VITE_SUPABASE_URL")
    if not url and supabase_client is not None:
        raw_url = getattr(supabase_client, "supabase_url", None)
        if raw_url:
            url = str(raw_url)
    if url:
        url = url.rstrip("/").removesuffix("/rest/v1").rstrip("/")

    key = (
        os.environ.get("SUPABASE_ANON_KEY")
        or os.environ.get("VITE_SUPABASE_ANON_KEY")
        or os.environ.get("SUPABASE_PUBLISHABLE_KEY")
        or os.environ.get("VITE_SUPABASE_PUBLISHABLE_KEY")
    )
    if not key and supabase_client is not None:
        raw_key = getattr(supabase_client, "supabase_key", None)
        if raw_key:
            key = str(raw_key)

    return url, key


def invoke_edge_function(
    supabase_url: str,
    supabase_key: str,
    function_name: str,
    payload: Dict[str, Any],
    timeout: float = 15.0,
) -> Dict[str, Any]:
    """Invokes a Supabase Edge Function over HTTPS with JSON payload."""
    endpoint = f"{supabase_url.rstrip('/')}/functions/v1/{function_name}"
    body_bytes = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=body_bytes,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "apikey": supabase_key,
            "Authorization": f"Bearer {supabase_key}",
        },
    )

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw_err = exc.read().decode("utf-8", errors="replace")
        err_msg = raw_err
        err_code = None
        try:
            parsed = json.loads(raw_err)
            err_msg = parsed.get("error", raw_err)
            err_code = parsed.get("code")
        except Exception:
            pass
        raise EdgeFunctionError(exc.code, err_msg, code=err_code) from exc


def download_signed_url(signed_url: str, timeout: float = 30.0) -> bytes:
    """Downloads ciphertext bytes from a short-lived signed URL directly into RAM."""
    req = urllib.request.Request(signed_url, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()
