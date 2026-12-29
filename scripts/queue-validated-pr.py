#!/usr/bin/env python3
"""Enqueue an already-reviewed PR and retain evidence for its actual merged tree.

The exact reviewed head is bound to GitHub's enqueue mutation. Main may advance;
the required merge-group CI tests that combined candidate. No mutation is retried
after an uncertain response, and this command never publishes a release.
"""
import atexit
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

spec = importlib.util.spec_from_file_location("queue_ci_evidence", Path(__file__).with_name("record-ci-validation.py"))
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)

planner_spec = importlib.util.spec_from_file_location("queue_ci_plan", Path(__file__).with_name("ci-plan.py"))
planner = importlib.util.module_from_spec(planner_spec)
planner_spec.loader.exec_module(planner)

shards_spec = importlib.util.spec_from_file_location("queue_cli_shards",
                                                     Path(__file__).with_name("verify-cli-test-shards.py"))
cli_shards = importlib.util.module_from_spec(shards_spec)
shards_spec.loader.exec_module(cli_shards)

STATE_QUERY = """query($owner:String!,$name:String!,$number:Int!) {
  repository(owner:$owner,name:$name) { pullRequest(number:$number) {
    id number state isDraft headRefOid baseRefName mergedAt
    mergeCommit { oid tree { oid } }
    mergeQueueEntry { id state position enqueuedAt headCommit { oid tree { oid } } }
  } }
}"""
ENQUEUE = """mutation($id:ID!,$head:GitObjectID!) {
  enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head,jump:false}) {
    mergeQueueEntry { id }
  }
}"""


def graphql(client, query, **variables):
    args = ["api", "graphql", "-f", "query=" + query]
    for key, value in variables.items():
        args += ["-F" if isinstance(value, int) else "-f", f"{key}={value}"]
    result = client.command(*args)
    if result.get("errors") or not isinstance(result.get("data"), dict):
        raise ValueError("GitHub queue lookup failed: " + json.dumps(result.get("errors", [])))
    return result["data"]


def state(client, number, head, branch):
    owner, name = client.repository.split("/")
    pr = graphql(client, STATE_QUERY, owner=owner, name=name, number=number)["repository"]["pullRequest"]
    if (pr.get("number") != number or pr.get("headRefOid") != head or pr.get("baseRefName") != branch
            or pr.get("isDraft") is not False):
        raise ValueError("PR head, target or draft state differs from the reviewed source")
    return pr


def has_commit(root, sha):
    return subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], cwd=root, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=15).returncode == 0


def live_main(client):
    """main's current commit, from its ref: a PR's base.sha can lag a new main commit."""
    ref = client.api("git/ref/heads/main")
    main = ref.get("object", {}).get("sha")
    # main's sha becomes a git argument: only a full lowercase sha, so no value from GitHub reads as an option.
    if (ref.get("ref") != "refs/heads/main" or ref.get("object", {}).get("type") != "commit"
            or not isinstance(main, str) or not re.fullmatch(r"[0-9a-f]{40}", main)):
        raise ValueError("main could not be read from GitHub; no direct path. Run the helper again.")
    return main


def checkout_at_main(root, main, number, head):
    """The helper is main's code, run from main's checkout; the PR's commits are only read from Git, never run."""
    if (planner.git(root, "rev-parse", "HEAD") != main
            or planner.git(root, "status", "--porcelain", "--untracked-files=normal")):
        raise ValueError(f"run make merge-pr from a clean checkout of origin/main at {main[:12]}")
    if not has_commit(root, head):
        raise ValueError(f"the PR head {head[:12]} is not in this clone; fetch it: git fetch origin pull/{number}/head")


def merge_base(root, main, head):
    """main and head's one merge base. head is the PR's, or that of the earlier run a reused suite rests on, whose
    refusal has its own way on (check_reused_run)."""
    bases = planner.git(root, "merge-base", "--all", main, head).split()
    if len(bases) != 1:
        raise Refusal(f"main and {head[:12]} have more than one merge base", "; no direct path. A person looks.")
    return bases[0]


ROOT_MAKE_FILES = {"makefile", "gnumakefile"}
WORKFLOW_REFUSAL = ("this PR changes {path}, under .github/workflows/ or .github/actions/: its CI run defines its own "
                    "jobs, so make merge-pr cannot check the run. It is merged by hand, gh pr merge {number} --repo "
                    "{repository} --squash --match-head-commit {head}, after the two security reviews the PR names, "
                    "and only then (docs/joining/pm.md)")


def workflow_change(paths):
    """The first path under a workflow or action folder in any letter case, folded as the every-suite rule folds (a
    dotless i upper-cases to I), or None."""
    return next((path for path in paths
                 if any(form.startswith(planner.WORKFLOW_FOLDERS) for form in planner.folded(path))), None)


def refuse_paths(root, main, head, repository, number):
    """Refuses, before any CI wait, a PR path the merge must not take: of the root's make files only Makefile may
    change (once merged, make would read a GNUmakefile or makefile before Makefile, a case-insensitive checkout holds a
    MAKEFILE as Makefile, and a folder so named replaces the file), no path main's planner would refuse, and no
    workflow or action (its run defines its own jobs)."""
    paths = planner.changed_paths(root, merge_base(root, main, head), head)
    for path in paths:
        if path != "Makefile" and ROOT_MAKE_FILES & set(planner.folded(path.split("/", 1)[0])):
            raise ValueError(f"this PR adds a root make file ({planner.shown(path)}); only Makefile is read")
    # main's planner, as selection loads it: it refuses these paths at collection, after the wait.
    refused = getattr(planner.main_planner(root, main), "refused", None)
    if not callable(refused):
        raise ValueError("main's planner cannot check this PR's paths")
    reason = refused(paths, planner.tree_paths(root, head))
    if reason:
        raise ValueError(reason)
    # Last: it sends the PR to a merge by hand, which the refusals above hold for too.
    workflow = workflow_change(paths)
    if workflow is not None:
        raise ValueError(WORKFLOW_REFUSAL.format(path=planner.shown(workflow), number=number, repository=repository,
                                                 head=head))


def selected_suites(root, main, head):
    """main's planner and its selection for the PR's diff (paths, present paths, suites, reasons), from the merge base
    of main and the head: PR CI ran the PR's own planner."""
    mains_planner = planner.main_planner(root, main)
    if not callable(getattr(mains_planner, "pr_selection", None)):
        raise ValueError("main's planner cannot select this PR's suites")
    return mains_planner, mains_planner.pr_selection(root, merge_base(root, main, head), head)


# Every refusal of a PR's run check ends here: the new head's run follows main's plan.
WAY_ON = "press Update branch and merge once CI is green on the new head"
# But for the earlier run a reused suite rests on: after Update branch CI would reuse that run again, and CI reads a
# pushed merge of main as one (ci-plan.py's reuse_sources). A commit of the PR's own reuses nothing.
REUSE_WAY_ON = "push a commit of your own (not a merge of main) to run it again"


class Refusal(ValueError):
    """A refusal whose text is its words without the way on: a reused suite's earlier run has another
    (check_reused_run)."""

    def __init__(self, text, way_on):
        super().__init__(text + way_on)
        self.text = text


def refusal(run, text):
    """A refusal of the run check, with the way on but for a merge group's run: that is of a PR that has merged."""
    return Refusal(text, "" if run.get("event") == "merge_group" else f": {WAY_ON}")


def require_suites(run, selected, ran):
    """The selection's counts for the evidence, or a refusal naming the suites the run did not run."""
    missing = sorted(set(selected) - set(ran))
    if missing:
        raise refusal(run, "this PR's CI ran fewer suites than main's planner selects for its diff "
                           f"(missing: {', '.join(missing)})")
    return dict(selected=len(selected), missing=len(missing))


def run_jobs(client, run):
    """GitHub's record of the run's jobs, each at its latest attempt, every one of this run, head and attempt."""
    jobs = client.pages(f"actions/runs/{run['id']}/jobs?filter=latest", "jobs")
    for job in jobs:
        if (not isinstance(job.get("name"), str) or job.get("run_id") != run["id"]
                or job.get("head_sha") != run["head_sha"] or type(job.get("run_attempt")) is not int
                or not 1 <= job["run_attempt"] <= run["run_attempt"]):
            raise refusal(run, f"run {run['id']}'s job record holds a job that is not this run's")
    return jobs


def jobs_named(jobs, name):
    """The jobs GitHub records for ci.yml's job name: itself, a row of its matrix "name (…)", or a job of the workflow
    it calls "name / …". A job its if skipped is recorded once, under one of these."""
    return [job for job in jobs if job["name"] == name or job["name"].startswith(name + " / ")
            or (job["name"].startswith(name + " (") and job["name"].endswith(")"))]


def required_jobs(mains_planner, running):
    """The jobs main's plan requires to pass: its own, the process checks, and each running suite's."""
    return {"plan", "process-checks"}.union(*(mains_planner.JOBS[suite] for suite in running))


def require_jobs(run, jobs, required, reused=()):
    """Every required job passed in GitHub's record of the run; every job of a reused suite is skipped there or absent.
    A refusal names main's names only: the PR's planner gave the matrix values in the names GitHub records."""
    for name in sorted(required):
        named = jobs_named(jobs, name)
        if not named:
            raise refusal(run, f"main's plan requires {name}, and run {run['id']} has no such job")
        if any(job.get("status") != "completed" or job.get("conclusion") != "success" for job in named):
            raise refusal(run, f"main's plan requires {name}, and it did not pass in run {run['id']}")
    for name in sorted(reused):
        if any(job.get("conclusion") != "skipped" for job in jobs_named(jobs, name)):
            raise refusal(run, f"run {run['id']} ran {name} again, a job of a suite it reused")


def require_rows(run, jobs, e2e, most_shards):
    """The rows main's plan asks for within the suites that run: windows-e2e's arm64 leg, each Device package build,
    and linux-e2e's shards 1 to N, N at least main's count and at most most_shards, the most main ever plans. Each
    already passed in the jobs check, so here only the names count. Returns the counts."""
    # windows.yml names its jobs by their matrix arch; only the arm64 leg's hold arm64.
    arm64 = [job for job in jobs if job["name"].startswith("windows-e2e / ") and "arm64" in job["name"]]
    if e2e["windows_arm64"] and not arm64:
        raise refusal(run, f"main's plan runs windows-e2e on arm64, and run {run['id']} has no arm64 job")
    names = {job["name"] for job in jobs}
    missing = [f"{build['bundle']} {build['arch']}" for build in e2e["device_app_builds"]
               if f"device-app-build ({build['bundle']}, {build['arch']})" not in names]
    if missing:
        raise refusal(run, f"run {run['id']} lacks the device-app-build rows {', '.join(missing)} main's plan asks for")
    shards = 0
    # main plans one shard at least whenever linux-e2e runs.
    if e2e["linux_shards"]:
        rows = [re.fullmatch(r"linux-e2e \(([1-9][0-9]?)\)", job["name"]) for job in jobs_named(jobs, "linux-e2e")]
        shards = len(rows)
        if not all(rows) or sorted(int(row[1]) for row in rows) != list(range(1, shards + 1)) or shards > most_shards:
            raise refusal(run, f"run {run['id']}'s linux-e2e jobs are not shards 1 to N, N at most {most_shards}")
        if shards < e2e["linux_shards"]:
            raise refusal(run, f"main's plan runs linux-e2e on {e2e['linux_shards']} shards; "
                               f"run {run['id']} ran {shards}")
    return dict(arm64_jobs=len(arm64), build_rows=len(e2e["device_app_builds"]), linux_shards=shards)


# A linux-e2e shard's zip: its Vitest inventory and report, each at most artifact_members' 8 MiB.
SHARD_BYTES = 16 * 1024 ** 2


def linux_e2e_root(repository):
    """Where linux-e2e's Vitest ran: GitHub's hosted runner checks the repository out at /home/runner/work/<name>/<name>
    (GITHUB_WORKSPACE), and ci.yml runs the job in cli/."""
    name = repository.split("/")[1]
    return f"/home/runner/work/{name}/{name}/cli"


LINUX_E2E_HEAD_FILES_MAX = 1000


def linux_full_files(root, head, mains_planner):
    """The head's cli/e2e files (cli/-relative) a full linux-e2e run must hold: those main's planner runs on Linux and
    can name. The CI config (cli/vitest.e2e.ci.config.ts) runs these and more: the files another job runs, which skip
    on Linux. At most LINUX_E2E_HEAD_FILES_MAX (240 today), or a refusal naming head: the PR's, or that of the earlier
    run a reused suite rests on."""
    files = [path.removeprefix("cli/") for path in planner.tree_paths(root, head)
             if mains_planner.E2E_FILE.fullmatch(path) and mains_planner.linux_e2e_file(path)]
    if len(files) > LINUX_E2E_HEAD_FILES_MAX:
        raise Refusal(f"commit {head[:12]} holds more than {LINUX_E2E_HEAD_FILES_MAX} cli/e2e files main's full "
                      "linux-e2e runs, the most make merge-pr checks a run for", ". A person looks.")
    return files


def require_linux_files(client, run, e2e, shards, canary, selected):
    """The run's linux-e2e shard artifacts, read as its summary job reads them, by main's own shard verifier: every
    discovered file once and passed, main's canary passing a case when main's plan runs it, and each selected file
    (cli/-relative) among them. The PR's planner may have run more. Returns the counts."""
    if not shards:
        return dict(linux_files=0, shard_artifacts=0)
    listed = client.pages(f"actions/runs/{run['id']}/artifacts", "artifacts")
    artifacts = []
    # Every one checked before any download: an old run is refused for its age, not for what it no longer holds.
    for shard in range(1, shards + 1):
        name = f"linux-e2e-shard-{shard}"
        found = [artifact for artifact in listed if artifact.get("name") == name]
        if not found:
            raise refusal(run, f"run {run['id']} has no {name} artifact")
        if len(found) > 1:
            raise refusal(run, f"run {run['id']} has more than one {name} artifact")
        if found[0].get("expired") is not False:
            raise refusal(run, f"run {run['id']}'s linux-e2e shard artifacts have expired, so its files cannot be "
                               "checked")
        if type(found[0].get("size_in_bytes")) is not int or found[0]["size_in_bytes"] > SHARD_BYTES:
            raise refusal(run, f"run {run['id']}'s {name} artifact is over 16 MiB")
        artifacts += found
    # main's plan runs the canary as outputs() names it to the summary job.
    must_pass = canary if e2e["linux_full"] or canary in e2e["linux_files"] else None
    # Fixed: an OSError (a full disk, no permission) names the temporary folder. It is the PM's machine, not the run, so
    # no Update branch.
    unstored = ValueError(f"run {run['id']}'s linux-e2e shard artifacts could not be stored in a temporary folder: "
                          "free disk space and run the helper again")
    try:
        held = tempfile.TemporaryDirectory(prefix="merge-pr-shards-")
    except OSError:
        raise unstored from None
    with held as folder:
        for shard, artifact in enumerate(artifacts, start=1):
            name, members = artifact["name"], [f"inventory-{shard}.json", f"result-{shard}.json"]
            archive = client.command("api", f"repos/{client.repository}/actions/artifacts/{artifact['id']}/zip",
                                     binary=True)
            try:
                contents = ci.artifact_members(artifact, archive, run, name, members)
            except ValueError:
                # Fixed: artifact_members raises fixed words for whatever the zip's reading raises.
                raise refusal(run, f"run {run['id']}'s {name} artifact cannot be read") from None
            # Under the names verify() reads; the zip's own names are never a path.
            try:
                for member in members:
                    (Path(folder) / member).write_bytes(contents[member])
            except OSError:
                raise unstored from None
        try:
            # "success": the jobs check found every shard passed in GitHub's record, whatever the receipt says.
            summary = cli_shards.verify(Path(folder), linux_e2e_root(client.repository), shards, "success", None, "e2e",
                                        must_pass=must_pass)
        except (ValueError, KeyError, TypeError, AttributeError, OSError, RecursionError):
            # Fixed: verify()'s text holds what the run wrote, and an error the folder's path.
            canary_rule = f", and main's canary cli/{must_pass} passing a case and skipping none" if must_pass else ""
            raise refusal(run, f"run {run['id']}'s linux-e2e shards do not hold every discovered file once, "
                               f"passed{canary_rule}") from None
    ran = set(summary["verified_files"])
    missing = [planner.shown("cli/" + file) for file in selected if file not in ran]
    if missing:
        more = f" and {len(missing) - 5} more" if len(missing) > 5 else ""
        raise refusal(run, f"run {run['id']}'s linux-e2e shards did not run {', '.join(missing[:5])}{more}, which "
                           "main's plan runs")
    return dict(linux_files=len(ran), shard_artifacts=shards)


def head_core(root, head, checks):
    """The core lists' paths as the head holds them: CI's checkout of the head read these, not main's beside its
    planner. Raises ValueError naming a list the head holds as no plain file."""
    texts = {}
    for name in checks.CORE_LISTS:
        try:
            # A link's blob is its target's name, where CI's checkout read the target.
            entry = re.fullmatch(rf"100(?:644|755) blob ([0-9a-f]{{40}})\t{re.escape(name)}",
                                 planner.git(root, "ls-tree", head, "--", name))
            if not entry:
                raise ValueError(name)
            # Not stripped: as read_text reads the list.
            texts[name] = subprocess.check_output(["git", "cat-file", "blob", entry[1]], cwd=root,
                                                  stderr=subprocess.DEVNULL, timeout=120).decode("utf-8")
        except (ValueError, subprocess.SubprocessError, OSError):
            raise ValueError(f"this PR's head has no {name} file main's local checks can read") from None
    return checks.core_paths(texts)


def check_suites(client, run, mains_planner, running, reused, paths, present, root):
    """GitHub's record of run against main's plan for a diff (paths; present: those it adds or modifies): plan, the
    process checks and the jobs of the suites it ran (running) passed, a reused suite's did not run again, and within
    the suites the rows and linux-e2e files main's plan asks for ran. Returns the counts."""
    head = run["head_sha"]
    e2e = mains_planner.e2e_plan(paths, running, root, head, present)
    required = required_jobs(mains_planner, running) | ({"device-app-build"} if e2e["device_app_builds"] else set())
    skipped = set().union(*(mains_planner.JOBS[suite] for suite in reused))
    jobs = run_jobs(client, run)
    require_jobs(run, jobs, required, skipped)
    rows = require_rows(run, jobs, e2e, max(mains_planner.LINUX_E2E_RUNNERS, mains_planner.LINUX_E2E_FULL_SHARDS))
    # The files main's plan selects, and for the full suite every head file main runs on Linux: the PR's planner and
    # Vitest config shape that run, so its shard count alone says nothing of its files.
    linux_files = sorted({*e2e["linux_files"],
                          *(linux_full_files(root, head, mains_planner) if e2e["linux_full"] else ())})
    files = require_linux_files(client, run, e2e, rows["linux_shards"],
                                mains_planner.LINUX_E2E_CANARY.removeprefix("cli/"), linux_files)
    return dict(jobs=len(jobs), required_jobs=len(required), reused_jobs=len(skipped), **rows, **files)


def check_reused_run(client, run, suite, mains_planner, root, main):
    """GitHub's record of run, the earlier run a reused suite rests on, held for that suite to main's plan for its head's
    own diff from main (their merge base), as check_pr_run holds the run it merges: its receipt is its PR's word too
    (#5281). Returns the counts; any refusal names the suite."""
    head = run["head_sha"]
    try:
        paths, present, _, _ = mains_planner.pr_selection(root, merge_base(root, main, head), head)
        counts = check_suites(client, run, mains_planner, {suite}, (), paths, present, root)
        # Last, after every read of the run, as for the run it merges.
        ci.same_run(client, run)
    except ValueError as error:
        # Without a refusal's way on: this run's is a commit of the PR's own.
        raise ValueError(f"reused {suite} refused: {getattr(error, 'text', error)}; {REUSE_WAY_ON}") from None
    return counts


def pr_page(client, number, checks):
    """The PR's body and the page GitHub renders from it, as GitHub holds them now, read as CI's process checks read
    them (checks: main's local-checks.py), within the client's deadline. GitHub's answer is at most 1 MiB, as there."""
    headers = [arg for name, value in checks.PR_HEADERS.items() for arg in ("-H", f"{name}: {value}")]
    # The path first: a failed read's error names it.
    return checks.pr_answer(client.command("api", f"repos/{client.repository}/pulls/{number}", *headers, binary=True))


def check_pr_run(client, run, mains_planner, selection, root, receipt, number):
    """GitHub's record of a passed CI run of PR number, against main's own plan for the PR's diff (#5281). The run's
    planner and receipt are the PR's, so of the receipt only the suites the run ran and those it reused are read, and
    the local-check receipts come from the PR's page; selection is main's pr_selection for the diff. Returns the
    selection's counts and the run check's for the evidence, or raises ValueError naming what main's plan needs."""
    # Else an AttributeError, which no merge path catches as a refusal.
    if (not all(hasattr(mains_planner, name) for name in ("pr_selection", "e2e_plan", "JOBS", "local_checks",
                                                           "LINUX_E2E_RUNNERS", "LINUX_E2E_FULL_SHARDS",
                                                           "LINUX_E2E_CANARY", "E2E_FILE", "linux_e2e_file"))
            or not all(hasattr(mains_planner.local_checks, name)
                       for name in ("CORE_LISTS", "core_paths", "required_checks", "PR_HEADERS", "pr_answer",
                                    "body_receipts"))):
        raise ValueError("main's planner cannot check this PR's run")
    paths, present, suites, _ = selection
    head = run["head_sha"]
    # Refused at preflight too: here no merge path passes a run whose jobs the PR defined.
    workflow = workflow_change(paths)
    if workflow is not None:
        raise ValueError(WORKFLOW_REFUSAL.format(path=planner.shown(workflow), number=number,
                                                 repository=client.repository, head=head))
    selected = require_suites(run, suites, receipt["suites"])
    reused = receipt.get("reused") or {}
    counts = check_suites(client, run, mains_planner, set(suites) - set(reused), reused, paths, present, root)
    local = []
    # A merge group's run has no diff and no local receipts.
    if paths:
        checks = mains_planner.local_checks
        try:
            core = head_core(root, head, checks)
        except ValueError as error:
            raise refusal(run, str(error)) from None
        local = checks.required_checks(paths, core=core)
        # From the PR's page with main's code, as CI's process checks read them: the run's receipt holds the word of the
        # PR's code. Read only when one is required, as there.
        if local:
            body, page = pr_page(client, number, checks)
            try:
                checks.body_receipts(head, local, body, page)
            except ValueError as error:
                raise refusal(run, f"{error} Main's local checks need them for this PR's diff") from None
    # Last, after every read of the run: a rerun or an update since would pair this record with other verdicts.
    ci.same_run(client, run)
    return selected, dict(**counts, local_checks=len(local))


# git's empty tree. As the attribute source, it leaves the PR's .gitattributes naming no filter or driver.
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
# The first git that reads GIT_ATTR_SOURCE (git/git 44451a2e5e, in v2.41.0); an older one ignores it silently and runs
# the filters.
ATTR_SOURCE_GIT = (2, 41)
TREE_SECONDS = 120
# What git reads from the PM's config while it makes and reads the PR's tree: no hook, no fsmonitor command (it runs
# from the tree, so the PR could commit it), and symlinks checked out as small files holding their target, so the
# reuse scan never follows one to /dev/zero or a FIFO.
TREE_CONFIG = {"core.hooksPath": os.devnull, "core.fsmonitor": "false", "core.symlinks": "false"}


def git_version():
    """git's (major, minor), or None when git --version names none."""
    shown = subprocess.run(["git", "--version"], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           timeout=15).stdout
    found = re.match(r"git version (\d+)\.(\d+)", shown)
    return (int(found[1]), int(found[2])) if found else None


def kill_group(process):
    """Kills a process started in a session of its own with all it started; Windows has no os.killpg, so there the
    process alone. On macOS a group left with only zombies refuses the kill with EPERM: that must not replace an error."""
    with contextlib.suppress(ProcessLookupError, PermissionError):
        if hasattr(os, "killpg"):
            os.killpg(process.pid, signal.SIGKILL)
        else:
            process.kill()


@contextlib.contextmanager
def pr_tree(root, head):
    """A temporary worktree of the PR head, for the one check that reads the PR's files, removed on every exit.

    While it is made and read no hook runs and the PR's .gitattributes names no filter: no code of the PR runs."""
    version = git_version()
    if version is None or version < ATTR_SOURCE_GIT:
        shown = ".".join(map(str, version)) if version else "unreadable"
        raise ValueError("merge-pr needs git 2.41 or newer to read the PR's tree without its .gitattributes "
                         f"(this git: {shown})")
    count = os.environ.get("GIT_CONFIG_COUNT") or "0"
    # The guard's pairs follow the ones already set: a count that is not one would leave them unread.
    if not re.fullmatch(r"[0-9]+", count):
        raise ValueError("GIT_CONFIG_COUNT is not a count; unset it and run merge-pr again")
    count = int(count)
    guard = {"GIT_CONFIG_COUNT": str(count + len(TREE_CONFIG)), "GIT_ATTR_SOURCE": EMPTY_TREE}
    for index, (key, value) in enumerate(TREE_CONFIG.items(), start=count):
        guard.update({f"GIT_CONFIG_KEY_{index}": key, f"GIT_CONFIG_VALUE_{index}": value})
    # git reads GIT_CONFIG_PARAMETERS (git -c) after the pairs: it would override the guard.
    saved = {name: os.environ.get(name) for name in [*guard, "GIT_CONFIG_PARAMETERS"]}
    folder = tempfile.mkdtemp(prefix="merge-pr-")
    tree, started = Path(folder) / "tree", False
    try:
        os.environ.pop("GIT_CONFIG_PARAMETERS", None)
        os.environ.update(guard)
        failed = True
        try:
            started = True
            # In its own process group with all it starts, killed together on a timeout, a signal or any error.
            with subprocess.Popen(["git", "worktree", "add", "--quiet", "--detach", str(tree), head], cwd=root,
                                  stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                  start_new_session=True) as add:
                try:
                    failed = add.wait(timeout=TREE_SECONDS) != 0
                except subprocess.TimeoutExpired:
                    pass
                finally:
                    if add.returncode is None:
                        kill_group(add)
        except (subprocess.SubprocessError, OSError):
            pass
        if failed:
            # No path or arguments: the error lands in the receipt.
            raise ValueError("the PR's tree could not be made for reuse checks")
        yield tree
    finally:
        # Nested: the folder and the environment are restored even when the removal is cut short (a Ctrl-C).
        try:
            made = tree.exists()
            if started or made:
                # Not git worktree prune: it would touch other entries. Twice forced: an add cut short leaves it locked.
                try:
                    failed = subprocess.run(["git", "worktree", "remove", "--force", "--force", str(tree)], cwd=root,
                                            stdin=subprocess.DEVNULL, capture_output=True,
                                            timeout=TREE_SECONDS).returncode
                except (subprocess.SubprocessError, OSError):
                    failed = True
                if failed and made:
                    # A closed terminal fails the line with EIO: it must not replace the error that ended the check.
                    with contextlib.suppress(OSError):
                        print("a temporary worktree of the PR could not be unregistered; git worktree prune clears it",
                              file=sys.stderr)
        finally:
            shutil.rmtree(folder, ignore_errors=True)
            for name, value in saved.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value


def gate_evidence(client, run, output, root=None, base=None, main=None, number=None):
    receipt, artifact, archive = planner.read_receipt(client, run)
    reused = receipt.get("reused") or {}
    if run.get("event") == "pull_request":
        # PR CI ran the PR's own planner. main's copy picks the suites, checks the run, re-derives any reuse and checks
        # the runs it rests on. It loads from main's live commit when the caller read it (it contains base), else from
        # the reviewed base.
        if root is None or base is None or number is None:
            raise ValueError("a PR run is verified only with main's checkout, the reviewed base and the PR's number")
        # The run took its workflows from the merge it tested: only this PR's merge into main ran main's jobs.
        try:
            tested = planner.pr_merge(client, root, run, main or base)
        except ValueError as error:
            raise refusal(run, str(error)) from None
        if tested != number:
            raise refusal(run, f"run {run['id']} tested PR #{tested}'s merge, not this PR's")
        mains_planner, selection = selected_suites(root, main or base, receipt["source_sha"])
    else:
        # A merge group selects no suites (make_plan): its run is held to the plan and the process checks.
        mains_planner, selection = planner, ([], set(), set(), {})
    selected, run_check = check_pr_run(client, run, mains_planner, selection, root, receipt, number)
    reuse_check = {}
    if reused:
        evidence = mains_planner.GitHubEvidence(client, root, main or base)
        with pr_tree(root, receipt["source_sha"]) as tree:
            verified = mains_planner.verify_reuse(tree, receipt, base, evidence)
        # Each run main's planner accepted, as its reader holds it: the reuse rests on that run's receipt.
        for suite, record in sorted(verified.items()):
            earlier = evidence.gate(record["origin_sha"], record["run_id"], record["run_attempt"])[0]
            reuse_check[suite] = check_reused_run(client, earlier, suite, mains_planner, root, main or base)
    output.mkdir(parents=True, exist_ok=True)
    (output / "ci-required.zip").write_bytes(archive)
    (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    return dict(run_id=run["id"], run_attempt=run["run_attempt"], url=run["html_url"],
                source_sha=receipt["source_sha"], source_tree=receipt["source_tree"],
                suites=receipt["suites"], reused=reused, selection=selected, run_check=run_check,
                reuse_check=reuse_check, artifact_id=artifact["id"],
                artifact_digest=artifact["digest"])


# Runs of one head inspected for a plan that is not a draft: a push and "ready for review" start two.
PLAN_RUNS = 5
# A plan lists every changed path. One that can pass fits GitHub's 1 MB job output, so its zip stays below this.
PLAN_BYTES = 1024 ** 2


def run_plan(client, run):
    """The verified ci-plan record of one run, or None while its plan job has not uploaded it."""
    artifacts = [a for a in client.pages(f"actions/runs/{run['id']}/artifacts", "artifacts") if a.get("name") == "ci-plan"]
    if not artifacts:
        return None
    if len(artifacts) != 1 or artifacts[0].get("size_in_bytes", PLAN_BYTES + 1) > PLAN_BYTES:
        raise ValueError("expected one bounded CI plan")
    archive = client.command("api", f"repos/{client.repository}/actions/artifacts/{artifacts[0]['id']}/zip", binary=True)
    plan = ci.summary_contents(artifacts[0], archive, run, "ci-plan")
    if (plan.get("schema") != 1 or plan.get("kind") != "ci-plan" or plan.get("head") != run["head_sha"]
            or not isinstance(plan.get("draft"), bool)):
        raise ValueError("CI plan identity does not match its run")
    return plan


def pr_run(client, head):
    """The newest automatic PR CI run of head whose plan is not a draft; a run still planning counts."""
    runs = client.pages("actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + head, "workflow_runs")
    candidates = sorted((r for r in runs if r.get("head_sha") == head and r.get("event") == "pull_request"),
                        key=lambda r: r["id"], reverse=True)
    if not candidates:
        raise ValueError("automatic CI has not run for the reviewed PR head")
    for run in candidates[:PLAN_RUNS]:
        plan = run_plan(client, run)
        # A draft-time run fails ci/required by design; the run started by "ready for review" is the one to follow.
        if plan is None or not plan["draft"]:
            return run
    raise ValueError(f"no automatic CI run of the ready PR was found; the latest {len(candidates[:PLAN_RUNS])} "
                     "for the reviewed PR head planned a draft")


def pr_gate(client, head, output, root, base, main, number):
    return gate_evidence(client, pr_run(client, head), output, root, base, main, number)


def merged_gate(client, tree, branch, started_at, output):
    # A merge may finish between polls, so don't depend on having seen its queue
    # ref. Search the automatic candidate runs and verify the immutable tree.
    path = "actions/workflows/ci.yml/runs?event=merge_group&created=%3E%3D" + started_at[:19] + "Z"
    runs = client.pages(path, "workflow_runs")
    candidates = sorted(runs, key=lambda r: r["id"], reverse=True)
    for run in candidates:
        if (run.get("status") != "completed" or run.get("conclusion") != "success"
                or not run.get("head_branch", "").startswith(f"gh-readonly-queue/{branch}/")):
            continue
        commit = client.api(f"git/commits/{run['head_sha']}")
        if commit.get("sha") == run["head_sha"] and commit.get("tree", {}).get("sha") == tree:
            return gate_evidence(client, run, output)
    raise ValueError("merged tree lacks verified successful merge-group CI; inspect this same PR")


def finish(client, root, number, head, base, output, *, merge=False, wait_timeout=1800, timeout=90, branch="main"):
    output.mkdir(parents=True, exist_ok=False)
    record = dict(schema=1, kind="queued-pr-merge", repository=client.repository, pr=number,
                  reviewed_head=head, reviewed_base=base, target_branch=branch, merge_authorized=merge,
                  started_at=ci.utc_now(), status="not_queued", phases={})

    def save():
        temporary = output / "receipt.tmp"
        temporary.write_text(json.dumps(record, indent=2) + "\n")
        temporary.replace(output / "receipt.json")

    def phase(name, action):
        started = time.monotonic()
        detail = record["phases"][name] = dict(started_at=ci.utc_now())
        save()
        try:
            return action()
        finally:
            detail.update(finished_at=ci.utc_now(), duration_seconds=round(time.monotonic() - started, 3))
            save()

    try:
        client.deadline = time.monotonic() + timeout
        main = live_main(client)
        checkout_at_main(root, main, number, head)
        subprocess.run(["git", "merge-base", "--is-ancestor", base, head], cwd=root, check=True, timeout=15)
        refuse_paths(root, main, head, client.repository, number)
        pr = phase("preflight", lambda: state(client, number, head, branch))
        if pr["state"] != "OPEN":
            raise ValueError("PR is not open")
        record["pr_evidence"] = phase("pr_validation", lambda: pr_gate(client, head, output / "pr-ci", root, base, main,
                                                                       number))
        pr = state(client, number, head, branch)
        if pr["state"] != "OPEN":
            raise ValueError("PR state changed before enqueueing")
        entry = pr.get("mergeQueueEntry")
        # Resuming a queued PR must include the candidate created by its earlier
        # enqueue. A fresh command's start time would exclude that valid run.
        record["candidate_search_since"] = entry["enqueuedAt"] if entry else record["started_at"]
        if entry:
            record["queue_entry"] = entry
        record["status"] = "ready_for_queue"
        save()
        if merge:
            if not pr["mergeQueueEntry"]:
                record.update(status="enqueue_requested", enqueue_requested_at=ci.utc_now())
                save()
                try:
                    record["enqueue_response"] = phase("enqueue", lambda: graphql(client, ENQUEUE, id=pr["id"], head=head))
                except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
                    record["enqueue_error"] = str(error)
            # Observe the same PR even after a lost enqueue response. Never
            # silently issue a second mutation or substitute a newer PR head.
            client.deadline = time.monotonic() + wait_timeout

            def follow():
                announced = None
                while time.monotonic() < client.deadline:
                    current = state(client, number, head, branch)
                    if current["state"] == "MERGED":
                        merged = current["mergeCommit"]
                        ci_sha = merged["oid"]
                        tree = merged["tree"]["oid"]
                        if not all(re.fullmatch(r"[0-9a-f]{40}", v or "") for v in [ci_sha, tree]):
                            raise ValueError("merged PR has an invalid commit/tree")
                        client.deadline = time.monotonic() + timeout
                        evidence = merged_gate(client, tree, branch, record["candidate_search_since"], output / "candidate-ci")
                        return dict(commit=ci_sha, tree=tree, merged_at=current["mergedAt"], evidence=evidence)
                    entry = current["mergeQueueEntry"]
                    if current["state"] != "OPEN" or not entry:
                        raise ValueError("PR left the merge queue or enqueue was not confirmed; inspect this same PR")
                    summary = (entry["id"], entry["state"], entry["position"])
                    if summary != announced:
                        print(f"PR #{number}: queue position {entry['position']}, {entry['state']}", flush=True)
                        announced = summary
                    record.update(status="queued", queue_entry=entry)
                    save()
                    time.sleep(min(10, max(0, client.deadline - time.monotonic())))
                raise TimeoutError("queue wait deadline exceeded; PR remains queued, follow the same PR")

            record["merge"] = phase("queue_wait_and_verification", follow)
            record["status"] = "merged"
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError, ci.zipfile.BadZipFile) as error:
        record["error"] = str(error)
        if "enqueue_requested_at" in record or record.get("queue_entry"):
            record["status"] = "queue_outcome_not_confirmed"
    record["finished_at"] = ci.utc_now()
    save()
    text = f"PR #{number}: **{record['status']}**.\nReviewed head `{head}`; review base `{base}`.\n"
    if "merge" in record:
        evidence = record["merge"]["evidence"]
        text += f"Merged `{record['merge']['commit']}`; its full tree matches verified [candidate CI]({evidence['url']}).\n"
    if "error" in record:
        text += record["error"] + "\n"
    (output / "merge.md").write_text(text)
    return record
