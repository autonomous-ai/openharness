from collections import Counter
import copy
import errno
import hashlib
import html
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import tempfile
import types
import unittest
from unittest import mock
import zipfile

spec = importlib.util.spec_from_file_location("queue_merge", Path(__file__).resolve().parents[1] / "queue-validated-pr.py")
queue = importlib.util.module_from_spec(spec)
spec.loader.exec_module(queue)

GIT = queue.git_version() or (0, 0)
# A real pr_tree reads the PR's files with GIT_ATTR_SOURCE, which an older git refuses.
needs_attr_source = unittest.skipIf(GIT < queue.ATTR_SOURCE_GIT, "needs git 2.41 or newer: GIT_ATTR_SOURCE")
WAY_ON = "press Update branch and merge once CI is green on the new head"
# The run check's counts of rows within the suites and of local checks, for a run that runs none of windows-e2e, Device
# builds or linux-e2e, of a diff that needs no local check.
NO_ROWS = dict(arm64_jobs=0, build_rows=0, linux_shards=0, linux_files=0, shard_artifacts=0, local_checks=0)
CORE_LISTS = queue.planner.local_checks.CORE_LISTS
# Where linux-e2e's Vitest runs on GitHub's runner for the fixture's owner/repo, and main's canary, cli/-relative.
LINUX_E2E_ROOT = "/home/runner/work/repo/repo/cli"
CANARY = "e2e/twoAccounts.spike.e2e.ts"
# How make merge-pr reads PR 5 for its local-check receipts: as CI's process checks read it, the page a person reads
# beside the body.
PR_READ = ("api", "repos/owner/repo/pulls/5", "-H", "Accept: application/vnd.github.full+json",
           "-H", "X-GitHub-Api-Version: 2022-11-28")
# That answer's page renders a fenced block in this snippet div (test_local_checks.py).
SNIPPET = ('<div class="snippet-clipboard-content notranslate position-relative overflow-auto"><pre '
           'lang="harness-local-checks" class="notranslate"><code class="notranslate">{}</code></pre></div>')


def receipt_page(receipts):
    """A PR body holding receipts as local-checks.py --run prints them, and the page GitHub renders from it."""
    text = json.dumps(receipts, indent=2) + "\n"
    return ("Tested\n\n```harness-local-checks\n" + text + "```\n",
            '<p dir="auto">Tested</p>\n' + SNIPPET.format(html.escape(text, quote=False)))


def without_killpg():
    """os as Windows has it: no os.killpg."""
    module = types.ModuleType("os")
    module.__dict__.update((name, value) for name, value in vars(os).items() if name != "killpg")
    return module


class PRFixture(unittest.TestCase):
    """A PR of one reviewed commit on main's base, and the GitHub of its runs."""
    BASE_FILES = {}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "source"
        self.root.mkdir()
        self.git("init", "-q")
        self.git("config", "user.email", "fixture@example.test")
        self.git("config", "user.name", "Fixture")
        (self.root / "source.txt").write_text("base")
        # main's local checks read the core lists from the head.
        for path, text in {**dict.fromkeys(CORE_LISTS, ""), **self.BASE_FILES}.items():
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            (self.root / path).write_text(text)
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD")
        (self.root / "source.txt").write_text("reviewed")
        self.git("commit", "-qam", "reviewed")
        self.head = self.git("rev-parse", "HEAD")
        # The PM's checkout: main's commit, the PR's commits fetched beside it.
        self.git("checkout", "-q", "--detach", self.base)
        self.output = Path(self.tmp.name) / "result"
        self.client = FakeClient(self)
        for patcher in [mock.patch.object(queue.time, "sleep"), mock.patch("builtins.print"),
                        # main's commit holds this planner: the fixture's commits carry no scripts/ to load it from.
                        mock.patch.object(queue.planner, "main_planner", return_value=queue.planner)]:
            patcher.start()
            self.addCleanup(patcher.stop)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, stderr=subprocess.PIPE, text=True).strip()

    def pr_commit(self, path, text, executable=False):
        """The PR's next commit; the checkout goes back to main."""
        self.git("checkout", "-q", "--detach", self.head)
        (self.root / path).parent.mkdir(parents=True, exist_ok=True)
        (self.root / path).write_text(text)
        if executable:
            (self.root / path).chmod(0o755)
        self.git("add", "--", path)
        self.git("commit", "-qm", "pr")
        self.head = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "--detach", self.base)
        self.client = FakeClient(self)

    def worktrees(self):
        return [line for line in self.git("worktree", "list", "--porcelain").splitlines() if line.startswith("worktree ")]

    def finish(self, merge=True):
        result = queue.finish(self.client, self.root, 5, self.head, self.base, self.output, merge=merge)
        self.assertEqual(json.loads((self.output / "receipt.json").read_text()), result)
        return result

    def ran(self, suites, record=None, run_id=123):
        """PR CI ran these suites, in the PR's run or an earlier one: its receipt says every job passed, and GitHub's
        record of the run shows each suite's jobs passed but for record's conclusions (None: no such job)."""
        jobs = set().union(*(queue.planner.JOBS[suite] for suite in suites))
        required = sorted(jobs | {"process-checks"})
        receipt = dict(suites=sorted(suites), required_jobs=required,
                       results={"plan": "success", **{job: "success" for job in required}})
        if run_id == 123:
            self.client.receipt_patch = receipt
        else:
            self.client.earlier[run_id] = receipt
        conclusions = {**{job: "success" for job in jobs}, **(record or {})}
        self.client.jobs[run_id] += [self.client.job(run_id, job, conclusion)
                                     for job, conclusion in sorted(conclusions.items()) if conclusion]

    def reused(self, earlier, suite, record=None):
        """The PR's run reused suite from run 99 of the earlier head, which ran it: run 99's receipt says so, and GitHub's
        record of it shows suite's jobs passed but for record's conclusions (None: no such job). Returns the PR run's
        reused results."""
        self.client.earlier_run(99, earlier)
        self.ran([suite], record, 99)
        return {suite: dict(origin_sha=earlier, origin_tree=self.client.candidate_tree, run_id=99, run_attempt=1,
                            run_url="https://github.com/owner/repo/actions/runs/99", reason="x")}


class QueueTests(PRFixture):
    def test_a_pr_run_without_mains_checkout_is_refused(self):
        # Merge-group candidates are not checked; a PR run's receipt is, with main's planner, from main's checkout.
        record = dict(origin_sha="e" * 40, origin_tree="f" * 40, run_id=99, run_attempt=1,
                      run_url="https://github.com/owner/repo/actions/runs/99", reason="x")
        for patch in [{}, dict(suites=["mobile"], reused={"mobile": record})]:
            with self.subTest(reused=bool(patch)):
                self.client.receipt_patch = patch
                with self.assertRaisesRegex(ValueError, "main's checkout"):
                    queue.gate_evidence(self.client, self.client.runs[123], self.output / "gate")

    @needs_attr_source
    def test_reuse_is_verified_in_a_temporary_tree_of_the_head_removed_after(self):
        earlier = self.head
        self.pr_commit("docs/note.md", "x\n")
        reused = self.reused(earlier, "mobile")
        self.client.receipt_patch = dict(suites=["mobile"], reused=reused)
        seen = []

        def verify_reuse(root, receipt, base, evidence):
            seen.append((Path(root), subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip(),
                         (Path(root) / "source.txt").read_text(), base))
            if len(seen) == 2:
                raise ValueError("reused mobile refused")
            return receipt["reused"]
        main = types.SimpleNamespace(**{**vars(queue.planner), "verify_reuse": verify_reuse})
        with mock.patch.object(queue.planner, "main_planner", return_value=main):
            evidence = queue.gate_evidence(self.client, self.client.runs[123], self.output / "gate", self.root,
                                           self.base, self.base, 5)
            self.assertEqual(evidence["reused"], reused)
            with self.assertRaisesRegex(ValueError, "reused mobile refused"):
                queue.gate_evidence(self.client, self.client.runs[123], self.output / "gate", self.root,
                                    self.base, self.base, 5)
        for tree, head, text, base in seen:
            self.assertEqual((head, text, base), (self.head, "reviewed", self.base))
            self.assertFalse(tree.parent.exists())
        self.assertEqual(len(self.worktrees()), 1)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)

    @needs_attr_source
    def test_no_hook_or_filter_of_the_pr_runs_while_its_tree_is_made_or_read(self):
        marks = Path(self.tmp.name) / "marks"
        marks.mkdir()
        # The PM's clone defines a filter and a hook; the PR's .gitattributes names the filter for every file.
        self.git("config", "filter.mark.smudge", f"touch {marks}/smudge; cat")
        self.git("config", "filter.mark.clean", f"touch {marks}/clean; cat")
        hook = Path(self.git("rev-parse", "--git-path", "hooks")) / "post-checkout"
        hook = hook if hook.is_absolute() else self.root / hook
        hook.parent.mkdir(parents=True, exist_ok=True)
        hook.write_text(f"#!/bin/sh\ntouch {marks}/hook\n")
        hook.chmod(0o755)
        self.pr_commit(".gitattributes", "* filter=mark\n")
        self.pr_commit("source.txt", "the PR's\n")
        ran = list(marks.iterdir())  # the fixture's own checkouts ran them: the filter and the hook are live
        self.assertLessEqual({"smudge", "hook"}, {path.name for path in ran})
        for path in ran:
            path.unlink()
        environment = dict(os.environ)
        with queue.pr_tree(self.root, self.head) as tree:
            self.assertEqual((tree / "source.txt").read_text(), "the PR's\n")
            self.assertEqual(subprocess.check_output(["git", "status", "--porcelain"], cwd=tree, text=True), "")
            self.assertEqual(len(self.worktrees()), 2)
        self.assertEqual(sorted(path.name for path in marks.iterdir()), [])
        self.assertEqual(dict(os.environ), environment)
        self.assertFalse(tree.parent.exists())
        self.assertEqual(len(self.worktrees()), 1)

    def test_a_git_older_than_2_41_is_refused_before_anything_is_made(self):
        # Older git ignores GIT_ATTR_SOURCE silently: the PR's .gitattributes would name a filter of the PM's config.
        # It landed in git 2.41.0 (git/git 44451a2e5e).
        run, calls = subprocess.run, []

        def git_says(text):
            def fake(args, **kwargs):
                if args != ["git", "--version"]:
                    return run(args, **kwargs)
                calls.append(kwargs)
                return subprocess.CompletedProcess(args, 0, stdout=text, stderr="")
            return fake

        class Reached(Exception):
            """The check passed: pr_tree went on to make its folder."""
        cases = [("git version 2.37.3\n", "2.37"), ("git version 2.39.9\n", "2.39"), ("not git\n", "unreadable"),
                 ("git version 2.40.0\n", "2.40"), ("git version 2.40.4\n", "2.40"),
                 ("git version 2.41.0\n", None), ("git version 2.54.0 (Apple Git-157)\n", None),
                 ("git version 3.0.0\n", None)]
        for text, shown in cases:
            with self.subTest(text.strip()), mock.patch.object(queue.subprocess, "run", side_effect=git_says(text)), \
                    mock.patch.object(queue.tempfile, "mkdtemp", side_effect=Reached) as mkdtemp:
                if shown:
                    with self.assertRaises(ValueError) as refused, queue.pr_tree(self.root, self.head):
                        self.fail("a tree was made")
                    self.assertEqual(str(refused.exception), "merge-pr needs git 2.41 or newer to read the PR's tree "
                                                             f"without its .gitattributes (this git: {shown})")
                    mkdtemp.assert_not_called()
                else:
                    with self.assertRaises(Reached), queue.pr_tree(self.root, self.head):
                        self.fail("a tree was made")
                self.assertEqual((calls[-1]["stdin"], calls[-1]["timeout"] > 0), (subprocess.DEVNULL, True))
        self.assertEqual(len(calls), len(cases))
        self.assertEqual(len(self.worktrees()), 1)

    @needs_attr_source
    def test_the_clones_fsmonitor_never_runs_a_script_of_the_pr(self):
        mark = Path(self.tmp.name) / "fsmonitor-ran"
        self.pr_commit("fsmonitor.sh", f"#!/bin/sh\ntouch '{mark}'\n", executable=True)
        self.git("config", "core.fsmonitor", "./fsmonitor.sh")
        with queue.pr_tree(self.root, self.head) as tree:
            for _ in range(2):
                subprocess.run(["git", "status", "--porcelain"], cwd=tree, check=True, capture_output=True)
            self.assertFalse(mark.exists())
            # Without the guard the clone's fsmonitor runs the PR's script: the check above is live.
            plain = {name: value for name, value in os.environ.items() if not name.startswith("GIT_CONFIG_")}
            for _ in range(2):
                subprocess.run(["git", "status", "--porcelain"], cwd=tree, env=plain, capture_output=True)
            self.assertTrue(mark.exists())

    @needs_attr_source
    def test_a_symlink_of_the_pr_is_a_plain_file_in_its_tree(self):
        # The reuse scan reads the tree's files: a link to /dev/zero or a FIFO would never end.
        self.git("checkout", "-q", "--detach", self.head)
        os.symlink("/dev/zero", self.root / "z.dart")
        self.git("add", "--", "z.dart")
        self.git("commit", "-qm", "pr")
        self.head = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "--detach", self.base)
        with queue.pr_tree(self.root, self.head) as tree:
            self.assertFalse((tree / "z.dart").is_symlink())
            self.assertEqual((tree / "z.dart").read_text(), "/dev/zero")

    @needs_attr_source
    def test_a_git_config_count_that_is_not_a_count_is_refused(self):
        # A negative count would make the guard's own pair the one git skips.
        for value in ["-1", "x", "1.5"]:
            with self.subTest(value), mock.patch.dict(os.environ, GIT_CONFIG_COUNT=value):
                with self.assertRaises(ValueError) as refused, queue.pr_tree(self.root, self.head):
                    self.fail("a tree was made")
                self.assertEqual(str(refused.exception), "GIT_CONFIG_COUNT is not a count; unset it and run merge-pr again")
                self.assertEqual(os.environ["GIT_CONFIG_COUNT"], value)
        self.assertEqual(len(self.worktrees()), 1)

    @needs_attr_source
    def test_git_config_parameters_never_bring_a_hook_back(self):
        # git reads GIT_CONFIG_PARAMETERS after the GIT_CONFIG_COUNT pairs: set, it would override the guard.
        mark, hooks = Path(self.tmp.name) / "hook-ran", Path(self.tmp.name) / "hooks"
        hooks.mkdir()
        (hooks / "post-checkout").write_text(f"#!/bin/sh\ntouch '{mark}'\n")
        (hooks / "post-checkout").chmod(0o755)
        parameters = f"'core.hookspath'='{hooks}'"
        # Live: a worktree made with it runs the hook.
        other = Path(self.tmp.name) / "other"
        subprocess.run(["git", "worktree", "add", "-q", "--detach", str(other), self.head], cwd=self.root, check=True,
                       capture_output=True, env=dict(os.environ, GIT_CONFIG_PARAMETERS=parameters))
        self.assertTrue(mark.exists())
        mark.unlink()
        self.git("worktree", "remove", "--force", str(other))
        with mock.patch.dict(os.environ, GIT_CONFIG_PARAMETERS=parameters):
            with queue.pr_tree(self.root, self.head) as tree:
                self.assertEqual(subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=tree, text=True).strip(),
                                 self.head)
            self.assertEqual(os.environ["GIT_CONFIG_PARAMETERS"], parameters)
        self.assertFalse(mark.exists())
        self.assertEqual(len(self.worktrees()), 1)

    @needs_attr_source
    def test_a_tree_that_cannot_be_made_leaves_nothing_and_names_no_path(self):
        made, mkdtemp = [], tempfile.mkdtemp

        def recorded(**kwargs):
            made.append(mkdtemp(**kwargs))
            return made[-1]
        with mock.patch.object(queue.tempfile, "mkdtemp", side_effect=recorded), \
                self.assertRaises(ValueError) as refused, queue.pr_tree(self.root, "d" * 40):
            self.fail("a tree was made")
        self.assertEqual(str(refused.exception), "the PR's tree could not be made for reuse checks")
        self.assertEqual(len(made), 1)
        self.assertFalse(Path(made[0]).exists())
        self.assertEqual(len(self.worktrees()), 1)

    def fake_git_on_add(self, add):
        """Puts a fake git first on PATH whose worktree add runs the shell lines add, which write ready to $HOLD and
        hang; every other command runs the real git. Returns a read of the pipe: it reads to its end once every process
        holding it is gone."""
        folder = Path(self.tmp.name)
        fake, hold = folder / "bin", folder / "hold"
        fake.mkdir()
        (fake / "git").write_text('#!/bin/sh\nif [ "$1" = worktree ] && [ "$2" = add ]; then\n' + add + 'fi\n'
                                  'exec "$REAL_GIT" "$@"\n')
        (fake / "git").chmod(0o755)
        os.mkfifo(hold)
        reader = os.open(hold, os.O_RDONLY | os.O_NONBLOCK)
        self.addCleanup(os.close, reader)
        env = mock.patch.dict(os.environ, PATH=f"{fake}{os.pathsep}{os.environ['PATH']}", HOLD=str(hold),
                              REAL_GIT=shutil.which("git"))
        env.start()
        self.addCleanup(env.stop)

        def read():
            self.assertTrue(select.select([reader], [], [], 30)[0], "the fake git or its child still runs")
            return os.read(reader, 64)
        return read

    def assert_an_add_over_its_time_leaves_nothing(self, add):
        read = self.fake_git_on_add(add)
        ready, made, mkdtemp = [], [], tempfile.mkdtemp

        class Started(subprocess.Popen):
            def wait(self, timeout=None):
                if timeout is not None and list(self.args[1:3]) == ["worktree", "add"]:
                    ready.append(read())  # the bounded wait starts once the fake git is ready
                return super().wait(timeout)

        def recorded(**kwargs):
            made.append(mkdtemp(**kwargs))
            return made[-1]
        with mock.patch.object(queue.subprocess, "Popen", new=Started), \
                mock.patch.object(queue, "TREE_SECONDS", new=0.2, create=True), \
                mock.patch.object(queue.tempfile, "mkdtemp", side_effect=recorded), \
                self.assertRaises(ValueError) as refused, queue.pr_tree(self.root, self.head):
            self.fail("a tree was made")
        self.assertEqual(str(refused.exception), "the PR's tree could not be made for reuse checks")
        self.assertEqual(ready, [b"ready\n"])
        self.assertEqual(read(), b"")  # the pipe's end: no process the add started is left
        self.assertEqual(len(self.worktrees()), 1)
        self.assertEqual(len(made), 1)
        self.assertFalse(Path(made[0]).exists())

    @needs_attr_source
    def test_a_tree_add_over_its_time_is_killed_with_every_process_it_started(self):
        # A child, as git may start a filter or a helper.
        self.assert_an_add_over_its_time_leaves_nothing('  exec >"$HOLD"\n  sleep 30 &\n  echo ready\n  exec sleep 30\n')

    @needs_attr_source
    def test_a_tree_add_over_its_time_is_killed_where_there_is_no_process_group_kill(self):
        # Windows has no os.killpg: the add itself is killed.
        with mock.patch.object(queue, "os", new=without_killpg()):
            self.assert_an_add_over_its_time_leaves_nothing('  exec >"$HOLD"\n  echo ready\n  exec sleep 30\n')

    @needs_attr_source
    def test_a_tree_add_cut_short_after_it_registered_a_locked_tree_leaves_nothing(self):
        # git locks a worktree while it adds it: an add killed after that leaves an entry only a twice-forced remove
        # takes away.
        self.assert_an_add_over_its_time_leaves_nothing(
            '  shift 2\n  "$REAL_GIT" worktree add --lock "$@" || exit 1\n'
            '  exec >"$HOLD"\n  echo ready\n  exec sleep 30\n')

    @needs_attr_source
    def test_the_folder_and_environment_are_restored_when_the_removal_itself_fails(self):
        # A second Ctrl-C can stop the removal, and a closed terminal fails the line that says it failed (EIO).
        run, made, mkdtemp = subprocess.run, [], tempfile.mkdtemp

        def recorded(**kwargs):
            made.append(mkdtemp(**kwargs))
            return made[-1]

        def interrupted(args, **kwargs):
            if list(args[1:3]) == ["worktree", "remove"]:
                raise KeyboardInterrupt
            return run(args, **kwargs)

        def unregistered(args, **kwargs):
            if list(args[1:3]) == ["worktree", "remove"]:
                return subprocess.CompletedProcess(args, 1, b"", b"")
            return run(args, **kwargs)

        class Checked(Exception):
            """The check inside the tree ended."""
        environment = mock.patch.dict(os.environ)  # put back even when pr_tree leaves its guard set
        environment.start()
        self.addCleanup(environment.stop)
        before = dict(os.environ)
        cases = [("interrupted", interrupted, None, KeyboardInterrupt),
                 ("closed terminal", unregistered, OSError(errno.EIO, "Input/output error"), Checked)]
        for name, removal, printed, raised in cases:
            with self.subTest(name):
                with mock.patch.object(queue.subprocess, "run", side_effect=removal), \
                        mock.patch.object(queue, "print", create=True, side_effect=printed), \
                        mock.patch.object(queue.tempfile, "mkdtemp", side_effect=recorded), \
                        self.assertRaises(raised), queue.pr_tree(self.root, self.head):
                    raise Checked
                after = dict(os.environ)
                os.environ.clear()  # the next case starts from the same environment
                os.environ.update(before)
                self.assertFalse(Path(made[-1]).exists())
                self.assertEqual(after, before)

    @needs_attr_source
    def test_the_temporary_tree_is_removed_when_the_check_raises(self):
        with self.assertRaises(KeyboardInterrupt), queue.pr_tree(self.root, self.head) as tree:
            self.assertTrue((tree / "source.txt").is_file())
            raise KeyboardInterrupt
        self.assertFalse(tree.parent.exists())
        self.assertEqual(len(self.worktrees()), 1)

    def test_ci_that_ran_fewer_suites_than_mains_planner_selects_cannot_enqueue(self):
        self.pr_commit("mobile/lib/screen.dart", "x\n")
        result = self.finish()
        self.assertEqual(result["status"], "not_queued")
        self.assertEqual(result["error"], "this PR's CI ran fewer suites than main's planner selects for its diff "
                                          f"(missing: cross-read-scan, mobile): {WAY_ON}")
        self.assertEqual(self.client.writes, [])

    def test_a_job_the_receipt_says_passed_but_github_records_failed_skipped_or_missing_is_refused(self):
        # The receipt is the PR's own run's word: GitHub's record of the run's jobs is what passed (#5281).
        self.pr_commit("mobile/lib/screen.dart", "x\n")
        for index, conclusion in enumerate(["failure", "skipped", "cancelled", None]):
            with self.subTest(conclusion=conclusion):
                self.client = FakeClient(self)
                self.ran(["cross-read-scan", "mobile"], {"mobile-checks": conclusion})
                self.output = self.output.with_name(f"record-{index}")
                result = self.finish(False)
                self.assertEqual(result["status"], "not_queued")
                state = "it did not pass in run 123" if conclusion else "run 123 has no such job"
                self.assertEqual(result["error"], f"main's plan requires mobile-checks, and {state}: {WAY_ON}")
        self.client = FakeClient(self)
        self.ran(["cross-read-scan", "mobile"])
        self.output = self.output.with_name("record-passed")
        result = self.finish(False)
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"], dict(jobs=5, required_jobs=4, reused_jobs=0, **NO_ROWS))

    def test_a_job_record_of_another_run_source_or_attempt_is_refused(self):
        # filter=latest holds each job's latest attempt: never one after the run's own, or of another run or head.
        for index, (key, value) in enumerate([("run_id", 99), ("head_sha", "e" * 40), ("run_attempt", 2),
                                              ("run_attempt", 0), ("name", None)]):
            with self.subTest(key=key, value=value):
                self.client = FakeClient(self)
                self.client.jobs[123][1][key] = value  # process-checks
                self.output = self.output.with_name(f"job-{index}")
                result = self.finish(False)
                self.assertEqual(result["status"], "not_queued")
                self.assertEqual(result["error"], f"run 123's job record holds a job that is not this run's: {WAY_ON}")

    def test_a_pr_run_counts_only_as_this_prs_merge_into_a_commit_on_main(self):
        # GitHub runs a pull_request run's workflows from the merge it tested: one into another branch ran that branch's
        # ci.yml, whose jobs may be named anything (#5281).
        rollout = self.git("commit-tree", f"{self.base}^{{tree}}", "-p", self.base, "-m", "a ci-rollout branch")
        unnamed = "run 123 does not name one PR merge commit it tested"
        unmerged = "run 123's merge commit is not its head merged into one commit"

        def named(*pairs):
            return lambda client: client.runs[123].update(referenced_workflows=[
                dict(path=f"owner/repo/.github/workflows/w{index}.yml@{ref}", ref=ref, sha=sha)
                for index, (ref, sha) in enumerate(pairs)])

        def parents(*shas):
            return lambda client: client.merge_commit.update(parents=[dict(sha=sha) for sha in shas])
        merge = "9" * 40

        def dropped(client):
            # GitHub drops a PR's test merge, as gh fails a read of it.
            api = client.api

            def answer(path):
                if path == f"git/commits/{merge}":
                    raise RuntimeError(f"GitHub lookup failed (1): api repos/owner/repo/{path}")
                return api(path)
            client.api = answer
        # Only the repository's own workflows come from the merge: another repository's, pinned to a tag, may follow.
        elsewhere = dict(path="actions/shared/.github/workflows/x.yml@v1", ref="refs/tags/v1", sha="7" * 40)
        cases = {"another PR's merge": (named(("refs/pull/6/merge", merge)), "run 123 tested PR #6's merge, not this PR's"),
                 "only another repository's": (lambda client: client.runs[123].update(referenced_workflows=[elsewhere]),
                                               unnamed),
                 "a branch": (named(("refs/heads/topic", merge)), unnamed),
                 "two merge commits": (named(("refs/pull/5/merge", merge), ("refs/pull/5/merge", "8" * 40)), unnamed),
                 "two PRs": (named(("refs/pull/5/merge", merge), ("refs/pull/6/merge", merge)), unnamed),
                 "a short sha": (named(("refs/pull/5/merge", merge[:12])), unnamed),
                 "none": (named(), unnamed),
                 "no list": (lambda client: client.runs[123].pop("referenced_workflows"), unnamed),
                 "into a branch off main": (parents(rollout, self.head), f"run 123 tested its head merged into "
                                                                          f"{rollout[:12]}, which is not on the base branch"),
                 "into a commit the clone lacks": (parents("e" * 40, self.head), "run 123 tested its head merged into "
                                                                               "eeeeeeeeeeee, which is not on the base branch"),
                 "of another head": (parents(self.base, "e" * 40), unmerged),
                 "of three parents": (parents(self.base, rollout, self.head), unmerged),
                 "a dropped merge commit": (dropped, "run 123's merge commit cannot be read"),
                 "a merge commit that is no object": (lambda client: client.merges.update({merge: []}),
                                                      "run 123's merge commit cannot be read")}
        for index, (case, (change, error)) in enumerate(cases.items()):
            with self.subTest(case):
                self.client = FakeClient(self)
                change(self.client)
                self.output = self.output.with_name(f"merge-ref-{index}")
                result = self.finish(False)
                self.assertEqual((result["status"], result.get("error")), ("not_queued", f"{error}: {WAY_ON}"))
        for index, change in enumerate([lambda client: None,
                                        lambda client: client.runs[123]["referenced_workflows"].append(elsewhere)]):
            self.client = FakeClient(self)
            change(self.client)
            self.output = self.output.with_name(f"merge-ref-passed-{index}")
            result = self.finish(False)
            self.assertEqual(result["status"], "ready_for_queue", result.get("error"))

    def test_every_workflow_ci_yml_calls_is_the_repositorys_own(self):
        # pr_merge binds a run to its PR's merge through the repository's own called workflows: GitHub takes those from
        # the merge, so ci.yml calls one at least, and none from elsewhere it would not count.
        workflows = Path(__file__).resolve().parents[2] / ".github/workflows"
        called, read = [], set()

        def calls(name):
            read.add(name)
            text = (workflows / name).read_text(encoding="utf-8")
            # A job's uses: a step's sits deeper.
            for target in re.findall(r"(?m)^    uses: *['\"]?([^'\"\s]+)", text):
                called.append(target)
                local = re.fullmatch(r"\./\.github/workflows/([A-Za-z0-9_.-]+\.ya?ml)", target)
                if local and local[1] not in read:
                    calls(local[1])
        calls("ci.yml")
        self.assertTrue(called)
        for target in called:
            self.assertRegex(target, r"^\./\.github/workflows/[A-Za-z0-9_.-]+\.ya?ml$")

    @needs_attr_source
    def test_a_reused_suites_jobs_that_ran_again_are_refused(self):
        # ci/required accepts a reused suite's jobs only skipped: GitHub's record holds the run to that.
        earlier = self.head
        self.pr_commit("docs/note.md", "x\n")
        verified = []

        def verify_reuse(root, receipt, base, evidence):
            verified.append(receipt["reused"])
            return receipt["reused"]
        main = types.SimpleNamespace(**{**vars(queue.planner), "verify_reuse": verify_reuse})
        with mock.patch.object(queue.planner, "main_planner", return_value=main):
            for index, conclusion in enumerate(["success", "failure", "skipped", None]):
                with self.subTest(conclusion=conclusion):
                    self.client = FakeClient(self)
                    record = self.reused(earlier, "mobile")
                    self.client.receipt_patch = dict(suites=["mobile"], reused=record)
                    if conclusion:
                        self.client.jobs[123].append(self.client.job(123, "mobile-checks", conclusion))
                    output = self.output / f"reused-{index}"
                    if conclusion in {"success", "failure"}:
                        with self.assertRaises(ValueError) as refused:
                            queue.gate_evidence(self.client, self.client.runs[123], output, self.root, self.base,
                                                self.base, 5)
                        self.assertEqual(str(refused.exception),
                                         f"run 123 ran mobile-checks again, a job of a suite it reused: {WAY_ON}")
                    else:
                        evidence = queue.gate_evidence(self.client, self.client.runs[123], output, self.root,
                                                       self.base, self.base, 5)
                        self.assertEqual(evidence["run_check"], dict(jobs=3 + bool(conclusion), required_jobs=2,
                                                                     reused_jobs=1, **NO_ROWS))
        self.assertEqual(verified, [record] * 2)  # only the runs that skipped it reached reuse

    def test_a_merge_group_run_is_held_to_plan_and_process_checks(self):
        # A merge group selects no suites (make_plan): its run must still have planned and passed the process checks. It
        # has merged already, so its refusal names no Update branch.
        since = "2026-10-07T00:00:00Z"
        for index, (name, conclusion, state) in enumerate([("process-checks", "failure", "it did not pass in run 124"),
                                                           ("plan", None, "run 124 has no such job")]):
            with self.subTest(name):
                self.client = FakeClient(self)
                jobs = self.client.jobs[124]
                job = next(job for job in jobs if job["name"] == name)
                if conclusion:
                    job["conclusion"] = conclusion
                else:
                    jobs.remove(job)
                with self.assertRaises(ValueError) as refused:
                    queue.merged_gate(self.client, self.client.candidate_tree, "main", since,
                                      self.output / f"group-{index}")
                self.assertEqual(str(refused.exception), f"main's plan requires {name}, and {state}")
                self.assertNotIn("Update branch", str(refused.exception))
        self.client = FakeClient(self)
        evidence = queue.merged_gate(self.client, self.client.candidate_tree, "main", since, self.output / "group")
        self.assertEqual(evidence["run_check"], dict(jobs=3, required_jobs=2, reused_jobs=0, **NO_ROWS))

    def test_job_names_main_requires_match_only_their_own_ci_jobs(self):
        # GitHub names a job by its name (its matrix values filled in), else by its id, and a job of a workflow it calls
        # "id / name": each name main's plan requires finds its own job in ci.yml and no other.
        text = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        jobs = {}
        for found in re.finditer(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)*)", text.split("\njobs:\n", 1)[1]):
            name = re.search(r"(?m)^    name: (.+)$", found.group(2))
            jobs[found.group(1)] = name.group(1) if name else found.group(1)
        self.assertIn("required", jobs)  # live: the read reaches the last job
        for name in sorted({"plan", "process-checks", "device-app-build"}.union(*queue.planner.JOBS.values())):
            with self.subTest(name):
                self.assertIn(name, jobs)
                self.assertTrue(queue.jobs_named([dict(name=jobs[name])], name), jobs[name])
                others = [job for job, shown in jobs.items()
                          if job != name and queue.jobs_named([dict(name=job), dict(name=shown)], name)]
                self.assertEqual(others, [])

    def test_a_pr_that_adds_a_root_make_file_cannot_enqueue(self):
        self.pr_commit("GNUmakefile", "merge-pr:\n\t@echo planted\n")
        result = self.finish()
        self.assertEqual(result["status"], "not_queued")
        self.assertEqual(result["error"], "this PR adds a root make file (GNUmakefile); only Makefile is read")
        self.assertEqual((self.client.read_paths, self.client.writes), ([], []))

    def test_a_pr_that_changes_a_workflow_or_action_cannot_enqueue(self):
        # Its run defines its own jobs.
        reviewed = self.head
        for index, path in enumerate([".github/workflows/x.yml", ".github/actions/y/action.yml",
                                      ".GitHub/Workflows/x.yml"]):
            with self.subTest(path):
                self.head = reviewed
                self.pr_commit(path, "on: push\n")
                self.output = self.output.with_name(f"workflow-{index}")
                result = self.finish()
                self.assertEqual(result["status"], "not_queued")
                self.assertEqual(result["error"], (
                    f"this PR changes {path}, under .github/workflows/ or .github/actions/: its CI run defines its own "
                    "jobs, so make merge-pr cannot check the run. It is merged by hand, gh pr merge 5 --repo owner/repo "
                    f"--squash --match-head-commit {self.head}, after the two security reviews the PR names, and only "
                    "then (docs/joining/pm.md)"))
                self.assertNotIn("clear", result["error"])
                self.assertEqual((self.client.read_paths, self.client.writes), ([], []))

    def test_a_pr_that_also_changes_a_workflow_gets_the_make_file_and_path_refusals_first(self):
        # They hold for a PR merged by hand too, where the workflow refusal sends it. The dotless ı folds to i once
        # upper-cased: its path is a workflow's and not plain ASCII.
        reviewed = self.head
        cases = [({".github/workflows/x.yml": "on: push\n", "GNUmakefile": "merge-pr:\n\t@echo planted\n"},
                  "this PR adds a root make file (GNUmakefile); only Makefile is read"),
                 ({".github/workflows/x.yml": "on: push\n", "café.md": "x\n"}, "a changed path is not plain ASCII"),
                 ({".gıthub/workflows/x.yml": "on: push\n"}, "a changed path is not plain ASCII")]
        for index, (files, error) in enumerate(cases):
            with self.subTest(files=sorted(files)):
                self.head = reviewed
                for path, text in files.items():
                    self.pr_commit(path, text)
                self.output = self.output.with_name(f"first-{index}")
                result = self.finish()
                self.assertEqual((result["status"], result.get("error")), ("not_queued", error))
                self.assertEqual((self.client.read_paths, self.client.writes), ([], []))

    def test_the_helper_runs_only_from_a_clean_checkout_of_mains_live_commit(self):
        at_main = f"run make merge-pr from a clean checkout of origin/main at {self.base[:12]}"
        self.git("checkout", "-q", "--detach", self.head)
        result = self.finish()
        self.assertEqual((result["status"], result["error"]), ("not_queued", at_main))
        self.git("checkout", "-q", "--detach", self.base)
        self.output = self.output.with_name("moved")
        self.client.main = self.git("commit-tree", f"{self.base}^{{tree}}", "-p", self.base, "-m", "main moved")
        result = self.finish()
        self.assertEqual(result["error"], f"run make merge-pr from a clean checkout of origin/main at {self.client.main[:12]}")
        self.assertEqual((self.client.read_paths, self.client.writes), ([], []))

    def test_preview_collects_automatic_evidence_without_writes(self):
        self.assertEqual(self.finish(False)["status"], "ready_for_queue")
        self.assertEqual(self.client.writes, [])

    def test_enqueue_is_bound_to_reviewed_head_and_combined_tree_verified(self):
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertEqual(result["merge"]["tree"], self.client.candidate_tree)
        self.assertNotEqual(result["merge"]["tree"], self.git("rev-parse", "HEAD^{tree}"))
        self.assertEqual(len(self.client.writes), 1)
        self.assertIn("head=" + self.head, self.client.writes[0])
        self.assertEqual(result["merge"]["evidence"]["run_id"], 124)

    def test_lost_enqueue_response_is_observed_without_retrying_mutation(self):
        self.client.lost_response = True
        result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertIn("enqueue_error", result)
        self.assertEqual(len(self.client.writes), 1)

    def test_resuming_existing_queue_entry_verifies_earlier_candidate_without_reenqueue(self):
        entry = dict(id="entry", state="AWAITING_CHECKS", position=1, enqueuedAt="2026-10-06T20:00:00Z")
        opened = dict(state="OPEN", mergeQueueEntry=entry)
        merged = dict(state="MERGED", mergeCommit={"oid": self.client.merged,
                      "tree": {"oid": self.client.candidate_tree}}, mergedAt="2026-10-07T03:00:00Z")
        with mock.patch.object(queue, "state", side_effect=[opened, opened, merged]):
            result = self.finish()
        self.assertEqual(result["status"], "merged")
        self.assertEqual(self.client.writes, [])
        self.assertEqual(result["candidate_search_since"], entry["enqueuedAt"])
        self.assertTrue(any("created=%3E%3D2026-10-06T20:00:00Z" in path for path in self.client.read_paths))

    def test_unconfirmed_enqueue_or_queue_removal_cannot_report_success(self):
        self.client.drop = True
        result = self.finish()
        self.assertEqual(result["status"], "queue_outcome_not_confirmed")
        self.assertEqual(len(self.client.writes), 1)

    def test_failed_pr_ci_cannot_enqueue(self):
        self.client.runs[123]["conclusion"] = "failure"
        self.assertEqual(self.finish()["status"], "not_queued")
        self.assertEqual(self.client.writes, [])

    def test_head_change_after_write_is_detected(self):
        self.client.change_head = True
        result = self.finish()
        self.assertEqual(result["status"], "queue_outcome_not_confirmed")
        self.assertEqual(len(self.client.writes), 1)

    def test_failed_or_wrong_tree_candidate_cannot_verify_merge(self):
        for patch in [{"conclusion": "failure"}, {"head_branch": "another-branch"}, {"head_sha": "e" * 40}]:
            self.client = FakeClient(self)
            self.output = Path(self.tmp.name) / ("case-" + list(patch)[0])
            self.client.runs[124].update(patch)
            with self.subTest(patch=patch):
                result = self.finish()
                self.assertEqual(result["status"], "queue_outcome_not_confirmed")
                self.assertEqual(len(self.client.writes), 1)

    def test_receipt_tampering_wrong_attempt_or_incomplete_jobs_blocks_enqueue(self):
        for patch in [{"source_sha": "f" * 40}, {"run_attempt": 2}, {"source_tree": "e" * 40},
                      {"event": "workflow_dispatch"}]:
            self.client = FakeClient(self)
            self.client.receipt_patch = patch
            self.output = Path(self.tmp.name) / ("receipt-" + list(patch)[0])
            with self.subTest(patch=patch):
                self.assertEqual(self.finish()["status"], "not_queued")
                self.assertEqual(self.client.writes, [])
        # Incomplete jobs: the receipt says every job passed, GitHub's record shows the process checks skipped.
        self.client = FakeClient(self)
        self.client.jobs[123][1]["conclusion"] = "skipped"
        self.output = Path(self.tmp.name) / "record-process-checks"
        result = self.finish()
        self.assertEqual(result["status"], "not_queued")
        self.assertEqual(result["error"], f"main's plan requires process-checks, and it did not pass in run 123: {WAY_ON}")
        self.assertEqual(self.client.writes, [])

    def test_dirty_or_unreviewed_checkout_cannot_enqueue(self):
        (self.root / "unreviewed.txt").write_text("change")
        result = self.finish()
        self.assertEqual(result["status"], "not_queued")
        self.assertIn("clean checkout of origin/main", result["error"])
        self.assertEqual(self.client.writes, [])


# The jobs GitHub records for windows.yml, called as windows-e2e, on each leg.
WINDOWS_X64 = ("windows-e2e / legs",
               "windows-e2e / windows-pty (windows-latest, x86_64-pc-windows-msvc, x64, harness-pty-windows-x64)",
               "windows-e2e / install (windows-latest, x64, harness-pty-windows-x64)")
WINDOWS_ARM64 = (
    "windows-e2e / windows-pty (windows-11-arm, aarch64-pc-windows-msvc, arm64, harness-pty-windows-arm64)",
    "windows-e2e / install (windows-11-arm, arm64, harness-pty-windows-arm64)")


class RunCheckTests(PRFixture):
    """Within the suites main's plan runs: windows-e2e's arm64 leg, the Device builds and linux-e2e's shards, in the PR's
    run and in the earlier run a reused suite rests on."""
    # linux-e2e's timing hints: one runner's time for each of the PR's three files, so main plans three shards. The
    # core lists name x/y.ts, which the real checkout's do not. old.e2e.ts is an e2e file the PR leaves alone.
    BASE_FILES = {"cli/ci-e2e-durations.json": json.dumps(dict(defaultDurationMs=1000, durationMs={
        f"e2e/{name}.e2e.ts": 600_000 for name in ("bar", "baz", "foo")})), CORE_LISTS[0]: "# core\nx/y.ts\n",
        "cli/e2e/old.e2e.ts": "x\n"}

    def run_with(self, name, record, files=None, cases=None, change=None, local=None, page=None):
        """make merge-pr's answer for a run of every suite main selects for the diff, whose jobs passed in the rows
        main's plan asks for (windows-e2e's legs, the Device builds, linux-e2e's shards) but for record's conclusions
        (None: no such job). Its linux-e2e shards ran files (cli/-relative; by default main's, or in the full suite
        every e2e file at the head, the canary and nine more), each case passing but for cases' statuses;
        change(members) may then alter the artifacts. Its receipt holds the local receipts local, when given, and
        GitHub answers page for the PR (FakeClient.pr_page)."""
        paths, present, suites, _ = queue.planner.pr_selection(self.root, self.base, self.head)
        e2e = queue.planner.e2e_plan(paths, suites, self.root, self.head, present)
        rows = {f"device-app-build ({build['bundle']}, {build['arch']})": "success"
                for build in e2e["device_app_builds"]}
        rows.update({f"linux-e2e ({shard})": "success" for shard in range(1, e2e["linux_shards"] + 1)})
        if "windows-e2e" in suites:
            rows.update(dict.fromkeys(WINDOWS_X64 + WINDOWS_ARM64 * e2e["windows_arm64"], "success"))
        self.client = FakeClient(self)
        self.ran(suites, {"windows-e2e": None, "linux-e2e": None, **rows, **record})
        if local is not None:
            self.client.receipt_patch["local_receipts"] = local
        self.client.pr_page = page
        if files is None:
            files = e2e["linux_files"]
            if e2e["linux_full"]:
                files = sorted({*files, *self.head_e2e_files(), CANARY,
                                *(f"e2e/full-{index}.e2e.ts" for index in range(1, 10))})
        members = self.shard_members(self.shards(123), files, cases or {})
        for shard in members:
            self.serve_shard(members, shard)
        if change:
            change(members)
        self.output = self.output.with_name(name)
        return self.finish(False)

    def shards(self, run_id):
        """How many linux-e2e shards GitHub records for the run."""
        return max((int(row[1]) for job in self.client.jobs[run_id]
                    if (row := re.fullmatch(r"linux-e2e \(([1-9][0-9]?)\)", job["name"]))), default=0)

    def reused_from(self, name, earlier, suite, record, files=(), change=None):
        """make merge-pr's answer for a run of the head that ran every suite main selects for its diff but suite, which
        it reused from run 99 of the earlier head, as main's planner accepts. GitHub's record of run 99 shows suite's
        jobs passed but for record's conclusions (None: no such job), and its linux-e2e shards ran files (cli/-relative);
        change(artifacts) may then alter its artifacts."""
        _, _, suites, _ = queue.planner.pr_selection(self.root, self.base, self.head)
        self.client = FakeClient(self)
        self.ran(suites - {suite})
        self.client.receipt_patch.update(suites=sorted(suites), reused=self.reused(earlier, suite, record))
        members = self.shard_members(self.shards(99), list(files), {})
        for shard, member in members.items():
            self.client.artifact(9900 + shard, f"linux-e2e-shard-{shard}", member, run_id=99)
        if change:
            change(self.client.artifacts)
        self.output = self.output.with_name(name)
        main = types.SimpleNamespace(**{**vars(queue.planner),
                                        "verify_reuse": lambda root, receipt, base, evidence: receipt["reused"]})
        with mock.patch.object(queue.planner, "main_planner", return_value=main):
            return self.finish(False)

    def head_e2e_files(self):
        """The e2e files at the head, cli/-relative."""
        return [path.removeprefix("cli/")
                for path in self.git("ls-tree", "-r", "--name-only", self.head, "--", "cli/e2e/").splitlines()]

    @staticmethod
    def shard_members(shards, files, cases):
        """Each linux-e2e shard's artifact members, as ci.yml uploads them: Vitest's inventory of every file, and its
        JSON report of the shard's share of them."""
        members = {}
        for shard in range(1, shards + 1):
            results = [dict(name=f"{LINUX_E2E_ROOT}/{file}", status="passed", message="",
                            assertionResults=[dict(status=status, fullName=f"case {index}", failureMessages=[])
                                              for index, status in enumerate(cases.get(file, ["passed"]))])
                       for file in files[shard - 1::shards]]
            counts = Counter(case["status"] for result in results for case in result["assertionResults"])
            report = dict(success=True, numFailedTests=0, numFailedTestSuites=0, numPendingTestSuites=0,
                          numPassedTests=counts["passed"], numPendingTests=counts["skipped"], numTodoTests=counts["todo"],
                          numTotalTests=sum(counts.values()), testResults=results)
            members[shard] = {f"inventory-{shard}.json": [dict(file=f"{LINUX_E2E_ROOT}/{file}") for file in files],
                              f"result-{shard}.json": report}
        return members

    def serve_shard(self, members, shard):
        self.client.artifact(1000 + shard, f"linux-e2e-shard-{shard}", members[shard])

    def test_main_asks_windows_arm64_and_the_run_has_no_arm64_leg_is_refused(self):
        self.pr_commit("cli/src/foo/windowsThing.ts", "x\n")
        result = self.run_with("x64", dict.fromkeys(WINDOWS_ARM64))
        self.assertEqual(result["status"], "not_queued")
        self.assertEqual(result["error"],
                         f"main's plan runs windows-e2e on arm64, and run 123 has no arm64 job: {WAY_ON}")
        result = self.run_with("arm64", {})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"]["arm64_jobs"], 2)

    def test_a_device_build_row_main_asks_for_missing_or_skipped_is_refused(self):
        self.pr_commit("device-app/ui/x.ts", "x\n")
        lacks = f"run 123 lacks the device-app-build rows nsis arm64 main's plan asks for: {WAY_ON}"
        skipped = f"main's plan requires device-app-build, and it did not pass in run 123: {WAY_ON}"
        unexpanded = "device-app-build (${{ matrix.bundle }}, ${{ matrix.arch }})"
        rows = [f"device-app-build ({bundle}, {arch})" for bundle in ("appimage", "nsis") for arch in ("x64", "arm64")]
        for index, (record, error) in enumerate([({rows[3]: None}, lacks), ({rows[3]: "skipped"}, skipped),
                                                 ({**dict.fromkeys(rows), unexpanded: "skipped"}, skipped)]):
            with self.subTest(record=record):
                result = self.run_with(f"builds-{index}", record)
                self.assertEqual((result["status"], result["error"]), ("not_queued", error))
        result = self.run_with("builds", {})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"]["build_rows"], 4)

    def test_a_skipped_build_job_is_ignored_when_main_asks_none(self):
        # GitHub records a job its if skipped once, its matrix unexpanded.
        self.pr_commit("mobile/lib/screen.dart", "x\n")
        result = self.run_with("no-builds", {"device-app-build (${{ matrix.bundle }}, ${{ matrix.arch }})": "skipped"})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"], dict(jobs=6, required_jobs=4, reused_jobs=0, **NO_ROWS))

    def test_fewer_linux_e2e_shards_than_main_plans_is_refused(self):
        for name in ("bar", "baz", "foo"):
            self.pr_commit(f"cli/e2e/{name}.e2e.ts", "x\n")
        rows = "run 123's linux-e2e jobs are not shards 1 to N, N at most 10"
        cases = [({"linux-e2e (3)": None}, f"main's plan runs linux-e2e on 3 shards; run 123 ran 2"),
                 ({"linux-e2e (2)": None, "linux-e2e (4)": "success"}, rows),
                 ({"linux-e2e (3)": None, "linux-e2e (03)": "success"}, rows)]
        for index, (record, error) in enumerate(cases):
            with self.subTest(record=record):
                result = self.run_with(f"shards-{index}", record)
                self.assertEqual((result["status"], result["error"]), ("not_queued", f"{error}: {WAY_ON}"))
        # More shards than main plans run main's files and any the PR's own planner added.
        files = [f"e2e/{name}.e2e.ts" for name in ("bar", "baz", "foo", "extra")]
        for index, (record, ran, shards) in enumerate([({}, files[:3], 3), ({"linux-e2e (4)": "success"}, files, 4)]):
            result = self.run_with(f"enough-{index}", record, ran)
            self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
            self.assertEqual({key: result["pr_evidence"]["run_check"][key]
                              for key in ("linux_shards", "shard_artifacts", "linux_files")},
                             dict(linux_shards=shards, shard_artifacts=shards, linux_files=shards))
        # Above LINUX_E2E_FILES_MAX files main plans the full suite on its ten shards.
        with mock.patch.object(queue.planner, "LINUX_E2E_FILES_MAX", 0):
            for index, (record, error) in enumerate([
                    ({"linux-e2e (10)": None}, "main's plan runs linux-e2e on 10 shards; run 123 ran 9"),
                    ({"linux-e2e (11)": "success"}, rows)]):
                with self.subTest(full=record):
                    result = self.run_with(f"full-{index}", record)
                    self.assertEqual((result["status"], result["error"]), ("not_queued", f"{error}: {WAY_ON}"))
            result = self.run_with("full", {})
            self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
            # bar, baz, foo, old, the canary and nine more.
            self.assertEqual({key: result["pr_evidence"]["run_check"][key]
                              for key in ("linux_shards", "shard_artifacts", "linux_files")},
                             dict(linux_shards=10, shard_artifacts=10, linux_files=14))

    def test_a_full_run_is_held_to_mains_files_and_every_e2e_file_at_the_head(self):
        # Ten shards of other files pass as the full suite only if they ran what main selects and what the CI config
        # runs at the head (#5281).
        self.pr_e2e_files("bar", "baz", "foo")
        others = [CANARY, *(f"e2e/full-{index}.e2e.ts" for index in range(1, 10))]
        with mock.patch.object(queue.planner, "LINUX_E2E_FILES_MAX", 0):
            result = self.run_with("others", {}, others)
            self.assertRefused(result, "run 123's linux-e2e shards did not run cli/e2e/bar.e2e.ts, cli/e2e/baz.e2e.ts, "
                                       "cli/e2e/foo.e2e.ts, cli/e2e/old.e2e.ts, which main's plan runs")
            # main's files, but not old.e2e.ts, which the PR leaves alone.
            selected = ["e2e/bar.e2e.ts", "e2e/baz.e2e.ts", "e2e/foo.e2e.ts"]
            result = self.run_with("no-old", {}, sorted(selected + others))
            self.assertRefused(result, "run 123's linux-e2e shards did not run cli/e2e/old.e2e.ts, which main's plan "
                                       "runs")
            # Only the files main's planner runs on Linux: not one another job runs, which the CI config may run.
            self.pr_commit("cli/e2e/diskfull.e2e.ts", "x\n")
            result = self.run_with("held", {}, sorted(selected + others + ["e2e/old.e2e.ts"]))
            self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
            # More e2e files at the head than make merge-pr holds a run to: refused, before any artifact is read.
            with mock.patch.object(queue, "LINUX_E2E_HEAD_FILES_MAX", 3):
                result = self.run_with("bound", {}, sorted(selected + others + ["e2e/old.e2e.ts"]))
            self.assertEqual((result["status"], result["error"]),
                             ("not_queued", f"commit {self.head[:12]} holds more than 3 cli/e2e files main's full "
                                            "linux-e2e runs, the most make merge-pr checks a run for. A person looks."))
            self.assertEqual(self.client.downloads, [])

    def pr_e2e_files(self, *names):
        for name in names:
            self.pr_commit(f"cli/e2e/{name}.e2e.ts", "x\n")

    def assertRefused(self, result, error):
        self.assertEqual((result["status"], result.get("error")), ("not_queued", f"{error}: {WAY_ON}"))

    def test_a_linux_file_main_selects_missing_from_the_shard_inventories_is_refused_naming_it(self):
        self.pr_e2e_files("bar", "baz", "foo")
        # The PR's own planner ran another file in foo's place.
        result = self.run_with("one", {}, ["e2e/bar.e2e.ts", "e2e/baz.e2e.ts", "e2e/other.e2e.ts"])
        self.assertRefused(result, "run 123's linux-e2e shards did not run cli/e2e/foo.e2e.ts, which main's plan runs")
        # Four more files: main plans four shards, and names five of the six missing.
        self.pr_e2e_files("p1", "p2", "p3", "p4")
        result = self.run_with("six", {}, ["e2e/bar.e2e.ts", *(f"e2e/q{index}.e2e.ts" for index in range(1, 4))])
        shown = ", ".join(f"cli/e2e/{name}.e2e.ts" for name in ("baz", "foo", "p1", "p2", "p3"))
        self.assertRefused(result, f"run 123's linux-e2e shards did not run {shown} and 1 more, which main's plan runs")

    def test_expired_shard_artifacts_are_refused_naming_the_expiry(self):
        self.pr_e2e_files("bar", "baz", "foo")
        for index, expire in enumerate([lambda artifact: artifact.update(expired=True),
                                        lambda artifact: artifact.pop("expired")]):
            with self.subTest(index=index):
                result = self.run_with(f"expired-{index}", {},
                                       change=lambda members: expire(self.client.artifacts[1002][0]))
                self.assertRefused(result, "run 123's linux-e2e shard artifacts have expired, so its files cannot be "
                                           "checked")
                self.assertEqual(self.client.downloads, [])

    def test_a_missing_oversized_or_tampered_shard_artifact_is_refused(self):
        self.pr_e2e_files("bar", "baz", "foo")
        unread = "run 123's linux-e2e-shard-2 artifact cannot be read"

        def tampered(change):
            # change alters the artifact in place, or returns the one GitHub serves instead.
            def edit(members):
                replaced = change(members, *self.client.artifacts[1002])
                if replaced:
                    self.client.artifacts[1002] = replaced
            return edit

        cases = [
            (lambda members, artifact, archive: self.client.artifacts.pop(1002) and None,
             "run 123 has no linux-e2e-shard-2 artifact"),
            (lambda members, artifact, archive: self.client.artifact(2002, "linux-e2e-shard-2", members[2]),
             "run 123 has more than one linux-e2e-shard-2 artifact"),
            (lambda members, artifact, archive: artifact.update(size_in_bytes=16 * 1024 ** 2 + 1),
             "run 123's linux-e2e-shard-2 artifact is over 16 MiB"),
            (lambda members, artifact, archive: artifact.update(workflow_run={"id": 124, "head_sha": self.head}),
             unread),
            (lambda members, artifact, archive: (artifact, archive + b"\0"), unread),
            (lambda members, artifact, archive: self.client.artifact(1002, "linux-e2e-shard-2",
                                                                     {**members[2], "extra.json": "{}"}), unread),
            (lambda members, artifact, archive: self.client.serve(1002, "linux-e2e-shard-2", b"not a zip"), unread),
            # What the zip library cannot read is refused in fixed words: its own text can quote a name the run wrote,
            # and zlib's error escapes every handler (#5281). Only stored and deflated members are read.
            (lambda members, artifact, archive: self.client.serve(1002, "linux-e2e-shard-2",
                                                                  self.shard_zip(members[2], corrupt=True)), unread),
            (lambda members, artifact, archive: self.client.serve(1002, "linux-e2e-shard-2",
                                                                  self.shard_zip(members[2], header="RUNTEXT-2.json!!")),
             unread),
            (lambda members, artifact, archive: self.client.serve(1002, "linux-e2e-shard-2",
                                                                  self.shard_zip(members[2], zipfile.ZIP_LZMA)), unread)]
        for index, (change, error) in enumerate(cases):
            with self.subTest(index=index):
                result = self.run_with(f"tampered-{index}", {}, change=tampered(change))
                self.assertRefused(result, error)
                self.assertNotIn("RUNTEXT", json.dumps(result))
                if index < 3:
                    self.assertEqual(self.client.downloads, [])

    @staticmethod
    def shard_zip(members, compression=zipfile.ZIP_DEFLATED, corrupt=False, header=None):
        """A shard's zip of members, compressed so; its first member's deflate stream corrupt, or its local header
        naming header (as long as the name)."""
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w", compression) as bundle:
            for member, value in members.items():
                bundle.writestr(member, json.dumps(value))
        archive = bytearray(stream.getvalue())
        # The first member's name, then its data, after its local header's 30 bytes.
        name, data = 30, 30 + int.from_bytes(archive[26:28], "little") + int.from_bytes(archive[28:30], "little")
        if corrupt:
            archive[data] = 0xFF  # a final block of the reserved type 3: zlib.error
        if header:
            archive[name:name + len(header)] = header.encode()
        return bytes(archive)

    def test_shards_that_do_not_verify_are_refused_without_a_temp_path(self):
        self.pr_e2e_files("bar", "baz", "foo")

        def edited(shard, member, change):
            def edit(members):
                members[shard][member] = change(members[shard][member])
                self.serve_shard(members, shard)
            return edit

        def failed(report):
            report["testResults"][0].update(status="failed")
            return report

        def elsewhere(report):
            report["testResults"][0].update(name="/home/runner/work/other/other/cli/e2e/bar.e2e.ts")
            return report

        cases = {"inventories disagree": edited(2, "inventory-2.json", lambda inventory: inventory[:2]),
                 "a failed file": edited(1, "result-1.json", failed),
                 "a file elsewhere": edited(1, "result-1.json", elsewhere),
                 "a report that is no JSON": edited(3, "result-3.json", lambda report: "{"),
                 "a report nested past the stack": edited(3, "result-3.json", lambda report: "[" * 100_000)}
        made, real = [], tempfile.TemporaryDirectory

        def recorded(**kwargs):
            folder = real(**kwargs)
            made.append(folder.name)
            return folder

        for index, (case, change) in enumerate(cases.items()):
            with self.subTest(case), mock.patch.object(queue.tempfile, "TemporaryDirectory", side_effect=recorded):
                result = self.run_with(f"unverified-{index}", {}, change=change)
                self.assertRefused(result, "run 123's linux-e2e shards do not hold every discovered file once, passed")
                self.assertEqual(len(made), index + 1)
                self.assertFalse(Path(made[-1]).exists())
                self.assertNotIn(made[-1], json.dumps(result))
                self.assertNotIn("merge-pr-shards-", json.dumps(result))

    def test_a_run_whose_canary_skipped_every_case_is_refused(self):
        self.pr_e2e_files("bar")
        # Where main's plan does not run the canary, the PR's planner may have run it skipping.
        result = self.run_with("not-mains", {}, ["e2e/bar.e2e.ts", CANARY], {CANARY: ["skipped"]})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        # A change to it: main's plan runs it beside bar.
        self.pr_commit("cli/" + CANARY, "x\n")
        canary = (f"run 123's linux-e2e shards do not hold every discovered file once, passed, and main's canary "
                  f"cli/{CANARY} passing a case and skipping none")
        for index, statuses in enumerate([["skipped", "skipped"], ["passed", "skipped"]]):
            with self.subTest(statuses=statuses):
                self.assertRefused(self.run_with(f"canary-{index}", {}, cases={CANARY: statuses}), canary)
        result = self.run_with("canary", {})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        # The full suite runs the canary too: skipped, or absent from the run.
        with mock.patch.object(queue.planner, "LINUX_E2E_FILES_MAX", 0):
            for index, (files, cases) in enumerate([(None, {CANARY: ["skipped"]}),
                                                    ([f"e2e/full-{number}.e2e.ts" for number in range(10)], {})]):
                with self.subTest(full=index):
                    self.assertRefused(self.run_with(f"full-{index}", {}, files, cases), canary)

    def test_a_run_matching_mains_plan_passes(self):
        self.pr_commit("cli/src/foo/windowsThing.ts", "x\n")
        self.pr_commit("device-app/ui/x.ts", "x\n")
        self.pr_e2e_files("foo")
        result = self.run_with("matching", {})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        run_check = result["pr_evidence"]["run_check"]
        self.assertEqual({key: run_check[key] for key in NO_ROWS},
                         dict(arm64_jobs=2, build_rows=4, linux_shards=1, linux_files=1, shard_artifacts=1,
                              local_checks=0))
        self.assertEqual(self.client.downloads, [1001])

    # make merge-pr's words for a reused suite whose earlier run falls short of main's plan. After Update branch CI would
    # reuse that run again, and CI reads a pushed merge of main as one; a commit of the PR's own reuses nothing.
    REUSED = "reused {suite} refused: {error}; push a commit of your own (not a merge of main) to run it again"

    @needs_attr_source
    def test_a_reused_suite_whose_earlier_run_github_records_failed_skipped_or_missing_is_refused(self):
        # The earlier run's receipt is its own PR's word, as the PR run's is: GitHub's record of that run holds (#5281).
        self.pr_commit("mobile/lib/screen.dart", "x\n")
        earlier = self.head
        self.pr_commit("docs/note.md", "x\n")
        for index, conclusion in enumerate(["failure", "skipped", None]):
            with self.subTest(conclusion=conclusion):
                result = self.reused_from(f"earlier-{index}", earlier, "mobile", {"mobile-checks": conclusion})
                state = "it did not pass in run 99" if conclusion else "run 99 has no such job"
                error = f"main's plan requires mobile-checks, and {state}"
                self.assertEqual((result["status"], result.get("error")),
                                 ("not_queued", self.REUSED.format(suite="mobile", error=error)))
        result = self.reused_from("earlier", earlier, "mobile", {})
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["reuse_check"],
                         {"mobile": dict(jobs=4, required_jobs=3, reused_jobs=0, arm64_jobs=0, build_rows=0,
                                         linux_shards=0, linux_files=0, shard_artifacts=0)})

    @needs_attr_source
    def test_a_reused_linux_e2e_whose_earlier_run_lacks_a_file_main_selects_for_its_head_is_refused(self):
        # Held to main's plan for the earlier head's own diff from main: bar, baz and foo on three shards.
        self.pr_e2e_files("bar", "baz", "foo")
        earlier = self.head
        self.pr_commit("docs/note.md", "x\n")
        shards = {"linux-e2e": None, **{f"linux-e2e ({shard})": "success" for shard in (1, 2, 3)}}
        files = ["e2e/bar.e2e.ts", "e2e/baz.e2e.ts", "e2e/foo.e2e.ts"]
        cases = [("other", shards, [*files[:2], "e2e/other.e2e.ts"], None,
                  "run 99's linux-e2e shards did not run cli/e2e/foo.e2e.ts, which main's plan runs"),
                 ("two", {**shards, "linux-e2e (3)": None}, files, None,
                  "main's plan runs linux-e2e on 3 shards; run 99 ran 2"),
                 # Past 7 days: CI would still reuse the run (its receipt is kept 14), and a push runs it again.
                 ("expired", shards, files, lambda artifacts: artifacts[9902][0].update(expired=True),
                  "run 99's linux-e2e shard artifacts have expired, so its files cannot be checked")]
        for name, record, ran, change, error in cases:
            with self.subTest(name):
                result = self.reused_from(name, earlier, "linux-e2e", record, ran, change)
                self.assertEqual((result["status"], result.get("error")),
                                 ("not_queued", self.REUSED.format(suite="linux-e2e", error=error)))
        result = self.reused_from("held", earlier, "linux-e2e", shards, files)
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["reuse_check"],
                         {"linux-e2e": dict(jobs=7, required_jobs=4, reused_jobs=0, arm64_jobs=0, build_rows=0,
                                            linux_shards=3, linux_files=3, shard_artifacts=3)})

    @needs_attr_source
    def test_a_reused_suites_earlier_run_main_cannot_plan_is_refused_naming_the_suite(self):
        # main's planner refuses the earlier head's own diff from main: a path this head deleted again.
        self.pr_commit("mobile/lib/screen.dart", "x\n")
        self.pr_commit("docs/a~1.md", "x\n")
        earlier = self.head
        self.git("checkout", "-q", "--detach", self.head)
        self.git("rm", "-q", "--", "docs/a~1.md")
        self.git("commit", "-qm", "pr")
        self.head = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "--detach", self.base)
        result = self.reused_from("unplanned", earlier, "mobile", {})
        error = self.REUSED.format(suite="mobile", error="a changed path has a part with ~ then a digit")
        self.assertEqual((result["status"], result.get("error")), ("not_queued", error))

    def test_every_error_of_a_reused_suites_earlier_run_names_the_suite_and_its_way_on(self):
        # main and the earlier head have two merge bases (a criss-cross): the words name that head, not this PR.
        tree = f"{self.base}^{{tree}}"
        left, right = (self.git("commit-tree", tree, "-p", self.base, "-m", side) for side in ("left", "right"))
        main, earlier = (self.git("commit-tree", tree, "-p", first, "-p", second, "-m", "merge")
                         for first, second in ((left, right), (right, left)))
        two = f"main and {earlier[:12]} have more than one merge base"
        with self.assertRaises(ValueError) as raised:
            queue.merge_base(self.root, main, earlier)
        self.assertEqual(str(raised.exception), f"{two}; no direct path. A person looks.")
        with self.assertRaises(ValueError) as raised:
            queue.check_reused_run(self.client, dict(id=99, head_sha=earlier), "mobile", queue.planner, self.root, main)
        self.assertEqual(str(raised.exception), self.REUSED.format(suite="mobile", error=two))
        # More e2e files at the earlier head (old.e2e.ts) than make merge-pr holds a full run to.
        with mock.patch.object(queue, "LINUX_E2E_HEAD_FILES_MAX", 0), \
                mock.patch.object(queue, "check_suites",
                                  side_effect=lambda *args: queue.linux_full_files(self.root, self.head, queue.planner)), \
                self.assertRaises(ValueError) as raised:
            queue.check_reused_run(self.client, dict(id=99, head_sha=self.head), "linux-e2e", queue.planner, self.root,
                                   self.base)
        many = (f"commit {self.head[:12]} holds more than 0 cli/e2e files main's full linux-e2e runs, the most make "
                "merge-pr checks a run for")
        self.assertEqual(str(raised.exception), self.REUSED.format(suite="linux-e2e", error=many))
        # The run read again after its check.
        changed = "CI changed during queue evidence collection"
        with mock.patch.object(queue, "check_suites", return_value={}), \
                mock.patch.object(queue.ci, "same_run", side_effect=ValueError(changed)), \
                self.assertRaises(ValueError) as raised:
            queue.check_reused_run(self.client, dict(id=99, head_sha=self.head), "mobile", queue.planner, self.root,
                                   self.base)
        self.assertEqual(str(raised.exception), self.REUSED.format(suite="mobile", error=changed))

    def test_a_main_planner_without_a_local_check_reader_it_needs_is_refused(self):
        # A newer main may rename one: a refusal, not a traceback.
        self.pr_commit("cli/src/x/y.ts", "x\n")
        real = queue.planner
        for name in ("CORE_LISTS", "core_paths", "required_checks", "PR_HEADERS", "pr_answer", "body_receipts"):
            with self.subTest(name):
                checks = types.SimpleNamespace(**{key: value for key, value in vars(real.local_checks).items()
                                                  if key != name})
                main = types.SimpleNamespace(**dict(vars(real), local_checks=checks))
                with mock.patch.object(queue.planner, "main_planner", return_value=main):
                    result = self.run_with(f"checks-{name}", {}, page=receipt_page([self.core_receipt(self.head)]))
                self.assertEqual((result["status"], result.get("error")),
                                 ("not_queued", "main's planner cannot check this PR's run"))

    def test_shard_members_that_cannot_be_stored_are_refused_without_a_temp_path(self):
        # A full disk or a folder without write permission: the OSError names the temporary folder.
        self.pr_e2e_files("bar", "baz", "foo")
        made, real = [], tempfile.TemporaryDirectory

        def recorded(**kwargs):
            folder = real(**kwargs)
            made.append(folder.name)
            return folder

        def unmade(**kwargs):
            if kwargs.get("prefix") == "merge-pr-shards-":
                raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), f"{tempfile.gettempdir()}/merge-pr-shards-x")
            return real(**kwargs)

        def full(path, data):
            raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), str(path))

        # The PM's machine, not the PR's run: no Update branch.
        unstored = ("not_queued", "run 123's linux-e2e shard artifacts could not be stored in a temporary folder: free "
                                  "disk space and run the helper again")
        with mock.patch.object(queue.tempfile, "TemporaryDirectory", side_effect=recorded), \
                mock.patch.object(queue.Path, "write_bytes", autospec=True, side_effect=full):
            result = self.run_with("unwritten", {})
        self.assertEqual((result["status"], result.get("error")), unstored)
        self.assertEqual(len(made), 1)
        self.assertFalse(Path(made[0]).exists())
        self.assertNotIn(made[0], json.dumps(result))
        with mock.patch.object(queue.tempfile, "TemporaryDirectory", side_effect=unmade):
            result = self.run_with("unmade", {})
        self.assertEqual((result["status"], result.get("error")), unstored)
        self.assertNotIn("merge-pr-shards-", json.dumps(result))

    @staticmethod
    def core_receipt(head):
        """A passed cli-core receipt at head, as local-checks.py --run prints it."""
        return dict(check="cli-core", command="npm run test:core", cwd="cli", head=head, status="passed", passed=5,
                    platform="macos")

    # validate_receipts' words for a refused cli-core receipt, with its reason, and the run check's after them.
    REFUSED = ("Missing or invalid local check receipts: cli-core ({}). Run python3 scripts/local-checks.py --run on the "
               "tested commit and paste its output into the PR body.")
    NEEDED = "Main's local checks need them for this PR's diff"

    def test_main_requires_cli_core_from_the_heads_core_list_and_the_pr_page_lacks_it_or_names_another_head(self):
        self.pr_commit("cli/src/x/y.ts", "x\n")
        for index, (page, reason) in enumerate([(None, "missing"), (receipt_page([]), "missing"),
                                                (receipt_page([self.core_receipt("e" * 40)]), "for another head")]):
            with self.subTest(index=index):
                self.assertRefused(self.run_with(f"local-{index}", {}, page=page),
                                   f"{self.REFUSED.format(reason)} {self.NEEDED}")
        result = self.run_with("local", {}, page=receipt_page([self.core_receipt(self.head)]))
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"]["local_checks"], 1)

    def test_local_receipts_count_as_the_pr_page_shows_them_never_as_the_runs_receipt_holds_them(self):
        # The run's receipt is the PR's code's word. CI's process checks read the PR page, and so does make merge-pr,
        # with main's code (#5281). A diff that needs no local check reads no page.
        result = self.run_with("none", {})
        self.assertEqual((result["status"], self.client.pr_reads), ("ready_for_queue", []), result.get("error"))
        self.pr_commit("cli/src/x/y.ts", "x\n")
        valid = [self.core_receipt(self.head)]
        self.assertRefused(self.run_with("receipt", {}, local=valid), f"{self.REFUSED.format('missing')} {self.NEEDED}")
        result = self.run_with("page", {}, local=[], page=receipt_page(valid))
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(self.client.pr_reads, [PR_READ])
        self.assertNotIn("local_receipts", result["pr_evidence"])

    def test_a_receipt_the_pr_page_shows_twice_or_inside_details_is_refused(self):
        # As CI's process checks refuse it, though the run's receipt holds it.
        self.pr_commit("cli/src/x/y.ts", "x\n")
        valid = [self.core_receipt(self.head)]
        body, page = receipt_page(valid)
        result = self.run_with("twice", {}, local=valid, page=(f"{body}\n{body}", f"{page}\n{page}"))
        self.assertRefused(result, f"{self.REFUSED.format('missing')} {self.NEEDED}")
        details = (f"<details>\n\n{body}\n</details>\n", f"<details><summary>Details</summary>\n{page}\n</details>")
        self.assertRefused(self.run_with("details", {}, local=valid, page=details),
                           f"{self.REFUSED.format('not shown')} The receipt does not match the one the PR page shows: put the receipt at the "
                           f"top level, not inside <details>. {self.NEEDED}")

    def test_a_pr_answer_that_cannot_be_read_is_refused_in_fixed_words(self):
        self.pr_commit("cli/src/x/y.ts", "x\n")
        valid, secret = [self.core_receipt(self.head)], "private-pr-text"
        for answer, reason in ((b" " * (1 << 20) + b"{}", "the answer is over 1 MiB"),
                               (secret.encode(), "the answer is not JSON"),
                               (json.dumps(dict(number=5, body=secret)).encode(), "the answer has no rendered body")):
            with self.subTest(reason=reason):
                result = self.run_with(reason.replace(" ", "-"), {}, local=valid, page=answer)
                self.assertEqual((result["status"], result.get("error")),
                                 ("not_queued", f"local check live PR body unreadable: {reason}"))
                self.assertNotIn(secret, json.dumps(result))

    def test_the_core_lists_are_read_from_the_head_never_beside_mains_planner(self):
        # Beside the real planner the lists do not name x/y.ts: read there, the diff would need no local check.
        self.pr_commit("cli/src/x/y.ts", "x\n")
        with mock.patch.object(queue.planner.local_checks, "core_files", side_effect=AssertionError("read beside")):
            result = self.run_with("head", {}, page=receipt_page([self.core_receipt(self.head)]))
        self.assertEqual(result["status"], "ready_for_queue", result.get("error"))
        self.assertEqual(result["pr_evidence"]["run_check"]["local_checks"], 1)

    def test_a_head_without_the_core_lists_or_with_a_linked_one_is_refused(self):
        # A link's blob is its target's name, where CI's checkout of the head reads the target.
        reviewed, target = self.head, Path(self.tmp.name) / "target"
        for name, other in zip(CORE_LISTS, reversed(CORE_LISTS)):
            for linked in (False, True):
                with self.subTest(name=name, linked=linked):
                    self.git("checkout", "-q", "--detach", reviewed)
                    self.git("rm", "-q", "--", name)
                    if linked:
                        target.write_text(Path(other).name)
                        blob = self.git("hash-object", "-w", str(target))
                        self.git("update-index", "--add", "--cacheinfo", f"120000,{blob},{name}")
                    self.git("commit", "-qm", "pr")
                    self.head = self.git("rev-parse", "HEAD")
                    self.git("checkout", "-q", "-f", "--detach", self.base)
                    result = self.run_with(f"lists-{Path(name).stem}-{linked}", {})
                    self.assertRefused(result, f"this PR's head has no {name} file main's local checks can read")

    def test_the_windows_arm64_leg_holds_arm64_in_its_job_names(self):
        # The arm64 check reads windows-e2e's job names: only the arm64 leg's hold arm64, and windows-e2e and dial-hosts
        # are named by their ids, so GitHub records "windows-e2e / …".
        workflows = Path(__file__).resolve().parents[2] / ".github/workflows"
        windows = (workflows / "windows.yml").read_text(encoding="utf-8")
        legs = {re.search(r'"arch":"(\w+)"', row)[1]: row
                for row in re.findall(r"(?m)^ +(?:x64|arm64)='(\{.*\})'$", windows)}
        self.assertEqual(sorted(legs), ["arm64", "x64"])
        self.assertNotIn("arm64", legs["x64"])
        for job in ("windows-pty", "install"):
            with self.subTest(job):
                self.assertRegex(windows,
                                 rf"(?m)^  {job}:\n(?:    .*\n)*?    name: {job} \(.*\$\{{\{{ matrix\.arch \}}\}}")
        ci = (workflows / "ci.yml").read_text(encoding="utf-8")
        for job in ("windows-e2e", "dial-hosts"):
            with self.subTest(job):
                block = re.search(rf"(?m)^  {job}:\n((?:(?:    .*)?\n)*)", ci)[1]
                self.assertTrue(block)
                self.assertNotRegex(block, r"(?m)^    name:")


class FakeClient:
    repository = "owner/repo"

    def __init__(self, fixture):
        self.fixture, self.main = fixture, fixture.base
        self.writes, self.enqueued, self.polls = [], False, 0
        self.read_paths = []
        self.drop = self.change_head = self.lost_response = False
        self.receipt_patch = {}
        self.candidate, self.candidate_tree, self.merged = "c" * 40, "d" * 40, "b" * 40
        self.runs = {run_id: dict(id=run_id, repository={"full_name": self.repository}, path=".github/workflows/ci.yml",
            status="completed", conclusion="success", run_attempt=1, updated_at="2026-10-07T03:00:00Z",
            head_sha=fixture.head if run_id == 123 else self.candidate,
            event="pull_request" if run_id == 123 else "merge_group", head_branch="topic" if run_id == 123 else "gh-readonly-queue/main/pr-5-head",
            html_url=f"https://github.com/owner/repo/actions/runs/{run_id}") for run_id in [123, 124]}
        # The PR run tested GitHub's merge of its head into main, and took ci.yml and the workflows it calls from it.
        self.merge_commit = dict(sha="9" * 40, tree={"sha": "8" * 40},
                                 parents=[dict(sha=fixture.base), dict(sha=fixture.head)])
        self.runs[123]["referenced_workflows"] = [
            dict(path=f"owner/repo/.github/workflows/{name}@refs/pull/5/merge", ref="refs/pull/5/merge", sha="9" * 40)
            for name in ("windows.yml", "cli-e2e-dial-hosts.yml")]
        # Each merge commit a PR run tested, by sha; and each earlier run's receipt changes (earlier_run), by run id.
        self.merges, self.earlier = {self.merge_commit["sha"]: self.merge_commit}, {}
        # GitHub's record of each run's jobs.
        self.jobs = {run_id: [self.job(run_id, name) for name in ["plan", "process-checks", "ci/required"]]
                     for run_id in self.runs}
        # The runs' other artifacts, by id: (GitHub's record of it, its zip), and the run of each but the PR run's. And
        # the ids downloaded.
        self.artifacts, self.artifact_runs, self.downloads = {}, {}, []
        # What GitHub answers for PR 5 read with the full media type: its body and the page rendered from it (None: no
        # body), or the answer's bytes. And each such read's arguments.
        self.pr_page, self.pr_reads = None, []

    def job(self, run_id, name, conclusion="success"):
        return dict(name=name, status="completed", conclusion=conclusion, run_id=run_id,
                    head_sha=self.runs[run_id]["head_sha"], run_attempt=1)

    def earlier_run(self, run_id, head):
        """An earlier passed PR run of head, of PR 7's merge of it into main, as GitHub records it: its jobs plan, the
        process checks and ci/required (PRFixture.ran adds its suites')."""
        merge = f"{run_id:040x}"
        self.runs[run_id] = dict(copy.deepcopy(self.runs[123]), id=run_id, head_sha=head,
                                 html_url=f"https://github.com/owner/repo/actions/runs/{run_id}",
                                 referenced_workflows=[dict(path="owner/repo/.github/workflows/windows.yml@refs/pull/7/merge",
                                                            ref="refs/pull/7/merge", sha=merge)])
        self.merges[merge] = dict(sha=merge, tree={"sha": "8" * 40},
                                  parents=[dict(sha=self.fixture.base), dict(sha=head)])
        self.jobs[run_id] = [self.job(run_id, name) for name in ["plan", "process-checks", "ci/required"]]

    def artifact(self, artifact_id, name, members, run_id=123):
        """An artifact of the run holding members ({name: text}), as GitHub records and serves it."""
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as bundle:
            for member, value in members.items():
                text = value if isinstance(value, (str, bytes)) else json.dumps(value)
                bundle.writestr(zipfile.ZipInfo(member, (2026, 10, 7, 0, 0, 0)), text)
        self.serve(artifact_id, name, stream.getvalue(), run_id)

    def serve(self, artifact_id, name, archive, run_id=123):
        self.artifact_runs[artifact_id] = run_id
        self.artifacts[artifact_id] = (dict(id=artifact_id, name=name, expired=False, size_in_bytes=len(archive),
                                            digest="sha256:" + hashlib.sha256(archive).hexdigest(),
                                            workflow_run={"id": run_id, "head_sha": self.runs[run_id]["head_sha"]}),
                                       archive)

    def archive(self, run):
        receipt = dict(schema=1, kind="ci-required", status="passed", source_sha=run["head_sha"],
            source_tree=self.fixture.git("rev-parse", f"{self.fixture.head}^{{tree}}") if run["id"] == 123 else self.candidate_tree,
            event=run["event"], run_id=run["id"], run_attempt=1, suites=[], required_jobs=["process-checks"],
            results={"process-checks": "success", "plan": "success"})
        receipt.update(self.receipt_patch if run["id"] == 123 else self.earlier.get(run["id"], {}))
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as bundle:
            bundle.writestr(zipfile.ZipInfo("ci-required.json", (2026, 10, 7, 0, 0, 0)), json.dumps(receipt))
        return stream.getvalue()

    def api(self, path):
        if path == "git/ref/heads/main":
            return dict(ref="refs/heads/main", object=dict(type="commit", sha=self.main))
        if path.startswith("actions/runs/"):
            return copy.deepcopy(self.runs[int(path.split("/")[2])])
        if path.removeprefix("git/commits/") in self.merges:
            return copy.deepcopy(self.merges[path.removeprefix("git/commits/")])
        if path.startswith("git/commits/"):
            head = path.split("/")[-1]
            tree = self.fixture.git("rev-parse", f"{head}^{{tree}}") if head == self.fixture.head else self.candidate_tree
            if head == "e" * 40:
                tree = "f" * 40
            return dict(sha=head, tree={"sha": tree})
        raise AssertionError(path)

    def pages(self, path, key):
        self.read_paths.append(path)
        if key == "workflow_runs":
            return [copy.deepcopy(self.runs[123 if "event=pull_request" in path else 124])]
        run = self.runs[int(path.split("/")[2])]
        if key == "jobs":
            return copy.deepcopy(self.jobs[run["id"]])
        if key == "artifacts":
            archive = self.archive(run)
            others = [copy.deepcopy(artifact) for artifact_id, (artifact, _) in self.artifacts.items()
                      if self.artifact_runs[artifact_id] == run["id"]]
            return [dict(id=run["id"], name="ci-required", expired=False, size_in_bytes=len(archive),
                         digest="sha256:" + hashlib.sha256(archive).hexdigest(), workflow_run={"id":run["id"], "head_sha":run["head_sha"]}),
                    *others]
        raise AssertionError(path)

    def command(self, *args, binary=False):
        if binary and args[1] == f"repos/{self.repository}/pulls/5":
            self.pr_reads.append(args)
            if isinstance(self.pr_page, bytes):
                return self.pr_page
            body, page = self.pr_page or (None, None)
            return json.dumps(dict(number=5, body=body, body_html=page)).encode()
        if binary:
            artifact_id = int(args[-1].split("/")[-2])
            if artifact_id in self.artifacts:
                self.downloads.append(artifact_id)
                return self.artifacts[artifact_id][1]
            return self.archive(self.runs[artifact_id])
        query = next(v for v in args if v.startswith("query="))
        if "enqueuePullRequest" in query:
            self.writes.append(args)
            receipt = json.loads((self.fixture.output / "receipt.json").read_text())
            assert receipt["status"] == "enqueue_requested"
            self.enqueued = True
            if self.lost_response:
                raise subprocess.TimeoutExpired("gh", 30)
            return {"data":{"enqueuePullRequest":{"mergeQueueEntry":{"id":"entry"}}}}
        self.polls += int(self.enqueued)
        merged = self.enqueued and not self.drop
        pr = dict(id="pr", number=5, state="MERGED" if merged else "OPEN", isDraft=False,
                  headRefOid="f" * 40 if self.enqueued and self.change_head else self.fixture.head,
                  baseRefName="main", mergedAt="2026-10-07T03:00:00Z" if merged else None,
                  mergeCommit={"oid":self.merged,"tree":{"oid":self.candidate_tree}} if merged else None,
                  mergeQueueEntry=None)
        return {"data":{"repository":{"pullRequest":pr}}}


if __name__ == "__main__":
    unittest.main()
