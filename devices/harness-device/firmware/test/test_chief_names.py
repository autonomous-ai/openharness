#!/usr/bin/env python3
"""The Chief copy of the Pro's files and today's firmware go into one image: no name of a function or of data is in both. chief_build.h gives those that
are a prefix in the Chief copy, and no other. usage: test_chief_names.py <chief objects>..."""
import re
import subprocess
import sys
from pathlib import Path

main = Path(__file__).resolve().parent / '../main'
# What today's firmware defines, read from its sources, as most of them build for the board alone.
DEFINES = re.compile(r'^(?!static|typedef|extern|return|else|#|//)(?:[A-Za-z_]\w*[\s*]+)+(\w+)\s*(?:\([^;]*$|\([^;]*\)\s*\{|(?:\[[^\]]*\])*\s*[=;])')
today = {m[1] for p in main.rglob('*.c') if main / 'chief' not in p.parents for line in p.read_text().splitlines() if (m := DEFINES.match(line))}
assert {'ht_raster', 'ht_pets', 'ht_needs_open', 'ui_init', 'app_main'} <= today

listed = subprocess.run(['nm', '-g', *sys.argv[1:]], check=True, capture_output=True, text=True).stdout
chief = {f[2].removeprefix('_') if sys.platform == 'darwin' else f[2]
         for f in map(str.split, listed.splitlines()) if len(f) == 3 and f[1] != 'U'}
assert {'pod_ui_render', 'ph_render'} <= chief

# What the simulator runs is what the image has: chief_sim.sh and the component's CMakeLists.txt name the same files of the Pro.
built = {Path(p).stem for p in sys.argv[1:]} - {'pro_fonts'}
cmake = (main / 'chief/CMakeLists.txt').read_text()
firmware = {Path(p).stem for p in re.findall(r'^    ([a-z]\S*\.c)$', cmake, re.M)}
own = {p.stem for p in (main / 'chief').rglob('*.c')}
assert firmware == built - own, f'in one of chief_sim.sh and chief/CMakeLists.txt alone: {sorted(firmware ^ (built - own))}'

# A dial without Chief pays nothing for him: what is big in the Pro's files is in the memory of his face. So where one of them has fixed data in PSRAM,
# that is in a build of the Pro's alone, by an #if around it.
pro = main / '../../../harness-pro/firmware/main'
RENDERS = {'s_scene', 's_cpu'}   # of the Pro's own render task, which the dial's image leaves out as nothing calls it
fixed = []
for path in [*(main / 'chief').rglob('*.c'), *(p for p in pro.rglob('*.c') if p.stem in firmware)]:
    depth = 0
    for number, line in enumerate(path.read_text().splitlines(), 1):
        depth += bool(re.match(r'\s*#\s*if', line)) - bool(re.match(r'\s*#\s*endif', line))
        name = re.search(r'static EXT_RAM_BSS_ATTR [^=;]*?(\w+)(?:\[[^\]]*\])*(?:,|;)', line)
        if not depth and name and name[1] not in RENDERS:
            fixed.append(f'{path.name}:{number}')
assert not fixed, f'fixed PSRAM of every dial, also one without Chief: {fixed}'

renamed = re.findall(r'^#define (\w+) chief_(\w+)$', (main / 'chief/chief_build.h').read_text(), re.M)
assert not chief & today, f'in both, so they need a prefix in chief_build.h: {sorted(chief & today)}'
stale = [name for name, to in renamed if name != to or name not in today or 'chief_' + name not in chief]
assert not stale, f'chief_build.h renames what is not in both: {stale}'
print(f'chief names: {len(renamed)} are in both firmwares, and each has its prefix')
