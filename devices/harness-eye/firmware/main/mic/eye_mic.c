// The mic: I2S0 and the ES7243E's registers written directly, as #5153's probe (eye_probe.c, mic_open) does.
// esp_codec_dev would drive I2C through IDF's new driver, and the expander's bus is the legacy one, which IDF refuses
// beside it at start.
//
// Power: the ES7243E and its MEMS mic run on the Watcher's audio LDO (schematic "MIC ADC & Codec", U10, its EN tied to
// VCC_IN through R85; "Power Topology": a 3.3 V LDO from VCC_IN to the codec, the ADC and the mic). No expander pin
// switches it: R181, which would put it on pin 13 as EXP_AUDIO_EN, is not fitted. So the mic needs no rail beyond the
// system's, which the boot turns on. Pin 12 (BSP_PWR_CODEC_PA) is the speaker's amplifier, and stays off.
//
// I2S0 runs only during a listen: with its clocks off the ES7243E has nothing to sample with, so between listens no
// sound is taken in at all, not merely none sent.
#include "mic/eye_mic.h"

#include <stdatomic.h>
#include <stdbool.h>

#include "board/eye_pins.h"
#include "driver/i2c.h"
#include "driver/i2s_std.h"
#include "esp_err.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

_Static_assert(EYE_MIC_GAIN >= 0 && EYE_MIC_GAIN <= 14, "the ES7243E's PGA steps are 0..14");

enum {
    EYE_MIC_HZ = 16000,
    EYE_MIC_ADDR = 0x14,     // the ES7243E (DRV_ES7243E_I2C_ADDR)
    EYE_MIC_CHUNK = 4096,    // one EV_PCM: 128 ms of sound
    EYE_MIC_READ_MS = 300,   // a chunk is due in 128 ms: past this the I2S is not delivering
    EYE_MIC_STOP_MS = 500,
    EYE_MIC_PRIO = 6,        // above the machine (5): the task drains the DMA while the machine sends
};

static const char *TAG = "eye";

static eye_post_fn s_post;
static i2s_chan_handle_t s_rx;
static SemaphoreHandle_t s_go, s_idle;   // a listen for the task; the task has stopped writing and posting
static atomic_bool s_run;
static volatile uint32_t s_lost;   // DMA buffers the driver dropped because the task fell behind (counted in its ISR)
// The listen's, set by eye_mic_start before s_go. s_buf stays set until an eye_mic_stop finds the task stopped.
static uint32_t s_gen, s_bytes;
static uint8_t *s_buf;

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

static void post_fail(uint32_t gen)
{
    const eye_event_t ev = {.kind = EYE_EV_MIC_FAIL, .now_ms = now_ms(), .gen = gen};
    s_post(&ev);
}

// The wave's bar: the chunk's peak |sample| >> 7 on 0..255 (full scale, -32768, would be 256).
static uint8_t level(const uint8_t *p, uint32_t n)
{
    uint32_t peak = 0;
    for (uint32_t i = 0; i + 1 < n; i += 2) {
        const int32_t v = (int16_t)(uint16_t)(p[i] | p[i + 1] << 8);   // little-endian, read bytewise: no alignment
        const uint32_t a = (uint32_t)(v < 0 ? -v : v);
        if (a > peak) peak = a;
    }
    peak >>= 7;
    return peak > 255 ? 255 : (uint8_t)peak;
}

static esp_err_t codec_reg(uint8_t reg, uint8_t val)
{
    const uint8_t b[2] = {reg, val};
    return i2c_master_write_to_device(EYE_I2C_PORT, EYE_MIC_ADDR, b, sizeof b, pdMS_TO_TICKS(100));
}

// The probe's mic_open sequence, verbatim (esp_codec_dev's es7243e_open, then its enable), then the gain as the probe's
// REC set it over the enable's 0x10 (the PGA on at 0 dB). It stops at the first refused write: a half-set codec records
// nothing worth sending, and the stop's bound holds.
static esp_err_t codec_open(void)
{
    static const uint8_t seq[][2] = {
        {0x01, 0x3A}, {0x00, 0x80}, {0xF9, 0x00}, {0x04, 0x02}, {0x04, 0x01}, {0xF9, 0x01}, {0x00, 0x1E}, {0x01, 0x00},
        {0x02, 0x00}, {0x03, 0x20}, {0x04, 0x01}, {0x0D, 0x00}, {0x05, 0x00}, {0x06, 0x03}, {0x07, 0x00}, {0x08, 0xFF},
        {0x09, 0xCA}, {0x0A, 0x85}, {0x0B, 0x00}, {0x0E, 0xBF}, {0x0F, 0x80}, {0x14, 0x0C}, {0x15, 0x0C}, {0x17, 0x02},
        {0x18, 0x26}, {0x19, 0x77}, {0x1A, 0xF4}, {0x1B, 0x66}, {0x1C, 0x44}, {0x1E, 0x00}, {0x1F, 0x0C}, {0x20, 0x1A},
        {0x21, 0x1A}, {0x00, 0x80}, {0x01, 0x3A}, {0x16, 0x3F}, {0x16, 0x00},
        // enable
        {0xF9, 0x00}, {0x04, 0x01}, {0x17, 0x01}, {0x20, 0x10}, {0x21, 0x10}, {0x00, 0x80}, {0x01, 0x3A}, {0x16, 0x3F},
        {0x16, 0x00},
        // gain
        {0x20, 0x10 | EYE_MIC_GAIN}, {0x21, 0x10 | EYE_MIC_GAIN},
    };
    for (size_t i = 0; i < sizeof seq / sizeof seq[0]; i++) {
        const esp_err_t e = codec_reg(seq[i][0], seq[i][1]);
        if (e != ESP_OK) return e;
    }
    return ESP_OK;
}

static bool on_lost(i2s_chan_handle_t rx, i2s_event_data_t *ev, void *ctx)
{
    (void)rx;
    (void)ev;
    (void)ctx;
    s_lost++;   // the task resets and reads it only while the channel, and so this ISR, is off
    return false;
}

static void record(uint32_t gen, uint8_t *buf, uint32_t bytes)
{
    s_lost = 0;
    if (i2s_channel_enable(s_rx) != ESP_OK) {
        ESP_LOGE(TAG, "eye mic fail clock");
        post_fail(gen);
        return;
    }
    // At each listen, once MCLK runs: the ES7243E is clocked from it, and the probe wrote it so.
    if (codec_open() != ESP_OK) {
        ESP_LOGE(TAG, "eye mic fail codec");
        post_fail(gen);
    } else {
        for (uint32_t off = 0; off < bytes && atomic_load(&s_run);) {
            const uint32_t n = bytes - off < EYE_MIC_CHUNK ? bytes - off : EYE_MIC_CHUNK;
            size_t got = 0;
            if (i2s_channel_read(s_rx, buf + off, n, &got, pdMS_TO_TICKS(EYE_MIC_READ_MS)) != ESP_OK || got != n) {
                ESP_LOGE(TAG, "eye mic fail read");
                post_fail(gen);
                break;
            }
            const eye_event_t ev = {.kind = EYE_EV_PCM, .now_ms = now_ms(), .gen = gen,
                                    .u.pcm = {.data = buf + off, .len = n, .level = level(buf + off, n)}};
            s_post(&ev);
            off += n;
        }
    }
    if (i2s_channel_disable(s_rx) != ESP_OK) ESP_LOGE(TAG, "eye mic fail clock off");
    // A dropped buffer is a gap in the sound the host gets, with its byte count still whole: seen here, not heard.
    if (s_lost) ESP_LOGW(TAG, "eye mic lost %u", (unsigned)s_lost);
}

static void mic_task(void *arg)
{
    (void)arg;
    for (;;) {
        xSemaphoreTake(s_go, portMAX_DELAY);
        record(s_gen, s_buf, s_bytes);
        xSemaphoreGive(s_idle);
    }
}

void eye_mic_init(eye_post_fn post)
{
    s_post = post;
    // 8 DMA buffers of 512 samples (256 ms) where the default holds 90 ms: the task may wait on a full queue while the
    // machine sends, and the driver drops sound once every buffer is full.
    i2s_chan_config_t chan = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    chan.dma_desc_num = 8;
    chan.dma_frame_num = 512;
    ESP_ERROR_CHECK(i2s_new_channel(&chan, NULL, &s_rx));
    // Seeed's BSP_I2S_DUPLEX_MONO_CFG(16000) with its RX as bsp_audio_init sets it: the right slot. DOUT is the
    // speaker's, unused.
    const i2s_std_config_t std = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(EYE_MIC_HZ),
        .slot_cfg = {.data_bit_width = I2S_DATA_BIT_WIDTH_16BIT, .slot_bit_width = I2S_SLOT_BIT_WIDTH_AUTO,
                     .slot_mode = I2S_SLOT_MODE_MONO, .slot_mask = I2S_STD_SLOT_RIGHT, .ws_width = 16, .ws_pol = false,
                     .bit_shift = true, .left_align = true, .big_endian = false, .bit_order_lsb = false},
        .gpio_cfg = {.mclk = EYE_I2S_MCLK, .bclk = EYE_I2S_BCLK, .ws = EYE_I2S_WS, .dout = I2S_GPIO_UNUSED,
                     .din = EYE_I2S_DIN},
    };
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(s_rx, &std));
    const i2s_event_callbacks_t cbs = {.on_recv_q_ovf = on_lost};
    ESP_ERROR_CHECK(i2s_channel_register_event_callback(s_rx, &cbs, NULL));

    static StaticSemaphore_t go, idle;
    s_go = xSemaphoreCreateBinaryStatic(&go);
    s_idle = xSemaphoreCreateBinaryStatic(&idle);
    static StackType_t stack[4096];
    static StaticTask_t task;
    xTaskCreateStatic(mic_task, "eye_mic", sizeof stack, NULL, EYE_MIC_PRIO, stack, &task);
}

void eye_mic_start(uint32_t gen, uint8_t *buf, uint32_t bytes)
{
    if (!buf) {
        ESP_LOGE(TAG, "eye mic fail nomem");
        post_fail(gen);
        return;
    }
    if (s_buf) {
        // The last listen's task never stopped (its stop logged `eye mic stuck`) and may still write into its buffer.
        // This listen fails rather than share the task; its buffer was never the task's, so it goes now.
        ESP_LOGE(TAG, "eye mic fail busy");
        heap_caps_free(buf);
        post_fail(gen);
        return;
    }
    s_gen = gen;
    s_buf = buf;
    s_bytes = bytes;
    atomic_store(&s_run, true);
    xSemaphoreGive(s_go);
}

void eye_mic_stop(void)
{
    if (!s_buf) return;   // no listen started, or its start failed
    atomic_store(&s_run, false);
    if (xSemaphoreTake(s_idle, pdMS_TO_TICKS(EYE_MIC_STOP_MS)) != pdTRUE) {
        // Freed now, the buffer could take the task's late writes into someone else's memory. Kept, the next stop
        // frees it once the task is seen stopped.
        ESP_LOGE(TAG, "eye mic stuck");
        return;
    }
    heap_caps_free(s_buf);
    s_buf = NULL;
}
