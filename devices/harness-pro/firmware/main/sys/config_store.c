#include "config_store.h"
#include <stdatomic.h>
#include <string.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "nvs_flash.h"
#include "nvs.h"

static const char *TAG = "config";
static const char *NS = "pair";

// The settings, read from NVS once at init and kept here (#5477): a load was an NVS open, on every heartbeat, beep and
// hello. This file is the namespace's only writer, so RAM and NVS agree but for a brightness held back by the bound.
// Brightness and muted are read lock-free; the language, a string, and the writers' state are under s_lock.
static _Atomic uint8_t s_bright = 220;   // an explicit saved level still wins
static _Atomic uint8_t s_columns = 3;
static _Atomic bool s_muted = true;      // starts quiet
static char s_lang[CFG_VLANG_MAX] = "en";   // factory default: English (Settings › Voice flips it)
static SemaphoreHandle_t s_lock;
static uint8_t s_bright_stored;          // the level NVS holds
static bool s_bright_pending;            // s_bright is not yet in NVS
static bool s_bright_tried;              // a brightness commit tried since boot, the last at s_bright_at_ms
static int64_t s_bright_at_ms;

static int64_t now_ms(void) { return esp_timer_get_time() / 1000; }

static void lock(void) { if (s_lock) xSemaphoreTake(s_lock, portMAX_DELAY); }
static void unlock(void) { if (s_lock) xSemaphoreGive(s_lock); }

static void read_str(nvs_handle_t h, const char *key, char *dst, size_t cap)
{
    size_t len = cap;
    memset(dst, 0, cap);
    if (nvs_get_str(h, key, dst, &len) != ESP_OK) dst[0] = '\0';
}

void config_store_init(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    if (!s_lock) s_lock = xSemaphoreCreateMutex();
    uint8_t bright = 220, muted = 1, columns = 3;
    char lang[CFG_VLANG_MAX] = "";
    nvs_handle_t h;
    if (nvs_open(NS, NVS_READONLY, &h) == ESP_OK) {
        nvs_get_u8(h, "bright", &bright);   // each leaves its default if its key is absent
        nvs_get_u8(h, "muted", &muted);
        nvs_get_u8(h, "grid", &columns);
        read_str(h, "vlang", lang, sizeof lang);
        nvs_close(h);
    }
    lock();
    atomic_store(&s_bright, bright);
    atomic_store(&s_muted, muted != 0);
    atomic_store(&s_columns, columns >= 1 && columns <= 3 ? columns : 3);
    strncpy(s_lang, lang[0] ? lang : "en", sizeof s_lang - 1);
    s_lang[sizeof s_lang - 1] = '\0';
    s_bright_stored = bright;
    s_bright_pending = s_bright_tried = false;
    unlock();
}

void config_load_voicelang(char *out, size_t cap)
{
    if (!cap) return;
    lock();
    strncpy(out, s_lang, cap - 1);
    unlock();
    out[cap - 1] = '\0';
}

// One key's value written and committed. Under s_lock.
static bool commit_u8(const char *key, uint8_t value)
{
    nvs_handle_t h;
    if (nvs_open(NS, NVS_READWRITE, &h) != ESP_OK) return false;
    const bool ok = nvs_set_u8(h, key, value) == ESP_OK && nvs_commit(h) == ESP_OK;
    nvs_close(h);
    return ok;
}

bool config_save_voicelang(const char *lang)
{
    lock();
    bool ok = true;
    if (strcmp(lang, s_lang)) {
        nvs_handle_t h;
        ok = nvs_open(NS, NVS_READWRITE, &h) == ESP_OK;
        if (ok) {
            ok = nvs_set_str(h, "vlang", lang) == ESP_OK && nvs_commit(h) == ESP_OK;
            nvs_close(h);
        }
        if (ok) {
            strncpy(s_lang, lang, sizeof s_lang - 1);
            s_lang[sizeof s_lang - 1] = '\0';
        }
        ESP_LOGI(TAG, "save_voicelang '%s': %s", lang, ok ? "ok" : "FAILED");
    }
    unlock();
    return ok;
}

uint8_t config_load_brightness(void) { return atomic_load(&s_bright); }

// The level held, committed when the bound lets it: not within CONFIG_BRIGHT_COMMIT_MS of the last brightness commit
// tried, unless `now` is a planned restart's. A failed one stays pending and is tried again once its second is up, so a
// full NVS costs one attempt and one line a second, not one a tick. Under s_lock.
static void commit_bright(bool now)
{
    if (!s_bright_pending) return;
    const int64_t t = now_ms();
    if (!now && s_bright_tried && t - s_bright_at_ms < CONFIG_BRIGHT_COMMIT_MS) return;
    const uint8_t level = atomic_load(&s_bright);
    s_bright_tried = true;
    s_bright_at_ms = t;
    if (!commit_u8("bright", level)) {
        ESP_LOGW(TAG, "save_brightness 0x%02x: FAILED, tried again in a second", level);
        return;
    }
    s_bright_stored = level;
    s_bright_pending = false;
    ESP_LOGI(TAG, "save_brightness 0x%02x: ok", level);
}

void config_save_brightness(uint8_t level)
{
    lock();
    atomic_store(&s_bright, level);
    s_bright_pending = level != s_bright_stored;
    commit_bright(false);
    unlock();
}

void config_store_tick(void)
{
    lock();
    commit_bright(false);
    unlock();
}

void config_store_flush(void)
{
    lock();
    commit_bright(true);
    unlock();
}

uint8_t config_load_columns(void) { return atomic_load(&s_columns); }

bool config_save_columns(uint8_t n)
{
    if (n < 1 || n > 3) return false;
    lock();
    bool ok = n == config_load_columns() || commit_u8("grid", n);
    if (ok) atomic_store(&s_columns, n);
    else ESP_LOGW(TAG, "Live grid preference could not be saved");
    unlock();
    return ok;
}

bool config_load_muted(void) { return atomic_load(&s_muted); }

bool config_save_muted(bool muted)
{
    lock();
    bool ok = true;
    if (muted != atomic_load(&s_muted)) {
        ok = commit_u8("muted", muted ? 1 : 0);
        if (ok) atomic_store(&s_muted, muted);
        ESP_LOGI(TAG, "save_muted %d: %s", (int)muted, ok ? "ok" : "FAILED");
    }
    unlock();
    return ok;
}
