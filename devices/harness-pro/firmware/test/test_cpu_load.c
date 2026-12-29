// sys/cpu_load.h (#5473): a minute of the CPU from two run-time snapshots. Each core's idle share, the busiest four
// tasks in order, a task born during the minute counted from 0, the counter's wrap, and the line's bound.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sys/cpu_load.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static void add(cpu_snapshot_t *s, uint32_t id, const char *name, uint32_t run)
{
    cpu_task_t *t = &s->task[s->n++];
    t->id = id;
    t->run = run;
    snprintf(t->name, sizeof t->name, "%s", name);
    t->core = !strcmp(name, "IDLE0") ? 0 : !strcmp(name, "IDLE1") ? 1 : -1;
}

// A dark minute: the cores idle, the render task and the cable reader the busiest, in that order.
static void a_minute(void)
{
    cpu_snapshot_t a = { .at = 1000000 }, b = { .at = 61000000 };   // 60 s
    add(&a, 1, "IDLE0", 0);
    add(&a, 2, "IDLE1", 0);
    add(&a, 3, "pro_render", 0);
    add(&a, 4, "cable_link", 0);
    add(&a, 5, "pro_touch", 0);
    add(&b, 1, "IDLE0", 59640000);   // 99.4 %
    add(&b, 2, "IDLE1", 59880000);   // 99.8 %
    add(&b, 3, "pro_render", 180000);   // 0.3 %
    add(&b, 4, "cable_link", 120000);   // 0.2 %
    add(&b, 5, "pro_touch", 6000);   // 0.0 %
    add(&b, 6, "beep", 600000);   // born in the minute: 1.0 %, from 0
    char line[CPU_LOAD_LINE_MAX];
    cpu_load_line(line, sizeof line, &a, &b, "dark", 640);
    CHECK(!strcmp(line, "load glass=dark idle0=99.4 idle1=99.8 sample_us=640 busy=beep:1.0,pro_render:0.3,cable_link:0.2,pro_touch:0.0"));
}

// The run-time counter is 32 bits of microseconds: it wraps every ~71 minutes, and a minute across the wrap still
// reads right.
static void across_the_wrap(void)
{
    cpu_snapshot_t a = { .at = 4294000000u }, b = { .at = 4294000000u + 60000000u };
    add(&a, 1, "IDLE0", 4290000000u);
    add(&a, 2, "IDLE1", 4294000000u);
    add(&b, 1, "IDLE0", 4290000000u + 30000000u);   // 50.0 %
    add(&b, 2, "IDLE1", 4294000000u + 60000000u);   // 100.0 %
    char line[CPU_LOAD_LINE_MAX];
    cpu_load_line(line, sizeof line, &a, &b, "lit", 0);
    CHECK(!strcmp(line, "load glass=lit idle0=50.0 idle1=100.0 sample_us=0 busy="));
}

// The longest line, every share 100.0 and every name at 15 letters, fits: under the cable's 511-byte cut.
static void the_longest_line_fits(void)
{
    cpu_snapshot_t a = { .at = 0 }, b = { .at = 1000 };
    add(&a, 1, "IDLE0", 0);
    add(&b, 1, "IDLE0", 1000);
    add(&b, 2, "IDLE1", 1000);
    for (uint32_t i = 0; i < 30; i++) add(&b, 10 + i, "fifteen_letters", 1000);
    char line[1024];
    const int n = cpu_load_line(line, sizeof line, &a, &b, "mixed", UINT32_MAX);
    CHECK(n > 0 && n == (int)strlen(line) && n < CPU_LOAD_LINE_MAX);
}

// No time passed (two snapshots at once): every share is 0, never a division by zero.
static void no_time(void)
{
    cpu_snapshot_t a = { .at = 5 }, b = { .at = 5 };
    add(&a, 1, "IDLE0", 5);
    add(&b, 1, "IDLE0", 9);
    char line[CPU_LOAD_LINE_MAX];
    cpu_load_line(line, sizeof line, &a, &b, "lit", 0);
    CHECK(!strcmp(line, "load glass=lit idle0=0.0 idle1=0.0 sample_us=0 busy="));
}

int main(void)
{
    a_minute();
    across_the_wrap();
    the_longest_line_fits();
    no_time();
    printf("test_cpu_load: ok (%d checks)\n", checks);
    return 0;
}
