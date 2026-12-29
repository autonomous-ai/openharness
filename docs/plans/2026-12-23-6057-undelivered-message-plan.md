# A message from the app that couldn't be delivered says so (#6057): Implementation Plan

> **For agentic workers:** run this plan as hn-crew phase 3 ([docs/joining/phases.md](../joining/phases.md)). Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** The app that sent a message hears what became of it, says so in one line above its message box, and puts the
text back when it did not go.

**Architecture:** The receipt that already travels with each message in the core gains the words, the waiting and the
app's own id; `core/input.ts` turns it into one `message_outcome` frame. Each app keeps its unanswered messages in one
agent-keyed model (`SentMessages`) that every `sendComposerText` goes through, and one binding (`SentBox`) keeps the
message box and that model the same. The screens only draw what the model says.

**Tech Stack:** TypeScript (`cli/`, `backend/`), Vitest; Flutter (`desktop/`, `mobile/`), `flutter_test`, `fake_async`.

**Spec:** [2026-12-23-6057-undelivered-message-design.md](2026-12-23-6057-undelivered-message-design.md). Read it with
your task: it decides, this plan only says where.

## Global Constraints

- One pull request. Core and apps ship in any order: no `messageId` in, nothing new out; no `messageOutcome`
  capability, the app does as today.
- Copy, exactly: `Waiting to send`; `3 messages waiting` (the number for more than one);
  `This may not have been sent. Check the agent first.`; everything else is Harness's own words as they came. Each app's
  own words live in one file, `lib/state/sent_message_words.dart`, and nowhere else: the product owner may change them.
- The line shows after 2 s; it is never cut (longest about 230 letters); it is a live region.
- Nothing is sent again by itself. No text on disk. No text, words or `messageId` in a log line; the state may be logged.
- Usage counts stay exactly as they are: the same outcome, at the same moment, for the same message.
- `error` frames stay as they are, for older apps and for turns. Neither app shows one for a message.
- Core: smallest change, no logic in `runForeground` (`core/main.ts`) or in the socket's switch; `src/core` and
  `src/services` at 100% per file, other files the core loads at or under `cli/coverage-baseline.core.json`, which is never raised.
- **This Mac runs a benchmark.** Run only the test files your task names, once red and once green. No watch mode, no
  full suite, nothing that spawns `codex`. For `cli/` and `backend/` first
  `export PATH=$HOME/harnesses/node-v24.22.3-darwin-arm64/bin:$PATH`; Flutter tests run with `--no-pub`. Report each
  run's start and end in UTC. The full suites are PR CI's and the tester's (Verification).
- Tests use fakes only: no real account, computer or daemon. No fixed sleeps (`vi.useFakeTimers`, `fake_async`, `tester.pump`).

## Decisions this plan makes

The spec leaves these to the plan; each is one place in the code.

1. **Mid-turn "sent" is its own signal.** Today `taken` is said only when the turn ends or the next message is typed.
   The receipt gains `took()`, said as the paste lands in a running turn; `taken` still comes at the turn's end, for the
   count. Saying `taken` early instead would move a message stopped mid-turn from `cancelled` to `ok` in the counts.
2. **Both apps ask `session_tail`**, the phone too. The phone's chat page carries no times, and its terminal view has no
   chat to read, so it could not tell "there now" from "there before". One read, one rule, in both apps.
3. **`session_tail`'s answer gains `now`**, the computer's clock, so the app compares the time a row was asked with the
   time it sent, whatever either clock says. It is in the search service, not in the core.
4. An error line outranks a waiting one. With several errors, the newest one's words show.
5. The Desktop's computer passes relayed frames on already opened, so the app cannot see that one came in the clear.
   That drop is in the CLI's relay client (`remoteRelay.ts`), beside the ones for browser and pair frames.
6. A stop (`agent_deleted` with `retained: true`) keeps the agent's text, since its row stays and can be resumed. Only an
   agent that is gone takes its text with it.

## Review Focus

1. The outcome comes before the app's own `send` has returned (a computer on the same network): the text is in the box
   once, not wiped by the box's clear and not doubled. Pinned in Task 5, `an outcome heard before the send returns …`.
2. The same words sent twice ("yes", "yes"), the second not known: the first one's line in the conversation must not
   count for it. Pinned in Task 5, `one line of the conversation answers one message, and only one sent before it`.
3. An agent closed while its message is being typed: one outcome, and its id is free again. Pinned in Task 1,
   `an agent closed while its message is being typed …`.
4. A box pointed at another agent and back, or its pane reattached with a new session: the text is there, and never in
   the other agent's box. Pinned in Task 3, `a person who looked at another agent finds it`.
5. Harness stops or restarts after taking a message: the app hears nothing, reads once when the computer is back, and
   does not wait forever. Pinned in Tasks 3 and 4, `a lost connection …`.

## Tasks at a glance

| Task | What | Depends on | Effort |
|---|---|---|---|
| 1 | Core: every message says one outcome | none | xhigh |
| 2 | Around the core: sealed, forwarded, the clock, one end-to-end run | 1 | high |
| 3 | Desktop: the capability, and the click-through, red | none | high |
| 4 | Phone: the capability, and the click-through, red | none | high |
| 5 | Both apps' model: `SentMessages`, `SentBox`, the words | none | xhigh |
| 6 | Desktop: the line and the box; design doc and gallery | 3, 5 | high |
| 7 | Phone: the line, the box and the terminal view | 4, 5 | high |

Tasks 1, 3, 4 and 5 start at once. No two tasks that can run together share a file. The longest chain is two tasks.
Tasks 3 and 4 leave their click-through red on the branch; 6 and 7 turn it green.

---

### Task 1: Core: every message says one outcome

**Files:**
- Modify: `cli/src/lib/sessionInput.ts`, `cli/src/core/input.ts`, `cli/src/core/main.ts` (the `messageProvider` binding,
  ~3286), `cli/src/lib/terminalStreamManager.ts` (`capabilities`, ~441)
- Test: `cli/src/lib/sessionInput.spec.ts`, `cli/src/core/input.spec.ts`, `cli/src/lib/terminalStreamManager.spec.ts`,
  `cli/src/lib/log.spec.ts`

**Depends on:** none. **Effort:** xhigh (the core, concurrency).

**Interfaces, produced:**

```ts
// lib/sessionInput.ts
export interface MessageReceipt {
  /** What became of it, once, with the words the person is told. */
  (outcome: MessageOutcome, words?: string): void
  /** Why it waits: before its ending, again only for another reason. */
  waits?(words: string): void
  /** Typed into a running turn of an engine that takes it as a follow-up: sent. `taken` still comes at that turn's end, for the count. */
  took?(): void
  /** The app's own id for it. */
  readonly id?: string
}
// SessionInputController
/** [receipt], said once and its id kept until it is answered; null for an id not answered yet: that copy is dropped. */
take(agentId: string, receipt: MessageReceipt | undefined): MessageReceipt | undefined | null

// core/input.ts
export type OutcomeState = 'sent' | 'refused' | 'in_prompt' | 'unknown' | 'cancelled'
export type TellOutcome = (state: OutcomeState | 'waiting', words?: string) => void
/** [usage] itself without a UUID in [messageId]; else a receipt that tells the apps once and [usage] as before. */
export function outcomeReceipt(tell: TellOutcome, messageId: unknown, usage?: MessageReceipt): MessageReceipt | undefined
/** A `message` for a cloud harness, answered from its service's result. False: not a cloud harness's. */
export function createCloudMessage(deps: { deliver(id: string, text: string): Promise<CloudResult> | null
  take: SessionInputController['take']; told(target: string): TellOutcome }): (payload: Record<string, unknown>) => boolean
```

Wire: `{type: 'message_outcome', agentId, dbSessionId, payload: {messageId, state, message?, question?}}`, with `agentId` and
`dbSessionId` built as `onError` builds them, through `clients.send` (never `sendCommander`). `terminal_capabilities_result`
gets `features.messageOutcome: !this.deps.readOnly`.

**Outcome to state, and the words that go with it** (words are the ones `onError` says for that message today; give them
to the receipt at that same place):

| Outcome | State | Words |
|---|---|---|
| `started`, `taken`, or `took()` | `sent` | none |
| `agent_gone` | `refused` | `This harness is no longer available.`, in `forget` too, which says none today |
| `runtime_gone`, `held`, `not_submitted`, `paste_failed`, `queue_full`, `queue_expired` | `refused` | today's |
| `invalid` | `refused` | `The message could not be delivered to the agent.` |
| `withheld` | `in_prompt` | today's |
| `ambiguous` | `unknown` | today's where there are some |
| `prompt_mismatch`, `turn_ended` | `unknown` | none |
| `cancelled` | `cancelled` | none |

**What says no outcome today, or says it late.** A cloud harness's message (`main.ts` returns before the receipt); a
throw in the check after the paste (`armSubmitCheck` catches it for a delivery only, so a person's message is an
unhandled rejection and waits for whatever comes next). Late: `taken` mid-turn. `queue_expired` is said at the agent's
next event, not at 5 minutes: leave it, the app says it waits meanwhile. `forget` already ends the rest: a move's
callback for a replaced state, a cancelled held item, a write whose state is gone.

- [ ] **Step 1: The controller's tests, red.** In `sessionInput.spec.ts`:
  - `a message whose id is not answered yet is typed once`, for each place the first copy can be: queued behind a turn
    (Cursor), held by a move, being typed, typed and awaiting its turn. One paste, one outcome, and the second copy's
    receipt is never called.
  - `each ending says its words once and lets its id go`, a table with a row per `MessageOutcome` but `invalid`, each
    driven as the existing test for that ending drives it. `receipt` is called once with `(outcome, words)`; every
    `refused` and `in_prompt` row's words are not empty; `take('a1', sameId)` afterwards is not null.
  - `an agent closed while its message is being typed says one outcome, and its id is free`: `forget` between the paste
    and its answer.
  - `a check after the paste that throws ends the message as not known`: `capture` rejects; `receipt` gets `ambiguous`,
    and no unhandled rejection. One whose turn opened meanwhile is not ended by it.
  - `why a message waits is said once per reason, and never after its ending`: `messageWaitsText`, then
    `messageStillWaitsText`; and `messageBehindText`, asked twice, said once.
  - `typed while a claude or codex turn runs, it took at once and is counted when that turn ends`: `took` before the
    turn ends, `receipt` not called until then, then `taken`. The turn stopped instead: `took`, then `cancelled`. Not for
    Cursor, nor for a paste that only `possibly_executed`.
  - The existing exact asserts on receipts (~1606, ~4175, ~4191, ~4207) gain the words. The test at ~3821 stays as it is.
- [ ] **Step 2: Run it, red.** `cd cli && npx vitest run src/lib/sessionInput.spec.ts`. Expected: the new tests fail
  (`take` is not a function; receipts without words). Commit `test(core): …`.
- [ ] **Step 3: Implement in `sessionInput.ts`.**
  - `take` replaces `sayOnce` and is the first line of `submit`: with null, `submit` returns before anything else. The
    ids are one private `Set<string>` on the controller, keyed by agent and id, looked up and added in one step with no
    `await` between. An id leaves when its outcome or `took` is said. On the controller, not on `InputState`: a write
    still under way outlives its state (`forget`). It needs no limit of its own: an id is there only while its message
    is queued, held, being written or awaited, and those are limited. A receipt that throws still never reaches the input path.
  - Words: pass them where `onError` is called for the same message. In `gone()` the receipt comes first and `onError`
    only while the state stands, so the receipt always gets the words.
  - `waits` beside the three `onError` calls that say why a message waits (`finishTyped`'s two, `injectLegacy`'s `behind`).
  - `took` in `injectLegacy`, right after the paste is accepted: `typesWhileBusy(engine) && state.turnOpen` read then, and
    the write `succeeded`. Everything about `awaitingReceipt` and `awaitingFingerprint` stays.
  - `armSubmitCheck`: one `catch` for both kinds; for a person's message only while it is still awaited and no turn is open.
- [ ] **Step 4: Run it, green.** The same command. Expected: PASS. Commit.
- [ ] **Step 5: The core's tests, red.** In `core/input.spec.ts`:
  - `each outcome is one message_outcome with its state and words`, a row per outcome of the table above, `took` then
    `taken` included (one frame, `sent`); the usage receipt gets each outcome alone, as today.
  - `a message without a UUID for its id says nothing new`: absent, `''`, `'x'`, `7`; `submit` gets the very receipt it was
    given. The exact asserts at ~1024-1040 stay as they are.
  - `an empty message or one with no target is refused with words`.
  - `a cloud harness answers from its service`: `{ok: true}` is `sent`; `SERVICE_UNAVAILABLE` is `unknown` with its detail
    (the service may have been slower than the core waits); any other error is `refused` with its detail, or with
    `The message could not be delivered to the agent.`; the same id twice is delivered once; no id delivers and says
    nothing; not a cloud harness is `false`.
  - `a refused message logs no text, words or id`: every `console` line of one refused and one taken message.
  - In `terminalStreamManager.spec.ts`: `messageOutcome` is true, and false when read-only. In `log.spec.ts`: `logFrame` of
    a `message_outcome` holds neither its words nor its id.
- [ ] **Step 6: Run them, red, then implement.** `createMessageRequest(submit, typed?, told?)` builds the receipt with
  `outcomeReceipt`; `createInput` passes `told`. In `main.ts` the cloud branch becomes one call of `createCloudMessage`'s
  function, whose `false` falls through to `inputs.messageRequest`. The cloud path never calls the usage receipt: the
  counts stay as they are.
- [ ] **Step 7: Run the four spec files, green; `npx tsc --noEmit -p .`; commit.** Name in the report the core files
  changed and the lines each grew by. Expected: about 50 in `sessionInput.ts`, 40 in `core/input.ts`, 5 in `main.ts`, 3 in
  `terminalStreamManager.ts`. A larger change needs a reason: Builder09 reviews the core.

**Known and left as it is:** when the agent did not take a typed message (`not_submitted`) and its box also holds a
picture or a draft, sending again types the text behind the copy already there: `left.again` recognizes only a box that is
exactly the text. True today for a person who types it again. Do not widen it here.

---

### Task 2: Around the core: sealed, forwarded, the clock, one end-to-end run

**Files:**
- Modify: `cli/src/lib/e2ee/manager.ts` (`SEALED_FOR_WEB`, ~38), `cli/src/lib/remoteRelay.ts` (~852),
  `cli/src/services/search.ts` (`session_tail`)
- Create: `cli/e2e/messageOutcome.e2e.ts`
- Test: `cli/src/lib/e2ee/manager.test.ts`, `cli/src/lib/remoteRelay.spec.ts`, `cli/src/services/search.spec.ts`,
  `backend/src/lib/adapterRoutes.test.ts`

**Depends on:** 1 (the end-to-end run). **Effort:** high.

**Interfaces.** Consumes: Task 1's frame. Produces: `session_tail_result.now: number` (epoch ms, the computer's clock).

- [ ] **Step 1: Tests, red.**
  - `manager.test.ts`: `a message's outcome is sealed for the owner's apps and for a guest's own session`, as the test at
    ~932 does for `commander_question`: its words and id are nowhere in the wrapped frame.
  - `remoteRelay.spec.ts`: `a message_outcome in the clear from the relay is refused; a sealed one passes`, beside the
    test at ~1272.
  - `search.spec.ts`: `session_tail` answers `{...tail, now: Date.now()}` under fake timers; its errors carry no `now`.
  - `adapterRoutes.test.ts`: `a message_outcome goes where an error goes`: the same `deliverUpLocal` and `publishUp`
    calls for both types, `webEligible: true`, `commanderEligible: false`. This one passes at once: it is the spec's check
    that the backend needs no change. Say so in the report.
- [ ] **Step 2: Run them, red** (the backend one green), then implement: one entry in `SEALED_FOR_WEB` and its comment; one
  condition in `remoteRelay.ts` (`message_outcome` not wrapped returns); `now` in `search.ts`. `e2ee/core.ts` is hashed and
  pinned: do not touch it. Run them green. Commit.
- [ ] **Step 3: The end-to-end file**, after `questions.e2e.ts` (a permission open: `!permit printf hi`,
  `!permitnext printf hi`) and `questionsPhone.e2e.ts` (the fake relay). Claude Code's stand-in only.
  - `a message sent while a permission is open is refused, once, with the reason`: a `message` with a `messageId`; exactly one
    `message_outcome` with that id, `refused`, and the words `questions.e2e.ts` expects; the old `error` still comes; the
    pane does not hold the text. Answer No, send it again with a new id: `sent`, once.
  - `a request that opens as it is typed: it waits, then it is sent`: `!permitnext`, a two-line message sent twice with one
    id; `waiting` with words, no ending yet; answer No; one `sent`; the text was submitted once.
  - `to a phone over the relay it is sealed`: the first test's refusal reaches `RelayPhone`, and neither the words nor the
    id is in `backend.webReceived`.
- [ ] **Step 4: Run it once** (one isolated daemon at a time):
  `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/messageOutcome.e2e.ts`. Expected: PASS. Commit.

---

### Task 3: Desktop: the capability, and the click-through, red

**Files:**
- Modify: `desktop/lib/state/app_state.dart` (`MachineState`; `_readTerminalCapabilities`, ~13421)
- Create: `desktop/test/message_outcome_click_through_test.dart`

**Depends on:** none. **Effort:** high.

**Interfaces, produced:** `bool MachineState.messageOutcomeAvailable`, beside `mediaPreviewAvailable`: read from
`features['messageOutcome'] == true`, false when the read fails.

- [ ] **Step 1: The capability**, red then green, in this file: a computer that says it, one that does not, a failed read
  (answer `terminal_capabilities` through `connectionForTest`, as `history_account_test.dart` does). Commit.
- [ ] **Step 2: The click-through, red.** Fixture: a remote computer `m1` with `messageOutcomeAvailable = true`, agents `a1`
  and `a2`, live sessions through `app.adoptSessionForTest`, a `TerminalPanel` over them with a real `TerminalComposer`
  (its live-session helper is in `terminal_composer_test.dart`), each sent `message` recorded, frames through
  `handleMachineEventForTest`, `session_tail` answered through `connectionForTest`. `words` is the permission refusal. Tests:
  - `a refused message: its words over the box, its text back in it`: type `also update the changelog`, Enter. The sent
    payload's `messageId` is a UUID. After `refused`: one `find.text(words)` above the box, in a live region; the box holds
    the text. Emptying the box takes the line away.
  - `text typed since stays under it, and the caret where it was`: box `also update the changelog\n\nnext`.
  - `several come back in the order they were sent`, though their outcomes come the other way round.
  - `another message's outcome, another agent's, and a turn's error show nothing`.
  - `one that waits says so after 2 s`: nothing at 1.9 s; `Waiting to send` at 2.1 s; Harness's words once they come;
    `3 messages waiting` for three; `sent` takes it away and the box stays empty. One answered `sent` at once never shows it.
  - `left in the agent's prompt: the words, and the box as it is`; the agent's next `turn_started` takes the line away.
  - `stopped by the person: nothing`.
  - `not known: the conversation is read once`: there since the send, nothing; not there, the text is back under
    `This may not have been sent. Check the agent first.`, or under Harness's words when it gave some.
  - `a lost connection with no outcome: read once when the computer is back` (`connectionStatusForTest`), the text back;
    a later `sent` takes it out again, but not once the person changed it.
  - `sent again unedited keeps its id; edited, or once its outcome was heard, it gets a new one`.
  - `a person who looked at another agent finds it`: point the panel at `a2` and back; `a2`'s box never held it.
  - `a hidden message box opens`, for a refusal and for a message left in the prompt.
  - `a new agent's first task on this computer`: a local computer, `firstTask` set and sent, refused: the box has it.
  - `the longest words are not cut` in a pane 320 wide (`RenderParagraph.didExceedMaxLines` is false; take
    `messageWithheldText`'s longest).
  - `an older computer does as today`: no `messageId` key in the payload, and an `error` shows nothing.
- [ ] **Step 3: Run it, red.** `cd desktop && flutter test --no-pub test/message_outcome_click_through_test.dart`. Expected:
  the capability tests and the older computer's pass; the others fail on what they look for, not on their setup. Say in
  the report what each failed on. Commit.

---

### Task 4: Phone: the capability, and the click-through, red

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (`MachineState`; `_applyTerminalCapabilities`, ~6216)
- Create: `mobile/test/chat/message_outcome_click_through_test.dart`

**Depends on:** none. **Effort:** high.

**Interfaces, produced:** `bool MachineState.messageOutcomeAvailable`, as Task 3's; the cached reply goes through the same
function.

- [ ] **Step 1: The capability**, red then green, as Task 3's. Commit.
- [ ] **Step 2: The click-through, red.** Fixture: `phone_edge/edge_fixture.dart` (`edgeApp`, `liveTerminal`, `phoneApp`,
  `edgeVoice`), `TerminalPage` over agents `a` and `b`, `find.byTooltip('Send')`. In Chat, Task 3's tests with the same names
  and asserts, but the hidden box and the first task on this computer. In the terminal view:
  - `a spoken message refused: its words over the mic, and a tap sends it again`: the mic has its retry face; the tap
    sends the same text; `sent` takes the line and the face away; a swipe down deletes the text.
  - `a first task refused` does the same, through `sendFirstTask`.
  - `opened as chat, the text is in its box`, and only there.
  - And, in Chat: `a picture that doesn't come back is said`: `session.pasteImage` succeeded, then the message is refused:
    the line is the words and `The picture may still be in the agent's prompt. Check before adding it again.` (`The file …` for a file); `in_prompt` adds nothing; the next message says nothing of it.
- [ ] **Step 3: Run it, red.** `cd mobile && flutter test --no-pub test/chat/message_outcome_click_through_test.dart`.
  Expected and reported as in Task 3. Commit.

---

### Task 5: Both apps' model: `SentMessages`, `SentBox`, the words

**Files:**
- Create: `desktop/lib/state/sent_messages.dart`, `desktop/lib/state/sent_message_words.dart`,
  `desktop/test/sent_messages_test.dart`, `mobile/lib/state/sent_messages.dart`,
  `mobile/lib/state/sent_message_words.dart`, `mobile/test/sent_messages_test.dart`

**Depends on:** none (no wire, no widget). **Effort:** xhigh (concurrency). The apps share no package: write the Desktop's,
then the phone's from it, and say in each that the other is kept in step. Only the phone's has `Attached`.

**Interfaces, produced** (the same names in both apps):

```dart
enum Attached { picture, file } // phone only
/// The conversation's end: what was asked, and when by THIS device's clock.
typedef ConversationEnd = List<({String ask, DateTime at})>;
/// A `session_tail` answer heard at [heardAt]; null for a refusal or no answer. Rows without a time are left out.
ConversationEnd? conversationEnd(Map<String, dynamic>? reply, DateTime heardAt);
typedef SentLine = ({String text, bool error});

class SentMessages extends ChangeNotifier {
  SentMessages({required bool Function(String machineId) answers,
      required Future<ConversationEnd?> Function(String machineId, String agentId) readEnd,
      void Function(String machineId, String agentId)? onNeedsBox});
  static const maxPerAgent = 20;
  static const waitShownAfter = Duration(seconds: 2);
  /// The id [text] goes under; null when the computer says no outcomes. [attached]: phone only.
  String? begin(String machineId, String agentId, String text, {Attached? attached});
  void notSent(String id);                                  // the frame did not leave
  void outcome(String machineId, Map<String, dynamic> payload);
  void reconnected(String machineId);
  void turnStarted(String machineId, String agentId);
  void agentGone(String machineId, String agentId);
  void clear();                                             // signed out
  SentLine? line(String machineId, String agentId);
  String? returned(String machineId, String agentId);       // what came back and is still there
  bool needsBox(String machineId, String agentId);          // returned, or an error line stands
  // The message box's side, for SentBox:
  String box(String machineId, String agentId);
  void edited(String machineId, String agentId, String text);
  void closed(String machineId, String agentId);
}

/// Keeps one text field and its agent's box the same, both ways.
class SentBox {
  SentBox(SentMessages sent, TextEditingController controller);
  void follow(String machineId, String agentId); // on mount, and when the field turns to another agent
  void took(String text);                        // [text] was sent: one copy of it leaves the field
  void dispose();
}
```

**Rules the tests and the spec do not already fix:**
- `outcome` is found by `messageId` within the computer; an id it does not hold is ignored. An unknown `state` is ignored.
- Text comes back into `box` above what is there. While the blocks that came back stand unedited at its top, a new one
  goes to its place in send order. `sent` for a message whose outcome was never heard takes its block out while that
  block stands unedited.
- `unknown`, and everything unanswered at `reconnected`, wait for one `readEnd` per agent, then are sent or given back. An
  outcome heard during the read wins. A failed read is "not there".
- A row answers one message: its `ask` and the text are the same with runs of white space as one space, trimmed, and its
  time is at or after the send. The computer's clock is `now` in the reply less `heardAt`.
- `begin` reuses an id only when the text is exactly one message that came back with no outcome heard. `begin` ends the
  agent's error line. `edited('')` ends one that gave text back. `turnStarted` ends one that did not.
- The 21st unanswered message of an agent lets the oldest go: it says nothing, as today.
- `closed` lets the box's text go unless something came back into it, as a half-typed message goes today.
- An ending with no words, `refused` included, reads `This may not have been sent. Check the agent first.`

- [ ] **Step 1: Tests, red**, in `fake_async`, the same names in both apps:
  - `it waits, then it is sent` · `waiting words replace each other, and more than one is counted` · `an ending ends the waiting`
  - `an outcome heard before the send returns leaves its text once`: `begin`, `outcome(refused)`, then `SentBox.took`; the
    field holds the text once and the line stands. Also with more typed meanwhile, which stays.
  - `text comes back above what is typed, in send order, the caret kept` (the caret moves by what went in above it)
  - `sent takes back out only what stands unedited`
  - `one line of the conversation answers one message, and only one sent before it`: two equal texts, one row; a row from
    before the send; a computer whose clock is 10 minutes ahead, and behind.
  - `an outcome heard while the conversation is read wins` · `one read per agent after a lost connection` · `a failed read gives it back`
  - `an id is used again only for unedited text nobody answered`
  - `another agent's box and line stay empty` · `a gone agent takes its messages and its text` · `signed out, nothing is left`
  - `the 21st lets the oldest go` · `a computer that says no outcomes keeps nothing`
  - `the box asked for once text is back or an error stands, never for one that waits` (`onNeedsBox`)
  - Phone only: `a picture or a file left behind is said once, on a refusal and on not known`.
- [ ] **Step 2: Run both files, red** (`flutter test --no-pub test/sent_messages_test.dart` in each app). Commit.
- [ ] **Step 3: Implement.** `sent_message_words.dart` holds `kWaitingToSend`, `messagesWaiting(int n)`,
  `kMayNotHaveBeenSent` and, on the phone, `attachedLeft(Attached what)`. One timer per agent, for the next message to
  reach 2 s; none when nothing waits. The id is a random UUID v4 from `Random.secure()`: the core takes no other shape, so
  not `newDeskId()`. No log line here holds a text, a word or an id.
- [ ] **Step 4: Run both, green; `flutter analyze` on the new files; commit.**

---

### Task 6: Desktop: the line and the box; design doc and gallery

**Files:**
- Create: `desktop/lib/widgets/sent_message_line.dart`, `desktop/test/goldens/elements/message-line-{light,dark}.png`
- Modify: `desktop/lib/terminal/terminal_session.dart` (`sendComposerText`), `desktop/lib/state/app_state.dart`,
  `desktop/lib/ws/ws_conn.dart`, `desktop/lib/widgets/terminal_composer.dart`, `desktop/lib/widgets/terminal_panel.dart`,
  `desktop/design/desktop-design-system.md` (**the phone's text too**, so that Task 7 shares no file)
- Test: `desktop/test/message_outcome_click_through_test.dart` (Task 3's), `desktop/test/terminal_composer_test.dart`,
  `desktop/test/elements_gallery_test.dart`, `desktop/test/ws_conn_test.dart` (the drop and the log line)

**Depends on:** 3, 5. **Effort:** high.

**Interfaces.** Consumes: Task 3's flag, Task 5's classes, `session_tail_result.now`. Produces: `SentMessages
AppNotifier.sentMessages`; `SentMessages? TerminalSession.sent`; `class SentMessageLine extends StatelessWidget {
SentMessageLine(SentLine line) }`.

- [ ] **Step 1: Wire it.**
  - `sendComposerText(String text)` keeps its signature (three test fakes override it): `begin` before `send`, `messageId`
    in the payload only with an id, `notSent` when `send` answers false. Every message then goes through it, the first
    task, attached files' task and a routed task included.
  - `app_state.dart`: set `session.sent` where a pane's session is made (~20182) and in `adoptSessionForTest`;
    `message_outcome` to `outcome`; a live `turn_started` (not a replay) to `turnStarted`; `_onMachineConnected` to
    `reconnected`; an agent gone from the list or deleted without `retained` to `agentGone`; sign-out to `clear`;
    `answers` is `messageOutcomeAvailable`; `readEnd` is `readSessionTailReply` for the agent's `sessionId` (none: null);
    `onNeedsBox` opens a hidden box of that agent's panes, saved as `toggleComposer` saves it.
  - `ws_conn.dart`: `_onRelayFrame` drops a `message_outcome` whose payload came unsealed, with a warning that names the
    type alone; `message_outcome` joins `_unlogged`, since a frame line shows any key that ends in `Id`. Test both, red first.
- [ ] **Step 2: Draw it.**
  - `TerminalComposer` follows its agent with a `SentBox`, on mount and in `didUpdateWidget`; after a send, `took(text)`
    takes the place of `_controller.clear()`. `initialText` stays when nothing came back.
  - `TerminalPanel`: `SentMessageLine` in the column right above the composer; the composer shows for a local pane too
    while `needsBox` is true.
  - The line: meta size, the app's error ink for an error and secondary ink for waiting, as many lines as it needs, the
    message box's side inset, a live region. In the column, not over the terminal: the agent's own prompt is under it, and
    some words send the person there.
- [ ] **Step 3: The click-through and `terminal_composer_test.dart`, green.** Commit.
- [ ] **Step 4: Design doc and gallery.** A `Message line` paragraph for the Desktop and one for the phone (under Phone
  voice): what it says when, its ink, that it is never cut, when it goes, and for the phone the line above the mic, its tap
  and its swipe. A gallery section `message-line`: waiting, `3 messages waiting`, a short refusal, the longest words; add
  its name to the doc's list. Make its two images with
  `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`, look at them, and check that no other image
  changed. Commit.

---

### Task 7: Phone: the line, the box and the terminal view

**Files:**
- Modify: `mobile/lib/terminal/terminal_session.dart`, `mobile/lib/state/app_state.dart`, `mobile/lib/ws/ws_conn.dart`,
  `mobile/lib/chat/chat_composer.dart`, `mobile/lib/chat/chat_view.dart` (`ChatFlash`),
  `mobile/lib/phone/terminal_page.dart`, `mobile/lib/phone/voice_mic_action.dart`, `mobile/lib/phone/voice_mic_fab.dart`
- Test: `mobile/test/chat/message_outcome_click_through_test.dart` (Task 4's), `mobile/test/chat/chat_ui_test.dart`,
  `mobile/test/voice_take_states_test.dart`, `mobile/test/ws/ws_conn_isolated_test.dart` (the drop),
  `mobile/test/ws_log_filter_test.dart` (the log line)

**Depends on:** 4, 5. **Effort:** high.

**Interfaces.** Consumes: Task 4's flag, Task 5's classes, `session_tail_result.now`. Produces: `SentMessages
AppNotifier.sentMessages`; `SentMessages? TerminalSession.sent`; `voiceMicAction(voice, session, {VoidCallback? resend})` and
`voiceSwipeDown(voice, {VoidCallback? drop})`.

- [ ] **Step 1: Wire it** as Task 6's Step 1, in the phone's places: both sites that make a `TerminalSession` (~11046,
  ~11330) and `adoptSessionForTest`; `_removeAgent` and the list read; `session_tail` through `_conn(machineId).request`
  with a 4 s timeout, a failure being null. `message_outcome` joins `_sealedOnly` and the unlogged types: the phone's
  frame lines print a payload's words. Test both, red first. A shared agent's chat (`_sendSharedChat`) stays as it is.
- [ ] **Step 2: What was attached.** `TerminalSession` remembers a `pasteImage` or `pasteFile` that succeeded, hands it to
  the next `begin`, and forgets it wherever `onLineSent` is called.
- [ ] **Step 3: Chat.** `ChatComposer` follows its agent with a `SentBox`; `took(text)` takes the place of `_text.clear()`
  after a send that went. The line is `ChatFlash`, right above the composer and under `VoiceStatusText`, with the waiting ink
  beside its error ink and no line limit. The shared chat's own flash looks the same.
- [ ] **Step 4: The terminal view.** `_statusLine` says the agent's line after the voice's own and before the question's,
  in red for an error and faint for waiting, on as many lines as it needs. While `returned` has text, the mic has its retry
  face, a tap sends it through `session.voiceDeliver ?? session.sendComposerText`, and a swipe down deletes it, right
  after `voice.kept` in `_tapAction` and `voiceSwipeDown`. Chat's mic passes neither: there the text is in the box.
- [ ] **Step 5: Run the test files above, green; `flutter analyze` on the changed files; commit.**

---

## Verification

| Check | Where | How | What must be seen |
|---|---|---|---|
| End to end, `cli/e2e/messageOutcome.e2e.ts` | GitHub: PR CI's `linux-e2e` runs a pull request's own e2e files. By hand: Actions, `CI`, Run workflow, scope `linux-e2e`, `e2e_files` = `cli/e2e/messageOutcome.e2e.ts` | Isolated by `IsolatedDaemon` and `startPhoneMachine`: a throwaway home, state folder, ports and tmux server, a fake backend with made-up accounts, the stand-in Claude Code (`e2e/harness/fakeEngine.mjs`) | The three tests of Task 2 pass; no other daemon is touched |
| `cli-core` | The Mac Studio, by the tester, once on the final head | `python3 scripts/local-checks.py --run` from a clean tree; it picks the gates the changed paths need and prints their receipts | Green, no count in `coverage-baseline.core.json` raised |
| Unit suites: CLI on Linux and Windows, backend, Desktop, phone | PR CI | The pull request's own run; no extra run | `ci/required` green |
| How it looks | The product owner's eye, in the pull request | The gallery's `message-line` images, and a picture of each click-through at the refusal, light and dark | The words whole, right above the box; the text in it |

No check needs a real account, a real computer or production. No run of the built apps against a daemon: the two new
frames are checked at both ends, by the end-to-end run on the daemon's side and the click-throughs on the apps'. The full
`CLI end to end` workflow is not needed; it runs nightly.

## Settled after the draft

1. **The words for a picture or file that doesn't come back** are the ones above. The `+` pastes it into the agent's own
   prompt before any text is sent, so after a refusal it stands there, unless the agent has ended, which the app can't
   always tell. They are true in both cases, and the product owner may change them.
2. **A message that starts with `/` never reads `Waiting to send`.** A slash command such as `/clear` starts no turn, and
   the core is sure of it only after about 18 s in Claude Code and 9 s in Codex, so the line would show for a command that
   ran. Harness's own words for why it waits still show. One condition in `SentMessages.line` and one test in Task 5:
   `a slash command never reads Waiting to send, but Harness's words show`.
