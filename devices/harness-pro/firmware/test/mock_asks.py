#!/usr/bin/env python3
"""Mockup #5643, round 3 (scratch branch, never merged): the leader's two asks on the Pro's agent screens, two round buttons.

    python3 test/mock_asks.py <out dir>

Renders the mock: scenes of pod_render (built with -DPH_MOCKUP and test/mock_art.py's glyphs by pod_render.py) and writes, into
<out dir>: before-<screen>.png (today), <screen>-<place>.png (rest) and <screen>-<place>-pressed.png (Status under the finger) for
each screen's placement options, the fit renders under stress/ (<screen>-<place>-<need|long|need-long>.png: the Needs you band, a
long name with a two-row activity and a recap past 8 rows), and the sheets: sheet-before.png, sheet-<screen>.png (its options, a
row each: rest, pressed, with the band, long) and sheet-overview.png (today, then the recommended placement on the three screens,
rest and pressed). The frames are scaled down with a title above each; nothing is drawn inside a frame (PIL, as gen_fonts.py).
"""
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

here = Path(__file__).resolve().parent
fw = here.parent
rendered = here / "out" / "pod"
SCREENS = {"room": "Room (idle)", "working": "Working", "recap": "Recap"}
PLACES = {"room": (("corners", "A  Lower corners"), ("under", "B  A pair under the pet")),
          "working": (("corners", "A  Lower corners, either side of the status line"), ("edge", "B  The right edge, stacked")),
          "recap": (("corners", "A  Lower corners, the recap raised 70 px"), ("name", "B  Beside the name, the name cut sooner"))}
BEST = {"room": "corners", "working": "corners", "recap": "name"}
STRESS = (("need", "Needs you band"), ("long", "Long name and text"))
INK, MUTED, GROUND = (0xEF, 0xE7, 0xDE), (0x8F, 0x87, 0x90), (0x15, 0x14, 0x13)   # PH_INK, PH_MUTED, PH_HOME_BG
PANEL, GAP, CORNER, HEAD, CAP, ROWHEAD = 340, 28, 19, 96, 34, 40   # the glass at 340 px; its corners about 40 px at full size


def scenes() -> dict:
    """pod_render screen -> the file it lands in, relative to the out dir."""
    out = {}
    for s in SCREENS:
        out[f"mock:before:{s}"] = f"before-{s}.png"
        for p, _ in PLACES[s]:
            out[f"mock:asks:{s}:{p}"] = f"{s}-{p}.png"
            out[f"mock:asks:{s}:{p}:press"] = f"{s}-{p}-pressed.png"
            for v in ("need", "long", "need:long"):
                out[f"mock:asks:{s}:{p}:{v}"] = f"stress/{s}-{p}-{v.replace(':', '-')}.png"
    return out


def panel(path: Path) -> Image.Image:
    im = Image.open(path).convert("RGB").resize((PANEL, PANEL), Image.Resampling.LANCZOS)
    mask = Image.new("L", (PANEL, PANEL), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, PANEL - 1, PANEL - 1), CORNER, fill=255)
    tile = Image.new("RGB", (PANEL, PANEL), GROUND)
    tile.paste(im, (0, 0), mask)
    return tile


def sheet(dest: Path, title: str, note: str, rows: list) -> None:
    """rows: [(row title or "", [(frame title, png path)])]: a row's title on a line of its own above it, each frame's above the frame."""
    font = str(fw / "fonts" / "Inter-SemiBold.ttf")
    semi, mid, small = ImageFont.truetype(font, 30), ImageFont.truetype(font, 24), ImageFont.truetype(font, 20)
    cols = max(len(r[1]) for r in rows)
    w = GAP + cols * (PANEL + GAP)
    h = HEAD + sum((ROWHEAD if label else 0) + CAP + PANEL + GAP for label, _ in rows)
    im = Image.new("RGB", (w, h), GROUND)
    d = ImageDraw.Draw(im)
    d.text((GAP, 18), title, font=semi, fill=INK)
    d.text((GAP, 58), note, font=small, fill=MUTED)
    y = HEAD
    for label, cells in rows:
        if label:
            d.text((GAP, y + 6), label, font=mid, fill=INK)
            y += ROWHEAD
        for k, (caption, path) in enumerate(cells):
            x = GAP + k * (PANEL + GAP)
            d.text((x + 4, y + 4), caption, font=small, fill=MUTED)
            im.paste(panel(path), (x, y + CAP))
        y += CAP + PANEL + GAP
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
    today = [(c, dest / f"before-{s}.png") for s, c in SCREENS.items()]
    sheet(dest / "sheet-before.png", "Today", "The leader's room, working room and Recap as they are.", [("", today)])
    for s, screen in SCREENS.items():
        rows = [(name, [("Rest", dest / f"{s}-{p}.png"), ("Pressed", dest / f"{s}-{p}-pressed.png")]
                 + [(c, dest / "stress" / f"{s}-{p}-{v}.png") for v, c in STRESS]) for p, name in PLACES[s]]
        sheet(dest / f"sheet-{s}.png", f"{screen}: where the two buttons go",
              "Each option at rest, pressed (Status under the finger), with the Needs you band, and with a long name and text.", rows)
    best = lambda suffix: [(f"{c} · {dict(PLACES[s])[BEST[s]][3:].split(',')[0]}", dest / f"{s}-{BEST[s]}{suffix}.png")
                           for s, c in SCREENS.items()]
    sheet(dest / "sheet-overview.png", "Status and Needs me: the recommended places",
          "The thought bubble's paint, no halo, nothing behind. Pressed: the edge in the ink, the glyph white.",
          [("Today", today), ("At rest", best("")), ("Pressed (Status)", best("-pressed"))])
    print(dest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
