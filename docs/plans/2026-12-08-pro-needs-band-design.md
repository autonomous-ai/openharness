# Pro: a band says Needs you is still waiting (#4816)

Issue: [#4816](https://github.com/autonomous-ai/openharness/issues/4816). Mockup: option 3 of
`devices/harness-pro/mockup/pro-needs-pending-v1.html` (gitignored, in the main clone), picked by Diego on 2026-12-08.

## Problem

When the person closes a Needs you card with ✕ and moves to another agent or to Overview, nothing on the Harness Pro
says a question is still waiting. Today the only way back is the Notices card or a swipe down from the top edge, which
opens Notices.

## Goal

An orange band hangs from the middle of the top edge, reading `Needs you · N` with a small down chevron, while N Needs
you questions wait. A tap on it, or a swipe down that starts on it, reopens the existing Needs you card at the first
waiting question. Nothing else changes: no new screen, no new data from the daemon, no new copy beyond `Needs you · N`.

Done when:
- the band shows on the agent screen and on Overview while N >= 1, with the right N;
- a tap or a swipe down on it opens the card at the first waiting question (1/N, Reply, Clarify, ✕ as today);
- it is gone when no question waits, while the card is open, during Talk, during a software update, and on Recap;
- a swipe down on the top edge outside the band still opens Notices;
- host tests cover each of these, golden screens show the band, and the Pro and Max host suites pass.

## Decisions (PM, 2026-12-08)

1. **What N counts:** the Needs you rows held on the device (`ht_needs_t.row`, at most 8) that are not progress-only
   (`ht_need_proceeds`) and whose page is not on the glass (state `BEHIND`, `AHEAD` or `ASIDE`, not `OPENED`). Not the
   daemon's `total`, which also counts progress-only rows and rows the device does not hold.
2. **Where:** the agent screen and Overview only. Hidden on Recap (a long recap can reach under the band; the mockup
   draws only the two screens). Superseded by #4933: the band shows on Recap too (this covers every "no band on Recap" in this design).
3. **Gestures:** a swipe down on the top edge outside the band still opens Notices, as today. Only a tap or a swipe
   down that starts on the band reopens the card.
4. **Order:** the code starts after #4847 (recap 2x) and #4844 (Builder 5: a tap on the agent's header opens its app)
   are on `main`; the branch rebases onto them first. #4844's header hit follows the name when the band moves it.
5. **Copy:** only `Needs you · N`, from the mockup. Any other new text goes to the PM first.
6. **Header with the band (PM, during phase 3):** while the band shows, #4844's header covers y 0..91 (its 72 px
   height plus the 20 px the name moves), and inside the band's rectangle the band wins. A tap at y 0..19 beside the
   band still opens the agent's app, as it does without the band.

## Design

### Count (`main/pod/needs.{h,c}`, shared with the Max)

A pure helper, `int ht_needs_waiting(const ht_needs_t *n, int *first)`: the count of decision 1, and the index of the
first such row in display order (`-1` when none). It reads only `ht_needs_t`, so the Max (which compiles `needs.c`)
builds unchanged. Host tests in `test/test_needs.c`.

### Drawing (`main/pod/home/`)

- A new drawing function (in `ph_chrome.c`, beside the room's title, or a small `ph_band.c` if the planner finds that
  cleaner) draws the band from the mockup at 720 x 720: x 235..485, y 0..44, bottom corners rounded 22 px, fill
  `PH_LETTER_BADGE` (the Notices card's orange), text `Needs you · N` in `ph_sb_22`, ink `#181810` (the letters' ink),
  centred, then a 16 x 10 down chevron 8 px after the text in the same ink. N is the helper's count. It draws one hit,
  a new action `POD_A_NEED_BAND`, over the band's rectangle.
- `ph_render` draws it after the view it renders, only when the Needs feature is on (`needs_on`), N >= 1, and the top
  view is the agent screen (not Recap, not Talk) or Overview. `ph_render` already returns early when the card is up,
  and the software update draws its own view before `pod_render`, so both hide the band with no extra check. The toast
  is drawn later and covers it.
- On the agent screen, while the band shows, the room's name moves down 20 px (centre y 46 -> 66). `ph_title` is also
  used by Talk, so the shift is a parameter or a room-only path; Talk keeps y 46. The name (y about 53..79) still clears
  the thought and speech bubbles (clamped at y 92 and 96). #4844's header hit uses the same y as the drawn name.
- On Overview nothing moves: the band fits in y 0..44 above the main card (`CARD_Y = 56`).

### Touch (`main/app/pod_glue.{c,h}`)

- On touch down on a `POD_A_NEED_BAND` hit, the glue marks the contact as the band's (like the toast's `ban_touch`),
  so the top bar's swipe-down-to-Notices, the tap-to-talk and the sideways swipe do not take it.
- On lift, a tap (within `POD_TAP_SLOP`) or a swipe down that started on the band calls the existing `card_open` with
  the id of the first waiting row (from the helper), exactly as a Notices row opens it. Any other movement does
  nothing.
- A contact that starts on the top bar outside the band keeps today's behaviour (swipe down opens Notices).

### Errors and edge cases

- N changes while the band shows (a question answered on the computer): the next frame redraws N, or removes the band
  at 0. A tap whose row is gone by lift opens nothing.
- N is at most 8 (rows held), one digit, so the text always fits the 250 px band.
- Needs feature off, or the daemon not linked (no rows): no band.

## Testing

Test-first per task (red, then green):
- `test/test_needs.c`: the count and first index across states (`BEHIND`, `AHEAD`, `OPENED`, `ASIDE`), progress-only
  rows skipped, empty.
- `test/test_ph_views.c`: the band and its hit on the agent screen and Overview; none on Recap, Talk, with the card up,
  at N = 0, with Needs off; the name at y 66 with the band and 46 without; Talk's title unchanged.
- `test/test_ph_glue.c`: a tap and a swipe down on the band open the card at the first waiting row; a swipe down on the
  top edge outside the band opens Notices; a band contact never starts Talk.
- Golden: new screens in `test/pod_render.c` and `test/golden.sh` (the agent screen and Overview with the band);
  existing goldens whose fixture has waiting rows change, and the diff is checked screen by screen.
- Suites: Pro `test/run.sh` and `test/golden.sh --check`; Max `test/run.sh` (it compiles `needs.c`).

## Verification

- Host: the suites above (local; no local gate from `scripts/local-checks.py` applies to firmware paths).
- Device: the builder builds no IDF image. The PM tries the change on a Pro through an OTA release build (USB flashing
  through the hub is unreliable), not by flashing, and checks: close a card
  with ✕, see the band with the right N on another agent and on Overview, tap it, swipe down on it, answer on the
  computer and see it go. Tier A eval only when the PM gives MAC-FREE-NOW.

## Out of scope

The Max's own screens (no band there), the round dial, the daemon, Notices itself, and any copy other than
`Needs you · N`.
