#!/usr/bin/env python3
"""Put Tim's icon in every place the Desktop app and the devices show it, from the files beside this script.

    python3 -I docs/branding/tim/build_icons.py [--check]   # needs Pillow; run from anywhere

The PNGs here are the art as drawn: tim-navy-plain-{1024,512,256}.png are renders of the master
(tim-navy-plain.svg), and tim-navy-plain-{128,64,32,16}.png are renders of the hand-tuned cuts
(tim-navy-plain-{128,64,32,16}.svg), which a resample of the master would blur. So every shipped PNG is a byte copy
of one of them (the devices' copy re-encoded without metadata, same pixels), and nothing is resampled but the Windows
icon's 24 and 48 px frames, which have no cut of their own: each comes from the nearest larger cut (32 and 64) with
LANCZOS.
The macOS app_icon.svg is the master with a comment saying where it comes from.
--check writes nothing and fails when a shipped file differs; it reads the .ico back and compares every frame's pixels.
After a change here, rebake the Harness Max's app icons: devices/harness-pro/firmware/scripts/gen_app_icons.py --max.
"""
import argparse
import io
import json
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
MAC_SET = "desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset"
ICO = "desktop/windows/runner/resources/app_icon.ico"


def art(size: int) -> Path:
    return HERE / f"tim-navy-plain-{size}.png"


# Shipped path: the PNG it is a copy of.
COPIES = {f"{MAC_SET}/app_icon_{s}.png": art(s) for s in (16, 32, 64, 128, 256, 512, 1024)}
COPIES.update({
    "desktop/assets/app_icon.png": art(256),        # in the app: sign-in, About, the setup tour
    "desktop/linux/harness.png": art(512),          # the Linux window and launcher icon
})
# The devices' Desktop app icon (gen_app_icons.py --max): the 256 render's pixels with no ancillary chunk (its sRGB and
# eXIf), as every file in .github/assets/apps holds (test_app_icons.py).
DEVICE_ICON = ".github/assets/apps/harness.png"
# The Windows icon's frames: size: (source size, or the same size when the art has it).
ICO_FRAMES = {16: 16, 24: 32, 32: 32, 48: 64, 64: 64, 256: 256}
SVG_NOTE = ("  <!-- Tim's app icon: the master, docs/branding/tim/tim-navy-plain.svg, on the macOS icon grid (an 824 px tile in"
            " 1024).\n       Written by docs/branding/tim/build_icons.py, with the PNGs beside it; see docs/branding/tim/README.md."
            " -->\n")


def svg() -> str:
    first, rest = (HERE / "tim-navy-plain.svg").read_text().split("\n", 1)
    return first + "\n" + SVG_NOTE + rest


def frame(size: int) -> Image.Image:
    im = Image.open(art(ICO_FRAMES[size])).convert("RGBA")
    return im if im.size == (size, size) else im.resize((size, size), Image.Resampling.LANCZOS)


def ico() -> bytes:
    frames = [frame(s) for s in sorted(ICO_FRAMES)]
    out = io.BytesIO()
    frames[-1].save(out, "ICO", sizes=[f.size for f in frames], append_images=frames[:-1])
    return out.getvalue()


def device_icon() -> bytes:
    out = io.BytesIO()
    Image.frombytes("RGBA", (256, 256), Image.open(art(256)).convert("RGBA").tobytes()).save(out, "PNG")
    return out.getvalue()


def device_icon_problems(data: bytes) -> list:
    """The device icon is the 256 render's pixels and carries no ancillary chunk."""
    chunks, i = [], 8
    while i < len(data):
        chunks.append(data[i + 4:i + 8].decode("latin-1"))
        i += 12 + int.from_bytes(data[i:i + 4], "big")
    bad = [f"{DEVICE_ICON}: ancillary chunk {c}" for c in chunks if c[0].islower()]
    if Image.open(io.BytesIO(data)).convert("RGBA").tobytes() != Image.open(art(256)).convert("RGBA").tobytes():
        bad.append(f"{DEVICE_ICON}: not the pixels of docs/branding/tim/{art(256).name}")
    return bad


def ico_problems(data: bytes) -> list:
    """What differs between the .ico data holds and the frames it should hold, each read back."""
    im = Image.open(io.BytesIO(data))
    sizes = sorted(w for w, _ in im.ico.sizes())
    if sizes != sorted(ICO_FRAMES):
        return [f"{ICO}: sizes {sizes}, want {sorted(ICO_FRAMES)}"]
    return [f"{ICO}: the {s} px frame differs" for s in sorted(ICO_FRAMES)
            if im.ico.getimage((s, s)).convert("RGBA").tobytes() != frame(s).tobytes()]


def catalog_problems() -> list:
    """Each macOS slot's file is its points times its scale in pixels."""
    slots = json.loads((ROOT / MAC_SET / "Contents.json").read_text())["images"]
    bad = []
    for slot in slots:
        want = int(slot["size"].split("x")[0]) * int(slot["scale"].rstrip("x"))
        got = Image.open(ROOT / MAC_SET / slot["filename"]).size
        if got != (want, want):
            bad.append(f"{MAC_SET}/{slot['filename']}: {got[0]}x{got[1]} in the {slot['size']}@{slot['scale']} slot")
    return bad


def main(argv: list) -> int:
    parser = argparse.ArgumentParser(description="Copy Tim's icon into the Desktop app and the devices' assets.")
    parser.add_argument("--check", action="store_true", help="write nothing; fail when a shipped file differs")
    args = parser.parse_args(argv)
    svg_path = ROOT / MAC_SET / "app_icon.svg"
    if not args.check:
        for dest, src in COPIES.items():
            (ROOT / dest).write_bytes(src.read_bytes())
        svg_path.write_text(svg())
        (ROOT / ICO).write_bytes(ico())
        (ROOT / DEVICE_ICON).write_bytes(device_icon())
    bad = [f"{dest}: not a copy of docs/branding/tim/{src.name}" for dest, src in COPIES.items()
           if not (ROOT / dest).exists() or (ROOT / dest).read_bytes() != src.read_bytes()]
    if not svg_path.exists() or svg_path.read_text() != svg():
        bad.append(f"{MAC_SET}/app_icon.svg: not the master with its note")
    bad += device_icon_problems((ROOT / DEVICE_ICON).read_bytes()) if (ROOT / DEVICE_ICON).exists() else [
        f"{DEVICE_ICON}: missing"]
    bad += ico_problems((ROOT / ICO).read_bytes()) if (ROOT / ICO).exists() else [f"{ICO}: missing"]
    bad += catalog_problems()
    for line in bad:
        print(line, file=sys.stderr)
    if bad and args.check:
        print("stale: run python3 -I docs/branding/tim/build_icons.py", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
