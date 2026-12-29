# Remove Inbox mode from every board (#5339)

## Intent

The user (Diego, 2026-12-14): "I don't need the Inbox mode on the device. Remove it. Don't build that mode; only the
normal mode." Then: "The Pro has no Inbox mode any more. Remove Inbox mode entirely."

The Harness Pro shipped an Inbox mode (#4962) next to its Pets mode; #5337 (#5320) added one to the Harness Max at
`dc9020a956`, on `main`, unreleased and never flashed. Both go. Each device keeps only Pets, which draws as it does
today. The PM approved the wider scope (issue comment 7695893514) and the leader approved this design.

## Goals

- Nothing of Inbox mode is left on any board, in the daemon or in the Device app (code standard 2).
- The Pro's Pets goldens stay byte for byte: the 938 Pets lines of `test/golden.txt` and of
  `test/golden-liberation.txt` are unchanged; only the 215 Inbox lines go.
- The Max loses what #5337 added and keeps #5353's Pets Overview: 34 goldens (main's 48 less its 14 Inbox screens,
  each kept hash byte for byte), its host tests passing.
- A Pro (or Max) already set to Inbox comes up in Pets after the update.
- No mix of versions shows a mode that no longer exists, or fails.

## Non-goals

- No change to Pets' look or behavior, to the round dial or to the Eye.
- No new setting, menu or frame.
- `#5330` (the Max's Pets rework) is not part of this; it starts after this merges.

## Approach

Considered: (a) put back the per-board `CABLE_SCREEN_MODES` switch, leaving the Pro's Inbox; (b) remove the mode
everywhere. The user's second word makes (b) the only fit, so the switch is not restored and the setting goes with the
mode.

## What goes, with its reader

- **The `screen` setting** (read by the mode switch only):
  - firmware: `screen` in `settings` and `settings.set` (`pro_cable.c`), `config_load_screen`/`config_save_screen` and
    the NVS key `screen` (`config_store`), `pro_app_screen`, booting in the stored mode (`pro_app.c`);
  - daemon: `DeviceSettings.screen`, `screen` in `REPORTED_KEYS` (`uiSkin` stays), the screen path of `setSettings`
    (`cableSession.ts`), `deviceSettingsPatchSchema.screen` (`harnessDevices.ts`), the watch line's `screen` and the
    `{"screen"}` line (`devices/client.ts`);
  - Device app: `ScreenMode`, the Screen submenu, `MenuAction::Screen`, `Effect::SetScreen`, `watch.screen`, the menu
    ids, the parity rows; the Screen block of `device-app/scripts/e2e/linux.sh`.
- **The `recents` frame** (read by Inbox Talk's Recents list only): the hello's `recents` capability, `handle_recents`,
  `pro_app_talked`, `pod_model`'s `talked`; daemon `cable/recents.ts`, `syncRecents` (session and fleet), the
  `TalkedLog` and `stampTalked` in `services/devices.ts`, `CableHost.recents`, `library` and `harnessAgents`, and the
  `outsideRing` measure (a Recents pick).
- **`needs` rows' `.app`** (read by the Inbox page's where line only): the daemon's `.app` on P4 boards (`needs.ts`)
  and the Pro's `ht_need_t.app`, `age_s`, `got_ms`. `ageS` stays on the wire: the round dial still checks it.
- **The Pro's Inbox code:** `ph_needs_page.c`, `ph_needs_calm.c`, `ph_needs_talk.c`, `pod_calm.c`; the Inbox parts of
  `pod_nav`, `pod_glue`, `pod_view`, `pod_model` (`pod_mode_t`, the calm pick, `talked_off`, `tab_waits`, `app_name`,
  `pod_model_rand`), `ph_view`, `ph_chrome`, `ph.h`, `pro_app.c`; `pod_check`, `pod_card_where`, `POD_SENT_MS`,
  `ph_stroke45`, `pod_clock_hhmm`, `pod_clock_date`; `POD_NAV_DEPTH` 5 → 4; the Inbox-only `full` argument of
  `ph_need_letter`/`ph_need_body` and `ph_talk_scene_w`.
- **The Pro's Inbox art:** fonts `ph_sb_30`, `ph_num_96`, `ph_bd_36` and `ph_num_230`'s colon; app icons at 60, 26, 24
  and 44 px and Harness's own icon on the Pro (the Pro's Pets reads only 72 px; `harness.png` stays, for the Max's
  Pets since #5353); the icon budget's test back to its old cap.
- **The Max's Inbox:** what #5337 added to the Max goes (`git show dc9020a956 -- devices/harness-max`) and #5353's
  Pets Overview stays, with the Max parts of `gen_app_icons.py`, `gen_fonts.py` and `test_app_icons.py`. `scripts/ci-plan.py`'s
  `PR_READS["max"]` drops the six paths #5337 added (`ph.h`, `ph_ink.c`, `pod_calm.{c,h}`, `pod_clock.{c,h}`); two
  independent planner security reviews, named in the pull request body.
- **Tests and goldens:** the Pro's 43 Inbox screens (`needs:*`, including `needs:pets:*`: 215 lines in each golden
  file), `test_pod_calm.c`, the Inbox sections of `test_ph_glue.c`, `test_ph_views.c`, `test_ph_need.c`,
  `test_pod_nav.c`, `test_pod_model.c`, `test_pod_card.c`, `test_needs.c`, `test_pro_cable.c`, `test_pro_app.py`,
  `stress_pro_app.c`, `test_app_icons.py`, `test_fonts.py`, the `needs:*` lines of the `ph_perf` baseline, and
  `cli/e2e/dialProInbox.e2e.ts` (its clock case moves to a kept e2e).
- **Docs:** `cable.md`'s screen, recents and `.app` rows (its clock rows name the holiday look as their reader),
  `firmware/README.md`'s `needs:*` names, `naming-system.md`'s Inbox term, the design doc's Screen rows, and the four
  Inbox plans (`2026-12-09-pro-inbox-mode-*`, `2026-12-14-max-inbox-mode-*`).

## What stays

- **The `clock` frame**, `pod_wall_t`, `pod_clock_local`, `pod_xmas_on`, `pro_app_wall`, `handle_clock`: Pets reads it
  for the holiday look (#5141, `pod_glue.c`'s `pod_pet_season`), and the round dial for its date (#5142).
- **Seams Pets calls:** `ph_ink.c` (less `ph_stroke45`), `pod_model_tab_agents`, `pod_fmt_age`, `pod_home_working`,
  `ph_engine_tint`, `ph_tab_engine`, `ph_working_mark`, `pod_clock.c`.
- **Pets' Notices screen** `ph_inbox.c` and `POD_V_INBOX`, the Pets `Recent` tab (`POD_TAB_RECENT`,
  `pod_model_recent`): Pets' own, only the word is shared. Also unrelated: agent messages' inbox, `questionInbox`,
  `cable/hosts/inbox.ts`.

## A device already in Inbox

The firmware no longer has a mode: `pod_model` has no `mode`, and nothing reads the NVS key `screen`. A stored `inbox`
is ignored, not erased: erasing would be code for a removed thing, and the key holds one byte. Tests: a
`test_pro_app.py` boot with the old Inbox value stored shows Pets' Overview, and a source check that no firmware file
reads the NVS key `screen`.

## Mixed versions

- **New CLI, old Pro** (Inbox firmware, perhaps set to Inbox): `readSettings` drops the hello's `settings.screen`, and
  `screen` is never reported; no `recents` frame is sent, so that Pro's Inbox Talk lists Apps without Recents; the
  clock still flows; the Device app shows no Screen menu. A Pro left in Inbox stays there until it takes the update
  the daemon offers. Nothing fails. A test feeds an old hello with `screen: "inbox"` and `recents: "v1"`.
- **Old CLI, new Pro:** the hello has no `screen` and no `recents`: the old CLI sends no recents and reports no screen,
  the old Device app's menu is absent with no `screen` (its own test), and the old CLI's `setSettings` refuses a screen
  write as not reported.
- **Old Device app, new CLI:** the watch line has no `screen`, so no menu; a stray `{"screen":…}` line matches no branch
  of `client.ts`' line handler and is ignored.
- **New Device app, old CLI:** an old line's `screen` is a field serde does not know (`DialStatus` has no
  `deny_unknown_fields`): no menu. A test pins it.
- **Max:** never flashed with Inbox; no mix.

## Tests first

- Firmware: the Pro's hello has no `screen` or `recents`, and keeps `clock`.
- Daemon: an old Pro's hello with `screen: "inbox"` and `recents: "v1"` reports no screen and gets no `recents` frame,
  and gets the clock; `deviceSettingsPatchSchema` refuses a `screen` patch.
- Device app: a status line with `screen` shows no Screen submenu; the Linux e2e finds no Screen item.

## Gates

The Pro's and the Max's `test/run.sh`; the Pro's goldens under both fonts (Pets lines byte for byte); the Max's 34
goldens; cli-core (`HARNESS_TEST_WORKERS=4`, Node 24.22.2) and the dial e2e; the Device app's cargo tests and Linux e2e
in CI (no cargo on the build Mac); two planner security reviews.

## Releases

After the merge, each by its owner: the CLI at once; the Pro by OTA with the manifest verified; the Device app with its
next release; the Max only on Diego's word. The CLI first is safe in every mix above.
