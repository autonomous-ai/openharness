# Harness Max M3: Needs you on the Max (#4887)

Issue: [#4887](https://github.com/autonomous-ai/openharness/issues/4887). Roadmap: `devices/harness-max/mockup/max-roadmap-v5.md`
section 4 (M3), section 2 (no Pro fork), section 6 (Q1, Q2, Q4). UI: `devices/harness-max/mockup/max-ui-v5.html`, frames
`needs`, `permission`, `talking`, `toast` and the bell column (both mockup files are gitignored, in the main clone;
Diego approved v5).

## Problem

The Max already says `needs:"v1"` in its hello, receives the daemon's `needs` rows and stores them in the Pro's model
(`pod_model_needs`), but it draws no card. An agent that needs the person shows only as a yellow cell. The Pro's card
logic (take, guard, open, close, Reply, Clarify, text asks) lives in `app/pod_glue.c`, which the Max cannot link: that
file also renders the Pro's 720 x 720 views.

## Goal

On the Max, the Needs you flow of the round dial and the Pro, on the v5 screens:
- a text card (pet, name, app and age at the left; the question; Reply and Clarify; k/N; ✕), taking the glass when a
  question arrives, by the dial's rule;
- "Answer in <app>" with "Tap to open" when the card has no buttons (permissions, apps without a voice route), as the
  daemon decides today;
- Reply opens the mic with the card quoted; Sending, Again, "Not sent. Try again." as on the Pro;
- Clarify asks the agent again in its own app;
- a 5 s toast when a card arrives while the bar is in use; the card opens when the bar is idle;
- the bell column with the count of waiting questions; a tap on the bell opens the newest waiting card;
- the chime when a card rings.

One cable and one Needs model: the Max compiles the Pro's code for all of this, through small seams in the Pro tree,
never copies. Only the Max's views, its touch mapping and its audio output are its own.

Done when:
- the Pro's Needs you cases (#4741: `test_needs.c`, `test_ph_need.c`, the card and Reply/Clarify cases of
  `test_ph_glue.c`, `test_pro_app.py`) have Max counterparts that pass on the Max's views and hits;
- every Needs you frame has a Max golden at 1920 x 480;
- the Pro's goldens, host tests and image size are unchanged, and the Max's existing goldens change only where the plan
  says (the bell column on Overview).

## Decisions (PM, 2026-12-08)

1. **Seam bar for `pod_glue.c`.** M1's bar was "the same object code for every Pro file a seam touches". Moving the card
   logic out of `pod_glue.c` changes that file's object code, so for this file the bar is: Pro goldens unchanged, Pro
   host tests unchanged and passing, and the Pro image grows by at most 1 KB (the PM builds IDF at the base and the head and records both sizes in the PR; more than 1 KB goes back to the PM). Reason: the logic must
   move to be shared at all, and these three checks prove the Pro behaves the same.
   Outcome (PM, 2026-12-08): the PM's IDF build measured +2,816 B (base `1f12d73b8f` 4,325,872 B, head `04917a4e1e`
   4,328,688 B), over the 1 KB bar. The PM accepted it: `ota_0` keeps about 3.9 MB free, so no trims.
2. **Two pull requests.** (a) `chore/4887-pro-card-seam`: the Pro seam only, a move with no behaviour change, merged
   first. (b) `feat/4887-max-needs-you`: the Max's views on top of it.
3. **Choices (tap to answer) are out of M3.** Nothing carries choices today (`ht_need_t` has no options; the daemon's
   rows have none); they need daemon work. The roadmap's follow-ups note it.
4. **Toast** as the v5 mockup: 5 s when a card arrives under a finger, within 2 s of a touch, or while the mic is open.
   (The Pro shows no toast for a card; the Max follows its approved v5 frames, which follow the round dial.)
5. **No "Needs you · N" band on the Max.** v5 was approved without it, and the bell column carries the count. A roadmap
   follow-up notes it in case Diego wants it later.
6. **Bell and chime.** A tap on the bell opens the newest waiting card; k/N paging reaches the others (no list screen).
   The chime uses the ES8311's output half (M2 left `audio_beep` undefined); host tests cover the PCM path, and the PM
   listens on the board only with Diego's go.
7. From roadmap section 6: Q1 "Answer in <app>" only (no Allow/Deny on the bar); Q4 keep the bell column; Q2 (questions
   held outside Harness) is out of scope.

Part (b)'s plan questions (PM, 2026-12-08):

8. **No age on the card.** `ht_need_t` has no age and the Pro's `pro_cable.c` drops the daemon's `ageS`; the card shows
   the app's name alone (no Pro change).
9. **Page dots by the bell:** at most 4, around the current page (the Overview can have up to 11 pages).
10. **A Reply that does not reach the agent:** the card's line shows the daemon's words, or "Not sent. Try again." when
    there are none; the Max's own 10 s of silence gives Again; a Talk notice (such as "Can't talk right now") shows in
    that line for 3 s.
11. **An Overview cell that needs you opens its card** (v5, approved by Diego); any other cell opens the agent's page as
    in M2.
12. **Question length as the Pro:** 959 bytes, 48 lines (not v5's 480 letters).
13. **A finished turn gets no chime and no toast** (a summary alert); `max_app.c`'s comment that called them M3's is
    rewritten.
14. **The toast** shows for a ringing card that would take the screen but is held back by a finger, the 2 s after a
    touch, or the open mic; a ring that may not take the screen gets the chime and the bell count only.

## Design

### Part (a): the Pro seam (`chore/4887-pro-card-seam`)

- **New pure `devices/harness-pro/firmware/main/pod/pod_card.{h,c}`.** The card state machine moves there from
  `app/pod_glue.c`: the needs guard, text asks, open, close and set aside, take, the page return, Reply reached and
  over, Clarify (send, unsent, result), the link-down sequence (forget the rows and texts, end Reply and Clarify, close; PM 2026-12-08), the next wake time (`needs_edge`), and the action part of the card's lift
  (Reply, Clarify, open the agent, aside, page turn). The functions work on `(pod_model_t *, pod_card_t *, guard, now)`
  and return what happened (closed, show this agent, drop the contact, an effect to run) instead of touching
  `pod_ui_t`, the nav stack or the Pro's coordinates.
- `pod_glue.c` keeps every `pod_ui_*` entry point as a thin wrapper that calls `pod_card_*` and applies the result the
  way it does today (`pod_nav_follow`, contact drops, redraws). Touch geometry (720 px hits, edges, `POD_BAR_H`) stays
  in `pod_glue.c`.
- **`pod/needs.h`:** `HT_NEEDS_PITCH`, `HT_NEEDS_WINDOW` and `HT_NEEDS_WINDOW_LINE` get `#ifndef` guards so the Max can
  set its own letter geometry; the Pro's values and object code do not change.
- Build lists: `pod_card.c` joins the Pro's `main/CMakeLists.txt`, the Pro's `test/run.sh` (with its tests), the Max's
  `main/CMakeLists.txt` and `test/run.sh`, and `scripts/ci-plan.py`'s list of Pro files the Max reads.
- Tests: the existing Pro suites are the guard (no test changes but new unit tests of `pod_card` itself, which may move
  or copy cases from `test_ph_glue.c` that do not need 720 px touches). Pro goldens and image size checked unchanged.

### Part (b): the Max's Needs you (`feat/4887-max-needs-you`)

- **Feed (`app/max_feed.{c,h}`):** holds a `pod_card_t` and the guard, calls `pod_card_*` for take, open, close,
  Reply and Clarify; the toast state (5 s, `POD_TOAST_MS`), the bell count (`ht_needs_waiting`) and which card the bell
  opens (newest waiting). A new screen `MAX_SCREEN_CARD` while a card is up; Talk with a reply id while replying.
- **App (`app/max_app.c`):** wires the cable callbacks the Max ignores today (`needs_text`, `clarify_result`), the
  Clarify effect (request id, send, unsent), Reply's voice begin with `replyId` and its result, the take on each tick,
  and the ring: coalesced to one chime per `POD_BEEP_COALESCE_MS`, off while muted or updating, as the Pro's
  `alert_locked`.
- **Views (`app/max_view.{c,h}`), from the v5 frames at 1920 x 480:**
  - card: pet (with the ? mark), name, app icon and the app's name (decision 8) at the left (x 168..960); the question in the words
    face at x 340, w 940, up to 5 lines then a fading scroll (up to 959 bytes and 48 lines, decision 12); Reply (440 x 120 at 1330, 144) and
    Clarify (440 x 120 at 1330, 288), Reply alone when the row has only voice; k/N at y 424 when the daemon's total is
    2 or more; ✕ 136 x 144 at the top right; the text area (960 x 300) opens the agent's app;
  - Answer in <app> + Tap to open (1330, 210 and 264) when the row has no buttons and names where; the whole card
    (1450 x 330) opens the app;
  - Reply's Talk: the talking frame with the quoted line "↳ <question>" under the name; ✕ cancels and the card comes
    back;
  - Sending, Again and "Not sent. Try again." on the buttons as the Pro;
  - toast: 760 x 124 at (960, 332), pet, name, "Needs you" chip, the question's first line; a tap opens the card;
  - bell column (x 1746, 174 x 320): the bell and the count of waiting questions; nothing when none waits.
  - `MAX_VIEW_HITS` grows to cover the card's hits.
- **Touch (`app/max_app.c`, `max_gesture`):** the new hits; a sideways swipe on the card turns k/N; a drag on the
  letter scrolls it.
- **Audio (`audio/max_audio.c`):** the ES8311's DAC half and `audio_beep`, using the Pro's pure `beep_tone.c`; the amp is
  enabled only for the chime.
- **Fonts:** only the faces the frames need, through the existing `gen_fonts --max` path.
- **Copy:** only text already shipped on the dial and the Pro (Needs you, Reply, Clarify, Again, Sending,
  Answer in <app>, Tap to open, Not sent. Try again.). No new copy.

### Errors and edge cases

- The link drops: the card closes and a reply or clarify ends, as on the Pro (`link_down_*` cases).
- The row goes while its card, reply or clarify is up: as the Pro (`row_gone_under_reply`, `sent_row_gone`).
- Needs off (`needs_on` false): no card, toast, bell count or chime.
- A card that arrives during a software update or with Sound off: no chime.

## Testing

Test-first per task. Part (a): the Pro's suites and goldens unchanged, plus unit tests of `pod_card`. Part (b):
`test_max_view.c` for every frame and hit, `test_max_feed.c` (or a new `test_max_card.c`) for the glue cases at Max
coordinates, a Max counterpart of `test_pro_app.py`'s needs cases where the Max has an app-level harness, and
`max_render.c` + `golden.sh` screens: card with Reply and Clarify, Reply alone, Answer in, k/N, Sending, Again,
Not sent, Reply's Talk, the toast, the bell with a count.

## Verification

- Host: Pro `test/run.sh`, `test/golden.sh --check` (both fonts); Max `test/run.sh`, `test/golden.sh --check`. PR CI
  runs `pro-*` and `max-*` jobs.
- Image size: the Pro's IDF build by the PM before (a) merges, compared with main.
- Device: none by the builder. The PM builds the Max image; a flash on Diego's Max (card, Reply, Clarify, toast, bell,
  chime) only with Diego's go.

## Out of scope

Choices (decision 3), the band (decision 5), Q2, Allow/Deny, Apps and the recap card (M4), the edge light animation of
the v5 `needs` frame (not in #4887's Done list; a follow-up if Diego wants it), and the round dial.
