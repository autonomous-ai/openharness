# Windows: uninstall and reinstall tell the truth: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing test alone), then the code commit. A task with no failing test is one commit. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A start or a reinstall whose daemon did not come up never exits 0, an uninstall that leaves a file never says
it is gone, a Claude Code pane that never got a prompt closes, and uninstall takes out the harness-device plugin Harness
turned on.

**Architecture:** One pull request, three items that share files in `lib/uninstall/` alone. Item 1 (tasks 8-15): an
inline removal pass beside the last step, one `lib/startReport.ts` that says whether a started daemon works, exit code 6,
and two checks in install.ps1. Item 2 (tasks 1-7): the core's own absent-leaf proof (PR 4682) stands in for the
transcript's at the stop. Item 3 (tasks 16-21): the engines' own commands, as `harness device claude|codex disable` runs
them, from a new `lib/uninstall/dialPlugin.ts`.

**Tech stack:** TypeScript (Node 22/24), Vitest, Windows PowerShell 5.1, the e2e harness (`IsolatedDaemon`, the fake
Claude Code).

**Spec:** [docs/plans/2026-11-30-win-uninstall-truth-design.md](2026-11-30-win-uninstall-truth-design.md)

## Global constraints

- Base `origin/main` aa9e2aea23, branch `fix/win-uninstall-truth`. Run CLI commands from `cli/`.
- `cli/src/architecture.coreFiles.txt` does not change: no core file gains an import that is not a line of it already.
  Core files that change: `engines/transcriptBindings.ts`, `lib/captureResumeIdentity.ts`, `lib/stopAgentService.ts`,
  `lib/sessionCheckpoint.ts`, `lib/closeAgentService.ts`, `lib/purgeAgentService.ts`, `core/agents/close.ts`,
  `core/agents/lifecycle.ts`, `lib/computerIdentity.ts`, and `engines/kit/hookReview.ts` (`export` added to four
  helpers, no code). `src/harnessd/`, `lib/registry.ts`, `lib/daemonState.ts` and `core/main.ts` do not change.
- **Absent (decision A)** is a certain ENOENT alone, under a root that is really there, the project folder real or
  itself the proven absent leaf of that root. EACCES, EPERM, a timeout, a missing root, a link, another owner, another
  shape or another name: held. The file's name is this session's (`namedForSession`).
- Only a person's own `agent_close`, `agent_delete` and `agent_purge` take it: the new option is `byPerson`. The close the
  timer of an `after_task` runs is the person's own, deferred, and takes it too, with exactly the retries and bounds the
  timer has today. Held as today: `agent_worktree_delete`, the agent cleanup (`core/api.ts` `closeStarted`), and an
  `agent_close` with `onlyIfHidden`.
- Nothing deletes a record because a file is absent. A close never deletes or overwrites an earlier checkpoint of the
  conversation that holds a source while its file is absent, nor with what the engine wrote as it exited from such a
  close. Only the `agent_purge` a person reviewed deletes one.
- Decided (orchestrator, 2026-11-30): an engine not found while its plugin is on is a `·` note and exit 0 (item 3);
  `install.ps1 -App` does not run the early check (item 1, a); a failed restart that `harness service install` then repairs
  is exit 0, with both lines printed (item 1, b).
- The dial skill goes only when its text is exactly `DIAL_SKILL`; the `openharness` marketplace only when its source is
  Harness's folder and no other plugin of it is installed. No VS Code, Cursor or Orca plugin. `dial-skill.json`'s
  removal mark is never written by uninstall. Every engine command bounded (15 s a call as today, 120 s for the step).
- `install.ps1`: pure ASCII, Windows PowerShell 5.1, under `irm | iex` and as a file; `-Desktop` keeps exit 0. The line
  `Harness could not be installed. The step that failed: <step>.` and the reason on the next line are read by Desktop
  (`environment_provisioner.dart`) and Harness Device (`install.rs`): their words and order do not change.
- Never "delete it" about `computer-id`: the backend binds this computer by it.
- `atomicWriteFile` does not change; `hn.exe` is not in this pull request; the DELETE_PENDING cause is not hunted.
- Tests: red first, at the layer where the behavior lives; no fixed sleeps (fake clocks and injected waits); never the
  developer's `~/.harness`, `~/.claude`, `~/.codex`, daemon (18473) or tmux. No CPU-hog loops on this Mac.
- No daemon log line carries a path, an id or an error's words (`architecture.failureLogs.spec.ts`). Copy short, docs in
  English, comments say why.
- `CHANGELOG.md` is the provider protocol's and is not touched.

## Review focus

1. A `/clear` in a running pane: the new conversation's file is not written, the old one's is. The close must take the
   new one as nothing and leave the old file alone (task 7, case 4).
2. A Claude home the person moved (a second root from the home catalog): the absent leaf under it passes like the
   default's (task 1, `admits … under a moved home`).
3. `harness start --restart` while the cause is still there: exit 1 with the sentence again, not "started" (task 10).
4. A second `harness uninstall` after one that left something: the plugin step starts no process and the inline pass
   reports only what is still listed (tasks 14 and 20, `run again`).
5. A config.toml with CRLF, and one reached through a link: only the plugin's tables go, every other byte and the link
   stay (task 16).

---

## Item 2: a Claude Code pane that never got a prompt

### Task 1: The unwritten transcript's proof, for a session

**Effort:** xhigh. **Depends on:** none.

**Files:** Modify `cli/src/engines/transcriptBindings.ts`. Test `cli/src/engines/transcriptBindings.spec.ts`,
`cli/src/engines/transcriptBindings.win32.spec.ts`.

**Produces:**
```ts
export interface UnwrittenTranscript { path: string; key: string; verify(): void }
/** [path] is [sessionId]'s own transcript and is a proven absent leaf under a root the core holds. null: the file is
 *  there, another engine's layout, another name, or a shape that is not admitted. Throws IdentityReadUnavailable when
 *  anything on the way could not be read for certain. */
export function unwrittenTranscriptEvidence(engine: AgentEngine, sessionId: string, path: string, profile?: string): UnwrittenTranscript | null
```
`key` is `nativeFileKey` of the matching root, `path` is `join(root.path, basename(dirname(path)), basename(path))`.
`verify()` earns the whole proof again with a fresh budget (as `controlTranscriptEvidence.verify` does) and throws
`nativeUnavailable('the unwritten transcript appeared or its root changed')` when it is null or its `key` differs. A
project folder made meanwhile, with no file in it, still verifies.

- [ ] **Step 1: failing tests** in `transcriptBindings.spec.ts`, beside `admits an unwritten Claude transcript …`, with
  its helpers (`projects`, `announced`, `write`, `opening`, A, B):
  - `it.each(['present', 'absent'])('proves a session\'s unwritten transcript, its folder %s')`: not null, `.verify()`
    does not throw, and after `mkdirSync(dirname(announced()))` (absent case) still does not throw.
  - `'is revoked by the file that appears'`: proof, `write(announced(), opening(A))`, `expect(() => proof.verify()).toThrow('appeared')`,
    and a new call answers `null`.
  - `'is none for another name, another engine, or a file that is there'`: `B`'s id on A's path, `'codex'`, `'x.jsonl'`,
    a written file, each `toBeNull()`.
  - `'is none before its root exists'` → `null`; `it.each(['EACCES', 'EPERM', 'ETIMEDOUT'])('holds a transcript whose folder answers %s')`:
    mocked `fs.lstatSync` throws that code at `dirname(announced())`; expects a throw with `code: 'IDENTITY_UNAVAILABLE'`.
  - `'holds past its time'`: `vi.spyOn(performance, 'now')` advanced past `NATIVE_EVIDENCE_MS` on the second read →
    throws `deadline`.
  - `it.each(['link', 'owner', 'dot step'])('holds … %s')`, as the existing refusals, through this function.
  - `'holds a root replaced between two reads'`: proof, `renameSync(projects(), …)`, a new folder at its place → throws.
  - `'admits a session\'s unwritten transcript under a moved home'`: a second root from the Claude home catalog (as the
    file's other moved-home case sets one).
  - win32 spec: `'proves a name of another case, and holds a junction'` with `announced` upper-cased name.
- [ ] **Step 2: run** `npx vitest run src/engines/transcriptBindings.spec.ts src/engines/transcriptBindings.win32.spec.ts`
  → FAIL, `unwrittenTranscriptEvidence is not a function`. Commit red.
- [ ] **Step 3: implement.** Layout gate `sessionStoreOf(engine)?.byId.layout === 'projects'`, then `namedForSession`,
  then `transcriptEvidence(engine, path, profile, 'derived')`: `proof.valid && proof.files.file(path, true) === null`.
- [ ] **Step 4: run** the same files, then `src/engines/sessionStore.golden.spec.ts` → PASS, goldens unchanged. Commit.

### Task 2: The stop takes it, once a person asks

**Effort:** xhigh. **Depends on:** 1.

**Files:** Modify `cli/src/lib/captureResumeIdentity.ts`, `cli/src/lib/stopAgentService.ts`. Test
`cli/src/lib/captureResumeIdentity.spec.ts`, `cli/src/lib/stopAgentService.spec.ts`.

**Consumes:** task 1. **Produces:**
```ts
captureResumeIdentity(session: RegisteredSession, platform?: NodeJS.Platform, byPerson?: boolean): Promise<RegisteredSession>  // byPerson false by default
interface StopAgentOptions { …; /** A person's own agent_close, agent_delete or agent_purge: a conversation whose transcript is a
  proven absent leaf has nothing to keep (docs/plans/2026-11-30-win-uninstall-truth-design.md). Never a stop Harness does by itself. */ byPerson?: boolean }
```

Rules the code must hold:
- capture: after `verifiedPath`, `findResumedTranscript` and the Pi case, and only with `byPerson` and a bound
  `transcriptPath`: a proof → the session as it is (`toBe(row)`), else today's hold. A row with no path stays held.
- stop: the proof is made of `s` (the row the stop acts on, whichever of `current` and `captured` it is), never of the
  captured copy: `const unwritten = options.byPerson && !guest && s.sessionId && s.transcriptPath ? unwrittenTranscriptEvidence(s.engine, s.sessionId, s.transcriptPath, s.codexHome ?? undefined) : null`,
  and `transcript = unwritten ?? controlTranscriptEvidence(…)` as today.
- One latch, `let left = false`. `verifyTranscript` returns at once when `unwritten && left`. `left = true` is set in
  the `kill` callback after both checks and right before `signalAgentProcess`, and again once `terminateDeletedAgent`
  answered anything but `failed` and `not-ours` (an engine that had gone by itself was never signalled). So the proof is
  read again at `checkpoint before`, `beforeStop`, `stopNative`, and each signal up to and including the engine's, and
  never after: not at a member's signal, SIGKILL, the pane kill, `forgetSession` or publication.
- `checkpoint(s, 'after')` is not called in a stop that holds `unwritten`, and in that one alone: what `before` left is the
  record, an earlier checkpoint with a source among it, and a file the engine wrote as it exited stays on disk under the
  id and path the row keeps. A `byPerson` stop of a conversation whose file is there calls both phases, as today.

- [ ] **Step 1: failing tests, capture** (add `unwrittenTranscriptEvidence: vi.fn()` to the file's mock of
  `transcriptBindings.js`; null by default):
  - `'takes a bound transcript that is a proven absent leaf as it is, once a person asks'` → `toBe(row)`.
  - `'holds it for a stop Harness does by itself'` (byPerson false, the proof never asked).
  - `'prefers a file found elsewhere to the proof'` (findResumedTranscript answers) → that path.
  - `'holds a row with an id and no path'`; `'passes on the proof\'s own refusal'` (throws IdentityReadUnavailable).
- [ ] **Step 2: failing tests, stop** (partial mock: `unwrittenTranscriptEvidence: vi.fn()`; rows as the file's own,
  engine `claude`):
  - `'stops a conversation whose transcript is a proven absent leaf, and keeps its id and path'`: `stoppedAgents.get`
    has both, the pane was killed, `controlTranscriptEvidence` not called.
  - `it.each(['checkpoint', 'beforeStop', 'stopNative', 'signal'])('holds it when the file appears at %s, before the engine is signalled')`:
    `verify` throws from that fence on → rejects `IDENTITY_UNAVAILABLE`, no signal sent (`signalAgentProcess` spy), row live.
  - `it.each(['a member\'s signal', 'SIGKILL', 'the pane kill', 'publication'])('never refuses once the engine was signalled: %s')`:
    `verify` throws from that point on → resolves, retired.
  - `'never refuses when the engine had gone by itself'`: `terminateDeletedAgent` → `gone` with no signal, verify throws after.
  - `'saves no checkpoint of its own after the engine left'`: phases called `['before']`.
  - `'keeps an earlier checkpoint that holds a source, whatever the engine wrote as it exited'` (the red one of this rule
    here): an earlier manifest and history on disk (a real `SessionCheckpointStore` in a throwaway folder, saved while the
    file was there, then the file removed), `terminateDeletedAgent` writes a new short transcript at that path,
    `checkpoint` saves through that store at `after` alone → resolves, manifest and history byte for byte as they were.
  - `'saves both phases for a person\'s close of a conversation whose file is there'` (a guard, green before: no proof,
    `['before', 'after']`).
  - `'proves the row the stop acts on'`: capture answers another id than the registry's current row; the proof's
    arguments are the current row's.
  - `'asks no proof without byPerson'` → today's refusal.
- [ ] **Step 3: run** `npx vitest run src/lib/captureResumeIdentity.spec.ts src/lib/stopAgentService.spec.ts` → FAIL. Commit red.
- [ ] **Step 4: implement; run** the two files, then `npm run test:resume` → PASS at 100%. Commit.

### Task 3: The checkpoint saves the screen alone

**Effort:** xhigh (data). **Depends on:** 1.

**Files:** Modify `cli/src/lib/sessionCheckpoint.ts`. Test `cli/src/lib/sessionCheckpoint.spec.ts`.

**Produces:** `SessionCheckpointStore.keepsConversation(s: RegisteredSession): boolean`: the manifest of this exact
conversation names a `source` and its history file is there; no manifest → false; a manifest that cannot be read or is
another conversation's → true (never "none kept" from what is not known).

Rules: `save` asks `unwrittenTranscriptEvidence` for a bound path before `controlTranscriptEvidence`. Proven: the same
branch as an unwritten Pi chat (the terminal's screen is the history file, `source: null`), `unwritten.verify()` right
before the manifest is published. With `previous?.source`: nothing but `saveScreen()`, so the manifest and the history
stay byte for byte, and a missing screen is then no failure.

- [ ] **Step 1: failing tests** (a Claude row under a throwaway `CLAUDE_PROJECTS_DIR`, as `claude` cases elsewhere stub it):
  - `'saves the screen alone for a conversation whose file is a proven absent leaf'`: manifest `source` null, the history
    file holds `screen`.
  - `it.each(['with a screen', 'without one'])('never deletes or overwrites an earlier checkpoint that holds a source: %s')`
    (the red one of this rule here: both reject today): save with the file, delete the file, save again, twice →
    manifest bytes equal, its `.history` file the only one and byte for byte, `.screen.json` new only when a screen was
    given; `keepsConversation` true.
  - `'copies the conversation once the file is written'`: absent save, write the file, save → `source` is the file.
  - `it.each(['EACCES', 'a link', 'another name'])('refuses … as before: %s')` → `IDENTITY_UNAVAILABLE` or today's error, manifest unchanged.
  - `'refuses a file that appears before it publishes'` → rejects, no manifest written.
  - `'keeps none only when it knows'`: no manifest → false; a broken one → true.
- [ ] **Step 2: run** `npx vitest run src/lib/sessionCheckpoint.spec.ts` → FAIL. Commit red. **Step 3: implement; run**
  it and `src/lib/sessionCheckpoint.sqlite.spec.ts` → PASS. Commit.

### Task 4: agent_close

**Effort:** high. **Depends on:** 2, 3.

**Files:** Modify `cli/src/lib/closeAgentService.ts`, `cli/src/core/agents/close.ts`. Test
`cli/src/lib/closeAgentService.spec.ts`, `cli/src/core/agents/close.spec.ts`, `cli/src/core/agents/closeCleanup.spec.ts`.

**Consumes:** `StopAgentOptions.byPerson`, `keepsConversation`, `unwrittenTranscriptEvidence`. **Produces:**
`AgentCloseRequest.byPerson?: true`.

Rules: `createCloseRequests.close` sets `byPerson: true` unless `onlyIfHidden === true`, and `tick` sets it on the `idle`
request it makes; nothing else sets it. The plan's record gains no field (`registry.ts` is not touched): only an
`after_task` makes a plan, `closeStarted` asks `idle` or `now` alone, and one with `onlyIfHidden` is answered `UNSUPPORTED`, so
every plan, one saved before this release too, is a person's. Nothing else of `tick` changes: `IDENTITY_UNAVAILABLE` and a
thrown read keep the plan `waiting` for the next 5 s tick, `SESSION_NOT_IDLE` leaves it, any other error makes it `failed` and
ends it. No new retry comes of this: what can still throw `IDENTITY_UNAVAILABLE` with the proof is before the engine's
signal, where the missing file throws it today, and a failure after the signal is `STOP_UNCONFIRMED`, so `failed`.
`jobKey` includes `byPerson`, so a cleanup's close never answers a person's, and the timer's and a window's `idle` are one job. `attempt` passes `byPerson` to `stop`. `idle` and
`inspect` read the activity as today. `conversationEmpty` in `core/agents/close.ts`: for OpenClaw as today; else the row
has an unwritten transcript and `!sessionCheckpoints.keepsConversation(s)`. `ClosingDeps.sessionCheckpoints` becomes
`Pick<SessionCheckpointStore, 'save' | 'keepsConversation'>`.

- [ ] **Step 1: failing tests.**
  - closeAgentService: `'hands a person\'s close to the stop as one'` (`byPerson: true` in stop's options, absent without
    it); `'a cleanup\'s close in flight never answers a person\'s'` (two jobs); `'the close an after_task timer runs is the person\'s own'`
    (stop's options hold `byPerson: true`, for a plan made by a request, and for one read back by a new service);
    `'no plan is ever made for a close of hidden harnesses'` (a guard: `after_task` with `onlyIfHidden` → `UNSUPPORTED`, no `closePlan`);
    `it.each(['IDENTITY_UNAVAILABLE', 'STOP_UNCONFIRMED', 'HISTORY_NOT_SAVED'])('a deferred close refused with %s is tried as often as before')`:
    stop always rejects with it and `byPerson: true`; after ten more ticks 5 s apart, one `stop` a tick and `waiting` for the
    first, one `stop` in all and `failed` for the others; the file's existing deferred-close cases pass unchanged;
    `'answers withoutConversation for one whose store holds nothing'` (existing dep) stays.
  - close.spec: `'sends a person\'s agent_close as one, and a close of hidden harnesses as not'`;
    `'an unwritten conversation is empty unless an earlier checkpoint keeps one'` (true / false / a throwing proof → false
    through the service); closeCleanup.spec: the cleanup's `now` and `idle` keep no `byPerson`.
- [ ] **Step 2: run** `npx vitest run src/lib/closeAgentService.spec.ts src/core/agents/close.spec.ts src/core/agents/closeCleanup.spec.ts`
  → FAIL. Commit red. **Step 3: implement; run** them → PASS. Commit. (`npm run test:core` runs at the end, once.)

### Task 5: agent_delete

**Effort:** medium. **Depends on:** 2.

**Files:** Modify `cli/src/core/agents/lifecycle.ts`. Test `cli/src/core/agents/lifecycle.spec.ts`; only if its types or
an exact-arguments assertion need it: `cli/src/testing/socketCore.ts`, `cli/src/backendSocket.spec.ts`.

`createStopRequest`'s `stop` becomes `(agentId: string, options?: StopAgentOptions) => void | Promise<void>` and is
called `stop(target, { byPerson: true })`. `core/main.ts` already passes `lifecycle.stopAgent`.

- [ ] **Step 1: failing test:** `expect(stop.mock.calls).toEqual([['a1', { byPerson: true }], ['s9', { byPerson: true }]])`
  in both existing cases. **Step 2: run** `npx vitest run src/core/agents/lifecycle.spec.ts` → FAIL. Commit red.
  **Step 3: implement; run** it and `src/backendSocket.spec.ts` → PASS. Commit.

### Task 6: agent_purge

**Effort:** xhigh (data). **Depends on:** 1, 2.

**Files:** Modify `cli/src/lib/purgeAgentService.ts`. Test `cli/src/lib/purgeAgentService.spec.ts`,
`cli/src/lib/purgeAtFolderTrust.spec.ts`, `cli/src/lib/nativeHistoryDeletion.spec.ts`.

Rules: `request` passes `byPerson: true` to its stop; `worktreeRequest` does not. In `inspectNativeHistory`, `missing()`
first asks `unwrittenTranscriptEvidence(engine, id, path, profile)` and answers its `path` and `key`; null → today's
check unchanged (Codex and the rest keep `allowMissing: true`). `eraseNativeHistory` is unchanged: a file written since
the review refuses the deletion and the person reviews again.

- [ ] **Step 1: failing tests.**
  - nativeHistoryDeletion: `it.each(['present', 'absent'])('reviews a Claude conversation never written, its project folder %s')`:
    `missingFile` set, `bytes: 0`, `verify()` ok, and ok again after the folder is made; `'refuses the deletion of one written since the review'`
    (`verify()` throws, nothing unlinked); `it.each(['EACCES', 'a link', 'missing root'])('holds … %s')`.
  - purgeAgentService: `'deletes a pane that never got a prompt: what there is, and no transcript'` (inspect then delete,
    stop called with `byPerson: true`, `deleted: true`, checkpoint files gone); `'never deletes the record when the review was not asked'`
    (a worktree-only delete keeps it); `'a worktree delete\'s stop is not a person\'s close'` (no `byPerson`).
  - purgeAtFolderTrust: the existing exact assertion gains `byPerson: true`.
- [ ] **Step 2: run** the three files → FAIL. Commit red. **Step 3: implement; run** them and
  `src/lib/nativeConsumers.golden.spec.ts` → PASS. Commit.

### Task 7: End to end with a Claude that writes nothing before its first prompt

**Effort:** high. **Depends on:** 3, 4, 5, 6.

**Files:** Create `cli/e2e/unwrittenClaude.e2e.ts`. No product code; no change to the fake engine (`lateTranscript`).

Set up as `e2e/hookWait.e2e.ts` `fresh()` does. "Bound": the row has the waiting session's id and a transcript path that
is not on disk. Each case ends with the engine's pid gone (`IsolatedDaemon.alive`) and its pane out of `list-panes`.
1. `agent_close` now → `{ closed: true, withoutConversation: true }`; the stopped row keeps its session id.
2. `agent_delete` → `{ deleted: true }`; again with the project folder removed (`rmSync(dirname(transcript))`) first.
3. `agent_purge` inspect then delete → `deleted: true`, the row is in no list, with the project folder removed.
4. Review focus 1: first conversation released and one turn on it, `!clear`, the new one kept back: `agent_close` now
   closes, and the first transcript's bytes are unchanged.
5. Held: a project folder of mode 000 (skipped as root) → `IDENTITY_UNAVAILABLE`, the engine still runs.
6. Held: `agent_close` with `onlyIfHidden: true`.
7. `agent_close` `after_task`, once `inspect` answers `idle` (measured on the base: 1-2 s after the bind) → `{ deferred: true }`, then
   `agent_deleted` within 60 s (its frame, no sleep), and no `closePlan` left `failed`. On the base the plan stays `waiting`, "the
   saved conversation file is unavailable" (measured 2026-11-30).

- [ ] **Step 1:** write the file. **Step 2: prove it red on the base:** `git worktree add <scratch>/base aa9e2aea23`,
  copy the file in, link `node_modules`, `cd cli && TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/unwrittenClaude.e2e.ts`
  → cases 1-4 FAIL with `IDENTITY_UNAVAILABLE`, 7 with no `agent_deleted`, 5-6 pass; keep the output for the PR, remove that worktree. **Step 3:**
  the same command on this branch → PASS, three times in a row. One commit.

---

## Item 1: start, service install and install.ps1

### Task 8: What a started daemon came up as

**Effort:** high. **Depends on:** none.

**Files:** Create `cli/src/lib/startReport.ts`, `cli/src/lib/startReport.spec.ts`.

**Produces:**
```ts
export const START_READ_MS = 1_000
export const SERVICE_READ_MS = 10_000
export type DaemonCame = { works: true } | { works: false; reason: string }
export interface DaemonCameDeps {
  status(pid: number): { state: string; safeMode: string | null } | null   // readStatusFile(HARNESSD_STATUS_FILE, pid)
  marker(): { pid: number; error: string } | null                          // readSafeModeMarker
  now(): number
  sleep(ms: number): Promise<void>
}
export function daemonCame(pid: number, waitMs: number, deps?: DaemonCameDeps): Promise<DaemonCame>
export function nextStep(reason: string, platform: NodeJS.Platform): string
export function notWorkingLines(reason: string, o: { platform: NodeJS.Platform; log: string; tildify(path: string): string }): string[]
export function computerIdSentence(error: { file: string; failure: string }, platform: NodeJS.Platform): string
```
Rules: each read, in order: status with `safeMode !== null` → not working; status `state: 'running'` → works; no status
and a marker whose pid is [pid] → not working (its first line). Otherwise read again every 50 ms until `waitMs` (0 reads
once), then works: a core still starting or restarting is "started". Never the HTTP answer. `reason` `crash-loop` reads
`its core kept crashing`; any other is its first line, the home as `~`.
Copy, exact (stderr, in this order):
```
✗ Harness started, but it cannot work: <reason>.
  <nextStep>
  logs   <log>
```
`nextStep` on win32 for a reason holding the word EPERM, EACCES or EBUSY: ``Restart this computer, then run `harness start`. If it still cannot be opened, check its permissions.``
Any other reason or platform: ``Once it is fixed, run `harness start`.``
`computerIdSentence`: win32 and those three codes: `✗ computer-id cannot be read (EPERM). Restart this computer, then try again. If it still cannot be opened, check its permissions.`;
else `✗ computer-id cannot be read (<code>). Check its permissions, then try again.`

- [ ] **Step 1: failing tests** with a fake clock: `listening` then `running` + safeMode → not working at once;
  `running` → works, with no sleep; a core still `starting` → works after exactly `waitMs`, reads bounded (`calls <= waitMs / 50 + 1`);
  `waitMs` 0 → one read, no sleep; no master: the marker's own pid → not working, another pid's → works; a status of
  another master pid is null; the exact lines for EPERM on win32, EPERM on darwin, EISDIR, crash-loop, a two-line reason
  and a reason holding the home; both computer-id sentences; no line holds "delete" or "remove".
- [ ] **Step 2: run** `npx vitest run src/lib/startReport.spec.ts` → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 9: An unreadable computer-id is one sentence

**Effort:** medium. **Depends on:** 8.

**Files:** Modify `cli/src/lib/computerIdentity.ts`, `cli/src/lib/commandFailure.ts`. Test
`cli/src/lib/computerIdentity.spec.ts`, `cli/src/lib/commandFailure.spec.ts`.

**Produces:** `export class ComputerIdUnreadable extends Error { constructor(readonly file: string, readonly failure: string) }`,
its message exactly today's (``could not establish a computer id at ${file}: it cannot be read (${failure})``, which
the core's safe-mode reason carries). `readId` throws it. `onError` prints `computerIdSentence` for it, no stack, exit 1.
`daemonState.ts` (a core file) is not touched: the sentence is `commandFailure.ts`'s, which only commands import.

- [ ] **Step 1: failing tests:** `'an id file that cannot be read says which file and why, in its own error'` (instance,
  `file`, `failure`, message unchanged); commandFailure: `'says an unreadable computer-id in one sentence, with no stack'`
  (`said.mock.calls` is exactly one call with the sentence). **Step 2: run** both → FAIL. Commit red. **Step 3:
  implement; run** → PASS. Commit.

### Task 10: `harness start` reports what came up

**Effort:** high. **Depends on:** 8, 9.

**Files:** Modify `cli/src/cli.ts`. Test `cli/e2e/cli.e2e.ts`.

Rules:
- One helper, `exitIfNotWorking(pid, waitMs)`: `daemonCame`; not working → `notWorkingLines` on stderr and exit 1 when
  `harness start` is the command, else 0. A module flag set at the top of `startCommand` (as `startedByTheTask` is)
  tells them apart: `login`, `update` and `service uninstall` print the same words and keep their exit codes.
- Called with `START_READ_MS` first thing in `reportStarted`, and with 0 in the three "already running" branches
  (`startCommand` twice, `spawnDaemon`) before their line; with `--repair` after the repair. The `--if-down` "nothing to
  do" answers stay as they are.
- `wantedDaemonIdentity()` ends through `onError` on any throw, so its callers (restartDaemonForIdentity, grid setup,
  new, ensure, remote, and tui's `identity`) say one sentence. `startCommand` does not call it: its comparison catches
  `ComputerIdUnreadable` and takes the running daemon as this sign-in's.

- [ ] **Step 1: failing e2e** in `cli.e2e.ts`, `describe` "harness start, stop and status from the installed bundle":
  `it('says a daemon that cannot work, at its start and beside it running, and exits 1')`: `install()`, `rmSync` any
  computer-id, `mkdirSync(join(home, '.harness', 'computer-id'))`; `harness start` → status 1, stderr contains
  `✗ Harness started, but it cannot work: could not establish a computer id` and ``run `harness start` ``; `pidOf` added to
  `seen`; `harness start` again → 1, same sentence, stdout without `already running`; `harness start --restart` → 1, same
  (new pid in `seen`); `harness new` → 1, `✗ computer-id cannot be read (EISDIR)`, output without `    at `; then `rmdirSync` it,
  `harness start --restart` → 0, `● started`.
- [ ] **Step 2: run** `TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/cli.e2e.ts -t "cannot work"`
  → FAIL (0, not 1). Commit red. **Step 3: implement; run** the whole file and
  `npx vitest run src/cliCommand.spec.ts src/cliStopFirst.spec.ts src/cliStartEnvironment.spec.ts src/startupOrder.spec.ts src/loginForceRace.spec.ts src/multiUserDaemon.spec.ts`
  → PASS. Commit.

### Task 11: `harness service install` answers 6

**Effort:** high. **Depends on:** 8.

**Files:** Modify `cli/src/lib/serviceCommand.ts`. Test `cli/src/lib/serviceCommand.spec.ts`.

**Produces:** `export const SERVICE_STARTED_NOT_UP = 6`; `ServiceCommandDeps.came?(pid: number, waitMs: number): Promise<DaemonCame>`
(`daemonCame` by default in `serviceCommandDeps`). Task Scheduler only: the task ran and no master came up → today's two
lines and 6; a master up, just started or already running, in safe mode (`SERVICE_READ_MS`) → `notWorkingLines` on
stderr and 6, with neither `✓` nor "nothing to change". 5 and 1 keep their meaning.

- [ ] **Step 1: failing tests:** the existing "waits the full time while the task's own start holds the spawn lock" case
  expects 6; `'says a task whose daemon came up in safe mode, and answers 6'` (read asked with 10 000); `'answers 6 over a daemon that already runs in safe mode'`
  (registered `already` and not); `'a daemon still starting after that is up: 0'`; `SERVICE_REGISTERED_NOT_RUNNING` still 5 for
  the two cases that keep it; launchd and systemd ask nothing (`came` not called). **Step 2: run** the spec → FAIL.
  Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 12: install.ps1 refuses before it downloads

**Effort:** high. **Depends on:** none. Shares both files with task 13.

**Files:** Modify `cli/scripts/install.ps1`. Test `cli/src/scripts/installPs1.spec.ts`.

```powershell
$HarnessStartFiles = @('computer-id', 'cli\data\hook-token', 'cli\data\hook-credential')
function Get-HarnessUnreadableFile { param([string]$Root, [int]$Tries = 6, [int]$WaitMs = 500) ... }
```
It answers nothing, or `@{ path; reason }` of the first file that is listed (`[IO.Directory]::GetFileSystemEntries` on
its folder, never `Test-Path` or `File.Exists`: Windows answers those "no" for a name it still lists) and cannot be
opened with `[IO.File]::Open($path, 'Open', 'Read', [IO.FileShare]'ReadWrite, Delete')`, closed at once. The tries are
over the files still refused, all together: at most `($Tries - 1) * $WaitMs` ms of waiting. `Install-Harness`, after
`Get-HarnessPlatform` and before the manifests, in every mode it runs in (`-App` does not go through it): `$step = 'Reading Harness files'`; a file answered throws
`"<path> cannot be opened (<reason>). Restart this computer, then run the installer again. If it still cannot be opened, check its permissions."`
A comment says why the share mode and why the listing.

There is no PowerShell on this Mac. Red and green here are the cases over the source text; the `describe.runIf(windows)`
cases run in `windows-e2e` (`install.ps1` selects x64 and arm64). Optional on this Mac, no evidence of 5.1: a parse
check in the PM's own podman machine,
`podman run --rm -v "$PWD/scripts":/s:ro mcr.microsoft.com/powershell pwsh -NoProfile -Command '$e=$null; [void][Management.Automation.Language.Parser]::ParseFile("/s/install.ps1",[ref]$null,[ref]$e); $e.Count'` → `0`.

- [ ] **Step 1: failing tests.** As written: `'opens what the daemon cannot start without, before it downloads anything, in every mode'`:
  in `Install-Harness`'s code lines `Get-HarnessUnreadableFile` comes before `Get-HarnessManifests` and is under no
  `if ($Desktop`/`$NoService`; the function holds `ReadWrite, Delete` and `GetFileSystemEntries` and neither `Test-Path` nor
  `::Exists`; the three names are there; the thrown text holds no `delete`. Windows: `it.each` of the three names held
  with `[IO.File]::Open(…, 'None')` in the session → its path; a folder of that name → its path; a file a "daemon" has
  open `ReadWrite` shared → nothing; none listed → nothing; freed while it is tried again → nothing; a whole
  `-Manifest` install with computer-id held → exit 1, stdout has `The step that failed: Reading Harness files.` then the path
  and `Restart this computer`, and no `runtime` folder was made; the same with `-Desktop`.
- [ ] **Step 2: run** `npx vitest run src/scripts/installPs1.spec.ts` → the as-written case FAILS. Commit red. **Step 3:
  implement; run** it and `src/asciiOnly.spec.ts` → PASS. Commit.

### Task 13: install.ps1 ends with what happened

**Effort:** high. **Depends on:** 11. Shares both files with task 12.

**Files:** Modify `cli/scripts/install.ps1`. Test `cli/src/scripts/installPs1.spec.ts`.

Rules: `Restart-HarnessDaemon` answers `'did-not-start'` in place of `$true` when `harness start` exits non-zero (its line
stays). `Register-HarnessService` answers `'up'` for exit 0, `'did-not-start'` for exit 6, printing nothing of its own for it
(`harness service install` said why), and nothing for 5 and 1, as today. `Install-Harness` keeps both answers and hands them to
`Complete-HarnessInstall -Version -Root -Restart -Service -Desktop -NoService -Command`, outside the `try`, whose code it returns:
- `-Restart` `did-not-start` and `-Service` `up`: the daemon came up after all. It first prints
  `  Harness is running now: 'harness service install' started it.`, so the person reads both lines (the failed start's, which
  `Restart-HarnessDaemon` printed, then this), then today's closing text and git note, and returns 0.
- else either one `did-not-start`: not started. Without `-Desktop` (`-NoService` too) it prints this and returns 1, with no closing
  text and no git note:
```
Harness <version> is installed, but it did not start.
  Its log: <root>\cli\data\harness.log
  Fix what it says above, then run 'harness start'.
```
  (first line red, as the failure is). With `-Desktop`: the first two lines, then `Write-HarnessDone -Desktop`, and 0.
- else today's closing text and git note, and 0.

The lines must not begin with "Harness could not be installed".
The word is compared on the left (`'did-not-start' -eq $Restart`): `$true -eq 'did-not-start'` is true in PowerShell, and a
restart that worked answers `$true`.

- [ ] **Step 1: failing tests.** As written: `SERVICE_STARTED_NOT_UP` imported and 6, `$exit -eq 6` in
  `Register-HarnessService`; the existing `$null = Restart-HarnessDaemon …` case expects `$restart = Restart-HarnessDaemon …`; in
  `Complete-HarnessInstall` `return 1` after the new lines is guarded by `-not $Desktop`, `Write-HarnessDone` comes after that
  return, and the "is running now" line is under `-Restart` `did-not-start` with `-Service` `up`. Windows: the two "does not
  start again" cases answer `did-not-start`; Register: exit 0 → `up`, 6 → `did-not-start` and stdout only what the command said,
  5 and 1 → nothing. Whole installs over a fake `harness.exe` are not possible (the real one runs), so the end is tested
  through `Complete-HarnessInstall`: `it.each` of (restart `did-not-start`, service none), (restart moved, service
  `did-not-start`), (both) → 1 with the three lines and without `installed.`; the first with `-Desktop` → 0 with the first two, with
  `-NoService` → 1; (restart none or moved, service `up` or none) → 0, today's text and no "is running now" line. And
  `'a restart that failed and that service install repaired is exit 0, and says both'`: one session over one fake command whose
  `start` exits 1 and whose `service install` exits 0, `Restart-HarnessDaemon`, `Register-HarnessService` and
  `Complete-HarnessInstall` in turn → 0; stdout has `Harness did not start again on version 1.0.1. Run 'harness start'.`, then
  `Harness is running now: 'harness service install' started it.`, then the closing text, and not `but it did not start`.
  **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** it and `src/asciiOnly.spec.ts` → PASS. Commit.

### Task 14: The inline removal pass

**Effort:** xhigh (deletes a person's files). **Depends on:** none.

**Files:** Modify `cli/src/lib/uninstall/removal.ts`, `docs/windows-rules.md` (section 3). Test
`cli/src/lib/uninstall/removal.spec.ts`, `cli/src/lib/uninstall/removal.real.spec.ts`.

**Produces:**
```ts
/** A path still listed. [code] null: the delete was accepted, and Windows still lists the name. */
export interface StillThere { path: string; code: string | null }
export interface InlineFs { list(dir: string): RootEntry[]; unlink(path: string): void; rmdir(path: string): void; isLink(path: string): boolean; wait(ms: number): void }
export const INLINE_TRIES = 11
export const INLINE_WAIT_MS = 500
export function removeInline(plan: RemovalPlan, o?: { platform?: NodeJS.Platform; home?: string; fs?: InlineFs }): StillThere[]
```
Rules:
- `checkRemovable` first. Every target but the root's own `bin` and `runtime` (first segment, case-blind on win32; a
  `cli\bin` goes). Never the marker, never the root.
- Its own walk, so each leaf's delete has an answer: a link is unlinked (`removeLink`), never entered; a folder that
  became a link on the way (`between(...).some(isLink)`, looked at again at each try) is left, code `ELOOP`.
- What is still there is read from the parent's `list`, after the deletes: a name listed whose delete returned is
  `code: null`, one whose delete threw carries that code; a folder is named only when nothing in it is. `list` throwing
  ENOENT is gone; any other code leaves that folder, with the code. `lstat` decides nothing (`present` reads EPERM as
  gone).
- At most `INLINE_TRIES` tries over what is left, `INLINE_WAIT_MS` between two: about 5 s in all, whatever the number of
  files. Default `fs`: `readdirSync` with types (throwing), `unlinkSync`/`removeLink`, `rmdirSync`, `isLink`, `pauseSync`.

- [ ] **Step 1: failing tests**, removal.spec (a real temp tree, and a seam over it): a nested `cli/data/hook-token`
  whose unlink returns and whose name stays listed → exactly `[{ path, code: null }]`, its siblings gone, `wait` called
  10 times with 500; one whose unlink throws EPERM every time → code `EPERM`; EBUSY twice then free → `[]`, two waits; an
  unreadable folder (list EPERM) → that folder; ENOENT everywhere → `[]`; `bin` and `runtime` untouched, `cli/bin` gone;
  marker and root there after; `--keep-data`'s plan leaves `cli/data` and `auth`; a link and a junction-like link removed, far
  side kept; a folder turned into a link between two tries is not entered; a plan with a path outside its root throws and
  removes nothing; `run again` over what is left → the same report, then `[]` once free. removal.real.spec (Windows, a
  throwaway root with the hard name): a file deleted through a handle opened with delete sharing by another process
  (`SetFileInformationByHandle` `FileDispositionInfo`, Add-Type) is reported until that process ends; a file held with no
  sharing → its code; then `[]`.
- [ ] **Step 2: run** `npx vitest run src/lib/uninstall/removal.spec.ts` → FAIL. Commit red. **Step 3: implement**, and
  windows-rules.md section 3: **A deleted file's name can stay listed.** What was seen (`STATUS_DELETE_PENDING` on
  `hook-token` at 0.6.87 and `computer-id` at 0.7.3, 2026-11-30, no process held it), every open then fails EPERM, so a
  failed `lstat` or open is never "gone": read the parent's listing. Tests named. **Run** → PASS. Commit.

### Task 15: Uninstall reports what it left

**Effort:** high. **Depends on:** 14. Shares `command.ts`, `command.spec.ts` and `deps.ts` with task 21.

**Files:** Modify `cli/src/lib/uninstall/command.ts`, `cli/src/lib/uninstall/deps.ts`. Test
`cli/src/lib/uninstall/command.spec.ts`.

`UninstallDeps.removeInline(plan: RemovalPlan): StillThere[]`. In `removeFiles`, Windows, only after
`scheduleFinalRemoval` answered ok. Nothing left: today's line. Something left: `· the rest of <root> goes once this command has exited (anything left is listed in <log>)`
and one problem per kind (at most three paths, then `and N more`), so exit 1 and `✗ Harness is uninstalled, except:`:
- `Windows is still deleting <paths>: restart this computer before you install Harness again`
- `could not remove <path> (<code>), <path> (<code>): the last step tries again once this command has exited. If it is still there afterwards, restart this computer`

The file's header comment, step 5, says the files now go in two parts and why.

- [ ] **Step 1: failing tests:** default fake `removeInline: () => []` keeps every existing case; `'on Windows, names a file Windows is still deleting, and exits 1'`;
  `'… and one it could not remove, with its code'`; `'names three and counts the rest'`; `'removes nothing inline when the last step did not start'`
  (not called, exit 1 as today); `'calls it after the last step is scheduled'` (order in `calls`); `'macOS and Linux never call it'`;
  `'--keep-data reports its own plan\'s'`. **Step 2: run** → FAIL. Commit red. **Step 3: implement; run**
  `npx vitest run src/lib/uninstall` → PASS. Commit.

---

## Item 3: the harness-device plugin

Facts measured on this Mac, throwaway homes (Claude Code 2.1.332, codex-cli 0.172.0, 2026-11-30): `claude plugin
marketplace list --json` lists `{ name, source: 'directory', path }`; the user settings hold
`extraKnownMarketplaces.openharness.source.path`; `claude plugin marketplace remove openharness` leaves both empty, exit 1 when
it is not there. `codex plugin remove` leaves the `hooks.state` tables and the marketplace; `codex plugin marketplace
remove openharness` takes `[marketplaces.openharness]`.

### Task 16: Codex's trust records go

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/codexPluginTrust.ts`, `cli/src/engines/kit/hookReview.ts` (`export` on `structure`,
`headers`, `tomlKey` and `tablePath`, no code: it is a core file). Test `cli/src/devices/codexPluginTrust.spec.ts`.

**Produces:** `export function removePluginTrust(codexHome: string, io?): { ok: true; removed: number } | { ok: false; kind: 'unreadable' | 'unparsed' | 'unsafe' | 'changed' | 'write' }`,
`io` as `writePluginTrust`'s. A table headed `[hooks.state."harness-device@openharness:…"]` goes whole, whatever fields it
holds, with the blank lines after it, up to the next header; every other byte stays. Any other spelling (inline table,
dotted keys), or a result that does not parse → `unsafe`, nothing written. Missing file → `removed: 0`. Read, checked and
replaced as `writePluginTrust` does: `ConfigChanged` or another text → read again, at most 3 tries.

- [ ] **Step 1: failing tests:** two tables of two fields gone and the rest byte for byte; a table with a third field
  gone; `harness-device@other:` and `other@openharness:` kept; the last table in the file; a header inside a multi-line
  string kept; CRLF kept; a linked config.toml edited at its target, the link kept; changed once → its change kept and the
  tables gone; changed three times → `changed`, file untouched; inline form → `unsafe`; not TOML → `unparsed`; EACCES →
  `unreadable`; none there → `removed: 0` and no write. **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** it and
  `src/engines/kit/hookReview.spec.ts src/architecture.spec.ts` → PASS. Commit.

### Task 17: Claude Code's marketplace entry

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/claudePlugin.ts`. Test `cli/src/devices/claudePlugin.spec.ts`.

**Produces:**
```ts
export type MarketplaceOwner = 'harness' | 'own' | 'none'
export function claudeMarketplace(deps: ClaudeDeps, folder: string): Promise<{ ok: true; owner: MarketplaceOwner } | ClaudeFailure>
/** Removes it only when its source is [folder] and no other plugin of it is listed, in any scope. */
export function claudeMarketplaceRemove(deps: ClaudeDeps, folder: string): Promise<{ ok: true; removed: boolean } | ClaudeFailure>
```
`harness`: an entry named `openharness` whose `source` is `directory` and whose `path` is [folder], both by real path. A
list that cannot be read is a failure, never `none`. `LOCAL_MS` a call; on Windows the desktop app's `claude.exe` is asked
nothing (`claudeCodeRun`). Both comments that say "keeps the marketplace" stay true of `claudeDisable`.

- [ ] **Step 1: failing tests** with `fakeClaude`: removed (call `plugin marketplace remove openharness`); kept for a GitHub
  source, another folder, `harness@openharness` listed (user, project), no entry; not JSON, a timeout → failure, no
  remove; `no claude` → `none`. **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 18: Codex's marketplace entry

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/codexPlugin.ts`. Test `cli/src/devices/codexPlugin.spec.ts`.

**Produces:** `export function codexMarketplaceRemove(deps: CodexPluginDeps, folder: string): Promise<{ ok: true; removed: boolean } | CodexFailure>`:
read from config.toml; `harness`, and no other `plugins` key ending `@openharness` → `plugin marketplace remove openharness`
(`LOCAL_MS`, step `marketplace`); else `removed: false` and no process.

- [ ] **Step 1: failing tests:** removed; kept for `own`, `none`, `harness@openharness` in `plugins`; unknown config →
  `config` failure; too old, refused, timed out → failure; nothing run when there is nothing to remove. **Step 2: run**
  → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 19: The dial skill, only as Harness wrote it

**Effort:** medium. **Depends on:** none.

**Files:** Modify `cli/src/devices/dialSkill.ts`. Test `cli/src/devices/dialSkill.spec.ts`.

**Produces:** `export function removeWrittenSkill(skills: string): 'removed' | 'none' | 'edited' | 'theirs' | 'failed'`: `same`
→ removed as `removeSkill` removes; `ours` (Harness's marker, other text) → `edited`, left. `removeSkill` is unchanged.
And `export function claudeMarketplaceNamed(settingsPath: string): boolean`: the user settings hold an
`extraKnownMarketplaces.openharness`, read with the file's own bounded reader (`pluginEntry`'s read, shared); a file that
says nothing is false.

- [ ] **Step 1: failing tests:** each outcome; an older release's text → `edited`, its bytes kept; a link at SKILL.md →
  `theirs`; a file of the person's beside it → the folder stays; `claudeMarketplaceNamed` true, and false for no entry,
  no file, a FIFO, not JSON, past 1 MiB. **Step 2: run** → FAIL. Commit red. **Step 3: implement;
  run** → PASS. Commit.

### Task 20: The plugin step

**Effort:** xhigh. **Depends on:** 16, 17, 18, 19.

**Files:** Create `cli/src/lib/uninstall/dialPlugin.ts`, `cli/src/lib/uninstall/dialPlugin.spec.ts`. Modify
`cli/src/devices/dialSkillFiles.ts` (its header comment alone: uninstall writes both records once no daemon runs).

**Produces:**
```ts
export interface DialPluginDeps {
  platform: NodeJS.Platform; dataDir: string; /** Harness's marketplace folder. */ folder: string
  claudeHome: string; codexHome: string
  claudeIn(home: string): ClaudeRun | null; codexIn(home: string): CodexRun | null
  now(): number; tildify(path: string): string
}
export interface DialPluginRemoval { done: string[]; notes: string[]; problems: string[] }
export const DIAL_PLUGIN_STEP_MS = 120_000
export function removeDialPlugin(deps: DialPluginDeps, options: { keepData: boolean }): Promise<DialPluginRemoval>
```
Rules:
- **Claude Code homes:** the default, `dial-setup.json`'s and `dial-skill.json`'s `pluginHomes`, and the parent of each
  recorded Claude skills folder, by real path, each once; one that does not resolve is passed. What is there is read from
  the home's own `settings.json` (`readClaudePlugin`) first: no entry → no process for the plugin. A home other than the
  default whose `plugins/` is the default's (an Orca account's) is turned off (`claudeHomeDisable`, only while on); any
  other is uninstalled (`claudeDisable`, on or off). Shared homes first. One that fails does not keep the next from going.
- **Whose it is:** recorded (`setup.plugin`, or a Claude folder in either record for the default home; the home itself in
  a `pluginHomes` list; its skills folder) → Harness's, whatever the marketplace's source. Not recorded → Harness's only
  when `claudeMarketplace` says `harness`; else kept, a note.
- **Codex homes:** the default, `dial-setup.json`'s `codexPlugin`, and the parent of each recorded Codex skills folder. As
  `codexPluginOff`: only where the marketplace is `harness`, or `none` in a home `codexPlugin` names; the person's own
  marketplace → untouched, a note when the plugin is on. State `absent` → no process. Plugin taken out → `removePluginTrust`.
- **Marketplace entry:** in a home the plugin was taken out of, and where `claudeMarketplaceNamed` or `codexMarketplace`
  says one is there (a read, no process): `claudeMarketplaceRemove` (never in a shared home), `codexMarketplaceRemove`.
- **Skills:** `removeWrittenSkill` in each recorded folder and both default homes' `skills/`, each once.
- **Words:** done: `removed the Harness Device plugin from Claude Code` (` in <home>` when not the default),
  `turned the Harness Device plugin off in <home>`, the same for Codex, `removed Codex's trust records of it from <config.toml>`,
  `removed Harness's plugin marketplace from <engine>`, `removed the dial skill from <folder>`. Notes: the person's own plugin
  kept; `left <SKILL.md>: it was edited, so it is yours now`; an engine not found (exit 0). Problems: an engine that
  refused or ran out its time, with the fixed reason word and the command that finishes it
  (`claude plugin uninstall harness-device@openharness`, `codex plugin remove harness-device@openharness`, with
  `CLAUDE_CONFIG_DIR=`/`CODEX_HOME=` when it is not the default); trust records or a skill that could not be removed; the
  records not saved. Never an engine's own line.
- **Bounds:** a home whose turn comes after `DIAL_PLUGIN_STEP_MS` gets the problem line and no process. Nothing throws out.
- **`keepData`:** after the rest, what was taken out leaves both records: `setup.plugin` (default home was on), the Orca
  homes turned off now, the `codexPlugin` homes that were on, the skill folders removed. A home that was off, a skill gone
  or edited, and anything that failed keep theirs. Through `writeSetup`, `writePluginHomes` and
  `writeRemoved(dataDir, engine, <the mark as read>, kept)`; an unread record is never written. Without `keepData` nothing is
  written.

- [ ] **Step 1: failing tests** (fake runners that record each call, throwaway homes and data folder): on, off, absent
  (no call at all), for both engines; recorded with a GitHub marketplace → out, marketplace kept; not recorded with
  Harness's folder → out; not recorded with the person's own → kept and said; Codex with its own marketplace → untouched;
  an Orca home off before the default's uninstall, and a failing one that does not stop it; a moved home of its own;
  engine missing; engine failing, refused, timed out → the problem line and the rest done; a clock past the bound → no
  further call; config.toml changed meanwhile; the marketplace kept while `harness@openharness` is installed; the skill
  exact, edited, theirs, shared by both engines (removed once, no failure); the removal mark's bytes unchanged in every
  case; `keepData`: the records after, then `createDialPluginSetup` and `createDialCodexPluginSetup` over them set the plugin
  up again, and not one the person had turned off; records unreadable → a problem, nothing written; `run again` after a
  full pass → no call, empty result.
- [ ] **Step 2: run** `npx vitest run src/lib/uninstall/dialPlugin.spec.ts` → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 21: Uninstall runs it

**Effort:** high. **Depends on:** 20. Shares `command.ts`, `command.spec.ts` and `deps.ts` with task 15.

**Files:** Modify `cli/src/lib/uninstall/command.ts`, `cli/src/lib/uninstall/deps.ts`, `docs/cli.md` (the two `harness device
claude` and `codex` rows). Test `cli/src/lib/uninstall/command.spec.ts`. Create `cli/src/lib/uninstall/deps.spec.ts`.

`UninstallDeps.removeDialPlugin(keepData: boolean): Promise<DialPluginRemoval>`, run as its own `step` right after the
hooks: `done` → `✓`, `notes` → `·`, `problems` → problems. Its unexpected error:
`Harness could not take its dial plugin out of Claude Code and Codex (<detail>): run \`claude plugin uninstall harness-device@openharness\` and \`codex plugin remove harness-device@openharness\``.
The question gains `  · removes the Harness Device plugin and the dial skill from Claude Code and Codex, where Harness set them up`
after the hooks' line, and `UNINSTALL_USAGE` names it. `deps.ts` builds it with `claudeRunIn`, `codexRunIn`,
`dirname(env.CLAUDE_PROJECTS_DIR)`, `env.CODEX_HOME`, `env.ADAPTER_DATA_DIR` and `harnessPath('claude-marketplace', home)`, loaded
only when it runs. Order comment at the top of `command.ts` updated. docs/cli.md: one sentence in each row, uninstall
takes both out too.

- [ ] **Step 1: failing tests:** the order `[…, 'pty', 'hooks', 'plugin', …, 'files …']` and never before `stop`; the three
  kinds of line and the exit code; a throwing step is one problem and the files still go; `keepData` passed; nothing run
  when the daemon would not stop; the question's line. deps.spec: `uninstallDeps()` in this spec's throwaway home, with
  `CLAUDE_PATH` and `CODEX_PATH` at scripts that record `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `HOME`, plugins on in both: every
  recorded folder is inside the throwaway home, and `realpath` of none is the account's own (`os.userInfo().homedir`).
- [ ] **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** `npx vitest run src/lib/uninstall src/architecture.spec.ts src/architecture.environment.spec.ts src/lib/stateWrites.guard.spec.ts src/lib/windows/noWindow.spec.ts`
  → PASS. Commit.

---

## Verification

1. **Unit:** `npm run typecheck` and each task's own files on the final head. No full suite on this Mac: PR CI runs it.
2. **Local receipts, once, on the final head, from a clean tree:** `python3 scripts/local-checks.py --run` from the
   repository root. For these paths it runs `cli-core` (`core/agents/`) and `cli-resume` (`captureResumeIdentity*`,
   `stopAgentService*`), both at 100%. `cli-harnessd`, `cli-portability` and the rest are not selected: no file of theirs
   changes; a task that comes to touch `src/harnessd/` or `lib/registry*` adds its receipt. The fence goes into the PR
   body before it is marked ready.
3. **End to end, this Mac** (arm64 Node, fake engines, each daemon in a throwaway home with its own data folder, port and
   tmux server, signed out; the person's daemon 18473, tmux, `~/.claude` and `~/.codex` never touched):
   `cd cli && TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/unwrittenClaude.e2e.ts e2e/cli.e2e.ts e2e/ends.e2e.ts e2e/lifecycle.e2e.ts e2e/hookWait.e2e.ts e2e/races.e2e.ts e2e/eagerRepair.e2e.ts e2e/conversationOwners.e2e.ts e2e/deviceDialSkill.e2e.ts`.
   Seen: all pass; `unwrittenClaude` three times in a row. The whole suite is the workflow **CLI end to end**, by hand,
   once, on the final head, when the orchestrator hands out the turn (the core's stop path changed).
4. **A real Claude Code's exit with no prompt, this Mac, once (before task 2 merges if it can be).** Throwaway `HOME` and
   `CLAUDE_CONFIG_DIR` (`.claude.json` with onboarding and the folder's trust accepted, the stub key approved), a model
   stub on 127.0.0.1 (`ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY=stub`, no login), a settings `SessionStart` hook that saves
   its stdin, a private tmux server (`tmux -L`). Start `claude`, wait for its composer, check the announced
   `transcript_path` is not on disk and whether its folder is, `kill -TERM` its pid, then list `projects/`. Report: no
   file, an empty one, or which records, and how long after the signal. Again with a `SessionEnd` hook installed. Whatever
   it writes, the design holds; the PR says which. A file it creates before the signal would be a finding.
5. **Real engines and the plugin, this Mac.** A tsx script in a scratch folder, throwaway `HOME`, `CLAUDE_CONFIG_DIR`,
   `CODEX_HOME` and data folder, the marketplace written from `carriedClaudePlugin()` of a bundle: add, install and trust
   through the real `claude` and `codex` (no login, no model call), then `removeDialPlugin`, `keepData` false and true. Seen:
   `settings.json` has no `harness-device@openharness` and no `openharness`; config.toml has neither the plugin, the
   marketplace nor a `harness-device@openharness:` table, and every other byte; the skill gone; a second run starts no
   process. Not `harness uninstall` itself on a developer's Mac: its launchd half is unsafe there
   (docs/testing/windows-cli-e2e.md, G7).
6. **A healthy start, before and after (this Mac).** Ten `harness start` / `stop` pairs from the installed bundle in a
   throwaway home, one at a time, base and head: median and worst wall time of `start`. Seen: the median moves by less
   than the time from the pid claim to ready, never by more than 1 s; the numbers go into the PR.
7. **Windows VM (UTM, arm64, `ssh admin@192.168.64.7`), only when the orchestrator hands it out; one VM at a time.** One
   temporary Standard user, made and removed for this; the model stub only, never a real account; Smart App Control,
   Defender and the Dell are not touched; nothing is run under another login. A branch build: `npm run bundle` with
   `ADAPTER_VERSION=<prod>-dev.<sha>`, the head's `harness-pty-windows-arm64` CI artifact, `windows-install-manifest.mjs`,
   `HARNESS_ALLOW_UNSIGNED=1` and `ADAPTER_UPDATE_DISABLE=true` for that user. A held file is simulated: a small program
   that opens a file with delete sharing, marks it deleted (`SetFileInformationByHandle`, `FileDispositionInfo`, not POSIX
   semantics) and keeps the handle, so the name stays listed and every open fails. WMI needs the user at the desktop or a
   batch logon (the same guide, step 3).
   - **a.** Install, start, uninstall, install again, twice: exit 0 each time, `check-uninstall.ps1` says `clean`.
   - **b.** Uninstall with a held `cli\data\hook-token`: exit 1, `✗ Harness is uninstalled, except:` and its own path with
     "Windows is still deleting"; the same with one held with no sharing: "could not remove … (EBUSY or EPERM)". Over SSH,
     where the last step is refused: nothing was removed inline.
   - **c.** `computer-id` held, then `hook-token` held: `install.ps1`, plain, `-NoService` and `-Desktop`, exits 1 before any download with
     `The step that failed: Reading Harness files.`; under `irm | iex` the window stays open. `harness start` exits 1 with the
     sentence and the restart step, twice (both files); `harness new` one line, no stack (`computer-id`). Holder ended:
     both work.
   - **d.** A reinstall of another build label while `hook-credential` is held from after the early check (the holder
     started by a wrapper around `harness stop`): exit 1, the three lines, no closing guide; `-Desktop`: exit 0 and the
     lines. Exit 6, and a failed restart that service install repairs (both lines, exit 0), need the task to run in a
     signed-in session: only if the VM has one, else the specs stand.
   - **e.** A real Claude Code pane with no prompt (stub, trust accepted): the dial-less window's Stop, then one more and
     `harness uninstall --yes`: exit 0, no process left.
   - **f.** `harness device claude enable` and `codex enable` (stub homes of that user), then uninstall: both engines' settings
     clean; with `--keep-data`, reinstall and `enable` again works.
   - Clean-up: uninstall, user, profile and its ProfileList key removed, the VM as it was found. No workflow runs these;
     the install job of `windows-e2e` covers **a** on x64 and arm64 in PR CI.
8. **PR CI, by path:** `windows-e2e` x64 and arm64 (`install.ps1`): `installPs1.spec.ts`, `src/lib/uninstall/`,
   `codexPlugin*.spec.ts`, and the install job, whose `harness uninstall --yes` now runs the inline pass and must exit 0.
   That run is where the Windows-only red-then-green of tasks 12-14 is seen green; their red is the as-written cases and
   the seams, on this Mac. `linux-e2e`: `unwrittenClaude` and `cli`. `cli-tests`, `pty-checks`, `companions`, and what
   `PR_READS` adds. No extra run; a manual one only when the orchestrator hands out the turn.
9. **The PR says:** it finishes what PR 4682 left; why the core changed (only the core stops an agent; no file added);
   `hn.exe` is reported, not here; the red outputs; the numbers of 6; platforms (Windows first; macOS and Linux for items
   2, 3 and `harness start`). No check needs the user.

## Task graph

21 tasks.
- Item 2: 1 → 2 → {4, 5, 6}; 1 → 3 → 4; 1 → 6; {3, 4, 5, 6} → 7.
- Item 1: 8 → 9 → 10; 8 → 10; 8 → 11 → 13; 12 (one file pair with 13); 14 → 15.
- Item 3: {16, 17, 18, 19} → 20 → 21 (21 shares files with 15).

Startable at once, no shared file: 1, 8, 12, 14, 16, 17, 18, 19. Longest chain: 4 tasks (1 → 2 → 4 → 7, or 1 → 3 → 4 → 7,
1 → 2 → 6 → 7). Never at once: 12 and 13; 15 and 21. Nothing else shares a file.
