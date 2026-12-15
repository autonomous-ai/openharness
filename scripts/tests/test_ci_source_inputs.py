import importlib.util
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location("ci_inputs", Path(__file__).resolve().parents[1] / "ci-source-inputs.py")
inputs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inputs)


class SourceInputTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in (".github/workflows/ci.yml", "scripts/check.py", "desktop/scripts/upload.sh",
                     "desktop/lib/main.dart", "desktop/test/app_test.dart", "cli/main.ts", "backend/.gitignore",
                     "backend/scripts/release-be.sh", "docs/guide.md",
                     "tests/fixtures/layout.json", "daemons/frames.json", "store/catalog.json", "docs/images/poster.png",
                     "device-app/src-tauri/tauri.conf.json",
                     "device-app/src-tauri/src/lib.rs"):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("fixture\n")
        (self.root / "backend/.gitignore").write_text("*.log\n")  # its own blob, never in the sparse checkout
        self.git("init", "-q")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "source")
        self.sha = self.git("rev-parse", "HEAD")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, stderr=subprocess.PIPE, text=True).strip()

    def sparse(self, paths):
        subprocess.run(["git", "sparse-checkout", "set", "--no-cone", "--stdin"], cwd=self.root,
                       input="\n".join("/" + path for path in paths) + "\n", text=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)

    def test_process_checkout_removes_unrelated_source_but_keeps_every_declared_input(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["process"])
        inputs.verify_checkout(self.root, "process")
        self.assertTrue((self.root / "desktop/scripts/upload.sh").exists())
        self.assertTrue((self.root / "device-app/src-tauri/tauri.conf.json").exists())
        # Only the Tauri config: the app's source is no process input.
        self.assertFalse((self.root / "device-app/src-tauri/src/lib.rs").exists())
        self.assertFalse((self.root / "desktop/lib/main.dart").exists())
        self.assertFalse((self.root / "cli/main.ts").exists())
        self.assertFalse((self.root / "docs/guide.md").exists())

    def test_desktop_checkout_and_aggregate_subset_are_bounded_by_the_same_contract(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["desktop"])
        inputs.verify_checkout(self.root, "desktop")
        self.assertTrue((self.root / "desktop/lib/main.dart").exists())
        for path in ("cli/main.ts", "tests/fixtures/layout.json", "daemons/frames.json", "store/catalog.json", "docs/images/poster.png",
                     "device-app/src-tauri/tauri.conf.json"):
            self.assertTrue((self.root / path).exists(), path)
        self.assertFalse((self.root / "device-app/src-tauri/src/lib.rs").exists())
        self.sparse(["scripts/", "desktop/test/"])
        inputs.verify_checkout(self.root, "desktop", subset=True)
        with self.assertRaisesRegex(ValueError, "complete declared"):
            inputs.verify_checkout(self.root, "desktop")

    def test_full_wildcard_or_expanded_checkout_cannot_claim_a_narrow_scope(self):
        with self.assertRaises((ValueError, subprocess.CalledProcessError)):
            inputs.verify_checkout(self.root, "process")
        for paths in ([*inputs.ci.SOURCE_INPUTS["process"], "cli/"], ["*"]):
            self.sparse(paths)
            with self.assertRaises(ValueError):
                inputs.verify_checkout(self.root, "process")

    def test_checkout_actions_default_non_cone_mode_is_supported(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["process"])
        self.git("config", "--worktree", "--unset", "core.sparseCheckoutCone")
        inputs.verify_checkout(self.root, "process")
        self.git("config", "--worktree", "core.sparseCheckoutCone", "true")
        with self.assertRaisesRegex(ValueError, "non-cone"):
            inputs.verify_checkout(self.root, "process")

    def test_populated_undeclared_file_and_dirty_source_are_rejected(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["process"])
        path = self.root / "cli/main.ts"
        path.parent.mkdir(parents=True)
        path.write_text("fixture\n")
        with self.assertRaisesRegex(ValueError, "undeclared tracked"):
            inputs.verify_checkout(self.root, "process")
        path.unlink()
        (self.root / "scripts/check.py").write_text("dirty\n")
        with self.assertRaisesRegex(ValueError, "clean"):
            inputs.verify_checkout(self.root, "process")

    def blobless_sparse_clone(self):
        # CI's process checkout: sparse, depth 1 and --filter=blob:none, so blobs
        # outside the sparse patterns (backend/.gitignore here) are never fetched.
        self.git("config", "uploadpack.allowFilter", "true")
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        clone = Path(outside.name) / "clone"
        subprocess.run(["git", "clone", "-q", "--filter=blob:none", "--no-checkout", "--depth=1",
                        self.root.as_uri(), str(clone)], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        subprocess.run(["git", "config", "core.sparseCheckout", "true"], cwd=clone, check=True)
        (clone / ".git/info/sparse-checkout").write_text(
            "".join("/" + path + "\n" for path in inputs.ci.SOURCE_INPUTS["process"]))
        subprocess.run(["git", "checkout", "-q", "--force", self.sha], cwd=clone, check=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        # Any lazy fetch from here on fails, as a slow GitHub fetch would time out.
        subprocess.run(["git", "remote", "set-url", "origin", (Path(outside.name) / "gone").as_uri()],
                       cwd=clone, check=True)
        return clone

    def test_blobless_sparse_checkout_is_verified_without_fetching_blobs(self):
        clone = self.blobless_sparse_clone()
        self.assertTrue((clone / "backend/scripts/release-be.sh").exists())
        self.assertFalse((clone / "backend/.gitignore").exists())
        inputs.verify_checkout(clone, "process")
        (clone / "scripts/check.py").write_text("dirty\n")
        with self.assertRaisesRegex(ValueError, "clean"):
            inputs.verify_checkout(clone, "process")

    def test_every_git_call_has_a_timeout(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["process"])
        real, timeouts = subprocess.check_output, []
        def recording(cmd, *args, **kwargs):
            if cmd[0] == "git":
                timeouts.append((cmd[1], kwargs.get("timeout")))
            return real(cmd, *args, **kwargs)
        with mock.patch.object(inputs.subprocess, "check_output", side_effect=recording):
            inputs.verify_checkout(self.root, "process")
        self.assertIn("status", [name for name, _ in timeouts])
        for name, timeout in timeouts:
            self.assertIsNotNone(timeout, name)

    def test_a_hung_git_still_fails_the_check(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["process"])
        real = subprocess.check_output
        def hung_status(cmd, *args, **kwargs):
            if cmd[:2] == ["git", "status"]:
                raise subprocess.TimeoutExpired(cmd, kwargs["timeout"])
            return real(cmd, *args, **kwargs)
        with mock.patch.object(inputs.subprocess, "check_output", side_effect=hung_status):
            with self.assertRaises(subprocess.TimeoutExpired):
                inputs.verify_checkout(self.root, "process")

    def test_capture_binds_git_objects_to_the_real_source_run_and_attempt(self):
        self.sparse(inputs.ci.SOURCE_INPUTS["process"])
        with mock.patch.dict(os.environ, GITHUB_SHA=self.sha, CI_SOURCE_SHA=self.sha,
                             GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="2"):
            result = inputs.capture(self.root)
            self.assertEqual(result["source_sha"], self.sha)
            self.assertEqual(result["run_attempt"], 2)
            self.assertEqual(set(result["scopes"]), {"process", "desktop"})
            self.assertEqual(result["scopes"]["desktop"], inputs.ci.input_snapshot(self.root, self.sha, "desktop"))
            with mock.patch.dict(os.environ, CI_SOURCE_SHA="b" * 40):
                with self.assertRaisesRegex(ValueError, "differs from the CI source"):
                    inputs.capture(self.root)
                with mock.patch.dict(os.environ, GITHUB_SHA="b" * 40, CI_SOURCE_SHA=self.sha):
                    self.assertEqual(inputs.capture(self.root)["source_sha"], self.sha)

REPOSITORY = Path(__file__).resolve().parents[2]
DECLARED_STEP = "Read the head's declared process inputs"


def declared_parser():
    """The parser process-checks runs on the head's scripts/record-ci-validation.py: the heredoc of its step in ci.yml,
    the workflow's own code, never the head's."""
    lines = (REPOSITORY / ".github/workflows/ci.yml").read_text().split("\n")
    start = next(index for index, line in enumerate(lines) if line.strip() == f"- name: {DECLARED_STEP}")
    begin = next(index for index in range(start, len(lines)) if lines[index].rstrip().endswith("<<'PY'"))
    end = next(index for index in range(begin + 1, len(lines)) if lines[index].strip() == "PY")
    body = lines[begin + 1:end]
    indent = min(len(line) - len(line.lstrip()) for line in body if line.strip())
    return "\n".join(line[indent:] for line in body) + "\n"


class DeclaredInputsTests(unittest.TestCase):
    """process-checks checks out the inputs the head itself declares (#5424): a head from before a widened checkout
    declares less and gets less, so main widening its inputs never fails an open PR. The declaration is read as data,
    by the workflow's own parser: never imported or run, and bounded."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def parse(self, source, scope="process"):
        declaration = self.root / "record-ci-validation.py"
        declaration.write_text(source)
        return subprocess.run(["python3", "-I", "-", str(declaration), scope], input=declared_parser(), cwd=self.root,
                              capture_output=True, text=True, timeout=30)

    @staticmethod
    def output(paths):
        return "paths<<DECLARED_INPUTS\n" + "".join(f"/{path}\n" for path in paths) + "DECLARED_INPUTS\n"

    def test_the_checkout_is_the_heads_declaration_and_no_list_kept_by_hand(self):
        workflow = (REPOSITORY / ".github/workflows/ci.yml").read_text()
        job = re.search(r"\n  process-checks:\n(.*?)(?=\n  [\w-]+:\n)", workflow, re.S)[1]
        self.assertIn("sparse-checkout: ${{ steps.declared.outputs.paths }}", job)
        self.assertNotIn("/cli/scripts/release-cli.sh", job)
        result = subprocess.run(["python3", "-I", "-", str(REPOSITORY / "scripts/record-ci-validation.py"), "process"],
                                input=declared_parser(), capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, self.output(inputs.ci.SOURCE_INPUTS["process"]))

    def test_an_older_head_gets_what_it_declares(self):
        result = self.parse('SOURCE_INPUTS = {\n    "process": (".github/", "scripts/", "cli/scripts/release-cli.sh"),\n'
                            '    "desktop": (".github/", "desktop/"),\n}\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, self.output([".github/", "scripts/", "cli/scripts/release-cli.sh"]))

    def test_the_declaration_is_read_never_run(self):
        marker = self.root / "ran"
        result = self.parse(f'open({str(marker)!r}, "w").close()\nimport os\nos.system("touch {marker}")\n'
                            'SOURCE_INPUTS = {"process": (".github/", "scripts/")}\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(marker.exists())

    def test_anything_but_bounded_literal_in_repo_paths_is_refused(self):
        many = ", ".join(f'"scripts/f{index}.py"' for index in range(65))
        for source in ('SOURCE_INPUTS = {"process": tuple(["scripts/"])}\n',
                       'BASE = ("scripts/",)\nSOURCE_INPUTS = {"process": BASE + ("cli/",)}\n',
                       'SOURCE_INPUTS = {"desktop": ("desktop/",)}\n',
                       'SOURCE_INPUTS = {"process": ("scripts/",)}\nSOURCE_INPUTS = {"process": ("cli/",)}\n',
                       'SOURCE_INPUTS = {"process": ()}\n',
                       f'SOURCE_INPUTS = {{"process": ({many})}}\n',
                       'SOURCE_INPUTS = {"process": ("scripts/", "scripts/")}\n',
                       f'SOURCE_INPUTS = {{"process": ("{"a" * 201}",)}}\n',
                       *(f'SOURCE_INPUTS = {{"process": ({path!r},)}}\n' for path in (
                           "/etc/passwd", "../outside", "scripts/../../x", "./scripts", "scripts//x", "*", "scripts/*.py",
                           ".git/config", "scripts/.git/x", "a b", "scripts\\\\x", "scripts/\\n", "", "!scripts/")),
                       "not python (\n"):
            with self.subTest(source=source[:80]):
                result = self.parse(source)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertEqual(result.stdout, "")
                self.assertIn("error:", result.stderr)

    def test_a_declaration_over_its_size_bound_is_not_read(self):
        result = self.parse('SOURCE_INPUTS = {"process": ("scripts/",)}\n' + "#" * (1 << 20))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("larger than", result.stderr)

    def test_a_dot_segment_at_any_depth_passes_and_a_missing_declaration_is_named(self):
        result = self.parse('SOURCE_INPUTS = {"process": (".github/workflows/", "desktop/.config/x.json")}\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, self.output([".github/workflows/", "desktop/.config/x.json"]))
        missing = subprocess.run(["python3", "-I", "-", str(self.root / "absent.py"), "process"], input=declared_parser(),
                                 capture_output=True, text=True, timeout=30)
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("cannot be read", missing.stderr)
        self.assertNotIn("Traceback", missing.stderr)


if __name__ == "__main__":
    unittest.main()
