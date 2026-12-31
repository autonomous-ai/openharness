// The app layer. pro_cable's callbacks (pro_app_api.h) become feeds into Pod (pod_glue.h), the touch task's
// contacts become Pod gestures, and the render task draws Pod's frame. The rules here are the ones the Pod build of
// the round dial's ui_habitat.c followed (docs/port-inventory.md; row ids R* and P* below name its entries).
//
// THREADS: three tasks meet here. The cable_link task (STACK_CABLE_LINK, 12 KB) calls the pro_app_* callbacks; the touch task
// calls pro_app_touch; the render task ticks, draws and paints. One recursive mutex guards the Pod object, the
// busy/question/machine tables and the dirty flag. Nothing that leaves the device is sent under it: effects and
// requests are queued while the mutex is held and sent by leave() after it is released.
#include "app/pro_app.h"

#include <assert.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "app/frame_stats.h"
#include "app/pro_touch.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/pro_recorder.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "display/touch_health.h"
#include "pod/pod_wake.h"
#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pro_app_api.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/config_store.h"
#include "sys/cpu_load.h"
#include "sys/fw_update.h"
#include "sys/last_words.h"
#include "sys/ram_telemetry.h"
#include "task_stacks.h"
#include "theme.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#ifndef ESP_PLATFORM
#define EXT_RAM_BSS_ATTR   // the host has no PSRAM
#endif

static const char *TAG = "pro";

#define HEARTBEAT_MS 60000u
#define FX_MAX 8                    // effects queued under the lock until leave()
#define SWEEP_RETRY_MS 1000         // a request that could not be sent
#define SWEEP_STALL_MS 3000         // a request nobody answered
#define CHIEF "@chief"              // the agent id of what the person says to Chief
#define CHIEF_PAUSE_MS 1050u        // a pause this long ends what the person says to Chief
#define CHIEF_HUSH_MS 450u          // one this long may: the computer begins on it, and drops that if they go on
#define CHIEF_LED_MS 2500u          // they began the talk and say nothing: what waits may be brought
#define CHIEF_ASKED_MS 10000u       // a tap that found him gone, or a hold, may be answered for so long; a tap before he was ever there waits for him
#define CHIEF_THINK_MS 60000u       // a think nobody answers ends the talk
#define CHIEF_DOUBT_MS 1000u        // a sound this old and still no voice is noise
#define CHIEF_WORDS_MS 4000u        // a word was made out, and for this long none, though a voice as near as theirs goes on: they are done
#define LINE_SETTLES_MS 3000u
#define LINE_TOLD_MS 1500u          // from a chief.ready to the green tiles, where there are any
#define LINE_NEWS_MS 10000u         // a green tile was pressed and its agent says nothing: it rests again
#define LINE_PAUSE_MS 2500u         // where the computer says when they are through, on a line always: where it is slow or says nothing the Pro waits so long
#define LINE_ROOM_MS 1500u          // where it is not known how loud they are: a voice of which no word is made out for so long is the room's
#define NEAR_TAIL_MS 300u           // within a word a near voice is not heard for so long
#define NEAR_WORD_MS 1500u          // … and its last word is made out so long after it at the most
#define NEAR_GONE_MS 6500u          // a voice as near as theirs is over for so long, and the computer does not hold it open: only the room goes on
#define LINE_WORD_MS 200u           // on a line no word of a recording is made out so soon after it began: it is the last one's
#define CHIEF_FIRST_WORD_MS 2500u   // from a voice to its first word made out: one that began at the very end has so long
#define CHIEF_WORD_MS 500u          // from a word to when the computer has made it out
#define CHIEF_NOISE_MS 300u         // and so is one that is over for as long
#define CHIEF_TURN_MS 100u          // from the end of a clip to the microphone, which would hear his last word in the room
#define CHIEF_TOLD_MS 20u           // … and from when the computer is told of it, which is up to 100 ms later: it hears of the end first
#define CHIEF_LATE_MS 5000u         // a microphone that cannot open for this long ends the talk
#define BEGIN_WAIT_MS 1000u         // the recorder still lets go of the voice before: a new one waits this long

// Pod's model, scenes and tables. All in PSRAM (R18): the tables as one room.
#include "pro_app_room.h"
static EXT_RAM_BSS_ATTR ht_scene_t s_scene[2];
static uint32_t s_alerted_h[POD_AGENTS_MAX];
static int s_mach_n;

static SemaphoreHandle_t s_lock;
static TaskHandle_t s_renderer;
static bool s_started, s_linked, s_dirty;
static bool s_session;   // a session is up: s_linked holds what the screen shows through a gap of up to 15 s without one

static pod_out_t s_fxq[FX_MAX];
static int s_fxn;
// One voice begins at a time. Under the lock: `on`, one is asked for and waits until the voice before it has let go;
// s_beginning, a pro_voice_begin is in flight. Until both are over no voice is no voice yet, not none: the tick's R11 leaves
// the recording alone.
static struct { bool on; uint32_t since; char agent[ID_MAX], to[ID_MAX]; } s_want;   // to: whose line of Live the words to Chief's Harness are on
static bool s_beginning;
static bool begin_pending(void) { return s_want.on || s_beginning; }
// Under the lock: the end of a voice is queued and pro_voice_end has not returned. The voice still reads as recording.
static bool s_end_pending;
static char s_begin_upload[24];   // the id the last begin records under, "" once it was dropped (settle; voice_begin_step and the result read it)
static char s_gone_upload[24];    // that of the last turn that went on a line
// Under the lock: pro_app_voice_result has closed the voice (or is about to) and has not applied the result yet. The
// voice closes without the lock (pro_voice.h), so a tick in that gap would see a recording with no voice behind it;
// its R11 leaves it to the result. Set and cleared only inside pro_app_voice_result and voice_reached, on the cable_link
// task alone.
static bool s_result_arriving;
// Under the lock: the agent the last voice that started records for, so its turn can stand in for a result the link lost.
static char s_voice_agent[ID_MAX];
static bool s_beepq;   // an alert landed and the last beep is old enough: beep once after the lock is released
static bool s_wakeq;   // an alert landed: light a dark glass after the lock is released
static bool s_beep_set;
static uint32_t s_beep_ms;   // when the last beep was queued (POD_BEEP_COALESCE_MS)

// The library sweep's request state. The walk itself is the glue's (pod_ui_sweep_*).
static int s_sweep_offset;        // the offset the running sweep asks for next
static uint32_t s_sweep_try_ms;   // last (re)request, so a busy link is retried once a second
static uint32_t s_lib_request;    // id of the latest player.library.get
static uint32_t s_lib_asked_ms;
static bool s_lib_pending;
static struct { bool on; int offset; uint32_t request; } s_libq;   // a request to send once the lock is released

static atomic_bool s_asleep, s_force_frame;
static atomic_bool s_updating, s_painted;   // a firmware image is being written (mirrors pod_ui_updating, readable without the lock); the first frame is out
static char s_ota_from[24], s_ota_to[24];   // the update screen's versions, set at its begin
static char s_updated[24];                  // "Updated to X": set by pro_app_note_update, shown (3 s) once the cable is up
// s_last_activity: the last touch, press or wake (pro_app_wake, the glass lit or not), or a recording or the update under way; the
// locked minute (pod_wake.h) counts from it. s_locked: the computer locked, its `sleep` come and no `wake`, session end or new
// session since (#5553).
static atomic_uint s_last_activity;
static atomic_bool s_locked;
// The `frames` line (frame_stats.h). s_touch_us, under the lock: the first touch that changed the scene since it was last
// drawn (0 none). The render task's own: the screen and that touch of the scene it drew last, and the window.
static int64_t s_touch_us;
static const char *s_shown = "other";
static frame_touch_t s_shown_touch;
static frame_stats_t s_frames;

static uint32_t ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

// ---- the lock, the dirty flag, the effect queue ---------------------------------------------------------

// The lock's minute (#5478): the longest wait for it and the longest outermost hold, timer reads only, no log under it.
// The depth and the hold's start are its holder's alone.
static meter_t s_lock_wait, s_lock_hold, s_scene_build;
static int s_lock_depth;
static int64_t s_lock_since;

void pro_app_lock(void)
{
    if (!s_lock) return;
    const int64_t asked = esp_timer_get_time();
    xSemaphoreTakeRecursive(s_lock, portMAX_DELAY);
    if (s_lock_depth++) return;   // a recursive take: already held, and timed from the outermost
    s_lock_since = esp_timer_get_time();
    meter_note(&s_lock_wait, s_lock_since - asked);
}

void pro_app_unlock(void)
{
    if (!s_lock) return;
    if (--s_lock_depth == 0) meter_note(&s_lock_hold, esp_timer_get_time() - s_lock_since);
    xSemaphoreGiveRecursive(s_lock);
}

// The lock, for all that looks into the room. False: there is none, or it is being taken back (pro_app_end), and nothing is locked.
#ifdef PRO_APP_ROOM
static bool s_closed = true;   // under the lock
static bool enter(void)
{
    pro_app_lock();
    if (!s_closed) return true;
    pro_app_unlock();
    return false;
}
#else
static bool enter(void) { pro_app_lock(); return true; }
#endif

// Mark the scene stale and wake the renderer (UH change()).
static void change(void)
{
    s_dirty = true;
    if (s_renderer) xTaskNotifyGive(s_renderer);
}

static void clip_drop(void);
static bool chief_awake(void);
static bool s_line_offered;   // the agent of a line had something to say in this turn, and got a no. The computer brings it again with the next recording

// After every change of the glue's: queue what it asks for leave(), end a clip nobody is to hear, and redraw what moved.
static void settle(void)
{
    const int from = s_fxn;
    s_fxn += pod_ui_take_outs(&s_pod, s_fxq + s_fxn, FX_MAX - s_fxn);
    for (int i = from; i < s_fxn; i++) {
        if (s_fxq[i].fx >= POD_FX_VOICE_BEGIN && s_fxq[i].fx <= POD_FX_VOICE_ABORT) s_line_offered = false;   // the computer knows of this one
        if (s_fxq[i].fx == POD_FX_VOICE_BEGIN) {
            // The recording's id, made before its voice.begin goes out (#5666): the cable still holds the last turn's id
            // until then, and that turn's late reply must not end this one (pro_app_voice_result).
            snprintf(s_begin_upload, sizeof s_begin_upload, "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
            s_want.on = true;
            s_want.since = ms();
            const bool line = s_fxq[i].row[0];
            snprintf(s_want.agent, sizeof s_want.agent, "%s", line ? CHIEF : s_fxq[i].agent);
            snprintf(s_want.to, sizeof s_want.to, "%s", line ? s_fxq[i].agent : "");
        } else if (s_fxq[i].fx == POD_FX_VOICE_NEXT) {   // the effect takes its id along: what comes after it may drop this one again
            memcpy(s_gone_upload, s_begin_upload, sizeof s_gone_upload);
            snprintf(s_begin_upload, sizeof s_begin_upload, "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
            snprintf(s_fxq[i].agent, sizeof s_fxq[i].agent, "%s", s_begin_upload);   // .row is too short for one
        } else if (s_fxq[i].fx == POD_FX_VOICE_ABORT || (s_fxq[i].fx == POD_FX_VOICE_END && s_want.on && !strcmp(s_want.agent, CHIEF))) {
            s_want.on = false;   // one that has not begun, and nobody was heard: there is nothing to end
            s_begin_upload[0] = 0;
        } else if (s_fxq[i].fx == POD_FX_VOICE_END) {
            s_end_pending = true;
            if (s_pod.model.chief.line[0]) memcpy(s_gone_upload, s_begin_upload, sizeof s_gone_upload);
        }
    }
    if (s_pod.cut) {
        s_pod.cut = false;
        clip_drop();
    }
    if (pod_ui_take_changed(&s_pod)) change();
}

static void voice_begin_step(void);
static void chief_control(const char *op, const char *what, bool line);
static void voice_next_effect(const char *upload);
static void voice_end_effect(void);
static void voice_abort(void);
static void voice_reached(void);
static void send_library(uint32_t request, int offset);

// An alert (the caller holds the lock): wake the glass, and beep unless one was queued in the last POD_BEEP_COALESCE_MS.
// Quiet over the update.
static void alert_locked(void)
{
    if (pod_ui_updating(&s_pod)) return;
    s_wakeq = true;
    // On Live a green tile chimes for what is for them (live-talk.md), and nothing else does.
    if (s_pod.model.chief.lines && s_pod.nav.screen == POD_LIVE && chief_awake()) return;
    const uint32_t now = ms();
    if (!s_beep_set || (int32_t)(now - s_beep_ms) >= POD_BEEP_COALESCE_MS) {
        s_beep_set = true;
        s_beep_ms = now;
        s_beepq = true;
    }
}

// False: a person's action the link was too busy to take (#5475), which leave() shows as "Not sent": an open or an app
// pick. Voice says its own failure.
// Not inlined into leave(): its effects' locals would sit in leave's frame, which every entry's caller carries (1 KB cap).
__attribute__((noinline)) static bool perform(const pod_out_t *o)
{
    switch (o->fx) {
    case POD_FX_AGENT_OPEN: return pro_cable_send_open(o->agent, o->row, false);   // agent.open, as the desktop's button (P3)
    case POD_FX_CHIEF: chief_control(o->row, o->agent, false); break;
    case POD_FX_LINE: chief_control(o->row, o->agent, true); break;
    case POD_FX_VOICE_BEGIN: voice_begin_step(); break;
    case POD_FX_VOICE_NEXT: voice_next_effect(o->agent); break;
    case POD_FX_VOICE_END: voice_end_effect(); break;
    case POD_FX_VOICE_ABORT: voice_abort(); break;
    case POD_FX_APP_PICK: case POD_FX_CLARIFY: case POD_FX_NEEDS_IGNORE: case POD_FX_NEEDS_PICK:   // the Max's
    case POD_FX_NONE: break;
    }
    return true;
}

// A note to an agent is recorded, or waits for its result: one at a time. What they said to Chief, still being made out,
// holds no recording back.
static bool note_out(void)
{
    if (begin_pending()) return strcmp(s_want.agent, CHIEF) != 0;
    return pro_voice_open() && strcmp(s_voice_agent, CHIEF);
}

// Release the lock, then do what the feeds asked for. Every entry that took the lock ends here.
static void leave(void)
{
    pod_out_t q[FX_MAX];
    const int n = s_fxn;
    memcpy(q, s_fxq, (size_t)n * sizeof q[0]);
    s_fxn = 0;
    const bool lib = s_libq.on;
    const int lib_offset = s_libq.offset;
    const uint32_t lib_request = s_libq.request;
    s_libq.on = false;
    const bool beep = s_beepq, wake = s_wakeq;
    s_beepq = s_wakeq = false;
    // Whether a voice is open (pod_ui_voice_out). Read at every entry's end, so the voice's own
    // begin, result, abort and link drop tell it at once, and a close pro_voice made alone (its 65 s wait) by the tick's.
    if (pod_ui_voice_out(&s_pod, note_out())) change();
    pro_app_unlock();
    bool sent = true;
    for (int i = 0; i < n; i++) sent &= perform(&q[i]);
    if (!sent) pro_app_notice("Not sent");   // never a person's action lost quietly (#5475)
    if (wake) pro_app_wake(PRO_WAKE_ALERT);   // an alert: light a dark glass
    // And chime, unless muted, or while this boot runs a new image not confirmed yet: the first beep after an update
    // once hung the V3 Pro until the LP watchdog reset it, which rolled the image back (#4851).
    if (beep && !pro_settings_muted() && !atomic_load(&s_updating) && !fw_update_unconfirmed()) audio_beep();
    if (lib) send_library(lib_request, lib_offset);
}

// ---- text helpers (verbatim from the round dial's ui_habitat.c) -----------------------------------------

// Copy at most cap-1 bytes, never splitting a UTF-8 character.
static void copy_cut(char *dst, size_t cap, const char *src)
{
    if (!cap) return;
    size_t n = src ? strnlen(src, cap) : 0;
    if (n >= cap) {
        n = cap - 1;
        while (n > 0 && ((unsigned char)src[n] & 0xC0) == 0x80) n--;
    }
    if (n) memcpy(dst, src, n);
    dst[n] = 0;
}

// ---- Chief (docs/chief.md) --------------------------------------------------------------------------------

// Chief's one clip, from its chief.say to its end. The cable's reader adds bytes to it, also while the speaker plays it; the
// buffer is the speaker's until audio_speaking() clears. READY: enough is in hand to begin. OVER: the computer was told.
// `at` is atomic for the reader's look at every tick; the rest is under the lock. `total` is 0 until the last frame says it.
enum { CLIP_NONE, CLIP_COMING, CLIP_READY, CLIP_PLAYING, CLIP_ENDED, CLIP_OVER };
// He begins with this much in hand: half a second, as a frame that lost some of it on the wire is there again within a quarter, and
// one was often lost just as the speaker began (2026-12-29: 27 of 73 clips stood still for 0.7 s). Or with half of it, where the
// voice comes no faster than that.
#define CLIP_START_BYTES 16000
#define CLIP_LEAST_BYTES 8000
#define CLIP_SLOW_MS 100u
#define CLIP_COMES_MS 5000u    // a line whose time is up waits so long for more of a clip that has not begun
static struct { uint32_t id, held, total, came_ms; char about[DEC_ID_MAX], to[ID_MAX]; bool ends, cut, ok; } s_clip;
static atomic_int s_clip_at;
static struct { uint32_t id; bool ok; const char *over; } s_untold;   // a clip whose end the next one overtook
static const char *s_over;   // the talk is over by this, which the computer hears once it knows what came of the clip
static const char *s_line_over;   // ... a line, once it has the end of its last recording, which the sender still sends

static uint32_t stamp(void) { const uint32_t now = ms(); return now ? now : 1; }   // 0 is "never" in the model's times

// Chief can be heard: a session with it is up, and the glass is lit and not an update's.
static bool glass_awake(void) { return s_linked && !s_pod.ota && !pro_app_asleep() && !atomic_load(&s_locked); }
static bool chief_awake(void) { return s_pod.model.chief.ready && glass_awake(); }

// Words of the talk, to Chief or on a line of Live.
static bool to_chief(void) { return s_pod.model.chief.recording && !s_pod.model.chief.direct[0]; }
static bool on_line(void) { return s_pod.model.chief.talk && s_pod.model.chief.line[0]; }
// An agent can speak to them here: they are on Live, and it has a tile to be seen on.
static bool has_line(const char *id) { return s_pod.nav.screen == POD_LIVE && pod_has_tile(&s_pod.model, id); }
static bool to_agent(void) { return s_pod.model.chief.recording && s_pod.model.chief.direct[0]; }

// They are saying something to Chief: he does not speak over it. An open microphone that has heard nobody gives way.
static bool talking(void) { return to_chief() && s_pod.model.chief.heard_at; }
// They are saying something to the agent of a line, where the microphone stays open while they wait for it, in an office as well: a word of a voice as near as theirs was made out,
// or such a voice may become one. The words of others keep no agent from speaking. While it is not known how loud they are, any word may be theirs.
static bool their_turn(void)
{
    const struct pod_chief *c = &s_pod.model.chief;
    if (!to_chief()) return false;
    if (c->theirs) return c->near_at && (c->word_at || ms() - c->near_at < NEAR_WORD_MS);
    return c->word_at || (c->heard_at && !c->room && ms() - c->heard_at < LINE_ROOM_MS);
}
// Somebody farther off speaks, or music does: a voice as near as theirs was in this recording, and is over for a while.
static bool others(void)
{
    const struct pod_chief *c = &s_pod.model.chief;
    return c->theirs && c->near_at && ms() - c->near_at >= NEAR_TAIL_MS;
}
// What they were saying is over for so long that a voice from here on is another matter. While they think in the middle of a sentence the computer holds it, for 14 s at the most.
static bool gone(const struct pod_chief *c, uint32_t now) { return now - c->near_at >= NEAR_GONE_MS && !(c->held_at && now - c->held_at < LINE_PAUSE_MS); }
static bool first(const char *line) { return line[0] ? their_turn() : talking(); }   // their words go first
// A sound just began at the open microphone: a knock, or their first word. It is known within a second.
static bool doubt(uint32_t now)
{
    const struct pod_chief *c = &s_pod.model.chief;
    return to_chief() && !c->heard_at && c->first_sound && now - c->first_sound < CHIEF_DOUBT_MS;
}

// A clip of this agent's is there and about to begin, or its bytes are on their way.
static bool clip_comes(const char *to)
{
    const int at = atomic_load(&s_clip_at);
    return !s_clip.cut && !strcmp(s_clip.to, to) && (at == CLIP_READY || (at == CLIP_COMING && ms() - s_clip.came_ms < CLIP_COMES_MS));
}

// Nobody is to hear the clip any more: what is still to come of it is refused. One that began, or could, ends as not played.
static void clip_drop(void)
{
    audio_silence();
    const int at = atomic_load(&s_clip_at);
    if (at == CLIP_ENDED || at == CLIP_OVER) return;   // it was heard
    if (at == CLIP_COMING || (at == CLIP_READY && s_clip.to[0])) atomic_store(&s_clip_at, CLIP_NONE);   // of an agent on its line nothing was heard: it is no cut
    s_clip.cut = true;
}

// Under the lock: the clip is over. The cable's reader tells the computer at its next tick. The microphone opens, unless he
// said goodbye, or a touch has already decided what comes next.
static void clip_end(bool played)
{
    struct pod_chief *c = &s_pod.model.chief;
    s_clip.ok = played && !s_clip.cut;
    pod_ui_spoke(&s_pod);
    atomic_store(&s_clip_at, CLIP_ENDED);
    if (!s_clip.cut && c->talk && !to_chief()) {   // an open microphone goes on as it is
        if (s_clip.ends) {
            pod_ui_talk_over(&s_pod, NULL);
            s_over = "end";
        } else {
            pod_ui_turn_over(&s_pod, true, stamp());
            c->listen_at += CHIEF_TURN_MS;
        }
    }
    settle();
    change();
}

static void clip_forget(void)
{
    audio_silence();
    memset(&s_clip, 0, sizeof s_clip);
    s_untold.id = 0;
    atomic_store(&s_clip_at, CLIP_NONE);
}

// Chief has just come: what he knows of the agents follows at once, and the tiles of a Live on the glass still take their places by it.
static uint32_t s_came_ms;
static bool settles(void) { return ms() - s_came_ms < LINE_SETTLES_MS; }
static uint32_t s_news_by;   // the green tiles of before are told again until then, or none is green any more; 0 they are as told

void pro_app_chief_ready(bool lines, bool overs)
{
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    if (!c->ready && s_linked) {
        s_came_ms = ms();
        if (atomic_load(&s_clip_at) == CLIP_OVER) clip_forget();   // this Chief counts its clips from the start again
        c->ready = true;
        change();
    }
    c->lines = c->ready && lines;
    c->overs = overs;
    s_news_by = ms() + LINE_TOLD_MS;
    if (!s_news_by) s_news_by = 1;
    pod_ui_tell_screen(&s_pod);
    settle();
    leave();
}

static void decisions_none(void) { decisions_set(&s_pod.model.decisions, NULL, 0); }
static void news_none(void) { s_pod.model.news_count = 0; }

void pro_app_chief_gone(void)
{
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    bool words = false;
    c->gone = true;
    pod_ui_talk_over(&s_pod, NULL);   // also the one sentence that says why he is not there: nobody is left for the rest of it
    if (c->ready) {
        c->ready = false;   // the decisions still wait: they stay as they are until he is back
        news_none();   // what is news is his to say, and nobody would take the green away
        c->gone_at = stamp();
        // Words on their way have nobody to hear them. A note to an agent goes on.
        words = !strcmp(s_voice_agent, CHIEF) && pro_voice_waiting() && !begin_pending();
    }
    settle();
    change();
    leave();
    if (words) voice_abort();
}

// The talk goes on at another Pro of theirs.
void pro_app_chief_over(void)
{
    if (!enter()) return;
    pod_ui_talk_over(&s_pod, NULL);
    settle();
    s_over = s_untold.over = s_line_over = NULL;   // also of one that ended by itself just now: the computer knows
    leave();
}

// DECISIONS, in pages. The last one makes the list; one that does not follow the one before it ends that list.
static int s_list_held, s_list_whole;
void pro_app_chief_list(int total, int at, const decision_t *rows, int n, const char *mode)
{
    if (!enter()) return;
    if (at == 0) { s_list_held = 0; s_list_whole = total; }
    if (at != s_list_held || total != s_list_whole || n < 0 || at + n > total || total > DEC_MAX) {
        s_list_held = -1;
        pro_app_unlock();
        return;
    }
    memcpy(&s_decisions[at], rows, (size_t)n * sizeof *rows);
    s_list_held += n;
    if (s_list_held == total) {
        if (s_pod.model.chief.ready) {
            decisions_set(&s_pod.model.decisions, s_decisions, total);
            decisions_mode(&s_pod.model.decisions, mode, ms());
        }
        change();
    }
    pro_app_unlock();
}

void pro_app_chief_keys(const char *const ids[], int n)
{
    if (!enter()) return;
    bool changed = false;
    for (int i = 0; i < POD_FAMILIAR_MAX; i++) {
        const char *id = i < n ? ids[i] : "";
        if (strcmp(s_pod.model.familiar[i], id)) {
            copy_cut(s_pod.model.familiar[i], ID_MAX, id);
            changed = true;
        }
    }
    // Follow new prompts at the top, without moving a target under a finger or a voice note.
    const struct pod_chief *c = &s_pod.model.chief;
    if (changed && s_pod.nav.screen == POD_LIVE && (!c->lines || settles()) && !s_pod.down && !to_agent() && !on_line() && !c->sent_until && pod_ui_at_top(&s_pod)) {
        pod_live_arrange(&s_pod.model);
        change();
    }
    pro_app_unlock();
}

// The green tiles. That one turns green makes no sound.
void pro_app_chief_news(const char *const ids[], int n)
{
    if (!enter()) return;
    const struct pod_chief *c = &s_pod.model.chief;
    pod_model_news(&s_pod.model, ids, n);
    s_news_by = 0;
    if (s_pod.nav.screen == POD_LIVE && settles() && !s_pod.down && !c->talk && !c->recording) pod_ui_live_enter(&s_pod);
    change();
    leave();
}

// Chief's answer proves its words reached it, when their own voice.transcript was lost (as #5173 for an agent's turn).
static void chief_has_words(void)
{
    if (!enter()) return;
    const bool chief = !strcmp(s_voice_agent, CHIEF);
    pro_app_unlock();
    if (chief && pro_voice_waiting()) pro_voice_close();
}

void pro_app_chief_say(uint32_t id, bool answer, const char *about, bool ends, const char *to)
{
    if (answer) chief_has_words();
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    // One that they cut is over, also while the speaker still lets go of it: what a touch asked for comes as soon as that.
    if (s_clip.cut && (atomic_load(&s_clip_at) == CLIP_READY || atomic_load(&s_clip_at) == CLIP_PLAYING)) clip_end(false);
    const int at = atomic_load(&s_clip_at);
    const bool again = id == s_clip.id && at != CLIP_NONE;
    // What a touch asked for is said though he is gone, and under that very finger. One clip, and no talk.
    const bool line = to[0], asked = ends && !line && c->asked_at && ms() - c->asked_at < CHIEF_ASKED_MS;
    const bool theirs = !c->talk || !strcmp(c->line, to);   // while they are on a line nobody else speaks
    // An agent speaks on its own line, and never else: while they say nothing, whatever it answers. Chief says the words a thinking light waits for, or goes on in the talk before they
    // say anything, or begins one, which he never does over the person: not while they talk, record or touch.
    const bool wanted = line ? on_line() && theirs && has_line(to) && !their_turn() : theirs && (c->thinking ? answer : !answer && !talking() &&
        (c->talk || (!c->recording && (asked || (!s_pod.down && !pro_voice_open() && !begin_pending())))));
    const bool take = wanted && at != CLIP_READY && at != CLIP_PLAYING && (asked ? glass_awake() : chief_awake());
    if (again) {
        s_clip.ends = ends;   // known with its last sentence. A clip that is over stays over.
    } else if (take) {
        if (at == CLIP_ENDED) {
            s_untold.id = s_clip.id;
            s_untold.ok = s_clip.ok;
            s_untold.over = s_over;
            s_over = NULL;
        }
        if (asked) c->asked_at = 0;
        s_clip.id = id;
        s_clip.held = s_clip.total = 0;
        s_clip.came_ms = ms();
        s_clip.ends = ends;
        s_clip.cut = s_clip.ok = false;
        copy_cut(s_clip.about, sizeof s_clip.about, about);
        copy_cut(s_clip.to, sizeof s_clip.to, to);
        atomic_store(&s_clip_at, CLIP_COMING);
        if (c->thinking) c->thinks_from = ms();   // its bytes have a minute of their own
        if (s_renderer) xTaskNotifyGive(s_renderer);   // whose ticks look after it (pro_app_next_wake_ms)
    } else if (c->thinking && answer && theirs) {   // no other answer comes
        pod_ui_turn_over(&s_pod, true, ms());
        settle();
        change();
    }
    if (line && on_line() && theirs && their_turn()) s_line_offered = true;
    leave();
    if (!take && !again) ESP_LOGI(TAG, "chief: clip %lu not taken", (unsigned long)id);
}

int pro_app_chief_audio(uint32_t id, uint32_t offset, uint32_t total, const uint8_t *pcm, unsigned bytes)
{
    // Only the last frame has the total, and it may have no sound with it.
    if (!id || ((bytes | total | offset) & 1) || offset > sizeof s_clip_pcm || bytes > sizeof s_clip_pcm - offset ||
        (total ? total != offset + bytes : !bytes)) return -1;
    if (!enter()) return -1;
    int holds = -1;
    // They began meanwhile, or opened a note when no talk was on.
    if ((first(s_clip.to) || (to_agent() && !s_pod.model.chief.talk)) && atomic_load(&s_clip_at) == CLIP_COMING) {
        atomic_store(&s_clip_at, CLIP_NONE);
        s_line_offered = on_line();
    }
    const int at = atomic_load(&s_clip_at);
    // Of a clip that is over, cut or run dry, nothing more is wanted.
    if (id == s_clip.id && at != CLIP_NONE && !s_clip.cut && (at <= CLIP_PLAYING || s_clip.ok)) {
        // The next bytes are kept. For any others (sent twice, or after a lost frame) the answer says where to go on, as
        // it does while the clip before this one still leaves the speaker, whose buffer this is.
        if (at <= CLIP_PLAYING && !s_clip.total && offset == s_clip.held && (at == CLIP_PLAYING || !audio_speaking())) {
            memcpy((uint8_t *)s_clip_pcm + offset, pcm, bytes);
            s_clip.held += bytes;
            s_clip.total = total;
            s_clip.came_ms = ms();
            if (at == CLIP_PLAYING) audio_speak_more(s_clip.held / 2, total != 0);
            else if (total || s_clip.held >= CLIP_START_BYTES) atomic_store(&s_clip_at, CLIP_READY);
        }
        holds = (int)s_clip.held;
    }
    pro_app_unlock();
    return holds;
}

uint32_t pro_app_chief_played(bool *ok, const char **over)
{
    *over = NULL;
    if (!enter()) return 0;
    const uint32_t untold = s_untold.id;
    if (untold) {
        *ok = s_untold.ok;
        *over = s_untold.over;
        s_untold.id = 0;
    } else if (s_line_over && !pro_rec_active()) {
        *over = s_line_over;
        s_line_over = NULL;
    }
    pro_app_unlock();
    if (untold || *over) return untold;
    const int seen = atomic_load(&s_clip_at);
    // A clip that could begin waits for a chime to end, for the clip before it to leave the speaker, and after a start until the supply stands still.
    if (seen != CLIP_ENDED && !(seen == CLIP_READY && !audio_speaking() && !audio_beep_active() && audio_speech_ready())) return 0;
    if (!enter()) return 0;
    struct pod_chief *c = &s_pod.model.chief;
    uint32_t id = 0;
    if (atomic_load(&s_clip_at) == CLIP_READY) {
        // A sound that may be their first word, or a note that has only just gone: he begins after it.
        if (!s_clip.cut && (doubt(ms()) || (!c->talk && c->sent_until && (int32_t)(c->sent_until - ms()) > POD_TILE_SENT_MS - POD_TILE_SEEN_MS))) {
            leave();
            return 0;
        }
        if (!s_clip.cut && !first(s_clip.to)) {
            pod_ui_gives_way(&s_pod, ms());   // it comes before their words, and its end opens the microphone again
            settle();
            const bool note = to_agent() || (pro_voice_open() && strcmp(s_voice_agent, CHIEF));   // it goes first
            if (note || pro_rec_recording() || begin_pending()) {
                leave();
                return 0;
            }
        }
        const bool gone = s_clip.to[0] && !has_line(s_clip.to);   // they left Live before it began
        if (!s_clip.cut && !first(s_clip.to) && !gone && audio_speak(s_clip_pcm, s_clip.held / 2, s_clip.total != 0)) {
            if (!c->talk) {   // Chief begins one
                c->line[0] = 0;
                pod_ui_to_light(&s_pod, ms());
            }
            c->thinking = c->led = c->fresh = false;
            c->shut_by = NULL;
            c->early_at = 0;   // it is answered
            c->speaking = c->talk = true;
            c->listen_at = 0;
            decisions_light(&s_pod.model.decisions, s_clip.about);
            atomic_store(&s_clip_at, CLIP_PLAYING);
            change();
        } else {
            clip_end(false);
        }
    }
    if (atomic_load(&s_clip_at) == CLIP_ENDED) {
        atomic_store(&s_clip_at, CLIP_OVER);
        if (c->listen_at && (int32_t)(ms() + CHIEF_TOLD_MS - c->listen_at) > 0) c->listen_at = ms() + CHIEF_TOLD_MS;
        *ok = s_clip.ok;
        *over = s_over;
        s_over = NULL;
        id = s_clip.id;
    }
    leave();
    return id;
}

void pro_app_chief_end(const char *to, bool renews)
{
    if (!to[0]) chief_has_words();
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    if (to[0] ? !on_line() || strcmp(c->line, to) : on_line()) {
        // Of a line that is over, or of the talk with Chief before this one.
    } else if (c->thinking) {
        clip_drop();
        // Only words that were made out begin the twenty seconds anew: in a full office every recording has a voice in it. A green one that has nothing new after
        // all listens.
        if (!to[0] && renews && c->word_at && c->level) c->theirs = c->level;
        pod_ui_turn_over(&s_pod, to[0] || (renews && c->word_at), ms());
        settle();
        change();
    } else if (to[0]) {
        pod_ui_turn_was(&s_pod, renews);
    }
    leave();
}

void pro_app_wall(uint32_t epoch_s)
{
    if (!enter()) return;
    pod_model_wall(&s_pod.model, epoch_s, ms());
    settle();
    leave();
}

void pro_app_chief_heard(bool over, bool hold)
{
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    if ((over || hold) && !(to_chief() && c->word_at)) {
        // One that comes late finds the next recording, in which there was no word yet.
    } else if (over) {
        pod_ui_said(&s_pod, ms());
        settle();
    } else if (to_chief() && !begin_pending() && !(on_line() && ms() - c->started < LINE_WORD_MS)) {   // one of the recording before is none of this one's
        const bool far = !hold && c->theirs && c->near_at && ms() - c->near_at >= NEAR_WORD_MS;   // somebody farther off goes on, and they do not
        if (!hold && !far) pro_rec_word();   // in a pause the voice beside them is not theirs
        if (!c->heard_at) c->heard_at = stamp();
        // Each says that they still speak, for a voice too low for the Pro's own ear: the word is half a second old by now, or as old
        // as what the ear heard last of that voice. The first tells whose voice it is: what the ear took for one before may have been
        // the room.
        const uint32_t since = pro_rec_since();
        uint32_t said = ms() - (since < CHIEF_WORD_MS ? since : CHIEF_WORD_MS);
        if (!hold && c->theirs && c->near_at && (int32_t)(said - c->near_at) > 0) said = c->near_at;   // no later than the near voice: after that it is the others'
        if (!c->word_at || !c->last_sound || (int32_t)(said - c->last_sound) > 0) c->last_sound = said;
        c->word_at = stamp();
        if (hold) c->held_at = c->word_at;
        c->led = false;
        if (!c->first_sound) c->first_sound = c->last_sound;
    }
    leave();
}

void pro_app_chief_sent(const char *decision, const char *to)
{
    if (to[0]) return;   // on a line of Live nothing says so: the figure works when its agent does
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    decisions_green(&s_pod.model.decisions, decision, ms());
    // Never over the large light's open microphone: the green would hide it, and read as the words being said right now.
    if (chief_awake() && !(s_pod.nav.screen == POD_LIGHT && to_chief())) c->sent_at = stamp();
    change();
    pro_app_unlock();
}

void pro_app_chief_volume(int percent) { audio_speech_volume((unsigned)percent); }

void pro_app_chief_disconnect(bool restarted)
{
    // The board survives a short unplug. Recordings and delayed taps belong to the session that opened them, even when
    // the same computer returns: it says itself that it was cut off. A Harness that started again knows of no talk, and a tap
    // while it was away was to nobody: the next Chief has it.
    if (!enter()) return;
    struct pod_chief *c = &s_pod.model.chief;
    // A capped Live note can still be waiting for its receipt after the tile closed.
    const bool upload = c->recording || begin_pending() || pro_voice_open();
    if (upload) s_begin_upload[0] = 0;
    s_want.on = false;
    s_session = false;
    clip_forget();
    *c = (struct pod_chief){.theirs = c->theirs, .early_at = restarted ? c->early_at : 0};
    s_over = s_line_over = NULL;
    decisions_none();
    news_none();
    decisions_light(&s_pod.model.decisions, "");
    memset(s_pod.model.familiar, 0, sizeof s_pod.model.familiar);
    pod_ui_touch_cancel(&s_pod);
    change();
    pro_app_unlock();
    if (upload) pro_voice_link_lost();
}

// What the touch or the clock tells the computer, sent after the lock. line: `what` is the agent whose line of Live it is about.
static void chief_control(const char *op, const char *what, bool line)
{
    if (!strcmp(op, "next") || !strcmp(op, "talk")) {   // the last talk ended just now: told after this, that would end the new one
        if (!enter()) return;
        s_over = s_untold.over = s_line_over = NULL;
        pro_app_unlock();
    } else if (!strcmp(op, "over")) {
        if (!enter()) return;
        const int at = atomic_load(&s_clip_at);
        const char *by = !strcmp(what, "tap") ? "tap" : "silence";
        bool told = !s_untold.id && (at == CLIP_NONE || at == CLIP_COMING || at == CLIP_OVER);
        if (s_untold.id) s_untold.over = by;   // chief.played goes first
        else if (!told) s_over = by;
        else if (s_pod.model.chief.line[0] && pro_rec_active()) {   // and so does what they said last
            s_line_over = by;
            told = false;
        }
        pro_app_unlock();
        if (!told) return;
    }
    if (line ? pro_cable_line(op, what) : pro_cable_chief(op, what)) return;
    ESP_LOGW(TAG, "chief: %s not sent", op);
    if (strcmp(op, "next")) return;
    if (!enter()) return;   // no answer comes
    pod_ui_talk_over(&s_pod, "silence");
    settle();
    leave();
}

static void show_updated(void);

// ---- the link -------------------------------------------------------------------------------------------

void pro_app_link(bool up, const char *machine)
{
    (void)machine;
    if (!up) pro_voice_link_lost();   // the cable is dead: end the recording without telling the daemon (P7)
    if (!enter()) return;
    if (!up) {
        // A drop clears everything the daemon told us: no busy agent outlives its link (owner decision 1), a sweep
        // is abandoned and the next link starts it again from offset 0.
        s_linked = s_session = false;
        clip_forget();
        s_pod.model.chief = (struct pod_chief){.theirs = s_pod.model.chief.theirs};
        s_over = NULL;
        decisions_none();
        news_none();
        memset(s_pod.model.familiar, 0, sizeof s_pod.model.familiar);
        // Nobody will send the unlock's `wake`: the Pro forgets the lock, and a glass lit again stays lit (#5553).
        atomic_store(&s_locked, false);
        memset(s_busy, 0, sizeof s_busy);
        memset(s_quest, 0, sizeof s_quest);
        s_mach_n = 0;
        s_lib_pending = false;
        s_sweep_offset = 0;
        s_libq.on = false;
        pod_ui_link(&s_pod, false);
        settle();
    } else {
        const bool was = s_linked;
        s_linked = s_session = true;
        // A session starts (#5553): the lock was the last session's word; the daemon says `sleep` again after the
        // welcome if this computer is locked.
        atomic_store(&s_locked, false);
        s_lib_pending = false;
        s_sweep_offset = 0;
        // Another computer on a live link: the last one's apps are not its, and an older daemon there sends none to replace
        // them. Its welcome said apps.switch just before this; the agents.end it is asked for says the view. Through the glue,
        // so a pick waiting for the last computer's ring ends here.
        if (was) pod_ui_apps(&s_pod, NULL, 0, "", ms());
        pod_ui_link(&s_pod, true);
        // Another computer: look the library up again, from a fresh walk. The last computer's half-walked one would keep
        // its page marks (its agents past this one's first page) and hold the request back for the 1 s retry.
        if (was) {
            pod_ui_sweep_abort(&s_pod);
            s_pod.sweep.restart = true;
        }
        settle();
        if (s_updated[0]) show_updated();   // the first screen the new image shows with a cable (owner, 2026-10-11): "Updated to X.Y.Z", 3 s
    }
    change();
    leave();
}

// The unplug took the request in flight and pro_cable drops the page the daemon sends unasked, so a turn that ended
// while unplugged would show only at the next sweep, up to POD_SWEEP_MS later. A half-walked sweep starts over: its
// next page was never answered.
void pro_app_relink(void)
{
    if (!enter()) return;
    s_session = true;
    atomic_store(&s_locked, false);   // a session starts: the lock was the last one's word, as pro_app_link's (#5553)
    s_lib_pending = false;
    s_sweep_offset = 0;
    pod_ui_sweep_abort(&s_pod);
    s_pod.sweep.restart = true;
    pro_app_unlock();
}

void pro_app_link_hint(pod_link_hint_t hint) { (void)hint; }   // the light is off with no session, whatever is missing

// ---- roster, tabs, library ------------------------------------------------------------------------------

void pro_app_agents(const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open)
{
    if (!enter()) return;
    pod_model_clock(&s_pod.model, ms());   // a pick's wait is timed on this clock, which otherwise stands still while the glass sleeps
    int m = 0;
    memset(s_info, 0, sizeof s_info);
    for (int i = 0; i < n && m < POD_AGENTS_MAX; i++) {
        const pro_agent_row_t *r = &rows[i];
        if (!pod_id_ok(r->id)) continue;
        bool dup = false;
        for (int k = 0; k < m; k++)
            if (!strcmp(s_rows[k].id, r->id)) dup = true;
        if (dup) continue;
        s_rows[m] = (pod_roster_row_t){r->id, r->name && r->name[0] ? r->name : r->id, r->engine ? r->engine : "",
                                       r->machine ? r->machine : "", r->host, r->caps_off};
        copy_cut(s_info[m].id, ID_MAX, r->id);
        // An oversize machine id is no id (UH 5579-5740): the agent then has no machine to gate on.
        if (r->machine_id && strnlen(r->machine_id, ID_MAX) < ID_MAX) copy_cut(s_info[m].machine_id, ID_MAX, r->machine_id);
        m++;
    }
    pod_model_view(&s_pod.model, machine_view, tab_open);
    pod_ui_roster(&s_pod, s_rows, m);
    settle();
    leave();
}

void pro_app_swarms(const cable_swarm_t *items, int n, const cable_swarm_members_t *members, const char *selected,
                    const cable_tile_t *tiles, int tile_n)
{
    if (!enter()) return;
    pod_model_clock(&s_pod.model, ms());   // the focus echo window is measured on this clock, which otherwise stands still while the glass sleeps
    pod_ui_swarms(&s_pod, items, n, members, selected, tiles, tile_n);
    settle();   // every frame, changed or not (P12)
    leave();
}

// Through the glue, which syncs the nav: a picked app's room opens on the frame that shows its ring. The model bumps its
// revision only on a change, so settle redraws only then: the same list again costs nothing.
void pro_app_apps(const cable_app_t *rows, int n, const char *shown)
{
    if (!enter()) return;
    pod_ui_apps(&s_pod, rows, n, shown, ms());
    settle();
    leave();
}

void pro_app_apps_switch(bool on)
{
    if (!enter()) return;
    pod_ui_apps_switch(&s_pod, on);
    settle();
    leave();
}

_Static_assert(sizeof(pro_library_row_t) == sizeof(pod_library_row_t) &&
               offsetof(pro_library_row_t, id) == offsetof(pod_library_row_t, id) &&
               offsetof(pro_library_row_t, name) == offsetof(pod_library_row_t, name) &&
               offsetof(pro_library_row_t, engine) == offsetof(pod_library_row_t, engine) &&
               offsetof(pro_library_row_t, machine) == offsetof(pod_library_row_t, machine) &&
               offsetof(pro_library_row_t, status) == offsetof(pod_library_row_t, status) &&
               offsetof(pro_library_row_t, age_s) == offsetof(pod_library_row_t, age_s) &&
               offsetof(pro_library_row_t, app) == offsetof(pod_library_row_t, app) &&
               offsetof(pro_library_row_t, caps_off) == offsetof(pod_library_row_t, caps_off),
               "pro_library_row_t must be pod_library_row_t");

// Queue a player.library.get for after the lock. The id is taken and `pending` set BEFORE it is sent, so a fast
// reply cannot be undone by a late write (a failed send clears it again in send_library).
static void queue_library(int offset, uint32_t now)
{
    s_libq.on = true;
    s_libq.offset = offset;
    s_libq.request = ++s_lib_request;
    s_lib_pending = true;
    s_lib_asked_ms = now;
}

static void send_library(uint32_t request, int offset)
{
    if (pro_cable_request_library(offset, request)) return;
    if (!enter()) return;
    if (s_lib_request == request) s_lib_pending = false;   // retried on the next tick
    pro_app_unlock();
}

void pro_app_library(const pro_library_row_t *rows, int count, int offset, int total)
{
    if (!enter()) return;
    s_lib_pending = false;
    const pod_library_row_t *lib = (const pod_library_row_t *)rows;
    const uint32_t now = ms();
    // pro_cable delivers only the reply to the latest request, so a page that arrives while a sweep runs is its page.
    if (s_linked && pod_ui_sweeping(&s_pod)) {
        const int next = pod_ui_library_page(&s_pod, lib, count, offset, total, now);
        s_sweep_offset = next < 0 ? 0 : next;
        if (next >= 0) {
            s_sweep_try_ms = now;
            queue_library(next, now);
        }
    } else {
        pod_ui_library_rows(&s_pod, lib, count, now);   // a page someone else asked for: status and roster only
    }
    // A row the model now holds as out of its turn ends the turn here too: its turn.done may have been lost while
    // unplugged inside the relink's hold, which keeps s_busy, and the next turn.started must start a new clock (R1).
    for (int i = 0; i < count; i++) {
        const pod_agent_t *pa = pod_id_ok(lib[i].id) ? pod_model_find(&s_pod.model, lib[i].id) : NULL;
        if (pa && pa->state != POD_WORKING && pa->state != POD_ASKING) pod_id_set_remove(s_busy, lib[i].id);
    }
    settle();
    leave();
}

void pro_app_context(const char *id, const char *machine, const char *project, const char *branch, const char *engine)
{
    (void)id; (void)machine; (void)project; (void)branch; (void)engine;   // owner decision 4: nothing shows it yet
}

void pro_app_machines(const cable_machine_t *rows, int count, const char *selected)
{
    (void)selected;
    if (!enter()) return;
    s_mach_n = 0;
    for (int i = 0; i < count && i < CABLE_MAX_MACHINES; i++) s_mach[s_mach_n++] = rows[i];
    pro_app_unlock();
}

// ---- turns, recaps, questions, focus --------------------------------------------------------------------

static int model_elapsed(const char *id)
{
    const pod_agent_t *pa = pod_model_find(&s_pod.model, id);
    return pa ? (int)pa->elapsed_s : 0;
}

// The footer word, if the text is one: its own field, keeping the model's clock (R2).
static void feed_verb(const char *id, const char *text, uint32_t now)
{
    char word[PRO_VERB_BYTES];
    if (!text || !text[0] || pod_generic_label(text)) return;
    pod_activity_text(word, sizeof word, text);
    if (word[0]) { pod_ui_turn(&s_pod, id, "verb", word, model_elapsed(id), now); settle(); }
}

// True: a new turn of the agent a sent voice waits on, so its words reached it (#5173).
static bool turn_locked(const char *id, const char *kind, const char *text, int elapsed_s)
{
    const uint32_t now = ms();
    if (!pod_model_holds(&s_pod.model, id)) return false;   // an agent Pod does not hold: ignored (owner decision 5)
    if (!strcmp(kind, "started")) {
        if (!s_linked) return false;
        // R1: only a NEW turn starts the clock; a heartbeat refreshes the word it carries.
        const bool new_turn = pod_id_set_find(s_busy, id) < 0;
        if (!pod_id_set_add(&s_pod.model, s_busy, id)) return false;
        // Without needs, only the daemon's close or a link drop ends a question. With needs on, a turn.started forgets
        // its request, as it always has (needs on keeps its rules, 2026-12-06).
        if (s_pod.model.needs_on) pod_id_set_remove(s_quest, id);
        if (new_turn) {
            pod_ui_turn(&s_pod, id, "started", "", 0, now);
            settle();
        }
        feed_verb(id, text, now);
        // A turn already running at the send, or one that began while recording, is not the words arriving.
        return new_turn && pro_voice_waiting() && !strcmp(s_voice_agent, id);
    } else if (!strcmp(kind, "verb")) {
        if (pod_id_set_find(s_busy, id) >= 0) feed_verb(id, text, now);   // a late read never revives an idle pane
    } else if (!strcmp(kind, "activity")) {
        if (pod_id_set_find(s_busy, id) < 0) return false;
        const bool has_text = text && text[0];
        const bool has_elapsed = elapsed_s >= 0 && elapsed_s <= 2592000;
        if (!has_text && !has_elapsed) return false;
        char clean[PRO_ACTION_BYTES];
        pod_recap_preview(clean, sizeof clean, has_text ? text : "", true);
        // The sentence only; an absent one blanks nothing and an absent elapsed keeps the model's (R3).
        pod_ui_turn(&s_pod, id, "activity", clean, has_elapsed ? elapsed_s : model_elapsed(id), now);
        settle();
    } else if (!strcmp(kind, "step")) {
        // R4: only into a live turn, by the model's own state; a step after turn.done must not revive the agent.
        const pod_agent_t *pa = pod_model_find(&s_pod.model, id);
        if (text && text[0] && pa && pa->state == POD_WORKING) {
            pod_ui_turn(&s_pod, id, "step", text, (int)pa->elapsed_s, now);
            settle();
        }
    } else if (!strcmp(kind, "done") || !strcmp(kind, "error")) {
        pod_id_set_remove(s_busy, id);
        pod_ui_turn(&s_pod, id, kind, "", 0, now);
        settle();
        if (!strcmp(kind, "error")) {   // a failure is always an alert, whatever the daemon's tiers say
            if (pod_ui_notify_text(&s_pod, id, POD_TIER_ALERT, text && text[0] ? text : "The turn failed", false, now)) alert_locked();
            change();
        }
    }
    return false;
}

void pro_app_turn(const char *id, const char *kind, const char *text, int elapsed_s)
{
    if (!pod_id_ok(id) || !kind) return;
    if (!enter()) return;
    const bool reached = turn_locked(id, kind, text, elapsed_s);
    leave();
    if (reached) voice_reached();   // no lock held: it closes the voice (pro_voice.h)
}

void pro_app_turn_stats(const char *id, int tests_passed, int tests_failed, int commits, int tokens_in, int tokens_out)
{
    if (!pod_id_ok(id)) return;
    if (!enter()) return;
    pod_ui_turn_stats(&s_pod, id, tests_passed, tests_failed, commits, tokens_in, tokens_out);
    settle();
    leave();
}

void pro_app_summary(const char *id, const char *text, const char *recap, const char *full, bool restore, pod_tier_t tier)
{
    if (!pod_id_ok(id)) return;
    if (!enter()) return;
    if (pod_model_holds(&s_pod.model, id)) {
        const uint32_t now = ms();
        if (!restore) {   // R5: a live summary ends the turn
            pod_id_set_remove(s_busy, id);
            pod_ui_turn(&s_pod, id, "done", "", 0, now);
            settle();
        }
        const bool has_text = text && text[0] && strcmp(text, "done");
        if ((recap && recap[0]) || has_text) { pod_ui_recap(&s_pod, id, recap && recap[0] ? recap : text, restore); settle(); }
        if (full && full[0]) { pod_ui_recap(&s_pod, id, full, restore); settle(); }   // the long recap wins last (R6)
        if (!restore && tier != POD_TIER_SILENT) {   // news: an entry; an alert also toasts, wakes and beeps
            if (pod_ui_notify(&s_pod, id, tier, now)) alert_locked();
            change();
        }
    }
    leave();
}

void pro_app_notif_replace(const pro_notif_row_t *rows, int n)
{
    if (!enter()) return;
    const uint32_t now = ms();
    pod_ui_notif_begin(&s_pod);
    for (int i = 0; i < n; i++)
        if (pod_id_ok(rows[i].agent_id)) pod_ui_notif_row(&s_pod, rows[i].agent_id, rows[i].name, rows[i].token, rows[i].summary, now);
    pod_ui_notif_end(&s_pod);
    settle();
    leave();
}

void pro_app_notif_seen(const char *id, const char *token)
{
    if (!pod_id_ok(id)) return;
    if (!enter()) return;
    pod_ui_notif_seen(&s_pod, id, token);
    settle();
    leave();
}

void pro_app_question(const char *id, const char *request, const char *text, bool list)
{
    if (!pod_id_ok(id)) return;
    if (!enter()) return;
    if (s_linked && pod_model_holds(&s_pod.model, id) && pod_id_set_add(&s_pod.model, s_quest, id)) {
        char *req = s_quest_req[pod_id_set_find(s_quest, id)];
        req[0] = 0;
        if (request && strnlen(request, sizeof s_quest_req[0]) < sizeof s_quest_req[0]) strcpy(req, request);
        const char *q = text && text[0] ? text : "Needs your answer";
        pod_ui_question(&s_pod, id, q);
        settle();
        // With needs on, the question's row is listed and rings (Q1): the stored question alone, no entry, toast or beep.
        if (!s_pod.model.needs_on) {
            uint32_t h = 2166136261u;   // FNV-1a of the request id and the prompt: a lost close must not mute the next one
            for (const char *c = request ? request : ""; *c; c++) h = (h ^ (uint8_t)*c) * 16777619u;
            h = (h ^ 0u) * 16777619u;
            for (const char *c = q; *c; c++) h = (h ^ (uint8_t)*c) * 16777619u;
            int a = pod_id_set_find(s_alerted, id);
            const bool again = a >= 0 && s_alerted_h[a] == h;   // filed already, re-sent after a relink: no second beep
            if (!again && pod_id_set_add(&s_pod.model, s_alerted, id)) { a = pod_id_set_find(s_alerted, id); s_alerted_h[a] = h; }
            // A question is an alert unless the daemon tells it again; filed again after a relink it is the same one, and
            // only the row returns.
            const pod_tier_t tier = list ? POD_TIER_LIST : POD_TIER_ALERT;
            if (pod_ui_notify_text(&s_pod, id, tier, q, true, ms()) && !again) alert_locked();
        }
        change();
    }
    leave();
}

void pro_app_question_close(const char *id, const char *request)
{
    if (!pod_id_ok(id)) return;
    if (!enter()) return;
    // The daemon closes a card's or a wait's question of the same agent too: a close of another request leaves the stored
    // one asking. One stored with no request known (or none stored, as after a link drop) is closed by any.
    const int q = pod_id_set_find(s_quest, id);
    if (q < 0 || !s_quest_req[q][0] || (request && !strcmp(s_quest_req[q], request))) {
        pod_id_set_remove(s_quest, id);
        pod_id_set_remove(s_alerted, id);
        pod_ui_question_close(&s_pod, id);
        settle();
    }
    leave();
}

bool pro_app_question_open(const char *agent_id)
{
    if (!pod_id_ok(agent_id)) return false;
    if (!enter()) return false;
    const bool open = pod_id_set_find(s_quest, agent_id) >= 0;
    pro_app_unlock();
    return open;
}

void pro_app_focus(const char *id) { (void)id; }   // the glass is the person's: what they open on the computer does not move it

// ---- Needs you ------------------------------------------------------------------------------------------

void pro_app_needs_on(bool needs, bool text)
{
    (void)text;   // the tiles show no whole text
    if (!enter()) return;
    pod_ui_needs_on(&s_pod, needs);
    settle();
    leave();
}

// The rows, their lines cleaned as the round's ui_needs_replace cleans them. A ring is an alert (mute, the update and the
// beep's coalescing as for any other).
void pro_app_needs(const ht_need_t *rows, int count)
{
    if (count > HT_NEEDS_MAX) count = HT_NEEDS_MAX;
    if (!enter()) return;
    const uint32_t now = ms();
    for (int i = 0; i < count; i++) {
        s_need_rows[i] = rows[i];
        pod_recap_preview(s_need_rows[i].text, sizeof s_need_rows[i].text, rows[i].text, false);
    }
    if (pod_ui_needs(&s_pod, s_need_rows, count, now)) alert_locked();
    settle();
    leave();
}

// The Max's: a card's whole text and a Clarify's answer (pro_cable.c is both boards').
void pro_app_needs_text(const char *id, const char *text) { (void)id; (void)text; }
void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message) { (void)id; (void)request; (void)ok; (void)message; }

// ---- voice ----------------------------------------------------------------------------------------------

void pro_app_notice(const char *text)
{
    if (!enter()) return;
    pod_ui_notice(&s_pod, text, ms());
    change();
    pro_app_unlock();
}

// The daemon's toast: the notice now, or held by the glue behind an open note until the render task's tick shows it.
void pro_app_toast(const char *text)
{
    if (!enter()) return;
    if (pod_ui_toast(&s_pod, text, ms())) change();
    pro_app_unlock();
}

void pro_app_talk_over(void)
{
    if (!enter()) return;
    pod_ui_mic_lost(&s_pod);
    change();
    pro_app_unlock();
}

// UH pod_voice_block_reason (R8), with the open-question set standing in for the notice list. *see_it (when given) says
// the reason is "See it in <App>", which shows for 2 s as the round dial's hint.
static const char *block_reason(const char *agent_id, bool *see_it)
{
    const char *why = NULL;
    if (see_it) *see_it = false;
    if (!enter()) return "Not connected";
    const pod_agent_t *pa = pod_id_ok(agent_id) ? pod_model_find(&s_pod.model, agent_id) : NULL;
    if (pod_ui_updating(&s_pod) || atomic_load(&s_updating)) {   // the flag alone: an offer's gate holds voice off before its screen
        why = "Updating";   // a recording over a firmware write would starve it (owner, 2026-10-11)
    } else if (!s_linked || !s_session) {
        why = "Not connected";
    } else if (pa && !(pa->caps & POD_CAP_V)) {
        // Its app takes no voice: where to go comes before every other reason, since nothing here can make it talk.
        why = pod_host_see_it(pa->host);
        if (see_it) *see_it = true;
    } else if (pa) {
        const cable_machine_t *mach = NULL;
        for (int i = 0; i < POD_AGENTS_MAX && !mach; i++) {
            if (strcmp(s_info[i].id, agent_id) || !s_info[i].machine_id[0]) continue;
            for (int k = 0; k < s_mach_n; k++)
                if (!strcmp(s_mach[k].id, s_info[i].machine_id)) mach = &s_mach[k];
        }
        for (int k = 0; !mach && pa->machine[0] && k < s_mach_n; k++)
            if (!strcmp(s_mach[k].name, pa->machine)) mach = &s_mach[k];
        if (!strcmp(pa->engine, "terminal")) why = "Choose an agent pane.";
        else if (mach && !strcmp(mach->state, "offline")) why = "This computer is offline.";
        else if (mach && !strcmp(mach->state, "needs-link")) why = "Link this computer in Harness.";
        // With needs on, who asks is the model's (a wait or pane row, or a pane question's words; a card or a library
        // status alone is not asking, as on the round dial).
        else if (s_pod.model.needs_on ? pod_model_asks(&s_pod.model, pa) != NULL : pod_id_set_find(s_quest, agent_id) >= 0)
            why = "Answer its question first.";
    }
    pro_app_unlock();
    return why;   // a literal, valid after the unlock
}

void pro_app_voice_result(int kind, const char *text, const char *upload_id)
{
    if (!pro_voice_open()) return;   // a reply nobody waits for
    if (!enter()) return;
    const bool other = upload_id && strcmp(upload_id, s_begin_upload);   // the last turn's, late (#5666)
    if (kind != PRO_VOICE_OK && upload_id && s_gone_upload[0] && !strcmp(upload_id, s_gone_upload) && s_pod.nav.screen == POD_LIVE) {
        s_pod.model.chief.sends[0] = 0;
        s_gone_upload[0] = 0;   // what they said on a line was not made out, and they are told, also while they are heard on, or the line is over
        pod_ui_notice(&s_pod, text && text[0] ? text : "Voice failed", ms());
        change();
    }
    pro_app_unlock();
    if (other) return;
    if (!enter()) return;
    s_result_arriving = true;   // before the close: the tick must not end the recording this result ends (#4943)
    pro_app_unlock();
    pro_voice_close();               // MUST end the state, or the next start is refused (P22)
    if (!enter()) return;
    s_result_arriving = false;   // cleared in the same lock that applies the result: no path out of here leaves it set
    const uint32_t now = ms();
    struct pod_chief *c = &s_pod.model.chief;
    const bool chief = !strcmp(s_voice_agent, CHIEF);
    if (chief) {
        if (kind == PRO_VOICE_OK && c->thinking) c->thinks_from = now;   // Chief has the words: its minute begins
        else if (kind != PRO_VOICE_OK && c->talk) pod_ui_turn_over(&s_pod, false, now);   // it has not: they may say it again
    } else {
        // A note the 600 s cap sent: its tile is closed already. Its agent shows Working until its turn speaks.
        if (!c->recording && kind == PRO_VOICE_OK && text && text[0] && pod_model_holds(&s_pod.model, text)) pod_ui_sent(&s_pod, text, now);
        pod_ui_note_over(&s_pod, kind == PRO_VOICE_OK && c->recording, now);
        if (kind == PRO_VOICE_ERROR)   // owner decision 2: the daemon's message, as the notice
            pod_ui_notice(&s_pod, text && text[0] ? text : "Voice failed", now);
    }
    settle();
    change();
    leave();
}

// A sent voice's agent began a turn: its words reached it, though the link lost the result, and the daemon's replay of it
// at a resync too (or a daemon from before that replay, #5173). The voice ends here as a result that reached would end it,
// quietly, so the next press is not refused and no "No response yet" follows. A result that comes after all finds no voice
// open and is dropped.
static void voice_reached(void)
{
    if (!pro_voice_waiting()) return;   // its result, the 65 s wait or an abort ended it meanwhile
    if (!enter()) return;
    s_result_arriving = true;   // as for a result: the tick must not end the note in the gap
    pro_app_unlock();
    pro_voice_close();
    if (!enter()) return;
    s_result_arriving = false;
    if (to_agent()) pod_ui_note_over(&s_pod, true, ms());
    settle();
    change();
    leave();
}

// The recording that was asked for does not come up. A note says why for a moment, and a talk that waited for it goes on;
// one with Chief is over, as he cannot hear them.
static void begin_refused(const char *agent, const char *why, bool see_it)
{
    const uint32_t now = ms();
    if (!strcmp(agent, CHIEF)) {
        pod_ui_mic_lost(&s_pod);
        pod_ui_talk_over(&s_pod, "silence");
    } else {
        pod_ui_note_over(&s_pod, false, now);
        if (s_linked) {
            pod_ui_notice(&s_pod, why, now);
            if (see_it) s_pod.notice_until = now + POD_SEE_IT_MS;
        }
    }
    settle();
    change();
}

// Begin the recording that is asked for (R8, P3), once the voice before it has let go: at once, or at a later tick. The gate
// and the recorder run without the lock. Called by the task whose touch asked and by the tick; one at a time.
static void voice_begin_step(void)
{
    char agent[ID_MAX], to[ID_MAX], upload[sizeof s_begin_upload];
    if (!enter()) return;
    if (!s_want.on || s_beginning) { pro_app_unlock(); return; }
    // What they said to Chief has gone, and the light waits for his words: the recorder need not. It still sends the last of them, and what is closed
    // before that is lost: on Live they press the next tile with a word on their lips.
    const bool said = pro_voice_waiting() && !strcmp(s_voice_agent, CHIEF);
    const bool busy = !said && pro_voice_open(), closing = pro_rec_active(), late = ms() - s_want.since >= BEGIN_WAIT_MS;
    if ((busy || closing) && !late) { pro_app_unlock(); return; }
    memcpy(agent, s_want.agent, sizeof agent);
    memcpy(to, s_want.to, sizeof to);
    memcpy(upload, s_begin_upload, sizeof upload);
    s_want.on = false;
    s_beginning = true;
    pro_app_unlock();
    if (said) pro_voice_close();
    bool see_it;
    const char *why = block_reason(agent, &see_it);
    const bool was_open = pro_voice_open();
    if (!why) {
        pro_voice_begin(agent, NULL, upload, to);
        // The offer's gate raises s_updating BEFORE it reads whether voice is open, and a start opens voice BEFORE this reads
        // s_updating: one of the two always sees the other, so a recording never starts over an accepted update.
        if (atomic_load(&s_updating)) { pro_voice_end(false); why = "Updating"; }
    }
    if (!enter()) {   // the room went while it began: nobody is there to end it
        pro_voice_link_lost();
        return;
    }
    s_beginning = false;   // from here a voice that is not open is none
    const bool lost = !why && !s_session, dropped = strcmp(upload, s_begin_upload) != 0;
    if (lost || dropped) {   // the session, or what was asked for, went while it began
        leave();
        if (lost) pro_voice_link_lost();
        else if (!was_open) pro_voice_end(false);   // the cable owns this upload: it is told to discard it
        voice_begin_step();   // what was asked for instead
        return;
    }
    if (why || !pro_voice_start_pending()) begin_refused(agent, why ? why : was_open ? "Still sending the last message" : "Can't talk right now", see_it);
    else copy_cut(s_voice_agent, sizeof s_voice_agent, agent);
    leave();
}

// Discard the voice, no lock held (it may notify pro_app and send on the cable), then end in leave() as every entry does.
static void voice_abort(void)
{
    pro_voice_end(false);
    if (!enter()) return;
    leave();
}

// They talk on: what they have said on the line goes, and the recording after it has begun already. Where the recorder cannot go on (the ten minutes of one are full, or it is
// gone) the next one begins as soon as it has let go.
static void voice_next_effect(const char *upload)
{
    if (pro_voice_next(upload)) return;
    pro_voice_end(true);
    if (!enter()) return;
    if (on_line() && to_chief()) pod_ui_line_again(&s_pod, ms());
    settle();
    leave();
}

// R12: stopped before the recorder even started means nothing was recorded: cancel the start, say "Not sent".
static void voice_end_effect(void)
{
    const bool early = pro_voice_open() && pro_voice_start_pending();
    pro_voice_end(!early);
    if (!enter()) return;
    s_end_pending = false;
    struct pod_chief *c = &s_pod.model.chief;
    if (!pro_voice_waiting() && c->thinking && !strcmp(s_voice_agent, CHIEF)) {
        pod_ui_turn_over(&s_pod, false, ms());   // nothing went to Chief, so no answer comes
    } else if (early && strcmp(s_voice_agent, CHIEF)) {
        pod_ui_note_over(&s_pod, false, ms());
        pod_ui_notice(&s_pod, "Not sent", ms());
    }
    settle();
    leave();
}

// ---- the finger -----------------------------------------------------------------------------------------

static void cancel_locked(void)
{
    pod_ui_touch_cancel(&s_pod);
    settle();
}

// A touch can request display activity. Only an actual wake from the computer restores Chief.
// If a non-Chief recording deferred sleep, its controls stay available to finish the recording.
static bool waiting_for_host(void)
{
    return s_linked && atomic_load(&s_locked) &&
           !s_pod.ota && !pro_voice_open() && !begin_pending();
}

static int64_t s_next_display_request;
static bool display_request_due(void)
{
    const int64_t now = esp_timer_get_time();
    if (now < s_next_display_request) return false;
    s_next_display_request = now + 5000000;
    return true;
}

static void request_display(void)
{
    if (!pro_cable_chief("wakeDisplay", NULL)) ESP_LOGW(TAG, "display wake: link busy");
}

bool pro_app_touch(bool down, int x, int y)
{
    if (!enter()) return false;
    if (pro_app_asleep()) {
        // The screen went to sleep halfway through this contact (a power key, say). Nothing is delivered; the
        // caller swallows the rest of the contact.
        cancel_locked();
        leave();
        return false;
    }
    if (waiting_for_host()) {
        const bool request = down && !s_pod.down && display_request_due();
        cancel_locked();
        leave();
        if (request) request_display();
        return false;
    }
    bool redraw = false;
    const int64_t now_us = esp_timer_get_time();
    const uint32_t now = (uint32_t)(now_us / 1000);
    const bool was_dirty = s_dirty;
    pod_ui_touch(&s_pod, down, x, y, now, &redraw);
    if (redraw) change();
    settle();
    if (!s_touch_us && (redraw || (s_dirty && !was_dirty))) s_touch_us = now_us;   // touch to glass: from a touch that changed the scene
    leave();
    return true;
}

void pro_app_touch_cancel(void)
{
    if (!enter()) return;
    cancel_locked();
    leave();
}

// ---- the screen's power ---------------------------------------------------------------------------------

bool pro_app_asleep(void) { return atomic_load(&s_asleep); }

void pro_app_bump_activity(void) { atomic_store(&s_last_activity, ms()); }

// Awake and asleep since boot, and the wakes by kind (#5478): the totals of the spans before the one under way, in
// 64-bit ms from the 64-bit clock, so a Pro asleep for months still adds up. All under the lock, the flag's flip with
// its span: a wake from the touch task cannot land between a sleep's flip and its accounting. The sleeps by kind, the
// computer's locks a voice held off (#5553) likewise.
static uint64_t s_awake_ms, s_asleep_ms;
static int64_t s_span_since_ms;
static uint32_t s_wakes[PRO_WAKE_KINDS], s_sleeps[PRO_SLEEP_KINDS], s_deferred;

static int64_t clock_ms(void) { return esp_timer_get_time() / 1000; }

// The span under way ends now, into its total. Under the lock.
static void span_end(bool was_asleep)
{
    const int64_t now = clock_ms();
    *(was_asleep ? &s_asleep_ms : &s_awake_ms) += (uint64_t)(now - s_span_since_ms);
    s_span_since_ms = now;
}

// Every caller ends in leave(): what goes with the light is told to the computer there.
static bool sleep_locked(pro_sleep_t why)
{
    // The glass stays lit while an image is written (owner, 2026-10-11).
    const bool dark = !atomic_load(&s_updating) && !atomic_exchange(&s_asleep, true);
    if (dark) {
        span_end(false);
        // The computer knows of its own lock, not of the button.
        pod_ui_talk_over(&s_pod, why == PRO_SLEEP_BUTTON ? "tap" : NULL);
        struct pod_chief *c = &s_pod.model.chief;
        *c = (struct pod_chief){.ready = c->ready, .lines = c->lines, .gone = c->gone};
        settle();
        change();
        if (why < PRO_SLEEP_KINDS) s_sleeps[why]++;
        // A touch not yet built is not timed across the dark: nothing is built while dark (#5473).
        s_touch_us = 0;
    }
    if (dark && s_renderer) xTaskNotifyGive(s_renderer);
    return dark;
}

bool pro_app_sleep(pro_sleep_t why)
{
    if (!enter()) return false;
    const bool dark = sleep_locked(why);
    leave();
    return dark;
}

// The wake (#5473): when a dark glass was asked to light, and by what, until the first frame after it is out. Under the
// lock; the render task takes it and says it outside.
static int64_t s_wake_us;
static pro_wake_t s_wake_why;
static atomic_bool s_wake_pending;   // looked at first, so a frame with no wake before it takes no lock
static const char *const WAKE_WORDS[] = { "touch", "button", "alert", "update", "unlock" };
_Static_assert(sizeof WAKE_WORDS / sizeof WAKE_WORDS[0] == PRO_WAKE_KINDS, "a word for each wake kind");

// After a frame went out: how long the wake before it took, once.
static void wake_lit(void)
{
    if (!atomic_load(&s_wake_pending)) return;
    if (!enter()) return;
    // Taken under the lock with its stamp: a sleep and another wake between the look and the lock are this one.
    atomic_store(&s_wake_pending, false);
    const int64_t at = s_wake_us;
    const pro_wake_t why = s_wake_why;
    s_wake_us = 0;
    pro_app_unlock();
    if (at) ESP_LOGI(TAG, "glass: lit in %lu ms (%s)", (unsigned long)((esp_timer_get_time() - at + 500) / 1000), WAKE_WORDS[why]);
}

void pro_app_wake(pro_wake_t why)
{
    if (!enter()) return;
    // The locked minute counts from here, the glass already lit or not: an alert's gets its minute.
    // Under the lock that lights it, never from the touch before it went dark.
    pro_app_bump_activity();
    const bool was = atomic_exchange(&s_asleep, false);
    if (was) {
        span_end(true);
        if (why < PRO_WAKE_KINDS) s_wakes[why]++;
        s_wake_us = esp_timer_get_time();
        s_wake_why = why < PRO_WAKE_KINDS ? why : PRO_WAKE_TOUCH;
        atomic_store(&s_wake_pending, true);
        if (s_pod.nav.screen == POD_LIVE && s_pod.model.chief.lines) pod_ui_live_enter(&s_pod);
    }
    const bool request = was && why == PRO_WAKE_TOUCH && waiting_for_host() && display_request_due();
    if (why == PRO_WAKE_TOUCH || why == PRO_WAKE_BUTTON) pod_ui_touched(&s_pod, ms());
    settle();
    leave();
    if (!was) return;
    atomic_store(&s_force_frame, true);
    if (s_renderer) xTaskNotifyGive(s_renderer);
    if (request) request_display();
}

void pro_app_field_measures(field_measures_t *out)
{
    if (!enter()) return;
    const bool asleep = pro_app_asleep();
    const uint64_t span = (uint64_t)(clock_ms() - s_span_since_ms);   // the span under way, counted without ending it
    const uint64_t awake_ms = s_awake_ms + (asleep ? 0 : span), asleep_ms = s_asleep_ms + (asleep ? span : 0);
    uint32_t wakes[PRO_WAKE_KINDS], sleeps[PRO_SLEEP_KINDS];
    memcpy(wakes, s_wakes, sizeof wakes);
    memcpy(sleeps, s_sleeps, sizeof sleeps);
    const uint32_t deferred = s_deferred;
    pro_app_unlock();
    *out = (field_measures_t){
        .lock_wait_max_us = meter_take(&s_lock_wait),
        .lock_hold_max_us = meter_take(&s_lock_hold),
        .scene_max_us = meter_take(&s_scene_build),
        .send_max_us = cable_link_send_max_take(),
        .awake_s = awake_ms / 1000 > UINT32_MAX ? UINT32_MAX : (uint32_t)(awake_ms / 1000),
        .asleep_s = asleep_ms / 1000 > UINT32_MAX ? UINT32_MAX : (uint32_t)(asleep_ms / 1000),
        .wakes_touch = wakes[PRO_WAKE_TOUCH],
        .wakes_button = wakes[PRO_WAKE_BUTTON],
        .wakes_alert = wakes[PRO_WAKE_ALERT],
        .wakes_update = wakes[PRO_WAKE_UPDATE],
        .wakes_unlock = wakes[PRO_WAKE_UNLOCK],
        .sleeps_lock = sleeps[PRO_SLEEP_LOCK],
        .sleeps_button = sleeps[PRO_SLEEP_BUTTON],
        .sleeps_locked = sleeps[PRO_SLEEP_LOCKED],
        .sleeps_deferred = deferred,
    };
}

// The computer locked (pro_app_api.h, #5553): dark as the button's hold makes it, with no beep. Not while a voice
// is under way (a recording, its start, or its send awaiting the result): dark with the mic on, the next tap would be
// swallowed as the wake tap. That `sleep` is counted as deferred and the lock stands:
// pro_app_tick counts an open voice as activity, so the locked minute darkens the glass a minute after it ends.
void pro_app_host_sleep(void)
{
    if (!enter()) return;
    atomic_store(&s_locked, true);
    // Nobody is there to hear the rest of a talk, or to end a note. One that was sent is on its way: its result still comes.
    const bool sending = to_agent() && s_pod.model.chief.sending, note = to_agent() && !sending;
    if (note) {
        s_pod.model.chief.recording = false;
        s_begin_upload[0] = 0;
        s_want.on = false;
    }
    const bool deferred = sending && !pro_app_asleep();
    if (deferred) {
        s_deferred++;
        pod_ui_talk_over(&s_pod, NULL);
        settle();
        change();
    }
    const bool dark = !sending && sleep_locked(PRO_SLEEP_LOCK);
    leave();
    if (note) voice_abort();
    if (dark) ESP_LOGI(TAG, "glass: lock sleep");
    if (deferred) ESP_LOGI(TAG, "glass: lock sleep deferred (voice)");
}

// The glass lights again on the screen it was on.
void pro_app_host_wake(void)
{
    if (!enter()) return;
    atomic_store(&s_locked, false);
    if (s_pod.waiting_for_host) change();   // a touch may have already lit the glass
    if (!pro_app_asleep()) {
        pro_app_unlock();
        return;
    }
    pro_app_wake(PRO_WAKE_UNLOCK);
    pro_app_unlock();
    ESP_LOGI(TAG, "glass: unlock wake");
}

// ---- the side button (board/ptt_pro.c calls these on its own task) ----------------------------------------
// A press acts at once: it wakes a sleeping screen, and does nothing else, since nothing is visible yet. Else it drops a
// note, goes to the light, or there ends the talk (pod_ui_back).
// A 0.8 s hold puts an awake screen to sleep; the hold that belongs to the press which just woke it does nothing, so
// holding the button to wake the screen does not put it straight back to sleep.
static bool s_button_woke;   // under the lock: the press in progress woke the screen

void pro_app_button_press(void)
{
    if (!enter()) return;
    s_button_woke = pro_app_asleep();
    if (s_button_woke) {
        pro_app_wake(PRO_WAKE_BUTTON);
    } else {
        pro_app_bump_activity();
    }
    if (!s_button_woke && !pod_ui_updating(&s_pod)) pod_ui_back(&s_pod, ms());   // the update screen ignores it, as touches
    settle();
    leave();
}

void pro_app_button_hold(void)
{
    if (!enter()) return;
    if (!s_button_woke) {
        if (pro_app_asleep()) pro_app_wake(PRO_WAKE_BUTTON);
        else (void)sleep_locked(PRO_SLEEP_BUTTON);
    }
    leave();
}

// ---- the render task's steps ----------------------------------------------------------------------------

void pro_app_tick(void)
{
    const uint32_t now = ms();
    pro_voice_tick(now);
    if (!enter()) return;
    // The model's clock moves on while the glass sleeps too: with no draw and no feed for 49.7 days a ms difference would wrap.
    pod_model_clock(&s_pod.model, ms());
    // Read under the lock, once: begin_pending() is read with it, and both checks below judge the same voice.
    const bool voice_open = pro_voice_open(), voice_waiting = pro_voice_waiting();
    struct pod_chief *chief = &s_pod.model.chief;
    if (atomic_load(&s_clip_at) == CLIP_PLAYING && !audio_speaking()) clip_end(audio_played());
    const bool gap = atomic_load(&s_clip_at) == CLIP_PLAYING && audio_speech_waits();
    if (gap != chief->gap) {
        chief->gap = gap;
        change();
    }
    if (atomic_load(&s_clip_at) == CLIP_COMING && s_clip.held >= CLIP_LEAST_BYTES && now - s_clip.came_ms >= CLIP_SLOW_MS) atomic_store(&s_clip_at, CLIP_READY);
    // The first of it came, too little to begin with, and then nothing: over, as a clip that runs dry while it plays.
    if (atomic_load(&s_clip_at) == CLIP_COMING && s_clip.held && now - s_clip.came_ms >= SPEECH_DRY_MS) clip_end(false);
    const char *tell = NULL;   // after the lock
    const bool open = chief->recording && !chief->sending && voice_open && !voice_waiting && !begin_pending() && !s_result_arriving && !pro_rec_turns();
    if (open && pro_rec_voice()) {
        if (!chief->heard_at) chief->heard_at = now ? now : 1;
        chief->led = false;
    }
    // How loud they are is known by the words of a recording that began at a touch of theirs, or that the computer told to be theirs. Half as loud is near enough.
    if (open && to_chief()) {
        chief->level = pro_rec_level();
        if (chief->pressed && chief->level * 2 >= chief->theirs) chief->theirs = chief->level;   // the first words after a press may still be the room's
        pro_rec_person(chief->theirs);
        if (pro_rec_near() < 100) {
            if (!chief->near_at || gone(chief, now)) chief->near_from = now ? now : 1;
            chief->near_at = now ? now : 1;
        }
    }
    // There was a voice, and no word came of it. Its agent waits with what it has to say: the next recording begins, and the computer brings it.
    if (s_line_offered && open && on_line() && to_chief() && !their_turn()) {
        chief->room = true;
        pod_ui_said(&s_pod, now);
    }
    // A fresh word starts the pause timer.
    if (open && pro_rec_speaking() && !(to_chief() && others())) {   // the pause begins as the near voice stops
        if (!chief->first_sound) chief->first_sound = now;
        chief->last_sound = now;
        chief->noise = true;
        if (chief->hushed) tell = "resume";
        chief->hushed = false;
    } else if (open && to_chief() && chief->first_sound) {   // a note waits for its second press
        const uint32_t pause = now - chief->last_sound;
        if (!chief->heard_at) {
            // Noise ends nothing: who begins to speak while the microphone is shut for its sake is not heard.
            if (pause >= CHIEF_NOISE_MS) chief->first_sound = 0;
        } else if (pause >= (on_line() || chief->overs ? LINE_PAUSE_MS : CHIEF_PAUSE_MS)) {
            pod_ui_said(&s_pod, now);
        } else if (pause >= CHIEF_HUSH_MS && !chief->hushed) {
            chief->hushed = true;
            tell = "pause";
        }
    }
    // Somebody beside them is as loud, or their stream hangs. The computer knows the first sooner (chief.heard over); in the second it is
    // worse to cut them off than to wait.
    if (open && to_chief() && chief->word_at && now - chief->word_at >= CHIEF_WORDS_MS) pod_ui_said(&s_pod, now);
    // Twenty seconds after the last thing that was surely theirs or said to them it is over, whatever the room does: hums, music, words of somebody farther off. Only a voice as near as theirs
    // that began before that holds it, until its pause; it has CHIEF_FIRST_WORD_MS for its first word. And a sound that has just begun, until it is known what it is.
    const uint32_t end = chief->turn_at + POD_LISTEN_MS;
    if (to_chief() && (int32_t)(now - end) >= 150 && !(voice_waiting && !begin_pending())) {   // one 100 ms detector attack and a tick more, for a word that began just before the end
        const bool near = open && chief->near_from && (int32_t)(chief->near_from - end) <= 0;
        const bool begins = near ? !chief->word_at && now - chief->near_from < CHIEF_FIRST_WORD_MS : doubt(now) && (int32_t)(chief->first_sound - end) <= 0;
        if (begins || (near && chief->word_at && !gone(chief, now))) {
        } else if (on_line()) {
            if (near && chief->word_at) pod_ui_said(&s_pod, now);   // whose words those were is told
            else if (!clip_comes(chief->line)) pod_ui_line_over(&s_pod, "silence");   // it stays for what its agent is about to say
        } else if (open && (chief->noise || chief->heard_at)) pod_ui_shut_for_good(&s_pod, "silence", now);   // the computer looks for a word before the talk is over
        else pod_ui_talk_over(&s_pod, "silence");
    } else if (to_chief() && !chief->word_at && !doubt(now) && !on_line() && chief->led && now - chief->started >= CHIEF_LED_MS) {
        chief->led = false;
        tell = "nothing";
    }
    if (on_line() && chief->fresh && now - chief->thinks_from >= LINE_NEWS_MS && !clip_comes(chief->line)) pod_ui_talk_over(&s_pod, "silence");
    // The 600 s cap sent what the person said to Chief: the light waits for its words, as after a pause. A line goes on.
    if (to_chief() && voice_waiting && !begin_pending()) pod_ui_said(&s_pod, now);
    if (chief->sent_until && (int32_t)(now - chief->sent_until) >= 0) {
        chief->sent_until = 0;
        if (s_pod.nav.screen == POD_LIVE && !s_pod.down && !to_agent() && pod_ui_at_top(&s_pod)) pod_live_arrange(&s_pod.model);
        change();
    }
    if (s_news_by && (int32_t)(now - s_news_by) >= 0) {
        s_news_by = 0;
        news_none();
        change();
    }
    // An answer that waits behind a note is there, however long the note.
    if (chief->thinking && now - chief->thinks_from >= CHIEF_THINK_MS && atomic_load(&s_clip_at) != CLIP_READY)
        pod_ui_talk_over(&s_pod, "silence");
    if (voice_open || atomic_load(&s_updating)) pro_app_bump_activity();
    // R11: a recording on the glass with none behind it (the start failed, the link dropped) or one the 600 s cap already
    // stopped and sent: it ends, and a later button press does not abort a message on its way. A note its second tap sent
    // stays until its result. Neither ends while its begin is still to open the voice, nor while a result that closed the
    // voice is still to take the lock (its result ends it).
    if (!begin_pending() && !s_result_arriving && pod_ui_talking(&s_pod) &&
        (!voice_open || (voice_waiting && !chief->sending && !on_line()))) {   // a line goes on by itself
        if (to_chief()) {
            pod_ui_mic_lost(&s_pod);
            pod_ui_talk_over(&s_pod, "silence");
        } else {
            pod_ui_note_over(&s_pod, false, now);
        }
    }
    // The microphone opens for what they say to what Chief just said, on his light alone, or to what the agent said, on its line: who went elsewhere has heard them out. A
    // clip that is there already comes first.
    if (chief->listen_at && (int32_t)(now - chief->listen_at) >= 0) {
        const int at = atomic_load(&s_clip_at);
        if (!chief_awake() || now - chief->listen_at > CHIEF_LATE_MS) pod_ui_talk_over(&s_pod, "silence");
        else if ((!voice_open || (voice_waiting && on_line())) && !begin_pending() && !s_result_arriving && !audio_speaking() && at != CLIP_COMING && at != CLIP_READY && at != CLIP_ENDED) {
            if (on_line() ? has_line(chief->line) : s_pod.nav.screen == POD_LIGHT) pod_ui_listen(&s_pod, now);   // on a line nobody waits for the last words
            else pod_ui_talk_over(&s_pod, "tap");
        }
    }
    // They tapped on the light before he was there, as the Pro had just been plugged in or Harness was starting again: the talk begins as he comes.
    uint32_t early = 0;
    if (chief->ready && chief->early_at && !chief->talk) {
        early = now - chief->early_at;
        chief->early_at = 0;
        if (early < CHIEF_ASKED_MS && chief_awake() && s_pod.nav.screen == POD_LIGHT) pod_ui_begin(&s_pod, now);
    }
    if (pod_ui_return(&s_pod, !pro_app_asleep(), now)) change();
    if (!to_chief()) tell = NULL;   // it ended in this very tick
    settle();
    // A cross-task abort (link lost, side button) can land between leave() and pro_voice_begin claiming s_open, leaving
    // a voice with no recording on the glass. One that is not on its way either is that orphan.
    const bool orphan = voice_open && !voice_waiting && !s_end_pending && !begin_pending() && !pod_ui_talking(&s_pod);
    if (!pro_app_asleep() && pod_ui_clock_tick(&s_pod, now)) change();
    // R15: the library sweep (pod_glue.h). The request is pinned by its id; a request nobody answered is retried
    // after 3 s, one that could not be sent after 1 s.
    if (s_linked && pro_cable_library_supported()) {
        if (pod_ui_sweeping(&s_pod) &&
            (!s_lib_pending ? now - s_sweep_try_ms >= SWEEP_RETRY_MS : now - s_lib_asked_ms > SWEEP_STALL_MS)) {
            s_sweep_try_ms = now;
            queue_library(s_sweep_offset, now);
        }
        if (pod_ui_sweep_due(&s_pod, now)) {
            pod_ui_sweep_begin(&s_pod, now);
            s_sweep_offset = 0;
            s_sweep_try_ms = now;
            queue_library(0, now);
        }
    }
    leave();
    if (orphan) voice_abort();
    if (early) ESP_LOGI(TAG, "chief: a tap was %lu ms before him", (unsigned long)early);
    if (tell) chief_control(tell, "", false);
    voice_begin_step();
}

uint32_t pro_app_next_wake_ms(void)
{
    uint32_t wake = 1000;
    if (!enter()) return wake;
    if (!pro_app_asleep()) wake = pod_ui_wake_ms(&s_pod, ms());
    if (wake > POD_PH_ANIM_MS && atomic_load(&s_clip_at) == CLIP_COMING) wake = POD_PH_ANIM_MS;   // a slow one begins on time also where nothing moves
    pro_app_unlock();
    return wake;
}

static uint32_t us_since(int64_t from, int64_t to) { return to > from ? (uint32_t)(to - from) : 0; }

bool pro_app_take_scene(ht_scene_t *scene)
{
    bool fresh = false;
    const int64_t asked = esp_timer_get_time();
    if (!enter()) return false;
    const int64_t got = esp_timer_get_time();
    // Dark, nothing is built (#5473) but the boot's first frame: the scene stays dirty and the first lit pass builds it
    // once, so a dark Pro does no scene work for each cable update. A touch on dark glass only wakes it: the hits of the last lit frame are not used.
    if (s_dirty && (!pro_app_asleep() || !atomic_load(&s_painted))) {   // R9; the hits stay in s_pod.frame for the touch task
        s_dirty = false;
        ht_scene_clear(scene, ht_rgb(HT_THEME_CANVAS));
        s_pod.frame.speech_level = (int)audio_speech_level();
        s_pod.frame.mic_level = (int)pro_rec_loudness();
        const int64_t built = esp_timer_get_time();
        s_pod.waiting_for_host = waiting_for_host();
        pod_ui_render(&s_pod, scene, ms());
        meter_note(&s_scene_build, esp_timer_get_time() - built);
        s_shown = pod_ui_screen_name(&s_pod);
        // Where the touch's time went before the paint (#5491). A touch that took the lock after `asked` has no wait:
        // its own handling is then in the lock wait.
        s_shown_touch = (frame_touch_t){0};
        if (s_touch_us) {
            s_shown_touch.ms = (uint32_t)(s_touch_us / 1000);
            s_shown_touch.wait_us = us_since(s_touch_us, asked);
            s_shown_touch.lock_us = us_since(asked, got);
            s_shown_touch.build_us = us_since(got, esp_timer_get_time());
        }
        s_touch_us = 0;
        fresh = true;
    }
    pro_app_unlock();
#ifndef PRO_APP_ROOM   // the round dial's face paints it, once it has let go of its display
    if (fresh) ph_light_paint();
#endif
    return fresh;
}

static void frames_log(const frame_stats_t *w)
{
    char line[FRAME_STATS_LINE_MAX];
    frame_stats_line(w, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
}

// Whether the lit glass goes dark now (pod_wake.h); a dark one waits for a touch, the button, an alert, the update or the unlock.
static bool dark_due(void)
{
    if (pro_app_asleep()) return false;
    // The stamp before the clock: the touch task stamps the activity without the lock, and a stamp read after the clock could
    // be the newer.
    const bool locked = atomic_load(&s_locked);
    const uint32_t activity = atomic_load(&s_last_activity);
    return pod_wake_dark(locked, ms(), activity);
}

void pro_app_glass_tick(void)
{
    if (!dark_due()) return;   // read without the lock on every pass, decided under it
    if (!enter()) return;
    // A touch, a press or a frame that took the lock first has had its say: judge again.
    const bool dark = dark_due() && pro_app_sleep(PRO_SLEEP_LOCKED);
    pro_app_unlock();
    if (dark) ESP_LOGI(TAG, "glass: locked sleep (untouched 1 min)");
}

// The CPU's minute (#5473), lit or dark: no power meter here, so the Pro's own run-time counters tell the two apart.
// Lit, dark or mixed by which of the awake and asleep seconds grew over the minute. The snapshots are in PSRAM.
static void cpu_minute(const field_measures_t *m)
{
    static EXT_RAM_BSS_ATTR cpu_snapshot_t s_cpu[2];
    static int s_last = -1;
    static uint32_t s_awake_was, s_asleep_was;
    const int now = s_last == 0 ? 1 : 0;
    const int64_t started = esp_timer_get_time();
    cpu_load_sample(&s_cpu[now]);
    const uint32_t sample_us = (uint32_t)(esp_timer_get_time() - started);
    const uint32_t lit = m->awake_s - s_awake_was, dark = m->asleep_s - s_asleep_was;
    s_awake_was = m->awake_s;
    s_asleep_was = m->asleep_s;
    // A snapshot not taken (n 0) at either end makes no minute: its counters would read from boot.
    if (s_last >= 0 && s_cpu[s_last].n && s_cpu[now].n) {
        char line[CPU_LOAD_LINE_MAX];
        cpu_load_line(line, sizeof line, &s_cpu[s_last], &s_cpu[now], lit && dark ? "mixed" : dark ? "dark" : "lit",
                      sample_us);
        ESP_LOGI(TAG, "%s", line);
    }
    s_last = now;
}

static void heartbeat(uint32_t frames, uint32_t raster_max_us, uint32_t frame_max_us)
{
    static uint32_t last;
    const uint32_t now = ms();
    if (!last) {
        last = now;
        return;
    }
    if (now - last < HEARTBEAT_MS) return;
    last = now;
    pro_touch_stats_t touch;
    pro_touch_stats(&touch);
    touch_health_watch(now);
    touch_health_stats_t reads;
    touch_health_stats(&reads);
    const cable_link_stats_t link = cable_link_stats();
    uint32_t send_max_us[CABLE_SENDERS];   // the longest send call per task since the last line (#5475)
    cable_link_sender_max_take(send_max_us);
    uint32_t bad = 0, unknown = 0;
    pro_cable_counters(&bad, &unknown);
    // The host watches this line while the renderer is alive, including while asleep.
    ESP_LOGI(TAG, "alive up=%lus heap=%u/%u psram=%u touches=%lu read_fails=%lu frames=%lu raster_max_us=%lu frame_max_us=%lu stack_free=%u muted=%d isr_rx=%lu ring_drop=%lu seq_gaps=%lu link_rx=%lu link_frames=%lu link_corrupt=%lu link_discarded=%lu link_dropped_logs=%lu link_expired=%lu link_expired_late=%lu link_tx_shed=%lu link_tx_dropped=%lu link_away_max_ms=%lu msg_bad=%lu msg_unknown=%lu%s%s",
             (unsigned long)(now / 1000), (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
             (unsigned long)touch.presses, (unsigned long)touch.read_failures, (unsigned long)frames,
             (unsigned long)raster_max_us, (unsigned long)frame_max_us,
             (unsigned)uxTaskGetStackHighWaterMark(NULL), (int)pro_settings_muted(),
             (unsigned long)link.isr_rx, (unsigned long)link.ring_drop, (unsigned long)pro_cable_seq_gaps(),
             (unsigned long)link.rx_bytes, (unsigned long)link.frames_ok, (unsigned long)link.corrupt_frames,
             (unsigned long)link.discarded_bytes, (unsigned long)link.dropped_logs, (unsigned long)link.expired,
             (unsigned long)link.expired_late, (unsigned long)link.tx_shed, (unsigned long)link.tx_dropped,
             (unsigned long)link.away_max_ms, (unsigned long)bad, (unsigned long)unknown,
             touch.controller_ok ? "" : " TOUCH-DEAD", pro_app_asleep() ? " asleep" : "");
    // On their own line: on the alive line they would push its tail past the cable's 511-byte cut of a log line.
    ESP_LOGI(TAG, "sends touch_send_max_us=%lu render_send_max_us=%lu button_send_max_us=%lu voice_send_max_us=%lu tx_send_max_us=%lu",
             (unsigned long)send_max_us[CABLE_SENDER_TOUCH], (unsigned long)send_max_us[CABLE_SENDER_RENDER],
             (unsigned long)send_max_us[CABLE_SENDER_BUTTON], (unsigned long)send_max_us[CABLE_SENDER_VOICE],
             (unsigned long)send_max_us[CABLE_SENDER_TX]);
    // The touch reads (#5471) and press to read and held reads (#5491), on a line of their own for the same reason
    ESP_LOGI(TAG, "reads touch_reads=%lu touch_read_timeouts=%lu touch_read_max_ms=%lu touch_press_n=%lu "
             "touch_press_avg_us=%lu touch_press_max_us=%lu touch_held_reads_per_s=%lu", (unsigned long)reads.reads,
             (unsigned long)reads.timeouts, (unsigned long)reads.read_max_ms, (unsigned long)reads.press_n,
             (unsigned long)(reads.press_n ? reads.press_sum_us / reads.press_n : 0), (unsigned long)reads.press_max_us,
             (unsigned long)(reads.held_sum_us ? (uint64_t)reads.held_n * 1000000u / reads.held_sum_us : 0));
    field_measures_t measures;
    pro_app_field_measures(&measures);
    ram_telemetry_periodic("alive", &measures);   // the heap checkpoint and the field measures; every tenth time the stacks
    cpu_minute(&measures);
    // The supply's minute read and its line (#5474) run here rather than on a task of its own: this task already wakes
    // once a minute. The read is 10 one-byte I2C transfers (19 if every ADC value is read again) and stops at the first
    // that fails. ESP-IDF 5.5.4 gives one at most ~200 ms: 50 ms each for the bus lock, a bus clear, the command and its
    // event, and a NACK's busy spin and bus clear on the one that fails. So ~2 s at the very worst (~4 s with every
    // retry), inside the 10 s task watchdog this loop is under. Its own crumb, so a hang there is not taken for the
    // render's. Outside pro_app's lock.
    last_words_phase(LW_RENDER, "power.read");
    power_read_supply();
    last_words_phase(LW_RENDER, "render");
    frame_stats_t done;
    if (frame_stats_close(&s_frames, now, &done)) frames_log(&done);
}

uint32_t pro_app_render_pass(void)
{
    static int front;
    static bool painted, panel_on = true;
    static uint32_t frames, raster_max_us, frame_max_us;
    last_words_phase(LW_RENDER, "render");
    pro_app_tick();
    bool fresh = pro_app_take_scene(&s_scene[front ^ 1]);
    uint32_t wake_ms = pro_app_next_wake_ms();
    const int64_t wake_at = esp_timer_get_time() + (int64_t)wake_ms * 1000;
    const bool on = !pro_app_asleep();
    if (on != panel_on) {
        frame_stats_t done;   // asleep is no screen: the dark time counts in no window
        if (frame_stats_close(&s_frames, ms(), &done)) frames_log(&done);
        // Backlit, so "off" is the light: cutting the DSI stream would need a full re-init to come back from.
        pro_display_power(on);
        panel_on = on;
    }
    // A touch or power wake can arrive after `on` was sampled; keep its repaint request until an awake pass.
    const bool force = on && atomic_exchange(&s_force_frame, false);
    // A wake that landed after take_scene found the glass dark and built nothing (#5473): build now, so the first lit
    // frame is the scene of now, never the last one lit before the dark.
    if (force && !fresh) fresh = pro_app_take_scene(&s_scene[front ^ 1]);
    // The first frame goes out on a dark glass too: an image that shows none is rolled back (app_main.c), and a computer
    // that is locked as the Pro starts, or a finger on the side button, may have put the glass to sleep before it.
    if ((on || !atomic_load(&s_painted)) && (fresh || force)) {
        if (!fresh) s_scene[front ^ 1] = s_scene[front];
        const int64_t started = esp_timer_get_time();
        uint32_t pushed_px = 0;
        const uint32_t raster_us = pro_frame_present(painted && !force ? &s_scene[front] : NULL, &s_scene[front ^ 1], &pushed_px);
        const uint32_t frame_us = (uint32_t)(esp_timer_get_time() - started);
        if (pushed_px) {   // a scene identical to the last one paints nothing: it is no frame, and its few microseconds of damage compare must not
            if (raster_us > raster_max_us) raster_max_us = raster_us;   // dilute the heartbeat's frame count or hide the slowest real frame
            if (frame_us > frame_max_us) frame_max_us = frame_us;
            frames++;
            frame_stats_t done;
            if (frame_stats_frame(&s_frames, s_shown, ms(), raster_us, frame_us, pushed_px, fresh ? s_shown_touch : (frame_touch_t){0}, &done)) frames_log(&done);
        }
        front ^= 1;
        painted = true;
        atomic_store(&s_painted, true);
        wake_lit();
    } else if (fresh) {
        front ^= 1;
        painted = false;
    }
    pro_app_glass_tick();
    // The awake minutes of each hour (#5465's measure; since #5553 60 while the computer is unlocked, few while
    // locked).
    static pod_wake_hour_t awake_hour;
    unsigned awake_min;
    if (pod_wake_hour(&awake_hour, !pro_app_asleep(), ms(), &awake_min)) ESP_LOGI(TAG, "glass: awake %u min in the last hour", awake_min);
    heartbeat(frames, raster_max_us, frame_max_us);
    // Painting used part of this frame's budget: waiting the whole interval again would halve the pet's cadence.
    const int64_t remaining = (wake_at - esp_timer_get_time() + 999) / 1000;
    wake_ms = remaining > 0 ? (uint32_t)remaining : 1;
    return wake_ms > 1000 ? 1000 : wake_ms;
}

static void render_task(void *arg)
{
    (void)arg;
    // Under the task watchdog: a render task that stops turning (a blocked panel call) is a reboot whose reason and
    // last log lines come back over the cable (last_words.c), not a frozen glass.
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    cable_link_sender(CABLE_SENDER_RENDER);
    for (;;) {
        ESP_ERROR_CHECK(esp_task_wdt_reset());
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(pro_app_render_pass()));
    }
}

#ifdef PRO_APP_ROOM
// The round dial's start (pro_app.h): its own task draws and is told of a change, and its own files have the glass.
size_t pro_app_room_size(void) { return sizeof *s_room; }
void pro_app_begin(void *room, void *renderer)
{
    if (!s_lock) s_lock = xSemaphoreCreateRecursiveMutex();
    pro_app_lock();
    s_room = room;
    s_renderer = renderer;
    pro_app_test_reset();   // nothing of the room before this one
    s_closed = false;
    pro_app_unlock();
}

bool pro_app_end(void)
{
    pro_app_lock();
    const bool first = !s_closed;
    s_closed = true;   // no clip and no recording begins from here
    if (first) clip_forget();
    pro_app_unlock();
    if (first) pro_voice_link_lost();   // the computer has begun a session without him: it is told nothing
    pro_app_lock();
    // The speaker reads the clip in the room without the lock, until it says that it has let go.
    const bool free = s_closed && !audio_speaking() && !pro_rec_active();
    if (free) {
        s_room = NULL;
        s_renderer = NULL;
    }
    pro_app_unlock();
    return free;
}
#endif

void pro_app_set_brightness(uint8_t level) { pro_display_set_brightness(level); }

// Live's pictures are unpacked while the light draws its first, on the other core and behind all that has a deadline: before a hand can have reached Live.
static void unpack_task(void *arg)
{
    (void)arg;
    const int64_t began = esp_timer_get_time();
    pod_key_unpack();
    if (pod_key_ready()) ESP_LOGI(TAG, "live: its keys are there, unpacked in %lu ms", (unsigned long)((esp_timer_get_time() - began) / 1000));
    else ESP_LOGE(TAG, "live: its keys do not unpack: it stays dark");
    vTaskDelete(NULL);
}

void pro_app_start(void)
{
    if (s_started) return;
    s_started = true;
    s_lock = xSemaphoreCreateRecursiveMutex();
    assert(s_lock);
    pod_ui_init(&s_pod);
    s_dirty = true;
    pro_frame_init();
    pro_display_set_brightness(config_load_brightness());
    pro_app_bump_activity();
    (void)fw_update_unconfirmed();   // the image's state, read here at boot rather than by the first beep's task
    BaseType_t ok = xTaskCreatePinnedToCore(render_task, "pro_render", STACK_RENDER, NULL, 3, &s_renderer, 1);   // after every task of sound, touch and cable
    assert(ok == pdPASS);
    ok = xTaskCreatePinnedToCore(unpack_task, "live_art", STACK_UNPACK, NULL, 1, NULL, 0);
    assert(ok == pdPASS);
    (void)ok;
    ESP_LOGI(TAG, "app up: Pod, render stack %d B", STACK_RENDER);
}

// ---- firmware update (sys/fw_update.c calls these, from the cable task) -----------------------------------------

static void ota_screen(const char *from, const char *to, int pct, bool restarting)
{
    if (!enter()) return;
    pod_ui_ota(&s_pod, from, to, pct, restarting);
    atomic_store(&s_updating, pct >= 0);
    change();
    pro_app_unlock();
}

bool pro_app_begin_update_gate(void)
{
    if (!enter()) return false;
    atomic_store(&s_updating, true);   // first: a voice start that opens after this sees it and backs out
    const bool busy = pro_voice_open() || pro_voice_start_pending();
    if (busy) atomic_store(&s_updating, false);
    pro_app_unlock();
    return !busy;
}

// The offer was refused before accept: no screen was shown, so no notice either; voice may start again.
void pro_app_end_update_gate(void)
{
    if (!enter()) return;
    if (!pod_ui_updating(&s_pod)) atomic_store(&s_updating, false);
    pro_app_unlock();
}

void fw_update_ui_begin(const char *from, const char *to)
{
    if (!enter()) return;
    clip_drop();   // the speaker and the flash writes do not share the board's supply
    pro_app_unlock();
    snprintf(s_ota_from, sizeof s_ota_from, "%s", from ? from : "");
    snprintf(s_ota_to, sizeof s_ota_to, "%s", to ? to : "");
    ota_screen(s_ota_from, s_ota_to, 0, false);
    pro_app_wake(PRO_WAKE_UPDATE);   // a dark glass lights for it, and stays lit (pro_app_sleep refuses)
}
void fw_update_ui_pct(int pct) { ota_screen(s_ota_from, s_ota_to, pct < 0 ? 0 : pct, false); }
void fw_update_ui_restarting(const char *to)
{
    snprintf(s_ota_to, sizeof s_ota_to, "%s", to ? to : "");
    ota_screen(s_ota_from, s_ota_to, 100, true);
}
void fw_update_ui_failed(void)
{
    if (!enter()) return;
    pod_ui_ota(&s_pod, "", "", -1, false);   // the screen under it comes back
    atomic_store(&s_updating, false);
    pod_ui_notice_bad(&s_pod, "Update failed \xc2\xb7 trying again later", ms());
    change();
    pro_app_unlock();
    pro_app_bump_activity();
}

// After fw_mark_valid: if this boot is the first of an update, say so once the cable is up.
static void show_updated(void)   // under the lock, linked
{
    char text[48];
    snprintf(text, sizeof text, "Updated to %s", s_updated);
    s_updated[0] = 0;
    pod_ui_notice(&s_pod, text, ms());
    change();
}

void pro_app_note_update(void)
{
    char version[24];
    if (!fw_was_updated(version, sizeof version)) return;
    if (!enter()) return;
    snprintf(s_updated, sizeof s_updated, "%s", version);
    if (s_linked) show_updated();
    pro_app_unlock();
}

bool pro_app_wait_first_frame(uint32_t timeout_ms)
{
    for (uint32_t waited = 0; !atomic_load(&s_painted); waited += 20) {
        if (waited >= timeout_ms) return false;
        vTaskDelay(pdMS_TO_TICKS(20));
    }
    return true;
}

// ---- host test seams ------------------------------------------------------------------------------------

pod_ui_t *pro_app_test_pod(void) { return &s_pod; }
const char *pro_app_test_blocked(const char *agent) { return block_reason(agent, NULL); }

bool pro_app_test_take_dirty(void)
{
    pro_app_lock();
    const bool dirty = s_dirty;
    s_dirty = false;
    pro_app_unlock();
    return dirty;
}

void pro_app_test_reset(void)
{
    s_wake_us = 0;
    atomic_store(&s_wake_pending, false);
    if (!s_lock) s_lock = xSemaphoreCreateRecursiveMutex();
    pod_ui_init(&s_pod);
    memset(s_info, 0, sizeof s_info);
    memset(s_busy, 0, sizeof s_busy);
    memset(s_quest, 0, sizeof s_quest);
    memset(s_alerted, 0, sizeof s_alerted);
    s_mach_n = 0;
    s_linked = s_session = false;
    s_dirty = true;
    s_fxn = 0;
    s_want.on = s_beginning = s_end_pending = false;
    s_begin_upload[0] = 0;
    s_over = s_line_over = NULL;
    s_untold.over = NULL;
    s_line_offered = s_result_arriving = false;
    s_came_ms = s_news_by = 0;
    s_list_held = s_list_whole = 0;
    clip_forget();
    s_gone_upload[0] = 0;
    s_voice_agent[0] = 0;
    s_beepq = s_wakeq = s_beep_set = false;
    s_libq.on = false;
    s_sweep_offset = 0;
    s_sweep_try_ms = 0;
    s_lib_request = 0;
    s_lib_asked_ms = 0;
    s_lib_pending = false;
    atomic_store(&s_asleep, false);
    atomic_store(&s_locked, false);
    pro_app_bump_activity();
    s_next_display_request = 0;
    s_awake_ms = s_asleep_ms = 0;
    s_span_since_ms = clock_ms();
    memset(s_wakes, 0, sizeof s_wakes);
    memset(s_sleeps, 0, sizeof s_sleeps);
    s_deferred = 0;
    meter_take(&s_lock_wait);
    meter_take(&s_lock_hold);
    meter_take(&s_scene_build);
    atomic_store(&s_force_frame, false);
    atomic_store(&s_updating, false);
    atomic_store(&s_painted, false);
    s_updated[0] = 0;
}
