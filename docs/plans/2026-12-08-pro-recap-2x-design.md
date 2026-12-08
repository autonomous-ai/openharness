# Pro recap: twice the text, scrolling inside the same bubble (#4814)

Issue: #4814. Mockup approved by Diego on 2026-12-08: `devices/harness-pro/mockup/pro-recap-2x-v1.html` (gitignored), with its
recommendations.

## Goal

On the Harness Pro Recap screen (`POD_V_RECAP`, `ph_recap.c`), an agent's recap bubble keeps its size and place (x 60, y 78 when
full, 600 x 424, r 34; 8 rows of 46 px) but holds up to 16 wrapped rows instead of 8. The person reads the rest by dragging inside the
bubble, as they scroll the Needs you letter today.

## Behaviour

- **8 rows or fewer:** unchanged. The bubble is as tall as its text, no fade, no scroll; a vertical drag anywhere scrolls the host's
  terminal pane as today.
- **9 to 16 rows:** the bubble is at its full 8-row height. Row 8 is no longer cut with "…". A vertical drag that starts inside the
  bubble scrolls the text pixel by pixel, following the finger 1:1, clamped to 0 .. (rows − 8) × 46 px. The top edge fades (the
  Needs you letter's 28 px `pod_fade`) when there is text above, the bottom edge when there is text below.
- **More than 16 rows:** as 9 to 16, showing rows 1 to 16; row 16 is drawn in the lighter colour and cut with "…", as row 8 is today.
- **At either end** a further drag inside the bubble does nothing: it never passes on to the host's terminal scroll.
- **Outside the bubble** (the pet and name row, the margins): a vertical drag scrolls the host's terminal pane as today.
- Unchanged everywhere: horizontal swipes step panes, a swipe up from the bottom edge goes Home, a swipe down from the top band, a tap
  anywhere (inside the bubble too) talks to the agent, the toast.
- **Opening** a Recap screen always starts at row 1. A new recap text for the agent while the screen is open also starts at row 1
  (decision A2).
- No scrollbar (mockup option 2b declined). No new visible copy.

## Design

### View (`ph_recap.c`)

- Wrap up to 17 rows (`ROWS_MAX` 12 → 17; the 17th only tells that the text is longer than 16). `ROWS_VIS` stays 8; a new
  `ROWS_KEEP` 16 is the most rows shown.
- Bubble height `2 × PAD_Y + min(rows, 8) × PITCH`; its place is computed as today, so a recap of 8 rows or fewer draws exactly as
  today (golden screens of short recaps unchanged).
- With more than 8 rows the view reads the scroll offset (px) from the Recap frame, clamps it to `(min(rows, 16) − 8) × PITCH`, draws
  each row whose band shows at least a few px in the window (as `ph_need_letter`: skip rows with less than 4 px showing), then covers
  the overflow above and below the text window with the bubble's own fill over the padding bands and the ground colour beyond the
  bubble, then draws the fades. The tail and the who row are drawn after, so the covers never hide them.
- The scroll limit is published for the glue: the view adds one drag-only hit over the bubble (a new action `POD_A_RECAP_TEXT`) only
  when the text has more than 8 rows, carrying the scroll end in px, and as its id the number of the wrap it was drawn from (a new
  text, or another agent's, is a new wrap). A recap of 8 rows or fewer adds no hit (today's `recap_has_no_tap_and_reads` stays true
  for it).

### Scroll state

- The offset lives in the Recap frame's existing `pod_frame_t.scroll` (int16, set to 0 whenever a frame opens:
  `pod_nav.c` frame open), in px for a RECAP frame. Its comment changes from "a recap's lines" to "a recap's px".
- The view resets it to 0 when the recap text it wraps changes while the screen is open (decision A2). It is part of the view's wrap cache key.
- Each RECAP frame keeps a hash of the text last drawn in it (`pod_frame_t.recap_key`): a frame drawn with another text starts at row 1, also one that lay under other screens, even another agent's Recap, meanwhile (PM 2026-12-08); the same text again keeps the place.

### Touch (`pod_glue.c`)

- On DOWN, a hit of `POD_A_RECAP_TEXT` marks the contact as a recap-text drag. Its vertical moves, past the tap slop and not a
  sideways swipe, set the frame's scroll to `from + (start_y − y)` clamped to `0 .. end` (`from` is the place drawn, the frame's
  scroll clamped the same way); no `ht_scroll_begin/move/end`, no `scroll_emit`, no `scroll_rows` for that contact. A contact that
  starts outside the hit behaves as today.
- Once the last frame drawn no longer holds a bubble hit of the contact's wrap (a new text, A2, or another agent's in the frame), the
  rest of the contact moves nothing (Q2), at any offset and even when it came before the tap slop. Past the slop the contact is
  still a drag: it never ends as a sideways swipe.
- A tap (lift within the slop) on the hit does what a tap there does today: it talks to the agent. The hit action has no tap effect
  of its own.
- The top band (y < 72) and the bottom edge (y ≥ 620) checks run first, as today; the bubble (78 .. 502) is clear of both.

### Daemon and CLI

No change. A Pro says `recap: "long-v1"` and gets `full`, cut at 1200 characters (`cli/src/lib/deviceRecap.ts`
`LONG_RECAP_MAX_CHARS`), roughly 37 wrapped rows. The cable keeps 2047 bytes (`PRO_RECAP_BYTES`), roughly 60 rows. Neither cuts
below 16 rows. When `full` is absent (no stored full text in time, a restore without it, a frame over the cap) the Pro shows the
180-character `recap`, as today; that is a missing long text, not a shorter cut, and stays (decision A1).

### Harness Max

Max does not compile `ph_recap.c`, `pod_glue.c` or `pod_nav.c` (its `CMakeLists.txt` and `test/run.sh`); this change does not touch
the shared `pod_model.c`, `needs.c` or `pro_cable.c`. Max is unaffected; its `test/run.sh` runs once as a check.

## Testing

Host tests (`devices/harness-pro/firmware/test/run.sh`), each red before its change:

- `test_ph_views.c`: 16 rows wrapped and kept; ≤8 rows draws as today (same bubble height, no fade); 9..16 rows: full bubble, row 8
  not ellipsised, bottom fade at 0, both fades in the middle, top fade only at the end; >16 rows: row 16 lighter with "…"; offset
  clamped; rows drawn only inside the window; the hit present only above 8 rows; the scene stays within `HT_RUNS`.
- `test_ph_glue.c`: a vertical drag inside the bubble scrolls the frame 1:1 and sends no host scroll event; at the end it stays and
  still sends none; a drag outside the bubble still sends the host scroll events (today's `recap_and_agent_host_scroll`); a tap inside
  the bubble still talks; reopening the Recap starts at 0; a new recap text resets to 0; a ≤8-row recap's drag inside the bubble goes
  to the host as today.
- Golden screens (`test/golden.sh`, CI `pro-golden` on macOS arm64 with `PRO_FONT=fonts/LiberationSans-Regular.ttf`): long recaps
  change (row 8 no longer cut, bottom fade); new fixtures for the middle and the end of a scrolled long recap. The baseline
  (`golden.txt` and `golden-liberation.txt`) is regenerated on macOS arm64 (`arch -arm64`).
- Full tier A eval (`npm run eval:dial-apps -- --tier a`) once on the final head, on the PM's Mac turn; the PM builds IDF Pro and Max
  from the final SHA.

No end-to-end check on a device: the builder does not flash or drive the Pro.

## Decisions (PM, 2026-12-08)

- **A1.** No CLI change: the 180-character fallback when `full` is absent stays.
- **A2.** A new recap text arriving while the Recap screen is open starts again at row 1.
- **A3.** A recap of 8 rows or fewer has no bubble drag: a drag inside its bubble scrolls the terminal as today.
- **Q1.** Coming back to the same Recap frame without opening it again (a talk that sent nothing, Back from Notices, a
  Needs you card closed over it, a host focus echo) keeps the place; only a new frame and the Agent→Recap flip after the
  agent worked start at row 1.
- **Q2.** A new recap text while the finger drags the bubble resets to row 1; the rest of that contact moves nothing.

## Coordination

Builder 4's #4813 touches `pod_nav.c/h`, `pod_view.c/h`, `ph_overview.c`, `ph.h`, `pod_render.c` and the golden baselines. This
change touches `pod_nav.h` (the action enum, the scroll comment), `pod_render.c` and the golden baselines too. Before phase 3 the
builder fetches main; if #4813 has not merged, it tells the PM.
