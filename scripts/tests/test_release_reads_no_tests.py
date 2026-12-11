"""Release workflows and the scripts they run load nothing from scripts/tests/ (#5261).

Only ci.yml runs the tests there. What a release job needs lives under scripts/, outside scripts/tests/.
"""
from pathlib import Path
import re
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]

# The one workflow that runs the scripts/tests suite.
TEST_RUNNER = ".github/workflows/ci.yml"

# The ways a file names scripts/tests/ or a script reaches its tests/ folder: by name beside it, as a path part, or
# through a variable.
READS_TESTS = (
    re.compile(r"scripts[/\\]+tests"),
    re.compile(r"""with_name\(\s*['"]tests\b"""),
    re.compile(r"""joinpath\([^)]*['"]tests\b"""),
    re.compile(r"""path\.join\([^)]*['"]tests\b"""),
    re.compile(r"""/\s*['"]tests\b"""),
    re.compile(r"""['"]/tests\b"""),
    re.compile(r"""(?:\$\w+|[)}])/tests\b"""),
)
# A mention that names a scripts/tests path without reading it: (file, exact text on its line) -> why.
NOT_A_READ = {
    # The planner's table of changed paths that select a check; it reads no file there.
    ("scripts/ci-plan.py", '"scripts/tests/test_ci_plan.py"'): "a path the CI planner matches changes against",
}


def tracked(*paths):
    out = subprocess.check_output(["git", "ls-files", "-z", "--", *paths], cwd=ROOT, text=True)
    return sorted(path for path in out.split("\0") if path)


def offending_lines(path, patterns, skip_comments):
    found = []
    for number, line in enumerate((ROOT / path).read_text(errors="replace").splitlines(), 1):
        if skip_comments and line.lstrip().startswith(("#", "//")):
            continue
        for (allowed_path, text), _why in NOT_A_READ.items():
            if allowed_path == path:
                line = line.replace(text, "")
        if any(pattern.search(line) for pattern in patterns):
            found.append(f"{path}:{number}: {line.strip()}")
    return found


class ReleaseReadsNoTestsTests(unittest.TestCase):
    def test_no_workflow_or_local_action_but_ci_names_scripts_tests(self):
        files = [path for path in tracked(".github/workflows", ".github/actions") if path != TEST_RUNNER]
        self.assertIn(".github/workflows/release-desktop.yml", files)
        found = [line for path in files for line in offending_lines(path, READS_TESTS, skip_comments=False)]
        self.assertEqual(found, [], "only ci.yml may read scripts/tests/; move what these need under scripts/")

    def test_no_script_outside_scripts_tests_reads_from_it(self):
        files = [path for path in tracked("scripts") if not path.startswith("scripts/tests/")]
        self.assertIn("scripts/check-desktop-publication-gcs.py", files)
        # A full-line comment reads nothing; a trailing one is still checked with its line.
        found = [line for path in files for line in offending_lines(path, READS_TESTS, skip_comments=True)]
        self.assertEqual(found, [], "scripts outside scripts/tests/ may not read from it; move the file under scripts/")

    def test_each_allowed_mention_is_still_there(self):
        # An entry whose text is gone would allow a later line it was never meant for.
        for (path, text), why in NOT_A_READ.items():
            with self.subTest(path=path, why=why):
                self.assertIn(text, (ROOT / path).read_text())


if __name__ == "__main__":
    unittest.main()
