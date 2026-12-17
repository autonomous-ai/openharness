#!/usr/bin/env python3
"""Draw Tim's icon for every place the Desktop app, the phone app and the devices show it, from one master.

    python3 docs/branding/tim/build_icons.py [--check]   # needs Pillow; run from anywhere

The master is tim-framed.svg beside this script, a 1024 square (#5611): a light grey squircle (the frame, its gradient
and a faint white top edge), the navy tile inset 12% with a slight inner shadow, and the green T inside the tile (logo
B: the T turned 90 degrees counter-clockwise, one shape). This script reads its shapes, colours and two inner shadows
from the SVG and draws every output from them with Pillow; --check writes nothing and fails on any difference.

The rule for every size, 16 px to 1024 px: the frame is placed in a box of whole pixels (the canvas, or on the macOS
icon grid 824 in 1024, its edges at round(100n/1024)); a straight edge at u in the master (the tile's sides, the T's
first edges) falls on whole pixel a + round(u F/1024), for the frame box from a and F px wide; the T is
max(1, round(t F/1024)) px thick from its first edge, the same for the bar and the arm, so it stays one sharp shape.
The frame's and the tile's corners and the two inner shadows scale with F and are antialiased (drawn at 4 or 8 times
the size and averaged down, which keeps the whole-pixel edges sharp).

The outputs:
- macOS 15 and earlier: AppIcon.appiconset's PNGs, the framed art on the macOS icon grid; Contents.json is unchanged
  (each 2x slot takes the next size up). app_icon.svg is the master with a note.
- macOS 26 and later: AppIcon.icon, an Icon Composer document. Its background is the frame's gradient in light and dark;
  its one group holds the T over the navy tile (the tile a PNG, its inner shadow drawn in), with no glass, specular,
  translucency or shadow, so the system draws the framed look and adds no plate of its own.
- Windows' .ico (16, 24, 32, 48, 64 and 256) and Linux's 512 PNG: the framed squircle filling a transparent canvas.
- iOS: every AppIcon slot a full-bleed square of the frame with the tile and the T, flattened with no alpha (App Store
  Connect refuses one; iOS rounds it).
- Android: an adaptive icon, the frame's gradient as its background and the tile with the T as its foreground, on the
  72 dp the launcher shows; its monochrome layer (themed icons) and the status bar's ic_stat_tim are the T alone, in
  one path; the legacy mipmap PNGs for Android 7 are the framed art.
- The in-app logos: desktop/assets/app_icon.png is the macOS 256, mobile/assets/app_icon.png the framed 256.
- The devices: .github/assets/apps/harness.png is the macOS 256 with no ancillary PNG chunk (test_app_icons.py).
  After a change here, rebake the Harness Max's app icons: devices/harness-pro/firmware/scripts/gen_app_icons.py --max.
"""
import argparse
import functools
import io
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace

from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
MASTER = HERE / "tim-framed.svg"
MAC_SET = "desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset"
MAC_ICON = "desktop/macos/Runner/AppIcon.icon"
ICO = "desktop/windows/runner/resources/app_icon.ico"
LINUX = "desktop/linux/harness.png"   # the Linux window and launcher icon
IOS_SET = "mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset"
ANDROID_RES = "mobile/android/app/src/main/res"
DEVICE_ICON = ".github/assets/apps/harness.png"
MAC_SIZES = (16, 32, 64, 128, 256, 512, 1024)
ICO_FRAMES = (16, 24, 32, 48, 64, 256)
LEGACY = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}   # ic_launcher.png, 48 dp
GRID = 100   # macOS's icon grid: the shape is 824 of 1024, 100 in from each side
SVG = "{http://www.w3.org/2000/svg}"


# ---- the master --------------------------------------------------------------------------------------------------------
def path_commands(d: str) -> list:
    """An SVG path of absolute M, L, H, V, C and Z commands as (command, numbers) pairs."""
    out = []
    for cmd, args in re.findall(r"([MLHVCZ])([^MLHVCZ]*)", d):
        out.append((cmd, [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?", args)]))
    return out


def outline(d: str, steps: int = 48) -> list:
    """The path's outline as points, each cubic curve sampled in steps."""
    points, x, y = [], 0.0, 0.0
    for cmd, v in path_commands(d):
        if cmd in "ML":
            x, y = v
        elif cmd == "H":
            x = v[0]
        elif cmd == "V":
            y = v[0]
        elif cmd == "C":
            (x1, y1, x2, y2, x3, y3), (x0, y0) = v, (x, y)
            for i in range(1, steps):
                t = i / steps
                points.append(((1 - t) ** 3 * x0 + 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 * x3,
                               (1 - t) ** 3 * y0 + 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3 * y3))
            x, y = x3, y3
        else:
            continue
        points.append((x, y))
    return points


def colour(hex_: str) -> tuple:
    return tuple(int(hex_[i:i + 2], 16) for i in (1, 3, 5))


@functools.lru_cache(maxsize=None)
def master() -> SimpleNamespace:
    """The master's shapes, colours and inner shadows, in its 1024 units."""
    root = ET.parse(MASTER).getroot()
    by_id = {el.get("id"): el for el in root.iter() if el.get("id")}

    def shadow(name: str) -> SimpleNamespace:
        f = by_id[name]
        flood = f.find(f"{SVG}feFlood")
        return SimpleNamespace(dy=float(f.find(f"{SVG}feOffset").get("dy")),
                               blur=float(f.find(f"{SVG}feGaussianBlur").get("stdDeviation")),
                               colour=colour(flood.get("flood-color")), opacity=float(flood.get("flood-opacity")))

    stops = [colour(s.get("stop-color")) for s in by_id["frame-fill"].iter(f"{SVG}stop")]
    tile = by_id["tile"]
    x, y, w, h = (float(tile.get(k)) for k in ("x", "y", "width", "height"))
    # The T: one bar the tile's full height and, from it, one arm to the tile's right edge, as an outline of 8 corners.
    corners = outline(by_id["t"].get("d"))
    xs, ys = sorted({p[0] for p in corners}), sorted({p[1] for p in corners})
    if len(corners) != 8 or len(xs) != 3 or len(ys) != 4 or ys[2] - ys[1] != xs[1] - xs[0]:
        raise SystemExit(f"{MASTER.name}: the T is not one bar and one arm of one thickness")
    return SimpleNamespace(
        frame=outline(by_id["frame"].get("d")), top=stops[0], bottom=stops[-1], edge=shadow("frame-edge"),
        tile=(x, y, x + w, y + h), radius=float(tile.get("rx")), navy=colour(tile.get("fill")), shadow=shadow("tile-shadow"),
        bar=xs[0], thick=xs[1] - xs[0], arm=ys[1], right=xs[2], t_top=ys[0], t_bottom=ys[3],
        green=colour(by_id["t"].get("fill")))


# ---- drawing -----------------------------------------------------------------------------------------------------------
def inner_shadow(mask: Image.Image, fx, k: float) -> Image.Image:
    """The SVG filter's inner shadow over mask: the shape moved down dy and blurred, cut from the shape (outside the
    canvas is outside the shape), in its colour at its opacity."""
    dy, sigma = round(fx.dy * k), fx.blur * k
    pad = math.ceil(3 * sigma) + abs(dy) + 1
    moved = Image.new("L", (mask.width + 2 * pad, mask.height + 2 * pad), 0)
    moved.paste(mask, (pad, pad + dy))
    moved = moved.filter(ImageFilter.GaussianBlur(sigma)).crop((pad, pad, pad + mask.width, pad + mask.height))
    band = ImageChops.multiply(mask, ImageChops.invert(moved)).point(lambda v: round(v * fx.opacity))
    layer = Image.new("RGBA", mask.size, fx.colour + (0,))
    layer.putalpha(band)
    return layer


def fill(mask: Image.Image, rgb: tuple) -> Image.Image:
    layer = Image.new("RGBA", mask.size, rgb + (0,))
    layer.putalpha(mask)
    return layer


@functools.lru_cache(maxsize=None)
def draw(size: int, margin: int = 0, square: bool = False, frame: bool = True, t: bool = True) -> Image.Image:
    """The art at size px, RGBA, by the module's rule: the frame in a box margin master units in from each side (a
    squircle, or with square the whole box for iOS to round), then the tile and the T. frame=False draws the tile
    alone, and with t=False too, the tile with no T (Icon Composer's tile layer)."""
    m = master()
    s = 4 if size >= 256 else 8   # drawn s times larger, then averaged down
    a = round(margin * size / 1024)
    f = size - 2 * a                                     # the frame box, whole pixels
    k = f * s / 1024                                     # master units to drawn pixels

    def edge(u: float) -> int:                           # a straight edge, on a whole pixel
        return (a + round(u * f / 1024)) * s

    big = size * s
    box = Image.new("L", (big, big), 0)
    ImageDraw.Draw(box).rectangle((a * s, a * s, (a + f) * s - 1, (a + f) * s - 1), fill=255)
    canvas = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    if frame:
        shape = box
        if not square:
            shape = Image.new("L", (big, big), 0)
            ImageDraw.Draw(shape).polygon([(a * s + x * k, a * s + y * k) for x, y in m.frame], fill=255)
            shape = ImageChops.multiply(shape, box)
        rows = f * s
        ramp = Image.new("RGB", (1, rows))
        ramp.putdata([tuple(round(top + (bottom - top) * (i + 0.5) / rows) for top, bottom in zip(m.top, m.bottom))
                      for i in range(rows)])
        gradient = Image.new("RGB", (big, big), m.top)
        gradient.paste(ramp.resize((big, rows), Image.Resampling.NEAREST), (0, a * s))
        layer = gradient.convert("RGBA")
        layer.putalpha(shape)
        canvas.alpha_composite(layer)
        canvas.alpha_composite(inner_shadow(shape, m.edge, k))
    x0, y0, x1, y1 = (edge(u) for u in m.tile)
    tile = Image.new("L", (big, big), 0)
    ImageDraw.Draw(tile).rounded_rectangle((x0, y0, x1 - 1, y1 - 1), radius=round(m.radius * k), fill=255)
    canvas.alpha_composite(fill(tile, m.navy))
    canvas.alpha_composite(inner_shadow(tile, m.shadow, k))
    if t:
        thick = max(1, round(m.thick * f / 1024)) * s
        bar, arm = edge(m.bar), edge(m.arm)
        mark = Image.new("L", (big, big), 0)
        pen = ImageDraw.Draw(mark)
        pen.rectangle((bar, edge(m.t_top), bar + thick - 1, edge(m.t_bottom) - 1), fill=255)
        pen.rectangle((bar, arm, edge(m.right) - 1, arm + thick - 1), fill=255)
        canvas.alpha_composite(fill(mark, m.green))
    out = canvas.convert("RGBa").reduce(s).convert("RGBA")
    return out.convert("RGB") if square else out


# ---- the outputs -------------------------------------------------------------------------------------------------------
SVG_NOTE = ("  <!-- Tim's app icon: the master, docs/branding/tim/tim-framed.svg. The PNGs beside it put it on the macOS"
            " icon grid (824 px in 1024).\n       Written by docs/branding/tim/build_icons.py; see"
            " docs/branding/tim/README.md. -->\n")


def mac_svg() -> str:
    first, rest = MASTER.read_text().split("\n", 1)
    return first + "\n" + SVG_NOTE + rest


def png(im: Image.Image) -> bytes:
    """im as a PNG in its own mode with no ancillary chunk."""
    out = io.BytesIO()
    Image.frombytes(im.mode, im.size, im.tobytes()).save(out, "PNG")
    return out.getvalue()


def ico() -> bytes:
    frames = [draw(s) for s in ICO_FRAMES]
    out = io.BytesIO()
    frames[-1].save(out, "ICO", sizes=[f.size for f in frames], append_images=frames[:-1])
    return out.getvalue()


def ios_slots() -> dict:
    """Each AppIcon file and its size in pixels, from the set's Contents.json."""
    slots = json.loads((ROOT / IOS_SET / "Contents.json").read_text())["images"]
    return {slot["filename"]: round(float(slot["size"].split("x")[0]) * int(slot["scale"].rstrip("x"))) for slot in slots}


def num(v: float) -> str:
    return f"{v:.4f}".rstrip("0").rstrip(".")


def srgb(rgb: tuple) -> str:
    return "srgb:" + ",".join(f"{c / 255:.5f}" for c in rgb) + ",1.00000"


def hexa(rgb: tuple) -> str:
    return "#FF" + "".join(f"{c:02X}" for c in rgb)


def t_path(to) -> str:
    """The T's outline in a canvas's units, to() mapping master units."""
    m = master()
    b0, b1, a0, a1 = (num(to(u)) for u in (m.bar, m.bar + m.thick, m.arm, m.arm + m.thick))
    return f"M{b0},{num(to(m.t_top))}H{b1}V{a0}H{num(to(m.right))}V{a1}H{b1}V{num(to(m.t_bottom))}H{b0}Z"


def icon_composer() -> dict:
    """AppIcon.icon's files: the frame's gradient as the background, in light and dark, and one group, the T over the
    tile, flat: no glass, specular, translucency or shadow, so macOS 26 draws the framed look and adds no plate."""
    m = master()
    gradient = {"linear-gradient": [srgb(m.top), srgb(m.bottom)],
                "orientation": {"start": {"x": 0.5, "y": 0}, "stop": {"x": 0.5, "y": 1}}}
    # Icon Composer reads "fill-specializations" in place of "fill": with "fill" beside it, dark draws its own grey.
    doc = {
        "fill-specializations": [{"value": gradient}, {"appearance": "dark", "value": gradient}],
        "groups": [{
            "layers": [{"glass": False, "image-name": "t.svg", "name": "T"},
                       {"glass": False, "image-name": "tile.png", "name": "Tile"}],
            "shadow": {"kind": "none", "opacity": 0},
            "specular": False,
            "translucency": {"enabled": False, "value": 0},
        }],
        "supported-platforms": {"squares": ["macOS"]},
    }
    t_svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">'
             f'<path fill="#{"".join(f"{c:02X}" for c in m.green)}" d="{t_path(lambda u: u)}"/></svg>\n')
    return {f"{MAC_ICON}/icon.json": (json.dumps(doc, indent=2) + "\n").encode(),
            f"{MAC_ICON}/Assets/t.svg": t_svg.encode(),
            f"{MAC_ICON}/Assets/tile.png": draw(1024, frame=False, t=False)}


def android() -> dict:
    """The adaptive icon's layers: a 108 dp canvas whose middle 72 dp the launcher shows through its own mask. The frame
    fills those 72 dp, so the background is its gradient there; the foreground is the tile and the T where the frame
    puts them. Vectors have no blur, so the tile's inner shadow is not drawn here."""
    m = master()

    def dp(u: float) -> float:
        return 18 + u * 72 / 1024

    x0, y0, x1, y1 = (dp(u) for u in m.tile)
    r = m.radius * 72 / 1024
    arc = f"A{num(r)},{num(r)} 0 0 1 "
    tile = (f"M{num(x0 + r)},{num(y0)}H{num(x1 - r)}{arc}{num(x1)},{num(y0 + r)}V{num(y1 - r)}{arc}{num(x1 - r)},"
            f"{num(y1)}H{num(x0 + r)}{arc}{num(x0)},{num(y1 - r)}V{num(y0 + r)}{arc}{num(x0 + r)},{num(y0)}Z")
    foreground = f"""<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's launcher icon's foreground: the navy tile and the T where the frame puts them, written by
     docs/branding/tim/build_icons.py from the master, docs/branding/tim/tim-framed.svg. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="{hexa(m.navy)}"
        android:pathData="{tile}"/>
    <path android:fillColor="{hexa(m.green)}"
        android:pathData="{t_path(dp)}"/>
</vector>
"""
    background = f"""<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's launcher icon's background: the frame's gradient over the 72 dp the launcher shows, written by
     docs/branding/tim/build_icons.py from the master, docs/branding/tim/tim-framed.svg. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:pathData="M0,0H108V108H0Z">
        <aapt:attr name="android:fillColor">
            <gradient android:type="linear" android:startX="54" android:startY="18" android:endX="54" android:endY="90"
                android:startColor="{hexa(m.top)}" android:endColor="{hexa(m.bottom)}"/>
        </aapt:attr>
    </path>
</vector>
"""
    return {f"{ANDROID_RES}/drawable/ic_launcher_foreground.xml": foreground.encode(),
            f"{ANDROID_RES}/drawable/ic_launcher_background.xml": background.encode(),
            f"{ANDROID_RES}/drawable/ic_launcher_monochrome.xml": MONOCHROME.encode(),
            f"{ANDROID_RES}/mipmap-anydpi-v26/ic_launcher.xml": ADAPTIVE.encode(),
            f"{ANDROID_RES}/drawable/ic_stat_tim.xml": NOTIFICATION.encode()}


# The themed icon's monochrome layer: the T alone (logo B), one path, the tile mapped onto the 72 dp the launcher shows,
# its line and its arm running on to the canvas edge for the launcher's mask to clip.
MONOCHROME = """<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's mark (logo B), the adaptive icon's monochrome layer (themed icons): written by
     docs/branding/tim/build_icons.py. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#5FCB9F"
        android:pathData="M49.5,0H51.75V49.5H108V51.75H51.75V108H49.5Z"/>
</vector>
"""
ADAPTIVE = """<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's launcher icon on Android 8 and later: written by docs/branding/tim/build_icons.py. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background"/>
    <foreground android:drawable="@drawable/ic_launcher_foreground"/>
    <monochrome android:drawable="@drawable/ic_launcher_monochrome"/>
</adaptive-icon>
"""
# The status bar draws a notification's small icon as a white silhouette on 24 dp: the mark alone, at a weight that
# reads at that size, its line across the 22 dp live area and its arm from it to the live area's right edge. One path,
# so no seam.
NOTIFICATION = """<?xml version="1.0" encoding="utf-8"?>
<!-- Tim's mark (logo B) for the status bar: written by docs/branding/tim/build_icons.py. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:pathData="M9.5,1H12.5V9.5H23V12.5H12.5V23H9.5Z"/>
</vector>
"""


def outputs() -> dict:
    """Every output but the .ico: its path and its image (a PNG of its pixels) or its bytes."""
    files = {f"{MAC_SET}/app_icon_{s}.png": draw(s, GRID) for s in MAC_SIZES}
    files[f"{MAC_SET}/app_icon.svg"] = mac_svg().encode()
    files["desktop/assets/app_icon.png"] = draw(256, GRID)   # in the app: sign-in, About, the setup tour
    files[DEVICE_ICON] = draw(256, GRID)
    files[LINUX] = draw(512)
    files.update(icon_composer())
    files.update({f"{IOS_SET}/{name}": draw(size, square=True) for name, size in ios_slots().items()})
    files.update({f"{ANDROID_RES}/mipmap-{density}/ic_launcher.png": draw(size) for density, size in LEGACY.items()})
    files["mobile/assets/app_icon.png"] = draw(256)   # in the phone app: sign-in and setup
    files.update(android())
    return files


# ---- the check ---------------------------------------------------------------------------------------------------------
def ancillary(data: bytes) -> list:
    chunks, i = [], 8
    while i < len(data):
        chunks.append(data[i + 4:i + 8].decode("latin-1"))
        i += 12 + int.from_bytes(data[i:i + 4], "big")
    return [c for c in chunks if c[0].islower()]


def image_problems(path: str, want: Image.Image) -> list:
    """path is a PNG of want's mode and pixels, with no ancillary chunk."""
    data = (ROOT / path).read_bytes()
    bad = [f"{path}: ancillary chunk {c}" for c in ancillary(data)]
    got = Image.open(io.BytesIO(data))
    if got.mode != want.mode or got.size != want.size or got.tobytes() != want.tobytes():
        bad.append(f"{path}: not the master's {want.width} px {want.mode} render")
    return bad


def ico_problems() -> list:
    """The .ico holds one frame per ICO_FRAMES size, each read back as the master's render."""
    if not (ROOT / ICO).exists():
        return [f"{ICO}: missing"]
    im = Image.open(ROOT / ICO)
    sizes = sorted(w for w, _ in im.ico.sizes())
    if sizes != list(ICO_FRAMES):
        return [f"{ICO}: sizes {sizes}, want {list(ICO_FRAMES)}"]
    return [f"{ICO}: the {s} px frame is not the master's render" for s in ICO_FRAMES
            if im.ico.getimage((s, s)).convert("RGBA").tobytes() != draw(s).tobytes()]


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
    parser = argparse.ArgumentParser(description="Draw Tim's icon for the Desktop app, the phone app and the devices.")
    parser.add_argument("--check", action="store_true", help="write nothing; fail when an output differs")
    args = parser.parse_args(argv)
    files = outputs()
    if not args.check:
        for path, data in files.items():
            (ROOT / path).parent.mkdir(parents=True, exist_ok=True)
            (ROOT / path).write_bytes(png(data) if isinstance(data, Image.Image) else data)
        (ROOT / ICO).write_bytes(ico())
    bad = []
    for path, data in files.items():
        if not (ROOT / path).exists():
            bad.append(f"{path}: missing")
        elif isinstance(data, Image.Image):
            bad += image_problems(path, data)
        elif (ROOT / path).read_bytes() != data:
            bad.append(f"{path}: stale")
    bad += ico_problems() + catalog_problems()
    for line in bad:
        print(line, file=sys.stderr)
    if bad and args.check:
        print("stale: run python3 docs/branding/tim/build_icons.py", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
