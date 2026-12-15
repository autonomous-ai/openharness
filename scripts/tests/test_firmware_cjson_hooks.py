"""The Pro's and the Max's app_main install cJSON's PSRAM-first allocator (ram_telemetry_init) before anything but the
pins that must be held from the first instant (#5476). Without it every node of a parsed cable frame went to internal RAM,
and the RAM line's json_fb counter, which only the hook counts, read 0 whatever happened (#5467)."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
# Each board's app_main, and the calls allowed before the allocator: the pins a board holds from its first instant.
BOARDS = {
    "pro": (ROOT / "devices/harness-pro/firmware/main/app_main.c", {"power_hold_init();", "board_pro_hold_coprocessor();"}),
    "max": (ROOT / "devices/harness-max/firmware/main/app_main.c",
            {"const bool held = board_max_hold_coprocessor();", "board_max_hold_amp();"}),
}


def statements(source):
    """app_main's statements, one per line, comments and preprocessor lines left out."""
    found = re.search(r"^void app_main\(void\)\n\{(.*?)^\}", source, re.M | re.S)
    assert found, "app_main not found"
    lines = (line.split("//")[0].strip() for line in found.group(1).splitlines())
    return [line for line in lines if line and not line.startswith("#")]


class CjsonHooksTests(unittest.TestCase):
    def test_each_board_installs_the_allocator_first_after_its_pins(self):
        for board, (path, pins) in BOARDS.items():
            with self.subTest(board=board):
                source = path.read_text()
                body = statements(source)
                after_pins = [line for line in body if line not in pins]
                self.assertTrue(after_pins, "app_main holds nothing but its pins")
                self.assertEqual(after_pins[0], "ram_telemetry_init();")
                self.assertEqual(source.count("ram_telemetry_init();"), 1)
                self.assertRegex(source, r'#include "(?:sys/)?ram_telemetry\.h"')

    def test_the_max_builds_the_allocator(self):
        cmake = (ROOT / "devices/harness-max/firmware/main/CMakeLists.txt").read_text()
        self.assertIn("/sys/ram_telemetry.c", cmake)


if __name__ == "__main__":
    unittest.main()
