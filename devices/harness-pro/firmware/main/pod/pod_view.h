#pragma once
// Pod's screens. Each view fills an ht_scene_t and a hit list from the navigation and the model. Pure
// C11 apart from the scene: no I/O and no clock (now_ms is passed in).
#include <stddef.h>
#include <stdbool.h>
#include <stdint.h>

#include "pod_draw.h"
#include "pod_card.h"
#include "pod_nav.h"
#include "pod_pet.h"
#include "pod_time.h"

// A hit names what it opens: arg is the index at draw time, id the agent or tab (empty for the buttons). The list can reorder
// before the tap lands, so the glue resolves the id, not the index.
typedef struct { int16_t x, y, w, h; pod_action_t action; int16_t arg; char id[ID_MAX]; } pod_hit_t;
// A key of Live over time. Its green and its light come and go; let go, it rises from `up` on.
typedef struct { bool on, moves; uint32_t at; } pod_turn_t;
typedef struct { char id[ID_MAX]; pod_turn_t green, light; bool held, rises, pet; uint32_t in, up; } pod_live_key_t;   // pet: it listened there last, and not the ring
typedef struct { ht_scene_t *scene; pod_hit_t hits[32]; uint8_t hit_count;
                 int apps_max;       // how far the line of the apps runs on past the glass, in pixels
                 int speech_level;   // 0..100 from the current speaker block
                 int mic_level;   // 0..100, how loud they speak over the room (pro_rec_loudness)
                 // Live's keys: the one under the finger, "" none, and each that is on the glass, or half on it under a stroke. What moves there: a key
                 // that changes and the light on one, the lamp of a green one, a figure at work.
                 char finger[ID_MAX];
                 bool strokes;   // the touch goes on as a stroke or a swipe: the key it began on was not pressed
                 pod_live_key_t keys[20];   // as many as may be seen while they glide
                 bool moves, blinks, works;
               } pod_out_frame_t;

// Layout, in px on the 720 x 720 glass. POD_NOTICE_Y: the top of the notice, between two rows of Live's keys, where it hides no name and no figure.
// POD_NOTICE_W: the most its words take. POD_WAITING_FONT: of what the glass says until the computer comes.
enum { POD_W = HT_WIDTH };
#ifndef POD_NOTICE_Y
#define POD_NOTICE_Y 463
#endif
#ifndef POD_NOTICE_W
#define POD_NOTICE_W 600
#endif
#ifndef POD_NOTICE_FONT
#define POD_NOTICE_FONT ht_pro_24
#endif
#ifndef POD_WAITING_FONT
#define POD_WAITING_FONT ph_sb_26
#endif

// ---- shared helpers (pod_shared.c) ------------------------------------------------------------------------
bool pod_hit_add(pod_out_frame_t *, int x, int y, int w, int h, pod_action_t action, int arg);
bool pod_hit_add_id(pod_out_frame_t *, int x, int y, int w, int h, pod_action_t action, int arg, const char *id);
uint32_t pod_agent_secs(const pod_agent_t *, uint32_t now_ms);              // elapsed while working, else the last
// Milliseconds until the agent's shown elapsed text next changes (pod_elapsed_next_ms, from where it is in its second);
// UINT32_MAX when it is not working: its clock does not run, nothing to redraw.
uint32_t pod_agent_timer_ms(const pod_agent_t *, uint32_t now_ms);

enum { POD_TOAST_MS = 5000 };   // the Max's notice stays this long
