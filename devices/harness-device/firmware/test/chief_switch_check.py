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
static void habitat_touch(bool down, int x, int y, uint32_t at) { (void)down; (void)x; (void)y; (void)at; touches++; }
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
void model_chief(bool there);
extern void (*chief_face_test_later)(void *);   // the task that chief_face.c has begun
extern bool chief_face_test_no_task;
bool model_linked(void), model_talks(void), model_down(void), model_there(void), model_tapped(void);
void model_talk(bool on);
extern bool chief_host_speaks;
extern uint32_t chief_host_ms;   // the clock of the board
#define now chief_host_ms
const char *model_sent(void);
void model_mic(void), model_front(const char *app);
const char *model_app(void);
bool model_live(void), model_key(const char *id, int *x, int *y);
extern char chief_host_begun[];   // the last voice.begin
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
static void to_live(void)
{
    for (int x = 380; x >= 120; x -= 52) habitat_face_touch(true, x, 233, now += 16);
    habitat_face_touch(false, 120, 233, now += 16);
    after(1000);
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
    ui_chief_welcome(true, true, false);   // the pet goes, once nothing draws it, and he has his memory
    assert(habitat_chief_shown() && !painting && drops && !pet_store_lookup("claude") && heap_left == both - chief_face_size());
    assert(!ui_custom_pets());      // and none is asked for
    ui_chief_welcome(false, true, false);
    assert(!ui_custom_pets());      // his memory is not free yet: a pet would find none
    habitat_chief_let_go();
    assert(ui_custom_pets() && heap_left == both && send_pet(path) && pet_store_lookup("claude"));   // asked for again, and back
    // There is too little for him even so: today's face stays, and asks for its pet again.
    full = true; said_no = 0; changes = 0; ui_chief_welcome(true, true, false); full = false;
    assert(said_no == 1 && changes && !pet_store_lookup("claude") && ui_custom_pets() && send_pet(path) && pet_store_lookup("claude"));
    ui_chief_welcome(false, false, false);
    pet_store_clear(); assert(heap_left == both);
    heap_left = all; aborts = news = notifies = said_no = 0; room = NULL;
    chief_face_test_later = NULL;
}
int main(int argc, char **argv)
{
    assert(argc == 2);
    now = 1000;
    // A computer without Chief: nothing is taken, and every touch is today's.
    ui_chief_welcome(false, true, false); ui_chief_welcome(false, false, false);
    assert(!room && !habitat_chief_shown() && !news && !notifies);
    tap(233, 233); habitat_face_touch_cancel(); ui_chief_unlinked(); habitat_chief_let_go();
    assert(touches == 2 && cancels == 1 && !glass.chief && !chief_face_test_later);

    // The side button is today's, and waits for its poll.
    assert(!ui_button_quick());
    ui_button_pressed(true); assert(boots == 1 && pressed_woke); ui_button_released(); assert(releases == 1);
    ui_button_pressed(false); assert(boots == 2 && !pressed_woke); ui_button_held();

    // No memory: today's face, said once.
    full = true; ui_chief_welcome(true, true, false); ui_chief_welcome(true, false, false);
    assert(!habitat_chief_shown() && said_no == 1 && !news);
    // The greeting that does not name him any more is answered: as a new session, once.
    assert(!ui_chief_may_name(true) && ui_chief_welcome(false, false, false) && !ui_chief_welcome(false, false, false) && ui_chief_may_name(false));
    ui_chief_unlinked(); full = false; assert(!chief_face_test_later);

    // No memory for the task that works out his light: his face, dark, and it is tried again as he comes the next time.
    chief_face_test_no_task = true; ui_chief_welcome(true, true, false); assert(habitat_chief_shown() && !chief_face_test_later);
    (void)draw(true); chief_face_test_no_task = false;
    ui_chief_welcome(false, true, false); habitat_chief_let_go(); assert(!habitat_chief_shown() && !faces.room);
    aborts = news = 0;

    // He is there. A microphone that today's face opened is shut: nothing on his would show it.
    s.voice_open = true; ui_chief_welcome(true, true, false);
    assert(habitat_chief_shown() && aborts == 1 && news == 1 && glass.chief && notifies && model_linked());
    // His light is worked out in a task of its own. A second welcome begins no second one, and he may go and come back before it is through.
    const unsigned long dark = draw(true);
    void (*begun)(void *) = chief_face_test_later; assert(begun);
    chief_face_test_later = NULL; ui_chief_welcome(true, false, false); ui_chief_welcome(true, true, false); assert(!chief_face_test_later);
    ui_chief_welcome(false, true, false); habitat_chief_let_go(); assert(!faces.room && !glass_busy());
    ui_chief_welcome(true, true, false); assert(habitat_chief_shown() && !chief_face_test_later && draw(true) == dark && after(300) == dark);
    begun(NULL); aborts = 1; news = 1;
    const unsigned long none = after(200);          // drawn anew by itself. The wire has not said that he is there: the light is off
    assert(none > dark);
    model_chief(true);
    const unsigned long rests = after(1000);
    assert(rests > none + none / 4);
    assert(!glass_busy());
    touches = 0; tap(233, 233);
    assert(!touches && model_tapped() && !strcmp(chief_face_screen(), "chief")); model_talk(true);
    assert(!strcmp(chief_face_screen(), "talk"));   // for the log
    after(100);
    void *was = room;
    ui_chief_welcome(true, false, false); ui_chief_welcome(true, true, false);
    assert(room == was && model_talks() && aborts == 1 && news == 1);

    // An update takes the glass and the finger that is on it; after it his face is as it was.
    habitat_face_touch(true, 233, 233, now += 1000); assert(model_down());
    s.view = OTA; assert(!habitat_chief_shown());
    habitat_face_touch(true, 233, 233, now += 10); assert(!model_down() && !touches);
    s.view = HOME; assert(habitat_chief_shown());
    habitat_face_touch(false, 233, 233, now += 10); assert(!touches && model_talks());
    habitat_face_touch(true, 233, 233, now += 1000); habitat_face_touch_cancel(); assert(!model_down());

    // The side button: his alone. What today's hidden face would do by it, setting a card aside, does not happen. What they say goes the whole way:
    // through pro_app and the recorder, onto the cable.
    model_talk(false); model_mic(); after(2000); (void)model_sent(); boots = releases = 0;
    assert(!glass_busy() && ui_button_quick());
    ui_button_pressed(false); assert(model_talks() && !strcmp(model_sent(), "o") && strstr(chief_host_begun, "\"agentId\":\"@chief\""));   // at the press
    assert(glass_busy());   // an open talk keeps the glass lit where the computer is locked, as one with today's face does
    now += 100; ui_button_released(); assert(model_talks() && !*model_sent());
    now += 1000; ui_button_pressed(false); assert(!model_talks() && !strcmp(model_sent(), "x") && !glass_busy());   // as a tap: nobody was heard
    ui_button_released();
    // Held: what it opened is thrown away, also where an update has come over it.
    for (int update = 0; update < 2; update++) {
        after(2000); ui_button_pressed(false); assert(!strcmp(model_sent(), "o"));
        s.view = update ? OTA : HOME; now += 800; ui_button_held(); s.view = HOME;
        assert(!model_talks() && !strcmp(model_sent(), "x"));
    }
    // A note that records on LIVE is thrown away, and then he listens, once the recorder has let go of it. Another app that came to the front while it
    // recorded has waited for its end: LIVE is of that one then, and their talk with him goes on. Held, that sends nothing either.
    int x = 0, y = 0;
    model_front("vscode"); after(2000); to_live();
    assert(model_live() && !strcmp(model_app(), "vscode") && model_key("a01", &x, &y)); tap(x, y);
    assert(!strcmp(model_sent(), "o") && strstr(chief_host_begun, "\"to\":\"a01\"") && glass_busy());
    model_front("codex"); after(1000);
    assert(!strcmp(model_app(), "vscode") && model_key("a01", &x, &y) && glass_busy() && !*model_sent());
    ui_button_pressed(false); assert(!model_live() && !strcmp(model_sent(), "x"));
    after(200); assert(model_talks() && !strcmp(model_sent(), "o") && !strstr(chief_host_begun, "\"to\"") && !strcmp(model_app(), "codex"));
    now += 600; ui_button_held(); assert(!model_talks() && !strcmp(model_sent(), "x"));
    ui_button_released();
    after(2000); to_live(); assert(model_live() && model_key("b01", &x, &y) && !model_key("a01", &x, &y));
    // With no note there, a press on LIVE goes to the light and he listens.
    ui_button_pressed(false); assert(!model_live() && model_talks() && !strcmp(model_sent(), "o")); ui_button_released();
    now += 1000; ui_button_pressed(false); assert(!model_talks() && !strcmp(model_sent(), "x")); ui_button_released();
    // On a dark glass a press wakes, and that is all.
    after(2000); ui_button_pressed(true); assert(!model_talks() && !*model_sent()); ui_button_released();
    // The update's page has today's button; a press ends on the face it began on, or nowhere.
    s.view = OTA; assert(!ui_button_quick()); ui_button_pressed(false); assert(boots == 1 && !model_talks()); ui_button_released(); assert(releases == 1);
    ui_button_pressed(false); s.view = HOME; ui_button_released(); assert(boots == 2 && releases == 1 && !model_talks());
    ui_button_pressed(false); s.view = OTA; ui_button_released(); s.view = HOME; assert(boots == 2 && releases == 1);
    now += 1000; ui_button_pressed(false); ui_button_released(); (void)model_sent(); assert(!model_talks());

    // He goes in the session, and then the cable: his face stays, and its light is off. It stops where it was, so it is not that first picture.
    model_chief(false); after(1000);
    assert(habitat_chief_shown() && draw(true) <= none);
    ui_button_pressed(false); ui_button_released(); assert(!model_talks() && !*model_sent()); after(1000);   // the light says that he is away
    model_chief(true); after(1000); assert(!model_talks());   // and the press from before does not open it as he is back
    ui_chief_unlinked(); after(1000);
    assert(habitat_chief_shown() && !model_linked() && draw(true) <= none);
    habitat_chief_let_go(); assert(faces.room);

    // Another computer that has him, before the last one's silence is over: nothing of that one's is left, and he is not there until it says so.
    ui_chief_welcome(true, true, false); model_chief(true); after(1000); (void)model_sent(); tap(233, 233);
    assert(model_linked() && model_talks() && !strcmp(model_sent(), "o"));
    ui_chief_welcome(true, false, false); assert(model_talks());
    ui_chief_welcome(true, false, true);
    assert(room == was && habitat_chief_shown() && model_linked() && !model_talks() && !model_there() && !*model_sent());

    // The next computer has none, and it greets in the middle of a clip: today's face at once, and the memory stays until the speaker has let go of it.
    chief_host_speaks = true; ui_chief_welcome(false, true, true);
    assert(!habitat_chief_shown());
    habitat_chief_let_go(); assert(faces.room);
    // He is back meanwhile: in the same memory, and it is not taken from him.
    ui_chief_welcome(true, true, false); assert(room == was && habitat_chief_shown() && model_linked());
    habitat_chief_let_go(); assert(faces.room);
    ui_chief_welcome(false, true, false); habitat_chief_let_go(); assert(faces.room);
    chief_host_speaks = false; habitat_chief_let_go(); assert(!faces.room);
    // And so it is with the recorder, which writes for the computer that is gone: the next one hears nothing of it.
    ui_chief_welcome(true, true, false); model_chief(true); model_mic(); after(1000); (void)model_sent(); tap(233, 233); assert(!strcmp(model_sent(), "o"));
    ui_chief_welcome(false, true, true); habitat_chief_let_go(); assert(faces.room);
    assert(!*model_sent()); habitat_chief_let_go(); assert(!faces.room);
    ui_chief_welcome(true, true, false); was = room; news = 1;

    // The next computer has none: today's face, drawn anew, and the memory is free.
    changes = 0; ui_chief_welcome(false, true, false);
    assert(!habitat_chief_shown() && !glass.chief && changes == 1 && news == 2 && faces.room);
    habitat_chief_let_go(); assert(!faces.room);
    tap(233, 233); assert(touches == 2 && !locks);
    // And he once more: all that is his is there already.
    ui_chief_welcome(true, true, false); assert(!chief_face_test_later && draw(true) > dark);
    ui_chief_welcome(false, true, false); habitat_chief_let_go();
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
