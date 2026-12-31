"""Builds and runs test_chief_wire.c. Every function of today's that it leaves open, its face above all, is made here: it notes its name, and gives 0.
usage: test_chief_wire.py <chief objects>..."""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
main = here / '../main'
idf = Path(os.environ.get('IDF_PATH', Path.home() / 'esp/esp-idf-5.5.4'))
flags = ['-std=c11', '-D_DEFAULT_SOURCE', '-DEXT_RAM_BSS_ATTR=', '-Wall', '-Wextra', '-Werror', '-O1', '-g', '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'), '-fno-sanitize-recover=all',
         f'-I{main}', f'-I{main}/chief', f'-I{here}/../../../harness-pro/firmware/test/host_esp', f'-I{idf}/components/json/cJSON']


def names(kind, *objects):
    found = set()
    for line in subprocess.run(['nm', '-g', *map(str, objects)], check=True, capture_output=True, text=True).stdout.splitlines():
        f = line.split()
        if len(f) >= 2 and (f[-2] == 'U') == (kind == 'open') and re.fullmatch(r'\w+', f[-1]):
            found.add(f[-1].removeprefix('_') if sys.platform == 'darwin' else f[-1])
    return found


with tempfile.TemporaryDirectory(prefix='chief-wire-') as folder:
    out = Path(folder)
    own = []
    for source in [here / 'test_chief_wire.c', main / 'cable_features.c', main / 'cable_json_guard.c']:
        own.append(out / (source.stem + '_today.o'))
        subprocess.run(['cc', *flags, '-c', '-o', str(own[-1]), str(source)], check=True)
    there = names('there', *own, *sys.argv[1:])
    todays = sorted(n for n in names('open', own[0]) - there if re.match(r'(ui|pet_store|audio|fw_update|last_words|config|cable_link|cable_scroll|vSemaphore|xSemaphoreCreate|device_mac|hello_pace|board)_?', n))
    (out / 'open.c').write_text('void today(const char *);\n' + ''.join(f'long {n}(void) {{ today("{n}"); return 0; }}\n' for n in todays))
    subprocess.run(['cc', *flags, '-lm', '-lpthread', '-o', str(out / 'wire'), str(out / 'open.c'), *map(str, own), *sys.argv[1:]], check=True)
    sys.exit(subprocess.run([str(out / 'wire')]).returncode)
