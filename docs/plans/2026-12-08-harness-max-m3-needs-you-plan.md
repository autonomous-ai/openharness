# Harness Max M3 (b): Needs you on the Max Implementation Plan

> **For agentic workers:** execute with docs/joining.md phase 3, task by task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** The Max shows the Needs you card, its toast, the bell with its count and the chime on its v5 screens at
1920 x 480, running the Pro's card state machine (`pod_card.c`) and its model, with the Pro's behaviour unchanged.

**Architecture:** `max_feed.c` holds a `pod_card_t` next to its `pod_model_t`. It calls `pod_card_*` for the take,
open, close, Reply and Clarify, applies each `pod_card_res_t` (face: `max_feed_open`; drop: the contact under way does
nothing; redraw: the model's revision), and adds the Max's own decisions: the toast, the bell and the chime. Reply runs
through Talk (`max_talk`) with a reply row, and the feed keeps the card and Talk in step. `max_view.c` draws a new
`MAX_SCREEN_CARD`, the toast, the bell column and Reply's quoted line, and publishes new hits; an Overview cell that
needs you publishes its card's row instead of its agent (decision 11). `max_gesture` gains a
drag. The audio gains the ES8311's DAC half for the Pro's `beep_tone.c`, through a pure play loop. `max_app.c` only
wires these together: it has no host harness, so every decision it applies is a tested pure function.

**Tech Stack:** C11 (host clang or gcc; ESP-IDF 5.5.4 by the PM only), the bash test runners, Python 3 (`gen_fonts.py`,
`gen_app_icons.py`, `scripts/ci-plan.py` and their unittests).

**Spec:** `docs/plans/2026-12-08-harness-max-m3-design.md`, Part (b), with its Decisions 1-14. Read it with this plan.
UI: `devices/harness-max/mockup/max-ui-v5.html` in the main clone (gitignored, read-only), frames `needs`, `choices`,
`permission`, `talking`, `toast`, `overview` and `empty-agents`. Issue #4914, parent #4887. Branch
`feat/4887-max-needs-you`, based on `chore/4887-pro-card-seam` (draft PR #4898, not merged). The branch is rebased
onto `main` once #4898 merges.

## Global Constraints

- "One cable and one Needs model: the Max compiles the Pro's code for all of this, through small seams in the Pro
  tree, never copies. Only the Max's views, its touch mapping and its audio output are its own."
- "the Pro's goldens, host tests and image size are unchanged, and the Max's existing goldens change only where the
  plan says". This plan changes **none** of the 9 existing Max goldens. Nothing draws while nothing waits.
- Pro files this plan touches: `scripts/gen_fonts.py` (only `MAX_FACES`) and `scripts/gen_app_icons.py` (only the
  `--max` path). The Pro's generated fonts and icons stay byte-identical. The Pro's `run.sh`, `golden.sh` (both fonts)
  and `test_tree_isolation.py` pass. No Pro source file changes (decision 8: the card has no age).
- "Copy: only text already shipped on the dial and the Pro (Needs you, Reply, Clarify, Again, Sending, Answer in
  <app>, Tap to open, Not sent. Try again.). No new copy." These strings are also in use: the Pro's `needs.c` line
  "No answer. Check your computer.", the Max's own "Can't talk right now" and "Still sending the last message", the
  "k/N" digits, and the spec's quoted line "↳ <question>".
- Decisions: choices are out (3); the toast is as v5 (4); there is no band (5); the bell opens the newest waiting card,
  and k/N pages to the others (6); the chime goes through the ES8311's DAC half, with host PCM tests only (6);
  "Answer in <app>" only, and the bell column stays (7); the card's app line has no age (8); at most 4 page dots around
  the current page by the bell (9); a Reply's failures on the card's line (10); an Overview cell that needs you opens
  its card, any other cell its agent's page (11); the Pro's 959 B and 48 lines, not v5's 480 letters (12); a finished
  turn gets no chime and no toast (13); the toast only for a ring that may take the screen and is held back (14).
- Letter geometry on the Max: `HT_NEEDS_PITCH=48`, `HT_NEEDS_WINDOW=240` (5 lines, v5 `height:240`),
  `HT_NEEDS_WINDOW_LINE=192`. Every Max build that compiles `needs.c` sets them: `test/run.sh`, `test/golden.sh` and
  `main/CMakeLists.txt`.
- Frame caps: `max_feed.c`, `max_view.c`, `max_gesture.c` and `max_talk.c` stay at 4096 B; `pod_card.c` at 1024 B; the
  new `max_beep.c` at 1024 B. Keep `pod_card_res_t` and `pod_out_t` as locals, filled in place. Never return them
  by value.
- `max_app.c`: no cable send, no `audio_beep()` and no `pro_voice_*` call while the lock is held (M2's rule).
- `updating` is always false on the Max in M3: it refuses every update offer (`CABLE_HELLO_OTA == 0`). The pure
  functions still take it.
- No ESP-IDF build, flash or serial by the team. The PM builds the Max image. A device check needs Diego's go.
- `max_app.c` is not host-built. Its task (Task 13) has no red test and is one commit. Every decision it applies has
  its red test in Tasks 4-12.

## Review Focus

1. **The toast against the take.** The card takes the glass when the quiet ends (2 s after the last touch). Its toast
   must go in that same frame. A toast for a row that went, or whose card was already shown, must never draw or open
   anything. Test: Task 7, `test_toast_until_take` and `test_toast_row_gone`.
2. **Every end of a Reply.** ✕, the 10 s silence, a refused begin, a voice still busy, the voice closing, an error, a
   reach and a link drop must each bring the card back or close it exactly once. A result that arrives after that end
   opens nothing. Test: Task 9, `test_reply_every_end`.
3. **A lift on what is no longer there.** A contact can begin on a frame the card has just replaced (dead time), on a
   page whose row changed under it (`res.drop`), with a hit for a row that is no longer the page, or on an Overview
   cell whose card's row went or now proceeds. Each does nothing at the lift. Tests: Task 6 `test_card_dead_time` and
   `test_card_drop_on_row_change`, Task 8 `test_card_stale_hit`, Task 7 `test_cell_open_row_gone`.
4. **Needs off and link drops mid-flight.** The card, the toast, the bell count, the chime, a Reply and a Clarify all
   end, and nothing comes back by itself afterwards. Tests: Task 6 `test_card_needs_off` and
   `test_card_link_down_forgets_rows`, Task 7 `test_needs_off_no_toast_no_bell_no_chime`, Task 9
   `test_link_down_ends_the_reply`, Task 8 `test_link_down_ends_the_clarify`.
5. **Nothing changes while nothing waits.** Needs on with no rows draws no bell, keeps M1's dot column, adds no hits and
   leaves the 9 goldens byte-identical. Tests: Task 11 `test_no_bell_when_none_waits`; Task 12's golden check.

## Questions answered

The draft's seven questions are the spec's decisions 8-14 (PM, 2026-12-08). Where each lands:

| Draft | Decision | The answer | Tasks |
|---|---|---|---|
| Q1 the age in "app · age" | 8 | the app's name alone; no Pro change | 10 |
| Q2 page dots by the bell | 9 | at most 4, around the current page | 11 |
| Q3 a Reply that does not reach the agent | 10 | as proposed: the daemon's words or "Not sent. Try again." on the card's line; the Max's 10 s silence gives Again; a Talk notice in that line for 3 s | 9, 10 |
| Q4 an Overview cell that needs you | 11 | **opens its card** (v5); any other cell opens the agent's page as in M2 | 1, 7, 11, 13 |
| Q5 "up to 480 letters" | 12 | the Pro's 959 B and 48 lines | 10 |
| Q6 the summary's alert tier | 13 | no chime and no toast for a finished turn; `max_app.c`'s comment is rewritten | 13 |
| Q7 which ring shows the toast | 14 | as proposed: a ring that may take the screen and is held back | 7 |

Decision 11, as this plan reads it (Tasks 7, 11 and 13):
- **Its card.** A cell that needs you (`MAX_STATE_NEEDS`) with needs on opens the row its detail shows
  (`ht_needs_of`, a wait or pane row), else the agent's newest held row that waits on the person (`!ht_need_proceeds`,
  the frame's order: a card row of an agent asking by its stored question). With no such row (needs off, or a stored
  question alone) the cell is M2's: its agent's page, and `agent.open` to the computer.
- **The tap** opens the card as the bell and the Pro's Notices row do: by the person, with no dead time, and nothing
  sent to the computer (the card's own taps open the app).
- **The view decides at the draw, the feed at the lift.** `max_feed_screen` gives each Overview cell its row; the view
  publishes `MAX_HIT_NEED_CELL` with the row's id for it, so a tap acts on what was drawn under its touch-down. A row
  that went or now proceeds by the lift opens nothing, as the toast's. The cell's pixels do not change.

## File map

| File (under `devices/harness-max/firmware/` unless rooted) | Tasks | Change |
|---|---|---|
| `main/app/max_feed.h` | 1 | `MAX_SCREEN_CARD`, the screen's and the feed's new fields (`cell_need` too), every `max_feed_*` declaration below |
| `main/app/max_view.h` | 1 | the new hit kinds (`MAX_HIT_NEED_CELL` too), `MAX_VIEW_HITS 5`, `max_hits_t.kind` and `.letter_lines`, the card's band |
| `main/app/max_talk.h` | 1 | `reply`, `quote`, `max_talk_reply` |
| `test/run.sh` | 1, 4 | the letter geometry flags (1); `test_max_beep` (4) |
| `test/golden.sh` | 1, 12 | the flags and `pod_card.c` (1); the 10 new screens (12) |
| `main/CMakeLists.txt` | 1, 4 | the flags (1); `audio/max_beep.c` and the Pro's `audio/beep_tone.c` (4) |
| `devices/harness-pro/firmware/scripts/gen_fonts.py`, `main/app/max_fonts.h`, `test/test_max_fonts.py` | 2 | the card's faces |
| `devices/harness-pro/firmware/scripts/gen_app_icons.py`, `main/app/max_app_icons.{c,h}`, `test/test_max_icons.py` | 3 | the 44 px icons |
| `main/audio/max_beep.{h,c}` (new), `test/test_max_beep.c` (new) | 4 | the chime's PCM loop |
| `main/audio/max_audio.c`, `main/app_main.c`, `main/board/board_max.h`, `README.md` | 4 | the DAC half, `audio_beep_init`/`audio_beep` |
| `scripts/ci-plan.py` | 4 | `main/audio/beep_tone.c`, `main/audio/beep_tone.h` in `PR_READS["max"]` |
| `main/app/max_gesture.{h,c}`, `test/test_max_gesture.c` | 5 | the drag |
| `main/app/max_feed.c`, `test/test_max_feed.c` | 6-9 | the card's glue; a needing cell's row and its open (7) |
| `main/app/max_talk.c`, `test/test_max_talk.c` | 9 | `max_talk_reply` |
| `main/app/max_view.c`, `test/test_max_view.c` | 10, 11 | the card, the toast, the bell column, the quoted line, a needing cell's hit (11) |
| `test/max_render.c`, `test/golden.txt` | 12 | the 10 new screens |
| `main/app/max_app.c`, `README.md` | 13 | the wiring |

Task numbers: 1 contract, 2 fonts, 3 icons, 4 chime, 5 drag, 6 card core, 7 toast/bell/chime/cell, 8 card actions and
Clarify, 9 Reply, 10 card view, 11 toast/bell/quote/cell views, 12 goldens, 13 app wiring.

## Dependencies

| Task | Depends on | Effort | Can start with |
|---|---|---|---|
| 1 contract | none | medium | 2, 3, 5 |
| 2 fonts | none | medium | 1, 3, 5 |
| 3 icons | none | medium | 1, 2, 5 |
| 4 chime | 1 (`run.sh`, `CMakeLists.txt`) | high | 6, 10 |
| 5 drag | none | high | 1, 2, 3 |
| 6 card core | 1 | xhigh | 4, 10 |
| 7 toast, bell, chime decisions, a needing cell's card | 6 | high | 10, 11 |
| 8 card actions, Clarify | 7 | high | 10, 11 |
| 9 Reply through Talk | 8 | xhigh | 11 |
| 10 card view | 1, 2, 3 | xhigh | 4, 6-8 |
| 11 toast, bell column, quoted line, a needing cell's hit | 10 | high | 7-9 |
| 12 goldens | 9, 11 | high | 13 |
| 13 app wiring | 4, 5, 9, 11 | xhigh | 12 |

**Longest chain:** 1 → 6 → 7 → 8 → 9 → 12 (or 13): six tasks. Tasks 6-9 share `max_feed.c` and
`test_max_feed.c`, so they run in order. Tasks 10-11 share `max_view.c`, `max_app.c` is Task 13's alone, and
`run.sh` is touched only by Tasks 1 and 4.

Decision 11 adds no task and no dependency: its three parts go where their files already are. Task 1 declares it,
Task 7 (the feed: which row, and the open) and Task 11 (the view: the hit) each test their part red first and run
apart, since the view's tests build `max_screen_t` by hand and link without `max_feed.c`; Task 13 dispatches the hit.
Task 7 stays before Task 8 and Task 11 after Task 10 because of their shared files, not because of the cell.

## Interfaces (Task 1 writes these; the tasks named implement them)

`max_view.h`:

```c
typedef enum { MAX_HIT_CELL, MAX_HIT_BACK, MAX_HIT_PAGE, MAX_HIT_NEXT, MAX_HIT_CLOSE, MAX_HIT_SEND,
               MAX_HIT_NEED_OPEN, MAX_HIT_NEED_REPLY, MAX_HIT_NEED_CLARIFY, MAX_HIT_NEED_ASIDE,
               MAX_HIT_TOAST, MAX_HIT_BELL,
               MAX_HIT_NEED_CELL } max_hit_kind_t;   // an Overview cell that needs you: its card (decision 11)
#define MAX_VIEW_HITS 5   // the Overview's three cells, the bell and the toast
// agent: the agent; for MAX_HIT_NEED_*, MAX_HIT_TOAST and MAX_HIT_NEED_CELL the row id (needs rows' ids are 15 B at
// most).
typedef struct { max_hit_t hit[MAX_VIEW_HITS]; int n; int16_t band_x0, band_x1;
                 max_screen_kind_t kind;   // the screen drawn: the touch task's dispatch (replaces M2's band test)
                 int16_t letter_lines;     // CARD: the letter's lines as drawn, for the drag's clamp; else 0
} max_hits_t;
#define MAX_BAND_CARD_X0 0      // the card: a sideways swipe anywhere left of ✕ turns k/N
#define MAX_BAND_CARD_X1 1784
```

`max_feed.h` (`MAX_SCREEN_CARD` goes after `MAX_SCREEN_TALK`):

```c
// max_screen_t gains:
    int waiting;                 // OVERVIEW, EMPTY: the bell's count (ht_needs_waiting); 0: no bell column
    const ht_need_t *toast;      // the toast's row over OVERVIEW, EMPTY, AGENT and TALK; NULL: none
    const ht_need_t *cell_need[MAX_PER_PAGE];   // OVERVIEW: the row cell i's tap opens (max_feed_cell_need); NULL:
                                                // its agent's page, as in M2
// CARD reads model->needs (page, index, total, again, sending, line), model->texts and talk (its notice, decision 10);
// TALK with talk->reply[0] is a card's Reply.
// max_feed_t gains (after talk):
    pod_card_t card;             // pod_card.c runs it; zeroed by max_feed_init
    bool finger, touched;        // a finger is down; a touch since boot (the guard's quiet)
    uint32_t last_touch_ms;
    bool dropped;                // the contact under way reaches nothing (dead time at its DOWN, or res.drop)
    int16_t drag_from;           // the page's scroll when the drag began
    char toast[16];              // the toast's row ("" none) and its start
    uint32_t toast_ms;
    bool chimed;                 // a chime was due before, at chime_ms (POD_BEEP_COALESCE_MS)
    uint32_t chime_ms;
    char need_text[HT_NEEDS_TEXT_BYTES];   // a whole text, cleaned: too big for the cable_link stack

// Task 6
bool max_feed_needs(max_feed_t *f, const ht_need_t *rows, int count, int total, uint32_t now_ms);  // true: a row rings
void max_feed_needs_text(max_feed_t *f, const char *id, const char *text);   // cleaned as max_feed_needs' rows
void max_feed_touch(max_feed_t *f, bool down, uint32_t now_ms);   // every DOWN and every lift
bool max_feed_card_tick(max_feed_t *f, uint32_t now_ms);   // the Clarify's 80 s, then the take; true: the glass changed
int max_feed_text_asks(max_feed_t *f, uint32_t now_ms, char out[2][16]);   // the needs.text ids to send now
uint32_t max_feed_edge(const max_feed_t *f, uint32_t now_ms);   // ms to the card's next edge or the toast's end
// Task 7
bool max_feed_chime(max_feed_t *f, bool rang, bool muted, bool updating, uint32_t now_ms);   // true: play it now
bool max_feed_bell(max_feed_t *f, uint32_t now_ms);                 // the newest waiting row's card; false: none
bool max_feed_toast_open(max_feed_t *f, const char *row, uint32_t now_ms);   // false: the row went
// The row a cell that needs you opens (decision 11): ht_needs_of's, else the agent's newest row that waits on the
// person; NULL: none, or needs off.
const ht_need_t *max_feed_cell_need(const pod_model_t *m, const pod_agent_t *a);
bool max_feed_cell_open(max_feed_t *f, const char *row, uint32_t now_ms);   // false: the row went or proceeds
// Task 8 (NEED_REPLY goes through max_feed_reply)
bool max_feed_card_act(max_feed_t *f, pod_action_t action, const char *row, uint32_t now_ms, pod_out_t *out);
bool max_feed_card_turn(max_feed_t *f, int delta, uint32_t now_ms);           // +1: finger left
bool max_feed_card_drag(max_feed_t *f, const char *row, bool first, int travel, int lines);
bool max_feed_clarify(max_feed_t *f, const char *row, const char *agent, const char *request, uint32_t now_ms);
void max_feed_clarify_unsent(max_feed_t *f, const char *row, const char *request);
void max_feed_clarify_result(max_feed_t *f, const char *id, const char *request, bool ok, const char *message,
                             uint32_t now_ms);
// Task 9 (the app calls these instead of max_talk_begun/_tap/_tick/_result; max_talk_start stays the page's)
max_talk_do_t max_feed_reply(max_feed_t *f, const char *row, bool voice_open, uint32_t now_ms);
void max_feed_talk_begun(max_feed_t *f, bool voice_open, uint32_t now_ms);
max_talk_do_t max_feed_talk_tap(max_feed_t *f, bool on_close, bool start_pending, uint32_t now_ms);
max_talk_do_t max_feed_talk_tick(max_feed_t *f, const max_voice_t *v, uint32_t now_ms);
void max_feed_voice_result(max_feed_t *f, bool voice_was_open, bool ok, const char *text, uint32_t now_ms);
```

`max_talk.h`:

```c
// max_talk_t gains:
    char reply[16];      // the card row a Reply answers ("" for Talk): pro_voice_begin's replyId
    char quote[240];     // that row's text when the Reply began: the quoted line
// MAX_TALK_DO_BEGIN's comment becomes: pro_voice_begin(t->agent, t->reply[0] ? t->reply : NULL), then
// max_feed_talk_begun.
// max_talk_start's rules for a card's Reply: agent, name and engine as pod_model_need_who gives them (the agent may
// not be listed); reply and quote set. max_talk_start clears both.
max_talk_do_t max_talk_reply(max_talk_t *t, const char *agent, const char *name, const char *engine, const char *row,
                             const char *quote, bool voice_open, uint32_t now_ms);
```

Each feed function applies its `pod_card_res_t` through one static helper:
- `face[0]` calls `max_feed_open(f, face)`. A face that is not listed shows nothing new.
- `drop` sets `f->dropped`.
- `redraw` does `f->model->revision++`.

Under a closed card the screen is what M2 derives: the agent's page while one is open, else the Overview.

---

### Task 1: The contract: headers and the letter geometry

**Files:** Modify `main/app/max_feed.h`, `main/app/max_view.h`, `main/app/max_talk.h`, `test/run.sh`,
`test/golden.sh`, `main/CMakeLists.txt` (all under `devices/harness-max/firmware/`).
**Depends on:** none. **Effort:** medium. **Commits:** one. It changes no behaviour, so it has no red test: nothing
calls the declarations yet, nothing on the Max scrolls a letter, and the new enum values come last.

- [ ] **Step 1:** Write the Interfaces section's declarations, fields and comments into the three headers. Include
  `pod/pod_card.h` from `max_feed.h`. Remove M2's comment "the page has three zones, Talk two, the Overview three
  cells" (`MAX_VIEW_HITS`).
- [ ] **Step 2:** Add `-DHT_NEEDS_PITCH=48 -DHT_NEEDS_WINDOW=240 -DHT_NEEDS_WINDOW_LINE=192`:
  - to `run.sh`'s `cflags`;
  - to `golden.sh`'s `cc` line, which also gets `"$pro/main/pod/pod_card.c"`;
  - to `main/CMakeLists.txt`'s `target_compile_definitions`, next to `HT_WIDTH`.

  Each gets one comment line: "needs.c and the card view agree on the letter (needs.h)".
- [ ] **Step 3: Verify.** `bash devices/harness-max/firmware/test/run.sh` passes. `bash
  devices/harness-max/firmware/test/golden.sh --check` prints `golden: 9 screens match`.
- [ ] **Step 4: Commit** `Max: the Needs you contract: card screen, hits, Reply fields, letter geometry (#4914)`.

### Task 2: The card's faces

**Files:** Modify `devices/harness-pro/firmware/scripts/gen_fonts.py` (only `MAX_FACES`),
`devices/harness-max/firmware/main/app/max_fonts.h`, `devices/harness-max/firmware/test/test_max_fonts.py`.
**Depends on:** none. **Effort:** medium. **Commits:** red, then green.

- [ ] **Step 1: Write the failing test** in `test_max_fonts.py`:
  - `FACES` gains `mx_sb_26` and `mx_bd_28`, in `MAX_FACES` order.
  - `CUT` drops `mx_sb_34` and gains `'mx_sb_26': 'Needs you'` and `'mx_bd_28': '0123456789'`.
  - New `test_card_faces_draw_the_card`:
    - `mx_sb_34` inks every letter of "Answer in Orca", "Reply", "Clarify", "Again", "Sending" and "Tap to send";
    - `mx_rg_30` inks U+21B3 (↳) and every letter of "Tap to open";
    - `mx_sb_30` inks "0123456789/".
- [ ] **Step 2: Run** `python3 devices/harness-max/firmware/test/test_max_fonts.py`. Expected: FAIL
  (`test_only_the_max_faces` lists 16 faces, not 18).
- [ ] **Step 3: Implement.** In `MAX_FACES`:
  - `mx_sb_34` is cut `''` with `CONSOLE_EXTRA`. Its comment: "Talk, the card's buttons, Answer in <app>, the toast's
    name".
  - `mx_rg_30` gets `CONSOLE_EXTRA + A3 + [0x21b3]`. Add "Reply's quoted line" to its comment.
  - Add `('mx_sb_26', 'Inter-SemiBold.ttf', 26, 'Needs you', CONSOLE_EXTRA)` (the toast's chip) and
    `('mx_bd_28', 'Inter-Bold.ttf', 28, '0123456789', CONSOLE_EXTRA)` (the bell's count).
  - Declare both in `max_fonts.h`.
- [ ] **Step 4: Verify.**
  - `test_max_fonts.py` passes.
  - Run `python3 devices/harness-pro/firmware/scripts/gen_fonts.py --font
    devices/harness-pro/firmware/fonts/LiberationSans-Regular.ttf --out <scratch>/pro.c` at the base and at this
    head: `cmp` finds the outputs identical. Do the same without `--font` (the default font).
  - The Pro's `python3 devices/harness-pro/firmware/test/test_fonts.py` and the Max's `run.sh` pass.
- [ ] **Step 5: Commit** `Max: the card's faces (#4914)`.

### Task 3: The 44 px app icons

**Files:** Modify `devices/harness-pro/firmware/scripts/gen_app_icons.py` (only the `--max` path), regenerate
`devices/harness-max/firmware/main/app/max_app_icons.c` and `max_app_icons.h`, and modify
`devices/harness-max/firmware/test/test_max_icons.py`.
**Depends on:** none. **Effort:** medium. **Commits:** red, then green.

**Interfaces:** produces `const max_app_icon_t *max_app_icon_44(const char *app_id); // the 44 px icon; NULL as
max_app_icon`. `max_app_icon` keeps its 104 px set.

- [ ] **Step 1: Write the failing test.** Add `test_committed_files_hold_the_44_px_set`: `"m_orca_44_px[1936]"` is in
  `max_app_icons.c` and `max_app_icon_44(` is in the header. Extend `test_lookup`: `max_app_icon_44("orca")` has
  `size == 44` and pixels, and every `absent` id gives NULL.
- [ ] **Step 2: Run** `python3 devices/harness-max/firmware/test/test_max_icons.py`. Expected: FAIL.
- [ ] **Step 3: Implement.** `MAX_SIZE` becomes `MAX_SIZES = (104, 44)`. Each app row holds both icons. The header
  declares both lookups. Regenerate with `python3 devices/harness-pro/firmware/scripts/gen_app_icons.py --max`.
- [ ] **Step 4: Verify.** `test_max_icons.py` passes. The Pro's `gen_app_icons.py --check` and
  `devices/harness-pro/firmware/test/test_app_icons.py` pass: the Pro's files are untouched.
- [ ] **Step 5: Commit** `Max: 44 px app icons for the card (#4914)`.

### Task 4: The chime through the ES8311's DAC half

**Files:**
- Create `main/audio/max_beep.h`, `main/audio/max_beep.c` and `test/test_max_beep.c`.
- Modify `test/run.sh`, `main/CMakeLists.txt`, `main/audio/max_audio.c`, `main/app_main.c`,
  `main/board/board_max.h` (its "M2 never opens the speaker" comment), `README.md` (the amplifier line) and
  `scripts/ci-plan.py` (repository root).

**Depends on:** Task 1. **Effort:** high. **Commits:** red (`test_max_beep.c` and its `run.sh` lines), then green.

**Interfaces:** produces

```c
// The chime's PCM path, pure: the Pro's beep (beep_tone.c) in 20 ms blocks through the caller's output.
#define MAX_BEEP_BLOCK (AUDIO_SAMPLE_RATE / 50)   // as the Pro's TONE_BLOCK_SAMPLES
typedef struct {
    void *ctx;
    bool (*open)(void *ctx);                                // the DAC half and the amp on; false: no chime
    bool (*write)(void *ctx, const int16_t *pcm, size_t n); // one block, blocking; false: stop
    void (*close)(void *ctx);                               // the amp off, the DAC half closed
    bool (*mic_wants)(void *ctx);                           // the recorder has claimed the chip
} max_beep_io_t;
size_t max_beep_play(const max_beep_io_t *io, int16_t block[MAX_BEEP_BLOCK]);   // the samples written
```

- [ ] **Step 1: Write the failing test** `test/test_max_beep.c`, in `test_max_beat.c`'s style. A fake `io` records
  every call and every sample. Cases:
  - `plays_the_pro_beep`: the written samples equal `beep_tone_render(all, 0, beep_tone_samples())`; each write is at
    most `MAX_BEEP_BLOCK`; `open` is called once before the first write and `close` once after the last; the result
    is `beep_tone_samples()`.
  - `mic_claim_stops_within_a_block`: `mic_wants` turns true after the third write. There is no fourth write, `close`
    is called once, and the result is `3 * MAX_BEEP_BLOCK`.
  - `mic_claimed_first`: there is no `open`, no write and no `close`, and the result is 0.
  - `failed_open_writes_nothing`: `open` returns false. There is no write and no `close`.
  - `failed_write_stops_and_closes`: there is one write and one `close`.

  Add to `run.sh`: build `max_beep.c` alone with `-Wframe-larger-than=1024`, then link `test_max_beep` with it and
  `"$pro/main/audio/beep_tone.c"` (`-I"$pro/main"`), then run it.
- [ ] **Step 2: Run** `bash devices/harness-max/firmware/test/run.sh`. Expected: FAIL at the link
  (`max_beep.c` is missing).
- [ ] **Step 3: Implement** `max_beep_play`: check `mic_wants` before `open` and before each block; render with
  `beep_tone_render`.
- [ ] **Step 4: The ESP half (no host test; CI's `max-firmware-build` and the PM's build check it).** Port v4's output
  half: `git -C <checkout> show
  origin/feat/harness-max-v4:devices/harness-max/firmware/main/audio/max_audio.c`, lines 100-230.
  - The DAC codec device: `.pa_pin = MAX_PA_IO` and `.hw_gain = {.pa_voltage = 5.0, .codec_dac_voltage = 3.3}`.
  - The volume v4 set (100).
  - A chime task: `STACK_BEEP`, priority 5.
  - The chime task runs `max_beep_play` with an `io` over the codec. The recorder claims the chip before it waits for
    it ("a chime that is playing sees the claim and stops within one block").
  - `audio_beep_init()` (once; on failure it logs once and `audio_beep` stays a no-op).
  - `audio_beep()`: a no-op with no task, while the mic is open, or within 1 s of the last, as the Pro's
    `audio_capture.c:191-198`.
  - Remove the comment saying `audio_beep` is not defined here.
  - `board_max_hold_amp` stays (the boot state). The codec raises GPIO53 on open and drops it on close.
  - `app_main.c` calls `audio_beep_init()` right after `pro_voice_init()`.
  - `main/CMakeLists.txt` adds `"audio/max_beep.c"` and `"${PRO_MAIN}/audio/beep_tone.c"`.
- [ ] **Step 5: The Pro reads.** Run `cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -m unittest -v
  test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`. Expected: FAIL on
  `main/audio/beep_tone.c`. Add `"main/audio/beep_tone.c", "main/audio/beep_tone.h"` to `PR_READS["max"]` in
  path order, then run it again: PASS. `python3 -m unittest test_ci_plan` passes.
- [ ] **Step 6: Verify.** The Max's `run.sh` passes. `README.md` says: "the amplifier is held off from boot and
  enabled only while a chime plays".
- [ ] **Step 7: Commit** `Max: the chime through the ES8311's DAC half (#4914)`.

### Task 5: A drag on the letter

**Files:** Modify `main/app/max_gesture.h`, `main/app/max_gesture.c` and `test/test_max_gesture.c`.
**Depends on:** none. **Effort:** high. **Commits:** red, then green.

**Interfaces:**
- `max_gesture_state_t` gains `bool drag_ok, dragging;`. `drag_ok` is set by the caller at DOWN, as the band is, and
  DOWN clears it.
- `max_gesture_t` gains `MAX_GESTURE_DRAG` at the end. It writes `*tx, *ty` as the finger's point.

A contact with `drag_ok` whose first sample past `MAX_TAP_PX` has `|dy| > |dx|` starts dragging. That sample and each
later one return DRAG. Its lift returns NONE, and it never swipes. Any other contact behaves exactly as today.

- [ ] **Step 1: Write the failing tests.** Every existing test stays as it is.
  - `test_drag_scrolls`: `drag_ok`, down at (600, 300). Moving to (605, 270) gives DRAG with `ty == 270`. (606, 200)
    gives DRAG. The lift gives NONE.
  - `test_drag_needs_ok`: the same moves without `drag_ok` give no DRAG, and the lift gives NONE (as in
    `test_vertical_drag`).
  - `test_sideways_first_never_drags`: `drag_ok`, the band 0..1784, down at (600, 300). Samples at (700, 305), then
    at (700, 150): there is no DRAG at either, and a lift there gives NONE. The same contact lifted at (700, 305)
    gives PREV.
  - `test_down_clears_drag_ok`.
  - `test_drag_cancelled_by_a_second_finger`: after a DRAG, a BAD sample gives NONE, and no DRAG follows.
- [ ] **Step 2: Run** `bash devices/harness-max/firmware/test/run.sh`. Expected: FAIL to compile
  (`MAX_GESTURE_DRAG`).
- [ ] **Step 3: Implement** in `max_gesture_feed`. Update the header comment ("tap or swipe" becomes "tap, swipe or
  drag").
- [ ] **Step 4: Verify** `run.sh` passes. **Step 5: Commit** `Max: a drag for the card's letter (#4914)`.

### Task 6: The card core in the feed

**Files:** Modify `main/app/max_feed.c` and `test/test_max_feed.c`. `max_feed.h` changes only in the comments of the
functions this task implements.
**Depends on:** Task 1. **Effort:** xhigh. **Commits:** red, then green.

**Interfaces:** implements Task 6's declarations. It consumes the `pod_card.h` API (seam plan, "The interface"),
`ht_needs_waiting`, `ht_needs_dead`, `ht_needs_tick` and `recap_preview`.

The rules (each mirrors a `pod_glue.c` or `pro_app.c` line the test cites):
- **Guard.** It is `pod_card_guard(m, false, voice, f->finger, f->touched, f->last_touch_ms, now)`, with `voice =
  talk.phase != MAX_TALK_IDLE || talk.begin_pending || card.replying`.
- **`max_feed_needs`.** It cleans the rows as today, calls `pod_card_needs`, applies the result and returns the ring.
  `max_feed_needs_on` goes through `pod_card_needs_on` with `f->model->clock_ms` as its now, since its signature
  stays M2's. `max_feed_needs_text` cleans into `f->need_text`
  (`recap_preview`, as `pro_app.c:704`), and when `pod_card_needs_text` says so it bumps the revision.
- **`max_feed_touch(down)`.** At DOWN: `finger`, `touched`, `last_touch_ms = now`, `card.clarify_shut = false`, and
  `dropped = card.up && ht_needs_dead(&m->needs, now, now)` (`pod_glue.c:483`). At the lift: `finger = false` and
  `last_touch_ms = now`.
- **`max_feed_card_tick`.** First `ht_needs_tick` (the revision bumps on true), then `pod_card_take`.
- **`max_feed_text_asks`.** `pod_card_take_text_asks`.
- **`max_feed_edge`.** `pod_card_edge(…, UINT32_MAX)`.
- **`max_feed_link(false)`.** It calls `pod_card_link_down` before the model reset.
- **`max_feed_screen`.** `UNLINKED`, then `TALK`, then `CARD` while `card.up && !card.replying` (with `model` and
  `talk` set), then M2's.
  `waiting` is `ht_needs_waiting` on OVERVIEW and EMPTY. When it closes a page whose agent left, it calls
  `pod_card_glass_moved`.

- [ ] **Step 1: Write the failing tests** in `test_max_feed.c`. A `needs_fresh()` builds a linked feed listing a1-a4
  with `max_feed_needs_on(&s_feed, true, true)`. `C1` (c1, a2, card, VOICE|CLARIFY, take), `C2` (c2, a3, card, VOICE)
  and `C3` (c3, a4, card, VOICE, take) are as in `test_pod_card.c`. Each case is named after the Pro case it ports:
  - `test_card_letter_geometry`: `HT_NEEDS_PITCH == 48`, `HT_NEEDS_WINDOW == 240`, `HT_NEEDS_WINDOW_LINE == 192` and
    `ht_needs_scroll_end(10, HT_NEEDS_WINDOW) == 240`.
  - `test_card_take_and_guards` (take_and_guards):
    - C1 is fed at 1500 after a touch at 1000. `max_feed_card_tick` at 2999 is false and the screen is not CARD;
      `max_feed_edge(2999) == 1`. At 3000 it is true, the screen is CARD, and the page is c1, OPENED.
    - A finger down holds the take, and so does Talk LISTENING.
  - `test_card_ring_returns_true` (ring_returns_true): C1 with `ring` gives true; the same rows again without it
    give false.
  - `test_card_row_gone_closes` (row_gone_closes): the card is up over a2's open page, and the rows become {}. The
    screen is AGENT on a2.
  - `test_card_needs_off` (needs_off, welcome_without_needs): with needs off, a fed C1 gives false. There is no CARD,
    `waiting` is 0, and a later frame brings nothing.
  - `test_card_link_down_forgets_rows` (link_down_forgets_rows, link_down_closes_the_card): the card is up, then
    `max_feed_link(false)`. The screen is UNLINKED and `needs.count == 0`. Link up: not CARD.
  - `test_card_relink_rows_quiet` (rows_resent_after_relink_are_quiet): after a relink, rows with no `ring` and no
    `take` give false and no CARD at any tick.
  - `test_card_text_asks` (text_asks_sent): after the take, `max_feed_text_asks` gives {c1, the next card}. At +999
    there are none; at +1000 the one retry.
  - `test_card_text_cleaned` (text_cleaned): `max_feed_needs_text("c1", "  a \n  b ")` holds "a b" in its slot.
  - `test_card_dead_time`: a take at T. A DOWN at T+699 sets `dropped`; a DOWN at T+700 does not.
  - `test_card_drop_on_row_change` (row_replaced_cancels_contact): a DOWN on the card, then {C3} replaces c1. The
    contact is `dropped`.
  - `test_card_page_closes_by_itself`: the page is open on a2 and `card.clarify_shut = true`. a2 leaves the list:
    `max_feed_screen` closes the page and `!card.clarify_shut`.
  - `test_card_waiting_count`: with C1, C2 and C3 held and none shown, the Overview's `waiting` is 3. A proceeding
    row (no act, no where, not a pane) added: still 3. It equals `ht_needs_waiting` each time.
- [ ] **Step 2: Run** `run.sh`. Expected: FAIL at the link (`max_feed_card_tick` is undefined).
- [ ] **Step 3: Implement.** **Step 4:** `run.sh` passes and `golden.sh --check` still prints 9 matches.
- [ ] **Step 5: Commit** `Max: the feed runs the Needs you card through pod_card (#4914)`.

### Task 7: The toast, the bell, the chime decision and a needing cell's card

**Files:** Modify `main/app/max_feed.c` and `test/test_max_feed.c`.
**Depends on:** Task 6. **Effort:** high. **Commits:** red, then green.

The rules:
- **The toast** (decision 14). After `pod_card_needs` rings, take the first row with `ring && take`. If a finger,
  the quiet or the voice holds it back, and the card is closed or replying, set `toast = id` and `toast_ms = now`.
- **`max_feed_screen` sets `toast`** while all of these hold:
  - it is under `POD_TOAST_MS` (`pod/pod_view.h`);
  - its row is held and is not OPENED;
  - needs are on;
  - the screen is not CARD.
- **`max_feed_toast_open`** calls `pod_card_open`, applies the result and clears the toast.
- **`max_feed_bell`** calls `ht_needs_waiting(&n, &first)`, then `pod_card_open(row[first].id)`.
- **`max_feed_chime`** mirrors `pro_app.c`'s `alert_locked`. It is false when nothing rang or while updating. It is
  false within `POD_BEEP_COALESCE_MS` of the last ring that was due. Otherwise it records `chime_ms` (muted or not)
  and returns `!muted`.
- **`max_feed_edge`** also counts the toast's end.
- **A cell that needs you** (decision 11; "Questions answered" reads it):
  - `max_feed_cell_need(m, a)`: NULL while needs are off. Else `ht_needs_of(&m->needs, a->id)` when it gives a row,
    else the first row of `a` in `m->needs.row` (the frame's order, newest first) that `!ht_need_proceeds`, else NULL.
  - `max_feed_screen` sets `cell_need[k]` on OVERVIEW for each cell whose state is `MAX_STATE_NEEDS`, NULL for the
    others; every other screen leaves them NULL.
  - `max_feed_cell_open(row)`: false, changing nothing, when the row is not held or `ht_need_proceeds`. Else
    `pod_card_open` (by the person: no dead time), applies the result and returns true. It has no `out`: nothing goes
    to the computer, as the bell's and the toast's open.

- [ ] **Step 1: Write the failing tests.**
  - `test_toast_under_finger`: a DOWN, then C1 rings. `screen.toast` is c1 and the screen is not CARD. The lift
    comes at L. At L+2000 the tick takes c1: CARD, and `toast == NULL`.
  - `test_toast_until_take` (Review Focus 1): a touch at T, then C1 rings at T+1500 (toast). At T+2000 the tick
    gives CARD and no toast in the same `max_feed_screen`.
  - `test_toast_while_talking`: with Talk LISTENING, C1 rings. The screen is TALK with the toast. It is gone at
    `toast_ms + POD_TOAST_MS`, and `max_feed_edge` was at most that.
  - `test_no_toast_when_idle`: C1 rings with nothing in the way. The tick takes it, with no toast.
  - `test_no_toast_over_card` (no_toast_over_card): the card is up on c1, and C3 rings. There is no toast.
  - `test_no_toast_without_take`: a DOWN, then C2 with `ring` and no `take`. There is no toast, and the result is
    true (it rang).
  - `test_toast_row_gone` (Review Focus 1): the toast is on c1, and the rows become {C3}. The toast is NULL, and
    `max_feed_toast_open("c1")` is false and changes nothing.
  - `test_toast_open`: `max_feed_toast_open("c1")` gives CARD on c1 and clears the toast.
  - `test_bell_opens_the_newest`: C1, C2, C3 held, none shown: `waiting == 3`. The bell opens the card on c1. Set it
    aside with `pod_card_aside(s_feed.model, &s_feed.card, T + 700, &res)`: `waiting == 3` again, and the bell opens
    c1 again.
  - `test_bell_none`: with no rows, the bell is false.
  - `test_chime` (rows_ring_beep_wake):
    - A ring at 0 gives true; at 10 s, false; at 31 s, true.
    - Muted at 62 s gives false; unmuted at 70 s gives false (coalesced from 62 s).
    - Updating gives false and records nothing.
    - With no ring, false.
  - `test_needs_off_no_toast_no_bell_no_chime` (Review Focus 4): the toast is on, then needs go off. The toast and
    `waiting` are gone. A ring frame gives false, so `max_feed_chime` gets false.
  - `test_cell_need_row` (decision 11). Needs on, the Overview, no card up:
    - a2 asks through a wait row `w1` (where "Cursor") and also has `C1`, a newer card: a2's cell has `cell_need` w1;
    - a3 asks by its stored question with no row: NULL;
    - a4 asks by its stored question and has `C3`: C3; with only a proceeding card of a4 (no act, no where): NULL;
    - a1 working: NULL;
    - each equals `max_feed_cell_need(m, a)`; with needs off every `cell_need` is NULL; on a2's AGENT page all are NULL.
  - `test_cell_open` (decision 11): `max_feed_cell_open("w1", T)` is true, the screen is CARD on w1, OPENED, and a
    DOWN at T+1 is not `dropped`. ✕ after it closes to the Overview.
  - `test_cell_open_row_gone` (Review Focus 3): the rows become {C3}; `max_feed_cell_open("w1")` is false, and the
    screen and the model's revision are unchanged. A held row that now proceeds: false, likewise.
- [ ] **Step 2: Run** `run.sh`: FAIL (link). **Step 3: Implement.** **Step 4:** `run.sh` passes.
- [ ] **Step 5: Commit** `Max: the toast, the bell, the chime's coalescing and a needing cell's card (#4914)`.

### Task 8: The card's actions and Clarify

**Files:** Modify `main/app/max_feed.c` and `test/test_max_feed.c`.
**Depends on:** Task 7. **Effort:** high. **Commits:** red, then green.

The rules:
- **`max_feed_card_act`** calls `pod_card_act`, applies the result and copies its `out` (the app performs
  `AGENT_OPEN` and `CLARIFY`). It refuses `POD_A_NEED_REPLY`.
- **`max_feed_card_turn`** calls `pod_card_turn`.
- **`max_feed_card_drag`** uses `pod_card_hit_page`. On `first` it records `drag_from = page->scroll`. Then
  `ht_needs_scroll(n, drag_from, travel, lines, window)`, with `window` `HT_NEEDS_WINDOW_LINE` when `line_id` is the
  page's, else `HT_NEEDS_WINDOW` (`pod_glue.c:503`). It returns false when the row is no longer the page.
- **The Clarify wrappers** call the `pod_card_clarify*` functions and apply them. The mark comes before the send:
  `max_app` marks, unlocks, then sends.

- [ ] **Step 1: Write the failing tests** (named after the Pro's):
  - `test_card_x_aside` (x_aside): ✕ (`POD_A_NEED_ASIDE`) at T+700 after the take closes the card to what was under
    it; the row is ASIDE and `waiting` counts it. At T+699 it is false.
  - `test_card_tap_letter_opens` (tap_letter_opens): `NEED_OPEN` on c1 gives `out` `AGENT_OPEN(a2, "c1")`, and the
    card stays.
  - `test_card_tap_pane_row` (tap_pane_row): a pane row of a1, `NEED_OPEN`. The card closes, a1's page opens, and
    `out` is `AGENT_OPEN(a1, "")`.
  - `test_card_turn` (card_two): with total 2, +1 shows the page 2/2. +1 again is false.
  - `test_card_drag_scrolls` (drag_scrolls):
    - A 10-line whole text: drag `first` with travel 100 gives scroll 100. Travel 1000 clamps to 240.
    - With the line on: 288.
    - A row that is not the page: false.
  - `test_card_stale_hit` (Review Focus 3): `NEED_CLARIFY` with "c3" while c1 is the page. False; no `out`; nothing
    marked.
  - `test_clarify_sending` (clarify_sending, clarify_perform): `NEED_CLARIFY` gives `out` `CLARIFY(a2, "c1")`.
    `max_feed_clarify("c1", "a2", "c-1")` is true, with `sending == "c1"`. A second press is false.
  - `test_clarify_ok_face` (clarify_ok_face, clarify_result_face): result ok shows a2's page, and the card is closed.
  - `test_clarify_failed_line` (clarify_failed_line): not ok with no message gives `line == "Not sent. Try again."` on
    c1, and the buttons are on again (`sending[0] == 0`).
  - `test_clarify_timeout` (clarify_timeout): `max_feed_card_tick` at +80000 gives "No answer. Check your computer."
  - `test_clarify_unsent`: after unsent, `sending` is "" and there is no line.
  - `test_clarify_fast_answer` (clarify_fast_answer): mark, then result ok, then unsent. The result is a2's page;
    unsent changes nothing.
  - `test_clarify_after_glass_moved` (clarify_focus_moves_nothing): mark, then c1 goes (the card closes), then a
    DOWN, then result ok. The glass stays where it is.
  - `test_link_down_ends_the_clarify` (link_down_ends_the_clarify, Review Focus 4).
- [ ] **Step 2: Run** `run.sh`: FAIL (link). **Step 3: Implement.** **Step 4:** `run.sh` passes.
- [ ] **Step 5: Commit** `Max: the card's taps, k/N, scroll and Clarify (#4914)`.

### Task 9: Reply through Talk

**Files:** Modify `main/app/max_feed.c`, `main/app/max_talk.c`, `test/test_max_feed.c` and `test/test_max_talk.c`.
**Depends on:** Task 8. **Effort:** xhigh. **Commits:** red, then green.

The table (`pro_app.c:793-833` and `995-1012` are the Pro's version; the decision 10 lines are the Max's):

| Event | Talk | Card |
|---|---|---|
| `max_feed_reply`, voice free | `max_talk_reply`: STARTING, BEGIN | `pod_card_act(NEED_REPLY)`: replying |
| `max_feed_reply`, voice still open | notice "Still sending the last message" | `pod_card_reply_over(NULL)`; the line shows the notice (decision 10) |
| `max_feed_talk_begun(false)` | IDLE, "Can't talk right now" | `reply_over(NULL)`; line as above |
| tap on ✕ | CANCEL | `reply_over(NULL)`: the card is back with Reply |
| tap to send | SEND | `pod_card_act(POD_A_TALK)`: `reply_sending` |
| 10 s silence | IDLE, CANCEL | `reply_over("Didn't catch that")`: Again (decision 10) |
| voice closed, Reply not begin-pending | IDLE | `reply_over(NULL)` (`pro_app.c:1006`) |
| result ok, text = agent id | IDLE | `pod_card_reply_reached(text)`: the face's page |
| result error | `max_talk_result`; no notice for a Reply | `reply_over(text)`; the line shows text, or "Not sent. Try again." (decision 10), except "Didn't catch that" (Again) |
| link lost | `max_talk_link_lost` | `pod_card_link_down` (Task 6) |

The order:
- `max_feed_voice_result` runs `max_talk_result` first, so Talk is idle when the face's page opens.
- A Reply skips `max_feed_why_not_talk`, as the Pro's `block_reason(…, reply = true)` does.
- The card's line for decision 10 is written into `needs.line_id` and `needs.line` for the reply row, after `reply_over`
  returns with that row as the page.

- [ ] **Step 1: Write the failing tests.**
  - `test_max_talk.c` `test_reply_start`: `max_talk_reply` copies agent, name, engine, reply and quote, gives
    STARTING and BEGIN. With `voice_open` it gives NOTHING and the notice. A later `max_talk_start` clears reply and
    quote.
  - `test_max_feed.c`:
    - `test_reply_up` (reply_tap): the card is up on c1, and `max_feed_reply("c1", false)` gives BEGIN. The screen is
      TALK, `talk.reply == "c1"`, `talk.quote` is c1's text and `card.replying`.
    - `test_reply_skips_the_talk_gate`: a2 has an open question, so `max_feed_why_not_talk` refuses it. Reply still
      gives BEGIN.
    - `test_reply_every_end` (Review Focus 2): one sub-case per row of the table, each from `test_reply_up`. Each
      checks the screen, `card.replying == false`, the row's Reply or Again, the line, and that the next
      `max_feed_voice_result(true, true, "a2")` changes nothing.
    - `test_reply_reached` (reached_follows): send, then ok "a2". The screen is AGENT on a2 and the card is closed.
      For an agent that is not listed, the card closes to what was under it.
    - `test_reply_unheard_again` (unheard_again): an error "Didn't catch that" gives CARD with `needs.again == "c1"`
      and no Talk notice.
    - `test_row_gone_under_reply` (row_gone_under_reply): c1 leaves during the Reply, and Talk stays. Then ✕: the
      card is closed and the screen is what was under it.
    - `test_link_down_ends_the_reply` (link_down_ends_the_reply).
    - `test_toast_during_reply`: during the Reply, C3 rings. The screen is TALK with the toast.
- [ ] **Step 2: Run** `run.sh`: FAIL (link). **Step 3: Implement.** **Step 4:** `run.sh` passes.
- [ ] **Step 5: Commit** `Max: Reply opens Talk with the card quoted (#4914)`.

### Task 10: The card's view

**Files:** Modify `main/app/max_view.c` and `test/test_max_view.c`.
**Depends on:** Tasks 1, 2 and 3. **Effort:** xhigh. **Commits:** red, then green.

The layout, from v5's `needs`, `choices` and `permission` frames. The tokens are v5's: CARD `#1C1E26`, RIM `#3D3F47`,
WORDS, DIM, REST, INK, VOICE.
- **Pet.** The row's agent's pet (`pod_model_need_who`'s engine), `POD_SCENE_ASK` (its "?"), centred at x 168, feet
  at y 360.
- **Name.** `pod_model_need_who`'s name in `mx_sb_44` INK at (340, 40), w 620, fitted with an ellipsis.
- **Icon and app line.** The held agent's host gives the 44 px icon at (340, 104) (`max_app_icon_44`). The app line
  is `mx_rg_30` DIM at (398, 108), w 560: `row->where` when it is set, else `pod_host_name(a->host)` for a held agent
  with a host, else nothing (decision 8: no age). With no icon, the line starts at x 340.
- **Letter.** The whole text when its slot holds it, else `row->text`. It is laid out at each draw with M2's
  `wrap()` in `mx_rg_36`, w 940, up to `HT_NEEDS_TEXT_LINES` lines, into a static buffer (render task only). Decision
  12: the Pro's 959 B and 48 lines; nothing cuts at v5's 480 letters.
  - Its window starts at y 168 and is `HT_NEEDS_WINDOW` tall. When `line_id` is the page's, the line is drawn in
    `mx_sb_32` INK at (340, 168), w 940, fitted with an ellipsis, and the window starts at y 216 and is
    `HT_NEEDS_WINDOW_LINE` tall. With no line, `max_talk_notice_now(screen->talk, now)` takes the line's place for its
    3 s (decision 10), and the view's next-ms counts its end.
  - It is offset by `row->scroll` px. GROUND covers paint over what overflows the window, and `pod_fade` marks an edge
    with more beyond it, as `ph_need_text.c`.
  - `_Static_assert` the three geometry values.
- **Buttons** (440 x 120, radius 28; the Pro's `ph_need.c:118-139` decides which):
  - Reply at (1330, 144): fill `#0B2410`, a 3 px VOICE border, M2's mic glyph and "Reply" (or "Again" when
    `needs.again` is the row) in `mx_sb_34` VOICE, centred with a 14 px gap. Reply alone (the row has VOICE only) is
    at (1330, 200), as in v5's `choices` frame.
  - Clarify at (1330, 288): CARD fill, a 2 px RIM border, "Clarify" (or "Sending" while its Clarify is out) in
    `mx_sb_34` INK.
  - When `!linked || needs.sending[0]` each colour mixes 40 % toward GROUND (`ph_need.c` DIM_PCT), and the button
    has no hit.
- **No buttons** (`!row->act`):
  - a PANE row: "Tap to open" in `mx_rg_30` REST, centred in x 1330..1770 at y 264;
  - a row with `where`: "Answer in <where>" in `mx_sb_34` INK, centred at y 210, and "Tap to open" at 264;
  - a proceeding row (neither): nothing.
- **k/N.** `"%d/%d"` (index + 1, total) in `mx_sb_30` DIM, centred in x 1330..1770 at y 424, when total ≥ 2.
- **✕.** The Talk frame's disc and cross (1800, 24).
- **Hits, in this order:**
  - `NEED_ASIDE` (1784, 0, 136, 144);
  - then, with buttons, `NEED_REPLY`, `NEED_CLARIFY` and `NEED_OPEN` (330, 150, 960, 300);
  - with no buttons, `NEED_OPEN` (330, 150, 1450, 330).

  `hits.kind = CARD`, the band is `MAX_BAND_CARD_X0..X1` and `letter_lines` is the lines laid out. The view returns
  the pet's next beat.

- [ ] **Step 1: Write the failing tests** in `test_max_view.c`. A `card_screen()` helper builds the model by hand
  (`pod_model_needs_on`, `pod_model_needs`, `ht_needs_open`) and sets `kind = MAX_SCREEN_CARD`. Each case is named
  after `test_ph_need.c`'s, at the coordinates above:
  - `test_card_two_buttons` (page_two_buttons): the runs and colours of both buttons, the hits in order, no k/N,
    `hits.kind` and the band.
  - `test_card_reply_alone` (page_reply_alone): Reply at y 200, no Clarify.
  - `test_card_answer_in` (page_answer_in): both lines, and the whole-card hit after ✕.
  - `test_card_tap_to_open` (page_tap_to_open), `test_card_proceeding` (page_proceeding).
  - `test_card_total` (page_total): "2/3" centred; none at total 1.
  - `test_card_line` (page_line): the line's run, the letter from y 216 and the shorter window.
  - `test_card_talk_notice` (decision 10): with no line and a Talk notice ("Can't talk right now"), the notice is
    drawn in the line's place and the letter starts at y 216. Past its 3 s the letter starts at y 168 again.
  - `test_card_again_sending` (page_again_sending): "Again"; "Sending" with both buttons dimmed and no hits; unlinked
    gives dimmed.
  - `test_card_whole_text` (page_whole_text): the slot's text is drawn, and `letter_lines` is its line count.
  - `test_card_letter_fades` (letter_fades): a 10-line text. At scroll 0 there is a bottom fade only; mid-way, both;
    at the end, the top only. No text run is drawn outside y 168..408 past the covers.
  - `test_card_long_word` (layout_long_word): a 300 B URL. No run passes x 1280.
  - `test_card_who_icon_app`: the name and pet follow `pod_model_need_who`; an orca host gives the 44 px icon and
    "Orca"; `where` "Cursor" gives "Cursor"; an agent that is not held gives no icon.
  - `test_card_run_budget` (letter_runs): a 959 B Vietnamese whole text, the line, two buttons and k/N.
    `s.count < HT_RUNS` at every scroll from 0 to the end in 12 px steps.
  - `test_card_next_ms` (next_ms): the pet's beat, below `UINT32_MAX`.
- [ ] **Step 2: Run** `run.sh`. Expected: FAIL (CARD draws nothing).
- [ ] **Step 3: Implement.** **Step 4:** `run.sh` passes, and `golden.sh --check` gives 9 matches.
- [ ] **Step 5: Commit** `Max: the Needs you card's screen (#4914)`.

### Task 11: The toast, the bell column, Reply's quoted line and a needing cell's hit

**Files:** Modify `main/app/max_view.c` and `test/test_max_view.c`.
**Depends on:** Task 10. **Effort:** high. **Commits:** red, then green.

The layout, from v5's `overview`, `toast`, `talking` and `empty-agents` frames:
- **The bell column** (OVERVIEW and EMPTY, only while `waiting > 0`):
  - the right line at x 1744 (EMPTY draws it too);
  - a 112 px disc at (1776, 128): CARD fill, a 2 px RIM rim;
  - v5's bell outline, 3.5 px INK, baked on first use as the strokes are;
  - the badge: a 48 px WAIT disc at (1852, 112) with the count in `mx_bd_28`, black, centred;
  - the dots at `y 352 + i·36`, by decision 9: at most 4, the current page and its neighbours, with M1's rings;
  - hit `BELL` (1746, 0, 174, 320).

  With `waiting == 0` everything is M2's.
- **The toast** (`screen.toast` set; OVERVIEW, EMPTY, AGENT, TALK):
  - a box at (960, 332), 760 x 124, radius 28: CARD fill, 3 px WAIT border;
  - a 96 px black box at (974, 346) with the pet (`POD_SCENE_ASK`);
  - the name in `mx_sb_34` INK at (1090, 348), w 380;
  - the chip at (1478, 350), h 46: a 12 px WAIT disc and "Needs you" in `mx_sb_26` WAIT on NEEDS_FILL;
  - the question's first line in `mx_rg_30` DIM at (1090, 400), w 610, with an ellipsis;
  - hit `TOAST` (960, 332, 760, 124) first, except on TALK, which adds none ("a tap there sends").
- **Reply's Talk** (`talk->reply[0]`): the quoted line "↳ " plus the quote, in `mx_rg_30` REST at (420, 100), w 1300,
  one line with an ellipsis. The hits are unchanged.
- **A cell that needs you** (decision 11): `draw_cell` adds `MAX_HIT_NEED_CELL` with `screen->cell_need[i]->id` when
  it is set, else M2's `MAX_HIT_CELL` with the agent. Same rectangle, same order, same pixels.

- [ ] **Step 1: Write the failing tests.**
  - `test_bell_column`: OVERVIEW, `waiting` 2, 2 pages. The disc, the badge and the "2" runs; the dots at y 352 and
    388; hit `BELL`; the band still 272..1744.
  - `test_no_bell_when_none_waits` (Review Focus 5): `waiting` 0 at 1-11 pages. No run at x ≥ 1746 above y 320 but
    M2's; the dots and hits are as in `test_page_dots`.
  - `test_bell_on_empty`: EMPTY with `waiting` 1 has the bell and its hit.
  - `test_bell_many_pages` (decision 9): 11 pages, the current page 6. Four dots, all inside y 340..480.
  - `test_toast_over_overview`: the box, name, chip and question runs; `hits.hit[0]` is TOAST with the row id; `n <=
    MAX_VIEW_HITS`.
  - `test_toast_over_page`, and `test_toast_over_talk_has_no_hit`.
  - `test_toast_long_texts_stay_in_the_box`.
  - `test_reply_talk_quote`: the "↳ …" run at (420, 100), w ≤ 1300, and the same CLOSE and SEND hits. No quote
    without a reply.
  - `test_overview_run_budget_with_bell_and_toast`.
  - `test_needing_cell_hit` (decision 11): `test_overview_cells`' page with `cell_need[0]` a held row "w1" and
    `cell_need[1]` NULL (asking by its stored question alone). Hit 0 is `NEED_CELL` with "w1"; hits 1 and 2 are
    `CELL` with "rate-limiter" and "auth-refactor"; the rectangles and the band are M2's, and the runs equal the same
    screen's with no `cell_need`. `test_overview_cells` stays as it is (no `cell_need`: three `CELL` hits).
- [ ] **Step 2: Run** `run.sh`: FAIL. **Step 3: Implement.** **Step 4:** `run.sh` passes, and `golden.sh --check`
  gives 9 matches.
- [ ] **Step 5: Commit** `Max: the toast, the bell column, Reply's quoted line and a needing cell's hit (#4914)`.

### Task 12: The goldens

**Files:** Modify `test/max_render.c`, `test/golden.sh` and `test/golden.txt`.
**Depends on:** Tasks 9 and 11. **Effort:** high. **Commits:** red (the render and the list), then green (the
baseline).

- [ ] **Step 1:** In `max_render.c`, the new screens go through the feed (needs on, rows fed, `max_feed_card_tick`)
  exactly as the app would:
  - `card`: VOICE|CLARIFY, total 1;
  - `card-reply-alone`;
  - `card-answer-in`: a row with no act and where "Orca";
  - `card-kn`: total 3, page 2;
  - `card-sending`: Clarify marked;
  - `card-again`: Reply, then "Didn't catch that";
  - `card-not-sent`: a Clarify result not ok;
  - `card-reply-talk`: Reply, begun, listening, 7 s in;
  - `toast`: Overview, a finger down, C1 rings;
  - `bell`: Overview, `waiting` 2.

  Add them to `golden.sh`'s list and its header comment. A needing cell's tap (decision 11) opens the same `card`
  frame and changes no Overview pixel, so it has no screen of its own.
- [ ] **Step 2: Run** `bash test/golden.sh --check`. Expected: exit 1, with the 10 new screens differing (no
  baseline lines).
- [ ] **Step 3:** Look at each new `.ppm` in `test/out/golden/`. Compare it with its v5 frame and record what you saw
  in the task report. Then run `bash test/golden.sh --record`.
- [ ] **Step 4: Verify.** `--check` prints `golden: 19 screens match`. `git diff test/golden.txt` adds 10 lines and
  changes none of the 9 existing ones.
- [ ] **Step 5: Commit** `Max: goldens for the Needs you screens (#4914)`.

### Task 13: The app's wiring

**Files:** Modify `main/app/max_app.c` and `README.md`.
**Depends on:** Tasks 4, 5, 9 and 11. **Effort:** xhigh. **Commits:** one. There is no red test: `max_app.c` is not
host-built (the spec's "where the Max has an app-level harness"). CI's `max-firmware-build` and the PM's build check
it.

Where `test_pro_app.py`'s needs cases went:
- Ported as feed tests:
  - `rows_ring_beep_wake` → Task 7 `test_chime`;
  - `rows_resent_after_relink_are_quiet`, `text_asks_sent`, `text_cleaned`, `welcome_without_needs` → Task 6;
  - `clarify_perform`, `clarify_result_face`, `clarify_fast_answer` → Task 8.
- No Max counterpart: `button_sets_aside` and `button_starts_quiet` (the Max has no side button), `take_wakes_asleep`
  (its glass does not sleep).
- `pane_question_quiet`, `close_by_request`, `needs_turn_forgets_the_request` and `gate_reads_rows` are
  `pod_model.c`'s rules. The Max already runs them unchanged through `max_feed_question*` and
  `max_feed_why_not_talk` (M2's `test_why_not_talk`).

- [ ] **Step 1: The callbacks.**
  - `pro_app_needs`:
    - read `const bool muted = pro_settings_muted()` before the lock;
    - `rang = max_feed_needs(…)`, then `due = max_feed_chime(&s_feed, rang, muted, false, now)`;
    - `unlock_redraw`;
    - `if (due) audio_beep()`.
  - `pro_app_needs_text` calls `max_feed_needs_text`.
  - `pro_app_clarify_result` calls `max_feed_clarify_result`.
  - `pro_app_voice_result` calls `max_feed_voice_result` instead of `max_talk_result`.
  - `pro_app_summary`: rewrite `(void)tier;   // the beep and the toast are M3's` as `(void)tier;   // a finished
    turn gets no chime and no toast on the Max (M3 decision 13)`.
- [ ] **Step 2: The render task.**
  - After `pod_model_clock`, call `max_feed_card_tick`. Replace `max_talk_tick` with `max_feed_talk_tick`.
  - Take `n = max_feed_text_asks(…, ids)` under the lock. After the unlock, call `pro_cable_needs_text(ids[i])` for
    each.
  - The wait is the minimum of `next`, `max_feed_edge(…)` and `WAIT_MAX_MS`.
- [ ] **Step 3: The touch task.**
  - **DOWN:** under the lock, read `s_hits.kind` and `s_hits.letter_lines` with the hit. Set
    `contact.drag_ok = kind == MAX_SCREEN_CARD && hit kind NEED_OPEN`. Call `max_feed_touch(true)`. `page_drawn`
    becomes `kind == MAX_SCREEN_AGENT`.
  - **DRAG:** `max_feed_card_drag(row, first, y0 - ty, lines)`, then notify the render task.
  - **TAP:** nothing while `s_feed.dropped`, read under the lock; else `tap()`. Its new cases:
    - `NEED_OPEN`, `NEED_ASIDE` and `NEED_CLARIFY` go to `max_feed_card_act`. Its `out` is performed after the
      unlock:
      - `AGENT_OPEN`: `pro_cable_send_open(agent, row[0] ? row : NULL, swipe)`.
      - `CLARIFY`: as `pro_app.c:712-725`. The request is `"c-%08lx%08lx"` from two `esp_random()`. Lock,
        `max_feed_clarify`, unlock, `pro_cable_clarify(row, request)`. If that fails: lock,
        `max_feed_clarify_unsent`, unlock.
    - `NEED_REPLY`: `max_feed_reply(row, pro_voice_open(), now)` under the lock, copying `talk.agent` and
      `talk.reply`. On BEGIN, after the unlock: `pro_voice_begin(agent, reply)`, then lock,
      `max_feed_talk_begun(pro_voice_open())`, unlock.
    - `TOAST`: `max_feed_toast_open`. `BELL`: `max_feed_bell`.
    - `NEED_CELL` (decision 11): lock, `max_feed_cell_open(row, now)`, unlock, notify the render task. No
      `pro_cable_send_open`: the card's own taps open the app. `CELL` stays M2's `open_page`.
  - **NEXT/PREV:** `max_feed_card_turn` on a CARD contact, else M2's `swipe`.
  - **The lift** (`contact.down` goes from true to false): `max_feed_touch(false)`.
  - `start_talk` and `talk_tap` call `max_feed_talk_begun` and `max_feed_talk_tap`.
- [ ] **Step 4: `README.md`.** M3's behaviour in its feature list: the card, Reply, Clarify, the toast, the bell, the
  chime, and an Overview cell that needs you opening its card. Name the decisions a person would notice: the app's
  name with no age (8), at most 4 page dots by the bell (9), a Reply's failure on the card's line (10), the cell's tap
  (11), and no chime or toast for a finished turn (13).
- [ ] **Step 5: Verify.**
  - The Max's `run.sh` and `golden.sh --check` (19) pass.
  - `grep -n "audio_beep\|pro_cable_\|pro_voice_" main/app/max_app.c` lists no call between a `lock()` and its
    `unlock()`. Check each by reading.
  - The Max image is built by CI's `max-firmware-build` on the PR. Builders do not run `idf.py`.
- [ ] **Step 6: Commit** `Max: wire the Needs you card, toast, bell and chime (#4914)`.

## Verification

- **Host (the final head, and again after the rebase onto `main` once #4898 merges):**
  - From `devices/harness-max/firmware`: `bash test/run.sh` and `bash test/golden.sh --check` (`golden: 19 screens
    match`; the 9 earlier lines of `test/golden.txt` untouched).
  - From `devices/harness-pro/firmware`:
    - `bash test/run.sh` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/run.sh`;
    - `python3 test/test_tree_isolation.py`;
    - `bash test/golden.sh --check` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`. All
      screens match, with `golden.txt` and `golden-liberation.txt` untouched.
  - From `scripts/tests`: `CROSS_READ_SCAN_REQUIRED=1 python3 -m unittest -v
    test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max` and `python3 -m unittest
    test_ci_plan`.
  - `git diff --stat <base>...HEAD -- devices/harness-pro` names only `scripts/gen_fonts.py` and
    `scripts/gen_app_icons.py` (decision 8: no Pro source change).
- **PR CI.** `scripts/ci-plan.py` selects these for this branch's paths (checked for `max_feed.c`, `gen_fonts.py`,
  `gen_app_icons.py` and `ci-plan.py`):
  - `firmware-checks`;
  - `pro-firmware-build` and `pro-golden`;
  - `max-host-checks`, `max-firmware-build` (the Max image builds and fits `ota_0`) and `max-golden`;
  - `cli-typecheck` and `cli-tests` (the Pro sim bakes `gen_fonts.py`'s faces);
  - `cross-read-scan`.

  The one required check is `ci/required`.
- **The PM's builds.** The PM builds the Max image with `idf.py -B build -DPROJECT_VER=0.0.99-dev build` in
  `devices/harness-max/firmware` and records its size in the PR. The Pro image is unchanged: no Pro source file
  changes (decision 8).
- **Device.** None by the team. The PM flashes Diego's Max (card, Reply, Clarify, toast, bell, chime, a tap on an
  Overview cell that needs you) only with Diego's go.
- **End-to-end:** none. No end-to-end suite drives the Max, and the cable is unchanged.
- **What PR CI does not run:** none. The change touches no Desktop, VS Code extension, Harness Device on macOS, browser
  or OS workflow, and no CLI coverage-gate area.
- **Local gates:** `python3 scripts/local-checks.py --list` on this branch's paths prints `{}`: there are none.
