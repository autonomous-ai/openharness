#include "core/eye_machine.h"

#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

// How an ask or Aim ends, besides a fail (an eye_why_t): sent, closed by the host (or Done), or dropped with no line
// (a welcome, the session's silence or VBUS gone).
enum { STOP_SENT = -1, STOP_CLOSED = -2, STOP_DROPPED = -3 };

static eye_action_t *push(eye_actions_t *out, eye_act_kind_t kind)
{
    // Every step's batch is bounded by its path (a hold's tick that ends Aim is the longest, at 11).
    assert(out->n < EYE_ACTIONS_MAX);
    eye_action_t *a = &out->a[out->n++];
    memset(a, 0, sizeof *a);
    a->kind = kind;
    return a;
}

static char *line(eye_actions_t *out)
{
    return push(out, EYE_ACT_SEND_JSON)->text;
}

static void led(eye_actions_t *out, eye_led_t colour)
{
    push(out, EYE_ACT_LED)->led = colour;
}

static void free_ptr(eye_actions_t *out, void *p)
{
    if (p) push(out, EYE_ACT_FREE)->ptr = p;
}

// Fixed words and numbers only: a name, a lab, an engine, a show text or an ask never reaches a log line.
static char *log_line(eye_actions_t *out)
{
    return push(out, EYE_ACT_LOG)->text;
}

static const char *const FAILED[] = { [EYE_WHY_DARK] = "fail-dark", [EYE_WHY_COVERED] = "fail-covered",
                                      [EYE_WHY_OFF] = "fail-off", [EYE_WHY_BUSY] = "fail-busy",
                                      [EYE_WHY_FRAME] = "fail-frame" };

static const char *outcome(int why)
{
    return why >= 0 ? FAILED[why] : why == STOP_SENT ? "sent" : why == STOP_CLOSED ? "closed" : "dropped";
}

// An ask's measure line, but a judged look's: sent, dark or covered (stop_capture writes those).
static void ask_log(eye_actions_t *out, bool listen, int why, unsigned secs, uint32_t capture_ms)
{
    char *t = log_line(out);
    if (listen) snprintf(t, EYE_JSON_MAX, "eye listen %s secs=%u", outcome(why), secs);
    else if (why >= 0) snprintf(t, EYE_JSON_MAX, "eye look %s capture_ms=%" PRIu32, outcome(why), capture_ms);
    else snprintf(t, EYE_JSON_MAX, "eye look %s", outcome(why));
}

// A name or text, NUL-padded to its field, so a view compares whole.
static void put(char *dst, size_t n, const char *src)
{
    memset(dst, 0, n);
    memcpy(dst, src, strnlen(src, n - 1));
}

static const eye_screen_t SCREEN[] = {
    [EYE_IDLE] = EYE_SCR_READY, [EYE_AIM] = EYE_SCR_AIM, [EYE_LOOK_WARMING] = EYE_SCR_LOOKING,
    [EYE_LOOK_SAMPLING] = EYE_SCR_LOOKING, [EYE_LOOK_SENDING] = EYE_SCR_LOOKING, [EYE_LISTENING] = EYE_SCR_LISTENING,
};

// The screen by its priority: off, then unplugged, then a capture, then the last result, then Ready. Each field is
// set for the screens that draw it and cleared for the rest, so a change no screen shows draws nothing.
static void compose(eye_machine_t *m)
{
    eye_view_t *v = &m->view;
    const eye_screen_t s = m->off ? EYE_SCR_OFF : !m->host ? EYE_SCR_UNPLUGGED
                         : m->capture != EYE_IDLE ? SCREEN[m->capture] : m->result;
    const bool asker = s == EYE_SCR_LOOKING || s == EYE_SCR_LISTENING || s == EYE_SCR_SENT;
    v->screen = s;
    v->frame = s == EYE_SCR_AIM || s == EYE_SCR_LOOKING ? m->preview : s == EYE_SCR_SENT ? m->sent_frame : NULL;
    put(v->agent, sizeof v->agent, asker ? m->agent : s == EYE_SCR_VERDICT ? m->verdict.agent : "");
    put(v->lab, sizeof v->lab, asker ? m->lab : "");
    put(v->engine, sizeof v->engine, asker ? m->engine : "");
    put(v->next, sizeof v->next, s == EYE_SCR_READY || s == EYE_SCR_LOOKING ? m->next : "");
    v->shot_ms = s == EYE_SCR_LOOKING ? m->shot : 0;
    const bool listening = s == EYE_SCR_LISTENING;
    v->secs_left = listening ? (m->pcm_bytes - m->pcm_got + EYE_PCM_BYTES_PER_S - 1) / EYE_PCM_BYTES_PER_S : 0;
    for (int i = 0; i < EYE_WAVE_BARS; i++) v->level[i] = listening ? m->level[i] : 0;
    put(v->text, sizeof v->text, s == EYE_SCR_VERDICT ? m->verdict.text : "");
    v->ring = s == EYE_SCR_VERDICT ? m->verdict.ring : EYE_RING_PLAIN;
}

// A DRAW when the screen changed, or when it moves by itself (force: the shutter's flash).
static void draw(eye_machine_t *m, eye_actions_t *out, bool force)
{
    compose(m);
    if (!force && !memcmp(&m->view, &m->drawn, sizeof m->view)) return;
    memcpy(&m->drawn, &m->view, sizeof m->drawn);
    push(out, EYE_ACT_DRAW)->signal = eye_view_signal(&m->view);
}

// Red while capturing, and only then; green for 3 s after a ✓ show, while on; otherwise off.
static void set_led(eye_machine_t *m, eye_actions_t *out)
{
    const eye_led_t c = m->capture != EYE_IDLE ? EYE_LED_RED : m->pass && !m->off ? EYE_LED_GREEN : EYE_LED_OFF;
    if (c == m->led) return;
    m->led = c;
    led(out, c);
}

// The last result changes; Sent's frame goes with it.
static void set_result(eye_machine_t *m, eye_screen_t result, eye_actions_t *out)
{
    if (m->result == EYE_SCR_SENT) free_ptr(out, m->sent_frame);
    m->sent_frame = NULL;
    m->result = result;
    m->result_at = m->now;
}

// The engine's return codes are not checked: a wrong digest fails the host's own check of the bytes.
static void sha_hex(eye_machine_t *m, char out[65])
{
    uint8_t d[32];
    mbedtls_sha256_finish(&m->sha, d);
    for (int i = 0; i < 32; i++) {
        out[2 * i] = "0123456789abcdef"[d[i] >> 4];
        out[2 * i + 1] = "0123456789abcdef"[d[i] & 15];
    }
    out[64] = 0;
}

// An event of the capture running now. A stopped capture's events, and an older one's, are late.
static bool current(const eye_machine_t *m, const eye_event_t *ev)
{
    return m->capture != EYE_IDLE && ev->gen == m->gen;
}

static void camera_off(eye_machine_t *m, eye_actions_t *out)
{
    if (!m->cam) return;
    m->cam = false;
    push(out, EYE_ACT_CAM_STOP);
    push(out, EYE_ACT_CAM_POWER);
}

// The signal comes first: the LED, then the screen with the red dot, and only then the camera or the mic.
static void start_capture(eye_machine_t *m, eye_capture_t capture, eye_actions_t *out)
{
    m->capture = capture;
    m->gen++;
    m->started = m->now;
    set_led(m, out);
    draw(m, out, false);
    if (capture == EYE_LISTENING) return;
    m->cam = true;
    m->since = m->now;
    eye_action_t *a = push(out, EYE_ACT_CAM_POWER);
    a->on = true;
    a->gen = m->gen;
}

// Every way out of a capture, in one order: the camera or mic stops, so nothing writes into its buffers; they are
// freed (but a sent look's preview, which the Sent screen shows); the ask's last line goes out (its fail, its end, or
// none when closed or dropped), then its measure; and only then the signal goes off, the LED before the dot. The ask
// becomes the last one run.
static void stop_capture(eye_machine_t *m, int why, eye_actions_t *out)
{
    const eye_capture_t was = m->capture;
    camera_off(m, out);
    if (was == EYE_LISTENING) push(out, EYE_ACT_MIC_STOP);
    free_ptr(out, m->jpeg);
    m->jpeg = NULL;
    if (why == STOP_SENT && was == EYE_LOOK_SENDING) {
        set_result(m, EYE_SCR_SENT, out);
        m->sent_frame = m->preview;
    } else {
        free_ptr(out, m->preview);
        if (why == EYE_WHY_DARK || why == EYE_WHY_COVERED)
            set_result(m, why == EYE_WHY_DARK ? EYE_SCR_DARK : EYE_SCR_COVERED, out);
    }
    m->preview = NULL;
    if (m->ask[0]) {
        if (why >= 0) {
            eye_wire_fail(line(out), EYE_JSON_MAX, m->ask, (eye_why_t)why);
        } else if (why == STOP_SENT && was == EYE_LISTENING) {
            char sha[65];
            sha_hex(m, sha);
            eye_wire_sound_end(line(out), EYE_JSON_MAX, m->ask, sha);
        } else if (why == STOP_SENT) {
            eye_wire_frame_end(line(out), EYE_JSON_MAX, m->ask);
        }
        memcpy(m->last, m->ask, sizeof m->last);
        m->ask[0] = 0;
    }
    if (was == EYE_AIM) {
        snprintf(log_line(out), EYE_JSON_MAX, "eye aim secs=%" PRIu32, (m->now - m->started) / 1000);
    } else if (why == STOP_SENT && was == EYE_LOOK_SENDING) {
        // capture_ms: the ask to the frame; encode_ms: the camera's decode, turn and encode; send_ms: the slices.
        snprintf(log_line(out), EYE_JSON_MAX,
                 "eye look sent capture_ms=%" PRIu32 " encode_ms=%u send_ms=%" PRIu32 " size16k=%" PRIu32
                 " luma=%u spread=%u",
                 m->shot - m->started, (unsigned)m->encode_ms, m->now - m->shot, (m->jpeg_len + 16383) / 16384,
                 (unsigned)m->luma, (unsigned)m->spread);
    } else if (why == EYE_WHY_DARK || why == EYE_WHY_COVERED) {
        // The measures the lens judged, so its bounds are set from a bench's logs (eye_lens.h).
        snprintf(log_line(out), EYE_JSON_MAX, "eye look %s capture_ms=%" PRIu32 " luma=%u spread=%u", outcome(why),
                 m->shot - m->started, (unsigned)m->luma, (unsigned)m->spread);
    } else {
        ask_log(out, was == EYE_LISTENING, why, (unsigned)(m->pcm_bytes / EYE_PCM_BYTES_PER_S),
                m->now - m->started);
    }
    m->capture = EYE_IDLE;
    m->slice_out = false;
    set_led(m, out);
    draw(m, out, false);
}

static void look(eye_machine_t *m, const eye_in_t *in, eye_actions_t *out)
{
    // A command that arrives twice does its work once: the current ask, or the last one run, is not answered again.
    if (!strcmp(in->ask, m->ask) || !strcmp(in->ask, m->last)) return;
    // With VBUS gone no line reaches a host, and a capture under Unplugged would hide its signal.
    if (!m->host) {
        ask_log(out, in->listen, STOP_DROPPED, in->secs, 0);
        return;
    }
    set_result(m, EYE_SCR_READY, out);   // the next eye.look ends the last result
    // The Eye does not queue: while off or capturing it answers, and the host's queue decides the order.
    if (m->off || m->capture != EYE_IDLE) {
        const eye_why_t why = m->off ? EYE_WHY_OFF : EYE_WHY_BUSY;
        eye_wire_fail(line(out), EYE_JSON_MAX, in->ask, why);
        ask_log(out, in->listen, why, in->secs, 0);
        return;
    }
    memcpy(m->ask, in->ask, sizeof m->ask);
    // The screen names who is capturing, from its first frame.
    memcpy(m->agent, in->agent, sizeof m->agent);
    memcpy(m->lab, in->lab, sizeof m->lab);
    memcpy(m->engine, in->engine, sizeof m->engine);
    if (!in->listen) {
        start_capture(m, EYE_LOOK_WARMING, out);
        return;
    }
    // Set before the first DRAW, which counts down from them.
    m->pcm_bytes = (uint32_t)in->secs * EYE_PCM_BYTES_PER_S;
    m->pcm_got = 0;
    memset(m->level, 0, sizeof m->level);
    start_capture(m, EYE_LISTENING, out);
    mbedtls_sha256_starts(&m->sha, 0);
    eye_action_t *a = push(out, EYE_ACT_MIC_START);
    a->gen = m->gen;
    a->bytes = m->pcm_bytes;
    // The sound streams as it records, so its sha256 goes in the end line.
    eye_wire_sound_begin(line(out), EYE_JSON_MAX, m->ask, m->pcm_bytes);
}

// The next slice of the look's JPEG. Only the sending state reaches it, and every stop leaves that state first, so a
// slice never goes out for an ask that is not the current one.
static void send_slice(eye_machine_t *m, eye_actions_t *out)
{
    const uint32_t left = m->jpeg_len - m->jpeg_sent, n = left < EYE_SLICE ? left : EYE_SLICE;
    eye_action_t *a = push(out, EYE_ACT_SEND_IMG);
    a->data = m->jpeg + m->jpeg_sent;
    a->len = n;
    m->jpeg_sent += n;
    m->slice_out = true;
}

static void frame(eye_machine_t *m, const eye_event_t *ev, eye_actions_t *out)
{
    const bool look = m->capture == EYE_LOOK_SAMPLING;
    if (!current(m, ev) || (!look && m->capture != EYE_AIM)) {
        // Late: the frame of a capture that ended, or one too many. Nothing of it is sent.
        free_ptr(out, ev->u.frame.jpeg);
        free_ptr(out, ev->u.frame.preview);
        return;
    }
    if (look) camera_off(m, out);   // the Himax is powered only until the frame is in PSRAM
    m->lens = ev->u.frame.seen == EYE_SEEN_COVERED ? EYE_LENS_COVERED : EYE_LENS_CLEAR;
    free_ptr(out, m->preview);      // Aim's last live frame
    m->preview = ev->u.frame.preview;
    m->view.frame_rev++;
    if (!look) {
        free_ptr(out, ev->u.frame.jpeg);   // Aim sends nothing
        draw(m, out, false);
        return;
    }
    m->jpeg = ev->u.frame.jpeg;
    m->jpeg_len = ev->u.frame.jpeg_len;
    m->shot = m->now;
    m->encode_ms = ev->u.frame.encode_ms;
    m->luma = ev->u.frame.luma;
    m->spread = ev->u.frame.spread;
    if (ev->u.frame.seen != EYE_SEEN_CLEAR) {
        stop_capture(m, ev->u.frame.seen == EYE_SEEN_DARK ? EYE_WHY_DARK : EYE_WHY_COVERED, out);
        return;
    }
    // The machine's own bound on what it sends; the camera already refuses a JPEG it cannot fit.
    if (!m->jpeg || !m->jpeg_len || m->jpeg_len > EYE_JPEG_MAX) {
        stop_capture(m, EYE_WHY_FRAME, out);
        return;
    }
    char sha[65];
    mbedtls_sha256_starts(&m->sha, 0);
    mbedtls_sha256_update(&m->sha, m->jpeg, m->jpeg_len);
    sha_hex(m, sha);
    m->capture = EYE_LOOK_SENDING;
    m->jpeg_sent = 0;
    draw(m, out, false);
    eye_wire_frame_begin(line(out), EYE_JSON_MAX, m->ask, m->jpeg_len, sha, ev->u.frame.w, ev->u.frame.h);
    send_slice(m, out);
}

static void pcm(eye_machine_t *m, const eye_event_t *ev, eye_actions_t *out)
{
    // A stopped or older listen's chunk points into a buffer that may be freed: it is never read.
    if (!current(m, ev) || m->capture != EYE_LISTENING) return;
    if (ev->u.pcm.len > m->pcm_bytes - m->pcm_got) {
        stop_capture(m, EYE_WHY_FRAME, out);   // more than its begin line said
        return;
    }
    mbedtls_sha256_update(&m->sha, ev->u.pcm.data, ev->u.pcm.len);
    eye_action_t *a = push(out, EYE_ACT_SEND_PCM);
    a->data = ev->u.pcm.data;
    a->len = ev->u.pcm.len;
    m->pcm_got += ev->u.pcm.len;
    memmove(m->level, m->level + 1, EYE_WAVE_BARS - 1);
    m->level[EYE_WAVE_BARS - 1] = ev->u.pcm.level;
    if (m->pcm_got == m->pcm_bytes) stop_capture(m, STOP_SENT, out);
}

// Only a hold changes on and off: no message has a path here. Off during a capture stops it at once. Off is saved
// first: a stop that cannot finish reboots, and that reboot must come up off.
static void toggle(eye_machine_t *m, eye_actions_t *out)
{
    m->off = !m->off;
    push(out, EYE_ACT_SAVE_OFF)->on = m->off;
    if (m->capture != EYE_IDLE) stop_capture(m, EYE_WHY_OFF, out);
    snprintf(log_line(out), EYE_JSON_MAX, m->off ? "eye off" : "eye on");
}

// A press at rest starts Aim, and a press in Aim is Done. Looking and Listening have no stop button: a hold is it.
// With VBUS gone Unplugged would hide Aim's signal, so a press starts nothing.
static void press(eye_machine_t *m, eye_actions_t *out)
{
    if (m->off || !m->host) return;
    if (m->capture == EYE_IDLE) {
        start_capture(m, EYE_AIM, out);
    } else if (m->capture == EYE_AIM) {
        m->aimed = true;
        set_result(m, EYE_SCR_AIMED, out);
        stop_capture(m, STOP_CLOSED, out);
    }
}

// The pill goes with the session. Only an ask's capture is the host's to drop: Aim is the person's.
static void end_session(eye_machine_t *m, eye_actions_t *out)
{
    m->session = false;
    m->next[0] = 0;
    if (m->ask[0]) stop_capture(m, STOP_DROPPED, out);
}

// A new welcome is a host starting over: what it asked before is dropped with no line, and the screen no longer
// names that asker (Sent does).
static void welcome(eye_machine_t *m, eye_actions_t *out)
{
    m->next[0] = 0;
    if (m->result == EYE_SCR_SENT) set_result(m, EYE_SCR_READY, out);
    if (m->ask[0]) stop_capture(m, STOP_DROPPED, out);
    m->session = true;
}

// A Verdict replaces the last result. Its ring is read from its first character; a ✓ lights the LED green for 3 s.
static void show(eye_machine_t *m, const eye_in_t *in, eye_actions_t *out)
{
    put(m->verdict.agent, sizeof m->verdict.agent, in->agent);
    put(m->verdict.text, sizeof m->verdict.text, in->text);
    m->verdict.ring = !strncmp(in->text, "\xe2\x9c\x93", 3) ? EYE_RING_PASS
                    : !strncmp(in->text, "\xe2\x9c\x97", 3) ? EYE_RING_FAIL : EYE_RING_PLAIN;
    set_result(m, EYE_SCR_VERDICT, out);
    m->pass = m->verdict.ring == EYE_RING_PASS;
    m->pass_at = m->now;
}

static void tick(eye_machine_t *m, eye_actions_t *out)
{
    const uint32_t now = m->now;
    if (m->wheel_down && !m->wheel_held && now - m->wheel_since >= EYE_HOLD_MS) {
        m->wheel_held = true;
        toggle(m, out);
    }
    // The camera's bounds: not ready 5 s after power-on, or no frame 5 s after the sample, fails the look.
    if ((m->capture == EYE_LOOK_WARMING && now - m->since >= EYE_CAM_READY_MS) ||
        (m->capture == EYE_LOOK_SAMPLING && now - m->since >= EYE_CAM_FRAME_MS))
        stop_capture(m, EYE_WHY_FRAME, out);
    // A daemon that quit is silence: no eye.fail can reach it.
    if (m->session && now - m->heard >= EYE_SILENCE_MS) end_session(m, out);
    if ((m->result == EYE_SCR_SENT && now - m->result_at >= EYE_SENT_MS) ||
        (m->result == EYE_SCR_AIMED && now - m->result_at >= EYE_AIMED_MS))
        set_result(m, EYE_SCR_READY, out);
    if (m->pass && now - m->pass_at >= EYE_PASS_LED_MS) m->pass = false;
    // The pace sees every tick, VBUS or not, so a host arriving starts its burst; a hello goes out only to a host.
    m->clock_us += (int64_t)(uint32_t)(now - m->clock_ms) * 1000;
    m->clock_ms = now;
    if (hello_pace_due(&m->pace, m->clock_us, m->host, m->session) && m->host)
        eye_wire_hello(line(out), EYE_JSON_MAX, m->fw, m->boot);
}

// eye.state on each change, and after each welcome. Nothing leaves the Eye during Aim, so what Aim saw goes out when
// it ends; a welcome then gets what was last told. With VBUS gone there is no one to tell: a change waits for it.
static void report(eye_machine_t *m, bool welcomed, eye_actions_t *out)
{
    if (!m->host) return;
    if (m->capture != EYE_AIM) {
        if (!welcomed && m->told.lens == m->lens && m->told.aimed == m->aimed && m->told.on == !m->off) return;
        m->told.lens = m->lens;
        m->told.aimed = m->aimed;
        m->told.on = !m->off;
    } else if (!welcomed) {
        return;
    }
    eye_wire_state(line(out), EYE_JSON_MAX, m->told.lens, m->told.aimed, m->told.on);
}

void eye_machine_init(eye_machine_t *m, bool off, bool host, uint32_t boot, const char *fw, uint32_t now_ms,
                      eye_actions_t *out)
{
    memset(m, 0, sizeof *m);
    m->off = off;
    m->host = host;
    m->boot = boot;
    m->fw = fw;
    m->now = m->clock_ms = m->heard = now_ms;
    m->unknown_at = now_ms - EYE_UNKNOWN_LOG_MS;   // the first drop's count goes out at once
    m->told.on = !off;   // lens unknown and not aimed, as the memset left them
    mbedtls_sha256_init(&m->sha);
    out->n = 0;
    draw(m, out, true);
}

void eye_machine_step(eye_machine_t *m, const eye_event_t *ev, eye_actions_t *out)
{
    const uint32_t now = ev->now_ms;
    bool welcomed = false;
    out->n = 0;
    m->now = now;
    switch (ev->kind) {
    case EYE_EV_MSG:
        m->heard = now;
        switch (ev->u.msg.kind) {
        case EYE_IN_WELCOME:
            welcome(m, out);
            welcomed = true;
            break;
        case EYE_IN_PING:
            eye_wire_pong(line(out), EYE_JSON_MAX);
            break;
        case EYE_IN_LOOK:
            look(m, &ev->u.msg, out);
            break;
        case EYE_IN_CLOSE:   // a close for any other ask is ignored
            if (m->ask[0] && !strcmp(ev->u.msg.ask, m->ask)) stop_capture(m, STOP_CLOSED, out);
            break;
        case EYE_IN_QUEUE:
            put(m->next, sizeof m->next, ev->u.msg.agent);
            break;
        case EYE_IN_SHOW:
            show(m, &ev->u.msg, out);
            break;
        }
        break;
    case EYE_EV_DROPPED:   // still a host frame: the host is there
        m->heard = now;
        m->unknown++;
        if (now - m->unknown_at >= EYE_UNKNOWN_LOG_MS) {
            m->unknown_at = now;
            snprintf(log_line(out), EYE_JSON_MAX, "eye unknown n=%" PRIu32, m->unknown);
        }
        break;
    case EYE_EV_HOST:
        if (ev->u.present == m->host) break;
        m->host = ev->u.present;
        if (m->host) break;
        // Unplugged outranks a capture, and a capture with its signal hidden breaks the PM's first term.
        if (m->capture != EYE_IDLE) stop_capture(m, STOP_DROPPED, out);
        end_session(m, out);
        break;
    case EYE_EV_WHEEL_DOWN:
        m->wheel_down = true;
        m->wheel_held = false;
        m->wheel_since = now;
        break;
    case EYE_EV_WHEEL_UP:
        if (!m->wheel_down) break;
        m->wheel_down = false;
        if (m->wheel_held) break;   // the hold toggled already: its release is no press
        if (now - m->wheel_since >= EYE_HOLD_MS) toggle(m, out);   // let go between two ticks past 3 s
        else press(m, out);
        break;
    case EYE_EV_CAM_READY:
        if (!current(m, ev)) break;
        if (m->capture == EYE_AIM) {
            push(out, EYE_ACT_CAM_LIVE)->gen = m->gen;
        } else if (m->capture == EYE_LOOK_WARMING) {
            m->capture = EYE_LOOK_SAMPLING;
            m->since = now;
            push(out, EYE_ACT_CAM_LOOK)->gen = m->gen;
        }
        break;
    case EYE_EV_FRAME:
        frame(m, ev, out);
        break;
    case EYE_EV_CAM_FAIL:
        if (current(m, ev) && m->cam) stop_capture(m, EYE_WHY_FRAME, out);
        break;
    case EYE_EV_PCM:
        pcm(m, ev, out);
        break;
    case EYE_EV_MIC_FAIL:
        if (current(m, ev) && m->capture == EYE_LISTENING) stop_capture(m, EYE_WHY_FRAME, out);
        break;
    case EYE_EV_SENT:
        // Owed only while a slice is out: a stop between the slice and its EV_SENT leaves nothing to send.
        if (!m->slice_out) break;
        m->slice_out = false;
        if (m->jpeg_sent < m->jpeg_len) send_slice(m, out);
        else stop_capture(m, STOP_SENT, out);
        break;
    case EYE_EV_TICK:
        tick(m, out);
        break;
    }
    set_led(m, out);
    // The shutter's flash is drawn from shot_ms on each tick while it lasts.
    draw(m, out, ev->kind == EYE_EV_TICK && m->capture == EYE_LOOK_SENDING && now - m->shot < EYE_SHUTTER_MS);
    report(m, welcomed, out);
}

const eye_view_t *eye_machine_view(const eye_machine_t *m)
{
    return &m->view;
}

bool eye_machine_sending(const eye_machine_t *m)
{
    return m->slice_out;
}
