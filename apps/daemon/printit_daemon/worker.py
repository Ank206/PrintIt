"""
PrintIt Daemon Worker Loop.
Polls for pending jobs, acquires atomic leases, decrypts into /dev/shm RAM,
composes A4 layout, prints via CUPS, updates status, and wipes temp files.
"""

import os
import io
import time
from pathlib import Path
from typing import Optional, Dict, Any

import nacl.public
from printit_daemon.journal import PrintJournal
from printit_daemon.cups_client import CUPSClient
from printit_daemon.composer import compose_print_page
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
        journal: Optional[PrintJournal] = None,
        cups: Optional[CUPSClient] = None
    ):
        self.printer_id = printer_id
        self.private_key = private_key
        self.printer_name = printer_name
        self.journal = journal or PrintJournal()
        self.cups = cups or CUPSClient(default_printer=printer_name)

    def claim_next_job(self, supabase_client: Any) -> Optional[Dict[str, Any]]:
        """
        Atomically leases the oldest pending job for this printer using SKIP LOCKED.
        The RPC extracts the authenticated printer ID directly from the JWT app_metadata.
        """
        res = supabase_client.rpc("rpc_claim_next_job").execute()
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
        res = supabase_client.rpc(
            "rpc_update_job_status",
            {
                "p_job_id": job_id,
                "p_new_status": status,
                "p_error_code": error_code,
                "p_error_message": error_message,
            }
        ).execute()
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
        res = supabase_client.rpc(
            "rpc_report_printer_event",
            {
                "p_printer_id": self.printer_id,
                "p_event_type": event_type,
                "p_severity": severity,
                "p_message": message,
            }
        ).execute()
        return bool(res.data and res.data.get("success"))

    def send_heartbeat(self, supabase_client: Any, status: str = "online") -> bool:
        """
        Emits a heartbeat ping to update last_seen_at and maintain online printer status.
        """
        try:
            res = supabase_client.rpc(
                "rpc_heartbeat_printer",
                {"p_status": status}
            ).execute()
            return bool(res.data and res.data.get("success"))
        except Exception:
            return False

    def process_job_payload(
        self,
        job_id: str,
        wrapped_job_key_base64: str,
        encrypted_manifest_bytes: bytes,
        encrypted_files_map: Dict[int, bytes],
        owner_snapshot_name: str,
        owner_snapshot_phone: Optional[str] = None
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

        try:
            # 2. Decrypt in RAM
            job_key = unwrap_job_key(wrapped_job_key_base64, self.private_key)
            manifest = decrypt_manifest(
                encrypted_manifest_bytes,
                job_key,
                job_id,
                self.printer_id
            )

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
                    job_id,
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
