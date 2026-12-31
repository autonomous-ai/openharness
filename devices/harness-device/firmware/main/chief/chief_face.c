#include "chief_face.h"

#include <stdatomic.h>

#include "app/pod_glue.h"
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
    pod_ui_t ui;
    ht_scene_t scene[2];
    int front;   // the scene of the last picture. The render task alone moves it, so a face that begins anew leaves it
    int seen;    // how much of what make() makes there was for that picture
    uint16_t arena[BAKE_ARENA_PX];
} chief_face_t;
static chief_face_t *s_face;
_Static_assert(CHIEF_PARTS_MAX == HT_DAMAGE_MAX, "every part that ht_damage names");

size_t chief_face_size(void) { return sizeof *s_face; }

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
    ESP_LOGI("chief", "his light is %s, LIVE's keys are %s, stack_free=%u", round_light_ready() ? round_light_fast() ? "there" : "there, but slow: no block inside the chip" : "missing",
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

void chief_face_begin(void *room)
{
    s_face = room;
    pod_ui_init(&s_face->ui);
    pod_cell_bake_into(s_face->arena);
    begin_making();
}

void chief_face_link(bool up)
{
    // Whether Chief is there was the last session's word: the light goes out. As the Pro has it (pro_app_link).
    if (!up) s_face->ui.model.chief = (struct pod_chief){.theirs = s_face->ui.model.chief.theirs};
    pod_ui_link(&s_face->ui, up);
}

bool chief_face_touch(bool down, int x, int y, uint32_t now_ms)
{
    bool changed = false;
    pod_ui_touch(&s_face->ui, down, x, y, now_ms, &changed);
    s_face->ui.dirty |= changed;
    return changed;
}

void chief_face_touch_cancel(void) { pod_ui_touch_cancel(&s_face->ui); }
void chief_face_button(uint32_t now_ms) { pod_ui_button(&s_face->ui, now_ms); }
void chief_face_button_held(void) { pod_ui_button_held(&s_face->ui); }
bool chief_face_talking(void) { return pod_ui_talking(&s_face->ui); }

bool chief_face_take(uint32_t now_ms, bool whole)
{
    const int there = made();   // asked before the picture is drawn: what comes meanwhile is in the next
    s_face->ui.dirty |= there != s_face->seen;
    s_face->seen = there;
    const bool due = pod_ui_clock_tick(&s_face->ui, now_ms);
    if (!pod_ui_take_changed(&s_face->ui) && !due && !whole) return false;
    s_face->front ^= 1;
    ht_scene_t *scene = &s_face->scene[s_face->front];
    ht_scene_clear(scene, 0);
    pod_ui_render(&s_face->ui, scene, now_ms);
    return true;
}

uint32_t chief_face_wake_ms(uint32_t now_ms)
{
    const uint32_t wake = pod_ui_wake_ms(&s_face->ui, now_ms);
    const bool making = atomic_load(&s_making);   // asked first: once it says no, made() has its last word
    if (made() != s_face->seen) return 1;
    return making && wake > 100 ? 100 : wake;
}

int chief_face_changed(bool whole, chief_part_t part[CHIEF_PARTS_MAX])
{
    ph_light_paint();
    ht_damage_t d;
    ht_damage(whole ? NULL : &s_face->scene[s_face->front ^ 1], &s_face->scene[s_face->front], &d);
    for (int i = 0; i < d.count; i++) part[i] = (chief_part_t){d.rect[i].x, d.rect[i].y, d.rect[i].w, d.rect[i].h};
    return d.count;
}

void chief_face_raster(chief_part_t p, uint16_t *out) { chief_raster(&s_face->scene[s_face->front], (ht_rect_t){p.x, p.y, p.w, p.h}, out); }
