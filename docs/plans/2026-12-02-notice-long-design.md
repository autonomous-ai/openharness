# The round dial: a long Needs you notice, scrolled

Status: approved by the PM on 2026-12-02; the plan has its go. Builds on #4710 (`feat/notice-reply-daemon`) and #4711
(`feat/notice-reply-firmware`); no code starts before both are merged, and this branch merges `origin/main` first.

Written against `origin/feat/notice-reply-daemon` `3e7ba3ba3d` and `origin/feat/notice-reply-firmware` (merge of main
`9cc19465c5`). Every line number below is of those heads. Read them again after the two merge.

Mockup Diego approved on 2026-12-02 ("mockup ok rồi đó"):
`devices/harness-device/mockup/notice-reply/long-text.html` in the main checkout (gitignored). Its "Open points" L1 to L6
are taken as written there, but for L1's numbers, which Diego changed at 10:45: **480 letters and 956 bytes**.

## Why

A Needs you notice is cut at 120 letters, four lines on the round dial. An agent that has to say what is going on, the
options and its pick, says too little, and the person has to go to the computer to read the rest. Diego: four times the
words on the notice page, scrolled to read.

## What Diego decided (2026-12-02)

- A notice is at most **480 letters and 956 bytes** (four times 120 and 239). The suggestion (`--suggest`) stays as today:
  40 letters, at the line's end.
- The notice page: **no machine · age row**. The agent's mark and name sit right under ✕ (row top y 54). The text window
  is y 94..352: six lines of Inter 30 on 43 px, 340 px wide, as today's lines, and it scrolls vertically. The name does
  not move while the text scrolls.
- **No scroll bar.** Only fades: at the bottom while there is more below, at the top once scrolled.
- The green button reads **Reply**, not Voice, on the notice page.
- A horizontal swipe still turns pages, ✕ still closes, a tap on the text still opens the agent's app. A vertical drag
  must be told apart from a tap and from the edge gestures.
- The list behind the bell, the agent's face and the Harness Pro keep the short line (239 bytes, ending in `…`); only the
  notice page shows the whole text. The list still shows the machine and the age.
- Reply and Clarify quote the whole text (up to 480 letters) to the agent.
- Scrolling counts as a person having seen the page (C7).
- The list frame (8 rows, under 7,936 B) cannot carry long texts: the whole text travels in a frame of its own, only for
  the page on the glass and the next one. An older dial ignores it and shows today's page. An older daemon with a new
  dial: the short line.
- The dial skill's "the ask, in one line" changes; its new words go to Diego through the PM before they are final.
- Clarify and typing stay off; no constant that turns them on changes.

## Decided by the PM (2026-12-02), from the author's picks

| # | Point | Decision |
|---|---|---|
| N1 | `Again` after a recording that heard nothing | stays `Again`: it says what the button does next |
| N2 | The daemon's one line (`Not sent. Try again.`, `No answer. Check your computer.`, a route's sentence) sat in the machine · age row, which is gone | while it shows, it stands at the top of the text window: row top y 94, Inter 20, `#eaeaf0`, 340 px wide like the text's lines, until the page is left or the next press, as it stood in the machine row. The scrolled text window then starts one line (43 px) lower, y 137..352, five lines, and its clip and fades move down with it; the text scrolls in what is left, and goes back to y 94 when the line goes. The name row keeps the agent's name. Not the name row: it is only ~276 px wide there, and both `No answer. Check your computer.` (327 px) and `Not sent. Its session changed.` (293 px) fit only lower down (the glass is ~374 px wide at y 94). No font is added and no copy changes. A rarer line wider than 340 px is cut with `…` (PM, 2026-12-02) |
| N3 | How the text moves | pixel by pixel under the finger, as the mockup; the compositor gains a vertical clip and a fade (below) |
| N4 | Edge gestures | the notice page has no pull from the top today (that pull is on an agent's face, `ui_habitat.c:3730`); it has a swipe up from the bottom edge (`start_y >= 400`) that sets the page aside (`:3736`). Both stay as they are. Only a vertical drag that begins on the text's target scrolls; the target grows to the window (x 60..406, y 94..352; today y 110..351, `inbox_arrows`), and a tap there still opens the app |
| N5 | `harness device notify --list` | prints the short line, as today: its answer is capped at 8 KB (`NOTICE_LIST_ANSWER_MAX`) and six long cards would not fit |
| N6 | Waits (an outside agent's hook) and pane questions | keep the short line; only a `notify` card has a long text |
| N7 | Where a short notice's text starts | at y 94, under the name, as the mockup draws it (`drawLong`); no longer centred on the glass. While N2's line shows, at y 137 under it |

### Decided by the PM for the plan (2026-12-02)

| # | Point | Decision |
|---|---|---|
| Q1 | The draw-time numbers | a timing pass in `test_touch_ui.py` prints µs a frame of the needs page while scrolling, run on #4711's head and on this branch; no dial needed |
| Q2 | Where the fades sit | at the clip's edges (90..118, 320..348; 133..161 at the top while N2's line shows), so no clipped row shows unfaded |
| Q3 | Whole texts while the page is off the glass | both slots kept while the page's own Reply recording, draft or message covers it; both freed when the notice screen closes (✕, set aside); asked again when it opens |
| Q4 | A scrolled page shown again | back at 0 after ✕ or set aside; its place kept when it comes back from its own Reply or message screen |
| Q5 | `needs.text` rate | an ask for an unknown id counts toward the 4 a second; each log word at most one line a second |
| Q6 | The eval's token-free suites | where a `*.spec.ts` file under `cli/evals/dial-skill/` pins the skill's old words or the 120-letter quote, only that pin is updated; no scenario, grader, rubric, baseline, `flow/` or held-out file is touched, nothing is run with tokens; anything else stops for the PM |
| Q7 | `ht_need_t.age_s`, `received_ms` | removed, as nothing reads them once the age leaves the page; the incoming row's `ageS` is still checked |

## A notice's two lines

`harness device notify` composes **two lines** from the same question, suggestion and state:

- **the line**: today's, `composeNotice` at 120 letters and 239 bytes, unchanged. It is what the drawer, the bell's list,
  the agent's face, the Harness Pro, `--list`, the old `question` frames and every older dial show.
- **the whole text** (`full`): the same composition at 480 letters and 956 bytes. Sent only when it differs from the line: a
  notice the line cut, by letters or by bytes (120 letters can pass 239 bytes, `dialNotice.ts:8,51`).

Both keep the suggestion whole at their end: the question is what is cut (`fitQuestion`), as today. The opening
(`Waiting · `, `Proceeding · `) and the suggestion's label (` · Suggest: `, ` · Doing: `) are the same in both.

`cli/src/lib/dialNotice.ts`: `composeNotice` takes its two limits as an argument with today's as the default;
`NOTICE_FULL_MAX_CHARS = 480`, `NOTICE_FULL_MAX_BYTES = 956`. `noticeLine` (the listener's check that the command cleaned
the text) takes its letter limit the same way. One composition, two limits: no second way to compose.

### The listener

`noticeHandler` (`services/devicesListener.ts:552`) takes an optional `full`: a string that is non-empty, equals
`noticeLine(full, 480)`, is at most 956 bytes, is longer than `text`, and starts with `text`'s opening state (the same
`noticeKind`); anything else refuses the whole message, as a malformed `text` does today. `NOTICE_MAX_BYTES` goes from
2,048 to 4,096 (the longest message: `text` 239 B, `full` 956 B escaped to at most 1,912 by quotes and backslashes, a
128-character session id and a 64-letter folder, under 3 KiB). `NoticeAsk` (`dialNotice.ts:131`) gains `full`.

An older daemon ignores `full` (it reads `text` alone) and shows the line: the release ships the CLI and the daemon
together. A message over its 2,048 B (only a long text full of quotes or backslashes: `JSON.stringify` does not escape other
letters, so four-byte letters stay near 1.5 KB) is refused there and reads
`no dial`, until the daemon restarts on the update.

### The desk

`notices.ts`: a card keeps `full` beside `line` (`Pending`, `StoredNotice`, `NeedCard`, `NeedRow`, and the pin:
`ReplyPin` from `Notices.pin`, `notices.ts:371-374`, which `replySends.ts:41,65` hands on as `ReplyCard`), cleaned the
same way (`fitBytes(roundDrawable(full))`; `fitBytes`, `notices.ts:144`, takes its byte limit, 239 by default), absent
when the card has none. What reads it:

| Reader | Reads |
|---|---|
| the `needs` row's `text` (`cable/needs.ts:136`) | the line, as today |
| the new `needs.text` answer (The cable) | `full` |
| Reply's and Clarify's quote (`noticeReply.ts`, through the pin) | `full`, else the line |
| `NoticeLimits.take` (the same words within 10 minutes; `ask.text` today, `notices.ts:284`) | `full`, else the line: two long notices that share their first 120 letters are two notices |
| `--list`, the drawer, `question` frames, the Pro | the line |

`noticeReply.ts` `replyQuote` cleans with `noticeLine(text, 480)`, so the quote is never cut below the whole text.

### The file

`dial-notices.json` keeps `full` on a card that has one (`noticeFile.ts` `isStoredNotice`, `known`): a string,
1..956 bytes. A card without it reads as today. `NOTICES_FILE_MAX_BYTES` goes from 32 KiB to 96 KiB, the worst case
of 20 cards: each with 4 keys of 160 letters, an escaped line of 478 B, an escaped `full` of 1,912 B and its other
fields is under 4 KB, so 20 are under 80 KB and `write()` never drops a card for size (`noticeFile.ts:161`). A test
writes and reads back that worst case.

An older daemon reading the new file drops `full` (`known` keeps its own fields) and shows the line; a file over its
32 KiB is dropped whole there (`long`), which only a downgrade with many long cards open can meet.

## The cable

All in `cable/needs.ts`, `cableSession.ts` and the firmware; `CABLE_PROTO_VERSION` stays 3, the hello does not change,
and the `needs` row gains no field: today's worst `needs` frame is 7,921 B of its 7,936 (`needs.spec.ts:836-846`), so
even a one-letter flag would pass the cap.

**`welcome.features`** gains `needsText`, only beside `needs` (a dial that said `needs: "v1"`, to a daemon that answers
`needs.text`). A round dial then gets at most 11 names (10 today), and no welcome of any dial carries more than 13, of the 16 the
firmware reads (`cable_features.c`); the tests hold both. `CABLE_FEATURE_NEEDS_TEXT` on the dial.

**`needs.text`, dial to daemon**: `{t: "needs.text", id}`, `id` a `kind: "card"` row's id (1..15 B). Sent only while
`needsText` is on, for the page on the glass and the page after it (Which text is drawn).

**`needs.text`, daemon to dial**: `{t: "needs.text", id, text}`, `text` the card's `full`, else its line, 1..956 B,
cleaned as the row's `text` is (`roundDrawable`, `dialText`'s white space). Always answered for a card of this session's
last `needs` frame, so the dial knows a short card has nothing more and asks no more. The longest frame is under 2.1 KB
(the dial reads frames to 8,192 B, `cable_frame.h:69`). An id that is no card of that frame: nothing is sent and the log
says `cable: needs.text · unknown` (a fixed word, never the id). At most 4 answers a second a session; a faster ask is
dropped with `cable: needs.text · fast`. `NeedsDial` (`needs.ts:194-199`, which keeps the last frame as JSON and a `told`
map) keeps beside it the last frame's cards, id to `full` or line, 8 at most. A `needs.text` ask is not use of the dial.

An older daemon (#4710 alone) sends no `needsText`, so a new dial never asks it. An older dial never asks.

The table goes to `devices/harness-pro/docs/cable.md` section 2 beside `needs`, as a round-only part the Pro does not
say, and section 5's list of ignored messages gains `needs.text`.

## The page

Positions are the mockup's (`NEW`, `BTN`). The list behind the bell (`render_focus_inbox`) does not change.

| Part | Where | What |
|---|---|---|
| ✕ | x 203, y 16, 60 × 32 | as today |
| mark and name | row top y 54, 32 tall, centred | as today's second row, but fitted to its own run box at that row (276 px, inside the glass's ~288 px chord there, so a 39-letter name stays inside the glass; PM, 2026-12-02) where today it was 340 px near y 135; never moves with the text, and stays while N2's line shows |
| text window | y 94..352, 340 px, centred lines | Inter 30 on 43 px lines, `#d6d6d2` (`#8a8a99` offline), word-wrapped as `ht_lv_label` wraps; the whole text when the dial holds it, else the row's line |
| fades | 28 px at the window's top edge, at its bottom edge | the top one once the text is scrolled more than 1 px; the bottom one while more than 1 px is left below |
| pills | y 362, as today | `Reply` (was `Voice`) and `Clarify`; `Again` and `Sending` as today; the touch areas as today |
| count | y 416 | as today |

No age is drawn on the page, so the page's minute timer (`render_needs` `s.timer_at`, and the `NEEDS` term of the timer
check, `ui_habitat.c:1380`) and `ht_needs_age` (`needs.c:237`), which nothing else calls, go.

### Scrolling

- The text's height is its lines × 43. Shorter than the window (six lines or fewer): no scroll, no fade, the page as the
  table says. Longer: the scroll runs from 0 to height − 258.
- A vertical drag that begins on the text's target moves the text 1:1 with the finger from where the contact began,
  clamped at both ends; no fling, no rubber band. The axis locks after 12 px (`gestures.c:27`); the text then catches up
  the whole travel at once. The direction follows the dial's reversed-scroll setting as every other drag does.
- The gesture's axis decides (`ht_gesture_t.axis`, as the other carousels): horizontal turns the page, vertical scrolls,
  no motion is a tap. A contact that moved is never a tap (`ht_gesture_end`), so a scroll never opens the app.
- A drag that begins on a pill, on ✕ or at the bottom edge (y ≥ 400) does what it does today (N4).
- The scroll is a row's, kept by its id (rows move under the carousel, `ui_habitat.c:4752-4764`), not by page. While
  pages slide each is drawn at its own scroll, so a scrolled page sliding off does not jump. When the carousel settles
  on another page, the page left goes back to 0; one it settles back on keeps its place. A row whose whole text arrives
  while it is on the glass keeps its scroll (at 0, the usual case, the text grows past its fourth line).
- C7: a scroll is a touch on the page that is past its dead time, so it marks the page seen (`ht_needs_saw`, at the
  contact's end, `ui_habitat.c:3562`) with no new code; a test holds it.
- The physical button, the voice screen and every other way off the page are as today.

### Which text is drawn

The dial holds **two whole texts**, each of a card row's id: the page on the glass and the page after it (the next row
of `needs`, none past the last). On every page change, every `needs` frame and every `needs.text` answer the dial frees
a slot whose id is neither, and asks for each of the two that is a card with no slot. A slot records its ask: one ask in
flight an id; no answer in 1 s, it asks once more; no answer to that, it waits for the next page change, `needs` frame,
`needs.text` answer or replug. So an answer for one card asks again for the other's missing text once its last ask is
1 s old, within the same limits (PM, 2026-12-02). A page with no whole text yet draws its row's line, so an older daemon, a lost frame or a slow answer draws
what today's dial draws. A swipe back to the page before shows its line until its answer lands (a few ms on the
cable).

## Firmware (round)

- `ui/habitat/needs.c`, `needs.h` (pure, host-tested): the two slots (`id[16]`, `text[960]`, the ask's time and its
  retry), which ids they should hold, what to ask for, and each row's scroll (offset by id, clamp, back to 0 when left).
  No LVGL, no FreeRTOS, no heap.
- Layout: a whole text's lines laid out once when it lands, kept with its slot, not laid out each frame: a variant of
  `ht_lv_label` with its own line array (today's holds 320 B and `HT_LV_LINES` 5 lines, and `lv_layout` stores only
  those, `terminal.c:467`), for up to 48 lines of a 960-byte text (Inter 30's widest letter is ~30 px, so 480 letters
  can need ~44 lines of 340 px). Past 48 the rest is not drawn.
- A line is copied into its run whole letter by letter: a run holds 127 B (`HT_TEXT_BYTES`), and today's copy
  (`ui_habitat.c:2142`) can cut a UTF-8 letter in half; the same fix serves the short line.
- The compositor (`terminal.c`, `terminal.h`): a proportional text run may carry a vertical clip (`y0..y1`), its glyph
  rows outside it not drawn (two clamps in `prop_raster`, `terminal.c:1747-1749`), and `ht_run_bounds` (`:1036`)
  returns the clipped box. The clip is in run space: a line run sits 4 px above its line box (`css_line`), so the window
  94..352 is the clip 90..348, and the first line's accents are not cut at rest. A new **fade** run darkens what is
  under it toward the ground over its height (28 px, linear), dispatched in `ht_raster` (`:1856`) and blended over the
  strip with the panel's byte order as `:1766` does; it has a fixed slot after the text runs, an empty run painted `BG, BG` when hidden, so it never paints over the text (PM, 2026-12-02).
  No cache is keyed by a proportional run's content. A scroll moves every line's `y`, which takes the banded damage path
  (`:1155`).
- Runs: every page draws 7 line runs (a scrolled window shows parts of 7 lines; a page at rest leaves the seventh
  empty), each at its own scroll, and a mark and a name (the machine run goes): 3 × 9 = 27, plus ✕ 2, arrows 2, pills 4,
  count 1, fades 2: 38 of `HT_RUNS` 40 (today 30, `ui_habitat.c:2240`). A test counts them at the worst case.
- `cable_client.c`: `needsText` in `welcome.features`; `needs.text` read (an id that is no card row, or a text that does
  not fit 960 B or is empty, is dropped whole) and sent.
- Memory: two slots and their layouts, plus a 960 B buffer that cleans a text off the cable reader's small stack: about
  3.7 KB in PSRAM BSS (PM, 2026-12-02). Nothing written to flash. No new setting.
- `Voice` becomes `Reply` on the notice page only.

## Old and new

| Dial | Daemon | What happens |
|---|---|---|
| #4711 | this | `needsText` ignored, no `needs.text` asked: today's page, four lines and `…` |
| this | #4710 | no `needsText`: the new page (name under ✕, six lines, `Reply`) with the short line |
| this | this | this spec |
| Harness Pro | any | unchanged |
| any | older than #4710 | as #4710's spec says: no `needs` at all |

## Losing the link

A `needs.text` answer lost: the page keeps drawing the line until the next page change, `needs` frame, `needs.text`
answer or replug asks again. Unplugged: the slots go with the session's rows.

## The dial skill (Diego, 2026-12-02: these words)

`cli/src/devices/dialSkill.ts` and the skill file it writes:

- description: `harness device notify "[the ask, one line]"` → `harness device notify "[the ask, a few sentences]"`
- body: `"<the ask, in one line>"` → `"<the ask: what you need and why, a few sentences>"`

No dial skill eval runs with a real Claude Code or Codex in this work; only the eval's suites that spend no tokens, when its files are touched.

## Late decisions (Diego 2026-12-02, after trying 0.7.9 + 0.1.7)

Diego tried the released CLI 0.7.9 and round firmware 0.1.7 on a real dial: the agent's face kept the notice's bubble
(`Waiting · …`) under its name with the bell at 1, and the dial stayed on that face. Two changes, built in this branch.

**D1. A Needs you notice takes the screen even when the person is with its agent.** A `--waiting` notice, or one with no
flag, on a dial that says `needs` takes the screen also when the daemon holds the person present (`rule:present`). This
reverses the 2026-11-30 choice ("no taking the screen while the person sits with the agent"). The sound stays as it is:
a present notice does not ring. `--proceeding` still never takes the screen. An agent's own wait and pane rows keep
today's present rule, as D1 names notices alone.

- Today a present card is `needQuiet` and gets no `newAt`, so it neither rings nor takes, and `Needs.cardRow` sets
  `takes: !proceeds && !present`. Now, on a dial that says `needs`, a present card is made new (`newAt`) so it may take
  the screen, with a mark kept in the daemon's memory alone that keeps it from ringing: the frame carries `take` and no
  `ring`, and gains no field. A card row's `takes` is `!proceeds`.
- Unchanged: its rouse at its turn's end with the person gone rings as today, and the hour's limits count as today.
- The firmware already takes the screen on `take` with no `ring`; a check in `test_touch_ui.py` holds it from the
  agent's own face.
- `docs/product-measurement.md`: `dial_notice_present` still counts a notice held quiet; on a dial that says `needs` it
  now takes the screen with no ring. No count is added.

**D2. At its agent's next turn start, the agent's face stops showing the notice's bubble.** The card stays behind the
bell and on its page until it is answered, `--done`, or closed for any reason there is today; only the agent's face lets
it go from the new turn on.

- A dial that says `needs` is never sent the card as a question frame: its face draws the card from the card's `needs`
  row (`question_prompt` and `is_question` in `ui_habitat.c` fall back to `ht_needs_of`). So D2 is the firmware's alone;
  the daemon does not change and no row gains a field (PM, 2026-12-02, after T20 found the first design could not work).
- When the dial hears `turn.started` for an agent, that agent's face stops drawing the `needs` cards it holds then: each
  such row carries an `off` flag in `needs.c`, kept by id across frames. One comes back on the face only when its row rings again (the rouse at a
  turn's end with the person gone) or as a new row (a new id). The bell's count and the notice page do not change. A mark
  goes with its row: when the row leaves a frame, on a replug, or at `ui_needs_forget`. Only a new turn marks: the daemon
  sends `turn.started` again within a turn (each processing card, the footer, `remind`), and those do not mark. One
  still marks when the dial holds no turn under way for that agent (after a reboot, or past the 25 s busy fuse).
- Old and new: D2 needs the new firmware. A round dial on 0.1.7 with the new daemon keeps the bubble through new turns,
  as today; D1 and D3 need only the new daemon.

**D3. Clarify is on (Diego, 2026-12-02 ~14:00, his pick "A").** Without running the wording trial again on a real
Claude: the Clarify words are the ones there are (C1, the 2026-12-01 mockup), which Diego accepted. It follows task 4.6 of
`docs/plans/2026-11-30-notice-reply-plan.md`, with one change by the PM:

- `NOTICE_RULES` stays, with its `rules` door through `Needs` and `services/devices.ts`, and reads `{ clarify: true }`,
  so turning Clarify off again is one line in one CLI release (the PM's promise to Diego). Its comment says why: on
  without the trial, kept to turn off fast. Clarify is Claude Code's alone (C6). Typing stays off.
- One count of its own, `dial_notice_waiting_claude_clarified`: a waiting card Clarify ended, with no answer. It is in the
  CLI's contract (`cli/src/lib/dialUsageContract.ts`, `cable/dialUsage.ts`), the backend's allowlist
  (`backend/src/types/dialUsage.ts`) and its daily review (`backend/src/analytics/dailyDialReview.ts`), in this branch.
  The backend is released before the CLI (the PM's).
- Docs: `docs/cli.md` and the plugin's README (the answer `not needed`, the second look's fifth condition), and
  `docs/product-measurement.md` (the new count, and that #4704 counts a Stop report of a Clarify turn that asks as an
  ask that did not ring).
- **Known limit** (PM, 2026-12-02): a Clarify pressed less than 5 s after its session started, or resumed in a new
  process, is not held quiet. The devices' look at the machine is kept up to 5 s, so the agent's rest is not known yet,
  and any doubt is no: that turn's notice rings, as one does without Clarify. It is rare, since a card is read well after
  its session began, and it stays as it is.
- An end-to-end case with Clarify on. No dial skill eval with a real Claude Code or Codex. The firmware does not change:
  its Clarify button follows the row's `act`.

## Where the code goes

| File | Change |
|---|---|
| `cli/src/lib/dialNotice.ts` | the two limits; `composeNotice` and `noticeLine` take them |
| `cli/src/devices/notice.ts` | compose and send `full` |
| `cli/src/services/devicesListener.ts` | `full` checked; 4,096 B |
| `cli/src/cable/notices.ts`, `noticeFile.ts` | `full` kept, filed, read as the table says; the file at 96 KiB |
| `cli/src/cable/noticeReply.ts` | the quote of `full` |
| `cli/src/cable/needs.ts`, `cableSession.ts` | `needsText`; the last frame's cards; `needs.text` answered |
| `cli/src/cable/replySends.ts` | the pin's `full` handed on |
| `cli/src/devices/dialSkill.ts` | the skill's new words |
| `devices/harness-device/firmware/main/…` | `needs.c/h`, `cable_client.c`, `ui_habitat.c`, `touch_habitat.c` if the drag needs it, `terminal.c/h` |
| `docs/cli.md`, `devices/harness-pro/docs/cable.md`, the 2026-11-30 notice-reply design ("The screen", "The cable") | the words that change |

The core does not change. No new process, component, datastore or service.

## Design (docs/feature-design-rules.md)

Reviewed revision: `3be15fb755` (approved by the PM, 2026-12-02); `12798f010b`, after D1 to D3 (the devcrew final review).
Reviewer: the PM; the devcrew reviewer. Each line: answered / N/A because …

**The long notice (`full`, `needs.text`)**

1. **Growth.** No new record.
   - A card's `full` (at most 956 B) is deleted with its card: answered, `--done`, its agent leaving, 24 hours, or the
     last dial's unplug for a Harness agent.
   - `dial-notices.json` holds at most 20 cards, under a 96 KiB cap (the worst case is about 88 KB).
   - In the daemon's memory: one `full` a card, and each dial's last frame's card texts (8 at most), replaced at each
     frame sent and emptied at each greeting.
   - On the dial: two 960 B slots, freed when the screen closes, on a replug, or at a welcome without `needsText`.
2. **Concurrency.** The daemon's devices process is single-threaded: the desk, the file's one atomic writer and the
   dial's text map change in one turn of the loop. On the dial, the reader task and the UI touch the slots only under
   `display_lock`.
3. **Read cost.**
   - A `needs.text` answer is one frame under 2.1 KB, from the map in memory, with no disk read.
   - The `needs` frame does not grow: the worst case stays 7,921 B of 7,936 (test).
   - The whole text is cleaned only when it is read.
4. **Scale.** At 10x (200 cards) the file's cap and `NOTICES_PENDING_MAX` bound it first. The asks are bounded at
   4 a second a dial; `cable: needs.text · fast` is the log that warns first.
5. **Compatibility.** Above, "Old and new":
   - every pair of dial and daemon shows a page, with the short line where the whole text cannot come;
   - an old daemon ignores `full` on the listener;
   - an old dial never asks;
   - an old file reads as before.
   - Every reader of the line keeps it: `--list`, the drawer, the question frames, the Pro, the face.
6. **Migration and rollback.** No migration. A previous CLI reading a file with `full` drops the unknown field and keeps
   the card. The previous firmware ignores `needsText`.
7. **Audience.** `full` goes only to the dial that holds its row and, quoted, to the agent that rang it. It is never in
   a log, an error or a count.
8. **Identity.** N/A because nothing runs as anyone: the daemon answers its own dial over the cable.
9. **Failure.**
   - A lost or slow answer: the page draws the line; the dial asks once more after 1 s, then again at the next page
     change, frame, answer or replug.
   - A refused notice: `notify` exits non-zero, as today.
   - A bad file: it is dropped as `shape`, logged by its word.
10. **Platforms.** The CLI and daemon run on macOS, Linux and Windows with no OS-specific code here. The firmware is the
    round dial (ESP32-S3).

**D3: Clarify on, and `dial_notice_waiting_claude_clarified`**

1. **Growth.** One more count name in the dial's day counts (`dial-usage.json`, 35 UTC days, 128 KiB) and in the
   backend's dial usage rows, kept as long as those rows are (the 396-day TTL).
2. **Concurrency.** N/A because the count is added where the other waiting outcomes are, in the same single-threaded
   table.
3. **Read cost.** N/A because one name more in the same report; the daily review adds one line.
4. **Scale.** A count of cards: it grows with cards, at most 20 pending and 20 an hour a computer.
5. **Compatibility.**
   - An older backend refuses a report holding the new name, so **the backend is released before the CLI** (the PM).
   - The contract is one file, byte for byte the same in the CLI and the backend (test).
   - The review reads the name only for Claude Code.
6. **Migration and rollback.** Clarify is turned off again by one line, `NOTICE_RULES.clarify`, in one CLI release.
   With it off, the name is never sent, and the backend keeps accepting it.
7. **Audience.** The counts are fixed names and numbers with no content or identifiers, under the dial usage rules that
   are there.
8. **Identity.** Clarify asks the agent through the route its session takes today, as the person.
9. **Failure.** A Clarify that cannot reach the agent answers `Not sent. Try again.` on the dial, and the card stays.
10. **Platforms.** As the dial's other routes: Claude Code outside a pane, on macOS, Linux and Windows.

## Testing

Each behavior test-first at its layer:

- CLI: `dialNotice.spec.ts` (the two limits; the suggestion kept whole in both), `notice.spec.ts` (`full` only when it
  differs), `devicesListener.spec.ts` (a `full` the command would not send is refused; 4,096 B), `notices.spec.ts` and
  `noticeFile.spec.ts` (`full` kept, filed, read back; an old file; the limits' identity), `noticeReply.spec.ts` (480
  letters quoted whole), `needs.spec.ts` (the last frame's cards; the frame's worst case unchanged), `cableSession` spec
  (`needsText` only beside `needs`, 11 names at most to a round dial; `needs.text` answered for a card, the line for a short one,
  nothing for an unknown id, 4 a second; the old dial that never asks).
- Firmware host tests (`make device-test`): `test_needs.c` (slots, asks, scroll clamp and reset),
  `test_cable_needs.py` (`needsText`, `needs.text` in and out, a text that does not fit, the retry), `test_touch_ui.py` (a vertical drag
  scrolls and is no tap; a horizontal one turns the page; a tap opens the app; the bottom-edge swipe sets aside; a scroll
  marks seen), the run count, the fades at top, middle and end, `Reply`.
- Numbers: the needs page's raster time per frame while scrolling, before and after, from the host layout bench.
- On a dial: a dev build of the round firmware flashed by the PM (this child flashes nothing), a 480-letter notice read
  to its end, a short one, a page turned both ways, a tap, ✕, the bottom-edge swipe; and a #4711 dial against this
  daemon. Held for the PM.
- Platforms: the CLI on macOS, Linux and Windows (CI); the firmware's host tests on macOS and Linux; the round dial.
- Local gates PR CI does not run: `npm run test:core` (`services/devicesListener.ts` is in its area) and
  `make device-test` (PR CI's `firmware-checks` runs only the `test_*.py` files, not `run.sh`'s C tests). A workflow
  that runs `run.sh` on pull requests is proposed in the final report, not made in this branch.
