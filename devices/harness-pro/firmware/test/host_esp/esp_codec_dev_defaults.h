// Host-test stand-in for esp_codec_dev_defaults.h: the interfaces and codecs audio_capture.c creates, declarations
// only (the test defines them). es8311_codec_cfg_t keeps the fields the Pro sets and the amplifier's.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "esp_codec_dev.h"

#define ES7210_CODEC_DEFAULT_ADDR 0x80
#define ES8311_CODEC_DEFAULT_ADDR 0x30
typedef enum { ESP_CODEC_DEV_WORK_MODE_ADC = 1, ESP_CODEC_DEV_WORK_MODE_DAC = 2 } esp_codec_dec_work_mode_t;
typedef struct audio_codec_gpio_if_t audio_codec_gpio_if_t;

typedef struct { uint8_t port; void *rx_handle; void *tx_handle; } audio_codec_i2s_cfg_t;
typedef struct { uint8_t port; uint8_t addr; void *bus_handle; } audio_codec_i2c_cfg_t;
typedef struct { const audio_codec_ctrl_if_t *ctrl_if; } es7210_codec_cfg_t;
typedef struct {
    const audio_codec_ctrl_if_t *ctrl_if;
    const audio_codec_gpio_if_t *gpio_if;
    esp_codec_dec_work_mode_t codec_mode;
    int16_t pa_pin;
    bool pa_reverted;
    bool use_mclk;
} es8311_codec_cfg_t;

const audio_codec_data_if_t *audio_codec_new_i2s_data(audio_codec_i2s_cfg_t *cfg);
const audio_codec_ctrl_if_t *audio_codec_new_i2c_ctrl(audio_codec_i2c_cfg_t *cfg);
const audio_codec_if_t *es7210_codec_new(es7210_codec_cfg_t *cfg);
const audio_codec_if_t *es8311_codec_new(es8311_codec_cfg_t *cfg);
int audio_codec_delete_codec_if(const audio_codec_if_t *codec);
int audio_codec_delete_ctrl_if(const audio_codec_ctrl_if_t *ctrl);
int audio_codec_delete_data_if(const audio_codec_data_if_t *data);
