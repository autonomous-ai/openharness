// Talk's rules (max_talk.h). Pure, so the host tests replay every interleaving of the touch, render and cable_link
// tasks, alone and over the Pro's real pro_voice.c.
#include "max_talk.h"

#include <string.h>

// One notice for every caller: cut on a codepoint, shown for MAX_TALK_NOTICE_MS. Each caller counts its own vfail.
static void show(max_talk_t *t, const char *text, uint32_t now_ms)
{
    pod_copy_str(t->notice, sizeof t->notice, text);
    t->notice_until = now_ms + MAX_TALK_NOTICE_MS;
    t->notice_on = true;
}

// The page's Talk and a card's Reply start alike; only a Reply names a row.
static max_talk_do_t start(max_talk_t *t, const char *agent, const char *name, const char *engine, const char *host,
                           const char *row, bool voice_open, uint32_t now_ms)
{
    if (t->phase != MAX_TALK_IDLE || t->begin_pending) return MAX_TALK_DO_NOTHING;
    // Named before the refusal below too: a notice belongs to the card whose row this is (max_feed_card_line), and a
    // page Talk's to no card.
    pod_copy_str(t->reply, sizeof t->reply, row);
    if (voice_open) {   // the last talk's clip is still out: pro_voice_begin would leave it and start nothing
        show(t, "Still sending the last message", now_ms);
        t->vfail++;
        return MAX_TALK_DO_NOTHING;
    }
    pod_copy_str(t->agent, sizeof t->agent, agent);
    pod_copy_str(t->name, sizeof t->name, name);
    pod_copy_str(t->engine, sizeof t->engine, engine);
    pod_copy_str(t->host, sizeof t->host, host);
    t->phase = MAX_TALK_STARTING;
    t->begin_pending = true;
    t->heard = false;
    t->voice_gone = false;
    memset(t->wave, 0, sizeof t->wave);
    t->wave_head = 0;
    t->notice_on = false;
    t->talks++;
    return MAX_TALK_DO_BEGIN;
}

max_talk_do_t max_talk_start(max_talk_t *t, const pod_agent_t *a, bool voice_open, uint32_t now_ms)
{
    return start(t, a->id, a->name, a->engine, a->host, "", voice_open, now_ms);
}

max_talk_do_t max_talk_reply(max_talk_t *t, const char *agent, const char *name, const char *engine, const char *host,
                             const char *row, bool voice_open, uint32_t now_ms)
{
    return start(t, agent, name, engine, host, row, voice_open, now_ms);
}

void max_talk_begun(max_talk_t *t, bool voice_open, uint32_t now_ms)
{
    if (voice_open) t->begin_pending = false;
    else max_talk_backed_out(t, "Can't talk right now", now_ms);   // no recorder, or the last clip still finishing
}

void max_talk_backed_out(max_talk_t *t, const char *why, uint32_t now_ms)
{
    t->begin_pending = false;
    // Only a Talk still waiting for this begin is judged: a link lost meanwhile already took it down.
    if (t->phase != MAX_TALK_STARTING) return;
    t->phase = MAX_TALK_IDLE;
    show(t, why, now_ms);
    t->vfail++;
}

max_talk_do_t max_talk_tap(max_talk_t *t, bool on_close, bool start_pending, uint32_t now_ms)
{
    if (t->begin_pending || t->phase == MAX_TALK_IDLE) return MAX_TALK_DO_NOTHING;
    if (t->phase == MAX_TALK_SENDING) {
        if (!on_close) return MAX_TALK_DO_NOTHING;
    } else if (!on_close && !start_pending) {
        t->clock_s = max_talk_clock_s(t, now_ms);
        t->phase = MAX_TALK_SENDING;
        t->sent_ms = now_ms;
        t->sent++;
        return MAX_TALK_DO_SEND;
    }
    // The close, or a tap before the mic opened (nothing to send yet). While sending, the recorder's voice.abort
    // takes the clip back.
    t->phase = MAX_TALK_IDLE;
    t->cancels++;
    return MAX_TALK_DO_CANCEL;
}

// Level i (1..15) starts at 64 x 2^(i/2), rounded up: 3 dB steps.
static const uint32_t LEVEL_START[MAX_TALK_LEVELS - 1] = {91,   128,  182,  256,  363,  512,  725, 1024,
                                                          1449, 2048, 2897, 4096, 5793, 8192, 11586};

unsigned max_talk_level_of(uint32_t envelope)
{
    unsigned level = 0;
    while (level < MAX_TALK_LEVELS - 1 && envelope >= LEVEL_START[level]) level++;
    return level;
}

// 2^(j/4) in ten-thousandths: a quarter octave's steps.
// Rounded down: a few envelopes at an edge fall a bin high, well inside a 1.5 dB step.
static const uint32_t QUARTER[4] = {10000, 11892, 14142, 16817};

// The envelope's quarter-octave bin, floor(4 log2 envelope), the top one for anything past 2^16.
static unsigned bin_of(uint32_t envelope)
{
    if (!envelope) return 0;
    unsigned k = 0;
    while (k < 31 && envelope >> (k + 1)) k++;
    unsigned j = 0;
    while (j < 3 && (uint64_t)envelope * 10000 >= ((uint64_t)1 << k) * QUARTER[j + 1]) j++;
    const unsigned bin = 4 * k + j;
    return bin < MAX_TALK_LEVEL_BINS ? bin : MAX_TALK_LEVEL_BINS - 1;
}

static void level_count(max_talk_t *t, uint32_t envelope)
{
    if (!t->level_n || envelope < t->level_min) t->level_min = envelope;
    if (envelope > t->level_max) t->level_max = envelope;
    t->level_n++;
    uint16_t *bin = &t->level_bins[bin_of(envelope)];
    if (*bin < UINT16_MAX) (*bin)++;
}

max_talk_do_t max_talk_tick(max_talk_t *t, const max_voice_t *v, uint32_t now_ms)
{
    // A reply is closing the voice outside the lock and ends Talk (and a Reply) itself once it has the lock, so the
    // whole step waits for it: the voice gone or the silence rule would end them first and leave the reply nobody to
    // answer, the orphan rule would abort the voice the reply closes, and the rest (the mic opening, the cap's send,
    // the wave) is for a Talk the reply ends.
    if (t->result_arriving) return MAX_TALK_DO_NOTHING;
    // A voice open with no Talk on the glass is a cross-task race: ended, as the Pro's tick does. A begin in flight
    // owns the voice it is opening, and a clip already sent (the cap's, as needs off took its Reply down) waits for
    // its reply, as the Pro's orphan rule leaves it.
    if (t->phase == MAX_TALK_IDLE)
        return v->open && !v->waiting && !t->begin_pending ? MAX_TALK_DO_CANCEL : MAX_TALK_DO_NOTHING;
    // The voice is over. pro_voice_tick's notice already said why, and a reply that read the voice open just before
    // still says its own once it has the lock (voice_gone), so nothing is added here.
    if (!v->open && !t->begin_pending) {
        t->phase = MAX_TALK_IDLE;
        t->voice_gone = true;
        return MAX_TALK_DO_NOTHING;
    }
    // The capture task has tried the mic. Not pro_rec_recording(): it turns true inside pro_rec_start, before then.
    // Only once the begin returned: pro_voice_begin opens the voice before pro_rec_start clears the last talk's mic
    // tried and heard.
    if (t->phase == MAX_TALK_STARTING && !t->begin_pending && v->open && !v->waiting && !v->start_pending) {
        t->phase = MAX_TALK_LISTENING;
        t->mic_ms = t->wave_ms = now_ms;
        // A session's numbers start with its mic: the last one's are gone, taken or not (max_talk_levels_take).
        t->level_n = t->level_min = t->level_max = t->speech_n = t->speech_last = 0;
        memset(t->level_bins, 0, sizeof t->level_bins);
        t->levels_taken = false;
    }
    if (t->phase != MAX_TALK_LISTENING) return MAX_TALK_DO_NOTHING;
    if (v->waiting) {   // pro_voice_tick's 600 s cap sent the clip
        t->clock_s = max_talk_clock_s(t, now_ms);
        t->phase = MAX_TALK_SENDING;
        t->sent_ms = now_ms;
        t->sent++;
        return MAX_TALK_DO_NOTHING;
    }
    if (v->heard) t->heard = true;
    if (!t->heard && now_ms - t->mic_ms >= MAX_TALK_SILENCE_MS) {   // with no words on the glass (decision 5)
        t->phase = MAX_TALK_IDLE;
        t->silent++;
        return MAX_TALK_DO_CANCEL;
    }
    if (now_ms - t->wave_ms >= MAX_TALK_WAVE_MS) {
        t->wave_head = (t->wave_head + 1) % MAX_TALK_WAVE;
        t->wave[t->wave_head] = (uint8_t)max_talk_level_of(v->envelope);
        t->wave_ms = now_ms;
        if (t->level_n < MAX_TALK_SERIES) t->series[t->level_n] = t->wave[t->wave_head];
        level_count(t, v->envelope);
        // Speech by the envelope too, as the Max's quiet mic can leave the gate shut: a sound over the band at both
        // ends of a sample and held, not a peak's fade (MAX_TALK_SPEECH_ENVELOPE). 16-bit envelopes: the products fit.
        const bool held = t->speech_last >= MAX_TALK_SPEECH_ENVELOPE && v->envelope >= MAX_TALK_SPEECH_ENVELOPE &&
                          v->envelope * MAX_TALK_SPEECH_HOLD_DEN > t->speech_last * MAX_TALK_SPEECH_HOLD_NUM;
        t->speech_last = v->envelope;
        if (!t->heard && held && ++t->speech_n >= MAX_TALK_SPEECH_SAMPLES) t->heard = true;
    }
    return MAX_TALK_DO_NOTHING;
}

void max_talk_result_arriving(max_talk_t *t) { t->result_arriving = true; }

void max_talk_result(max_talk_t *t, bool voice_was_open, bool ok, const char *text, uint32_t now_ms)
{
    t->result_arriving = false;   // first: no path out of here leaves a step held off
    // Nobody waits for it: the close, the 65 s notice or the link already ended it (Talk idle: also when the close ran
    // between the cable task's pro_voice_open() and this), unless a step took Talk down for a voice pro_voice_tick
    // closed after this reply read it open (the reply's own close holds the step off).
    if (!voice_was_open || (t->phase == MAX_TALK_IDLE && !t->voice_gone)) return;
    t->phase = MAX_TALK_IDLE;      // begin_pending stays: a begin in flight clears its own
    t->voice_gone = false;         // its words, once
    if (ok) return;                // the turn that starts turns the page to Working
    show(t, text && text[0] ? text : "Voice failed", now_ms);
    t->vfail++;
}

void max_talk_notice(max_talk_t *t, const char *text, uint32_t now_ms)
{
    show(t, text, now_ms);
    t->vfail++;
}

void max_talk_link_lost(max_talk_t *t)
{
    // Not connected takes the glass. begin_pending and the counters stay: a begin in flight clears its own flag.
    t->phase = MAX_TALK_IDLE;
    t->voice_gone = false;
    t->notice_on = false;
}

void max_talk_drop(max_talk_t *t)
{
    // begin_pending stays: a begin in flight clears its own flag, and owns the voice until then.
    t->phase = MAX_TALK_IDLE;
    t->voice_gone = false;   // nobody waits for a result: the orphan's cancel is its end
}

uint32_t max_talk_clock_s(const max_talk_t *t, uint32_t now_ms)
{
    if (t->phase == MAX_TALK_SENDING) return t->clock_s;
    if (t->phase != MAX_TALK_LISTENING) return 0;
    const uint32_t s = (now_ms - t->mic_ms) / 1000;
    return s < MAX_TALK_CAP_S ? s : MAX_TALK_CAP_S;
}

bool max_talk_levels_take(max_talk_t *t, max_talk_levels_t *out)
{
    if (t->phase == MAX_TALK_LISTENING || !t->level_n || t->levels_taken) return false;
    t->levels_taken = true;
    uint32_t seen = 0;
    unsigned b = 0;
    for (; b < MAX_TALK_LEVEL_BINS - 1; b++)
        if ((seen += t->level_bins[b]) >= (t->level_n + 1) / 2) break;
    const uint32_t edge = ((uint32_t)1 << (b / 4)) * QUARTER[b % 4];   // the bin's lower edge, in ten-thousandths
    // Within the least and greatest seen: bin 0 holds 0 and 1, so a dead mic's median reads 0, not its edge's 1.
    uint32_t median = (edge + 5000) / 10000;
    if (median < t->level_min) median = t->level_min;
    if (median > t->level_max) median = t->level_max;
    *out = (max_talk_levels_t){t->level_n, t->level_min, median, t->level_max, ""};
    const uint32_t n = t->level_n < MAX_TALK_SERIES ? t->level_n : MAX_TALK_SERIES;
    for (uint32_t k = 0; k < n; k++) out->series[k] = "0123456789abcdef"[t->series[k]];
    out->series[n] = '\0';
    return true;
}

unsigned max_talk_bar(const max_talk_t *t, int i)
{
    if (t->phase != MAX_TALK_LISTENING || i < 0 || i >= MAX_TALK_WAVE) return 0;
    return t->wave[(t->wave_head - i + MAX_TALK_WAVE) % MAX_TALK_WAVE];
}

const char *max_talk_notice_now(const max_talk_t *t, uint32_t now_ms)
{
    return t->notice_on && (int32_t)(now_ms - t->notice_until) < 0 ? t->notice : NULL;
}
