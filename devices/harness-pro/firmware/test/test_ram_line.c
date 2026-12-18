// The RAM line and the field measures on it (#5478): every measure saturates, the longest line fits the cable's log
// line bound, and a meter keeps a minute's longest time, then starts the next from 0.
// The line is full (#5553: the unlock's wake count took the room the byte totals' cap made, and the 17 B the timed wake
// count left fit no other measure): the glass's sleeps and rest screens go on a line of their own, the glass line, and so
// does a later measure.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "cable/cable_link.h"
#include "sys/ram_telemetry.h"

static int failures;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); failures++; } } while (0)

// ESP_LOGI's own prefix at its longest ("I (4294967295) ram: "), the newline, and colour codes should they be turned on.
#define LOG_PREFIX_MAX (int)(sizeof "I (4294967295) ram: " - 1 + 1 + 12)

static void test_the_longest_line_fits_the_log_bound(void)
{
    const ram_values_t v = {UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX,
                            UINT64_MAX, UINT64_MAX, "0123456789abcde", UINT32_MAX};   // a task name at its 16 B
    const field_measures_t m = {UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX,
                                UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX,
                                UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX,
                                UINT32_MAX, UINT32_MAX, true, INT32_MIN};
    char line[1024];
    const int n = ram_line(line, sizeof line, "app_ready", &v, &m);
    CHECK(n > 0 && n == (int)strlen(line));
    CHECK(n + LOG_PREFIX_MAX < CABLE_LOG_LINE_MAX);
    // Saturated, not wrapped or cut: each measure at its cap, the byte totals too.
    CHECK(strstr(line, " json_fb=4294967295/99999999999B psram_fail=4294967295/99999999999B ") != NULL);
    CHECK(strstr(line, " lock_wait_max_us=9999999 lock_hold_max_us=9999999 scene_max_us=9999999 send_max_us=9999999 "
                       "awake_s=99999999 asleep_s=99999999 wakes=touch:99999999,button:99999999,alert:99999999,"
                       "update:99999999,unlock:99999999 die=-99.9") != NULL);   // the die clamped to its cap
    // The glass line at its longest: each count at its cap, under the bound.
    const int g = glass_line(line, sizeof line, &m);
    CHECK(g > 0 && g == (int)strlen(line));
    CHECK(g + LOG_PREFIX_MAX < CABLE_LOG_LINE_MAX);
    CHECK(!strcmp(line, "glass sleeps=lock:99999999,button:99999999,locked:99999999 deferred=99999999 rests=99999999 "
                        "asks=status:99999999,needs:99999999,failed:99999999,closed:99999999"));
}

static void test_the_measures_follow_the_ram_fields_and_only_on_the_alive_tag(void)
{
    const ram_values_t v = {360671, 329799, 270336, 26365752, 26214400, 0, 0, 0, 0, "pro_render", 18544};
    const field_measures_t m = {12, 3400, 2100, 150, 3600, 86400, 41, 3, 2, 1, 7, 5, 2, 1, 4, 9, 3, 2, 1, 6, true, 415};
    char line[CABLE_LOG_LINE_MAX];
    ram_line(line, sizeof line, "alive", &v, &m);
    CHECK(!strcmp(line, "RAM tag=alive int_free=360671 int_min=329799 int_largest=270336 psram_free=26365752 "
                        "psram_largest=26214400 json_fb=0/0B psram_fail=0/0B task=pro_render stack_free_min=18544B "
                        "lock_wait_max_us=12 lock_hold_max_us=3400 scene_max_us=2100 send_max_us=150 awake_s=3600 "
                        "asleep_s=86400 wakes=touch:41,button:3,alert:2,update:1,unlock:7 die=41.5"));
    // The sleeps by kind, the computer's locks a recording held off, the rest screens and the pet's asks (#5643: sent by
    // kind, failed, and closed with none sent): on the glass line, never the RAM line.
    glass_line(line, sizeof line, &m);
    CHECK(!strcmp(line, "glass sleeps=lock:5,button:2,locked:1 deferred=4 rests=9 asks=status:3,needs:2,failed:1,closed:6"));
    // No reading from the sensor: no die field (#5473), the rest as it was.
    field_measures_t cold = m;
    cold.die_ok = false;
    ram_line(line, sizeof line, "alive", &v, &cold);
    CHECK(strstr(line, "unlock:7") && !strstr(line, " die="));
    cold.die_ok = true;
    cold.die_tenths = -5;   // below zero keeps its sign
    ram_line(line, sizeof line, "alive", &v, &cold);
    CHECK(strstr(line, " die=-0.5"));
    ram_line(line, sizeof line, "boot", &v, NULL);   // the other checkpoints: the line as it was
    CHECK(!strcmp(line, "RAM tag=boot int_free=360671 int_min=329799 int_largest=270336 psram_free=26365752 "
                        "psram_largest=26214400 json_fb=0/0B psram_fail=0/0B task=pro_render stack_free_min=18544B"));
}

static void test_a_meter_keeps_the_minutes_longest_then_starts_again(void)
{
    meter_t m = {0};
    meter_note(&m, 120);
    meter_note(&m, 3400);
    meter_note(&m, 900);
    meter_note(&m, -5);   // a clock read backwards notes nothing
    CHECK(meter_take(&m) == 3400);
    CHECK(meter_take(&m) == 0);   // the next minute starts from 0
    meter_note(&m, (int64_t)UINT32_MAX + 10);
    CHECK(meter_take(&m) == UINT32_MAX);
}

int main(void)
{
    test_the_longest_line_fits_the_log_bound();
    test_the_measures_follow_the_ram_fields_and_only_on_the_alive_tag();
    test_a_meter_keeps_the_minutes_longest_then_starts_again();
    if (failures) return 1;
    puts("test_ram_line: ok");
    return 0;
}
