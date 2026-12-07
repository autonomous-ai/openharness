// Harness Max's microphone behind the Pro's audio/audio_capture.h: the ES8311's ADC on a full-duplex I2S bus. There is
// no speaker user in M2, so the DAC half, the lock that makes the mic and the speaker take turns, and the chime come
// with M3 (as in v4's file); audio_beep_init and audio_beep are not defined here.
#include "audio/audio_capture.h"

#include <stdatomic.h>

#include "max_i2c.h"
#include "pins_max.h"

#include "driver/i2s_std.h"
#include "esp_codec_dev.h"
#include "esp_codec_dev_defaults.h"
#include "esp_log.h"

static const char *TAG = "max_audio";

// The ES8311's analog PGA moves in 6 dB steps (0..42). The Pro's ES7210 records at 37.5; 36 is the nearest step below.
// Not benched yet.
#define MAX_MIC_GAIN_DB 36.0f

static i2s_chan_handle_t s_rx, s_tx;
static const audio_codec_data_if_t *s_data_if;
static const audio_codec_ctrl_if_t *s_ctrl_if;   // the ES8311 on I2C
static const audio_codec_gpio_if_t *s_gpio_if;
static const audio_codec_if_t *s_adc;
static esp_codec_dev_handle_t s_mic;
static atomic_bool s_open;         // the mic stream is open; the recorder's capture task is its one caller
static atomic_uint s_rx_overruns;

uint32_t audio_capture_overruns(void) { return atomic_load(&s_rx_overruns); }

static bool rx_overrun(i2s_chan_handle_t channel, i2s_event_data_t *event, void *ctx)
{
    (void)channel; (void)event; (void)ctx;
    atomic_fetch_add_explicit(&s_rx_overruns, 1, memory_order_relaxed);
    return false;
}

static bool capture_init_failed(const char *why)
{
    if (s_mic) { esp_codec_dev_delete(s_mic); s_mic = NULL; }
    if (s_adc) { audio_codec_delete_codec_if(s_adc); s_adc = NULL; }
    if (s_gpio_if) { audio_codec_delete_gpio_if(s_gpio_if); s_gpio_if = NULL; }
    if (s_ctrl_if) { audio_codec_delete_ctrl_if(s_ctrl_if); s_ctrl_if = NULL; }
    if (s_data_if) { audio_codec_delete_data_if(s_data_if); s_data_if = NULL; }
    if (s_rx) { i2s_channel_disable(s_rx); i2s_del_channel(s_rx); s_rx = NULL; }
    if (s_tx) { i2s_channel_disable(s_tx); i2s_del_channel(s_tx); s_tx = NULL; }
    ESP_LOGE(TAG, "microphone unavailable: %s", why);
    return false;
}

bool audio_capture_init(void)
{
    if (s_mic) return true;

    // Full duplex, as the Pro: the ES8311's ADC and DAC share BCLK and WS, and the speaker's TX needs the same clocks.
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    chan_cfg.auto_clear = true;   // an idle TX channel plays silence, not stale DMA contents
    chan_cfg.dma_frame_num = 160; // 10 ms of mono PCM at 16 kHz
    chan_cfg.dma_desc_num = 12;   // 120 ms of DMA headroom, independent of the USB sender
    if (i2s_new_channel(&chan_cfg, &s_tx, &s_rx) != ESP_OK) return capture_init_failed("I2S allocation");

    i2s_std_config_t std = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = MAX_I2S_MCLK,
            .bclk = MAX_I2S_BCLK,
            .ws = MAX_I2S_WS,
            .dout = MAX_I2S_DOUT,
            .din = MAX_I2S_DIN,
            .invert_flags = { .mclk_inv = false, .bclk_inv = false, .ws_inv = false },
        },
    };
    if (i2s_channel_init_std_mode(s_tx, &std) != ESP_OK) return capture_init_failed("I2S TX init");
    if (i2s_channel_init_std_mode(s_rx, &std) != ESP_OK) return capture_init_failed("I2S RX init");
    i2s_event_callbacks_t callbacks = {.on_recv_q_ovf = rx_overrun};
    if (i2s_channel_register_event_callback(s_rx, &callbacks, NULL) != ESP_OK)
        return capture_init_failed("I2S callback");
    if (i2s_channel_enable(s_tx) != ESP_OK) return capture_init_failed("I2S TX enable");
    if (i2s_channel_enable(s_rx) != ESP_OK) return capture_init_failed("I2S RX enable");

    audio_codec_i2s_cfg_t i2s_cfg = { .port = I2S_NUM_0, .rx_handle = s_rx, .tx_handle = s_tx };
    s_data_if = audio_codec_new_i2s_data(&i2s_cfg);
    if (!s_data_if) return capture_init_failed("I2S interface allocation");

    i2c_master_bus_handle_t bus = max_i2c_bus();
    if (!bus) return capture_init_failed("no I2C bus");
    audio_codec_i2c_cfg_t i2c_cfg = { .port = MAX_I2C_PORT, .addr = ES8311_CODEC_DEFAULT_ADDR, .bus_handle = bus };
    s_ctrl_if = audio_codec_new_i2c_ctrl(&i2c_cfg);
    s_gpio_if = audio_codec_new_gpio();
    if (!s_ctrl_if || !s_gpio_if) return capture_init_failed("control/GPIO allocation");

    // The ADC half: a mono capture, nothing of the DAC mixed into the second slot. It has no amplifier: recording never
    // powers the speaker.
    es8311_codec_cfg_t adc_cfg = {
        .ctrl_if = s_ctrl_if,
        .gpio_if = s_gpio_if,
        .codec_mode = ESP_CODEC_DEV_WORK_MODE_ADC,
        .pa_pin = -1,
        .use_mclk = true,
        .no_dac_ref = true,
    };
    s_adc = es8311_codec_new(&adc_cfg);
    if (!s_adc) return capture_init_failed("codec allocation");

    esp_codec_dev_cfg_t dev_cfg = { .dev_type = ESP_CODEC_DEV_TYPE_IN, .codec_if = s_adc, .data_if = s_data_if };
    s_mic = esp_codec_dev_new(&dev_cfg);
    if (!s_mic) return capture_init_failed("device allocation");
    ESP_LOGI(TAG, "mic (ES8311 ADC) ready");
    return true;
}

bool audio_capture_start(void)
{
    if (!s_mic && !audio_capture_init()) return false;
    if (atomic_load(&s_open)) return true;
    esp_codec_dev_sample_info_t fs = {
        .sample_rate = AUDIO_SAMPLE_RATE,
        .channel = 1,
        .bits_per_sample = 16,
    };
    if (esp_codec_dev_open(s_mic, &fs) != ESP_CODEC_DEV_OK) {
        ESP_LOGE(TAG, "codec open");
        return false;
    }
    // esp_codec_dev_open may leave the I2S RX clock disabled.
    esp_err_t en = i2s_channel_enable(s_rx);
    if (en != ESP_OK && en != ESP_ERR_INVALID_STATE) ESP_LOGW(TAG, "i2s enable: %s", esp_err_to_name(en));
    esp_codec_dev_set_in_gain(s_mic, MAX_MIC_GAIN_DB);
    atomic_store(&s_rx_overruns, 0);
    atomic_store(&s_open, true);
    ESP_LOGI(TAG, "mic stream open (%d Hz mono)", AUDIO_SAMPLE_RATE);
    return true;
}

int audio_capture_read(uint8_t *buf, int len)
{
    if (!atomic_load(&s_open)) return -1;
    int r = esp_codec_dev_read(s_mic, buf, len);
    return (r == ESP_CODEC_DEV_OK) ? len : -1;
}

void audio_capture_stop(void)
{
    if (!atomic_load(&s_open)) return;
    esp_codec_dev_close(s_mic);
    atomic_store(&s_open, false);
}
