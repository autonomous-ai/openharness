#pragma once
// Pod's screens. Each view fills an ht_scene_t and a hit list from the navigation stack and the model. Pure
// C11 apart from the scene: no I/O and no clock (now_ms is passed in).
#include <stddef.h>
#include <stdbool.h>
#include <stdint.h>

#include "pod_draw.h"
#include "pod_nav.h"
#include "pod_pet.h"
#include "pod_time.h"

// A hit names what it opens: arg is the index at draw time, id the agent or tab (empty for the buttons). The list can reorder
// before the tap lands, so the glue resolves the id, not the index.
typedef struct { int16_t x, y, w, h; pod_action_t action; int16_t arg; char id[ID_MAX]; } pod_hit_t;
// banner: set by the glue before pod_render when it will add the notice toast after it (the Update screen clears it).
typedef struct { ht_scene_t *scene; pod_hit_t hits[32]; uint8_t hit_count;
                 bool banner;
                 int mic_level;   // 0..4, pro_rec_level(): set by the app layer before rendering; the Pets voice wave reads it
               } pod_out_frame_t;

// Layout, in px on the 720 x 720 glass. POD_TRANSPORT_Y: the notice pill sits above it.
enum { POD_W = 720, POD_TRANSPORT_Y = 594 };

// ---- the screen -----------------------------------------------------------------------------------------
// Draws the Pets screen the top frame names (ph_render). It advances the model's clock to now_ms first (pod_model_clock),
// so every reader applies the same stale rule.
void pod_render(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms);

// ---- scrolling is in rows ---------------------------------------------------------------------------------
// Frame.scroll counts rows, whatever the screen draws a row as. Pixels of finger travel become rows in the glue:
// the pitch is the px one row occupies on the top screen (0: it does not scroll) and the max is its last valid
// offset (the views clamp their own draw to it as well). An Inbox mode list says its last row in the drag-only hit it
// draws (ph.h), which the glue reads; pod_scroll_max has none for it.
int pod_scroll_pitch(const pod_nav_t *);
int pod_scroll_max(const pod_nav_t *, const pod_model_t *);

// ---- shared helpers (pod_shared.c) ------------------------------------------------------------------------
bool pod_hit_add(pod_out_frame_t *, int x, int y, int w, int h, pod_action_t action, int arg);
bool pod_hit_add_id(pod_out_frame_t *, int x, int y, int w, int h, pod_action_t action, int arg, const char *id);
// Home's pages in order: the Notices card (POD_HOME_NOTICES) while there are notices, the Working card (POD_HOME_WORKING) while an agent works,
// then the list: the tabs 0..n-1, or the app cards POD_HOME_APP0 + k (pod_home_apps), led by the Harness card (POD_HOME_HARNESS) on
// level 1. The TABS frame's scroll is one of these values.
enum { POD_HOME_NOTICES = -2, POD_HOME_WORKING = -1, POD_HOME_APP0 = 32, POD_HOME_HARNESS = POD_HOME_APP0 - 1,
       POD_HOME_PAGES_MAX = POD_TABS_MAX + 2 };
_Static_assert(POD_HOME_HARNESS >= POD_TABS_MAX, "the Harness card and the app pages are never a tab index");
_Static_assert(POD_HOME_PAGES_MAX >= POD_APPS_MAX + 3, "Notices, Working, the Harness card and every app card fit the page list");
#define POD_APP_HARNESS "harness"   // the app id of Harness itself: its agents are the tabs
int pod_home_working(const pod_model_t *);                           // agents working now (pod_model_eff)
// The pill condition: a window, the daemon's apps.switch, and another app (an app row with agents that is not Harness). While it
// holds, Home has two levels: level 1 the app list (the Harness card, then the other apps' cards), level 2 Harness's tabs with
// the Tabs | Apps pill.
bool pod_home_switch(const pod_model_t *);
// The app cards: indices into m->apps in the daemon's order, the rows with agents, minus Harness while the pill condition holds
// (the Harness card stands for it). Returns how many (out may be NULL).
int pod_home_app_cards(const pod_model_t *, uint8_t *out, int cap);
// Home lists the app cards: with no window, whenever there is one; with the pill condition, on level 1 (!nav->home_tabs).
bool pod_home_apps(const pod_nav_t *, const pod_model_t *);
// The agents of an app's ring, in the order of the latest agents.* list (the daemon's, as the round dial shows it; never
// sorted by state here): the agents on that list whose host is app_id, only while it is the app shown (the daemon sends
// `apps` before the ring, so until the new app's ring comes the list is still the old app's). Returns how many.
int pod_app_agents(const pod_model_t *, const char *app_id, const pod_agent_t *out[], int max);
int pod_home_pages(const pod_nav_t *, const pod_model_t *, int16_t *out, int cap);   // the pages in order (out may be NULL); returns how many; none while unlinked
int pod_home_clamp(const pod_nav_t *, const pod_model_t *, int scroll);           // a present page is kept, else the nearest to its right, else the nearest to its left; 0 with none; unlinked, scroll as it is
int pod_tabs_pages_of(const pod_nav_t *, const pod_model_t *);       // the list's length
uint32_t pod_agent_secs(const pod_agent_t *, uint32_t now_ms);              // elapsed while working, else the last
// Milliseconds until the agent's shown elapsed text next changes (pod_elapsed_next_ms, from where it is in its second);
// UINT32_MAX when it is not working: its clock does not run, nothing to redraw.
uint32_t pod_agent_timer_ms(const pod_agent_t *, uint32_t now_ms);
// "now", "3m", "1h", "2d" for an age in seconds.
void pod_fmt_age(char *out, size_t n, uint32_t secs);

// Pets: the notice toast (ph_toast) shows this long and slides in over POD_TOAST_SLIDE_MS; the glue's banner plumbing times it.
enum { POD_TOAST_MS = 5000, POD_TOAST_SLIDE_MS = 450 };
// Milliseconds until the top screen next draws something different: the pet's next step and every animation beside it.
// POD_PET_STEP_MS when unsure. Always >= 1.
uint32_t pod_view_next_ms(const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
