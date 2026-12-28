"""Exercise the real HTTP/download/hash contract, including deadlines and concurrency."""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("desktop_publication_fixture",
                                              Path(__file__).resolve().parents[1] / "desktop_publication_fixture.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

SCRIPT = Path(__file__).resolve().parents[1] / "verify-desktop-release.py"
spec = importlib.util.spec_from_file_location("verify_desktop", SCRIPT)
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)
LINUX = {"tim-linux-x64": "Tim-linux-x64.AppImage", "tim-linux-arm64": "Tim-linux-arm64.AppImage"}
INSTALLER = "tim-windows-installer"
# The version block of the public Tim-install.exe that 1.5.1 built and 1.5.2 kept, as rc.exe wrote it.
KEPT_IN_1_5_2 = base64.b64decode("""
aAI0AAAAVgBTAF8AVgBFAFIAUwBJAE8ATgBfAEkATgBGAE8AAAAAAL0E7/4AAAEABQABAAAAAQAFAAEAAAABAD8AAAAAAAAABAAEAAEAAAAAAAAAAAAA
AAAAAADIAQAAAQBTAHQAcgBpAG4AZwBGAGkAbABlAEkAbgBmAG8AAACkAQAAAQAwADQAMAA5ADAANABCADAAAAA2AAsAAQBDAG8AbQBwAGEAbgB5AE4A
YQBtAGUAAAAAAEEAdQB0AG8AbgBvAG0AbwB1AHMAAAAAAEAADAABAEYAaQBsAGUARABlAHMAYwByAGkAcAB0AGkAbwBuAAAAAABJAG4AcwB0AGEAbABs
ACAAVABpAG0AAAAsAAYAAQBGAGkAbABlAFYAZQByAHMAaQBvAG4AAAAAADEALgA1AC4AMQAAAEAAEAABAEkAbgB0AGUAcgBuAGEAbABOAGEAbQBlAAAA
aABhAHIAbgBlAHMAcwAtAGkAbgBzAHQAYQBsAGwAAABQABQAAQBPAHIAaQBnAGkAbgBhAGwARgBpAGwAZQBuAGEAbQBlAAAAaABhAHIAbgBlAHMAcwAt
AGkAbgBzAHQAYQBsAGwALgBlAHgAZQAAACgABAABAFAAcgBvAGQAdQBjAHQATgBhAG0AZQAAAAAAVABpAG0AAAAwAAYAAQBQAHIAbwBkAHUAYwB0AFYA
ZQByAHMAaQBvAG4AAAAxAC4ANQAuADEAAABEAAAAAQBWAGEAcgBGAGkAbABlAEkAbgBmAG8AAAAAACQABAAAAFQAcgBhAG4AcwBsAGEAdABpAG8AbgAA
AAAACQSwBA==
""")


class DesktopVerificationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.signer = fixture.FixtureSigner(folder.name)

    def setUp(self):
        # Every address serves the same bytes; the installer's must say its version.
        self.payload = b"release artifact fixture\0" * 100 + fixture.program("1.2.3")
        self.requests = []
        self.active = 0
        self.peak = 0
        self.delay = 0.03
        self.drops_left = 0
        self.lock = threading.Lock()
        test = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                test.requests.append((self.path, self.headers.get("User-Agent")))
                if self.path == "/metadata.json":
                    payload = json.dumps(test.manifest).encode()
                elif self.path == "/missing":
                    self.send_error(404)
                    return
                elif self.path == "/flaky":
                    # The connection dropped with no answer, as Harness-macos.zip's did in 1.3.65's publish.
                    with test.lock:
                        test.drops_left -= 1
                        drop = test.drops_left >= 0
                    if drop:
                        self.close_connection = True
                        return
                    payload = test.payload
                else:
                    with test.lock:
                        test.active += 1
                        test.peak = max(test.peak, test.active)
                    time.sleep(test.delay)
                    with test.lock:
                        test.active -= 1
                    payload = test.payload
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.manifest = {
            key: dict(version="1.2.3", url=f"{self.base}/{key}",
                      size=len(self.payload), sha256=hashlib.sha256(self.payload).hexdigest())
            for key in verify.KEYS
        }
        for key, file_name in LINUX.items():
            self.manifest[key]["signature"] = self.signer.sign(self.payload, fixture.desktop_comment(file_name, "1.2.3"))

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def run_verification(self, **kwargs):
        return verify.verify("1.2.3", self.base + "/metadata.json", **dict(public_key=self.signer.public_key, **kwargs))

    def test_all_nine_full_downloads_with_updater_agent_and_bounded_parallelism(self):
        receipt = self.run_verification(jobs=2)
        self.assertEqual(receipt["status"], "passed", receipt)
        self.assertEqual(len(receipt["artifacts"]), 9)
        self.assertEqual(self.peak, 2)
        self.assertEqual(len(self.requests), 10)
        self.assertTrue(all(agent == verify.USER_AGENT for _, agent in self.requests))
        self.assertTrue(all(item["actual_size"] == len(self.payload) for item in receipt["artifacts"]))

    def test_missing_or_mixed_version_fails_before_artifact_downloads(self):
        for change in ("missing", "version"):
            with self.subTest(change=change):
                original = self.manifest.pop(verify.KEYS[0])
                if change == "version":
                    self.manifest[verify.KEYS[0]] = dict(original, version="1.2.2")
                self.requests.clear()
                self.assertEqual(self.run_verification()["status"], "failed")
                self.assertEqual(len(self.requests), 1)
                self.manifest[verify.KEYS[0]] = original

    def test_bad_schema_fails_before_artifact_downloads(self):
        for patch in ({"size": True}, {"size": 0}, {"sha256": "bad"}, {"url": "file:///etc/passwd"}, {"url": "http://example.com/download"}):
            with self.subTest(patch=patch):
                original = self.manifest[verify.KEYS[0]]
                self.manifest[verify.KEYS[0]] = dict(original, **patch)
                self.requests.clear()
                self.assertEqual(self.run_verification()["status"], "failed")
                self.assertEqual(len(self.requests), 1)
                self.manifest[verify.KEYS[0]] = original

    def flaky_first_artifact(self, drops):
        self.manifest[verify.KEYS[0]]["url"] = f"{self.base}/flaky"
        self.drops_left = drops
        return self.run_verification()

    def test_a_dropped_connection_is_tried_again_and_passes(self):
        receipt = self.flaky_first_artifact(drops=2)
        self.assertEqual(receipt["status"], "passed")
        self.assertEqual(sum(path == "/flaky" for path, _ in self.requests), 3)

    def test_a_connection_that_keeps_dropping_fails_naming_the_download(self):
        receipt = self.flaky_first_artifact(drops=99)
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual(sum(path == "/flaky" for path, _ in self.requests), 3)
        self.assertIn("download failed", receipt["artifacts"][0]["error"])

    def test_wrong_bytes_and_a_refused_download_are_not_tried_again(self):
        self.manifest[verify.KEYS[0]]["sha256"] = "0" * 64
        key = f"/{verify.KEYS[0]}"
        receipt = self.run_verification()
        self.assertEqual(receipt["artifacts"][0]["error"], "SHA-256 mismatch")
        self.assertEqual(sum(path == key for path, _ in self.requests), 1)
        self.requests.clear()
        self.manifest[verify.KEYS[0]]["url"] = f"{self.base}/missing"
        self.assertEqual(self.run_verification()["status"], "failed")
        self.assertEqual(sum(path == "/missing" for path, _ in self.requests), 1)

    def test_hash_size_and_http_failures_are_not_reported_as_passed(self):
        for patch in ({"sha256": "0" * 64}, {"size": len(self.payload) + 1}, {"size": len(self.payload) - 1}, {"url": self.base + "/missing"}):
            with self.subTest(patch=patch):
                original = self.manifest[verify.KEYS[0]]
                self.manifest[verify.KEYS[0]] = dict(original, **patch)
                receipt = self.run_verification()
                self.assertEqual(receipt["status"], "failed")
                self.assertEqual(receipt["artifacts"][0]["status"], "failed")
                self.assertEqual(sum(item["status"] == "passed" for item in receipt["artifacts"]), 8)
                self.manifest[verify.KEYS[0]] = original

    def test_a_linux_download_whose_signature_does_not_verify_fails_naming_the_reason(self):
        self.manifest["tim-linux-x64"]["signature"] = self.signer.sign(
            b"other bytes", fixture.desktop_comment("Tim-linux-x64.AppImage", "1.2.3"))
        receipt = self.run_verification()
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual([(item["key"], item.get("error")) for item in receipt["artifacts"] if item["status"] != "passed"],
                         [("tim-linux-x64", "signature refused (file)")])

    def test_a_linux_entry_with_no_signature_fails_before_any_download(self):
        entry = self.manifest["tim-linux-arm64"]
        for reason in ("missing", "malformed"):
            with self.subTest(reason=reason):
                if reason == "missing":
                    del entry["signature"]
                else:
                    entry["signature"] = "bm90IGEgc2lnbmF0dXJl"  # base64 of "not a signature"
                self.requests.clear()
                receipt = self.run_verification()
                self.assertEqual(receipt["status"], "failed")
                self.assertEqual(receipt["error"], f"tim-linux-arm64: signature refused ({reason})")
                self.assertEqual([path for path, _ in self.requests], ["/metadata.json"])

    # The installer's version is read from the installer (#6365).
    def installer(self, payload, **entry):
        """The installer's result when its address serves payload, and the others as they were."""
        served = verify.download
        def download(item, timeout, kept=None):
            if not item["url"].endswith(INSTALLER):
                return served(item, timeout) if kept is None else served(item, timeout, kept)
            if kept is not None:
                kept.extend(payload)
            return len(payload), hashlib.sha256(payload), hashlib.blake2b(payload)
        self.manifest[INSTALLER].update(size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
        self.manifest[INSTALLER].pop("built", None)
        self.manifest[INSTALLER].update(entry)
        with patch.object(verify, "download", side_effect=download):
            receipt = self.run_verification()
        self.assertEqual([item["key"] for item in receipt["artifacts"] if item["status"] != "passed" and item["key"] != INSTALLER], [])
        return next(item for item in receipt["artifacts"] if item["key"] == INSTALLER)

    def test_the_installer_says_the_release_that_built_it(self):
        # A new one, one kept from an earlier release, and an entry from before `built`, built by its own version.
        for payload, entry in ((fixture.program("1.2.3"), dict(built="1.2.3")), (fixture.program("1.1.9"), dict(built="1.1.9")),
                               (KEPT_IN_1_5_2, dict(built="1.5.1")),
                               # Only the block's own texts count.
                               (fixture.program("1.2.3") + "ProductVersion\0\x009.9.9\0".encode("utf-16-le"), dict(built="1.2.3")), (fixture.program("1.2.3"), {})):
            with self.subTest(entry=entry):
                self.assertEqual(self.installer(payload, **entry)["status"], "passed")

    def test_an_installer_that_says_another_version_or_none_fails(self):
        right = fixture.program("1.2.3")
        for case, payload, entry, why in (
                ("an older one said to be new", fixture.program("1.1.9"), dict(built="1.2.3"),
                 "says it is 'harness-install' '1.1.9', not 'harness-install' '1.2.3'"),
                ("1.5.1's said to be new", KEPT_IN_1_5_2, dict(built="1.2.3"),
                 "says it is 'harness-install' '1.5.1', not 'harness-install' '1.2.3'"),
                ("an older one, no built", fixture.program("1.1.9"), {}, "'1.1.9', not"),
                ("a new one said to be kept", right, dict(built="1.1.9"), "'1.2.3', not"),
                ("another program of the same version", fixture.program("1.2.3", name="harness"), dict(built="1.2.3"), "says it is 'harness' "),
                ("no program", b"no program", dict(built="1.2.3"), "has 0 version blocks, not one"),
                ("a second block behind the first", right + fixture.program("1.1.9"), dict(built="1.1.9"), "has 2 version blocks, not one"),
                ("a block with no version", right.replace("ProductVersion".encode("utf-16-le"), "ProductVersiom".encode("utf-16-le")),
                 dict(built="1.2.3"), "its version block has 0 ProductVersion, not one"),
                ("a block with two", fixture.program("1.2.3", name="ProductVersion\x001.1.9"), dict(built="1.2.3"),
                 "its version block has 2 ProductVersion, not one")):
            with self.subTest(case=case):
                result = self.installer(payload, **entry)
                self.assertEqual(result["status"], "failed", result)
                self.assertIn(why, result["error"])

    def test_an_installer_on_disk_is_read_before_its_upload(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "Tim-install.exe"
            for payload, code, says in ((fixture.program("1.2.3"), 0, "Tim-install.exe: built by 1.2.3"),
                                        (KEPT_IN_1_5_2, 1, "error: Tim-install.exe: says it is 'harness-install' '1.5.1', not "),
                                        (b"MZ no block", 1, "error: Tim-install.exe: has 0 version blocks, not one")):
                with self.subTest(says=says):
                    path.write_bytes(payload)
                    done = subprocess.run([sys.executable, "-I", str(SCRIPT), "1.2.3", "--installer", str(path)], cwd=folder,
                                          capture_output=True, text=True, timeout=15)
                    self.assertEqual(done.returncode, code, done.stderr)
                    self.assertIn(says, done.stderr if code else done.stdout)
                    # As --signed: it reads the file alone and writes no receipt.
                    self.assertEqual([item.name for item in Path(folder).iterdir()], [path.name])

    def test_an_installer_whose_download_dropped_halfway_is_read_from_the_next_try(self):
        payload, tries = fixture.program("1.2.3"), []
        def download(item, timeout, kept):
            tries.append(item)
            kept.extend(payload)
            if len(tries) == 1:
                raise verify.ConnectionDropped("dropped")
            return len(payload), hashlib.sha256(payload), hashlib.blake2b(payload)
        entry = dict(self.manifest[INSTALLER], size=len(payload), sha256=hashlib.sha256(payload).hexdigest(), built="1.2.3")
        with patch.object(verify, "download", side_effect=download), patch.object(verify.time, "sleep"):
            result = verify.verify_artifact((INSTALLER, entry), 5)
        self.assertEqual((result["status"], len(tries)), ("passed", 2), result)

    def test_without_a_key_argument_the_pinned_key_decides(self):
        receipt = verify.verify("1.2.3", self.base + "/metadata.json")
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual({item["key"]: item.get("error") for item in receipt["artifacts"] if item["status"] != "passed"},
                         {"tim-linux-x64": "signature refused (key)", "tim-linux-arm64": "signature refused (key)"})

    def test_transfer_deadline_fails_in_bounded_time(self):
        self.delay = 1.5
        start = time.monotonic()
        # One wave, as with six downloads: two waves of nine sat at the 1.3 s bound on a loaded Mac.
        receipt = self.run_verification(timeout=0.1, jobs=len(verify.KEYS))
        self.assertEqual(receipt["status"], "failed")
        self.assertLess(time.monotonic() - start, 1.3)

    def test_cli_preserves_failed_receipt_and_exit_status(self):
        self.manifest.pop(verify.KEYS[0])
        with tempfile.TemporaryDirectory() as folder:
            receipt = Path(folder) / "receipt.json"
            code = verify.main(["1.2.3", "--manifest-url", self.base + "/metadata.json", "--receipt", str(receipt)])
            self.assertEqual(code, 1)
            self.assertEqual(json.loads(receipt.read_text())["status"], "failed")

    def frozen_old_keys(self, version="1.2.0"):
        """The desktop-* keys the bridge release left frozen, beside Tim's."""
        for key in verify.KEYS:
            old = key.replace("tim-", "desktop-", 1)
            self.manifest[old] = dict(self.manifest[key], version=version, url=f"{self.base}/{old}")

    def test_a_release_publishes_tims_nine_keys_and_nothing_of_the_bridge(self):
        self.assertEqual(verify.KEYS, (
            "tim-macos", "tim-macos-dmg", "tim-macos-arm64", "tim-macos-arm64-dmg", "tim-linux-x64", "tim-linux-arm64",
            "tim-windows-x64", "tim-windows-arm64", "tim-windows-installer"))
        self.assertEqual(verify.SIGNED, LINUX)
        for name in ("BRIDGE_KEYS", "keys_for"):
            self.assertFalse(hasattr(verify, name), name)

    def test_tims_nine_downloads_are_checked_and_the_frozen_old_keys_are_not(self):
        self.frozen_old_keys()
        receipt = self.run_verification()
        self.assertEqual(receipt["status"], "passed", receipt)
        self.assertEqual([item["key"] for item in receipt["artifacts"]], list(verify.KEYS))
        self.assertFalse([path for path, _ in self.requests if path.startswith("/desktop-")])

    def test_the_bridge_flag_is_gone(self):
        with self.assertRaises(SystemExit):
            verify.main(["1.2.3", "--manifest-url", self.base + "/metadata.json", "--bridge"])
        self.assertEqual(self.requests, [])

    def test_signed_takes_tims_appimages_and_nothing_else(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("Tim-linux-x64.AppImage", "Harness-linux-arm64.AppImage"):
                path = Path(folder) / name
                path.write_bytes(self.payload)
                path.with_name(name + ".sig").write_text(self.signer.sign(self.payload, fixture.desktop_comment(name, "1.2.3")))
            original = verify.pinned_public_key
            verify.pinned_public_key = lambda: self.signer.public_key
            try:
                self.assertEqual(verify.main(["1.2.3", "--signed", f"{folder}/Tim-linux-x64.AppImage"]), 0)
            finally:
                verify.pinned_public_key = original
            for name in ("Harness-linux-arm64.AppImage", "Tim.AppImage"):
                with self.subTest(name=name), self.assertRaises(SystemExit):
                    verify.main(["1.2.3", "--signed", f"{folder}/{name}"])

    def test_internal_macos_scope_keeps_all_four_and_release_still_requires_nine(self):
        macos = tuple(key for key in verify.KEYS if key.startswith("tim-macos"))
        manifest = {key: self.manifest[key] for key in macos}
        self.assertEqual(len(verify.entries_for_version(manifest, "1.2.3", keys=macos)), 4)
        with self.assertRaises(ValueError):
            verify.entries_for_version(manifest, "1.2.3")
        manifest.pop(macos[-1])
        with self.assertRaises(ValueError):
            verify.entries_for_version(manifest, "1.2.3", keys=macos)


if __name__ == "__main__":
    unittest.main()
