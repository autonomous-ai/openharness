#!/usr/bin/env python3
"""Merge a Harness Pro release build into one factory image, written at 0x0 on an erased chip.

    python3 -I scripts/factory_image.py BUILD_DIR    (upload-firmware.sh builds into build-release/)

Reads BUILD_DIR/flash_args and writes BUILD_DIR/harness-pro-<version>-factory.bin: the bootloader, partition table,
ota_data and app at the offsets partitions.csv and flash.sh use, 0xFF (erased flash) in the gaps, ending at the app's
last byte. Refuses, writing nothing, unless the parts are exactly those four, each present, non-empty and clear of the
next, the bootloader is for the ESP32-P4 and the app passes upload-firmware.sh's own checks. The merge is done here,
not with esptool merge-bin (same bytes), so the layout and the merge are tested offline.

It builds, flashes and uploads nothing. How the factory writes the file: devices/harness-pro/README.md, "Factory image".
"""
from __future__ import annotations

import hashlib
import pathlib
import subprocess
import sys

SCRIPTS = pathlib.Path(__file__).resolve().parent
PARTS = {
    0x2000: "bootloader/bootloader.bin",
    0x8000: "partition_table/partition-table.bin",
    0xF000: "ota_data_initial.bin",
    0x20000: "harness_pro.bin",
}
ESP32P4_CHIP_ID = 18


class Refused(Exception):
    """The build cannot become a factory image; the message is the reason."""


def check_app(app: pathlib.Path) -> str | None:
    """upload-firmware.sh's image checks, so the factory and OTA images pass the same ones."""
    r = subprocess.run(["bash", str(SCRIPTS / "upload-firmware.sh"), "--check-only", str(app)],
                       capture_output=True, text=True)
    if r.returncode == 0:
        return None
    lines = (r.stdout + r.stderr).strip().splitlines()
    return "; ".join(line.removeprefix("refused: ") for line in lines) or "upload-firmware.sh exit %d" % r.returncode


def app_version(app: bytes) -> str:
    """esp_app_desc_t.version, read where upload-firmware.sh reads it."""
    return app[0x30:0x50].split(b"\0")[0].decode("ascii", "replace")


def check_flash_args(build_dir: pathlib.Path) -> None:
    try:
        text = (build_dir / "flash_args").read_text()
    except (OSError, ValueError) as e:
        raise Refused("cannot read %s: %s" % (build_dir / "flash_args", e)) from None
    lines = text.splitlines()
    if not lines or not lines[0].startswith("--"):
        raise Refused("flash_args does not start with the flash options")
    parts: dict[int, str] = {}
    for line in filter(str.strip, lines[1:]):
        try:
            offset, path = line.split()
            offset = int(offset, 0)
        except ValueError:
            raise Refused("flash_args line '%s' is not '<offset> <path>'" % line) from None
        # A stale or hand-edited file can name an offset twice; neither line is trusted.
        if offset in parts:
            raise Refused("flash_args names 0x%x twice" % offset)
        parts[offset] = path
    for offset, path in parts.items():
        if PARTS.get(offset) != path:
            raise Refused("flash_args has an unexpected part: 0x%x %s" % (offset, path))
    for offset, path in PARTS.items():
        if offset not in parts:
            raise Refused("flash_args has no 0x%x %s" % (offset, path))


def make(build_dir: pathlib.Path, check_app=check_app) -> pathlib.Path:
    check_flash_args(build_dir)
    data = {}
    for offset, path in PARTS.items():
        try:
            data[offset] = (build_dir / path).read_bytes()
        except OSError as e:
            raise Refused("cannot read %s: %s" % (path, e)) from None
        if not data[offset]:
            raise Refused("%s is empty" % path)
    offsets = sorted(PARTS)
    for offset, following in zip(offsets, offsets[1:]):
        if offset + len(data[offset]) > following:
            raise Refused("%s overlaps %s at 0x%x" % (PARTS[offset], PARTS[following], following))
    boot = data[0x2000]
    chip = int.from_bytes(boot[12:14], "little")
    if len(boot) < 14 or chip != ESP32P4_CHIP_ID:
        raise Refused("bootloader chip id is %d, want %d (ESP32-P4)" % (chip, ESP32P4_CHIP_ID))
    app_path = build_dir / PARTS[0x20000]
    reason = check_app(app_path)
    if reason is not None:
        raise Refused("app %s: %s" % (app_path, reason))
    image = bytearray(b"\xff" * (0x20000 + len(data[0x20000])))
    for offset, part in data.items():
        image[offset:offset + len(part)] = part
    out = build_dir / ("harness-pro-%s-factory.bin" % app_version(data[0x20000]))
    out.write_bytes(image)
    return out


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: factory_image.py BUILD_DIR", file=sys.stderr)
        return 2
    try:
        out = make(pathlib.Path(argv[0]))
    except Refused as e:
        print("refused: %s" % e, file=sys.stderr)
        return 1
    image = out.read_bytes()
    print("%s\n%d bytes\nsha256 %s\nversion %s"
          % (out, len(image), hashlib.sha256(image).hexdigest(), app_version(image[0x20000:])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
