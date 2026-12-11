# The Pro's ✕ clears a Needs-you row everywhere (#5179) Implementation Plan

> **For agentic workers:** REQUIRED: execute this plan as docs/joining.md phase 3 says, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The Pro's top-right ✕ on a Needs-you card sends `needs.ignore {id}`. A card ends as `ignored`. A wait or a
pane question is hidden from every dial's list until its prompt is over. Nothing reaches the agent.

**Architecture:** Two halves that share no file. **Firmware** (`devices/harness-pro/firmware/`): a pure drop of the row in
`needs.c`, the ✕'s own action in the shared `pod/` card, the cable's feature bit and send, and the Pro app's wiring. With
no `needsIgnore` in the welcome, ✕ sets the card aside as it does today. **Daemon**, in the devices process
(`cli/src/cable/`, `cli/src/services/devices.ts`): `cableSession.ts` takes the message, `Notices.ignored` ends a card on
the `done` path, `Needs.ignore` puts a hidden mark on a `Wait`/`Pane` entry, and new counters count each clear. The core
does not change.

**Tech Stack:** C11 (ESP-IDF firmware, host tests with `-Wall -Wextra -Werror`), TypeScript (Vitest), Markdown.

**Spec:** `docs/plans/2026-12-11-pro-needs-ignore-design.md` (approved, corrected for the leader's answers of
2026-12-11: the after-send follow rule, no `reminder.closed()` on an ignore, a new count of the prompts the hook asked,
the Max's `POD_A_NEED_ASIDE` kept). Read both.

## Global Constraints

- The core (`cli/src/core/`) gets no change. No file the core loads changes (`cli/src/architecture.coreFiles.txt`).
- Nothing is added to the card's layout. The ✕ looks as it does today. There is no new visible copy, so no Naming System
  entry.
- The side button and the swipe up from the bottom edge keep calling `pod_card_aside`, unchanged.
- No ignore from the round dial, the Max, the Desktop or the CLI. The Max builds and its goldens are unchanged (Inbox
  design D13). The Inbox mode's page has no ✕ (Inbox design, "No ✕") and is unchanged.
- Cable: `{t:"needs.ignore", id}`, `id` 1..15 B, a row of the last `needs` frame sent to that session. Feature
  `needsIgnore` in `welcome.features`, beside `needs` and `needsText`, so 14 names at most to a Pro. The Pro reads at
  most 16.
- At most 4 presses a second a session. One log line at most once a second per word, never an id:
  `cable: needs.ignore · card|wait|pane|unknown|fast`.
- Every press, taken or refused, is answered at once with that session's `needs` list (`rowsFirst`, as a refused
  `clarify` is).
- A new `NoticeEnd`/`NoticeReason` `ignored`, not in `ANSWERED`. Log `[device] notice · ignored`. An ignored waiting card
  still ends its wait as `gone` (`waitEnded`), and `waitingOutcome` treats it as it treats `gone`.
- Counters `dial_needs_ignored_card`, `dial_needs_ignored_wait`, `dial_needs_ignored_pane`: no id, agent, line or app.
- Once only: an id that is gone, or already hidden, changes nothing and counts nothing.
- A wait's or a pane question's live `question` frame (round dial, Max face, the Pro's asking face) is not closed by an
  ignore.
- The page after an ignore follows the after-send rule in full (`ht_needs_replace`'s `may_follow(row, sent = true)`, as
  after a Reply that reached the agent; the leader, 2026-12-11): the next row that does not proceed, after the page
  first, then before it. That opens a row that waited in Notices alone (`BEHIND`) or was set aside (`ASIDE`) too, as in
  Diego's mockup ("→ next card"). A row that proceeds never follows, even one the person turned to. The follower opens
  by itself, `k/N` one less (the 0.7 s dead time applies). With no follower, the card screen closes to what is under it.
  Never the agent's face: the spec closes the screen, it does not follow `pod_card_reply_reached`.
- An ignore never calls `reminder.closed()` (the leader, 2026-12-11): that counts an agent's own `--done` as
  `dial_notice_reminder_closed`. The card leaves the reminder's view with the store; the ignore counters count it.

## Review Focus

These are the five inputs most likely to hurt a person that the spec's tests do not cover. Each has a test in the task
that owns the code.

1. **A double tap on ✕.** The second tap lands on the next page, which came by itself. It must not clear that card too:
   the 700 ms dead time holds it. Test: Task 4.
2. **A stale ✕.** The hit was drawn for row X, and a frame moved the page to Y before the lift. That ✕ must clear
   nothing, and Y stays. Test: Task 3.
3. **A `needs` frame already on its way** brings the ignored row back on the Pro for a moment. It must not take the
   screen or ring, and it goes with the answer's list. Test: Task 4.
4. **✕ on a card while another dial's Reply or Clarify on it is on its way** (claimed). The card goes as `ignored`, as a
   `--done` would. The send still goes as pinned (`claim`'s rule). It is counted once. Tests: Task 6 and Task 12.
5. **Two dials press ✕ on the same row in the same moment.** One clear, one count and one kind word in the log. The
   other press logs `unknown`. Both dials are answered with their list. Test: Task 12.

---

## Files

Firmware (Tasks 1–5) and daemon (Tasks 6–13) share no file. Task 14 is docs only.

| File | Task | Change |
|---|---|---|
| `devices/harness-pro/firmware/main/pod/needs.c`, `needs.h` | 1 | `ht_needs_drop`; the page's hand-on, shared with `ht_needs_replace` |
| `devices/harness-pro/firmware/test/test_needs.c` | 1 | its tests |
| `devices/harness-pro/firmware/main/cable/cable_features.c`, `.h`, `pro_cable.c`, `pro_cable.h` | 2 | `CABLE_FEATURE_NEEDS_IGNORE`, `pro_cable_needs_ignore_supported`, `pro_cable_needs_ignore` |
| `devices/harness-pro/firmware/test/test_pro_cable.c` | 2 | its tests |
| `devices/harness-pro/firmware/main/pod/pod_nav.h`, `pod_nav.c`, `pod_card.h`, `pod_card.c`, `home/ph_need.c`, `home/ph.h` | 3 | `POD_A_NEED_IGNORE`, `POD_FX_NEEDS_IGNORE`, `pod_card_t.ignore`, the ✕ hit |
| `devices/harness-max/firmware/main/app/max_app.c` | 3 | `case POD_FX_NEEDS_IGNORE:` in its no-op list (its `-Werror` switch) |
| `devices/harness-pro/firmware/test/test_pod_card.c`, `test_ph_need.c`, `test_pod_nav.c`, `pro_sim.c`, `pod_render.c` (name table only) | 3 | tests, name tables |
| `devices/harness-pro/firmware/main/app/pod_glue.c`, `pod_glue.h`, `pro_app.c` | 4 | `pod_ui_needs_on(…, ignore, …)`, the effect |
| `devices/harness-pro/firmware/test/test_ph_glue.c`, `test_pro_app.py`, `test_pro_voice_gate.py`, `stress_pro_app.c` | 4 | tests, cable fakes |
| `devices/harness-pro/firmware/test/pod_render.c`, `golden.sh`, `golden.txt`, `golden-liberation.txt` | 5 | two new screens, the baselines |
| `cli/src/cable/notices.ts`, `notices.spec.ts`, `dialUsage.spec.ts` (`waitingOutcome` only) | 6 | `ignored` |
| `cli/src/cable/needs.ts`, `needs.spec.ts` | 7 | hidden marks, `Needs.ignore`, `NeedsDial.kind` |
| `cli/src/cable/hosts/observed.ts`, `observed.spec.ts` | 8 | the per-prompt marker, a count of the prompts the hook asked |
| `cli/src/cable/needs.ts`, `needs.spec.ts`, `cli/src/services/devices.ts` (the one `waits` call) | 9 | a new prompt clears a wait's mark |
| `cli/src/lib/dialUsageContract.ts`, `dialUsageContract.spec.ts`, `backend/src/types/dialUsage.ts`, `cli/src/cable/dialUsage.ts`, `dialUsage.spec.ts`, `docs/product-measurement.md` | 10 | counters |
| `cli/src/cable/cableSession.ts`, `cableSession.spec.ts` | 11 | `needs.ignore`, `needsIgnore`, `CableHost.needsIgnore` |
| `cli/src/services/devices.ts`, `devices.spec.ts` | 12 | the host's `needsIgnore` |
| `cli/e2e/dialNeeds.e2e.ts` | 13 | end to end |
| `devices/harness-pro/docs/cable.md`, `docs/plans/2026-12-03-pro-notice-design.md` | 14 | docs |

---

### Task 1: The row leaves the Pro's list at once (`ht_needs_drop`)

**Effort:** high. **Depends on:** none.

**Files:** Modify `devices/harness-pro/firmware/main/pod/needs.h`, `needs.c`. Test: `devices/harness-pro/firmware/test/test_needs.c`.

**Interfaces:**
- Produces: `bool ht_needs_drop(ht_needs_t *n, const char *id, uint32_t now);` The row of `id` leaves the list.
  `count` and `total` drop by one. When it was the page, the page goes to the follower by the after-send rule
  (`follower(n, index, index - 1, true)`: the first row after it, then before it, that does not proceed, whatever its
  state), set `HT_NEED_OPENED` with `opened_ms = now` and `by_itself = true`. With no follower, no row is `OPENED` (each one
  `OPENED` becomes `ASIDE`, as in `ht_needs_replace`), so the caller closes the screen. `sending`, `again` and
  `line_id` of that row are cleared. Returns false when no row has that id, and changes nothing.

- [ ] **Step 1: Write the failing test** `drop_hands_on()` in `test_needs.c`, called from `main`, using the file's
  `start`/`frame`/`page_is`/`state`/`closed` helpers:
  - `start("aB")`, open `a` → `ht_needs_drop(&n, "a", 21000)`; `page_is("b")`, `state("b") == HT_NEED_OPENED`,
    `n.count == 1`, `n.total == 1`, `n.by_itself`, `n.opened_ms == 21000`.
  - `start("a")`, open `a`, drop `a` → `closed()`, `n.count == 0`, `n.total == 0`.
  - A frame of 2 rows with `total` 5 (`ht_needs_replace(&n, r, 2, 5, …)`), drop the page → `n.total == 4`.
  - `start("aBc")`, open `c`, drop `a` (not the page) → `page_is("c")`, `n.index == 1`, `state("c") == HT_NEED_OPENED`.
  - Drop an unknown id, then drop `a` twice → false, false on the second; the list is as before each false.
  - Open `a`, `ht_needs_send(&n, "a", HT_NEED_CLARIFY, "r1", …)`, set `again` and `line_id` to `a`, drop `a` →
    `!n.sending[0] && !n.again[0] && !n.line_id[0]`.
  - The after-send rule (the leader, 2026-12-11): `start("ab")` (`b` `BEHIND`, in Notices alone), and the same with
    `b` set to `HT_NEED_ASIDE`; open `a`, drop `a` → `page_is("b") && state("b") == HT_NEED_OPENED`, `n.by_itself`.
    `start("ba")`, open `a`, drop `a` → `page_is("b")` (the row before, when none is after).
  - Never to one that proceeds: the same `sent[]` table as the after-send cases in `test_needs.c` ("Never to one that
    proceeds, also one that was turned to"; `"apb"` → `b`, `"apq"` → none, `"bpaq"` → `b`, …; a letter from `p` on
    proceeds), with `start_read(rows, "a")` and, as there, the other rows `BEHIND` in one pass. Drop `a` → the page
    named, `OPENED`, or `closed()` with `state("p")` `ASIDE` when it was turned to and `BEHIND` when not.
  - `ht_needs_replace`'s existing cases (`test_needs.c` as is) still pass: the hand-on is shared, not copied.

- [ ] **Step 2: Run, expect a compile failure** (`ht_needs_drop` undeclared): `bash devices/harness-pro/firmware/test/run.sh`.

- [ ] **Step 3: Implement.** Work in place: `memmove` the rows after the dropped one. Do not copy the rows onto the stack;
  `run.sh` caps each frame of this code at 1 KB (`-Wframe-larger-than`), and `ht_needs_t` is near 4 KB. Move the tail of `ht_needs_replace`, from "the page went" to
  "every OPENED becomes ASIDE", into one `static` helper that both functions call, with the follow rule as a parameter.
  `ht_needs_replace`'s rule is unchanged. `ht_needs_drop` passes `sent = true` and always opens the follower (the
  Voice exception in `ht_needs_replace`, which leaves the follower as it was, is for a Voice's send alone). Add the header comment from Interfaces.

- [ ] **Step 4: Run** `bash devices/harness-pro/firmware/test/run.sh` → `test_needs` passes, and so does every other
  host test.

- [ ] **Step 5: Commit** (red test first, then the code): `test(pro): a cleared row leaves the list at once` / `feat(pro): ht_needs_drop`.

### Task 2: The cable's `needsIgnore` and `needs.ignore`

**Effort:** high. **Depends on:** none.

**Files:** Modify `devices/harness-pro/firmware/main/cable/cable_features.h`, `cable_features.c`, `pro_cable.h`,
`pro_cable.c`. Test: `devices/harness-pro/firmware/test/test_pro_cable.c` (the Pro's feature-parse tests live here,
`features_needs`; the spec's "`cable_features.c` test" is this file).

**Interfaces:**
- Produces: `CABLE_FEATURE_NEEDS_IGNORE = 1u << 6` (the daemon takes `needs.ignore`).
  `bool pro_cable_needs_ignore_supported(void);` is true when the welcome named both `needs` and `needsIgnore`.
  `bool pro_cable_needs_ignore(const char *id);` sends `{"t":"needs.ignore","id":…}` only when supported and `id` is
  1..15 B (`row_fits`). Otherwise it returns false and sends nothing.

- [ ] **Step 1: Write the failing tests** in `test_pro_cable.c`:
  - `features_needs`: `features_of("{\"features\":[\"needsIgnore\"]}") == CABLE_FEATURE_NEEDS_IGNORE`. `"needs.ignore"`
    and `"needsignore"` parse to 0. The 14 names the daemon now sends a Pro (today's 13 with `"needsIgnore"` after
    `"needsText"`) parse to today's mask plus `CABLE_FEATURE_NEEDS_IGNORE`. 17 names still parse to 0.
  - In the sends test beside `needs.text`: after `NEEDS_WELCOME` with `needsIgnore` added,
    `pro_cable_needs_ignore("c1") && nsent == 1 && !strcmp(sent[0], "{\"t\":\"needs.ignore\",\"id\":\"c1\"}")`. NULL,
    `""` and a 16 B id → false. A 15 B id → true. A welcome with `needs` alone, or with `needsIgnore` alone, gives
    `!pro_cable_needs_ignore_supported()` and `!pro_cable_needs_ignore("c1")`.

- [ ] **Step 2: Run, expect failure:** `bash devices/harness-pro/firmware/test/run.sh` (undeclared names).
- [ ] **Step 3: Implement** both as `pro_cable_needs_text` is written. Update the header comment on how many features the
  Pro reads.
- [ ] **Step 4: Run** `run.sh` → `test_pro_cable_*` passes.
- [ ] **Step 5: Commit:** red, then `feat(pro): needsIgnore and needs.ignore on the cable`.

### Task 3: The ✕ gets its own action in the shared card

**Effort:** xhigh. **Depends on:** Task 1.

**Files:** Modify `devices/harness-pro/firmware/main/pod/pod_nav.h`, `pod_nav.c`, `pod_card.h`, `pod_card.c`,
`home/ph_need.c`, `home/ph.h` (comment at :174), `devices/harness-max/firmware/main/app/max_app.c`,
`devices/harness-pro/firmware/test/pro_sim.c` (`ACTION[]`), `devices/harness-pro/firmware/test/pod_render.c` (the
`act[]` name table only). Test: `test_pod_card.c`, `test_ph_need.c`, `test_pod_nav.c`.

**Interfaces:**
- Consumes: `ht_needs_drop` (Task 1).
- Produces:
  - `POD_A_NEED_IGNORE`, right after `POD_A_NEED_ASIDE` in `pod_action_t` (the Pro's ✕). `pod_nav_act` ignores it.
  - `POD_FX_NEEDS_IGNORE`, appended to `pod_effect_t` (needs.ignore: `row` names the row, `agent` the row's agent).
  - `bool ignore;` in `pod_card_t`: the daemon takes `needs.ignore`. The owner sets it at each welcome; a zeroed card
    (the Max) has it false.
  - `pod_card_act(m, c, POD_A_NEED_IGNORE, hit_id, now, res)`:
    - With `c->ignore` false, or no page at all, it closes as `POD_A_NEED_ASIDE` does (an older daemon).
    - With `c->ignore` and a hit that is not the page (`pod_card_hit_page` NULL), it does nothing and returns true.
    - Otherwise: `ht_needs_drop(&m->needs, page->id, now)`, `m->revision++`, and
      `res->out = POD_FX_NEEDS_IGNORE(page agent, page id)`. If a page is `OPENED` after the drop, the card stays up with
      `res->drop` and `res->redraw` and the texts synced. Else `card_close`.
  - `POD_A_NEED_ASIDE` and its `pod_card_act` case stay as they are, unchanged in this item: they are the Max's ✕
    (`max_app.c:748`), and the Pro no longer emits them (the leader, 2026-12-11).
  - `ph_view_need`: the ✕ hit is `pod_hit_add_id(f, X_X, NAME_Y, X_W, X_H, POD_A_NEED_IGNORE, n->index, row->id)` when
    there is a row, else `pod_hit_add(…, POD_A_NEED_IGNORE, 0)`. It is still added last. No pixel changes.

- [ ] **Step 1: Write the failing tests:**
  - `test_pod_card.c`, new `card_act_ignore()`:
    - Card up on `c1` of `c1,c3`, both `take`, `C.ignore = true`. `act(POD_A_NEED_IGNORE, "c1", 2000)` →
      `R.out.fx == POD_FX_NEEDS_IGNORE`, `!strcmp(R.out.row, "c1")`, the agent is `c1`'s, `C.up`, `R.drop`,
      `ht_needs_page(&M.needs)->id` is `c3`, `M.needs.count == 1`, and `M.needs.total` is one less.
    - The last row → `!C.up`, `R.drop`, `R.out.fx == POD_FX_NEEDS_IGNORE`.
    - A stale hit (`"c9"`, or `c1` after a turn to `c3`) → returns true, `R.out.fx == POD_FX_NONE`, the list unchanged.
    - `C.ignore = false` → `!C.up`, `R.out.fx == POD_FX_NONE`, the row still in the list (set aside, today's ✕).
    - During a Reply's scene → `pod_card_act` returns false (the existing `replying` rule).
  - `card_act_scene()`/`card_act_aside()` keep their `POD_A_NEED_ASIDE` cases (the Max's).
  - `test_ph_need.c`: `page_two_buttons`, `page_answer_in`, `page_proceeding`, `page_offline`, `card_over_stack`:
    the ✕ hit is `POD_A_NEED_IGNORE` with `id` the page's row and `arg` its index, at `612, 24, 84, 56`. No
    `POD_A_NEED_ASIDE` hit is drawn. `page_reply_scene` and `needs_page_header` (the Inbox mode) draw neither.
  - `test_pod_nav.c` `nav_test_need_actions_are_hits`: `POD_A_NEED_IGNORE` added to `hits[]`.
- [ ] **Step 2: Run, expect failure:** `bash devices/harness-pro/firmware/test/run.sh`. Also
  `bash devices/harness-max/firmware/test/run.sh`, which must still build and pass after Step 3.
- [ ] **Step 3: Implement** the Interfaces above. Add `[POD_A_NEED_IGNORE] = "need_ignore"` to `pro_sim.c` `ACTION[]`,
  and `"NEED_IGNORE"` after `"NEED_ASIDE"` in `pod_render.c` `act[]`. Add `case POD_FX_NEEDS_IGNORE:` to `max_app.c`'s
  no-op list. Update `pod_card.h`'s `pod_card_act` comment and `ph.h:174`.
- [ ] **Step 4: Run** both `run.sh` → pass. `bash devices/harness-pro/firmware/test/golden.sh --check` → match (no pixel
  moved). `bash devices/harness-max/firmware/test/golden.sh --check` → match.
- [ ] **Step 5: Commit:** red, then `feat(pro): the card's ✕ is its own action`.

### Task 4: The Pro app sends it, with the daemon's word

**Effort:** xhigh. **Depends on:** Task 2, Task 3.

**Files:** Modify `devices/harness-pro/firmware/main/app/pod_glue.h`, `pod_glue.c`, `pro_app.c`. Test:
`devices/harness-pro/firmware/test/test_ph_glue.c`, `test_pro_app.py`; fakes in `test_pro_voice_gate.py`,
`stress_pro_app.c`.

**Interfaces:**
- Consumes: `pro_cable_needs_ignore_supported`, `pro_cable_needs_ignore` (Task 2). `pod_card_t.ignore`,
  `POD_A_NEED_IGNORE`, `POD_FX_NEEDS_IGNORE` (Task 3).
- Produces:
  - `void pod_ui_needs_on(pod_ui_t *, bool needs, bool text, bool ignore, uint32_t now_ms);` sets
    `u->nav.card.ignore = needs && ignore` after `pod_card_needs_on`.
  - `pro_app_needs_on(needs, text)` (signature unchanged, so `max_app.c` and `pro_cable.c` do not change) passes
    `pro_cable_needs_ignore_supported()`.
  - `perform`: `case POD_FX_NEEDS_IGNORE: pro_cable_needs_ignore(o->row); break;`. A send that fails changes nothing more:
    the row stays gone on this Pro until the next frame (spec, Design 9).

- [ ] **Step 1: Write the failing tests:**
  - `test_ph_glue.c`: `needs_fresh()` keeps `ignore` false (an older daemon), and its existing ✕ tests stay as that
    case: rename `x_aside` to `x_aside_older_daemon`; `dead_time` is unchanged. Update every `pod_ui_needs_on` call to
    the new signature. New `needs_ignoring()` is `needs_fresh()` with `ignore` true. New tests:
    - `x_ignore_next`: as `card_short` with `needs_ignoring()` and `feed(3, (ht_need_t[]){C1, C3, C2}, 1000)`, the
      card up on `c1`. `tap_(X_TAP, 2000)` returns
      `fx == POD_FX_NEEDS_IGNORE` with `row "c1"` and `agent "a2"`. `pod_ui_card_up(&U)`, `page_id()` is `c3`, and
      `U.model.needs.total == 2`.
    - `x_ignore_notices_row` (the after-send rule): `feed(2, (ht_need_t[]){C1, C2}, 1000)` (`C2` has no `take`: it
      waits in Notices alone), the card up on `c1`. The ✕ → `pod_ui_card_up(&U)`, `page_id()` is `c2`, and no ring.
    - `x_ignore_last`: `card_short` with `needs_ignoring()` → after the tap `!pod_ui_card_up(&U)`, and the agent's room
      is under it, as `x_aside` asserts today (not the agent's face).
    - `x_ignore_double_tap` (Review Focus 1): after `x_ignore_next`'s tap (lifted at 2050, so `c3` came by itself then),
      `render(2100)`; `tap_(X_TAP, 2600)` returns `POD_FX_NONE` and `page_id()` is still `c3`. `tap_(X_TAP, 2750)`
      (+700 ms) returns `POD_FX_NEEDS_IGNORE` for `c3`.
    - `x_ignore_frame_in_flight` (Review Focus 3): for both the next-page and the last-row case, after the ✕, `feed` the
      old list with `c1` (`take`, no `ring`, as any frame after its first) at +50 ms. The page shown does not change,
      `pod_ui_needs_take` at +60 ms takes nothing, and `pod_ui_needs` returns no ring. Then `feed` the list without
      `c1` at +100 ms → `c1` is not in `U.model.needs`.
    - The side button (`pod_ui_card_aside`) and `bottom_edge_aside` with `ignore` true still set aside: the row stays,
      no effect.
  - `test_pro_app.py`: a fake `pro_cable_needs_ignore_supported` (settable) and `pro_cable_needs_ignore` (records ids,
    `CHECK(LOCK_DEPTH == 0)`). With it supported, a ✕ tap sends `needs.ignore` once for the page's row, outside the
    lock. A keepalive `pro_app_needs_on` with it unsupported makes the next ✕ set aside and send nothing.
  - `test_pro_voice_gate.py`, `stress_pro_app.c`: add the two fakes (false; and `rnd`-driven for the stress) so they
    link.
- [ ] **Step 2: Run, expect failure:** `bash devices/harness-pro/firmware/test/run.sh`.
- [ ] **Step 3: Implement** the Interfaces above.
- [ ] **Step 4: Run** `run.sh` (it runs `test_pro_app.py`, `test_pro_voice_gate.py` and `test_pro_sim.sh`) and
  `bash devices/harness-pro/firmware/test/stress_pro_app.sh` → pass.
- [ ] **Step 5: Commit:** red, then `feat(pro): ✕ sends needs.ignore to a daemon that takes it`.

### Task 5: The gallery: the screens after an ignore

**Effort:** high. **Depends on:** Task 3. Run it on macOS arm64, where the baselines are recorded.

**Files:** Modify `devices/harness-pro/firmware/test/pod_render.c` (`need_screen`, the usage comment), `golden.sh`
(`screens`), `golden.txt`, `golden-liberation.txt`.

**Interfaces:** Consumes `pod_card_act(…, POD_A_NEED_IGNORE, …)` and `pod_card_t.ignore` (Task 3).

- [ ] **Step 1: Add the screens:**
  - `need:ignored`: `needs_fixture`. Open `n2`, then `n1` (both `OPENED`), with `N.card.up = true` and
    `N.card.ignore = true`. Then `pod_card_act(&M, &N.card, POD_A_NEED_IGNORE, "n1", T0, &r)`. It draws `n2`'s page
    with `k/N` one less than `need:short`'s.
  - `need:ignored:last`: `n1` alone in the list, the card up over fw's screen, the same act. It draws fw's agent screen
    with no band.
  - Add both to `golden.sh`'s `screens`, after `need:reply`.
- [ ] **Step 2: Check** `bash devices/harness-pro/firmware/test/golden.sh --check` → exit 1, naming only the 10 new
  lines (`need:ignored@…`, `need:ignored:last@…`).
- [ ] **Step 3: Record** `bash devices/harness-pro/firmware/test/golden.sh` and
  `PRO_FONT=fonts/LiberationSans-Regular.ttf bash devices/harness-pro/firmware/test/golden.sh` (as `ci.yml`'s `pro-golden`). Each
  baseline gains exactly 10 lines. `git diff` shows no other line changed. Render both screens to PNG with
  `pod_render.py`, look at them, and attach them for the PR.
- [ ] **Step 4: Run** `golden.sh --check` with each font → match.
- [ ] **Step 5: Commit** (no red test; a baseline): `test(pro): the gallery's screens after ✕`.

### Task 6: A card ends as `ignored`

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/cable/notices.ts`. Test: `cli/src/cable/notices.spec.ts`, `cli/src/cable/dialUsage.spec.ts`
(`waitingOutcome` only).

**Interfaces:**
- Produces: `NoticeEnd` and `NoticeReason` gain `'ignored'`, and `NOTICE_REASON.ignored = 'ignored'`. `noCloses()`
  gains `ignored: 0`. `ANSWERED` is unchanged. `Notices.ignored(id: string): boolean` = `dropOne(id, 'ignored')`
  ("The person cleared that card from a dial (needs.ignore): it goes as a `--done` one goes, and its agent is told
  nothing. Whether it was there.").

- [ ] **Step 1: Write the failing tests:**
  - `notices.spec.ts`: a waiting card, `ignored(id)` → true. `list()` lacks it. `deps.close` and `deps.changed` are
    called once each. `deps.closed` gets end `'ignored'`. The log has `[device] notice · ignored` and the day line
    ends `· ignored 1`. `closes().ignored === 1`, and `noticeAnswered('ignored') === false`. A second `ignored(id)` and
    an unknown id → false, and no count or log. A card claimed by a send (`claim(id)` held): `ignored(id)` → true and
    it goes; the claim's release afterwards throws nothing; `replied(id)` → false (Review Focus 4).
  - `dialUsage.spec.ts`: for every `DIAL_WAITING_AGENTS` agent and `prompted` true or false,
    `waitingOutcome(agent, 'ignored', prompted, ms) === waitingOutcome(agent, 'gone', prompted, ms)`.
  - Every existing spec that matches the day line in full: add `· ignored 0`.
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/cable/notices.spec.ts src/cable/dialUsage.spec.ts`.
- [ ] **Step 3: Implement.** Then `npx tsc --noEmit -p .` names any other `Record<NoticeEnd|NoticeReason, …>` (none outside
  `notices.ts` today).
- [ ] **Step 4: Run** the same specs → pass.
- [ ] **Step 5: Commit:** red, then `feat(devices): a card ends as ignored`.

### Task 7: A wait's or a pane's row hidden until its prompt is over

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/cable/needs.ts`. Test: `cli/src/cable/needs.spec.ts`.

**Interfaces:**
- Produces:
  - `Wait` (and so `Pane`) gains `hidden?: true`.
  - `ignore(id: string): 'wait' | 'pane' | undefined` marks the live, unhidden `Wait` or `Pane` entry of that id as
    hidden and returns its kind. It returns undefined when there is no such entry, or it is hidden already.
  - `waitRows()`/`paneRows()` skip hidden entries. A pane's mark goes with its entry (`paneClosed`, a new request). A
    wait's goes when its agent leaves `open`.
  - `NeedsDial.kind(id: string): NeedRow['kind'] | undefined` is the kind of that row in the last frame sent, from a
    map filled with `texts` in `frame()` and cleared in `greeted()` (at most 8).

- [ ] **Step 1: Write the failing tests** in `needs.spec.ts`:
  - A wait, then `ignore(id)` → `'wait'`; `rows()` lacks it; a second `ignore(id)` → undefined.
  - `waits()` again with the same text → still hidden. The agent out of `open` and back → a new id, shown.
  - A pane, then `ignore` → `'pane'`, hidden. `pane()` with the same request → still hidden. A new request → shown with
    a new id. `paneClosed` then the same request again → shown.
  - A card's id or an unknown id → undefined.
  - `NeedsDial.frame` of a card, a wait and a pane, then `kind()` of each → `'card'`, `'wait'`, `'pane'`. Not in the last
    frame → undefined. After `greeted()` → undefined.
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/cable/needs.spec.ts`.
- [ ] **Step 3: Implement.** `waits()`'s signature does not change here (Task 9 changes it).
- [ ] **Step 4: Run** the spec and `cd cli && npx tsc --noEmit -p .` → pass.
- [ ] **Step 5: Commit:** red, then `feat(devices): an ignored wait or pane row is hidden until its prompt is over`.

### Task 8: The per-prompt marker of an outside agent's wait

**Effort:** medium. **Depends on:** none.

**Files:** Modify `cli/src/cable/hosts/observed.ts`. Test: `cli/src/cable/hosts/observed.spec.ts`.

**Interfaces:**
- Produces: `promptsAsked(agentId: string): number`, the count of the prompts its hook asked: a new `Entry.prompts`,
  +1 in `asked()` alone (the leader, 2026-12-11). Not `Entry.heard`: that also counts the `Notification` hook about 6 s
  after each Claude Code permission prompt (`dialNeeds.e2e.ts:390`), and would bring an ignored wait back.

- [ ] **Step 1: Write the failing test** in `observed.spec.ts`. After the first `asked` → `promptsAsked(id) === 1`. A
  second `asked` with the same summary and no clear → 2. The `Notification` that follows a prompt (`needs-input`) and
  a post-tool hook leave it at 2, while `heard` grows. Unknown agent → 0.
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/cable/hosts/observed.spec.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit:** red, then `feat(devices): count each prompt a wait's hook reports`.

### Task 9: A new prompt clears a wait's mark

**Effort:** high. **Depends on:** Task 7, Task 8.

**Files:** Modify `cli/src/cable/needs.ts`, `cli/src/services/devices.ts` (`showWaits`' one `needs.waits` call). Test:
`cli/src/cable/needs.spec.ts`.

**Interfaces:**
- Consumes: `Wait.hidden`, `Needs.ignore` (Task 7); `promptsAsked` (Task 8).
- Produces: `waits(open: ReadonlyMap<string, { text: string; prompt: number }>, shown: boolean, unheard: boolean, quiet: ReadonlySet<string>): void`.
  A wait entry keeps `prompt`. One whose `prompt` differs from what it keeps drops `hidden` and keeps the new value. Its
  id and `newAt` are unchanged, as for any new prompt on a wait still open today, so it comes back with no ring and no
  take. `showWaits` passes
  `{ text: observed.waitingOn(id) || 'Waiting for you', prompt: observed.promptsAsked(id) }`.

- [ ] **Step 1: Write the failing test** in `needs.spec.ts`. A wait is ignored. `waits()` with the same text and the
  same `prompt` → still hidden. The same text with `prompt + 1` → back in `rows()` under its id, with its `newAt`. An
  unhidden wait whose `prompt` changes keeps its id and `newAt` (today's behaviour).
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/cable/needs.spec.ts`.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Run** `npx tsc --noEmit -p .`, `npx vitest run src/cable/needs.spec.ts src/services/devices.spec.ts` → pass.
- [ ] **Step 5: Commit:** red, then `feat(devices): a new prompt brings an ignored wait back`.

### Task 10: The counters

**Effort:** high. **Depends on:** Task 6 (`dialUsage.spec.ts`).

**Files:** Modify `cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts` (byte for byte the same),
`cli/src/cable/dialUsage.ts`, `docs/product-measurement.md`. Test: `cli/src/lib/dialUsageContract.spec.ts`,
`cli/src/cable/dialUsage.spec.ts`.

**Interfaces:**
- Produces:
  - `export const DIAL_NEEDS_ROW_KINDS = ['card', 'wait', 'pane'] as const`, with a comment on what each kind is.
  - In `DIAL_DEVICE_METRICS`, after the `dial_notice_waiting_*` block, a commented line citing the design and
    `...DIAL_NEEDS_ROW_KINDS.map(k => \`dial_needs_ignored_${k}\` as const)`. No `_installation_days` flag: the spec
    names exactly these three.
  - `DialUsage.needsIgnored(kind: typeof DIAL_NEEDS_ROW_KINDS[number]): void` → `add(\`dial_needs_ignored_${kind}\`)`.
- [ ] **Step 1: Write the failing tests:** `dialUsageContract.spec.ts` checks the three names are in
  `DIAL_DEVICE_METRICS` and `DIAL_USAGE_METRICS`, are not flags, and pass the existing name rules. `dialUsage.spec.ts`:
  `needsIgnored('wait')` twice → the sink got `dial_needs_ignored_wait` twice and nothing else.
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts`.
- [ ] **Step 3: Implement.** `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`. In
  `docs/product-measurement.md`'s "The dial's counts" table:
  - Add a row: *Do people clear Needs you rows?* | `dial_needs_ignored_<card|wait|pane>` | each row a Pro's ✕ cleared,
    by kind. A second press, or one from another dial, counts nothing. A card ends `ignored`, and an ignored waiting
    card's wait ends as gone. Bounds and what is never in it (ids, agents, lines, apps).
  - In the waiting-cards row, add that an ignored waiting card counts its wait as gone.
- [ ] **Step 4: Run** the specs, `cd backend && npx vitest run src/types/dialUsage.test.ts`, and
  `cmp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts` → pass, identical.
- [ ] **Step 5: Commit:** red, then `feat(devices): count each Needs you row a dial cleared`.

### Task 11: The session takes `needs.ignore`

**Effort:** xhigh. **Depends on:** Task 7 (`NeedsDial.kind`).

**Files:** Modify `cli/src/cable/cableSession.ts`. Test: `cli/src/cable/cableSession.spec.ts` (inside "the Needs you
rows": "the capability", and a new `describe('needs.ignore (docs/plans/2026-12-11-pro-needs-ignore-design.md)')`).

**Interfaces:**
- Consumes: `NeedsDial.kind(id)` (Task 7).
- Produces:
  - `CableHost.needsIgnore?(id: string, kind: NeedRow['kind']): boolean`. The person cleared that row from a dial: a
    card goes as `ignored`, and a wait or pane question is hidden from every dial until its prompt is over. Nothing
    reaches its agent. It returns true when this press cleared the row, and false when the row was gone or cleared
    already.
  - Welcome: `...(this.needs && this.host.needsIgnore ? ['needsIgnore'] : [])`, right after `'needsText'`.
  - `case 'needs.ignore': await this.needsIgnore(msg.id); return`.
  - `private async needsIgnore(id: unknown): Promise<void>`, in this order:
    1. Past 4 a second a session → log `fast`.
    2. Else `kind = this.needs && typeof id === 'string' ? this.needsDial.kind(id) : undefined`. With no kind → log
       `unknown`. Else `host.needsIgnore(id, kind)`: true → log the kind; false → log `unknown`.
    3. Every way, then `await this.rowsFirst()`.
  - Logs come from `logNeedsIgnore(word, now)`, at most once a second per word. The pacing and the once-a-second log
    are shared with `needsText` through one private helper each, so there is one way to pace a dial's asks.
    `NEEDS_IGNORE_PER_SECOND = 4`.

- [ ] **Step 1: Write the failing tests:**
  - "the capability": "needsText is an eleventh name, beside needs alone" becomes "needsIgnore is a twelfth name, after
    needsText": `[...NINE.slice(0, 8), 'needs', 'needsText', 'needsIgnore', 'settings']`, and `ROUND` still gets `NINE`.
    "every name a welcome can carry is 13" becomes 14, with `'needsIgnore'` after `'needsText'`, still ≤ 16. A new case:
    a host with no `needsIgnore` names `needs` and `needsText` and not `needsIgnore`.
  - With `desk({ needsIgnore })` (a `vi.fn` returning true) and rows of a card, a wait and a pane, for each id:
    `port.say({ t: 'needs.ignore', id })` → `needsIgnore` is called with `(id, kind)`, the next sent frame is `needs`,
    and the log has `cable: needs.ignore · <kind>` with no id.
  - The host answers false (gone or hidden), an id not in the last frame, a non-string id, and a session greeted
    without `needs` → `unknown` is logged. The host is not called (but the first case), and each is answered with
    `needs` when the session says needs.
  - A fifth press within 1 s → `fast`, no host call, still answered with `needs` (spec, Design 9). The words repeated within 1 s
    log once.
  - Nothing reaches an agent: after each press, `sendReply`, `clarify`, `answer`, `bringAgent`, `focus`, the voice
    routes and `spoke` are not called, and no `question.close` is sent. A round dial's `question` frame for a pane
    question stays open (no `question.close`) after another session's press on its row.
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/cable/cableSession.spec.ts -t "needs"`.
- [ ] **Step 3: Implement** the Interfaces above.
- [ ] **Step 4: Run** `npx vitest run src/cable/cableSession.spec.ts` → pass.
- [ ] **Step 5: Commit:** red, then `feat(devices): a dial's needs.ignore`.

### Task 12: The devices process clears the row

**Effort:** xhigh. **Depends on:** Tasks 6, 9, 10, 11 (and so 7 and 8).

**Files:** Modify `cli/src/services/devices.ts`. Test: `cli/src/services/devices.spec.ts`.

**Interfaces:**
- Consumes: `Notices.ignored` (6), `Needs.ignore` (7), the waits' marker (9), `usage.needsIgnored` (10),
  `CableHost.needsIgnore` (11).
- Produces:
  - The host's `needsIgnore(id, kind)`. A card is cleared with `notices.ignored(id)`, inside `part.call('notices', …)`
    as `noticeDone` does. A wait or pane is cleared when `needs.ignore(id) === kind`, then `needsChanged()`. Cleared →
    `count((usage) => usage.needsIgnored(kind))` and true. Else false, nothing counted.
  - A card's clear does not call `reminder.closed()` (the leader, 2026-12-11): that stays the agent's own `--done`
    alone, counted as `dial_notice_reminder_closed`. The card leaves the reminder's view with the store.
- [ ] **Step 1: Write the failing tests** in `devices.spec.ts`, with its existing fakes (a dial session that says
  `needs`):
  - A card's `needsIgnore` → true. `--list` (noticeList) lacks it. Its `question.close` goes to a non-needs dial. The
    log has `[device] notice · ignored`. The usage sink has `dial_needs_ignored_card` once, and its wait ended `gone`.
    No route, `replySends`, observed send, pane write or core input was called.
  - An outside wait's `needsIgnore` → true, and gone from the next `needRows()`. The same prompt reported again (same
    `promptsAsked`) → still gone. A new prompt with the same text → back. The prompt cleared → gone, with no count. The
    question frame to a round dial is not closed.
  - A pane question's `needsIgnore` → hidden until `paneClosed`, and its question frame is not closed.
  - Review Focus 5: two sessions call `needsIgnore` for one row in turn → true then false, one count.
  - Review Focus 4: a card claimed by a Reply on its way → it goes as `ignored`, the send still completes as pinned, and
    one count.
  - An ignored card is not the agent's close: `dial_notice_reminder_closed` is not counted, and the agent's next stop
    is not reminded of that card (it is gone from the store).
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/services/devices.spec.ts -t "ignore"`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx tsc --noEmit -p .`, `npx vitest run src/services/devices.spec.ts src/cable`, then
  `npm run test:core` (100% for `devices.ts`) → pass.
- [ ] **Step 5: Commit:** red, then `feat(devices): ✕ on a dial clears the row everywhere`.

### Task 13: End to end, on the real daemon

**Effort:** high. **Depends on:** Task 12.

**Files:** Modify `cli/e2e/dialNeeds.e2e.ts`.

- [ ] **Step 1: Write the failing cases** with the file's harness (`freshHearing`, `plugged`, `startOutside`, `rung`,
  `InOrca`, `row`, `rowGone`, `listAgain`, `mod`, `notify`, `closed`, `logHolds`). `listAgain` is the barrier for
  what must not happen; there are no fixed sleeps.
  - "✕ on a card clears it on every dial, ends it as ignored, and nothing reaches its agent". Two dials say needs and
    get `needsIgnore`. Ring a waiting card from an outside Claude Code (`startOutside`, `rung`), with its mod listening
    (`mod`). Dial A sends `{t:'needs.ignore', id}`. Both dials get the row gone (`rowGone`). `notify(…, ['--list'])`
    prints nothing. `closed(d, 'ignored')`. After `listAgain` on both dials, the mod's `taken` is empty. A second press
    from dial B is answered with its list and changes nothing more: `closed(d, 'ignored', 1)` still holds.
    `logHolds(d, id, sessionId)`.
  - "✕ on an outside permission prompt hides its row until a new prompt, and the prompt stays live". As the permission
    prompt case (`InOrca`, `claude.asked('printf hi')`), the row comes. Ignore it → `rowGone` on both dials. Its
    `claude.hook('Notification', …permission_prompt…)` does not bring it back (`listAgain` is `[]`: the marker counts
    the prompts asked, not every hook). A second
    `claude.asked('printf hi')` brings it back under its id with no ring. `Stop` → gone. No `question` frame and no
    input to the session meanwhile.
- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts -t "✕"`.
- [ ] **Step 3:** No product code. A failure here is a bug in Tasks 6–12: fix it there with its red test.
- [ ] **Step 4: Run** the file whole → pass.
- [ ] **Step 5: Commit:** `test(devices): ✕ end to end`.

### Task 14: The cable doc and the Pro's design doc

**Effort:** medium. **Depends on:** none. Docs only: no red test, one commit.

**Files:** Modify `devices/harness-pro/docs/cable.md`, `docs/plans/2026-12-03-pro-notice-design.md`.

- [ ] **Step 1: `cable.md`.**
  - Section 2 gets a `needs.ignore` paragraph and table, after `needs.text`. Use the spec's Cable table verbatim: the
    feature, the message, the answer. Then the daemon's rules: a card ends `ignored`, and a wait or pane question is
    hidden until its prompt is over. Nothing reaches the agent. Once only. 4 a second. The log words. Every press is
    answered with the list. An older daemon names no `needsIgnore`, and the Pro's ✕ sets aside.
  - "13 names" becomes 14 at :82, :130 and :241.
  - The Pro's sends list (:314) gains `needs.ignore`.
- [ ] **Step 2: `2026-12-03-pro-notice-design.md`.**
  - Row 12 becomes "Set aside (swipe up from the bottom edge, side button)".
  - A new row 12a: "✕ | with a daemon that names `needsIgnore`: the row goes from every dial; the next row opens as
    after a Reply that reached the agent, even one that waited in Notices alone, `k/N` one less, else back to what is
    under it; with an older daemon, as row 12 (#5179, Diego's pick B)".
  - "What Diego decided" (:21) gets a line for the ✕ change (#5179, pick B). ":194 ✕ sets aside" becomes the ✕'s new rule.
  - The Testing lists (:311, :324) name `POD_A_NEED_IGNORE` and the two new screens (`need:ignored`,
    `need:ignored:last`).
  - The layout lines (:173) are unchanged.
- [ ] **Step 3: Commit:** `docs(pro): ✕ clears the row everywhere`.

---

## Dependencies

| Task | Depends on |
|---|---|
| 1, 2, 6, 7, 8, 14 | none |
| 3 | 1 |
| 4 | 2, 3 |
| 5 | 3 |
| 9 | 7, 8 |
| 10 | 6 |
| 11 | 7 |
| 12 | 6, 9, 10, 11 |
| 13 | 12 |

Firmware (1–5) and daemon (6–13) run in parallel. The longest chains are four tasks, all on the daemon side:
7 → 9 → 12 → 13, 8 → 9 → 12 → 13, 6 → 10 → 12 → 13 and 7 → 11 → 12 → 13. On the firmware side: 1 → 3 → 4 and
1 → 3 → 5.

## Verification

**Before the PR (needs the leader):** the spec's Design section names its reviewed revision and reviewer
(`Reviewed revision: ______ Reviewer: ______` is blank today; [design rules](../feature-design-rules.md#design-checklist-copy-into-the-spec)).

**Local gates** (`python3 scripts/local-checks.py --list <paths>` for this branch's paths names `cli-core`): run
`python3 scripts/local-checks.py --run` from a clean worktree at the final commit on the Mac Studio, and paste its
output into the PR. That is `npm run test:core`: `cli/src/services/devices.ts` at 100%.

**What PR CI does not run, for these areas:**
- CLI coverage gate `test:core`: run as above. The other gates (`test:harnessd`, `test:resume`, …): none, as no file
  they cover changes.
- CLI serial, PTY and login-shell specs: none. No serial-link, shell or process-image code changes (`cableSession.ts`'s
  message handling is not the serial link).
- The full CLI end to end: none. PR CI runs this PR's `dialNeeds.e2e.ts`, plus the files its paths select:
  `deviceNotify`, `dialUsage`, `deviceStopLook` and `hardwareWatch` (devices.ts, observed.ts), the six `dialAppEval*`
  files and `dial-hosts` (`cli/src/cable/hosts/`), and `windows-e2e` x64 (`cli/src/cable/`).
- Pro goldens with the default font: PR CI's `pro-golden` checks `golden-liberation.txt` only. Run
  `bash devices/harness-pro/firmware/test/golden.sh --check` (and with `PRO_FONT` Liberation) on macOS arm64 at the final
  commit. Also run the Max's `golden.sh --check`; PR CI runs `max-golden` too.
- Codex hook trust, `test:guest-real`, Desktop on macOS, the VS Code extension, Harness Device and OS images: none. No
  file in their areas changes.

**End to end, isolated:** Task 13's cases on the real daemon in an `IsolatedDaemon` with a fake dial and the fake
backend ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)). They run in PR CI (`linux-e2e`).
Locally: `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts`. There is no workflow to run
by hand for this.

**On a real Pro (needs the PM or the leader: after merge, the CLI with this change on the Mac Studio, and the PM's Pro
OTA).** Use test agents only, in scratch folders, not the user's own work. Check each of these:
1. Two `harness device notify --waiting` cards from a test agent. ✕ on the first: the second card's page shows with
   `k/N` one less. A second dial on that Mac (a round dial or a Max) no longer has the first row.
   `harness device notify --list` lacks it. The agent's terminal got nothing, and its next stop is not reminded of it.
2. Two cards, the second set aside with the side button (in Notices alone). ✕ on the first: the second opens.
3. ✕ on the last card: the card screen closes to what was under it, and the band is gone.
4. A test outside Claude Code's permission prompt: its row → ✕ → gone on every dial, and the prompt is still live in its
   app, and its row stays gone past the `Notification` hook a few seconds later. Answer it there. A new prompt shows
   its row again.
5. The side button and the swipe up from the bottom edge still set aside: the row stays in Notices.
6. A double tap on ✕ clears one card, not two.
7. The devices log has `cable: needs.ignore · card` / `· wait` and `[device] notice · ignored`, with no id, name or line.

**Not on GitHub, for later PRs (Found, not done):** no workflow drives a real Pro. The host Pro sim
(`test_pro_sim.sh`, run by `firmware-checks`) is the nearest.

## Open questions

None. The leader answered the draft's four on 2026-12-11; the tasks above follow those answers.
