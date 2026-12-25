#!/usr/bin/env python3
"""Draw the App Store's iPhone pictures from the app's own screens (#6219).

    python3 scripts/build_store_pictures.py SHOTS store/app-store/1290x2796 --size 1290x2796
    python3 scripts/build_store_pictures.py SHOTS store/app-store/1179x2556 --size 1179x2556

SHOTS holds the five screens, `1.png` to `5.png`: the phone app at the release's code on an iPhone simulator, signed in
to a made-up account on a local server, its computers' agents on a stand-in model; taken with
`xcrun simctl io <id> screenshot`, at 9:41 with a full battery, dark. OUT gets `1.png` to `5.png` at the size asked for: a white line, a green block, the screen in a
phone. The size is an input because App Store Connect asks for more than one; every length below is a share of the
width, so each size is the same picture. The drawing has no randomness and the files carry no date: drawing again from
the same screens gives the same bytes.

PNG with no alpha channel, as App Store Connect wants. Needs Pillow.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

MOBILE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MOBILE.parent / "docs" / "branding" / "tim"))
from build_icons import draw as draw_icon  # noqa: E402  Tim's icon, as every launcher slot draws it
FONTS = MOBILE.parent / "devices" / "harness-device" / "firmware" / "fonts"
FONT_LINE = FONTS / "Geist-SemiBold.ttf"
FONT_BLOCK = FONTS / "GeistMono-Regular.ttf"
APP_NAME = "Tim"

# What each picture says, in the order the store shows them: the white line, then the green block's words. The first
# picture also carries Tim's icon and name above them.
PICTURES = [
    ("Your agents", "in-your-pocket"),
    ("See who", "needs-you"),
    ("Answer", "from-anywhere"),
    ("The real", "terminal"),
    ("All your computers", "one-app"),
]

BACKGROUND = (8, 9, 8)
WHITE = (250, 250, 250)
GREEN = (68, 230, 52)
INK = (12, 12, 12)
# The phone: a light steel rim, then the black glass round the screen.
RIM_LIGHT = (214, 216, 219)
RIM_DARK = (120, 122, 126)
GLASS = (6, 6, 6)

# Every length is a share of the width, taken from the present set at 1179 wide.
BASE = 1179.0


class Scale:
    def __init__(self, width: int) -> None:
        self.k = width / BASE

    def __call__(self, length: float) -> int:
        return round(length * self.k)


def background(width: int, height: int, s: Scale) -> Image.Image:
    """Near-black with blurred green light at both sides, as the present set: drawn, not random."""
    glow = Image.new("RGB", (width, height), (0, 0, 0))
    d = ImageDraw.Draw(glow)
    # (x0, y0, x1, y1) in the base width's units, and how bright.
    bands = [
        (-260, 900, 260, 1150, 0.55),
        (-300, 1500, 330, 1900, 0.75),
        (-200, 2050, 250, 2250, 0.45),
        (930, 650, 1450, 900, 0.40),
        (940, 1550, 1500, 1800, 0.65),
        (900, 2150, 1500, 2420, 0.55),
    ]
    for x0, y0, x1, y1, bright in bands:
        colour = tuple(round(c * bright) for c in (40, 190, 40))
        d.ellipse((s(x0), s(y0), s(x1), s(y1)), fill=colour)
    glow = glow.filter(ImageFilter.GaussianBlur(s(110)))
    base = Image.new("RGB", (width, height), BACKGROUND)
    return ImageChops.add(base, glow)


def rounded_mask(size: tuple[int, int], radius: int) -> Image.Image:
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), radius=radius, fill=255)
    return mask


def phone(screen: Image.Image, width: int, s: Scale) -> Image.Image:
    """The screen in a phone [width] wide: steel rim, black glass, side buttons."""
    rim, glass = s(9), s(26)
    screen_w = width - 2 * (rim + glass)
    screen_h = round(screen.height * screen_w / screen.width)
    height = screen_h + 2 * (rim + glass)
    outer_r = s(150)
    pad = s(8)  # room for the buttons that stand out of the rim
    out = Image.new("RGBA", (width + 2 * pad, height), (0, 0, 0, 0))
    d = ImageDraw.Draw(out)
    # Buttons: one on the right, three on the left.
    for x0, y0, y1 in ((width + pad - s(2), 0.30, 0.42), (0, 0.20, 0.25), (0, 0.30, 0.38), (0, 0.40, 0.48)):
        d.rounded_rectangle((x0, round(height * y0), x0 + pad + s(2), round(height * y1)), radius=s(3), fill=RIM_DARK)
    body = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    b = ImageDraw.Draw(body)
    b.rounded_rectangle((0, 0, width - 1, height - 1), radius=outer_r, fill=RIM_DARK)
    b.rounded_rectangle((s(2), s(2), width - 1 - s(2), height - 1 - s(2)), radius=outer_r - s(2), fill=RIM_LIGHT)
    b.rounded_rectangle((rim, rim, width - 1 - rim, height - 1 - rim), radius=outer_r - rim, fill=GLASS)
    shot = screen.convert("RGB").resize((screen_w, screen_h), Image.LANCZOS)
    body.paste(shot, (rim + glass, rim + glass), rounded_mask((screen_w, screen_h), outer_r - rim - glass))
    out.alpha_composite(body, (pad, 0))
    return out


def fit_font(path: Path, text: str, size: int, max_width: int) -> ImageFont.FreeTypeFont:
    font = ImageFont.truetype(str(path), size)
    while font.getlength(text) > max_width and size > 10:
        size -= 2
        font = ImageFont.truetype(str(path), size)
    return font


def brand(canvas: Image.Image, s: Scale) -> None:
    """Tim's icon and name, side by side, centred at the top."""
    size = s(110)
    icon = draw_icon(size * 4, square=True).resize((size, size), Image.LANCZOS).convert("RGBA")
    icon.putalpha(rounded_mask((size, size), round(size * 0.22)))
    font = ImageFont.truetype(str(FONT_LINE), s(84))
    gap = s(28)
    left = round((canvas.width - (size + gap + font.getlength(APP_NAME))) / 2)
    top = s(70)
    canvas.alpha_composite(icon, (left, top))
    ImageDraw.Draw(canvas).text((left + size + gap, top + size / 2), APP_NAME, font=font, fill=WHITE, anchor="lm")


def picture(screen: Image.Image, line: str, block: str, width: int, height: int, with_brand: bool) -> Image.Image:
    s = Scale(width)
    canvas = background(width, height, s).convert("RGBA")
    d = ImageDraw.Draw(canvas)
    margin = s(80)
    # With the brand row above, the words move down into the room between it and the phone.
    dy = s(80) if with_brand else 0
    if with_brand:
        brand(canvas, s)
    line_font = fit_font(FONT_LINE, line, s(104), width - 2 * margin)
    d.text((width / 2, s(240) + dy), line, font=line_font, fill=WHITE, anchor="ms")
    block_font = fit_font(FONT_BLOCK, block, s(100), width - 2 * margin - s(56))
    text_w = block_font.getlength(block)
    top, bottom = s(322) + dy, s(442) + dy
    left = round((width - text_w) / 2) - s(28)
    d.rectangle((left, top, round((width + text_w) / 2) + s(28), bottom), fill=GREEN)
    # Geist Mono comes in one weight here: a stroke of its own ink sets it bold, as the block's words are.
    d.text((width / 2, (top + bottom) / 2), block, font=block_font, fill=INK, anchor="mm", stroke_width=s(3), stroke_fill=INK)
    device = phone(screen, s(885), s)
    canvas.alpha_composite(device, ((width - device.width) // 2, s(595) + dy))
    return canvas.convert("RGB")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("shots", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--size", required=True, help="WIDTHxHEIGHT, e.g. 1290x2796")
    args = parser.parse_args()
    width, height = (int(n) for n in args.size.lower().split("x"))
    args.out.mkdir(parents=True, exist_ok=True)
    for number, (line, block) in enumerate(PICTURES, start=1):
        screen = Image.open(args.shots / f"{number}.png")
        picture(screen, line, block, width, height, number == 1).save(args.out / f"{number}.png", optimize=True)
        print(f"{args.out / f'{number}.png'} {width}x{height}")


if __name__ == "__main__":
    main()
