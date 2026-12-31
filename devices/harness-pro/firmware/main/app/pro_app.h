// The app layer: owns Pod's one model (pod_glue.h), feeds it from pro_cable's callbacks (pro_app_api.h), draws it
// on the render task and takes the finger from the touch task.
//
// LOCKING: one recursive mutex guards the Pod object and the render. Every public entry below takes it itself, so
// callers do not. pro_app_lock/unlock exist for a caller that must read several things consistently (pro_touch,
// the voice task). What leaves the device (agent.open, scroll, library requests, voice) is sent AFTER the mutex is
// released, so a stuck cable never holds up the render.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app/pod_glue.h"
#include "terminal.h"
#include "sys/ram_telemetry.h"

// Bring Pod up and start the render task (24 KB stack, core 1, priority 5). Needs pro_display_init() to have run.
void pro_app_start(void);
#ifdef PRO_APP_ROOM
// On the round dial instead: `room` is pro_app_room_size() bytes, zero, which the caller holds until pro_app_end says true or the next begin.
// `renderer`: its task that draws, told of each change. As after a start each time. While there is no room every call here does nothing.
size_t pro_app_room_size(void);
void pro_app_begin(void *room, void *renderer);
// He goes: from the first call on every other one here is refused, the clip stops and the recording is dropped. True once the speaker and the
// recorder have let go: only then may the room be freed. Asked again until it is.
bool pro_app_end(void);
// The dial's side button: a press, as it comes, talks to Chief (pod_ui_button), and held it sends nothing. Its own task calls them.
void pro_app_dial_button(void);
void pro_app_dial_button_held(void);
bool pro_app_talking(void);   // what they say is recorded
#endif

void pro_app_lock(void);
void pro_app_unlock(void);

// ---- the finger (touch task). x, y are upright glass coordinates; `down` is the contact state. ----
// False when the screen is asleep: the contact was cancelled instead and the caller swallows the rest of it.
bool pro_app_touch(bool down, int x, int y);
void pro_app_touch_cancel(void);

// ---- the screen's power (#5553, Diego 2026-12-16). The computer's lock or the button's hold darkens the glass, never
// time alone; a touch, the button, an alert, an update or the computer's unlock lights it. ----
bool pro_app_asleep(void);
// What darkened the glass, counted on the glass line (#5553): the computer locked (the daemon's `sleep`), the button's
// hold, or the locked minute (pod_wake.h).
typedef enum { PRO_SLEEP_LOCK, PRO_SLEEP_BUTTON, PRO_SLEEP_LOCKED, PRO_SLEEP_KINDS } pro_sleep_t;
// False: it was dark already, or an update being written keeps it lit.
bool pro_app_sleep(pro_sleep_t why);
// What lit the glass, counted on the RAM line (#5478): a touch, the button, an alert, an update, or the computer
// unlocked (the daemon's `wake`, #5553).
typedef enum { PRO_WAKE_TOUCH, PRO_WAKE_BUTTON, PRO_WAKE_ALERT, PRO_WAKE_UPDATE, PRO_WAKE_UNLOCK, PRO_WAKE_KINDS } pro_wake_t;
void pro_app_wake(pro_wake_t why);
// On the render loop, at least once a second: while the computer stays locked, a glass lit again goes dark after 1 min with no
// touch (pod_wake.h).
void pro_app_glass_tick(void);
// The field measures for the RAM line (#5478): the minute's longest lock wait and hold, scene build and cable send,
// each then started again from 0; awake and asleep seconds and the wakes by kind, since boot; and for the glass line
// (#5553) the sleeps by kind and the computer's locks a voice held off, since boot.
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
// The agent has an open question (pro_app_question, not yet closed by the daemon nor dropped with the link; with needs
// on, nor forgotten at a turn.started).
bool pro_app_question_open(const char *agent_id);

// ---- the app_main hooks around fw_mark_valid ----
bool pro_app_wait_first_frame(uint32_t timeout_ms);   // the render task has put a frame on the glass (false: gave up)
void pro_app_note_update(void);                       // after fw_mark_valid: the first boot of an update shows "Updated to X.Y.Z"

// ---- the render task's steps, public so the host tests drive them with a fake clock ----
uint32_t pro_app_render_pass(void);      // one turn of the task: its tick, the scene, the panel's light, the frame. The ms it may then sleep
void pro_app_tick(void);                 // clock edge, talk_over, library sweep
uint32_t pro_app_next_wake_ms(void);     // how long the renderer may sleep
bool pro_app_take_scene(ht_scene_t *scene);   // draw the model into `scene` when it changed

// ---- host test seams ----
pod_ui_t *pro_app_test_pod(void);
const char *pro_app_test_blocked(const char *agent);   // why a note to it would be refused, NULL when it would not
bool pro_app_test_take_dirty(void);      // the scene needs a redraw; clears the flag
void pro_app_test_reset(void);           // a fresh model; link down; nothing busy, open or requested
