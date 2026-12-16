"""The plan job's actionlint step (#5526): a pull request's head that predates a listed workflow still plans, while on
main or a merge a listed workflow that is gone fails, named."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest

from test_cli_e2e_workflow import jobs
from test_pr_e2e_jobs import step

ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".github/workflows/ci.yml"
NAME = "Validate the integration workflows"
PIN = ["run", "github.com/rhysd/actionlint/cmd/actionlint@v1.7.12"]


def lint_step():
    return step(jobs(CI.read_text())["plan"], NAME)


def lint_script():
    """The step's `|` script, dedented, as the runner's shell gets it."""
    return textwrap.dedent(re.search(r"(?m)^        run: \|\n((?:          .*\n|\n)+)", lint_step()).group(1))


def listed():
    """The workflows the step lists, in its order."""
    return re.findall(r"\.github/workflows/[\w.-]+\.yml", lint_script())


def runner_shell():
    """With no shell named in ci.yml's or the plan job's `defaults`, GitHub runs `bash -e`, without pipefail."""
    text = CI.read_text()
    scope = text.split("\njobs:\n", 1)[0] + jobs(text)["plan"]
    if re.search(r"(?m)^( *)defaults:\n\1  run:\n\1    shell: bash$", scope):
        return ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c"]
    return ["bash", "-e", "-c"]


class ActionlintListTests(unittest.TestCase):
    def lint(self, event, absent=()):
        """Runs the step in a checkout holding every listed workflow but `absent`, with a `go` that records its
        arguments; returns the result and those arguments (None when `go` never ran)."""
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder) / "work"
            (work / ".github/workflows").mkdir(parents=True)
            for workflow in listed():
                if workflow not in absent:
                    (work / workflow).write_text("name: x\n")
            bin_dir = Path(folder) / "bin"
            bin_dir.mkdir()
            args = Path(folder) / "go-args"
            go = bin_dir / "go"
            go.write_text('#!/bin/sh\nprintf \'%s\\n\' "$@" > "$GO_ARGS"\n')
            go.chmod(0o755)
            env = {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "EVENT": event, "GO_ARGS": str(args),
                   "GOTOOLCHAIN": "go1.26.8"}
            out = subprocess.run([*runner_shell(), lint_script()], cwd=work, env=env, capture_output=True, text=True)
            return out, args.read_text().splitlines() if args.exists() else None

    def test_a_pull_requests_head_that_predates_a_listed_workflow_lints_the_rest(self):
        newest = listed()[-1]
        out, args = self.lint("pull_request", absent=[newest])
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(args, PIN + [w for w in listed() if w != newest])

    def test_on_main_or_a_merge_a_missing_listed_workflow_fails_named(self):
        newest = listed()[-1]
        for event in ("merge_group", "workflow_dispatch", "workflow_call"):
            with self.subTest(event=event):
                out, _ = self.lint(event, absent=[newest])
                self.assertNotEqual(out.returncode, 0)
                self.assertIn(newest, out.stderr)

    def test_every_listed_workflow_present_is_linted_in_order(self):
        for event in ("pull_request", "merge_group", "workflow_dispatch"):
            with self.subTest(event=event):
                out, args = self.lint(event)
                self.assertEqual(out.returncode, 0, out.stderr)
                self.assertEqual(args, PIN + listed())

    def test_every_listed_workflow_exists_on_main(self):
        self.assertGreater(len(listed()), 1)
        self.assertEqual(len(listed()), len(set(listed())))
        for workflow in listed():
            with self.subTest(workflow=workflow):
                self.assertTrue((ROOT / workflow).is_file())

    def test_the_event_and_the_pinned_toolchain_reach_the_script_through_env(self):
        block = lint_step()
        self.assertIn("          GOTOOLCHAIN: go1.26.8\n", block)
        self.assertIn("          EVENT: ${{ github.event_name }}\n", block)
        self.assertNotIn("${{", lint_script())


if __name__ == "__main__":
    unittest.main()
