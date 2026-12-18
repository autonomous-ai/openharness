// Pets voice (pro-edge2 "Listening" and "It answers"): the pet alone, as in its room. Listening: the room chrome (the agent's name on top) and the
// LISTEN scene at 2x. Sending: the name and the SEND scene at 2x. No bubbles, no wave, no dots: the pet's own animation is all that moves
// (pod_view_next_ms follows it). One full-screen POD_A_TALK hit, added last, ends the recording (or the glue's timing decides).
// Once the daemon streams the turn's words (voice.partial, #5666), Talk shows them under a smaller pet (live_scene below).
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/home/ph_spark.h"
#include "pod/pod_draw.h"
#include "pod/pod_mem.h"
#include "pod/pod_pet.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum { PET_FOOT = 506 };   // listening and sending stand the pet on the same floor (owner: the send screen sat it too low)

// An engine without a pet draws the round device's effect instead (owner, mockup option A "only the effect, like the round"), and nothing else but the name.
// Listening: 7 bars, 9 px wide on a 35 px pitch, rounded, #00FF2F, centred on y 360; the heights are the round's travelling-wave table (focus.c WAVE, 16 levels),
// frame (now / 80) % 15, a 1.2 s cycle, height = max(6, level / 15 * 187). Like the round it is a pure clock animation: the mic level does not shape it.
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
static void fx_listen(ht_scene_t *s, uint32_t now_ms)
{
    const uint8_t *w = WAVE[(now_ms / WAVE_MS) % WAVE_FRAMES];
    for (int k = 0; k < WAVE_BARS; k++) {
        int h = w[k] * 187 / 15;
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

// The words while you speak (#5666, mockup pro-voice-stream). From the first voice.partial the pet moves up and shrinks to
// 1x, its ink from y LIVE_PET_TOP (no pet: the wave at 0.6x, after the stop tap the sparkles on a closer pitch, centred
// on LIVE_FX_Y), and the words run under it: ph_rg_36, x 60..660, rows 46 px apart from y 250. Past y 600 the newest row
// ends there and the older ones scroll up and out under the Recap's 28 px top fade (7 rows and the faded edge of an
// 8th). The confirmed bytes are PH_INK and the rest PH_MUTED; after the stop tap (finalizing) all of them ink, unless the
// stream failed (batch), which keeps the unconfirmed grey. Either way three 12 px PH_MUTED dots sit 22 px under the last
// row. The final words: all ink, no dots, for POD_LIVE_FINAL_MS, then today's sent scene. Each row is one or two runs.
enum { LIVE_X = 60, LIVE_W = 600, LIVE_PITCH = 46, LIVE_TOP = 250, LIVE_END = 600, LIVE_FADE = 28, LIVE_PET_TOP = 84,
       LIVE_FX_Y = LIVE_PET_TOP + 65, LIVE_SPARK_PITCH = 84, LIVE_COVER = 36, DOT = 12, DOT_GAP = 12, DOT_DROP = 22 };
static const ht_pro_font_t *const LIVE_FONT = &ph_rg_36;

// The round's wave at 0.6x: 6 px bars on a 21 px pitch, up to 112 px, on the same clock as fx_listen.
static void fx_listen_small(ht_scene_t *s, uint32_t now_ms)
{
    const uint8_t *w = WAVE[(now_ms / WAVE_MS) % WAVE_FRAMES];
    for (int k = 0; k < WAVE_BARS; k++) {
        int h = w[k] * 112 / 15;
        if (h < 6) h = 6;
        ht_pro_rect_aa(s, 360 + (k - WAVE_BARS / 2) * 21 - 3, LIVE_FX_Y - h / 2, 6, h, 3, C(FX_GREEN));
    }
}
static void fx_send_small(ht_scene_t *s, uint32_t now_ms)
{
    const int lit = (int)((now_ms / SEND_MS) % 3);
    for (int i = 0; i < 3; i++)
        ht_pro_image(s, 360 + (i - 1) * LIVE_SPARK_PITCH - PH_SPARK_W / 2, LIVE_FX_Y - PH_SPARK_H / 2, spark(i == lit));
}

// The words' rows, wrapped once per text (the pet redraws the screen many times a second). Render task only; PSRAM.
static EXT_RAM_BSS_ATTR char s_live_text[POD_LIVE_BYTES];
static EXT_RAM_BSS_ATTR ht_need_line_t s_live_rows[POD_LIVE_BYTES];   // a row holds a byte at least
static int s_live_n = -1;

static bool live_final_shown(const pod_live_t *l, uint32_t now_ms)
{
    return l->final && (int32_t)(now_ms - l->final_ms) < (int32_t)POD_LIVE_FINAL_MS;
}

static void live_scene(pod_out_frame_t *f, const char *engine, const char *name, const pod_live_t *l, bool sending,
                       uint32_t started_ms, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);
    ph_title(s, name, PH_NAME_CY);
    const bool final = l->final, dots = (sending || l->batch) && !final;
    if (pod_pet_for(engine)) {
        const pod_scene_t scene = sending ? POD_SCENE_SEND : POD_SCENE_LISTEN;
        const int side = 260, cy = LIVE_PET_TOP + pod_pet_ink_h(engine, scene, side, 8) / 2;   // at 1x, the ink's top at LIVE_PET_TOP
        pod_pet_draw_black(s, 360 - side / 2, cy - side / 2, side, engine, scene, now_ms, started_ms, 8);
    } else if (sending) {
        fx_send_small(s, now_ms);
    } else {
        fx_listen_small(s, now_ms);
    }

    if (s_live_n < 0 || strcmp(s_live_text, l->text)) {
        memcpy(s_live_text, l->text, sizeof s_live_text);
        s_live_n = ph_wrap(s_live_text, LIVE_W, s_live_rows, POD_LIVE_BYTES);
    }
    const char *t = s_live_text;
    const int rows = s_live_n, full = rows * LIVE_PITCH > LIVE_END - LIVE_TOP;
    const int top = full ? LIVE_END - rows * LIVE_PITCH : LIVE_TOP, lead = (LIVE_PITCH - LIVE_FONT->height) / 2;
    const size_t ink_end = final || (sending && !l->batch) ? strlen(t) : l->stable;
    for (int i = 0; i < rows; i++) {
        const int y = top + i * LIVE_PITCH;
        if (y + LIVE_PITCH <= LIVE_TOP) continue;   // scrolled out
        const size_t at = s_live_rows[i].at, len = s_live_rows[i].len, ink = ink_end <= at ? 0 : ink_end - at < len ? ink_end - at : len;
        char run[HT_TEXT_BYTES];
        int x = LIVE_X;
        if (ink) {
            memcpy(run, t + at, ink);
            run[ink] = 0;
            ht_pro_text(s, x, y + lead, LIVE_W, LIVE_FONT, C(PH_INK), run);
            x += ht_pro_width(LIVE_FONT, run);
        }
        if (len > ink && x < LIVE_X + LIVE_W) {
            memcpy(run, t + at + ink, len - ink);
            run[len - ink] = 0;
            ht_pro_text(s, x, y + lead, LIVE_X + LIVE_W - x, LIVE_FONT, C(PH_MUTED), run);
        }
    }
    if (full) {   // the scene has no clip: what of the top row is above the window is painted over, then the fade lies on its edge
        ht_pro_rect(s, LIVE_X, LIVE_TOP - LIVE_COVER, LIVE_W, LIVE_COVER, 0, C(PH_AGENT_BG));
        pod_fade(s, LIVE_X, LIVE_TOP, LIVE_W, LIVE_FADE, true, C(PH_AGENT_BG));
    }
    if (dots) {
        const int dy = (full ? LIVE_END : top + rows * LIVE_PITCH) + DOT_DROP;
        for (int k = 0; k < 3; k++) ht_pro_rect_aa(s, LIVE_X + 4 + k * (DOT + DOT_GAP), dy, DOT, DOT, DOT / 2, C(PH_MUTED));
    }
    if (!sending) pod_hit_add(f, 0, 0, POD_W, POD_W, POD_A_TALK, 0);   // LAST, as on today's screen
}

// Who the voice screen shows: the roster agent of the frame. name NULL: nobody.
typedef struct { const char *engine, *name; } talk_who_t;
static talk_who_t talk_who(const pod_nav_t *nav, const pod_model_t *m)
{
    const pod_agent_t *a = pod_view_agent_of(nav, m);
    return a ? (talk_who_t){ a->engine, a->name } : (talk_who_t){ NULL, NULL };
}

void ph_talk_scene(pod_out_frame_t *f, const char *engine, const char *name, bool sending, uint32_t started_ms, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);
    if (!name || !*name) return;
    ph_title(s, name, PH_NAME_CY);   // Talk shows no band: the name stays at the top
    if (!pod_pet_for(engine)) {   // no pet: the effect alone
        if (sending) fx_send(s, now_ms); else fx_listen(s, now_ms);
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

// Live words show from the first partial with words until the final words' time is over (then today's sent scene).
static bool live_on(const pod_nav_t *nav, const char *name, uint32_t now_ms)
{
    return nav->live.n && nav->live.text[0] && name && *name && (!nav->live.final || live_final_shown(&nav->live, now_ms));
}

void ph_view_talk(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    const talk_who_t who = talk_who(nav, m);
    const uint32_t started = nav->sending ? nav->send_started_ms : nav->talk_started_ms;
    if (live_on(nav, who.name, now_ms)) live_scene(f, who.engine, who.name, &nav->live, nav->sending, started, now_ms);
    else ph_talk_scene(f, who.engine, who.name, nav->sending, started, now_ms);
}

// Ms to the voice screen's next change. The pet's own animation is all that moves. A LISTEN scene draws its waves or bars from the clock,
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
    // The pet and the effects step at 1x as at 2x; the words change only with a frame, which redraws by itself.
    uint32_t ms = ph_talk_scene_next_ms(who.engine, who.name, nav->sending, nav->sending ? nav->send_started_ms : nav->talk_started_ms, now_ms);
    if (live_on(nav, who.name, now_ms) && nav->live.final) {   // the sent scene comes on time
        const uint32_t left = nav->live.final_ms + POD_LIVE_FINAL_MS - now_ms;
        if (left < ms) ms = left;
    }
    return ms;
}
