# Harness Max M4: the Apps page and the Done recap (design)

Item #5048. Roadmap: `devices/harness-max/mockup/max-roadmap-v5.md` section 4, row M4, quoted on #4887. Pixels:
`max-ui-v5.html` frames 01 `overview`, 07 `recap`, 08 `toast` and 09 `apps`, at 1920x480. Both files are untracked in
the MacBook's main clone.

## Goal

What Diego sees on his Max:
- **The Apps page.** A tap on the Overview's app column opens a page of the computer's apps that have agents. A tap on
  an app card shows that app's agents and brings the app forward on the computer. That is the roadmap's "open an app
  on the computer".
- **The Done recap.** A finished turn's agent page matches v5 frame 07. A turn whose agent asked to be told files a bell
  entry.

## Decisions

From the PM's approval, the leader's item comment, and the leader's answers on 2026-12-10, all four (a):
- **Firmware only.** No `cli/` change: the daemon already sends what is needed (see below).
- **Reuse the Pro's model, never copy it.** The Pro's Apps and recap model is reused through small seams in the Pro
  tree, as M3 did. The Pro goldens stay byte-identical.
- **Copy and empty lists.** Copy is short, and an empty list shows nothing.
- **Builds and flashing.** There is no flash and no IDF build without Diego's go. The builder runs host tests and
  goldens only.
- **Recap scope (Q1 a): frame 07 whole.**
  - The chip with the turn's age.
  - The 72 px Back.
  - 4 lines, then the text scrolls.
  - The `summary` frame's `tier` honoured: a turn that asked to be told files a bell entry, and a done turn never
    toasts.
- **More than 6 apps (Q2 a).** The cards go in sideways pages of 6. The daemon caps the list at 16 rows, so there are
  at most 3 pages.
- **Card order and empty apps (Q3 a).**
  - Harness first (the `harness` row, sent while the Harness window is there), then the daemon's order.
  - An app with `count` 0 gets no card. This departs from v5, which draws `cursor` with no count: an empty list shows
    nothing.
- **Seam and merge order (Q4 a).**
  - The app helpers move out of `pod/pod_view.c` into a new pure `pod/pod_apps.{c,h}`.
  - The seam and every task after it start only after #5045 (#4962 Inbox) has merged, on a branch rebased onto it.
  - Tasks that touch none of #5045's files start on main.
  - If the plan's go comes while #5045 is still open and nothing else is ready, the item is parked as
    `docs/joining.md` "Parked" says (#5006).

## What exists (main d10c4b8fea)

**The daemon** (`cli/src/cable/cableSession.ts`). Every feature is gated on the hello's feature strings, not on the
board. The Max sends the Pro's hello (`pro_cable.c:254-277`) with `board:"max"`, so it gets:
- `apps`: `shown`, plus rows of `{id, name, count, waiting, working}`, at most 16 (`:3335-3356`).
- The `app.pick` handling (`:1883-1904`): it sets the shown app and brings that app forward on the computer.
- `summary` with `tier` (`:4053` live, `:3519` restore).

**The Pro's model**, in Pro files the Max already compiles:
- `pod_model.c` parses and stores apps: `apps[16]`, `app_count`, `app_shown`, `apps_switch`.
- It also holds the recap (`recap`, `line_at`, `recap_lines`) and the unread list: `pod_model_unread_add`,
  `pod_notice_count`.

**Pure app helpers the Max cannot link.** `pod/pod_view.c:35-75` holds `pod_home_switch`, `pod_home_app_cards`,
`pod_app_agents` and `other_app`. They are pure C, but that file also includes the Pro's view headers (`ph.h`,
`pod_render`).

**The Max today:**
- `max_feed_apps` stores the list.
- The Overview's app column (`max_view.c:534-552`) draws the shown app or the Harness tile, with no hit (M1 design:
  "Apps is M4").
- The agent page draws the recap when the turn is done: golden `page-done`, 4 rows and an ellipsis, a 104 px Back
  icon.
- `max_feed_summary` ignores `tier`.
- `MAX_VIEW_HITS` is 5.

## Design

### The Apps page (frame 09)

**Opening it.** A tap on the Overview's app column (272x480, frame 01) opens Apps. The column also opens Apps when the
Overview is "No agents yet" (frame 11). Nothing changes in how the column looks.

**Layout** (frame 09, positions in px):
- Header "Apps" in SemiBold 46 at (40,40).
- A chevron at (60,180).
- A 2 px line at x 238.
- Back is the whole 238x480 column.
- Cards at x = 256 + i*276, y 32, each 264x416 with radius 28, in the cell colour. A card's border is lavender when the
  app is `shown`, else #1d1e25.

**A card:**
- The app's 104 px icon at (x+80, 64), from `max_app_icons`. The Harness card uses the Harness tile the Overview
  already draws in code (`max_view.c:273`).
- The name in SemiBold 36, centred at y 190. It is the row's `name`, cut to the card's width.
- The count in Regular 30, dim, at y 242: `1 agent` or `N agents`.
- State dots, 16 px, centred at y 300, gap 10. They come from the row's counts:
  - `waiting` yellow dots first;
  - then `working` lavender dots;
  - then the rest faint, up to `count`;
  - at most 8 dots.

  The row has no per-agent done state, so v5's green dot is not drawn on a card. The Overview cell carries "done".
- On the shown app only: the chip `Shown` (lavender, 52 high, 28 px text) at y 360.

**Which cards, in what order.** The seam's `pod_apps_cards()` (see Seams) builds the list:
- The `harness` row first when it has agents.
- Then every other row with `count > 0`, in the daemon's order.

With no such row the page shows only its header and Back.

**Pages.** 6 cards fill a page; more go on pages 2 and 3.
- A sideways swipe on the cards turns the page. A swipe past the first or the last page does nothing.
- There are no page dots, as v5 draws none.
- A page with fewer than 6 cards leaves the rest of the glass empty.

**A tap on a card:**
- Sends `app.pick` with the row's id (`pro_cable_send_app_pick`, unchanged).
- Goes back to the Overview at once. The Overview shows the old list until the daemon's next `apps` and ring arrive.
  It does not wait for them, and there is no "landing" hold: the Pro's 5 s landing guards its Home list's scroll, which
  the Max does not have.
- A pick wins until another app comes forward on the computer. That is the daemon's rule; the firmware adds none.

**Leaving the page.** Back, or a link drop, goes back to the Overview. The page also closes when a Needs you card takes
the glass, as every page does today (the card's own rules, M3).

**Hits.** `MAX_VIEW_HITS` grows from 5 to at least 7: Back plus 6 cards. Its RAM is checked against the frame-size
rule in `test/run.sh` (`-Wframe-larger-than=4096`).

### The Done recap (frame 07)

The agent page for a turn that is done, compared with M2's `page-done`:
- **Back column.** 160 wide, with the app's icon at 72 px at (44,268). M2 draws it at 104 px. Only the done page
  changes: the working and talking pages keep their Back as now, unless v5 draws them at 72 too. The plan checks each
  frame and lists every golden that changes.
- **Name and chip.** The name in SemiBold 52 at (560,40), then the chip `Done · <age>` with background #06231a, 28 px
  to the name's right.
- **The age.** It counts from the moment the model marked the turn done:
  - under a minute: `Done · now`;
  - under an hour: `Done · Nm ago`;
  - under a day: `Done · Nh ago`;
  - otherwise: `Done · Nd ago`.

  It redraws only when its text changes, so at most once a minute.
- **The recap text.** Regular 36/48 at (560,140), in a 1150x192 box that holds 4 lines.
  - A longer recap shows its first 4 lines, then scrolls with a vertical drag on the text box, line by line, up to its
    stored end. The model already holds up to 64 lines and 2048 bytes.
  - There is no ellipsis once it scrolls.
  - A new turn covers the recap, as now.
- **Below the text.** The mic and `Tap to talk` at (560,384), the next column, and the page hit (1584x480, talk), all
  as on the working page.

**`tier`:**
- `max_feed_summary` takes the frame's `tier`, as the Pro's `pro_app_summary` does.
- If it is not silent, the Max files an unread entry with the Pro's model call (`pod_model_unread_add`, with the
  recap's sentences joined as `pod_ui_notify_text` joins them). The seam makes that join a pure call both boards use.
- If the agent's own page is on the glass, the entry is read at once.
- A done turn never toasts and never beeps on the Max (frame 08), whatever its tier.

**The bell:**
- The Overview's bell counts the Needs you rows plus the unread done entries (`pod_notice_count`, the Pro's count).
- A tap on the bell opens the newest notice:
  - a Needs you row opens its card, as M3 does;
  - a done entry opens that agent's page (the recap) and marks it read.

  v5 draws no separate bell card for a done turn, so the agent's page is that card.
- The Overview cell turns green with the recap's first words, as M2 already does.

### Seams in the Pro tree

1. **`pod/pod_apps.{c,h}` (new, pure).**
   - It takes `other_app`, `pod_home_switch`, `pod_home_app_cards` and `pod_app_agents` out of `pod/pod_view.c`, moved
     unchanged.
   - It adds `pod_apps_cards(m, out, cap)`: the Apps page's order (Harness first when it has agents, then the rows with
     `count > 0`).
   - `pod_view.c` includes the new header.
   - This is done on top of #5045, which edits `pod_view.c`.
   - The Pro's build lists the new file, and its host tests link it.
   - `scripts/ci-plan.py` `PR_READS["max"]` gains `pod_apps.*`, as M3 added `pod_card.*`.
2. **The recap's joined text.** The join loop inside `pod_ui_notify_text` (`app/pod_glue.c:1144-1155`) becomes a pure
   `pod_model_recap_joined(agent, out, cap)` in `pod_model.c`, which the Max already compiles. `pod_ui_notify_text`
   calls it, and its output is byte-identical.

Each seam keeps the Pro's behaviour, so `bash test/golden.sh --check` and the Liberation check pass unchanged. The
Pro's image grows by at most +1 KB (M3's bar).

### Out of scope

- Any `cli/` change.
- New icons, but one: Harness keeps its drawn tile, and #5045's baked Harness icon is not used here. The one new icon is
  the Terminal card's `>_` tile in the Max's 104, 72 and 44 px sets (the leader, 2026-12-10, after the final review: the
  daemon's `terminal` app had no icon), drawn in the set's style as v5's mockup draws it.
- Page dots on Apps.
- A per-app done dot.
- The Recents/`talked` list and `POD_A_TALK_APP` from #5045.
- Flashing, and IDF builds by the builder.
- M5 (OTA key, factory image).

## Goldens (1920x480, `devices/harness-max/firmware/test/golden.sh`)

New:
- `apps`: 6 cards, Harness first, orca shown.
- `apps-page2`: 9 apps, the second page.
- `apps-none`: header and Back only.
- `recap`: frame 07 as drawn: chip, 72 px Back, 4 lines.
- `recap-scrolled`: a long recap after a drag.
- `overview-bell-done`: the bell counting one done entry.

Changed, each named with its reason in the plan:
- `page-done` (the 72 px Back and the chip).
- Any other frame whose Back v5 draws at 72 px, if the plan finds one.

Unchanged: every other Max golden, and every Pro golden (`golden.txt`, `golden-liberation.txt`).

## Tests (host, red then green)

- **`pod_apps`:**
  - order: Harness first, `count` 0 dropped, the 16-row cap;
  - the moved helpers keep the Pro's results.
- **`max_feed`/`max_app`:**
  - the app column opens Apps;
  - a card sends `app.pick` with its id and lands on the Overview;
  - Back and a link drop close the page;
  - a swipe turns the page and stops at the ends;
  - a Needs you card closes the page.
- **Recap:**
  - the age copy at 0 s, 59 s, 60 s, 59 min, 60 min and 1 day;
  - a drag scrolls a long recap and stops at its end;
  - a new turn covers it.
- **`tier`:**
  - silent files nothing;
  - notice files an entry and does not toast;
  - alert files an entry and does not toast or beep on the Max;
  - an entry for the agent on the glass is read at once;
  - a bell tap on a done entry opens its page and reads it.
- **`pod_model_recap_joined`:** the Pro's joined text is byte-identical to before (a test over the old loop's cases).
- **Budgets:** the frame-size rule for every new Max file, and a 1 KB stack cap on `pod_apps.c`, as `pod_card.c` has.

## Overlap with #5045 and merge order

PR #5045 (#4962 Inbox, open, waiting for Diego's board session) edits:
- `pod/pod_view.c`;
- `pod/pod_model.{c,h}` (the `talked` list, `pod_model_app_name`);
- `pod/pod_nav.{c,h}`;
- `pod/app_icons.h`;
- `pro_cable.c`;
- the Max's `CMakeLists.txt` (`CABLE_SCREEN_MODES=0`);
- the Pro's tests and goldens.

M4's two seams and the Max `CMakeLists.txt` change all touch those files. So:
1. #5045 merges first.
2. M4's branch rebases onto it before any seam task.
3. The Max-only tasks that touch none of those files may start on main, if the plan has any.

If the plan's go comes while #5045 is still open and no task is ready, the item is parked (#5006): the spec and plan are
committed and pushed with no PR, and the comment names #5045.

## Size

Firmware only:
- 2 small seams in the Pro tree;
- 2 views and a feed change on the Max;
- about 6 new goldens and 1 or 2 changed.

The roadmap estimates 1 or 2 PRs; this is one PR unless the plan finds the seams worth a PR of their own. The plan is
**hard** by the rule (two components: the Pro tree and the Max), so it is planned at `xhigh`.
