#!/usr/bin/env python3
"""Wait for required CI, then preview or perform an already-reviewed squash merge.

The caller selects required checks and completes code/native review first.
Only --merge writes to GitHub; this command never publishes a product release.
"""
import argparse
import atexit
from datetime import datetime, timezone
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
import unicodedata

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

spec = importlib.util.spec_from_file_location("ci_evidence", Path(__file__).with_name("record-ci-validation.py"))
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)

queue_spec = importlib.util.spec_from_file_location("queue_merge", Path(__file__).with_name("queue-validated-pr.py"))
queue = importlib.util.module_from_spec(queue_spec)
queue_spec.loader.exec_module(queue)


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.PIPE, timeout=15, text=True).strip()


def reported(value):
    """A value GitHub reports, as a refusal shows it: a plain word, or "unreadable"."""
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    return value if isinstance(value, str) and re.fullmatch(r"[a-z_]{1,32}", value) else "unreadable"


def preflight(client, root, number, head, base, ready=False):
    """The reviewed source, and live main's sha: when main moved, finish compares it with the PR."""
    pr = client.api(f"pulls/{number}")
    if (pr.get("number") != number or pr.get("state") != "open" or pr.get("draft") is not False
            or pr.get("merged") is not False or pr.get("head", {}).get("sha") != head
            or pr.get("base", {}).get("ref") != "main"
            or pr.get("base", {}).get("repo", {}).get("full_name", "").lower() != client.repository.lower()):
        raise ValueError("PR is not the open, reviewed head targeting this repository's main")
    main = queue.live_main(client)
    if not ready:
        # At the final check main may have moved past the checkout: the main-moved comparison covers that.
        queue.checkout_at_main(root, main, number, head)
    git(root, "merge-base", "--is-ancestor", base, head)
    # No merge unless GitHub reports the PR clean at the final check, after CI: while CI runs it reports the PR blocked.
    # Not "behind" either: gh refuses to merge a PR behind main without --admin, which the clear command never adds.
    if ready and (pr.get("mergeable") is not True or pr.get("mergeable_state") != "clean"):
        if main == base:
            raise ValueError("GitHub does not report this PR ready to merge; no rules are bypassed")
        raise ValueError(f"main moved since review and GitHub reports mergeable_state {reported(pr.get('mergeable_state'))}, "
                         f"mergeable {reported(pr.get('mergeable'))}; no direct path. Run the helper again once "
                         "GitHub reports it clean.")
    return {"head": head, "base": base, "tree": git(root, "rev-parse", f"{head}^{{tree}}"),
            "url": pr["html_url"]}, main


SHOWN_PATHS = 5
FILES_MAX = 5000
FETCH_SECONDS = 60


def fetched(root, main):
    """Whether main's commit is here, fetched from origin by its sha when missing: main may have moved after the
    clone last fetched. main is a validated sha, so it cannot read as an option."""
    if queue.has_commit(root, main):
        return True
    # No prompt: no git or credential manager prompt, no askpass program for git or ssh, and in a new session no
    # terminal for ssh to ask on.
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never", GIT_ASKPASS="", SSH_ASKPASS_REQUIRE="never")
    try:
        with subprocess.Popen(["git", "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance",
                               "origin", main], cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, env=env, start_new_session=True) as fetch:
            try:
                if fetch.wait(timeout=FETCH_SECONDS) != 0:
                    return False
            except subprocess.TimeoutExpired:
                return False
            finally:
                # What git started (ssh, a credential helper) is in its new process group: kill them all, not git alone.
                # Also on Ctrl-C or any other error: in its own session the fetch never gets the terminal's Ctrl-C.
                if fetch.returncode is None:
                    queue.kill_group(fetch)
    except (subprocess.SubprocessError, OSError):
        return False
    return queue.has_commit(root, main)


def fold(path):
    # Unicode's canonical caseless match: casefold can undo a normal form, so normalize before and after.
    return unicodedata.normalize("NFD", unicodedata.normalize("NFD", path).casefold())


def compare_with_main(root, head, base, main):
    """The files main's new commits and the PR both changed, each side from the newest main the head contains.

    Returns counts for the receipt (never a path) and the sorted overlapping paths. Raises ValueError, never "clear",
    when it cannot decide.
    """
    try:
        if not fetched(root, main):
            raise ValueError(f"main moved since review and its commit {main} could not be read; no direct path. "
                             "Run the helper again.")
        if not queue.planner.is_ancestor(root, base, main):
            raise ValueError("main moved since review and no longer contains the reviewed main; no direct path. "
                             "A person looks.")
        bases = git(root, "merge-base", "--all", head, main).split()
        if len(bases) != 1:
            raise ValueError("main moved since review and has more than one merge base with this PR; no direct path. "
                             "A person looks.")
        merge_base = bases[0]
        main_files = queue.planner.changed_paths(root, merge_base, main)
        pr_files = queue.planner.changed_paths(root, merge_base, head)
    except (subprocess.SubprocessError, OSError):
        raise ValueError("main moved since review and could not be compared with this PR; no direct path. "
                         "Run the helper again.") from None
    if max(len(main_files), len(pr_files)) > FILES_MAX:
        raise ValueError(f"main moved since review and the change is over {FILES_MAX} files; no direct path. "
                         "Update branch, then CI reruns the affected checks.")
    # A case-insensitive or normalizing file system holds paths that differ only so as one file: they overlap too. Some
    # compare by simple upper case, where a dotless i is I, so the folds of the upper-cased paths are compared as well.
    plain, upper = {fold(path) for path in main_files}, {fold(path.upper()) for path in main_files}
    overlap = sorted(path for path in pr_files if fold(path) in plain or fold(path.upper()) in upper)
    components = 0
    if overlap:
        try:
            # main's planner, from main's live commit as for reuse: no code from the PR runs.
            components = len(set().union(*map(queue.planner.main_planner(root, main).owners, overlap)))
        except Exception:  # An older planner may lack owners(); the count is a measure, never the decision.
            components = None
    return dict(overlap=bool(overlap), main_files=len(main_files), pr_files=len(pr_files),
                overlapping_files=len(overlap), overlapping_components=components), overlap


def overlap_refusal(paths):
    names = ", ".join(map(queue.planner.shown, paths[:SHOWN_PATHS]))
    if len(paths) > SHOWN_PATHS:
        names += f" and {len(paths) - SHOWN_PATHS} more"
    return (f"main moved since review and changed {len(paths)} file{'s' if len(paths) > 1 else ''} this PR changed: "
            f"{names}. Update branch, then CI reruns the affected checks.")


def clear_answer(repository, number, head, main):
    # The command checks main first: the answer holds only for that commit, and it says why it stops when main moved or
    # cannot be read. Every value in it was validated; it pastes the same into bash and zsh. No --admin: GitHub
    # enforces main's rules, review threads resolved among them, at the merge.
    command = (f'{{ test "$(gh api repos/{repository}/git/ref/heads/main --jq .object.sha)" = {main} || '
               f'{{ echo "main is no longer at {main}: run the helper again" >&2; false; }}; }} && '
               f"gh pr merge {number} --repo {repository} --squash --match-head-commit {head}")
    return (f"main moved since review; the direct path is clear for main {main}: no file changed on both sides, CI is "
            "verified and GitHub reports the PR mergeable. Run this; it checks main just before it merges, "
            f"else run the helper again: {command}")


HARNESS_NAME, HARNESS_EMAIL = "Harness by Autonomous", "noreply@autonomous.ai"
# The app's bot address, on commits made before Harness had a line of its own (task #2136). Any other bot keeps its own.
HARNESS_OLD_ADDRESS = re.compile(r"^\d+\+harness[a-z0-9-]*\[bot\]@users\.noreply\.github\.com$", re.I)
CO_AUTHOR = re.compile(r"^co-authored-by:\s*(.*?)\s*<([^<>\s]+)>\s*$", re.I)
MAX_COMMITS = 250


def squash_message(pr, commits):
    """The squash's title and message, as GitHub writes them for this repository, with each co-author named once.

    GitHub adds a line per commit author only when it writes the message itself, so it would keep the old bot address.
    """
    number, author = pr["number"], ((pr.get("user") or {}).get("login") or "").lower()
    named, bodies = {}, []

    def name(who, email):
        email = email.strip()
        if email.lower() == HARNESS_EMAIL or HARNESS_OLD_ADDRESS.match(email):
            who, email = HARNESS_NAME, HARNESS_EMAIL
        named.setdefault(email.lower(), f"Co-authored-by: {who} <{email}>")

    for commit in commits:
        lines = []
        for line in commit["commit"]["message"].splitlines():
            found = CO_AUTHOR.match(line)
            if found:
                name(found.group(1), found.group(2))
            else:
                lines.append(line)
        body = "\n".join(lines).strip()
        if body:
            bodies.append(body)
        written = commit["commit"]["author"]
        if ((commit.get("author") or {}).get("login") or "").lower() != author or not author:
            name(written["name"], written["email"])
    if len(commits) == 1 and bodies:
        title, _, body = bodies[0].partition("\n")
        title, text = f"{title.strip()} (#{number})", body.strip()
    else:
        title, text = f"{pr['title']} (#{number})", "\n\n".join(f"* {body}" for body in bodies)
    message = "\n\n".join(part for part in (text, "\n".join(named.values())) if part)
    return title, message


def squash_fields(client, number, output):
    """The merge request's message fields. The message is never worth a merge: anything unread leaves it to GitHub."""
    pr, commits = client.api(f"pulls/{number}"), []
    for page in range(1, 4):
        listed = client.api(f"pulls/{number}/commits?per_page=100&page={page}")
        commits += listed
        if len(listed) < 100:
            break
    if not commits or len(commits) >= MAX_COMMITS:
        raise ValueError(f"{len(commits)} commits read")
    title, message = squash_message(pr, commits)
    path = Path(output) / "squash-message.txt"
    path.write_text(message + "\n")
    return ["-f", f"commit_title={title}", "-F", f"commit_message=@{path.resolve()}"]


def confirm_merge(client, number, head, expected_tree, response, tested_tree=None):
    # A successful write can outlive an HTTP timeout. Observe the same PR;
    # never submit the mutation twice or assume that a timeout rejected it.
    for attempt in range(5):
        pr = client.api(f"pulls/{number}")
        if pr.get("merged") is True:
            sha = pr.get("merge_commit_sha", "")
            if (pr.get("number") != number or pr.get("head", {}).get("sha") != head
                    or pr.get("base", {}).get("ref") != "main"
                    or pr.get("base", {}).get("repo", {}).get("full_name", "").lower() != client.repository.lower()
                    or not re.fullmatch(r"[0-9a-f]{40}", sha)):
                raise ValueError("merged PR identity differs from the reviewed source")
            if response and response.get("merged") is True and response.get("sha") != sha:
                raise ValueError("merge response and actual PR commit disagree")
            commit = client.api(f"git/commits/{sha}")
            if commit.get("sha") != sha:
                raise ValueError("merge commit lookup returned another source")
            tree = commit.get("tree", {}).get("sha")
            if not re.fullmatch(r"[0-9a-f]{40}", tree or ""):
                raise ValueError("merge commit is missing its source tree")
            return dict(commit=sha, tree=tree, same_reviewed_tree=tree == expected_tree,
                        same_tested_tree=tree == (tested_tree or expected_tree),
                        merged_at=pr.get("merged_at"), parents=[p["sha"] for p in commit.get("parents", [])])
        if pr.get("state") == "closed" or attempt == 4:
            break
        time.sleep(1)
    raise ValueError("merge outcome not confirmed; inspect this same PR before any further action")


def finish(client, root, number, run_id, scope, head, base, output, *, merge=False, wait_timeout=900, timeout=90):
    output.mkdir(parents=True, exist_ok=False)
    record = dict(schema=1, kind="validated-pr-merge", repository=client.repository,
                  pr=number, run_id=run_id, scope=scope, reviewed_head=head, reviewed_base=base,
                  merge_authorized=merge, started_at=ci.utc_now(), status="not_merged", phases={})
    evidence = None
    automatic = run_id is None and scope is None

    def save():
        temporary = output / "receipt.tmp"
        temporary.write_text(json.dumps(record, indent=2) + "\n")
        temporary.replace(output / "receipt.json")

    def phase(name, action):
        started = time.monotonic()
        detail = record["phases"][name] = {"started_at": ci.utc_now()}
        save()
        try:
            return action()
        finally:
            detail.update(finished_at=ci.utc_now(), duration_seconds=round(time.monotonic() - started, 3))
            save()

    def checked(ready):
        source, main = preflight(client, root, number, head, base, ready=ready)
        if main != base and not automatic:
            raise ValueError("main moved; use automatic CI")  # only automatic PR CI may lead to a clear
        if main != base:
            record["main_moved"] = {"overlap": None, "clear": False}
            counts, paths = compare_with_main(root, head, base, main)
            record["main_moved"].update(counts)
            if paths:
                raise ValueError(overlap_refusal(paths))
        if not ready:
            queue.refuse_paths(root, main, head, client.repository, number)
        return source, main

    try:
        client.deadline = time.monotonic() + timeout
        # An overlap with a moved main refuses here, before any CI wait.
        record["reviewed_source"], main = phase("preflight", lambda: checked(False))
        if automatic:
            run = phase("find_automatic_ci", lambda: queue.pr_run(client, head))
            record["run_id"] = run_id = run["id"]
        client.deadline = time.monotonic() + wait_timeout
        observed = phase("waiting", lambda: ci.wait_for_run(client, run_id))
        client.deadline = time.monotonic() + timeout
        evidence_dir = output / "ci"
        evidence_dir.mkdir()
        if automatic:
            evidence = phase("collection", lambda: queue.gate_evidence(client, observed, evidence_dir, root, base, main,
                                                                       number))
            record["pr_evidence"] = evidence
            if (evidence["source_sha"] != head
                    or evidence["source_tree"] != record["reviewed_source"]["tree"]):
                raise ValueError("automatic CI does not cover the reviewed source")
            latest = queue.pr_run(client, head)
            if latest["id"] != run_id or latest["run_attempt"] != observed["run_attempt"]:
                raise ValueError("automatic PR CI changed during verification; follow the latest run")
            tested_tree = evidence["source_tree"]
        else:
            def collect():
                # A PR's run took its workflows from a merge that only automatic CI's check reads (gate_evidence).
                if observed.get("event") != "workflow_dispatch":
                    raise ValueError(f"legacy --run takes a run started by hand (workflow_dispatch), and run {run_id} "
                                     "is not one; use automatic CI")
                mains_planner, (paths, _, suites, _) = queue.selected_suites(root, main, head)
                # A run by hand carries no local receipts.
                checks = mains_planner.local_checks
                needed = checks.required_checks(paths, core=queue.head_core(root, head, checks))
                if needed:
                    raise ValueError(f"this PR's diff needs local checks ({', '.join(needed)}); use automatic CI")
                manual = mains_planner.MANUAL.get(scope, ())
                queue.require_suites(observed, suites, manual)
                collected = ci.collect(client, root, run_id, scope, head, evidence_dir, number, expected_run=observed)
                # The scope's jobs by main's plan, not record-ci-validation's narrower list. No end-to-end scope and no
                # local receipts here, so nothing within the suites.
                queue.require_jobs(observed, queue.run_jobs(client, observed),
                                   queue.required_jobs(mains_planner, manual))
                return collected
            evidence = phase("collection", collect)
            (evidence_dir / "receipt.json").write_text(json.dumps(evidence, indent=2) + "\n")
            (evidence_dir / "validation.md").write_text(ci.markdown(evidence))
            if evidence["status"] != "passed":
                raise ValueError("CI evidence requires source review; no merge requested")
            tested_tree = evidence["source"]["tested_tree"]
        source, final_main = phase("final_source_check", lambda: checked(True))
        if source != record["reviewed_source"]:
            raise ValueError("reviewed source changed before merge")
        if final_main != main:
            # main's planner verified reused results against the main read at collection, not the one the merge lands on.
            if evidence.get("reused"):
                raise ValueError("main moved during the CI wait; run the helper again")
            # The clear names this main: its planner checks the run as the one at collection did (none was reused), with
            # a fresh bounded budget for the reads.
            client.deadline = time.monotonic() + timeout

            def recheck():
                final_planner, selection = queue.selected_suites(root, final_main, head)
                try:
                    queue.check_pr_run(client, observed, final_planner, selection, root, evidence, number)
                except ValueError as error:
                    raise ValueError(f"main moved during the CI wait to {final_main[:12]}; {error}") from None
            phase("final_run_check", recheck)
        main = final_main
        if main != base:
            # An overlap already refused inside checked(True); the person merges with a command that checks main first.
            record["main_moved"]["clear"] = True
            raise ValueError(clear_answer(client.repository, number, head, main))
        record["status"] = "ready"
        save()
        if merge:
            fields = []
            try:
                fields = squash_fields(client, number, output)
            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError) as error:
                record["squash_message_error"] = str(error)
            record.update(status="merge_requested", merge_requested_at=ci.utc_now())
            save()  # Retain the exact intended mutation before sending it.
            response = None
            try:
                response = phase("merge_request", lambda: client.command(
                    "api", "--method", "PUT", f"repos/{client.repository}/pulls/{number}/merge",
                    "-f", f"sha={head}", "-f", "merge_method=squash", *fields))
                record["merge_response"] = response
            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
                record["merge_request_error"] = str(error)
            # Inspection gets a fresh bounded budget even if the write timed out.
            client.deadline = time.monotonic() + min(timeout, 30)
            record["merge"] = phase("verification", lambda: confirm_merge(
                client, number, head, record["reviewed_source"]["tree"], response, tested_tree=tested_tree))
            record["status"] = "merged" if record["merge"]["same_reviewed_tree"] else "merged_source_review_required"
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError, ci.zipfile.BadZipFile) as error:
        record["error"] = str(error)
        record["status"] = ("merge_not_confirmed" if "merge_requested_at" in record
                            else "clear" if record.get("main_moved", {}).get("clear") else "not_merged")
    record["finished_at"] = ci.utc_now()
    save()
    lines = [f"PR #{number}: **{record['status']}**.",
             f"Reviewed head `{head}`; reviewed main `{base}`."]
    if "error" in record:
        lines.append(record["error"])
    if "merge" in record:
        result = record["merge"]
        lines.append(f"Merged commit `{result['commit']}`; reviewed target tree matches: `{result['same_reviewed_tree']}`; "
                     f"full tested tree matches: `{result['same_tested_tree']}`.")
    if evidence is not None:
        if automatic:
            lines += ["", f"Verified [automatic PR CI]({evidence['url']}) for `{evidence['source_sha']}`."]
            lines += [f"- reused {suite} from {record['run_url']} (attempt {record['run_attempt']}, `{record['origin_sha']}`), "
                      f"re-derived with main's planner: {record['reason']}" for suite, record in sorted(evidence.get("reused", {}).items())]
        else:
            lines += ["", ci.markdown(evidence)]
    (output / "merge.md").write_text("\n".join(lines) + "\n")
    return record


def stop(number, frame):
    # As an exception, so every finally runs: the PR's temporary tree is removed when the terminal closes or on SIGTERM.
    # Once: a second signal (a closing terminal often sends SIGHUP twice) must not cut that cleanup short.
    for name in ["SIGTERM", "SIGHUP", "SIGINT"]:
        if hasattr(signal, name):  # Windows has no SIGHUP
            signal.signal(getattr(signal, name), signal.SIG_IGN)
    raise SystemExit(128 + number)


def main():
    for name in ["SIGTERM", "SIGHUP"]:
        # A signal ignored on start stays ignored: nohup make merge-pr asks the helper to outlive the terminal.
        if hasattr(signal, name) and signal.getsignal(getattr(signal, name)) is not signal.SIG_IGN:
            signal.signal(getattr(signal, name), stop)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pr", type=int)
    parser.add_argument("--run", type=int, help="legacy manual-run evidence; normally follows automatic PR CI")
    parser.add_argument("--scope", choices=ci.SCOPES, help="required only with legacy --run")
    parser.add_argument("--queue", action="store_true", help="explicitly use an available merge queue; not required for ordinary merges")
    parser.add_argument("--base-branch", default="main", help="queue target; use a disposable branch for rollout trials")
    parser.add_argument("--reviewed-head", required=True, help="full commit SHA already reviewed, including required non-CI checks")
    parser.add_argument("--reviewed-base", required=True, help="full main SHA included in the reviewed head")
    parser.add_argument("--repo", default="autonomous-ai/openharness")
    parser.add_argument("--merge", action="store_true", help="perform the authorized squash merge after verification; default: preview only")
    parser.add_argument("--wait-timeout", type=float, default=900)
    parser.add_argument("--timeout", type=float, default=90, help="budget for preflight and, separately, post-CI operations")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if (args.pr < 1 or (args.run is not None and args.run < 1)
            or any(not re.fullmatch(r"[0-9a-f]{40}", sha) for sha in [args.reviewed_head, args.reviewed_base])
            or any(not 0 < value < float("inf") for value in [args.wait_timeout, args.timeout])
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*", args.repo)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_/-]*", args.base_branch)):
        parser.error("supply positive IDs/budgets, full reviewed SHAs, and a valid repository")
    # The checkout holding this script is the one checked against main: make runs the script beside its Makefile, so a
    # checkout of the PR in the working folder never stands for it.
    root = Path(__file__).resolve().parents[1]
    try:
        checkouts = {Path(git(where, "rev-parse", "--show-toplevel")).resolve() for where in [root, Path.cwd()]}
        # A linked worktree shares another clone's config and hooks, which git status in it could run. Checked here,
        # before any GitHub read and before git status runs in it.
        linked = len({(root / git(root, "rev-parse", name)).resolve() for name in ["--git-dir", "--git-common-dir"]}) > 1
    except (subprocess.SubprocessError, OSError):
        checkouts, linked = set(), False
    if checkouts != {root}:
        print("run make merge-pr from the checkout of origin/main that holds it", file=sys.stderr)
        return 1
    if linked:
        print("run make merge-pr in the merge clone, not a worktree of another clone", file=sys.stderr)
        return 1
    output = args.output or root / ".harness/validation" / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ") + f"-merge-{args.pr}")
    client = ci.Client(args.repo, time.monotonic() + args.timeout)
    # Ordinary merges use automatic PR CI directly. Respect an actual queue
    # rule without making queue setup a prerequisite for every repository.
    rules = client.api(f"rules/branches/{args.base_branch}")
    queued = args.queue or any(rule.get("type") == "merge_queue" for rule in rules)
    if queued:
        record = queue.finish(client, root, args.pr, args.reviewed_head, args.reviewed_base, output,
                              merge=args.merge, wait_timeout=args.wait_timeout, timeout=args.timeout, branch=args.base_branch)
    else:
        if (args.run is None) != (args.scope is None) or args.base_branch != "main":
            parser.error("direct merging targets main; supply --run and --scope together only for legacy manual evidence")
        record = finish(client, root, args.pr, args.run, args.scope, args.reviewed_head,
                        args.reviewed_base, output, merge=args.merge, wait_timeout=args.wait_timeout, timeout=args.timeout)
    print(f"{record['status']}: {output / 'merge.md'}")
    if "error" in record:
        print(record["error"], file=sys.stderr)
    return {"merged": 0, "ready": 0, "ready_for_queue": 0, "merged_source_review_required": 3,
            "clear": 4}.get(record["status"], 1)


if __name__ == "__main__":
    sys.exit(main())
