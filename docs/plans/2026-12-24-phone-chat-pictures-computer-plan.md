# Pictures in the phone's chat, the computer's part (#6162) Implementation Plan

> **For agentic workers:** REQUIRED: docs/joining/phases.md phase 3 (one implementer a task, from a queue, test first).
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a message from the owner's phone that names pictures put down on the computer goes into Claude Code's or Codex's
prompt picture by picture, whole or not at all, and the phone hears what became of it.

**Architecture:** the phone puts files down over today's chunked upload (`keep: true`) and sends one ordinary `message` whose
last lines are their paths. The daemon takes the pictures' lines off at its door, only for the owner's phone, and the message
writer puts each on the computer's clipboard, presses Ctrl+V and waits for its mark, one picture at a time on the whole
computer, before it types the words as today. What the box holds is read by the two engines' own code in their workers.

**Tech Stack:** TypeScript (Node 24), vitest, tmux, `xclip` on X11, `osascript` (JavaScript, AppKit) on a Mac.

**Spec:** [2026-12-24-phone-chat-pictures-design.md](2026-12-24-phone-chat-pictures-design.md), the parts "How a picture gets
into the prompt", "Bounds", "On the computer", "Whose agent", "P0", "Order". The phone's part has a plan of its own.

## Global Constraints

- **Bounds:** 10 pictures and files a message · a picture PNG, 8 MB · a file 20 MB · the drop folder 24 hours and 500 MB.
- **Times:** 60 s for the whole message · a try 1 s · up to 15 s of tries a picture · 300 ms between two presses into one Codex,
  0 in Claude Code · after a Backspace until the box has changed, 1 s at most, else no other · 20 ms after a mark before asking whose the clipboard is.
- **One picture at a time** on a computer, from the clipboard's write until its mark, over all agents and the terminal's own
  picture key. Words alone wait for nobody. Every wait has an end: nobody waits for good behind a turn that hangs or throws.
- **Before every Ctrl+V,** the fifteenth try's too: no question open, and the box as it was. The first picture that fails ends
  the message. A draft of the person's own is never cleared. Nothing reads what a person copied.
- **An answer to the agent's question** waits for a write that is in the pane 5 s at most (`ANSWER_WAIT_MS`), then is refused (#6176); all of a message's try counts as
  one write (`state.pasting`). So a question ends the pictures within a second wherever they stand, the wait for a turn at the clipboard too, and what is taken out fits in the rest.
- **A message without pictures** makes the same calls to tmux in the same order, with its time before and after.
- **Only the owner's own app,** a phone's or a browser's, makes the computer read a file: `isOwnersPhone(client)` in `core/api.ts`, true for a session the gateway
  says is a `viewer` (by the kind its key was paired under), and no guest. Another computer of the owner's is none, and so are its
  agents. Task 6 asks it of the connection's client, Task 10 of the message's own `sender.client`. A guest's, another agent's, a
  window's and an older phone's text is typed as text, whatever its lines say. Only files the phone put down itself, directly
  in the drop folder, no link.
- **`keepFiles` is said only by a proved system:** Linux with X11 now (`DISPLAY` set, no `WAYLAND_DISPLAY`, not WSL, `xclip`
  there); a Mac with Task 12. Wayland, WSL, Windows and no screen don't say it, and the path way for them is not built here:
  nothing could reach it. It comes with those systems' own proof.
- **Every other agent, an older phone and the terminal's picture key** keep today's way.
- **Copy, exact:** `Not sent: Claude Code didn't take the picture.` (`Codex` there for Codex) · `Something else was copied on the
  computer just then. Send it again.` · `The picture may still be in the agent's prompt. Check before adding it again.` · an open
  question: today's words.
- **Logs and counts:** a fixed name for each ending, how many pictures, how long. Never a path, a name, a word or a hash.
- **The core:** each file more in `cli/src/architecture.coreFiles.txt` is named below with its reason. `npm run test:core` holds
  every file the core loads at 100% but for what `coverage-baseline.core.json` lets off, which only shrinks. Of the files here it lets off some of `osClipboard.ts`,
  `pasteDropFiles.ts`, `terminalStreamManager.ts`, `sessionInput.ts`, `terminalBackendCoordinator.ts`, `kit/pane.ts` and `backendSocket.ts`; nothing in the others.

## The contract with the phone

| What | Frame |
|---|---|
| Can this computer | `terminal_capabilities_result.features.keepFiles: true`; absent or false: today's way |
| Put a file down | `terminal_chunked_upload_begin {streamId, uploadKind: 'image' \| 'file', totalBytes, filename, keep: true}`; the same begin answer, chunks, progress and cancel as today, one at a time on a pane |
| It is there | `terminal_paste_file_result {streamId, path}` for **both** kinds; nothing was typed. A file's path ends in `file-<8 hex>-<its name>`, a picture's in `picture-<uuid>.png` |
| It is not | begin: `accepted: false` with a `reason`; later `TERMINAL_PASTE_FILE_FAILED` or `TERMINAL_CHUNKED_UPLOAD_INVALID` |
| The message | `message {agentId, messageId, content}`, unchanged: the words, then one path a line in the order picked, as the last lines. No words: the paths alone. `messageId` always |
| It is going in | `message_outcome {messageId, state: 'waiting'}` **without** `message`: no word to show, keep it Waiting. With `message`: why it waits, as today |
| How it ended | as today `sent`, `cancelled`, `in_prompt`, `unknown`, `refused {message, question?}` |
| Two endings the phone treats apart | `refused {message, picture: 'copied'}`: the quiet colour, no error; no `error` frame comes with it. `refused {message, picture: 'left'}`: a picture may stand in the prompt |
| Sent again | the files are put down again: a message that ended took its pictures with it |

## Review Focus

1. **The phone sends the same message twice** (its line broke after Send): the first is sent and its pictures are deleted, then
   the copy comes. It hears `sent`, never `refused` for the files that are gone (Task 9).
2. **Two messages that are one picture each, no words,** the first still unconfirmed in the box: the second is another picture
   and is typed, not taken for the first sent again (Task 10).
3. **The clipboard still holds the picture before it** as the new holder starts (`xclip` answers before it owns): the write
   counts only once the holder of our last picture has ended (Task 5).
4. **The person takes the marks out, or adds one, while the words are typed:** Enter is not pressed (Task 10).
5. **A picture file chosen under Files** (`logo.png`): an agent may turn such a path into a picture by itself, so its box and its
   turn show one `[Image #n]` more in place of the path. Enter still goes in (Task 10), and it counts as sent (Task 7).

## Order of the commits

The branch starts from `main` at `aa540c12d5`, which has #6153, #6173 and #6176; every line below is that commit's. The phone's build that uses this waits until Macs say
`keepFiles`: Task 12, green on GitHub's Mac.

Tasks 1 to 4a land first, in any order; **Task 1 is the branch's first**. Tasks 5 to 10 are **the core's part**: they land one
after another with nothing else between, and two core readers and a security reader read `Task 5's parent..Task 10's head` at that one
head. Tasks 2 and 3 touch files the core loads too, each readable by itself. The backend with Task 4's names goes out before the CLI.
Each task lands as its red commit, then its green one. `cli/src/architecture.coreSpecs.txt` is generated: a task that adds a spec
of a file the core loads runs `npx tsx scripts/gen-core-specs.ts` as it lands, so nobody waits for another over that file.

**Built side by side,** as they share no file (landing keeps the order above): 1, 2, 3, 4 and 4a from the start · 5 and 7 · 6, 7 and 8 · 11 and 12.
The longest chain is six: 1 → 5 → 8 → 9 → 10 → 11 or 12.

---

### Task 1: A Mac's clipboard and the order of the turns, proved on a pasteboard of its own

**Effort:** xhigh · **Depends on:** nothing

**Files,** all new, in `cli/src/lib/`; no file the core loads imports them yet, so no core list changes:
- `clipboardTurn.ts`, `macClipboard.ts`
- `clipboardTurn.spec.ts`, `macClipboard.spec.ts` (`spawn` faked as `osClipboard.spec.ts` fakes `execFile`; every system),
  `macClipboard.real.spec.ts` (`describe.runIf(process.platform === 'darwin')`; it runs in the normal suite on a Mac)

**Interfaces — produces:**

```ts
// clipboardTurn.ts: a line in memory, first come first served
export const TURN_MAX_MS = 15_000
/** [work] once it is its turn: within this call where nobody holds it. Null, never started: not by [until] (performance.now(); already past counts too), or [signal] ended the
 *  wait; a turn begun goes on. A throw is the caller's. Released as [work] ends, throws, or has run TURN_MAX_MS, whichever is first, and as much later as
 *  [work] asked for by hold(ms), its caller answered at once. mine(): not released yet. Its timers keep no process alive. */
export function clipboardTurn<T>(work: (turn: { mine(): boolean; hold(ms: number): void }) => Promise<T>, options: { until: number; signal?: AbortSignal }): Promise<T | null>

// macClipboard.ts: one osascript run that writes, says so, then waits on stdin to be asked
export type MacCopy = { state: 'written'; stillOurs(): Promise<boolean>; done(): void } | { state: 'empty' | 'failed'; reason: string }
/** [board]: a pasteboard's name; absent, the general one. Tests always name one. */
export function copyPictureOnMac(path: string, board?: string): Promise<MacCopy>
```

**How the write and the count are one step.** `clearContents` answers the count of our own ownership, and nothing else is ever
taken for it: no second read, so no gap for a copy to hide in. The whole script, one constant; path and name are its arguments, never put into it.
Its arguments, its stdin and the numbers as strings were tried on macOS 26.6; its pasteboard calls are by reading, and this task's to prove:

```js
ObjC.import('AppKit')
function run(argv) {
  const say = (word) => { $.NSFileHandle.fileHandleWithStandardOutput.writeData($(word + '\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
  const png = $.NSData.dataWithContentsOfFile(argv[0])
  if (png.isNil()) { say('no_file'); return }
  const board = argv.length > 1 ? $.NSPasteboard.pasteboardWithName(argv[1]) : $.NSPasteboard.generalPasteboard
  const own = Number(board.clearContents)                       // AppKit's numbers come here as strings
  const ours = () => Number(board.changeCount) === own
  const set = board.setDataForType(png, 'public.png')           // no: somebody else owns the board now
  if (!ours()) { say('other'); return }
  if (!set || !(ObjC.deepUnwrap(board.types) || []).includes('public.png')) { say('empty'); return }   // the types, never the data
  say('held')
  const asked = $.NSFileHandle.fileHandleWithStandardInput
  while (Number(asked.availableData.length) > 0) say(ours() ? 'ours' : 'other')   // blocks, no poll; ends as stdin does
}
```

- **Start:** `spawn('osascript', ['-l', 'JavaScript', '-e', SCRIPT, path, ...(board ? [board] : [])], { stdio: ['pipe', 'pipe', 'ignore'] })`, the
  child and both pipes unref'd once it said `held`, an `error` listener on stdin (a write to a tool that ended is EPIPE).
- **The write has 5 s** for its first line: `held` → `written`, `empty` → `empty`; `no_file`, `other`, an exit, an `error` or the time → `failed`. `reason` is one
  of these fixed words (`timed_out`, `ended` for the last ones), never the tool's own. Any end but `written` leaves no tool running.
- **`stillOurs()`** writes one line and reads one word, one question at a time (two at once would be read as one). `other`, 2 s without a word, or an exit is "not
  ours", and stays so: an answer that comes late is nobody's. **`done()`** ends stdin; a tool still there 2 s later is ended by its handle.

- [ ] **Step 1: Write the failing tests**

```ts
// macClipboard.real.spec.ts · board = `harness-proof-${randomUUID()}`, every call passes it; `releaseGlobally` on it afterwards.
// The stranger is a second osascript that writes `public.utf8-plain-text` to `board`. A tool's pid: `pgrep -f <board>`; ended by that pid.
it('its own write is still its own, asked twice', …)              // [true, true]
it('a stranger copies after the write: not ours', …)              // false
it('a stranger copies between the clear and the picture: not written, or not ours', …, 180_000)
  // 50 runs: the stranger, ready first, writes every 2 ms from our start on, for 8 ms × the run's number. With it over, stillOurs() is
  // true only where the board's types are `public.png` alone. At least one run must fail with `other`: a copy did fall in between
it('a second write of ours ends the first: only the last is ours', …) // [false, true]
it('the tool is killed: not ours within 2 s, and nothing hangs', …)
it('three writers at once, each in its turn: every one is ours at its end', …, 180_000) // 20 rounds of 3; the same without turns fails at least once
it('leaves no osascript behind after done()', …)                  // vi.waitFor on `pgrep`, no fixed sleep
// macClipboard.spec.ts, a child the test drives, fake timers
it.each(['no_file', 'other', 'empty'])('%s: its state and fixed reason, no tool left', …)
it('no word in 5 s: failed, the tool ended', …)
it('asked with no answer in 2 s: false, and the late answer is not the next one\'s', …)
it('two questions at once go one after the other', …)
it('the board\'s name is an argument, and absent for the general one', …)
// clipboardTurn.spec.ts, fake timers (vitest's move performance.now too)
it('goes in the order they came', …)
it('a turn that throws lets the next go', …)
it('a turn that hangs lets the next go after 15 s, and mine() is false from then on', …)
it('one that waits past its until is never started and answers null', …)
it('one whose signal ends its wait is never started, and the next keeps its place', …)
it('hold: the caller hears at once, the next goes only after it', …)
```

- [ ] **Step 2: Run them:** `npx vitest run src/lib/clipboardTurn.spec.ts src/lib/macClipboard.spec.ts src/lib/macClipboard.real.spec.ts` in `cli/`. Expected: FAIL, no such modules. Commit.
- [ ] **Step 3: Implement both files.**
- [ ] **Step 4: Run them again,** on a Mac with nothing heavy beside, three times. Expected: PASS each time. Then `npm run typecheck`, `npx vitest run src/config/localPath.guard.spec.ts src/architecture.spec.ts`.
- [ ] **Step 5: Commit,** with p50 and the longest of the write and of `stillOurs`, how many of the 50 runs met a copy in between, and how many rounds failed without turns.
  No GitHub job runs the CLI's specs on a Mac, so this run is the proof.

**What a red means.** The first, second or fourth real test: the count doesn't say whose the board is. The third with `true` over a stranger's type: write and count are not one step.
Either way **the Mac's part stops here, back to the leader, and the rest goes on.** No copy ever in between, or no round without turns failing: the test proves nothing yet; change the
stranger's timing, never the assertion. A tool left behind, a hang, or any red in the two faked files: our own fault, fixed here. Red only while the Mac is busy: run it alone, the 2 s and 5 s stay.

**What this can't show,** said in the real spec's header: Ctrl+V in an agent reads the *general* pasteboard, and a user with no
window session has none. Both are Task 12's, on a Mac nobody uses. Until then a Mac doesn't say `keepFiles`. `macClipboard.ts` and its specs reach `main` only
together with Task 12: a batch that leaves before it takes them out, so no unused code ships.

---

### Task 2: The drop folder cleans itself (right by itself)

**Effort:** xhigh (it deletes a person's files) · **Depends on:** nothing

**Files:**
- Modify: `cli/src/lib/pasteDropFiles.ts` (whole, 72 lines), `cli/src/core/main.ts` (one call, not awaited, right after the data folder's claim at 608-610)
- Test: `cli/src/lib/pasteDropFiles.spec.ts` (new)

**Interfaces — produces:** `sweepPasteDrops(): Promise<void>`, never rejects; `holdDrops(paths: readonly string[]): () => void`, whose
files no sweep takes until its answer is called.

- [ ] **Step 1: Write the failing tests** (a temporary data folder, `utimes` for ages, fake timers for the timer)

```ts
it('at the start a file of 25 hours goes, one of 23 stays', …)
it('a file put down goes after its 24 hours with nobody pasting again', …)     // red today: only a paste cleans
it('past 500 MB the oldest go first until it fits', …)                          // sparse files
it('a held file stays, whatever its age or the size, and goes at the next sweep once let go', …)
it('an empty or missing folder: no timer is set and nothing is made', …)
it('the folder is 0700 and a file in it 0600, one made before this too', …)     // not on Windows
it('a name with a line break or a control character loses it', …)               // 'a\nb\u0007.pdf' → '<8 hex>-a_b_.pdf'
it('a folder or a link in there is not followed: the link itself goes by its own age, a folder stays', …)
```

- [ ] **Step 2: Run:** `npx vitest run src/lib/pasteDropFiles.spec.ts`. Expected: FAIL, the timer and the start first.
- [ ] **Step 3: Implement.** One unref'd timer for the folder, set to the oldest file's end as a file is put down or a sweep ends;
  none with no file left. `lstat`, never `stat`. Failing to clean never fails a paste.
- [ ] **Step 4: Run** it, `src/lib/stateWrites.guard.spec.ts` and `src/lib/terminalStreamManager.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** alone: `The drop folder's files go after a day with nobody pasting again (#6162)`.

---

### Task 3: The engines' own reading of the pictures in their box

**Effort:** high · **Depends on:** nothing

**Files:**
- Modify: `cli/src/engines/facets/submission.ts:15-80`, `cli/src/engines/kit/submission.ts` (three helpers, a constant), `cli/src/engines/kit/nativeSubmission.ts`,
  `cli/src/engines/claude/{composer,submissionPolicy}.ts`, `cli/src/engines/codex/{composer,submissionPolicy}.ts`,
  `cli/src/engines/agy/submission.ts` (`pictures: null`), `cli/src/engines/worker/submissionProtocol.ts`
- Create: fixtures in `cli/src/engines/{claude,codex}/__fixtures__/`, a row each in their `README.md`
- Test: `cli/src/engines/kit/nativeSubmission.spec.ts`, `cli/src/core/engines/submissionTransport.spec.ts`, `cli/src/engines/{claude,codex}/pictures.spec.ts` (new)
- Readings built by hand, which get the fifth field: `core/{leftInBox,input,inputRandom}.spec.ts`, `core/deviceInput.edges.spec.ts`, `core/engines/submissions.spec.ts`,
  `engines/agy/submission.spec.ts`, `engines/worker/submissionRequests.spec.ts` (`version: 2` too), `lib/sessionInput.spec.ts`, `lib/sessionInputAnswer.spec.ts`. And
  `engines/kit/questionPane.spec.ts:181` names each recorded screen with an approval under Codex's `◦ Running`: a new one drawn so is named there

**Interfaces — produces:**

```ts
// facets/submission.ts
export interface BoxPictures {
  marks: readonly number[]   // the numbers of its [Image #n], in order, at most 64
  rest: string               // what else it holds: 16 hex of its SHA-256 with every space out; '' for nothing
  cursor: number | null      // the cell its cursor is drawn at, counted from the box's first; null where none is drawn
}
SubmissionReading.pictures: BoxPictures | null   // null: no box, or one that shows only part of what it holds
SubmissionPolicy.pictures?: { readonly apartMs: number; readonly dropsKeys: boolean }   // Claude Code 0, false; Codex 300, true; absent: takes none from us
// kit/submission.ts
export const ANY_PICTURE = '[Image #]'           // a mark whose number is not known yet
export function withPictures(count: number, words: string): string      // '[Image #][Image #]words'
export function mayBecomePictures(words: string): number   // its last lines that are a kept file named .png .jpg .jpeg .gif .webp
export function splitPictures(text: string): { marks: string[]; words: string }   // the marks it begins with
```

`SUBMISSION_VERSION` 3, five keys, `pictures` checked field by field (`/^(?:|[0-9a-f]{16})$/`, whole numbers, 64 at most). `rest` is a hash, so
no word crosses more than today and 4 KB stay enough. Against a prompt that begins with marks, `box` and `draft` compare the marks one by one
(`[Image #]` fits any number, `[Image #3]` only itself), another count is `other`, and an engine's label for a long paste is read from
the words after the marks. A prompt without marks is read as today.

- [ ] **Step 1: Record the fixtures.** P0's saved screens carry no styles, and Codex's reader needs its bold `›`, so they are
  recorded again with P0's rig (real Claude Code 2.1.358 and Codex 0.180.0, a container, no network), captured with their styles as #6173's
  `draft-*` are (`tmux capture-pane -p -e -J -S -100`), at 80x24 and 40x24: one mark · ten marks · marks and words · marks and the label of a paste over 1,000 letters · a draft before
  a mark · a stranger's words that Codex put in for a clipboard without a picture · Codex's approval after one mark, and the screen
  after its Esc · Claude Code's permission drawn **over** a box that holds a mark (`Send or clear your message to answer · ctrl+s to
  stash`), and over ten; then **each Backspace** there, to the dialog that stands in the box's place: what each one changed, how long until it showed,
  and whether one more changes the dialog. P0: two marks took 3 presses in Claude Code, so one takes a space, seen by the cursor's cell alone. **Shows a
  press nothing at all, the cursor neither, nothing is ever taken out there: back to the leader before Task 8.** Then Codex's box after a No and after an Esc end a turn that two marks and words were
  typed into (`aborted-message-back-*` has it for words, #6176): are the marks back, and with which numbers? And the transcript's user row, both agents: two marks and words, one mark alone, two marks
  sent while a turn runs, and a kept `file-<8 hex>-logo.png` (P0 had only a `.txt`): alone, under words, and under words behind a mark.
- [ ] **Step 2: Write the failing tests**

```ts
expect(read(oneMark, '').pictures).toMatchObject({ marks: [1], rest: '' })
expect(read(emptyBox, '').pictures).toMatchObject({ marks: [], rest: '' })                          // the placeholder is nothing
expect(read(tenMarks44, '').pictures?.marks).toHaveLength(10)                                 // wrapped inside a mark: Claude Code at 44 columns, Codex at 40 and 80
expect(read(draftThenMark, '').pictures?.rest).toBe(read(draftAlone, '').pictures?.rest)     // the draft as it was
expect(read(strangersWords, '').pictures).toMatchObject({ marks: [], rest: expect.stringMatching(/^[0-9a-f]{16}$/) })
expect(read(cappedDraft, '').pictures).toBeNull()                                              // claude capped-draft-2.1.339-*
expect(read(codexTallBox, '').pictures).toBeNull()                                             // its first marks scrolled away
expect(read(claudePermissionOverMark, '').pictures).toMatchObject({ marks: [1], rest: '' })
expect(read(claudeOneBackspaceLater, '').pictures!.cursor).toBeLessThan(read(claudeTwoMarks, '').pictures!.cursor!)
expect(screen(claudePermissionOverMark).messageHold).toBe('draft_open')                       // #6173's reading: a mark alone is a draft too
expect(screen(claudePermissionAfterTheLastBackspace).messageHold).toBe('permission_open')
expect(read(marksAndWords, '[Image #][Image #]run-1').box).toBe('own')
expect(read(marksAndWords, '[Image #7][Image #8]run-1').box).toBe('other')
expect(read(marksAndWords, '[Image #]run-1').box).toBe('other')
expect(read(marksAndWords, 'run-1').box).toBe('other')                                         // as today
expect(submissionReading({ …reading, pictures: { marks: [1], rest: 'the words', cursor: null } })).toBe(false)
```

  And: every fixture both engines have today gives the same four fields as before.
- [ ] **Step 3: Run:** `npx vitest run src/engines src/core/engines src/core/leftInBox.spec.ts src/core/input.spec.ts src/lib/sessionInput.spec.ts`. Expected: FAIL on `pictures`.
- [ ] **Step 4: Implement.** `composerRows` says when its box is cut (`cut?: true`: Claude Code's capped rule, a draft taller than the
  pane, rows under a box nothing ends). Codex too: a box taller than the pane draws its `›` on the first row still in sight and leaves its footer out, and nothing
  else says that marks have scrolled away; a message without pictures there reads as before, by a test. **That a dialog stands over the box is #6173's reading,** `overDraft` in `claude/screen.ts`, `messageHold` `draft_open`, for a permission and a question: no second one here.
  It asks `claudeBox(…).typed` (`kit/pane.ts`), which takes a first row drawn dim or italic for the placeholder: a mark drawn so would read as an empty box there and in `readBox`.
  If the recordings show one, it is mended in `kit/pane.ts`; the new screens go into the row `over-draft` of `cli/src/engines/waitingScreens/claude.ts:249` either way.
  **Recorded: it misses the dialog where Claude Code draws its effort (`◐ medium · /effort`) on the row over the box,** and where the sentence is cut with `…`: mended first, as
  a pair of commits of its own that stands on `main` without this item. Task 8's exception for `draft_open` rests on it.
- [ ] **Step 5: Run again,** and `npm run typecheck`. Expected: PASS. **Step 6: Commit.**

---

### Task 4: The endings' names in the counts

**Effort:** medium · **Depends on:** nothing

**Files:** Modify `backend/src/types/productUsage.ts`, `cli/src/lib/productUsageContract.ts` (identical), `docs/product-measurement.md` (a row).
Test: `backend/src/lib/productUsage.test.ts` (119 holds the two files the same; no test in `cli/` does).

**Interfaces — produces:** `MESSAGE_PICTURE_ENDS = ['taken', 'question_open', 'not_taken', 'shown_twice', 'unknown_mark', 'not_ours', 'too_long',
'left_in_box', 'clipboard_failed', 'stopped', 'words_failed'] as const`, and the metrics `message_pictures_<claude|codex>_<end>` in
`PRODUCT_USAGE_METRICS`. One a message, its end; `left_in_box` beside another where something may still stand.

- [ ] **Step 1:** test that the 22 names are listed, and that a report with them is kept, as the account switch's test does (170-187). **Step 2:** `npx vitest run src/lib/productUsage.test.ts` in `backend/`, FAIL.
- [ ] **Step 3:** add the list, as `ACCOUNT_SWITCH_WHYS` is made (276, its names spread at 300). **Step 4:** run it and `src/lib/dialUsageContract.spec.ts` in `cli/`, PASS. **Step 5:** commit.

---

### Task 4a: A message without pictures, pinned as it is typed today

**Effort:** high · **Depends on:** nothing. It lands before anything of Tasks 5 to 10, or it pins the wrong thing.

**Files:** Create `cli/e2e/messageCalls.e2e.ts`. A pin has no red run: it passes on today's code, #6176's waits and looks in it, and must pass unchanged at the head.

- [ ] **Step 1: Write it.** A real daemon and tmux, a logging `tmux` first on its `PATH` (as `e2e/harness/tmuxGate.ts` does); a short message, one of many
  lines, and two in a row, into the stand-in Claude Code and Codex; the calls that touch that pane from the message to its turn, as a literal list.
- [ ] **Step 2: Run it ten times:** `npx vitest run --config vitest.e2e.config.ts e2e/messageCalls.e2e.ts`. Expected: PASS each time. A look repeated while the box
  settles is compared as one look, or the list would be the machine's speed.
- [ ] **Step 3: Note the time today:** `turnLatencyMs` p50 and p95 of `e2e/perf.e2e.ts` (387), three runs, in the commit's message. **Step 4: Commit.**

---

### Task 5: The clipboard says whether it is still ours, and the terminal's key takes its turn

**Effort:** xhigh · **Depends on:** Tasks 1 and 4a

**Files:**
- Modify: `cli/src/lib/osClipboard.ts:13-59,101-133`, `cli/src/lib/terminalStreamManager.ts:1068-1123` (`pasteImage`), `cli/src/architecture.coreFiles.txt`
  (+ `lib/clipboardTurn.ts`: the terminal's key, the core's own, and every agent's message share one clipboard)
- Test: `cli/src/lib/osClipboard.spec.ts`, `cli/src/lib/terminalStreamManager.spec.ts`

**Interfaces — produces:**

```ts
export type OsClipboardImageResult =
  | { state: 'written'; stillOurs?(): Promise<boolean>; done?(): void }   // absent where this system can't say
  | { state: 'unavailable'; reason: string } | { state: 'failed'; reason: string; code?: … }
export function writeImageToOsClipboard(pngPath: string): Promise<OsClipboardImageResult>   // the tool reads the file
export function picturesProved(): boolean   // asked each time, never kept
```

**Whose life says what.** `xclip` loads the picture and leaves a copy of itself to serve it, as today; that copy ends by itself when
anybody copies next, so nobody ends it, at most one of ours lives, and it outlives a stop of the daemon as today. It holds the error
pipe it inherited: the child's `close` event **is** its end, heard with no poll and no pid. So `exit` 0 stays "written", `close` becomes
"not ours", and `stillOurs` waits 20 ms, then answers. With a holder of ours from before, a write is `written` only once that one has closed
(1 s, else `failed`): `xclip` may exit before its copy owns the clipboard. With none of ours running, somebody else's copy lies
there, and a Ctrl+V too early would hand *that* to the agent while our holder lives: so it writes twice, and the first one's end proves the second. The picture is the tool's stdin as an open file, so the daemon
holds none of its bytes: ten of 8 MB cost nothing here.

- [ ] **Step 1: Write the failing tests** (`xclip` a small script of the test's own on `PATH`, never the real clipboard)

```ts
it('Linux: ours while the holder runs, not ours 20 ms after it ends', …)
it('Linux: written only once the holder of our last picture has ended; failed when it has not in 1 s', …)
it('Linux: after somebody else\'s copy it writes twice, and is `written` as the first of the two ends', …)
it('Linux: the file is the tool\'s stdin, and no byte of it is read here', …)
it('Linux: a tool that never exits is given up after 5 s and ended', …)
it('the daemon can exit with a holder alive', …)
it.each([[{ DISPLAY: ':0' }, true], [{ DISPLAY: ':0', WAYLAND_DISPLAY: 'w' }, false], [{}, false], [{ DISPLAY: ':0', WSL_DISTRO_NAME: 'U' }, false]])('proved %j: %s', …)
// terminalStreamManager.spec.ts
it('the picture key waits for a picture going in, then writes and presses', …)
it('the client hears `clipboard` as its key is in; the next turn starts 1 s later', …)
it('no turn within 15 s: TERMINAL_PASTE_IMAGE_FAILED, nothing written, the file gone', …)
it('the path way takes its turn only for the write', …)
```

- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** `pasteImage`: `clipboardTurn(write, hold(1_000), press, { until: now + 15_000 })`. No mark is known for the
  other agents, so the second is what they get to read it in; a write that failed holds nobody, so a computer without a screen is as fast as today. The Mac's branch stays as it is, without `stillOurs`: Task 12 brings it.
- [ ] **Step 4: Run** both and `src/architecture.spec.ts`. Expected: PASS. **Step 5: Commit.**

---

### Task 6: Files put down without typing, and the word `keepFiles`

**Effort:** xhigh (who may make the computer read a file) · **Depends on:** Tasks 2 and 5

**Files:**
- Modify: `cli/src/lib/pasteDropFiles.ts`, `cli/src/lib/terminalStreamManager.ts:46-55` (`PendingUpload.keep`), `:206-247` (deps), `:440-487`
  (`capabilities`), `:1164-1219`, `:1245-1289`, `cli/src/core/main.ts:1285` (the wiring), `cli/src/core/api.ts`
  (`RemoteClient.viewer`, `isOwnersPhone`), `cli/src/gateway/gateway.ts` (says it)
- Test: `cli/src/lib/pasteDropFiles.spec.ts`, `cli/src/lib/terminalStreamManager.spec.ts`, `cli/src/gateway/gateway.spec.ts`

**Interfaces — produces:**

```ts
// TerminalStreamManagerDeps: the owner's own app on a phone or in a browser, never a window here, another computer, a guest or a device
mayKeepFiles?: (connId: string) => boolean      // main.ts: isOwnersPhone(backend.remoteClient(connId))
// pasteDropFiles.ts
export function keepPicture(bytes: Uint8Array): Promise<string>              // …/picture-<uuid>.png
export function keepFile(name: string, bytes: Uint8Array): Promise<string>   // …/file-<8 hex>-<clean name>
export interface KeptMessage {
  words: string                    // the words, and under them the other files' paths
  pictures: readonly string[]
  ended(): void                    // its pictures go; its other files are let go to their day. Twice is once.
}
/** Null: no last line names a file kept here, so it is text. 'gone': one is no file any more, or a link, or they are more than 10. */
export function takeKept(text: string): KeptMessage | 'gone' | null
```

The names are forms of their own, which no upload of today makes: an older phone's text that ends in a path of the folder stays text, and
the phone's files are known after a restart too. `takeKept` looks at a text's last line before anything else, so a message without files
costs one comparison; with files it asks `lstat` once each, at once, so two messages keep their order.

Two things Task 2 leaves to this one. Its sweep takes only names it knows (`OURS`, `<8 hex>-…`), so the two new forms are added there, or
those files stay for good. And a name is cut at 120 characters, which in Chinese, Japanese or Thai are up to 360 bytes: Linux takes 255 in a
name, so such a file isn't put down at all, today too. Every name is cut at 200 bytes instead, from its front, never within a character.

- [ ] **Step 1: Write the failing tests**

```ts
it('keep: writes the file, types nothing, answers terminal_paste_file_result with its path, for a picture too', …)
it('keep from a guest, a device or a window here: accepted false, no chunk taken, never typed', …)
it('keep on a system not proved: accepted false', …)
it('keepFiles is said to the owner\'s phone on a proved system only; never read-only', …)
it('keep goes on while the agent changes host, and never waits at the move\'s gate', …)
// takeKept
expect(takeKept(`Fix it\n${pic1}\n${pdf}\n${pic2}`)).toMatchObject({ words: `Fix it\n${pdf}`, pictures: [pic1, pic2] })
expect(takeKept(`${pic1}\nFix it`)).toBeNull()                         // only the last lines
expect(takeKept(`Fix it\n${dropFolder}/1b4e28ba-report.pdf`)).toBeNull()  // today's name
expect(takeKept(`Fix it\n${dropFolder}/../picture-${uuid}.png`)).toBeNull()
expect(takeKept(`x\n${linkNamedLikeAPicture}`)).toBe('gone')
expect(takeKept(`x\n${pic1Deleted}`)).toBe('gone')
expect(takeKept(elevenPictures)).toBe('gone')
it('held until it ended: a sweep past 24 hours takes neither; then the picture goes at once, the file by its day', …)
it('the sweep takes a kept picture and a kept file by their day', …)
it('a long name in Chinese: 200 bytes at most, whole characters, its ending kept', …)   // today's paste too
```

- [ ] **Step 2: Run,** FAIL. **Step 3: Implement.** **Step 4: Run** both files and `src/sharing/`, PASS. **Step 5: Commit.**

---

### Task 7: What a message with pictures is compared by

**Effort:** high · **Depends on:** Tasks 3 and 4a

**Files:** Modify `cli/src/engines/kit/submission.ts:37-59`, `cli/src/lib/sessionInput.ts:610-612` (`fingerprint`), `:1578-1581` (`typedPrint`),
`cli/src/core/leftInBox.ts:170-181` (`turnStarted`). Test: `cli/src/engines/kit/submission.spec.ts`, `cli/src/lib/sessionInput.spec.ts`, `cli/src/core/leftInBox.spec.ts`.

**Interfaces — produces:** a message's `content` everywhere in the controller is what the box shows, `withPictures(n, words)`. `fingerprint` leaves out the
numbers and the spaces of the marks a text begins with, and nothing else. `typedPrint(submission, session, recorded)`, exported and used by both, asks the engine
about the record **after** its marks: Claude Code's paste envelope stands behind them. In `sentBehind`, words that `mayBecomePictures`
counts, kept pictures' paths and nothing else, may stand in the record as that many marks, as Task 3's rows show it; a path under words stays text.

- [ ] **Step 1: Write the failing tests,** the records those of Task 3's transcript rows

```ts
expect(fingerprint('[Image #3] [Image #4] run')).toBe(fingerprint(withPictures(2, 'run')))
expect(fingerprint('[Image #3] run')).not.toBe(fingerprint(withPictures(2, 'run')))
expect(fingerprint('see [Image #3]')).not.toBe(fingerprint('see [Image #4]'))                // only those it begins with
expect(sentBehind('a draft [Image #1] [Image #2] run', withPictures(2, 'run'))).toBe(true)
expect(sentBehind('[Image #1] run', withPictures(2, 'run'))).toBe(false)
expect(sentBehind('[Image #1]', `${dropFolder}/file-1b4e28ba-logo.png`)).toBe(true)            // Review Focus 5
expect(sentBehind('Use this logo', `Use this logo\n${dropFolder}/file-1b4e28ba-logo.png`)).toBe(false)   // no mark for it
expect(sentBehind('[Image #1]', `${dropFolder}/file-1b4e28ba-notes.txt`)).toBe(false)
it('a turn of two pictures and words, as Claude Code and as Codex record it: `started`, not `prompt_mismatch`', …)
it('one picture alone: `started`', …)
it('two pictures and words taken into a running turn by Claude Code: a `queued_command` attachment, no `user` line: read, as words are today', …)
it('words left in the box with pictures are taken when their turn begins', …)
```

- [ ] **Step 2: Run,** FAIL. **Step 3: Implement.** Texts with no mark at their start take the paths of today. **Step 4: Run,** PASS. **Step 5: Commit.**

---

### Task 8: Putting the pictures in

**Effort:** xhigh · **Depends on:** Tasks 3 and 5

**Files:** Create `cli/src/core/messagePictures.ts` (its line in `cli/src/architecture.coreFiles.txt` comes with Task 10, which is the first to load it: typing into an agent is the core's own work, and this is it for
pictures; apart from `core/input.ts`, so a message without any runs none of it), `cli/src/core/messagePictures.spec.ts` (`npx tsx scripts/gen-core-specs.ts`).

**Interfaces — produces:**

```ts
export type PictureEnd = 'question_open' | 'not_taken' | 'shown_twice' | 'unknown_mark' | 'not_ours' | 'too_long' | 'clipboard_failed' | 'stopped'
export interface PictureLook { hold: MessageHold | null; box: BoxPictures | null }   // one capture, read once
export interface PictureHands {
  look(): Promise<PictureLook>
  press(key: 'C-v' | 'BSpace', allowed: () => boolean): Promise<TerminalActionResult>   // asked again right before the key: the pane's lease can take seconds
  copy(path: string): Promise<OsClipboardImageResult>
  goes(): boolean            // no Stop since, and the daemon does not end
  pressing(): void           // right before the first Ctrl+V
}
export type PutPictures =
  | { end: 'taken'; marks: readonly number[]; clean: boolean }   // every mark there now; clean: the box was empty before
  | { end: 'untouched'; reason: string }                          // nothing pressed: told as a message that meets it today
  | { end: PictureEnd; left: boolean; hold?: MessageHold }        // left: something may still stand in the prompt; hold: a question's, as the last look read it
export function putPictures(files: readonly string[], policy: NonNullable<SubmissionPolicy['pictures']>, hands: PictureHands): Promise<PutPictures>
/** Backspace until no mark is left. False, and no key: not [clean], a hold other than `draft_open`,
 *  or anything but marks stands there. */
export function takeOut(clean: boolean, hands: PictureHands): Promise<boolean>
```

**One try,** the whole of it one turn at the clipboard, `until` the message's 60 s:
1. `apartMs` since the last press into this agent, waited for before the turn. Then the turn. While it waits for it, it looks once a second: a question ends the
   pictures, and a Stop, and the wait for the turn (`signal`). `state.pasting` stands all the while, and an answer from the phone would be refused after 5 s. By the same mark no other key
   of ours comes between two pictures: the late Enter of an earlier message (`resubmit`) waits for it to end, and no look at words Codex gave back (`typedBack`) starts under it (#6176).
2. Look. A question: end. A mark more than before this picture: a try before this one came late; ours if its `stillOurs()` says so, else `not_ours`.
   Otherwise not the box as it was: `unknown_mark`. A hold that passes, or no box read: no press, try again.
3. `copy`. Not `written`, or without `stillOurs`: `clipboard_failed`.
4. The same look again, then `goes()` and `mine()`, then `pressing()` and Ctrl+V. A key refused before anything was pressed: `untouched`.
5. Look every 50 ms, up to 1 s, until the box differs. Then in this order: not `stillOurs()` → `not_ours` · a question, `draft_open` too →
   `question_open` · one mark more, the rest the same → in · two or more → `shown_twice` · nothing new → the next try, 15 s after
   the first `not_taken` · else `unknown_mark`.
6. **A second key only for an engine that drops them** (`dropsKeys`: Codex, while it starts). Claude Code gets one for each picture: on a busy computer its mark can take over a
   second, and a second key would put the picture in twice. Its turn at the clipboard is kept until the mark shows, 5 s at most; the wait goes on to 15 s from the key. A failure
   meanwhile, with that mark still owed: `left`, as nobody can know.

A failure takes out what is there (`takeOut`), but after `unknown_mark`, `question_open` and `stopped`: no key, `left`. One exception:
`question_open` under the hold `draft_open` (#6173): Claude Code's own row, `Send or clear your message to answer`, stands over this box, so the keys are the box's and
nobody can answer until it is empty. There `takeOut` runs while the box holds our marks and nothing else, a look before each Backspace, never
another key, and it stops the moment that row is gone. The review reads this part by name.
**After each Backspace** the next one waits until the box has changed: a mark fewer, or the cursor further back (a space went). **Recorded** (Claude Code 2.1.358, 80x24 and
40x24): each press shows; n marks take 2n-1, the odd ones a mark, the even ones the space between two; one too many changes nothing and runs nothing. Codex 0.180.0 sets no
space, so a mark is one press, and its `cursor` is null: only a mark made from a path pasted alone has a space nobody sees, and none of ours is made so. On a slow computer a look 120 ms later still
shows the mark that is gone, and one key more would go to the dialog. **Not changed within 1 s: no other Backspace, `left`,** and the phone says that the picture may still stand
there. Never one more on a guess. **It is out** as the box reads empty, or, begun under `draft_open`, as the hold is `permission_open` or
`question_open`: Claude Code draws a dialog in the box's place only over an empty one. An agent that merely *says* that row, in a colour, over the box, gets the same keys: no
dialog stands there, and the box had them anyway. Past 60 s: `too_long`. `done()` always.
The pane's lock is held before the turn is asked for, never the other way round, and the turn's holder waits for no pane: no knot.

- [ ] **Step 1: Write the failing tests** against a stand-in box that the test drives, time by hand

```ts
it('two into an empty box: copy, press, mark, copy, press, mark; marks [1, 2]', …)      // the exact list of calls
it('Codex: 300 ms between two presses, waited outside the turn', …)
it('an agent that starts: pressed again each second, in at the third; every try its own turn', …)
it('nothing in 15 s: not_taken, nothing pressed after it, left false', …)
it.each(tries)('a question opens before press %i: that press is not made', …)            // 1, 2 and 15
it('a question between two: question_open, left true, no Backspace', …)
it('Claude Code\'s permission over the box with a mark: taken out, a look before each Backspace, left false', …)
it('that row goes before the last Backspace: no key after it', …)
it('the screen is a frame late: the mark is gone and the permission has the keys, the look still shows the old box for 800 ms: no second key', …)   // Builder09 reads it
it('a Backspace that takes a space: the cursor is further back, so the next goes', …)
it('nothing changes within 1 s: no key after it, left true, the marks stay', …)
it('the last mark goes and the permission stands in the box\'s place: out, left false, hold permission_open', …)
it('a question opens while it waits for its turn: question_open within 1 s, nothing copied, nothing pressed, and the next keeps its place', …)
it('ten marks and their spaces taken out under that row: under 4 s', …)
it('that row over a box with a mark and one letter more: no key, left true', …)
it('a permission without that row: no key, left true', …)
it('a stranger copies before the mark: not_ours, taken out, left false', …)
it('a stranger\'s words land in the box: not_ours, no key, left true', …)
it('a mark that comes after its try: ours if nobody copied since, else not_ours', …)
it('shown twice: both taken out', …)
it('something new without a mark, words Codex gave back too: unknown_mark, no key, left true', …)
it('a draft of the person\'s stays: a failure presses no Backspace, left true', …)
it('a Stop between two: no key after it', …)
it('60 s over all ten: too_long, and the turn is free', …)
it('two agents and the key at once: no write while another\'s mark is awaited', …)
it('a look that hangs: the next agent goes after 15 s, and this one presses nothing more', …)
```

- [ ] **Step 2: Run:** `npx vitest run src/core/messagePictures.spec.ts`, FAIL. **Step 3: Implement.** **Step 4: Run,** PASS, 100% of the file. **Step 5: Commit.**

---

### Task 9: The controller carries the pictures and tells the endings

**Effort:** xhigh · **Depends on:** Tasks 7 and 8

**Files:**
- Modify: `cli/src/lib/sessionInput.ts` (`QueuedInput` 228, `HeldInput` 241, `UnderWay` 254, `Typing` 279, `cutShort` 539, `take` 649, `submit` 1235, `submitNow` 1279, `scheduleWrite`
  1324, `answerAll` 2196, `typingOf` 2320, `injectLegacy` 2328, `putBack` 3226, `enqueue` 3231), `cli/src/lib/terminalTypes.ts:337`, `cli/src/lib/messageHolds.ts`
- Test: `cli/src/lib/sessionInput.spec.ts`

**Interfaces — produces:**

```ts
export type SubmitStep = 'waiting' | 'pictures' | 'pasting' | 'pasted' | 'entering'
export interface MessagePictures { readonly files: readonly string[]; readonly words: string }   // Typing.pictures?, never empty files
submit(sessionId, content, deliveryId?, receipt?, pictures?: MessagePictures | 'gone'): void        // content: what the box shows
MessageReceipt.became?(state: Became, words?: string, picture?: 'copied' | 'left'): void
export interface PictureFailure { end: PictureEnd | 'words_failed'; left: boolean }
export function picturesFailed(failure: PictureFailure): TerminalActionResult          // failed · not_started · `pictures_<end>[_left]`
export function pictureFailure(delivery: boolean | TerminalActionResult): PictureFailure | null
// messageHolds.ts
export function pictureFailedText(engine: string, failure: PictureFailure): { words: string; picture?: 'copied' | 'left' }
```

**From Tasks 7 and 8:**
- `fingerprint` counts the pictures and leaves their numbers out, so two messages of one picture each have the same one. "Is this the same message" (`observedStart` right after a paste, `ahead`, `lateStop`,
  `LeftInBox.turnStarted`) compares the numbers seen in the box as soon as they are known; `heldBefore` and `sentBehind` do so already with a content that holds them. `[Image #]` is any picture.
- A message Claude Code takes into a running turn has a `queued_command` row alone and opens no turn: `sent` when typed, `taken` when that turn ends, as words are today.
- A kept picture's path that is the whole of the words may become a mark: such a turn counts as `prompt_mismatch` today. It is the message all the same: `started`, and its words are let go in the box.
- After a failure `putPictures` keeps the pane until a mark still owed shows, 5 s after its key at most, then the time to take out. `left: true` covers every picture still in the box, not the owed one alone.
- `pictures` of a reading is null where the box can't show all it holds, and its `cursor` null where none is seen: not known, never "nothing there".

- [ ] **Step 1: Write the failing tests**

```ts
it('the pictures go with their message through the queue, a move\'s gate, a cancel\'s hold and the write behind another', …)
it('a second copy of a message already sent hears `sent`, its files gone or not', …)                 // Review Focus 1
it('gone: `invalid`, once, nothing typed', …)
it('as it starts going in, the phone hears `waiting` without words, once', …)
it.each(failures)('%s: refused with its words, never typed again', …)                                // no retry in injectWhenLeased
it('not_ours, taken out: became refused with picture copied, and no `error` frame', …)
it('left: became refused with picture left, whatever failed', …)
it('a stop of the daemon while pictures go in: `unknown`, and no key after its answer', …)            // cutShort('pictures') is null
it('a stop while it waits for its first turn: `restarting`, nothing pressed', …)                      // still 'waiting'
it('a stop as a failure ends with something left: refused with picture left, never "not sent"', …)
it('while an answer holds the pane nothing is copied or pressed, `waiting` is not told, and the 60 s have not begun', …) // `paneFree` (1105), before the try
it('a No ends the Codex turn the message went into, marks and words back in the box: told it waits there, never `taken`', …)   // `lookBack` (1701), on Task 3's recording
it('its outcome comes once for every ending', …)                                                     // what Task 10 hangs `ended()` on
```

- [ ] **Step 2: Run,** FAIL. **Step 3: Implement.** `gone` is looked at after `take`. The words: `question_open` with nothing left, today's for the `hold` of the last look, with its `question`, never `draft_open`'s ("with your message in its box", which it no longer is) ·
  anything left, "may still be in the agent's prompt" · `not_ours`, "Something else was copied" · every other end, "didn't take the picture". The count's outcome stays `paste_failed` (the backend knows it), the app hears `became`.
  `lookBack` compares the box with `awaitingContent`, which holds the marks' numbers (Task 10): what Task 3's recording shows decides whether that is enough.
- [ ] **Step 4: Run** it, `src/lib/sessionInputAnswer.spec.ts` and `src/core/inputRandom.spec.ts`, PASS. **Step 5: Commit.**

---

### Task 10: The door and the writer

**Effort:** xhigh · **Depends on:** Tasks 4, 4a, 6, 8 and 9

**Files:**
- Modify: `cli/src/core/input.ts:128-252` (`messageWriter`), `:530-547` (`submitAgent`), `:549-594` (`told`, `outcomeReceipt`), `:724-739` (`createMessageRequest`), `:813-873`
  (`createKeyRequest`, its names checked at 854-859), `cli/src/backendSocket.ts:298,1405-1406`, `cli/src/core/main.ts:1517,3332`, `cli/src/lib/{terminalKeys,terminalTypes,terminalBackendCoordinator}.ts` (`'C-v': 'ctrl-v'`;
  the pty host's `term/src/keys.rs` reads any `C-` name already)
- Test: `cli/src/core/input.spec.ts`, `cli/src/backendSocket.spec.ts`, `cli/src/lib/terminalBackendCoordinator.spec.ts`

**Interfaces — produces:** `messageProvider(payload, receipt, ownersPhone: boolean)`, set by `isOwnersPhone(sender.client)` beside the guest check, never read from the frame; `InputDeps.count?:
(metric: ProductUsageMetric) => void` (the type alone is imported). The door asks `takeKept` only for the owner's phone, an agent with `policy.pictures`, no `guest` on its row, and `picturesProved()`.

**From Task 8, for the writer:** `allowed` goes on to `keyTerminalAction(id, key, allowed)` · `takeOut` called by itself doesn't know the 60 s, so `goes()` holds them · after `taken`, a look of its own
before the words: a Stop, a question, the marks · `question_open`, `stopped` and `too_long` can come with nothing left · `hold` is absent once the question had gone by the last look · `untouched` gives the
pane's own reason, a passing hold's name, or `screen_unreadable`. And the line for `core/messagePictures.ts` in `architecture.coreFiles.txt`, before `core/messagesLink.ts`.

**From Task 9, for the door and the writer:**
- The door: `submit(id, withPictures(n, words), deliveryId?, receipt?, pictures?)`. `'gone'` is looked at after the copy check, and gives one `invalid` with its words. `typing.pictures` and `typing.shows` are there only for a message with pictures.
- The writer calls, in this order: `at('waiting')` as it begins with the pictures, at each try, after its first look (the app hears `waiting` without words, once; without this call it hears nothing and a copy isn't held off) ·
  `at('pictures', into)` from `hands.pressing()`, with the agent's process · `shows(content)` as soon as all are in, our own marks alone with their numbers (the last n of `taken.marks`), then the words · `pasting`, `pasted`,
  `entering` as today. The late Enter, the look after a No, `left` and a stop of the daemon all go by what `shows` said.
- `hands.goes()` holds `typing.goes()`, the Stop check and the 60 s.
- It returns `terminalActionNotStarted(reason)` for `untouched`, the only end that is tried again, and `picturesFailed({ end, left, hold })` for every other, a Stop after the first key too (`end: 'stopped'`), never `STOPPED_FIRST`.
- `outcomeReceipt` and `told` hand on `became`'s third argument and `waits()` without words. `NOT_DELIVERED` comes from `messageHolds.ts` now. A message with no `messageId` hears nothing of `copied`: no `error` frame goes out for it, so it hears it as today's error.
- The outcome comes once for every message, so its pictures are deleted there. A copy never deletes: one of a message still waiting names the same files.
- One count a message: a copy that is told the first one's outcome is not counted again.

- [ ] **Step 1: Write the failing tests**

```ts
it('two pictures and words: the look for a question, both pictures, the words by submitTerminalAction, one Enter', …)
it('no words: both looks, then Enter alone', …)
it('before Enter exactly the marks seen must stand there: one gone or one more, and it is held back, in_prompt', …)   // Review Focus 4
it('Claude Code\'s permission over the marks and the words: Enter goes in, as for words alone (#6173); one mark more there, held back', …)
it('the same with the words drawn as a paste\'s label: Enter goes in where the box was empty before the first picture, held back over a draft', …)
it('the late Enter, `resubmit` and `LeftInBox.look` (its `draft_open` too): over the very marks that went in; one changed for another, none', …)
it('an answer while pictures go in: the question ends them, the marks are out, the answer goes in within its 5 s', …)
it('logo.png under Files with no words, made a mark by the agent: up to mayBecomePictures(words) marks more are right; under words, one more is not ours', …)   // Review Focus 5
it('a box cut short by long words can\'t show its marks: they were all seen right before the paste, so Enter goes in', …)
it('the words\' paste is refused after the pictures: words_failed, taken out, never put in twice', …)
it('a question holds its Enter: kept with the numbers seen, sent once it is gone; another picture alone there is not sent', …)
it('a picture alone, the one before it still unconfirmed in the box: typed, not taken for it', …)                       // Review Focus 2: no left.again() with pictures
it.each(['a guest\'s phone', 'a window here', 'another agent', 'a guest\'s agent', 'an agent of another kind', 'a system not proved'])('%s: the lines are typed as text', …)
it('the message\'s pictures are deleted at its ending, whatever it is, its other files not', …)
it('one count a message, `left_in_box` beside it where something may stand; the log names no path', …)
it('agent_keys refuses C-v: no agent reads the person\'s clipboard with a key', …)                                       // INVALID_REQUEST
```

- [ ] **Step 2: Run** them, FAIL.
- [ ] **Step 3: Implement.** `messageWriter`, only with `typing.pictures`: after the first look `putPictures`; then `submitTerminalAction` with `pictures.words`, its `beforeEnter` today's `settled()` and the marks; with no words the
  same `beforeEnter`, then Enter by `keyTerminalAction`. `left.typed` gets the marks with their numbers, and so does `awaitingContent` as soon as they are in: the late Enter compares
  with it. `settled()` (168-206) compares the box with the marks seen and the words, not with `text`, under `draft_open` (192-195) too, where its `typedOver` (167) is for pictures `clean` with every mark
  seen: the capture right before the paste holds the marks, and would never read as empty. `submitTerminalAction` stays called once in this file.
- [ ] **Step 4: Run** the specs, `src/architecture.spec.ts` and Task 4a's `e2e/messageCalls.e2e.ts`, its list not touched, PASS; the perf runs again: p50 and p95 within the spread of Task 4a's three. **Step 5: Commit.**

---

### Task 11: End to end with the stand-ins

**Effort:** high · **Depends on:** Task 10

**Files:** Create `cli/e2e/messagePictures.e2e.ts` (Linux), `cli/e2e/harness/fakeClipboard.ts` (an `xclip` on the daemon's `PATH`: takes the picture into the test's folder, stays until the next copy). Modify
`cli/e2e/harness/fakeEngine.mjs` (Ctrl+V draws `[Image #n]`, Backspace takes one, Codex's 250 ms window and its start that takes none, a permission over Claude Code's box; its permission itself and the answer to it are there, `e2e/answerBehindMessage.e2e.ts` drives them). The phone is `e2e/harness/relayPhone.ts`: a window here may not keep.

- [ ] **Step 1: Write the tests,** each `messageId`'s outcomes and what the engine was given asserted: two pictures, a file and words · a picture alone · three agents and the terminal's key at once · a question before, between and after, **and its answer from the phone goes in** · a question while another agent has the clipboard ·
  a copy in between (`copied`, no `error` frame) · an agent that starts · the daemon stopped between two pictures (`unknown`; the next daemon's message waits for a box it reads empty) · a guest's phone and a shared tab's message with
  the owner's path in it (typed as text, the file untouched) · the same `messageId` twice · no file of the message left at the end.
- [ ] **Step 2: Run** on Linux: `npx vitest run --config vitest.e2e.config.ts e2e/messagePictures.e2e.ts`. What fails is fixed where it lives, with a test there. **Step 3: Commit.**

---

### Task 12: A Mac says `keepFiles`

**Effort:** xhigh · **Depends on:** Tasks 1 and 10. Its own commit, last; it lands only with its proof green, and may go out with a later CLI.

**Files:** Modify `cli/src/lib/osClipboard.ts:67-89,129-133` (`copyPictureOnMac` in place of the AppleScript, for the terminal's key too: one way), `cli/vitest.e2e.macos.config.ts` (`MACOS_E2E_FILES`, which `src/testing/e2eOsCoverage.spec.ts` checks), `cli/src/architecture.coreFiles.txt`
(+ `lib/macClipboard.ts`: the only reader of a Mac's count). Create `cli/e2e/pictureClipboardMac.e2e.ts`. Test: `cli/src/lib/osClipboard.spec.ts`.

- [ ] **Step 1: Write the proof on the general clipboard.** It runs only where `GITHUB_ACTIONS` is `true` on a Mac: that Mac is nobody's. Real Claude Code 2.1.358 and Codex 0.180.0 from npm into the test's folder, P0's stand-in model, tmux, our own
  write: two pictures in order, ten runs each agent; a stranger's picture and words between write and mark, 16 runs each: never taken for ours; the picture key once. **Actions → CLI end to end → Run workflow** on the branch runs it (its macOS job). No account and no key goes there, the stand-in model only.
  A change this needs under `.github/` is a pull request of its own with its two security reviews, before the core commits.
- [ ] **Step 2: Write the failing unit tests:** `picturesProved()` on a Mac · `mac_clipboard_empty` as today where a user has no window session (#5085), after which this computer stops saying `keepFiles` until a write works again.
  And the terminal's key calls `done()` once its agent has had its second: the tool waits to be asked, and each paste would leave an `osascript` behind until the daemon ends.
- [ ] **Step 3: Run,** FAIL. **Step 4: Implement. Step 5: Run,** PASS, and the workflow green. **Step 6: Commit.**

---

## Verification

**End to end,** each against a daemon of the test's own (docs/development.md#isolated-end-to-end-testing), test accounts only, nothing of a person's Harness, no production:

1. **Real agents on Linux.** The CLI built from the head, real `xclip`, a virtual screen, real Claude Code 2.1.358 and Codex 0.180.0, P0's stand-in model, in a container without a network; the phone is the test's own (`relayPhone.ts`), through a real daemon.
   P0's cases, 10 runs each agent, what the model got read as P0 read it. More than P0: a paste over 1,000 letters behind two pictures · Review Focus 2 and 5 · a permission between two pictures and over ten marks, answered from the phone: it gets the answer and no other key · the daemon stopped between two · one desktop with a clipboard manager running
   (does every picture read "not ours"?). No workflow runs it: local, in a container.
2. **The whole end-to-end suite** once on the branch: **Actions → CLI end to end → Run workflow**, which has Task 11's file on Linux and Task 12's on a Mac.
3. **A message without pictures:** Task 4a's list unchanged, and `turnLatencyMs` p50 and p95, three runs at the base and three at the head, one machine, nothing beside them.
4. **The slow and the cut line** of P0 with `keep: true`: nothing typed, and nothing left past the folder's day.
5. **On a phone,** with the phone's part, before its release: a real Mac and a Linux desktop, both agents. **Needs the person.** Not for this CLI's release, as no phone uses `keepFiles` yet.

**What PR CI does not run** (docs/validation-and-release.md): the CLI coverage gates, `npm run test:core` on macOS (every core task); the full end-to-end suite (2 above). Not touched: `test:harnessd` and the other gates' areas, serial and shell specs, Codex hook trust, the
Desktop, Harness Device. A guest's harness (`npm run test:guest-real`): not needed, as a guest's agent never takes this way (Tasks 6 and 10 test it).

**Local gates** (`python3 scripts/local-checks.py --list <the paths above>`): `cli-core` (`npm run test:core`, macOS).

**For Found:** no workflow runs real agents on Linux with a screen (check 1).
