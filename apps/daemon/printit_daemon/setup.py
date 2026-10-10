"""
Interactive CLI setup command for the PrintIt Linux Daemon.
Implements the hardened RFC 8628 Device Pairing Flow and Join Code generation.
"""

import sys
import time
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

DEFAULT_CONFIG_DIR = Path.home() / ".config" / "printit"
DEFAULT_KEY_FILE = DEFAULT_CONFIG_DIR / "keys" / "printer.key"


def check_cups_printers() -> list[str]:
    """
    Checks that CUPS is installed and running (`lpstat -r`)
    and returns a list of configured printers (`lpstat -p`).
    """
    try:
        # Check CUPS daemon
        r_res = subprocess.run(
            ["lpstat", "-r"],
            capture_output=True,
            text=True,
            check=False
        )
        if r_res.returncode != 0 or "is running" not in r_res.stdout:
            print("[ERROR] CUPS is not running! Start it with: sudo systemctl start cups", file=sys.stderr)
            return []

        # List printers
        p_res = subprocess.run(
            ["lpstat", "-p"],
            capture_output=True,
            text=True,
            check=False
        )
        printers = []
        for line in p_res.stdout.splitlines():
            # Example: "printer Epson_L380 is idle..."
            parts = line.split()
            if len(parts) >= 2 and parts[0] == "printer":
                printers.append(parts[1])

        return printers
    except FileNotFoundError:
        print("[ERROR] CUPS utilities (lpstat) not found! Install with: sudo apt install cups cups-client", file=sys.stderr)
        return []


def run_setup(printer_choice: Optional[str] = None, dry_run: bool = False) -> Dict[str, Any]:
    """
    Executes the interactive daemon pairing setup flow.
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

    # 5. Display Pairing Instructions
    print("\n" + "=" * 62)
    print("                 DEVICE PAIRING INSTRUCTIONS")
    print("=" * 62)
    print(" 1. Sign in to your PrintIt web account:")
    print("    https://printit.app/pair\n")
    print(f" 2. Enter this 8-character Pairing Code:\n    >>>  {user_code_fmt}  <<<\n")
    print(f" 3. Verify the Printer Key Fingerprint matches:\n    >>>  {formatted_fingerprint}  <<<")
    print("=" * 62 + "\n")

    # 6. Generate Join Code for Users
    join_code_data = generate_join_code(fingerprint)

    if not dry_run:
        save_private_key(sk, DEFAULT_KEY_FILE)
        print(f"[+] Private key saved with 0600 permissions to:\n    {DEFAULT_KEY_FILE}")

    print("\n" + "=" * 62)
    print("                  PRINTER JOIN CODE (FOR USERS)")
    print("=" * 62)
    print(" Share this code with users who should be allowed to print:")
    print(f" >>>  {join_code_data['formatted']}  <<<")
    print("\n (Store this code safely. You can rotate it anytime via --new-code)")
    print("=" * 62 + "\n")

    return {
        "printer_name": selected_printer,
        "public_key_base64": pk_base64,
        "fingerprint": fingerprint,
        "formatted_fingerprint": formatted_fingerprint,
        "user_code": user_code_fmt,
        "device_code_hash": device_code_hash,
        "join_code": join_code_data["formatted"],
    }


if __name__ == "__main__":
    run_setup()
