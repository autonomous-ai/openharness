"""device-app's scripts run PR CI's apt installer one way: sudo resets the environment, so each passes
RUNNER_ENVIRONMENT through, and apt-install.sh drops the runner's unused Microsoft source only when told it runs on a
GitHub-hosted runner (#5286). The workflows' and actions' callers are checked with the CI scripts' own tests."""
from pathlib import Path
import re
import unittest

SCRIPTS = Path(__file__).resolve().parent
# A line that runs apt-install.sh, and the one way to run it, empty where RUNNER_ENVIRONMENT is unset (`set -u`).
RUNS_APT_INSTALL = re.compile(r"\b(sudo|bash)\b.*apt-install\.sh")
PASSES_RUNNER_ENVIRONMENT = re.compile(
    r'\bsudo RUNNER_ENVIRONMENT="\$\{RUNNER_ENVIRONMENT:-\}" bash .*apt-install\.sh\b'
)


class AptCallersTests(unittest.TestCase):
    def test_every_script_tells_apt_install_sh_it_runs_on_a_github_hosted_runner(self):
        files = sorted(SCRIPTS.glob("*.sh")) + sorted((SCRIPTS / "e2e").glob("*.sh"))
        runs = [
            (path, number, line.strip())
            for path in files
            for number, line in enumerate(path.read_text().splitlines(), 1)
            if not line.strip().startswith("#") and RUNS_APT_INSTALL.search(line)
        ]
        callers = {path.relative_to(SCRIPTS).as_posix() for path, _, _ in runs}
        self.assertIn("release-setup.sh", callers)
        self.assertIn("e2e/linux-install.sh", callers)
        not_passed = [
            f"{path.relative_to(SCRIPTS).as_posix()}:{number}: {line}"
            for path, number, line in runs if not PASSES_RUNNER_ENVIRONMENT.search(line)
        ]
        self.assertEqual(not_passed, [])


if __name__ == "__main__":
    unittest.main()
