# Phone chat folds: implementation plan (#6163)

> **For agentic workers:** carry this plan out with **docs/joining/phases.md phase 3**, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** the phone's chat shows what was said, and what was done in one quiet line that opens.

**Architecture:** `ChatConversation` keeps its `items` and gives, beside them, the `rows` drawn from them: a message or a
run of tools. What is open or wrapped lies on the row in memory. `ChatPlace` learns one thing: what a tap changes stays
under the finger.

**Tech stack:** Flutter and Dart, `flutter_markdown_plus`, `lucide_icons_flutter`. No new package.

**Spec:** [2026-12-24-phone-chat-folds-design.md](2026-12-24-phone-chat-folds-design.md). Read by code at `60c49f4656`;
Task 1 goes on `13ad5523e7`. Nothing was run for this plan.

## Global constraints

- Only `mobile/` and the design doc change. Nothing the computer sends changes.
- No new colour or type size, no motion, no switch or setting in the product. `1 failed` is quiet, never red.
- A row's box is 44 points: 32 drawn, and 6 of gap over and under it that are its own.
- A run's lines have one height in one constant, 44 or 36, settled by pictures.
- The person's messages fold over 8 lines. A tool keeps up to 2,000 characters of what it was given. A page is read again
  only up to 100 tools.
- The tool's name and what it was given stay two `Text` widgets: the test fixture finds lines by `Text.data`.
- Tests tap as a person does, and those of a row, a message or the frame run in light and dark.
- Red test commit first, then the code. Run one test file at a time, from `mobile/`: `flutter test <file>`. Never the
  whole suite on the MacbookPro, and nothing on it while a long measurement runs there.
- `mobile/.dart_tool` is missing in this worktree: install its dependencies before Task 1.

## Order

Commits on the branch: #6149's phone half (there) → **Task 1** → #6164 → #6150 → **Tasks 2 to 6** → #6162.

| Task | Needs | Effort |
|---|---|---|
| 1. The check mark | nothing | xhigh |
| 2. A tool's words | 1 | high |
| 3. A long message folds, and what is tapped stays | nothing | high |
| 4. A run is one row | 2, 3 | xhigh |
| 5. Code gets a frame | 3 | high |
| 6. Design doc, pictures, smoothness | 4, 5 | high |

Longest chain: 1 → 2 → 4 → 6. Tasks 2 to 5 share files, so they run in this order, one at a time:

| File | Order |
|---|---|
| `mobile/lib/chat/chat_transcript.dart` | 1, 2, 3, 4, 5 |
| `mobile/lib/chat/chat_view.dart` | #6150, 2, 3, 4, 5 |
| `mobile/lib/chat/chat_place.dart`, `mobile/test/chat/chat_place_test.dart` | 3, 4, 5 (5: the test only) |
| `mobile/lib/phone/terminal_page.dart` | 1, #6150 |
| `desktop/design/desktop-design-system.md` | 1 (one sentence), 6 |

New files: `mobile/lib/chat/chat_run.dart` (a run's row and a tool's line), `mobile/lib/chat/chat_code.dart` (the frame).

## Decided here, where the spec left the how open

- **The bound counts the tools the page would hold**, not only the last turn's. A page runs back over 80 records and on to
  the message that began that turn (`pageBefore`, `cli/src/lib/transcriptPages.ts`), so a short turn after one of 300
  tools would send all 300 again. Settled below.
- **A phone back in reach in the middle of a turn** reads once at once (nothing yet says that the agent works) and once at
  the turn's end. The first read also brings what was missed.
- **A description is the line only beside a command or a prompt.** Alone it can be an issue's whole text.
- **Files read are counted by path**, as files edited are. A file whose path isn't known counts as one.
- **At work** the row says the step also while it is open, and no `1 failed`.
- **Which gap is whose:** today an answer has 6 points over and under it, a message 16 over and 8 under, a tool 3 and 3.
  A list's row is hit only inside its own box, so a run's row takes the 6 on each side into its box and its neighbours
  give theirs up. No row's top edge may move for it, as that edge is what holds the reader's place. So the room between
  two rows lies **under** the upper one, by what comes next (Task 4), and all gaps between words stay as they are.

## Review focus

1. A tool heard live that no page holds (a sub-agent's): it goes with the read, asks for no second one, the place stands.
   → Task 1
2. A short turn after a very long one: no read. → Task 1
3. A `description` that isn't one of an action (an issue's text): the line keeps the tool's name. → Task 2
4. The keyboard is up when a fold is tapped, and that tap lets it go: the row stands still in the tap's frame, and only
   the keyboard moves it after. → Task 3
5. Two equal code blocks in one answer: wrapping one leaves the other, also while the answer still comes. → Task 5

---

### Task 1: The check mark

**Files:**
- Modify: `mobile/lib/chat/chat_transcript.dart` (`ChatItem`, `readNewest` 190, `_keepRows` 258, `_apply` 450,
  `_changed` 570)
- Modify: `mobile/lib/phone/terminal_page.dart` (`_onNotifier` 1049, `didChangeDependencies` 1127, `dispose`,
  `didChangeAppLifecycleState` 3204, the chat opened in `build` 3697)
- Modify: `desktop/design/desktop-design-system.md`, "Phone chat's tools", one sentence
- Test: `mobile/test/chat/chat_transcript_test.dart`, `mobile/test/chat/chat_working_test.dart`

**Interfaces:**
- Consumes: `ChatConversations.readAgain(machineId, agentId, sessionId)` → `Future<bool>`
- Produces: `bool get owesRead` and `static const maxToolsRead = 100` on `ChatConversation`; `void _takeOver(ChatItem now)`
  on `ChatItem`, the one place that says what a kept row takes from a page

- [x] **Step 1: the page is measured** (24 December, a script outside the repo: made-up transcripts, read by
  `pageBefore` and `messagesToEvents` as `session_get` does, sealed by `wrapPayload`).

  | Turn | Tools in the page | Plain, KB | On the line, KB | With only what the phone reads, KB |
  |---|---|---|---|---|
  | 10 tools, 300 characters of output each (a usual one) | 10 | 10 | 14 | 8 |
  | 40 tools, 300 each | 40 | 37 | 50 | 25 |
  | 100 tools, 300 each | 100 | 92 | 123 | 61 |
  | 10 tools, 2,000 each (the most) | 10 | 28 | 37 | 8 |
  | 40 tools, 2,000 each | 40 | 107 | 143 | 25 |
  | 100 tools, 2,000 each | 100 | 266 | 356 | 61 |
  | 40 tools, begun with a picture of 1 MB | 40 | 1,371 | 1,828 | 25 |
  | 3 tools, after four turns begun with a picture of 1 MB each | 15 | 5,353 | 7,138 | 17 |
  | 3 tools, after a turn of 300 | 303 | 278 | 371 | 182 |
  | 40 Codex patches of 6,000 characters | 40 | 257 | 343 | 341 |

  40 usual tools cost 50 KB, under the leader's 100: the bound stays 100.

- [ ] **Step 2: the red tests.** In `chat_transcript_test.dart`, group `with an older page loaded`:

```dart
test('a path that came cut is the same row, and the older page stays', () async {
  final path = '/${'deep/' * 60}view.dart';
  Map<String, dynamic> read(String path) => {
    'id': 't', 'tool': 'Read', 'input': {'file_path': path},
  };
  // Held: a, b, c, d, e. Live, the path comes as its last 200 characters.
  chat.ingest('tool_start', read(path.substring(path.length - 200)));
  final row = chat.items.last;
  // The page's first two rows have to follow each other in what is held: here the second is the tool.
  newest = _page([
    said('e'),
    _event('tool_start', read(path)),
    _event('tool_end', {'id': 't'}),
    said('f'),
  ], hasMore: true, cursor: 'c3');
  await chat.readAgain();
  expect(texts().take(5), ['a', 'b', 'c', 'd', 'e']);
  expect(chat.items[5], same(row));
  expect(row.toolDone, isTrue);
  expect(row.text, startsWith('/deep/'));
});
```

  Today the page's tool has other words, so it is another row, the page doesn't join, and `a` to `d` go. In
  `chat_working_test.dart`, `_Phone` gets `List<Map<String, dynamic>> page`, what `session_get` answers next (by
  `EdgeConn.respond`; the fixed answer of today stays its first value), and `int get pagesRead`. Then a group
  `a command seen live has its mark once the turn is over:`, with small helpers for a page's events:

```dart
testWidgets('its check mark', (tester) async {
  final phone = _Phone(tester);
  await phone.open();
  await phone.starts();
  await phone.hear('tool_start', {'id': 't', 'tool': 'Bash', 'input': {'command': 'make'}});
  phone.page = [asked, toolStart('t'), toolEnd('t'), answer('Built.')];
  await phone.ends();
  expect(find.byIcon(LucideIcons.check), findsOneWidget);
  expect(phone.pagesRead, 2);   // The chat's first, and this one.
  await phone.close();
});
```

  It fails today: the dot stays, `pagesRead` is 1. The others of the group, each with those two expectations:

  | Test | Today |
  |---|---|
  | `after a cancel, told by the word idle alone` | red |
  | `after a turn that ended out of reach`: `drops()`, `returns()`, no end told | red |
  | `an end told twice, and idle after it: one read` | red |
  | `two turns while the chat was not shown: none, then one as it is` (`chatViewStore.setShowsChat`) | red |
  | `beside the page on the screen (isActive: false): none, then one` | red |
  | `under another page: none, then one as that one closes` | red |
  | `in the background: none, then one` (`lifecycleTo`) | red |
  | `a read that fails changes nothing, and the next turn's end asks again` | red |
  | `a tool the page ends on is asked for once more, at the next turn's end` | red |
  | `a tool no page holds goes with the read, and asks for no other` | red |
  | `a turn of 101 tools: no read; of 100: one` | red by the 100 |
  | `a short turn after one of 101 tools: no read` | green, a guard |
  | `a guest's chat never reads by itself` (in `mobile/test/shared_chat_state_test.dart`) | green, a guard |

- [ ] **Step 3: run both files.** `flutter test test/chat/chat_transcript_test.dart`, then
  `flutter test test/chat/chat_working_test.dart`. Expected: the tests above marked red fail, no other. Commit.

- [ ] **Step 4: a tool is found by its id.** In `_keepRows`, `said(row)` gives `(role, toolId, null)` for a tool with an
  id and the words for every other row. That one function serves both uses: `_joinsAt` asks for the very rows that
  `_keepRows` put back, so it needs no comparison of its own. No second one is written. A kept row takes `commentary`,
  `toolDone`, `toolError`, `toolOver` and `text` from the page through `_takeOver`.

- [ ] **Step 5: the chat owes a read.** `bool _owed` on `ChatItem`: a tool's end is still to be told.
  - Set by a live `tool_start`. Cleared by its `tool_end`.
  - A page that lands sets it anew for each of `items`: true only for the tools the page itself ends on without their
    end (`_running`, read after `_keepRows` and before the `_endTools` that follows it), false for all others.
  - `bool _asked` on the conversation: set as `readNewest` begins with `inTurn` false, cleared in `_changed` while
    `inTurn` is true, and in `forget`.

```dart
bool get owesRead =>
    load == ChatLoad.loaded && !inTurn && !_asked &&
    items.any((row) => row._owed) && _toolsInPage <= maxToolsRead;

/// The most tools the newest page can hold: it runs back over [pageSize] records, a tool two of them, and on to the
/// message that began that turn.
int get _toolsInPage {
  var records = 0, tools = 0;
  for (final row in items.reversed) {
    final tool = row.role == ChatRole.tool;
    if (tool) tools++;
    records += tool ? 2 : 1;
    if (row.role == ChatRole.user && records >= pageSize) break;
  }
  return tools;
}
```

- [ ] **Step 6: the page pays it.** In `_TerminalPageState`, `void _readOwed()`: when the chat it shows owes a read,
  `widget.isActive`, `_lifecycle` is `resumed`, the page's `TickerMode` is on (off under another page) and
  `phoneMachineStatusOf(machine)` is `ready`, it calls `chatConversations.readAgain(machineId, agentId, agent.sessionId)`.
  Only for one's own agent; a shared chat is never given to it. Asked:
  - on each notification of that conversation: `_watchOwed(ChatConversation? chat)`, called in `build` where the chat is
    opened, moves the listener when the chat is another one, and asks once itself;
  - in `_onNotifier`, before the `facts == _facts` return (the computer is back in reach);
  - on `resumed`, before the keyboard's early return;
  - when the `TickerMode` changes, by `TickerMode.getValuesNotifier(context)` as `daemon_plate.dart` 103 does. No new
    dependency of the page's build, so no extra rebuild.

  Both listeners go in `dispose`.

- [ ] **Step 7: the design doc.** After "…the phone was not told how it went", add: `Once the turn is over the chat on the
  screen reads its newest page again, and the dot becomes what it was. Not where that page would hold more than 100 tools.`

- [ ] **Step 8: run.** One at a time: `test/chat/chat_transcript_test.dart`, `test/chat/chat_working_test.dart`,
  `test/chat/chat_ui_test.dart`, `test/chat/waiting_message_click_through_test.dart`, `test/shared_chat_state_test.dart`.
  All pass. A test there whose fixed page lacks its live tool gets that tool in its page. Commit.

---

### Task 2: A tool's words

**Files:**
- Modify: `mobile/lib/chat/chat_transcript.dart` (`ChatItem`, `_apply` `tool_start`, `toolInputSummary` 582)
- Modify: `mobile/lib/chat/chat_view.dart` (`_ToolLine` 544)
- Test: `mobile/test/chat/chat_transcript_test.dart`, `mobile/test/chat/chat_ui_test.dart`,
  `mobile/test/shared_chat_click_through_test.dart`

**Interfaces:**
- Consumes: `_takeOver` (Task 1)
- Produces:

```dart
/// What a tool was given. [says]: the agent's own description. [line]: else what its line says beside its name.
/// [given]: all of it, up to 2,000 characters. [files]: those it names; null for a patch that came cut.
typedef ToolInput = ({String? says, String line, String given, List<String>? files});
ToolInput readToolInput(String tool, Object? input, {required bool live});
```

  `ChatItem.tool({required toolId, required tool, required ToolInput input})`; `ToolInput? input` on the item, `text` is
  its `line`. `toolInputSummary` is gone: `readToolInput` replaces it.

- [ ] **Step 1: the red test.** `a tool is summed up by what it was given` becomes a table over `readToolInput`:

  | Tool and input | `says` | `line` | `given` | `files` |
  |---|---|---|---|---|
  | Bash `{command: 'ls\nrm x', description: 'List it'}` | `List it` | `ls` | `ls\nrm x` | `[]` |
  | Agent `{description: 'Read the code', prompt: 'Go…'}` | `Read the code` | `Go…` | `Go…` | `[]` |
  | `mcp__x__create_issue` `{title: 'T', description: 'Long text'}` | null | `Long text` | `Long text` | `[]` |
  | Edit `{file_path: '/a/b.dart', old_string: 'x'}` | null | `/a/b.dart` | `/a/b.dart` | `['/a/b.dart']` |
  | NotebookEdit `{notebook_path: '/n.ipynb'}` | null | `/n.ipynb` | `/n.ipynb` | `['/n.ipynb']` |
  | ApplyPatch, whole, files `a` and `b` | null | `a, b` | `a\nb` | `['a', 'b']` |
  | the same with its line breaks written `\n` in the text (Codex's code mode) | null | `a, b` | `a\nb` | `['a', 'b']` |
  | ApplyPatch, only its frame and its file lines, `a` and `b` (a page since #6167) | null | `a, b` | `a\nb` | `['a', 'b']` |
  | ApplyPatch, no `*** End Patch`, names `a` | null | `a` | `a` | null |
  | live Bash, a command of exactly 200 characters | null | cut at 160 | ends `…` | `[]` |
  | live Read, a path of exactly 200 characters | null | begins `…` | begins `…` | one |
  | page, a command of 3,000 | null | cut at 160 | 2,000 and `…` | `[]` |
  | page, a command that came cut at 2,000 and ends `…` (#6167) | null | cut at 160 | as it came, one `…` | `[]` |
  | a text, `git status` (a guest's) | null | `git status` | `git status` | `[]` |
  | null | null | empty | empty | `[]` |

  And `read again, a command that came cut is whole` in the group `read again`: live 200 characters, then a page with 300;
  `row.input!.given` is the whole. In `chat_ui_test.dart`, `a tool says what the agent says of it`: Bash with a
  description shows `find.text('List it')` and no `Bash`; one without shows `Bash` and its command. In
  `shared_chat_click_through_test.dart`: a guest's line is `Bash` and the command, as today (green, a guard).
- [ ] **Step 2: run both, expect the first to fail to build and the second to find `Bash`.** Commit.
- [ ] **Step 3: implement.** The value is the first of `command`, `cmd`, `file_path`, `notebook_path`, `path`, `pattern`,
  `query`, `url`, `prompt`, `description`, else the first text there is, as today; a list is joined by spaces. `says` is
  the first line of `description` only beside a `command`, `cmd` or `prompt`. `line` is cut as today (first line, 160).
  A live text of 200 characters came cut: `…` goes at its end, or at the front for a key that ends `path`, whose tail is
  what is kept (`cli/src/lib/slimForRelay.ts` 43-63). A patch: read as `patchFiles` does
  (`cli/src/lib/sessionSearch/turns.ts` 117-123), from `patch`, `input`, `raw` or a plain text; with no file named it is
  read like any other input. `files` is filled for Edit, Write, MultiEdit, NotebookEdit, Read and ApplyPatch.
  `_takeOver` takes `input` too. The line shows `says` alone, in `AppType.caption`, else name and `line`.
- [ ] **Step 4: run** the three test files, then `test/shared_chat_state_test.dart`. All pass. Commit.

---

### Task 3: A long message folds, and what is tapped stays

**Files:**
- Modify: `mobile/lib/chat/chat_place.dart`, `mobile/lib/chat/chat_view.dart` (`_UserBubble` 415, `_WaitingBubble` 450),
  `mobile/lib/chat/chat_transcript.dart`
- Test: `mobile/test/chat/chat_place_test.dart`, `mobile/test/chat/chat_ui_test.dart`

**Interfaces:**
- Produces:
  - `static void ChatPlace.hold(BuildContext tapped, {bool foot = false})`: called in a tap, before what it changes
  - `sealed class ChatRow { bool open = false; }`; `ChatItem extends ChatRow`
  - `void ChatConversation.fold(ChatRow row)`: turns `open` and tells
  - `Set<String> openWaiting` and `void foldWaiting(String id)` on `ChatConversation`

- [ ] **Step 1: the red tests of the message,** `chat_ui_test.dart`, group `a long message of the person's`:
  - `of 9 lines shows 8 and Show more, of 8 all of them`: on `smallestPhone` and `largePhone`, at text scale 1 and 2, with
    words that break at the bubble's edge (not with line breaks alone). The folded text's height is 8 lines.
  - `opens and folds by its button`: `Show more` → all lines and `Show less` → 8 lines.
  - `folded, a finger on it moves the chat`: a drag that starts on the bubble changes `chat.offset`.
  - `Select all, then Copy, gives all of it, and moves nothing` (`phoneSystems`): the clipboard has the whole message, the
    first line stands where it stood, the bubble still shows its first lines.
  - `one that waits folds too, and is folded once it is read`.
  - `an answer never folds`.

  All red today: there is no `Show more`.
- [ ] **Step 2: the red tests of the place,** `chat_place_test.dart`, group `what is tapped stays under the finger:`, a
  chat of 30 rows with a message of 40 lines among the last, each case by a finger and by a screen reader
  (`tester.semantics.tap`):

```dart
await chat.up(points);                          // 0 and 400
final top = tester.getTopLeft(find.byKey(message)).dy;
await tap(find.text('Show more'));
await tester.pump();
expect(tester.getTopLeft(find.byKey(message)).dy, moreOrLessEquals(top, epsilon: .01));
await frames(tester);
expect(tester.getTopLeft(find.byKey(message)).dy, moreOrLessEquals(top, epsilon: .01));
expect(toEnd, findsOneWidget);
```

  - `Show less keeps what stands under the message` (the row's bottom edge, `foot: true`)
  - `an answer that comes in the same frame changes nothing`
  - `in a chat shorter than the screen the chat's ends win, in the same frame`: right after the one `pump`, `offset` is
    between 0 and `maxScrollExtent`, and the frames after it change nothing
  - `opened at the end, ↓, then folded: at the end, never past it`: `offset` is 0 after the one `pump`
  - `on the way of ↓: the way is over, and the row stands`
  - `opened at the end, a new answer moves nothing; ↓, and it follows again`
  - `with the keyboard up`: still in the tap's frame; as the keyboard goes, all lines move together with the message box
- [ ] **Step 3: run both files.** The new tests fail (no `Show more`). Commit.
- [ ] **Step 4: the hold.** `hold` walks up from the tapped render object to the row under `_RenderChatRows` and gives the
  row its edge: the top, or the bottom for `foot`. A waiting message's row is the foot, index 0. Then:
  - **On the position:** `goIdle()`, `_toEnd = null`, `setsOff = false`, `tapped = true`. Both are cleared together in a
    post-frame callback, so the hold lasts through every layout pass of that frame.
  - `applyViewportDimension`: `follows` is false while `tapped`.
  - `correctForNewDimensions`, before anything else:

```dart
if (!follows && pixels < 0 || tapped && pixels > newPosition.maxScrollExtent) {
  correctPixels(pixels.clamp(newPosition.minScrollExtent, newPosition.maxScrollExtent));
  return false;
}
```

  - `performLayout`: a tapped row still in the list is held before `goesToEnd` is looked at. Its edge moves with every
    `scrollOffsetCorrection`, as `_onScreen`'s do.
  - `_hold` takes the record to hold. A record is `({RenderBox row, double edge, int at, bool foot})`, `at` its index when
    it was made; `_heldAt` goes. For `foot`, the row's offset is the edge itself; else the edge less its height.
  - `showOnScreen`: words folded away aren't gone to. When `rect`, in the row's own coordinates, lies outside the row,
    nothing moves. (On Android, Select all asks for the last character, `bringIntoView`, `editable_text.dart` 5171.)
- [ ] **Step 5: the fold.** `_UserBubble({required String text, required bool open, required VoidCallback onFold})`. In a
  `LayoutBuilder`, a `TextPainter(maxLines: 8)` with the bubble's style and text scale, 3 points narrower than the text's
  room (its caret's margin, `editable.dart` 1279), says by `didExceedMaxLines` whether it is long. Folded:
  `SelectableText(maxLines: 8, scrollPhysics: NeverScrollableScrollPhysics())`. Under the words a `TextButton`,
  `Show more` or `Show less`: `ChatPlace.hold(context, foot: open)`, then `onFold()`.
- [ ] **Step 6: run** both files, then `test/chat/waiting_message_click_through_test.dart`. All pass. Commit.

---

### Task 4: A run is one row

**Files:**
- Create: `mobile/lib/chat/chat_run.dart`, `mobile/test/chat/chat_run_test.dart`
- Modify: `mobile/lib/chat/chat_transcript.dart`, `mobile/lib/chat/chat_view.dart` (the list 229-300, `_UserBubble`,
  `_AssistantText`; `_ToolLine` moves out), `mobile/lib/chat/chat_place.dart`
- Test: `mobile/test/chat/chat_fixture.dart`, `chat_transcript_test.dart`, `chat_place_test.dart`, `chat_ui_test.dart`

**Interfaces:**
- Consumes: `ChatRow`, `fold`, `ChatPlace.hold` (Task 3); `ToolInput` (Task 2)
- Produces:

```dart
class ChatRun extends ChatRow { List<ChatItem> tools; }   // Oldest first, one at least.
List<ChatRow> get rows;                                   // On ChatConversation, oldest first.
String whatWasDone(List<ChatItem> tools);                 // chat_run.dart
const double runRowHeight = 32, runRowReach = 6;
/// By the pictures: 44 or 36.
const double runLineHeight = 44;
class ChatRunRow extends StatelessWidget { ChatRunRow({super.key, required ChatRun run, required bool atWork, required VoidCallback onTap}); }
class ChatToolLine extends StatelessWidget { ChatToolLine({super.key, required ChatItem item, required bool alone, double under = 0, required VoidCallback onTap}); }
```

  `ChatRows` gets `required bool Function(int index) isOpenRun`: the row of an open run of two or more.

- [ ] **Step 1: the fixture.** `chat_place_test.dart` uses `toolRows` as many short rows, which one run no longer is. Add
  `lineRows(int count, String name)` to the fixture: that many `user_message`s, `'$name$i make'`. Every use there takes it,
  names unchanged, and `many tools at once, a line each` becomes `many tools at once, in one row`. Run the file: green on
  the old code. A commit of its own.
- [ ] **Step 2: the red tests of the rows,** `chat_transcript_test.dart`, group `the rows drawn`:
  - `tools between two messages are one run, and one alone is a run too`
  - `the run is the same object` after: one more tool; an older page that ends in tools; the oldest let go of at
    `maxItems`; `readAgain`. Its `open` stands each time.
  - `an open run has its tools after it; folded, none`
  - `one tool, open, then a second: the run is open, and that line in it`
  - `a message that a page puts between the tools of an open run: two runs, both open`
- [ ] **Step 3: the red tests of the words and the row,** `chat_run_test.dart`. `whatWasDone`:

  | Tools | Words |
  |---|---|
  | 2 files edited, 9 Bash | `Edited 2 files, ran 9 commands` |
  | Bash, then Edit | `Edited 1 file, ran 1 command` |
  | one of each kind | `Edited 1 file, ran 1 command, read 1 file, searched, used 1 tool` |
  | one file edited five times | `Edited 1 file` |
  | Edit, and a patch that came cut | `Edited files` |
  | Grep, Glob, LS, WebSearch | `Searched` |
  | Agent, WebFetch | `Used 2 tools` |

  By tapping, in light and dark:
  - `eleven commands are one row; it opens, folds and opens`
  - `a touch in the gap opens it`: `tapAt` 1 point under the words of the answer over it, then 1 point over those of the
    answer under it; the row's box is 44 high and `runRowHeight + 2 * runRowReach == minTouchTarget`
  - `at work it says the step and spins, then what was done`: also with a question open, and after `turn_ended`
  - `one failed`: `· 1 failed` in `AppPalette.textSecondary`, in sight at text scale 2 on `smallestPhone` with all five
    kinds
  - `a line shows what it was given, whole, and folds`: selectable, in `AppType.monoMeta`
  - `a command alone opens in its place; a second one makes it the run's row, open`
  - `a tool given nothing is no button`
  - `an older page's tools join an open run`
  - `read again while open, it stays open, with its marks`
  - `a screen reader hears all of it, that it is a button, and whether it is open`: the label holds the whole text while
    the row is cut
- [ ] **Step 4: the red tests of the place,** `chat_place_test.dart`: the group of Task 3 also for the run's row (opened,
  folded) and for a line, from 0 and 400, by a finger and by a screen reader; `folded with an answer come meanwhile`; and
  in `scrolled up, the lines being read stand still:`
  - `an open run that grows`
  - `older tools that join an open run whose row is the topmost`
  - `an open run, scrolled away and back`: it is still open
  - `an open run of 200 builds no more than the screen and what is ahead of it`: fewer than 60 lines
  - `the room between words is as before`: answer to answer 12, message to answer 14, answer to message 22, measured on
    the glass. Green today, a guard for Step 7.
- [ ] **Step 5: run** the three files, one at a time. New tests fail: no `rows`, no `chat_run.dart`, eleven lines where one
  is expected. Commit.
- [ ] **Step 6: the rows.** `_rows` is made when asked for and dropped in `_changed()`. `ChatItem` has a `ChatRun? _run`.

```dart
List<ChatRow> _drawn() {
  final rows = <ChatRow>[], taken = <ChatRun>{};
  for (var at = 0; at < items.length;) {
    if (items[at].role != ChatRole.tool) {
      rows.add(items[at++]);
      continue;
    }
    final from = at;
    while (at < items.length && items[at].role == ChatRole.tool) at++;
    final tools = items.sublist(from, at);
    final was = [for (final tool in tools) ?tool._run];
    // The run its tools were in. Parted by a message, the later part is a new one, open as they were.
    final run = was.where((run) => !taken.contains(run)).firstOrNull ??
        (ChatRun()..open = was.firstOrNull?.open ?? false);
    taken.add(run);
    if (run.tools.length == 1 && tools.length > 1) run.open = run.tools.single.open;
    run.tools = tools;
    for (final tool in tools) tool._run = run;
    rows.add(run);
    if (run.open && tools.length > 1) rows.addAll(tools);
  }
  return rows;
}
```

  A run of one is drawn as its tool's line under the run's key; a tap folds the tool, not the run.
- [ ] **Step 7: the view.** The list is built from `rows`: count, keys (`ObjectKey(row)`) and `findChildIndexCallback` by
  `rows.lastIndexOf`. `atWork` is `conversation.working` and the run's last tool being `items.last`. Each tap:
  `ChatPlace.hold(context)`, then `conversation.fold(row)`. The room between rows lies under the upper one; an answer has
  none over it any more, a message keeps its 16:

  | Upper row | then an answer | then a run | then a message or the foot |
  |---|---|---|---|
  | An answer | 12 | 0 | 6 |
  | A message | 14 | 2 | 8 |
  | The last line of an open run | 6 | – | 6 |
  | A run's row, a command alone | 0 | – | 0 |

- [ ] **Step 8: the row and the line.** `[mark 14] 8 [words] [· N failed] [chevron 14]`, all in `AppType.caption` and the
  secondary ink. Only the words give way (`Flexible`, one line, an ellipsis). `squareTerminal`, or at work the newest
  step's own mark and words; `chevronRight300` folded, `chevronDown300` open. The box is `runRowReach` + at least
  `runRowHeight` + `runRowReach`, all of it the button (`GestureDetector`, opaque, in `Semantics(button: true, expanded:)`).
  A line in an open run is at least `runLineHeight`, with no gap. A line's mark is as today; the name is semibold at 13,
  what it was given in `AppType.monoMeta`; none before a description. Open, its words wrap, and under them stands
  `SelectableText(given)`, 22 points in. A line with nothing `given` isn't a button.
- [ ] **Step 9: the reader's place.** In `performLayout`, when the first of `_onScreen` is an open run's row
  (`isOpenRun(at)`) and another row is in sight, it goes last in the list, so the line under it is held.
- [ ] **Step 10: run,** one at a time: `chat_run_test.dart`, `chat_transcript_test.dart`, `chat_place_test.dart`,
  `chat_ui_test.dart` (`a tool spins only while it runs…`: its `b` and `c` are a run now, so it opens the run before it
  counts marks), `chat_look_test.dart`, `chat_working_test.dart`, `test/shared_chat_click_through_test.dart`. All pass.
  Commit.

---

### Task 5: Code gets a frame

**Files:**
- Create: `mobile/lib/chat/chat_code.dart`, `mobile/test/chat/chat_code_test.dart`
- Modify: `mobile/lib/chat/chat_view.dart` (`_AssistantText` 476), `mobile/lib/chat/chat_transcript.dart` (one field)
- Test: `mobile/test/chat/chat_place_test.dart`

**Interfaces:**
- Consumes: `ChatPlace.hold` (Task 3)
- Produces: `late final Set<int> wrapped = {}` on `ChatItem`, the numbers of its wrapped blocks; `class ChatCode extends
  MarkdownElementBuilder { ChatCode(this.item); final ChatItem item; md.BlockSyntax get order; }`

- [ ] **Step 1: the red tests,** `chat_code_test.dart`:
  - `says the language, or Code`: ` ```dart `, a bare fence, an indented block
  - `copy gives the code alone`: the clipboard has it without the last line break; the mark is a check for 2 seconds, then
    copy again; `Copied` is announced
  - `wrap breaks its lines and stays`: no sideways scroll; tapped again, it scrolls
  - `two equal blocks: one wraps, the other doesn't, also as the answer grows and as the look changes` (`streamsText`, then
    light to dark): a new parse numbers from 0 again
  - `in a list and in a quote`
  - `one ground`: the code's own text has no `backgroundColor`; `code` in a sentence keeps its own

  In `chat_place_test.dart`: `wrap` joins the group `what is tapped stays under the finger:`.
- [ ] **Step 2: run both.** They fail: no `Code`, no wrap. Commit.
- [ ] **Step 3: implement.** `MarkdownBody(builders: {'pre': code}, blockSyntaxes: [code.order])`.
  - `isBlockElement()` stays false: `pre` is a block to the package already, and true would add to its global list at each
    parse. The package puts its own ground, corner and clip around what the builder returns, so the frame draws none.
  - The code is `element.textContent` less one last line break; the language is in the child's `class`, `language-…`.
  - **A block's number:** the package may parse twice in a frame with one builder. `order` is a `BlockSyntax` whose
    `canParse` is always false and which sets the count to 0 when `parser.document` is another one than before.
  - The frame is a `StatefulWidget` with its own state: `MarkdownBody` doesn't build its children again when only `wrapped`
    changed. A tap on wrap: `ChatPlace.hold(context)`, change `item.wrapped`, `setState`.
  - Head: the language in `AppType.caption`, secondary; `LucideIcons.textWrap` and `LucideIcons.copy`, 20 points, each a
    44-point button named `Wrap` and `Copy`, wrap also saying whether it is on. Under it the code, padding 12:
    `AppType.mono` with no ground, in a sideways scroll with its scrollbar as the package draws it today, or wrapped.
- [ ] **Step 4: run** both files, then `chat_ui_test.dart` and `chat_look_test.dart`. All pass. Commit.

---

### Task 6: Design doc, pictures, smoothness

**Files:**
- Modify: `desktop/design/desktop-design-system.md` (Phone section)
- Create: `mobile/test/chat/chat_folds_shots_test.dart`, `mobile/test/chat/chat_smooth_test.dart`
- Modify, if the pictures say 36: `runLineHeight` in `mobile/lib/chat/chat_run.dart`

No behavior changes, so no red test. Two commits: the doc; the two test files.

- [ ] **Step 1: the doc.** `Phone chat's tools` gets the row, its words and order, the fold, the 44-point box with 32 drawn,
  a line's height, `1 failed` quiet. `Phone chat's place`: what a tap keeps, and that the chat's ends win. `Phone chat's
  waiting message`: "Nothing on it can be pressed" is no longer true, its `Show more` can. New: `Phone chat's long
  message`, `Phone chat's code`. No picture is added to the Desktop's elements gallery (settled below).
- [ ] **Step 2: the pictures.** Off unless `CHAT_FOLDS_SHOTS` names a folder, as `ACCOUNTS_ACTIONS_SHOTS` does; real fonts
  from `test/support/real_fonts.dart`. Light and dark, iPhone 14 (390 × 844) and Pixel 7 (412 × 915): a run of eleven
  folded; at work; open with one command shown; `1 failed`; a command alone; a long message folded and open; code, wrapped
  and not. A scene taps only what it finds, so the same file draws the "before" on the commit under Task 2. The second set
  of the open run: `runLineHeight` changed by hand to 36, drawn into another folder, changed back.
- [ ] **Step 3: smoothness.** Off unless `CHAT_SMOOTH` is set. 1,500 items: a message, two tools, an answer, a tool, an
  answer with code, a tool, an answer, over again. Flicks `fling(list, Offset(0, 300), 8000)` from the end until the top,
  16 ms a frame. It prints the rows built and, for the time of each `pump`, the middle, the slowest tenth and the slowest
  hundredth; the middle of three runs counts. The same file runs on the commit under Task 2 and on this one, on the same
  quiet machine, one after the other. **Passes:** no number worse by more than a tenth. After only: `rows` made anew from
  1,500 items, 200 times, under 0.5 ms each.
- [ ] **Step 4:** the leader picks 44 or 36 from the pictures. For 36: the constant, the doc, `chat_run_test.dart` again.

---

## Verification

**End to end**

1. **The check mark for real.** Mac Studio or any computer free that hour. A local backend and an isolated daemon
   ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)) with a test account, Claude Code in it, no
   terminal app open; the app on an iPhone simulator, Chat UI on. Ask for three commands. Seen: a dot on each while the
   turn runs, check marks within about a second of its end; one `session_get` for it in the daemon's log. Again with Stop
   in the middle, and with the app sent to the background before the end. No workflow runs this.
2. **Folds on an iPhone**, by a person's hands (the phone check): a run opened at the end and further up, a long message, a
   wrapped block, VoiceOver on a run's row, a flick through a long chat. Needs the user.
3. **Smoothness and pictures:** Task 6. Android's drawing and the graphics chip aren't measured; that is said on the issue.

**What PR CI does not run:** none. No row of that table covers `mobile/lib/chat`, `mobile/lib/phone`, their tests or the
design doc; PR CI runs the phone's tests.

**Local gates:** none. `python3 scripts/local-checks.py --list` with the chat's files, `terminal_page.dart`, the tests, the
design doc and this plan prints `{}`.

## Settled by the leader (24 December)

1. **The bound.** The spec says a turn with more than 100 tools isn't read again. The page also holds the turns before it,
   back to 80 records. So: count the page's tools, so the dots of a short turn right after a very long one stay too.
2. **The gallery.** The design doc's elements gallery is the Desktop's (`desktop/test/elements_gallery_test.dart`) and can't
   draw the phone's widgets; no phone element is in it. So: the doc's Phone section, and Task 6's pictures test as the
   phone's gallery.
3. **A page with a pasted picture.** It carries the picture whole (`cli/src/engines/claude/normalize.ts` 719-731): one of
   1 MB makes a page of 25 KB one of 1.8 MB. Today that is paid when a chat is opened, from #6149 on also when a message
   that waited is read, and with this at each turn's end. **The computer leaves out of a page
   what the phone never reads,** as it does in live events: #6167, in a CLI before the phone's build. The phone gets no
   rule for it.
