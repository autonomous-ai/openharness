// Host-test stand-in for esp_codec_dev.h: the device calls audio_capture.c makes, declarations only (the test defines
// them).
#pragma once
#include <stdint.h>

typedef struct audio_codec_data_if_t audio_codec_data_if_t;
typedef struct audio_codec_ctrl_if_t audio_codec_ctrl_if_t;
typedef struct audio_codec_if_t audio_codec_if_t;
typedef void *esp_codec_dev_handle_t;

#define ESP_CODEC_DEV_OK 0
typedef enum { ESP_CODEC_DEV_TYPE_IN = 1, ESP_CODEC_DEV_TYPE_OUT = 2 } esp_codec_dev_type_t;
typedef struct {
    uint8_t bits_per_sample;
    uint8_t channel;
    uint16_t channel_mask;
    uint32_t sample_rate;
} esp_codec_dev_sample_info_t;
typedef struct {
    esp_codec_dev_type_t dev_type;
    const audio_codec_if_t *codec_if;
    const audio_codec_data_if_t *data_if;
} esp_codec_dev_cfg_t;

esp_codec_dev_handle_t esp_codec_dev_new(esp_codec_dev_cfg_t *cfg);
int esp_codec_dev_open(esp_codec_dev_handle_t dev, esp_codec_dev_sample_info_t *fs);
int esp_codec_dev_set_out_vol(esp_codec_dev_handle_t dev, int volume);
int esp_codec_dev_set_in_gain(esp_codec_dev_handle_t dev, float db_value);
int esp_codec_dev_write(esp_codec_dev_handle_t dev, void *data, int len);
int esp_codec_dev_read(esp_codec_dev_handle_t dev, void *data, int len);
int esp_codec_dev_close(esp_codec_dev_handle_t dev);
void esp_codec_dev_delete(esp_codec_dev_handle_t dev);
