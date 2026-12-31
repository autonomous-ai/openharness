// Microphone capture for the Pro. Taken from the round firmware's audio_capture.c (the Habitat/Pod build): the same
// full-duplex I2S set-up, because the ES7210 and the ES8311 share BCLK and WS and an RX-only channel leaves the
// shared clocks mis-configured (silence). The speaker and the notification tone use the same bounded writes.
#include "audio/audio_capture.h"
#include "audio/beep_tone.h"
#include "audio/speech_power.h"

#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "board/board_i2c.h"
#include "board/power.h"
#include "sys/config_store.h"
#include "sys/last_words.h"
#include "task_stacks.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "driver/i2s_std.h"
#include "esp_codec_dev.h"
#include "esp_codec_dev_defaults.h"
#include "esp_log.h"
#include "esp_private/periph_ctrl.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hal/i2s_ll.h"

#ifdef AUDIO_LENT
#include "chief_codecs.h"
#include "small_speaker.h"
#else
#include "audio/port_usual.h"
#include "board_pins.h"
#endif

static const char *TAG = "audio_cap";

enum { DMA_FRAMES = 160, DMA_DESCRIPTORS = 12 };   // 120 ms at 16 kHz

static i2s_chan_handle_t s_rx;
static esp_codec_dev_handle_t s_mic;
static atomic_bool s_open;   // the mic stream; read by the beep task
static esp_codec_dev_handle_t s_spk;
static TaskHandle_t s_beep_task;
#ifdef AUDIO_LENT
static audio_codecs_t s_lent;
static atomic_bool s_wanted, s_here;
#define s_rx_overruns (*s_lent.overruns)
#define BSP_PA_IO s_lent.amplifier
uint32_t audio_capture_overruns(void) { return atomic_load(&s_here) ? atomic_load(&s_rx_overruns) : 0; }
bool audio_capture_init(void) { return atomic_load(&s_here); }
#else
static i2s_chan_handle_t s_tx;
static const audio_codec_data_if_t *s_data_if;
static const audio_codec_ctrl_if_t *s_ctrl_if, *s_spk_ctrl;
static const audio_codec_if_t *s_es7210, *s_es8311;
static atomic_uint s_rx_overruns;

uint32_t audio_capture_overruns(void) { return atomic_load(&s_rx_overruns); }

static bool rx_overrun(i2s_chan_handle_t channel, i2s_event_data_t *event, void *ctx)
{
    (void)channel; (void)event; (void)ctx;
    if (atomic_load_explicit(&s_open, memory_order_relaxed)) atomic_fetch_add_explicit(&s_rx_overruns, 1, memory_order_relaxed);   // else nobody listens
    return false;
}
#endif

// Each codec is opened once and stays open. Opening and closing one stops and sets the I2S clocks, and in that very millisecond the
// USB block lost packets of the computer's frames, or did not answer at all, which resets the Pro (#4851; 2026-12-29: three of three
// resets, and 18 of 27 lost frames of Chief's voice). It was done at each turn of a talk. Both are opened before the cable starts
// (audio_beep_init); one that could not be, or that failed since, is opened as it is needed.
// Opening the speaker stops the clock that the microphone runs on too, and sets it anew. The ES7210 is started on a clock that stays, as
// at every recording before: the speaker is opened first, and for one that failed later the microphone is closed.
static bool s_mic_on, s_spk_on;
static bool codec_on(esp_codec_dev_handle_t dev, bool *on)
{
    if (*on) return true;
    if (dev == s_spk && s_mic_on) {
        (void)esp_codec_dev_close(s_mic);
        s_mic_on = false;
    }
    esp_codec_dev_sample_info_t fs = { .sample_rate = AUDIO_SAMPLE_RATE, .channel = 1, .bits_per_sample = 16 };
    *on = esp_codec_dev_open(dev, &fs) == ESP_CODEC_DEV_OK;
    if (*on && dev == s_mic) {
        // esp_codec_dev_open may leave the I2S RX clock disabled.
        const esp_err_t en = i2s_channel_enable(s_rx);
        if (en != ESP_OK && en != ESP_ERR_INVALID_STATE) ESP_LOGW(TAG, "i2s enable: %s", esp_err_to_name(en));
        esp_codec_dev_set_in_gain(s_mic, 37.5);   // higher analog mic gain
    }
    return *on;
}

#ifndef AUDIO_LENT
// How esp_codec_dev puts each of them to sleep (es8311_suspend, es7210_stop), and the register that tells whether it was on: written straight
// to the chips, as at a start nobody has them open.
static const uint8_t ES8311_SLEEP[][2] = {{0x32, 0x00}, {0x17, 0x00}, {0x0E, 0xFF}, {0x12, 0x02}, {0x14, 0x00}, {0x0D, 0xFA}, {0x15, 0x00}, {0x02, 0x10},
                                          {0x00, 0x00}, {0x00, 0x1F}, {0x01, 0x30}, {0x01, 0x00}, {0x45, 0x00}, {0x0D, 0xFC}, {0x02, 0x00}};
static const uint8_t ES7210_SLEEP[][2] = {{0x47, 0xFF}, {0x48, 0xFF}, {0x49, 0xFF}, {0x4A, 0xFF}, {0x4B, 0xFF}, {0x4C, 0xFF}, {0x40, 0xC0}, {0x01, 0x7F}, {0x06, 0x07}};

static void codec_sleeps(uint8_t addr, uint8_t tells, const uint8_t (*regs)[2], size_t n, char found[4])
{
    enum { WAIT_MS = 20 };   // a chip that does not answer must not hold the start
    const i2c_device_config_t cfg = {.dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = addr >> 1, .scl_speed_hz = BSP_I2C_FREQ_HZ};
    const i2c_master_bus_handle_t bus = board_i2c_get();
    i2c_master_dev_handle_t dev;
    uint8_t was;
    strcpy(found, "?");
    if (!bus || i2c_master_bus_add_device(bus, &cfg, &dev) != ESP_OK) return;
    if (i2c_master_transmit_receive(dev, &tells, 1, &was, 1, WAIT_MS) == ESP_OK) {
        snprintf(found, 4, "%02X", was);
        for (size_t i = 0; i < n && i2c_master_transmit(dev, regs[i], 2, WAIT_MS) == ESP_OK; i++) {}
    }
    (void)i2c_master_bus_rm_device(dev);
}

const char *audio_quiet(void)
{
    static char found[40];
    char speaker[4], mic[4];
    // The amplifier first: all that follows may be heard in it.
    (void)gpio_set_level(BSP_PA_IO, 0);
    const gpio_config_t pa = {.pin_bit_mask = 1ULL << BSP_PA_IO, .mode = GPIO_MODE_OUTPUT};
    (void)gpio_config(&pa);
    codec_sleeps(ES8311_CODEC_DEFAULT_ADDR, 0x0D, ES8311_SLEEP, sizeof ES8311_SLEEP / sizeof ES8311_SLEEP[0], speaker);
    codec_sleeps(ES7210_CODEC_DEFAULT_ADDR, 0x06, ES7210_SLEEP, sizeof ES7210_SLEEP / sizeof ES7210_SLEEP[0], mic);
    PERIPH_RCC_ATOMIC() {   // the two clocks of its own, its registers, and with the bus clock the one at the codecs' pin
        i2s_ll_tx_disable_clock(I2S_LL_GET_HW(I2S_NUM_0));
        i2s_ll_rx_disable_clock(I2S_LL_GET_HW(I2S_NUM_0));
        i2s_ll_reset_register(I2S_NUM_0);
        i2s_ll_enable_bus_clock(I2S_NUM_0, false);
    }
    snprintf(found, sizeof found, "es8311 0D=%s es7210 06=%s", speaker, mic);
    return found;
}

static bool capture_init_failed(const char *why)
{
    if (s_mic) { esp_codec_dev_delete(s_mic); s_mic = NULL; }
    if (s_es7210) { audio_codec_delete_codec_if(s_es7210); s_es7210 = NULL; }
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

    // Full-duplex I2S (BSP-exact): both channels are created and enabled.
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    chan_cfg.auto_clear = true;   // an idle TX channel plays silence, not stale DMA contents
    chan_cfg.dma_frame_num = DMA_FRAMES;
    chan_cfg.dma_desc_num = DMA_DESCRIPTORS;
    if (i2s_new_channel(&chan_cfg, &s_tx, &s_rx) != ESP_OK) return capture_init_failed("I2S allocation");

    i2s_std_config_t std = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = BSP_I2S_MCLK,
            .bclk = BSP_I2S_BCLK,
            .ws = BSP_I2S_WS,
            .dout = BSP_I2S_DOUT,
            .din = BSP_I2S_DIN,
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

    // esp_codec_dev: I2S data interface + the ES7210 over the shared I2C control bus.
    audio_codec_i2s_cfg_t i2s_cfg = { .port = I2S_NUM_0, .rx_handle = s_rx, .tx_handle = s_tx };
    s_data_if = audio_codec_new_i2s_data(&i2s_cfg);
    if (!s_data_if) return capture_init_failed("I2S interface allocation");

    audio_codec_i2c_cfg_t i2c_cfg = {
        .port = I2C_NUM_0,
        .addr = ES7210_CODEC_DEFAULT_ADDR,
        .bus_handle = board_i2c_get(),
    };
    s_ctrl_if = audio_codec_new_i2c_ctrl(&i2c_cfg);
    if (!s_ctrl_if) return capture_init_failed("control interface allocation");

    // mic_selected stays at the driver default, as in the vendor BSP and the round firmware: an explicit wrong
    // selection captures silence.
    es7210_codec_cfg_t es_cfg = { .ctrl_if = s_ctrl_if };
    s_es7210 = es7210_codec_new(&es_cfg);
    if (!s_es7210) return capture_init_failed("codec allocation");

    esp_codec_dev_cfg_t dev_cfg = {
        .dev_type = ESP_CODEC_DEV_TYPE_IN,
        .codec_if = s_es7210,
        .data_if = s_data_if,
    };
    s_mic = esp_codec_dev_new(&dev_cfg);
    if (!s_mic) return capture_init_failed("device allocation");
    ESP_LOGI(TAG, "mic (ES7210) ready");
    return true;
}
#endif

// ES8311 speaker path for the notification beep (beep_tone.c) and Chief's words, written 20 ms at a time. It shares the I2S and the I2C
// bus with the microphone.
#define TONE_BLOCK_SAMPLES (AUDIO_SAMPLE_RATE / 50)
// Below full scale: board V3 lost all power ~175 ms into a beep at volume 100 (2026-12-07), as the amp's draw grows
// with the volume. That beep was a full-scale square wave that started at full amplitude.
// In dB: esp_codec_dev's curve is volume / 2 - 50, and the ES8311 driver adds 3.6 for the hw_gain nobody sets (a 3.3 V DAC
// before a 5 V amplifier). So at the DAC 60 is -16.5, 90 is -1.5, 93 is full scale and 100 is +3.5, where the peaks of a
// loud clip are cut.
#define BEEP_VOLUME 60
// Chief's words have a volume of their own, which the computer sets: 60 until it does, and never more. At 90 the first clip
// took a V3 board's power 200 ms in (2026-12-29: its peak 32113 of 32768, its rms 6559), as the beep had at 100, and a V3
// board has lost it at 70 too. Panel, chip and amplifier share one input limit, and past it the supply falls in about a
// millisecond. At 60 it never has on a good port. What a weak one bears is speech_power.h's.
#define FADE_SAMPLES (AUDIO_SAMPLE_RATE / 100)       // 10 ms
#ifdef AUDIO_LENT
#define BEGIN_SAMPLES FADE_SAMPLES
#else
#define BEGIN_SAMPLES (AUDIO_SAMPLE_RATE / 10)       // a clip comes up over 100 ms: both that took the power on 31 December did it with their first words
#endif
#define RISE_SAMPLES (AUDIO_SAMPLE_RATE * 3 / 10)    // on a weak port he comes up to his volume over 300 ms
static atomic_uint s_speech_volume = SPEECH_MOST;
void audio_speech_volume(unsigned percent) { atomic_store(&s_speech_volume, percent * SPEECH_MOST / 60); }   // the computer's loudest is 60
static int16_t s_tone[TONE_BLOCK_SAMPLES];

// ---- what the port gives (speech_power.h) ----
// The supply at rest, read while nothing plays and nobody records. At a start panel, codecs, light and cable come on within two seconds, and it sinks
// under each of them: so it is read ten times a second until it has stood still for one, and nothing is heard before that, but six seconds after the
// start at the latest. From then on once a second: another device may come onto the hub.
#define REST_READS 10
#define REST_STILL_MV 50
#define REST_LATEST_MS 6000
static speech_power_t s_power;                          // the speaker's task alone
static unsigned s_rest[REST_READS], s_rests;            // … and these
static int64_t s_awake_us;
static atomic_uint s_rest_mv, s_bears = SPEECH_MOST;    // as last read, 0 never; and the volume that is safe by it
static atomic_bool s_ready, s_took_power;
bool audio_speech_ready(void) { return atomic_load(&s_ready); }
bool audio_supply(unsigned *mv, unsigned *volume, bool *took_power)
{
    *mv = atomic_load(&s_rest_mv);
    *volume = atomic_load(&s_bears);
    *took_power = atomic_load(&s_took_power);
    return audio_speech_ready() && *mv;
}

#ifdef AUDIO_LENT
static unsigned bears(unsigned wanted, unsigned mv) { return speech_power_volume(&s_power, wanted, mv); }
static void power_kept(void) { config_save_speech(speech_power_kept(&s_power)); }
#else
static port_usual_t s_port;                             // the speaker's task alone, too
static int64_t now_ms(void) { return esp_timer_get_time() / 1000; }
static unsigned bears(unsigned wanted, unsigned mv) { return port_usual_volume(&s_port, speech_power_volume(&s_power, wanted, mv), mv, now_ms()); }
static void power_kept(void) { config_save_speech(speech_power_kept(&s_power) | (uint64_t)port_usual_kept(&s_port) << 56); }   // the byte that speech_power.h leaves free
#endif

static void rests_at(unsigned mv)
{
    if (!mv) return;
    atomic_store(&s_bears, speech_power_volume(&s_power, SPEECH_MOST, mv));
    atomic_store(&s_rest_mv, mv);
}

static void supply_rests(void)
{
    unsigned vbus, vsys;
    bool limited;
    if (!s_open && power_supply(&vbus, &vsys, &limited)) {
        rests_at(vbus);
        s_rest[s_rests++ % REST_READS] = vbus;
        unsigned least = vbus, most = vbus;
        for (unsigned i = 0; i < REST_READS && i < s_rests; i++) {
            if (s_rest[i] < least) least = s_rest[i];
            if (s_rest[i] > most) most = s_rest[i];
        }
        if (s_rests >= REST_READS && most - least <= REST_STILL_MV) atomic_store(&s_ready, true);
    }
    if (esp_timer_get_time() - s_awake_us >= REST_LATEST_MS * 1000LL) atomic_store(&s_ready, true);
}

// The amplifier is ours, not the codec driver's (#4851: the first beep after a new image once hung the V3 Pro inside
// esp_codec_dev_open, which also raised it; the bench, driving it by hand in this order, never hung): on only while something
// plays.
// Each step's crumb goes to RTC memory before the step runs (a few stores, no log line), so the next boot after a
// hang names the step that never finished; "beep.done" afterwards keeps a later reset from being blamed on the beep.
static const int16_t *s_clip;
static atomic_uint s_have, s_speech_level;   // the clip's samples so far
static atomic_bool s_waits;                  // … and it waits for more
static atomic_bool s_speaking, s_whole, s_silenced, s_played, s_unheard;
unsigned audio_speech_level(void) { return atomic_load(&s_speech_level); }
bool audio_speech_waits(void) { return atomic_load(&s_waits); }
bool audio_speaking(void) { return atomic_load(&s_speaking); }
bool audio_played(void) { return !audio_speaking() && atomic_load(&s_played); }
bool audio_unheard(void) { return !audio_speaking() && atomic_load(&s_unheard); }
void audio_silence(void) { atomic_store(&s_silenced, true); }

// Only the cable reader offers a clip and adds to it. The end of the last write releases the shared PSRAM buffer.
bool audio_speak(const int16_t *samples, uint32_t count, bool whole)
{
    if (!s_beep_task || s_open || !samples || !count || audio_speaking() || audio_beep_active()) return false;
    s_clip = samples;
    atomic_store(&s_played, false);
    atomic_store(&s_unheard, true);
    atomic_store(&s_silenced, false);
    audio_speak_more(count, whole);
    atomic_store(&s_speaking, true);
    xTaskNotifyGive(s_beep_task);
    return true;
}

void audio_speak_more(uint32_t count, bool whole)
{
    atomic_store(&s_have, count);   // first how many, then that they are all: whoever reads them turns it round
    atomic_store(&s_whole, whole);
}

// What is known of a clip's sound so far: its highest sample and its rms, of 32768.
typedef struct { uint64_t sum; unsigned seen, peak, rms; } sound_t;
static void sound_heard(sound_t *sound, unsigned have)
{
    if (sound->seen == have) return;
    for (; sound->seen < have; sound->seen++) {
        const int sample = s_clip[sound->seen];
        const unsigned size = (unsigned)(sample < 0 ? -sample : sample);
        if (size > sound->peak) sound->peak = size;
        sound->sum += (uint64_t)size * size;
    }
    const uint64_t mean = sound->sum / have;
    unsigned root = 0;
    for (unsigned bit = 1u << 15; bit; bit >>= 1)
        if ((uint64_t)(root + bit) * (root + bit) <= mean) root += bit;
    sound->rms = root;
}

// The supply while the amplifier draws, on the speaker's own task: read before the amplifier goes on and then every 20 ms
// (about 1 ms on the I2C bus; the DMA ring holds 120 ms of sound). Each new low is said at once, so if the power goes the
// last line is how far it had fallen. A chip that does not answer is left alone for the rest of the clip.
#define VBUS_FALL_MV 250
#define VSYS_FALL_MV 150
#define NEW_LOW_MV 25
// The chip measures each of the two once a second (every new low of 16 clips lay on one second's grid, 31 December) and gives the same value until then: whether a step down
// helped is seen in the one after it. That it holds the current back it says as it is.
#define SUPPLY_MEASURED_MS 1200
#define SUPPLY_HELD_MS 200
typedef struct { unsigned vbus_first, vsys_first, vbus_mv, vsys_mv, limited, reads; bool limited_first, lost, held; } supply_low_t;
// True when it falls: under where it stood before the amplifier drew, or the chip begins to hold the input current back.
static bool supply_falls(supply_low_t *low, unsigned ms)
{
    unsigned vbus, vsys;
    bool limited;
    if (low->lost) return false;
    if (!power_supply(&vbus, &vsys, &limited)) { low->lost = true; return false; }
    if (!low->reads++) {
        low->vbus_first = low->vbus_mv = vbus;
        low->vsys_first = low->vsys_mv = vsys;
        low->limited_first = limited;
        return false;
    }
    const bool news = vbus + NEW_LOW_MV <= low->vbus_mv || vsys + NEW_LOW_MV <= low->vsys_mv || (limited && !low->limited);
    if (vbus < low->vbus_mv) low->vbus_mv = vbus;
    if (vsys < low->vsys_mv) low->vsys_mv = vsys;
    low->limited += limited;
    if (news) ESP_LOGI(TAG, "chief supply ms=%u vbus_mv=%u vsys_mv=%u limited=%d", ms, vbus, vsys, limited);
    low->held = limited && !low->limited_first;
    return low->held || vbus + VBUS_FALL_MV < low->vbus_first || vsys + VSYS_FALL_MV < low->vsys_first;
}

// The codec at this volume, then the amplifier on. False: the codec is not open and there is nothing to turn off; `ok` false: it
// is, and must be.
static bool speaker_on(unsigned volume, bool *ok)
{
    last_words_phase(LW_VOICE, "beep.open");
    if (!codec_on(s_spk, &s_spk_on)) {
        ESP_LOGW(TAG, "spk open failed");
        last_words_phase(LW_VOICE, "beep.done");
        return false;
    }
    *ok = esp_codec_dev_set_out_vol(s_spk, (int)volume) == ESP_CODEC_DEV_OK;
    last_words_phase(LW_VOICE, "beep.pa_on");
    if (*ok) *ok = gpio_set_level(BSP_PA_IO, 1) == ESP_OK;
    if (!*ok) ESP_LOGW(TAG, "spk enable failed");
    return true;
}

static void codec_failed(esp_codec_dev_handle_t dev, bool *on)   // the next use opens it anew
{
    ESP_LOGW(TAG, "%s failed", dev == s_mic ? "mic read" : "spk write");
    (void)esp_codec_dev_close(dev);
    *on = false;
}

static bool speaker_write(size_t count)
{
    if (esp_codec_dev_write(s_spk, s_tone, (int)(count * sizeof s_tone[0])) == ESP_CODEC_DEV_OK) return true;
    codec_failed(s_spk, &s_spk_on);
    return false;
}

// The person cut Chief off, or a recording began.
static bool words_cut(void) { return atomic_load(&s_silenced) || s_open; }

#ifdef AUDIO_LENT
// The round dial's amplifier needs a moment after its pin goes high: words that are sent at once lose their beginning.
static bool speaker_comes_up(void)
{
    enum { UP_MS = 200 };
    bool ok = true;
    memset(s_tone, 0, sizeof s_tone);
    for (int ms = 0; ok && ms < UP_MS && !words_cut(); ms += 20) ok = speaker_write(TONE_BLOCK_SAMPLES);
    return ok;
}
#endif

static bool speaker_off(void)
{
    last_words_phase(LW_VOICE, "beep.pa_off");
    const bool ok = gpio_set_level(BSP_PA_IO, 0) == ESP_OK;
    last_words_phase(LW_VOICE, "beep.done");
    return ok;
}

static void play_tone(void)
{
    const unsigned bears = atomic_load(&s_bears), volume = bears < BEEP_VOLUME ? bears : BEEP_VOLUME;
    bool ok;
    if (!audio_speech_ready() || !volume || !speaker_on(volume, &ok)) return;
    last_words_phase(LW_VOICE, "beep.write");   // once for the whole tone, not per 20 ms block
    const size_t total = beep_tone_samples();
    for (size_t offset = 0, count; ok && !s_open && offset < total; offset += count) {   // a recording stops it within a block
        count = total - offset < TONE_BLOCK_SAMPLES ? total - offset : TONE_BLOCK_SAMPLES;
        beep_tone_render(s_tone, offset, count);
        ok = speaker_write(count);
    }
    (void)speaker_off();
    ESP_LOGI(TAG, "beep");
}

// How loud it is at the microphone while nobody records, as a mean amplitude, and nothing of it is kept: whether a clip could be
// heard is known from the log alone. The converter's offset and what is under 120 Hz are left out (as voice_buffer.c does).
typedef struct { uint64_t sum; uint32_t n; int x, y; } mic_t;
static void mic_hears(mic_t *mic)
{
    int16_t pcm[DMA_FRAMES];
    size_t bytes;
    for (int i = 0; i < DMA_DESCRIPTORS && s_mic_on && !s_open && i2s_channel_read(s_rx, pcm, sizeof pcm, &bytes, 0) == ESP_OK; i++) {
        for (size_t k = 0; k < bytes / sizeof pcm[0]; k++) {
            mic->y = pcm[k] - mic->x + mic->y * 61 / 64;
            mic->x = pcm[k];
            mic->sum += (unsigned)(mic->y < 0 ? -mic->y : mic->y);
        }
        mic->n += (uint32_t)(bytes / sizeof pcm[0]);
    }
}
static unsigned mic_level(const mic_t *mic) { return mic->n ? (unsigned)(mic->sum / mic->n) : 0; }

// Chief's words, from the first of them on. True when all of them left the speaker.
static bool play_words(void)
{
    const unsigned told = atomic_load(&s_speech_volume), wanted = told < SPEECH_MOST ? told : SPEECH_MOST;
    unsigned volume = wanted, mv = atomic_load(&s_rest_mv), dry_ms = 0;
    supply_low_t low = {0};
    (void)supply_falls(&low, 0);   // where it stands before the amplifier draws
    if (!low.lost && (!mv || low.vbus_first < mv)) mv = low.vbus_first;
    if (mv) volume = bears(wanted, mv);
    if (wanted && !volume) {
        ESP_LOGW(TAG, "chief is not heard: no voice is safe at %u mV", mv);
        return false;
    }
    const bool weak = volume < wanted;
    bool turned = false;
    sound_t sound = {0};
    mic_t before = {0}, mic = {0};
    mic_hears(&before);   // the last tenth of a second of the room
    // Said before a sample leaves, and the volume kept in the crumb: a power loss then names its cause.
    sound_heard(&sound, atomic_load(&s_have));
    char why[24] = "";
#ifndef AUDIO_LENT
    if (mv && volume < speech_power_volume(&s_power, wanted, mv)) snprintf(why, sizeof why, " usual_mv=%u", s_port.usual);   // softer for that; 0: not known yet
#endif
    ESP_LOGI(TAG, "chief plays volume=%u vbus_mv=%u peak=%u rms=%u ms=%u%s", volume, mv, sound.peak, sound.rms, sound.seen / (AUDIO_SAMPLE_RATE / 1000), why);
#ifndef AUDIO_LENT
    if (mv && wanted) port_usual_begun(&s_port, mv, now_ms());
#endif
    if (mv && volume && speech_power_begins(&s_power, volume, mv)) power_kept();
    bool ok;
    if (!speaker_on(volume, &ok)) {
        if (speech_power_over(&s_power, mv, false)) power_kept();
        return false;
    }
    char crumb[12];
    snprintf(crumb, sizeof crumb, "say.v%u", volume > 100 ? 100 : volume);
    last_words_phase(LW_VOICE, crumb);
#ifdef AUDIO_LENT
    ok = ok && speaker_comes_up();
#endif
    const int64_t on_us = esp_timer_get_time();
    size_t offset = 0, faded = 0;   // the sound comes in at the start, and over 10 ms after each time it ran dry
#ifdef AUDIO_LENT
    small_speaker_t small;   // the words are made for it as they are written, 3 ms late: a clip's last 3 are not heard
#endif
    int64_t fell_us = -1;   // the last step down in a fall that goes on (-1: it does not fall)
    int64_t dry_us = -1;   // since when it has been dry (-1: it is not)
    bool all = false;
    while (ok && !words_cut()) {
        const bool whole = atomic_load(&s_whole);
        const size_t have = atomic_load(&s_have);
        if (whole && offset == have) { all = true; break; }
        const size_t left = have - offset, count = left < TONE_BLOCK_SAMPLES ? left : TONE_BLOCK_SAMPLES;
        const int64_t now_us = esp_timer_get_time();
        if (!whole && left < TONE_BLOCK_SAMPLES) {   // dry: what is queued still plays, then the ring is silent by itself
            if (dry_us < 0) dry_us = now_us;
            if (now_us - dry_us >= SPEECH_DRY_MS * 1000LL) break;
            if (now_us - dry_us >= SPEECH_GAP_MS * 1000LL) atomic_store(&s_waits, true);
            atomic_store(&s_speech_level, audio_speech_level() * 7 / 8);
            faded = offset;
            vTaskDelay(pdMS_TO_TICKS(10));
            continue;
        }
        if (dry_us >= 0) { dry_ms += (unsigned)((now_us - dry_us) / 1000); dry_us = -1; }
#ifdef AUDIO_LENT
        if (!offset) small_speaker_starts(&small);
#endif
        atomic_store(&s_waits, false);
        sound_heard(&sound, (unsigned)have);
        unsigned energy = 0;
        for (size_t i = 0; i < count; i++) {
            int sample = s_clip[offset + i];
            const size_t in = offset + i - faded, over = faded ? FADE_SAMPLES : BEGIN_SAMPLES;
            if (in < over) sample = sample * (int)in / (int)over;
            if (weak && offset + i < RISE_SAMPLES) sample = sample * (int)(2 * RISE_SAMPLES + 3 * (offset + i)) / (5 * RISE_SAMPLES);
            s_tone[i] = (int16_t)sample;
            energy += (unsigned)(sample < 0 ? -sample : sample);
        }
        // The light follows the words as they are played, however loud the voice was made: against the clip's own rms its
        // middle is near 45, and it reaches the top only on the loudest. A clip of next to nothing moves nothing. Let peaks
        // fall over several 20 ms blocks.
        const unsigned level = energy / (unsigned)count * 60 / (sound.rms > 300 ? sound.rms : 300), tail = audio_speech_level() * 3 / 4;
        atomic_store(&s_speech_level, level < tail ? tail : level > 100 ? 100 : level);
#ifdef AUDIO_LENT
        small_speaker(&small, s_tone, count);
#endif
        if (!(ok = speaker_write(count))) break;
        offset += count;
        atomic_store(&s_unheard, false);
        mic_hears(&mic);
        // The words give way before the supply does. The codec's volume acts at once, on what is queued too. Once more where it is still
        // as low once the chip has measured anew, and with no volume left the clip ends.
        if (!supply_falls(&low, (unsigned)((now_us - on_us) / 1000))) {
            fell_us = -1;
        } else if (fell_us < 0 || now_us - fell_us >= (low.held ? SUPPLY_HELD_MS : SUPPLY_MEASURED_MS) * 1000LL) {
            fell_us = now_us;
            volume = speech_power_falls(&s_power, volume, mv);
            turned = true;
            if (!volume) {
                ESP_LOGW(TAG, "chief stopped: the supply still falls");
                break;
            }
            ok = esp_codec_dev_set_out_vol(s_spk, (int)volume) == ESP_CODEC_DEV_OK;
            ESP_LOGW(TAG, "chief turned down to %u: the supply fell", volume);
        }
    }
    // A successful write only queues PCM. Keep the amp on through one DMA ring of silence plus a block for the final partial
    // descriptor and the I2S FIFO.
    memset(s_tone, 0, sizeof s_tone);
    atomic_store(&s_speech_level, 0);
    atomic_store(&s_waits, false);
    for (size_t quiet = 0; all && quiet < DMA_FRAMES * DMA_DESCRIPTORS + TONE_BLOCK_SAMPLES; quiet += TONE_BLOCK_SAMPLES)
        all = !words_cut() && speaker_write(TONE_BLOCK_SAMPLES);
    all = speaker_off() && all && !words_cut();
#ifndef AUDIO_LENT
    if (turned) port_usual_fell(&s_port, now_ms());
#else
    (void)turned;
#endif
    (void)speech_power_over(&s_power, mv, all);
    power_kept();   // written only where it is news
    rests_at(mv);
    ESP_LOGI(TAG, "chief played=%u total=%u ok=%d volume=%u peak=%u rms=%u dry_ms=%u vbus_mv=%u vbus_min_mv=%u vsys_mv=%u vsys_min_mv=%u "
             "limited=%u reads=%u lost=%d mic_before=%u mic=%u", (unsigned)offset, sound.seen, all, volume, sound.peak, sound.rms, dry_ms,
             low.vbus_first, low.vbus_mv, low.vsys_first, low.vsys_mv, low.limited, low.reads, low.lost, mic_level(&before), mic_level(&mic));
    return all;
}

// Set from before the speaker opens until after it closes, on every path (#5474).
static atomic_bool s_beep_active;
static atomic_bool s_chimes;   // a chime was asked for: the task is woken for other things too

bool audio_beep_active(void) { return atomic_load(&s_beep_active); }

static void play_beep(void)
{
    atomic_store(&s_beep_active, true);
    if (!audio_speaking()) {
        if (!s_open) play_tone();
    } else {
        const bool played = !words_cut() && play_words();
        atomic_store(&s_speech_level, 0);
        // Publish the result before releasing the clip to the cable reader.
        atomic_store(&s_played, played);
        atomic_store(&s_speaking, false);
    }
    atomic_store(&s_beep_active, false);
}

static void supply_starts(void)
{
    const esp_reset_reason_t why = esp_reset_reason();
    s_awake_us = esp_timer_get_time();
    const uint64_t kept = config_load_speech();
#ifndef AUDIO_LENT
    port_usual_starts(&s_port, (uint8_t)(kept >> 56));
#endif
    if (speech_power_starts(&s_power, kept, why == ESP_RST_POWERON || why == ESP_RST_BROWNOUT)) {
#ifndef AUDIO_LENT
        port_usual_fell(&s_port, now_ms());
#endif
        atomic_store(&s_took_power, true);
        ESP_LOGW(TAG, "the power went as chief spoke, at %u mV: no louder than %u there", s_power.mv, s_power.most);
    }
    power_kept();
}

static void codecs_open(void)
{
    if (!codec_on(s_spk, &s_spk_on)) ESP_LOGW(TAG, "speaker (ES8311) does not open yet");
#ifdef AUDIO_LENT
    (void)gpio_set_level(BSP_PA_IO, 0);   // today's codec raised it
#endif
    if (!codec_on(s_mic, &s_mic_on)) ESP_LOGW(TAG, "mic (ES7210) does not open yet");
}

#ifdef AUDIO_LENT
static bool codecs_here(void)   // the speaker's task alone: takes them, or gives them back
{
    static bool started, none;
    const bool wanted = atomic_load(&s_wanted), here = atomic_load(&s_here);
    if (wanted == here || none) return here;
    if (wanted) {
        if (!audio_codecs_lend(&s_lent)) {
            none = true;
            ESP_LOGW(TAG, "chief has no speaker and no microphone");
            return false;
        }
        s_rx = s_lent.rx;
        s_mic = s_lent.mic;
        s_spk = s_lent.spk;
        if (!started) supply_starts();
        started = true;
        codecs_open();
    } else {
        atomic_store(&s_ready, false);
        atomic_store(&s_here, false);
        if (s_mic_on) (void)esp_codec_dev_close(s_mic);
        if (s_spk_on) (void)esp_codec_dev_close(s_spk);
        s_mic_on = s_spk_on = false;
        s_rests = 0;
        audio_codecs_back();
    }
    atomic_store(&s_here, wanted);
    ESP_LOGI(TAG, "chief %s the speaker and the microphone", wanted ? "has" : "gave back");
    return wanted;
}
#endif

static void beep_task(void *arg)
{
    (void)arg;
    for (;;) {
        const bool told = ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(audio_speech_ready() ? 1000 : 100));
#ifdef AUDIO_LENT
        if (!codecs_here()) continue;
#endif
        const bool chimes = atomic_exchange(&s_chimes, false);
        if (!told) supply_rests();
        else if (chimes || audio_speaking()) play_beep();
    }
}

#ifdef AUDIO_LENT
bool audio_prepare(void)
{
    if (!s_beep_task && xTaskCreate(beep_task, "chief_sound", STACK_BEEP, NULL, 5, &s_beep_task) != pdPASS) {
        s_beep_task = NULL;
        return false;
    }
    return true;
}

void audio_take(void)
{
    if (!atomic_exchange(&s_wanted, true) && s_beep_task) xTaskNotifyGive(s_beep_task);
}

void audio_let_go(void)
{
    if (atomic_exchange(&s_wanted, false) && s_beep_task) xTaskNotifyGive(s_beep_task);
}
#else
static void speaker_init_failed(const char *why)
{
    if (s_spk) { esp_codec_dev_delete(s_spk); s_spk = NULL; }
    if (s_es8311) { audio_codec_delete_codec_if(s_es8311); s_es8311 = NULL; }
    if (s_spk_ctrl) { audio_codec_delete_ctrl_if(s_spk_ctrl); s_spk_ctrl = NULL; }
    ESP_LOGW(TAG, "speaker unavailable: %s", why);
}

void audio_beep_init(void)
{
    if (s_beep_task) return;
    // The NS4150B enable (#4851): low first, then an output, so from here on the amplifier is never on, nor its pin
    // floating, whatever fails below. play_beep drives it; the codec has neither a PA pin nor a GPIO interface.
    gpio_set_level(BSP_PA_IO, 0);
    const gpio_config_t pa = { .pin_bit_mask = 1ULL << BSP_PA_IO, .mode = GPIO_MODE_OUTPUT };
    if (gpio_config(&pa) != ESP_OK) { speaker_init_failed("amplifier pin"); return; }
    if (!s_mic && !audio_capture_init()) { ESP_LOGW(TAG, "speaker: I2S unavailable"); return; }
    audio_codec_i2c_cfg_t i2c_cfg = { .port = I2C_NUM_0, .addr = ES8311_CODEC_DEFAULT_ADDR, .bus_handle = board_i2c_get() };
    s_spk_ctrl = audio_codec_new_i2c_ctrl(&i2c_cfg);
    if (!s_spk_ctrl) { speaker_init_failed("control allocation"); return; }
    es8311_codec_cfg_t es_cfg = {
        .ctrl_if = s_spk_ctrl,
        .codec_mode = ESP_CODEC_DEV_WORK_MODE_DAC,
        .pa_pin = -1,   // the NS4150B enable is play_beep's (#4851)
        .use_mclk = true,
    };
    s_es8311 = es8311_codec_new(&es_cfg);
    if (!s_es8311) { speaker_init_failed("codec allocation"); return; }
    esp_codec_dev_cfg_t dev_cfg = { .dev_type = ESP_CODEC_DEV_TYPE_OUT, .codec_if = s_es8311, .data_if = s_data_if };
    s_spk = esp_codec_dev_new(&dev_cfg);
    if (!s_spk) { speaker_init_failed("device allocation"); return; }
    supply_starts();
    if (xTaskCreate(beep_task, "beep", STACK_BEEP, NULL, 5, &s_beep_task) != pdPASS) {
        s_beep_task = NULL;
        speaker_init_failed("task allocation");
        return;
    }
    codecs_open();
    ESP_LOGI(TAG, "speaker (ES8311) ready");
}
#endif

void audio_beep(void)
{
    // At most one chime a second (the round's rule): two turns ending together ring once.
    static atomic_uint_least32_t last;
    const uint32_t now = (uint32_t)(esp_timer_get_time() / 1000);
    uint32_t was = atomic_load(&last);
    if (!s_beep_task || s_open || audio_speaking() || (was && now - was < 1000) || !atomic_compare_exchange_strong(&last, &was, now ? now : 1)) return;
    atomic_store(&s_chimes, true);
    xTaskNotifyGive(s_beep_task);
}

bool audio_capture_start(void)
{
    if (!audio_capture_init()) return false;
    if (s_open) return true;
    if (!codec_on(s_mic, &s_mic_on)) { ESP_LOGE(TAG, "codec open"); return false; }
    // The microphone runs all the time, and what it heard while nobody listened is not the recording's: at most the 120 ms that the
    // ring holds.
    int16_t old[DMA_FRAMES];
    size_t bytes;
    for (int i = 0; i < DMA_DESCRIPTORS && i2s_channel_read(s_rx, old, sizeof old, &bytes, 0) == ESP_OK; i++) {}
    atomic_store(&s_rx_overruns, 0);
    s_open = true;
    ESP_LOGI(TAG, "mic stream open (%d Hz mono)", AUDIO_SAMPLE_RATE);
    return true;
}

int audio_capture_read(uint8_t *buf, int len)
{
    if (!s_open || !codec_on(s_mic, &s_mic_on)) return -1;
    if (esp_codec_dev_read(s_mic, buf, len) == ESP_CODEC_DEV_OK) return len;
    codec_failed(s_mic, &s_mic_on);
    return -1;
}

void audio_capture_stop(void) { s_open = false; }

bool audio_capture_room(int16_t *pcm, size_t samples)
{
#ifdef AUDIO_LENT
    (void)pcm; (void)samples;   // the microphone is the dial's own while nobody talks with Chief
    return false;
#else
    size_t bytes;
    return s_mic_on && !s_open && !audio_speaking() && !audio_beep_active() &&
           i2s_channel_read(s_rx, pcm, samples * sizeof pcm[0], &bytes, 0) == ESP_OK && bytes == samples * sizeof pcm[0];
#endif
}
