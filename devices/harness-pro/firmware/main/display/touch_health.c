#include "touch_health.h"

#include <stdatomic.h>

#include "esp_log.h"

static const char *TAG = "touch";

// Read by the render task for the `alive` line.
static atomic_uint s_reads, s_timeouts, s_read_max_ms;
static atomic_bool s_stuck;
// The touch task's alone: the failed reads in a row, and when the first of them ended.
static uint32_t s_streak, s_first_fail_ms;
// The touch loop's last pass, 0 before its first; and the watcher's: the pass it told silent, 0 when none.
static atomic_uint s_pass_ms;
static uint32_t s_silent_since_ms;

void touch_health_read(esp_err_t err, uint32_t took_ms, uint32_t now_ms)
{
    atomic_fetch_add(&s_reads, 1);
    if (took_ms > atomic_load(&s_read_max_ms)) atomic_store(&s_read_max_ms, took_ms);
    if (err == ESP_OK) {
        if (atomic_load(&s_stuck)) {
            ESP_LOGI(TAG, "i2c back · %lu failed reads over %lu ms", (unsigned long)s_streak,
                     (unsigned long)(now_ms - s_first_fail_ms));
            atomic_store(&s_stuck, false);
        }
        s_streak = 0;
        return;
    }
    if (err == ESP_ERR_TIMEOUT) atomic_fetch_add(&s_timeouts, 1);
    if (s_streak++ == 0) s_first_fail_ms = now_ms;
    if (s_streak == TOUCH_STUCK_AFTER) {
        ESP_LOGW(TAG, "i2c stuck · %s · %lu failed reads", esp_err_to_name(err), (unsigned long)s_streak);
        atomic_store(&s_stuck, true);
    }
}

void touch_health_pass(uint32_t now_ms)
{
    atomic_store(&s_pass_ms, now_ms ? now_ms : 1);
}

void touch_health_watch(uint32_t now_ms)
{
    const uint32_t pass = atomic_load(&s_pass_ms);
    if (!pass) return;
    if (s_silent_since_ms) {
        if (pass == s_silent_since_ms) return;
        ESP_LOGI(TAG, "task back · silent %lu ms", (unsigned long)(pass - s_silent_since_ms));
        s_silent_since_ms = 0;
        return;
    }
    if (now_ms - pass <= TOUCH_SILENT_MS) return;
    ESP_LOGW(TAG, "task silent · %lu ms", (unsigned long)(now_ms - pass));
    s_silent_since_ms = pass;
}

void touch_health_stats(touch_health_stats_t *out)
{
    out->reads = atomic_load(&s_reads);
    out->timeouts = atomic_load(&s_timeouts);
    out->read_max_ms = atomic_load(&s_read_max_ms);
    out->stuck = atomic_load(&s_stuck);
}

int64_t touch_health_reopen_us(bool reopened) { return reopened ? TOUCH_RETRY_US : TOUCH_REOPEN_US; }
