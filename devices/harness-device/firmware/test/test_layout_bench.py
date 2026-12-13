"""Validate diagnostic workloads/exit paths before flashing the display benchmark.

A second build times the Needs you ring's pulse step against a pet frame on the host's own clock and prints the PULSE,
PETFRAME, PETFRAME_NORING and FULL lines: host times only, the dial's come from the on-device bench. Their damage
numbers are the renderer's own on any machine, so they are asserted here."""
from pathlib import Path
import os
import re
import subprocess
import tempfile

native = Path(__file__).resolve().parent / '../main/ui/habitat'
source = re.sub(r'^#include .*\n', '', (native/'layout_bench.c').read_text(), flags=re.M)
code = r'''
#include "focus.h"
#include "needs_glow.h"
#include "reference48/reference.h"
#include "reference79/reference.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <limits.h>
#include <time.h>
#define RTC_NOINIT_ATTR
#define MALLOC_CAP_INTERNAL 1
#define MALLOC_CAP_SPIRAM 2
#define pdMS_TO_TICKS(ms) (ms)
typedef struct { unsigned presses,read_failures; } touch_stats_t;
typedef struct { const char *version; } esp_app_desc_t;
static unsigned blocks,ends,cancels,skips,paints,queries,cancel_at=UINT_MAX,pulses,petframes,fulls;
static int64_t clock_us;
static uint16_t scratch[HT_WIDTH*24];
static ht_scene_t a,b;
static void log_message(const char *tag,const char *fmt,...) {
    (void)tag;
    blocks+=!strncmp(fmt,"BLOCK",5);ends+=!strncmp(fmt,"END",3);
    cancels+=!strncmp(fmt,"CANCEL",6);skips+=!strncmp(fmt,"already attempted",17);
    // One "%s rects" format prints PETFRAME and PETFRAME_NORING.
    pulses+=!strncmp(fmt,"PULSE",5);petframes+=!strncmp(fmt,"%s rects",8);fulls+=!strncmp(fmt,"FULL",4);
#ifdef LAYOUT_PULSE_REAL_CLOCK
    va_list ap;va_start(ap,fmt);vprintf(fmt,ap);va_end(ap);putchar('\n');
#endif
}
#define ESP_LOGI(...) log_message(__VA_ARGS__)
#define ESP_LOGW(...) log_message(__VA_ARGS__)
#ifdef LAYOUT_PULSE_REAL_CLOCK
static int64_t esp_timer_get_time(void) {
    struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);
    return (int64_t)t.tv_sec*1000000+t.tv_nsec/1000;
}
#else
static int64_t esp_timer_get_time(void) { return ++clock_us; }
#endif
static const esp_app_desc_t *esp_app_get_description(void) { static const esp_app_desc_t d={"test.65"};return &d; }
static void esp_task_wdt_reset(void) {}
static void vTaskDelay(unsigned ms) { clock_us+=ms*1000; }
static bool cable_client_is_connected(void) { return true; }
static bool heap_caps_check_integrity_all(bool noisy) { (void)noisy;return true; }
static size_t heap_caps_get_free_size(int cap) { (void)cap;return 100000; }
static size_t heap_caps_get_largest_free_block(int cap) { (void)cap;return 50000; }
static unsigned uxTaskGetStackHighWaterMark(void *task) { (void)task;return 2000; }
static void touch_stats(touch_stats_t *t) { *t=(touch_stats_t){0}; }
static uint32_t touch_activity_generation(void) { return ++queries>=cancel_at; }
void cable_scroll_benchmark(void) {}
static uint32_t fake_paint(const ht_scene_t *scene,const ht_damage_t *damage) {
    assert(scene->count<=HT_RUNS && damage->count && damage->count<=HT_DAMAGE_MAX);
    for(int i=0;i<damage->count;i++) {
        ht_rect_t r=damage->rect[i];
        assert(r.x>=0 && r.y>=0 && r.w>0 && r.h>0 && r.x+r.w<=HT_WIDTH && r.y+r.h<=HT_HEIGHT);
    }
    paints++;return 1;
}
'''
code += source
code += r'''
#ifdef LAYOUT_PULSE_REAL_CLOCK
int main(void) {
    (void)clock_us;(void)fake_paint;
    ht_layout_pulse_report(scratch,&a,&b);
    assert(pulses==1 && petframes==2 && fulls==2 && !blocks);
}
#else
int main(void) {
    ht_layout_benchmark(scratch,&a,&b,fake_paint);
    // The pulse report runs once before END and paints nothing: the BLOCK and panel counts stay.
    assert(blocks==96 && ends==1 && !cancels && paints==1968 && pulses==1 && petframes==2 && fulls==2);
    ht_layout_benchmark(scratch,&a,&b,fake_paint);
    assert(skips==1 && blocks==96 && pulses==1 && petframes==2 && fulls==2);
    attempted[0]=attempted[1]=0;queries=0;cancel_at=99;
    ht_layout_benchmark(scratch,&a,&b,fake_paint);
    assert(cancels==1 && ends==1 && pulses==1 && petframes==2 && fulls==2 && a.count==0 && b.count==0);
    puts("Layout benchmark: 3840 nonzero-damage workloads, 1968 bounded panel calls, one pulse-step report, one-shot reset guard and physical-input cancellation PASS (offline)");
}
#endif
'''
natives=['focus.c','focus_faces.c','focus_marks.c','lvgl_fonts.c','lvgl_icons.c','pets.c','pets_xmas.c','character_motion.c','character_layout.c','terminal.c','fonts.c','needs_glow.c','needs_bubble.c','../../pet_store.c','../../elapsed.c','../../dial_clock.c']
with tempfile.TemporaryDirectory(prefix='harness-layout-bench-') as d:
    out=Path(d);(out/'bench.c').write_text(code)
    for baseline in [48,79,82]:
        defines=[f'-DDEVICE_LAYOUT_BASELINE{baseline}=1'] if baseline!=48 else []
        sources=[f'reference{baseline}/terminal_ref.c'] if baseline!=82 else []
        subprocess.run(['cc','-std=c11', '-D_POSIX_C_SOURCE=200809L','-Wall','-Wextra','-Werror','-O1','-g','-DDEVICE_LAYOUT_BENCH=1',*defines,
        '-fsanitize='+os.environ.get('SANITIZERS','undefined,bounds'),'-I',str(native),'-I',str(Path(__file__).resolve().parent),
        str(out/'bench.c'),*[str(native/f) for f in natives],
        *[str(Path(__file__).resolve().parent/f) for f in sources],
        '-o',str(out/'bench'),'-lm'],check=True)
        subprocess.run([str(out/'bench')],check=True)
    # Host timing: the live renderer only, optimised and without sanitizers so the microseconds mean something.
    subprocess.run(['cc','-std=c11', '-D_POSIX_C_SOURCE=200809L','-Wall','-Wextra','-Werror','-O2','-DDEVICE_LAYOUT_BENCH=1',
        '-DDEVICE_LAYOUT_BASELINE82=1','-DLAYOUT_PULSE_REAL_CLOCK=1','-I',str(native),'-I',str(Path(__file__).resolve().parent),
        str(out/'bench.c'),*[str(native/f) for f in natives],'-o',str(out/'pulse'),'-lm'],check=True)
    printed=subprocess.run([str(out/'pulse')],check=True,capture_output=True,text=True).stdout
    print(printed,end='')
    found={m[1]:{k:int(v) for k,v in re.findall(r'(\w+)=(\d+)',m[2])}
           for m in re.finditer(r'^(PULSE|PETFRAME_NORING|PETFRAME|FULL ring=[01]) (.*)$',printed,re.M)}
    assert sorted(found)==['FULL ring=0','FULL ring=1','PETFRAME','PETFRAME_NORING','PULSE'],printed
    pet,bare=found['PETFRAME'],found['PETFRAME_NORING']
    # The pet moves on that clock, with the Needs you row and without it.
    assert pet['rects']>0 and bare['rects']>0,printed
    # A pulse step damages the whole 466x466 glass: the cost the PM accepted.
    assert found['PULSE']['damaged']==217156,printed
    # The solid ring and the pill add no damage to a pet frame.
    assert (pet['rects'],pet['damaged'])==(bare['rects'],bare['damaged']),printed
