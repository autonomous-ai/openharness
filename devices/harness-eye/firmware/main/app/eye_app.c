// The app's tasks. The machine task alone holds the machine and runs its actions in order (the executor's contract in
// core/eye_machine.h); every other task only posts events to its queue. One clock for every event's now_ms:
// esp_timer's, in ms, as the link, the camera and the mic stamp theirs.
#include "app/eye_app.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>

#include "board/eye_board.h"
#include "cable_frame.h"
#include "camera/eye_camera.h"
#include "core/eye_machine.h"
#include "core/eye_wheel.h"
#include "esp_app_desc.h"
#include "esp_attr.h"
#include "esp_err.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "link/eye_link.h"
#include "mic/eye_mic.h"
#include "pro_frame.h"
#include "screens/eye_screens.h"
#include "store/eye_store.h"

static const char *TAG = "eye";

enum {
    QUEUE_LEN = 16,
    // Slots host frames never take. The machine waits on the camera and the mic at a stop, and their posts wait for
    // room, so a host flooding frames must never hold the last slot one of them needs. Host frames hold at most the
    // other 8; the tick (at most one), the wheel and VBUS (a person's pace) and the capture tasks (the camera at most
    // one event in flight past a stop, the mic one 128 ms chunk) share these.
    HOST_RESERVE = 8,
    // The machine task draws too, and the deepest draw takes about 5.7 KB (the Pro's ht_pro_width measures in a 4 KB
    // buffer), beside a step's frames (each under run.sh's 2 KB cap) and a log line's vsnprintf.
    MACHINE_STACK = 12288,
    MACHINE_PRIO = 5,
    // The wheel and VBUS poll: a cached expander read (its INT marks it stale) and at most two posts.
    POLL_STACK = 4096,
    POLL_PRIO = 4,
    POLL_MS = 20,
    FULL_LOG_MS = 10000,   // `eye queue full` at most this often, so a flood costs the log budget one line per 10 s
    LED_LEVEL = 64,
};

static StaticQueue_t s_queue_store;
static EXT_RAM_BSS_ATTR uint8_t s_queue_buf[QUEUE_LEN * sizeof(eye_event_t)];
static QueueHandle_t s_queue;
static uint32_t s_init_ms;   // the machine's init time: every event is stamped after it
static bool s_off, s_host;   // what the machine starts with; the poll starts from the same VBUS

// A tick carries only the time, so a second one queued behind the first says nothing new. At most one waits, so ticks
// never crowd out the events that carry a buffer or a press.
static atomic_bool s_tick_queued;

// The machine task's own.
static eye_machine_t s_m;
static EXT_RAM_BSS_ATTR eye_actions_t s_acts;
static eye_event_t s_ev;
static EXT_RAM_BSS_ATTR ht_scene_t s_scene[2];   // the one on the glass and the next, swapped at each draw
static int s_on_glass = -1;                      // none yet: the first draw pushes the whole glass
static bool s_red;                               // the LED is red

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

// Build the machine's view as it is after the step, then push the rows that differ from the glass. Every DRAW in a batch
// draws that one view, as test_eye_machine.c's executor does: it checks at each DRAW that this view carries the
// action's signal and that its frame is not yet freed. The scene is drawn before the next is built, as the shutter's
// one buffer needs (eye_screens.h).
static void draw(uint32_t now)
{
    const int next = s_on_glass == 0 ? 1 : 0;
    eye_screens_build(&s_scene[next], eye_machine_view(&s_m), now);
    pro_frame_present(s_on_glass < 0 ? NULL : &s_scene[s_on_glass], &s_scene[next], NULL);
    s_on_glass = next;
}

// The actions of the last step, in order, each done before the next.
static void execute(uint32_t now)
{
    for (int i = 0; i < s_acts.n; i++) {
        const eye_action_t *a = &s_acts.a[i];
        switch (a->kind) {
        case EYE_ACT_LED:
            // eye_link_send returns once its bytes are in the UART's buffer, so a capture's last slice and end line
            // may still be leaving. The LED leaves red before the dot on every way out of a capture, so the wire is
            // drained here, once per capture, never per slice.
            if (s_red && a->led != EYE_LED_RED) eye_link_drain();
            s_red = a->led == EYE_LED_RED;
            eye_board_led(a->led == EYE_LED_RED ? LED_LEVEL : 0, a->led == EYE_LED_GREEN ? LED_LEVEL : 0, 0);
            break;
        case EYE_ACT_DRAW:
            draw(now);
            break;
        case EYE_ACT_CAM_POWER:
            eye_camera_power(a->on, a->gen);
            break;
        case EYE_ACT_CAM_LOOK:
            eye_camera_look(a->gen);
            break;
        case EYE_ACT_CAM_LIVE:
            eye_camera_live(a->gen);
            break;
        case EYE_ACT_CAM_STOP:
            eye_camera_stop();
            break;
        case EYE_ACT_MIC_START:
            // The mic owns the buffer from here and frees it at its stop; a NULL one fails the listen there.
            eye_mic_start(a->gen, heap_caps_malloc(a->bytes, MALLOC_CAP_SPIRAM), a->bytes);
            break;
        case EYE_ACT_MIC_STOP:
            eye_mic_stop();
            break;
        case EYE_ACT_SEND_JSON:
            eye_link_send(CABLE_TYPE_JSON, (const uint8_t *)a->text, strlen(a->text));
            break;
        case EYE_ACT_SEND_IMG:
            eye_link_send(CABLE_TYPE_IMG, a->data, a->len);
            break;
        case EYE_ACT_SEND_PCM:
            eye_link_send(CABLE_TYPE_PCM, a->data, a->len);
            break;
        case EYE_ACT_LOG:
            eye_link_log(a->text);
            break;
        case EYE_ACT_SAVE_OFF:
            eye_store_save_off(a->on);
            break;
        case EYE_ACT_FREE:   // a camera buffer (EV_FRAME's); the mic's goes at its stop
            heap_caps_free(a->ptr);
            break;
        }
    }
}

static void step(const eye_event_t *ev)
{
    // Live mode samples the next frame only once this one is taken, whatever the machine makes of it (a late frame
    // too, or the camera would wait for ever).
    if (ev->kind == EYE_EV_FRAME) eye_camera_frame_taken();
    if (ev->kind == EYE_EV_TICK) atomic_store(&s_tick_queued, false);
    eye_machine_step(&s_m, ev, &s_acts);
    execute(ev->now_ms);
}

static void machine_task(void *arg)
{
    (void)arg;
    // A step that hangs (a wedged send, a stop past its bound) panics into a reboot instead of a frozen Eye; the tick
    // wakes the loop every 50 ms, so a healthy one is never near the watchdog's 10 s.
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    eye_machine_init(&s_m, s_off, s_host, esp_random(), esp_app_get_description()->version, s_init_ms, &s_acts);
    execute(s_init_ms);
    for (;;) {
        ESP_ERROR_CHECK(esp_task_wdt_reset());
        if (!eye_machine_sending(&s_m)) {
            xQueueReceive(s_queue, &s_ev, portMAX_DELAY);
            step(&s_ev);
            continue;
        }
        // A slice is out, and eye_link_send returned once it was in the UART's ring: one queued event, if any, then
        // the next slice. EV_SENT is never queued, so a full queue cannot lose it and stall the send, and an off or a
        // close is seen between two slices (and ends the send, so no EV_SENT is owed).
        if (xQueueReceive(s_queue, &s_ev, 0) == pdTRUE) step(&s_ev);
        if (eye_machine_sending(&s_m)) {
            s_ev = (eye_event_t){.kind = EYE_EV_SENT, .now_ms = now_ms()};
            step(&s_ev);
        }
    }
}

static void poll_task(void *arg)
{
    (void)arg;
    eye_wheel_t wheel = {0};
    bool vbus = s_host;
    eye_event_t ev;
    TickType_t last = xTaskGetTickCount();
    for (;;) {
        vTaskDelayUntil(&last, pdMS_TO_TICKS(POLL_MS));
        const int e = eye_wheel_sample(&wheel, eye_board_wheel_down());
        if (e) {
            ev = (eye_event_t){.kind = e > 0 ? EYE_EV_WHEEL_DOWN : EYE_EV_WHEEL_UP, .now_ms = now_ms()};
            eye_app_post(&ev);
        }
        const bool v = eye_board_vbus();
        if (v != vbus) {
            vbus = v;
            ev = (eye_event_t){.kind = EYE_EV_HOST, .now_ms = now_ms(), .u.present = v};
            eye_app_post(&ev);
        }
    }
}

static void on_tick(void *arg)
{
    (void)arg;
    static eye_event_t tick = {.kind = EYE_EV_TICK};   // the timer task's own, off its small stack
    if (atomic_exchange(&s_tick_queued, true)) return;
    tick.now_ms = now_ms();
    // Never waits: the machine counts time from each event's own now_ms, so a tick dropped on a full queue is no loss.
    if (xQueueSend(s_queue, &tick, 0) != pdTRUE) atomic_store(&s_tick_queued, false);
}

void eye_app_init(void)
{
    s_init_ms = now_ms();
    s_queue = xQueueCreateStatic(QUEUE_LEN, sizeof(eye_event_t), s_queue_buf, &s_queue_store);
}

void eye_app_post_host(const eye_event_t *ev)
{
    static uint32_t dropped, logged_at;   // the reader task's own
    // Never waits. Only this task posts host frames, and only while fewer than QUEUE_LEN - HOST_RESERVE slots are
    // taken, so host frames never hold more than that many, whatever the other tasks post meanwhile.
    if (uxQueueSpacesAvailable(s_queue) > HOST_RESERVE && xQueueSend(s_queue, ev, 0) == pdTRUE) return;
    const uint32_t now = now_ms();
    if (dropped++ == 0 || now - logged_at >= FULL_LOG_MS) {
        logged_at = now;
        ESP_LOGW(TAG, "eye queue full n=%" PRIu32, dropped);
    }
}

void eye_app_post(const eye_event_t *ev)
{
    xQueueSend(s_queue, ev, portMAX_DELAY);
}

void eye_app_start(bool off)
{
    static StaticTask_t machine_tcb, poll_tcb;
    static StackType_t machine_stack[MACHINE_STACK], poll_stack[POLL_STACK];
    s_off = off;
    s_host = eye_board_vbus();
    xTaskCreateStatic(machine_task, "eye_machine", MACHINE_STACK, NULL, MACHINE_PRIO, machine_stack, &machine_tcb);
    xTaskCreateStatic(poll_task, "eye_poll", POLL_STACK, NULL, POLL_PRIO, poll_stack, &poll_tcb);
    static const esp_timer_create_args_t tick_args = {.callback = on_tick, .name = "eye_tick"};
    esp_timer_handle_t tick;
    // Fixed arguments: a failure is a build with no clock, which nothing after it could run without.
    ESP_ERROR_CHECK(esp_timer_create(&tick_args, &tick));
    ESP_ERROR_CHECK(esp_timer_start_periodic(tick, EYE_TICK_MS * 1000));
}
