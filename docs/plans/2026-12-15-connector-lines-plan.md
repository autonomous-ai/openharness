# Connector lines fold into KnownLine (#5378, PR 2 of 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ConnectorError`, `GatewayError` and `SignInError` make their lines only from one table, `CONNECTOR_LINES`, by kind; PR 1's check moves them from its ratchet to `FOLDED`.

**Architecture:** A new `cli/src/lib/connectors/connectorLines.ts` holds `ConnectorLineKind` and `CONNECTOR_LINES` (with `...BACKEND_LINES` spread in). `ConnectorError` (it stays in `store.ts`) becomes a direct `KnownLine` subclass with `constructor(kind, { status?, code? } = {})`. Its two subclasses get no constructor. All 69 constructions change at once because the constructor's signature changes, so the fold is one atomic task.

**Tech Stack:** TypeScript (cli/), vitest 4, `typescript`'s parser for the snapshot script. No new dependency.

**Spec:** `docs/plans/2026-12-15-connector-lines-design.md` (the contract). Read it before you start a task.

## Global Constraints

- Base: main `f1900d8173`, branch `refactor/5378-connector-error`. Line numbers below are the base's.
- Touch no core file (`src/architecture.coreFiles.txt`). `lib/connectors/vaultOps.ts` (core-listed) stays as it is; the PR names it.
- Add no dependency. TypeScript only.
- Keep every line's words except: `rest.ts:128` (decision 5), the engine lines at `elsewhere.ts:146` (decision 6), and the `'invalid_grant'` sentinel at its 3 throw sites (decision 4, see "Where the design does not fit").
- `KnownLine`'s `message` cannot be written. Nothing sets it after construction, and no `Object.assign` is left on these errors.
- The readers stay as they are and keep reading `error.message`: `page.ts`, `command.ts`, `call.ts`, `connect.ts:57`, `rest.ts:204`, `services/connectors.ts`, `bridge.ts`, `renew.ts:56,75`.
- PR 1's check passes on the head with the three classes in `FOLDED`. The ratchet keeps `MessageError` 191, `RefusedError` 2 and `NotSentError` 2.
- Code style: no semicolons, single quotes, 2 spaces. Comments say why and name #5378.
- Verify from `cli/`, first running `export PATH=$HOME/.local/node22/bin:$PATH HARNESS_TEST_WORKERS=4`:
  - `npm run typecheck`
  - `npx vitest run src/lib/connectors src/services/connectors* src/lib/knownLine*`
  - The final gate is `cli-core` on Node 24, which the leader runs. Specs touched here include core-listed specs (`connectors.spec.ts` and `elsewhere.spec.ts` are in `architecture.coreSpecs.txt`), and no import of theirs changes, so `gen-core-specs` does not need to run.
- Platforms: the CLI on macOS, Windows and Linux. There is no platform-specific code.
- Implementers work in their own worktrees, never `rm -rf`, and are landed by cherry-pick.

## Review Focus

1. **The log still names the subclass.** `errorKind` of a `GatewayError` or `SignInError` must still read `GatewayError NOT_CONNECTED` or `SignInError HTTP_400`, not `ConnectorError` and not `KnownLine`. `KnownLine` sets `name = 'KnownLine'` and the subclasses have no constructor, so `ConnectorError` sets `this.name = new.target.name`. Task 2 has a class test, and the existing log pins (`connectors.spec.ts:213,226,238,557,558`, `services/connectors.spec.ts:258`, `elsewhere.spec.ts:482,506,544`) also guard it.
2. **Words never decide Reconnect.** An error whose words happen to be `invalid_grant` must not mark a connection for Reconnect. Only `kind === 'grant_gone'` on a `ConnectorError` does. Task 2 has a test for this.
3. **Outside text never reaches a line.** The encoding name a server sent is not in `rest.ts`'s line. Task 2 pins the exact line.
4. **A `grant_gone` that escapes `renew.ts` reads as a real line.** This can happen through a gateway sign-in, the page or the command. Task 2's `gateway.call` test pins the message.
5. **The engine line must be true when Harness's own command was left running** (`STILL_RUNNING`), not only when another command holds the turn. Task 2 pins `STILL_RUNNING`'s refusal, and the wording says "a command".

---

## The construction sites (69, base `f1900d8173`)

The AST walk and `grep -nE "new (ConnectorError|GatewayError|SignInError)\b"` (outside specs) both count 69. The check's `NOT_FOLDED` records ConnectorError 43, GatewayError 11 and SignInError 15, which also totals 69. By file: store 21, gateway 11, oauth 15, renew 5, connect 8, elsewhere 8, rest 1. Two more constructions are in specs, which the check does not walk: `elsewhere.spec.ts:226` and `:355`. One more is in `connectors.spec.ts:617`. Task 2 changes all three.

In the tables below, "options" is the second argument. A site with no options passes the kind alone.

**`lib/connectors/store.ts`**: all `ConnectorError`

| line | kind | | line | kind |
|---|---|---|---|---|
| 77 | `unknown_connection` | | 157 | `invalid_headers` |
| 85 | `foreign_folder` | | 166 | `not_https` |
| 94 | `unreadable_settings` | | 168 | `not_https` |
| 100 | `open_settings` | | 174 | `invalid_connection` |
| 103 | `unreadable_settings` | | 181 | `unknown_source` |
| 104 | `invalid_settings` | | 184 | `invalid_expiry` |
| 113 | `settings_too_large` | | 191 | `invalid_server` |
| 136 | `invalid_lock` | | 200 | `invalid_server` |
| 139 | `lock_busy` | | 204 | `no_access_token` |
| 148 | `invalid_fields` | | 255 | `storage_symlink` |
| 154 | `invalid_headers` | | | |

**`lib/connectors/gateway.ts`**: all `GatewayError`

| line | kind | options |
|---|---|---|
| 34 | `harness_signed_out` | |
| 43 | `unreachable` (BACKEND_LINES) | |
| 49 | `grant_gone` | `{ code }` (was `Object.assign`) |
| 50 | `harness_sign_in_expired` | |
| 54 | `answered` (BACKEND_LINES) | `{ status: response.status, code: codeOf(code, 'BACKEND_ERROR') }` (was `Object.assign` and `lineOf`) |
| 57 | `harness_unexpected` | |
| 72 | `gateway_no_token` | |
| 105 | `gateway_not_started` | |
| 120 | `sign_in_failed` | |
| 122 | `gateway_unexpected` | |
| 125 | `sign_in_late` | |

**`lib/connectors/oauth.ts`**: all `SignInError`

| line | kind | options |
|---|---|---|
| 28 | `service_unreachable` | |
| 88 | `server_answered` | `{ status: first.status }` |
| 113 | `no_sign_in_metadata` | |
| 139 | `not_redirect` | |
| 140 | `not_redirect` | |
| 157 | `no_local_address` | |
| 169 | `no_registration` | |
| 176 | `registration_refused` | |
| 200 | `data.error === 'invalid_grant' ? refused : 'no_token'`, where `refused` is `tokenRequest`'s third argument: `sign_in_failed` for the code exchange (head `:289`), `grant_gone` for a renewal (head `:301`, `:305`) | `{ code: \`HTTP_${answer.status}\` }` (was `Object.assign`) |
| 240 | `no_pkce` | |
| 260 | `no_redirect_needed` | |
| 272 | `sign_in_late` | |
| 279 | `sign_in_unconfirmed` | |
| 281 | `result.error === 'access_denied' ? 'sign_in_cancelled' : 'sign_in_incomplete'` | |
| 292 | `grant_gone` | `{ code: 'NO_CLIENT_OR_REFRESH_TOKEN' }` (was `Object.assign`) |

**`lib/connectors/renew.ts`**: all `ConnectorError`

| line | kind |
|---|---|
| 25 | `not_connected` |
| 44 | `grant_gone` (same words as today) |
| 83 | `not_connected` |
| 86 | `account_expired` |
| 87 | `no_account_token` |

**`lib/connectors/connect.ts`**: all `ConnectorError`

| line | kind |
|---|---|
| 15 | `service_unavailable` |
| 64 | `sign_in_ended` |
| 71 | `sign_in_ended` |
| 72 | `signs_in_itself` |
| 73 | `wrong_redirect` |
| 105 | `server_name_missing` |
| 124 | `service_name_missing` |
| 125 | `api_key_missing` |

**`lib/connectors/elsewhere.ts`**: all `ConnectorError`

| line | kind | options |
|---|---|---|
| 146 | `answer.unrecorded !== undefined ? \`${engine}_unrecorded\` : long ? \`${engine}_stuck\` : \`${engine}_busy\``, where `long` is `isLong(answer.running.began)` (`engineLines.ts`) | `{ code: held.reason.toUpperCase().replaceAll(' ', '_') }` (was `Object.assign`) |
| 297 | `elsewhere_unsupported` | |
| 298 | `engine_unknown` | |
| 310 | `codex_missing` | |
| 314 | `codex_install_failed` | |
| 319 | `claude_missing` | |
| 333 | `codex_remove_failed` | |
| 342 | `plugin_unknown` | |

**`lib/connectors/rest.ts`**: `ConnectorError`

| line | kind |
|---|---|
| 128 | `unknown_encoding` |

That gives 63 own kinds plus the 2 spread from `BACKEND_LINES`, 65 kinds in all.

## The table: full text of `cli/src/lib/connectors/connectorLines.ts`

```ts
import { BACKEND_LINES, type BackendLineKind } from '../backendLine.js'
import type { KnownLines } from '../knownLine.js'

/** The fixed token a connections line is logged and matched by (#5378). */
export type ConnectorLineKind = BackendLineKind
  // store.ts
  | 'unknown_connection' | 'foreign_folder' | 'unreadable_settings' | 'open_settings' | 'invalid_settings'
  | 'settings_too_large' | 'invalid_lock' | 'lock_busy' | 'invalid_fields' | 'invalid_headers' | 'not_https'
  | 'invalid_connection' | 'unknown_source' | 'invalid_expiry' | 'invalid_server' | 'no_access_token' | 'storage_symlink'
  // gateway.ts
  | 'harness_signed_out' | 'grant_gone' | 'harness_sign_in_expired' | 'harness_unexpected' | 'gateway_no_token'
  | 'gateway_not_started' | 'sign_in_failed' | 'gateway_unexpected' | 'sign_in_late'
  // oauth.ts
  | 'service_unreachable' | 'server_answered' | 'no_sign_in_metadata' | 'not_redirect' | 'no_local_address'
  | 'no_registration' | 'registration_refused' | 'no_token' | 'no_pkce' | 'no_redirect_needed' | 'sign_in_unconfirmed'
  | 'sign_in_cancelled' | 'sign_in_incomplete'
  // renew.ts
  | 'not_connected' | 'account_expired' | 'no_account_token'
  // connect.ts
  | 'service_unavailable' | 'sign_in_ended' | 'signs_in_itself' | 'wrong_redirect' | 'server_name_missing'
  | 'service_name_missing' | 'api_key_missing'
  // elsewhere.ts
  | 'claude_busy' | 'codex_busy' | 'claude_stuck' | 'codex_stuck' | 'claude_unrecorded' | 'codex_unrecorded' | 'elsewhere_unsupported' | 'engine_unknown'
  | 'codex_missing' | 'codex_install_failed' | 'claude_missing' | 'codex_remove_failed' | 'plugin_unknown'
  // rest.ts
  | 'unknown_encoding'

/**
 * The connections area's one place for its words (#5378). One table for the three classes, as oauth and the gateway
 * say some lines alike and `instanceof ConnectorError` holds for all. The backend's lines come in by a spread, not a
 * copy, so they stay the backend's.
 */
export const CONNECTOR_LINES: KnownLines<ConnectorLineKind> = {
  ...BACKEND_LINES,
  // store.ts
  unknown_connection: 'Unknown connection.',
  foreign_folder: 'Connections must be stored in your own directory, without a symlink.',
  unreadable_settings: 'Cannot read connection settings.',
  open_settings: 'Connection settings must be private, regular files owned by you.',
  invalid_settings: 'Invalid connection settings.',
  settings_too_large: 'Connection settings are too large.',
  invalid_lock: 'Invalid connection lock.',
  lock_busy: 'Another connection operation is still running. Try again.',
  invalid_fields: 'Invalid connection fields.',
  invalid_headers: 'Invalid connection headers.',
  not_https: 'Use an https:// address for the server.',
  invalid_connection: 'Invalid connection.',
  unknown_source: 'Unsupported connection source.',
  invalid_expiry: 'Invalid connection expiry.',
  invalid_server: 'Invalid connection server.',
  no_access_token: 'No access token was supplied.',
  storage_symlink: 'Connection storage must not be a symlink.',
  // gateway.ts
  harness_signed_out: 'Sign in to Harness first (harness login) to connect this service.',
  grant_gone: 'This account needs to be connected again in Connections.',
  harness_sign_in_expired: 'Your Harness sign-in has expired. Run harness login, then try again.',
  harness_unexpected: 'Harness sent an unexpected answer.',
  gateway_no_token: 'The connector service did not return a token.',
  gateway_not_started: 'The connector service could not start this sign-in.',
  sign_in_failed: 'The sign-in did not finish. Try again.',
  gateway_unexpected: 'The connector service sent an unexpected answer.',
  sign_in_late: 'The sign-in was not finished in time.',
  // oauth.ts
  service_unreachable: 'Could not reach the service. Check the connection and try again.',
  server_answered: 'The server answered {status}. Check the address.',
  no_sign_in_metadata: 'This server does not say how to sign in.',
  not_redirect: 'This is not the sign-in address.',
  no_local_address: 'Could not open a local sign-in address.',
  no_registration: 'This service does not let a computer register itself.',
  registration_refused: 'The service refused to register Harness on this computer.',
  no_token: 'The service did not issue a token.',
  no_pkce: 'This service does not support a secure sign-in from a computer.',
  no_redirect_needed: 'This sign-in needs no address.',
  sign_in_unconfirmed: 'The sign-in could not be confirmed. Try again.',
  sign_in_cancelled: 'The sign-in was cancelled.',
  sign_in_incomplete: 'The service did not complete the sign-in.',
  // renew.ts
  not_connected: 'Not connected. Open harness connections to connect an account.',
  account_expired: 'This account has expired. Reconnect it in Connections.',
  no_account_token: 'This connection has no account token.',
  // connect.ts
  service_unavailable: 'This service is not available. Run harness login to see every service.',
  sign_in_ended: 'This sign-in has ended. Try again.',
  signs_in_itself: 'This service finishes its sign-in on its own.',
  wrong_redirect: 'This is not the sign-in address. Try again.',
  server_name_missing: 'Give the server a name.',
  service_name_missing: 'Give the service a name.',
  api_key_missing: 'Paste the API key.',
  // elsewhere.ts: fixed per engine and case; the command's words and minutes are the status pages' (#5378)
  claude_busy: 'Claude Code is busy with a command. Try again in a minute.',
  codex_busy: 'Codex is busy with a command. Try again in a minute.',
  claude_stuck: 'Claude Code is busy with a command. If it does not end, restart this computer.',
  codex_stuck: 'Codex is busy with a command. If it does not end, restart this computer.',
  claude_unrecorded: 'Harness could not write its data folder, so it did not run Claude Code.',
  codex_unrecorded: 'Harness could not write its data folder, so it did not run Codex.',
  elsewhere_unsupported: 'Only Gmail, Google Calendar, Google Drive and Microsoft 365 connect through Claude or Codex.',
  engine_unknown: 'Choose Claude or Codex.',
  codex_missing: 'Codex is not installed on this computer.',
  codex_install_failed: 'Codex could not install its plugin. Sign in to Codex with ChatGPT, then try again.',
  claude_missing: 'Claude Code is not installed on this computer.',
  codex_remove_failed: 'Codex could not remove its plugin. Try again.',
  plugin_unknown: 'Choose one of this service\'s plugins.',
  // rest.ts: the encoding a server named is outside text, never said (#5378)
  unknown_encoding: 'This connection asked for an encoding this version of Harness does not know. Update Harness.',
}
```

The spread brings in `answered: 'Harness answered {status}. Try again shortly.'` and `unreachable: 'Could not reach Harness. Check the connection and try again.'` from `lib/backendLine.ts`.

These are the engine lines. The design's "busy with another command" became "busy with a command", for the reason given under "Where the design does not fit":
- `claude_busy`: "Claude Code is busy with a command. Try again in a minute."
- `codex_busy`: "Codex is busy with a command. Try again in a minute."
- `claude_stuck`: "Claude Code is busy with a command. If it does not end, restart this computer." (past `LONG_MS`)
- `codex_stuck`: "Codex is busy with a command. If it does not end, restart this computer." (past `LONG_MS`)
- `claude_unrecorded`: "Harness could not write its data folder, so it did not run Claude Code."
- `codex_unrecorded`: "Harness could not write its data folder, so it did not run Codex."

## Where the design does not fit (decided here, for the leader)

1. **The sentinel is a words change too.** `gateway.ts:49`, `oauth.ts:200` (its first branch) and `oauth.ts:292` today throw the words `invalid_grant`. With `grant_gone` they throw "This account needs to be connected again in Connections." Decision 4 means this, but the snapshot names these 3 sites as changed, beside `rest.ts:128` and `elsewhere.ts:146`. At `oauth.ts:200` only a renewal's `invalid_grant` is `grant_gone`: the first sign-in's code exchange says `sign_in_failed`, "The sign-in did not finish. Try again." (see "Review round").
2. **The engine line's "another".** `notOver` returns a line for `busy` (another command holds the turn) and for `still running` (Harness's own command passed its time and was left running, as in `connectVia`'s `plugin add` after 120 s or a read after 5 min). "Busy with another command" is false in the second case. "Busy with a command" is true in both. The design lets the builder tune this wording.
3. **The minutes go from this path; the restart advice stays.** "If it does not end, restart this computer." came only after 10 minutes (`LONG_MS`), and it still does: past `LONG_MS` the held line is `claude_stuck` or `codex_stuck`, which keeps that advice in place of "Try again in a minute." Decision 6(A) drops the command's words and the minutes, which the status pages keep. `elsewhere.spec.ts`'s 3-minute case expects `codex_busy` and its 12-minute case `codex_stuck`.
4. **The subclass's log name.** `KnownLine` sets `name = 'KnownLine'` and the subclasses may have no constructor, so `ConnectorError` sets `this.name = new.target.name`. Without it, every connections log line would change from `GatewayError …` and `SignInError …` to `ConnectorError …`.
5. **`renew.ts:44` uses `grant_gone` too.** It has the same words, so one kind serves both. The kind it throws only ever leaves `renew.ts`, and it is never caught again by `renew.ts:31` or `oauth.ts:297`.
6. **`connect.ts:57` keeps a literal copy of `sign_in_failed`'s words** as the fallback for a non-`ConnectorError`. It is a reader, so per the non-goals it is left as is. It could become `lineOf(CONNECTOR_LINES, 'sign_in_failed')` in a later change.

---

## Tasks and their order

| task | what | depends on | runs beside |
|---|---|---|---|
| 1 | The table: `connectorLines.ts` + its spec | nothing | none (first) |
| 2 | The fold: class, 69 sites, `grant_gone`, engine lines, encoding line, check spec | Task 1 | Task 3's writing |
| 3 | The snapshot script (not committed) | Task 1 to write it, Task 2 to run it | Task 2 |

The fold cannot be split. Changing the constructor's signature breaks all 69 sites at once. The three sites whose words change (sentinel, engine, encoding) have to choose a kind in the same change. The check spec turns red whichever of "fold" and "move to FOLDED" lands first. So Task 2 begins by moving the classes to `FOLDED` as its own first red test. Tasks 1 and 2 edit disjoint files. Task 3 writes only to the scratchpad.

---

### Task 1: The connections table

**Files:**
- Create: `cli/src/lib/connectors/connectorLines.ts`, with exactly the text above.
- Create (test): `cli/src/lib/connectors/connectorLines.spec.ts`

**Interfaces:**
- Produces: `export type ConnectorLineKind`; `export const CONNECTOR_LINES: KnownLines<ConnectorLineKind>`.

- [ ] **Step 1: Write the failing test** `connectorLines.spec.ts`, `describe('the connections lines (#5378)')`:
  - `it("keeps the backend's lines as the backend says them, by a spread (#5378)")`: for each `[kind, line]` of `Object.entries(BACKEND_LINES)`, `expect(CONNECTOR_LINES[kind]).toBe(line)`.
  - `it('names {status} only where a status is given: the backend\'s answer and a server\'s (#5378)')`: `expect(Object.keys(CONNECTOR_LINES).filter((kind) => CONNECTOR_LINES[kind].includes('{status}')).sort()).toEqual(['answered', 'server_answered'])`. Then `expect(lineOf(CONNECTOR_LINES, 'server_answered', 418)).toBe('The server answered 418. Check the address.')`.
  - `it('says a grant that is gone, an unknown encoding and a held engine in fixed words (#5378)')`: use `toEqual` on a pick of `CONNECTOR_LINES` with the exact strings of `grant_gone`, `unknown_encoding`, `claude_busy`, `codex_busy`, `claude_stuck`, `codex_stuck`, `claude_unrecorded` and `codex_unrecorded` from the table above.
- [ ] **Step 2: Run it and see it fail.** Command: `npx vitest run src/lib/connectors/connectorLines.spec.ts`. It should FAIL because `./connectorLines.js` cannot be resolved.
- [ ] **Step 3: Create `connectorLines.ts`** with the full text above.
- [ ] **Step 4: Verify.** Run `npm run typecheck` and `npx vitest run src/lib/connectors src/services/connectors* src/lib/knownLine*`. Everything should PASS. The check's real tree now finds one more table, and its `tables >= 11` still holds.
- [ ] **Step 5: Commit** `connectorLines.ts` and `connectorLines.spec.ts` with the message "connectors: one table for the connections' lines (#5378)".

---

### Task 2: The fold

**Files:**
- Modify: `cli/src/lib/connectors/store.ts:25` (the class), plus the store sites listed above.
- Modify: `cli/src/lib/connectors/gateway.ts:9-11,20,34-125`; `oauth.ts:15,28-292,297`; `renew.ts:25-44,31,83-87`; `connect.ts`; `elsewhere.ts:146`; `rest.ts:128`.
- Modify (test): `cli/src/lib/knownLine.check.spec.ts:13-19,47,54-61`, `cli/src/lib/connectors/connectorLines.spec.ts` (an appended describe), `connectors.spec.ts`, `elsewhere.spec.ts`, `rest.spec.ts`.

**Interfaces:**
- Consumes: Task 1's `ConnectorLineKind`, `CONNECTOR_LINES`.
- Produces:
  ```ts
  export class ConnectorError extends KnownLine<ConnectorLineKind> {
    /** For errorKind's log line only, never shown: code-shaped (HTTP_400, NOT_CONNECTED, BUSY). */
    readonly code?: string
    constructor(kind: ConnectorLineKind, { status, code }: { status?: number; code?: string } = {})
  }
  export class GatewayError extends ConnectorError {}   // gateway.ts, unchanged
  export class SignInError extends ConnectorError {}    // oauth.ts, unchanged
  ```
  The constructor body is `super(CONNECTOR_LINES, kind, status)`, then `this.code = code`, then `this.name = new.target.name`. Add a why-comment: each subclass keeps its own name as `errorKind` logs it.

- [ ] **Step 1: The check, red.** In `knownLine.check.spec.ts`:
  - Import `ConnectorError` from `./connectors/store.js`, `GatewayError` from `./connectors/gateway.js` and `SignInError` from `./connectors/oauth.js`.
  - Change `FOLDED` to `{ KnownLine, DeviceLine, BackendLine, AccountLine, LoginLine, ConnectorError, GatewayError, SignInError }`.
  - Delete the three entries from `NOT_FOLDED`, which keeps `MessageError` 191, `RefusedError` 2 and `NotSentError` 2.
- [ ] **Step 2: The class, red.** Append `describe('ConnectorError (#5378)')` to `connectorLines.spec.ts`:
  - `it('is a known line: its kind\'s words, a status number at most, a code for the log alone (#5378)')`:
    - `new ConnectorError('unknown_connection')` has `message` `'Unknown connection.'`, `kind` `'unknown_connection'`, `code` undefined, and is `toBeInstanceOf(KnownLine)`.
    - `new SignInError('server_answered', { status: 418 }).message` is `'The server answered 418. Check the address.'`.
    - `new GatewayError('answered', { status: 503, code: 'BACKEND_ERROR' })` `toMatchObject({ message: 'Harness answered 503. Try again shortly.', code: 'BACKEND_ERROR' })`, and is `toBeInstanceOf(ConnectorError)`.
    - `shownLine(new SignInError('grant_gone'), 'x')` `toEqual({ line: 'This account needs to be connected again in Connections.', kind: 'grant_gone' })`.
  - `it('keeps each subclass\'s own name, as the log names it (#5378)')`:
    - The `.name` values are `'ConnectorError'`, `'GatewayError'` and `'SignInError'`.
    - `errorKind(new GatewayError('grant_gone', { code: 'NOT_CONNECTED' }))` is `'GatewayError NOT_CONNECTED'`.
    - `errorKind(new SignInError('no_token', { code: 'HTTP_400' }))` is `'SignInError HTTP_400'`.
- [ ] **Step 3: `grant_gone`, red.** In `connectors.spec.ts`, add `refresh as oauthRefresh, SignInError` to the `./oauth.js` import, and add `const GRANT_GONE = 'This account needs to be connected again in Connections.'`.
  - In `describe('the bridge')`, `it('a revoked grant is grant_gone through oauth\'s refresh: asked once, not again without the resource (#5378)')`:
    - Set `fake.revoked = true` and `const fetched = vi.spyOn(globalThis, 'fetch')`.
    - `oauthRefresh(vault, vault.token('linear')!)` rejects with a `SignInError` that `toMatchObject({ kind: 'grant_gone', code: 'HTTP_400', message: GRANT_GONE })`.
    - `fetched.mock.calls.filter(([url]) => String(url).endsWith('/token'))` has length 1.
    - Then `refresh(vault, 'linear')` (renew) rejects `toMatchObject({ kind: 'grant_gone', message: GRANT_GONE })`, and `vault.status('linear', 'Linear', vault.token('linear')).state` is `'reconnect'`.
    - Restore the spy in `finally`.
  - In the same describe, `it('a refresh this computer cannot ask for is grant_gone, by its own code (#5378)')`: `oauthRefresh(vault, { ...vault.token('linear')!, issuer: 'https://unregistered.example' })` rejects `toMatchObject({ kind: 'grant_gone', code: 'NO_CLIENT_OR_REFRESH_TOKEN' })`.
  - In `describe('the connector gateway')`, `it('a grant the gateway no longer holds is grant_gone, its code kept for the log (#5378)')`:
    - With `const fake = await signedIn()` and `fake.fail = { status: 404, code: 'NOT_CONNECTED', message: OUTSIDE }`, `gateway.call('connectors/refresh', {})` rejects with a `gateway.GatewayError` that `toMatchObject({ kind: 'grant_gone', code: 'NOT_CONNECTED', message: GRANT_GONE })`.
  - In the same describe, `it('only a grant_gone line marks a connection for Reconnect: an error that says invalid_grant does not (#5378)')`:
    - `await signedIn()`, then `vault.save('github', due)` (as at :572).
    - Make `gateway.backend.signedIn` throw `new Error('invalid_grant')`. It is read outside `call`'s try, so it reaches renew as it is.
    - `refresh(vault, 'github')` rejects `toThrow(/^invalid_grant$/)`, and `vault.token('github')!.needs_reconnect` is undefined.
  - Change `:617` to `rejects.toThrow(new gateway.GatewayError('sign_in_failed'))`.
- [ ] **Step 4: The engine lines, red.** In `elsewhere.spec.ts`, import `type ConnectorLineKind` from `./connectorLines.js`, then:
  - `:226`: `Promise.reject(new ConnectorError('claude_busy', { code: 'BUSY' }))`.
  - `:355`: `const refusal = (kind: ConnectorLineKind, code: string) => new ConnectorError(kind, { code })`. Change its doc comment to "A refusal by its kind, with the code the log says of it."
  - `:420-424`: keep both the 3- and 12-minute runs. The 3-minute run expects `refusal('codex_busy', 'BUSY')` and the 12-minute run `refusal('codex_stuck', 'BUSY')`. Add a comment that the line names no minutes, which the status pages show, and that past ten its advice is a restart (#5378).
  - `:435`: `refusal('codex_busy', 'BUSY')`.
  - `:447-448`: `refusal('codex_busy', 'STILL_RUNNING')`.
  - `:456`: `refusal('codex_unrecorded', 'RECORD_EISDIR')`.
  - `:490`: `toThrow('Codex is busy with a command.')`.
- [ ] **Step 5: The encoding line, red.** In `rest.spec.ts`:
  - `:105`: `toThrow('This connection asked for an encoding this version of Harness does not know. Update Harness.')`.
  - `:181`: `.text` `toBe` that same line, which leaves the server's `rot13` out.
- [ ] **Step 6: Run the specs and see them fail.** Command: `npx vitest run src/lib/connectors src/lib/knownLine*`. These should FAIL:
  - the check's "every known-line class reaches KnownLine" (the three are outside KnownLine);
  - both `ConnectorError (#5378)` cases;
  - the four new `grant_gone` cases;
  - `elsewhere.spec.ts`'s held-engine cases (by message);
  - `rest.spec.ts:105,181`.

  Do not run typecheck yet. The specs call the new constructor.
- [ ] **Step 7: The class.** In `store.ts`, replace `:25` with the class from Interfaces. Import `KnownLine` from `../knownLine.js`, and `CONNECTOR_LINES` and `type ConnectorLineKind` from `./connectorLines.js`.
- [ ] **Step 8: The sites, by file, as the site tables say.** Every `Object.assign(new XError(…), { code })` becomes `new XError(kind, { code })`.
  - `gateway.ts`: drop the `BACKEND_LINES` import and `lineOf`, and keep `codeOf`. Line 49 becomes `new GatewayError('grant_gone', { code })`. Update its comment: renew.ts tells it by its kind and logs the code.
  - `oauth.ts:297`: `if (error instanceof ConnectorError && error.kind === 'grant_gone') throw error`.
  - `renew.ts:31`: `if (!(error instanceof ConnectorError && error.kind === 'grant_gone')) throw error`.
  - `elsewhere.ts:146`: use the kind expression and options from its table. Comment: a fixed line per engine and case, as the command's words and minutes are the status pages' (#5378). If `tsc` does not give the template literals their literal types, add `as const` to each.
  - `rest.ts:128`: `throw new ConnectorError('unknown_encoding')`. Comment: the name is the server's (#5378).
- [ ] **Step 9: Verify.** Run `npm run typecheck`, which should PASS. Then run `npx vitest run src/lib/connectors src/services/connectors* src/lib/knownLine*`, which should PASS in full. That includes the check's "the real tree passes the walk" and "the recorded counts are the real tree's".
- [ ] **Step 10: Check that nothing is left behind.**
  - `grep -rnE "invalid_grant|Object\.assign\(new (Connector|Gateway|SignIn)Error" src/lib/connectors --include='*.ts'` should match only the specs, `testing/connectorServers.ts` and `oauth.ts:200`'s `data.error === 'invalid_grant'` (the service's field, read, never said).
  - `grep -rnE "new (ConnectorError|GatewayError|SignInError)\('[A-Z]" src` should find nothing.
- [ ] **Step 11: Commit** the 6 connectors sources, `knownLine.check.spec.ts`, `connectorLines.spec.ts`, `connectors.spec.ts`, `elsewhere.spec.ts` and `rest.spec.ts`, with the message "One way for error lines: ConnectorError, GatewayError and SignInError fold into KnownLine (#5378, 2 of 3)".

---

### Task 3: The snapshot (PR evidence, not committed)

**Files (scratchpad only, never in the repo):**
- Base tree: `/private/tmp/claude-501/s/594372233346/scratchpad/5378-base/`
- Script: `/private/tmp/claude-501/s/594372233346/scratchpad/5378-snapshot/snapshot.mjs`
- Output: `/private/tmp/claude-501/s/594372233346/scratchpad/5378-snapshot/snapshot.md`

**Interfaces:**
- Consumes: the base at `f1900d8173`. The head is the worktree after Task 2, whose `connectorLines.ts` has the shape Task 1 fixes.
- Run as: `node snapshot.mjs <baseRoot> <headRoot>`. It writes the table to stdout and exits 1 if any check below fails.

- [ ] **Step 1: Get the base, read-only and prompt-free.** Use new folders only, and no `rm`:
  ```bash
  S=/private/tmp/claude-501/s/594372233346/scratchpad
  mkdir -p $S/5378-base $S/5378-snapshot
  git -C /Users/macstudio5/harnesses/openharness-wt/5378-connector-error archive f1900d8173 cli/src/lib/connectors cli/src/lib/backendLine.ts | tar -x -C $S/5378-base
  ```
- [ ] **Step 2: Write `snapshot.mjs`.** Load `typescript` from the head with `createRequire(join(head, 'cli/package.json'))('typescript')`. Do syntax only, with no type checker.
  - **Both trees:** walk `cli/src/lib/connectors/{store,gateway,oauth,renew,connect,elsewhere,rest}.ts`. Collect each `new ConnectorError|GatewayError|SignInError(…)` with its 1-based line and its first argument.
  - **Before (base):** read the first argument's words. A string literal is itself. A template keeps its `${…}` as `{status}`. A conditional gives both branches, joined by ` | `. `BACKEND_LINES.x` and `lineOf(BACKEND_LINES, 'x', …)` resolve from the base's `backendLine.ts` object literal. `held.line` is written as `engineLines.ts: '<Engine> has been working (<words>) for <time>. <advice>' | 'Harness could not write its data folder (<code>), so it did not run <Engine>.'`.
  - **After (head):** read the first argument as a kind. A string literal is itself. A conditional gives both branches. A template `` `${engine}_x` `` expands over `claude` and `codex`. Any other shape stops the script.
  - **Words:** take each kind's words from the head's `CONNECTOR_LINES` object literal, parsed, with `...BACKEND_LINES` resolved from the head's `backendLine.ts`.
  - **Pairing:** pair the sites by file and their order in it. Each file must have the same count in both trees, and the total must be 69.
  - **Output:** a markdown table `| base file:line | head line | before | kind | after | words |`. `words` is `same` or `CHANGED`. Compare with `${…}` taken as `{status}`, branch by branch.
- [ ] **Step 3: Run it against the base as both trees.** Command: `node $S/5378-snapshot/snapshot.mjs $S/5378-base $S/5378-base`. It should exit 1 and say that the head's `store.ts:77` has no kind (its argument is words). This proves the head read refuses words.
- [ ] **Step 4: Run it on the head after Task 2.** Command: `node $S/5378-snapshot/snapshot.mjs $S/5378-base /Users/macstudio5/harnesses/openharness-wt/5378-connector-error > $S/5378-snapshot/snapshot.md`. Expected: exit 0, 69 rows. `CHANGED` appears exactly on `gateway.ts:49`, `oauth.ts:200` (the `invalid_grant` branch only), `oauth.ts:292`, `elsewhere.ts:146` and `rest.ts:128`. The script asserts this set and exits 1 on any other.
- [ ] **Step 5: Hand `snapshot.md` to the PR body.** Below it, name the changed rows and say why: the sentinel (decision 4), the engine lines (decision 6), and the encoding (decision 5). Name `vaultOps.ts` as unchanged.

## Leader's go (2026-12-14): additions

The leader approved calls 1–3 and asked for two more things.

### A. The Connections card still offers Reconnect after a `grant_gone`, proved with tests

The Desktop never reads the error's words. Its card shows **Reconnect** and "Needs sign-in again" when the listing gives
`state: 'reconnect'` (`desktop/lib/settings/sections/connectors_section.dart:420-756`). The listing sets that state
from the token's `needs_reconnect` (`cli/src/lib/connectors/store.ts:342`, `bridge.ts:139`). `renew.ts` sets
`needs_reconnect` when it catches a `grant_gone` by its kind. Two tests pin the chain:

- **CLI (in Task 2's `grant_gone` step):** a refresh that throws `grant_gone`, matched by kind, marks the token
  `needs_reconnect`, and the connections listing then gives that service `state: 'reconnect'`. It must fail before the
  fold, against a test-first stub that matches by kind.
- **Task 4, Desktop (independent of Tasks 1–3):** `desktop/test/connectors_section_test.dart` gains a widget test.
  - The setup: a controller listing one service with `state: 'reconnect'`, not custom.
  - The assertions: the card shows "Needs sign-in again" and a **Reconnect** button, and tapping it starts the connect
    flow, as a person would.
  - No such test exists today, so it pins the current behavior. Run it with
    `cd desktop && $HOME/.local/flutter/bin/flutter test --concurrency=4 test/connectors_section_test.dart`.
  - The card's Reconnect badge sits in a `Flexible` in the name's row, ellipsized, so the badge gives way and the card
    fits a 1200-pixel window; the test runs at that width, with no wider window of its own.
  - The leader's option A: only a custom server, which has no Reconnect button, shows the Reconnect badge; any other
    card in the reconnect state shows the button alone. "a card that offers Reconnect shows no Reconnect badge" pins
    the button and no badge. "at larger text, a custom server that needs Reconnect shows its badge and still fits"
    runs at 1.3x text: no Reconnect button, no overflow, and the badge (a Reconnect with no `TextButton` above it)
    cut short with an ellipsis beside a long name.
  - The design doc's "Connections card" entry and the gallery's `connections-card` section draw the three states:
    signed in, Reconnect, and a custom server's badge.
  - Format only this file.

### B. The snapshot of the 5 changed lines goes in the PR

Task 3's table covers every site. The PR body also shows the five changed lines on their own, before and after:
`rest.ts:128`, `gateway.ts:49`, `oauth.ts:200` (its `invalid_grant` branch), `oauth.ts:292`, and the engine lines
at `elsewhere.ts:146`.

## Review round (2026-12-15)

The fix review changed four things. The lines above now say them in place.

1. **The restart advice stays past `LONG_MS`.** A held engine whose command began more than ten minutes ago says
   `claude_stuck` or `codex_stuck`: "… is busy with a command. If it does not end, restart this computer." Before ten
   minutes it says `claude_busy` or `codex_busy`. `engineLines.ts` exports `isLong(began, now)`, the one test both
   its composed line and `elsewhere.ts` use. `engineLines.ts` is not on the core list.
2. **`tokenRequest` takes the kind an `invalid_grant` is told as.** The first sign-in's code exchange passes
   `sign_in_failed`: an expired or used code means the sign-in did not finish, never Reconnect. A renewal passes
   `grant_gone`, which marks the connection for Reconnect. Any other refusal is `no_token`, asked once more without
   the resource. Tests: the exchange's `invalid_grant` (`sign_in_failed`, one token request), a renewal's
   `invalid_grant` through `renew.ts` (`grant_gone`, marked), and two `invalid_target` refusals through `oauth.ts` and
   through `renew.ts` (`no_token`, asked with the resource and then without, never marked). The fake service's
   `refusals` and `tokenForms` drive them.
3. **The Reconnect badge gives way in its row** (`Flexible`, ellipsized), so the card fits a 1200-pixel window and 1.3x
   text, with the 1.3x test in Task 4. Then the leader chose option A: the badge shows only on a custom server, which
   has no Reconnect button, so a card says Reconnect once.
4. **The kinds now number 63 own plus the 2 spread**, 65 in all.
