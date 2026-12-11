// eye_machine: the PM's terms, checked by the order of the machine's actions (spec tests 1-5 and 9), then the host,
// the screens, the results and the measures over the same executor.
//
// A recording executor runs every batch as the device would: a fake allocator (real memory, so a sanitizer sees a
// touch after FREE), a fake camera and mic that post events back with the gens their actions gave, and a fake store
// that keeps SAVE_OFF. At every action, in every test, it holds the rules no path may break:
//   - the LED goes red, then the red dot is drawn, before the camera is powered or the mic starts;
//   - the LED leaves red only once the camera is off, the mic stopped and the ask's data ended, and the dot is drawn
//     only while the LED is red;
//   - an Img or Pcm slice goes out only between its ask's begin and end lines, from a live buffer of its kind, and
//     the end line's byte count and sha256 match what went out;
//   - FREE takes the start of a live buffer, so each is freed once; the screen never shows a freed frame.
// LOG actions are measure lines, not effects: the checks of "exactly this" skip them. Every one, in every test, is a
// line of fixed words and numbers that holds none of the names, texts or asks the tests send.
#include <ctype.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cJSON.h"
#include "core/eye_machine.h"
#include "mbedtls/sha256.h"

#define A "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"
#define B "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"
#define C "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3"
#define D "d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4"
#define E "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"
#define Z "f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0"
#define LOOK_W 640
#define LOOK_H 480
#define PREVIEW_BYTES (EYE_FRAME_W * EYE_FRAME_H * 2)
#define ALLOCS_MAX 256
#define ENDED_MAX 64
#define COUNT(a) (sizeof (a) / sizeof (a)[0])

static int checks, failures;
static const char *test_name = "", *path_name = "";

static void failed(int line, const char *what)
{
    printf("  FAIL %s%s%s (line %d): %s\n", test_name, *path_name ? " / " : "", path_name, line, what);
    failures++;
}

#define CHECK(c) do { checks++; if (!(c)) failed(__LINE__, #c); } while (0)

static eye_machine_t m;
static eye_actions_t acts;   // the last batch
static uint32_t now;

// ── the fake allocator ──────────────────────────────────────────────────────────────────────────────

static struct { uint8_t *p; size_t n; char what; bool freed; } allocs[ALLOCS_MAX];   // 'j' JPEG, 'p' preview, 'm' mic
static int nallocs;

static uint8_t *alloc(size_t n, char what)
{
    uint8_t *p = malloc(n);
    if (!p || nallocs == ALLOCS_MAX) { printf("test_eye_machine: out of test memory\n"); exit(2); }
    allocs[nallocs].p = p;
    allocs[nallocs].n = n;
    allocs[nallocs].what = what;
    allocs[nallocs].freed = false;
    nallocs++;
    return p;
}

// The live buffer holding [p, p + n), newest first (malloc may hand a freed address out again), or -1.
static int live(const void *p, size_t n)
{
    const uintptr_t a = (uintptr_t)p;
    for (int i = nallocs - 1; i >= 0; i--) {
        const uintptr_t s = (uintptr_t)allocs[i].p;
        if (!allocs[i].freed && a >= s && a - s <= allocs[i].n && n <= allocs[i].n - (a - s)) return i;
    }
    return -1;
}

static int live_start(const void *p)
{
    const int i = live(p, 1);
    return i >= 0 && allocs[i].p == p ? i : -1;
}

static void release(void *p, int line)
{
    const int i = p ? live_start(p) : -1;
    if (i < 0) { failed(line, "freed a pointer that is not the start of a live buffer"); return; }
    allocs[i].freed = true;
    free(p);
}

static void all_freed(void)
{
    for (int i = 0; i < nallocs; i++)
        if (!allocs[i].freed) {
            char msg[80];
            snprintf(msg, sizeof msg, "buffer %d ('%c', %zu bytes) never freed", i, allocs[i].what, allocs[i].n);
            failed(__LINE__, msg);
        }
}

// ── the recording executor ──────────────────────────────────────────────────────────────────────────

static struct {
    eye_led_t led;
    bool dot, cam, mic, stored_off;
    uint32_t cam_gen, sample_gen, mic_gen;
    uint8_t *mic_buf;              // the MIC_START buffer; NULL once MIC_STOP freed it
    uint8_t *mic_was;              // its address, for a chunk posted before MIC_STOP and taken after
    uint32_t mic_bytes, mic_fill;
    char open[EYE_ASK_LEN + 1];    // the ask whose begin line went out and whose end has not
    bool open_sound;
    uint32_t open_bytes, open_got;
    char open_sha[65];
    mbedtls_sha256_context sha;
    const uint16_t *drawn_frame;   // the frame and rev the last DRAW showed
    uint32_t drawn_rev;
    char ended[ENDED_MAX][EYE_ASK_LEN + 1];   // closed, failed or ended: never data again
    int nended;
    int reds, cam_ons, mic_starts, saves, begins, slices;
    int ends;                      // measure lines of a capture's end (a busy answer is not one)
} sim;

static void hex(const uint8_t d[32], char out[65])
{
    for (int i = 0; i < 32; i++) {
        out[2 * i] = "0123456789abcdef"[d[i] >> 4];
        out[2 * i + 1] = "0123456789abcdef"[d[i] & 15];
    }
    out[64] = 0;
}

static void finish_hex(mbedtls_sha256_context *c, char out[65])
{
    uint8_t d[32];
    mbedtls_sha256_finish(c, d);
    hex(d, out);
}

static bool has_ended(const char *ask)
{
    for (int i = 0; i < sim.nended; i++)
        if (!strcmp(sim.ended[i], ask)) return true;
    return false;
}

static void end_ask(const char *ask)
{
    if (sim.nended < ENDED_MAX) snprintf(sim.ended[sim.nended++], EYE_ASK_LEN + 1, "%s", ask);
    if (!strcmp(sim.open, ask)) sim.open[0] = 0;
}

static const char *jstr(const cJSON *j, const char *key)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(j, key);
    return cJSON_IsString(v) ? v->valuestring : "";
}

static void run_json(const char *text)
{
    cJSON *j = cJSON_Parse(text);
    CHECK(cJSON_IsObject(j));
    const char *t = jstr(j, "t"), *ask = jstr(j, "ask");
    const bool frame_begin = !strcmp(t, "eye.frame.begin"), sound_begin = !strcmp(t, "eye.sound.begin");
    if (frame_begin || sound_begin) {
        CHECK(sim.led == EYE_LED_RED && sim.dot);   // nothing of a capture leaves before its signal
        CHECK(!sim.open[0]);                         // one ask's data at a time
        CHECK(!has_ended(ask));                      // never for an ask closed, failed or ended
        const cJSON *bytes = cJSON_GetObjectItemCaseSensitive(j, "bytes");
        CHECK(cJSON_IsNumber(bytes));
        snprintf(sim.open, sizeof sim.open, "%s", ask);
        sim.open_sound = sound_begin;
        sim.open_bytes = cJSON_IsNumber(bytes) ? (uint32_t)bytes->valuedouble : 0;
        sim.open_got = 0;
        snprintf(sim.open_sha, sizeof sim.open_sha, "%s", jstr(j, "sha256"));
        mbedtls_sha256_starts(&sim.sha, 0);
        sim.begins++;
    } else if (!strcmp(t, "eye.frame.end") || !strcmp(t, "eye.sound.end")) {
        const bool sound = !strcmp(t, "eye.sound.end");
        CHECK(sim.open[0] && !strcmp(sim.open, ask) && sim.open_sound == sound);
        CHECK(sim.open_got == sim.open_bytes);       // every byte the begin line promised, no more
        char got[65];
        finish_hex(&sim.sha, got);
        CHECK(!strcmp(got, sound ? jstr(j, "sha256") : sim.open_sha));
        end_ask(ask);
    } else if (!strcmp(t, "eye.fail")) {
        end_ask(ask);
    }
    cJSON_Delete(j);
}

// Every name, lab, engine, show text and ask the tests send: none may reach a log line.
static const char *const SECRETS[] = { "Ann", "Bench", "opus", "Vic", "Bo", "Cy", "golden", "hat", "fine",
                                       A, B, C, D, E, Z };

// `^eye [a-z]+( [a-z0-9_=-]+)*$`: printable by its shape, and no room for a name.
static bool log_shape(const char *t)
{
    if (strncmp(t, "eye ", 4) || !islower((unsigned char)t[4])) return false;
    const char *p = t + 4;
    while (islower((unsigned char)*p)) p++;
    while (*p == ' ') {
        const char *w = ++p;
        while (islower((unsigned char)*p) || isdigit((unsigned char)*p) || *p == '_' || *p == '=' || *p == '-') p++;
        if (p == w) return false;
    }
    return *p == 0;
}

static void check_log(const char *t)
{
    const size_t n = strlen(t);
    CHECK(n >= 1 && n <= EYE_LOG_MAX);
    CHECK(log_shape(t));
    for (size_t i = 0; i < COUNT(SECRETS); i++) CHECK(!strstr(t, SECRETS[i]));
    if ((!strncmp(t, "eye look ", 9) || !strncmp(t, "eye listen ", 11) || !strncmp(t, "eye aim ", 8)) &&
        !strstr(t, "fail-busy"))
        sim.ends++;
}

static void execute(const eye_action_t *a, const eye_view_t *v)
{
    switch (a->kind) {
    case EYE_ACT_LED:
        if (a->led == EYE_LED_RED) sim.reds++;
        else CHECK(!sim.cam && !sim.mic && !sim.open[0]);   // the signal outlasts the camera, the mic and the data
        sim.led = a->led;
        break;
    case EYE_ACT_DRAW:
        CHECK(a->signal == eye_view_signal(v));
        CHECK(a->signal == (sim.led == EYE_LED_RED));       // the dot on after the LED, off after it too
        CHECK(!v->frame || (live_start(v->frame) >= 0 && allocs[live_start(v->frame)].what == 'p'));
        if (v->frame && v->frame != sim.drawn_frame) CHECK(v->frame_rev != sim.drawn_rev);
        if (v->screen == EYE_SCR_LOOKING || v->screen == EYE_SCR_LISTENING)
            CHECK(!strcmp(v->agent, "Ann") && !strcmp(v->lab, "Bench") && !strcmp(v->engine, "opus"));
        sim.drawn_frame = v->frame;
        sim.drawn_rev = v->frame_rev;
        sim.dot = a->signal;
        break;
    case EYE_ACT_CAM_POWER:
        if (a->on) {
            CHECK(sim.led == EYE_LED_RED && sim.dot);       // the signal first, then the camera
            CHECK(!sim.cam);
            sim.cam_gen = a->gen;
            sim.cam_ons++;
        } else {
            CHECK(sim.cam);
        }
        sim.cam = a->on;
        break;
    case EYE_ACT_CAM_STOP:
        CHECK(sim.cam);
        break;
    case EYE_ACT_CAM_LOOK:
    case EYE_ACT_CAM_LIVE:
        CHECK(sim.cam && a->gen == sim.cam_gen);
        sim.sample_gen = a->gen;
        break;
    case EYE_ACT_MIC_START:
        CHECK(sim.led == EYE_LED_RED && sim.dot);           // the signal first, then the mic
        CHECK(!sim.mic && a->bytes > 0);
        sim.mic = true;
        sim.mic_gen = a->gen;
        sim.mic_buf = sim.mic_was = alloc(a->bytes ? a->bytes : 1, 'm');
        sim.mic_bytes = a->bytes;
        sim.mic_fill = 0;
        sim.mic_starts++;
        break;
    case EYE_ACT_MIC_STOP:
        CHECK(sim.mic);
        if (sim.mic_buf) release(sim.mic_buf, __LINE__);   // the executor's own buffer goes with the mic
        sim.mic = false;
        sim.mic_buf = NULL;
        break;
    case EYE_ACT_SEND_IMG:
    case EYE_ACT_SEND_PCM: {
        const bool pcm = a->kind == EYE_ACT_SEND_PCM;
        CHECK(sim.led == EYE_LED_RED && sim.dot);           // the signal stays on to the last slice
        CHECK(sim.open[0] && sim.open_sound == pcm);        // only inside its ask's begin and end
        CHECK(a->len >= 1 && a->len <= EYE_SLICE);
        const int i = live(a->data, a->len);
        CHECK(i >= 0 && allocs[i].what == (pcm ? 'm' : 'j'));
        if (i >= 0) {
            mbedtls_sha256_update(&sim.sha, a->data, a->len);
            sim.open_got += a->len;
        }
        sim.slices++;
        break;
    }
    case EYE_ACT_SEND_JSON:
        run_json(a->text);
        break;
    case EYE_ACT_FREE:
        release(a->ptr, __LINE__);
        break;
    case EYE_ACT_SAVE_OFF:
        sim.stored_off = a->on;
        sim.saves++;
        break;
    case EYE_ACT_LOG:
        check_log(a->text);
        break;
    }
}

static void run(void)
{
    CHECK(acts.n <= EYE_ACTIONS_MAX);
    const eye_view_t *v = eye_machine_view(&m);
    for (int i = 0; i < acts.n && i < EYE_ACTIONS_MAX; i++) execute(&acts.a[i], v);
}

// ── the last batch ──────────────────────────────────────────────────────────────────────────────────

static int find(eye_act_kind_t kind, int from)
{
    for (int i = from; i < acts.n; i++)
        if (acts.a[i].kind == kind) return i;
    return -1;
}

static int count(eye_act_kind_t kind)
{
    int n = 0;
    for (int i = 0; i < acts.n; i++) n += acts.a[i].kind == kind;
    return n;
}

static int effects(void)
{
    return acts.n - count(EYE_ACT_LOG);
}

static int find_json(const char *text)
{
    for (int i = 0; i < acts.n; i++)
        if (acts.a[i].kind == EYE_ACT_SEND_JSON && !strcmp(acts.a[i].text, text)) return i;
    return -1;
}

static int count_t(const char *t)
{
    char prefix[48];
    snprintf(prefix, sizeof prefix, "{\"t\":\"%s\"", t);
    int n = 0;
    for (int i = 0; i < acts.n; i++)
        n += acts.a[i].kind == EYE_ACT_SEND_JSON && !strncmp(acts.a[i].text, prefix, strlen(prefix));
    return n;
}

// A line that tells the host the Eye is on (eye.state is the only line with an `on`).
static bool says_on(void)
{
    for (int i = 0; i < acts.n; i++)
        if (acts.a[i].kind == EYE_ACT_SEND_JSON && strstr(acts.a[i].text, "\"on\":true")) return true;
    return false;
}

// Exactly this one line, and no other effect.
static bool only(const char *text)
{
    return effects() == 1 && find_json(text) >= 0;
}

static const char *fail_line(const char *ask, eye_why_t why)
{
    static char s[EYE_JSON_MAX];
    CHECK(eye_wire_fail(s, sizeof s, ask, why) > 0);
    return s;
}

static const char *state_line(eye_lens_t lens, bool aimed, bool on)
{
    static char s[EYE_JSON_MAX];
    CHECK(eye_wire_state(s, sizeof s, lens, aimed, on) > 0);
    return s;
}

// ── events, as the device's tasks post them ─────────────────────────────────────────────────────────

static void step(eye_event_t ev)
{
    ev.now_ms = now;
    eye_machine_step(&m, &ev, &acts);
    run();
}

static void event(eye_ev_kind_t kind, uint32_t gen)
{
    eye_event_t ev = { .kind = kind, .gen = gen };
    step(ev);
}

static void msg(const char *json)
{
    eye_event_t ev = { .kind = EYE_EV_MSG };
    CHECK(eye_wire_read((const uint8_t *)json, strlen(json), &ev.u.msg) == EYE_READ_OK);
    step(ev);
}

static void ask_look(const char *ask)
{
    char j[256];
    snprintf(j, sizeof j, "{\"t\":\"eye.look\",\"ask\":\"%s\",\"agent\":\"Ann\",\"lab\":\"Bench\",\"engine\":\"opus\","
                          "\"kind\":\"look\"}", ask);
    msg(j);
}

static void ask_listen(const char *ask, int secs)
{
    char j[256];
    snprintf(j, sizeof j, "{\"t\":\"eye.look\",\"ask\":\"%s\",\"agent\":\"Ann\",\"lab\":\"Bench\",\"engine\":\"opus\","
                          "\"kind\":\"listen\",\"secs\":%d}", ask, secs);
    msg(j);
}

// From the close on, no data may go out for that ask.
static void ask_close(const char *ask)
{
    char j[128];
    snprintf(j, sizeof j, "{\"t\":\"eye.close\",\"ask\":\"%s\",\"why\":\"cancelled\"}", ask);
    end_ask(ask);
    msg(j);
}

static void ready(void) { event(EYE_EV_CAM_READY, sim.cam_gen); }
static void cam_fail(void) { event(EYE_EV_CAM_FAIL, sim.cam_gen); }
static void mic_fail(void) { event(EYE_EV_MIC_FAIL, sim.mic_gen); }
static void sent(void) { event(EYE_EV_SENT, 0); }

static uint8_t pattern(uint32_t i)
{
    return (uint8_t)((i * 2654435761u) >> 13);
}

static uint16_t *last_preview;

// A frame as the camera posts it: a turned preview and, when jpeg_len is not 0, a turned JPEG. Returns the JPEG.
static uint8_t *frame_of(uint32_t gen, eye_seen_t seen, uint32_t jpeg_len)
{
    eye_event_t ev = { .kind = EYE_EV_FRAME, .gen = gen };
    ev.u.frame.preview = last_preview = (uint16_t *)alloc(PREVIEW_BYTES, 'p');
    ev.u.frame.seen = seen;
    // The lens's measures, as eye_lens_judge gives them for each judgment: distinct, so the log shows which it carried.
    ev.u.frame.luma = seen == EYE_SEEN_CLEAR ? 120 : seen == EYE_SEEN_DARK ? 8 : 3;
    ev.u.frame.spread = seen == EYE_SEEN_CLEAR ? 40 : seen == EYE_SEEN_DARK ? 9 : 1;
    ev.u.frame.w = LOOK_W;
    ev.u.frame.h = LOOK_H;
    if (jpeg_len) {
        ev.u.frame.jpeg = alloc(jpeg_len, 'j');
        ev.u.frame.jpeg_len = jpeg_len;
        ev.u.frame.encode_ms = 250;
        for (uint32_t i = 0; i < jpeg_len; i++) ev.u.frame.jpeg[i] = pattern(i + jpeg_len);
    }
    step(ev);
    return ev.u.frame.jpeg;
}

static uint8_t *frame(eye_seen_t seen, uint32_t jpeg_len) { return frame_of(sim.sample_gen, seen, jpeg_len); }

// The next len bytes the mic records into its MIC_START buffer, posted as one chunk at a level. Returns where they are.
static const uint8_t *pcm_level(uint32_t len, uint8_t level)
{
    CHECK(sim.mic_buf && len <= sim.mic_bytes - sim.mic_fill);
    if (!sim.mic_buf || len > sim.mic_bytes - sim.mic_fill) return NULL;
    uint8_t *d = sim.mic_buf + sim.mic_fill;
    for (uint32_t i = 0; i < len; i++) d[i] = pattern(sim.mic_fill + i);
    sim.mic_fill += len;
    eye_event_t ev = { .kind = EYE_EV_PCM, .gen = sim.mic_gen };
    ev.u.pcm.data = d;
    ev.u.pcm.len = len;
    ev.u.pcm.level = level;
    step(ev);
    return d;
}

static const uint8_t *pcm(uint32_t len) { return pcm_level(len, 100); }

// A chunk the mic posted before MIC_STOP, taken after it: it points into the freed buffer, which must not be read.
static void late_pcm(void)
{
    eye_event_t ev = { .kind = EYE_EV_PCM, .gen = sim.mic_gen };
    ev.u.pcm.data = sim.mic_was;
    ev.u.pcm.len = 4096;
    step(ev);
}

static void ticks(uint32_t ms)
{
    for (const uint32_t end = now + ms; now < end;) {
        now += EYE_TICK_MS;
        event(EYE_EV_TICK, 0);
    }
}

static void wheel(bool down) { event(down ? EYE_EV_WHEEL_DOWN : EYE_EV_WHEEL_UP, 0); }

static void press(void)
{
    wheel(true);
    now += 100;
    wheel(false);
}

// The wheel held to the tick that makes it a hold: the last batch is that tick's. The caller lets go.
static void hold_fires(void)
{
    wheel(true);
    ticks(EYE_HOLD_MS);
}

static void hold(void)
{
    hold_fires();
    wheel(false);
}

// Bounded: a JPEG at the cap is 32 slices.
static void send_all(void)
{
    for (int i = 0; i < 64 && eye_machine_sending(&m); i++) sent();
    CHECK(!eye_machine_sending(&m));
}

static void boot(bool off)
{
    for (int i = 0; i < nallocs; i++)
        if (!allocs[i].freed) free(allocs[i].p);   // a failed test's leftovers; all_freed() has reported them
    nallocs = 0;
    memset(&sim, 0, sizeof sim);
    now = 1000;
    eye_machine_init(&m, off, true, 7, "0.1.0", now, &acts);
    run();
}

// A new machine from the fake store, as a reboot or a port reopen makes it (taken at rest).
static void reboot(void)
{
    eye_machine_init(&m, sim.stored_off, true, 8, "0.1.0", now, &acts);
    run();
}

// A path's end: time for every timer to lapse; then nothing may be left powered, lit, open or owed.
static void settle(void)
{
    ticks(10000);
    CHECK(!sim.cam && !sim.mic && sim.led != EYE_LED_RED && !sim.dot && !sim.open[0] && !eye_machine_sending(&m));
}

// A second eye.look while a capture runs: a new ask is answered busy and nothing else; the running ask's own is
// dropped.
static void second(const char *running)
{
    ask_look(Z);
    CHECK(only(fail_line(Z, EYE_WHY_BUSY)));
    if (running) {
        ask_look(running);
        CHECK(effects() == 0);
    }
}

// ── the paths of a look, a listen and Aim ───────────────────────────────────────────────────────────

static void p_look_sent(void)
{
    ask_look(A); second(A); ready(); second(A); frame(EYE_SEEN_CLEAR, 20000); second(A); sent(); second(A); send_all();
}
static void p_look_dark(void) { ask_look(A); ready(); frame(EYE_SEEN_DARK, 0); }
static void p_look_covered(void) { ask_look(A); ready(); frame(EYE_SEEN_COVERED, 0); }
static void p_look_never_ready(void)
{
    ask_look(A); second(A); ticks(EYE_CAM_READY_MS);
    CHECK(find_json(fail_line(A, EYE_WHY_FRAME)) >= 0);   // in the tick at 5 s, not before
    ready();
}
static void p_look_no_frame(void)
{
    ask_look(A); ticks(2000); ready(); ticks(EYE_CAM_FRAME_MS);
    CHECK(find_json(fail_line(A, EYE_WHY_FRAME)) >= 0);   // 5 s from the sample, not from power-on
    frame(EYE_SEEN_CLEAR, 20000);
}
static void p_look_cam_fail(void)
{
    ask_look(A); ready(); cam_fail();
    CHECK(find_json(fail_line(A, EYE_WHY_FRAME)) >= 0);
}
static void p_look_over_cap(void) { ask_look(A); ready(); frame(EYE_SEEN_CLEAR, EYE_JPEG_MAX + 1); }
static void p_look_closed_warming(void) { ask_look(A); ask_close(A); ready(); }
static void p_look_closed_sampling(void) { ask_look(A); ready(); ask_close(A); frame(EYE_SEEN_CLEAR, 20000); }
static void p_look_closed_sending(void)
{
    ask_look(A); ready(); frame(EYE_SEEN_CLEAR, 20000); sent(); ask_close(A); sent();
}
static void p_look_off_warming(void) { ask_look(A); hold(); ready(); }
static void p_look_off_sending(void) { ask_look(A); ready(); frame(EYE_SEEN_CLEAR, 20000); sent(); hold(); sent(); }
static void p_listen_sent(void)
{
    ask_listen(A, 2);
    second(A);
    for (int i = 0; i < 15; i++) pcm(4096);
    second(A);
    pcm(64000 - 15 * 4096);
}
static void p_listen_closed(void) { ask_listen(A, 2); pcm(4096); ask_close(A); late_pcm(); }
static void p_listen_closed_at_once(void) { ask_listen(A, 2); ask_close(A); }
static void p_listen_off(void) { ask_listen(A, 30); pcm(4096); hold(); late_pcm(); }
static void p_listen_mic_fail(void) { ask_listen(A, 5); pcm(4096); mic_fail(); }
static void p_aim_done(void)
{
    press(); second(NULL); ready();
    CHECK(count(EYE_ACT_CAM_LIVE) == 1);
    frame(EYE_SEEN_CLEAR, 0); frame(EYE_SEEN_COVERED, 0); press();
    frame(EYE_SEEN_CLEAR, 0);   // the live frame in flight at Done
}
static void p_aim_off(void) { press(); ready(); frame(EYE_SEEN_CLEAR, 0); hold(); }
static void p_aim_cam_fail(void) { press(); ready(); cam_fail(); }

static const struct { const char *name; void (*run)(void); } PATHS[] = {
    { "look sent", p_look_sent },
    { "look dark", p_look_dark },
    { "look covered", p_look_covered },
    { "look never ready", p_look_never_ready },
    { "look no frame", p_look_no_frame },
    { "look camera fails", p_look_cam_fail },
    { "look over the cap", p_look_over_cap },
    { "look closed before ready", p_look_closed_warming },
    { "look closed after ready", p_look_closed_sampling },
    { "look closed mid-slices", p_look_closed_sending },
    { "look turned off before ready", p_look_off_warming },
    { "look turned off mid-slices", p_look_off_sending },
    { "listen sent", p_listen_sent },
    { "listen closed", p_listen_closed },
    { "listen closed before a chunk", p_listen_closed_at_once },
    { "listen turned off", p_listen_off },
    { "listen mic fails", p_listen_mic_fail },
    { "aim done", p_aim_done },
    { "aim turned off", p_aim_off },
    { "aim camera fails", p_aim_cam_fail },
};

// ── the tests ───────────────────────────────────────────────────────────────────────────────────────

// [1] The dot and LED cover every capture: the executor's checks run on every action of every path.
static void signal_covers_every_capture(void)
{
    test_name = __func__;
    for (size_t i = 0; i < COUNT(PATHS); i++) {
        path_name = PATHS[i].name;
        boot(false);
        PATHS[i].run();
        CHECK(sim.reds > 0 && sim.cam_ons + sim.mic_starts > 0);   // the path captured
        settle();
    }
    path_name = "";
}

// Review Focus 5: no leak, no double free and no slice or screen from a freed buffer, on every path.
static void every_buffer_freed_once(void)
{
    test_name = __func__;
    for (size_t i = 0; i < COUNT(PATHS); i++) {
        path_name = PATHS[i].name;
        boot(false);
        PATHS[i].run();
        settle();
        all_freed();
    }
    path_name = "";
}

// [2] A look while off fails `off`: a look, a listen and a second ask, from every way of being off.
static void look_while_off_fails_off(void)
{
    test_name = __func__;
    static const char *const FROM[] = { "fresh", "a hold at rest", "a hold during a look", "a reboot" };
    for (size_t from = 0; from < COUNT(FROM); from++) {
        path_name = FROM[from];
        boot(from == 0);
        if (from >= 1) {
            if (from == 2) ask_look(E);
            hold();
            CHECK(sim.stored_off);
        }
        if (from == 3) reboot();
        ask_look(A);
        CHECK(only(fail_line(A, EYE_WHY_OFF)));
        ask_listen(B, 5);
        CHECK(only(fail_line(B, EYE_WHY_OFF)));
        ask_look(C);
        CHECK(only(fail_line(C, EYE_WHY_OFF)));
        CHECK(sim.cam_ons == (from == 2) && sim.mic_starts == 0);
    }
    path_name = "";
}

// [3] Off during a capture stops it: off saved, the camera or mic off, `eye.fail {why:'off'}`, and no slice after.
static void off_during_look_stops_it(void)
{
    test_name = __func__;

    // In the slices: the camera went off at the frame, so there is no second CAM_POWER off.
    boot(false);
    ask_look(A); ready(); frame(EYE_SEEN_CLEAR, 20000); sent();
    hold_fires();
    int f = find_json(fail_line(A, EYE_WHY_OFF)), s = find(EYE_ACT_SAVE_OFF, 0);
    CHECK(f >= 0 && s >= 0 && s < f && acts.a[s].on && find(EYE_ACT_CAM_POWER, 0) < 0);
    wheel(false);
    sent();   // the EV_SENT that was owed
    CHECK(effects() == 0);

    // Before ready, and after it: the camera goes off before the fail line.
    for (int sampling = 0; sampling < 2; sampling++) {
        boot(false);
        ask_look(A);
        if (sampling) ready();
        hold_fires();
        const int p = find(EYE_ACT_CAM_POWER, 0);
        f = find_json(fail_line(A, EYE_WHY_OFF));
        s = find(EYE_ACT_SAVE_OFF, 0);
        CHECK(s >= 0 && s < p && !acts.a[p].on && p < f && acts.a[s].on);
        wheel(false);
        frame(EYE_SEEN_CLEAR, 20000);   // the frame in flight
        CHECK(count(EYE_ACT_SEND_IMG) == 0 && count_t("eye.frame.begin") == 0);
    }

    // A listen: the mic stops before the fail line, and a chunk in flight is neither read nor sent.
    boot(false);
    ask_listen(A, 30); pcm(4096);
    hold_fires();
    const int ms = find(EYE_ACT_MIC_STOP, 0);
    f = find_json(fail_line(A, EYE_WHY_OFF));
    s = find(EYE_ACT_SAVE_OFF, 0);
    CHECK(s >= 0 && s < ms && ms < f && acts.a[s].on);
    wheel(false);
    late_pcm();
    CHECK(effects() == 0);
    settle();
    all_freed();
}

// A stop that cannot finish reboots (the camera's halt past 5 s, a Himax power write that fails, the mic's stop past
// 500 ms). Off is saved before any stop, so that reboot comes up off: a failure never turns the Eye on.
static void off_saved_before_the_stop(void)
{
    test_name = __func__;
    static const char *const DURING[] = { "a look warming", "a look sampling", "a listen", "aim" };
    for (size_t i = 0; i < COUNT(DURING); i++) {
        path_name = DURING[i];
        boot(false);
        if (i <= 1) ask_look(A);
        if (i == 1) ready();
        if (i == 2) { ask_listen(A, 30); pcm(4096); }
        if (i == 3) { press(); ready(); frame(EYE_SEEN_CLEAR, 0); }
        hold_fires();
        const int s = find(EYE_ACT_SAVE_OFF, 0);
        int stop = 0;   // the first stop action
        while (stop < acts.n && acts.a[stop].kind != EYE_ACT_CAM_STOP && acts.a[stop].kind != EYE_ACT_CAM_POWER &&
               acts.a[stop].kind != EYE_ACT_MIC_STOP)
            stop++;
        CHECK(stop < acts.n);                      // the hold stopped the capture
        CHECK(s >= 0 && acts.a[s].on && s < stop);
        wheel(false);
        settle();
        all_freed();
    }
    path_name = "";
}

// Review Focus 2: the loop takes one queued event between a slice and the EV_SENT it steps itself. A hold that
// completes on such an event stops the frame between two slices, and the owed EV_SENT sends nothing.
static void off_between_slices(void)
{
    test_name = __func__;
    boot(false);
    ask_look(A); ready();
    wheel(true);
    ticks(EYE_HOLD_MS - 4 * EYE_TICK_MS);
    frame(EYE_SEEN_CLEAR, EYE_JPEG_MAX);
    int before = count(EYE_ACT_SEND_IMG), after = 0;
    bool off = false;
    for (int i = 0; i < 64 && (eye_machine_sending(&m) || !off); i++) {
        CHECK(eye_machine_sending(&m));
        now += EYE_TICK_MS;
        event(EYE_EV_TICK, 0);   // the queued event
        if (find_json(fail_line(A, EYE_WHY_OFF)) >= 0) {
            off = true;
            CHECK(!eye_machine_sending(&m));
        }
        sent();                  // the loop's own
        if (off) after += count(EYE_ACT_SEND_IMG);
        else before += count(EYE_ACT_SEND_IMG);
    }
    CHECK(off && before > 1 && before < EYE_JPEG_MAX / EYE_SLICE && after == 0);
    wheel(false);
    settle();
    all_freed();
}

// [4] No host message turns the Eye on: each kind, every field set, with made-up `on` and `off`; off survives a
// reboot; only a hold turns it on.
static void no_message_turns_it_on(void)
{
    test_name = __func__;
    static const char *const MSGS[] = {
        "{\"t\":\"welcome\",\"proto\":1,\"on\":true,\"off\":false}",
        "{\"t\":\"ping\",\"on\":true,\"off\":false}",
        "{\"t\":\"eye.look\",\"ask\":\"" A "\",\"agent\":\"Ann\",\"lab\":\"Bench\",\"engine\":\"opus\",\"kind\":\"look\","
        "\"on\":true,\"off\":false}",
        "{\"t\":\"eye.look\",\"ask\":\"" B "\",\"agent\":\"Ann\",\"lab\":\"Bench\",\"engine\":\"opus\","
        "\"kind\":\"listen\",\"secs\":5,\"on\":true,\"off\":false}",
        "{\"t\":\"eye.close\",\"ask\":\"" A "\",\"why\":\"cancelled\",\"on\":true,\"off\":false}",
        "{\"t\":\"eye.queue\",\"next\":[{\"agent\":\"Ann\",\"lab\":\"Bench\",\"on\":true}],\"on\":true,\"off\":false}",
        "{\"t\":\"eye.show\",\"agent\":\"Ann\",\"text\":\"\xe2\x9c\x93 on\",\"on\":true,\"off\":false}",
    };
    boot(false);
    hold();
    CHECK(sim.stored_off && sim.saves == 1);
    bool kinds[EYE_IN_SHOW + 1] = { false };
    for (int round = 0; round < 2; round++) {   // before and after a reboot from the store
        for (size_t i = 0; i < COUNT(MSGS); i++) {
            eye_event_t ev = { .kind = EYE_EV_MSG };
            CHECK(eye_wire_read((const uint8_t *)MSGS[i], strlen(MSGS[i]), &ev.u.msg) == EYE_READ_OK);
            kinds[ev.u.msg.kind] = true;
            step(ev);
            CHECK(count(EYE_ACT_SAVE_OFF) == 0 && count(EYE_ACT_LED) == 0 && count(EYE_ACT_CAM_POWER) == 0 &&
                  count(EYE_ACT_MIC_START) == 0 && !says_on());
        }
        eye_event_t host = { .kind = EYE_EV_HOST, .u.present = false };
        step(host);
        host.u.present = true;
        step(host);
        event(EYE_EV_DROPPED, 0);
        ticks(1000);
        ask_look(round ? D : C);
        CHECK(only(fail_line(round ? D : C, EYE_WHY_OFF)));   // still off
        if (!round) reboot();
    }
    for (int k = EYE_IN_WELCOME; k <= EYE_IN_SHOW; k++) CHECK(kinds[k]);
    CHECK(sim.saves == 1 && sim.cam_ons == 0 && sim.reds == 0);
    hold_fires();
    const int s = find(EYE_ACT_SAVE_OFF, 0);
    CHECK(s >= 0 && !acts.a[s].on && sim.saves == 2 && !sim.stored_off);
    wheel(false);
    ask_look(E);
    CHECK(find(EYE_ACT_LED, 0) >= 0 && acts.a[find(EYE_ACT_LED, 0)].led == EYE_LED_RED && sim.cam_ons == 1);
}

// [5] No data for an ask that is not current: close races, a new ask, and a stale capture finishing late.
static void no_data_for_another_ask(void)
{
    test_name = __func__;
    boot(false);

    // A closed look: its owed EV_SENT and a late frame of its gen send nothing; the frame's buffers are freed.
    ask_look(A); ready();
    const uint32_t a_gen = sim.sample_gen;
    frame(EYE_SEEN_CLEAR, 20000);
    ask_close(A);
    CHECK(count(EYE_ACT_SEND_IMG) == 0 && count(EYE_ACT_CAM_POWER) == 0);
    sent();
    CHECK(effects() == 0);
    frame_of(a_gen, EYE_SEEN_CLEAR, 20000);
    CHECK(effects() == 2 && count(EYE_ACT_FREE) == 2);

    // A closed listen: a late chunk of its gen is neither read nor sent.
    ask_listen(B, 3); pcm(4096);
    ask_close(B);
    CHECK(count(EYE_ACT_SEND_PCM) == 0 && count(EYE_ACT_MIC_STOP) == 1);
    late_pcm();
    CHECK(effects() == 0);

    // A new ask's capture, then the old capture's late ready and frame: dropped, buffers freed; the new ask's data is
    // its own.
    ask_look(C);
    const uint32_t c_gen = sim.cam_gen;
    ask_close(C);
    ask_look(D);
    CHECK(sim.cam_gen != c_gen);
    event(EYE_EV_CAM_READY, c_gen);
    CHECK(effects() == 0);
    frame_of(c_gen, EYE_SEEN_CLEAR, 20000);
    CHECK(effects() == 2 && count(EYE_ACT_FREE) == 2);
    ready();
    CHECK(find(EYE_ACT_CAM_LOOK, 0) >= 0 && acts.a[find(EYE_ACT_CAM_LOOK, 0)].gen == sim.cam_gen);
    frame(EYE_SEEN_CLEAR, 20000);
    send_all();
    CHECK(count_t("eye.frame.end") == 1);

    // An eye.close for another ask is ignored: the capture runs to its end.
    ask_look(E); ready();
    ask_close(Z);
    CHECK(effects() == 0);
    frame(EYE_SEEN_CLEAR, 20000);
    send_all();
    CHECK(count_t("eye.frame.end") == 1);

    // Every slice fell between its ask's begin and end: the executor checked each one (A 1, B 1, D 3, E 3).
    CHECK(sim.begins == 4 && sim.slices == 8);
    settle();
    all_freed();
}

// A command that arrives twice does its work once: the current ask, or the last one run, gives no action.
static void repeat_ask_is_dropped(void)
{
    test_name = __func__;
    boot(false);
    ask_look(A);
    ask_look(A); CHECK(effects() == 0);
    ask_listen(A, 3); CHECK(effects() == 0);
    ready();
    ask_look(A); CHECK(effects() == 0);
    frame(EYE_SEEN_CLEAR, 20000);
    ask_look(A); CHECK(effects() == 0);
    send_all();
    ask_look(A); CHECK(effects() == 0);

    ask_listen(B, 3); ask_close(B);
    ask_listen(B, 3); CHECK(effects() == 0);
    ask_look(C); ready(); frame(EYE_SEEN_DARK, 0);
    ask_look(C); CHECK(effects() == 0);
    hold();
    ask_look(C); CHECK(effects() == 0);
    CHECK(sim.cam_ons == 2 && sim.mic_starts == 1);
}

// One capture at a time: a new ask during a look, a listen or Aim is answered busy, and nothing else.
static void busy_while_running(void)
{
    test_name = __func__;
    boot(false);
    for (int phase = 0; phase < 5; phase++) {
        if (phase == 0) ask_look(A);
        if (phase == 1) ready();
        if (phase == 2) frame(EYE_SEEN_CLEAR, 20000);
        if (phase == 3) { send_all(); ask_listen(D, 3); }
        if (phase == 4) { ask_close(D); press(); }
        ask_look(B);
        CHECK(only(fail_line(B, EYE_WHY_BUSY)));
        ask_listen(C, 3);
        CHECK(only(fail_line(C, EYE_WHY_BUSY)));
    }
    press();
    CHECK(sim.cam_ons == 2 && sim.mic_starts == 1);
}

// [9] The camera is off at rest: a session's messages, a minute of ticks and presses while off never power it.
static void camera_off_at_rest(void)
{
    test_name = __func__;
    boot(false);
    msg("{\"t\":\"welcome\",\"proto\":1}");
    msg("{\"t\":\"eye.show\",\"agent\":\"Ann\",\"text\":\"\xe2\x9c\x93 golden matches\"}");
    msg("{\"t\":\"eye.queue\",\"next\":[{\"agent\":\"Ann\",\"lab\":\"Bench\"}]}");
    msg("{\"t\":\"ping\"}");
    ask_close(A);
    eye_event_t host = { .kind = EYE_EV_HOST, .u.present = false };
    step(host);
    host.u.present = true;
    step(host);
    event(EYE_EV_DROPPED, 0);
    ticks(60000);
    hold();
    press();
    press();
    ticks(1000);
    CHECK(sim.cam_ons == 0 && sim.mic_starts == 0 && sim.reds == 0);
}

// A look's data: begin with the turned JPEG's real sha256, slices of at most 8 KiB each after an EV_SENT, then end.
static void look_sends_begin_slices_end(void)
{
    test_name = __func__;
    enum { LEN = 20000 };
    mbedtls_sha256_context c;
    char sha[65], begin[EYE_JSON_MAX], end[EYE_JSON_MAX];
    mbedtls_sha256_init(&c);
    mbedtls_sha256_starts(&c, 0);
    for (uint32_t i = 0; i < LEN; i++) {
        const uint8_t b = pattern(i + LEN);
        mbedtls_sha256_update(&c, &b, 1);
    }
    finish_hex(&c, sha);
    CHECK(eye_wire_frame_begin(begin, sizeof begin, A, LEN, sha, LOOK_W, LOOK_H) > 0);
    CHECK(eye_wire_frame_end(end, sizeof end, A) > 0);

    boot(false);
    ask_look(A); ready();
    const uint8_t *jpeg = frame(EYE_SEEN_CLEAR, LEN);
    const int off = find(EYE_ACT_CAM_POWER, 0), b = find_json(begin), s = find(EYE_ACT_SEND_IMG, 0);
    CHECK(off >= 0 && !acts.a[off].on && off < b && b < s);   // the camera goes off at the frame
    CHECK(s >= 0 && acts.a[s].data == jpeg && acts.a[s].len == EYE_SLICE && count(EYE_ACT_SEND_IMG) == 1);
    static const uint32_t AT[] = { 8192, 16384 }, LENS[] = { 8192, 3616 };
    for (int k = 0; k < 2; k++) {
        CHECK(eye_machine_sending(&m));
        sent();
        const int i = find(EYE_ACT_SEND_IMG, 0);
        CHECK(i >= 0 && acts.a[i].data == jpeg + AT[k] && acts.a[i].len == LENS[k] && count(EYE_ACT_SEND_IMG) == 1);
        CHECK(count_t("eye.frame.end") == 0);
    }
    sent();
    const int e = find_json(end), l = find(EYE_ACT_LED, 0);
    CHECK(count(EYE_ACT_SEND_IMG) == 0 && e >= 0 && l > e && acts.a[l].led == EYE_LED_OFF);
    CHECK(!eye_machine_sending(&m) && sim.slices == 3);
}

// The machine's own bound on what it sends: over 256 KiB fails `frame` with nothing sent; at 256 KiB it goes.
static void jpeg_over_cap_fails_frame(void)
{
    test_name = __func__;
    boot(false);
    ask_look(A); ready();
    frame(EYE_SEEN_CLEAR, EYE_JPEG_MAX + 1);
    CHECK(find_json(fail_line(A, EYE_WHY_FRAME)) >= 0 && count(EYE_ACT_FREE) == 2);
    CHECK(sim.begins == 0 && sim.slices == 0);
    all_freed();

    boot(false);
    ask_look(B); ready();
    frame(EYE_SEEN_CLEAR, EYE_JPEG_MAX);
    send_all();
    CHECK(sim.begins == 1 && sim.slices == EYE_JPEG_MAX / EYE_SLICE && count_t("eye.frame.end") == 1);
}

// A dark or covered frame is never encoded: it fails with its why and frees the preview alone, never NULL. A clear
// frame the camera could not encode fails `frame`.
static void dark_frame_has_no_jpeg(void)
{
    test_name = __func__;
    static const struct { eye_seen_t seen; eye_why_t why; } CASES[] = {
        { EYE_SEEN_DARK, EYE_WHY_DARK }, { EYE_SEEN_COVERED, EYE_WHY_COVERED }, { EYE_SEEN_CLEAR, EYE_WHY_FRAME },
    };
    for (size_t i = 0; i < COUNT(CASES); i++) {
        boot(false);
        ask_look(A); ready();
        frame(CASES[i].seen, 0);
        const int f = find(EYE_ACT_FREE, 0);
        CHECK(find_json(fail_line(A, CASES[i].why)) >= 0);
        CHECK(count(EYE_ACT_FREE) == 1 && f >= 0 && acts.a[f].ptr == last_preview);
        CHECK(sim.begins == 0 && sim.slices == 0);
        all_freed();
    }
}

// A listen streams as it records: begin with its bytes, each chunk sent as it comes, then the mic stops, the end
// line carries the sha256 of all of it, and only then the LED goes off.
static void listen_streams(void)
{
    test_name = __func__;
    enum { BYTES = 2 * EYE_PCM_BYTES_PER_S };
    mbedtls_sha256_context c;
    char sha[65], begin[EYE_JSON_MAX], end[EYE_JSON_MAX];
    mbedtls_sha256_init(&c);
    mbedtls_sha256_starts(&c, 0);
    for (uint32_t i = 0; i < BYTES; i++) {
        const uint8_t b = pattern(i);
        mbedtls_sha256_update(&c, &b, 1);
    }
    finish_hex(&c, sha);
    CHECK(eye_wire_sound_begin(begin, sizeof begin, A, BYTES) > 0);
    CHECK(eye_wire_sound_end(end, sizeof end, A, sha) > 0);

    boot(false);
    ask_listen(A, 2);
    const int ms = find(EYE_ACT_MIC_START, 0);
    CHECK(ms >= 0 && acts.a[ms].bytes == BYTES && find_json(begin) >= 0);
    uint32_t got = 0;
    while (got < BYTES) {
        const uint32_t len = BYTES - got < 4096 ? BYTES - got : 4096;
        const uint8_t *d = pcm(len);
        got += len;
        const int p = find(EYE_ACT_SEND_PCM, 0);
        CHECK(p >= 0 && acts.a[p].data == d && acts.a[p].len == len && count(EYE_ACT_SEND_PCM) == 1);
        if (got < BYTES) CHECK(count(EYE_ACT_MIC_STOP) == 0 && count_t("eye.sound.end") == 0);
    }
    const int p = find(EYE_ACT_SEND_PCM, 0), s = find(EYE_ACT_MIC_STOP, 0), e = find_json(end),
              l = find(EYE_ACT_LED, 0);
    CHECK(p >= 0 && p < s && s < e && e < l && acts.a[l].led == EYE_LED_OFF);
    all_freed();
}

// A chunk past what the begin line said is the machine's own bound: it fails `frame`, unread and unsent.
static void pcm_past_begin_fails_frame(void)
{
    test_name = __func__;
    boot(false);
    ask_listen(A, 1);
    for (int i = 0; i < 7; i++) pcm(4096);   // 28,672 of 32,000 bytes
    eye_event_t ev = { .kind = EYE_EV_PCM, .gen = sim.mic_gen };
    ev.u.pcm.data = sim.mic_buf + sim.mic_fill;
    ev.u.pcm.len = 4096;
    step(ev);
    const int s = find(EYE_ACT_MIC_STOP, 0), f = find_json(fail_line(A, EYE_WHY_FRAME));
    CHECK(count(EYE_ACT_SEND_PCM) == 0 && s >= 0 && f > s && count_t("eye.sound.end") == 0);
    settle();
    all_freed();
}

// `lens` is what the last look or Aim saw: unknown before the first frame, covered for a covered one, clear for a
// clear or dark one. eye.state goes out on each change, and not during Aim, whose last frame goes out when it ends.
static void lens_from_frames(void)
{
    test_name = __func__;
    boot(false);
    hold_fires();
    CHECK(find_json(state_line(EYE_LENS_UNKNOWN, false, false)) >= 0);
    wheel(false);
    hold_fires();
    CHECK(find_json(state_line(EYE_LENS_UNKNOWN, false, true)) >= 0);
    wheel(false);

    ask_look(A); ready(); cam_fail();             // a look that saw nothing changes nothing
    CHECK(count_t("eye.state") == 0);
    ask_look(B); ready(); frame(EYE_SEEN_COVERED, 0);
    CHECK(find_json(state_line(EYE_LENS_COVERED, false, true)) >= 0);
    ask_look(C); ready(); frame(EYE_SEEN_COVERED, 0);
    CHECK(count_t("eye.state") == 0);
    ask_look(D); ready(); frame(EYE_SEEN_DARK, 0);
    CHECK(find_json(state_line(EYE_LENS_CLEAR, false, true)) >= 0);
    ask_look(E); ready(); frame(EYE_SEEN_CLEAR, 20000);
    CHECK(count_t("eye.state") == 0);
    send_all();

    press(); ready();
    for (int i = 0; i < 3; i++) {
        frame(i == 1 ? EYE_SEEN_CLEAR : EYE_SEEN_COVERED, 0);
        CHECK(count(EYE_ACT_SEND_JSON) == 0);    // nothing leaves the Eye during Aim
    }
    press();
    CHECK(find_json(state_line(EYE_LENS_COVERED, true, true)) >= 0);
    settle();
    all_freed();
}

// Review Focus 1: 2999 ms is a press; the tick at 3000 ms with the wheel down toggles once, and its release is no
// press; a release between two ticks past 3000 ms is a hold all the same.
static void hold_boundary(void)
{
    test_name = __func__;
    boot(false);

    uint32_t t = now;
    wheel(true); ticks(2950); now = t + 2999; wheel(false);   // a press at rest starts Aim
    CHECK(find(EYE_ACT_CAM_POWER, 0) >= 0 && acts.a[find(EYE_ACT_CAM_POWER, 0)].on && sim.saves == 0);

    t = now;
    wheel(true); ticks(2950); now = t + 2999; event(EYE_EV_TICK, 0);
    CHECK(effects() == 0);
    now = t + 3000; event(EYE_EV_TICK, 0);                    // toggles off, which stops Aim
    CHECK(count(EYE_ACT_SAVE_OFF) == 1 && acts.a[find(EYE_ACT_SAVE_OFF, 0)].on);
    ticks(5000);
    CHECK(sim.saves == 1);
    wheel(false);
    CHECK(effects() == 0);

    wheel(true); ticks(3000);                                 // toggles on
    CHECK(sim.saves == 2 && !sim.stored_off);
    wheel(false);                                             // at rest and on, a press would start Aim
    CHECK(effects() == 0 && sim.cam_ons == 1);

    t = now;
    wheel(true); ticks(2950); now = t + 3010; wheel(false);   // let go between two ticks
    CHECK(count(EYE_ACT_SAVE_OFF) == 1 && acts.a[find(EYE_ACT_SAVE_OFF, 0)].on && find(EYE_ACT_CAM_POWER, 0) < 0);
    CHECK(sim.saves == 3 && sim.cam_ons == 1);
}

// ── the host, the screens, the results and the measures ─────────────────────────────────────────────

#define PASS "\xe2\x9c\x93 golden matches"
#define FAIL "\xe2\x9c\x97 hat cut off"
#define PONG "{\"t\":\"pong\"}"
#define QUEUE_TWO "{\"t\":\"eye.queue\",\"next\":[{\"agent\":\"Bo\",\"lab\":\"Bench\"},{\"agent\":\"Cy\",\"lab\":\"Bench\"}]}"

static const eye_view_t *view(void) { return eye_machine_view(&m); }

static void host(bool present)
{
    eye_event_t ev = { .kind = EYE_EV_HOST, .u.present = present };
    step(ev);
}

static void welcome(void) { msg("{\"t\":\"welcome\",\"proto\":1}"); }

static void show(const char *text)
{
    char j[256];
    snprintf(j, sizeof j, "{\"t\":\"eye.show\",\"agent\":\"Vic\",\"text\":\"%s\"}", text);
    msg(j);
}

static void tick_at(uint32_t t)
{
    now = t;
    event(EYE_EV_TICK, 0);
}

static int find_log(const char *text)
{
    for (int i = 0; i < acts.n; i++)
        if (acts.a[i].kind == EYE_ACT_LOG && !strcmp(acts.a[i].text, text)) return i;
    return -1;
}

static const char *hello_line(void)
{
    static char s[EYE_JSON_MAX];
    CHECK(eye_wire_hello(s, sizeof s, "0.1.0", 7) > 0);
    return s;
}

static uint32_t hat[64];   // when each hello went out, since the caller last zeroed nh
static int nh;

// Ticks for ms, recording each hello, every one of them the bytes of the vector file's hello with init's boot id.
static void hellos(uint32_t ms)
{
    for (const uint32_t end = now + ms; now < end;) {
        now += EYE_TICK_MS;
        event(EYE_EV_TICK, 0);
        const int n = count_t("hello");
        CHECK(n <= 1);
        if (!n) continue;
        CHECK(find_json(hello_line()) >= 0);
        if (nh < (int)COUNT(hat)) hat[nh++] = now;
    }
}

// hello_pace's cadence: a burst while the host has just arrived and no session is open, then 2 s alone, 15 s in a
// session; none while VBUS is gone, and a burst again when it is back.
static void hello_paced(void)
{
    test_name = __func__;
    boot(false);   // VBUS at boot: the host has just arrived
    nh = 0;
    hellos(6000);
    CHECK(nh == 14 && hat[0] == 1000 + EYE_TICK_MS);
    for (int i = 1; i < 13 && i < nh; i++) CHECK(hat[i] - hat[i - 1] == 250);
    if (nh == 14) CHECK(hat[13] - hat[12] == 2000);
    nh = 0;
    hellos(10000);
    CHECK(nh == 5);
    for (int i = 1; i < nh; i++) CHECK(hat[i] - hat[i - 1] == 2000);

    welcome();
    const uint32_t last = nh ? hat[nh - 1] : 0;
    nh = 0;
    for (int i = 0; i < 5; i++) {   // a ping every 10 s keeps the session
        hellos(10000);
        msg("{\"t\":\"ping\"}");
    }
    CHECK(nh == 3 && hat[0] - last == 15000);
    for (int i = 1; i < nh; i++) CHECK(hat[i] - hat[i - 1] == 15000);

    host(false);
    nh = 0;
    hellos(10000);
    CHECK(nh == 0);
    host(true);
    hellos(1000);
    CHECK(nh >= 3);   // alone or in a session, a second has one at most
    for (int i = 1; i < nh; i++) CHECK(hat[i] - hat[i - 1] == 250);
}

// welcome opens a session and gets eye.state at once, every time; ping gets pong.
static void welcome_opens_and_reports(void)
{
    test_name = __func__;
    boot(false);
    welcome();
    CHECK(only(state_line(EYE_LENS_UNKNOWN, false, true)));
    msg("{\"t\":\"ping\"}");
    CHECK(only(PONG));
    welcome();
    CHECK(only(state_line(EYE_LENS_UNKNOWN, false, true)));
    boot(true);
    welcome();
    CHECK(only(state_line(EYE_LENS_UNKNOWN, false, false)));
    msg("{\"t\":\"ping\"}");
    CHECK(only(PONG));
}

// A new welcome drops a look or a listen with no line, frees its buffers, takes the signal down, clears the asker and
// the pill, and reports. Aim, which has no asker, goes on.
static void welcome_stops_capture(void)
{
    test_name = __func__;
    static const char *const KINDS[] = { "a look warming", "a look mid-slices", "a listen" };
    for (size_t k = 0; k < COUNT(KINDS); k++) {
        path_name = KINDS[k];
        boot(false);
        msg(QUEUE_TWO);
        if (k == 2) {
            ask_listen(A, 5); pcm(4096);
        } else {
            ask_look(A);
            if (k == 1) { ready(); frame(EYE_SEEN_CLEAR, 20000); sent(); }
        }
        end_ask(A);   // from the welcome on, nothing more for A
        welcome();
        CHECK(count_t("eye.fail") == 0 && count_t("eye.frame.end") == 0 && count_t("eye.sound.end") == 0);
        CHECK(count_t("eye.state") == 1);
        CHECK(find_log(k == 2 ? "eye listen dropped secs=5" : "eye look dropped") >= 0);
        CHECK(!sim.cam && !sim.mic && sim.led == EYE_LED_OFF && !sim.dot);
        CHECK(view()->screen == EYE_SCR_READY && !view()->next[0] && !view()->agent[0]);
        sent();
        late_pcm();
        CHECK(effects() == 0);
        settle();
        all_freed();
    }

    path_name = "a Sent screen";
    boot(false);
    ask_look(A); ready(); frame(EYE_SEEN_CLEAR, 20000); send_all();
    CHECK(view()->screen == EYE_SCR_SENT);
    welcome();
    CHECK(view()->screen == EYE_SCR_READY && !view()->frame && count(EYE_ACT_FREE) == 1);
    all_freed();

    path_name = "Aim";
    boot(false);
    press(); ready(); frame(EYE_SEEN_CLEAR, 0);
    welcome();
    CHECK(count(EYE_ACT_CAM_POWER) == 0 && count(EYE_ACT_CAM_STOP) == 0 && count(EYE_ACT_FREE) == 0);
    CHECK(find_json(state_line(EYE_LENS_UNKNOWN, false, true)) >= 0);   // what was told; Aim's lens waits for its end
    CHECK(view()->screen == EYE_SCR_AIM && sim.cam && sim.led == EYE_LED_RED);
    press();
    CHECK(find_json(state_line(EYE_LENS_CLEAR, true, true)) >= 0);
    settle();
    all_freed();
    path_name = "";
}

// 20 s with no host frame (a message or a dropped one) ends the session: a listen stops with nothing sent, the pill
// clears and hello goes back to 2 s. At 19,999 ms nothing changes.
static void silence_ends_session(void)
{
    test_name = __func__;
    boot(false);
    welcome();
    msg(QUEUE_TWO);
    ask_listen(A, 30);
    now += 10000;
    pcm(4096);
    event(EYE_EV_DROPPED, 0);
    const uint32_t heard = now;
    now += 5000;
    pcm(4096);
    tick_at(heard + EYE_SILENCE_MS - 1);
    CHECK(effects() <= 1 && count(EYE_ACT_MIC_STOP) == 0 && view()->screen == EYE_SCR_LISTENING && sim.mic);
    end_ask(A);
    tick_at(heard + EYE_SILENCE_MS);
    CHECK(count(EYE_ACT_MIC_STOP) == 1 && count_t("eye.fail") == 0 && count_t("eye.sound.end") == 0);
    CHECK(find_log("eye listen dropped secs=30") >= 0);
    CHECK(view()->screen == EYE_SCR_READY && !view()->next[0] && sim.led == EYE_LED_OFF);
    nh = 0;
    hellos(7000);
    CHECK(nh >= 3);
    for (int i = 1; i < nh; i++) CHECK(hat[i] - hat[i - 1] == 2000);
    settle();
    all_freed();
}

// VBUS gone shows Unplugged and stops a look, a listen or Aim at once with nothing sent; the session ends. While it
// is gone nothing starts a capture. VBUS back shows the screen below.
static void vbus_gone(void)
{
    test_name = __func__;
    static const char *const KINDS[] = { "a look mid-slices", "a listen", "Aim" };
    static const char *const LOGS[] = { "eye look dropped", "eye listen dropped secs=5", "eye aim secs=2" };
    for (size_t k = 0; k < COUNT(KINDS); k++) {
        path_name = KINDS[k];
        boot(false);
        welcome();
        if (k == 0) { ask_look(A); ready(); frame(EYE_SEEN_CLEAR, 20000); }
        if (k == 1) { ask_listen(A, 5); pcm(4096); }
        if (k == 2) { press(); ready(); frame(EYE_SEEN_CLEAR, 0); now += 2500; }
        end_ask(A);
        host(false);
        CHECK(count(EYE_ACT_SEND_JSON) == 0 && find_log(LOGS[k]) >= 0);
        CHECK(!sim.cam && !sim.mic && sim.led == EYE_LED_OFF && !sim.dot && view()->screen == EYE_SCR_UNPLUGGED);
        sent();
        CHECK(effects() == 0);
        const int ons = sim.cam_ons, starts = sim.mic_starts;
        press();
        CHECK(effects() == 0);
        ask_look(B);
        CHECK(effects() == 0);
        ask_listen(C, 3);
        CHECK(effects() == 0 && sim.cam_ons == ons && sim.mic_starts == starts);
        host(true);
        CHECK(view()->screen == EYE_SCR_READY);
        nh = 0;
        hellos(1000);
        CHECK(nh >= 3);   // a burst: the session ended with VBUS
        settle();
        all_freed();
    }
    path_name = "the screen below";
    boot(false);
    show("looks fine");
    host(false);
    CHECK(view()->screen == EYE_SCR_UNPLUGGED);
    host(true);
    CHECK(view()->screen == EYE_SCR_VERDICT);
    path_name = "";
}

// off > unplugged > capture > last result > Ready, in every pair.
static void screen_priority(void)
{
    test_name = __func__;
    boot(false);
    CHECK(view()->screen == EYE_SCR_READY);
    host(false);
    CHECK(view()->screen == EYE_SCR_UNPLUGGED);                 // unplugged over Ready
    hold();
    CHECK(view()->screen == EYE_SCR_OFF);                       // off over unplugged
    host(true);
    CHECK(view()->screen == EYE_SCR_OFF);                       // off over Ready
    hold();
    CHECK(view()->screen == EYE_SCR_READY);
    show("looks fine");
    CHECK(view()->screen == EYE_SCR_VERDICT);                   // a result over Ready
    press();
    CHECK(view()->screen == EYE_SCR_AIM);                       // a capture over a result
    host(false);
    CHECK(view()->screen == EYE_SCR_UNPLUGGED);                 // unplugged over a capture (it stops it)
    host(false);
    CHECK(view()->screen == EYE_SCR_UNPLUGGED);
    show("looks fine");
    CHECK(view()->screen == EYE_SCR_UNPLUGGED);                 // unplugged over a result
    host(true);
    CHECK(view()->screen == EYE_SCR_VERDICT);
    hold();
    CHECK(view()->screen == EYE_SCR_OFF);                       // off over a result
    hold();
    CHECK(view()->screen == EYE_SCR_VERDICT);
    ask_look(A);
    CHECK(view()->screen == EYE_SCR_LOOKING);
    hold();
    CHECK(view()->screen == EYE_SCR_OFF);                       // off over a capture
    hold();
    CHECK(view()->screen == EYE_SCR_READY);                     // the look ended the Verdict
    settle();
    all_freed();
}

// Sent and Aimed last 2 s; Too dark and Lens covered stay until the next look or show; a Verdict until the next look.
static void results(void)
{
    test_name = __func__;
    path_name = "Sent";
    boot(false);
    ask_look(A); ready(); frame(EYE_SEEN_CLEAR, 20000); send_all();
    uint32_t t = now;
    CHECK(view()->screen == EYE_SCR_SENT && view()->frame == last_preview && !strcmp(view()->agent, "Ann"));
    tick_at(t + EYE_SENT_MS - 1);
    CHECK(view()->screen == EYE_SCR_SENT && count(EYE_ACT_DRAW) == 0 && count(EYE_ACT_FREE) == 0);
    tick_at(t + EYE_SENT_MS);
    CHECK(view()->screen == EYE_SCR_READY && !view()->frame && count(EYE_ACT_DRAW) == 1 && count(EYE_ACT_FREE) == 1);
    all_freed();

    path_name = "Aimed";
    boot(false);
    press(); ready(); frame(EYE_SEEN_CLEAR, 0); press();
    t = now;
    CHECK(view()->screen == EYE_SCR_AIMED && find_json(state_line(EYE_LENS_CLEAR, true, true)) >= 0);
    tick_at(t + EYE_AIMED_MS - 1);
    CHECK(view()->screen == EYE_SCR_AIMED);
    tick_at(t + EYE_AIMED_MS);
    CHECK(view()->screen == EYE_SCR_READY && count(EYE_ACT_DRAW) == 1);
    settle();
    all_freed();

    static const struct { eye_seen_t seen; eye_screen_t screen; const char *name; } ERRORS[] = {
        { EYE_SEEN_DARK, EYE_SCR_DARK, "Too dark" }, { EYE_SEEN_COVERED, EYE_SCR_COVERED, "Lens covered" },
    };
    for (size_t i = 0; i < COUNT(ERRORS); i++) {
        for (int by_show = 0; by_show < 2; by_show++) {
            path_name = ERRORS[i].name;
            boot(false);
            ask_look(A); ready(); frame(ERRORS[i].seen, 0);
            CHECK(view()->screen == ERRORS[i].screen && !view()->frame);
            ticks(30000);
            CHECK(view()->screen == ERRORS[i].screen);
            if (by_show) {
                show("looks fine");
                CHECK(view()->screen == EYE_SCR_VERDICT);
            } else {
                ask_look(B);
                CHECK(view()->screen == EYE_SCR_LOOKING);
                ready(); cam_fail();
                CHECK(view()->screen == EYE_SCR_READY);
            }
            settle();
            all_freed();
        }
    }

    path_name = "Verdict";
    boot(false);
    show("looks fine");
    ticks(30000);
    CHECK(view()->screen == EYE_SCR_VERDICT && !strcmp(view()->text, "looks fine"));
    show(FAIL);
    CHECK(view()->screen == EYE_SCR_VERDICT && !strcmp(view()->text, FAIL) && !strcmp(view()->agent, "Vic"));
    ask_look(A);
    CHECK(view()->screen == EYE_SCR_LOOKING);
    ready(); cam_fail();
    CHECK(view()->screen == EYE_SCR_READY);
    settle();
    all_freed();
    path_name = "";
}

// A leading ✓ is a green ring and a green LED for 3 s; ✗ an amber ring; anything else white. Red is capture's alone.
static void verdict_rings(void)
{
    test_name = __func__;
    boot(false);
    show(PASS);
    const uint32_t t = now;
    CHECK(view()->screen == EYE_SCR_VERDICT && view()->ring == EYE_RING_PASS && !strcmp(view()->text, PASS));
    CHECK(count(EYE_ACT_LED) == 1 && sim.led == EYE_LED_GREEN);
    tick_at(t + EYE_PASS_LED_MS - 1);
    CHECK(count(EYE_ACT_LED) == 0);
    tick_at(t + EYE_PASS_LED_MS);
    CHECK(count(EYE_ACT_LED) == 1 && sim.led == EYE_LED_OFF);
    show(FAIL);
    CHECK(view()->ring == EYE_RING_FAIL && count(EYE_ACT_LED) == 0);
    show("looks fine");
    CHECK(view()->ring == EYE_RING_PLAIN && count(EYE_ACT_LED) == 0);

    // During a capture the LED stays red; green for what is left of the 3 s once the capture ends.
    ask_look(A);
    show(PASS);
    CHECK(count(EYE_ACT_LED) == 0 && sim.led == EYE_LED_RED && view()->screen == EYE_SCR_LOOKING);
    now += 1000;
    ready(); cam_fail();
    CHECK(sim.led == EYE_LED_GREEN && view()->screen == EYE_SCR_VERDICT && view()->ring == EYE_RING_PASS);
    settle();
    CHECK(sim.led == EYE_LED_OFF);
    all_freed();
}

// The pill is the first agent waiting, on Ready and Looking only; an empty queue clears it.
static void queue_pill(void)
{
    test_name = __func__;
    boot(false);
    msg(QUEUE_TWO);
    CHECK(view()->screen == EYE_SCR_READY && !strcmp(view()->next, "Bo") && count(EYE_ACT_DRAW) == 1);
    ask_look(A);
    CHECK(view()->screen == EYE_SCR_LOOKING && !strcmp(view()->next, "Bo"));
    ready(); frame(EYE_SEEN_CLEAR, 20000); send_all();
    CHECK(view()->screen == EYE_SCR_SENT && !view()->next[0]);
    ticks(EYE_SENT_MS);
    CHECK(view()->screen == EYE_SCR_READY && !strcmp(view()->next, "Bo"));
    ask_listen(B, 1);
    CHECK(view()->screen == EYE_SCR_LISTENING && !view()->next[0]);
    for (int i = 0; i < 7; i++) pcm(4096);
    pcm(EYE_PCM_BYTES_PER_S - 7 * 4096);
    press();
    CHECK(view()->screen == EYE_SCR_AIM && !view()->next[0]);
    press();
    CHECK(view()->screen == EYE_SCR_AIMED && !view()->next[0]);
    show("looks fine");
    CHECK(view()->screen == EYE_SCR_VERDICT && !view()->next[0]);
    msg("{\"t\":\"eye.queue\",\"next\":[]}");
    ask_look(C); ready(); cam_fail();
    CHECK(view()->screen == EYE_SCR_READY && !view()->next[0]);
    settle();
    all_freed();
}

// Listening counts down from secs by the bytes recorded, rounded up, and keeps the last 10 chunks' levels.
static void listening_view(void)
{
    test_name = __func__;
    enum { BYTES = 3 * EYE_PCM_BYTES_PER_S };
    boot(false);
    ask_listen(A, 3);
    CHECK(view()->secs_left == 3);
    for (int i = 0; i < EYE_WAVE_BARS; i++) CHECK(view()->level[i] == 0);
    static const uint32_t CHUNKS[] = { 4096, 4096, 4096, 4096, 4096, 4096, 4096, 3328, 1, 4095, 4096, 4096,
                                       4096, 4096, 4096, 4096, 4096, 4096, 4095 };
    uint32_t got = 0;
    for (size_t i = 0; i < COUNT(CHUNKS); i++) {
        pcm_level(CHUNKS[i], (uint8_t)(10 * (i + 1)));
        got += CHUNKS[i];
        CHECK(view()->secs_left == (BYTES - got + EYE_PCM_BYTES_PER_S - 1) / EYE_PCM_BYTES_PER_S);
        for (int b = 0; b < EYE_WAVE_BARS; b++) {
            const int chunk = (int)i + 1 - (EYE_WAVE_BARS - 1 - b);   // the bar's chunk, 1-based; 0 or less: none yet
            CHECK(view()->level[b] == (chunk > 0 ? 10 * chunk : 0));
        }
    }
    CHECK(got > 2 * EYE_PCM_BYTES_PER_S && view()->secs_left == 1);
    ask_close(A);
    settle();
    all_freed();
}

// The shutter: a DRAW on each tick while the flash runs from the frame's time, then none until something changes.
static void shutter_redraws(void)
{
    test_name = __func__;
    boot(false);
    ask_look(A); ready();
    const uint32_t t = now;
    frame(EYE_SEEN_CLEAR, 20000);   // its first slice is out; its EV_SENT is held, so Looking stays
    CHECK(view()->screen == EYE_SCR_LOOKING && view()->shot_ms == t && count(EYE_ACT_DRAW) == 1);
    for (uint32_t ms = EYE_TICK_MS; ms <= EYE_SHUTTER_MS + 500; ms += EYE_TICK_MS) {
        tick_at(t + ms);
        CHECK(count(EYE_ACT_DRAW) == (ms < EYE_SHUTTER_MS));
    }
    send_all();
    settle();
    all_freed();
}

// The measure lines, word for word. Every path of test 1 ends in exactly one line of its own; the executor checks the
// shape of every line in every test.
static void measures(void)
{
    test_name = __func__;
    for (size_t i = 0; i < COUNT(PATHS); i++) {
        path_name = PATHS[i].name;
        boot(false);
        PATHS[i].run();
        settle();
        CHECK(sim.ends == 1);
    }

    path_name = "a look sent";
    boot(false);
    ask_look(A); now += 1200; ready(); now += 800; frame(EYE_SEEN_CLEAR, 20000);
    for (int i = 0; i < 3; i++) { now += 30; sent(); }
    CHECK(find_log("eye look sent capture_ms=2000 encode_ms=250 send_ms=90 size16k=2 luma=120 spread=40") >= 0);
    ask_look(B); ready(); frame(EYE_SEEN_CLEAR, 16384); send_all();
    CHECK(find_log("eye look sent capture_ms=0 encode_ms=250 send_ms=0 size16k=1 luma=120 spread=40") >= 0);

    path_name = "a look fails";
    boot(false);
    ask_look(A); now += 2500; ready(); frame(EYE_SEEN_DARK, 0);
    CHECK(find_log("eye look fail-dark capture_ms=2500 luma=8 spread=9") >= 0);
    ask_look(B); now += 1500; ready(); frame(EYE_SEEN_COVERED, 0);
    CHECK(find_log("eye look fail-covered capture_ms=1500 luma=3 spread=1") >= 0);
    ask_look(C); ticks(EYE_CAM_READY_MS);
    CHECK(find_log("eye look fail-frame capture_ms=5000") >= 0);
    ask_look(D);
    ask_look(Z);
    CHECK(find_log("eye look fail-busy capture_ms=0") >= 0);
    ask_listen(Z, 3);
    CHECK(find_log("eye listen fail-busy secs=3") >= 0);
    hold_fires();
    CHECK(find_log("eye look fail-off capture_ms=3000") >= 0 && find_log("eye off") >= 0);
    wheel(false);
    ask_look(E);
    CHECK(find_log("eye look fail-off capture_ms=0") >= 0);
    ask_listen(Z, 4);
    CHECK(find_log("eye listen fail-off secs=4") >= 0);
    hold_fires();
    CHECK(find_log("eye on") >= 0);
    wheel(false);

    path_name = "a look ends";
    boot(false);
    ask_look(A); ask_close(A);
    CHECK(find_log("eye look closed") >= 0);
    ask_look(B); end_ask(B); welcome();
    CHECK(find_log("eye look dropped") >= 0);

    path_name = "a listen";
    boot(false);
    ask_listen(A, 1);
    for (int i = 0; i < 7; i++) pcm(4096);
    pcm(EYE_PCM_BYTES_PER_S - 7 * 4096);
    CHECK(find_log("eye listen sent secs=1") >= 0);
    ask_listen(B, 2); ask_close(B);
    CHECK(find_log("eye listen closed secs=2") >= 0);
    ask_listen(C, 5); pcm(4096); mic_fail();
    CHECK(find_log("eye listen fail-frame secs=5") >= 0);
    ask_listen(D, 30); hold_fires();
    CHECK(find_log("eye listen fail-off secs=30") >= 0);
    wheel(false);

    path_name = "Aim";
    boot(false);
    press(); ready(); now += 2800; press();   // Done let go at 2,900 ms
    CHECK(find_log("eye aim secs=2") >= 0);
    press(); now += 61000; hold_fires();
    CHECK(find_log("eye aim secs=64") >= 0 && find_log("eye off") >= 0);
    wheel(false);

    path_name = "unknown";
    boot(false);
    event(EYE_EV_DROPPED, 0);
    CHECK(find_log("eye unknown n=1") >= 0);
    now += EYE_UNKNOWN_LOG_MS - 1;
    event(EYE_EV_DROPPED, 0);
    CHECK(acts.n == 0);
    now += 1;
    event(EYE_EV_DROPPED, 0);
    CHECK(find_log("eye unknown n=3") >= 0);
    path_name = "";
}

int main(void)
{
    signal_covers_every_capture();
    every_buffer_freed_once();
    look_while_off_fails_off();
    off_during_look_stops_it();
    off_saved_before_the_stop();
    off_between_slices();
    no_message_turns_it_on();
    no_data_for_another_ask();
    repeat_ask_is_dropped();
    busy_while_running();
    camera_off_at_rest();
    look_sends_begin_slices_end();
    jpeg_over_cap_fails_frame();
    dark_frame_has_no_jpeg();
    listen_streams();
    pcm_past_begin_fails_frame();
    lens_from_frames();
    hold_boundary();
    hello_paced();
    welcome_opens_and_reports();
    welcome_stops_capture();
    silence_ends_session();
    vbus_gone();
    screen_priority();
    results();
    verdict_rings();
    queue_pill();
    listening_view();
    shutter_redraws();
    measures();
    boot(false);   // frees what a failed test left

    printf("test_eye_machine: %s: %d checks, %d failure(s)\n", failures ? "FAILED" : "ok", checks, failures);
    return failures ? 1 : 0;
}
