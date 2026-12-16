#!/usr/bin/env python3
"""Put Tim's icon in every place the Desktop app, the phone app and the devices show it, from the files beside this script.

    python3 -I docs/branding/tim/build_icons.py [--check]   # needs Pillow; run from anywhere

Two sets of art, each as drawn:
- The grid-margin set, tim-navy-plain-*.png: the tile on the macOS icon grid (824 px in 1024). 1024/512/256 are
  renders of the master (tim-navy-plain.svg), 128/64/48/32/24/16 renders of the hand-tuned cuts beside it. It feeds
  macOS, the in-app logo and the devices, whose icons sit on that grid as the other apps' do.
- The full-bleed set, fullbleed/tim-navy-fullbleed-*.png: the tile filling its canvas, for Windows and Linux, which
  add no margin of their own. 1024 is the master's render (fullbleed/tim-navy-fullbleed.svg), 256 to 16 hand-tuned cuts.
Every shipped PNG is a byte copy of one of them (the devices' re-encoded without metadata, same pixels), and every
Windows frame is a full-bleed cut as it is. The one resample: Linux's 512, the full-bleed 1024 halved with LANCZOS
(there is no 512 cut).
The macOS app_icon.svg is the master with a comment saying where it comes from.
--check writes nothing and fails when a shipped file differs: it reads the .ico back and requires every frame's pixels
to be its source's, byte for byte, and Linux's to be the halved 1024's.
After a change here, rebake the Harness Max's app icons: devices/harness-pro/firmware/scripts/gen_app_icons.py --max.

The phone (#5407, PR 3) is drawn from the full-bleed set too:
- iOS: every AppIcon slot is the tile flattened on its navy, no alpha (App Store Connect refuses one; iOS rounds the
  corners itself). Each is drawn from the master's geometry by the rule the cuts follow (mark(), checked against
  every cut), so the mark stays on whole pixels, one shape, at sizes no cut was drawn for; the 1024 is the master exactly.
- Android: an adaptive icon (a navy background, the mark as its foreground, the same mark as its monochrome layer for
  themed icons), legacy PNGs for Android 7 (the 48 cut, the larger ones the master's corners with the mark drawn by the
  rule), and a white mark for the status bar (ic_stat_tim): a navy tile there would be a solid square.
The mark is logo B: the T turned 90 degrees counter-clockwise, one shape (a line the tile's full height and, from it,
an arm to the right edge), drawn as one path or one set of whole pixels so no seam shows at any size.
- The in-app logo (mobile/assets/app_icon.png, sign-in and setup): the full-bleed 256 cut.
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
LINUX = "desktop/linux/harness.png"   # the Linux window and launcher icon
LINUX_SIZE = 512


def art(size: int) -> Path:
    """The grid-margin set: macOS, the in-app logo, the devices."""
    return HERE / f"tim-navy-plain-{size}.png"


def full(size: int) -> Path:
    """The full-bleed set: Windows and Linux."""
    return HERE / "fullbleed" / f"tim-navy-fullbleed-{size}.png"


# Shipped path: the PNG it is a copy of.
COPIES = {f"{MAC_SET}/app_icon_{s}.png": art(s) for s in (16, 32, 64, 128, 256, 512, 1024)}
COPIES["desktop/assets/app_icon.png"] = art(256)   # in the app: sign-in, About, the setup tour
# The devices' Desktop app icon (gen_app_icons.py --max): the 256 render's pixels with no ancillary chunk (its sRGB and
# eXIf), as every file in .github/assets/apps holds (test_app_icons.py).
DEVICE_ICON = ".github/assets/apps/harness.png"
# The Windows icon's frames, each the full-bleed art at its own size.
ICO_FRAMES = (16, 24, 32, 48, 64, 256)
SVG_NOTE = ("  <!-- Tim's app icon: the master, docs/branding/tim/tim-navy-plain.svg, on the macOS icon grid (an 824 px tile in"
            " 1024).\n       Written by docs/branding/tim/build_icons.py, with the PNGs beside it; see docs/branding/tim/README.md."
            " -->\n")


def svg() -> str:
    first, rest = (HERE / "tim-navy-plain.svg").read_text().split("\n", 1)
    return first + "\n" + SVG_NOTE + rest


def rgba(path: Path, size: int) -> Image.Image:
    im = Image.open(path).convert("RGBA")
    if im.size != (size, size):   # never resampled: a cut of the wrong size is an error, not a resize
        raise SystemExit(f"{path.relative_to(HERE)} is {im.width}x{im.height}, want {size}x{size}")
    return im


def png(im: Image.Image) -> bytes:
    """im as a PNG with no ancillary chunk."""
    out = io.BytesIO()
    Image.frombytes("RGBA", im.size, im.tobytes()).save(out, "PNG")
    return out.getvalue()


def ico() -> bytes:
    frames = [rgba(full(s), s) for s in ICO_FRAMES]
    out = io.BytesIO()
    frames[-1].save(out, "ICO", sizes=[f.size for f in frames], append_images=frames[:-1])
    return out.getvalue()


def linux_icon() -> Image.Image:
    return rgba(full(1024), 1024).resize((LINUX_SIZE, LINUX_SIZE), Image.Resampling.LANCZOS)


def ancillary(data: bytes) -> list:
    chunks, i = [], 8
    while i < len(data):
        chunks.append(data[i + 4:i + 8].decode("latin-1"))
        i += 12 + int.from_bytes(data[i:i + 4], "big")
    return [c for c in chunks if c[0].islower()]


def pixels_problems(path: str, want: Image.Image, source: str) -> list:
    """path holds want's pixels, with no ancillary chunk."""
    if not (ROOT / path).exists():
        return [f"{path}: missing"]
    data = (ROOT / path).read_bytes()
    bad = [f"{path}: ancillary chunk {c}" for c in ancillary(data)]
    if Image.open(io.BytesIO(data)).convert("RGBA").tobytes() != want.tobytes():
        bad.append(f"{path}: not the pixels of {source}")
    return bad


def ico_problems(data: bytes) -> list:
    """What differs between the .ico data holds and the frames it should hold, each read back."""
    im = Image.open(io.BytesIO(data))
    sizes = sorted(w for w, _ in im.ico.sizes())
    if sizes != list(ICO_FRAMES):
        return [f"{ICO}: sizes {sizes}, want {list(ICO_FRAMES)}"]
    return [f"{ICO}: the {s} px frame is not docs/branding/tim/fullbleed/{full(s).name}'s pixels" for s in ICO_FRAMES
            if im.ico.getimage((s, s)).convert("RGBA").tobytes() != rgba(full(s), s).tobytes()]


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


# ---- the phone (#5407, PR 3) ------------------------------------------------------------------------------------------
NAVY, GREEN = (0x14, 0x22, 0x3C), (0x5F, 0xCB, 0x9F)
IOS_SET = "mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset"
ANDROID_RES = "mobile/android/app/src/main/res"
LEGACY = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}   # ic_launcher.png, 48 dp
PHONE_LOGO = "mobile/assets/app_icon.png"
CUTS = (16, 24, 32, 48, 64, 128, 256)


def mark(size: int) -> tuple:
    """Logo B at size px, as the cuts place it: (first pixel, width), whole pixels, the same for the line and the arm.

    The full-bleed master's mark is 32/1024 wide at 448..480 (centre 464): a line the tile's full height and, from its
    left edge, an arm to the right edge. A cut keeps it one pixel wide below 64 px (Diego's small cuts), round(32n/1024)
    from 64 up, its first pixel at round(464n/1024 - width/2); --check holds this rule to every cut."""
    width = 1 if size < 64 else max(1, round(size * 32 / 1024))
    return round(size * 464 / 1024 - width / 2), width


def draw_mark(im: Image.Image, size: int) -> None:
    """One shape: every pixel of the line and the arm set once, green, each keeping the tile's alpha."""
    first, width = mark(size)
    for x in range(size):
        for y in range(size):
            if first <= x < first + width or (first <= y < first + width and x >= first):
                im.putpixel((x, y), GREEN + ((im.getpixel((x, y))[3],) if im.mode == "RGBA" else ()))


def ios_square(size: int) -> Image.Image:
    """The tile flattened on its navy at size px, with no alpha: iOS rounds the corners itself."""
    im = Image.new("RGB", (size, size), NAVY)
    draw_mark(im, size)
    return im


def legacy_icon(size: int) -> Image.Image:
    """Android 7's launcher icon: the 48 cut, else the master's rounded corners (its 1024 render resampled), its inside
    navy again and the mark drawn by the rule, so it stays on whole pixels."""
    if size in CUTS:
        return rgba(full(size), size)
    im = rgba(full(1024), 1024).resize((size, size), Image.Resampling.LANCZOS)
    for x in range(size):
        for y in range(size):
            if im.getpixel((x, y))[3] == 255:
                im.putpixel((x, y), NAVY + (255,))
    draw_mark(im, size)
    return im


def ios_slots() -> dict:
    """Each AppIcon file and its size in pixels, from the set's Contents.json."""
    slots = json.loads((ROOT / IOS_SET / "Contents.json").read_text())["images"]
    return {slot["filename"]: round(float(slot["size"].split("x")[0]) * int(slot["scale"].rstrip("x"))) for slot in slots}


def rgb_png(im: Image.Image) -> bytes:
    out = io.BytesIO()
    Image.frombytes("RGB", im.size, im.tobytes()).save(out, "PNG")
    return out.getvalue()


# The adaptive icon's layers: a 108 dp canvas whose middle 72 dp the launcher shows through its own mask. The tile maps
# onto that 72 dp window, so the mark sits where the master puts it; its line and its arm run on to the canvas edge,
# for the mask to clip them as the tile does. One path, so no seam.
def _dp(units: float) -> str:
    return f"{18 + units * 72 / 1024:.4f}".rstrip("0").rstrip(".")


FOREGROUND = f"""<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's mark (logo B), the adaptive icon's foreground and its monochrome layer (themed icons): written by
     docs/branding/tim/build_icons.py from the master's geometry. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#5FCB9F"
        android:pathData="M{_dp(448)},0H{_dp(480)}V{_dp(448)}H108V{_dp(480)}H{_dp(480)}V108H{_dp(448)}Z"/>
</vector>
"""
ADAPTIVE = """<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's launcher icon on Android 8 and later: written by docs/branding/tim/build_icons.py. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@drawable/ic_launcher_foreground"/>
    <monochrome android:drawable="@drawable/ic_launcher_foreground"/>
</adaptive-icon>
"""
BACKGROUND = """<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's navy, the adaptive icon's background: written by docs/branding/tim/build_icons.py. -->
<resources>
    <color name="ic_launcher_background">#14223C</color>
</resources>
"""
# The status bar draws a notification's small icon as a white silhouette on 24 dp: the mark alone, at a weight that
# reads at that size (the master's 32/1024 would be under a pixel), its line across the 22 dp live area and its arm from
# it to the live area's right edge, at the master's 464/1024 centre. One path, so no seam.
NOTIFICATION = """<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's mark (logo B) for the status bar: written by docs/branding/tim/build_icons.py. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:pathData="M9.5,1H12.5V9.5H23V12.5H12.5V23H9.5Z"/>
</vector>
"""
TEXTS = {
    f"{ANDROID_RES}/drawable/ic_launcher_foreground.xml": FOREGROUND,
    f"{ANDROID_RES}/mipmap-anydpi-v26/ic_launcher.xml": ADAPTIVE,
    f"{ANDROID_RES}/values/ic_launcher_background.xml": BACKGROUND,
    f"{ANDROID_RES}/drawable/ic_stat_tim.xml": NOTIFICATION,
}


def phone_files() -> dict:
    """Every phone file and its bytes."""
    files = {f"{IOS_SET}/{name}": rgb_png(ios_square(size)) for name, size in ios_slots().items()}
    files.update({f"{ANDROID_RES}/mipmap-{density}/ic_launcher.png": png(legacy_icon(size))
                  for density, size in LEGACY.items()})
    files[PHONE_LOGO] = full(256).read_bytes()
    files.update({path: text.encode() for path, text in TEXTS.items()})
    return files


def rule_problems() -> list:
    """mark() draws each full-bleed cut's mark, pixel for pixel, inside the tile."""
    bad = []
    for size in CUTS:
        cut = rgba(full(size), size)
        drawn = ios_square(size)
        for x in range(size):
            for y in range(size):
                pixel = cut.getpixel((x, y))
                if pixel[3] == 255 and pixel[:3] != drawn.getpixel((x, y)):
                    bad.append(f"mark({size}) differs from {full(size).name} at ({x}, {y})")
                    break
            else:
                continue
            break
    # The 1024 is the master: every pixel the render holds opaque is drawn alike. Its rounded corners, which iOS cuts
    # itself, are navy here; the render's own antialiased edge there is a channel apart and is not compared.
    master, render = ios_square(1024), rgba(full(1024), 1024)
    if any(render.getpixel((x, y))[3] == 255 and render.getpixel((x, y))[:3] != master.getpixel((x, y))
           for x in range(1024) for y in range(1024)):
        bad.append("ios_square(1024) is not the full-bleed master's render where that is opaque")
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
        (ROOT / LINUX).write_bytes(png(linux_icon()))
        (ROOT / DEVICE_ICON).write_bytes(png(rgba(art(256), 256)))
        for path, data in phone_files().items():
            (ROOT / path).parent.mkdir(parents=True, exist_ok=True)
            (ROOT / path).write_bytes(data)
    bad = [f"{dest}: not a copy of docs/branding/tim/{src.name}" for dest, src in COPIES.items()
           if not (ROOT / dest).exists() or (ROOT / dest).read_bytes() != src.read_bytes()]
    if not svg_path.exists() or svg_path.read_text() != svg():
        bad.append(f"{MAC_SET}/app_icon.svg: not the master with its note")
    bad += pixels_problems(DEVICE_ICON, rgba(art(256), 256), f"docs/branding/tim/{art(256).name}")
    bad += pixels_problems(LINUX, linux_icon(), f"docs/branding/tim/fullbleed/{full(1024).name} halved")
    bad += ico_problems((ROOT / ICO).read_bytes()) if (ROOT / ICO).exists() else [f"{ICO}: missing"]
    bad += catalog_problems()
    bad += [f"{path}: stale" for path, data in phone_files().items()
            if not (ROOT / path).exists() or (ROOT / path).read_bytes() != data]
    bad += rule_problems()
    for line in bad:
        print(line, file=sys.stderr)
    if bad and args.check:
        print("stale: run python3 -I docs/branding/tim/build_icons.py", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
