// Chief's own screen, and all talk with him: a light, no words. Bright, it moves with the voice of whoever talks, his or theirs. At
// rest it is a dim blue; grey and still, nobody is there. His microphone is open here and nowhere
// else, so the two screens beside it have no sign of him.
#include <string.h>
#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { NIGHT = 0x03060B, STEEL = 0x9EADBD };

static void centered(ht_scene_t *s, int x, int cy, const ht_pro_font_t *font, unsigned color, const char *label)
{
    const int w = ht_pro_width(font, label);
    ph_text(s, x-w/2, cy, w+2, font, color, label);
}

void ph_chief_sleep(ht_scene_t *s)
{
    s->background = ht_rgb(NIGHT);
    centered(s,POD_W/2,POD_W/2-4,&POD_WAITING_FONT,STEEL,"Waiting for Mac");
}

// What Chief does, as the light shows it. While the microphone is open it listens, in a pause as well: they must see that they may go on.
static ph_motion_t motion(const struct pod_chief *c)
{
    // From his last sound to the open microphone he is still the one: then it is theirs, in one picture.
    const bool still = c->listen_at && !c->led && !c->thinking;
    return c->recording && !c->direct[0] ? PH_LIGHT_LISTEN : (c->speaking && !c->gap) || still ? PH_LIGHT_SPEAK :
           c->speaking || c->thinking ? PH_LIGHT_THINK : PH_LIGHT_IDLE;
}

static int energy(const pod_out_frame_t *f, ph_motion_t mode) { return mode == PH_LIGHT_LISTEN ? f->mic_level : mode == PH_LIGHT_SPEAK ? f->speech_level : 0; }

// Their twenty seconds are the ring itself: it is bright until nine of them are left, then it sinks to a step above its rest, and takes that
// one as the microphone shuts: no light that looks at rest may hear them. While one of the two speaks it is bright.
static int open(const struct pod_chief *c, uint32_t now)
{
    enum { SINKS = 9000, STEP = 35 };
    const uint32_t gone = c->heard_at || c->speaking ? 0 : now - c->turn_at, left = gone < POD_LISTEN_MS ? POD_LISTEN_MS - gone : 0;
    const float x = left < SINKS ? left / (float)SINKS : 1;
    return STEP + (int)((100 - STEP) * x * x * (3 - 2 * x));
}

void ph_agent_light(pod_out_frame_t *f, const pod_model_t *m, int x, int y, unsigned on_key, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    const ph_motion_t mode = c->speaking ? PH_LIGHT_SPEAK : PH_LIGHT_LISTEN;   // the agent, or they: nobody thinks there
    ph_line_light(f->scene, x, y, on_key, now, mode, energy(f, mode));
}

uint32_t ph_pet_sends_ms(const char *engine)
{
    uint32_t step;
    const uint32_t steps = pod_pet_steps(engine, POD_SCENE_SEND, &step);
    return steps * step;
}

ph_pet_t ph_live_pet(const pod_model_t *m, const pod_agent_t *a, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    if (!m->linked || !pod_pet_for(a->engine)) return PH_PET_NONE;
    if (pod_talks_on(m, a->id)) return c->speaking ? PH_PET_NONE : PH_PET_LISTENS;
    const int32_t age = (int32_t)(now - c->sends_at);
    return !strcmp(a->id, c->sends) && !pod_is_awaited(m, a->id) && !pod_is_green(m, a) && age > -1000 && age < (int32_t)ph_pet_sends_ms(a->engine) ? PH_PET_SENDS : PH_PET_NONE;
}

void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    ht_scene_t *s = f->scene;
    if (!c->ready && !c->speaking) {
        ph_off_light(s, now, c->refused_at && !c->refused[0] ? now - c->refused_at : CHIEF_NO_MS);
        return;
    }
    // The whole middle is the light's: a finger in the dark still finds it.
    pod_hit_add(f, 0, POD_W * 2 / 15, POD_W, POD_W * 2 / 3, POD_A_CHIEF, 0);
    if (c->sent_at && now - c->sent_at < CHIEF_SENT_MS) {
        ph_sent_light(s, now, now - c->sent_at);
        return;
    }
    const ph_motion_t mode = c->talk && c->line[0] ? PH_LIGHT_IDLE : motion(c);   // a line's last words are on their way: his light rests
    ph_light(s, now, mode, energy(f, mode), open(c, now));
    if (c->sent_at && mode == PH_LIGHT_IDLE) ph_light_back(s, now - c->sent_at - CHIEF_SENT_MS);
}
