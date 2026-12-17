#!/usr/bin/env python3
"""Mockup #5643 (scratch branch, never merged): the leader's two asks on the Pro's agent screens.

    python3 test/mock_asks.py <out dir>

Renders the mock: scenes of pod_render (built with -DPH_MOCKUP by pod_render.py) and writes, into <out dir>,
before-<screen>.png and <option>-<screen>[-open].png (screens room, working, recap; options a, b, c), the stress
renders (the Needs you band, a long name with a two-row activity and a recap past 8 rows, and both) under stress/, and
one contact sheet per option and today's, sheet-<option>.png: the screens side by side, scaled down, with the glass's
corners, labelled (PIL, as gen_fonts.py).
"""
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

here = Path(__file__).resolve().parent
fw = here.parent
rendered = here / "out" / "pod"
SCREENS = ("room", "working", "recap")
TITLES = {"before": "Today", "a": "A  Foot pills", "b": "B  Chips under the content", "c": "C  One Ask pill"}
CAPTIONS = {"room": "Room (idle)", "working": "Working", "recap": "Recap"}
INK, MUTED, GROUND = (0xEF, 0xE7, 0xDE), (0x8F, 0x87, 0x90), (0x15, 0x14, 0x13)   # PH_INK, PH_MUTED, PH_HOME_BG
PANEL, GAP, CORNER, HEAD, CAP = 340, 28, 19, 64, 44   # the glass at 340 px; its corners about 40 px at full size


def scenes() -> dict:
    """mock: scene -> the file it lands in, relative to the out dir."""
    out = {}
    for s in SCREENS:
        out[f"mock:before:{s}"] = f"before-{s}.png"
        for o in "abc":
            out[f"mock:{o}:{s}"] = f"{o}-{s}.png"
        out[f"mock:c:{s}:open"] = f"c-{s}-open.png"
        out[f"mock:c:{s}:open:need"] = f"stress/c-{s}-open-need.png"
        for o in ("before", "a", "b", "c"):
            out[f"mock:{o}:{s}:need"] = f"stress/{o}-{s}-need.png"
            out[f"mock:{o}:{s}:long"] = f"stress/{o}-{s}-long.png"
            out[f"mock:{o}:{s}:need:long"] = f"stress/{o}-{s}-need-long.png"
    return out


def panel(path: Path) -> Image.Image:
    im = Image.open(path).convert("RGB").resize((PANEL, PANEL), Image.Resampling.LANCZOS)
    mask = Image.new("L", (PANEL, PANEL), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, PANEL - 1, PANEL - 1), CORNER, fill=255)
    tile = Image.new("RGB", (PANEL, PANEL), GROUND)
    tile.paste(im, (0, 0), mask)
    return tile


def sheet(dest: Path, title: str, rows: list) -> None:
    """rows: [(row label or "", [(caption, png path)])]."""
    semi = ImageFont.truetype(str(fw / "fonts" / "Inter-SemiBold.ttf"), 30)
    small = ImageFont.truetype(str(fw / "fonts" / "Inter-SemiBold.ttf"), 22)
    cols = max(len(r[1]) for r in rows)
    w = GAP + cols * (PANEL + GAP)
    h = HEAD + len(rows) * (PANEL + CAP + GAP) + GAP // 2
    im = Image.new("RGB", (w, h), GROUND)
    d = ImageDraw.Draw(im)
    d.text((GAP, 18), title, font=semi, fill=INK)
    y = HEAD
    for label, cells in rows:
        for k, (caption, path) in enumerate(cells):
            x = GAP + k * (PANEL + GAP)
            im.paste(panel(path), (x, y))
            text = f"{caption} · {label}" if label else caption
            d.text((x + PANEL // 2, y + PANEL + 12), text, font=small, fill=MUTED, anchor="ma")
        y += PANEL + CAP + GAP
    im.save(dest)


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    dest = Path(sys.argv[1])
    (dest / "stress").mkdir(parents=True, exist_ok=True)
    todo = scenes()
    subprocess.run([sys.executable, str(here / "pod_render.py"), *todo], check=True, stdout=subprocess.DEVNULL)
    for scene, name in todo.items():
        shutil.copyfile(rendered / (scene.replace(":", "-") + ".png"), dest / name)
    for o in ("before", "a", "b", "c"):
        rows = [("closed" if o == "c" else "", [(CAPTIONS[s], dest / f"{o}-{s}.png") for s in SCREENS])]
        if o == "c":
            rows.append(("open", [(CAPTIONS[s], dest / f"c-{s}-open.png") for s in SCREENS]))
        sheet(dest / f"sheet-{o}.png", TITLES[o], rows)
    print(dest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
