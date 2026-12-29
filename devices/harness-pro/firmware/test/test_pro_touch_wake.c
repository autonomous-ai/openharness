// The touch task's turn (app/pro_touch.c, #5491): it reads the GT911 when its INT says there is a report, and a slow
// safety poll still reads it when the INT is lost. A fake clock, a fake controller that reports every 10 ms while a
// finger is down (and once at the lift), and a fake wait that wakes at the next report only while the INT works.
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "cable/cable_link.h"
#include "display/touch_health.h"

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static int64_t s_now_us;
static uint32_t s_land_ms, s_lift_ms;   // the finger is down in [land, lift)
static uint32_t s_fail_from_ms, s_fail_to_ms;   // reads fail in [from, to)
static bool s_int_works;
static uint32_t s_wait_max_idle, s_wait_max_held, s_wait_max_fail, s_waits, s_failed;
static int32_t s_down_at = -1, s_up_at = -1;   // when pro_app_touch saw the finger land and lift

static uint32_t now_ms(void) { return (uint32_t)(s_now_us / 1000); }
static bool finger(uint32_t ms) { return ms >= s_land_ms && ms < s_lift_ms; }

int64_t esp_timer_get_time(void) { return s_now_us; }
const char *esp_err_to_name(esp_err_t code) { (void)code; return "ESP_FAIL"; }
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o,
                                   int core)
{
    (void)f; (void)n; (void)s; (void)a; (void)p; (void)o; (void)core;
    return pdPASS;
}

static bool failing(uint32_t ms) { return ms >= s_fail_from_ms && ms < s_fail_to_ms; }

pro_touch_sample_t pro_touch_poll(int *x, int *y)
{
    if (failing(now_ms())) {
        s_failed++;
        return PRO_TOUCH_ERROR;
    }
    if (!finger(now_ms())) return PRO_TOUCH_NONE;
    *x = 100;
    *y = 200;
    return PRO_TOUCH_ONE;
}

// The controller's next report after `from`: the landing, every 10 ms while down, and the lift.
static uint32_t next_report(uint32_t from)
{
    if (from < s_land_ms) return s_land_ms;
    if (from < s_lift_ms) {
        const uint32_t next = s_land_ms + ((from - s_land_ms) / 10 + 1) * 10;
        return next < s_lift_ms ? next : s_lift_ms;
    }
    return UINT32_MAX;
}

bool pro_touch_wait(uint32_t timeout_ms)
{
    s_waits++;
    uint32_t *max = failing(now_ms()) ? &s_wait_max_fail : finger(now_ms()) ? &s_wait_max_held : &s_wait_max_idle;
    if (timeout_ms > *max) *max = timeout_ms;
    const uint32_t report = next_report(now_ms());
    if (s_int_works && report != UINT32_MAX && report - now_ms() <= timeout_ms) {
        s_now_us = (int64_t)report * 1000;
        return true;
    }
    s_now_us += (int64_t)timeout_ms * 1000;
    return false;
}

bool pro_app_touch(bool down, int x, int y)
{
    (void)x;
    (void)y;
    if (down && s_down_at < 0) s_down_at = (int32_t)now_ms();
    if (!down && s_down_at >= 0 && s_up_at < 0) s_up_at = (int32_t)now_ms();
    return true;
}
void pro_app_touch_cancel(void) {}
bool pro_app_asleep(void) { return false; }
void pro_app_wake(pro_wake_t why) { (void)why; }
void pro_app_bump_activity(void) {}
void cable_link_sender(cable_sender_t who) { (void)who; }

// Reads per second while a finger was down, over the last run (touch_health's held counters).
static uint32_t s_held_rate;

// Turn the task from `from_ms` until `until_ms`, with the finger down in [land, lift).
static void run(bool int_works, uint32_t from_ms, uint32_t land_ms, uint32_t lift_ms, uint32_t until_ms)
{
    pro_touch_t t = {0};
    s_now_us = (int64_t)from_ms * 1000;
    s_land_ms = land_ms;
    s_lift_ms = lift_ms;
    s_int_works = int_works;
    s_wait_max_idle = s_wait_max_held = s_wait_max_fail = s_waits = s_failed = 0;
    s_down_at = s_up_at = -1;
    touch_health_stats_t before, after;
    touch_health_stats(&before);
    while (now_ms() < until_ms) pro_touch_step(&t);
    touch_health_stats(&after);
    const uint32_t n = after.held_n - before.held_n, us = after.held_sum_us - before.held_sum_us;
    s_held_rate = us ? (uint32_t)((uint64_t)n * 1000000u / us) : 0;
}

int main(void)
{
    // The INT lost the whole time: the safety poll still reads the landing within TOUCH_SAFETY_MS, and the held poll
    // the lift within TOUCH_HELD_MS.
    run(false, 0, 1003, 1500, 3000);
    assert(s_down_at >= 1003 && s_down_at <= 1003 + TOUCH_SAFETY_MS);
    assert(s_up_at >= 1500 && s_up_at <= 1500 + TOUCH_HELD_MS);
    assert(s_wait_max_idle == TOUCH_SAFETY_MS && s_wait_max_held == TOUCH_HELD_MS);
    assert(s_held_rate == 1000 / TOUCH_HELD_MS);   // held reads at the safety poll's pace, the INT lost
    // Idle, it turns only every TOUCH_SAFETY_MS: about 3000 / 200 waits, plus the held ones.
    assert(s_waits <= 3000 / TOUCH_SAFETY_MS + 500 / TOUCH_HELD_MS + 2);

    // The INT working: the landing and the lift are read when the controller reports them.
    run(true, 5000, 6003, 6400, 8000);
    assert(s_down_at == 6003);
    assert(s_up_at == 6400);
    // Held, every report is read as the INT brings it (every 10 ms), not at the 20 ms safety poll: drags keep
    // their rate.
    assert(s_held_rate >= 99 && s_held_rate <= 101);
    assert(s_wait_max_idle == TOUCH_SAFETY_MS && s_wait_max_held <= TOUCH_HELD_MS);

    // Failed reads are retried at the held cadence, not the idle one: a stuck bus is told after TOUCH_STUCK_AFTER
    // of them in about TOUCH_STUCK_AFTER * TOUCH_HELD_MS, as before the INT.
    s_fail_from_ms = 10000;
    s_fail_to_ms = 10000 + 8 * TOUCH_HELD_MS;
    run(false, 10000, 20000, 20000, 10500);
    assert(s_wait_max_fail == TOUCH_HELD_MS && s_failed == 8);

    printf("test_pro_touch_wake: ok\n");
    return 0;
}
