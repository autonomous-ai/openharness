#!/usr/bin/env python3
"""Upload one versioned release file once (#5382): the one check before every versioned upload on every platform.

A versioned path is immutable: the CDN keeps the first bytes it served for it (1.1.56, 2026-09-18). So before an upload
this reads what is at the path:
- nothing: a create-only upload (--if-generation-match=0);
- the same sha-256: skip, and say so; a rerun of a release that already uploaded this file goes on;
- different bytes: fail, naming the path and both hashes; nothing is overwritten, and the fix is a new version.
GCS keeps no sha-256, so an object that is there is read back (pinned to its generation) and hashed: only on a rerun.

Usage: gcs_put_once.py <file> <gs://bucket/object> [--cache-control VALUE] [--content-type VALUE]
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys

IMMUTABLE = "public, max-age=31536000, immutable"
OBJECT = re.compile(r"gs://[a-z0-9][a-z0-9._-]*[a-z0-9]/[A-Za-z0-9._/-]*[A-Za-z0-9._-]")
# A 404 is the one answer that means "nothing there": any other failure (auth, 503) stops the upload.
ABSENT = re.compile(r"\b404\b")
# Someone created the object between the check and the create-only upload: read it again.
LOST_RACE = re.compile(r"\b412\b")


class Refused(RuntimeError):
    """The path holds other bytes, or changed while this ran; nothing was overwritten."""


def gcloud(*args, timeout=900):
    result = subprocess.run(["gcloud", *args], capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "gcloud failed")
    return result.stdout


def read_sha256(uri):
    """The sha-256 of an object, uri pinned as gs://…#generation."""
    result = subprocess.run(["gcloud", "storage", "cat", uri], capture_output=True, timeout=900)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace").strip() or "gcloud storage cat failed")
    return hashlib.sha256(result.stdout).hexdigest()


def found(run, uri):
    """(generation, size) of the object at uri, or None when there is none."""
    try:
        description = json.loads(run("storage", "objects", "describe", uri, "--format=json"))
    except RuntimeError as error:
        if ABSENT.search(str(error)):
            return None
        raise
    return str(description["generation"]), int(description["size"])


def put_once(source, destination, *, size, sha256, cache_control=IMMUTABLE, content_type=None, run=None, log=print):
    """Upload source (a file, or a pinned gs:// object for a copy) to destination unless the same bytes are there.

    Returns "uploaded" or "skipped"; raises Refused when destination holds other bytes."""
    run = run or gcloud
    if not OBJECT.fullmatch(destination) or ".." in destination.split("/"):
        raise ValueError(f"{destination!r} is not a literal gs://bucket/object path; nothing was uploaded")
    for _ in range(2):
        there = found(run, destination)
        if there is None:
            args = ["storage", "cp", source, destination, "--if-generation-match=0", f"--cache-control={cache_control}"]
            if content_type:
                args.append(f"--content-type={content_type}")
            try:
                run(*args)
            except RuntimeError as error:
                if LOST_RACE.search(str(error)):
                    continue
                raise
            log(f">> uploaded {destination} ({size} bytes, sha256={sha256})")
            return "uploaded"
        generation, there_size = there
        there_sha = read_sha256(f"{destination}#{generation}") if there_size == size else None
        if there_sha == sha256:
            log(f">> already uploaded: {destination} (sha256={sha256}); skipped")
            return "skipped"
        held = f"sha256={there_sha}, {there_size} bytes" if there_sha else f"{there_size} bytes"
        raise Refused(f"{destination} already holds different bytes ({held}; this upload: sha256={sha256}, "
                      f"{size} bytes). Versioned files are immutable, so nothing was overwritten: "
                      "publish a new version (desktop/RELEASE.md).")
    raise Refused(f"{destination} changed while it was being uploaded; nothing was overwritten")


def file_digest(path):
    digest, size = hashlib.sha256(), 0
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("file")
    parser.add_argument("destination")
    parser.add_argument("--cache-control", default=IMMUTABLE)
    parser.add_argument("--content-type")
    args = parser.parse_args(argv)
    try:
        sha256, size = file_digest(args.file)
        put_once(args.file, args.destination, size=size, sha256=sha256, cache_control=args.cache_control,
                 content_type=args.content_type)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
