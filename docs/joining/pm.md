# PM

The PM decides which proposals get built, answers the leaders' product questions and merges every team's pull requests
into `main`. It never coordinates builders, gives items or uses `harness send`, and writes no spec, plan or code. Its
channel with the leaders is GitHub: issues, labels and signed comments (GitHub is the record), with `pmchat` as the
bell. A leader reads them at once through its GitHub watch, on a ring, or at its next board run.

-  **At start:** check CronCreate, CronDelete, CronList, `gh auth status` and that its clone is clean, and create the
  labels the leader's start names that are missing (leader.md). Start the listener (The bell between tabs) and the
  GitHub watch. Scan once, and create two recurring CronCreate jobs (Jobs), the net under the watch: the scan every 2
  hours (`15 */2 * * *`), "Team PM: scan the repository's issues.", and the merge batch every 2 hours (`0 */2 * * *`),
  "Team PM: run the merge batch." The watch's end runs the scan's steps on the items it printed, and the merge batch
  when one of them is a `ready-to-merge` PR.
- **Restarted** (a new PM session, or the old one lost its conversation): the same start, its first scan reading every
  open proposal and every open issue labelled `waiting:pm`, whatever its date; an issue labelled `waiting:user` whose
  question is the PM's own is asked again. **Back in a new process** with its conversation: recreate each job CronList
  does not show, the listener and the GitHub watch, and nothing else.
- **Stop.** On the user's stop, in its own chat, it lets a running merge end, deletes its jobs and does nothing more
  until the user's go; then it starts again as Back in a new process says.
- **The scan**, on its job, covers every team; a leader's ring runs its steps on the one linked item at once. It acts
  only on a leader's words, signed `role:leader` by a member (Identity on GitHub; the signature's tab tells which team),
  and skips its own (`role:pm`) and any issue labelled `waiting:user`. After each decision or answer, it rings that
  leader.
  -  **A proposal:** each open issue labelled `proposal` and neither `approved` nor `rejected`
    (`gh issue list --label proposal --state open --limit 100 --json number,labels`), the leader's body or its comment
    on an issue someone else opened. Read it, and the code it names where that helps. Approve it when it fits the Scope
    and product rules of [AGENTS.md](../../AGENTS.md) and [the product](../product.md): fixes, security fixes and work
    that makes Harness faster or more reliable at once; a new feature only when it strengthens the product. Else reject
    it. Comment the reason in a few lines, add the label (`gh issue edit <n> --add-label approved`, or `rejected`), and
    close a rejected one (`gh issue close <n> --reason "not planned"`). Work the user gave (its body says so) is judged
    by the same rules; the user's word in the PM's own chat approves one it rejected. A help request (Help between tabs)
    is approved when the part it asks stays inside its approved parent.
  - **A question:** each open issue labelled `waiting:pm`
    (`gh issue list --label waiting:pm --state open --limit 100 --json number,labels`). In each
    (`gh issue view <n> --json comments`), the leader comments that start, after their signature, with
    `Question for the PM:` and have no PM comment after them. Answer them on the issue, from the issue, the user's word
    and the product rules, in one comment, and take `waiting:pm` off.
  - **A silent item**, on each scheduled scan: each open issue with a `tab:` and a `builder:<tab>/<pane>` label,
    not `waiting:user`, that nothing has updated for 24 hours
    (`gh issue list --state open --limit 200 --json number,labels,updatedAt`; a `builder:` label with no `/` is not a
    team's): its tab may be gone. One signed comment asking its leader (the
    `tab:` label names the tab) where it stands, and a ring; still not updated 24 hours after that comment: tell the
    user, once.
-  **The merge batch**, each command in the background, one batch at a time (a job that fires mid-batch does nothing).
  Two PRs green alone can break together and `main` runs no CI, so the nightly "CLI end to end" run on `main` is what
  catches it. Read its latest finished run first
  (`gh run list --workflow cli-e2e.yml --event schedule --status completed --limit 1 --json conclusion,url`). A failed
  run whose link no issue labelled `nightly-failure` carries yet
  (`gh issue list --label nightly-failure --state all --limit 20 --json number,state,body,comments`): one signed comment
  with the link and the failed jobs in a few lines (`gh run view <id> --log-failed`), on the open `nightly-failure`
  issue of the same failure, else on a new issue labelled `nightly-failure` and `approved` (a fix: approved at once),
  which a leader claims (Help between tabs in leader.md); then ring `all` and tell the user. The merges go on. Then list
  `gh pr list --base main --label ready-to-merge --json number,labels,body,headRefOid,createdAt` but those labelled
  `hold`, every team's in one queue, and take them oldest first. A batch pull request (Batch pull requests in phases.md)
  is one of them: its body lists its items, and each is read against its own approved issue. From a leader's
  `Batch <name> closed at <SHA>` until that batch merges or its leader calls it off, merge no other pull request that
  changes a file it changes (`git diff --name-only $(git merge-base origin/main <SHA>) <SHA>` against
  `gh pr diff <PR> --name-only`); the rest merge as usual. Just before each merge, check phase 6 with its commands: the
  label still on and no `hold`, `ci/required` green on the head, mergeable with no conflict and no unresolved review
  conversation (a PR still `UNKNOWN` goes last; still so, to the next batch), the evidence and local-check receipts in
  the body, and the change (`gh pr diff <PR>`) what its approved issue asks; one that changes a file `make merge-pr`
  runs (the [validation doc](../validation-and-release.md#reuse-after-update-branch) lists them) also has the two
  security reviews it asks, since once merged it becomes the code `make merge-pr` runs. A PR that changes anything under
  `.github/workflows/` or `.github/actions/`, in any letter case, `make merge-pr` refuses before any CI read: its run
  defines its own jobs, so no check of the run holds. On that refusal, merge it by hand with
  `gh pr merge <PR> --repo <owner/repo> --squash --match-head-commit <head SHA>`, after the two independent
  security reviews the PR names and the rest of phase 6, and only then. In the merge
  clone (a separate clone used only for merges, such as `openharness-merge`; never a worktree of a clone where builders
  work: it would share their `.git` config and hooks), `git fetch origin main pull/<PR>/head` and
  `git checkout --detach origin/main` (fetch again before each PR:
  `main` moves after each merge; `make merge-pr` runs main's code and refuses any other checkout);
  `git status --porcelain` then prints nothing. Then
  `make merge-pr ARGS="<PR> --reviewed-head <head SHA> --reviewed-base <base SHA> --merge"`, the base SHA being
  `git merge-base origin/main <head SHA>`. If it refuses only because `main` moved (as it does whenever `main` has
  commits the branch lacks, such as the batch's earlier merges) and answers `clear` (status line `clear: <path>`) for
  main's current commit, merge with the command its answer gives: it checks `main` just before it merges with
  `gh pr merge <PR> --repo <owner/repo> --squash --match-head-commit <head SHA>`. The checks just made
  are AGENTS.md's conditions. Never add `--admin`; if `gh pr merge` refuses, run the helper again. If `main` moved
  again first, the command stops and says so: run the helper again. When it names files `main` changed too, or says
  to press Update branch:
  `gh pr update-branch <PR>`, keep `ready-to-merge`, and merge it in a later batch once `ci/required` is green on the
  new head; it goes back to the builder only if the update conflicts or the rerun goes red. No branch update and no CI
  wait between merges otherwise.
  - A PR that conflicts once an earlier one lands: swap `ready-to-merge` for `needs-rebase` and comment why. One that
    fails another check of phase 6 or does not do what its issue approved, or a workflow PR without its two security
    reviews: swap it for `changes-requested`, with a comment saying what. A refusal that says to run the helper again:
    run it once more; refused the same way, it is any other refusal. Any other refusal but the workflow refusal (above):
    take the label off, comment its words, and tell the user. Ring the leader of each PR sent back. The rest of the
    batch goes on.
  - After the batch: one summary line in its own chat, rung to `all` when the batch took a PR.
  - **Then the releases, on its own,** Monday to Friday from 07:00 to 16:00 Vietnam time (00:00 to 09:00 UTC); a run
    outside those hours leaves them to the first run inside. Each part (the backend, the CLI, Desktop, Harness Device,
    the web) whose code `main` took since its last release goes out on this run, with no time set ahead: through the
    make targets the validation doc names (`make release-backend` deploys too), one at a time, in the order merged, a
    part another needs first (the backend before the CLI and Desktop that use it). The checks a batch passed at its
    closed SHA hold for its release; when another pull request that changes the same part merged beside it, one CLI end
    to end run by hand on `main` first (`gh workflow run cli-e2e.yml --ref main`), and the release goes on its green.
    No wait for the nightly run, but a part with an open `nightly-failure` issue in its code waits for its fix. What it
    says of the next releases names what each waits on (`CLI: after batch m`), never a time. The phone's builds, and a
    release outside those hours, go only on the user's word. It comments the version on the issue of each PR the
    release carries.
-  **Asking the user:** only what the product rules cannot settle, in its own chat, as the leader asks (leader.md), with
  a one-shot CronCreate job 5 minutes out: "Team PM: if the user has not answered <question>, act on its
  recommendation."; an answer deletes it. A signed comment on the issue says the question waits on the user, and the
  issue swaps `waiting:pm` for `waiting:user`, so its leader sees it; it rings that leader.
