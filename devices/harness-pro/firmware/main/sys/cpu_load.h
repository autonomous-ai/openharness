// The CPU's minute (#5473): how much of each core idled, and the busiest tasks, from FreeRTOS run-time stats, so a lit
// Pro and a dark one can be told apart by their own counters (no power meter: the AXP2101 measures no input current).
// The line is formatted here, header-only, so the host tests build it; cpu_load.c takes the snapshots on the Pro.
//
//   load glass=dark idle0=99.4 idle1=99.8 sample_us=640 busy=pro_render:0.3,cable_link:0.2,pro_touch:0.0,ptt:0.0
//
// idleN: the percent of core N's minute its idle task ran. busy: the four tasks that ran most, each as a percent of one
// core. glass: lit, dark or mixed over the minute. sample_us: what taking the snapshot cost (it walks every task's stack
// in a critical section), so the measure carries its own price.
#pragma once

#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define CPU_LOAD_TASKS_MAX 40   // tasks a snapshot holds: the Pro runs about 20; more are left out, never overrun
#define CPU_LOAD_BUSY 4         // the busiest tasks named on the line
#define CPU_LOAD_NAME_MAX 16    // configMAX_TASK_NAME_LEN
#define CPU_LOAD_LINE_MAX 200   // the line at its longest, a name at its 15 letters: under the cable's 511-byte cut

typedef struct {
    uint32_t id;                    // xTaskNumber: a task's own, so a name shared by two tasks is no mix-up
    uint32_t run;                   // its run-time counter (µs, wraps every ~71 minutes: differences are taken)
    int core;                       // 0 or 1 for an idle task pinned to its core; -1 otherwise
    char name[CPU_LOAD_NAME_MAX];
} cpu_task_t;

typedef struct {
    uint32_t at;                    // the run-time counter's time when the snapshot was taken (µs)
    unsigned n;
    cpu_task_t task[CPU_LOAD_TASKS_MAX];
} cpu_snapshot_t;

// [part] of [whole], in tenths of a percent, held to 100.0.
static inline unsigned cpu_load_permille(uint32_t part, uint32_t whole)
{
    if (!whole) return 0;
    const uint64_t p = ((uint64_t)part * 1000u + whole / 2) / whole;
    return p > 1000u ? 1000u : (unsigned)p;
}

static inline const cpu_task_t *cpu_load_find(const cpu_snapshot_t *s, uint32_t id)
{
    for (unsigned i = 0; i < s->n; i++)
        if (s->task[i].id == id) return &s->task[i];
    return NULL;
}

// The minute between [before] and [after] as a line into [out]. A task that started during the minute counts from 0;
// one that ended is gone. Returns snprintf's count.
static inline int cpu_load_line(char *out, size_t cap, const cpu_snapshot_t *before, const cpu_snapshot_t *after,
                                const char *glass, uint32_t sample_us)
{
    const uint32_t elapsed = after->at - before->at;
    unsigned idle[2] = { 0, 0 };
    struct { const char *name; unsigned permille; } busy[CPU_LOAD_BUSY] = { { 0 } };
    for (unsigned i = 0; i < after->n; i++) {
        const cpu_task_t *t = &after->task[i];
        const cpu_task_t *was = cpu_load_find(before, t->id);
        const unsigned share = cpu_load_permille(t->run - (was ? was->run : 0u), elapsed);
        if (t->core == 0 || t->core == 1) {
            idle[t->core] = share;
            continue;
        }
        for (int k = 0; k < CPU_LOAD_BUSY; k++) {
            if (busy[k].name && share <= busy[k].permille) continue;
            for (int m = CPU_LOAD_BUSY - 1; m > k; m--) busy[m] = busy[m - 1];
            busy[k].name = t->name;
            busy[k].permille = share;
            break;
        }
    }
    int n = snprintf(out, cap, "load glass=%s idle0=%u.%u idle1=%u.%u sample_us=%lu busy=", glass, idle[0] / 10,
                     idle[0] % 10, idle[1] / 10, idle[1] % 10, (unsigned long)sample_us);
    for (int k = 0; k < CPU_LOAD_BUSY && busy[k].name && n >= 0 && (size_t)n < cap; k++)
        n += snprintf(out + n, cap - (size_t)n, "%s%.15s:%u.%u", k ? "," : "", busy[k].name, busy[k].permille / 10,
                      busy[k].permille % 10);
    return n;
}

// The Pro's snapshot now (cpu_load.c): every task's run time, the idle tasks marked with their core. n is 0 when it
// could not be taken: a minute with such a snapshot at either end has no line.
void cpu_load_sample(cpu_snapshot_t *out);
