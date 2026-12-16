# Needs you when an agent stops mid-turn with no end (#5545)

## Intent

An agent whose process dies during a turn, with no Stop and no StopFailure, rings nothing today. The person thinks it
still works. The dial should tell it once, as it tells a failed turn: one Needs you row and one ring, worded as a stop.
A turn with no proven end belongs in Needs you. Not wanted: a row that leaves Needs you after a while with no news, and
reading terminal titles to guess an agent's state.

The item is the first of four "Needs you" gaps the PO found (Ken approved, 2026-12-16). Item comment:
https://github.com/autonomous-ai/openharness/issues/5545#issuecomment-7758318910. Decision on the row:
https://github.com/autonomous-ai/openharness/issues/5545#issuecomment-7758390783.

## Goals

- **G1.** A turn that ends because its engine process died tells each attached dial once: a Needs you row, worded
  "Stopped mid-turn", and one ring within the notify limits. This covers Claude Code and Codex, in a Harness pane and as
  an outside (hooked) agent.
  - Other engines are left as they are (my call): not all of them report their turn ends, and an end that was only
    guessed and left open would ring when the person quits.
- **G2.** The row outlives its agent (leader, decision A). It stays until the person opens it, clears it (✕), or the
  place it ran in closes or is taken again. Opening it brings that place forward: the shell its Harness pane left, or
  the outside agent's terminal. A need stays a need, so it has no time-out.
- **G3.** Each stop is counted by kind only: engine and where (pane or outside). No ids, words or paths.

## Never rings (anti-goals)

Each of these is a test:

- **The person stopped the turn.** Esc, the app's Stop, or a Ctrl-C that interrupts the turn: the turn ends before any
  exit. In a pane that is `turn_ended` aborted; outside, the owner's record reads idle, or the transcript shows the
  interrupt.
- **`/clear` or `/new`, and a normal quit at the prompt** (`/exit`, Ctrl-C twice, Ctrl-D).
- **A quit at the prompt while the dial's `done` is still held back,** by background sub-agents or a Stop hook's wait.
  - In a pane, the turn's end the core already read and holds (`turn.held` in `core/turns/turnHooks.ts`) counts as the
    end: the core's turn record stays open while a lead's background sub-agents run, or up to 2 min for a lost Stop
    (leader, Q1 b).
  - Outside, a heard turn-stop counts as the turn's end.
- **A pane or terminal closed, mid-turn too.**
  - A Harness pane that is gone is `onRemoved`, not `onDormant`.
  - An outside agent whose place (below) is gone with it is a closed place.
- **Sleep.** A sleeping process has not died, and nothing here is timed.
- **An update.**
  - A restart of the core or of the devices service does not kill an engine: its pane lives in the pty host.
  - A pty host drained for an update takes its panes, which is a pane gone.
  - An engine found dead when the core starts is retained before any turn of it is picked back up, so the core holds no
    open turn for it (a test pins this).
- **An engine that said it is ending.** Claude Code's SessionEnd hook, outside, already turns the agent idle
  (`observed.ts` `session-end`). Closing a pane or terminal (SIGHUP) and logging out take the place with them.
- A `kill <pid>` (SIGTERM) mid-turn with the place alive is **not** among these: one rule, the engine died mid-turn
  and its place lives (leader, Q2 a: a kill is the person's own act, and rare).
- **A sub-agent's turn.**

Also out of scope:
- The dial skill text and its evals.
- Terminal titles.
- The Desktop window, which already shows the shell ("This pane is a shell now").
- The phone, and cloud agents.

## Constraints

- **The core.** The only core change is one field on the commander's `agent_deleted`, set by `retainExitedSession`.
  - **The field:** `stoppedIn: <the shell's id>`.
  - **When it is set:** only when the engine exited with its pane alive (there is a successor shell) *and* the core's
    own turn record held that session's turn open *and* that turn's end was not already read and held. The first is
    `turnRunning(sessionId)`, which `core/main.ts` already offers: `turnStartedAt` is set at `turn_started` and cleared
    at `turn_ended`, aborted ends included. The second is one accessor on `turn.held` in `core/turns/turnHooks.ts`, no
    new record (leader, Q1 b).
  - **The core states a fact it owns** (turns are the core's): the core reads only state it already keeps. Every decision about telling (rows, rings, counts) lives
    in the devices service (`cli/src/services/devices.ts`, `cli/src/cable/*`). The core gets no new rule, list or
    record. It needs a core review.
  - **Why the core's turn record, not the devices' `began`** (builder check):
    - `began` is set again by the `processing` cards the core resends at each dial attach and each relink;
    - it is cleared only by a `done`, which the core may hold back for minutes after the turn's end (background
      sub-agents, up to 10 min; a Stop hook's wait, up to 2 min);
    - so a quit at the prompt in that window would ring.
- **Every platform.** The process table already gives `ppid` and `args` on macOS, Linux and Windows
  (`RunningProcess`). No new per-platform read.
- **Bounded.** Stopped rows are kept at most as the failed turns are (`FAILED_KEPT`), oldest first out, and in memory
  only.
- **No real accounts or real engine turns in tests.** Fake engines and fake dials only. No real Codex on the MacbookPro
  while Builder05's climb runs.
- **`HARNESS_TEST_WORKERS=4`** and throwaway homes on the shared Mac.

## How it is seen (decided)

### Harness pane

1. The engine exits while its pane lives. Discovery's `onDormant` calls `retainExitedSession`, which archives the agent
   and gives the surviving shell a new id.
   - When the core's turn record held that session's turn open, the function passes the shell's id to
     `publishStoppedAgent(saved, stoppedIn)`. The commander frame is then `agent_deleted {agentId, stoppedIn}`.
   - Every other case and caller sends the frame as today.
2. On `agent_deleted` with `stoppedIn`, for a Claude Code or Codex agent, the devices service treats it as a stop:
   - a dial that says `needs` gets a stopped row, keyed by the shell's id (`stoppedIn`);
   - one whose firmware is older is told `turn.error` "Stopped mid-turn" for the dead agent's id, once. As today for a
     deleted agent, that leaves no lasting row.

   The rest of today's `agent_deleted` clearing runs after this.

### Outside agent (`ObservedSource`)

1. The 30 s `tick()` already finds an entry whose process is gone (its pid not in the table, or its generation
   changed). Now, before removing it, the tick reports a stop for that agent when all of these hold:
   - it is a Claude Code or Codex session;
   - no `session-end` was heard (`endAt` unset);
   - by the hooks' word, a turn is under way: a `turn-start` was heard and no `turn-stop` or `turn-error` since, and the
     owner's record did not read it idle (state `working` or `needs-you`). A Stop held in its grace, in its report's
     wait or by a yes's hold counts as heard;
   - one more read of the session's own transcript, at the path its hooks gave (`transcriptPath`), shows no end of that
     turn (Claude Code's interrupt line; Codex's aborted or completed turn);
   - the place it ran in still runs (step 2), with the same generation.
   
   About the transcript check:
   - It replaces the owner-record read in the earlier draft. The read `checkWorking` makes only finds running
     processes, so it is useless once the pid is gone (builder check).
   - No path known means no stop.
   - It is Codex's only guard for a Ctrl-C twice, since Codex sends no SessionEnd.
2. **The place** is recorded from the same table, at the first look that sees the engine.
   - It is the engine's first ancestor that is not a launcher of the engine itself: the first whose command line does
     not run the engine.
   - Skipped: npm's node shim, `codex.cmd` under `cmd.exe /c`, and a `bun` or `node` runner of the engine's script.
     An interactive shell is not skipped.
   - **Why not the direct parent:** a killed native Codex's direct parent is its npm launcher, which exits with it.
     Every such kill would read as a closed place (builder check, my call).
   - The tick's process input is widened to carry `ppid` and `args`, which `RunningProcess` already has. Nothing more is
     read.
   - No place recorded means no stop: it fails toward silence.
3. The source keeps that entry's place (app, pane, tty, window pid), unlisted, while its stopped row is open. A tap
   reaches it as a listed agent's tap would.

### The row

- A Needs you row of the quota row's shape (`cable/needs.ts`, #5343), with its own id form: `s` and 8 hex.
- It is row kind `pane`, so it has no button and is answered where it was asked.
- Its text is "Stopped mid-turn". Its `where` and `engine` are the agent's.
- **It rings once,** within the notify limits (`notices.sounds`), with a dial attached; otherwise it is shown quiet.
- It takes the screen whoever is with its agent, as every row but a proceeding card (#5511: presence quiets no need);
  the plan's `takes: !present(key)` predates that rule.
- A round dial's `question.read` of its agent answers its line, as a quota row's or a dialog row's (#5513).
- **It closes,** for good, when any of these happens:
  - the person opens it (a tap on its row, or an older dial's tap on the agent that stopped);
  - the person clears it (✕, `needs.ignore`);
  - its place closes: the shell's `agent_deleted`, or outside, the place's process is gone at a tick;
  - its place is taken again:
    - in a pane, the person runs an engine in that shell, which adopts the shell's id as a live agent and sends no
      `agent_deleted` (`core/agents/discovery.ts` adopt). The row closes at that id's first `processing` card or its
      first listing as an agent;
    - outside, a session-start arrives from a process under the same place;
  - it is the oldest past the rows kept (`kept`);
  - the devices restart.
- Each close is logged in fixed words, as the quota row's are: `[device] stopped · closed · opened|ignored|place|kept`.
- Its making is logged as `[device] stopped · <engine> · pane|outside · rang|quiet`, and is `tally('alert',
  'rule:stopped', …)` in the cable's log.
- A stop that cannot be told is logged in fixed words too: a pane's whose engine nothing gave,
  `[device] stopped · pane · engine unknown`; an outside one whose final read could not tell,
  `[observed] stop · not told · outside|unread|late`.

### Measures

- `dial_stopped_<engine>_<where>` counts each stop the devices told, with `<engine>` one of `claude` or `codex` and
  `<where>` one of `pane` or `outside`.
- `dial_needs_ignored_<kind>` already counts a ✕ by row kind.
- The vocabulary is `cli/src/lib/dialUsageContract.ts` and its byte-identical backend copy
  (`backend/src/types/dialUsage.ts`). Both change in this PR. The backend must be deployed before the CLI release that
  sends the new names.

## Approaches considered

- **A (chosen by the leader): the row outlives its agent** until it is opened, cleared, or its place closes or is taken
  again. This keeps the item's "a Needs you row" without growing the core's list.
- **B: one ring and a tile, no lasting row.** The cheapest, but it drops the row the item asks for.
- **C: keep the dead agent listed until it is opened.** This grows the core's list (the Harness archive) for a device
  concern.
- **The core decides and tells "unconfirmed" itself:** rejected, as it would grow a telling rule in the core. The core
  only says what it owns: this engine exited mid-turn, and its pane is now that shell.
- **The devices' `began` as the open-turn record:** rejected by the builder check (see Constraints).
- **A timer for "no news":** not wanted, and it would ring for a long turn or for sleep.

## Tests (red first)

- **Core (`retainExitedSession` and `publishStoppedAgent`):**
  - a surviving shell and the session's turn open: the commander `agent_deleted` carries `stoppedIn`;
  - the turn closed (ended or aborted), its end read and held (background sub-agents, a lost Stop's wait), no surviving
    shell, or another caller: it does not;
  - an engine found dead when the core starts: it does not.
- **Devices, Harness pane:**
  - `agent_deleted {stoppedIn}` of a Claude Code or Codex agent gives one stopped row, one ring and one count;
  - of another engine, it gives nothing;
  - `agent_deleted` without it (pane closed, Stop, delete) gives nothing;
  - an older dial gets one `turn.error` "Stopped mid-turn";
  - the row closes on a tap, on ✕, on the shell's `agent_deleted`, and on the shell's id's next `processing` card or
    listing as an agent.
- **Observed source (outside):**
  - working, pid gone and place alive gives a stop, kept and focusable while the row is open;
  - a native Codex killed under its npm launcher, with the shell alive, gives a stop;
  - place gone gives nothing;
  - `session-end` first gives nothing;
  - a turn-stop heard (a held Stop, running sub-agents) gives nothing;
  - idle or done gives nothing;
  - the transcript showing the turn over at the final read gives nothing;
  - no transcript path, or no place recorded, gives nothing;
  - the place gone later closes the row;
  - a session-start under that place closes it.
- **End to end with fake engines (Claude Code and Codex shapes), in a Harness pane and as a hooked outside process:**
  - SIGKILL mid-turn rings once;
  - Ctrl-C twice mid-turn, a pane closed mid-turn, and a quit at the prompt ring nothing.
- **The dial check on macOS:** a fake dial reading the cable frames sees one row and one ring, and none for the quits.

## Left to the planner

- **Where the open-turn check reads from** for an outside Codex served by its daemon (`codexServed`). The process
  whose death counts is the one the tick already judges gone, and its place is that process's own.
- **The exact tap route** for a row keyed by a Harness shell id: the window focuses terminal tiles, and the dial's
  `open` for an id not in the agent list has to reach it.
- **The exact transcript marks** of a turn's end for each engine, from the readers the repo already has.
- **How the end-to-end checks map to the existing suites,** and which run on GitHub by hand (`cli-e2e.yml`) against
  locally.
