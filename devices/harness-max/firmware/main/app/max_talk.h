// Talk's rules (spec section 5). Pure C11: no lock, no I/O, no ESP-IDF; every time is the caller's now_ms. max_app.c
// calls each under its lock and makes the Pro's voice call a result names after releasing it (app/pro_voice.h).
//
// Times are the uint32 millisecond counter, compared wrap-safe: it wraps after 49.7 days of uptime.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "pod/pod_model.h"   // pod_agent_t, ID_MAX, CABLE_NAME_MAX

#define MAX_TALK_WAVE 80              // bars, one pro_rec_envelope() sample each: 8 s of the voice (#5975)
// The wave's levels (#5448): the meter's envelope (peak to peak of 16-bit PCM, 0..65535) on a 3 dB scale. Level 1
// starts a step above the meter's benched silence (64) and level 15 at 11,586, -15 dB from full scale, so loud close
// speech reaches the top without clipping a whole utterance there. A first scale, reasoned from the recorder's format;
// the first flash measures it (max_talk_levels) and a follow-up tunes it.
#define MAX_TALK_LEVELS 16
#define MAX_TALK_LEVEL_BINS 64        // quarter octaves of the envelope (1.5 dB), for a session's median
#define MAX_TALK_WAVE_MS 100u         // at most one sample this often, while listening
#define MAX_TALK_SILENCE_MS 10000u    // nothing heard this long after the mic opened: cancelled, nothing sent
#define MAX_TALK_SERIES (MAX_TALK_SILENCE_MS / MAX_TALK_WAVE_MS)   // a session's first levels: the 10 s the rule judges
// Heard: the recorder's gate (pro_rec_heard), or this many wave samples of a sound held at or over the speech envelope
// across a whole sample (over it at the last sample too, and not only fading since), in total: about 300 ms of it at
// one sample per MAX_TALK_WAVE_MS. A lone knock or pop never counts. The Max's mic is quieter than the Pro's, so speech
// dips under the gate's bar between words and it can miss a whole talk (#5912). The band is 6 dB over the loudest
// room-floor median, at the mic's 42 dB (MAX_MIC_GAIN_DB): logged at 36 dB, the floor's median was at most 1,024 and
// its quiet samples at most level 9 (2,048), speech mostly 1.5k-4k (Max USB log 2026-12-22); each doubles at 42.
// Speech then mostly sits at 3k-8k (levels 11-13); the band is the start of level 12.
#define MAX_TALK_SPEECH_ENVELOPE 4096u
#define MAX_TALK_SPEECH_SAMPLES 3u
// Held, not the fade of an earlier peak: over 4/5 of the last sample. The meter holds a peak and fades it 31/32 a 10 ms
// read (voice_level_feed), to at most x0.728 in a sample's 10 reads, so a knock's fade never counts however loud; 4/5
// leaves margin for a sample up to 2 reads short.
#define MAX_TALK_SPEECH_HOLD_NUM 4u
#define MAX_TALK_SPEECH_HOLD_DEN 5u
#define MAX_TALK_CAP_S 600u           // the clock stops by 10:00 (usually 9:59: pro_voice.c's cap counts from the begin)
#define MAX_TALK_NOTICE_MS 3000u
#define MAX_TALK_NOTICE_BYTES 128     // cut on a codepoint; the view ends a longer one with an ellipsis

typedef enum { MAX_TALK_IDLE, MAX_TALK_STARTING, MAX_TALK_LISTENING, MAX_TALK_SENDING } max_talk_phase_t;
// What max_app.c does next, with no lock held.
typedef enum {
    MAX_TALK_DO_NOTHING,
    MAX_TALK_DO_BEGIN,    // pro_voice_begin(t->agent, t->reply[0] ? t->reply : NULL, NULL, NULL), then max_feed_talk_begun
    MAX_TALK_DO_SEND,     // pro_voice_end(true)
    MAX_TALK_DO_CANCEL,   // pro_voice_end(false)
} max_talk_do_t;
// The voice, read under the Max's lock once a render step: pro_voice_open/_waiting/_start_pending, pro_rec_heard and
// pro_rec_envelope.
typedef struct { bool open, waiting, start_pending, heard; uint32_t envelope; } max_voice_t;
// A Talk session's envelope, for its two log lines: the samples, the least and greatest, the median to a quarter
// octave (its bin's lower edge), and its first MAX_TALK_SERIES samples' levels as hex digits, 0..f, NUL-terminated:
// what the silence rule judged, step by step. Numbers only: no audio is kept.
typedef struct { uint32_t n, min, median, max; char series[MAX_TALK_SERIES + 1]; } max_talk_levels_t;

typedef struct {
    max_talk_phase_t phase;                        // Talk is on the glass while not IDLE
    bool begin_pending;                            // between max_talk_start's BEGIN and max_talk_begun
    bool heard;                                    // speech seen while listening (the gate or the speech samples): the
                                                   // silence rule is off for this talk
    bool voice_gone;                               // a step took Talk down for its voice closed: a reply that read it
                                                   // open before pro_voice_tick closed it may still come, and shows
    bool result_arriving;                          // a reply is closing the voice: the step does nothing, leaving Talk
                                                   // to it, until max_talk_result
    char agent[ID_MAX], name[CABLE_NAME_MAX], engine[12];   // copied at the start: Talk draws after its agent leaves
    char reply[16];                                // the card row a Reply answers ("" for Talk): pro_voice_begin's replyId;
                                                   // set by every start, refused too, and kept after the talk: whose
                                                   // notice it is (max_feed_card_line)
    char host[16];                                 // the agent's app (pod_agent_t.host), "" unknown: the header's icon
    uint32_t mic_ms;                               // LISTENING began (the mic opened)
    uint32_t clock_s;                              // the clock, frozen at the send
    uint32_t sent_ms;                              // SENDING began: its pet's scene plays from here
    uint8_t wave[MAX_TALK_WAVE]; int wave_head; uint32_t wave_ms;   // levels, 0..MAX_TALK_LEVELS - 1
    uint32_t level_n, level_min, level_max;        // this session's samples, kept after it ends for its log lines
    uint8_t series[MAX_TALK_SERIES];               // its first samples' levels, as many as level_n counts up to this
    uint32_t speech_n, speech_last;                // its held samples at or over MAX_TALK_SPEECH_ENVELOPE, until
                                                   // heard, and the last sample's envelope
    uint16_t level_bins[MAX_TALK_LEVEL_BINS];
    bool levels_taken;                             // its log line written (max_talk_levels_take)
    char notice[MAX_TALK_NOTICE_BYTES]; uint32_t notice_until; bool notice_on;
    uint32_t talks, sent, cancels, silent, vfail;  // the heartbeat's, from boot (spec section 8)
} max_talk_t;   // zero-initialised: idle

// The page's tap on an agent that can talk. `voice_open`: pro_voice_open() before the tap.
max_talk_do_t max_talk_start(max_talk_t *t, const pod_agent_t *a, bool voice_open, uint32_t now_ms);
// A card's Reply: max_talk_start's rules, with agent, name and engine as pod_model_need_who gives them (the agent may
// not be listed, so its app may be ""), and reply set; max_talk_start clears it.
max_talk_do_t max_talk_reply(max_talk_t *t, const char *agent, const char *name, const char *engine, const char *host,
                             const char *row, bool voice_open, uint32_t now_ms);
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
unsigned max_talk_bar(const max_talk_t *t, int i);                  // 0..15; i 0 = the newest sample
unsigned max_talk_level_of(uint32_t envelope);                      // the envelope's level, 0..MAX_TALK_LEVELS - 1
// The last session's envelope numbers, once it has left listening: true once a session (send, cancel, the silence
// rule, the cap, a lost link, a drop or a reply alike), false while listening, again, or for a session with no
// sample. Its next mic opening starts them again, so the caller takes them before the step that may open it.
bool max_talk_levels_take(max_talk_t *t, max_talk_levels_t *out);
const char *max_talk_notice_now(const max_talk_t *t, uint32_t now_ms);   // NULL when none, or after its 3 s
