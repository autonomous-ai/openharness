# The core's restart into a home (#5661, part 1): Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): each task's failing test is
> committed alone first, then the code that makes it pass. Steps use checkbox (`- [ ]`) syntax.

**Goal:** `agent_restart` can bring an agent back in another home of its engine, with the same conversation, or leave it
running where it was.

**Architecture:** one new file, `core/agents/restartHome.ts`, runs a restart that names a home: the slow steps, then a
hold of at most 85 s with one durable record before the stop, a try in the new home and one in the old. Today's restart
hands over to it and is otherwise untouched. The row learns the home when the engine is published. If the core stopped
in between, the engine's first hook settles it.

**Tech Stack:** TypeScript (Node 24, vitest 4), `e2e/harness/` with `fakeEngine.mjs`.

**Spec:** [2026-12-18-account-switch-design.md](2026-12-18-account-switch-design.md), "The core's part", "Claude Code's
account screen", "The switch" step 5 and the cases the core owns; and Builder07's two reviews (comments 7830774992 and
7830911214). Paths are under `cli/`.

## Global Constraints

- **Commands** run from `cli/` with the managed Node (24.22.3) first on PATH. A spec: `npx
  vitest run <file>`. An e2e: `npx vitest run --config vitest.e2e.config.ts <file>`.
- **A restart without `home` does not change:** same order, same writes, same answers. No existing expectation in
  `restart.spec.ts`, `restartAgent.spec.ts`, `swap.spec.ts` or `launchRequests.golden.spec.ts` is edited. One that must
  be is a finding, reported before it is touched.
- **Nothing about accounts, limits or switching** in a name, a comment, a log line or an answer. The core knows homes.
  The one exception is the name of Claude Code's own variable, in its launch entry.
- **Two lines join `architecture.coreFiles.txt`:** `core/agents/restartHome.ts` (a restart every client can ask for; in
  its own file so `restart.ts` stays as it is) and `lib/codexHomes.ts` (a launch asks which Codex homes are listed, as
  `lib/claudeHomes.ts` answers for Claude Code). Not one more.
- **Every core file is at 100% coverage** in `npm run test:core`. A new spec of a core file is listed by `npx tsx
  scripts/gen-core-specs.ts`.
- **Values:** 85 s of hold at most, under the gate's 90 s; a tool's feature name `restart-home`; `transcriptBytes` is a
  safe integer, 0 or more.
- **No process's environment is read.** No path, home or session text in a log: a step's name, `sid(agentId)` and ms.
- **Tests:** fakes and throwaway homes only, never the developer's `~/.claude`, `~/.codex`, daemon or tmux.

## Review Focus

What the spec does not name and is most likely to bite a person. Each is a test in the task named.

1. **A `/clear` on the new account, then back to the first one:** Claude Code's screen shows neither way (18, 22).
2. **An agent the guard holds,** asked for a home: refused, never started in its old home as if that were the answer
   (12).
3. **The engine starts but the registry cannot be written:** the engine keeps running, held input reaches it, and its
   next hook settles the row (3, 11).
4. **Stop pressed during the hold:** the agent stops, what was typed goes back, and no engine starts after it (11, 18).
5. **The new home on a drive whose computer does not answer** (Windows): refused in 2 s, the core not held for 43 s
   (10).

## What the wire says

`agent_restart`, asked with any of these fields beside `agentId`:

| Field | Type | Meaning |
|---|---|---|
| `home` | string or `null` | Where to go: a home of the agent's engine as its list spells it; `null` is the machine's default. Absent: today's restart |
| `sessionId` | string, required with `home` | The conversation that was copied |
| `transcriptBytes` | integer ≥ 0, required with `home` | The transcript's size as it was copied |
| `endBackground` | a count from 1, optional | That many running background commands may end; with more, the restart is refused |
| `creationId` | as today | The receipt's fingerprint gains the four fields above, only when `home` is there |

Nothing is closed by any of these:

| Answer | When |
|---|---|
| `INVALID_HOME` | Malformed, not absolute, not listed for who asks, the home it already runs in, on a computer that doesn't answer, with `launchArgs`, or on `agent_resume` |
| `HOME_UNSUPPORTED` | Not Claude Code or Codex, no conversation, a grid, a held launch, a launch whose own settings choose the home, or a transcript outside the home's sessions folder |
| `CONVERSATION_NOT_COPIED` | The new home has no file at the transcript's place, or one of another size |
| `AGENT_CHANGED` | Another session or size inside the hold, the harness changed or stopped, or the home of an earlier restart is not settled yet |
| `SESSION_NOT_IDLE` with `reason` | `working`, `needs_input`, `draft`, `unknown`, `background` (a command runs), `used` (input or a pane opened in the hold, or input already on its way as it began) |
| `RESTART_FAILED`, `reason: 'old_home'` | The record could not be written, what an older release saved of it could not be moved, or nothing of the old engine could be stopped: it runs on |
| Today's codes | `AGENT_NOT_FOUND`, `AGENT_BUSY`, `NATIVE_LAUNCH_HELD`, `GUEST_NOT_ALLOWED`, … as they are |

After the stop:

| End | Without `creationId` | With it, and by `agent_create_status` |
|---|---|---|
| The new home runs | `{ agent, resumed: true }`: the frame has `sessionId` and `claudeHome` (`null`: the default) or `codexHome` (a path, the default's too) | `{ state: 'created', agent, resumed: true }` |
| The old home runs | `RESTART_FAILED`, `reason: 'old_home'` | `{ state: 'failed', failure: { code: 'RESTART_FAILED', reason: 'old_home' } }` |
| None runs | `RESTART_FAILED`, `reason: 'none'` | `{ state: 'unconfirmed', reason: 'none' }` |
| Not known (the registry could not be written, or the old engine was told to stop and is not seen to leave) | `RESTART_FAILED`, no reason | `{ state: 'unconfirmed' }`, also what any receipt says after the core itself restarted: the row then tells the home |

At connect, `connected.payload.features` for a tool gains `restart-home` (`LOCAL_TOOL_FEATURES`, `localWsServer.ts`).
`agent_create` from anyone but the owner's app refuses a `codexHome` that is not listed with `INVALID_CODEX_HOME`, as
`claudeHome` is refused today.

## The order of a restart into a home

| Step | Held | Bound | What it does |
|---|---|---|---|
| Slow steps | no | their own | Who may send it; old home's launch; new home's launch: native inspection, the copy looked for, trust, hooks, connections; what an older release saved of it takes the key without its home |
| Look | yes | 5 s | Input already on its way, activity, background commands, the session id, the size of the row's own transcript |
| Record | yes | 5 s | One durable write before the stop |
| Stop | yes | 10 s | The old engine, from the process the row had before the record. Not confirmed: one look more, 5 s |
| First try | yes | 30 s | Prepare, respawn (15 s, `PANE_START_TIMEOUT_MS`), look (8 s and a settle), publish |
| Second record | yes | 5 s | The old home's launch token; the pending home goes |
| Second try | yes | 30 s | The same in the old home |

5 + 5 + 10 + 30 + 5 + 30 = 85 s. From the hold to the first thing that ends any part of the engine, four things are
asked synchronously and together: the gate untouched, no input under way, `idleCurrent` (latched: once false, false for
good), and the transcript's size still `transcriptBytes`. After it, only ownership and the step's deadline count. The
size is not looked at again: an engine adds lines as it exits.

**Input under way** is what passed the gate before the hold, which the gate doesn't count: a message being typed, or
typed and not taken yet, a cancel's key, a control, a client's keys, a stream's write. Each owner answers for its own.

**A stop not confirmed.** An old engine no signal reached, and alive, is on its row again: `old_home`. One that was
signalled is waited for, within the look: gone, the restart goes on if the hold is not past 20 s, so that both tries
still fit in the 85 s; later, none runs (25 s, and a look of 5 s at the pane). Still there, or nobody can say: not
known. It is given nothing that waits, and no engine is started beside it.

**The gate** stays the one `moveGate` of `core/main.ts`. It reaches the restart as a dependency, as the host move's
does.

## The record, and every state a core can stop in

Before the stop, in one durable write: `launch: { state: 'starting', nativeToken: <new launch>, home: { home,
transcriptPath, conversationHome? } }`, `processIdentity: null`, `resumeOnly: true`. The row's own home and path stay. A
null process is what makes the rest settle with today's code: a late hook of the old engine no longer matches the row,
the new engine is found by its pane, and the agent keeps its id. `resumeOnly` keeps every later path from starting a
fresh conversation.

| The core stopped | What is there | What settles it |
|---|---|---|
| Before the record | The old engine | Nothing to settle |
| After it, before the stop | The old engine | Restore records its process; its first hook names the old home, and the pending home goes |
| After the stop | A pane with no engine | Restore ends the row as stopped, never fresh; resumed, it opens in the old home |
| After the respawn, held by the guard | The guard's shell | Restore starts it again, in the row's home: the old one |
| The new engine up, not published | One engine | Found by its pane; its first hook names the new home: home and path change together |
| Published, no hook yet | The row is right | Nothing |
| After the second record | The old home named as the pending one, with no process on the row, so a late hook of the first try matches none | As after the first record, in the old home |
| None came back | A stopped harness | Resumed as any other |
| A hook while the daemon is down | The offline hook | Same rule, `hook/notify.mjs` (tmux only; elsewhere the next hook) |
| The computer restarted first | No pane | Stopped, opens in the old home: a turn in the new one would have sent a hook |
| A hand-over for an update | The old core finishing | One not past its stop cancels itself; the others get the move's 20 s, then their input is refused |

A row settled this way stays `resumeOnly`, as any agent resumed once. One published normally gets back what it had.

**When neither try brings an engine:** the pane proves the engine gone (`gone`, dead, or its exit code known): the row
ends as stopped through `retainExitedSession`, and can be resumed. A pane that cannot say: the record stays `starting`,
so no second engine is started beside a late one; Stop, then Resume, is the way on.

## Who reads a row's home

From a search of `codexHome`, `claudeHome` and the two variables. In the core 59 files name a home, 42 of them a row's.

**Changes in the core:**

| File | Why | Task |
|---|---|---|
| `lib/registry.ts` | Keeps the mark and the pending home, settles them, and never fills a home while one is pending | 1, 2, 3 |
| `lib/engineHomes.ts` | Says which of two homes holds a transcript | 1 |
| `lib/agentFrame.ts` | Leaves the pending home out of what clients see | 1 |
| `engines/nativeLaunch.ts`, `engines/claude/launch.ts`, `lib/engineLaunch.ts` | Build the launch of a moved conversation | 5 |
| `core/agents/launches.ts`, `backendSocket.ts` | Take the request, hold a tool to the list | 8, 12 |
| `core/agents/swap.ts`, `restart.ts`, `main.ts` | Run and wire it | 9, 11, 12 |
| `lib/sessionCheckpoint.ts` | Its key drops the home | 13 |
| `core/agents/fork.ts`, `lib/createAgentPane.ts` | A fork carries the mark | 15 |
| `lib/sessionRepair.ts`, `core/agents/bind.ts`, `lib/captureResumeIdentity.ts` | Looking a session up by id must not find the old copy | 16 |

**Only reads in the core,** right once the row changes home and path together:

| Files | What they do with it |
|---|---|
| `lib/conversationIdentity`, `keepAbandonedConversation`, `purgeAgentService` | Key a conversation: the old copy stays one of its own |
| `core/agents/launchAuthority`, `newPane`, `externalResume`; `core/transcripts/readIdentity`; `lib/resumeAgentService`, `resumeStoppedAgent`, `restoreAgents`, `stopAgentService`, `handoffAuthority`, `runtimeProfileState` | Compare a row with itself: a change of home ends what began before it, as it should |
| `core/agents/discovery` | Fills a home through the registry, which refuses while one is pending |
| `core/agents/retarget`, `externalPreflight`; `lib/launchOverrides` | Build a launch from the row as it is |
| `lib/stoppedAgents` | Archives the row whole; compares a process's own record |
| `core/engines/liveSessions`, `readers`, `resumeRepairs`, `runtimeSessions`; `engines/facets/resumeRepair`; `engines/worker/liveProtocol`, `resumeRepairProtocol`, `runtimeProtocol` | Hand the home to a worker with the path |
| `core/handoffDependencies`, `handoffPublication`; `lib/handoffDiscovery`; `lib/agentUsageWire`, `sessionTitle` | Find the row's own file |

**Name a home of their own, not a row's:** `core/api`, `frameParts`, `main`'s wiring, `conversationQueries`,
`experimentQueries`, `wifiAgents`, `core/agents/create`, `hookServer`, `lib/claudeHomes`, `cloudAgents`,
`newAgentModel`, `terminalAgentDiscovery`, `engines/codex/discoveryContract`, `hookContract`,
`engines/kit/notifyHooks`, `processFacts`.

**Outside the core, what changes:** `hook/notify.mjs` (4), `lib/codexProfiles.ts` (8), `lib/sessionGitHistory.ts` and
`lib/agentTokenUsage.ts` (14).

**Outside the core, only reads:** `engines/codex/{live,subagent,transcript,nativeControl}`,
`engines/facets/{live,runtime,transcript}`, `engines/worker/{liveRequests,liveStreams,process}`,
`engines/{resumePreparation,resumeRepairs}` (the row's own file, asked again at the attach that follows a restart);
`engines/removeHooks` (every home a row names, so the new one too); `lib/{agentHandoff,harnessResources,
harnessTelemetry,worktreeDeletion}`, `services/{handoffProcess,sessionMigrate,workspaceFrames,workspacesProcess}`
(copies of the row's fields); Desktop's and the phone's `core/models.dart` and their readers (the frame's fields). The
rest (`cable/`, `devices/`, `deviceClaude/`, `lib/{claudeProfiles,codexRateLimits,oneshot,uninstall}`,
`services/{devices,models,usage}`, `engines/migrate/session`, `homeMove/rewriteInside`, `cli.ts`) name a folder of their
own or one they are given.

## Steps of every task

- [ ] 1. Write the test named under **Red**, with its assertions.
- [ ] 2. Run it alone. It fails for the reason given, not on an import it should have.
- [ ] 3. Commit the test. Write the **Code** with the signatures under **Produces**.
- [ ] 4. Run the test, then `npm run typecheck`. Both pass.
- [ ] 5. Commit the code. Every commit carries the brief's `Harness-Agent` trailer.

Tasks 18 and 19 prove what others built: one commit each. Every test is first seen failing with what it proves turned
off (the line under test commented out locally), and that output goes in the pull request.

## Tasks

### Task 1: The row's mark, the pending home, and which home holds a file

- **Files:** `src/lib/registry.ts`, `src/lib/engineHomes.ts`, `src/lib/agentFrame.ts`; `registry.homes.spec.ts`,
  `registry.persistence.spec.ts`, `engineHomes.spec.ts`, `agentFrame.spec.ts`.
- **Produces:**

```ts
// lib/registry.ts
export interface HomeFacts { home: string | null; transcriptPath: string; conversationHome?: string | null }
/** The home this Claude Code conversation belongs to, when it runs in another. `null`: the machine's default. Absent:
 *  it runs in its own. */
RegisteredSession.claudeConversationHome?: string | null
AgentLaunch: { state: 'starting'; nativeToken?: string; home?: HomeFacts } | { state: 'ready'; home?: HomeFacts } | …
/** The facts of [row] once it runs in [to]. The mark is kept from A to B to C, and gone back in A. */
export function homeFacts(row: RegisteredSession, to: string | null, transcriptPath: string): HomeFacts
// lib/engineHomes.ts
/** Which of [homes] holds [path]: a named home before the default. `undefined`: none. */
export function homeHolding(engine: AgentEngine, path: string, homes: readonly (string | null)[],
  platform?: NodeJS.Platform): string | null | undefined
/** [path]'s place under [from]'s sessions folder, under [to]'s; null when it is not under it. */
export function transcriptIn(path: string, from: string, to: string, platform?: NodeJS.Platform): string | null
```

- **Code:** `normalizedLaunch` keeps `home` for `starting` and `ready`, and drops a malformed one. Load and
  `strictPersistedRow` take `claudeConversationHome` as an absolute path or `null`. `register`'s rebuild names it, with
  a comment of one line, as its neighbours have. `shownLaunch` leaves `home` out.
- **Red:** a row saved and loaded keeps both · a malformed `home`, or a relative mark, is dropped and the row stays ·
  the frame of a row with a pending home has no `home` in its launch · `homeFacts`: default to B marks `null`, B to C
  keeps `null`, B to default drops it; Codex gets no mark · `homeHolding`: a file in named home A, asked with `[null,
  'A']`, is A though A is among the adopted homes; neither is `undefined`; on `win32` another case and `/` for `\` are
  the same folder; `A-2` is not under `A` · `transcriptIn` keeps a folder with spaces and Vietnamese letters, and is
  null for Codex's `archived_sessions`.
- **Depends on:** none. **Effort:** high.

### Task 2: The record before the stop, and the publication that settles it

- **Files:** `src/lib/registry.ts`; new `src/lib/registry.pendingHome.spec.ts`; `architecture.coreSpecs.txt`.
- **Consumes:** `HomeFacts`.
- **Produces:**

```ts
/** Durable before the old engine is stopped: the new launch's token, the pending home, no process, `resumeOnly`. */
beginHomeRestart(agentId: string, nativeToken: string, home: HomeFacts, authority?: RegistryAuthority):
  Promise<RegisteredSession | null>
/** The home this publication settles, with the path, the mark and `resumeOnly` as they are from then on. */
LaunchPublicationInput.home?: HomeFacts & { resumeOnly: boolean }
```

- **Code:** `beginHomeRestart` is `beginNativeDispatch`'s write with three fields more, and checks the launch did not
  change. `confirmLaunch` with `home` sets home, path, mark and `resumeOnly` in the one candidate it already writes,
  after `transcriptEvidence` of the path under that home. Without `home` it carries a pending one into `ready`.
- **Red:** the row on disk after `beginHomeRestart` has the token, the pending home, no process, `resumeOnly`, and its
  old home and path · a write that fails (`ENOSPC`) rejects, and row and disk are as they were · a row changed since is
  `RegistryOwnershipChanged` · a publication with `home` changes all four in one write (one `persist`), and none when
  the path is not valid under it · published with the old facts, the row is as before the record · without `home`, a
  pending one stays.
- **Depends on:** 1. **Effort:** xhigh (data, concurrency).

### Task 3: A home left pending is settled by the engine's own hook

- **Files:** `src/lib/registry.ts`; `registry.pendingHome.spec.ts`, `registry.binding.spec.ts`,
  `src/lib/restoreAgents.settle.spec.ts`, `src/core/agents/discovery.spec.ts`,
  `src/lib/terminalAgentReconciler.spec.ts`.
- **Consumes:** `homeHolding`, `homeFacts`.
- **Code:** in `register`, with a pending home: the announced transcript under it settles home, path and mark together;
  under the row's own drops it; under neither, or a Codex header naming another home than the path's, binds nothing and
  leaves it pending, with one log line. `openProcessAgent` and `setCodexHome` fill no home while one is pending;
  `openProcessAgent` keeps it through `ready`. A rotation whose hook source the engine declares as a new conversation
  (`startsNewConversation`, `engines/hooks.ts`) drops the mark; any other rotation keeps it.
- **Red:** Claude Code and Codex, each: first hook from the new home, then from the old · a hook with no verified
  process binds nothing · discovery that reads the new `CODEX_HOME` off the rollout first does not fill it, so home and
  path never disagree · no code path reads a process's environment (`architecture.environment.spec.ts` stays green) ·
  `/clear` on B drops the mark, `/branch` keeps it · a hook that settles the home while the restart's own publication
  waits: that publication is accepted, in both orders · a home spelled through a link, whose files Codex names by the
  real folder · restore, with the rows of the table above on disk: engine alive (one engine, same agent id), no engine
  (stopped, `RESUME_FAILED`, never a fresh launch), guard's shell (started again in the old home) · the pane's engine
  found by its route while the row has no process keeps its agent id.
- **Depends on:** 2. **Effort:** xhigh (concurrency).

### Task 4: The same, while the daemon is down

- **Files:** `hook/notify.mjs`, `src/hookNotify.spec.ts`.
- **Code:** no row matches the process: the row on this pane, same engine, same session id, no process and a pending
  home is the one. Then Task 3's rule, written in the hook's own words, as its other copies of the registry's are.
- **Red:** the row keeps its agent id and gets home, path and mark together · from the old home, the pending one goes ·
  another session id on that pane: as today · a row with no pending home: byte for byte as today.
- **Depends on:** 1. **Effort:** high.

### Task 5: Claude Code's account screen, one rule

- **Files:** `src/engines/claude/launch.ts`, `src/engines/facets/launch.ts`, `src/engines/nativeLaunch.ts`,
  `src/lib/engineLaunch.ts`; `nativeLaunch.claudeIdentity.spec.ts`, `engineLaunch.spec.ts`, `launches.spec.ts`.
- **Produces:**

```ts
EngineLaunch.movedConversation?: Readonly<Record<string, string>>   // { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }
NativeLaunchSource.claudeConversationHome?: string | null
NativeLaunch.readonly movedConversation?: Readonly<Record<string, string>>
```

- **Code:** set once in `inspectNativeLaunch`, beside the line that sets `CLAUDE_CONFIG_DIR`, when the source has the
  mark. A field of its own: `environment` takes absolute paths only, and stays in the pane after the launch. The launch
  script sets it on the engine's own run line, so the shell after the engine doesn't have it; `engineLaunchEnv` adds it
  on Windows, where there is no script, and the shell there gets the person's own value or an empty one, which Claude
  Code reads as off.
- **Red:** with the mark (`null` or a folder), the engine alone gets it from the script, in sh, bash, zsh and dash, and
  `engineLaunchEnv(…, 'win32')` has it · without the mark, neither, and `nativeLaunchCompatibility.golden.spec.ts` is
  unchanged · a Codex source with the field gets nothing · it is not in `environment`.
- **Depends on:** 1. **Effort:** high.

### Task 6: The gate gives input back, and a hand-over waits for a restart into a home

- **Files:** `src/lib/hostMove/gate.ts`, `src/lib/hostMove/mover.ts`, `src/lib/sessionInput.ts`,
  `src/lib/terminalStreamManager.ts`; `gate.spec.ts`, `mover.spec.ts`, `sessionInput.spec.ts`,
  `terminalStreamManager.spec.ts`.
- **Produces:**

```ts
MoveGate.enqueue(agentId, deliver, refuse?: (why: 'held' | 'stopped') => void): void
/** Nothing runs to read what waits: each is refused, then [agentId] is let go. It can be resumed at once. */
MoveGate.refuseQueued(agentId: string): Promise<void>
settleMovesForHandOver(o: { …; restarts?: { stop(): void; settled(): Promise<void> } }): Promise<void>
```

- **Code:** today's `refuse` holds an agent until the daemon restarts, which a resumable agent must not be. Words for
  `stopped`, in both files: `Not sent: this harness is not running.` The delivery state is `rejected`, its reason
  `stopped`.
- **Red:** two queued, `refuseQueued`: both refused in order with `stopped`, `refused(id)` is false, the next write goes
  through · one that arrives while they are refused is refused too · a stream's keystroke and a message each get the new
  words; a move's refusal keeps its own · a hand-over calls `restarts.stop()` first, waits for `settled()` within the
  same 20 s, then refuses what is left.
- **Depends on:** none. **Effort:** high.

### Task 7: Close's idle check, for one more caller

- **Files:** `src/core/agents/close.ts`, `close.spec.ts`.
- **Produces:**

```ts
export interface IdleCheck {
  activity(s: RegisteredSession): Promise<{ activity: CloseActivity; dialog: string | null }>
  current(s: RegisteredSession): boolean
  backgroundCommands(s: RegisteredSession): Promise<number | null>
}
createAgentClosing(…): { closeAgentService; cleanupPreview; idle: IdleCheck }
```

- **Red:** `idle.activity` answers as `agent_close` with mode `inspect` for idle, working, a question and a draft, and
  `idle.current` goes false when a turn begins.
- **Depends on:** none. **Effort:** medium.

### Task 8: Which Codex homes are listed, and a tool held to them at a create

- **Files:** new `src/lib/codexHomes.ts`, `codexHomes.spec.ts`; `src/lib/codexProfiles.ts` and its importers;
  `src/core/agents/launches.ts`, `src/backendSocket.ts` (the asker says `ownerApp`), `src/core/main.ts`;
  `launches.spec.ts`, `launchRequests.golden.spec.ts` (cases added), `stateWrites.guard.spec.ts`,
  `architecture.coreFiles.txt`, `architecture.coreSpecs.txt`.
- **Produces:** `listedCodexHome(home: string): string | null`, the folder to launch; `LaunchRequestDeps.listedCodexHome`.
  Moved here: what the core reads of the list, `readLinkedCodexHomes`, and the folder check, `resolveCodexHome`. The
  linker's own readers of the list and a profile's name stay in `codexProfiles.ts`.
- **Code:** for anyone but the owner's app, what the check resolved is what is launched and saved: a link can be
  pointed elsewhere later. Listed is linked (`codex-profiles.json`) or the default. The list stores real paths, so only
  the home asked about is resolved, and no linked home on a dead volume is touched. A network or device home is not
  listed. The shell files' discovery stays outside the core.
- **Red:** linked, by its real path and through a link to it · the default · not linked · a list another account can
  write lists nothing · `agent_create` with an unlisted `codexHome`: a tool gets `INVALID_CODEX_HOME` and nothing
  starts, the owner's app starts it as today · `architecture.spec.ts` still finds neither `codexProfiles.ts` nor
  `codexProfileDiscovery.ts` in the core.
- **Depends on:** none. **Effort:** high.

### Task 9: A pane swap into another row's home

- **Files:** `src/core/agents/swap.ts`, `swap.spec.ts`.
- **Produces:** a last, optional parameter of `paneSwapDeps`:

```ts
into?: {
  /** The process to stop: the record before the stop leaves none on the row. */
  process: ProcessIdentity | null
  /** The row as it is in the home this launch goes to: its history is prepared and its size marks the new engine. */
  row: RegisteredSession
  /** Told once, right before anything of the old engine ends (its server's hold on the conversation included). */
  stopping: () => void
  /** Told of each signal that went out to the old engine: it can leave at any moment from then on. */
  signalled: () => void
}
```

- **Code:** with `into`, `terminate` signals `into.process` after the synchronous ownership check; `prepareResume` reads
  `into.row`; `relaunching` notes `transcriptSize(into.row.transcriptPath)` for Claude Code and Codex too, as a resume
  does, since the attach that follows reads another file.
- **Red:** the recorded process is signalled though the row has none · `stopping` comes before `stopNative` and once ·
  ownership lost before it: `not-ours`, nothing signalled · no process: `gone` · without `into`, every existing case.
- **Depends on:** none. **Effort:** high.

### Task 10: The slow steps

- **Files:** new `src/core/agents/restartHome.ts`, `restartHome.spec.ts`, `restartHome.trust.spec.ts`;
  `architecture.coreFiles.txt`, `architecture.coreSpecs.txt`.
- **Consumes:** `homeFacts`, `transcriptIn`, `movedConversation`; `relaunchOverrides`, `downgradedPermission`,
  `folderTrust`, `ConnectorsPort['syncProfileHome']`, `folderNotAnswering`, `transcriptSize` as they are.
- **Produces:**

```ts
export interface HomeAsk { home: string | null; sessionId: string; transcriptBytes: number; endBackground?: number }
export function parseHomeAsk(payload: Record<string, unknown>):
  { state: 'absent' } | { state: 'ok'; ask: HomeAsk } | { state: 'invalid'; detail: string }
interface HomeLaunch { row: RegisteredSession; facts: HomeFacts; overrides: LaunchOverrides
  permission: Awaited<ReturnType<LaunchHelpers['downgradedPermission']>> }
/** Nothing is held and nothing closed. */
export function prepareHomeRestart(deps, session, ask, current): Promise<
  { ok: true; into: HomeLaunch; back: HomeLaunch } | Extract<RestartAgentReply, { ok: false }>>
```

- **Code, in this order:** the folder of the new home answers (`folderNotAnswering`) · the old home's launch, from the
  row · the new home's, from the row with its home, path and mark changed: native inspection; the home it really runs in
  (`nativeHookLocations(native.environment)`), compared with the old launch's, since a Codex row made by Harness names
  its home even when it is the default; the copy stands there with `transcriptBytes`; trust; `relaunchOverrides`, which
  writes the hooks (`native.prepareHooks`, or `installCodexHooks` with no native launch) and, if the launch's own
  settings name another home, is `HOME_UNSUPPORTED`; connections, `syncProfileHome(engine, home)`, unless `home` is
  `null`. This is `create.ts`'s order. The facts of a Codex row name its home, the default's too, as a create's do;
  Claude Code's default stays `null`. The writes to `.claude.json` follow one another, never at once. `overrides`
  gain `clearPaneEnv`: the home variables this launch does not set and, for a launch without the mark, the account
  screen's, so a pane on a pty host drops what it was created with.
- **Trust:** only when the old home trusts the folder, and the trust alone. A create also answers the question about MCP
  servers found above the folder, by turning them off in the project; here that would take one approved in the old home
  from every account.
- **Red:**
  - each refusal of the first table, in a throwaway home where nothing was then written;
  - `into.overrides` carries the new home and, for Claude Code, the variable; `back.overrides` the old home;
  - hooks, Claude Code and Codex: the new home has Harness's before the launch is returned; not confirmed is
    `NATIVE_LAUNCH_HELD`;
  - connections, Claude Code and Codex: asked once with the engine and the home, after the hooks and before the launch
    is returned · through `createConnectorsLink` with a service that never answers (fake timers): after 5 s the launch
    is returned, and the gate was never held · the machine's default home, both engines: not asked, as its entries are
    kept by every connection change;
  - trust (`restartHome.trust.spec.ts`, real files): trusted in the old home, it is in the new `.claude.json`, whose
    other keys are the same bytes · not trusted: the file is not written · Codex's `config.toml` the same · on `win32`
    another case of the folder is the same folder;
  - a home whose computer does not answer: refused within the folder check's 2 s, with no synchronous call on it;
  - a harness from the Store whose own launch sets `CODEX_HOME`: `HOME_UNSUPPORTED`; one that does not: goes on.
- **Depends on:** 1, 5. **Effort:** high.

### Task 11: The hold, the two tries and what each end leaves

- **Files:** `src/core/agents/restartHome.ts`, `restartHome.spec.ts`; `src/core/agents/restart.ts` (the fields
  `commitRelaunchedEngine` passes on gain `home`); `src/lib/hostMove/moveAgent.ts` (`bounded` exported).
- **Consumes:** Tasks 2, 6, 7, 9, 10; `restartAgent`, `commitRelaunchedEngine`, `registry.beginNativeDispatch`,
  `retainExitedSession`, `attachSession`.
- **Produces:**

```ts
export const HOME_RESTART_MS = { look: 5_000, record: 5_000, stop: 10_000, start: 30_000 } as const
export function createHomeRestart(deps: HomeRestartDeps): {
  run(session: RegisteredSession, place: RestartTarget, ask: HomeAsk, operation: () => boolean): Promise<RestartAgentReply>
  stop(): void
  settled(): Promise<void>
}
```

- **Code:** as the two tables above say. Both tries are `restartAgent` with `resumeOnly: true`, and each publishes its
  own launch's facts (`confirmLaunch`'s `home`) with the `resumeOnly` the row had. A launch the guard holds
  in the new home is a try that failed; in the old home the row is marked as today (`guardHold`, `startAgain`).
  Cancelled before the stop: the old process and the old facts are published again (`confirmLaunch` with `home`),
  guarded by the record alone, so a cancelled job still undoes its own write. A stop not confirmed: as
  "A stop not confirmed" above says. After a publication `attachSession(row)` moves the tail to the new file.
  The gate: `release` when an engine is proven in the pane or nothing was stopped; `refuseQueued` otherwise. Every exit
  ends the hold (`finally`).
- **Red:**
  - the numbers: `look + record + stop + start + record + start` is 85 s, under `HOLD_WAIT_MS`; with fake timers and
    every step at its bound, the hold ends in 85 s;
  - the order, from one list of calls: hold, look, record on disk, stop, respawn, publish, attach, release;
  - Claude Code and Codex: the row's home, path and mark after it; `resumeOnly` as it was; the same agent id;
  - each reason of `SESSION_NOT_IDLE`; an unknown background count does not refuse; `endBackground` lets as many end; a
    turn that begins and ends between the look and the stop still refuses (the latch);
  - another session id, a byte more in the transcript: `AGENT_CHANGED`; in all of these nothing was signalled, the row
    is as before, and what was queued reached the old engine once;
  - lines the old engine adds as it exits do not refuse;
  - no engine in the new home: the old home's argv and environment, without the variable when it is the conversation's
    own; `RESTART_FAILED`, `old_home`; queued input delivered once to it;
  - none: queued input refused once with the words of Task 6, the row ends as stopped and a resume opens it, never a
    fresh argv in any call; a pane that cannot say leaves the record `starting`;
  - the record cannot be written: refused, nothing stopped · the publication cannot: the engine stays, queued input
    reaches it, no reason in the answer;
  - Stop during each step: no respawn after it, queued input refused;
  - `stop()` before the old engine's stop cancels it; after, `settled()` waits.
- **Depends on:** 2, 6, 7, 9, 10. **Effort:** xhigh (concurrency).

### Task 12: The request and its answers

- **Files:** `src/core/agents/restart.ts`, `src/core/agents/launches.ts`, `src/lib/agentCreationReceipt.ts`,
  `src/localWsServer.ts`, `src/core/main.ts`; `restart.spec.ts`, `launches.spec.ts`, `agentCreationReceipt.spec.ts`,
  `localWsServer.spec.ts`, `startupOrder.spec.ts` if the wiring moves it.
- **Consumes:** `parseHomeAsk`, `createHomeRestart`, `listedCodexHome`, `claudeHomeListed`.
- **Produces:** `RestartAgent = (agentId, launchArgs?, ask?: HomeAsk) => …`; `{ state: 'unconfirmed'; reason?: 'none'
  }`.
- **Code:** the handler keeps its own refusals and hands over where today's path would inspect the engine. A held agent
  with an ask is refused before `restartHeld`, which would start it in its old home. The ask is part of
  `restartJobs.run`'s variant. Owner's app: today's rule for a folder (Claude Code listed, Codex any absolute path).
  Anyone else: listed, both engines.
- **Red:** every row of "What the wire says", with and without `creationId` · the same `creationId` twice, and
  `agent_create_status`: one launch, one end · the same id with another home: `CREATION_CONFLICT` · two asks at once for
  two homes: the second is `AGENT_BUSY` · an unlisted folder, both engines: the tool is refused, nothing is closed · a
  guest's harness: refused as today · a held agent: `HOME_UNSUPPORTED` and not started · a tool's `connected` frame has
  `restart-home`, a window's has no `features` · **without `home`:** the calls `relaunch` and the handler make, and
  `creationFingerprint`'s input, are the same as before (golden), and the gate and `beginHomeRestart` are never called.
- **Depends on:** 8, 11. **Effort:** high.

### Task 13: The checkpoint's key drops the home

- **Files:** `src/lib/sessionCheckpoint.ts`, `sessionCheckpoint.spec.ts`.
- **Code:** the key is `[agentId, engine, null, sessionId]`, the one a row with no `codexHome` has today. A save that
  finds one under the key with the row's home moves it to its own first. So does a restart into another home, before it
  holds anything (`dropHome`, the conversations the row had before too): a purge looks under the row's own keys alone, and
  one an older release wrote under a home the row has left would be found by nothing. The folder is never read whole: at
  3,000 checkpoints that held the core over a second.
- **Red:** saved on A, moved to B, saved again: one checkpoint · written by today's release on A, the row now on B: a
  purge leaves no file, and another agent's stays · a Claude Code row's key is today's, byte for byte ·
  `conversationIdentity.ts` still tells two homes apart.
- **Depends on:** none. **Effort:** high (data).

### Task 14: Git history and token usage find a moved conversation

- **Files:** `src/lib/sessionGitHistory.ts`, `src/lib/agentTokenUsage.ts`, their specs. Outside the core.
- **Code:** the keys have `''` where the home was, so Git history's key changes only for a Codex row with a home (Claude
  Code's never had one). Usage's drops the transcript's path too. A new key with no file: today's key, from the row as
  it is, is looked for once, and what is found is written under the new one at once, so it is there before the row
  moves. Usage read from a copied file starts over by itself, as its file id differs, and keeps what it keeps today
  across a rewrite.
- **Red:** for both, written by today's release on A, read on A, then on B: the same branches, pull requests and totals,
  and the totals are not counted twice · read again: no look under the old key · a fork keeps its own entry · a Codex
  row first read after its move: the counts come from the copied file, with no error.
- **Depends on:** none. **Effort:** high (data).

### Task 15: Dropped

A fork carried the mark. With the variable in every launch (22) there is none to carry.

### Task 16: Looking a session up by id finds the copy that runs

- **Files:** `src/lib/sessionRepair.ts`, `src/core/agents/bind.ts`, `src/lib/captureResumeIdentity.ts`, their specs.
- **Produces:** `findResumedTranscript(engine, id, { codexHome?, cwd?, claudeHome?: string | null })`: given
  `claudeHome`, that home alone is searched.
- **Code:** a caller with a row whose home it knows passes it, Claude Code's as Codex's today. With none known, a file
  under two homes stays what it is now: unavailable, never a guess.
- **Red:** the same id in A and B, a row on B: B's, by `bind`'s repair and at a Stop · discovery of an unbound pane
  running `--resume <id>` with both copies there: no bind to the old home · Codex: the row's home alone, as today.
- **Depends on:** 1. **Effort:** high.

### Task 17: The fake engine

- **Files:** `e2e/harness/fakeEngine.mjs`, its spec.
- **Produces:** made-up homes' files that the other plan's 2.18 can extend: `<home>/fake-account.json` names who is
  signed in; a conversation begun there names it; a resume under another name draws the `ACCOUNT` screen it has, unless
  `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` · `<home>/refuse-resume` ends a resume at once, in both engines.
- **Red:** each, by running the script directly; with neither file, output is as today.
- **Depends on:** none. **Effort:** medium.

### Task 18: End to end, the restart

- **Files:** new `e2e/restartHome.e2e.ts`.
- **Tests,** Claude Code and Codex, as a tool over `LocalClient`, a home linked in the daemon's own list, the files
  copied by the test: A to B, one engine, the same pane, agent id and session id, a turn on B answered and seen by a
  window that was open all along · a message sent during the restart arrives once, on B · the account screen is not
  drawn on B, nor at its next restart, nor after the daemon restarts, nor in a fork; it is drawn for a session resumed
  by hand · B to A · `/clear` on B, then A: not drawn · a background command · a turn begun after the copy · a `/resume`
  of another conversation after the copy · text in the box: refused, and still there · B refuses the resume: back on A,
  `old_home`, the message delivered · both refuse: `none`, the message refused, then resumed · an unlisted folder at
  restart and at create · Stop during the hold · trust carried, so no question is drawn on B · both copies there and the
  daemon restarted: the row stays on B.
- **Depends on:** 3, 12, 15, 16, 17. **Effort:** high.

### Task 19: End to end, the core stopped in between

- **Files:** new `e2e/restartHomeCrash.e2e.ts`.
- **Tests,** both engines: the core killed (`SIGKILL`) once the registry's file shows the pending home · while the new
  engine is starting (`startDelayMs`) · after it is up and before its first hook (`firstHookDelayMs`) · the whole daemon
  killed there, so the hook finds none, then started. Each ends with one engine, one row with the same agent id whose
  home is where the engine runs, a turn answered, and no second conversation on disk. `agent_create_status` answers
  `unconfirmed`, and starts nothing.
- **Depends on:** 3, 4, 12, 17. **Effort:** high.

### Task 21: A teammate's message the gate refused waits (after 6)

- **Files:** `src/messages/mailbox.ts`, `src/cable/paneDelivery.ts`, `src/agentClient/commands.ts`, and their specs.
  None is a core file.
- **Code:** `held` and `stopped` say that nothing was typed, so the message goes back to wait for its agent. The dial
  and `harness reply` say that the agent is gone on `stopped`.
- **Red:** a message refused with each is delivered once when the agent takes input again · one refused after the paste
  is closed as today.
- **Depends on:** 6. **Effort:** high.

### Task 22: Claude Code's account screen never shows in an agent Harness starts

Ken's decision of 2026-12-18 (issuecomment-7832662302). It replaces the condition of Task 5 and all of Task 15. Where an
earlier task speaks of a row's mark, 23 takes it out.

- **Files:** `src/engines/claude/launch.ts` (the one place), `src/lib/engineLaunch.ts`,
  `src/lib/windows/engineStart.ts`, `src/engines/nativeLaunch.ts`, their specs and goldens; new
  `e2e/accountScreen.e2e.ts`.
- **Code:** a constant of Claude Code's launch contract, applied where every launch script and every Windows pane's
  environment is made. Nothing is passed along for it.
- **Red:** a new pane and a restarted one each resume a session of another account, and no account screen shows · every
  way Harness starts a Claude Code agent has the variable, the shell after it does not · other engines' scripts are the
  same bytes.
- **Depends on:** 5, 17. **Effort:** high.

### Task 23: The mark goes

- **Files:** `src/lib/registry.ts`, `hook/notify.mjs`, `src/core/agents/restartHome.ts` and their specs.
- **Code:** `claudeConversationHome` and `HomeFacts.conversationHome` go, with every rule that set, kept or dropped
  them. No release has written one, so nothing reads an old one.
- **Red:** none: the tests of those rules go with them, and the rest pass unchanged. One commit.
- **Depends on:** 3, 11, 22. **Effort:** medium.

### Task 20: Docs

- **Files:** `docs/cli.md`, "Automation": `agent_restart`'s four fields, its ends, and `restart-home`. One commit.
- **Depends on:** 12. **Effort:** medium.

## Order

| May start at once | Then | Longest chain |
|---|---|---|
| 1, 6, 7, 8, 9, 13, 14, 17 | 2, 4, 5, 16 after 1; 3 after 2; 10, 15 after 5; 11; 12; 18, 19, 20 | 1 → 5 → 10 → 11 → 12 → 18 (six) |

1, 2, 3 and 15 share `lib/registry.ts`; 8, 11 and 12 share `launches.ts`, `restart.ts` or `main.ts`: one builder each,
in this order.

## Windows and Linux

- **File handles.** The core renames, moves and removes no session file, so a handle an engine, an antivirus or the old
  engine still holds cannot stop it. The trust write is today's temp file and rename (`folderTrust`); the hooks'
  today's.
- **Paths** are compared without case and with either separator on Windows only (1, 10); a real path decides what is
  listed (8). A network or device home is refused before any call on it; a drive that does not answer is asked through
  the folder check (10).
- **No script there:** the variable goes with the pane's environment, and leaving a home takes its name out of what the
  pane was created with (5, 10). The pty host's respawn environment is not kept after the launch.
- **Background commands** cannot be counted for Claude Code on Windows, nor for Codex anywhere: unknown never refuses,
  as in close. The accounts service asks the person from what it can see.
- **No window, no new process** is added, and no timer.
- **Linux:** an engine that renames itself while it starts is published under its new name, by `waitForProcess` and
  `publishEngine` as today; 18 and 19 run there in PR CI.

## Compatibility, said in the pull request

- Every Claude Code agent Harness starts runs with `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` (Ken's decision, 2026-12-18):
  one constant in Claude Code's launch entry. There is no longer a warning when one organization's session goes on under
  another account.
- The list is tidiness, not a security boundary.
- A client sends `home` only to a core whose features name `restart-home`. An older core would ignore it.
- After a downgrade Claude Code's account screen shows again. A pending home an older release meets is dropped, and the
  row stays on the old home; its conversation is whole there.
- Not held: keys typed with `tmux attach`.
- Why each of the two new core files is there (Global Constraints).

## Where each requirement is proven

| From | Requirement | Task |
|---|---|---|
| Spec 1 | Owner's app as today; a tool only listed, both engines, at restart and at create; a guest refused | 8, 12, 18 |
| Spec 2 | Slow steps first; a budget under 90 s for both tries | 10, 11 |
| Spec 2 | Hooks and connections in the new home before the hold; both engines, no answer, the default home | 10 |
| Spec 3 | Held from the last look to the publication; touched before the stop, nothing changed; delivered at the end | 6, 11, 18 |
| Spec 4 | Close's check, revoked for good; background commands; `SESSION_NOT_IDLE` with the reason | 7, 11, 12 |
| Spec 5 | Session id and size as copied, checked in the hold | 11, 12 |
| Spec 6 | The record before the stop; home and path together; settled by the first hook; no process environment | 2, 3, 4, 19 |
| Spec 7 | Never fresh; the old home; `RESTART_FAILED` with which; none: refused, unconfirmed | 11, 12, 18 |
| Spec 8 | Trust only if the old home had it | 10, 18 |
| Spec | The account screen's variable, in every launch path, from one place | 22, 18 |
| Spec | Checkpoint, git history, usage | 13, 14 |
| Spec | Readers split; discovery by id | above, 16, 18 |
| Spec | The feature at connect; downgrade; `tmux attach` | 12; stated |
| Review 1 | One field, read by one launch entry; every path · both engines listed · held and idle throughout · commit on publication · checkpoint · trust test · downgrade said · readers · discovery | 5, 15 · 8 · 11 · 2 · 13 · 10 · stated · above · 16 |
| Review 2, 1 | Pending home on the launch record, settled by the hook | 2, 3, 4, 19 |
| Review 2, 2 | Id and size, size required, of the bytes copied | 11, 12 |
| Review 2, 3 | Both tries resume only; none running; input refused; receipt unconfirmed; budget; slow steps first | 6, 10, 11, 12 |
| Review 2, notes | Applied once in `inspectNativeLaunch` · the lister's line and why · close's own option · its own core review | 5 · 8 · 7, 11 · below |
| Case | Background commands running | 11, 18 |
| Case | A turn between the copy and the stop; a resume inside the engine after the copy | 11, 18 |
| Case | Unsent text: nothing closed | 11, 18 |
| Case | A message during the restart: once | 11, 18 |
| Case | The resume fails: old home, same conversation, the reason | 11, 18 |
| Case | Neither home brings it back: none runs, input refused, resumable | 11, 18 |
| Case | The core stops between the stop and the publication; the daemon restarts at each step | 3, 4, 19 |
| Case | Discovery finds the old copy by id | 16, 18 |
| Case | An unlisted folder at create or restart | 8, 12, 18 |
| Case | A home sent to an older core | 12 (the name; the client's half is the other plan's 2.12) |
| Case | The account screen: in no pane Harness starts; still for a Claude Code started by hand | 22, 18 |

## Verification

Fakes and throwaway homes only: `fakeEngine.mjs`, `IsolatedDaemon` (its own root, port and tmux server), `LocalClient`.
No real sign-in, no production backend, no developer's home. No check needs a person.

| Check | Where | What is seen |
|---|---|---|
| 18 and 19 | Linux: PR CI's `linux-e2e` runs the pull request's own e2e files. macOS: the Mac Studio, by hand | Green; one log of a restart with a step's name and ms, and no path |
| `enginehomes`, `restartIdentity`, `restartQueued`, `forks`, `heldLaunchRecovery`, `races`, `tmuxmoves`, `homeMove` | Mac Studio, by hand, on base and head | Green on both: a restart without `home` is as it was |
| The whole e2e suite | **Actions → CLI end to end → Run workflow**, once on the branch before merge | Green |
| Windows | PR CI's Windows specs run 1, 5, 8, 10. A restart into a home through the pty host, with a fake engine: a tester job on the Windows machine, as [windows-rules.md](../windows-rules.md) says | B runs, its environment has the variable; back on A it has neither the variable nor B's home |
| The hold, timed | Mac Studio, from the step lines of 18 | The numbers of a restart that works and of one that goes back, in the pull request |

**What PR CI does not run:** the coverage gates below (areas touched) and the full e2e suite (above). None of its other
rows: no serial, PTY, plugin hook, Desktop, device or phone file changes, and a guest's launch does not.

**Local gates,** from `python3 scripts/local-checks.py --list` on these paths, recorded in the pull request:

- `npm run test:core` (macOS)
- `npm run test:portability`

And, as [cli/AGENTS.md](../../cli/AGENTS.md) and what PR CI does not run ask for these files: `npm run test:resume` (the
resume and archive specs of 15), `npm run typecheck`, `npm test`.

**The core review.** The last step before merge: Builder07 reviews the core's lines, on the head that merges, against
this plan's tables, with the reason of each new core file and the hash of the core's line list. A change to a core file
after it goes back for another look.
