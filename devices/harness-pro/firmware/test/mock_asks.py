#!/usr/bin/env python3
"""Mockup #5643, round 2 (scratch branch, never merged): the leader's two asks on the Pro's agent screens, icon-first.

    python3 test/mock_asks.py <out dir>

Renders the mock: scenes of pod_render (built with -DPH_MOCKUP and test/mock_art.py's art by pod_render.py) and writes, into
<out dir>: before-<screen>.png (today), <idea>-<screen>.png (rest), <idea>-<screen>-open.png and <idea>-<screen>-press.png
(screens room, working, recap; ideas tray, orbs, fan), strip-orbs-<n>.png (the tap moment of the pick: rest, 90 ms, 200 ms,
sent), the stress renders under stress/ (the Needs you band, a long name with a two-row activity and a recap past 8 rows),
and the sheets: sheet-<idea>.png (its frames side by side, scaled down, its name above them), sheet-strip.png,
sheet-before.png and sheet-reference.png (Home's cover cards and the Needs you card, from golden scenes). No caption is drawn
inside a frame; each frame's caption sits under it (PIL, as gen_fonts.py).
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
IDEAS = {"tray": "1  A quiet tray", "orbs": "2  Orbs in the room", "fan": "3  A press on the pet"}
NOTES = {"tray": "Press and hold in the room: a smoked tray rises over the dimmed room. Rest: today's screen.",
         "orbs": "Two orbs rest in the room's lower corners, breathing. One tap asks.",
         "fan": "Hold the pet: the asks fan out as its thought. Slide onto one, let go. Rest: today's screen."}
CAPTIONS = {"room": "Room (idle)", "working": "Working", "recap": "Recap"}
STRIP = (("tap0", "Rest"), ("tap90", "90 ms: pressed"), ("tap200", "200 ms: the ripple out"), ("sent", "Sent: Talk's SEND scene"))
REFERENCE = (("tabs", "Home: a tab's cover card"), ("tabs:working", "Home: the Working card"), ("need:short", "The Needs you card"),
             ("need:menu", "Needs you: a menu"))
INK, MUTED, GROUND = (0xEF, 0xE7, 0xDE), (0x8F, 0x87, 0x90), (0x15, 0x14, 0x13)   # PH_INK, PH_MUTED, PH_HOME_BG
PANEL, GAP, CORNER, HEAD, CAP = 340, 28, 19, 96, 44   # the glass at 340 px; its corners about 40 px at full size


def scenes() -> dict:
    """pod_render screen -> the file it lands in, relative to the out dir."""
    out = {}
    for s in SCREENS:
        out[f"mock:before:{s}"] = f"before-{s}.png"
        for i in IDEAS:
            out[f"mock:{i}:{s}"] = f"{i}-{s}.png"
            out[f"mock:{i}:{s}:press"] = f"{i}-{s}-press.png"
            main = f"mock:{i}:{s}" + ("" if i == "orbs" else ":open")
            if i != "orbs":
                out[main] = f"{i}-{s}-open.png"
            for v in ("need", "long", "need:long"):
                out[f"{main}:{v}"] = f"stress/{i}-{s}-{v.replace(':', '-')}.png"
    for n, (state, _) in enumerate(STRIP, 1):
        out[f"mock:orbs:room:{state}"] = f"strip-orbs-{n}.png"
    for screen, _ in REFERENCE:
        out[screen] = f"ref-{screen.replace(':', '-')}.png"
    return out


def panel(path: Path) -> Image.Image:
    im = Image.open(path).convert("RGB").resize((PANEL, PANEL), Image.Resampling.LANCZOS)
    mask = Image.new("L", (PANEL, PANEL), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, PANEL - 1, PANEL - 1), CORNER, fill=255)
    tile = Image.new("RGB", (PANEL, PANEL), GROUND)
    tile.paste(im, (0, 0), mask)
    return tile


def sheet(dest: Path, title: str, note: str, rows: list) -> None:
    """rows: [(row label or "", [(caption, png path)])]."""
    font = str(fw / "fonts" / "Inter-SemiBold.ttf")
    semi, small = ImageFont.truetype(font, 30), ImageFont.truetype(font, 22)
    cols = max(len(r[1]) for r in rows)
    w = GAP + cols * (PANEL + GAP)
    h = HEAD + len(rows) * (PANEL + CAP + GAP) + GAP // 2
    im = Image.new("RGB", (w, h), GROUND)
    d = ImageDraw.Draw(im)
    d.text((GAP, 18), title, font=semi, fill=INK)
    d.text((GAP, 58), note, font=small, fill=MUTED)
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
    row = lambda fmt: [(CAPTIONS[s], dest / fmt.format(s)) for s in SCREENS]
    sheet(dest / "sheet-before.png", "Today", "The leader's room, working room and Recap as they are.", [("", row("before-{}.png"))])
    for i, title in IDEAS.items():
        first = ("rest", row(f"{i}-{{}}.png")) if i == "orbs" else ("open", row(f"{i}-{{}}-open.png"))
        sheet(dest / f"sheet-{i}.png", title, NOTES[i], [first, ("pressed", row(f"{i}-{{}}-press.png"))])
    sheet(dest / "sheet-strip.png", "2  Orbs in the room: the tap", "Rest, the press at 90 ms, the ripple at 200 ms, then the sent state.",
          [("", [(c, dest / f"strip-orbs-{n}.png") for n, (_, c) in enumerate(STRIP, 1)])])
    sheet(dest / "sheet-reference.png", "The quality bar", "Home's cover cards and the Needs you card, as they ship.",
          [("", [(c, dest / f"ref-{s.replace(':', '-')}.png") for s, c in REFERENCE])])
    print(dest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
