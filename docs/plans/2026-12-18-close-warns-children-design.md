# Closing an agent that started harnesses warns first, and the person picks (#5704)

## Why

Closing an agent closes the harnesses it started (its children), silently: on this computer today, and on the person's
other computers with #5693. Ken (2026-12-18): closing a parent agent must warn when it has children. The person then
picks: close them all, close only the parent, or cancel. #5693's PR merges only together with this one, or after it.

## Goals

- When the person closes an agent with live children, from the Desktop, the phone or `harness close`, a warning comes
  first:

  ```
  Close Builder08?
  It started 3 harnesses: 2 here, 1 on Mac Studio.
  [ Close all ]  [ Only Builder08 ]  [ Cancel ]
  ```

- **Close all:** the parent and its children on every computer, as today (#5693's path). It first drops any keep an
  earlier "Only" left.
- **Only Builder08:** the children keep running as the person's own: never closed with it, nor by the idle rule, on any
  computer.
- **No live children:** no warning, as today. Children the person typed into are the person's already: not counted,
  kept either way.
- **Children never close without a warning** (Ken, 2026-12-18). When the counts cannot be read (the ask fails or times
  out), the warning still opens, with no count: `Could not check what it started.` and the same three choices. Only a
  parent's computer too old to know the ask closes as today.
- **The counts are live and bounded:** live harnesses only, read when the warning opens; the other computers asked with
  a timeout, and one that does not answer is named as not asked.
- **Every device the same** (AGENTS.md 14), each in its own style: a dialog on the Desktop, a sheet on the phone, a
  question on a terminal. No terminal: `harness close` takes `--with-children` or `--only`, and refuses by name when
  neither is given. An agent never meets this: it may close only what it started, and what an agent started cannot
  start harnesses (`SPAWN_LIMITS.depth`), so no flag or MCP field is added for it (AGENTS.md 2, no dead code). Nor
  does a program (the leader, 2026-12-18): its close and `harness ensure`'s close what its harness started with it,
  as before.
- A Flutter click-through test for each choice on both apps, and a CLI test of each path.

## Not goals

- Nothing in `cli/src/core`: no new field on `agent_close`, no new request type the core routes. The warning, the counts
  and "Only" live in the messages service and the cleanup, outside the core, as #5693 does.
- No warning for a harness with no live children, and no change to how a close of one without children looks.
- No new setting ("don't ask again"): the product makes the choice each time (AGENTS.md 1).

## On and for the person's other computers (AGENTS.md 14)

The warning counts the children on every computer of the account, names each other computer, and "Only" keeps them on
every computer, so the warning reads and acts the same whichever computer the person closes from and whichever one the
parent runs on. Each screen shows its own warning for its own close; nothing is mirrored. What differs, and why: a
computer that does not answer within the timeout is named ("Mac Studio did not answer"), its children not counted, and
"Close all" still tells it as #5693 does (closed when it comes back); "Only" cannot reach it either, so its children
there are closed by #5693's restart check unless the person keeps them later. The warning says so in one line when that
happens.

## Approaches

1. **Through the messages service and the cleanup, outside the core (chosen).** Two new `agent_messages` actions the
   person's own windows and the CLI send to the computer the parents run on: `children` (the live counts) and
   `keep_children` (keep them at the parents' stop). That computer asks its other computers the same, as
   `starter_stopped` does, and hands "keep" to its cleanup through a file the cleanup reads before every cascade. The
   close itself is unchanged: `agent_close`, `agent_delete` (Stop, Pause) or `agent_purge` (Delete), each of which
   stops the parent and so starts the cascade.
2. **A field on `agent_close`** (`children: 'all' | 'only'`), carried on the core's `stopped` event to the cleanup.
   Simplest to wire, but it grows the core a rule for a feature (AGENTS.md, the daemon core: "No feature goes into the
   core"). Ruled out.
3. **The apps compute the counts from frames** (`parentAgentId`). They see only same-computer, non-`--tab` children
   (the frame names no starter on another computer), and nothing of what the person typed into. Ruled out.

## Design

### The counts: `agent_messages { action: 'children', agentIds }`

On the computer the parent runs on (A), from the person's own windows (the owner, here or over the relay) or the CLI
here. The messages service:
- takes up to 128 parents in one request (a tab closed at once), so one close is one request;
- takes `closing`, the harnesses the same close closes, at most 128 (the leader, 2026-12-18): the tab's or the pane's
  on the Desktop, the parent alone on the phone and the CLI, none from an older client. A child in it is counted
  nowhere, here or on another computer: the person chose to close it already. Its ledger line is left out before any
  other computer is asked, so `children_live` needs no `closing` of its own, and an older computer counts none of
  them either;
- reads its ledger once (`latestLines`): the parents' children, each by its latest line, at most 128;
- here: the live ones (`core.agents.live()`), less those the person typed into (the cleanup's `agent-cleanup.json`,
  read-only);
- on other computers: asks each, at most 16, one at a time, 4 s each, `children_live { from: A/parent, agentIds }` (at
  most 64): a remote-only action that answers which of those its own ledger ties to that starter are live and not the
  person's. A computer that does not answer is listed as not asked.
- answers `{ here: n, away: [{ machineId, name, count }], notAsked: [{ machineId, name }] }`, each computer's name from
  the account's machine list (`GET /api/machines`, read once per request with a 3 s bound; the id's start when it
  cannot be read), not from Agent Messages' directory, which is read only while Agent Messages is on.

Bounded: 128 parents and 128 children, 16 computers, 64 ids each (a computer with more is counted as 64+), 4 s each,
and 12 s in all: past it, the computers not yet asked are listed as not asked. The clients wait 15 s for the answer.

### "Only": `agent_messages { action: 'keep_children', agentIds }`

Sent just before the parents' close. It keeps nothing yet: on A, the messages service writes each parent to
`agent-cleanup-kept.json` (owner-only, atomic, 128 parents at most, each 24 h, by A's own clock), and the cleanup reads
that file before every cascade (the stop's, each retry, and #5693's start check), not by a watch that could come late.
When a kept parent stops, its live children here become `joined`, the person's from then on, so neither that cascade
nor the idle rule closes them. Its stop is still told to the other computers (#5693's `starter_stopped`), and each keeps
by its own entry, so a computer that did not take the keep closes its children as before. If the parent does not stop
(a close refused as working, a Stop after task called off), nothing changes for its children; the entry lapses after
24 h. "Close all" and `--with-children` first send `keep_children { keep: false }`, which drops any keep here and on
each computer told, so a keep left by a close that did not stop the parent never outlives a later "Close all".

For each other computer with children, A sends `keep_children { from: A/parent }` (remote-only, `fromAsker`; at most 16
computers, one at a time, 4 s each), and that computer writes the same entry for its own ledger's children of that
starter, applied when #5693's `starter_stopped` arrives or its start check finds the starter stopped. A computer that
does not answer, or refuses (an older CLI), keeps nothing: the answer names it, and the person is told, as below.

### When the warning opens

The apps and the CLI ask `children` before the close, and it decides at once (the leader, 2026-12-18): from this
computer's live children and the ledger's lines for children on other computers, with no wait on any other computer.
None: no warning, and the close goes as today. Any: the warning opens at once with this computer's count, and the other
computers' counts fill in as they answer (a second answer, `children { agentIds, away: true }`, within the 12 s). A
child elsewhere that has closed since can open a warning that then counts 0 there; the warning then says so. A computer
listed as not asked (or that refused `keep`) is named in one line ("Mac Studio did not answer: its harnesses close when
it is back, unless you keep them there.").

Children never close without a warning (Ken, 2026-12-18). When the parent's computer cannot answer `children`
(`MESSAGES_UNAVAILABLE`, no answer within the clients' 15 s, any error but `UNKNOWN_ACTION` and `GUEST_NOT_ALLOWED`),
the warning still opens, with no count: `Could not check what it started.` and the same three choices. Only a parent's
computer that answers `UNKNOWN_ACTION` (a CLI too old to know the ask, so it has no keep either) closes as today; the
apps log that case by kind, and the PR says so. "Only" whose keep fails on the parent's own computer closes nothing, and
the person is told.

A guest on a computer shared with them never meets the warning (the leader, 2026-12-18: no core change). The core's
guest policy refuses every `agent_messages` of a guest with `GUEST_NOT_ALLOWED` before the messages service hears it
(`core/guestPolicy.ts`), and the Desktop, the phone and `harness close --machine` read exactly that code as nothing to
count: no warning, and the close goes as before. Any other refusal still warns. That is safe: a guest may close, stop
or delete only a harness it started (`agent_close` and `agent_delete` of another are `NOT_YOUR_HARNESS`, `agent_purge`
is `GUEST_NOT_ALLOWED`), and that harness runs as the guest's own user with no Harness token, so it starts no
harnesses: there is nothing to count.

### The Desktop

Every close that stops a harness with children opens the warning first: closing its pane or tab, Stop Harness, Pause,
Delete and Change agent (the leader: the same cause, AGENTS.md 3). The Desktop has no restart under another permission
mode; its Restart relaunches in place and closes no children. For Change agent, "Only" keeps the children as the
person's, and "Close all" closes them, as the stop of the old run does today. The tab and pane close and Change agent
are wired in `desktop/lib/screens/swarm_screen.dart`, which the Harness tabs share with the unmaintained Swarm: it
changes only where those closes are wired (the leader), and the PR says so. The warning's choice stands for Stop's own
confirmation; Delete keeps its prompt after the warning, as it erases the conversation. The dialog is the Desktop's
prompt surface (`DesktopPromptSurface`), three buttons: Cancel (plain, focused when it opens, so Return cancels), Only
\<name\> (plain), Close all (danger, the primary). A tab or a pane with several parents: one warning with the total, and
the choice applies to each. Both `children` asks carry `closing`, every harness the close stops (the tab's or the
pane's, at most 128).
Here the answer is at once (the ledger and this computer's live agents); the other computers' counts come within the
12 s, the dialog showing "Counting…" for them, with every button there from the start. The design doc and its gallery
gain the three-button warning in the same PR.

### The phone

The phone's closes that stop a harness (Stop, Stop after task, Delete, Change agent, the restart under another
permission mode; the phone has no Pause): a sheet (`showPhoneSheet`) with the same lines and the three actions. As on
the Desktop, the choice stands for Stop's confirmation, and Delete's follows the warning. The phone sends
`agent_messages` for the first time: it is added to its envelope's allowed requests, for these two actions.

### The CLI

`harness close <name>` (and `--machine`):
- reads the counts with `children` (here or on that computer), the harness alone as `closing`;
- none: closes as today; `UNKNOWN_ACTION` (that computer's CLI is too old) or `GUEST_NOT_ALLOWED` (a guest's, on a
  computer shared with them): closes as today too;
- the ask fails or times out: as with children, with `Could not check what it started.` in place of the counts;
- the person on a terminal (stdin and stdout TTY): asks `Close all, only <name>, or cancel? [a/o/c]`; `c` or anything
  else closes nothing, exit 0;
- no terminal (a script): `--with-children` or `--only` (`--only` sends `keep_children` first, and closes nothing
  when the keep fails on the parent's computer); neither: refused, exit 5, with the counts (`CHILDREN_LIVE`) or the
  line that they could not be checked (`CHILDREN_UNCHECKED`), and both flags;
- a program, by its token (`--program-token-file`): its harness can start harnesses (depth 0, started by no agent),
  and its close asks nothing, as before: they close with it, and the cleanup logs them by count. No `children` ask, no
  `CHILDREN_LIVE` or `CHILDREN_UNCHECKED`; `--with-children` or `--only` with its token is a usage error, as they are
  the person's choices. `harness ensure`'s closes ask nothing either, and it takes neither flag.

### Logs and measures

`[messages] children: 3 here, 1 away, 0 not asked` and `[agent-cleanup] kept 3 as the person's` by count, no names.
Each choice is logged by kind, no names: the apps log `all`, `only` or `cancel` and why an ask failed, and the messages
service logs each `keep_children` it takes as `only` or `all`. No usage counts in this PR (the leader).

## Tests

- **Specs:** the two actions (bounds, remote-only, `fromAsker`, the joined exclusion, `closing`, a computer that does
  not answer); the kept file and the cleanup's watch; `closeCommand` (no children, TTY each answer, no TTY each flag
  and the refusal, an agent, a program, `--machine`, a failed ask, an older computer).
- **Flutter, both apps:** a click-through for each choice (Close all, Only, Cancel), for no children (no warning) and
  for a failed ask (the warning with no count), against a fake daemon.
- **Two-computer end to end** (cli/e2e, two daemons, fake Claude Code): "Only" keeps a child on B running after its
  starter on A closes; "Close all" closes it.

## Left to the plan

- The files and their order; whether the Desktop's tab close (`_reviewSessionClose`) and Stop Harness share one helper.
- Builds on #5693's branch; rebased onto `main` once #5706 merges.
