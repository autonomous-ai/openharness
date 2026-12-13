#!/usr/bin/env python3
"""main/pod/pets_ask.c (scripts/gen_pro_ask.py): the "?" bubble and Claude's ask scene."""
import re
from pathlib import Path

from PIL import Image

fw = Path(__file__).resolve().parents[1]
src = (fw / 'main/pod/pets_ask.c').read_text()

for name, n in re.findall(r'static const uint16_t (\w+_pal)\[(\d+)\]', src):
    assert int(n) <= 256, name
b = re.search(r'ht_cell_frame_t pod_ask_bubble = \{(\d+),(\d+),1,', src)
assert b and (int(b[1]), int(b[2])) == (64, 74), b and b.groups()

# The bubble is drawn only on black (the Pro's agent room, PH_AGENT_BG; the Max's NEEDS): its soft edge is baked over black, not the warm
# PH_ROOM_BG 0x221F1D. Over the semi-transparent edge pixels of assets/ask/bubble.png, the emitted colours sit nearer the source over black.
def arr(name):
    return [int(v) for v in re.search(rf'{name}\[\d+\] = \{{(.*?)\}};', src).group(1).split(',')]


def rgb(p):
    v = ((p << 8) | (p >> 8)) & 0xFFFF
    return ((v >> 11) << 3, ((v >> 5) & 63) << 2, (v & 31) << 3)


pal, cells, rows_at = arr('ask_bubble_pal'), arr('ask_bubble_c0'), arr('ask_bubble_r0')
art = Image.open(fw / 'assets/ask/bubble.png').convert('RGBA')
near = {'black': 0, 'warm': 0}
for y, at in enumerate(rows_at):
    x = 0
    while x < 64:
        skip, n = cells[at], cells[at + 1]
        x += skip
        for i in range(n):
            r, g, b, a = art.getpixel((x + i, y))
            if 24 <= a < 160:
                got = rgb(pal[cells[at + 2 + i]])
                for ground, gr in (('black', (0, 0, 0)), ('warm', (0x22, 0x1F, 0x1D))):
                    near[ground] += sum(abs(c - (s * a + q * (255 - a)) / 255) for c, s, q in zip(got, (r, g, b), gr))
        x += n
        at += 2 + n
assert near['black'] < near['warm'], near
m = re.search(r'ht_pet_scene_t pod_claude_ask = \{(\d+),(\d+),\w+,(\w+),(\d+),(\d+),NULL,', src)
assert m and (int(m[1]), int(m[2]), int(m[4]), int(m[5])) == (120, 102, 12, 120), m and m.groups()
loop = [int(v) for v in re.search(rf'{m[3]}\[\d+\] = \{{(.*?)\}};', src).group(1).split(',')]
up, down = loop[0], loop[7]
assert up != down and loop == [up] * 7 + [down] * 2 + [up] * 3, loop
print('test_pro_ask: ok')
