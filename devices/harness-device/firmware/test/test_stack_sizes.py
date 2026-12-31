"""Task stacks are sized from measured peaks: new size >= 1.5 x peak use. Where only a worked-out peak is known: >= the peak + 768 B.

Evidence (dial logs ~/.harness/logs/usb-28-84-85-*/dial-*.log, fw 0.0.99/0.1.0):
  habitat_render: lowest `alive stack_free=` 18980 B on a 24576 B stack -> peak 5596 B.
  proj_refresh:   lowest `STACK task=proj_refresh free_min=` 4916 B on 7168 B -> peak 2252 B (the audit read 4920 B).
  voice_capture / voice_send: the `audio_fast: voice_ms=...` summary lines report free stack as
                  `stack_rx=` / `stack_tx=`; over 23 lines the lowest are 2544 B / 2716 B on the old 5120 B
                  stacks -> peaks 2576 B / 2404 B, the audit's numbers (#12).
  habitat_touch:  worked out, not measured: with today's face the peak is 3000 B (lowest free_min 1096 B on 4096 B), and
                  Chief's goes deeper. 4672 B is the deepest path by the board compiler's own frame sizes (the `entry a1`
                  of each function in the ELF of ESP-IDF 5.5.4): pro_app_touch, its leave(), pro_app_wake, leave() again
                  and the JSON it sends. 508 B is what the port takes of every stack: XT_CP_SIZE 316 and XT_STK_FRMSZ 192.
  ptt:            worked out as habitat_touch is. The side button goes into pro_app too: 4320 B is pro_app_dial_button, its leave(), the
                  recording that begins there, leave() again and the JSON it sends.
  cable_link:     worked out as those two are. With Chief's face the reader goes into pro_app: 5344 B is the welcome that brings him,
                  pro_app_link, its leave(), a recording that begins there, leave() again and the JSON it sends. 288 B is the
                  reader's own loop, 96 B an object within that JSON.
                  This test has no board compiler: whoever makes that path deeper works it out anew and puts it here. A
                  path is a bound, with no use beyond it as a peak has, so its margin is smaller.
"""
from pathlib import Path
import re

main = Path(__file__).resolve().parent / '../main'

# name -> (expected new stack, measured peak use in bytes)
EXPECTED = {
    'habitat_render': (12288, 5596),
    'proj_refresh': (4096, 2252),
    'voice_capture': (4096, 2576),
    'voice_send': (4096, 2404),
}

WORKED_OUT = {
    'habitat_touch': (6144, 4672 + 508),
    'ptt': (6144, 4320 + 508),
    'cable_link': (8192, 288 + 5344 + 96 + 508),
}

sizes = {}
for path in main.rglob('*.c'):
    text = path.read_text()
    defined = dict(re.findall(r'^#define (\w+) (\d+)$', text, re.M))
    for m in re.finditer(r'\bxTaskCreate(?:PinnedToCore)?\(\s*[^,]+,\s*"([^"]+)"\s*,\s*(\w+)', text):
        size = defined.get(m.group(2), m.group(2))
        if size.isdigit():
            sizes[m.group(1)] = int(size)

for name, (size, peak) in EXPECTED.items():
    assert sizes.get(name) == size, (name, sizes.get(name), size)
    assert size >= 1.5 * peak, (name, size, peak)
for name, (size, peak) in WORKED_OUT.items():
    assert sizes.get(name) == size, (name, sizes.get(name), size)
    assert size >= peak + 768, (name, size, peak)
print('ok')
