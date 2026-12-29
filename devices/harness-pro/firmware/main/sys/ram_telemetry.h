#pragma once

#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

// The chip's die temperature on the boards' minute lines (#5473, measure first): in tenths of a degree, clamped to
// ±99.9 so the longest line keeps its bound. The Max's alive line uses it too.
#define DIE_TENTHS_CAP 999

static inline int die_text(char *out, size_t cap, int32_t tenths)
{
    const int32_t t = tenths > DIE_TENTHS_CAP ? DIE_TENTHS_CAP : tenths < -DIE_TENTHS_CAP ? -DIE_TENTHS_CAP : tenths;
    const int32_t mag = t < 0 ? -t : t;
    return snprintf(out, cap, "%s%d.%d", t < 0 ? "-" : "", (int)(mag / 10), (int)(mag % 10));
}

// Install the global PSRAM-first cJSON allocator and initialize RAM counters.
// Call once at the very start of app_main(), before any cJSON use.
void ram_telemetry_init(void);

// Log internal 8-bit heap, PSRAM, cJSON fallback, and current-task stack
// high-water data. Safe at any point of boot.
void ram_telemetry_checkpoint(const char *tag);


// The RAM line (ram_telemetry.c) as text, and the field measures the alive tag adds to it (#5478): counts and times only,
// no content or ids. Pure, header-only: the firmware and the host tests format the same line, and test_ram_line.c holds
// its longest form under the cable's log line bound (CABLE_LOG_LINE_MAX). Each measure saturates, so the line is bounded
// whatever the device has run: a time at FIELD_US_CAP, a total or a count at FIELD_COUNT_CAP, a byte total at
// FIELD_BYTES_CAP. The line is full (#5553): its longest form, 494 B of 512 with the log's prefix, has no room for
// another field, so the glass's sleeps and rest screens go on the glass line (glass_line), and a later measure goes on
// a line of its own.

#define FIELD_US_CAP 9999999u      // ~10 s: a lock held longer than that is the task watchdog's
#define FIELD_COUNT_CAP 99999999u  // ~3 years of seconds, and more wakes than any device makes
// ~100 GB: far more than a device's cJSON fallbacks or failed PSRAM asks add up to. Eleven digits, not a u64's twenty:
// the room it frees carries the unlock's wake count (#5553).
#define FIELD_BYTES_CAP 99999999999ull

typedef struct {
    uint32_t int_free, int_min, int_largest, psram_free, psram_largest;
    uint32_t json_fallbacks, psram_failures;
    uint64_t json_fallback_bytes, psram_failure_bytes;
    const char *task;
    uint32_t stack_free_min;
} ram_values_t;

// The minute's longest times, and totals since boot. awake_s counts the glass lit: since #5553 all the time the
// computer is unlocked, told apart by the sleeps by kind on the glass line.
typedef struct {
    uint32_t lock_wait_max_us, lock_hold_max_us, scene_max_us, send_max_us;
    uint32_t awake_s, asleep_s, wakes_touch, wakes_button, wakes_alert, wakes_update, wakes_unlock;
    uint32_t sleeps_lock, sleeps_button, sleeps_locked, sleeps_deferred, rests;   // the glass line's (#5553)
    uint32_t asks_status, asks_needs, asks_failed, asks_closed;   // the glass line's too: the pet's asks (#5643)
    bool die_ok;          // the die temperature read (#5473): die= on the line, else none
    int32_t die_tenths;   // tenths of a degree; ram_telemetry_periodic fills both
} field_measures_t;

static inline uint32_t field_cap(uint32_t v, uint32_t cap) { return v < cap ? v : cap; }
static inline uint64_t field_cap_bytes(uint64_t v) { return v < FIELD_BYTES_CAP ? v : FIELD_BYTES_CAP; }

// The line, with the measures after it when `m` is given. Returns snprintf's count. The wakes by kind share one field,
// each named: five keys of their own would take the longest line past its bound.
static inline int ram_line(char *out, size_t cap, const char *tag, const ram_values_t *v, const field_measures_t *m)
{
    int n = snprintf(out, cap,
                     "RAM tag=%s int_free=%u int_min=%u int_largest=%u psram_free=%u psram_largest=%u "
                     "json_fb=%u/%lluB psram_fail=%u/%lluB task=%s stack_free_min=%uB",
                     tag ? tag : "unknown", (unsigned)v->int_free, (unsigned)v->int_min, (unsigned)v->int_largest,
                     (unsigned)v->psram_free, (unsigned)v->psram_largest, (unsigned)v->json_fallbacks,
                     (unsigned long long)field_cap_bytes(v->json_fallback_bytes), (unsigned)v->psram_failures,
                     (unsigned long long)field_cap_bytes(v->psram_failure_bytes), v->task ? v->task : "?",
                     (unsigned)v->stack_free_min);
    if (!m || n < 0 || (size_t)n >= cap) return n;
    const int more = snprintf(out + n, cap - (size_t)n,
                              " lock_wait_max_us=%u lock_hold_max_us=%u scene_max_us=%u send_max_us=%u awake_s=%u "
                              "asleep_s=%u wakes=touch:%u,button:%u,alert:%u,update:%u,unlock:%u",
                              (unsigned)field_cap(m->lock_wait_max_us, FIELD_US_CAP),
                              (unsigned)field_cap(m->lock_hold_max_us, FIELD_US_CAP),
                              (unsigned)field_cap(m->scene_max_us, FIELD_US_CAP),
                              (unsigned)field_cap(m->send_max_us, FIELD_US_CAP),
                              (unsigned)field_cap(m->awake_s, FIELD_COUNT_CAP),
                              (unsigned)field_cap(m->asleep_s, FIELD_COUNT_CAP),
                              (unsigned)field_cap(m->wakes_touch, FIELD_COUNT_CAP),
                              (unsigned)field_cap(m->wakes_button, FIELD_COUNT_CAP),
                              (unsigned)field_cap(m->wakes_alert, FIELD_COUNT_CAP),
                              (unsigned)field_cap(m->wakes_update, FIELD_COUNT_CAP),
                              (unsigned)field_cap(m->wakes_unlock, FIELD_COUNT_CAP));
    if (more < 0 || !m->die_ok || (size_t)(n + more) >= cap) return more < 0 ? more : n + more;
    char die[8];
    die_text(die, sizeof die, m->die_tenths);
    const int temp = snprintf(out + n + more, cap - (size_t)(n + more), " die=%s", die);
    return temp < 0 ? temp : n + more + temp;
}

// The glass line (#5553), after the alive tag's RAM line: what darkened the glass, by kind (the computer's lock, the
// button's hold, the locked minute), the computer's locks a voice held off (deferred), the rest screens shown, and the
// pet's asks (#5643): sent (the cable took them), by kind, failed, and closed with none sent. Since boot; counts only.
// Returns snprintf's count.
static inline int glass_line(char *out, size_t cap, const field_measures_t *m)
{
    return snprintf(out, cap,
                    "glass sleeps=lock:%u,button:%u,locked:%u deferred=%u rests=%u asks=status:%u,needs:%u,failed:%u,closed:%u",
                    (unsigned)field_cap(m->sleeps_lock, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->sleeps_button, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->sleeps_locked, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->sleeps_deferred, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->rests, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->asks_status, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->asks_needs, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->asks_failed, FIELD_COUNT_CAP),
                    (unsigned)field_cap(m->asks_closed, FIELD_COUNT_CAP));
}

// A minute's longest time (#5478): noted by any task with a compare-and-swap, no lock and no log, so it costs a timer
// read or two where it is taken; the heartbeat takes it and starts the next minute at 0. Header-only: the firmware and
// the host tests both build it.

typedef struct { _Atomic uint32_t max_us; } meter_t;

static inline void meter_note(meter_t *m, int64_t us)
{
    const uint32_t v = us <= 0 ? 0 : us >= (int64_t)UINT32_MAX ? UINT32_MAX : (uint32_t)us;
    uint32_t seen = atomic_load_explicit(&m->max_us, memory_order_relaxed);
    while (v > seen && !atomic_compare_exchange_weak_explicit(&m->max_us, &seen, v, memory_order_relaxed,
                                                               memory_order_relaxed)) {
    }
}

// The minute's longest, and a new minute from 0.
static inline uint32_t meter_take(meter_t *m) { return atomic_exchange_explicit(&m->max_us, 0, memory_order_relaxed); }

// Periodic checkpoint, with the field measures after it (#5478) and the glass line after that (#5553). Every tenth call
// also records the known long-lived task stack high-water marks.
void ram_telemetry_periodic(const char *tag, const field_measures_t *measures);
// The chip's die temperature now, in tenths of a degree (#5473); false while the sensor gives none. The sensor is set up
// at the first call and tried again at the next if that fails. Both boards' minute lines call it.
bool ram_telemetry_die_tenths(int32_t *tenths);

// A PSRAM-only application allocation. It never silently consumes internal RAM
// and records a failure in the telemetry counters.
void *ram_psram_alloc(size_t bytes, const char *owner);
