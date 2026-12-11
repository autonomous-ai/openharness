"""The dial's local date from the daemon's `clock` frame, and the Christmas season (1 to 25 December, local). Requires IDF_PATH.

The round dial has no clock of its own: no SNTP, no Wi-Fi, no time(). It says `clock: "v1"` in its hello and the daemon
sends `{t:"clock", epochS, offsetMin, h24}` (cli/src/cable/dialClock.ts). Until one arrives there is no date and no season.
The expected dates come from Python's calendar, not from the C under test.
"""
from pathlib import Path
import calendar
import os
import re
import subprocess
import tempfile
from native_shapes import MAIN, defines

source = (MAIN / 'cable_client.c').read_text()
json_dir = Path(os.environ['IDF_PATH']) / 'components/json/cJSON'


def utc(y, mon, d, hh=0, mm=0, ss=0):
    return calendar.timegm((y, mon, d, hh, mm, ss))


def local_at(y, mon, d, hh, mm, ss, offset_min):
    """The epoch at which the local wall clock, `offset_min` east of UTC, reads this time."""
    return utc(y, mon, d, hh, mm, ss) - offset_min * 60


def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match[0] + '\n'


# Each row: epochS, offsetMin, ms after the frame, then the local date it must read and whether that is the season.
DATES = [
    # The window's edges, at the first and the last minute of the day.
    (utc(2026, 11, 30), 0, 0, (2026, 11, 30, 0, 0), False),
    (utc(2026, 11, 30, 23, 59), 0, 0, (2026, 11, 30, 23, 59), False),
    (utc(2026, 12, 1), 0, 0, (2026, 12, 1, 0, 0), True),
    (utc(2026, 12, 1, 23, 59), 0, 0, (2026, 12, 1, 23, 59), True),
    (utc(2026, 12, 25), 0, 0, (2026, 12, 25, 0, 0), True),
    (utc(2026, 12, 25, 23, 59), 0, 0, (2026, 12, 25, 23, 59), True),
    (utc(2026, 12, 26), 0, 0, (2026, 12, 26, 0, 0), False),
    (utc(2026, 12, 26, 23, 59), 0, 0, (2026, 12, 26, 23, 59), False),
    (utc(2026, 12, 31, 23, 59), 0, 0, (2026, 12, 31, 23, 59), False),
    (utc(2027, 1, 1), 0, 0, (2027, 1, 1, 0, 0), False),
    # A day of another month, and a leap day.
    (utc(2026, 7, 15, 12, 0), 0, 0, (2026, 7, 15, 12, 0), False),
    (utc(2028, 2, 29, 12, 0), 0, 0, (2028, 2, 29, 12, 0), False),
    (utc(2028, 3, 1), 0, 0, (2028, 3, 1, 0, 0), False),
    # The offset moves the day across midnight, both ways.
    (utc(2026, 11, 30, 23, 30), 60, 0, (2026, 12, 1, 0, 30), True),
    (utc(2026, 12, 26, 0, 30), -60, 0, (2026, 12, 25, 23, 30), True),
    (utc(2026, 12, 1, 0, 30), -60, 0, (2026, 11, 30, 23, 30), False),
    (utc(2026, 12, 25, 23, 30), 60, 0, (2026, 12, 26, 0, 30), False),
    (utc(2026, 11, 30, 10, 0), 840, 0, (2026, 12, 1, 0, 0), True),
    (utc(2026, 12, 26, 11, 59), -720, 0, (2026, 12, 25, 23, 59), True),
    # The time runs on from the frame by the dial's ms clock, one second at a time, not before.
    (local_at(2026, 11, 24, 23, 59, 59, 420), 420, 999, (2026, 11, 24, 23, 59), False),
    (local_at(2026, 11, 24, 23, 59, 59, 420), 420, 1000, (2026, 11, 25, 0, 0), False),
    (local_at(2026, 11, 30, 23, 59, 30, 420), 420, 29999, (2026, 11, 30, 23, 59), False),
    (local_at(2026, 11, 30, 23, 59, 30, 420), 420, 30000, (2026, 12, 1, 0, 0), True),
    (local_at(2026, 11, 30, 23, 59, 30, 420), 420, 60000, (2026, 12, 1, 0, 0), True),
    # Past 49.7 days, where a 32-bit ms clock would have wrapped.
    (utc(2026, 10, 20), 0, 50 * 86400 * 1000, (2026, 12, 9, 0, 0), True),
]

code = r'''
#include "dial_clock.h"
#include "cJSON.h"
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#define ESP_LOGI(tag, ...) ((void)(tag))
static const char *TAG = "test";
// send_hello's world: only the wire matters here.
static char wire[8192];
static unsigned sends;
static bool cable_link_send(uint8_t type, const uint8_t *bytes, size_t n) {
    (void)type; assert(n < sizeof wire); memcpy(wire, bytes, n); wire[n] = 0; sends++; return true;
}
#define CABLE_TYPE_JSON 1
typedef struct { const char *name; } board_t;
static const board_t *board(void) { static const board_t b = {"dial-stub"}; return &b; }
static const char *cable_fw_version(void) { return "0.0.99"; }
static bool device_mac_str(char *out, size_t n) { snprintf(out, n, "aa:bb"); return true; }
static void msg_settings(cJSON **root) { (void)root; }
static size_t pet_store_held(char ids[][17], size_t max) { (void)ids; (void)max; return 0; }
// What handle_clock asks of the screen (ui_screens.h): a redraw of the pets, counted.
static unsigned redraws;
void ui_pets_changed(void) { redraws++; }
'''
code += defines('CABLE_PRODUCT', 'CABLE_PROTO_VERSION')
code += defines('PET_STORE_MAX_PACKS', source=(MAIN / 'pet_store.h').read_text())
for name in ['send_json', 'msg', 'msg_check', 'msg_string', 'msg_number', 'msg_array', 'send_hello', 'handle_clock']:
    code += function(name)
code += r'''
typedef struct { long long epoch; int offset; long long after_ms; int y, mon, d, hh, mm; bool season; } row_t;
static const row_t rows[] = {
''' + ''.join(f'    {{{e}LL, {o}, {a}LL, {y}, {mo}, {d}, {hh}, {mm}, {str(s).lower()}}},\n'
              for e, o, a, (y, mo, d, hh, mm), s in DATES) + r'''};
static int failures;
#define CHECK(cond, ...) do { if (!(cond)) { \
    fprintf(stderr, "FAIL %s:%d: ", __func__, __LINE__); fprintf(stderr, __VA_ARGS__); fputc('\n', stderr); \
    failures++; } } while (0)

static bool reads(int64_t now_ms, int y, int mon, int d, int hh, int mm) {
    dial_date_t l;
    return dial_clock_local(now_ms, &l) && l.year == y && l.mon == mon && l.mday == d && l.hour == hh && l.minute == mm;
}

static void no_frame_no_date(void) {
    dial_date_t l;
    CHECK(!dial_clock_local(0, &l), "a date before any clock frame");
    CHECK(!dial_clock_local(123456789, &l), "a date before any clock frame, later");
    CHECK(!dial_clock_xmas_season(0) && !dial_clock_xmas_season(86400000LL * 340), "the season before any clock frame");
}

static void local_dates(void) {
    for (unsigned i = 0; i < sizeof rows / sizeof *rows; i++) {
        const row_t *r = &rows[i];
        const int64_t at = 7000 + (int64_t)i;   // any ms of the dial's clock: only the time since it counts
        dial_clock_set((uint32_t)r->epoch, r->offset, at);
        dial_date_t l = {0};
        bool ok = dial_clock_local(at + r->after_ms, &l);
        CHECK(ok && l.year == r->y && l.mon == r->mon && l.mday == r->d && l.hour == r->hh && l.minute == r->mm,
              "row %u: read %d-%02d-%02d %02d:%02d, want %d-%02d-%02d %02d:%02d", i, l.year, l.mon, l.mday, l.hour,
              l.minute, r->y, r->mon, r->d, r->hh, r->mm);
        CHECK(dial_clock_xmas_season(at + r->after_ms) == r->season, "row %u: season %d, want %d", i,
              !r->season, r->season);
    }
}

static void newer_frame_wins(void) {
    dial_clock_set((uint32_t)rows[2].epoch, 0, 1000);   // 1 Dec
    CHECK(dial_clock_xmas_season(1000), "1 Dec is not the season");
    dial_clock_set((uint32_t)rows[0].epoch, 0, 2000);   // 30 Nov, a corrected clock
    CHECK(!dial_clock_xmas_season(2000), "the corrected clock is not taken");
}

// The real handler from cable_client.c, on frames as the daemon sends them (flat; handle_message passes the root).
static void frame(const char *json) {
    cJSON *p = cJSON_Parse(json);
    assert(p);
    handle_clock(p);
    cJSON_Delete(p);
}

static void clock_frames(void) {
    char json[160];
    const long long dec1 = rows[2].epoch;   // 2026-12-01 00:00 UTC
    dial_clock_test_now(5000);   // the dial's ms clock when the frames come
    // Dropped, each with nothing set yet: no date follows.
    const char *bad[] = {
        "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":841,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":-721,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":60.5,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":\"60\",\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":60,\"h24\":1}",
        "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":60}",
        "{\"t\":\"clock\",\"epochS\":-%lld,\"offsetMin\":60,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld000000,\"offsetMin\":60,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":%lld.5,\"offsetMin\":60,\"h24\":true}",
        "{\"t\":\"clock\",\"epochS\":\"%lld\",\"offsetMin\":60,\"h24\":true}",
        "{\"t\":\"clock\",\"offsetMin\":60,\"h24\":true}",
    };
    dial_date_t l;
    for (unsigned i = 0; i < sizeof bad / sizeof *bad; i++) {
        snprintf(json, sizeof json, bad[i], dec1);
        frame(json);
        CHECK(!dial_clock_local(5000, &l), "bad frame %u set the clock: %s", i, json);
    }
    CHECK(redraws == 0, "a dropped frame redrew the pets %u times", redraws);
    // A whole frame sets it: 1 Dec 00:00 UTC at -60 is 30 Nov 23:00 here.
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":-60,\"h24\":false}", dec1);
    frame(json);
    CHECK(reads(5000, 2026, 11, 30, 23, 0), "the frame did not set 30 Nov 23:00");
    CHECK(!dial_clock_xmas_season(5000), "30 Nov is the season");
    CHECK(redraws == 0, "a frame out of season, as before any frame, redrew the pets %u times", redraws);
    // An hour later on the dial's clock it is 1 Dec.
    CHECK(reads(5000 + 3600000, 2026, 12, 1, 0, 0) && dial_clock_xmas_season(5000 + 3600000), "an hour on is not 1 Dec");
    // An offset out of range keeps the clock it had, as the Pro does.
    dial_clock_test_now(9000);
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":900,\"h24\":true}", dec1 + 86400 * 30);
    frame(json);
    CHECK(reads(5000, 2026, 11, 30, 23, 0), "a dropped frame changed the clock");
    CHECK(redraws == 0, "a dropped frame redrew the pets %u times", redraws);
    // The range's own ends are taken, and the frame's time is the dial's clock when it came.
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":840,\"h24\":true}", dec1);
    frame(json);
    CHECK(reads(9000, 2026, 12, 1, 14, 0), "offsetMin 840 not taken");
    CHECK(redraws == 1, "the first frame in season redrew the pets %u times, not once", redraws);
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":-720,\"h24\":true}", dec1);
    frame(json);
    CHECK(reads(9000, 2026, 11, 30, 12, 0) && reads(9000 + 60000, 2026, 11, 30, 12, 1), "offsetMin -720 not taken");
    CHECK(redraws == 2, "the frame out of season again redrew the pets %u times in all, not twice", redraws);
    // A payload under `p` has no `t` of its own (handle_message passes `p` when there is one): taken the same.
    snprintf(json, sizeof json, "{\"epochS\":%lld,\"offsetMin\":0,\"h24\":true}", dec1);
    frame(json);
    CHECK(reads(9000, 2026, 12, 1, 0, 0), "the payload not taken");
    CHECK(redraws == 3, "the payload in season redrew the pets %u times in all, not three", redraws);
}

// A face that never animates (quiet, nap, offline) is drawn again only when asked. The season ends at 26 Dec 00:00
// between two frames ten minutes apart: the frame after midnight must ask, though the clock it replaces already reads
// 26 Dec too.
static void season_redraws(void) {
    char json[160];
    const long long dec25 = rows[5].epoch;   // 2026-12-25 23:59 UTC
    dial_clock_test_now(20000);
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":0,\"h24\":true}", dec25 - 240);
    frame(json);
    redraws = 0;
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":0,\"h24\":true}", dec25 - 60);
    frame(json);
    CHECK(redraws == 0, "a frame still in season redrew the pets %u times", redraws);
    dial_clock_test_now(20000 + 600000);   // ten minutes on: 26 Dec 00:08
    CHECK(!dial_clock_xmas_season(20000 + 600000), "26 Dec 00:08 is the season");
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":0,\"h24\":true}", dec25 + 540);
    frame(json);
    CHECK(redraws == 1, "the first frame after the season redrew the pets %u times, not once", redraws);
    dial_clock_test_now(20000 + 1200000);
    snprintf(json, sizeof json, "{\"t\":\"clock\",\"epochS\":%lld,\"offsetMin\":0,\"h24\":true}", dec25 + 1140);
    frame(json);
    CHECK(redraws == 1, "a second frame after the season redrew the pets again");
}

static void hello_says_clock(void) {
    sends = 0;
    send_hello();
    CHECK(sends == 1, "no hello sent");
    cJSON *hello = cJSON_Parse(wire);
    assert(hello);
    const cJSON *clock = cJSON_GetObjectItemCaseSensitive(hello, "clock");
    CHECK(cJSON_IsString(clock) && !strcmp(clock->valuestring, "v1"), "the hello does not say clock v1: %s", wire);
    cJSON_Delete(hello);
}

int main(void) {
    no_frame_no_date();
    clock_frames();
    season_redraws();
    local_dates();
    newer_frame_wins();
    hello_says_clock();
    if (failures) return 1;
    printf("dial clock: no date before a frame, %u local dates and seasons, frames dropped whole, hello clock v1 PASS\n",
           (unsigned)(sizeof rows / sizeof *rows));
    return 0;
}
'''

# The reader dispatches the frame to the handler: handle_message is the whole protocol, too wide to compile here.
dispatch = re.search(r'strcmp\(t,\s*"clock"\)\s*==\s*0\)\s*\{\s*handle_clock\(p\);\s*return;\s*\}',
                     function('handle_message'))
assert dispatch, 'handle_message does not hand "clock" to handle_clock'

with tempfile.TemporaryDirectory(prefix='harness-dial-clock-') as folder:
    out = Path(folder)
    (out / 'clock.c').write_text(code)
    flags = ['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
             '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds')]
    subprocess.run(flags + ['-Wno-deprecated-declarations', '-c', str(json_dir / 'cJSON.c'), '-o', str(out / 'cJSON.o')],
                   check=True)
    subprocess.run(flags + ['-I', str(json_dir), '-I', str(MAIN), str(out / 'clock.c'), str(MAIN / 'dial_clock.c'),
                            str(out / 'cJSON.o'), '-lm', '-o', str(out / 'clock')], check=True)
    subprocess.run([str(out / 'clock')], check=True)
