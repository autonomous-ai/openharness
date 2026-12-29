#!/usr/bin/env python3
"""The weekly CI report (#6107): this week's `ci.yml` and `cli-e2e.yml` against the week before, and one issue when CI
got worse. It reads within READ_BOUND GETs and writes only that issue or a comment on it. Every name it writes comes
from this repository's own workflows, cut to plain letters; run titles, branches and people are never read into it."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import statistics
import subprocess
import time

# The repository token's GETs are shared by every workflow (1,000 an hour); a week reads about 180.
READ_BOUND = 300
LIST_PAGES = 10  # of 100 runs per workflow and week: the API's own ceiling of 1,000.
JOB_RUNS = {"ci.yml": 40, "cli-e2e.yml": 20}  # passing runs of this week whose jobs are read.
RED_RUNS = 60  # red runs of each workflow whose jobs are read.
WORKFLOWS = {"ci.yml": "CI", "cli-e2e.yml": "CLI end to end"}
MIN_RUNS = 10  # passing runs in each week before two weeks are compared.
MIN_SHARD_RUNS = 5
SLOWER = 0.25
SHARD_SPREAD_MIN = 5
LIMIT_SHARE = 0.8
CUT_SLACK_S = 30
WAIT_P90_MIN = 10
NIGHTLY_DAYS = 7
MARKER = "<!-- ci-weekly-report -->"
BOT = "github-actions[bot]"
RECEIPT_STEP = "Require local validation receipts"
# The Codex hook trust job names this step with the CLI ref it built; a step's name, unlike a job's, can carry a step output.
CLI_STEP = "Build the CLI at "
TRUST_JOB = "Codex hook trust"
# A checkout's second try, after the first failed or was ended by its limit (#6389); it is skipped in every other job.
CHECKOUT_AGAIN = "Check out again"


class Reads:
    """GETs through `gh`, counted: past READ_BOUND the run ends red rather than read less."""

    def __init__(self, repository):
        self.repository, self.count = repository, 0

    def get(self, path):
        self.count += 1
        if self.count > READ_BOUND:
            raise RuntimeError(f"read bound passed: {READ_BOUND} GETs")
        return self._gh(["api", f"repos/{self.repository}/{path}"])

    def write(self, method, path, fields):
        """Sent once: GitHub may have written one that timed out, and a retry would write it twice. A failed write ends the
        run red, and a rerun finds what went in."""
        args = ["api", "-X", method, f"repos/{self.repository}/{path}"]
        for key, value in fields:
            args += ["-f", f"{key}={value}"]
        return self._gh(args, tries=1)

    @staticmethod
    def _gh(args, tries=3):
        # A transient read failure is retried within the job's deadline; one that stays ends the run red.
        for attempt in range(tries):
            try:
                result = subprocess.run(["gh", *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        timeout=30, text=True)
                return json.loads(result.stdout or "null")
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                if attempt == tries - 1:
                    raise
                time.sleep(2 ** attempt)


def stamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def iso(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def minutes(start, end):
    return max(0.0, (stamp(end) - stamp(start)).total_seconds() / 60)


def p90(values):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(0.9 * len(ordered)))]


def plain(name):
    """A job or workflow name as the report writes it: letters this repository's own names use, so it mentions no one. Only
    names this repository's workflows have reach it, never a run's own words."""
    return re.sub(r"[^A-Za-z0-9 ._()/,-]", "", str(name))[:80].strip() or "?"


def limits(text):
    """`timeout-minutes` of each job in a workflow file, by its id and its `name:` (one built from the matrix, by what
    comes before ` (`)."""
    found, job, in_jobs = {}, None, False
    for line in text.splitlines():
        if re.match(r"^jobs:\s*$", line):
            in_jobs = True
            continue
        if in_jobs and re.match(r"^\S", line):
            in_jobs = False
        if not in_jobs:
            continue
        head = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if head:
            job = dict(id=head.group(1), name=None, limit=None)
            found[job["id"]] = job
            continue
        if job is None:
            continue
        named = re.match(r"^    name:\s*(.+?)\s*$", line)
        if named:
            # A name built from the matrix is known by what comes before it; a written one, by itself.
            raw = named.group(1).strip("'\"")
            job["name"] = raw.split(" (")[0].split(" ${{")[0] if "${{" in raw else raw
        limited = re.match(r"^    timeout-minutes:\s*(\d+)\s*$", line)
        if limited:
            job["limit"] = int(limited.group(1))
    out = {}
    for job in found.values():
        if job["limit"] is not None:
            out[job["id"]] = job["limit"]
            if job["name"]:
                out[job["name"]] = job["limit"]
    return out


def suite_of(name):
    """A sharded job's suite (`e2e (3)` → `e2e`, `desktop-tests (linux, 2)` → `desktop-tests (linux)`), or None."""
    match = re.match(r"^(.*?) \((.*)\)$", name)
    if not match:
        return None
    parts = [part.strip() for part in match.group(2).split(",")]
    if not parts[-1].isdigit():
        return None
    return match.group(1) + (f" ({', '.join(parts[:-1])})" if len(parts) > 1 else "")


def red_group(jobs):
    """A red `ci.yml` run's group: a draft, a missing local receipt only, or a real failure."""
    failed = {j["name"] for j in jobs if j["conclusion"] in {"failure", "timed_out", "cancelled"}}
    process = next((j for j in jobs if j["name"] == "process-checks"), None)
    others = [j for j in jobs if j["name"] not in {"plan", "process-checks", "ci/required"}]
    if failed == {"ci/required"} and process and process["conclusion"] == "success" \
            and all(j["conclusion"] == "skipped" for j in others):
        return "draft"
    if process and process["conclusion"] == "failure" and failed <= {"process-checks", "ci/required"}:
        step = next((s for s in process.get("steps", []) if s.get("conclusion") == "failure"), None)
        if step and step["name"].startswith(RECEIPT_STEP):
            return "receipt only"
    return "real failure"


def read_week(reads, workflow, start, end, status=None):
    runs, total = [], 0
    for page in range(1, LIST_PAGES + 1):
        query = f"created={iso(start)}..{iso(end)}&per_page=100&page={page}" + (f"&status={status}" if status else "")
        data = reads.get(f"actions/workflows/{workflow}/runs?{query}")
        total = data["total_count"]
        runs += data["workflow_runs"]
        if len(runs) >= total or not data["workflow_runs"]:
            break
    return runs, total


def jobs_of(reads, run_id):
    """A run's jobs, or None for one of over 200: a pull request's run may hold as many as it likes, and the report goes on
    without it."""
    data = reads.get(f"actions/runs/{run_id}/jobs?per_page=100&page=1")
    if data["total_count"] > 200:
        return None
    jobs = data["jobs"]
    if len(jobs) < data["total_count"]:
        jobs += reads.get(f"actions/runs/{run_id}/jobs?per_page=100&page=2")["jobs"]
    return jobs


def passing(runs):
    return [r for r in runs if r["conclusion"] == "success" and r.get("run_attempt", 1) == 1 and r.get("run_started_at")]


def duration(run):
    return minutes(run["run_started_at"], run["updated_at"])


def measure(reads, workflow, limit_of, now):
    week, before = now - timedelta(days=7), now - timedelta(days=14)
    runs, total = read_week(reads, workflow, week, now)
    earlier, _ = read_week(reads, workflow, before, week, status="success")
    name = WORKFLOWS[workflow]
    out = dict(workflow=name, runs=total, read=len(runs), capped=total > len(runs), findings=[], notes=[])
    now_pass, then_pass = passing(runs), passing(earlier)
    if len(now_pass) < MIN_RUNS or len(then_pass) < MIN_RUNS:
        out["notes"].append(f"{name}: no verdict on run time, {min(len(now_pass), len(then_pass))} passing runs "
                            f"in a week (needs {MIN_RUNS})")
    else:
        for label, of in (("Median, passing runs", statistics.median), ("90th percentile, passing runs", p90)):
            this, last = of([duration(r) for r in now_pass]), of([duration(r) for r in then_pass])
            if this > last * (1 + SLOWER):
                out["findings"].append(dict(check=label, where="whole run", this=f"{this:.1f} min",
                                            before=f"{last:.1f} min", limit=f"+{SLOWER:.0%}"))
    sampled = sorted(now_pass, key=lambda r: r["created_at"], reverse=True)[:JOB_RUNS[workflow]]
    red = sorted([r for r in runs if r["conclusion"] in {"failure", "timed_out"}],
                 key=lambda r: r["created_at"], reverse=True)[:RED_RUNS]
    spreads, waits, near, cut, unknown, groups, large, again = {}, [], {}, {}, set(), {}, 0, 0
    for run, is_red in [(r, False) for r in sampled] + [(r, True) for r in red]:
        jobs = jobs_of(reads, run["id"])
        if jobs is None:
            large += 1
            continue
        if is_red and workflow == "ci.yml":
            group = red_group(jobs)
            groups[group] = groups.get(group, 0) + 1
        shards = {}
        for job in jobs:
            if job["conclusion"] == "skipped" or not job.get("started_at") or not job.get("completed_at"):
                continue
            again += sum(step["name"] == CHECKOUT_AGAIN and step.get("conclusion") not in {None, "skipped"}
                         for step in job.get("steps", []))
            used = minutes(job["started_at"], job["completed_at"])
            waits.append(minutes(job["created_at"], job["started_at"]))
            base = job["name"] if job["name"] in limit_of else job["name"].split(" (")[0]
            limit = limit_of.get(base)
            if limit is None:
                unknown.add(base)
            elif job["conclusion"] in {"cancelled", "failure", "timed_out"} and used * 60 >= limit * 60 - CUT_SLACK_S:
                cut[base] = (limit, cut.get(base, (limit, 0))[1] + 1)
            elif used > limit * LIMIT_SHARE:
                most, n, _ = near.get(base, (0.0, 0, limit))
                near[base] = (max(most, used), n + 1, limit)
            suite = suite_of(job["name"])
            # A pull request's run may rename its jobs: a suite counts only when this repository's workflow has its job,
            # and is written by that job's name alone (the brackets are the run's words).
            if suite and not is_red and suite.split(" (")[0] in limit_of:
                shards.setdefault(suite, []).append(used)
        for suite, used in shards.items():
            if len(used) >= 2:
                spreads.setdefault(suite, []).append(max(used) - min(used))
    widest = {}
    for suite, values in spreads.items():
        if len(values) >= MIN_SHARD_RUNS:
            job_name = suite.split(" (")[0]
            widest[job_name] = max(widest.get(job_name, 0.0), statistics.median(values))
    for job_name, spread in sorted(widest.items()):
        if spread > SHARD_SPREAD_MIN:
            out["findings"].append(dict(check="Shard spread", where=job_name, this=f"{spread:.1f} min", before="",
                                        limit=f"{SHARD_SPREAD_MIN} min"))
    for base, (limit, n) in sorted(cut.items()):
        out["findings"].append(dict(check="Cut by its time limit", where=base, this=f"{n} runs", before="",
                                    limit=f"{limit} min"))
    for base, (most, n, limit) in sorted(near.items()):
        out["findings"].append(dict(check="Time limit", where=base, this=f"{most:.0f} of {limit} min ({n} runs)",
                                    before="", limit=f"{LIMIT_SHARE:.0%}"))
    if waits and p90(waits) > WAIT_P90_MIN:
        out["findings"].append(dict(check="Wait for a runner, 90th percentile", where="all jobs",
                                    this=f"{p90(waits):.1f} min", before="", limit=f"{WAIT_P90_MIN} min"))
    if large:
        out["notes"].append(f"{name}: {large} run{'s' if large > 1 else ''} of over 200 jobs not read")
    out["checkouts_again"] = dict(count=again, runs=len(sampled) + len(red) - large)
    out.update(red_read=len(red), red_runs=sum(r["conclusion"] in {"failure", "timed_out"} for r in runs),
               red_groups=groups, unknown_limits=len(unknown))
    return out


def trust_of(reads, now):
    # Scheduled runs only: a run by hand is a probe, not the weekly signal.
    run = next(iter(reads.get("actions/workflows/codex-hook-trust.yml/runs?event=schedule&status=completed&per_page=1")
                    ["workflow_runs"]), None)
    if not run:
        return None
    # The trust job's own result, not the run's: the same workflow also guards the engines' sign-in pins (#5412).
    job = next((j for j in reads.get(f"actions/runs/{run['id']}/jobs?per_page=100")["jobs"] if j.get("name") == TRUST_JOB), {})
    cli = next((s["name"][len(CLI_STEP):] for s in job.get("steps", [])
                if s["name"].startswith(CLI_STEP) and s["conclusion"] != "skipped"), None)
    return dict(conclusion=job.get("conclusion"), cli=cli, completed_at=run["updated_at"],
                days=round((now - stamp(run["updated_at"])).total_seconds() / 86400, 1))


def nightly_of(reads, now):
    runs = reads.get("actions/workflows/cli-e2e.yml/runs?branch=main&status=success&per_page=100")["workflow_runs"]
    runs = [r for r in runs if r["event"] in {"push", "schedule", "workflow_dispatch"}]
    last = max(runs, key=lambda r: r["updated_at"], default=None)
    return None if last is None else dict(completed_at=last["updated_at"],
                                          days=round((now - stamp(last["updated_at"])).total_seconds() / 86400, 1))


def ago(days):
    return f"{days:g} day{'' if days == 1 else 's'} ago"


def week_of(now):
    year, week, _ = now.isocalendar()
    return f"{year}-W{week:02d}"


def text_of(now, measured, trust, nightly, findings):
    lines = [f"**CI got worse, week to {iso(now)}**" if findings else f"**CI, week to {iso(now)}: nothing got worse**", ""]
    if findings:
        lines += ["| Check | Workflow | Where | This week | Week before | Limit |", "|---|---|---|---|---|---|"]
        for workflow, f in findings:
            lines.append(f"| {f['check']} | {plain(workflow)} | {plain(f['where'])} | {f['this']} | {f['before']} | {f['limit']} |")
        lines.append("")
    for m in measured:
        groups = " · ".join(f"{k} {m['red_groups'].get(k, 0)}" for k in ("draft", "receipt only", "real failure"))
        lines.append(f"{m['workflow']}: {m['runs']} runs{' (newest ' + str(m['read']) + ' read)' if m['capped'] else ''}, "
                     f"{m['red_runs']} red" + (f" ({m['red_read']} read: {groups})" if m["workflow"] == "CI" else "") + ".")
        lines.append(f"{m['workflow']}: {m['checkouts_again']['count']} checkouts tried again in the "
                     f"{m['checkouts_again']['runs']} runs read.")
        lines += [note + "." for note in m["notes"]]
    lines.append("Codex hook trust: " + (f"{plain(trust['conclusion'])}, {ago(trust['days'])}, CLI "
                 f"{plain(trust['cli']) if trust['cli'] else 'not recorded'}." if trust else "no scheduled run yet."))
    lines.append("Nightly e2e on main: " + (f"passed {ago(nightly['days'])}." if nightly else "no passing run found."))
    return "\n".join(lines) + "\n"


def report(reads, now, files):
    measured = [measure(reads, workflow, limits(files[workflow]), now) for workflow in WORKFLOWS]
    trust, nightly = trust_of(reads, now), nightly_of(reads, now)
    findings = [(m["workflow"], f) for m in measured for f in m["findings"]]
    if trust is not None and trust["conclusion"] != "success":
        findings.append(("Codex hook trust", dict(check="Last scheduled run", where=TRUST_JOB, this=str(trust["conclusion"]),
                                                  before="", limit="success")))
    if nightly is None or nightly["days"] > NIGHTLY_DAYS:
        findings.append(("CLI end to end", dict(check="Last passing nightly on main", where="main",
                                                this="none" if nightly is None else ago(nightly["days"]),
                                                before="", limit=f"{NIGHTLY_DAYS} days")))
    return dict(measured=measured, trust=trust, nightly=nightly, findings=findings,
                text=text_of(now, measured, trust, nightly, findings))


def publish(reads, now, body):
    """One issue at a time: a new one, or one comment a week on the one open. A rerun of the same week writes nothing."""
    week = f"<!-- ci-weekly-report week:{week_of(now)} -->"
    issues = reads.get("issues?state=open&labels=proposal&creator=github-actions%5Bbot%5D&per_page=100")
    issue = next((i for i in issues if "pull_request" not in i and (i.get("user") or {}).get("login") == BOT
                  and MARKER in (i.get("body") or "")), None)
    if issue is None:
        made = reads.write("POST", "issues", [("title", "CI got worse: the weekly report"), ("body", f"{MARKER}\n{week}\n{body}"),
                                              ("labels[]", "proposal")])
        return dict(action="opened", issue=made["number"])
    if week in (issue.get("body") or ""):
        return dict(action="none, this week is written", issue=issue["number"])
    since = iso(now - timedelta(days=8))
    comments = reads.get(f"issues/{issue['number']}/comments?since={since}&per_page=100")
    # Anyone may comment on the issue: only the workflow's own comment says this week is written.
    if any((c.get("user") or {}).get("login") == BOT and week in (c.get("body") or "") for c in comments):
        return dict(action="none, this week is written", issue=issue["number"])
    reads.write("POST", f"issues/{issue['number']}/comments", [("body", f"{week}\n{body}")])
    return dict(action="added", issue=issue["number"])


def main():
    now = datetime.now(timezone.utc).replace(microsecond=0)
    reads = Reads(os.environ["GITHUB_REPOSITORY"])
    root = Path(os.environ.get("GITHUB_WORKSPACE", "."))
    files = {w: (root / ".github/workflows" / w).read_text() for w in WORKFLOWS}
    result = report(reads, now, files)
    published = publish(reads, now, result["text"]) if result["findings"] else dict(action="none, a quiet week")
    out = dict(schema=2, measured_at=iso(now), reads=reads.count, read_bound=READ_BOUND, published=published,
               **{k: result[k] for k in ("measured", "trust", "nightly")}, findings=[f for _, f in result["findings"]])
    Path(os.environ["RUNNER_TEMP"], "ci-health.json").write_text(json.dumps(out, indent=2) + "\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        summary.write(result["text"] + f"\nIssue: {published['action']}. Reads: {reads.count} of {READ_BOUND}.\n")
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
