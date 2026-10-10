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
