# Round dial: Needs you as an orange ring and a bubble pill (#4940)

## Goal

On the round dial, Needs you is impossible to miss, and the blue bell is gone. While one or more Needs you rows wait,
the home face shows an orange ring round the edge of the glass, pulsing slowly, and an orange pill at the bottom: a
dark speech bubble with an orange "?", then the number waiting. A tap on the pill opens the Needs you screen at its
first row. With nothing waiting there is no ring and no pill. Ordinary notices (an agent finished) no longer show on
the round at all.

Why: the boss, 2026-12-08, found the notices too hidden behind the bell. Diego approved the design on 2026-12-09 after
five mockup rounds, at size ×1.5 (`devices/harness-device/mockup/needs-visible/index.html`, v5, gitignored, in the
main checkout).

## Decisions (PM, 2026-12-09)

1. Removed: the blue bell (`focus_bell`), the pet's bell bubble on the Working face (focus.c THE ALERT, the pet's
   `alert_scene` and the code-drawn blue box of a pet without one), and the counting of ordinary notices
   (`notice_unread`, `bell_unread`, `notice_ms`).
2. The count is `ht_needs_bell(&needs)` alone: the Needs you rows that wait, two of one agent as two, as the Needs
   you page's k/N counts them; a `once` row stops counting once its page was seen (C7); rows past the 8 sent count
   from `total`. Ordinary notices add nothing.
3. The ring and the pill show on the home face only, the Working face included. Not on the voice screen, the lists,
   Settings or the Needs you screen itself.
4. The old Notices list (the INBOX view) leaves the round: the Settings "Inbox" row, the pull-down from the face
   that opened it with no row waiting, and the sideways swipe past the last Needs you row into "news" all go.
   Notices still arrive over the cable and are kept: a pane question's notice still gives its agent's face "Needs
   your answer" and its words (`question_prompt`, `is_question`).
5. The bubble is a pre-rendered, anti-aliased asset, never hand-placed rects (Diego found the rough v3 drawing
   unprofessional).
6. The pulse is 4 colour steps (RGB565 has no alpha) on a ring drawn as one run, so a step repaints the full glass
   (accepted, no renderer change). It pulses for 30 s of time the pulse can be seen, after a new row arrives, then
   stays solid until the count is 0 (PM, 2026-12-09, second answer: the 30 s count only while the pulse can be seen;
   a new row id restarts them, the count going up alone does not). Its rate and measured cost are written down
   (below) and go in the PR body.
7. The daemon, the Harness Pro and Desktop are not changed in this item. What they lose when the round stops sending
   its read receipts is listed under Known effects.
8. The round's sounds stay as they are (Ken's ring rules, #4791, approved by Diego); the PM asks Diego about them
   separately. The count face is Inter Bold from the repository, at the issue's size; the bubble 27 x 21 px with a
   13 px gap, as the mockup draws ×1.5.
9. A `once` row the daemon stamps again under the same id is a known id: the count may rise, from 0 too, but the ring
   comes back solid and does not pulse again (PM, 2026-12-09, third answer).
10. Opening the Needs you screen, on any row, means the person has seen the rows: the pulse window ends there (PM,
    2026-12-09, third answer). Back on the home face the ring is solid; a row with a new id after that pulses its full
    30 s again; the rows the seen-id memory holds stay known.

## Design

### The pill

The old bell at ×1.5 (`focus_bell`: h 32, pad 13, gap 6, glyph 14, count Inter 20, top y 400):

- height 48, fully round, colour `#ff9f1c`;
- horizontal padding 19 px each side (19.5 rounded down: the pill's width stays even so it centres on 233); between
  the bubble and the count 13 px, as the approved mockup draws it (its `gap * 1.5`; the issue's 9 is the gap before
  that factor);
- the bubble at the mockup's ×1.5 size: body 27 x 21 px, corner radius 6, a 6 px tail down-left from its lower edge
  at a quarter of its width (the mockup's `bubbleAt`, ih 21; the issue's "about 18 x 14" is the ×1 size), dark
  `#1b1206`, an orange "?" in it; lifted 2.5 px above the pill's centre line so body and tail sit centred;
- the count in Inter Bold 30, colour `#1b1206`, centred vertically. The round's Inter 30 is Regular (wght 450) and
  the repository has no variable Inter to instance an 800 from, so the new face `inter_bold_30` reuses the Harness
  Pro's vendored `devices/harness-pro/firmware/fonts/Inter-Bold.ttf` (Inter 4.1, wght 700, OFL 1.1 in that folder's
  `LICENSE-Inter.txt`; from https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip, zip sha256
  `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`, file sha256
  `288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f`, as that folder's README records). Nothing is
  downloaded. `gen_focus_faces.py` converts it as its other faces (lv_font_conv, 4 bpp), cut to the digits only
  (PM, 2026-12-09: no "+", no cap; the daemon holds 40 cards at most, so 2 digits), read in place from the Pro's
  folder, not copied. 700 against the mockup's 800 is the one
  difference; the same zip's `Inter-ExtraBold.ttf` is the way to 800 if Diego asks;
- centred horizontally, bottom edge at y 432 (top y 384), where the bell's bottom was.

The pill's hit area is `{83, 366, 300, 100}`: the old bell's `{83, bell_y - 18, 300, 84}` grown to cover the taller
pill and down to the bottom of the glass. Its action is the bell's, `A_INBOX` → `notice_open()`, which opens the Needs
you screen at `needs.row[0]` (`needs_open()`); with no row it now does nothing (it used to open the Notices list).
The pill registers before the face's voice target, so it wins there, as the bell did.

The pill hides where the bell hid: during the voice retry hint, a carried text (`carry.active`, `carry.error`) and an
available visit return (`visit.available`), whose footer controls use that place.

While the pill shows, the face takes the path it already takes under a carried text (`footer_action`, PM,
2026-12-09): the Working face's status is a straight line at y 334 under the scene instead of the lower arc, and the
relaxing face's lower-arc line is left out. Nothing curved is drawn under the pill.

### The bubble asset

A new generator, `scripts/gen_needs_bubble.py`, draws the bubble with its "?" once, supersampled (at least 4×) and
reduced to the target size, and writes it as an `ht_icon_t` (RGB565 in panel order + alpha), as `lvgl_icons.c` holds
the engine marks. Two colours in one icon: the dark body with the "?" in `#ff9f1c`, so it draws over the pill's
orange with no seam. The "?" comes from the same `Inter-Bold.ttf`, so it matches the count; Pillow (already pinned in CI
for `gen_pets.py`) rasterises it. The generator has a `--check` mode that `test/run.sh` runs, as for `gen_pets.py`, so a stale file
cannot pass. The asset's size is measured from the mockup's ×1.5 geometry (`bubbleAt` with ih = 21: body 27.3 x 21
plus tail; the issue's "about 18 x 14" is that body at its optical size): the plan fixes the exact pixel box from
the mockup and records it in the generator.

### The ring

A full circle at the glass edge, 7 px wide, centred on the glass, its outer edge on the glass edge (radius to the
band's middle 229.5 px), drawn with one `ht_ring_arc` run of 360° (`half_deg` 180), anti-aliased across the band
(PM, 2026-12-09). It is drawn after the face, so it sits over anything at the edge.

Pulse: from `#ff9f1c` down to 25 % of it over black and back (the mockup's opacity 1 → 0.25 → 1), over 1.4 s, in 4
colour steps (PM, 2026-12-09): one step each 350 ms. The steps follow a table of 4 RGB565 colours (100 %, 62 %,
25 %, 62 %), counted in the time the pulse has been seen since the window began.

**The window: 30 s the pulse can be seen** (PM, 2026-12-09). The pulse can be seen while the home face shows (views
HOME and AGENT, connected, past loading) and the display is awake and not quiet (`s.quiet`, the night setting; the
round has no other dimmed state). It cannot be seen while the display is asleep or quiet, or while any other view is
up. The habitat keeps a budget, "pulse ms left", 30 000 at the start of a window, drained only by time the pulse can
be seen: each home frame that can be seen subtracts the face-clock time since the previous such frame. A frame that
cannot be seen (`clock_ms` 0, any other view, the display going to sleep) drains nothing and breaks the chain, so the
next seen frame starts counting again from itself. A row that arrives while the display sleeps or another screen is
up therefore pulses its full 30 s once the person is back on the awake home face, and a window interrupted halfway
goes on with what it had left, unless the Needs you screen opened meanwhile (below: that ends the window). The time from the last seen frame to the moment the face stops being seen is not
counted either (under one 350 ms step), so a window can last slightly longer, never shorter. Waking the display
redraws the face when a window has time left, so the pulse resumes at once. The step drawn is `(seen / 350) & 3`, with
`seen = 30 000 - left`, so a window starts at full orange; the face redraws about 2.9 times a second for the ring
while the budget drains. At 0 the ring stays solid `#ff9f1c`, with no redraws of its own, until the count is 0 (all
answered). The budget holds no clock value, so a 49-day wrap of `ms()` cannot restart it; the one face-clock
difference is taken wrap-safe (`(int32_t)(a - b)`, a negative gap counting 0), and the next-step deadline is
compared as the face's other deadlines are.

Time touching counts: the face is seen. While a finger is down the ring schedules no redraws of its own (as the pet
waits for `touch_down`) and keeps the colour last drawn; the next frame after the lift subtracts the held time with
the rest. A hold longer than what is left ends the window, and that frame draws solid.

**What restarts the window: a new row** (PM, 2026-12-09). A new row is a Needs you row whose id the dial has not
seen. The window restarts (budget back to 30 000) when an update brings one, whatever the count does: one row closing
and one new row arriving in the same update still pulses. A known id coming back, or a fall that stays above 0,
changes nothing. A `once` row stamped again under the same id is a known id too (decision 9): C7 counts it again, so
the count can rise, from 0 too, but the ring comes back solid. The rows past the 8 sent have no ids: a rise in that unseen remainder (`total - count`) counts as
new (the PM's choice). A fall in the remainder means rows moved into the 8, so that many unknown ids in the same
update are those rows, not new ones (the planner's reading, so that answering a row cannot pulse when a row from past
the 8 takes its place): the update is new when the remainder rose, or when its unknown ids outnumber the remainder's
fall. At a count of 0 there is no ring and the budget is emptied.

**What ends the window: the Needs you screen opens** (decision 10). Opening the Needs you screen, on any row, empties
the budget at once, so back on the home face the ring is solid `#ff9f1c`, with no pulse. It happens in `view()`, as it
switches to NEEDS, after its refusals: every way in passes there. The pill's tap and the pull-down go through
`needs_open` → `needs_enter`; a row's page that opens by itself (`surface_tick`'s due row, a wake included) and a face's
question row (`open_asked`) go through `needs_enter`; the page that comes back after a message over it goes through
`needs_return`. `needs_enter` and `needs_return` both call `view(NEEDS)`, and nothing else sets the view to NEEDS. An
open that `view()` refuses (a live recording, a form or a draft holding the glass) ends nothing, as nothing opened. The
seen-id memory is not touched: the rows it holds stay known, and only a row with a new id starts a full 30 s window
again. So a row that opens its own page as it arrives does not pulse when the person comes back to the face: the update
starts the window, and the page opening by itself on the next tick ends it.

The seen-id memory is bounded: the ids of the last 16 rows seen, most recent first, refreshed on each update (that
update's rows first, then the others it held), 256 B of ids and the last remainder, no growth. It holds the current
rows (8 at most) and at least the 8 that left most recently, so a row that goes, even to a count of 0, and comes back
with the same id is not new, unless 16 other rows were seen after it left. A cable that goes (`ui_needs_forget`)
empties the rows but keeps the memory, so rows the daemon sends again after a replug do not pulse and rows that
arrived meanwhile do. The memory is in RAM: after a reboot every waiting row is new and pulses once.

The old `bell_unread` and `notice_ms` go; the budget and the memory are two new, Needs-you-only fields.

Damage: a ring that changes colour repaints the full glass: the run's box is the glass, and the renderer keeps one
span per pair of rows. The PM accepted a full-glass repaint per step (2026-12-09): no renderer change, no damage
bound. The host layout bench reports a step's damaged pixels and render time against the pet's frame; both numbers
go in the PR body, and the PM measures the pulse on a real dial.

The pulse holds still (no redraws of its own) when the display is asleep or dimmed for the night (`s.quiet`,
`display_is_asleep()`, as the pet's loop does: `clock_ms` 0; drawn full orange, the window not draining), while a
finger is down on the face (as `pet_next_ms` waits for `touch_down`; the colour last drawn, the window draining), and
off the home face (no ring, the window not draining). While the window has time left and the face is seen, the
ring's next step joins the face's other deadlines: the next redraw is the earliest of the pet's frame, the elapsed
text's change and the ring's next step.

### What goes

- `focus_bell` and its comment block, and `HT_LV_BELL`'s one use. The bell glyph stays in `montserrat_14`: re-cutting
  that face needs `gen_lvgl_assets.py`'s LVGL checkout in the retired autonomous-code repository, so it is left
  alone (a few hundred bytes).
- focus.c THE ALERT: the alert scene and the code alert stop being driven (the face's `notices` and `notice_ms` go);
  the pet packs' `alert_scene` frames stay in the packs (a format change is out of scope), unused by the round.
- `notice_unread`, `needs_bell` becomes `ht_needs_bell(&needs)`, `s.bell_unread`, `s.notice_ms` and the "again"
  re-pop logic.
- The INBOX view, its render (`render_focus_inbox`), carousel (`inbox_carousel`), paging helpers (`notice_paged`,
  `notice_page`, `notice_pages`, `notice_row`, `notice_turn`), the Settings "Inbox" row, the pull-down's INBOX
  fallback, `needs_step`'s turn into news (`s.needs_news`), and the scene receipt that marked a notice read when its
  page was presented (`habitat_scene_receipt`/`habitat_scene_presented` as far as they serve the inbox). The plan
  lists what else only the inbox used and removes it; what a pane question's face still needs stays.
- Copy: none new. `docs/cli.md` drops the round from "the list behind the bell, the Harness Pro and `--list` show
  the line" and says instead that the round dial shows no list, only a pill that counts the Needs you rows. Its other
  mentions of "the dial's list" are the Harness Pro's and stay, with "(Harness Pro)" added only where it would be
  ambiguous (PM, 2026-12-09).

### Read receipts

The round sends `notif.read` (`cable_client_notification_read`) only from the Notices list (a page presented, or a
tap that opens its agent) and when the daemon itself says an agent was seen (`ui_notif_seen`). With the list gone,
only the last remains. The daemon, the Pro and Desktop do not depend on the round's receipt: the daemon keeps no read
state, passes it to the window as `dial_notification_read` (`cli/src/services/devices.ts`), and nothing retries,
times out or grows without it (the window's ledger is capped at 256 agents, the round's rows expire after 6 h, the
Pro holds 8). Known effects, not fixed here:

- A notice the person used to clear from the round's list now stays unread on the Pro, in the desktop window and
  menu-bar badge, and in Notification Center, until they open its tile, read it on the Pro, use "Mark all read", or
  turn to that agent on the round (focus still marks it seen). Agents the window cannot open lose the most.
- The daemon keeps sending `notif.replace`, `notif.seen`, failed-turn rows and re-sent questions to the round, which
  keeps them as data but shows no list: harmless cable traffic.
- The daemon's `seen` still makes the round echo a `notif.read`, which the window's token check ignores.

The round's sounds and wakes stay as they are: a summary beeps and a turn error rings only when `notice_add` filed a
row (`ui_notify_summary`, `ui_turn_error`), so notices keep being filed and only their list goes. With nothing
ordinary on the glass, an ordinary finished turn still beeps (alert tier) as today: Ken's ring rules (#4791) are not
this item's to change.

## Testing

Red then green, on the host (`devices/harness-device/firmware/test/run.sh`; no IDF build, no flash by the builder):

- `test_touch_ui.py` (the habitat UI on the host): the face with no row waiting draws no ring and no pill; with 1 and
  with 2+ rows it draws the ring (one run) and the pill with that count; ordinary unread notices alone draw nothing;
  the pill draws on the Working face and the pet's alert does not; the Working face with a row waiting draws its
  status as the straight line at y 334, with no curved status under the pill; the pill hides with a carried text or
  a visit return; no ring or pill on the voice screen, a list, Settings or the Needs you screen; a tap in the pill's
  hit area opens the Needs you screen at row 0; a tap there with no row waiting does not open a Notices list;
  Settings has no "Inbox"; the pull-down with no row waiting and a swipe past the last row stay on their screens; a
  summary and a turn error still beep as before.
- The pulse's rate and window: a step deadline every 350 ms through 30 s of seen time; after the 30 seen seconds the
  colour solid and no ring deadline; time asleep, quiet or off the home face not counted, with the full window after
  returning for a row that arrived meanwhile and the rest of an interrupted one; held time counted; a new id
  restarting the window, a swap with the count unchanged included; a known id coming back, or a fall, not restarting
  it; a rise in the unseen remainder restarting it, a row moving in from past the 8 not; a `once` row stamped again
  under the same id not restarting it; no ring at 0; no ring deadline while asleep, quiet or touched; the memory never
  above 16 ids.
- The Needs you screen ends the window: opened by the pill's tap, by the pull-down, and by a row's page opening by
  itself, the budget is 0 and, back on the home face, the ring is solid with no ring deadline; a known id after that
  stays solid, a new id pulses the full 30 s; an open that `view()` refuses (a live recording) keeps the window.
- Previews, not goldens (PM, 2026-12-09): the suite checks runs; it writes `.ppm` previews of the face with 0, 1 and
  12 waiting (a two-digit count) and of the Working face with 2, replacing the bell's portraits
  (`needs-bell-own-face` and the like). They go in the PR body.
- `gen_needs_bubble.py --check` in `run.sh`.
- The host layout bench reports a pulse step's damaged pixels and render time against the pet's frame; the numbers
  go in the PR body.

The PM builds IDF, checks the face on a dial (the pulse's cost and look among them) and releases a round OTA after
Diego's OK.

## Out of scope

- The daemon still sends ordinary notices to the round; filtering them there is not this item.
- The Harness Pro and Desktop are unchanged.
- The pet packs' alert frames stay in their format.
- The mockup's slow "nudge" of the pill (a 12 % scale every 2.4 s) is not in the issue's spec: the pill stays still;
  only the ring pulses.
