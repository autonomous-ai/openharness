# Harness Pro: Overview in two levels: implementation plan

> **For agentic workers:** REQUIRED: hn-crew phase 3 runs this plan task by task. A task with a failing test: a red
> commit (the failing test alone), then the code commit. A task with no failing test is one commit. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** With a Harness window and another app with agents, the Pro's Home opens on the app list with a Harness card
first (level 1); the Harness card leads to Harness's tabs with the Tabs | Apps pill (level 2), and the level is
remembered.

**Architecture:**
- One new Home page value, `POD_HOME_HARNESS` (31), between the tab indices and `POD_HOME_APP0` (32), so the sorted page
  list, `pod_home_clamp` and the neighbour peeks keep working.
- `pod_nav_t.home_apps` becomes `home_tabs` with the opposite meaning: the zeroed nav is level 1. The nav sets it from
  the Harness card, the pill's cells, a swipe across the tabs and Home from a tab's room. The pill going no longer
  clears it.
- `ph_overview.c` builds the Harness card from the tabs (the window's `apps` frame has no `harness` row), with the
  Pro's dark and no icon or logos. The pill is drawn only on level 2, its Tabs cell always filled.
- No daemon change. The glue (`pod_glue.c`) needs none either: the card's `POD_A_HOME_TABS` hit carries id `harness`,
  which the glue passes through as it is.

**Tech Stack:** C11 host tests (`cc` with UBSan, `-Werror`, stack caps), Python 3 with Pillow (fonts, the app-layer
replays, the sim test), bash, TypeScript with Vitest 4 (the tier A driver).

**Spec:** [docs/plans/2026-12-08-pro-overview-harness-app-design.md](2026-12-08-pro-overview-harness-app-design.md),
approved by the PM. Paths below are under `devices/harness-pro/firmware/` unless they start with `cli/` or `docs/`.
Line numbers are on `a1edb82351`.

## Global Constraints

- **Scope:** the Pro's `main/pod/` layer and its tests, plus `cli/src/testing/dialAppEval/tierA/proSimDial.ts` and its
  spec. No daemon change: `cli/src/cable/` (including `cableHost.ts` `tabApps`) is not touched.
- **Other builders' files, never touched:** Builder 1's `main/pod/needs.c`, `main/pod/needs.h`, `main/pod/pod_model.c`,
  `main/pod/pod_model.h`, `main/app/pro_app.c`; Builder 2's `audio_capture.c`, `axp2101.c`, `power_pro.c`,
  `beep_tone.*`. No task needs one. A task that finds it does stops and asks the PM.
- **No new visible copy.** Only strings the firmware already draws: "Harness", "agent"/"agents", "N working",
  "N asking", "Tabs", "Apps" ([Naming System](../naming-system.md)).
- **Page values:** `POD_HOME_NOTICES` -2, `POD_HOME_WORKING` -1, tabs 0..`POD_TABS_MAX`-1 (24), `POD_HOME_HARNESS` 31,
  `POD_HOME_APP0` 32. Static asserts keep `POD_HOME_HARNESS >= POD_TABS_MAX` and
  `POD_HOME_PAGES_MAX >= POD_APPS_MAX + 3`.
- **The Harness card** (spec, "The Harness card"): `PH_RAISED` to `PH_GROUND`, no icon, the name "Harness", the count
  of every agent in Harness's tabs (each agent once) with "agent"/"agents", the "N working" and "N asking" pills of
  those agents, no "All done", no row of engine logos. It shows also with 0 agents.
- **Builders run no IDF build, flash, serial or `harness` CLI command** (never `harness device notify`). The PM builds
  the firmware from the final SHA.
- **Held-out data (the dial eval's rule, verbatim):** "Hard rule: do NOT open, read, cat, grep the contents of, or
  summarize any held-out file of the dial eval: cli/src/testing/dialAppEval/heldOut.ts,
  cli/e2e/dialAppEvalHeldOut.e2e.ts, cli/src/testing/dialAppEval/baseline.json, any docs/plans/*holdout* or *heldout*
  file, and anything under cli/evals (there only `grep -l`)." A recursive grep in `cli/src/testing/dialAppEval/` passes
  `--exclude=heldOut.ts --exclude=baseline.json`.
- **The Mac:** the tier A run and the perf record wait for the PM's go, never beside an eval. No process listing
  (`pgrep -f`, `ps aux`, `ps -o args`). End only processes you started, by their own pid.
- **Between tasks the suite is partly red, by design.** `test/run.sh` stops at the first failure. After Task 1,
  `test_ph_views.c`, `test_ph_glue.c` and `test_pro_app.py` do not compile (`home_apps` is gone) until Tasks 2, 3 and 4.
  Each task names the command that proves its own part.

## Review Focus

1. **An agent in two tabs.** The Harness card counts it once, and counts it working or asking once. Pinned in Task 2.
2. **A stale tap.** The person taps the Harness card or a pill cell drawn just before the other apps went. Nothing
   moves and nothing is sent: `POD_A_HOME_TABS`/`POD_A_HOME_APPS` require the pill condition. Pinned in Tasks 1 and 3.
3. **The remembered level, through everything that changes the list:**
   - the other apps go and come back;
   - `apps.switch` goes off and on;
   - Home from a tab's room while only Harness had agents.

   The tabs stay until Apps. Pinned in Tasks 1 and 3.
4. **Home left of the Harness card on level 1.** The apps frame came after the agents, so Home sits on the Working
   card. The page is kept, a swipe right reaches the Harness card, and the tier A driver still reaches the last app.
   Pinned in Tasks 1 and 7.
5. **Sixteen other apps with a window.** The 19 pages (Notices, Working, Harness card, 16 app cards) fit the page list,
   the last card is reachable, and the Harness card's frame stays within the run and hit budgets. Pinned in Tasks 1 and
   2.

---

### Task 1: Nav: two levels

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `main/pod/pod_view.h:47-58` (the page enum, asserts, comments of `pod_home_switch`, `pod_home_app_cards`,
  `pod_home_apps`)
- Modify: `main/pod/pod_view.c:50-90` (`pod_home_apps`, `pod_home_pages`)
- Modify: `main/pod/pod_nav.h:48, 68-70, 122` (`home_tabs`, the two cells' comment, `pod_nav_open_app`'s comment)
- Modify: `main/pod/pod_nav.c` (`home_on_app`, `home_on_tab`, `POD_A_SCROLL`, `POD_A_HOME_APPS`, `POD_A_HOME_TABS`,
  `pod_nav_sync`; `POD_A_PICK_APP` per Q1)
- Test: `test/test_pod_nav.c`

**Interfaces:**
- Produces:
  - `POD_HOME_HARNESS` (= `POD_HOME_APP0 - 1` = 31), in `pod_view.h`'s page enum.
  - `pod_nav_t.home_tabs` (bool): level 2. False, the zeroed nav, is level 1.
  - `bool pod_home_apps(const pod_nav_t *, const pod_model_t *)`: with no window, unchanged. With one, it is
    `pod_home_switch(m) && !nav->home_tabs`.
  - `pod_home_pages`: on level 1 with a window, `POD_HOME_HARNESS` comes after Notices and Working and before the app
    cards.
  - `pod_home_app_cards` and `POD_HOME_APP0 + k` keep their meaning: the other apps while the pill condition holds.
  - `POD_A_HOME_TABS` (arg 0): from level 1 only.
  - `POD_A_HOME_APPS` (arg 0): from level 2 only.
  - Both need depth 1, the TABS frame and `pod_home_switch(m)`. Neither has an effect.

- [ ] **Step 1: Write the failing tests** in `test/test_pod_nav.c`.

  First, `fresh_apps()` ends with `pod_nav_sync(&N, &M)`, as the glue syncs after every feed. Then add these tests (the replaced ones leave `main`) and
  call them from `main`:

```c
// ---- Home's two levels (#4813): level 1 the Harness card then the other apps, level 2 Harness's tabs with the pill ----
static void nav_test_home_levels(void) {
    fresh_apps();   // a fresh nav, synced: level 1 on the Harness card
    M.selected = 1;
    CHECK(!N.home_tabs && pod_home_apps(&N, &M) && top()->scroll == POD_HOME_HARNESS && !strcmp(pages(), "{-2,-1,31,32,33}"));
    pod_out_t o = act(POD_A_HOME_APPS, 0, 0);   // level 1 has no Apps cell
    CHECK(o.fx == POD_FX_NONE && !N.home_tabs && top()->scroll == POD_HOME_HARNESS);
    o = act(POD_A_HOME_TABS, 0, 0);   // the Harness card: level 2, on the window's selected tab
    CHECK(o.fx == POD_FX_NONE && N.home_tabs && top()->scroll == 1 && !N.home_app[0] && !strcmp(pages(), "{-2,-1,0,1}"));
    act(POD_A_HOME_TABS, 0, 0);   // the filled Tabs cell does nothing
    CHECK(N.home_tabs && top()->scroll == 1);
    o = act(POD_A_HOME_APPS, 0, 0);   // Apps: level 1, on the Harness card
    CHECK(o.fx == POD_FX_NONE && !N.home_tabs && top()->scroll == POD_HOME_HARNESS && !N.home_app[0]);
    M.selected = M.tab_count;   // no tab selected: the first
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(N.home_tabs && top()->scroll == 0);
    act(POD_A_HOME_APPS, 0, 0);
    pod_model_apps_switch(&M, false);   // no pill condition: a stale Harness card's tap does nothing
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(!N.home_tabs);
    pod_model_apps_switch(&M, true);
    to_agent(0, 0);   // only Home has them
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(!N.home_tabs && N.depth == 3);
    fresh_apps();
    act(POD_A_SCROLL, 1, 0);   // a swipe on level 1 keeps level 1
    CHECK(!N.home_tabs && top()->scroll == POD_HOME_APP0 && !strcmp(N.home_app, "codex"));
    act(POD_A_SCROLL, -1, 0);   // the Harness card is no app card
    CHECK(top()->scroll == POD_HOME_HARNESS && !N.home_app[0]);
}
static void nav_test_home_level_kept(void) {
    fresh_apps();
    act(POD_A_HOME_TABS, 0, 0);   // level 2, tab 0 (s1)
    apps_of("harness", NULL, NULL);   // the other apps go: tabs, no pill, the level kept
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 0);
    pod_model_apps(&M, k_apps, 3, "harness");   // they come back: still the tabs
    pod_nav_sync(&N, &M);
    CHECK(pod_home_switch(&M) && N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 0);
    pod_model_apps_switch(&M, false);   // apps.switch off and on: the same
    pod_nav_sync(&N, &M);
    pod_model_apps_switch(&M, true);
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && top()->scroll == 0);
    fresh_apps();   // level 1 when the pill goes: the tabs (no pill); when it comes back, level 1 on the Harness card
    apps_of("harness", NULL, NULL);
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 0);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && pod_home_apps(&N, &M) && top()->scroll == POD_HOME_HARNESS);
    // only Harness has agents and the person swipes across the tabs: the tabs stay when another app comes
    fresh();
    pod_model_apps_switch(&M, true);
    apps_of("harness", NULL, NULL);
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, 1, 0);
    CHECK(N.home_tabs && top()->scroll == 1);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 1);
    // only Harness, Home from a tab's room: the same
    fresh();
    pod_model_apps_switch(&M, true);
    apps_of("harness", NULL, NULL);
    pod_nav_sync(&N, &M);
    act(POD_A_ENTER_TAB, 1, 0);
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && N.home_tabs && top()->scroll == 1);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 1);
    // with no window a swipe lists no tabs: the level is not set
    fresh_apps();
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, 1, 0);
    CHECK(!N.home_tabs);
}
static void nav_test_home_level_sync(void) {
    fresh_apps();   // page 0 (a tab index) became the Harness card
    act(POD_A_SCROLL, POD_HOME_WORKING - top()->scroll, 0);   // level 1, on the Working card: no tab index, it stays
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && top()->scroll == POD_HOME_WORKING);
    act(POD_A_FOLLOW, (int)(pod_model_find(&M, "a1") - M.agents), 0);   // a pet's room from the Working card
    act(POD_A_BACK, 0, 0);   // Home stays on the Working card, on the level it was on
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == POD_HOME_WORKING);
    act(POD_A_SCROLL, POD_HOME_HARNESS - top()->scroll, 0);   // a swipe right: the Harness card
    CHECK(top()->scroll == POD_HOME_HARNESS);
    act(POD_A_HOME_TABS, 0, 0);
    N.stack[0].scroll = POD_HOME_APP0 + 1;   // level 2 under an app page (the list turned under it)
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && top()->scroll == 0);   // the selected tab (s1)
    N.stack[0].scroll = POD_HOME_HARNESS;
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 0);
}
static void nav_test_home_sixteen_apps_window(void) {
    fresh_apps();
    pod_app_t r[POD_APPS_MAX];
    memset(r, 0, sizeof r);
    for (int i = 0; i < POD_APPS_MAX; i++) { snprintf(r[i].id, sizeof r[i].id, "app%d", i); r[i].count = 1; }
    pod_model_apps(&M, r, POD_APPS_MAX, "");
    pod_nav_sync(&N, &M);
    CHECK(pod_tabs_pages_of(&N, &M) == 19 && !strcmp(pages(), "{-2,-1,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47}"));
    act(POD_A_SCROLL, 47 - top()->scroll, 0);
    CHECK(top()->scroll == 47 && !strcmp(N.home_app, "app15"));
}
```

  Rewrite these existing tests to the levels. `N.home_apps` becomes `!N.home_tabs`. An `act(POD_A_HOME_APPS, 0, 0)`
  that only chose Apps goes, because a synced `fresh_apps()` is already level 1. `POD_A_SCROLL` deltas count from
  `POD_HOME_HARNESS`.
  - `nav_test_home_pages_with_apps`:
    - `{-2,-1,31,32,33}` on level 1;
    - `{-2,-1,0,1}` after `POD_A_HOME_TABS`;
    - with no window `{-2,-1,32,33,34}` and the level kept;
    - with no apps `{-2,-1}`.
  - `nav_test_home_tabs_apps_cells` is replaced by `nav_test_home_levels`.
  - `nav_test_home_app_kept_by_id`: `act(POD_A_SCROLL, 2, 0)` reaches VS Code (33). The rest stays.
  - `nav_test_home_pill_goes` is replaced by `nav_test_home_level_kept`.
  - `nav_test_follow_tab_leaves_apps`: on level 1, `pod_nav_follow_tab` returns false and Home stays on
    `POD_HOME_HARNESS`.
  - `nav_test_pick_app`: `act(POD_A_SCROLL, 1, 0)` first, then the pick leaves Home on 32.
  - `nav_test_app_room_up_to_its_card`, `nav_test_app_ring_goes` and `nav_test_app_ring_goes_under_inbox`:
    - Home lands on `!N.home_tabs` at 32 (codex);
    - when ChatGPT is no longer listed, Home stays on level 1 at `POD_HOME_HARNESS`, where `pod_nav_follow` left
      `stack[0].scroll`;
    - with no window, codex is 33 as today.
  - `nav_test_tab_room_up_from_apps` and `nav_test_follow_tab_room_from_apps`:
    - `act(POD_A_SCROLL, 2, 0)` reaches VS Code;
    - up from a tab's room is `N.home_tabs` on that tab;
    - an `act(POD_A_HOME_APPS, 0, 0)` that follows a room's return (level 2) stays and now lands on
      `POD_HOME_HARNESS`, so the next scroll is 2.
  - `nav_test_pick_shown_app_opens` and the test around line 1666 drop `act(POD_A_HOME_APPS, 0, 0)`. Home ends on 32
    with `!N.home_tabs`.
  - `nav_test_home_window_returns`: per **Q1**. The answer it recommends (A) is drafted:

```c
static void nav_test_home_window_returns(void) {   // Q1, answer A: the remembered level; Harness's pick means its tabs
    fresh_apps();
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, 1, 0);   // no window: ChatGPT's row (33)
    CHECK(top()->scroll == 33 && !strcmp(N.home_app, "codex"));
    window_back("s1");
    pod_nav_sync(&N, &M);   // level 1, the same app's card
    CHECK(!N.home_tabs && pod_home_apps(&N, &M) && top()->scroll == POD_HOME_APP0 && !strcmp(N.home_app, "codex"));
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll, 0);   // Harness's row
    CHECK(!strcmp(N.home_app, "harness"));
    window_back("s1");
    pod_nav_sync(&N, &M);   // its row becomes the Harness card
    CHECK(!N.home_tabs && top()->scroll == POD_HOME_HARNESS && !N.home_app[0]);
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll, 0);
    CHECK(act(POD_A_PICK_APP, 0, 0).fx == POD_FX_APP_PICK && N.home_tabs);   // Harness picked: its tabs when the window opens
    window_back("s2");
    pod_nav_sync(&N, &M);
    CHECK(!pod_home_apps(&N, &M) && top()->scroll == 1);
}
```

- [ ] **Step 2: Run them to see them fail**

  Run: `bash devices/harness-pro/firmware/test/run.sh`
  Expected: `test_pod_nav.c` does not compile (`home_tabs`, `POD_HOME_HARNESS` unknown).

- [ ] **Step 3: Implement**

  - `pod_view.h`:
    - add `POD_HOME_HARNESS = POD_HOME_APP0 - 1` and the two static asserts from Global Constraints;
    - the comments say the levels (spec, "Terms").
  - `pod_view.c`:
    - `pod_home_apps` is `pod_home_switch(m) && !nav->home_tabs` with a window, unchanged with none;
    - `pod_home_pages` puts `POD_HOME_HARNESS` after Working when `pod_home_apps(nav, m) && m->has_window`.
  - `pod_nav.h`: `bool home_tabs;` replaces `home_apps`, its comment the rule above. The two cells' comment and
    `pod_nav_open_app`'s say the levels.
  - `pod_nav.c`:
    - `home_on_app`: `home_tabs = false` where it set `home_apps = true`.
    - `home_on_tab`: `home_tabs = true`.
    - `POD_A_SCROLL` on the TABS frame: `home_tabs = true` when `m->has_window && !pod_home_apps(n, m)`, read before
      the scroll.
    - `POD_A_HOME_APPS`: needs `pod_home_switch(m) && n->home_tabs`. It sets `home_tabs = false` and
      `scroll = POD_HOME_HARNESS`, then `home_app_follows`.
    - `POD_A_HOME_TABS`: needs `pod_home_switch(m) && !n->home_tabs`. It sets `home_tabs = true`, the scroll as today
      (selected tab, else `pod_home_clamp(n, m, 0)`) and `home_app[0] = 0`.
    - `pod_nav_sync`:
      - drop `if (!pod_home_switch(m)) n->home_apps = false;`;
      - when `pod_home_apps` and `m->has_window`, a scroll in `0..POD_HOME_HARNESS-1` becomes `POD_HOME_HARNESS`
        before the card is found by id;
      - while Home lists tabs, the `>= POD_HOME_APP0` test becomes `>= POD_HOME_HARNESS`.
    - Per Q1, answer A:
      - `POD_A_PICK_APP` on `POD_APP_HARNESS` sets `home_tabs = true`;
      - in `pod_nav_sync`, with a window, a `home_app` of `POD_APP_HARNESS` maps to `POD_HOME_HARNESS` as a tab index
        does.

- [ ] **Step 4: Run them to see them pass**

  Run: `bash devices/harness-pro/firmware/test/run.sh`
  Expected: it prints `Pod nav: PASS (N checks)`. It then fails compiling `test_ph_views.c`, which Task 2 fixes.

  Run: `bash devices/harness-max/firmware/test/run.sh`
  Expected: passes. The Max builds `pod_shared.c`, which includes `pod_view.h` and `pod_nav.h`.

- [ ] **Step 5: Commit** the five files: `Pro Home: two levels in the nav, the Harness card's page (#4813)`.

### Task 2: Drawing: the Harness card, the pill only on level 2

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Modify: `main/pod/home/ph_overview.c` (header lines 16-19, `card_of`, `ph_home_moves`, `home_pill`, `home_page`,
  `ph_view_home`)
- Modify: `main/pod/home/ph.h:46-52` (Home's comment: the Harness card, the pill on level 2)
- Test: `test/test_ph_views.c`

**Interfaces:**
- Consumes: Task 1's `POD_HOME_HARNESS`, `home_tabs` and `pod_home_apps`.
- Produces:
  - The Harness card's hit: `POD_A_HOME_TABS` over (90, 56, 540, 560), arg 0, id `POD_APP_HARNESS` ("harness").
  - The pill's hits are unchanged: `POD_A_HOME_TABS` at x 180 and `POD_A_HOME_APPS` at x 360, both y 624, 180 x 96,
    no id. They are drawn only on level 2.
  - The pro_sim calls these actions `home_tabs` and `home_apps`.

- [ ] **Step 1: Write the failing tests** in `test/test_ph_views.c`.

  - Generalise `card_grad(top, bottom)` into
    `static bool grad_at(int x, int y, int w, int h, uint16_t top, uint16_t bottom)`; `card_grad` calls it at
    (90, 56, 540, 560).
  - `check_no_pill()`: keep the pill-run and "Tabs"/"Apps" checks. Replace `hits_of(POD_A_HOME_TABS) == 0` with "no
    `POD_A_HOME_APPS` hit and no hit at y 624", since level 1's Harness card has a `POD_A_HOME_TABS` hit of its own.
  - `check_pill(bool apps)` keeps only its `apps == false` use.
  - Rewrite the "Home's Tabs | Apps pill" block as "Home's two levels". Tab 1 lists p3 and p1, so p1 is in both tabs.
    Sync after `pod_nav_init`. Then, in order:

```c
// level 1: the Harness card; every tab agent once; the Pro's dark; no icon, marks, "All done" or pill
pod_nav_init(&N); pod_nav_sync(&N, &M);
CHECK(N.stack[0].scroll == POD_HOME_HARNESS);
fresh(); ph_view_home(&F, &N, &M, now);
CHECK(card_grad(ht_rgb(PH_RAISED), ht_rgb(PH_GROUND)) && app_name() && !strcmp(app_name()->text, "Harness"));
CHECK(text_run("3") && text_run("agents") && !text_prefix("\xe2\x9c\x93") && images_in(0, 720) == 0 && dots_in(480, 600) == 0);
const pod_hit_t *h = nth_hit(POD_A_HOME_TABS, 0);
CHECK(hits_of(POD_A_HOME_TABS) == 1 && h->x == 90 && h->y == 56 && h->w == 540 && h->h == 560 && h->arg == 0 && !strcmp(h->id, "harness"));
check_no_pill();
CHECK(text_run("ChatGPT") && text_run("ChatGPT")->pro_font == &ph_sb_34 && text_run("ChatGPT")->x >= 628);   // ChatGPT peeks right
CHECK(!ph_home_moves(&N, &M));
// p1 works and p3 asks: once each, p1 in both tabs
pod_model_turn(&M, "p1", "started", NULL, 0, now); pod_model_question(&M, "p3", "ok?");
N.stack[0].scroll = POD_HOME_HARNESS;
fresh(); ph_view_home(&F, &N, &M, now);
CHECK(text_run("3") && text_run("1 working") && text_run("1 asking") && ph_home_moves(&N, &M));
CHECK(ph_runs(&F) + 2 <= HT_RUNS && F.hit_count <= 32);   // the Working card left, ChatGPT right, the glue's notice pill on top
// the Working card: the Harness card peeks right, its gradient and name
N.stack[0].scroll = POD_HOME_WORKING;
fresh(); ph_view_home(&F, &N, &M, now);
CHECK(text_run("Harness") && text_run("Harness")->pro_font == &ph_sb_34 && text_run("Harness")->x >= 628);
// ChatGPT's card: the Harness card's gradient peeks left (its name is off the glass); no pill
N.stack[0].scroll = POD_HOME_APP0;
fresh(); ph_view_home(&F, &N, &M, now);
CHECK(grad_at(-372, 96, 464, 481, ht_rgb(ph_mix(PH_RAISED, PH_HOME_BG, 45)), ht_rgb(ph_mix(PH_GROUND, PH_HOME_BG, 45))));
CHECK(pick_hit(1, "codex") && F.hit_count == 1);
check_no_pill();
```

  Then:
  - **Level 2:**
    - `pod_nav_act(..., POD_A_HOME_TABS, ...)` gives `N.home_tabs` with scroll 0 (s0 selected).
    - With `BASE()`, the frame is `base + 5` runs and `base_hits + 2` hits; `check_pill(false)`.
    - The Notices and Working pages carry the pill, as today's loop checks.
    - Over the wordmark (the window's one empty tab, `codex` alone), on level 2: background `0x0E1B2C`, `base + 5`
      runs, `check_pill(false)`.
  - **Back to level 1:**
    - `POD_A_HOME_APPS` gives `!N.home_tabs` on `POD_HOME_HARNESS`.
    - The same empty window on level 1 draws the Harness card with `text_run("0")`, "agents" and its one
      `POD_A_HOME_TABS` hit with id `harness`.
  - **The rest of the block, as today:**
    - only Harness has agents: the frame equals the apps.switch-off one, no pill;
    - no window: `check_no_pill()`.
  - **The "App cards" block:**
    - `pod_nav_act(POD_A_HOME_APPS)` is replaced by `pod_nav_sync` plus `N.stack[0].scroll = POD_HOME_APP0`, with
      `CHECK(!N.home_tabs && pod_home_apps(&N, &M))`;
    - `F.hit_count == 3` becomes 1 (no pill);
    - `!text_run("Harness")`'s comment becomes "the Harness card peeks left; its name is off the glass";
    - in the worst-case budget, the Notices letter `aa_at(-372, ...) == 1` becomes 0, and the Harness card's
      `grad_at(-372, ...)` from above holds instead;
    - the 16-apps case expects `pod_tabs_pages_of == 18`.

- [ ] **Step 2: Run them to see them fail**

  Run: `bash devices/harness-pro/firmware/test/run.sh`
  Expected: `test_ph_views` aborts on the first level-1 check. `card_of(31)` draws nothing, so there is no "Harness"
  name and no `POD_A_HOME_TABS` hit.

- [ ] **Step 3: Implement in `ph_overview.c`**

  - `static int harness_agents(const pod_model_t *m, int *working, int *asking)`: the distinct rostered agents of every
    tab (a `bool seen[POD_AGENTS_MAX]`), and how many of them `pod_model_eff` calls working or asking.
  - `static void harness_card(const pod_model_t *m, card_t *d)`, the Global Constraints' values:
    - `c1 = PH_RAISED`, `c2 = PH_GROUND`;
    - name "Harness";
    - `done_pill = false`, `agent_n = 0`, `icon = NULL`.
  - `card_of`: `p == POD_HOME_HARNESS` gives `harness_card`. The neighbour peek then follows through `card()`.
  - `ph_home_moves`: on `POD_HOME_HARNESS`, it moves while `harness_agents` reports one working or asking.
  - `home_page`: after `card()` on `POD_HOME_HARNESS`, add
    `pod_hit_add_id(f, CARD_X, CARD_Y, CARD_W, CARD_H, POD_A_HOME_TABS, 0, POD_APP_HARNESS)`.
  - `home_pill(pod_out_frame_t *f)` loses its `apps` parameter and always fills Tabs.
  - `ph_view_home` draws it when `pod_home_switch(m) && !pod_home_apps(nav, m)`.
  - Rewrite the file's header lines 16-19 and `ph.h`'s Home comment to say the two levels and the Harness card.

- [ ] **Step 4: Run them to see them pass**

  Run: `bash devices/harness-pro/firmware/test/run.sh`
  Expected: `test_ph_views: N checks ok`. It then stops at `test_ph_glue.c`, which Task 3 fixes.

- [ ] **Step 5: Commit** the three files: `Pro Home: the Harness card on the app list, the pill only on the tabs (#4813)`.

### Task 3: Glue tests on the two levels

**Effort:** medium. **Depends on:** Tasks 1, 2.

**Files:**
- Test: `test/test_ph_glue.c`

No firmware changes here, so there is no failing test of its own. Before this task, `test_ph_glue.c` does not compile
(`home_apps`). One commit.

- [ ] **Step 1: Adapt and add**

  - **`codex_card()`:** `render(1000)`, then `act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll)`, then `render(1100)`,
    then find the `POD_A_PICK_APP` hit with id `codex`.
  - **`pill_taps_flip_lists`** becomes `harness_card_and_pill_flip_levels`:

```c
static void harness_card_and_pill_flip_levels(void) {
    fresh_apps();
    U.model.selected = 1;
    render(1000);
    const pod_hit_t *h = find(POD_A_HOME_TABS);
    CHECK(h && !strcmp(h->id, "harness") && !find(POD_A_HOME_APPS));   // level 1: the Harness card, no pill
    CHECK(tap_hit(h, 1000).fx == POD_FX_NONE && U.nav.home_tabs && top()->scroll == 1);   // the selected tab
    render(1200);
    CHECK(find(POD_A_HOME_APPS) != NULL);
    swipe(300, 665, 500, 660, 1200);   // begun on the pill: Home pages, the tabs stay
    CHECK(U.nav.home_tabs && top()->scroll == 0);
    render(1400);
    CHECK(tap_on(POD_A_HOME_APPS, 1400).fx == POD_FX_NONE && !U.nav.home_tabs && top()->scroll == POD_HOME_HARNESS);
    render(1500);
    CHECK(!find(POD_A_HOME_APPS) && find(POD_A_HOME_TABS));
    swipe(500, 660, 300, 665, 1600);   // level 1: the next page is ChatGPT's card
    CHECK(!U.nav.home_tabs && top()->scroll == POD_HOME_APP0 && !strcmp(U.nav.home_app, "codex"));
}
```

  - **New, `stale_harness_card_moves_nothing`** (Review Focus 2):
    1. `fresh_apps()`, `render(1000)`, and keep a copy of the `POD_A_HOME_TABS` hit.
    2. `pod_ui_apps(&U, APPS3, 1, "harness", 1500)`, so only Harness is left.
    3. `tap_hit(&copy, 2000)` gives `POD_FX_NONE`, `!U.nav.home_tabs` and `U.nav.depth == 1`. Home lists the tabs on
       the selected tab (0).
  - **`apps_switch_off_turns_home_to_tabs`:**
    1. From level 1 on ChatGPT's card (`act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll)`), `pod_ui_apps_switch(&U,
       false)` gives `POD_FX_NONE`, `!U.nav.home_tabs` and scroll 0.
    2. Then `pod_ui_apps_switch(&U, true)` gives `!U.nav.home_tabs` on `POD_HOME_HARNESS`.
  - **`pick_waits_for_the_ring` and the other `pick_codex()` users:** unchanged, through `codex_card()`.
  - **`pick_of_harness_waits_for_nothing`:** its last check (the tabs, scroll 0, after `sw_select("s1")`) holds under
    either answer to Q1. Add `CHECK(U.nav.home_tabs)` if Q1 is answered A.
  - Register the renamed and new tests in `main`.

- [ ] **Step 2: Run**

  Run: `bash devices/harness-pro/firmware/test/run.sh`
  Expected: `test_ph_glue: N checks ok`. If Task 4 is not done yet, the run then stops at `test_pro_app.py`.

- [ ] **Step 3: Commit** `test_ph_glue.c`: `Pro glue tests: Home's two levels (#4813)`.

### Task 4: App-layer replays on the two levels

**Effort:** medium. **Depends on:** Tasks 1, 2.

**Files:**
- Test: `test/test_pro_app.py` (C in Python; it compiles `pro_app.c` and `pod_glue.c` as they are)
- Modify: `test/stress_pro_app.c:177-178` (the comment of `send_apps` only)

No firmware changes. Before this task, `test_pro_app.py` does not compile (`home_apps`). One commit.

- [ ] **Step 1: Adapt**

  - **`pick_codex()`:** after `render()`, `swipe_next()` takes Home from the Harness card to ChatGPT's card (`drag`
    renders), then `tap(POD_A_PICK_APP, 1)`.
  - **`apps_click_through()`:**
    1. After the first `render()`:
       `CHECK(hit(POD_A_HOME_TABS, 0) && !strcmp(hit(POD_A_HOME_TABS, 0)->id, "harness") && !hit(POD_A_HOME_APPS, 0) && !text_in("Tabs", PH_INK))`.
    2. `swipe_next()` reaches ChatGPT (`hit(POD_A_PICK_APP, 1)`), `swipe_next()` VS Code, `swipe_prev()` ChatGPT,
       then the pick and the ring as today.
    3. Up from the room: `!U.nav.home_tabs` on `POD_HOME_APP0` with `home_app` `codex`.
    4. Then set `U.model.selected = 1`. `swipe_prev()` reaches the Harness card, and `tap(POD_A_HOME_TABS, 0)` gives
       `U.nav.home_tabs` on scroll 1.
    5. `render()` shows the pill: `hit(POD_A_HOME_APPS, 0) && text_in("Tabs", PH_INK) && text_in("Apps", PH_MUTED)`.
    6. `tap(POD_A_HOME_APPS, 0)` gives `!U.nav.home_tabs` on `POD_HOME_HARNESS`.
  - **`window_shut_lists_apps_at_once`:** the first check's `scroll == 0` becomes `scroll == POD_HOME_HARNESS` (level
    1 with the window). The rest stays: shut, Harness's row at `POD_HOME_APP0`.
  - **Unchanged:** `apps_without_a_window` and `no_other_app_no_pill`.
  - **`stress_pro_app.c`'s comment:** Home lists the Harness card and the app cards, so random taps open the tabs,
    choose Apps and pick cards.

- [ ] **Step 2: Run**

  Run: `python3 devices/harness-pro/firmware/test/test_pro_app.py`
  Expected: passes (its last line, as today).

- [ ] **Step 3: Commit** both files: `Pro app replays: Home's two levels (#4813)`.

### Task 5: The Pro sim's pick on the two levels

**Effort:** medium. **Depends on:** Tasks 1, 2.

**Files:**
- Test: `test/test_pro_sim.sh` (step 3, the Python inside)

No firmware changes. Before this task, step 3 fails: the fixture has a window, so Home opens on level 1, with no
`home_apps` hit. One commit.

- [ ] **Step 1: Rewrite step 3** ("A pick through touches"). Replace the `home_apps` tap with this, then keep the swipe
  loop to Claude's card as it is:

```python
harness = sim.hit("home_tabs", "harness")
check(harness is not None and sim.hit("home_apps") is None, "Home opens on the app list: the Harness card, no pill")
if harness:
    sim.tap(t, harness)   # the Harness card: its tabs, with the pill
    t += 500
pill = sim.hit("home_apps")
check(pill is not None, "the tabs show the pill's Apps cell")
if pill:
    sim.tap(t, pill)      # Apps: back on the Harness card
    t += 500
check(sim.hit("home_apps") is None and sim.hit("home_tabs", "harness") is not None, "Apps leads back to the Harness card")
```

  - The swipe loop starts on the Harness card, where there is no `pick_app` hit. Its break becomes
    `if card is not None and card["id"] == "claude": break`; today it also breaks on `card is None`.
  - The step 4 check `{"home_tabs", "home_apps", "pick_app"} <= ...` reads `home_hits`, taken on Claude's card. It
    becomes `{"pick_app"} <= ...`, and the regex check on every action stays.
  - The script header's comment says a pick from the Harness card.

- [ ] **Step 2: Run**

  Run: `bash devices/harness-pro/firmware/test/test_pro_sim.sh`
  Expected: no `test_pro_sim: FAIL` line, exit 0.

- [ ] **Step 3: Commit** `test_pro_sim.sh`: `Pro sim test: the pick from the Harness card (#4813)`.

### Task 6: Renders, golden hashes and render times

**Effort:** high. **Depends on:** Tasks 1, 2.

**Files:**
- Modify: `test/pod_render.c` (header lines 7 and 198-204, `apps_fixture`, the `main` branch at line 461)
- Modify: `test/golden.sh` (the screens list: add `apps:harness`)
- Modify: `test/golden.txt`, `test/golden-liberation.txt` (rewritten by `golden.sh`)
- Modify: `test/test_ph_perf.sh` (the screens list: add `apps:harness`)
- Modify: `test/ph_perf_baseline.txt` (`apps` updated, `apps:harness` added)

No firmware changes: it records what Tasks 1-2 draw. One commit.

- [ ] **Step 1: Screens in `pod_render.c`**

  - `apps_fixture` syncs, which leaves the nav on level 1 on the Harness card:
    - **`apps:harness`** (new): level 1 on the Harness card, as the sync leaves it.
    - **`tabs:switch` and `tabs:notices:switch`:** `POD_A_HOME_TABS`, then `POD_A_SCROLL` to tab 0 (the demo selects
      `s5`). Level 2, the same pixels as today.
    - **`apps` and `apps:noicon`:** `POD_A_SCROLL` to `POD_HOME_APP0` in place of `POD_A_HOME_APPS`. Level 1 on that
      card, no pill, the Harness card peeking left.
    - **Unchanged:** `apps:nowindow` and `agent:chatgpt:seeit`.
  - Add `apps:harness` to the `main` branch's screen test, the usage line and the fixture's comment.

- [ ] **Step 2: Check that only the intended screens moved**

  Run, in `devices/harness-pro/firmware`:
  - `bash test/golden.sh --check`;
  - `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`.

  Expected: each lists exactly `apps@*`, `apps:noicon@*` and the new `apps:harness@*` as differing. Any other screen
  is a regression to fix in Tasks 1-2 first.

- [ ] **Step 3: Look**

  Run: `python3 test/pod_render.py apps:harness apps tabs:switch tabs:notices:switch apps:nowindow`. Then `open` the
  PNGs under `test/out/pod/` beside the approved mockup, `devices/harness-pro/mockup/pro-overview-harness-v1.html` in
  the main checkout. Its images are in `pro-0812-img/`.
  - **`apps:harness`:** a dark card with "Harness", the count with "agents", the working and asking pills, no logos
    and no pill bar. The Working card peeks left and ChatGPT right.
  - **`apps`:** ChatGPT's card, the dark Harness edge on the left, no pill.
  - **`tabs:switch`:** today's tab card with the pill.
  - A difference from the mockup goes back to Task 2's owner before the baselines are written.

- [ ] **Step 4: Rewrite the baselines**

  - `bash test/golden.sh` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh` (macOS arm64, where
    `pro-golden` records).
  - When the Mac is quiet (no eval running; ask the PM), run `PH_PERF_RECORD=1 bash test/test_ph_perf.sh`.
  - Set `apps` and the new `apps:harness` in `ph_perf_baseline.txt` to 1.25 x what was measured, under a dated comment
    in the file's style: `2026-12-08 #4813: apps is level 1 on ChatGPT's card (the Harness card peeks left, no pill),
    apps:harness the Harness card; measured X and Y host us, each number 1.25 x that, as above.`
  - `tabs:switch` keeps its line: the same pixels.

- [ ] **Step 5: Run**

  Run: the two `golden.sh --check` commands, then `PH_PERF=1 bash test/test_ph_perf.sh`.
  Expected: `golden: N screens match` twice; every `cs perf:` line within its limit.

- [ ] **Step 6: Commit** the six files: `Pro renders: the Harness card screen, golden and render times (#4813)`.

### Task 7: The tier A Pro driver past the Harness card

**Effort:** high. **Depends on:** Tasks 1, 2 (`proSim.ts` builds the sim from this tree's firmware).

**Files:**
- Modify: `cli/src/testing/dialAppEval/tierA/proSimDial.ts:166-186` (`pick` and its comment, a new constant)
- Test: `cli/src/testing/dialAppEval/tierA/proSimDial.spec.ts`

**Interfaces:**
- Consumes:
  - the sim's hit names: the Harness card is `home_tabs` with id `harness`; the pill is `home_tabs`/`home_apps` with
    id "";
  - the page order: Notices, Working, Harness card, app cards.

- [ ] **Step 1: Write the failing tests**, beside "picks an app by its gestures on Home":

```ts
it('picks the last app from the Working card, past the Harness card', async (ctx) => {
  const dial = pro(ctx)
  const end = await plugged(dial)
  await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
  // The agents and a turn before the apps frame: Home's only page is the Working card, and level 1 keeps it there.
  await end.tell(WELCOME, SWARMS, ...RING, { t: 'turn.started', agentId: 'eval-a' }, APPS)
  await quiet(() => dial.pending())
  const hits = dial.faces.at(-1)?.screen?.hits.map((h) => h.action) ?? []
  expect(hits).toContain('follow')
  expect(hits).not.toContain('pick_app')
  await dial.pick('claude')
  expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'claude' })])
})

```

  Add a second case, `"from Harness's tabs taps Apps, then swipes past the Harness card"`:
  1. After the hello, tell `WELCOME`, then `{ ...SWARMS, items: [{ ...SWARMS.items[0], agents: 1, panes: 1,
     agentIds: ['eval-a'] }] }`, so the window's tab holds eval-a. Then tell `...RING` and `APPS`.
  2. Tell `{ t: 'focus', agentId: 'eval-a' }`. `pod_nav_follow` opens its tab's room.
  3. `await dial.home()`: up from the room, Home lands on level 2 on that tab. The last face has a `home_apps` hit.
  4. `await dial.pick('codex')`, then `expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'codex' })])`.

  The second case pins the pill's path and passes at once. The first must fail.

- [ ] **Step 2: Run to see the first fail**

  Run: `cd cli && npx vitest run src/testing/dialAppEval/tierA/proSimDial.spec.ts -t 'past the Harness card'`
  Expected: the first case fails with `pick claude: Home shows no card of it`. The budget is `order.length` (2)
  swipes, and Working → Harness → Codex → Claude takes 3.

- [ ] **Step 3: Implement in `proSimDial.ts`**

  - `const HOME_LEAD = 3`, with the comment: "Home's pages before the app cards (pod_view.h): the Notices card, the
    Working card and, on the app list with a Harness window, the Harness card."
  - `pick`'s bound becomes `swipes === order.length + HOME_LEAD`. On a page that is no app card it still swipes NEXT.
  - Its comment: "Home, Apps on the pill when Home shows Harness's tabs, then a swipe at a time past the Notices,
    Working and Harness cards to the app's card, then a tap on it (ph_overview.c)."

- [ ] **Step 4: Run**

  Run: `cd cli && npm run typecheck && npx vitest run src/testing/dialAppEval/tierA/proSimDial.spec.ts`
  Expected: pass.

- [ ] **Step 5: Commit** both files: `Tier A Pro driver: a pick past the Harness card (#4813)`.

---

## Verification

Every check runs on this Mac or in PR CI, against fakes only:
- no daemon on the real port, no real app, no account;
- the tier A world's throwaway homes, and `netGuard` refuses the network.

Heavy runs (5, 6) wait for the PM's go, one at a time, never beside an eval.

1. **Pro host tests, final head.** `bash devices/harness-pro/firmware/test/run.sh`.
   - `IDF_PATH` defaults to `~/esp/esp-idf-5.5.4` for cJSON. This is not an IDF build.
   - Expected: every test passes through `test_pro_sim.sh`; `Pod nav: PASS`, `test_ph_views`, `test_ph_glue` and
     `test_pro_app.py` included.
   - PR CI's `firmware-checks` runs it again on Linux with Liberation Sans.
2. **Max host tests.** `bash devices/harness-max/firmware/test/run.sh`. Expected: pass. PR CI's `max-host-checks`
   runs it too, since the Max compiles `pod_shared.c` with `pod_view.h`.
3. **Golden.**
   - Commands, in `devices/harness-pro/firmware`: `bash test/golden.sh --check` and
     `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`.
   - Expected: `screens match` for each.
   - PR CI's `pro-golden` (macOS arm64) runs the Liberation one, and `max-golden` the Max's.
4. **Render time.** `PH_PERF=1 bash devices/harness-pro/firmware/test/test_ph_perf.sh` on the quiet Mac. Expected:
   every screen within 85 % of its baseline.
5. **Tier A, whole, on the PM's turn.** `cd cli && TMPDIR=/tmp npm run eval:dial-apps -- --tier a`.
   - **Expected:**
     - the gate passes with 0 sim faults;
     - neither device scores below the committed baseline;
     - `Pro sim: this checkout, <commit>`.
   - **No `--update-baseline`:** no score should move. Tier A's world has no Harness window
     (`tierA/world.ts`, `hasWindow: () => false`), so its Pro runs the unchanged no-window Home.
   - **If a score moves,** stop and tell the PM. `baseline.json` is read with `git diff --stat` alone. The held-out
     files are never opened.
   - **CI:** PR CI's `cli-tests` runs the tier A spec on Linux. If a run is needed by hand: **CI → Run workflow**,
     `scope=cli`.
6. **CLI and local gates.**
   - `cd cli && npm run typecheck && npx vitest run src/testing/dialAppEval/tierA/`.
   - Then `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)`, and run what it lists
     on the PM's turn.
7. **PR CI, by path.** Expected: `ci/required` green. The jobs:
   - `process-checks`;
   - `firmware-checks`;
   - `pro-firmware-build`: the ESP-IDF build of `harness_pro.bin`, in CI, not by a builder;
   - `pro-golden`;
   - `max-host-checks`, `max-firmware-build`, `max-golden`;
   - `cli-typecheck` and `cli-tests`;
   - `linux-e2e` if the planner selects it for `cli/src/testing/dialAppEval/`. It runs the dial eval's e2e files, the
     held-out one included, unopened.
8. **The look.** Task 6's PNGs against `pro-overview-harness-v1.html`, opened locally with `open`. **Needs the user's
   eye** (Diego, or the PM for him).
9. **On a real Pro.** **Needs the user:** the PM's build and flash, Diego's or the PM's eye.
   - **Setup:**
     - The PM builds `harness_pro.bin` from the final SHA (IDF 5.5.4) with a dev version below the published one
       (`0.0.99-pod`), so OTA does not overwrite it.
     - The PM flashes one V3 Pro, plugged into the Mac's dev daemon.
     - A Harness window is open with two tabs, and one other app has agents (the ChatGPT app or VS Code).
     - No sign-in or backend is needed: the Pro talks to the local daemon over USB.
   - **The person sees, in order:**
     1. Home on the Harness card first, with no pill.
     2. A tap opens the selected tab with the pill under it.
     3. A swipe across the tabs, then Apps, gives the Harness card.
     4. A swipe reaches the other app's card. Its agent's room, then up, lands on that card.
     5. A tab's agent opened from level 2, then up, lands on that tab with the pill.
     6. Close the other app: the tabs, no pill. Reopen it: still the tabs, with the pill.
   - No workflow runs this; it is by hand.

**Proposal (not in this PR):** a manual macOS arm64 workflow for `npm run eval:dial-apps -- --tier a`. Pro firmware
PRs would then get the baseline verdict without a turn on the PM's Mac. PR CI's `cli-tests` covers the spec, but not
the report's verdict.

## Open questions

Resolved by the PM (2026-12-08): **A**. The two tests that pin the 2026-11-20 rule change with it; the PR body
names this as an intended rule change.

1. **Q1 (resolved: A): the window opens or comes back while Home is on level 1.**
   - **Why the spec is silent:** it says only a fresh nav is on level 1 and the level is remembered. It does not say
     where Home lands when the view goes from no window to a window:
     - (a) after the person tapped Harness's own card on the no-window list (`app.pick harness`, which brings the
       window);
     - (b) when the window simply returns while Home was on another app's card or on Harness's row.
   - **What today does:** Tabs on the selected tab, for both. That is the earlier item's open question 3, pinned by
     `nav_test_home_window_returns` and `pick_of_harness_waits_for_nothing`.
   - **Options:**
     - **A (recommended).** Follow the remembered level:
       - (a) Harness's pick sets level 2, so its tabs show when the window opens, as tapping the Harness card does
         with a window;
       - (b) level 1 stays on the same app's card by id, and Harness's row becomes the Harness card.
     - **B.** Keep today's rule: the window coming back always shows level 2 on the selected tab.
   - **What the draft assumes:** A, in Task 1 (the `POD_A_PICK_APP` and sync lines, `nav_test_home_window_returns`)
     and Task 3 (`pick_of_harness_waits_for_nothing`). B would change those, plus a sync rule for the no-window to
     window edge.
