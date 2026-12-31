"""The switch between the dial's two faces, in ui_habitat.c's own functions, with Chief's real face behind it and what it draws, and the store of
today's custom pets, which has to make room for it.
usage: chief_switch_check.py <chief objects>..."""
from pathlib import Path
import os
import re
import struct
import subprocess
import sys
import tempfile
import zlib

here = Path(__file__).resolve().parent
native = here / '../main/ui/habitat'
source = (native / 'ui_habitat.c').read_text()


def function(name):
    m = (re.search(r'^\S[^\n]*\b' + name + r'\([^;\n]*\) \{[^\n]*\}', source, re.M) or
         re.search(r'^\S[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S))
    assert m, name
    return m.group(0) + '\n'


def pack():
    """A custom pet of nearly 1 MB, the most the store takes (cli/src/cable/pets/pack.ts)."""
    frames = b''
    for rows in [255] * 15 + [215]:
        frames += bytes([255, rows, 1]) + b''.join(struct.pack('<H', y * 257) for y in range(rows)) + (b'\0\xff' + b'\1' * 255) * rows
    body = struct.pack('<B2H2H', 2, 0, 0xffff, 255, 255) + struct.pack('<BH', 1, 0) * 3 + struct.pack('<BHhh', 0, 0, 0, 0) * 4 + struct.pack('<H', 16) + frames
    return b'HPET\1\0' + bytes.fromhex('0102030405060708') + struct.pack('<II', 22 + len(body), zlib.crc32(body)) + body


code = r'''
#include "faces.h"
#include "glass.h"
#include "chief_face.h"
#include "pet_store.h"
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
// The PSRAM: what is left of it, for Chief's room and for the pets (pet_store.c's allocations are these too).
static size_t heap_left = 64 << 20;
void *psram_take(size_t n, size_t size);
void psram_free(void *p);
void *psram_take(size_t n, size_t size)
{
    if (n * size > heap_left) return NULL;
    size_t *p = calloc(1, 16 + n * size);
    assert(p);
    heap_left -= *p = n * size;
    return (char *)p + 16;
}
void psram_free(void *p) { if (p) { size_t *at = (size_t *)((char *)p - 16); heap_left += *at; free(at); } }
static void *heap_caps_calloc(size_t n, size_t size, int caps) { assert(caps == MALLOC_CAP_SPIRAM); return room = full ? NULL : psram_take(n, size); }
static bool painting;   // a picture of today's face, by the render task
static unsigned drops;
static void habitat_pictures_drop(void (*let_go)(void)) { assert(locks); painting = false; drops++; let_go(); }   // it waits for the picture
static size_t heap_caps_get_largest_free_block(int caps) { (void)caps; return 7; }
static void heap_caps_free(void *p) { psram_free(p); }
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
             'ui_chief_welcome', 'ui_chief_unlinked', 'ui_chief_may_name', 'ui_custom_pets', 'ui_button_quick', 'ui_button_pressed', 'ui_button_released', 'ui_button_held']:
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
// The cable: a pet as the computer sends it, and the render task's next picture, which has it.
static bool send_pet(const char *path)
{
    static uint8_t b[PET_STORE_MAX_BYTES];
    FILE *f = fopen(path, "rb");
    assert(f);
    const size_t n = fread(b, 1, sizeof b, f);
    fclose(f);
    assert(n > 1000000 && n < sizeof b);
    if (!pet_store_offer("0102030405060708", (uint32_t)n, (uint32_t)b[18] | (uint32_t)b[19] << 8 | (uint32_t)b[20] << 16 | (uint32_t)b[21] << 24)) return false;
    assert(pet_store_slice(b, n) && !pet_store_finish());
    pet_store_release_frame();
    return true;
}
static void pets_make_room(const char *path)
{
    // There is memory for Chief's face, or for the pet.
    const size_t all = heap_left;
    heap_left = chief_face_size() + 400000;
    if (heap_left < 1100000) heap_left = 1100000;
    const size_t both = heap_left;
    pet_store_map("0102030405060708", NULL, NULL, 0);
    assert(ui_custom_pets() && send_pet(path) && pet_store_lookup("claude") && heap_left < chief_face_size());
    painting = true;
    ui_chief_welcome(true, true);   // the pet goes, once nothing draws it, and he has his memory
    assert(habitat_chief_shown() && !painting && drops && !pet_store_lookup("claude") && heap_left == both - chief_face_size());
    assert(!ui_custom_pets());      // and none is asked for
    ui_chief_welcome(false, true);
    assert(!ui_custom_pets());      // his memory is not free yet: a pet would find none
    habitat_chief_let_go();
    assert(ui_custom_pets() && heap_left == both && send_pet(path) && pet_store_lookup("claude"));   // asked for again, and back
    // There is too little for him even so: today's face stays, and asks for its pet again.
    full = true; said_no = 0; changes = 0; ui_chief_welcome(true, true); full = false;
    assert(said_no == 1 && changes && !pet_store_lookup("claude") && ui_custom_pets() && send_pet(path) && pet_store_lookup("claude"));
    ui_chief_welcome(false, false);
    pet_store_clear(); assert(heap_left == both);
    heap_left = all; aborts = news = notifies = said_no = 0; room = NULL;
    chief_face_test_later = NULL;
}
int main(int argc, char **argv)
{
    assert(argc == 2);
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
    ui_chief_welcome(false, true); habitat_chief_let_go();
    pets_make_room(argv[1]);
    puts("chief switch: no Chief, no memory, he comes, an update, the side button, he goes, the cable goes, today's face again, the custom pets make room PASS");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-chief-switch-') as folder:
    folder = Path(folder)
    (folder / 'switch.c').write_text(code)
    (folder / 'pet.hpet').write_bytes(pack())
    (folder / 'psram.h').write_text('''#include <stddef.h>
void *psram_take(size_t n, size_t size);
void psram_free(void *p);
#define PET_MALLOC(n) psram_take(1, (n))
#define PET_CALLOC(n, s) psram_take((n), (s))
#define PET_FREE(p) psram_free(p)
''')
    flags = ['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g', '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
             '-I', str(native), '-I', str(here / '../main'), '-I', str(here / '../main/chief')]
    subprocess.run([*flags, '-include', str(folder / 'psram.h'), '-c', '-o', str(folder / 'pet_store.o'), str(here / '../main/pet_store.c')], check=True)
    subprocess.run([*flags, '-o', str(folder / 'switch'), str(folder / 'switch.c'), str(folder / 'pet_store.o'), str(native / 'faces.c'),
                    *sys.argv[1:], '-lm'], check=True)
    subprocess.run([str(folder / 'switch'), str(folder / 'pet.hpet')], check=True)
