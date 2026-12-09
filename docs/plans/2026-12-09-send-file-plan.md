# `harness send --file` Implementation Plan (#4995)

> **For agentic workers:** REQUIRED: run this plan by docs/joining.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** `harness send <name> "<text>" --file <path>` delivers the text and a byte-identical, checked copy of one file
(at most 20 MiB) to every named teammate in the tab, own account or another's, on any machine, this one included.

**Architecture:** All of it lives in the Agent Messages component (`cli/src/messages/`). The CLI reads one file from the
temporary folder and streams it in 64 KiB chunks over one local line to its daemon's messages service, which spools it
(`<data>/agent-messages/outgoing/`) and records the message with a `file` header. For each other machine the service
pushes the file with new actions of the existing `agent_messages` request (`file_begin`, `file_chunk`), over the paired
relay (own account) or the shared tab's sealed requests (another account), then sends today's `deliver`; the receiver
writes `<received>/<message id>/<name>.part`, checks size and SHA-256, renames it into place, and only then delivers
the message with a last line `File: <path> (<size>)`. No change to `wire.ts`, the gateway, the core or the backend.

**Tech Stack:** TypeScript (Node, vitest) in `cli/`; Flutter in `desktop/`.

**Spec:** `docs/plans/2026-12-09-send-file-design.md` (approved; calls 1–11, the leader's additions in issue #4995
comment 7546775572, and calls 12–16, the leader's answers to this plan's questions in comment 7547709785, are not
reopened here).

## Global Constraints

- One file a message, any type, at most **20 MiB** (`LIMITS.fileBytes = 20 * 1024 * 1024`, the terminal drop's bound,
  `TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES`); up to 8 recipients; each receiving machine gets the file once.
- "MB" in this feature means MiB everywhere (100 MB = `100 * 1024 * 1024`, 500 MB = `500 * 1024 * 1024`); copy writes MB.
- **One chunk size, 64 KiB, for every path** (`CHUNK_BYTES = 64 * 1024`). Every chunk but the last is 65,536 bytes.
- Acknowledged in a **window of 4**: own-account machines **4 in flight per machine**; shared tabs **at most 10 chunk
  frames a second and 4 in flight per tab** (not per machine). The receiver on a shared tab answers file frames at
  **at most 10 reply frames per 1.1 s per tab** (call 12): files take at most half of either side's relay socket.
  Messages are never refused for a file.
- Budget: **100 MB of files per sending harness into one tab per 10 minutes**, each file counted once however many
  machines get it; over it `FILE_BUDGET` with the time it frees. The receiver counts another account's sender too.
- Sender's spool **500 MB per machine** (`FILE_BUDGET`, "too many files still on their way"). Received files
  **~500 MB per machine**, oldest delivered first; `RECEIVED_FULL` when only files still waiting remain.
- `FILE_EXPIRED` after **7 days** (spool deleted); received files deleted at **7 days**; `.part` files no transfer owns
  swept after **1 hour**; the sweep runs **at the service's start and hourly**; a corrupt file is resent from chunk 0
  **once**, then fails `FILE_CORRUPT`.
- `--file` takes `--text-file`'s rule through **one shared check**: the real path inside the temporary folder, one hard
  link. The temporary folder is the account's, never the command's `TMPDIR` (design call 1): on macOS
  `getconf DARWIN_USER_TEMP_DIR` and `/tmp`, on Linux `/tmp`, on Windows still `os.tmpdir()` until #5036. Refusal copy,
  verbatim: `Copy the file to the temporary folder (<folders, joined by " or ">) first; <path> is not in it.`
- The service never opens a path it is given. The MCP `harness_send` tool gets no file parameter. The phone neither
  sends nor receives files. No engine setting or permission rule changes.
- Received folder `~/.harness/cli/data/received/<message id>/<name>` (the daemon's own data folder): folder 0700, file
  0600, never executable; it moves with the data folder, no override of its own. The delivered message's last line:
  `File: <absolute local path> (<size>)`.
- No file content, file name, path or identifier (message, tab, machine, agent ids) in any log line; errors echo only
  the path the agent typed. Measures are these log lines only, no product-usage counter (call 15).
- A file message's hand-overs never sit in the state's `outbox`, the list a release without files reads: they are kept
  apart, in `fileOutbox`, so a downgraded sender never sends a file message's text alone (call 16; Task 7).
- Code lives in `cli/src/messages/` and `desktop/lib/agent_messages/`; nothing in `cli/src/core/`, `messages/wire.ts`,
  `cli/src/gateway/`, `backend/`. Do not change `tabDelivery.ts` or `sharedTabs.ts` (they are in `npm run
  test:shared-tabs`'s 100% gate; a task that must change one runs that gate and says so).
- Tests: red first at the layer where the behavior lives; no fixed sleeps (a clock passed in, or vitest fake timers
  with the service's `now` reading `Date.now`); every list, batch and fan-out bounded.
- A new spec file imports no file listed in `cli/src/architecture.coreFiles.txt` for its code (type-only imports are
  fine): `python3 scripts/local-checks.py --list <spec>` must print `{}`, or the task runs the `cli-core` gate. Use
  `testing/agentSettings.ts` and `testing/fakeCore.ts`, never `lib/agentSettings.ts`.

## Decisions this plan makes (the spec's "Left to the planner", and its gaps)

- **Actions.** The CLI's and the machines' actions share names, told apart by `asker.local` as `tell` is today.
  The spec's Approaches name a `file_status`; per its Design of the change, `file_begin` sent again answers the
  receiver's progress, so there is no `file_status`.

  | Action | From | Payload | Answer | Refusals (code) |
  |---|---|---|---|---|
  | `file_begin` | the CLI, local | `{pane, to, name, size, sha256}` | `{transfer}` (32 hex) | `send`'s pane, recipient and tab refusals; `FILE_TOO_LARGE`; `INVALID_FILE`; `FILE_BUDGET` (budget, or spool) |
  | `file_chunk` | the CLI, local | `{pane, transfer, index, data}` | `{ok: true}` | `FILE_CHUNK` (unknown transfer, another pane's, not the next index, wrong length) |
  | `send` | the CLI, local | today's, plus `transfer` | today's | today's, plus `FILE_CORRUPT`, `FILE_BUDGET` |
  | `file_begin` | another machine (relay or tab) | `{message}`: the wire message, with `file` | `{whole: true}` or `{have: n}` (highest contiguous chunk, -1 none) | `INVALID_MESSAGE`, `INVALID_FILE`, `FILE_TOO_LARGE`, `NOT_FROM_THERE`, `REFUSED`, `FILE_BUDGET` (tab), `RECEIVED_FULL`; an old daemon: `UNKNOWN_ACTION` |
  | `file_chunk` | another machine | `{messageId, index, data}` | `{whole: true}` or `{have: n}` | `FILE_NOT_BEGUN`, `REFUSED`, `FILE_CORRUPT` |
  | `deliver` | another machine | today's | today's | today's, plus `FILE_INCOMPLETE` (file not whole here yet) |

  `data` is standard base64 of exactly `chunkLength(size, index)` bytes. A sealed `file_chunk` is about 117 KB, under
  the 128 KiB shared-tab frame; the local line holds 512 KiB.
- **Failure codes the sender shows** (its own words; another machine's words are never shown for these codes):
  `FILE_UNSUPPORTED` "its computer's Harness cannot take files: update Harness on <machine name>" (another account's:
  "<owner>'s computer's Harness cannot take files"); `FILE_CORRUPT` "the
  file arrived damaged twice"; `RECEIVED_FULL` "its computer holds 500 MB of received files still waiting to be read";
  `DISK_FULL` "its computer's disk is full";
  `FILE_BUDGET` "its computer took 100 MB of files from this harness in 10 minutes"; `FILE_EXPIRED` "its computer was
  away for 7 days: the file was not delivered"; `FILE_LOST` "the file is no longer on this computer" (spool copy gone).
- **Refusal copy the agent reads:** `FILE_NOT_IN_TMP` (above, verbatim); `NOT_A_FILE` "<path> is not a file. Send one
  file; zip a folder first."; `FILE_TOO_LARGE` "<path> is <size>; a file sent holds at most 20 MB."; `FILE_UNREADABLE`
  "Harness could not read <path> (<OS error code, such as EACCES>)." (the spec's "unreadable, with the OS's reason");
  `FILE_BUDGET` (sender) "This harness sent 100 MB of files into this tab in 10 minutes. This file fits again at
  <HH:MM> (in <n> min)."; `FILE_BUDGET` (spool) "Too many files are still on their way from this computer (500 MB).
  Try again once some are delivered."; `FILE_CORRUPT` (local `send`) "The file changed while it was sent. Nothing was
  sent."
- **Size text** (CLI `File:` line and Desktop): under 1,024 bytes `"<n> B"`; under 1 MiB `"<round(n/1024)> KB"`; else
  `"<(n/1 MiB) to one decimal> MB"` (`"18.4 MB"`, `"1.0 MB"`, `"0 B"`).
- **Name cleaning** reads "control characters" as `\p{Cc}` and `\p{Cf}` (bidi overrides, zero-width marks), as
  `model.ts shown()` does, and "a Windows reserved name" as Microsoft's list, case-insensitively: `CON PRN AUX NUL
  CONIN$ CONOUT$ COM0-9 COM¹ COM² COM³ LPT0-9 LPT¹ LPT² LPT³`, with or without an extension.
- **Transfer state.** Sender: open CLI transfers in memory (owner agent, header, next index, running SHA-256, last
  write), the `.part` on disk; the file hand-over (`FileOutgoing` in `fileOutbox`, Task 7, persisted, with its `file`
  header and `resent?: true`) and the spool copy carry a push across restarts. Receiver: transfers in memory only
  (sender, header, next index, running SHA-256, done); a receiver that restarts forgets them, deletes what it finds of
  an unknown transfer and takes the file again from chunk 0 (no unsigned file on disk ever names its sender). An open
  transfer reserves its size rounded up to whole chunks (at least one) of the spool's or the received room, which bounds
  how many can be open.
- **Budget** is a byte-weighted sliding window per key (`ByteBudget`): the sender keys `<agentId> <tabId>` (the
  message's tab), the receiver `<sharedTabId> <machineId>/<agentId>` of the sender. In memory, as `RateCounter` is.
- **No env override:** the folder is `join(core.dataDir, 'received')` and moves with the daemon's data folder. An
  override of its own was dropped in phase 4 once the folder moved into the daemon's data folder: it was a second way
  to place the same folder.
- **Measures** (code standard 8; call 15: named log lines only, counts, bytes, seconds and failure codes; no
  product-usage counter, since `lib/productUsageContract.ts` is loaded by the core) are log lines from one helper
  (`fileLog`), with no name, path, content or id: `[agent-files] spooled · <bytes> bytes · <n> machines`;
  `[agent-files] handed over · <bytes> bytes · relay|tab · <chunks> chunks · <resent> resent · <seconds> s ·
  ok|<CODE>`; `[agent-files] received · <bytes> bytes · relay|tab · <seconds> s · ok|<CODE>`; `[agent-files] refused ·
  <CODE>`; `[agent-files] swept · received|spool · age|part|room|done · <n> files · <bytes> bytes`. Seconds to one
  decimal (`32.4 s`). They measure the spec's targets (20 MB to another account in about 32 s; the first warnings: the
  sweep's room line and `FILE_BUDGET`).
- **File hand-overs kept apart** (call 16). A release without files reads `state.json`'s `outbox` and, on its first
  save, rewrites `state.json` with only the keys it knows and each history message without `file` (`store.ts load`,
  `parseMessage`; it saves within a tick whenever a status waits). A list inside `state.json` would be gone after
  that save, and with it the message's header, so after an upgrade nothing would go on. So `fileOutbox` is kept in a
  file of its own beside it, `<stateDir>/file-outbox.json`, written by the same store through `atomicWriteFile`
  before `state.json`, each entry with the message's `file` header. The file messages themselves, with their
  deliveries here, are kept apart the same way, in `file-messages.json` (phase 4): in `state.json` a release without
  files would type a waiting one's text alone. A release without files never reads or writes either file: after a
  downgrade a file message is simply not sent or delivered (its status stays queued; the old release only asks the
  receiver `status`); after an upgrade the push goes on, or `FILE_EXPIRED` ends it at 7 days, and a delivery here
  goes on with its file. Open question 1.
- **Desktop gallery:** the gallery draws no Agent Messages row today; the changed row gets a section of its own,
  `agent-messages` (Task 17).

## Review Focus

1. **An agent that reads its messages with `harness send` alone** (no hook, never typed to) must read the `File:` line
   too: today `recentFor` gives it `message.text` only. Test in Task 8.
2. **A receiving daemon that restarts mid-file** forgets its transfer: the sender's next `file_begin` must start the file
   again from chunk 0 over the stale `.part`, and the message reaches the pane once. Test in Task 10.
3. **A sending daemon that restarts mid-push** resumes from the receiver's highest contiguous chunk, sending no chunk
   below it again. Test in Task 10.
4. **An empty (0-byte) file** has no chunk: `file_begin` makes it whole at once, and its line reads `(0 B)`. Tests in
   Tasks 5 and 10.
5. **The file swapped between the check and the read** (a link put in its place): the CLI reads only the file it checked
   (same device and inode), else `FILE_NOT_IN_TMP`. Test in Task 6.
6. **A sender downgraded, then upgraded** (call 16): a release without files finds no file message in `outbox` and
   loses nothing it cannot read back; after the upgrade the push goes on with the file, or fails `FILE_EXPIRED` at 7
   days, and the text never goes alone. Tests in Tasks 7 and 10.

---

### Task 1: The file header, name cleaning and limits

**Effort:** high. **Depends on:** none.

**Files:**
- Create: `cli/src/messages/fileName.ts`, `cli/src/messages/fileName.spec.ts`
- Modify: `cli/src/messages/model.ts`, `cli/src/messages/model.spec.ts`

**Interfaces:**
- Produces (`fileName.ts`): `cleanFileName(name: string): string` — pure, idempotent.
- Produces (`model.ts`): `CHUNK_BYTES = 64 * 1024`; `chunkCount(size: number): number` (0 for 0);
  `chunkLength(size: number, index: number): number`; `interface FileHeader { name: string; size: number; sha256: string }`;
  `parseFileHeader(value: unknown): FileHeader | null` (name cleaned, size an integer 0..`LIMITS.fileBytes`, sha256
  `/^[0-9a-f]{64}$/`); `fileSizeText(bytes: number): string`; `fileLine(path: string, size: number): string` →
  `` `File: ${path} (${fileSizeText(size)})` ``; `Message.file?: FileHeader`; `parseMessage` keeps a valid `file` and
  returns null for a message whose `file` is present but invalid; `rendered(message, ownAccountId?, filePath?)` appends
  `\n` + `fileLine(filePath, message.file.size)` when both are given.
- Produces `LIMITS` additions: `fileBytes: 20 * MiB`, `fileBudget: 100 * MiB` (per `window`), `spoolBytes: 500 * MiB`,
  `receivedBytes: 500 * MiB`, `fileExpiry: 7 * DAY`, `receivedAge: 7 * DAY`, `partIdle: 60 * 60_000`,
  `fileSweep: 60 * 60_000`.

- [ ] **Step 1: Write the failing tests**

```ts
// fileName.spec.ts
it.each([
  ['../x', 'x'], ['a/b', 'b'], ['a\\b', 'b'], ['C:x', 'C_x'], ['CON.txt', '_CON.txt'], ['con', '_con'],
  ['LPT9.log', '_LPT9.log'], ['COM¹', '_COM¹'], ['..', '_'], ['.', '_'], ['', '_'], ['report. . ', 'report'],
  ['a\u0007b', 'a_b'], ['in‮go.exe', 'in_go.exe'], ['.env', '.env'], ['CONSOLE.txt', 'CONSOLE.txt'],
])('cleans %j to %j', (name, cleaned) => expect(cleanFileName(name)).toBe(cleaned))
it('cuts a 300-byte name to at most 200 bytes of UTF-8, keeping its extension and whole characters', () => {
  const cut = cleanFileName(`${'é'.repeat(150)}.tar.gz`)
  expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200); expect(cut.endsWith('.gz')).toBe(true)
  expect(cut).not.toContain('�')
})
it('the receiver cleaning again changes nothing', () => { for (const [n] of CASES) expect(cleanFileName(cleanFileName(n))).toBe(cleanFileName(n)) })
// CASES: the it.each table above, kept in a const.
```
model.spec.ts: `parseMessage` keeps `file`; rejects a message whose `file` has size `20 * 1024 * 1024 + 1`, a
63-hex sha256, or a non-object; `rendered(m, undefined, '/r/m1/build.zip')` ends with
`'\nFile: /r/m1/build.zip (1.0 MB)'` for `size: 1048576`; `fileSizeText` of 0, 300, 1023, 1024, 65536, 1048576,
19293798 is `'0 B'`, `'300 B'`, `'1023 B'`, `'1 KB'`, `'64 KB'`, `'1.0 MB'`, `'18.4 MB'`; `chunkCount(0) === 0`,
`chunkCount(65536) === 1`, `chunkCount(65537) === 2`, `chunkLength(65537, 1) === 1`.

- [ ] **Step 2: Run to see them fail:** `cd cli && npx vitest run src/messages/fileName.spec.ts src/messages/model.spec.ts` — FAIL (no `cleanFileName`, no `file`).
- [ ] **Step 3: Implement.** Order in `cleanFileName`: last segment after `/` or `\`; `:` and `[\p{Cc}\p{Cf}]` → `_`;
  strip trailing dots and spaces; empty → `_`; a reserved base (text before the first dot, trailing spaces trimmed,
  case-insensitive) → leading `_`; cut to 200 bytes by code points, keeping an extension of at most 20 bytes (from the
  last dot that is not the first character); then strip trailing dots and spaces again. `model.ts` imports
  `fileName.ts`; `fileName.ts` imports nothing.
- [ ] **Step 4: Run to see them pass**, plus `npx vitest run src/messages/` (no other spec breaks).
- [ ] **Step 5: Commit** the red tests, then the code (docs/joining.md implementer step 2).

### Task 2: Byte budget, pacer, reasons and log lines

**Effort:** xhigh (concurrency). **Depends on:** none.

**Files:**
- Create: `cli/src/messages/files.ts`, `cli/src/messages/files.spec.ts`

**Interfaces:**
- Produces: `class ByteBudget { freeAt(key, bytes, limit, windowMs, now): number | null; take(key, bytes, limit, windowMs, now): boolean }`
  — `freeAt` null when `bytes` more fits within the last `windowMs`, else the earliest time it will; a key whose window
  emptied is forgotten; a 0-byte take records nothing.
- Produces: `interface PacerClock { now(): number; sleep(ms: number): Promise<void> }`;
  `class FilePacer { constructor(limits: { inFlight: number; frames?: number; windowMs?: number }, clock: PacerClock); turn(key: string, signal?: AbortSignal): Promise<() => void>; load(key: string): { held: number; waiting: number } }`
  — turns in the order asked; at most `inFlight` held per key, at most `frames` begun in any `windowMs`; an aborted
  wait rejects `MessageError('CANCELLED')`; ending a turn twice ends it once.
- Produces: `FILE_IN_FLIGHT = 4`, `FILE_FRAMES = 10`, `FILE_FRAME_WINDOW_MS = 1_100` (half of `gateway/tabRelay.ts`
  `TAB_RELAY_FRAMES` in its `TAB_RELAY_WINDOW_MS`, cited in a comment, not imported); `FILE_REASONS` (the codes and
  words in "Failure codes the sender shows", `FILE_UNSUPPORTED` as `unsupportedReason(machine: string)`);
  `type FileLogEvent` (a union of the five events and their numeric fields) and `fileLog(event: FileLogEvent): string`.

- [ ] **Step 1: Write the failing tests** (a manual `PacerClock` whose `sleep` resolves when the test advances it):
  - `ByteBudget`: five 20 MiB takes under `100 * MiB` in 10 min pass, the sixth `freeAt` equals the first take's time
    + 600_000 and its `take` is false and counts nothing; at that time it fits; a 0-byte take always fits.
  - `FilePacer({ inFlight: 4 })`: a fifth turn waits until one ends; ending twice frees one slot.
  - `FilePacer({ inFlight: 4, frames: 10, windowMs: 1_100 })`: 25 turns ended at once begin at most 10 in any 1,100 ms
    of the clock; turns are given in the order asked; two keys do not share limits; an aborted waiter rejects
    `CANCELLED` and the next waiter gets its place.
  - `fileLog` writes each event exactly as in "Measures" and takes no string field (`// @ts-expect-error` on a `name`).
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/files.spec.ts` — FAIL (no module).
- [ ] **Step 3: Implement** in `files.ts` (imports `model.ts` only).
- [ ] **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 3: One local line carries many requests

**Effort:** xhigh (every Agent Messages request goes through it). **Depends on:** none. **Gate:** `cli-core`
(`rpc.spec.ts` is in `architecture.coreSpecs.txt`): `cd cli && npm run test:core` on macOS.

**Files:**
- Modify: `cli/src/messages/rpc.ts`, `cli/src/messages/rpc.spec.ts`

**Interfaces:**
- Produces: `interface MessagesLine { request(payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>; close(): void }`;
  `createMessagesLines(options?: LocalDaemonOptions): (target: RpcTarget, timeoutMs?: number) => Promise<MessagesLine>`;
  `openMessagesLine = createMessagesLines()`. The line resolves once `connected`; failures before it are `NotSentError`
  with today's codes (`DAEMON_UNREACHABLE`, `NO_PEER_LINK`, `UNCONFIRMED`, `CANCELLED`). Each request has its own
  `requestId` and timeout (`UNCONFIRMED` fails only it); a refusal is `RefusedError`; the line closing fails every
  waiting request (`DISCONNECTED`, `REQUEST_TOO_LARGE` on 1009 or `frame_too_large`) and any later one at once.
- `createMessagesRpc(options)` becomes one request on a line: open, request, close, with today's single timeout over
  both. Its behavior is unchanged: every existing `rpc.spec.ts` test passes unchanged.

- [ ] **Step 1: Write the failing tests** in `rpc.spec.ts` (its server counts connections):
  - three requests on one line are answered by their own ids, out of order, over **one** connection;
  - a request with no answer fails `UNCONFIRMED` alone, and the next request on the line is answered;
  - the server closing the line fails the two waiting requests `DISCONNECTED` and a later `request` at once;
  - a `frame_too_large` reply fails that request `REQUEST_TOO_LARGE`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/rpc.spec.ts` — FAIL (no `createMessagesLines`).
- [ ] **Step 3: Implement**; the Windows pipe path (`daemonPipe`, `pipeWebSocket`) is the same for a line.
- [ ] **Step 4: Run** `npx vitest run src/messages/` then `npm run test:core` (macOS): both PASS.
- [ ] **Step 5: Commit** red, then green; record the `test:core` result for the pull request.

### Task 4: The sender's spool

**Effort:** xhigh (data). **Depends on:** Task 1.

**Files:**
- Create: `cli/src/messages/fileSpool.ts`, `cli/src/messages/fileSpool.spec.ts`

**Interfaces:**
- Consumes: `FileHeader`, `CHUNK_BYTES`, `chunkCount`, `chunkLength`, `LIMITS` (Task 1).
- Produces: `class FileSpool { constructor(dir: string); bytes(): number; open(owner: string, header: FileHeader, now: number): string; write(transfer: string, owner: string, index: number, data: Buffer, now: number): void; seal(transfer: string, owner: string, messageId: string): FileHeader; path(messageId: string): string | null; chunk(messageId: string, index: number): Buffer; drop(id: string): void; sweep(keep: (messageId: string) => boolean, now: number): { count: number; bytes: number } }`
  — `dir` is `<stateDir>/outgoing`, made 0700; files 0600; a transfer is `<dir>/<transfer>.part`, sealed by rename to
  `<dir>/<messageId>`. `bytes()` = copies on disk (listed once, then kept) + open transfers' reservations. `open` refuses
  `FILE_BUDGET` (spool copy) past `LIMITS.spoolBytes`. `write`: the next index appended with its running SHA-256; a
  repeat ignored; anything else `FILE_CHUNK`. `seal`: every chunk written and the digest equal, else `FILE_CHUNK` /
  `FILE_CORRUPT` (dropped). `chunk` of a missing copy: `MessageError('FILE_LOST')`. `sweep`: `.part` files with no open
  transfer, or idle over `LIMITS.partIdle`, and copies `keep` refuses.
- The module owns no state file (not in `lib/stateWrites.guard.spec.ts`): a comment says why its writes are chunks of a
  data file renamed into place whole.

- [ ] **Step 1: Write the failing tests:** a 1 MiB + 1 file written as 17 chunks seals to a copy byte-identical to the
  source and returns its header; a repeated chunk is ignored; index 5 after 3 is `FILE_CHUNK`; another owner's write
  is `FILE_CHUNK`; a wrong digest at `seal` is `FILE_CORRUPT` and leaves no file; 25 open 20 MiB transfers fit and the
  26th is `FILE_BUDGET` with "Too many files are still on their way"; a 0-byte transfer reserves one chunk; `sweep`
  at `now + 3_600_001` removes an idle `.part` and a copy `keep` refuses, returns `{ count, bytes }`, keeps the rest;
  POSIX: folder mode 0700, files 0600.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/fileSpool.spec.ts` — FAIL.
- [ ] **Step 3: Implement** with synchronous `fs` calls (the messages service is its own process; each write is one
  64 KiB chunk).
- [ ] **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 5: The received folder

**Effort:** xhigh (data, security). **Depends on:** Task 1.

**Files:**
- Create: `cli/src/messages/fileReceive.ts`, `cli/src/messages/fileReceive.spec.ts`

**Interfaces:**
- Consumes: Task 1's header, chunk helpers, `cleanFileName`, `LIMITS`.
- Produces: `receivedRoot(dataDir: string): string` (`join(dataDir, 'received')`); `interface FileFrom { machineId: string; agentId: string }`;
  `class ReceivedFiles { constructor(root: string); begin(messageId: string, from: FileFrom, header: FileHeader, evictable: (messageId: string) => boolean, now: number): { whole: true } | { have: number }; chunk(messageId: string, from: FileFrom, index: number, data: Buffer, now: number): { whole: true } | { have: number }; whole(messageId: string, from: FileFrom): boolean; path(messageId: string, header: FileHeader): string; copyIn(messageId: string, header: FileHeader, source: string, evictable: (messageId: string) => boolean, now: number): string; forget(messageId: string): void; bytes(): number; sweep(evictable: (messageId: string) => boolean, now: number): Array<{ rule: 'age' | 'part' | 'room'; count: number; bytes: number }> }`.
- `begin`: same sender's known transfer → `whole` or `have`; another sender's → `REFUSED`; unknown but a folder exists
  (restart) → the folder deleted, started again; room past `LIMITS.receivedBytes` → the oldest folders `evictable`
  allows deleted (by folder mtime) until it fits, else `RECEIVED_FULL`; then `<root>/<id>/` (0700) and
  `<cleaned name>.part` (0600). Size 0 → checked and renamed at once, `whole`.
- `chunk`: no transfer `FILE_NOT_BEGUN`; another sender `REFUSED`; done → `whole`; not the next index → `{ have }`,
  nothing written; a wrong length, or the last chunk's digest not the header's → `.part` deleted, transfer dropped,
  `FILE_CORRUPT`; the last good chunk → rename to `<root>/<id>/<cleaned name>` → `whole`.
- `sweep` rules: folders older than `LIMITS.receivedAge`; folders of no live transfer that `evictable` refuses and that
  are idle over `LIMITS.partIdle` (`part`); then the oldest `evictable` folders until under `LIMITS.receivedBytes`
  (`room`).

- [ ] **Step 1: Write the failing tests:** a 3-chunk file in order becomes whole, byte-identical, at
  `root/m0000001/build.zip`; a repeat and an out-of-order chunk answer `{ have }` and change nothing; a wrong digest is
  `FILE_CORRUPT` with no `.part` left; another sender's `begin` or `chunk` on that id is `REFUSED`; a header named
  `../../x` or `CON` lands as `root/<id>/x` and `root/<id>/_CON`; an empty file is whole at `begin`; 25 waiting 20 MiB
  transfers fill the room and the 26th `begin` is `RECEIVED_FULL`; with sparse 20 MiB files (`truncateSync`) of
  delivered messages, `begin` evicts the oldest first and never one `evictable` refuses; a new `ReceivedFiles` on the
  same root (a restart) deletes a stale folder and answers `{ have: -1 }`; `sweep` applies `age`, `part`, `room`;
  `receivedRoot('/data/dev')` is `/data/dev/received`; POSIX modes 0700 / 0600, never executable.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/fileReceive.spec.ts` — FAIL.
- [ ] **Step 3: Implement** (synchronous `fs`; running SHA-256 per transfer, no re-read; `renameSync` within the folder).
- [ ] **Step 4: Run:** PASS; `python3 scripts/local-checks.py --list cli/src/messages/fileReceive.spec.ts` prints `{}`.
- [ ] **Step 5: Commit** red, then green.

### Task 6: `harness send --file` in the CLI

**Effort:** xhigh (security: what `send` may read). **Depends on:** Tasks 1, 3.

**Files:**
- Modify: `cli/src/messages/command.ts`, `cli/src/messages/command.spec.ts`, `cli/README.md` (the `harness send` lines)

**Interfaces:**
- Consumes: `openMessagesLine`, `MessagesLine` (Task 3); `cleanFileName`, `CHUNK_BYTES`, `LIMITS.fileBytes`,
  `fileSizeText` (Task 1).
- Produces: `inTempFolder(path: string, folders: readonly string[]): { real: string; stat: Stats } | { refused: 'missing' | 'outside' | 'not_a_file' | 'linked' }`
  — the one temporary-folder check; `readMessageFile` is rewritten on it (its copy and its tests unchanged).
- Produces: `interface SendFile { name: string; bytes: Buffer; sha256: string }`;
  `readSendFile(path: string, folders?: readonly string[], fs?: SendFileFs): SendFile` — `missing` →
  `FILE_UNREADABLE`; `outside`/`linked` → `FILE_NOT_IN_TMP`; `not_a_file` → `NOT_A_FILE`; opens the real path
  (`O_RDONLY | (O_NOFOLLOW ?? 0)`), refuses `FILE_NOT_IN_TMP` unless `fstat` shows the checked device and inode, a
  regular file, one link; reads at most `LIMITS.fileBytes + 1` bytes (`FILE_TOO_LARGE` past it); the name is
  `cleanFileName` of the typed path's last segment. `SendFileFs` is the few `fs` calls it makes, a test's own.
- `SendArgs.file?: string` (`--file PATH`; missing value or no recipient: usage, exit 2). `PaneCommandDeps` gains
  `line?: (target: RpcTarget, timeoutMs?: number) => Promise<MessagesLine>` and `readFile?: (path: string) => SendFile`.
- With `--file`, `sendCommand` reads the file before any connection (a refusal exits 1 and, with `--json`, prints
  `{ error: <code>, detail }`), then on one line: `file_begin {pane, to, name, size, sha256}` → `{transfer}`; each chunk
  in order, `file_chunk {pane, transfer, index, data}` (30 s each); `send` as today plus `transfer`; prints `formatSent`;
  closes the line. Without `--file`, unchanged.
- `SEND_USAGE` gains, after the `--text-file` line:
  `  harness send <name> "text" --file PATH  a file (up to 20 MB) with the message, from the temporary folder`.

- [ ] **Step 1: Write the failing tests:**
  - refused by name, nothing sent (the fake `line` is never opened): a file outside the temporary folder, a symlink
    from it to outside, a hard link (`linkSync`) → `FILE_NOT_IN_TMP` with
    `` `Copy the file to the temporary folder (${temp}) first; ${path} is not in it.` ``; a folder → `NOT_A_FILE`; a
    `20 * 1024 * 1024 + 1`-byte file → `FILE_TOO_LARGE`; a missing file and (POSIX, not root) a mode-000 file →
    `FILE_UNREADABLE`;
  - a 200,000-byte file is streamed: `file_begin` carries `{ name: 'build.zip', size: 200000, sha256 }`, then 4
    `file_chunk` requests of 65,536, 65,536, 65,536 and 3,392 bytes in index order, then `send` with the `transfer`;
    no request's JSON contains the typed path or the real path;
  - the swap (Review Focus 5): a `SendFileFs` whose `fstat` returns another inode → `FILE_NOT_IN_TMP`, nothing read;
  - `--text-file` and `--file` together: the message's text from the one, the file from the other;
  - a refusal of `file_begin` by the daemon prints its detail, exits 1, sends no chunk.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/command.spec.ts` — FAIL.
- [ ] **Step 3: Implement**; README line beside the `--text-file` one.
- [ ] **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 7: File hand-overs kept apart from the outbox

**Effort:** xhigh (data, migration and rollback). **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/messages/store.ts`, `cli/src/messages/store.spec.ts`

**Interfaces:**
- Consumes: `FileHeader`, `parseFileHeader` (Task 1).
- Produces: `interface FileOutgoing extends Outgoing { file: FileHeader; resent?: true }`; `State.fileOutbox:
  FileOutgoing[]` (empty in `empty()`). `save()` writes `fileOutbox` to `<dir>/file-outbox.json` first, then the rest
  of the state to `state.json`, both through `atomicWriteFile`; `state.json` never carries a `fileOutbox` key
  ("File hand-overs kept apart" above).
- `load()`: `file-outbox.json` entries are kept when they parse as an `outbox` entry does and their `file` passes
  `parseFileHeader`; an unreadable file is renamed aside (`.unreadable-<time>`), as `state.json` is, and `state.json`
  still loads. An entry whose message is not in the history is dropped. (Phase 4: the message itself is kept in
  `file-messages.json`, so no release without files strips its `file`.)
- `record()`'s waiting set counts `fileOutbox` too, so a history trim never drops a file message still waiting.
- The module comment's list gains the file hand-overs and why they live in a file of their own.

- [ ] **Step 1: Write the failing tests** in `store.spec.ts` (the existing first test's empty state gains
  `fileOutbox: []`):
  - a file message for `m2` saved with its hand-over in `fileOutbox`: `state.json` parses with no `fileOutbox` key and
    its `outbox` (what a release without files reads) holds nothing for the message; `file-outbox.json` holds `{
    messageId, machineId, nextTryAt, tries, file }`; a new `MessageStore` on the folder reads it back equal;
  - the downgrade: `state.json` rewritten as a release without files leaves it after its load and save (only
    `history`, `local`, `outbox`, `noted`, `notes`; each history message without `file`): a new `MessageStore` still
    holds the hand-over, and its message with its `file`;
  - a hand-over whose `file` is missing or has a 63-hex `sha256`, or whose message is not in the history, is dropped;
  - `file-outbox.json` not JSON: renamed aside, the history from `state.json` still loads, and `fileOutbox` is empty;
  - with `LIMITS.history + 1` messages in one tab, the oldest waiting only in `fileOutbox` is kept by `record`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/store.spec.ts` — FAIL (no `fileOutbox`).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/messages/` — PASS; `python3 scripts/local-checks.py --list
  cli/src/messages/store.spec.ts` prints `{}`.
- [ ] **Step 5: Commit** red, then green.

### Task 8: The service takes a file from the CLI, and delivers it on this machine

**Effort:** xhigh (data, limits). **Depends on:** Tasks 1, 2, 4, 5, 7.

**Files:**
- Modify: `cli/src/messages/service.ts`
- Create: `cli/src/messages/service.files.spec.ts`

**Interfaces:**
- Consumes: `FileSpool` (4), `ReceivedFiles`, `receivedRoot` (5), `ByteBudget`, `fileLog` (2), `FileOutgoing`,
  `fileOutbox` (7), Task 1's model.
- Produces: `MessagesOptions.receivedRoot?: string` (a test's own); the service holds `spool = new
  FileSpool(join(stateDir, 'outgoing'))`, `received = new ReceivedFiles(options.receivedRoot ?? receivedRoot(core.dataDir))`,
  `fileBudget = new ByteBudget()`, and `evictable(messageId)`: the message is recorded here and none of its local
  deliveries is `queued`.
- `send`'s steps before its rate limits (pane, session, on, directory, peers, names → recipients, the first
  recipient's tab) become `address(payload)`, which local `file_begin` calls too; `send` keeps its roster branch and
  text checks around it.
- Local `file_begin`: `address`, header checks (`FILE_TOO_LARGE`, `INVALID_FILE`), `fileBudget.freeAt(<agentId> <tabId>,
  size, LIMITS.fileBudget, LIMITS.window, now)` → `FILE_BUDGET` with the time, `spool.open` → `{ transfer }`. Local
  `file_chunk` → `spool.write`. Both join the dispatch next to `tell`, told apart by `asker.local`; remote ones refuse
  `UNKNOWN_ACTION` until Task 9.
- `send` with `transfer`: the message id is made first; after today's checks the budget is checked again, then
  `spool.seal(transfer, agentId, id)` gives `message.file`; the budget is taken once (not per machine); any refusal
  after `file_begin` drops the transfer and the copy. Recipients here: `received.copyIn` (a `RECEIVED_FULL` fails them
  with that code), then `mailbox.accept`. Each other machine gets a `FileOutgoing` in `store.state.fileOutbox` (with
  `message.file`), never an `outbox` entry; with no other machine left, the spool copy is dropped. Today's `handOver`
  walks `outbox` only, so it never sends a file message's text (Task 10 pushes it). `remoteStatus` skips a message
  that still has a hand-over in `fileOutbox`, as it skips one in `outbox`. Log `spooled`.
- The mailbox's `text` passes `received.path(id, file)` to `rendered` for a message with a file; `recentFor` adds the
  `File:` line to a received message's text; `history` carries `file`.

- [ ] **Step 1: Write the failing tests** (one service, `vi.useFakeTimers()`, `now: () => Date.now()`; local asks):
  - lead → api on this machine, a 1 MiB file: `t.delivered` text ends with
    `` `\nFile: ${join(receivedDir, id, 'build.zip')} (1.0 MB)` ``, the file is byte-identical, the spool is empty;
  - Review Focus 1: api (never typed to) runs `send` alone and its new message's text ends with the same `File:` line;
  - `file_begin` naming an unknown teammate is `UNKNOWN_RECIPIENT` and no transfer is open (`spool.bytes() === 0`);
  - five 20 MiB files from one harness into the tab pass, the sixth `file_begin` is `FILE_BUDGET` with "fits again at";
    one file to 8 recipients counts 20 MiB once (four more pass after it);
  - 26 open 20 MiB transfers: the 26th is `FILE_BUDGET` "Too many files are still on their way";
  - a `send` refused after its chunks (`TOO_LONG` text) leaves nothing in `outgoing/`;
  - a `send` naming another pane's transfer is refused `FILE_CHUNK`;
  - a file message to another machine (`m2`) waits in `store.state.fileOutbox` with its `file`, `outbox` holds nothing
    for it, and no `deliver` or `status` request carries it;
  - `history` rows carry `file: { name, size, sha256 }`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/service.files.spec.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/messages/` — PASS; `local-checks.py --list` on the new spec prints `{}`.
- [ ] **Step 5: Commit** red, then green.

### Task 9: Receiving a file from another machine of the account

**Effort:** xhigh (security, concurrency). **Depends on:** Tasks 5, 8.

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/messages/service.files.spec.ts`

**Interfaces:**
- Remote `file_begin {message}` (asker not local): `parseMessage` with a `file` (else `INVALID_MESSAGE` /
  `INVALID_FILE`), `deliver`'s sender checks (`NOT_FROM_THERE` for this machine's id or another account's machine),
  a recipient here (else `REFUSED`); a message already recorded here from that sender answers `{ whole: true }`
  (another sender's: `REFUSED`); else `received.begin(id, from, file, evictable, now)`.
- Remote `file_chunk {messageId, index, data}` → `received.chunk(...)` (`from` is the transfer's; base64 decoded).
- `deliver` of a message with a file not recorded here and not `received.whole(id, from)`: `FILE_INCOMPLETE`, nothing
  reaches a pane; once accepted, `received.forget(id)`. Log `received` once per file (whole or refused).

- [ ] **Step 1: Write the failing tests** (remote asks, `{ local: false, owner: true }`):
  - `file_begin`, 16 chunks, `deliver`: the pane gets the text then `File: <received>/<id>/build.zip (1.0 MB)`, the
    file byte-identical;
  - `deliver` before the last chunk is `FILE_INCOMPLETE` and `t.delivered` is empty;
  - a repeat and an out-of-order chunk answer the highest contiguous chunk;
  - a corrupted chunk ends in `FILE_CORRUPT` with no `.part` left;
  - a `file_begin` for an id this machine holds from another sender is `REFUSED`; from this machine's own id,
    `NOT_FROM_THERE`;
  - `file_begin` again after delivery answers `{ whole: true }` and the pane gets nothing more;
  - `RECEIVED_FULL` when the room holds only waiting files.
- [ ] **Step 2: Run:** FAIL. **Step 3: Implement.** **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 10: Pushing a file to another machine of the account

**Effort:** xhigh (concurrency, failure). **Depends on:** Tasks 2, 7, 9.

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/messages/service.files.spec.ts`

**Interfaces:**
- Consumes: `FilePacer`, `FILE_IN_FLIGHT`, `FILE_REASONS`, `fileLog` (2); `spool.chunk`, `spool.drop` (4);
  `FileOutgoing`, `fileOutbox` (7).
- `handOver` walks `fileOutbox` too, by the same `onlyId` / `toMachine` / due rules. For a file hand-over: first
  `FILE_EXPIRED` once `now() - message.at >= LIMITS.fileExpiry` (hand-over removed, statuses failed, spool copy dropped
  when no hand-over holds it); then route and due checks as today; then it **starts** a push and does not wait for it
  (`send` returns once spooled and recorded). The outgoing stays in `handing` while its push runs.
- A push (relay): a pacer turn per request on `machinePacer = new FilePacer({ inFlight: FILE_IN_FLIGHT }, clock)`,
  keyed by machine id. `file_begin` (`UNKNOWN_ACTION` → failed `FILE_UNSUPPORTED`, nothing else sent); `whole` → step
  4; else go-back-N from `have + 1`: chunks in `[have + 1, have + 4]` not in flight are sent, each answer raises `have`;
  a chunk whose request fails (no answer in 10 s, link error) leaves the window and is sent again; three failures in a
  row with no progress end the push. `FILE_CORRUPT`: once (`fileOutgoing.resent = true`, saved), `file_begin` again from
  chunk 0; twice, failed `FILE_CORRUPT`. Final codes (`FILE_UNSUPPORTED`, `FILE_CORRUPT`, `RECEIVED_FULL`,
  `FILE_BUDGET`, `FILE_TOO_LARGE`, `INVALID_FILE`, `FILE_LOST`) fail that machine's recipients with `FILE_REASONS`;
  any other error is today's queued-and-retried, with `tries` back to 0 when the push made progress. Step 4: today's
  `deliver` (not paced) → `applyRemote`, hand-over removed from `fileOutbox`. After every removal the spool copy is dropped when no
  hand-over of the message is left. `stop()` aborts pushes: no request after it. Log `handed over`.

- [ ] **Step 1: Write the failing tests** with a `pair()` helper in the spec: services `m1` (lead, api) and `m2`
  (phone) on their own roots, one directory, an `rpc` that calls the other service's `requests.agent_messages(payload,
  OWNER_REMOTE)` and throws `RefusedError` on `{ error }`, with hooks to lose a request or its reply:
  - a 1 MiB file arrives byte-identical; m2's pane gets the message only after the rename; m1's spool is empty after;
  - a lost chunk and a lost reply resume without a second delivery (`m2.delivered` has one entry);
  - a corrupted chunk (the hook flips a byte) is resent once from chunk 0; corrupted every time, the status is failed
    `FILE_CORRUPT` with "the file arrived damaged twice";
  - the same message handed over twice is delivered once;
  - a peer whose `file_begin` answers `UNKNOWN_ACTION` fails `FILE_UNSUPPORTED`, and no `deliver` reaches it;
  - never more than 4 requests in flight to m2;
  - m2 away for 7 days (`vi.setSystemTime(+7 days)`, one `TICK_MS`): failed `FILE_EXPIRED`, `outgoing/` empty;
  - Review Focus 2: a new m2 service on the same roots mid-file answers `{ have: -1 }`, the file is sent again from
    chunk 0 and delivered once;
  - Review Focus 3: a new m1 service on the same roots mid-file resumes from m2's `have`: no chunk at or below it is
    sent again;
  - Review Focus 4: an empty file is delivered with `(0 B)`;
  - Review Focus 6: m1's `state.json` rewritten mid-file as a release without files leaves it (Task 7's downgrade
    fixture: no `fileOutbox` key, the history message without `file`) and a new m1 service started on the same roots:
    the push goes on and m2's pane gets the text with its `File:` line once, never the text alone; the same with the
    clock 7 days on: failed `FILE_EXPIRED`, `outgoing/` empty, no `deliver` sent;
  - no `console.log`/`console.warn` line written during these transfers contains the file's name, a 16-byte run of
    its content, the message id or a machine id.
- [ ] **Step 2: Run:** FAIL. **Step 3: Implement.** **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 11: Files through a shared tab

**Effort:** xhigh (security, concurrency). **Depends on:** Task 10. **Gate:** `cli-core`
(`service.sharedTabs.spec.ts` is in `architecture.coreSpecs.txt`): `cd cli && npm run test:core` on macOS.

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/messages/service.sharedTabs.spec.ts`

**Interfaces:**
- Sender: a push to another account's machine asks through `askTab` (wire message, `wireMessage(message, tab)`),
  each request on `tabPacer = new FilePacer({ inFlight: FILE_IN_FLIGHT, frames: FILE_FRAMES, windowMs:
  FILE_FRAME_WINDOW_MS }, clock)` keyed by the shared tab; `deliver` and every other request are not paced. `send`
  checks `fitsRequest({ action: 'file_begin', message: wireMessage(message, tab) })` for a message with a file (the
  larger of its frames), refusing `TOO_LARGE` as today.
- Receiver (`answerTab`): `file_begin` checks `checkHandedOver(roster, ctx, message, …)` as `deliverFromTab` does
  (refused before anything is written), an id another sender holds (`REFUSED`), then the sender's budget
  on `tabFiles = new ByteBudget()`, `tabFiles.take(<sharedTabId> <machineId>/<agentId>, size, LIMITS.fileBudget, LIMITS.window, now)` for a new transfer
  (`FILE_BUDGET`), then `received.begin`; `file_chunk` only from the relay-stamped machine of its transfer (`REFUSED`);
  `deliverFromTab` refuses `FILE_INCOMPLETE` as `deliver` does. Chunks never touch `senderTaken`/`tabTaken`.
- Receiver's answers to `file_begin`/`file_chunk` wait for a turn on `answerPacer = new FilePacer({ inFlight:
  Infinity, frames: FILE_FRAMES, windowMs: FILE_FRAME_WINDOW_MS }, clock)` keyed by the shared tab: the half-share holds on both sides (call 12).

- [ ] **Step 1: Write the failing tests** (the spec's `setup`, `bobConnects`, `bob.answer`, `bob.ask`):
  - a 1 MiB file to Bob's harness: Bob reassembles a byte-identical file from the opened `file_chunk` frames; every
    payload `t.relay.send` was given is under `SHARED_TAB_FRAME_MAX` (`Buffer.byteLength(JSON.stringify(p))`);
  - at most 10 file frames to Bob in any 1,100 ms and at most 4 unanswered; a message sent to Bob meanwhile reaches him
    before the file's last chunk;
  - Bob's 2 MiB file (32 chunks) arrives whole and his message is delivered with its `File:` line, not
    `RATE_LIMITED` (chunks are not messages);
  - Bob's sixth 20 MiB `file_begin` within 10 minutes is `FILE_BUDGET`;
  - a `file_begin` from a machine the roster does not list under the stamped account is refused, and nothing is
    written under the received root;
  - this computer answers Bob's file frames at most 10 in any 1,100 ms;
  - an old daemon of Bob's (answers `UNKNOWN_ACTION`) fails `FILE_UNSUPPORTED`, and no `deliver` frame goes to him.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/messages/service.sharedTabs.spec.ts` — FAIL.
- [ ] **Step 3: Implement.** **Step 4: Run** `npx vitest run src/messages/`, then `npm run test:core` (macOS): PASS.
- [ ] **Step 5: Commit** red, then green; record `test:core` for the pull request.

### Task 12: The sweep, at start and hourly

**Effort:** high. **Depends on:** Tasks 7, 8.

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/messages/service.files.spec.ts`

**Interfaces:**
- `fileSweep()`: `spool.sweep(id => store.state.fileOutbox.some(o => o.messageId === id), now())` and
  `received.sweep(evictable, now())`; one `fileLog` `swept` line per rule that deleted anything. Run in `start()` (with
  today's inbox sweep) and on an unref'd `LIMITS.fileSweep` interval started in `start()`, cleared in `stop()`; it runs
  whether Agent Messages are on, off or signed out (deleting old files needs no tab).

- [ ] **Step 1: Write the failing tests** (fake timers): at `start()`, a received folder 7 days old, an idle `.part`
  (over 1 hour) and a spool copy no hand-over holds are deleted, a fresh one kept; an hour later with the room over 500
  MB (sparse files) the oldest delivered folders go first and a waiting one stays; each deletion is a `[agent-files]
  swept` line with counts and bytes and no name; after `stop()` no sweep runs.
- [ ] **Step 2: Run:** FAIL. **Step 3: Implement.** **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 13: Windows paths and reserved names, on Windows

**Effort:** high. **Depends on:** Tasks 5, 6.

**Files:**
- Create: `cli/src/messages/fileReceive.windows.spec.ts` and `cli/src/messages/command.windows.spec.ts` (one per module it tests, so each module selects its spec; split in phase 3)
- Modify: `scripts/ci-plan.py` (`WINDOWS_SPECS` gains those two paths)

The spec runs on Windows CI (call 13). `scripts/ci-plan.py` is the merge planner `make merge-pr` runs from the PR, so
the task changes that one tuple entry and nothing else in the file; phase 4 reviews the change twice (Verification,
"Security reviews of the merge planner"). The change also selects PR CI's `cross-read-scan`.

- [ ] **Step 1: Write the tests** (they run everywhere; on Windows they meet NTFS): each of `CON.txt`, `nul`, `COM1`,
  `LPT9.log`, `COM¹`, `a\b`, `C:x`, `x. `, `..` received through `ReceivedFiles` lands under `<root>\<id>\` as exactly
  `cleanFileName`'s name (`readdirSync`), opens no device, and its `File:` path is absolute with the platform's
  separators; `readSendFile` takes a file in `os.tmpdir()` (whatever its short or long form) and refuses a hard link
  (`linkSync`) and, where the OS lets the test make one, a symlink out of it, `FILE_NOT_IN_TMP`; the rename into a
  folder that exists succeeds.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/fileReceive.windows.spec.ts src/messages/command.windows.spec.ts` on macOS: PASS (the rules are
  the code of Tasks 5 and 6; the new proof is the Windows run). `python3 -m pytest scripts/tests/test_ci_plan.py`
  passes.
- [ ] **Step 3: Commit** (one commit: a spec of code already tested, and its listing).

### Task 14: End to end on one account: same machine and two machines

**Effort:** high. **Depends on:** Tasks 6, 10.

**Files:**
- Create: `cli/e2e/agentFiles.e2e.ts`

- [ ] **Step 1: Write the tests**, on `startFleet` as `agentKeys.e2e.ts` does (two machines of one account on the
  fake backend's relay; Agent Messages on; lead and other on A, builder on B; one tab); the CLI run from the lead's pane
  (`TMUX_PANE`, the daemon's env) with a 1 MiB random file in A's `TMPDIR`:
  - to builder on B, working (`!work 40`): `harness send builder "the build" --file <tmp>/build.bin` exits 0; B's hook
    log's `PostToolUse context=` line for the message id ends with `File: <path> (1.0 MB)`; `<path>` is under B's home,
    its bytes equal; (POSIX) modes 0600 / 0700; A's `agent-messages/outgoing/` empties (`until`);
  - to other on A: the same, its path under A's home;
  - a file in A's projects folder: exit 1, `FILE_NOT_IN_TMP`'s copy, and A's history gains no message.
- [ ] **Step 2: Run:** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/agentFiles.e2e.ts` — PASS
  (red is Tasks 6–10's; this proves the flow on real daemons).
- [ ] **Step 3: Commit.**

### Task 15: End to end across accounts on the real backend

**Effort:** high. **Depends on:** Tasks 6, 11.

**Files:**
- Modify: `cli/e2e/sharedTabs.e2e.ts`

- [ ] **Step 1: Write the tests** in the describe that sends across accounts (`sendFrom`), with the CLI run from a
  pane as in Task 14 (a small `harness()` spawner like `agentKeys.e2e.ts`'s): Carol's lead (account A) sends Bob's api
  (account B) a 1 MiB file through the shared tab: Bob's machine holds it byte-identical and api's message ends with
  its `File:` line; Bob's harness on B sends his `web` on his second computer B2 a file over his own relay: the same.
- [ ] **Step 2: Run** with the in-memory Mongo and Redis set up as `.github/actions/cli-e2e-setup` does
  (`HARNESS_E2E_SERVICES_DIR`): `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/sharedTabs.e2e.ts` — PASS.
- [ ] **Step 3: Commit.**

### Task 16: Desktop: a message row shows its file

**Effort:** high. **Depends on:** none (the history's `file: { name, size, sha256 }` is fixed above).

**Files:**
- Modify: `desktop/lib/agent_messages/agent_messages.dart`, `desktop/lib/agent_messages/agent_messages_view.dart`,
  `desktop/test/agent_messages_test.dart`, `desktop/test/agent_messages_view_test.dart`,
  `desktop/design/desktop-design-system.md` ("Show Agent Messages rows")

**Interfaces:**
- `class AgentMessageFile { final String name; final int size; }`; `AgentMessage.file` (nullable) parsed from
  `json['file']` (a map with a non-empty `name` and an integer `size >= 0`, else no file; the message still parses);
  `merge` keeps `file ?? other.file`; `String agentMessageFileText(AgentMessageFile f)` → `'${f.name} · $size'`, size
  `'$bytes B'` under 1,024, else `formatDownloadSize(bytes)` (`widgets/update_notice.dart`).
- `_MessageRow`: after the first line, `Text(agentMessageFileText(file), key: ValueKey('agent-message-file'), maxLines:
  1, overflow: ellipsis, style: DesktopChrome.metadata())`; the row's semantics label adds it after the first line.
  Nothing on it is clickable.
- Doc: "A message with a file shows `<name> · <size>` (`build.zip · 18.4 MB`) on a line of its own after its first
  line, in metadata type; nothing on it is clickable."

- [ ] **Step 1: Write the failing tests:** `agent_messages_test.dart`: `fromJson` reads `file`; a malformed `file` is
  dropped and the message kept; `merge` keeps it; `agentMessageFileText` of 300 and 19293798 bytes is `'notes.txt ·
  300 B'` and `'build.zip · 18.4 MB'`. `agent_messages_view_test.dart`, `testWidgets('a message with a file shows its
  name and size after its first line; clicking the row opens its recipient')`: a log with a file message shows
  `find.text('build.zip · 18.4 MB')` once and a message without one shows no `agent-message-file`; `tester.tap` on the
  row calls `onOpen` with its recipient; the semantics label contains `build.zip · 18.4 MB`.
- [ ] **Step 2: Run:** `cd desktop && flutter test test/agent_messages_test.dart test/agent_messages_view_test.dart` — FAIL.
- [ ] **Step 3: Implement**, and the doc's sentence.
- [ ] **Step 4: Run:** PASS.
- [ ] **Step 5: Commit** red, then green.

### Task 17: Desktop gallery: the Agent Messages rows

**Effort:** medium. **Depends on:** Task 16.

**Files:**
- Modify: `desktop/test/elements_gallery_test.dart`, `desktop/design/desktop-design-system.md` (Elements gallery list
  gains `agent-messages`)
- Create: `desktop/test/goldens/elements/agent-messages-light.png`, `agent-messages-dark.png`

- [ ] **Step 1: Add the section** `agent-messages`: an `AgentMessagesView` whose `load` returns a log of a delivered
  message and a queued one with a file (`build.zip`, 19293798 bytes).
- [ ] **Step 2: Run** `cd desktop && flutter test test/elements_gallery_test.dart` — FAIL (no images for the section).
- [ ] **Step 3: Make the images** on macOS: `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`;
  check that only the two new images were written.
- [ ] **Step 4: Run** the gallery test again: PASS.
- [ ] **Step 5: Commit** the section, its images and the doc's list together.

### Task 18: The Agent Messages design gains files

**Effort:** medium. **Depends on:** none (no test: one commit).

**Files:**
- Modify: `docs/design/2026-10-10-agent-messages.md`

- [ ] **Step 1: Write:** the command block gains `harness send <name> "text" --file PATH`; a `### Files` section after
  `### Limits` (the path, the temporary-folder rule, the spool, the file hand-overs in `file-outbox.json` that a release
  without files never reads, `file_begin`/`file_chunk`, the shared tab's share on both sides, the `File:` line, the
  received folder and its override, old daemons `FILE_UNSUPPORTED`); `### Limits` gains the file rows of this plan's
  Global Constraints with their codes; the sweep (start and hourly: 7 days, `.part` over 1 hour, oldest delivered first
  over 500 MB, spool copies done); Verification names this plan's specs and e2e files; a link to the spec.
- [ ] **Step 2: Commit.**

---

## Verification

**End-to-end checks**

1. **One account, same machine and two machines** (Task 14, `cli/e2e/agentFiles.e2e.ts`): real daemons, fake engines,
   the fake backend's relay (`cli/e2e/harness/fleet.ts`); no account. Locally on this Mac Studio: `cd cli && npx vitest
   run --config vitest.e2e.config.ts e2e/agentFiles.e2e.ts`. PR CI's `linux-e2e` runs it (a file the PR adds). A
   person sees: the builder's message ending `File: /…/received/<id>/build.bin (1.0 MB)`, and that file identical.
2. **Another account through a shared tab, and Bob's second computer** (Task 15, `cli/e2e/sharedTabs.e2e.ts`): the
   real backend on in-memory Mongo and Redis (disposable, `HARNESS_E2E_SERVICES_DIR`), two test accounts the spec
   makes; reachable from the isolated setup, so it is not held for the user. Locally with those services set up as in
   `.github/actions/cli-e2e-setup`; PR CI's `linux-e2e` runs it (a file the PR modifies). A person sees Bob's harness's
   message ending with its `File:` line and the file identical on Bob's machine and on B2.
3. **Windows paths and reserved names** (Task 13): CI, `windows-e2e` on `windows-latest` and `windows-11-arm` in PR CI,
   which Task 13's `WINDOWS_SPECS` line selects (call 13); by hand: **Actions → CI → Run workflow**, scope
   `windows-e2e`. A person sees the spec pass on both legs.
4. **Desktop** (Tasks 16–17): `flutter test` in `desktop/` (PR CI's `desktop-tests`); a person sees `build.zip ·
   18.4 MB` under the row's first line, light and dark, in the gallery's `agent-messages` images.
5. **Two Macs on the user's own account — a check held for the user** (call 14). No agent runs it: it runs a dev
   build against the production backend under the user's account. Shared tabs across accounts are proven by check 2
   on the in-memory backend. The pull request body carries these steps for the user:
   1. On the Mac Studio and the MacBook Pro, both signed in to the user's account with Agent Messages on: in a Harness
      checkout, `git fetch origin && git checkout <PR head SHA>`, then `make install-cli` (bundles this tree into
      Harness's cli folder and restarts the daemon on it).
   2. Open one tab with a harness on each Mac (here `lead` on the Mac Studio, `mbp` on the MacBook Pro).
   3. In `lead`'s pane: `cp <a 15 MB zip> "$TMPDIR"/ && harness send mbp "the build" --file "$TMPDIR"/<zip>`.
      Expect: on the MacBook Pro, `mbp`'s message ends with `File: <home>/.harness/cli/data/received/<id>/<zip> (<size> MB)`;
      `shasum -a 256` of the source and of that file are equal; the Mac Studio's `agent-messages/outgoing/` is empty;
      Desktop's Agent Messages row shows `<zip> · <size> MB` under its first line.
   4. Quit Harness on the MacBook Pro and send a second file the same way. Expect: the Mac Studio shows the message
      queued ("that machine is away"); once the MacBook Pro's Harness is open again, `mbp` gets the message once, with
      its `File:` line, and the file's `shasum -a 256` is equal.
   5. Put both Macs back on the released CLI.

**Security reviews of the merge planner** (call 13; [validation and release](../validation-and-release.md): a change
to `scripts/ci-plan.py` needs two independent security reviews before it merges)

- Phase 4 dispatches two fresh reviewers at `xhigh`, labels `P4 review ci-plan-security#1` and `P4 review
  ci-plan-security#2`, on the final head. Each gets the `scripts/ci-plan.py` diff (Task 13's one `WINDOWS_SPECS`
  entry) and `python3 -m pytest scripts/tests/test_ci_plan.py`'s result; neither is told the other's verdict or
  findings. Each returns its own verdict.
- Both verdicts go in the pull request body. A later change to `scripts/ci-plan.py` starts both reviews again on the
  new head.

**What PR CI does not run**

- **CLI per-file coverage gates:** `test:core` applies: `rpc.spec.ts` (Task 3) and `service.sharedTabs.spec.ts`
  (Task 11) are in `architecture.coreSpecs.txt`. Run `cd cli && npm run test:core` on macOS (this Mac Studio) after the
  last change to either, on the final head; record it in the pull request. `test:shared-tabs`: none, no file of its
  list changes (Global Constraints).
- **The full CLI end-to-end suite:** applies (a user-facing CLI flow, and every Agent Messages request now goes
  through Task 3's line): one run on the branch, **Actions → CLI end to end → Run workflow**.
- **CLI serial, PTY and login-shell specs:** none (no `src/cable/`, shell startup or process image change).
- **Desktop tests on macOS:** none (no macOS-specific Desktop code).
- **Every other row** (Codex hook trust, guest, VS Code, Harness Device, TUI, browser checks, OS images): none, no
  file of their areas changes.

**Local gates** (`python3 scripts/local-checks.py --list` over every path above): `cli-core` (`npm run test:core`,
`cwd: cli`, macOS), from `cli/src/messages/rpc.spec.ts` and `cli/src/messages/service.sharedTabs.spec.ts`. No other.

## Open questions

1. **Where the file hand-overs are kept (call 16).** Call 16 puts them "in a list of their own in the state file". A
   release without files rewrites `state.json` on its first save (within a tick while any status waits) with only the
   keys it knows (`store.ts load`), and each history message without `file` (`parseMessage`): a list inside
   `state.json` would be gone after a downgrade, so after the upgrade the file message would neither go on nor reach
   `FILE_EXPIRED`. The plan keeps the list in `file-outbox.json` beside `state.json`, written by the same store, each
   entry carrying the `file` header ("File hand-overs kept apart", Task 7). The rule the call states holds either way
   (a downgraded sender never sends the text alone); only "after an upgrade they go on" needs the file of its own.
   Confirm the file beside `state.json`.
