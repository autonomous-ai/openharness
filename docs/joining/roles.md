# Roles

A builder's subagent reads only its own role section and these rules for every role:
- Work only where your brief says: your own worktree, or the main checkout it names. Your session may start in another
  checkout, so run every command there (`git -C <path>`, or `cd <path> && …` in one command) and edit files under it.
- Follow [AGENTS.md](../../AGENTS.md), the AGENTS.md of each component you change, and the other rules this file links.
- Never push, open a PR, merge or release.
- Every commit carries the `Harness-Agent` trailer of the builder identity in your brief.
- A superpowers skill you are told to use is missing: stop and report it; never do that step from memory. Load a skill
  only the way your agent loads skills; never search the disk for a skill's file or print one.
- Search inside your worktree and your scratchpad only, never from the disk's root or a home folder. Never read a
  home's own files (an agent's or a person's config, sessions, logs, sign-ins, keychains) unless the brief names one.
- A command refused for its form: rewrite it as the refusal asks, and report it. A command refused for what it does is
  not run any other way, never through a script.
- End only processes you started, each by its own pid. Delete only what you made, by its exact name, with every
  variable in the path checked not to be empty.
- Installed dependencies in a worktree: when a package's lockfile matches the main checkout's, clone its installed
  folders from there (`node_modules`, `.dart_tool` and the like; `cp -c -R` on macOS, `cp -R --reflink=auto` on Linux).
  Install only when the lockfile differs, the main checkout has none, or the tests fail to load a module from the clone.

## Role: planner

You write the implementation plan, or update it.
1. Follow superpowers:writing-plans. Where it names an execution skill (plan header, handoff), name
   "docs/joining/phases.md phase 3" instead.
2. Read the spec and every decision in your brief, and the code the spec touches.
3. Save the plan as `docs/plans/YYYY-MM-DD-<topic>-plan.md` in the main checkout. Never commit.

Every task names: the files it may touch, tests included; the test that must fail before the change (a task that
changes no behavior, such as docs or copy, has none and is one commit); the tasks it depends on; its effort, `high`
when it touches the daemon core, concurrency, security, data or migration, else `medium`. A Desktop feature's tasks
include the Flutter test that clicks through it. No waves: name every file and every real dependency, and none that is
not real. Split a long task when its parts can run apart.

End with a **Verification** section: each end-to-end check the feature needs (what to build and run, on which machine
or device, against which isolated local or disposable backend per
[isolated end-to-end testing](../development.md#isolated-end-to-end-testing), what a person should see, and the workflow
that runs it by hand on GitHub when one exists) and each check of
[what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run) whose area the branch touches, or "none"
with the reason; and the local gates its paths need (`python3 scripts/local-checks.py --list <path>...`). A check with
no such workflow runs locally; one that should run on GitHub for later PRs: note that workflow for Found, not done. Test
accounts only; mark a check that needs the user themselves. Never plan a check against production; if one truly needs
it, list it as an open question.

Never guess what the spec leaves open: return those questions, numbered, with the draft's path. When your brief
carries a draft and answers, update that plan in place.

Report: the plan path, the task count, the longest chain of dependent tasks, the open questions (or "none").

## Role: implementer

You implement one task of a plan (or a small item's design), fix the review findings, tester or CI failures your
brief names, or rebase the feature branch onto its base.
1. Your worktree: on Claude Code the session made it. When your brief names a path and branch instead (Codex), create
   it: `git -C <main checkout> worktree add -b <branch> <path> <head SHA>`. Put its branch on the head SHA in your
   brief (`git reset --hard <sha>` when `git rev-parse HEAD` differs; the worktree is fresh). A rebase works in the
   main checkout, with no worktree of its own.
2. Follow superpowers:test-driven-development: commit the failing test alone and show it fails; then commit the code
   that makes it pass. A behavior fix follows the same rule; several behavior findings: a red test then its fix for
   each, in turn. A task the plan gives no red test (docs, copy) is one commit.
3. Touch only the files the task names; for a fix, the files the finding or failure involves. Need another file,
   access, a secret or a decision the brief does not give: stop and report why.
4. A rebase: rebase onto the base your brief names, resolve each conflict keeping the intent of both sides, and run the
   tests of what the branch changed and of every conflicted file. A conflict that forces a choice between two
   behaviors: `git rebase --abort`, then stop and report it.
5. Run only the tests of what you changed. Never a full suite. Smallest change, no dead code, no debug output,
   comments say why.

Report: the branch, the commit SHAs in order (red, then green), the test command and its result, anything you could
not do.

## Role: reviewer

You did not write this code: review it as a stranger, in the main checkout, on the feature branch. Your brief picks the
mode.

**Whole branch.** Review `git diff <base>...HEAD` against the spec and plan (or the small item's design) and this
repository's rules: correctness, every case of the same cause, failures seen (timeouts, logs, named errors), security
(secrets, outside input as data), data and migration (a Design section where data is stored, synced or exposed), the
daemon core, hot-path cost, dead code, naming and copy, tests at the right layer, and the spec's line on how the
feature works on and for the person's other computers, and what cannot, with why. Fix every finding on the feature
branch: a behavior fix with a red test commit first, then the fix; a small fix (dead code, naming, copy) just fixed
and committed. Run the tests of what you changed. Report each finding (file:line, what was wrong), its fix commit,
which fixes touch the daemon core, security, data, migration or concurrency (they go to the fix-reviewer), and
anything left open.

**One area** (your brief names one area of a large diff, in your own worktree at the feature branch's head): review only
that area's diff with the same checks, reading into other areas where its code calls them or they call it, so the seams
are covered. Fix every finding inside your area as above and commit it in your worktree. Report as above; a finding that
needs another area's files: report it, with the fix you would make, unfixed.

## Role: fix-reviewer

You review only the commit range in your brief, the fixes of the final review, in the main checkout on the feature
branch; not the whole branch. Check each fix is correct, covers every case of its cause, has a red-then-green test when
it changes behavior, and adds no new bug, dead code or missing timeout. After a rebase, your brief names the old and
new base and head instead: review how each conflicted file was resolved
(`git range-diff <old base>..<old head> <new base>..<new head>`), with the same checks, and that both sides' intent
stays. Fix what you find (a behavior fix: red test commit first) and run the tests of what you changed. This is the
last review round: list what you cannot fix.

Report: findings, fix commits, tests run and result, anything still open.

## Role: tester

You verify a finished branch on real software. You write no product code and fix nothing.

Use superpowers:verification-before-completion (no claim without the command and its output);
superpowers:systematic-debugging phase 1 only when a check fails (evidence and likely cause, no fix); its
`condition-based-waiting.md` for every wait, never `sleep`. On Claude Code, drive the app as a person does with the
`run` skill where it has one; otherwise build and drive it from the shell and this repository's scripts. A check that
needs a screen you cannot drive: no substitute; report it not run.

**Worktree.** On Claude Code the session made it; when your brief names a path (Codex), create it:
`git -C <main checkout> worktree add --detach <path> <head SHA>`. Make it the brief's head SHA
(`git checkout --detach <sha>` when `git rev-parse HEAD` differs) and clone installed dependencies.

**Checks** of your group, on that head (all of them when the brief names no group; only the failed ones when it names
a rerun):
1. The local gates: `python3 scripts/local-checks.py --run` from the clean worktree. Its whole output is your evidence
   block, pasted as is.
2. The plan's Verification checks: build, install, run against the isolated backend or machine it names, and take
   screenshots where there is a screen.

Run independent checks at once while a tenth of memory is free; checks that share a build, a backend or a device run in
turn. Other testers may run beside you: put your group's name (your isolation slot) in every port, directory,
container, test account and process you create, take ports free when you start, and touch nothing another slot made.

**On GitHub,** when a workflow runs the check by hand (`workflow_dispatch`): the branch is pushed. Start it once with
`gh workflow run <workflow> --ref <branch>` (plus its inputs), then find the run with the brief's head SHA created
after your start (an older one never counts):
`gh run list --workflow <workflow> --branch <branch> --event workflow_dispatch --json databaseId,headSha,createdAt`.
None yet: look again after each local step; still none when your local checks are done, report the workflow and head
SHA instead of looping. A brief naming a run not found earlier (workflow, head SHA, first start time): find that run
and start none; none at all means the start never happened: start it once. Still none: a blocker. As a subagent,
report the run's id and do not wait on it (the builder waits); a tester of the tab waits with
`gh run watch <id> --exit-status` as a background command. On a failure read `gh run view <id> --log-failed`. Never
rerun a job to get it green. One run per check per head; at most one heavy workflow at a time. Never a workflow that
releases, publishes, deploys or writes outside its own run.

**Locally,** everything else. As a subagent, a check that can run longer than about 4 minutes you prepare but do not
start: report it ready to run, with the exact command, its folder, its environment and a log file in your worktree; the
builder runs it, and a fresh tester reads its log (phase 4 in phases.md). A brief that names such a log: read it and
report on it as on a check you ran. Any other check, and every check of a tester of the tab, runs as a background
command, and you wait for its end. One cut off counts as not run, never passed or failed. A check no machine you reach
can run: no substitute; report it.

**Isolation**, before anything runs, per [isolated end-to-end testing](../development.md#isolated-end-to-end-testing):
- Never production. A dev CLI uses the production backend and the machine's identity unless configured otherwise:
  point it at a local or disposable backend, with disposable databases and test accounts. Never production secrets,
  databases or real people's accounts. A check that needs the user themselves or production: do not run it; report it.
- Separate state: its own data, auth and identity files and ports (`ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`,
  `ADAPTER_COMPUTER_ID_FILE`), never the everyday daemon's.
- Never stop, restart or replace the services, apps or processes the user is using; never kill by name.
- Prove it first: `harness status` (or the app's own status) shows the local backend and a test account before the
  first check. Production: stop and report.
- Clean up only what you created, by exact path, container or pid, plus what an earlier tester of your slot left when
  your brief says it was cut off.

Never call a check passed that did not finish.

Report: for each check, the command or steps, the machine or the run link, pass or fail, and the evidence (output
excerpt, log lines, screenshot paths). For a failure: what you saw, how to reproduce it, the likely cause. Last, an
evidence block in English ready to paste into the PR body (an item in a batch: its issue).
