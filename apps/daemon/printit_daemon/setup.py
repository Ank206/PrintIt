"""
Interactive CLI setup command for the PrintIt Linux Daemon.
Implements the hardened RFC 8628 Device Pairing Flow and Join Code generation.
"""

import os
import sys
import json
import time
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
    compute_join_code_hash,
    save_private_key,
)

DEFAULT_CONFIG_DIR = Path.home() / ".config" / "printit"
DEFAULT_KEY_FILE = DEFAULT_CONFIG_DIR / "keys" / "printer.key"
DEFAULT_CONFIG_FILE = DEFAULT_CONFIG_DIR / "config.json"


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
            check=False
        )
        if r_res.returncode != 0 or "is running" not in r_res.stdout:
            print("[ERROR] CUPS is not running! Start it with: sudo systemctl start cups", file=sys.stderr)
            return []

        p_res = subprocess.run(
            ["lpstat", "-p"],
            capture_output=True,
            text=True,
            check=False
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
    """Saves daemon configuration with strict 0600 file permissions."""
    config_path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(config_path.parent, 0o700)

    tmp_file = config_path.with_suffix(".tmp")
    with open(tmp_file, "w", encoding="utf-8") as f:
        json.dump(config_data, f, indent=2)

    os.chmod(tmp_file, 0o600)
    tmp_file.replace(config_path)


def run_setup(
    printer_choice: Optional[str] = None,
    dry_run: bool = False,
    supabase_client: Optional[Any] = None,
    poll_timeout_seconds: int = 600
) -> Dict[str, Any]:
    """
    Executes the interactive daemon pairing setup flow.
    Supports RFC 8628 Device Flow with Supabase RPCs and local operator reverse confirmation.
    """
    print("\n" + "=" * 62)
    print("           PRINTIT DAEMON SETUP (Epson L380 / Linux)")
    print("=" * 62)

    # 1. CUPS check
    detected_printers = check_cups_printers()
    selected_printer = printer_choice or ("Epson_L380" if "Epson_L380" in detected_printers else (detected_printers[0] if detected_printers else "Epson_L380"))

    print(f"[*] Target Printer: {selected_printer}")
    if detected_printers:
        print(f"[*] Detected local CUPS printers: {', '.join(detected_printers)}")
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

    # 3. Generate X25519 Keypair & Fingerprint
    print("\n[*] Generating X25519 cryptographic keypair...")
    sk, pk, pk_base64 = generate_keypair()
    fingerprint = compute_fingerprint(bytes(pk))
    formatted_fingerprint = format_fingerprint(fingerprint)

    # 4. Generate Pairing Codes (RFC 8628)
    user_code_raw, user_code_fmt = generate_user_code()
    device_code_secret, device_code_hash = generate_device_code()

    # Generate dedicated high-entropy daemon authentication token
    daemon_token = secrets.token_hex(32)
    daemon_token_hash = hashlib.sha256(daemon_token.encode("utf-8")).hexdigest()

    # 5. Generate Join Code for Users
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
                }
            ).execute()
            if not (start_res.data and start_res.data.get("success")):
                print("[ERROR] Failed to initiate pairing session with server.")
                return {"cancelled": True, "error": "RPC start pairing failed"}
        except Exception as e:
            print(f"[ERROR] Network error contacting server: {e}")
            return {"cancelled": True, "error": str(e)}

    # 7. Display Pairing Instructions
    print("\n" + "=" * 62)
    print("                 DEVICE PAIRING INSTRUCTIONS")
    print("=" * 62)
    print(" 1. Sign in to your PrintIt web account:")
    print("    https://printit.app/pair\n")
    print(f" 2. Enter this 8-character Pairing Code:\n    >>>  {user_code_fmt}  <<<\n")
    print(f" 3. Verify the Printer Key Fingerprint matches:\n    >>>  {formatted_fingerprint}  <<<")
    print("=" * 62 + "\n")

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
                    {"p_device_code_hash": device_code_hash}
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
        print(f"\n[+] Pairing request approved on web by @{approver_info.get('username')} ({approver_info.get('display_name')})!")
        confirm_input = input("Accept pairing with this account? [y/N]: ").strip().lower()
        if confirm_input != "y":
            print("Pairing rejected by terminal operator.")
            return {"cancelled": True, "reason": "operator_rejected"}

        # 9. Finalize pairing and register printer in PostgreSQL
        try:
            confirm_res = supabase_client.rpc(
                "rpc_confirm_pairing",
                {
                    "p_device_code_hash": device_code_hash,
                    "p_join_code_hash": join_code_data["join_code_hash"],
                }
            ).execute()
            if confirm_res.data and confirm_res.data.get("success"):
                printer_id = confirm_res.data.get("printer_id")
                print(f"[SUCCESS] Printer registered with ID: {printer_id}")
            else:
                print("[ERROR] Failed to confirm pairing on server.")
                return {"cancelled": True, "error": "Confirm pairing failed"}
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
            "join_code_hash": join_code_data["join_code_hash"],
        }
        save_daemon_config(config_payload, DEFAULT_CONFIG_FILE)
        print(f"[+] Configuration saved to:\n    {DEFAULT_CONFIG_FILE}")

    print("\n" + "=" * 62)
    print("                  PRINTER JOIN CODE (FOR USERS)")
    print("=" * 62)
    print(" Share this code with users who should be allowed to print:")
    print(f" >>>  {join_code_data['formatted']}  <<<")
    print("\n (Store this code safely. You can rotate it anytime via --new-code)")
    print("=" * 62 + "\n")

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
        "join_code_hash": join_code_data["join_code_hash"],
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

    run_setup(supabase_client=client)
