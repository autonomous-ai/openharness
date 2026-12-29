// Talk's rules (main/app/max_talk.c), alone: the start and a refused one, the mic opening, the silence rule before and
// after speech, send and cancel, the reply and one on its way, orphans, a lost link, the wave, the clock and the
// notice, also across the millisecond counter's wrap, and a card's Reply. test_max_talk_voice.c runs the same rules
// over the Pro's real pro_voice.c.
// Built alone: cc ... -I main/app -I <pro>/main -I <pro>/main/pod main/app/max_talk.c <pro>/main/pod/pod_model.c
//              <pro>/main/pod/needs.c this.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_talk.h"
#include "talk_trace.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static pod_agent_t A;   // about 5 KB: kept off the stack
static const max_voice_t CLOSED = {0};
static const max_voice_t PENDING = {.open = true, .start_pending = true};   // begun, the mic not tried yet
static const max_voice_t OPEN = {.open = true};                             // the mic tried: listening

static bool notice_is(const max_talk_t *t, uint32_t now, const char *text)
{
    const char *n = max_talk_notice_now(t, now);
    return n && strcmp(n, text) == 0;
}

// A talk whose begin returned with the voice open at `at`: STARTING.
static void begun(max_talk_t *t, uint32_t at)
{
    memset(t, 0, sizeof *t);
    CHECK(max_talk_start(t, &A, false, at) == MAX_TALK_DO_BEGIN);
    max_talk_begun(t, true, at);
    CHECK(t->phase == MAX_TALK_STARTING && !t->begin_pending);
}

// ... and the mic opened at `mic`: LISTENING.
static void listening(max_talk_t *t, uint32_t mic)
{
    begun(t, mic);
    CHECK(max_talk_tick(t, &OPEN, mic) == MAX_TALK_DO_NOTHING);
    CHECK(t->phase == MAX_TALK_LISTENING && t->mic_ms == mic);
}

static void test_start(void)
{
    max_talk_t t = {0};
    max_talk_notice(&t, "Voice failed", 900);   // the last talk's notice: a new talk clears it
    CHECK(max_talk_start(&t, &A, false, 1000) == MAX_TALK_DO_BEGIN);
    CHECK(t.phase == MAX_TALK_STARTING && t.begin_pending && t.talks == 1);
    CHECK(strcmp(t.agent, "a1") == 0 && strcmp(t.name, "Alpha") == 0 && strcmp(t.engine, "claude") == 0);
    CHECK(max_talk_notice_now(&t, 1000) == NULL);

    // Talk up, or a begin still in flight: nothing.
    CHECK(max_talk_start(&t, &A, false, 1100) == MAX_TALK_DO_NOTHING);
    max_talk_link_lost(&t);
    CHECK(t.phase == MAX_TALK_IDLE && t.begin_pending);
    CHECK(max_talk_start(&t, &A, false, 1200) == MAX_TALK_DO_NOTHING);
    CHECK(t.talks == 1);

    // The last talk's speech and wave do not carry into the next one.
    const max_voice_t loud = {.open = true, .heard = true, .envelope = 20000};
    listening(&t, 2000);
    CHECK(max_talk_tick(&t, &loud, 2100) == MAX_TALK_DO_NOTHING);
    CHECK(t.heard && max_talk_bar(&t, 0) == 15);
    max_talk_result(&t, true, true, "a1", 2200);
    CHECK(max_talk_start(&t, &A, false, 3000) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&t, true, 3000);
    CHECK(max_talk_tick(&t, &OPEN, 3000) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && !t.heard && max_talk_bar(&t, 0) == 0 && t.talks == 2);
    // Its mic opening started the session's numbers again: the last session's, not taken, are gone.
    max_talk_levels_t gone;
    CHECK(t.level_n == 0 && !max_talk_levels_take(&t, &gone));
}

// A voice still open from the last talk (its send not answered yet): Talk does not go up.
static void test_start_voice_open(void)
{
    max_talk_t t = {0};
    CHECK(max_talk_start(&t, &A, true, 1000) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_IDLE && !t.begin_pending && t.talks == 0 && t.vfail == 1);
    CHECK(notice_is(&t, 1000, "Still sending the last message"));
}

// A render step between the start and max_talk_begun finds no voice yet, which is not a voice gone.
static void test_begin_pending(void)
{
    max_talk_t t = {0};
    CHECK(max_talk_start(&t, &A, false, 1000) == MAX_TALK_DO_BEGIN);
    CHECK(max_talk_tick(&t, &CLOSED, 1010) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_STARTING && t.begin_pending);
    // A tap meanwhile does nothing.
    CHECK(max_talk_tap(&t, true, false, 1020) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_tap(&t, false, false, 1030) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_STARTING && t.cancels == 0 && t.sent == 0);
}

static void test_begun(void)
{
    // Refused: back to the page with the reason.
    max_talk_t t = {0};
    CHECK(max_talk_start(&t, &A, false, 1000) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&t, false, 1005);
    CHECK(t.phase == MAX_TALK_IDLE && !t.begin_pending && t.vfail == 1);
    CHECK(notice_is(&t, 1005, "Can't talk right now"));

    // Begun: STARTING until the mic has been tried.
    begun(&t, 2000);
    CHECK(max_talk_tick(&t, &PENDING, 2100) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_STARTING);
    CHECK(max_talk_tick(&t, &OPEN, 2200) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && t.mic_ms == 2200);

    // A step before max_talk_begun may read the last talk's mic and speech (pro_rec_start clears them inside the
    // begin): it judges nothing, and the first step after the begun does.
    memset(&t, 0, sizeof t);
    const max_voice_t last = {.open = true, .heard = true};
    CHECK(max_talk_start(&t, &A, false, 3000) == MAX_TALK_DO_BEGIN);
    CHECK(max_talk_tick(&t, &last, 3010) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_STARTING && t.begin_pending && !t.heard);
    max_talk_begun(&t, true, 3020);
    CHECK(t.phase == MAX_TALK_STARTING && !t.begin_pending);
    CHECK(max_talk_tick(&t, &OPEN, 3030) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && t.mic_ms == 3030 && !t.heard);

    // The link lost while the begin was in flight: its begun adds no reason to Not connected.
    memset(&t, 0, sizeof t);
    CHECK(max_talk_start(&t, &A, false, 4000) == MAX_TALK_DO_BEGIN);
    max_talk_link_lost(&t);
    max_talk_begun(&t, false, 4010);
    CHECK(t.phase == MAX_TALK_IDLE && !t.begin_pending && t.vfail == 0);
    CHECK(max_talk_notice_now(&t, 4010) == NULL);
}

static void test_silence(void)
{
    max_talk_t t;
    listening(&t, 1000);
    CHECK(max_talk_tick(&t, &OPEN, 1000 + 9999) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING);
    CHECK(max_talk_tick(&t, &OPEN, 1000 + 10000) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && t.silent == 1 && t.cancels == 0 && t.vfail == 0);
    CHECK(max_talk_notice_now(&t, 1000 + 10000) == NULL);   // no words on the glass

    // Heard once: the rule is off for this talk.
    const max_voice_t heard = {.open = true, .heard = true};
    listening(&t, 1000);
    CHECK(max_talk_tick(&t, &heard, 1000 + 5000) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_tick(&t, &OPEN, 1000 + 20000) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && t.silent == 0);

    // Heard while STARTING does not count.
    const max_voice_t early = {.open = true, .start_pending = true, .heard = true};
    begun(&t, 1000);
    CHECK(max_talk_tick(&t, &early, 1500) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_STARTING && !t.heard);
    CHECK(max_talk_tick(&t, &OPEN, 2000) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_tick(&t, &OPEN, 2000 + 10000) == MAX_TALK_DO_CANCEL);
    CHECK(t.silent == 1);
}

// The Max's mic is quieter than the Pro's, so the recorder's gate (an unbroken 320 ms over its bar) can miss speech
// that dips between words: the wave's envelope counts it too (#5912). `runs` (10 s of them) through the Pro's real
// meter, with the gate shut, one tick every MAX_TALK_WAVE_MS from the mic's opening: what the step answers at the
// silence rule's moment.
static max_talk_do_t listen_through(max_talk_t *t, const talk_run_t *runs, unsigned n_runs)
{
    uint32_t env[MAX_TALK_SILENCE_MS / MAX_TALK_WAVE_MS];
    const unsigned n = talk_envelopes(runs, n_runs, env, sizeof env / sizeof env[0]);
    CHECK(n == sizeof env / sizeof env[0]);
    listening(t, 1000);
    for (unsigned k = 0; k + 1 < n; k++) {
        const max_voice_t v = {.open = true, .envelope = env[k]};
        CHECK(max_talk_tick(t, &v, 1000 + (k + 1) * MAX_TALK_WAVE_MS) == MAX_TALK_DO_NOTHING);
    }
    const max_voice_t v = {.open = true, .envelope = env[n - 1]};
    return max_talk_tick(t, &v, 1000 + MAX_TALK_SILENCE_MS);
}

#define RUNS(r) r, sizeof r / sizeof r[0]

// The mic records 6 dB louder than when these talks were logged (MAX_MIC_GAIN_DB 36 -> 42, #5912): each span doubled,
// to the meter's ceiling. `out` holds at least n_runs.
static unsigned louder(const talk_run_t *runs, unsigned n_runs, talk_run_t *out)
{
    for (unsigned i = 0; i < n_runs; i++)
        out[i] = (talk_run_t){runs[i].span * 2 < 65534 ? runs[i].span * 2 : 65534, runs[i].ms};
    return n_runs;
}

// A replay's numbers as its log line gives them: its first 99 samples (the silence rule cancels before the 100th),
// ended, then taken.
static void logged(const talk_run_t *runs, unsigned n_runs, uint32_t min, uint32_t median, uint32_t max)
{
    uint32_t env[MAX_TALK_SILENCE_MS / MAX_TALK_WAVE_MS - 1];
    const unsigned n = talk_envelopes(runs, n_runs, env, sizeof env / sizeof env[0]);
    max_talk_t t;
    listening(&t, 1000);
    for (unsigned k = 0; k < n; k++) {
        const max_voice_t v = {.open = true, .envelope = env[k]};
        (void)max_talk_tick(&t, &v, 1000 + (k + 1) * MAX_TALK_WAVE_MS);
    }
    max_talk_drop(&t);
    max_talk_levels_t l;
    CHECK(max_talk_levels_take(&t, &l) && l.n == 99 && l.min == min && l.median == median && l.max == max);
}

static void test_silence_envelope(void)
{
    max_talk_t t;
    // Talks the gate never heard, cut at 10 s (Max USB log 2026-12-22): logged are each one's 99 samples' least,
    // median and greatest envelope; the shape within them is assumed: syllables of 120-300 ms mostly at 1.5k-4k with
    // short gaps, one peak reaching the greatest, and a pause of a few seconds between sentences over a floor of
    // 719-900. Diego's two card Replies at 03:37Z on the image with the 4,096 band at 36 dB (739/1,024/26,429 and
    // 719/1,218/47,706) and the 02:36:24 talk on fw 0.0.7 (724/2,896/46,215).
    const talk_run_t reply1[] = {
        {739, 500},  {2600, 180}, {880, 60},   {3100, 240}, {850, 80},   {1900, 150}, {900, 120},  {3400, 200},
        {2800, 60},  {26429, 10}, {2800, 150}, {820, 100},  {2300, 220}, {900, 90},   {3600, 180}, {880, 70},
        {1800, 160}, {900, 120},  {2500, 210}, {850, 100},  {1600, 190}, {860, 3000}, {2200, 200}, {880, 70},
        {3300, 260}, {900, 100},  {1700, 140}, {870, 80},   {2900, 220}, {900, 90},   {2100, 180}, {850, 120},
        {3200, 240}, {880, 80},   {2400, 200}, {780, 1830}};
    const talk_run_t reply2[] = {
        {719, 700},  {1900, 200}, {860, 70},   {2700, 260}, {900, 90},   {3500, 180}, {880, 60},   {2200, 230},
        {47706, 10}, {2200, 140}, {850, 100},  {1700, 160}, {900, 80},   {3000, 250}, {870, 90},   {2400, 190},
        {900, 110},  {3700, 220}, {880, 70},   {1600, 180}, {820, 3360}, {2600, 210}, {880, 80},   {3400, 240},
        {900, 90},   {1800, 150}, {860, 70},   {2800, 230}, {900, 100},  {2300, 200}, {870, 80},   {3100, 260},
        {850, 110},  {2500, 220}, {760, 1210}};
    const talk_run_t talk0236[] = {
        {724, 400},  {3200, 220}, {900, 40},   {3600, 260}, {880, 50},   {3900, 180}, {3300, 150}, {900, 40},
        {3500, 250}, {46215, 10}, {3500, 170}, {850, 50},   {3100, 200}, {3800, 170}, {900, 40},   {3400, 250},
        {880, 50},   {3700, 220}, {3000, 160}, {900, 50},   {3600, 230}, {3300, 190}, {850, 40},   {9800, 10},
        {3500, 200}, {880, 30},   {900, 2400}, {3400, 240}, {880, 40},   {3800, 200}, {3100, 180}, {900, 50},
        {3600, 260}, {870, 40},   {3300, 190}, {7800, 10},  {3900, 220}, {880, 50},   {3200, 210}, {3700, 180},
        {900, 40},   {3500, 250}, {860, 50},   {3000, 200}, {3600, 230}, {850, 40},   {3400, 220}, {880, 50},
        {3100, 190}, {800, 800}};
    talk_run_t up[64];
    logged(RUNS(reply1), 739, 1024, 26429);
    CHECK(listen_through(&t, up, louder(RUNS(reply1), up)) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && t.heard && t.silent == 0);
    logged(RUNS(reply2), 719, 1218, 47706);
    CHECK(listen_through(&t, up, louder(RUNS(reply2), up)) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && t.heard && t.silent == 0);
    logged(RUNS(talk0236), 724, 2896, 46215);
    CHECK(listen_through(&t, up, louder(RUNS(talk0236), up)) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && t.heard && t.silent == 0);

    // The room's floor alone is silence, as the louder mic records it: its median and its loudest quiet samples (level
    // 9 in the 04:05Z talk's series, up to 2,047) doubled stay under the band, the last of them only just.
    const talk_run_t room[] = {{724, 2000}, {1000, 3000}, {812, 2500}, {979, 2500}};
    CHECK(listen_through(&t, up, louder(RUNS(room), up)) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && !t.heard && t.silent == 1);
    const talk_run_t hush[] = {{866, 1000}, {2047, 2000}, {1100, 3000}, {1448, 2000}, {980, 2000}};
    CHECK(listen_through(&t, up, louder(RUNS(hush), up)) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && !t.heard && t.silent == 1);

    // A knock is one 10 ms read: the meter holds its peak and fades it 31/32 a read, over the band for 3 samples
    // (12,000) or 7 (46,000), but never a sound held across a sample. Three knocks seconds apart are not speech.
    const talk_run_t knocks[] = {{800, 500},   {12000, 10}, {800, 2490}, {46000, 10},
                                 {800, 2490},  {30000, 10}, {800, 4490}};
    CHECK(listen_through(&t, RUNS(knocks)) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && !t.heard && t.silent == 1);

    // The band's edge: just under held all along never counts; the band counts each sample it is held across, 3 in all.
    const uint32_t band = MAX_TALK_SPEECH_ENVELOPE;
    const talk_run_t under[] = {{band - 1, 10000}};
    CHECK(listen_through(&t, RUNS(under)) == MAX_TALK_DO_CANCEL && t.silent == 1);
    // A sample under the band ends a hold, though the next is over it again.
    talk_run_t sway[100];
    for (unsigned k = 0; k < 100; k++) sway[k] = (talk_run_t){k % 2 ? band - 1 : band, 100};
    CHECK(listen_through(&t, RUNS(sway)) == MAX_TALK_DO_CANCEL && t.silent == 1);
    const talk_run_t two[] = {{band, 300}, {800, 9700}};
    CHECK(listen_through(&t, RUNS(two)) == MAX_TALK_DO_CANCEL && t.silent == 1);
    const talk_run_t three[] = {{band, 300}, {800, 1000}, {band, 200}, {800, 8500}};
    CHECK(listen_through(&t, RUNS(three)) == MAX_TALK_DO_NOTHING && t.heard && t.silent == 0);

    // The count starts again with the next talk's mic: two held samples there and one here are not three.
    const max_voice_t loud = {.open = true, .envelope = 5000};
    listening(&t, 1000);
    for (uint32_t ms = 1100; ms <= 1300; ms += MAX_TALK_WAVE_MS)
        CHECK(max_talk_tick(&t, &loud, ms) == MAX_TALK_DO_NOTHING);
    CHECK(t.speech_n == 2 && !t.heard);
    CHECK(max_talk_tap(&t, true, false, 1400) == MAX_TALK_DO_CANCEL);
    CHECK(max_talk_start(&t, &A, false, 2000) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&t, true, 2000);
    CHECK(max_talk_tick(&t, &OPEN, 2000) == MAX_TALK_DO_NOTHING && t.phase == MAX_TALK_LISTENING);
    for (uint32_t ms = 2100; ms <= 2200; ms += MAX_TALK_WAVE_MS)
        CHECK(max_talk_tick(&t, &loud, ms) == MAX_TALK_DO_NOTHING);
    CHECK(t.speech_n == 1 && !t.heard);
}

static void test_send(void)
{
    max_talk_t t;
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 1000 + 7400) == MAX_TALK_DO_SEND);
    CHECK(t.phase == MAX_TALK_SENDING && t.sent == 1 && t.cancels == 0);
    CHECK(max_talk_clock_s(&t, 1000 + 7400) == 7 && max_talk_clock_s(&t, 1000 + 20000) == 7);
    // Sending: another tap does nothing; the close cancels.
    CHECK(max_talk_tap(&t, false, false, 1000 + 8000) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_SENDING);
    CHECK(max_talk_tap(&t, true, false, 1000 + 9000) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && t.cancels == 1 && t.sent == 1);
    CHECK(max_talk_tap(&t, false, false, 1000 + 9500) == MAX_TALK_DO_NOTHING);   // idle

    // Before the mic opened the same tap cancels.
    begun(&t, 1000);
    CHECK(max_talk_tap(&t, false, true, 1500) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && t.cancels == 1 && t.sent == 0);

    // The close while listening cancels.
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, true, false, 2000) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && t.cancels == 1 && t.sent == 0);
}

// pro_voice_tick's 600 s cap sent the clip: Talk says Sending.
static void test_cap(void)
{
    max_talk_t t;
    listening(&t, 1000);
    const max_voice_t sent = {.open = true, .waiting = true};
    CHECK(max_talk_tick(&t, &sent, 1000 + 600000) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_SENDING && t.sent == 1 && t.silent == 0);
    CHECK(max_talk_clock_s(&t, 1000 + 700000) == 600);
}

// When the clip was sent, however it was: by the tap, a page's Talk or a card's Reply, or by the cap. The Sending pet's
// scene plays from it, so a tap that changes nothing leaves it, and the next send moves it.
static void test_send_start(void)
{
    max_talk_t t;
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 8400) == MAX_TALK_DO_SEND && t.sent_ms == 8400);
    CHECK(max_talk_tap(&t, false, false, 9000) == MAX_TALK_DO_NOTHING && t.sent_ms == 8400);
    CHECK(max_talk_tap(&t, true, false, 9500) == MAX_TALK_DO_CANCEL);

    CHECK(max_talk_reply(&t, "a1", "Alpha", "claude", "orca", "c1", false, 20000) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&t, true, 20000);
    CHECK(max_talk_tick(&t, &OPEN, 20100) == MAX_TALK_DO_NOTHING && t.phase == MAX_TALK_LISTENING);
    CHECK(max_talk_tap(&t, false, false, 23000) == MAX_TALK_DO_SEND && t.sent_ms == 23000);

    const max_voice_t sent = {.open = true, .waiting = true};
    listening(&t, 1000);
    CHECK(max_talk_tick(&t, &sent, 601000) == MAX_TALK_DO_NOTHING && t.phase == MAX_TALK_SENDING && t.sent_ms == 601000);
    CHECK(max_talk_tick(&t, &sent, 601100) == MAX_TALK_DO_NOTHING && t.sent_ms == 601000);
}

static void test_result(void)
{
    // Reached: the page, nothing more (OK's text is the agent it went to).
    max_talk_t t;
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 3000) == MAX_TALK_DO_SEND);
    max_talk_result(&t, true, true, "a1", 4000);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 0 && max_talk_notice_now(&t, 4000) == NULL);

    // Refused: the daemon's words, else "Voice failed".
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 3000) == MAX_TALK_DO_SEND);
    max_talk_result(&t, true, false, "Agent is busy", 4000);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 1 && notice_is(&t, 4000, "Agent is busy"));
    listening(&t, 1000);
    max_talk_result(&t, true, false, "", 4000);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 1 && notice_is(&t, 4000, "Voice failed"));
    listening(&t, 1000);
    max_talk_result(&t, true, false, NULL, 4000);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 1 && notice_is(&t, 4000, "Voice failed"));

    // No voice was open (closed by the close, the 65 s wait or the link): nobody waits for it.
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 3000) == MAX_TALK_DO_SEND);
    max_talk_result(&t, false, false, "Agent is busy", 4000);
    CHECK(t.phase == MAX_TALK_SENDING && t.vfail == 0 && t.sent == 1 && max_talk_notice_now(&t, 4000) == NULL);

    // The cable task read the voice open, then the close ran whole before the reply took the lock: Talk is gone and
    // nobody waits for it.
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 3000) == MAX_TALK_DO_SEND);
    CHECK(max_talk_tap(&t, true, false, 3100) == MAX_TALK_DO_CANCEL);
    max_talk_result(&t, true, false, "Agent is busy", 3200);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 0 && max_talk_notice_now(&t, 3200) == NULL);

    // The cable task read the voice open, then pro_voice_tick closed it and a step found it closed, all before the
    // reply marked itself arriving: Talk is down, and the reply's words still show.
    const max_voice_t closed = {0};
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 3000) == MAX_TALK_DO_SEND);
    CHECK(max_talk_tick(&t, &closed, 3100) == MAX_TALK_DO_NOTHING && t.phase == MAX_TALK_IDLE);
    max_talk_result(&t, true, false, "Agent is busy", 3200);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 1 && notice_is(&t, 3200, "Agent is busy"));
    // Its words, once: the same reply cannot land twice, but a stray one after it shows nothing.
    max_talk_result(&t, true, false, "Voice failed", 3300);
    CHECK(t.vfail == 1 && notice_is(&t, 3300, "Agent is busy"));
}

// A reply on its way (#4943): marked before its pro_voice_close, the step moves nothing until max_talk_result clears
// the mark. Not the silence rule, the cap's send, the wave or the voice gone for the Talk the reply ends, nor the
// orphan rule for the voice it closes. Every result clears it, a dropped one too: the next step judges again.
static void test_result_arriving(void)
{
    max_talk_t t;
    const max_voice_t loud = {.open = true, .envelope = 3000};
    const max_voice_t sent = {.open = true, .waiting = true};
    listening(&t, 1000);
    max_talk_result_arriving(&t);
    CHECK(max_talk_tick(&t, &loud, 1000 + 100) == MAX_TALK_DO_NOTHING && max_talk_bar(&t, 0) == 0);
    CHECK(max_talk_tick(&t, &OPEN, 1000 + MAX_TALK_SILENCE_MS) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_tick(&t, &sent, 1000 + 600000) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_tick(&t, &CLOSED, 1000 + 600010) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING && !t.voice_gone && t.silent == 0 && t.sent == 0);
    max_talk_result(&t, true, false, "Agent is busy", 1000 + 600020);
    CHECK(t.phase == MAX_TALK_IDLE && !t.result_arriving && t.vfail == 1);
    CHECK(notice_is(&t, 1000 + 600020, "Agent is busy"));
    CHECK(max_talk_tick(&t, &OPEN, 1000 + 600030) == MAX_TALK_DO_CANCEL);

    // Reached while sending.
    listening(&t, 1000);
    CHECK(max_talk_tap(&t, false, false, 3000) == MAX_TALK_DO_SEND);
    max_talk_result_arriving(&t);
    CHECK(max_talk_tick(&t, &CLOSED, 3100) == MAX_TALK_DO_NOTHING && t.phase == MAX_TALK_SENDING);
    max_talk_result(&t, true, true, "a1", 3200);
    CHECK(t.phase == MAX_TALK_IDLE && !t.result_arriving && t.vfail == 0 && max_talk_notice_now(&t, 3200) == NULL);
    CHECK(max_talk_tick(&t, &OPEN, 3300) == MAX_TALK_DO_CANCEL);

    // For a voice with no Talk up (needs off took its Reply down): no orphan's cancel, and nobody waits for it.
    memset(&t, 0, sizeof t);
    max_talk_result_arriving(&t);
    CHECK(max_talk_tick(&t, &OPEN, 4000) == MAX_TALK_DO_NOTHING);
    max_talk_result(&t, true, false, "Agent is busy", 4100);
    CHECK(t.phase == MAX_TALK_IDLE && !t.result_arriving && t.vfail == 0 && max_talk_notice_now(&t, 4100) == NULL);
    CHECK(max_talk_tick(&t, &OPEN, 4200) == MAX_TALK_DO_CANCEL);
}

// pro_voice_tick's notice (pro_app_notice): shown 3 s; the step that finds the voice closed takes Talk down.
static void test_notice(void)
{
    max_talk_t t;
    begun(&t, 1000);
    max_talk_notice(&t, "The microphone did not start.", 6100);
    CHECK(t.vfail == 1);
    CHECK(max_talk_tick(&t, &CLOSED, 6100) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_IDLE && t.vfail == 1);
    CHECK(notice_is(&t, 6100 + 2999, "The microphone did not start."));
    CHECK(max_talk_notice_now(&t, 6100 + 3000) == NULL);
}

// A voice open with Talk idle is ended; one a begin in flight is opening is not.
static void test_orphan(void)
{
    max_talk_t t = {0};
    CHECK(max_talk_tick(&t, &OPEN, 1000) == MAX_TALK_DO_CANCEL);
    CHECK(t.phase == MAX_TALK_IDLE && t.cancels == 0 && t.silent == 0 && t.vfail == 0);

    CHECK(max_talk_start(&t, &A, false, 2000) == MAX_TALK_DO_BEGIN);
    max_talk_link_lost(&t);
    CHECK(max_talk_tick(&t, &OPEN, 2010) == MAX_TALK_DO_NOTHING);
    max_talk_begun(&t, true, 2020);
    CHECK(max_talk_tick(&t, &OPEN, 2030) == MAX_TALK_DO_CANCEL);
}

static void test_link_lost(void)
{
    max_talk_t t;
    listening(&t, 1000);
    max_talk_notice(&t, "Agent is busy", 1500);
    const max_talk_t before = t;
    max_talk_link_lost(&t);
    CHECK(t.phase == MAX_TALK_IDLE && max_talk_notice_now(&t, 1600) == NULL);
    CHECK(t.talks == before.talks && t.sent == before.sent && t.cancels == before.cancels &&
          t.silent == before.silent && t.vfail == before.vfail);
    CHECK(max_talk_tick(&t, &CLOSED, 1700) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_IDLE);
}

// The levels: the meter's envelope (peak to peak of 16-bit PCM, 0..65535) on a 3 dB scale. Level i (1..15) starts at
// 64 x 2^(i/2) rounded up: 91, 128, 182, 256, 363, 512, 725, 1024, 1449, 2048, 2897, 4096, 5793, 8192, 11586.
static void test_level_of(void)
{
    static const uint32_t start[] = {91, 128, 182, 256, 363, 512, 725, 1024, 1449, 2048, 2897, 4096, 5793, 8192, 11586};
    CHECK(MAX_TALK_LEVELS == 16);
    CHECK(max_talk_level_of(0) == 0 && max_talk_level_of(90) == 0);
    for (unsigned i = 1; i < MAX_TALK_LEVELS; i++) {
        if (max_talk_level_of(start[i - 1]) != i)
            fprintf(stderr, "level_of(%u) = %u, want %u\n", (unsigned)start[i - 1], max_talk_level_of(start[i - 1]), i);
        CHECK(max_talk_level_of(start[i - 1]) == i && max_talk_level_of(start[i - 1] - 1) == i - 1);
    }
    CHECK(max_talk_level_of(65535) == 15 && max_talk_level_of(UINT32_MAX) == 15);
}

static void test_wave(void)
{
    max_talk_t t;
    listening(&t, 1000);
    const max_voice_t l1 = {.open = true, .heard = true, .envelope = 100};
    const max_voice_t l2 = {.open = true, .heard = true, .envelope = 130};
    const max_voice_t l9 = {.open = true, .heard = true, .envelope = 1500};
    const max_voice_t top = {.open = true, .heard = true, .envelope = 65535};
    CHECK(max_talk_tick(&t, &l1, 1100) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_tick(&t, &l2, 1150) == MAX_TALK_DO_NOTHING);   // within 100 ms of the last sample: none
    CHECK(max_talk_tick(&t, &l9, 1200) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_bar(&t, 0) == 9 && max_talk_bar(&t, 1) == 1 && max_talk_bar(&t, 2) == 0);
    CHECK(max_talk_tick(&t, &top, 1300) == MAX_TALK_DO_NOTHING);
    CHECK(max_talk_bar(&t, 0) == 15 && max_talk_bar(&t, 1) == 9);
    CHECK(max_talk_bar(&t, MAX_TALK_WAVE) == 0);

    // A ring of samples later the oldest have left it.
    for (unsigned k = 1; k <= MAX_TALK_WAVE; k++) {
        const max_voice_t v = {.open = true, .heard = true, .envelope = 64u << (k % 8)};
        CHECK(max_talk_tick(&t, &v, 1300 + 100 * k) == MAX_TALK_DO_NOTHING);
    }
    CHECK(max_talk_bar(&t, 0) == max_talk_level_of(64u << (MAX_TALK_WAVE % 8)) &&
          max_talk_bar(&t, MAX_TALK_WAVE - 1) == max_talk_level_of(128));

    // Sending: a flat wave.
    CHECK(max_talk_tap(&t, false, false, 9000) == MAX_TALK_DO_SEND);
    for (int i = 0; i < MAX_TALK_WAVE; i++) CHECK(max_talk_bar(&t, i) == 0);
}

// Each trace through the meter and Talk's wave: the levels it reaches.
static void trace_levels(const talk_run_t *runs, unsigned n_runs, unsigned *lo, unsigned *hi, unsigned *distinct)
{
    static uint32_t env[200];
    const unsigned n = talk_envelopes(runs, n_runs, env, 200);
    CHECK(n > 0);
    max_talk_t t;
    listening(&t, 1000);
    bool seen[MAX_TALK_LEVELS] = {false};
    *lo = MAX_TALK_LEVELS;
    *hi = 0;
    for (unsigned k = 0; k < n; k++) {
        const max_voice_t v = {.open = true, .heard = true, .envelope = env[k]};
        CHECK(max_talk_tick(&t, &v, 1100 + 100 * k) == MAX_TALK_DO_NOTHING);
        const unsigned b = max_talk_bar(&t, 0);
        seen[b] = true;
        if (b < *lo) *lo = b;
        if (b > *hi) *hi = b;
    }
    *distinct = 0;
    for (unsigned i = 0; i < MAX_TALK_LEVELS; i++) *distinct += seen[i];
}

static void test_traces(void)
{
    unsigned lo, hi, distinct;
    trace_levels(TALK_QUIET, sizeof TALK_QUIET / sizeof TALK_QUIET[0], &lo, &hi, &distinct);
    CHECK(hi == 0);   // a quiet room: flat
    trace_levels(TALK_SPEECH, sizeof TALK_SPEECH / sizeof TALK_SPEECH[0], &lo, &hi, &distinct);
    // Speech: spread, its 1.2 s pause down to the floor (the trace opens on a syllable), not at the top. The meter
    // falls about 2.8 dB a bar (one level), so a short gap shows as a dip of a few levels, a long pause as the floor.
    CHECK(distinct >= 8 && lo == 0 && hi >= 12 && hi <= 14);
    trace_levels(TALK_LOUD, sizeof TALK_LOUD / sizeof TALK_LOUD[0], &lo, &hi, &distinct);
    CHECK(hi == 15 && lo >= 12);   // loud: at the top
}

// A session's levels, for its two log lines: the count, the least and greatest envelope, the median to a quarter
// octave (1.5 dB), the lower edge of its bin, and the series, its first 100 samples' levels in hex. Taken once, after
// the session has left listening; a session with no sample has none; the next session starts them again when its mic
// opens.
static void test_levels_take(void)
{
    max_talk_t t;
    max_talk_levels_t l;
    listening(&t, 1000);
    static const uint32_t env[] = {100, 400, 5000, 0, 400};
    for (unsigned k = 0; k < 5; k++) {
        const max_voice_t v = {.open = true, .heard = true, .envelope = env[k]};
        CHECK(max_talk_tick(&t, &v, 1100 + 100 * k) == MAX_TALK_DO_NOTHING);
    }
    CHECK(!max_talk_levels_take(&t, &l));   // still listening
    CHECK(max_talk_tap(&t, false, false, 2000) == MAX_TALK_DO_SEND);
    // 400 is 2^8.64: its bin starts at 2^8.5, 362.
    CHECK(max_talk_levels_take(&t, &l) && l.n == 5 && l.min == 0 && l.max == 5000 && l.median == 362);
    CHECK(strcmp(l.series, "15c05") == 0);   // 100 and 400 levels 1 and 5, 5,000 level 12
    CHECK(!max_talk_levels_take(&t, &l));   // once

    // The next session on the same Talk, its numbers its own: the mic's opening started them again.
    max_talk_result(&t, true, true, "a1", 2400);
    CHECK(max_talk_start(&t, &A, false, 2500) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&t, true, 2500);
    CHECK(max_talk_tick(&t, &OPEN, 2500) == MAX_TALK_DO_NOTHING && t.phase == MAX_TALK_LISTENING);
    for (unsigned k = 0; k < 2; k++) {
        const max_voice_t v = {.open = true, .heard = true, .envelope = 2000 + 1000 * k};
        CHECK(max_talk_tick(&t, &v, 2600 + 100 * k) == MAX_TALK_DO_NOTHING);
    }
    CHECK(max_talk_tap(&t, true, false, 2900) == MAX_TALK_DO_CANCEL);
    CHECK(max_talk_levels_take(&t, &l) && l.n == 2 && l.min == 2000 && l.max == 3000 && strcmp(l.series, "9b") == 0);
    // A Talk refused before its mic opens logs nothing again.
    CHECK(max_talk_start(&t, &A, false, 3500) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&t, false, 3500);
    CHECK(t.phase != MAX_TALK_LISTENING && !max_talk_levels_take(&t, &l));

    // The 600 s cap's samples (6,000) are counted whole; the top bin's edge (2^15.75, 55,106) is under the least
    // seen, so the median is that.
    listening(&t, 10000);
    const max_voice_t v = {.open = true, .heard = true, .envelope = 65535};
    for (unsigned k = 0; k < 6000; k++) max_talk_tick(&t, &v, 10100 + 100 * k);
    max_talk_link_lost(&t);
    CHECK(max_talk_levels_take(&t, &l) && l.n == 6000 && l.min == 65535 && l.max == 65535 && l.median == 65535);
    CHECK(strlen(l.series) == MAX_TALK_SERIES && strspn(l.series, "f") == MAX_TALK_SERIES);   // the first 100 only

    // A dead mic: all zeros, the median 0 too.
    listening(&t, 700000);
    for (unsigned k = 0; k < 20; k++) max_talk_tick(&t, &OPEN, 700100 + 100 * k);
    max_talk_drop(&t);
    CHECK(max_talk_levels_take(&t, &l) && l.n == 20 && l.min == 0 && l.median == 0 && l.max == 0);
    CHECK(strcmp(l.series, "00000000000000000000") == 0);

    // A session sent before its first sample has none.
    listening(&t, 800000);
    CHECK(max_talk_tap(&t, false, false, 800050) == MAX_TALK_DO_SEND && !max_talk_levels_take(&t, &l));
}

static void test_clock(void)
{
    max_talk_t t;
    begun(&t, 500);
    CHECK(max_talk_clock_s(&t, 9000) == 0);   // the clock starts when the mic opens
    listening(&t, 1000);
    CHECK(max_talk_clock_s(&t, 1000 + 61000) == 61);
    CHECK(max_talk_clock_s(&t, 1000 + 700000) == 600);
    max_talk_link_lost(&t);
    CHECK(max_talk_clock_s(&t, 1000 + 61000) == 0);
}

static void test_wrap(void)
{
    const uint32_t mic = 0xFFFFF000u;
    max_talk_t t;
    listening(&t, mic);
    const max_voice_t l2 = {.open = true, .envelope = 128};
    CHECK(max_talk_tick(&t, &l2, mic + 0x1000u + 50) == MAX_TALK_DO_NOTHING);   // past the wrap
    CHECK(max_talk_bar(&t, 0) == 2 && max_talk_clock_s(&t, mic + 0x1000u + 50) == 4);
    CHECK(max_talk_tick(&t, &OPEN, mic + 9999) == MAX_TALK_DO_NOTHING);
    CHECK(t.phase == MAX_TALK_LISTENING);
    CHECK(max_talk_tick(&t, &OPEN, mic + 10000) == MAX_TALK_DO_CANCEL);
    CHECK(t.silent == 1);

    max_talk_t n = {0};
    max_talk_notice(&n, "Voice failed", 0xFFFFFF00u);
    CHECK(notice_is(&n, 0xFFFFFF00u + 2999, "Voice failed"));
    CHECK(max_talk_notice_now(&n, 0xFFFFFF00u + 3000) == NULL);
}

// A long Vietnamese notice is cut on a codepoint below MAX_TALK_NOTICE_BYTES.
static void test_notice_cut(void)
{
    char viet[301];
    for (int i = 0; i < 100; i++) memcpy(viet + 3 * i, "\xe1\xbb\x87", 3);   // "ệ", three bytes
    viet[300] = 0;
    max_talk_t t = {0};
    max_talk_notice(&t, viet, 1000);
    const char *n = max_talk_notice_now(&t, 1000);
    // 127 bytes would end inside the 43rd letter: 42 whole letters are kept.
    CHECK(n && strlen(n) <= MAX_TALK_NOTICE_BYTES - 1);
    CHECK(strlen(n) == 126 && memcmp(n, viet, 126) == 0);
}

// A card's Reply: Talk's start, for an agent named by the card's row (it may not be listed), with the row kept for
// pro_voice_begin's replyId and the agent's app for the header's icon (#5921). The page's Talk names no row.
static void test_reply_start(void)
{
    max_talk_t t = {0};
    max_talk_notice(&t, "Voice failed", 900);   // the last talk's notice: a Reply clears it too
    CHECK(max_talk_reply(&t, "a2", "Beta", "codex", "orca", "c1", false, 1000) == MAX_TALK_DO_BEGIN);
    CHECK(t.phase == MAX_TALK_STARTING && t.begin_pending && t.talks == 1);
    CHECK(strcmp(t.agent, "a2") == 0 && strcmp(t.name, "Beta") == 0 && strcmp(t.engine, "codex") == 0);
    CHECK(strcmp(t.reply, "c1") == 0 && strcmp(t.host, "orca") == 0);
    CHECK(max_talk_notice_now(&t, 1000) == NULL);

    // Talk up: nothing, and the Reply under way keeps its row.
    CHECK(max_talk_reply(&t, "a3", "Gamma", "claude", "vscode", "c2", false, 1100) == MAX_TALK_DO_NOTHING);
    CHECK(strcmp(t.reply, "c1") == 0 && strcmp(t.agent, "a2") == 0 && t.talks == 1);

    // The last talk's clip still out: no Talk and the notice, with the row named, so the notice is that card's line
    // (decision 10). Nothing else is taken.
    max_talk_t u = {0};
    CHECK(max_talk_reply(&u, "a2", "Beta", "codex", "orca", "c1", true, 1000) == MAX_TALK_DO_NOTHING);
    CHECK(u.phase == MAX_TALK_IDLE && !u.begin_pending && u.talks == 0 && u.vfail == 1 && !u.agent[0] && !u.host[0]);
    CHECK(strcmp(u.reply, "c1") == 0 && notice_is(&u, 1000, "Still sending the last message"));
    // A page's Talk refused the same way: its notice is no card's.
    CHECK(max_talk_start(&u, &A, true, 1100) == MAX_TALK_DO_NOTHING && !u.reply[0] && !u.agent[0]);

    // The page's Talk after it is no Reply.
    max_talk_begun(&t, true, 1200);
    CHECK(max_talk_tap(&t, true, false, 1300) == MAX_TALK_DO_CANCEL);
    CHECK(max_talk_start(&t, &A, false, 2000) == MAX_TALK_DO_BEGIN);
    CHECK(!t.reply[0] && strcmp(t.host, "codex") == 0 && strcmp(t.agent, "a1") == 0);   // the page's agent's app
}

int main(void)
{
    snprintf(A.id, sizeof A.id, "a1");
    snprintf(A.name, sizeof A.name, "Alpha");
    snprintf(A.host, sizeof A.host, "codex");
    snprintf(A.engine, sizeof A.engine, "claude");
    test_start();
    test_start_voice_open();
    test_begin_pending();
    test_begun();
    test_silence();
    test_silence_envelope();
    test_send();
    test_send_start();
    test_cap();
    test_result();
    test_result_arriving();
    test_notice();
    test_orphan();
    test_link_lost();
    test_level_of();
    test_wave();
    test_traces();
    test_levels_take();
    test_clock();
    test_wrap();
    test_notice_cut();
    test_reply_start();
    printf("test_max_talk: %d checks passed\n", checks);
    return 0;
}
