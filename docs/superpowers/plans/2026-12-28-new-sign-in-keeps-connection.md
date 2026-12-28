# A new sign-in keeps the connection (#6396) Implementation Plan

> **For agentic workers:** execute this plan as [docs/joining/phases.md](../../joining/phases.md) phase 3 says, task by
> task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A registration is saved only with the sign-in it belongs to, so a sign-in that is left costs nothing.

**Architecture:** The sign-in holds its registration; `finish` hands it with the token to `Store.put`, which prepares both files
and then renames them in one synchronous stretch, under the vault's lock. Whoever uses a token with its registration reads both
under that lock.

**Tech Stack:** TypeScript, Vitest 4. No new dependency.

**Spec:** [the approved design](../specs/2026-12-28-new-sign-in-keeps-connection-design.md); it decides, this plan only places.

## Global constraints

- Files are in `cli/src/lib/connectors/` unless said. `cli/src/lib/secureState.ts` is not changed: the core loads it.
- `locked` is not re-entrant: nothing inside it calls `save`, `disconnect`, `refresh` or `apply`. No `await` inside it.
- No fixed sleep and no real wait in a test. No name, address or token in a log line: `errorKind(error)` alone.
- Each red test is committed alone, then its fix. Every commit has the `Harness-Agent` trailer of the brief.

## Task 1: the sign-in's red tests (done)

Commit `38c2e747596`: `connectors.spec.ts`, `vaultSync.spec.ts`, `cli/src/testing/connectorServers.ts`. Six tests stay red until
Task 3.

## Task 2: a token and its registration are saved as one

**Files:** `store.ts`, `store.spec.ts`. **Depends on:** nothing. **Effort:** high.

**Produces:** `put(code: string, entry: Token, client?: Client): void` (inside `locked`) and
`save(code: string, entry: Token, client?: Client): void`. `putClient` and `saveClient` stay until Task 3 has moved their callers.

- [ ] **Step 1: red tests in `store.spec.ts`**, a `describe('a token saved with its registration (#6396)')` on a `Store` with a
  root of its own. An old pair is saved first; each test then saves a new one with `save(code, token, client)`.
  - Renames fail through the file's `node:fs` copy: `vi.spyOn(fs, 'renameSync')`, throwing by target name, else the real one.
  - Windows: `Object.defineProperty(process, 'platform', { value: 'win32' })`, put back in `afterEach`. The wait is made short by
    `vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')`, which `pauseSync` calls. Do not import or mock
    `../secureState.js` here: the spec would become one of the core's, and `architecture.coreSpecs.txt` would have to change.
    So the numbers are written out: 10 tries, 100 ms.

  | Test | Asserts |
  | --- | --- |
  | saves both, the registration first | rename targets are `clients.json`, `tokens.json`; both read back; mode 0600 (not on Windows) |
  | an unchanged registration writes one file | one rename, to `tokens.json` |
  | the second rename fails | that error is thrown; both files hold the old pair; no `.incoming-` left; then `refresh(store, code, true)` with a stubbed `fetch` sends the old `client_id` and `refresh_token` |
  | the same, with no `clients.json` before | `store.client(issuer)` is undefined |
  | a preparation fails, `it.each([1, 2, 3])` | the nth `fsyncSync` throws ENOSPC: no rename at all, the old pair whole, no `.incoming-` left |
  | Windows, `it.each(['EPERM', 'EACCES', 'EBUSY'])`, refused twice | the new pair is saved; two waits of 100 |
  | Windows, `clients.json` refused for good | 10 tries, 9 waits, the old pair whole |
  | Windows, `tokens.json` refused for good, the put back refused once | the first error is thrown; the old pair whole |
  | not Windows, or another code on Windows | one try, no wait |
  | left files | a `.incoming-<uuid>` 61 s old (`utimesSync`) goes with the next `writePrivate`; one of now, a folder of that name and `.incoming-notes` stay |

- [ ] **Step 2:** `cd cli && npx vitest run src/lib/connectors/store.spec.ts`: red, but for "not Windows" (a guard). Commit.
- [ ] **Step 3: `store.ts`.** One way to write a file, `writePrivate`'s body taken apart:
  - `readyFolder(dir: string): void`: `privateDirectory(dir)`, then removes, with `removeQuietly`, each plain file (`lstatSync`) named
    `.incoming-` and a UUID, and last changed over 60 s ago. Failing to list or look never fails the save. The age alone protects
    another program's file, since `writePrivate` also runs outside the lock. The 60 s is one constant, used by `locked` too.
  - `prepare(path: string, data: unknown): string`: size check, `.incoming-<uuid>` made `wx` 0600, written, flushed, closed; returns
    its path. When it fails it removes its own file.
  - `rename(temporary: string, path: string): void`: `renameSync`, tried again on `win32` only for the three codes, up to
    `RENAME_TRIES`, `pauseSync(RENAME_WAIT_MS)` between; all three imported from `../secureState.js`.
  - `writePrivate` = `readyFolder`, `prepare`, `rename`, and `removeQuietly` of the temporary in `finally`.
  - `put` computes the tokens as today and takes the issuer from the cleaned token. No `client`, no issuer, or
    `isDeepStrictEqual(saved, client)` (`node:util`): `writePrivate` of `tokens.json` alone. Else:

```ts
readyFolder(this.root)
const prepared: string[] = []
const ready = (path: string, data: unknown) => { const file = prepare(path, data); prepared.push(file); return file }
try {
  const registration = ready(clientsPath, { ...clients, [issuer]: client })
  // Prepared before anything moves, so a full disk cannot keep it from being put back.
  const before = ready(clientsPath, clients)
  const tokens = ready(tokensPath, data)
  rename(registration, clientsPath)
  try { rename(tokens, tokensPath) } catch (error) {
    try { rename(before, clientsPath) } catch (left) {
      console.warn(`[connections] a registration could not be put back: ${errorKind(left)}`)
    }
    throw error
  }
} finally { for (const file of prepared) removeQuietly(file) }
```

  No `clients.json` before puts back `{}`, which reads the same. Comments: `put` says why the registration goes first; `locked` says it
  is also for reading a pair, and is not re-entrant; `store.spec.ts`'s note on its `node:fs` copy names renames too.
- [ ] **Step 4:** the same command is green, and `npx vitest run src/lib/connectors/connectors.spec.ts` has only Task 1's reds. Commit.

## Task 3: the sign-in holds its registration, and a pair is read as one

**Files:** `oauth.ts`, `connect.ts`, `command.ts`, `renew.ts`, `vaultSync.ts`, `store.ts` (removal), `README.md`, `connectors.spec.ts`,
`vaultSync.spec.ts`. **Depends on:** Task 2. **Effort:** high.

**Interfaces**
- `SignIn` gains `readonly client?: Client`, what the token was issued to. `LocalSignIn.client` is no longer private;
  `GatewaySignIn` has none.
- `finish(vault, code, token, client: Client | undefined, label?, env?)`. `client` is required so that the compiler finds every
  caller: `Flows.settle` (`signIn.client`), `connectHere` (`await signIn.wait(), signIn.client`), `addCustom` with headers and
  `addApiKey` (`undefined`). It calls `vault.save(code, token, client)`.
- `oauth.refresh(token: Token, client: Client | undefined): Promise<Token>`; `NO_CLIENT_OR_REFRESH_TOKEN` stays.
- `register` keeps its signature (it still reads the known one) and only returns.

- [ ] **Step 1: red tests, waiting for a save.** The half-saved state is made by hand: a new pair is saved, `tokens.json`'s text kept,
  then an older token (another `refresh_token`) written over it, and `.lock` created. `vi.spyOn(Atomics, 'wait')` with
  `mockImplementationOnce` ends the other program's save: it writes the kept text back, removes `.lock`, returns `'timed-out'`.
  - `connectors.spec.ts`, in Task 1's `describe`: `refresh(vault, 'linear', true)` then sends the new `refresh_token` and `client_id`.
  - `vaultSync.spec.ts`: `a.sync.run()` then writes an envelope with the new token and the new registration.
- [ ] **Step 2: guards, green before and after:** no request while the lock is held. Each `fetch` of a renewal and each call on the
  sync's `port` notes `existsSync(join(vault.root, '.lock'))`; some were noted, and none is true.
- [ ] **Step 3:** run both specs; the two of Step 1 and Task 1's six are red. Commit.
- [ ] **Step 4: the code.**
  - The interfaces above. `LocalSignIn.prepare` stays as it is.
  - `renewNow`: `locked(vault.root, …)` returns the token and, only when it has an `issuer`, `vault.client(issuer)`, so a gateway
    renewal still does not depend on `clients.json`. The request comes after the lock. Its two later writes are unchanged.
  - `VaultSync.exchange`: `const mine = locked(vault.root, () => snapshotOf(vault))`; `snapshotOf`'s comment says to call it inside
    `locked`. `apply` is in the lock already: one `vault.put(code, entry.token, entry.client)`.
  - `saveClient` and `putClient` go.
- [ ] **Step 5: the specs' callers.** `connectors.spec.ts`: the helper `signIn` returns `[Token, Client | undefined]`, so its three
  `finish` calls become `finish(vault, code, ...await signIn(fake), undefined, env)`; the other two `finish` calls gain an
  `undefined`; the three `oauthRefresh` calls pass the token and `vault.client(issuer)` (`undefined` for the unregistered issuer).
  `vaultSync.spec.ts`: `save` and `saveClient` become `save('linear', token('a1', 100), client('c-a'))`.
- [ ] **Step 6: words that become untrue.**
  - `oauth.ts`: the file's head and `register` (kept with the connection it signed in, not at registration); `refresh` (the
    client it was issued to, handed in).
  - `renew.ts`, `inFlight`: the lock is held around reading the pair and around each write.
  - `README.md`: under `dcr`, the registration is saved with the token when the sign-in finishes, and one that is left saves
    nothing; under Storage, `clients.json` holds the registrations of the saved connections, by issuer, and a pair is saved
    and read under the lock.
- [ ] **Step 7:** both specs and `store.spec.ts` green; `npm run typecheck` clean. Commit.
- [ ] **Step 8: red test, `vaultSync.spec.ts`:** `one token with different registrations is not sent again, and a renewal reaches both`,
  `it.each` over A's registration, B's and who renews: `c-a`/`c-b`/A, `c-a`/`c-b`/B, `c-a`/none/A, none/`c-b`/B. Both save
  `token('t1', 100)`; one round of both, then three more leave `backend.writes` as it was and each side its own registration. The one
  that renews saves `token('t2', 200)`; after two rounds both hold `t2` with the renewer's registration. Red: writes grow. Commit.
- [ ] **Step 9:** in `exchange`, `news` compares `fingerprint(tokensOf(merged))` with `fingerprint(tokensOf(theirs))`, where
  `tokensOf(snapshot: Snapshot): Snapshot` leaves every `client` out. The merge, `apply`, the comparison with `mine`, the
  `sealedOver` key and what is sealed stay. The file's head says a copy that differs in its registration alone is not sent again.
  Green; commit. No existing test needs a registration alone to be news: the one that saves token, then client does
  both before its first `run`, over an empty envelope.

## Review focus

- A registration new, no `clients.json` yet, the save fails: Task 2 tests it.
- A disk that fills while preparing, also for the copy to put back: Task 2 tests it.
- `harness connections connect` losing its registration: held by the required parameter, not a test. A test of the command would
  open a browser and write agents' configs under the process's own home.
- A gateway connection with an unreadable `clients.json`: still renews. Add this to Task 3 Step 2, beside the gateway's renewal test.
- Two computers sealing for different lists with different registrations: `sealedOver` still ends it; read it in review.

## Rules these edits could trip

- `architecture.coreSpecs.txt`: neither `store.spec.ts` nor `vaultSync.spec.ts` may import or mock a file in
  `architecture.coreFiles.txt` directly (`secureState.ts`, `log.ts`, `removePath.ts`); `testing/coreSpecs.spec.ts` checks.
- `architecture.failureLogs.spec.ts`: the new warning prints `errorKind` alone.
- `store.ts` importing `secureState.ts` is allowed: no zod, no import cycle, and both are in `scripts/windows-spec-imports.txt`
  already. None of the changed product files is loaded by the core (`architecture.coreFiles.txt`), and there is no file-size rule.

## Verification

- In `cli/`: `npx vitest run src/lib/connectors src/services/connectors.spec.ts src/services/homeBridge.spec.ts src/cloud/bridge.socket.spec.ts src/core/connectorsLink.spec.ts src/core/connectorsQueries.spec.ts src/lib/knownLine.check.spec.ts src/lib/stateWrites.guard.spec.ts src/config/localPath.guard.spec.ts src/testing/coreSpecs.spec.ts src/architecture`,
  then `npm run typecheck`.
- Local gate: `npm run test:core` (`cli-core`, macOS). `scripts/local-checks.py --list` names it because `connectors.spec.ts` is one of the
  core's specs. On the Mac Studio through the core run lock.
- PR CI: Linux, and Windows where `call.spec.ts` loads `store.ts`. `store.spec.ts` is not in `ci-plan.py`'s `WINDOWS_SPECS`; the
  Windows rule is tested with a stubbed platform.
- End to end: none, as the spec says: no screen or command changes, and the flows run against the fake service. No production.
- Two security reads.
