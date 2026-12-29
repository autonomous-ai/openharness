import importlib.util
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "ci-health.py"
spec = importlib.util.spec_from_file_location("ci_health", SCRIPT)
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)

NOW = datetime(2026, 12, 28, 5, 23, tzinfo=timezone.utc)
CI_FILE = """name: CI
jobs:
  plan:
    timeout-minutes: 5
  process-checks:
    timeout-minutes: 3
  linux-e2e:
    name: linux-e2e (${{ matrix.shard }})
    timeout-minutes: 45
  cli-tests:
    timeout-minutes: 10
  required:
    name: ${{ github.event_name == 'workflow_dispatch' && 'ci/by-hand' || 'ci/required' }}
"""
E2E_FILE = """name: CLI end to end
jobs:
  e2e:
    name: e2e (${{ matrix.shard }})
    timeout-minutes: 45
  e2e-macos:
    name: e2e (macOS)
    timeout-minutes: 35
"""
FILES = {"ci.yml": CI_FILE, "cli-e2e.yml": E2E_FILE}


class Fixed(datetime):
    """The clock at NOW, for main()."""

    @classmethod
    def now(cls, tz=None):
        return NOW


def at(minutes_ago):
    return health.iso(NOW - timedelta(minutes=minutes_ago))


def job(name, start, length, conclusion="success", wait=0.5, steps=()):
    """A job that waited [wait] minutes for a runner, started [start] minutes into its run and ran [length] minutes."""
    return dict(name=name, conclusion=conclusion, created_at=f"@{start - wait}", started_at=f"@{start}",
                completed_at=f"@{start + length}", steps=list(steps))


class Scene:
    """A week of fixed runs for both workflows, served the way the API pages them."""

    def __init__(self):
        self.runs = {"ci.yml": [], "cli-e2e.yml": []}
        self.jobs = {}
        self.trust = [dict(id=9000, updated_at=at(60 * 24 * 3))]
        self.trust_jobs = [dict(name="Codex hook trust", conclusion="success", steps=[
            dict(name="Build the CLI at v0.7.90_cli", conclusion="success")])]
        self.nightly = [dict(event="schedule", updated_at=at(60 * 24))]
        self.issues, self.comments, self.writes, self.asked = [], [], [], []
        self.next_id = 1

    def run(self, workflow, days_ago, length, conclusion="success", jobs=None, attempt=1):
        run_id = self.next_id
        self.next_id += 1
        created = NOW - timedelta(days=days_ago)
        self.runs[workflow].append(dict(id=run_id, conclusion=conclusion, run_attempt=attempt, created_at=health.iso(created),
                                        run_started_at=health.iso(created), updated_at=health.iso(created + timedelta(minutes=length))))
        # Job times are minutes from the run's start.
        self.jobs[run_id] = [dict(j, **{k: health.iso(created + timedelta(minutes=float(j[k][1:])))
                                         for k in ("created_at", "started_at", "completed_at")}) for j in (jobs or [])]
        return run_id

    def week(self, workflow, n, length, days_ago=1.0, **kwargs):
        for k in range(n):
            self.run(workflow, days_ago + k * 0.01, length, **kwargs)

    def get(self, path):
        self.asked.append(path)
        listed = re.match(r"actions/workflows/([a-z0-9.-]+)/runs\?created=([^.]+)\.\.([^&]+)&per_page=100&page=(\d+)(&status=(\w+))?$", path)
        if listed:
            workflow, start, end, page, status = listed.group(1), *map(health.stamp, listed.group(2, 3)), int(listed.group(4)), listed.group(6)
            runs = [r for r in self.runs[workflow] if start <= health.stamp(r["created_at"]) <= end
                    and (status is None or r["conclusion"] == status)]
            runs.sort(key=lambda r: r["created_at"], reverse=True)
            return dict(total_count=len(runs), workflow_runs=runs[(page - 1) * 100:page * 100])
        jobs = re.match(r"actions/runs/(\d+)/jobs\?per_page=100(&page=(\d+))?$", path)
        if jobs:
            run_id, page = int(jobs.group(1)), int(jobs.group(3) or 1)
            listed = self.trust_jobs if run_id == 9000 else self.jobs[run_id]
            return dict(total_count=len(listed), jobs=listed[(page - 1) * 100:page * 100])
        if path.startswith("actions/workflows/codex-hook-trust.yml/runs"):
            return dict(workflow_runs=self.trust)
        if path.startswith("actions/workflows/cli-e2e.yml/runs?branch=main"):
            return dict(workflow_runs=self.nightly)
        if path.startswith("issues?state=open"):
            return self.issues
        if re.match(r"issues/\d+/comments\?since=", path):
            return self.comments
        raise AssertionError(f"unexpected read: {path}")

    def write(self, method, path, fields):
        self.writes.append((method, path, dict(fields)))
        if path == "issues":
            return dict(number=77)
        return dict(id=1)

    def steady(self, ci=20.0, e2e=30.0):
        """Two ordinary weeks: nothing got worse."""
        for workflow, length in (("ci.yml", ci), ("cli-e2e.yml", e2e)):
            self.week(workflow, 12, length, days_ago=1.0)
            self.week(workflow, 12, length, days_ago=8.0)


class Run(unittest.TestCase):
    def report(self, scene):
        reads = health.Reads("owner/repo")
        reads.count = 0
        with mock.patch.object(health.Reads, "_gh", staticmethod(lambda args: self.fail(f"gh called: {args}"))), \
                mock.patch.object(reads, "get", lambda path: (setattr(reads, "count", reads.count + 1), scene.get(path))[1]):
            return health.report(reads, NOW, FILES), reads

    def checks(self, scene):
        return [(f["check"], f["where"]) for _, f in self.report(scene)[0]["findings"]]


class RunTime(Run):
    def test_a_median_just_over_a_quarter_up_is_reported_and_one_at_it_is_not(self):
        at_limit, over = Scene(), Scene()
        for scene, length in ((at_limit, 25.0), (over, 25.1)):
            scene.week("ci.yml", 12, length, days_ago=1.0)
            scene.week("ci.yml", 12, 20.0, days_ago=8.0)
            scene.week("cli-e2e.yml", 12, 30.0, days_ago=1.0)
            scene.week("cli-e2e.yml", 12, 30.0, days_ago=8.0)
        self.assertEqual(self.checks(at_limit), [])
        self.assertIn(("Median, passing runs", "whole run"), self.checks(over))

    def test_the_90th_percentile_alone(self):
        scene = Scene()
        scene.steady()
        # Two slow runs of twelve lift the 90th percentile, not the median.
        scene.week("ci.yml", 2, 30.0, days_ago=2.0)
        found = self.checks(scene)
        self.assertIn(("90th percentile, passing runs", "whole run"), found)
        self.assertNotIn(("Median, passing runs", "whole run"), found)

    def test_nine_passing_runs_are_no_verdict_and_ten_are(self):
        nine, ten = Scene(), Scene()
        for scene, n in ((nine, 9), (ten, 10)):
            scene.week("ci.yml", n, 40.0, days_ago=1.0)
            scene.week("ci.yml", 12, 20.0, days_ago=8.0)
            scene.week("cli-e2e.yml", 12, 30.0, days_ago=1.0)
            scene.week("cli-e2e.yml", 12, 30.0, days_ago=8.0)
        result, _ = self.report(nine)
        self.assertEqual(result["findings"], [])
        self.assertIn("CI: no verdict on run time, 9 passing runs in a week (needs 10).", result["text"])
        self.assertIn(("Median, passing runs", "whole run"), self.checks(ten))

    def test_a_rerun_and_a_red_run_are_not_timed(self):
        scene = Scene()
        scene.steady()
        scene.week("ci.yml", 12, 90.0, days_ago=2.0, attempt=2)
        scene.week("ci.yml", 12, 90.0, days_ago=2.0, conclusion="failure")
        self.assertEqual(self.checks(scene), [])


class Shards(Run):
    def shards(self, spread, runs=5):
        scene = Scene()
        scene.steady()
        for k in range(runs):
            scene.run("cli-e2e.yml", 0.5 + k * 0.01, 30.0, jobs=[job("e2e (1)", 1, 10.0), job("e2e (2)", 1, 10.0 + spread),
                                                               job("e2e (macOS)", 1, 2.0)])
        return scene

    def test_a_spread_just_over_five_minutes_is_reported_and_one_at_it_is_not(self):
        self.assertNotIn(("Shard spread", "e2e"), self.checks(self.shards(5.0)))
        self.assertIn(("Shard spread", "e2e"), self.checks(self.shards(5.1)))

    def test_four_runs_are_too_few(self):
        self.assertNotIn(("Shard spread", "e2e"), self.checks(self.shards(9.0, runs=4)))

    def test_a_suite_this_repository_does_not_have_is_not_named(self):
        scene = Scene()
        scene.steady()
        for k in range(5):
            scene.run("cli-e2e.yml", 0.5 + k * 0.01, 30.0, jobs=[job("see my site (1)", 1, 1.0), job("see my site (2)", 1, 20.0)])
        self.assertEqual(self.checks(scene), [])

    def test_a_suite_is_named_by_its_job_alone(self):
        # A pull request's run names its jobs as it likes: none of its words reach the issue, a bare www. that GitHub links
        # among them.
        scene = Scene()
        scene.steady()
        for k in range(5):
            scene.run("cli-e2e.yml", 0.5 + k * 0.01, 30.0, jobs=[job("e2e (www.evil.example/a, 1)", 1, 10.0),
                                                               job("e2e (www.evil.example/a, 2)", 1, 19.0)])
        result, _ = self.report(scene)
        self.assertIn(("Shard spread", "e2e"), [(f["check"], f["where"]) for _, f in result["findings"]])
        self.assertNotIn("www", result["text"])
        self.assertNotIn("evil", json.dumps(result))

    def test_a_job_named_by_hand_is_no_shard(self):
        self.assertEqual(health.suite_of("e2e (macOS)"), None)
        self.assertEqual(health.suite_of("desktop-tests (linux, 2)"), "desktop-tests (linux)")


class Limits(Run):
    def limited(self, length, conclusion="success", run_conclusion="success"):
        scene = Scene()
        scene.steady()
        scene.run("ci.yml", 0.5, 50.0, conclusion=run_conclusion, jobs=[job("linux-e2e (1)", 1, length, conclusion=conclusion)])
        return scene

    def test_more_than_80_percent_of_the_limit_is_reported_and_80_is_not(self):
        self.assertNotIn(("Time limit", "linux-e2e"), self.checks(self.limited(36.0)))
        self.assertIn(("Time limit", "linux-e2e"), self.checks(self.limited(36.5)))

    def test_a_job_cut_at_its_limit(self):
        found = self.checks(self.limited(44.6, conclusion="cancelled", run_conclusion="failure"))
        self.assertIn(("Cut by its time limit", "linux-e2e"), found)
        # Stopped well before its limit: cancelled by hand, not cut.
        found = self.checks(self.limited(44.4, conclusion="cancelled", run_conclusion="failure"))
        self.assertNotIn(("Cut by its time limit", "linux-e2e"), found)

    def test_a_written_name_takes_its_own_limit(self):
        limits = health.limits(E2E_FILE)
        self.assertEqual((limits["e2e"], limits["e2e (macOS)"]), (45, 35))


class Waits(Run):
    def waited(self, minutes):
        scene = Scene()
        scene.steady()
        scene.run("ci.yml", 0.5, 20.0, jobs=[job(f"cli-tests ({k})", 15, 2.0, wait=minutes) for k in range(10)])
        return scene

    def test_a_90th_percentile_wait_over_ten_minutes(self):
        self.assertNotIn(("Wait for a runner, 90th percentile", "all jobs"), self.checks(self.waited(10.0)))
        self.assertIn(("Wait for a runner, 90th percentile", "all jobs"), self.checks(self.waited(10.1)))


class RedRuns(Run):
    def test_three_groups(self):
        scene = Scene()
        scene.steady()
        draft = [job("plan", 0, 1), job("process-checks", 1, 1), job("cli-tests", 0, 0, conclusion="skipped"),
                 job("ci/required", 2, 0.1, conclusion="failure")]
        receipt = [job("plan", 0, 1), job("process-checks", 1, 1, conclusion="failure", steps=[
            dict(name="Require local validation receipts for mapped paths", conclusion="failure")]),
            job("ci/required", 2, 0.1, conclusion="failure")]
        real = [job("plan", 0, 1), job("process-checks", 1, 1), job("cli-tests (1)", 2, 3, conclusion="failure"),
                job("ci/required", 5, 0.1, conclusion="failure")]
        for jobs in (draft, draft, receipt, real):
            scene.run("ci.yml", 0.5, 5.0, conclusion="failure", jobs=jobs)
        result, _ = self.report(scene)
        self.assertEqual(result["measured"][0]["red_groups"], {"draft": 2, "receipt only": 1, "real failure": 1})
        self.assertEqual(result["findings"], [])
        self.assertIn("CI: 16 runs, 4 red (4 read: draft 2 · receipt only 1 · real failure 1).", result["text"])


class CheckoutsAgain(Run):
    def test_second_tries_are_counted_in_passing_and_red_runs_and_a_skipped_one_is_not(self):
        scene = Scene()
        scene.steady()
        tried = [dict(name="Check out", conclusion="success"), dict(name="Check out again", conclusion="success")]
        skipped = [dict(name="Check out", conclusion="success"), dict(name="Check out again", conclusion="skipped")]
        failed = [dict(name="Check out again", conclusion="failure")]
        scene.run("ci.yml", 1.0, 20.0, jobs=[job("cli-tests (1)", 0, 5, steps=tried), job("cli-tests (2)", 0, 5, steps=skipped)])
        scene.run("ci.yml", 1.0, 20.0, conclusion="failure", jobs=[job("plan", 0, 1, conclusion="failure", steps=failed)])
        text = self.report(scene)[0]["text"]
        self.assertIn("CI: 2 checkouts tried again in the 14 runs read.", text)
        self.assertIn("CLI end to end: 0 checkouts tried again in the 12 runs read.", text)


class KeptFromToday(Run):
    def test_a_red_trust_run_is_reported(self):
        scene = Scene()
        scene.steady()
        scene.trust_jobs[0]["conclusion"] = "failure"
        result, _ = self.report(scene)
        self.assertIn(("Last scheduled run", "Codex hook trust"), [(f["check"], f["where"]) for _, f in result["findings"]])
        self.assertIn("Codex hook trust: failure, 3 days ago, CLI v0.7.90_cli.", result["text"])

    def test_no_passing_nightly_in_seven_days(self):
        stale, none = Scene(), Scene()
        for scene in (stale, none):
            scene.steady()
        stale.nightly = [dict(event="schedule", updated_at=at(60 * 24 * 7.5))]
        none.nightly = [dict(event="pull_request", updated_at=at(60))]
        self.assertIn(("Last passing nightly on main", "main"), self.checks(stale))
        self.assertIn(("Last passing nightly on main", "main"), self.checks(none))
        quiet = Scene()
        quiet.steady()
        self.assertEqual(self.checks(quiet), [])


class Bound(Run):
    def test_a_run_of_over_200_jobs_is_skipped_and_counted(self):
        scene = Scene()
        scene.steady()
        scene.run("ci.yml", 0.2, 20.0, jobs=[job(f"j{n}", 1, 1.0) for n in range(201)])
        result, _ = self.report(scene)
        self.assertIn("CI: 1 run of over 200 jobs not read.", result["text"])
        self.assertEqual(result["findings"], [])

    def test_past_the_read_bound_the_run_ends_red(self):
        scene = Scene()
        scene.steady()
        reads = health.Reads("owner/repo")
        with mock.patch.object(health.Reads, "_gh", staticmethod(lambda args: scene.get(args[1].split("repos/owner/repo/")[1]))), \
                mock.patch.object(health, "READ_BOUND", 5):
            with self.assertRaisesRegex(RuntimeError, "read bound passed: 5 GETs"):
                health.report(reads, NOW, FILES)

    def test_a_week_stays_inside_the_bound(self):
        scene = Scene()
        for workflow, n in (("ci.yml", 900), ("cli-e2e.yml", 65)):
            for k in range(n):
                scene.run(workflow, 0.1 + k * 0.0069, 20.0, conclusion="failure" if k % 2 else "success",
                          jobs=[job("plan", 0, 1)])
            scene.week(workflow, 400, 20.0, days_ago=8.0)
        _, reads = self.report(scene)
        self.assertLessEqual(reads.count, health.READ_BOUND)
        self.assertGreater(reads.count, 150)


class Writing(unittest.TestCase):
    def published(self, scene):
        reads = health.Reads("owner/repo")
        with mock.patch.object(reads, "get", scene.get), mock.patch.object(reads, "write", scene.write):
            return health.publish(reads, NOW, "the table\n")

    def test_opens_one_issue_with_the_proposal_label(self):
        scene = Scene()
        self.assertEqual(self.published(scene), dict(action="opened", issue=77))
        (method, path, fields), = scene.writes
        self.assertEqual((method, path, fields["labels[]"]), ("POST", "issues", "proposal"))
        self.assertIn(health.MARKER, fields["body"])
        self.assertIn("week:2026-W53", fields["body"])
        self.assertNotIn("approved", json.dumps(fields))

    def test_adds_once_a_week_to_the_open_one(self):
        scene = Scene()
        scene.issues = [dict(number=5, user=dict(login="github-actions[bot]"),
                             body=f"{health.MARKER}\n<!-- ci-weekly-report week:2026-W52 -->")]
        self.assertEqual(self.published(scene), dict(action="added", issue=5))
        self.assertEqual([(m, p) for m, p, _ in scene.writes], [("POST", "issues/5/comments")])
        # A rerun of the same week finds its comment and writes nothing.
        scene.comments = [dict(user=dict(login="github-actions[bot]"), body=scene.writes[0][2]["body"])]
        scene.writes = []
        self.assertEqual(self.published(scene)["action"], "none, this week is written")
        self.assertEqual(scene.writes, [])

    def test_a_comment_by_someone_else_is_not_this_weeks(self):
        scene = Scene()
        scene.issues = [dict(number=5, user=dict(login="github-actions[bot]"),
                             body=f"{health.MARKER}\n<!-- ci-weekly-report week:2026-W52 -->")]
        scene.comments = [dict(user=dict(login="someone"), body="<!-- ci-weekly-report week:2026-W53 -->")]
        self.assertEqual(self.published(scene), dict(action="added", issue=5))

    def test_a_write_goes_once(self):
        # GitHub may have written one that timed out: a rerun finds it, a retry would write it twice.
        calls = []
        def run(args, **_):
            calls.append(args)
            raise health.subprocess.TimeoutExpired(args, 30)
        reads = health.Reads("owner/repo")
        with mock.patch.object(health.subprocess, "run", run), mock.patch.object(health.time, "sleep", lambda s: None):
            with self.assertRaises(health.subprocess.TimeoutExpired):
                reads.write("POST", "issues/5/comments", [("body", "x")])
            self.assertEqual(len(calls), 1)
            with self.assertRaises(health.subprocess.TimeoutExpired):
                reads.get("issues?state=open")
            self.assertEqual(len(calls), 4)

    def test_another_open_proposal_is_not_it(self):
        scene = Scene()
        scene.issues = [dict(number=6, user=dict(login="github-actions[bot]"), body="another proposal"),
                        dict(number=7, user=dict(login="someone"), body=health.MARKER),
                        dict(number=8, user=dict(login="github-actions[bot]"), pull_request={}, body=health.MARKER)]
        self.assertEqual(self.published(scene)["action"], "opened")


class Main(unittest.TestCase):
    def run_main(self, scene):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp, "repo", ".github/workflows")
            root.mkdir(parents=True)
            for name, text in FILES.items():
                (root / name).write_text(text)
            env = {"GITHUB_REPOSITORY": "owner/repo", "RUNNER_TEMP": tmp, "GITHUB_STEP_SUMMARY": str(Path(tmp, "summary.md")),
                   "GITHUB_WORKSPACE": str(Path(tmp, "repo"))}
            with mock.patch.dict(os.environ, env), mock.patch.object(health.Reads, "get", lambda self, p: scene.get(p)), \
                    mock.patch.object(health.Reads, "write", lambda self, m, p, f: scene.write(m, p, f)), \
                    mock.patch.object(health, "datetime", Fixed), mock.patch("builtins.print"):
                health.main()
            return json.loads(Path(tmp, "ci-health.json").read_text()), Path(tmp, "summary.md").read_text()

    def test_a_quiet_week_writes_nothing(self):
        scene = Scene()
        scene.steady()
        report, summary = self.run_main(scene)
        self.assertEqual(scene.writes, [])
        self.assertEqual(report["published"], dict(action="none, a quiet week"))
        self.assertIn("nothing got worse", summary)
        self.assertFalse(any(p.startswith("issues") for p in scene.asked))

    def test_a_slower_week_opens_the_issue(self):
        scene = Scene()
        scene.week("ci.yml", 12, 30.0, days_ago=1.0)
        scene.week("ci.yml", 12, 20.0, days_ago=8.0)
        scene.week("cli-e2e.yml", 12, 30.0, days_ago=1.0)
        scene.week("cli-e2e.yml", 12, 30.0, days_ago=8.0)
        report, summary = self.run_main(scene)
        self.assertEqual(report["published"], dict(action="opened", issue=77))
        body = scene.writes[0][2]["body"]
        self.assertIn("| Median, passing runs | CI | whole run | 30.0 min | 20.0 min | +25% |", body)

    def test_a_failed_read_ends_the_run_red(self):
        scene = Scene()
        scene.steady()
        scene.get = mock.Mock(side_effect=RuntimeError("HTTP 502"))
        with self.assertRaisesRegex(RuntimeError, "HTTP 502"):
            self.run_main(scene)


class Names(unittest.TestCase):
    def test_a_name_cannot_mention(self):
        self.assertEqual(health.plain("e2e (1) @someone [x](https://evil.example)"), "e2e (1) someone x(https//evil.example)")
        self.assertNotIn("@", health.plain("@a`b`<c>"))


if __name__ == "__main__":
    unittest.main()
