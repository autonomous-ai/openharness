"""The Pro's app_main installs cJSON's PSRAM-first allocator (ram_telemetry_init) before anything but the pins it holds
from its first instant (#5476). Without it every node of a parsed cable frame went to internal RAM, and the RAM line's
json_fb counter, which only the hook counts, read 0 whatever happened (#5467). The Max's own test holds the Max."""
from pathlib import Path
import re
import unittest

FIRMWARE = Path(__file__).resolve().parents[1]
APP_MAIN = FIRMWARE / "main/app_main.c"
# The calls allowed before the allocator: the pins this board holds from its first instant, and what the image before left on (start_box.h).
PINS = {"power_hold_init();", "board_pro_hold_coprocessor();", "const char *found = all_off();"}


def statements(source):
    """app_main's statements, one per line, comments and preprocessor lines left out."""
    found = re.search(r"^void app_main\(void\)\n\{(.*?)^\}", source, re.M | re.S)
    assert found, "app_main not found"
    lines = (line.split("//")[0].strip() for line in found.group(1).splitlines())
    return [line for line in lines if line and not line.startswith("#")]


class CjsonHooksTests(unittest.TestCase):
    def test_the_allocator_is_installed_first_after_the_pins(self):
        source = APP_MAIN.read_text()
        after_pins = [line for line in statements(source) if line not in PINS]
        self.assertTrue(after_pins, "app_main holds nothing but its pins")
        self.assertEqual(after_pins[0], "ram_telemetry_init();")
        self.assertEqual(source.count("ram_telemetry_init();"), 1)
        self.assertRegex(source, r'#include "(?:sys/)?ram_telemetry\.h"')


if __name__ == "__main__":
    unittest.main(verbosity=0)
