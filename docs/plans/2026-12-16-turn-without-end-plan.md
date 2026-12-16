# Needs you when an agent stops mid-turn with no end: implementation plan (#5545)

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3 says: one implementer per task, test
> first (a red commit, then the code commit), in the task order and dependencies below. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** A Claude Code or Codex turn whose engine process dies with no end tells each attached dial once: a Needs you
row "Stopped mid-turn" and one ring, in a Harness pane and outside one, and counts it by engine and place.

**Architecture:** The core says one fact it owns: the commander's `agent_deleted` of an engine that left its pane
mid-turn names the shell that keeps the pane (`stoppedIn`). Everything else is the devices service's: a pane stop is
read from that frame; an outside stop is judged by the observed source's 30 s tick (process gone, place alive, the
hooks' turn open, one last read of the transcript). Both make one row in `cable/needs.ts`, which outlives its agent
until it is opened, cleared, or its place closes or is taken again.

**Tech Stack:** TypeScript (cli daemon, devices service), vitest, the e2e harness (real daemon, fake engines, fake
dials).

**Spec:** `docs/plans/2026-12-16-turn-without-end-design.md`, with the leader's answers to the draft's two questions
(Q1 b: the turn's end read and held counts as its end; Q2 a: a SIGTERM with the place alive is a stop).

## Global Constraints

- **The core:** one field, `stoppedIn: <the shell's agent id>`, on the commander's `agent_deleted`. Set only from
  `lib/retainExitedSession.ts` (through `publishStoppedAgent`), only for discovery's `onDormant` call, only when the
  pane lived (a successor shell) **and** `turnStartedAt` (core/main.ts) held the session's turn open **and** that
  turn's end was not already read and held (`TurnHooks.held`, core/turns/turnHooks.ts: the accessor on `turn.held` it
  already has, R7). No other core rule, list or record. It needs a core review and `npm run test:core` receipts.
- The field rides the commander frame to the relay inside `agent_deleted`'s sealed payload
  (`lib/e2ee/core.ts` `ENCRYPTED_UP_TYPES`): an id, no content.
- **Claude Code and Codex only.** Every other engine: nothing.
- **Copy:** the row's text is exactly `Stopped mid-turn` (also the older dials' `turn.error` message).
- **Row id:** `s` and 8 hex (`/^s[0-9a-f]{8}$/`), kind `pane`, act `''` (no button).
- **Logs, fixed words only:** `[device] stopped · <claude|codex> · <pane|outside> · <rang|quiet>` at making, and
  `[device] stopped · closed · <opened|ignored|place>` at each close. Never an id, a path, a session, a process's
  arguments.
- **Counts:** `dial_stopped_<claude|codex>_<pane|outside>`, in `cli/src/lib/dialUsageContract.ts` and its
  byte-identical copy `backend/src/types/dialUsage.ts`. The backend deploys before the CLI release that sends them;
  the PR body says so.
- **One rule for a stop:** the engine died mid-turn and its place lives. How it died is not read: a SIGTERM
  (`kill <pid>`) with the place alive is a stop as a SIGKILL is (leader, Q2 a). SIGHUP and a logout take the place.
- **Nothing timed.** No "no news" timer; a need has no time-out.
- **Bounded, in memory only:** at most 64 stopped rows (as `FAILED_KEPT`) and 64 kept outside entries, oldest first
  out. Gone when the devices restart.
- **Process arguments** are read only to tell a launcher of the engine; never kept or logged. A place is a pid and its
  generation.
- **Fails toward silence:** no place recorded, no transcript path, a read that fails or passes its deadline, an engine
  not known: no stop.
- `cli/src/services/devices.ts` is under `test:core`'s 100% per-file coverage: every new branch is covered by
  `devices.spec.ts`.
- **Tests:** a red test first per task. Fake engines and fake dials only; throwaway homes; `HARNESS_TEST_WORKERS=4` for
  any local run; no real accounts, no real engine turns, no production; no real Codex on the MacbookPro.
- Commits carry the trailers the implementer's brief names.

## Decisions this plan makes where the spec left them open

1. **Codex served by its daemon (`codexServed`).** The open-turn read is the same as any outside Codex: the hooks'
   state (the daemon runs every hook) and the rollout at the hooks' `transcriptPath` (the daemon holds it). The process
   the tick judges is `entry.pid`, the hook's caller, which is the daemon; its place is found by the same walk.
   `parentChain` (cable/hosts/scannedApp.ts) already stops at launchd and init ("no session's own"), so a daemon launchd
   holds has no place and its death tells nothing. A TUI killed while its daemon runs is no stop: the turn runs on in
   the daemon and its hooks still come.
2. **The tap route for a pane row** is today's: the row's `agentId` is the shell's id; the dial's `agent.open {agentId,
   id}` reaches `CableHost.openAgent`, which routes a listed local agent to the window as `dial_open`, and Desktop's
   `openAgentFromDial` reveals the shell's tile (the successor tile). The devices call `cableHost.noteAgent(<this
   machine>, stoppedIn)` as they make the row, so a tap before the next list read still routes. No Desktop change.
3. **The tap route for an outside row:** `HostSource.kept?(agentId)`; the registry and `CableHost.openAgent` fall back
   to it for a tap that names a row, and `focus` on the observed source reaches the kept entry's place. The kept entry
   stays until its place closes or is taken again (or past the bound): a row closed by a tap or ✕ leaves it unreached.
4. **The transcript's end marks:** Claude Code's interrupt line (`INTERRUPT_MARKER`, engines/claude/normalize.ts) after
   the last real prompt; Codex's `task_complete` or `turn_aborted` after the last `task_started`
   (`codexTaskBoundary`, engines/codex/normalizer.ts). The read is the latest of those marks in the tail: an end is
   over; a start, or no mark in the tail, shows no end (a stop). The path must be inside the engine's own folders
   (lastAnswer.ts `inside`), read through `tailFileCapped`, 4 MiB at most (Codex's own busy window), within 1 s.
5. **The older dials** get the `turn.error` only when the row rang (within the notify limits); a quiet stop tells them
   nothing, as one ring within the limits is the spec's word for every attached dial.
6. **Opened** means a tap on that id (with or without its row) or the window's look at it (`seen`): the two paths
   that call `failureOpened` for a person. Not `failureOpened` itself, which also runs at a deletion and at an outside
   agent leaving its list, which would close an outside row at its own making.
7. **"Another caller"** is honoured by a fourth argument, `{ dormant: true }`, passed by discovery's `onDormant` alone.
8. **The held end (Q1 b) is read through the accessor turnHooks.ts already exports,** `held(sessionId)` ("the turn's
   own end is read and held for its Stop", R7; core/transcripts/normalizers.ts reads it the same way). turnHooks.ts does
   not change. The turn hooks are built after `retainExitedSession` in core/main.ts (~line 2266 against ~2040), so the
   dep reads them through `turnHooksRef`, as the normalizers' `held` does (~line 1340). The three states it tells
   apart are already the turn hooks' own: a lead's Stop while its background subagents run leaves its end held (R5,
   turnHooks.spec.ts "a background subagent: the lead's Stop leaves its turn open"); an end read before a Stop that
   never comes stays held up to `HOOK_SILENCE_MS` (R6, "a normal turn: its end is read and held"); a foreground
   subagent at work has its lead's end unread, so nothing is held and a SIGKILL then still rings. Each case that
   clears the held end (its Stop, a beat, the next turn's start, a replay, a forget) ends the core's turn record with
   it, so the two reads never disagree for long.
9. **SIGTERM (Q2 a):** no anti-goal and no test treats it as a quit. Task 11 pins it as a stop in a pane (the fake
   engine exits on SIGTERM, fakeEngine.mjs ~line 2546).

## Review Focus

1. **Ctrl-C twice faster than the transcript read (pane).** The core reads the turn record and the held end after
   `confirmEngineExit` resolves, so an interrupt the watcher read meanwhile counts; the e2e sends the second Ctrl-C
   once the pane shows the first was taken, as a person does (Task 1 Step 1, Task 11).
2. **The held end, by the rule (Q1 b):** a SIGKILL while a turn's end is held gives no field, even for a prompt sent
   after it whose start the watcher has not read yet (its `turn_started` delivers the held end and opens the new
   turn). Accepted by the leader's rule; the window is one watcher read.
3. **The same `agent_deleted` twice** (a command that arrives twice): one row, one ring, one count (Task 9).
4. **An outside session listed again while its final read runs** (resumed in a new process): no stop (Task 5).
5. **A tap on a pane row before the devices listed the shell:** it reaches the window at once (Task 9).
6. **A transcript path outside the engine's folders, or a link out of them:** never read, no stop (Task 3).

---

## Tasks and their order

| Task | What | Effort | Depends on | Runs beside |
|---|---|---|---|---|
| 1 | The core names the shell on a mid-turn exit | xhigh | — | 2–8 |
| 2 | The place an outside engine ran in | high | — | 1, 3, 4, 6–8 |
| 3 | The transcript's final read | high | — | 1, 2, 4–8 |
| 4 | A tap reaches an agent a source keeps unlisted | high | — | 1–3, 5–8 |
| 5 | The observed source judges an outside stop | xhigh | 2 | 1, 3, 4, 6–9 |
| 6 | The stopped row in Needs you | high | — | 1–5, 7, 8 |
| 7 | The counts, in the CLI and the backend copy | medium | — | 1–6, 8 |
| 8 | The older dials' one `turn.error` | medium | — | 1–7 |
| 9 | The devices: a pane's stop | high | 6, 7, 8 | 1–5 |
| 10 | The devices: an outside stop | high | 3, 4, 5, 9 | 1 |
| 11 | End to end, and the fake engine's Ctrl-C twice | high | 1, 10 | — |

Longest chain: 2 → 5 → 10 → 11 (and 6/7/8 → 9 → 10 → 11): four tasks. Tasks 9 and 10 share `devices.ts` and
`devices.spec.ts`, so 10 follows 9. No other two tasks share a file.

---

### Task 1: The core names the shell on a mid-turn exit

**Files:**
- Modify: `cli/src/lib/retainExitedSession.ts`
- Modify: `cli/src/backendSocket.ts` (`publishStoppedAgent`, ~line 1444)
- Modify: `cli/src/core/main.ts` (the `createRetainExitedSession` deps, ~line 2040)
- Modify: `cli/src/core/agents/discovery.ts` (`DiscoveryDeps.retainExitedSession`, line 51; `onDormant`'s call, ~line 365)
- Test: `cli/src/lib/retainExitedSession.spec.ts`, `cli/src/backendSocket.spec.ts`, `cli/src/core/agents/discovery.spec.ts`,
  `cli/src/core/turns/turnHooks.spec.ts` (one pin; `turnHooks.ts` itself does not change, Decision 8)

**Interfaces:**
- Produces: `export interface RetainExit { /** Discovery saw the engine leave a pane it watched (onDormant): the one
  caller a stop mid-turn is told from (#5545). */ dormant?: true }`.
- `createRetainExitedSession(deps)` returns `(entry: RegisteredSession, paneAlive: boolean, authority: RegistryAuthority = {}, exit: RetainExit = {}) => Promise<LaunchPublication>`.
- `RetainExitedSessionDeps` gains `turnOpen(sessionId: string): boolean` (core/main.ts: `turnStartedAt.has(sessionId)`),
  `turnHeld(sessionId: string): boolean` (core/main.ts: `turnHooksRef?.held(sessionId) ?? false`: the turn's end is
  read and held, R5/R6), and `publishStoppedAgent(saved: RegisteredSession, stoppedIn?: string): Promise<void>`.
- `BackendSocket.publishStoppedAgent(s: RegisteredSession, stoppedIn?: string)`: the commander frame is
  `{ type: 'agent_deleted', payload: { agentId, ...(stoppedIn ? { stoppedIn } : {}) } }`. The windows' frames are as
  today. Every other caller (`keepAbandonedConversation`, `core/agents/events.ts`) passes one argument.
- Task 9 consumes the frame shape.

- [ ] **Step 1: Write the failing tests** in `retainExitedSession.spec.ts`, `describe('a stop mid-turn (#5545)')`,
  with the file's `harness()` (defaults `turnOpen: () => true`, `turnHeld: () => false`) and
  `publishStoppedAgent: async (saved, stoppedIn) => { calls.push(\`publish:${saved.agentId}:${stoppedIn ?? ''}\`) }`:
  - `its pane alive, its turn open, its end not read, seen by discovery: the archive's announcement names the shell` —
    `await h.retain(row(), true, {}, { dormant: true })` → `calls` contains `publish:agent-a:agent-shell`.
  - `a foreground subagent at work when the engine is killed: its lead's end is not read, so the shell is named` —
    the same reads (`turnOpen` true, `turnHeld` false), named for the case → `publish:agent-a:agent-shell`.
  - `its turn closed, ended or aborted: none` — `turnOpen: () => false` → `publish:agent-a:`.
  - `its end read and held while a lead's background subagents run past its Stop: none` — `turnHeld: () => true` →
    `publish:agent-a:`.
  - `its end read and held, waiting for a Stop that was lost: none` — `turnHeld: () => true` → `publish:agent-a:`.
  - `no surviving shell: none` — `h.retain(row(), false, {}, { dormant: true })`, turn open → `publish:agent-a:`.
  - `another caller (a restore, the dead-at-start pass, a create's watcher): none, its turn open too` —
    `h.retain(row(), true)` with `turnOpen: () => true` → `publish:agent-a:`.
  - `a session with no id: none, and neither read is asked` — `row({ sessionId: '' })`.
  - `the turn record and the held end are read once the exit is confirmed, before the agent's input and views are let
    go` — `turnOpen: (s) => { calls.push(\`turn:${s}\`); return true }`, `turnHeld: (s) => { calls.push(\`held:${s}\`);
    return false }` → `turn:session-a`, `held:session-a` after `release:agent-a:true` and before `dsh:agent-a`.
  In `turnHooks.spec.ts`, in the Claude Code `subagents` describe, a pin beside the two that already hold `held` true
  for R5 and R6: `a foreground subagent at work, the lead's end not read: nothing is held` (`subagent(run, true)` on an
  open `parse(run, 't1')`, no end read → `held('s1')` false). It may pass at once: it pins the state the core reads.
  In `backendSocket.spec.ts`: `publishStoppedAgent names the shell on the devices' agent_deleted only when given one
  (#5545)` — spy `sendCommander`; `publishStoppedAgent(s, 'shell-1')` sends `payload: { agentId: s.agentId, stoppedIn: 'shell-1' }`;
  `publishStoppedAgent(s)` sends `payload` with no `stoppedIn` key.
  In `discovery.spec.ts`: change the `onDormant` expectations (~lines 713, 720) to
  `toHaveBeenCalledWith(exited, true, expect.any(Object), { dormant: true })`. Pin, beside them: `at the first pass after
  the core starts, an engine found gone is retained before any attach of its session` (the spec's "found dead when
  the core starts" case: no turn of it is picked back up first). It may pass at once: it pins an order the rule needs.
- [ ] **Step 2: Run, expect fail** — `cd cli && npx vitest run src/lib/retainExitedSession.spec.ts src/backendSocket.spec.ts src/core/agents/discovery.spec.ts src/core/turns/turnHooks.spec.ts`
  → FAIL: `publish:agent-a:agent-shell` missing; the held cases name the shell (`turnHeld` never asked); `stoppedIn`
  missing; the 4th argument missing. The two pins may pass.
- [ ] **Step 3: Implement.** In `retainExitedSession.ts`, right after the `publication.state !== 'confirmed'` return:
  `const stoppedIn = exit.dormant && paneAlive && publication.entry && entry.sessionId && deps.turnOpen(entry.sessionId) && !deps.turnHeld(entry.sessionId) ? publication.entry.agentId : undefined`,
  passed to `deps.publishStoppedAgent(saved, stoppedIn)`. A comment says why the core's record and not the devices'
  `began` (spec, Constraints), why an end read and held counts as the turn's end (the record stays open past it while a
  lead's background subagents run, or up to 2 min for a lost Stop: R5, R6), and why read after the confirmation
  (Review Focus 1). `backendSocket.ts` spreads the field. `main.ts` wires
  `turnOpen: (sessionId) => turnStartedAt.has(sessionId)`, `turnHeld: (sessionId) => turnHooksRef?.held(sessionId) ?? false`
  (the turn hooks are built further down; discovery runs after they are) and
  `publishStoppedAgent: (saved, stoppedIn) => backend.publishStoppedAgent(saved, stoppedIn)`. `discovery.ts` passes
  `{ dormant: true }` and types the fourth parameter.
- [ ] **Step 4: Run, expect pass** — the Step 2 command, then `npm run typecheck`.
- [ ] **Step 5: Commit** — red: `retainExitedSession names the shell an engine left mid-turn: failing tests (#5545)`;
  code: `The core names the shell on agent_deleted when an engine left its pane mid-turn (#5545)`.

### Task 2: The place an outside engine ran in

**Files:**
- Create: `cli/src/cable/hosts/enginePlace.ts`
- Test: `cli/src/cable/hosts/enginePlace.spec.ts`

**Interfaces:**
- Produces:
  - `export type PlaceRow = Pick<RunningProcess, 'pid' | 'ppid' | 'executable' | 'args' | 'generation'> & { commandPath?: string; startMarker?: string }`
  - `export interface Place { pid: number; generation?: string }`
  - `export function enginePlace(pid: number, table: ReadonlyMap<number, PlaceRow>, engine: 'claude' | 'codex'): Place | undefined`:
    over `parentChain(pid, table)` (scannedApp.ts), skipping the engine's own row, the first parent that is not a
    launcher of [engine]; none when the walk ends first (launchd and init end it already).
  - `export function underPlace(pid: number, table: ReadonlyMap<number, PlaceRow>, place: Place): boolean`: one of
    [pid]'s parents is [place]'s process with the generation it had.
- A launcher: `engineProcessMatch(row, engine).score > 0` (lib/processTable.ts: npm's node shim, a `bun` or `node`
  runner of the engine's script), or a `cmd` row (`windowsName`, scannedApp.ts) whose arguments hold `/c` (any case)
  followed by a command that `engineProcessMatch` reads as the engine (`codex.cmd`). An interactive shell, `zsh -c …`
  included, and a `cmd` with no `/c` are places.

- [ ] **Step 1: Write the failing tests** (tables written inline, each row `{ pid, ppid, executable, args, generation }`):
  - `a native Claude Code in zsh: the place is zsh, with its generation`.
  - `a native Codex under its npm launcher: the place is the shell above node, not node` (`codex` ← `node /opt/homebrew/bin/codex` ← `-zsh`).
  - `Codex on Windows: codex.exe ← node codex.js ← cmd.exe /d /s /c "…\\npm\\codex.cmd" ← pwsh: the place is pwsh`.
  - `an interactive cmd.exe is a place`; `a bun runner of the engine's script is skipped`.
  - `an interactive shell that ran the engine with -c is the place` (the e2e tab's `/bin/sh -i -c … sh <engine>`).
  - `a process launchd holds has none` (Codex's daemon, ppid 1); `a parent started after its child ends the walk: none`
    (Windows start markers).
  - `underPlace: a process under the shell is; the shell itself is not; the same pid with another generation is not`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/enginePlace.spec.ts` → FAIL: no module.
- [ ] **Step 3: Implement** the two functions; a comment says why not the direct parent (a killed native Codex's
  launcher exits with it: the spec's builder check).
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The place an outside engine ran in: its first parent that is no launcher of it (#5545)`.

### Task 3: The transcript's final read

**Files:**
- Modify: `cli/src/engines/claude/normalize.ts`; Test: `cli/src/lib/normalize.spec.ts`
- Modify: `cli/src/engines/codex/normalizer.ts`; Test: `cli/src/engines/codex/normalizer.spec.ts`
- Modify: `cli/src/cable/hosts/lastAnswer.ts`; Test: `cli/src/cable/hosts/lastAnswer.spec.ts`

**Interfaces:**
- Produces:
  - `export function claudeTurnOpenFromRawLines(rawLines: string[]): boolean | null` (normalize.ts): over the lines
    as `lastTurnTextFromRawLines` reads them, the latest of a real prompt (`realUserText`) and an interrupt line
    (`isInterruptLine`): true for a prompt, false for an interrupt, null for neither.
  - `export function codexTurnOpenFromLines(lines: string[]): boolean | null` (normalizer.ts): the latest
    `codexTaskBoundary`: `begins` true, `ends` false, none null.
  - `export const TURN_OPEN_MAX_BYTES = 4 * 1024 * 1024` and
    `export async function readTurnOpen(engine: 'claude' | 'codex', path: string, opts: LastAnswerOptions): Promise<boolean>`
    (lastAnswer.ts): true when the tail, read inside [opts.roots] through `inside` and `tailFileCapped`, shows no end
    of the turn (a start latest, or no mark); false when it shows the end, or the path is outside the roots, unreadable,
    or the read passes `opts.deadlineMs`.
- Task 10 consumes `readTurnOpen` and `TURN_OPEN_MAX_BYTES`.

- [ ] **Step 1: Write the failing tests:**
  - normalize.spec.ts: `a prompt with nothing after it is open`; `the interrupt line after it, and its "for tool use"
    form, end it`; `a prompt after an interrupt is open again`; `neither in the lines: null`; `a /compact line or a
    !command is no prompt`.
  - normalizer.spec.ts: `task_started latest: open`; `task_complete or turn_aborted latest: over`; `a message whose
    text names task_complete counts for nothing`; `none: null`.
  - lastAnswer.spec.ts, with a temp folder as the root: `an open Claude Code turn inside the root: true`; `an
    interrupted one: false`; `an open and an aborted Codex turn: true and false`; `a tail with no mark: true`; `a path
    outside the roots, and a link out of them: false, nothing read` (the `tail` option records no call); `a read that
    stalls past the deadline: false` (the `tail` option never resolves); `a missing file: false`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/lib/normalize.spec.ts src/engines/codex/normalizer.spec.ts src/cable/hosts/lastAnswer.spec.ts`
  → FAIL: the functions are not exported.
- [ ] **Step 3: Implement** the three functions; `readTurnOpen` shares `inside` and the deadline race with
  `readLastAnswer` (one helper, not a copy). No new file open: `tailFileCapped` is the guarded reader
  (`transcriptOpen.guard.spec.ts` lists `lib/transcriptTail.ts`).
- [ ] **Step 4: Run, expect pass** — the Step 2 command, `npx vitest run src/engines/kit/transcriptOpen.guard.spec.ts`, `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `One read of a transcript says whether its last turn ended: the interrupt line, task_complete or turn_aborted (#5545)`.

### Task 4: A tap reaches an agent a source keeps unlisted

**Files:**
- Modify: `cli/src/cable/hosts/types.ts` (`HostSource`), `cli/src/cable/hosts/registry.ts`, `cli/src/cable/cableHost.ts`
- Test: `cli/src/cable/hosts/registry.spec.ts`, `cli/src/cable/cableHost.spec.ts`

**Interfaces:**
- Produces:
  - `HostSource.kept?(agentId: string): HostAgent | undefined` — an agent it no longer lists, kept so a tap on its
    Needs you row reaches its place (#5545).
  - `HostRegistry.kept(agentId: string): HostEntry | undefined` — the first source but Harness's whose `kept` answers.
  - `CableHost.openAgent`: a counted tap that names a row (`rowId !== undefined`, no reason, no swipe) on an agent no
    source lists opens it through the keeping source's `focus` (`openThrough`), as a listed outside agent's tap does.
    A swipe, a question and a tap with no row never reach a kept agent.
  - `CableHost.describe(agentId)`: a kept agent is named as a listed outside one (the row's name on the dial).
- Task 5 implements `kept`; Task 10 relies on the route.

- [ ] **Step 1: Write the failing tests** with a fake source whose `list()` is empty and whose `kept()` returns an agent:
  - registry.spec.ts: `kept finds the agent a source keeps, never a Harness source's`.
  - cableHost.spec.ts: `a tap on a row of an agent a source keeps unlisted opens it through that source's focus, counted
    as a tap`; `a swipe, a question and a tap with no row on it open nothing` (today's `ignored open for unknown agent`);
    `describe names a kept agent with this computer`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/registry.spec.ts src/cable/cableHost.spec.ts` → FAIL.
- [ ] **Step 3: Implement** the member, the registry read and the two fallbacks.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `A tap on a Needs you row reaches an agent its source keeps unlisted (#5545)`.

### Task 5: The observed source judges an outside stop

**Files:**
- Modify: `cli/src/cable/hosts/observed.ts`
- Test: `cli/src/cable/hosts/observed.spec.ts`

**Interfaces:**
- Consumes: `enginePlace`, `underPlace`, `PlaceRow`, `Place` (Task 2).
- Produces:
  - `ObservedDeps.processes(): Promise<readonly PlaceRow[]>` (was `Pick<RunningProcess, 'pid' | 'generation'>`;
    `listProcesses` already gives these).
  - `ObservedDeps.turnOpen?(engine: 'claude' | 'codex', path: string): Promise<boolean>` — the transcript's final read;
    absent, no stop.
  - `ObservedDeps.stopped?(agent: HostAgent): void` — told once, after the read, for an agent no longer listed.
  - `ObservedDeps.stopClosed?(agentId: string): void` — a kept stop whose place closed or was taken again.
  - `ObservedSource.kept(agentId: string): HostAgent | undefined`, `ObservedSource.holdsStops(): boolean`,
    `export const STOPS_KEPT = 64`.
- Entry gains: `turnUnderWay?: true` (set at `turn-start`; cleared at `turn-stop`, `turn-error`, `turn-aborted`,
  `session-end`), `place?: Place` (set with the generation at the first look that saw one, for Claude Code and Codex;
  cleared with it when the session moves to a new process in `ingest`), `startSeq?: number` (`entry.begun` at its
  latest `session-start`).
- Source gains `stops: Map<agentId, { entry: Entry; place: Place; seq: number }>`, at most `STOPS_KEPT`, oldest out.

- [ ] **Step 1: Write the failing tests**, `describe('a turn without end (#5545)')`, a Claude Code session (and a Codex
  one where named) whose table has the engine under a shell, `deps.turnOpen` resolving true unless said:
  - `working, its process gone, its place running with its generation: told once as stopped, after the read; unlisted;
    kept` — `deps.stopped` called with the agent; `list()` lacks it; `kept(id)` returns it.
  - `waiting on a permission prompt mid-turn (needs-you): the same`.
  - `a native Codex killed under its npm launcher, its shell alive: told` (node launcher gone in the same table).
  - `its place gone in the same table: nothing`; `session-end heard first: nothing`.
  - `a turn-stop heard: in its grace, waiting for its report, held by a yes before it, or a lead whose subagents run:
    nothing`.
  - `idle, done, error, or after turn-aborted, or read idle by its owner (checkWorking): nothing`.
  - `the final read says over: nothing`; `no transcript path, no generation at its first look, or a parent launchd
    holds: nothing, and no read`; `another engine: nothing, no read`.
  - `listed again while the read runs (a resume in a new process): nothing`.
  - `a kept stop: its place gone at a later tick, stopClosed once; a session-start from a process under its place,
    stopClosed at the next tick; another place's start, nothing`; `holdsStops()` true while one is kept.
  - `a tap reaches a kept entry: focus calls actions.open with its target, and windowOf answers for it; never listed,
    never sent words, no capabilities`.
  - `at most STOPS_KEPT kept, oldest first out`.
  - `the place is recorded at the first look with a generation, and again once the session moved to a new process`.
  Update the file's `processes` fakes to give `ppid`, `executable` and `args`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/observed.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** In `tick()`: run while entries **or** kept stops exist; the table becomes
  `Map<pid, PlaceRow>`; record `place` beside the generation; for an entry judged gone, decide its candidacy from the
  same table before `remove` (Claude Code or Codex, `endAt` unset, `turnUnderWay`, state `working` or `needs-you`,
  `heldStop` unset, `transcriptPath` set, `place` running by `running()`); remove and emit as today; then check the kept
  stops against the table; then, for each candidate, `await deps.turnOpen(engine, path)` and, when true and the id is
  not listed again, keep it (bounded) and call `deps.stopped({ ...agent })`. `focus` and the readers its open asks by
  agent id find a kept entry as a listed one; `list`, `send`, `capabilities` and the ring never do. `checkWorking`
  stays as it is. Nothing new is logged.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The observed source tells an outside Claude Code or Codex that died mid-turn, its place alive (#5545)`.

### Task 6: The stopped row in Needs you

**Files:**
- Modify: `cli/src/cable/needs.ts`
- Test: `cli/src/cable/needs.spec.ts`

**Interfaces:**
- Produces:
  - `export const STOPPED_ROW_ID = /^s[0-9a-f]{8}$/`, `export const STOPPED_LINE = 'Stopped mid-turn'`,
    `export const STOPPED_KEPT = 64` (as the devices' `FAILED_KEPT`).
  - `export interface StoppedAsk { engine: string; where: string; rings(): boolean }` (`where`: the place's name as
    the row shows it; `rings`: asked only for a new row with a dial attached, as `QuotaAsk.rings`).
  - `Needs.stopped(key: string, ask: StoppedAsk): 'rang' | 'quiet' | 'same'` — [key]: the shell's id (pane) or the
    outside agent's id. `same` while that key's row is open: no second ring.
  - `Needs.stoppedClosed(key: string, id?: string): boolean` — the row goes; with [id], only while it is that row.
  - `Needs.stoppedKey(id: string): string | undefined`, `Needs.stoppedKeys(): string[]`.
  - `Needs.ignore(id, 'pane')` removes a stopped row for good, true once.
  - In `rows()`: `{ id, agentId: key, engine: ask.engine, text: STOPPED_LINE, at, kind: 'pane', act: '', where: dialText(ask.where, WHERE_MAX), newAt, takes: !present(key) }`.

- [ ] **Step 1: Write the failing tests:** `a stopped row: kind pane, no button, its line, engine and where as asked,
  its id s and 8 hex, new once with a dial attached`; `rings false or no dial: quiet, no newAt`; `the same key while
  open: same, its newAt kept`; `✕ removes it for good, true once`; `stoppedClosed by key, and with an id only for that
  row`; `stoppedKey and stoppedKeys`; `past STOPPED_KEPT the oldest goes`; `a NeedsDial frame rings it once and then
  holds it with no ring`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/needs.spec.ts` → FAIL.
- [ ] **Step 3: Implement** a `stops` map beside `quotas`, its rows among `paneRows()`.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `Needs you keeps a stopped turn's row until it is opened, cleared or its place goes (#5545)`.

### Task 7: The counts, in the CLI and the backend copy

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`; Test: `cli/src/lib/dialUsageContract.spec.ts`
- Modify: `backend/src/types/dialUsage.ts` (byte-identical copy; its `dialUsage.test.ts` checks it)
- Modify: `cli/src/cable/dialUsage.ts`; Test: `cli/src/cable/dialUsage.spec.ts`

**Interfaces:**
- Produces: `export const DIAL_STOPPED_WHERE = ['pane', 'outside'] as const`, `export type DialStoppedWhere`, the four
  metrics `...DIAL_SKILL_ENGINES.flatMap(e => DIAL_STOPPED_WHERE.map(w => \`dial_stopped_${e}_${w}\` as const))` in
  `DIAL_DEVICE_METRICS` with a comment naming the design doc; `DialUsage.stopped(engine: DialSkillEngine, where: DialStoppedWhere): void`.

- [ ] **Step 1: Write the failing tests:** contract spec `names each stop told by its engine and place:
  dial_stopped_<claude|codex>_<pane|outside>`; dialUsage.spec `stopped adds dial_stopped_<engine>_<where> at each
  stop`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts` → FAIL.
- [ ] **Step 3: Implement**, then copy the contract file byte for byte to `backend/src/types/dialUsage.ts`.
- [ ] **Step 4: Run, expect pass** — the Step 2 command; `cd ../backend && npx vitest run src/types/dialUsage.test.ts src/routes/productUsage.test.ts`; `npm run typecheck` in both.
- [ ] **Step 5: Commit** — red, then `The dial counts each stop mid-turn by engine and place; the backend takes the names (#5545)`.

### Task 8: The older dials' one `turn.error`

**Files:**
- Modify: `cli/src/cable/cableSession.ts`, `cli/src/cable/cableFleet.ts`
- Test: `cli/src/cable/cableSession.spec.ts`

**Interfaces:**
- Produces: `CableSession.stoppedMidTurn(agentId: string, line: string): Promise<void>` — a dial that says `needs`
  gets nothing here (its row is in the needs frame); an older one gets one `{ t: 'turn.error', agentId, message: line }`
  through `turnError`. `CableFleet.stoppedMidTurn(...)` sends it to every session, as `quotaReplaced`.

- [ ] **Step 1: Write the failing test:** `stoppedMidTurn: an older round dial gets one turn.error in the line for that
  agent, a dial that says needs gets none`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/cableSession.spec.ts -t stoppedMidTurn` → FAIL.
- [ ] **Step 3: Implement** the method and the forwarder.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `A dial older than needs is told a stop mid-turn as one failed turn (#5545)`.

### Task 9: The devices: a pane's stop

**Files:**
- Modify: `cli/src/services/devices.ts`
- Test: `cli/src/services/devices.spec.ts` (a `describe('a turn without end (#5545)')` beside `'a quota stop (#5343)'`;
  its fake fleet gains `stoppedMidTurn = recorder('stoppedMidTurn')`, and `plugged`'s list names it)

**Interfaces:**
- Consumes: the frame `agent_deleted { agentId, stoppedIn? }` (Task 1); `Needs.stopped`, `stoppedClosed`, `stoppedKey`,
  `stoppedKeys`, `STOPPED_ROW_ID`, `STOPPED_LINE` (Task 6); `DialUsage.stopped` (Task 7); `cable.stoppedMidTurn` (Task 8).
- Produces, inside `startDevices`, for Task 10:
  - `stoppedMade(key: string, told: string, engine: 'claude' | 'codex', where: DialStoppedWhere, place: string): void`
    — [told]: the agent id an older dial knows. `rings` is `notices.sounds(told, STOPPED_LINE)` in its part; on
    `same` nothing more; else the making log line, `tally('alert', 'rule:stopped', 'stopped', 0)`,
    `count((u) => u.stopped(engine, where))`, `inOrder(told, () => cable.stoppedMidTurn(told, STOPPED_LINE))` only when
    it rang, and `needsChanged()`.
  - `stoppedGone(key: string, why: 'opened' | 'ignored' | 'place', id?: string): boolean` — the close log line and
    `needsChanged()` when a row went.
- Behaviour:
  - `agent_deleted` with a string `stoppedIn`, the deleted agent's engine (`core.agents.all()`, else
    `cableHost.describe`) Claude Code or Codex: `cableHost.noteAgent(core.machine.id(), stoppedIn)`, then
    `stoppedMade(stoppedIn, agentId, engine, 'pane', hostDisplayName('harness'))`, before today's clearing, which runs
    as before.
  - `agent_deleted` of a key: `stoppedGone(key, 'place')`. A `processing` card for a key (`toDial`), and a key listed
    with an engine other than the terminal at the core's view read (`refresh`, beside `lookHarness`):
    `stoppedGone(key, 'place')`.
  - `tapped(agentId, rowId?)` and the window's `seen(agentId)`: `stoppedGone(agentId, 'opened')`.
  - `needsIgnore(id, 'pane')` on a stopped row: `stoppedGone(key, 'ignored', id)`, counted `dial_needs_ignored_pane`
    as today. `rowTapped` skips `STOPPED_ROW_ID` rows as it skips quota rows.

- [ ] **Step 1: Write the failing tests** (real cable sessions on fake dials, as the quota tests):
  - `it.each(['claude', 'codex'])` `a %s pane agent deleted with stoppedIn: one row on the shell's id, Stopped mid-turn,
    pane, no button, where Harness, its engine; one ring; dial_stopped_<engine>_pane once; [device] stopped · <engine>
    · pane · rang`.
  - `another engine, or agent_deleted with no stoppedIn (a pane closed, a Stop, a delete): no row, no count`.
  - `an older round dial beside a needs dial: one turn.error Stopped mid-turn for the deleted agent's id, no row; the
    needs dial no turn.error`.
  - `the same frame twice: one row, one ring, one count`.
  - `past the notify limits: shown quiet, the older dial told nothing, counted, [device] stopped · … · quiet`;
    `no dial attached: kept quiet, shown with no ring once a dial attaches`.
  - `a tap on its row at once: the window gets dial_open for the shell (before any list read), the row closes,
    [device] stopped · closed · opened, no answered wait counted`; `the window's look at the shell closes it`.
  - `✕ closes it as ignored and counts dial_needs_ignored_pane`.
  - `the shell's agent_deleted, its first processing card, and its first listing as an agent each close it as place`.
  - `the deleted agent's failure, quota row and questions go as before`; `no log line holds an id`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/services/devices.spec.ts -t '#5545'` → FAIL.
- [ ] **Step 3: Implement** the two closures and the wiring above.
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/services/devices.spec.ts src/cable`; then
  `npx vitest run src/services/devices.spec.ts --coverage.enabled --coverage.include=src/services/devices.ts --coverage.reporter=text`
  shows devices.ts at 100% (the final `test:core` gate holds it); `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `A pane whose engine stopped mid-turn is a ringing Needs you row on its shell (#5545)`.

### Task 10: The devices: an outside stop

**Files:**
- Modify: `cli/src/services/devices.ts` (`observedSource(...)` and the hooked-event handler)
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: `readTurnOpen`, `TURN_OPEN_MAX_BYTES` (Task 3); the kept route (Task 4); `ObservedDeps.turnOpen`,
  `stopped`, `stopClosed`, `ObservedSource.holdsStops` (Task 5); `stoppedMade`, `stoppedGone` (Task 9).
- Behaviour:
  - `observedSource(...)` takes one more argument, `stops: Pick<ObservedDeps, 'stopped' | 'stopClosed'>`, and wires
    `turnOpen: (engine, path) => readTurnOpen(engine, path, { roots: answerRoots[engine](), maxBytes: TURN_OPEN_MAX_BYTES, deadlineMs: LAST_ANSWER_DEADLINE_MS })`.
  - `stopped(agent)`: `stoppedMade(agent.id, agent.id, agent.engine, 'outside', agentPlaceName(agent))` for Claude Code
    or Codex. `stopClosed(id)`: `stoppedGone(id, 'place')`.
  - A hooked `session-start` while `observed.holdsStops()`: `lookLater(leavings, GONE_MS, observed, hooked)`, so a
    place taken again closes its row within a second, not at the 30 s tick.

- [ ] **Step 1: Write the failing tests:** `an outside Claude Code whose process died mid-turn, its shell alive: one row
  on its agent id, where its app, one ring, dial_stopped_claude_outside, [device] stopped · claude · outside · rang`;
  `the same for a Codex`; `its place gone later: the row closes as place`; `a session-start under its place: a look
  within GONE_MS closes the row`; `a tap on the row reaches its terminal through the source's focus and closes it as
  opened`; `the transcript's final read is asked inside the engine's own folders` (a path outside them: no row).
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/services/devices.spec.ts -t '#5545'` → FAIL.
- [ ] **Step 3: Implement** the wiring above.
- [ ] **Step 4: Run, expect pass** — as Task 9 Step 4.
- [ ] **Step 5: Commit** — red, then `An agent outside a pane that died mid-turn is a ringing Needs you row until its place goes (#5545)`.

### Task 11: End to end, and the fake engine's Ctrl-C twice

**Files:**
- Create: `cli/e2e/dialStopped.e2e.ts`
- Modify: `cli/e2e/harness/fakeEngine.mjs`

**Interfaces:**
- Consumes everything above; the harness of `e2e/dialNeeds.e2e.ts` (IsolatedDaemon, Desk, FakeDial with a `needs`
  hello and an older round one, `framed`, the usage file's day counts) and `e2e/harness/outsideAgent.ts` (`openTab`
  with `shell: true`).
- The fake engine: a Ctrl-C at an empty composer with no turn open, within 1 s of the Ctrl-C before it, ends the
  process, as both CLIs do: Claude Code runs `SessionEnd` (`prompt_input_exit`) first as `!exit` does; Codex runs none.
  The header comment says so.

- [ ] **Step 1: Write the tests** (red: no row comes on the code before Tasks 1-10; on their branch the Ctrl-C case
  is red until the fake engine change):
  - In a Harness pane, for Claude Code and Codex (`it.each`):
    `SIGKILL of the engine mid-turn (!hold): the needs dial gets one row Stopped mid-turn on the shell's id and one
    ring, the older dial one turn.error, dial_stopped_<engine>_pane is 1; a tap on the row opens the shell (dial_open)
    and closes it`.
    `Ctrl-C twice mid-turn, the pane closed mid-turn, a quit at the prompt after a finished turn (!exit): no row, no
    turn.error with the line, no count` (the second Ctrl-C sent once the pane shows the first was taken).
  - In a Harness pane, Claude Code, after a finished first turn (so its turns end by hook, as `hookStatus.e2e.ts`'s
    `setUp` does), the held end (Q1 b):
    `a quit at the prompt (!exit) while its background subagent runs past the lead's Stop (!spawn scout, the lead's
    own Stop seen to run first): no row, no turn.error with the line, no count`;
    `the engine SIGKILLed while its turn's end is read and held for a Stop that has not come (!heldstop): no row`.
    Each writes its release file (`scout.release`, `held-stop.release`) at the end, so the orphaned subagent loop or
    hook ends. Claude Code only: Codex runs no subagent hook, and writes its end after its Stop, so a held Codex Stop
    leaves its turn unread and open. A foreground subagent has no fake directive (`!spawn` is background only); the
    state it leaves the core in, a turn open with its end unread, is the `!hold` SIGKILL case above, and Task 1 pins it.
  - In a Harness pane, Claude Code: `a SIGTERM of the engine mid-turn (!hold), its pane alive: one row and one ring, as
    a SIGKILL` (Q2 a; the fake exits on SIGTERM).
  - Outside, in a terminal tab under an interactive shell (`openTab(…, { shell: true })`):
    `a Claude Code SIGKILLed mid-turn: one row on its agent id within the tick (bound 45 s), one ring,
    dial_stopped_claude_outside`; `a Codex whose native child is SIGKILLed under its npm launcher: the same for codex`;
    `the row closes when the tab's shell goes`.
    `Ctrl-C twice mid-turn, the tab closed mid-turn (the shell gone with it), a quit at the prompt: no row`.
  - Outside, Claude Code under its shell: `a quit at the prompt (!exit) while its background subagent runs (!spawn
    scout): no row` (the hooks' turn-stop was heard).
  - `No daemon log line holds a session id, a transcript path or an agent id from these cases.`
- [ ] **Step 2: Run, expect fail** — `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/dialStopped.e2e.ts`
  on the branch before the fake engine change → the Ctrl-C case FAILS (the engine never exits).
- [ ] **Step 3: Implement** the fake engine's Ctrl-C twice.
- [ ] **Step 4: Run, expect pass** — the Step 2 command; then the e2e files that press Ctrl-C, which the change could
  touch: `e2e/agentKeys.e2e.ts e2e/agentMessagesAccount.e2e.ts e2e/hookStatus.e2e.ts e2e/input-safety.e2e.ts e2e/tuiShell.e2e.ts e2e/turns.e2e.ts`.
- [ ] **Step 5: Commit** — red, then `End to end: a stop mid-turn rings once in a pane and outside, and the quits ring nothing (#5545)`.

---

## Verification

**End-to-end checks**

1. **`cli/e2e/dialStopped.e2e.ts` on Linux.** PR CI's `linux-e2e` runs it (a PR's own e2e files). Setup: the e2e
   harness's isolated daemon (throwaway home and data folder, a private tmux server, no account), fake Claude Code
   and Codex engines in Harness panes and as hooked processes in a pseudo-terminal tab under an interactive shell, a
   fake dial that says `needs: "v1"` beside an older round dial. Seen: each SIGKILL mid-turn, and a SIGTERM in a pane,
   gives one row "Stopped mid-turn" and one ring on the needs dial, one `turn.error` on the older one, and its count; a
   tap opens the place and closes the row; Ctrl-C twice, a closed pane or tab, a quit at the prompt (also while a
   background subagent runs), and a kill while the turn's end is held for its Stop give nothing.
2. **The full CLI end-to-end suite, once, on the final head:** Actions → CLI end to end → Run workflow on the branch
   (`.github/workflows/cli-e2e.yml`, ten Linux shards and the macOS job). The change moves flows other files test:
   the core's retain (`ends`, `hookStatus`, `subagents`, `turns`), the needs rows (`dialNeeds`), the observed tick
   (`deviceStopLook`, `deviceCodex`, `deviceNotify`), and the fake engine's Ctrl-C (the six files in Task 11 Step 4).
3. **The dial check on macOS:** the same file on the MacbookPro, locally:
   `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/dialStopped.e2e.ts`. Fake engines
   only, throwaway homes, no real Codex (another builder's climb runs there), no account. Seen: as check 1, on macOS's
   process table (`ps` with `lstart`), which the place walk reads.
4. **Windows: no end-to-end check.** The place walk is a pure function over the table `listProcesses` already reads on
   Windows with `ppid` and `args` (as `codexServed.ts` reads it there), held by Task 2's Windows-shaped tables
   (`cmd.exe /d /s /c codex.cmd`, `node codex.js`, start markers); the pane path is the core's and the devices', the
   same on every platform. No e2e harness runs a hooked outside agent on Windows (`outsideAgent.ts` uses a Python
   pty). Found, not done: a Windows outside-agent harness (ConPTY tab) for `windows.yml`.
5. **What PR CI does not run, in this branch's area:** `test:core` (below); the full e2e suite (check 2). No serial,
   PTY, login-shell, guest, Desktop, device-app or Codex hook trust area is touched.

None of these needs the user, a real dial, a real account or production.

**Local gates** (`python3 scripts/local-checks.py --list <the branch's paths>` names one):

- `cli-core`: `cd cli && npm run test:core`, on macOS. It covers `lib/retainExitedSession.ts`, `backendSocket.ts`,
  `core/agents/discovery.ts` and `services/devices.ts` (100% per file; the baselines only shrink). Its receipts go in
  the PR body, with the core review the core change needs.

**The PR body** names the platforms (macOS, Linux, Windows), the core review, the `test:core` receipts, the e2e
evidence, and that the backend deploys before the CLI release that sends `dial_stopped_*`.

## Open questions

None.
