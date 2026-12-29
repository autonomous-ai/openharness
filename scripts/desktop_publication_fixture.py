"""Shared fixture data for local contract tests and the disposable GCS check.

It lives beside the checks, not with the tests: release workflows and the scripts they run load nothing from the
tests folder.
"""
import atexit
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("desktop_publisher", ROOT / "scripts/publish-desktop-manifest.py")
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


def program(version, name="harness-install"):
    """A stand-in for Tim-install.exe: the version block rc.exe writes from installer/build.rs, with these two texts."""
    def block(key, value, kind, inside=b""):
        # Its length, its value's length and its kind, then the key, the value and what is inside, each from a multiple of 4.
        data = bytes(6)
        for part in (f"{key}\0".encode("utf-16-le"), value, inside):
            data += bytes(-len(data) % 4 if len(data) > 6 else 0) + part
        length = len(value) // 2 if kind else len(value)
        return struct.pack("<HHH", len(data), length, kind) + data[6:] + bytes(-len(data) % 4)
    texts = b"".join(block(key, f"{value}\0".encode("utf-16-le"), 1)
                     for key, value in (("FileVersion", version), ("InternalName", name), ("ProductVersion", version)))
    fixed = struct.pack("<I", 0xFEEF04BD) + bytes(48)
    return b"MZ\0\0" + block("VS_VERSION_INFO", fixed, 0, block("StringFileInfo", b"", 1, block("040904B0", b"", 1, texts)))


def make_parts(directory, version, base_url, signer):
    directory.mkdir(parents=True, exist_ok=True)
    entries = {}
    for name, keys in publisher.PARTS.items():
        part = {}
        for key in sorted(keys):
            installer = key == publisher.INSTALLER
            payload = program(version) if installer else f"Publication contract fixture: {version} {key}\n".encode()
            part[key] = dict(version=version, url=f"{base_url}/{publisher.FILES[key]}",
                             size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
            if file_name := publisher.verification.SIGNED.get(key):
                part[key]["signature"] = signer.sign(payload, desktop_comment(file_name, version))
            if installer:
                part[key]["built"] = version
            (directory / publisher.FILES[key]).write_bytes(payload)
        (directory / name).write_text(json.dumps(part))
        entries.update(part)
    return entries


def desktop_comment(file_name, version):
    return f"timestamp:1795200000\tfile:{file_name}\tdesktop-version:{version}"


class FixtureSigner:
    """A throwaway Ed25519 key that signs as Tauri does (minisign), so no test holds the release key."""

    def __init__(self, folder):
        self._folder = Path(folder)
        self._folder.mkdir(parents=True, exist_ok=True)
        self._private_key = self._folder / "key.pem"
        self._openssl("genpkey", "-algorithm", "ed25519", "-out", self._private_key)
        public = self._openssl("pkey", "-in", self._private_key, "-pubout", "-outform", "DER")[-32:]
        self.key_id = os.urandom(8)
        # minisign prints the key id as a little-endian number.
        self.public_key = _tauri_form(f"untrusted comment: minisign public key: {self.key_id[::-1].hex().upper()}",
                                      b"Ed" + self.key_id + public)

    def sign(self, data, comment, *, algorithm=b"ED", key_id=None):
        # ED signs the file's BLAKE2b-512; the legacy Ed signs the file itself.
        signature = self._ed25519(hashlib.blake2b(data).digest() if algorithm == b"ED" else data)
        global_signature = self._ed25519(signature + comment.encode())
        return _tauri_form("untrusted comment: signature from tauri secret key",
                           algorithm + (key_id or self.key_id) + signature,
                           f"trusted comment: {comment}", global_signature)

    def _ed25519(self, message):
        (self._folder / "message").write_bytes(message)
        return self._openssl("pkeyutl", "-sign", "-inkey", self._private_key, "-rawin", "-in", self._folder / "message")

    @staticmethod
    def _openssl(*argv):
        return subprocess.run(["openssl", *argv], check=True, capture_output=True, timeout=30).stdout


def _tauri_form(*lines):
    """The minisign text, each bytes line base64-encoded, then the whole text base64-encoded as Tauri stores it."""
    text = "".join((line if isinstance(line, str) else base64.b64encode(line).decode()) + "\n" for line in lines)
    return base64.b64encode(text.encode()).decode()


def artifact_upload_script(script_name, variable):
    """Exercise the actual upload invocation and the check it runs (scripts/gcs_put_once.py), without building an app."""
    source = (ROOT / "desktop/scripts" / script_name).read_text()
    # Linux and Windows upload their files in a loop, so their calls are indented; the line runs the same alone.
    invocation = next(line.strip() for line in source.splitlines()
                      if line.strip().startswith(f'python3 -I "$PUT_ONCE" "${variable}" '))
    # The macOS lines pass the hash the manifest names (--sha256 "$SHA"): here, the payload's own.
    digest = f'"$(python3 -I -c \'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())\' "${variable}")"'
    return (f"PUT_ONCE={shlex.quote(str(ROOT / 'scripts/gcs_put_once.py'))}\nSHA={digest}\nDMG_SHA=$SHA\n"
            + invocation + "\n")
