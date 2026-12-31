#pragma once
#include "pod/needs.h"
#include "pod/pod_view.h"

void ph_chief_sleep(ht_scene_t *s);
typedef enum { PH_LIGHT_IDLE, PH_LIGHT_LISTEN, PH_LIGHT_THINK, PH_LIGHT_SPEAK } ph_motion_t;
typedef enum { PH_BLUE, PH_DIM, PH_GREEN, PH_OFF } ph_colour_t;   // DIM: the blue at rest and while he thinks
// energy, 0..100: how loud who speaks is. open, 0..100: how much of their time to speak is left.
void ph_light(ht_scene_t *, uint32_t now, ph_motion_t, int energy, int open);
// The same on a key of Live, around (x, y), `on_key` of 255 of it.
void ph_line_light(ht_scene_t *, int x, int y, unsigned on_key, uint32_t now, ph_motion_t, int energy);
void ph_agent_light(pod_out_frame_t *, const pod_model_t *, int x, int y, unsigned on_key, uint32_t now);   // … of the agent that they talk with or record a note for
void ph_sent_light(ht_scene_t *, uint32_t now, uint32_t age);
void ph_light_back(ht_scene_t *s, uint32_t since);   // the light just drawn, on its way back after a Sent
void ph_off_light(ht_scene_t *, uint32_t now, uint32_t age);
int ph_no(uint32_t age);
void ph_light_paint(void);   // render task only, after the scene releases the model lock
void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now);
void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms);

enum { PH_LIGHT_INK = 0x88E7FF, PH_NEWS = 0x3FCB86,
       PH_ROOM_INK = 0xF2F7FF, PH_MUTED = 0x9EADBD, PH_NOTICE1 = 0xFFBD7C };

enum { CHIEF_SENT_HOLD_MS = 260, CHIEF_SENT_MS = 900, CHIEF_BACK_MS = 400, CHIEF_NO_MS = 420, CHIEF_FADE_MS = 500 };

void ph_text(ht_scene_t *, int x, int cy, int w, const ht_pro_font_t *, unsigned rgb, const char *);
unsigned ph_mix(unsigned a, unsigned b, unsigned pct);
void ph_decisions(pod_out_frame_t *, const pod_model_t *, uint32_t now_ms);
// A decision's words, laid out (ph_decisions.c). The round dial has them on more lines.
size_t ph_fit_words(char *out, const char *t, const ht_pro_font_t *, int w);
void ph_two_lines(char up[DEC_TEXT_MAX], char low[DEC_TEXT_MAX], const char *t, const ht_pro_font_t *, int w);
void ph_plain(char *t);
void ph_ago(char out[8], const pod_wall_t *, const decision_t *, uint32_t now);
void ph_live(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// What an agent's own pet does on its key: it listens while they talk, and sends their words as they hang up. An engine without a pet has the ring, and sends nothing.
typedef enum { PH_PET_NONE, PH_PET_LISTENS, PH_PET_SENDS } ph_pet_t;
ph_pet_t ph_live_pet(const pod_model_t *, const pod_agent_t *, uint32_t now_ms);
uint32_t ph_pet_sends_ms(const char *engine);   // how long it takes to send them, 0 for one without a pet
// A key of Live whose place has its corner at (x, y), and then, behind all of them, who listens and who sends there.
typedef struct { const pod_agent_t *a; int cx, cy; } ph_pet_at_t;
void ph_live_key(pod_out_frame_t *, const pod_model_t *, const pod_agent_t *, int x, int y, bool moves, uint32_t now_ms, ph_pet_at_t pets[2]);
void ph_live_pets(ht_scene_t *, const pod_model_t *, const ph_pet_at_t pets[2], uint32_t now_ms);
uint32_t ph_blink_ms(uint32_t now_ms);   // until the lamp behind the green keys next changes
void ph_view_ota(pod_out_frame_t *, const char *from, const char *to, int pct, bool restarting);
