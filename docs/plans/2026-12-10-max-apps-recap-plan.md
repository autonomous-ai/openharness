# Harness Max M4: the Apps page and the Done recap (implementation plan)

> **For agentic workers:** execute with docs/joining.md phase 3, task by task. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** Two additions to Diego's Max, as v5 frames 07 and 09 draw them:
- an Apps page, opened from the Overview's app column, whose cards pick an app on the computer;
- the Done recap: a chip with the turn's age, a 72 px Back, a recap that scrolls, and a bell entry for a turn that
  asked to be told.

**Architecture:**
- **Max-only work starts on main.** The recap's text box and scroll, the bell's done entries, and the Apps view's
  drawing touch only Max files that #5045 leaves alone.
- **Pro seams come after #5045 merges.** The branch is rebased onto it first. The two seams are:
  - `pod/pod_apps.{c,h}`: the app helpers moved out of `pod_view.c`, plus `pod_apps_cards`;
  - `pod_model_recap_joined` in `pod_model.c`.
- **Faces and icons come after #5045 too.** The Max gains a full `mx_sb_36`, `mx_bd_30` and a 72 px icon set.
- **Then the wiring.** The Apps feed, `tier`, and the 72 px Back are wired on top.
- **No copied model code.** The Max's feed calls the Pro's model and seams.

**Tech Stack:**
- Pure C11 on the host (cc, UBSan): `max_feed`, `max_view` and the Pro's Pod model.
- ESP-IDF 5.5.4 for the device. Not built by the builder.
- Python 3 with Pillow: `gen_fonts.py --max` and `gen_app_icons.py --max`.
- Goldens: SHA-256 of 1920x480 PPMs.

**Spec:** `docs/plans/2026-12-10-max-apps-recap-design.md` (item #5048). Pixels:
`devices/harness-max/mockup/max-ui-v5.html` frames 01, 02, 07, 08, 09 and 11, in the main clone and read-only.

## Global Constraints

- Firmware only. No change under `cli/`. Nothing in the areas AGENTS.md names as no longer maintained.
- Builds and flashing:
  - No `idf.py` build and no flash by the builder or any subagent.
  - Host tests and goldens only.
  - The PM builds and flashes, and only with Diego's go.
- Reuse, never copy:
  - The Pro's Apps and recap model is reached only through `pod_apps.{c,h}` and `pod_model_recap_joined`.
  - The Pro's goldens (`golden.txt`, `golden-liberation.txt`) stay byte-identical.
  - The Pro's image grows by at most +1 KB.
- Copy is short, and an empty list shows nothing. The new copy, exactly:
  - `Apps`, `Shown`, `1 agent`, `N agents`;
  - `Done · now`, `Done · Nm ago`, `Done · Nh ago`, `Done · Nd ago` (`·` is U+00B7, `MID` in `max_view.c`).
- Log lines carry no ids. New lines: `max: app pick sent`, `max: app pick not sent (link busy)`, `max: apps page
  <p>/<n>`.
- Stack frames:
  - every Max file stays under `-Wframe-larger-than=4096` (`test/run.sh`);
  - `pod_apps.c` stays under 1 KB, in both the Pro's and the Max's `run.sh`, as `pod_card.c` is.
- A tap acts on what was drawn under its touch-down: a hit carries the id drawn (M2's rule). The feed is called under
  `max_app.c`'s lock, and every cable send happens after the unlock (M3's rule).
- `max_app.c` is not host-built. Its changes are checked by reading, by CI's `max-firmware-build`, and by the PM's
  bench.
- Every task is marked **main-now** or **after #5045**:
  - main-now: it touches no file of PR #5045 (head fef134b912, read-only, never fetched into refs);
  - after #5045: it starts only on the branch rebased onto a main that holds #5045.

## Decisions this plan makes

Each follows from the spec, the code or the mockup. Questions 1-5 at the end ask the leader to confirm the ones the
spec leaves open.

1. **The 72 px Back.**
   - v5's `backCol()` is the one Back column of every agent page it draws: 02 working and 07 recap, both at 72 px at
     (44,268).
   - So the Max's agent page draws its Back at 72 on every state, and `page-working` changes too.
   - The asking page (`page-needs`) has no v5 frame but shares the column (question 1).
2. **The icons and the tile at 72 px.**
   - App icons: a 72 px Max set, baked like the 104 and 44 sets (`MAX_SIZES (104, 44, 72)`).
   - The Harness tile at 72 px draws its "H" in a new cut face, `mx_bd_30` (v5: `round(72 * .42)` = 30), with radius
     `(24 * 72 + 50) / 100` = 17.
   - Linking the Pro's `pod/app_icons.c` instead would bring its 60, 26 and 24 px sets too: about 610 KB against
     about 243 KB.
3. **The Apps card's name.** It is drawn in SemiBold 36 as v5 draws it, so `mx_sb_36` gets full coverage. Talk's
   `Listening` and `Sending` bake the same.
4. **The Shown card.** It is the app the Overview's column names: the screen's `app_id`, or the `harness` card when
   that is `""`.
   - This is `shown` whenever the daemon sends an app's ring.
   - It stays Harness while the window's tab is shown, as the Overview does (question 5).
5. **A pick lands on the Overview's first page.** The new app's ring replaces the list.
6. **The toast shows over Apps,** as over every linked screen but the card (M3).
7. **The bell (question 2).**
   - It counts the waiting rows (`ht_needs_waiting`, M3) plus the unread entries of agents that:
     - are on the Overview's list;
     - hold no row (`pod_model_holds_row`);
     - do not need you.
   - A tap opens rows first, as M3 does and as the Pro's Notices lists them, then the newest entry. Rows carry no
     arrival time to compare.
   - A tap on a done entry sends nothing to the computer, as M3's bell.
8. **When an entry is read.** It is read whenever `max_feed_screen` derives that agent's page as the screen (the Pro:
   "opening an agent marks its unread entry read"), and at filing when the page is already on the glass.
9. **Where the recap scrolls.** On the Done page only, the spec's scope (question 3). Failed and Resting keep M2's four
   rows and ellipsis.
   - The scroll counts whole rows of 48 px.
   - A row the recap reaches by scrolling never gets dots.
   - The last stored row ends with dots only when the model cut the recap (`recap_cut`), and only while that row is
     drawn.

## Review Focus

1. **Row counts that disagree, or are too many** (`waiting + working > count`, `count > 8`). The dots clamp: yellow
   first, then lavender, then faint, never more than `count` or 8.
   - Test: Task 3 `test_apps_dots_clamp`.
2. **The app list changes while Apps is open** (an `apps` frame with fewer rows, or another app shown). The page
   clamps to its last page, Shown follows, and nothing is drawn past the cards.
   - Test: Task 9 `test_apps_list_changes_under_the_page`.
3. **A long or non-Latin app name.** It is cut on a character to the card's 232 px, and its letters ink (full
   `mx_sb_36`).
   - Tests: Task 3 `test_apps_long_name` and Task 7 `test_apps_name_face_draws_any_name`.
4. **A new recap while the old one is scrolled, or a stale scroll past the end.** The scroll resets, the view clamps
   it, and the box never shows blank rows.
   - Tests: Task 1 `test_recap_scroll_clamps` (view) and `test_recap_scroll_resets` (feed).
5. **An entry whose agent left the list, holds a row, or needs you.** It is not counted, and a bell tap opens only
   what it can.
   - Test: Task 2 `test_bell_counts_done_entries`.

## File map

| File | Responsibility | Tasks |
| --- | --- | --- |
| `devices/harness-max/firmware/main/app/max_view.{c,h}` | Recap box and page chip; Apps page; app column hit; 72 px Back | 1, 3, 11 |
| `devices/harness-max/firmware/main/app/max_feed.{c,h}` | Recap scroll; bell's done entries; Apps state; `tier` | 1, 2, 3 (types), 9, 10 |
| `devices/harness-max/firmware/main/app/max_app.c` | Recap drag; Apps taps, pick send and swipe; `tier` | 1, 3, 9, 10 |
| `devices/harness-max/firmware/main/app/max_fonts.h` | `mx_bd_30` | 7 |
| `devices/harness-max/firmware/main/app/max_app_icons.{c,h}` | 72 px set (generated, committed) | 8 |
| `devices/harness-max/firmware/main/CMakeLists.txt` | Builds `pod_apps.c` | 5 |
| `devices/harness-max/firmware/test/{run.sh,golden.sh}` | Links `pod_apps.c`; new screens | 5, 1, 9, 10 |
| `devices/harness-max/firmware/test/{test_max_view.c,test_max_feed.c,max_render.c,golden.txt}` | Tests and goldens | 1-3, 9-11 |
| `devices/harness-max/firmware/test/{test_max_fonts.py,test_max_icons.py}` | Faces and icons | 7, 8 |
| `devices/harness-max/firmware/README.md` | M4 paragraph, layout, logs, Bench M4 | 12 |
| `devices/harness-pro/firmware/main/pod/pod_apps.{c,h}` (new) | Moved helpers + `pod_apps_cards` | 4 |
| `devices/harness-pro/firmware/main/pod/pod_view.{c,h}` | Helpers removed; includes `pod_apps.h` | 4 |
| `devices/harness-pro/firmware/main/pod/pod_model.{c,h}`, `main/app/pod_glue.c` | `pod_model_recap_joined` | 6 |
| `devices/harness-pro/firmware/main/CMakeLists.txt`, `test/run.sh`, `test/test_pod_apps.c` (new), `test/test_pod_model.c` | Pro build and tests | 4, 6 |
| `devices/harness-pro/firmware/scripts/{gen_fonts.py,gen_app_icons.py}` | Max faces and 72 px set | 7, 8 |
| `scripts/ci-plan.py` | `PR_READS["max"]` gains `pod_apps.*` | 5 |

## Order and #5045

- **Main-now: Tasks 1, 2 and 3.**
  - They touch `max_view.*`, `max_feed.*`, `max_app.c`, the Max's tests, `max_render.c`, `golden.sh` and `golden.txt`.
    None of these is #5045's.
  - They share files, so the queue runs them one after another.
- **The rebase gate (not a task).** Once #5045 merges, rebase the branch onto main, then run with Tasks 1-3 applied:
  - the Max's `run.sh` and `golden.sh --check` (21 screens);
  - the Pro's `run.sh` and `golden.sh --check`, both fonts.

  The Max goldens recorded on main hold: #5045 changes `gen_fonts.py`'s layout engine, but its own `max-golden` passed
  with the Max's `golden.txt` untouched.
- **If #5045 is still open when Tasks 1-3 are done,** the item parks: docs/joining.md "Parked" (#5006), with the
  comment naming #5045.
- **After #5045: Tasks 4-12.** Each task names the #5045 hunk it meets. Once the gate passes:
  - 4, 6, 7 and 8 share no file and can run side by side;
  - 5 follows 4;
  - 9 follows 3, 5 and 7;
  - 10 follows 2 and 6;
  - 11 follows 7 and 8;
  - 12 is last.
- **Shared files serialize 9, 10 and 11.** All three edit `max_feed.c`, `test_max_feed.c`, `max_render.c` or
  `golden.txt`, and they share no dependency, so the queue runs them one at a time in whatever order they become
  ready.

## Goldens (Max, `test/golden.sh`)

| Screen | Change | Task | Why |
| --- | --- | --- | --- |
| `page-done` | changed | 1, then 11 | T1: the Done chip's #06231a fill (frame 07). T11: the 72 px Back at (44,268). Its recap is one line, so no ellipsis change shows. |
| `page-working` | changed | 11 | v5 frame 02 draws its Back with the same `backCol()`: 72 px at (44,268) |
| `page-needs` | changed | 11 | The asking page shares the agent page's Back column (decision 1, question 1) |
| `recap`, `recap-scrolled` | new | 1, re-recorded in 11 | Frame 07's text; a long recap after a 2-row drag |
| `apps`, `apps-page2`, `apps-none` | new | 9 | Frame 09: 6 cards; the second page of 9 apps; header and Back alone |
| `overview-bell-done` | new | 10 | page1 with flaky-e2e's turn filed as `list`: the bell counts 1 |

**Unchanged, 16 screens:**
- the screens: `unlinked`, `empty`, `page1`, `page2`, `talk-listening`, `talk-sending`, `card`, `card-reply-alone`,
  `card-answer-in`, `card-kn`, `card-sending`, `card-again`, `card-not-sent`, `card-reply-talk`, `toast`, `bell`;
- why they hold:
  - none of them draws a Back column;
  - the app column's new hit is not drawn;
  - the cells keep M2's chip fill and `Done` alone;
  - their summaries are filed `silent`;
  - Talk's `Listening` and `Sending` glyphs are baked the same in the full `mx_sb_36`.

The end state is `golden: 25 screens match`. Every Pro golden is unchanged.

---

### Task 1: The recap's text box, page chip and scroll

**main-now** · effort **high** · depends on: none.

**Files:**
- Modify:
  - `devices/harness-max/firmware/main/app/max_view.{c,h}`;
  - `devices/harness-max/firmware/main/app/max_feed.{c,h}`;
  - `devices/harness-max/firmware/main/app/max_app.c`.
- Test:
  - `devices/harness-max/firmware/test/test_max_view.c`;
  - `devices/harness-max/firmware/test/test_max_feed.c`;
  - `devices/harness-max/firmware/test/max_render.c`;
  - `devices/harness-max/firmware/test/golden.sh` (the header comment and the list);
  - `devices/harness-max/firmware/test/golden.txt`.

**Interfaces:**
- Produces in `max_view.h`:
  - `max_hits_t.recap_rows` (`int16_t`): on an AGENT Done page, all the recap's rows as drawn; else 0.
  - `void max_view_page_chip_text(const max_screen_t *screen, uint32_t now_ms, char *out, size_t n);`: the page's
    chip. Done reads `Done · now` under a minute; every other case is `max_view_chip_text`'s words for cell 0.
- Produces in `max_feed.h`:
  - `max_screen_t.recap_scroll` (`int16_t`, AGENT): the feed's first row on the glass. The view clamps it.
  - `max_feed_t.recap_scroll, recap_from` (`int16_t`).
  - `bool max_feed_recap_drag(max_feed_t *f, const char *agent, bool first, int travel, int rows);`
    - `travel` is in px; a finger moving up is positive.
    - The new scroll is `recap_from + travel / 48`, in whole rows, clamped to `0..max(rows - 4, 0)`.
    - `first` records `recap_from`.
    - It returns false (no change) when `agent` is not `page_agent` or the scroll stays.

- [ ] **Step 1: The failing tests.**
  - In `test_max_view.c`:
    - `test_page_chip_texts`: a Done page with `act_ms = NOW - s*1000`. `max_view_page_chip_text` gives:

      | s | Text |
      | --- | --- |
      | 0 | `Done · now` |
      | 59 | `Done · now` |
      | 60 | `Done · 1m ago` |
      | 3540 | `Done · 59m ago` |
      | 3600 | `Done · 1h ago` |
      | 86400 | `Done · 1d ago` |

      A Failed page at 30 s gives `Failed`. `max_view` at s = 30 returns at most 30000.
    - `test_page_done` (changed):
      - `check_chip_at(..., DONE, 0x06231A, "Done " MID " 2m ago")`;
      - its 6-line recap draws 4 rows with no dots, and `rows[3]->text` is `"Third line."`;
      - `hits.recap_rows == 7`;
      - the `recap_cut` case keeps its dots on row 2.
    - `test_recap_scrolls`:
      - a Done agent with 10 one-row lines, `"Line 1."` to `"Line 10."`;
      - at `recap_scroll` 3, the rows are `"Line 4."`..`"Line 7."` at y 140 + 48k, none ending in dots, and
        `hits.recap_rows == 10`;
      - with `recap_cut` set, `recap_scroll` 6 draws `"Line 10."` ending in dots, and `recap_scroll` 0 draws no dots.
    - `test_recap_scroll_clamps`: `recap_scroll` 99 draws `"Line 7."`..`"Line 10."`.
    - `test_recap_touch`, on that 10-row page:
      - `max_view_touch` at (600,200) gives the PAGE hit and `drag_ok`;
      - (600,400) and (1720,200) give no `drag_ok`;
      - a 3-row recap gives no `drag_ok` anywhere.
  - In `test_max_feed.c`:
    - `test_recap_drag`, with "a" opened on a recap and `rows` 10:
      - `max_feed_recap_drag(…, "b", true, 96, 10)` is false;
      - `("a", true, 96, 10)` makes `screen().recap_scroll` 2;
      - `("a", false, 100, 10)` is false;
      - `("a", false, 48*20, 10)` gives 6;
      - `("a", true, -144, 10)` gives 3;
      - `("a", false, -999, 10)` gives 0;
      - `("a", true, 96, 4)` is false.
    - `test_recap_scroll_resets`: a scroll of 2 goes back to 0 after each of:
      - `max_feed_summary` for "a";
      - `turn` `started` for "a";
      - `max_feed_step`, `max_feed_goto`, `max_feed_back` then `max_feed_open`.
- [ ] **Step 2: Run them; they fail.**
  - Run: `bash test/run.sh`, from `devices/harness-max/firmware`.
  - Expected: the build fails on `max_view_page_chip_text`, `recap_rows` and `max_feed_recap_drag` being undeclared.
  - Commit red: `test: Max recap chip, box and scroll (#5048)`.
- [ ] **Step 3: The code.**
  - **`max_view.c`:**
    - `#define DONE_FILL 0x06231A`.
    - `chip_at` takes its fill:
      - the cells pass M1's (`NEEDS_FILL` for Needs you, else `GROUND`);
      - `page_settled` passes `DONE_FILL` for Done.
    - `page_settled` uses `max_view_page_chip_text`.
    - The recap box (Done only), in stack-safe form:
      - walk each recap line, wrapping `TEXT_ROWS` rows at a time into one `rows[TEXT_ROWS][POD_ROW_MAX]`;
        `past_rows` gives the rest, and a word longer than a row is cut with dots as `wrap()` does;
      - a first pass counts the rows;
      - the second draws rows `first..first+3`, with `first = min(recap_scroll, max(rows - 4, 0))`;
      - no buffer grows with the recap.
    - `hits->recap_rows` is set on the Done page and reset to 0 in `max_view()`.
    - `max_view_touch`: `drag_ok` also when all hold:
      - `kind == MAX_SCREEN_AGENT`;
      - `recap_rows > TEXT_ROWS`;
      - the point is in x 560..1710 and y 140..332.
  - **`max_feed.c`:**
    - a static `scroll_reset(f)`, called by `max_feed_open`, `max_feed_step`, `max_feed_goto` and `close_page`, and by
      `max_feed_summary` and `turn` `started` when the id is `page_agent`;
    - the AGENT branch of `max_feed_screen` copies `recap_scroll`.
  - **`max_app.c`, `drag()`:**
    - on an AGENT contact, read `s_hits.recap_rows` as last drawn (only while `s_hits.kind` is still AGENT), then call
      `max_feed_recap_drag(&s_feed, t->hit.agent, t->first_drag, travel, t->lines)`;
    - the card path stays.
- [ ] **Step 4: The goldens.**
  - **`max_render.c`:**
    - `recap`: flaky-e2e's summary carries frame 07's recap ("Found it: the checkout test raced the cart request. It
      now waits for the response, and 50 runs in a row pass on macOS and Linux. The fix is one line in
      checkout.spec.ts."), and its page is open at 2 min.
    - `recap-scrolled`: that recap with four more lines, each newline-separated:
      - "The other two flaky tests shared the same wait, so they pass now too."
      - "I left a note in the test plan."
      - "Nothing else changed in checkout."
      - "The CI run on main is green."

      Render once and read `hits.recap_rows`. Then call `max_feed_recap_drag(&f, "flaky-e2e", true, 96,
      hits.recap_rows)` and render again. Fail when it returns false.
  - **`golden.sh`:** add both to the list and the header.
  - **Record:** `bash test/golden.sh --record`. `git diff test/golden.txt` shows `page-done` changed and `recap` and
    `recap-scrolled` added, nothing else.
- [ ] **Step 5: Run.** `bash test/run.sh` passes, and `bash test/golden.sh --check` prints `golden: 21 screens match`.
- [ ] **Step 6: Commit.** `Max: the Done recap's chip, box and scroll (#5048)`.

### Task 2: The bell counts and opens done entries

**main-now** · effort **high** · depends on: none.

**Files:**
- Modify: `devices/harness-max/firmware/main/app/max_feed.{c,h}`: the comments of `waiting` and `max_feed_bell`.
- Test: `devices/harness-max/firmware/test/test_max_feed.c`.

**Interfaces:**
- Consumes these, all on main:
  - `pod_model_unread_add`, `_read` and `_find`;
  - `pod_model_holds_row`;
  - `ht_needs_waiting`;
  - `max_feed_open`.
- Produces:
  - `max_screen_t.waiting` (OVERVIEW and EMPTY): the waiting rows plus the counting entries (decision 7).
  - `max_feed_bell`: rows first (M3). Otherwise it calls `max_feed_open` on the newest counting entry's agent; when
    that opens, it calls `pod_model_unread_read` and returns true.
  - The AGENT branch of `max_feed_screen` reads the shown agent's entry. That covers a page opened by a cell, a swipe,
    the next column or a card's face.

- [ ] **Step 1: The failing tests.** Entries are filed with `pod_model_unread_add(&s_model, id, id, "Fixed it.", 12,
  at)`.
  - `test_bell_counts_done_entries`:
    - an entry for "a": `screen().waiting == 1`;
    - one for "zz" (not listed): still 1;
    - needs on, a waiting row for "b" and an entry for "b": 2 (b's entry is hidden by its row);
    - needs off, a question on "c" and an entry for "c": not counted;
    - a link drop and relink: 0.
  - `test_bell_opens_a_done_entry`:
    - entries for "a" (2000) and "b" (2100);
    - `max_feed_bell(…, 3000)` is true, and right after it `pod_model_unread_find("b") == NULL` while "a"'s stays;
    - `screen()` is AGENT with `cell[0]` "b", and no card is up;
    - `max_feed_back`, then the bell again: "a";
    - then `!max_feed_bell` and `waiting == 0`.
  - `test_bell_rows_before_entries`: a waiting row and an entry; the bell opens the card (`card_up()`).
  - `test_bell_entry_under_talk`: with Talk up, `!max_feed_bell`, and the entry stays.
  - `test_page_reads_its_entry`:
    - an entry for "a"; `max_feed_open("a")`; `screen()` is AGENT, and the entry is gone;
    - page "a" open, a card up over it (a row for "b"), and an entry filed for "a": `screen()` is CARD, and the entry
      stays;
    - `act(POD_A_NEED_ASIDE, …)`, then `screen()`: AGENT "a", and the entry is gone.
- [ ] **Step 2: Run; they fail.** `bash test/run.sh` stops at `test_max_feed` with `FAIL test_max_feed.c:<line>:
  screen().waiting == 1`. Commit red.
- [ ] **Step 3: The code, in `max_feed.c`.**
  - A static `counts(f, entry)` holds when all of these do:
    - the agent is on `max_feed_list`;
    - `!pod_model_holds_row`;
    - `max_state_of` is not `MAX_STATE_NEEDS`.
  - `max_feed_screen` adds the counting entries to `waiting`.
  - Its AGENT branch calls `pod_model_unread_read(f->model, walk[i]->id)` when that agent holds an entry. The revision
    moves once, so the render task draws once more.
  - `max_feed_bell`'s entry path takes the first counting entry in `unread[]`, which is newest first. It opens that
    page and reads the entry. It is refused under Talk (`voice_in_the_way`), as M3's bell is.
- [ ] **Step 4: Run.** `bash test/run.sh` passes, and `golden.sh --check` matches 21 screens.
- [ ] **Step 5: Commit.** `Max: the bell counts and opens done entries (#5048)`.

### Task 3: The Apps page's view and the app column's hit

**main-now** · effort **high** · depends on: none.

**Files:**
- Modify:
  - `devices/harness-max/firmware/main/app/max_view.{c,h}`;
  - `devices/harness-max/firmware/main/app/max_feed.h` (types only);
  - `devices/harness-max/firmware/main/app/max_app.c` (two no-op cases).
- Test: `devices/harness-max/firmware/test/test_max_view.c`.

**Interfaces:**
- Produces in `max_feed.h`:
  - `#define MAX_APPS_PER_PAGE 6`;
  - `MAX_SCREEN_APPS`, appended to `max_screen_kind_t`;
  - in `max_screen_t`:
    - `const pod_app_t *app_card[MAX_APPS_PER_PAGE]; int app_cards;`: this page's cards, in `pod_apps_cards`' order;
    - `int app_shown_card;`: the index of the Shown card, -1 for none on this page.
- Produces in `max_view.h`:
  - `MAX_HIT_APPS` (the app column) and `MAX_HIT_APP` (a card; `agent` holds the row id), appended;
  - `#define MAX_VIEW_HITS 8`: the toast, Back and 6 cards;
  - `#define MAX_BAND_APPS_X0 240` and `#define MAX_BAND_APPS_X1 1920`.

- [ ] **Step 1: The failing tests.** Screens are built by hand over a static `pod_app_t` array.
  - `test_app_column_opens_apps`:
    - OVERVIEW and EMPTY each have a `MAX_HIT_APPS` hit at (0,0,272,480);
    - `max_view_touch` at (100,200) returns it, with the band 272..1744 unchanged;
    - the existing tests' Overview and Empty hit counts grow by one.
  - `test_apps_page`. The cards, in this order (count/waiting/working):
    - harness 2/0/1;
    - orca 5/2/1, Shown;
    - vscode `VS Code` 2/0/1;
    - terminal 1/0/0;
    - claude 1/1/0;
    - codex 3/0/2.

    It checks:
    - `text_at(&mx_sb_46, "Apps", 40, 40)` in INK, and a 2x480 rect at x 238 in LINE;
    - the hits: `n == 7`; BACK (0,0,238,480); APP i at (256+276i, 32, 264, 416), its `agent` the row id;
    - the band is 240..1920, and `kind` is APPS;
    - each card is a 264x416 rect at radius 28, its border LAVENDER on orca and 0x1D1E25 on the others, filled
      GROUND inset 2;
    - orca's 104 px image is at (612,64); the harness card is the tile at (336,64,104) with `mx_bd_44` "H";
    - the names are `mx_sb_36` runs centred in (x+16, 232) at y 190;
    - the counts are `mx_rg_30` DIM at y 242: `2 agents`, `5 agents`, `1 agent`;
    - orca's dots are 5 of 16 px at y 300, 10 apart, centred (first x = x+72): WAIT, WAIT, LAVENDER, FAINT, FAINT;
    - one `mx_sb_28` "Shown" run in LAVENDER, in a 52-high pill at y 360, `tw + 52` wide and centred on orca's card;
      no other card has one.
  - `test_apps_dots_clamp`:

    | count/waiting/working | Dots |
    | --- | --- |
    | 3/9/9 | 3 WAIT |
    | 12/0/2 | 8: 2 LAVENDER, 6 FAINT |
    | 1/0/0 | 1 FAINT |
  - `test_apps_long_name`: "A very long application name": its run is at most 232 wide and cut on a character.
  - `test_apps_none`: `app_cards` 0 draws "Apps", the line and the chevron, and `hits.n == 1` (Back).
  - `test_apps_toast_hits`: APPS with a toast and 6 cards: `hits.n == 8`, and `hit[0]` is TOAST.
  - `test_apps_touch`: on APPS, (400,200) gives APP, band 240..1920 and no `drag_ok`; (100,200) gives BACK.
- [ ] **Step 2: Run; they fail.** `bash test/run.sh` fails to build on `MAX_SCREEN_APPS` and `MAX_HIT_APPS`. Commit
  red.
- [ ] **Step 3: The code.**
  - **`max_view.c`, `apps_page()`:**
    - Positions from the spec's frame 09.
    - Card: `CARD_X0 256`, `CARD_STEP 276`, `CARD_Y 32`, 264x416 at radius 28.
    - Card contents: icon at (x+80, 64); name inset 16 and 232 wide at y 190; count at y 242; dots at y 300; Shown at
      y 360.
    - The Shown pill: 52 high, padding 24, a 2 px border at 0x55 over GROUND, no disc.
    - Back's chevron is `back_chevron`'s baked image drawn 8 px right and 30 px down, at v5's (60,180); no new stroke
      image.
    - The Harness card: `!strcmp(id, POD_APP_HARNESS)` draws `harness_tile(…, 104, &mx_bd_44)`. `POD_APP_HARNESS`
      comes from `pod/pod_view.h`, which keeps it after Task 4 through `pod_apps.h`.
    - Hits: the toast first, then Back, then the cards. Copy: `APPS_TITLE "Apps"`, `SHOWN "Shown"`.
  - **`max_view.c`, the column:** OVERVIEW and EMPTY add `MAX_HIT_APPS` (0,0,272,480).
  - **`max_app.c`:** `tap()` gains `case MAX_HIT_APPS: case MAX_HIT_APP: break;`, which Task 9 wires.
- [ ] **Step 4: Run.** `bash test/run.sh` passes, and `golden.sh --check` matches 21 screens: the hit is not drawn.
- [ ] **Step 5: Commit.** `Max: the Apps page's view and the app column's hit (#5048)`.

### Task 4: The `pod_apps` seam in the Pro tree

**after #5045** · effort **high** · depends on: the rebase gate.

**Against #5045:**
- `pod_view.c`: #5045's hunk `@@ -11,8 +11,29` sits just above the helpers at lines 34-75, so moving them on main
  would conflict there.
- `test/run.sh`: #5045 edits lines 47 and 120, beside `cable_task`.
- `main/CMakeLists.txt`: #5045 adds sources at lines 41 and 54, beside `pod/pod_card.c`.

**Files:**
- Create:
  - `devices/harness-pro/firmware/main/pod/pod_apps.{c,h}`;
  - `devices/harness-pro/firmware/test/test_pod_apps.c`.
- Modify:
  - `devices/harness-pro/firmware/main/pod/pod_view.c`: remove `other_app`, `pod_home_switch`, `pod_home_app_cards`
    and `pod_app_agents`;
  - `devices/harness-pro/firmware/main/pod/pod_view.h`: their declarations and `POD_APP_HARNESS` move out, and it
    includes `pod_apps.h`;
  - `devices/harness-pro/firmware/main/CMakeLists.txt`: adds `pod/pod_apps.c`;
  - `devices/harness-pro/firmware/test/run.sh`: `pod_apps.c` joins `cable_task`, under the 1 KB cap.

**Interfaces:**
- Produces `pod_apps.h`, which includes only `pod_model.h`. Its contents:
  - `#define POD_APP_HARNESS "harness"`;
  - `bool pod_home_switch(const pod_model_t *);`
  - `int pod_home_app_cards(const pod_model_t *, uint8_t *out, int cap);`
  - `int pod_app_agents(const pod_model_t *, const char *app_id, const pod_agent_t *out[], int max);`

  These three move with their comments, unchanged. It adds:
  - `int pod_apps_cards(const pod_model_t *, uint8_t *out, int cap);`: indices into `m->apps`. The `harness` row
    comes first when its count is above 0, then every other row with a count above 0, in the daemon's order. It
    returns how many there are and writes at most `cap` (`out` may be NULL).

- [ ] **Step 1: The failing test.** `test_pod_apps.c` includes only `pod/pod_apps.h`.
  - `test_cards_harness_first`: rows orca 2, vscode 1, harness 1, cursor 3 give `{2, 0, 1, 3}`.
  - `test_cards_skip_empty`: harness 0, orca 0 and vscode 2 give `{2}`; no rows gives 0.
  - `test_cards_sixteen`: 16 rows with harness last give 16, harness first.
  - `test_cards_cap`: `cap` 6 writes 6 and returns 16; `out` NULL returns 16.
  - `test_moved_helpers_link_here`: `pod_home_switch` and `pod_app_agents` called with the `test_pod_nav.c` fixtures
    give its values: true with a window, the switch and another app; codex's two agents.
- [ ] **Step 2: Run; it fails.** `bash test/run.sh`, from `devices/harness-pro/firmware`, fails on `pod/pod_apps.h:
  No such file`. Commit red.
- [ ] **Step 3: The code.** Move the four helpers byte for byte, add `pod_apps_cards`, and wire the build. `pod_view.c`
  keeps `pod_home_apps` and `pod_home_working`.
- [ ] **Step 4: Run.**
  - `bash test/run.sh` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/run.sh` pass, `test_pod_nav`'s app
    tests unchanged.
  - `bash test/golden.sh --check` and the Liberation `--check` print every screen matching.
  - `python3 test/test_tree_isolation.py` passes.
- [ ] **Step 5: Commit.** `Pro: move the app helpers into pod_apps (#5048)`.

### Task 5: The Max builds `pod_apps`

**after #5045** · effort **medium** · depends on: Task 4.

**Against #5045:** the Max's `main/CMakeLists.txt` is #5045's file. Its hunk is the `CABLE_SCREEN_MODES=0` line at
line 101; this task adds one source near line 53, so no hunk overlaps.

**Files:**
- `devices/harness-max/firmware/main/CMakeLists.txt` (`"${PRO_MAIN}/pod/pod_apps.c"`).
- `devices/harness-max/firmware/test/run.sh`: compiles `pod_apps.o` alone under `-Wframe-larger-than=1024` and links
  it into `test_max_feed` and `test_max_talk_voice`.
- `devices/harness-max/firmware/test/golden.sh`: compiles `pod_apps.c`.
- `scripts/ci-plan.py`: `PR_READS["max"]` gains `"main/pod/pod_apps.c"` and `"main/pod/pod_apps.h"` before
  `"main/pod/pod_card.c"`.

- [ ] **Step 1: The failing test.** Add the source to the Max's `CMakeLists.txt`, then run, from `scripts/tests`:
  `CROSS_READ_SCAN_REQUIRED=1 python3 -m unittest -v
  test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`. It fails with the subtest for
  `devices/harness-pro/firmware/main/pod/pod_apps.c`. Commit red.
- [ ] **Step 2: The code.** Change `PR_READS`, `run.sh` and `golden.sh`.
- [ ] **Step 3: Run.**
  - The test above passes, as does `python3 -m unittest test_ci_plan`.
  - The Max's `bash test/run.sh` passes, and `golden.sh --check` matches every screen with `golden.txt` untouched.
- [ ] **Step 4: Commit.** `Max: build the Pro's pod_apps (#5048)`.

### Task 6: `pod_model_recap_joined`

**after #5045** · effort **high** · depends on: the rebase gate.

**Against #5045:**
- `pod_model.c`: it appends functions after `pod_model_take_reads` (`@@ -1074`).
- `pod_model.h`: it edits beside the unread section (`@@ -247`, `@@ -283`).
- `test_pod_model.c`: it adds tests and `main()` calls (`@@ -1738`, `@@ -1798`).
- `pod_glue.c`: it edits elsewhere, but the file is #5045's.

**Files:**
- `devices/harness-pro/firmware/main/pod/pod_model.{c,h}`;
- `devices/harness-pro/firmware/main/app/pod_glue.c`: `pod_ui_notify_text`'s join loop becomes the call;
- Test: `devices/harness-pro/firmware/test/test_pod_model.c`.

**Interfaces:**
- Produces, in `pod_model.h` beside the unread calls:
  - `void pod_model_recap_joined(const pod_agent_t *a, char *out, size_t cap);`
    - the recap's lines joined with one space, empty lines skipped, cut to `cap` and trimmed on a character
      (`pod_utf8_trim`), as the Notices entry shows them;
    - `""` for a NULL agent or no lines;
    - nothing written when `cap` is 0.

- [ ] **Step 1: The failing test.** `pod_model_test_recap_joined_matches_the_old_join` in `test_pod_model.c` keeps a
  static copy of the old loop (`pod_glue.c:1144-1155` before this task) as its oracle. Each case compares the strings
  and NUL-terminates within `cap = POD_UNREAD_TEXT`:
  - no recap;
  - one line;
  - three lines;
  - an empty line between two;
  - lines whose join passes 239 bytes;
  - a 2-byte character across byte 239;
  - 64 lines filling 2048 bytes;
  - `cap` 1, which gives `""`.
- [ ] **Step 2: Run; it fails.** The Pro's `bash test/run.sh` stops at the link: `pod_model_recap_joined` is
  undefined. Commit red.
- [ ] **Step 3: The code.** Move the loop into `pod_model.c`. In `pod_glue.c`, replace it with
  `pod_model_recap_joined(a, joined, sizeof joined)`.
- [ ] **Step 4: Run.**
  - The Pro's `run.sh` passes, both fonts, with `test_ph_glue`'s Notices checks unchanged.
  - `golden.sh --check` passes, both fonts.
  - The Max's `run.sh` passes.
- [ ] **Step 5: Commit.** `Pro: the recap's joined text as pod_model_recap_joined (#5048)`.

### Task 7: The Max's faces, a full `mx_sb_36` and `mx_bd_30`

**after #5045** · effort **medium** · depends on: the rebase gate.

**Against #5045:**
- `gen_fonts.py`: #5045's hunk `@@ -41,22` ends where `MAX_FACES` begins.
- It also changes `bake()`'s layout engine (`@@ -89`). These faces are baked with #5045's engine.

**Files:**
- `devices/harness-pro/firmware/scripts/gen_fonts.py`:
  - `MAX_FACES`: `mx_sb_36`'s cut goes, and its comment becomes "Talk's state word, the Apps card's name";
  - `('mx_bd_30', 'Inter-Bold.ttf', 30, 'H', CONSOLE_EXTRA)` is appended, commented "the 72 px Harness tile (the
    agent page's Back)".
- `devices/harness-max/firmware/main/app/max_fonts.h`: `mx_bd_30`, appended.
- Test: `devices/harness-max/firmware/test/test_max_fonts.py`.

- [ ] **Step 1: The failing tests.**
  - `FACES` ends `…, 'mx_bd_28', 'mx_bd_30'`.
  - `CUT` drops `mx_sb_36` and adds `'mx_bd_30': 'H'`.
  - New `test_apps_name_face_draws_any_name`: `mx_sb_36` inks every letter of `"VS Code Ghostty WezTerm"` and U+01A0.
- [ ] **Step 2: Run; it fails.** `python3 test/test_max_fonts.py` fails `test_only_the_max_faces`. Commit red.
- [ ] **Step 3: The code.** Edit `MAX_FACES` and `max_fonts.h`.
- [ ] **Step 4: Run.**
  - `python3 test/test_max_fonts.py` and `bash test/run.sh` pass.
  - `bash test/golden.sh --check` matches every screen with `golden.txt` untouched, `talk-listening` and
    `talk-sending` included.
  - The Pro's `run.sh` passes: its faces are unchanged.
- [ ] **Step 5: Commit.** `Max: the Apps name face and the 72 px tile's H (#5048)`.

### Task 8: The Max's 72 px app icons

**after #5045** · effort **medium** · depends on: the rebase gate.

**Against #5045:** `gen_app_icons.py`. #5045 edits `APPS`, `SIZES`, `INBOX_ONLY` and the docstring right beside
`MAX_SIZES` (`@@ -15`, `@@ -23`). It also edits the `render()` loop (`@@ -104`, `@@ -112`, `@@ -137`) that this task's
lookups feed. Its `INBOX_ONLY` keeps Harness out of the Max's set.

**Files:**
- `devices/harness-pro/firmware/scripts/gen_app_icons.py`:
  - `MAX_SIZES = (104, 44, 72)`;
  - the Max lookups gain `("max_app_icon_72", "icon72")`;
  - the docstring and comment name the 72 px Back.
- `devices/harness-max/firmware/main/app/max_app_icons.{c,h}`: regenerated with `python3 scripts/gen_app_icons.py
  --max`.
- Test: `devices/harness-max/firmware/test/test_max_icons.py`.

**Interfaces:** `const max_app_icon_t *max_app_icon_72(const char *app_id);`: the 72 px icon, NULL for NULL, an
unknown id or an app with no icon.

- [ ] **Step 1: The failing tests.**
  - `test_committed_files_hold_the_72_px_set`: the files hold `"m_orca_72_px[5184]"` and `"max_app_icon_72("`.
  - `test_lookup`: `max_app_icon_72("orca")` has size 72; every absent id gives NULL.
- [ ] **Step 2: Run; it fails.** `python3 test/test_max_icons.py` fails. Commit red.
- [ ] **Step 3: The code.** Edit the script and regenerate.
  - The C file grows by 16 apps x 72 x 72 x 3 B = 248,832 B of flash.
  - `test_committed_files_are_fresh` passes.
- [ ] **Step 4: Run.**
  - `python3 test/test_max_icons.py` and the Max's `run.sh` pass.
  - The Max's `golden.sh --check` matches every screen with `golden.txt` untouched.
  - The Pro's `run.sh` passes: `test_app_icons.py` sees no change to the Pro's set.
- [ ] **Step 5: Commit.** `Max: bake the 72 px app icons (#5048)`.

### Task 9: The Apps page in the feed and the app

**after #5045** · effort **high** · depends on: Tasks 3, 5 and 7.

**Against #5045:** none of its files. It needs `pod_apps.h` (Task 4, after #5045) and the full `mx_sb_36` for its
goldens.

**Files:**
- Modify:
  - `devices/harness-max/firmware/main/app/max_feed.{c,h}`;
  - `devices/harness-max/firmware/main/app/max_app.c`.
- Test:
  - `devices/harness-max/firmware/test/test_max_feed.c`;
  - `devices/harness-max/firmware/test/max_render.c`;
  - `devices/harness-max/firmware/test/golden.sh`;
  - `devices/harness-max/firmware/test/golden.txt`.

**Interfaces:**
- Consumes:
  - `pod_apps_cards` (Task 4);
  - `MAX_SCREEN_APPS`, `app_card`, `app_cards`, `app_shown_card`, `MAX_HIT_APPS` and `MAX_HIT_APP` (Task 3).
- Produces in `max_feed.h`:
  - `max_feed_t.apps_open` (`bool`) and `apps_page` (`int`);
  - `#define MAX_APPS_PAGES_MAX ((POD_APPS_MAX + MAX_APPS_PER_PAGE - 1) / MAX_APPS_PER_PAGE)`, which is 3;
  - `bool max_feed_apps_open(max_feed_t *f);`
    - it opens Apps on page 0 when the glass is OVERVIEW or EMPTY: linked, Talk idle, no card up, no page open;
    - otherwise it returns false and changes nothing.
  - `bool max_feed_apps_turn(max_feed_t *f, int dir);`: +1 is the next page (finger left). It returns false past
    either end.
  - `bool max_feed_apps_pick(max_feed_t *f);`: Apps closes onto the Overview's page 0. It returns false when Apps is
    not open.
  - `int max_feed_apps_pages(const max_feed_t *f);`: `ceil(pod_apps_cards / 6)`, 0 with none.
- Closing Apps:
  - `max_feed_back` closes it, and the Overview's page is unchanged.
  - It also closes on:
    - `max_feed_link(f, false)`;
    - a successful `max_feed_open`;
    - `card_apply` while a card is up and not replying.
- The APPS branch of `max_feed_screen` comes after CARD and before AGENT. It fills:
  - `app_card[]` from `pod_apps_cards` for the clamped `apps_page`;
  - `app_shown_card` from decision 4.

  The toast is kept.

- [ ] **Step 1: The failing tests.**
  - `test_apps_open_and_close`:
    - open from the Overview gives APPS, and Back gives OVERVIEW with `f.page` unchanged;
    - open, a link drop and a relink give OVERVIEW;
    - open, then a row that takes the glass, gives CARD; aside gives OVERVIEW;
    - open, then `max_feed_open("a")`, gives AGENT;
    - `max_feed_apps_open` is false with Talk up, a card up, a page open, or unlinked.
  - `test_apps_cards_order`:
    - the daemon's rows: orca 5/2/1, vscode 2/0/1, harness 2/0/1, cursor 0, codex 3/0/2, with shown orca on the
      machine view;
    - the cards are harness, orca, vscode, codex, and `app_shown_card` is 1;
    - on the window's tab (`machine_view` false), `app_shown_card` is 0, the harness card.
  - `test_apps_pages`:
    - 9 rows give 2 pages:
      - page 0 holds 6 cards;
      - `turn(+1)` gives page 1 with 3 cards;
      - `turn(+1)` is false;
      - `turn(-1)` gives page 0;
      - `turn(-1)` is false.
    - 16 rows of count 1 give 3 pages of 6, 6 and 4.
  - `test_apps_pick`: open, `turn(+1)`, then pick: true, OVERVIEW, `f.page == 0`, and a second pick is false.
  - `test_apps_list_changes_under_the_page` (Review Focus 2):
    - on page 1 of 9 apps, an `apps` frame with 4 rows and shown vscode;
    - page 0, 4 cards, and `app_shown_card` is vscode's.
- [ ] **Step 2: Run; they fail.** The Max's `bash test/run.sh` fails to build on `max_feed_apps_open`. Commit red.
- [ ] **Step 3: The code.**
  - **`max_feed.c`:** as in Interfaces.
  - **`max_app.c`:**
    - `apps_open()`: lock, `max_feed_apps_open`, unlock, notify.
    - `app_pick(id)`, with `id` the hit's:
      1. lock, `max_feed_apps_pick`, unlock;
      2. if it returned false, stop;
      3. notify;
      4. `pro_cable_send_app_pick(id)`, which logs `max: app pick sent` or `max: app pick not sent (link busy)`.
    - `apps_turn(dir)`: logs `max: apps page <p>/<n>`.
    - `tap()` wires `MAX_HIT_APPS` and `MAX_HIT_APP`.
    - `touch_task`: an APPS contact's swipe goes to `apps_turn`.
- [ ] **Step 4: The goldens.** In `max_render.c` (row name and count/waiting/working):
  - **`apps`.** The rows, in the daemon's order:
    - orca `Orca` 5/2/1;
    - vscode `VS Code` 2/0/1;
    - harness `Harness` 2/0/1;
    - terminal `Terminal` 1/0/0;
    - claude `Claude` 1/1/0;
    - cursor `Cursor` 0;
    - codex `Codex` 3/0/2.

    Shown is `orca`. Open Apps from page1's Overview.
  - **`apps-page2`.** Those rows, plus:
    - ghostty `Ghostty` 1/0/0;
    - warp `Warp` 2/0/1;
    - kitty `kitty` 1/0/0.

    Then `max_feed_apps_turn(+1)`, which must hold.
  - **`apps-none`.** `max_feed_apps(&f, NULL, 0, "")`, then open.

  Each fails when the screen is not APPS. Then:
  - `golden.sh`: the list and the header.
  - `--record`: the diff adds the three lines, nothing else.
- [ ] **Step 5: Run.** `bash test/run.sh` passes, and `golden.sh --check` matches every screen: 24, or 25 if Task 10
  came first.
- [ ] **Step 6: Commit.** `Max: open, page and pick on the Apps page (#5048)`.

### Task 10: `tier`: a turn that asked to be told files a bell entry

**after #5045** · effort **high** · depends on: Tasks 2 and 6.

**Against #5045:** none of its files. It needs `pod_model_recap_joined` (Task 6).

**Files:**
- Modify:
  - `devices/harness-max/firmware/main/app/max_feed.{c,h}`;
  - `devices/harness-max/firmware/main/app/max_app.c`: `pro_app_summary` passes `tier`, and its `(void)tier;` line
    goes.
- Test:
  - `devices/harness-max/firmware/test/test_max_feed.c`;
  - `devices/harness-max/firmware/test/max_render.c`: the existing calls pass `POD_TIER_SILENT`;
  - `devices/harness-max/firmware/test/golden.sh`;
  - `devices/harness-max/firmware/test/golden.txt`.

**Interfaces:**
- Produces:

  ```c
  void max_feed_summary(max_feed_t *f, const char *id, const char *text, const char *recap, const char *full,
                        bool restore, pod_tier_t tier, uint32_t now_ms);
  ```

- What it files:
  - Nothing for a restore or `POD_TIER_SILENT`.
  - Otherwise, after the recap is stored:

    ```c
    pod_model_unread_add(m, id, a->name, joined, (int32_t)a->elapsed_s, now_ms)
    ```

    `joined` comes from `pod_model_recap_joined` into `char[POD_UNREAD_TEXT]`.
- After filing, it calls `pod_model_unread_read` at once when a new static `on_glass(const max_feed_t *f, const char
  *id)` holds. That needs all of:
  - `linked`;
  - `page_open`;
  - `page_agent` is `id`;
  - Talk is idle;
  - no card is up unless it is replying.

  It is the same rule by which `max_feed_screen` derives AGENT. A page under a card or Talk reads its entry later,
  when Task 2's screen rule sees the page again.
- It never touches the toast or the chime.

- [ ] **Step 1: The failing tests.**
  - `test_summary_tier_silent`: nothing is filed, and `waiting` stays 0.
  - `test_summary_tier_list`:
    - the entry's text equals `pod_model_recap_joined(agent("a"))`;
    - `elapsed_s == agent("a")->elapsed_s`;
    - `screen().toast == NULL`, and `waiting == 1`.
  - `test_summary_tier_alert_is_quiet`: an entry is filed; `s_feed.toast[0] == 0`; `!s_feed.chimed`; the screen is
    still OVERVIEW.
  - `test_summary_restore_files_nothing`: `restore` with `POD_TIER_ALERT` files nothing.
  - `test_summary_on_glass_reads_at_once`: page "a" open, then `POD_TIER_ALERT` for "a": no entry right after the
    call.
  - `test_bell_after_tier`: `POD_TIER_LIST` for "a", then the bell: page "a", and the entry is read.
  - `test_summary` passes `POD_TIER_SILENT`.
- [ ] **Step 2: Run; they fail.** `bash test/run.sh` fails to build: too many arguments to `max_feed_summary`. Commit
  red.
- [ ] **Step 3: The code.** Change `max_feed.c` and `max_app.c`.
- [ ] **Step 4: The golden.**
  - `max_render.c`: `overview-bell-done` is page1's scene with flaky-e2e's summary filed `POD_TIER_LIST`; the bell
    reads `1`.
  - `golden.sh`: the list and the header.
  - `--record`: the diff adds that one line, nothing else.
- [ ] **Step 5: Run.** `bash test/run.sh` passes, and `golden.sh --check` matches every screen: 22, or 25 if Task 9
  came first.
- [ ] **Step 6: Commit.** `Max: summary.tier files a bell entry, never a toast or a chime (#5048)`.

### Task 11: The 72 px Back on every agent page

**after #5045** · effort **high** · depends on: Tasks 7 and 8.

**Against #5045:** none of its files. It needs `mx_bd_30` and `max_app_icon_72`, both after #5045.

**Files:**
- Modify: `devices/harness-max/firmware/main/app/max_view.c`:
  - `BACK_ICON` becomes 44, with `BACK_ICON_SIZE 72`;
  - a static `back_icon(s, app_id)`:
    - `""` gives `harness_tile(s, 44, 268, 72, &mx_bd_30)`;
    - otherwise the `max_app_icon_72` image;
    - with no icon, nothing.
- Test:
  - `devices/harness-max/firmware/test/test_max_view.c`;
  - `devices/harness-max/firmware/test/golden.txt`.

- [ ] **Step 1: The failing tests.**
  - `test_back_icon_72`:
    - `app_id "orca"`: a 72x72 image run at (44,268);
    - `""`: the tile, a 72 px rect at (44,268) with radius 17, the inner rect at (46,270) 68 px with radius 15, and a
      `mx_bd_30` "H" in LAVENDER centred in it;
    - `"nope"`: no image at (44,268);
    - the Back hit stays (0,0,160,480).
  - The asserts in `test_page_working`, `test_page_done` and `test_page_needs` that the 104 px icon is at (28,268)
    move to 72 px at (44,268).
- [ ] **Step 2: Run; they fail.** `bash test/run.sh` stops at `test_back_icon_72`. Commit red.
- [ ] **Step 3: The code.** `agent_page` calls `back_icon`. The Overview's 104 px column is unchanged.
- [ ] **Step 4: The goldens.**
  - `--record`: the diff changes exactly `page-working`, `page-done`, `page-needs`, `recap` and `recap-scrolled`,
    whichever of Tasks 9 and 10 are in.
  - `--check` matches every screen.
- [ ] **Step 5: Commit.** `Max: the 72 px Back on the agent page (v5) (#5048)`.

### Task 12: README

**after #5045** · effort **medium** · depends on: Tasks 9, 10 and 11. Docs only: one commit, no red test.

**Files:** `devices/harness-max/firmware/README.md`.

- [ ] **Step 1: The edit.**
  - **An M4 paragraph after M3's:**
    - the app column opens Apps: Harness first, then the daemon's order, an app with no agents left out, pages of 6;
    - a card brings its app forward and shows the Overview;
    - the Done page's chip and 72 px Back, and its recap scrolling with a vertical drag;
    - a turn that asked to be told counts on the bell, with no toast or chime;
    - a bell tap on it opens the page.
  - **M3's "leaves out" line:** drop "Apps and the recap card's own frame (M4)".
  - **Layout:**
    - `max_feed.c` names Apps and the bell's done entries;
    - the icons line names 104, 44 and 72 px;
    - the Pro's files compiled where they are add `pod_apps.c`.
  - **Host tests:** `golden: 25 screens match`, with the six new names.
  - **Log lines:** the three new `max:` lines.
  - **A `## Bench M4` section, "Not run yet", which the PM runs with Diego:**
    - Build: size and % of `ota_0`.
    - Apps:
      - Harness first;
      - a pick logs `max: app pick sent`, and the app comes forward on the Mac;
      - the Overview shows its agents;
      - with more than 6 apps, a swipe turns the page;
      - Back.
    - Recap: `Done · now`, then `Done · 1m ago`; the 72 px Back; a long recap scrolls; a tap still talks.
    - Tier: a turn that asked to be told adds 1 to the bell, with no toast and no chime; a bell tap opens its page,
      and the count drops.
- [ ] **Step 2: Commit.** `Max: README for M4 (#5048)`.

## Verification

**Host gates.** These run on the final head, and the gate above runs them after the rebase onto #5045.
- From `devices/harness-max/firmware`:
  - `bash test/run.sh`: the `checks passed` lines and the Python `OK`s.
  - `bash test/golden.sh --check`: `golden: 25 screens match`.
- From `devices/harness-pro/firmware`:
  - `bash test/run.sh`, and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/run.sh`;
  - `python3 test/test_tree_isolation.py`;
  - `bash test/golden.sh --check`, and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`.

  Every screen must match, with `golden.txt` and `golden-liberation.txt` untouched.
- From `scripts/tests`:
  - `CROSS_READ_SCAN_REQUIRED=1 python3 -m unittest -v
    test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`;
  - `python3 -m unittest test_ci_plan`.
- `git diff --stat <base>...HEAD -- cli` is empty.
- `git diff --stat <base>...HEAD -- devices/harness-pro` names only:
  - `pod_apps.{c,h}`, `pod_view.{c,h}`, `pod_model.{c,h}`;
  - `app/pod_glue.c`, `main/CMakeLists.txt`;
  - `test/run.sh`, `test/test_pod_apps.c`, `test/test_pod_model.c`;
  - `scripts/gen_fonts.py`, `scripts/gen_app_icons.py`.

**PR CI.** `scripts/ci-plan.py` selects these for this branch's paths (checked with `select()` on `max_feed.c`,
`pod_view.c`, `pod_model.c`, `pod_glue.c`, `gen_fonts.py` and `ci-plan.py`):
- `firmware-checks`;
- `pro-firmware-build`, which prints the Pro image size: it must be at most +1 KB over main's, since the moved code
  is the same and `pod_apps_cards` is unused on the Pro;
- `pro-golden`;
- `max-host-checks`;
- `max-firmware-build`: the Max image builds and fits `ota_0` (0x7E0000). Expect about +360 KB: 248,832 B of icons and
  about 110 KB for the full `mx_sb_36` (question 4);
- `max-golden`;
- `cli-typecheck` and `cli-tests`: the Pro sim reads the Pro firmware folder;
- `cross-read-scan`.

The one required check is `ci/required`.

**The PM's build and the board.**
- Builds and flashes: none by the builder or any subagent.
- The PM builds the Max image (`idf.py -B build -DPROJECT_VER=0.0.99-dev build` in `devices/harness-max/firmware`)
  and records its size in the PR.
- The PM flashes Diego's Max only with Diego's go.
- **The board check needs Diego himself.** He runs README's Bench M4 with the PM, against a dev daemon with test
  agents (never his daily daemon): Apps and a pick, the recap's chip, Back and scroll, and the bell with a done
  entry.

**End-to-end:** none. No end-to-end suite drives the Max, and the cable and daemon are unchanged.

**What PR CI does not run:** none. The branch touches no CLI coverage-gate area, no Desktop, extension, Harness
Device, browser or OS workflow.

**Local gates:** `python3 scripts/local-checks.py --list <every path in the file map> scripts/ci-plan.py
docs/plans/2026-12-10-max-apps-recap-design.md docs/plans/2026-12-10-max-apps-recap-plan.md` prints `{}`: there are
none (run on 2026-12-10).

## Questions answered (the leader, 2026-12-10)

The leader accepted all five defaults (https://github.com/autonomous-ai/openharness/issues/5048). The tasks above
already follow them:
1. **The asking page's Back** is 72 px on every agent page, `page-needs` included.
2. **The bell's count** is the waiting rows, plus the entries of listed agents that hold no row and do not need you. A
   tap opens rows first, then the newest entry.
3. **The scroll** is on Done only. Failed and Resting keep four rows and the ellipsis.
4. **The Max image's growth** of about +360 KB is accepted, so app names use the full `mx_sb_36`.
5. **The Shown chip** follows the Overview: the harness card while the Overview shows the window's tab.
