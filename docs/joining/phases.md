# Phases

**Size.** The leader sizes each item and writes `Size: small` or `Size: full` in the item comment. Small only when all
hold; otherwise full:
- the issue says what to do, with no product question the leader cannot settle from it;
- one component, about 3 code files or fewer and under about 150 changed lines, tests not counted;
- nothing new stored, synced or exposed; no auth or security; no migration; no new screen;
- no new end-to-end check.

A **small** item runs the phases with these changes:
- Phases 1 and 2 become one short design: no brainstorming skill, spec file, builder check or planner. The builder reads
  the code it touches and posts 3 to 5 lines for the leader: what, why, where, the test that must fail first (or "no
  behavior change"), and the effort (`medium` or `high`). The leader approves it or sends it back; its approval is the
  go. The design goes in the PR body (an item in a batch: on its issue).
- Phase 3: the builder writes it itself when it is a small change by [builder.md](builder.md#models-and-effort); else
  one implementer (`P3 T1 <few words>`, the design's effort) whose brief carries the design instead of a plan.
  Test-first either way; no behavior change is one commit.
- Phase 4: one reviewer (small diff) with the design in its brief, when the change touches logic; docs, copy or config
  get no review. Testers only for the local gates of its area.

A small item that stops fitting (it passes the limits or clearly will, a product question opens, or it touches data,
auth or security) steps up at once: the builder stops its implementers, removes their worktrees, tells the leader, which
records it as full, and goes back to phase 1. Work not yet cherry-picked is dropped; what landed stays, the spec
covers it, and the spec and plan commit goes on top. Never from full to small.

**0. Worktree.** The item comment names the branch and the base. The leader checks the name against this repository's
rules and `on: push: branches` in `.github/workflows/`. The builder fetches, then creates the item worktree beside its
clone: `git -C <clone> worktree add --no-track -b <branch> <clone>-wt/<topic> origin/<base>` (`--no-track`: a branch
that tracks the base could push onto it). A branch name already taken, on GitHub or in the clone: add `-2` and tell the
leader. The worktree is the main checkout: the spec, the plan and every commit land on its branch, every command of the
item runs there, and each task's worktree starts from its head. Never two items in one checkout. The session stays in
the clone, and on Claude Code a `cd` does not carry to the next command, so each command names the main checkout
(`git -C <path>`, or `cd <path> && …` in one command), each file path is under it, and every brief carries its path.
Then write the state file (builder.md).

**1. Brainstorm.** **REQUIRED SUB-SKILL:** superpowers:brainstorming in the main session, the leader answering its
questions. It writes the spec at the docs path without committing it; a change that stores, syncs or exposes data
gets its Design section. The spec (a small item's design too) says how the feature works on and for the person's
other computers, and what cannot, with why (AGENTS.md 14). Whatever size that skill picks, a full item gets a spec and
a plan. Where it says to invoke superpowers:writing-plans, go to phase 2. End with the leader's approval of the
spec, posted whole in a comment (the leader may be on another machine, and nothing is pushed yet).

**2. Plan.** The planner's dispatch passes `high`, for the plan and every update. Its brief carries the spec's path,
every decision the user, the PM and the leader made, and the main checkout's path. The planner never guesses what the
spec leaves open: it returns those questions with the draft. The main session asks the leader in one comment, updates
the spec, and dispatches a fresh planner with the draft's path and the answers. Stop for the leader's go on the plan,
sent as the spec was: no code before it. On the go, commit the spec and the plan together as the branch's first commit
(after a step-up, on top of what landed).

**3. Implement from a queue.** No waves: a long task never holds back the tasks that do not need it.
- Every task follows **REQUIRED SUB-SKILL:** superpowers:test-driven-development: the failing test is committed, then
  the code that makes it pass.
- Before the first task, install the main checkout's dependencies, so each worktree clones them.
- A task is **ready** when every task it depends on is done and cherry-picked and it shares no file with a running
  task. Among ready tasks, start first the one the most tasks depend on, directly or through others, then plan order.
- Ready tasks start while the machine gate is open and the subagent limit allows (Limits), each to one implementer in
  the background, in its own worktree, as **REQUIRED SUB-SKILL:** superpowers:dispatching-parallel-agents says, its
  review, integrate and full-suite steps replaced by the landing steps below. The brief carries the feature branch's
  head SHA, the plan's path, the task text, its files, its failing test, its effort and the main checkout's path (on
  Codex, also the worktree path and branch). A CI fix or a rebase has no plan entry: pick its effort from the table.
- When an implementer reports done, with no review, at once:
  1. check with `git log` on its branch that its red test commit comes before its code commit (no red test: one
     commit);
  2. cherry-pick its commits onto the feature branch;
  3. run only the tests of what it changed;
  4. start every task now ready.

  A missing red commit, a conflict or a red test sends the task back to a fresh implementer from the current head, its
  brief carrying the failed report. Nothing of the failed attempt stays (a red test after the cherry-pick:
  `git revert` its commits); the tasks that depend on it wait. Either way, remove the implementer's worktree and branch.

**4. Final review, testers, pull request.** Reviewers are fresh, wrote none of the code, and follow their role section
(not superpowers:requesting-code-review). Each brief carries the base SHA, the head SHA, the spec and plan paths and the
main checkout's path. Every fix: a behavior fix gets a red then green test; a small fix (dead code, naming, copy) is
just fixed. Size the diff with `git diff --stat <base>...HEAD -- . ':!docs/plans'`:
- **Small** (under about 1,500 changed lines): one reviewer reviews the whole branch against the base and the spec and
  fixes every finding on the feature branch.
- **Large**: split it into areas that share no file (a component each, or folders of one), each a few hundred to about
  1,500 lines; one reviewer per area, all at once, each in its own worktree at the feature branch's head, reviews its
  area and fixes what it finds there, so no second agent reads the findings again. Each lands as in phase 3. A finding
  that needs two areas' files goes to one implementer once those land (`P4 review-fix seams`); two that contradict are
  settled by the spec, else by the leader.

When a fix touches the daemon core, security, data, migration or concurrency, a fresh fix-reviewer reviews **the fix
diff only** (its brief carries those commits' SHAs) and fixes what it finds; any other fix's red-then-green test is
its check. That is the last review round; anything open goes in the report. Then **REQUIRED SUB-SKILL:**
superpowers:verification-before-completion: the build and the tests of what changed pass.

**Security and core reviews.** A change that asks two security reviews (a file `make merge-pr` runs, or anything under
`.github/workflows/` or `.github/actions/`: the [validation
doc](../validation-and-release.md#reuse-after-update-branch)) gets them from two fresh reviewers of its own builder
(`P4 security#1`, `P4 security#2`), find-only, each apart from the other and from the final review; a batch's core
review (Batch pull requests) is one more (`P4 core`), dispatched by the batch's keeper. Never another builder: a fresh
subagent reads the change from a small context, where a builder woken for it reads its whole conversation again. Each
reports pass at the head or its findings; findings go to an implementer, and each such review runs again on the new
head. The builder posts each result on the issue, signed, with its label.

**Testers**, once, on the final head: the plan's Verification checks and the local gates (Local gates) of the areas the
branch touches. None when Verification says "none" and no local gate applies. A check only the user can do goes to the
leader at once; their result goes in the PR body. A check a repository workflow runs by hand (`workflow_dispatch`, "Run
workflow") runs there, however long; the rest run locally at the same time. Split the checks into **groups**, one
tester each, all at once:
- one group per machine or device (this machine, another computer, a phone, a VM);
- every check run on GitHub in one group, so heavy workflows go one at a time;
- checks that share a build in one group; the local gates in a group of their own, since the PR waits on them.

One or two checks, or all on one machine: one tester. Local groups start under the machine gate; a shared machine or
device holds one tester at a time. A group the leader gives a tester of the tab (Shared turns in builder.md) runs there,
and its report on the issue stands for that group's. Each brief names its group, its checks, the group's name as its
isolation slot, the head SHA and the main checkout's path. Each tester runs in its own worktree at that head, so landing
fixes and a rebase never change code under a running check; remove it once its group's report is in.

**A long wait is the builder's, never a tester's.** A subagent's cache lives 5 minutes, so one that waits on a run reads
its whole conversation again at each look, while the main session waits in a background command for nothing. A check
that runs longer than about 4 minutes (the local gates, a long end-to-end suite, a workflow run) the tester prepares but
does not wait on: it reports it ready to run (the command, its folder, its environment and a log file in its worktree)
or the workflow run it started. The builder runs that command as a background command writing to that log (a workflow
run: `gh run watch <id> --exit-status` as a background command); on its end, a fresh tester of the group
(`P4 e2e-read <group>`) reads the log or the run and reports as a tester does.

**The pull request beside the testers** (an item in a batch has none: Batch pull requests). Before they start: fetch the
base; if the branch conflicts, rebase first (below). Push (`git push -u origin <branch>`) and open the PR as a draft,
its body after the template, with the tab's and the builder's labels the item comment names
(`gh pr create --draft --label <tab label> --label <builder label>`), so a workflow can run on the branch. When the
local gates group passes (at once when none applies), put its receipts in the PR body (`gh pr edit`), then mark it ready
(`gh pr ready`): CI's component checks then run beside the remaining testers.

From here on, every fix (a tester or CI failure) goes to an implementer in its own worktree and lands as in phase 3;
two fixes that touch one file run one after the other. A rebase is the exception: it runs in the main checkout with no
fix running. Push once no other fix is running. Every push changes the head, so when a local gate applies, a tester
runs the local gates on the new head first and its receipts replace the old ones in the body before that push; the
other reruns start on the pushed head.

A failure goes to an implementer with the tester's evidence; then a fresh tester for that group reruns only the failed
checks, plus any passed check in another group whose area the fix touched (a check's area: the components it builds or
runs). A check still running on an older head finishes; it reruns only when a fix since touched its area. A check
reported not run (cut off) reruns once in a fresh tester; not run again, tell the leader. A check a Codex tester could
not drive (a screen it cannot reach) goes to the leader as a check held for the user. Every group's evidence goes in the
PR body before the merge.

**5. CI.** No testers: open the PR now, as above, and mark it ready. CI runs once per pushed head, and once more when
the PR is marked ready. Right after a push or `gh pr ready`, `gh pr checks` can still show an older run's (a draft's
`ci/required` fails by design): once `gh run list --commit <head> --json databaseId,event,createdAt` shows a CI run
created after that step (any event but the testers' `workflow_dispatch`; else look again 2 minutes later, a timed check,
and after 10 minutes with none, tell the leader), wait with `gh run watch <databaseId>` as a background command, then
read the gate: `gh pr checks <PR> --json name,bucket --jq '.[] | select(.name=="ci/required") | .bucket'` (`main` marks
no check required, so `gh pr checks --required` finds none). A tester's run failing there is the tester's, not CI's. No
runs after the push and the PR shows a conflict: rebase. On a failure: read the log; one implementer fixes every failure
of that run (a behavior fix red then green), then one push; a tester fix and a CI fix that land together go in one push.
A fix in the area of a passed check: that group's tester reruns it once. Never rerun a job to get it green, apart from a
recorded flaky test, or the failed `process-checks` job after the PR body gains the missing receipts: that rerun reads
the new body and runs no test again. A failure that is not this branch's (the same job fails the same way on other
pull requests that do not touch its area; `ci.yml` never runs on `main`): a small one whose cause is clear is fixed on
this branch (red then green) and named in the PR body; otherwise fix nothing and give the leader the run links. The
merge waits for its fix on `main` and a rebase onto it; the leader tells the user at once (Findings in leader.md) and
tells the builder once that fix merges.

**6. Ready to merge.** When `ci/required` passes on the head, every tester group has passed (a check the user dropped
aside), every check held for the user has passed, the user has not held the merge, GitHub shows the PR mergeable with
no conflict and no unresolved review conversation, and the evidence and local-check receipts are in the PR body: add the
label `ready-to-merge` to the PR (`gh pr edit <PR> --add-label ready-to-merge`) and go to Done. GitHub's part, as the PM
reads it too: `gh pr view <PR> --json headRefOid,mergeable,labels,body` (`mergeable` is `MERGEABLE`; `UNKNOWN` while
GitHub computes it: read it again later), the gate read as in phase 5, and the unresolved review conversations, which
must print `0` (else a person's review waits: tell the leader, which asks the user):
```
gh api graphql -F owner='{owner}' -F repo='{repo}' -F pr=<PR> -f query='query($owner:String!,$repo:String!,$pr:Int!){
  repository(owner:$owner,name:$repo){pullRequest(number:$pr){reviewThreads(first:100){nodes{isResolved}}}}}' \
  --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length'
```
A builder never merges into `main` (`make merge-pr`, `gh pr merge`): the PM merges in its batch (pm.md). The one merge a
builder makes is a helper's PR into its own branch (Help between tabs in leader.md).

**A fix item** (a PR sent back with `needs-rebase` or `changes-requested`) names the PR and its branch; its item
comment is the go. A builder without that branch's worktree makes it from `origin/<branch>` and writes its state file.
It rebases (below) or makes the change as phases 3 and 4 do, runs phases 5 and 6 on the new head, and swaps the label
(`gh pr edit <PR> --remove-label <label> --add-label ready-to-merge`).

**Rebase.** Whenever the branch conflicts with the base, or needs a fix that landed there, from phase 4 on, rebase
instead of stopping:
1. An implementer rebases the feature branch onto the current base in the main checkout, resolves each conflict keeping
   the intent of both sides, and runs the tests of what the branch changed and of every conflicted file. No push.
2. The main session checks that `git log` still shows each red commit before its code commit. After a conflict,
   AGENTS.md asks a review of the combined change: a fresh fix-reviewer reviews each conflict's resolution (its brief:
   the old and new base and head SHAs, the conflicted files). A tester runs the local gates on the new head when they
   apply (receipts in the body). Then push once with `git push --force-with-lease origin <branch>`; phase 5 applies
   to the new head. A passed check whose area a conflict touched: that group's tester reruns it once.
3. Green and mergeable: phase 6 with the new head.

**Issues.** Every item has its GitHub issue (leader.md). The leader posts its milestones there (enough for a reporter):
the builder that took it, the PR link (an item in a batch: its pass, then the batch's) and the merge; the PM adds the
version once a release carries it. The PR body carries `Closes #<issue>` and the issue's tab marker, so Harness's Tasks
view links them, and the PR the tab's and the builder's labels.

**Done.** Once the PR is labelled `ready-to-merge` (an item in a batch: once the leader's pass is on its issue; or a
stop drops the item): remove every worktree made for the item but the item worktree, and their branches, then post the
final report; the builder is free. When the leader says the PR (or the batch) merged (or, that word missed, when the
builder starts its next item and `gh pr view <PR> --json state,headRefName` says `MERGED` with it as head): remove the
item worktree (`git -C <clone> worktree remove <path>`; `git worktree list` finds those a crash left), delete the
feature branch and the remote branch unless GitHub already deleted it (`git push origin --delete <branch>`, once its
head matches the merged PR's), naming any it could not. A stop that drops the item removes the item worktree at once.

**Parked.** An item whose code waits for another item's merge never holds its builder: once its plan has the go, commit
the spec and plan on the feature branch, push it (no PR), post one signed comment with the branch, its head, and the
merge it waits for (`#<n>`), take your label off the issue, and remove the item's worktrees; you are free. Whoever takes
it again, once that merge lands, starts from that branch at phase 3, rebased onto the base, with the spec and plan as
approved.

**Found, not done.** A problem found outside the item (a bug, a flaky test, a missing check or workflow, a wrong doc) is
never opened as an issue or proposal and never built: note where it is, what is wrong and how it shows, for the final
report. One that blocks the item is handled as a CI failure that is not the branch's (phase 5).

**Final report:** what changed, the tests and the testers' evidence, the review findings and their fixes, the CI result,
the PR link (an item in a batch: the leader's pass instead), Found, not done (with the workflows checks lack), every
decision the PM and the leader gave (so the user can reverse any), and the time each part took: brainstorm and spec,
plan (small: the design), implementation, review, testers, CI, and apart from them the time waiting for answers. On the
PR, it is also the PM's summary of the evidence.

## Batch pull requests

The leader decides which items go in a batch and which alone (Batch pull requests in joining.md); the item comment says
"in the batch" or "alone". An item alone runs phases 4 to 6 as above.

- **An item in the batch** runs phase 4 with no pull request and no local gates group. It pushes its branch to
  `review/<issue number>` (`git push origin HEAD:review/<issue number>`), where no CI runs but a tester's workflow can,
  and every later fix the same way. It has no phase 5 or 6 of its own. Once its tests, testers and reviews pass, it
  posts its evidence on the issue in one signed comment (the red-then-green tests, numbers, platforms, tester groups,
  review findings and fixes, known limits, and one line for the release) and pings the leader.
- **Ready** is all of these, at the item's last commit:
  1. Its tests and tester groups pass.
  2. Each review it needs (the final review, core, security) has nothing left to fix.
  3. The leader has read the change and said on the issue: `pass at <SHA>`.
  4. It merges into the batch branch with no conflict, or its join was reviewed the same way.

  Then Done (above), but the item worktree and `review/<issue number>` stay until the batch merges. A commit after the
  pass needs a new pass.
- **The batch branch.** The builder the leader names keeps it: `review/<batch name>` (the tab's label first, so no other
  tab's batch has the name), made from `main`. Each ready item comes in by a merge commit of its own
  (`git merge --no-ff origin/review/<issue number>`), and nothing is committed there by hand: that is what lets CI reuse
  each item's results ([Reuse in a batch PR](../validation-and-release.md#reuse-in-a-batch-pr)). On a conflict the
  item's builder joins the two in `review/<issue number>-joined`, what was resolved by hand is reviewed there as the
  item was, and that branch comes in instead.
  **After a batch that `main` took as one squashed commit**, items made on that batch's own commits conflict with
  `main` though nothing differs. The keeper records the old batch first: on the new branch, before any item,
  `git merge -s ours <the old batch's last SHA>`, only after `git diff <that SHA> <its squashed commit on main>` shows
  nothing in a folder the old batch changed (what `main` took beside it may differ), and the merge message says so.
  `ours` keeps `main`'s tree, so what `main` took since is safe. The items then come in clean.
- **Closing time.** The leader sets it once most items are ready, usually 1 to 2 hours ahead, and tells every builder.
  An item not ready by then goes to the next batch, however little it lacks. The leader may extend it once, by 30
  minutes at most, and closes earlier once it is clear that the last item will not make it. One exception: when the
  release is for one item (something broken for people now), the batch waits for it.
- **Closed.** The keeper merges `main` in last, and the leader names one SHA in a signed comment on each item's issue,
  `Batch <name> closed at <SHA>`, with the items and the batch branch, and rings `pm` with one of their links. Nothing
  goes in after it. Until the batch merges or its leader calls it off, the PM merges no other pull request into `main`
  that changes a file the batch changes (pm.md); the rest go on, as `make merge-pr` asks a branch to take `main` again
  only for files both changed.
- **Checked once, at that SHA,** all at the same time, by the keeper's testers: the local gates
  (`scripts/local-checks.py --run`), one core review of the whole batch when a core file changed, and the checks PR CI
  does not run that its items name. Nothing heavy runs beside the local gates on that machine.
  - **Form B** is the line hash a core review names its change by: the first 16 characters of the SHA-256 of every added
    and removed line in the files `cli/src/architecture.coreFiles.txt` lists. A commit that leaves those lines as they
    are keeps it. `<main>` is the `main` commit joined last:
    `git diff <main> <head> -- $(git show <head>:cli/src/architecture.coreFiles.txt | grep -vE '^(#|$)' | sed 's#^#cli/src/#') | grep -E '^[+-]' | grep -vE '^(\+\+\+|---) ' | shasum -a 256 | cut -c1-16`
  - A batch that adds or changes a saved CLI screen (under a `__fixtures__` folder in `cli/src/`) also runs the whole
    phone suite, `flutter test` in `mobile/`: its tests read those screens.
- **A red check.** Find the cause first. An item's fault: the batch is made again without that item, which waits for the
  next. The batch's own fault (a join): fix it in that item's `-joined` branch. Either way there is a new SHA, and the
  checks run again on it.
- **One push, one pull request,** opened ready once the checks pass, with everything in its body: a table of the items
  (what a person had, what they have now, the tested SHA, the reviews and the pass), what was joined by hand, the
  receipts, the release lines, the known limits, and `Closes #<n>` for each item it finishes. No push after that but to
  fix a red CI job: the fix lands on the item's `review/<issue number>` and comes in by a merge commit, its receipts in
  the body before that push.
- **CI is the keeper's,** as phase 5 says: it waits for each run of the batch's head with `gh run watch` as a background
  command and acts on its end at once, never leaving a red run for the PM's merge batch to find. Red: read the log
  before anything runs again; only a recorded flaky test is rerun, and the fix goes as above. Green, with phase 6
  holding for the batch pull request: tell the leader, which labels it `ready-to-merge`; the PM merges it in its batch.
- **After the merge** the leader closes what GitHub did not close, each builder removes its item's worktrees, its branch
  and `review/<issue number>`, and the keeper the batch branch.
