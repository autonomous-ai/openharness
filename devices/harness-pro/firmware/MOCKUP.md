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

## Round 2

Round 1's three text-pill options (foot pills, chips, an Ask pill) were rejected: ugly, foreign to the UI, buttons
stuck on. They are gone. Round 2 is icon-first, three ideas, one visual language each across the three screens.

### The shared pieces (what each reuses)

- **The glyphs** (`test/mock_art.py`): drawn at 8x with Pillow and brought down with LANCZOS, the hand of the app icons
  and engine logos (`scripts/gen_app_icons.py:98` `icon()`, `scripts/pod_gen_logos.py:67`). Bold, round caps, an SF-style
  weight; Status a checklist (done, done, open), Needs me a raised hand. A bell would read as Notices; a person with a
  dot read as two people.
- **Coverage plus ink at run time**: every map is alpha alone and is filled with a colour when drawn, as `ph_talk.c:41`
  `spark()` fills the sparkle, so one bake serves every engine's colour.
- **The engine's colours**: `ph_engine_tint` (`ph_ink.c:41`), `PH_TINT_CLAUDE1/2` (`ph.h:21`), Home's cover gradient.
- **A pressed disc wears Home's card**: `pod_grad_aa_dither` (`pod_draw.h:38`, as `ph_overview.c:460`), the glyph white.
- **The dimmed room**: `pod_veil` (`pod_draw.h:49`) toward black, only over the union of what the frame drew.
- **The halo** breathes like the asking dot (`ph_overview.c:300`, 25-100 % over 1200 ms), at half its pace (2400 ms).
- **The ripple**: `pod_arc` (`pod_draw.h:31`) as a full ring, as the update screen's (`ph_ota.c:33`).
- **The thought**: `ph_thought_dots` (`ph_bubble.c:183`) in the bubble's own paint (`ph_bubble.c:18`).
- **The sent state**: what a voice reply shows once it leaves, the pet posting a letter, `ph_talk_scene(..., sending)`
  (`ph_talk.c:67`, the SEND scene `ph_talk.c:79`).
- **The pet**: `ph_room_pet` (`ph_agent.c:24`). Its scenes (`pod_pet.h:8`) are REST, WORK, ASK, RELAX, LISTEN, SEND,
  WORK_ALT: none looks up, so the fan keeps the pet's own scene.
- **Greys RGB565 holds exactly**: a warm grey between its steps (`#2C2826` decodes to 41, 40, 33) turns olive on the
  glass; the discs and tray use `#524D4A`, `#292421`, `#211C18`, `#181410`.

### 1. A quiet tray

A press and hold in the room raises a tray from the foot: the room dims to 35 % where it has something, a solid warm
near-black panel (`#211C18`, top corners 44 px, a hairline of light along its edge) holds two 132 px discs, each a
bevelled rim round dark glass with a soft halo in the engine's colour. Under the finger the disc wears the engine's
cover gradient, shrinks 10 px, its halo goes full and its label shows under it. It goes away by itself. Rest: today's
screen.

- No blur on the Pro. A 93 % veil of the tray's colour read the same as a solid panel and cost twice as much, so the
  tray is solid; "frosted" is the dimmed room behind it.
- The swipe up from the foot (y >= 620, `pod_glue.c:632`) already goes Home, so the tray cannot take it: a press and
  hold opens it (the glue has no long press yet; a tap stays talk).

### 2. Orbs in the room (the pick)

Two 88 px orbs rest in the room's lower corners (centres x 100 and 620, y 620), the same place on all three screens:
dark glass lit from inside in the engine's deep colour and its bright one, light caught at the foot, a cool edge and a
highlight on top, the glyph in ink. Their halo breathes. A tap: by 90 ms the halo is full, the inside brighter, the
glyph white and the label above it (a finger comes from below); a ring leaves the edge and fades out over 240 ms; then
the sent state. The Recap's group centres 70 px higher so its who row stays clear of them.

### 3. A press on the pet

Holding the pet (the room, the working room) fans the two asks out on an arc above its head (34 degrees either side,
270 px from its middle) as its thought: each 116 px disc trails the thought bubble's two dots back to the head, and they
take the bubble's place; the name and status line are drawn dimmed and the band veiled; the pet stays lit. Slide onto
one (it grows 12 px, wears the cover gradient, its label above) and let go to send. On the Recap the small pet's two
asks sit beside it in the who row, in the name's place, with no dots (at that scale a dot is as big as its head), and the
label goes under the disc (the recap's text is above). Rest: today's screen.

### Frame cost

Host us for the whole frame rasterised in 24-row strips, `-O2 -falign-functions=64` as `test_ph_perf.sh` builds, best
of 7 (`pod_render time:mock:...`, which now times the asks too). The Pro is about 0.089 ms per host us
(`ph_perf_baseline.txt`).

| Screen | Today | 1 Tray open | 2 Orbs at rest | 2 Orbs at 90 ms | 3 Fan open |
|---|---|---|---|---|---|
| Room | 91 | 602 | 244 | 238 | 295 |
| Working | 111 | 731 | 270 | 257 | 308 |
| Recap | 99 | 700 | 256 | 254 | 773 |

Talk's sending screen (the sent state): 79.

- **Orbs**: about 14 ms more on the Pro for a full frame. Each orb is two runs: its halo (a 208 px map, empty under the
  orb) and its body, composed once per orb and press into one 88 px image. Between breaths nothing changes; a breath
  step re-rasters the two halo squares only, about 150 host us (the orbs' whole share), 13 ms on the Pro. At 4-5 steps a second (enough for a
  2.4 s breath) that is about 6 % of the render core; the room's next wake joins the breath's next step.
- **Tray**: about 45-55 ms more for the open frame, drawn once per open; most of it is the dimmed room (a veil over the
  pet's 520 px box). While it is open, a pet step redraws its own damage under the veil.
- **Fan**: about 18 ms more on the room and working room (they are drawn again in dimmed colours, no veil); 60 ms on the
  Recap (the veil over its bubble).
- **Where the cost came from**: a veil over the whole glass took the tray's open frame to 1356 host us and the fan's to
  1008; drawing the orb as eight layers took it to 366. The union-only veil, the solid tray, the composed body and the
  hollow halos brought them to the numbers above.
- **Flash**: the orbs' maps are 94 KB of alpha (two 44 px glyphs, the halo, six 88 px layers); the halo could be worked
  out at boot instead (it is a radial function), leaving 50 KB. PSRAM: 62 KB for the four composed bodies and 85 KB for
  the halo's fill in the engine's colour.

### What looked tight

- **A Recap over 7 rows** cannot centre higher (it is held 40 px from the top), so its who row meets the left orb; the
  Recap would show a 7-row window while the orbs show. The pressed label clears the small pet's feet by 10 px.
- **Tap to talk**: a tap below the header of a room or Recap talks unless its hit is Back or Notices
  (`pod_glue.c:346` `talk_target`); the orbs' hits have to join that list.
- **The swipe up from the foot** (y >= 620) starts on the orbs (y 576..664): the lift checks the edge swipe before any
  hit, so a swipe up from an orb still goes Home and a tap still asks.
- **Touch targets**: the orbs are 88 px; their hits can be padded to 120.
- **Who gets the asks**: the Pro has no "works with directly" mark on an agent today; the daemon would send one.
- **The fan on the Recap** puts the label on the dimmed recap when above, hence under the disc there.

## Render

    python3 test/mock_asks.py <out dir>

pod_render.py runs `test/mock_art.py` (the coverage maps, into `test/out/pod/mock_art.inc`) and builds with
`-DPH_MOCKUP`; the `mock:<before|tray|orbs|fan>:<room|working|recap>[:open|:press|:tap<ms>|:sent][:need][:long]`
scenes exist only then. `golden.sh` builds without it, so every golden stays as it was (998 screens match, default
font and Liberation). The out dir gets `before-*`, `<idea>-<screen>[-open|-press].png`, `strip-orbs-<n>.png`, the
stress renders under `stress/`, and `sheet-<before|tray|orbs|fan|strip|reference>.png`.
