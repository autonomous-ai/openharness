"""The computer's clock on the dial (#6433): the production `clock` handler, the local time and date, and the hello that
asks for them and for the lock. Requires IDF_PATH (cJSON). The expected dates are Python's calendar's, not the C's."""
from pathlib import Path
import calendar
import os
import re
import subprocess
import tempfile
from native_shapes import MAIN

source = (MAIN / 'cable_client.c').read_text()
json_dir = Path(os.environ['IDF_PATH']) / 'components/json/cJSON'


def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match[0] + '\n'


# The dial says it follows the lock and shows the time; the daemon sends nothing to one that does not.
hello = function('send_hello')
for field in ('clock', 'wake', 'glass'):
    assert f'msg_string(&root, "{field}", "v1");' in hello, field
frames = function('handle_message')
for frame, call in (('clock', 'handle_clock(p)'), ('wake', 'ui_glass_wake()'), ('sleep', 'ui_glass_sleep()')):
    assert f'if (strcmp(t, "{frame}") == 0) {{ {call}; return; }}' in frames, frame
# Only a session that begins forgets the lock; a keepalive's welcome does not.
assert 'ui_glass_session();' in function('session_up').split('if (!was) {', 1)[1]
assert source.count('ui_glass_session();') == 1

DAYS, MONTHS = 'Mon Tue Wed Thu Fri Sat Sun'.split(), 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()
rows = []
for y, mon, d, hh, mm, offset, after in [
        (2026, 12, 9, 9, 5, 420, 0), (2026, 12, 31, 23, 59, 0, 0), (2027, 1, 1, 0, 0, 840, 0), (2028, 2, 29, 12, 0, -720, 0),
        (2028, 3, 1, 0, 0, 330, 0), (2026, 7, 15, 0, 0, -210, 59999), (2026, 10, 20, 6, 30, 60, 50 * 86400 * 1000)]:
    epoch = calendar.timegm((y, mon, d, hh, mm, 0)) - offset * 60
    t = __import__('time').gmtime(epoch + offset * 60 + after // 1000)
    rows.append(f'{{{epoch}u,{offset},{after}LL,"{t.tm_hour:02}:{t.tm_min:02}","{DAYS[t.tm_wday]} {t.tm_mday} {MONTHS[t.tm_mon - 1]}"}}')
code = r'''
#include "dial_clock.h"
#include "cJSON.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#define ESP_LOGI(tag, ...) ((void)(tag))
static const char *TAG = "test";
static unsigned taken; static uint32_t epoch_s; static int offset_min;
static void ui_glass_clock(uint32_t e, int o) { taken++; epoch_s = e; offset_min = o; }
''' + function('handle_clock') + r'''
static bool takes(const char *json) {
    unsigned before = taken; cJSON *p = cJSON_Parse(json); assert(p); handle_clock(p); cJSON_Delete(p); return taken != before;
}
int main(void) {
    dial_date_t d; char time[6], date[16];
    assert(!dial_clock_local(0, &d) && !dial_clock_local(123456789, &d));
    static const struct { uint32_t epoch; int offset; long long after; const char *time, *date; } row[] = {''' + ','.join(rows) + r'''};
    uint32_t last = 0;
    for (unsigned i = 0; i < sizeof row / sizeof *row; i++) {
        dial_clock_set(row[i].epoch, row[i].offset, 7000 + i);
        assert(dial_clock_local(7000 + i + row[i].after, &d));
        dial_clock_time_text(&d, time); dial_clock_date_text(&d, date, sizeof date);
        if (strcmp(time, row[i].time) || strcmp(date, row[i].date)) { printf("row %u: %s %s, want %s %s\n", i, time, date, row[i].time, row[i].date); return 1; }
        assert(d.minutes != last); last = d.minutes;
    }
    dial_clock_set(0, -720, 0); assert(dial_clock_local(0, &d) && d.mday == 1 && d.mon == 1);
    // A frame is taken whole or not at all.
    assert(takes("{\"epochS\":1796807100,\"offsetMin\":420,\"h24\":false}") && epoch_s == 1796807100u && offset_min == 420);
    static const char *const bad[] = {"{}", "{\"epochS\":-1,\"offsetMin\":0,\"h24\":true}", "{\"epochS\":4294967296,\"offsetMin\":0,\"h24\":true}",
        "{\"epochS\":1.5,\"offsetMin\":0,\"h24\":true}", "{\"epochS\":1,\"offsetMin\":841,\"h24\":true}", "{\"epochS\":1,\"offsetMin\":-721,\"h24\":true}",
        "{\"epochS\":1,\"offsetMin\":\"0\",\"h24\":true}", "{\"epochS\":1,\"offsetMin\":0}", "{\"epochS\":1,\"offsetMin\":0,\"h24\":1}"};
    for (unsigned i = 0; i < sizeof bad / sizeof *bad; i++) assert(!takes(bad[i]));
    puts("clock: PASS (production handler and text; offsets, leap day, month and year ends, 50 days on, bad frames dropped)");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-dial-clock-') as folder:
    out = Path(folder)
    (out / 'clock.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O1', '-g', '-fsanitize=undefined,bounds',
                    '-I', str(MAIN), '-I', str(json_dir), str(out / 'clock.c'), str(MAIN / 'dial_clock.c'), str(json_dir / 'cJSON.c'),
                    '-o', str(out / 'clock'), '-lm'], check=True)
    subprocess.run([str(out / 'clock')], check=True)
