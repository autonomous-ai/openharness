// The round dial's speech-to-text test (#5617). TEST ONLY: never merged, released or uploaded.
//
// Three rows (Deepgram, Parakeet, Whisper): a tap picks one, a tap on the picked row cycles its option.
// BOOT starts a recording and stops it (30 s at most); the clip goes to the picked service from the dial,
// over Wi-Fi, and the screen shows the service, the call's time and the words.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio_capture.h"
#include "board.h"
#include "board_pins.h"
#include "display.h"
#include "driver/gpio.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "runtime.h"
#include "screen.h"
#include "stt_call.h"
#include "stt_keys.h"
#include "touch.h"

static const char *TAG = "stt-test";

#define CLIP_SECONDS 30
#define CLIP_MAX     (CLIP_SECONDS * AUDIO_SAMPLE_RATE * 2)
#define CHUNK        640   // 20 ms

// RGB565
#define BLACK   0x0000
#define WHITE   0xFFFF
#define GREY    0x8C51
#define DIM     0x31A6
#define PICKED  0x1A65
#define GREEN   0x47E8
#define RED     0xF8A3
#define ORANGE  0xFD20

typedef enum { WIFI_CONNECTING, WIFI_READY, WIFI_NONE } wifi_state_t;
typedef enum { PHASE_IDLE, PHASE_RECORDING, PHASE_CALLING, PHASE_RESULT } phase_t;

// The model. Guarded by display_lock(), which the touch task already holds when it reports a contact.
static struct {
    int picked;
    int option[STT_SERVICES];
    wifi_state_t wifi;
    phase_t phase;
    int seconds;            // recording
    stt_service_t called;
    int called_option;
    stt_result_t result;
    int page;
} ui;

static TaskHandle_t s_render, s_app;

// ── layout ───────────────────────────────────────────────────────────────────────────────────────────
#define STATUS_Y   26
#define ROW_Y0     64
#define ROW_H      42
#define ROW_GAP    4
#define HEAD_Y     (ROW_Y0 + 3 * (ROW_H + ROW_GAP) + 8)
#define TEXT_Y     (HEAD_Y + 34)
#define TEXT_LINES 8
#define PAGE_Y     (TEXT_Y + TEXT_LINES * 22 + 2)

static int row_y(int i) { return ROW_Y0 + i * (ROW_H + ROW_GAP); }

static void render_notify(void) { if (s_render) xTaskNotifyGive(s_render); }

// ── touch: what the dial's touch_habitat.c reports ───────────────────────────────────────────────────

static struct { bool down, moved; int x, y; uint32_t ms; } tap;

static void on_tap(int x, int y)
{
    (void)x;
    if (ui.phase == PHASE_RECORDING || ui.phase == PHASE_CALLING) return;
    for (int i = 0; i < STT_SERVICES; i++) {
        if (y >= row_y(i) - ROW_GAP / 2 && y < row_y(i) + ROW_H + ROW_GAP / 2) {
            if (ui.picked == i) ui.option[i] = (ui.option[i] + 1) % stt_option_count((stt_service_t)i);
            else ui.picked = i;
            render_notify();
            return;
        }
    }
    if (y >= HEAD_Y && ui.phase == PHASE_RESULT) {   // the text area: the next page, then back to the first
        ui.page++;
        render_notify();
    }
}

void habitat_touch(bool down, int x, int y, uint32_t now_ms)
{
    if (down) {
        if (!tap.down) tap = (typeof(tap)){ .down = true, .x = x, .y = y, .ms = now_ms };
        else if (abs(x - tap.x) > 30 || abs(y - tap.y) > 30) tap.moved = true;
        return;
    }
    if (tap.down && !tap.moved && now_ms - tap.ms < 1000) on_tap(tap.x, tap.y);
    tap.down = false;
}

void habitat_touch_cancel(void) { tap.down = false; }
void habitat_input_stamp(int64_t now_us) { (void)now_us; }

// audio_capture.c keeps the dial's beep mute in NVS; this image has no beep and leaves NVS alone.
bool config_load_muted(void) { return true; }
bool config_save_muted(bool muted) { (void)muted; return true; }

// ── drawing ──────────────────────────────────────────────────────────────────────────────────────────

static void draw_rows(const typeof(ui) *m)
{
    for (int i = 0; i < STT_SERVICES; i++) {
        stt_service_t s = (stt_service_t)i;
        bool picked = m->picked == i;
        int x0, x1, y = row_y(i);
        screen_chord(y, ROW_H, 10, &x0, &x1);
        uint16_t bg = picked ? PICKED : BLACK;
        if (picked) screen_fill(x0, y, x1 - x0, ROW_H, bg);
        char line[64];
        snprintf(line, sizeof line, "%s \xc2\xb7 %s", stt_service_name(s),
                 stt_has_key(s) ? stt_option_name(s, m->option[i]) : "No key");
        int cells = screen_cells(line), room = (x1 - x0) / screen_cell_w(FONT_20);
        if (cells > room) cells = room;
        int x = (SCREEN_W - cells * screen_cell_w(FONT_20)) / 2;
        screen_text(x, y + (ROW_H - screen_cell_h(FONT_20)) / 2, FONT_20, picked ? WHITE : GREY, bg, line, cells);
    }
}

// The words, wrapped to the round face; page n of them. Returns the pages there are.
static int draw_words(const char *text, int page, uint16_t color)
{
    const char *s = text;
    int pages = 0;
    for (int p = 0; s; p++) {
        pages++;
        for (int l = 0; l < TEXT_LINES && s; l++) {
            int y = TEXT_Y + l * 22, x0, x1;
            screen_chord(y, 22, 14, &x0, &x1);
            int room = (x1 - x0) / screen_cell_w(FONT_16);
            const char *next;
            int bytes = screen_take_line(s, room, &next);
            if (!next) { s = NULL; break; }
            if (p == page) {
                char line[160];
                const char *start = s;
                while (*start == ' ') start++;
                if (bytes >= (int)sizeof line) bytes = sizeof line - 1;
                memcpy(line, start, bytes);
                line[bytes] = 0;
                int cells = screen_cells(line);
                screen_text((SCREEN_W - cells * screen_cell_w(FONT_16)) / 2, y, FONT_16, color, BLACK, line, cells);
            }
            s = next;
            while (s && *s == ' ') s++;
            if (s && !*s) s = NULL;
        }
    }
    return pages;
}

static void draw(typeof(ui) *m)
{
    screen_clear(BLACK);
    const char *status = m->wifi == WIFI_READY ? "Ready" : m->wifi == WIFI_CONNECTING ? "Wi-Fi..." : "No Wi-Fi";
    screen_text_center(STATUS_Y, FONT_20, m->wifi == WIFI_READY ? GREEN : ORANGE, BLACK, status);
    draw_rows(m);
    char head[64];
    switch (m->phase) {
    case PHASE_IDLE:
        screen_text_center(HEAD_Y + 40, FONT_20, GREY, BLACK, "BOOT: record");
        break;
    case PHASE_RECORDING:
        snprintf(head, sizeof head, "Recording %d s", m->seconds);
        screen_text_center(HEAD_Y + 30, FONT_28, RED, BLACK, head);
        screen_text_center(HEAD_Y + 90, FONT_20, GREY, BLACK, "BOOT: stop");
        break;
    case PHASE_CALLING:
        snprintf(head, sizeof head, "%s...", stt_service_name(m->called));
        screen_text_center(HEAD_Y + 40, FONT_20, WHITE, BLACK, head);
        break;
    case PHASE_RESULT: {
        if (m->result.ms) snprintf(head, sizeof head, "%s %s \xc2\xb7 %lu ms", stt_service_name(m->called),
                                   stt_option_name(m->called, m->called_option), (unsigned long)m->result.ms);
        else snprintf(head, sizeof head, "%s %s", stt_service_name(m->called), stt_option_name(m->called, m->called_option));
        screen_text_center(HEAD_Y, FONT_20, WHITE, BLACK, head);
        const char *words = m->result.ok ? m->result.text : m->result.words;
        int pages = draw_words(words, m->page, m->result.ok ? WHITE : ORANGE);
        if (m->page >= pages) {   // past the last page: back to the first
            m->page = 0;
            screen_fill(0, TEXT_Y, SCREEN_W, PAGE_Y - TEXT_Y, BLACK);
            draw_words(words, 0, m->result.ok ? WHITE : ORANGE);
        }
        if (pages > 1) {
            char at[24];
            snprintf(at, sizeof at, "%d/%d", m->page + 1, pages);
            screen_text_center(PAGE_Y, FONT_16, GREY, BLACK, at);
        }
        break;
    }
    }
}

static void render_task(void *arg)
{
    (void)arg;
    static typeof(ui) m;   // a copy: drawing never holds the lock
    for (;;) {
        display_lock();
        m = ui;
        display_unlock();
        int page = m.page;
        draw(&m);
        if (m.page != page) {   // the draw wrapped the page round
            display_lock();
            if (ui.page == page) ui.page = m.page;
            display_unlock();
        }
        screen_flush();
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    }
}

// ── Wi-Fi ────────────────────────────────────────────────────────────────────────────────────────────

static esp_timer_handle_t s_retry;

static void set_wifi(wifi_state_t w)
{
    display_lock();
    bool changed = ui.wifi != w;
    ui.wifi = w;
    display_unlock();
    if (changed) render_notify();
}

static void retry_connect(void *arg) { (void)arg; esp_wifi_connect(); }

static void on_wifi(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg; (void)data;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        set_wifi(WIFI_NONE);
        esp_timer_stop(s_retry);
        esp_timer_start_once(s_retry, 3 * 1000 * 1000);   // every 3 s while it is away
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ESP_LOGI(TAG, "Wi-Fi up");
        set_wifi(WIFI_READY);
    }
}

static void wifi_start(void)
{
    if (!STT_WIFI_SSID[0]) {
        ESP_LOGW(TAG, "no WIFI_SSID in the keys file");
        set_wifi(WIFI_NONE);
        return;
    }
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    const esp_timer_create_args_t retry = { .callback = retry_connect, .name = "wifi_retry" };
    ESP_ERROR_CHECK(esp_timer_create(&retry, &s_retry));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi, NULL));
    wifi_config_t cfg = { 0 };
    strlcpy((char *)cfg.sta.ssid, STT_WIFI_SSID, sizeof cfg.sta.ssid);
    strlcpy((char *)cfg.sta.password, STT_WIFI_PASSWORD, sizeof cfg.sta.password);
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));
    ESP_ERROR_CHECK(esp_wifi_start());
    esp_wifi_set_ps(WIFI_PS_NONE);
}

// ── BOOT, the recording and the call ─────────────────────────────────────────────────────────────────

// A fresh press of BOOT (GPIO0, active low), debounced.
static bool boot_pressed(void)
{
    static int prev = 1;
    static int64_t last_us;
    int now = gpio_get_level(BSP_BOOT_BUTTON);
    bool edge = prev == 1 && now == 0 && esp_timer_get_time() - last_us > 200000;
    prev = now;
    if (edge) last_us = esp_timer_get_time();
    return edge;
}

static void set_phase(phase_t p)
{
    display_lock();
    ui.phase = p;
    display_unlock();
    render_notify();
}

static size_t record(uint8_t *clip)
{
    if (!audio_capture_start()) return 0;
    size_t len = 0;
    int64_t started = esp_timer_get_time();
    display_lock();
    ui.phase = PHASE_RECORDING;
    ui.seconds = 0;
    display_unlock();
    render_notify();
    while (len + CHUNK <= CLIP_MAX) {
        if (audio_capture_read(clip + len, CHUNK) != CHUNK) break;
        len += CHUNK;
        int s = (int)((esp_timer_get_time() - started) / 1000000);
        if (s != ui.seconds) {
            display_lock();
            ui.seconds = s;
            display_unlock();
            render_notify();
        }
        if (boot_pressed()) break;
    }
    audio_capture_stop();
    ESP_LOGI(TAG, "clip %u bytes (%u ms), %lu overruns", (unsigned)len,
             (unsigned)(len * 1000 / (AUDIO_SAMPLE_RATE * 2)), (unsigned long)audio_capture_overruns());
    return len;
}

static void app_task(void *arg)
{
    (void)arg;
    uint8_t *clip = heap_caps_malloc(CLIP_MAX, MALLOC_CAP_SPIRAM);
    static stt_result_t result;   // ~2 KB: not on the stack
    for (;;) {
        while (!boot_pressed()) vTaskDelay(pdMS_TO_TICKS(20));
        if (!clip) { ESP_LOGE(TAG, "no PSRAM for the clip"); continue; }
        size_t len = record(clip);

        display_lock();
        stt_service_t s = (stt_service_t)ui.picked;
        int option = ui.option[s];
        bool online = ui.wifi == WIFI_READY;
        ui.called = s;
        ui.called_option = option;
        display_unlock();

        memset(&result, 0, sizeof result);
        if (!len) snprintf(result.words, sizeof result.words, "No mic");
        else if (!stt_has_key(s)) snprintf(result.words, sizeof result.words, "No key");
        else if (!online) snprintf(result.words, sizeof result.words, "No Wi-Fi");
        else {
            set_phase(PHASE_CALLING);
            stt_call(s, option, clip, len, &result);
        }
        ESP_LOGI(TAG, "%s %s: %s, %lu ms, %u bytes of text", stt_service_name(s), stt_option_name(s, option),
                 result.ok ? "words" : result.words, (unsigned long)result.ms, (unsigned)strlen(result.text));

        display_lock();
        ui.result = result;
        ui.page = 0;
        ui.phase = PHASE_RESULT;
        display_unlock();
        render_notify();
        boot_pressed();   // a press during the call does not start the next recording
    }
}

void app_main(void)
{
    ESP_LOGI(TAG, "dial STT test (#5617), test only");
    board_detect();
    screen_init();
    gpio_config_t boot = { .pin_bit_mask = 1ULL << BSP_BOOT_BUTTON, .mode = GPIO_MODE_INPUT,
                           .pull_up_en = GPIO_PULLUP_ENABLE };
    gpio_config(&boot);
    ui.wifi = WIFI_CONNECTING;
    assert(xTaskCreatePinnedToCore(render_task, "render", 6144, NULL, 5, &s_render, 1) == pdPASS);
    touch_init();
    if (!audio_capture_init()) ESP_LOGE(TAG, "no mic");
    wifi_start();
    // TLS handshakes and nghttp2 run on this task: 16 KB of internal stack.
    assert(xTaskCreatePinnedToCore(app_task, "stt", 16384, NULL, 4, &s_app, 0) == pdPASS);
}
