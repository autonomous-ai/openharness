// Talk and card replies share one voice screen. The pet animates on the clock, the meter reads the recorder.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/home/ph_spark.h"
#include "pod/pod_draw.h"
#include "pod/pod_mem.h"
#include "pod/pod_pet.h"
#include "pod/pod_time.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum { PET_FOOT = 506 };   // listening and sending stand the pet on the same floor (owner: the send screen sat it too low)

// An engine without a pet draws the round device's effect instead (owner, mockup option A "only the effect, like the round").
// Listening: 7 bars, 9 px wide on a 35 px pitch, rounded, #00FF2F, centred on y 360; the heights are the round's travelling-wave table (focus.c WAVE, 16 levels),
// frame (now / 80) % 15, a 1.2 s cycle, height follows the live mic envelope.
// Sending: the round's own sparkle (ht_spark scaled 720/466 to 62 x 74, ph_spark.h), three boxes centred on a 102 px pitch at y 360, all full-strength
// ink #EFE7DE, the lit one (now / 200) % 3 the meter's #00FF2F; no glow, no pop. The run count and order never change between frames (7 bars; 3 images), so
// the damage stays cheap.
enum { FX_Y = 360, FX_GREEN = 0x00FF2F, WAVE_BARS = 7, WAVE_FRAMES = 15, WAVE_MS = 80, SEND_MS = 200, SPARK_PITCH = 102 };
static const uint8_t WAVE[WAVE_FRAMES][WAVE_BARS] = {   // the round dial's wave table
    {  1,  6, 10, 14,  8,  3,  1 }, {  1,  6, 10, 13,  6,  3,  0 }, {  2,  6,  9, 11,  5,  2,  0 }, {  2,  6,  8,  9,  4,  2,  1 },
    {  2,  6,  7,  7,  3,  2,  1 }, {  2,  5,  5,  6,  3,  3,  1 }, {  1,  4,  4,  5,  4,  4,  1 }, {  1,  3,  3,  5,  5,  4,  2 },
    {  1,  2,  3,  6,  6,  5,  2 }, {  1,  2,  4,  8,  7,  6,  2 }, {  1,  2,  4, 10,  9,  6,  2 }, {  0,  2,  6, 12,  9,  6,  1 },
    {  0,  3,  7, 14, 10,  6,  1 }, {  1,  4,  8, 15,  9,  5,  1 }, {  1,  5,  9, 15,  9,  4,  1 },
};
static void fx_listen(ht_scene_t *s, uint32_t now_ms, int level)
{
    const uint8_t *w = WAVE[(now_ms / WAVE_MS) % WAVE_FRAMES];
    for (int k = 0; k < WAVE_BARS; k++) {
        int h = w[k] * 187 * level / (15 * 4);
        if (h < 6) h = 6;
        ht_pro_rect_aa(s, 360 + (k - WAVE_BARS / 2) * 35 - 4, FX_Y - h / 2, 9, h, 4, C(FX_GREEN));
    }
}
// The sparkle in one ink: the shared coverage over a solid fill, filled on first use (PSRAM on the device).
static const ht_pro_bitmap_t *spark(int lit)
{
    static EXT_RAM_BSS_ATTR uint16_t px[2][PH_SPARK_W * PH_SPARK_H];
    static ht_pro_bitmap_t bm[2];
    if (!bm[lit].pixels) {
        const uint16_t ink = C(lit ? FX_GREEN : PH_INK);
        for (int i = 0; i < PH_SPARK_W * PH_SPARK_H; i++) px[lit][i] = ink;
        bm[lit] = (ht_pro_bitmap_t){ .pixels = px[lit], .alpha = PH_SPARK_ALPHA, .width = PH_SPARK_W, .height = PH_SPARK_H, .revision = 1u + (unsigned)lit };
    }
    return &bm[lit];
}
static void fx_send(ht_scene_t *s, uint32_t now_ms)
{
    const int lit = (int)((now_ms / SEND_MS) % 3);
    for (int i = 0; i < 3; i++)
        ht_pro_image(s, 360 + (i - 1) * SPARK_PITCH - PH_SPARK_W / 2, FX_Y - PH_SPARK_H / 2, spark(i == lit));
}

// Who the voice screen shows: the roster agent of the frame. name NULL: nobody.
typedef struct { const char *engine, *name; } talk_who_t;
static talk_who_t talk_who(const pod_nav_t *nav, const pod_model_t *m)
{
    const pod_agent_t *a = pod_view_agent_of(nav, m);
    return a ? (talk_who_t){ a->engine, a->name } : (talk_who_t){ NULL, NULL };
}

static void voice_status(ht_scene_t *s, bool sending, int level, uint32_t elapsed_ms)
{
    const char *label = sending ? "Sending" : "Tap to send";
    const int w = ht_pro_width(&ph_sb_34, label);
    if (sending) {
        ph_text(s, 360 - w / 2, 622, w + 2, &ph_sb_34, PH_INK, label);
        return;
    }
    char elapsed[12];
    pod_fmt_elapsed(elapsed, sizeof elapsed, elapsed_ms / 1000);
    const int tw = ht_pro_width(&ph_sb_34, elapsed);
    // Reserve a stable width for the clock. A changing digit must not move the level meter.
    const int x = 360 - (80 + 98 + 44 + w) / 2;
    for (int i = 0; i < 4; i++) {
        const int h = 13 + i * 9;
        ht_pro_rect_aa(s, x + 16 * i, 642 - h, 10, h, 5, C(i < level ? PH_RUN : PH_TRACK));
    }
    ph_text(s, x + 80, 622, tw + 2, &ph_sb_34, PH_INK, elapsed);
    ht_pro_rect(s, x + 193, 605, 2, 34, 0, C(PH_TRACK));
    ph_text(s, x + 222, 622, w + 2, &ph_sb_34, PH_INK, label);
    const char *hint = "Swipe up to cancel";
    const int hw = ht_pro_width(&ph_sb_26, hint);
    ph_text(s, 360 - hw / 2, 681, hw + 2, &ph_sb_26, 0xB5B5C2, hint);
}

void ph_talk_scene(pod_out_frame_t *f, const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);
    if (!name || !*name) return;
    ph_title(s, name, PH_NAME_CY);   // Talk shows no band: the name stays at the top
    const int32_t elapsed = (int32_t)(now_ms - started_ms);
    voice_status(s, sending, f->mic_level, elapsed > 0 ? (uint32_t)elapsed : 0);
    if (!pod_pet_for(engine)) {
        if (sending) fx_send(s, now_ms); else fx_listen(s, now_ms, f->mic_level);
        if (!sending) pod_hit_add(f, 0, 0, POD_W, POD_W, POD_A_TALK, 0);
        return;
    }
    const int cx = 360, foot = PET_FOOT;
    const pod_scene_t scene = sending ? POD_SCENE_SEND : POD_SCENE_LISTEN;
    const int side = 260, h = pod_pet_ink_h(engine, scene, side, 16);   // ph_room_pet's own pet, at 2x
    if (h) {
        pod_pet_snow(s, engine, cx - side / 2, foot - h / 2 - side / 2, side, now_ms);   // in season: under the pet
        pod_pet_draw_black(s, cx - side / 2, foot - h / 2 - side / 2, side, engine, scene, now_ms, started_ms, 16);   // on black (#4912)
    }
    if (!sending) pod_hit_add(f, 0, 0, POD_W, POD_W, POD_A_TALK, 0);   // LAST: hits are scanned last to first, so nothing steals the send
}

void ph_view_talk(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    const talk_who_t who = talk_who(nav, m);
    if (m->chief.enabled) ph_voice_reply(f,who.name ? who.name : "",NULL,nav->sending,now_ms);
    else ph_talk_scene(f, who.engine, who.name, nav->sending, nav->sending ? nav->send_started_ms : nav->talk_started_ms, now_ms);
}

// Ms to the voice screen's next change. The animation beat also refreshes the meter and time. A LISTEN scene draws its waves or bars from the clock,
// so every 33 ms frame (POD_PET_STEP_MS, #5086: ~3 ms of drawing on the Pro), faster than the shared pet code's 66 ms beat the Max keeps; its
// steps still change on that beat, which falls on a frame. Otherwise the pet's 66 ms beat (POD_PH_ANIM_MS). SEND plays once and holds its
// last step, then nothing moves.
uint32_t ph_talk_scene_next_ms(const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms)
{
    const bool who = name && *name;
    uint32_t ms = 1000;
    if (who && !pod_pet_for(engine)) return sending ? SEND_MS - now_ms % SEND_MS : WAVE_MS - now_ms % WAVE_MS;   // the effect's own steps: 80 ms wave frames, 200 ms sparkles
    if (who && !sending && pod_pet_has(engine, POD_SCENE_LISTEN)) return POD_PET_STEP_MS - now_ms % POD_PET_STEP_MS;
    if (who) ms = pod_pet_next_beat_ms(engine, sending ? POD_SCENE_SEND : POD_SCENE_LISTEN, now_ms, started_ms);
    if (who) { uint32_t snow = pod_pet_snow_next_ms(engine, now_ms); if (ms > snow) ms = snow; }   // the snow, in season
    if (ms < POD_PH_ANIM_MS) ms = POD_PH_ANIM_MS - now_ms % POD_PH_ANIM_MS;   // never faster than the beat, and on it
    return ms;
}

uint32_t ph_talk_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const talk_who_t who = talk_who(nav, m);
    return ph_talk_scene_next_ms(who.engine, who.name, nav->sending, nav->sending ? nav->send_started_ms : nav->talk_started_ms, now_ms);
}
