// config_store.c on a fake NVS that counts opens and commits (#5477): the settings are read once, a save of the value
// already held commits nothing, a brightness drag commits at most once a second and its last level within the next
// tick past that second, and a planned restart's flush commits what is pending.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_timer.h"
#include "freertos/semphr.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sys/config_store.h"

static int failures;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); failures++; } } while (0)

// ---- the fake NVS: one namespace's keys, as stored; what is set is stored at the commit ----
static int opens, commits;
static bool fail_commit;
static struct { bool has_bright, has_muted, has_lang; uint8_t bright, muted; char lang[16]; uint64_t speech; char pins[2048]; size_t pins_len; } stored, staged;
static int64_t now_us;

int64_t esp_timer_get_time(void) { return now_us; }
const char *esp_err_to_name(esp_err_t code) { (void)code; return "err"; }
esp_err_t nvs_flash_init(void) { return ESP_OK; }
esp_err_t nvs_flash_erase(void) { return ESP_OK; }
esp_err_t nvs_open(const char *ns, nvs_open_mode_t mode, nvs_handle_t *out)
{
    (void)ns; (void)mode;
    opens++;
    staged = stored;
    *out = 1;
    return ESP_OK;
}
void nvs_close(nvs_handle_t h) { (void)h; }
esp_err_t nvs_get_u8(nvs_handle_t h, const char *key, uint8_t *out)
{
    (void)h;
    if (!strcmp(key, "bright") && stored.has_bright) { *out = stored.bright; return ESP_OK; }
    if (!strcmp(key, "muted") && stored.has_muted) { *out = stored.muted; return ESP_OK; }
    return ESP_FAIL;
}
esp_err_t nvs_set_u8(nvs_handle_t h, const char *key, uint8_t value)
{
    (void)h;
    if (!strcmp(key, "bright")) { staged.has_bright = true; staged.bright = value; }
    if (!strcmp(key, "muted")) { staged.has_muted = true; staged.muted = value; }
    return ESP_OK;
}
esp_err_t nvs_get_u64(nvs_handle_t h, const char *key, uint64_t *out)
{
    (void)h;
    if (strcmp(key, "speech") || !stored.speech) return ESP_FAIL;
    *out = stored.speech;
    return ESP_OK;
}
esp_err_t nvs_set_u64(nvs_handle_t h, const char *key, uint64_t value)
{
    (void)h;
    if (!strcmp(key, "speech")) staged.speech = value;
    return ESP_OK;
}
esp_err_t nvs_get_str(nvs_handle_t h, const char *key, char *out, size_t *len)
{
    (void)h;
    if (strcmp(key, "vlang") || !stored.has_lang || strlen(stored.lang) + 1 > *len) return ESP_FAIL;
    strcpy(out, stored.lang);
    return ESP_OK;
}
esp_err_t nvs_set_str(nvs_handle_t h, const char *key, const char *value)
{
    (void)h;
    if (!strcmp(key, "vlang")) { staged.has_lang = true; snprintf(staged.lang, sizeof staged.lang, "%s", value); }
    return ESP_OK;
}
esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *out, size_t *len)
{
    (void)h;
    if (strcmp(key, "pins") || !stored.pins_len || stored.pins_len > *len) return ESP_FAIL;
    memcpy(out, stored.pins, *len = stored.pins_len);
    return ESP_OK;
}
esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *value, size_t len)
{
    (void)h;
    if (strcmp(key, "pins") || !len || len > sizeof staged.pins) return ESP_FAIL;
    memcpy(staged.pins, value, staged.pins_len = len);
    return ESP_OK;
}
esp_err_t nvs_erase_key(nvs_handle_t h, const char *key)
{
    (void)h;
    if (strcmp(key, "pins") || !staged.pins_len) return ESP_FAIL;
    staged.pins_len = 0;
    return ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t h)
{
    (void)h;
    if (fail_commit) return ESP_FAIL;
    commits++;
    stored = staged;
    return ESP_OK;
}

// ---- a mutex that is always free: the test runs on one thread ----
struct host_mutex { int unused; };
static struct host_mutex the_mutex;
SemaphoreHandle_t xSemaphoreCreateMutex(void) { return &the_mutex; }
BaseType_t xSemaphoreTake(SemaphoreHandle_t m, TickType_t wait) { (void)m; (void)wait; return pdTRUE; }
BaseType_t xSemaphoreGive(SemaphoreHandle_t m) { (void)m; return pdTRUE; }

static void at_ms(int64_t ms) { now_us = ms * 1000; }

static void boot(uint8_t bright, bool muted, const char *lang)
{
    memset(&stored, 0, sizeof stored);
    stored.has_bright = stored.has_muted = stored.has_lang = true;
    stored.bright = bright;
    stored.muted = muted;
    snprintf(stored.lang, sizeof stored.lang, "%s", lang);
    at_ms(10000);
    config_store_init();
}

static void test_read_once(void)
{
    boot(100, false, "vi");
    const int at_boot = opens;
    char lang[CFG_VLANG_MAX];
    for (int i = 0; i < 100; i++) {
        CHECK(config_load_brightness() == 100);
        CHECK(!config_load_muted());
        config_load_voicelang(lang, sizeof lang);
        CHECK(!strcmp(lang, "vi"));
    }
    CHECK(opens == at_boot);   // held in RAM: no open for a load
}

static void test_no_commit_when_unchanged(void)
{
    boot(100, true, "en");
    const int before = commits, opened = opens;
    config_save_brightness(100);
    CHECK(config_save_muted(true));
    CHECK(config_save_voicelang("en"));
    at_ms(20000);
    config_store_tick();
    config_store_flush();
    CHECK(commits == before && opens == opened);
}

static void test_brightness_drag_commits_once_a_second_and_its_last_level(void)
{
    boot(100, true, "en");
    const int before = commits;
    CHECK(CONFIG_BRIGHT_COMMIT_MS == 1000);
    at_ms(20000);
    config_save_brightness(10);   // the drag's first level: no commit in the last second, so it goes now
    CHECK(commits == before + 1 && stored.bright == 10);
    for (int i = 1; i < 20; i++) {   // the rest of the drag, 20 levels in a second
        at_ms(20000 + i * 50);
        config_save_brightness((uint8_t)(10 + i));
        config_store_tick();
        CHECK(config_load_brightness() == 10 + i);   // the screen's level at once
    }
    CHECK(commits == before + 1 && stored.bright == 10);   // held: at most one commit a second
    at_ms(20999);
    config_store_tick();
    CHECK(commits == before + 1);
    at_ms(21000);
    config_store_tick();   // the trailing commit: the drag's last level
    CHECK(commits == before + 2 && stored.bright == 29);
    at_ms(25000);
    config_store_tick();   // nothing pending
    CHECK(commits == before + 2);
}

static void test_muted_and_language_commit_at_once(void)
{
    boot(100, true, "en");
    const int before = commits;
    at_ms(20000);
    CHECK(config_save_muted(false));
    CHECK(config_save_voicelang("vi"));
    CHECK(commits == before + 2 && stored.muted == 0 && !strcmp(stored.lang, "vi"));
    CHECK(!config_load_muted());
}

// What the speaker knows of the port is there after a start, is written at once, and the same again writes nothing. One that did not get there is tried again.
static void test_speech_is_kept(void)
{
    boot(100, true, "en");
    CHECK(!config_load_speech());
    const int before = commits;
    config_save_speech(0x11F82D3C2Dull);
    CHECK(commits == before + 1 && stored.speech == 0x11F82D3C2Dull && config_load_speech() == 0x11F82D3C2Dull);
    config_save_speech(0x11F82D3C2Dull);
    CHECK(commits == before + 1);
    config_store_init();
    CHECK(config_load_speech() == 0x11F82D3C2Dull && config_load_brightness() == 100);
    fail_commit = true;
    config_save_speech(5);
    fail_commit = false;
    CHECK(config_load_speech() == 0x11F82D3C2Dull);
    config_save_speech(5);
    CHECK(stored.speech == 5);
}

typedef char pin_t[CFG_PIN_BYTES];
// The pins: a save writes nothing where it is asked, the next tick does, and a start has them in their order. None is no key in the store.
static void test_pins_are_kept(void)
{
    boot(100, true, "en");
    static pin_t is[CFG_PINS_MAX];
    CHECK(config_load_pins(is) == 0);
    const int before = commits, opened = opens;
    config_save_pins((const pin_t[]){"b", "a"}, 2);
    CHECK(opens == opened && commits == before);
    config_store_tick();
    config_store_tick();
    CHECK(commits == before + 1);
    config_store_init();
    CHECK(config_load_pins(is) == 2 && !strcmp(is[0], "b") && !strcmp(is[1], "a") && config_load_brightness() == 100);
    fail_commit = true;
    config_save_pins((const pin_t[]){"c"}, 1);
    at_ms(20000);
    const int tries = opens;
    for (int ms = 20000; ms < 21000; ms += 100) { at_ms(ms); config_store_tick(); }
    CHECK(opens == tries + 1);                 // once a second
    fail_commit = false;
    config_store_flush();                      // a planned restart does not wait for it
    config_store_init();
    CHECK(config_load_pins(is) == 1 && !strcmp(is[0], "c"));
    config_save_pins(NULL, 0);
    at_ms(30000);
    config_store_tick();
    CHECK(!stored.pins_len);
    config_store_init();
    CHECK(config_load_pins(is) == 0);
    static pin_t many[CFG_PINS_MAX];
    for (int i = 0; i < CFG_PINS_MAX; i++) snprintf(many[i], sizeof many[i], "agent-%d", i);
    config_save_pins((const pin_t *)many, CFG_PINS_MAX);
    at_ms(40000);
    config_store_tick();
    config_store_init();
    CHECK(config_load_pins(is) == CFG_PINS_MAX && !memcmp(is, many, sizeof is));
}

static void test_odd_pins_are_none(void)
{
    enum { CUT, NO_END, EMPTY, TWICE, TOO_MANY, WAYS };
    for (int way = 0; way < WAYS; way++) {
        boot(100, true, "en");
        pin_t *at = (pin_t *)stored.pins;
        strcpy(at[0], "a");
        strcpy(at[1], way == TWICE ? "a" : way == EMPTY ? "" : "b");
        if (way == NO_END) memset(at[1], 'x', sizeof at[1]);
        stored.pins_len = way == CUT ? 2 * sizeof *at - 5 : way == TOO_MANY ? (CFG_PINS_MAX + 1) * sizeof *at : 2 * sizeof *at;
        config_store_init();
        static pin_t is[CFG_PINS_MAX];
        CHECK(config_load_pins(is) == 0 && config_load_brightness() == 100);
    }
}

static void test_flush_before_a_restart(void)
{
    boot(100, true, "en");
    at_ms(20000);
    config_save_brightness(50);
    at_ms(20100);
    config_save_brightness(60);   // pending: within the second
    CHECK(stored.bright == 50);
    config_store_flush();          // a planned restart's flush
    CHECK(stored.bright == 60);
    const int after = commits;
    config_store_flush();          // nothing more to write
    CHECK(commits == after);
}

static void test_a_failed_commit_is_said_and_kept_pending(void)
{
    boot(100, true, "en");
    at_ms(20000);
    fail_commit = true;
    CHECK(!config_save_muted(false));   // "Could not save." as today
    CHECK(config_load_muted());          // the value held is the one stored
    const int tried = opens;
    config_save_brightness(70);          // tried at once, and fails
    CHECK(stored.bright == 100 && opens == tried + 1);
    for (int ms = 20100; ms < 21000; ms += 100) {   // the ticks within its second try nothing: one attempt a second
        at_ms(ms);
        config_store_tick();
    }
    CHECK(opens == tried + 1);
    fail_commit = false;
    at_ms(21000);
    config_store_tick();                 // retried at the next tick past its second
    CHECK(stored.bright == 70 && opens == tried + 2);
}

int main(void)
{
    test_read_once();
    boot(100, true, "en");
    test_no_commit_when_unchanged();
    test_brightness_drag_commits_once_a_second_and_its_last_level();
    test_muted_and_language_commit_at_once();
    test_speech_is_kept();
    test_pins_are_kept();
    test_odd_pins_are_none();
    test_flush_before_a_restart();
    test_a_failed_commit_is_said_and_kept_pending();
    if (failures) return 1;
    puts("test_config_store: ok");
    return 0;
}
