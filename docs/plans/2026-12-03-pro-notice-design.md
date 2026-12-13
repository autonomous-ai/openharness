# Harness Pro: Needs you cards

Status: approved by the PM on 2026-12-03 (A1 to A4 as proposed; the round's `agent.open` checked). Written against `origin/main` `e84c06665a`;
every line number below is of that head.

Mockup Diego approved on 2026-12-03 ("ok roi do", v3): `devices/harness-pro/mockup/pro-notice/index.html` in the main
checkout (gitignored). Its frames 0 to 16 are the screens this builds; where this document and the mockup differ, the
mockup wins and this document is fixed.

## Why

The round dial shows each Needs you card on a page of its own, with Reply and Clarify, and the person answers from the
dial (docs/plans/2026-11-30-notice-reply-design.md, docs/plans/2026-12-02-notice-long-design.md). The Harness Pro still
shows a card as a question on the agent's face and in Notices, cut at 240 bytes, with no way to answer it but at the
computer. Diego (2026-12-03): the same flow on the Pro, one card a page, and since the Pro's glass is wider, larger and
easier to read.

## What Diego decided (2026-12-03)

- The round's rules: one card a page, newest first, a new card takes the screen, Reply and Clarify, straight to the
  agent's face once the words reached it, set aside with ✕, a swipe up from the bottom edge or the side button.
  **Replaced (Diego, 2026-12-11, #5179, pick B):** ✕ means "I know": the row goes from every dial and nothing reaches
  the agent (docs/plans/2026-12-11-pro-needs-ignore-design.md). The swipe up and the side button still set aside.
- **✕ top right** on the card page.
- **k/N just above the Reply / Clarify buttons**, centred.
- **No bell and no count on any agent screen or on Home**: the agent screens stay as they are today. An agent with a
  card shows today's asking face, its question in the speech bubble. **Replaced (Diego, 2026-12-08):** a card never
  shows on its agent's face, which keeps the agent's last recap, as on the round dial; the card is in Notices and on its
  page. Only a wait or a pane question asks.
- **Every gesture stays as the Pro has it today**: a swipe up from the bottom edge goes Home from an agent's screen or
  its recap (and goes back from Notices); a pull down from the top opens Notices. The cards come back from Notices:
  each card is one `asks` row, and a tap on it opens that card's page.
- No new words.

## Decided by the PM for Diego (2026-12-03)

| # | Point | Decision |
|---|---|---|
| P1 | How the card looks | the Pro's paper letter (`#F4EEE3`, ink `#1F1A14`), Inter Regular 36 on 46 px, as the recap draws |
| P5 | A Harness pane question | its page says `Tap to open`; a tap shows that agent's screen on the Pro, as a tap on its Notices row does today |
| P6 | The 5 s toast | none for a card, a wait or a pane question: the card takes the screen instead. A finished turn's news keeps its toast |
| — | Reply and Clarify while the agent works | they go, queued behind its turn (CLI 0.7.13+, #4725); a busy agent is no refusal and has no frame |

## Decided by the PM (2026-12-03), from the author's picks

| # | Point | Decision |
|---|---|---|
| A1 | Home's Notices card, which shows today how many Notices rows there are (`ph_overview.c:345`, `pod_notice_count`) | stays as today: it counts Notices' rows, the cards among them. It is today's Home, not a bell |
| A2 | A `--proceeding` card (its agent goes on without the person) | not an asking face: the agent's face stays its working or resting one. Its page has no buttons and no `Answer in` line, as the round (`ui_habitat.c:2511`). It is still a Notices row |
| A3 | Curly quotes, dashes and the other marks the round draws (`cli/src/cable/roundGlyphs.ts`) that the Pro's faces lack | the three faces that draw a card's text gain them, as a per-face extras table (`scripts/gen_fonts.py`): `ph_rg_36` (the page), `ph_sb_34` (the asking face), `ph_sb_32` (Notices). 19 code points: U+2013 2014 2018 2019 201C 201D 2022 2039 203A 2717 and U+0132 0133 0138 013F 0140 014A 014B 0152 0153. Estimate: about 10 KB of flash (4 bits a pixel, rows with ink only, about 200 B a glyph at 36 px); the plan's font task prints the measured bytes and the app's size against `ota_0` |
| A4 | A `ring` lost on the link (the beep) | not repaired: `resync` sends the rows again, so a lost row still takes the screen, but a beep already told is not told twice |

### Decided by the PM for the plan (2026-12-03)

| # | Point | Decision |
|---|---|---|
| Q1 | Who asks, with `needs` on | an agent that holds a row that does not proceed, or a stored question from a pane question's `question` frame (as today). A library status of `question` alone is not asking (it has no words). Since 2026-12-08 (Diego): a wait or pane row, never a card, so a card alone no longer refuses the agent's voice |
| Q2 | The mark in the name row | the Pro's 44 px engine logo (no new size baked) |
| Q3 | `Answer in <where>` and `Tap to open` | `ph_sb_32` (the Pro has no 30 px face) |
| Q4 | A tap on a pane question's page | when the Pro holds the agent: the screen is set aside and the agent's screen shows, as a Notices row tap does today (`agent.open` without `id`, a move as today); when it does not: `agent.open {agentId, id}` and the page stays, as a card's tap |
| Q5 | The check on a real Pro | held for Diego (2026-12-04 morning): no flash, no staging or real backend tonight; the list of what to try is the Testing section's "On a Pro" |

## The flow (the mockup's frames)

| # | Screen | Rule |
|---|---|---|
| 0 | An agent with a card, on its own screen | today's asking face: the ASK pet, its newest row's line in the speech bubble (3 rows, `ph_sb_34`), unchanged. Since 2026-12-08 (Diego): its own face and last recap, as on the round dial; only a wait or a pane question shows the asking face |
| 1 | A card arrives | its page takes the screen over whatever was there (but the guards below), newest first; ✕ top right; `k/N` above the buttons when there are two or more |
| 2 | A long card | the letter scrolls under a vertical drag; fades at the top once scrolled and at the bottom while there is more; the name, ✕, `k/N` and the buttons do not move |
| 3 | A swipe sideways | the next or the previous card; a Codex card has Reply alone, centred |
| 4 | A card with no buttons (`act: ""`) | `Answer in <where>`; a pane question `Tap to open`; a proceeding card nothing (A2) |
| 5 | Reply | today's listening screen for the card's agent; a tap ends it and sends; the side button cancels |
| 6 | Reply reached | that agent's screen; never back to the page |
| 7 | Nothing heard | back on the same page, the green button reads `Again` until the page turns |
| 8 | Clarify pressed | `Sending`, both buttons dim until the answer |
| 9 | Clarify reached | that agent's screen |
| 10 | Clarify not sent | the daemon's line above the letter (`Not sent. Try again.` or its own words), the letter one row lower |
| 11 | No answer in 80 s | `No answer. Check your computer.` in the same place |
| 12 | Set aside (swipe up from the bottom edge, side button) | back to what is under it, as today |
| 12a | ✕ | with a daemon that names `needsIgnore`: the row goes from every dial, `k/N` one less; the next row that does not proceed, after it first, then before it, opens by itself, even one that waited in Notices alone; with none, back to what is under it, never the agent's screen; with an older daemon, as row 12 (#5179, Diego's pick B) |
| 13 | Pull down from the top | today's Notices; each card, wait and pane question is one `asks` row, newest first |
| 14 | A tap on an `asks` row | that row's page |
| 15 | The link is lost | the letter greys, both buttons dim; nothing takes the screen |
| 16 | No cards | Notices says `Nothing new`, as today |

## The cable

The Pro says `needs: "v1"` in its hello, beside the names it says today. The daemon then treats it as it treats the
round dial (devices/harness-pro/docs/cable.md section 2, "`needs: "v1"`" to "`clarify` and `clarify.result`"):

- `welcome.features` lists `needs` and `needsText` to any dial (`cableSession.ts:1650`): 13 names to a Pro today, under
  the 16 the firmware reads (`cableSession.spec.ts:7461`). cable.md's "11 names" and "10 other names" are out of date and
  are fixed.
- The `needs` frame (8 rows, newest first, `total`), `needs.text` both ways, `clarify` and `clarify.result`,
  `agent.open` with `id`, `voice.begin.replyId`. Frame shapes and limits as cable.md has them.
- A needs dial gets no `question` frame for a card or a wait, and no Notices row of one in `notif.replace`. A pane
  question keeps its `question` frame and its `notif.replace` row.
- `ring`, `take`, `once`, `act` and `where` are decided by the daemon; the Pro draws what they say.

Two daemon changes, both because the Pro is not the round dial:

1. **`resync` sends `needs`.** The Pro's link loses bytes (cable.md section 7) and a `needs` frame is up to 7,936 B; the
   daemon sends a list only when it changed (`NeedsDial.last`, `needs.ts:251`), so a lost one would stay lost.
   `resync()` (`cableSession.ts:3574`) ends with `syncNeeds(true)`. `resync`'s rate limit (once per 2 s) holds. A4.
2. **A tap on a card moves no focus.** The Pro says `agent.open` for a swipe (`cableSession.ts:1881-1888`: `moved`). An
   `agent.open` that carries a row `id` is a tap on that row: `moved` is false, so the focus record and
   `desiredFocus` stay. The rest of a tap (`pickApp(app, 'notice')`, the open, `focusAgent`) is unchanged. The round
   dial does send `agent.open` with `id` on a card's tap (`ui_habitat.c:3532`, `cable_client.c:357-366`), but `moved`
   is already false for it: `moved` needs `swarmMembers` (`cableSession.ts:1884`), set only by `swarms: 'members-v1'`
   in the hello (`:1604`), which the round's hello never says (`cable_client.c` has no `members-v1`). So the round's
   behaviour does not change; a daemon test holds it (a round dial's `agent.open` with and without `id` moves no focus
   record, as today).

Nothing else in the daemon changes. The core does not change.

## Firmware (Harness Pro)

### The rows

The round's `needs.c/h` (`devices/harness-device/firmware/main/ui/habitat/`, pure C11) is copied into the Pro's tree,
as the Pro's cable files were (`docs/port-inventory.md`; `test/test_tree_isolation.py` forbids a path to
`harness-device`), with `test_needs.c`. The copy:

- replaces the round's `ht_lv_line_t` with the Pro's own line type;
- takes the Pro's scroll geometry instead of the round's 43 px pitch and 258 px window (`needs.c:324`): 46 px a line,
  a window of 372 px (8 lines), 326 px while the daemon's line shows (7 lines);
- keeps the rows, their states (behind, ahead, opened, aside), the page, the guards' check, the dead time, the one send
  at a time, the 80 s, the `Again` mark, the daemon's line and the two whole-text slots;
- drops what the Pro does not call (the bell's count, `ht_needs_bell`).

In `test/run.sh` it builds in the cable task's group (1 KB frame cap), its buffers static, as on the round.

### The cable (`main/cable/pro_cable.c`, `pro_cable.h`, `cable_features.c/h`)

- The hello says `needs: "v1"` (`test_pro_hello.py` holds the key list).
- `welcome.features` `needs` and `needsText` become feature bits. A welcome without `needs` forgets every row, also a
  keepalive welcome (before `session_up`'s early return, `pro_cable.c:900`).
- `needs`, `needs.text` and `clarify.result` are read as the round reads them (`cable_client.c:1186-1248`): a row with
  a field missing or too long is dropped whole; a frame with no `items` array keeps the rows there are.
- Sent: `needs.text {id}` (only with both features), `clarify {id, requestId}`, `agent.open {agentId, id}`, and
  `voice.begin` with `replyId` for a Reply's voice alone (`main/audio/pro_recorder.c`, `pro_voice.c`).

### Who asks

One function answers whether an agent asks and with which words; the face (`ph_agent.c`), tap-to-talk (`asks_here`,
`pod_model_eff`), the voice gate's `Answer its question first.` (`pro_app.c:658`, `s_quest`), Notices and Home's count
read it. With `needs` on, an agent asks while it holds a row that does not proceed (A2), its words its newest such
row's line, or while it has a stored question from a pane question's `question` frame (Q1). The rows are read at each call, so a turn event that clears today's stored question (`pod_model.c:466-475`,
`505`) does not clear it. A `question.close` does not clear an agent that still holds a row. Without `needs`, it is
today's stored state. A pane question's `question` frame still sets the stored state as today, and on a needs session
files no unread entry, raises no toast and no beep (its row rings instead).

### Notices (`ph_inbox.c`)

With `needs` on, the asking rows are the `needs` rows, one per card, wait and pane question, in the frame's order
(newest first), each with its agent's pet (from the row's `engine`), name and `asks`, its line in two rows. Then the
unread entries of agents that hold no row, as today an asking agent's entries are hidden. `N new` counts what is
listed. A tap on a row opens that row's page. Without `needs`, Notices is as today.

### The card screen

The card screen is drawn over the nav stack, not pushed on it: the stack holds 4 frames and Home, tab, agent and Notices
fill it, and Talk only rewrites an agent's frame (`pod_nav.c:111-115`, `250-254`). So:

- While it is up, it is what the glass shows and what touch reaches. What changes the stack (a host `focus` and
  `pod_nav_follow`, `pod_nav_follow_tab`, `land` and `pod_nav_open_app`, `pod_ui_start`) changes only what is under it.
- Set aside, the glass shows what is under it.
- Its Reply's recording is drawn by the screen itself, as today's listening scene (`ph_talk.c`) for the row's agent name
  and engine, so a card whose agent the Pro does not hold can be answered.
- Reached, the screen closes and the nav follows the agent (`pod_nav_follow`) when the Pro holds it; else the next
  page, else what is under it.

Layout (720 x 720, mockup frame 1):

- The engine's 44 px logo (Q2) and the agent's name, `ph_sb_32`, centred, y 24..80.
- ✕ top right: a raised pill 84 x 56 at x 612, y 24 (`#2C2826`, rim `#47413C`), the cross drawn as two strokes (no
  face has U+2715).
- The letter: x 40, w 640, from y 100, at most 428 px high (to y 528), radius 34, padding 28 / 34, text `ph_rg_36` on
  46 px: 8 lines. A short card is a short letter. With the daemon's line shown, the line sits at y 100..146
  (`ph_sb_26`, ink `#EFE7DE`, centred, cut with `…`) and the letter starts at y 146, at most 382 px high.
- Fades of 28 px at the letter's clip edges: at the top once scrolled, at the bottom while there is more.
- `k/N` (`ph_sb_26`, muted `#8F8790`), centred at y 546..590, when `total` is 2 or more; `k` is the page's place,
  `N` the frame's `total`. The notice pill covers it while it shows.
- Buttons at y 604, 84 high, 290 wide: Reply (rim `#3EE05B`, fill `#1D3320`, text green) at x 60 and Clarify (fill
  `#2C2826`, rim `#47413C`, ink) at x 370; Reply alone at x 215. Dimmed to 40% while a send is out or the link is down.
- No buttons: `Answer in <where>` or, for a pane question, `Tap to open`, `ph_sb_32` muted (Q3), centred at y 604..688; a
  proceeding card nothing.
- The link down: the letter `#D9D3C9`, its ink `#6D665C`.
- Which text: the row's line until the whole text lands (`needs.text`), then the whole text.

Touch on the screen:

- A vertical drag that begins on the letter scrolls it, pixel by pixel, clamped; it is no tap and sends no `scroll`.
- A horizontal swipe, by today's rule (`pod_glue.c:245-247`), turns the page; at either end nothing moves.
- A swipe up from the bottom edge (a start at or below `POD_BOTTOM_Y`, a travel of `POD_EDGE_SWIPE`) sets aside. A
  contact that began on a button and moves past the tap slop presses nothing.
- ✕ sends `needs.ignore` when the daemon names `needsIgnore`, and the row goes as row 12a says; with an older daemon
  it sets aside. The side button sets aside.
- A tap on the letter or the name sends `agent.open {agentId, id}`; the page stays. On a pane question's page, Q4.
- Reply starts the Reply's recording; Clarify sends `clarify`.
- For 0.7 s after a page came by itself, no touch and no side button press takes effect.
- A pull down from the top does nothing on the screen.

A scrolled page goes back to the top when set aside; a page turned to keeps its own place while the screen is up.

### Taking the screen

A row the daemon says may take the screen (`take`) opens its page once, when none of these holds: the link is down, a
firmware update runs, today's Talk screen is up (recording or sending), the card screen is up, a finger is down, the
last touch is under 2 s old. A row that cannot take it then waits and takes it when they clear. A row arriving while
the screen is up only raises `N`. Taking it wakes the glass. A row with `ring` beeps (the Pro's beep, which mute stops,
at today's rate limit) and wakes the glass.

The UI's next wake (`pod_glue.c:616-642`) includes: the end of the 2 s quiet for a row waiting to take, the end of the
dead time, the 1 s `needs.text` retry, and the 80 s Clarify.

### Reply

Reply starts the screen's recording for the row's agent, with `replyId`. The voice gate (`block_reason`,
`pro_app.c:632-662`) keeps its refusals for the link, an update and an offline machine; it does not refuse a Reply for
an asking agent, a terminal or a missing voice capability, since the row's `act: "v"` says a voice takes it. Then:

- While the recording or its send is out, a list that drops the row does not close the screen.
- Reached (`voice.transcript`): the screen closes and the agent's screen shows, as above.
- `Didn't catch that` (the daemon's exact words, as `ui_habitat.c:5670` compares them): back on the page, Reply reads
  `Again` until the page turns.
- Cancelled (the side button): back on the page.
- Any other `voice.error`: back on the page if its row is still there, else what is under the screen; its words in the
  notice pill (3 s), as today.

### Clarify

Clarify sends `clarify {id, requestId}`, a fresh `requestId` a press. `Sending`, both dim. As on the round
(`ui_habitat.c:5043-5062`), the press keeps its agent and its request beside the send, since the daemon takes the row
out of its list before it answers:

- When the row goes, the screen moves on as after any send (below).
- `ok: true` within 80 s, with no touch and no other page or screen since the row went: that agent's screen when the
  Pro holds it; when it does not, as on the round (`ui_habitat.c:5057`), the next page, else what is under the screen.
  A touch or another page or screen since the row went: nothing moves.
- `ok: false`: the daemon's `message` above the letter until the page is left or the next press, if the page is on
  the glass.
- 80 s and no answer: `No answer. Check your computer.` there.

### After a send, and rows that go

When the page's row goes and no other row may take its place, the screen closes to what is under it; when another row
stands there, the contact in progress is cancelled. But for a Reply under way (above).

## Old and new

| Pro | Daemon | What happens |
|---|---|---|
| this firmware | this CLI | the cards, as above |
| this firmware | a CLI that knows `needs` but not this branch | the cards; a lost `needs` frame waits for the next change, and a tap on a card moves the dial's focus record as a swipe |
| this firmware | a CLI before `needs` | the welcome has no `needs`: today's question frames, as today |
| today's firmware | this CLI | no `needs` said: as today |

## Losing the link

The rows and the screen stay while the link is down (greyed, buttons off, nothing takes the screen). The next welcome
with `needs` and the `needs` frame after it replace them; a welcome without `needs` forgets them. A Clarify out when the
link goes keeps its 80 s.

## Where the code goes

| File | Change |
|---|---|
| `cli/src/cable/cableSession.ts` | `resync` sends `needs`; `agent.open` with `id` is no move |
| `devices/harness-pro/firmware/main/pod/` | the copied `needs.c/h`; the model's rows and who asks (`pod_model.c/h`); the screen's state beside the nav (`pod_nav.c/h`) |
| `devices/harness-pro/firmware/main/pod/home/` | the card screen (new file); `ph_view.c`; `ph_inbox.c`; `ph_agent.c` and `ph_overview.c` if who-asks needs a new call there |
| `devices/harness-pro/firmware/main/app/` | `pod_glue.c` (touch, take, dead time, next wake), `pro_app.c`, `pro_app_api.h` (Reply gate, voice results, Clarify, pane question alerts) |
| `devices/harness-pro/firmware/main/audio/` | `pro_recorder.c`, `pro_voice.c`: `replyId` |
| `devices/harness-pro/firmware/main/cable/` | `pro_cable.c/h`, `cable_features.c/h` |
| `devices/harness-pro/firmware/scripts/gen_fonts.py` | the marks of A3 |
| `devices/harness-pro/firmware/main/CMakeLists.txt`, `test/run.sh`, `test/pod_render.c`, `test/golden.sh` | the new files, tests and screens |
| `devices/harness-pro/docs/cable.md` | "round dial alone" becomes both; the two daemon changes; the welcome's count |

## Design (docs/feature-design-rules.md)

1. **Growth.** No new record anywhere. On the Pro, in RAM: 8 rows (about 0.5 KB each) and two 960 B text slots, replaced
   by each frame, forgotten at a welcome without `needs`.
2. **Concurrency.** The Pro's cable task hands frames to the app under the lock the other frames use today; the UI reads
   the rows in its tick. The daemon's devices process is single-threaded.
3. **Read cost.** One more `needs` frame at each `resync` (at most once per 2 s); `needs.text` as on the round (4 asks a
   second at most). Drawing: the screen redraws only while it scrolls or changes; its draw time is measured (Testing).
4. **Scale.** 8 rows on the glass, `total` up to 999 for `k/N`, as the round.
5. **Compatibility.** "Old and new" above. The round dial's frames do not change.
6. **Migration and rollback.** None. A Pro OTA back to the previous firmware says no `needs` and gets today's frames.
7. **Audience.** A card's text goes only to the Pro holding its row, as to the round dial; never in a log.
8. **Identity.** N/A: the daemon answers its own dial over the cable, and Reply and Clarify go as the person, as on the
   round.
9. **Failure.** A refused or failed send keeps the card and says why (`Not sent. Try again.`, the daemon's words,
   `No answer. Check your computer.`). A lost `needs` frame is repaired by `resync`. A malformed row is dropped whole.
10. **Platforms.** The daemon change runs on macOS, Linux and Windows with no OS-specific code. The firmware is the
    Harness Pro (ESP32-P4).

Measures: none new. The daemon's waiting-card counts already count a Pro's Reply and Clarify, through the same frames as
the round's.

## Testing

Each behaviour test-first at its layer:

- Daemon (`cableSession.spec.ts`): a Pro that says `needs` gets a `needs` frame; its `resync` sends the `needs` frame
  again, unchanged rows included; an `agent.open` with `id` from a Pro moves no focus and one without still does; a
  round dial's `agent.open`, with `id` and without, moves no focus record, as today;
  "old and new" gains a Pro with `needs`.
- Firmware host tests (`devices/harness-pro/firmware/test/run.sh`, run by PR CI):
  - the copied `test_needs.c`, with the Pro's scroll geometry;
  - `test_pro_cable.c`: the hello, the features, a keepalive welcome without `needs`, `needs` rows kept and dropped by
    the round's rules, `needs.text`, `clarify.result`, and the frames sent (`clarify`, `needs.text`, `agent.open` with
    `id`, `voice.begin.replyId`);
  - `test_pod_model.c`: who asks (rows, a proceeding card, a turn event, a `question.close`, no `needs`);
  - `test_pod_nav.c` / `test_ph_glue.c`: take and its guards, the dead time, ✕ (`POD_A_NEED_IGNORE`: `needs.ignore`
    and the next row, or set aside with an older daemon), the bottom-edge swipe and the side button set aside,
    sideways turns, a vertical drag scrolls and is no tap, a tap on the letter sends `agent.open`, a pull down does
    nothing, a host `focus` while the screen is up changes only what is under it, a row tap in Notices
    opens its page, Reply and Clarify outcomes go where the flow says, the next wake;
  - `test_ph_views.c`: the screen's parts (✕, `k/N`, buttons, `Answer in`, `Tap to open`, a proceeding card, the line,
    offline, the fades), Notices with rows, the asking face from a row;
  - `test_pro_hello.py`, `test_pro_voice_gate.py` (the Reply's gate), `test_pro_recorder.py` (`replyId`),
    `test_fonts.py` (A3).
- Screens: `pod_render.c` gains the screen (short, long at the top and the end, one button, none, the line, offline),
  the next row after a ✕ (`need:ignored`) and what is under the last (`need:ignored:last`), and Notices with rows;
  `golden.sh` records their hashes (macOS arm64, as CI's `pro-golden`).
- Numbers: the screen's draw time per frame while scrolling, from the host render, beside today's Notices; the app's
  size against `ota_0` (CI `pro-firmware-build`), before and after.
- On a Pro: held for Diego (Q5), on a dev build the PM builds from the final SHA (this child builds and flashes
  nothing): a long card read to its end, pages turned both ways, Reply, Clarify, ✕ (the row goes from every dial), the
  bottom-edge swipe, the side button, a row tap in Notices.
- Platforms: the CLI on macOS, Linux and Windows (CI); the Pro's host tests on Linux (CI) and macOS; the Pro firmware
  build (CI `pro-firmware-build`).
