"""
PrintIt Daemon Worker Loop.
Polls for pending jobs, acquires atomic leases, decrypts into /dev/shm RAM,
composes A4 layout, prints via CUPS, updates status, and wipes temp files.
"""

import os
import sys
import io
import time
from pathlib import Path
from typing import Optional, Dict, Any

import nacl.public
from printit_daemon.journal import PrintJournal
from printit_daemon.cups_client import CUPSClient
from printit_daemon.composer import compose_print_page
from printit_daemon.edge_client import (
    download_signed_url,
    invoke_edge_function,
    resolve_supabase_credentials,
)
from printit_daemon.decryptor import (
    unwrap_job_key,
    decrypt_manifest,
    decrypt_file,
    IntegrityError,
)

SHM_DIR = Path("/dev/shm") if Path("/dev/shm").exists() else Path("/tmp")


class DaemonWorker:
    def __init__(
        self,
        printer_id: str,
        private_key: nacl.public.PrivateKey,
        printer_name: str = "Epson_L380",
        daemon_token: Optional[str] = None,
        journal: Optional[PrintJournal] = None,
        cups: Optional[CUPSClient] = None,
        supabase_url: Optional[str] = None,
        supabase_key: Optional[str] = None,
    ):
        self.printer_id = printer_id
        self.private_key = private_key
        self.printer_name = printer_name
        self.daemon_token = daemon_token
        self.journal = journal or PrintJournal()
        self.cups = cups or CUPSClient(default_printer=printer_name)
        self.supabase_url = supabase_url
        self.supabase_key = supabase_key

    def claim_next_job(self, supabase_client: Any) -> Optional[Dict[str, Any]]:
        """
        Atomically leases the oldest pending job for this printer using SKIP LOCKED.
        Supports token-based or JWT-based authentication.
        """
        params = {}
        if self.daemon_token:
            params["p_daemon_token"] = self.daemon_token
            params["p_printer_id"] = self.printer_id
        res = supabase_client.rpc("rpc_claim_next_job", params).execute()
        if res.data and res.data.get("success"):
            return res.data
        return None

    def update_job_status(
        self,
        supabase_client: Any,
        job_id: str,
        status: str,
        error_code: Optional[str] = None,
        error_message: Optional[str] = None
    ) -> bool:
        """
        Updates job status enforcing the strict state transition machine on the server.
        """
        params = {
            "p_job_id": job_id,
            "p_status": status,
            "p_error_code": error_code,
            "p_error_message": error_message,
        }
        if self.daemon_token:
            params["p_daemon_token"] = self.daemon_token
            params["p_printer_id"] = self.printer_id
        res = supabase_client.rpc("rpc_update_job_status", params).execute()
        return bool(res.data and res.data.get("success"))

    def report_printer_event(
        self,
        supabase_client: Any,
        event_type: str,
        severity: str,
        message: str
    ) -> bool:
        """
        Reports physical printer hardware alerts (paper jam, out of paper, offline)
        to the server, triggering error routing to the owner and delayed users.
        """
        params: Dict[str, Any] = {
            "p_printer_id": self.printer_id,
            "p_event_type": event_type,
            "p_severity": severity,
            "p_message": message,
        }
        if self.daemon_token:
            params["p_daemon_token"] = self.daemon_token
        res = supabase_client.rpc("rpc_report_printer_event", params).execute()
        return bool(res.data and res.data.get("success"))

    def send_heartbeat(self, supabase_client: Any, status: str = "online") -> bool:
        """
        Emits a heartbeat ping to update last_seen_at and maintain online printer status.
        """
        try:
            params = {"p_status": status}
            if self.daemon_token:
                params["p_daemon_token"] = self.daemon_token
                params["p_printer_id"] = self.printer_id
            res = supabase_client.rpc(
                "rpc_heartbeat_printer",
                params
            ).execute()
            return bool(res.data and res.data.get("success"))
        except Exception:
            return False

    def download_job_files(
        self,
        supabase_client: Any,
        manifest_storage_path: str,
        file_storage_paths: list,
        bucket_name: Optional[str] = None,
        job_id: Optional[str] = None,
    ) -> tuple[bytes, Dict[int, bytes]]:
        """
        Downloads encrypted manifest and files directly into RAM.
        Prefers short-lived signed URLs from the daemon-job-blobs Edge Function broker
        so the print-job-vault bucket can remain completely private.
        """
        url = self.supabase_url
        key = self.supabase_key
        if not url or not key:
            url, key = resolve_supabase_credentials(supabase_client)

        if job_id and self.daemon_token and url and key:
            signed_res = invoke_edge_function(
                url,
                key,
                "daemon-job-blobs",
                {
                    "printer_id": self.printer_id,
                    "daemon_token": self.daemon_token,
                    "job_id": job_id,
                    "action": "sign_download",
                },
            )
            manifest_url = signed_res.get("manifest_url")
            file_urls = signed_res.get("file_urls", [])
            if not manifest_url:
                raise RuntimeError("Blob broker did not return a signed manifest URL.")

            manifest_bytes = download_signed_url(manifest_url)
            encrypted_files_map: Dict[int, bytes] = {}
            for idx, f_url in enumerate(file_urls):
                encrypted_files_map[idx] = download_signed_url(f_url)
            return manifest_bytes, encrypted_files_map

        # Legacy fallback for mocked/in-memory unit test clients without broker
        chosen_bucket = bucket_name or os.environ.get("PRINTIT_STORAGE_BUCKET") or "print-job-vault"
        try:
            manifest_bytes = supabase_client.storage.from_(chosen_bucket).download(manifest_storage_path)
        except Exception:
            fallback_bucket = "print-jobs-vault" if chosen_bucket == "print-job-vault" else "print-job-vault"
            manifest_bytes = supabase_client.storage.from_(fallback_bucket).download(manifest_storage_path)
            chosen_bucket = fallback_bucket

        encrypted_files_map = {}
        for idx, path in enumerate(file_storage_paths):
            f_bytes = supabase_client.storage.from_(chosen_bucket).download(path)
            encrypted_files_map[idx] = f_bytes

        return manifest_bytes, encrypted_files_map

    def purge_job_blobs(self, supabase_client: Any, job_id: str) -> bool:
        """Requests immediate deletion of encrypted blobs for a terminal job via daemon-job-blobs."""
        url = self.supabase_url
        key = self.supabase_key
        if not url or not key:
            url, key = resolve_supabase_credentials(supabase_client)
        if not (self.daemon_token and url and key):
            return False
        try:
            res = invoke_edge_function(
                url,
                key,
                "daemon-job-blobs",
                {
                    "printer_id": self.printer_id,
                    "daemon_token": self.daemon_token,
                    "job_id": job_id,
                    "action": "purge",
                },
            )
            return bool(res.get("success"))
        except Exception:
            return False

    def process_job_payload(
        self,
        job_id: str,
        wrapped_job_key_base64: str,
        encrypted_manifest_bytes: bytes,
        encrypted_files_map: Dict[int, bytes],
        owner_snapshot_name: str,
        owner_snapshot_phone: Optional[str] = None,
        crypto_job_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Executes end-to-end processing for a single print job:
        Idempotency check -> Unwrap Key -> Decrypt in RAM -> Compose -> Spool -> Cleanup.
        """
        # 1. Idempotency Check: At-most-once delivery
        if self.journal.is_job_already_processed(job_id):
            return {"success": False, "reason": "Job already processed or spooled"}

        self.journal.record_received(job_id)

        temp_pdf_path = SHM_DIR / f"printit_{job_id}.pdf"
        aad_job_id = crypto_job_id or job_id

        try:
            # 2. Decrypt in RAM
            job_key = unwrap_job_key(wrapped_job_key_base64, self.private_key)
            try:
                manifest = decrypt_manifest(
                    encrypted_manifest_bytes,
                    job_key,
                    aad_job_id,
                    self.printer_id
                )
            except IntegrityError:
                if aad_job_id != job_id:
                    manifest = decrypt_manifest(
                        encrypted_manifest_bytes,
                        job_key,
                        job_id,
                        self.printer_id
                    )
                    aad_job_id = job_id
                else:
                    raise

            # 3. Decrypt and verify each file
            decrypted_files: Dict[int, bytes] = {}
            for file_entry in manifest.get("files", []):
                f_idx = file_entry["fileIndex"]
                enc_data = encrypted_files_map.get(f_idx)
                if not enc_data:
                    raise IntegrityError(f"Missing encrypted blob for file index {f_idx}")

                plain_data = decrypt_file(
                    enc_data,
                    job_key,
                    aad_job_id,
                    self.printer_id,
                    f_idx,
                    file_entry["sha256Hex"]
                )
                decrypted_files[f_idx] = plain_data

            # 4. Compose A4 layout in RAM
            options = manifest.get("options", {})
            page_img = compose_print_page(
                layout_type=options.get("layout", "1-on-1"),
                slots=manifest.get("slots", []),
                decrypted_files=decrypted_files,
                owner_name=owner_snapshot_name,
                owner_phone=owner_snapshot_phone,
                include_name_stamp=options.get("includeNameStamp", True),
                color=options.get("color", True),
                timestamp=manifest.get("timestamp")
            )

            # 5. Save temporarily to /dev/shm RAM
            page_img.save(temp_pdf_path, "PDF", resolution=300.0)

            # 6. Spool to CUPS with at-most-once journal transition
            self.journal.record_submitting(job_id)
            cups_job_id = self.cups.submit_job(
                file_path=str(temp_pdf_path),
                job_id=job_id,
                printer_name=self.printer_name,
                copies=options.get("copies", 1),
                color=options.get("color", True)
            )
            self.journal.record_submitted(job_id, cups_job_id)

            # 7. Record completed terminal state
            self.journal.record_terminal(job_id, "completed")

            return {
                "success": True,
                "job_id": job_id,
                "cups_job_id": cups_job_id,
                "copies": options.get("copies", 1),
                "layout": options.get("layout", "1-on-1")
            }

        except Exception as e:
            self.journal.record_terminal(job_id, "failed")
            raise

        finally:
            # 8. Wipe RAM temporary files immediately
            if temp_pdf_path.exists():
                try:
                    os.unlink(temp_pdf_path)
                except OSError:
                    pass

    # Alias for backwards compatibility
    claim_and_process_job = process_job_payload


def run_daemon_loop(
    worker: DaemonWorker,
    supabase_client: Any,
    poll_interval: float = 3.0,
    heartbeat_interval: float = 30.0
) -> None:
    """
    Continuous background daemon worker loop:
    1. Periodically sends heartbeat pings to maintain online status.
    2. Polls rpc_claim_next_job with SKIP LOCKED.
    3. Downloads encrypted payloads from Supabase Storage into RAM.
    4. Decrypts and spools to CUPS with at-most-once journaling.
    5. Updates job state to 'printed' or 'failed'.
    """
    print(f"[*] PrintIt Daemon active for printer '{worker.printer_name}' (ID: {worker.printer_id})")
    last_heartbeat = 0.0

    while True:
        try:
            # 1. Heartbeat
            now = time.time()
            if now - last_heartbeat >= heartbeat_interval:
                hw_status = worker.cups.get_printer_status(worker.printer_name)
                daemon_status = "online" if hw_status["is_available"] else "offline"
                worker.send_heartbeat(supabase_client, status=daemon_status)
                last_heartbeat = now

            # 2. Claim next job
            claim_res = worker.claim_next_job(supabase_client)
            if not claim_res or not claim_res.get("success"):
                time.sleep(poll_interval)
                continue

            job_info = claim_res.get("job", {})
            job_id = job_info.get("id")
            print(f"[+] Claimed print job {job_id}")

            # 3. Transition to 'printing'
            worker.update_job_status(supabase_client, job_id, "printing")

            try:
                # 4. Download encrypted files into RAM via signed-URL broker
                manifest_bytes, encrypted_files = worker.download_job_files(
                    supabase_client,
                    job_info["manifest_storage_path"],
                    job_info["file_storage_paths"],
                    job_id=job_id,
                )

                # 5. Extract client crypto job ID from storage path (e.g. jobs/<user_id>/<crypto_job_id>/manifest.enc)
                crypto_job_id = job_id
                manifest_path_parts = job_info.get("manifest_storage_path", "").split("/")
                if len(manifest_path_parts) >= 3 and manifest_path_parts[0] == "jobs":
                    crypto_job_id = manifest_path_parts[2]

                # 6. Process and spool
                process_res = worker.process_job_payload(
                    job_id=job_id,
                    wrapped_job_key_base64=job_info["wrapped_job_key"],
                    encrypted_manifest_bytes=manifest_bytes,
                    encrypted_files_map=encrypted_files,
                    owner_snapshot_name=job_info.get("owner_snapshot_name", "Anonymous"),
                    owner_snapshot_phone=job_info.get("owner_snapshot_phone"),
                    crypto_job_id=crypto_job_id
                )

                if process_res.get("success"):
                    print(f"[+] Spooled job {job_id} to CUPS (CUPS Job #{process_res.get('cups_job_id')})")
                    worker.update_job_status(supabase_client, job_id, "printed")
                    worker.purge_job_blobs(supabase_client, job_id)
                else:
                    worker.update_job_status(
                        supabase_client,
                        job_id,
                        "failed",
                        error_code="PROCESSING_ERROR",
                        error_message=str(process_res.get("reason", "Unknown error"))
                    )
                    worker.purge_job_blobs(supabase_client, job_id)
            except Exception as job_err:
                print(f"[ERROR] Job {job_id} failed: {job_err}")
                worker.update_job_status(
                    supabase_client,
                    job_id,
                    "failed",
                    error_code="INTEGRITY_OR_SPOOL_ERROR",
                    error_message=str(job_err)[:500],
                )
                worker.purge_job_blobs(supabase_client, job_id)

        except KeyboardInterrupt:
            print("\nDaemon worker stopped by operator.")
            break
        except Exception as e:
            print(f"[ERROR] Worker error: {e}")
            time.sleep(poll_interval)


if __name__ == "__main__":
    import json
    from printit_daemon.crypto import load_private_key
    from printit_daemon.setup import DEFAULT_KEY_FILE, DEFAULT_CONFIG_FILE, load_env_file

    if not DEFAULT_CONFIG_FILE.exists() or not DEFAULT_KEY_FILE.exists():
        print("[ERROR] Printer not configured. Please run setup first:\n  python -m printit_daemon.setup")
        sys.exit(1)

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

    if not supabase_url or not supabase_key:
        print("[ERROR] Missing SUPABASE_URL or SUPABASE_ANON_KEY in environment or .env file.")
        sys.exit(1)

    from supabase import create_client
    supabase_client = create_client(supabase_url, supabase_key)

    with open(DEFAULT_CONFIG_FILE, "r", encoding="utf-8") as f:
        config = json.load(f)

    sk = load_private_key(DEFAULT_KEY_FILE)

    worker = DaemonWorker(
        printer_id=config["printer_id"],
        private_key=sk,
        printer_name=config.get("printer_name", "Epson_L380"),
        daemon_token=config.get("daemon_token"),
        supabase_url=supabase_url,
        supabase_key=supabase_key,
    )

    run_daemon_loop(worker, supabase_client)

