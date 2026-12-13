// Talk's rules (spec section 5). Pure C11: no lock, no I/O, no ESP-IDF; every time is the caller's now_ms. max_app.c
// calls each under its lock and makes the Pro's voice call a result names after releasing it (app/pro_voice.h).
//
// Times are the uint32 millisecond counter, compared wrap-safe: it wraps after 49.7 days of uptime.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "pod/pod_model.h"   // pod_agent_t, ID_MAX, CABLE_NAME_MAX

#define MAX_TALK_WAVE 40              // bars, one pro_rec_level() sample each
#define MAX_TALK_WAVE_MS 100u         // at most one sample this often, while listening
#define MAX_TALK_SILENCE_MS 10000u    // nothing heard this long after the mic opened: cancelled, nothing sent
#define MAX_TALK_CAP_S 600u           // the clock stops by 10:00 (usually 9:59: pro_voice.c's cap counts from the begin)
#define MAX_TALK_NOTICE_MS 3000u
#define MAX_TALK_NOTICE_BYTES 128     // cut on a codepoint; the view ends a longer one with an ellipsis

typedef enum { MAX_TALK_IDLE, MAX_TALK_STARTING, MAX_TALK_LISTENING, MAX_TALK_SENDING } max_talk_phase_t;
// What max_app.c does next, with no lock held.
typedef enum {
    MAX_TALK_DO_NOTHING,
    MAX_TALK_DO_BEGIN,    // pro_voice_begin(t->agent, t->reply[0] ? t->reply : NULL), then max_feed_talk_begun
    MAX_TALK_DO_SEND,     // pro_voice_end(true)
    MAX_TALK_DO_CANCEL,   // pro_voice_end(false)
} max_talk_do_t;
// The voice, read under the Max's lock once a render step: pro_voice_open/_waiting/_start_pending, pro_rec_heard/_level.
typedef struct { bool open, waiting, start_pending, heard; unsigned level; } max_voice_t;

typedef struct {
    max_talk_phase_t phase;                        // Talk is on the glass while not IDLE
    bool begin_pending;                            // between max_talk_start's BEGIN and max_talk_begun
    bool heard;                                    // speech seen while listening: the silence rule is off for this talk
    bool voice_gone;                               // a step took Talk down for its voice closed: a reply that read it
                                                   // open before pro_voice_tick closed it may still come, and shows
    bool result_arriving;                          // a reply is closing the voice: the step does nothing, leaving Talk
                                                   // to it, until max_talk_result
    char agent[ID_MAX], name[CABLE_NAME_MAX], engine[12];   // copied at the start: Talk draws after its agent leaves
    char reply[16];                                // the card row a Reply answers ("" for Talk): pro_voice_begin's replyId;
                                                   // set by every start, refused too, and kept after the talk: whose
                                                   // notice it is (max_feed_card_line)
    char quote[240];                               // that row's text when the Reply began: the quoted line
    uint32_t mic_ms;                               // LISTENING began (the mic opened)
    uint32_t clock_s;                              // the clock, frozen at the send
    uint8_t wave[MAX_TALK_WAVE]; int wave_head; uint32_t wave_ms;
    char notice[MAX_TALK_NOTICE_BYTES]; uint32_t notice_until; bool notice_on;
    uint32_t talks, sent, cancels, silent, vfail;  // the heartbeat's, from boot (spec section 8)
} max_talk_t;   // zero-initialised: idle

// The page's tap on an agent that can talk. `voice_open`: pro_voice_open() before the tap.
max_talk_do_t max_talk_start(max_talk_t *t, const pod_agent_t *a, bool voice_open, uint32_t now_ms);
// A card's Reply: max_talk_start's rules, with agent, name and engine as pod_model_need_who gives them (the agent may
// not be listed), and reply and quote set. max_talk_start clears both.
max_talk_do_t max_talk_reply(max_talk_t *t, const char *agent, const char *name, const char *engine, const char *row,
                             const char *quote, bool voice_open, uint32_t now_ms);
// pro_voice_begin returned; `voice_open`: pro_voice_open() after it (false: the start was refused).
void max_talk_begun(max_talk_t *t, bool voice_open, uint32_t now_ms);
// pro_voice_begin returned and its voice was ended at once (an update holds voice off): as max_talk_begun refused, with
// `why` as the notice.
void max_talk_backed_out(max_talk_t *t, const char *why, uint32_t now_ms);
// A tap on Talk: `on_close` the close, else anywhere. `start_pending`: pro_voice_start_pending().
max_talk_do_t max_talk_tap(max_talk_t *t, bool on_close, bool start_pending, uint32_t now_ms);
// The render step, after pro_voice_tick: the mic opening, the cap's send, the silence rule, the wave and orphans (an
// open voice with Talk idle and no clip sent). None of them while a reply is arriving.
max_talk_do_t max_talk_tick(max_talk_t *t, const max_voice_t *v, uint32_t now_ms);
// pro_app_voice_result, under the lock before its pro_voice_close (#4943): until max_talk_result, which the same call
// makes next, the step does nothing, leaving Talk and a card's Reply to that result instead of ending them for the
// voice it closes.
void max_talk_result_arriving(max_talk_t *t);
// pro_app_voice_result. `voice_was_open`: pro_voice_open() before its pro_voice_close().
void max_talk_result(max_talk_t *t, bool voice_was_open, bool ok, const char *text, uint32_t now_ms);
void max_talk_notice(max_talk_t *t, const char *text, uint32_t now_ms);   // pro_app_notice
void max_talk_link_lost(max_talk_t *t);
// Talk taken down under the person, not by its voice (a Reply whose row went with needs off): idle at once, so no tap
// sends it; the voice it leaves open is the next max_talk_tick's orphan. Counted in no heartbeat number.
void max_talk_drop(max_talk_t *t);
uint32_t max_talk_clock_s(const max_talk_t *t, uint32_t now_ms);
unsigned max_talk_bar(const max_talk_t *t, int i);                  // 0..4; i 0 = the newest sample
const char *max_talk_notice_now(const max_talk_t *t, uint32_t now_ms);   // NULL when none, or after its 3 s
