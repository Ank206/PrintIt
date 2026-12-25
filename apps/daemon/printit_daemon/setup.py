"""
Interactive CLI setup and join-code rotation commands for the PrintIt Linux Daemon.
Implements the hardened RFC 8628 Device Pairing Flow and 28-character Join Code generation.
"""

import os
import re
import sys
import json
import time
import argparse
import secrets
import hashlib
import subprocess
from pathlib import Path
from typing import Optional, Dict, Any

from printit_daemon.crypto import (
    generate_keypair,
    compute_fingerprint,
    format_fingerprint,
    generate_user_code,
    generate_device_code,
    generate_join_code,
    save_private_key,
)
from printit_daemon.edge_client import (
    EdgeFunctionError,
    invoke_edge_function,
    resolve_supabase_credentials,
)

DEFAULT_CONFIG_DIR = Path.home() / ".config" / "printit"
DEFAULT_KEY_FILE = DEFAULT_CONFIG_DIR / "keys" / "printer.key"
DEFAULT_CONFIG_FILE = DEFAULT_CONFIG_DIR / "config.json"
CUPSD_CONF_PATH = Path("/etc/cups/cupsd.conf")


def check_cups_printers() -> list[str]:
    """
    Checks that CUPS is installed and running (`lpstat -r`)
    and returns a list of configured printers (`lpstat -p`).
    """
    try:
        r_res = subprocess.run(
            ["lpstat", "-r"],
            capture_output=True,
            text=True,
            check=False,
        )
        if r_res.returncode != 0 or "is running" not in r_res.stdout:
            print("[ERROR] CUPS is not running! Start it with: sudo systemctl start cups", file=sys.stderr)
            return []

        p_res = subprocess.run(
            ["lpstat", "-p"],
            capture_output=True,
            text=True,
            check=False,
        )
        printers = []
        for line in p_res.stdout.splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0] == "printer":
                printers.append(parts[1])

        return printers
    except FileNotFoundError:
        print("[ERROR] CUPS utilities (lpstat) not found! Install with: sudo apt install cups cups-client", file=sys.stderr)
        return []


def save_daemon_config(config_data: Dict[str, Any], config_path: Path = DEFAULT_CONFIG_FILE) -> None:
    """Saves daemon configuration atomically with strict 0600 file permissions."""
    config_path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(config_path.parent, 0o700)

    tmp_file = config_path.with_suffix(".tmp")
    fd = os.open(tmp_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(config_data, f, indent=2)

    os.chmod(tmp_file, 0o600)
    tmp_file.replace(config_path)


def _parse_preserve_job_files(conf_text: str) -> Optional[str]:
    """Returns the active PreserveJobFiles value in cupsd.conf, or None if unset."""
    current: Optional[str] = None
    for line in conf_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = re.match(r"^PreserveJobFiles\s+(\S+)", stripped, re.IGNORECASE)
        if match:
            current = match.group(1)
    return current


def print_cups_spool_hardening_notice(cupsd_conf_path: Path = CUPSD_CONF_PATH) -> Optional[bool]:
    """
    Checks /etc/cups/cupsd.conf read-only (never invokes sudo or modifies system files).
    Prints clear manual instructions and tradeoffs if PreserveJobFiles is not set to No.
    Returns True if already hardened, False if advisory printed, None if file not present.
    """
    if not cupsd_conf_path.exists():
        return None

    current_val: Optional[str] = None
    try:
        current_text = cupsd_conf_path.read_text(encoding="utf-8")
        current_val = _parse_preserve_job_files(current_text)
        if current_val and current_val.lower() in ("no", "off", "0"):
            print("[*] CUPS PreserveJobFiles is set to No (host spool retention hardened).")
            return True
    except PermissionError:
        current_val = None

    print("\n" + "-" * 66)
    print(" OPTIONAL HOST HARDENING NOTE: CUPS Spool Retention")
    print("-" * 66)
    print(" By default, CUPS keeps printed spool files in /var/spool/cups/ for 24h")
    if current_val:
        print(f" (detected in {cupsd_conf_path}: PreserveJobFiles {current_val}).")
    else:
        print(f" unless configured otherwise in {cupsd_conf_path}.")
    print(" PrintIt never asks for sudo or modifies system CUPS files.")
    print("")
    print(" If you want CUPS to delete printed payloads right after printing:")
    print(f"   1. Edit {cupsd_conf_path} as root and set: PreserveJobFiles No")
    print("   2. Restart CUPS: sudo systemctl restart cups")
    print("")
    print(" Tradeoff: This applies system-wide to CUPS on this laptop — ALL other")
    print(" documents printed outside PrintIt will also not be saved in")
    print(" /var/spool/cups/ for CUPS reprints. You can safely skip this if unsure.")
    print("-" * 66)
    return False


def rotate_join_code(
    supabase_url: Optional[str] = None,
    supabase_key: Optional[str] = None,
    config_path: Path = DEFAULT_CONFIG_FILE,
    max_attempts: int = 3,
) -> Dict[str, Any]:
    """
    Generates a fresh 12-char join secret locally and rotates it via the rotate-join-code Edge Function.
    The 16-char public key fingerprint stays unchanged.
    """
    if not config_path.exists():
        raise FileNotFoundError(f"Config file not found at {config_path}. Run setup first.")

    with open(config_path, "r", encoding="utf-8") as f:
        config = json.load(f)

    printer_id = config.get("printer_id")
    daemon_token = config.get("daemon_token")
    fingerprint = config.get("fingerprint")
    if not printer_id or not daemon_token or not fingerprint:
        raise ValueError("Invalid config.json: missing printer_id, daemon_token, or fingerprint.")

    if not supabase_url or not supabase_key:
        supabase_url, supabase_key = resolve_supabase_credentials()
    if not supabase_url or not supabase_key:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_ANON_KEY.")

    new_join_data = None
    for attempt in range(max_attempts):
        candidate = generate_join_code(fingerprint)
        try:
            invoke_edge_function(
                supabase_url,
                supabase_key,
                "rotate-join-code",
                {
                    "printer_id": printer_id,
                    "daemon_token": daemon_token,
                    "new_secret_12": candidate["secret_part"],
                },
            )
            new_join_data = candidate
            break
        except EdgeFunctionError as err:
            if err.status_code == 409 and attempt < max_attempts - 1:
                continue
            raise

    if not new_join_data:
        raise RuntimeError("Failed to generate a unique join code after retries.")

    config["join_code"] = new_join_data["formatted"]
    config.pop("join_code_hash", None)
    save_daemon_config(config, config_path)

    print("\n" + "=" * 66)
    print("             NEW PRINTER JOIN CODE (ROTATED)")
    print("=" * 66)
    print(" Old join code has been invalidated for new join requests.")
    print(" Share this new 28-character code with users:")
    print(f" >>>  {new_join_data['formatted']}  <<<")
    print("=" * 66 + "\n")

    return {
        "success": True,
        "printer_id": printer_id,
        "join_code": new_join_data["formatted"],
    }


def run_setup(
    printer_choice: Optional[str] = None,
    dry_run: bool = False,
    supabase_client: Optional[Any] = None,
    poll_timeout_seconds: int = 600,
    supabase_url: Optional[str] = None,
    supabase_key: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Executes the interactive daemon pairing setup flow.
    Supports RFC 8628 Device Flow with Supabase RPCs, confirm-pairing Edge Function,
    and local operator reverse confirmation.
    """
    print("\n" + "=" * 66)
    print("           PRINTIT DAEMON SETUP (Epson L380 / Linux)")
    print("=" * 66)

    # 1. CUPS check
    detected_printers = check_cups_printers()
    selected_printer = printer_choice or (
        "Epson_L380"
        if "Epson_L380" in detected_printers
        else (detected_printers[0] if detected_printers else "Epson_L380")
    )

    print(f"[*] Target Printer: {selected_printer}")
    if detected_printers:
        print(f"[*] Detected local CUPS printers: {', '.join(detected_printers)}")
        if not dry_run:
            print_cups_spool_hardening_notice()
    else:
        print("[!] Warning: No active local CUPS printers detected. Running in mock/preview mode.")

    # 2. Key warning if already exists
    if DEFAULT_KEY_FILE.exists() and not dry_run:
        print(f"\n[WARNING] Existing key found at {DEFAULT_KEY_FILE}!")
        print("Re-running setup will replace keys and cause all old pending jobs to fail.")
        ans = input("Do you want to proceed and generate a new key? [y/N]: ").strip().lower()
        if ans != "y":
            print("Setup cancelled by operator.")
            return {"cancelled": True}

    # 3. Generate X25519 Keypair & 80-bit (16-char) Fingerprint
    print("\n[*] Generating X25519 cryptographic keypair...")
    sk, pk, pk_base64 = generate_keypair()
    fingerprint = compute_fingerprint(bytes(pk))
    formatted_fingerprint = format_fingerprint(fingerprint)

    # 4. Generate Pairing Codes (RFC 8628)
    _, user_code_fmt = generate_user_code()
    device_code_secret, device_code_hash = generate_device_code()

    # Generate dedicated high-entropy 256-bit daemon authentication token
    daemon_token = secrets.token_hex(32)
    daemon_token_hash = hashlib.sha256(daemon_token.encode("utf-8")).hexdigest()

    # 5. Generate 28-character Join Code for Users (12 secret + 16 fingerprint)
    join_code_data = generate_join_code(fingerprint)

    # 6. If connected to Supabase, start pairing session via RPC
    if supabase_client is not None and not dry_run:
        print("\n[*] Registering pairing session with Supabase...")
        try:
            start_res = supabase_client.rpc(
                "rpc_start_pairing",
                {
                    "p_device_code_hash": device_code_hash,
                    "p_user_code": user_code_fmt,
                    "p_public_key": pk_base64,
                    "p_key_fingerprint": formatted_fingerprint,
                    "p_printer_name": selected_printer,
                    "p_model": "Epson L380",
                    "p_daemon_token_hash": daemon_token_hash,
                },
            ).execute()
            if not (start_res.data and start_res.data.get("success")):
                print("[ERROR] Failed to initiate pairing session with server.")
                return {"cancelled": True, "error": "RPC start pairing failed"}
        except Exception as e:
            print(f"[ERROR] Network error contacting server: {e}")
            return {"cancelled": True, "error": str(e)}

    # 7. Display Pairing Instructions
    print("\n" + "=" * 66)
    print("                 DEVICE PAIRING INSTRUCTIONS")
    print("=" * 66)
    print(" 1. Sign in to your PrintIt web app and open Printers -> Pair Daemon\n")
    print(f" 2. Enter this 8-character Pairing Code:\n    >>>  {user_code_fmt}  <<<\n")
    print(f" 3. Verify the 16-char Printer Key Fingerprint matches:\n    >>>  {formatted_fingerprint}  <<<")
    print("=" * 66 + "\n")

    printer_id = None
    if supabase_client is not None and not dry_run:
        print("[*] Waiting for owner approval on web (polling)...")
        start_time = time.time()
        approved = False
        approver_info = {}

        while time.time() - start_time < poll_timeout_seconds:
            try:
                poll_res = supabase_client.rpc(
                    "rpc_poll_pairing",
                    {"p_device_code_hash": device_code_hash},
                ).execute()

                poll_data = poll_res.data or {}
                status = poll_data.get("status")

                if status == "approved_by_user":
                    approved = True
                    approver_info = {
                        "username": poll_data.get("approver_username", "owner"),
                        "display_name": poll_data.get("approver_display_name", "Owner"),
                    }
                    break
                elif status == "expired":
                    print("\n[!] Pairing code expired. Please re-run setup.")
                    return {"cancelled": True, "reason": "expired"}

                time.sleep(2)
            except KeyboardInterrupt:
                print("\nSetup aborted by operator.")
                return {"cancelled": True}
            except Exception:
                time.sleep(2)

        if not approved:
            print("\n[!] Pairing timed out waiting for web approval.")
            return {"cancelled": True, "reason": "timeout"}

        # 8. Local Operator Reverse Confirmation (DDR 0006)
        print(
            f"\n[+] Pairing request approved on web by @{approver_info.get('username')} "
            f"({approver_info.get('display_name')})!"
        )
        confirm_input = input("Accept pairing with this account? [y/N]: ").strip().lower()
        if confirm_input != "y":
            print("Pairing rejected by terminal operator.")
            return {"cancelled": True, "reason": "operator_rejected"}

        # 9. Finalize pairing via confirm-pairing Edge Function (sends raw device_code & secret_12 over TLS)
        resolved_url = supabase_url
        resolved_key = supabase_key
        if not resolved_url or not resolved_key:
            resolved_url, resolved_key = resolve_supabase_credentials(supabase_client)
        if not resolved_url or not resolved_key:
            print("[ERROR] Missing SUPABASE_URL or SUPABASE_ANON_KEY for confirm-pairing Edge Function.")
            return {"cancelled": True, "error": "Missing Supabase credentials"}

        try:
            for attempt in range(3):
                try:
                    confirm_res = invoke_edge_function(
                        resolved_url,
                        resolved_key,
                        "confirm-pairing",
                        {
                            "device_code": device_code_secret,
                            "secret_12": join_code_data["secret_part"],
                        },
                    )
                    if confirm_res.get("success"):
                        printer_id = confirm_res.get("printer_id")
                        print(f"[SUCCESS] Printer registered with ID: {printer_id}")
                        break
                    print("[ERROR] Failed to confirm pairing on server.")
                    return {"cancelled": True, "error": "Confirm pairing failed"}
                except EdgeFunctionError as edge_err:
                    if edge_err.status_code == 409 and attempt < 2:
                        join_code_data = generate_join_code(fingerprint)
                        continue
                    raise
        except Exception as e:
            print(f"[ERROR] Confirmation error: {e}")
            return {"cancelled": True, "error": str(e)}

    # 10. Save Keys and Configuration to Disk
    if not dry_run:
        save_private_key(sk, DEFAULT_KEY_FILE)
        print(f"[+] Private key saved to:\n    {DEFAULT_KEY_FILE}")

        config_payload = {
            "printer_id": printer_id,
            "printer_name": selected_printer,
            "public_key_base64": pk_base64,
            "fingerprint": fingerprint,
            "formatted_fingerprint": formatted_fingerprint,
            "daemon_token": daemon_token,
            "join_code": join_code_data["formatted"],
        }
        save_daemon_config(config_payload, DEFAULT_CONFIG_FILE)
        print(f"[+] Configuration saved to:\n    {DEFAULT_CONFIG_FILE}")

    print("\n" + "=" * 66)
    print("                  PRINTER JOIN CODE (FOR USERS)")
    print("=" * 66)
    print(" Share this 28-character code with users allowed to print:")
    print(f" >>>  {join_code_data['formatted']}  <<<")
    print("\n (Store safely. Rotate anytime via: python -m printit_daemon.setup --rotate-code)")
    print("=" * 66 + "\n")

    return {
        "printer_id": printer_id,
        "printer_name": selected_printer,
        "public_key_base64": pk_base64,
        "fingerprint": fingerprint,
        "formatted_fingerprint": formatted_fingerprint,
        "user_code": user_code_fmt,
        "device_code_hash": device_code_hash,
        "daemon_token": daemon_token,
        "join_code": join_code_data["formatted"],
    }


def load_env_file(env_path: Optional[Path] = None) -> Dict[str, str]:
    """Lightweight .env loader without third-party dependencies."""
    candidate_paths = [
        env_path,
        Path.cwd() / ".env",
        Path.cwd() / "apps" / "daemon" / ".env",
        Path.cwd() / "apps" / "web" / ".env",
        DEFAULT_CONFIG_DIR / ".env",
    ]
    env_vars = {}
    for p in candidate_paths:
        if p and p.exists() and p.is_file():
            with open(p, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        k = k.strip()
                        v = v.strip().strip("'\"")
                        env_vars[k] = v
                        if k not in os.environ:
                            os.environ[k] = v
            break
    return env_vars


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="PrintIt Linux Daemon Setup & Management")
    parser.add_argument(
        "--rotate-code",
        "--new-code",
        action="store_true",
        dest="rotate_code",
        help="Generate and register a new 28-character join code on the server",
    )
    parser.add_argument("--printer", type=str, default=None, help="CUPS printer queue name")
    args = parser.parse_args()

    load_env_file()
    supabase_url = os.environ.get("SUPABASE_URL") or os.environ.get("VITE_SUPABASE_URL")
    if supabase_url:
        supabase_url = supabase_url.rstrip("/").removesuffix("/rest/v1").rstrip("/")
    supabase_key = (
        os.environ.get("SUPABASE_ANON_KEY")
        or os.environ.get("VITE_SUPABASE_ANON_KEY")
        or os.environ.get("SUPABASE_PUBLISHABLE_KEY")
        or os.environ.get("VITE_SUPABASE_PUBLISHABLE_KEY")
    )

    if args.rotate_code:
        rotate_join_code(supabase_url=supabase_url, supabase_key=supabase_key)
        sys.exit(0)

    client = None
    if supabase_url and supabase_key and "your-project" not in supabase_url:
        try:
            from supabase import create_client

            client = create_client(supabase_url, supabase_key)
            print(f"[*] Connected to Supabase backend: {supabase_url}")
        except Exception as err:
            print(f"[!] Warning: Could not connect to Supabase ({err}). Running in preview mode.")
    else:
        print("[!] Note: No SUPABASE_URL / SUPABASE_ANON_KEY configured. Running in preview mode.")

    run_setup(
        printer_choice=args.printer,
        supabase_client=client,
        supabase_url=supabase_url,
        supabase_key=supabase_key,
    )
