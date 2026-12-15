"""The planner tests' throwaway repositories (#5427): git leaves no job of its own running in one past the call that
started it, every git call a fixture makes is bounded, and none reads the developer's global git config.

git commit, merge and fetch start `git maintenance run --auto --detach`, which forks away from them; past 100 loose
objects it repacks, writing .git/objects and recreating .git/info after the call returned. A TemporaryDirectory cleanup
that meets it fails with `.git` not empty (Errno 66 on macOS); one that finished first sees it recreate the folder."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

import test_ci_plan as plan_tests
import test_ci_source_inputs as source_tests
import test_local_checks as local_tests

# What turns git's own background jobs off in a repository: automatic gc and maintenance, their detaching, and the
# file system monitor's daemon.
QUIET = {"gc.auto": "0", "gc.autodetach": "false", "maintenance.auto": "false", "core.fsmonitor": "false"}


class FixtureRepositoryTests(unittest.TestCase):
    def fixtures(self):
        """Each planner test fixture's repository, made as its tests make it: (name, fixture or None, root)."""
        made = []
        for case in (plan_tests.GitPlanTests(), plan_tests.ReuseFixture(), plan_tests.MainPlannerTests(),
                     plan_tests.CrossReadTests(), plan_tests.GitHubEvidenceTests(), local_tests.LocalMappingTests(),
                     source_tests.SourceInputTests()):
            case.setUp()
            self.addCleanup(case.doCleanups)
            made.append((type(case).__name__, case, case.root))
        sources = made[-1][1]
        made.append(("SourceInputTests clone", None, sources.blobless_sparse_clone()))
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        plan_tests.SelectionTests().eye_tree(Path(folder.name), {})
        made.append(("SelectionTests.eye_tree", None, Path(folder.name)))
        return made

    def test_no_fixture_repository_lets_git_start_a_job_that_outlives_its_call(self):
        with tempfile.TemporaryDirectory() as traces, mock.patch.dict(os.environ, GIT_TRACE2_EVENT=traces):
            made = self.fixtures()
            jobs = {}
            for name, _, root in made:
                # A commit as the fixtures' tests make them; global config left out, so only the repository's counts.
                subprocess.run(["git", "-c", "user.name=Probe", "-c", "user.email=probe@example.test", "commit", "-q",
                                "--allow-empty", "-m", "probe"], cwd=root, check=True, capture_output=True, timeout=60,
                               env=dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1"))
            for trace in Path(traces).iterdir():
                for line in trace.read_text().splitlines():
                    event = json.loads(line)
                    if event["event"] == "child_start" and {"maintenance", "gc"} & set(event["argv"]):
                        jobs[" ".join(event["argv"])] = jobs.get(" ".join(event["argv"]), 0) + 1
                    if event["event"] == "region_enter" and event.get("label") == "detach":
                        jobs["a process that detached"] = jobs.get("a process that detached", 0) + 1
        for name, _, root in made:
            with self.subTest(fixture=name):
                config = {key: subprocess.run(["git", "config", "--local", "--get", key], cwd=root, capture_output=True,
                                              text=True, timeout=60).stdout.strip() or "unset" for key in QUIET}
                self.assertEqual({key: value for key, value in config.items() if value != QUIET[key]}, {})
        self.assertEqual(jobs, {})

    def test_every_git_call_a_fixture_makes_is_bounded(self):
        real, unbounded = subprocess.run, []

        def recording(command, *args, **kwargs):
            if command[0] == "git" and kwargs.get("timeout") is None:
                unbounded.append(" ".join(command[:2]))
            return real(command, *args, **kwargs)
        with mock.patch.object(subprocess, "run", side_effect=recording):
            self.fixtures()
        self.assertEqual(sorted(set(unbounded)), [])

    def test_no_fixture_reads_the_developers_global_git_config(self):
        with tempfile.TemporaryDirectory() as home:
            config = Path(home, "gitconfig")
            config.write_text("[probe]\n\tglobal = read\n")
            with mock.patch.dict(os.environ, GIT_CONFIG_GLOBAL=str(config)):
                for name, case, _ in self.fixtures():
                    if case is not None:
                        with self.subTest(fixture=name), self.assertRaises(subprocess.CalledProcessError):
                            case.git("config", "--get", "probe.global")


if __name__ == "__main__":
    unittest.main()
