"""Harness's Node runtime is pinned in one place, the root .node-version (#5422). A workflow whose job checks out the
whole tree reads it (node-version-file); a file that cannot, or that another check reads (a sparse checkout, a composite
action's input, ci.yml's CLI_NODE_VERSION, a script's usage line, a doc's command), keeps a copy, and every copy is
listed here and held to the pin. A bump changes .node-version; this test names each copy it leaves behind."""
from pathlib import Path
import re
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PIN_FILE = ".node-version"
# [0-9], not \d, which also matches other scripts' digits.
PIN = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+\n")

# Workflows whose setup-node jobs check out the whole tree before setup-node: each reads the pin file, as many times as
# it sets up Node, and names the version nowhere but in a copy COPIES lists.
READ_THE_PIN = {
    ".github/workflows/codex-hook-trust.yml": 2,
    ".github/workflows/release-node-runtime-windows.yml": 1,
    ".github/workflows/release.yml": 3,
    ".github/workflows/windows-desktop.yml": 2,
    ".github/workflows/windows.yml": 2,
}
NODE_VERSION_LINE = re.compile(r"^\s*node-version\s*:", re.MULTILINE)
NODE_VERSION_FILE_LINE = re.compile(r"^\s*node-version-file: \.node-version$", re.MULTILINE)

# Every copy: (file, the pattern whose group 1 is the version, how many times it is there). The count fails a copy that
# moved or changed its form, which the pattern would otherwise just stop seeing.
COPIES = (
    # ci.yml's, which its jobs and test_ci_plan's CliNodeRangeTests read; the composite cli-e2e-setup's node-version
    # input; release-device.yml's sparse checkouts.
    (".github/workflows/ci.yml", r"^  CLI_NODE_VERSION: (\S+)$", 1),
    (".github/workflows/cli-e2e.yml", r"^  CLI_NODE_VERSION: (\S+)$", 1),
    (".github/workflows/cli-e2e-dial-hosts.yml", r"^  CLI_NODE_VERSION: (\S+)$", 1),
    (".github/workflows/release-device.yml", r"^\s+node-version: (\S+)$", 3),
    # The Windows runtime's publish input: a dispatch form's default cannot read a file.
    (".github/workflows/release-node-runtime-windows.yml", r"^        default: '([^']*)'$", 1),
    # The runtime publishers' usage lines.
    ("desktop/scripts/publish-managed-node-runtime.sh", r"publish-managed-node-runtime\.sh (\S+)$", 1),
    ("desktop/scripts/publish-managed-node-runtime.sh", r"<Node version, e\.g\. ([^>]+)>", 1),
    ("cli/scripts/publish-node-runtime-windows.sh", r"publish-node-runtime-windows\.sh (\S+)$", 1),
    ("cli/scripts/publish-node-runtime-windows.sh", r"<Node version, e\.g\. ([^>]+)>", 1),
    # The Windows CLI E2E's fake CDN, and the install manifest's example.
    ("cli/scripts/windows-cli-e2e/fake-cdn.sh", r"NODE_VERSION \(default ([^)]+)\)", 1),
    ("cli/scripts/windows-cli-e2e/fake-cdn.sh", r"\$\{NODE_VERSION:-([^}]+)\}", 1),
    ("cli/scripts/windows-install-manifest.mjs", r"--node-zip node-v(\S+)-win-arm64\.zip", 1),
    # The publish commands the release docs give.
    ("desktop/RELEASE.md", r"make upload-node-runtime ARGS=\"([^\"]+)\"", 3),
    ("desktop/README.md", r"make upload-node-runtime ARGS=\"([^\"]+)\"", 1),
    ("desktop/CLAUDE.md", r"make upload-node-runtime ARGS=([^\s`]+)", 1),
)


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


def pin_faults(root):
    """What breaks the one pin under root: [str], each naming its file and line."""
    pin_text = (root / PIN_FILE).read_text(encoding="utf-8")
    if not PIN.fullmatch(pin_text):
        return [f"{PIN_FILE}:1: must be X.Y.Z and a newline, not {pin_text!r}"]
    pin = pin_text.strip()
    faults = []
    for path, count in READ_THE_PIN.items():
        text = (root / path).read_text(encoding="utf-8")
        for match in NODE_VERSION_LINE.finditer(text):
            faults.append(f"{path}:{line_of(text, match.start())}: names a Node version; a full checkout reads "
                          f"node-version-file: {PIN_FILE}")
        found = len(NODE_VERSION_FILE_LINE.findall(text))
        if found != count:
            faults.append(f"{path}: node-version-file: {PIN_FILE} {found} times, not {count}")
        copies = {match.start(1) for copy, pattern, _ in COPIES if copy == path
                  for match in re.finditer(pattern, text, re.MULTILINE)}
        for match in re.finditer(rf"(?<![0-9.]){re.escape(pin)}(?![0-9])", text):
            if match.start() not in copies:
                faults.append(f"{path}:{line_of(text, match.start())}: names Node {pin}; a full checkout reads "
                              f"{PIN_FILE}")
    for path, pattern, count in COPIES:
        text = (root / path).read_text(encoding="utf-8")
        matches = list(re.finditer(pattern, text, re.MULTILINE))
        if len(matches) != count:
            faults.append(f"{path}: {pattern} {len(matches)} times, not {count}")
        for match in matches:
            if match[1] != pin:
                faults.append(f"{path}:{line_of(text, match.start())}: Node {match[1]}, not {PIN_FILE}'s {pin}")
    return faults


class NodePinTests(unittest.TestCase):
    def test_every_copy_is_the_pin(self):
        self.assertEqual(pin_faults(ROOT), [])


class PinFaultTests(unittest.TestCase):
    """pin_faults on a copy of the covered files, each changed the way a missed bump would change it."""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for path in {PIN_FILE, *READ_THE_PIN, *(path for path, _, _ in COPIES)}:
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / path, self.root / path)
        self.pin = (ROOT / PIN_FILE).read_text(encoding="utf-8").strip()
        self.assertEqual(pin_faults(self.root), [])

    def edit(self, path, old, new):
        text = (self.root / path).read_text(encoding="utf-8")
        self.assertIn(old, text)
        (self.root / path).write_text(text.replace(old, new, 1), encoding="utf-8")
        return line_of(text, text.index(old))

    def test_a_copy_left_behind_is_named_by_file_and_line(self):
        line = self.edit("desktop/RELEASE.md", f'ARGS="{self.pin}"', 'ARGS="1.2.3"')
        self.assertEqual(pin_faults(self.root), [f"desktop/RELEASE.md:{line}: Node 1.2.3, not {PIN_FILE}'s {self.pin}"])

    def test_a_full_checkout_that_names_a_version_fails(self):
        path = ".github/workflows/windows.yml"
        line = self.edit(path, f"node-version-file: {PIN_FILE}", "node-version: 1.2.3")
        self.assertEqual(pin_faults(self.root), [
            f"{path}:{line}: names a Node version; a full checkout reads node-version-file: {PIN_FILE}",
            f"{path}: node-version-file: {PIN_FILE} 1 times, not 2"])

    def test_a_full_checkout_that_names_the_version_elsewhere_fails(self):
        path = ".github/workflows/windows.yml"
        line = self.edit(path, "    env:\n", f"    env:\n      NODE_VERSION: v{self.pin}\n")
        self.assertEqual(pin_faults(self.root), [
            f"{path}:{line + 1}: names Node {self.pin}; a full checkout reads {PIN_FILE}"])

    def test_a_copy_that_changed_its_form_fails(self):
        self.edit("cli/scripts/windows-cli-e2e/fake-cdn.sh", f"NODE_VERSION:-{self.pin}}}", "NODE_VERSION-x}")
        self.assertEqual(pin_faults(self.root), [
            r"cli/scripts/windows-cli-e2e/fake-cdn.sh: \$\{NODE_VERSION:-([^}]+)\} 0 times, not 1"])

    def test_a_pin_file_of_another_form_fails(self):
        for text in (f"v{self.pin}\n", self.pin, f"{self.pin}\n\n", f" {self.pin}\n", "24.22\n", "２4.22.3\n"):
            with self.subTest(text=text):
                (self.root / PIN_FILE).write_text(text, encoding="utf-8")
                self.assertEqual(pin_faults(self.root), [f"{PIN_FILE}:1: must be X.Y.Z and a newline, not {text!r}"])


if __name__ == "__main__":
    unittest.main()
