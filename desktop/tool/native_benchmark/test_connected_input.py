"""Check the connected host's native key and scroll events with Command Line Tools alone.

ConnectedInput.swift imports only AppKit, so it compiles here without Flutter or Xcode.
Run: python3 tool/native_benchmark/test_connected_input.py
"""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent


@unittest.skipUnless(sys.platform == 'darwin', 'AppKit events are macOS-only')
class ConnectedInputTests(unittest.TestCase):
    def test_key_and_scroll_events_match_their_contract(self):
        with tempfile.TemporaryDirectory(prefix='harness-connected-input-') as directory:
            check = Path(directory) / 'connected-input-check'
            build = subprocess.run(
                ['xcrun', 'swiftc', str(HERE / 'ConnectedInput.swift'),
                 str(HERE / 'connected_input_check.swift'), '-o', str(check)],
                capture_output=True, text=True, timeout=120,
            )
            self.assertEqual(build.returncode, 0, build.stderr)
            run = subprocess.run([str(check)], capture_output=True, text=True, timeout=30)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertIn('connected input: ok', run.stdout)


if __name__ == '__main__':
    unittest.main()
