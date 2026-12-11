#include "core/eye_machine.h"

#include <assert.h>
#include <string.h>

// What stop_capture sends besides a fail line (an eye_why_t).
enum { STOP_QUIET = -1, STOP_SENT = -2 };

static eye_action_t *push(eye_actions_t *out, eye_act_kind_t kind)
{
    // Every step's batch is bounded by its path (a look's frame that fails is the longest, at 8).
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

static const eye_screen_t SCREEN[] = {
    [EYE_IDLE] = EYE_SCR_READY, [EYE_AIM] = EYE_SCR_AIM, [EYE_LOOK_WARMING] = EYE_SCR_LOOKING,
    [EYE_LOOK_SAMPLING] = EYE_SCR_LOOKING, [EYE_LOOK_SENDING] = EYE_SCR_LOOKING, [EYE_LISTENING] = EYE_SCR_LISTENING,
};

static void draw(eye_machine_t *m, eye_actions_t *out)
{
    m->view.screen = m->off ? EYE_SCR_OFF : SCREEN[m->capture];
    push(out, EYE_ACT_DRAW)->signal = eye_view_signal(&m->view);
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
static void start_capture(eye_machine_t *m, eye_capture_t capture, uint32_t now, eye_actions_t *out)
{
    m->capture = capture;
    m->gen++;
    led(out, EYE_LED_RED);
    draw(m, out);
    if (capture == EYE_LISTENING) return;
    m->cam = true;
    m->since = now;
    eye_action_t *a = push(out, EYE_ACT_CAM_POWER);
    a->on = true;
    a->gen = m->gen;
}

// Every way out of a capture, in one order: the camera or mic stops, so nothing writes into its buffers; they are
// freed; the ask's last line goes out (its fail, its end, or none when closed); and only then the signal goes off,
// the LED before the dot. The ask becomes the last one run.
static void stop_capture(eye_machine_t *m, int why, eye_actions_t *out)
{
    camera_off(m, out);
    if (m->capture == EYE_LISTENING) push(out, EYE_ACT_MIC_STOP);
    free_ptr(out, m->jpeg);
    free_ptr(out, m->preview);
    m->jpeg = NULL;
    m->preview = NULL;
    m->view.frame = NULL;
    if (m->ask[0]) {
        if (why >= 0) {
            eye_wire_fail(line(out), EYE_JSON_MAX, m->ask, (eye_why_t)why);
        } else if (why == STOP_SENT && m->capture == EYE_LISTENING) {
            char sha[65];
            sha_hex(m, sha);
            eye_wire_sound_end(line(out), EYE_JSON_MAX, m->ask, sha);
        } else if (why == STOP_SENT) {
            eye_wire_frame_end(line(out), EYE_JSON_MAX, m->ask);
        }
        memcpy(m->last, m->ask, sizeof m->last);
        m->ask[0] = 0;
    }
    m->capture = EYE_IDLE;
    m->slice_out = false;
    led(out, EYE_LED_OFF);
    draw(m, out);
}

static void look(eye_machine_t *m, const eye_in_t *in, uint32_t now, eye_actions_t *out)
{
    // A command that arrives twice does its work once: the current ask, or the last one run, is not answered again.
    if (!strcmp(in->ask, m->ask) || !strcmp(in->ask, m->last)) return;
    // The Eye does not queue: while off or capturing it answers, and the host's queue decides the order.
    if (m->off || m->capture != EYE_IDLE) {
        eye_wire_fail(line(out), EYE_JSON_MAX, in->ask, m->off ? EYE_WHY_OFF : EYE_WHY_BUSY);
        return;
    }
    memcpy(m->ask, in->ask, sizeof m->ask);
    // The screen names who is capturing, from its first frame.
    memcpy(m->view.agent, in->agent, sizeof m->view.agent);
    memcpy(m->view.lab, in->lab, sizeof m->view.lab);
    memcpy(m->view.engine, in->engine, sizeof m->view.engine);
    if (!in->listen) {
        start_capture(m, EYE_LOOK_WARMING, now, out);
        return;
    }
    start_capture(m, EYE_LISTENING, now, out);
    m->pcm_bytes = (uint32_t)in->secs * EYE_PCM_BYTES_PER_S;
    m->pcm_got = 0;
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
    m->view.frame = m->preview;
    m->view.frame_rev++;
    if (!look) {
        free_ptr(out, ev->u.frame.jpeg);   // Aim sends nothing
        draw(m, out);
        return;
    }
    m->jpeg = ev->u.frame.jpeg;
    m->jpeg_len = ev->u.frame.jpeg_len;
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
    draw(m, out);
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
    if (m->pcm_got == m->pcm_bytes) stop_capture(m, STOP_SENT, out);
}

// Only a hold changes on and off: no message has a path here. Off during a capture stops it at once.
static void toggle(eye_machine_t *m, eye_actions_t *out)
{
    m->off = !m->off;
    if (m->capture != EYE_IDLE) stop_capture(m, EYE_WHY_OFF, out);
    else draw(m, out);
    push(out, EYE_ACT_SAVE_OFF)->on = m->off;
}

// A press at rest starts Aim, and a press in Aim is Done. Looking and Listening have no stop button: a hold is it.
static void press(eye_machine_t *m, uint32_t now, eye_actions_t *out)
{
    if (m->off) return;
    if (m->capture == EYE_IDLE) {
        start_capture(m, EYE_AIM, now, out);
    } else if (m->capture == EYE_AIM) {
        m->aimed = true;
        stop_capture(m, STOP_QUIET, out);
    }
}

// eye.state on each change. Nothing leaves the Eye during Aim, so what Aim saw goes out when it ends.
static void report(eye_machine_t *m, eye_actions_t *out)
{
    if (m->capture == EYE_AIM) return;
    if (m->told.lens == m->lens && m->told.aimed == m->aimed && m->told.on == !m->off) return;
    m->told.lens = m->lens;
    m->told.aimed = m->aimed;
    m->told.on = !m->off;
    eye_wire_state(line(out), EYE_JSON_MAX, m->lens, m->aimed, !m->off);
}

void eye_machine_init(eye_machine_t *m, bool off, bool host, uint32_t boot, const char *fw, uint32_t now_ms,
                      eye_actions_t *out)
{
    (void)now_ms;
    memset(m, 0, sizeof *m);
    m->off = off;
    m->host = host;
    m->boot = boot;
    m->fw = fw;
    m->told.on = !off;   // lens unknown and not aimed, as the memset left them
    mbedtls_sha256_init(&m->sha);
    out->n = 0;
    draw(m, out);
}

void eye_machine_step(eye_machine_t *m, const eye_event_t *ev, eye_actions_t *out)
{
    const uint32_t now = ev->now_ms;
    out->n = 0;
    switch (ev->kind) {
    case EYE_EV_MSG:
        if (ev->u.msg.kind == EYE_IN_LOOK) look(m, &ev->u.msg, now, out);
        else if (ev->u.msg.kind == EYE_IN_CLOSE && m->ask[0] && !strcmp(ev->u.msg.ask, m->ask))
            stop_capture(m, STOP_QUIET, out);   // a close for any other ask is ignored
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
        else press(m, now, out);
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
        if (m->wheel_down && !m->wheel_held && now - m->wheel_since >= EYE_HOLD_MS) {
            m->wheel_held = true;
            toggle(m, out);
        }
        // The camera's bounds: not ready 5 s after power-on, or no frame 5 s after the sample, fails the look.
        if ((m->capture == EYE_LOOK_WARMING && now - m->since >= EYE_CAM_READY_MS) ||
            (m->capture == EYE_LOOK_SAMPLING && now - m->since >= EYE_CAM_FRAME_MS))
            stop_capture(m, EYE_WHY_FRAME, out);
        break;
    case EYE_EV_DROPPED:
    case EYE_EV_HOST:
        break;   // the session's: they change no capture rule
    }
    report(m, out);
}

const eye_view_t *eye_machine_view(const eye_machine_t *m)
{
    return &m->view;
}

bool eye_machine_sending(const eye_machine_t *m)
{
    return m->slice_out;
}
