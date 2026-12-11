#include "pod/pod_clock.h"

#include <stdio.h>

bool pod_clock_local(const pod_wall_t *w, uint32_t now_ms, pod_local_t *out) {
    if (!w->set) return false;
    // Unsigned difference: right across the uint32 wrap of the device's ms.
    int64_t t = (int64_t)w->epoch_s + (int64_t)((uint32_t)(now_ms - w->at_ms) / 1000u) + (int64_t)w->offset_min * 60;
    int64_t days = t / 86400, secs = t % 86400;
    if (secs < 0) { secs += 86400; days--; }
    out->hour = (uint8_t)(secs / 3600);
    out->minute = (uint8_t)(secs / 60 % 60);
    out->wday = (uint8_t)(((days + 4) % 7 + 7) % 7);   // 1970-01-01 was a Thursday
    // civil_from_days (Howard Hinnant): eras of 400 years counted from 0000-03-01, so the leap day ends a year.
    int64_t z = days + 719468;
    int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    int64_t doe = z - era * 146097;
    int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    int64_t mp = (5 * doy + 2) / 153;
    out->mday = (uint8_t)(doy - (153 * mp + 2) / 5 + 1);
    out->mon = (uint8_t)(mp < 10 ? mp + 2 : mp - 10);
    return true;
}

bool pod_xmas_on(const pod_wall_t *w, uint32_t now_ms) {
    pod_local_t l;
    return pod_clock_local(w, now_ms, &l) && l.mon == 11 && l.mday <= 25;
}

void pod_clock_hhmm(const pod_local_t *l, bool h24, char out[6]) {
    unsigned h = l->hour % 24u, m = l->minute % 60u;
    if (h24) snprintf(out, 6, "%02u:%02u", h, m);
    else snprintf(out, 6, "%u:%02u", h % 12u ? h % 12u : 12u, m);
}

void pod_clock_date(const pod_local_t *l, char *out, size_t n) {
    static const char wd[7][4] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    static const char mo[12][4] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    snprintf(out, n, "%s %u %s", wd[l->wday % 7u], (unsigned)l->mday, mo[l->mon % 12u]);
}
