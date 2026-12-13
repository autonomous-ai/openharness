#include "dial_clock.h"

#include <stdatomic.h>
#ifdef ESP_PLATFORM
#include "esp_timer.h"
#endif

// The local wall clock in ms at the dial's ms 0, or UNSET. One value, so the renderer never reads a frame's epoch with
// the previous frame's offset or time of arrival. 64-bit atomics are not lock-free on the S3; ESP-IDF emulates them
// under a short critical section (newlib's stdatomic.c), which a frame every ten minutes and a read a draw can afford.
#define UNSET INT64_MIN
static _Atomic int64_t s_base_ms = UNSET;

void dial_clock_set(uint32_t epoch_s, int offset_min, int64_t now_ms)
{
    atomic_store(&s_base_ms, ((int64_t)epoch_s + (int64_t)offset_min * 60) * 1000 - now_ms);
}

bool dial_clock_local(int64_t now_ms, dial_date_t *out)
{
    const int64_t base = atomic_load(&s_base_ms);
    if (base == UNSET) return false;
    int64_t t = base + now_ms, secs = t / 1000;
    if (t % 1000 < 0) secs--;   // floored: a time before 1970 still ends its second where it should
    int64_t days = secs / 86400, sod = secs % 86400;
    if (sod < 0) { sod += 86400; days--; }
    out->hour = (uint8_t)(sod / 3600);
    out->minute = (uint8_t)(sod / 60 % 60);
    // civil_from_days (Howard Hinnant), as the Pro's pod_clock.c: eras of 400 years counted from 0000-03-01, so the
    // leap day ends a year.
    int64_t z = days + 719468;
    int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    int64_t doe = z - era * 146097;
    int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    int64_t mp = (5 * doy + 2) / 153;
    out->mday = (uint8_t)(doy - (153 * mp + 2) / 5 + 1);
    out->mon = (uint8_t)(mp < 10 ? mp + 3 : mp - 9);
    out->year = (int)(yoe + era * 400 + (out->mon <= 2));
    return true;
}

bool dial_clock_xmas_season(int64_t now_ms)
{
    dial_date_t d;
    return dial_clock_local(now_ms, &d) && d.mon == 12 && d.mday <= 25;
}

#ifdef ESP_PLATFORM
int64_t dial_clock_now_ms(void)
{
    return esp_timer_get_time() / 1000;
}
#else
static int64_t s_test_now_ms;
void dial_clock_test_now(int64_t now_ms) { s_test_now_ms = now_ms; }
int64_t dial_clock_now_ms(void) { return s_test_now_ms; }
#endif
