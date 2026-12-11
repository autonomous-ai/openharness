#pragma once
// The Eye's state and rules: events in, actions out. Every PM term is a rule here, checked on the host by the order of
// the actions (test/test_eye_machine.c). Pure: no hardware, no allocation, no clock but the events' own.
#include <stdbool.h>
#include <stdint.h>

#include "core/eye_lens.h"
#include "core/eye_view.h"
#include "core/eye_wire.h"
#include "hello_pace.h"
#include "mbedtls/sha256.h"

enum { EYE_TICK_MS = 50, EYE_HOLD_MS = 3000, EYE_AIMED_MS = 2000, EYE_SENT_MS = 2000, EYE_PASS_LED_MS = 3000,
       EYE_SILENCE_MS = 20000, EYE_CAM_READY_MS = 5000, EYE_CAM_FRAME_MS = 5000, EYE_SHUTTER_MS = 300,
       EYE_UNKNOWN_LOG_MS = 10000, EYE_JPEG_MAX = 256 * 1024, EYE_SLICE = 8192, EYE_PCM_BYTES_PER_S = 32000,
       EYE_LOG_MAX = 200 };

typedef enum { EYE_LED_OFF, EYE_LED_RED, EYE_LED_GREEN } eye_led_t;

typedef enum { EYE_EV_MSG, EYE_EV_DROPPED, EYE_EV_WHEEL_DOWN, EYE_EV_WHEEL_UP, EYE_EV_HOST, EYE_EV_CAM_READY,
               EYE_EV_FRAME, EYE_EV_CAM_FAIL, EYE_EV_PCM, EYE_EV_MIC_FAIL, EYE_EV_SENT, EYE_EV_TICK } eye_ev_kind_t;

typedef struct {
    eye_ev_kind_t kind;
    uint32_t now_ms;
    uint32_t gen;                 // CAM_READY, FRAME, CAM_FAIL, PCM, MIC_FAIL: the capture they belong to
    union {
        eye_in_t msg;             // MSG
        bool present;             // HOST (VBUS)
        struct { uint8_t *jpeg; uint32_t jpeg_len; uint16_t w, h; uint16_t *preview; eye_seen_t seen;
                 uint8_t luma, spread; uint16_t encode_ms; } frame;
        // FRAME: both already turned 180°. jpeg is NULL (and encode_ms 0) during Aim, and in a look whose frame is
        // not CLEAR (it is not encoded). encode_ms: the full decode, the turn and the encode. luma and spread: the
        // measures seen was judged on (eye_lens_judge). Ownership of both buffers passes to the machine.
        struct { const uint8_t *data; uint32_t len; uint8_t level; } pcm;   // PCM: into the MIC_START buffer
    } u;
} eye_event_t;

typedef enum { EYE_ACT_LED, EYE_ACT_DRAW, EYE_ACT_CAM_POWER, EYE_ACT_CAM_LOOK, EYE_ACT_CAM_LIVE, EYE_ACT_CAM_STOP,
               EYE_ACT_MIC_START, EYE_ACT_MIC_STOP, EYE_ACT_SEND_JSON, EYE_ACT_SEND_IMG, EYE_ACT_SEND_PCM,
               EYE_ACT_LOG, EYE_ACT_SAVE_OFF, EYE_ACT_FREE } eye_act_kind_t;

typedef struct {
    eye_act_kind_t kind;
    eye_led_t led;                  // LED
    bool on;                        // CAM_POWER, SAVE_OFF (true = off is saved)
    bool signal;                    // DRAW: eye_view_signal() of the view drawn (for the order tests)
    uint32_t gen, bytes;            // gen: CAM_POWER on, CAM_LOOK, CAM_LIVE, MIC_START, for their events to carry
                                    // back; bytes: MIC_START (the buffer the executor allocates)
    const uint8_t *data; uint32_t len;   // SEND_IMG, SEND_PCM
    void *ptr;                      // FREE
    char text[EYE_JSON_MAX];        // SEND_JSON (a JSON line), LOG (a log line)
} eye_action_t;

#define EYE_ACTIONS_MAX 12
// About 4 KB: callers keep it in static storage, never on a stack (run.sh caps frames at 2 KB).
typedef struct { uint8_t n; eye_action_t a[EYE_ACTIONS_MAX]; } eye_actions_t;

// The executor's contract (the app keeps it):
// - Actions run in order, each done before the next.
// - CAM_STOP and MIC_STOP return only when that task writes and posts no more.
// - CAM_POWER on powers the Himax for the capture `gen`, and its EV_CAM_READY or EV_CAM_FAIL carries that gen.
// - MIC_START allocates `bytes` in PSRAM and records into it. MIC_STOP frees that buffer once the mic has stopped: a
//   listen can end before its first chunk, so its owner frees it, not the machine.
// - FREE frees a buffer the camera handed over in EV_FRAME.
// - After a batch that held SEND_IMG, the loop steps EV_SENT itself.
// - LED leaving red returns only once every byte sent before it has left the wire: the ask's data is out before the
//   signal goes off.

typedef enum { EYE_IDLE, EYE_AIM, EYE_LOOK_WARMING, EYE_LOOK_SAMPLING, EYE_LOOK_SENDING, EYE_LISTENING } eye_capture_t;

// Fixed size, no allocation: callers keep it in static storage. Its fields are the machine's own.
typedef struct eye_machine {
    eye_view_t view;                // what the screen shows, by the priority rule
    eye_view_t drawn;               // what the last DRAW showed: an unchanged screen is not drawn again
    bool off, aimed, host, session;
    eye_lens_t lens;
    struct { eye_lens_t lens; bool aimed, on; } told;   // what eye.state last said; at boot, the state it starts in
    uint32_t boot;
    const char *fw;
    uint32_t now;                   // the time of the event being stepped
    hello_pace_t pace;
    int64_t clock_us;               // hello_pace's clock, summed from the ticks, so it runs past uint32 ms (49 days)
    uint32_t clock_ms;
    uint32_t heard;                 // the last host frame, read or dropped: 20 s past it the session ends
    uint32_t unknown, unknown_at;   // host frames dropped, and when their count last went out
    eye_led_t led;                  // the LED as last set
    bool pass;                      // a ✓ show's green LED runs from pass_at
    uint32_t pass_at;
    eye_screen_t result;            // the last result (EYE_SCR_READY: none) and when it came
    uint32_t result_at;
    uint16_t *sent_frame;           // the Sent screen's frame, the look's preview, freed when the result goes
    char agent[EYE_NAME_MAX], lab[EYE_NAME_MAX], engine[EYE_NAME_MAX];   // the asker
    char next[EYE_NAME_MAX];        // the pill's agent
    struct { char agent[EYE_NAME_MAX], text[EYE_TEXT_BYTES]; eye_ring_t ring; } verdict;
    uint8_t level[EYE_WAVE_BARS];   // a listen's last chunk levels, oldest first
    uint32_t started, shot;         // a capture's start; a look's frame
    uint16_t encode_ms;             // the look's frame's own
    uint8_t luma, spread;           // the look's frame's lens measures
    bool wheel_down, wheel_held;    // held: this press already toggled on or off, so its release is no press
    uint32_t wheel_since;
    eye_capture_t capture;
    uint32_t gen;                   // bumped by each capture; its camera and mic events carry it back
    uint32_t since;                 // a look's wait on the camera: from power-on, then from the sample
    bool cam;                       // the Himax is powered
    bool slice_out;                 // a SEND_IMG awaits its EV_SENT
    char ask[EYE_ASK_LEN + 1];      // the current ask; "" at rest and in Aim
    char last[EYE_ASK_LEN + 1];     // the last ask run, so a repeat of it is dropped
    uint8_t *jpeg;
    uint32_t jpeg_len, jpeg_sent;
    uint16_t *preview;
    uint32_t pcm_bytes, pcm_got;
    mbedtls_sha256_context sha;     // a look's JPEG at its frame; a listen's sound as it streams
} eye_machine_t;

void eye_machine_init(eye_machine_t *m, bool off, bool host, uint32_t boot, const char *fw, uint32_t now_ms,
                      eye_actions_t *out);
void eye_machine_step(eye_machine_t *m, const eye_event_t *ev, eye_actions_t *out);
const eye_view_t *eye_machine_view(const eye_machine_t *m);
bool eye_machine_sending(const eye_machine_t *m);   // a frame slice is out: the loop owes it an EV_SENT
