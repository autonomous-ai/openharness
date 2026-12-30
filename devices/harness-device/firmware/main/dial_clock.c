#include "dial_clock.h"

#include <stdio.h>

static bool s_set;
static int64_t s_base_ms;   // the local wall clock in ms at the dial's ms 0

void dial_clock_set(uint32_t epoch_s, int offset_min, int64_t now_ms)
{
    s_base_ms = ((int64_t)epoch_s + (int64_t)offset_min * 60) * 1000 - now_ms;
    s_set = true;
}

bool dial_clock_local(int64_t now_ms, dial_date_t *out)
{
    if (!s_set) return false;
    int64_t t = s_base_ms + now_ms;
    if (t < 0) t = 0;   // 1970 west of UTC: no computer's time
    const int64_t days = t / 86400000, minutes = t / 60000;
    out->minutes = (uint32_t)minutes;
    out->hour = (uint8_t)(minutes / 60 % 24);
    out->minute = (uint8_t)(minutes % 60);
    out->wday = (uint8_t)((days + 4) % 7);   // 1970-01-01 was a Thursday
    // civil_from_days (Howard Hinnant), as the Pro's pod_clock.c: eras of 400 years counted from 0000-03-01, so the
    // leap day ends a year.
    const int64_t z = days + 719468, doe = z % 146097;
    const int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100), mp = (5 * doy + 2) / 153;
    out->mday = (uint8_t)(doy - (153 * mp + 2) / 5 + 1);
    out->mon = (uint8_t)(mp < 10 ? mp + 3 : mp - 9);
    return true;
}

void dial_clock_time_text(const dial_date_t *d, char out[6])
{
    snprintf(out, 6, "%02u:%02u", d->hour % 24u, d->minute % 60u);
}

void dial_clock_date_text(const dial_date_t *d, char *out, size_t n)
{
    static const char *const day[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    static const char *const month[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    snprintf(out, n, "%s %u %s", day[d->wday % 7], d->mday, month[(d->mon + 11) % 12]);
}
