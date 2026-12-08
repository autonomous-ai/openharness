# Pro: a band says Needs you is still waiting (#4816) Implementation Plan

> **For agentic workers:** execute with docs/joining.md phase 3, task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** an orange `Needs you · N` band hangs from the top edge of the Pro's agent screen and Overview while N Needs you
questions wait; a tap or a swipe down on it reopens the Needs you card at the first waiting question.

**Architecture:** a pure count in `needs.c` (shared with the Max) feeds one predicate in the Pets views; `ph_render` draws
the band and its hit after the view, and the room's name moves down 20 px while it shows. The glue gives a contact that
starts on the band's hit to the band alone and opens the card with the existing `card_open`.

**Tech Stack:** C11 firmware (ESP32-P4), host tests in plain C (`test/run.sh`), golden screen hashes (`test/golden.sh`).

**Spec:** `docs/plans/2026-12-08-pro-needs-band-design.md`. Mockup: option 3 of
`devices/harness-pro/mockup/pro-needs-pending-v1.html` in the main clone (gitignored).

## Global Constraints

- Code starts only after #4847 (Pro recap 2x) and #4844 (a tap on the agent's header opens its app) are on `main` and
  this branch is rebased onto them. Every task below assumes that code: `POD_A_RECAP_TEXT` is the last `pod_action_t`
  today, `recap_drag` sits on the move path of `pod_ui_touch`.
- All paths below are under `devices/harness-pro/firmware/` unless they start with `devices/` or `docs/`.
- Visible copy: only `Needs you · N`, written `"Needs you \xc2\xb7 %d"` (U+00B7). Any other new text goes to the PM first.
- The band (720 x 720 glass): x 235..485, y 0..44 (`PH_BAND_X 235`, `PH_BAND_W 250`, `PH_BAND_H 44`), bottom corners
  rounded 22 px, top corners square, fill `PH_LETTER_BADGE`, text in `ph_sb_22`, ink `PH_LETTER_INK`. The spec's
  `#181810` and `PH_LETTER_INK` (`0x1F1A14`) are the same RGB565 value (`0x18C2`, `ht_rgb` truncates), so no new token.
  The chevron: the mockup's path `M2 2 l6 6 6-6` in a 16 x 10 box, stroke 3, same ink, drawn with `pod_tri`, never a
  glyph; 8 px after the text. Text plus 8 plus 16 is centred on x 360; text and chevron centred on y 22.
- The room's name: centre y 46 (`PH_NAME_CY`) without the band, 66 (`PH_NAME_CY_BAND`) with it. Talk keeps 46.
- No new file in `main/` (the IDF build lists `main/pod/home/*.c` by name in `main/CMakeLists.txt`): the band lives in
  `ph_chrome.c`.
- Builders build no IDF image and never flash. Nothing is stored; no daemon or Max screen changes.

## Review Focus

1. An AGENT frame whose agent already opens on its recap draws the recap (`ph_view_agent` -> `ph_view_recap`) before the
   nav flips it: no band there, as on Recap. Test in Task 2.
2. A hands-free recording whose old frame still holds the band's hit: the whole-screen send tap wins (it replaces the
   hit before the band is looked at); a tap on the band's place sends, never opens the card. Test in Task 3.
3. The toast over the agent screen covers the band from y 24 (toast at y 24..142): a tap at y 30 is the toast's (opens
   Notices), a tap at y 10 is still the band's. Test in Task 3.
4. The rows change between down and lift: the band's hit carries the first waiting row's id as drawn; if that row is
   gone by the lift nothing opens (a redraw only), if it is still there it opens even when N changed. Test in Task 3.
5. The everyday path: the card took the screen by itself, ✕ closed it (its rows go ASIDE), the band shows with every
   ASIDE, AHEAD and BEHIND row counted; a link drop forgets the rows and the band goes. Test in Task 3.

---

### Task 1: the waiting count (`ht_needs_waiting`)

**Files:**
- Modify: `main/pod/needs.h`, `main/pod/needs.c`
- Test: `test/test_needs.c`

**Interfaces:**
- Produces: `int ht_needs_waiting(const ht_needs_t *n, int *first);` the count of rows `i < n->count` with
  `!ht_need_proceeds(&n->row[i])` and `state != HT_NEED_OPENED`; `*first` (when not NULL) the lowest such index, `-1`
  when none. Pure, reads only `ht_needs_t`.

- [ ] **Step 1: Write the failing test** `waiting(void)` in `test/test_needs.c`, called from `main`, using `start()`,
  `frame()` and `ht_needs_open`/`ht_needs_aside`:
  - `start("")`: `ht_needs_waiting(&n, &f) == 0 && f == -1`; `ht_needs_waiting(&n, NULL) == 0`.
  - `start("abc")` (all BEHIND): 3, first 0.
  - `start("pab")` (p proceeds, first in order): 2, first 1.
  - `start("pq")`: 0, first -1.
  - `start("aBc")` (b AHEAD): 3.
  - `start("abc")`, `ht_needs_open(&n, "a", false, 11000)` (a OPENED): 2, first 1; then `ht_needs_aside(&n)` (a ASIDE): 3,
    first 0.
  - `start("wab")` (w a wait row): 3, first 0.
  - eight rows (`start("abcdefgh")`): 8.
- [ ] **Step 2: Run it and see it fail.** `cd devices/harness-pro/firmware && bash test/run.sh` stops at `test_needs`
  with an undefined `ht_needs_waiting`.
- [ ] **Step 3: Implement** `ht_needs_waiting` in `needs.c` with its comment in `needs.h` (decision 1 of the spec: why
  not `total`).
- [ ] **Step 4: Run the tests.** `bash test/run.sh` passes; then the Max, which compiles `needs.c`:
  `cd devices/harness-max/firmware && bash test/run.sh` passes.
- [ ] **Step 5: Commit** (red test first, then the code, per phase 3).

Depends on: none. Effort: medium.

### Task 2: the band, its hit, and the name moved down

**Files:**
- Modify: `main/pod/home/ph.h`, `main/pod/home/ph_chrome.c`, `main/pod/home/ph_view.c`, `main/pod/home/ph_talk.c`,
  `main/pod/pod_nav.h`, `main/pod/pod_nav.c`, `test/pro_sim.c`
- Test: `test/test_ph_views.c`, `test/test_pod_nav.c`

**Interfaces:**
- Consumes: `ht_needs_waiting` (Task 1).
- Produces:
  - `POD_A_NEED_BAND` in `pod_action_t`, after `POD_A_RECAP_TEXT` (comment: hit only, arg N, id the first waiting row;
    the glue opens the card, `pod_nav_act` ignores it). `nav_act` gets `case POD_A_NEED_BAND: break;`. `pro_sim.c`'s
    `ACTION` table gets `[POD_A_NEED_BAND] = "need_band"`.
  - `enum { PH_NAME_CY = 46, PH_NAME_CY_BAND = 66, PH_BAND_X = 235, PH_BAND_W = 250, PH_BAND_H = 44 };` in `ph.h`.
  - `int ph_band_count(const pod_nav_t *, const pod_model_t *, int *first);` N when the band shows on this frame, else 0
    (and `*first` -1): `m->needs_on`, `!nav->card.up`, and the top frame is Home (no frame, `POD_V_TABS` or `POD_V_TAB`)
    or `POD_V_AGENT` whose agent does not open on its recap (`pod_model_opens_on_recap`); N = `ht_needs_waiting`.
  - `void ph_band(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *);` draws the band and adds one
    `pod_hit_add_id(f, 235, 0, 250, 44, POD_A_NEED_BAND, N, row[first].id)` when `ph_band_count` > 0; nothing else.
  - `void ph_title(ht_scene_t *, const char *, int cy);` (was fixed at 46).

- [ ] **Step 1: Write the failing tests.** In `test/test_ph_views.c`'s Needs you section (the `M` with rows r1 card, r2
  wait, r3 pane, all BEHIND), each through `ph_render`:
  - agent screen of an agent that neither asks nor opens on a recap: `text_run("Needs you \xc2\xb7 3")`; one
    `POD_A_NEED_BAND` hit `{235, 0, 250, 44}`, arg 3, id `"r1"`; the band's rounded rect run at x 235, w 250; the text
    plus 8 px plus the 16 px chevron centred on x 360 (±1); runs of `pod_tri`'s kind inside the chevron box
    (`text_x + text_w + 8`, 17, 16, 10); the name's text run 20 px lower than the same screen with needs off.
  - Overview (`POD_V_TABS`): the same band and hit; the `POD_A_ENTER_TAB` hit's y is 56 with and without the band.
  - No band hit and no `Needs you` text: on Recap; on an AGENT frame whose agent opens on its recap; on Talk (and the
    name at the same y as with needs off); on Notices; with `N.card.up` after `ht_needs_open`; with only progress-only
    rows (N 0); with `pod_model_needs_on(&M, false, false)`.
  - A progress-only row first in the frame: the hit's id is the first row that waits, N excludes it.
  - The copy fits: `ht_pro_width(&ph_sb_22, "\xc2\xb7") > 0` and `ht_pro_width(&ph_sb_22, "Needs you \xc2\xb7 8") + 24 <= 250`.
  - In `test/test_pod_nav.c`, `nav_test_need_actions_are_hits`: add `POD_A_NEED_BAND` to `hits[]` (nav and model
    unchanged, no effect).
- [ ] **Step 2: Run them and see them fail.** `bash test/run.sh` fails to build (`POD_A_NEED_BAND`, `ph_title` arity) or
  stops on the first band check.
- [ ] **Step 3: Implement.** `ph_band_count`, `ph_band` and the `cy` parameter in `ph_chrome.c`; `ph_room_chrome` passes
  `PH_NAME_CY_BAND` when `ph_band_count(nav, m, NULL) > 0`, else `PH_NAME_CY`; `ph_talk_scene` passes `PH_NAME_CY`;
  `ph_render` calls `ph_band(f, nav, m)` after the view it dispatched (its early return under the card stays). Squared top
  corners: the 22 px rounded rect plus a square rect over its top 22 px. Update the comments in `ph.h` for `ph_title`,
  `ph_room_chrome` and `ph_render`.
- [ ] **Step 4: Run the tests.** `bash test/run.sh` passes (it does not run the goldens). `bash test/golden.sh --check` now differs on exactly `agent:fw:need` and `tabs:notices:needs` (the two
  existing screens with waiting rows); Task 4 rewrites the baseline, this task does not.
- [ ] **Step 5: Commit** (red, then green).

Depends on: Task 1. Effort: high.

### Task 3: touch: a tap or a swipe down on the band reopens the card

**Files:**
- Modify: `main/app/pod_glue.h`, `main/app/pod_glue.c`
- Test: `test/test_ph_glue.c`

**Interfaces:**
- Consumes: `POD_A_NEED_BAND` hit (Task 2), the existing static `card_open(pod_ui_t *, const char *id, uint32_t)`.
- Produces: `bool band_touch;` in `pod_ui_t` beside `ban_touch` (a contact that began on the band's hit).

- [ ] **Step 1: Write the failing tests** in `test/test_ph_glue.c`, from `needs_fresh()` with `feed()`, rendering before
  each contact:
  - `band_tap_opens_card`: C2 alone on the agent screen of an agent that does not ask; tap (360, 20): `pod_ui_card_up`,
    `page_id()` "c2", the returned fx `POD_FX_NONE`, no Talk (`!pod_ui_talking`).
  - `band_swipe_down_opens_card`: down (360, 20), moves to (360, 120), lift: card up at c2, top view not `POD_V_INBOX`.
  - `band_other_moves_do_nothing`: from (360, 20) sideways to (470, 24), and down only 40 px: no card, same top frame and
    agent (no pane step, no host scroll events: `sc_events` unchanged).
  - `top_edge_outside_band_opens_notices`: band shown, swipe down from (100, 20) to (100, 120): `POD_V_INBOX`, no card.
  - `band_on_overview`: on Home, tap (360, 20) opens the card at the first waiting row.
  - Review Focus 2: hands-free recording up over a frame that held the band; tap (360, 20) ends the recording
    (`POD_FX_VOICE_END`), no card.
  - Review Focus 3: toast up over the agent screen with the band; tap (360, 30) opens Notices, tap (360, 10) the card.
  - Review Focus 4: down on the band, `feed` a list without that row, lift: no card, `changed` true; down on the band,
    `feed` the row plus another, lift: the card opens at the drawn row.
  - Review Focus 5: C1, C2, C3 fed; `pod_ui_needs_take` opens c1; `pod_ui_card_aside`; render: the band hit's arg is 3
    and id "c1"; `feed` C2 and C3 alone (c1 answered on the computer) and render: arg 2, id "c2"; `feed` none: no band
    hit. Again with rows: a link drop (the existing helper that drops the link) and a render: no band hit. `u->ota` set:
    no band hit.
- [ ] **Step 2: Run them and see them fail.** `bash test/run.sh` stops in `test_ph_glue` (the tap goes to the bar or to
  Talk).
- [ ] **Step 3: Implement** in `pod_ui_touch`:
  - DOWN: beside the toast's `POD_A_BANNER` check (after the hands-free override), a `POD_A_NEED_BAND` hit sets
    `band_touch`, clears `bar` and `sw_ok`.
  - MOVE: a `band_touch` contact returns early, as `ban_touch` does (no scroll, no host scroll, no swipe tracking).
  - LIFT: right after the toast's block, a `band_touch` contact clears it and, when `was` and either a tap (|dx|, |dy|
    <= `POD_TAP_SLOP` and inside the hit) or a swipe down (`dy >= POD_BAR_SWIPE`, vertical dominant as the bar's test),
    sets `*changed` and calls `card_open(u, u->hit.id, now_ms)`; anything else returns none.
  - Clear `band_touch` wherever `ban_touch` is cleared (new DOWN, `pod_ui_touch_cancel`, the link-drop reset).
- [ ] **Step 4: Run the tests.** `bash test/run.sh` passes (it includes `test_pro_sim.sh`).
- [ ] **Step 5: Commit** (red, then green).

Depends on: Task 2. Effort: high.

### Task 4: golden screens with the band

**Files:**
- Modify: `test/pod_render.c`, `test/golden.sh`, `test/golden.txt`, `test/golden-liberation.txt`

No failing test (a baseline change); one commit.

- [ ] **Step 1:** In `pod_render.c`, add `tabs:needs` (Home on tab 0 with the needs fixture; its own branch before the
  generic `tabs` one, not `atoi`) and `agent:be:needs` (be's room with the needs fixture); note both in the header's
  screen list. Add both to `golden.sh`'s `screens` after `agent:fw:need`.
- [ ] **Step 2:** Render the four band screens (`python3 test/pod_render.py agent:fw:need agent:be:needs tabs:needs
  tabs:notices:needs`) and the unchanged `talk:fw`, `recap:desk`, `need:short`; read each PNG under `test/out/pod/`
  against the mockup's option 3: band placement, `Needs you · 5`, chevron, the name 20 px lower on the rooms only.
- [ ] **Step 3:** Rewrite both baselines on macOS arm64 (where CI's `pro-golden` records them): `bash test/golden.sh`
  and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh`. The diff against the previous baselines: only
  `agent:fw:need` and `tabs:notices:needs` change, plus the two new lines.
- [ ] **Step 4:** `bash test/golden.sh --check` and the same with `PRO_FONT=fonts/LiberationSans-Regular.ttf` pass.
- [ ] **Step 5: Commit.**

Depends on: Task 2. Effort: medium.

### Task 5: #4844's header follows the moved name

**Files:**
- Modify: `main/app/pod_glue.c`
- Test: `test/test_ph_glue.c`

**Interfaces:**
- Consumes: `PH_NAME_CY`, `PH_NAME_CY_BAND` (Task 2); `band_touch` (Task 3); #4844's header test (on `main` by then).

- [ ] **Step 1: Find #4844's header hit:** the code on the lift/tap path of `pod_ui_touch` (or the helper it calls) that
  decides a tap is on the agent's name at the top of the agent screen, and the y bounds it uses. Report it if #4844 is
  not on the branch; the task waits for it.
- [ ] **Step 2: Write the failing tests** beside #4844's own: with the band shown, a tap at (360, 66) gives #4844's
  effect; a tap at (360, 20) opens the card and never #4844's effect; a tap at (360, 75) (on the moved name, below the
  72 px top band) gives #4844's effect, not Talk. Without the band, #4844's tests stay as they are.
- [ ] **Step 3: Run them and see them fail.** `bash test/run.sh` stops in `test_ph_glue`.
- [ ] **Step 4: Implement:** the header's vertical bounds centre on `PH_NAME_CY_BAND` when the frame on the glass
  (`u->frame`) holds a `POD_A_NEED_BAND` hit, else on `PH_NAME_CY`; #4844's height, x extent and its precedence over
  tap-to-talk stay as it wrote them.
- [ ] **Step 5: Run the tests.** `bash test/run.sh` passes.
- [ ] **Step 6: Commit** (red, then green).

Depends on: Task 2, Task 3 (the same lift path in `pod_glue.c`; the band's contact must be decided first). Effort: high.

## Verification

- **Host (local, any builder's Mac):** `cd devices/harness-pro/firmware && bash test/run.sh`, `bash test/golden.sh
  --check`, `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`; `cd devices/harness-max/firmware &&
  bash test/run.sh` (it compiles `needs.c` and `pod_model.c`). PR CI runs `firmware-checks`, `pro-firmware-build`,
  `pro-golden` and, since `needs.c` is a Pro file the Max compiles, `max-host-checks`, `max-firmware-build` and
  `max-golden`.
- **Local gates:** `python3 scripts/local-checks.py --list devices/harness-pro/firmware/...` lists none for these paths.
- **What PR CI does not run:** none for this area (firmware host tests run in PR CI; no CLI, Desktop or Device code
  changes).
- **Device (the PM, not a builder):** an OTA release build on a Pro (USB flashing through the hub is unreliable), linked
  to a test account's daemon, never production data: let a Needs you card take the screen, close it with ✕, see
  `Needs you · N` with the right N on another agent and on Overview, the agent's name 20 px lower and still clear of
  its bubble; tap the band, then swipe down on it: the card at the first waiting question; swipe down on the top edge
  beside the band: Notices; answer on the computer: the band's N drops and the band goes at 0; Talk, Recap and the card
  show no band. Tier A dial eval only when the PM gives MAC-FREE-NOW (pro_sim prints the new `need_band` hit).
- **GitHub workflow by hand:** none; no OS image or CLI e2e applies.
