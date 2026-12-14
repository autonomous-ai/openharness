# Outside text never becomes a person's words: the other ten places (#5366) Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): a queue of tasks, each in its
> own worktree, its failing test committed before its code. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At the ten places #5352's sweep named (5–8 and 10–15), no backend's, SSO's, relay's or engine's own text
reaches the Desktop, the phone, the CLI's terminal or JSON, a saved file or the log as it came. Each place keeps only a
code where the outside text enters, shows a fixed line by status or code, and logs the code or kind.

**Architecture:** T1 moves #5352's typed line to a shared, non-core `lib/knownLine.ts`:
- an area's fixed table (`KnownLines`);
- `lineOf`, a line with a status number at most;
- the `KnownLine` error and `shownLine`;
- two code rules: `knownCode` for a set the daemon enumerates, and `codeOf` for the log's own code shape.

`cable/deviceLine.ts` becomes the device area on top of it, with the same words. `lib/backendLine.ts` is the Harness
backend's area. Every other task stops the outside text at its own entry, inside the classes that are there today
(`MessageError`, `ConnectorError`/`GatewayError`, `PortFailure`, `RelayConnectError`). The Desktop's shared-harness
panel maps the share relay's codes to its own lines. No core file changes.

**Tech Stack:** TypeScript (`cli/`) and vitest; Dart and Flutter (`desktop/`) for T8. No new dependency.

**Spec:** [docs/plans/2026-12-14-raw-text-followup-design.md](2026-12-14-raw-text-followup-design.md). The spec is the
authority, and its "The leader's answers" section wins over anything above it. Executors read both.

Line numbers are this worktree's (`4ff5b4a4c6`, with #5365). The spec's are `7522cf74ac`'s. Every path is under
`cli/src/` unless it says otherwise.

## Settled calls (the brief; not reopened)

- **Approach A:** a shared `KnownLine` outside the core, which the core never imports. `cable/deviceLine.ts` becomes
  the device area on top of it, with #5365's tests still green. T1 does this move.
- **Each place** stops outside text where it enters, shows a fixed line by status or code, and logs only the code or
  kind. The existing classes stay; outside text just never enters them.
- **Q1, the engine sign-in:**
  - `codeUrl` is host-checked to Claude's own sign-in host.
  - The failure detail is always `<Who> did not take it. Try again.`, and the exit code goes in the log.
  - A test shows another host refused.
- **Q2, the core:** no core file changes.
  - Item 7 is fixed at `services/sharedMachines.ts`.
  - Items 11 and 15 are fixed at their producers.
  - The two core sinks are named in the PR.
- **Calls 4–7:**
  - Close reasons are relay codes from a known set; anything else becomes a fixed token. The Desktop's panel maps
    codes to its own lines.
  - Stored share errors show the fixed line where they are shown. There is no migration.
  - Shared tabs map by `error.code`.
  - `harness login` without `--json` is in scope.
- **Experiments** is its own PR (`fix/5366-experiments-core`), not this plan.
- **The PM:** this is a security fix, and the CLI releases with each merged part.

## Global Constraints

- **Not in the core.**
  - No file listed in `architecture.coreFiles.txt` changes. That includes `core/**`, `lib/log.ts`,
    `lib/relayFrames.ts`, `lib/sharedMachinesPort.ts`, `localWsServer.ts`, `lib/authSession.ts` and `core/api.ts`.
  - `lib/knownLine.ts`, `lib/backendLine.ts` and `cable/deviceLine.ts` never join that list.
  - If a step seems to need the core, stop and ask the leader.
- **One way.**
  - Words a person reads come only from an area's `KnownLines` table, through `lineOf` or a `KnownLine`. A line may
    name `{status}` once; nothing else is put into it.
  - A code passes by `knownCode` (a set) for relay close reasons, and by `codeOf` (the log's code shape) everywhere
    else.
  - No task writes its own scheme for either.
- **Copy:** the lines in "The areas" below, verbatim. Every line marked *today* keeps its exact words.
- **Logs:**
  - Only `errorKind(error)`, `codeOrLength(value)`, numbers and fixed words.
  - Never a body, a message, a URL, a token or a reason.
  - `architecture.failureLogs.spec.ts` checks every new line.
- **The outside text in every red test:**
  - It is one long, odd message, the same in each spec file that needs it:
    `const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)`.
  - A WebSocket close reason holds at most 123 bytes, so a test that closes a real socket uses `OUTSIDE.slice(0, 120)`.
  - Dart: `final outside = ('OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n' * 30).substring(0, 2000);`
  - Each test asserts that `OUTSIDE-WORDS-5366` appears in no reply, frame, saved file, terminal line or log line.
- **Tests:**
  - vitest, red first. No fixed sleeps: wait with `vi.waitFor`, `until` or the file's own helper.
  - Every command starts with `export PATH=$HOME/.local/node22/bin:$PATH`, since `npx` is not on PATH otherwise.
  - Run one spec with `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/<path>.spec.ts`. Add `-t "<name>"` for one
    test.
  - Flutter needs `export PATH=$HOME/.local/flutter/bin:$PATH`. Run
    `cd desktop && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 <files>`.
- **Coverage:** `src/services/**` stays at 100% (`test:core`), and so does `src/sharing/**` (`test:sharing`).
- **Core specs:**
  - A new spec imports no core-listed file directly.
  - If one must, `npx tsx scripts/gen-core-specs.ts` lists it, and the task tells the leader:
    `architecture.coreSpecs.txt` then becomes a shared file.
- **Platforms:** the daemon on macOS, Linux and Windows, from shared code with no platform branch. T8 is the Desktop
  on every platform.
- **Comments and names:** comments say why and name #5366. Names follow [naming-system.md](../naming-system.md).
- **Commits:** each task commits its red tests first, then its code.
  - Red: `test(cli): <what the test pins> (#5366)`. T8's is `test(desktop): … (#5366)`.
  - Code: `<area>: <what changed> (#5366)`.
- **Desktop:** run `dart format` on T8's own two files only. Check the commit's file list.

## Code facts the spec did not have

1. **Core-listed files on the paths:**
   - `lib/relayFrames.ts` (`RelayConnectError`), `lib/log.ts`, `lib/sharedMachinesPort.ts`, `localWsServer.ts` and
     `lib/authSession.ts` are in `architecture.coreFiles.txt`.
   - `core/api.ts` types `TabFrame.closed` as `{ code: number; reason: string }`.
   - So the fixes go into what these files are given, never into them.
2. **The core's shared-machines answer puts a thrown error's message in the code slot**
   (`lib/sharedMachinesPort.ts:46-47`, `{ error: error.message }`). `failure()` (`:93-99`) then uses it as
   `failed.code`. T4 must check the code as well as the message.
3. **The Desktop's shared-harness panel shows the close reason as it came** (`desktop/lib/sharing/shared_harness_panel.dart:207-208`,
   then `_end(reason)` at `:314-323`).
   - Only a 4403 or 4404 close, or a final select refusal, reaches `_end` (`desktop/lib/ws/ws_conn.dart:1268-1298`).
   - A 1011, 1012 or 1013 close reconnects, and its reason is never shown.
   - The owner's own words reach the guest in `observer_closed` (`sharing/owner.ts:187`): `Access removed`,
     `Sharing ended or invitation expired`, `Owner disconnected` (with `retry`), and `Invalid observer …`.
4. **The Desktop branches on these close reasons:**
   - `MACHINE_OFFLINE`, `NOT_YOUR_MACHINE`, `MACHINE_ENV_MISMATCH`, `MACHINE_PAYMENT_PENDING` and
     `MACHINE_SUBSCRIPTION_REQUIRED` (`ws_conn.dart:100-106` and `:1268-1278`);
   - `NO_PEER_LINK` and `E2E_DENIED` (`desktop/lib/state/app_state.dart:9021`).
   - The backend's own close reasons (`auth expired`, `env:<env>`, `Sharing ended`, `server restart`; see
     `backend/src/lib/webWs.ts:155-161` and `:516`) are read by no client.
5. **The backend's words are today's lines.** Agent Messages refuses with the words in
   `backend/src/routes/agentMessages.ts:14-25`, and share invitations with those at
   `backend/src/routes/harnessShares.ts:130-152`. T3's and T5's tables copy those words, so what a person reads does
   not change.
6. **`requestJson` (`lib/controlPlane.ts:43`) serves more than the login.**
   - `harness machines` and `harness privacy` use it, as do `qrSignIn` and `claimTicket`.
   - `qrSignIn.ts:134` reads `.code === 'QR_INVALID'`, and `:69`, `:134` and `:152` read `.status`. Both must ride
     along.
   - The QR path needs no change of its own once `requestJson` throws fixed lines.
7. **More login sites than the sweep named:**
   - `cli.ts:842` (`saveSignIn`'s `unresolved`) passes the machine lookup's message on, to `:780` and `:813`.
   - `cli.ts:1102` (the pasted URL's `?error=`) builds `SSO login failed: <error>`, as `lib/loginCallback.ts:99` does.
   - `cli.ts:904` tells a timeout by `LOGIN_TIMEOUT_MESSAGE` (`lib/loginCallback.ts:37`).
8. **An `AuthSessionError` keeps the SSO service's words on purpose.**
   - The words come from `lib/authRefresh.ts:83-85`, and `lib/authSession.spec.ts:427` pins them ("the upstream's own
     words, kept").
   - `cli.ts:624` rethrows one to `onError`, which prints it.
   - This plan stops it wherever `harness login` shows a line (`shownLine`). It names the source and the rethrow in
     the PR rather than changing them.
9. **Claude's sign-in host:**
   - Claude Code 2.1.341, 2.1.345 and 2.1.346 carry `https://claude.com/cai/oauth/authorize` as their claude.ai sign-in
     page. That is the one `--claudeai` prints.
   - The console's page is `https://platform.claude.com/oauth/authorize`.
   - `engineSignIn.spec.ts:20-21` and `engineSignIn.real.spec.ts:31` use the same host.
10. **The phone shows `detail` for any error code** (`mobile/lib/chat/engine_sign_in.dart:180-192`). T10 needs no phone
    change.
11. **The connectors gateway has a second entry.** A poll that failed sends `result.error` as it came
    (`lib/connectors/gateway.ts:115`), into `Flows` (`lib/connectors/connect.ts:57`) and on to the Desktop.
12. **The remote relay has two more ways for outside words to reach `localWsServer.ts:489`'s close reason:**
    - a close before the session is ready (`lib/remoteRelay.ts:887`, the backend's reason in the message);
    - a token error (`:647`), whose `AuthSessionError` carries the SSO service's words (fact 8).
13. **The account routes' clients branch on codes, not words.** The add-phone dialog reads `NO_INTENT`, `EXPIRED`
    and `BUSY`, and QR sign-in reads `EXPIRED`. So T2 keeps a code that has a code's shape.
14. **Gates by path (`scripts/local-checks.py`):**
    - `cli-sharing` takes `cli/src/sharing/*`.
    - `cli-core` takes `cli/src/services/*`, and every path listed in either core list.
    - These specs are core-listed: `sharing/owner.spec.ts`, `sharing/relay.spec.ts`, `gateway/share.spec.ts`,
      `authCommand.spec.ts`, `lib/connectors/connectors.spec.ts`, `lib/e2ee/deviceLogSyncer.spec.ts`,
      `lib/remoteRelay.spec.ts`, `lib/remoteRelayRefusal.spec.ts` and `gateway/tabRelay.spec.ts`.
    - `desktop-macos` does not take T8's paths.

## The areas: their lines and codes

These are proposed copy: the spec leaves it to the builder. *Today* means the exact words a person sees now; *new*
means new words.

| Area, file (task) | Kind or code | Chosen by | Line |
|---|---|---|---|
| backend, `lib/backendLine.ts` (T1) | `answered` | any refusal, by its status | `Harness answered {status}. Try again shortly.` (*today*, `connectors/gateway.ts:50`) |
| | `unreachable` | no answer | `Could not reach Harness. Check the connection and try again.` (*today*, `:44`) |
| share invitations, `sharing/owner.ts` (T3) | `self_invite` | code `SELF_INVITE` | `You already own this harness.` (*today*) |
| | `exists` | code `SHARE_EXISTS`, else status 409 | `This harness is already shared with that person.` (*today*) |
| | `unavailable` | status 403 | `This machine is not available to share.` (*today*) |
| | `refused` | anything else | `This invitation could not be shared. Remove it or add the email again to retry.` (*today*) |
| shared machines, `services/sharedMachines.ts` (T4) | `not_shared` | `NOT_SHARED` | `This machine is not shared with you.` (*today*) |
| | `public_domain` | `PUBLIC_DOMAIN` | `Sharing with a public email domain isn't offered.` (*new*; the backend's named the domain) |
| | `not_found` | `NOT_FOUND` | `Machine not found.` (*today*) |
| | `unreachable` | `UNAVAILABLE`, `NOT_SIGNED_IN`, `AUTH_UNAVAILABLE`, `BACKEND_UNREACHABLE`, `BACKEND_TIMEOUT`, `BACKEND_BAD_RESPONSE` | `The Harness backend could not be reached. Try again in a moment.` (*today*, the port's own) |
| | `refused` | anything else; `error` is `codeOf(code, 'REFUSED')` | `Harness refused it ({status}). Try again in a moment.` (*new*) |
| shared tabs, `messages/sharedTabLines.ts` (T5) | each backend code | `error.code` | Today's words for `FORBIDDEN`, `STALE_ROSTER`, `ROSTER_TOO_LARGE`, `SELF_INVITE`, `TAB_FULL`, `ALREADY_MEMBER`, `NOT_FOUND` and `EXPIRED` (`agentMessages.ts:16-20`), and `INVALID_TAB` `Choose a shared tab.` |
| | `BACKEND_REFUSED` | any other code; the code is kept by `codeOf` | `Harness refused it. Try again in a moment.` (*new*) |
| | move overrides | the `/move` call | `FORBIDDEN` `Only the tab's owner can move it, to a computer of theirs that is signed in.` and `NOT_FOUND` `This tab is no longer shared.` (*today*, `agentMessages.ts:22-24`) |
| login, `lib/loginCallback.ts` (T6) | `cancelled` | `?error=access_denied` | `Sign-in was cancelled in the browser.` (*new*) |
| | `failed` | any other `?error=` | `Sign-in failed in the browser. Try again.` (*new*) |
| | `timed_out` | the 5-minute wait | `SSO login timed out` (*today*, `LOGIN_TIMEOUT_MESSAGE`) |
| connectors (T9) | `GatewayError` messages | a refusal; no answer; a failed poll | `answered` with status, and `unreachable`, from the backend area; a failed poll gets `The sign-in did not finish. Try again.` (*today*). The 401/403 line stays. |
| engine sign-in, `lib/engineSignIn.ts` (T10) | `SIGN_IN_FAILED` | the login exits non-zero | `Claude did not take it. Try again.` or `Codex did not take it. Try again.` (*today*'s fallback) |
| | `SIGN_IN_FAILED` | a printed page off Claude's host | `That sign-in page isn't Claude's. Try again.` (*new*) |

**Codes, no lines:**
- **Share relay (T7):** `SHARE_CODES` is `SHARING_ENDED`, `ACCESS_REMOVED` and `OWNER_OFFLINE`. `gateway/share.ts`
  sends `SHARE_UNAVAILABLE` for anything else.
- **The Desktop panel (T8):** `ACCESS_REMOVED` shows `Access removed`, and any other reason shows `Sharing ended`.
  Both words are *today*'s.
- **Remote relay (T12):**
  - `SELECT_REFUSALS` is `NOT_YOUR_MACHINE`, `MACHINE_ENV_MISMATCH`, `MACHINE_PAYMENT_PENDING`,
    `MACHINE_SUBSCRIPTION_REQUIRED` and `MACHINE_OFFLINE`.
  - Its tokens are `machine_select_error` (*today*), `RELAY_CLOSED` and `SIGN_IN_UNAVAILABLE` (both *new*).
  - A close before the session is ready says `relay closed before session ready` alone.
  - The tab relay's close reason is `''`.
- **Device log (T11):** `codeOf(error, 'REFUSED')`.

## Review Focus

1. **A refusal whose code is itself words:** lower case, spaces, 41 characters or more, or a code-shaped word the
   daemon does not list. It never passes as a code. Tests: T2 test 1, T4 test 1, T5 test 1 (`codeOf`) and T12 test 1
   (`knownCode`).
2. **A share invitation an older daemon saved with the backend's words in `grants.json`.** It shows as the fixed line,
   and the file is not rewritten. Test: T3 test 2.
3. **A printed sign-in page on a host that only looks like Claude's:** `claude.com.evil.example`,
   `user@claude.com`, `claude.com:8443`, or another host with `claude.com` in its query. It is refused, the login is
   ended and no page opens, while Claude's real page still opens. Tests: T10 tests 1 and 2.
4. **A relay close after the session is up, with an empty or odd reason.** It becomes `RELAY_CLOSED`, while a
   select refused `MACHINE_OFFLINE` still closes the window with `MACHINE_OFFLINE` (1013), which parks it. Test: T12
   test 3, beside the unchanged `remoteRelayRefusal.spec.ts:162`.
5. **`harness login` without `--json`.** Each refusal is one `✗ <line>` on stderr with exit 1, and no "Failed to
   start adapter" or stack. Test: T6 test 4.

---

## Task queue

| Id | Title | Files (code; tests) | Depends on | Never at once with | Effort |
|---|---|---|---|---|---|
| T1 | `KnownLine`, shared; the device and backend areas | `lib/knownLine.ts` (new), `lib/backendLine.ts` (new), `cable/deviceLine.ts`; `lib/knownLine.spec.ts` (new), `cable/deviceLine.spec.ts` | none | none | medium |
| T2 | Account routes answer a refusal by its status | `gateway/accountRoutes.ts`; `gateway/accountRoutes.spec.ts` | T1 | none | medium |
| T3 | Share invitations: fixed lines, saved and shown | `sharing/owner.ts`; `sharing/owner.spec.ts` | T1 | none | medium |
| T4 | Machine sharing: a fixed line by code | `services/sharedMachines.ts`; `services/sharedMachines.spec.ts` | T1 | none | medium |
| T5 | Shared tabs: their own line by `error.code` | `messages/sharedTabLines.ts` (new), `messages/sharedTabs.ts`; `messages/sharedTabs.spec.ts` | T1 | none | high |
| T6 | `harness login`: fixed lines, with or without `--json` | `lib/controlPlane.ts`, `lib/loginCallback.ts`, `cli.ts`; `lib/controlPlane.spec.ts` (new), `lib/loginCallback.spec.ts`, `authCommand.spec.ts` | T1 | none | high |
| T7 | Share relay closes say codes | `sharing/relay.ts`, `gateway/share.ts`; `sharing/relay.spec.ts`, `gateway/share.spec.ts` | T1 | none | medium |
| T8 | The shared-harness panel's own line per code | `desktop/lib/sharing/shared_harness_panel.dart`; `desktop/test/shared_harness_panel_test.dart` | none (T7's codes are pinned here) | none | medium |
| T9 | Connectors: `Harness answered <status>`, code in the log | `lib/connectors/gateway.ts`, `services/connectors.ts`; `lib/connectors/connectors.spec.ts`, `services/connectors.spec.ts` | T1 | none | medium |
| T10 | Engine sign-in: Claude's host only, a fixed failure line | `lib/engineSignIn.ts`; `lib/engineSignIn.spec.ts` | none | none | medium |
| T11 | Device-log refusals: a code or a token | `lib/e2ee/deviceLogSyncer.ts`; `lib/e2ee/deviceLogSyncer.spec.ts` | T1 | none | medium |
| T12 | Remote and tab relay: known codes, the code alone | `lib/remoteRelay.ts`, `gateway/tabRelay.ts`; `lib/remoteRelayRefusal.spec.ts`, `lib/remoteRelay.spec.ts`, `gateway/tabRelay.spec.ts` | T1 | none | high |

**Queue facts:**
- **Shared files:** no two tasks share a file. T7 and T8 share only the codes `SHARING_ENDED` and `ACCESS_REMOVED`,
  which are pinned above.
- **Ready at once:** T1, T8 and T10.
- **Start order:**
  1. T1, T8 and T10 together.
  2. Once T1 lands: T2, T3, T4, T5, T6, T7, T9, T11 and T12, all together.
- **Critical path:** T1 → T6.

---

### Task T1: `KnownLine`, shared; the device and backend areas

**Files:**
- Create `lib/knownLine.ts`, which imports only `errorKind` and `codeOrLength` from `./log.js`.
- Create `lib/backendLine.ts`.
- Create `lib/knownLine.spec.ts`. It imports only the two new modules, so `architecture.coreSpecs.txt` does not
  change.
- Modify `cable/deviceLine.ts`, on top of `KnownLine`. Keep its exports: `DeviceLineKind`, `DEVICE_LINES`,
  `DeviceLine` and `shownLine`, which it re-exports.
- Modify `cable/deviceLine.spec.ts`: one assertion.

**Interfaces:** Produces:
```ts
// lib/knownLine.ts
/** One area's fixed lines, by kind: the one place its words are written. A line may name `{status}` once. */
export type KnownLines<K extends string> = Readonly<Record<K, string>>
/** [lines][kind], its `{status}` filled with [status] when that is an integer, else with `?`. */
export function lineOf<K extends string>(lines: KnownLines<K>, kind: K, status?: number): string
/** A line this daemon's own code wrote: an area's words, a status number at most (#5352, #5366). `name` 'KnownLine';
 *  an area's subclass sets its own. */
export class KnownLine<K extends string = string> extends Error { constructor(lines: KnownLines<K>, readonly kind: K, status?: number) }
/** A KnownLine's own line and kind, else [fallback] and errorKind(error). Told by instanceof, never by a name. */
export function shownLine(error: unknown, fallback: string): { line: string; kind: string }
/** [value] when [codes] holds it, else [other]: only known codes pass. */
export function knownCode(codes: ReadonlySet<string>, value: unknown, other: string): string
/** [value] when it is a code by the log's own rule (`codeOrLength(value) === value`), else [other]. */
export function codeOf(value: unknown, other: string): string

// lib/backendLine.ts: the Harness backend's area
export type BackendLineKind = 'answered' | 'unreachable'
export const BACKEND_LINES: KnownLines<BackendLineKind>   // the two lines in "The areas"
export class BackendLine extends KnownLine<BackendLineKind> {   // name 'BackendLine'
  constructor(kind: 'answered', status: number)
  constructor(kind: 'unreachable')
}

// cable/deviceLine.ts: `DEVICE_LINES.stt_http` becomes 'Transcription failed (HTTP {status})'; every shown line is
// unchanged. `DeviceLine extends KnownLine<DeviceLineKind>` keeps its two overloads and name 'DeviceLine'.
```

- [ ] **Step 1: Write the failing tests** in `lib/knownLine.spec.ts`:
  1. `'a known line is its table's words, a status number at most (#5366)'`. Take
     `const LINES = { a: 'A {status}.', b: 'B.' }`:
     - `lineOf(LINES, 'a', 418)` is `'A 418.'`, and `lineOf(LINES, 'a', NaN)` is `'A ?.'`.
     - `lineOf(LINES, 'b', 500)` is `'B.'`.
     - `new KnownLine(LINES, 'a', 502)` is an `Error` whose name is `'KnownLine'`, kind `'a'` and message `'A 502.'`.
  2. `'anything but a known line shows the fallback and its kind, never its words (#5366)'`: #5352's six rows (`Error`,
     `TypeError`, `AbortError`, `ECONNRESET`, `string`, `undefined`), each with `OUTSIDE`. Then the posing case:
     `Object.assign(new Error(OUTSIDE), { name: 'KnownLine', kind: 'a' })` shows the fallback.
  3. `'only a listed code passes (#5366)'`: `knownCode(new Set(['MACHINE_OFFLINE']), v, 'RELAY_CLOSED')`.
     - `'MACHINE_OFFLINE'` passes.
     - `OUTSIDE`, `'machine_offline'`, `''`, `42`, `undefined` and `'NOT_YOUR_MACHINE'` each give `'RELAY_CLOSED'`.
  4. `'a code passes by the log's own rule (#5366)'`: `codeOf(v, 'REFUSED')`.
     - `'TAB_FULL'` passes.
     - `OUTSIDE`, `'tab_full'`, `'A'.repeat(41)`, `''`, `null` and `7` each give `'REFUSED'`.
  5. `'the backend's lines (#5366)'`:
     - `new BackendLine('answered', 502).message` is `'Harness answered 502. Try again shortly.'`.
     - `new BackendLine('unreachable')` is an instance of `KnownLine`.
  6. `'the core never loads a known line (#5366)'`: `readFileSync('architecture.coreFiles.txt')` names none of
     `lib/knownLine.ts`, `lib/backendLine.ts` and `cable/deviceLine.ts`. `architecture.spec.ts`'s walk then fails on
     any core import of one.
  7. In `cable/deviceLine.spec.ts`, `'a known line shows its own words and kind'` also expects
     `new DeviceLine('quota')` to be an instance of `KnownLine`. Everything else there stays as it is.
- [ ] **Step 2: Run, expect FAIL.** The modules do not exist yet.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/knownLine.spec.ts src/cable/deviceLine.spec.ts`
- [ ] **Step 3: Implement.** `DeviceLine`'s constructor is `super(DEVICE_LINES, kind, status)`, then its name. The
  doc on `KnownLine` says why: #5352 and #5366, outside text is data.
- [ ] **Step 4: Run, expect PASS.** Run Step 2's command, then #5365's specs:
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableVoice.spec.ts src/cable/voiceSegments.spec.ts src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): one known line, shared, that the core never loads (#5366)`
  - Code: `lib: KnownLine, the one rule for a person's line; the device and backend areas on it (#5366)`

### Task T2: Account routes answer a refusal by its status (item 5)

**Files:** `gateway/accountRoutes.ts`:
- `recorded` (`:49-50`), which every `forward` (`:54`) and `report` (`:133`) use;
- the `PROXY_FAILED` answer (`:152`).

The test is `gateway/accountRoutes.spec.ts`.

**Interfaces:** Consumes T1's `BACKEND_LINES`, `lineOf` and `codeOf`. Produces:
- **A 2xx:** answered as today.
- **Any other status:**
  `{ status, body: { success: false, error: { code: codeOf(<the body's error.code, or error when that is a string>, 'BACKEND_ERROR'), message: lineOf(BACKEND_LINES, 'answered', status) } } }`.
  - A busy report keeps its `retry-after`.
  - One log line: `[gateway] <method> refused: <status> <codeOrLength(the body's code)>`.
- **A backend call that throws:** `PROXY_FAILED` with `BACKEND_LINES.unreachable`.

- [ ] **Step 1: Write the failing tests:**
  1. `'a backend refusal reaches the window as a fixed line by its status, never its words (#5366)'`. An `it.each` over
     403 bodies for `GET /api/desk`:

     | Body | `code` | Logged |
     |---|---|---|
     | `{ success: false, error: { code: 'DESK_BUSY', message: OUTSIDE } }` | `DESK_BUSY` | `DESK_BUSY` |
     | `{ success: false, error: { code: OUTSIDE, message: OUTSIDE } }` | `BACKEND_ERROR` | `text(2000)` |
     | `{ error: OUTSIDE }` | `BACKEND_ERROR` | `text(2000)` |
     | `{ message: OUTSIDE, error: 'Forbidden', statusCode: 403 }` | `BACKEND_ERROR` | `text(9)` |

     - Each answer equals `{ status: 403, body: { success: false, error: { code, message: 'Harness answered 403. Try again shortly.' } } }`.
     - The log holds `[gateway] GET refused: 403 <logged>`.
     - Neither the answer nor the log holds the marker.
  2. The same for a Store `PUT` and a `PATCH /api/auth/me`, one row each.
  3. In the report test (`:100-102`), the 429 body becomes
     `{ success: false, error: { code: 'USAGE_WRITE_CONFLICT', message: 'Harness answered 429. Try again shortly.' } }`,
     and `headers: { 'retry-after': '91' }` stays.
  4. `:148` and `:151`: the message becomes `'Could not reach Harness. Check the connection and try again.'`, and the
     log lines stay as they are.
- [ ] **Step 2: Run, expect FAIL.** Today the body passes as it came.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/gateway/accountRoutes.spec.ts`
- [ ] **Step 3: Implement.** The file's head comment loses "its answer is the backend's as it gave it" and says why:
  a refusal's words are the backend's (#5366).
- [ ] **Step 4: Run, expect PASS.** Run Step 2's command.
- [ ] **Step 5: Commit.**
  - Red: `test(cli): an account route says a refusal by its status, never the backend's words (#5366)`
  - Code: `gateway: the account routes answer a refusal with a fixed line by status; the log keeps the code (#5366)`

### Task T3: Share invitations: fixed lines, saved and shown (item 6)

**Files:**
- `sharing/owner.ts`:
  - add `SHARE_LINES: KnownLines<'self_invite' | 'exists' | 'unavailable' | 'refused'>`;
  - `sync()`'s refusal branch (`:488-492`);
  - the list's `error` (`:401`).
- The test is `sharing/owner.spec.ts`.

**Interfaces:** Consumes T1's `KnownLines`. Produces:
- **A refused publication** saves `grants.failed(id, line)`. The line is chosen by the body's `error.code`
  (`SELF_INVITE`, `SHARE_EXISTS`), else by status (409 `exists`, 403 `unavailable`), else `refused`.
- **One log line:** `[sharing] invitation refused · <status> <codeOrLength(code)>`.
- **The list shows** `publicationError` when it is one of `SHARE_LINES`' values, else `SHARE_LINES.refused`, and
  null as null. Nothing on disk is rewritten.

- [ ] **Step 1: Write the failing tests:**
  1. `'a refused invitation is saved and shown in a fixed line, never the backend's words (#5366)'`. An `it.each`:

     | Status | Body `error` | Line |
     |---|---|---|
     | 400 | `{ code: 'SELF_INVITE', message: OUTSIDE }` | `You already own this harness.` |
     | 409 | `{ code: 'SHARE_EXISTS', message: OUTSIDE }` | `This harness is already shared with that person.` |
     | 403 | `{ code: 'FORBIDDEN', message: OUTSIDE }` | `This machine is not available to share.` |
     | 422 | `{ code: OUTSIDE, message: OUTSIDE }` | the `refused` line |
     | 400 | none, body `{ message: OUTSIDE }` | the `refused` line |

     - `store.all()[0].publicationError` is the line.
     - The list's `shares[0].error` is the line.
     - The grants file on disk holds no marker.
     - A `console.log` spy holds `[sharing] invitation refused · <status> <code or text(n)>`, and no marker.
  2. `'an error saved before is shown only as a known line, and the file is not rewritten (#5366)'`:
     - `store.failed(id, OUTSIDE)`, as an older daemon saved it. The list's `error` is the `refused` line.
     - The file's bytes are the same before and after the list.
     - `store.failed(id, 'This machine is not available to share.')` lists that line.
  3. The existing `:197-200` mock adds `code: 'SELF_INVITE'`. `:1132-1134` (403, the backend's own words) and `:313`
     (a 400 with no body: the `refused` line) pass unchanged.
- [ ] **Step 2: Run, expect FAIL.** Today `:491` saves the body's message, and `:401` shows anything saved.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/sharing/owner.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, with `src/sharing/**` at 100%:
  `cd cli && HARNESS_TEST_WORKERS=4 npm run test:sharing`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): a refused share invitation is saved and shown in a fixed line (#5366)`
  - Code: `sharing: an invitation's refusal is a fixed line by code or status; a saved one shows only as one (#5366)`

### Task T4: Machine sharing: a fixed line by code (item 7)

**Files:** `services/sharedMachines.ts`:
- `answerFailure` (`:177`) and its three callers (`:301`, `:323`, `:333`);
- add `SHARED_MACHINE_LINES` and a table from code to kind.

The test is `services/sharedMachines.spec.ts`. `lib/sharedMachinesPort.ts` is core and does not change.

**Interfaces:** Consumes T1's `KnownLines`, `lineOf` and `codeOf`. Produces:
- **A port failure** answers `{ error: codeOf(f.failed.code, 'REFUSED'), message: lineOf(SHARED_MACHINE_LINES, kind, f.failed.status) }`,
  with the kind by code.
- **One log line through `deps.log`:** `refused: <status> <codeOrLength(f.failed.code)>`.

- [ ] **Step 1: Write the failing tests:**
  1. `'a refusal shows a fixed line by its code, never the backend's words (#5366)'`. An `it.each` over `get`, `set`,
     `add` and `remove`, each with port failures:

     | `failed` | Answer |
     |---|---|
     | `{ status: 400, code: 'PUBLIC_DOMAIN', message: OUTSIDE }` | `{ error: 'PUBLIC_DOMAIN', message: 'Sharing with a public email domain isn't offered.' }` |
     | `{ status: 404, code: 'NOT_SHARED', message: OUTSIDE }` | `{ error: 'NOT_SHARED', message: 'This machine is not shared with you.' }` |
     | `{ status: 502, code: 'BACKEND_UNREACHABLE', message: OUTSIDE }` | the `unreachable` line |
     | `{ status: 502, code: OUTSIDE, message: OUTSIDE }` (fact 2) | `{ error: 'REFUSED', message: 'Harness refused it (502). Try again in a moment.' }` |

     - `get` also carries its local policy, as today.
     - The log holds `refused: 400 PUBLIC_DOMAIN` and `refused: 502 text(2000)`.
     - No answer or log line holds the marker.
  2. Update `:141`, `:148` and `:182` to the table's lines.
- [ ] **Step 2: Run, expect FAIL.** Today `answerFailure` passes `failed.code` and `failed.message`.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/services/sharedMachines.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, with the file at 100%:
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/services/sharedMachines.spec.ts --coverage --coverage.include=src/services/sharedMachines.ts --coverage.reporter=text`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): machine sharing says a refusal in a fixed line by code (#5366)`
  - Code: `shared-machines: a port failure answers a fixed line by code, logged by its code (#5366)`

### Task T5: Shared tabs: their own line by `error.code` (item 8)

**Files:**
- Create `messages/sharedTabLines.ts`, with `SHARED_TAB_LINES` and `MOVE_LINES`: full tables keyed by code, with
  `BACKEND_REFUSED`.
- Modify `messages/sharedTabs.ts`:
  - `dataOf` (`:158-166`);
  - `call()` (`:277-279`) takes an optional table, and `move` (`:452`) passes `MOVE_LINES`;
  - the roster refusal notice (`:1458`): `error: codeOf(frame.error, 'REFUSED')`.
- The test is `messages/sharedTabs.spec.ts`.
- `messages/service.ts:1075` and `:3220` do not change. They send `MessageError`'s words, which are now fixed.

**Interfaces:** Consumes T1's `KnownLines` and `codeOf`. Produces `dataOf(reply, lines = SHARED_TAB_LINES)`, which
throws one of:
- `new MessageError(code, lines[code])` for a code the table holds;
- `new MessageError(codeOf(code, 'BACKEND_REFUSED'), lines.BACKEND_REFUSED)` for any other string code;
- today's `BACKEND_UNAVAILABLE` and `SHARED_TABS_UNSUPPORTED` as they are.

`staleAt` (`:168-171`) does not change.

- [ ] **Step 1: Write the failing tests:**
  1. `'a backend refusal is told in Harness's own line for its code, never the backend's words (#5366)'`. A
     `SharedTabs` whose backend answers the call with `{ status, body: { success: false, error: { code, message: OUTSIDE } } }`:

     | Call | `code` sent | Rejects with |
     |---|---|---|
     | `accept(inviteId)` | `NOT_FOUND` | `{ code: 'NOT_FOUND', message: 'This invitation is no longer available.' }` |
     | `accept(inviteId)` | `EXPIRED` | `{ code: 'EXPIRED', message: 'This invitation expired.' }` |
     | `move(id)` | `FORBIDDEN` | `{ code: 'FORBIDDEN', message: 'Only the tab's owner can move it, to a computer of theirs that is signed in.' }` |
     | `move(id)` | `NOT_FOUND` | `{ code: 'NOT_FOUND', message: 'This tab is no longer shared.' }` |
     | `revoke(inviteId)` | `WHO_KNOWS` | `{ code: 'WHO_KNOWS', message: 'Harness refused it. Try again in a moment.' }` |
     | `revoke(inviteId)` | `OUTSIDE` | `{ code: 'BACKEND_REFUSED', message: 'Harness refused it. Try again in a moment.' }` |

     `JSON.stringify` of each rejection holds no marker.
  2. `'a roster refusal from another machine is noticed by a code alone (#5366)'`:
     - As `:482-499` does, Alice refuses Bob's add with a sealed `roster_refused`, but with `error: OUTSIDE`.
     - The notice's `error` is `'REFUSED'`.
     - `readAll(w.bob.shared)` holds no marker.
  3. `:213` (`STALE_ROSTER`, the table's own words) and `:996` (`FORBIDDEN` on `move`, by code) pass unchanged.
- [ ] **Step 2: Run, expect FAIL.** Today `:164` puts `error.message` into the `MessageError`, and `:1458` keeps 64
  characters of the frame's words.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/messages/sharedTabs.spec.ts`
- [ ] **Step 3: Implement.** A comment says why: the backend's message is another program's words, so the daemon
  keeps its own copy of each line (#5366).
- [ ] **Step 4: Run, expect PASS:**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/messages/sharedTabs.spec.ts src/messages/sharedTabs.integration.spec.ts src/messages/service.sharedTabs.spec.ts`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): a shared tab's refusal is told in Harness's line for its code (#5366)`
  - Code: `messages: shared tabs map the backend's refusal by code to their own lines (#5366)`

### Task T6: `harness login`: fixed lines, with or without `--json` (item 10)

**Files:**
- `lib/controlPlane.ts:41-45` (`requestJson`).
- `lib/loginCallback.ts`:
  - add `LOGIN_LINES`, `LoginLine` and `ssoRefusal`;
  - the `?error=` reject (`:99`) and the timeout (`:112`);
  - `LOGIN_TIMEOUT_MESSAGE` stays equal to `LOGIN_LINES.timed_out`.
- `cli.ts`:
  - `:620-628`, `:880-886`, `:902-908`, `:923-927` and `:946-950`;
  - `:842` (`saveSignIn`) and `:1102`.
- Tests:
  - `lib/controlPlane.spec.ts` (new), with `fetch` stubbed by `vi.stubGlobal`;
  - `lib/loginCallback.spec.ts`;
  - `authCommand.spec.ts`, with its `fakeBackend` and `Refusal`.

**Interfaces:** Consumes T1's `BackendLine`, `BACKEND_LINES`, `shownLine`, `KnownLine` and `codeOf`. Produces:
- **`requestJson` on a non-ok answer or `success: false`** throws
  `Object.assign(new BackendLine('answered', res.status), { status: res.status, code: codeOf(json.error?.code, 'BACKEND_ERROR') })`.
  - `.status` and `.code` still ride along (fact 6).
  - A fetch that fails throws as today, in Node's own words.
- **`lib/loginCallback.ts`:**
  ```ts
  export type LoginLineKind = 'cancelled' | 'failed' | 'timed_out'
  export const LOGIN_LINES: KnownLines<LoginLineKind>
  export class LoginLine extends KnownLine<LoginLineKind> {}   // name 'LoginLine'
  /** `access_denied` is `cancelled`; any other `?error=` is `failed`. The text is read only to classify. */
  export function ssoRefusal(error: string): LoginLine
  ```
- **`cli.ts`:**
  - Every failure that `browserSignIn` and the already-signed-in check report, in both modes, is
    `return signInFailure(json, emit)(code, shownLine(err, FALLBACK).line)`. Today they `emit` under `--json` and
    `throw` otherwise.
  - `FALLBACK` is `BACKEND_LINES.unreachable` for `BACKEND_ERROR` and `EXCHANGE_FAILED`, and `LOGIN_LINES.failed` for
    `CALLBACK_ERROR`.
  - `TIMEOUT` is told by `err instanceof LoginLine && err.kind === 'timed_out'`.
  - `saveSignIn` passes `shownLine(err, BACKEND_LINES.unreachable).line`, and `:1102` rejects with
    `ssoRefusal(error)`.
  - The `AuthSessionError` rethrow at `:624` stays (fact 8, named in the PR).

- [ ] **Step 1: Write the failing tests:**
  1. In `lib/controlPlane.spec.ts`, `'a refusal is thrown as the backend's line by its status; its code rides along (#5366)'`:
     - A 502 `{ success: false, error: { code: 'SSO_FAILED', message: OUTSIDE } }` rejects as a `BackendLine` with
       `{ message: 'Harness answered 502. Try again shortly.', status: 502, code: 'SSO_FAILED' }`.
     - `code: OUTSIDE` gives `code: 'BACKEND_ERROR'`.
     - A 503 HTML body of `OUTSIDE` gives `'Harness answered 503. Try again shortly.'`.
     - A 401 `QR_INVALID` keeps `code: 'QR_INVALID'` and `status: 401`.
  2. In `lib/loginCallback.spec.ts`, update `:113-121`:
     - `?error=access_denied` rejects `toBeInstanceOf(LoginLine)` with `'Sign-in was cancelled in the browser.'`.
     - `?error=${encodeURIComponent(OUTSIDE)}` rejects with `'Sign-in failed in the browser. Try again.'`.
     - The browser still gets its 400 page.
     - `:123`'s timeout is a `LoginLine` with `'SSO login timed out'`.
  3. In `authCommand.spec.ts`, `'every refusal under --json is a fixed line, never the backend's or SSO's words (#5366)'`.
     Each row is one `jsonChild` against a `fakeBackend`, and no line on stdout or stderr holds the marker:

     | Refused where | Fake | Result line |
     |---|---|---|
     | authorize | `authorizeNative: () => new Refusal(502, 'SSO_FAILED', OUTSIDE)` | `{ code: 'BACKEND_ERROR', message: 'Harness answered 502. Try again shortly.' }` |
     | callback | the browser lands on `?error=${encodeURIComponent(OUTSIDE)}` | `{ code: 'CALLBACK_ERROR', message: 'Sign-in failed in the browser. Try again.' }` |
     | exchange | `exchange: () => new Refusal(502, 'SSO_FAILED', OUTSIDE)` | `{ code: 'EXCHANGE_FAILED', message: 'Harness answered 502. Try again shortly.' }` |
     | machine | `resolveComputer: () => new Refusal(503, 'UNAVAILABLE', OUTSIDE)` after an exchange | `{ code: 'BACKEND_ERROR', message: 'Harness answered 503. Try again shortly.' }` |
  4. `'without --json, a refusal is one line on stderr, never the backend's words (#5366)'` (Review Focus 5):
     - `runAsync(root, ['login'], base)` with the authorize refusal exits 1.
     - stderr contains `✗ Harness answered 502. Try again shortly.` and not `Failed to start adapter`.
     - No output holds the marker.
  5. `:668` (an unreachable backend) keeps `code: 'BACKEND_ERROR'`, with
     `message: 'Could not reach Harness. Check the connection and try again.'`.
- [ ] **Step 2: Run, expect FAIL.**
  - Tests 1–3 fail because the words pass today.
  - Test 4 fails because the human path throws to `onError`.
  - `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/controlPlane.spec.ts src/lib/loginCallback.spec.ts src/authCommand.spec.ts`
- [ ] **Step 3: Implement.** Comments say why: a backend's or SSO's message, and anyone's `?error=` to the localhost
  callback, are another program's words (#5366).
- [ ] **Step 4: Run, expect PASS.** Run Step 2's command, then
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/qrSignIn.spec.ts src/loginForceRace.spec.ts src/gridCommand.spec.ts`.
- [ ] **Step 5: Commit.**
  - Red: `test(cli): harness login says a fixed line for each refusal, with or without --json (#5366)`
  - Code: `login: the control plane and the sign-in callback throw fixed lines; harness login shows only those (#5366)`

### Task T7: Share relay closes say codes (item 11)

**Files:**
- `sharing/relay.ts`:
  - add `export const SHARE_CODES = new Set(['SHARING_ENDED', 'ACCESS_REMOVED', 'OWNER_OFFLINE'])`;
  - the close handler (`:138-143`);
  - `observer_closed` (`:168-171`).
- `gateway/share.ts:21-22`.
- Tests: `sharing/relay.spec.ts` and `gateway/share.spec.ts`.
- The 1011 closes (`:174`, `:195`) and the other rejects (`:130`, `:136`, `:197`, `:308`, `:312`) are the daemon's
  own words. Their text does not change.

**Interfaces:** Consumes T1's `knownCode`. Produces:
- **The socket's close** gives `onClosed(4403, 'SHARING_ENDED')` for 4403, else `onClosed(1012, 'OWNER_OFFLINE')`.
  Before admission it rejects `new Error(<the same code>)`.
- **`observer_closed`** gives:
  - `retry` → `(1012, 'OWNER_OFFLINE')`;
  - a reason that is exactly the owner's `'Access removed'` → `(4403, 'ACCESS_REMOVED')`;
  - else `(4403, 'SHARING_ENDED')`.

  Before admission it rejects `new Error('SHARING_ENDED')`. The reason is read only to classify.
- **`shareWindows`** gives:
  - a `SharingEndedError` → `RelayConnectError('SHARING_ENDED', 4403)`;
  - else `RelayConnectError(knownCode(SHARE_CODES, error.message, 'SHARE_UNAVAILABLE'), 1013)`.

  So `localWsServer.ts:403-404` and `gatewayProcess.ts:148` get only codes.

- [ ] **Step 1: Write the failing tests:**
  1. `'a close says a relay code, never the words it came with (#5366)'`, in `relay.spec.ts` beside `:133`:

     | Event | `closed` called with |
     |---|---|
     | close 4403, `Buffer.from(OUTSIDE)` | `(4403, 'SHARING_ENDED')` |
     | close 1006, empty | `(1012, 'OWNER_OFFLINE')` |
     | `observer_closed { reason: OUTSIDE, retry: true }` | `(1012, 'OWNER_OFFLINE')` |
     | `observer_closed { reason: 'Access removed' }` | `(4403, 'ACCESS_REMOVED')` |
     | `observer_closed { reason: OUTSIDE }` | `(4403, 'SHARING_ENDED')` |

     No call holds the marker. Update `:136-147` to these codes.
  2. `'before admission, a close rejects with a code (#5366)'`:
     - A close 4403 `OUTSIDE` rejects `'SHARING_ENDED'`.
     - A close 1006 rejects `'OWNER_OFFLINE'`.
     - `observer_closed` rejects `'SHARING_ENDED'`.
     - Update `:170-172`.
  3. In `share.spec.ts`, update `:22-31`:
     - `SharingEndedError('Sharing ended or invitation expired')` gives `{ message: 'SHARING_ENDED', closeCode: 4403 }`.
     - `new Error('OWNER_OFFLINE')` gives `{ message: 'OWNER_OFFLINE', closeCode: 1013 }`.
     - `new Error(OUTSIDE)` and `'down'` each give `{ message: 'SHARE_UNAVAILABLE', closeCode: 1013 }`.
- [ ] **Step 2: Run, expect FAIL.** Today the backend's reason and the owner's words pass.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/sharing/relay.spec.ts src/gateway/share.spec.ts`
- [ ] **Step 3: Implement.** A comment names the Desktop's panel (T8), which shows its own line per code.
- [ ] **Step 4: Run, expect PASS**, with `src/sharing/**` at 100%. Run
  `cd cli && HARNESS_TEST_WORKERS=4 npm run test:sharing`, then
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/gateway/share.spec.ts src/gateway/gatewayProcess.spec.ts`.
- [ ] **Step 5: Commit.**
  - Red: `test(cli): a shared harness's close says a relay code, never the owner's or backend's words (#5366)`
  - Code: `sharing: the share relay closes and refuses with known codes alone (#5366)`

### Task T8: The shared-harness panel's own line per code (item 11, Desktop)

**Files:**
- `desktop/lib/sharing/shared_harness_panel.dart`:
  - add a top-level `String sharedHarnessEndText(String reason)`;
  - `onLocalFailure` (`:207-209`) calls `_end(sharedHarnessEndText(reason))`.
  - `onAuthFailure` keeps the Desktop's own words.
- The test is `desktop/test/shared_harness_panel_test.dart`.
- No design doc change: no element changes, only the words a notice may hold.

**Interfaces:** `sharedHarnessEndText('ACCESS_REMOVED')` is `'Access removed'`. Any other reason gives
`'Sharing ended'`: `SHARING_ENDED`, an older daemon's words, or `Sharing is unavailable` from the core.

- [ ] **Step 1: Write the failing tests:**
  1. In the test at `:504`, the fake daemon closes `(4403, 'ACCESS_REMOVED')`, and the test still finds
     `'Access removed'`.
  2. A new `testWidgets('a share closed with words shows Sharing ended, never the words (#5366)')`:
     - The fake daemon closes `(4403, outside.substring(0, 120))`.
     - `find.text('Sharing ended')` finds one widget.
     - `find.textContaining('OUTSIDE-WORDS-5366')` finds nothing.
  3. A third close, `(4403, 'Access removed')` (an older daemon's words), shows only `'Sharing ended'`.
- [ ] **Step 2: Run, expect FAIL.** Today the reason is the notice.
  `export PATH=$HOME/.local/flutter/bin:$PATH && cd desktop && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/shared_harness_panel_test.dart`
- [ ] **Step 3: Implement.** A comment says why: the reason came from the owner's daemon or the backend (#5366), and
  the panel shows its own line per code.
- [ ] **Step 4: Run, expect PASS.** Run Step 2's command, then
  `cd desktop && dart format lib/sharing/shared_harness_panel.dart test/shared_harness_panel_test.dart && flutter analyze lib/sharing/shared_harness_panel.dart test/shared_harness_panel_test.dart`.
  Also run `flutter test --concurrency=4 test/shared_tab_panes_test.dart test/share_write_flow_test.dart`.
- [ ] **Step 5: Commit.**
  - Red: `test(desktop): the shared-harness panel shows its own line per close code (#5366)`
  - Code: `desktop: the shared-harness panel maps the relay's close code to its own line (#5366)`

### Task T9: Connectors: `Harness answered <status>`, code in the log (item 12)

**Files:**
- `lib/connectors/gateway.ts`:
  - `:44` uses `BACKEND_LINES.unreachable`;
  - `:49-51`: every refusal is `Object.assign(new GatewayError(lineOf(BACKEND_LINES, 'answered', response.status)), { code: codeOf(code, 'BACKEND_ERROR') })`;
  - `:115` always says `'The sign-in did not finish. Try again.'`.
- `services/connectors.ts:296-299`: the catch logs `[connections] refused: ${errorKind(error)}` through `console.warn`.
- Tests: `lib/connectors/connectors.spec.ts` (describe `'the connector gateway'`, `:514`) and
  `services/connectors.spec.ts`.
- `GRANT_GONE` (`:46`) and the 401/403 line (`:47`) do not change.

**Interfaces:** Consumes T1's `BACKEND_LINES`, `lineOf` and `codeOf`. `errorKind` reads the `GatewayError`'s
`code`, so renew.ts's log line names it too.

- [ ] **Step 1: Write the failing tests:**
  1. `'the gateway's refusal is said by its status alone, its code kept for the log (#5366)'`:
     - `fake.fail = { status: 404, code: 'UNKNOWN_CONNECTOR', message: OUTSIDE }`. Then
       `gateway.call('connectors/start', {})` rejects as a `GatewayError` with
       `{ message: 'Harness answered 404. Try again shortly.', code: 'UNKNOWN_CONNECTOR' }`.
     - `{ status: 503, code: OUTSIDE, message: OUTSIDE }` gives `code: 'BACKEND_ERROR'`.
     - Update `:572-573` (503 `CONNECTORS_FAILED`) to `'Harness answered 503. Try again shortly.'`.
     - `:551`'s `NOT_CONNECTED` line stays.
  2. `'a sign-in the gateway says failed is said in Harness's own line (#5366)'`:
     - The fake's poll answers `{ status: 'failed', error: OUTSIDE }`.
     - `new gateway.GatewaySignIn('github').wait()` rejects with `'The sign-in did not finish. Try again.'`.
     - The flow's `error` (`Flows.get`) is the same line.
  3. In `services/connectors.spec.ts`, `'a refusal is answered in a fixed line and logged by its kind (#5366)'`:
     - A `connect` through a gateway that answers 502 `OUTSIDE` gives
       `{ error: 'CONNECTORS_FAILED', detail: 'Harness answered 502. Try again shortly.' }`.
     - A `console.warn` spy holds `[connections] refused: GatewayError BACKEND_ERROR`.
     - No answer or log line holds the marker.
- [ ] **Step 2: Run, expect FAIL.** Today `:50` and `:115` pass the gateway's words, and the service logs nothing.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/connectors/connectors.spec.ts src/services/connectors.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, with `services/connectors.ts` at 100%:
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/services/connectors.spec.ts --coverage --coverage.include=src/services/connectors.ts --coverage.reporter=text`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): a connector gateway refusal says its status, never the gateway's words (#5366)`
  - Code: `connectors: the gateway's refusal is Harness answered <status>; the code goes in the log (#5366)`

### Task T10: Engine sign-in: Claude's host only, a fixed failure line (item 13)

**Files:**
- `lib/engineSignIn.ts`:
  - add `export function isClaudeSignInPage(page: string): boolean`;
  - `read` (`:261-266`);
  - the `close` failure (`:285-288`);
  - add a sixth constructor parameter, `log: (line: string) => void = (line) => console.log(line)`.
- The test is `lib/engineSignIn.spec.ts`. Its `signInsOf` passes a `log` spy.
- `services/engineProbe.ts` does not change.

**Interfaces:**
- **`isClaudeSignInPage(page)`** is true when `new URL(page)` has protocol `https:`, hostname exactly `claude.com`
  (fact 9), no username, no password and no port. It is false for anything that does not parse.
- **`read` on a page `claudeSignInPageOf` found that is not Claude's:**
  - ends the job (`this.end(job)`);
  - sets `job.result = { error: 'SIGN_IN_FAILED', detail: 'That sign-in page isn't Claude's. Try again.' }`;
  - logs `[engine-sign-in] claude · page refused`, with no URL.
- **A login that exits non-zero** answers `{ error: 'SIGN_IN_FAILED', detail: '<Claude|Codex> did not take it. Try again.' }`
  and logs `[engine-sign-in] <engine> did not take it · exit <status>`.
- `codeUrl` and `url` for Claude's own page are as today.

- [ ] **Step 1: Write the failing tests:**
  1. `'a sign-in page off Claude's own host opens nothing and says so (#5366)'` (Review Focus 3). An `it.each` over
     these printed pages:
     - `https://claude.com.evil.example/cai/oauth/authorize?x=1`
     - `https://evil.example/?next=claude.com`
     - `https://user@claude.com/cai/oauth/authorize`
     - `https://claude.com:8443/cai/oauth/authorize`

     Each printed as `If the browser didn't open, visit: <page>`:
     - the next `read` answers the fixed `SIGN_IN_FAILED`;
     - `child.kill` was called with `'SIGKILL'`, and `done` was called;
     - no answer holds the page;
     - the log holds `[engine-sign-in] claude · page refused`.
  2. `'Claude's own page passes'`:
     - `isClaudeSignInPage(CODE_PAGE)` and `isClaudeSignInPage(LOCAL_PAGE)` are true.
     - The existing `:100-185` tests stay green.
  3. `'a sign-in the engine refuses says a fixed line; the log keeps its exit code (#5366)'`:
     - Claude: output `${OUTPUT}\n${OUTSIDE}`, then `close(1)`, gives `'Claude did not take it. Try again.'`.
     - Codex, as at `:61`, with `OUTSIDE` gives `'Codex did not take it. Try again.'`.
     - The log holds `… did not take it · exit 1`.
     - No answer or log line holds the marker.
     - Update `:71`, `:194` and `:431`.
- [ ] **Step 2: Run, expect FAIL.** Today any `https` page is taken, and the last output line is the detail.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/engineSignIn.spec.ts`
- [ ] **Step 3: Implement.** Comments say why: the line is read from the engine's mixed output, so another program's
  "visit:" line can be caught there, and its last line is its own words (#5366).
- [ ] **Step 4: Run, expect PASS:**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/engineSignIn.spec.ts src/lib/engineSignIn.real.spec.ts src/services/engineProbe.spec.ts`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): the engine sign-in opens only Claude's page and fails in a fixed line (#5366)`
  - Code: `engine-sign-in: Claude's sign-in host only; a refused sign-in says a fixed line, logged by exit code (#5366)`

### Task T11: Device-log refusals: a code or a token (item 14)

**Files:** `lib/e2ee/deviceLogSyncer.ts`:
- `register`'s refusal (`:301-303`): `registerError = codeOf(answer.error, 'REFUSED')`. The log line stays.
- `removeOnce` (`:941`): `{ ok: false, error: 'REFUSED', ...(code ? { detail: code } : {}) }` with
  `code = codeOf(answer.error, '')`, and one log line through `deps.log`:
  `[devlog] remove refused: <codeOrLength(answer.error)>`.

The test is `lib/e2ee/deviceLogSyncer.spec.ts`. `gateway/start.ts:548`, `cli.ts:2569` and `deviceDisplay.ts:165-169`
do not change: they now get a code or nothing.

**Interfaces:** Consumes T1's `codeOf`.

- [ ] **Step 1: Write the failing tests:**
  1. Update `:2211-2219` (`'says a refusal in words by its length, never its words'`): `registerError` is
     `'REFUSED'`, and the log keeps `text(27)`.
  2. `'a removal the backend refuses says its code, or none, never its words (#5366)'`:
     - `t.backend.append` answers `{ error: OUTSIDE }`. `t.syncer.remove(pub)` resolves `{ ok: false, error: 'REFUSED' }`,
       and the log holds `[devlog] remove refused: text(2000)`.
     - `{ error: 'TOO_MANY' }` resolves `{ ok: false, error: 'REFUSED', detail: 'TOO_MANY' }`.
     - No result or log line holds the marker.
  3. `:2201-2208` (`TOO_MANY` kept) and `:2695` (an unreadable log's own `UNAVAILABLE` words) pass unchanged.
- [ ] **Step 2: Run, expect FAIL.** Today both sites keep the backend's string.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/e2ee/deviceLogSyncer.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS:**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/e2ee/deviceLogSyncer.spec.ts src/lib/e2ee/deviceDisplay.spec.ts src/gateway/start.spec.ts`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): a device-log refusal reaches a person as a code, never the backend's words (#5366)`
  - Code: `devlog: a register or removal refusal keeps a code or REFUSED, logged by its code (#5366)`

### Task T12: Remote and tab relay: known codes, the code alone (item 15)

**Files:**
- `lib/remoteRelay.ts`:
  - add `export const SELECT_REFUSALS`;
  - the token (`:647`): on a throw, log `[relay] token failed: ${errorKind(error)}` and throw
    `new RelayConnectError('SIGN_IN_UNAVAILABLE')`;
  - `machine_select_error` (`:746-750`): the code is `knownCode(SELECT_REFUSALS, payload.error, 'machine_select_error')`,
    and the reason is `'deleted'` or undefined;
  - `:887`: `new RelayConnectError('relay closed before session ready', code)`;
  - `:934`: `entry.onClosed?.(code, knownCode(SELECT_REFUSALS, reasonBuf?.toString() ?? '', 'RELAY_CLOSED'))`.
- `gateway/tabRelay.ts:179`: `closed: { code, reason: '' }`. `messages/sharedTabs.ts:1381-1387` reads the code alone.
- Tests:
  - `lib/remoteRelayRefusal.spec.ts`, with `refusingBackend` (`:25`);
  - `lib/remoteRelay.spec.ts`, where `relayed()` (`:1256`) takes an `onClosed` and returns its server socket;
  - `gateway/tabRelay.spec.ts:315-322`.

**Interfaces:** Consumes T1's `knownCode`. The backoff, the 4401 retry, `MACHINE_OFFLINE`'s 1013 and the deleted
machine's `NOT_YOUR_MACHINE` + `deleted` work as today.

- [ ] **Step 1: Write the failing tests:**
  1. `'a select refused in words is refused by a known code or its token (#5366)'`:
     - `refusingBackend({ error: OUTSIDE, reason: OUTSIDE })`'s `window()` rejects as a `RelayConnectError` with
       `message: 'machine_select_error'`, `reason: undefined` and `closeCode: undefined`.
     - `{ error: 'machine_offline' }` gives the same token.
     - `:126`'s `NOT_YOUR_MACHINE` + `deleted` and `:162`'s `MACHINE_OFFLINE` pass unchanged.
     - `JSON.stringify` of each rejection holds no marker.
  2. `'a close before the session is ready, or a token that fails, says no outside words (#5366)'`:
     - A backend that closes `(4403, OUTSIDE.slice(0, 120))` on `machine_select` rejects with
       `{ message: 'relay closed before session ready', closeCode: 4403 }`.
     - A pool whose `accessToken` rejects `new AuthSessionError(OUTSIDE, 'UNAVAILABLE')` rejects with
       `{ message: 'SIGN_IN_UNAVAILABLE' }`. A `console.log` spy holds
       `[relay] token failed: AuthSessionError UNAVAILABLE` and no marker.
  3. `'a close after the session is up says a known code or RELAY_CLOSED (#5366)'` (Review Focus 4). The `relayed()`
     server closes the window's socket:
     - `(4000, OUTSIDE.slice(0, 120))` gives `onClosed(4000, 'RELAY_CLOSED')`;
     - `(4403, 'NOT_YOUR_MACHINE')` gives `onClosed(4403, 'NOT_YOUR_MACHINE')`;
     - an empty reason gives `'RELAY_CLOSED'`.
  4. In `tabRelay.spec.ts:315-322`, the server closes `(code, OUTSIDE.slice(0, 120))`, and `emit` is last called with
     `{ sharedTabId: TAB, closed: { code, reason: '' } }`.
- [ ] **Step 2: Run, expect FAIL.** Today the backend's reason, code and close words, and the token error's message,
  all pass.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/remoteRelayRefusal.spec.ts src/lib/remoteRelay.spec.ts src/gateway/tabRelay.spec.ts`
- [ ] **Step 3: Implement.** Comments say why: these reach `localWsServer.ts:489` and the window's close reason, which
  the Desktop reads by code (#5366).
- [ ] **Step 4: Run, expect PASS.** Run Step 2's command, then
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/remoteRelayRestart.spec.ts src/lib/remoteRelayListed.spec.ts src/gateway/gatewayProcess.spec.ts src/messages/sharedTabs.spec.ts`
- [ ] **Step 5: Commit.**
  - Red: `test(cli): a relay's refusal and close reach the window as known codes alone (#5366)`
  - Code: `relay: select refusals and closes pass only known codes; the tab relay sends its code alone (#5366)`

---

## Verification

A tester runs these on the final head, with `export PATH=$HOME/.local/node22/bin:$PATH`.

1. **The changed specs, at most 4 workers:**
   `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/knownLine.spec.ts src/cable/deviceLine.spec.ts src/cable/cableVoice.spec.ts src/cable/voiceSegments.spec.ts src/cable/cableSession.spec.ts src/gateway/accountRoutes.spec.ts src/sharing/owner.spec.ts src/services/sharedMachines.spec.ts src/messages/sharedTabs.spec.ts src/lib/controlPlane.spec.ts src/lib/loginCallback.spec.ts src/authCommand.spec.ts src/sharing/relay.spec.ts src/gateway/share.spec.ts src/lib/connectors/connectors.spec.ts src/services/connectors.spec.ts src/lib/engineSignIn.spec.ts src/lib/e2ee/deviceLogSyncer.spec.ts src/lib/remoteRelayRefusal.spec.ts src/lib/remoteRelay.spec.ts src/gateway/tabRelay.spec.ts src/architecture.spec.ts src/architecture.failureLogs.spec.ts`
2. **Typecheck:** `cd cli && npm run typecheck`. Never bare `tsc`.
3. **Desktop:**
   `export PATH=$HOME/.local/flutter/bin:$PATH && cd desktop && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/shared_harness_panel_test.dart test/shared_tab_panes_test.dart`
   and `flutter analyze lib/sharing/shared_harness_panel.dart`.
4. **The sweep holds:**
   - This grep finds only the classification sites, each with a comment naming #5366:
     `grep -n "body.error?.message\|envelope?.error?.message\|json.error?.message\|String(error.message)\|f.failed.message\|result.error ?\|reason.toString()\|payload?.reason\|reasonBuf?.toString()" cli/src/sharing/owner.ts cli/src/lib/connectors/gateway.ts cli/src/lib/controlPlane.ts cli/src/messages/sharedTabs.ts cli/src/services/sharedMachines.ts cli/src/sharing/relay.ts cli/src/gateway/tabRelay.ts cli/src/lib/remoteRelay.ts`
   - `grep -n "did not take it: \|SSO login failed: " cli/src/lib/engineSignIn.ts cli/src/lib/loginCallback.ts cli/src/cli.ts`
     finds nothing.
   - `grep -rln "knownLine.js\|backendLine.js\|deviceLine.js" cli/src/core` finds nothing.
   - The core is untouched:
     `git diff --name-only origin/main...HEAD | sed -n 's#^cli/src/##p' | grep -xF -f cli/src/architecture.coreFiles.txt`
     prints nothing.
5. **Local gates: `cli-core` and `cli-sharing`.**
   - Why `cli-core`:
     - `cli/src/services/*` takes `services/sharedMachines.ts` and `services/connectors.ts`.
     - The core lists take the core-listed specs of fact 14.
   - Why `cli-sharing`: `cli/src/sharing/*` takes `owner.ts` and `relay.ts`.
   - No other check applies:
     - `desktop-macos` takes `desktop/macos/*` and the `mac_*`/`macos*` Dart files, which T8 does not touch.
     - `cli-serial` and `cli-shell` take paths none of these touch.
     - No `CLI_SHARED` file changes.
   - To confirm: `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` prints `cli-core`
     and `cli-sharing`.
   - To run:
     - `cd cli && HARNESS_TEST_WORKERS=4 npm run test:core`. `services/*` stays at 100%, and the baseline does not
       grow.
     - `cd cli && HARNESS_TEST_WORKERS=4 npm run test:sharing`. `src/sharing/**` stays at 100%.
   - For the receipt: from a clean tree at the tested head, run
     `HARNESS_TEST_WORKERS=4 python3 scripts/local-checks.py --run` and paste its fence in the PR body. It is a macOS
     receipt.
   - **The Node 24 rule:** if Node 22's coverage line for `engines/kit/storePool.ts` (SQLite) fails `cli-core`, prefix
     both commands with `PATH=$HOME/.harness/runtime/node-v24.22.2-darwin-arm64/bin:$PATH`. That is CI's Node 24,
     inside `cli/package.json`'s `>=22.15.0 <27`.
6. **End to end:** no e2e file changes. `e2e/accountRoutes.e2e.ts` pins only the daemon's own answers, which do not
   change.
7. **PR CI:** whatever `scripts/ci-plan.py` selects for these paths. Start no extra run.
8. **The PR body** names:
   - the platforms: the daemon on macOS, Linux and Windows from shared code, and the Desktop's panel on each desktop
     platform;
   - the red-then-green tests per task;
   - the `cli-core` and `cli-sharing` receipt;
   - the list below.

   The CLI releases after the merge (the PM's call).

## Named, not fixed (for the PR body)

1. **Two core sinks**, for the leader's follow-up. Each passes on what it is given; after this PR, it is given only
   fixed lines and codes.
   - `lib/sharedMachinesPort.ts:97` puts `text(error.message)` into `PortFailure`. `:46-47` puts a thrown error's
     message in the code slot.
   - `localWsServer.ts:403-404` and `:489` send `error.message.slice(0, 120)` as a window's close reason.
2. **Folding `MessageError`, `ConnectorError`/`GatewayError` and `PortFailure` into `KnownLine`:** the leader's own
   item.
3. **An `AuthSessionError`'s message keeps the SSO service's words on purpose:**
   - `lib/authRefresh.ts:83-85`, pinned by `lib/authSession.spec.ts:427`;
   - rebuilt in the core by `lib/authSession.ts:75`.
   - `harness login` never shows it after this PR, but `cli.ts:624` still rethrows one to `onError`.
4. **Experiments** (`core/experiments.ts:134-135`) is its own PR, `fix/5366-experiments-core`.

## The leader's answers on the plan (2026-12-14)

- **A, Claude's sign-in hosts (overrides T10's `claude.com`-only check):** a page passes only when it is `https`, its host
  is exactly one of `claude.com`, `claude.ai`, `platform.claude.com` or `console.anthropic.com` (Anthropic's own sign-in
  hosts; no other subdomains), and its path holds `/oauth/authorize`. Claude Code 2.1.346 prints
  `https://claude.com/cai/oauth/authorize` (a subscription) and `https://platform.claude.com/oauth/authorize` (a Console
  account); older builds used `claude.ai` and `console.anthropic.com`. T10's tests cover each of the four, another host,
  a lookalike host (e.g. `claude.com.evil.example`, `evilclaude.com`) and `http`.
- **B, the copy:** approved as listed, with "Sharing with a public email domain isn't offered." and "That sign-in page
  isn't Claude's. Try again." The new codes are fine.
- **Calls 1–7:** agreed. Call 3: `authRefresh` keeps the SSO service's words only in the person's own terminal; the
  PR names it.
