#!/usr/bin/env python3
"""Every Eye screen on one PNG, for review against the mockup and for the pull request.

    python3 test/contact_sheet.py OUT.png [--font PATH]

Builds eye_render with test/eye_render.sh (the faces from --font, else gen_fonts.py's default), renders each
`eye_render --list` screen, masks it to the 412 px round glass, labels it and tiles 6 across. The sheet is never
committed: the goldens are the record, the sheet is how a person reads them.
"""
import argparse
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
LABEL_FONT = HERE.parents[2] / 'harness-pro' / 'firmware' / 'fonts' / 'Inter-Regular.ttf'
GLASS, COLS, GAP, LABEL_H = 412, 6, 24, 36
BACKDROP, LABEL_INK, BEZEL = (40, 40, 44), (230, 230, 235), (90, 90, 96)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('out', type=Path)
    ap.add_argument('--font', type=Path)
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        build = Path(tmp)
        subprocess.run(['bash', str(HERE / 'eye_render.sh'), str(build),
                        *(['--font', str(args.font.resolve())] if args.font else [])], check=True)
        exe = str(build / 'eye_render')
        screens = subprocess.run([exe, '--list'], check=True, capture_output=True, text=True).stdout.split()
        rows = -(-len(screens) // COLS)
        sheet = Image.new('RGB', (GAP + COLS * (GLASS + GAP), GAP + rows * (GLASS + LABEL_H + GAP)), BACKDROP)
        draw = ImageDraw.Draw(sheet)
        label = ImageFont.truetype(str(LABEL_FONT), 22)
        # The glass is round: what falls outside the circle is never seen, so the sheet hides it too.
        mask = Image.new('L', (GLASS, GLASS), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, GLASS - 1, GLASS - 1), fill=255)
        for i, screen in enumerate(screens):
            ppm = build / 'r.ppm'
            subprocess.run([exe, screen, str(ppm)], check=True)
            x = GAP + (i % COLS) * (GLASS + GAP)
            y = GAP + (i // COLS) * (GLASS + LABEL_H + GAP)
            with Image.open(ppm) as shot:
                sheet.paste(shot.convert('RGB'), (x, y), mask)
            draw.ellipse((x - 1, y - 1, x + GLASS, y + GLASS), outline=BEZEL, width=1)
            draw.text((x + GLASS // 2, y + GLASS + LABEL_H // 2 + 4), screen, font=label, fill=LABEL_INK, anchor='mm')
    args.out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(args.out)
    print(f'contact_sheet: {len(screens)} screens to {args.out}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
