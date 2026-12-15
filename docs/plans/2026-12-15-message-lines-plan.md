# MessageError folds into KnownLine (#5378, PR 3 of 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every person-facing error line of the messages area comes from one table, `MESSAGE_LINES`, by a kind, with typed parts (numbers, and names and paths made by one maker); `MessageError`, `RefusedError` and `NotSentError` join PR 1's `FOLDED`, and the ratchet goes.

**Architecture:** `KnownLine` gains a `Fill` of typed parts and a branded `Shown` string made only by `shownPart` (on `shownText`). `messages/messageLines.ts` holds every line; a kind is its code when the line is the code's own (UPPER) or a variant whose code `CODE_OF` names (lower). Another computer's refusal is worded here by its code alone. PR 1's check gains two rules (no hand-made `Shown`; no log of a messages line) and loses the ratchet.

**Tech Stack:** TypeScript (NodeNext, strict), vitest, the `typescript` compiler API (the check), no new dependency.

**Spec:** `docs/plans/2026-12-15-message-lines-design.md` (the leader's A; read it first). Base: `main` once #5425 (PR 2) has merged.

**What hangs on #5425:** Task 1 (its `ConnectorError` super, `connectorLines.spec.ts`, and no `lineOf(BACKEND_LINES, 'answered', status)` left in gateway.ts) and Task 13 (`FOLDED` already lists the three connector classes, so `NOT_FOLDED` holds only the messages three, and the ratchet can go). Every other task builds on Task 1, so the branch is rebased before any work starts (Task 1, Step 0).

## Global Constraints

- No core file changes (`cli/src/architecture.coreFiles.txt`). Read only: `lib/log.ts`, `lib/localJsonLimit.ts`, `lib/agentSettings.ts`, `config/localPath.ts`. Every file this plan edits was checked against the list: none is on it.
- No new dependency. Node 22 locally (`export PATH=$HOME/.local/node22/bin:$PATH HARNESS_TEST_WORKERS=4`, from `cli/`); the leader runs `cli-core` on Node 24.
- Test first, at the layer where the behavior lives; no fixed sleeps. Comments say why, in plain sentences.
- Copy is short and sharp. Every new or changed line is listed in "Words that change" and goes in the PR body.
- `services/messagesProcess.ts` and `services/sharedMachines.ts` sit under `test:core`'s 100% per-file coverage.
- Implementers work in their own worktrees and are landed by cherry-pick: a task edits only the files and line ranges it names.

## Decisions this plan makes beyond the design (leader to confirm)

1. **rpc.ts:110 is also this computer's own daemon** (`harness send`, `keys`, `tell`, `reply` hear every refusal through it). Code only there turns each variant line into its code's line or the general one: `Write the message: harness send <name> "text"` would read `That computer refused it.` Task 3 makes it code only (the design); **Task 14** (blocked on the leader's yes) lets a request to *this computer's own daemon* (`RpcTarget.own`) word the refusal from the daemon's kind and parts, each part made again by `shownPart`. Another computer's refusal stays code only.
2. **Two slots beyond the design's four:** `{wait}` (a second number: seconds or minutes to wait) and `{names}` (the ambiguity list). Without them `harness keys`' retry time, the file budget's wait and the candidates of an ambiguous name are lost.
3. **Values no slot takes are dropped** (named in "Words that change"): an OS error code, the terminal host's cause, a file's size text, the KiB numbers of a refused frame, the clock time a file fits again, and the person's own path beside the temporary folder.
4. **"in 10 minutes"** stays written in six lines (`LIMITS.window` beside a `{count}`); `messageLines.spec.ts` fails when `LIMITS.window` is not 10 minutes.
5. **Copies the table cannot spread** (core files or computed text), each pinned by `messageLines.spec.ts`: `askThePersonFirst`'s three off lines, `LocalPathRefused`'s two flag lines, `refusedLineText(undefined)`.
6. **The design's peer list** holds two of our own: `refusal.message` (service.ts:1171, 1220: tell.ts and replyLocal.ts's refusals) and `ended.message` (rpc.ts:75: this line's own error). Their words stay. It misses one outside text: **lib/github.ts:35**, gh's stderr, which becomes the leader's line ("Leader's go", 3): `gh failed (exit {count}). Run the same gh command yourself to see why.`, or with no exit code `gh failed. Run the same gh command yourself to see why.`

## Review Focus

1. A name or path cut at its cap inside an astral character (an emoji name): the cut never leaves half a surrogate pair. Test: Task 1.
2. A CLI and a daemon of different builds: a kind the CLI's table lacks reads as the code's line. Test: Task 14.
3. Another computer sends a sentence or markup as its `error`: the code is `REFUSED`, the line the general one, and the log names `REFUSED`. Test: Task 3.
4. A line naming a slot `Fill` has not (`{nmae}`): the table spec fails. Test: Task 2.
5. A name that cleans to nothing (only bidi or zero-width characters) reads `""`, as today, never `"?"`. Test: Task 1 and Task 10.

---

## The sites (195 on main, by AST)

`new MessageError|RefusedError|NotSentError(` outside specs, by `ts.createSourceFile` over `cli/src` (the snapshot script repeats it): **195 constructions on 194 lines** (rpc.ts:58 holds two): MessageError 191, RefusedError 2, NotSentError 2, which PR 1's `NOT_FOLDED` counts agree with. By file: service.ts 104, sharedTabs.ts 42, command.ts 12, github.ts 6, keySend.ts 6, fileReceive.ts 6, rpc.ts 5, fileSpool.ts 5, tasks.ts 3, keyPress.ts 2, keysCommand.ts 2, files.ts 1, messagesProcess.ts 1.

Each site, `line kind {slots}`. ★ = another program's words today: code only, our line by `kindOfCode(code)`, `REFUSED` (the general line) for a code the table does not hold.

- **lib/github.ts** (Task 8): 29 `GH_MISSING` · 30 `GH_SIGNED_OUT` · 31 `gh_rate_limited` · 33 `gh_too_much` · 34 `gh_timeout` · 35 `gh_failed_exit {count: gh's exit code}` | `GH_FAILED` ★ (gh's stderr, dropped).
- **messages/command.ts** (Task 4): 220 `FILE_READER_OLD` (readerOld: the cause dropped) · 229 `text_file_missing {path}` | `text_file_outside {folder, path}` | `text_file_outside_unnamed {path}` · 249 `file_unreadable {path}` · 250 `not_a_file {path}` · 251 `file_not_in_tmp {folder, path}` | `file_not_in_tmp_unnamed {path}` · 254 `file_too_large_path {path, count: LIMITS.fileBytes / MiB}` · 267, 270, 272, 280 `send_usage {count: LIMITS.fileBytes / MiB}` · 276 `file_flag_off_computer` | `text_file_flag_off_computer` · 470 `INVALID_RESPONSE`.
- **messages/keysCommand.ts** (Task 4): 29, 33 `keys_usage {count: KEYS_LIMITS.perCommand}`.
- **messages/rpc.ts** (Task 3): 58 ×2 `failed(kind, options)`, whose callers give `UNCONFIRMED`, `CANCELLED`, `daemon_not_running` | `daemon_sandboxed` | `daemon_start_outside`, `REQUEST_TOO_LARGE` (close 1009, and `frame_too_large`: its numbers dropped), `NO_PEER_LINK`, `DISCONNECTED`, `MACHINE_UNAVAILABLE {code: the frame's error}`, `INVALID_RESPONSE` · 75 the ended line's own kind and options · 80 `UNCONFIRMED` · 110 ★ `RefusedError(kindOfCode(code), { code })` (Task 14: this computer's own daemon by its kind and parts).
- **messages/keySend.ts** (Task 5): 102 `keysError(code, said)` (moves to keys.ts) · 111 `keys_unknown_pane` · 113, 133 `MESSAGES_OFF` · 123 `ambiguousRecipient(name, found)` → `ambiguous_recipient {name, names}` · 182 `keysError(result.error, …)` (our words, by code; the recorded line is the error's message).
- **messages/keys.ts** `KEYS_KIND` (Task 5): USAGE `keys_usage_line` · BAD_KEY `bad_key {name: the key, or 'That'}` · ONE_DIGIT `ONE_DIGIT` · TOO_MANY_KEYS `too_many_keys {count}` · RATE_LIMITED `keys_rate_limited {count, wait}` · NOT_IN_ACCOUNT `NOT_IN_ACCOUNT` · UNKNOWN_RECIPIENT `unknown_recipient` · OTHER_ACCOUNT `other_account` · THEIR_TAB `their_tab` · NOT_YOURS `NOT_YOURS` · TOO_OLD `too_old {name: the computer}` · CHANGED `changed` · OFFLINE `offline` · UNCONFIRMED `keys_unconfirmed` · NOT_RUNNING `keys_not_running` · KEY_NOT_TAKEN `key_not_taken` · PANE_BUSY `pane_busy` · TEAMMATE_OFF `teammate_off` · DIRECTORY_UNAVAILABLE `DIRECTORY_UNAVAILABLE`. Every other code's `{name}` is `said.name ?? 'the teammate'`.
- **messages/keyPress.ts** (Task 5): 215, 220 `id_taken`.
- **messages/files.ts** (Task 7): 81 `CANCELLED`.
- **messages/fileSpool.ts** (Task 7): 45 `chunkRefused(kind)`: `chunk_out_of_order`, `chunk_not_whole`, `chunk_no_transfer` · 46 `FILE_LOST` · 80 `spool_full {count: LIMITS.spoolBytes / MiB}` · 114 `not_a_message_id` · 119 `file_changed`.
- **messages/fileReceive.ts** (Task 7): 57 `FILE_CORRUPT` · 58 `file_from_other_harness` · 59 `received_full {count: LIMITS.receivedBytes / MiB}` · 83 `not_a_file_header` · 115 `FILE_NOT_BEGUN` · 214 `INVALID_MESSAGE`.
- **messages/tasks.ts** (Task 8): 42, 43 `gh_unreadable` · 126 `not_a_shared_tab`.
- **services/messagesProcess.ts** (Task 8): 128 `DAEMON_TOO_OLD`.
- **messages/sharedTabs.ts** (Task 6): 144 `SHARES_UNAVAILABLE` · 145 `INVALID_HARNESS` · 146 `ROSTER_INVALID` · 147 `NOT_OWNER` · 148 `SHARE_ID_MISMATCH` · 149 `not_owner_account` · 150 `PEER_AWAY` · 156 `SHARED_TABS_UNSUPPORTED` · 170 `BACKEND_UNAVAILABLE` · 171 the code's own kind, or `move_forbidden` / `move_not_found` (the move) or `roster_invalid_tab` (the roster PUT) · 172 `BACKEND_REFUSED {code: the backend's}` · 319 `SHARED_ELSEWHERE` · 340 `invite_usage` · 384 `not_this_machine_remove` · 388, 410 `NOT_IN_TAB` · 389, 418 `not_your_harness` · 391 `machine_away_remove` · 393 ★ `kindOfCode(code)` · 413 `owner_pane_remove` · 494 `INVALID_KEY` · 496 `NOT_OUR_MACHINE` · 649 `NOT_SHARED` · 687 `roster_too_large_for_members` · 709 `shared_by_another` · 810 `leave(kind)`: `roster_invalid_left` (twice), `owner_key_mismatch_left` · 856 `OWNER_KEY_MISMATCH` · 860 `roster_newer_here` · 901 `is_owner_retrust` · 908 `not_a_member` · 949 `owner_pane_add` · 953 `not_this_machine_add` · 955 `machine_away_add` · 957 ★ `kindOfCode(code)` · 962 `machine_away_key` · 1063 `is_owner_leave` · 1318 `too_large_for_tab` · 1321 `computer_no_answer` · 1331 `RELAY_TAKEN` · 1334 `computer_not_in_tab` · 1363 `UNKNOWN_ACTION`.
- **messages/service.ts, lines 1–1300** (Task 9): 231 `UNKNOWN_ACTION` · 261 `NOT_YOURS` · 1040 `NOT_SHARED` · 1055 `NOT_A_TAB` · 1111, 1127 `INVALID_RECORD` · 1113 `UNKNOWN_HARNESS` · 1132 `not_hachis` · 1153 `tell_not_a_pane` · 1158 `tell_no_from` · 1161 `tell_from_pane` · 1167 `tell_no_name` · 1168 `tell_no_work` · 1169, 1216 `too_long {count: LIMITS.text}` · 1171 `refusal.kind` (`TELL_OFF` | `tell_not_yours` | `NOT_RUNNING`) · 1174 `tell_rate_limited {count: LIMITS.perSender}` · 1176, 1224 `MAILBOX_FULL` · 1214 `reply_no_name` · 1215 `reply_no_words` · 1220 `refusal.kind` (`REPLY_OFF` | `NOT_RUNNING` | `not_idle_working` | `NOT_IDLE`) · 1222 `reply_rate_limited {count: LIMITS.perSender}` · 1251 `HACHI_OFF` · 1254 `NOT_HACHI` · 1256 `wake_usage`.
- **messages/service.ts, lines 1301–1760** (Task 10): 1334 `send_not_a_pane` · 1337 `send_unknown_pane` · 1363, 1455 `MESSAGES_OFF` · 1364, 1456 `DIRECTORY_UNAVAILABLE` · 1370 `unknown_recipient {name}` · 1398 `NO_TEAMMATES` · 1399 `send_no_name` · 1401 `send_no_text` · 1402 `too_long` · 1409, 1460 `ambiguousRecipient` · 1414 `too_many_recipients {count: LIMITS.recipients}` · 1419 `messages_off_not_sent` · 1420, 1528 `not_in_tab_not_sent {name}` · 1425 `too_old_not_sent {name: machineName}` · 1440 `show_no_name` · 1462 `keysError('OTHER_ACCOUNT', { name })` · 1511 `send_rate_limited {count: LIMITS.perSender}` · 1514 `mailbox_full_here` · 1532 `too_large_not_sent` · 1540 `tab_rate_limited {count: LIMITS.perTab}` · 1596 `file_budget {count: LIMITS.fileBudget / MiB, wait: minutes}` · 1607 `file_too_large {count: LIMITS.fileBytes / MiB}` · 1609 `invalid_file_not_sent` · 1684 `shared_tabs_not_running` · 1686 ★ `RefusedError(kindOfCode(code), { code: statusCode(answer.error) ?? 'REFUSED' })` · 1705 `no_shared_tab_with_id`.
- **messages/service.ts, lines 1761–3217** (Task 11): 1905 `CANCELLED` · 1948, 1968 `file_not_taken` · 1977 `file_damaged_twice` · 1987 `not_file_progress` · 1991 `file_not_kept` · 2285 `keysError('BAD_KEY', {})` · 2287 `not_a_key_command` · 2290 `keys_from_here` · 2295 `keysError(result.error, { name, computer })` · 2305, 2434, 2620 `INVALID_MESSAGE` · 2307 `message_from_here` · 2310 `message_from_other_account` · 2323, 2333, 2638 `directory_unavailable_later` · 2386 `FILE_INCOMPLETE` · 2398 `DISK_FULL` · 2399 `RECEIVED_UNWRITABLE` · 2412 `file_too_large` · 2413 `INVALID_FILE` · 2421 `for_no_harness_here` · 2436, 2626 `checked.refused` (a `tab_*` kind) · 2454, 2525 `id_taken` · 2457 `file_from_other_harness` · 2458 `file_begun_as_other` · 2463 `files_arriving_from_harness {count: LIMITS.perSender}` · 2465 `files_arriving {count: LIMITS.waiting}` · 2467 `file_budget_received {count: LIMITS.fileBudget / MiB}` · 2488 `FILE_NOT_BEGUN` · 2490 `file_from_other_machine` · 2527 `mailbox_full_later` · 2565 `NOT_SHARED` · 2602 `tab_frames_waiting` · 2635 `desk_tab_unknown` · 2753 `DIRECTORY_UNAVAILABLE` · 2785, 3040 `MESSAGES_OFF` · 2793 `NOT_A_TAB` · 2905 `ACCOUNT_UNAVAILABLE` · 3041 `shares_file_unreadable` · 3062 `notice_gone` · 3169 `OWNER_REQUIRED` · 3174 `LOCAL_ONLY` | `REMOTE_ONLY`.

Readers of a refusal's message whose words change with it (no construction): service.ts:1730 `tabReason` (`…did not take it: <our line>.`), service.ts:2014 (a final file code with no `FILE_REASONS` entry), service.ts:2915 `askMachine` (drops `message`), agentClient/commands.ts:1271, 1391 (a tell or reply to another computer).

## The table (Task 2 writes it whole)

`cli/src/messages/messageLines.ts`. A kind in UPPER is a code and its slot-free line, the line a code alone is told in; a lower kind is a variant, its code in `CODE_OF` (`→ CODE` below). The comment groups follow the file that first throws the line.

```ts
export const MESSAGE_LINES: KnownLines<MessageLineKind> = {
  ...UNREACHABLE_LINES,  // lib/unreachable.ts: daemon_not_running, daemon_sandboxed, daemon_start_outside → DAEMON_UNREACHABLE
  ...SHARED_TAB_LINES,   // messages/sharedTabLines.ts: FORBIDDEN … NOT_SIGNED_IN, unchanged
  // Another computer's code this table does not hold (#5378)
  REFUSED: 'That computer refused it.',
  // This computer's own Harness's code this table does not hold (rpc.ts `refusalOf`)
  own_refused: 'Harness refused it. Try again in a moment.',                                          // → REFUSED
  // messages/service.ts's and sharedTabs.ts's answer to a failure they did not expect
  MESSAGES_UNAVAILABLE: 'Agent Messages are unavailable right now. Nothing was sent.',
  // The core's while the Agent Messages service is not running (core/serviceLinks.ts)
  SERVICE_UNAVAILABLE: 'Agent Messages are restarting. Try again in a moment.',
  // lib/github.ts, messages/tasks.ts
  GH_MISSING: 'The GitHub CLI (gh) is not installed on this computer.',
  GH_SIGNED_OUT: 'gh is not signed in on this computer: run `gh auth login`.',
  gh_rate_limited: 'GitHub is limiting this computer\'s requests. Try again in a minute.',            // → RATE_LIMITED
  gh_too_much: 'GitHub returned too many or too large results.',                                     // → GH_FAILED
  gh_timeout: 'GitHub did not answer in time.',                                                      // → TIMEOUT
  gh_failed_exit: 'gh failed (exit {count}). Run the same gh command yourself to see why.',            // → GH_FAILED
  GH_FAILED: 'gh failed. Run the same gh command yourself to see why.',
  gh_unreadable: 'gh answered with something Harness cannot read.',                                  // → GH_FAILED
  not_a_shared_tab: 'That is not a shared tab.',                                                     // → NOT_SHARED
  // messages/command.ts, messages/keysCommand.ts
  send_usage: `<SEND_USAGE's text, verbatim, with "up to 20 MB" written "up to {count} MB">`,      // → USAGE
  keys_usage: `harness keys — press keys in another harness of your account

  harness keys <name> <key> [<key>...]   press them in order

Keys: Enter, Esc, Up, Down, Left, Right, Tab, 0-9, in any case; at most {count}, one digit.
From any harness of your account into another, on your own computers. Words go with harness send.
Use --json for structured output.`,                                                                 // → USAGE
  file_flag_off_computer: '--file must be a full path on this computer.',                            // → USAGE
  text_file_flag_off_computer: '--text-file must be a full path on this computer.',                  // → USAGE
  FILE_READER_OLD: 'This computer\'s terminal host could not read the file for harness send. Update Harness, then send again.',
  text_file_missing: 'There is no file at {path}.',                                                  // → TEXT_FILE
  text_file_outside: 'Write the message to a file in the temporary folder ({folder}) first; {path} is not one.', // → TEXT_FILE
  text_file_outside_unnamed: 'Write the message to a file in the temporary folder first; {path} is not one.',     // → TEXT_FILE
  file_unreadable: 'Harness could not read {path}.',                                                 // → FILE_UNREADABLE
  not_a_file: '{path} is not a file. Send one file; zip a folder first.',                            // → NOT_A_FILE
  file_not_in_tmp: 'Copy the file to the temporary folder ({folder}) first; {path} is not in it.',  // → FILE_NOT_IN_TMP
  file_not_in_tmp_unnamed: 'Copy the file to the temporary folder first; {path} is not in it.',      // → FILE_NOT_IN_TMP
  file_too_large_path: '{path} is over {count} MB, the most a file sent holds.',                     // → FILE_TOO_LARGE
  INVALID_RESPONSE: 'The daemon answered something that is not a message reply.',
  // messages/rpc.ts
  UNCONFIRMED: 'The daemon did not answer in time.',
  CANCELLED: 'Cancelled.',
  REQUEST_TOO_LARGE: 'A request on this line was too large, and Harness refused it: it closed the line. What else waited on it may have run. Put the rest in a file and send its path.',
  NO_PEER_LINK: 'That machine is not paired with this one.',
  DISCONNECTED: 'The daemon connection closed.',
  MACHINE_UNAVAILABLE: 'That machine is unavailable.',
  // messages/keys.ts: keysRefusal's lines, by KEYS_KIND
  keys_usage_line: 'harness keys <name> <key> [<key>...]',                                           // → USAGE
  bad_key: '{name} is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9.',   // → BAD_KEY
  ONE_DIGIT: 'One digit per command.',
  too_many_keys: 'At most {count} keys.',                                                            // → TOO_MANY_KEYS
  keys_rate_limited: '{count} keys a minute: try again in {wait} s.',                                // → RATE_LIMITED
  NOT_IN_ACCOUNT: 'Only a harness in your account\'s tabs presses keys.',
  unknown_recipient: 'No harness named "{name}" in your account. harness send lists them.',          // → UNKNOWN_RECIPIENT
  other_account: '{name} is another account\'s.',                                                    // → OTHER_ACCOUNT
  their_tab: '{name} is in another account\'s tab, not yours.',                                      // → THEIR_TAB
  NOT_YOURS: 'That request did not come from the computer it names.',
  too_old: 'Update Harness on {name}.',                                                              // → TOO_OLD
  changed: '{name} changed, ask again.',                                                             // → CHANGED
  offline: '{name}\'s computer is offline.',                                                         // → OFFLINE
  keys_unconfirmed: '{name} may have taken the keys: read it with harness show before pressing again.', // → UNCONFIRMED
  keys_not_running: '{name} is not running.',                                                        // → NOT_RUNNING
  key_not_taken: '{name}\'s terminal did not take the keys.',                                        // → KEY_NOT_TAKEN
  pane_busy: '{name}\'s pane is busy: try again.',                                                   // → PANE_BUSY
  teammate_off: 'Agent Messages are off on {name}\'s computer.',                                     // → TEAMMATE_OFF
  DIRECTORY_UNAVAILABLE: 'Harness could not read who is in which tab. Try again in a moment.',
  // messages/keySend.ts
  keys_unknown_pane: 'This pane is not a harness Harness knows. Run harness keys from an agent\'s pane.', // → NOT_A_HARNESS
  MESSAGES_OFF: 'Agent Messages are off. agent-messages is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May agents in your account message each other?" Only if they say yes, run `harness settings agent-messages on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: work on without messaging your teammates.',
  ambiguous_recipient: '"{name}" could be {names}.',                                                 // → AMBIGUOUS_RECIPIENT
  // messages/keyPress.ts, messages/service.ts
  id_taken: 'that message id is another message\'s',                                                 // → REFUSED
  // messages/fileSpool.ts, messages/fileReceive.ts
  chunk_out_of_order: 'A chunk of the file came out of order. Nothing was sent.',                    // → FILE_CHUNK
  chunk_not_whole: 'The file did not arrive whole. Nothing was sent.',                               // → FILE_CHUNK
  chunk_no_transfer: 'No such file transfer from this harness. Nothing was sent.',                   // → FILE_CHUNK
  FILE_LOST: 'The file is no longer on this computer.',
  spool_full: 'Too many files are still on their way from this computer ({count} MB). Try again once some are delivered.', // → FILE_BUDGET
  not_a_message_id: 'That is not a message id.',                                                     // → INVALID_REQUEST
  file_changed: 'The file changed while it was sent. Nothing was sent.',                             // → FILE_CORRUPT
  FILE_CORRUPT: 'The file arrived damaged.',
  file_from_other_harness: 'That message\'s file comes from another harness.',                       // → REFUSED
  received_full: 'This computer holds {count} MB of received files still waiting to be read.',       // → RECEIVED_FULL
  not_a_file_header: 'That is not a file\'s header.',                                                // → INVALID_FILE
  FILE_NOT_BEGUN: 'That file was not begun here.',
  INVALID_MESSAGE: 'That is not a message.',
  // messages/tell.ts, messages/replyLocal.ts
  TELL_OFF: 'Agents may not give more work to harnesses they started yet. agents-tell-agents is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May I give more work to the harnesses I started, in the conversations they already have?" Only if they say yes, run `harness settings agents-tell-agents on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: start a new harness with the whole task, or do the work yourself.',
  tell_not_yours: 'You did not start that harness, as its machine records it, so you may not tell it. Only the person can.', // → NOT_YOURS
  NOT_RUNNING: 'That harness is no longer running: it was closed or stopped. Start a new harness with the whole task.',
  REPLY_OFF: 'Programs may not give more work to your harnesses yet. programs-reply is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May programs that act for you, like your lamp, give more work to a harness of yours that is idle, as you could by typing to it?" Only if they say yes, run `harness settings programs-reply on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: start a new harness with the whole task.',
  not_idle_working: 'That harness is working. Wait for it to finish (harness wait), then reply.',   // → NOT_IDLE
  NOT_IDLE: 'That harness is not idle: it may be waiting on a question or a permission, which the person answers, or any harness of your account with harness keys.',
  // messages/tabDelivery.ts: checkHandedOver's refusals, also its delivery reasons
  tab_sender_machine: 'the sender\'s machine is not the one that sent it',                           // → REFUSED
  tab_own_account: 'it came from this account, whose machines hand messages over through its own relay', // → REFUSED
  tab_other_tab: 'it names another tab than the one it came through',                                // → REFUSED
  tab_sender_not_in_tab: 'the sender is not in the shared tab',                                      // → REFUSED
  tab_sender_other_account: 'the sender is listed under another account than the one that sent it', // → REFUSED
  tab_no_harness_here: 'it names no harness on this computer',                                       // → REFUSED
  tab_recipient_other_account: 'a recipient on this computer is not in the shared tab under this account', // → REFUSED
  tab_recipient_not_put: 'a recipient on this computer was not put in the shared tab from here',     // → NOT_IN_TAB
  // messages/service.ts
  UNKNOWN_ACTION: 'Unknown Agent Messages request.',
  NOT_SHARED: 'This computer holds no such shared tab.',
  NOT_A_TAB: 'That tab is not on your desk.',
  INVALID_RECORD: 'That is not a harness another machine started here.',
  UNKNOWN_HARNESS: 'No such harness on this machine.',
  not_hachis: 'That harness was not started by that Hachi, as this machine records it.',             // → NOT_YOURS
  tell_not_a_pane: 'Run harness tell from the pane of the harness that started it.',                 // → NOT_A_HARNESS
  tell_no_from: 'Say which harness tells it.',                                                       // → INVALID_REQUEST
  tell_from_pane: 'A harness on this machine tells from its pane, not over the relay.',              // → NOT_FROM_THERE
  tell_no_name: 'Name the harness to tell.',                                                         // → USAGE
  tell_no_work: 'Say what to do: harness tell <name> -- <work>',                                     // → USAGE
  too_long: 'A message holds at most {count} characters.',                                           // → TOO_LONG
  tell_rate_limited: 'You told your harnesses {count} times in 10 minutes. Wait for their answers first.', // → RATE_LIMITED
  MAILBOX_FULL: 'Too many messages are waiting on that machine. Try again once some are delivered.',
  reply_no_name: 'Name the harness to reply to.',                                                    // → USAGE
  reply_no_words: 'Give the words: harness reply <name> -- <words>',                                 // → USAGE
  reply_rate_limited: 'Programs replied to your harnesses {count} times in 10 minutes. Wait for their answers first.', // → RATE_LIMITED
  HACHI_OFF: 'Hachi is off for this account.',
  NOT_HACHI: 'Only the Hachi harness here is woken.',
  wake_usage: 'Name a harness, its machine, and a state that wakes Hachi.',                          // → USAGE
  send_not_a_pane: 'Run harness send from a harness pane.',                                          // → NOT_A_HARNESS
  send_unknown_pane: 'This pane is not a harness Harness knows. Run harness send from an agent\'s pane.', // → NOT_A_HARNESS
  NO_TEAMMATES: 'No other harness is in a tab you reach. The person puts harnesses in tabs for them to message each other.',
  send_no_name: 'Name who to message: harness send <name> "text"',                                   // → USAGE
  send_no_text: 'Write the message: harness send <name> "text"',                                     // → USAGE
  too_many_recipients: 'A message goes to at most {count} teammates.',                               // → TOO_MANY_RECIPIENTS
  messages_off_not_sent: '<MESSAGES_OFF\'s words> Nothing was sent.',                                // → MESSAGES_OFF
  not_in_tab_not_sent: '{name} is no longer in a tab you reach. Nothing was sent.',                  // → NOT_IN_TAB
  too_old_not_sent: 'Update Harness on {name}. Nothing was sent.',                                   // → TOO_OLD
  show_no_name: 'Name the harness to show.',                                                         // → USAGE
  send_rate_limited: 'This harness sent {count} messages in 10 minutes. Wait, or work on without its teammates for now.', // → RATE_LIMITED
  mailbox_full_here: 'Too many messages are waiting on this machine. Try again once some are delivered.', // → MAILBOX_FULL
  TOO_LARGE: 'This message is too large to send to another account\'s harness: shorten the message or send to fewer teammates.',
  too_large_not_sent: 'This message is too large to send to another account\'s harness: shorten the message or send to fewer teammates. Nothing was sent.', // → TOO_LARGE
  tab_rate_limited: 'This computer sent {count} messages into that shared tab in 10 minutes. Wait, or work on without those teammates for now.', // → RATE_LIMITED
  file_budget: 'This harness sent {count} MB of files into this tab in 10 minutes. This file fits again in {wait} min.', // → FILE_BUDGET
  file_too_large: 'A file sent holds at most {count} MB.',                                           // → FILE_TOO_LARGE
  invalid_file_not_sent: 'That is not a file\'s name, size and SHA-256. Nothing was sent.',          // → INVALID_FILE
  shared_tabs_not_running: 'Shared tabs are not running on this computer right now.',                // → PEER_AWAY
  no_shared_tab_with_id: 'This computer holds no shared tab with that id.',                          // → NOT_SHARED
  file_not_taken: 'That machine does not take the file.',                                            // → INVALID_RESPONSE
  file_damaged_twice: 'The file arrived damaged twice.',                                             // → FILE_CORRUPT
  not_file_progress: 'That machine answered something that is not a file\'s progress.',              // → INVALID_RESPONSE
  file_not_kept: 'That machine did not keep the file.',                                              // → FILE_NOT_BEGUN
  not_a_key_command: 'That is not a key command.',                                                   // → INVALID_REQUEST
  keys_from_here: 'A key command from this machine is pressed here, not handed over.',               // → NOT_FROM_THERE
  message_from_here: 'A message from this machine is sent here, not handed over.',                   // → NOT_FROM_THERE
  message_from_other_account: 'A message from another account\'s harness comes through its shared tab.', // → NOT_FROM_THERE
  directory_unavailable_later: 'Harness could not read who is in which tab. It is handed over again later.', // → DIRECTORY_UNAVAILABLE
  FILE_INCOMPLETE: 'That message\'s file is not whole here yet. It is handed over again once it is.',
  DISK_FULL: 'This computer\'s disk is full.',
  RECEIVED_UNWRITABLE: 'This computer could not write the file.',
  INVALID_FILE: 'That is not a file\'s name, size and SHA-256.',
  for_no_harness_here: 'That message is for no harness here.',                                       // → REFUSED
  file_begun_as_other: 'That message\'s file was begun as another file.',                            // → REFUSED
  files_arriving_from_harness: 'This computer has {count} files from that harness arriving at once.', // → RATE_LIMITED
  files_arriving: 'This computer has {count} files arriving at once.',                               // → RATE_LIMITED
  file_budget_received: 'This computer took {count} MB of files from that harness in 10 minutes.',   // → FILE_BUDGET
  file_from_other_machine: 'That message\'s file comes from another machine.',                       // → REFUSED
  mailbox_full_later: 'Too many messages are waiting on that machine. It is handed over again later.', // → MAILBOX_FULL
  tab_frames_waiting: 'Too many file frames from that tab wait to be answered here. Send them again later.', // → RATE_LIMITED
  desk_tab_unknown: 'Harness has not read which tab this is shared from yet. It is handed over again later.', // → DIRECTORY_UNAVAILABLE
  ACCOUNT_UNAVAILABLE: 'Harness could not read which account this computer is signed in to. Try again in a moment.',
  shares_file_unreadable: 'The shared tabs file on this computer could not be read.',                // → SHARES_UNAVAILABLE
  notice_gone: 'That notice is already gone.',                                                       // → NOT_FOUND
  OWNER_REQUIRED: 'Agent Messages answer only the owner.',
  LOCAL_ONLY: 'That is asked on this machine only.',
  REMOTE_ONLY: 'Only another of your machines hands messages over.',
  // messages/sharedTabs.ts
  SHARES_UNAVAILABLE: 'Harness could not read the shared tabs. Try again in a moment.',
  INVALID_HARNESS: 'Name a harness by its machine, agent, name and engine.',
  ROSTER_INVALID: 'The shared tab\'s roster could not be verified. Try again in a moment.',
  NOT_OWNER: 'Only the computer that shares this tab can change it.',
  SHARE_ID_MISMATCH: 'The backend named the shared tab otherwise than Harness expects, so this computer did not sign for it.',
  not_owner_account: 'Only the account that shares this tab can stop it or move it.',                // → NOT_OWNER
  PEER_AWAY: 'That computer cannot be reached through the shared tab right now.',
  SHARED_TABS_UNSUPPORTED: 'Shared tabs need a newer Harness service; nothing was shared.',
  move_forbidden: 'Only the tab\'s owner can move it, to a computer of theirs that is signed in.',   // → FORBIDDEN   (was MOVE_LINES)
  move_not_found: 'This tab is no longer shared.',                                                   // → NOT_FOUND   (was MOVE_LINES)
  roster_invalid_tab: 'Choose a tab on your desk.',                                                  // → INVALID_TAB (was ROSTER_LINES)
  SHARED_ELSEWHERE: 'This tab is already shared from another of your computers. Change it there.',
  invite_usage: 'Invite one or more addresses for 7, 30 or 90 days.',                                // → USAGE
  not_this_machine_remove: 'That harness is not on this machine: take it out from the machine it runs on.', // → NOT_THIS_MACHINE
  NOT_IN_TAB: 'That harness is not in the tab.',
  not_your_harness: 'Only its own person can take a harness out of the tab.',                        // → NOT_YOURS
  machine_away_remove: 'That machine could not be asked to take it out. Try again once it is on.',   // → MACHINE_AWAY
  owner_pane_remove: 'Move it out of the tab on your desk.',                                         // → OWNER_PANE
  INVALID_KEY: 'Name the key of the computer the tab moves to.',
  NOT_OUR_MACHINE: 'That key is not the one a computer of this account reports.',
  roster_too_large_for_members: 'The shared tab\'s roster would be too large for its members to take. Take a harness out of it.', // → TAB_FULL
  shared_by_another: 'That tab is shared with this computer by another: it cannot share it.',        // → NOT_OWNER
  roster_invalid_left: 'The shared tab\'s roster could not be verified, so you left it again. Ask its owner to invite you again.', // → ROSTER_INVALID
  owner_key_mismatch_left: 'The shared tab is signed by another computer than the one you were shown, so you left it again.', // → OWNER_KEY_MISMATCH
  OWNER_KEY_MISMATCH: 'The shared tab is now signed by another computer than the one you were shown. Check its fingerprint again.',
  roster_newer_here: 'This computer holds a newer roster of that tab than the backend serves, so nothing changed. Try again in a moment.', // → STALE_ROSTER
  is_owner_retrust: 'Your account shares this tab: there is no owner to trust again.',               // → IS_OWNER
  not_a_member: 'Your account is not a member of that shared tab.',                                  // → NOT_SHARED
  owner_pane_add: 'Put the pane in the tab on your desk: your own harnesses come from there.',       // → OWNER_PANE
  not_this_machine_add: 'That harness is not on this machine: add it from the machine it runs on.',  // → NOT_THIS_MACHINE
  machine_away_add: 'That machine could not be asked to add it. Try again once it is on.',           // → MACHINE_AWAY
  machine_away_key: 'That machine could not be asked for its key. Try again once it is on.',         // → MACHINE_AWAY
  is_owner_leave: 'You share this tab: stop sharing it instead.',                                    // → IS_OWNER
  too_large_for_tab: 'That is too large to send through a shared tab: shorten the message or send to fewer teammates.', // → TOO_LARGE
  computer_no_answer: 'That computer did not answer in time.',                                       // → UNCONFIRMED
  RELAY_TAKEN: 'Another Harness on this computer holds the shared tab\'s connection.',
  computer_not_in_tab: 'That computer is not in the shared tab.',                                    // → NOT_IN_TAB
  // services/messagesProcess.ts
  DAEMON_TOO_OLD: 'This computer runs an older Harness core than its Agent Messages. Quit and reopen Harness, or run harness stop and then harness start, to restart it and share tabs.',
}
```

`<…>` marks text to paste whole (`send_usage`, `messages_off_not_sent`): Task 2's spec pins both. 204 kinds; 189 written here, 15 by the two spreads.

`lib/unreachable.ts` (Task 2): `UNREACHABLE_LINES: KnownLines<UnreachableKind>` holds its three constants' words verbatim (`daemon_not_running` = `NOT_RUNNING`, `daemon_sandboxed` = `SANDBOXED`, `daemon_start_outside` = `START_OUTSIDE`); the three exports become `lineOf(UNREACHABLE_LINES, …)` reads, `unreachableText(e)` becomes `lineOf(UNREACHABLE_LINES, unreachableKind(e))`.

## Words that change

| base site | before | after |
|---|---|---|
| lib/github.ts:35 ★ | gh's stderr, cleaned, 200 characters, or `gh failed.` | `gh failed (exit {count}). Run the same gh command yourself to see why.`; with no exit code `gh failed. Run the same gh command yourself to see why.` |
| command.ts:220 | `…for harness send ({cause}). Update Harness, then send again.` | `…for harness send. Update Harness, then send again.` |
| command.ts:229 (outside) | `Write the message to a file in the temporary folder ({folder}) first; {path} is not one.` | unchanged: `{folder}` and `{path}` both kept, each cleaned and capped (no folder: `…folder first; {path} is not one.`) |
| command.ts:249 | `Harness could not read {path} ({OS code}).` | `Harness could not read {path}.` |
| command.ts:251 | `Copy the file to the temporary folder ({folder}) first; {path} is not in it.` | unchanged: `{folder}` and `{path}` both kept, each cleaned and capped (no folder: `…folder first; {path} is not in it.`) |
| command.ts:254 | `{path} is {21.3 MB}; a file sent holds at most 20 MB.` | `{path} is over {count} MB, the most a file sent holds.` |
| rpc.ts:58 (`frame_too_large`) | `A request on this line was {N} KiB, and Harness takes at most {M} KiB in one: …` | `REQUEST_TOO_LARGE` (no numbers) |
| rpc.ts:110 ★ | the other daemon's `detail` | `kindOfCode(code)`'s line; an unknown code `That computer refused it.` (Task 14: this computer's own daemon keeps its line) |
| service.ts:1596 | `…This file fits again at {HH:MM} (in {N} min).` | `…This file fits again in {wait} min.` |
| service.ts:1686 ★ | another account's `detail`, cleaned, 300, or `refused` | `kindOfCode(code)`'s line |
| sharedTabs.ts:393 ★, :957 ★ | the other machine's `message` | `kindOfCode(code)`'s line |
| accountNames.ts `ambiguousText` | `"{name}" could be A, B, … or N more.`, at most 6 names, each as it came | at most 10 names, each cleaned and cut at 80, then `…and N more` |
| command.ts `PANE_COMMAND_CODES` (gh's timeout, lib/github.ts:34) | `--json` `error: FAILED` (`TIMEOUT` was not listed) | `error: TIMEOUT` (`TIMEOUT` joins the list) |
| rpc.ts, this computer's daemon: the core's `SERVICE_UNAVAILABLE` (the service away) | the bare code, `SERVICE_UNAVAILABLE` (no detail came) | `Agent Messages are restarting. Try again in a moment.` (leader's yes) |
| rpc.ts, this computer's daemon: a code the table does not hold (the core's `INTERNAL`, `UNSUPPORTED`; an older or newer daemon's code with no kind it knows) | the daemon's detail, or the bare code | `Harness refused it. Try again in a moment.` (`own_refused`, leader's yes); another computer's stays `That computer refused it.` |
| service.ts:3223 (catch-all) | `Agent Messages are unavailable right now. Nothing was sent.`, a literal | the same words, from `MESSAGES_UNAVAILABLE`'s line; a local asker also hears its kind |
| sharedTabs.ts:1379 (answerFrame's catch-all, sent to another account's computer) | detail `Agent Messages are unavailable on that computer right now.` | detail `Agent Messages are unavailable right now. Nothing was sent.` (`MESSAGES_UNAVAILABLE`'s line); the asking computer shows its code's line, not the detail |
| agentClient/commands.ts `harness tell` to another of your computers | that computer's detail | by its code in a tell's own line: `NOT_YOURS` → `You did not start that harness, as its machine records it, so you may not tell it. Only the person can.`; `RATE_LIMITED` → `You told your harnesses {count} times in 10 minutes. Wait for their answers first.` (`LIMITS.perSender`); `TOO_LONG` → `A message holds at most {count} characters.` (`LIMITS.text`); any other code, its code's line |
| agentClient/commands.ts `harness reply` to another of your computers | that computer's detail | `RATE_LIMITED` → `Programs replied to your harnesses {count} times in 10 minutes. Wait for their answers first.`; `TOO_LONG` → `A message holds at most {count} characters.`; any other code, its code's line |
| service.ts `tabReason` (another account's `MAILBOX_FULL`, `DIRECTORY_UNAVAILABLE`, `FILE_INCOMPLETE`) | `{Account}'s computer did not take it: {its detail} It is handed over again later` (`…Try again once some are delivered. It is handed over again later`, `…Try again in a moment. It is handed over again later`, `…It is handed over again once it is. It is handed over again later`) | `{Account}'s computer did not take it: ` + `Too many messages are waiting on that machine. It is handed over again later.` / `Harness could not read who is in which tab. It is handed over again later.` / `That message's file is not whole here yet. It is handed over again once it is.` |
| service.ts `tabReason`, another account's code not in `HANDED_LATER` (`MESSAGES_UNAVAILABLE`, `SERVICE_UNAVAILABLE`, `ROSTER_INVALID`, `ACCOUNT_UNAVAILABLE`, `SHARES_UNAVAILABLE`, `NOT_SHARED`, an unknown code) | its code's line, then ` It is handed over again later` (`…Agent Messages are unavailable right now. Nothing was sent. It is handed over again later`, `…Try again in a moment. It is handed over again later`) | `{Account}'s computer did not take it: That computer refused it. It is handed over again later.` (`REFUSED`'s line: no code's own line says "Nothing was sent." or "Try again" beside a hand-over that goes again by itself) |
| service.ts `tabReason`, the relay held elsewhere and the computer away | `…it is handed over once this computer has the tab again`, `{Account}'s computer is away: handed over once it is back` (no full stop) | the same words, each ending in a full stop: every `tabReason` result ends in exactly one |
| service.ts `press` (press_keys' refusal detail, to the asking computer) | `{name}` the asking computer's `to.name` | this computer's own name for the harness, or `the teammate` when it has no record of it; the asking computer shows its own line by code |
| agentClient/commands.ts `accountTarget` (`harness show <Name-xxxx>`) | this computer's daemon's detail as it came | rebuilt by `refusalOf(answer, true)`: the same words from today's daemon (its kind and parts); an older daemon's, `Harness refused it. Try again in a moment.` |

Parts now cleaned (Cc, Cf, U+2028, U+2029 out) and capped, same words for an ordinary value: every `{path}` and `{folder}` (command.ts; before, raw), every `{name}` (cut at 200), `{names}` (cut at 1024). Readers whose words follow the table: service.ts:1730, :2014; agentClient/commands.ts:1271, :1391 for another computer.

Review round 2 (2026-12-15): the rows from `PANE_COMMAND_CODES` down are the second review's. A text slot is cleaned again as the line is filled
(`lineOf` runs `shownText`), and a number slot takes only a safe integer from 0, else `?` (`lineOf`, `fillOf`): the
words of an ordinary value do not change. `own` is honoured only on this computer's local link (rpc.ts: the first
`connected` says `transport: 'local'` and the machine asked).

## The log rule (checkable)

How the area logs today, read in full: `console.log` with a fixed tag and numbers or codes (`[agent-messages] directory · N panes`, `[agent-messages] refused · ${answer.error}`, `[agent-files] sweep failed · … · ${String((error as …)?.code ?? 'ERROR')}`), the builders `fileLog({ …, code })` and `keysLogLine(side, keys, code)`, `deps.log(…)` in keyPress.ts and keySend.ts, and outside messages/ `log(… ${errorKind(error)})` (hachiHandOver.ts, agentCleanup.ts). No log reaches a line's words today.

**Rule `logged-line`:** in the messages area (a file under `messages/`, or one importing `messages/model.ts`, `messages/rpc.ts` or `messages/messageLines.ts`), a log call (`console.<any>(…)`; a logger called straight, `log(…)`, `logger(…)`, `<x>.log(…)`, `<x>.logger(…)`; a logger's every level, `log.<any>(…)`, `logger.<any>(…)`, `<x>.logger.<any>(…)`; `process.stderr.write(…)`) holds none of: a property read named `message` or `detail` that ends its chain, by name or by key (`error.message`, `error['message']`, `error.message.slice(…)`, `answer.detail`; `entry.message.id` passes); any read of `.fill`; a call of `lineOf` or `shownLine`; the enclosing catch clause's own variable, or a name it destructures, used as a value (`console.log(error)`, `` `${error}` ``, `String(error)`, `catch ({ message })`), except to read a field or as the argument of `errorKind` or `codeOrLength`. The log keeps the code: `MessageError.code` is code-shaped (`codeOf`, the log's own rule), and `errorKind(error)` gives `MessageError UNKNOWN_RECIPIENT`, never a part.

**The real tree passes it unchanged.** Every log call in scope today: directory.ts:197, service.ts:1574, 1822, 2005, 2020, 2224, 2269, 2284, 2406, 2856, 2861, 2868, 3224, 3229, keyPress.ts:116, keySend.ts:195, 201, agentCleanup.ts:101–289, hachiHandOver.ts:66–76, command.ts:424–425 and agentClient/commands.ts:225–226 (`console.*(line)`: the CLI's screen). A tree-wide rule would fail on 30 CLI screen lines (8 in cli.ts) that print a `.message` to the terminal, which is the person's own screen: hence the scope.

---

## Tasks and their order

| Task | What | Depends on | Runs beside |
|---|---|---|---|
| 1 | `KnownLine`'s parts | #5425 merged | — |
| 2 | The table, `MessageError`'s two shapes, the codes spec | 1 | — |
| 3 | rpc.ts | 2 | 4–9, 12 |
| 4 | command.ts, keysCommand.ts | 2 | 3, 5–9, 12 |
| 5 | keys.ts, keySend.ts, keyPress.ts, `ambiguousRecipient` | 2 | 3, 4, 6–9, 12 |
| 6 | sharedTabs.ts, sharedTabLines.ts | 2 | 3–5, 7–9, 12 |
| 7 | files.ts, fileSpool.ts, fileReceive.ts | 2 | 3–6, 8, 9, 12 |
| 8 | github.ts, tasks.ts, messagesProcess.ts | 2 | 3–7, 9, 12 |
| 9 | service.ts 1–1300, tell.ts, replyLocal.ts | 2 | 3–8, 12 |
| 10 | service.ts 1301–1760 | 5 | 11 |
| 11 | service.ts 1761–3217, tabDelivery.ts | 5 | 10 |
| 12 | The check's two new rules | 2 | 3–11 |
| 13 | The fold: `MessageError extends KnownLine`, `FOLDED`, the ratchet goes | 3–12 | — |
| 14 | This computer's own daemon's lines (leader's yes) | 13 | — |
| 15 | The snapshot (not committed) | 13 (14 if taken) | — |

Why it lands cleanly: Task 2 writes the whole table and a `MessageError` that takes both `(kind, options)` and the old `(code, words)`, so each file task builds alone; Task 2 takes the three classes out of `NOT_FOLDED`, so no task edits one count line; service.ts is cut at 1300 and 1760 (Task 5 edits only its line 2235, Tasks 10 and 11 start after it); each task adds its tests to the spec files named in it, never one another's; Task 13 removes the old shape, and the typecheck finds any site left.

---

### Task 1: KnownLine's parts

**Files:**
- Modify: `cli/src/lib/knownLine.ts` (all)
- Modify: `cli/src/cable/deviceLine.ts:29`, `cli/src/lib/backendLine.ts:17`, `cli/src/services/sharedMachines.ts:204`, `cli/src/lib/connectors/store.ts:31` (#5425's `ConnectorError`)
- Test: `cli/src/lib/knownLine.spec.ts`, `cli/src/lib/connectors/connectorLines.spec.ts:21`

**Interfaces:**
- Produces (lib/knownLine.ts): `type Shown = string & { readonly [SHOWN]: true }` (`declare const SHOWN: unique symbol`); `SHOWN_NAME_MAX = 200`; `SHOWN_LONG_MAX = 1024`; `shownPart(value: unknown, max: number = SHOWN_NAME_MAX): Shown`; `type Fill = { status?: number; count?: number; wait?: number; name?: Shown; names?: Shown; path?: Shown }`; `lineOf<K extends string>(lines: KnownLines<K>, kind: K, fill: Fill = {}): string`; `new KnownLine(lines, kind, fill: Fill = {})`.
- The caps: 200 is `NAME_MAX` (messages/model.ts), the most a harness's name is wherever it is read, so a real name is never cut and a longer one is someone's text. 1024, for a path or a list of names, is macOS's `PATH_MAX`: a longer path, or six names near 200 each, is cut where its start still names it.
- Only DeviceLine, BackendLine, ConnectorError and sharedMachines.ts pass a status; AccountLine, LoginLine and EngineSignInLine pass none and do not change.

- [ ] **Step 0: Base.** In the worktree: `git rebase --onto origin/main 42a7103174` once #5425 has merged (before: `git rebase c0fa9ac1a6`, then `git rebase --onto origin/main c0fa9ac1a6` after its squash). `cli/node_modules` is missing: clone it with `cp -c -R` from a worktree whose `cli/package-lock.json` is identical (`cmp`); never `npm ci` or any install without the leader's OK.

- [ ] **Step 1: Write the failing tests** in `cli/src/lib/knownLine.spec.ts`, a `describe('a line\'s parts (#5378)')`:

```ts
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
it('a name with a bidi override reaches the line without it (#5378)', () => {
  expect(shownPart('bob‮txt.exe')).toBe('bobtxt.exe')
  expect(shownPart('a⁦b⁩c​d e f\x1b[2Jg')).toBe('abcdef[2Jg')
  expect(new KnownLine({ n: 'No harness named "{name}".' }, 'n', { name: shownPart('ev‮il') }).message).toBe('No harness named "evil".')
})
it('a part over its cap is cut to the cap and ends in …, between two characters (#5378)', () => {
  expect(shownPart('x'.repeat(SHOWN_NAME_MAX))).toBe('x'.repeat(SHOWN_NAME_MAX))
  expect(shownPart('x'.repeat(300))).toBe(`${'x'.repeat(SHOWN_NAME_MAX - 1)}…`)
  const astral = shownPart('😀'.repeat(300))
  expect([...astral]).toHaveLength(SHOWN_NAME_MAX)
  expect(astral).not.toMatch(LONE_SURROGATE)
  expect(shownPart('p'.repeat(2000), SHOWN_LONG_MAX)).toHaveLength(SHOWN_LONG_MAX)
})
it('anything but a string is an empty part, which a line shows as empty (#5378)', () => {
  for (const value of [undefined, null, 7, {}, ['a']]) expect(shownPart(value)).toBe('')
  expect(lineOf({ n: '"{name}"' }, 'n', { name: shownPart('‮​') })).toBe('""')
})
it('each slot is filled from its own field: a number only when an integer, else ? (#5378)', () => {
  const L = { all: '{status} {count} {wait} "{name}" {names} {path} {count}', none: 'No slot.' }
  expect(lineOf(L, 'all', { status: 404, count: 16, wait: 3, name: shownPart('bob'), names: shownPart('a or b'), path: shownPart('/tmp/x') }))
    .toBe('404 16 3 "bob" a or b /tmp/x 16')
  expect(lineOf(L, 'all', {})).toBe('? ? ? "?" ? ? ?')
  expect(lineOf(L, 'all', { status: NaN, count: 1.5, wait: Infinity })).toBe('? ? ? "?" ? ? ?')
  expect(lineOf(L, 'none', { count: 3 })).toBe('No slot.')
})
```

Update the existing status cases to the fill: `lineOf(LINES, 'a', { status: 418 })`, `{ status: NaN }`, `{ status: 500 }`, `new KnownLine(LINES, 'a', { status: 502 })` (twice); `connectorLines.spec.ts:21` to `{ status: 418 }`.

- [ ] **Step 2: Run, expect fail** — `npx vitest run src/lib/knownLine.spec.ts` → FAIL: `shownPart` is not exported.

- [ ] **Step 3: Implement** in `lib/knownLine.ts`: `shownPart` is `shownText` (lib/cleanText.ts) then, past `max` code points, the first `max - 1` and `…`; the one `as Shown` in the tree is here. `lineOf` replaces `/\{(status|count|wait|name|names|path)\}/g`: `status`, `count`, `wait` by `Number.isInteger(v) ? String(v) : '?'`, the other three by `typeof v === 'string' ? v : '?'`. `KnownLines`' comment: a line names any slot of `Fill`, any number of times. The four supers and sharedMachines.ts pass `{ status }`.

- [ ] **Step 4: Run, expect pass** — `npx vitest run src/lib/knownLine* src/lib/connectors src/cable/deviceLine.spec.ts src/services/sharedMachines.spec.ts && npm run typecheck`.

- [ ] **Step 5: Commit** — `git commit -m "KnownLine takes typed parts: Shown, made by shownPart alone, and Fill (#5378)"` with the Co-Authored-By line.

### Task 2: The table, MessageError's two shapes, the codes spec

**Files:**
- Create: `cli/src/messages/messageLines.ts`, `cli/src/messages/messageLines.spec.ts`
- Modify: `cli/src/lib/unreachable.ts` (the table, `unreachableKind`), `cli/src/messages/model.ts` (`MessageError`, `NOT_FROM_ASKER`), `cli/src/messages/command.ts:371-390` (`PANE_COMMAND_CODES` gains `TIMEOUT`), `cli/src/lib/knownLine.check.spec.ts` (the `NOT_FOLDED` block only: its three entries out)
- Test: `cli/src/messages/command.spec.ts:197-208` (rewritten), `cli/src/lib/unreachable.spec.ts`
- Regenerate: `cli/src/architecture.coreSpecs.txt` (`npx tsx scripts/gen-core-specs.ts`): `messageLines.spec.ts` imports three core files.

**Interfaces:**
- Produces (messages/messageLines.ts): `type MessageLineKind` (the table's keys: UPPER ones `MessageCodeKind`, lower ones `MessageVariantKind`); `MESSAGE_LINES: KnownLines<MessageLineKind>`; `codeOfKind(kind: MessageLineKind): string` (`CODE_OF[kind]` for a variant, else the kind); `kindOfCode(code: string): MessageLineKind` (the code when it is a kind and not a variant, else `'REFUSED'`). `CODE_OF: Readonly<Record<MessageVariantKind, string>>` is the table's `→` column, not exported.
- Produces (lib/unreachable.ts): `type UnreachableKind = 'daemon_not_running' | 'daemon_sandboxed' | 'daemon_start_outside'`; `UNREACHABLE_LINES`; `unreachableKind(evidence?: SandboxEvidence): UnreachableKind`.
- Produces (messages/model.ts), until Task 13: `class MessageError extends Error` with `readonly code: string`, `readonly kind?: MessageLineKind`, `readonly fill: Fill`, and two overloads: `(kind: MessageLineKind, options?: Fill & { code?: string })`, whose message is `lineOf(MESSAGE_LINES, kind, fill)` and code `code === undefined ? codeOfKind(kind) : codeOf(code, codeOfKind(kind))`; and the old `(code: string, message: string)`. `NOT_FROM_ASKER = lineOf(MESSAGE_LINES, 'NOT_YOURS')`.

- [ ] **Step 1: Write the failing tests** in `messageLines.spec.ts`:

```ts
it('a code alone is told in its own slot-free line, any other in the general one (#5378)', () => {
  for (const kind of Object.keys(MESSAGE_LINES) as MessageLineKind[]) {
    const code = codeOfKind(kind)
    expect(codeOf(code, ''), kind).toBe(code)
    if (code === kind) expect(lineOf(MESSAGE_LINES, kind), kind).not.toMatch(/\{\w+\}/)
  }
  expect(kindOfCode('NOT_SHARED')).toBe('NOT_SHARED')
  for (const code of ['TOO_LONG', 'id_taken', 'ODD_CODE', 'OUTSIDE-WORDS-5378 <b>x</b>']) expect(kindOfCode(code)).toBe('REFUSED')
  expect(lineOf(MESSAGE_LINES, 'REFUSED')).toBe('That computer refused it.')
})
it('every slot a line names is one Fill fills (#5378)', () => {
  const names = Object.values(MESSAGE_LINES).flatMap((line) => [...line.matchAll(/\{([^}]*)\}/g)].map(([, n]) => n))
  expect(names.filter((n) => !['status', 'count', 'wait', 'name', 'names', 'path'].includes(n!))).toEqual([])
})
it('each copy the table cannot spread says what its source says (#5378)', () => {
  const ask = (n: string, o: string) => askThePersonFirst(n, o)
  expect(MESSAGE_LINES.MESSAGES_OFF).toBe(`Agent Messages are off. ${ask('agent-messages', 'work on without messaging your teammates.')}`)
  expect(MESSAGE_LINES.messages_off_not_sent).toBe(`${MESSAGE_LINES.MESSAGES_OFF} Nothing was sent.`)
  expect(MESSAGE_LINES.TELL_OFF).toBe(`Agents may not give more work to harnesses they started yet. ${ask('agents-tell-agents', 'start a new harness with the whole task, or do the work yourself.')}`)
  expect(MESSAGE_LINES.REPLY_OFF).toBe(`Programs may not give more work to your harnesses yet. ${ask('programs-reply', 'start a new harness with the whole task.')}`)
  expect(MESSAGE_LINES.file_flag_off_computer).toBe(new LocalPathRefused('--file').message)
  expect(MESSAGE_LINES.text_file_flag_off_computer).toBe(new LocalPathRefused('--text-file').message)
  expect(MESSAGE_LINES.REQUEST_TOO_LARGE).toBe(refusedLineText(undefined))
  expect(MESSAGE_LINES.bad_key).toContain(KEYS_LIST)
  expect(MESSAGE_LINES.keys_usage).toContain(KEYS_LIST)
  // Six lines say "in 10 minutes" beside another number, and one slot holds a number: they say LIMITS.window here.
  expect(Object.values(MESSAGE_LINES).filter((l) => l.includes('in 10 minutes'))).toHaveLength(6)
  expect(LIMITS.window).toBe(10 * 60_000)
  expect(SHOWN_NAME_MAX).toBe(NAME_MAX)
})
it('a messages line keeps its code for the log, never its parts (#5378)', () => {
  const error = new MessageError('unknown_recipient', { name: shownPart('bob‮') })
  expect(error).toMatchObject({ code: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', message: 'No harness named "bob" in your account. harness send lists them.' })
  expect(errorKind(error)).toBe('MessageError UNKNOWN_RECIPIENT')
  expect(new MessageError('REFUSED', { code: 'said <b>x</b>' }).code).toBe('REFUSED')
  expect(new MessageError('MACHINE_UNAVAILABLE', { code: 'NOT_PAIRED' }).code).toBe('NOT_PAIRED')
})
```

`send_usage`'s text is pinned in command.spec.ts (Task 4), `KEYS_USAGE`'s in keysCommand.spec.ts. In `command.spec.ts`, replace 'lists every code the messages code throws by name' with 'every code a messages line stands for reaches --json by name (#5378)': `for (const kind of Object.keys(MESSAGE_LINES)) expect(PANE_COMMAND_CODES.has(codeOfKind(kind)), kind).toBe(true)`, and keep the regex over the folder for `code: 'X'` fields and the `failed(`, `refusal(`, `leave(` helpers. In `unreachable.spec.ts`: `unreachableKind` gives each of the three cases the existing `unreachableText` cases give, and `NOT_RUNNING` etc. are still those words.

- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/messageLines.spec.ts src/messages/command.spec.ts src/lib/unreachable.spec.ts` → FAIL: no module messageLines.js.

- [ ] **Step 3: Implement** the table (above), `CODE_OF`, the two functions, the unreachable table, `MessageError`'s two shapes and `NOT_FROM_ASKER`, `TIMEOUT` in `PANE_COMMAND_CODES` (`--json` said `FAILED` for gh's timeout: no spec read lib/github.ts), and delete the three `NOT_FOLDED` lines (the ratchet counts `new` of both shapes, and every task would edit its one count line; Task 13 folds them). Regenerate the core spec list.

- [ ] **Step 4: Run, expect pass** — `npx vitest run src/messages src/lib/knownLine* src/lib/unreachable.spec.ts src/testing/coreSpecs.spec.ts && npm run typecheck`.

- [ ] **Step 5: Commit** — `"The messages lines: one table by kind, and MessageError that takes a kind (#5378)"`.

### Task 3: rpc.ts

**Files:** Modify `cli/src/messages/rpc.ts:6,14,52-127`. Test `cli/src/messages/rpc.spec.ts` (core-listed).

**Interfaces:**
- Consumes: `MESSAGE_LINES`, `kindOfCode`, `unreachableKind`, `codeOf`.
- Produces: `ended: { kind: MessageLineKind; options: Fill & { code?: string } } | null`; `failed(kind, options = {})`; `end(kind, options = {})`, which makes `failed`'s error at that moment (a line not open yet is `NotSentError`, as today); `refusalOf(payload: Record<string, unknown>): RefusedError` = `new RefusedError(kindOfCode(codeOf(payload.error, 'REFUSED')), { code })`.

- [ ] **Step 1: Write the failing tests** in `rpc.spec.ts`, using its fake daemon:
  - `'another daemon\'s refusal is told by its code in this computer\'s words, its own never shown (#5378)'`: an answer `{ error: 'NOT_SHARED', detail: OUTSIDE }` rejects `{ code: 'NOT_SHARED', message: 'This computer holds no such shared tab.' }`; `{ error: 'ODD_CODE', detail: OUTSIDE }` → `{ code: 'ODD_CODE', message: 'That computer refused it.' }`; `{ error: 'said <b>x</b>', detail: OUTSIDE }` → `{ code: 'REFUSED', message: 'That computer refused it.' }`; each `instanceof RefusedError`, none containing `OUTSIDE-WORDS`.
  - `'a refused frame is told without its numbers (#5378)'`: lines 95 and 231 become `message: refusedLineText(undefined)`.
  - `'a machine the relay refuses keeps a code, never words (#5378)'`: `machine_select_error` with `error: 'NOT_PAIRED'` → NotSentError `{ code: 'NOT_PAIRED', message: 'That machine is unavailable.' }`; with `error: 'no such machine'` → code `MACHINE_UNAVAILABLE`.
  - `'a request after the line ended fails NotSentError in the line\'s own words (#5378)'`: close with 4404, then `line.request({})` rejects `NotSentError { code: 'NO_PEER_LINK', message: 'That machine is not paired with this one.' }`.

- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/rpc.spec.ts`.
- [ ] **Step 3: Implement** as Interfaces; drop the `refusedLineText`, `NOT_RUNNING`, `unreachableText` imports that go unused.
- [ ] **Step 4: Run, expect pass** — same, plus `npx vitest run src/messages src/agentClient/daemon.spec.ts && npm run typecheck`.
- [ ] **Step 5: Commit** — `"rpc.ts: another daemon's refusal by its code, in this computer's words (#5378)"`.

### Task 4: command.ts, keysCommand.ts

**Files:** Modify `cli/src/messages/command.ts:32-48,207-282,470`, `cli/src/messages/keysCommand.ts:11-33`. Test `cli/src/messages/command.spec.ts`, `command.windows.spec.ts`, `keysCommand.spec.ts`.

**Interfaces:** `SEND_USAGE = lineOf(MESSAGE_LINES, 'send_usage', { count: LIMITS.fileBytes / MiB })`, `KEYS_USAGE = lineOf(MESSAGE_LINES, 'keys_usage', { count: KEYS_LIMITS.perCommand })` (agentClient/help.ts reads both); `readerOld(): MessageError`; `folderText` goes; `refusedFlag` → `refusedPath` (config/localPath.ts, read): `const offComputer = file !== null && refusedPath(file) ? 'file_flag_off_computer' : textFile !== null && refusedPath(textFile) ? 'text_file_flag_off_computer' : null`. Paths and folders: `shownPart(x, SHOWN_LONG_MAX)`. `const MiB = 1024 * 1024`, as the area's other files.

- [ ] **Step 1: Write the failing tests:** `'a path is shown without what could redraw the terminal, and cut at 1024 (#5378)'` — with the spec's own fs and os stand-ins, `readSendFile` of a path outside the temporary folder holding U+202E throws `not_a_file`'s or `file_not_in_tmp`'s line without U+202E; a missing path of 2000 characters throws `file_unreadable`'s line with a path of 1024 characters ending in `…`. `'SEND_USAGE says LIMITS.fileBytes (#5378)'`: `expect(SEND_USAGE).toContain('(up to 20 MB)')` and its kind is `send_usage`. Update every pin of a changed line to the new words: command.spec.ts 289, 320, 322, 360, 437, 445, 446, 463, 507, 538, 601, 644, 645, 653, 696; command.windows.spec.ts 109, 187.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/command.spec.ts src/messages/command.windows.spec.ts src/messages/keysCommand.spec.ts`.
- [ ] **Step 3: Implement** the sites as the inventory gives them.
- [ ] **Step 4: Run, expect pass** — the same specs, then `npx vitest run src/agentClient && npm run typecheck` (help.ts reads both usages).
- [ ] **Step 5: Commit** — `"harness send's own lines come from the messages table (#5378)"`.

### Task 5: keys.ts, keySend.ts, keyPress.ts, ambiguousRecipient

**Files:** Modify `cli/src/messages/keys.ts:70-102`, `keySend.ts:20,33,64,102-182`, `keyPress.ts:215,220`, `accountNames.ts` (add `ambiguousRecipient` beside `ambiguousText`), `service.ts:2235` (only the `offText` line). Test `keys.spec.ts` (core-listed), `keySend.spec.ts` (core-listed), `accountNames.spec.ts`.

**Interfaces:**
- Produces (keys.ts): `KEYS_KIND: Readonly<Record<KeysCode, MessageLineKind>>`; `keysFill<C extends KeysCode>(code: C, said: RefusalSaid<C>): Fill` (as the inventory: BAD_KEY's name is `said.key || 'That'`, TOO_OLD's `said.computer`, TOO_MANY_KEYS `count: KEYS_LIMITS.perCommand`, RATE_LIMITED `count: KEYS_LIMITS.perMinute, wait: said.retryIn ?? 60`, the rest `said.name ?? 'the teammate'`); `keysRefusal(code, said): string = lineOf(MESSAGE_LINES, KEYS_KIND[code], keysFill(code, said))` (same signature: keyPress.ts:141 and service.ts:909 keep it); `keysError(code, said): MessageError = new MessageError(KEYS_KIND[code], keysFill(code, said))`.
- Produces (accountNames.ts): `ambiguousRecipient(wanted: string, found: ReadonlyArray<{ name: string }>): MessageError` = `ambiguous_recipient` with `name: shownPart(wanted)`, `names: shownPart(list, SHOWN_LONG_MAX)` (the list built as `ambiguousText` builds it). `ambiguousText` stays until Task 13.
- `KeySendDeps.offText` goes: keySend throws `new MessageError('MESSAGES_OFF')`; service.ts:2235 loses its line.

- [ ] **Step 1: Write the failing tests:** keys.spec `'each key code is told in its table line, its code kept (#5378)'`: `for (const c of Object.keys(KEYS_KIND) as KeysCode[]) expect(codeOfKind(KEYS_KIND[c])).toBe(c)`; `'a teammate\'s name reaches a keys line without a bidi override, and cut at 200 (#5378)'`: `keysRefusal('OFFLINE', { name: 'pi‮xel' })` is `pixel's computer is offline.`; a 300-character name gives 199 characters and `…`; `keysRefusal('RATE_LIMITED', { retryIn: 23 })` is `60 keys a minute: try again in 23 s.`. accountNames.spec `'an ambiguous name is told with its candidates, each part cleaned (#5378)'`: `ambiguousRecipient('a‮pi', [{ name: 'api-1a2b' }, { name: 'api-9f3c' }])` → `{ code: 'AMBIGUOUS_RECIPIENT', message: '"api" could be api-1a2b or api-9f3c.' }`. keySend.spec: its setup drops `offText`; `MESSAGES_OFF` is still `lineOf(MESSAGE_LINES, 'MESSAGES_OFF')`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/keys.spec.ts src/messages/keySend.spec.ts src/messages/accountNames.spec.ts`.
- [ ] **Step 3: Implement.** keySend.ts:182: `const error = keysError(result.error, { … }); deps.record(entry, result, error.message); throw error`.
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/messages && npm run typecheck`.
- [ ] **Step 5: Commit** — `"harness keys' lines come from the messages table (#5378)"`.

### Task 6: sharedTabs.ts, sharedTabLines.ts

**Files:** Modify `cli/src/messages/sharedTabs.ts` (the 42 sites; `dataOf` 165-172, `call` 284-285, 459, 694), `cli/src/messages/sharedTabLines.ts:30-43` (`MOVE_LINES`, `ROSTER_LINES` go: their words are the table's variants). Test `cli/src/messages/sharedTabs.spec.ts`.

**Interfaces:** `dataOf(reply: Reply, kinds: Partial<Record<SharedTabCode, MessageLineKind>> = {})`: `BACKEND_UNAVAILABLE`; a `SHARED_TAB_LINES` code `kinds[code] ?? code`; else `new MessageError('BACKEND_REFUSED', { code })`. `MOVE_KINDS = { FORBIDDEN: 'move_forbidden', NOT_FOUND: 'move_not_found' }`, `ROSTER_KINDS = { INVALID_TAB: 'roster_invalid_tab' }`. The helpers (`unavailable`, `invalid`, …, `leave(kind)`) keep their names. 393, 957: `const code = String(refused.code); throw new MessageError(kindOfCode(code), { code })`.

- [ ] **Step 1: Write the failing test** `'a forwarded add or removal the other machine refused is told in this computer\'s words, by its code (#5378)'`: with `askMachine` answering `{ error: { code: 'NOT_SHARED', message: OUTSIDE } }`, `addHarness(…)` rejects `{ code: 'NOT_SHARED', message: 'This computer holds no such shared tab.' }`; `{ code: 'ODD', message: OUTSIDE }` → `{ code: 'ODD', message: 'That computer refused it.' }`; `{ code: 'words <b>', message: OUTSIDE }` → code `REFUSED`; the same three for `removeHarness`; `JSON.stringify` of each never holds `OUTSIDE-WORDS`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/sharedTabs.spec.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/messages && npm run typecheck`.
- [ ] **Step 5: Commit** — `"Shared tabs' lines come from the messages table; a forwarded refusal by its code (#5378)"`.

### Task 7: files.ts, fileSpool.ts, fileReceive.ts

**Files:** Modify `cli/src/messages/files.ts:81`, `fileSpool.ts:45,46,80,114,119`, `fileReceive.ts:57-59,83,115,214`. Test `fileSpool.spec.ts`, `fileReceive.spec.ts`.

**Interfaces:** `chunkRefused(kind: 'chunk_out_of_order' | 'chunk_not_whole' | 'chunk_no_transfer'): MessageError`; `spool_full { count: LIMITS.spoolBytes / MiB }`; `received_full { count: LIMITS.receivedBytes / MiB }` (`MiB` local, as fileSpool.ts has it).

- [ ] **Step 1: Write the failing test** in `fileReceive.spec.ts` `'the received folder\'s limit is told from LIMITS (#5378)'`: the full error's message is `` `This computer holds ${LIMITS.receivedBytes / (1024 * 1024)} MB of received files still waiting to be read.` `` and its `kind` is `received_full` (fails: no `kind` on the old shape).
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/fileSpool.spec.ts src/messages/fileReceive.spec.ts src/messages/files.spec.ts`.
- [ ] **Step 3: Implement** the sites as the inventory gives them.
- [ ] **Step 4: Run, expect pass** — the same specs, then `npm run typecheck`.
- [ ] **Step 5: Commit** — `"Files' lines come from the messages table (#5378)"`.

### Task 8: github.ts, tasks.ts, messagesProcess.ts

**Files:** Modify `cli/src/lib/github.ts:6,24-36`, `cli/src/messages/tasks.ts:42,43,126`, `cli/src/services/messagesProcess.ts:51,128`. Test `cli/src/messages/tasks.spec.ts:281-287`, `cli/src/services/messagesProcess.spec.ts` (core-listed; 100% coverage of messagesProcess.ts).

**Interfaces:** `ghError` returns kinds; `CORE_TOO_OLD_TEXT = lineOf(MESSAGE_LINES, 'DAEMON_TOO_OLD')` (messagesProcess.ts:117 keeps it).

- [ ] **Step 1: Write the failing test:** replace `'any other failure is GH_FAILED with the first 200 characters of stderr, cleaned'` with `'any other failure is GH_FAILED, never gh\'s own words: its exit code when it has one (#5378)'`: an exit code with stderr `` `\x1b[31m${OUTSIDE}` ``, `''` or none gives `GH_FAILED`, kind `gh_failed_exit`, `gh failed (exit {count}). Run the same gh command yourself to see why.`; no exit code (a signal, a spawn error, `undefined`) gives `GH_FAILED: gh failed. Run the same gh command yourself to see why.`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/tasks.spec.ts src/services/messagesProcess.spec.ts`.
- [ ] **Step 3: Implement** the sites (github.ts drops `cleanText` once unused).
- [ ] **Step 4: Run, expect pass** — the same specs, then `npm run typecheck`.
- [ ] **Step 5: Commit** — `"gh's failures are told in Harness's words, never gh's own (#5378)"`.

### Task 9: service.ts 1–1300, tell.ts, replyLocal.ts

**Files:** Modify `cli/src/messages/service.ts` lines 1–1300 only (the 26 sites, :621), `cli/src/messages/tell.ts:25-58`, `cli/src/messages/replyLocal.ts:25-49`. Test `cli/src/messages/service.spec.ts` (core-listed; append).

**Interfaces:** `TellRefusal = { code: 'TELL_OFF' | 'NOT_YOURS' | 'NOT_RUNNING'; kind: 'TELL_OFF' | 'tell_not_yours' | 'NOT_RUNNING' }`, `ReplyRefusal = { code: …; kind: 'REPLY_OFF' | 'NOT_RUNNING' | 'not_idle_working' | 'NOT_IDLE' }` (`code` stays: command.ts types its code lists by it); `TELL_OFF_TEXT = lineOf(MESSAGE_LINES, 'TELL_OFF')`, `REPLY_OFF_TEXT = lineOf(MESSAGE_LINES, 'REPLY_OFF')` (agentClient/commands.ts reads both); service.ts:621 `{ refused: lineOf(MESSAGE_LINES, refusal.kind) }`. `TOO_LARGE_TEXT` and `MESSAGES_OFF_TEXT` stay until Task 13 takes them out; `NOBODY_TEXT` stays for good (the roster's text, service.ts:1483).

- [ ] **Step 1: Write the failing test** `'a tell or reply refused here is told in the table\'s line by its kind, its code kept (#5378)'`: a tell to a harness not started by the asker answers `{ error: 'NOT_YOURS', detail: lineOf(MESSAGE_LINES, 'tell_not_yours') }`, a reply to a working one `{ error: 'NOT_IDLE', detail: lineOf(MESSAGE_LINES, 'not_idle_working') }`, and `tellRefusal(…)` returns `{ code: 'NOT_YOURS', kind: 'tell_not_yours' }` (fails: no `kind`).
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/service.spec.ts`.
- [ ] **Step 3: Implement** the sites, tell.ts and replyLocal.ts.
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/messages src/agentClient/commands.spec.ts && npm run typecheck`.
- [ ] **Step 5: Commit** — `"Tell, reply and the requests' lines come from the messages table (#5378)"`.

### Task 10: service.ts 1301–1760

**Files:** Modify `cli/src/messages/service.ts` lines 1301–1760 only (the 30 sites). Test `messages/service.account.spec.ts` (append), `messages/service.sharedTabs.spec.ts` (core-listed; append), `messages/service.files.spec.ts:253` (the budget pin only).

**Interfaces:** `unknownRecipient(name)` → `unknown_recipient { name: shownPart(name) }`; 1409, 1460 `throw ambiguousRecipient(…)`; 1462 `throw keysError('OTHER_ACCOUNT', { name })`; 1596 `wait: Math.ceil((at - now()) / 60_000)`; 1686 `const code = statusCode(answer.error) ?? 'REFUSED'; throw new RefusedError(kindOfCode(code), { code })`.

- [ ] **Step 1: Write the failing tests:** service.account.spec `'a name with a bidi override reaches the refusal without it, and one over 200 is cut (#5378)'`: `send` to `'ghost‮exe'` answers `detail: 'No harness named "ghostexe" in your account. harness send lists them.'`; to `'x'.repeat(300)` the detail holds `` `"${'x'.repeat(199)}…"` ``; to `'‮​'`, `No harness named "" …`. service.sharedTabs.spec `'another account\'s refusal through a shared tab is told in this computer\'s words (#5378)'`: the peer answers `{ error: 'NOT_SHARED', detail: OUTSIDE }`, then `{ error: 'ODD', detail: OUTSIDE }`; the status reasons and every answer and log line read `This computer holds no such shared tab.` and `That computer refused it.`, never `OUTSIDE-WORDS`. service.files.spec:253: `` `This harness sent 100 MB of files into this tab in 10 minutes. This file fits again in 10 min.` ``.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/service.account.spec.ts src/messages/service.sharedTabs.spec.ts src/messages/service.files.spec.ts`.
- [ ] **Step 3: Implement** the 30 sites.
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/messages && npm run typecheck`.
- [ ] **Step 5: Commit** — `"harness send's lines come from the messages table; another account's refusal by its code (#5378)"`.

### Task 11: service.ts 1761–3217, tabDelivery.ts

**Files:** Modify `cli/src/messages/service.ts` lines 1761–3217 only (the 48 sites, :1858, the comment at :2012-2014, :2622, `askMachine` :2911-2917 without `message`), `cli/src/messages/tabDelivery.ts:68-86`. Test `messages/tabDelivery.spec.ts`, `messages/service.files.spec.ts` (append).

**Interfaces:** `checkHandedOver(…): { ok: true; message: Message } | { refused: TabRefusalKind; code?: 'NOT_IN_TAB' }` with `TabRefusalKind` the eight `tab_*` kinds; `failAll(…, lineOf(MESSAGE_LINES, checked.refused))`; 2436, 2626 `new MessageError(checked.refused)`; 2285 `keysError('BAD_KEY', {})`; 2295 `keysError(result.error, { name: request.to.name, computer: machineName(self()) })`; 1858 `lineOf(MESSAGE_LINES, 'TOO_LARGE')`.

- [ ] **Step 1: Write the failing tests:** tabDelivery.spec: each `refused: expect.stringContaining(…)` becomes the kind (`'tab_sender_machine'`, …, `'tab_recipient_not_put'` with `code: 'NOT_IN_TAB'`). service.files.spec `'a final file code with no reason of its own is told in the table\'s line (#5378)'`: a peer refusing `file_begin` with `RefusedError('REFUSED', { code: 'INVALID_FILE' })` fails the status with `reason: 'That is not a file\'s name, size and SHA-256.'`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/tabDelivery.spec.ts src/messages/service.files.spec.ts`.
- [ ] **Step 3: Implement** the 48 sites, tabDelivery.ts and the readers named in Files.
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/messages && npm run typecheck`.
- [ ] **Step 5: Commit** — `"Hand-overs' and files' lines come from the messages table (#5378)"`.

### Task 12: The check's two new rules

**Files:** Modify `cli/src/lib/knownLine.check.spec.ts`: `Rule` (+`'shown-type'`, `'logged-line'`), `WHY`, `prefilter`'s words (+`'Shown'`, `'Fill'`), `walk`'s pass 1 (the type references), a new `loggedLines(sources)`, the real-tree case.

**Interfaces:**
- `shown-type`: a reference resolving (by `originOf`) to lib/knownLine.ts's `Shown` or `Fill`, as a type reference or as a name in an `extends` or `implements` clause, is allowed only where, climbing through type nodes, type elements and a function type's parameters, it ends as the type of a parameter, a variable, a class property or a function's return; anywhere else fails (a cast `as`/`<>`, `satisfies`, a type argument, a type alias, an interface, a heritage clause, a type parameter). In lib/knownLine.ts only its casts are read, and the one inside `shownPart` passes. WHY: `'Shown is made only by shownPart (lib/knownLine.ts): name Shown or Fill only to type a parameter, a variable, a property or a return, never in a cast, a type argument or a type of your own, each of which would make one of any string.'`
- `logged-line`: the rule in "The log rule". WHY: `'A messages line\'s parts are for the person\'s screen: a log names its code or kind, never .message, .detail, .fill, lineOf(…), shownLine(…) or the caught error itself.'`
- Out of reach of a syntax check, said in the rule's comment: `as any`, and `as typeof x` of a `Shown` value.

- [ ] **Step 1: Write the failing tests:**

```ts
it.each([
  ['a cast', "const s = 'x' as Shown"], ['an angle cast', "const s = <Shown>'x'"], ['a double cast', "const s = 'x' as unknown as Shown"],
  ['a cast to Fill', "const f = { name: 'x' } as Fill"], ['a cast inside a type', "const f = { name: 'x' } as Partial<Fill>"],
  ['a literal type naming it', "const f = { name: 'x' } as { name: Shown }"], ['a type argument', "const s = id<Shown>('x')"],
  ['a type alias', 'type S = Shown'], ['an interface', 'interface O extends Fill { code?: string }'], ['a member', 'interface O { name: Shown }'],
  ['a type parameter', 'function g<T extends Fill>(t: T) { return t }'], ['through a namespace', "const s = 'x' as kl.Shown"],
  ['under another name', "const s = 'x' as S2"],
])('Shown is never made outside shownPart: %s fails (#5378)', (_shape, line) => {
  const file = { path: 'area/x.ts', text: `import { type Shown, type Fill, type Shown as S2 } from '../lib/knownLine.js'\nimport * as kl from '../lib/knownLine.js'\n${line}` }
  expect(walk([file], []).findings).toEqual([{ at: 'area/x.ts:3', rule: 'shown-type' }])
})
it('Shown and Fill type a parameter, a variable, a property and a return; knownLine.ts\'s shownPart casts (#5378)', () => {
  const text = "import { shownPart, type Shown, type Fill } from '../lib/knownLine.js'\n"
    + "export const f = (name: Shown, o: Fill & { code?: string }): Fill => ({ name, ...o })\nconst v: { fill: Fill } | null = null\n"
    + "export class C { fill: Fill = {} }\nexport const g = (cb: (s: Shown) => void) => cb(shownPart('x'))"
  expect(walk([{ path: 'area/x.ts', text }], []).findings).toEqual([])
  expect(walk([{ path: 'lib/knownLine.ts', text: "declare const SHOWN: unique symbol\nexport type Shown = string & { readonly [SHOWN]: true }\nexport function shownPart(v: string): Shown { return v as Shown }" }], []).findings).toEqual([])
  // Another module's own Shown is not this one.
  expect(walk([{ path: 'area/y.ts', text: "type Shown = string\nconst s = 'x' as Shown" }], []).findings).toEqual([])
})
it.each([
  ['a message', 'catch (error) { console.log((error as Error).message) }'], ['a message in a template', 'catch (e) { console.warn(`x ${(e as Error).message}`) }'],
  ['a detail', 'deps.log(answer.detail)'], ['a fill', 'log(`${error.fill.name}`)'], ['a line', "console.log(lineOf(MESSAGE_LINES, 'NOT_SHARED'))"],
  ['a shown line', "console.log(shownLine(error, 'x').line)"], ['the error', 'catch (error) { console.error(error) }'],
  ['the error in a template', 'catch (error) { console.log(`${error}`) }'], ['the error as a string', 'catch (error) { this.log(String(error)) }'],
])('a messages line never reaches a log: %s fails (#5378)', (_shape, line) => {
  const file = { path: 'messages/x.ts', text: `import { lineOf, shownLine } from '../lib/knownLine.js'\nimport { MESSAGE_LINES } from './messageLines.js'\nfunction f(deps: any, answer: any, error: any, log: any) { try {} ${line.startsWith('catch') ? line : `finally { ${line} }`} }` }
  expect(loggedLines([file])).toEqual([{ at: 'messages/x.ts:3', rule: 'logged-line' }])
})
it('a log of a code, a kind, a number or a field of the error passes; outside the area any log passes (#5378)', () => {
  const ok = "import { errorKind, codeOrLength } from '../lib/log.js'\nfunction f(answer: any, entry: any) {\n"
    + "  try {} catch (error) { console.log(`[x] ${answer.error} · ${errorKind(error)} · ${codeOrLength((error as any)?.code)} · ${String((error as any)?.code ?? 'E')}`) }\n"
    + "  console.log(fileLog({ kind: 'refused', code: answer.error }), entry.message.id) }"
  expect(loggedLines([{ path: 'messages/x.ts', text: ok }])).toEqual([])
  expect(loggedLines([{ path: 'cli.ts', text: 'try {} catch (error) { console.error((error as Error).message) }' }])).toEqual([])
  expect(loggedLines([{ path: 'lib/y.ts', text: "import { MessageError } from '../messages/model.js'\ntry {} catch (e) { console.log(e) }" }]))
    .toEqual([{ at: 'lib/y.ts:2', rule: 'logged-line' }])
})
```

The real-tree case adds `expect(loggedLines(realTree()).map(…)).toEqual([])` beside the walk's.

- [ ] **Step 2: Run, expect fail** — `npx vitest run src/lib/knownLine.check.spec.ts`.
- [ ] **Step 3: Implement** as Interfaces.
- [ ] **Step 4: Run, expect pass** — same, plus `npm run typecheck`.
- [ ] **Step 5: Commit** — `"The known-line check: Shown is made only by shownPart, and a messages line never reaches a log (#5378)"`.

### Task 13: The fold

**Files:** Modify `cli/src/messages/model.ts` (`MessageError`), `cli/src/lib/knownLine.check.spec.ts`, `cli/src/messages/service.ts` (`TOO_LARGE_TEXT`, `MESSAGES_OFF_TEXT` go), `cli/src/messages/keyPress.ts:31` (`ID_TAKEN` goes), `cli/src/messages/accountNames.ts` (`ambiguousText` goes), `cli/e2e/agentMessages.e2e.ts:20,294`, and every spec still building `new MessageError|RefusedError|NotSentError(code, words)` (at base: agentClient/commands.spec.ts 2, command.spec.ts 3, keySend.spec.ts 20, keysCommand.spec.ts 2, service.account.spec.ts 12, service.files.spec.ts 10, service.keys.spec.ts 5, service.sharedTabs.spec.ts 8, service.spec.ts 7, sharedTabs.integration.spec.ts 2, sharedTabs.spec.ts 3, services/hachiHandOver.spec.ts 1).

**Interfaces:**
- `class MessageError extends KnownLine<MessageLineKind>` with `readonly code: string`, `readonly fill: Fill`, one constructor `(kind, { code, ...fill }: Fill & { code?: string } = {})`: `super(MESSAGE_LINES, kind, fill)`, the code as Task 2, `this.name = new.target.name` (`errorKind` logs `MessageError CODE` as before). `RefusedError` and `NotSentError` unchanged (`extends MessageError {}`).
- A spec double keeps its code: `new X('CODE')` when `CODE` is a kind, else `new X(kindOfCode('CODE'), { code: 'CODE' })`.
- The check: `FOLDED` adds `MessageError` (`../messages/model.js`), `RefusedError`, `NotSentError` (`../messages/rpc.js`); goes: `NOT_FOLDED`, `ratchet`, `Walked.constructions`, the counting branch of pass 1, `walk`'s `notFolded` parameter (every `walk(…, [])` and `walk(…, [ME])` loses it), `'unlisted-subclass'` (rule, WHY, its loop), `prefilter`'s `guardedModules` parameter (its modules start at lib/knownLine.ts), `realWalk`'s two arguments; `value-reference`'s WHY says "KnownLine and lineOf".

- [ ] **Step 1: Write the failing test:** `realWalk().knownLineClasses` equals `FOLDED`'s names (now with the three) — fails while `MessageError` extends `Error`. Convert, keeping each rule's case alive on lib/knownLine.ts's names (`const KL = { path: 'lib/knownLine.ts', text: 'export class KnownLine extends Error {}\nexport function lineOf() {}' }`):
  - the three prefilter tests: `MessageError`/messages/model.ts → `KnownLine`/lib/knownLine.ts; the fixed-point one asserts a `direct-known-line` finding at `messages/c.ts:2` instead of `constructions`;
  - 'a class not folded yet is used only by name: %s fails' → `'KnownLine is used only by name, through a namespace too: %s fails'`, the same 12 shapes on `KnownLine` and `import * as kl`;
  - the namespace through `export *`, the circle of `export *`, and the shadowing parameter (`new kl.KnownLine(T, 'a')` with `kl` a parameter: no `direct-known-line`);
  - the default export → `'a known-line class is followed through a default export'` (`export default class FooLine extends KnownLine<'a'>` and `class Bar extends F` → `knownLineClasses: ['Bar', 'FooLine']`);
  - the same-name class → a local `class KnownLine extends Error {}` and its `new` give no `direct-known-line`;
  - deleted: 'a subclass of a class not folded yet must be listed…', 'each not-yet-folded class is counted…', 'the ratchet only goes down…', 'the recorded counts are the real tree\'s'.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/lib/knownLine.check.spec.ts`.
- [ ] **Step 3: Implement**; delete the old overload, then `npm run typecheck` lists every site and double left: convert each. `grep -rn "MESSAGES_OFF_TEXT\|TOO_LARGE_TEXT\|ID_TAKEN\|ambiguousText" cli/src cli/e2e` must print nothing: the specs and the e2e read `lineOf(MESSAGE_LINES, 'MESSAGES_OFF')`.
- [ ] **Step 4: Run, expect pass** — the full verify list below.
- [ ] **Step 5: Commit** — `"MessageError, RefusedError and NotSentError are known lines; the ratchet goes (#5378)"`.

### Task 14: This computer's own daemon's lines (blocked on the leader's yes)

**Files:** Modify `cli/src/lib/knownLine.ts` (add `fillOf`), `cli/src/messages/rpc.ts` (`RpcTarget.own`, `refusalOf(payload, own)`), `cli/src/messages/service.ts:3218-3221`, `cli/src/messages/command.ts` (paneCommand's target), `cli/src/agentClient/commands.ts:1270,1390`. Test `rpc.spec.ts`, `service.spec.ts`, `command.spec.ts`; the `ask` helpers of the five service specs and `messagesProcess.spec.ts` return the answer without `kind` and `fill`.

**Interfaces:**
- `fillOf(value: unknown): Fill`: `status`, `count`, `wait` kept when integers; `name` by `shownPart(v, SHOWN_NAME_MAX)`, `names` and `path` by `shownPart(v, SHOWN_LONG_MAX)`; anything else dropped.
- `RpcTarget.own?: boolean`: this computer's own daemon; `refusalOf(payload, own)`: own, with `payload.kind` a `MESSAGE_LINES` key → `new RefusedError(payload.kind, { code, ...fillOf(payload.fill) })`; else Task 3's.
- service.ts's answer to a MessageError: `{ error, detail, ...(asker.local ? { kind: error.kind, fill: error.fill } : {}) }`.
- paneCommand's target `own: true`; agentClient's two `own: t.machineId === o.where.machineId`.

- [ ] **Step 1: Write the failing tests:** rpc.spec `'this computer\'s own daemon\'s refusal keeps its line, each part made again (#5378)'`: own, `{ error: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', fill: { name: 'bo‮b', count: '7' } }` → message `No harness named "bob" in your account. harness send lists them.`; own with `kind: 'kind_of_a_newer_daemon'` → the code's line (`REFUSED` here); not own with the same kind and fill → code only. service.spec `'only this computer\'s own clients hear a refusal\'s kind and parts (#5378)'`: a local `send` with no text answers `kind: 'send_no_text', fill: {}`; a remote request's answer has neither. command.spec: `harness send api` through a daemon answering `send_no_text` prints `Write the message: harness send <name> "text"`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/messages/rpc.spec.ts src/messages/service.spec.ts src/messages/command.spec.ts`.
- [ ] **Step 3: Implement** as Interfaces, and strip `kind` and `fill` in the specs' `ask` helpers.
- [ ] **Step 4: Run, expect pass** — the full verify list.
- [ ] **Step 5: Commit** — `"harness send hears its own computer's refusal in its own line (#5378)"`.

### Task 15: The snapshot (PR evidence, never committed)

**Files:** Create `/private/tmp/claude-501/s/594372233346/scratchpad/5378c-snapshot/snapshot.mjs` and `run.sh`, on PR 2's (`…/5378b-snapshot/`): base from `git archive` of the merge base with main, the head the worktree, the parser `TS_FROM` the head's.

**What it does, and when it fails:**
- Base sites: every `new MessageError|RefusedError|NotSentError(` outside specs, by the syntax; fails unless 195 (191, 2, 2).
- Before: a literal; a template, each `${…}` written as its slot (`LIMITS.*`, `KEYS_LIMITS.*`, a number → `{count}`; `shown(x)`, a harness's name → `{name}`; a path → `{path}`; `folderText` → `{folder}`; `read.code` → `{os code}`; `cause` → `{cause}`; `fileSizeText` → `{size}`; the clock → `{HH:MM}`); a const of the base read from its declaration; a parameter of a file-local helper (`function`, or an arrow bound to a const, as `chunkRefused`, `failed`, `leave`) traced to its callers (PR 2's `trace`); `keysRefusal(code, …)` from the base keys.ts `switch`; `ambiguousText` → `"{name}" could be {names}.`; `tooOld` → `Update Harness on {name}.`; `lineOf(lines, code)` in sharedTabs.ts from SHARED/MOVE/ROSTER_LINES; `askThePersonFirst`, `refusedLineText` and lib/unreachable.ts's three, evaluated in the head with tsx after checking lib/agentSettings.ts and lib/localJsonLimit.ts are byte-equal in base and head; `refusal.message`, `checked.refused`, `ended.message` traced to their makers; the rest, `peer: <expression>`.
- Head: each construction, and each call of `keysError`, `ambiguousRecipient`, `refusalOf`, by its kind or kinds (a literal, a conditional, a traced const or parameter, `KEYS_KIND[code]` → every key kind, `kindOfCode(code)` → `by code`); paired with the base by (file, enclosing function, order), and through a `MOVED` map for keySend.ts:102, 123, 182, service.ts:1409, 1460, 1462, 2285, 2295 and rpc.ts:110.
- After: `MESSAGE_LINES[kind]`, spreads resolved, slots kept.
- Fails unless: every base site pairs; every head kind is a table key; every variant kind is reached by a site; the words change exactly at "Words that change"'s twelve sites (and only on the branches named there).
- Writes `table.md` (`# | base file:line | head file:line | class | before | kind | after | words`) and `changed.md`; `run.sh` first runs it with the base as the head, which must fail with "has no kind".

- [ ] **Step 1:** write and run it; paste both tables into the PR body.

---

## Verify

From `cli/`, with `export PATH=$HOME/.local/node22/bin:$PATH HARNESS_TEST_WORKERS=4`:

```bash
npm run typecheck
npx vitest run src/messages src/lib/knownLine* src/lib/cleanText* src/services/messages*
npx vitest run src/lib/connectors src/lib/unreachable.spec.ts src/lib/backendLine* src/cable/deviceLine.spec.ts \
  src/services/sharedMachines.spec.ts src/services/hachiHandOver.spec.ts src/services/agentCleanup.spec.ts \
  src/agentClient/commands.spec.ts src/agentClient/daemon.spec.ts src/testing/coreSpecs.spec.ts src/architecture.spec.ts
```

The core spec list: `messages/messageLines.spec.ts` joins it (Task 2, `npx tsx scripts/gen-core-specs.ts`). Already on it and edited here: `agentClient/commands.spec.ts`, `messages/keySend.spec.ts`, `messages/keys.spec.ts`, `messages/rpc.spec.ts`, `messages/service.spec.ts`, `messages/service.sharedTabs.spec.ts`, `services/messagesProcess.spec.ts`, `services/sharedMachines.spec.ts`. `services/messagesProcess.ts` and `services/sharedMachines.ts` change under `test:core`'s 100% coverage. The final gate is `cli-core` on Node 24 (the leader's). `e2e/agentMessages.e2e.ts` changes (Task 13): the leader decides whether `test:e2e` runs.

## Leader's go (2026-12-15)

The leader approved the plan and decided the three open calls:

1. **This computer's daemon** (`rpc.ts:110`, Task 14): yes. This computer's daemon is our own code, so the CLI rebuilds
   the line from that daemon's kind and its parts. Every other computer stays code-only, and an unknown code gets the
   generic line.
2. **Slots:** yes to `{wait}`, `{names}` and `{folder}`, besides `{status}`, `{count}`, `{name}` and `{path}`.
   - Every string slot goes through the one `shownPart` maker with the caps: 200 characters for a name, 1024 for a
     path or a list.
   - `{names}` is also capped in count. It shows at most 10 names, then `…and N more`, where N is a number in the
     list's own words. One test covers 11 or more candidates.
   - `{folder}` keeps both paths in `command.ts:229` and `:251`: "Copy the file to the temporary folder ({folder})
     first; {path} is not in it." and its write-to-a-file twin. Those sites now drop no detail.
3. **The words that change:** agreed, with one change for gh. `github.ts:35` becomes "gh failed (exit {count}). Run
   the same gh command yourself to see why." `{count}` is gh's exit code. When gh has no exit code (it was killed or
   never ran), the line is "gh failed. Run the same gh command yourself to see why.", as its own kind.

Code starts after #5425 merges (Task 1, Step 0 rebases onto it).

## After Task 1 (builder's calls, 2026-12-15)

- **`{folder}`** is in `Fill` (Task 1). Each later task now carries it:
  - Task 2's slot test lists all seven slots.
  - Task 4's table and its "Words that change" rows for `command.ts:229` and `:251` keep `…temporary folder ({folder}) first; {path} is not in it.` (and its write-to-a-file twin). Those two sites drop no detail.
  - Task 14's `fillOf` maps `folder` with `SHOWN_LONG_MAX`.
- **`{names}`, Task 5:**
  - Every candidate is cleaned and capped on its own first, through `shownPart(name, 80)`.
  - The list shows at most 10 names, then `…and N more`, where N is a number.
  - The joined list is built so that it never needs `SHOWN_LONG_MAX` to cut it: 10 × 80 characters plus separators is under 1024. The `…and N more` tail therefore always survives.
  - Tests: a list of 11 or more names, and a candidate over 80 characters.
  - This replaces `AMBIGUOUS_SHOWN = 6` and its `or N more`.

## Review round notes (Tasks 3-13)

What the built tasks changed from the plan above, which now says what was built:

- **Task 4:** `command.ts:229` and `:251` keep `{folder}` and `{path}`, their `_unnamed` twins keep `{path}`: no detail dropped.
- **Task 8:** gh's line is the leader's, with `gh_failed_exit {count}` (gh's exit code) as a kind of its own; the table has
  204 kinds (with `own_refused`, `MESSAGES_UNAVAILABLE` and `SERVICE_UNAVAILABLE`, the second review's).
- **Task 12:** the check also fails a `satisfies`, an instantiation expression, an interface method's parameter and a
  class's `implements` naming `Shown` or `Fill`, and logs of `error['message']`, `error.message.slice(…)` and a
  destructured `{ message }`. So `rpc.ts`'s `LineOptions` alias went; it spells `Fill & { code?: string }`.
- **Task 13:**
  - `prefilter` keeps its `names` (FOLDED's): a file holding a subclass of `MessageError`, such as `rpc.ts`, names no
    other guarded word.
  - `NOT_FROM_ASKER` stays: `service.ts` reads it for two hand-over failures, not for an old shape.
  - The `--json` codes test reads `MESSAGE_LINES` alone. Its regex over the folder counted 19, under its floor of 20,
    and found no code the table does not hold but `FILE_EXPIRED`, a recipient's status code.
  - Also gone: a missing file's OS code (`command.ts`, `hostReadFile.ts`), the host's `reader_old` cause, and the gh test
    stub's `stderr`. No line read any of them.
- **Review round 3 (fix review):**
  - `tabReason` says another account's code in `HANDED_LATER`'s line, any other code in `REFUSED`'s with ` It is handed
    over again later.`; every result ends in one full stop ("Words that change").
  - `RefusedError.own` records the trust `refusalOf` gave (its honoured `own`), and `lineByCode(error, lines)` reads it:
    a target marked own but reached by relay is told by its code in the command's line.
  - `checkHandedOver`'s coded refusal is typed `{ refused: 'tab_recipient_not_put'; code: 'NOT_IN_TAB' }`.
  - The log rule also takes a logger called straight: `logger(…)`, `<x>.logger(…)`.
