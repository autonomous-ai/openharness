"""Every action that is not ours is named by its commit, with its release beside it: a tag can be moved, and the job
would run other code with what it holds. Read from the workflows' text; nothing runs."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
# Harness OS is no longer maintained: its workflows stay as they are.
FILES = sorted(path for path in (ROOT / ".github").rglob("*.y*ml") if not re.match(r"os[-.]", path.name))
RUST = "dtolnay/rust-toolchain"
# rust-toolchain's one release is v1.
PIN = re.compile(rf"[\w.-]+/[\w./-]+@[0-9a-f]{{40}} # v\d+\.\d+\.\d+|{RUST}@[0-9a-f]{{40}} # v1")


def used(path):
    """Each action of others a file uses, as written after `uses:`, however the step is spelled."""
    found = re.findall(r"""(?m)^(?!\s*#).*?(?<![\w-])["']?uses["']?\s*:\s*(.*?)\s*$""", path.read_text())
    return [line for line in found if not line.startswith("./")]


class ActionPinTests(unittest.TestCase):
    def test_every_action_of_others_is_named_by_its_commit_and_release(self):
        found = 0
        for path in FILES:
            for line in used(path):
                found += 1
                with self.subTest(file=str(path.relative_to(ROOT)), uses=line):
                    self.assertTrue(PIN.fullmatch(line), "not a full commit with its release, as `# v1.2.3`")
        self.assertGreater(found, 0)

    def test_a_commit_is_called_the_same_release_everywhere(self):
        releases = {}
        for path in FILES:
            for line in used(path):
                if PIN.fullmatch(line):
                    action, commit, release = re.split("@| # ", line)
                    releases.setdefault((*action.split("/")[:2], commit), set()).add(release)
        self.assertEqual({pin: names for pin, names in releases.items() if len(names) > 1}, {})

    def test_every_rust_toolchain_is_named(self):
        # By its commit the action has no default: a step that names none stops its job.
        for path in FILES:
            text = path.read_text()
            for step in re.split(r"(?m)^\s*- ", text):
                if f"uses: {RUST}@" in step:
                    with self.subTest(file=str(path.relative_to(ROOT))):
                        self.assertRegex(step, r"(?m)^\s+toolchain: \S+$")


if __name__ == "__main__":
    unittest.main()
