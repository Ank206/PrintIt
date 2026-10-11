"""
CUPS Subprocess Client for the PrintIt Linux Daemon.
Interfaces with CUPS spooler using `lp`, `lpstat`, and `cancel`.
"""

import re
import subprocess
from typing import Optional, Dict, Any, List


class CUPSClient:
    def __init__(self, default_printer: str = "Epson_L380"):
        self.default_printer = default_printer

    def submit_job(
        self,
        file_path: str,
        job_id: str,
        printer_name: Optional[str] = None,
        copies: int = 1,
        color: bool = True
    ) -> int:
        """
        Submits print file to CUPS using `lp`.
        Returns: CUPS job ID (integer).
        """
        target = printer_name or self.default_printer
        cmd = [
            "lp",
            "-d", target,
            "-t", job_id,
            "-n", str(max(1, min(copies, 5))),
            "-o", "media=A4",
        ]

        if not color:
            cmd.extend(["-o", "ColorModel=Gray"])

        cmd.append(file_path)

        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"CUPS lp submission failed: {res.stderr.strip()}")

        # Parse job ID from output: "request id is Epson_L380-42 (1 file(s))"
        match = re.search(r"-(\d+)\s+", res.stdout)
        if match:
            return int(match.group(1))

        # Fallback if pattern matches elsewhere
        digits = re.findall(r"\b\d+\b", res.stdout)
        if digits:
            return int(digits[-1])

        return 0

    def get_job_state(self, cups_job_id: int) -> str:
        """
        Queries CUPS for job state.
        Returns: 'completed', 'active', 'failed', or 'unknown'
        """
        cmd = ["lpstat", "-W", "all"]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            return "unknown"

        # Search for job entry
        target_pattern = f"-{cups_job_id}\\b"
        for line in res.stdout.splitlines():
            if re.search(target_pattern, line):
                if "completed" in line.lower():
                    return "completed"
                return "active"

        return "completed"  # If it cleared the active spool without failure

    def cancel_cups_job(self, cups_job_id: int, printer_name: Optional[str] = None) -> bool:
        """
        Cancels a running or queued job in the CUPS spooler using `cancel`.
        """
        target = printer_name or self.default_printer
        job_spec = f"{target}-{cups_job_id}"
        cmd = ["cancel", job_spec]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        return res.returncode == 0

    def get_printer_status(self, printer_name: Optional[str] = None) -> Dict[str, Any]:
        """
        Queries CUPS for physical printer hardware status (idle, printing, paper jam, empty tray, offline).
        Returns: Dict containing 'is_available', 'state', 'alert', 'message'
        """
        target = printer_name or self.default_printer
        cmd = ["lpstat", "-p", target]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)

        if res.returncode != 0:
            err = res.stderr.strip()
            if "scheduler is not running" in err.lower():
                return {
                    "is_available": False,
                    "state": "scheduler_stopped",
                    "alert": "offline",
                    "message": "CUPS scheduler daemon is not running"
                }
            return {
                "is_available": False,
                "state": "unknown",
                "alert": "offline",
                "message": err or "Printer queue not found"
            }

        output = res.stdout.lower()
        full_text = res.stdout.strip()

        # Check for hardware error alerts
        if "out of paper" in output or "media-empty" in output or "tray empty" in output:
            return {
                "is_available": True,
                "state": "error",
                "alert": "out_of_paper",
                "message": full_text
            }

        if "jam" in output or "media-jam" in output:
            return {
                "is_available": True,
                "state": "error",
                "alert": "paper_jam",
                "message": full_text
            }

        if "offline" in output or "not responding" in output or "unplugged" in output:
            return {
                "is_available": False,
                "state": "offline",
                "alert": "offline",
                "message": full_text
            }

        if "disabled" in output or "paused" in output:
            return {
                "is_available": True,
                "state": "paused",
                "alert": "paused",
                "message": full_text
            }

        if "printing" in output:
            return {
                "is_available": True,
                "state": "printing",
                "alert": None,
                "message": full_text
            }

        return {
            "is_available": True,
            "state": "idle",
            "alert": None,
            "message": full_text
        }

    def detect_printers(self) -> List[Dict[str, str]]:
        """
        Detects installed local CUPS printer queues using `lpstat -v` or `lpstat -a`.
        Returns list of dicts with 'name' and 'device_uri'.
        """
        cmd = ["lpstat", "-v"]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            return []

        printers = []
        # Line format: "device for Epson_L380: usb://EPSON/L380%20Series?serial=..."
        for line in res.stdout.splitlines():
            match = re.search(r"device for ([^:]+):\s*(.+)", line)
            if match:
                printers.append({
                    "name": match.group(1).strip(),
                    "device_uri": match.group(2).strip()
                })

        return printers
