# Needs you when Claude Code or Codex waits on a dialog (#5479)

Issue: #5479 (approved by the PM, as Ken decided). Builder: Builder07, tab 8d84c1; the leader (ken-leader01) stands in
for the user. Base: main `1ec4386b87`, branch `feat/5479-dialog-needs-you`. The plan:
[2026-12-15-dialog-needs-you-plan.md](2026-12-15-dialog-needs-you-plan.md).

## Intent

When Claude Code or Codex stops on a dialog only the person can answer, Harness says **Needs you**, the same way it does
for an open question. It never answers the dialog. Ken's builder sat on Claude Code 2.1.347's new account dialog ("This
session belongs to another account") while `harness show` said `idle`, and neither the dial nor the Desktop said
anything.

## Goals

1. The reader recognises the account dialog. The five waiting dialogs (account, trust, sign-in, Codex's update and model
   prompts) become one code on the screen reading: `dialog: 'account' | 'trust' | 'sign_in' | 'update' | 'model' | null`.
2. The core announces "the pane shows a person-waiting dialog of kind K" on the question path it already has: a
   `commander_question` with `questions: []` and `dialog: K`, and a `notification` of kind `needsYou`. It closes through
   the same two-tick miss. That gives one ring each time the dialog appears, and no ring is left behind when it goes.
3. The Desktop shows the Needs you dot on the agent's tab and pane.
4. The dial rings with a pane-kind Needs you row: the agent, the engine, the machine and one fixed line, with no Reply.
   `question.read` answers the line, so the dial shows it with `[ on desktop ]`. ✕ hides the row. A dialog that comes back
   after its close rings once more.
5. `harness show` and `harness ps` print `needs you · <line>`, never `idle`.
6. The account dialog gets its own message hold, `account_open`, with its own reason text.
7. One measure: `dial_needs_dialog_<kind>`, counted when a dial row rings.

## Non-goals

- No answer, no dismiss, no setting for either. No change to the engines' flags or defaults. No firmware change.
- Rewind, transcript, search, and any dialog the readers don't know stay as they are today (`dialog: null`).
- The phone app and the Wi-Fi device: they ignore a dialog payload, as today (Compatibility).
- `harness wait`'s wording, `ps --machines` and `harness route`: unchanged.
- A dialog that opens between turns, with no turn open and no attach since the last turn ended: no read sees it. The
  leader accepted this gap as Found, not done.

## Approaches

- **A. A dialog code on the question path (chosen).** The question watcher already reads the pane at attach and
  while a turn is open. The same read now carries `dialog`. An open dialog is announced and closed as a question is:
  same frame, same `openQuestions`, same close. Every client that shows a question's dot or ring gets it at no extra
  cost. The core gains no timer, list or record: just one field on the reading, and one branch in the watcher.
- **B. A new frame (`agent_dialog`) with its own state in the core.** Rejected: it adds a new record to the core, and
  every client has to learn a new frame and a new close.
- **C. A component that polls panes for dialogs.** Rejected: that is a new idle poll, and only the core can capture a
  pane.
- **D. Answer or dismiss automatically.** Excluded by Ken's decision.

## Decisions

These are the leader's binding answers, plus the detail the code forced.

1. **Reader (engine worker).** `engines/claude/screen.ts` `takeover()` returns `'account'` when both the title
   `This session belongs to another account` and the row `Change login` are below the prompt box, or anywhere when
   there is no box. That is the same `shown()` rule the trust dialog uses. `PaneTakeover` gains `account`.
   `assembleScreen` sets `dialog` to the takeover when it is one of the five, and no question is on screen. A question
   always wins.
2. **Types and holds (core files).** These change:
   - `engines/facets/screen.ts`: `PersonDialog`, `ScreenReading.dialog`, `PaneAsk = Pick<ScreenReading, 'question' | 'dialog'>`;
   - `engines/kit/screen.ts`: `account → account_open`;
   - `lib/messageHolds.ts`: the hold, and its reason text: `Claude Code is asking which Claude account to use. Answer it
     in its terminal, then send the message again.`;
   - `engines/worker/screenProtocol.ts`: the core checks `dialog` to be null or one of the five, with
     `pane.dialog` true, `messageHold` set and no question.

   `SCREEN_VERSION` stays at 1. The core and its readers are one build, and the reading's fields are checked as a set.
3. **The watcher reads the dialog with the question, in one read.** `core/engines/screens.ts` `question()` now
   returns `PaneAsk` instead of the bare `PaneView`. `core/main.ts` keeps passing `screens.question` and is not touched.
   In `core/questions.ts`, the answer drive takes `.question`. The watcher's dependency is renamed `readPane`.
   - A dialog's id is `d_<hash(sessionId|kind)>`, stable while the kind stays. Its fingerprint is the kind alone, so a
     repaint never re-announces it.
   - A one-tick flicker re-announces it under the same id. Each client treats that as the same request: no second ring.
   - When an announce changes kind (question ↔ dialog), it first closes the id it replaces. Otherwise the dial's inbox
     and the Desktop would keep the old question.
   - Two misses close it (`GONE_TICKS`), and a turn's end closes it (`stop`).
4. **The announce.** `core/questions.ts` `onDialog` sends
   `commander_question {requestId, questions: [], dialog: K, notification: {id, kind: 'needsYou'}}` to the dial, the
   local windows and the remote apps. It also stores it in `openQuestions` and `askedRemotely`, tells the recaps that
   the person was asked, and sets the device's user action.
   - It does not call `questions.remember`, since there is nothing to answer, nor `pending.set`, since it is no
     AskUserQuestion.
   - It does not call `showAwaitingAnswer`: a dialog at resume has no turn, and "working" would be untrue.
   - The log line is `[question] <sid> asking the user · dialog <kind> · req=<id>`.
   - An answer sent to its id types nothing: the drive's id check refuses it (`STALE_QUESTION`).
5. **Inspect.** `inspectCloseActivity` returns `needs_input` when the screen shows a dialog, ahead of `turnOpen`
   (the account dialog can open inside a turn's API call). It is still not idle, so no close changes.
   - `CloseAgentServiceDeps.activity` returns `{ activity, dialog }`.
   - `agent_close` `inspect` answers `{ activity, dialog? }`. Older readers ignore the field.
6. **Lines (`cable/dialogLines.ts`).** `DIALOG_LINES: KnownLines<PersonDialog>` holds the five lines. `dialogLine(kind)`
   returns a line, and `isPersonDialog(value)` checks a code another process sent. Only the devices and `agentClient`
   import it, never the core. It passes `lib/knownLine.check.spec.ts`. The line is never logged.
7. **Dial (devices).**
   - `cableQuestionFor` carries `dialog` when the frame's code is a known kind. An unknown code gives no row and no
     empty question.
   - `toCable` makes a pane-kind row with `Needs.pane(agentId, requestId, line, 'dialog')`, whose id is `d` + 8 hex.
     It never calls `cable.question` for a dialog, so a dial whose firmware is older than `needs` shows nothing,
     as today.
   - The row rings as a pane question does, under both Notifications settings: not within `PANE_SETTLE_MS` of the
     first dial.
   - A dialog opens no dial wait (`questionAsked`), so the wait and value counts stay what they measure today.
   - `question.read` answers a dialog row's line as it does a quota row's.
   - ✕ is `Needs.ignore`. A return after the close is a fresh `pane()`, which rings once.
   - The Wi-Fi device and the fleet drop a frame that carries `dialog`.
8. **Desktop.** `PendingQuestion.fromPayload` accepts `{requestId, questions: [], dialog: <non-empty code>}` with an
   empty prompt and no options, and keeps `dialog`. The existing Needs you dot and alert follow from `blockedAgents`.
   - `app_state.dart` changes one line: the needs-you mark it hands a dial that lost its drawer carries
     `PendingQuestion.line`, the dialog's line from the same five (`dialogLines`, held to `cable/dialogLines.ts` by a
     test), since a blank one reads `done` there. `pane_name.dart` and `pane_grid.dart`, which #5466 is changing, are
     not touched.
   - Where a question's words are shown, a dialog shows none: the search preview hides the empty body, and the
     harnesses needing input say the state alone.
   - No new UI, so the design doc and its gallery do not change.
9. **`show` and `ps`.**
   - `inspect()` returns `dialog`, checked with `isPersonDialog`.
   - `show`'s head line reads `<name> on <machine>: needs you · <line> · <agent> · started by …`, and its JSON gains
     `needsYou: <line>`.
   - `ps` inspects its live rows (idle or working, not cloud, not held, starting, failed or stopped), at most
     `INSPECT_MAX = 16`, in parallel with `describeRows`, each with a 3 s wait. It takes `show`'s state for each row
     it inspects. A dialog row shows `needs-input` and, under it, `needs you · <line>`; its JSON row gains `needsYou`.
     Rows past the cap, and inspects that fail, keep the frame's state.
   - 16 is twice the screen worker's 8 reads in flight, so two rounds at most. The timing below checks it.
10. **Measure.**
    - `DIAL_NEEDS_DIALOG_KINDS` goes in `lib/dialUsageContract.ts` and its byte-identical backend copy, with
      `dial_needs_dialog_<kind>` added to `DIAL_DEVICE_METRICS`: five counts, no flag.
    - It is counted in `services/devices.ts` when `Needs.pane` answers `rang` and a dial that says `needs` is attached.
      A re-announce (`same`) and a quiet row count nothing. The Desktop dot is not counted.
    - The backend ships in the same PR. The PR body says the backend releases before the CLI.
11. **Fixture.** `CLAUDE_ACCOUNT_PROMPT` in `lib/__fixtures__/takeoverScreens.ts`, marked as transcribed from a
    screenshot (not a pane capture):
    - Claude Code 2.1.347, Ken's screenshot of 2026-12-15, accounts as `<account>`.
    - Title `This session belongs to another account`.
    - Rows `Started as <account>` and `Logged in as <account>`.
    - Options `❯ Exit Claude Code`, `Change login`, `Copy to <account> and continue`,
      `Continue, and don't ask again for <account> → <account>`.
    - Footer `enter to confirm · esc to exit`.

    A live capture can replace it later.

### Lines (docs/naming-system.md)

| Kind | Line | Note |
|---|---|---|
| `account` | `Choose a Claude account` | Names what the person does, not Claude Code's title, which says whose session it is. |
| `trust` | `Trust this folder?` | Also stands for Claude Code's MCP-server question. Those servers come with the folder, and they are answered in the same terminal. A sixth line would split one answer place in two. Kept. |
| `sign_in` | `Sign in` | On a row it could read as a button, but the card names the engine beside it. Kept as the issue has it. |
| `update` | `Update Codex?` | Codex-only kind. |
| `model` | `Switch model?` | Codex-only kind. |

The CLI prints `needs you` in lowercase, after the dial's Needs you list. `show` already says `needs the person` for an
open question, so the CLI now has two phrasings for one state. Only the dialog line uses `needs you`, as the issue
specifies. Unifying the two is noted for Ken, not done here.

## Design (docs/feature-design-rules.md)

Reviewed revision: `1ec4386b87` · Reviewer: the leader. The PR adds a measure and exposes a new state.

1. **Growth.** The core stores no new record.
   - The watcher's per-session maps (`last`, `lastId`, `misses`) and `openQuestions` already hold one entry per
     announced session. A dialog takes the place of a question there, so their bound stays the same.
   - Lifecycle of a dialog announce:

     | Event | What happens |
     |---|---|
     | Created | The watcher reads a dialog |
     | Updated | Same kind: nothing. Another kind: closed, then announced |
     | Finished | Two misses, or the turn's end (`stop`) |
     | Agent gone | `forgetGone` |
     | Restart | Re-read at attach |
     | Rejoined | `reset`: re-announced under the same id, no ring |
     | Recreated under the same id | After a close: one ring |

   - The devices' `Needs.panes` holds one entry per agent, as today, and goes at the close.
   - `dial-usage.json` gains 5 names per day, inside its 35 days and 128 KiB.
2. **Concurrency.** Everything runs on one event loop, and the watcher keeps one poll in flight per session. "One ring
   per appearance" is kept by the stable id, the kind-only fingerprint, `Needs.pane`'s same-request check and
   `NeedsDial`'s `told` record. A device join (`reset`) re-announces under the same id, and `Needs` answers `same`.
3. **Read cost.** No new read in the core: the dialog rides the watcher's read, at attach and while a turn is open.
   - The frame is about 150 bytes and carries a code, never words.
   - `ps` makes at most 16 `agent_close` inspects per call. Each is an 80-line capture, one worker read and a
     transcript drain. A unit test asserts the cap with 17 live rows.
   - The phone learns of the close as today, through `commander_question_close` and `commander_questions_open`.
4. **Scale.** At 10× (about 160 live agents), `ps` still inspects 16 and the watcher's cost is unchanged. The first
   warning is `ps`'s wall time.
   - Measured before and after in `e2e/perf.e2e.ts`, with `PERF_PS=1` and 12 or more live agents.
   - The limit: if after-p95 exceeds before-p95 by more than 500 ms, lower `INSPECT_MAX` and say so in the PR.
   - The dial shows 8 rows per frame, as today.
5. **Compatibility.** Every reader, from a search of `commander_question` across the repo:
   - `core/questions.ts`, `core/agents/cloud.ts`: shared `openQuestions`; a cloud agent never has a dialog.
   - `core/toolWatches.ts`, `agentClient/daemon.ts`: wake by `requestId`, then `inspect` says needs-input.
   - `gateway/harnessWatch.ts`: `asking` keyed by `requestId`. `services/hachi.ts`: `needs_person`.
     `lib/e2ee/manager.ts`: sealed as before.
   - `cable/cableHost.ts`, `services/devices.ts`: handle the new `dialog` branch. A dialog also takes the place of an
     open question in `questionsOpen`, so the agent's notice cards wait behind it and are asked again at its close.
   - `lib/autonomous-device/service.ts` (Wi-Fi device) and `device/deviceFleet.ts`: drop the frame, as today.
     Their `question.close` of an unknown id is what they already get after a restart.
   - Desktop `app_state.dart`, through `PendingQuestion.fromPayload`:
     - A new Desktop shows the dot.
     - An old Desktop returns null and shows nothing, as today.
     - The search preview's "Needs your input" box hides its empty body for a dialog (Q3).
   - `mobile/lib/state/app_state.dart`: `fromPayload` returns null, so it ignores the frame, as today.
   - `tui/` is unmaintained.
   - `agent_close` inspect's new `dialog` field: the Desktop's cleanup preview builds its own row and ignores it.
     An old `agentClient` ignores it too.
   - `ScreenReading.dialog` is between the core and its own readers, which are one build.
6. **Migration and rollback.**
   - There is no data migration. The backend deploys first; the CLI ships on merge; the Desktop follows in its next
     release.
   - A rolled-back CLI drops the unknown names from `dial-usage.json` one by one (`knownCounts`), so a day's dialog
     counts not yet sent are lost.
   - A rolled-back backend counts the names as unknown metrics.
   - Checked against no production data: none is read or written.
7. **Audience.**
   - The payload carries a code. No screen words reach a client, a log or a measure. The account dialog's names and
     emails stay on the pane.
   - The frame is sealed for the web like every `commander_question`, and reaches only the owner's apps, plus a
     guest's for the guest's own harness (gateway `broadcast`).
   - Logs carry the kind; measures carry the kind; the fixture is redacted.
   - The e2e asserts that no frame or log holds the fake engine's email.
8. **Identity.** N/A: Harness takes no action. The person answers in the agent's terminal.
9. **Failure.**
   - A reader that fails gives no reading, so no ring, as today; `show` and `ps` say `unknown`.
   - No watch running (the accepted gap), or a launch with no conversation yet (Q2): no ring; `show` and `ps` still say
     needs-you.
   - A dial unplugged: the Desktop still shows the dot. No window, dial or app: the watcher is paused (`hasDevice`),
     as for questions.
   - A `ps` inspect timeout: the row keeps the frame's state.
   - A turn that ends with the dialog still drawn: `stop` closes the ring, and the next attach or turn reads it again.
10. **Platforms.** macOS, Windows and Linux.
    - The readers read tmux and Windows PTY captures alike. The account dialog draws no prompt box, so the Windows `>`
      box rule does not apply.
    - The Desktop and the dial behave the same on all three. The Flutter test runs on CI's Linux and locally on macOS.

## Left to the builder

- Exact test names and helpers, the order of assertions, and the comment wording. Comments say why and name #5479.
- The fixture's ANSI styling, following `CLAUDE_TRUST_PROMPT`'s shape: the rule in 220, a bold title, `❯` on the
  highlighted row in 153. The words are fixed above.
- The detection regex, provided it is anchored like the trust dialog's and passes every negative case in Task 1.
- Running `npx tsx scripts/gen-core-specs.ts` if a core spec's imports change, and committing its output.
- The round-dial check on hardware, after the leader's go (a shared device).

## Questions for the leader (blocking only where marked)

- **Q1 (blocks Task 11): the delivery-read announce needs more core change than listed.**
  - A delivery's read cannot announce alone, because its close needs the watcher. The generic form is: "a delivery
    whose read finds a dialog starts the existing watcher for that session", as attach does, until its next turn
    ends.
  - That needs a hook in `core/input.ts` `messageWriter` and `readTeamHold`, and one wiring line in `core/main.ts`.
    #5466 touches both files.
  - It also covers only a bound session's dialog that opened between turns, which you said the account dialog does not
    do.
  - **Recommend dropping it** (Task 11 not built). Otherwise, approve touching `core/main.ts` and `core/input.ts`.
- **Q2 (no block): a gap beyond the one accepted.**
  - Trust, sign-in, update and model mostly show at a fresh launch, before a conversation binds. The watcher is keyed
    by conversation and starts only at attach or a turn, so the Desktop and the dial get nothing for them. `show` and
    `ps` do say needs-you, since inspect reads any pane.
  - Resumes are covered: the account dialog, and Codex's update or model prompt when resuming.
  - Covering fresh launches needs a watch keyed by agent until bind, which is more core change.
  - **Recommend Found, with a follow-up item.**
- **Q3 (no block): Desktop words.** The decision says the prompt is empty, but the search preview's "Needs your input"
  box prints a question's words, so a dialog would show an empty body there.
  - Option one: a Dart table of the five lines, with the design doc and its gallery changed in the same PR.
  - Option two: hide the empty body in `swarm_search_preview.dart`.
  - Option three: leave it empty.
  - **Recommend hiding the empty body.**
- **Q4 (no block): live captures.**
  - The issue asks for real captures of each dialog. The update, model and sign-in fixtures are built from the
    engines' source; Codex's trust prompt and Claude Code's MCP-server prompt were captured from real panes.
  - Claude Code's trust and sign-in can be captured in a throwaway home with no account used. Codex's would run the
    `codex` binary, which you said not to run.
  - **Recommend keeping the source-built ones and saying so in the PR**, or capturing Claude Code's two only.
- **Q5 (no block): `ps` takes `show`'s state for the rows it inspects.** An open question then also shows
  `needs-input` in `ps`, not only a dialog, which goes beyond dialogs. **Recommend yes**: `ps` and `show` agree.
