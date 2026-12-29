#!/usr/bin/env python3
"""Merge a Harness Pro or Harness Max release build into one factory image, written at 0x0 on an erased chip.

    python3 -I scripts/factory_image.py [--board pro|max] BUILD_DIR    (upload-firmware.sh builds into build-release/)

--board is pro by default. Reads BUILD_DIR/flash_args and writes BUILD_DIR/harness-<board>-<version>-factory.bin: the
bootloader, partition table, ota_data and the board's app at the offsets partitions.csv and flash.sh use, 0xFF (erased
flash) in the gaps, ending at the app's last byte. Refuses, writing nothing, unless the parts are exactly those four,
each present, non-empty and clear of the next, the bootloader is for the ESP32-P4, the app is the board's own (by its
file name and its project name) and passes upload-firmware.sh's own checks for that board. The merge is done here, not
with esptool merge-bin (same bytes), so the layout and the merge are tested offline.

It builds, flashes and uploads nothing. How the factory writes the file: devices/harness-pro/README.md, "Factory image".
"""
from __future__ import annotations

import hashlib
import pathlib
import subprocess
import sys

SCRIPTS = pathlib.Path(__file__).resolve().parent
# Each board's app binary and its esp_app_desc_t.project_name; upload-firmware.sh keeps the same table.
BOARDS = {
    "pro": ("harness_pro.bin", "harness_pro"),
    "max": ("harness_max.bin", "harness_max"),
}
APP_OFFSET = 0x20000
ESP32P4_CHIP_ID = 18
USAGE = "usage: factory_image.py [--board pro|max] BUILD_DIR"


class Refused(Exception):
    """The build cannot become a factory image; the message is the reason."""


def parts(board: str) -> dict[int, str]:
    """The four parts flash_args must name for the board, by offset."""
    return {
        0x2000: "bootloader/bootloader.bin",
        0x8000: "partition_table/partition-table.bin",
        0xF000: "ota_data_initial.bin",
        APP_OFFSET: BOARDS[board][0],
    }


def check_app(app: pathlib.Path, board: str) -> str | None:
    """upload-firmware.sh's image checks for the board, so the factory and OTA images pass the same ones."""
    r = subprocess.run(["bash", str(SCRIPTS / "upload-firmware.sh"), "--board", board, "--check-only", str(app)],
                       capture_output=True, text=True)
    if r.returncode == 0:
        return None
    lines = (r.stdout + r.stderr).strip().splitlines()
    return "; ".join(line.removeprefix("refused: ") for line in lines) or "upload-firmware.sh exit %d" % r.returncode


def app_version(app: bytes) -> str:
    """esp_app_desc_t.version, read where upload-firmware.sh reads it."""
    return app[0x30:0x50].split(b"\0")[0].decode("ascii", "replace")


def app_project(app: bytes) -> str:
    """esp_app_desc_t.project_name, read where upload-firmware.sh reads it."""
    return app[0x50:0x70].split(b"\0")[0].decode("ascii", "replace")


def check_flash_args(build_dir: pathlib.Path, want: dict[int, str]) -> None:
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
    # Another board's build names its own app at 0x20000, so it stops here as an unexpected part.
    for offset, path in parts.items():
        if want.get(offset) != path:
            raise Refused("flash_args has an unexpected part: 0x%x %s" % (offset, path))
    for offset, path in want.items():
        if offset not in parts:
            raise Refused("flash_args has no 0x%x %s" % (offset, path))


def make(build_dir: pathlib.Path, check_app=check_app, board: str = "pro") -> pathlib.Path:
    if board not in BOARDS:
        raise Refused("unknown board %r, want %s" % (board, " or ".join(BOARDS)))
    layout = parts(board)
    check_flash_args(build_dir, layout)
    data = {}
    for offset, path in layout.items():
        try:
            data[offset] = (build_dir / path).read_bytes()
        except OSError as e:
            raise Refused("cannot read %s: %s" % (path, e)) from None
        if not data[offset]:
            raise Refused("%s is empty" % path)
    offsets = sorted(layout)
    for offset, following in zip(offsets, offsets[1:]):
        if offset + len(data[offset]) > following:
            raise Refused("%s overlaps %s at 0x%x" % (layout[offset], layout[following], following))
    boot = data[0x2000]
    chip = int.from_bytes(boot[12:14], "little")
    if len(boot) < 14 or chip != ESP32P4_CHIP_ID:
        raise Refused("bootloader chip id is %d, want %d (ESP32-P4)" % (chip, ESP32P4_CHIP_ID))
    # A renamed binary of the other board still carries its own project name.
    project, want = app_project(data[APP_OFFSET]), BOARDS[board][1]
    if project != want:
        raise Refused("app project is '%s', want %s" % (project, want))
    app_path = build_dir / layout[APP_OFFSET]
    reason = check_app(app_path, board)
    if reason is not None:
        raise Refused("app %s: %s" % (app_path, reason))
    image = bytearray(b"\xff" * (APP_OFFSET + len(data[APP_OFFSET])))
    for offset, part in data.items():
        image[offset:offset + len(part)] = part
    out = build_dir / ("harness-%s-%s-factory.bin" % (board, app_version(data[APP_OFFSET])))
    out.write_bytes(image)
    return out


def main(argv: list[str]) -> int:
    board = "pro"
    if argv[:1] == ["--board"]:
        board, argv = (argv[1] if len(argv) > 1 else None), argv[2:]
    if board not in BOARDS or len(argv) != 1:
        print(USAGE, file=sys.stderr)
        return 2
    try:
        # The module's check_app, looked up now, so a test can stand in for upload-firmware.sh.
        out = make(pathlib.Path(argv[0]), check_app, board)
    except Refused as e:
        print("refused: %s" % e, file=sys.stderr)
        return 1
    image = out.read_bytes()
    print("%s\n%d bytes\nsha256 %s\nversion %s"
          % (out, len(image), hashlib.sha256(image).hexdigest(), app_version(image[APP_OFFSET:])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
