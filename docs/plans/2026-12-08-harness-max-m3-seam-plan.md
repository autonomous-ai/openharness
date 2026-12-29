# Harness Max M3 (a): the Pro card seam Implementation Plan

> **For agentic workers:** execute with docs/joining.md phase 3, task by task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Move the Pro's Needs you card state machine out of `app/pod_glue.c` into a pure `pod/pod_card.{h,c}` that the
Max can link, with no change in what the Pro does.

**Architecture:** `pod_card.c` works on `(pod_model_t *, pod_card_t *, guard, now)` and reports in a `pod_card_res_t`
what its owner applies: redraw, drop the contact under way, show an agent, run an effect. The Pro's `pod_glue.c` keeps
every `pod_ui_*` entry point as a thin wrapper that applies that result as it does today (`contact_drop`, `u->dirty`,
`pod_nav_follow`, `POD_A_FOLLOW`). Its touch geometry stays where it is. The card's text-ask queue moves from
`pod_ui_t` into `pod_card_t`, so a card owner needs no other state. Part (b)'s `max_feed.c` holds a `pod_card_t`
beside its `pod_model_t` and calls the same functions. It needs no `pod_nav_t` and no `pod_ui_t`, and links
`pod_card.c` with `pod_model.c` and `needs.c` alone.

**Tech Stack:** C11 (host clang or gcc, ESP-IDF 5.5.4 on the board), the bash test runners, Python 3
(`scripts/ci-plan.py` and its unittest).

**Spec:** `docs/plans/2026-12-08-harness-max-m3-design.md`: part (a), decisions 1 and 2. This plan covers part (a)
only, on branch `chore/4887-pro-card-seam`. Part (b) gets its own plan.

## Global Constraints

- "Part (a) ... a move with no behaviour change, merged first."
- The bar (decision 1): "Pro goldens unchanged, Pro host tests unchanged and passing, and the Pro image grows by at
  most 1 KB" (the PM builds IDF at the base and the head; more than 1 KB goes back to the PM).
- "Touch geometry (720 px hits, edges, `POD_BAR_H`) stays in `pod_glue.c`."
- `needs.h`: "the Pro's values and object code do not change".
- Tests: "the existing Pro suites are the guard (no test changes but new unit tests of `pod_card` itself, which may move
  or copy cases from `test_ph_glue.c` that do not need 720 px touches)". So cases are **copied**: every existing Pro
  test (`test_ph_glue.c`, which #4884 also edits, `test_needs.c`, `test_ph_need.c`, the existing `test_pod_*.c`,
  `test_pro_app.py`) stays byte-for-byte as on the base. The only new test file is `test_pod_card.c`.
- `pod_card.c` calls nothing in `pod_nav.c`, `pod_view.c`, `home/`, `pod_draw.c` or `app/`: only `pod_model.c` and
  `needs.c` (`pod_copy_str`, `pod_model_find`, `pod_model_need_who`, `pod_model_needs`, `pod_model_needs_on` and the
  `ht_need*` functions). It may include `pod/pod_nav.h` for its types (`pod_card_t`, `pod_action_t`, `pod_out_t`).
- Frame caps: `pod_card.c` and `pod_glue.c` 1 KB (`-Wframe-larger-than=1024`, the cable_link task's cap).
- No "harness-device" in a Pro `.c` or `.h` (`test/test_tree_isolation.py`). No UI copy changes.
- Builders do not build ESP-IDF images and flash nothing. The PM builds the Pro image (decision 1).
- Do not reformat code that #4884 changes (see Coordination).

## Review Focus

1. **Redraw parity.** Each wrapper must set `u->dirty` exactly where the old code did. A missing `res.redraw` leaves
   the glass stale until the next model change, and an extra one costs a redraw. The T2/T3 tests assert `R.redraw`
   in both directions: set by close, open, take and the Clarify calls, and not set by Reply's act or by the
   replace-page path of `pod_card_needs`.
2. **Contact drop parity.** `card_close`, `page_return` and `pod_ui_needs`' replace path dropped the finger. Without
   that drop, a lift on the new page acts as a tap. The T2/T3 tests assert `R.drop`. The glue's
   `row_replaced_cancels_contact` and `contact_across_page_return` cover the wiring.
3. **Two ways to show an agent.** The lift's pane open goes through `POD_A_FOLLOW`, with its `AGENT_OPEN` and
   `r.out` as the fallback. Reply's and Clarify's face goes through `pod_nav_follow`, with no effect. Mixing them up
   changes the stack and what the Mac does. T3's `card_act_open` asserts `R.face` and `R.out`. The glue's
   `tap_pane_row`, `reached_follows` and `clarify_ok_face` cover the wiring.
4. **The Max link.** A `pod_nav_*` call or a glue symbol in `pod_card.c` stops the Max from linking it. T5 links
   `pod_card.o` into `test_max_feed`, which links only the model and `needs.c`.
5. **Stack and size.** `pod_card_res_t` (about 140 B) is a local in `card_lift`, which is inlined into
   `pod_ui_touch`. That frame is 544 B today on host clang -O1. The 1 KB caps in `run.sh` and `test_pro_app.py`
   enforce the limit. Fill `res` in place and never return it by value: the image bar is the PM's build.

## File map

| File | Task | Change |
|---|---|---|
| `devices/harness-pro/firmware/main/pod/needs.h` | T1 | `#ifndef` around `HT_NEEDS_PITCH`, `HT_NEEDS_WINDOW`, `HT_NEEDS_WINDOW_LINE` |
| `devices/harness-pro/firmware/main/pod/pod_card.h` (new) | T2, T3 | the interface below |
| `devices/harness-pro/firmware/main/pod/pod_card.c` (new) | T2, T3 | the state machine, copied from `pod_glue.c` |
| `devices/harness-pro/firmware/main/pod/pod_nav.h` | T2 | `pod_card_t` only: gains `text_ask[2][16]`, `text_asks`; its comment |
| `devices/harness-pro/firmware/test/test_pod_card.c` (new) | T2, T3 | unit tests (`run.sh` picks up `test_pod_*.c` by its glob) |
| `devices/harness-pro/firmware/test/run.sh` | T2 | `pod_card.c` in `cable_task` (1 KB cap) |
| `devices/harness-pro/firmware/main/CMakeLists.txt` | T2 | `"pod/pod_card.c"` |
| `devices/harness-pro/firmware/main/app/pod_glue.c`, `pod_glue.h` | T4 | thin wrappers; `text_ask`, `text_asks` leave `pod_ui_t` |
| `devices/harness-max/firmware/main/CMakeLists.txt`, `test/run.sh`, `README.md` | T5 | build `pod_card.c` |
| `scripts/ci-plan.py` | T5 | `main/pod/pod_card.c`, `main/pod/pod_card.h` in `PR_READS["max"]` |

`test_pro_app.py`, `test_pro_voice_gate.py`, `pro_sim.sh`, `stress_pro_app.sh` and the Pro's `golden.sh` already
compile `main/pod/*.c` by glob, so they pick up `pod_card.c` with no change.

## Coordination with #4884 and #4859

- **#4884** (`fix/4860-4862-pro-ring-scope`, the Pro ring scope) changes these files:
  - `pod_nav.c`: `frame_list`, `list_of`, `pod_nav_follow_tab`, and the new `names` and `unplaced`.
  - `pod_nav.h`: only the comments of `pod_nav_list` and `pod_nav_follow`, around line 113.
  - `pod_model.{c,h}`: the new `pod_model_tab_names`, after `pod_model_find`.
  - `test_ph_glue.c`: one hunk in `clarify_button_or_gone_moves_nothing`, which replaces `feed_swarms(0)`.

  This plan moves none of those functions. It edits `pod_nav.h` only inside `pod_card_t`'s block (lines 27-36 on
  the base) and never edits `pod_nav.c`, `pod_model.*` or `test_ph_glue.c`.

  #4884 does change what `pod_nav_follow` and `POD_A_FOLLOW` open (`list_of`). The glue still calls both after T4,
  so the rebased branch keeps #4884's behaviour with no conflict. Its changed glue test exercises
  `pod_ui_clarify_result` after a swarms frame, which is the moved code: rerun `test_ph_glue` after the rebase.
- **#4859** (`fix/4829-needs-reply-every-app`) changes only `cli/` and `docs/`, no firmware. No conflict.
- The rebase onto both runs every check under Verification ▸ Host again. Its conflicts can only be in `pod_nav.h`, and
  only if #4884 moves the `pod_card_t` block.

## The interface (`pod/pod_card.h`)

```c
// The Needs you card's state machine, shared by the Pro (app/pod_glue.c) and Harness Max (app/max_feed.c). Pure C11:
// no drawing, no touch geometry, no nav stack, no I/O; every time is the caller's `now`. It works on the model's rows
// and texts and on the card (pod_card_t, pod_nav.h), and says in a pod_card_res_t what its owner applies. Links with
// pod_model.c and needs.c alone. The owner zeroes its pod_card_t (a closed card), clears c->clarify_shut at every DOWN
// and button press, calls pod_card_glass_moved when its glass moves by itself, and ends the Clarify's 80 s with
// ht_needs_tick on its clock.
#pragma once
#include "pod/pod_nav.h"   // pod_card_t, pod_action_t, pod_out_t

typedef struct {
    bool redraw;          // the glass changed where the model's revision does not show it
    bool drop;            // a contact under way reached what went: the rest of it is for nobody
    char face[ID_MAX];    // the agent whose screen to show, the card closed over it ("" none); per function below
    pod_out_t out;        // the effect to run (pod_card_act only; POD_FX_NONE none)
} pod_card_res_t;          // every function taking one clears it first
```

T2 declares these (each is the body of the `pod_glue.c` function named in the T4 table):

```c
ht_needs_guard_t pod_card_guard(const pod_model_t *, bool updating, bool voice, bool finger, bool touched,
                                uint32_t last_touch_ms, uint32_t now_ms);   // touched false: no quiet to wait out
void pod_card_glass_moved(pod_card_t *);                                    // closed card: clarify_shut = false
void pod_card_close(pod_model_t *, pod_card_t *, uint32_t now_ms, pod_card_res_t *);
bool pod_card_open(pod_model_t *, pod_card_t *, const char *id, uint32_t now_ms, pod_card_res_t *); // false: row gone
bool pod_card_needs(pod_model_t *, pod_card_t *, const ht_need_t *rows, int count, int total, uint32_t now_ms,
                    pod_card_res_t *);                                       // true: a row rings
void pod_card_needs_on(pod_model_t *, pod_card_t *, bool needs, bool text, uint32_t now_ms, pod_card_res_t *);
bool pod_card_needs_text(pod_model_t *, const char *id, const char *text);  // true: redraw
bool pod_card_take(pod_model_t *, pod_card_t *, const ht_needs_guard_t *, uint32_t now_ms, pod_card_res_t *);
int pod_card_take_text_asks(pod_model_t *, pod_card_t *, uint32_t now_ms, char out[2][16]);
bool pod_card_aside(pod_model_t *, pod_card_t *, uint32_t now_ms, pod_card_res_t *); // false: none up, or dead time
void pod_card_link_down(pod_model_t *, pod_card_t *, uint32_t now_ms, pod_card_res_t *);
uint32_t pod_card_edge(const pod_model_t *, const pod_card_t *, const ht_needs_guard_t *, uint32_t now_ms,
                       uint32_t edge);                                        // min(edge, the card's next edge)
bool pod_card_turn(pod_model_t *, pod_card_t *, int delta, uint32_t now_ms, pod_card_res_t *); // false: past an end
const ht_need_t *pod_card_hit_page(const pod_model_t *, const char *hit_id); // NULL: another page is up now
```

T3 adds these:

```c
// The card's own action at a lift (after the owner's geometry: the hit under the finger, no drag). False: a hit drawn
// before or after the Reply's scene (POD_A_TALK while none records, or another action while one does), nothing done.
// True: the glass may change. NEED_ASIDE closes. NEED_OPEN: a pane row of an agent the model holds closes, res->face
// names it (the owner opens its screen with its effect) and res->out is AGENT_OPEN(agent, "") for when that open
// emits none; any other page: res->out = AGENT_OPEN(page agent, row id). NEED_REPLY: VOICE_BEGIN(agent, row) and
// the Reply records. NEED_CLARIFY: CLARIFY(agent, row); pod_card_clarify starts the send. TALK: VOICE_END(reply
// agent, ""), once.
bool pod_card_act(pod_model_t *, pod_card_t *, pod_action_t, const char *hit_id, uint32_t now_ms, pod_card_res_t *);
bool pod_card_reply_reached(pod_model_t *, pod_card_t *, const char *agent_id, uint32_t now_ms, pod_card_res_t *);
void pod_card_reply_over(pod_model_t *, pod_card_t *, const char *error, uint32_t now_ms, pod_card_res_t *);
bool pod_card_clarify(pod_model_t *, pod_card_t *, const char *row, const char *agent, const char *request,
                      uint32_t now_ms, pod_card_res_t *);
void pod_card_clarify_unsent(pod_model_t *, pod_card_t *, const char *row, const char *request, pod_card_res_t *);
void pod_card_clarify_result(pod_model_t *, pod_card_t *, const char *id, const char *request, bool ok,
                             const char *message, uint32_t now_ms, pod_card_res_t *);
// reply_reached and clarify_result: res->face is the agent whose screen to show (the Pro: pod_nav_follow, no effect).
```

Each function's doc comment keeps the wording of the `pod_glue.h` comment it comes from. Write `the owner` where that
comment says `the Pro`.

---

### Task 1: `needs.h`'s letter geometry can be set by the build

**Files:** Modify `devices/harness-pro/firmware/main/pod/needs.h`.
**Depends on:** none. **Effort:** `medium`. **Commits:** one. This changes no behaviour: the spec allows no new test
outside `pod_card`, and part (b) pins the Max's values in its own tests.

- [ ] **Step 1: Show that an override fails today.** Run this from the repository root:
  `cc -std=c11 -Wall -Wextra -Werror -DHT_NEEDS_PITCH=60 -DHT_NEEDS_WINDOW=420 -DHT_NEEDS_WINDOW_LINE=360 -Idevices/harness-pro/firmware/main -c -o /dev/null devices/harness-pro/firmware/main/pod/needs.c`.
  Expected: an error, `'HT_NEEDS_PITCH' macro redefined`. Also build `main/pod/needs.c`, `main/pod/home/ph_need.c`
  and `main/pod/home/ph_need_text.c` with `test/run.sh`'s `cflags` but no `-g`, and keep the objects in your
  scratchpad.
- [ ] **Step 2: Wrap each `#define`.** Wrap each of the three in `#ifndef NAME` … `#endif`, with the same values and
  comments. Add one comment line: a build that sets them sets them for every file it compiles, so that `needs.c`'s
  `ht_needs_scroll_end` and the view agree.
- [ ] **Step 3: Verify.**
  - Run Step 1's override command again: it compiles.
  - Build the three objects again the same way. `cmp` shows each byte-identical to Step 1's (no `-g`, so the shifted
    header lines do not count). Record that in the task report.
  - Run `bash devices/harness-pro/firmware/test/run.sh`: it passes.
- [ ] **Step 4: Commit** `Pro: needs.h's letter geometry can be set by the build (#4887)`.

### Task 2: `pod_card` core, copied from the glue and tested on a model alone

**Files:**
- Create `devices/harness-pro/firmware/main/pod/pod_card.h` and `pod_card.c`.
- Create `devices/harness-pro/firmware/test/test_pod_card.c`.
- Modify `devices/harness-pro/firmware/main/pod/pod_nav.h`, only `pod_card_t`.
- Modify `devices/harness-pro/firmware/test/run.sh`.
- Modify `devices/harness-pro/firmware/main/CMakeLists.txt`.

**Depends on:** none. **Effort:** `high`. **Commits:** red (the test), then green.

**Interfaces:** produces the T2 declarations above and `pod_card_res_t`. In `pod_card_t`, add
`char text_ask[2][16];` and `uint8_t text_asks;` (comment: the whole texts to ask of the daemon,
`pod_card_take_text_asks`). Its comment "The glue owns it; the nav only keeps it." becomes "Its owner (the Pro's glue,
the Max's feed) holds it and `pod_card.c` runs it; the nav only keeps it."

- [ ] **Step 1: Write the failing test** `test/test_pod_card.c`, in `test_pod_model.c`'s style (a `CHECK` macro
  counting checks, `printf("Pod card: PASS (%d checks)\n", checks)`).
  - **Fixture.** `static pod_model_t M; static pod_card_t C; static pod_card_res_t R;`
  - `fresh()`: `pod_model_reset`; agents a1 Alpha/claude, a2 Beta/codex, a3 Gamma/gemini, a4 Delta/claude
    (`pod_model_agent`, then `pod_model_agents_end`); `M.linked = true`; `pod_model_needs_on(&M, true, true)`;
    `memset(&C, 0, sizeof C)`.
  - `need_()`, plus `C1` (c1, a2, card, VOICE|CLARIFY, take), `C2` (c2, a3, card, VOICE, no take) and `C3` (c3, a4,
    card, VOICE, take), as in `test_ph_glue.c`.
  - Helpers: `feed(n, rows, t)` is `pod_card_needs(&M, &C, rows, n, n, t, &R)`; `take(t)` uses
    `pod_card_guard(&M, false, false, false, false, 0, t)`; also `page_id()`, `asks(t)`, `no_slots()`, `held_text()`.

  The cases (each copied from the `test_ph_glue.c` case named in brackets, without nav or touch):
  - `card_guard`: `pod_card_guard(&M, true, true, true, false, 0, 5000)` gives `connected`, `updating`, `voice`,
    `finger` and `last_touch == 5000 - HT_NEEDS_QUIET_MS`. Touched at 1234, `last_touch == 1234`. With
    `M.linked = false`, `!connected`.
  - `card_take` (`take_and_guards`):
    - C1 is fed at 1500 with the last touch at 1000. Take at 2999: false. At 3000: true, `C.up`, `R.redraw`, page
      c1 OPENED, `by_itself`. At 3100: false.
    - Each of `updating`, `voice` and `finger` holds the take.
    - `C.clarify_shut = true` on a closed card is false after a take.
  - `card_aside_and_close` (`aside_resets_scroll`): after the take at 1000, set `row[0].scroll = 92`.
    `pod_card_aside(…, 1699)` is false, with `C.up` and `!R.redraw`. At 1700 it is true, with `!C.up`, `R.redraw`,
    `R.drop`, `row[0].scroll == 0` and the row ASIDE. At 2000 it is false.
  - `card_needs_rows` (`row_gone_closes`, `row_replaced_cancels_contact`):
    - Up on c1 of {C1, C3}. The same rows fed again: `!R.drop`.
    - {C3} alone: `C.up`, page c3, `R.drop` and `!R.redraw`.
    - {C2}: `!C.up`, `R.drop` and `R.redraw`.
  - `card_needs_under_reply`: `C.up` and `C.replying = true`; feed 0 rows: `C.up` with `!R.drop`.
  - `card_needs_shuts_clarify`: up on c1, then `ht_needs_send(&M.needs, "c1", HT_NEED_CLARIFY, "c-1", 1500)`.
    Feed 0 rows: `!C.up && C.clarify_shut`.
  - `card_needs_on` (`needs_off`): copy every assertion, with `pod_card_needs_on` and `pod_card_take_text_asks`.
    Off also gives `R.redraw` while up.
  - `card_text_asks` (`text_asks`): copy every assertion. `pod_card_needs_text` is true for c1 and false for "zz".
  - `card_link_down` (`link_down_forgets_rows`): set `C.replying = C.reply_sending = true` and
    `C.clarify_request = "c-1"` first. Afterwards: `!C.up`, `!C.replying`, `!C.reply_sending`,
    `!C.clarify_request[0]`, `M.needs.count == 0`, `no_slots()`, `asks(1000) == 0`, `asks(5000) == 0`, `R.drop` and
    `R.redraw`.
  - `card_open` (`notices_row_opens_page`): `pod_card_open(c2)` is true, with `C.up`, page c2, `!by_itself` and
    `R.redraw`. Set it aside, feed {C2}, then `pod_card_open("c1")` is false, with `!C.up` and `!R.redraw`.
  - `card_edge` (`wake_edges`), with the touched guard at 8500 and `edge = 1000` passed in:
    - With rows {C1, C2} and no card: 500 at 10000.
    - After the take at 10500: 400 at 10800 (the dead time) and 200 at 11300 (the text retry).
    - Both texts landed: 1000 at 11300.
    - `ht_needs_send(c1, CLARIFY)` at 12000: 500 at 91500.
  - `card_turn` (`swipe_turns`), up on {C1, C3}:
    - `pod_card_turn(+1)` is true, page c3, `R.redraw`. Neither text slot holds c1 now: past the last page there is
      no next page to hold.
    - Again `+1` is false, with `!R.redraw`. Then `-1` gives c1.
  - `card_hit_page`: with c1 up, `pod_card_hit_page(&M, "c1") == ht_needs_page(&M.needs)`, and "c3" gives NULL.
    With no rows, NULL.
  - `card_glass_moved`: `C.up` with `clarify_shut` stays set; `!C.up` clears it.
- [ ] **Step 2: Run it to see it fail.** Run `bash devices/harness-pro/firmware/test/run.sh`. Expected: it fails
  compiling `test_pod_card.c` (`'pod/pod_card.h' file not found`). Commit the test alone:
  `Pro card seam: unit tests of the Needs you card's state machine (red, #4887)`.
- [ ] **Step 3: Implement** `pod_card.h` (the T2 interface) and `pod_card.c`.
  - Copy the bodies from `pod_glue.c` (`needs_guard`, `glass_moved`, `text_wanted`, `text_asks_add`, `texts_sync`,
    `card_close`, `card_open`, `pod_ui_needs`, `pod_ui_needs_on`, `pod_ui_needs_text`, `pod_ui_needs_take`,
    `pod_ui_take_text_asks`, `pod_ui_card_aside`, the link-down block of `pod_ui_link`, `sooner`, `needs_edge`,
    `hit_page`, and the page turn in `card_lift`). Swap `u->model` for `m`, `u->nav.card` for `c` and
    `u->text_ask(s)` for `c->text_ask(s)`.
  - Swap the side effects: `contact_drop(u)` → `res->drop = true`, `u->dirty = true` → `res->redraw = true`, and
    `glass_moved(u)` → `pod_card_glass_moved(c)`.
  - Keep each statement in its order. `pod_glue.c` is not touched in this task.
  - `pod/pod_nav.h` gets the two `pod_card_t` fields.
  - `test/run.sh`: `cable_task=("$pod/pod_model.c" "$pod/pod_nav.c" "$pod/needs.c" "$pod/pod_card.c")`, and the
    comment above it names the card.
  - `main/CMakeLists.txt`: `"pod/pod_card.c"` before `"pod/pod_draw.c"`. Until T4 nothing calls it, so the linker
    keeps none of it.
- [ ] **Step 4: Run** `bash devices/harness-pro/firmware/test/run.sh`. Expected: it passes, printing
  `Pod card: PASS (N checks)`, and `pod_card.c` compiles under the 1 KB cap. Also run
  `python3 devices/harness-pro/firmware/test/test_tree_isolation.py`.
- [ ] **Step 5: Commit** `Pro card seam: the Needs you card's state machine in pod/pod_card.c (#4887)`.

### Task 3: Reply, Clarify and the lift's actions in `pod_card`

**Files:** Modify `devices/harness-pro/firmware/main/pod/pod_card.h`, `pod_card.c` and
`devices/harness-pro/firmware/test/test_pod_card.c`.
**Depends on:** T2. **Effort:** `high`. **Commits:** red, then green.

**Interfaces:** consumes T2's interface. Produces the T3 declarations above. `page_return` and `card_face` become
statics of `pod_card.c`; `card_face` copies the agent's id into `res->face` after the close.

- [ ] **Step 1: Write the failing tests** in `test_pod_card.c`, each copied from the case named in brackets. `REQ`
  is `"c-0000000100000001"` and `REQ2` is `"c-0000000100000002"`.
  - `card_act_scene`: with `!C.replying`, `pod_card_act(POD_A_TALK)` is false and `R.out.fx == POD_FX_NONE`. With
    `C.replying`, `POD_A_NEED_ASIDE` is false and `C.up` stays.
  - `card_act_reply` (`reply_tap`), with c1 up:
    - `act(NEED_REPLY, "c1", 2050)` is true, with `R.out` `{VOICE_BEGIN, "a2", "c1"}`, `C.replying`,
      `!C.reply_sending`, `C.reply_ms == 2050`, and `reply_row`, `reply_agent`, `reply_name` and `reply_engine` of
      c1, a2, Beta and codex. `M.needs.sending` is c1 with kind VOICE, and `!R.redraw`.
    - `act(TALK, "", 3050)` gives `{VOICE_END, "a2", ""}`, `C.reply_sending` and `reply_ms == 3050`. Again: true
      with `POD_FX_NONE`.
  - `card_act_dimmed` (`dim_presses_nothing`): each of these gives true with `POD_FX_NONE` and `!C.replying`:
    `M.linked = false` then REPLY; a Clarify send out, then REPLY and CLARIFY; REPLY with hit id "c3" while the page
    is c1.
  - `card_act_clarify` (`clarify_tap`): `{CLARIFY, "a2", "c1"}`, with `!M.needs.sending[0]` and `!C.replying`. On
    C3's page (no CLARIFY act): NONE.
  - `card_act_open` (`tap_pane_row`):
    - A pane row p1 of a3: true, `!C.up`, `R.face` a3, `R.out` `{AGENT_OPEN, "a3", ""}`, and `R.drop` and
      `R.redraw`.
    - A pane row p2 of zz: `{AGENT_OPEN, "zz", "p2"}`, `R.face` empty, and `C.up`.
    - A card row c1 of a2: `{AGENT_OPEN, "a2", "c1"}`, `R.face` empty, and `C.up`.
  - `card_act_aside`: NEED_ASIDE gives `!C.up`, `R.drop`, `R.redraw` and NONE.
  - `card_reply_reached` (`reached_follows`):
    - a2 held: true, with `!C.replying`, `!C.up`, `R.face` a2 and `!M.needs.sending[0]`. Again: false.
    - zz with C3 next, with the row present and with it gone: `C.up`, page c3, `by_itself`, `opened_ms == 3000`,
      `R.face` empty and `R.drop`.
    - zz alone: `!C.up`.
  - `card_reply_over` (`unheard_again`, `cancel_back`, `row_gone_under_reply`):
    - `"Didn't catch that"`: back on c1, `M.needs.again` is c1, and `!sending[0]`.
    - `"Didn't catch that."` sets no again; NULL also comes back.
    - NULL with none out: nothing changes.
    - Rows {} fed under the Reply, then `"Voice failed"`: `!C.up`. With {C3} fed instead, then NULL: `!C.up`.
  - `card_clarify` (`clarify_sending`):
    - `pod_card_clarify(c1, a2, REQ, 2060)` is true, with sending c1, kind CLARIFY and request REQ;
      `C.clarify_request` REQ, `clarify_agent` a2, `clarify_ms == 2060`, `!clarify_shut` and `R.redraw`.
    - With REQ2 next: false. After a turn to c3: false, with nothing sent.
  - `card_clarify_unsent`: REQ gives `!C.clarify_request[0]`, `!M.needs.sending[0]`, `!M.needs.line_id[0]` and
    `R.redraw`. REQ2 changes nothing.
  - `card_clarify_result` (`clarify_ok_face`, `clarify_failed_line`). Copy every sub-case. "A touch since the row
    went" becomes `C.clarify_shut = false` before the result.
    - ok, within 80 s and here: `R.face` a2 and `!C.up`.
    - Late, on another page, or not its request: `R.face` empty, and the rest as the glue case.
    - zz with and without a next page: page c3 by itself, or `!C.up`.
    - Not ok with "Codex is busy.": `C.up`, `line_id` c1 and `R.redraw`. NULL: "Not sent. Try again.".
- [ ] **Step 2: Run** `bash devices/harness-pro/firmware/test/run.sh`. Expected: it fails compiling
  `test_pod_card.c` (implicit declaration of `pod_card_act`). Commit:
  `Pro card seam: tests of the card's Reply, Clarify and lift actions (red, #4887)`.
- [ ] **Step 3: Implement.**
  - Copy `page_return`, `card_face`, `pod_ui_reply_reached`, `pod_ui_reply_over`, `pod_ui_clarify`,
    `pod_ui_clarify_unsent`, `pod_ui_clarify_result` and the part of `card_lift` from the `c->replying` check to the
    end of its switch, with T2's substitutions.
  - In NEED_OPEN, `card_close` + `pod_nav_act(POD_A_FOLLOW)` becomes close + `res->face` + the fallback `res->out`.
  - Keep a static `out_of` in `pod_card.c`; the glue keeps its own for `head_open`.
  - Keep `reply_over`'s `again` after `page_return`, and `clarify_result`'s `mine`/`here` reads before
    `ht_needs_result`.
- [ ] **Step 4: Run** `bash devices/harness-pro/firmware/test/run.sh`. Expected: it passes.
- [ ] **Step 5: Commit** `Pro card seam: Reply, Clarify and the lift's actions in pod_card.c (#4887)`.

### Task 4: `pod_glue.c` drives the card through `pod_card.c`

**Files:** Modify `devices/harness-pro/firmware/main/app/pod_glue.c` and `pod_glue.h`.
**Depends on:** T3. **Effort:** `high`. **Commits:** one. This task is the pure move: it adds no behaviour, the
existing Pro suites are its test, and it changes no test file.

**Interfaces:** consumes all of `pod/pod_card.h`.

Add one static in the glue: `card_apply(u, r)` does `if (r->drop) contact_drop(u); if (r->redraw) u->dirty = true;`.
The glue's statics that still have callers keep their names as thin wrappers, so their callers' lines do not change.

| `pod_glue.c` on the base | After T4 |
|---|---|
| `needs_guard(u, now)` | `pod_card_guard(&u->model, u->ota, pod_ui_talking(u), u->down, u->touched, u->last_touch_ms, now_ms)` |
| `glass_moved(u)` | `pod_card_glass_moved(&u->nav.card)` |
| `card_close`, `card_open` | `pod_card_close` / `pod_card_open` + `card_apply` |
| `hit_page(u)` (`card_drag`) | `pod_card_hit_page(&u->model, u->hit.id)` |
| `needs_edge(u, now, edge)` | `pod_card_edge` with `needs_guard(u, now_ms)` |
| the link-down block of `pod_ui_link` (forget the rows and texts, end the Reply and Clarify, close) | `pod_card_link_down(&u->model, &u->nav.card, u->model.clock_ms, &r)` + `card_apply`; the toast and notice line after it stays |
| `card_lift`'s page turn | `pod_card_turn` + `card_apply`; `*changed` only when it turned |
| `card_lift` from the `c->replying` check to its switch's end | `if (!pod_card_act(…, u->hit.action, u->hit.id, now_ms, &r)) return none; *changed = true; card_apply(u, &r);` then, when `r.face[0]`, `pod_nav_act(POD_A_FOLLOW, index of pod_model_find(&u->model, r.face))` returning its result, or `r.out` when its fx is NONE; otherwise `r.out` |
| `pod_ui_needs`, `_needs_on`, `_needs_take`, `_card_aside`, `_reply_over`, `_clarify`, `_clarify_unsent` | the `pod_card_*` call + `card_apply` |
| `pod_ui_reply_reached`, `pod_ui_clarify_result` | the same, then `if (r.face[0]) pod_nav_follow(&u->nav, &u->model, r.face, now_ms)` |
| `pod_ui_needs_text`, `pod_ui_take_text_asks` | `pod_card_needs_text` (true: `u->dirty`), `pod_card_take_text_asks` |
| `text_wanted`, `text_asks_add`, `texts_sync`, `page_return`, `card_face`, `sooner` | deleted |
| `pod_ui_t.text_ask`, `text_asks` (`pod_glue.h`) | deleted; the card holds them |

- [ ] **Step 1: Rewire** as in the table. Touch geometry stays in the glue: `card_down`, `card_drag`, `card_lift`'s
  edge, swipe and hit checks, `swiped`, `inside` and `head_open`, as do the `clarify_shut = false` lines in
  `pod_ui_touch` and `pod_ui_navigated`. `pod_glue.h`'s Needs you comment gains one line: the card's rules are in
  `pod/pod_card.h`.
- [ ] **Step 2: Verify.**
  - Run `bash devices/harness-pro/firmware/test/run.sh` (includes `test_ph_glue`, `test_pro_app.py`, the voice gate
    and the Pro sim).
  - Run `python3 devices/harness-pro/firmware/test/test_tree_isolation.py`.
  - From `devices/harness-pro/firmware`, run `bash test/golden.sh --check` and
    `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`. Both print `golden: N screens match`.
  - Run `bash devices/harness-max/firmware/test/run.sh`: `pod_glue.h` is one of the Max's reads.
  - `git diff --stat <base>...HEAD -- devices/harness-pro/firmware/test` lists only `test_pod_card.c` and `run.sh`.
- [ ] **Step 3: Commit** `Pro card seam: pod_glue.c drives the card through pod_card.c (#4887)`.

### Task 5: the Max builds `pod_card.c`

**Files:**
- Modify `devices/harness-max/firmware/main/CMakeLists.txt`.
- Modify `devices/harness-max/firmware/test/run.sh`.
- Modify `devices/harness-max/firmware/README.md`.
- Modify `scripts/ci-plan.py`.

**Depends on:** T3, so the check covers the whole module. **Effort:** `medium`. **Commits:** red (the lists), then
green (`ci-plan.py`).

- [ ] **Step 1: Name the file in the Max's lists.**
  - `main/CMakeLists.txt`: `"${PRO_MAIN}/pod/pod_card.c"` before `"${PRO_MAIN}/pod/pod_draw.c"`. The header comment
    gains "its Needs you card".
  - `test/run.sh`, before the `test_max_feed` step:
    `cc "${cflags[@]}" -Wframe-larger-than=1024 -I"$pro/main" -I"$pro/main/pod" -c -o "$out/pod_card.o" "$pro/main/pod/pod_card.c"`.
    The comment explains the 1 KB cap: it is the Pro's cable-task cap, and the card runs on the Max's cable_link
    task too. Add `"$out/pod_card.o"` to `test_max_feed`'s link line, with the comment "linked with the Pod model and
    needs.c alone, all it may use; M3's card drives it".
  - `README.md`'s "compiled where they are" sentence names the Pro's Needs you card (`pod_card.c`).
- [ ] **Step 2: Run it to see it fail.** Run
  `cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -m unittest -v test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`.
  Expected: FAIL for `devices/harness-pro/firmware/main/pod/pod_card.c` and `pod_card.h`. Also run
  `bash devices/harness-max/firmware/test/run.sh`: it passes. Commit the Max files:
  `Max: build the Pro's pod_card.c (red, #4887)`.
- [ ] **Step 3: Implement.** In `scripts/ci-plan.py`'s `PR_READS["max"]` tuple, add `"main/pod/pod_card.c"` and
  `"main/pod/pod_card.h"` after `"main/pod/pets_codex.c"`.
- [ ] **Step 4: Run** Step 2's test: it passes. Then, in `scripts/tests`, run
  `CROSS_READ_SCAN_REQUIRED=1 python3 -c 'import unittest, test_ci_plan; unittest.main(module="test_ci_plan", argv=["x", "-v", *test_ci_plan.FullCheckoutTests.NAMES])'`
  and `python3 -m unittest test_ci_plan`. Both pass. From `devices/harness-max/firmware`, run
  `bash test/golden.sh --check`: `golden: 9 screens match`.
- [ ] **Step 5: Commit** `ci-plan: pod_card.c and pod_card.h select the Max jobs (#4887)`.

---

Longest chain: T2 → T3 → T4, and T2 → T3 → T5. T1 shares no file with the others. T4 and T5 share no file.

## Verification

- **Host (the final head, and again after the rebase onto #4884 and #4859):**
  - From `devices/harness-pro/firmware`: `bash test/run.sh`, `PRO_FONT=fonts/LiberationSans-Regular.ttf bash
    test/run.sh` (CI's font), `python3 test/test_tree_isolation.py`, `bash test/golden.sh --check` and
    `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`. Both goldens must report every screen
    matching, with `golden.txt` and `golden-liberation.txt` untouched.
  - From `devices/harness-max/firmware`: `bash test/run.sh` and `bash test/golden.sh --check` (9 screens match;
    `test/golden.txt` untouched).
  - From `scripts/tests`: the two `test_ci_plan` commands of T5 Step 4.
  - `git diff --stat origin/main...HEAD -- devices/harness-pro/firmware/test devices/harness-max/firmware/test` names
    only `test_pod_card.c`, the Pro's `run.sh` and the Max's `run.sh`.
- **Pro image size (decision 1), by the PM before (a) merges:**
  - The PM builds `harness_pro.bin` at the base `main` and at the final head, with `idf.py -B build
    -DPROJECT_VER=0.0.99-ci build` in `devices/harness-pro/firmware` (as `pro-firmware-build`), and compares the
    bytes. The PR's `pro-firmware-build` log prints the head's size (`harness_pro.bin: N bytes of …`).
  - Tolerance (PM 2026-12-08): the head's image may grow by at most 1 KB over the base; more goes back to the PM.
    Outcome (PM 2026-12-08): +2,816 B (base `1f12d73b8f` 4,325,872 B, head `04917a4e1e` 4,328,688 B), over the bar;
    the PM accepted it (`ota_0` keeps about 3.9 MB free; no trims).
  - The PR body records both sizes and both golden results.
- **PR CI** runs these suites, as selected by `scripts/ci-plan.py` for these paths: `firmware-checks` (the Pro's
  `run.sh` on Linux clang-18 with Liberation), `pro-firmware-build`, `pro-golden`, `max-host-checks`,
  `max-firmware-build` (the Max image still builds and fits `ota_0`), `max-golden`, `cli-typecheck` and `cli-tests`
  (the dial app eval's tier A builds the Pro sim from `pod/*.c` and drives Needs you cards through the glue), and
  `cross-read-scan`.
- **End-to-end:** none. The change has no behaviour of its own. The Pro sim in `cli-tests` and the glue replays in
  `test_pro_app.py` drive the moved code through the Pro's real entry points.
- **What PR CI does not run:** none of those areas is touched (no Desktop, VS Code extension, Harness Device on
  macOS, browser or OS workflow).
- **Local gates:** `python3 scripts/local-checks.py --list` on this branch's paths prints `{}`: there are none.
- **Device:** none. Nothing is flashed: the Pro image only has to match in size, and the Max gets no new behaviour.
