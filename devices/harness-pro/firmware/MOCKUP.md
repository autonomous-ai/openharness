# Mockup #5643: the leader's two asks on the Pro

Scratch branch, never merged. Diego asks the leader of a Harness tab the same two things every day: "Update tình
hình" and "Có gì cần tôi không?". Each becomes a one-tap ask on the agent's own screens (the room while idle, the
working room, the Recap), only for an agent he works with directly.

## The two asks

| Label | What it sends, as if typed |
|---|---|
| **Status** | `Status update: list this tab's open tasks, each with who has it, where it stands (done, in review, in progress, blocked) and what is next. A line each, no preamble.` |
| **Needs me** | `What needs me right now? List only what waits on me (a decision, an answer, a review, a sign-in, a step on a device), most urgent first, a line each with the one thing you need from me. If nothing does, say so in one line.` |

The agent answers in the person's language anyway; the prompts stay English so every engine reads them the same.

Labels: "Status" and "Needs me" (1-2 words, as every Pro label). "Needs me" mirrors the band's "Needs you" from the
person's side. Not "Update": the Pro already says "Updated to 0.1.3" / "Update failed" for the firmware.

## Options

Each is drawn by pod_render with the firmware's own pieces: the Needs you card's pill (`ph_pill`, ph_need.c, now
exported with its Reply and Clarify paints), the band's chevron (`ph_chevron`, ph_chrome.c, now with an `up` mirror),
the Pets faces, the palette in ph.h. No new colour, radius or face.

- **A, foot pills.** Two pills in the foot, in the swipe-up zone (y >= 620): Dismiss's paint, height and face (Clarify,
  56 tall, ph_sb_26), equal widths, 16 apart, y 640..696.
- **B, chips under the content.** Two small chips under what the screen ends with: the pet's feet (room, y 590..636),
  the status line (working, y 638..684), the name in the Recap's who row (the name rises 26 px; the chips sit under it,
  inside the row). Home's status pill geometry (46 tall, ph_sb_22, 18 px padding) in the thought bubble's paint
  (#2C2826, 2 px #6A625B edge, #EFE7DE), the room's own.
- **C, one Ask pill.** "Ask" and the band's chevron turned up, in Home's Tabs | Apps pill (46 tall, its edge and
  ground, ph_sb_22), y 640..686. Open: the bubble's place holds the two asks as the card menu's choices (640 x 80,
  Clarify, ph_sb_26, #5326), the pet and the working status line stay, the Ask pill takes the Tabs cell's fill and its
  chevron turns down. Two taps.

Layout the asks need: the working room's pet and status line rise 28 px (feet 538, status line 608) under every
option, since the status line sits where any foot control goes. The Recap's group centres over the glass less 96 px
(A) or 80 px (C); B keeps it as today.

## What looked tight

- **A, the band and a recap over 7 rows:** the group runs 98..662 and the pills start at 640: the name's line ends
  10 px over them and the pet's feet (to y 666) stand 12 px left of Status. The Recap would show 7 rows while the band
  and the pills both show. C's one pill has the same 10 px under the name and nothing beside it. B is unaffected (its
  chips sit in the who row, y 605..651).
- **Working:** the status line's line box ends 7 px over A's pills (the glyphs about 20 px).
- **Tap to talk:** any tap below the header of a room or Recap talks unless its hit is Back or Notices
  (pod_glue.c `talk_target`), and talk fires before hits. The asks' action has to join that list.
- **Swipe up from the foot (y >= 620):** A's pills and C's pill sit inside it, B's room chips straddle it. The lift
  checks the edge swipe before any hit, so a swipe up that starts on a pill still goes Home and a tap still asks.
- **C open:** with the band, the chef's hat is 13 px under the second choice; on the Recap, Claude's juggling (RELAX)
  reaches up to it, and the recap text is hidden while open.
- **B's chips are 46 px tall**, the smallest target of the three; their hits can be padded.
- **Long names:** the model cuts a name at its buffer without an ellipsis (today's room title, not the asks). None of
  the options moves with the name's length.
- **Who gets the asks:** the Pro has no "works with directly" mark on an agent today; the daemon would send one.

Pick: **B**: one tap, the asks look like part of the pet's room rather than two buttons, and the Recap keeps its 8
rows with the band.

## Render

    python3 test/mock_asks.py <out dir>

pod_render.py builds with `-DPH_MOCKUP`; the `mock:<before|a|b|c>:<room|working|recap>[:open][:need][:long]` scenes
exist only then. `golden.sh` builds without it, so every golden stays as it was.
