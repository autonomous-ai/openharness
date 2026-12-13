"""e2e/windows.ps1's clean-up order, read from its text: the script itself installs the app and changes the machine,
and runs only on a Windows runner."""
from pathlib import Path
import re
import unittest

WINDOWS_PS1 = Path(__file__).resolve().parent / "e2e" / "windows.ps1"


def function(name):
    """The body of the PowerShell function `name` in windows.ps1."""
    found = re.search(rf"(?ms)^function {name} \{{\n(.*?)^\}}", WINDOWS_PS1.read_text())
    if found is None:
        raise AssertionError(f"windows.ps1 has no {name} function")
    return found.group(1)


class CleanUpTests(unittest.TestCase):
    def test_the_evidence_is_saved_before_the_slow_clean_up(self):
        # A step timed out stops the driver within seconds: its evidence goes to -Out first, after only the machine-wide
        # entry is taken away, so a stop during the rest of its clean-up still leaves the upload something (#5278).
        save = function("Save-Out")
        self.assertIn("Copy-Item -Path (Join-Path $evidence '*') -Destination $Out", save)
        self.assertNotIn("Remove-Item", save)
        clean_up = function("Clean-Up")
        kept = clean_up.index("Save-Out")
        self.assertLess(clean_up.index("Remove-ItemProperty -LiteralPath $ifeoKey"), kept)
        for slow in ("Restore-ConsoleHost", "Stop-Process", "Stop-Ping", "Url-Processes"):
            with self.subTest(step=slow):
                self.assertLess(kept, clean_up.index(slow))


if __name__ == "__main__":
    unittest.main()
