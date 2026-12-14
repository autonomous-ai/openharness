# Harness Max: the Inbox mode (#5320), design

Approved by the leader on 2026-12-14. It is Builder08's [code design on #5304](https://github.com/autonomous-ai/openharness/issues/5304#issuecomment-7690633684), checked on main 752aa74437, with the correction and additions below.

The mockup it builds is v3, gitignored at `devices/harness-max/mockup/inbox-mode/index.html` in `openharness-wt/5304-max-inbox` on the Mac Studio. Its pixels are final.

**Verdict:** Builder08's design, with one correction and four additions.

- **Correction:** Orbit and Clock are drawn by the Pro's own code through a seam. Builder08's design redraws them in `max_view.c`, which would make them a second copy.
- **Additions:** the small helpers the page shares go to `pod/`, the boot reads the stored mode, the Talk lists' state lives in `max_feed`, and a note on the item text.
- Everything else stands as Builder08 wrote it.

**Checked and holding on main**
- **Daemon: no change.**
  - `cableSession.ts` sends `clock` and `recents` to any device whose hello lists them (`recentsOn`/`clockOn`, line 1032).
  - `readSettings` keeps `screen` from any board (line 861).
  - `setSettings({screen})` goes out as `settings.set` to any device that reported `screen`.
  - Nothing reads `board === 'pro'` for these; the only board branches are in `fwPush.ts` (the OTA key) and `cableFleet.ts` (the name).
- **Device app: no code change.**
  - `model.rs:75` shows `Screen ▸ Pets / Inbox` whenever `settable(state).screen` is Some. `settable` checks only the CLI, the daemon, attached and not updating.
  - Changes: the `types.rs:27` doc comment ("a Max") and one `model.rs` test for a Max status that carries `screen`.
- **Cable.** `CABLE_SCREEN_MODES=0` is set only by the Max's `CMakeLists.txt:110`, `run.sh:140` and `test_pro_hello.py:111`. Removing the flag and its `#if`s (`pro_cable.c`, `pro_app_api.h:127`, `test_pro_cable.c`) leaves one cable for both boards.
  - The `screen` setting is reported from `config_load_screen()` in `pro_cable.c:219`.
  - The Max already compiles `config_store.c`.
- **Note on the item text:** `pod/home/ph_inbox.c` is the Pets mode's *Notices* list, not the Inbox mode. The Inbox mode is `ph_needs_page.c`, `ph_needs_calm.c` and `ph_needs_talk.c`, steered by `pod_nav.c` and `pod_glue.c`.

**1. Seams: what the Max reuses from the Pro, and how**

Nothing is copied. Each shared piece is either already in `pod/` or moves there, and the Pro calls the moved code at its old place, so its goldens stay byte for byte.

| Piece | Today | Seam |
|---|---|---|
| Needs list, Reply/Clarify/Again/Sending, k/N | `pod_card.c`, `needs.c`, `pod_model.c` (already in the Max build) | none: the Max's card drives them today |
| Wall clock, Recents, calm pick | `pod_model_wall`, `pod_model_talked`, `pod_model_calm_pick` | none |
| hh:mm, date | `pod_clock.c` | added to the Max's CMakeLists, `golden.sh` and `run.sh` |
| **Orbit and Clock** (the asleep Claude, the rings, the dots, the colon, "N working") | `static` in `ph_needs_calm.c` (181 lines), with `ph_working_mark` in `ph_overview.c` and `ph_text` in `ph_chrome.c` | **moves to a new `pod/pod_calm.c`**: `pod_calm_draw(s, which, model, now_ms, dx, dy, hint)` and `pod_calm_next_ms`, plus `pod_working_mark` (renamed and moved; its 3 callers follow). `ph_needs_calm` becomes a call with (0, 0, the link hint). The Max calls it with the mockup's origin: Orbit (+600, −120), centred on 960, 240; Clock (+600, −100). It passes no hint, because the Max shows its own Not connected screen. |
| "App · place · age" | `where_line` static in `ph_needs_page.c` | moves to `pod_card.c` as `pod_card_where()`, pure text, used by both |
| The sent check (v7's tick) | `ph_check` static in `ph_needs_page.c` | moves to `pod_draw.c` as `pod_check()`. The 900 ms timing stays in each nav (`PH_NEEDS_SENT_MS`), shared through a constant in `pod_card.h` |
| Recents' "not on this computer" and a tab that waits | `talked_off`, `tab_waits` static in `ph_needs_talk.c` | move to `pod_model.c` (`pod_model_talked_off`, `pod_model_tab_waits`) |

**Not reused, as Builder08 says:**
- `ph_needs_page.c`'s layout, `ph_needs_talk.c`'s lists, `pod_nav.c` and `pod_glue.c` stay the Pro's.
- Why:
  - they place for the 720 × 720 round glass;
  - the Max's layout differs: the header and card are wider, and Recents and Apps sit side by side;
  - the Max already routes through `max_feed` and `max_gesture`.
- The rules (D-numbers) come from `docs/plans/2026-12-09-pro-inbox-mode-design.md`.

**2. Max firmware**
- **`max_app.c`, three hooks:**
  - `pro_app_screen` saves nothing (pro_cable already saved it) and sets `feed.inbox`;
  - `pro_app_wall` calls `pod_model_wall`;
  - `pro_app_talked` calls `pod_model_talked`.
  - All three run under the lock, as the other hooks do.
  - **Added:** at boot, `config_load_screen()` sets the mode, as `pro_app.c:1307` does. Without this, the Max would come back in Pets after a reboot.
- **`max_feed.c`: the Inbox state.** It is pure, so `test_max_feed.c` covers it.
  - `inbox` (on or off), the calm pick taken when calm begins, the sent check's start, and a Talk stack (Talk lists → Harness Tabs → agents → listening, plus Apps → an app's agents).
  - `max_feed_screen` picks the screen:
    - with `inbox` on: the sent check, else the page while a row waits, else calm, or Talk's top frame;
    - with `inbox` off: as today.
  - New kinds: `MAX_SCREEN_INBOX_PAGE`, `MAX_SCREEN_CALM`, `MAX_SCREEN_TALK_LIST`, `MAX_SCREEN_SENT`. Listening reuses `MAX_SCREEN_TALK`.
  - In Inbox mode there is no finished-turn toast and no bell; the chime still sounds (the Pro's D22a). Unlinked, it shows the Max's Not connected screen and never calm, as D22c puts the hint in place of "All clear".
  - A mode switch has no fade.
- **`max_view.c`:**
  - the page: today's card body with the compact header (pet with the orange rim, name, `pod_card_where`, small mic), Reply and Clarify on the right with k/N under them, and the 8-line card that scrolls inside;
  - calm (`pod_calm_draw`);
  - the Talk lists: Recents (5) and Apps side by side, with Tabs and agents lists, ‹ on each screen past the first, and the orange "Needs you · N" tab;
  - the sent check (`pod_check`).
  - All pixels come from v3. The file is 1515 lines today; if the new screens push it past about 2000, they go in a new `max_inbox_view.c`, compiled beside it, with the header and hits in the same `max_view.h`.
- **`max_gesture.c`:**
  - edge swipes classified by where the stroke starts: `MAX_GESTURE_EDGE_UP` from the bottom band, `MAX_GESTURE_EDGE_DOWN` from the top band;
  - the band and the distance follow the Pro's `POD_BOTTOM_Y`/`POD_EDGE_SWIPE` in px, with the bands at 480 px tall;
  - the right swipe as ‹ is decided in `max_app` by screen kind (Talk lists and listening), not in the gesture;
  - Pets mode never gets an edge swipe.

**3. Device app and docs (same PR)**
- **App:** the `types.rs` comment, plus a `model.rs` test, `the_screen_submenu_shows_for_a_max`, whose status has `board` max and `screen: "inbox"`. A test that fails first isn't possible here: the behaviour already exists, so the test pins it.
- **Docs:**
  - `desktop-design-system.md:1091` ("a Harness Pro or Max");
  - `naming-system.md:47`;
  - `harness-pro/docs/cable.md:45` (the Max now has `clock`, `recents` and `screen`);
  - this design as `docs/plans/2026-12-14-max-inbox-mode-design.md`.

**4. Checks**
- **Red first:**
  - `test_pro_cable.c`, built once: the Max's hello and settings as the Pro's;
  - `test_pro_hello.py`'s max pairs list `clock` and `recents`;
  - `test_max_feed.c`: mode, calm pick, Talk stack, sent check, no toast in Inbox;
  - `test_max_gesture.c`: edge bands;
  - `test_max_view.c`: hits for page, Talk lists and ‹.
- **Goldens:**
  - new Max screens at 1920 × 480: `inbox-1`, `inbox-kn` (4, 2/4), `inbox-long` (scrolled), `inbox-clarify` (the answer line), `inbox-sent`, `calm-orbit`, `calm-orbit-asleep`, `calm-clock`, `calm-clock-working`, `talk-lists`, `talk-tabs`, `talk-agents`;
  - the Max's 29 current goldens unchanged;
  - the Pro's `golden.sh --check` (both baselines) unchanged, which proves the seams moved code without changing it.
- **Gates:** the Pro's and Max's `test/run.sh`, `cargo test` for the Device app (macOS here; Windows and Linux in PR CI), and both firmware builds with ESP-IDF 5.5.4. All run with `HARNESS_TEST_WORKERS=4`.
- **Device:** Diego's hand check on his Max, flashed only with his word, as in #5301:
  - Pets ↔ Inbox from the menu;
  - a question, then Reply and Clarify;
  - calm (Orbit or Clock);
  - Talk by an edge swipe;
  - the mode kept over a reboot.
- **No release.**

**Platforms:** Harness Max firmware; Harness Pro firmware (moved code, goldens unchanged); the Device app tests on macOS, Windows and Linux.

**Calls made by the builder, approved with the design:**
- the `pod_calm.c` seam rather than a redraw;
- no toast or bell in the Max's Inbox mode (D22a), and Not connected while unlinked (D22c);
- `max_inbox_view.c` only if `max_view.c` grows too long.
