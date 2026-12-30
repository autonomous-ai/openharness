#pragma once
#include "pod/needs.h"
#include "pod/pod_view.h"

void ph_chief_sleep(ht_scene_t *s);
typedef enum { PH_LIGHT_IDLE, PH_LIGHT_LISTEN, PH_LIGHT_THINK, PH_LIGHT_SPEAK } ph_motion_t;
typedef enum { PH_BLUE, PH_DIM, PH_SILVER, PH_GREEN, PH_OFF } ph_colour_t;   // DIM: the blue at rest and while he thinks
// rest: its colour at rest. energy, 0..100: how loud who speaks is. open, 0..100: how much of their time to speak is left.
void ph_light(ht_scene_t *, uint32_t now, ph_colour_t rest, ph_motion_t, int energy, int open);
void ph_line_light(ht_scene_t *, int x, int y, bool key, uint32_t now, ph_motion_t, int energy);   // the same around (x, y): on a key of Live, or as large as Chief's in a closer look
void ph_agent_light(pod_out_frame_t *, const pod_model_t *, int x, int y, bool key, uint32_t now);   // … of the agent that they talk with or record a note for
void ph_sent_light(ht_scene_t *, uint32_t now, uint32_t age);
void ph_off_light(ht_scene_t *, uint32_t now, uint32_t age);
int ph_no(uint32_t age);
void ph_light_paint(void);   // render task only, after the scene releases the model lock
void ph_chief_agent(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now);
void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now);
void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms);

enum { PH_LIGHT_INK = 0x88E7FF, PH_NEWS = 0x3FCB86,
       PH_INK2 = 0xEFE7DE, PH_ROOM_INK = 0xF2F7FF, PH_MUTED = 0x9EADBD,
       PH_NOTICE1 = 0xFFBD7C, PH_LETTER_INK = 0x1F1A14, PH_PILL_WORK = 0x9DFFC0,
       PH_TINT_CODEX1 = 0x4F6CF2, PH_TINT_CODEX2 = 0x1C2A78, PH_TINT_CLAUDE1 = 0xE0805A, PH_TINT_CLAUDE2 = 0x7A3420,
       PH_TINT_MUSE1 = 0xC2A684, PH_TINT_MUSE2 = 0x56442F, PH_TINT_OTHER1 = 0x55555C, PH_TINT_OTHER2 = 0x1D1D21,
       PH_TINT_KILO1 = 0x8F8A2A, PH_TINT_KILO2 = 0x2C2A0C };

enum { CHIEF_SENT_HOLD_MS = 260, CHIEF_SENT_MS = 900, CHIEF_NO_MS = 420, CHIEF_FADE_MS = 500 };

void ph_title(ht_scene_t *, const char *, int cy);
bool ph_has_recap(const pod_agent_t *);
void ph_text(ht_scene_t *, int x, int cy, int w, const ht_pro_font_t *, unsigned rgb, const char *);
unsigned ph_mix(unsigned a, unsigned b, unsigned pct);
void ph_decisions(pod_out_frame_t *, const pod_model_t *, uint32_t now_ms);
void ph_live(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// What stands on a key of Live: its agent's figure, its pet as it listens or as it sends their words, or the ring of who speaks.
typedef enum { PH_KEY_FIGURE, PH_KEY_LISTENS, PH_KEY_SENDS, PH_KEY_RING } ph_key_shows_t;
ph_key_shows_t ph_key_shows(const pod_model_t *, const pod_agent_t *, uint32_t now_ms);
uint32_t ph_blink_ms(uint32_t now_ms);   // until the lamp behind the green keys next changes
void ph_engine_logo(ht_scene_t *, int x, int y, int size, const char *engine, unsigned fill);
void ph_engine_tint(const char *engine, unsigned *c1, unsigned *c2);
void ph_view_ota(pod_out_frame_t *, const char *from, const char *to, int pct, bool restarting);
int ph_need_layout(const char *text, ht_need_line_t *out, int max);
void ph_fit(char *out, size_t cap, const char *t, const ht_pro_font_t *f, int w);
pod_scene_t ph_room_scene(const pod_model_t *, const pod_agent_t *);
pod_scene_t ph_work_scene(const pod_agent_t *);
int ph_room_pet(ht_scene_t *, const pod_model_t *, const pod_agent_t *, pod_scene_t scene, int cx, int foot, uint32_t now_ms, uint32_t started_ms);
