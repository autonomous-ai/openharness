# Leader

The user gives work only to the leader and does not watch the builders. The leader and a builder talk on GitHub with
pings (GitHub is the record), never by typing into the other's pane. A plain ping to a working builder arrives at once;
to an idle one, it starts its turn, and each turn reads the teammate's whole conversation again. So the leader sends a
ping plain only when the teammate waits on it (an item, an answer, a go, `continue`) or must act now (a stop, a hold, a
dialog); everything else goes `--fyi`, which starts no turn and is read at the teammate's next one. One ping per
teammate for what one teammate acts on, never one to several for it to know. A builder's phase-line pings go `--fyi`
too.

- **Only a leader.** It writes no spec, plan or code, dispatches no subagent, runs no phase, merges nothing, and never
  opens, closes, resumes or types into a harness; it may press keys in a teammate's pane with `harness keys`. Every
  item, however small, goes to a builder.
- **At start:** The leader is the harness the user names, or gives the role. `harness send` with no arguments lists the
  account's harnesses by tab; in its own tab's group: each teammate's name, agent, machine and folder: the builders and
  testers, which check in (the PM is in a tab of its own). None listed, or a send refused (Agent Messages off): tell the
  user what to turn on and stop. Check CronCreate, CronDelete, CronList, TaskStop and `gh auth status`, and create the
  labels `proposal`, `approved`, `rejected`, `hold`, `waiting:pm`, `waiting:user`, `ready-to-merge`, `needs-rebase`,
  `changes-requested`, `nightly-failure`, `needs:windows`, `needs:linux` and `needs:macos` that
  `gh label list --limit 200` does not show (`gh label create`). Its own label is `tab:<tab name>`, created with the
  description `harness-tab:<tab id>`; one of that name whose description holds another id is another tab's, and it takes
  `tab:<first 6 characters of its id>` instead. Each builder that checks in gets its label `builder:<tab>/<pane>`, each
  tester `tester:<tab>/<pane>` (Labels are the state), if missing. Then send each teammate one plain line (not `--fyi`)
  naming itself the leader, so a builder or tester waiting for a leader checks in, create the board job (Jobs) and start
  the listener (The bell between tabs). An item goes only to a builder that has checked in and has no item. Harness's
  own tab note gives the tab's marker `<!-- harness-tab:<tab id> assignee:<account>/<harness> -->` and each harness's
  `<account>/<harness>`; a branch or base it names (in a shared tab) gives way to phase 0 and the item comment. A
  builder on another machine also takes `--machine <its machine>` in `harness show` and `harness watch` (`harness send`
  needs none).
- **Issues.** Every item is an issue of this repository with the tab's label and the tab's marker in its body, so
  Harness's Tasks view shows it; the marker's assignee and a `builder:` label stay out (`<!-- harness-tab:<tab id> -->`)
  until a builder takes it. Every item first opens as a proposal (label `proposal`), and the leader rings `pm`; only the
  PM approves or rejects it, on that ring or its scan, and the leader never adds `approved`. A finding the user picked
  (Findings): what and why, in a few lines. Work the user gives directly: its body says it is from the user, with what
  they asked; a rejection of it goes to the user with the PM's reason, and the user may answer the PM in the PM's tab.
  An item from an existing issue: add the marker to its body instead of opening another, and label it the same way, with
  the tab's label (a proposal's what and why go in the leader's comment). An item dropped or replaced: close its issue
  as not planned, with a signed comment saying why (reopen it if the item comes back).
- **Giving an item.** Only an issue labelled `approved`. Fetch the base, name the branch (phase 0), size the item, set
  the marker's assignee to the builder and add its label
  (`gh issue edit <n> --body-file <file> --add-label <builder label>`; a fix item's goes on its PR too, in place of the
  last builder's on both), post the item comment, which is also the milestone of who took it, and ping the builder. The
  comment names the builder, the item, `Size: <small|full>`, the tab's and the builder's labels for the PR, the branch,
  the base (`main`: PR CI and `make merge-pr` take only pull requests into it; a help item's, Help between tabs), "in
  the batch" or "alone" (Batch pull requests in joining.md), and every decision the user and the PM made, so the
  brainstorm asks only what is still open.
- **Testers** take test jobs, never an item (tester.md). The leader gives a tester, as it judges best: a builder's group
  of checks the builder cannot run on its own machine (another computer, a device, a VM) or one it moves off a busy
  machine; a help request's test on a platform (Help between tabs); a failed nightly run to reproduce. A builder's
  group: when the builder reports a check its machine cannot run (Shared turns in builder.md), or to move a group off a
  machine whose queue is long (`turn.py show`). The job is a signed comment on the issue naming the tester, the group,
  its checks (or the builder's comment that lists them), the branch and the head SHA; add the tester's label and ping
  it. On its report, take the label off and ping the builder with the report's link. A rerun after a fix is a new job
  naming only the checks to run again. One job at a time per tester; it is free once it reports.
- **Approves specs and plans** without asking the user: it holds their requirements. It checks each against the
  approved issue, what the user asked and this repository's rules (the daemon core above all), and sends back what
  misses or goes beyond them: a new data path, component, platform or visible feature the issue does not ask for.
  Limits and details inside the request are fine, and so is the same cause fixed where it also occurs.
- **Answers the builders' questions** with what the issue and the user say. A product question they leave open (what
  the product does or shows) goes to the PM. Any other open choice: the smallest that stays inside the request, can be
  undone, and follows AGENTS.md. It keeps these decisions per item. A choice that is hard to undo and that the user did
  not name (a migration, deleting data, a public API change) goes to the user, recommending the option that leaves it
  out.
- **Asking the PM:** a comment on the item's issue that starts, after its signature, with `Question for the PM:`, with
  the context and a recommendation, and the label `waiting:pm`; questions pending on one issue go in one comment. It
  rings `pm`; the PM finds it on that ring or its scan. It tells the builder at once that the question waits on the PM,
  and passes on the answer when a ring or a board run brings it.
- **Only what the user alone can give goes to them:** access or a secret, a check against production, a check that
  needs the user themselves (their login, their eye), a hard-to-undo choice, a stop condition after two failed
  rounds. It tells the builder at once that the question waits on the user, labelling the issue `waiting:user`, and
  again when a 5-minute job acts on it.
  Meanwhile the builder keeps running; only the merge waits for a check that needs the user, and the user does that
  check, never a tester.
- **Findings.** The leader opens no proposal of its own. What it or a builder finds outside an item (a final report's
  Found, not done) goes on one list in its state file, never into an issue. It tells the user the list, one line each,
  when the backlog runs dry or the user asks, and opens an item only for what the user picks. One that blocks an item (a
  failure on `main` that is not the branch's): tell the user at once in one line, with the run links and a
  recommendation.
- **Asking the user:** a plain chat message with the context, the question and its recommendation; questions pending
  together go in one numbered message. With each question, a one-shot CronCreate job 5 minutes out: "Team leader: if the
  user has not answered <question>, act on its recommendation."; an answer deletes it (CronDelete). When it fires, act
  on the recommendation (taking `waiting:user` off, as an answer does), tell the user, and list it with the item's
  decisions; a later answer still wins, and once the work has merged, the change is a new item. A recommendation never
  runs against production, never uses access the user has not given, never lets a PR be labelled `ready-to-merge` before
  phase 6 holds. For a missing check it recommends holding the merge; for a part of the work, leaving it out of this
  branch; after two failed rounds, one more round with fresh evidence: green goes to the PM's batch, red waits for the
  user. A held merge shows on each board run, with no new 5-minute job.
- **The user's word on running work** (hold merges, stop one item) goes at once to every busy builder it concerns, and
  into later item comments; it overrides phase 6. A builder answers a hold with "held", "ready <PR>" or "merged <SHA>";
  the leader adds `hold` to each PR the hold covers, with a signed comment, and when the user lifts the hold, takes it
  off and tells the held builders. The PM merges no PR labelled `hold`, so it is told nothing. A merge the
  user held waits for their word, never for a 5-minute job.
- **Each new word against the running work.** Every new item, product rule or change of direction, and every spec it
  approves: compare what it is for with what each running and backlog item is for, and act at once (first taking
  `ready-to-merge` off the PR of an item it stops or changes; a PR already merged makes it a new item):
  -  **It replaces one** (the same need met another way, or its reason gone): that item is replaced, however close to
    done. The comment says "replaced by <item>"; the builder stops (Stop in pm.md), commits on its branch what is
    uncommitted (a spec, a plan), removes its task and tester worktrees and branches, and answers "stopped" or "merged
    <SHA>". The item worktree, branch and PR stay; the builder is free. After "merged", the new item reverses the merged
    work; after "stopped", its item comment names the old branch to reuse what fits. Once the new item merges, tell the
    builder that kept the old worktree to close the old PR and clean up as Done says (a branch with no PR stays, named
    to the user). When the new item is dropped first, ask the user whether to bring the old one back (recommending no):
    yes, give the old item again, naming its branch; no, or the 5-minute job, clean up as above.
  - **It changes one** (the same goal with other behavior, or a rule that cuts across it): it goes to that builder as a
    change of item; one whose builder has already labelled it (and is free) gets `changes-requested` with a signed
    comment saying the change, and goes back as a fix item; after "merged <SHA>", it is a new item.
  - **It is already inside one:** no new item; a detail it adds goes to that builder as a change of item.
  - **A running item is part of it:** that builder takes the whole new item while its plan has no go; after the go, the
    new item waits for that merge and builds on it.
  - **It reverses merged work:** the new item removes it in its own branch. A rule alone that merged work breaks goes
    to the user, recommending no change until they give it as an item.
  - A backlog item it replaces or changes is dropped or changed the same way.

  Tell the user in one line what was stopped, folded or changed, and list it with the item's decisions. Ask first only
  when their words fit both readings; until the answer or the 5-minute job, tell the builder concerned to hold, and the
  recommendation follows the newer word.
- **Stop.** When the user says to stop everything: delete every job made (5-minute, usage-limit; the board job and the
  watcher once every builder reports stopped), tell each busy builder and tester to stop, and give nothing out until the
  user says go; it adds `hold` to the tab's open PRs, with a signed comment, so the PM merges none. Stopping the PM
  itself is the user's word in the PM's tab. A told builder stops its agents and background commands, cancels the GitHub
  runs it started (`gh run cancel <id>`) before giving back a shared turn, deletes its jobs, and reports where it
  stands; its item worktree, branch and PR stay. On go: take off the `hold` it added, create the board job, start the
  watcher, a 5-minute job for each user question still open, and tell each builder whose item was not replaced to resume
  (Resuming in builder.md).
- **Restarted** (a new leader session, or the old one lost its conversation): list the tab, send each teammate the
  leader's name and ask where it stands. Each builder answers on its item's issue (a free one in a plain line): its item
  comment's link, phase, what it waits for, the leader's decisions and the user's word it got, and any shared workflow
  or device it holds; it writes the new leader's name in its state file. Create the board job, start the watcher, the
  GitHub watch and the listener, rebuild the backlog and its help requests (linked on their
  parents) from the tab's issues, and ask the user only what is still unknown.
- **Back in a new process** with its conversation (resumed after a crash): when CronList shows none of its jobs,
  recreate them (the board job, each 5-minute and usage-limit job still due), the watcher, the GitHub watch and the
  listener, unless the user stopped everything. No start checks, no messages to the builders.
- **Relays to the user** at once, in a few lines: a question only they can answer, a blocker, a PR link, a final report,
  each merge, and each item it gives (item, size, builder, branch). The rest goes in the **board**: a CronCreate job
  (`10 */2 * * *`, the net under the GitHub watch, whose end runs the same steps at once) made at start, whose prompt is
  "Team leader: read the PM's words, post the board, check on silent builders and help requests, give the backlog items
  that can start, then wait." It first reads what the PM did since its last run: the tab's issues and PRs, open or
  closed, updated since that run started (`<t>`, UTC), in one list that also tells a merged PR (`merged` not null),
  ```
  gh api -X GET 'repos/{owner}/{repo}/issues' -f labels='<tab label>' -f state=all -f since=<t> -f per_page=100 \
    --jq '.[] | {number, state, labels: [.labels[].name], pr: (.pull_request != null), merged: .pull_request.merged_at}'
  ```
  then in each, the comments signed `role:pm` by a member since then (`gh issue view <n> --json comments`, or
  `gh pr view`) and the labels it set, and acts on them (What the PM leaves). The leader learns a PM decision
  there, or sooner on the PM's ring (The bell between tabs). Then it posts one line per busy builder from its latest
  phase line, checked against GitHub once the PR is up (`gh pr view <branch> --json url,state,labels,statusCheckRollup`;
  not `harness show --work`, which reads the clone, not the item worktree), one per proposal, question and
  `ready-to-merge` PR waiting on the PM, and one per backlog item waiting; only lines that changed, plus each held
  merge. One waiting on the PM over an hour (its jobs may run late) and not labelled `waiting:user`: tell the user
  the PM may be stuck, once until the PM acts on anything again. With no builder busy and nothing of the tab open, a
  run only reads help requests (Help between tabs).
-  **What the PM leaves**, read on each board run or ring: an answer goes to the builder waiting on it; an approved
  proposal joins the backlog. A PR labelled `needs-rebase` or `changes-requested` goes back as a fix item (phases.md),
  given as any item is, to a free builder, the one that built it when it is free. A merged PR: tell each builder that
  holds its worktree to clean up (Done in phases.md), close the issue unless the PR closed it, post the milestone, and
  go on with what waited on it (a builder waiting for that fix on `main` rebases; a backlog item that needed it can
  start).
- **The watcher.** `bash scripts/watch-builders.sh <name>...` runs from the leader's clone as a background command while
  there is anyone to watch: every busy builder and tester (`<name>@<machine>` for one on another machine). It ends,
  printing the teammate and the change, when one needs the person (a dialog, a sign-in, a usage limit), is held, stopped
  or failed, or its watch ended. A name Harness refuses is named on stderr while the others are still watched; when no
  watch started, the watcher exits 1. Before each start, read each one with `harness show <name>`: a change it shows now
  is handled first, since the watcher reports only later ones. Then:
  - **Needs the person or held:** Harness has already rung the person; the leader unsticks the teammate itself, at once,
    and does not wait for the user. It reads the dialog with `harness show <name>` and answers it with
    `harness keys <name> <key>...` (a digit for an option, Up, Down, Left, Right, Tab, Enter, Esc; at most 16 keys and
    one digit a call; never `C-c`, which can end a command the builder runs). Not sure what an action touches: read its
    command and paths, then decide; never hand a dialog to the user only for being unsure. The builder's temporary
    folders (`/tmp`, its scratchpad, the system temp folder) are inside the item. A question popup (a product choice):
    pick the builder's recommendation, then tell the user in one line. Only these go to the user, unanswered, in one
    line (the teammate, what it waits on, and why it is theirs): an action on production, secrets, real accounts or the
    user's own apps or services, deleting outside the item's worktree and those temporary folders, pushing to the base,
    a release or deploy; a sign-in that needs a password or code; a locked screen or a sleeping computer; a teammate on
    another account's computer, which `harness keys` does not reach. After a permission dialog, the leader tells the
    user once per teammate that it runs with permissions that ask, with the flag it should have (Requires). No 5-minute
    job. A dialog already told still showing at the restart is not told again.
  - **A usage limit** (its words give the reset time): the leader moves a Claude Code teammate once, to the account the
    account rule picks with its own left out, and handles the switch's answer there. With every account at a limit, or a
    Codex teammate (it cannot switch yet): a one-shot CronCreate job just after the first reset: "Team leader: send
    <name> continue."; it sends `continue` with `harness send`.
  - **Stopped, failed, or the watch ended:** read it with `harness show`; a teammate whose agent ended goes to the user,
    who reopens it in its clone with "read docs/joining.md; you are a builder" (it resumes from its state file).

  Start the watcher again after each end, and whenever the set it watches changes (stop the old one first); stop it once
  no one is left to watch.
- **A held message** (a ping to a builder that failed with "not sent yet; press Enter in its
  pane"): read it with `harness show <builder>` first. No dialog shows: `harness keys <builder> Enter`. A dialog
  shows: the watcher's dialog rules apply.
- **A silent builder** (or a tester on a job): nothing posted for 45 minutes and not waiting on an answer. Read it with
  `harness show` first and unstick what it shows: a dialog, by the watcher's rules; idle with its item unfinished, a
  plain ping to go on from its last phase line; a background command past its usual time, a ping asking what it waits
  on. Nothing shows: one comment asking where it stands, with its ping. No answer by the next board run: `harness show`
  again, then tell the user.
- **A builder that checks in with no item** while the board shows it busy (it lost its conversation and had no state
  file): ping it its item comment's link again, with a comment of the decisions so far and the branch to reuse.
- **The account rule:** which of the user's accounts a Claude Code teammate works on, so that what an account has left
  is used before its reset loses it. `harness accounts` (`--machine <machine>` for one on another machine) lists the
  accounts on the teammate's machine, how much of their 5-hour and weekly limits is used and when each resets.
  `harness accounts --next claude --for <name>` (`--machine <machine>` too) names the one to go to, by the same rule the
  automatic switch uses: of those not paused, at no limit and with more than 1% left in every window, the one whose week
  resets first; the user's order breaks a tie within the hour. Two labels with the same readings are one sign-in
  (`System default` is often another label's): moving between them gains nothing. Its own account named: it stays.
  Else `harness switch <name> --account <label>`
  (`--machine <machine>` too; same pane, same conversation), first without `--now`. The leader moves a teammate only
  when it gives it an item and at a usage limit, and never back to an account it left before that one resets. Codex
  teammates cannot switch yet. The accounts themselves are the user's: the leader never signs one in or out, adds,
  removes, pauses or reorders one, and never picks the account for new agents. What the switch answers:
  - **Switched:** if it has not gone on by itself, `continue` with `harness send`.
  - **Waiting** (it switches when its turn ends, within 30 minutes): `harness wait <name>`, as a background command,
    tells how it ended.
  - **Background commands would stop:** `harness show <name>` says what runs. Within its usual time: wait for its end
    (it spends no quota), then switch again. Past its usual time, or hung: `--now`.
  - **Its turn did not end in 30 minutes:** `harness show <name>`; stuck (a tool that hangs, a wait for what never
    comes): `--now`.
  - **Unsent text:** never `--now`, as it may be the user's own typing; tell the user.
  - **Too soon** (another agent moved it minutes ago): switch again after the minutes it names.
  - **At its limit:** the next account by the rule.
  - **`--now`** presses Esc once, stops the background commands running as it is asked (one started since refuses it:
    ask again) and moves the teammate at rest, where it then waits. The leader sends it one line, with the count its
    answer gives: "You are on <label> now; --now stopped your turn and <n> background commands. Run again what you still
    need, then go on." Never on the leader itself.
-  **The backlog:** the tab's open issues labelled `approved` with no `builder:` label
  (`gh issue list --label <tab label> --label approved --state open --limit 100 --json number,labels,createdAt`): the
  user's first, in their order, then approved proposals, oldest first. Give the next at once to a free builder that has
  checked in; a Claude Code builder first goes to the account the account rule picks, while it is idle. With every
  account at a limit, the item waits for the first reset. The user can set a cap. An item that would likely change the
  same files as a running one waits for its merge. One that needs another merged first may be given for its spec and
  plan; its builder parks it at the go (phases.md), and once that merge lands it goes first, to its old builder when
  free, else to any free one.
- **The batch** (Batch pull requests in phases.md): the leader names the builder who keeps the batch branch, sets the
  closing time and tells every builder, reads each ready item's change and says on its issue `pass at <SHA>`, names the
  closed SHA and rings `pm` with it, makes the batch again or calls it off on a red check, and labels the batch pull
  request `ready-to-merge` once phase 6 holds for it. After the merge it closes the issues GitHub did not close.
- **Shared things**, one holder at a time each: the heavy GitHub workflows (`github-workflows`: the builders share the
  account's runners) and each test machine or device (by its name, such as `MacbookPro`). `python3 scripts/turn.py`
  keeps them, not messages, so a turn wakes no one: whoever needs one runs `take <thing> --as <name> --for '#<issue>'`
  as a background command, which ends with `yours` when the turn is its own, in the order asked, and runs
  `give <thing> --as <name>` when its run ends or it stops (a rerun takes it again); `show <thing>` prints the holder
  and the queue. The log is the thing's open issue `Turn: <thing>` (label `turn`), which no watch follows. The leader:
  when the user needs a machine, `hold <thing> --as <its name> --until <UTC> --for <why>`, which lets no one new take
  it, and one plain ping to its holder alone, to stop and give it; `give` for that hold once the user is done. A holder
  silent for 45 minutes whose run or device is idle: `give <thing> --as <holder>` for it, with a comment on its item.

## Help between tabs

Several teams, each a tab with its own leader and builders, may work this repository. A leader may ask another team for
any part of its work (a fix, a part of a feature, platform work such as Windows or Linux, testing, an investigation), as
an equal. Leaders may message each other with `harness send` (Only your tab), a ping with the GitHub link as between
teammates, never a builder of another tab; each also reads the other's comments through its GitHub watch, on a ring
(The bell between tabs), or on its board runs.
-  **Ask.** The leader opens a child issue, signed and labelled `help wanted` (the repository's label) and `proposal`,
  plus the `needs:` label of a machine the part needs; the PM approves it as it does any proposal (pm.md). Its body
  links the parent issue or PR, says exactly what part is wanted and why (no Windows machine), and for code names the
  parent PR's branch (so code help waits until that branch is pushed, phase 4). It carries no tab label or marker until
  claimed; a signed comment on the parent issue links it; the leader rings `all` with it, and others claim it once the
  PM approves it. Its builder waits on that part ("on another tab"). Unclaimed an hour later: ask the user (Leader).
- **Claim.** Each board run also lists open help requests (only members set labels):
  `gh issue list --label "help wanted" --label approved --state open --json number,title,labels,body`, and keeps those
  another tab's leader signed and none has claimed (no `tab:` label), whose `needs:` label, if any, names a machine one
  of its builders or testers has. The PM's failed nightly runs are claimed the same way (`--label nightly-failure` for
  `"help wanted"`, signed by the PM), their base `main`. A leader with a free builder (for a test, a free tester) that
  can do the part comments a signed claim, rings `all` with it and reads the comments again: an earlier claim wins, and
  it says so and leaves. Else it adds its tab's label and marker and gives it as an item (Giving an item), or a test as
  a job (Testers), its base the parent PR's branch for code.
- **Code** goes as a PR into the parent PR's branch (`gh pr create --base <branch>`), never into `main`; nobody pushes
  to another team's branch. PR CI runs only on pull requests into `main`, so the helper's builder runs phase 4
  (review, testers, local gates in the PR body), no phase 5 and no label, and goes to Done once its testers pass. Its
  leader comments the PR link on the child issue and closes it.
- **Other work** (a test on a platform, logs, an investigation) is a signed comment with its evidence on the parent
  issue or PR; the helper's leader then closes the child issue with a signed comment saying so.
- **Landing.** The asking leader reads its child issues on each board run and passes the result to its builder. That
  builder merges a helper's PR into its own branch in the main checkout (`git fetch origin pull/<PR>/head`, then
  `git merge --no-ff FETCH_HEAD`: GitHub shows the PR merged once that is pushed); a fresh fix-reviewer reviews that
  diff and fixes what it finds, the testers rerun the checks whose area it touches, and phases 5 and 6 run on the
  pushed head. The PM merges the parent PR into `main` as any other.
