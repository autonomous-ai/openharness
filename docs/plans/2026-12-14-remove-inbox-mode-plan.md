# Remove Inbox mode from every board (#5339): implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the Inbox mode from the Harness Pro, the Harness Max, the daemon and the Device app. Each device keeps
only Pets, and Pets' pixels stay exactly as they are.

**Architecture:** First the Max is restored to `dc9020a956^` (one cherry-pick). Next the Pro's firmware is cut back in
order. Task 2 removes the ways into the mode: the `screen` setting, booting into the stored mode, and the `recents`
frame. That leaves the mode unreachable. Tasks 3 to 6 then delete the dead code from the outside in: the glue and the
app, then the views and goldens, then the art, then the model and the nav. Every commit compiles. After the firmware,
the daemon drops `screen`, `recents` and the needs rows' `.app`. The Device app drops its Screen menu. The docs go last.

**Tech Stack:** C11 firmware, host-tested by `run.sh` under ASan/UBSan, plus golden hashes. Python generators and tests
(Pillow). TypeScript daemon tested with vitest, plus zod. The Device app is Rust/Tauri and runs its cargo tests in CI
only.

**Spec:** `docs/plans/2026-12-14-remove-inbox-mode-design.md`. Read it with this plan. Its "What goes" and "What stays"
lists are the scope.

## Global Constraints

- **Where to work.** Work in `/Users/macstudio5/harnesses/openharness-wt/remove-max-inbox` on branch
  `fix/5339-remove-max-inbox`, based on `origin/main` `e57b199d5e`; #5337 is `dc9020a956`. Never work in the shared
  clone.
- **Load.** The Mac is shared. Every test command runs with `HARNESS_TEST_WORKERS=4`, or with at most 4 workers or
  jobs. Never start parallel floods of new executables.
- **Node.** Locally, use `export PATH=$HOME/.local/node22/bin:$PATH`. CI's cli-core runs on Node 24.22.2.
  `cli/node_modules` is absent in this worktree: clone it with `cp -c -R` from a checkout whose `cli/package-lock.json`
  matches; never `npm ci` or install.
- **Device app.** This Mac has no cargo, so the Device app's Rust tests and its Linux e2e run in CI only.
- **Deleting files.** Delete with `git rm`. Never use `rm`.
- **Pets goldens.** The 938 Pets lines of `test/golden.txt` and of `test/golden-liberation.txt` stay byte for byte.
  Only the 215 `needs:` lines of each file go.
- **Naming trap.** "Inbox" is also the name of Pets' Notices screen: `ph_inbox.c`, `POD_V_INBOX`, `POD_A_INBOX`, the
  `inbox*` goldens, and "the Inbox" in pod_glue.h:50/95/206 and pod_nav.h:166. All of these stay.
  - Only the Inbox *mode* goes. The code also calls it "the Needs mode": `needs:*`, `POD_MODE_NEEDS`, `ph_needs_*`.
  - Pets' `need:*` card screens and its `Recent` tab (`POD_TAB_RECENT`, `pod_model_recent`) also stay.
- **Kept seams** (spec, "What stays"):
  - The `clock` frame, `pod_wall_t`, `pod_clock_local`, `pod_xmas_on`, `pro_app_wall` and `handle_clock`.
  - `ph_ink.c`, without `ph_stroke45`.
  - `pod_model_tab_agents`, `pod_fmt_age`, `pod_home_working`, `pod_model_random`, `ph_engine_tint`, `ph_tab_engine`,
    `ph_working_mark` and `pod_clock.c`.
  - `ageS` stays on the wire and is still validated.
- **Nothing left behind.** When a reader goes, its comment, include, stub and test go with it. A kept comment that names
  a removed thing is reworded to say why the code is as it is.
- **Commits.** Use the subjects given below. End every commit with the builder's `Harness-Agent:` line and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `git add` only the files the task names, and read the file
  list in `git status` before committing.
- **Base.** The branch starts at `e57b199d5e`. Between `dc9020a956` and it, `main` touched only two files this plan also
  touches, `scripts/ci-plan.py` (another hunk) and `cli/src/services/devices.spec.ts` (2 lines); the Max and the Pro's
  Inbox files are as at `dc9020a956`.

## Review Focus

1. **A Pro left in Inbox before the update** (its NVS holds `screen` = 1) boots into Pets' Overview. Task 2 owns this:
   `boot_ignores_a_stored_inbox` and the source check.
2. **An old Pro on a new CLI** greets with `settings.screen: "inbox"`, `recents: "v1"` and `clock: "v1"`. The CLI
   reports no screen and sends no `recents`, and the clock still flows. Task 8 owns this:
   `an old Pro's hello: no screen, no recents, the clock`.
3. **An old CLI on a new Pro** may still send needs rows carrying `.app`, or a `recents` frame. The rows are kept whole,
   and the frame is "other" to the guard and is ignored. Task 6 owns the rows (`needs_row_ignores_app`); Task 2 owns the
   frame (the guard line `other`).
4. **An old CLI's watch line carrying `screen`, read by a new Device app,** still parses as a status and shows no Screen
   menu. Task 11 owns this: `an_old_clis_screen_shows_no_screen_menu`.
5. **A `screen` patch or a `{"screen":…}` stdin line from an old window or an old Device app** is refused by the strict
   schema or ignored. Nothing reaches a dial, and nothing is printed. Task 7 owns this: the schema test and the client
   test.

## Order and dependencies

| # | Task | Depends on |
|---|---|---|
| 1 | Max: back to its state before #5337 (cherry-pick) | none |
| 2 | Pro: no `screen` setting, no stored mode, no `recents` frame (adds the source check) | 1 |
| 3 | Pro: the glue and the app lose the Inbox paths | 2 |
| 4 | Pro: the Inbox views, `pod_calm`, their helpers and their 43 goldens go | 3 |
| 5 | Pro: the Inbox art goes (fonts, icons, Harness's icon) | 4 |
| 6 | Pro: the model and the nav lose the Inbox mode; the needs row loses `app`, `age_s`, `got_ms` | 5 |
| 7 | cli: the `screen` setting goes | none (stated order: after 6) |
| 8 | cli: the `recents` frame, Recents and the outside-ring measure go | 7 |
| 9 | cli: the needs rows' `.app` goes | 8 |
| 10 | cli: the Pro Inbox e2e goes; its clock case moves to `dialProApps.e2e.ts` | 9 |
| 11 | Device app: the Screen menu goes | none (stated order: after 10) |
| 12 | docs: cable.md, READMEs, naming, the design doc; the four Inbox plans go | 1-11 |

Tasks 7-11 share no file with Tasks 2-6. Task 2 also edits `devices/harness-max/firmware/main/app/max_app.c` (one
stub).

**Known gap between Task 1 and Task 2.** After Task 1, the ESP-IDF build of the Max (`max-firmware-build`) cannot link:
`pro_cable.c` calls `pro_app_screen`, `pro_app_wall` and `pro_app_talked`, which the restored `max_app.c` does not
define. Task 2 closes the gap. The host tests are not affected, and CI builds only the pull request's head.

---

### Task 1: Max: back to its state before #5337

**Files:** the 29 paths of `b53d958195`: the Max firmware and its tests; `gen_app_icons.py`, `gen_fonts.py` and
`test_app_icons.py` back to their `dc9020a956^` text; `docs/naming-system.md:47`;
`desktop/design/desktop-design-system.md:1115`; `scripts/ci-plan.py` `PR_READS["max"]`; and the deletion of both
`docs/plans/2026-12-14-max-inbox-mode-*`.

**Interfaces:**
- Produces: the Max as at `dc9020a956^`. `max_app.c` defines no `pro_app_screen`, `pro_app_wall` or `pro_app_talked`;
  its ignore-stubs are at max_app.c:250-252 (`pro_app_notif_replace`, `pro_app_notif_seen`, `pro_app_focus`).

- [ ] **Step 1: Cherry-pick only the restore commit.** Run `git cherry-pick b53d958195`. Do not take its parents
  `a5f0682412` or `abc2dd58f8`. Its message stays "Max: the Inbox mode goes; the Max keeps Pets alone (#5339)".
- [ ] **Step 2: Check that the restore is exact.** Rebased onto #5353 (Max Pets Overview), the Max is main less what
  #5337 added: #5353's Pets changes stay, its 28/56 px icons, `MAX_INBOX_ONLY` and `mx_rg_24` go, and
  `max_app_icons.{c,h}` are regenerated.
  - Run `git diff dc9020a956^ HEAD -- devices/harness-max`. Beside #5353's own diff it shows the CMakeLists change at
    about lines 106-110: the comment "The Max has no Inbox mode: …" goes, "The Pro's build sets none of these." becomes
    "The Pro's build sets neither.", and the define line has no `CABLE_SCREEN_MODES=0` (decision 1).
  - The 34 kept goldens equal main's byte for byte:
    `diff <(git show 7c7d26b8d5:devices/harness-max/firmware/test/golden.txt | grep -v -E '  (inbox-|calm-|talk-lists|talk-tabs|talk-agents)') devices/harness-max/firmware/test/golden.txt`
    prints nothing.
  - `ls docs/plans | grep max-inbox` prints nothing.
- [ ] **Step 3: Run the gates.**
  - `bash devices/harness-max/firmware/test/run.sh` passes.
  - `(cd devices/harness-max/firmware && test/golden.sh --check)` exits 0 with 34 screens.
  - `bash devices/harness-pro/firmware/test/run.sh` passes.
  - Both Pro golden checks pass, the same way as in Task 4 Step 4.
- [ ] **Step 4: Nothing more to commit.** The cherry-pick is the commit.

### Task 2: Pro: no `screen` setting, no stored mode, no `recents` frame

After this task the Inbox mode cannot be reached: no setting, no boot path, no Recents feed.

**Files:**
- Create: `devices/harness-pro/firmware/test/test_no_inbox_mode.py`, run from `test/run.sh` right after line 28
  (`test_sanitize_recover.py`).
- Modify:
  - `main/cable/pro_cable.c` lines 40, 197-215, 239-252, 288-289, 1039-1085, 1151-1153, 1235-1236 and 1285-1296.
  - `main/pro_app_api.h` lines 15 and 124-134.
  - `main/sys/config_store.c` lines 89-108 and `main/sys/config_store.h` lines 35-38.
  - `main/app/pro_app.c` lines 91-94, 200-215 (`screen_apply_locked`, and the held switch in `leave()`), 232
    (`ESP_LOGI "screen %s applied"`), 784-799 (`pro_app_screen`), 806-814 (`pro_app_talked`), 1307 and 1427.
  - `devices/harness-max/firmware/main/app/max_app.c` beside line 252.
- Tests:
  - `test/test_pro_hello.py` lines 5, 8, 54, 78, 106 and 109-117.
  - `test/test_pro_cable.c` lines 168-184, 281-284, 347, 431-457, 889-892, 2505-2600 and 2601-2900.
  - `test/test_pro_app.py` lines 99-100, 187-191 and 3271-3842.
  - `test/test_pro_voice_gate.py:95`.
  - `test/pro_sim.c` lines 314-316. Leave line 797: it is the simulator's own `screen` command.
  - `test/stress_pro_app.c` lines 1-8, 57, 130-171, 315-331, 386-388 and 404-407.

**Interfaces:**
- Produces:
  - `test_no_inbox_mode.py`. It walks every `*.c` and `*.h` under `devices/harness-pro/firmware/main` and
    `devices/harness-max/firmware/main` and holds two lists: `GONE_FILES` (paths that must not exist) and `GONE`
    (regexes that must match no file). Each later Pro task appends to these lists. Its docstring states the naming trap.
  - The Max: `void pro_app_wall(uint32_t epoch_s, int offset_min, bool h24) { (void)epoch_s; (void)offset_min; (void)h24; }`
    in `max_app.c`, written like `pro_app_focus`'s stub. The Max's hello therefore says `clock: "v1"`, the same as the
    Pro's. (Question 1 to the leader.)
- Consumes: Task 1's Max.

- [ ] **Step 1: Write the failing tests.**
  - `test_no_inbox_mode.py`:
    - `GONE = [r"\bconfig_load_screen\b", r"\bconfig_save_screen\b", r"\bpro_app_screen\b", r"\bpro_app_talked\b", r"\bhandle_recents\b", r"\bscreen_apply_locked\b", r"\bs_held_screen\b", r'"screen"', r'"recents"']`.
    - The `'"screen"'` entry is the pin that nothing reads the NVS key `screen` (decision 3).
  - `test_pro_hello.py`:
    - The expected settings at line 78 lose `"screen": "str:pets"`.
    - The expected pairs lose `("recents", "v1")` and keep `("clock", "v1")`.
    - The Max still equals the Pro with `board=max`.
    - The docstring says the Max's hello is the Pro's, clock included.
    - Delete the `config_load_screen` stub at line 54.
  - `test_pro_cable.c`:
    - `hello_says_clock_and_recents` → `hello_says_clock_not_recents`: `clock` is the string `"v1"`, and
      `cJSON_GetObjectItemCaseSensitive(hello, "recents") == NULL`.
    - `settings_report_screen` → `settings_never_report_screen`: neither the hello's `settings` nor a `settings.state`
      has a `screen` key.
    - Both `settings_set_screen_*` → `settings_set_ignores_screen`: feed `{"t":"settings.set","screen":"inbox","brightness":20}`.
      Brightness is applied and no other callback runs.
    - `guard_refusal_names_recents_and_tokens` → `guard_refusal_names_clock_and_tokens`. The 600-number `recents` frame
      and the oversized `{"t":"recents"}` frame now log `other · tokens` and `other · size`, and every `clock` row stays.
    - In `parse_failure_names_the_type`, the `recents` row expects `other`.
  - `test_pro_app.py`: `boot_starts_in_stored_mode` (3836-3842) → `boot_ignores_a_stored_inbox`:
    - `pro_app_test_reset(); STORED_SCREEN = 1; pro_app_start(); STORED_SCREEN = 0;`
    - `CHECK(LOCK_DEPTH == 0 && top() == POD_V_TABS && U.nav.depth == 1);`
- [ ] **Step 2: Run them red.**
  - `python3 devices/harness-pro/firmware/test/test_no_inbox_mode.py` fails on `config_store.c` and `"screen"`.
  - `bash devices/harness-pro/firmware/test/run.sh` fails at the first changed test (the hello still says `recents`).
- [ ] **Step 3: Remove the setting, the stored mode and the frame.**
  - `pro_cable.c`:
    - No `screen` in `settings`.
    - `settings.set` reads no `screen`.
    - The hello keeps `clock` and drops `recents`.
    - `handle_recents` goes. `handle_clock` stays; its comment names the holiday look (`pod_xmas_on`) as the clock's
      reader, not StandBy.
    - No `pro_app_talked(NULL, 0)` at session up.
    - No `recents` dispatch.
    - `refused_type` answers `clock` or `other`.
  - `config_store.{c,h}`: `config_load_screen` and `config_save_screen` go. The stored byte is ignored, not erased.
  - `pro_app.c`:
    - `s_held_screen`, `s_screen_applied`, `screen_apply_locked` and the held switch in `leave()` go, along with its log
      line.
    - `pro_app_screen` goes, and so does `pro_app_talked`. `pro_app_wall` stays.
    - The boot line (1307) goes, and so does the reset (1427).
  - `pro_app_api.h`: the two declarations go, and the include comment stops naming `pod_talked_t`.
  - `max_app.c`: add the `pro_app_wall` stub (Interfaces).
  - Test stubs: delete the `config_load_screen` stubs in `test_pro_voice_gate.py`, `pro_sim.c` and `stress_pro_app.c`.
  - `test_pro_app.py`:
    - Delete `STORED_SCREEN` and its stub. The boot test's comment now says the NVS may still hold the byte and
      `test_no_inbox_mode.py` pins that nothing reads it (question 2).
    - Delete `SCREEN_IN_BEGIN`.
    - Delete the Inbox section, 3271 to before `wall_runs_on_while_asleep`: nothing can enter the mode now.
    - Keep `wall_runs_on_while_asleep` with `setup()` in place of `inbox_setup()`. Check
      `l.hour == 10 && l.minute == 43 && l.wday == 0 && l.mday == 7 && l.mon == 1` in place of `pod_clock_date`.
    - Delete their rows in `main`'s table.
  - `test_pro_cable.c`:
    - The `pro_app_screen` and `pro_app_talked` recorders go, along with `talked_calls` and the `cfg_screen` stubs.
    - `recents_worst_frame` and `recents_whole` go, along with their use at 889-892.
    - All `recents_*` tests go, and so do `guard_refusal_keeps_the_last_recents` and `a_new_session_clears_recents`.
    - `clock_frame_reaches_the_model` and `clock_drop_names_the_field` stay.
  - `stress_pro_app.c`:
    - The header comment loses "the Inbox mode's feeds … mode switches … Recents lists" and D11.
    - `check_mode`, `g_inbox`, `g_switches`, `g_inbox_frames`, `g_talk_frames` and `send_talked` go, along with cases 14
      and 16. Case 15 (the wall) stays.
    - `g_results` moves into the general `printf`, and the "Inbox mode:" line goes.
- [ ] **Step 4: Run them green.**
  - `python3 devices/harness-pro/firmware/test/test_no_inbox_mode.py` passes.
  - `bash devices/harness-pro/firmware/test/run.sh` passes. It also builds `test_pro_cable` as `max`.
  - `bash devices/harness-pro/firmware/test/stress_pro_app.sh 20000 1` reports no hang.
  - `bash devices/harness-max/firmware/test/run.sh` passes.
  - Both Pro golden checks pass unchanged.
- [ ] **Step 5: Commit.**
  "Pro: no screen setting, no stored mode and no recents frame; the Max takes the clock and ignores it (#5339)"

### Task 3: Pro: the glue and the app lose the Inbox paths

**Files:**
- `main/app/pod_glue.c`:
  - The Inbox code:
    - lines 25 (`needs_mode`), 41, 75, 95-97 and 119-135 (`pod_ui_screen`);
    - lines 308-350, 448-465 (`list_follow`, `list_land`), 546-550, 627-670 (`needs_root_page`) and 696-733;
    - lines 794 and 830-861;
    - lines 906-962 (hits for `POD_A_TALK_TO`, `POD_A_TALK_APP` and `POD_A_TAB_AGENTS`);
    - line 986 (`sent_check` in `pod_ui_talking`), lines 1004-1013 (`pod_ui_talk_capped`) and lines 1024-1046 (the
      `needs:*` names in `pod_ui_screen_name`);
    - lines 1083-1133 (the wake rules and the sent check);
    - lines 1350-1352, 1418-1420, 1443-1445 and 1465-1495 (`sent_check()`, plus `needs_mode(u) ? "" : agent_id` →
      `agent_id`).
  - Keep line 32: `pod_pet_season(pod_xmas_on(...))`.
- `main/app/pod_glue.h`:
  - Line 115 (`char answered[16]`, read only by `needs_root_page`).
  - Line 137 (`pod_ui_screen`), the `pod_ui_talk_capped` declaration, and the comments at 242-243, 252-253, 259, 271,
    279-289, 294-295 and 303.
  - Keep lines 50, 95 and 206: they are Pets' Inbox.
- `main/app/pro_app.c`:
  - Lines 1089-1091: the side button's Inbox branch goes.
  - Lines 1130-1137: `!s_pod.nav.card.sent_check` goes. `pod_ui_talk_capped` → `pod_ui_talk_over`, with no `if`. The
    R11 comment loses the Inbox sentence.
- `main/app/frame_stats.h`: the comment that names `pod_ui_screen`.
- Tests:
  - `test/test_ph_glue.c` lines 4106-4973, but keep `pets_list_steps_rows` (4407-4431). The helpers `hit_id` and
    `list_drag` (4202-4208) have no other use, so they go. Drop the rows in `main` (5112-5308).
  - `test/test_frame_stats.c` lines 58-83 and 107-136.

**Interfaces:**
- Consumes: Task 2. Nothing outside the glue calls `pod_ui_screen` any more.
- Produces: `pod_ui_screen_name` (kept) returns only Pets' names and `ota`/`other`. Pets' Talk ends through
  `pod_ui_talk_over` alone.

- [ ] **Step 1: Write the failing test.** Append to `GONE`:
  `r"\bpod_ui_screen\b"` (it does not match `pod_ui_screen_name`), `r"\bpod_ui_talk_capped\b"`,
  `r"\bneeds_root_page\b"` and `r'"needs:'`.
- [ ] **Step 2: Run it red.** `python3 devices/harness-pro/firmware/test/test_no_inbox_mode.py` fails on `pod_glue.c`.
- [ ] **Step 3: Remove the code** listed under Files. Pets' paths stay exactly as they are; every removed branch is
  behind `needs_mode(u)` or a Talk list's action.
- [ ] **Step 4: Run green.** Run `test_no_inbox_mode.py`, Pro `run.sh`, `stress_pro_app.sh 20000 1` and Max `run.sh`.
  Both Pro golden checks pass unchanged.
- [ ] **Step 5: Commit.** "Pro: the glue and the app keep Pets' paths alone (#5339)"

### Task 4: Pro: the Inbox views, `pod_calm`, their helpers and their 43 goldens go

**Files:**
- Delete (`git rm`): `main/pod/home/ph_needs_page.c`, `ph_needs_calm.c`, `ph_needs_talk.c`, `main/pod/pod_calm.c`,
  `main/pod/pod_calm.h` and `test/test_pod_calm.c`.
- Modify:
  - `main/CMakeLists.txt` lines 45-47 and 62. Keep line 64, `pod_clock.c`.
  - `main/pod/home/ph.h`:
    - lines 6-8, 35-36, 40, 49-50 (`PH_NEEDS_TITLE_W`), 54 and 107 (`ph_stroke45`);
    - lines 132-133 (`ph_talk_scene_w`);
    - lines 160-165 and 180-182: the `bool full` argument of `ph_need_letter` and `ph_need_body`;
    - lines 186-289 (the Needs-mode block), 197 and 337.
    - Keep `ph_bell`.
  - `ph_view.c` lines 12-57 and 65: Pets' render only.
  - `ph_chrome.c` lines 73-74 and 83-89.
  - `ph_talk.c` lines 67 and 90: fold `ph_talk_scene_w` into its one Pets caller.
  - `ph_need.c` lines 84, 98 and 147; `ph_need_text.c` lines 64-68: drop `full`.
  - `ph_ink.c` lines 1-2 and 69 (`ph_stroke45`).
  - `ph_overview.c`: nothing in this task (Task 5).
  - `main/pod/pod_view.c` lines 12-29 (`needs_next_ms`), 34, 91-93 and 102.
  - `main/pod/pod_shared.c` lines 95-103 (`pod_card_where`); `main/pod/pod_card.h` lines 79-82 (its declaration).
    `POD_SENT_MS` stays until Task 6.
  - `main/pod/pod_draw.c:775` and `pod_draw.h:55-57` (`pod_check`).
  - `main/pod/pod_clock.c` lines 31-41 and `pod_clock.h` lines 18-21 (`pod_clock_hhmm`, `pod_clock_date`). Drop
    `<stddef.h>` if nothing else uses it.
- Tests:
  - `test/run.sh:51`: drop `"$pod/pod_calm.c"` from `render_task`.
  - `test/pod_render.c` lines 9-16 (the header's Needs list), 362-530 (`calm_screen`, `page_screen`, `talk_screen`,
    `pets_screen`), and the `needs:` dispatch in `main` (736-748 and its branches). `need_screen` (312) is Pets' card
    and stays.
  - `test/golden.sh` lines 1-2 (the header: "every Pets screen") and the `needs:*` names at 43-50, including
    `needs:calm:orbit:0:xmas`, `needs:page:xmas`, `needs:agents:tab:xmas` and `needs:pets:fw:talk:xmas`.
  - `test/golden.txt` and `test/golden-liberation.txt`: the 215 lines matching `  needs:` in each.
  - `test/test_ph_perf.sh:27`: its 8 `needs:` screens. `test/ph_perf_baseline.txt`: its 11 `needs:` lines.
  - `test/test_ph_views.c` lines 138-146 and 370-1365, plus their rows in `main` (1366+). Keep the `ph_bell` test at
    2665.
  - `test/test_ph_need.c`: the 3 references in lines 1-22, lines 715-1042, and their `main` rows. Callers drop the
    `full` argument.
  - `test/test_pod_card.c` lines 563-580 (`card_where_line`).
  - `test/test_pod_clock.c`: the `hhmm` and `date_is` helpers and `hhmm_leading_zero_only_in_24_hour` go. The `wall_*`
    tests check `pod_local_t` fields instead: "Wed 9 Dec" is `wday 3, mday 9, mon 11`, "Tue 8 Dec" is
    `wday 2, mday 8, mon 11`, and "Sun 7 Feb" is `wday 0, mday 7, mon 1`.

**Interfaces:**
- Consumes: Task 3. No glue path reaches a Needs view.
- Produces:
  - `int ph_need_letter(...)` and `void ph_need_body(pod_out_frame_t *, pod_model_t *)` lose their last argument,
    `bool full`.
  - `pod_clock.h` keeps `pod_local_t`, `pod_clock_local` and `pod_xmas_on`.

- [ ] **Step 1: Write the failing tests.**
  - Delete the 215 `  needs:` lines from each golden file. Keep everything else byte for byte:
    `grep -v '  needs:' <file> > tmp && mv`, or the equivalent.
  - Append to `GONE_FILES` the five deleted main paths.
  - Append to `GONE`:
    - `r"\bpod_check\b"`, `r"\bpod_card_where\b"`, `r"\bph_stroke45\b"`, `r"\bpod_clock_hhmm\b"`,
      `r"\bpod_clock_date\b"`, `r"\bph_talk_scene_w\b"`;
    - `r"\bPH_NEEDS_"` and `r"\bpod_calm_draw\b"`. (`ph_needs_` waits for Task 6: a `pod_nav.h:64` comment still
      names `ph_needs_talk.c` until `drag_px` goes.)
- [ ] **Step 2: Run them red.**
  - `(cd devices/harness-pro/firmware && test/golden.sh --check)` exits 1: the render still has the `needs:` screens.
  - `test_no_inbox_mode.py` fails.
- [ ] **Step 3: Delete and edit** the files listed above.
- [ ] **Step 4: Run green.**
  - `(cd devices/harness-pro/firmware && test/golden.sh --check && PRO_FONT=fonts/LiberationSans-Regular.ttf test/golden.sh --check)`
    exits 0.
  - Pets byte for byte:
    `for f in golden.txt golden-liberation.txt; do diff <(git show dc9020a956:devices/harness-pro/firmware/test/$f | grep -v '  needs:') devices/harness-pro/firmware/test/$f && wc -l < devices/harness-pro/firmware/test/$f; done`
    prints no diff and `938` twice.
  - `grep -c 'needs:' devices/harness-pro/firmware/test/ph_perf_baseline.txt` prints `0`.
  - Run `test_no_inbox_mode.py`, Pro `run.sh`, `stress_pro_app.sh 20000 1` and Max `run.sh`.
  - `(cd devices/harness-max/firmware && test/golden.sh --check)` still matches 34.
  - Optional, not a gate (host times are noisy): `PH_PERF=1 bash devices/harness-pro/firmware/test/test_ph_perf.sh`.
- [ ] **Step 5: Commit.** "Pro: the Inbox mode's screens, its calm scene and their 43 goldens go; Pets' 938 lines unchanged (#5339)"

### Task 5: Pro: the Inbox art goes

**Files:**
- `scripts/gen_fonts.py`, after Task 1 (`dc9020a956^` text):
  - Lines 51-52: the faces `ph_sb_30`, `ph_num_96` and `ph_bd_36` go.
  - Line 54: the cap comment goes.
  - Line 57: `'ph_num_230': '0123456789'`; its comment becomes "Home's counts".
  - Lines 59-60: the `ph_sb_30` and `ph_num_96` cuts go.
  - Line 67: `ph_bd_36` goes from `FACE_EXTRA`.
  - The Max's `mx_*` faces stay.
- `main/display/pro_font_type.h` lines 26-30: the three externs go, and the comment on `ph_num_230` changes.
- `test/test_fonts.py`:
  - Lines 159-166: the face table and the cuts.
  - Line 199: `ph_bd_36` goes from `A3_FACES`.
  - Lines 242-244: the cap goes back to `900_000` and the comment returns to its pre-#4962 text (question 3).
  - Lines 258-282: the three face tests go.
- `scripts/gen_app_icons.py`, after Task 1:
  - Lines 18-19 (the docstring on Harness's own icon).
  - `harness` stays in `APPS` as `MAX_ONLY`: the Max's Pets bakes it (#5353); the Pro's set skips it.
  - Line 32: `SIZES = (72,)`, with the comment "the Pets cards draw 72".
  - Line 35: `INBOX_ONLY` goes.
  - Lines 148-169 and 211-212: every `INBOX_ONLY` branch.
  - The Max's parts (`MAX_SIZES`, the terminal tile, `--max`) stay unchanged.
- `main/pod/app_icons.c` and `main/pod/app_icons.h`: regenerated. The struct becomes
  `typedef struct { const pod_app_icon_t *icon72; uint16_t card_top, card_bottom; } pod_app_style_t;`.
- `main/pod/home/ph_overview.c:417`: delete this line. With `harness` not baked, `pod_app_style("harness")` is `NULL`,
  the same path as today's.
- `test/test_app_icons.py`, after Task 1:
  - Lines 26 and 29: `SIZES = (72,)`, and `INBOX_ONLY` goes.
  - Lines 56-61: `INBOX_ONLY` goes.
  - Lines 155-171: `test_harness_is_baked_at_the_inbox_sizes_only` goes.
  - Line 200: the header string.
  - Lines 219-233: the rows test, with no `INBOX_ONLY`.
  - Line 291: `test_budget` goes back to `400_000` (pre-#5045).
  - Line 298: the Max's Harness icon test stays, at every Max size (#5353).
  - `test_lookup` keeps `"harness"` among the absent ids.
- `.github/assets/apps/harness.png` stays: the Max's Pets reads it (#5353).
- `.github/assets/apps/README.md`:
  - Lines 9-10: the Harness exception names the Max's Pets alone.
  - Lines 12-13: "bakes them into the firmware at 72 px (all but `harness.png`)".
  - Line 24, the `harness.png` row, stays.

**Interfaces:**
- Consumes: Task 4. No view reads `icon44`, `icon60`, `icon26`, `icon24`, `ph_sb_30`, `ph_num_96` or `ph_bd_36`.
- Produces: `pod_app_style_t` with `icon72`, `card_top` and `card_bottom` only.

- [ ] **Step 1: Write the failing tests.**
  - Change `test_fonts.py` and `test_app_icons.py` as listed above: the expectations first, generator untouched.
  - Append to `GONE`: `r"\bicon(44|60|26|24)\b"`, `r"\bph_sb_30\b"`, `r"\bph_num_96\b"` and `r"\bph_bd_36\b"`.
- [ ] **Step 2: Run them red.**
  - `python3 devices/harness-pro/firmware/test/test_fonts.py` fails on the face table.
  - `python3 devices/harness-pro/firmware/test/test_app_icons.py` fails on the header and the sizes.
- [ ] **Step 3: Implement.**
  - Edit the two generators, `pro_font_type.h` and `ph_overview.c`.
  - Regenerate: `python3 devices/harness-pro/firmware/scripts/gen_app_icons.py` and
    `python3 devices/harness-pro/firmware/scripts/gen_app_icons.py --max`.
  - Edit the README.
- [ ] **Step 4: Run green.**
  - `test_fonts.py` passes. If the font total is over `900_000`, stop and report the number; do not raise the cap.
  - `test_app_icons.py` passes.
  - `python3 devices/harness-pro/firmware/scripts/gen_app_icons.py --check` passes.
  - `git diff --exit-code -- devices/harness-max` prints nothing: the Max's icons are byte for byte unchanged.
  - Run `test_no_inbox_mode.py` and Pro `run.sh`.
  - Both Pro golden checks pass, and so does the Pets diff from Task 4 Step 4. `apps:harness` and Home's counts are
    unchanged.
  - Max `run.sh` and Max golden pass.
- [ ] **Step 5: Commit.** "Pro: the Inbox mode's fonts and icons go, Harness's own icon with them (#5339)"

### Task 6: Pro: the model and the nav lose the Inbox mode; the needs row loses `app`, `age_s`, `got_ms`

**Files:**
- `main/pod/pod_model.h`:
  - Lines 120-140: `pod_mode_t`, `POD_TALKED_MAX`, `pod_talked_state_t`, `pod_talked_t` and `pod_calm_t` go.
    `pod_wall_t` stays.
  - Lines 174-178: the `mode`, `talked[]`, `talked_count` and `talked_known` fields go. `wall` stays.
  - Line 191: `pod_model_rand` goes. `pod_model_random` stays: `app_main.c:54` and the Max call it.
  - Lines 320-347: `pod_model_mode`, `pod_model_talked`, `pod_model_calm_pick`, `pod_model_talked_off`,
    `pod_model_tab_waits` and `pod_model_app_name` go.
  - Kept: `pod_model_wall`, `pod_fmt_age`, `pod_home_working` and `pod_model_tab_agents`. The comment on
    `pod_model_tab_agents` ("The Talk lists' reads, the Pro's and the Max's (#5320)") is reworded to name Pets' reader.
- `main/pod/pod_model.c`:
  - Line 42: `pod_model_rand`.
  - Lines 1104-1196: `pod_model_mode`, `talked_text`, `pod_model_talked`, `calm_pick`, `app_name`, `talked_off` and
    `tab_waits` go.
- `main/pod/pod_nav.h`:
  - Lines 1-2 and 10-13: `POD_V_CALM`, `POD_V_TALK_LIST`, `POD_V_TABS_LIST` and `POD_V_AGENTS_LIST` go.
  - Lines 38-39: `card.sent_check` and `card.sent_ms` go.
  - Line 46: `enum { POD_NAV_DEPTH = 4 };`.
  - Lines 54-55: the comments drop "or an Inbox Talk list" and "(or the Inbox mode's cap)". `talk_prev` stays: Pets
    uses `AGENT` and `RECAP`.
  - Lines 63-64 (`drag_px`) and 66 (`calm`) go.
  - Lines 101-103: `POD_A_NEEDS_TALK`, `POD_A_NEEDS_HOME`, `POD_A_TABS_LIST`, `POD_A_TAB_AGENTS`, `POD_A_TALK_APP` and
    `POD_A_TALK_TO` go.
  - Lines 116-131: `pod_nav_init_needs` goes.
  - Lines 141 and 144-146: comments. Keep line 166, Pets' "Inbox".
- `main/pod/pod_nav.c`:
  - Lines 122-129: `pod_nav_init_needs` and `needs_mode`.
  - Lines 138-143: the `push` guard becomes the plain depth cap.
  - Lines 266-384: the Needs-mode block. Line 388: its dispatch.
  - Lines 539-545: the Needs cases.
  - Lines 558-565: `pod_nav_talk_over` sets `f->view = n->talk_prev == POD_V_RECAP ? POD_V_RECAP : POD_V_AGENT`.
  - Lines 573-587: `release_send`'s `(!a && (!needs_mode(m) || n->sent_seen))` becomes `!a`, keeping the comment's
    rule.
  - Lines 599-604: the Inbox `flip_recaps`.
  - Lines 617-643: `needs_sync` and its call.
  - Lines 730 and 812.
- `h24` (leader's go: nothing reads it once StandBy is gone): `pod_wall_t.h24` goes, and `pro_app_wall` loses its
  `h24` parameter (`pro_app_api.h`, `pro_app.c`, `pod_model_wall`, the Max's stub, the test stubs). `handle_clock`
  still checks `h24` is a boolean, so a frame is taken whole as before, and the daemon still sends it for old Pros.
- `main/pod/pod_card.h:83-84`: `POD_SENT_MS` goes.
- `main/pod/needs.h:38-40`: `app`, `age_s` and `got_ms` go. Drop the include that served only `CABLE_APP_ID_MAX`, if
  there is one.
- `main/cable/pro_cable.c:926-932`: the row stores neither the age nor the app. `ageS` is still validated (rows outside
  0..86400 are dropped, line 905's rule). The comment about `app` goes.
- `main/pod/pod_view.c`: whatever reads `mode` after Task 4.
- Tests:
  - `test/test_pod_nav.c` lines 2056-2463 and their `main` rows, plus the one reference at 2026
    (`nav_test_card_survives_follow`).
  - `test/test_pod_model.c` lines 1857-2007 and their `main` rows, plus the reference at 1838 (`tab_names`).
  - `test/test_needs.c` lines 96-110.
  - `test/test_pro_cable.c` lines 2466-2502: `needs_row_keeps_age_and_receipt` and `needs_row_app_optional` go.

**Interfaces:**
- Consumes: Tasks 4-5. No view or glue reads any of these.
- Produces: `ht_need_t` without `app`, `age_s` or `got_ms`; `pod_model_t` without `mode` or `talked`; `pod_nav_t` with
  `POD_NAV_DEPTH = 4`.

- [ ] **Step 1: Write the failing tests.**
  - Append to `GONE`:
    - `r"\bPOD_MODE_"`, `r"\bpod_mode_t\b"`, `r"\bpod_model_mode\b"`, `r"\bpod_talked"`, `r"\bPOD_TALKED_"`;
    - `r"\bpod_calm_t\b"`, `r"\bPOD_CALM_"`, `r"\bpod_model_calm_pick\b"`, `r"\bpod_model_rand\b"`,
      `r"\bpod_model_talked"`, `r"\bpod_model_tab_waits\b"`, `r"\bpod_model_app_name\b"`;
    - `r"\bpod_nav_init_needs\b"`, `r"\bneeds_mode\b"`;
    - `r"\bPOD_V_(CALM|TALK_LIST|TABS_LIST|AGENTS_LIST)\b"`,
      `r"\bPOD_A_(NEEDS_TALK|NEEDS_HOME|TABS_LIST|TAB_AGENTS|TALK_APP|TALK_TO)\b"`;
    - `r"\bsent_check\b"`, `r"\bsent_ms\b"`, `r"\bPOD_SENT_MS\b"`, `r"\bdrag_px\b"`, `r"\bgot_ms\b"`,
      `r"\bph_needs_"`
    - `pod_wall_t` has no `h24` (checked in `pod_model.h`).
  - Add one assertion: `"enum { POD_NAV_DEPTH = 4 };"` is in `pod_nav.h`.
  - In `test_pro_cable.c`, add `needs_row_ignores_app` (Review Focus 3). An old daemon's row with `"app":"orca"` and a
    valid `ageS` is kept, with every kept field equal to the same row without `app`. A row with `ageS: 86401` is still
    dropped.
- [ ] **Step 2: Run it red.** `test_no_inbox_mode.py` fails on `pod_model.h`.
- [ ] **Step 3: Remove** the code listed under Files.
- [ ] **Step 4: Run green.**
  - Run `test_no_inbox_mode.py`, Pro `run.sh` (frame caps included), `stress_pro_app.sh 20000 1`, and both Pro golden
    checks with the Pets diff.
  - Max `run.sh` and Max golden pass. The Max compiles `pod_model.c` and `needs.c`.
  - `git grep -n "Inbox mode\|Needs mode\|StandBy" -- devices/harness-pro/firmware devices/harness-max` prints nothing
    except Pets' Inbox and the `standby` charge state in `axp2101.c`. Reword `pod_pet.h:82` ("StandBy ~1").
- [ ] **Step 5: Commit.** "Pro: the model and the nav keep Pets alone; the needs row drops app and its age (#5339)"

### Task 7: cli: the `screen` setting goes

**Files:**
- `cli/src/lib/harnessDevices.ts:102`: `screen` goes. The schema stays `.strict()`.
- `cli/src/cable/cableSession.ts`:
  - Lines 745-748: `DeviceSettings.screen`.
  - Lines 834-835: `type ReportedKey = 'uiSkin'` and `REPORTED_KEYS = ['uiSkin']`.
  - Line 861: the `screen` spread.
  - Lines 3490-3493: the screen refusal and its log line.
- `cli/src/devices/client.ts`:
  - Lines 73-74: the doc's Screen sentence.
  - Lines 133-136: `Screen` and `isScreen`.
  - Lines 154-169: `dialWatchLine` and its doc: no `screen`.
  - Line 317: the `dialSetting` key and word unions drop `'screen'`.
  - Line 354 (`const screen`), line 393 and line 419.
  - Lines 433-434: the Screen click branch.
  - Line 482: `if (!sound.answer(reply)) voice.answer(reply)`.
- `cli/e2e/harness/fakeDial.ts:45-49`: `screen: 'string'` and its doc sentence.
- Tests:
  - `cli/src/lib/harnessDevices.spec.ts:46-49`.
  - `cli/src/cable/cableSession.spec.ts`:
    - Lines 1072-1118 (three tests).
    - Lines 2706-2707: `it.each` → one test, `named({ ...PRO, needs: 'v1' })`.
  - `cli/src/devices/client.spec.ts:359-370`.

**Interfaces:**
- Produces: `DeviceSettings` and `deviceSettingsPatchSchema` with no `screen`. `dialWatchLine` never prints `screen`.

- [ ] **Step 1: Write the failing tests.**
  - `harnessDevices.spec`: "refuses a screen mode: the Pro has none". `deviceSettingsPatchSchema.safeParse({ screen: 'pets' }).success`
    and the same for `{ screen: 'inbox' }` are both `false`.
  - `cableSession.spec`: "readSettings drops an old Pro's screen". After a hello with `settings: { ...base, screen: 'inbox' }`,
    and then a `settings.state` with `screen: 'pets'`, the reported settings `not.toHaveProperty('screen')` both times.
  - `client.spec`:
    - "the watch line never carries screen": a status whose settings hold `screen: 'inbox'` prints a line with no
      `screen` key.
    - "an older Device app's screen line sends nothing": stdin `{"screen":"inbox"}` sends no `harness_device_settings`
      frame and prints nothing on stderr.
- [ ] **Step 2: Run red.**
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/harnessDevices.spec.ts src/cable/cableSession.spec.ts src/devices/client.spec.ts`
  fails on the three new tests.
- [ ] **Step 3: Remove** the code listed under Files. Delete the old screen tests named under Files.
- [ ] **Step 4: Run green.**
  - The same vitest command passes.
  - `npm run typecheck` passes.
  - `HARNESS_TEST_WORKERS=4 npm run test:core` passes at 100% per file, and `coverage-baseline.core.json` is not
    raised.
- [ ] **Step 5: Commit.** "cli: the Pro's screen setting goes; a screen patch is refused (#5339)"

### Task 8: cli: the `recents` frame, Recents and the outside-ring measure go

**Files:**
- Delete (`git rm`): `cli/src/cable/recents.ts` and `cli/src/cable/recents.spec.ts`.
- `cli/src/cable/cableSession.ts`:
  - Line 40: the import.
  - Lines 277-285: `RECENTS_BYTES_MAX`, `RECENTS_GAP_MS` and `fitsRecents`.
  - Lines 673-674: `CableHost.recents`.
  - Lines 881-883: `VoiceTurn.outsideRing`.
  - Lines 991-995: `recentsOn`, `lastRecentsKey` and `recentsAt`.
  - Lines 1009-1010, 1032 (`capabilitiesNamed` loses `'recents'`) and 1039-1041.
  - Line 1290: `voiceRefusal.outsideRing`.
  - Line 1423: the tick's `syncRecents`.
  - Line 1787.
  - Lines 1900-1901, 1924-1926 and 1946-1948.
  - Lines 2436-2461: `outsideRing`. The D21 rule (`plain`/`swarmMembers`: a board's voice goes to the agent it names)
    stays.
  - Lines 3078-3104: `outsideRingEnded` and its uses.
  - Lines 3864-3870 (`lastRecentsKey`), 4032 and 4036-4057 (`syncRecents`).
- `cli/src/cable/cableFleet.ts:588-589`.
- `cli/src/cable/cableHost.ts`:
  - Line 40: the import.
  - Lines 164-165: `wiring.recents`.
  - Lines 789-791: the `library` field.
  - Line 1220: `this.library = …`. Keep `times` if anything else reads it.
  - Lines 1104-1106: `recents()`.
  - Line 1385: `this.library = …`.
  - Lines 1390-1404: `harnessAgents()`.
- `cli/src/services/devices.ts`:
  - Line 96: the import.
  - Lines 1542-1558: `TalkedLog`, `recentsChanged` and `stampTalked`.
  - Lines 1804-1808: the `stampTalked` in `voiceEnded`. Keep `count(...)`.
  - Lines 1809-1817: the recents wiring.
  - Line 2732: `talked.forget(id)`.
  - Lines 4390-4393: `stampTalked(hooked)`. Keep `prompted.set`.
- Tests:
  - `cableSession.spec.ts`:
    - Line 23: the import.
    - Lines 6840-6895: drop `recents` from both host overrides and from both type lists.
    - Lines 7060-7090: the same.
    - Lines 2711-2745: drop `measures` and `OUTSIDE`. The refusal tests keep their `voice.error` assertions, and
      "a round dial logs no measure" goes.
    - Lines 15644-15805: the `recents` describe goes.
    - Line 15806: the clock describe's title loses the deleted plan's path.
  - `cableFleet.spec.ts`: line 15 and lines 1724-1742.
  - `cableHost.spec.ts`: line 22 and lines 5471-5518 (the recents tests and the `harnessAgents` tests). The
    `withHarness` tests stay.
  - `services/devices.spec.ts`: lines 184-187 and 3035-3170 (the Recents describe).

**Interfaces:**
- Consumes: Task 7.
- Produces: `CableHost` without `recents`; `CableFleet` and `CableSession` without `syncRecents`; `DaemonCableHost`
  without `library` or `harnessAgents`.

- [ ] **Step 1: Write the failing test.** In `cableSession.spec.ts`, add `it("an old Pro's hello: no screen, no recents, the clock")`
  (Review Focus 2).
  - `connect(richHost({ localClock: () => ({ offsetMin: 60, h24: true }), recents: () => [item] }))`.
  - Then `port.say({ ...PRO_HELLO, recents: 'v1', clock: 'v1', settings: { ...base, screen: 'inbox' } })`.
  - After the greeting and one `syncAgents`:
    - `port.types()` contains `'clock'` and not `'recents'`;
    - the reported settings have no `screen`.
- [ ] **Step 2: Run red.** `HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableSession.spec.ts -t "an old Pro"` fails:
  a `recents` frame is sent at the greeting.
- [ ] **Step 3: Remove** the code listed under Files. Then drop the `recents:` host override from the new test: it no
  longer exists on `CableHost`. Its assertions stay.
- [ ] **Step 4: Run green.**
  - The same vitest command passes.
  - `HARNESS_TEST_WORKERS=4 npx vitest run src/cable src/services/devices.spec.ts` passes.
  - `npm run typecheck` passes.
  - `HARNESS_TEST_WORKERS=4 npm run test:core` passes at 100% per file.
- [ ] **Step 5: Commit.** "cli: the recents frame, Recents and the outside-ring measure go (#5339)"

### Task 9: cli: the needs rows' `.app` goes

**Files:**
- `cli/src/cable/needs.ts:251-270`: `frame(rows, who, now, clock, always)` loses `withApp`, and `who` returns
  `{ name, machine }`.
- `cli/src/cable/cableSession.ts`:
  - Lines 3921-3922: the call loses `this.seqOn`.
  - Lines 4498-4510: `whoIs` loses `app` and its D15 doc. Keep `APP_IDS`: line 1097 uses it.
- `cli/src/cable/cableHost.ts:1344-1359`: `describe()` loses `app?` and the D15 paragraph. Its only reader was `whoIs`.
  Drop `pagesOf` from the imports if nothing else uses it.
- Tests:
  - `cli/src/cable/needs.spec.ts`: lines 72-78 (`who` and the `withApp` parameter), 754, 1091-1094 and 1142-1165.
  - `cableSession.spec.ts:9859` and the test around it.
  - `cableHost.spec.ts`: lines 1320, 1425, 1434-1447 and 4189 lose `app` from `describe`'s expected value. Delete the
    tests that only check `app`.

**Interfaces:**
- Consumes: Task 8.
- Produces: `describe(agentId): { name; engine; machine } | undefined`.

- [ ] **Step 1: Write the failing test.** Rewrite `cableSession.spec.ts:9859`'s test as "a P4 board's needs rows carry
  no app". A Pro hello with `needs: 'v1'` and a row for an agent in Ghostty: the sent row
  `not.toHaveProperty('app')`.
- [ ] **Step 2: Run red.** `HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableSession.spec.ts -t "carry no app"`
  fails.
- [ ] **Step 3: Remove** the code listed under Files.
- [ ] **Step 4: Run green.**
  - `HARNESS_TEST_WORKERS=4 npx vitest run src/cable` passes.
  - `npm run typecheck` passes.
  - `HARNESS_TEST_WORKERS=4 npm run test:core` passes.
  - `needs.spec`'s byte bound test (`widest`) still holds.
- [ ] **Step 5: Commit.** "cli: needs rows carry no app (#5339)"

### Task 10: cli: the Pro Inbox e2e goes; its clock case moves to `dialProApps.e2e.ts`

**Files:**
- Delete (`git rm`): `cli/e2e/dialProInbox.e2e.ts`.
- Modify: `cli/e2e/dialProApps.e2e.ts`. Add one `it` after line 194, and import `localOffsetMin` from
  `'../src/cable/dialClock.js'`.
- `cli/e2e/dialMax.e2e.ts`:
  - Lines 5 and 19: "and no `clock` or `recents`" becomes "with `clock`, as the Pro's".
  - `MAX` gains `clock: 'v1'` (question 1).

- [ ] **Step 1: Move the clock case.** Add `it("a Pro that says clock gets a clock frame near the computer's time")`:
  - `plugged(desk, { ...PRO, clock: 'v1' })`.
  - The assertions are copied from `dialProInbox.e2e.ts:131-141`:
    - the clock comes after the welcome;
    - `offsetMin: localOffsetMin(Date.now())`;
    - `h24` is a boolean;
    - `epochS` is within 5 s;
    - the log has `cable: clock · session`.
  - The other cases go with the mode: Recents, `screen`, the no-screen refusal and `.app`. The outside-agent voice case
    was a Recents pick, so it goes too.
- [ ] **Step 2: Typecheck.** `npm run typecheck` passes.
- [ ] **Step 3: Run if this machine can.** `HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/dialProApps.e2e.ts e2e/dialMax.e2e.ts`.
  Otherwise, CI's linux-e2e runs both modified files (docs/validation-and-release.md:125); record its result.
- [ ] **Step 4: Commit.** "cli: the Pro Inbox e2e goes; its clock case joins the Pro's apps e2e (#5339)"

### Task 11: Device app: the Screen menu goes

**Files** (all under `device-app/src-tauri/src`):
- `types.rs`:
  - Lines 27-30: the `screen` field.
  - Lines 55-58: `screen_mode`.
  - Lines 60-91: `ScreenMode`.
  - Line 218: `MenuAction::Screen`.
  - Line 324: `Effect::SetScreen`.
  - Line 467: `screen: None`.
  - Lines 525-554: three tests.
- `model.rs`:
  - Lines 5 and 170: imports.
  - Lines 74-83: the submenu.
  - Line 156: the comment.
  - Line 185.
  - Lines 212-224: the `pro` and `screens` helpers.
  - Lines 275-290 and 715-722: the menu-log rows.
  - Lines 555-612: three tests.
- `app.rs`:
  - Lines 316-318.
  - Line 692.
  - Lines 1241, 1278, 1302, 1357, 1396, 1451 and 1519: `screen: None`.
  - Lines 1317-1340: the test.
- `runner.rs`: lines 279-283, 605, 1083, 1098, 1318 and 1461-1475.
- `watch.rs`: lines 5, 67-70, 162, 225, 248 and 507-520.
- `main.rs`: lines 19, 444-445, 459, 466, 477-478 and 495-497.
- `parity.rs`: lines 11-12, 55 and 93.
- `device-app/scripts/e2e/linux.sh:641-664`.

**Interfaces:**
- Produces: `DialStatus` without `screen`. Serde has no `deny_unknown_fields`, so an old CLI's `screen` is ignored.

- [ ] **Step 1: Write the failing test.** In `model.rs`, add `an_old_clis_screen_shows_no_screen_menu` (Review Focus
  4).
  - `serde_json::from_str::<DialStatus>(r#"{"attached":true,"fw":"0.1.2","muted":false,"notify":"full","voiceLang":"en","screen":"inbox"}"#)`
    is `Ok`.
  - `menu(&AppState { dial: Some(status), ..state() })` has no `Submenu(label, _)` with `label == "Screen"`.
  - `linux.sh`: replace the Pro's Screen block. The same status line with `"screen":"inbox"` logs
    `menu: Device ready | Sign in… | Sound ✓ | Notifications: All | Voice language: English | Open Harness | Export logs | About | Quit`.
    `run_log | grep -q '^menu: .*| Screen'` fails with "a status with screen has no Screen in the menu". The no-screen
    block at 657-664 goes: the new block covers it.
- [ ] **Step 2: Red.** It cannot run here. On the old code the submenu shows, so the test fails. Say so in the pull
  request.
- [ ] **Step 3: Remove** the code listed under Files. Keep the Rust tidy by hand (no `cargo fmt` here): 4-space indent,
  and remove every unused import.
- [ ] **Step 4: Green in CI.** The device-app jobs' `cargo test` and `scripts/e2e/linux.sh` pass. Locally:
  `git grep -n "ScreenMode\|SetScreen\|screen_pets\|screen_inbox" -- device-app` prints nothing.
- [ ] **Step 5: Commit.** "Device app: the Screen menu goes; an old CLI's screen is ignored (#5339)"

### Task 12: docs

**Files:**
- `devices/harness-pro/docs/cable.md`:
  - Line 38: drop "and `screen` on a Pro or a Max (below)".
  - Line 40: the clock's readers are now Pets' holiday look (#5141) and the round dial's date (#5142).
  - Line 41: the `recents` row goes.
  - Line 45: "it has `clock` as the Pro does".
  - Lines 47-50: the `settings.screen` paragraph goes.
  - Line 99: the `.app` row goes.
  - Lines 212-214: the clock section names the holiday look, not StandBy or the Inbox mode.
  - Lines 226-248: the Recents section goes. The guard and parser sentences keep `<clock|other>`.
  - Lines 250-253: drop "in either Pro mode" and "a Recents agent outside the ring among them".
- `devices/harness-pro/firmware/README.md:32-35`: Pets' names, `ota` and `other` only.
- `docs/naming-system.md:47`: the **Inbox** term goes.
- `desktop/design/desktop-design-system.md`: the Screen bullet at 1115 and `Screen ▸` at 1151 go.
- Delete (`git rm`): `docs/plans/2026-12-09-pro-inbox-mode-design.md` and `docs/plans/2026-12-09-pro-inbox-mode-plan.md`.
  The two Max plans went in Task 1.
- Any comment in kept code that still cites `2026-12-09-pro-inbox-mode-*` gets reworded. Find them with
  `git grep -n "pro-inbox-mode"`.

- [ ] **Step 1: The final sweep is the check.** All four searches print nothing:
  - `git grep -n "pro-inbox-mode\|max-inbox-mode" -- ':!docs/plans/2026-12-14-remove-inbox-mode-*'`
  - `git grep -n "Inbox mode\|Needs mode" -- ':!docs/plans'`
  - `git grep -n '"screen":"inbox"\|screen: .inbox.' -- cli device-app`
  - `git grep -n "recents" -- cli/src cli/e2e devices/harness-pro devices/harness-max device-app ':!*recentSummar*'`
    (only `recentSummaries`-style names remain).
  - Older plans that are not listed above stay as history.
- [ ] **Step 2: Edit and delete** the files listed above.
- [ ] **Step 3: Rerun the sweep.**
- [ ] **Step 4: Commit.** "docs: the Inbox mode leaves the cable doc, the naming system and the design doc (#5339)"

## Final verification (before the pull request)

- **Pro.** Run `bash devices/harness-pro/firmware/test/run.sh` and `python3 devices/harness-pro/firmware/test/test_fonts.py`.
  Run both golden checks and the Pets diff (938 lines each, unchanged).
- **Max.** Run `bash devices/harness-max/firmware/test/run.sh` and `test/golden.sh --check` (34).
- **cli.** Run `npm run typecheck` and `HARNESS_TEST_WORKERS=4 npm run test:core` (Node 24.22.2 in CI). The dial e2e
  (`dialProApps`, `dialMax`) runs in linux-e2e.
- **Device app.** Its cargo tests and Linux e2e run in CI.
- **Pull request.**
  - Name the platforms: the Pro and Max firmware, the CLI on macOS/Linux/Windows, and the Device app on
    macOS/Linux/Windows.
  - Include the red-then-green evidence of each task and the golden numbers (215 lines out, 938 unchanged, in each of
    the two files).
  - Pick the CI checks before starting them (docs/validation-and-release.md).

## Phase 4 (not a task)

- `scripts/ci-plan.py` changed in Task 1 (`PR_READS["max"]` drops `ph.h`, `ph_ink.c`, `pod_calm.{c,h}` and
  `pod_clock.{c,h}`). This needs two independent planner security reviews, named in the pull request body.
- **Releases, each by its owner, after the merge:**
  - the CLI at once;
  - the Pro by OTA, with the manifest verified;
  - the Device app with its next release;
  - the Max only on Diego's word.
