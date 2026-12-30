// Talk's rules (main/app/max_talk.c) over the Pro's real voice state machine (<pro>/main/audio/pro_voice.c, built
// with -DPRO_VOICE_TEST_HOOK), as <pro>/test/test_pro_voice_gate.py replays the Pro's: the recorder, the cable and the
// clock are host fakes, and a depth counter stands for the Max's lock. The replay functions below are max_app.c's
// order: only the voice's atomic readers run under the lock, and every other pro_voice_* call runs after it. The last
// cases race an update's gate (max_feed.c) against a voice start.
// Built: cc ... -DPRO_VOICE_TEST_HOOK -I main/app -I <pro>/main -I <pro>/main/app -I <pro>/main/display
//        -I <pro>/main/pod -I <pro>/test/host_esp this main/app/max_talk.c main/app/max_feed.c
//        <pro>/main/audio/pro_voice.c <pro>/main/pod/pod_card.c <pro>/main/pod/pod_model.c <pro>/main/pod/needs.c
//        -lpthread
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pro_app.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/pro_recorder.h"
#include "cable/pro_cable.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "max_feed.h"
#include "max_talk.h"
#include "sys/config_store.h"
#include "sys/last_words.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// ---- the clock and the board below pro_voice.c ----------------------------------------------------------------------
static uint32_t now;
int64_t esp_timer_get_time(void) { return (int64_t)now * 1000; }
uint32_t esp_random(void) { static uint32_t n = 0x1000; return n++; }
void last_words_phase(lw_task_t task, const char *phase) { (void)task; (void)phase; }
void config_load_voicelang(char *out, size_t cap) { snprintf(out, cap, "vi"); }
bool audio_capture_init(void) { return true; }

// ---- the Max's lock: nothing leaves the app and nothing waits while it is held --------------------------------------
static int depth;
static void lock(void) { depth++; }
static void unlock(void) { CHECK(depth > 0); depth--; }

bool pro_cable_connected(void) { CHECK(depth == 0); return true; }

// ---- the recorder: the capture and sender tasks are flags the test flips -------------------------------------------
static struct {
    bool refuse, active, recording, mic_tried, heard;
    uint32_t envelope;
    int starts, stops, aborts, aborts_quiet, cancels;
    char agent[ID_MAX], lang[CFG_VLANG_MAX], upload[24], cancel_id[24], reply[24];   // reply "": none
} REC;
bool pro_rec_init(void) { return true; }
bool pro_rec_start(const char *agent, const char *lang, const char *upload, const char *reply, const char *to)
{
    CHECK(!to);   // the Max has no lines
    CHECK(depth == 0);
    if (REC.refuse || REC.active) return false;
    REC.starts++;
    REC.active = REC.recording = true;
    REC.mic_tried = REC.heard = false;
    REC.envelope = 0;
    snprintf(REC.agent, sizeof REC.agent, "%s", agent);
    snprintf(REC.lang, sizeof REC.lang, "%s", lang);
    snprintf(REC.upload, sizeof REC.upload, "%s", upload);
    snprintf(REC.reply, sizeof REC.reply, "%s", reply ? reply : "");
    return true;
}
bool pro_rec_next(const char *upload) { (void)upload; return false; }   // a line of the Pro's Live: Talk has none
void pro_rec_stop(void) { CHECK(depth == 0); REC.stops++; REC.recording = false; }
void pro_rec_abort(bool quiet)
{
    CHECK(depth == 0);
    REC.aborts++;
    if (quiet) REC.aborts_quiet++;
    REC.recording = false;
}
void pro_rec_cancel(const char *upload)
{
    CHECK(depth == 0);
    REC.cancels++;
    snprintf(REC.cancel_id, sizeof REC.cancel_id, "%s", upload);
    REC.recording = false;
}
bool pro_rec_active(void) { CHECK(depth == 0); return REC.active; }
bool pro_rec_recording(void) { CHECK(depth == 0); return REC.recording; }
// Read under the Max's lock by design (pro_voice_start_pending, the silence rule, the wave): atomics on the device.
bool pro_rec_mic_tried(void) { return REC.mic_tried; }
bool pro_rec_heard(void) { return REC.heard; }
uint32_t pro_rec_envelope(void) { return REC.envelope; }
// The sender finished with the clip.
static void sender_done(void) { REC.active = REC.recording = false; }

// ---- the replay: max_app.c's order ----------------------------------------------------------------------------------
static max_talk_t T;
static pod_agent_t A1;
static void (*AFTER_BEGIN)(void);   // another task acts between pro_voice_begin's return and max_talk_begun
static void (*AFTER_CLOSE)(void);   // another task acts between the reply's pro_voice_close and its lock
static void (*BEFORE_LOCK)(void);   // another task acts between a feed step's pro_voice_tick and its lock
// A card's Reply runs through the feed, whose Talk is its own; pro_voice_tick's notices go to the Talk on the glass.
static pod_model_t M;
static max_feed_t F;
static max_talk_t *NOTICE = &T;

void pro_app_notice(const char *text)
{
    CHECK(depth == 0);
    lock();
    max_talk_notice(NOTICE, text, now);
    unlock();
}

// The page's tap on an agent that can talk.
static max_talk_do_t page_tap(const pod_agent_t *a)
{
    lock();
    const max_talk_do_t todo = max_talk_start(&T, a, pro_voice_open(), now);
    unlock();
    if (todo == MAX_TALK_DO_BEGIN) {
        pro_voice_begin(a->id, NULL, NULL, NULL);
        if (AFTER_BEGIN) AFTER_BEGIN();
        lock();
        max_talk_begun(&T, pro_voice_open(), now);
        unlock();
    }
    return todo;
}

// A tap on Talk: the close, or anywhere else.
static void talk_tap(bool close)
{
    lock();
    const max_talk_do_t todo = max_talk_tap(&T, close, pro_voice_start_pending(), now);
    unlock();
    if (todo == MAX_TALK_DO_SEND) pro_voice_end(true);
    if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);
}

// The render step.
static void step(void)
{
    pro_voice_tick(now);
    lock();
    const max_voice_t v = {pro_voice_open(), pro_voice_waiting(), pro_voice_start_pending(), pro_rec_heard(),
                           pro_rec_envelope()};
    const max_talk_do_t todo = max_talk_tick(&T, &v, now);
    unlock();
    if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);
}

// pro_app_voice_result.
static void result(bool ok, const char *text)
{
    const bool open = pro_voice_open();
    if (open) {
        lock();
        max_talk_result_arriving(&T);
        unlock();
        pro_voice_close();
    }
    if (AFTER_CLOSE) AFTER_CLOSE();
    lock();
    max_talk_result(&T, open, ok, text, now);
    unlock();
}

// pro_app_link(false).
static void link_lost(void)
{
    pro_voice_link_lost();
    lock();
    max_talk_link_lost(&T);
    unlock();
}

// ---- the harness ----------------------------------------------------------------------------------------------------
static void (*IN_BEGIN)(void);   // a render step at each of pro_voice_begin's steps
static int STEPS_SEEN;

static void step_10ms(void)
{
    now += 10;
    step();
}

// A render step that must leave a begin in flight alone.
static void step_starting(void)
{
    step_10ms();
    CHECK(T.phase == MAX_TALK_STARTING && REC.cancels == 0);
}

void pro_voice_test_step(int n)
{
    if (!IN_BEGIN) return;
    STEPS_SEEN |= 1 << n;
    IN_BEGIN();
}

// The render task's steps, every 100 ms, up to `until`.
static void steps_to(uint32_t until)
{
    while (now < until) {
        now = now + 100 < until ? now + 100 : until;
        step();
    }
}

static bool notice_is(const char *text)
{
    const char *n = max_talk_notice_now(&T, now);
    return n && strcmp(n, text) == 0;
}

// A fresh boot: the real state machine clean, nothing recording, Talk idle.
static void fresh(void)
{
    depth = 0;
    pro_voice_close();
    pro_voice_link_lost();
    memset(&REC, 0, sizeof REC);
    memset(&T, 0, sizeof T);
    IN_BEGIN = NULL;
    AFTER_BEGIN = NULL;
    AFTER_CLOSE = NULL;
    BEFORE_LOCK = NULL;
    NOTICE = &T;
    now = 1000;
}

// The page's tap began a talk at `now` and the capture task opened the mic: the next step listens.
static void listen(void)
{
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    REC.mic_tried = true;
    now += 100;
    step();
    CHECK(T.phase == MAX_TALK_LISTENING && T.mic_ms == now);
    CHECK(strcmp(REC.agent, "a1") == 0 && strcmp(REC.lang, "vi") == 0 && strlen(REC.upload) == 16 && !REC.reply[0]);
}

// ---- the cases ------------------------------------------------------------------------------------------------------
// 1. A render step at each of the begin's five steps and one between its return and max_talk_begun: Talk stays up,
// nothing is ended as an orphan, and the first step after the begun with the mic open judges the voice it opened.
static void mic_opens_then_step(void)
{
    REC.mic_tried = true;
    step_starting();
    CHECK(T.begin_pending);
}

static void step_mid_begin(void)
{
    fresh();
    IN_BEGIN = step_starting;
    STEPS_SEEN = 0;
    AFTER_BEGIN = step_starting;
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    IN_BEGIN = NULL;
    CHECK(STEPS_SEEN == 0x3e);   // steps 1..5
    CHECK(T.phase == MAX_TALK_STARTING && !T.begin_pending && pro_voice_open() && REC.starts == 1);
    CHECK(REC.cancels == 0 && REC.aborts == 0);
    now += 100;
    step();
    CHECK(T.phase == MAX_TALK_STARTING);
    REC.mic_tried = true;
    now += 100;
    step();
    CHECK(T.phase == MAX_TALK_LISTENING && T.mic_ms == now && REC.cancels == 0);

    // A mic that opened before max_talk_begun: the step between waits for the begun, and the next one listens.
    fresh();
    AFTER_BEGIN = mic_opens_then_step;
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    CHECK(T.phase == MAX_TALK_STARTING && !T.begin_pending && REC.cancels == 0);
    now += 100;
    step();
    CHECK(T.phase == MAX_TALK_LISTENING && T.mic_ms == now);
}

// 2. The recorder refuses: back to the page with "Can't talk right now" and the voice closed, also when a step lands
// before max_talk_begun.
static void refused(void)
{
    fresh();
    REC.refuse = true;
    AFTER_BEGIN = step_starting;
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && REC.starts == 0 && T.vfail == 1);
    CHECK(notice_is("Can't talk right now"));
}

// 3. A send still waiting for its reply (another task's voice, Talk idle), then the page's tap: "Still sending the
// last message", and no second recording starts.
static void still_sending(void)
{
    fresh();
    pro_voice_begin("a2", NULL, NULL, NULL);
    REC.mic_tried = true;
    pro_voice_end(true);
    CHECK(pro_voice_waiting() && REC.stops == 1);
    CHECK(page_tap(&A1) == MAX_TALK_DO_NOTHING);
    CHECK(T.phase == MAX_TALK_IDLE && T.talks == 0 && T.vfail == 1 && notice_is("Still sending the last message"));
    CHECK(REC.starts == 1 && REC.cancels == 0 && pro_voice_waiting());
}

// 4. A send, then the daemon's OK: the recorder stopped once, Sending until the reply, then the page with the voice
// closed, and the next talk begins.
static void send_then_ok(void)
{
    fresh();
    listen();
    talk_tap(false);
    CHECK(REC.stops == 1 && pro_voice_waiting() && T.phase == MAX_TALK_SENDING && T.sent == 1);
    sender_done();
    now += 1000;
    step();
    CHECK(T.phase == MAX_TALK_SENDING);
    result(true, "a1");
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && max_talk_notice_now(&T, now) == NULL);
    now += 100;
    step();
    CHECK(REC.cancels == 0 && REC.stops == 1);
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    CHECK(T.phase == MAX_TALK_STARTING && REC.starts == 2 && T.talks == 2);
}

// 5. A send, then the daemon refuses it: its words on the page.
static void send_then_error(void)
{
    fresh();
    listen();
    talk_tap(false);
    sender_done();
    result(false, "Agent is busy");
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && T.vfail == 1 && notice_is("Agent is busy"));
}

// 6. Nothing heard for 10 s after the mic opened: the recording is cancelled by its upload id, nothing is sent and
// no words are shown.
static void silence(void)
{
    fresh();
    listen();
    const uint32_t mic = T.mic_ms;
    steps_to(mic + 9900);
    CHECK(T.phase == MAX_TALK_LISTENING && REC.cancels == 0);
    steps_to(mic + 10000);
    CHECK(T.phase == MAX_TALK_IDLE && T.silent == 1 && !pro_voice_open());
    CHECK(REC.cancels == 1 && strcmp(REC.cancel_id, REC.upload) == 0 && REC.stops == 0);
    CHECK(max_talk_notice_now(&T, now) == NULL);
}

// 7. A tap before the mic opened cancels: Talk is gone.
static void tap_before_mic(void)
{
    fresh();
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    CHECK(pro_voice_start_pending());
    talk_tap(false);
    CHECK(T.phase == MAX_TALK_IDLE && T.cancels == 1 && T.sent == 0 && !pro_voice_open());
    CHECK(REC.cancels == 1 && REC.stops == 0);
}

// 8. Speech for 600 s: pro_voice_tick's cap stops the recorder and sends, and Talk says Sending with its clock
// stopped.
static void cap(void)
{
    fresh();
    const uint32_t begin = now;
    listen();
    REC.heard = true;
    steps_to(begin + 599900);
    CHECK(T.phase == MAX_TALK_LISTENING && REC.stops == 0);
    steps_to(begin + 600000);
    CHECK(REC.stops == 1 && pro_voice_waiting() && T.phase == MAX_TALK_SENDING && T.sent == 1 && T.silent == 0);
    CHECK(max_talk_clock_s(&T, now) == max_talk_clock_s(&T, now + 5000));
}

// 9. No reply in 65 s: pro_voice_tick's notice, Talk gone. A reply after it is dropped.
static void no_reply(void)
{
    fresh();
    listen();
    talk_tap(false);
    sender_done();
    const uint32_t sent = now;
    steps_to(sent + 64900);
    CHECK(T.phase == MAX_TALK_SENDING && T.vfail == 0);
    steps_to(sent + 65000);
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && T.vfail == 1);
    CHECK(notice_is("No response yet. Check Harness on your computer."));
    result(false, "Agent is busy");
    CHECK(T.vfail == 1 && notice_is("No response yet. Check Harness on your computer."));
}

// 10. The mic never opened in 5 s.
static void mic_never_opens(void)
{
    fresh();
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    const uint32_t begin = now;
    steps_to(begin + 5000);
    CHECK(T.phase == MAX_TALK_STARTING);
    steps_to(begin + 5100);
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && T.vfail == 1 && T.silent == 0);
    CHECK(notice_is("The microphone did not start."));
}

// 11. The recorder stopped by itself after the mic was tried.
static void recorder_stopped(void)
{
    fresh();
    const uint32_t begin = now;
    listen();
    sender_done();   // the capture task gave up and the sender finished
    steps_to(begin + 700);
    CHECK(T.phase == MAX_TALK_LISTENING);
    steps_to(begin + 800);
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && T.vfail == 1);
    CHECK(notice_is("Recording stopped. Please try again."));
}

// 12. The link lost while listening: the recording ends quietly (the cable is dead) and nothing is cancelled. A reply
// after it is dropped.
static void link_lost_listening(void)
{
    fresh();
    listen();
    link_lost();
    CHECK(REC.aborts == 1 && REC.aborts_quiet == 1 && T.phase == MAX_TALK_IDLE && !pro_voice_open());
    now += 100;
    step();
    CHECK(REC.cancels == 0 && T.phase == MAX_TALK_IDLE);
    result(false, "Agent is busy");
    CHECK(T.vfail == 0 && max_talk_notice_now(&T, now) == NULL);
}

// 13. The close while sending, then a late reply: dropped, no words.
static void close_then_late_result(void)
{
    fresh();
    listen();
    talk_tap(false);
    sender_done();
    talk_tap(true);
    CHECK(T.phase == MAX_TALK_IDLE && T.cancels == 1 && !pro_voice_open() && REC.cancels == 1);
    result(false, "Agent is busy");
    CHECK(T.phase == MAX_TALK_IDLE && T.vfail == 0 && max_talk_notice_now(&T, now) == NULL);
}

// 14. A voice begun with Talk idle (a cross-task race): the next step ends it.
static void orphan(void)
{
    fresh();
    pro_voice_begin("a1", NULL, NULL, NULL);
    CHECK(pro_voice_open() && REC.starts == 1);
    now += 100;
    step();
    CHECK(!pro_voice_open() && REC.cancels == 1 && strcmp(REC.cancel_id, REC.upload) == 0);
    CHECK(T.phase == MAX_TALK_IDLE && T.cancels == 0 && T.vfail == 0);
}

// A talk the person spoke in, sent and answered. The recorder keeps its "mic tried" and "heard" until the next
// pro_rec_start clears them, and pro_voice_begin opens the next voice before that: the render steps inside the next
// begin read the last talk's.
static void spoken_and_answered(void)
{
    fresh();
    listen();
    REC.heard = true;
    now += 100;
    step();
    CHECK(T.heard);
    talk_tap(false);
    result(true, "a1");
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && REC.mic_tried && REC.heard);
    now += 2000;
}

// 15. The next talk, in silence: the silence rule holds for it, counted from its own mic.
static void next_talk_silent(void)
{
    spoken_and_answered();
    sender_done();
    IN_BEGIN = step_10ms;
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    IN_BEGIN = NULL;
    REC.mic_tried = true;   // the capture task opens the mic
    const uint32_t mic = now + 100;   // the next step's
    steps_to(mic + 9900);
    CHECK(T.phase == MAX_TALK_LISTENING && T.silent == 0);
    steps_to(mic + 10000);
    CHECK(T.phase == MAX_TALK_IDLE && T.silent == 1 && REC.cancels == 1 && !pro_voice_open());
}

// 16. The next talk while the last clip's sender is still finishing: the recorder refuses it, and the page says why.
static void next_talk_refused(void)
{
    spoken_and_answered();
    CHECK(REC.active);
    IN_BEGIN = step_10ms;
    CHECK(page_tap(&A1) == MAX_TALK_DO_BEGIN);
    IN_BEGIN = NULL;
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && REC.starts == 1 && T.vfail == 1);
    CHECK(notice_is("Can't talk right now"));
}

// 17. The daemon refuses the clip, and a render step lands between the reply's close and its lock: the step leaves Talk
// to the reply, which takes it down, and the refusal's words show. Also while the mic is still open.
static void error_after_a_step(void)
{
    fresh();
    listen();
    talk_tap(false);
    sender_done();
    AFTER_CLOSE = step_10ms;
    result(false, "Agent is busy");
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && T.vfail == 1 && notice_is("Agent is busy"));

    fresh();
    listen();
    AFTER_CLOSE = step_10ms;
    result(false, "Agent is busy");
    CHECK(T.phase == MAX_TALK_IDLE && !pro_voice_open() && REC.aborts == 1 && REC.cancels == 0);
    CHECK(T.vfail == 1 && notice_is("Agent is busy"));
}

// ---- a card's Reply: max_app.c's order through the feed ---------------------------------------------------------
// The render step with the card on the glass: Talk's rules, then the card's take.
static void feed_step(void)
{
    pro_voice_tick(now);
    if (BEFORE_LOCK) BEFORE_LOCK();
    lock();
    const max_voice_t v = {pro_voice_open(), pro_voice_waiting(), pro_voice_start_pending(), pro_rec_heard(),
                           pro_rec_envelope()};
    const max_talk_do_t todo = max_feed_talk_tick(&F, &v, now);
    max_feed_card_tick(&F, now);
    unlock();
    if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);
}

// The offer's gate (pro_app_begin_update_gate) and its end (pro_app_end_update_gate): only the voice's atomic readers
// run under the lock.
static bool voice_busy(void) { return pro_voice_open() || pro_voice_start_pending(); }
static bool offer_gate(void)
{
    lock();
    const bool ok = max_feed_update_gate(&F, voice_busy);
    unlock();
    return ok;
}
static void end_gate(void)
{
    lock();
    max_feed_update_end_gate(&F);
    unlock();
}

// begin_voice, for Talk and a card's Reply alike. The voice goes first, as in talk_tap: the gate raises the hold before
// it reads the voice, and a start opens the voice before it reads the hold, so one of the two always sees the other.
static void feed_begin(const char *agent, const char *reply)
{
    pro_voice_begin(agent, reply[0] ? reply : NULL, NULL, NULL);
    if (AFTER_BEGIN) AFTER_BEGIN();
    lock();
    const bool held = F.update.held;
    unlock();
    if (held) pro_voice_end(false);   // the gate came first: no recording over a firmware write
    lock();
    if (held) max_feed_talk_backed_out(&F, now);
    else max_feed_talk_begun(&F, pro_voice_open(), now);
    unlock();
}

// The page's tap on a1, through the feed's Talk.
static max_talk_do_t feed_page_tap(void)
{
    lock();
    const max_talk_do_t todo = max_talk_start(&F.talk, pod_model_find(&M, "a1"), pro_voice_open(), now);
    unlock();
    if (todo == MAX_TALK_DO_BEGIN) feed_begin("a1", "");
    return todo;
}

// The card's Reply: Talk for the row's agent, then the voice with the row's id as its replyId.
static max_talk_do_t reply_tap(const char *row)
{
    lock();
    const max_talk_do_t todo = max_feed_reply(&F, row, pro_voice_open(), now);
    char agent[ID_MAX], reply[sizeof F.talk.reply];
    snprintf(agent, sizeof agent, "%s", F.talk.agent);
    snprintf(reply, sizeof reply, "%s", F.talk.reply);
    unlock();
    if (todo == MAX_TALK_DO_BEGIN) feed_begin(agent, reply);
    return todo;
}

static void feed_talk_tap(bool close)
{
    lock();
    const max_talk_do_t todo = max_feed_talk_tap(&F, close, pro_voice_start_pending(), now);
    unlock();
    if (todo == MAX_TALK_DO_SEND) pro_voice_end(true);
    if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);
}

static void feed_result(bool ok, const char *text)
{
    const bool open = pro_voice_open();
    if (open) {
        lock();
        max_talk_result_arriving(&F.talk);
        unlock();
        pro_voice_close();
    }
    if (AFTER_CLOSE) AFTER_CLOSE();
    lock();
    max_feed_voice_result(&F, open, ok, text, now);
    unlock();
}

// A fresh boot through the feed: linked, a1 listed, the voice's notices on the feed's Talk.
static void feed_fresh(void)
{
    fresh();
    NOTICE = &F.talk;
    max_feed_init(&F, &M);
    max_feed_link(&F, true);
    const pro_agent_row_t agents[] = {{.id = "a1", .name = "Alpha"}};
    max_feed_agents(&F, agents, 1, false, true, now);
}

// c1's card on the glass by itself, past its dead time.
static void card_on_the_glass(void)
{
    feed_fresh();
    max_feed_needs_on(&F, true, true, false);
    ht_need_t c1;
    memset(&c1, 0, sizeof c1);
    snprintf(c1.id, sizeof c1.id, "c1");
    snprintf(c1.agent, sizeof c1.agent, "a1");
    snprintf(c1.name, sizeof c1.name, "Alpha");
    snprintf(c1.text, sizeof c1.text, "Ship it?");
    c1.kind = HT_NEED_CARD;
    c1.act = HT_NEED_VOICE;
    c1.take = true;
    lock();
    max_feed_needs(&F, &c1, 1, now);
    unlock();
    feed_step();
    CHECK(F.card.up && !F.card.replying);
    now += 700;   // past the dead time of a card that came by itself
}

// c1's card on the glass and its Reply listening, the person heard. Returns when the Reply was pressed.
static uint32_t card_reply_listening(void)
{
    card_on_the_glass();
    const uint32_t begin = now;
    CHECK(reply_tap("c1") == MAX_TALK_DO_BEGIN);
    CHECK(strcmp(REC.reply, "c1") == 0 && strcmp(REC.agent, "a1") == 0 && REC.starts == 1);
    CHECK(F.card.replying && strcmp(F.talk.reply, "c1") == 0 &&
          strcmp(F.talk.host, pod_model_find(&M, "a1")->host) == 0);
    CHECK(F.talk.phase == MAX_TALK_STARTING && !F.talk.begin_pending && pro_voice_open());
    REC.mic_tried = true;
    now += 100;
    feed_step();
    CHECK(F.talk.phase == MAX_TALK_LISTENING && F.card.replying);
    REC.heard = true;
    now += 100;
    feed_step();
    return begin;
}

// 18. A card's Reply, spoken and sent: the row's id goes to pro_voice_begin as its replyId, Talk quotes the row, the
// send is the card's too, and the reply that reached the agent shows its page with the card closed over it.
static void card_reply_reached(void)
{
    card_reply_listening();
    feed_talk_tap(false);
    CHECK(REC.stops == 1 && pro_voice_waiting() && F.talk.phase == MAX_TALK_SENDING && F.card.reply_sending);
    sender_done();
    now += 1000;
    feed_step();
    CHECK(F.talk.phase == MAX_TALK_SENDING && F.card.replying && REC.cancels == 0);

    feed_result(true, "a1");
    max_screen_t sc;
    max_feed_screen(&F, &sc);
    CHECK(sc.kind == MAX_SCREEN_AGENT && strcmp(F.page_agent, "a1") == 0 && !F.card.up && !F.card.replying);
    CHECK(F.talk.phase == MAX_TALK_IDLE && !pro_voice_open() && max_talk_notice_now(&F.talk, now) == NULL);
    now += 100;
    feed_step();
    CHECK(REC.cancels == 0 && REC.aborts == 0 && REC.stops == 1 && F.talk.sent == 1 && F.talk.vfail == 0);
}

static void needs_off(void)
{
    lock();
    max_feed_needs_on(&F, false, false, false);
    unlock();
}

// 19. Needs off as the 600 s cap sends a card's Reply: the step's pro_voice_tick sent the clip, and needs off took the
// Reply's Talk down before the step's lock. The clip is on its way, as the Pro's orphan rule leaves a voice that waits
// for its reply: no voice.abort follows it, and its reply, when it comes, ends the voice.
static void card_reply_cap_needs_off(void)
{
    const uint32_t begin = card_reply_listening();
    BEFORE_LOCK = needs_off;
    now = begin + 600000;
    feed_step();
    CHECK(REC.stops == 1 && pro_voice_open() && pro_voice_waiting() && REC.cancels == 0 && REC.aborts == 0);
    CHECK(!F.card.up && !F.card.replying && F.talk.phase == MAX_TALK_IDLE);
    BEFORE_LOCK = NULL;
    now += 100;
    feed_step();
    CHECK(pro_voice_waiting() && REC.cancels == 0);
    feed_result(true, "a1");
    CHECK(!pro_voice_open() && F.talk.phase == MAX_TALK_IDLE && REC.cancels == 0 && REC.aborts == 0);
}

static void feed_step_10ms(void)
{
    now += 10;
    feed_step();
}

// A card's Reply sent, then its result with a render step between the result's close and its lock, as on the Pro
// (#4943). The step leaves the Reply to the result, which ends it with no Talk notice.
static void card_reply_result_after_a_step(bool ok, const char *text)
{
    card_reply_listening();
    feed_talk_tap(false);
    sender_done();
    now += 1000;
    AFTER_CLOSE = feed_step_10ms;
    feed_result(ok, text);
    AFTER_CLOSE = NULL;
    CHECK(!F.card.replying && F.talk.phase == MAX_TALK_IDLE && !pro_voice_open());
    CHECK(max_talk_notice_now(&F.talk, now) == NULL && REC.cancels == 0);
}

// 20. A Reply's words reached the agent, and a step lands before the result's lock: the agent's page, the card closed.
static void card_reply_reached_after_a_step(void)
{
    card_reply_result_after_a_step(true, "a1");
    max_screen_t sc;
    max_feed_screen(&F, &sc);
    CHECK(sc.kind == MAX_SCREEN_AGENT && strcmp(F.page_agent, "a1") == 0 && !F.card.up);
}

// 21. A Reply refused, and a step lands before the result's lock: "Didn't catch that" reads Again on the card, other
// words stand on its line. Nothing stays held off after it: the next Reply, whose voice closes with no result, still
// ends at the next step.
static void card_reply_refused_after_a_step(void)
{
    card_reply_result_after_a_step(false, "Didn't catch that");
    max_screen_t sc;
    max_feed_screen(&F, &sc);
    CHECK(sc.kind == MAX_SCREEN_CARD && F.card.up && strcmp(M.needs.again, "c1") == 0 && !M.needs.line_id[0]);

    card_reply_result_after_a_step(false, "Agent is busy");
    max_feed_screen(&F, &sc);
    CHECK(sc.kind == MAX_SCREEN_CARD && F.card.up && strcmp(M.needs.again, "c1") != 0);
    CHECK(strcmp(M.needs.line_id, "c1") == 0 && strcmp(M.needs.line, "Agent is busy") == 0);

    now += 700;
    CHECK(reply_tap("c1") == MAX_TALK_DO_BEGIN && F.card.replying);
    REC.mic_tried = true;   // the capture task opens the mic
    now += 100;
    feed_step();
    CHECK(F.talk.phase == MAX_TALK_LISTENING);
    pro_voice_close();   // the voice ends with no result to come
    now += 100;
    feed_step();
    CHECK(F.card.up && !F.card.replying && F.talk.phase == MAX_TALK_IDLE);
}

// ---- an update's gate against Talk and a Reply (pro_app.c:1194-1210 and :832-834) --------------------------------

static bool feed_notice_is(const char *text)
{
    const char *n = max_talk_notice_now(&F.talk, now);
    return n && strcmp(n, text) == 0;
}

// The page's tap through the feed, and the mic open at the next step.
static void feed_listen(void)
{
    CHECK(feed_page_tap() == MAX_TALK_DO_BEGIN);
    REC.mic_tried = true;
    now += 100;
    feed_step();
    CHECK(F.talk.phase == MAX_TALK_LISTENING && pro_voice_open() && REC.recording);
}

// 22. Talk listening: the offer's gate is refused, the recording goes on and voice is not held.
static void gate_refused_while_listening(void)
{
    feed_fresh();
    feed_listen();
    CHECK(!offer_gate());
    CHECK(REC.recording && !F.update.held && F.talk.phase == MAX_TALK_LISTENING);
    now += 100;
    feed_step();
    CHECK(F.talk.phase == MAX_TALK_LISTENING && REC.cancels == 0);
}

// 23. The gate at each of pro_voice_begin's steps. From step 2 the begin holds the voice: the gate is refused and Talk
// goes on. At step 1 it does not yet, so the gate comes first and the begin backs out: one of the two sees the other.
static int GATE_AT;    // the begin's step the offer's gate runs at
static int GATE_RAN;   // the gate's result; -1: not run
static void gate_at_step(void)
{
    if (GATE_RAN < 0 && (STEPS_SEEN & (1 << GATE_AT))) GATE_RAN = offer_gate();
}

static void gate_refused_while_starting(void)
{
    for (GATE_AT = 1; GATE_AT <= 5; GATE_AT++) {
        feed_fresh();
        GATE_RAN = -1;
        STEPS_SEEN = 0;
        IN_BEGIN = gate_at_step;
        CHECK(feed_page_tap() == MAX_TALK_DO_BEGIN);
        IN_BEGIN = NULL;
        CHECK(GATE_RAN == (GATE_AT == 1));
        if (GATE_AT == 1) {
            CHECK(F.update.held && F.talk.phase == MAX_TALK_IDLE && !pro_voice_open() && REC.stops == 0);
            CHECK(feed_notice_is("Updating"));
            continue;
        }
        CHECK(!F.update.held && F.talk.phase == MAX_TALK_STARTING && pro_voice_open() && REC.starts == 1);
        REC.mic_tried = true;
        now += 100;
        feed_step();
        CHECK(F.talk.phase == MAX_TALK_LISTENING && REC.cancels == 0);
    }
}

// 24. The gate, then the page's tap: the begin sees the hold and ends the voice it opened, nothing is sent, and Talk
// backs out with "Updating".
static void talk_after_the_gate_backs_out(void)
{
    feed_fresh();
    CHECK(offer_gate() && F.update.held);
    CHECK(feed_page_tap() == MAX_TALK_DO_BEGIN);
    CHECK(!pro_voice_open() && F.talk.phase == MAX_TALK_IDLE && !F.talk.begin_pending && feed_notice_is("Updating"));
    CHECK(REC.stops == 0 && REC.cancels == 1 && F.update.held);
    now += 100;
    feed_step();
    CHECK(!pro_voice_open() && F.talk.phase == MAX_TALK_IDLE && REC.stops == 0);
}

// 25. The gate between the begin's return and its judgement: the gate sees the voice, and Talk goes on listening.
static void gate_after_begin(void) { GATE_RAN = offer_gate(); }

static void gate_after_begin_sees_the_voice(void)
{
    feed_fresh();
    GATE_RAN = -1;
    AFTER_BEGIN = gate_after_begin;
    CHECK(feed_page_tap() == MAX_TALK_DO_BEGIN);
    AFTER_BEGIN = NULL;
    CHECK(GATE_RAN == 0 && !F.update.held && pro_voice_open() && F.talk.phase == MAX_TALK_STARTING);
    REC.mic_tried = true;
    now += 100;
    feed_step();
    CHECK(F.talk.phase == MAX_TALK_LISTENING && REC.recording && REC.cancels == 0);
}

// 26. The gate, then a card's Reply: the card is back on its row with "Updating" on its line, and nothing is sent.
static void reply_after_the_gate_backs_out(void)
{
    card_on_the_glass();
    CHECK(offer_gate());
    CHECK(reply_tap("c1") == MAX_TALK_DO_BEGIN);
    CHECK(!pro_voice_open() && REC.stops == 0 && F.card.up && !F.card.replying && F.talk.phase == MAX_TALK_IDLE);
    max_screen_t sc;
    max_feed_screen(&F, &sc);
    const char *line = max_feed_card_line(&M.needs, ht_needs_page(&M.needs), &F.talk, now);
    CHECK(sc.kind == MAX_SCREEN_CARD && line && strcmp(line, "Updating") == 0);
}

// 27. The gate, then the offer refused before any screen: the page's tap listens again.
static void end_gate_lets_talk_back(void)
{
    feed_fresh();
    CHECK(offer_gate());
    end_gate();
    CHECK(!F.update.held);
    feed_listen();
    CHECK(REC.starts == 1 && REC.cancels == 0);
}

int main(void)
{
    snprintf(A1.id, sizeof A1.id, "a1");
    snprintf(A1.name, sizeof A1.name, "Alpha");
    snprintf(A1.engine, sizeof A1.engine, "claude");
    step_mid_begin();
    refused();
    still_sending();
    send_then_ok();
    send_then_error();
    silence();
    tap_before_mic();
    cap();
    no_reply();
    mic_never_opens();
    recorder_stopped();
    link_lost_listening();
    close_then_late_result();
    orphan();
    next_talk_silent();
    next_talk_refused();
    error_after_a_step();
    card_reply_reached();
    card_reply_cap_needs_off();
    card_reply_reached_after_a_step();
    card_reply_refused_after_a_step();
    gate_refused_while_listening();
    gate_refused_while_starting();
    talk_after_the_gate_backs_out();
    gate_after_begin_sees_the_voice();
    reply_after_the_gate_backs_out();
    end_gate_lets_talk_back();
    printf("test_max_talk_voice: %d checks passed\n", checks);
    return 0;
}
