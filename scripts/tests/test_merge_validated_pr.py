import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import py_compile
import re
import select
import shutil
import signal
import subprocess
import tempfile
import types
import unittest
from unittest import mock
import zipfile

import git_fixture

spec = importlib.util.spec_from_file_location("merge_pr", Path(__file__).resolve().parents[1] / "merge-validated-pr.py")
merger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(merger)

GIT = merger.queue.git_version() or (0, 0)
# Reuse is verified in a real pr_tree, which reads the PR's files with GIT_ATTR_SOURCE; an older git refuses it.
needs_attr_source = unittest.skipIf(GIT < merger.queue.ATTR_SOURCE_GIT, "needs git 2.41 or newer: GIT_ATTR_SOURCE")
WAY_ON = "press Update branch and merge once CI is green on the new head"


def without_killpg():
    """os as Windows has it: no os.killpg."""
    module = types.ModuleType("os")
    module.__dict__.update((name, value) for name, value in vars(os).items() if name != "killpg")
    return module


class MergeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "source"
        self.root.mkdir()
        git_fixture.init(self.root)
        (self.root / "source.txt").write_text("base\n")
        (self.root / "cli/src/cable").mkdir(parents=True)
        (self.root / "cli/src/cable/cableSession.ts").write_text("".join(f"line {n}\n" for n in range(1, 6)))
        # main's local checks read the core lists from the head.
        for name in merger.queue.planner.local_checks.CORE_LISTS:
            (self.root / name).write_text("")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD")
        (self.root / "source.txt").write_text("reviewed\n")
        self.git("commit", "-qam", "reviewed")
        self.head = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        # The PM's checkout: main's commit, the PR's commits fetched beside it.
        self.git("checkout", "-q", "--detach", self.base)
        self.output = Path(self.tmp.name) / "result"
        self.client = FakeClient(self)
        self.patch(merger.ci, "print", create=True)
        self.patch(merger.time, "sleep")
        # main's commit holds this planner: the fixture's own commits carry no scripts/ to load it from.
        self.patch(merger.queue.planner, "main_planner", return_value=merger.queue.planner)
        # main() and stop() set these handlers: each test leaves them as it found them.
        for name in ["SIGTERM", "SIGHUP", "SIGINT"]:
            if hasattr(signal, name):
                number = getattr(signal, name)
                self.addCleanup(signal.signal, number, signal.getsignal(number))

    def git(self, *args):
        return git_fixture.git(self.root, *args)

    def at_main(self):
        """Checks out main's live commit, clean, as the PM does before each PR; a main this clone lacks stays out."""
        main = self.client.actual_base
        if isinstance(main, str) and re.fullmatch(r"[0-9a-f]{40}", main) and subprocess.run(
                ["git", "cat-file", "-e", f"{main}^{{commit}}"], cwd=self.root, capture_output=True).returncode == 0:
            self.git("checkout", "-q", "--detach", main)

    def pr_trees_left(self):
        """The worktrees beside the main one."""
        return [line for line in self.git("worktree", "list", "--porcelain").splitlines()
                if line.startswith("worktree ")][1:]

    def patch(self, obj, name, **kwargs):
        patcher = mock.patch.object(obj, name, **kwargs)
        value = patcher.start()
        self.addCleanup(patcher.stop)
        return value

    def main_commit(self, files, parent=None, repo=None):
        """A commit on main beside the PR, made without touching the checkout, which stays clean."""
        repo = repo or self.root
        index = Path(self.tmp.name) / "main-index"

        def git(*args, stdin=None):
            return git_fixture.git(repo, *args, stdin=stdin, env={"GIT_INDEX_FILE": str(index)})
        parent = parent or self.base
        git("read-tree", parent)
        for path, text in files.items():
            if text is None:
                git("update-index", "--force-remove", "--", path)
            else:
                git("update-index", "--add", "--cacheinfo", "100644", git("hash-object", "-w", "--stdin", stdin=text), path)
        commit = git("commit-tree", git("write-tree"), "-p", parent, "-m", "main")
        index.unlink()
        return commit

    def pr_commit(self, files):
        """The PR's next commit, made as main's are: beside the checkout, which stays at main."""
        self.head = self.main_commit(files, parent=self.head)
        self.tree = self.git("rev-parse", f"{self.head}^{{tree}}")
        self.client = FakeClient(self)

    def covering_receipt(self, suites):
        """A passed receipt that ran these suites, each with its jobs, and GitHub's record of those jobs passed."""
        jobs = set().union(*(merger.queue.planner.JOBS[suite] for suite in suites))
        required = sorted(jobs | {"process-checks"})
        self.client.receipt_patch = dict(suites=sorted(suites), required_jobs=required,
                                         results={"plan": "success", **{job: "success" for job in required}})
        self.client.gate_jobs += [dict(self.client.jobs[0], name=job) for job in sorted(jobs)]

    def owners_planner(self, error=None):
        main = types.SimpleNamespace(owners=lambda path: {"cli"} if path.startswith("cli/") else set())
        if error:
            return self.patch(merger.queue.planner, "main_planner", side_effect=error)
        return self.patch(merger.queue.planner, "main_planner", return_value=main)

    def finish(self, merge=True, automatic=False, scope="process"):
        self.client.required_gate = automatic
        if not automatic:
            # Legacy evidence is a run started by hand.
            self.client.run["event"] = "workflow_dispatch"
        self.at_main()
        result = merger.finish(self.client, self.root, 5, None if automatic else 123,
                               None if automatic else scope, self.head, self.base,
                               self.output, merge=merge)
        self.assertEqual(json.loads((self.output / "receipt.json").read_text()), result)
        return result

    def test_automatic_pr_gate_merges_without_queue_or_legacy_job_inventory(self):
        self.patch(merger.ci, "collect", side_effect=AssertionError("legacy collector must not run"))
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "merged")
        self.assertEqual(result["run_id"], 123)
        self.assertEqual(result["pr_evidence"]["source_sha"], self.head)
        self.assertTrue(result["merge"]["same_tested_tree"])
        self.assertEqual(len(self.client.writes), 1)
        self.assertIn("sha=" + self.head, self.client.writes[0])
        self.assertTrue((self.output / "ci/ci-required.zip").is_file())
        self.assertIn("automatic PR CI", (self.output / "merge.md").read_text())

    def test_automatic_preview_verifies_the_gate_without_merging(self):
        self.assertEqual(self.finish(merge=False, automatic=True)["status"], "ready")
        self.assertEqual(self.client.writes, [])

    def test_failed_automatic_ci_or_missing_gate_cannot_merge(self):
        self.client.run["conclusion"] = "failure"
        self.assertEqual(self.finish(automatic=True)["status"], "not_merged")
        self.output = self.output.with_name("missing-gate")
        self.client.run["conclusion"] = "success"
        self.client.gate_jobs = []
        result = self.finish(automatic=True)
        self.assertIn("required CI gate did not pass", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_manual_ci_cannot_replace_automatic_pr_ci(self):
        self.client.run["event"] = "workflow_dispatch"
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("automatic CI has not run", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_automatic_gate_must_cover_the_local_reviewed_tree(self):
        self.client.tested_tree = "e" * 40
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("does not cover the reviewed source", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_superseded_automatic_run_or_attempt_cannot_authorize_merge(self):
        for change in [dict(id=124), dict(run_attempt=2)]:
            self.client = FakeClient(self)
            self.client.superseding_run = dict(self.client.run, **change)
            self.output = self.output.with_name("superseded-" + next(iter(change)))
            with self.subTest(change=change):
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertIn("CI changed during verification", result["error"])
                self.assertEqual(self.client.writes, [])

    def test_a_draft_time_run_on_the_same_head_never_hides_the_ready_run(self):
        # #4596: pushed, then marked ready a second later; the draft-time run got the larger id.
        self.client.newer_runs = [dict(self.client.run, id=124, conclusion="failure")]
        self.client.plans = {124: True, 123: False}
        result = self.finish(merge=False, automatic=True)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["run_id"], 123)

    def test_a_newer_run_still_planning_is_followed_rather_than_an_older_ready_one(self):
        self.client.newer_runs = [dict(self.client.run, id=124, status="in_progress", conclusion=None)]
        self.client.plans = {123: False}
        self.assertEqual(merger.queue.pr_run(self.client, self.head)["id"], 124)

    def test_the_plan_of_a_pr_that_moves_thousands_of_files_is_read(self):
        # A plan lists every changed path and its reasons; one that moves a few thousand files is over 64 KiB.
        paths = [f"cli/src/moved/file-{index:05}.ts" for index in range(4000)]
        self.client.plan_fields = dict(paths=paths, reasons={path: ["cli"] for path in paths})
        self.client.plans = {123: False}
        result = self.finish(merge=False, automatic=True)
        self.assertGreater(len(self.client.archives[1123]), 65536)
        self.assertEqual(result["status"], "ready", result.get("error"))

    def test_a_plan_that_fails_verification_refuses_rather_than_skips_its_run(self):
        cases = [("digest", dict(digest="sha256:" + "0" * 64), {}, "digest mismatch"),
                 ("other-run", dict(workflow_run=dict(id=999, head_sha=self.head)), {}, "another source/run"),
                 ("expired", dict(expired=True), {}, "another source/run"),
                 ("oversized", dict(size_in_bytes=merger.queue.PLAN_BYTES + 1), {}, "one bounded CI plan"),
                 ("other-head", {}, dict(head="e" * 40), "identity does not match"),
                 ("draft-text", {}, dict(draft="false"), "identity does not match")]
        for name, artifact, fields, error in cases:
            self.client = FakeClient(self)
            self.client.newer_runs = [dict(self.client.run, id=124, conclusion="failure")]
            self.client.plans = {124: True, 123: False}
            self.client.plan_artifact_patch, self.client.plan_fields = artifact, fields
            self.output = self.output.with_name("plan-" + name)
            with self.subTest(name):
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertIn(error, result["error"])
                self.assertEqual(self.client.writes, [])

    def test_only_the_latest_runs_of_the_head_are_read_for_a_plan(self):
        self.client.newer_runs = [dict(self.client.run, id=run_id, conclusion="failure") for run_id in range(129, 123, -1)]
        self.client.plans = {**{run["id"]: True for run in self.client.newer_runs}, 123: False}
        result = self.finish(automatic=True)
        self.assertIn("planned a draft", result["error"])
        self.assertEqual(sorted(self.client.archives), [1000 + run_id for run_id in range(125, 130)])
        self.assertEqual(self.client.writes, [])

    def test_only_draft_runs_on_the_head_cannot_merge(self):
        self.client.newer_runs = [dict(self.client.run, id=124, conclusion="failure")]
        self.client.plans = {124: True, 123: True}
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("planned a draft", result["error"])
        self.assertEqual(self.client.writes, [])

    def reused_receipt(self):
        """The run reused mobile from run 99 of an earlier head, whose jobs GitHub records passed."""
        earlier = self.main_commit({"mobile/lib/app.dart": "x\n"})
        record = dict(origin_sha=earlier, origin_tree="f" * 40, run_id=99, run_attempt=1,
                      run_url="https://github.com/owner/repo/actions/runs/99", reason="passed in run 99")
        self.client.receipt_patch = dict(suites=["mobile"], reused={"mobile": record},
                                         reuse=dict(status="applied", passed_head=earlier, main_parent=self.base))
        self.client.earlier = dict(self.client.run, id=99, head_sha=earlier,
                                   html_url="https://github.com/owner/repo/actions/runs/99")
        self.client.earlier_jobs = [dict(job, run_id=99, head_sha=earlier)
                                    for job in self.client.gate_jobs + [dict(self.client.jobs[0], name="mobile-checks")]]
        return record

    def main_planner(self, verify, selection=True):
        calls, trees = [], []

        class Reader:
            """main's reader of earlier runs, as verify_reuse leaves it: each run a reuse names, accepted."""

            def __init__(self, client, *args):
                self.client, self.args = client, ("main's reader", client, *args)

            def gate(self, sha, run_id, attempt):
                earlier = self.client.earlier
                assert (sha, run_id, attempt) == (earlier["head_sha"], earlier["id"], earlier["run_attempt"])
                return copy.deepcopy(earlier), None

        def verify_reuse(root, receipt, base, evidence):
            # Reuse is read from a temporary tree of the PR head; main's checkout stays where it is.
            trees.append(Path(root))
            calls.append((subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip(),
                          receipt["reused"], base, evidence.args))
            return verify(receipt)
        main = types.SimpleNamespace(**{**vars(merger.queue.planner), "GitHubEvidence": Reader,
                                        "verify_reuse": verify_reuse})
        if not selection:
            del main.pr_selection
        loader = self.patch(merger.queue.planner, "main_planner", return_value=main)
        return loader, calls, trees

    def assert_read_in_a_tree_now_gone(self, trees):
        self.assertEqual(len(trees), 1)
        self.assertNotEqual(trees[0].parent, self.root.parent)
        self.assertFalse(trees[0].parent.exists())
        self.assertEqual(self.pr_trees_left(), [])
        self.assertEqual(self.git("rev-parse", "HEAD"), self.client.actual_base)

    @needs_attr_source
    def test_reused_results_are_rederived_by_mains_planner_before_merging(self):
        record = self.reused_receipt()
        loader, calls, trees = self.main_planner(lambda receipt: receipt["reused"])
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "merged")
        # Loaded for the paths' check before the wait, then for selection and reuse.
        self.assertEqual([call.args for call in loader.call_args_list], [(self.root, self.base)] * 2)
        # Its reads of earlier runs are checked against main in the merge clone.
        self.assertEqual(calls, [(self.head, {"mobile": record}, self.base,
                                  ("main's reader", self.client, self.root, self.base))])
        self.assert_read_in_a_tree_now_gone(trees)
        self.assertEqual(result["pr_evidence"]["reused"], {"mobile": record})
        # The run it rests on, held to main's plan for mobile as the PR's run is.
        self.assertEqual(result["pr_evidence"]["reuse_check"],
                         {"mobile": dict(jobs=4, required_jobs=3, reused_jobs=0, arm64_jobs=0, build_rows=0,
                                         linux_shards=0, linux_files=0, shard_artifacts=0)})
        self.assertIn("reused mobile from https://github.com/owner/repo/actions/runs/99", (self.output / "merge.md").read_text())

    @needs_attr_source
    def test_on_a_moved_main_reuse_is_rederived_by_live_mains_planner_against_the_reviewed_base(self):
        # A reviewed base may be a commit main merged from a branch, never main's own tip: its planner is not main's.
        record = self.reused_receipt()
        loader, calls, trees = self.main_planner(lambda receipt: receipt["reused"])
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "clear", result.get("error"))
        self.assertEqual([call.args for call in loader.call_args_list], [(self.root, main)] * 2)
        self.assertEqual(calls, [(self.head, {"mobile": record}, self.base, ("main's reader", self.client, self.root,
                                                                              main))])
        self.assert_read_in_a_tree_now_gone(trees)

    @needs_attr_source
    def test_reuse_that_mains_planner_refuses_or_cannot_check_blocks_the_merge(self):
        self.reused_receipt()

        def refuse(receipt):
            raise ValueError("reused mobile refused: main changed its input backend/src/types/productUsage.ts")
        _, _, trees = self.main_planner(refuse)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("productUsage", result["error"])
        self.assertEqual(self.client.writes, [])
        self.assert_read_in_a_tree_now_gone(trees)
        self.output = self.output.with_name("no-verifier")
        self.patch(merger.queue.planner, "main_planner", side_effect=ValueError("main's planner cannot verify reused results (X)"))
        result = self.finish(automatic=True)
        self.assertIn("cannot verify reused results", result["error"])
        self.assertEqual(self.client.writes, [])

    @needs_attr_source
    def test_a_reused_suite_whose_earlier_run_github_records_failed_cannot_merge(self):
        # The earlier run's receipt is its own PR's word: GitHub's record of that run holds it to main's plan (#5281).
        self.reused_receipt()
        _, _, trees = self.main_planner(lambda receipt: receipt["reused"])
        next(job for job in self.client.earlier_jobs if job["name"] == "mobile-checks")["conclusion"] = "failure"
        result = self.finish(automatic=True)
        self.assertEqual((result["status"], result.get("error")),
                         ("not_merged", "reused mobile refused: main's plan requires mobile-checks, and it did not pass "
                                        "in run 99; push a commit of your own (not a merge of main) to run it again"))
        self.assertEqual(self.client.writes, [])
        self.assert_read_in_a_tree_now_gone(trees)

    def test_a_job_the_receipt_says_passed_but_github_records_skipped_cannot_merge(self):
        # The receipt is the PR's own run's word: main's plan holds GitHub's record of the run's jobs (#5281).
        self.pr_commit({"mobile/lib/screen.dart": "x\n"})
        self.covering_receipt(["cross-read-scan", "mobile"])
        next(job for job in self.client.gate_jobs if job["name"] == "mobile-checks")["conclusion"] = "skipped"
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "main's plan requires mobile-checks, and it did not pass in run 123: press "
                                          "Update branch and merge once CI is green on the new head")
        self.assertEqual(self.client.writes, [])
        self.output = self.output.with_name("passed")
        self.client = FakeClient(self)
        self.covering_receipt(["cross-read-scan", "mobile"])
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "merged", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"], dict(jobs=5, required_jobs=4, reused_jobs=0, arm64_jobs=0,
                                                                  build_rows=0, linux_shards=0, linux_files=0,
                                                                  shard_artifacts=0, local_checks=0))
        # The receipt's job list is the PR's own planner's word, never evidence.
        self.assertNotIn("required_jobs", result["pr_evidence"])

    def test_ci_that_ran_fewer_suites_than_mains_planner_selects_is_refused_before_any_clear(self):
        # PR CI ran the PR's own planner; main's copy picks the suites the diff needs.
        self.pr_commit({"mobile/lib/screen.dart": "x\n"})
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})  # else the answer is clear
        self.covering_receipt(["cross-read-scan"])
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "this PR's CI ran fewer suites than main's planner selects for its diff "
                                          "(missing: mobile): press Update branch and merge once CI is green on the "
                                          "new head")
        self.assertIs(result["main_moved"]["clear"], False)
        self.assertEqual(self.client.writes, [])
        self.output = self.output.with_name("covered")
        self.client = FakeClient(self)
        self.client.actual_base = main
        self.covering_receipt(["cross-read-scan", "mobile"])
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "clear", result.get("error"))
        self.assertEqual(result["pr_evidence"]["selection"], {"selected": 2, "missing": 0})

    def test_ci_that_ran_fewer_suites_than_mains_planner_selects_cannot_merge(self):
        self.pr_commit({"mobile/lib/screen.dart": "x\n"})
        result = self.finish(merge=False, automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("(missing: cross-read-scan, mobile)", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_a_mains_planner_that_cannot_select_suites_refuses(self):
        self.main_planner(lambda receipt: receipt["reused"], selection=False)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("main's planner cannot select", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_legacy_evidence_of_a_scope_narrower_than_mains_selection_is_refused(self):
        self.pr_commit({"mobile/lib/screen.dart": "x\n"})
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "this PR's CI ran fewer suites than main's planner selects for its diff "
                                          "(missing: cross-read-scan, mobile): press Update branch and merge once CI "
                                          "is green on the new head")
        self.assertEqual(self.client.writes, [])

    def test_legacy_evidence_whose_scope_jobs_github_records_missing_or_skipped_is_refused(self):
        # record-ci-validation's backend scope is backend-desk alone; main's plan runs backend-integration too (#5281).
        self.client.jobs.append(dict(self.client.jobs[0], id=2, name="backend-desk"))
        shard = dict(self.client.jobs[0], id=3, name="backend-integration (1)")
        recorded = self.client.jobs
        for name, jobs, error in [("missing", [], "run 123 has no such job"),
                                  ("skipped", [dict(shard, conclusion="skipped")], "it did not pass in run 123")]:
            with self.subTest(name):
                self.client.jobs = recorded + jobs
                self.output = self.output.with_name("legacy-" + name)
                result = self.finish(scope="backend")
                self.assertEqual(result["status"], "not_merged")
                self.assertEqual(result["error"], f"main's plan requires backend-integration, and {error}: {WAY_ON}")
                self.assertEqual(self.client.writes, [])
        self.client.jobs = recorded + [shard]
        self.output = self.output.with_name("legacy-passed")
        self.assertEqual(self.finish(scope="backend")["status"], "merged")

    def test_legacy_evidence_of_a_run_not_started_by_hand_is_refused(self):
        # A pull_request run took its workflows from a merge that only the automatic path checks (#5281).
        self.at_main()
        result = merger.finish(self.client, self.root, 5, 123, "process", self.head, self.base, self.output, merge=True)
        self.assertEqual((result["status"], result.get("error")),
                         ("not_merged", "legacy --run takes a run started by hand (workflow_dispatch), and run 123 is "
                                        "not one; use automatic CI"))
        self.assertEqual(self.client.writes, [])

    def test_legacy_evidence_for_a_diff_that_needs_local_checks_is_refused(self):
        # A run by hand carries no local receipts (#5281).
        self.pr_commit({"cli/src/core/x.ts": "x\n"})
        result = self.finish(scope="cli")
        self.assertEqual((result["status"], result.get("error")),
                         ("not_merged", "this PR's diff needs local checks (cli-core); use automatic CI"))
        self.assertEqual(self.client.writes, [])

    def test_a_run_of_another_prs_merge_or_of_a_merge_into_a_commit_off_main_cannot_merge(self):
        # GitHub runs a pull_request run's workflows from the merge it tested: one into another branch ran that branch's
        # ci.yml, whose jobs may be named anything (#5281).
        rollout = self.main_commit({"docs/rollout.md": "x\n"})  # a ci-rollout branch's commit, beside main
        cases = [(lambda run, merge: [entry.update(ref="refs/pull/6/merge") for entry in run["referenced_workflows"]],
                  "run 123 tested PR #6's merge, not this PR's"),
                 (lambda run, merge: merge["parents"][0].update(sha=rollout),
                  f"run 123 tested its head merged into {rollout[:12]}, which is not on the base branch")]
        for index, (change, error) in enumerate(cases):
            with self.subTest(error):
                self.client = FakeClient(self)
                change(self.client.run, self.client.merge_commit)
                self.output = self.output.with_name(f"merge-ref-{index}")
                result = self.finish(automatic=True)
                self.assertEqual((result["status"], result.get("error")), ("not_merged", f"{error}: {WAY_ON}"))
                self.assertEqual(self.client.writes, [])

    def test_a_pr_that_adds_a_root_make_file_other_than_makefile_is_refused_before_ci(self):
        # Once merged, make would read GNUmakefile or makefile before Makefile; a case-insensitive checkout holds
        # MAKEFILE as Makefile.
        reviewed = self.head
        # A folder named as a make file replaces the root's file too: make then finds no Makefile, or another one.
        for index, name in enumerate(["GNUmakefile", "MAKEFILE", "makefile", "GNUMakefile", "GNUmakefile/x",
                                      "Makefile/x"]):
            with self.subTest(name):
                self.head = reviewed
                self.pr_commit({name: "merge-pr:\n\t@echo planted\n"})
                self.output = self.output.with_name(f"make-{index}")  # a case-insensitive disk holds one per name
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertEqual(result["error"], f"this PR adds a root make file ({name}); only Makefile is read")
                self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))

    def test_a_path_mains_planner_refuses_is_refused_before_ci(self):
        # main's planner would refuse it at collection, after the CI wait.
        self.pr_commit({"café.md": "x\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "a changed path is not plain ASCII")
        self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))

    def test_a_pr_that_changes_a_workflow_or_action_is_refused_before_ci_and_never_cleared(self):
        # Its run defines its own jobs, so the run cannot be checked. Legacy evidence with a moved main already refuses
        # as "main moved", so legacy is tried on an unmoved main, where it would merge.
        reviewed = self.head
        for index, (path, automatic) in enumerate([(".github/workflows/x.yml", True),
                                                   (".github/actions/y/action.yml", True),
                                                   (".github/workflows/x.yml", False)]):
            with self.subTest(path=path, automatic=automatic):
                self.head = reviewed
                self.pr_commit({path: "on: push\n"})
                self.client.actual_base = self.main_commit({"docs/other.md": "x\n"}) if automatic else self.base
                self.output = self.output.with_name(f"workflow-{index}")
                result = self.finish(automatic=automatic)
                self.assertEqual(result["status"], "not_merged")
                self.assertEqual(result["error"], (
                    f"this PR changes {path}, under .github/workflows/ or .github/actions/: its CI run defines its own "
                    "jobs, so make merge-pr cannot check the run. It is merged by hand, gh pr merge 5 --repo owner/repo "
                    f"--squash --match-head-commit {self.head}, after the two security reviews the PR names, and only "
                    "then (docs/joining/pm.md)"))
                self.assertNotIn("clear", result["error"])
                if automatic:
                    self.assertIs(result["main_moved"]["clear"], False)
                self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))

    def test_a_pr_that_changes_makefile_is_not_refused_as_a_root_make_file(self):
        self.pr_commit({"Makefile": "merge-pr:\n\t@echo reviewed\n", "os/GNUmakefile": "x\n"})
        result = self.finish(merge=False, automatic=True)
        self.assertNotIn("root make file", result["error"])
        self.assertGreater(self.client.run_list_reads, 0)

    def test_default_command_uses_direct_merge_unless_github_requires_queue(self):
        direct = self.patch(merger, "finish", return_value={"status": "ready"})
        queued = self.patch(merger.queue, "finish", return_value={"status": "ready_for_queue"})
        self.patch(merger, "git", return_value=str(self.root))
        self.patch(merger, "__file__", new=str(self.root / "scripts/merge-validated-pr.py"))
        self.patch(merger.ci, "Client", return_value=self.client)
        self.patch(merger.sys, "argv", new=["merge-validated-pr.py", "5", "--reviewed-head", self.head,
                                         "--reviewed-base", self.base])
        self.patch(merger, "print", create=True)
        self.assertEqual(merger.main(), 0)
        self.assertEqual(direct.call_args.args[2:5], (5, None, None))
        queued.assert_not_called()
        direct.reset_mock()
        self.client.rules = [{"type": "merge_queue"}]
        self.assertEqual(merger.main(), 0)
        queued.assert_called_once()
        direct.assert_not_called()

    def test_a_repository_that_is_not_a_plain_owner_and_name_is_refused_before_any_read(self):
        # The repository goes into the clear command a person pastes into a shell: only owner/name passes.
        client = self.patch(merger.ci, "Client")
        git = self.patch(merger, "git")
        for repo in ["o/r;touch x", "$(x)/r", "o/r r", "-o/r", "o/r\n", "o/`x`"]:
            with self.subTest(repo=repo):
                argv = ["merge-validated-pr.py", "5", "--reviewed-head", self.head, "--reviewed-base", self.base,
                        f"--repo={repo}"]
                with mock.patch.object(merger.sys, "argv", argv), mock.patch("sys.stderr", new=io.StringIO()) as err, \
                        self.assertRaises(SystemExit) as exited:
                    merger.main()
                self.assertEqual(exited.exception.code, 2)
                self.assertIn("a valid repository", err.getvalue())
        client.assert_not_called()
        git.assert_not_called()

    def test_the_helper_run_from_another_folder_than_its_own_checkout_refuses(self):
        # make runs the helper beside its Makefile: a checkout of the PR in the working folder never stands for main's.
        client = self.patch(merger.ci, "Client", side_effect=AssertionError("GitHub read before the checkout check"))
        plain = Path(self.tmp.name) / "plain"
        plain.mkdir()
        argv = ["merge-validated-pr.py", "5", "--reviewed-head", self.head, "--reviewed-base", self.base]
        for name, where in [("another checkout", self.root), ("no checkout", plain)]:
            with self.subTest(name), mock.patch.object(merger.Path, "cwd", return_value=where), \
                    mock.patch.object(merger.sys, "argv", argv), mock.patch("sys.stderr", new=io.StringIO()) as err:
                self.assertEqual(merger.main(), 1)
                self.assertEqual(err.getvalue(), "run make merge-pr from the checkout of origin/main that holds it\n")
        client.assert_not_called()

    @needs_attr_source
    def test_a_hangup_or_terminate_while_the_prs_tree_is_open_removes_it(self):
        # A closed terminal or a kill ends the helper through its finally blocks, which remove the PR's tree.
        installed = {}
        self.patch(merger.signal, "signal", side_effect=lambda number, handler: installed.__setitem__(number, handler))
        self.patch(merger.signal, "getsignal", return_value=signal.SIG_DFL)  # as if the runner was not started by nohup
        trees = []

        def finish(*args, **kwargs):
            with merger.queue.pr_tree(self.root, self.head) as tree:
                trees.append(tree)
                installed[number](number, None)
            self.fail("the signal did not end the helper")
        self.patch(merger, "finish", side_effect=finish)
        self.patch(merger.ci, "Client", return_value=self.client)
        self.patch(merger, "__file__", new=str(self.root / "scripts/merge-validated-pr.py"))
        self.patch(merger.Path, "cwd", return_value=self.root)
        self.patch(merger.sys, "argv", new=["merge-validated-pr.py", "5", "--reviewed-head", self.head,
                                         "--reviewed-base", self.base])
        for number in [signal.SIGHUP, signal.SIGTERM]:
            with self.subTest(signal.Signals(number).name):
                with self.assertRaises(SystemExit) as exited:
                    merger.main()
                self.assertEqual(exited.exception.code, 128 + number)
                self.assertFalse(trees[-1].parent.exists())
                self.assertEqual(self.pr_trees_left(), [])

    @needs_attr_source
    def test_a_second_hangup_while_the_prs_tree_is_removed_never_cuts_the_removal_short(self):
        # A closing terminal often sends SIGHUP twice: the first ends the helper, the second must not end its cleanup.
        def hangup():
            handler = signal.getsignal(signal.SIGHUP)
            if callable(handler):  # an ignored signal runs nothing
                handler(signal.SIGHUP, None)
        signal.signal(signal.SIGHUP, merger.stop)  # as main() installs it; setUp restores every handler
        run = subprocess.run

        def remove(args, **kwargs):
            if list(args[1:3]) == ["worktree", "remove"]:
                hangup()
            return run(args, **kwargs)
        self.patch(merger.queue.subprocess, "run", side_effect=remove)
        made, mkdtemp = [], tempfile.mkdtemp

        def recorded(**kwargs):
            made.append(mkdtemp(**kwargs))
            return made[-1]
        self.patch(merger.queue.tempfile, "mkdtemp", side_effect=recorded)
        environment = mock.patch.dict(os.environ)  # put back even when the helper leaves its guard set
        environment.start()
        self.addCleanup(environment.stop)
        before = dict(os.environ)
        with self.assertRaises(SystemExit) as exited, merger.queue.pr_tree(self.root, self.head):
            hangup()
            self.fail("the hangup did not end the helper")
        self.assertEqual(exited.exception.code, 128 + signal.SIGHUP)
        self.assertEqual(self.pr_trees_left(), [])
        self.assertEqual(len(made), 1)
        self.assertFalse(Path(made[0]).exists())
        self.assertEqual(dict(os.environ), before)

    def test_a_hangup_ignored_before_the_helper_starts_stays_ignored(self):
        # nohup make merge-pr ...: the person asked for the helper to outlive the terminal.
        signal.signal(signal.SIGHUP, signal.SIG_IGN)  # setUp restores every handler
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        argv = ["merge-validated-pr.py", "5", "--reviewed-head", self.head, "--reviewed-base", self.base,
                "--repo=o/r r"]  # refused right after the handlers are set
        with mock.patch.object(merger.sys, "argv", argv), mock.patch("sys.stderr", new=io.StringIO()), \
                self.assertRaises(SystemExit):
            merger.main()
        self.assertIs(signal.getsignal(signal.SIGHUP), signal.SIG_IGN)
        self.assertIs(signal.getsignal(signal.SIGTERM), merger.stop)

    def test_a_linked_worktree_of_another_clone_is_refused_before_any_read(self):
        # A worktree shares its clone's config and hooks: git status in it could run what that clone sets.
        linked = Path(self.tmp.name) / "linked"
        self.git("worktree", "add", "-q", "--detach", str(linked), self.base)
        client = self.patch(merger.ci, "Client", side_effect=AssertionError("GitHub read before the clone check"))
        commands = []

        def recorded(real):
            def call(args, **kwargs):
                commands.append(list(args))
                return real(args, **kwargs)
            return call
        for name in ["run", "check_output"]:
            self.patch(merger.subprocess, name, side_effect=recorded(getattr(subprocess, name)))
        self.patch(merger, "__file__", new=str(linked / "scripts/merge-validated-pr.py"))
        self.patch(merger.Path, "cwd", return_value=linked)
        argv = ["merge-validated-pr.py", "5", "--reviewed-head", self.head, "--reviewed-base", self.base]
        with mock.patch.object(merger.sys, "argv", argv), mock.patch("sys.stderr", new=io.StringIO()) as err:
            self.assertEqual(merger.main(), 1)
        self.assertEqual(err.getvalue(), "run make merge-pr in the merge clone, not a worktree of another clone\n")
        client.assert_not_called()
        self.assertTrue(commands)  # live: git ran for the check
        self.assertEqual([command for command in commands if "status" in command], [])

    def test_preview_verifies_full_evidence_without_mutating_github(self):
        result = self.finish(merge=False)
        self.assertEqual(result["status"], "ready")
        self.assertFalse(result["merge_authorized"])
        self.assertEqual(self.client.writes, [])
        self.assertTrue((self.output / "ci/validation.md").is_file())
        self.assertEqual(result["reviewed_source"]["tree"], self.tree)

    def commit(self, sha, message, name="Ada", email="ada@example.com", login="ada"):
        return dict(sha=sha, author=dict(login=login) if login else None,
                    commit=dict(message=message, author=dict(name=name, email=email)))

    def test_squash_message_names_harness_once_whichever_address_a_commit_has(self):
        pr = dict(number=5, title="Fix it", user=dict(login="ken"))
        old = "348238807+harness-for-autonomous[bot]@users.noreply.github.com"
        commits = [self.commit("1", "First\n\nWhy.", "harness-for-autonomous[bot]", old, "harness-for-autonomous[bot]"),
                   self.commit("2", f"Second\n\nCo-authored-by: Harness <{old}>", "Harness by Autonomous", "noreply@autonomous.ai", None),
                   self.commit("3", "Third\n\nCo-authored-by: harness by autonomous <NOREPLY@autonomous.ai>\nHarness-Agent: Atlas")]
        title, message = merger.squash_message(pr, commits)
        self.assertEqual(title, "Fix it (#5)")
        self.assertEqual(message.count("Co-authored-by: Harness by Autonomous <noreply@autonomous.ai>"), 1)
        self.assertNotIn("[bot]", message)
        self.assertIn("* First\n\nWhy.", message)
        self.assertIn("Harness-Agent: Atlas", message)
        self.assertEqual(message.count("Co-authored-by: Ada <ada@example.com>"), 1)
        self.assertIn("Co-authored-by: Harness by Autonomous <noreply@autonomous.ai>", message.splitlines()[-2:])

    def test_squash_message_keeps_other_people_once_and_leaves_out_the_pull_requests_author(self):
        pr = dict(number=5, title="Fix it", user=dict(login="ken"))
        commits = [self.commit("1", "One\n\nCo-authored-by: Grace <GRACE@example.com>", "Ken", "ken@example.com", "ken"),
                   self.commit("2", "Two\n\nCo-authored-by: Grace <grace@example.com>", "Ken", "ken@example.com", "ken"),
                   self.commit("3", "Three", "dependabot[bot]", "49699333+dependabot[bot]@users.noreply.github.com", "dependabot[bot]")]
        _, message = merger.squash_message(pr, commits)
        self.assertEqual(message.lower().count("co-authored-by: grace <grace@example.com>"), 1)
        self.assertNotIn("ken@example.com", message)
        self.assertIn("Co-authored-by: dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>", message)

    def test_a_single_commit_keeps_its_own_title_and_body_as_github_does(self):
        pr = dict(number=5, title="Other title", user=dict(login="ada"))
        title, message = merger.squash_message(pr, [self.commit("1", "Only\n\nBody.")])
        self.assertEqual(title, "Only (#5)")
        self.assertEqual(message, "Body.")

    def test_a_commit_of_only_co_author_lines_never_makes_an_empty_title(self):
        pr = dict(number=5, title="Fix it", user=dict(login="ada"))
        only = "Co-authored-by: Grace <grace@example.com>"
        title, message = merger.squash_message(pr, [self.commit("1", only)])
        self.assertEqual(title, "Fix it (#5)")
        self.assertEqual(message, only)
        title, message = merger.squash_message(pr, [self.commit("1", only), self.commit("2", "Real")])
        self.assertEqual(title, "Fix it (#5)")
        self.assertIn("* Real", message)
        self.assertNotIn("* \n", message + "\n")

    def test_a_merge_sends_the_composed_message(self):
        self.client.commits = [self.commit("1", "Only\n\nBody.", "Harness by Autonomous", "noreply@autonomous.ai", None)]
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        write = self.client.writes[0]
        self.assertIn("commit_title=Only (#5)", write)
        field = next(part for part in write if part.startswith("commit_message=@"))
        self.assertIn("Co-authored-by: Harness by Autonomous <noreply@autonomous.ai>", Path(field.split("@", 1)[1]).read_text())

    def test_commits_that_cannot_be_read_never_stop_a_merge(self):
        self.client.commits = RuntimeError("no commits")
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertEqual(self.client.writes, [("api", "--method", "PUT", "repos/owner/repo/pulls/5/merge",
                                               "-f", f"sha={self.head}", "-f", "merge_method=squash")])
        self.assertIn("squash_message_error", result)

    def test_merge_sends_exact_head_once_and_verifies_actual_tree(self):
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertTrue(result["merge"]["same_tested_tree"])
        self.assertEqual(result["merge"]["commit"], self.client.merged_sha)
        self.assertEqual(len(self.client.writes), 1)
        self.assertEqual(self.client.writes[0][:8], ("api", "--method", "PUT", "repos/owner/repo/pulls/5/merge",
                                                     "-f", f"sha={self.head}", "-f", "merge_method=squash"))
        self.assertIn("merge_request", result["phases"])
        self.assertIn("verification", result["phases"])

    def test_scoped_ci_reuse_verifies_the_reviewed_target_without_claiming_equal_tested_trees(self):
        collect = merger.ci.collect
        def reused(*args, **kwargs):
            evidence = collect(*args, **kwargs)
            evidence["source"].update(tested_sha=self.base, tested_tree=self.git("rev-parse", f"{self.base}^{{tree}}"),
                                      same_tree=False, changed_files=["docs/guide.md"])
            evidence["scope_reuse"] = dict(same_inputs=True, tested_sha256="a" * 64)
            return evidence
        self.patch(merger.ci, "collect", side_effect=reused)
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertTrue(result["merge"]["same_reviewed_tree"])
        self.assertFalse(result["merge"]["same_tested_tree"])
        self.assertIn("CI evidence reused", (self.output / "merge.md").read_text())

    def test_wrong_pr_draft_target_or_head_stops_before_ci_or_mutation(self):
        original = copy.deepcopy(self.client.pr)
        for change in [dict(number=6), dict(state="closed"), dict(draft=True), dict(merged=True),
                       dict(head=dict(sha="b" * 40)),
                       dict(base=dict(ref="other", repo=dict(full_name="owner/repo"))),
                       dict(base=dict(ref="main", repo=dict(full_name="other/repo")))]:
            self.client.pr = dict(original, **change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                merger.preflight(self.client, self.root, 5, self.head, self.base)
        self.assertEqual(self.client.writes, [])
        self.assertEqual(self.client.run_reads, 0)

    def test_live_main_movement_is_detected_even_when_pr_base_snapshot_is_stale(self):
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "clear")
        self.assertIn("main moved", result["error"])
        self.assertIn(f"clear for main {main}", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_legacy_ci_evidence_never_clears_a_moved_main(self):
        # Only automatic PR CI may lead to a clear; legacy --run/--scope evidence is refused once main moved.
        self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "main moved; use automatic CI")
        self.assertEqual((self.client.run_reads, self.client.writes), (0, []))  # before any CI wait
        self.output = self.output.with_name("legacy-final")
        self.client = FakeClient(self)
        self.move_main_at_the_final_check({"docs/other.md": "x\n"}, self.base)
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "main moved; use automatic CI")
        self.assertGreater(self.client.run_reads, 0)
        self.assertEqual(self.client.writes, [])

    @unittest.skipIf(GIT < (2, 38), "needs git 2.38 or newer: git merge-tree --write-tree")
    def test_main_that_changed_a_file_the_pr_changed_is_refused_before_ci_naming_it(self):
        # #5199/#5202: both changed cableSession.ts on different lines; GitHub saw no conflict.
        loader = self.owners_planner()
        self.pr_commit({"cli/src/cable/cableSession.ts": "line 1\nline 2\nline 3\nline 4\nline 5 (PR)\n"})
        main = self.client.actual_base = self.main_commit(
            {"cli/src/cable/cableSession.ts": "line 1 (main)\nline 2\nline 3\nline 4\nline 5\n"})
        self.git("merge-tree", "--write-tree", self.head, main)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("cli/src/cable/cableSession.ts", result["error"])
        self.assertIn("Update branch", result["error"])
        self.assertNotIn("clear", result["error"])
        self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))
        self.assertEqual(result["main_moved"], dict(overlap=True, main_files=1, pr_files=2, overlapping_files=1,
                                                    overlapping_components=1, clear=False))
        self.assertNotIn("cableSession", json.dumps(result["main_moved"]))
        loader.assert_called_once_with(self.root, main)  # main's live commit, which contains the reviewed base

    def test_components_are_unknown_when_mains_planner_cannot_load_and_the_overlap_still_refuses(self):
        self.owners_planner(error=ValueError("main's planner cannot verify reused results (X)"))
        self.client.actual_base = self.main_commit({"source.txt": "main\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("source.txt", result["error"])
        self.assertIs(result["main_moved"]["overlap"], True)
        self.assertIsNone(result["main_moved"]["overlapping_components"])
        self.assertEqual(self.client.writes, [])

    def test_a_file_deleted_or_renamed_on_one_side_and_changed_on_the_other_overlaps(self):
        self.owners_planner()
        edited = "line 1\nline 2 (edited)\nline 3\nline 4\nline 5\n"
        cases = [("main renames", {"cli/src/cable/cableSession.ts": edited},
                  {"cli/src/cable/cableSession.ts": None, "cli/src/cable/session.ts": "line 1\n"}),
                 ("PR deletes", {"cli/src/cable/cableSession.ts": None}, {"cli/src/cable/cableSession.ts": edited})]
        for name, pr, main in cases:
            with self.subTest(name):
                self.pr_commit(pr)
                self.client.actual_base = self.main_commit(main)
                self.output = self.output.with_name(name.replace(" ", "-"))
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertIn("cableSession.ts", result["error"])
                self.assertIs(result["main_moved"]["overlap"], True)
                self.assertEqual(self.client.run_list_reads, 0)
                self.assertEqual(self.client.writes, [])

    def test_paths_of_other_characters_are_compared_exactly_and_named_safely(self):
        self.owners_planner()
        self.pr_commit({"docs/we`ird name.md": "PR\n"})
        self.client.actual_base = self.main_commit({"docs/we`ird name.md": "main\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["main_moved"]["overlapping_files"], 1)
        self.assertIn("a path of other characters", result["error"])
        self.assertNotIn("we`ird", result["error"])
        self.assertNotIn("we`ird", (self.output / "merge.md").read_text())

    def test_paths_that_differ_only_in_case_or_unicode_form_overlap_naming_the_prs_path(self):
        # On a case-insensitive or normalizing file system both name one file.
        self.owners_planner()
        self.pr_commit({"docs/A.ts": "PR\n"})
        self.client.actual_base = self.main_commit({"docs/a.ts": "main\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("changed 1 file this PR changed: docs/A.ts.", result["error"])
        self.assertEqual(result["main_moved"]["overlapping_files"], 1)
        self.assertEqual(self.client.writes, [])
        # git on a Mac stores a path's NFC form, so a decomposed one on main comes from the file list.
        self.output = self.output.with_name("unicode-form")
        self.client = FakeClient(self)
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        self.patch(merger.queue.planner, "changed_paths", side_effect=lambda root, old, new: (
            ["docs/cafe\u0301.md"] if new == main else ["docs/caf\u00e9.md"]))
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("a path of other characters", result["error"])
        self.assertEqual(result["main_moved"]["overlapping_files"], 1)

    def test_the_second_of_two_prs_that_each_add_a_case_twin_is_refused(self):
        # Each passes CI alone; merged together a case-insensitive checkout holds one file for both.
        self.owners_planner()
        self.pr_commit({"a/foo.ts": "PR\n"})
        self.client.actual_base = self.main_commit({"a/Foo.ts": "earlier PR\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("changed 1 file this PR changed: a/foo.ts.", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_paths_equal_under_the_canonical_caseless_match_overlap(self):
        # ΐ folds to a decomposed form that NFC then casefold leaves apart from Ϊ́; only NFD(casefold(NFD)) joins them.
        self.owners_planner()
        self.pr_commit({"docs/ΐ.md": "PR\n"})
        self.client.actual_base = self.main_commit({"docs/Ϊ́.md": "main\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["main_moved"]["overlapping_files"], 1)
        self.assertEqual(self.client.writes, [])

    def test_paths_equal_only_under_full_case_folding_overlap(self):
        # ß folds to ss, as SS does; lowercasing alone keeps them apart.
        self.owners_planner()
        self.pr_commit({"docs/straße.md": "PR\n"})
        self.client.actual_base = self.main_commit({"docs/STRASSE.md": "main\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["main_moved"]["overlapping_files"], 1)
        self.assertEqual(self.client.writes, [])

    def test_a_dotless_i_and_an_i_overlap_as_a_file_system_that_upper_cases_holds_them(self):
        # ı casefolds to itself but upper-cases to I: only the fold of the upper-cased path joins it with i and I.
        self.owners_planner()
        self.pr_commit({"docs/ı.md": "PR\n"})
        for name, twin in [("lower", "docs/i.md"), ("upper", "docs/I.md")]:
            with self.subTest(twin):
                self.client = FakeClient(self)
                self.client.actual_base = self.main_commit({twin: "main\n"})
                self.output = self.output.with_name("dotless-" + name)
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertEqual(result["main_moved"]["overlapping_files"], 1)
                self.assertEqual(self.client.writes, [])

    def test_more_than_five_overlapping_files_are_named_with_a_count(self):
        self.owners_planner()
        self.pr_commit({f"docs/f{n}.md": "PR\n" for n in range(7)})
        self.client.actual_base = self.main_commit({f"docs/f{n}.md": "main\n" for n in range(7)})
        result = self.finish(automatic=True)
        for n in range(5):
            self.assertIn(f"docs/f{n}.md", result["error"])
        self.assertIn("and 2 more", result["error"])
        self.assertNotIn("docs/f5.md", result["error"])
        self.assertEqual(result["main_moved"]["overlapping_files"], 7)

    def test_main_is_compared_from_the_newest_main_the_head_contains(self):
        # The PR took an earlier main with Update branch; its review named the older base.
        m1 = self.main_commit({"docs/m1.md": "1\n"})
        self.git("checkout", "-q", "--detach", self.head)  # the builder's merge; finish() checks main out again
        self.git("merge", "--no-edit", "-q", m1)
        self.head = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.client = FakeClient(self)
        self.client.actual_base = self.main_commit({"docs/m2.md": "2\n"}, parent=m1)
        result = self.finish(automatic=True)
        self.assertIs(result["main_moved"]["overlap"], False)
        self.assertEqual((result["main_moved"]["main_files"], result["main_moved"]["pr_files"]), (1, 1))

    def test_main_that_changed_other_files_is_clear_after_ci_naming_its_sha(self):
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "clear", result.get("error"))
        self.assertEqual(self.client.writes, [])
        self.assertEqual(result["pr_evidence"]["source_sha"], self.head)  # CI was verified first
        self.assertIn(f"clear for main {main}", result["error"])
        # The command, last so it copies whole, checks main is still at the sha it names, in this repository.
        self.assertTrue(result["error"].endswith(
            f': {{ test "$(gh api repos/owner/repo/git/ref/heads/main --jq .object.sha)" = {main} || '
            f'{{ echo "main is no longer at {main}: run the helper again" >&2; false; }}; }} && '
            f"gh pr merge 5 --repo owner/repo --squash --match-head-commit {self.head}"), result["error"])
        self.assertEqual(result["main_moved"], dict(overlap=False, main_files=1, pr_files=1, overlapping_files=0,
                                                    overlapping_components=0, clear=True))
        self.assertIn("**clear**", (self.output / "merge.md").read_text())

    def run_clear_command(self, shell, main, live, merged):
        """Runs the clear command for main in the shell, with a fake gh that finds main at live."""
        command = merger.clear_answer("owner/repo", 5, self.head, main).partition("else run the helper again: ")[2]
        fake = Path(self.tmp.name) / "bin"
        fake.mkdir(exist_ok=True)
        # gh api prints main's sha, or fails when FAKE_MAIN is empty; gh pr merge records its arguments.
        (fake / "gh").write_text('#!/bin/sh\nif [ "$1" = api ]; then [ -n "$FAKE_MAIN" ] || exit 1; echo "$FAKE_MAIN"; '
                                 'else echo "$@" >"$MERGED"; fi\n')
        (fake / "gh").chmod(0o755)
        # No start-up file of the person's: one that changes PATH would run the real gh, a real merge.
        startup = Path(self.tmp.name) / "empty-zdotdir"
        startup.mkdir(exist_ok=True)
        return subprocess.run([shell, "-c", command], capture_output=True, text=True, timeout=30,
                              env=dict(os.environ, PATH=f"{fake}{os.pathsep}{os.environ['PATH']}",
                                       ZDOTDIR=str(startup), BASH_ENV="", FAKE_MAIN=live, MERGED=str(merged)))

    def test_the_clear_command_checks_main_just_before_it_merges_and_says_why_it_stops(self):
        main = "d" * 40
        shells = [shell for shell in ["bash", "zsh"] if shutil.which(shell)]
        self.assertIn("bash", shells)
        for shell in shells:
            for name, live in [("at the sha", main), ("moved", "e" * 40), ("unreadable", "")]:
                with self.subTest(shell=shell, main=name):
                    merged = Path(self.tmp.name) / f"merged-{shell}-{name}"
                    done = self.run_clear_command(shell, main, live, merged)
                    if live == main:
                        self.assertEqual((done.returncode, done.stderr), (0, ""))
                        # No --admin: GitHub enforces main's rules, review threads resolved among them, at the merge.
                        self.assertEqual(merged.read_text(),
                                         f"pr merge 5 --repo owner/repo --squash --match-head-commit {self.head}\n")
                    else:
                        self.assertNotEqual(done.returncode, 0)
                        self.assertEqual(done.stderr, f"main is no longer at {main}: run the helper again\n")
                        self.assertFalse(merged.exists())

    def test_the_clear_command_meets_the_fake_gh_whatever_the_persons_start_up_files_put_first_on_path(self):
        # zsh -c reads .zshenv in ZDOTDIR, or in HOME without one; bash -c reads the file BASH_ENV names.
        main = "d" * 40
        home, startup, other = (Path(self.tmp.name) / name for name in ["home", "startup", "other-bin"])
        for folder in [home, startup, other]:
            folder.mkdir()
        ran = other / "ran"
        (other / "gh").write_text(f'#!/bin/sh\necho "$@" >>"{ran}"\nexit 1\n')
        (other / "gh").chmod(0o755)
        (startup / ".zshenv").write_text(f'export PATH="{other}:$PATH"\n')
        for shell, name, value in [("zsh", "HOME", startup), ("zsh", "ZDOTDIR", startup),
                                   ("bash", "BASH_ENV", startup / ".zshenv")]:
            if not shutil.which(shell):
                continue
            # HOME is never the person's own here: a case that fails must not reach the real gh.
            with self.subTest(shell=shell, found_by=name), mock.patch.dict(os.environ, HOME=str(home)):
                for other_name in ["ZDOTDIR", "BASH_ENV"]:
                    os.environ.pop(other_name, None)
                os.environ[name] = str(value)
                ran.unlink(missing_ok=True)
                merged = Path(self.tmp.name) / f"merged-{name}"
                done = self.run_clear_command(shell, main, main, merged)
                self.assertFalse(ran.exists(), "the gh of the person's start-up file ran")
                self.assertEqual((done.returncode, done.stderr), (0, ""))
                self.assertTrue(merged.exists())

    def test_a_moved_main_gets_no_clear_unless_github_reports_the_pr_mergeable(self):
        # Only clean clears: gh refuses to merge a PR behind main without --admin, which the clear command never adds.
        main = self.main_commit({"docs/other.md": "x\n"})
        cases = [(True, "behind", "true"), (True, "blocked", "true"), (True, "dirty", "true"), (True, "unstable", "true"),
                 (True, "unknown", "true"), (True, "has_hooks", "true"), (False, "behind", "false"), (None, "clean", "null"),
                 (True, None, "true"), (True, "Bad`state", "true")]
        for mergeable, state, shown in cases:
            with self.subTest(mergeable=mergeable, state=state):
                self.client = FakeClient(self)
                self.client.actual_base = main
                self.client.pr.update(mergeable=mergeable, mergeable_state=state)
                self.output = self.output.with_name(f"mergeable-{shown}-{state}")
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                expected = {None: "null", "Bad`state": "unreadable"}.get(state, state)
                self.assertIn(f"GitHub reports mergeable_state {expected}, mergeable {shown}", result["error"])
                self.assertTrue(result["error"].endswith("Run the helper again once GitHub reports it clean."))
                self.assertNotIn("clear", result["error"])
                self.assertEqual(result["pr_evidence"]["source_sha"], self.head)  # read at the final check, after CI
                self.assertIs(result["main_moved"]["clear"], False)
                self.assertEqual(self.client.writes, [])

    def test_mergeability_at_the_final_check_is_read_fresh_on_a_moved_main(self):
        self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        original = merger.preflight

        def conflicted(*args, **kwargs):
            if kwargs.get("ready"):
                self.client.pr["mergeable_state"] = "dirty"
            return original(*args, **kwargs)
        self.patch(merger, "preflight", side_effect=conflicted)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("mergeable_state dirty", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_no_overlap_but_failed_or_missing_ci_is_refused_without_clear(self):
        main = self.main_commit({"docs/other.md": "x\n"})
        for name in ["failed", "missing"]:
            with self.subTest(name):
                self.client = FakeClient(self)
                self.client.actual_base = main
                if name == "failed":
                    self.client.run["conclusion"] = "failure"
                else:
                    self.client.gate_jobs = []
                self.output = self.output.with_name("no-ci-" + name)
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertNotIn("clear", result["error"])
                self.assertIs(result["main_moved"]["clear"], False)
                self.assertEqual(self.client.writes, [])

    def move_main_at_the_final_check(self, files, parent):
        original = merger.preflight

        def moved(*args, **kwargs):
            if kwargs.get("ready"):
                self.client.actual_base = self.main_commit(files, parent=parent)
            return original(*args, **kwargs)
        self.patch(merger, "preflight", side_effect=moved)

    def test_main_moving_onto_an_overlap_before_the_final_check_is_refused_naming_it(self):
        m1 = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        self.move_main_at_the_final_check({"source.txt": "main\n"}, m1)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("source.txt", result["error"])
        self.assertIn("Update branch", result["error"])
        self.assertNotIn("clear", result["error"])
        self.assertGreater(self.client.run_list_reads, 0)
        self.assertIs(result["main_moved"]["overlap"], True)
        self.assertIs(result["main_moved"]["clear"], False)
        self.assertEqual(self.client.writes, [])

    def test_main_moving_again_without_overlap_is_clear_for_the_newest_main(self):
        m1 = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        self.move_main_at_the_final_check({"docs/third.md": "y\n"}, m1)
        result = self.finish(automatic=True)
        m2 = self.client.actual_base
        self.assertEqual(result["status"], "clear", result.get("error"))
        self.assertIn(f"clear for main {m2}", result["error"])
        self.assertNotIn(m1, result["error"])
        self.assertEqual((result["main_moved"]["main_files"], result["main_moved"]["clear"]), (2, True))
        self.assertEqual(self.client.writes, [])

    def finish_after_main_moves_onto(self, final, suites=("cross-read-scan", "mobile"), skipped=None, local=None,
                                     shown=None):
        """make merge-pr's answer when main moves during the CI wait, onto a planner final(real) makes: the clear names
        that main, so its planner checks the run, not only the one at collection. The receipt ran suites, each job
        passed in GitHub's record but skipped. local(head) and shown(head), when given, are the local receipts the
        run's receipt holds and the PR page shows. Returns the answer and the main at collection."""
        self.pr_commit({"mobile/lib/screen.dart": "x\n"})
        m1 = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        real = merger.queue.planner
        self.patch(merger.queue.planner, "main_planner",
                   side_effect=lambda root, main: real if main == m1 else final(real))
        self.covering_receipt(list(suites))
        if local:
            self.client.receipt_patch["local_receipts"] = local(self.head)
        if shown:
            text = json.dumps(shown(self.head), indent=2) + "\n"
            self.client.pr_page = ("```harness-local-checks\n" + text + "```\n",
                                   '<pre lang="harness-local-checks" class="notranslate"><code class="notranslate">'
                                   + text + "</code></pre>")
        for job in self.client.gate_jobs:
            if job["name"] == skipped:
                job["conclusion"] = "skipped"
        self.move_main_at_the_final_check({"docs/third.md": "y\n"}, m1)
        return self.finish(automatic=True), m1

    def assert_the_final_mains_planner_needs_more(self, final, error, **run):
        result, m1 = self.finish_after_main_moves_onto(final, **run)
        m2 = self.client.actual_base
        self.assertNotEqual(m2, m1)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], f"main moved during the CI wait to {m2[:12]}; {error}: {WAY_ON}")
        self.assertIs(result["main_moved"]["clear"], False)
        self.assertEqual(self.client.writes, [])
        return result

    @staticmethod
    def with_desktop(real):
        """main's planner, selecting desktop for every diff too."""
        def pr_selection(root, base, head):
            paths, present, suites, reasons = real.pr_selection(root, base, head)
            return paths, present, set(suites) | {"desktop"}, reasons
        return types.SimpleNamespace(**dict(vars(real), pr_selection=pr_selection))

    def test_ci_that_ran_fewer_suites_than_the_final_mains_planner_selects_gets_no_clear(self):
        self.assert_the_final_mains_planner_needs_more(self.with_desktop, "this PR's CI ran fewer suites than main's "
                                                       "planner selects for its diff (missing: desktop)")

    def test_ci_that_ran_fewer_jobs_than_the_final_mains_planner_selects_gets_no_clear(self):
        def final(real):
            jobs = dict(real.JOBS, mobile=real.JOBS["mobile"] | {"mobile-extra"})
            return types.SimpleNamespace(**dict(vars(real), JOBS=jobs))
        self.assert_the_final_mains_planner_needs_more(final, "main's plan requires mobile-extra, and run 123 has no "
                                                       "such job")

    def test_main_moved_during_the_wait_and_the_final_mains_plan_needs_a_job_the_run_skipped_gets_no_clear(self):
        # The receipt lists desktop and its jobs passed; GitHub records desktop-tests skipped. Only the final main's
        # plan needs it.
        self.assert_the_final_mains_planner_needs_more(
            self.with_desktop, "main's plan requires desktop-tests, and it did not pass in run 123",
            suites=("cross-read-scan", "desktop", "mobile"), skipped="desktop-tests")

    @staticmethod
    def needs_cli_core(real):
        """main's planner, its local checks needing cli-core for every diff."""
        checks = types.SimpleNamespace(**dict(vars(real.local_checks), required_checks=lambda paths, core: ["cli-core"]))
        return types.SimpleNamespace(**dict(vars(real), local_checks=checks))

    @staticmethod
    def core_receipts(head):
        """A passed cli-core receipt at head, as local-checks.py --run prints it."""
        return [dict(check="cli-core", command="npm run test:core", cwd="cli", head=head, status="passed", passed=5,
                     platform="macos")]

    def test_main_moved_and_the_final_mains_local_checks_need_a_receipt_the_pr_page_lacks_gets_no_clear(self):
        # The run's receipt holds one: the PR's code's word, never read (#5281).
        self.assert_the_final_mains_planner_needs_more(
            self.needs_cli_core, "Missing or invalid local check receipts: cli-core (missing). Run python3 scripts/local-checks.py "
                                 "--run on the tested commit and paste its output into the PR body. Main's local checks "
                                 "need them for this PR's diff", local=self.core_receipts)

    def test_main_moved_and_the_final_mains_local_checks_take_the_receipt_the_pr_page_shows(self):
        # The run's receipt holds none.
        result, _ = self.finish_after_main_moves_onto(self.needs_cli_core, shown=self.core_receipts)
        self.assertEqual(result["status"], "clear", result.get("error"))
        # Read once: main at collection needs no local check for the diff.
        self.assertEqual(self.client.pr_reads, [("api", "repos/owner/repo/pulls/5",
                                                 "-H", "Accept: application/vnd.github.full+json",
                                                 "-H", "X-GitHub-Api-Version: 2022-11-28")])
        self.assertEqual(self.client.writes, [])

    def assert_reuse_refused_after_the_ci_wait(self, collected):
        # main's planner verified the reuse against the main read at collection, not the one the merge would land on.
        self.reused_receipt()
        loader, _, _ = self.main_planner(lambda receipt: receipt["reused"])
        self.client.actual_base = collected
        self.move_main_at_the_final_check({"docs/third.md": "y\n"}, collected)
        result = self.finish(automatic=True)
        # The final main's planner is never loaded: the reuse refuses first.
        self.assertEqual([call.args for call in loader.call_args_list], [(self.root, collected)] * 2)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "main moved during the CI wait; run the helper again")
        self.assertIs(result["main_moved"]["overlap"], False)
        self.assertIs(result["main_moved"]["clear"], False)
        self.assertEqual(self.client.writes, [])

    @needs_attr_source
    def test_main_moving_again_during_the_ci_wait_refuses_reused_results_without_clear(self):
        self.assert_reuse_refused_after_the_ci_wait(self.main_commit({"docs/other.md": "x\n"}))

    @needs_attr_source
    def test_main_moving_first_during_the_ci_wait_refuses_reused_results_without_clear(self):
        self.assert_reuse_refused_after_the_ci_wait(self.base)

    def test_the_clear_answer_exits_4_and_every_other_refusal_keeps_not_merged_and_exits_1(self):
        self.patch(merger.ci, "Client", side_effect=lambda *args: self.client)
        self.patch(merger.Path, "cwd", return_value=self.root)
        self.patch(merger, "__file__", new=str(self.root / "scripts/merge-validated-pr.py"))
        printed = self.patch(merger, "print", create=True)
        main = self.main_commit({"docs/other.md": "x\n"})
        overlapping = self.main_commit({"source.txt": "main\n"})

        def run(name, actual_base, **client):
            self.client = FakeClient(self)
            self.client.required_gate, self.client.actual_base = True, actual_base
            for key, value in client.items():
                setattr(self.client, key, value)
            self.output = self.output.with_name("main-" + name)
            self.at_main()
            argv = ["merge-validated-pr.py", "5", "--reviewed-head", self.head, "--reviewed-base", self.base,
                    "--merge", "--output", str(self.output)]
            with mock.patch.object(merger.sys, "argv", argv):
                code = merger.main()
            return code, json.loads((self.output / "receipt.json").read_text())

        code, result = run("clear", main)
        self.assertEqual((code, result["status"]), (4, "clear"))
        printed.assert_any_call(result["error"], file=merger.sys.stderr)
        self.assertIn(f"--match-head-commit {self.head}", result["error"])
        self.assertEqual(self.client.writes, [])
        failed = dict(FakeClient(self).run, conclusion="failure")
        for name, actual_base, client in [("overlap", overlapping, {}), ("failed-ci", main, dict(run=failed))]:
            with self.subTest(name):
                code, result = run(name, actual_base, **client)
                self.assertEqual((code, result["status"]), (1, "not_merged"))
                self.assertNotIn("clear", result["error"])
                self.assertEqual(self.client.writes, [])

    def test_a_mains_planner_that_cannot_count_components_leaves_them_unknown(self):
        # A planner may predate owners(); the count is a measure, never the decision.
        def broken(path):
            raise KeyError(path)
        for name, planner in [("no owners", types.SimpleNamespace()), ("owners fails", types.SimpleNamespace(owners=broken))]:
            with self.subTest(name):
                self.patch(merger.queue.planner, "main_planner", return_value=planner)
                self.client = FakeClient(self)
                self.client.actual_base = self.main_commit({"source.txt": "main\n"})
                self.output = self.output.with_name("components-" + name.replace(" ", "-"))
                result = self.finish(automatic=True)
                self.assertEqual(result["status"], "not_merged")
                self.assertIn("source.txt", result["error"])
                self.assertIs(result["main_moved"]["overlap"], True)
                self.assertIsNone(result["main_moved"]["overlapping_components"])
                self.assertEqual(self.client.writes, [])

    def assert_undecided(self, result, error):
        self.assertEqual(result["status"], "not_merged")
        self.assertIn(error, result["error"])
        self.assertNotIn("clear", result["error"])
        self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))

    def test_a_malformed_main_ref_is_refused_before_git_reads_it(self):
        main = self.main_commit({"docs/other.md": "x\n"})
        cases = [("option", "--upload-pack=touch pwned", "commit", "refs/heads/main"),
                 ("upper", "A" * 40, "commit", "refs/heads/main"), ("short", "abc", "commit", "refs/heads/main"),
                 ("not-text", None, "commit", "refs/heads/main"), ("tag", "d" * 40, "tag", "refs/heads/main"),
                 ("other-ref", main, "commit", "refs/heads/main-old")]  # a valid commit, of another branch
        for name, sha, kind, ref in cases:
            with self.subTest(name):
                self.client = FakeClient(self)
                self.client.actual_base, self.client.main_type, self.client.main_ref = sha, kind, ref
                self.output = self.output.with_name("ref-" + name)
                result = self.finish(automatic=True)
                self.assert_undecided(result, "could not be read")
                self.assertNotIn("main_moved", result)
        self.assertFalse((self.root / "pwned").exists())

    def test_main_missing_locally_is_fetched_from_origin_by_sha(self):
        # The PM fetched origin/main, then main moved again during the CI wait: its commit is not in this clone yet.
        origin = Path(self.tmp.name) / "origin.git"
        git_fixture.clone(self.root, origin, "--bare")
        main = self.main_commit({"source.txt": "main\n"}, repo=origin)
        git_fixture.git(origin, "update-ref", "refs/heads/main", main)
        self.git("remote", "add", "origin", str(origin))
        original = merger.preflight

        def moved(*args, **kwargs):
            if kwargs.get("ready"):
                self.client.actual_base = main
            return original(*args, **kwargs)
        self.patch(merger, "preflight", side_effect=moved)

        def here():
            return subprocess.run(["git", "cat-file", "-e", f"{main}^{{commit}}"], cwd=self.root,
                                  capture_output=True).returncode == 0
        self.assertFalse(here())
        result = self.finish(automatic=True)
        self.assertTrue(here())
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("source.txt", result["error"])
        self.assertIs(result["main_moved"]["overlap"], True)

    def test_main_is_fetched_by_sha_only_bounded_and_never_prompting(self):
        main = "d" * 40
        self.patch(merger.queue, "has_commit", side_effect=[False, True])
        popen = self.patch(merger.subprocess, "Popen")
        fetch = popen.return_value.__enter__.return_value
        fetch.wait.return_value = 0
        self.assertTrue(merger.fetched(self.root, main))
        popen.assert_called_once()
        fetch.wait.assert_called_once_with(timeout=60)
        args, kwargs = popen.call_args
        self.assertEqual(args[0], ["git", "fetch", "--quiet", "--no-tags", "--no-recurse-submodules",
                                   "--no-auto-maintenance", "origin", main])
        # A new session has no terminal, and neither git nor ssh has an askpass program to ask with.
        self.assertEqual((kwargs["cwd"], kwargs["stdin"], kwargs.get("start_new_session")),
                         (self.root, subprocess.DEVNULL, True))
        self.assertEqual({name: kwargs["env"].get(name) for name in
                          ["GIT_TERMINAL_PROMPT", "GCM_INTERACTIVE", "GIT_ASKPASS", "SSH_ASKPASS_REQUIRE"]},
                         dict(GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never", GIT_ASKPASS="", SSH_ASKPASS_REQUIRE="never"))
        fetch.wait.return_value = 128
        self.patch(merger.queue, "has_commit", side_effect=[False, True])
        self.assertFalse(merger.fetched(self.root, main))

    def fake_git_with_a_child(self, child=True):
        """Puts a fake git first on PATH that starts a child, as git starts ssh. Returns a read of the pipe both hold
        open: it reads to its end once both are gone."""
        folder = Path(self.tmp.name)
        fake, hold = folder / "bin", folder / "hold"
        fake.mkdir()
        (fake / "git").write_text('#!/bin/sh\nexec >"$HOLD"\n' + ("sleep 60 &\n" if child else "")
                                  + "echo ready\nexec sleep 60\n")
        (fake / "git").chmod(0o755)
        os.mkfifo(hold)
        reader = os.open(hold, os.O_RDONLY | os.O_NONBLOCK)
        self.addCleanup(os.close, reader)
        env = mock.patch.dict(os.environ, PATH=f"{fake}{os.pathsep}{os.environ['PATH']}", HOLD=str(hold))
        env.start()
        self.addCleanup(env.stop)

        def read():
            self.assertTrue(select.select([reader], [], [], 30)[0], "the fake git or its child still runs")
            return os.read(reader, 64)
        return read

    def assert_a_fetch_over_its_time_is_killed(self, child):
        read = self.fake_git_with_a_child(child)
        ready = []

        class Started(subprocess.Popen):
            def wait(self, timeout=None):
                if timeout is not None:  # the bounded wait starts once the fake git has started its child
                    ready.append(read())
                return super().wait(timeout)
        self.patch(merger.subprocess, "Popen", new=Started)
        self.patch(merger, "FETCH_SECONDS", new=0.2)
        self.patch(merger.queue, "has_commit", return_value=False)
        self.assertFalse(merger.fetched(self.root, "d" * 40))
        self.assertEqual(ready, [b"ready\n"])
        self.assertEqual(read(), b"")  # the pipe's end: no process the fetch started is left

    def test_a_fetch_over_its_time_is_killed_with_every_process_it_started(self):
        # A helper git starts (ssh, a credential helper) shares its process group; killing git alone would leave it.
        self.assert_a_fetch_over_its_time_is_killed(child=True)

    def test_a_fetch_over_its_time_is_killed_where_there_is_no_process_group_kill(self):
        # Windows has no os.killpg: the fetch itself is killed.
        for module in [merger, merger.queue]:
            self.patch(module, "os", new=without_killpg())
        self.assert_a_fetch_over_its_time_is_killed(child=False)

    def test_a_fetch_interrupted_while_it_runs_is_killed_with_every_process_it_started(self):
        # In its own session the fetch never gets the terminal's Ctrl-C, and Popen's exit waits for it only briefly.
        read = self.fake_git_with_a_child()
        ready = []

        class Interrupted(subprocess.Popen):
            def wait(self, timeout=None):
                if timeout is not None:  # Ctrl-C once the fake git has started its child
                    ready.append(read())
                    raise KeyboardInterrupt
                return super().wait(timeout)
        self.patch(merger.subprocess, "Popen", new=Interrupted)
        self.patch(merger.queue, "has_commit", return_value=False)
        with self.assertRaises(KeyboardInterrupt):
            merger.fetched(self.root, "d" * 40)
        self.assertEqual(ready, [b"ready\n"])
        self.assertEqual(read(), b"")  # the pipe's end: no process the fetch started is left

    def test_a_fetch_whose_group_cannot_be_killed_keeps_the_ctrl_c(self):
        # On macOS, killpg of a group left with only zombies raises PermissionError: Ctrl-C must still stop the helper.
        popen = self.patch(merger.subprocess, "Popen")
        popen.return_value.__exit__.return_value = False
        fetch = popen.return_value.__enter__.return_value
        fetch.returncode, fetch.wait.side_effect = None, KeyboardInterrupt
        killpg = self.patch(merger.os, "killpg", side_effect=PermissionError)
        self.patch(merger.queue, "has_commit", return_value=False)
        with self.assertRaises(KeyboardInterrupt):
            merger.fetched(self.root, "d" * 40)
        killpg.assert_called_once_with(fetch.pid, signal.SIGKILL)

    def test_main_the_helper_cannot_read_or_that_was_rewritten_is_refused_without_clear(self):
        # A main commit this clone cannot read or fetch can only be met at the final check: the checkout is at the first.
        with self.assertRaisesRegex(ValueError, r"^main moved since review and its commit d{40} could not be read; "
                                                r"no direct path\. Run the helper again\.$"):
            merger.compare_with_main(self.root, self.head, self.base, "d" * 40)
        moved = lambda: self.main_commit({"docs/other.md": "x\n"})
        cases = [("rewritten", lambda: self.git("commit-tree", self.tree, "-m", "rewritten"), None, "no longer contains"),
                 # The file lists cannot be read: git fails.
                 ("git-fails", moved, subprocess.CalledProcessError(128, ["git", "diff"]), "could not be compared")]
        for name, main, failure, error in cases:
            with self.subTest(name):
                self.client = FakeClient(self)
                self.client.actual_base = main()
                self.output = self.output.with_name("undecided-" + name)
                with mock.patch.object(merger.queue.planner, "changed_paths", side_effect=failure,
                                       wraps=merger.queue.planner.changed_paths):
                    result = self.finish(automatic=True)
                self.assert_undecided(result, error)
                self.assertTrue(result["error"].startswith("main moved since review"))
                self.assertEqual(result["main_moved"], {"overlap": None, "clear": False})

    def test_a_criss_cross_history_with_two_merge_bases_is_refused_without_clear(self):
        # The PR merged main's a1 while main merged the PR's b1: no single newest main the head contains.
        self.pr_commit({"docs/b.md": "b\n"})
        b1 = self.head
        a1 = self.main_commit({"docs/a.md": "a\n"})
        self.git("checkout", "-q", "--detach", self.head)  # the builder's merge; finish() checks main out again
        self.git("merge", "--no-edit", "-q", a1)
        self.head = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.client = FakeClient(self)
        self.client.actual_base = self.git("commit-tree", self.tree, "-p", a1, "-p", b1, "-m", "main merges the PR")
        self.assertEqual(len(self.git("merge-base", "--all", self.head, self.client.actual_base).split()), 2)
        result = self.finish(automatic=True)
        self.assert_undecided(result, "more than one merge base")
        self.assertTrue(result["error"].startswith("main moved since review"))
        self.assertEqual(result["main_moved"], {"overlap": None, "clear": False})

    def test_a_file_list_over_the_bound_is_refused_without_clear(self):
        self.patch(merger, "FILES_MAX", new=1)
        cases = [("main", {}, {"docs/a.md": "a\n", "docs/b.md": "b\n"}), ("pr", {"docs/a.md": "a\n"}, {"docs/c.md": "c\n"})]
        for name, pr, main in cases:
            with self.subTest(name):
                if pr:
                    self.pr_commit(pr)
                self.client = FakeClient(self)
                self.client.actual_base = self.main_commit(main)
                self.output = self.output.with_name("bound-" + name)
                result = self.finish(automatic=True)
                self.assert_undecided(result, "over 1 files")
                self.assertTrue(result["error"].startswith("main moved since review"))
                self.assertEqual(result["main_moved"], {"overlap": None, "clear": False})

    def test_the_helper_runs_only_from_a_clean_checkout_of_mains_live_commit(self):
        # make merge-pr runs main's code; no file of the PR runs, so the checkout is never at its head.
        at_main = f"run make merge-pr from a clean checkout of origin/main at {self.base[:12]}"
        self.git("checkout", "-q", "--detach", self.head)
        with self.assertRaisesRegex(ValueError, f"^{at_main}$"):
            merger.preflight(self.client, self.root, 5, self.head, self.base)
        self.git("checkout", "-q", "--detach", self.base)
        (self.root / "unreviewed.txt").write_text("change\n")
        with self.assertRaisesRegex(ValueError, f"^{at_main}$"):
            merger.preflight(self.client, self.root, 5, self.head, self.base)
        (self.root / "unreviewed.txt").unlink()
        # main moved past the checkout: an older main's code is not main's.
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        with self.assertRaisesRegex(ValueError, f"^run make merge-pr from a clean checkout of origin/main at {main[:12]}$"):
            merger.preflight(self.client, self.root, 5, self.head, self.base)
        self.git("checkout", "-q", "--detach", main)
        self.assertEqual(merger.preflight(self.client, self.root, 5, self.head, self.base)[1], main)

    def test_a_checkout_off_main_is_refused_before_ci(self):
        self.git("checkout", "-q", "--detach", self.head)
        self.client.required_gate = True
        result = merger.finish(self.client, self.root, 5, None, None, self.head, self.base, self.output, merge=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertIn("clean checkout of origin/main", result["error"])
        self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))

    def test_a_pr_head_missing_from_the_clone_is_refused_saying_to_fetch_it(self):
        missing = "d" * 40
        self.client.pr["head"]["sha"] = missing
        with self.assertRaisesRegex(ValueError, r"git fetch origin pull/5/head"):
            merger.preflight(self.client, self.root, 5, missing, self.base)

    def test_reviewed_head_must_include_reviewed_main(self):
        unrelated = self.git("commit-tree", self.tree, "-m", "unrelated")
        self.base = self.client.actual_base = unrelated
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(self.client.writes, [])

    def test_failed_ci_and_missing_required_jobs_block_merge(self):
        self.client.run["conclusion"] = "failure"
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(self.client.writes, [])
        self.output = self.output.with_name("missing-job")
        self.client.run["conclusion"] = "success"
        self.client.jobs = []
        result = self.finish()
        self.assertIn("missing jobs", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_ci_for_a_different_tree_is_retained_but_cannot_merge(self):
        self.client.run["head_sha"] = self.base
        for job in self.client.jobs:
            job["head_sha"] = self.base
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(self.client.writes, [])
        evidence = json.loads((self.output / "ci/receipt.json").read_text())
        self.assertEqual(evidence["status"], "source_review_required")

    def test_movement_after_ci_verification_is_rechecked_before_write(self):
        original = merger.preflight

        def moved(*args, **kwargs):
            if kwargs.get("ready"):
                self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
            return original(*args, **kwargs)

        self.patch(merger, "preflight", side_effect=moved)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "clear")
        self.assertIn("main moved", result["error"])
        self.assertIn(f"clear for main {self.client.actual_base}", result["error"])
        self.assertEqual(self.client.writes, [])

    def test_a_reviewed_source_that_changed_on_a_moved_main_is_refused_without_clear(self):
        self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        original = merger.preflight

        def changed(*args, **kwargs):
            if kwargs.get("ready"):
                self.client.pr["html_url"] = "https://github.com/owner/repo/pull/6"
            return original(*args, **kwargs)
        self.patch(merger, "preflight", side_effect=changed)
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "reviewed source changed before merge")
        self.assertIs(result["main_moved"]["clear"], False)
        self.assertEqual(self.client.writes, [])

    def test_unknown_or_blocked_github_mergeability_never_bypasses_rules(self):
        for state in ["unknown", "blocked", "unstable", "dirty", "behind"]:
            self.output = Path(self.tmp.name) / state
            self.client.pr["mergeable_state"] = state
            result = self.finish()
            self.assertEqual(result["status"], "not_merged")
        self.assertEqual(self.client.writes, [])

    def test_lost_merge_response_is_resolved_by_reading_the_same_pr(self):
        self.client.behavior = "timeout_after_merge"
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertIn("merge_request_error", result)
        self.assertEqual(len(self.client.writes), 1)

    def test_unconfirmed_request_is_retained_and_never_submitted_twice(self):
        self.client.behavior = "timeout_before_merge"
        result = self.finish()
        self.assertEqual(result["status"], "merge_not_confirmed")
        self.assertIn("inspect this same PR", result["error"])
        self.assertIn("merge_requested_at", result)
        self.assertEqual(len(self.client.writes), 1)

    def test_different_merged_tree_requires_review_instead_of_false_success(self):
        self.client.merged_tree = self.git("rev-parse", f"{self.base}^{{tree}}")
        result = self.finish()
        self.assertEqual(result["status"], "merged_source_review_required")
        self.assertFalse(result["merge"]["same_tested_tree"])
        self.assertEqual(len(self.client.writes), 1)

    def test_changed_head_or_target_during_write_cannot_claim_tested_merge(self):
        for behavior in ["retarget_during_merge", "head_change_during_merge", "wrong_response_sha"]:
            with self.subTest(behavior=behavior):
                self.output = Path(self.tmp.name) / behavior
                self.client = FakeClient(self)
                self.client.behavior = behavior
                result = self.finish()
                self.assertEqual(result["status"], "merge_not_confirmed")
                self.assertEqual(len(self.client.writes), 1)

    def test_bad_artifact_stops_before_merge_and_preserves_failure_receipt(self):
        self.patch(merger.ci, "collect", side_effect=merger.ci.zipfile.BadZipFile("bad artifact"))
        result = self.finish()
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(result["error"], "bad artifact")
        self.assertEqual(self.client.writes, [])


class MakeTargetTests(unittest.TestCase):
    """make's Python targets run only the reviewed source: no module a PR adds beside it, no bytecode a PR commits."""

    def merge_pr(self, plant, args="--help", target="merge-pr"):
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as folder:
            copy, temporary = Path(folder) / "clone", Path(folder) / "tmp"
            temporary.mkdir()
            shutil.copytree(root / "scripts", copy / "scripts", ignore=shutil.ignore_patterns("tests", "__pycache__"))
            shutil.copy(root / "Makefile", copy)
            plant(copy / "scripts")
            # A folder's mtime changes when an entry is made or removed in it: the bytecode folder was made here.
            os.utime(temporary, (1_000_000_000, 1_000_000_000))
            done = subprocess.run(["make", "--no-print-directory", target, f"ARGS={args}"], cwd=copy, timeout=60,
                                  env=dict(os.environ, TMPDIR=str(temporary)), capture_output=True, text=True)
            self.assertNotEqual(temporary.stat().st_mtime, 1_000_000_000)
            self.assertEqual(list(temporary.iterdir()), [])  # the bytecode folder is removed, pass or fail
        return done

    def test_a_newer_makefile_source_never_remakes_the_makefile(self):
        # make never remakes the Makefile: its built-in rules would, from a newer Makefile.sh (or an SCCS or RCS
        # file where get or co exists), and then run the planted recipe.
        def plant(scripts):
            planted = scripts.parent / "Makefile.sh"
            planted.write_text("merge-pr:\n\t@echo planted recipe ran\n")
            os.utime(scripts.parent / "Makefile", (1_000_000_000, 1_000_000_000))
            os.utime(planted, (1_100_000_000, 1_100_000_000))
        done = self.merge_pr(plant)
        self.assertNotIn("planted recipe ran", done.stdout)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("usage: merge-validated-pr.py", done.stdout)

    def test_a_module_beside_the_helper_never_shadows_a_standard_one(self):
        def plant(scripts):
            (scripts / "json.py").write_text("print('planted json ran')\nraise SystemExit(7)\n")
        done = self.merge_pr(plant)
        self.assertNotIn("planted json ran", done.stdout)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("usage: merge-validated-pr.py", done.stdout)

    def test_the_other_python_targets_run_isolated_too(self):
        def plant(scripts):
            (scripts / "json.py").write_text("print('planted json ran')\nraise SystemExit(7)\n")
        for target, script in [("validate", "validate-change.py"), ("desktop-test", "test-desktop.py")]:
            with self.subTest(target):
                done = self.merge_pr(plant, target=target)
                self.assertNotIn("planted json ran", done.stdout)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertIn(f"usage: {script}", done.stdout)

    def test_committed_bytecode_never_runs_in_place_of_the_reviewed_source(self):
        tag = subprocess.check_output(["python3", "-I", "-c", "import sys; print(sys.implementation.cache_tag)"],
                                      text=True, timeout=30).strip()

        def plant(scripts):
            source = scripts.parent / "planted.py"
            source.write_text("print('planted bytecode ran')\nraise SystemExit(8)\n")
            py_compile.compile(str(source), cfile=str(scripts / "__pycache__" / f"record-ci-validation.{tag}.pyc"),
                               invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH, doraise=True)
        done = self.merge_pr(plant)
        self.assertNotIn("planted bytecode ran", done.stdout)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_an_interrupted_target_leaves_no_bytecode_folder(self):
        # Ctrl-C signals the whole foreground group: make, its shell and the helper.
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as folder:
            temporary, fake = Path(folder) / "tmp", Path(folder) / "bin"
            temporary.mkdir()
            fake.mkdir()
            shutil.copy(root / "Makefile", folder)
            (fake / "python3").write_text("#!/bin/sh\necho started\nexec sleep 60\n")
            (fake / "python3").chmod(0o755)
            env = dict(os.environ, TMPDIR=str(temporary), PATH=f"{fake}{os.pathsep}{os.environ['PATH']}")
            with subprocess.Popen(["make", "--no-print-directory", "merge-pr"], cwd=folder, env=env, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True) as make:
                self.assertIn("started\n", iter(make.stdout.readline, ""))  # read past the recipe make prints
                self.assertEqual(len(list(temporary.iterdir())), 1)
                os.killpg(make.pid, signal.SIGINT)
                make.communicate(timeout=30)
            self.assertNotEqual(make.returncode, 0)
            self.assertEqual(list(temporary.iterdir()), [])

    def test_make_runs_the_scripts_beside_its_own_makefile(self):
        # make -f from another folder runs the Makefile's own scripts, never the working folder's.
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as folder:
            copy, elsewhere = Path(folder) / "copy", Path(folder) / "elsewhere"
            copy.mkdir()
            elsewhere.mkdir()
            shutil.copy(root / "Makefile", copy)
            for target, script in [("merge-pr", "merge-validated-pr.py"), ("validate", "validate-change.py"),
                                   ("desktop-test", "test-desktop.py")]:
                with self.subTest(target):
                    done = subprocess.run(["make", "--no-print-directory", "-n", "-f", str(copy / "Makefile"), target],
                                          cwd=elsewhere, capture_output=True, text=True, timeout=60)
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertIn(f'"{copy}/scripts/{script}"', done.stdout)

    def test_the_helpers_failure_still_fails_the_target(self):
        done = self.merge_pr(lambda scripts: None, args="0 --reviewed-head x --reviewed-base y")
        self.assertEqual(done.returncode, 2)
        self.assertIn("supply positive IDs", done.stderr)
        self.assertIn("Error 2", done.stderr)


class FakeClient:
    repository = "owner/repo"

    def __init__(self, fixture):
        self.fixture, self.actual_base, self.main_type, self.main_ref = fixture, fixture.base, "commit", "refs/heads/main"
        self.deadline, self.run_reads = 0, 0
        self.writes, self.behavior = [], "success"
        self.merged_sha, self.merged_tree = "c" * 40, fixture.tree
        self.tested_tree = fixture.tree
        self.required_gate, self.run_list_reads, self.superseding_run = False, 0, None
        self.rules, self.receipt_patch = [], {}
        # Runs newer than self.run on the same head, and each run's ci-plan draft flag (no entry: still planning).
        self.newer_runs, self.plans, self.archives = [], {}, {}
        self.plan_fields, self.plan_artifact_patch = {}, {}
        # The PR's body and the page GitHub renders from it, as its pulls API answers them with the full media type
        # (None: no body). And each such read's arguments.
        self.pr_page, self.pr_reads = None, []
        self.commits = [dict(sha=fixture.head, author=None, commit=dict(message="reviewed", author=dict(name="Fixture", email="fixture@example.test")))]
        self.pr = dict(number=5, title="Fixture", user=dict(login="fixture"), state="open", draft=False, merged=False, mergeable=True, mergeable_state="clean",
                       html_url="https://github.com/owner/repo/pull/5", head=dict(sha=fixture.head),
                       base=dict(sha=fixture.base, ref="main", repo=dict(full_name=self.repository)))
        self.run = dict(id=123, repository=dict(full_name=self.repository), path=".github/workflows/ci.yml",
                        event="pull_request",
                        head_sha=fixture.head, run_attempt=1, status="completed", conclusion="success",
                        html_url="https://github.com/owner/repo/actions/runs/123",
                        created_at="2026-10-03T00:00:00Z", updated_at="2026-10-03T00:01:00Z",
                        referenced_workflows=[dict(path="owner/repo/.github/workflows/windows.yml@refs/pull/5/merge",
                                                   ref="refs/pull/5/merge", sha="9" * 40)])
        # The automatic run tested GitHub's merge of the head into main, and took its workflows from it.
        self.merge_commit = dict(sha="9" * 40, tree=dict(sha="8" * 40),
                                 parents=[dict(sha=fixture.base), dict(sha=fixture.head)])
        self.jobs = [dict(id=1, name="process-checks", run_id=123, run_attempt=1, head_sha=fixture.head,
                          status="completed", conclusion="success", steps=[],
                          started_at="2026-10-03T00:00:01Z", completed_at="2026-10-03T00:01:00Z")]
        # main's plan requires its own job on the legacy path too.
        self.jobs.append(dict(self.jobs[0], id=0, name="plan"))
        # GitHub's record of an automatic run's jobs.
        self.gate_jobs = [dict(self.jobs[0], id=index, name=name)
                          for index, name in enumerate(["plan", "process-checks", "ci/required"], start=2)]
        # The earlier run a reused suite rests on, and GitHub's record of its jobs.
        self.earlier, self.earlier_jobs = None, []

    def api(self, path):
        if path.startswith("pulls/5/commits"):
            if isinstance(self.commits, Exception):
                raise self.commits
            return copy.deepcopy(self.commits) if path.endswith("page=1") else []
        if path == "rules/branches/main":
            return copy.deepcopy(self.rules)
        if path == "pulls/5":
            return copy.deepcopy(self.pr)
        if path == "git/ref/heads/main":
            return dict(ref=self.main_ref, object=dict(type=self.main_type, sha=self.actual_base))
        if path == "actions/runs/123":
            self.run_reads += 1
            return copy.deepcopy(self.run)
        if self.earlier and path == f"actions/runs/{self.earlier['id']}":
            return copy.deepcopy(self.earlier)
        if path == f"git/commits/{self.merged_sha}":
            return dict(sha=self.merged_sha, tree=dict(sha=self.merged_tree), parents=[dict(sha=self.actual_base)])
        if path == f"git/commits/{self.fixture.head}":
            return dict(sha=self.fixture.head, tree=dict(sha=self.tested_tree))
        if path == f"git/commits/{self.merge_commit['sha']}":
            return copy.deepcopy(self.merge_commit)
        raise AssertionError(path)

    def pages(self, path, key):
        if key == "workflow_runs":
            self.run_list_reads += 1
            return copy.deepcopy(self.newer_runs + [self.superseding_run if self.run_list_reads > 1 and self.superseding_run else self.run])
        assert key in {"jobs", "artifacts"}, key
        run_id = int(path.split("/")[2])
        if key == "artifacts":
            plans = [self.plan_artifact(run_id)] if run_id in self.plans else []
            return plans + (self.gate_artifacts() if self.required_gate and run_id == 123 else [])
        if self.earlier and run_id == self.earlier["id"]:
            return copy.deepcopy(self.earlier_jobs)
        return copy.deepcopy(self.gate_jobs if self.required_gate else self.jobs)

    def plan_artifact(self, run_id):
        plan = dict(dict(schema=1, kind="ci-plan", event="pull_request", head=self.fixture.head,
                         draft=self.plans[run_id]), **self.plan_fields)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as bundle:
            bundle.writestr("ci-plan.json", json.dumps(plan))
        archive = self.archives[1000 + run_id] = buf.getvalue()
        return dict(dict(id=1000 + run_id, name="ci-plan", expired=False, size_in_bytes=len(archive),
                         workflow_run=dict(id=run_id, head_sha=self.fixture.head),
                         digest="sha256:" + hashlib.sha256(archive).hexdigest()), **self.plan_artifact_patch)

    def gate_artifacts(self):
        receipt = dict(schema=1, kind="ci-required", status="passed", source_sha=self.fixture.head,
                       source_tree=self.tested_tree, event="pull_request", run_id=123, run_attempt=1,
                       suites=[], required_jobs=["process-checks"],
                       results={"plan": "success", "process-checks": "success"})
        receipt.update(self.receipt_patch)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as bundle:
            bundle.writestr("ci-required.json", json.dumps(receipt))
        archive = self.archives[20] = buf.getvalue()
        return [dict(id=20, name="ci-required", expired=False, size_in_bytes=len(archive),
                     workflow_run=dict(id=123, head_sha=self.fixture.head),
                     digest="sha256:" + hashlib.sha256(archive).hexdigest())]

    def command(self, *args, binary=False):
        if binary and args[1] == f"repos/{self.repository}/pulls/5":
            self.pr_reads.append(args)
            body, page = self.pr_page or (None, None)
            return json.dumps(dict(self.pr, body=body, body_html=page)).encode()
        if binary:
            artifact = int(args[1].split("/")[-2])
            assert args == ("api", f"repos/owner/repo/actions/artifacts/{artifact}/zip")
            return self.archives[artifact]
        self.writes.append(args)
        before = json.loads((self.fixture.output / "receipt.json").read_text())
        assert before["status"] == "merge_requested" and before["reviewed_head"] == self.fixture.head
        if self.behavior == "timeout_before_merge":
            raise subprocess.TimeoutExpired("gh", 30)
        self.pr.update(merged=True, state="closed", merge_commit_sha=self.merged_sha,
                       merged_at="2026-10-03T00:01:10Z")
        if self.behavior == "timeout_after_merge":
            raise subprocess.TimeoutExpired("gh", 30)
        if self.behavior == "retarget_during_merge":
            self.pr["base"]["ref"] = "other"
        if self.behavior == "head_change_during_merge":
            self.pr["head"]["sha"] = "b" * 40
        return dict(sha="f" * 40 if self.behavior == "wrong_response_sha" else self.merged_sha, merged=True, message="merged")


if __name__ == "__main__":
    unittest.main()
