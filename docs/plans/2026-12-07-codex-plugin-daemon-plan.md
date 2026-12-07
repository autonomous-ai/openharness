# Codex plugin updates under Codex's managed daemon, and two measures. Implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing tests alone), then the code commit, then its docs commit where it has one. Every commit typechecks.
> Steps use checkbox (`- [ ]`) syntax.

**Goal:** Codex's managed daemon alone no longer holds a Codex home's plugin swap, while a live Codex session or a turn
the daemon runs with no client still does (i, first). Then one day flag per plugin state of each served Codex home (ii),
and the Claude Code and Codex asks split by why they got no nudge (iii).

**Architecture:** `devices/codexRunning.ts` answers one of three: a live Codex, the managed daemon alone, or none (Task
1). With the daemon alone, the Codex plugin setup (`cable/dialCodexPluginSetup.ts`) holds a due swap while the devices
list a Codex agent `working` whose last activity (the newer of its last hook and its transcript's last change) is
under 30 minutes old, and for the first 10 minutes after its creation at the devices' start; `cable/dialSetup.ts` and
`services/devices.ts` hand it the table's answer and the observed agents' ages (Task 2). The 17 names join both contracts (Task 3). `nudged()` counts the first reason an ask got
no (Task 4). Each pass tells the state it left each served home in, which the devices count as day flags (Task 5). The
backend's daily review shows both families (Task 6).

**Tech Stack:** TypeScript (Node 24), Vitest with injected clocks, fake `codex` runs and throwaway homes; Fastify and
MongoDB in `backend/`.

**Spec:** [2026-12-07-codex-plugin-daemon-design.md](2026-12-07-codex-plugin-daemon-design.md), approved by the
orchestrator, never edited. Builds on [2026-12-03-codex-plugin-trust-plan.md](2026-12-03-codex-plugin-trust-plan.md)
(#4728). The counts follow [2026-12-01-dial-stop-counts-plan.md](2026-12-01-dial-stop-counts-plan.md). Line numbers are
on `bcfe36cf8e`.

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. Which Codex runs: live, the daemon alone, or none; and the turns' ages | none | high |
| 2. The swap under the daemon alone: the turn hold, the start's grace, their lines, wired | 1 | xhigh |
| 3. The seventeen names | none | medium |
| 4. Why an ask got no nudge | 2 (the fix lands first), 3 | high |
| 5. The state each pass leaves a served Codex home in, as day flags | 2, 3 | xhigh |
| 6. The review | 3 | high |

The longest chain has three tasks: 1, 2, 4 (or 1, 2, 5). Tasks 1 and 3 start at once; 6 follows 3 alone. A required
dep of the setup reaches `dialSetup.ts`, `devices.ts` and the eval's `ATTACH` in the same commit, so each setup change
and its wiring are one task. Shared files: Tasks 1, 2 and 5 (`cable/dialSetup.ts`); Tasks 2 and 5
(`dialCodexPluginSetup.ts`, `dialSetup.spec.ts`, their specs, `lib/uninstall/dialPlugin.spec.ts`,
`evals/dial-skill/checks/setup.ts`); Tasks 2, 4 and 5 (`services/devices.ts`, `devices.spec.ts`, `cli/AGENTS.md`); Tasks
4 and 5 (`cable/dialUsage.ts`, its spec, `docs/product-measurement.md`). The fix (1-2) shares no file with Tasks 3 and
6; Tasks 4 and 5 wait for it.

## Global Constraints

- Base `bcfe36cf8e`, branch `fix/codex-plugin-update-daemon`. Run CLI commands from `cli/`, backend ones from
  `backend/`. The worktree has no `node_modules`: `npm ci` once in each (Node 24). Commit only through the tasks; never
  push, never `git stash`.
- Nothing under `cli/src/core/`. `cli/src/lib/processTable.ts` is not changed: `codexSharedServerProcess` there decides
  what Harness stops with a pane, which this task does not change, and the file is in windows-e2e's path list.
- The daemon is told only by its arguments: `app-server` with `--managed-daemon`, and `app-server daemon pid-update-loop`.
  Never by parents or environment. `--listen unix://` alone is not the daemon.
- `TURN_HOLD_MS = 30 * 60_000`, from the turn's last activity, never its start: the newer of the agent row's
  `lastActivityAt` and its transcript file's modification time, read by a stat at the turn check, at most 64 stats.
  `TURN_GRACE_MS = 10 * 60_000` after the devices start. Nothing new about B is kept in memory or on disk.
- Log lines, exact, each once per change of state, never each pass, with no name, path, pid or session:
  `[device] codex plugin · update waits · codex may run`, `[device] codex plugin · update waits · codex turn`,
  `[device] codex plugin · codex turn · hold ended · 30 min`, `[device] codex plugin · update applied`.
- The 17 names, exact: `dial_codex_plugin_<state>_installation_days` for `on_trusted`, `too_old`, `own_marketplace`,
  `update_waiting`, `not_trusted`, `absent`, `failed`; `dial_stop_<e>_no_nudge_<why>` for `<e>` in `claude`, `codex` and
  `<why>` in `no_dial`, `rang`, `present`, `clarify`, `cooldown`. No id, path, home, session, process or text in any
  count or log.
- `cli/src/lib/dialUsageContract.ts` and `backend/src/types/dialUsage.ts` stay byte-equal (`cp`, then
  `backend/src/types/dialUsage.test.ts`).
- No answer of `nudged()`, no `[device] nudge` tally word, no swap outcome, trust write or setup count changes but those
  named here.
- Tests never touch the real daemon (18473), `~/.harness`, `~/.claude`, `~/.codex`, a keychain or a real `codex` or
  `claude`; no fixed sleeps; never end Codex's app server on this Mac; end only pids you started, delete only what you
  made, by its exact name.
- Comments say why (`cli/AGENTS.md` rule 7). Commit messages end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Platforms: macOS, Linux, Windows. The unit tests run on all three in PR CI.
- The pull request says: release the backend first, then the CLI; the reviewer (harness-po) reads (ii) against
  `dial_skill_codex_installation_days`, not `dial_engine_codex_installation_days`; the numbers and Podman results of
  Verification; the known limit: a clientless turn that began before the devices restarted and runs past the 10-minute
  grace is not protected; the platforms.

## Review Focus

1. **A Codex session misread as the daemon.** A prompt that holds the daemon's words (`codex exec "why does app-server
   --managed-daemon hang"`), an app server on a unix socket with no `--managed-daemon`, or `codex app-server daemon stop`
   must stay `live`; the daemon in npm's, Linux's release binary and Windows' shapes must read `daemon`. Task 1's tables.
2. **The row of a clientless turn vanishing as its TUI quits.** The observed source drops a row whose pid is gone; B
   only works if a daemon-run turn's hooks name the daemon as caller. Task 2's devices test keeps a row working with the
   TUI's process gone; Verification 5c is the real proof.
3. **The wait's line flapping.** A TUI that opens and quits while a swap waits changes the reason: one line per change,
   none per pass, and `hold ended` once per release. Task 2, tests 4 and 7.
4. **A home the pass did not finish tells a state.** A pass held by Harness's own `codex` command, a home whose
   `config.toml` cannot be read, and the homes after an `end` set no flag; a home skipped after a stop gets that stop's
   state; two homes in two states set both. Task 5.
5. **The no-nudge counts and the yeses do not add up to the asks**, or the split changes an answer. Task 4's `stops()`
   helper checks that `dial_nudge_<e>` plus every `<e>_no_nudge_*` equals `<e>_ask` in every test, and each tally word
   stays as before.

## Decisions

The orchestrator (harness-pm, 2026-12-07), in the spec and the brief:

- (i) ships first and has priority; its tasks share no file with the measures where avoidable.
- The daemon is told by `--managed-daemon` (with `app-server`) and `app-server daemon pid-update-loop` alone.
- B: with only the daemon left, a Codex agent row `working` whose last activity is within 30 minutes holds the swap;
  a 10-minute grace after the devices start holds a daemon-only swap. The two new log lines. Nothing new kept.
- B's last activity: the newer of the row's `lastActivityAt` and its transcript file's modification time, read by a
  stat at the turn check, at most 64 stats, nothing stored. Known limit, named in the PR body: a clientless turn that
  began before the devices restarted and runs past the 10-minute grace is not protected.
- (ii): 7 flags, read against `dial_skill_codex_installation_days`. A trust write that fails for another reason than
  the folder differing sets `failed`; `not_trusted` only when the folder still differs after an add; a home while
  Codex is not wanted or not known sets no flag; a home whose folder is gone sets no flag.
- (ii) in `dailyDialReview`: no computed ratio. As the review shows other denominators, the
  `dial_skill_codex_installation_days` line shows beside the seven state counts; the reader divides.
- (iii): one code path for claude and codex, the reasons in the answer's own order in `nudged()`.
- Release order: backend, then CLI.

Left to the builder by the spec, decided here:

- **Where the turn's last activity is read.** `HostAgent.lastActivityAt`, which `cable/hosts/observed.ts` renews at
  every hook (1755), a compaction's `session-start` included, and when a waiting row's transcript grows (2623); and the
  row's transcript, through a new public `ObservedSource.transcriptMtime(agentId)` over the source's existing bounded
  stat (`stampBefore`, 2002: `STAMP_WAIT_MS`, one read per path at a time, no lookup of a Windows path that is neither
  on a drive nor on a share, as a hook can name any path). Codex sends the devices no hook per tool call
  (`engines/codex/hookContract.ts`), so `lastActivityAt` alone moves only at a prompt, a compaction or a permission
  prompt; the transcript grows with every step. `Entry.since` is not used (renewed only by `setState(…, 'working')`,
  2124, not exported).
- **The daemon's rule lives in `devices/codexRunning.ts`**, over `argvTokens` and `programName`, for every Codex program
  `engineProcessMatch` knows (npm's `codex.js`, Linux's `codex-<triple>`, `codex.exe`). It does not reuse
  `codexSharedServerProcess`, which reads only `codex` and `codex.js` and serves `lib/processTree.ts`.
- **The grace starts when the setup is created**, at the devices' start (`createDialSetup` in `startDevices`), on the
  setup's own clock (`deps.now`, monotonic). The ages are worked out in the devices on the wall clock that
  `lastActivityAt` uses, so the two clocks never meet.
- **Windows.** The table carries each process's arguments there (`pty/src/ps.rs` reads its command line); a row whose
  line could not be read has no arguments, is never the daemon, and counts as live. Windows keeps the new rule.
- **The states are decided where the pass decides a home** (Task 5's table) and told once a pass per distinct state.
  A home a pass does not decide again (within its hour, or nothing changed) tells the state it was last left in, so
  (ii) keeps one map in memory, home to state, bounded by the served homes and never written. B keeps nothing new: the
  wait's reason replaces the `saidWaits` flag (Task 2).
- **The review:** a section of its own for (ii), the skill's computer-days row first, then the states' rows; (iii) as
  rows beside the stops.
- **`cli/e2e/dialUsage.e2e.ts` is not changed.** Its one ask gets a yes, so no `no_nudge` name appears, and its check
  that no other `dial_stop_` name is sent still holds.
- **`docs/cli.md` 35** says a change waits while "no Codex runs", which becomes untrue: Task 2 corrects it.

---

### Task 1: which Codex runs: live, the daemon alone, or none; and the turns' ages

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/codexRunning.ts` (all 38 lines), `cli/src/cable/dialSetup.ts` (12, 84),
`cli/src/cable/hosts/observed.ts` (a public method beside `transcriptOf`, 1695). Test:
`cli/src/devices/codexRunning.spec.ts`, `cli/src/cable/hosts/observed.spec.ts` (beside the stalled read's, 563).

**Interfaces:** Produces, replacing `anyCodex` and `codexMayRun`:

```ts
/** What may run a Codex session on this computer: a Codex process ('live'); of Codex, only the TUIs' managed daemon,
 *  its app server and its supervisor ('daemon'); or no Codex ('none'). Harness's own commands and what runs under them
 *  are left out, as before. */
export type CodexRun = 'live' | 'daemon' | 'none'
export function codexRun(rows: readonly RunningProcess[], own: readonly number[]): CodexRun
/** codexRun over the machine's table: 'live' when the table is empty or rejects; [own] rejecting leaves nothing out. */
export async function readCodexRun(deps: { processes(): Promise<readonly RunningProcess[]>; own(): Promise<readonly number[]> }): Promise<CodexRun>
/** A row of the devices' agent list, as far as the turn hold reads it (cable/hosts/types.ts HostAgent). */
export interface TurnRow { id: string; engine: string; state: string; lastActivityAt: number }
/** The devices' agents as the turn hold reads them (cable/hosts/observed.ts ObservedSource). */
export interface TurnSource { list(): readonly TurnRow[]; transcriptMtime(agentId: string): Promise<number | null> }
/** At most this many transcripts are read a turn check (the spec's bound). */
export const TURN_STATS_MAX = 64
/** How long ago, in ms, each Codex agent [source] lists in state `working` was last active: the newer of its
 *  lastActivityAt and its transcript's modification time (the wall clock, as [now]). The first TURN_STATS_MAX such rows
 *  read their transcript, the rest go by lastActivityAt alone; a transcript none, missing, unreadable or rejecting goes
 *  by lastActivityAt. Nothing is kept. None for no source. */
export async function codexTurnAges(source: TurnSource | null, now: number): Promise<number[]>
```

In `cable/hosts/observed.ts`, `ObservedSource` gains:

```ts
/** The agent's transcript's last change (wall clock ms), by the same bounded read the turn pass uses (stampBefore,
 *  STAMP_WAIT_MS); none when no hook or scan named a transcript, the read lost or failed, or the path is one it does
 *  not look up. Read only at the Codex plugin's turn check (devices/codexRunning.ts codexTurnAges). */
transcriptMtime(agentId: string): Promise<number | null>
```

A Codex row (as today: `engineProcessMatch(row, 'codex', ownership).score > 0`, or `codex-acp`) is the daemon when its
`argvTokens(row.args)`, after the first token whose `programName` starts with `codex` (the program, or npm's `codex.js`)
and any `-c`/`--config` pairs, read `app-server` and then either `daemon pid-update-loop`, or `--managed-daemon` among
the next 8 tokens. `none` when no row is Codex, `daemon` when every Codex row is the daemon, else `live`.
`dialSetup.ts` keeps today's behavior until Task 2: `codexRuns: async () => await readCodexRun({ … }) !== 'none'`, so
the daemon still holds the swap.

- [ ] **Step 1: the failing tests**, rows as the spec's `row(pid, executable, args, extra)`; `DAEMON` is
  `codex app-server --listen unix:// --analytics-default-enabled --managed-daemon` (pid 30), `LOOP` is
  `codex app-server daemon pid-update-loop` (pid 31, DAEMON's ppid):
  - `the TUIs' managed daemon alone is the daemon, in each shape it runs as`: `it.each`, each row alone gives `'daemon'`:
    DAEMON; LOOP; `codex -c analytics.enabled=true app-server --listen unix:// --managed-daemon`; npm's
    `node /usr/local/lib/node_modules/@openai/codex/bin/codex.js app-server --listen unix:// --managed-daemon` and its
    `… codex.js app-server daemon pid-update-loop`; Linux's `codex-aarch64-u` /
    `/opt/codex/codex-aarch64-unknown-linux-musl app-server --listen unix:// --managed-daemon`; Windows'
    `C:\Users\p\AppData\Local\Programs\codex\codex.exe app-server --listen unix:// --managed-daemon`. And
    `codexRun([LOOP, DAEMON], [])` is `'daemon'`. Move `the managed daemon` out of `every Codex counts`.
  - `beside the daemon, every other Codex is live`: `it.each` over every row of `every Codex counts` but the daemon, plus
    `codex app-server --listen unix:///tmp/app.sock` (no `--managed-daemon`): `codexRun([LOOP, DAEMON, row], [])` is
    `'live'`.
  - `the daemon's words anywhere else are no daemon`: `codex exec "why does app-server --managed-daemon hang"`,
    `codex "app-server daemon pid-update-loop"` and `codex app-server daemon stop`, each alone, are `'live'`.
  - `under the daemon, a Codex is live and a tool command is no Codex`: `codex exec "fix it"` with ppid 30 beside LOOP and
    DAEMON is `'live'`; `bash -c "npm test"` with ppid 30 is `'daemon'`.
  - The existing tests read the new names: `true` is `'live'`, `false` is `'none'` (`own = [20]` with `OWN_ADD` is
    `'none'`; with LOOP and DAEMON beside it, `'daemon'`). `readCodexRun`: an empty or rejecting table is `'live'`; an
    `own` that rejects leaves nothing out.
  - `only Codex agents at work count, by how long ago they were last active`: `await codexTurnAges({ list: () => rows,
    transcriptMtime }, NOW)` over codex `working` at `NOW - 60_000`, codex `needs-you`, codex `idle`, codex `done`,
    claude `working` is `[60_000]`, `transcriptMtime` (a `vi.fn` answering `null`) called for the codex `working` row's
    id alone; `await codexTurnAges(null, NOW)` is `[]`.
  - `a working row whose last hook is 40 minutes old but whose transcript was written 1 minute ago still holds`: codex
    `working`, `lastActivityAt` `NOW - 40 * 60_000`, `transcriptMtime` `NOW - 60_000`: `[60_000]`; a transcript older
    than the hook (`NOW - 50 * 60_000`): `[40 * 60_000]`.
  - `a missing or unreadable transcript falls back to the last hook`: `transcriptMtime` answering `null`, and one that
    rejects: each `[40 * 60_000]`.
  - `at most 64 transcripts are read`: 70 codex `working` rows: 70 ages, `transcriptMtime` called 64 times.
  - `observed.spec.ts`, `the transcript's last change, by the bounded read`: a hook naming `transcriptPath` with a
    stamp in the rig's `stamps`: `transcriptMtime(id)` is that mtime; a row with no transcript: `null`, `fileStamp` not
    called; a read that never answers (fake timers, as 563): `null` once `STAMP_WAIT_MS` passes; `platform: 'win32'`
    and a path neither on a drive nor on a share: `null`, `fileStamp` not called.
- [ ] **Step 2: red.** `npx vitest run src/devices/codexRunning.spec.ts` and
  `npx vitest run src/cable/hosts/observed.spec.ts -t "transcript's last change"`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** Rewrite the header comment: the daemon outlives its last client with no idle exit
  (#4728: over 120 s, adopted by pid 1; 30 days on the reporting Mac), and with no client and no turn nothing in it
  fingerprints the folder, so it holds nothing by itself; a turn it runs is held through the devices (Task 2's setup).
  Say why not `codexServed.ts`'s `daemonArgs` (it takes `--listen unix://` alone, as it also reads parents) and not
  `codexSharedServerProcess` (it reads only `codex` and `codex.js`). Above `codexTurnAges`, say why the transcript is
  read: Codex sends the devices no hook per tool call, so a clientless turn's last hook can be its prompt, while its
  transcript grows with every step; the stat is bounded and kept nowhere.
- [ ] **Step 5: green**, Step 2's, `npx vitest run src/cable/dialSetup.spec.ts`, and `npm run typecheck`.
- [ ] **Step 6: commit.** `Codex plugin: tell the TUIs' managed daemon alone from a live Codex, by its arguments; a Codex turn's last activity includes its transcript`

### Task 2: the swap under the daemon alone: the turn hold, the start's grace, their lines, wired

**Effort:** xhigh. **Depends on:** 1.

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts` (header 19-24, deps 64-66, constants 86-90, state 135-143,
`swap` 345-366, `tell` 446-457, `pass` 470-479), `cli/src/cable/dialSetup.ts` (header 7-8, deps 23-37, 84),
`cli/src/services/devices.ts` (the `createDialSetup` call 911-940), `cli/evals/dial-skill/checks/setup.ts` (`ATTACH`
208-226), `cli/AGENTS.md` (81, the Codex plugin clause), `docs/cli.md` (35). Test:
`cli/src/cable/dialCodexPluginSetup.spec.ts`, `cli/src/cable/dialSetup.spec.ts`, `cli/src/services/devices.spec.ts`;
the deps of `cli/src/lib/uninstall/dialPlugin.spec.ts` (1493).

**Interfaces:** Consumes `CodexRun`, `readCodexRun`, `codexTurnAges` (Task 1). In `DialCodexPluginSetupDeps`:

```ts
/** Which Codex runs on this computer, Harness's own commands aside (devices/codexRunning.ts readCodexRun); 'live' when
 *  that cannot be told. Asked only while a home's swap is due, once a pass. */
codexRuns(): Promise<CodexRun>
/** How long ago, in ms, each Codex agent the devices list as working was last active, by its last hook or its
 *  transcript's last change (devices/codexRunning.ts codexTurnAges; at most 64 stats). Asked only when the daemon alone
 *  runs and the start's grace is over, once a pass. */
codexTurns(): Promise<readonly number[]>
```

Exports `TURN_HOLD_MS = 30 * 60_000` and `TURN_GRACE_MS = 10 * 60_000`; the setup notes `deps.now()` at its creation.
`DialSetupDeps` gains `codexTurns(): Promise<readonly number[]>` (the same words), passed through; `dialSetup.ts` gives
`codexRuns: () => readCodexRun({ … })` (Task 1's adapter goes). `devices.ts` gives `codexTurns: () =>
codexTurnAges(observed, wallClock())`: `observed` is declared later (1012), and the closure is first called at a pass,
after Orca's read (1064). `ATTACH` gives `codexTurns: async () => []`, as no devices run there.

A swap whose home has a stamp (an installed copy that is on and differs) decides by the pass's one `codexRuns()`:

| `codexRuns()` | Then | The swap |
| --- | --- | --- |
| `live` | | waits for `codex may run` |
| `daemon` | under `TURN_GRACE_MS` since the setup's creation; `codexTurns()` not asked | waits for `codex turn` |
| `daemon` | an age under `TURN_HOLD_MS` | waits for `codex turn` |
| `daemon` | ages, each `TURN_HOLD_MS` or more | runs; `hold ended · 30 min` when this home waited for `codex turn` |
| `daemon` | no age | runs |
| `none` | | runs |

A home with no copy, or one gone while on, is set up at once as today, with no table and no grace. The log follows one
state, the wait and its reason. The pass's one `codexRuns()` gives every waiting home the same reason, so `waits` stays
a set and `saidWaits` (139-140) becomes the reason said (`false`, `'may run'` or `'turn'`): nothing is kept per home. A
pass that leaves homes waiting says its reason's line when none was said or the reason changed. `hold ended · 30 min` is
said once, in the pass where the daemon alone runs, every age is `TURN_HOLD_MS` or more, and the reason said was
`'turn'`; `update applied` follows in that pass's `tell()`. The wait's end stays as it is.

- [ ] **Step 1: the failing tests.**
  - `dialCodexPluginSetup.spec.ts`. The rig's `running` becomes `'none'` and its 16 `state.running = true|false` read
    `'live'|'none'`; it gains `turns: [] as number[]` and `codexTurns: vi.fn(async () => state.turns)`. `WAITS` stays;
    `TURN_WAITS` and `HOLD_ENDED` are the two new lines. Daemon tests set `r.state.now += TURN_GRACE_MS` after `make`
    unless they test the grace. `changedLater` (492) gives the changed copy.
    1. `only the managed daemon and no Codex turn: the changed copy is added and trusted at once` (the spec's first):
       `running = 'daemon'`: the calls end `['--version', ADD]`, the records hold the new copy's hash, `r.logs` is `[]`.
    2. `a Codex turn last active 5 minutes ago holds the swap, said once as a codex turn`: `turns = [300_000]`, three
       passes: no `ADD`, the folder's `ino` unchanged, `r.logs` is `[TURN_WAITS]`. Then `turns = []`: `ADD` runs, and
       `r.logs` is `[TURN_WAITS, APPLIED]`.
    3. `a turn started 40 minutes ago and last active 1 minute ago still holds`: `turns = [60_000]`: no `ADD`.
    4. `a turn with no activity for 30 minutes releases the swap, said hold ended once`: waiting with
       `[TURN_HOLD_MS - 1]`, then `[TURN_HOLD_MS]` (31 minutes gives the same): `ADD` runs, and `r.logs` is
       `[TURN_WAITS, HOLD_ENDED, APPLIED]`.
    5. `within 10 minutes of the devices' start, the daemon alone and no turn known waits as a codex turn`: no
       `state.now` step, `turns = []`: no `ADD`, `codexTurns` not called, `r.logs` is `[TURN_WAITS]`; at
       `TURN_GRACE_MS - 1` still none; at `TURN_GRACE_MS`, `ADD` and `APPLIED`.
    6. `the grace holds no home where no Codex runs, and a live Codex waits as today`: within the grace, `'none'` adds
       at once; `'live'` waits with `[WAITS]`, `codexTurns` never called.
    7. `the wait's line follows its reason, once per change`: `'live'`, then `'daemon'` with `[60_000]`, then `'live'`,
       two passes each: `r.logs` is `[WAITS, TURN_WAITS, WAITS]`.
    8. `the turns are asked only for the daemon alone, past the grace, once a pass`: three homes whose copies differ,
       `'daemon'`: one `codexTurns` call a pass; with `'live'` or `'none'`, none.
    9. `the reporting Mac's case: a home recorded at 0.7.14 whose folder differs, with the daemon alone, is swapped and
       trusted at the next pass`: `state.recorded = { [home]: '0.7.14' }`, Harness's marketplace and the plugin on in
       `config.toml`, the installed copy a different `README.md`, trust records stale, `'daemon'`, past the grace, a new
       process at `0.7.22`: the calls end `['--version', ADD]`, and `contentHashes(home)` is `[EXPECTED, EXPECTED]`.
    - Expected unchanged but for the renames: 499-660 (`a changed plugin waits while Codex may run` and the rest).
  - `dialSetup.spec.ts`, beside 483, with `DAEMON_ROWS` the table's two daemon rows (`processRow(201, 'codex app-server
    --listen unix:// --analytics-default-enabled --managed-daemon')`, `processRow(202, 'codex app-server daemon
    pid-update-loop')`) and the rig's `codexTurns: async () => state.turns`:
    - `a home whose plugin differs waits out the start's grace with only the managed daemon, then is brought current`:
      `[...NO_CODEX, ...DAEMON_ROWS]`, attach at `clock.at = 0`: no `ADD`, `r.logs` holds the `codex turn` line; at
      `clock.at = TURN_GRACE_MS` a scan runs `ADD` (the fake refuses it, counted as today).
    - `with only the managed daemon and a Codex turn the devices know, the swap waits as a codex turn`: past the grace,
      `turns = [60_000]`: no `ADD`.
  - `devices.spec.ts`, beside the Codex plugin tests (18944-19000): `vi.mock('../cable/dialSetup.js', async (real) =>
    ({ ...await real<object>() }))`, as `orcaPluginSetup.js` is mocked (114), and a spy on `createDialSetup` reads the
    deps it was given:
    - `the dial setup is told how long ago each Codex agent at work was last active, from its last hook`: fake timers;
      `start({ faults: ['fleet'], listen: fakeListener().listen })`; `hook('turn-start', { engine: 'codex', sessionId:
      'cx-1' })` and a claude `turn-start`; 39 minutes, then `hook('session-start', { engine: 'codex', sessionId:
      'cx-1' })` (a compaction, which keeps the turn); 1 minute: `await codexTurns()` is `[60_000]`. A `needs-input` of
      `cx-1`: `[]`.
    - `a Codex turn whose transcript was written a minute ago is a turn whose last hook is 40 minutes old`: fake
      timers; `cx-2`'s `turn-start` names `transcriptPath`, a file the test makes in its throwaway folder; 40 minutes;
      `utimesSync` sets the file's times to a minute before the faked now: `await codexTurns()` is `[60_000]`; the file
      removed: `[40 * 60_000]`.
    - `a Codex turn whose hooks the daemon runs stays a turn once its client's process is gone`: `cx-1`'s hooks name
      the daemon's pid as caller, and the table the tick reads lists the daemon and not the TUI: after a tick,
      `await codexTurns()` still holds its age.
    - `with the observed source off, the dial setup knows no Codex turn`: `HARNESS_DEVICE_OBSERVED=off`: `[]`.
- [ ] **Step 2: red.** `npx vitest run src/cable/dialCodexPluginSetup.spec.ts src/cable/dialSetup.spec.ts` and
  `npx vitest run src/services/devices.spec.ts -t "Codex agent at work|Codex turn"`.
- [ ] **Step 3: commit the red tests**, with `dialPlugin.spec.ts`'s deps reading `codexRuns: async () => 'none',
  codexTurns: async () => []` and the rigs' new deps, so the commit typechecks.
- [ ] **Step 4: implement.** `runsNow` holds a `CodexRun`. Rewrite the setup header's fourth paragraph: the managed
  daemon alone holds nothing (devices/codexRunning.ts); a turn it runs with no client holds the swap while its last
  activity (its last hook or its transcript's last change) is under 30 minutes old, so a turn whose Stop never came
  cannot hold it for good; the first 10 minutes after
  the devices start hold it too, as their list of outside agents is in memory only and empty after a restart, which is
  when a change arrives. Name the spec. Update `dialSetup.ts`'s header: the Codex step reads the table and, with only
  the daemon, the devices' Codex turns.
- [ ] **Step 5: green.** Step 2's commands, `npx vitest run src/devices/codexRunning.spec.ts src/lib/uninstall/dialPlugin.spec.ts`,
  and `npm run typecheck`. The new `devices.ts` lines are covered here (`test:core` runs at the end).
- [ ] **Step 6: commit.** `Codex plugin: with only the managed daemon left, a swap waits only for a Codex turn the devices know, 30 minutes from its last activity`
- [ ] **Step 7: docs.**
  - `cli/AGENTS.md` 81: `(devices/codexRunning.ts: any \`codex\`, the TUIs' managed daemon included, or \`codex-acp\`, …`
    becomes: any `codex` or `codex-acp` but the TUIs' managed daemon, told by its arguments alone (`app-server` with
    `--managed-daemon`, and `app-server daemon pid-update-loop`); with only that daemon left, a Codex agent the devices
    list as working whose last activity (its last hook or its transcript's last change) is under 30 minutes old holds
    the change, and so do the first 10 minutes after
    the devices start, logged `[device] codex plugin · update waits · codex turn` and, when the 30-minute bound releases
    one, `[device] codex plugin · codex turn · hold ended · 30 min`. The rest of the clause stays.
  - `docs/cli.md` 35: `only while no Codex runs on this computer` becomes `only while no Codex session runs on this
    computer (Codex's own background server, with no session open and no turn running, does not hold it back)`.
- [ ] **Step 8: commit.** `Docs: the Codex plugin no longer waits for Codex's managed daemon alone`

### Task 3: the seventeen names

**Effort:** medium. **Depends on:** none.

**Files:** Modify `cli/src/lib/dialUsageContract.ts` (after 121), `backend/src/types/dialUsage.ts` (by `cp`). Test:
`cli/src/lib/dialUsageContract.spec.ts` (beside 112), `backend/src/routes/productUsage.test.ts` (beside 501).

**Interfaces:** Produces, before `DIAL_USAGE_FILE`:

```ts
/** What a setup pass left a served Codex home's plugin in (docs/plans/2026-12-07-codex-plugin-daemon-design.md). */
export const DIAL_CODEX_PLUGIN_STATES = ['on_trusted', 'too_old', 'own_marketplace', 'update_waiting', 'not_trusted',
  'absent', 'failed'] as const
/** Why an ask the devices answered no got no nudge: the first that held, in the answer's own order (services/devices.ts
 *  nudged). */
export const DIAL_NO_NUDGE_REASONS = ['no_dial', 'rang', 'present', 'clarify', 'cooldown'] as const
export type DialCodexPluginState = typeof DIAL_CODEX_PLUGIN_STATES[number]
export type DialNoNudge = typeof DIAL_NO_NUDGE_REASONS[number]
```

and in `DIAL_DEVICE_METRICS`, after the stops' block, each with a one-line comment naming the spec:
`...DIAL_SKILL_ENGINES.flatMap(e => DIAL_NO_NUDGE_REASONS.map(w => \`dial_stop_${e}_no_nudge_${w}\` as const))` (with
`dial_nudge_<e>` they add up to `dial_stop_<e>_ask`) and
`...DIAL_CODEX_PLUGIN_STATES.map(s => \`dial_codex_plugin_${s}_installation_days\` as const)`.

- [ ] **Step 1: the failing tests**, names written out, not built from the lists:
  - `names why an ask got no nudge: ten counts, no flag`: `DIAL_DEVICE_METRICS` filtered by `/_no_nudge_/`, sorted, is
    the ten; none is in `DIAL_FLAG_METRICS`; each is in `DIAL_USAGE_METRICS`.
  - `names the Codex plugin's states: seven computer flags`: filtered by `/^dial_codex_plugin_/` is the seven, all in
    `DIAL_FLAG_METRICS` and `DIAL_USAGE_METRICS`.
  - `takes the Codex plugin's states and why an ask got no nudge`: the 17 at 1, `{ ...good, context: cli, counters }`:
    200, ingested once, whole.
- [ ] **Step 2: red.** `npx vitest run src/lib/dialUsageContract.spec.ts`; `cd backend && npm test -- src/routes/productUsage.test.ts`.
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement**, then `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
- [ ] **Step 5: green**, Step 2's and `cd backend && npm test -- src/types/dialUsage.test.ts`; `npm run typecheck` in both.
- [ ] **Step 6: commit.** `Dial counts: the Codex plugin's states and why an ask got no nudge, named`

### Task 4: why an ask got no nudge

**Effort:** high. **Depends on:** 2 (the fix lands first; `devices.ts`), 3.

**Files:** Modify `cli/src/cable/dialUsage.ts` (interface 72-78, 577-582), `cli/src/services/devices.ts` (`nudged`
2409-2431), `docs/product-measurement.md` (after 158), `cli/AGENTS.md` (81, the `stopHeard` phrase). Test:
`cli/src/cable/dialUsage.spec.ts`, `cli/src/services/devices.spec.ts` (`the stops heard`, 23689-; Clarify's, 23599).

**Interfaces:** Consumes `DialNoNudge` (Task 3). Produces in `DialUsage`, after `stopHeard`:

```ts
/** An ask of that engine's agent the devices answered no, by the first reason that held. No state, no dial needed. */
stopNotNudged(engine: DialSkillEngine, why: DialNoNudge): void
```

In `nudged`, one reason, read once, in the answer's own order; the answer and its tally word come from it (`no dial`,
`notice`, `present`, `nudged`, `nudged`; `yes` for none), and a no counts `stopNotNudged` beside `stopHeard`:

```ts
const why: DialNoNudge | null = !cable.isConnected ? 'no_dial' : rang ? 'rang' : presentAtStop(agentId) ? 'present'
  : observed?.clarifyLook(agentId) ? 'clarify' : nudgeOf(agentId) ? 'cooldown' : null
```

- [ ] **Step 1: the failing tests.**
  - `dialUsage.spec.ts`: `counts an ask with no nudge by its engine and why, with no dial attached`:
    `('claude', 'no_dial')`, `('codex', 'cooldown')` add `['dial_stop_claude_no_nudge_no_dial',
    'dial_stop_codex_no_nudge_cooldown']`; `vi.getTimerCount()` is 0.
  - `devices.spec.ts`, `the stops heard`: `claude()` gains a fourth argument, the no-nudge counts by reason. `stops()`
    also expects, per engine, `dial_nudge_<e>` (absent is 0) plus every `<e>_no_nudge_*` to equal `<e>_ask`. Every
    existing row whose ask got no yes now expects its reason: `no dial` → `no_dial`; `notice` → `rang`; `present` →
    `present`; `nudged` → `cooldown`; in the ring table each `R 1` row with a dial → `rang`, the `no dial` row →
    `no_dial`. Add `a Clarify turn's ask counts clarify, not cooldown, and a yes within the once rule counts cooldown`,
    and `Codex counts its reasons under its own names` (`thr-1`, engine `codex`, unplugged: `codex_no_nudge_no_dial` 1,
    no claude name). 23599 (`Clarify's turn counts no yes…`) adds `dial_stop_claude_no_nudge_clarify: 1`.
  - Each test also expects its `[device] nudge · <engine> · <word>` line as today.
- [ ] **Step 2: red.** `npx vitest run src/cable/dialUsage.spec.ts` and
  `npx vitest run src/services/devices.spec.ts -t "stops heard|Clarify's turn counts"`.
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** One comment in `nudged`: the reasons count in the answer's order and change no answer.
- [ ] **Step 5: green**, Step 2's, `npx vitest run src/services/devices.spec.ts -t "second look"`, `npm run typecheck`.
- [ ] **Step 6: commit.** `Dial counts: each ask with no nudge counted by the first reason that held`
- [ ] **Step 7: docs.**
  - `docs/product-measurement.md`, one row after `Does the second look ring?` (158). Question: `Why did an ask get no
    nudge?`. Signal: `dial_stop_<claude\|codex>_no_nudge_<no_dial\|rang\|present\|clarify\|cooldown>`. Interpretation,
    from the spec's "Measure (iii)": each ask the devices answered no counts once, by the first reason that held, in the
    answer's order (no dial attached; a dial attached and its agent rang in this turn; the person with the agent; a
    Clarify turn, which never gets one; a yes within the once rule); with `dial_nudge_<e>` they add up to
    `dial_stop_<e>_ask` each engine and day; `dial_stop_<e>_ask_rang` stays as it is (a ring with or without a dial), so
    `_no_nudge_rang` is at most it. One cell, every `|` escaped.
  - `cli/AGENTS.md` 81: after `(\`cable/dialUsage.ts\` \`stopHeard\`)` add `, and an ask answered no by the first reason
    that held (\`stopNotNudged\`)`.
- [ ] **Step 8: commit.** `Docs: why an ask got no nudge`

### Task 5: the state each pass leaves a served Codex home in, as day flags

**Effort:** xhigh. **Depends on:** 2, 3.

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts`, `cli/src/cable/dialUsage.ts`, `cli/src/cable/dialSetup.ts`,
`cli/src/services/devices.ts` (the `createDialSetup` call), `cli/evals/dial-skill/checks/setup.ts` (`ATTACH`),
`docs/product-measurement.md` (before 157), `cli/AGENTS.md` (81). Test: `cli/src/cable/dialCodexPluginSetup.spec.ts`,
`cli/src/cable/dialUsage.spec.ts`, `cli/src/cable/dialSetup.spec.ts`, `cli/src/services/devices.spec.ts`; the deps of
`cli/src/lib/uninstall/dialPlugin.spec.ts`.

**Interfaces:** Consumes `DialCodexPluginState` (Task 3) and Task 2's spy of `createDialSetup`. Adds:

```ts
// DialCodexPluginSetupDeps:
/** A state a pass left a served home's plugin in, for that state's day flag: once a pass for each state, never a home. */
pluginState(state: DialCodexPluginState): void
// DialSetupDeps (passed to the setup as pluginState) and DialUsage (its day flag; no state, no dial needed):
codexPluginState(state: DialCodexPluginState): void
```

`devices.ts`: `codexPluginState: (state) => count((usage) => usage.codexPluginState(state))`. `ATTACH`:
`codexPluginState: () => {}`. In the setup, a map from each served home to the state it was last left in, bounded by the
served homes (a home leaves it as it leaves `served`, or as `drop` drops it). At a pass's end, after `tell()`, each
served home the step reached (not past an `end`) with an entry tells its state, each distinct state once. A pass that
returns before the step tells nothing.

| Where the pass decides | State |
| --- | --- |
| `look`: within its hour (`waiting`), or its stamp unchanged and no swap waits | the state it was left in |
| `look`: `held()`, and every home after it in that pass | none this pass |
| `look`: the home's folder is gone from disk, or `config.toml` or the folder cannot be read | none (entry dropped) |
| `skipOwn` (from `look`, `setUp`'s `own`, `undoStep`) | `own_marketplace` |
| `look`: on and not recorded, while Codex is not wanted or that is not known (`wanted()` not `true`) | none |
| `recordable` false (the record full) | `failed` |
| `look`: trust `ok` | `on_trusted`; a record that could not be written: `failed` |
| `look`: trust fails another kind than `differs` | `failed` |
| `look`: the plugin off or absent, its files readable | `absent` |
| `swap`: after a stop in this pass, or too old within its hour | the stop's: `failed` (no `codex`) or `too_old` |
| `swap`: Codex not wanted, or that is not known | none |
| `swap`: waits (`codex may run` or `codex turn`) | `update_waiting` |
| `setUp`: added and trusted | `on_trusted` |
| `setUp`: added and still differs (`trusted: false`) | `not_trusted` |
| `setUp`: `absent` (removed or off meanwhile) | `absent` |
| `stepFailed`: `unsupported` | `too_old` |
| `stepFailed`: `busy` or `still running` (Harness's own command) | none this pass |
| `stepFailed`: the trust write after the add, for another reason than the folder differing | `failed` |
| any other failure (an exit, the launcher, `config`, `folder`, `path`, `record <code>`, a throw, no `codex`) | `failed` |
| `setUp` ends the pass (`wanted()` no longer true) | none |

A swapped home is looked at again in the same pass (`step`), and that look's state is the one told. A trust write that
fails sets `failed` unless its kind is `differs`; `not_trusted` is set only when the folder still differs after an add
(`setUp`'s `trusted: false`), never by `look`.

- [ ] **Step 1: the failing tests.**
  - `dialCodexPluginSetup.spec.ts`. The rig gains `pluginState: (s) => { states.push(s) }` and returns `states`; a
    helper `told(pass)` clears `states`, runs the pass and returns what it told.
    - `each state is told for the pass that leaves a home in it`: `it.each`, one home each: set up and trusted →
      `['on_trusted']`, and again at a pass with nothing changed; `codex-cli 0.171.9` → `['too_old']`; `OWN_GIT` →
      `['own_marketplace']`; a changed copy with `'live'` → `['update_waiting']`, and with `'daemon'` and `[60_000]`
      past the grace the same; an add the `installed` option leaves differing → `['not_trusted']`; `enabled = false` →
      `['absent']`, `REMOVE` → `['absent']`; `fail: [ADD]` → `['failed']`; `found = false` → `['failed']`; a full
      record → `['failed']`; the `trust` mock answering `{ ok: false, kind: 'write' }` → `['failed']`.
    - `a home the pass did not finish tells nothing`: `state.held = true` → `[]`; `instead[ADD] = BUSY` → `[]`; a
      `config.toml` made unreadable (`locked`) → `[]`.
    - `a home while Codex is not wanted or not known, and a home whose folder is gone, tell nothing`: a home with the
      plugin on and not recorded, `state.wanted = false` → `[]`, `undefined` → `[]`; a served home whose folder the
      test removed → `[]`.
    - `homes in two states tell both, each once`: three homes, two trusted, one turned off: `on_trusted` and `absent`,
      in either order, two in all.
    - `homes skipped after a stop tell that stop's state`: two homes not set up, `found = false` → `['failed']`; the
      version `0.171.9` → `['too_old']`.
    - `a home within its hour tells the state it failed in`: `fail: [ADD]`, then a pass at `now + 1`: `['failed']`.
  - `dialUsage.spec.ts`: `sets the Codex plugin's state flag, with no dial attached`: `on_trusted` and `failed` add
    `['dial_codex_plugin_on_trusted_installation_days', 'dial_codex_plugin_failed_installation_days']`; no timer.
  - `dialSetup.spec.ts`: `a pass tells the Codex home's plugin state`: the rig's Codex home, `state.codex = true`, an
    attach: the fake refuses `ADD`, and `codexPluginState` was called with `'failed'` alone.
  - `devices.spec.ts`, in the dial's usage counts (where `counted(port)` reads the file), through Task 2's spy:
    `deps.codexPluginState('too_old')` twice and `('on_trusted')` once: the day holds each flag at 1 and no other
    `dial_codex_plugin_` name.
- [ ] **Step 2: red.** `npx vitest run src/cable/dialCodexPluginSetup.spec.ts src/cable/dialUsage.spec.ts src/cable/dialSetup.spec.ts`
  and the `devices.spec.ts` test by `-t`.
- [ ] **Step 3: commit the red tests**, with the rigs' and `dialPlugin.spec.ts`'s new deps (`pluginState: () => {}`),
  so the commit typechecks.
- [ ] **Step 4: implement.** Comment why each pass tells again: a flag is a day's, and a home with nothing changed is
  looked at only once a process.
- [ ] **Step 5: green**, Step 2's, `npx vitest run src/lib/uninstall/dialPlugin.spec.ts`, and `npm run typecheck`.
- [ ] **Step 6: commit.** `Dial counts: the state each pass left each served Codex home's plugin in, one day flag a state`
- [ ] **Step 7: docs.**
  - `docs/product-measurement.md`, one row right before `Does the plugin's Stop hook report?` (157). Question: `Which
    state is the Codex plugin in?`. Signal: `dial_codex_plugin_<on_trusted\|too_old\|own_marketplace\|update_waiting\|not_trusted\|absent\|failed>_installation_days`.
    Interpretation: the spec's state table in its words, with its rules for `failed` against `not_trusted` and for the
    homes that set no flag (Codex not wanted or not known, the home's folder gone), then: read against
    `dial_skill_codex_installation_days`, which the same setup pass sets for the computers whose Codex homes it serves,
    never `dial_engine_codex_installation_days`, set only on a day the dial shows a Codex agent; a computer with homes
    in two states sets both, so the states' computer-days can add up to more than the skill's; a home whose files
    could not be read, or whose pass
    Harness's own `codex` command held, sets none that day; `update_waiting` does not say whether a live Codex or a
    Codex turn holds it.
  - `cli/AGENTS.md` 81, in the dial's day counts: add `, and the state each pass left each served Codex home's plugin in
    (\`dial_codex_plugin_<state>_installation_days\`)`.
- [ ] **Step 8: commit.** `Docs: the Codex plugin's state flags`

### Task 6: the review

**Effort:** high. **Depends on:** 3.

**Files:** Modify `backend/src/analytics/dailyDialReview.ts` ("Dial skill" 145-155, a section after it, `limits`
270-282). Test: `backend/src/analytics/dailyDialReview.test.ts` (beside 329-377),
`backend/integration/dialUsageReview.test.ts` (43-44).

**Interfaces:** Consumes Task 3's lists. `Section` and `line` unchanged: no computed ratio, the reader divides, as the
"Dial skill" section puts each engine's installed row beside its rang row (its comment, 128-129).

- After "Dial skill", a section `Codex plugin (computer-days)`: first `codex: skill installed (computer-days)`, the
  `dial_skill_codex_installation_days` line as "Dial skill" shows it, then one row a state, in
  `DIAL_CODEX_PLUGIN_STATES` order, named by the state with `_` read as a space, `computers` its flag's
  `computerDays`. A state with no flag in any column has no row (`line`'s rule); with no state row, the section has no
  rows, the skill's row included. One comment says why the skill's row is there: it is the states' denominator
  (`dial_engine_codex_installation_days` is not).
- In "Dial skill", each engine's stop rows gain, right after `stops that ask, rang in that turn`, one row a reason,
  `<e>: stops that ask, no nudge, <label> (computer-days; stops)` against the engine's stop flag, shown with the stop
  rows; labels `no dial attached`, `rang in that turn`, `the person with the agent`, `a Clarify turn`,
  `a yes within the once rule`.
- Two limits, right after the stops heard's, before the second look's (which stays last): `Codex plugin states: each
  served Codex home sets its state's flag once a day, so a computer with homes in two states counts in both and the
  states can add up to more than the skill's computers; a home whose files could not be read, or whose pass Harness's
  own codex command held, counts in none that day.` and `Asks with no nudge count each ask the devices answered no by the first reason
  that held, in the answer's order: with the yeses they add up to the stops that ask.`

- [ ] **Step 1: the failing tests**, unit:
  - `shows each Codex plugin state beside the computers with Codex's skill`: skill codex 10, `on_trusted` 6,
    `update_waiting` 5, `absent` 2 on day 1: the section's rows, in order, are `codex: skill installed (computer-days)`
    (10), `on trusted` (6), `update waiting` (5), `absent` (`<5`), no other, and no row carries a cell but `computers`.
  - `shows no Codex plugin rows with no state flag`: skill codex 10 alone: the section has no rows.
  - `keeps the team's states apart`: `staff:` and `testing:` flags only in the team's section.
  - `shows why asks got no nudge per engine, after its rang row`: claude flag 6, ask 9, nudge 2, `no_dial` 3, `rang` 4:
    the names in order, 6 computers with 3 and 4; a reason at 0 has no row.
  - `states the plugin states' and the no-nudge limits`, found by their text; the stops heard's and the second look's
    limit tests read theirs by text too.
- [ ] **Step 2: the failing test, integration**: the report's counters gain the 17 names (states at 1, reasons at 1);
  the review shows them outside the team as above, the team `<5`. Its plan assertions (two reads, `IXSCAN`) cover the
  longer `$in`. It runs on the pull request only.
- [ ] **Step 3: red.** `cd backend && npm test -- src/analytics/dailyDialReview.test.ts`. Commit the two test files.
- [ ] **Step 4: implement**, Step 3's command green, `npm run typecheck` in `backend`.
- [ ] **Step 5: commit.** `Dial review: the Codex plugin's states beside its skill's computers, and why asks got no nudge`

## Verification

On the final head, after the review.

1. **Per task:** its commands above, and `npm run typecheck` in `cli` and `backend`. No full suite on this Mac.

2. **PR CI** (`ci.yml`, as `scripts/ci-plan.py` plans these paths): the `cli` unit suite on macOS, Linux and Windows,
   `backend` with `backend-integration` (its own loopback MongoDB), linux-e2e's six dial app eval files (as
   `services/devices.ts` changes), the firmware suite (its `test_touch_ui.py` reads `services/devices.ts`), windows-e2e
   (as `cli/src/lib/uninstall/` changes), and the plan and process checks. A
   person sees `ci/required` green. Nothing is started by hand; a failure is read, fixed and pushed once.

3. **The local gate PR CI does not run:** `python3 scripts/local-checks.py --run`, once, from a clean tree at the final
   commit. These paths select `cli-core` alone (`npm run test:core`: `src/core` and `src/services` at 100% a file; it
   reads no real home, as `vitest.setup.ts` gives a throwaway one). Paste its fence into the pull request before it is
   marked ready.

4. **Numbers** (rule 4: the setup pass is idle daemon work). A scratch script in the session scratchpad, never
   committed: 20 `readCodexRun({ processes: listProcesses, own: async () => [] })` on this Mac's table at the head, and
   20 `codexMayRun` at `bcfe36cf8e` (a scratch worktree, removed by its exact path after): median, p95, rows; and
   `codexTurnAges` over 64 made-up working Codex rows whose transcripts are 64 throwaway files in the scratchpad, read
   through `fileStamp`, 1,000 calls: median and p95 ms (a turn check's 64 stats). Say whether the Mac was busy (at most 2 isolated
   daemons). The flags write nothing once set that day (`dialUsageFile.ts` `add`), so a pass adds at most 7 writes a
   day.

5. **Real Codex, Linux, in Podman.** The recipe of #4728's Verification 4 and its PR body: Debian bookworm arm64,
   Node 24, Codex from npm at 0.172.0 (`CODEX_VERSION`), `--network none`, the stub of
   `evals/dial-skill/lib/codexStub.ts` (`startStub`, a `{ hold: true }` step, `release()`), a dummy `auth.json`, file
   credential stores, `plugins` and `daemon_auto_start` on. In the container: one scratch root holding `HOME`,
   `CODEX_HOME`, Harness's data folder, `TMPDIR` and `TMUX_TMPDIR`; one `IsolatedDaemon` with a fake dial (`Desk`,
   `HARNESSD_TEST_DIAL_PORT`) as `e2e/deviceStartLine.e2e.ts` runs them; Codex TUIs in a private tmux server. Builds:
   `BUNDLE_OUT_DIR=<root>/<name> ADAPTER_VERSION=<v> node build-bundle.mjs`: `a` at 0.7.90 from the head; `b`, `c` and
   `d` at 0.7.91 to 0.7.93 from scratch copies of the head whose `plugins/harness-device/README.md` gains one line each;
   `before-a` and `before-b` the same from `bcfe36cf8e`. An update replaces the bundle at the daemon's script path and
   calls `restart()`. Isolation: the Podman machine `harness` only (ask the orchestrator before starting it; start it
   for the run, stop it after; never beside a VM), a container with a name of its own, removed by that exact name.
   Never this Mac's Codex daemon, app server, `~/.codex`, keychain or Harness daemon; the tester ends only pids it
   started. No check needs the user: every account is a test one. Waits are on log lines with a bound (15 min), never
   fixed sleeps. What a person (the tester) sees, in the TUI's pane and the isolated daemon's log:
   - **a. The daemon alone.** On `a`, a TUI's session runs a turn (its Stop reaches the devices), then `/quit`; `ps` in
     the container lists only Codex's two daemon processes. Update to `b`. Seen: `update waits · codex turn` (the
     start's grace), then `update applied` at the first pass at least 10 min after the devices' start; the folder is
     `b`'s, the trust records hold it, and a new session's request at the stub holds the start line and its Stop
     reaches the devices (`[device] nudge · codex · …`) with no `Hook failed`. Record both times. **Before:** the same
     from `before-a` to `before-b` gives `update waits · codex may run` and no `applied` within 15 min. Repeat the
     after half with the newest `@openai/codex` npm serves that day, its version recorded, as the field runs newer ones.
   - **b. A live TUI.** On `b`, a TUI open mid-turn (held); update to `c`. Seen: `update waits · codex may run`, the
     folder's inode unchanged, and after `release()` that session's Stop reaches the devices with no `Hook failed`.
   - **c. A clientless turn under 30 minutes.** An update restarts the devices, whose list of outside agents then starts
     empty while the grace holds any daemon-only swap, so this turn starts after the grace. On `c`, with b's TUI still
     open, update to `d`: `update waits · codex may run`. Keep that TUI open past 10 min from the devices' start, then
     start in it a turn the stub holds and `/quit` mid-turn. Seen at the next pass: `update waits · codex turn` (the
     reason changed), no `plugin add`, the folder unchanged. Then `release()`: the turn's Stop reaches the devices with
     no `Hook failed`, and the next pass says `update applied`, the folder `d`'s, trusted. An `applied` before that
     Stop, or a `Hook failed` on it, fails the check: the row went with its TUI (Review Focus 2). Record it and stop.

   macOS is not run with real Codex: this Mac's own Codex daemon is never touched, and #4728 found the setup runs only
   after a dial attaches, with a real dial plugged in. Windows is not run: a VM needs the orchestrator's go, one at a
   time; its rows are in Task 1's tests and PR CI. The pull request names both as not run.

6. **On GitHub.** No workflow runs Verification 5, and none is added. **Proposal**, repeated from #4728 (not in this
   PR): a `workflow_dispatch` job that runs 5a-5c on a Linux runner with npm's Codex and the stub, for later pull
   requests that touch the Codex plugin setup. `cli/e2e/dialUsage.e2e.ts` and `deviceStopLook.e2e.ts` are unchanged and
   run in the nightly `cli-e2e.yml` on `main` after the merge; a CLI release waits for that nightly green on its
   commit.
