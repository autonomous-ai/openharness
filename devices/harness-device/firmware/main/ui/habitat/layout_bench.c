// Opt-in ESP32 service-time measurements before the live renderer starts.
// Fixed local scenes only: no app actions, microphone or fabricated contacts.
#include "focus.h"
#include "layout_bench.h"
#include "needs_glow.h"
#ifdef DEVICE_LAYOUT_BASELINE82
#define BASELINE_LABEL "regions82"
#define CURRENT_LABEL "bands84"
#elif defined(DEVICE_LAYOUT_BASELINE79)
#include "reference79/reference.h"
#define BASELINE_LABEL "dense79"
#define CURRENT_LABEL "packed81"
#else
#include "reference48/reference.h"
#define BASELINE_LABEL "baseline48"
#define CURRENT_LABEL "optimized"
#endif
#include "touch.h"
#include "esp_timer.h"
#include "esp_attr.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_task_wdt.h"
#include "esp_heap_caps.h"
#include "cable_client.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <assert.h>
#include <stdlib.h>
#include <string.h>

enum { SAMPLES = 40 };
static RTC_NOINIT_ATTR uint32_t attempted[2];
void cable_scroll_benchmark(void);
static bool reference_renderer;
void ht_layout_raster(const ht_scene_t *scene, ht_rect_t region, uint16_t *out)
{
#ifdef DEVICE_LAYOUT_BASELINE82
    ht_raster(scene, region, out);
#else
    if (reference_renderer)
#ifdef DEVICE_LAYOUT_BASELINE79
        ht79_raster(scene, region, out);
#else
        ht48_raster(scene, region, out);
#endif
    else ht_raster(scene, region, out);
#endif
}
// One scene builder for both renderers: the Focus face. The reference renderers are the captured
// terminal compositors (test/reference48, reference79), so the A/B times the compositor, not the face.
static void make_scene(ht_scene_t *scene, const ht_character_face_t *face, uint8_t frame,
                        uint16_t ink, const char *recap)
{
    ht_focus_face(scene, face, frame, ink, recap);
}
static void find_damage(const ht_scene_t *before, const ht_scene_t *after, ht_damage_t *out)
{
#ifdef DEVICE_LAYOUT_BASELINE82
    ht_damage(before, after, out);
#else
    if (reference_renderer)
#ifdef DEVICE_LAYOUT_BASELINE79
        ht79_damage(before, after, out);
#else
        ht48_damage(before, after, out);
#endif
    else ht_damage(before, after, out);
#endif
}
static int compare(const void *a, const void *b)
{
    uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
    return x < y ? -1 : x > y;
}
static void report(const char *stage, uint32_t values[SAMPLES])
{
    qsort(values, SAMPLES, sizeof values[0], compare);
    ESP_LOGI("layout-bench", "%s n=%d min=%lu median=%lu p95=%lu max=%lu",
        stage, SAMPLES, (unsigned long)values[0],
        (unsigned long)((values[19] + values[20]) / 2),
        (unsigned long)values[37], (unsigned long)values[39]);
}
static uint32_t raster(const ht_scene_t *scene, const ht_damage_t *damage, uint16_t *scratch)
{
    int64_t began = esp_timer_get_time();
    for (int i = 0; i < damage->count; i++) {
        ht_rect_t r = damage->rect[i];
        int step = r.w * r.h <= 2048 ? r.h : 24;
        for (int y = r.y; y < r.y + r.h; y += step) {
            int h = r.y + r.h - y; if (h > step) h = step;
            ht_layout_raster(scene, (ht_rect_t){r.x, y, r.w, h}, scratch);
        }
    }
    return (uint32_t)(esp_timer_get_time() - began);
}
static void checkpoint(const char *label)
{
    assert(heap_caps_check_integrity_all(true));
    touch_stats_t t; touch_stats(&t);
    ESP_LOGI("layout-bench", "%s internal=%u largest=%u psram=%u stack=%u touches=%lu failures=%lu",
        label, (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
        (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
        (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
        (unsigned)uxTaskGetStackHighWaterMark(NULL),
        (unsigned long)t.presses, (unsigned long)t.read_failures);
}
/*
 * The Needs you ring's cost (#4940): it changes colour every 350 ms for 30 s of seen time, and a colour step damages
 * the whole glass, as ht_ring_arc's bounds start at the centre. The PM accepted that, so this reports the step beside
 * the same Working face's next pet frame, with and without the Needs you row, and a full-glass raster with and without
 * the ring: the ring's standing cost per pet frame. It bounds nothing. The live renderer only.
 */
void ht_layout_pulse_report(uint16_t *scratch, ht_scene_t *a, ht_scene_t *b);
enum { PULSE_SAMPLES = 20 };
// needs: the Needs you row's pill and ring at that step; false: the same face with neither.
static void needs_face(ht_scene_t *scene, const ht_character_face_t *f, bool needs, uint8_t step)
{
    ht_scene_clear(scene, ht_rgb(0x080c08));
    make_scene(scene, f, 0, ht_rgb(0xc8a9f0), NULL);
    if (!needs) return;
    ht_rect_t box;
    bool fits = ht_needs_pill(scene, 2, &box) && ht_needs_ring(scene, step);
    assert(fits); (void)fits;
}
static uint32_t raster_median(const ht_scene_t *scene, const ht_damage_t *damage, uint16_t *scratch)
{
    uint32_t us[PULSE_SAMPLES];
    for (int i = 0; i < PULSE_SAMPLES; i++) { esp_task_wdt_reset(); us[i] = raster(scene, damage, scratch); }
    qsort(us, PULSE_SAMPLES, sizeof us[0], compare);
    return (us[PULSE_SAMPLES / 2 - 1] + us[PULSE_SAMPLES / 2]) / 2;
}
void ht_layout_pulse_report(uint16_t *scratch, ht_scene_t *a, ht_scene_t *b)
{
    // The A/B leaves the reference renderer and the old damage on; the dial draws with neither.
    reference_renderer = false;
    ht_damage_banded(true);
    // The Working face as render_home draws it under the pill: the status on the straight line (footer_action),
    // and a clock, so the pet moves.
    ht_character_face_t f = {.recipient="Deploy latest firmware", .status="Inbox 2 / Working",
        .engine="claude", .activity="Coalescing", .clock_ms=1001, .footer_action=true,
        .mood=HT_CHARACTER_WORKING, .foreground=0xffff};
    ht_damage_t damage;
    needs_face(a, &f, true, 0); needs_face(b, &f, true, 1);
    find_damage(a, b, &damage);
    ESP_LOGI("layout-bench", "PULSE rects=%u damaged=%u glass_pct=%u raster_us=%lu",
        (unsigned)damage.count, (unsigned)damage.pixels,
        (unsigned)(damage.pixels * 100u / (HT_WIDTH * HT_HEIGHT)),
        (unsigned long)raster_median(b, &damage, scratch));
    // The pet's own redraw, both frames under the solid ring, then both with no Needs you row: the ring adds no damage
    // to a pet frame, only raster time where a damaged rect crosses it. A pet that holds still has none: 0 rects.
    ht_character_face_t g = f;
    uint32_t next = ht_focus_pet_next_ms(&g, NULL);
    if (next) g.clock_ms = next;
    static const char *const pet_label[2] = {"PETFRAME_NORING", "PETFRAME"};
    for (int needs = 1; needs >= 0; needs--) {
        needs_face(a, &f, needs, 0); needs_face(b, &g, needs, 0);
        find_damage(a, b, &damage);
        ESP_LOGI("layout-bench", "%s rects=%u damaged=%u raster_us=%lu", pet_label[needs],
            (unsigned)damage.count, (unsigned)damage.pixels,
            (unsigned long)raster_median(b, &damage, scratch));
    }
    // The whole glass rastered once, the same pet frame without and with the ring.
    ht_damage_t full = {.count = 1, .pixels = HT_WIDTH * HT_HEIGHT, .rect = {{0, 0, HT_WIDTH, HT_HEIGHT}}};
    for (int ring = 0; ring <= 1; ring++) {
        needs_face(b, &g, ring, 0);
        ESP_LOGI("layout-bench", "FULL ring=%d damaged=%u raster_us=%lu", ring, (unsigned)full.pixels,
            (unsigned long)raster_median(b, &full, scratch));
    }
}
void ht_layout_benchmark(uint16_t *scratch, ht_scene_t *a, ht_scene_t *b,
                         uint32_t (*paint)(const ht_scene_t *, const ht_damage_t *))
{
    // At most one attempt per version across watchdog/software resets.
    uint32_t key = 2166136261u;
    for (const char *p = esp_app_get_description()->version; *p; p++)
        key = (key ^ (uint8_t)*p) * 16777619u;
    if (attempted[0] == key && attempted[1] == ~key) {
        ESP_LOGW("layout-bench", "already attempted; normal device control resumes");
        return;
    }
    attempted[0] = key; attempted[1] = ~key;
    int64_t deadline = esp_timer_get_time() + 15000000;
    while (!cable_client_is_connected() && esp_timer_get_time() < deadline) {
        esp_task_wdt_reset(); vTaskDelay(pdMS_TO_TICKS(100));
    }
    vTaskDelay(pdMS_TO_TICKS(200));
    // "straight" and "curved" once drew different title curves; the face has one title now, so they measure the same face.
    static const char *layouts[] = {"straight", "curved", "reading"};
    static const char *events[] = {"name", "activity", "engine", "recap"};
    static const char *names[] = {"Deploy latest firmware", "Mobile app build and deploy"};
    static const char *summary = "The update is installed. Voice input now sends to the selected agent. The result stays in the center.";
    // The reading face hides the status and the working line, so there the activity and engine events change the recap instead.
    static const char *summary2 = "The update is installed. Voice input now sends to the selected pane. The result stays in the center.";
    uint32_t model[SAMPLES], damage_us[SAMPLES], raster_us[SAMPLES], total[SAMPLES], bytes[SAMPLES];
    ESP_LOGI("layout-bench", "BEGIN 3840 samples; CPU and request-to-final-DMA service time; excludes queue, sensor, panel scanout and voice; actual " BASELINE_LABEL " versus " CURRENT_LABEL " ABBA; 40 per block");
    ht_arc_fast_sampling(true); ht_glyph_cache_enable(true); ht_damage_fast_ascii(true); ht_raster_fast_ascii(true); ht_arc_tight_bounds(true);
    checkpoint("before");
    uint32_t touches = touch_activity_generation();
    for (int pass = 0; pass < 2; pass++) for (int mode_order = 0; mode_order < 2; mode_order++) {
        int mode = pass ? 1 - mode_order : mode_order;
        reference_renderer = mode == 0;
#ifdef DEVICE_LAYOUT_BASELINE82
        ht_damage_banded(mode != 0);
#endif
        for (int path_order = 0; path_order < 2; path_order++) {
            int panel = pass ? 1 - path_order : path_order;
            for (int order = 0; order < 3; order++) {
                int layout = pass ? 2 - order : order;
                for (int event = 0; event < 4; event++) {
                    ht_character_face_t f = {.recipient=names[0], .status="Inbox 2 / Working",
                        .engine="claude", .activity="Coalescing", .clock_ms=0,
                        .mood=HT_CHARACTER_WORKING, .foreground=0xffff};
                    ht_scene_clear(a, ht_rgb(0x080c08));
                    make_scene(a, &f, 0, ht_rgb(0xc8a9f0), layout==2 ? summary : NULL);
                    ht_damage_t damage; find_damage(NULL, a, &damage);
                    if (panel) paint(a, &damage); else raster(a, &damage, scratch);
                    for (int i = 0; i < SAMPLES; i++) {
                        if (touch_activity_generation() != touches) {
                            ESP_LOGW("layout-bench", "CANCEL real input; normal control resumes");
                            goto done;
                        }
                        esp_task_wdt_reset();
                        // Only text changes: the captured .48/.79 compositors know text and arc runs, not the pet's
                        // sprites, so the A/B moves words the way a working dial does.
                        f.recipient=names[event==0 ? (i+1)%2 : 0];
                        bool second=(i+1)%2;
                        f.activity=event==1 && second ? "Pondering" : "Coalescing";
                        f.engine=event==2 && second ? "codex" : "claude";
                        uint8_t frame=0;
                        bool reading = event==3 ? ((i+1)%2 ? layout!=2 : layout==2) : layout==2;
                        int64_t start=esp_timer_get_time();
                        ht_scene_clear(b,a->background);
                        make_scene(b,&f,frame,ht_rgb(0xc8a9f0),reading ? (layout==2 && (event==1 || event==2) && second ? summary2 : summary) : NULL);
                        int64_t modeled=esp_timer_get_time();
                        find_damage(a,b,&damage);
                        int64_t damaged=esp_timer_get_time();
                        assert(damage.count && damage.pixels);
                        raster_us[i]=panel ? paint(b,&damage) : raster(b,&damage,scratch);
                        int64_t end=esp_timer_get_time();
                        model[i]=modeled-start; damage_us[i]=damaged-modeled; total[i]=end-start;
                        bytes[i]=damage.pixels*2;
                        *a=*b;
                        // Outside every timing interval; no diagnostic idle-WDT starvation.
                        vTaskDelay(1);
                    }
                    ESP_LOGI("layout-bench", "BLOCK pass=%d renderer=%s path=%s layout=%s event=%s",
                        pass,mode ? CURRENT_LABEL : BASELINE_LABEL,panel ? "DMA" : "CPU",layouts[layout],events[event]);
                    report("model_us",model); report("damage_us",damage_us);
                    report("raster_us",raster_us); report("total_us",total); report("pixel_bytes",bytes);
                }
            }
        }
        checkpoint("block");
    }
    ht_layout_pulse_report(scratch, a, b);
    ESP_LOGI("layout-bench", "END complete; normal device control resumes");
    cable_scroll_benchmark();
done:
    reference_renderer = false;
    ht_damage_banded(true);
    memset(a,0,sizeof *a); memset(b,0,sizeof *b);
    checkpoint("after");
}
