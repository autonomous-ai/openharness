import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "ci-health.py"
spec = importlib.util.spec_from_file_location("ci_health", SCRIPT)
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)

TRUST_RUNS = "actions/workflows/codex-hook-trust.yml/runs?event=schedule&status=completed&per_page=1"
E2E_RUNS = "actions/workflows/cli-e2e.yml/runs?branch=main&status=success&per_page=100"
RUN_7 = {"id": 7, "conclusion": "failure", "event": "schedule", "html_url": ".../runs/7",
         "updated_at": "2026-12-07T03:50:00Z"}
JOB = {"name": "Codex hook trust", "conclusion": "failure", "steps": [
    {"name": "Set up job", "conclusion": "success"},
    {"name": "Build the CLI at v0.7.27_cli", "conclusion": "success"}]}


class CodexHookTrustTests(unittest.TestCase):
    def run_health(self, trust_runs, jobs):
        self.asked = []
        answers = {"actions/runs?per_page=100": {"workflow_runs": []},
                   E2E_RUNS: {"workflow_runs": []},
                   TRUST_RUNS: {"total_count": len(trust_runs), "workflow_runs": trust_runs}}
        for run_id, run_jobs in jobs.items():
            answers[f"actions/runs/{run_id}/jobs?per_page=100"] = {"total_count": len(run_jobs), "jobs": run_jobs}

        def fake_api(path):
            self.asked.append(path)
            if path not in answers:
                self.fail(f"unexpected API path: {path}")
            return answers[path]

        with tempfile.TemporaryDirectory() as tmp:
            summary = Path(tmp, "summary.md")
            env = {"GITHUB_REPOSITORY": "owner/repo", "RUNNER_TEMP": tmp, "GITHUB_STEP_SUMMARY": str(summary)}
            with mock.patch.dict(os.environ, env), mock.patch.object(health, "api", fake_api), \
                    mock.patch("builtins.print"):
                health.main()
            self.summary = summary.read_text()
            return json.loads(Path(tmp, "ci-health.json").read_text())

    def test_reports_the_latest_completed_scheduled_run(self):
        report = self.run_health(trust_runs=[RUN_7], jobs={7: [JOB]})
        self.assertIn(TRUST_RUNS, self.asked)
        trust = report["last_codex_hook_trust"]
        self.assertEqual({k: trust[k] for k in ("url", "conclusion", "cli", "completed_at")},
                         {"url": ".../runs/7", "conclusion": "failure", "cli": "v0.7.27_cli",
                          "completed_at": "2026-12-07T03:50:00Z"})
        self.assertGreater(trust["age_minutes"], 0)
        self.assertIn("Last scheduled [Codex hook trust](.../runs/7): **failure**", self.summary)
        self.assertIn("CLI `v0.7.27_cli`", self.summary)

    def test_the_trust_jobs_result_not_the_runs(self):
        # The run failed on the sign-in pins' job (#5412); the hook trust itself passed.
        pins = {"name": "Engine sign-in pins", "conclusion": "failure", "steps": [
            {"name": "Build the CLI at v9.9.9_cli", "conclusion": "success"}]}
        report = self.run_health(trust_runs=[RUN_7], jobs={7: [pins, dict(JOB, conclusion="success")]})
        trust = report["last_codex_hook_trust"]
        self.assertEqual((trust["conclusion"], trust["cli"]), ("success", "v0.7.27_cli"))
        self.assertIn("Last scheduled [Codex hook trust](.../runs/7): **success**", self.summary)

    def test_shows_none_before_the_first_scheduled_run(self):
        # Only runs by hand exist: the scheduled query answers an empty list.
        report = self.run_health(trust_runs=[], jobs={})
        self.assertIn(TRUST_RUNS, self.asked)
        self.assertIsNone(report["last_codex_hook_trust"])
        self.assertIn("No scheduled Codex hook trust run yet.", self.summary)

    def test_a_run_that_never_built_the_cli_names_none(self):
        # Its build step skipped: GitHub may keep the name's raw expression.
        job = {"name": "Codex hook trust", "steps": [
            {"name": "Build the CLI at ${{ steps.ref.outputs.ref }}", "conclusion": "skipped"}]}
        report = self.run_health(trust_runs=[RUN_7], jobs={7: [job]})
        self.assertIsNone(report["last_codex_hook_trust"]["cli"])
        self.assertIn("CLI not recorded", self.summary)


if __name__ == "__main__":
    unittest.main()
