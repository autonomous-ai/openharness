# Pets without a warm rim on the black screens (#4912)

## Goal

On the Harness Pro's black screens (agent room, Recap, Talk; since #4900 / #4905) and on the Harness Max, which is
black everywhere, the Codex pet shows no warm rim. The warm screens (Notices, Home, Overview) draw byte-identical
pixels: their golden lines do not change.

## Why

The Codex art is baked by `scripts/gen_pro_codex.py` `prep()` over the old warm room ground `BG = 0x221F1D`: every
pixel with source alpha >= `ALPHA_CUT` (24) is composited over `BG` and made opaque. On `0x000000` the soft-edge
pixels keep the warm-grey blend, a faint rim (about 1,100 pixels per frame lifted 8-31 levels). #4905 fixed the
asking "?" bubble by re-baking it over black, which works because only black screens draw it.

## Decisions (PM, 2026-12-09)

1. **Listen and relax: re-bake over black in place, 0 B.** On the Pro only black screens draw them (Talk: LISTEN;
   Recap and the agent room: RELAX); the Max draws them on black. Their bytes change, so the Pro's agent, Recap and
   Talk golden lines and the Max's done and Talk lines are re-recorded.
2. **Rest, work and send (and ask, which shares send's frames): a black twin with an edge patch, about 71 KB.** These
   scenes are drawn on warm screens too (Notices: REST; Overview and Home cards: WORK, ASK, REST), so their bytes stay
   as they are and the black screens get a twin that patches only the soft-edge pixels.
3. **Claude's raised hand: no black variant.** Measured: `assets/claude/ask/up.png` and `down.png` have binary alpha
   (no pixel with 0 < alpha < 255; 7,129 and 6,804 inked pixels), and their RGB565 over warm and over black are
   identical (0 pixels differ). The ground never reaches the art; its dark edge is drawn in the source, blended toward
   black.
4. **The Max uses the black twin** for every pet it draws (rest, working, needs, done, Talk): its golden lines for
   those screens change.
5. **Out of scope:** Claude's listening waves fade toward white on black Talk (`pod_pet_draw` passes ground
   `0xffffff`): #4941, its own item. This change must not move the waves' ground.

**Later (PM, 2026-12-09; plan Tasks 6 and 7):** Notices, the Needs you card and the Update screen moved to black
(#4949), so the Notices face draws the twin too and only Home and Overview stay warm; decision 5 is replaced by
#4941: `pod_pet_draw_black` passes ground `0x000000`, so the listening waves fade toward black.

## Measured

Soft edge = source alpha in [24, 255), inside each scene's crop; "changed" = pixels whose RGB565 differs between the
warm and the black composite.

| Set | Soft-edge px | Changed px | Patch, `pack_rows` format |
|---|---|---|---|
| rest, the small pet (10 frames after de-dup) | 19.7 K | 10.3 K | 32.6 KB |
| work (6) | 16.3 K | 8.8 K | 22.7 KB |
| send (4; ask shares them) | 10.9 K | 5.7 K | 15.2 KB |
| **Total** | 46.9 K | 24.8 K | **about 71 KB** |

A patch of every soft pixel would be about 100 KB; full black copies about 768 KB. Each scene palette has 63-70 free
slots (of 255) for the black-edge colours. Listen holds about 45 K soft pixels per frame (a glow), so a whole re-bake
is the right fix there.

## Design

### Generator (`scripts/gen_pro_codex.py`)

- Listen and relax frames and overlays: `prep(f, (0, 0, 0))`. Their palettes are re-quantised as today.
- For each frame of `pxc` (the small pet: idle, asking), `pxc_work` and `pxc_send`: the frame's black composite is
  compared with its warm composite pixel by pixel (after the existing quantisation of the warm one). A patch grid holds
  0 where the pixel keeps its warm index and a palette index otherwise. Changed pixels take new colours, quantised per
  scene into the free slots of a copy of the scene's palette (the black palette = the warm palette + the black-edge
  colours appended, so warm indices stay valid in it).
- The patch is packed with the existing `pack_rows` (per row `(skip, count)` pairs and indices, a `uint16` row start
  per row).
- Emitted C: for each patched frame a twin `ht_cell_frame_t` that shares the warm frame's `cells` and `row_at` and adds
  `patch` and `patch_at`; twin scenes (`pxc_work_black`, `pxc_send_black`, `pod_codex_ask_black`) and the small pet's
  black cells point at the twin frames and the black palette. Frames de-duplicated today stay de-duplicated in the
  twins.
- `--check` covers the new output as it covers the rest.

### Data structure (`main/pod/pets.h`)

`ht_cell_frame_t` gains two trailing fields, `const uint8_t *patch` and `const uint16_t *patch_at` (NULL: no patch).
Existing initialisers leave them zero, so `pets.c` and every other generated file compile unchanged.

### Raster (`main/pod/pod_draw.c`)

One function overlays a frame's patch row on the cell row it decodes: where the patch row has a non-zero index, that
index replaces the cell's. Every raster and bake path reads rows through it (`cache_row`, `ht_cell_at`). A frame with
no patch decodes exactly as today. The bake cache keys on the frame pointer, so a twin bakes separately from its warm
frame.

### Selection (`main/pod/pod_pet.c`)

- A draw flag, `DRAW_BLACK`, makes `draw()` take a pet's black twin (scene or small-pet cells) where one exists and
  the warm art otherwise. It does not change the ground the listening waves fade toward (#4941).
- `pod_pet_draw_black()`: `pod_pet_draw` with `DRAW_BLACK`. Called at `ph_agent.c:33`, `ph_talk.c:81` and the Max's
  `max_view.c:505`.
- `pod_pet_draw_flat()` sets `DRAW_BLACK` when its ground is `0x000000` (Recap, `ph_recap.c:194`, passes
  `PH_AGENT_BG`).
- Warm callers (`ph_overview.c:54`, `:559`, `ph_inbox.c:95`) are untouched.

### Size budget

`test/test_pro_codex.py:59` caps the Codex arrays at 1,170,000 B (about 5 K of headroom today). Raised to about
1,245,000, with a comment naming #4912 and the patch's measured size; the new value is set from the generated total
plus a small margin, as the current one was.

## Testing (red, then green)

- **Host C test** (`test/test_pod_*.c`, run by `test/run.sh`): a black draw of a Codex scene with a twin emits runs
  from the black palette; the warm draw emits the warm palette; a rastered patched edge pixel on black is nearer the
  source's black composite than its warm one; a frame with no patch rasters as today.
- **Generator test** (`test/test_pro_codex.py`, modelled on `test_pro_ask.py`'s bubble test): decoded patch colours
  sit nearer the black composite of the source than the warm one; listen and relax edge colours likewise; warm
  frames' bytes unchanged.
- **Goldens** (`test/golden.sh --check`, Pro and Max, host build): re-recorded. Only the Pro's agent, Recap and Talk
  lines and the Max's lines may change; every tab, inbox (Notices), Home and Overview line must stay byte-identical,
  and the PR shows the golden diff limited to those lines.
- `codex_size.py`: the ink boxes may move slightly after the listen re-bake; within its 3% tolerance, else the
  baseline line is updated with the reason.
- The IDF build (Pro and Max firmware) is the PM's; its numbers go in the PR body.

## Verification

None beyond the host checks: the goldens are the pixel-level check of every screen. A look on a real Pro is the PM's,
with the build it makes.
