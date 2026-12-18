# Mockup #5643: the leader's two asks on the Pro

Scratch branch, never merged. Diego asks the leader of a Harness tab the same two things every day: "Update tình
hình" and "Có gì cần tôi không?". Each becomes a one-tap ask on the agent's own screens (the room while idle, the
working room, the Recap), only for an agent he works with directly.

## The two asks

| Label | Glyph | What it sends, as if typed |
|---|---|---|
| **Status** | a checklist: two rows done, one open | `Status update: list this tab's open tasks, each with who has it, where it stands (done, in review, in progress, blocked) and what is next. A line each, no preamble.` |
| **Needs me** | a raised hand | `What needs me right now? List only what waits on me (a decision, an answer, a review, a sign-in, a step on a device), most urgent first, a line each with the one thing you need from me. If nothing does, say so in one line.` |

The agent answers in the person's language anyway; the prompts stay English so every engine reads them the same. The
labels show only under the finger. "Needs me" mirrors the band's "Needs you"; not "Update", which the Pro already says
for the firmware.

## Round 3: the orbs' two round buttons, plain

Diego picked round 2's orbs, with changes
([#5643](https://github.com/autonomous-ai/openharness/issues/5643#issuecomment-7828352173)): no halo round them, no orange
behind them, show where they sit on the room, Working and the Recap. Round 2's tray, fan, halos and orb layers are gone from
the code (they are at `a62b1bcd78`).

### The button

Two 88 px round buttons (round 2's orb size), each the thought bubble's paint drawn the way its dots are, so it reads as the
Pro's own dark round surface:

| Part | Colour | Reuses |
|---|---|---|
| Edge, 2 px | `#6A625B` | the thought bubble's edge, `ph_bubble.c:18` (`LOOK[PH_THOUGHT].edge`, lifted to 3.5:1 on the room's black for #4900) |
| Fill | `#2C2826` | `PH_RAISED`, `ph.h:11`: the thought bubble's fill (`ph_bubble.c:18`) and the Needs you card's Clarify pill (`ph_need.c:21`) |
| Glyph | `#EFE7DE` | `PH_INK`, `ph.h:12`: the thought bubble's ink and Clarify's label |

Drawn as `ph_thought_dots` draws a dot (`ph_bubble.c:187`): `ht_pro_rect_aa` in the edge, then the fill 2 px in, then the
44 px glyph (`test/mock_art.py`, filled with the ink as `ph_talk.c:41` `spark()` fills its coverage). No halo, no gradient, no
engine colour. The Pro does use an edge on these surfaces (the thought bubble and its dots 2 px, Clarify 2 px in
`PH_BORDER`); the thought's lighter edge is taken because the buttons sit on the room's black, as the thought does.

### Pressed (no glow)

Status under the finger: the edge turns the ink (`#EFE7DE`, still 2 px), the glyph white, and the button shrinks 4 px (88 to
84) about its centre. Its label (`ph_sb_22`, the ink) shows where nothing else is: above it in the corners, left of it when
above is the pet's feet or the other button (under, edge), under it beside the Recap's name (above is the bubble).

### Placements

The swipe up from the foot (`y >= 620`, `pod_glue.c:632`) is checked before any hit on the lift (`pod_glue.c:567`), so a
button that reaches into it still asks on a tap and still goes Home on a swipe up. The Needs you band is at the top and
never meets a button.

**Room (idle)**
- **A Lower corners (recommended).** Centres x 104 and 616 (60 px in: the Recap bubble's margin and the Needs you card's
  left button, `ph_need.c:16`), y 636 (the working status line, `ph_agent.c:21` `STATUS_CY`). 26 px under the pet's feet,
  40 px over the glass's foot; the room keeps its pet in the middle and nothing moves when the agent starts or stops work.
- **B A pair under the pet.** Centred on x 360, 24 px apart, y 636. Fits, but 26 px under the feet the pair reads as part
  of the pet and the pressed label has to go left of it.

**Working**
- **A Lower corners (recommended).** The same two spots, either side of the status line and on its centre line: one row,
  Status, "Read... 0:48", Needs me. The line is about 200 px wide; a verb and time up to 420 px stay clear of both.
- **B The right edge, stacked.** x 616, y 262 and 366 (y 218..410): between the thought bubble's end (y 183) and the pan
  (its top about y 430, its right end x 570, under the lower button). Fits the demo with 20-35 px to spare, but a taller
  pet scene or a three-row thought would meet it, and the pair floats.

**Recap**
- **A Lower corners, the recap raised.** The group centres 70 px higher (`PH_MOCK_FOOT` 140 in `ph_recap.c:163`), clear of
  the buttons up to 7 rows. **Fit problem:** past 7 rows the group cannot rise (held 40 px from the top), so the small pet
  meets the Status button.
- **B Beside the name (recommended).** In the who row, right-aligned to the bubble's right edge (x 660): centres x 504 and
  616, on the name's centre line (the pet's middle). The name is cut 224 px sooner (`PH_MOCK_NAME_CUT`, `ph_recap.c:205`),
  so it ends 24 px before Status: "Diego-lead" fits, a long name shows "Diego-lead-m...". It moves with the group, so a
  short, 8-row and band-pushed Recap all fit; the 8-row group puts it at y 541..629, 561..649 under the band.

**Why A, A, B:** the buttons hold one spot while the agent idles and works, and on the Recap they sit in its signature row,
the one place that fits every recap length.

### Frame cost

Host us, whole frame in 24-row strips, `-O2 -falign-functions=64` as `test_ph_perf.sh` builds, best of 7
(`pod_render time:mock:...`). The Pro is about 0.089 ms per host us (`ph_perf_baseline.txt`).

| Screen | Today | Recommended | Pressed | Other option |
|---|---|---|---|---|
| Room | 92 | 142 (corners) | 141 | 143 (under) |
| Working | 109 | 162 (corners) | 162 | 162 (edge) |
| Recap | 98 | 156 (beside the name) | 154 | 150 (corners) |

About 50 host us, 4.5 ms on the Pro, on a full frame; the buttons are still, so nothing redraws them between frames (round
2's breathing halo cost a re-raster every step). Flash: two 44 px glyph maps, 3.9 KB.

### Fit notes

- **Recap corners past 7 rows** (above): the reason B is the pick there.
- **A long Recap name** is cut at 276 px with B, not 500.
- **Tap to talk**: a tap below the header of a room or Recap talks unless its hit is Back or Notices
  (`pod_glue.c:346` `talk_target`); the buttons' hits have to join that list. Their hits can be padded to 120 px.
- **Who gets them**: the Pro has no "works with directly" mark on an agent today; the daemon would send one.

## Round 2 (`a62b1bcd78`)

Round 1's text pills were rejected (ugly, foreign to the UI). Round 2 drew three icon-first ideas: a quiet tray (press and
hold: a smoked tray over the dimmed room, two 132 px discs with a halo), orbs in the room (two 88 px glass orbs in the lower
corners, lit in the engine's colours, breathing) and a press on the pet (the asks fan out as its thought). Diego took the
orbs and asked for round 3. The glyphs stay: drawn at 8x and brought down with LANCZOS as the app icons and engine logos
(`scripts/gen_app_icons.py:98`, `scripts/pod_gen_logos.py:67`); Status a checklist (done, done, open), Needs me a raised
hand (a bell would read as Notices).

## Render

    python3 test/mock_asks.py <out dir>

pod_render.py runs `test/mock_art.py` (the two glyphs, into `test/out/pod/mock_art.inc`) and builds with `-DPH_MOCKUP`; the
`mock:<before|asks>:<room|working|recap>[:corners|:under|:edge|:name][:press][:need][:long]` scenes exist only then.
`golden.sh` builds without it, and `PH_MOCK_FOOT` and `PH_MOCK_NAME_CUT` are 0 there, so every golden stays as it was (998
screens match, default font and Liberation). The out dir gets `before-<screen>.png`, `<screen>-<place>[-pressed].png`, the
fit renders under `stress/` (the band, a long name and text, both), `sheet-before.png`, `sheet-<room|working|recap>.png`
(the options) and `sheet-overview.png` (today and the recommended places, rest and pressed).
