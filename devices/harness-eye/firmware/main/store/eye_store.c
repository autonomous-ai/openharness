#include "store/eye_store.h"

#include "core/eye_offkey.h"
#include "esp_log.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "eye";

// A macro, so the step is a literal inside the format and the error goes out as its number: the line is fixed words
// and numbers that a check can see in the source, with no %s (the log line rule).
#define fail(what, err) ESP_LOGE(TAG, "eye store fail " what " err=%d", (int)(err))

// Erases only when IDF says the partition cannot be used as it is; any other init error leaves the flash alone and
// reads as an error, which the rule turns into off.
static esp_err_t start(bool *erased)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        *erased = true;
        err = nvs_flash_erase();
        if (err == ESP_OK) err = nvs_flash_init();
    }
    return err;
}

static eye_key_read_t read_key(uint8_t *value)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open("eye", NVS_READONLY, &h);
    // A namespace never written yet is a key never written yet.
    if (err == ESP_ERR_NVS_NOT_FOUND) return EYE_KEY_MISSING;
    if (err != ESP_OK) {
        fail("open", err);
        return EYE_KEY_ERROR;
    }
    err = nvs_get_u8(h, "off", value);
    nvs_close(h);
    if (err == ESP_OK) return EYE_KEY_VALUE;
    if (err == ESP_ERR_NVS_NOT_FOUND) return EYE_KEY_MISSING;
    fail("read", err);
    return EYE_KEY_ERROR;
}

bool eye_store_load_off(void)
{
    bool erased = false;
    uint8_t value = 0;
    eye_key_read_t read = EYE_KEY_ERROR;
    esp_err_t err = start(&erased);
    if (err == ESP_OK) read = read_key(&value);
    else fail("init", err);

    bool off = eye_offkey_at_boot(erased, read, value);
    if (off && !(read == EYE_KEY_VALUE && value == 1)) eye_store_save_off(true);
    return off;
}

void eye_store_save_off(bool off)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open("eye", NVS_READWRITE, &h);
    if (err != ESP_OK) {
        fail("open", err);
        return;
    }
    err = nvs_set_u8(h, "off", off ? 1 : 0);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    if (err != ESP_OK) fail("write", err);
}
