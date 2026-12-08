# Harness Pro: Overview in two levels, Harness in the app list (#4813)

Status: approved by the PM on 2026-12-08; the plan's open question Q1 answered A (below, "The level is remembered").
Branch `feat/4813-pro-overview-harness-app`, from `main` a1edb82351.
Firmware only (`devices/harness-pro/firmware`, the `pod/` layer and its tests), plus the tier A eval's Pro driver
(`cli/src/testing/dialAppEval/tierA/proSimDial.ts`). No daemon change.

Context: issue autonomous-ai/openharness#4813; Diego's approved mockup
`devices/harness-pro/mockup/pro-overview-harness-v1.html` (main checkout, gitignored, 2026-12-08) with its
recommendations; the item that made the pill, [2026-11-20-pro-apps-screen-design.md](2026-11-20-pro-apps-screen-design.md).

## Why

Today, with a Harness window and another app with agents, Home opens on the Harness tabs and a "Tabs | Apps" pill sits
under every page. The Apps list leaves Harness out, because the tabs are Harness. Diego wants Harness to be one app
among the others: the app list comes first, Harness is its first card, and the tabs are what is inside Harness.

## Terms

- **The pill condition**: `pod_home_switch(m)` as today: a window, the daemon's `apps.switch`, and another app (an `apps`
  row with agents whose id is not `harness`). This item does not change it.
- **Level 1, the app list**: Home's list is the Harness card, then the other apps' cards.
- **Level 2, the tabs**: Home's list is Harness's tabs, with the pill under it.
- With a window, the daemon's `apps` frame never carries a `harness` row (`cableHost.ts` `tabApps`), so the Harness
  card is made on the Pro from the tabs.

## What the person sees

**The pill condition holds** (a window and another app with agents):
- **Level 1 (the start):** Home's pages are the Notices card (while there are notices), the Working card (while an
  agent works), the **Harness card**, then the other apps' cards in the daemon's order. No pill on this level.
  - Tap the Harness card: level 2, on the desktop's selected tab (the first tab when none is selected), as the pill's
    Tabs cell does today.
  - Tap another app's card: that app's ring opens, as today.
- **Level 2:** the Notices and Working cards, then the tab cards, as today's Tabs list, with the pill under every page,
  Tabs filled. Swiping across tabs and tapping a tab to open its agent work as today.
  - Tap Apps on the pill: level 1, on the Harness card; the pill goes. A tap on Tabs (the filled cell) does nothing.
  - No tab at all: level 2 shows the wordmark with the pill, so Apps still leads back.
- **Home from a room** (swipe up, or Back) opened from a tab card lands on level 2, on that tab, as today.
  A room opened from an app card lands on level 1, on that app's card, as today. A room opened from the Working card
  leaves Home on the Working card, on the level it was on.
- **The level is remembered.** Once the person is on the tabs (they tapped the Harness card, swiped across the tabs, or
  came Home from a tab's room), the tabs stay the list until they tap Apps, also when the other apps go and come back.
  Only a Pro that has just started (the nav's first state) is on level 1. A Pro that starts with only Harness and whose
  person has not touched the tabs is on level 1 when another app appears, on the Harness card.
  The window opening or coming back follows the remembered level too (the plan's Q1, answer A): on level 1 Home stays
  on the same app's card, and Harness's row of the no-window list becomes the Harness card. A tap on Harness's row
  with no window sets level 2, so its tabs show when its window opens. This replaces the 2026-11-20 rule (the window
  coming back always showed the tabs, on the selected one).

**The Harness card** is drawn as the firmware draws a Harness row with no window today (golden `apps:nowindow`): the
Pro's dark gradient (`PH_RAISED` to `PH_GROUND`), no icon, "Harness" on the name line, the count of every agent in
Harness's tabs (each agent once) with "agents", and the "N working" and "N asking" pills of those agents (no
"All done", no row of engine logos). It shows also with 0 agents. Its neighbour peek is its gradient and name. Its
equaliser and pulse move as an app card's do.

**The pill condition does not hold:**
- Only Harness has agents (a window, no other app): Home is the tabs with no pill, exactly as today.
- No window: Home lists the app cards (Harness's row included when the daemon sends it), no pill, exactly as today.

**No new visible copy.** "Harness", "agents", "N working", "N asking", "Tabs" and "Apps" are strings the firmware
already draws; only when they show changes.

## Design

One new Home page, one inverted nav flag, and the pill drawn on level 2 only.

- **`POD_HOME_HARNESS`** (`pod_view.h`): a Home page value between the last tab index and `POD_HOME_APP0` (31, with
  `POD_TABS_MAX` 24 and `POD_HOME_APP0` 32; a static assert keeps it so). Pages stay sorted by value, so
  `pod_home_clamp` and the neighbour peeks work unchanged. `POD_HOME_PAGES_MAX` covers Notices, Working, Harness and
  every app card.
- **`pod_nav_t.home_tabs`** replaces `home_apps`: false (the zeroed nav) is level 1. `pod_home_apps(nav, m)` is
  `pod_home_switch(m) && !nav->home_tabs` with a window, and unchanged with none. The pill going no longer clears it.
- **`pod_home_pages`**: on level 1 with a window, `POD_HOME_HARNESS` comes before the app cards. `pod_home_app_cards`
  keeps its meaning (the other apps while the pill condition holds), so `POD_HOME_APP0 + k` still names other apps.
- **Nav actions** (`pod_nav.c`):
  - `POD_A_HOME_TABS` (the Harness card's hit, and the pill's Tabs cell): from level 1, `home_tabs = true`, Home on the
    selected tab or the first page.
  - `POD_A_HOME_APPS` (the pill's Apps cell): from level 2, `home_tabs = false`, Home on `POD_HOME_HARNESS`.
  - `POD_A_SCROLL` on Home while it lists tabs, and landing on a tab card (`home_on_tab`), set `home_tabs = true`;
    landing on an app card (`home_on_app`) clears it.
  - `pod_nav_sync`: on level 1, a page that is a tab index (the list turned from tabs to apps) becomes
    `POD_HOME_HARNESS`; on level 2, a page at `POD_HOME_HARNESS` or past it becomes the selected tab, as the app pages
    do today.
- **Drawing** (`ph_overview.c`): `card_of` makes the Harness card from the tabs (a `harness_card` beside `tab_card`
  and `app_card`); its hit is `POD_A_HOME_TABS` (id `harness`); `ph_home_moves` covers it; `home_pill` is drawn only
  while the pill condition holds and Home lists tabs, so its Tabs cell is always the filled one.
- **Comments and docs**: `ph.h`, `pod_view.h`, `pod_nav.h` and the header of `ph_overview.c` say the new rules.

Considered and left out: the daemon sending a `harness` row with a window (a daemon change, and its count is not the
tabs' count); the tabs level as its own frame on the nav stack (the stack has 4 frames and every Back path would
change).

## Testing

- Host tests (`test/run.sh`): `test_pod_nav.c` for pages, levels, the remembered level and sync; `test_ph_views.c` and
  `test_ph_glue.c` for the drawn Harness card, its hit and the pill only on level 2; `test_pro_app.py` and
  `test_pro_sim.sh` / `pro_sim.c` where they walk the pill today. Each behavior change red first, then green.
- Renders: `test/pod_render.c` gains a level 1 screen with a window (`apps:harness`, Home on the Harness card) and
  `tabs:switch` becomes level 2; `apps` stays Home on ChatGPT's card (no pill now). The golden baselines
  (`golden.txt`, `ph_perf_baseline.txt`) are rewritten for the screens that change, and the new screens are compared by
  eye with the mockup's images (`pro-0812-img/`).
- Max: `devices/harness-max/firmware/test/run.sh` (Max builds parts of Pro's `pod/`).
- Tier A: `proSimDial.ts`'s `pick` reaches an app's card past the Harness card (tap Apps when the pill shows, then swipe);
  a full tier A run on the Mac, after the PM's go, must not score below the baseline. No held-out data is opened.
- Not here: an IDF build, a flash, serial or `harness` commands. The PM builds the firmware from the final SHA.
