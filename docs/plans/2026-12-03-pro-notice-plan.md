# Harness Pro: Needs you cards — Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **devcrew phase 3**, task by task, each task test-first (a red
> commit, then the code commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the Harness Pro shows each Needs you card on a page of its own over whatever is on the glass, with ✕, `k/N`,
Reply and Clarify, a long card scrolled under the finger, and the cards as `asks` rows in Notices; the daemon repairs a
lost `needs` frame at `resync` and takes a Pro's tap on a card as no move.

**Architecture:** the daemon changes two lines of behaviour in `cableSession.ts`. The Pro says `needs: "v1"`, reads the
round's frames with the round's rules (`pro_cable.c`), and keeps the rows in the model (`pod_model.c`) through a copy of
the round's pure `needs.c/h` with the Pro's geometry; one who-asks function in the model feeds the face, tap-to-talk,
the voice gate, Notices and Home. The card screen's state sits beside the nav stack (`pod_nav_t.card`) and is drawn over
it (`ph_need.c`, `ph_need_text.c`), so `pod_render` and the goldens draw it without the glue; the glue
(`pod_glue.c`) owns take, touch, dead time and send outcomes, and `pro_app.c` turns them into cable sends, beeps and
wakes. No core change, no new process.

**Tech Stack:** TypeScript (vitest) in `cli/`; C11 firmware with host tests (`cc`, Python harnesses) and golden hashes in
`devices/harness-pro/firmware/`.

**Spec:** `docs/plans/2026-12-03-pro-notice-design.md` (approved by the PM, 2026-12-03, A1 to A4; the plan's questions decided by the PM
as Q1 to Q5). The mockup v3
(`devices/harness-pro/mockup/pro-notice/index.html` in the main checkout, gitignored) wins where the two differ. Read
both beside this plan.

**Base:** `feat/pro-notice` at `e84c06665a`; every line number below is of that head. `F` stands for
`devices/harness-pro/firmware`. **RUN** stands for `IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash $F/test/run.sh` (every Pro
host test; it reads only the SDK's cJSON).

## Global Constraints

- Hello: `needs: "v1"`, after `settings`, the last key. `welcome.features` `needs` → `CABLE_FEATURE_NEEDS = 1u << 4`,
  `needsText` → `CABLE_FEATURE_NEEDS_TEXT = 1u << 5`; a Pro with needs gets 13 names, under the 16 the firmware reads.
- `needs` row limits (cable.md section 2): 8 rows, `total` 0..999, `id` 1..15 B, `agentId` 1..47 B, `name` and `machine`
  ≤ 39 B, `engine` ≤ 11 B, `text` 1..239 B, `ageS` 0..86400, `kind` `card`|`wait`|`pane`, `act` letters `v`/`c` (others
  ignored), `where` ≤ 23 B. A row with a field missing or too long is dropped whole; a frame with no `items` array keeps
  the rows there are. `needs.text`: `id` 1..15 B, `text` 1..959 B. `clarify`: `requestId` 1..23 B, the round's form
  `"c-%08lx%08lx"` from `esp_random`. `clarify.result` `message` kept only under 120 B.
- Times: dead time **700 ms**, quiet **2000 ms**, Clarify **80 000 ms**, text retry **1000 ms**, notice pill as today
  (3 s).
- Geometry (720 × 720, mockup frame 1): name row y 24..80, `ph_sb_32`, centred in x 130..590, logo + 12 px gap; ✕ pill
  84 × 56 at x 612 y 24, fill `#2C2826`, rim `#47413C` 2 px, cross of two strokes (svg path 4..18 in 22 px, width 3.2,
  ink `#EFE7DE`); letter x 40 w 640 from y 100 (146 under the daemon's line), at most 428 px (382), radius 34, padding
  28 top/bottom 34 sides, text x 74..646 (572 px), `ph_rg_36` on **46 px**, window **372 px** (**326** under the line),
  `PH_LETTER` / `PH_LETTER_INK` (`#F4EEE3` / `#1F1A14`), offline `#D9D3C9` / `#6D665C`; fades **28 px**, linear, at the
  window's edges, the top once scrolled > 1 px, the bottom while > 1 px is left; the daemon's line y 100..146, `ph_sb_26`,
  `#EFE7DE`, centred, cut with `…`; `k/N` `ph_sb_26` `#8F8790` y 546..590 when `total` ≥ 2; buttons y 604, 84 × 290,
  `ph_sb_32`, Reply rim `#3EE05B` 3 px fill `#1D3320` green text at x 60 (alone at x 215), Clarify fill `#2C2826` rim
  `#47413C` 2 px at x 370, both mixed 40 % over the room's ground while a send is out or the link is down;
  `Answer in <where>` / `Tap to open` `ph_sb_32` `#8F8790` y 604..688 (Q3). Notices rows from y 120, 170 px
  apart (today's).
- A card's text, id, name and request id appear in no log line, on the Pro or in the daemon.
- Words, all existing (no new copy): `Reply`, `Again`, `Clarify`, `Sending`, `Answer in <where>`, `Tap to open`,
  `Not sent. Try again.`, `No answer. Check your computer.`, `asks`, `N new`, `Nothing new`. `Didn't catch that` is
  matched exactly (`strcmp`), as `ui_habitat.c:5670`.
- Reply and Clarify are never refused for a busy agent (#4725). The Reply's gate keeps only `Updating`,
  `Not connected` and `This computer is offline.` / `Link this computer in Harness.`.
- Stacks: `needs.c` and every new cable-task function build under the 1 KB frame cap (`run.sh` `cable_task`,
  `test_pro_app.py`'s 1 KB guard); views under 4 KB; row and text buffers are static. `sizeof(ht_needs_t) < 4096`.
- `test_tree_isolation.py`: the string `harness-device` appears in no non-`.md` file, comments included.
- No core change, no new process, service, datastore or setting. Nothing touches the round dial's firmware or frames.
- No task runs `idf.py`, a flash, `esptool`, a serial port or any `harness` command, and none lists processes (`ps`,
  `pgrep`, `lsof`, `top`). The image is built by CI's `pro-firmware-build` and by the PM. Ask the PM before a big suite
  if a dial eval or e2e runs on the Mac.
- Platforms: the CLI on macOS, Linux, Windows; the Pro's host tests on macOS and Linux; the Harness Pro (ESP32-P4).

## Review Focus

1. **A `needs` frame that moves or removes the page's row while a finger drags the letter.** A moved row keeps the drag
   on its own row; a removed one ends the contact: no other row scrolls, the lift is no tap. Test in T15.
2. **The card's Reply against the voice checks written for Talk.** `pro_app_tick`'s R11 check and its orphan check
   (`pro_app.c:858-864`) know only `pod_ui_talking`; neither may end a card's recording or its send, and a list that
   drops the row under it closes nothing. Tests in T16 and T18.
3. **A card text of letters with marks and words longer than the window.** No line holds half a letter or more than
   127 B, a 300 B URL breaks by width, a text past 48 lines keeps 48. Test in T12.
4. **A keepalive welcome, and a welcome without `needsText`, while a text ask or a Clarify waits.** `session_up`'s
   early return (`pro_cable.c:911`) still tells the app; without `needs` the rows, texts and screen go, without
   `needsText` the slots go and no ask follows. Tests in T7 and T14.
5. **The worst `needs` frame the daemon sends** (8 rows, every field at its limit in three-byte letters, about 7.9 KB)
   against the cable's JSON guard (512 tokens, depth 12): all 8 rows land whole. Test in T7.

## Tasks at a glance

| Task | What | Depends on | Effort |
|---|---|---|---|
| T1 | Daemon: `resync` sends `needs`; `agent.open` with `id` is no move | — | high |
| T2 | Docs: `cable.md`, `port-inventory.md` | — | medium |
| T3 | Fonts: the 19 marks of A3 on three faces | — | medium |
| T4 | `pod_fade`: a fade run | — | high |
| T5 | `needs.c/h` copied with the Pro's geometry | — | high |
| T6 | `ph_talk_scene`: the listening scene for any name and engine | — | medium |
| T7 | Cable in: hello, features, `needs`, `needs.text`, `clarify.result` | T5 | high |
| T8 | Model: the rows and who asks | T5 | high |
| T9 | Nav: the card screen's state and actions | — | medium |
| T10 | Cable out: `agent.open.id`, `clarify`, `needs.text`, `voice.begin.replyId` | T7, T9 | high |
| T11 | Views: Notices rows, the asking face, Home's lines | T8, T9 | high |
| T12 | Views: the letter (layout, clip, fades) | T4, T5 | high |
| T13 | Views: the card page | T6, T8, T9, T12 | high |
| T14 | Glue: rows, take and its guards, set aside, texts, the screen over the stack | T8, T9 | high |
| T15 | Glue: touch on the card screen, a Notices row opens its page | T11, T13, T14 | high |
| T16 | Glue: Reply and Clarify outcomes | T15 | high |
| T17 | App: rows in, beeps and wakes, text asks out, pane questions, the gate's who-asks | T7, T10, T14 | high |
| T18 | App: Reply and Clarify, the side button | T16, T17 | xhigh |
| T19 | Goldens and the numbers | T3, T11, T13 | high |

Longest chain: T5 → T12 → T13 → T15 → T16 → T18 (6 tasks); T5 → T8 → T14 → T15 → T16 → T18 is as long.

Shared files (devcrew runs these one after another): `pod_glue.c/h`, `test_ph_glue.c` (T14, T15, T16); `pro_app.c`,
`test_pro_app.py`, `stress_pro_app.c` (T10, T17, T18); `test_pro_voice_gate.py` (T10, T18); `pro_cable.c/h`,
`test_pro_cable.c` (T7, T10); `ph.h` (T6, T12, T13); `test_ph_need.c` (T12, T13); `run.sh` (T5, T12);
`main/CMakeLists.txt` (T5, T12, T13); `golden.txt`, `golden-liberation.txt` (T3 only if a hash moved, T19).

The image links again only once T17 and T18 define the `pro_app_*` functions T7's cable calls; nobody builds it before
Verification, and every host test passes at every task (`test_pro_cable.c`, `test_pro_app.py` and
`test_pro_voice_gate.py` stub across the gap).

---

### Task T1: the daemon (`cli/src/cable/cableSession.ts`)

**Red test:** the rewritten `:8005` test and the resync test (below). **Depends on:** none. **Effort:** high.
**Files:** Modify `cli/src/cable/cableSession.ts:1884` (`moved`), `:3574-3582` (`resync`); Test
`cli/src/cable/cableSession.spec.ts` (`:7660` "the list", `:8005`, `:8051` "old and new"); Modify `cli/AGENTS.md:81`
(the devices row's "its `agent.open` of an agent it holds is its move").
**Test command:** `cd cli && npx vitest run src/cable/cableSession.spec.ts && npm run typecheck`.

- [ ] **Step 1: Write the failing tests.**
  - `:8005` becomes "a Pro's agent.open with a row id is a tap: it moves no focus record": the open of `a2` without id
    records `a2`, the open of `h3` with `id: '0a1b2c3d'` records nothing: `recorded` is `['a2']`, `focusRecorded()` is
    `'a2'` after both, `opened(host)` unchanged (`[['a2', undefined], ['h3', undefined, '0a1b2c3d']]`).
  - New, beside it: "a round dial's agent.open, with and without id, moves no focus record" (the describe's `ROUND`
    hello, `desk({ turned })`): `focusRecorded()` before equals after both opens, `turned` never called. Green before and
    after: the guard the PM asked for.
  - New in "the list" (`:7660`): "a Pro's resync sends its rows again, a ring not twice": a Pro hello with
    `needs: 'v1'` (`{ ...POD, needs: 'v1' }`), one ringing row, `tick()`, `clear(port)`, `port.say({ t: 'resync' })`,
    `settled()`: one `needs` frame, the same ids, texts and `take`, no `ring`; a second `resync` within 2 s sends none.
  - "old and new" gains "a Pro with needs on a new host is sent the rows, and at its resync the rows again":
    `expect(await day({ ...POD, needs: 'v1' })).toEqual(NEW_PRO)`. Write `NEW_PRO` from the run, then check it by hand
    against three rules: no `question` frame and no drawer row of the card or the wait (the pane's stay), and after the
    back port's `resync` a `needs` frame equal to the one before it. If the run shows a card's or a wait's `question`
    frame to the Pro, stop and report to the PM: the spec says none.
- [ ] **Step 2:** run (FAIL: `recorded` is `['a2', 'h3']`; no `needs` frame after `resync`). Commit the red tests.
- [ ] **Step 3:** `moved` gains `&& !row.length` (pickApp, the open and `focusAgent` unchanged); `resync()` ends with
  `await this.syncNeeds(true)` after `replaceNotifications()`. `cli/AGENTS.md:81`: a Pro's `agent.open` without a row
  `id` is its move, with one a tap, and its `resync` is answered with the `needs` frame too.
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T2: the docs (`cable.md`, `port-inventory.md`)

**Red test:** none (docs only; one commit). **Depends on:** none. **Effort:** medium.
**Files:** Modify `devices/harness-pro/docs/cable.md:9,36-38,52,59,61,68,101-102,170,283`,
`devices/harness-pro/docs/port-inventory.md` (one row).

- [ ] **Step 1:** `cable.md`: line 9, the Pro names `needs` too; section 1's table gains `needs` | `"v1"` |
  capability, after `settings`; line 52, the Pro's `agent.open` without a row `id` is its move (with one, a tap: no
  move); line 59 `(round dial alone)` goes; line 61 "and the Pro does not" becomes the Pro's own use (the page, Reply,
  Clarify, Notices rows; no bell); lines 68 and 102 "at most 10 other names" become the count a Pro with needs gets (13
  in all); line 101 "round dial alone, the Pro does not ask" goes; line 170 "at most 11 names" becomes 13; line 283's
  snapshot gains "and `needs` (with `needs`), its rows sent whole even when none changed; a `ring` told before is not
  told again (A4)".
- [ ] **Step 2:** `port-inventory.md` gains a row: the round's `ui/habitat/needs.c/h` → `main/pod/needs.c/h`, copied
  with the Pro's line type and geometry (46 px; 372/326 px windows), without the bell (`once`, `seen`, `stamp`,
  `ht_needs_saw`, `ht_needs_counts`, `ht_needs_bell`) and without `machine`, and `ht_needs_of` taking the newest row that
  does not proceed, cards included. Name the round's path in words as the table's other rows do; this file is `.md`.
- [ ] **Step 3:** commit.

---

### Task T3: fonts, the marks of A3 (`scripts/gen_fonts.py`)

**Red test:** `test_fonts.py` (below). **Depends on:** none. **Effort:** medium.
**Files:** Modify `$F/scripts/gen_fonts.py:49,145`; Test `$F/test/test_fonts.py`; `$F/test/golden.txt` and
`golden-liberation.txt` only if Step 4 finds a hash moved.
**Test command:** `python3 $F/test/test_fonts.py`, then RUN.

- [ ] **Step 1: Write the failing tests:** `test_extras_tables` expects `CONSOLE_MARKS + A3` for `ph_rg_36`, `ph_sb_34`
  and `ph_sb_32` and `CONSOLE_MARKS` alone for every other face; `test_ph_symbols`' glyph count grows by 19 on those
  three, keeps its 900 KB cap and prints `A3 marks: ph_rg_36 +N B, ph_sb_34 +N B, ph_sb_32 +N B, total N B` (each face
  baked with and without the 19); new `test_a3_marks_are_the_faces_own`: each of the 19 has ink in all three faces and
  is not the `?` glyph. A3 = U+2013 2014 2018 2019 201C 201D 2022 2039 203A 2717 0132 0133 0138 013F 0140 014A 014B 0152
  0153.
- [ ] **Step 2:** run (FAIL). Commit the red test.
- [ ] **Step 3:** `FACE_EXTRA = {'ph_rg_36': A3, 'ph_sb_34': A3, 'ph_sb_32': A3}`; each face bakes and emits
  `CONSOLE_EXTRA + FACE_EXTRA.get(name, [])`.
- [ ] **Step 4:** `python3 $F/test/test_fonts.py` → PASS (copy its `A3 marks:` line into the commit message), RUN →
  PASS, and on macOS arm64 `bash $F/test/golden.sh --check` and
  `PRO_FONT=fonts/LiberationSans-Regular.ttf bash $F/test/golden.sh --check`. A screen that differs has an A3 mark in
  its fixture: re-record that baseline (the same commands without `--check`) and name the screens in the commit.
- [ ] **Step 5:** commit.

---

### Task T4: a fade run (`pod_draw.c`, `pod_draw.h`)

**Red test:** `test_pod_draw.c` (below). **Depends on:** none. **Effort:** high.
**Files:** Modify `$F/main/pod/pod_draw.h:6`, `$F/main/pod/pod_draw.c` (beside `pod_veil`); Test
`$F/test/test_pod_draw.c`.
**Test command:** RUN.

**Interfaces — Produces:**

```c
enum { ..., POD_VEIL, POD_FADE };
// What is drawn in the rect, mixed toward `color` (native RGB565): wholly at its solid edge row (the top row when
// solid_top, else the bottom row), not at all past the other, linear between. One run. The letter's fades.
void pod_fade(ht_scene_t *s, int x, int y, int w, int h, bool solid_top, uint16_t color);
```

- [ ] **Step 1: Write the failing tests** `fade_top` and `fade_bottom`: a 28-row fade over a black rect toward white
  rasterises its solid row as `color`, its far row as the ground, the middle row within one RGB565 step of the halfway
  mix, columns equal; `fade_clip`: a clip that cuts the rect keeps each row's mix by its place in the rect; `fade_one_run`:
  one run added, none when the scene is full.
- [ ] **Step 2:** RUN (FAIL: `pod_fade` undefined). Commit the red test.
- [ ] **Step 3:** as the Interfaces say; `pod_draw_raster` handles `POD_FADE`.
- [ ] **Step 4:** RUN → PASS; `golden.sh --check` → no screen differs.
- [ ] **Step 5:** commit.

---

### Task T5: the rows, copied (`main/pod/needs.c`, `needs.h`)

**Red test:** `test_needs.c` (below). **Depends on:** none. **Effort:** high.
**Files:** Create `$F/main/pod/needs.h`, `$F/main/pod/needs.c`, `$F/test/test_needs.c`; Modify `$F/test/run.sh:45`
(`cable_task`) and after `:68` (the test's build line), `$F/main/CMakeLists.txt` (`"pod/needs.c"`).
**Test command:** RUN, and `python3 $F/test/test_tree_isolation.py`.

Copy the round's `ui/habitat/needs.h/.c` and `test/test_needs.c` (in the round dial's firmware tree) and change only
this:

**Interfaces — Produces** (pure C11, no heap, no I/O; `needs.h` includes no `terminal.h`):

```c
#define HT_NEEDS_PITCH 46            // a line of the letter
#define HT_NEEDS_WINDOW 372          // the letter's text window, 8 lines
#define HT_NEEDS_WINDOW_LINE 326     // under the daemon's line, 7 lines
typedef struct { uint16_t at; uint8_t len; } ht_need_line_t;   // a line of a text: its offset and bytes (<= 127)
typedef struct {   // as the round's, without machine, once, seen and stamp
    char id[16], agent[48], name[40], engine[12], text[240], where[24];
    uint8_t act, kind, state;
    bool ring, take;
    uint16_t scroll;
} ht_need_t;
typedef struct { bool connected, updating, voice, finger; uint32_t last_touch; } ht_needs_guard_t;   // voice: Talk is up
// ht_need_text_t holds ht_need_line_t line[HT_NEEDS_TEXT_LINES]; `lines` 0 while held means not laid out yet.
int ht_needs_scroll_end(int lines, int window);                                   // max(0, lines * 46 - window)
void ht_needs_scroll(ht_needs_t *, int from, int travel, int lines, int window);
// The newest row of that agent that does not proceed, cards included (the Pro's asking face shows it); NULL: none.
const ht_need_t *ht_needs_of(const ht_needs_t *, const char *agent);
```

Every other name, constant and behaviour as the round's (`ht_needs_replace`, `_due`, `_open`, `_aside`, `_page`,
`_turn`, `_next`, `_seen`, `_dead`, `_pane`, `_send`, `_result`, `_tick`, `_forget`, `ht_need_proceeds`, the
`ht_need_texts_*` slots, `ht_needs_settled`, `ht_needs_scroll_reset`). `ht_needs_saw`, `ht_needs_counts` and
`ht_needs_bell` go with their fields. No comment names the round's tree.

- [ ] **Step 1: Write the failing tests:** the round's cases, minus the bell's (`saw`, `counts`, `bell`, `once`, `stamp`),
  with the Pro's guard and geometry: `scroll_clamp` (8 lines → end 0 at 372; 20 lines → 548 at 372 and 594 at 326;
  travel 700 → 548, −50 → 0); `of_newest_asking` (an agent's two rows, newest first: the first; a proceeding card
  skipped; a card counts); `due_guards` (each of `!connected`, `updating`, `voice`, `finger`, a touch 1999 ms old blocks;
  2000 ms takes); `_Static_assert`s `sizeof(ht_needs_t) < 4096`, `sizeof(ht_need_t) <= 400`,
  `sizeof(ht_need_texts_t) <= 2400`.
- [ ] **Step 2:** RUN (FAIL: no `needs.h`). Commit the red test with its `run.sh` line.
- [ ] **Step 3:** the copy, as above; `run.sh`'s `cable_task` gains `"$pod/needs.c"`.
- [ ] **Step 4:** RUN and `test_tree_isolation.py` → PASS.
- [ ] **Step 5:** commit.

---

### Task T6: the listening scene for any agent (`ph_talk.c`)

**Red test:** `test_ph_talk.c` (below). **Depends on:** none. **Effort:** medium.
**Files:** Modify `$F/main/pod/home/ph_talk.c:59-99`, `$F/main/pod/home/ph.h:82-84`; Test `$F/test/test_ph_talk.c`.
**Test command:** RUN, then `golden.sh --check` (the `talk:*` screens must not move).

**Interfaces — Produces:**

```c
// Today's listening (sending) screen for that name and engine; started_ms is the recording's (the send's) start. Adds the
// full-screen POD_A_TALK hit while not sending, last. name NULL or "": the room's ground alone.
void ph_talk_scene(pod_out_frame_t *, const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms);
uint32_t ph_talk_scene_next_ms(const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms);
```

`ph_view_talk` and `ph_talk_next_ms` call these with the frame's agent.

- [ ] **Step 1: Write the failing test** `scene_any_agent`: `ph_talk_scene` for `("codex", "backend", false, …)` gives
  the same runs and hits as `ph_view_talk` on `talk:be`; for an engine with no pet the effect alone; sending has no
  `POD_A_TALK` hit; `ph_talk_scene_next_ms` equals `ph_talk_next_ms` for the same agent.
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** the refactor.
- [ ] **Step 4:** RUN → PASS; `golden.sh --check` → no screen differs.
- [ ] **Step 5:** commit.

---

### Task T7: the cable in (`pro_cable.c`, `cable_features.c/h`, `pro_app_api.h`)

**Red test:** `test_pro_cable.c`, `test_pro_hello.py` (below). **Depends on:** T5. **Effort:** high.
**Files:** Modify `$F/main/cable/pro_cable.c` (hello, `session_up:886-924`, the dispatch, three handlers beside the
question handlers), `$F/main/cable/cable_features.h`, `cable_features.c`, `$F/main/pro_app_api.h`; Test
`$F/test/test_pro_cable.c` (its recording stub of `pro_app_api.h` gains the four), `$F/test/test_pro_hello.py`.
**Test command:** RUN.

**Interfaces — Produces** (`pro_app_api.h`; the app defines them in T17 and T18):

```c
#include "pod/needs.h"
void pro_app_needs_on(bool needs, bool text);   // every welcome, the keepalive too: off forgets
void pro_app_needs(const ht_need_t *rows, int count, int total);
void pro_app_needs_text(const char *id, const char *text);
void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message);   // message NULL: none
```

The handlers read as the round's (`cable_client.c:1186-1248`), each only with `CABLE_FEATURE_NEEDS`, `needs.text` only
with both bits; `machine` and `ageS` are checked and not kept; `once` is not read; the rows buffer is
`static ht_need_t rows[HT_NEEDS_MAX]`. `session_up` calls `pro_app_needs_on(...)` beside `pro_app_apps_switch(...)`,
before the early return at `:911`.

- [ ] **Step 1: Write the failing tests** (`test_pro_cable.c`): `hello_needs` (and `test_pro_hello.py`'s key list ends
  with `needs`); `features_needs` (the two names set their bits; `"Needs"`, `"needs.text"` nothing; the 13-name Pro
  welcome reads all 13); `welcome_needs_on` (a first welcome with both → `needs_on(true, true)`; a keepalive welcome
  without them → `needs_on(false, false)`, Review Focus 4); `needs_rows` (3 rows reach `pro_app_needs` with their fields,
  kinds, `act` bits, `ring`/`take`; each of `id` "" or 16 B, `agentId` 48 B, `name` 40 B, `machine` 40 B, `engine`
  12 B, `text` "" or 240 B, `where` 24 B, `ageS` −1, 86401 or `"5"`, `kind` `"other"` drops its row alone; an unknown
  `act` letter is ignored; no `items` array, or no feature → no call); `needs_worst_case` (8 rows, every field at its
  limit in three-byte letters, `once` 999999999999, `total` 999: all 8 whole, Review Focus 5); `needs_text_in` (a 959 B
  text ending in a three-byte letter lands whole, once; without `needsText`, an id "" or 16 B or a number, a text "",
  960 B or absent → none); `clarify_result_in` (lands; a 120 B `message` → NULL; an id 16 B or a `requestId` 24 B →
  none).
- [ ] **Step 2:** RUN (FAIL). Commit the red tests.
- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** RUN → PASS.
- [ ] **Step 5:** commit.

---

### Task T8: the rows in the model, and who asks (`pod_model.c/h`)

**Red test:** `test_pod_model.c` (below). **Depends on:** T5. **Effort:** high.
**Files:** Modify `$F/main/pod/pod_model.h:119-138` (the struct), `:215-237`; `$F/main/pod/pod_model.c` (`pod_model_state`
and `pod_model_eff`, `pod_notice_count:900-908`, new setters); Test `$F/test/test_pod_model.c`.
**Test command:** RUN.

**Interfaces — Produces:**

```c
// In pod_model_t: ht_needs_t needs; ht_need_texts_t texts; bool needs_on, texts_on;
//                 uint8_t needs_lines;   // the page's lines as the card view last laid it out (T13), for the glue's clamp
void pod_model_needs_on(pod_model_t *, bool on, bool text);   // off: rows forgotten; text off: slots forgotten
bool pod_model_needs(pod_model_t *, const ht_need_t *rows, int count, int total, uint32_t now_ms);   // true: one rings
// The one who-asks: with needs on, the line of the agent's newest row that does not proceed (ht_needs_of), else its
// stored question's words (a pane question's `question` frame: stored ASKING and a->question not ""), else NULL;
// without, a->question while the stored state is ASKING, else NULL.
const char *pod_model_asks(const pod_model_t *, const pod_agent_t *);
```

`pod_model_state` / `pod_model_eff` say `POD_ASKING` with needs on exactly while `pod_model_asks` is not NULL (Q1); a
library status `question` alone (stored ASKING, no words, no row) is not asking and reads as working, as it is mid-turn. `pod_notice_count` with needs on: `needs.count` plus the
unread entries of agents that hold no row (a proceeding card is a row). Without needs every reader is as today.

- [ ] **Step 1: Write the failing tests:** `asks_today` (needs off: a question asks with its words, a turn event and a
  `question.close` end it as today); `asks_from_rows` (a card, a wait, a pane row each make their agent ask with the
  row's line; two rows of one agent: the first's; a proceeding card: no ask, the face keeps its working or resting
  state, A2); `rows_outlive_turns` (a turn start, a turn end and a `question.close` leave an agent with a row asking; a
  frame without it ends it); `stored_ask_without_row` (Q1, needs on: a question frame and no row: asks with the
  question's words; a library status `question` alone, no row: not asking, `POD_WORKING`; a stored question and a row:
  the row's line); `notice_count_rows` (rows of 2 agents, unread entries of one of them and of a third: count =
  rows + the third's); `needs_off_forgets`; `revision_bumps`.
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** RUN and `golden.sh --check` → PASS, no screen differs.
- [ ] **Step 5:** commit.

---

### Task T9: the card screen's state and actions (`pod_nav.h`, `pod_nav.c`)

**Red test:** `test_pod_nav.c` (below). **Depends on:** none. **Effort:** medium.
**Files:** Modify `$F/main/pod/pod_nav.h:24-64`, `$F/main/pod/pod_nav.c:170` (the action switch); Test
`$F/test/test_pod_nav.c`.
**Test command:** RUN.

**Interfaces — Produces:**

```c
typedef struct {
    bool up;                                   // the card screen is on the glass, over the stack
    bool replying, reply_sending;              // its Reply records, then sends
    uint32_t reply_ms;                         // the recording's (then the send's) start, for the scene
    char reply_row[16], reply_agent[ID_MAX], reply_name[40], reply_engine[12];   // kept: the row may go meanwhile
    char clarify_request[24], clarify_agent[ID_MAX];
    uint32_t clarify_ms;
    bool clarify_shut;                         // the list took the Clarify's row while its page was up
} pod_card_t;                                  // in pod_nav_t as `card`
// Hit-only actions (the glue handles them; pod_nav_act ignores them): POD_A_NEED (a Notices row: arg its index, the
// hit's id the row id), POD_A_NEED_ASIDE (✕), POD_A_NEED_REPLY, POD_A_NEED_CLARIFY, POD_A_NEED_OPEN (the letter, the name).
// POD_FX_CLARIFY. pod_out_t gains char row[16]: AGENT_OPEN's row id, VOICE_BEGIN's replyId, CLARIFY's row.
```

- [ ] **Step 1: Write the failing tests:** `need_actions_are_hits` (each new action leaves the stack, the card and the
  model as they were and returns `POD_FX_NONE`); `out_row_empty` (every effect today's actions return has `row[0] == 0`);
  `card_survives_follow` (with `card.up`, `pod_nav_follow`, `pod_nav_follow_tab` and `pod_nav_open_app` change the stack
  and leave `card` as it was).
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as the Interfaces say; `pod_nav_init` zeroes `card`.
- [ ] **Step 4:** RUN → PASS.
- [ ] **Step 5:** commit.

---

### Task T10: the cable out, and the Reply's id (`pro_cable.c/h`, `pro_recorder.c/h`, `pro_voice.c/h`)

**Red test:** `test_pro_cable.c`, `test_pro_recorder.py` (below). **Depends on:** T7, T9. **Effort:** high.
**Files:** Modify `$F/main/cable/pro_cable.h:16,32`, `$F/main/cable/pro_cable.c:273,329`,
`$F/main/audio/pro_recorder.h:19`, `$F/main/audio/pro_recorder.c:117,189` (the reply id kept under `s_mux` beside the
upload id), `$F/main/audio/pro_voice.c:95`, `$F/main/app/pro_voice.h:15`, `$F/main/app/pro_app.c:148,150,681-687` (the
two calls pass `o->row`); the stubs in `$F/test/test_pro_cable.c`, `test_pro_app.py:119,135,204`,
`test_pro_voice_gate.py:115,135,513-559`, `test_pro_recorder.py:128,174`, `stress_pro_app.c:64,75`.
**Test command:** RUN.

**Interfaces — Produces** (a NULL or "" id sends today's bytes):

```c
bool pro_cable_send_open(const char *agent_id, const char *row_id);   // agent.open {agentId, id?}; a row id of 16 B+: false
bool pro_cable_clarify(const char *id, const char *request);           // clarify {id, requestId}; id 1..15 B, request 1..23 B
bool pro_cable_needs_text(const char *id);                             // needs.text {id}; only with both features
bool pro_cable_voice_begin(const char *agent_id, const char *lang, int sample_rate, const char *upload_id, const char *reply_id);
bool pro_rec_start(const char *agent_id, const char *lang, const char *upload_id, const char *reply_id);
void pro_voice_begin(const char *agent_id, const char *reply_id);      // reply_id: a card's Reply, else NULL
```

- [ ] **Step 1: Write the failing tests:** `test_pro_cable.c` `sends_needs` (`agent.open` with `"id":"0a1b2c3d"`; NULL
  and "" byte for byte today's; a 16 B row → false and nothing; `clarify` with both fields; an id "" or 16 B, a request ""
  or 24 B → false; `needs.text` sent only after a welcome with both names, its id 1..15 B; `voice.begin` with
  `"replyId":"0a1b2c3d"` beside today's fields, NULL → today's bytes); `test_pro_recorder.py`: the sender hands
  `pro_cable_voice_begin` the reply id `pro_rec_start` got, and NULL for a start without one.
- [ ] **Step 2:** RUN (FAIL). Commit the red tests.
- [ ] **Step 3:** as the Interfaces say; every stub follows the new signatures.
- [ ] **Step 4:** RUN → PASS (`test_pro_app.py` and `test_pro_voice_gate.py` unchanged in what they assert).
- [ ] **Step 5:** commit.

---

### Task T11: Notices rows, the asking face, Home's lines (`ph_inbox.c`, `ph_agent.c`)

**Red test:** `test_ph_views.c` (below). **Depends on:** T8, T9. **Effort:** high.
**Files:** Modify `$F/main/pod/home/ph_inbox.c:23-58,112-150` (`collect`, `item_line`, `row`),
`$F/main/pod/home/ph_agent.c:96`; Test `$F/test/test_ph_views.c`.
**Test command:** RUN, then `golden.sh --check` (needs off: no screen may move).

With needs on, `collect` lists the rows first, in the frame's order (`item_t` gains `const ht_need_t *need`), each with
the pet of the row's `engine` (the held agent's when there is one), the row's `name`, `asks`, its line in two rows, and a
`POD_A_NEED` hit (arg the row's index, id the row id); then the unread entries of agents that hold no row, newest
first, as today. `ph_notices_top` follows `collect`, so Home's lines and count agree with Notices (A1). `ph_agent.c`'s
bubble reads `pod_model_asks`.

- [ ] **Step 1: Write the failing tests:** `inbox_rows` (rows: a1 card, a2 wait, h3 pane, and unread entries of a1 and
  `cur`: the three rows, then `cur`'s entry; a1's entry not listed; `3 + 1` → `4 new`; each row's hit is `POD_A_NEED`
  with its index and id); `inbox_row_of_unknown_agent` (a row of an agent not on the roster: the row's name and engine);
  `inbox_needs_off` (today's rows and `POD_A_FOLLOW`); `face_from_row` (the bubble holds the newest row's line; a
  proceeding card: no bubble; Q1: a pane question's stored words with no row yet: the bubble holds them, a library
  status `question` alone: no bubble); `home_lines_rows` (`ph_notices_top` lists the rows first; `pod_notice_count` equals the
  `N` of `N new`).
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as above.
- [ ] **Step 4:** RUN → PASS; `golden.sh --check` → no screen differs.
- [ ] **Step 5:** commit.

---

### Task T12: the letter (`ph_need_text.c`)

**Red test:** `test_ph_need.c` (below). **Depends on:** T4, T5. **Effort:** high.
**Files:** Create `$F/main/pod/home/ph_need_text.c`, `$F/test/test_ph_need.c`; Modify `$F/main/pod/home/ph.h`,
`$F/test/run.sh` (the test's build line after `:68`), `$F/main/CMakeLists.txt` (`"pod/home/ph_need_text.c"`).
**Test command:** RUN.

**Interfaces — Produces:**

```c
// Greedy word wrap in ph_rg_36 within 572 px; a word wider than that breaks by width. Each line whole letters, at most
// 127 B (a run's text), no leading space. At most `max` lines; the rest is dropped. Returns the count.
int ph_need_layout(const char *text, ht_need_line_t *out, int max);
// The letter at y `top` (100, or 146 under the daemon's line) whose text window is `window` px (HT_NEEDS_WINDOW or
// HT_NEEDS_WINDOW_LINE), its height min(n * 46, window) + 56, scrolled `scroll` px (clamped here): the rect, the lines
// that meet the window, the cover rects (letter colour over the 28 px padding bands, the room's ground beyond the
// letter's top and bottom, all x 74..646 so the corners stay round), then the fades.
void ph_need_letter(ht_scene_t *, int top, int window, const char *text, const ht_need_line_t *lines, int n, int scroll, bool offline);
```

- [ ] **Step 1: Write the failing tests:** `layout_fits` (every line's `ht_pro_width(&ph_rg_36, …)` ≤ 572, breaks at
  spaces, the lines joined with single spaces give the text back); `layout_marks` (200 × `ế`, no space: every line
  ≤ 127 B, starts and ends on a letter, joined they are the text; Review Focus 3); `layout_long_word` (a 300 B URL breaks
  by width); `layout_max` (a text of 60 lines' worth → 48); `letter_fades` (20 lines: at scroll 0 a bottom `POD_FADE`
  run alone, at the end the top alone, at the middle both, 5 lines neither and a letter of 5 × 46 + 56 px);
  `letter_offline` (the letter's and the ink's colours); `letter_runs` (at most 9 text runs at any scroll).
- [ ] **Step 2:** RUN (FAIL). Commit the red test with its `run.sh` line.
- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** RUN → PASS.
- [ ] **Step 5:** commit.

---

### Task T13: the card page (`ph_need.c`, `ph_view.c`, `pod_view.c`)

**Red test:** `test_ph_need.c` (below). **Depends on:** T6, T8, T9, T12. **Effort:** high.
**Files:** Create `$F/main/pod/home/ph_need.c`; Modify `$F/main/pod/home/ph_view.c`, `$F/main/pod/pod_view.c`
(`pod_view_next_ms`), `$F/main/pod/home/ph.h`, `$F/main/CMakeLists.txt` (`"pod/home/ph_need.c"`); Test
`$F/test/test_ph_need.c`.
**Test command:** RUN, then `golden.sh --check`.

**Interfaces — Produces:**

```c
// The card screen, drawn by ph_view instead of the top frame while nav->card.up. Writes m->needs_lines, and lays out a
// held slot of the page once (its lines 0 → laid out).
void ph_view_need(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);
uint32_t ph_need_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);   // the scene's while replying, else 60000
```

The page per the Global Constraints: the row's engine logo (`ph_engine_logo`, 44 px, no new size baked: Q2) and name, ✕, the
daemon's line when `needs.line_id` is the page's, the letter (the slot's whole text once held, else the row's line laid
out in place), `k/N` (`index + 1`, `total`), and by the row: `act` with `c` Reply and Clarify, `v` Reply alone, none:
`Answer in <where>`, a pane row `Tap to open`, a proceeding card nothing (A2). Reply reads `Again` while `needs.again` is
the page's; Clarify `Sending` while `needs.sending` is the page's; while a send is out or the link is down both are
dimmed and add no hit. Hits, added in this order: the letter and the name row (`POD_A_NEED_OPEN`), the buttons, ✕
(`POD_A_NEED_ASIDE`). While `card.replying`: `ph_talk_scene(reply_engine, reply_name, reply_sending, reply_ms, now)`
alone.

- [ ] **Step 1: Write the failing tests:** `page_two_buttons` (act `vc`: Reply at 60, Clarify at 370, y 604, 290 × 84;
  ✕ at 612, 24, 84 × 56; `1/2`; the 44 px engine logo and the name in `ph_sb_32` in y 24..80, Q2); `page_reply_alone`
  (act `v`: Reply at 215); `page_answer_in` (`Answer in Ghostty` in `ph_sb_32`, `#8F8790`, Q3; no button hit);
  `page_tap_to_open` (a pane row: `Tap to open` in `ph_sb_32`, Q3); `page_proceeding` (none of the three); `page_one_row` (no `k/N`);
  `page_total` (count 8, total 12, page 3 → `3/12`); `page_line` (the line at y 100, the letter from 146, window 326);
  `page_offline` (the letter's colours, buttons dimmed, no button hit); `page_again_sending`; `page_whole_text` (a held
  slot draws its lines and is laid out once; `needs_lines` set); `page_reply_scene` (replying: the scene's runs and its
  full-screen `POD_A_TALK`, no ✕); `card_over_stack` (on Home, an agent, a recap and Notices the card is what draws);
  `next_ms` (replying: `ph_talk_scene_next_ms`; else 60000).
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as above.
- [ ] **Step 4:** RUN → PASS; `golden.sh --check` → no screen differs (none has a card up yet).
- [ ] **Step 5:** commit.

---

### Task T14: the glue's rows (`pod_glue.c/h`)

**Red test:** `test_ph_glue.c` (below). **Depends on:** T8, T9. **Effort:** high.
**Files:** Modify `$F/main/app/pod_glue.h`, `$F/main/app/pod_glue.c` (`pod_ui_render:22-58` toast, `edge_ms:618-643`,
`pod_ui_clock_tick:647`, `pod_ui_focus:801`, `pod_ui_start:823`, new functions); Test `$F/test/test_ph_glue.c`.
**Test command:** RUN.

**Interfaces — Produces:**

```c
bool pod_ui_needs(pod_ui_t *, const ht_need_t *rows, int count, int total, uint32_t now_ms);   // true: a row rings
void pod_ui_needs_on(pod_ui_t *, bool needs, bool text);   // off: the screen closes, rows and texts go; text off: slots go
void pod_ui_needs_text(pod_ui_t *, const char *id, const char *text);   // text cleaned by the caller
bool pod_ui_needs_take(pod_ui_t *, uint32_t now_ms);       // true: a page took the screen by itself (wake the glass)
int pod_ui_take_text_asks(pod_ui_t *, uint32_t now_ms, char out[2][16]);   // the ids to ask now
bool pod_ui_card_up(const pod_ui_t *);
bool pod_ui_card_aside(pod_ui_t *, uint32_t now_ms);       // false: none up, or within the dead time
```

The guard: `connected` the model's link, `updating` the update screen, `voice` Talk up (`pod_ui_talking`), `finger` a
contact down, `last_touch` the glue's last touch; `showing` the card up. A row that goes from the page with no row in
its place closes the screen to the stack; another row in its place cancels the contact in progress. While the card is
up, `pod_ui_focus`, the follow of the window's tab, the apps landing and `pod_ui_start` change only the stack, and no
toast draws (the notice pill does). The text slots sync at each frame, page change, open and close, with `shown` = the
card up; `pod_ui_clock_tick` runs their retry. `edge_ms` gains the quiet's end for a row waiting to take, the dead
time's end, `ht_need_texts_due` and `needs.sending_until`.

- [ ] **Step 1: Write the failing tests:** `take_and_guards` (a `take` row opens its page at `pod_ui_needs_take` with
  the link up and a touch 2 s old; each guard holds it, and it takes once that clears; a row while the card is up raises
  `N` alone; an id set aside never opens by itself again); `ring_returns_true`; `card_over_stack` (card up on an agent:
  a host focus 4 s after the last touch moves the stack under it; the card stays; set aside, the new stack shows; the
  same for the tab's follow and `pod_ui_start`); `aside_resets_scroll` (and `pod_ui_card_aside` false within 700 ms of a
  page that came by itself); `row_gone_closes`; `row_replaced_cancels_contact` (a down, a frame that puts another row
  there, the lift: no tap); `needs_off` (screen, rows and texts go; `needs_on(true, false)`: slots go, no ask; Review
  Focus 4); `text_asks` (a card page asks its id and the next card's once; at +1000 ms once more; a landed text stops
  it; an answer for an id no slot holds is dropped); `link_down_keeps_rows` (the link goes: rows and screen stay,
  nothing takes the screen; back up, a waiting row takes it); `no_toast_over_card`; `wake_edges` (a waiting row with the last
  touch 1500 ms old → `pod_ui_wake_ms` ≤ 500; the dead time's end; a text retry; a Clarify's 80 s).
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** RUN → PASS.
- [ ] **Step 5:** commit.

---

### Task T15: touch on the card screen (`pod_glue.c`)

**Red test:** `test_ph_glue.c` (below). **Depends on:** T11, T13, T14. **Effort:** high.
**Files:** Modify `$F/main/app/pod_glue.c` (`pod_ui_touch:344-558`, `pod_ui_touch_cancel:559`); Test
`$F/test/test_ph_glue.c`.
**Test command:** RUN.

While the card is up, a contact goes to the card alone, from the hits of the last frame:

- a vertical drag that begins on `POD_A_NEED_OPEN` scrolls the page 1:1 from where it began
  (`ht_needs_scroll(..., m->needs_lines, window)`), is no tap and feeds no host scroll sink;
- a sideways swipe by today's rule (`pod_glue.c:245-247`) turns the page (`ht_needs_turn`), nothing at the ends;
- a swipe up from at or below `POD_BOTTOM_Y` of `POD_EDGE_SWIPE` sets aside; a contact that began on a button and moved
  past `POD_TAP_SLOP` presses nothing; a pull down from the top does nothing;
- taps: ✕ sets aside; the letter or the name → `AGENT_OPEN {row.agent, row.id}`, the page stays; on a pane row (Q4),
  when the Pro holds the agent, set aside then `POD_A_FOLLOW` exactly as a Notices row tap does today (the agent's
  screen and `AGENT_OPEN {agent}` without a row id: a move, as today), else `AGENT_OPEN {agent, id}` and the page
  stays, as a card's tap; Reply → `VOICE_BEGIN {agent, row}`, `card.replying` with the row's agent, name and
  engine, `ht_needs_send(..., HT_NEED_VOICE, "", now)`; while replying a tap (`POD_A_TALK`) → `VOICE_END`,
  `reply_sending`; Clarify → `POD_FX_CLARIFY {agent, row}`;
- a contact that began within the dead time (`ht_needs_dead`) does nothing.

From Notices, a tap on a `POD_A_NEED` row opens its page by id (`ht_needs_open(..., false, now)`): no dead time.

- [ ] **Step 1: Write the failing tests:** `drag_scrolls` (down on the letter, 200 px up: scroll 200; the lift: no
  effect; the host sink not called); `drag_clamps`; `drag_from_button_presses_nothing`; `swipe_turns` (both ways,
  nothing at the ends, a page turned to keeps its scroll); `bottom_edge_aside`; `x_aside`; `pull_down_nothing`;
  `tap_letter_opens` (`AGENT_OPEN` with `row`, the card stays); `tap_pane_row` (Q4; held: the card set aside, the agent's
  screen, `AGENT_OPEN` with `row[0] == 0`, the same effect and stack as a Notices row's `POD_A_FOLLOW`; not held:
  `AGENT_OPEN` with `row`, the card stays on that page); `dead_time` (a tap at +699 ms of a page that came by itself does nothing, at +700
  acts; a page opened from Notices has none); `notices_row_opens_page`; `reply_tap` (the effect, `replying`,
  `needs.sending`; a second tap ends it); `clarify_tap`; `dim_presses_nothing` (a send out, the link down);
  `frame_mid_drag` (Review Focus 1: a frame that moves the page's row keeps the drag on it; one that removes it ends the
  contact, scrolls no other row, and the lift is no tap).
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as above.
- [ ] **Step 4:** RUN → PASS.
- [ ] **Step 5:** commit.

---

### Task T16: Reply and Clarify outcomes (`pod_glue.c/h`)

**Red test:** `test_ph_glue.c` (below). **Depends on:** T15. **Effort:** high.
**Files:** Modify `$F/main/app/pod_glue.h`, `$F/main/app/pod_glue.c` (`pod_ui_talk_over:585`, `pod_ui_clock_tick`, new
functions); Test `$F/test/test_ph_glue.c`.
**Test command:** RUN.

**Interfaces — Produces:**

```c
bool pod_ui_replying(const pod_ui_t *);   // a card's Reply records or sends
// Reached: the screen closes and the nav follows the agent when held (pod_nav_follow), else the next page, else the stack.
bool pod_ui_reply_reached(pod_ui_t *, const char *agent_id, uint32_t now_ms);
// Ended without reaching: error NULL (cancelled or refused), "Didn't catch that" (exactly: Again until the page turns), or
// other words. Back on the page while its row is there, else the stack. The send's buttons are on again.
void pod_ui_reply_over(pod_ui_t *, const char *error);
// The press went out: ht_needs_send(..., HT_NEED_CLARIFY, request, now) and the card keeps agent and request. False: the
// page is not that row any more, or a send is out.
bool pod_ui_clarify(pod_ui_t *, const char *row, const char *agent, const char *request, uint32_t now_ms);
void pod_ui_clarify_result(pod_ui_t *, const char *id, const char *request, bool ok, const char *message, uint32_t now_ms);
```

A list that drops the row while `replying` keeps the screen and its scene; `pod_ui_needs` sets `clarify_shut` when the
Clarify's page was up (`ui_habitat.c:5014`). `pod_ui_clarify_result` follows `ui_habitat.c:5043-5062`: the agent's
screen only for this request, `ok`, within 80 s, with no touch since the row went (a touch clears the request), and the
screen closed by that list or still on that page; `ok: false` puts the daemon's words (else `Not sent. Try again.`) above
the letter. `pod_ui_clock_tick` runs `ht_needs_tick` (`No answer. Check your computer.`). `pod_ui_talk_over` with a
Reply up is `pod_ui_reply_over(u, NULL)`. The link going changes none of it.

- [ ] **Step 1: Write the failing tests:** `reached_follows` (held: the agent's screen; not held, another page: that
  page; none: the stack); `unheard_again` (`"Didn't catch that"`: the page, `Again`, gone when the page turns;
  `"Didn't catch that."` is any other error); `cancel_back` (NULL: the page, buttons on); `row_gone_under_reply`
  (Review Focus 2: a frame without the row keeps the scene; an error then closes to the stack); `clarify_sending`;
  `clarify_ok_face` (the row goes, `ok` at +5 s: the agent's screen; with a touch between: nothing moves; at +80 001 ms:
  nothing; another page on the glass: nothing); `clarify_failed_line` (the words at y 100, window 326; gone at the next
  press or a page turn); `clarify_timeout`; `link_down_keeps_80s`; `talk_over_ends_reply`.
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** RUN → PASS.
- [ ] **Step 5:** commit.

---

### Task T17: the app's rows (`pro_app.c`)

**Red test:** `test_pro_app.py` (below). **Depends on:** T7, T10, T14. **Effort:** high.
**Files:** Modify `$F/main/app/pro_app.c` (`leave:159-179`, `pro_app_question:562-583`, `block_reason:632-662`,
`pro_app_tick:848-883`, new `pro_app_needs_on`, `pro_app_needs`, `pro_app_needs_text`); Test `$F/test/test_pro_app.py`;
`$F/test/stress_pro_app.c` (a `pro_cable_needs_text` stub).
**Test command:** RUN (`stress_pro_app.sh` also builds: `bash $F/test/stress_pro_app.sh`).

- `pro_app_needs`: the rows copied to a static buffer, each `text` through `recap_preview` (as the round's
  `ui_needs_replace`), then `pod_ui_needs`; a ring → `alert_locked()` (mute, the update and the coalescing as today);
  then `pod_ui_needs_take` → `s_wakeq`. `pro_app_needs_on` → `pod_ui_needs_on`. `pro_app_needs_text`: `recap_preview`
  into a static 960 B buffer, then `pod_ui_needs_text`.
- `leave()` takes `pod_ui_take_text_asks` under the lock and sends `pro_cable_needs_text` after it.
- `pro_app_tick` calls `pod_ui_needs_take` whether or not the glass sleeps; a take wakes it.
- `pro_app_question` with needs on: the stored question alone (`pod_ui_question`): no `pod_ui_notify_text`, no beep.
- `block_reason`'s `Answer its question first.` reads `pod_model_asks` with needs on, `s_quest` without (today's).

- [ ] **Step 1: Write the failing tests:** `rows_ring_beep_wake` (a ringing row: one beep and a wake; muted: a wake, no
  beep; two rings within the coalescing: one beep); `take_wakes_asleep` (asleep, a `take` row, a tick: awake, the card
  up); `text_asks_sent` (a card page: `pro_cable_needs_text` for it and the next card, after the unlock; one retry at
  +1 s); `text_cleaned` (whitespace collapsed); `pane_question_quiet` (needs on: no unread entry, no toast, no beep, the
  face asks at once with the question's words, as today (Q1), and with the row's line once its row lands; needs off:
  today's); `gate_reads_rows` (needs on, a row of a1: refused `Answer its question first.`; a pane question's stored
  words and no row: refused (Q1); a library status `question` alone, no row: not refused; nothing: not refused); `welcome_without_needs` (rows and screen go).
- [ ] **Step 2:** RUN (FAIL). Commit the red test.
- [ ] **Step 3:** as above.
- [ ] **Step 4:** RUN → PASS; `stress_pro_app.sh` builds and runs.
- [ ] **Step 5:** commit.

---

### Task T18: Reply, Clarify and the side button in the app (`pro_app.c`)

**Red test:** `test_pro_voice_gate.py`, `test_pro_app.py` (below). **Depends on:** T16, T17. **Effort:** xhigh.
**Files:** Modify `$F/main/app/pro_app.c` (`perform:144-156`, `block_reason`, `pro_app_voice_result:666-678`,
`voice_begin_effect:681-702`, `pro_app_button_press:809-834`, `pro_app_tick:858-864`, new `pro_app_clarify_result`);
Test `$F/test/test_pro_voice_gate.py`, `$F/test/test_pro_app.py` (an `esp_random` stub if it has none);
`$F/test/stress_pro_app.c` (a `pro_cable_clarify` stub).
**Test command:** RUN and `bash $F/test/stress_pro_app.sh`.

- `block_reason(agent, see_it, reply)`: a Reply skips the agent's caps, the terminal and the asking refusals, and an
  agent the Pro does not hold is checked for the link and the update alone.
- `voice_begin_effect(agent, reply)`: a refused Reply → `pod_ui_reply_over(&s_pod, NULL)` and its reason in the pill.
- `pro_app_voice_result`: with `pod_ui_replying`, OK → `pod_ui_reply_reached(&s_pod, text, now)` (no `pod_ui_sent`); an
  error → `pod_ui_reply_over(&s_pod, text)`, and the pill for every error but `Didn't catch that`.
- `pro_app_tick`: the R11 check and the orphan check also spare a voice whose screen is the card's Reply.
- `pro_app_button_press`: a voice open → `pro_voice_end(false)` and, for a Reply, back on the page; else with the card
  up → `pod_ui_card_aside` (nothing within the dead time); else today's.
- `perform(POD_FX_CLARIFY)`: a fresh `"c-%08lx%08lx"` from `esp_random`, `pro_cable_clarify(row, request)`, then under
  the lock `pod_ui_clarify(row, agent, request, now)` when the send went; a failed send marks nothing.
- `pro_app_clarify_result` → `pod_ui_clarify_result` under the lock.

- [ ] **Step 1: Write the failing tests:** `test_pro_voice_gate.py`: `reply_gate` (a Reply to an asking agent, a
  `terminal` engine, an agent without `POD_CAP_V`, an agent not held: started, `replyId` the row; refused for `Not
  connected`, `Updating`, `This computer is offline.`, then back on the page with the reason); `reply_survives_tick`
  (Review Focus 2: ticks during the recording and after the end tap leave it running and the scene up);
  `reply_reached` (the agent's screen); `reply_unheard` (the page, `Again`, no pill); `reply_error` (the pill, 3 s);
  `button_cancels_reply` (the voice ends unsent, the page, buttons on). `test_pro_app.py`: `button_sets_aside` (the
  card up: aside; within 700 ms of a page that came by itself: nothing; no card: today's back);
  `clarify_perform` (one `pro_cable_clarify` with an 18 B `c-` request, a new one each press, `Sending`; a failed send:
  nothing marked); `clarify_result_face`.
- [ ] **Step 2:** RUN (FAIL). Commit the red tests.
- [ ] **Step 3:** as above.
- [ ] **Step 4:** RUN → PASS; `stress_pro_app.sh` → PASS.
- [ ] **Step 5:** commit.

---

### Task T19: the goldens and the numbers (`pod_render.c`, `golden.sh`)

**Red test:** `golden.sh --check` fails on the new screens until recorded (no baseline line). **Depends on:** T3, T11,
T13. **Effort:** high.
**Files:** Modify `$F/test/pod_render.c` (usage comment `:1-8`, a needs fixture beside `console_fixture`, the screen
branches `:354-433`), `$F/test/golden.sh:33-39`, `$F/test/golden.txt`, `$F/test/golden-liberation.txt`; and only for a
fix Step 2 finds, `$F/main/pod/home/ph_inbox.c`, `ph_need.c`, `ph_need_text.c` with their tests.
**Test command:** on macOS arm64, `bash $F/test/golden.sh --check` and
`PRO_FONT=fonts/LiberationSans-Regular.ttf bash $F/test/golden.sh --check` (from `$F`).

Screens (needs on, rows from the spec's cable test shapes; `need:*` opens the card over the agent `fw`):
`need:short`, `need:long` (a held 900 B text at its top), `need:long:mid`, `need:long:end`, `need:one` (Codex, Reply
alone), `need:answerin`, `need:pane`, `need:proceed`, `need:line`, `need:offline`, `need:again`, `need:sending`,
`need:reply` (the scene for a row whose agent the Pro does not hold), `inbox:needs`, `agent:fw:need` (the asking face
from a row), `tabs:notices:needs` (Home's count).

- [ ] **Step 1:** the fixtures and the screens list; `golden.sh --check` fails only on the new screens (no baseline).
  Commit.
- [ ] **Step 2:** look at each new screen as PNG (`python3 $F/test/pod_render.py`) beside the mockup's frames 1-4, 8,
  10, 13, 15; fix any view that differs (in T11/T13's files, as a fix commit naming the frame).
- [ ] **Step 3:** record both baselines (`golden.sh`, and with `PRO_FONT=…Liberation…`); only the new lines are added
  (`git diff --stat` shows additions alone, but for T3's if any). Commit.
- [ ] **Step 4:** the numbers for the pull request, same Mac, same build: `pod_render time:need:long:mid`,
  `time:need:short`, `time:inbox:needs` on this head, and `time:inbox` on this head and on `e84c06665a` (today's
  Notices); each the best of 7 runs.

---

## Verification

Run on the final head, after the devcrew review. Nothing here flashes, uses `esptool` or a serial port, builds with
`idf.py` (but CI), uses a real person's account, or runs against production, staging or any other real backend.

1. **PR CI** (nothing to start by hand): for `cli/src/cable/`, `cli-typecheck`, `cli-tests`, `pty-checks`,
   `companions` and `windows-e2e` (x64; `cli/src/cable/` is on its list); for `devices/`, `firmware-checks` (the Pro's
   `run.sh`, `test_tree_isolation.py`, `test_fonts.py`); for `devices/harness-pro/`, `pro-firmware-build` (the IDF build
   and the `ota_0` fit) and `pro-golden` (Liberation, macOS arm64).
2. **Local gates PR CI does not run.** `scripts/local-checks.py` selects none for these paths: `cli-core` covers
   `cli/src/core/*` and `cli/src/services/*`, `cli-serial` `cli/src/cable/serial*`, so `npm run test:core` does not
   apply to `cableSession.ts`. Still run `python3 scripts/local-checks.py --run` from a clean tree at the final commit
   and paste its `harness-local-checks` receipt into the pull request body before the push that CI checks, even though
   it selects no gate: the receipt is recorded either way.
3. **The host suites on macOS arm64** (ask the PM first if a dial eval or e2e runs on the Mac): RUN, `python3
   $F/test/test_fonts.py`, `python3 $F/test/test_tree_isolation.py`, both `golden.sh --check`, `bash
   $F/test/stress_pro_app.sh`, and `cd cli && npx vitest run src/cable && npm run typecheck`. Record the outputs' last
   lines in the pull request.
4. **The numbers** (rendering is a hot path): T19 Step 4's host draw times, the card while scrolling (`need:long:mid`)
   beside today's Notices (`inbox` on `e84c06665a`), in µs per full frame; the app's size: `pro-firmware-build`'s line
   `harness_pro.bin: N bytes of L in ota_0 (x%)` on this pull request beside the same line of the latest green `main`
   run; the font bytes: T3's `A3 marks:` line. All three in the pull request.
5. **On a Harness Pro — held for Diego (Q5, 2026-12-04 morning); it needs Diego himself (his hands, his Pro, his
   eye).** Nothing of it runs tonight: no flash, no staging or real backend; no task and no devcrew tester runs it. On
   a dev build the PM makes from the final SHA (`-DPROJECT_VER=0.0.99-pod`); this child builds and flashes nothing.
   What to try (the spec's Testing, "On a Pro"): a long card read to its end, pages turned both ways, Reply, Clarify,
   ✕, the bottom-edge swipe, the side button, a row tap in Notices. He should see: a card take the screen over an
   agent's screen; a 900 B card read to its end by dragging (the
   bottom fade at the start, both in the middle, the top one at the end; name, ✕, `k/N` and buttons still); pages turned
   both ways; ✕, the swipe up from the bottom edge and the side button each back to what was under; a pull down on the
   card doing nothing; Notices listing each card as an `asks` row and a tap opening its page; Clarify `Sending` then the
   agent's screen; Reply: the listening screen, a tap to send, the agent's screen; silence: `Again`; the side button
   during a Reply: the page; the cable pulled: the letter greys and both buttons dim, and nothing takes the screen. Then
   today's Pro firmware against this daemon: as today.

No new workflow, not even a temporary one, and no proposal: every host check above already runs in PR CI, and the
on-Pro check needs a person and a board.
