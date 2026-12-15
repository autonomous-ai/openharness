"""The planner tests' throwaway repositories (#5427): git leaves no job of its own running in one past the call that
started it, every git call a fixture makes is bounded, none reads the developer's global git config or a repository or
config the environment names, and only git_fixture makes one.

git commit, merge and fetch start `git maintenance run --auto --detach`, which forks away from them; past 100 loose
objects it repacks, writing .git/objects and recreating .git/info after the call returned. A TemporaryDirectory cleanup
that meets it fails with `.git` not empty (Errno 66 on macOS); one that finished first sees it recreate the folder."""
import ast
import inspect
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest import mock

import git_fixture
import test_ci_plan as plan_tests
import test_ci_source_inputs as source_tests
import test_local_checks as local_tests
import test_merge_validated_pr as merge_tests
import test_queue_validated_pr as queue_tests

# What turns git's own background jobs off in a repository: automatic gc and maintenance, their detaching, and the
# file system monitor's daemon.
QUIET = {"gc.auto": "0", "gc.autodetach": "false", "maintenance.auto": "false", "core.fsmonitor": "false"}
# The test files whose fixtures make repositories the planner runs in.
PLANNER_TESTS = ("test_ci_plan.py", "test_local_checks.py", "test_ci_source_inputs.py", "test_merge_validated_pr.py",
                 "test_queue_validated_pr.py")


class FixtureRepositoryTests(unittest.TestCase):
    def fixtures(self):
        """Each planner test fixture's repository, made as its tests make it: (name, fixture or None, root)."""
        made = []
        for case in (plan_tests.GitPlanTests(), plan_tests.ReuseFixture(), plan_tests.MainPlannerTests(),
                     plan_tests.CrossReadTests(), plan_tests.GitHubEvidenceTests(), local_tests.LocalMappingTests(),
                     source_tests.SourceInputTests(), merge_tests.MergeTests(), queue_tests.PRFixture()):
            case.setUp()
            self.addCleanup(case.doCleanups)
            made.append((type(case).__name__, case, case.root))
        sources = next(case for _, case, _ in made if isinstance(case, source_tests.SourceInputTests))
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

    def test_every_git_call_a_test_makes_on_a_tree_of_its_own_is_bounded(self):
        # The tests that make a git tree and read it: the Eye's scans and the Windows spec walk.
        tests = plan_tests.SelectionTests
        names = [name for name in unittest.defaultTestLoader.getTestCaseNames(tests)
                 if re.search(r"\beye_tree\(|git_fixture\.init\(", inspect.getsource(getattr(tests, name)))]
        self.assertGreater(len(names), 4)
        real, unbounded = subprocess.run, []

        def recording(command, *args, **kwargs):
            if command[0] == "git" and kwargs.get("timeout") is None:
                unbounded.append(" ".join(command[:2]))
            return real(command, *args, **kwargs)
        result = unittest.TestResult()
        with mock.patch.object(subprocess, "run", side_effect=recording):
            unittest.TestSuite(map(tests, names)).run(result)
        self.assertEqual([str(test) for test, _ in result.errors + result.failures], [])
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

    def test_no_planner_test_makes_a_repository_but_through_git_fixture(self):
        # git_fixture.init and git_fixture.clone turn a repository's background jobs off before git runs in it; an init
        # or a clone of a test's own would not, whatever runs it.
        made = []
        for name in PLANNER_TESTS:
            for call in ast.walk(ast.parse(Path(__file__).with_name(name).read_text())):
                if isinstance(call, ast.Call):
                    words = [word for arg in call.args
                             for word in (arg.elts if isinstance(arg, (ast.List, ast.Tuple)) else [arg])]
                    if any(isinstance(word, ast.Constant) and word.value in ("init", "clone") for word in words):
                        made.append(f"{name}:{call.lineno}")
        self.assertEqual(made, [])


class HelperTests(unittest.TestCase):
    def test_the_helpers_git_touches_no_repository_or_config_the_environment_names(self):
        # A builder's shell may export GIT_WORK_TREE or GIT_INDEX_FILE, or config through GIT_CONFIG_*: a fixture's add,
        # reset --hard or clean would then reach their checkout, and the config turn its background jobs back on.
        decoy = Path(self.enterContext(tempfile.TemporaryDirectory()))
        git_fixture.init(decoy)
        (decoy / "decoy.txt").write_text("decoy\n")
        git_fixture.git(decoy, "add", "-A")
        git_fixture.git(decoy, "commit", "-qm", "decoy")

        def state():
            return (git_fixture.git(decoy, "rev-parse", "HEAD"), (decoy / ".git/index").read_bytes(),
                    sorted(path.name for path in decoy.iterdir()))
        before = state()
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        with mock.patch.dict(os.environ, GIT_WORK_TREE=str(decoy), GIT_INDEX_FILE=str(decoy / ".git/index"),
                             GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="maintenance.auto", GIT_CONFIG_VALUE_0="true",
                             GIT_CONFIG_PARAMETERS="'gc.autodetach'='true'"):
            git_fixture.init(root)
            (root / "fixture.txt").write_text("fixture\n")
            git_fixture.git(root, "add", "-A")
            git_fixture.git(root, "commit", "-qm", "fixture")
            seen = {key: git_fixture.git(root, "config", "--get", key) for key in ("maintenance.auto", "gc.autodetach")}
            tracked = git_fixture.git(root, "ls-files")
        self.assertEqual(state(), before)
        self.assertEqual((seen, tracked), ({"maintenance.auto": "false", "gc.autodetach": "false"}, "fixture.txt"))

    def test_the_helpers_git_inherits_no_variable_naming_a_repository_or_config(self):
        named = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR",
                 "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0")
        kept = {"GIT_TRACE2_EVENT": "kept", "FIXTURE_PROBE": "kept"}
        done = subprocess.CompletedProcess(["git"], 0, "", "")
        with mock.patch.dict(os.environ, {**dict.fromkeys(named, "decoy"), **kept}), \
                mock.patch.object(subprocess, "run", return_value=done) as run:
            git_fixture.git(".", "status")
        env = run.call_args.kwargs["env"]
        self.assertEqual(sorted(set(named) & set(env)), [])
        self.assertEqual({name: env.get(name) for name in kept}, kept)

    def test_quiet_sets_its_keys_in_the_config_git_reads_whatever_the_layout(self):
        # A linked worktree or a separate git dir has a .git file, not a folder: its config is not root/config.
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        work, separate, bare = (Path(folder.name, name) for name in ("work", "separate.git", "bare.git"))
        work.mkdir()
        git_fixture.git(work, "init", "-q", "-b", "main", f"--separate-git-dir={separate}")
        git_fixture.git(folder.name, "init", "-q", "--bare", str(bare))
        for root in (work, bare):
            with self.subTest(root=root.name):
                git_fixture.quiet(root)
                config = {key: git_fixture.git(root, "config", "--local", "--default", "unset", "--get", key)
                          for key in QUIET}
                self.assertEqual(config, QUIET)
        self.assertFalse(Path(work, "config").exists())

    def test_a_fixture_repository_takes_no_hook_from_an_inherited_template(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        template, root = Path(folder.name, "template"), Path(folder.name, "root")
        (template / "hooks").mkdir(parents=True)
        (template / "hooks/pre-commit").write_text("#!/bin/sh\nexit 1\n")
        (template / "hooks/pre-commit").chmod(0o755)
        root.mkdir()
        with mock.patch.dict(os.environ, GIT_TEMPLATE_DIR=str(template)):
            git_fixture.init(root)
        hooks = [path.name for path in (root / ".git/hooks").glob("*") if not path.name.endswith(".sample")]
        self.assertEqual(hooks, [])

    def test_a_failed_git_call_says_what_git_said(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        git_fixture.init(root)
        with self.assertRaises(subprocess.CalledProcessError) as failed:
            git_fixture.git(root, "rev-parse", "nope")
        self.assertIn("rev-parse", str(failed.exception))
        self.assertIn("ambiguous argument 'nope'", str(failed.exception))


if __name__ == "__main__":
    unittest.main()
