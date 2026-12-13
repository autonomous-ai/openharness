# Harness Eye: every engine Harness runs, implementation plan

> **For agentic workers:** run this plan by [docs/joining.md](../joining.md) phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking. Every commit ends with `Harness-Agent: Builder09 (builder, Claude Code, tab Leader)`
> and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Goal:** an agent of any engine, in its own Harness pane, can use `harness eye look/listen/show`. The Eye and
Activity show the engine and lab as the Desktop names them, and the refusals are clear.

**Architecture:** the command proves its pane from its parents (`lib/callerPane.ts`) and sends `{pane, ancestors}`.
The eye module asks the core whose agent that pane is (`agent_of_pane`, the query `harness browser` uses). On macOS and
Linux the devices run in their own process and reach the core through `core/devicesLink.ts`, which gains one entry
forwarding to the shared `answerAgentQuery`. On Windows the devices run inside the core's process (`services/inline.ts`)
and call the core's own `agents.ofPane`. Labels come from `lib/agentNames.ts` (core, unchanged) and labs from a new
`lib/engineLabs.ts` (outside the core), one copy of each fact, both held equal to the Desktop's `engine_identity.dart`
by a test.

**Tech stack:** TypeScript (Node 22, Vitest), the e2e harness (`cli/e2e/harness/`).

**Spec:** [2026-12-11-eye-every-engine-design.md](2026-12-11-eye-every-engine-design.md) (#5214, approach B picked by the
leader; the PM approved one line in `core/devicesLink.ts`, PM comment `7622816122`). Builds on the M2 host spec
[2026-12-11-eye-host-design.md](2026-12-11-eye-host-design.md) and the [M2 plan](2026-12-11-eye-m2-plan.md).

Commands run from `cli/` with Node 22 first on PATH: `export PATH=~/.local/node22/bin:$PATH`.

## Decisions this plan settles (the spec left them open)

- **Dart keys:** `_engines` in `engine_identity.dart` is keyed by the CLI's own ids (`'claude'`, `'grok'`, …). The
  test needs no mapping table. It reads only the `_engines` map, never `_harnesses`.
- **Labs outside the core** (the leader, after the first draft): `lib/agentNames.ts` is a file the core loads, and the
  core grows no record for a feature. So `ENGINE_LABELS` stays exactly as it is. The labs go in a new
  `lib/engineLabs.ts` (`ENGINE_LABS: Record<ProcessEngine, string>`, `engineLab`), which no core file imports. The
  parity test sits beside it, in `lib/engineLabs.spec.ts`.
- **The sandbox's words** (the leader): a pane `runningPane`/`windowsRunningPane` refuses (`ps` or tmux unreadable,
  as in Codex's sandbox, or a `TMUX_PANE` naming another pane) is exit 5 with `callerPane.ts`'s own `refused` text, as
  `harness browser` prints it. That is existing copy, so the agent runs it again outside the sandbox.
- **Bounds:** the command sends at most `EYE_ANCESTORS_MAX = 32` pids, nearest first. The pane's own process is among
  the first few, so the cut keeps the proof. The module refuses an empty list or more than 32 pids.
  `BODY_MAX_BYTES` goes from 512 to 1024: the longest body is a show of 60 ✓, a pty-host pane and 32 ten-digit pids.
- **The pane's shape**, checked by the module: `%<1-9 digits>` (tmux), or `PTY_HOST_PANE` (`lib/ptyHost/instance.ts`,
  Windows).
- **One query helper:** `services/agentBrowserProcess.ts`'s `ofPane` moves to `services/paneAgent.ts`
  (`askPaneAgent`), and both the browser's process and the devices' process call it.
- **The command's seam** is `pane?: () => Promise<CallerPane>` in `EyeCommandDeps`. `cwd` leaves the deps: nothing
  reads it once `noticeCaller` is gone. `noticeCaller` itself stays, because `harness device notify` (`runNotice`) and
  the listener use it.
- **`EYE_WHY` keys:** `guest` and `unnamed`.
- **The e2e** runs each command inside the agent's own pane. The pane runner in `agentBrowser.e2e.ts` moves to
  `e2e/harness/paneRunner.ts` and gains a live stderr file and the command's pid, so both e2e files use it. The second
  engine is **OpenCode**: a fake `opencode` at `OPENCODE_PATH`, as `eagerOpenCode.e2e.ts` starts one with no sign-in.
  OpenCode sets no session variable, so this is the case the old path could not serve. A `terminal` agent, driven by
  `tmux send-keys` into its shell, covers `unnamed`. If the OpenCode fake cannot reach `active` with a pane, fall back
  to the existing fake Codex shim and say why in the PR.

## Global constraints

- **Refusal words** (exit 5; the Eye's in `EYE_WHY`, `cable/eye/eyeWire.ts`):
  - no pane at all, or no agent on it: `Run it in a Harness agent.` (`notAgent`, unchanged);
  - a pane that cannot be proven: `callerPane.ts`'s `refused` text (`UNPROVEN`, or `NAMED_ANOTHER`), existing copy,
    printed by the command itself;
  - a guest's agent: `The Eye is for this computer's own agents.` (`guest`);
  - `terminal`, or an engine the list lacks: `The Eye can't name this engine.` (`unnamed`).
- **Only listed names reach the Watcher and Activity:** `engineName(engine)` and `engineLab(engine)` of the view's
  `engine`, never a word the command sends.
- **The core:** one queries entry in `core/devicesLink.ts` (plus its import), forwarding `agent_of_pane` to
  `answerAgentQuery` unchanged, is the core's only change. No new name and no Eye code in the core.
  `lib/agentNames.ts` is not touched, and no core file imports `lib/engineLabs.ts`. `architecture.spec.ts` stays green.
  `architecture.coreFiles.txt` does not change. `npx tsx scripts/gen-core-specs.ts` is run only if
  `architecture.coreSpecs.txt` would change (`src/testing/coreSpecs.spec.ts` says so).
- **Coverage:** `core/devicesLink.ts` is not in `coverage-baseline.core.json`, so its new line is covered.
- **Unchanged:** the cable, the firmware, the queue, the files, Off, Activity's shape `{at, agent, lab, kind, secs?,
  outcome}`, the line's bounds, the `[eye] ask` measure. Logs are `[eye] …` fixed words only.
- **Platforms:** macOS and Linux (tmux, `runningPane`, devices in their own process); Windows (pty host,
  `windowsRunningPane(env.HARNESS_PANE)`, devices in the core's process). The e2e runs on macOS and Linux. Windows is
  covered by `command.windows.real.spec.ts` in the Windows job.

## Review focus

1. **Codex in its sandbox.** The sandbox refuses `ps` and the tmux socket, so `runningPane` gives `UNPROVEN`. That is
   exit 5 with `UNPROVEN`'s words, so the agent runs it again outside the sandbox, and nothing is sent. Test: Task 6.
2. **A command run outside its pane with a copied `TMUX_PANE`.** `runningPane` refuses it, so exit 5 with its
   `refused` text, and the Eye gets nothing. Test: Task 8 (e2e), and Task 6 for a refused pane.
3. **A deep process chain** (wrappers, `npx`, a sandbox launcher) with more than 32 parents. The command sends the
   nearest 32, and the module refuses 33. Tests: Task 6 and Task 4.
4. **A core that hangs on `agent_of_pane`.** After 10 s it is no agent (exit 5), never an ask left hanging. Test:
   Task 3.
5. **An engine string that is an `Object` key** (`constructor`, `__proto__`, `toString`) in the view. `engineLab` is
   `undefined`, so the Eye gives `unnamed`. Tests: Task 1 and Task 4.

## Files

| File | Responsibility | Task |
|---|---|---|
| `cli/src/lib/engineLabs.ts`, `.spec.ts` (new) | `ENGINE_LABS`, `engineLab`, the Desktop parity test (outside the core) | 1 |
| `cli/src/core/devicesLink.ts`, `.spec.ts` | the one core line | 2 |
| `cli/src/services/paneAgent.ts` (new), `agentBrowserProcess.ts`, `devicesProcess.ts`, `devicesProcess.spec.ts` | `agent_of_pane` from a service's process | 3 |
| `cli/src/cable/eye/eyeWire.ts`, `.spec.ts`, `eye.ts`, `eye.spec.ts`, `docs/plans/2026-12-11-eye-host-design.md` | the words, the module's caller | 4 |
| `cli/src/services/devices.ts`, `devices.spec.ts` | `ofPane` wired to the module | 5 |
| `cli/src/eye/command.ts`, `command.spec.ts`, `cli/src/cli.ts`, `docs/cli.md` | the command sends its pane | 6 |
| `cli/src/eye/command.windows.real.spec.ts` | Windows, over the real pipe | 7 |
| `cli/e2e/harness/paneRunner.ts` (new), `cli/e2e/agentBrowser.e2e.ts`, `cli/e2e/eye.e2e.ts` | end to end, in the pane | 8 |
| none (item comment, PR body) | the screen fit | 9 |

Each task commits its failing test alone first (red), then the code (green). Tasks 1, 2, 3 and 9 share no file and
may run in any order. Task 4 needs Task 1. Tasks 5 and 6 need Task 4. Task 7 needs Task 6. Task 8 needs Tasks 2-6.

---

### Task 1: Every engine's lab, outside the core (`lib/engineLabs.ts`)

**Depends on:** none. **Core file:** no. `lib/agentNames.ts` and `ENGINE_LABELS` stay exactly as they are.

**Files:** Create `cli/src/lib/engineLabs.ts`, `cli/src/lib/engineLabs.spec.ts`. Possibly modify
`cli/src/architecture.coreSpecs.txt` (Step 4).

**Interfaces (produces):**
```ts
import type { ProcessEngine } from '../engines/types.js'
/** Who makes each engine, as the Desktop names it (engine_identity.dart `creator`). Every engine but the terminal: a new
 *  engine without a lab fails to compile. Outside the core: no file the core loads imports it. */
export const ENGINE_LABS: Readonly<Record<ProcessEngine, string>>
/** The engine's lab; undefined for terminal and any other word (an Object.hasOwn lookup). */
export function engineLab(engine: string): string | undefined
```
The labs, from the Desktop's `creator`:

| Engine | Lab | Engine | Lab |
|---|---|---|---|
| claude | Anthropic | commandcode | Command Code |
| codex | OpenAI | devin | Cognition |
| cursor | Anysphere | muse | Meta |
| opencode | Anomaly | amp | Sourcegraph |
| pi | pi.dev | kilo | Kilo Code |
| omp | can1357 | grok | xAI |
| hermes | Nous Research | agy | Google |
| copilot | GitHub | openclaw | OpenClaw |

- [ ] **Step 1: Write the failing tests** in `engineLabs.spec.ts`:
  - `gives each engine's lab as the app does, and none for the terminal or any other word`:
    - `engineLab('claude') === 'Anthropic'`, `engineLab('grok') === 'xAI'`, `engineLab('hermes') === 'Nous Research'`;
    - `engineLab('terminal')`, `engineLab('newcomer')`, `engineLab('constructor')` and `engineLab('__proto__')` are
      each `undefined`.
  - `names every engine as the Desktop does (engine_identity.dart)`:
    - Read `new URL('../../../desktop/lib/widgets/engine_identity.dart', import.meta.url)` as text.
    - Slice from `const _engines = <String, EngineIdentity>{` to the next `\n};`. Each entry is `'<id>':
      EngineIdentity(` up to its closing `\n  ),`. Read `label:` and `creator:` in either quote style (`'…'` or
      `"…"`).
    - For each Desktop id, and each of `ENGINES` but `terminal`:
      - the id is on both sides, else it fails with `<id>: not in the CLI` or `<id>: not on the Desktop`;
      - `engineLabel(id)` (`ENGINE_LABELS`) equals the Desktop's `label`, else `<id>: label <cli> ≠ <desktop>`;
      - `ENGINE_LABS[id]` equals its `creator`, else `<id>: lab <cli> ≠ <desktop>`.
    - Gather every such line and `expect(mismatches).toEqual([])`.
    - Also `expect(Object.keys(desktop)).toHaveLength(ENGINES.length - 1)`, so a parser that finds nothing cannot pass.
- [ ] **Step 2: Run** `npx vitest run src/lib/engineLabs.spec.ts`. Expected: FAIL (no `engineLabs.ts`). Commit the
  red test: `eye: every engine's lab, as the Desktop names it (red) (#5214)`.
- [ ] **Step 3: Implement** `engineLabs.ts`. It imports only `engines/types.js` (types).
- [ ] **Step 4: Run:**
  - `npx vitest run src/lib/engineLabs.spec.ts src/lib/agentNames.spec.ts src/architecture.spec.ts src/testing/coreSpecs.spec.ts`
    and `npm run typecheck`. Expected: PASS.
  - The spec imports `engineLabel` from `lib/agentNames.ts`, a core file, so the generator counts it among the core's
    specs. If `coreSpecs.spec.ts` fails, run `npx tsx scripts/gen-core-specs.ts` and commit `architecture.coreSpecs.txt`
    (one added line, the specs list only). `architecture.coreFiles.txt` and `architecture.spec.ts` stay unchanged.
  - To check the test really guards: change one lab locally, see it fail naming that engine, then revert.
- [ ] **Step 5: Commit:** `eye: ENGINE_LABS and engineLab, outside the core (#5214)`.

### Task 2: The devices' link answers `agent_of_pane` (`core/devicesLink.ts`)

**Depends on:** none. **Core file:** yes. This is the one core line the PM approved.

**Files:** Modify `cli/src/core/devicesLink.ts`, `cli/src/core/devicesLink.spec.ts`.

**Interfaces (produces):** `createDevicesLink(...).answer('agent_of_pane', {pane, ancestors?})` answers exactly what
`answerAgentQuery(core, 'agent_of_pane', payload)` answers: `{agentId, guest}`, `{agentId: null}`, or
`{error: 'INVALID_REQUEST'}`.

- [ ] **Step 1: Write the failing test** in `devicesLink.spec.ts`, under `what the devices ask of the core`:
  `answers a pane's agent as the shared query does: whose, a guest's, none, and a malformed ask refused`. Use
  `fakeCore({ agents: { ofPane } })`, with `ofPane` mapping `%7` to `{agentId:'a1', guest:false}`, `%8` to
  `{agentId:'kim', guest:true}`, and anything else to `null`. Then:
  - `{pane:'%7', ancestors:[4242,1]}` gives `{agentId:'a1', guest:false}`;
  - `{pane:'%8', ancestors:[4343]}` gives `{agentId:'kim', guest:true}`;
  - `{pane:'%9', ancestors:[4242]}` gives `{agentId:null}`;
  - `{pane:7}` gives `{error:'INVALID_REQUEST'}`;
  - each also equals `await answerAgentQuery(core, 'agent_of_pane', payload)`;
  - `ofPane.mock.calls` shows the parents were passed on.
- [ ] **Step 2: Run** `npx vitest run src/core/devicesLink.spec.ts`. Expected: FAIL (`UNKNOWN_QUERY`). Commit red:
  `core: the devices' link answers agent_of_pane (red) (#5214)`.
- [ ] **Step 3: Implement** one entry in `queries`, with its comment: `agent_of_pane: (payload) =>
  answerAgentQuery(core, 'agent_of_pane', payload)`. Import `answerAgentQuery` from `./agentQueries.js`. Add a line to
  the file's header comment ("a pane's agent, for `harness eye`, as the browser's link answers it").
- [ ] **Step 4: Run** `npx vitest run src/core/devicesLink.spec.ts src/core/agentQueries.spec.ts src/architecture.spec.ts src/testing/coreSpecs.spec.ts`.
  Expected: PASS. If `coreSpecs.spec.ts` fails, run `npx tsx scripts/gen-core-specs.ts` and commit the list; otherwise
  leave it alone. Then `npm run test:core` (it also checks coverage stays 100% for both files).
- [ ] **Step 5: Commit:** `core: the devices' link answers agent_of_pane with the shared query (#5214)`.

### Task 3: A pane's agent from a service's process (`services/paneAgent.ts`)

**Depends on:** none (to work end to end it needs Task 2's core line).

**Files:** Create `cli/src/services/paneAgent.ts`. Modify `cli/src/services/agentBrowserProcess.ts`,
`cli/src/services/devicesProcess.ts`, `cli/src/services/devicesProcess.spec.ts`.

**Interfaces (produces):**
```ts
/** The core reads the pane's process within 2 s; a command waits on this, so a core that does not answer is no agent. */
export const PANE_TIMEOUT_MS = 10_000
export function askPaneAgent(ask: (query: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
  pane: string, ancestors?: number[]): Promise<{ agentId: string; guest: boolean } | null>
```
This is the body of `agentBrowserProcess.ts`'s `ofPane` today, with its timeout. It never rejects. An answer without a
string `agentId` and a boolean `guest` is `null`. `agentBrowserProcess.ts` calls it, and its local `PANE_TIMEOUT_MS`
and comment move here. `devicesProcess.ts`'s `api.agents` gains `ofPane: (pane, ancestors) => askPaneAgent(ask, pane,
ancestors)`.

- [ ] **Step 1: Write the failing tests** in `devicesProcess.spec.ts`, under `the core's doors, across the link`:
  - `ask the core whose agent a pane is, with its parents, and an answer that does not say whose is none`:
    - `f.answer('agent_of_pane', {agentId:'a1', guest:false})` makes `api.agents.ofPane!('%7', [4242, 1])` equal that,
      asked as `('agent_of_pane', {pane:'%7', ancestors:[4242,1]})`;
    - `{agentId:'kim', guest:true}` comes back as it is;
    - `{agentId:null}`, `{agentId:'a1'}`, `{error:'UNKNOWN_QUERY'}` and a rejected ask each give `null`.
  - `a core that never answers a pane's agent is no agent after 10 s` (fake timers, as `agentBrowserProcess.spec.ts`
    does).
- [ ] **Step 2: Run** `npx vitest run src/services/devicesProcess.spec.ts`. Expected: FAIL (`ofPane` is undefined).
  Commit red: `devices: ask the core whose agent a pane is (red) (#5214)`.
- [ ] **Step 3: Implement** `paneAgent.ts`, and call it from both processes.
- [ ] **Step 4: Run** `npx vitest run src/services/devicesProcess.spec.ts src/services/agentBrowserProcess.spec.ts`.
  Expected: PASS, with the browser's `ofPane` tests unchanged.
- [ ] **Step 5: Commit:** `devices: agents.ofPane, one helper with the browser's process (#5214)`.

### Task 4: The module names its caller by its pane (`cable/eye/eye.ts`, `eyeWire.ts`)

**Depends on:** Task 1.

**Files:** Modify `cli/src/cable/eye/eyeWire.ts`, `eyeWire.spec.ts`, `eye.ts`, `eye.spec.ts`,
`docs/plans/2026-12-11-eye-host-design.md` (the caller section, lines 150-162: one paragraph pointing to #5214's spec,
since the session path is gone).

**Interfaces:**
- **Consumes:** `engineName` (`lib/agentNames.ts`, unchanged) and `engineLab` (`lib/engineLabs.ts`, Task 1).
- **Produces:**
```ts
// eyeWire.ts
export const EYE_ANCESTORS_MAX = 32
EYE_WHY.guest = "The Eye is for this computer's own agents."
EYE_WHY.unnamed = "The Eye can't name this engine."
// eye.ts
export interface EyeDeps {
  // … as today, plus:
  /** core.agents.ofPane: the live agent of [pane], held to [ancestors], and whether it is a guest's. Never rejects. */
  ofPane(pane: string, ancestors: number[]): Promise<{ agentId: string; guest: boolean } | null>
}
// EYE_ENGINES and its type are removed.
```
- **Rules:**
  - `ASK_FIELDS = {type, key, kind, secs, pane, ancestors}` and `SHOW_FIELDS = {type, text, pane, ancestors}`.
  - `pane` is a string of at most 64 characters matching `/^%\d{1,9}$/` or `PTY_HOST_PANE`.
  - `ancestors` is an array of 1 to `EYE_ANCESTORS_MAX` positive safe integers.
  - Anything else is `REFUSED`, as today.
  - `askerOf({pane, ancestors})` gives an `EyeAsker` or the refusal's why, in this order:
    1. `ofPane` gives `null`: `notAgent`.
    2. `guest`: `guest`.
    3. Refresh the view (≤ 1 s, as today) and find the agent by `agentId`. Not found: `notAgent`.
    4. `engineLab(agent.engine)` is `undefined`: `unnamed`.
    5. Otherwise `{agentId, agent: shownName(displayName), engine: engineName(engine), lab}`.
  - Every refusal is `done: 5`, for `eyeAsk` and `eyeShow` alike.
  - `sameRequest` compares `pane`, `ancestors` (element by element), `kind` and `secs`.
  - `BODY_MAX_BYTES = 1024`, with its comment recounted.
  - The header comment says who asks is the core's record of the agent on the asker's pane, proven by its parents (the
    threat model is unchanged: M2's fact 1). `NOTICE_SESSION` is no longer imported.

- [ ] **Step 1: Write the failing tests.**
  - In `eyeWire.spec.ts`: `names the pane refusals`: `EYE_WHY.notAgent`, `.guest` and `.unnamed` equal the three
    words above exactly.
  - In `eye.spec.ts`:
    - `Who` gains `pane` (`%8`, `%6`, `%3`) and `ancestors` (`[9001, <pane pid>, 1]`) and keeps `engine` for the
      view. `deps.ofPane` is a `vi.fn` mapping each `Who`'s pane to `{agentId, guest:false}`. `ask`/`show` send
      `pane`/`ancestors`.
    - Replace `a session the view does not list gets exit 5, after a refresh` with `a pane whose agent the view does
      not list gets exit 5, after a refresh`.
    - New, each asserting no `eye.look`/`eye.show` reached the fake Eye:
      - `a pane with no agent is exit 5 'Run it in a Harness agent.'` (`ofPane` gives `null`; `refresh` not
        called);
      - `a guest's agent is refused with its words` (`{agentId, guest:true}` gives `{done:5, why: EYE_WHY.guest}`
        for an ask and a show);
      - `terminal and an engine the list lacks are refused with theirs` (view engines `terminal`, `newcomer` and
        `constructor` each give `EYE_WHY.unnamed`);
      - `an agent of any engine is named by the list, on the Eye and in Activity`: a Grok agent's look gives
        `eye.look {…, agent:'Builder11', lab:'xAI', engine:'Grok'}`, and `status().activity` has `lab:'xAI'`;
      - `ofPane is asked with the pane and parents the command sent`.
    - Extend `bodies the command would not send are refused` with:
      - a body with `session`/`engine` in place of `pane`/`ancestors`;
      - pane `7`, `'%x'`, `'%1234567890'`, `'p'.repeat(65)`;
      - ancestors missing, `[]`, 33 pids, `[0]`, `[-1]`, `[1.5]`, `['1']`.
    - New: `the longest body the command sends fits`: an `eyeShow` of 60 ✓ with a pty-host pane and 32 pids of
      `4294967295`, and the longest `eyeAsk`, each `Buffer.byteLength(JSON.stringify(body)) <=
      eyeAsk.maxBytes`, and `maxBytes === 1024`.
  - Keep the spec's names literal (`'xAI'`, `'Grok'`): do not import `lib/agentNames.ts` or `lib/engineLabs.ts` in
    `eye.spec.ts`, so it does not become a core spec.
- [ ] **Step 2: Run** `npx vitest run src/cable/eye/eyeWire.spec.ts src/cable/eye/eye.spec.ts`. Expected: FAIL.
  Commit red: `eye: the module names its caller by its pane (red) (#5214)`.
- [ ] **Step 3: Implement** in `eyeWire.ts` and `eye.ts`. Rewrite the host spec's caller paragraph.
- [ ] **Step 4: Run** the same command. Expected: PASS. `npm run typecheck` names only `services/devices.ts` and its
  spec (Task 5), `eye/command.ts` and its specs (Tasks 6 and 7).
- [ ] **Step 5: Commit:** `eye: the module asks the core whose pane asks; EYE_ENGINES goes (#5214)`.

### Task 5: The devices hand the module `ofPane` (`services/devices.ts`)

**Depends on:** Task 4.

**Files:** Modify `cli/src/services/devices.ts`, `cli/src/services/devices.spec.ts`.

**Interfaces:** `createEye({ …, ofPane: (pane, ancestors) => (core.agents.ofPane?.(pane, ancestors) ??
Promise.resolve(null)).catch(() => null) })`. The comment says that on Windows `core` is the core's own API (the devices
run in its process), and elsewhere it is the devices process's, which asks the core (Task 3).

- [ ] **Step 1: Write the failing tests** in `devices.spec.ts`, in the Eye's `describe` (`withEye`):
  - `fakeCore` gains `ofPane: vi.fn(…)` mapping `%8` to Builder08 and `%6` to Builder06. `ask`/`show` send
    `pane`/`ancestors`.
  - New: `the Eye asks the core whose agent is on the asker's pane, with its parents`. A look from `%8` with `[9001,
    4242, 1]` gives `core.agents.ofPane` called with exactly those, and `eye.look` names Builder08, Claude Code,
    Anthropic.
  - New: `a core with no ofPane is no agent`. `fakeCore` without it gives the done line `{done:5, why:'Run it in a
    Harness agent.'}`.
  - The handler test at line ~1114 expects `maxBytes: 1024` for `eyeAsk` and `eyeShow`.
- [ ] **Step 2: Run** `npx vitest run src/services/devices.spec.ts -t "Eye|eye|handlers"`. Expected: FAIL. Commit
  red: `devices: the Eye's caller is the core's agent of its pane (red) (#5214)`.
- [ ] **Step 3: Implement** the one dep.
- [ ] **Step 4: Run** `npx vitest run src/services/devices.spec.ts src/services/inline.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit:** `devices: hand the Eye the core's ofPane (#5214)`.

### Task 6: `harness eye` sends its pane (`eye/command.ts`)

**Depends on:** Task 4 (`EYE_ANCESTORS_MAX`).

**Files:** Modify `cli/src/eye/command.ts`, `cli/src/eye/command.spec.ts`, `cli/src/cli.ts` (drop `cwd:`),
`docs/cli.md` (the `harness eye` row).

**Interfaces (produces):**
```ts
type CallerPane = { pane?: string; ancestors?: number[]; refused?: string }
export interface EyeCommandDeps {
  dataDir: string
  env: NodeJS.ProcessEnv
  out(line: string): void
  err(line: string): void
  ask?: typeof askDevices
  stream?: typeof streamDevices
  key?: () => string
  /** The pane this command runs in, proven by its parents: windowsRunningPane(env.HARNESS_PANE) on Windows,
   *  runningPane(env) elsewhere (lib/callerPane.ts). */
  pane?: () => Promise<CallerPane>
}
```
- **Rules:**
  - After the words are parsed, and before anything is sent, take the pane.
  - `refused` (the pane can't be proven: `ps` or tmux unreadable, as in Codex's sandbox, or a `TMUX_PANE` naming
    another pane): stdout is that `refused` text as `callerPane.ts` gives it (`UNPROVEN` or `NAMED_ANOTHER`), exit 5,
    nothing sent. These are the words `harness browser` prints, so the agent runs it again outside the sandbox.
  - No `pane` or no `ancestors`, with nothing refused: stdout `EYE_WHY.notAgent`, exit 5, nothing sent.
  - Otherwise the caller is `{pane, ancestors: ancestors.slice(0, EYE_ANCESTORS_MAX)}`, sent with `eyeAsk` and
    `eyeShow` in place of `{session, engine}`.
  - Nothing else of the environment or folder leaves the process.
  - The header comment: an agent of any engine, in its own Harness pane.
  - `docs/cli.md`:
    - "(Claude Code or Codex)" becomes "of any engine";
    - exit 5 lists:
      - `Run it in a Harness agent.` (outside its own Harness pane);
      - the pane proof's own words when the pane can't be proven (a sandbox), as for `harness browser`;
      - `The Eye is for this computer's own agents.`;
      - `The Eye can't name this engine.` (a plain terminal).

- [ ] **Step 1: Write the failing tests** in `command.spec.ts`. The `eye()` helper drops `cwd` and passes `pane: async ()
  => PANE` by default, with `PANE = { pane: '%7', ancestors: [9001, 4242, 1] }` and `env: {}`.
  - Replace `outside an agent's session it exits 5 and sends nothing` with `with no pane it exits 5 'Run it in a
    Harness agent.' and sends nothing`. Cover `{}` and `{pane:'%7'}` with no ancestors. Each gives code 5, `out =
    [EYE_WHY.notAgent]`, and `stream` and `ask` never called.
  - New: `a pane that can't be proven exits 5 with the proof's own words, as harness browser does, and sends
    nothing`:
    - `{refused: UNPROVEN}` (Codex's sandbox; `UNPROVEN` imported from `lib/callerPane.ts`) gives code 5 and `out =
      [UNPROVEN]`;
    - `{refused: 'This command names a pane it does not run in. …'}` gives code 5 with that text;
    - `stream` and `ask` are never called, and `out` never holds `EYE_WHY.notAgent`.
  - Replace `each run sends a new 32-hex key, its session and engine, and nothing else of its environment` with `each
    run sends a new 32-hex key, its pane and parents, and nothing else of its environment`. Use `env: {HOME:'/home/me',
    SECRET:'x', CLAUDE_CODE_SESSION_ID:'s', CODEX_THREAD_ID:'t'}`. Expect exactly `{type:'eyeAsk', key, kind:'look',
    pane:'%7', ancestors:[9001,4242,1]}`, and the listen and show bodies likewise.
  - New: `a chain of 40 parents sends the nearest 32`.
  - New: `the module's guest and unnamed whys are printed as they come, exit 5`: a done line `{done:5,
    why:EYE_WHY.guest}`, and the same for `unnamed`.
  - Update the bodies in `show answers shown (0)…` and `-- ends the flags…` to `pane`/`ancestors`.
- [ ] **Step 2: Run** `npx vitest run src/eye/command.spec.ts`. Expected: FAIL. Commit red: `harness eye: send the
  pane, not a session (red) (#5214)`.
- [ ] **Step 3: Implement.**
  - The default `pane`: `process.platform === 'win32' ? windowsRunningPane(env.HARNESS_PANE) :
    Promise.resolve(runningPane(env))`.
  - Remove the `noticeCaller` import and `cwd`. Update `cli.ts` and the `docs/cli.md` row.
- [ ] **Step 4: Run** `npx vitest run src/eye/command.spec.ts src/devices/notice.spec.ts` and `npm run typecheck`.
  Expected: PASS. Typecheck names only `command.windows.real.spec.ts` (Task 7).
- [ ] **Step 5: Commit:** `harness eye: any engine's agent, by its proven pane (#5214)`.

### Task 7: Windows, over the real pipe (`command.windows.real.spec.ts`)

**Depends on:** Task 6. **Runs:** on Windows only (the Windows job runs it, `scripts/ci-plan.py:126`).

**Files:** Modify `cli/src/eye/command.windows.real.spec.ts`.

- [ ] **Step 1: Change the test** `the command reaches eyeAsk and eyeShow over the devices pipe`:
  - `AGENTS[n]` gains a pty-host pane `p1:%${n}`.
  - `createEye` gets `ofPane: async (pane, ancestors) => ancestors.includes(process.pid) ? (agent of pane) : null`.
  - Each `run(n, …)` passes `pane: () => windowsRunningPane(AGENTS[n-1].pane, async () => ROWS)`, where `ROWS` is
    this process and a parent as `ProcessRow`s. The parent's `startMarker` (`w:<n>`) is earlier than this process's,
    as `callerPane.spec.ts` builds them. So the pane is proven as Windows proves one.
  - Two more runs, each sending nothing:
    - `windowsRunningPane(undefined, async () => ROWS_UNDER_PTY_HOST)` (the chain holds `harness-pty.exe`, so the pane
      is refused): exit 5 with `UNPROVEN`;
    - `windowsRunningPane(undefined, async () => ROWS)` (a person's terminal): exit 5 with `EYE_WHY.notAgent`.
  - `env` becomes `{}`.
- [ ] **Step 2: Run** `npm run typecheck` (it fails before the change, as the spec still passes `cwd` and a session
  env). On a Windows machine: `npx vitest run src/eye/command.windows.real.spec.ts`. Expected: PASS. On macOS it is
  skipped (`describe.runIf(win32)`), and the PR names the Windows job's run as its evidence. Commit red then green:
  `harness eye: Windows proves the pane over the real pipe (#5214)`.

### Task 8: End to end, in the agent's own pane (`e2e/eye.e2e.ts`)

**Depends on:** Tasks 2-6. **Platforms:** macOS and Linux (tmux).

**Files:** Create `cli/e2e/harness/paneRunner.ts`. Modify `cli/e2e/agentBrowser.e2e.ts`, `cli/e2e/eye.e2e.ts`.

**Interfaces (produces), moved from `agentBrowser.e2e.ts:250-314`:**
```ts
/** [script] (a Node executable's text) with the pane runner after its shebang: in a TTY pane, it runs each command
 *  handed to its pane's folder as a child of the engine, writing <id>.pid at spawn, stdout and stderr live to
 *  <id>.out and <id>.err, and <id>.json {code, out, err} at exit. */
export function withPaneRunner(d: IsolatedDaemon, script: string): string
/** `harness <args>` run by the agent in its own pane: its pid once spawned, its stderr so far, and its end. */
export function startInPane(d: IsolatedDaemon, client: LocalClient, agentId: string, args: string[],
  env?: Record<string, string>): { pid: Promise<number>; err(): string; done: Promise<{ code: number; out: string; err: string }> }
export const inPane: (d: IsolatedDaemon, client: LocalClient, agentId: string, args: string[],
  env?: Record<string, string>) => Promise<{ code: number; out: string; err: string }>   // startInPane(…).done
```
The command line stays `cd <CLI_ROOT> && exec [env K=V …] <node> <bundle | --import tsx src/cli.ts> <args>`, so the
pid is the command's own. `agentBrowser.e2e.ts` writes its `claude` with `withPaneRunner(d, fakeEngineShim('claude',
{...d.engineConfig}))` and uses `inPane`. It keeps no copy of the runner.

**`eye.e2e.ts`:**
- `fresh()` writes the pane-running `claude` (and, for the OpenCode test, `opencode`) before `d.start()`.
- Every ask runs through `startInPane`/`inPane` with `{ADAPTER_DATA_DIR: d.dataDir}`. That is the isolated daemon's
  data folder, which a person's pane finds by default. It is no identity. `caller()` and the env-based `run` for agents
  go.

- [ ] **Step 1: Write the failing tests** in `eye.e2e.ts`. Update the header comment.
  - The four existing tests (look, Eye off, killed mid-transfer, devices restart) ask from the agent's pane. The kill
    uses `process.kill(await started.pid, 'SIGKILL')`. `looking()` reads `started.err()`.
  - `an OpenCode agent's look reaches the Eye as OpenCode, from Anomaly`:
    - `OPENCODE_PATH`, `OPENCODE_DATA_DIR` and `OPENCODE_PLUGIN_DIR` are set as `eagerOpenCode.e2e.ts:34-38` sets
      them.
    - The fake `opencode` is `withPaneRunner(d, <its --version 'opencode v1.0.18', --help, models and launch branches
      from eagerOpenCode.e2e.ts:40-69>)`. An `api` call answers exit 2.
    - Create the agent (`engine:'opencode'`), wait for `status:'active'` with a `tmuxPane`, and rename it `Bench
      opencode`.
    - Its look gives `eye.look {…, agent:'Bench opencode', lab:'Anomaly', engine:'OpenCode', kind:'look'}`, and
      `dial_status.eye.activity` has `lab:'Anomaly'`.
  - `a plain terminal's command is refused: 'The Eye can't name this engine.'`:
    - Create `engine:'terminal'` and wait for its shell (`terminal_info`, as `shells.e2e.ts` does).
    - `d.tmux.run('send-keys', '-t', pane, '-l', "<node> <cli> eye look >'<root>/t.out' 2>'<root>/t.err'; echo $?
      >'<root>/t.code'")`, then `Enter`.
    - Wait for `t.code`: `5`, with `t.out` = `The Eye can't name this engine.` The Eye heard no `eye.look`.
  - Rewrite `outside a Harness agent the command exits 5 'Run it in a Harness agent.'`. Run from the test process, as
    today, with `TMUX` and `TMUX_PANE` removed from the child's environment. The checks:
    - **With `TMUX_PANE` set to the agent's own pane id** (a copied id): `look` and `show` each give code 5, with `out`
      containing `Run it as your harness gave it`. This is deterministic: whether or not the test runs in a person's
      tmux pane, `callerPane` refuses it (`NAMED_ANOTHER` or `UNPROVEN`), and both texts hold those words.
    - **With no pane:** code 5. `out` is `Run it in a Harness agent.` when the test process has no tmux among its
      parents. Under a developer's tmux the proof may refuse instead (`UNPROVEN`), so accept either and say why in a
      comment. Command tests (Task 6) pin each case exactly.
    - In every case, no `eye.look`.
- [ ] **Step 2: Run** `TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/eye.e2e.ts`. Expected: FAIL. On
  the red commit, before Tasks 2-6 the pane asks get exit 5. Commit red: `e2e: harness eye from the agent's own pane,
  OpenCode and a terminal (red) (#5214)`.
- [ ] **Step 3: Implement** `paneRunner.ts`, and move `agentBrowser.e2e.ts` onto it.
- [ ] **Step 4: Run** `TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/eye.e2e.ts e2e/agentBrowser.e2e.ts`.
  Expected: PASS. `agentBrowser.e2e.ts` runs only where no Podman sits at an installer's path; none is on this Mac
  Studio. If the OpenCode agent never reaches `active` with a pane, switch that test to the fake Codex shim (the
  daemon's own `bin/codex` wrapped by `withPaneRunner`), and give the reason in the PR body.
- [ ] **Step 5: Commit:** `e2e: one pane runner for the browser and the Eye (#5214)`.

### Task 9: Does the longest name fit the Eye's screen? (no code)

**Depends on:** none. No firmware change, and nothing committed.

- [ ] **Step 1:** `git fetch origin feat/5162-eye-m1`. Then `git worktree add --detach
  /private/tmp/claude-501/eye-m1-fit origin/feat/5162-eye-m1` (a scratch worktree; removed at Step 4).
- [ ] **Step 2:** Read `devices/harness-eye/firmware/test/test_eye_screens.c`
  (`looking_names_asker_and_lab`, `long_names_stay_on_glass`) and `test/eye_render.c` (`looking:long`).
- [ ] **Step 3:** In the scratch worktree only, set `eye_render.c`'s view to agent `Hermes harness 12-11 15:26`,
  lab `Nous Research` and engine `Hermes`, then to agent `Bench watcher`, lab `Command Code` and engine `Command Code`.
  `bash test/eye_render.sh <scratch>/out` builds it. Render `looking` and `listening@0`, and print the scene's text runs
  (as `text_with` reads them) to see whether each line holds `…`. Convert the PPMs to PNG for the record.
- [ ] **Step 4:** Record on #5214, in one comment, and in the PR body:
  - for each name, whether it fits whole or is cut with `…`, and where (the agent part, or the lab);
  - the two PNGs (pushed to `assets/5214-eye-every-engine`, linked `blob/…?raw=true`).

  Then `git worktree remove --force /private/tmp/claude-501/eye-m1-fit`.

### Task 10: Local gates and the PR's evidence

- [ ] **Step 1:** From a clean tree at the final commit, `python3 scripts/local-checks.py --list
  $(git diff --name-only origin/main...HEAD)`. For this branch it gives **cli-core** (`npm run test:core`, macOS),
  which is required. Run any other check it lists too.
- [ ] **Step 2:** `python3 scripts/local-checks.py --run`, and paste its fence into the PR body before the push.
- [ ] **Step 3:** The PR body has:
  - each task's red-then-green test;
  - the e2e run (Task 8) and the Windows job's run of `command.windows.real.spec.ts` (Task 7);
  - the screen fit (Task 9);
  - the platforms: macOS, Linux, Windows;
  - the new copy for Diego: `The Eye is for this computer's own agents.` and `The Eye can't name this engine.`.
    `Run it in a Harness agent.` and `callerPane.ts`'s `UNPROVEN` are existing copy;
  - the core change: only the one entry in `core/devicesLink.ts`. The labs are outside the core (`lib/engineLabs.ts`),
    and `lib/agentNames.ts` is untouched.
