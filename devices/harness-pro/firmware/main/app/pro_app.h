// The app layer: owns Pod's one model (pod_glue.h), feeds it from pro_cable's callbacks (pro_app_api.h), draws it
// on the render task and takes the finger from the touch task.
//
// LOCKING: one recursive mutex guards the Pod object and the render. Every public entry below takes it itself, so
// callers do not. pro_app_lock/unlock exist for a caller that must read several things consistently (pro_touch,
// the voice task). What leaves the device (agent.open, scroll, library requests, voice) is sent AFTER the mutex is
// released, so a stuck cable never holds up the render.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "app/pod_glue.h"
#include "terminal.h"
#include "sys/ram_telemetry.h"

// Bring Pod up and start the render task (24 KB stack, core 1, priority 5). Needs pro_display_init() to have run.
void pro_app_start(void);

void pro_app_lock(void);
void pro_app_unlock(void);

// ---- the finger (touch task). x, y are upright glass coordinates; `down` is the contact state. ----
// False when the screen is asleep: the contact was cancelled instead and the caller swallows the rest of it.
bool pro_app_touch(bool down, int x, int y);
void pro_app_touch_cancel(void);

// ---- the screen's power. Idle for 300 s sleeps it; a touch or the power key wakes it. ----
bool pro_app_asleep(void);
void pro_app_sleep(void);
// What lit the glass, counted on the RAM line (#5478): a touch, the button, an alert, an update, the glass's own timed
// wake (#5465), or the computer unlocked (the daemon's `wake`, #5553).
typedef enum {
    PRO_WAKE_TOUCH, PRO_WAKE_BUTTON, PRO_WAKE_ALERT, PRO_WAKE_UPDATE, PRO_WAKE_TIMED, PRO_WAKE_UNLOCK, PRO_WAKE_KINDS
} pro_wake_t;
void pro_app_wake(pro_wake_t why);
// The glass lighting by itself, with no beep: the timer's wake and the unlock's share this one way, so they look and
// count alike. Asleep, it wakes (counted as `why`) to the Needs you card that is up, else the rest screen; awake, the
// rest screen included, it does nothing and counts nothing. Asleep or not is decided under the lock with the wake, so
// a touch that lit the glass first is never covered by a rest screen.
void pro_app_wake_quiet(pro_wake_t why);
// The one wake timer (#5465), a step of the render loop (at least once a second, asleep too): no touch for 5 min and
// the glass sleeps; asleep 10 min and it wakes by itself, with no beep, to the card that is up or the rest screen.
void pro_app_glass_tick(void);
// The field measures for the RAM line (#5478): the minute's longest lock wait and hold, scene build and cable send,
// each then started again from 0; awake and asleep seconds and the wakes by kind, since boot.
void pro_app_field_measures(field_measures_t *out);
void pro_app_bump_activity(void);

// ---- the side button (board/ptt_pro.c, its own task). A press wakes a sleeping screen, else abandons a recording or
// goes home to Tabs; a 0.8 s hold puts an awake screen to sleep (it does nothing after a press that just woke it). ----
void pro_app_button_press(void);
void pro_app_button_hold(void);

// ---- the voice side (Task 7). Safe from any task. ----
// Pod's notice line under the status bar, 3 s.
void pro_app_notice(const char *text);
// Leave the Talk frame whose recording is over (pod_ui_talk_over), redrawing.
void pro_app_talk_over(void);
// Why a recording for this agent must not start (the copy is the screen's), or NULL when it may. An agent whose app
// withholds voice (no POD_CAP_V) gets "See it in <App>" (pod_host_see_it) before any other per-agent reason.
const char *pro_app_voice_block_reason(const char *agent_id);
// The agent has an open question (pro_app_question, not yet closed by the daemon nor dropped with the link; with needs
// on, nor forgotten at a turn.started).
bool pro_app_question_open(const char *agent_id);

// ---- the app_main hooks around fw_mark_valid ----
bool pro_app_wait_first_frame(uint32_t timeout_ms);   // the render task has put a frame on the glass (false: gave up)
void pro_app_note_update(void);                       // after fw_mark_valid: the first boot of an update shows "Updated to X.Y.Z"

// ---- the render task's steps, public so the host tests drive them with a fake clock ----
void pro_app_tick(void);                 // clock edge, talk_over, library sweep
uint32_t pro_app_next_wake_ms(void);     // how long the renderer may sleep
bool pro_app_take_scene(ht_scene_t *scene);   // draw the model into `scene` when it changed

// ---- host test seams ----
pod_ui_t *pro_app_test_pod(void);
bool pro_app_test_take_dirty(void);      // the scene needs a redraw; clears the flag
void pro_app_test_reset(void);           // a fresh model; link down; nothing busy, open or requested
