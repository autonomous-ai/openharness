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
#define FX_MAX 4                    // effects queued under the lock until leave()
#define SCROLL_MAX 16               // recap-scroll reports queued by the touch task
#define SWEEP_RETRY_MS 1000         // a request that could not be sent
#define SWEEP_STALL_MS 3000         // a request nobody answered
#define CHIEF "@chief"              // the agent id of what the person says to Chief
#define CHIEF_LISTEN_MS 20000u      // the open microphone closes after this much silence
#define CHIEF_PAUSE_MS 1050u        // a pause this long ends what the person says to Chief
#define CHIEF_HUSH_MS 450u          // one this long may: the computer begins on it, and drops that if they go on
#define CHIEF_THINK_MS 60000u       // a think nobody answered ends
#define CHIEF_TURN_MS 180u          // from the end of a clip to the microphone
#define CHIEF_LATE_MS 5000u         // a microphone that could not open for this long stays shut

// Pod's model, scenes and tables. All in PSRAM: the model alone is ~130 KB, two scenes of 192 runs ~80 KB (R18).
static EXT_RAM_BSS_ATTR pod_ui_t s_pod;
static EXT_RAM_BSS_ATTR ht_scene_t s_scene[2];
static EXT_RAM_BSS_ATTR pod_roster_row_t s_rows[POD_AGENTS_MAX];   // not on the cable_link stack (P9)
static EXT_RAM_BSS_ATTR struct { char id[ID_MAX], machine_id[ID_MAX]; } s_info[POD_AGENTS_MAX];   // the roster's machine ids
static EXT_RAM_BSS_ATTR char s_busy[POD_AGENTS_MAX][ID_MAX];       // agents in a live turn ("" = free slot)
static EXT_RAM_BSS_ATTR char s_quest[POD_AGENTS_MAX][ID_MAX];      // agents with an open question
// Its request id by s_quest's slot ("" unknown: one of 64 B or more, which no close can name).
static EXT_RAM_BSS_ATTR char s_quest_req[POD_AGENTS_MAX][64];
// Agents whose open question already woke the glass, and a hash of its prompt. A link drop does not clear it: the daemon
// re-sends the open question after the relink and that must not beep again. A close (answered, withdrawn) clears it.
static EXT_RAM_BSS_ATTR char s_alerted[POD_AGENTS_MAX][ID_MAX];
static uint32_t s_alerted_h[POD_AGENTS_MAX];
static EXT_RAM_BSS_ATTR cable_machine_t s_mach[CABLE_MAX_MACHINES];
static int s_mach_n;
// A needs frame's rows and a whole text, cleaned: static, as neither fits the cable_link task's 1 KB frames.
static EXT_RAM_BSS_ATTR ht_need_t s_need_rows[HT_NEEDS_MAX];
static EXT_RAM_BSS_ATTR char s_need_text[HT_NEEDS_TEXT_BYTES];

static SemaphoreHandle_t s_lock;
static TaskHandle_t s_renderer;
static bool s_started, s_linked, s_dirty;
static bool s_session;   // a session is up: s_linked holds what the screen shows through a gap of up to 15 s without one

static pod_out_t s_fxq[FX_MAX];
static int s_fxn;
// Under the lock: a voice start is queued or its pro_voice_begin has not returned. Until then no voice is no voice yet,
// not none: the tick's R11 leaves Talk and a Reply alone.
static bool s_begin_pending;
// Under the lock: the end of a voice is queued and pro_voice_end has not returned. The voice still reads as recording.
static bool s_end_pending;
static char s_begin_upload[24];   // the id the last begin records under (settle makes it; voice_begin_effect and a reply read it)
// Under the lock: pro_app_voice_result has closed the voice (or is about to) and has not applied the result yet. The
// voice closes without the lock (pro_voice.h), so a tick in that gap would see a Reply or Talk with no voice behind it;
// its R11 leaves them to the result. Set and cleared only inside pro_app_voice_result and voice_reached, on the cable_link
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

typedef struct { ht_scroll_phase_t phase; int dy, velocity; } scroll_ev_t;
static scroll_ev_t s_sq[SCROLL_MAX];
static int s_sqn;

static atomic_bool s_asleep, s_force_frame;
static atomic_bool s_updating, s_painted;   // a firmware image is being written (mirrors pod_ui_updating, readable without the lock); the first frame is out
static char s_ota_from[24], s_ota_to[24];   // the update screen's versions, set at its begin
static char s_updated[24];                  // "Updated to X": set by pro_app_note_update, shown (3 s) once the cable is up
// The glass's two clocks (pod_wake.h). s_last_activity: the last touch, press or wake (pro_app_wake, the glass lit or
// not), or a recording or the update under way; the locked minute counts from it. s_change_ms: the last change
// (noticed()); the 10 minutes to the rest screen count from it. s_locked: the computer locked, its `sleep` come and no
// `wake`, session end or new session since (#5553).
static atomic_uint s_last_activity, s_change_ms;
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

// Mark the scene stale and wake the renderer (UH change()).
static void change(void)
{
    s_dirty = true;
    if (s_renderer) xTaskNotifyGive(s_renderer);
}

// After any feed: queue its effect for leave(), then redraw if the model or the stack moved (UH pod_settle).
static void settle(pod_out_t o)
{
    if (o.fx != POD_FX_NONE && s_fxn < FX_MAX) {
        s_fxq[s_fxn++] = o;
        if (o.fx == POD_FX_VOICE_BEGIN) {   // in the lock that put Talk or the Reply up
            s_begin_pending = true;
            // The recording's id, made before its voice.begin goes out (#5666): the cable still holds the last turn's id
            // until then, and that turn's late reply must not end this one (pro_app_voice_result).
            snprintf(s_begin_upload, sizeof s_begin_upload, "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
        }
        if (o.fx == POD_FX_VOICE_END) s_end_pending = true;
    }
    (void)pod_ui_start(&s_pod, ms());   // Show the board before the first roster or desktop focus can arrive.
    if (pod_ui_take_changed(&s_pod)) change();
}

static void voice_begin_effect(const char *agent, const char *row);
static void voice_end_effect(void);
static void voice_abort(void);
static void voice_reached(const char *agent);
static bool clarify_effect(const char *agent, const char *row);
static bool pick_effect(const char *row, const char *key);
static bool ask_effect(const char *agent, const char *ask);
static void send_library(uint32_t request, int offset);
// Activity time for power management. A new row never takes over the display.
static void noticed(void)
{
    atomic_store(&s_change_ms, ms());
}

// An alert for someone else's screen (the caller holds the lock): wake the glass, and beep unless one was queued in the last
// POD_BEEP_COALESCE_MS. Quiet over the update: the Inbox has it. A change, noticed under this lock: a touch that takes
// the lock before the wake must not find the clock still over the banner.
static void alert_locked(void)
{
    if (pod_ui_updating(&s_pod)) return;
    noticed();
    s_wakeq = true;
    const uint32_t now = ms();
    if (!s_beep_set || (int32_t)(now - s_beep_ms) >= POD_BEEP_COALESCE_MS) {
        s_beep_set = true;
        s_beep_ms = now;
        s_beepq = true;
    }
}

// False: a person's action the link was too busy to take (#5475), which leave() shows as "Not sent": an open, an app
// pick, a ✕, a Clarify or a menu's Send (whose buttons also come back). Voice says its own failure.
// Not inlined into leave(): its effects' locals would sit in leave's frame, which every entry's caller carries (1 KB cap).
__attribute__((noinline)) static bool perform(const pod_out_t *o)
{
    switch (o->fx) {
    case POD_FX_AGENT_OPEN: return pro_cable_send_open(o->agent, o->row, o->swipe);   // agent.open, as the desktop's button (P3)
    case POD_FX_VOICE_BEGIN: voice_begin_effect(o->agent, o->row); break;
    case POD_FX_VOICE_END: voice_end_effect(); break;
    case POD_FX_VOICE_ABORT: voice_abort(); break;
    case POD_FX_APP_PICK: return pro_cable_send_app_pick(o->agent);
    case POD_FX_CLARIFY: return clarify_effect(o->agent, o->row);
    // One that does not go changes nothing more than the notice: the row stays gone on this Pro until the next frame.
    case POD_FX_NEEDS_IGNORE: return pro_cable_needs_ignore(o->row);
    case POD_FX_NEEDS_PICK: return pick_effect(o->row, o->agent);
    case POD_FX_ASK: return ask_effect(o->agent, o->row);
    case POD_FX_NONE: break;
    }
    return true;
}

// The entries read on the Pod, told to the host with no lock held. A frame of its own (448 B of receipts), taken after
// leave()'s effects: leave() keeps the effect queue on its frame, and the 1 KB cap is per function.
__attribute__((noinline)) static void send_reads(void)
{
    pod_read_out_t reads[POD_READS_MAX];
    pro_app_lock();
    const int n = pod_ui_take_reads(&s_pod, reads, POD_READS_MAX);
    pro_app_unlock();
    for (int i = 0; i < n; i++) (void)pro_cable_send_notif_read(reads[i].agent, reads[i].token);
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
    // Whole texts to ask (needs.text), their retry included: taken at every leave, the tick's too, so it runs while the glass sleeps.
    char asks[2][16];
    const int ask_n = pod_ui_take_text_asks(&s_pod, ms(), asks);
    // Whether a voice is open, for the pet's hold (pod_ui_voice_out). Read at every entry's end, so the voice's own
    // begin, result, abort and link drop tell it at once, and a close pro_voice made alone (its 65 s wait) by the tick's.
    if (pod_ui_voice_out(&s_pod, pro_voice_open())) change();
    pro_app_unlock();
    bool sent = true;
    for (int i = 0; i < n; i++) sent &= perform(&q[i]);
    if (!sent) pro_app_notice("Not sent");   // never a person's action lost quietly (#5475)
    // Read receipts and whole-text asks are no action: a full queue drops them (the text is asked again), unsaid.
    send_reads();
    for (int i = 0; i < ask_n; i++) (void)pro_cable_needs_text(asks[i]);
    if (wake) pro_app_wake(PRO_WAKE_ALERT);   // an alert: light a dark glass so its banner is seen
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
#define CLIP_START_BYTES 8000   // 250 ms
static EXT_RAM_BSS_ATTR int16_t s_clip_pcm[16 * AUDIO_SAMPLE_RATE];
static struct { uint32_t id, held, total, came_ms; bool listen, cut, ok; } s_clip;
static atomic_int s_clip_at;
static uint32_t s_invited_ms;   // when Chief's words opened the microphone: its silence is counted from here

static uint32_t stamp(void) { const uint32_t now = ms(); return now ? now : 1; }   // 0 is "never" in the model's times

// Chief can be heard: a session with it is up, and the glass is lit and not an update's.
static bool chief_awake(void)
{
    return s_pod.model.chief.ready && s_linked && !s_pod.ota && !pro_app_asleep() && !atomic_load(&s_locked);
}

// The microphone Chief's own words opened has heard nothing yet: Chief may add to them.
static bool unheard(void)
{
    const struct pod_chief *c = &s_pod.model.chief;
    return c->recording && c->invited && !c->direct[0] && !c->first_sound;
}

// The person is talking: to Chief, or to an agent on Live (a note on its way has left the microphone).
static bool talking(void) { return s_pod.model.chief.recording && !s_pod.model.chief.sending && !unheard(); }

// Nobody is to hear the clip any more: what is still to come of it is refused. One that began, or could, ends as not played.
static void clip_drop(void)
{
    audio_silence();
    if (atomic_load(&s_clip_at) == CLIP_COMING) atomic_store(&s_clip_at, CLIP_NONE);
    s_clip.cut = true;
}

static void clip_forget(void)
{
    audio_silence();
    memset(&s_clip, 0, sizeof s_clip);
    atomic_store(&s_clip_at, CLIP_NONE);
}

bool pro_app_chief_ready(void)
{
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    if (!c->ready && s_linked) {
        if (atomic_load(&s_clip_at) == CLIP_OVER) clip_forget();   // this Chief counts its clips from the start again
        c->ready = true;
        change();
    }
    const bool quiet = c->quiet;
    pro_app_unlock();
    return quiet;
}

void pro_app_chief_gone(void)
{
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    if (c->ready) {
        clip_drop();
        c->ready = false;
        c->thinking = c->speaking = c->again = false;
        c->waiting = 0;
        c->listen_at = 0;
        if (!c->direct[0]) c->recording = false;
        change();
    }
    // Words to it, being said or on their way, have nobody to hear them. A note to an agent goes on.
    const bool words = !strcmp(s_voice_agent, CHIEF) && pro_voice_open();
    pro_app_unlock();
    if (words) voice_abort();
}

void pro_app_chief_light(int waiting)
{
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    if (s_linked && c->waiting != waiting) {
        c->waiting = (uint8_t)waiting;
        change();
    }
    pro_app_unlock();
}

void pro_app_chief_keys(const char *const ids[], int n)
{
    pro_app_lock();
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
    if (changed && c->team && !s_pod.down && !c->recording && !c->sent_until &&
        !(s_pod.nav.team_id[0] ? s_pod.nav.members_y : s_pod.nav.live_y)) {
        pod_live_arrange(&s_pod.model);
        change();
    }
    pro_app_unlock();
}

// Chief's answer proves its words reached it, when their own voice.transcript was lost (as #5173 for an agent's turn).
static void chief_heard(void)
{
    pro_app_lock();
    const bool chief = !strcmp(s_voice_agent, CHIEF);
    pro_app_unlock();
    if (chief && pro_voice_waiting()) pro_voice_close();
}

void pro_app_chief_say(uint32_t id, bool answer, bool listen)
{
    if (answer) chief_heard();
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    const int at = atomic_load(&s_clip_at);
    const bool speaking = at == CLIP_READY || at == CLIP_PLAYING;
    // The words a thinking light waits for: the answer, or any after a touch. Else Chief speaks first, which never goes
    // over the person: not while they talk or touch.
    const bool wanted = c->thinking ? answer || c->asked : !answer && !c->quiet && !s_pod.down;
    const bool take = wanted && !speaking && !talking() && chief_awake();
    const bool again = id == s_clip.id && at != CLIP_NONE;
    if (again) {
        s_clip.listen = listen;   // known with its last sentence. A clip that is over stays over.
    } else if (take) {
        s_clip.id = id;
        s_clip.held = s_clip.total = 0;
        s_clip.listen = listen;
        s_clip.cut = s_clip.ok = false;
        atomic_store(&s_clip_at, CLIP_COMING);
        if (c->thinking) c->started = ms();   // its bytes have a minute of their own
    } else if (c->thinking && wanted) {   // no other answer comes
        c->thinking = false;
        change();
    }
    pro_app_unlock();
    if (!take && !again) ESP_LOGI(TAG, "chief: clip %lu not taken", (unsigned long)id);
}

int pro_app_chief_audio(uint32_t id, uint32_t offset, uint32_t total, const uint8_t *pcm, unsigned bytes)
{
    // Only the last frame has the total, and it may have no sound with it.
    if (!id || ((bytes | total | offset) & 1) || offset > sizeof s_clip_pcm || bytes > sizeof s_clip_pcm - offset ||
        (total ? total != offset + bytes : !bytes)) return -1;
    pro_app_lock();
    int holds = -1;
    if (talking() && atomic_load(&s_clip_at) == CLIP_COMING) atomic_store(&s_clip_at, CLIP_NONE);   // they began meanwhile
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

// Under the lock: the clip is over. The cable's reader tells the computer at its next tick.
static void clip_end(bool played)
{
    struct pod_chief *c = &s_pod.model.chief;
    s_clip.ok = played && !s_clip.cut;
    // `speaking` is cleared by the finger that cut Chief off: the microphone is then theirs to open.
    if (s_clip.ok && c->speaking && s_clip.listen && chief_awake()) c->listen_at = stamp() + CHIEF_TURN_MS;
    c->speaking = false;
    atomic_store(&s_clip_at, CLIP_ENDED);
    change();
}

uint32_t pro_app_chief_played(bool *ok)
{
    const int seen = atomic_load(&s_clip_at);
    // A clip that could begin waits for a chime to end, and for the clip before it to leave the speaker.
    if (seen != CLIP_ENDED && !(seen == CLIP_READY && !audio_speaking() && !audio_beep_active())) return 0;
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    uint32_t id = 0;
    if (seen == CLIP_READY && unheard()) {   // it comes before the person's words, and its own `listen` opens the microphone again
        c->recording = false;
        change();
        pro_app_unlock();
        voice_abort();
        return 0;
    }
    if (atomic_load(&s_clip_at) == CLIP_READY && !talking() && pro_rec_recording()) {   // that microphone is still closing
        pro_app_unlock();
        return 0;
    }
    if (atomic_load(&s_clip_at) == CLIP_READY) {
        if (!s_clip.cut && !talking() && audio_speak(s_clip_pcm, s_clip.held / 2, s_clip.total != 0)) {
            c->thinking = false;
            c->speaking = true;
            atomic_store(&s_clip_at, CLIP_PLAYING);
            change();
        } else {
            if (!s_clip.cut) c->thinking = false;   // the speaker did not take the answer
            clip_end(false);
        }
    }
    if (atomic_load(&s_clip_at) == CLIP_ENDED) {
        atomic_store(&s_clip_at, CLIP_OVER);
        *ok = s_clip.ok;
        id = s_clip.id;
    }
    pro_app_unlock();
    return id;
}

void pro_app_chief_end(bool missed)
{
    chief_heard();
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    if (c->thinking) {
        c->thinking = false;
        clip_drop();
        // A room noise ended the turn: the microphone Chief's words had opened goes on for the rest of its silence.
        if (missed && !c->asked && c->invited && ms() - s_invited_ms < CHIEF_LISTEN_MS && chief_awake()) {
            c->listen_at = stamp();
            c->again = true;
        }
        change();
    }
    pro_app_unlock();
}

void pro_app_chief_sent(void)
{
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    // Never over an open microphone: the green would hide it, and read as the words being said right now.
    if (chief_awake() && !c->team && !c->recording) {
        c->sent_at = stamp();
        change();
    }
    pro_app_unlock();
}

void pro_app_chief_volume(int percent) { audio_speech_volume((unsigned)percent); }

void pro_app_chief_disconnect(void)
{
    // The board survives a short unplug. Recordings and delayed taps belong to the session that opened them, even when
    // the same computer returns.
    pro_app_lock();
    struct pod_chief *c = &s_pod.model.chief;
    // A capped Live note can still be waiting for its receipt after the tile closed.
    const bool upload = c->recording || s_begin_pending || pro_voice_open();
    if (upload) s_begin_upload[0] = 0;
    s_session = false;
    clip_forget();
    *c = (struct pod_chief){.quiet = c->quiet};
    s_pod.chief_op = NULL;
    memset(s_pod.model.familiar, 0, sizeof s_pod.model.familiar);
    (void)pod_ui_touch_cancel(&s_pod);
    (void)pod_nav_act(&s_pod.nav, &s_pod.model, POD_A_TABS, 0, ms());
    change();
    pro_app_unlock();
    if (upload) pro_voice_link_lost();
}

// A control the person's touch made, sent after the lock. One the link did not take leaves the light as it was.
static void chief_control(const char *op, uint32_t id, const char *agent)
{
    if (!op || pro_cable_chief(op, id, agent)) return;
    ESP_LOGW(TAG, "chief: %s not sent", op);
    if (strcmp(op, "next")) return;
    pro_app_lock();
    s_pod.model.chief.thinking = false;
    change();
    pro_app_unlock();
}

static void show_updated(void);

// ---- the link -------------------------------------------------------------------------------------------

void pro_app_link(bool up, const char *machine)
{
    (void)machine;
    if (!up) pro_voice_link_lost();   // the cable is dead: end the recording without telling the daemon (P7)
    pro_app_lock();
    const uint32_t asks_failed = s_pod.asks_failed;
    if (!up) {
        // A drop clears everything the daemon told us: no busy agent outlives its link (owner decision 1), a sweep
        // is abandoned and the next link starts it again from offset 0.
        s_linked = s_session = false;
        clip_forget();
        s_pod.model.chief = (struct pod_chief){.quiet = s_pod.model.chief.quiet};
        memset(s_pod.model.familiar, 0, sizeof s_pod.model.familiar);
        // Nobody will send the unlock's `wake`: the Pro forgets the lock, and a glass lit again stays lit (#5553).
        atomic_store(&s_locked, false);
        memset(s_busy, 0, sizeof s_busy);
        memset(s_quest, 0, sizeof s_quest);
        s_mach_n = 0;
        s_lib_pending = false;
        s_sweep_offset = 0;
        s_libq.on = false;
        (void)pod_ui_link(&s_pod, false);   // the effect is moot: its abort would target a dead cable
        settle((pod_out_t){0});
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
        if (was) settle(pod_ui_apps(&s_pod, NULL, 0, "", ms()));
        const pod_out_t fx = pod_ui_link(&s_pod, true);
        // Another computer: look the library up again, from a fresh walk. The last computer's half-walked one would keep
        // its page marks (its agents past this one's first page) and hold the request back for the 1 s retry.
        if (was) {
            pod_ui_sweep_abort(&s_pod);
            s_pod.sweep.restart = true;
        }
        settle(fx);
        if (s_updated[0]) show_updated();   // the first screen the new image shows with a cable (owner, 2026-10-11): "Updated to X.Y.Z", 3 s
    }
    const bool ask_lost = s_pod.asks_failed != asks_failed;   // the drop forgot the ask out (pod_ui_link)
    change();
    leave();
    if (ask_lost) ESP_LOGW(TAG, "ask: failed (link)");
}

// The unplug took the request in flight and pro_cable drops the page the daemon sends unasked, so a turn that ended
// while unplugged would show only at the next sweep, up to POD_SWEEP_MS later. A half-walked sweep starts over: its
// next page was never answered.
void pro_app_relink(void)
{
    pro_app_lock();
    s_session = true;
    atomic_store(&s_locked, false);   // a session starts: the lock was the last one's word, as pro_app_link's (#5553)
    s_lib_pending = false;
    s_sweep_offset = 0;
    pod_ui_sweep_abort(&s_pod);
    s_pod.sweep.restart = true;
    pro_app_unlock();
}

void pro_app_link_hint(pod_link_hint_t hint)
{
    pro_app_lock();
    pod_ui_link_hint(&s_pod, hint);
    settle((pod_out_t){0});
    leave();
}

// ---- roster, tabs, library ------------------------------------------------------------------------------

void pro_app_agents(const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open)
{
    pro_app_lock();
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
    // The view before the roster's nav sync: whether Home lists tabs or app cards is settled on this frame, not the next.
    pod_model_view(&s_pod.model, machine_view, tab_open);
    settle(pod_ui_roster(&s_pod, s_rows, m));
    leave();
}

void pro_app_swarms(const cable_swarm_t *items, int n, const cable_swarm_members_t *members, const char *selected,
                    const cable_tile_t *tiles, int tile_n)
{
    pro_app_lock();
    pod_model_clock(&s_pod.model, ms());   // the focus echo window is measured on this clock, which otherwise stands still while the glass sleeps
    settle(pod_ui_swarms(&s_pod, items, n, members, selected, tiles, tile_n));   // every frame, changed or not (P12)
    leave();
}

// Through the glue, which syncs the nav: a picked app's room opens on the frame that shows its ring. The model bumps its
// revision only on a change, so settle redraws only then: the same list again costs nothing.
void pro_app_apps(const cable_app_t *rows, int n, const char *shown)
{
    pro_app_lock();
    settle(pod_ui_apps(&s_pod, rows, n, shown, ms()));
    leave();
}

void pro_app_apps_switch(bool on)
{
    pro_app_lock();
    settle(pod_ui_apps_switch(&s_pod, on));
    leave();
}

_Static_assert(sizeof(pro_library_row_t) == sizeof(pod_library_row_t) &&
               offsetof(pro_library_row_t, id) == offsetof(pod_library_row_t, id) &&
               offsetof(pro_library_row_t, name) == offsetof(pod_library_row_t, name) &&
               offsetof(pro_library_row_t, engine) == offsetof(pod_library_row_t, engine) &&
               offsetof(pro_library_row_t, machine) == offsetof(pod_library_row_t, machine) &&
               offsetof(pro_library_row_t, status) == offsetof(pod_library_row_t, status) &&
               offsetof(pro_library_row_t, age_s) == offsetof(pod_library_row_t, age_s),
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
    pro_app_lock();
    if (s_lib_request == request) s_lib_pending = false;   // retried on the next tick
    pro_app_unlock();
}

void pro_app_library(const pro_library_row_t *rows, int count, int offset, int total)
{
    pro_app_lock();
    s_lib_pending = false;
    const pod_library_row_t *lib = (const pod_library_row_t *)rows;
    const uint32_t now = ms();
    pod_out_t fx = {0};
    // pro_cable delivers only the reply to the latest request, so a page that arrives while a sweep runs is its page.
    if (s_linked && pod_ui_sweeping(&s_pod)) {
        const int next = pod_ui_library_page(&s_pod, lib, count, offset, total, now, &fx);
        s_sweep_offset = next < 0 ? 0 : next;
        if (next >= 0) {
            s_sweep_try_ms = now;
            queue_library(next, now);
        }
    } else {
        fx = pod_ui_library_rows(&s_pod, lib, count, now);   // a page someone else asked for: status and roster only
    }
    // A row the model now holds as out of its turn ends the turn here too: its turn.done may have been lost while
    // unplugged inside the relink's hold, which keeps s_busy, and the next turn.started must start a new clock (R1).
    for (int i = 0; i < count; i++) {
        const pod_agent_t *pa = pod_id_ok(lib[i].id) ? pod_model_find(&s_pod.model, lib[i].id) : NULL;
        if (pa && pa->state != POD_WORKING && pa->state != POD_ASKING) pod_id_set_remove(s_busy, lib[i].id);
    }
    settle(fx);
    leave();
}

void pro_app_context(const char *id, const char *machine, const char *project, const char *branch, const char *engine)
{
    (void)id; (void)machine; (void)project; (void)branch; (void)engine;   // owner decision 4: nothing shows it yet
}

void pro_app_machines(const cable_machine_t *rows, int count, const char *selected)
{
    (void)selected;
    pro_app_lock();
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
    if (word[0]) settle(pod_ui_turn(&s_pod, id, "verb", word, model_elapsed(id), now));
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
            noticed();
            settle(pod_ui_turn(&s_pod, id, "started", "", 0, now));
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
        settle(pod_ui_turn(&s_pod, id, "activity", clean, has_elapsed ? elapsed_s : model_elapsed(id), now));
    } else if (!strcmp(kind, "step")) {
        // R4: only into a live turn, by the model's own state; a step after turn.done must not revive the agent.
        const pod_agent_t *pa = pod_model_find(&s_pod.model, id);
        if (text && text[0] && pa && pa->state == POD_WORKING)
            settle(pod_ui_turn(&s_pod, id, "step", text, (int)pa->elapsed_s, now));
    } else if (!strcmp(kind, "done") || !strcmp(kind, "error")) {
        noticed();
        pod_id_set_remove(s_busy, id);
        settle(pod_ui_turn(&s_pod, id, kind, "", 0, now));
        if (!strcmp(kind, "error")) {   // a failure is always an alert, whatever the daemon's tiers say
            if (pod_ui_notify_text(&s_pod, id, POD_TIER_ALERT, text && text[0] ? text : "The turn failed", false, !pro_app_asleep(), now)) alert_locked();
            change();
        }
    }
    return false;
}

void pro_app_turn(const char *id, const char *kind, const char *text, int elapsed_s)
{
    if (!pod_id_ok(id) || !kind) return;
    pro_app_lock();
    const bool reached = turn_locked(id, kind, text, elapsed_s);
    leave();
    if (reached) voice_reached(id);   // no lock held: it closes the voice (pro_voice.h)
}

void pro_app_turn_stats(const char *id, int tests_passed, int tests_failed, int commits, int tokens_in, int tokens_out)
{
    if (!pod_id_ok(id)) return;
    pro_app_lock();
    settle(pod_ui_turn_stats(&s_pod, id, tests_passed, tests_failed, commits, tokens_in, tokens_out));
    leave();
}

void pro_app_summary(const char *id, const char *text, const char *recap, const char *full, bool restore, pod_tier_t tier)
{
    if (!pod_id_ok(id)) return;
    pro_app_lock();
    if (pod_model_holds(&s_pod.model, id)) {
        const uint32_t now = ms();
        if (!restore) {   // R5: a live summary ends the turn
            noticed();
            pod_id_set_remove(s_busy, id);
            settle(pod_ui_turn(&s_pod, id, "done", "", 0, now));
        }
        const bool has_text = text && text[0] && strcmp(text, "done");
        if ((recap && recap[0]) || has_text) settle(pod_ui_recap(&s_pod, id, recap && recap[0] ? recap : text, restore));
        if (full && full[0]) settle(pod_ui_recap(&s_pod, id, full, restore));   // the long recap wins last (R6)
        if (!restore && tier != POD_TIER_SILENT) {   // news: an entry; an alert also toasts, wakes and beeps
            if (pod_ui_notify(&s_pod, id, tier, !pro_app_asleep(), now)) alert_locked();
            change();
        }
    }
    leave();
}

void pro_app_notif_replace(const pro_notif_row_t *rows, int n)
{
    pro_app_lock();
    const uint32_t now = ms();
    pod_ui_notif_begin(&s_pod);
    for (int i = 0; i < n; i++)
        if (pod_id_ok(rows[i].agent_id)) pod_ui_notif_row(&s_pod, rows[i].agent_id, rows[i].name, rows[i].token, rows[i].summary, now);
    pod_ui_notif_end(&s_pod);
    settle((pod_out_t){0});
    leave();
}

void pro_app_notif_seen(const char *id, const char *token)
{
    if (!pod_id_ok(id)) return;
    pro_app_lock();
    pod_ui_notif_seen(&s_pod, id, token);
    settle((pod_out_t){0});
    leave();
}

void pro_app_question(const char *id, const char *request, const char *text, bool list)
{
    if (!pod_id_ok(id)) return;
    pro_app_lock();
    if (s_linked && pod_model_holds(&s_pod.model, id) && pod_id_set_add(&s_pod.model, s_quest, id)) {
        char *req = s_quest_req[pod_id_set_find(s_quest, id)];
        req[0] = 0;
        if (request && strnlen(request, sizeof s_quest_req[0]) < sizeof s_quest_req[0]) strcpy(req, request);
        const char *q = text && text[0] ? text : "Needs your answer";
        settle(pod_ui_question(&s_pod, id, q));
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
            if (pod_ui_notify_text(&s_pod, id, tier, q, true, !pro_app_asleep(), ms()) && !again) alert_locked();
        }
        change();
    }
    leave();
}

void pro_app_question_close(const char *id, const char *request)
{
    if (!pod_id_ok(id)) return;
    pro_app_lock();
    // The daemon closes a card's or a wait's question of the same agent too: a close of another request leaves the stored
    // one asking. One stored with no request known (or none stored, as after a link drop) is closed by any.
    const int q = pod_id_set_find(s_quest, id);
    if (q < 0 || !s_quest_req[q][0] || (request && !strcmp(s_quest_req[q], request))) {
        pod_id_set_remove(s_quest, id);
        pod_id_set_remove(s_alerted, id);
        settle(pod_ui_question_close(&s_pod, id));
    }
    leave();
}

bool pro_app_question_open(const char *agent_id)
{
    if (!pod_id_ok(agent_id)) return false;
    pro_app_lock();
    const bool open = pod_id_set_find(s_quest, agent_id) >= 0;
    pro_app_unlock();
    return open;
}

void pro_app_focus(const char *id)
{
    if (!pod_id_ok(id)) return;
    pro_app_lock();
    settle(pod_ui_focus(&s_pod, id, ms()));   // the 4 s / 0.8 s / 5 s timers are the glue's (R7, owner decision 8)
    leave();
}

// ---- Needs you ------------------------------------------------------------------------------------------

void pro_app_needs_on(bool needs, bool text)
{
    pro_app_lock();
    pod_ui_needs_on(&s_pod, needs, text, pro_cable_needs_ignore_supported(), ms());
    settle((pod_out_t){0});
    leave();
}

typedef char need_id_t[sizeof s_need_rows[0].id];

// A new Needs you row (a change, noticed()): one in the list the frame left that the list did not hold before it. A
// frame with needs off leaves the list as it was: nothing new.
static bool needs_new_row(const ht_needs_t *list, const need_id_t *held, int held_n)
{
    for (int i = 0; i < list->count; i++) {
        bool was = false;
        for (int j = 0; j < held_n && !was; j++) was = !strcmp(list->row[i].id, held[j]);
        if (!was) return true;
    }
    return false;
}

// The rows, their lines cleaned as the round's ui_needs_replace cleans them. A ring is an alert (mute, the update and the
// beep's coalescing as for any other); a page that takes the screen lights a dark glass. With the clock up, any row that
// waits on the person takes it too, in the clock's place (#5553): a new one, or one held there that comes to wait (a
// button given: no new row). So the take runs before the ring or the new row, a change, ends the clock.
void pro_app_needs(const ht_need_t *rows, int count)
{
    if (count > HT_NEEDS_MAX) count = HT_NEEDS_MAX;
    pro_app_lock();
    const uint32_t now = ms();
    for (int i = 0; i < count; i++) {
        s_need_rows[i] = rows[i];
        pod_recap_preview(s_need_rows[i].text, sizeof s_need_rows[i].text, rows[i].text, false);
    }
    const ht_needs_t *list = &s_pod.model.needs;
    need_id_t held[HT_NEEDS_MAX];
    const int held_n = list->count;
    for (int i = 0; i < held_n; i++) memcpy(held[i], list->row[i].id, sizeof held[i]);
    if (pod_ui_needs(&s_pod, s_need_rows, count, now)) alert_locked();
    if (needs_new_row(list, held, held_n)) noticed();
    settle((pod_out_t){0});
    leave();
}

void pro_app_needs_text(const char *id, const char *text)
{
    pro_app_lock();
    pod_recap_preview(s_need_text, sizeof s_need_text, text, false);
    pod_ui_needs_text(&s_pod, id, s_need_text);
    settle((pod_out_t){0});
    leave();
}

// A Clarify press: a fresh request each, in the round's form. The card marks its send before the press goes, since the
// answer may land before the send returns; a send that did not go ends that mark, its buttons on again.
// False: the press did not go, which leave() says as "Not sent" (#5475).
static bool clarify_effect(const char *agent, const char *row)
{
    char request[24];
    snprintf(request, sizeof request, "c-%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
    pro_app_lock();
    const bool marked = pod_ui_clarify(&s_pod, row, agent, request, ms());
    if (marked) change();
    leave();
    if (!marked || pro_cable_clarify(row, request)) return true;   // not marked: its page went meanwhile, the press is for nothing
    pro_app_lock();
    pod_ui_clarify_unsent(&s_pod, row, request);
    change();
    leave();
    return false;
}

// A menu's Send (#5326): the card marked it on its way under the lock that took the tap. A list that comes while the
// frame waits on a busy link is not its answer: once it went, the next list is. One that did not go ends that mark, its
// Send on again for the same pick.
static bool pick_effect(const char *row, const char *key)
{
    const bool went = pro_cable_needs_pick(row, key);
    pro_app_lock();
    pod_ui_pick_sent(&s_pod, row, went);
    if (!went) change();
    leave();
    return went;
}

void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message)
{
    pro_app_lock();
    pod_ui_clarify_result(&s_pod, id, request, ok, message, ms());
    settle((pod_out_t){0});
    leave();
}

// ---- the two asks (#5643) ------------------------------------------------------------------------------

void pro_app_asks_on(bool on)
{
    pro_app_lock();
    pod_ui_asks_on(&s_pod, on);
    settle((pod_out_t){0});
    leave();
}

// The ask's answer: the daemon's, or `why` it failed here. One that fails (the glue counts it, as the ask out's) logs a
// line with no id, after the lock.
static void ask_answer(const char *agent, const char *ask, bool ok, const char *why)
{
    pro_app_lock();
    const uint32_t failed = s_pod.asks_failed;
    settle(pod_ui_ask_done(&s_pod, agent, ask, ok, ms()));
    const bool fails = s_pod.asks_failed != failed;
    leave();
    if (fails) ESP_LOGW(TAG, "ask: failed (%s)", why);
}

void pro_app_ask_done(const char *agent, const char *ask, bool ok) { ask_answer(agent, ask, ok, "refused"); }

// The pet's ask, after the lock that took its tap: counted once the cable took it. One that does not go is answered as
// a refusal: its sending screen goes and "Not sent" says so, its own words, so leave() adds none.
static bool ask_effect(const char *agent, const char *ask)
{
    if (!pro_cable_ask(agent, ask)) {
        ask_answer(agent, ask, false, "not sent");
        return true;
    }
    pro_app_lock();
    pod_ui_ask_went(&s_pod, ask);
    pro_app_unlock();
    return true;
}

// ---- the wall clock ---------------------------------------------------------------------------------

void pro_app_wall(uint32_t epoch_s, int offset_min)
{
    pro_app_lock();
    pod_model_wall(&s_pod.model, epoch_s, offset_min, ms());
    settle((pod_out_t){0});
    leave();
}

// ---- voice ----------------------------------------------------------------------------------------------

void pro_app_notice(const char *text)
{
    pro_app_lock();
    pod_ui_notice(&s_pod, text, ms());
    change();
    pro_app_unlock();
}

// The daemon's toast: the notice now, or held by the glue behind a card or Talk until the render task's tick shows it.
void pro_app_toast(const char *text)
{
    pro_app_lock();
    if (pod_ui_toast(&s_pod, text, ms())) change();
    pro_app_unlock();
}

void pro_app_talk_over(void)
{
    pro_app_lock();
    pod_ui_talk_over(&s_pod, ms());
    change();
    pro_app_unlock();
}

// UH pod_voice_block_reason (R8), with the open-question set standing in for the notice list. *see_it (when given) says
// the reason is "See it in <App>", which shows for 2 s as the round dial's hint.
// `reply`: a card's Reply, whose row says a voice takes it (#4725): only the link, an update and the computer refuse it.
static const char *block_reason(const char *agent_id, bool *see_it, bool reply)
{
    const char *why = NULL;
    if (see_it) *see_it = false;
    pro_app_lock();
    const pod_agent_t *pa = pod_id_ok(agent_id) ? pod_model_find(&s_pod.model, agent_id) : NULL;
    if (pod_ui_updating(&s_pod) || atomic_load(&s_updating)) {   // the flag alone: an offer's gate holds voice off before its screen
        why = "Updating";   // a recording over a firmware write would starve it (owner, 2026-10-11)
    } else if (!s_linked || !s_session) {
        why = "Not connected";
    } else if (pa && !reply && !(pa->caps & POD_CAP_V)) {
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
        if (!reply && !strcmp(pa->engine, "terminal")) why = "Choose an agent pane.";
        else if (mach && !strcmp(mach->state, "offline")) why = "This computer is offline.";
        else if (mach && !strcmp(mach->state, "needs-link")) why = "Link this computer in Harness.";
        // With needs on, who asks is the model's (a wait or pane row, or a pane question's words; a card or a library
        // status alone is not asking, as on the round dial).
        else if (!reply && (s_pod.model.needs_on ? pod_model_asks(&s_pod.model, pa) != NULL : pod_id_set_find(s_quest, agent_id) >= 0))
            why = "Answer its question first.";
    }
    pro_app_unlock();
    return why;   // a literal, valid after the unlock
}

const char *pro_app_voice_block_reason(const char *agent_id) { return block_reason(agent_id, NULL, false); }

// A Live note ends on its own tile. It never enters Chief's conversation or opens the microphone again.
static void direct_done(bool sent, uint32_t now)
{
    pod_ui_talk_over(&s_pod, now);
    s_pod.model.chief.sent_until = sent ? now + 1800 : 0;
}

void pro_app_voice_result(int kind, const char *text, const char *upload_id)
{
    if (!pro_voice_open()) return;   // a reply nobody waits for
    pro_app_lock();
    const bool other = upload_id && strcmp(upload_id, s_begin_upload);   // the last turn's, late (#5666)
    pro_app_unlock();
    if (other) return;
    pro_app_lock();
    s_result_arriving = true;   // before the close: the tick must not end the Reply or Talk this result ends (#4943)
    pro_app_unlock();
    pro_voice_close();               // MUST end the state, or the next start is refused (P22)
    pro_app_lock();
    s_result_arriving = false;   // cleared in the same lock that applies the result: no path out of here leaves it set
    const uint32_t now = ms();
    const bool reply = pod_ui_replying(&s_pod);
    // A card's Reply ends on the card: reached, its agent's screen (no Working of Talk's); else back on its page. No
    // ask's screen can be up: the pet takes no hold while a voice is out (pod_ui_voice_out).
    struct pod_chief *c = &s_pod.model.chief;
    const bool chief = !strcmp(s_voice_agent, CHIEF);
    if (chief) {
        c->recording = false;   // refused with the microphone still open
        if (kind == PRO_VOICE_OK) c->started = now;   // Chief has the words: its minute begins
        else if (!c->asked) c->thinking = false;      // it does not: the light is as it was, and shows no words
    } else if (c->recording) direct_done(kind == PRO_VOICE_OK, now);
    else if (reply && kind == PRO_VOICE_OK) (void)pod_ui_reply_reached(&s_pod, text ? text : "", now);
    else if (reply) pod_ui_reply_over(&s_pod, text, now);
    // An error leaves the voice screen; a sent clip stays on it, sending, until its turn speaks.
    else if (kind != PRO_VOICE_OK) pod_ui_talk_over(&s_pod, now);
    else if (text && text[0] && pod_model_holds(&s_pod.model, text)) settle(pod_ui_sent(&s_pod, text, now));   // Working until its turn speaks
    // owner decision 2: the daemon's message, as Pod's notice. A Reply's page says "Didn't catch that" as Again instead.
    if (kind == PRO_VOICE_ERROR && !chief && !(reply && text && !strcmp(text, "Didn't catch that")))
        pod_ui_notice(&s_pod, text && text[0] ? text : "Voice failed", now);
    change();
    leave();   // the page that came back asks its texts now, not at the next tick
}

// A sent voice's agent began a turn: its words reached it, though the link lost the result, and the daemon's replay of it
// at a resync too (or a daemon from before that replay, #5173). The voice ends here as a result that reached would end it,
// quietly, so the next press is not refused and no "No response yet" follows. Talk already shows the agent (pod_nav's
// release_send); a card's Reply ends as reached. A result that comes after all finds no voice open and is dropped.
static void voice_reached(const char *agent)
{
    if (!pro_voice_waiting()) return;   // its result, the 65 s wait or an abort ended it meanwhile
    pro_app_lock();
    s_result_arriving = true;   // as for a result: the tick must not end the Reply in the gap
    pro_app_unlock();
    pro_voice_close();
    pro_app_lock();
    s_result_arriving = false;
    if (s_pod.model.chief.recording) direct_done(true, ms());
    else if (pod_ui_replying(&s_pod)) (void)pod_ui_reply_reached(&s_pod, agent, ms());
    change();
    leave();
}

// Pod asked to record (R8, P3). The gate and the recorder run without the lock; the refusal path takes it.
// `row`: the card a Reply answers, "" for Talk.
static void voice_begin_effect(const char *agent, const char *row)
{
    // The id settle made for this begin, in the lock that put its Talk up (#5666). Begins come from the touch task alone,
    // which runs this effect before it opens another Talk, so no later begin has replaced it.
    char upload[sizeof s_begin_upload];
    pro_app_lock();
    memcpy(upload, s_begin_upload, sizeof upload);
    // Back can close the recording before this effect even runs.
    if (!upload[0] || (!pod_ui_talking(&s_pod) && !pod_ui_replying(&s_pod))) {
        s_begin_pending = false;
        pro_app_unlock();
        return;
    }
    pro_app_unlock();
    bool see_it;
    const char *why = block_reason(agent, &see_it, row[0] != 0);
    const bool was_open = pro_voice_open();
    if (!why) {
        pro_voice_begin(agent, row[0] ? row : NULL, upload);
        // The offer's gate raises s_updating BEFORE it reads whether voice is open, and a start opens voice BEFORE this reads
        // s_updating: one of the two always sees the other, so a recording never starts over an accepted update.
        if (atomic_load(&s_updating)) { pro_voice_end(false); why = "Updating"; }
    }
    pro_app_lock();
    s_begin_pending = false;   // the begin ran: from here a voice that is not open is none
    if (!s_begin_upload[0]) {
        pro_app_unlock();
        pro_voice_link_lost();
        return;
    }
    if (!pod_ui_talking(&s_pod) && !pod_ui_replying(&s_pod)) {
        // Back landed inside pro_voice_begin. The cable still owns this
        // upload, so tell it to discard the clip before returning.
        s_begin_upload[0] = 0;
        pro_app_unlock();
        pro_voice_end(false);
        return;
    }
    if (why || !pro_voice_start_pending()) {
        // A start that was refused must not leave Talk up (a card's Reply: back on its page), and says why for a moment.
        // A link that is down says so on Home, the unlinked hint, as the round dial's does: no pill over it.
        const uint32_t now = ms();
        pod_ui_talk_over(&s_pod, now);
        if (s_linked) {
            pod_ui_notice(&s_pod, why ? why : was_open ? "Still sending the last message" : "Can't talk right now", now);
            if (see_it) s_pod.notice_until = now + POD_SEE_IT_MS;
        }
        change();
    } else {
        copy_cut(s_voice_agent, sizeof s_voice_agent, agent);
    }
    leave();
}

// Discard the voice, no lock held (it may notify pro_app and send on the cable), then end in leave() as every entry does.
static void voice_abort(void)
{
    pro_voice_end(false);
    pro_app_lock();
    leave();
}

// R12: stopped before the recorder even started means nothing was recorded: cancel the start, say "Not sent".
static void voice_end_effect(void)
{
    const bool early = pro_voice_open() && pro_voice_start_pending();
    pro_voice_end(!early);
    pro_app_lock();
    s_end_pending = false;
    struct pod_chief *c = &s_pod.model.chief;
    if (!pro_voice_waiting() && !c->asked && c->thinking && !strcmp(s_voice_agent, CHIEF)) {
        c->thinking = false;   // nothing went to Chief, so no answer comes
        change();
    } else if (early) {
        pod_ui_unsend(&s_pod, ms());
        change();
    }
    leave();
}

// ---- the finger -----------------------------------------------------------------------------------------

// Pod's Recap drag, reported to the desktop (R16). Called inside pod_ui_touch under the lock, so it only queues;
// pro_app_touch sends after the release. DOWN and MOVE need two free slots so the UP that ends the stroke always
// has one.
static bool scroll_emit(ht_scroll_phase_t phase, int dy, int velocity, void *ctx)
{
    (void)ctx;
    const int free_slots = SCROLL_MAX - s_sqn;
    if (phase == HT_SCROLL_UP ? free_slots < 1 : free_slots < 2) return false;
    s_sq[s_sqn++] = (scroll_ev_t){phase, dy, velocity};
    return true;
}

static void flush_scroll(void)
{
    scroll_ev_t q[SCROLL_MAX];
    pro_app_lock();
    const int n = s_sqn;
    memcpy(q, s_sq, (size_t)n * sizeof q[0]);
    s_sqn = 0;
    pro_app_unlock();
    for (int i = 0; i < n; i++) {
        const pro_scroll_phase_t phase = q[i].phase == HT_SCROLL_DOWN ? PRO_SCROLL_DOWN : q[i].phase == HT_SCROLL_MOVE ? PRO_SCROLL_MOVE : PRO_SCROLL_UP;
        pro_cable_send_scroll(phase, q[i].dy, q[i].velocity);
    }
}

static void cancel_locked(void)
{
    pod_ui_scroll_sink(&s_pod, scroll_emit, NULL, false);
    settle(pod_ui_touch_cancel(&s_pod));   // a cancelled drag ends with a zero UP (P4); an open recording stays (the next tap sends it)
}

// A touch can request display activity. Only an actual wake from the computer restores Chief.
// If a non-Chief recording deferred sleep, its controls stay available to finish the recording.
static bool waiting_for_host(void)
{
    return s_linked && atomic_load(&s_locked) &&
           !s_pod.ota && !pro_voice_open() && !s_begin_pending;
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
    if (!pro_cable_chief("wakeDisplay", 0, NULL)) ESP_LOGW(TAG, "display wake: link busy");
}

bool pro_app_touch(bool down, int x, int y)
{
    pro_app_lock();
    if (pro_app_asleep()) {
        // The screen went to sleep halfway through this contact (a power key, say). Nothing is delivered; the
        // caller swallows the rest of the contact.
        cancel_locked();
        leave();
        flush_scroll();
        return false;
    }
    if (waiting_for_host()) {
        const bool request = down && !s_pod.down && display_request_due();
        cancel_locked();
        leave();
        if (request) request_display();
        flush_scroll();
        return false;
    }
    pod_ui_scroll_sink(&s_pod, scroll_emit, NULL, false);   // before every contact (P5); no reversed setting on the Pro
    bool redraw = false;
    const int64_t now_us = esp_timer_get_time();
    const uint32_t now = (uint32_t)(now_us / 1000);
    const bool was_dirty = s_dirty;
    const bool began = down && !s_pod.down, thought = s_pod.model.chief.thinking;
    const int previous_cols = s_pod.nav.live_cols;
    const pod_out_t fx = pod_ui_touch(&s_pod, down, x, y, now, &redraw);
    const int cols = s_pod.nav.live_cols;
    // The person's turn: Chief stops in the middle of a word, and what it was about to say first is not said. An answer
    // the light waits for still comes, until a hold sets Chief quiet.
    if ((began || thought) && !s_pod.model.chief.thinking) clip_drop();
    const char *op = s_pod.chief_op;
    const uint32_t op_id = s_pod.chief_id;
    char op_agent[ID_MAX];
    copy_cut(op_agent, sizeof op_agent, s_pod.chief_agent);
    s_pod.chief_op = NULL;
    s_pod.chief_id = 0;
    s_pod.chief_agent[0] = 0;
    noticed();   // after the touch: a DOWN on the rest screen is the clock's (pod_glue.h), never the screen's under it
    if (redraw) change();
    settle(fx);
    if (!s_touch_us && (redraw || (s_dirty && !was_dirty))) s_touch_us = now_us;   // touch to glass: from a touch that changed the scene
    leave();
    if (cols && cols!=previous_cols) (void)config_save_columns((uint8_t)cols);
    chief_control(op, op_id, op_agent);
    flush_scroll();
    return true;
}

void pro_app_touch_cancel(void)
{
    pro_app_lock();
    cancel_locked();
    leave();
    flush_scroll();
}

// ---- the screen's power ---------------------------------------------------------------------------------

bool pro_app_asleep(void) { return atomic_load(&s_asleep); }

void pro_app_bump_activity(void) { atomic_store(&s_last_activity, ms()); }

// Awake and asleep since boot, and the wakes by kind (#5478): the totals of the spans before the one under way, in
// 64-bit ms from the 64-bit clock, so a Pro asleep for months still adds up. All under the lock, the flag's flip with
// its span: a wake from the touch task cannot land between a sleep's flip and its accounting. The sleeps by kind, the
// computer's locks a voice held off and the rest screens shown (#5553) likewise.
static uint64_t s_awake_ms, s_asleep_ms;
static int64_t s_span_since_ms;
static uint32_t s_wakes[PRO_WAKE_KINDS], s_sleeps[PRO_SLEEP_KINDS], s_deferred, s_rests;

static int64_t clock_ms(void) { return esp_timer_get_time() / 1000; }

// The span under way ends now, into its total. Under the lock.
static void span_end(bool was_asleep)
{
    const int64_t now = clock_ms();
    *(was_asleep ? &s_asleep_ms : &s_awake_ms) += (uint64_t)(now - s_span_since_ms);
    s_span_since_ms = now;
}

bool pro_app_sleep(pro_sleep_t why)
{
    pro_app_lock();
    // The glass stays lit while an image is written (owner, 2026-10-11).
    const bool dark = !atomic_load(&s_updating) && !atomic_exchange(&s_asleep, true);
    if (dark) {
        span_end(false);
        clip_drop();
        struct pod_chief *c = &s_pod.model.chief;
        *c = (struct pod_chief){.ready = c->ready, .quiet = c->quiet, .waiting = c->waiting};
        (void)pod_nav_act(&s_pod.nav, &s_pod.model, POD_A_TABS, 0, ms());
        change();
        if (why < PRO_SLEEP_KINDS) s_sleeps[why]++;
        // A touch not yet built is not timed across the dark: nothing is built while dark (#5473).
        s_touch_us = 0;
        if (pod_ui_asks_close(&s_pod)) change();   // the pet's asks close with the glass
    }
    pro_app_unlock();
    if (dark && s_renderer) xTaskNotifyGive(s_renderer);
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
    pro_app_lock();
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
    pro_app_lock();
    // A wake by a person, the update or the unlock, the glass already lit or not, is a change. An alert's was noticed
    // under the lock that brought it (alert_locked, a card taking the screen): once per change.
    if (why != PRO_WAKE_ALERT) noticed();
    // The locked minute counts from here, the glass already lit or not: an alert's banner gets its minute to be seen.
    // Under the lock that lights it, never from the touch before it went dark.
    pro_app_bump_activity();
    const bool was = atomic_exchange(&s_asleep, false);
    if (was) {
        span_end(true);
        if (why < PRO_WAKE_KINDS) s_wakes[why]++;
        s_wake_us = esp_timer_get_time();
        s_wake_why = why < PRO_WAKE_KINDS ? why : PRO_WAKE_TOUCH;
        atomic_store(&s_wake_pending, true);
    }
    const bool request = was && why == PRO_WAKE_TOUCH && waiting_for_host() && display_request_due();
    pro_app_unlock();
    if (!was) return;
    atomic_store(&s_force_frame, true);
    if (s_renderer) xTaskNotifyGive(s_renderer);
    if (request) request_display();
}

void pro_app_field_measures(field_measures_t *out)
{
    pro_app_lock();
    const bool asleep = pro_app_asleep();
    const uint64_t span = (uint64_t)(clock_ms() - s_span_since_ms);   // the span under way, counted without ending it
    const uint64_t awake_ms = s_awake_ms + (asleep ? 0 : span), asleep_ms = s_asleep_ms + (asleep ? span : 0);
    uint32_t wakes[PRO_WAKE_KINDS], sleeps[PRO_SLEEP_KINDS];
    memcpy(wakes, s_wakes, sizeof wakes);
    memcpy(sleeps, s_sleeps, sizeof sleeps);
    const uint32_t deferred = s_deferred, rests = s_rests;
    const uint32_t asks_status = s_pod.asks_status, asks_needs = s_pod.asks_needs, asks_failed = s_pod.asks_failed,
                   asks_closed = s_pod.asks_closed;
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
        .rests = rests,
        .asks_status = asks_status,
        .asks_needs = asks_needs,
        .asks_failed = asks_failed,
        .asks_closed = asks_closed,
    };
}

// The computer locked (pro_app_api.h, #5553): dark as the button's hold makes it, with no beep. Not while a voice is
// under way (Talk or a card's Reply opening its recording, recording, or its send awaiting the reply): dark with the
// mic on, the next tap would be swallowed as the wake tap. That `sleep` is counted as deferred and the lock stands:
// pro_app_tick counts an open voice as activity, so the locked minute darkens the glass a minute after it ends.
void pro_app_host_sleep(void)
{
    pro_app_lock();
    atomic_store(&s_locked, true);
    const bool cancel = s_pod.model.chief.recording;
    if (cancel) s_begin_upload[0] = 0;
    // What the person finished saying to Chief is on its way: nothing on the glass waits for it.
    const bool said = !s_begin_pending && pro_voice_waiting() && !strcmp(s_voice_agent, CHIEF);
    const bool voice = !cancel && !said && (pro_voice_open() || s_begin_pending), deferred = voice && !pro_app_asleep();
    if (deferred) s_deferred++;
    const bool dark = !voice && pro_app_sleep(PRO_SLEEP_LOCK);
    pro_app_unlock();
    if (cancel) voice_abort();
    if (dark) ESP_LOGI(TAG, "glass: lock sleep");
    if (deferred) ESP_LOGI(TAG, "glass: lock sleep deferred (voice)");
}
// A dark display wakes to the same light as a cold start.
void pro_app_host_wake(void)
{
    pro_app_lock();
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
// A press acts at once, as the round dial's ui_boot_pressed did for Pod: it wakes a sleeping screen (and does nothing
// else, since nothing is visible yet); otherwise it abandons a recording or a waiting send (a card's Reply goes back to
// its page), else opens the working agents or their notices.
// A 0.8 s hold puts an awake screen to sleep; the hold that belongs to the press which just woke it does nothing, so
// holding the button to wake the screen does not put it straight back to sleep.
static bool s_button_woke;   // under the lock: the press in progress woke the screen

void pro_app_button_press(void)
{
    pro_app_lock();
    s_button_woke = pro_app_asleep();
    if (s_button_woke) {
        pro_app_wake(PRO_WAKE_BUTTON);
    } else {
        pro_app_bump_activity();
        noticed();
    }
    const bool updating = pod_ui_updating(&s_pod);
    // A Reply still starting has no voice open yet: it ends as one that has, or the card would close under it and come back
    const bool replying = pod_ui_replying(&s_pod);
    if (!s_button_woke && !updating) {
        pod_ui_navigated(&s_pod, ms());
        if (s_begin_pending) {
            // Only the begin effect knows whether the mic has been claimed.
            // Close the UI now and let that effect do the single abort.
            pod_ui_talk_over(&s_pod, ms());
            change();
            leave();
            return;
        }
    }
    pro_app_unlock();
    if (s_button_woke || updating) return;   // the update screen ignores the button as it ignores touches
    if (replying || pro_voice_open()) {
        pro_voice_end(false);   // no lock held: it may notify pro_app and send on the cable
        pro_app_lock();
        if (pod_ui_talking(&s_pod) || pod_ui_replying(&s_pod)) pod_ui_talk_over(&s_pod, ms());
        if (!s_pod.model.chief.asked) s_pod.model.chief.thinking = false;   // Chief's words went with it
        change();
        leave();
        return;
    }
    pro_app_lock();
    pod_out_t out = pod_ui_back(&s_pod, ms());
    if (!s_pod.model.chief.thinking) clip_drop();
    const char *op = s_pod.chief_op;
    s_pod.chief_op = NULL;
    change();
    settle(out);
    leave();
    chief_control(op, 0, NULL);
}

void pro_app_button_hold(void)
{
    pro_app_lock();
    if (!s_button_woke) {
        if (pro_app_asleep()) pro_app_wake(PRO_WAKE_BUTTON);
        else (void)pro_app_sleep(PRO_SLEEP_BUTTON);
    }
    pro_app_unlock();
}

// ---- the render task's steps ----------------------------------------------------------------------------

void pro_app_tick(void)
{
    const uint32_t now = ms();
    pro_voice_tick(now);
    pro_app_lock();
    // The model's clock moves on while the glass sleeps too, and the wall clock's base with it (pod_model_clock): with no draw
    // and no feed for 49.7 days the wall's ms difference would wrap. Read under the lock, as the wall's own stamp is.
    pod_model_clock(&s_pod.model, ms());
    // Read under the lock, once: s_begin_pending is read with it, and both checks below judge the same voice.
    const bool voice_open = pro_voice_open(), voice_waiting = pro_voice_waiting();
    struct pod_chief *chief = &s_pod.model.chief;
    if (atomic_load(&s_clip_at) == CLIP_PLAYING && !audio_speaking()) clip_end(audio_played());
    // The first of it came, too little to begin with, and then nothing: over, as a clip that runs dry while it plays.
    if (atomic_load(&s_clip_at) == CLIP_COMING && s_clip.held && now - s_clip.came_ms >= SPEECH_DRY_MS) {
        chief->thinking = false;
        clip_end(false);
    }
    const bool to_chief = chief->recording && !chief->direct[0];   // a Live note waits for its second tap
    const char *hush = NULL;   // told after the lock
    // The meter's long fade is only visual. A fresh word starts the pause timer.
    if (chief->recording && !chief->sending && voice_open && !voice_waiting && !s_begin_pending && !s_result_arriving) {
        if (pro_rec_speaking()) {
            if (!chief->first_sound) chief->first_sound = now;
            chief->last_sound = now;
            if (chief->hushed) hush = "resume";
            chief->hushed = false;
        } else if (to_chief && chief->first_sound && now - chief->last_sound >= CHIEF_PAUSE_MS && !s_pod.down) {
            settle(pod_ui_said(&s_pod, now));
            change();
        } else if (to_chief && chief->first_sound && now - chief->last_sound >= CHIEF_HUSH_MS && !chief->hushed) {
            chief->hushed = true;
            hush = "pause";
        }
    }
    // Silence closes the microphone, a touch opened or Chief's words did. One 100 ms detector attack and a tick more, for
    // a word that began just before the end. The recording is an orphan from here on (below), which discards it.
    if (to_chief && chief->recording && !chief->first_sound && now - chief->started >= CHIEF_LISTEN_MS + 150) {
        chief->recording = false;
        change();
    }
    // The 600 s cap sent what the person said to Chief: the light waits for its words, as after a pause.
    if (to_chief && chief->recording && voice_waiting && !s_begin_pending) {
        (void)pod_ui_said(&s_pod, now);
        change();
    }
    if (chief->sent_until && (int32_t)(now - chief->sent_until) >= 0) {
        chief->sent_until = 0;
        if (chief->team && !s_pod.down && !chief->recording &&
            !(s_pod.nav.team_id[0] ? s_pod.nav.members_y : s_pod.nav.live_y))
            pod_live_arrange(&s_pod.model);
        change();
    }
    if (chief->thinking && now - chief->started >= CHIEF_THINK_MS) {
        chief->thinking = false;
        clip_drop();
        change();
    }
    if (voice_open || atomic_load(&s_updating)) pro_app_bump_activity();
    // R11: Talk on screen with no recording behind it (the start failed, the link dropped) or one the 600 s cap
    // already stopped and sent. A later back must not abort a message that is already on its way.
    // A tapped stop is not that: the voice screen stays up, sending, until the agent's turn begins (pod_nav.c).
    // A card's Reply is drawn by the card, not as Talk: it ends here only with no voice behind it at all, since its
    // send, the cap's too, stays up until its result. Neither ends while its begin is still to open the voice, nor while
    // a result that closed the voice is still to take the lock (its result ends them).
    if (!s_begin_pending && !s_result_arriving &&
        ((pod_ui_talking(&s_pod) && !s_pod.nav.sending && (!voice_open || (voice_waiting && !chief->sending))) ||
         (pod_ui_replying(&s_pod) && !voice_open))) {
        pod_ui_talk_over(&s_pod, now);
        change();
    }
    // The microphone opens for the answer to what Chief just said: on the light, with no finger on the glass.
    if (chief->listen_at && (int32_t)(now - chief->listen_at) >= 0) {
        if (!chief_awake() || now - chief->listen_at > CHIEF_LATE_MS) {
            chief->listen_at = 0;
        } else if (!voice_open && !s_begin_pending && !s_result_arriving && !s_pod.down && !audio_speaking()) {
            const bool again = chief->again;
            settle(pod_ui_listen(&s_pod, now));
            if (!again) s_invited_ms = now;
            chief->started = s_invited_ms;
            change();
        }
    }
    // A cross-task abort (link lost, side button, nav sync) can land between leave() and pro_voice_begin claiming
    // s_open, leaving a recording with no Talk screen. A voice with neither Talk, a card's Reply on the glass nor a sent
    // clip is that orphan.
    const bool orphan = voice_open && !voice_waiting && !s_end_pending && !pod_ui_talking(&s_pod) &&
                        !(pod_ui_replying(&s_pod) && pod_ui_card_up(&s_pod));
    const uint32_t asks_failed = s_pod.asks_failed;
    if (!pro_app_asleep() && pod_ui_clock_tick(&s_pod, now)) change();
    const bool unheard = s_pod.asks_failed != asks_failed;   // the ask's answer time ran out (pod_ui_clock_tick)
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
    if (unheard) ESP_LOGW(TAG, "ask: failed (no answer)");
    if (orphan) voice_abort();
    chief_control(hush, 0, NULL);
}

uint32_t pro_app_next_wake_ms(void)
{
    uint32_t wake = 1000;
    pro_app_lock();
    if (!pro_app_asleep()) wake = pod_ui_wake_ms(&s_pod, ms());
    pro_app_unlock();
    return wake;
}

static uint32_t us_since(int64_t from, int64_t to) { return to > from ? (uint32_t)(to - from) : 0; }

bool pro_app_take_scene(ht_scene_t *scene)
{
    bool fresh = false;
    const int64_t asked = esp_timer_get_time();
    pro_app_lock();
    const int64_t got = esp_timer_get_time();
    // Dark, nothing is built (#5473) but the boot's first frame: the scene stays dirty and the first lit pass builds it
    // once, so a dark Pro does no scene work for each cable update. A touch on dark glass only wakes it: the hits of the last lit frame are not used.
    if (s_dirty && (!pro_app_asleep() || !atomic_load(&s_painted))) {   // R9; the hits stay in s_pod.frame for the touch task
        s_dirty = false;
        ht_scene_clear(scene, ht_rgb(HT_THEME_CANVAS));
        s_pod.frame.speech_level = (int)audio_speech_level();
        s_pod.frame.mic_level = (int)pro_rec_level();   // the Pets voice wave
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
    if (fresh) ph_light_paint();
    return fresh;
}

static void frames_log(const frame_stats_t *w)
{
    char line[FRAME_STATS_LINE_MAX];
    frame_stats_line(w, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
}

// What the lit glass does now (pod_wake.h); a dark one waits for a touch, the button, an alert, the update or the
// unlock.
static pod_wake_do_t glass_due(void)
{
    if (pro_app_asleep()) return POD_WAKE_STAY;
    // The stamps before the clock: the touch task stamps the activity without the lock, and a stamp read after the
    // clock could be the newer.
    const bool locked = atomic_load(&s_locked);
    const uint32_t changed = atomic_load(&s_change_ms), activity = atomic_load(&s_last_activity);
    return pod_wake_due(locked, ms(), changed, activity);
}

void pro_app_glass_tick(void)
{
    if (glass_due() == POD_WAKE_STAY) return;   // read without the lock on every pass, decided under it
    pro_app_lock();
    // A touch, a press or a frame that took the lock first has had its say: judge again.
    const pod_wake_do_t due = glass_due();
    const bool dark = due == POD_WAKE_SLEEP && pro_app_sleep(PRO_SLEEP_LOCKED);
    if (due == POD_WAKE_REST) noticed();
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

void pro_app_set_brightness(uint8_t level) { pro_display_set_brightness(level); }

void pro_app_start(void)
{
    if (s_started) return;
    s_started = true;
    s_lock = xSemaphoreCreateRecursiveMutex();
    assert(s_lock);
    pod_ui_init(&s_pod);
    s_pod.nav.live_cols = config_load_columns();
    s_pod.voice_refusal = pro_app_voice_block_reason;   // the pet's hold follows the voice gate (#5643)
    s_dirty = true;
    pro_frame_init();
    pro_display_set_brightness(config_load_brightness());
    pro_app_bump_activity();
    atomic_store(&s_change_ms, ms());
    (void)fw_update_unconfirmed();   // the image's state, read here at boot rather than by the first beep's task
    BaseType_t ok = xTaskCreatePinnedToCore(render_task, "pro_render", STACK_RENDER, NULL, 5, &s_renderer, 1);
    assert(ok == pdPASS);
    (void)ok;
    ESP_LOGI(TAG, "app up: Pod, render stack %d B", STACK_RENDER);
}

// ---- firmware update (sys/fw_update.c calls these, from the cable task) -----------------------------------------

static void ota_screen(const char *from, const char *to, int pct, bool restarting)
{
    pro_app_lock();
    pod_ui_ota(&s_pod, from, to, pct, restarting);
    atomic_store(&s_updating, pct >= 0);
    change();
    pro_app_unlock();
}

bool pro_app_begin_update_gate(void)
{
    pro_app_lock();
    atomic_store(&s_updating, true);   // first: a voice start that opens after this sees it and backs out
    const bool busy = pro_voice_open() || pro_voice_start_pending();
    if (busy) atomic_store(&s_updating, false);
    pro_app_unlock();
    return !busy;
}

// The offer was refused before accept: no screen was shown, so no notice either; voice may start again.
void pro_app_end_update_gate(void)
{
    pro_app_lock();
    if (!pod_ui_updating(&s_pod)) atomic_store(&s_updating, false);
    pro_app_unlock();
}

void fw_update_ui_begin(const char *from, const char *to)
{
    pro_app_lock();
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
    pro_app_lock();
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
    pro_app_lock();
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
    s_pod.nav.live_cols = config_load_columns();
    s_pod.voice_refusal = pro_app_voice_block_reason;   // the pet's hold follows the voice gate (#5643)
    memset(s_info, 0, sizeof s_info);
    memset(s_busy, 0, sizeof s_busy);
    memset(s_quest, 0, sizeof s_quest);
    memset(s_alerted, 0, sizeof s_alerted);
    s_mach_n = 0;
    s_linked = s_session = false;
    s_dirty = true;
    s_fxn = 0;
    s_begin_pending = s_end_pending = false;
    clip_forget();
    s_invited_ms = 0;
    s_voice_agent[0] = 0;
    s_beepq = s_wakeq = s_beep_set = false;
    s_sqn = 0;
    s_libq.on = false;
    s_sweep_offset = 0;
    s_sweep_try_ms = 0;
    s_lib_request = 0;
    s_lib_asked_ms = 0;
    s_lib_pending = false;
    atomic_store(&s_asleep, false);
    atomic_store(&s_locked, false);
    pro_app_bump_activity();
    atomic_store(&s_change_ms, ms());
    s_next_display_request = 0;
    s_awake_ms = s_asleep_ms = 0;
    s_span_since_ms = clock_ms();
    memset(s_wakes, 0, sizeof s_wakes);
    memset(s_sleeps, 0, sizeof s_sleeps);
    s_deferred = s_rests = 0;
    meter_take(&s_lock_wait);
    meter_take(&s_lock_hold);
    meter_take(&s_scene_build);
    atomic_store(&s_force_frame, false);
    atomic_store(&s_updating, false);
    atomic_store(&s_painted, false);
    s_updated[0] = 0;
}
