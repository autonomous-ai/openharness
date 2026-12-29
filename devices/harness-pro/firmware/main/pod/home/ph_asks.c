// The pet's two asks (#5643, the approved mockup's round 4): Status and Needs me, which a hold on the pet opens (the glue's
// frame.asks). Each a plain round button, the thought bubble's paint drawn as its dots are (ph_thought_disc), holding its
// glyph (scripts/gen_ask_glyphs.py) in the thought's ink: no label, no halo, no engine colour. Above a room's pet they fan
// out as its thought, the bubble's two dots trailing back to its head; on the Recap they sit beside the small pet, in its
// name's place, with no dots (at that scale they would be as big as its head).
#include "pod/ask_glyphs.h"
#include "pod/home/ph.h"
#include "pod/pod_mem.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum { BTN_D = 88, PRESS_SHRINK = 4,
       FAN_DX = 150, FAN_DY = 223,     // 270 px from the pet's middle at 34 degrees either side of up (270 sin 34, 270 cos 34)
       HEAD_DX = 27, HEAD_UP = 10,      // where the dots point: 50 px from the head's middle at the same angle, 10 px above it
       DOT_GAP = 30,                    // the big dot's centre this far off the button's edge, toward the head
       DOT_SMALL_PCT = 45,              // the small dot this far (%) from the head to the big one
       SIDE_STEP = 150, SIDE_UP = 4 };  // the Recap's: 150 px apart in the who row from the pet's middle, 4 px up

// A glyph's coverage over one ink: the thought's at rest, white pressed. Filled on first use (PSRAM on the device).
static const ht_pro_bitmap_t *glyph(int ask, bool pressed)
{
    static EXT_RAM_BSS_ATTR uint16_t px[2][2][POD_ASK_GLYPH * POD_ASK_GLYPH];
    static ht_pro_bitmap_t bm[2][2];
    ht_pro_bitmap_t *b = &bm[ask][pressed];
    if (!b->pixels) {
        const uint16_t ink = C(pressed ? 0xFFFFFF : PH_INK);
        for (int i = 0; i < POD_ASK_GLYPH * POD_ASK_GLYPH; i++) px[ask][pressed][i] = ink;
        *b = (ht_pro_bitmap_t){ .pixels = px[ask][pressed], .alpha = ask ? pod_ask_hand : pod_ask_status,
                                .width = POD_ASK_GLYPH, .height = POD_ASK_GLYPH, .revision = 1u + (unsigned)(ask * 2 + pressed) };
    }
    return b;
}

// Button `ask` centred on (cx, cy); pressed: the edge in the ink, the glyph white, 4 px smaller.
static void button(ht_scene_t *s, int ask, int cx, int cy, bool pressed)
{
    ph_thought_disc(s, cx, cy, BTN_D - (pressed ? PRESS_SHRINK : 0), pressed);
    ht_pro_image(s, cx - POD_ASK_GLYPH / 2, cy - POD_ASK_GLYPH / 2, glyph(ask, pressed));
}

static int isqrt(int v)
{
    int r = 0;
    for (int b = 1 << 14; b; b >>= 1)
        if ((r + b) * (r + b) <= v) r += b;
    return r;
}

void ph_asks(pod_out_frame_t *f, ph_pet_t pet)
{
    if (f->asks == POD_ASKS_OFF) return;
    if (f->asks == POD_ASKS_ON) {
        pod_hit_add(f, pet.x, pet.y, pet.w, pet.h, POD_A_PET, 0);
        return;
    }
    ht_scene_t *s = f->scene;
    const int cx = pet.x + pet.w / 2, cy = pet.y + pet.h / 2;
    for (int i = 0; i < 2; i++) {
        const int side = i ? 1 : -1;
        const int bx = pet.small ? cx + SIDE_STEP * (i + 1) : cx + side * FAN_DX, by = pet.small ? cy - SIDE_UP : cy - FAN_DY;
        if (!pet.small) {
            const int hx = cx + side * HEAD_DX, hy = pet.y - HEAD_UP, gap = BTN_D / 2 + DOT_GAP;
            const int len = isqrt((bx - hx) * (bx - hx) + (by - hy) * (by - hy));
            if (len > gap) {
                const int dx = bx - (bx - hx) * gap / len, dy = by - (by - hy) * gap / len;
                ph_thought_dots(s, dx, dy, hx + (dx - hx) * DOT_SMALL_PCT / 100, hy + (dy - hy) * DOT_SMALL_PCT / 100);
            }
        }
        button(s, i, bx, by, f->asks == (i ? POD_ASKS_NEEDS : POD_ASKS_STATUS));
        pod_hit_add(f, bx - BTN_D / 2, by - BTN_D / 2, BTN_D, BTN_D, POD_A_ASK, i);
    }
}
