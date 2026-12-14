# Harness Max: the Inbox mode (#5320) Implementation Plan

> **For agentic workers:** carry this plan out as [docs/joining.md](../joining.md) phase 3 says, one task at a time.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the Harness Max gets the Pro's second mode, Inbox. It is picked per device in the Harness Device app's
`Screen ▸ Pets / Inbox` menu and shows:
- one page per waiting question (layout C);
- Orbit or Clock when nothing waits;
- Talk with Recents and Apps.

Pets stays the default.

**Architecture:** only the firmware changes. The cable drops `CABLE_SCREEN_MODES`, so the Max's hello and settings
carry `clock`, `recents` and `screen` as the Pro's do. The daemon and the Device app already serve any board that
reports them.

The Max reuses the Pro's drawing and model code through seams in `devices/harness-pro/firmware/main/pod/`:
- a new `pod_calm.c` for Orbit and Clock;
- `pod_check`, `pod_card_where`, `pod_working_mark`;
- `pod_model_tab_agents`, `pod_model_talked_off`, `pod_model_tab_waits`.

Its own `max_feed` (state), `max_view` (pixels) and `max_gesture` (edge swipes) do the rest. The Pro calls each moved
piece where it was, so its goldens stay byte for byte.

**Tech Stack:**
- C11 on ESP-IDF 5.5.4, with host tests in each firmware's `test/run.sh` and golden hashes in `test/golden.sh`;
- Rust with Tauri for the Device app, tested with `cargo test`.

**Spec:** [2026-12-14-max-inbox-mode-design.md](2026-12-14-max-inbox-mode-design.md), approved. The behaviour rules
(D-numbers) come from [2026-12-09-pro-inbox-mode-design.md](2026-12-09-pro-inbox-mode-design.md).

The pixels come from mockup v3: `devices/harness-max/mockup/inbox-mode/index.html` in
`~/harnesses/openharness-wt/5304-max-inbox`. It is gitignored and read-only, and its numbers are final.

## Global Constraints

- **Pro goldens.** After every task that touches `harness-pro/firmware/main/pod/`, both of the Pro's golden baselines
  match byte for byte (the leader's term):
  - `bash test/golden.sh --check`
  - `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`
- **Max goldens.** The Max's 29 goldens in `devices/harness-max/firmware/test/golden.txt` stay unchanged. New screens
  add lines; none changes.
- **No other code.** No daemon (`cli/`) or Device app code. The app gets one test and a comment. No file in
  `cli/src/architecture.coreFiles.txt` changes.
- **File size.** `max_view.c` is 1515 lines. If the Inbox screens take it past about 2,000, they go in a new
  `max_inbox_view.c` with the same `max_view.h` (the leader's term).
- **Copy, as the Pro's:**
  - `Needs you · N`;
  - `Recents`, `Apps`, `Harness`;
  - `working`, `N working`;
  - `Reply`, `Clarify`, `Again`.
  - Menu names: `Pets`, `Inbox`.
  - There are no new words.
- **Colours:** "Needs you" is orange `PH_LETTER_BADGE` (0xFF7A2F) and the ground is black.
- **Tests:** red first, then green. Gates run with `HARNESS_TEST_WORKERS=4` and `PATH=~/.local/node22/bin:$PATH`.
- **Devices:** no release, and no flash without Diego's word.

## Review Focus

1. **Mode switch mid-action.** The Device app switches Inbox to Pets while Talk is listening or a Clarify is out.
   - Expected: listening ends as Talk's ✕ would, the Clarify's result still lands on its row, and no screen is
     orphaned.
   - Covered by `inbox_off_mid_talk` in Task 3.
2. **The last question goes during the sent check.** The check holds its 900 ms, then calm begins with a fresh pick.
   - Expected: no flash of an empty page.
   - Covered by `sent_then_calm` in Task 3.
3. **An edge swipe on the long letter.** A swipe up that starts in the bottom band on a long question opens Talk and
   does not scroll the letter. A drag that starts above the band scrolls as today.
   - Covered by `edge_band_beats_drag` in Task 6.
4. **Unlinked in Inbox.** The Max shows Not connected, never calm or "All clear" (D22c).
   - Covered by `inbox_unlinked` in Task 3.
5. **Reboot.** The stored mode comes back after a reboot. A Max that never had the setting boots in Pets.
   - The boot path in Task 1, checked on the device in Task 8.

---

### Task 0: Baseline

- [ ] **Step 1:** in `devices/harness-pro/firmware`, run both golden checks and `bash test/run.sh`. In
  `devices/harness-max/firmware`, run `bash test/run.sh` and `bash test/golden.sh --check`.
  - Expected: all green on `752aa74437`.
  - Record the counts ("N screens match") for the PR.

### Task 1: One cable for both boards; the Max takes the three hooks and its stored mode

**Files:**
- Modify:
  - `devices/harness-pro/firmware/main/cable/pro_cable.c`: lines 38–49, 218, 242–262 and 296, plus the `#if`s at
    1049, 1163 and 1249;
  - `main/pro_app_api.h:127`;
  - `test/test_pro_cable.c`: every `#if CABLE_SCREEN_MODES` and the max-build case at 2923;
  - `test/run.sh:137-140`;
  - `test/test_pro_hello.py`: lines 7, 22–24 and 111;
  - `docs/cable.md:45`;
  - `devices/harness-max/firmware/main/CMakeLists.txt:104-110`;
  - `devices/harness-max/firmware/main/app/max_app.c`;
  - `max_feed.c` and `max_feed.h`.
- Test: `test_pro_hello.py`, `test_pro_cable.c`, `devices/harness-max/firmware/test/test_max_feed.c`.

**Interfaces:**
- Produces:
  - `void max_feed_inbox(max_feed_t *f, bool on, uint32_t now_ms);` sets `f->inbox` and is idempotent. Task 3 gives
    it the screen behaviour.
  - `bool inbox` in `max_feed_t`.

- [ ] **Step 1: Failing tests.**
  - `test_pro_hello.py`: the max pairs, built without `-DCABLE_SCREEN_MODES`, include `clock: v1` and `recents: v1`,
    and their settings include `screen`.
  - `test_pro_cable.c`, built once: the 2923 case "the Max has no screen" becomes "a max-board build reports `screen`
    and calls `pro_app_screen`".
  - `test_max_feed.c`:
    - `inbox_flag`: `max_feed_inbox(f, true, 0)` then `f->inbox == true`;
    - a second call changes nothing.
- [ ] **Step 2:** run the Pro's `run.sh` and the Max's `run.sh`.
  - Expected: FAIL. The hello assertions fail, and `max_feed_inbox` is undefined.
- [ ] **Step 3: Remove the flag and its `#if`s everywhere.**
  - `pro_cable.c` always reports `screen` and always sends `clock`/`recents`.
  - `run.sh` builds `test_pro_cable.c` once.
  - Drop `CABLE_SCREEN_MODES=0` and the comment line above it from the Max's CMakeLists.
  - In `max_app.c`, each under the lock as `pro_app_needs` is:
    - `pro_app_screen(bool)` calls `max_feed_inbox`;
    - `pro_app_wall` calls `pod_model_wall(model, epoch_s, offset_min, h24, now)`;
    - `pro_app_talked` calls `pod_model_talked`.
  - At boot, where the model is set up: `max_feed_inbox(&feed, config_load_screen() != 0, now)`, as
    `pro_app.c:1307` does.
  - `cable.md:45`: the Max reports `clock`, `recents` and `screen` as the Pro does.
- [ ] **Step 4:** both `run.sh` pass, and the Pro's golden checks are unchanged.
  - The Max firmware builds with `idf.py -B build-5320 build`, run in bash with `PATH=/usr/bin:$PATH` and the
    IDF 5.5.4 export.
- [ ] **Step 5:** commit: "Cable: the Max reports screen, clock and recents; CABLE_SCREEN_MODES goes (#5320)".

### Task 2: The seams in `pod/` (no pixel moves on the Pro)

**Files:**
- Create:
  - `devices/harness-pro/firmware/main/pod/pod_calm.c` and `pod_calm.h`;
  - `test/test_pod_calm.c`.
- Modify:
  - `pod/home/ph_needs_calm.c`, which becomes a caller;
  - `pod/home/ph_overview.c`: `ph_working_mark` and `ph_engine_tint` move;
  - `pod/home/ph.h`;
  - `pod/home/ph_needs_page.c`: `where_line` and `ph_check` move;
  - `pod/home/ph_needs_talk.c`: `talked_off` and `tab_waits` move;
  - `pod/pod_nav.c`: `tab_list` moves;
  - `pod/pod_draw.c` and `.h`, `pod/pod_card.c` and `.h`, `pod/pod_model.c` and `.h`;
  - the Pro's `main/CMakeLists.txt` and `test/run.sh` source lists (add `pod/pod_calm.c`);
  - the Max's `main/CMakeLists.txt`, `test/run.sh` and `test/golden.sh` (add `pod_calm.c` and `pod_clock.c`).

**Interfaces (Produces):**
```c
// pod_calm.h: the Needs mode's empty screen, the Pro's pixels moved by (dx, dy). hint: the line in "N working"'s place
// while unlinked (ph_link_hint_line), NULL for none.
void pod_calm_draw(ht_scene_t *s, pod_calm_t which, const pod_model_t *m, uint32_t now_ms, int dx, int dy, const char *hint);
uint32_t pod_calm_next_ms(pod_calm_t which, const pod_model_t *m, uint32_t now_ms);
// pod_draw.h
void pod_working_mark(ht_scene_t *, int x, int bottom, unsigned rgb, uint32_t now_ms);   // was ph_working_mark
void pod_engine_tint(const char *engine, unsigned *c1, unsigned *c2);                    // was ph_engine_tint
void pod_check(ht_scene_t *, int cx, int cy, int size, unsigned rgb);                    // was ph_check
// pod_card.h
bool pod_card_where(char *out, size_t cap, const pod_model_t *, const ht_need_t *row, uint32_t now_ms);  // was where_line
#define POD_SENT_MS 900u   // replaces PH_NEEDS_SENT_MS (ph.h:190); pod_glue.c:1096 reads it
// pod_model.h
int  pod_model_tab_agents(const pod_model_t *, int tab, const pod_agent_t *out[], int max);   // was pod_nav.c tab_list
bool pod_model_talked_off(const pod_model_t *, const pod_talked_t *);                         // was talked_off
bool pod_model_tab_waits(const pod_model_t *, const pod_tab_t *);                             // was tab_waits
```
- `pod_calm.c` depends on nothing in `pod/home/`. `ph_text`, `ph_mix` and the `ph_*` fonts it uses are replaced by
  their `pod_draw` and `ht_pro_*` equivalents, or by font symbols the Max build already bakes (`gen_fonts.py`
  without `--max`).
- If a font the calm screen needs is declared only in `ph.h`, move its `extern` to `pod_view_shared.h`.
- Renamed functions: every caller moves to the new name, and the old name goes.

- [ ] **Step 1: Failing test, `test_pod_calm.c`** (built at the Pro's 720 × 720 by `run.sh`). `shift_moves_every_pixel`:
  - Draw Orbit with 3 working, then Orbit asleep, then StandBy with a wall clock set, each twice: at (0, 0) and at
    (40, −30), into two 720 × 720 buffers through `pro_canvas`.
  - Assert `b[y-30][x+40] == a[y][x]` for every pixel whose source and target both lie on the glass.
  - `next_ms_matches`: `pod_calm_next_ms` equals the old `ph_needs_calm_next_ms` for the same model at now 0, 199 and
    5000.
- [ ] **Step 2:** the Pro's `run.sh`. Expected: FAIL, because `pod_calm.h` is not found.
- [ ] **Step 3: Move the code.**
  - `ph_needs_calm(f, nav, m, now)` becomes `pod_calm_draw(f->scene, nav->calm, m, now, 0, 0, ph_link_hint_line(m->hint))`.
  - Its `_next_ms` calls `pod_calm_next_ms`.
  - Move the rest as listed in Produces.
- [ ] **Step 4:** the Pro's `run.sh` passes, and both Pro golden checks report the same count as Task 0 with no
  difference. Then the Max's `run.sh` and its golden check pass.
- [ ] **Step 5:** commit: "Pro pod: the calm screen, the sent check and the Talk lists' helpers become seams the Max can call (#5320)".

### Task 3: The Max's Inbox state (`max_feed`)

**Files:** modify `max_feed.h` and `max_feed.c`. Test: `test_max_feed.c`.

**Interfaces (Produces):**
```c
// max_screen_kind_t gains: MAX_SCREEN_INBOX (a page), MAX_SCREEN_CALM, MAX_SCREEN_SENT, MAX_SCREEN_TALK_LIST.
typedef enum { MAX_LIST_TALK, MAX_LIST_TABS, MAX_LIST_TAB_AGENTS, MAX_LIST_APP_AGENTS } max_list_t;
// max_feed_t gains:
//   bool inbox; pod_calm_t calm; bool calm_on;
//   bool sent; uint32_t sent_ms;
//   struct { max_list_t list[3]; int16_t tab[3]; char app[3][CABLE_APP_ID_MAX]; int depth; } talk_nav;   // depth 0: no list
// max_screen_t gains: pod_calm_t calm; max_list_t list; int list_tab; const char *list_app;
bool max_feed_inbox_talk(max_feed_t *f, uint32_t now_ms);   // edge up: Talk's list; false when not inbox or a list is up
bool max_feed_inbox_back(max_feed_t *f, uint32_t now_ms);   // ‹ or a right swipe: one list back, or listening back to its list
bool max_feed_inbox_home(max_feed_t *f, uint32_t now_ms);   // edge down or the Needs you tab: every list and listening closed
typedef enum { MAX_PICK_RECENT, MAX_PICK_APP, MAX_PICK_TAB, MAX_PICK_AGENT } max_pick_t;   // max_feed.h: the view includes it, not the reverse
bool max_feed_list_pick(max_feed_t *f, max_pick_t kind, const char *id, int arg, bool voice_open, uint32_t now_ms,
                        max_talk_do_t *talk_do);
// RECENT row: max_talk_start on that agent (no-op when pod_model_talked_off); APP: Harness pushes TABS, another app
// pushes APP_AGENTS; TAB: pushes TAB_AGENTS; AGENT: max_talk_start (no-op when offline, D22b).
```
- `max_feed_screen` with `f->inbox`, in order:
  - UPDATE, then UNLINKED, as today;
  - then SENT while `now - sent_ms < POD_SENT_MS`;
  - then TALK while Talk is up;
  - then TALK_LIST while `talk_nav.depth`;
  - then INBOX while `ht_needs_waiting(&m->needs) > 0`;
  - else CALM, with `calm` drawn by `pod_model_calm_pick` when CALM begins (`calm_on` false → true). It is kept while
    CALM shows and cleared when another screen shows.
- In Inbox mode:
  - no toast, no bell and no unread entries;
  - the chime is unchanged (D22a);
  - Overview, AGENT and APPS never show.
- A successful card Reply sets `sent`. With `inbox` off, everything is as today.
- `max_feed_inbox(f, false, …)` closes the lists and ends listening as Talk's ✕ does.

- [ ] **Step 1: Failing tests:**
  - `inbox_page_when_waiting`: kind is INBOX with 1 waiting row.
  - `inbox_calm_pick_kept`: the kind is CALM and the pick holds across 50 `max_feed_screen` calls. A row coming and going
    ends CALM, so `calm_on` is false while INBOX shows and the next CALM takes a new pick.
  - `inbox_no_toast`: a ringing row in Inbox gives `screen.toast == NULL` and `waiting == 0`.
  - `inbox_unlinked`: link down gives UNLINKED.
  - `sent_then_calm`: a Reply's result OK on the last row gives SENT at +0 and +899 ms, and CALM at +900 ms.
  - `talk_stack`: talk, pick APP Harness, pick TAB 0, back, back gives depth 1, 2, 3, 2, 1. Home gives depth 0.
  - `recent_offline_noop`: picking an offline Recents row returns false and leaves listening off.
  - `inbox_off_mid_talk`: listening plus `max_feed_inbox(false)` ends the talk, depth 0, and the kind is OVERVIEW or
    EMPTY.
  - `pets_unchanged`: the existing `test_max_feed.c` cases pass untouched.
- [ ] **Step 2:** the Max's `run.sh`. Expected: FAIL to compile on the new names.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** the Max's `run.sh` passes, and its golden check still reports 29 matching.
- [ ] **Step 5:** commit: "Max: the Inbox mode's state: page, calm, sent check and Talk's lists (#5320)".

### Task 4: The Inbox page, calm and the sent check (`max_view`)

**Files:** modify `max_view.c`, `max_view.h`, `test/max_render.c`, `test/golden.sh` and `test/golden.txt`
(lines added only). Test: `test_max_view.c`.

- **Page:** today's CARD body (letter, Reply/Clarify, k/N, line, Again, Sending) under v3's compact header:
  - the pet in a circle with the orange rim;
  - the name;
  - `pod_card_where`'s line with the app icon;
  - a small mic.
  - The header's and card's x, y and sizes come from v3's `pageC` drawing.
  - Hits: today's card hits, with `band` for the k/N swipe.
- **Calm:**
  - Orbit: `pod_calm_draw(s, screen->calm, model, now, 600, -120, NULL)`.
  - StandBy: `pod_calm_draw(…, 600, -100, NULL)`.
  - No hits.
- **Sent:** black ground, a white 160 px disc centred on (960, 240), and `pod_check` 90 px.
- [ ] **Step 1: Failing tests.**
  - `test_max_view.c` `inbox_hits`: an INBOX frame has the NEED_REPLY and NEED_CLARIFY hits and the card band;
    CALM and SENT have 0 hits.
  - In `max_render.c`, add scenes for:
    - `inbox-1`;
    - `inbox-kn` (4 rows from 3 engines and apps, page 2);
    - `inbox-long` (an 8-line question dragged 3 rows);
    - `inbox-clarify` (the answer line);
    - `inbox-sent`;
    - `calm-orbit` (3 working);
    - `calm-orbit-asleep`;
    - `calm-clock` (wall at Mon 14 Dec 09:41, 3 working);
    - `calm-clock-idle`.
  - Add them to `golden.sh`'s list.
- [ ] **Step 2:** `bash test/golden.sh --check`. Expected: FAIL with the new screens missing.
- [ ] **Step 3:** implement. Then render each new PPM to PNG and compare it by eye with the mockup's board of the same
  state. Fix until they match, and record the baseline with `--record`. Then `git diff test/golden.txt` must show
  only added lines.
- [ ] **Step 4:** the Max's `run.sh` and `golden.sh --check` pass (38 screens). Both Pro golden checks pass unchanged.
- [ ] **Step 5:** commit: "Max: the Inbox page, Orbit and Clock, and the sent check (#5320)".

### Task 5: Talk's lists (`max_view`, or `max_inbox_view.c`)

**Files:** modify `max_view.c`, or create `main/app/max_inbox_view.c` if `max_view.c` would pass about 2,000 lines.
If created, add it to the Max's CMakeLists, `run.sh` and `golden.sh`. Also modify `max_view.h`
(`max_hit_kind_t` gains `MAX_HIT_RECENT, MAX_HIT_LIST_APP, MAX_HIT_TAB, MAX_HIT_LIST_AGENT, MAX_HIT_NEEDS_TAB`, and
`MAX_VIEW_HITS` rises to fit 5 Recents + the Apps cards + ‹ + the tab), plus `max_render.c` and `golden.sh`.

- **TALK list:**
  - Recents (5, `m->talked`, an offline one dimmed with no hit) on the left and Apps (`pod_apps_cards`, Harness
    first) on the right, side by side as in v3. Nothing scrolls.
  - With no Recents, Apps alone, as v3's "None".
- **TABS:** the tabs, with `pod_model_tab_waits` marking the ones that hold a question.
- **TAB_AGENTS and APP_AGENTS:** from `pod_model_tab_agents` and `pod_app_agents`, with offline agents dimmed and no
  hit (D22b).
- **Chrome on each list:** ‹ on each list past the first. While any row waits, the orange `Needs you · N` tab sits at
  the top centre and its tap is `MAX_HIT_NEEDS_TAB`.
- [ ] **Step 1: Failing tests.**
  - `test_max_view.c` `talk_list_hits`: 5 RECENT hits plus the app hits, no ‹ at depth 1, and ‹ at depth 2. The
    NEEDS_TAB hit is present only with a waiting row.
  - New golden scenes: `talk-lists`, `talk-lists-norecents`, `talk-tabs`, `talk-agents`, `talk-lists-needs` (the
    tab).
- [ ] **Step 2:** the golden check fails on the missing screens.
- [ ] **Step 3:** implement, compare with v3 by eye, and record.
- [ ] **Step 4:** the Max's `run.sh` and golden check pass (43 screens), the Pro's are unchanged, and
  `wc -l max_view.c` is at most about 2,000.
- [ ] **Step 5:** commit: "Max: Talk's Recents, Apps, Tabs and agents lists (#5320)".

### Task 6: Edge swipes and the app's routing

**Files:** modify `max_gesture.c` and `max_gesture.h`, and `max_app.c` (the touch task's dispatch). Test:
`test_max_gesture.c`.

**Interfaces (Produces):**
```c
// max_gesture_t gains MAX_GESTURE_EDGE_UP, MAX_GESTURE_EDGE_DOWN. max_gesture_state_t gains bool edges (set by the
// caller at DOWN, as band; true only in Inbox mode).
#define MAX_EDGE_BOTTOM_Y 380   // a stroke starting at or below it may be EDGE_UP (the Pro's POD_BOTTOM_Y: 100 px from the foot)
#define MAX_EDGE_TOP_Y 72       // a stroke starting above it may be EDGE_DOWN (the Pro's POD_BAR_H)
#define MAX_EDGE_SWIPE_PX 80    // POD_EDGE_SWIPE; vertical travel, |dy| * 2 > |dx| * 3 as pod_glue.c:624
```
- A contact that starts in an edge band with `edges` set never drags: the band beats `drag_ok`.
- `max_app` routing in Inbox mode:
  - EDGE_UP calls `max_feed_inbox_talk`;
  - EDGE_DOWN and NEEDS_TAB call `max_feed_inbox_home`;
  - PREV (a right swipe) on TALK_LIST or TALK calls `max_feed_inbox_back`, and on INBOX turns the page as today;
  - list taps map MAX_HIT_RECENT/LIST_APP/TAB/LIST_AGENT to `max_pick_t` and call `max_feed_list_pick`, and its `max_talk_do_t` is acted on as the page's Talk start is.
- [ ] **Step 1: Failing tests:**
  - `edge_up_from_bottom`: DOWN at y 400, lift at y 300 gives EDGE_UP.
  - `edge_down_from_top`: DOWN at y 40, lift at y 140 gives EDGE_DOWN.
  - `edge_needs_flag`: the same strokes with `edges` false give NONE.
  - `edge_band_beats_drag`: `drag_ok` with a start at y 400 gives no DRAG and gives EDGE_UP; a start at y 300 gives
    DRAG as today.
  - `sideways_still_pages`: a left swipe at y 240 is still NEXT.
- [ ] **Step 2:** the Max's `run.sh`. Expected: FAIL.
- [ ] **Step 3:** implement the gesture changes and the routing.
- [ ] **Step 4:** the Max's `run.sh` passes and the firmware builds.
- [ ] **Step 5:** commit: "Max: edge swipes open Talk and go back to the Inbox (#5320)".

### Task 7: Device app test, comment and docs

**Files:**
- `device-app/src-tauri/src/types.rs:27`: "None: no `screen` (a round dial, an older CLI or firmware)".
- `device-app/src-tauri/src/model.rs`, the tests module.
- `desktop/design/desktop-design-system.md:1091`.
- `docs/naming-system.md:47`.

- [ ] **Step 1:** add the test `the_screen_submenu_shows_for_a_max`. A `DialStatus` with `screen: Some(Some(ScreenMode::Inbox))`
  from a Max's status line gives `menu(&state)` a `Screen` submenu with `Pets` unchecked and `Inbox` checked.
  - It parses a JSON status line with `"board":"max"` and `"screen":"inbox"` through the same deserializer the app
    uses.
  - It passes at once: it pins behaviour the app already has, as the design says.
- [ ] **Step 2:** `cd device-app/src-tauri && cargo test`. Expected: PASS.
- [ ] **Step 3:** the docs lines, as the design lists them.
- [ ] **Step 4:** commit: "Device app and docs: the Screen menu is a Pro's or a Max's (#5320)".

### Task 8: Gates, PR, and the bench check

- [ ] **Step 1: Gates, and record their output for the PR:**
  - Pro: `run.sh` and both golden checks;
  - Max: `run.sh` and the golden check;
  - both firmware builds (`idf.py build` for the Pro and the Max);
  - `cargo test`;
  - `npm run local-checks` where it applies, with `HARNESS_TEST_WORKERS=4`.
- [ ] **Step 2:** push PNGs of the new Max screens to `assets/5320-max-inbox`, then open the PR:
  - labels: `tab:Leader` and `builder:Leader/Builder07`;
  - the harness-tab marker;
  - platforms: the Max and Pro firmware, and the Device app on macOS, Windows and Linux.
- [ ] **Step 3:** Diego's hand check on his Max, flashed only with his word, as in #5301:
  - Pets ↔ Inbox from the menu;
  - a question, then Reply and Clarify;
  - Orbit or Clock;
  - Talk by an edge swipe;
  - the mode kept over a reboot.
  - Results go on the PR.
