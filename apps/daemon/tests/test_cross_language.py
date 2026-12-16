"""
Cross-language cryptographic integration test.
Encrypts a print job payload in TypeScript/libsodium and decrypts it
in Python/PyNaCl to mathematically prove cross-platform E2EE parity.
"""

import os
import json
import base64
import tempfile
import unittest
import subprocess
from pathlib import Path

import nacl.public
from printit_daemon.crypto import compute_fingerprint
from printit_daemon.decryptor import unwrap_job_key, decrypt_manifest, decrypt_file

NODE_PATH = os.path.expanduser("~/.nvm/versions/node/v24.21.0/bin/node")
if not os.path.exists(NODE_PATH):
    import shutil
    NODE_PATH = shutil.which("node") or "node"


class TestCrossLanguageCrypto(unittest.TestCase):
    def test_encrypt_in_node_decrypt_in_python(self):
        # 1. Generate printer keypair in Python
        sk = nacl.public.PrivateKey.generate()
        pk = sk.public_key
        pk_b64 = base64.b64encode(bytes(pk)).decode("ascii")

        job_id = "e4d3c2b1-0000-1111-2222-333344445555"
        printer_id = "8b5f3a02-1234-4567-89ab-cdef01234567"
        plaintext_text = "Cross-language E2EE verification success! Hello Epson L380."

        # 2. Run Node.js script to encrypt using @printit/shared
        node_script = f"""
        import {{ encryptPrintJob }} from './packages/shared/dist/index.js';
        const sampleData = new TextEncoder().encode({json.dumps(plaintext_text)});

        const payload = await encryptPrintJob({{
          jobId: {json.dumps(job_id)},
          printerId: {json.dumps(printer_id)},
          printerPublicKeyBase64: {json.dumps(pk_b64)},
          options: {{
            layout: '2-on-1',
            copies: 1,
            color: true,
            quality: 'high',
            includeNameStamp: true,
          }},
          slots: [
            {{ slotIndex: 0, fileIndex: 0, crop: {{ x: 0, y: 0, width: 1, height: 1, rotation: 0, zoom: 1 }} }}
          ],
          files: [
            {{ fileIndex: 0, originalName: 'photo.jpg', mimeType: 'image/jpeg', data: sampleData }}
          ]
        }});

        console.log(JSON.stringify({{
          wrappedJobKeyBase64: payload.wrappedJobKeyBase64,
          encryptedManifestBase64: Buffer.from(payload.encryptedManifestBytes).toString('base64'),
          encryptedFileBase64: Buffer.from(payload.encryptedFiles[0].encryptedBytes).toString('base64'),
          sha256Hex: payload.encryptedFiles[0].sha256Hex,
        }}));
        """

        res = subprocess.run(
            [NODE_PATH, "--input-type=module", "-e", node_script],
            capture_output=True,
            text=True,
            check=False,
            cwd=str(Path(__file__).parent.parent.parent.parent)
        )

        self.assertEqual(res.returncode, 0, f"Node script failed: {res.stderr}")

        output_data = json.loads(res.stdout.strip())
        wrapped_key_b64 = output_data["wrappedJobKeyBase64"]
        enc_manifest_bytes = base64.b64decode(output_data["encryptedManifestBase64"])
        enc_file_bytes = base64.b64decode(output_data["encryptedFileBase64"])
        expected_sha256 = output_data["sha256Hex"]

        # 3. Decrypt in Python
        job_key = unwrap_job_key(wrapped_key_b64, sk)
        self.assertEqual(len(job_key), 32)

        manifest = decrypt_manifest(enc_manifest_bytes, job_key, job_id, printer_id)
        self.assertEqual(manifest["options"]["layout"], "2-on-1")
        self.assertEqual(manifest["jobId"], job_id)

        decrypted_bytes = decrypt_file(enc_file_bytes, job_key, job_id, printer_id, 0, expected_sha256)
        self.assertEqual(decrypted_bytes.decode("utf-8"), plaintext_text)

    def test_fingerprint_parity_node_and_python(self):
        sk = nacl.public.PrivateKey.generate()
        pk_bytes = bytes(sk.public_key)
        pk_b64 = base64.b64encode(pk_bytes).decode("ascii")
        py_fp = compute_fingerprint(pk_bytes)

        node_script = f"""
        import {{ computePublicKeyFingerprintFromBase64 }} from './packages/shared/dist/index.js';
        const fp = await computePublicKeyFingerprintFromBase64({json.dumps(pk_b64)});
        console.log(fp);
        """
        res = subprocess.run(
            [NODE_PATH, "--input-type=module", "-e", node_script],
            capture_output=True,
            text=True,
            check=False,
            cwd=str(Path(__file__).parent.parent.parent.parent),
        )
        self.assertEqual(res.returncode, 0, f"Node script failed: {res.stderr}")
        self.assertEqual(res.stdout.strip(), py_fp)


if __name__ == "__main__":
    unittest.main()
