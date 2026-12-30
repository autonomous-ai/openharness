"""The Focus skin's generated proportional faces, converted with lv_font_conv.

    python3 devices/harness-device/firmware/scripts/gen_focus_faces.py [--inter-instance]

Writes main/ui/habitat/focus_faces.c and focus_faces.h. Focus sets every word and number in Inter at its text
optical size (owner, 2026-10-03: SF Compact's open look-alike; docs/plans/2026-10-03-inter-sf-compact.md), in
five faces: inter_20 (small labels, the PANES / TABS header, the daemon's line on a Needs you page), inter_25
(a Needs you page's agent name and its Reply and Clarify buttons, the "Choose a tab" pill), inter_med_26 (the curved name and the lower-arc status and Listening
sweep), inter_28 / inter_44 (the tabs carousel's neighbours and chosen tab), inter_30 (the recap, pane and tab names,
the working status) and inter_36 (the resting line), and the wordmark inter_bold_48: "Harness" while the dial connects,
cut to its six letters (WORDMARK), the Needs you pill's count inter_bold_30, cut to the digits (COUNT), and the
resting clock inter_120, cut to the digits and the colon (CLOCK, #6433).
Only the two FontAwesome symbols (bell, close cross) stay in lvgl_fonts.c's Montserrat, which
gen_lvgl_assets.py cuts to them. Each face is converted as the LVGL faces were: lv_font_conv
(pinned, run through npx) with --bpp 4 --no-compress --no-prefilter, kerning on, over gen_lvgl_assets.py's
TEXT codepoints, then parsed with that script's lv_font() / emit_font(). Inter has no check / cross
marks (U+2713 / U+2717), so each face takes those two codepoints from Noto Sans Symbols 2 (OFL 1.1, vendored
as fonts/NotoSansSymbols2-Regular.ttf with fonts/NotoSansSymbols2-OFL.txt) through a second --font.

Inter (OFL 1.1, fonts/Inter-OFL.txt): fonts/Inter-Regular20.ttf, -Regular25, -Regular30 and -Regular36 (opsz 14,
wght 450), -Medium26 (opsz 14, wght 520) and -Bold48 (opsz 28, wght 700) are static instances of the variable
mockup/fonts-inter/Inter.ttf (github.com/google/fonts ofl/inter, Inter[opsz,wght].ttf), each
cut down to the TEXT codepoints and kern feature, its kerning lookups unwrapped from GPOS Extension (type 9)
subtables, which lv_font_conv does not read (without them the face comes out unkerned). `--inter-instance`
re-cuts them (INTER). The default run reads the vendored files and needs node and fontTools (pip install
fonttools: it reads each font's coverage).

The count face inter_bold_30 is Inter 4.1 Bold (wght 700): the Harness Pro's vendored
devices/harness-pro/firmware/fonts/Inter-Bold.ttf (OFL 1.1, that folder's LICENSE-Inter.txt), read in place, never
copied: the variable Inter here has no 800 to instance from (design 2026-12-09, #4940). It comes from
https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip, zip sha256
9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e, file sha256
288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f (COUNT_SHA256); the run stops when the file's
sha256 differs.
"""
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gen_lvgl_assets as base   # noqa: E402  (importing has no side effects; its main() is guarded)

root = base.root
LV_FONT_CONV = 'lv_font_conv@1.5.2'
FONTS = root / 'fonts'
# Inter has no check / cross marks; they come from Noto Sans Symbols 2 (OFL, vendored), so recaps keep showing them.
MARKS = {0x2713, 0x2717}
MARKS_FONT = FONTS / 'NotoSansSymbols2-Regular.ttf'   # github.com/google/fonts ofl/notosanssymbols2
# Latin Extended-A is cut to the letters terminal.c's plookup cannot draw as one ASCII letter: Vietnamese's eight, and
# every letter neither display_fallbacks.inc nor plookup's stroked-letter table maps to a single ASCII character
# (Ĳ ĳ ĸ Ŀ ŀ ŉ Ŋ ŋ Œ œ ...); the rest draw their base letter.
STROKED = {0x126, 0x127, 0x131, 0x141, 0x142, 0x166, 0x167}   # terminal.c plookup's `stroked` table
VIETNAMESE = {0x102, 0x103, 0x110, 0x111, 0x128, 0x129, 0x168, 0x169}


def one_letter_bases():
    """Codepoints display_fallbacks.inc maps to a single ASCII character (the table plookup consults)."""
    inc = (root / 'main/ui/habitat/display_fallbacks.inc').read_text()
    pool = ''.join(json.loads(m.replace('\\000', '\\u0000')) for m in re.findall(r'^    ("[^\n]*")$', inc.split('display_pool[] =')[1].split(';')[0], re.M))
    offset_bits = int(re.search(r'DISPLAY_OFFSET_BITS = (\d+)', inc).group(1))
    entries = re.findall(r'^    (0x[0-9a-f]+),$', inc.split('display_entries[] = {')[1], re.M)
    out = set()
    for e in entries:
        value = int(e, 16)
        text = pool[value & ((1 << offset_bits) - 1):].split('\0')[0]
        if len(text) == 1 and ord(text) < 0x80:
            out.add(value >> offset_bits)
    return out


NO_BASE = {cp for cp in range(0x100, 0x180) if cp not in STROKED and cp not in one_letter_bases()} - VIETNAMESE
KEEP = (base.TEXT - set(range(0x100, 0x180))) | VIETNAMESE | (NO_BASE & base.TEXT)
assert MARKS <= KEEP

# name -> (font file in fonts/, px, fallback face).
# Inter instances: file stem -> (opsz, wght). The text optical size everywhere (SF Compact Text's look-alike);
# 450 / 520 match SF Compact Text Regular / Medium widths.
INTER = {'Inter-Regular20': (14, 450), 'Inter-Regular25': (14, 450), 'Inter-Medium26': (14, 520),
         'Inter-Regular30': (14, 450), 'Inter-Regular36': (14, 450),
         'Inter-Bold48': (28, 700)}   # opsz 28: the design's 184 px "Harness" at 48 px bold (design 2026-10-06)
# The curved Inter name's mid-caps offset on the upper arc (px above the baseline); terminal.c's ARC_PROP_MID is 11.
INTER_ARC_MID = 16
# On the lower arc the glyphs are upright and the descenders point at the glass's edge, so the face keeps the
# default offset there (the stacked marks of a capital point inward).
INTER_ARC_MID_LOWER = 11
FACES = [
    ('inter_20', 'Inter-Regular20', 20, 'NULL'),   # small labels: PANES / TABS, a Needs you page's daemon line
    ('inter_25', 'Inter-Regular25', 25, 'NULL'),   # a Needs you page's name and buttons, the "Choose a tab" pill
    ('inter_med_26', 'Inter-Medium26', 26, 'NULL'),   # the curved name, the lower-arc status and the Listening sweep
    ('inter_28', 'Inter-Regular30', 28, 'NULL'),   # the tabs carousel's neighbours (design 2026-10-06)
    ('inter_30', 'Inter-Regular30', 30, 'NULL'),   # the recap (Kindle dark layout), pane and tab names, the working status
    ('inter_44', 'Inter-Regular30', 44, 'NULL'),   # the tabs carousel's chosen tab (design 2026-10-06: 1.5x of 28-30)
    ('inter_36', 'Inter-Regular36', 36, 'NULL'),   # the resting line
]
# Faces that set one word: name -> (font file, px, the word). Only its letters (and the space) are kept.
WORDMARK = [('inter_bold_48', 'Inter-Bold48', 48, 'Harness')]   # while the dial connects (design 2026-10-06)
# The Needs you pill's count (#4940), cut as a wordmark to its digits: no "+", the daemon holds 40 cards at most.
COUNT_FONT = root.parent.parent / 'harness-pro/firmware/fonts/Inter-Bold.ttf'
COUNT_SHA256 = '288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f'
COUNT = [('inter_bold_30', COUNT_FONT, 30, '0123456789')]
# The resting clock's time (#6433), in the text weight: on an OLED lit for hours a thinner stroke is less light, and the
# minute's shift (glass.c) carries it off its own place.
CLOCK = [('inter_120', 'Inter-Regular36', 120, '0123456789:')]


def cut_kerning(font, keep):
    """Limit a face's kern classes to the glyphs it keeps: renumber the left and right classes those glyphs
    use (in first-use order of the old numbers, so 0 stays "none") and rebuild the value table, so every pair
    of kept glyphs kerns by the same amount in a table sized for the face's own letters."""
    gids = [font['cmap'][cp] for cp in sorted(cp for cp in font['cmap'] if cp in keep)]
    left = sorted({font['left'][g] for g in gids} - {0})
    right = sorted({font['right'][g] for g in gids} - {0})
    lmap = {old: i + 1 for i, old in enumerate(left)}
    rmap = {old: i + 1 for i, old in enumerate(right)}
    values = [font['kern'][(l - 1) * font['rcnt'] + (r - 1)] for l in left for r in right]
    cut = dict(font, kern=values or [0], rcnt=len(right) or 1,
               left={g: lmap.get(font['left'][g], 0) for g in gids},
               right={g: rmap.get(font['right'][g], 0) for g in gids})
    return cut


def share_tables(code):
    """One copy of each generated array that another face repeats: a later array with the same type and body
    is dropped and its name points at the first (the Inter faces share codes, kl and kr)."""
    seen, alias, out = {}, {}, []
    for line in code.splitlines(keepends=True):
        m = re.match(r'^static const (\S+) (\w+)((?:\[[^\]]*\])+) = \{(.*)\};$', line.rstrip('\n'))
        if m:
            key = (m.group(1), m.group(3), m.group(4))
            if key in seen:
                alias[m.group(2)] = seen[key]
                continue
            seen[key] = m.group(2)
        out.append(line)
    code = ''.join(out)
    for name, first in alias.items():
        code = re.sub(rf'\b{name}\b', first, code)
    return code


def instance_inter():
    for stem, (opsz, wght) in INTER.items():
        instance_inter_one(stem, opsz, wght)


def instance_inter_one(stem, opsz, wght):
    from fontTools import subset
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
    font = instancer.instantiateVariableFont(TTFont(root / 'mockup/fonts-inter/Inter.ttf'),
                                             {'opsz': opsz, 'wght': wght})
    options = subset.Options()
    options.layout_features, options.name_IDs, options.notdef_outline = ['kern'], ['*'], True
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=sorted(KEEP))
    subsetter.subset(font)
    with tempfile.TemporaryDirectory() as t:   # a saved and reloaded font shows its Extension wrappers
        font.save(Path(t) / 'l.ttf')
        font = TTFont(Path(t) / 'l.ttf')
    for lookup in font['GPOS'].table.LookupList.Lookup:
        if lookup.LookupType == 9:
            lookup.LookupType = lookup.SubTable[0].ExtensionLookupType
            lookup.SubTable = [sub.ExtSubTable for sub in lookup.SubTable]
    font.save(FONTS / f'{stem}.ttf')


def ranges(codes):
    """Sorted codepoints as lv_font_conv -r arguments: runs a-b, singles a."""
    out, codes = [], sorted(codes)
    i = 0
    while i < len(codes):
        j = i
        while j + 1 < len(codes) and codes[j + 1] == codes[j] + 1:
            j += 1
        out.append(f'0x{codes[i]:X}' + (f'-0x{codes[j]:X}' if j > i else ''))
        i = j + 1
    return ','.join(out)


def font_file(source):
    """A file stem in fonts/, or a font's own path (the count face reads the Harness Pro's file in place)."""
    return source if isinstance(source, Path) else FONTS / f'{source}.ttf'


def covered(source):
    """The TEXT codepoints the font really has. A requested range with a hole makes lv_font_conv emit a
    format-0-full cmap, which lv_font() does not read; a face holds only what its font draws (a rare
    letter it lacks falls to '?')."""
    from fontTools.ttLib import TTFont
    return (KEEP - MARKS) & set(TTFont(font_file(source)).getBestCmap())


def convert(source, px, tmp, name):
    out = tmp / f'{name}.c'
    subprocess.run(['npx', '-y', LV_FONT_CONV, '--size', str(px), '--bpp', '4', '--format', 'lvgl',
                    '--no-compress', '--no-prefilter', '--force-fast-kern-format',
                    '--font', str(font_file(source)), '-r', ranges(covered(source)),
                    '--font', str(MARKS_FONT), '-r', ranges(MARKS),
                    '--lv-include', 'lvgl.h', '-o', str(out)], check=True, capture_output=True, text=True)
    return out.read_text()


def main():
    sha = hashlib.sha256(COUNT_FONT.read_bytes()).hexdigest()
    if sha != COUNT_SHA256:
        sys.exit(f'{COUNT_FONT}: sha256 {sha}, expected {COUNT_SHA256} (Inter 4.1 Bold)')
    if '--inter-instance' in sys.argv:
        instance_inter()
    c = ['// Generated by scripts/gen_focus_faces.py. Do not edit.\n'
         f'// Inter (OFL 1.1) through {LV_FONT_CONV}: --bpp 4 --no-compress --no-prefilter.\n'
         '#include "terminal.h"\n']
    h = ['// Generated by scripts/gen_focus_faces.py. Do not edit.\n#pragma once\n#include "terminal.h"\n']
    total = 0
    with tempfile.TemporaryDirectory() as t:
        for name, source, px, fallback in FACES:
            font = base.lv_font(convert(source, px, Path(t), name))
            code, size = base.emit_font(name, font, KEEP, fallback)
            c.append(code)
            h.append(f'extern const ht_pfont_t ht_lv_{name};\n')
            # Self-check: every TEXT codepoint the font has, the marks and the 98 Vietnamese letters were
            # kept, and the metrics are sane.
            m = re.search(rf'static const uint16_t {name}_codes\[\] = \{{(.*?)\}};', code)
            codes = {int(v) for v in m.group(1).split(',')}
            missing = (covered(source) | MARKS) - codes
            assert not missing, (name, sorted(missing))
            assert len(set(range(0x1EA0, 0x1EFA)) & codes) == 90 and {0x1A0, 0x1A1, 0x1AF, 0x1B0} <= codes
            assert 0 < font['line'] - font['base'] < font['line'], name
            total += size
            print(f'{name}: {len(codes)} glyphs, line {font["line"]}, ascent {font["line"] - font["base"]},'
                  f' {size} bytes')
        for name, source, px, word in WORDMARK + COUNT + CLOCK:
            font = base.lv_font(convert(source, px, Path(t), name))
            keep = {ord(c) for c in word} | {0x20}   # the space sets the face's width, which a run needs
            font = cut_kerning(font, keep)
            code, size = base.emit_font(name, font, keep)
            c.append(code)
            h.append(f'extern const ht_pfont_t ht_lv_{name};\n')
            m = re.search(rf'static const uint16_t {name}_codes\[\] = \{{(.*?)\}};', code)
            assert {int(v) for v in m.group(1).split(',')} == keep, name
            total += size
            print(f'{name}: {word}, line {font["line"]}, ascent {font["line"] - font["base"]}, {size} bytes')
    # The curved name's arc face lives with its font: terminal.c names no Focus face, so the compositor's
    # tests need not link these (terminal.h declares it).
    c.append('// The Focus curved name: Inter Medium 26 on the upper arc. Its stacked Vietnamese capitals stand tall:\n'
             '// the curve carries it 5 px nearer the centre than terminal.c\'s ARC_PROP_MID 11 (14 clips the tallest mark\n'
             '// at the canvas top, 15 just fits, 16 keeps a pixel), so it ends inside the 128 px arc canvas. A name too long for the arc ends at a word, with no "…" (owner, 2026-10-03).\n'
             f'const ht_arc_face_t ht_arc_inter_prop = {{.prop = &ht_lv_inter_med_26, .mid = {INTER_ARC_MID}, .bare = true}};\n'
             '// The same face on the lower arc (the working status, the Listening sweep): upright glyphs whose descenders\n'
             '// point at the glass, so the default mid-caps offset.\n'
             f'const ht_arc_face_t ht_arc_inter_lower = {{.prop = &ht_lv_inter_med_26, .mid = {INTER_ARC_MID_LOWER}}};\n')
    (root / 'main/ui/habitat/focus_faces.c').write_text(share_tables(''.join(c)))
    (root / 'main/ui/habitat/focus_faces.h').write_text(''.join(h))
    print(f'total {total} bytes')


if __name__ == '__main__':
    main()
