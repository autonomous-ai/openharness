# Outside text never becomes a device's words (#5352) Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): a queue of tasks, each in its
> own worktree, its failing test committed before its code. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No backend or provider text reaches the dial, the Pro, a cloud agent's card or the Fork toast as it came. Each
source throws a fixed line chosen by status or code, and the three device catch-alls send only a typed known line.

**Architecture:** A `DeviceLine` (an `Error` with a fixed `kind`) is the only error whose words a device catch-all
sends. `transcribe()` and `voiceSegments` throw `DeviceLine`s for every line they write. The voice transcription catch,
the voice route catch and the Fork `.catch` send a `DeviceLine`'s line, else a fixed line, and log only a kind. The
Fork's sources (`deviceLink` for a frame in the clear, `fleetRouter` for a remote refusal) carry codes, never words. The
cloud's `refusal()` and the MCP client answer by status or with one neutral line, and MCP busy becomes a code.
Everything is in the cable, device, fleet and cloud components. Nothing changes in `cli/src/core/`.

**Tech Stack:** TypeScript (`cli/`), vitest. No new dependency.

**Spec:** [docs/plans/2026-12-14-device-raw-error-design.md](2026-12-14-device-raw-error-design.md). The spec is the
authority, and executors read both. The [issue's sweep](https://github.com/autonomous-ai/openharness/issues/5352) is
the source of the "Named, not fixed" list.

Line numbers are this worktree's (`7522cf74ac`, with #5349). Every path is under `cli/src/` unless it says otherwise.

## Settled calls (the brief; not reopened)

- **Scope A (the leader):** fix the four paths that reach the dial or the Pro, plus the catch-alls. The PR names the
  other eleven.
- **Approach A (the leader):** fixed lines at each source. The three device catch-alls send only a typed known line.
  Anything else gets a fixed line, and its kind goes in the log.
- **The builder's four calls (approved):**
  1. The voice error log keeps its words.
  2. The quota line is the existing 429 line.
  3. There is one neutral MCP line, and busy is classified inside `mcp.ts`.
  4. The route catch is gated.
- **The PM:** this is a security fix, every case of the same cause is covered, and the CLI ships at once.

## Global Constraints

- **Not in the core.** No file under `cli/src/core/` changes, and neither does any file listed in
  `architecture.coreFiles.txt`. No code imports a core-listed file it did not import before, except
  `lib/authSession.ts`, which the devices process already loads (`services/devicesProcess.ts`). If a step seems to
  need the core, stop and ask the leader.
- **New copy, verbatim:**
  - `Voice failed. Try again.`
  - `Could not fork it. Try again.`
  - `Transcription failed. Try again`
  - `<Name> did not answer. Try again.`
  - `<Name> answered <status>.`

  Every existing line keeps its exact words: T2's table, the cloud lines at `cloud/bridge.ts:105-107`, and
  `cloud/mcp.ts:43` and `:59-61`.
- **Logs:** codes, kinds, lengths and numbers only. The `cable: voice → error "<line>"` line keeps its words. No new
  line holds a message, a body, a token, audio, a transcript or the person's words.
- **The outside text in every red test** is one long, odd message, the same in each spec file that needs it:
  `const OUTSIDE = 'PROVIDER-WORDS-5352 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/stt/handler.js:42:13)\n'.repeat(30).slice(0, 2000)`.
  Each test asserts that `PROVIDER-WORDS-5352` appears in no device frame, result or log line.
- **Tests:**
  - vitest, red first, with no fixed sleeps: wait with `vi.waitFor` or the file's own helper.
  - At most 4 workers.
  - Run one spec with `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/<path>.spec.ts`. Add `-t "<name>"` for one
    test.
- **Platforms:** the daemon on macOS, Linux and Windows, from shared code with no platform branch.
- **Comments and names:** comments say why and name #5352. Names follow [naming-system.md](../naming-system.md).
- **Commits:** each task commits its red tests first, then its code, with messages
  `test(cli): <what the test pins> (#5352)` and `<cable|device|fleet|cloud>: <what changed> (#5352)`.

## Code facts the spec did not have

1. **What #5349 added to `transcribe()`, all kept:**
   - `spent`, `timed` and `said` (`cable/cableHost.ts:1963-1971`);
   - the `try`/`catch` around the token and the posts, which logs `said('failed')` and rethrows (`:1989-2004`);
   - `said('server …')` (`:2005`) and `serverParts` (`:2031-2037`).

   A token failure happens inside that `try`, so it is mapped there, before the rethrow, and `said('failed')` still
   runs. A failed post still leaves `transcribe()` as it came: `cableVoice.spec.ts:189` keeps expecting
   `fetch failed`, and the catch-all makes it a fixed line.
2. **The token error carries the outside words.** In the devices process `accessToken` is `core.account.accessToken`
   (`services/devices.ts:1589`). Its refusal arrives as an `AuthSessionError` that `tokenOf` rebuilt
   (`services/accountLink.ts:26`, `lib/authSession.ts:72-76`), with the core's message, which holds the backend's or
   SSO's words. The codes are `MISSING`, `INVALID_REFRESH`, `UNAVAILABLE` and `SIGN_IN_AGAIN`
   (`lib/authSession.ts:48-55`).
3. **Two more fixed voice lines reach the catch-all by a throw:** the signed-out line (`cableHost.ts:1954`) and
   `Voice upload timed out. Try again` (`cable/voiceSegments.ts:207`). Both become `DeviceLine`s, so neither turns
   generic.
4. **Four session specs expect a plain `Error`'s words on the glass:** `cable/cableSession.spec.ts:2444-2453`,
   `:3008-3024`, `:4593-4600` and `:15522-15542`. T3 changes them.
5. **The backend fails voice only with a non-2xx status** (`backend/src/routes/voice.ts:107-197`). A 200 with
   `success: false` comes from something in between, such as a proxy or an older backend. A 200 that is not JSON makes
   `res.json()` throw a `SyntaxError` whose message quotes the body's first characters. That message reaches the glass
   today, and only the catch-all can stop it.
6. **The hub answers a `*_result` with raw exception text** (`backend/src/lib/deviceWs.ts:1183`, `errMsg(err)`). In
   `device/deviceLink.ts`, `route()` gets a frame in the clear only from `:1066`; the frames the gateway opened come
   from `:904` and `:1063`. The spec `deviceLink.spec.ts:274-291` pins that a sealed peer's words still reach the caller
   (peer text is a non-goal), so it stays as it is. A code is what the log's one rule keeps as one (`codeOrLength(x) === x`,
   `lib/log.ts`), so a peer gateway's bare `E2EE_REQUIRED` in the clear (`gateway/gateway.ts:525`) stays a code.
7. **`fleetRouter` copies a remote fork's error message into `detail`** (`services/fleetRouter.ts:364-366`). The
   lane logs an error answer and a timeout, but not every failure, so the router answers `FORK_FAILED` and logs the
   far end's code or length (`codeOrLength`) itself. `fleetRouter.ts` is in `src/services/`, which `test:core` holds to
   100% coverage per file.
8. **The Fork toast shows a bare code today** when a refusal has no `detail`, such as `FORK_FAILED` or
   `UNSUPPORTED_ON_REMOTE` (`cable/cableSession.ts:2190`).
9. **Two cloud sites pass the daemon's own words through `refusal()`:** `cloud/cursor.ts:63` ("No agent was made.") and
   `cloud/devin.ts:77` ("No session was made."). The 403 case at `devin.ts:63` passes words that `refusal()` already
   drops.
10. **Fo's busy test reads the message** (`cloud/fo.ts:58-61`, `:92-93`). Once the MCP message is neutral, `fo.ts`
    reads `code === 'BUSY'`. The busy pattern matches "retry" anywhere, and `McpClient` serves only Fo today, so
    moving the pattern into `mcp.ts` changes nothing else.
11. **The core lists:**
    - None of the changed source files is in `architecture.coreFiles.txt`.
    - `cable/cableHost.spec.ts`, `cable/cableVoice.spec.ts`, `device/deviceLink.spec.ts`, `services/fleetRouter.spec.ts`,
      `cloud/service.spec.ts` and `services/devices.spec.ts` are in `architecture.coreSpecs.txt`.
    - A new spec must not import a core-listed file directly. If one does, `test:core`'s plugin stops the run until
      `npx tsx scripts/gen-core-specs.ts` has listed it.

## Review Focus

1. **A 200 page that is not JSON**, such as a captive portal or a proxy page. Its `SyntaxError` quotes the page, so
   the dial must show `Voice failed. Try again.` and the log must name only `SyntaxError`. Test: T3, test 5.
2. **A refresh refused after a 401.** The second `accessToken()` call (with `force`) must map as the first does, and
   #5349's line still says `posts=1 · failed`. Test: T2, test 3.
3. **A hub refusal in the clear that only looks like a code**, such as 65 capitals, lower case or a digit. It becomes
   `REFUSED`, while a sealed peer's refusal keeps today's path. Test: T4, test 1, beside the unchanged
   `deviceLink.spec.ts:274`.
4. **An MCP busy answer that comes as a JSON-RPC `error`** rather than a tool's `isError` is still `BUSY`, and a text
   without busy words never is. Test: T8, test 2.
5. **A refusal the daemon itself writes keeps its specific words:** a cloud 2xx with no agent or session id, and a
   local fork refused by this computer's core. Tests: T7, test 3, and T6, test 3.

---

## Task queue

| Id | Title | Files (code; tests) | Depends on | Never at once with (shared file) | Effort |
|---|---|---|---|---|---|
| T1 | `DeviceLine`, the typed known line | `cable/deviceLine.ts` (new); `cable/deviceLine.spec.ts` (new) | none | none | medium |
| T2 | The voice sources throw only known lines | `cable/cableHost.ts`, `cable/voiceSegments.ts`; `cable/cableVoice.spec.ts`, `cable/voiceSegments.spec.ts` | T1 | T3 | high |
| T3 | The two voice catch-alls send only known lines | `cable/cableSession.ts`; `cable/cableVoice.spec.ts`, `cable/cableSession.spec.ts` | T1, T2 | T2, T6 | high |
| T4 | A refusal in the clear reaches the caller as a code | `device/deviceLink.ts`; `device/deviceLink.spec.ts` | none | none | medium |
| T5 | A remote fork refusal carries its code alone | `services/fleetRouter.ts`; `services/fleetRouter.spec.ts` | none | none | medium |
| T6 | The Fork toast shows only known lines | `cable/cableSession.ts`; `cable/cableSession.spec.ts` | T1 | T3 | medium |
| T7 | Cloud refusals by status, never the maker's words | `cloud/bridge.ts`, `cloud/cursor.ts`, `cloud/devin.ts`; `cloud/adapters.spec.ts` | none | T8 | medium |
| T8 | MCP failures: one neutral line; busy by its code | `cloud/mcp.ts`, `cloud/fo.ts`; `cloud/adapters.spec.ts` | none | T7 | high |

**Queue facts:**
- **Shared files:** `cable/cableSession.ts` and `cableSession.spec.ts` serialise T6 and T3, `cable/cableVoice.spec.ts`
  serialises T2 and T3, and `cloud/adapters.spec.ts` serialises T7 and T8. `cable/cableHost.ts` is T2's alone.
- **Ready at once:** T1, T4, T5 and T7.
- **Start order:**
  1. T1, T4, T5 and T7 together.
  2. T2 and T6 together once T1 lands; their files do not overlap.
  3. T8 when T7 has left `adapters.spec.ts`.
  4. T3 last, once T2 has landed and T6 has left `cableSession.ts`.
- **Critical path:** T1 → T2 → T3. T3 waits for T2 because a gate that lands first would turn the transcriber's
  sign-in and quota lines into the generic line.

---

### Task T1: `DeviceLine`, the typed known line

**Files:** Create `cable/deviceLine.ts` and `cable/deviceLine.spec.ts`. `deviceLine.ts` imports only `errorKind` from
`lib/log.ts`. The spec imports only `deviceLine.ts`, so `architecture.coreSpecs.txt` does not change.

**Interfaces:** Produces:
```ts
/** The fixed token a known line is logged by. */
export type DeviceLineKind = 'signed_out' | 'sign_in' | 'upload_refused' | 'quota' | 'voice_unavailable'
  | 'stt_http' | 'stt_failed' | 'upload_timed_out'
/** A line this daemon's own code wrote for a device: a fixed string (with a status number at most), never text another
 *  program sent. The only error whose words a device catch-all sends (#5352). `name` is 'DeviceLine'. */
export class DeviceLine extends Error { constructor(readonly kind: DeviceLineKind, line: string) }
/** What a device catch-all shows for [error], and the kind its log line names: a DeviceLine's own line and kind, else
 *  [fallback] and errorKind(error). Never the error's message. Told by instanceof, never by a name or a field. */
export function shownLine(error: unknown, fallback: string): { line: string; kind: string }
```

- [ ] **Step 1: Write the failing tests** in `deviceLine.spec.ts`.
  1. `'a known line shows its own words and kind'`:
     `shownLine(new DeviceLine('quota', 'Voice service busy. Try again shortly'), 'Voice failed. Try again.')` returns
     `{ line: 'Voice service busy. Try again shortly', kind: 'quota' }`. The error is an `Error`, and its `name` is
     `'DeviceLine'`.
  2. `'anything else shows the fallback and its kind, never its words'`, with the fallback
     `'Voice failed. Try again.'`. For each case, `JSON.stringify` of the result does not contain the marker:

     | Thrown | `kind` |
     |---|---|
     | `new Error(OUTSIDE)` | `Error` |
     | `new TypeError(OUTSIDE)` | `TypeError` |
     | `new DOMException(OUTSIDE, 'AbortError')` | `AbortError` |
     | `Object.assign(new Error(OUTSIDE), { code: 'ECONNRESET' })` | `ECONNRESET` |
     | the string `OUTSIDE` | `string` |
     | `undefined` | `undefined` |
  3. `'an error that only says it is a known line is not one'`:
     `shownLine(Object.assign(new Error(OUTSIDE), { name: 'DeviceLine', kind: 'quota' }), 'X')` returns
     `line === 'X'`.
- [ ] **Step 2: Run, expect FAIL.** It fails to compile because the module is new.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/deviceLine.spec.ts`
- [ ] **Step 3: Implement** `deviceLine.ts`.
- [ ] **Step 4: Run, expect PASS.** Use the command in Step 2.
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(cli): only a typed known line is shown by a device catch-all (#5352)`
  - Code: `cable: DeviceLine, the one error whose words a device shows (#5352)`

### Task T2: The voice sources throw only known lines

**Files:**
- Modify `cable/cableHost.ts`:
  - imports (`DeviceLine`; `AuthSessionError` from `../lib/authSession.js`);
  - `transcribe()`: the signed-out throw at `:1954`, the two `accessToken()` calls inside #5349's `try` (`:1991`,
    `:1998`), the non-2xx throw at `:2011` and the `success: false` throw at `:2014-2015`;
  - `transcriptionFailure()` at `:2039-2064`, which returns `line: DeviceLine` in place of `message: string`. Its
    known-code list (`:2048-2051`) becomes one module constant that both paths read.
- Modify `cable/voiceSegments.ts:207`: throw `new DeviceLine('upload_timed_out', 'Voice upload timed out. Try again')`.
- Tests:
  - `cable/cableVoice.spec.ts`, describe `'cabled voice transcription'` (`:51-204`), with `OUTSIDE` at the file's top;
  - `cable/voiceSegments.spec.ts:289-300`.

**Interfaces:** Consumes T1's `DeviceLine`. Produces: `DaemonCableHost.transcribe()` throws a `DeviceLine` for every
line it writes. Every other failure leaves as it came: a post that fails, an abort, or `res.json()`'s `SyntaxError`.

| Failure | `kind` | Line (verbatim) |
|---|---|---|
| no `accessToken`, or `signedIn()` is false | `signed_out` | `Sign in on your computer to use voice` |
| a 401 after the retry; `AUTONOMOUS_ENV_MISMATCH` or `_NOT_ALLOWED`; a token `MISSING`, `INVALID_REFRESH` or `SIGN_IN_AGAIN`; a 200 `success: false` whose code is a sign-in code | `sign_in` | `Sign in again on your computer to use voice` |
| a 403 | `upload_refused` | `Voice service rejected upload (403). Try again` |
| a 429 (the quota line) | `quota` | `Voice service busy. Try again shortly` |
| a status of 500 or more; a token `UNAVAILABLE` or any other token failure | `voice_unavailable` | `Voice service unavailable. Try again` |
| any other non-2xx | `stt_http` | `Transcription failed (HTTP <status>)` |
| a 200 `success: false` with any other code, or none | `stt_failed` | `Transcription failed. Try again` |
| an upload past its time (`voiceSegments.ts:207`) | `upload_timed_out` | `Voice upload timed out. Try again` |

The sign-in codes for a 200 are `UNAUTHORIZED`, `AUTONOMOUS_ENV_MISMATCH` and `AUTONOMOUS_ENV_NOT_ALLOWED`. This waits
on the leader's answer to report question 4; the proposed answer is as written here.

New log lines, each next to the throw:
- `cable: stt token failed code=<AuthSessionError code | errorKind(err)>`;
- `cable: stt failed code=<known code | unknown>`.

The `cable: stt HTTP …` line and #5349's `cable: stt token=… posts=… · …` line stay as they are.

- [ ] **Step 1: Write the failing tests** in `cableVoice.spec.ts`, beside the existing ones.
  1. `'a 200 that says success:false shows a fixed line by its code, never its words (#5352)'`, an `it.each` over:

     | `error.code` in the body | `kind` | Line |
     |---|---|---|
     | `STT_FAILED` | `stt_failed` | `Transcription failed. Try again` |
     | `AUTONOMOUS_ENV_MISMATCH` | `sign_in` | `Sign in again on your computer to use voice` |
     | `UNAUTHORIZED` | `sign_in` | `Sign in again on your computer to use voice` |
     | none | `stt_failed` | `Transcription failed. Try again` |
     | `'test-access-token'` | `stt_failed` | `Transcription failed. Try again` |

     Each body is `{ success: false, error: { code, message: OUTSIDE } }` with status 200. The call rejects
     `toBeInstanceOf(DeviceLine)` and `toMatchObject({ kind, message })`. The log holds
     `cable: stt failed code=<code, or unknown for the last two>`, and `JSON.stringify(log.mock.calls)` does not
     contain the marker.
  2. `'a sign-in the session refuses asks to sign in again; any other token failure says unavailable (#5352)'`, an
     `it.each` over `MISSING`, `INVALID_REFRESH` and `SIGN_IN_AGAIN` (each `sign_in`), `UNAVAILABLE`
     (`voice_unavailable`), and a plain `new Error(OUTSIDE)` (`voice_unavailable`, logged `code=Error`). Each
     `AuthSessionError` is `new AuthSessionError(OUTSIDE + ' Run harness login.', code)`.
     - `fetch` is never called.
     - The log holds `cable: stt token failed code=<code>`, and a line that matches
       `/^cable: stt token=\d+ms wait=\d+ms posts=0 · failed$/`, which is #5349's.
     - No log line holds the marker.
  3. `'a refresh refused after a 401 asks to sign in again, and the upload line counts the post (#5352)'` (Review
     Focus 2):
     - `accessToken` resolves `'old-token'` once, then rejects with `AuthSessionError(OUTSIDE, 'INVALID_REFRESH')`.
     - `fetch` answers `rejected(401, 'UNAUTHORIZED')`.
     - The call rejects with `{ kind: 'sign_in' }`, `fetch` is called once, and a line matches `/posts=1 · failed$/`.
  4. `'every line it writes is a known line (#5352)'`. Each row rejects `toBeInstanceOf(DeviceLine)` with this kind:

     | Answer | `kind` |
     |---|---|
     | 401 twice | `sign_in` |
     | `rejected(403, 'AUTONOMOUS_ENV_MISMATCH')` | `sign_in` |
     | the 403 HTML challenge of `:129-137` | `upload_refused` |
     | `rejected(429, 'VOICE_DAILY_LIMIT')` | `quota` |
     | `rejected(503, 'X')` | `voice_unavailable` |
     | `rejected(418, 'X')` | `stt_http`, message `Transcription failed (HTTP 418)` |
     | signed out (`auth.session = null`) | `signed_out` |
  5. In `voiceSegments.spec.ts`, `'a timed-out attempt fails with its message, and its late answer is ignored'`
     (`:289`) also expects `done` to reject `toBeInstanceOf(DeviceLine)` with `{ kind: 'upload_timed_out' }`.
- [ ] **Step 2: Run, expect FAIL.**
  - Tests 1-3 fail because today the outside words are rethrown.
  - Tests 4-5 fail because today a plain `Error` is thrown.
  - The existing tests in the file stay green.

  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableVoice.spec.ts src/cable/voiceSegments.spec.ts`
- [ ] **Step 3: Implement** the table and the log lines.
  - Wrap each `accessToken()` call inside #5349's `try` (`:1990-2000`), for example with a `.catch` that logs and
    throws the `DeviceLine`, so the `catch` at `:2001-2004` still says `failed` and rethrows.
  - Leave `post()`'s errors and `res.json()`'s errors as they are.
  - Comments say why: a 200 `success: false`'s message and an `AuthSessionError`'s message carry another program's
    words (#5352).
- [ ] **Step 4: Run, expect PASS.**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableVoice.spec.ts src/cable/voiceSegments.spec.ts src/cable/cableHost.spec.ts`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(cli): a voice failure is thrown as a known line by its code, never the backend's words (#5352)`
  - Code: `cable: transcribe() throws known lines; a token error and success:false say a fixed line by code (#5352)`

### Task T3: The two voice catch-alls send only known lines

**Files:**
- Modify `cable/cableSession.ts`:
  - add `const VOICE_FAILED = 'Voice failed. Try again.'` beside `NOT_SENT` (`:61`);
  - the transcription catch at `:3207-3218`;
  - the route catch at `:3349-3359`.
  - Nothing else in `answerVoice` changes: not the `decide` calls, `logTurn`, the cancels or the `reply` log
    (`:3130-3137`).
- Modify `cable/cableVoice.spec.ts`: move `LoopbackPort`, `agents` and `talk()` (`:209-273`) from inside
  `describe('each voice turn reports one end')` to the file's top level, unchanged, then add the describe below.
- Modify `cable/cableSession.spec.ts`, using fact 4:
  - `:2445`, `'tags transcription errors with the recording id'`, throws
    `new DeviceLine('voice_unavailable', 'Voice service unavailable. Try again')` and expects that line with
    `uploadId: 'failed'`;
  - `:3008`, `'says so rather than guessing when transcription fails'`, expects `Voice failed. Try again.`;
  - `:4595` expects `error('reply-1', 'Voice failed. Try again.')`;
  - `:15525` throws the same `DeviceLine` as `:2445` and expects its line.
  - Any other test there that expected a plain `Error`'s words on the glass changes the same way: it throws a
    `DeviceLine` when its point is the words, else it expects the fixed line.

**Interfaces:** Consumes T1's `shownLine` and `DeviceLine`, and T2's known lines.

**The rule, at both catches:**
- `const { line, kind } = shownLine(err, VOICE_FAILED)`.
- While `current()` holds, log one line: `cable: voice stt failed kind=<kind>` at the transcription catch, or
  `cable: voice route failed kind=<kind>` at the route catch.
- Then `reply({ t: 'voice.error', message: line })`.
- A known line logs its own kind too: the spec gives `DeviceLine.kind` to the log.

- [ ] **Step 1: Write the failing tests.** In `cableVoice.spec.ts`, under
  `describe('a voice failure shows a known line, never outside words (#5352)')`, each with
  `talk({ …, log: (line) => lines.push(line) })`:
  1. `'an unknown error behind the transcription shows the fixed line; the log keeps its kind'`:
     - `transcribe` throws `new Error(OUTSIDE)`.
     - `port.voice()` equals `[{ t: 'voice.error', uploadId: 'u1', message: 'Voice failed. Try again.' }]`.
     - `lines` contains `cable: voice stt failed kind=Error` and `cable: voice → error "Voice failed. Try again."`, and
       no line holds the marker.
     - Again with `new TypeError('fetch failed')`, which gives `kind=TypeError`.
  2. `'an unknown error behind the route shows the fixed line; the log keeps its kind'`: `route` throws
     `new Error(OUTSIDE)`; `speak()` names no agent. The dial gets the same frame, and the log holds
     `cable: voice route failed kind=Error`.
  3. `'a known line behind either catch shows its own words'`:
     - `transcribe` throws `new DeviceLine('quota', 'Voice service busy. Try again shortly')`, which shows that line and
       logs `kind=quota`.
     - `route` throws `new DeviceLine('voice_unavailable', 'Voice service unavailable. Try again')`, which shows that
       line.
  4. `"the transcriber's own lines still reach the dial"` (spec test 6). It pins what must not break.
     - `const real = setup()` once, then
       `talk({ transcribe: (pcm, rate, lang, signal) => real.host.transcribe(pcm, rate, lang, signal) })`, with
       `real.fetchMock` answering each case.
     - 401 twice shows `Sign in again on your computer to use voice`.
     - `rejected(429, 'X')` shows `Voice service busy. Try again shortly`.
     - `accessToken` rejecting with `AuthSessionError(OUTSIDE, 'MISSING')` shows
       `Sign in again on your computer to use voice`.
  5. `'a 200 page that is not JSON shows the fixed line, never the page'` (Review Focus 1):
     - Use the real host as in test 4, with `fetch` answering
       `new Response(\`<html>${OUTSIDE}</html>\`, { status: 200, headers: { 'content-type': 'text/html' } })`.
     - The dial gets `Voice failed. Try again.`, and the session's log holds `kind=SyntaxError`.
     - No device frame and no log line, the session's or the host's, holds `<html` or the marker.
  6. The four `cableSession.spec.ts` changes listed under Files.
- [ ] **Step 2: Run, expect FAIL.**
  - Tests 1, 2 and 5 fail because the outside words reach the glass.
  - Test 3 fails because there is no `kind=` line yet.
  - Test 4 passes, since it pins.
  - `:3008` and `:4595` fail on the new line.

  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableVoice.spec.ts src/cable/cableSession.spec.ts`
- [ ] **Step 3: Implement** the rule at both catches. A comment says why: any error's message can hold another
  program's words, and only a `DeviceLine` is this daemon's own (#5352).
- [ ] **Step 4: Run, expect PASS.** Use the command in Step 2, then
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableHost.spec.ts src/cable/voiceSegments.spec.ts`.
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(cli): the voice catch-alls show only a known line and log the kind (#5352)`
  - Code: `cable: the voice transcription and route catches send only known lines (#5352)`

### Task T4: A refusal in the clear reaches the caller as a code

**Files:**
- Modify `device/deviceLink.ts`:
  - `route()` (`:1149`) takes a fourth parameter, `sealed = false`. The two calls that pass what the gateway opened
    (`:904`, `:1063`) pass `true`; the call for a frame in the clear (`:1066`) passes `false`.
  - The `*_result` error branch (`:1221-1224`) rejects with `payload.error` when the frame was sealed. That is a peer's
    reply, a non-goal, left as today. A frame in the clear rejects with `payload.error` when it matches
    `/^[A-Z_]{1,64}$/`, else with `'REFUSED'`.
  - The log line at `:1222` does not change: it already logs a code or a length.
- Test: `device/deviceLink.spec.ts`, beside `'a device\'s error is logged by its code or length'` (`:274`), which does
  not change.

- [ ] **Step 1: Write the failing test** `'a refusal in the clear reaches the caller as a code, never its words (#5352)'`:
  - Set up with `lane()` and `link.online()`.
  - For each pair below, call `const answer = link.rpc('agent_fork', { agentId: 'c1' }, CLOUD)`, then read the
    request id from `server.received`'s n-th `agent_fork` frame (`payload.requestId`).
  - Send it back with `server.send({ type: 'agent_fork_result', machineId: CLOUD, payload: { requestId, error } })`.
  - Expect `answer` to reject `toMatchObject({ message: expected })`.

  | `error` sent | `expected` |
  |---|---|
  | `OUTSIDE` | `REFUSED` |
  | `'AGENT_BUSY'` | `AGENT_BUSY` |
  | `'A'.repeat(65)` | `REFUSED` |
  | `'not_found'` | `REFUSED` |
  | `'E2EE_REQUIRED'` | `REFUSED` (fact 6) |

  The log holds `device: agent_fork_result error=text(2000)`, and no line holds the marker.
- [ ] **Step 2: Run, expect FAIL.** Today the call rejects with the words.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/device/deviceLink.spec.ts -t "refusal in the clear|logged by its code or length"`
- [ ] **Step 3: Implement.** A comment says why: the hub writes an exception's text there (`deviceWs.ts:1183`), and
  only the gateway's opened frames are a machine's own (#5352).
- [ ] **Step 4: Run, expect PASS.**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/device/deviceLink.spec.ts src/device/deviceFleet.spec.ts`
- [ ] **Step 5: Commit** the red test, then the code.
  - Red: `test(cli): a result refused in the clear reaches the caller as a code (#5352)`
  - Code: `device: a result in the clear is refused by its code, never its words (#5352)`

### Task T5: A remote fork refusal carries its code alone

**Files:**
- Modify `services/fleetRouter.ts:364-366`: the catch sets `result = { ok: false, error: 'FORK_FAILED' }`, with no
  `detail`. The doc above `forkAgent` (`:345-350`) says a remote refusal carries its code alone, and that the lane logs
  the far end's own code (`deviceLink.ts:1222`).
- Test: `services/fleetRouter.spec.ts:651-659`.

- [ ] **Step 1: Write the failing test.** Rename `'forks a remote agent on its machine, and reports the far end’s
  refusal'` to `'… and reports the far end’s refusal by a code alone, never its words (#5352)'`.
  - `fleet.forkAgent` throws `new Error(OUTSIDE)` for `r2`.
  - `(await router.forkAgent('r2')).result` equals `{ ok: false, error: 'FORK_FAILED' }`, and `JSON.stringify` of the
    outcome does not hold the marker.
  - The `r1` assertions stay.
- [ ] **Step 2: Run, expect FAIL.** Today `detail` is the words.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/services/fleetRouter.spec.ts -t "fork"`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, with the file still at 100%:
  - `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/services/fleetRouter.spec.ts src/cable/cableHost.spec.ts`
  - `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/services/fleetRouter.spec.ts --coverage --coverage.include=src/services/fleetRouter.ts --coverage.reporter=text`
    shows 100 in every column.
- [ ] **Step 5: Commit** the red test, then the code.
  - Red: `test(cli): a remote fork refusal reaches the dial by a code alone (#5352)`
  - Code: `fleet: a remote fork refusal carries FORK_FAILED, never the far end's words (#5352)`

### Task T6: The Fork toast shows only known lines

**Files:**
- Modify `cable/cableSession.ts`:
  - add `const NOT_FORKED = 'Could not fork it. Try again.'` beside `NOT_SENT` (`:61`). It is not named
    `FORK_FAILED`, which is already a code (T5);
  - the `agent.fork` case (`:2184-2193`).
- Test: `cable/cableSession.spec.ts`, beside `'forks on the dial\'s agent.fork and toasts only a refusal'` (`:3124`),
  which does not change.

**Interfaces:** Consumes T1's `shownLine`.

**The rule:**
- `.then`: a refusal toasts `result.detail ?? NOT_FORKED`, and never `result.error`. This waits on the leader's
  answers to report questions 1 and 2; the proposed answer is as written here.
- `.catch`: `const { line, kind } = shownLine(err, NOT_FORKED)`, then log `cable: fork failed kind=<kind>` and toast
  `line`.

- [ ] **Step 1: Write the failing tests.**
  1. `'a fork refused with no words of its own shows the fixed line, never its code (#5352)'`: `forkAgent` answers
     `{ ok: false, error: 'FORK_FAILED' }`. The toast's `text` is `Could not fork it. Try again.`. Wait with
     `vi.waitFor`.
  2. `'a fork that throws shows the fixed line; the log keeps its kind (#5352)'`:
     - `forkAgent` rejects with `new Error(OUTSIDE)`, with `log: (line) => lines.push(line)`.
     - The toast is `Could not fork it. Try again.`, and `lines` contains `cable: fork failed kind=Error`.
     - No sent frame or line holds the marker.
  3. Review Focus 5: the existing `:3124` test still toasts the local core's `detail`,
     `Wait for it to finish, then fork.`.
- [ ] **Step 2: Run, expect FAIL.** Today test 1 toasts `FORK_FAILED`, and test 2 toasts the words.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableSession.spec.ts -t "fork"`
- [ ] **Step 3: Implement** the rule. A comment says why: a refusal's code is no line for a person, and a thrown
  error's message can be another program's words (#5352).
- [ ] **Step 4: Run, expect PASS.**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableSession.spec.ts`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(cli): the Fork toast shows a fixed line, never a code or an error's words (#5352)`
  - Code: `cable: the Fork toast shows only known lines (#5352)`

### Task T7: Cloud refusals by status, never the maker's words

**Files:**
- Modify `cloud/bridge.ts:100-109`: `refusal(name: string, status: number): CloudError`. The `json` parameter and
  `said` go. The 401/403, 409 and 429 lines stay, and any other status gives `CLOUD_FAILED` with
  `` `${name} answered ${status}.` ``.
- Modify `cloud/cursor.ts`:
  - `:46` becomes `refusal(NAME, answer.status)`.
  - `:63` becomes `throw new CloudError('CLOUD_FAILED', \`${NAME} answered 502: No agent was made.\`)`, today's
    words.
  - Import `CloudError` from `./types.js`.
- Modify `cloud/devin.ts`:
  - `:58` as `cursor.ts:46`;
  - `:63` becomes `refusal(NAME, 403)`;
  - `:77` becomes `` `${NAME} answered 502: No session was made.` `` as `cursor.ts:63` does.
  - The two 502 sites keep today's words, which waits on the leader's answer to report question 3; the proposed answer
    is as written here.
- Test: `cloud/adapters.spec.ts`.

- [ ] **Step 1: Write the failing tests.**
  1. `'says a maker\'s refusal as a person reads it'` (`:88-96`), with the second argument dropped from each call:
     - `refusal('Devin Cloud', 400)` and `refusal('Devin Cloud', 500)` each give `'Devin Cloud answered <status>.'`.
     - The 401, 409 and 429 lines and codes are unchanged.
  2. `'a maker\'s words never reach the launch: Cursor and Devin say the status alone (#5352)'`:
     - `cursorAdapter(apiBridge([{ status: 500, json: { detail: OUTSIDE } }]).bridge, async () => 'c').start(…)` rejects
       `{ code: 'CLOUD_FAILED', message: 'Cursor Cloud answered 500.' }`.
     - `devinAdapter(apiBridge([{ status: 500, json: { error: { message: OUTSIDE } } }]).bridge, …).start(…)` rejects
       `'Devin Cloud answered 500.'`.
  3. Review Focus 5: `'No agent was made'` (`:251`) and `'No session was made'` (`:155`) stay green, unchanged.
- [ ] **Step 2: Run, expect FAIL.** Today the maker's words are added. Test 1 fails to compile on the dropped
  argument.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cloud/adapters.spec.ts`
- [ ] **Step 3: Implement.** The doc on `refusal()` says it reads no body: the body is the maker's words (#5352).
- [ ] **Step 4: Run, expect PASS.**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cloud/adapters.spec.ts src/cloud/service.spec.ts src/cloud/bridge.socket.spec.ts`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(cli): a cloud maker's refusal is said by its status alone (#5352)`
  - Code: `cloud: refusal() answers by status, never the maker's words (#5352)`

### Task T8: MCP failures: one neutral line; busy by its code

**Files:**
- Modify `cloud/mcp.ts`:
  - move the busy pattern and its comment from `fo.ts:58-61` here;
  - add `private failed(text: unknown): CloudError`, which gives `'BUSY'` when `text` is a string that matches the
    pattern, else `'CLOUD_FAILED'`, always with the message `` `${this.name} did not answer. Try again.` ``. The text
    is read only to classify: it is never shown or logged.
  - `request()` (`:76-77`) throws `this.failed(error?.message)` for a missing reply or a JSON-RPC `error`.
  - `call()` (`:91`) throws `this.failed(text)` for `isError`.
- Modify `cloud/fo.ts`: the busy pattern goes, and `:92-93` tests
  `error instanceof CloudError && error.code === 'BUSY'`.
- Test: `cloud/adapters.spec.ts`, describes `'Fo'` (`:282`) and `'the MCP client'` (`:359`).

- [ ] **Step 1: Write the failing tests.**
  1. In `'says a refused connection, an error and a failed tool as a person reads them'` (`:366-398`), modes `'tool'`
     (`text: OUTSIDE`) and `'error'` (`message: OUTSIDE`) reject
     `{ code: 'CLOUD_FAILED', message: 'Fo did not answer. Try again.' }`. Add a mode `'stray'`, which answers another
     id: `replyTo` finds nothing, and the call gives the same line. The 401, 404, 500 and unreachable lines are
     unchanged.
  2. `'a busy answer is told by its code, whichever way the server says it (#5352)'` (Review Focus 4):
     - A `serve()` handler gives mode `'busy-tool'` (`isError`, text `'session busy with another run, retry'`) and mode
       `'busy-error'` (JSON-RPC `error.message: 'busy with another run'`). Each rejects
       `{ code: 'BUSY', message: 'Fo did not answer. Try again.' }`.
     - A text with no busy words gives `CLOUD_FAILED`.
  3. In `'retries while Fo says its conversation is busy, then says so'` (`:333-349`):
     - The mock throws `new CloudError('BUSY', 'Fo did not answer. Try again.')`.
     - The non-busy mock throws `new CloudError('CLOUD_FAILED', 'Fo did not answer. Try again.')`, which rejects with
       that line and adds no pause.
  4. `'Fo\'s busy answer over MCP is retried, then answered (#5352)'` (spec test 7). It pins what must not break.
     - A `serve()` MCP whose `ask_fo` answers `isError` with busy text twice, then `{ status: 'done', reply: 'Blue' }`.
     - `foAdapter(async () => new McpClient(base, 'Fo'), () => new Date(), async (ms) => { pauses.push(ms) }).send(…)`
       resolves, and `pauses` equals `[3000, 3000]`.
- [ ] **Step 2: Run, expect FAIL.**
  - Test 1 fails because today the line is `Fo: <words>`.
  - Test 2 fails because today the code is `CLOUD_FAILED`.
  - Test 3 fails because today `fo.ts`'s pattern misses the neutral line, so nothing is retried.
  - Test 4 passes today.

  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cloud/adapters.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cloud/adapters.spec.ts src/cloud/service.spec.ts`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(cli): an MCP failure says one neutral line, and busy is a code (#5352)`
  - Code: `cloud: MCP failures say one neutral line; busy is classified before the words go (#5352)`

---

## Verification

A tester runs these on the final head.

1. **The changed specs, each command with at most 4 workers:**
   `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/deviceLine.spec.ts src/cable/cableVoice.spec.ts src/cable/voiceSegments.spec.ts src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts src/device/deviceLink.spec.ts src/device/deviceFleet.spec.ts src/services/fleetRouter.spec.ts src/cloud/adapters.spec.ts src/cloud/service.spec.ts src/cloud/bridge.socket.spec.ts`
2. **Typecheck:** `cd cli && npm run typecheck`. `cli/` has no lint script and no formatter gate.
3. **The sweep holds:**
   - `grep -n "(err as Error).message" cli/src/cable/cableSession.ts` no longer finds the lines at the three
     catch-alls.
   - `grep -n "json.error?.message\|error.message.slice\|text.slice(0, 300)\|said.slice" cli/src/cable/cableHost.ts cli/src/cloud/mcp.ts cli/src/cloud/bridge.ts`
     finds nothing.
   - `grep -rn "new DeviceLine(" cli/src` shows a fixed string, or a status number, at every site.
4. **Local gate: `cli-core`.**
   - `scripts/local-checks.py` selects it through `CHECKS["cli-core"]`'s `cli/src/services/*`, which matches
     `services/fleetRouter.ts` and its spec.
   - The core lists select it too: `cable/cableVoice.spec.ts` and `device/deviceLink.spec.ts` are in
     `architecture.coreSpecs.txt`, which `required_checks` reads.
   - No other check applies:
     - `cli-serial` takes `cli/src/cable/serial*` and `windowsSerial*`, which this change does not touch.
     - `cli-sharing` takes `cli/src/sharing/*`, also untouched.
     - No `CLI_SHARED` file changes.
   - To confirm: `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` prints
     `cli-core`.
   - To run it: `cd cli && HARNESS_TEST_WORKERS=4 npm run test:core`. The core-specs plugin fails fast if a new spec
     needs listing (fact 11). `fleetRouter.ts` stays at 100%.
   - For the receipt: from a clean tree at the tested head, run `HARNESS_TEST_WORKERS=4 python3 scripts/local-checks.py --run`
     and paste its fence in the PR body. It is a macOS receipt.
   - If Node 22's SQLite specs fail, prefix both commands with
     `PATH=$HOME/.harness/runtime/node-v24.22.2-darwin-arm64/bin:$PATH`. That is Node 24, inside
     `cli/package.json`'s `>=22.15.0 <27`.
5. **End to end: none.** No e2e file changes. `cli/e2e/dialTerminalVoice.e2e.ts` matches only lines sent with
   `reply` (`… did not answer.` and the refusals), and those do not change.
6. **PR CI:** whatever `scripts/ci-plan.py` selects for these paths. Start no extra run.
7. **The PR body** names:
   - the platforms: the daemon on macOS, Linux and Windows, from shared code;
   - the red-then-green tests per task;
   - the `cli-core` receipt;
   - the list below.

   The CLI ships at once after the merge (the PM's call).

## Named, not fixed (for the PR body)

These are the other eleven places where backend or provider text reaches a client as it came. They are numbered as in
the issue's sweep, and the leader opens them as one follow-up item. Paths are under `cli/src/`, at `7522cf74ac`.

5. **The account gateway's proxied bodies:** `gateway/accountRoutes.ts:49-50` (`recorded`, used by `forward` at
   `:54`). A backend body reaches the Desktop's `unwrapApiResponse` as it came. **Fix:** a non-2xx body becomes
   `{ error: { code, message } }` with a fixed line by status, and the log holds the code only.
6. **Share invitations:** `sharing/owner.ts:490` (`body.error?.message || body.message`). It goes to `grants.failed`
   (`sharing/grants.ts:84`), then to `grants.json` and the Share dialog. **Fix:** a fixed line by status; log the code
   only.
7. **Machine sharing:** `lib/sharedMachinesPort.ts:97` (`text(error.message)`). It goes to
   `services/sharedMachines.ts:177`, then to the Desktop. **Fix:** a fixed line by code.
8. **Shared tabs:** `messages/sharedTabs.ts:164` (`new MessageError(error.code, String(error.message))`). It goes out
   as `detail` at `:1358`, `messages/service.ts:1075` and `:3220`. **Fix:** a fixed line by `error.code`.
9. **Experiments, in the core:** `core/experiments.ts:134-135`. The backend's `error.message` becomes the 502 body's
   message, which reaches the Desktop. **Fix:** always `ACCOUNT_UNAVAILABLE`'s own line; log the code. This one is a
   core change, so it needs the core's own review.
10. **`harness login --json`:** `cli.ts:884`, `:905` and `:925`, and also `:625` and `:948`. Each sends
    `(err as Error).message` to the Desktop's sign-in screen. The message comes from `lib/controlPlane.ts:43`
    (`json.error?.message`) or `lib/loginCallback.ts:99` (SSO's `?error=`). **Fix:** a fixed line by `code`.
11. **Sharing close reasons:** `sharing/relay.ts:141-142` and `:169` (`reason.toString()`, `frame.payload?.reason`).
    They reach the Desktop window through `localWsServer.ts:399` and `:403-404`. **Fix:** a fixed line by close code
    (4403, 1012).
12. **The connectors gateway:** `lib/connectors/gateway.ts:50` (`envelope?.error?.message`). It becomes a
    `ConnectorError`, which reaches the Desktop's Connections through `lib/connectors/connect.ts:57` and
    `services/connectors.ts:298`. **Fix:** always `Harness answered <status>. Try again shortly.`; log the code.
13. **The engine sign-in's last line:** `lib/engineSignIn.ts:286-288`. The login process's last output line goes into
    `detail`, which the phone shows. It is shown on purpose today (a PM call). **Fix:** always
    `<Who> did not take it. Try again.`; log the exit code.
14. **Device-log errors:** `lib/e2ee/deviceLogSyncer.ts:941` (`detail: answer.error`), the backend's
    `devlog_append_result` error. It goes through `gateway/start.ts:548` to the Desktop, and to `cli.ts:2569`
    (`harness devices remove`). Also `deviceLogSyncer.ts:302` (`registerError`), which `lib/e2ee/deviceDisplay.ts:168`
    shows. **Fix:** a known code, else a fixed line; log the code.
15. **Relay close codes:** `gateway/tabRelay.ts:179` (`reason: reason.toString()`). It is not shown today, since
    `messages/sharedTabs.ts:1381-1387` reads only the code. Also `lib/remoteRelay.ts:934`, `:746` and `:749`, which
    reach `localWsServer.ts:489`. **Fix:** send the close code alone, with a fixed line by code.
