#!/usr/bin/env python3
"""Bake regular-weight outlines into the bounded 4-bit Pro text atlases.

    python3 scripts/gen_fonts.py [--font PATH] --out FILE
    python3 scripts/gen_fonts.py --max --out FILE
    python3 scripts/gen_fonts.py --eye [--font PATH] --out FILE

Emits ht_pro_24, ht_pro_32, ht_pro_42 and ht_pro_56 (ht_pro_font_t, see main/display/pro_font_type.h).
The default font is the system sans on macOS when present, else the bundled Liberation Sans.
Also emits the Pets faces (ph_sb_*, ph_rg_*, ph_mono_*, ph_bd_*) from the committed Inter / JetBrains Mono TTFs in
fonts/, whatever --font says: full coverage, plus the CONSOLE_EXTRA marks appended after the Vietnamese entries (and a
face's FACE_EXTRA marks after them).
With --max it emits only the Harness Max's faces (MAX_FACES, declared in the Max's main/app/max_fonts.h), from fonts/
whatever --font says.
With --eye it emits only the Harness Eye's faces (EYE_FACES, declared in the Eye's main/screens/eye_fonts.h), from --font.
The output is a build artifact; it is generated at build time and never committed.
"""
import argparse
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
SYSTEM_FONT = Path('/System/Library/Fonts/Helvetica.ttc')
BUNDLED_FONT = ROOT / 'fonts' / 'LiberationSans-Regular.ttf'
SIZES = (24, 32, 42, 56)
# Pod draws only these characters at the big sizes (test_only_sparse_chars_drawn guards it), so only they
# get masks. Every other glyph keeps its metrics and points at a shared run of zeros (draws nothing).
# 32 is only ever the ">_" of the default engine mark (pod_mark_default_big).
SPARSE = {32: ">_", 42: "#>_?", 56: "#>_?"}
# The 90 Vietnamese precomposed letters, then the 12 letters outside that block.
# Keep in sync with ht_pro_vietnamese_index().
VIETNAMESE = list(range(0x1ea0, 0x1efa)) + [0x102, 0x103, 0x110, 0x111, 0x128, 0x129,
                                            0x168, 0x169, 0x1a0, 0x1a1, 0x1af, 0x1b0]
# Pets faces: (symbol, font file, size). Extras follow the Vietnamese entries; each face lists its own extras in its extras table (ht_pro_font_t.extras), which pro_canvas.c searches.
# Pets glyphs are cropped to their inked rows (ht_pro_glyph_t top/rows). A mark the face lacks gets a copy of '?', so it never draws as an empty box.
FONTS = ROOT / 'fonts'
CONSOLE = [('ph_sb_48', 'Inter-SemiBold.ttf', 48),
           ('ph_sb_40', 'Inter-SemiBold.ttf', 40),   # a decision's topic
           ('ph_sb_34', 'Inter-SemiBold.ttf', 34), ('ph_sb_32', 'Inter-SemiBold.ttf', 32),
           ('ph_sb_26', 'Inter-SemiBold.ttf', 26),
           ('ph_sb_25', 'Inter-SemiBold.ttf', 25), ('ph_sb_24', 'Inter-SemiBold.ttf', 24),   # Live: its apps, and the names in its keys
           ('ph_sb_20', 'Inter-SemiBold.ttf', 20),   # ... and those on the round dial's keys
           ('ph_rg_24', 'Inter-Regular.ttf', 24), ('ph_rg_36', 'Inter-Regular.ttf', 36),
           ('ph_rg_30', 'Inter-Regular.ttf', 30),   # what they would choose
           ('ph_mono_22', 'JetBrainsMono-Medium.ttf', 22),
           ('ph_bd_84', 'Inter-Bold.ttf', 84)]   # the Update ring's percent
# Faces that draw a known set of characters keep only those (the font total cap is 900 KB).
CONSOLE_CUT = {'ph_sb_48': '0123456789.-+_% abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\u2026',   # the Update ring's "%" and title
               'ph_bd_84': 'Harness0123456789'}
# Live's letters are light in dark glass: a point that one covers by half sends half of its light, which is seen as 70 %
# of it. They are made small by whole points (a softer filter leaves a ghost beside each stem, which that curve lifts into sight),
# and their steps are kept to a sixteenth of a point, so that a name is as wide as it was drawn.
IN_GLASS = ('ph_sb_25', 'ph_sb_24', 'ph_sb_20')
CONSOLE_EXTRA = [0x2026, 0x2192, 0x2191, 0x2193, 0x2190, 0x21e2, 0x25b2, 0x25c6, 0x2713]
# A card's text may hold the marks the round draws (cli/src/cable/roundGlyphs.ts): dashes, curly quotes, the bullet, the
# angle quotes, the ballot x and the Latin ligatures. Only the faces that draw a card's text bake them (the page, the
# asking face, Notices) and those with names in them (Live), to keep the flash they cost small.
A3 = [0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2039, 0x203a, 0x2717,
      0x0132, 0x0133, 0x0138, 0x013f, 0x0140, 0x014a, 0x014b, 0x0152, 0x0153]
FACE_EXTRA = {'ph_rg_36': A3, 'ph_rg_30': A3, 'ph_sb_40': A3, 'ph_sb_34': A3, 'ph_sb_32': A3, 'ph_sb_25': A3, 'ph_sb_24': A3, 'ph_sb_20': A3}
# The Harness Max's faces: (symbol, font file, size, cut, extras). A cut face draws a fixed word and keeps only its
# letters, as CONSOLE_CUT; '' is full coverage. mx_rg_30, mx_rg_32, mx_rg_36, mx_rg_38 and mx_sb_32 draw a card's text
# (the detail line, the activity, the recap, the daemon's hint), so they bake A3.
MAX_FACES = [('mx_sb_52', 'Inter-SemiBold.ttf', 52, '', CONSOLE_EXTRA),       # Not connected, the update's headline
             ('mx_sb_48', 'Inter-SemiBold.ttf', 48, 'No agents yet', CONSOLE_EXTRA),
             ('mx_sb_46', 'Inter-SemiBold.ttf', 46, '', CONSOLE_EXTRA),       # app names
             ('mx_sb_44', 'Inter-SemiBold.ttf', 44, '', CONSOLE_EXTRA),       # agent names, the agent page's age
             # chips, the Working page's spinner word and tool, Talk's Listening and Sending
             ('mx_sb_30', 'Inter-SemiBold.ttf', 30, '', CONSOLE_EXTRA),
             # counts, details, Reply's quoted line (its ↳), the Working page's step count and live step's target,
             # Talk's Tap to send
             ('mx_rg_30', 'Inter-Regular.ttf', 30, '', CONSOLE_EXTRA + A3 + [0x21b3]),
             ('mx_rg_36', 'Inter-Regular.ttf', 36, '', CONSOLE_EXTRA + A3),   # the card's letter
             # the agent page's activity, question, and the Failed and Resting recap
             ('mx_rg_32', 'Inter-Regular.ttf', 32, '', CONSOLE_EXTRA + A3),
             ('mx_rg_38', 'Inter-Regular.ttf', 38, '', CONSOLE_EXTRA + A3),   # the Done recap, larger to read (#5975)
             ('mx_sb_112', 'Inter-SemiBold.ttf', 112, '0123456789', CONSOLE_EXTRA),  # the update's percent
             # the Working page's and Talk's clock: pod_fmt_elapsed's "3:42", "1h 5m", "1d 5h", "99d+" alone (#5920)
             ('mx_rg_150', 'Inter-Regular.ttf', 150, '0123456789:dhm+', CONSOLE_EXTRA),
             # the agent page's state words, the spinner word (the daemon's), the Apps card's name
             ('mx_sb_36', 'Inter-SemiBold.ttf', 36, '', CONSOLE_EXTRA),
             # Answer in <app>, the toast's name
             ('mx_sb_34', 'Inter-SemiBold.ttf', 34, '', CONSOLE_EXTRA),
             ('mx_sb_32', 'Inter-SemiBold.ttf', 32, '', CONSOLE_EXTRA + A3),  # the hint row (the daemon's words)
             ('mx_sb_28', 'Inter-SemiBold.ttf', 28, '', CONSOLE_EXTRA),       # the card's buttons, Apps' Shown
             ('mx_sb_26', 'Inter-SemiBold.ttf', 26, 'Needs you', CONSOLE_EXTRA),          # the toast's chip
             ('mx_bd_28', 'Inter-Bold.ttf', 28, '0123456789', CONSOLE_EXTRA)]             # the bell's count
# The Harness Eye's faces: the big line; "Sent to …" and "Too dark"; the second line and the Verdict; the asker line,
# the small line and the pill. Baked from --font, so the Eye's text is the Pro's.
EYE_FACES = [('ey_30', 30), ('ey_24', 24), ('ey_17', 17), ('ey_14', 14)]
EYE_EXTRA = [0x2026, 0x2713, 0x2717]   # … ✓ ✗: a cut name, and a Verdict's leading mark
# Helvetica and Liberation Sans have no ✓ or ✗, so a mark --font lacks is drawn from Inter, never as '?'.
EYE_MARK_FONT = FONTS / 'Inter-Regular.ttf'


def has_glyph(f, cp):
    """True when the face draws cp itself (not its .notdef box)."""
    return bytes(f.getmask(chr(cp))) != bytes(f.getmask(chr(0x10fffe)))


def seen(a, white=.855, glass=.008):
    """How much of the way from the glass to the letter a point looks that it covers by a, 0 .. 1."""
    def srgb(v):
        return 12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055
    return (srgb(white * a + glass * (1 - a)) - srgb(glass)) / (srgb(white) - srgb(glass))


def bake(font_path, size, sparse_chars=None, extras=(), crop=False, mark_font=None, in_glass=False):
    height = math.ceil(size * 1.375)
    # 2x supersampling. The basic layout on every machine: Pillow picks Raqm where it finds libfribidi, and Raqm's unhinted
    # advances would give the same face other widths, so text would wrap differently by where the firmware was built.
    f = ImageFont.truetype(str(font_path), size * 2, index=0, layout_engine=ImageFont.Layout.BASIC)
    mark = mark_font and ImageFont.truetype(str(mark_font), size * 2, index=0, layout_engine=ImageFont.Layout.BASIC)
    true = in_glass and ImageFont.truetype(str(font_path), size * 16, index=0, layout_engine=ImageFont.Layout.BASIC)
    data = bytearray()
    glyphs = []
    fine = []   # in_glass: what a glyph's advance lacks, in sixteenths
    masks = {}
    sparse = SPARSE.get(size) if sparse_chars is None else (sparse_chars or None)
    blank = 0  # length of the zero run at offset 0
    for cp in list(range(32, 256)) + VIETNAMESE + list(extras):
        g = mark if mark and cp in extras and not has_glyph(f, cp) else f   # an extra the face lacks, from mark_font
        ch = chr(cp) if cp < 127 or (160 <= cp and (cp not in extras or has_glyph(g, cp))) else '?'
        wide = round(true.getlength(ch)) if in_glass else 0
        advance = max(1, (wide + 8) // 16 if in_glass else math.ceil(g.getlength(ch) / 2))
        fine.append(max(-128, min(127, wide - 16 * advance)))
        width = advance + 2
        im = Image.new('L', (width * 2, height * 2))
        baseline = size * 2
        if cp in VIETNAMESE:
            # Keep stacked accents and below-letter dots inside the cell.
            _, top, _, bottom = f.getbbox(ch, anchor='ls')
            assert bottom - top <= height * 2 - 2, 'U+%04X does not fit' % cp
            baseline = max(1 - top, min(baseline, height * 2 - bottom - 1))
        ImageDraw.Draw(im).text((2, baseline), ch, font=g, fill=255, anchor='ls')
        im = im.resize((width, height), Image.Resampling.BOX if in_glass else Image.Resampling.LANCZOS)
        a = [min(15, (v + 8) // 17) for v in (im.tobytes() if not in_glass else [round(255 * seen(v / 255)) for v in im.tobytes()])]
        top = rows = 0
        if crop:   # keep only the rows with ink (at least one): the cell is taller than most letters
            live = [y for y in range(height) if any(a[y * width:(y + 1) * width])] or [0]
            top, rows = live[0], live[-1] - live[0] + 1
            a = a[top * width:(top + rows) * width]
        if len(a) & 1:
            a.append(0)
        packed = bytes((a[i] << 4) | a[i + 1] for i in range(0, len(a), 2))
        if sparse is not None and chr(cp) not in sparse:
            # A cut glyph keeps its metrics and points at the zero run. A cropped face (rows is a real count) gives it one blank row: rows == 0
            # would mean the font's full height and read past the run into the next mask. The uncropped 42/56 faces are all rows == 0, so their run is a full cell.
            blank = max(blank, (width + 1) // 2 if crop else len(packed))
            glyphs.append((-1, width, advance, 0, 1 if crop else 0))
            continue
        key = (width, advance, top, rows, packed)
        if key not in masks:
            # Glyphs address complete masks by offset, so transparent boundary
            # bytes can be shared without changing any pixels or font metrics.
            leading = len(packed) - len(packed.lstrip(b'\0'))
            trailing = len(data) - len(data.rstrip(b'\0'))
            overlap = min(leading, trailing)
            masks[key] = len(data) - overlap
            data.extend(packed[overlap:])
        glyphs.append((masks[key], width, advance, top, rows))
    if blank:   # shift the real masks past the zero run; skipped glyphs point at its start
        glyphs = [(o + blank, w, a, tp, r) if o >= 0 else (0, w, a, 0, r) for o, w, a, tp, r in glyphs]
        data = bytes(blank) + data
    return (height, data, glyphs, fine) if in_glass else (height, data, glyphs)


def emit(source, name, height, data, glyphs, extras=(), fine=()):
    # Every field must fit its C type (ht_pro_glyph_t: uint32 offset, four uint8; ht_pro_font_t: uint16 height and glyph_count, uint8 extra_count).
    assert height <= 0xffff and len(glyphs) <= 0xffff and len(extras) <= 0xff, name
    for i, (offset, width, advance, top, rows) in enumerate(glyphs):
        assert 0 <= offset <= 0xffffffff, '%s glyph %d offset %d' % (name, i, offset)
        assert max(width, advance, top, rows) <= 0xff and min(width, advance, top, rows) >= 0, \
            '%s glyph %d (w %d adv %d top %d rows %d) does not fit 8 bits' % (name, i, width, advance, top, rows)
        assert offset + ((rows or height) * width + 1) // 2 <= len(data), '%s glyph %d reads past the alpha data' % (name, i)
    tag = name.removeprefix('ht_pro_')   # alpha_24, glyphs_24
    source.append(f'static const uint8_t alpha_{tag}[]={{\n')
    source.extend(','.join(str(v) for v in data[i:i + 96]) + ',\n' for i in range(0, len(data), 96))
    source.append('};\n')
    source.append(f'static const ht_pro_glyph_t glyphs_{tag}[]={{\n')
    source.extend('{' + ','.join(map(str, g)) + '},\n' for g in glyphs)
    source.append('};\n')
    if extras:   # the code points baked after the Vietnamese entries, in glyph order (pro_canvas.c code() searches it)
        source.append(f'static const uint16_t extras_{tag}[]={{' + ','.join('0x%04x' % cp for cp in extras) + '};\n')
        table = f'extras_{tag},{len(extras)}'
    else:
        table = '0,0'
    if fine:
        assert len(fine) == len(glyphs), name
        source.append(f'static const int8_t fine_{tag}[]={{' + ','.join(map(str, fine)) + '};\n')
    source.append(f'const ht_pro_font_t {name}={{32,255,{height},{len(glyphs)},glyphs_{tag},alpha_{tag},{table},{f"fine_{tag}" if fine else 0}}};\n')


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--font', type=Path,
                    default=SYSTEM_FONT if SYSTEM_FONT.exists() else BUNDLED_FONT)
    ap.add_argument('--out', type=Path, required=True)
    only = ap.add_mutually_exclusive_group()
    only.add_argument('--max', action='store_true', help="emit only the Harness Max's faces (MAX_FACES)")
    only.add_argument('--eye', action='store_true', help="emit only the Harness Eye's faces (EYE_FACES)")
    args = ap.parse_args()

    source = ['/* Generated by scripts/gen_fonts.py. Do not edit or commit. */\n',
              '#include "pro_font_type.h"\n']
    if args.max:
        for name, ttf, size, cut, extras in MAX_FACES:
            emit(source, name, *bake(FONTS / ttf, size, sparse_chars=cut, extras=extras, crop=True), extras)
    elif args.eye:
        for name, size in EYE_FACES:
            emit(source, name, *bake(args.font, size, sparse_chars='', extras=EYE_EXTRA, crop=True,
                                     mark_font=EYE_MARK_FONT), EYE_EXTRA)
    else:
        for size in SIZES:
            height, data, glyphs = bake(args.font, size)
            emit(source, f'ht_pro_{size}', height, data, glyphs)
        for name, ttf, size in CONSOLE:
            extras = CONSOLE_EXTRA + FACE_EXTRA.get(name, [])
            height, data, glyphs, *fine = bake(FONTS / ttf, size, sparse_chars=CONSOLE_CUT.get(name, ''), extras=extras, crop=True, in_glass=name in IN_GLASS)
            emit(source, name, height, data, glyphs, extras, *fine)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(''.join(source))


if __name__ == '__main__':
    main()
