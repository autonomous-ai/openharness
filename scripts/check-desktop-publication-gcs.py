#!/usr/bin/env python3
"""Exercise real publication preconditions using tiny, run-owned GCS fixtures.

Requires GitHub run/attempt IDs. Never accepts a production metadata path, and
always removes only its own fixture prefix. No application is built or released.
"""
import atexit
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

spec = importlib.util.spec_from_file_location("desktop_publication_fixture",
                                              Path(__file__).with_name("desktop_publication_fixture.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
FixtureSigner, artifact_upload_script, make_parts, publisher = (
    fixture.FixtureSigner, fixture.artifact_upload_script, fixture.make_parts, fixture.publisher)


def must_reject(operation):
    try:
        operation()
    except (ValueError, RuntimeError):
        return
    raise AssertionError("unsafe publication unexpectedly succeeded")


def main():
    bucket, = sys.argv[1:]
    run = os.environ.get("GITHUB_RUN_ID", "")
    attempt = os.environ.get("GITHUB_RUN_ATTEMPT", "")
    if not re.fullmatch(r"[a-z0-9._-]+", bucket) or not run.isdigit() or not attempt.isdigit():
        raise ValueError("requires a bucket and numeric GitHub run/attempt IDs")
    prefix = f"harness/desktop/.publication-check/{run}-{attempt}"
    base = f"gs://{bucket}/{prefix}"
    uri = f"{base}/metadata.json"
    try:
        with tempfile.TemporaryDirectory(prefix="desktop-publication-check-") as folder:
            root = Path(folder)
            parts = root / "parts"
            # A throwaway key signs the Linux fakes, and only this run's verify trusts it: the release key never leaves sign-linux.
            signer = FixtureSigner(root / "signer")
            # The bridge, then a release after it: the old keys stay at the bridge's version.
            for version, bridge in (("0.0.1", True), ("0.0.3", False)):
                for name in publisher.BRIDGE_PARTS:
                    (parts / name).unlink(missing_ok=True)
                entries = make_parts(parts, version, f"https://storage.googleapis.com/{bucket}/{prefix}/{version}", signer, bridge)
                files = [str(parts / key) for key in entries]
                publisher.manifests.gcloud("storage", "cp", *files, f"{base}/{version}/", "--if-generation-match=0")
                publisher.publish(uri, version, parts, allow_initialize=True, bridge=bridge)
                receipt = publisher.verification.verify(version, f"https://storage.googleapis.com/{bucket}/{prefix}/metadata.json",
                                                        public_key=signer.public_key, bridge=bridge)
                assert receipt["status"] == "passed", receipt
                print(f"PASS: publish and verify all {len(entries)} {version} fixtures", flush=True)

            live, generation = publisher.read_live(uri)
            assert {key: live[key]["version"] for key in publisher.verification.BRIDGE_KEYS} == dict.fromkeys(
                publisher.verification.BRIDGE_KEYS, "0.0.1"), live
            make_parts(parts, "0.0.4", "https://fixture.invalid/never-uploaded", signer, bridge=True)
            must_reject(lambda: publisher.publish(uri, "0.0.4", parts, bridge=True))
            for name in publisher.BRIDGE_PARTS:
                (parts / name).unlink()
            assert publisher.read_live(uri) == (live, generation)
            print("PASS: after the bridge the old keys stay frozen and a second bridge is refused", flush=True)
            for version in ("0.0.2", "0.0.3"):
                make_parts(parts, version, "https://fixture.invalid/never-uploaded", signer)
                must_reject(lambda: publisher.publish(uri, version, parts))
            assert publisher.read_live(uri) == (live, generation)
            print("PASS: late older and duplicate releases preserve the current version", flush=True)

            make_parts(parts, "0.0.4", "https://fixture.invalid/never-uploaded", signer)
            (parts / "linux-arm64.json").unlink()
            must_reject(lambda: publisher.publish(uri, "0.0.4", parts))
            assert publisher.read_live(uri) == (live, generation)
            print("PASS: incomplete platform sets never change the manifest", flush=True)

            # An external writer wins after the publisher reads. The stale writer
            # must get a real GCS precondition failure and preserve those changes.
            # The publisher writes with --at the generation it checked (gcs_manifest.py, #5434): the first write over
            # it lands, and a second one over the same generation is refused by GCS itself.
            mark = {"written": True}
            publisher.manifests.write(uri, [("key", "fixture_concurrent_write", mark)], {"at": int(generation)})
            must_reject(lambda: publisher.manifests.write(uri, [("key", "fixture_stale_write", mark)], {"at": int(generation)}))
            assert publisher.read_live(uri)[0] == dict(live, fixture_concurrent_write=mark)
            print("PASS: stale generation cannot overwrite a concurrent writer", flush=True)

            # Each actual upload call site and the check it runs before the upload (#5382): the same bytes again
            # skip, so a rerun of a release is safe; other bytes fail and the first bytes stay.
            payload = root / "artifact"
            for script, variable in (("upload-desktop.sh", "ZIP"), ("upload-desktop.sh", "DMG"), ("upload-desktop-linux.sh", "OUTPUT"),
                                     ("upload-desktop-windows.sh", "FILE")):
                payload.write_text("original fixture bytes")
                path = f"{prefix}/immutable-{variable}"
                env = dict(os.environ, **{variable: str(payload)}, GCS_BUCKET=bucket, GCS_PATH=path, DMG_GCS_PATH=path)
                command = ["bash", "-eu", "-c", artifact_upload_script(script, variable)]
                subprocess.run(command, env=env, check=True, capture_output=True, text=True, timeout=90)
                again = subprocess.run(command, env=env, check=True, capture_output=True, text=True, timeout=90)
                assert "already uploaded" in again.stdout, again.stdout
                payload.write_text("replacement fixture bytes")
                result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=90)
                assert result.returncode != 0, result.stdout
                assert publisher.manifests.gcloud("storage", "cat", f"gs://{bucket}/{path}") == "original fixture bytes"
            print("PASS: macOS ZIP/DMG, Linux and Windows upload commands skip the same bytes and refuse other bytes", flush=True)
        if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(summary, "a") as stream:
                stream.write("Desktop publication contract passed against disposable GCS fixtures: every platform's publication/downloads, superseded and duplicate versions, incomplete builds, concurrent manifest writes, and immutable artifacts.\n")
    finally:
        # The prefix is constructed above from numeric run/attempt IDs, never user
        # input or the production metadata_path. An empty/root cleanup is impossible.
        publisher.manifests.gcloud("storage", "rm", "--recursive", base + "/")
    return 0


if __name__ == "__main__":
    sys.exit(main())
