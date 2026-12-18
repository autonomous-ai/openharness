# In a Harness pane, a launch screen rings Needs you before the conversation binds (#5650)

## What and why

A Claude Code or Codex that Harness starts in a pane can stop at a screen before its conversation binds: update, model
migration, sign-in, Codex's daemon mismatch, the trust and bypass warnings, Windows sandbox setup. The agent waits on
the person, and the dial stays quiet. The pane is read for a dialog only while a turn runs, or for a short window after
a turn ends or after an attach (#5326, #5479), and a fresh launch has neither. `harness show` and `ps` already say
"needs you" for these screens because they read the pane when asked. Since #5644, the same screens ring outside a pane,
so a Harness pane is worse than the person's own terminal. Ken's goal: the dial rings whenever an agent waits on the
person.

Goal: from its launch until its conversation binds, a pane is read on the watcher's existing path. A screen the engine's
reader names as a dialog then rings Needs you on the dial, the window and the phone, the same as a dialog in a turn. It
closes when the dialog goes.

Not in scope: answering these screens (nothing is typed), a screen drawn more than the attach window (10 s) after the
bind with no turn open, and new readers. The readers are #5622's, #5640's (PR #5647) and #5623's (PR #5649).

## How it works today (main 23aa11995c)

- **The watcher** (`cli/src/lib/questionController.ts`, loaded by the core):
  - Every read uses one shared clock, `POLL_MS` 1.5 s (`:823`). The clock is a `setInterval` that runs only while some
    key is watched (`watch`, `:1208`, `:1218`). `QUESTION_ENGINES`/`pollsQuestions` (`:883`) filters which engines it
    reads.
  - A turn is read from start to end: `start` (`:1025`), called from `core/turns/funnel.ts:170`.
  - After a turn ends, `linger(…, 'turn')` (`:1058`, from `funnel.ts:196`) opens a window of `AFTER_TURN_READS`: 7 reads
    in 10 s (`:839-840`).
  - After an attach, `linger(…, 'attach')` (`core/transcripts/attach.ts:714`) opens the same window through
    `readAgain`/`openWindow` (`:1065`, `:1069`).
  - A question still open when its window ends is read slowly: every 30 s for at most 30 min (`SLOW_READ_MS`,
    `KEPT_READ_MS`, `:845-848`; `slowRead`, `:1482`).
  - A window with no client to tell ends unread after 10 min (`NO_CLIENT_MS`, `:851`, `tick` `:1498`). The next
    client gets one window (`clientCame`, `:1399`).
  - The watcher is keyed by session id, and the frames by `agentIdFor` (`core/main.ts:1943`, which falls back to the
    id it is given). `registry.resolve` takes an agent id or a session id (`lib/registry.ts:2990`).
- **A dialog in a pane rings:** the watcher's read returns `PaneAsk.dialog` (`core/engines/screens.ts:33-37`).
  - `dialogShown` (`questionController.ts:1642`) keys the dialog by `dialogRequestId(key, kind)` (`:237`). It calls
    `onDialog` (`core/questions.ts:156-171`), which sends `commander_question` with `dialog` to the dial, the window
    and the phone.
  - The devices turn that into `needs.pane(…, 'dialog')` (`services/devices.ts:2700`, `cable/needs.ts:197`). A request
    id already held answers `same` (no ring); a new one replaces it and rings.
- **The launch screens #5644 reads outside a pane** (`cable/hosts/dialogLook.ts`, devices process, not the core):
  - At most 8 reads and 16 tty reads a look, and each look is capped at 20 s (`:54-58`). At most 64 records (`:60`).
  - Back-off `BACK_OFF_MIN = [1, 2, 4, 8, 16, 30]` minutes while no dialog shows, the last step repeated (`:65`). There
    is no cap: a process is read every 30 min while it runs.
  - While a dialog shows, the process is read at every look (60 s). Two reads with no dialog close its row (`:69`).
- **Where an engine names a launch screen** (`engines/`, never the core):
  - Claude Code: `engines/claude/screen.ts:112-124` (trust, sign_in, bypass, …).
  - Codex: `engines/codex/screen.ts:44-47` (trust, update, model, sign_in).
  - Both pass through `personDialogOf` (`engines/kit/screen.ts:14-19`, `:37`).
  - Codex's daemon mismatch and Windows sandbox setup are named only in PR #5649 (`daemon`, `sandbox`;
    `waitingScreens/codex.ts:80-81` on main still says `open: '#5623'`).
- **"The conversation binds"** means the row's `sessionId` and `boundAt` are set from the engine's own hook, or from a
  scan's discovery.
  - A pane Harness opens starts unbound: `sessionId: ''`, `boundAt: null`, `launch: {state: 'starting'}`
    (`lib/registry.ts:1945-1951`, from `core/agents/create.ts:410-460`).
  - A resume keeps its session id, but its `boundAt` is null until a hook arrives (`registry.ts:2013-2026`).
  - `registry.register` sets `boundAt` (`registry.ts:2420`). The core learns of the bind in `handleRegistered`
    (`core/agents/bind.ts:318`), which attaches (`:433`) and so opens the attach window (`attach.ts:714`).
  - Claude Code sends SessionStart only after its launch screens. Codex runs SessionStart lazily, in its first turn
    (codex-rs `hook_runtime.rs`; `e2e/harness/fakeEngine.mjs:99-102`), so a Codex pane stays unbound until its first
    prompt, unless the scan's discovery binds it first: the fake Codex, even with `lazySessionStart`, is bound by
    discovery (`[discovery] bound codex session … via tmux`) about 2 s after its session starts. Its launch screens are
    drawn before that, so they are read unbound.
- **`harness show` and `ps`** read the pane when asked: `captureTerminal(…, 80)` plus `readScreen`, and
  `reading.dialog` when the activity is `needs_input` (`core/agents/close.ts:91-97`, `lib/closeAgentService.ts:75`,
  `agentClient/commands.ts:517-528`, `:796`).
- **A hooked wait** is a hook saying the engine waits: `onWait` (`core/turns/turnHooks.ts:330`) leads to
  `awaitDialog` (`questionController.ts:1229`), and the watcher reads the pane at its next poll. A hook always comes
  with a bound session. #5644 never reads an agent with a hook (its design doc, "Open for the leader" 1).
- **`beforeConversation` (#5647)** is set in `engines/kit/screen.ts` `assembleScreen`, and only beside a dialog in
  `BEFORE_CONVERSATION` = trust, bypass, api_key, org_settings, renderer. `worker/screenProtocol.ts` checks it. The core
  reads it only to close or delete an unused chat (`close.ts` `showsBeforeConversation`, `main.ts` `atFolderTrust`).

## Approaches and the pick

- **A. A launch read in the watcher (picked).**
  - `agentHere` (`main.ts:1108`) already sees every create, fork, resume, restore and scan. For a row that is not bound
    yet, it asks the watcher to read the pane from launch, under the key the watcher would use anyway:
    `sessionId || agentId`.
  - A launch starts with the watcher's own window, then follows #5644's back-off on one shared timer, with a 60 min cap.
  - At the bind, the read ends. If a dialog is open, its key hands over to the session's key, so the dialog keeps one
    request id and one ring.
  - The rings go to the dial, the window and the phone, through the path a turn's dialog takes.
- **B. As A, but a bind closes the open dialog and the attach window announces it again.** This drops the hand-over.
  But a dialog still drawn at the bind (Claude Code's renderer offer, a Codex screen drawn around its first prompt)
  gets a new request id. `needs.pane` then rings it a second time, and the window beeps again. Rejected: one wait, one
  ring.
- **C. A component outside the core, like #5644's look.** The devices follow agents and read unbound panes through the
  core's API.
  - It leaves the core alone, but it rings only the dial, not the window or the phone.
  - It adds a second path for pane dialogs next to the core's, and screen text would cross a process boundary.
  - The PM put this in the core's question path. Rejected.
- Also rejected:
  - **Ending the read when the composer shows.** Codex's sandbox and daemon screens can come after it.
  - **Counting the back-off in 1.5 s polls, as `slowRead` does.** That is about 2,400 clock wakeups an hour per
    unbound pane, against about 6.

## Design

All of it is in the watcher (`lib/questionController.ts`) and its wiring (`core/questions.ts`, one call in
`core/main.ts`). There is no change in `engines/`.

1. **Start.** `QuestionWatcher.readLaunch(session)` is called from `agentHere`. It does nothing unless all of these
   hold:
   - `boundAt === null`;
   - `active !== false`;
   - `pollsQuestions(engine)`: the existing list of the 13 engines whose pane the watcher reads (`QUESTION_ENGINES`).
     So all 13 are launch-read, not only Claude Code and Codex. That is right for the core: it adds no per-engine
     list, and an engine whose reader names no dialog before its bind costs the reads below and rings nothing;
   - no launch read is recorded for this agent's launch (`agentId` + `registeredAt` + `primaryRuntimeKey`).

   It records `{ key, launch, step: 0, startedAt }` in `launches`, keyed by agent id, with at most
   `LAUNCHES_MAX = 256`. A scan's look at the same launch starts nothing new, whether the read is going, capped or
   bound. Then it calls `openWindow(key)`: 7 reads on the shared clock, as an attach gets.
2. **Read.** A launch read is a normal `tick`: the same capture (60 lines), reader, `dialogShown`/`noteGone`,
   `hasDevice` pause and `NO_CLIENT` end. Any dialog the reader names rings through `onDialog`, with its kind as a code.
   The core names no kind.
3. **Back-off.** When a launch key's window ends with no question open, it is unwatched as today.
   - The launch then gets `dueAt = now + BACK_OFF_MIN[step] min`, and `step` goes up.
   - One `setTimeout` (unref'd), shared by all launches, is armed for the earliest `dueAt`. When it fires, it opens a
     one-read window for each launch that is due.
   - No 1.5 s clock runs between reads.
   - A due read with no client to tell reads nothing and opens no window: its key waits in `unread`, and the next
     client that comes gives it one window (`clientCame`), after which the back-off goes on. Opened, the window's
     `NO_CLIENT` end would have run the 1.5 s clock for 10 min for each such read.
   - `BACK_OFF_MIN` moves here from `cable/hosts/dialogLook.ts:65`, and `dialogLook.ts` imports it: one definition.
4. **A dialog shows.** It is held as a kept question is today: read every 30 s for at most 30 min (`slowRead`). Two
   misses close it (`onQuestionGone`), and the back-off starts again at step 0, as #5644 does.
5. **Stop.** A launch is read once, up to its cap. Only its row going ends it early.
   - **Cap:** no launch read begins on a clock 60 min (`LAUNCH_READ_MS`) after `startedAt`, on any path. The check sits
     in `tick`, where every read begins:
     - a window opened by a client coming (`clientCame`), a device joining (`reset`) or an answer (`noteAnswered`);
     - a dialog's slow reads;
     - a due read.

     Such a window costs one 1.5 s tick, once: the key is then neither `unread` nor `kept`, so nothing opens it again.
     `backOff` also checks the cap, so no step past it is scheduled. Past the cap, a dialog the read holds is still told
     to every client that attaches: the cable dial and a window by `openQuestionFrames`, the phones by
     `reannounceRemote`, and a device that joins through the backend (a Wi-Fi device) by `reset`, which tells it again
     from what is held, under the id it rang with. A `reset` also caps a read past its cap that no tick has seen yet.
   - **One read a join past the cap** (`readPastCap`, leader's decision on review finding N2). With nothing reading it,
     a held screen's close was never seen: Codex's update screen skipped in the pane with no prompt yet kept Needs you
     on until the bind or the row went. So a dialog or question held past the cap gets one read, on the normal path
     (the shared clock's tick, the capture and the engine's reader), when a client comes (`clientCame`), a device joins
     (`reset`) or an answer goes in (`noteAnswered`):
     - only while the launch holds something (`lastId` under its key); with nothing held, a join reads nothing;
     - one read a join: a one-read window, which ends at the next tick, unwatched and never kept for slow reads, so no
       clock or timer is left. A read that finds no client to tell is dropped, not left waiting in `unread`;
     - still drawn: nothing changes, and it is not rung again (a `reset` told it already, and the read finds it as held);
     - gone: it closes through `noteGone` on that one read. The two-miss rule is there so a capture taken mid-repaint
       closes nothing, with the next read to confirm it; past the cap no next read comes, and one miss left unconfirmed
       would keep Needs you on, the bug itself. A misread close is set right at the next join, whose read finds the
       screen and rings it again under the same id;
     - an answered question still drawn after its one read closes at the window's end, as an answered one does today.

     The bind hands the dialog over, or its row going closes it. The record stays as `cap`.
   - **Bind:** the read ends at the bind. The record stays as `bound` while its agent runs, so if the same launch is
     unbound later (`confirmSessionUnbound`, a steal, a lost transcript), nothing starts again.
     - The first `watch(sessionId)` of an agent that has a launch key under its agent id hands that key over before any
       read. The attach the bind runs does that watch (`attach.ts:714`).
     - A due launch read whose row is bound hands over the same way and reads nothing.
     - A resume's key is already its session id: nothing moves, and the launch record ends.
     - A capped read hands over what it holds too, with no second line.
   - **A Stop** (`core/turns/cancel.ts` → `stop(sid)`) of a resumed pane not bound yet is not its row going. The read
     goes on at its next back-off step and keeps its own `startedAt`. A fresh pane's Stop is `stop('')`, which touches
     no launch.
   - **Gone:** the record goes, logged `gone` if it was still reading, when:
     - the row is not found or not active at a tick, a `stop` or a due read;
     - its agent ends (`core/main.ts` `agentEnded` → `agentGone`), whether the read is going, capped or bound.

     No record outlives its agent.
   - **Replaced** by its agent's next launch, a restart, or **evicted** as the oldest past `LAUNCHES_MAX`: the read
     ends with its own line.
   - **A core restart** starts a fresh read, capped again. The records lived in the old core's memory, and so did what
     it had told every client. Restarts are rare, and each read is still bounded.
6. **Hand-over** (`rekey(from, to)`, inside the watcher):
   - It moves that key's held state: `last`, `lastId`, `lastWords`, `misses`, `shown`, `kept`, `answered`. The old key
     is unwatched, which drops its `slow`: the attach's window under the session key reads it from there.
   - While the moved dialog is held, its id stays the launch key's (`idKey`, cleared with `lastId`). The next read under
     the session key finds the same fingerprint, but a read that misses once (a repaint) or a device that joins
     (`reset`) clears it, and the id made then from the session key was a new one: it closed the first and rang again.
     An approval moved this way keeps its id too (`heldRequestId`): its whole body must be the one rung under the
     launch key. So a device joining gives no second ring, and an answer to that id is checked against it. An approval
     still never keeps an id once its body changes.
   - **Ids stay keyed by the watcher's key, not the agent id.** Keying every dialog and question id by the agent id
     would remove `idKey`, but it is not smaller. The answer check's owners (`AskQuestionController`, session keys) would
     change with it, and so would every existing id. Each dialog open across the upgrade would then ring again on the
     dial, the window and the phone.
   - Through a new dep `onRekey(from, to)`, `core/questions.ts` moves its `openQuestions`, `askedRemotely` and `pending`
     entries. It tells the recaps `answered` under the agent id and `asked` under the session, so the session's first
     turn is not told done while the moved dialog waits (`lib/agentNotifications.ts`).
   - No frame is sent. The dialog's close goes out under the same request id and agent id.
7. **Never a hooked wait.** A launch read needs `boundAt === null`, and every hook binds. So a pane whose engine has sent
   any hook, a wait among them, is never launch-read. What happens after the bind is unchanged.
8. **Measures.** Each launch read ends with one log line: `[question] <sid> launch read ended ·
   bound|cap|gone|replaced|evicted · reads=<n>`. It carries no screen text and no kind. Rings are already counted by
   kind (`usage.needsDialog`, devices). No counter by outcome is added:
   - the core's one product counter, `CoreApi.count`, takes a fixed vocabulary (`lib/productUsageContract.ts`). That
     vocabulary is the backend's contract and has no question or read measure;
   - the dial's usage counts rings, in the devices process, not the core's reads.

## Bounds and idle cost

Derived now. "Read" means one 60-line capture plus one reader call; the worker caps a capture at 256 KB, and a usual
screen is about 12 KB.

| Pane | Today | With this |
|---|---|---|
| Bound and idle, from its bind | 7 reads (attach window), then 0 | the same, 0 more |
| Unbound, no dialog | 0 reads | 7 in the first 10.5 s, then at +1, +3, +7, +15, +31 min: **12 reads**, then 0 (cap 60 min) |
| Unbound, at a dialog | 0 reads, no ring | the window, then one read per 30 s for ≤30 min (≤60), and none on a clock past 60 min from its launch; then one read for each client that comes, device that joins or answer that goes in, until the bind |
| Unbound, no client from its launch | 0 | no read. The window's 1.5 s clock runs for `NO_CLIENT_MS` (10 min, 400 ticks), as an attach's window with no client does today; then nothing. A client that comes within the cap gets one window; one past it, none, or one read if a dialog is held |
| Unbound, no client at a due read | 0 | no read and no clock: the key waits for a client, which gets one window within the cap, none past it |
| Clock wakeups, unbound | 0 | 23 in its first hour (measured on fake timers): the window's 8 ticks, 2 ticks for each of the 5 due reads (the read, then its window's end), and 5 timeouts; none between reads, none after. Panes launched together share them: 10 cost the same 23 |
| Memory | none | ≤256 launch records (agent id, key, launch, step, two times), one per agent running here: a record stays, ended, while its agent runs, and goes with it |

- A Codex pane left idle without a prompt is the common unbound case, because it binds at its first prompt. It costs 12
  reads in its first hour and 0 after.
- At 10x (100 panes launched at once): 700 reads in the first 10 s. That is the same as 100 attaches today, and the
  tmux backend already batches one tick's captures. After that, ≤100 reads spread over an hour.
- Bound panes: no reads, no wakeups.

**Measurement plan.** Before is main; after is the branch head.

1. **Counts** (unit, fake timers): the reads per launch for each row of the table, asserted exactly.
2. **Per-read cost and idle CPU** (`e2e/perf.e2e.ts` with `corePerf.cjs`, `HARNESS_E2E_PERF_READERS=1`, Mac Studio):
   - **Unbound window:** 10 fake Codex panes held unbound with no screen (`startDelayMs` past the 3 min, as discovery
     binds a drawn fake Codex in about 2 s), a window attached. Core and `engine-codex` CPU-ms, event-loop delay p99
     over the first 15 s, then to 3 min; the read count from the log line at the bind.
   - **Bound idle:** 10 bound idle panes over 5 min. Expected: no change.
3. The PR gives each pane: reads in the first hour and after, CPU-ms per read (median of the 70), and CPU-ms per
   unbound pane-hour (12 × per read), beside main's. The target is the daemon at rest at ≤1% of one core.

**Measured** (Mac Studio, 10 fake Codex panes, base main then head, the first 15 s and to 3 min):
- Blank panes and panes at Codex's update screen, each with a window attached and with no client (a tool connection
  only). In all four, the core's CPU differs from main's by -225 to +174 ms over 165 s (≤0.1% of one core). That is
  inside the run-to-run noise of main alone (6,851 to 7,589 ms). The event-loop p99 is 12.4-12.8 ms in both.
- With no client, nothing is read: `engine-codex` never starts. The window's clock costs 400 ticks over 10 min, shared
  by every pane in it, and does not show in the core's CPU.
- Per read in `engine-codex`: ≤6.3 ms at a launch screen (317 ms for about 50 slow reads), ≤31 ms for a blank pane
  (its process start included).
- So a pane at a launch screen costs ≤0.43 s of reader CPU (67 reads) in its first hour, and a blank one ≤0.4 s (12
  reads). Neither costs anything after.

## Design (docs/feature-design-rules.md)

1. **Growth.** Nothing goes to disk. The only new state in memory is `launches` (≤256, oldest dropped first; a dropped
   record can at most restart a capped read at the next scan, still bounded).

   | Event | Record |
   |---|---|
   | Created | the first look at an unbound row |
   | Updated | each read, each back-off step |
   | Ended, kept while its agent runs | bind (`bound`) or cap (`cap`) |
   | Deleted | while it reads: its row gone at a read, a stop or a due read. Reading or ended (`cap`, `bound`): its agent ends (`agentEnded`), its agent's next launch (`replaced`), past 256 (`evicted`), `stopAll`, or the core's restart (rebuilt at the restore's look). A stop skips an ended record, so a `cap` or `bound` one goes only by those |

   The question state moved by a hand-over keeps its existing lifecycle.
2. **Concurrency.** There is one writer: the watcher, on the core's event loop. A read that races a bind is dropped
   twice over: the hand-over's `unwatch` cancels it, and `questionCaptureGeneration` holds `sessionId`. A test holds a
   capture across the bind and fails with both guards removed. The hand-over runs synchronously in `watch`, before any
   tick of the new key.
3. **Read cost.** See Bounds. Only the fixed kind code is sent, never screen bytes. A test asserts the read counts and
   the 60-line capture.
4. **Scale.** See Bounds. The first warning is the core's event-loop delay in the perf phase.
5. **Compatibility.**
   - Nothing new goes on the wire: the same `commander_question`/`_close` with `dialog`, which every client takes since
     #5479.
   - Before the bind, the frame's `dbSessionId` is the agent id, as a cloud agent's question already is
     (`core/agents/cloud.ts`). Every reader of these frames keys by `agentId` first: the dial and the devices
     (`cable/cableHost.ts` `toDialQuestion`, which needs `agentId`), the desktop and the phone (`app_state.dart`
     `_eventAgentId`: `agentId`, and `dbSessionId` only when it is missing). The relay seals with `dbSessionId` in the
     AAD (`lib/e2ee/core.ts`), the same value it is opened with.
6. **Migration and rollback.** None. A rolled-back core reads no unbound pane, as today.
7. **Audience.**
   - The capture never leaves the tick that reads it. Clients get only the kind, and the copy each client writes for it.
   - The frames go where a turn's dialog goes: this computer's dial and windows, and the owner's phone sealed (the
     existing paths).
   - Text on screen that someone else shapes (the folder, a repo's MCP names) is matched only by the engine's reader,
     after the worker's size check.
8. **Identity.** The core reads its own pane through `captureTerminal`, as today. No login or account is touched.
9. **Failure.**
   - A failed capture breaks the run of misses and is tried at the next step.
   - If the reader is down (`ENGINE_UNAVAILABLE`), nothing rings, as today.
   - A misread rings a row that taps to the pane and clears after two misses.
   - A missed screen: no ring, as today.
10. **Platforms.** It runs wherever the watcher already reads panes: macOS, Linux and Windows, through the same
    `captureTerminal`. See Platforms.

## Core review points

- **No kind name, engine name or per-engine list is added.**
  - It rings whatever `PaneAsk.dialog` the engine's reader returns.
  - The only engine filter is the existing `pollsQuestions`.
  - `beforeConversation` is not read: the stop is the bind, which is engine-neutral. See Open questions, 1.
- **No new file in the core's process.** `architecture.coreFiles.txt` is unchanged. `BACK_OFF_MIN` moves into a file
  the core already loads, and the import points from the component (devices) to the core, not the other way.
- **Timers:** one new `setTimeout` for all launches. There is no new `setInterval`, and the shared clock runs only for
  the window and for due reads, for one tick when a window opens past the cap, and for two ticks (the read and its
  window's end) for a join's one read of a dialog held past the cap.
- **Bounds:**
  - `LAUNCHES_MAX` 256;
  - `LAUNCH_READ_MS` 60 min;
  - ≤12 reads per launch without a dialog;
  - the existing slow-read bounds with one, and past the cap one read per join (a client, a device or an answer) while
    a dialog is held: no clock, and none with nothing held.
- **The hand-over:** one dialog, one request id, one ring across the bind. A close always goes out under the id it was
  opened with.
- **Reads only Harness's own registered panes.** Nothing is typed, and the text is not kept.

The core changes:
- `lib/questionController.ts`:
  - `QuestionWatcher.readLaunch` (new);
  - the launch schedule and its timer (new, private);
  - `rekey` (new, private);
  - `watch` (hand-over on the first watch of a session key);
  - `tick` (the cap; the end of a launch window leads to the back-off; a bound due read hands over; a join's one read
    past the cap, whose miss closes at once and whose window's end keeps nothing);
  - `readPastCap` (new, private), called from `clientCame` (so `reset` too) and `noteAnswered`;
  - `stop` (a launch ends only when its row is gone; else it goes on at its next step);
  - `agentGone` (new: its agent ended, its record goes);
  - `heldRequestId` (an approval rung before the bind keeps its id while its body is the same);
  - `stopAll` (clears launches);
  - `BACK_OFF_MIN`, `LAUNCH_READ_MS`, `LAUNCHES_MAX` (exported constants).
- `core/questions.ts`: `createQuestions` (the `onRekey` dep, which moves its three maps and tells the recaps).
- `core/main.ts`: `agentHere` (also calls `questionWatcher.readLaunch`) and `agentEnded` (also calls
  `questionWatcher.agentGone`).

The component change, outside the core: `cable/hosts/dialogLook.ts` imports `BACK_OFF_MIN`, with no re-export.

## Tests

Red first, at the layer where the behaviour lives:

- **`lib/questionController.launch.spec.ts`** (new, fake timers, fake capture, the engines' own readers on their
  fixtures: Claude Code's trust screen, Codex's update screen):
  1. An unbound row at a dialog, with no turn and no attach, calls `onDialog` once. Red on main: zero reads.
  2. With no dialog: 7 reads, then reads at +1/+3/+7/+15/+31 min, 12 in all, none past 60 min. No interval runs
     between reads.
  3. A bind with a dialog open moves it to the session key: no second `onDialog`, and the later close has the same
     request id.
  4. A bind with no dialog: zero reads after it.
  5. A resume (key = session id) ends its launch read at the bind with nothing moved.
  6. A hook-bound row is never launch-read: `boundAt` set gives zero reads.
  7. With no client, no reads are spent. A client that comes gets one window.
  8. A scan's repeated look starts no second read for the same launch, after the cap too. A new launch (restart) does
     start one.
  9. A gone row drops its record. Past `LAUNCHES_MAX`, the oldest is dropped.
  10. A dialog that closes restarts the back-off at step 0.
  11. Past its cap, no read begins on a clock: a client that comes hours on (from the first window or a due read with
      no client), or a dialog drawn late, whose slow reads stop at the cap. A capped read holding a dialog still hands
      it over at the bind. A dialog held past the cap gets one read a join (N2): its screen gone, a client's coming
      closes it once; still there, a device's join reads it once, tells it again under the same id and rings nothing
      new; many joins, one read each and no clock left; two joins before the read, one read; a read with no client to
      tell is dropped; an answer past the cap reads its own pane once and sees its close; nothing held, no read.
  12. Once a launch: a Stop on a resumed pane not bound yet goes on to its cap with no restart. A bind then an unbind
      starts nothing. `agentGone` drops the record, whether it is reading, capped or bound.
  13. Each part of the hand-over: the turn end's read of a moved dialog (`idKey`); `rekey` moving `misses`, `kept`,
      `shown`, `answered` and `lastWords`; `rekey`'s `unread.delete`; the `idKey` cleanups at a close and a stop; a
      read in flight at the bind. Each test fails with its part removed.
  14. An approval rung before the bind keeps its id when a device joins after it, and `heldRequestId` accepts it.
      Another approval is never taken for it.
  15. A replaced or evicted launch read logs its end.
  16. Since #5649 merged: Codex 0.178.0's daemon mismatch (100x30, 60x20) and Windows sandbox setup (both from-source
      screens) ring before the bind, through the same generic path. These passed at once, with no change to the watcher.
- **`core/questions.spec.ts`:** `onRekey` moves `openQuestions`, `askedRemotely` and `pending`. `openQuestionFrames`,
  `monitorActivity` and `forgetGone` see the session key after it. The recaps hear `answered` under the agent id and
  `asked` under the session, once.
- **`cable/hosts/dialogLook.spec.ts`:** unchanged but its import, which names `lib/questionController.js`.
- **New `e2e/paneLaunchScreens.e2e.ts`** (isolated daemon, fake engine, fake dial, `LocalClient`):
  - The ring is waited for up to 90 s: a screen drawn after the 10.5 s window (a slow engine start) is read at the
    back-off's +1 min step. With the fakes started 15 s late, both rang 74 s after the create.
  - Fake Claude with `trustPrompt`: before any SessionStart, the window gets `commander_question` with `dialog: 'trust'`
    and no screen words. The fake dial rings once. Answering in the pane binds it. The row closes. There is no second
    ring, and no launch read after the bind (log line `ended · bound`).
  - Fake Codex with `updateAvailable`: the update rings before the bind. Skipped in the pane, its session starts and
    binds (discovery), and the dialog closes once under its id; a turn after rings nothing. (With `lazySessionStart` the
    fake binds by discovery too, so "goes on unbound" cannot be shown with it.)
  - Real engines, on Mac Studio in throwaway homes against a local backend:
    - Claude Code 2.1.351 at its trust screen in a Harness pane rings and clears.
    - Codex 0.178.0's update and model screens ring, where #5649's rig reaches them.
- **Full CLI e2e on the final head:** `npm run test:e2e` (Mac Studio). Local gate: `npm run test:core` (from
  `scripts/local-checks.py --list`).

## Platforms

- **macOS and Linux:** the tmux backend. The unit tests and the e2e run on both through PR CI and Mac Studio.
- **Windows:** the same watcher, through Windows' pane backend `captureTerminal`.
  - Windows sandbox setup is a Codex screen that shows only on Windows, and its reader is #5649's, which uses a
    fixture built from source (`windows-sandbox-0.178.0-from-source.txt`).
  - Test 1: the e2e's fake-engine case runs on the Windows test machine (Dell over SSH, or the UTM VM through
    Leader01). A fake Codex that draws that fixture at launch proves capture, read and ring on Windows' backend. This
    needs a test-only fakeEngine directive that draws a named fixture before SessionStart.
  - Test 2: a real Codex 0.178 on that machine, with a throwaway `CODEX_HOME` and a fake key, if it reaches the
    sandbox screen. If it doesn't, the PR reports it as not run.

## Open questions for the leader

1. **`beforeConversation` is not needed.**
   - The issue's screens update, model, sign-in, daemon and sandbox are outside its set. The set means "no conversation
     to keep", which the close and the delete act on, so widening it would change them.
   - The design rings any dialog the reader names and stops at the bind, so #5647 is a merge-order dependency only
     (both touch `lib/questionController.ts`).
   - Agree?
2. **Daemon mismatch and Windows sandbox setup are read only in PR #5649** (open). Land this after #5649, or land first
   and let those two ring once #5649 merges?
3. **The Windows real-Codex check:** is the fake-engine run on Windows enough if a real Codex 0.178 doesn't reach the
   sandbox screen with a throwaway home?
