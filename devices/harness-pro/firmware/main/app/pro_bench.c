// The beep bench (#4851): its screen and taps (pure, host-tested by test/test_pro_bench.c) and, on the device, the task
// that loops the beep. Compiled only in the bench build (main/CMakeLists.txt, PRO_BEEP_BENCH).
#include "app/pro_bench.h"

#include "pro_canvas.h"

#define BUTTON_X 80
#define BUTTON_W 560
#define BUTTON_H 170
#define PLAY_Y 170
#define STOP_Y 380
#define BUTTON_RADIUS 28
#define TITLE_Y 70
#define STATUS_Y 600

ht_rect_t pro_bench_button_rect(pro_bench_button_t button)
{
    switch (button) {
    case PRO_BENCH_PLAY: return (ht_rect_t){BUTTON_X, PLAY_Y, BUTTON_W, BUTTON_H};
    case PRO_BENCH_STOP: return (ht_rect_t){BUTTON_X, STOP_Y, BUTTON_W, BUTTON_H};
    case PRO_BENCH_NONE: break;
    }
    return (ht_rect_t){0, 0, 0, 0};
}

static bool inside(ht_rect_t r, int x, int y) { return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h; }

pro_bench_button_t pro_bench_hit(int x, int y)
{
    if (inside(pro_bench_button_rect(PRO_BENCH_PLAY), x, y)) return PRO_BENCH_PLAY;
    if (inside(pro_bench_button_rect(PRO_BENCH_STOP), x, y)) return PRO_BENCH_STOP;
    return PRO_BENCH_NONE;
}

pro_bench_action_t pro_bench_touch(pro_bench_t *b, bool down, int x, int y)
{
    if (down) {
        if (!b->held) b->pressed = pro_bench_hit(x, y);
        b->held = true;
        return PRO_BENCH_KEEP;
    }
    const bool was_held = b->held;
    const pro_bench_button_t pressed = b->pressed;
    b->held = false;
    b->pressed = PRO_BENCH_NONE;
    if (!was_held || pressed == PRO_BENCH_NONE || pro_bench_hit(x, y) != pressed) return PRO_BENCH_KEEP;
    if (pressed == PRO_BENCH_PLAY && !b->running) {
        b->running = true;
        return PRO_BENCH_START;
    }
    if (pressed == PRO_BENCH_STOP && b->running) {
        b->running = false;
        return PRO_BENCH_HALT;
    }
    return PRO_BENCH_KEEP;
}

static void centred(ht_scene_t *scene, int y, const ht_pro_font_t *font, uint16_t ink, const char *text)
{
    const int w = ht_pro_width(font, text);
    ht_pro_text(scene, (HT_WIDTH - w) / 2, y, w, font, ink, text);
}

// Pets faces, which carry every letter: ht_pro_32/42/56 bake only Pod's few big marks (scripts/gen_fonts.py SPARSE).
static void button(ht_scene_t *scene, pro_bench_button_t which, unsigned rgb, const char *label)
{
    const ht_rect_t r = pro_bench_button_rect(which);
    ht_pro_rect_aa(scene, r.x, r.y, r.w, r.h, BUTTON_RADIUS, ht_rgb(rgb));
    const int w = ht_pro_width(&ph_sb_48, label);
    ht_pro_text(scene, r.x + (r.w - w) / 2, r.y + (r.h - ph_sb_48.height) / 2, w, &ph_sb_48, ht_rgb(0xffffff), label);
}

void pro_bench_draw(const pro_bench_t *b, ht_scene_t *scene)
{
    centred(scene, TITLE_Y, &ph_sb_34, ht_rgb(0xffffff), "Beep bench");
    button(scene, PRO_BENCH_PLAY, b->running ? 0x1b5e20 : 0x2e7d32, "Play");
    button(scene, PRO_BENCH_STOP, 0xc62828, "Stop");
    centred(scene, STATUS_Y, &ph_rg_28, ht_rgb(0xbbbbbb), b->running ? PRO_BENCH_RUNNING_TEXT : PRO_BENCH_STOPPED_TEXT);
}

#ifdef ESP_PLATFORM
// ---- the device half: the loop -----------------------------------------------------------------------------------

#include <stdatomic.h>

#include "audio/audio_capture.h"
#include "board/power.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sys/fw_update.h"
#include "task_stacks.h"

static const char *TAG = "bench";

#define BENCH_GAP_MS 1000   // between two beeps
// The beep task's path (codec open, writes, close) plus a flushed log line and a crumb per step and the AXP2101 report,
// with room to spare: a stack overflow resets the board and would pass for the hang this bench is after.
#define STACK_BENCH (STACK_BEEP + 2048)

static atomic_bool s_run;
static TaskHandle_t s_task;   // created by the first Play; pro_bench_apply's only caller is the touch task

// Waits for Play, then beeps every second until Stop. A Stop lands between two beeps: the beep in progress always ends
// with the amplifier off and the codec closed (audio_bench_beep), never mid-step.
static void bench_task(void *arg)
{
    (void)arg;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        if (!atomic_load(&s_run)) continue;
        ESP_LOGI(TAG, "bench: start");
        power_report_now();   // the AXP2101's power line before the first step
        while (atomic_load(&s_run)) {
            // Quiet while an image is written, as the product's chime is: Stop is under the update screen then, and a
            // hang would cost the transfer. A failed update brings the bench screen, and the beeps, back.
            if (!fw_update_active()) audio_bench_beep();
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(BENCH_GAP_MS));   // a Stop wakes it at once
        }
        ESP_LOGI(TAG, "bench: stopped, stack %u B free", (unsigned)uxTaskGetStackHighWaterMark(NULL));
        power_report_now();
    }
}

void pro_bench_apply(pro_bench_action_t action)
{
    if (action == PRO_BENCH_KEEP) return;
    atomic_store(&s_run, action == PRO_BENCH_START);
    if (!s_task && xTaskCreate(bench_task, "bench", STACK_BENCH, NULL, 5, &s_task) != pdPASS) {
        s_task = NULL;
        ESP_LOGE(TAG, "bench: task allocation failed");
        return;
    }
    xTaskNotifyGive(s_task);
}
#endif
