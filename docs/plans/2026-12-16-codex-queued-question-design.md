# Needs you for a Codex question queued while it works (#5520)

Issue: #5520 (approved by the PM as Ken proposes, option A). Builder: Builder07, tab 8d84c1; the leader (ken-leader01)
stands in for the user. Base: main `b5e99692f4`, branch `feat/5520-codex-queued-question`. It builds on #5479
(PR #5513, not yet merged: the question watcher's `readPane`, `PaneAsk` and the `dial_needs_dialog_<kind>` measure) and
starts after that merges. The leader's answers are binding: on the issue, Q1 (a), Q2 (a), approach A, the builder's calls
on typing and the core's part as a generic flag; on this spec (2026-12-16), the phone's and Desktop's answer paths, the
versions, closing the view after an answer, the quiet next ring, questions answered on the computer, and the hook's
reviewed record.

## Intent

Codex can ask a question without stopping its turn (`request_user_input_async`). It keeps working, and the pane shows
the question queued under the working line:

```
• Working (8s • esc to interrupt)
• Queued follow-up inputs
  ? 1 question
    ⇧← to answer
```

Harness shows nothing for it today. The composer reads as ready, no Needs you row opens, and the dial does not ring.
The question waits unseen while the turn runs, and then it is gone: Codex drops it when the turn ends. **Ken's rule:**
this is a need. It gets a Needs you row and a ring, as a stopping Codex question does, and the person answers it from
anywhere, the dial and the phone included.

## What the spike measured

Codex 0.175.0 in a throwaway `CODEX_HOME`, with a fake key and a local stub of the Responses API on 127.0.0.1
(`cli/evals/dial-skill/lib/codexStub.ts`). No login, nothing beyond localhost. Captures are at 80x24 and 100x30.

- **Hooks.** PreToolUse and PostToolUse both fire for `request_user_input_async`. PostToolUse carries
  `tool_input.questions[{title, options}]`, `tool_response` `{"accepted":true}` (a JSON string), `tool_use_id` (the
  call id) and `turn_id`. PreToolUse fires before Codex validates the input.
- **Rollout.** A `function_call` named `request_user_input_async`, then `{"accepted":true}` under the same `call_id`.
  The answer reaches the rollout only at the next model request, as a user message wrapped in
  `<send_user_message_question_reply>`, with `questionItemId = ["request_user_input_async","<call id>",<index>]`. One
  call can carry several questions. Each is `{title, options: string[]}`, with no header and no id.
- **Queued.** `Queued follow-up inputs`, then `? N question(s)`, then `<key> to answer`. The key is ⇧← by default. It is
  a binding Codex lets the person remap, and the hint draws the bound key: remapped to ⌥↑ it reads `⌥↑ to answer`
  (`remapped-queued-0.175.0-100x30.txt`). Codex refuses an ambiguous keymap at start. Two questions from one call and
  two from two calls look the same: `? 2 questions`. About 10 s after it queues one, Codex counts down on the line for
  20 s (`? 1 question · 20s` to `· 1s`), then draws it plain again: the question still waits, and nothing is sent or
  dropped. Opening the view stops the count (0.175.0, 0.177.4 and 0.178.0, `countdown-*` captures).
- **Opened.** The key opens the question's own view. It shows the title and the numbered options, plus an `N. Other`
  that Codex always adds. With several questions it shows `k of N`, oldest first. The footer reads
  `enter submit   ⌃] skip   ⇧→ main prompt`. The opened view takes the composer's place.
  - A digit of one of the question's own options selects it and submits at once.
  - Esc only closes the view. In the composer, though, Esc interrupts the turn.
- **Answered.** The answer waits as `Messages to be submitted after next tool call`, with `↳ > <title>` and the chosen
  option under it. With two questions from one call, answering one puts its `↳ > <title>` in that block, and Codex leaves
  its view open on the other with the `⇧→ main prompt` footer (`answered-two-in-one-call-q2-0.175.0-100x30.txt`, then
  `answered-two-in-one-call-both-0.175.0-100x30.txt` once both are answered).
- **Draft.** With text in the composer, the key still opens the question. The draft is hidden while the view is open
  and comes back intact after the answer, so a digit never lands in it.
- **Queued message.** With a message queued, the block shows only that message and `⇧← edit last queued message`, and
  the same key edits the message instead. The question line does not come back after the message is edited away.
- **It lives only within its turn.** It vanishes from the pane, with no record anywhere, if the turn ends or is
  interrupted, the person skips it (`⌃]`), or the person sends or queues any message.
- **Not measured.** A real model may call the tool nested inside code mode (the spike ran with `code_mode_host = false`).

## Goals

1. While a Codex question is queued, the agent shows Needs you with the question's own text and options, as a stopping
   question does. The phone and the Desktop show it, `harness show` and `harness ps` say needs-input, and the dial rings
   once for that agent.
2. The person answers it from the dial, the phone or the Desktop, each by its own path. The dial's answer goes to the
   core's drive. The phone answers with its own keys in its terminal (`mobile/lib/terminal/question_pane.dart`,
   `parseQueuedQuestions`), and the Desktop answers a local agent in its terminal, as both do today. The drive types
   only behind the queued line's own hint, and only into a view it opened itself. If anything does not match, nothing
   more is typed, and the dial says to answer on the computer.
3. The row closes when the question is answered from anywhere or leaves the pane, never on a guess.
4. With several queued, the oldest unanswered one is shown first. The next is shown when that one is answered.
5. One measure: a ring count by kind, `dial_needs_question_queued`.

## Non-goals

- No change to Codex's flags, defaults or keymap. The one Codex config change is the hook matcher entry (Decision 9).
- Codex's added "Other" is not offered away from the computer. No voice or typed answer goes into it.
- No message hold for a queued question. A message Harness types into the composer drops the question, as the person's
  own message does. The row then closes as the block leaves.
- No answer read from the rollout. The reply lands there only at the next model request, too late to close a row.
- Stopping questions, permission prompts and #5479's dialogs keep their paths, words and measures.
- No firmware change. No new Desktop UI, so the design doc and its gallery do not change.
- No new answer path on the phone or the Desktop. They gain only the row and the ring, and keep answering in the agent's
  terminal.
- Codex versions without the tool, versions whose pane the Codex reader does not match, and sessions whose hooks Codex
  does not trust: unchanged, nothing shows.

## Anti-goals

- A key typed into anything but the question it opened: not into a draft, a queued message, the composer, or another
  question.
- Esc, ever. If the view closed under it, Esc in the composer would interrupt the turn.
- A row from PreToolUse. It fires before Codex validates the input, so it could open a row for a call Codex then refuses.
- Anything Codex-specific in the core's question path: no tool name, hint text or key binding in `core/` or the watcher.
- A row or ring per question. The leader's Q1 (a) replaced the issue's proposal: one row per agent.
- The question's words in a log, a measure or an error.

## Constraints

The PM's terms, in substance:

- **The keys never land in the wrong place.** An answer opens the question only when the pane shows the queued line. It
  acts only on the question it opened, and it never types over the person's own draft in the composer. If any of that
  does not hold, the row stays and says so, and nothing is typed.
- **Questions are core.** If the needs or questions path in `cli/src/core/` changes, the PR carries an independent core
  review and the cli-core receipt on its head. Reading the Codex pane and its hook stays in `cli/src/engines/codex/`
  and the hook server.
- **The hook matcher change is the only Codex config change**, and the PR shows its matcher entry.
- **Old Codex versions:** where `request_user_input_async` does not exist, nothing changes. A spec covers it.
- **Ships in the next CLI** after it merges.

The PO's note (via Ken, 2026-12-16): open the row on PostToolUse, not PreToolUse. With several open, show the oldest
unanswered first. The repo's rules also hold: protect the core (`cli/AGENTS.md`), a Design section for the measure
(`docs/feature-design-rules.md`), and names per `docs/naming-system.md`.

## Approaches

- **A. The hook opens a real question; the pane confirms it and closes it (chosen).** Codex's PostToolUse for
  `request_user_input_async` goes to the hook server, bounded as Claude Code's question hook is. The watcher announces
  the oldest unanswered question on the existing question path, as an ordinary question with a generic `queued` flag,
  and only while the pane shows the queued block. The phone, the Desktop, the dial and `harness ps` already show a
  question's row. The dial answers through the core's drive. The phone and the Desktop keep answering in the agent's
  terminal. The pane, which must be read anyway to type safely, is the one truth for open and closed. The core gains no
  listener and no record kind: one flag on the question path, and one drive.
- **B. The rollout opens it.** The live rollout reader sees the call and `{"accepted":true}` and sends the core a new
  event. Its gain: no hook, so it works with hooks untrusted. Rejected: it means more core (a new worker event and its
  listener), and the rollout cannot close the row in time, since the reply lands only at the next model request. The
  pane would still have to close it.
- **C. A #5479-style dialog row** (`Answer on the computer`, no text, no Reply). Smallest. Ruled out: it drops option
  A's answering from anywhere and the question's own words, which Ken chose.

Reusing Agent Messages' PostToolUse hook was also ruled out. It is a component's own command, and the question path must
not depend on a component that can be switched off.

## Decisions

These are the leader's binding answers, plus the detail the code forced.

1. **Option A: answered from anywhere.** Each client keeps the answer path it has today, and gains only the row and the
   ring.
   - **The dial** answers by `question_response`, with the same requestId check and the same result as a stopping
     question. The core's drive (Decision 5) serves it, and any other client that answers by `question_response`.
   - **The phone** answers by its own keys in its terminal. Its `parseQueuedQuestions`
     (`mobile/lib/terminal/question_pane.dart`) already reads the queued hint and the opened view, footer included.
   - **The Desktop** answers a local agent in its terminal, where the person presses the keys.
   - **No two paths act on the same question unchecked.** The phone's key path and the core's drive each check the
     queued line and the title before a key. Whichever comes second finds the question answered or the view not its own,
     and types nothing. On the core's side, the drive also holds the terminal for its whole answer.
2. **Opening.** The row opens on Codex's PostToolUse for `request_user_input_async`, never on PreToolUse, which fires
   before Codex validates the input. PostToolUse proves the call was accepted (`tool_response` `{"accepted":true}`).
   - `hook/notify.mjs` sends it to `/api/hook/question` as `{engine: 'codex', sessionId, callId, questions}` plus the
     fields that say who sent it. Each question becomes `{question: title, options}`, folded, masked and bounded as
     `askedQuestions` shapes Claude Code's. Past a bound, nothing is sent, never a cut text. A call whose response is
     not accepted sends nothing.
   - `hookServer.ts` takes `engine: 'codex'` on that route only with a `callId` (one line of bounded text) and the same
     `HOOK_QUESTION_BOUNDS`. It refuses anything else and names each refusal without the words. It hands the questions
     to the watcher as queued questions of that call, in order, after its session's admission, as Claude's are.
   - Hook arrives, pane not drawn yet: nothing is announced until the pane shows the queued block. Pane drawn, no hook
     (untrusted, failed, past a bound): nothing is announced.
3. **One row per agent.** The row shows the oldest unanswered question, in call order and then in the call's own order.
   The next appears when that one is answered. One ring for that agent: this replaces the issue's one row per question.
   It keeps the single question slot the core (`openQuestions`) and the devices (`Needs.panes`, `questionsOpen`) already
   hold per agent.
   - **The next question comes quiet.** When a queued question is answered and the next one of the same agent takes the
     row in the same turn, the row changes in place with no second ring. The devices keep the row's first ring for a
     queued question that follows a queued one of that agent in that turn. A queued question after the turn's row
     closed for another reason (the block left, a stopping question took the slot and went) rings as a new row.
   - A queued question's id comes from its session, call id and index. It is stable while the question waits, so a
     device that joins sees it re-announced under the same id and the dial does not ring again.
   - A stopping question or a #5479 dialog that comes up in the same pane takes the slot, as a question replaces a
     question today. The queued one is shown again once the slot is free and the block still shows.
4. **Options.** Only the question's own options go to the dial, the phone and the Desktop. Codex's added "Other" is
   answered on the computer. The question carries no `canText`, so the dial offers no free text or voice answer for it.
5. **When it types (the core's drive).** An answer by `question_response` for a queued question takes a drive of its
   own in the question controller. The answer is first checked as today: the id it carries is the one the watcher
   holds, and the value is exactly one of the question's own options. Then, holding the terminal for the whole answer
   (`acquireTerminalControl`, `forAnswer`), with the watcher paused (`isDriving`):
   1. One capture. It types only if the pane shows the queued line with its own `<key> to answer` hint, not
      `edit last queued message`. Otherwise nothing is typed. An opened view it did not open (the person's, or one left
      by any other path) is not the queued line, so nothing is typed.
   2. It presses that hint's key, as the hint draws it.
   3. Capture. The opened view's title must be this question's. Otherwise it closes the view it just opened (step 6's
      key and check) and types nothing else.
   4. It presses the option's digit, its place among the question's own options. That selects and submits at once, so
      no Enter follows. Other's number is never pressed.
   5. Capture. Success is a sign the answer went in, judged against the view read before the digit: its title once more
      among those waiting as `↳ > <title>` in the `Messages to be submitted after next tool call` block and those Codex
      sent to the model at once as `↪ Re: <title>` (0.174.0 on Windows), the two counted together, so two calls asking
      the same thing work and an earlier answer of that title moving from waiting to sent is not this one; or the view
      moved on to another question with its count fallen. The view closing is no sign: it closes too when Codex drops
      the answer (the turn ends or is interrupted, a skip, Esc or a message).
   6. If Codex left its view open on another question (measured with two from one call), it presses that view's footer's
      own `main prompt` key, read from the footer as the hint's key is, never Esc. It then checks that the queued line
      is back. The answer is in either way: the row closes. The next question is shown, and an answer to it starts again
      from step 1 at the queued line, so the drive only ever acts on a view it opened itself.

   Any mismatch types nothing more, and the dial says to answer on the computer: the answer's result is a refusal whose
   detail says so. The drive never sends Esc. After the digit, a pane that shows no such sign within two more reads is
   the stopping drive's `STUCK`: nothing is claimed, and the row still closes once the block leaves. A view that does
   not close on the main-prompt key is left as it is and logged by code; the next answer then finds no queued line and
   types nothing.
   - **A draft in the composer does not block.** It was measured to stay intact while the view is open and after.
   - **A queued message does block.** Its hint (`edit last queued message`) is not the question's, and the same key would
     edit the message.
   - **The key is one Harness can name.** The hint's key is read from the pane by the Codex reader and handed to the core
     as a logical key name. Shift+Left joins the terminal key table (`lib/terminalKeys.ts`, `terminalTypes.ts`) and the
     question control protocol's closed key list, for both terminal backends. So does Shift+Right, the footer's default
     `main prompt` key. A hint or footer whose key the table cannot name (a remap) is read as "no key", and nothing is
     typed. The question control protocol takes the open and close steps only with a key from that list.
6. **Closing.** The row closes on any one of these:
   - the queued block leaves the pane, with the two-tick confirmation (`GONE_TICKS`), as any question closes. The
     block counts as present while either the queued line or the opened view shows. The `Messages to be submitted…`
     block alone does not count;
   - the drive succeeds;
   - the turn ends (`linger('turn')`, the end of its watch) and no turn starts in the same batch: the row closes as that
     batch ends, with no read, and the window the pane is read on for after the end (#5326) says none of it. A turn
     cancelled, or the agent removed (`stop`), closes it at once: Codex drops what it queued as its turn is interrupted.
     The daemon's turn is not the question's. Codex 0.175.0 running a command sends an answer back at once, between tool
     calls, and the daemon reads its turn ending and the next starting in one batch while Codex still holds the call's
     next question. A turn that starts in that batch takes the row on, and the pane decides by the rules above. The hold
     ends with the batch, a microtask, because the recaps decide the turn's done notice 1.5 s after its end and a
     question still open then holds it back. The watcher says the row again as a turn takes it over, in the batch,
     before the recaps tell that start. The devices keep a queued row through a turn's start, here or from another
     computer, only when it was said again since its turn last started (the same, or the next in its place): the watcher
     then sends its close or the next question in its place, which keeps the row and its ring (Decision 3). A row not
     said again was left by a close that never came (a daemon restart, a close lost on the fleet's lane) and closes at
     that start, so it outlives one turn at most. A stopping question or a dialog in the slot is read at the turn's end
     as any question is (#5326), and queued questions whose block never showed go at once.

   **Answered or skipped on the computer** (or from the phone) while others stay queued: that question drops from the
   row when its title shows under `Messages to be submitted…`, or when it leaves the opened view. The block still shows,
   so the row stays and shows the next one, quiet, as after the drive.

   The question lives only within its turn. If the turn ends or is interrupted, the person skips it, or the person sends
   or queues a message, Codex drops it, so the row closes too. When the block leaves, all of that session's queued
   questions go with it.
7. **The core's part.** A generic "queued question" flag on the existing question path, and nothing Codex-specific. It
   needs an independent core review and the cli-core receipt (`npm run test:core`) on the PR head.
   - `engines/facets/screen.ts`: the screen reading gains a generic queued-question part, read by the watcher with
     `PaneAsk`. It says whether the queued line shows and with which logical key, whether an opened view shows with its
     title and its `main prompt` key, which titles wait as submitted (`submitted`), and which the pane shows sent to the
     model at once this turn (`sent`, the newest 16 at most). `engines/worker/screenProtocol.ts` checks each field's
     type and bound, and the keys against the closed list. `SCREEN_VERSION` stays at 1: the core and its
     readers are one build.
   - `lib/questionController.ts`: the watcher keeps each session's queued questions from the hook, bounded. It announces
     the oldest while the reading shows the block, closes on the rules above, and holds the id a queued answer is
     checked against. The controller gains the drive in Decision 5.
   - `core/questions.ts`: `onQuestion` passes the flag into the payload as `queued: true`. It still shows the agent as
     waiting for an answer, remembers the request and tells the recaps. It does not set `pending` (no AskUserQuestion to
     hold a message behind).
   - `hookServer.ts` and one wiring line in `core/main.ts`, beside `onHookQuestion`.
   - No new file joins the core's process. If one must, it is a line of `architecture.coreFiles.txt` with its reason.
8. **Reading Codex stays in Codex's code.** `engines/codex/screen.ts` (the engine worker) reads the queued line and its
   hint, the opened view (its title, `k of N`, rows, and the footer's `main prompt` key) and the submitted block. It
   reads `sent` strictly, as the captures draw it: a `↪ Re: <title>` line with a blank line right under it (one with a
   line under it, as a wrapped title would be, is not read), only up from the working line to the prompt that started
   the turn or the last steer, the newest 16 kept (`QUEUED_SENT`), each title folded and masked as the hook shapes it,
   and none once the working line is gone. A title past the core's bound reads as no block. The hint's key is drawn
   `⇧←` on macOS and `shift+←` elsewhere, and both are read. The opened view is told apart from a
   stopping question by its footer, so it is never announced as one. Its footer's `enter submit` also matches the shared
   question parser's anchor, which the first red test settles. `engines/codex/hookContract.ts` and `hook/notify.mjs`
   hold the hook. Nothing else learns the tool's name.
9. **The hook matcher entry is the only Codex config change.** `hookContract.ts` gains
   `{ event: 'PostToolUse', matcher: 'request_user_input_async' }` among `events`, beside Agent Messages' own
   PostToolUse. Codex hashes the matcher, so `PostToolUse` joins `reviewed.matcherEvents`. Harness then records the
   entry as reviewed in Codex's `config.toml`, as it does for each of its hooks. That reviewed record counts as part of
   the one matcher change (the leader's answer). The PR body shows both: the entry as written to `hooks.json`, and the
   reviewed line it gets.
10. **Old Codex.** A version without the tool never sends that PostToolUse, and its pane never draws the block, so
    nothing changes. A spec covers it: an older session, its hooks installed with the new entry, a pane with only a
    queued message, and no queued question announced.
11. **Hooks untrusted:** nothing shows, as today. **Code mode:** if a real model calls the tool nested inside code mode
    and no PostToolUse comes, nothing shows. That case is unmeasured.
12. **Clients.** It is a question's row to every client.
    - The devices: `cableQuestionFor` carries `queued`. The row is a pane question's (`Needs.pane`). The dial rings once
      for the agent's row, as a pane question rings. A next question that takes its place after an answer, in the same
      turn, keeps that ring (Decision 3). The dial's answer goes to the core's drive.
    - The phone and the Desktop gain the row and the ring (the Needs you dot and alert), from the frame they already
      read. They answer in the agent's terminal, as today (Decision 1). Older ones ignore `queued`.
    - `harness show` and `harness ps` say needs-input while the row is open.
13. **Measure.** `DIAL_NEEDS_QUESTION_KINDS = ['queued']`, so `dial_needs_question_queued`, is counted in
    `services/devices.ts` when `Needs.pane` answers `rang` for a queued question and a dial that says `needs` is
    attached. Details are in the Design section.
14. **Versions.** It works where the Codex reader matches a capture, and fails closed elsewhere: no row, as today, and
    nothing typed. The PR names the versions it was checked on. `NEWEST_VERIFIED_CODEX` is 0.174.0. The fixtures are:
    - Codex 0.175.0, captured in the spike, on macOS;
    - Codex 0.174.0, captured on the stub in a throwaway home (a plan task);
    - one Windows capture on the stub on the Windows VM, since ConPTY draws the pane differently. The builder asks the
      leader for a window on the VM.

### Words

| Where | Words | Note |
|---|---|---|
| The row | The question's own title, masked and cut as a pane question's row is | As a stopping question's. |
| A refused answer, on the dial | `Not sent. Answer on the computer.` | The dial's existing line (`HELD_LINES.question`). |
| A refused answer, its result detail | `Answer it on the computer.` | The `question_response_result` detail. |
| Log lines | `[question] <sid> asking the user · queued question <n> chars · req=<id>`; the drive's outcome by a fixed code | Never the words. |

## Design (docs/feature-design-rules.md)

Reviewed revision: ______ · Reviewer: the leader. The PR adds a measure and exposes a new question kind to every client.

1. **Growth.** One new in-memory record: a session's queued questions, kept by the watcher. Nothing is stored on disk
   but the day's counts.

   | Event | What happens |
   |---|---|
   | Created | PostToolUse for the tool, through the hook server: the call's questions appended in order |
   | Updated | Never: a question's words do not change. The same call id posted again is ignored, so a hook that arrives twice adds them once |
   | Announced | The oldest unanswered one, while the reading shows the block |
   | Answered by the drive | Removed; the next is announced, quiet |
   | Answered or skipped elsewhere | Removed when its title shows under `Messages to be submitted…` or leaves the opened view; the next is announced, quiet |
   | Finished | The block leaves (two misses), or the turn ends (`linger('turn')`) and no turn starts in the same batch: all of the session's go as the batch ends. A turn that starts in it takes them on, and the pane decides. At a turn's start, those whose block was never seen go too: they came from a hook held past their own turn's end |
   | Lost | No hook came: nothing is announced, nothing is kept |
   | Agent gone | `forgetGone` and `stop`, as for every question; `stop` for a turn cancelled too, at once |
   | Daemon restart | Lost with the process: the hook is not sent again, so those questions show nothing (Risks). A row the old core left open closes at the agent's next turn start: the new core does not say it again (Decision 6) |
   | Rejoined | `reset`: re-announced under the same id, no ring |
   | Recreated under the same key | A new call id is a new question; the same call id is ignored |

   Bounds: at most `HOOK_QUESTION_BOUNDS.questions` per call, at most 16 per session (past it the newest is dropped and
   logged, since the oldest goes first), and at most 64 sessions (`HOOK_SESSIONS_MAX`, oldest out). `openQuestions`,
   `Needs.panes` and `questionsOpen` keep one entry per agent, as today. `dial-usage.json` gains one name per day,
   inside its 35 days and 128 KiB.
2. **Concurrency.** Everything runs on one event loop.
   - The drive holds the terminal for the whole answer, and the watcher pauses meanwhile, so no message is typed between
     its keys and no half-driven view is re-announced.
   - A second answer while one is driven is `ANSWER_BUSY`. An answer after the drive succeeded names an id no longer
     held: `STALE_QUESTION`, nothing typed. So a command that arrives twice does its work once.
   - A hook that lands during a drive only appends.
   - The phone's key path and the core's drive share no lock: the phone types from another process, through the
     terminal. Each checks the queued line and the title before a key, so whichever comes second finds the question
     answered or the view not its own, and types nothing. The drive opens only from the queued line and acts only on a
     view it opened, so a view the phone opened is never the drive's. The person's own keys on the computer are checked
     the same way.
   - One ring per agent's row is kept by the stable id, `Needs.pane`'s same-request check and `NeedsDial`'s `told`
     record. The quiet next question is kept by the devices' rule in Decision 3.
3. **Read cost.** No new capture in the core. The queued reading rides the watcher's read every 1.5 s, only while a
   turn is open and someone can answer. A drive takes at most eight captures: one before the open key, one after it
   and up to two re-reads, one after the digit and up to two re-reads (a read can land before the repaint), and one
   after the main-prompt key. It takes at most three keys: open, digit, and main prompt when Codex leaves its view
   open. The hook body is at most `HOOK_QUESTION_BOUNDS.bodyBytes` (48 KiB). The frame is a question's: at most 2,000
   units of question and 8 options.
   Removals reach readers by `commander_question_close` and `commander_questions_open`, as today. A unit test asserts
   the per-session bound and the body bound.
4. **Scale.** At 10x (about 160 live agents) the watcher's cost per session is unchanged, and each session's list is
   bounded. The dial shows 8 rows per frame, as today. The first number to warn is the watcher's tick time, already
   measured in `e2e/perf.e2e.ts`. No new hot path.
5. **Compatibility.** Every reader of `commander_question`, from a search of the code:
   - `core/questions.ts`, `core/agents/cloud.ts`: shared `openQuestions`. A cloud agent never has a queued question.
   - `core/toolWatches.ts`, `agentClient/daemon.ts`: wake by `requestId`, then `inspect` says needs-input.
   - `lib/e2ee/manager.ts`: sealed as before.
   - `cable/cableHost.ts`, `services/devices.ts`: carry `queued` and count the ring. An older CLI's devices have no
     queued question to see.
   - `lib/autonomous-device/service.ts` (the Wi-Fi device) and `device/deviceFleet.ts`: a question to them. An answer
     they send by `question_response` goes through the same drive.
   - Desktop `app_state.dart` through `PendingQuestion.fromPayload`, and `mobile/lib/state/app_state.dart`: an unknown
     field is ignored, and they show the row, the Needs you dot and the alert as for any question. Both answer in the
     agent's terminal, as today. The phone's `parseQueuedQuestions` reads the queued hint and the opened view by their
     words, not their keys, so a new or an old phone answers the same way.
   - The hook and the daemon ship together. During an update, a new hook posting to an older daemon is refused as
     invalid (one log line, nothing shows), and a new daemon with an older `hooks.json` gets no PostToolUse (nothing
     shows) until the hooks are reinstalled.
   - Codex: the new entry is recorded as reviewed. A Codex that hashes it differently asks the person to review it, as
     it does for any changed Harness hook.
   - `tui/` is unmaintained.
6. **Migration and rollback.**
   - No data migration. The backend deploys first, with the metric name in its byte-identical copy. The CLI ships in the
     next release after merge. The Desktop and the phone need no release.
   - A rolled-back CLI drops `dial_needs_question_queued` from `dial-usage.json` (`knownCounts`), so a day's counts not
     yet sent are lost. The hook entry it leaves in `hooks.json` posts to a route that refuses it: nothing shows, as
     before this change.
   - A rolled-back backend counts the name as an unknown metric.
   - Checked against no production data: none is read or written.
7. **Audience.**
   - The question's words come from the model, so they are outside text: data, never instructions. They are masked for
     secrets in the hook, bounded in the hook server, and shown only as a question's words are.
   - The frame is sealed for the web like every `commander_question`. It reaches only the owner's apps, plus a guest's
     for the guest's own harness (gateway `broadcast`).
   - Logs carry lengths, ids and fixed codes, never words. The measure carries the kind only. The fixtures are the
     stub's own questions, with paths shown as `<tmp>`.
   - The words stay on the agent's pane and in its rollout, as Codex wrote them.
8. **Identity.** The dial's answer is typed into the agent's own pane by the core, as a stopping question's answer is.
   The phone and the Desktop type into the agent's terminal as the person, as today. A guest with Can control answers
   as the owner does on the terminal, and only on the guest's own harness. No login is used.
9. **Failure.**
   - The hook fails, is untrusted, or passes a bound: no row. The pane still shows the question.
   - The reader fails, or does not match this Codex version's pane: no reading, so no announce. An open row is not
     closed on a failed capture.
   - The drive refuses (no queued line, a queued message, a key Harness cannot name, a wrong title, no submitted block):
     the dial says "Not sent. Answer on the computer.", the row stays, and the log names the reason by code.
   - The main-prompt key does not close a view Codex left open: the answer is in and the row moves on. The view stays
     for the person, and the next answer from the dial types nothing until the queued line is back.
   - Nobody can answer (no window, dial or app): the watcher is paused (`hasDevice`), as for questions.
   - Daemon restart mid-question: no row for those questions until a new call comes (Risks). The row left open closes
     at the agent's next turn start.
   - The turn ends with the row open: it closes as the batch ends unless a turn starts in it, and then the pane decides
     (Decision 6). The devices wait for the watcher's close, or the next question in its place.
10. **Platforms.** macOS, Windows and Linux.
    - The reader reads both hint spellings (`⇧←`, `shift+←`, and the same for `⇧→`). Shift+Left and Shift+Right are
      sent the same way by both terminal backends, and the pty host already reads modifier names (`term/src/keys.rs`).
      The builder checks it sends `ESC [1;2D` and `ESC [1;2C`.
    - The hooks run through Codex's own runner, PowerShell on Windows, as every Codex hook does.
    - Windows: ConPTY draws the pane differently, so a Windows capture on the stub, on the Windows VM, joins the
      fixtures (Decision 14). Linux is covered by the macOS captures' reading and the `shift+←` spelling.
    - The dial check is on macOS.

### The measure

- **Name.** `DIAL_NEEDS_QUESTION_KINDS = ['queued'] as const` in `cli/src/lib/dialUsageContract.ts`, with one
  `dial_needs_question_<kind>` per kind in `DIAL_DEVICE_METRICS`, next to `dial_needs_dialog_<kind>`. One count, no
  flag, no identifier: no agent, session, call id, words or engine version. A list, so a later kind is one entry.
- **Counted** in `services/devices.ts` when `Needs.pane` answers `rang` for a frame with `queued` and
  `cable.wantsNeeds()`. A re-announce (`same`), a quiet row and the next question that keeps the agent's ring count
  nothing. The Desktop and the phone are not counted.
- **Backend copy.** `backend/src/types/dialUsage.ts` stays byte-identical to the CLI's file (`cmp` in the PR, and the
  existing equality spec). `docs/product-measurement.md` gains the name.
- **Order.** The backend ships in the same PR and releases before the CLI. The PR body says so.

## Left to the builder

- Exact names of the reading's fields, the flag, the id format and the drive's reason codes, within the decisions.
- The detection regexes for the queued line, the opened view, its footer and the submitted block. They must be anchored
  to the block under the working line and pass every capture in Verification, the negative ones included.
- Whether the title check also compares the opened view's rows (the question's options plus one more) and `1 of N`.
  Both only add safety.
- The wait between keys, as the stopping drive's `STEP_MS` and `TEXT_MS`, never a fixed sleep in a test.
- How the hook route is held behind its session's other hooks (`waits.hold`), as Claude's question post is.
- Moving the composer's `status_and_queued_messages` snapshot case beside the new fixtures if it helps. Its reading
  stays `ready`.
- Comments say why and name #5520. Running `npx tsx scripts/gen-core-specs.ts` if a core spec's imports change.

## Verification

Each layer gets a red-then-green test, at the layer where the behavior lives.

- **Fixtures.** The spike's real captures become fixtures in `cli/src/engines/codex/__fixtures__/`, named
  `async-question-<state>-<version>-<cols>x<rows>.txt`, with a README line for each set: the Codex version, the
  platform, throwaway home, local stub, no login.
  - 0.175.0 (macOS, the spike): queued (one, two in one call, two calls), opened (one, `1 of 2`, `2 of 2`, Other
    highlighted), answered (one; one of two, with the view left open on the other; both), released, interrupted, turn
    ended, draft (queued, opened, answered), queued message (with the question, edited, cleared), a remapped open key
    (`⌥↑ to answer`) and a remapped skip key.
  - 0.174.0 (macOS, on the stub, a plan task): at least queued, opened, answered one of two with the view left open, and
    back at the queued line after the main-prompt key.
  - Windows (on the stub, on the Windows VM, in a window the leader gives): the same four states.
  - Matching hook payloads (PostToolUse, PreToolUse) and rollout lines come from the same runs.
- **Reader (engine worker).** Every capture reads as expected, on each version and platform. The opened view is never a
  stopping question. The queued-message hint is never a question's. Both hint spellings are read, and the footer's
  `main prompt` key with them. A key Harness cannot name reads as none. A pane drawn in a way no capture shows reads as
  no block (fails closed). Today's readings (`composerState`, `takeover`, `questionPane`) do not change on any capture.
- **Hook.** `hook/notify.mjs`: PostToolUse for the tool posts the shaped, masked, bounded body. PreToolUse, another
  tool, an unaccepted response and a body past its bound post nothing. `hookServer.ts`: the route takes `engine: 'codex'`
  only with a `callId` and in bounds, and refuses everything else without the words.
- **Hook contract.** The matcher entry is installed and up to date. Its reviewed hash matches Codex 0.175.0's own
  `hooks/list`, as `engines/kit/hookReview.spec.ts` checks the others.
- **Watcher (core).** It announces only with both the hook and the block. The oldest goes first, and the next comes
  after the drive succeeds. A question drops when its title shows under `Messages to be submitted…` or leaves the
  opened view, and the next is announced. The id is stable across `reset`. It closes on two misses, as the batch of
  a turn's end with no turn started ends (the turn is still told done), at once on a `stop`, and on drive success. A turn that takes the row
  over says it again at once. All of a session's questions go when the block leaves. A stopping question takes the slot. The bounds
  hold. Old Codex, and a pane no capture matches, announce nothing.
- **Drive (core).** It types nothing unless the queued line with its own hint shows: with no block, with a queued
  message, with a view already open (the person's, or the phone's), with a key Harness cannot name, or with a stale id.
  Its keys are only the hint's key, the digit, and the footer's main-prompt key, never Esc and never Enter.
  - A wrong title: it closes the view it opened with the main-prompt key and types nothing else.
  - Success is its own title once more under `Messages to be submitted…` or sent at once, or the view moved on with its
    count fallen. With none of them it is `STUCK`, also on the turn-ended, steer and interrupted captures, where the
    view closed with the answer dropped.
  - On the capture with two questions from one call: after the first answer it presses the main-prompt key, checks the
    queued line is back, and answers the second only from the queued line, through a fresh open and title check.
  - A draft does not block.
- **Devices.** One ring per agent's row. The next queued question of that agent in the same turn comes quiet, also after
  a turn's end and the next's start in one batch, and from another computer too. A turn's start closes a stopping
  question's row, and a queued one's not said again since its turn last started (a lost close), here and from another
  computer: the next then rings as a new row. The count
  fires on `rang` with `queued`, and not on `same`, on a quiet row, or on the quiet next question. `queued` rides
  `cableQuestionFor`.
- **Desktop.** A Flutter test that clicks through as a person does: a queued question's frame gives the agent its row,
  its Needs you dot and alert, and a click opens the agent's terminal, where the question is answered. It does not
  click an answer button: the Desktop has none for it.
- **Phone.** A Dart test runs the existing `parseQueuedQuestions` over the 0.175.0, 0.174.0 and Windows captures. If
  one does not read, that is reported to the leader before anything in `mobile/` changes.
- **e2e.** On the fake engine, drawing the real captures and posting the real hook payloads: one ring, oldest first, the
  next after an answer and quiet, and no key sent while the queued line is absent.
- **Real Codex, with the leader's go.** Codex 0.175.0 against the local stub in a throwaway home, no login, as the spike
  ran, with this branch's daemon. Answer from the dial path, and check each case above on the real pane, two questions
  from one call included.
- **Round dial on the team's test Mac.** The Codex agent there runs against the local stub in a throwaway home, never the
  machine's Codex login. The dial rings once, shows the question's own options, answers, and the row closes.
- **Gates.** `npm run test:core` on macOS (the cli-core receipt on the PR head), the backend's tests, and the core
  review.
- **The final report** (the leader's ask, before ready to merge) shows that the question rings once, oldest first, and
  that nothing is typed unless the queued line shows. That means the ring log and the keys sent, from the real Codex run
  and the dial check.

## Risks

- **A remapped open key.** The hint draws the bound key (`⌥↑ to answer` in `remapped-queued-0.175.0-100x30.txt`). The
  reader takes the key from the hint, and one Harness cannot name reads as none and types nothing. A remap to a key
  Harness can name but the hint draws differently would also type nothing.
- **Code mode.** If a real model nests the call in code mode and no PostToolUse comes, nothing shows (unmeasured).
- **A question skipped on the computer that leaves no trace.** It drops when it leaves the opened view. If it was
  skipped while the watcher never read that view, the row can show it until the block changes. The title check keeps
  the drive from typing, and the dial says to answer on the computer.
- **The main-prompt key is remappable** like the open key. A remap Harness cannot name leaves Codex's view open after a
  good answer, or after a wrong title. The person's draft is safe but hidden until they close the view, and the next
  dial answer types nothing until the queued line is back.
- **Two paths at once.** The phone and the dial answering the same question within the same second: each checks before
  each key, so the second types nothing. A key already sent by one cannot be taken back. The window is one key's
  repaint, and the check after the digit tells which answer landed.
- **Versions not captured** (newer than 0.175.0, older than 0.174.0): the reader may not match, so no row, as today.
- **Messages Harness types** into the composer (a teammate's, the phone's) drop the queued question, as the person's own
  do. The row closes. This is not held (Non-goals).
- **Daemon restart** loses the hook's questions: a row that was open does not come back for them. The devices outlive
  the core, and the new core never closes the old one's row: it closes at the agent's next turn start, which the new
  core does not say it again for. Until then it stays and holds the agent's notices back, as any question a restart
  leaves does. A close lost on the fleet's lane does the same for another computer's agent. A row said again in the
  turn the close was lost in (the next in its place, a device joining) outlives one turn more.
- **Codex changes the view's words** in a later version: the reader finds no block, nothing shows, and nothing is typed.
  That fails closed. The fixtures name the version.
- **The shared question parser** may read the opened view as a stopping question today (its footer's `enter submit`).
  The reader tells it apart (Decision 8), and a capture test holds it.

## Questions for the leader

None open. The leader answered all six on 2026-12-16, and the answers are folded into Decisions 1, 3, 5, 6, 9 and 14.
One point follows from them and is the builder's call, open to the leader's veto: on a wrong title after the open key,
the drive closes the view it opened with the footer's main-prompt key (Decision 5, step 3). That leaves the pane as it
found it rather than leaving the view open over the person's draft. The plan asks the leader for a window on the
Windows VM for its capture.
