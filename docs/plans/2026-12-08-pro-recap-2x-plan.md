# Pro recap: twice the text, scrolling inside the same bubble Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: hn-crew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The Harness Pro Recap bubble keeps its size and place but holds up to 16 wrapped rows; a vertical drag inside it
scrolls the text pixel by pixel, with fades at the edges that have more text, and never reaches the host's terminal.

**Architecture:** `ph_recap.c` wraps 17 rows, draws a window of 8 at the Recap frame's `scroll` (now px), covers the
overflow and fades the edges as `ph_need_letter` does, and publishes one drag-only hit (`POD_A_RECAP_TEXT`, arg = the
scroll end in px) only when the text has more than 8 rows. `pod_glue.c` turns a vertical drag that began on that hit into
frame scroll (through `POD_A_SCROLL`), with no host scroll event. `pod_nav` ignores the new action and starts a Recap at
row 1 when the Agent screen flips back to it. Golden baselines are regenerated once, on macOS arm64, at the end.

**Tech Stack:** C11 host tests (`cc`, UBSan), Python 3 font generator, `test/golden.sh` (sha256 of PPM renders).

**Spec:** `docs/plans/2026-12-08-pro-recap-2x-design.md` (read it whole: behaviour, design, the PM's decisions A1-A3).

## Global Constraints

- All paths below are under `devices/harness-pro/firmware/` (written `FW/`) unless they start with `devices/harness-max/`,
  `cli/` or `docs/`. Nothing outside `FW/` changes except this plan and the spec. No CLI or daemon change (A1).
- Never touch #4781's files: `audio_capture.c`, `axp2101.c`, `power_pro.c`, `beep_tone.*`.
- Rows: at most 16 shown (`ROWS_KEEP` 16), 17 wrapped (`ROWS_MAX` 17), 8 visible (`ROWS_VIS` 8), pitch 46 px. Bubble
  x 60, y 78 when full, 600 x 424, r 34; text x 94, width 532. Fades: `pod_fade`, 28 px, the bubble's own fill.
- A recap of 8 rows or fewer draws exactly as today (same runs, same order, same golden hashes) and adds no hit; a drag
  inside its bubble goes to the host's terminal as today (A3).
- No scrollbar, no new visible copy. The Recap frame's `scroll` is px.
- `POD_A_RECAP_TEXT` is appended after `POD_A_NEED_OPEN` (every existing action keeps its number).
- Nobody on this branch builds with ESP-IDF, flashes, opens a serial port or runs any `harness` command. Host tests only.
- One simple command per Bash call (no `&&`, `;`, pipes or process substitution). File edits with the editor tools only.
- No `ps`, `pgrep`, `lsof` or any other process listing. Clean up only the pids and paths you created.
- Each task builds into one scratch directory it creates and writes down (`<scratch>`), and removes only that directory
  at its end.
- The full `FW/test/run.sh`, `golden.sh` and `devices/harness-max/firmware/test/run.sh` are big suites: run them only
  when the PM says the Mac is free. A single test (below) needs no slot.
- Single test (written `TEST <name>`), as `run.sh` builds it, three commands:
  1. `python3 FW/scripts/gen_fonts.py --out <scratch>/pro_fonts.c` (add `--font FW/fonts/LiberationSans-Regular.ttf`
     for the CI font)
  2. `cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds -fno-sanitize-recover=all
     -IFW/main/display -IFW/main -o <scratch>/<name> FW/test/<name>.c FW/main/pod/*.c FW/main/pod/home/*.c
     FW/main/app/pod_glue.c FW/main/display/scroll.c FW/main/display/pro_canvas.c FW/main/display/terminal.c
     <scratch>/pro_fonts.c`
  3. `<scratch>/<name>`
  `run.sh` also caps stack frames (1 KB for `pod_nav.c` and `pod_glue.c`, 4 KB for `ph_recap.c`): no large locals.
- Commits: the red test first (`Pro: ... (red)`), then the change that turns it green. Never push.
- #4813 (Builder 4) touches `pod_nav.c/h`, `pod_view.c/h`, `ph_overview.c`, `ph.h`, `pod_render.c` and the golden
  baselines. This plan's edits to those files, and nothing more: Task 1 `pod_nav.h` (one enum line, two comments) and
  `pod_nav.c` (one case label, one line in `pod_nav_flip_recaps`); Task 2 `ph.h` (the `ph_view_recap` comment only);
  Task 4 `pod_render.c` (suffix parsing, three fixture lines, the header comment) and both golden baselines. No task
  touches `pod_view.c/h` or `ph_overview.c`. Before phase 3 the builder fetches main; if #4813 has not merged, it tells
  the PM. Task 4 runs on the final main (after any #4813 merge), so the baselines are regenerated once.

## Review Focus

1. **A sideways swipe that starts inside a long bubble** still steps panes (NEXT/PREV) and leaves the recap offset as it
   was; it is never a recap drag. Test in Task 3.
2. **The nav moves under a recap drag** (the agent pops, Home comes up): later MOVEs of that contact change nothing,
   above all not Home's page (`POD_A_SCROLL` on TABS pages Home). Test in Task 3.
3. **A failed (pink) long recap:** the padding covers and both fades use the pink fill `0xF3D9DA`, never the blue
   letter colour. Test in Task 2.
4. **Malformed text over 16 rows** (stray continuation bytes, words wider than a row): every drawn row is non-empty,
   the hit's end is `(16 - 8) * 46`, and the scene stays within `HT_RUNS` at every offset. Test in Task 2.
5. **The A2 reset fires only for the same agent's text changing:** never on the first render (a golden fixture's preset
   offset survives), never when another agent's recap is drawn. Test in Task 2.

Read by the reviewer, not host-tested: the notice toast's `POD_A_BANNER` hit is added after the view's hits, so a contact
on the toast over the bubble stays the toast's (the last hit added wins in `pod_ui_touch`'s DOWN).

---

### Task 1: The action, the nav ignoring it, and a flipped-back Recap at row 1

**Depends on:** none. **Effort:** high.

**Files:**
- Modify: `FW/main/pod/pod_nav.h` (enum; the `pod_frame_t.scroll` comment), `FW/main/pod/pod_nav.c` (`nav_act`'s
  ignored-actions cases; `pod_nav_flip_recaps`), `FW/test/pro_sim.c` (the `ACTION` name table)
- Test: `FW/test/test_pod_nav.c`

**Interfaces:**
- Produces: `POD_A_RECAP_TEXT` in `pod_action_t`, after `POD_A_NEED_OPEN`, comment: hit only, the Recap bubble when its
  text has more than 8 rows; arg = the scroll end in px; the glue scrolls the frame with it, `pod_nav_act` ignores it.
- `pod_frame_t.scroll` comment: "... a tab's agents, a recap's px".
- `pro_sim.c`: `[POD_A_RECAP_TEXT] = "recap_text"`.

- [ ] **Step 1: Write the failing tests** in `FW/test/test_pod_nav.c`, called from `main`:
  - `nav_test_recap_text_is_a_hit`: `fresh(); to_agent(0, 2);` (a3, RECAP), `N.stack[2].scroll = 120`, byte copies of
    `N` and `M`; `act(POD_A_RECAP_TEXT, 368, 100).fx == POD_FX_NONE` and both `memcmp` equal.
  - `nav_test_recap_flip_back_starts_at_row_1`: a3 on RECAP, `top()->scroll = 200`; `a3` `started` + `pod_nav_sync`
    → AGENT; `a3` `done` + `pod_nav_sync` → RECAP and `top()->scroll == 0`.
  - Same test, the returns that keep the place (open question 1, recommended answer): a3 RECAP at 200; `act(POD_A_TALK)`
    then `pod_nav_talk_over(&N)` → RECAP, scroll 200; `act(POD_A_INBOX)` then `act(POD_A_BACK, 1)` → RECAP, scroll 200;
    `act(POD_A_SCROLL, 46)` from 0 → 46 (px added as given).
- [ ] **Step 2: Run** `TEST test_pod_nav`. Expected: compile error, `POD_A_RECAP_TEXT` undeclared.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Implement.** Add the enum value and comments; add `case POD_A_RECAP_TEXT:` to `nav_act`'s ignored list
  (beside `POD_A_NEED_OPEN`); in `pod_nav_flip_recaps`, the Agent→Recap branch sets `f->scroll = 0` with the view. Add
  the `pro_sim.c` name.
- [ ] **Step 5: Run** `TEST test_pod_nav`. Expected: its ok line, no sanitizer report.
- [ ] **Step 6: Commit:** `Pro: a recap-text hit for the nav to ignore; a Recap flipped back opens at row 1`.

### Task 2: The Recap view: 16 rows, a scrolled window, fades, the hit, the A2 reset

**Depends on:** Task 1 (`POD_A_RECAP_TEXT`). **Effort:** high.

**Files:**
- Modify: `FW/main/pod/home/ph_recap.c` (and its header comment), `FW/main/pod/home/ph.h` (the `ph_view_recap`
  comment only: up to 16 rows, the window, the fades, the hit)
- Test: `FW/test/test_ph_views.c`

**Interfaces:**
- Consumes: `POD_A_RECAP_TEXT` (Task 1).
- Produces: on a frame whose recap wraps to more than 8 rows, exactly one hit
  `pod_hit_add_id(f, 60, by, 600, bh, POD_A_RECAP_TEXT, end, wrap)` with `end = (min(rows, 16) - 8) * 46` and `wrap` the
  number of the view's wrap the text came from (final review: the glue tells a new text by it); none for 8 rows or
  fewer. The view reads `nav->stack[nav->depth - 1].scroll` as px and clamps it to `0 .. end` for drawing.
- A2: the wrap cache key becomes the agent id plus the story text (new `static char s_agent[ID_MAX]`). When the text
  drawn in the top frame changes, the view sets that frame's `scroll` to 0 (a cast of `nav`; one comment says why: the
  nav is the glue's, drawn under the same lock as `pod_nav_flip_recaps` in `pod_ui_render`).
- PM 2026-12-08: the A2 reset is per frame, not per wrap cache (this replaced a reset only when the cache's agent was the same): `pod_frame_t.recap_key` holds a hash of the text the view last drew in that frame (0: not drawn yet, no reset), so a frame under Notices and another agent's Recap still starts at row 1 on Back after its agent's new text (`test_ph_glue` `recap_hidden_new_text`).

Drawing, rows > 8 (constants as `ph_need_text.c`: `FADE` 28, `SHOW` 4, `BEYOND = PITCH - PAD_Y`): bubble at `by`
computed as today with 8 rows (`by` 78, `bh` 424); window `wtop = by + PAD_Y`, `wbot = wtop + 8 * PITCH`; for each kept
row draw it when at least `SHOW` px of its band are in the window; row 16 lighter and ellipsised when rows > 16 (rule:
`i == ROWS_KEEP - 1 && rows > ROWS_KEEP`, which also makes rows ≤ 16 never cut); then over x 94..626: ground
`by - BEYOND .. by`, fill `by .. wtop`, fill `wbot .. wbot + PAD_Y`, ground `bb .. bb + BEYOND`; top fade at `wtop` when
offset > 1, bottom fade at `wbot - FADE` when `end - offset > 1`; then the tail, then the who row. Rows ≤ 8: today's code
path and order unchanged (tail, bubble, rows, who row).

- [ ] **Step 1: Write the failing tests** in the Room block of `FW/test/test_ph_views.c` (agent `b`, `R`/`RN`):
  - Helper `static void recap_rows(char *out, size_t cap, int n)`: `n` words `Row%02d-of-the-long-recap` joined by
    spaces; it `CHECK`s every word's `ht_pro_width(&ph_rg_36, w)` is `> 266 && <= 532`, so each word is one row under
    either font.
  - The wrap cache is static across the whole binary: a case that presets an offset renders its text once at 0 first,
    then sets `RN.stack[2].scroll` (a changed text of the same agent resets it, A2).
  - 8 rows: bubble rect `60, by, 600, 424`, 8 text rows, `count_kind(POD_FADE) == 0`, no `POD_A_RECAP_TEXT` hit, the
    last row in `PH_LETTER_INK` with no "…".
  - 12 rows, offset 0: bubble `60, 78, 600, 424`; text rows `Row01`..`Row08`, `Row08` in `PH_LETTER_INK` with no "…";
    one fade, `solid_top == false`, at `94, 446, 532, 28`; the hit at `60, 78, 600, 424`, arg 184; `ph_runs <= HT_RUNS`.
  - 12 rows, offset 69: text rows `Row02`..`Row10` (9), two fades (`solid_top` at y 106, the other at y 446); the four
    cover rects at `94,60,532,18` (ground), `94,78,532,28` (fill), `94,474,532,28` (fill), `94,502,532,18` (ground);
    `printf("runs recap-scroll %d\n", ...)` and `<= HT_RUNS`.
  - 12 rows, offset 184, 9999 and -40: 184 and 9999 draw `Row05`..`Row12` with the top fade only; -40 draws as 0.
  - 20 rows: hit arg 368; at offset 368 the last text run starts `Row16`, ends "…", fg `PH_LETTER_MORE`; no run starts
    `Row17`; top fade only. At offset 0 `Row08` is ink, uncut.
  - Review Focus 3: agent `f` (failed) with 12 rows at offset 69: both fades and the two fill covers have
    `fg == ht_rgb(0xF3D9DA)`.
  - Review Focus 4: a 2000-byte malformed text (the existing `bad` pattern repeated): every text run non-empty, hit arg
    368, `<= HT_RUNS` at offsets 0, 100 and 368.
  - Review Focus 5 / A2: 12 rows rendered at 0; `RN.stack[2].scroll = 100` and render again → still 100, first row
    `Row03`; `pod_model_recap(&R, "b", <14 rows>)` and render → `RN.stack[2].scroll == 0`, first row `Row01`. Then agent
    `d` with a long recap, its frame preset to 100, first render of `d` → still 100.
  - The Agent frame of idle `b` (a render before the nav's flip) with 12 rows: the same hit and rows.
  - Update the existing long-recap checks (the `big` block near "a long recap is fitted into the bubble" and `c == 2` of
    the group test): row 8 now ink and uncut, a bottom fade, one `POD_A_RECAP_TEXT` hit; `hit_count == 0` stays for the
    short texts; `pod_scroll_max/pitch == 0` stays.
- [ ] **Step 2: Run** `TEST test_ph_views`. Expected: compile passes, a `FAIL line N` on the 12-row checks.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Implement** in `ph_recap.c` as described above; update its header comment and the `ph.h` comment.
- [ ] **Step 5: Run** `TEST test_ph_views` with the default font and again with the Liberation font; then
  `TEST test_ph_glue` (a long recap now has a hit; the glue still ignores it, so it must stay green). Expected: ok lines.
- [ ] **Step 6: Commit:** `Pro: the Recap bubble holds 16 rows and scrolls inside its window`.

### Task 3: The glue: a drag on the bubble scrolls the recap, never the host

**Depends on:** Task 2 (the hit, drawn by `pod_ui_render`). **Effort:** high.

**Files:**
- Modify: `FW/main/app/pod_glue.c`, `FW/main/app/pod_glue.h` (two fields beside `card_from`)
- Test: `FW/test/test_ph_glue.c`

**Interfaces:**
- Consumes: the `POD_A_RECAP_TEXT` hit (Task 2), `POD_A_SCROLL` (adds the delta to the top frame's scroll).
- Produces: `int recap_from, recap_at;` in `pod_ui_t` (the Recap frame's scroll where the drag began / the value the glue
  last set), and in `pod_glue.c`
  `static bool recap_drag(pod_ui_t *u, int y, bool *changed)`, called in `pod_ui_touch`'s MOVE path right after the
  card block: `if (recap_drag(u, y, changed)) return none;`. Rules, in order:
  - false when `u->hit.action != POD_A_RECAP_TEXT`, `u->sw_on`, `u->bar`, `u->edge` or `u->hands_free`;
  - true, nothing done, when the top frame is no longer `POD_V_RECAP` or `POD_V_AGENT` (Review Focus 2);
  - true, nothing done, while `!u->dragging` and `|y - start_y| <= POD_TAP_SLOP`;
  - on the first move past the slop: `dragging = true`, `recap_at = top()->scroll`, `recap_from` = that clamped to
    `0 .. u->hit.arg` (the place drawn); the contact is a drag from here on, so it never ends as a swipe;
  - true, nothing done, when the last frame drawn holds no `POD_A_RECAP_TEXT` hit with the contact's hit id (a new text,
    A2, or another agent's: decision 2, also one that came before the slop; added in the final review, since a reset at
    row 1 leaves the offset as it was);
  - when `top()->scroll != recap_at` (something else moved it, the nav's flip): true, nothing done;
  - else `want = clamp(recap_from + (start_y - y), 0, u->hit.arg)`; if it differs from the frame's scroll,
    `pod_nav_act(POD_A_SCROLL, want - scroll)`, `recap_at = want`, `*changed = true`; true.
  No `ht_scroll_*`, no `scroll_emit`, no `scroll_rows` for such a contact. The UP path is unchanged: a lift within the
  slop talks (the hit has no tap effect; `pod_nav_act` ignores it when talk is not armed).

- [ ] **Step 1: Write the failing tests** in `FW/test/test_ph_glue.c`, called from `main` after
  `recap_has_no_tap_and_reads`. Long text: the existing `big` pattern (40 sentences), so arg 368. Offsets are reached by
  a drag, or set on `U.nav.stack[2].scroll` only after a `render` of that text (the view's static cache resets a changed
  text of the same agent to 0, A2).
  - `recap_drag_scrolls_the_bubble`: a3 long, `to_agent(0, 2)`, `render(1000)`; the hit is `60, 78, 600, 424`, arg 368.
    `t_(true, 360, 400)`, move to y 380 → scroll 0, `sc_events == 0`; move to 300 → 100; move to 350 → 50; lift →
    50, `sc_events == 0`, depth 3, RECAP.
  - Same test, the ends: from 50 a drag 500 → 80 ends at 368; a second drag 500 → 100 stays 368; a drag down from 0
    stays 0; `sc_events == 0` throughout.
  - Outside the bubble: a drag 600 → 540 sends `sc_down >= 1 && sc_up == 1` and leaves the recap offset as it was.
  - A tap at `360, 300` on the long recap → `VOICE_BEGIN` for a3, TALK.
  - Reopening: offset 200, `pod_nav_act(POD_A_PANES)`, open a3 again → 0; a sideways swipe to the next agent and back →
    0.
  - A2: offset 200, `pod_ui_recap(&U, "a3", <another long text>, false)`, `render` → 0.
  - A2 under the finger (open question 2): mid-drag at 100, `pod_ui_recap` with a new text, `render`, then two more MOVEs
    → still 0, `sc_events == 0`.
  - A3: a3's short recap (no hit): a drag 300 → 200 inside its bubble sends host events, offset 0.
  - Review Focus 1: long recap, `swipe(500, 300, 140, 300, 1200)` → NEXT (a different agent), and back with PREV → a3
    at 0; no recap scroll during the swipe.
  - Review Focus 2: mid-drag `pod_nav_act(&U.nav, &U.model, POD_A_TABS, 0, t)`; two more MOVEs → `N.depth == 1` and
    Home's `stack[0].scroll` unchanged.
  - Update `recap_and_agent_host_scroll`'s comment and its "no row scroll of its own" part: the long recap's drag from
    y 600 (outside the bubble) still reaches the host and leaves `top()->scroll == 0`.
- [ ] **Step 2: Run** `TEST test_ph_glue`. Expected: `FAIL line N` at the first inside-bubble drag (host events sent,
  offset 0).
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Implement `recap_drag`** and the two fields; update the comments of `scrolls`/`host_scrolls` (a long
  recap's bubble is the device's own scroll).
- [ ] **Step 5: Run** `TEST test_ph_glue`, then `TEST test_pod_nav`. Expected: ok lines.
- [ ] **Step 6: Commit:** `Pro: a drag on a long recap scrolls the bubble, not the terminal`.

### Task 4: Golden fixtures and baselines

**Depends on:** Task 2 (the view draws the new screens). **Effort:** high.

**Files:**
- Modify: `FW/test/pod_render.c` (header comment; suffix parsing), `FW/test/golden.sh` (screen list),
  `FW/test/golden.txt`, `FW/test/golden-liberation.txt`

**Interfaces:**
- `recap:<id>:long:mid` and `recap:<id>:long:end`: the `long` text, offset 115 px / 32767 (the view clamps). The `long`
  suffix test becomes "`long`, or `long:` followed by `mid`/`end`".
- `recap:<id>:scroll` (the 1900-byte desk text, more than 16 rows): offset 32767, the end (it was 3 rows).
- `golden.sh` screens gain `recap:desk:long:mid recap:desk:long:end recap:desk:scroll` after `recap:desk:long`.

- [ ] **Step 1: Check the change set before regenerating** (Mac slot from the PM; from `FW/`):
  `PRO_FONT=fonts/LiberationSans-Regular.ttf arch -arm64 bash test/golden.sh --check`. Expected: exit 1, and the only
  differing screens are recaps longer than 8 rows (`recap:desk:long@*`, `recap:docs:long@*`, possibly
  `recap:desk:viet@*`). Any other screen in the list: stop and report it to the PM; never regenerate over it.
- [ ] **Step 2: Add the fixtures** in `pod_render.c` and the screens in `golden.sh`.
- [ ] **Step 3: Check the new screens under both fonts:** `python3 test/pod_render.py recap:desk:long:mid
  recap:desk:long:end recap:desk:scroll` (and again with `PRO_FONT=fonts/LiberationSans-Regular.ttf`), then look at the
  PNGs in `test/out/pod/`: mid has both fades, end and scroll the top fade only, scroll's last row lighter with "…". If
  mid shows one fade under either font, report it (the `long` text wraps to fewer than 12 rows).
- [ ] **Step 4: Regenerate once, on arm64:** `arch -arm64 bash test/golden.sh` and
  `PRO_FONT=fonts/LiberationSans-Regular.ttf arch -arm64 bash test/golden.sh`; then both with `--check`. Expected:
  `golden: N screens match` twice.
- [ ] **Step 5: Commit** (`pod_render.c`, `golden.sh`, both baselines; no red commit: test tooling and baselines):
  `Pro: golden screens for a scrolled long recap`.

---

## Verification

**Local, at the final commit (no device, the PM's Mac slot):**
- `bash FW/test/run.sh` passes (it builds every pod test, the pro sim test and the pets pixel check).
- From `FW/`: `arch -arm64 bash test/golden.sh --check` and
  `PRO_FONT=fonts/LiberationSans-Regular.ttf arch -arm64 bash test/golden.sh --check` both print `screens match`.
- `bash devices/harness-max/firmware/test/run.sh` passes once (Max compiles `pod_nav.h` through `pod_view.h`, not the
  changed `.c` files).
- `python3 FW/test/test_tree_isolation.py` → `PASS`.
- `python3 scripts/local-checks.py --run` from a clean tree: these paths select no local check (`--list` returns `{}`);
  record the line it prints in the PR body.
- Full tier A eval once on the final head, on the PM's Mac turn: `cd cli`, `npm ci`, then
  `npm run eval:dial-apps -- --tier a` with `/opt/homebrew/opt/node/bin` first on `PATH` (Node ≥ 22.15; the default
  `/usr/local/bin/node` is v20). Tier A drives the Pro sim (`FW/test/pro_sim.c`) and a loopback world: no account, no
  device, no production service. Expected: no new failure against the recorded baseline.

**PR CI (automatic, no manual run):** `firmware-checks` (`run.sh`, `test_tree_isolation.py`, `test_fonts.py`),
`pro-golden` (macOS 15 arm64, Liberation), `max-host-checks`/`max-golden` when the planner selects Max, `ci/required`.
No workflow is added or proposed: these jobs already run on every Pro change.

**IDF builds (the PM):** Pro and Max from the final SHA; the PM puts the app sizes in the PR.

**On a device:** none by the builder (no flash, no serial). After the PM's dev flash, the feel of the drag and the fades
against the approved mockup is **Diego's own eye**, on his Pro with his own daemon.

## Decisions (PM, 2026-12-08)

1. **Coming back to the same Recap frame** without opening it again (Talk ends without a send: `talk_over`, `unsend`;
   Back from Notices opened over it; a Needs you card closed over it; a host focus echo of the open agent) keeps the place
   the person left. Only a new frame (open, swipe, follow, Home and back) and the Agent→Recap flip after the agent worked
   start at row 1.
2. **A new recap text arriving while the finger is dragging the bubble** resets to row 1 (A2), and the rest of that
   contact moves nothing.
