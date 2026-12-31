"""The switch between the dial's two faces, in ui_habitat.c's own functions, with Chief's real face behind it and what it draws.
usage: chief_switch_check.py <chief objects>..."""
from pathlib import Path
import os
import re
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
native = here / '../main/ui/habitat'
source = (native / 'ui_habitat.c').read_text()


def function(name):
    m = (re.search(r'^\S[^\n]*\b' + name + r'\([^;\n]*\) \{[^\n]*\}', source, re.M) or
         re.search(r'^\S[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S))
    assert m, name
    return m.group(0) + '\n'


code = r'''
#include "faces.h"
#include "glass.h"
#include "chief_face.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef enum { HOME, OTA } view_t;
typedef enum { A_NONE, A_VOICE_ABORT } action_kind_t;
typedef struct { action_kind_t kind; } action_t;
static struct { view_t view; bool voice_open, voice_waiting; uint32_t last_touch; } s;
static ht_faces_t faces;
static ht_glass_t glass;
static bool sending, full, pressed_woke;
static uint32_t glass_unlocked;
static uint32_t now = 1000;
static uint32_t ms(void) { return now; }
static unsigned boots, releases;
static void ui_boot_pressed(bool woke) { boots++; pressed_woke = woke; }
static void ui_boot_released(void) { releases++; }
static unsigned aborts, news, changes, notifies, touches, cancels, locks, said_no;
static void *room;
static void display_lock(void) { locks++; }
static void display_unlock(void) { locks--; }
static bool audio_client_active(void) { return sending; }
static bool fw_update_active(void) { return false; }
static void dispatch(action_t a) { assert(locks && a.kind == A_VOICE_ABORT); aborts++; s.voice_open = sending = false; }
static void glass_news(void) { news++; }
static void change(void) { changes++; }
static void habitat_render_notify(void) { notifies++; }
static void habitat_touch(bool down, int x, int y, uint32_t now) { (void)down; (void)x; (void)y; (void)now; touches++; }
static void habitat_touch_cancel(void) { cancels++; }
#define MALLOC_CAP_SPIRAM 1
static void *heap_caps_calloc(size_t n, size_t size, int caps) { assert(caps == MALLOC_CAP_SPIRAM); return room = full ? NULL : calloc(n, size); }
static size_t heap_caps_get_largest_free_block(int caps) { (void)caps; return 7; }
static void heap_caps_free(void *p) { free(p); }
#define ESP_LOGI(...) ((void)0)
static char line[160];
#define ESP_LOGW(tag, ...) (said_no++, snprintf(line, sizeof line, __VA_ARGS__), assert(strstr(line, "no PSRAM for Chief's")))
void model_chief(void *room, bool there);
extern void (*chief_face_test_later)(void *);   // the task that chief_face.c has begun
extern bool chief_face_test_no_task;
const char *model_asked(void *room);
bool model_linked(const void *room), model_talks(const void *room), model_down(const void *room);
'''
for name in ['glass_busy', 'chief_room', 'habitat_chief_shown', 'habitat_chief_let_go', 'habitat_face_touch_cancel', 'habitat_face_touch',
             'ui_chief_welcome', 'ui_chief_unlinked', 'ui_chief_may_name', 'ui_button_quick', 'ui_button_pressed', 'ui_button_released', 'ui_button_held']:
    code += function(name)
code += r'''
enum { SIDE = 466 };
static uint16_t glass_px[SIDE * SIDE], whole_px[SIDE * SIDE];   // the glass, written by what changed alone
// The render task's part. How much light is on the glass; what changed must be all that did.
static unsigned long draw(bool whole)
{
    static uint16_t px[SIDE * SIDE];
    chief_part_t part[CHIEF_PARTS_MAX];
    if (chief_face_take(now, whole)) {
        const int n = chief_face_changed(whole, part);
        assert(!whole || n);
        for (int i = 0; i < n; i++) {
            chief_face_raster(part[i], px);
            for (int y = 0; y < part[i].h; y++)
                memcpy(glass_px + (part[i].y + y) * SIDE + part[i].x, px + y * part[i].w, (size_t)part[i].w * sizeof *px);
        }
        chief_face_raster((chief_part_t){0, 0, SIDE, SIDE}, whole_px);
        assert(!memcmp(glass_px, whole_px, sizeof whole_px));
    }
    unsigned long light = 0;
    for (int i = 0; i < SIDE * SIDE; i++) {
        const uint16_t v = __builtin_bswap16(glass_px[i]);
        light += (v >> 11) + (v >> 6 & 31) + (v & 31);
    }
    return light;
}
static unsigned long after(uint32_t ms)
{
    for (const uint32_t end = now + ms; now < end;) {
        const uint32_t wake = chief_face_wake_ms(now);
        assert(wake && wake <= 1000);
        now += wake;
        draw(false);
    }
    return draw(false);
}
static void tap(int x, int y)
{
    now += 1000; habitat_face_touch(true, x, y, now);
    now += 40;   habitat_face_touch(false, x, y, now);
}
int main(void)
{
    // A computer without Chief: nothing is taken, and every touch is today's.
    ui_chief_welcome(false, true); ui_chief_welcome(false, false);
    assert(!room && !habitat_chief_shown() && !news && !notifies);
    tap(233, 233); habitat_face_touch_cancel(); ui_chief_unlinked(); habitat_chief_let_go();
    assert(touches == 2 && cancels == 1 && !glass.chief && !chief_face_test_later);

    // The side button is today's, and waits for its poll.
    assert(!ui_button_quick());
    ui_button_pressed(true); assert(boots == 1 && pressed_woke); ui_button_released(); assert(releases == 1);
    ui_button_pressed(false); assert(boots == 2 && !pressed_woke); ui_button_held();

    // No memory: today's face, said once.
    full = true; ui_chief_welcome(true, true); ui_chief_welcome(true, false);
    assert(!habitat_chief_shown() && said_no == 1 && !news);
    // The greeting that does not name him any more is answered: as a new session, once.
    assert(!ui_chief_may_name(true) && ui_chief_welcome(false, false) && !ui_chief_welcome(false, false) && ui_chief_may_name(false));
    ui_chief_unlinked(); full = false; assert(!chief_face_test_later);

    // No memory for the task that works out his light: his face, dark, and it is tried again as he comes the next time.
    chief_face_test_no_task = true; ui_chief_welcome(true, true); assert(habitat_chief_shown() && !chief_face_test_later);
    (void)draw(true); chief_face_test_no_task = false;
    ui_chief_welcome(false, true); habitat_chief_let_go(); assert(!habitat_chief_shown() && !faces.room);
    aborts = news = 0;

    // He is there. A microphone that today's face opened is shut: nothing on his would show it.
    s.voice_open = true; ui_chief_welcome(true, true);
    assert(habitat_chief_shown() && aborts == 1 && news == 1 && glass.chief && notifies && model_linked(room));
    // His light is worked out in a task of its own. A second welcome begins no second one, and he may go and come back before it is through.
    const unsigned long dark = draw(true);
    void (*begun)(void *) = chief_face_test_later; assert(begun);
    chief_face_test_later = NULL; ui_chief_welcome(true, false); ui_chief_welcome(true, true); assert(!chief_face_test_later);
    ui_chief_welcome(false, true); habitat_chief_let_go(); assert(!faces.room && !glass_busy());
    ui_chief_welcome(true, true); assert(habitat_chief_shown() && !chief_face_test_later && draw(true) == dark && after(300) == dark);
    begun(NULL); aborts = 1; news = 1;
    const unsigned long none = after(200);          // drawn anew by itself. The wire has not said that he is there: the light is off
    assert(none > dark);
    model_chief(room, true);
    const unsigned long rests = after(1000);
    assert(rests > none + none / 4);
    assert(!glass_busy());
    touches = 0; tap(233, 233);
    assert(!touches && model_talks(room));
    assert(glass_busy());   // an open talk keeps the glass lit where the computer is locked, as one with today's face does
    after(100);
    void *was = room;
    ui_chief_welcome(true, false); ui_chief_welcome(true, true);
    assert(room == was && model_talks(room) && aborts == 1 && news == 1);

    // An update takes the glass and the finger that is on it; after it his face is as it was.
    habitat_face_touch(true, 233, 233, now += 1000); assert(model_down(room));
    s.view = OTA; assert(!habitat_chief_shown());
    habitat_face_touch(true, 233, 233, now += 10); assert(!model_down(room) && !touches);
    s.view = HOME; assert(habitat_chief_shown());
    habitat_face_touch(false, 233, 233, now += 10); assert(!touches && model_talks(room));
    habitat_face_touch(true, 233, 233, now += 1000); habitat_face_touch_cancel(); assert(!model_down(room));

    // The side button: his alone. What today's hidden face would do by it, setting a card aside, does not happen.
    if (model_talks(room)) tap(233, 233);
    after(2000); (void)model_asked(room); boots = releases = 0;
    assert(ui_button_quick());
    ui_button_pressed(false); assert(model_talks(room) && !strcmp(model_asked(room), "o"));   // at the press
    now += 100; ui_button_released(); assert(model_talks(room) && !*model_asked(room));
    now += 1000; ui_button_pressed(false); assert(!model_talks(room) && !strcmp(model_asked(room), "x"));   // as a tap: nobody was heard
    ui_button_released();
    // Held: what it opened is thrown away, also where an update has come over it.
    for (int update = 0; update < 2; update++) {
        after(2000); ui_button_pressed(false); assert(!strcmp(model_asked(room), "o"));
        s.view = update ? OTA : HOME; now += 800; ui_button_held(); s.view = HOME;
        assert(!model_talks(room) && !strcmp(model_asked(room), "x"));
    }
    // On a dark glass a press wakes, and that is all.
    after(2000); ui_button_pressed(true); assert(!model_talks(room) && !*model_asked(room)); ui_button_released();
    // The update's page has today's button; a press ends on the face it began on, or nowhere.
    s.view = OTA; assert(!ui_button_quick()); ui_button_pressed(false); assert(boots == 1 && !model_talks(room)); ui_button_released(); assert(releases == 1);
    ui_button_pressed(false); s.view = HOME; ui_button_released(); assert(boots == 2 && releases == 1 && !model_talks(room));
    ui_button_pressed(false); s.view = OTA; ui_button_released(); s.view = HOME; assert(boots == 2 && releases == 1);
    now += 1000; ui_button_pressed(false); ui_button_released(); (void)model_asked(room); assert(!model_talks(room));

    // He goes in the session, and then the cable: his face stays, and its light is off. It stops where it was, so it is not that first picture.
    model_chief(room, false); after(1000);
    ui_button_pressed(false); ui_button_released(); assert(!model_talks(room) && !*model_asked(room)); after(1000);   // the light says that he is away
    assert(habitat_chief_shown() && draw(true) <= none);
    model_chief(room, true); after(1000); assert(!model_talks(room));   // and the press from before does not open it as he is back
    ui_chief_unlinked(); after(1000);
    assert(habitat_chief_shown() && !model_linked(room) && draw(true) <= none);
    habitat_chief_let_go(); assert(faces.room);

    // The next computer has none: today's face, drawn anew, and the memory is free.
    changes = 0; news = 1; ui_chief_welcome(false, true);
    assert(!habitat_chief_shown() && !glass.chief && changes == 1 && news == 2 && faces.room);
    habitat_chief_let_go(); assert(!faces.room);
    tap(233, 233); assert(touches == 2 && !locks);
    // And he once more: all that is his is there already.
    ui_chief_welcome(true, true); assert(!chief_face_test_later && draw(true) > dark);
    puts("chief switch: no Chief, no memory, he comes, an update, the side button, he goes, the cable goes, today's face again PASS");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-chief-switch-') as folder:
    folder = Path(folder)
    (folder / 'switch.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
                    '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'), '-I', str(native), '-I', str(here / '../main/chief'),
                    '-o', str(folder / 'switch'), str(folder / 'switch.c'), str(native / 'faces.c'), *sys.argv[1:], '-lm'], check=True)
    subprocess.run([str(folder / 'switch')], check=True)
