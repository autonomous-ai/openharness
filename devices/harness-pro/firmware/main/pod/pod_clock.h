// The wall clock the daemon's `clock` frame sets (pod_model_wall), read as local time. Pure C11: days-from-civil
// arithmetic, no libc time zone; now_ms is passed in.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pod/pod_model.h"   // pod_wall_t

// wday counts from 0 for Sunday, mon from 0 for January.
typedef struct { uint8_t hour, minute, wday, mday, mon; } pod_local_t;

// False while the wall clock is unset. Runs on between frames by now_ms, across the uint32 wrap; past 49.7 days only
// because pod_model_clock has rolled the wall on since.
bool pod_clock_local(const pod_wall_t *, uint32_t now_ms, pod_local_t *);
// The holiday look's window (#5141): 1 to 25 December by the device's local date; false while the wall clock is unset.
bool pod_xmas_on(const pod_wall_t *, uint32_t now_ms);
// "09:05" in 24-hour time; "9:05" in 12-hour time, where hour 0 and 12 read 12. No AM or PM (D20).
void pod_clock_hhmm(const pod_local_t *, bool h24, char out[6]);
// "Wed 9 Dec".
void pod_clock_date(const pod_local_t *, char *out, size_t n);
