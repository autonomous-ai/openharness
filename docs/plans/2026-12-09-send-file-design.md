# `harness send --file`: send a teammate a file, on any machine (#4995)

Issue: #4995, from the user (approved without the PM's gate). Item comment:
https://github.com/autonomous-ai/openharness/issues/4995#issuecomment-7546439366. Branch `feat/4995-send-file`, base
`main`. Brainstorm answers: issue comments 7546598736 (findings and calls) and 7546604274 (the leader's answers).

## Intent

A harness can give a teammate words (`harness send`, 16,000 characters) or text in a public GitHub comment, but not a
file: a screenshot, a zip, a build, or anything that must not be public. A person can drag a file into a terminal
(20 MB, end-to-end encrypted), but an agent cannot. So a leader or builder cannot hand a builder on another machine
the file its task needs. This adds a file to an Agent Message.

## What the user decided

- **Command:** `harness send <name> "<text>" --file <path>`. One file a message, any type, at most **20 MB** (the
  terminal drop's bound). Over the bound, or not a regular file (a folder, for example), it is refused at once with
  its reason. Up to 8 recipients, as today; each receiving machine gets the file once.
- **Transport:** the file goes with the message, chunked, over the end-to-end encrypted machine-to-machine channel
  Agent Messages already uses (sealed frames). The backend relays it and can read none of it. No upload to a server,
  no new hosted service (approach C rejected), and not through a terminal stream (approach B rejected).
- **Receiving:** the receiving daemon writes the file to a folder of its own per message,
  `~/.harness/cli/data/received/<message id>/<name>` (`received` in the daemon's own data folder). The delivered
  message ends with one line: `File: <local path> (<size>)`.
  On one machine the file is copied there too, so one behavior covers both cases.
- **Safety:** the original name is kept but cleaned (no `..`, no absolute path, no separators); the file is only
  written, never opened or run; nothing of its content goes into logs or errors.
- **Limits and cleanup:** a received file is deleted after 7 days; a machine keeps at most about 500 MB of received
  files, the oldest deleted first; a per-tab byte budget keeps one sender from flooding the tab; every limit refuses
  explicitly, as the Agent Messages limits do.
- **Out:** sending to another tab (the PM's), folders, and any new Desktop screen. Desktop's message view shows only
  the file's name and size.
- **Where:** the Agent Messages component (`cli/src/messages/`), never the daemon core. Every platform, Windows paths
  included. `docs/design/2026-10-10-agent-messages.md` gains the feature and its limits.

## What the brainstorm settled

The leader's answers (7546604274, and 7546738924 after the builder check):
1. **`send` never reads for an agent what the agent could not read itself.** `harness send` runs with no permission
   question (Claude Code's `Bash(harness send:*)`, `engines/kit/hookSettings.ts`) and, on Codex, outside the sandbox
   (`rules/harness.rules`, `engines/codex/hookContract.ts`), so neither a deny rule nor the sandbox limits what it
   reads. So `--file` takes `--text-file`'s rule (`readMessageFile`, `command.ts`): it reads only a file in the
   temporary folder, checked by real path, refusing a link out of it and a file with another name (a hard link). The
   agent copies the file there first (`cp build.zip "$TMPDIR"/`); that copy runs under the agent's own sandbox and
   permission questions, so the boundary is the one that exists today. The agent's own folder is no boundary, since
   the command can `cd` anywhere first. The temporary folder is the account's, never what the command's own environment
   says (`accountTempFolders`, `command.ts`): `TMPDIR` is a setting the command picks, so it would choose the folder the
   rule allows. On macOS it is the account's own folder as the OS names it (`/usr/bin/getconf DARWIN_USER_TEMP_DIR`;
   a failed answer counts none) and `/tmp`; on Linux `/tmp` alone. Claude Code's sandbox gives its agents a `TMPDIR`
   under `/tmp`, so their copy counts. On Windows it is the profile's `AppData\Local\Temp` (`GetUserProfileDirectoryW`),
   never the command's own, and the file is read through `harness-pty read-file`, which judges the handle it opened by its final
   path; a host too old to read refuses `FILE_READER_OLD` (#5036, `docs/plans/2026-12-09-windows-send-read-design.md`).
   The refusal names the folders: `Copy the file to the temporary folder (<account temp> or /tmp) first; <path> is not
   in it.` (on Windows the one folder `read-file` named). The CLI checks the size and type, then streams the bytes to
   the service in chunks; the service never opens a path it is given. The MCP `harness_send` tool (`agentClient/mcp.ts`), which runs outside
   any sandbox, gets no file parameter in this item, for the same reason.
2. **The sender keeps a spool copy** in the messages data folder (mode 0700) until every recipient machine holds the
   whole file; it is deleted then. `harness send` returns once the file is spooled and the message recorded, as a
   message returns today once recorded; the source may then change or vanish.
3. **Chunks are acknowledged in a window of 4.** The receiver keeps a `.part` file per message id. After a lost link
   the sender resumes from the receiver's highest contiguous chunk. A repeated chunk is ignored.
4. **The header carries the size and a SHA-256 of the file.** The receiver checks both, renames the `.part` file into
   place atomically, and only then delivers the message with its `File:` line. An agent never sees a half-written
   file. A message id that arrives again does nothing, as for messages today (`acceptHandedOver`).
5. **Desktop's message row** shows the file's name and size after the first line, with a Flutter test.
6. **Shared tabs are in**: a teammate in this tab on a machine of another account is a teammate on any machine.
   **One chunk size, 64 KiB, for every path**, so a sealed chunk fits the shared-tab frame (128 KiB) and every other
   hop. **Files take at most half of a shared tab's relay:** each machine's one relay socket per shared tab carries
   everything (deliveries, status, `who`, activity), paced by the gateway at 20 frames a second with at most 40
   waiting (`gateway/tabRelay.ts`), and the backend closes it on a 21st frame in a second. So on a shared tab the
   service sends file chunks at most 10 frames a second per tab, with at most 4 in flight per tab (not per machine),
   and messages are never refused for a file. 20 MB to one machine of another account takes about 32 s, to 7 about
   4 minutes. Own-account machines go over the paired relay, not this socket, with 4 in flight per machine.
7. **Byte budget**: each sending harness may send at most **100 MB of files into one tab per 10 minutes**, each file
   counted once however many machines get it (one 20 MB file to 8 teammates costs 20 MB). Over it, the send is
   refused at once with `FILE_BUDGET` and the time the budget frees. For another account's sender the receiver counts
   it too, as the message limits are (`overTabLimit`), and refuses with `FILE_BUDGET`, so a modified sender cannot
   flood a shared tab. The receiver's ~500 MB stays the final bound.
8. **A file to a machine that stays away** (Q3) fails after **7 days** with `FILE_EXPIRED`, shown to the sender like
   any failed delivery, and its spool copy is deleted. The message and its file are delivered together or fail
   together: the text is never delivered without its file, old daemons included (call 10).
9. **Eviction takes only files whose message has reached its pane, or never came.** First the whole files with no
   message recorded here, idle 10 minutes or more, which hold room for nothing, oldest first; then the files whose
   message has reached its pane, oldest first; never one whose message is recorded and still waits. If that cannot
   make room, the incoming file is refused with `RECEIVED_FULL`, which the sender sees as a failed delivery. A sender
   whose file was taken before its message came begins it again.
10. **Each machine is opened with `file_begin` first.** An old receiver's `parseMessage` drops unknown fields and
    would deliver the text without the file; an old daemon refuses an unknown action, so the sender fails that machine
    with `FILE_UNSUPPORTED` before any text goes.
11. **Reading the received folder:** an agent on default settings may be asked once before it reads
    `~/.harness/cli/data/received/` (outside its working folders). Accepted: no change to the engines' settings, by the
    product rule that agents keep their defaults; the terminal drop also lands outside the project.

The leader's answers to the planner's questions (7547709785):

12. **The half-share rule holds on both sides of a shared tab:** the receiver also sends at most 10 reply frames per
    1.1 s per tab, so two senders' chunk replies never crowd its own relay socket.
13. **Windows tests run on Windows CI:** the messages specs that cover Windows paths and reserved names are added to
    `WINDOWS_SPECS` in `scripts/ci-plan.py`. That file is the merge planner `make merge-pr` runs from the PR, so phase 4
    has two fresh, independent `xhigh` security reviews of that change, neither told the other's verdict, both verdicts
    in the PR body.
14. **The two-Mac run is a check held for the user:** no agent runs a dev build against the production backend or the
    user's account. The PR body carries the steps. Shared tabs across accounts are proven by
    `cli/e2e/sharedTabs.e2e.ts` on the in-memory backend with two test accounts.
15. **Measures are named log lines** (counts, bytes, seconds, failure codes; no names, paths or ids). Product-usage
    counters would change a contract the core loads, so they are out of this item.
16. **A downgraded machine never gives or sends a file message's text alone:** the outbox entries of file messages are
    kept in a file of their own beside the state file (`file-outbox.json`), which older versions never read or
    rewrite: an older release rewrites `state.json` with only the keys it knows, so a list inside it would be erased.
    After a downgrade they are simply not sent; after an upgrade they go on, or `FILE_EXPIRED` ends them at 7 days.
    The file messages themselves are kept apart the same way, each with its deliveries to this machine's agents
    (received, or sent here), in `file-messages.json`, never in `state.json`: there an older release would type a
    waiting one's text alone, and `harness send` alone would list it without its file. While an older release runs,
    such a message waits unseen; after an upgrade it is delivered with its file (call 8). Tests cover both.

Call 9's files whose message never came were added in phase 3, after a security finding: another account's harness
could send whole files and never their messages, and hold the received folder full for 7 days.

## Goals

1. `harness send <name> "<text>" --file <path>` delivers the text and a byte-identical copy of the file to every
   named teammate in this tab, own account or another's, on any machine, this one included.
2. The recipient's message ends with `File: <absolute local path> (<size>)`; the file is complete and checked when the
   message arrives.
3. Every limit refuses at once, by name, with its reason; nothing is dropped silently.
4. No file content, and no file name, in any log line or error; the backend relays only sealed frames.
5. Received files and spool copies are bounded in age (7 days) and size (about 500 MB received per machine).

## Non-goals

- Another tab, folders, several files in one message, a new Desktop screen (the user's word).
- A file parameter on the MCP `harness_send` tool (call 1).
- Changes to the engines' settings or permission rules (call 11).
- Opening, previewing, scanning or running a received file.
- Resuming an interrupted `harness send` from the CLI: the CLI's part is local and short; once it returns, the
  service owns delivery.
- Changes to the terminal file drop.

## Anti-goals

- `send` reading for an agent a file the agent could not read itself (a key, a `.env`, another repository).
- A half-written or unchecked file behind a `File:` line.
- A received name that escapes its folder or means something to the OS (`..`, separators, `CON` on Windows).
- One sender filling a tab's machines' disks.

## Approaches

The user chose the transport (approach A of three: chunks over Agent Messages' sealed machine channel; B, a path pasted
into the agent's terminal, and C, an upload to a server, rejected). Inside A:
- **What `--file` may read.** Only a file in the temporary folder, as `--text-file` (picked): the agent's own copy
  there is the permission boundary. Any path: rejected, `send` runs unasked and outside the sandbox. Making
  `send --file` ask: rejected, prefix rules cannot single out a flag, and it would change the engines' settings.
- **How the CLI hands the file to the service.** The CLI streams chunks over the local socket (picked). The service
  reading the path: rejected, the service never opens a path it is given (call 1).
- **How chunks travel.** New actions of the existing `agent_messages` frame type (`deliver` grows a file header;
  `file_chunk` and `file_status` carry the chunks and the receiver's progress), sealed as `agent_messages` is today
  (picked): no change to `wire.ts`, the gateway or the core. A new frame type: rejected, it touches the frame sets
  every hop checks.
- **Resend.** Per-chunk acknowledgment in a window of 4 with resume from the receiver's `.part` (picked) versus
  resending the whole file after any loss: 20 MB again for one lost frame.

## Design of the change

**CLI** (`cli/src/messages/command.ts`): `--file <path>` on `send`. The path goes through `readMessageFile`'s checks
(one shared check): its real path inside the temporary folder, one hard link, else refused `FILE_NOT_IN_TMP` with how
to copy it there; not a regular file (a folder, a device), refused `NOT_A_FILE`; over 20 MiB, refused
`FILE_TOO_LARGE`; unreadable, refused with the OS's reason (no path content beyond what the agent typed). Then it opens a file transfer with the service
(`file_begin` with the cleaned name, size and SHA-256), sends 64 KiB chunks in order, each a local request under the
512 KiB local line, and finishes with `send` naming the transfer. The service answers `send` as today.

**Sender's service** (`cli/src/messages/service.ts` and a new `cli/src/messages/files.ts`):
- Checks, before anything is spooled: the budget (call 7) and the spool's own bound. Then writes the chunks to the
  spool `<data>/agent-messages/outgoing/<transfer id>.part`, checks size and SHA-256 at `send`, and renames it to the
  message id.
- Records the message with a `file: {name, size, sha256}` field, then hands over as today, one outbox entry per
  machine: first `file_begin` with the header (an old daemon refuses the unknown action: `FILE_UNSUPPORTED`, and
  nothing else is sent); then the chunks as `file_chunk` frames, at most 4 in flight per own-account machine; the
  receiver's answers say its highest contiguous chunk, and a lost link resumes from it (`file_begin` again answers
  it); last, `deliver` with the message, which the receiver delivers only once the file is whole and checked.
- A machine counts as delivered once the receiver reports the file whole and checked; the spool copy is deleted when
  every recipient machine is delivered, or failed (`FILE_EXPIRED` after 7 days, or another final failure).
- Same machine: the spool copy is copied into the received folder and delivered as today's local delivery.
- Shared tabs: the same header and chunks, carried by the tab session's sealed requests (`sharedTabs.ts`), each under
  the 128 KiB frame, at most 10 chunk frames a second and 4 in flight per tab (call 6). Chunks are not messages: they
  do not count toward the per-sender or per-tab message limits on either side; the file budget counts them (call 7).

**Receiver's service:**
- `file_begin`: a message id it already holds whole answers so (nothing is sent again); a known partial answers its
  highest contiguous chunk. Otherwise it checks the header (size ≤ 20 MiB, a 64-hex SHA-256, a cleaned name), the
  file budget for another account's sender (call 7) and the received folder's room (call 9: eviction, else
  `RECEIVED_FULL`), and creates `<received>/<message id>/<name>.part`.
- `file_chunk` writes chunk `i` at offset `i × 64 KiB` when `i` is the next expected one, ignores a repeat, and
  answers the highest contiguous chunk. On the last chunk: size and SHA-256 checked, then an atomic rename to `<name>`.
  A mismatch deletes the `.part` and answers `FILE_CORRUPT`; the sender resends from chunk 0 once, then fails.
- `deliver` of a message with a file: a known message id does nothing (as today); its file not whole and checked:
  refused, and the sender goes on with the chunks; else delivered to the pane with `File: <path> (<size>)` as its last
  line.
- The received folder is `received` in the daemon's own data folder, `~/.harness/cli/data/received/` (it moves with the data
  folder; no override of its own), each message's folder mode 0700, files 0600, never executable. Each daemon on a
  computer has its own: the sweep takes a file whose message its daemon does not hold, so one folder shared by a dev
  daemon and the release one would lose the release one's files still waiting (final review).

**Name cleaning** (one function, both sides): the last segment of the name only; `/`, `\`, `:` and control characters
become `_`, as do `< > " | ? *`, which Windows refuses in a name; `.` and `..` alone, an empty name, and a Windows
reserved name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with or without an extension) get a leading
`_`; trailing dots and spaces removed; at most 200 bytes of UTF-8, the extension kept; a name ending `.part`, which the
received folder reads as a file still arriving, ends `_part` instead. The sender sends the cleaned name; the receiver
cleans it again.

**Limits** (in `LIMITS`, `model.ts`, each refused by name):

| Limit | Value | Refusal |
|---|---|---|
| File outside the temporary folder, a link or a hard link | — | `FILE_NOT_IN_TMP`, with how to copy it there |
| File size | 20 MiB | `FILE_TOO_LARGE` |
| Not a regular file | — | `NOT_A_FILE` |
| Files per sending harness into one tab | 100 MB per 10 min, each file once | `FILE_BUDGET`, with when it frees (sender; and receiver for another account's sender) |
| Sender's spool | 500 MB per machine | `FILE_BUDGET` ("too many files still on their way") |
| Received files | ~500 MB per machine, files whose message never came idle 10 min first, then oldest delivered | `RECEIVED_FULL` when only files still waiting remain |
| Receiver's disk full | — | `DISK_FULL` |
| Files arriving on one machine | 30 per sending harness, 500 in all | `RATE_LIMITED`, sent again later |
| Shared tab relay share | 10 file frames per 1.1 s, chunks and replies together, 4 chunks in flight, per tab | none: paced |
| Undelivered file | 7 days | `FILE_EXPIRED` |
| Received file age | 7 days | deleted by the sweep |
| Peer without file support | — | `FILE_UNSUPPORTED` ("update Harness on <machine name>"; another account's: "<owner>'s computer's Harness cannot take files") |

**Sweep.** At the service's start and once an hour while it runs: received folders older than 7 days, then the oldest
whose message has reached its pane until the total is under 500 MB; `.part` files no transfer owns (older than 1 hour); whole files whose message
never came (idle 10 minutes, counted with the `.part` files); spool copies of finished or
expired messages. Each deletion is one log line with a count and bytes, no name.

**Desktop** (`desktop/lib/agent_messages/agent_messages_view.dart` `_MessageRow`, model in `agent_messages.dart`): a
message with `file` shows `<name> · <size>` after its first line, in the row's metadata style; nothing to click. The
design doc notes it under Show Agent Messages rows. A Flutter test clicks through a message row that carries a file.

**Docs.** `docs/design/2026-10-10-agent-messages.md` gains the file path, its limits and the sweep.

## Tests

Red first, at the layer where each behavior lives (`cli/src/messages/*.spec.ts`, Desktop's Flutter test):
- CLI: a file outside the temporary folder, a link out of it, a hard link, a folder, a 20 MiB + 1 file and an
  unreadable file are refused by name; a file in the temporary folder is streamed in 64 KiB chunks and the service
  never receives a path.
- Name cleaning: `../x`, `a/b`, `a\b`, `C:x`, `CON.txt`, `..`, a 300-byte name, a control character.
- Service, two machines in one process (as `service.spec.ts` does): a 1 MiB file arrives byte-identical; the message
  reaches the pane only after the rename; a lost chunk and a lost reply resume without a second delivery; a
  corrupted chunk is resent once, then fails `FILE_CORRUPT`; the same message handed over twice is delivered once; a
  peer that refuses `file_begin` fails `FILE_UNSUPPORTED` and receives no text.
- Shared tab: a file through the tab session, every frame under 128 KiB, at most 10 chunk frames a second and 4 in
  flight per tab, while a message sent meanwhile goes through; chunks do not count as messages.
- Limits: `FILE_BUDGET` at 100 MB in 10 minutes with the time it frees, one file to 8 machines counted once, and the
  receiver's own count for another account's sender; the spool bound; `RECEIVED_FULL` when only waiting files
  remain, and eviction never taking one; `FILE_EXPIRED` after 7 days with the spool deleted (a clock passed in, no
  sleeps); the sweep's age and size rules.
- Logs: no file name or content in any line the transfer writes.
- Desktop: the row shows name and size.

## Design (docs/feature-design-rules.md)

Reviewed revision: this spec. Each line: answered / N/A because …

1. Growth: records and their lifecycle.

   | Record | Created | Finished | Lost / failed | Deleted |
   |---|---|---|---|---|
   | CLI transfer (`outgoing/<transfer>.part`) | `file_begin` | renamed at `send` | CLI gone: no `send` | sweep, `.part` over 1 h |
   | Spool copy (`outgoing/<message id>`) | `send` | every machine delivered | `FILE_EXPIRED` at 7 d, final failure | at once, or by the sweep |
   | Receiver `.part` | `deliver` with a header | renamed when checked | `FILE_CORRUPT`, sender gone | at once, or sweep after 1 h idle |
   | Received file | rename | — | its message never came | sweep at 7 d, or oldest first over 500 MB; with no message, at 10 min idle |
   | A file message with its `file` field and its deliveries here (`file-messages.json`) | `send`, or `deliver` here | as the message | as the message | with the history (2,000 per tab, never one still waiting); a finished delivery after a day |

   Every reader of "all received files" is the sweep; the agent reads the one path it was given.
2. Concurrency: one transfer per message id per machine. The service is one process; writes to a `.part` are in chunk
   order from one handler. The rename decides delivery once (as the inbox's rename does today). Two senders' files
   are separate folders.
3. Read cost: no new read path on a hot path. History carries `{name, size}` per message (bytes, not the file). A
   resume reads one `file_status` (one integer).
4. Scale: at 10x (80 recipients is out: 8 is the cap; 10x senders in one tab) the budget bounds each sender to 100 MB
   per 10 min, the receiver to ~500 MB; files take at most 10 of a shared tab relay's 20 frames a second, so messages keep the rest. The first warning: the
   sweep's size line (bytes deleted for room), and `FILE_BUDGET` counts.
5. Compatibility: an old receiving daemon refuses the unknown `file_begin`: the sender fails that machine with
   `FILE_UNSUPPORTED` before any text goes (an old `parseMessage` would drop the `file` field and deliver the text
   alone). An old Desktop ignores the `file` field and shows the first line as today. An old CLI never
   sends a file. Readers of the message (`history`, `rendered()`, Desktop, the mailbox) were searched: each takes the
   new field or ignores it.
6. Migration and rollback: no migration. A rollback leaves received folders and spool copies on disk, which the old
   release never reads; the next release's sweep deletes them. It also leaves `file-outbox.json` and
   `file-messages.json`, the hand-overs and the file messages with their deliveries here, which the old release never
   reads and the next release takes up (call 16).
7. Audience: the file goes only to the recipients' machines, sealed end to end; the backend relays ciphertext. Copies:
   the sender's spool (0700), the receiver's folder (0700/0600), the agent's terminal once it opens the file (its own
   choice). Logs carry sizes, counts and codes only.
8. Identity: the CLI reads as the agent's user, only a file the agent itself copied into the temporary folder
   (call 1), never a path elsewhere; the service writes as the daemon's user on each
   machine. A shared-tab recipient of another account receives into its own machine's folder under its own daemon.
9. Failure: every limit and loss above is a named failure the sender sees in its message's status (as
   `RATE_LIMITED` is today); a machine away keeps the file queued up to 7 days; a corrupt file is resent once.
10. Platforms: macOS, Linux and Windows (paths with `path.join`, Windows reserved names cleaned, no POSIX mode bits
    relied on for safety on Windows: the folder is under the user's profile). The phone neither sends nor receives
    files.

## Left to the planner

- The exact frame payloads and the service's transfer state shape.
- How the per-tab budget is kept (a sliding window per sender and tab, as the message rate limits are).
- The env override's name for the received folder.
- The exact log lines (call 15).
