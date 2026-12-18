"""The Max's build turns the voice stream off (#5666): its main/CMakeLists.txt sets CABLE_HELLO_VOICE_STREAM=0, so the
Pro's cable it compiles never says voiceStream in its hello and the daemon never streams a Max's turn. The Pro's own
test holds the Pro's hello and a build with the flag at 0."""
from pathlib import Path
import re
import unittest

CMAKELISTS = Path(__file__).resolve().parents[1] / "main/CMakeLists.txt"


def definitions(text):
    """The values each target_compile_definitions line (comments left out) gives a name."""
    found = {}
    for line in text.splitlines():
        line = line.split("#")[0].strip()
        if not line.startswith("target_compile_definitions("):
            continue
        for name, value in re.findall(r"\b([A-Z_][A-Z0-9_]*)=([^\s)\"]+)", line):
            found.setdefault(name, []).append(value)
    return found


class MaxHelloTests(unittest.TestCase):
    def test_the_voice_stream_is_off(self):
        self.assertEqual(definitions(CMAKELISTS.read_text()).get("CABLE_HELLO_VOICE_STREAM"), ["0"])

    def test_a_flag_only_in_a_comment_is_not_set(self):
        self.assertIsNone(definitions("# target_compile_definitions(${COMPONENT_LIB} PRIVATE CABLE_HELLO_VOICE_STREAM=0)\n")
                          .get("CABLE_HELLO_VOICE_STREAM"))


if __name__ == "__main__":
    unittest.main()
