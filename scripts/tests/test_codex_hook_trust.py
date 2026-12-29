"""The Codex hook trust workflow (#4853) and the script that turns its vitest result into each Codex version's verdict."""
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest

from test_cli_e2e_workflow import jobs, steps
from test_pr_e2e_jobs import step

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/codex-hook-trust-result.py"
WORKFLOW = ROOT / ".github/workflows/codex-hook-trust.yml"
CI = ROOT / ".github/workflows/ci.yml"

spec = importlib.util.spec_from_file_location("ci_health", ROOT / "scripts/ci-health.py")
ci_health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci_health)


def case(title, status, failure_messages=()):
    return {"title": title, "status": status, "failureMessages": list(failure_messages)}


def workflow_jobs():
    # The `on:` block's triggers sit at the same depth as jobs, so only the text under `jobs:` holds jobs.
    return jobs(WORKFLOW.read_text().split("\njobs:\n", 1)[-1])


def run_blocks(job):
    """Each `run:` script of a job, block or one line."""
    found = re.findall(r"(?m)^( +)run: (?:[|>]-?\n((?:\1 +.*\n|\n)*)|(.+)\n)", job)
    return [block or line for _, block, line in found]


def ref_script():
    """The `Pick the CLI under test` step's script, dedented, as the runner's bash gets it."""
    block = step(workflow_jobs()["trust"], "Pick the CLI under test")
    return textwrap.dedent(run_blocks(block)[0])


def runner_shell():
    """The shell GitHub runs the workflow's scripts with. With none named it is `bash -e`, without pipefail, so a
    pipeline takes its last command's exit; a workflow whose `defaults` name bash gets pipefail as well."""
    if re.search(r"(?m)^defaults:\n  run:\n    shell: bash$", WORKFLOW.read_text()):
        return ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c"]
    return ["bash", "-e", "-c"]


class ResultTests(unittest.TestCase):
    def result(self, cases, message=""):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / "result.json"
        path.write_text(json.dumps({
            "numTotalTests": len(cases),
            "numPassedTests": sum(1 for c in cases if c["status"] == "passed"),
            "testResults": [{"name": "/work/cli/e2e/codexHookTrust.e2e.ts", "message": message,
                             "assertionResults": cases}]}))
        return self.run_script(path)

    def run_script(self, path):
        return subprocess.run([sys.executable, "-I", str(SCRIPT), str(path), "--cli", "v0.7.27_cli"],
                              capture_output=True, text=True)

    def test_every_case_passed_is_green_and_names_each_version(self):
        out = self.result([case("0.172.0: codex-cli 0.172.0", "passed"), case("latest: codex-cli 0.174.0", "passed")])
        self.assertEqual(out.returncode, 0)
        self.assertIn("CLI under test: `v0.7.27_cli`", out.stdout)
        self.assertIn("| 0.172.0: codex-cli 0.172.0 | passed |", out.stdout)
        self.assertIn("| latest: codex-cli 0.174.0 | passed |", out.stdout)

    def test_a_failed_case_is_red_with_its_reasons(self):
        failed = case("latest: codex-cli 0.175.0", "failed",
                      ["Error: hooks need review · no Stop at the devices\n    at /work/cli/e2e/codexHookTrust.e2e.ts:1:1"])
        out = self.result([case("0.172.0: codex-cli 0.172.0", "passed"), failed])
        self.assertEqual(out.returncode, 1)
        self.assertIn("| latest: codex-cli 0.175.0 | failed: hooks need review · no Stop at the devices |", out.stdout)
        self.assertNotIn("codexHookTrust.e2e.ts:1:1", out.stdout)

    def test_a_skipped_case_fails(self):
        out = self.result([case("0.172.0: codex-cli 0.172.0", "passed"), case("latest: codex-cli 0.174.0", "skipped")])
        self.assertEqual(out.returncode, 1)
        self.assertIn("| latest: codex-cli 0.174.0 | skipped |", out.stdout)

    def test_no_case_fails(self):
        out = self.result([], message="SyntaxError: x\n    at /work/cli/e2e/codexHookTrust.e2e.ts:2:2")
        self.assertEqual(out.returncode, 1)
        self.assertIn("No case ran: SyntaxError: x", out.stdout)
        self.assertNotIn("codexHookTrust.e2e.ts:2:2", out.stdout)

    def test_no_result_file_fails(self):
        for content in (None, "{ not json"):
            with self.subTest(content=content), tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "result.json"
                if content is not None:
                    path.write_text(content)
                out = self.run_script(path)
                self.assertEqual(out.returncode, 1)
                self.assertIn("CLI under test: `v0.7.27_cli`", out.stdout)
                self.assertIn("No result: the check did not finish; see the run's log.", out.stdout)


class WorkflowTests(unittest.TestCase):
    def test_the_workflow_runs_by_hand_and_weekly_and_only_reads(self):
        text = WORKFLOW.read_text()
        for line in ("  workflow_dispatch:\n", "      cli_ref:\n", "    - cron: '41 3 * * 1'\n",
                     "permissions:\n  contents: read\n", "    runs-on: ubuntu-24.04\n"):
            self.assertIn(line, text)
        # The one weekly engine guard: the hook trust check, and the sign-in pins' check and its one issue writer
        # (#5412; test_sign_in_pins.py holds their fences). The trust job itself writes nothing.
        self.assertEqual(list(workflow_jobs()), ["trust", "sign-in-pins", "sign-in-pins-report"])
        self.assertNotRegex(workflow_jobs()["trust"], r"(?m)^\s+[a-z-]+: write$")
        self.assertRegex(workflow_jobs()["trust"], r"(?m)^    timeout-minutes: \d+$")
        for absent in ("secrets.", "gh pr", "git push", "pull_request"):
            self.assertNotIn(absent, text)
        # Only the report job writes, and only an issue.
        report = workflow_jobs()["sign-in-pins-report"]
        for absent in (": write", "gh issue"):
            self.assertNotIn(absent, text.replace(report, ""))

    def test_ci_health_reads_the_cli_from_the_build_steps_name(self):
        self.assertIn(f"      - name: {ci_health.CLI_STEP}${{{{ steps.ref.outputs.ref }}}}\n", WORKFLOW.read_text())

    def test_plan_lints_the_workflow(self):
        lint = step(jobs(CI.read_text())["plan"], "Validate the integration workflows")
        self.assertIn(".github/workflows/codex-hook-trust.yml", lint)

    def test_the_schedule_tests_the_newest_cli_release(self):
        block = step(workflow_jobs()["trust"], "Pick the CLI under test")
        for text in ("git ls-remote --tags --refs", "'v*_cli'", r"^v[0-9]+\.[0-9]+\.[0-9]+_cli$", "sort -V",
                     '>> "$GITHUB_OUTPUT"'):
            self.assertIn(text, block)
        tags = ["v0.7.9_cli", "v0.7.27_cli", "v0.7.3_cli", "v0.7.28_cli-rc", "v1.4.100", "v9.0.0_tui"]
        out, output = self.pick({"EVENT": "schedule", "CLI_REF": ""}, tags)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("ref=v0.7.27_cli\n", output)
        self.assertIn("own=false\n", output)
        # No release tag at all: red and named, never an empty ref.
        out, output = self.pick({"EVENT": "schedule", "CLI_REF": ""}, ["v1.4.100"])
        self.assertNotEqual(out.returncode, 0)
        self.assertIn("::error::", out.stdout)
        self.assertNotIn("ref=", output)

    def test_cli_ref_reaches_the_shell_only_through_env(self):
        trust = workflow_jobs()["trust"]
        runs = run_blocks(trust)
        self.assertTrue(runs)
        for run in runs:
            # Every value reaches a script through env, so no text of a person's can become shell.
            self.assertNotIn("${{", run)
        self.assertIn("          CLI_REF: ${{ inputs.cli_ref }}\n", step(trust, "Pick the CLI under test"))
        for bad in ("-x", "--upload-pack=touch", "a..b", "a b", "a;b", "v1$(id)", "a`id`", "a\nb"):
            with self.subTest(cli_ref=bad):
                out, output = self.pick({"EVENT": "workflow_dispatch", "CLI_REF": bad})
                self.assertNotEqual(out.returncode, 0)
                self.assertIn("::error::", out.stdout)
                self.assertNotIn("ref=", output)
        for good in ("v0.7.22_cli", "fix/codex-trust", "0123456789abcdef"):
            with self.subTest(cli_ref=good):
                out, output = self.pick({"EVENT": "workflow_dispatch", "CLI_REF": good})
                self.assertEqual(out.returncode, 0, out.stderr)
                self.assertEqual(output, f"ref={good}\nown=false\n")
        out, output = self.pick({"EVENT": "workflow_dispatch", "CLI_REF": ""})
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(output, "ref=main@0123456789\nown=true\n")

    def test_it_runs_the_check_with_no_network_and_keeps_the_evidence(self):
        trust = workflow_jobs()["trust"]
        self.assertIn('bash cli/e2e/codexHookTrust/run.sh docker "$GITHUB_WORKSPACE" "$RUNNER_TEMP/bundle" '
                      '"$RUNNER_TEMP/codex-hook-trust"', trust)
        result = step(trust, "Each Codex version's result")
        self.assertIn("        if: ${{ !cancelled() }}\n", result)
        self.assertRegex(result, r'scripts/codex-hook-trust-result\.py "\$RUNNER_TEMP/codex-hook-trust/result\.json"'
                                 r'.*\| tee -a "\$GITHUB_STEP_SUMMARY"')
        uploads = [s for s in steps(trust) if "uses: actions/upload-artifact@v4" in s]
        self.assertEqual(len(uploads), 1)
        for text in ("if: ${{ !cancelled() }}\n", "path: ${{ runner.temp }}/codex-hook-trust/\n",
                     "retention-days: 14\n"):
            self.assertIn(text, uploads[0])

    def test_a_run_with_no_verdict_fails_its_result_step(self):
        # A skipped case leaves vitest, and so the check's step, green: the result step alone turns it red, and only if
        # its script's exit survives the pipe into the summary.
        script = run_blocks(step(workflow_jobs()["trust"], "Each Codex version's result"))[0]
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / "codex-hook-trust"
            out.mkdir()
            (out / "result.json").write_text(json.dumps({
                "numTotalTests": 1, "numPassedTests": 0,
                "testResults": [{"assertionResults": [case("latest: codex-cli 0.174.0", "skipped")]}]}))
            summary = Path(folder) / "summary.md"
            run = subprocess.run([*runner_shell(), script], cwd=ROOT, capture_output=True, text=True,
                                 env={**os.environ, "RUNNER_TEMP": folder, "GITHUB_STEP_SUMMARY": str(summary),
                                      "REF": "v0.7.27_cli"})
            self.assertNotEqual(run.returncode, 0, run.stdout)
            self.assertIn("| latest: codex-cli 0.174.0 | skipped |", summary.read_text())

    def pick(self, env, tags=()):
        """Runs the ref step's script as the runner does, with a `git` that lists these tags; returns its output file."""
        with tempfile.TemporaryDirectory() as folder:
            bin_dir = Path(folder) / "bin"
            bin_dir.mkdir()
            listing = "".join(f"0123abcd\trefs/tags/{tag}\n" for tag in tags)
            git = bin_dir / "git"
            git.write_text(f"#!/bin/sh\nprintf '%s' '{listing}'\n")
            git.chmod(0o755)
            output = Path(folder) / "output"
            output.touch()
            out = subprocess.run(
                [*runner_shell(), ref_script()],
                capture_output=True, text=True,
                env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "GITHUB_OUTPUT": str(output),
                     "GITHUB_REF_NAME": "main", "GITHUB_SHA": "0123456789abcdef0123456789abcdef01234567", **env})
            return out, output.read_text()


if __name__ == "__main__":
    unittest.main()
