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
// The rest screen's lines (#5465): "09:05", 24-hour; "Wed 9 Dec".
void pod_clock_time_text(const pod_local_t *, char out[6]);
void pod_clock_date_text(const pod_local_t *, char *out, size_t n);
