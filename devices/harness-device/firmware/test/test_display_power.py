"""Run the production render loop with deterministic cross-task power interleavings."""
from pathlib import Path
import os
import re
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
path = Path(os.environ.get('DISPLAY_SOURCE', root / 'main/ui/habitat/display_habitat.c'))
source = path.read_text()


def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;\n]*\) \{[^\n]*\}', source, re.M)
    if not match:
        match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match.group(0) + '\n'


code = r'''
#include "terminal.h"
#include "chief_face.h"
#include "chief_times.h"
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <setjmp.h>
static atomic_bool asleep, force_frame;
static atomic_uint last_activity;
static atomic_uint requested_brightness = 40;
static atomic_bool dimmed;
static unsigned level_set;
#define ESP_LOGI(...) ((void)0)
static int esp_lcd_panel_co5300_set_brightness(int p, unsigned level) { (void)p; assert(level <= 100); level_set = level; return 0; }
static ht_scene_t scenes[2];
static bool painted, chief_drawn;
// Chief's face: whether it is up, what it drew and in which order with the lock.
static bool chief_up, locked;
static unsigned chief_takes, chief_wholes, chief_frames, let_go;
static void (*power_cb)(bool);
static uint32_t clock_ms;
static unsigned frames, ticks, waits, locks, sleeps, wakes, full_frames, notifications;
static unsigned stop_after;
static int mode;
static bool panel_on = true;
static int panel, render_guard;
static jmp_buf finished;
enum { RENDER_MODEL, RENDER_POWER, RENDER_DAMAGE, RENDER_RASTER, RENDER_DMA,
       RENDER_SUBMIT, RENDER_HEALTH, RENDER_WAIT };
typedef struct { void (*callback)(void *); const char *name; } esp_timer_create_args_t;
#define pdTRUE 1
#define pdMS_TO_TICKS(n) (n)
#define ESP_ERROR_CHECK(expr) assert((expr) == 0)
static int esp_task_wdt_add(void *p) { (void)p; return 0; }
static int esp_task_wdt_reset(void) { return 0; }
static int esp_timer_create(const esp_timer_create_args_t *a, int *out) {
    assert(a->callback && a->name); *out=1; return 0;
}
static int esp_timer_start_periodic(int timer, int us) { assert(timer && us==1000000); return 0; }
static void render_watch(void *arg) { (void)arg; }
static void render_progress(unsigned stage) { assert(stage<=RENDER_WAIT); }
static uint32_t now_ms(void) { return clock_ms; }
static void heartbeat(void) {}
static void habitat_render_notify(void) { notifications++; }
static void display_wake(void);
static void display_sleep(void);
static void display_bump_activity(void);
static bool display_is_asleep(void) { return atomic_load(&asleep); }
static void power(bool on) { if(on) wakes++; else sleeps++; }
static void display_lock(void) { locks++; locked=true; }
static bool leaves;   // a welcome without Chief waits for the lock, and has it as soon as it is free
static void display_unlock(void) { locked=false; if (leaves) leaves=chief_up=false; }
// Taken by the render task from the moment it has today's picture until that is painted, and by whoever takes away what it is drawn from.
static int picture_lock;
static bool picture_held;
#define portMAX_DELAY 0
static void xSemaphoreTake(int lock, int wait) { (void)lock; (void)wait; assert(locked && !picture_held); picture_held=true; }
static void xSemaphoreGive(int lock) { (void)lock; assert(picture_held); picture_held=false; }
static unsigned scene_clears, drops;
void ht_scene_clear(ht_scene_t *scene, uint16_t color) { assert(picture_held && !color); memset(scene, 0, sizeof *scene); scene_clears++; }
static void drop(void) { assert(picture_held); drops++; }
static void habitat_tick(void) { ticks++; }
static bool habitat_scene_take(ht_scene_t *out) { (void)out; return mode==4 || mode==5; }
static uint32_t habitat_next_wake_ms(void) { assert(!chief_up); return 1000; }
static bool habitat_chief_shown(void) { assert(locked); return chief_up; }
static void habitat_chief_let_go(void) { assert(locked); let_go++; }
bool chief_face_take(uint32_t now, bool whole) { assert(locked && chief_up && now==clock_ms); chief_takes++; chief_wholes+=whole; return whole || mode==6; }
static unsigned chief_darks;
uint32_t chief_face_dark(void) { assert(locked && chief_up); chief_darks++; return 1000; }
uint32_t chief_face_wake_ms(uint32_t now) { assert(locked && chief_up); (void)now; return 33; }
int chief_face_changed(bool whole, chief_part_t part[CHIEF_PARTS_MAX]) {
    assert(!locked); clock_ms+=mode==6 ? 50 : 10; part[0]=(chief_part_t){0,0,whole ? HT_WIDTH : 2,whole ? HT_HEIGHT : 2}; return 1;
}
const char *chief_face_screen(void) { assert(locked && chief_up); return "brief"; }
bool chief_face_making(void) { return false; }
static int64_t esp_timer_get_time(void) { return (int64_t)clock_ms * 1000; }
// What the log says of the memory takes a while: never while the model waits for the lock.
static void ram_telemetry_checkpoint(const char *at) { assert(!locked && at); }
static void ram_telemetry_stacks(void) { assert(!locked); }
static uint32_t due;   // how long the render task waits
static int esp_lcd_panel_disp_on_off(int p, bool on) {
    (void)p; panel_on=on;
    // Power input arrives after the renderer sampled asleep, during panel OFF.
    if (!on && mode==1) display_wake();
    return 0;
}
void ht_damage(const ht_scene_t *before, const ht_scene_t *after, ht_damage_t *out) {
    assert(after); memset(out,0,sizeof *out);
    if (!before) { out->count=1; out->pixels=HT_WIDTH*HT_HEIGHT; full_frames++; }
}
static uint32_t paint(const ht_scene_t *scene, const ht_damage_t *damage) {
    assert(!locked && picture_held == !chief_up && panel_on && damage->count && !scene == chief_up);
    if (chief_up) { assert(damage->pixels==(uint32_t)damage->rect[0].w*damage->rect[0].h); chief_frames++; } else frames++;
    return 0;
}
static unsigned ulTaskNotifyTake(int clear, uint32_t timeout) {
    assert(clear && timeout<=1000 && !picture_held); due=timeout;
    if (++waits==stop_after) longjmp(finished,1);
    // Normal idle wake follows a quiet/asleep iteration, with no fresh model.
    if (mode==3 && waits==1) display_wake();
    if (mode==7 && waits==1) chief_up=true;   // he is back before the next pass
    return 0;
}
'''
code += re.search(r'^#define DISPLAY_REST_PERCENT.*\n', (path.parent.parent / 'display.h').read_text(), re.M).group(0)
for name in ['elapsed_since', 'display_bump_activity', 'display_idle_ms', 'display_dim', 'display_sleep', 'display_wake', 'chief_pass', 'habitat_pictures_drop', 'render_task']:
    code += function(name)
code += r'''
static void run(int which, uint32_t now, uint32_t activity, bool sleep, unsigned loops) {
    mode=which; clock_ms=now; atomic_store(&last_activity,activity);
    atomic_store(&asleep,sleep); atomic_store(&force_frame,false);
    memset(scenes,0,sizeof scenes); painted=mode!=4; panel_on=true; power_cb=power;
    chief_drawn=false; chief_takes=chief_wholes=chief_frames=let_go=0;
    frames=ticks=waits=locks=sleeps=wakes=full_frames=notifications=0;
    stop_after=loops;
    if (!setjmp(finished)) render_task(NULL);
    assert(waits==loops);
}
int main(void) {
    run(4,1000,1000,false,1); assert(frames==1);
    run(5,1000,1000,true,1); assert(!frames);
    // A wake between power sampling and force-frame consumption must survive.
    run(1,1000,1000,true,2);
    assert(!display_is_asleep() && panel_on && wakes==1);
    assert(frames==1 && full_frames==1);
    // Still/quiet screens repaint on wake even when the scene never changes.
    run(3,1000,1000,true,2);
    assert(frames==1 && full_frames==1 && panel_on);
    // The renderer never turns the glass off by itself (glass.c says when), however long nobody touched it.
    run(0,UINT32_MAX/2,0,false,1); assert(!display_is_asleep() && !sleeps && locks==1);
    atomic_store(&last_activity,UINT32_MAX-100); clock_ms=200; assert(display_idle_ms()==301);   // over the wrap
    // The resting clock's light: the panel at 15 %, or where the person set it lower, and back.
    run(0,1000,1000,false,1); assert(level_set==40);
    display_dim(true); assert(notifications==1); display_dim(true); assert(notifications==1);
    run(0,1000,1000,false,1); assert(level_set==15);
    atomic_store(&requested_brightness,9); run(0,1000,1000,false,1); assert(level_set==9);
    atomic_store(&requested_brightness,40); display_dim(false); run(0,1000,1000,false,1); assert(level_set==40);
    display_sleep();
    // Repeated requests are idempotent; no extra callbacks/notifications.
    unsigned n=notifications, s=sleeps, w=wakes;
    display_sleep(); assert(notifications==n && sleeps==s);
    display_wake(); display_wake(); assert(notifications==n+1 && wakes==w+1);
    // Chief's face: drawn whole as it comes, then what changed; today's is not drawn, but its clock runs on.
    chief_up=true; run(0,1000,1000,false,3);
    assert(chief_takes==3 && chief_wholes==1 && chief_frames==1 && !frames && ticks==3 && let_go==3 && due==33);
    // A late picture leaves less of the wait, and never none.
    run(6,1000,1000,false,3); assert(chief_frames==3 && due==1);
    // Dark, nothing of it is worked out; the wake draws it whole.
    run(0,1000,1000,true,2); assert(!chief_takes && !chief_frames && chief_darks==2 && due==1000);   // his rules go on in the dark
    run(3,1000,1000,true,2); assert(chief_takes==1 && chief_wholes==1 && chief_frames==1);
    // Today's face comes back: whole, though nothing on it is new.
    chief_up=false; run(0,1000,1000,false,1); assert(!frames);
    chief_drawn=true; stop_after=1; waits=0; if (!setjmp(finished)) render_task(NULL);
    assert(frames==1 && full_frames==1 && !chief_drawn);
    // He goes between the look at whose face it is and his picture: nothing of him is asked any more, and the next pass draws today's face whole.
    leaves=chief_up=true; run(0,1000,1000,false,1); assert(!chief_up && !chief_takes && !chief_frames && !frames && due==1);
    leaves=chief_up=true; run(0,1000,1000,false,2); assert(!chief_takes && frames==1 && full_frames==1 && !chief_drawn);
    // In the dark as well, where his rules would go on.
    chief_darks=0; leaves=chief_up=true; run(0,1000,1000,true,1); assert(!chief_up && !chief_darks && !frames);
    // Or his, where he is back by then: the glass has none of it yet.
    leaves=chief_up=true; run(7,1000,1000,false,2); assert(chief_takes==1 && chief_wholes==1 && chief_frames==1 && !frames);
    chief_up=chief_drawn=false;
    // What today's pictures are drawn from goes: not under one that is being painted, none is kept that points at it, and the next is drawn whole.
    run(4,1000,1000,false,1); memset(scenes,1,sizeof scenes); full_frames=0;
    display_lock(); habitat_pictures_drop(drop); display_unlock();
    static const ht_scene_t none;
    assert(drops==1 && scene_clears==2 && !picture_held && !memcmp(&scenes[0],&none,sizeof none) && !memcmp(&scenes[1],&none,sizeof none));
    stop_after=1; waits=0; if (!setjmp(finished)) render_task(NULL);
    assert(full_frames==1);
    puts("Display power: production render-loop wake/repaint race, quiet wake, no sleep of its own, the resting light, Chief's face in its place PASS");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-display-power-') as folder:
    folder = Path(folder)
    (folder / 'power.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
                    '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
                    '-I', str(root / 'main/ui/habitat'), '-I', str(root / 'main/chief'), str(folder / 'power.c'),
                    '-o', str(folder / 'power')], check=True)
    subprocess.run([str(folder / 'power')], check=True)
