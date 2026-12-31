#include "chief_face.h"

#include <stdatomic.h>

#include "app/pro_app.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/pro_recorder.h"
#include "pro_app_api.h"
#include "cable/pro_cable.h"
#include "chief_panel.h"
#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/round_light.h"

#ifdef ESP_PLATFORM
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#endif

typedef struct {
    ht_scene_t scene[2];
    int front;   // the scene of the last picture. The render task alone moves it, so a face that begins anew leaves it
    bool drawn;  // there has been one
    int seen;    // how much of what make() makes there was for that picture
    uint16_t arena[BAKE_ARENA_PX];
    _Alignas(8) uint8_t rooms[];   // pro_app.c's tables, then pro_cable.c's
} chief_face_t;
static chief_face_t *s_face;
_Static_assert(CHIEF_PARTS_MAX == HT_DAMAGE_MAX, "every part that ht_damage names");

static size_t app_room(void) { return (pro_app_room_size() + 7) & ~(size_t)7; }
size_t chief_face_size(void) { return sizeof *s_face + app_room() + pro_cable_room_size(); }

// ---- what his face needs besides its room --------------------------------------------------------------------
// The colours of his light, and LIVE's keys: worked out once, as he comes for the first time, and kept until the dial restarts, also where he goes. It
// takes long enough to be seen, so it has a task of its own, behind all that has a deadline, which touches nothing of the face: that may go meanwhile.
// Until it is through, and where there is no memory for it, his face is there without them.
static atomic_bool s_making;
static int made(void) { return round_light_ready() + pod_key_ready(); }

static void make(void *arg)
{
    (void)arg;
    round_light_make();
    if (!pod_key_ready()) pod_key_unpack();   // else they may be on the glass: it was the light that had no memory the last time
#ifdef ESP_PLATFORM
    ESP_LOGI("chief", "his light is %s, inside the chip %d of %d pieces, LIVE's keys are %s, stack_free=%u", round_light_ready() ? "there" : "missing", round_light_inside(), LIGHT_PIECES,
             pod_key_ready() ? "there" : "missing: no PSRAM for them", (unsigned)uxTaskGetStackHighWaterMark(NULL));
#endif
    atomic_store(&s_making, false);
#ifdef ESP_PLATFORM
    vTaskDelete(NULL);
#endif
}

#ifdef ESP_PLATFORM
static bool begin_task(void) { return xTaskCreatePinnedToCore(make, "chief_make", 6144, NULL, 1, NULL, 0) == pdPASS; }
#define WARN(what) ESP_LOGW("chief", what)
#else
extern void (*chief_face_test_later)(void *);   // a test runs it, when it likes
extern bool chief_face_test_no_task;
void (*chief_face_test_later)(void *);
bool chief_face_test_no_task;
static bool begin_task(void) { if (!chief_face_test_no_task) chief_face_test_later = make; return !chief_face_test_no_task; }
#define WARN(what) ((void)0)
#endif

static void begin_making(void)
{
    if (made() == 2 || atomic_exchange(&s_making, true)) return;
    if (!round_light_take()) WARN("no PSRAM for his light: his face is without it");
    if (begin_task()) return;
    atomic_store(&s_making, false);
    WARN("no memory for the task that makes his light: his face is without it, and without LIVE's keys");
}

// ---- the face ------------------------------------------------------------------------------------------------
// The task that draws, which pro_app wakes with every change (display_habitat.c names it).
#ifdef ESP_PLATFORM
static void *renderer(void)
{
    void *task = xTaskGetHandle("habitat_render");
    if (!task) ESP_LOGE("chief", "no task draws: his face changes once a second");
    return task;
}
#else
static void *renderer(void) { return NULL; }
#endif

static bool linked(void)
{
    pro_app_lock();
    const bool up = pro_app_test_pod()->model.linked;
    pro_app_unlock();
    return up;
}
static void redraw(void)   // by the next tick
{
    pro_app_lock();
    pro_app_test_pod()->dirty = true;
    pro_app_unlock();
}

// The display lock is taken before pro_app's, never the other way: pro_app and what it calls take none of the dial's.
void chief_face_begin(void *room)
{
    s_face = room;
    pro_app_begin(s_face->rooms, renderer());
    if (!pro_cable_begin(s_face->rooms + app_room())) WARN("no memory for a lock: he cannot hear");
    pod_cell_bake_into(s_face->arena);
    // Their stacks are inside the chip, and the light then takes 68 KB of what is left there.
    if (!audio_prepare()) WARN("no memory for the speaker's task: he is not heard");
    if (!pro_rec_init()) WARN("no memory for the recorder: he hears nobody");
    begin_making();
}

void chief_face_end(void)
{
    pro_cable_end();
    pro_app_end();
}
// The codecs stop and set the clocks as they open, and the USB port loses packets in that very moment, or no longer answers (#4851). So he has them once
// the first lists are in, a second or so after his face. A tap until then finds no microphone, and its talk is over within a second.
void chief_face_tick(void *ctx)
{
    pro_cable_tick(ctx);
    if (pro_cable_settled()) audio_take();
}
bool chief_face_ended(void)
{
    if (!pro_app_end()) return false;
    audio_let_go();
    return true;
}

void chief_face_link(bool up) { if (up != linked()) pro_app_link(up, NULL); }

bool chief_face_touch(bool down, int x, int y, uint32_t now_ms)
{
    (void)now_ms;   // pro_app has the same clock, and tells the render task of what changed
    pro_app_touch(down, x, y);
    return false;
}

void chief_face_touch_cancel(void) { pro_app_touch_cancel(); }
void chief_face_button(uint32_t now_ms) { (void)now_ms; pro_app_dial_button(); }
void chief_face_button_held(void) { pro_app_dial_button_held(); }
bool chief_face_talking(void) { return pro_app_talking(); }

bool chief_face_busy(void) { return pro_voice_open() || audio_speaking(); }

// Whether the glass is lit is the dial's to say. pro_app has its own word for it, which follows.
uint32_t chief_face_dark(void)
{
    if (!pro_app_asleep()) (void)pro_app_sleep(PRO_SLEEP_LOCKED);
    pro_app_tick();
    return pro_app_next_wake_ms();
}

bool chief_face_take(uint32_t now_ms, bool whole)
{
    (void)now_ms;
    if (pro_app_asleep()) pro_app_wake(PRO_WAKE_UNLOCK);
    const int there = made();   // asked before the picture is drawn: what comes meanwhile is in the next
    if (there != s_face->seen || (whole && !s_face->drawn)) redraw();
    s_face->seen = there;
    pro_app_tick();
    if (!pro_app_take_scene(&s_face->scene[s_face->front ^ 1])) return whole;   // whole: the last one again
    s_face->front ^= 1;
    s_face->drawn = true;
    return true;
}

uint32_t chief_face_wake_ms(uint32_t now_ms)
{
    (void)now_ms;
    const uint32_t wake = pro_app_next_wake_ms();
    const bool making = atomic_load(&s_making);   // asked first: once it says no, made() has its last word
    if (made() != s_face->seen) return 1;
    return making && wake > 100 ? 100 : wake;
}

const char *chief_face_screen(void)
{
    pro_app_lock();
    // A talk is on his light and has no screen of its own, but its memory and its times are others.
    const pod_ui_t *ui = pro_app_test_pod();
    const char *name = ui->model.chief.talk ? "talk" : pod_ui_screen_name(ui);
    pro_app_unlock();
    return name;
}
bool chief_face_making(void) { return atomic_load(&s_making); }

int chief_face_changed(bool whole, chief_part_t part[CHIEF_PARTS_MAX])
{
    ph_light_paint();
    ht_damage_t d;
    ht_damage(whole ? NULL : &s_face->scene[s_face->front ^ 1], &s_face->scene[s_face->front], &d);
    for (int i = 0; i < d.count; i++) part[i] = (chief_part_t){d.rect[i].x, d.rect[i].y, d.rect[i].w, d.rect[i].h};
    return d.count;
}

void chief_face_raster(chief_part_t p, uint16_t *out) { chief_raster(&s_face->scene[s_face->front], (ht_rect_t){p.x, p.y, p.w, p.h}, out); }
