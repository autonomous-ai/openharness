#include "max_turn_ppa.h"

#include "max_turn.h"

#include "driver/ppa.h"
#include "esp_attr.h"
#include "sdkconfig.h"

_Static_assert(MAX_TURN_CCW_DEGREES == 90 || MAX_TURN_CCW_DEGREES == 270, "the turn is a quarter either way");
// ESP-IDF's PPA HAL picks the SRM's 32x32 macro blocks only for a build whose minimum chip revision is v3.0; below it,
// 16x16. max_turn_ppa_safe assumes 32x32.
_Static_assert(CONFIG_ESP_REV_MIN_FULL >= 300, "max_turn_ppa_safe assumes the SRM's 32x32 macro blocks");

static ppa_client_handle_t s_srm;

// From the 2D-DMA's interrupt. The driver has already freed the PPA and taken the turn back by now, so the woken
// caller can queue the next turn at once.
static bool IRAM_ATTR turn_landed(ppa_client_handle_t client, ppa_event_data_t *event, void *done)
{
    (void)client;
    (void)event;
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR((SemaphoreHandle_t)done, &woken);
    return woken == pdTRUE;
}

esp_err_t max_turn_ppa_open(void)
{
    const ppa_client_config_t config = {.oper_type = PPA_OPERATION_SRM, .max_pending_trans_num = 1};
    const ppa_event_callbacks_t callbacks = {.on_trans_done = turn_landed};
    esp_err_t err = ppa_register_client(&config, &s_srm);
    if (err != ESP_OK) return err;
    err = ppa_client_register_event_callbacks(s_srm, &callbacks);
    if (err != ESP_OK) {   // without the callback no turn would ever be seen to land
        ppa_unregister_client(s_srm);
        s_srm = NULL;
    }
    return err;
}

esp_err_t max_turn_ppa_into(const uint16_t *src, int w, int h, uint16_t *pic, int pic_w, int pic_h, size_t pic_bytes,
                            int x, int y, SemaphoreHandle_t landed)
{
    if (!s_srm) return ESP_ERR_INVALID_STATE;
    const ppa_srm_oper_config_t op = {
        .in = {.buffer = src, .pic_w = (uint32_t)w, .pic_h = (uint32_t)h, .block_w = (uint32_t)w, .block_h = (uint32_t)h,
               .srm_cm = PPA_SRM_COLOR_MODE_RGB565},
        .out = {.buffer = pic, .buffer_size = (uint32_t)pic_bytes, .pic_w = (uint32_t)pic_w, .pic_h = (uint32_t)pic_h,
                .block_offset_x = (uint32_t)x, .block_offset_y = (uint32_t)y, .srm_cm = PPA_SRM_COLOR_MODE_RGB565},
        .rotation_angle = MAX_TURN_CCW_DEGREES == 270 ? PPA_SRM_ROTATION_ANGLE_270 : PPA_SRM_ROTATION_ANGLE_90,
        .scale_x = 1.0f,
        .scale_y = 1.0f,
        .mode = PPA_TRANS_MODE_NON_BLOCKING,
        .user_data = landed,
    };
    return ppa_do_scale_rotate_mirror(s_srm, &op);
}
