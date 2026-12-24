#!/usr/bin/env python3
"""The Pro's and the Max's crash hooks are in the image and run from internal RAM: a post-build check on the app's ELF.

last_words.c takes IDF's two panic entry points first, through the linker's --wrap: it records the panic's start and
restarts at once after a fault in the USB-Serial-JTAG block (usj.reset, #4851). Without the flags it still compiles, the
linker drops the hooks and nothing says so: the Max had none until #6131, froze about 6 s and named no cause. IDF's own
handler must be in internal RAM too (CONFIG_ESP_PANIC_HANDLER_IRAM): it runs next, when PSRAM may not answer.

  check_panic_hooks.py <nm> <app.elf>
"""
import subprocess
import sys

IN_RAM = ("__wrap_panicHandler", "__wrap_xt_unhandled_exception", "esp_panic_handler")


def main(nm: str, elf: str) -> int:
    out = subprocess.run([nm, "--defined-only", elf], check=True, capture_output=True, text=True).stdout
    sym = {name: int(addr, 16) for addr, _, name in (line.split() for line in out.splitlines() if len(line.split()) == 3)}
    lo, hi = sym["_iram_text_start"], sym["_iram_text_end"]
    bad = [name for name in IN_RAM if not lo <= sym.get(name, 0) < hi]
    for name in bad:
        where = f"at 0x{sym[name]:08x}, not in internal RAM" if name in sym else "not in the image"
        print(f"check_panic_hooks: {name} is {where} (#4851, #6131)", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    sys.exit(main(sys.argv[1], sys.argv[2]))
