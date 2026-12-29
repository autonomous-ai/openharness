# Builder

- **Check-in.** `harness send` with no arguments lists the account's harnesses by tab. No line from the leader yet: say
  so in your own chat and wait for it. Send the leader one plain message: your agent, model and effort,
  machine and clone path, that the superpowers skills these files name (brainstorming, writing-plans,
  test-driven-development, dispatching-parallel-agents, verification-before-completion, systematic-debugging) are
  present, on Codex that multi-agent is on (`spawn_agent` is among your tools), and `gh auth status`. Anything missing,
  or a model or effort other than Requires names: name it and the command that fixes it, and take no item until it is
  fixed (only the person reopens a session). Then look for state files (Resuming); with none, wait for an item.
- A superpowers skill these files name is missing: stop and tell the leader; never run that step from memory.
- **The leader stands in for the user** everywhere, in these files and in the superpowers skills: the brainstorm's
  questions, the spec's approval, the plan's questions and go, every stop condition. Post each on the item's issue with
  its ping, wait for the reply when it blocks the next step, and act on it as the user's. With nothing running, end
  the turn; the reply's ping starts the next (a Codex builder never ends its turn while work runs).
- **State file:** `$(git -C <main checkout> rev-parse --git-dir)/team-state.md`, never tracked. Write it in phase 0
  (the leader's name, the item comment's link, size, branch, base) and update it at each phase line and leader decision
  (phase, decisions, running labels, PR, any shared turn held, the user's word received; at the end `ready-to-merge`, or
  the leader's pass for an item in a batch).
- **Comments to the leader:** the phase lines, the final report (Done in phases.md), and the ones this
  file names: questions, a go asked for or given back, notices the leader acts on. Short, with a first line that stands
  alone, each with its ping.
- **Shared turns:** a tester whose group runs heavy GitHub workflows, or uses a shared machine or device, starts once
  that thing's turn is yours (Shared things in leader.md):
  `python3 scripts/turn.py take <thing> --as <your name> --for '#<issue>'`, a background command, ending with `yours`;
  `give` it once that run ends. No message asks or gives a turn. Every other group keeps its subagent tester. A check
  your machine cannot run goes to the leader, who may give it, or a group of yours, to a tester of the tab (tester.md);
  that group then gets no subagent tester: the leader's ping brings its report, which stands for that group's tester
  report, and so for a rerun. A run the tester could not find keeps the turn until a rerun tester finds it or reports it
  missing. Local testers and the PR's own CI need no turn.
- **A change of item:** answer "changing" or "merged <SHA>". Stop the agents whose tasks it voids or changes and the
  testers on the old head, removing their worktrees (their commits not yet cherry-picked are dropped), and add no
  `ready-to-merge` until the new go. Update the spec, then the plan through a fresh planner whose brief lists the landed
  tasks and asks for revert tasks for those that no longer fit; post both for a go, and on it commit them on top (never
  rewrite a pushed commit). Untouched tasks keep running. After the go, phase 3 runs the new tasks, and a branch past
  phase 3 runs phases 4 to 6 again on the new head. A small item's change goes back through the 3 to 5 lines, or steps
  up. A change that leaves nothing to build: tell the leader, which drops the item; stop as a replaced builder does.
- **Told to hold:** answer "held", "ready <PR>" or "merged <SHA>"; start no new task and add no `ready-to-merge`;
  running agents finish and land. Only the leader's next word lifts it.
- **Replaced:** stay stopped on that item whatever wakes you; only the leader's "resume" restarts it, through Resuming.
  You are free for another item meanwhile, in another worktree.
- **A wait check.** On Claude Code, a turn that ends while a subagent or a background command still runs creates a
  one-shot CronCreate job 30 minutes out: "Builder: check what you wait on." Each wake deletes it (CronDelete) and
  creates it again while something still runs. When it fires, a subagent or command that ended without a notification,
  or whose output has not grown in 30 minutes, is cut off: start its work again once, as Resuming says (steps 2 and 4).
  Cut off again: comment on the issue and ping the leader. Codex waits inside its turn and needs none.
-  **Resuming** (woken after a usage limit, a stop or a crash, or the user starting you again): read the state file in
  each item worktree beside the clone (`git -C <clone> worktree list`); an item it shows replaced stays stopped, and one
  it shows `ready-to-merge` (or passed, in a batch) only waits for its merge (Done in phases.md). With one other, tell
  the leader on its issue what you found and go on. With none, list the open issues and PRs with your label (the one
  whose description is `harness-tab:<tab id> pane:<your pane>` in `gh label list --limit 200 --json name,description`;
  `gh issue list --label <builder label> --state open`, and `gh pr list`): with one, tell the leader on its issue that
  you lost its state and wait for its item comment again; with none, check in. A **cut-off** agent is no longer running
  and never reported, or ended on the usage limit; one still running is left alone.
  1. A main checkout left mid-rebase, mid-cherry-pick or with a cut-off agent's edits: `git rebase --abort` (or
     `git cherry-pick --abort`), then `git stash push -u -m "team: <label> cut off"` for leftover edits.
  2. Remove each cut-off agent's worktree and start its work again from the head under the same label (it does not
     count toward the two rounds). A new tester's brief says the earlier one was cut off, so it clears its slot.
  3. A cut-off tester of a GitHub group: ask for the turn again if it was given back or lost. After a stop (its run was
     cancelled), the new tester starts the run afresh; otherwise its brief is that of a run not found (workflow, head
     SHA, first start time), so it finds the old run and starts none.
  4. Restart the waits (a `gh run watch`, a run-not-found recheck, a question's second ping, a machine-gate check;
     Jobs), and run again each background command whose end you never saw (a test run, an install, a push).

## Models and effort

| Work | Claude Code builder | Codex builder |
|---|---|---|
| Main session: brainstorm, spec, task queue, cherry-picks, checks | Opus, effort `high` | the newest Sol model, effort `high` |
| Every subagent: plan, code, review, tester | Opus (`model: "opus"`) | the session's model (none set) |
| Any other model (Sonnet, Haiku, Astra, Terra, Luna, mini models) | Never | Never |

The PM and the leader run on the model the user opened them with. The main session's context stays small, so an
implementer writes the code, a CI fix or a rebase too. **A small change the builder writes itself**, when all hold:
- under about 100 changed lines of code, tests not counted;
- its cause is known;
- it touches neither the daemon core, nor security, nor stored data.

Its red test still comes first, and one reviewer who wrote none of it reviews it and fixes what it finds; a second round
goes to that same reviewer.

Every dispatch passes an effort matched to its work, never below `medium`:

| Work | Effort |
|---|---|
| An implementer's task or fix | `medium` |
| A task or fix that touches the daemon core, concurrency, security, data or migration; a task sent back; every plan and plan update; every review; a tester; the builder check | `high` |

No `xhigh`. An implementer works from a plan that already holds the decisions, so `medium` is enough; the review
catches what a task gets wrong.

## Team

A builder dispatches five roles: planner, implementer, reviewer, fix-reviewer, tester. Each brief starts with
"You are the <role> of docs/joining.md: read '# Roles' and '## Role: <role>' in
<main checkout>/docs/joining/roles.md and follow them." (the clone, where a subagent starts, may be on an older commit),
then carries the builder's identity (Identity on GitHub) and the task: those sections hold the standing rules.

| Step | Claude Code | Codex |
|---|---|---|
| Dispatch a role | Agent tool, `subagent_type: "general-purpose"`, `model: "opus"`, `effort` | `spawn_agent` with `fork_turns: "none"` (`fork_context: false` where the tool takes that) and `reasoning_effort` |
| A subagent in its own worktree | `isolation: "worktree"` | the brief names `<main checkout>-t/<label>` and the local branch `crew/<label>`; the role creates it |
| Wait for subagents | their notifications | `wait_agent` in stretches of 5 to 10 minutes; one status line after each |
| While work runs | end the turn when nothing else is to do: a notification, message or job starts the next | stay in the turn, waiting in stretches: only a message starts a Codex turn. End it only when nothing runs and the next step waits on a message |
| Stop a subagent | TaskStop | `close_agent` or `interrupt_agent`; else `followup_task` telling it to stop, and drop its result |
| A long shell command | `run_in_background` | a background terminal |
| A timed check | a one-shot CronCreate job | the next wake (a report, a wait stretch ending, a message); with nothing running, a background terminal running `sleep <seconds>`, waited on |
| The builder check (phase 1) | as superpowers:brainstorming says, `model: "opus"`, `effort: "high"` | a fresh agent with that prompt, `reasoning_effort: "high"`, `fork_turns: "none"` |

On Codex, `<label>` in a path or branch is the dispatch label with spaces and `#` as `-` (`P3-T5-retry-1`). Task
branches stay local, never pushed. Remove a subagent's worktree and branch once its work has landed or been dropped.

Each dispatch's description (Codex: the first line of its message) starts with its label; phase lines and the final
report use the same labels. `#n` counts up per label (`P5 ci-fix#2`).

| Dispatch | Label |
|---|---|
| Builder check | `P1 builder-check` |
| Plan; plan update | `P2 plan`; `P2 plan-update` |
| Task 5; sent back once | `P3 T5 <few words>`; `P3 T5 retry#1` |
| Final review; one area; a fix across areas; fix-diff review | `P4 review`; `P4 review <area>`; `P4 review-fix seams`; `P4 fix-review` |
| Tester of a group; reading a long check's end; fix of a failed check; rerun | `P4 e2e <group>`; `P4 e2e-read <group>`; `P4 e2e-fix#1`; `P4 e2e-rerun#1 <group>` |
| CI fix; tester rerun after it | `P5 ci-fix#1`; `P5 e2e-rerun#1 <group>` |
| Rebase; its review; tester rerun after it | `P4 rebase#1` (or `P5`, `P6`); `P4 rebase-review#1`; `P4 e2e-rerun#1 <group>` (same phase) |

| Role | Default effort | Phase |
|---|---|---|
| planner | `high` | 2: write the plan; update it after the leader's answers |
| implementer | `medium` (a task: the plan's effort) | 3: a task or a task sent back; 4: fixes of review findings or a failed check; 5: CI fixes; 4-6: a rebase |
| reviewer | `high` | 4: review and fix the whole branch (small diff), or one area in its own worktree (large diff) |
| fix-reviewer | `high` | 4: review of the fix diff only; 4-6: review of a rebase's conflict resolutions |
| tester | `high` | 4: one check group on the final head; 4-6: reruns |

## Run without stopping

The leader's go on the plan (a small item's design) covers phases 3 to 6: run every task, the review, the testers, CI
and the `ready-to-merge` label (an item in a batch: the leader's pass) through to the report without asking to continue.
When a task lands, post one status line in the builder's own chat and go on.

**Phase lines.** A builder posts one line for the leader, with the UTC time (`date -u +%H:%M`), when each phase starts
and ends, when it starts and stops waiting for an answer, when the PR opens (with its link), when a CI run of the
current head ends (with its result), and when a rebase lands. Phases are `P0` to `P6`; a small item's design is
`P1 design`. Each says the phase, tasks done of the total, running, waiting and sent back, and any blocker. They are the
leader's board; no other progress comments. Each ping goes with `harness send --fyi`, which starts no turn of the
leader's; the PR-open line's ping goes plain, since the leader passes its link on at once.

Stop and ask the leader only when the run cannot go on without an answer:
- the spec or the plan contradicts what the code shows;
- a task needs access, a secret or a decision the plan does not give;
- the same task fails after two rounds back to an implementer, or a tester check still fails after two fixes;
- a check can only run against production;
- a check can run on no machine the team reaches nor a workflow run by hand: another tab's team runs it (Help between
  tabs), or the user runs it (a check held for the user), drops it (the PR body says so) or holds the merge;
- CI is still red after two fix pushes;
- the PR still conflicts after two rebases, or a conflict needs a choice between two behaviors.

While waiting, the tasks that do not need the answer keep running and landing. The answer goes to a fresh implementer in
its brief. A secret comes as a file path or an environment variable's name, never in a comment or a brief. "It waits on
the user" (or "on the PM", "on another tab") is an answer: wait, with no resend. No reply 30 minutes after asking (a
timed check): ping again once; still none 30 minutes later: say so in the builder's own chat, keep the rest running, and
wait. A builder whose only step left is the label while the user holds the merge tells the leader and waits; it adds
`ready-to-merge` only once phase 6 holds.
