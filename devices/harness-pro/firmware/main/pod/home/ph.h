#pragma once
#include "pod/needs.h"
#include "pod/pod_view.h"

void ph_chief_sleep(ht_scene_t *s);
typedef enum { PH_LIGHT_IDLE, PH_LIGHT_LISTEN, PH_LIGHT_HUSH, PH_LIGHT_THINK, PH_LIGHT_SPEAK } ph_motion_t;   // HUSH: a pause in their words
typedef enum { PH_BLUE, PH_DIM, PH_ORANGE, PH_EMBER, PH_VIOLET, PH_SILVER, PH_GREEN, PH_OFF } ph_colour_t;   // DIM: the blue at rest; EMBER: the orange as their time runs out
// rest: its colour at rest. energy, 0..100: how loud who speaks is. open, 0..100: how much of their time to speak is left.
void ph_light(ht_scene_t *, uint32_t now, ph_colour_t rest, ph_motion_t, int energy, int open);
void ph_note_light(ht_scene_t *, int x, int y, int columns, uint32_t now, int energy);
void ph_sent_light(ht_scene_t *, uint32_t now, uint32_t age);
void ph_off_light(ht_scene_t *, uint32_t now, uint32_t age);
int ph_no(uint32_t age);
void ph_light_paint(void);   // render task only, after the scene releases the model lock
void ph_chief_agent(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now);
void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now);
void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms);

enum { PH_INK2 = 0xEFE7DE, PH_ROOM_INK = 0xF2F7FF, PH_MUTED = 0x9EADBD,
       PH_NOTICE1 = 0xFFBD7C, PH_PILL_WORK = 0x9DFFC0 };

enum { CHIEF_SENT_HOLD_MS = 260, CHIEF_SENT_MS = 900, CHIEF_NO_MS = 420, CHIEF_FADE_MS = 500 };

void ph_title(ht_scene_t *, const char *, int cy);
bool ph_has_recap(const pod_agent_t *);
void ph_text(ht_scene_t *, int x, int cy, int w, const ht_pro_font_t *, unsigned rgb, const char *);
void ph_decisions(pod_out_frame_t *, const pod_model_t *, uint32_t now_ms);
void ph_live(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
pod_scene_t ph_card_scene(const pod_model_t *, const pod_agent_t *);
void ph_engine_logo(ht_scene_t *, int x, int y, int size, const char *engine, unsigned fill);
void ph_view_ota(pod_out_frame_t *, const char *from, const char *to, int pct, bool restarting);
int ph_need_layout(const char *text, ht_need_line_t *out, int max);
void ph_fit(char *out, size_t cap, const char *t, const ht_pro_font_t *f, int w);
pod_scene_t ph_room_scene(const pod_model_t *, const pod_agent_t *);
pod_scene_t ph_work_scene(const pod_agent_t *);
int ph_room_pet(ht_scene_t *, const pod_model_t *, const pod_agent_t *, pod_scene_t scene, int cx, int foot, uint32_t now_ms, uint32_t started_ms);
