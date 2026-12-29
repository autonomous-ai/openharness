# A harness started on another computer closes with its agent and opens in its tab (#5693)

## Why

AGENTS.md 14, "One Harness, every computer": what a person sees and can do is the same whichever computer an agent
lives on. Two things about a harness an agent starts are different today when it starts on another of the person's
computers (`harness new --machine <B>`, or MCP `harness_start` with `machine`). #5673 found both, and both are older
than it:

- **Closing.** Closing an agent closes the harnesses it started on its own computer (`services/agentCleanup.ts`,
  `closeOrphans`, with #5673's `startedFrom`). A harness it started on B keeps running, and keeps spending the person's
  tokens, until B's idle rule closes it 30 minutes after its last answer (`IDLE_CLOSE_MS`).
- **The tab.** A harness started on this computer opens in its starter's tab: the windows read its `parentAgentId` and
  open it beside its starter (`started_children.dart`). One started on B opens in no tab: B's core drops a
  `parentAgentId` it does not run (`core/agents/launches.ts`), and #5673's `pickTab` returns no tab for one not started
  here ("one started on another opens beside no one").

A person can tell which computer an agent's harness runs on from how it behaves. Under rule 14 that is a bug.

## Goals

- Closing an agent closes the harnesses it started on any of the person's computers, as it does on its own: at once,
  never one the person typed into, never one the person started, bounded and logged by kind.
- A harness started on another computer opens in the caller's tab when no `--tab` is named, as on this computer, and is
  refused the same way when that tab is full.
- What cannot be the same is said: a computer that is off is closed when it comes back, once.
- Two-computer end-to-end tests, one per gap, each failing first.

## Not goals

- Nothing in `cli/src/core` (the PM's condition): the core already offers what this needs.
- No change to how a harness started on this computer closes or opens.
- No new limit or setting. A harness the person started is never closed (the core refuses, `NOT_AGENT_STARTED`).
- Not a guest's harness on a computer shared by another account: `--machine` to a shared computer keeps today's
  behavior, and the PR names it as a case left out (below).

## On and for the person's other computers (AGENTS.md 14)

This item is that line. After it, a harness an agent starts closes with its agent and opens in its tab whichever of the
person's computers it runs on. The tab is the account's desk, which every window shows; what each window has open and
in front stays its own, so nothing here mirrors one computer on another. What still differs, and why:

- **A computer that is off or out of reach when the agent closes.** Its harnesses close when it comes back (its
  daemon starts again), once the starter's computer answers its ask: made as its cleanup starts and at its next minute
  look, for the harnesses its core restored after, and, when that computer is not reached, again at each of its next 5
  minute looks. A computer that only lost its connection for a while, and did not restart, keeps them: a Claude Code or
  Codex harness until its idle rule closes it, 30 minutes after its last answer; any other engine's until the person
  closes it, as the idle rule reads no time for those (`agentCleanup.ts`, `last === null`). The starter's log says it
  was out of reach.
- **More than 128 stops waiting for one computer at once.** A computer is told one stop at a time; past 128 waiting,
  the oldest is dropped, and its line in the starter's log says so. Its harnesses there are left to the idle rule, as on
  a computer that lost its connection.
- **A computer on an older CLI** answers the new request `UNKNOWN_ACTION`: the same as out of reach, and the log says
  so by kind.
- **A harness whose engine is still installing when its starter closes** is not closed, on this computer or another:
  it starts after the stop, which nothing then hears. The same on every computer, so out of this item; the report
  names it.

## Approaches

1. **Push the close to the other computer, which closes by its own rules (chosen).** The starter's computer (A) tells
   B "this starter stopped" through the messages service's account relay (`agent_messages`), which already checks that
   the sending computer is who the relay says (`fromAsker`, as `harness tell` from another computer does). B closes the
   harnesses its own ledger says that starter started, with its own record of which the person typed into. One
   request per computer per stop, and B decides, as the computer that owns the work.
2. **A closes them itself, with B's core `agent_close`.** Simpler, but A cannot know which of them the person typed
   into on B: that record is B's cleanup's (`agent-cleanup.json`). It would close the person's harness. Ruled out.
3. **B asks A, on each of its minute looks, whether each remote starter still runs.** No new push, and it covers a
   computer that was off. But it is polling, a request across computers every minute while any such harness lives
   (AGENTS.md 4: push, not poll). Used only as B comes back, at two looks (below).

## Design

### The tab (CLI, `agentClient/deskTab.ts`)

`pickTab` with no tab asked, a caller in a pane, and a start on another computer picks the caller's tab: of the tabs
that show the caller, the first with room, as the app does for a start here. All of them full: refused `TAB_FULL`, as
here. None shows the caller, or the desk cannot be read: no tab, as today, and the start goes on. The picked tab then
goes the way a `--tab` one goes (#5673): it is kept on the pending line (`tabId`) while the engine installs, and added
with one `pane.add` (`place`) once the harness has an id. The windows on B never place it too: `newCommand.ts` sends
`parentAgentId` only for a start here, so no window opens it twice (Builder13's first trap). Its answer says where it is
(`It is in "<tab>".`), or why it is not (`placedLine`).

### The close

On **A**, the cleanup (`services/agentCleanup.ts`, its own process in the edge host): when a starter stops
(`closeStartedBy`), after its local harnesses, it reads its ledger once for the starter's children on other computers
(each child's latest line; by #5673's rule a child's latest line names its starter). For each such computer, at most 16
at a time, it sends one `agent_messages` request through its own daemon, as the CLI does (`messagesRpc` with
`machineId`):

```
{ action: 'starter_stopped', from: { machineId: <A>, agentId: <starter> }, at: <A's time of the stop> }
```

10 s each, and never retried by A. The log gets one line per stop: how many computers were told, and of the rest how
many were out of reach or refused, by error code (`[agent-cleanup] told 1 other computer; 1 out of reach`). No names, no
ids.

On **B**, the messages service (`messages/service.ts`):

- `starter_stopped` is a remote-only action, as `started` is: from this computer's own panes it is refused
  `REMOTE_ONLY`. `fromAsker(from.machineId, asker)`: the sender must be the computer the relay says it is, so another
  computer cannot close what A's agents started. `from.machineId` is never B itself.
- It writes the starter to a small file in B's data folder, `agent-cleanup-starters.json` (below), and answers
  `{ heard: true }`. It closes nothing itself: only the cleanup may ask the core to close (`closeStarted`, through
  `core/agentCleanupLink.ts`), and the cleanup holds which harnesses the person typed into.

B's **cleanup** watches that file (`fs.watch` on it, plus a look at its time at each minute look, in case a watch event
is lost). For each starter in it, it closes the live harnesses here whose latest ledger line names that starter and was
written before the stop (the line's `at` and the stop's `at` are both A's clock), started by an agent and not typed into
by the person, with `closeStarted(id, 'now')`, retried as a local starter's are (`CASCADE_TRIES`). Those are the lines
`started` wrote when the harness began (recorded on B by A's `recordMade` and `harness new`'s `created`). The time keeps
a starter the person resumed, and the harnesses it started since, from being closed by an older stop read again (after a
restart of B's cleanup within the 24 hours). Read again, the file closes nothing new: a close that arrives twice closes
once.

**When B comes back.** As B's cleanup starts, it looks at its live harnesses from before this run of the cleanup whose
starter is on another computer, and asks each of those computers, through the same relay, whether those starters still
run:

```
{ action: 'starters_live', agentIds: [<up to 64>] }   →   { stopped: [{ agentId, at: <A's time now> }] }
```

On A, `starters_live` is remote-only and answers only for the ids A's own ledger names as starters of harnesses on the
asking computer (B can ask about nothing else). An id is `stopped` only when A's core keeps its row and it is not live
(a harness closed with its conversation kept, which is what a stop leaves). An id A does not know, or a core still
restoring its agents at start, says nothing: unknown is never closed. A stopped starter is handled as if it had been
told, with the answer's time. A that does not answer: nothing is closed then. One ask per computer, 10 s, each starter
once per start of the cleanup. It looks twice: at its first connection to the core where the core can say which
harnesses live, and again at its next minute look, for the harnesses the core restored after. B's cleanup can reach its
core before the core has loaded its harnesses, and then finds none (#5711, linux-e2e 2026-12-18). A harness started
since this run began is not asked about: B was up to hear its starter's stop. Nor one that comes live after the second
look: the person or an agent resumed it, and it is theirs to read. A computer it did not reach is asked again at the
cleanup's next minute looks (Bounds).

Only at a start, not when B's relay connection comes back without a restart (the leader, 2026-12-18): that event is
the core's alone (`core/main.ts`, the backend socket's status), and a core signal only this would use breaks the core
rule. No component outside the core sees its own relay come back: the gateway tells only the core, the devices' lane is
their own socket and runs only for a dial, and the messages service's relays are for shared tabs. The gap is stated
above and listed under Found.

### Bounds

- A: at most 16 computers asked per stop, 10 s each, one at a time; at most 128 children read from the ledger per stop.
  Across all stops, one request at a time to a computer: the others wait in its queue, at most 128, the oldest dropped
  first and counted in its stop's log line. A computer found out of reach is skipped by every stop for the next minute,
  so a tab of 128 stopping at once does not wait 10 s per stop on a computer that is off: what waits for it is dropped
  and counted out of reach, and no stop is queued for it within that minute. Its harnesses get the restart check.
- B: the file keeps at most 64 starters, each for 24 hours from when B heard it, the first heard dropped first.
  `starters_live` takes at most 64 ids. At start, over both looks, at most 16 computers asked, 64 starters each, one at
  a time, 10 s each. One not reached (out of reach, or no answer within the 10 s) is asked the same ids again at each
  of the cleanup's next 5 minute looks until it answers, then no more; one that refused is not asked again. No new
  timer: the minute look carries it, with one log line for each look that asked anyone, by kind. A close by a stop or
  an answer at whose try B's core could not say which harnesses live, the first too, is tried at the next minute look
  within its `CASCADE_TRIES`, as a local starter's is, and not read or asked again for it; what stayed open once they
  are spent so is counted in one line.

### Data (feature design rules)

- **Stored:** `agent-cleanup-starters.json` in B's data folder: up to 64 entries of `{ machineId, agentId, at,
  heardAt }`, the account's own computers and agents, each kept 24 hours from `heardAt`, B's clock as it heard it: `at`
  is A's, compared only with A's lines, so a clock that is off on either computer neither drops a stop as it comes nor
  keeps it longer. Written atomically, owner-only (`secureState`'s `cache` class), as `agent-cleanup.json` is. No
  names, no words of anyone's.
- **Synced:** nothing new. The two actions travel the account relay `harness tell` already uses, end to end encrypted.
- **Exposed:** a computer of the account can tell another that one of its own agents stopped, and ask whether its own
  agents still run. Neither closes anything the receiving computer's own record does not tie to that agent, nor the
  person's.

## Tests

Each fails before its change, at the layer where it lives.

- **Specs:** `deskTab.spec.ts` (a start on another computer picks the caller's tab; full; no tab showing the caller;
  desk unreadable); `agentCleanup.spec.ts` (A tells each computer once per stop and logs by kind; B closes only its
  ledger's children of that starter, never one the person typed into, twice heard closes once; the start-time ask);
  `service.spec.ts` (the two actions: remote only, `fromAsker`, bounds, the file written).
- **Two-computer end to end** (`cli/e2e/`, two real daemons on one account over the fake relay, `harness/fleet.ts`, the
  fake engines, Claude Code only on the MacbookPro): the fake backend learns the desk (`GET /api/desk`,
  `POST /api/desk/ops` `pane.add`), as the real one keeps it.
  1. An agent in a pane on A in tab `app` runs `harness new claude --machine B`: the harness runs on B and is in `app`.
  2. That agent is closed on A: its harness on B closes, and another harness it started on B that the person typed
     into stays.
  3. B's daemon is stopped, the agent is closed on A, B starts again: its harness is closed once B is back, with one
     `starters_live` ask in B's log.

## Left to the plan

- The files and their order. This builds on #5673 (`deskTab.ts`, `startedFrom`, the pending line's `tabId`), so it
  starts from `main` once #5673 merges, or is rebased onto it then.
- Whether the messages service already answers remote actions with Agent Messages off (`started` must, for
  `harness new` to record): the plan checks, and both actions follow it.

## Found, not done

- A computer whose relay connection came back without a restart misses a stop sent meanwhile: its Claude Code and Codex
  harnesses close by the 30-minute idle rule, and the others stay until the person closes them. Closing that needs a
  reconnect event outside the core, which nothing offers today.
- A harness whose engine is still installing when its starter closes is not closed, on any computer.
- A harness on B that the person resumed only to read it, after its starter stopped, can be closed again when B's
  cleanup starts again (the start-time ask, or the starters file read again within 24 hours). On the starter's own
  computer it is not. Accepted by the leader, 2026-12-18.
- A starter deleted while B was off: what it started on B is never closed there, as A no longer knows its id and
  `starters_live` says nothing of an id it does not know. Those harnesses are left to the idle rule.
