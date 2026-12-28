// audio_capture.c's speaker path (#4851): the NS4150B enable (GPIO54) is driven low before it becomes an output, the
// ES8311 gets no amplifier pin and no GPIO interface, and play_beep raises the pin only between esp_codec_dev_open and
// esp_codec_dev_close on every path (a failed open, a failed write, a recording that opens mid-beep), with each step's
// crumb written before the step. The source is included so its static play_beep can be driven; every IDF call is a
// recording stub.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/audio_capture.c"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// What the speaker path did, in order, as words: "pa=0", "pa=1", "pa:out", "open", "vol", "write" (once for a run of
// blocks), "close", "crumb:<phase>".
static char s_log[1024];
static int s_writes;          // blocks written since the log was cleared
static int s_fail_write_at;   // the block whose write fails (1-based; 0: none)
static int s_record_at;       // the block during whose write a recording opens (1-based; 0: none)
static int s_silence_at, s_speech_bytes;
static bool s_fail_open, s_fail_close;
// The codec calls that put the ES8311 on the I2C bus, and how many of them saw audio_beep_active() false (#5474).
static int s_codec_calls, s_codec_calls_idle;

static void codec_call(void)
{
    s_codec_calls++;
    if (!audio_beep_active()) s_codec_calls_idle++;
}
static es8311_codec_cfg_t s_es8311_cfg;
static TaskFunction_t s_task_fn;

static void note(const char *word)
{
    const size_t n = strlen(s_log);
    snprintf(s_log + n, sizeof s_log - n, "%s%s", n ? " " : "", word);
}

static bool log_ends_with(const char *word)
{
    const size_t n = strlen(s_log), w = strlen(word);
    return n >= w && !strcmp(s_log + n - w, word) && (n == w || s_log[n - w - 1] == ' ');
}

static void clear(void)
{
    s_log[0] = '\0';
    s_writes = s_fail_write_at = s_record_at = 0;
    s_silence_at = s_speech_bytes = 0;
    s_fail_open = s_fail_close = false;
    s_open = false;
    s_codec_calls = s_codec_calls_idle = 0;
}

// ---- the stubs ----
esp_err_t gpio_set_level(gpio_num_t gpio, uint32_t level)
{
    CHECK(gpio == BSP_PA_IO);   // the only pin the speaker path drives
    note(level ? "pa=1" : "pa=0");
    return ESP_OK;
}

esp_err_t gpio_config(const gpio_config_t *cfg)
{
    CHECK(cfg->pin_bit_mask == 1ULL << BSP_PA_IO);
    note((cfg->mode & GPIO_MODE_OUTPUT) ? "pa:out" : "pa:in");
    return ESP_OK;
}

static char s_tx_tok, s_rx_tok, s_bus_tok, s_data_tok, s_ctrl_tok, s_es7210_tok, s_es8311_tok, s_mic_tok, s_spk_tok,
    s_task_tok;
esp_err_t i2s_new_channel(const i2s_chan_config_t *cfg, i2s_chan_handle_t *tx, i2s_chan_handle_t *rx)
{
    (void)cfg;
    *tx = (i2s_chan_handle_t)(void *)&s_tx_tok;
    *rx = (i2s_chan_handle_t)(void *)&s_rx_tok;
    return ESP_OK;
}
esp_err_t i2s_channel_init_std_mode(i2s_chan_handle_t h, const i2s_std_config_t *cfg) { (void)h; (void)cfg; return ESP_OK; }
esp_err_t i2s_channel_register_event_callback(i2s_chan_handle_t h, const i2s_event_callbacks_t *cbs, void *ctx)
{
    (void)h; (void)cbs; (void)ctx;
    return ESP_OK;
}
esp_err_t i2s_channel_enable(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
esp_err_t i2s_channel_disable(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
esp_err_t i2s_del_channel(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
i2c_master_bus_handle_t board_i2c_get(void) { return (i2c_master_bus_handle_t)(void *)&s_bus_tok; }

const audio_codec_data_if_t *audio_codec_new_i2s_data(audio_codec_i2s_cfg_t *cfg)
{
    (void)cfg;
    return (const audio_codec_data_if_t *)(void *)&s_data_tok;
}
const audio_codec_ctrl_if_t *audio_codec_new_i2c_ctrl(audio_codec_i2c_cfg_t *cfg)
{
    (void)cfg;
    return (const audio_codec_ctrl_if_t *)(void *)&s_ctrl_tok;
}
const audio_codec_if_t *es7210_codec_new(es7210_codec_cfg_t *cfg)
{
    (void)cfg;
    return (const audio_codec_if_t *)(void *)&s_es7210_tok;
}
const audio_codec_if_t *es8311_codec_new(es8311_codec_cfg_t *cfg)
{
    s_es8311_cfg = *cfg;
    return (const audio_codec_if_t *)(void *)&s_es8311_tok;
}
int audio_codec_delete_codec_if(const audio_codec_if_t *codec) { (void)codec; return 0; }
int audio_codec_delete_ctrl_if(const audio_codec_ctrl_if_t *ctrl) { (void)ctrl; return 0; }
int audio_codec_delete_data_if(const audio_codec_data_if_t *data) { (void)data; return 0; }

esp_codec_dev_handle_t esp_codec_dev_new(esp_codec_dev_cfg_t *cfg)
{
    return cfg->dev_type == ESP_CODEC_DEV_TYPE_OUT ? (void *)&s_spk_tok : (void *)&s_mic_tok;
}
int esp_codec_dev_open(esp_codec_dev_handle_t dev, esp_codec_dev_sample_info_t *fs)
{
    (void)fs;
    CHECK(dev == &s_spk_tok);
    note("open");
    codec_call();
    return s_fail_open ? -1 : ESP_CODEC_DEV_OK;
}
int esp_codec_dev_set_out_vol(esp_codec_dev_handle_t dev, int volume)
{
    CHECK(dev == &s_spk_tok && volume == BEEP_VOLUME);
    note("vol");
    codec_call();
    return ESP_CODEC_DEV_OK;
}
int esp_codec_dev_set_in_gain(esp_codec_dev_handle_t dev, float db_value) { (void)dev; (void)db_value; return 0; }
int esp_codec_dev_write(esp_codec_dev_handle_t dev, void *data, int len)
{
    CHECK(dev == &s_spk_tok && data == s_tone && len > 0 && len <= (int)sizeof s_tone);
    if (!log_ends_with("write")) note("write");
    s_writes++;
    if (audio_speaking() && s_writes==1) {
        CHECK(!audio_played());
        CHECK(audio_speech_level()>0);
        CHECK(s_tone[0]==-4500 && s_tone[1]==4500);
    }
    if (audio_speaking()) {
        if (s_speech_bytes >= 700 * 2) {
            static const int16_t silence[TONE_BLOCK_SAMPLES];
            CHECK(!memcmp(data, silence, (size_t)len));
        }
        s_speech_bytes += len;
        if (s_writes == s_silence_at) audio_silence();
    }
    codec_call();
    if (s_writes == s_record_at) s_open = true;   // audio_capture_start, on the recorder's task
    return s_writes == s_fail_write_at ? -1 : ESP_CODEC_DEV_OK;
}
int esp_codec_dev_read(esp_codec_dev_handle_t dev, void *data, int len) { (void)dev; (void)data; (void)len; return 0; }
int esp_codec_dev_close(esp_codec_dev_handle_t dev)
{
    CHECK(dev == &s_spk_tok);
    if (audio_speaking()) CHECK(!audio_played());
    note("close");
    codec_call();
    return s_fail_close ? -1 : ESP_CODEC_DEV_OK;
}
void esp_codec_dev_delete(esp_codec_dev_handle_t dev) { (void)dev; }

void last_words_phase(lw_task_t task, const char *phase)
{
    CHECK(task == LW_VOICE && strlen(phase) < 12);   // the crumb slot keeps 11 characters (crash_record.h CR_NAME)
    char word[32];
    snprintf(word, sizeof word, "crumb:%s", phase);
    note(word);
}

BaseType_t xTaskCreate(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio, TaskHandle_t *out)
{
    (void)name; (void)stack; (void)arg; (void)prio;
    s_task_fn = fn;
    *out = (TaskHandle_t)(void *)&s_task_tok;
    return pdPASS;
}
uint32_t ulTaskNotifyTake(BaseType_t clear_on_exit, TickType_t wait) { (void)clear_on_exit; (void)wait; return 1; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdPASS; }
int64_t esp_timer_get_time(void) { return 0; }
const char *esp_err_to_name(esp_err_t code) { (void)code; return "err"; }

// A whole beep: each crumb before its step, the amplifier on only between the open and the close, and off at the end.
static const char *const BEEP = "crumb:beep.open open vol crumb:beep.pa_on pa=1 crumb:beep.write write "
                                "crumb:beep.pa_off pa=0 crumb:beep.close close crumb:beep.done";

int main(void)
{
    const int blocks = (int)((beep_tone_samples() + TONE_BLOCK_SAMPLES - 1) / TONE_BLOCK_SAMPLES);
    CHECK(blocks > 3);

    // Init: the pin is low before it is an output, and nothing else touches it; the codec can drive no pin.
    clear();
    audio_beep_init();
    CHECK(!strcmp(s_log, "pa=0 pa:out"));
    CHECK(s_es8311_cfg.pa_pin == -1 && s_es8311_cfg.gpio_if == NULL);
    CHECK(s_es8311_cfg.codec_mode == ESP_CODEC_DEV_WORK_MODE_DAC);
    CHECK(s_task_fn == beep_task && s_beep_task);
    clear();
    audio_beep_init();   // once only: a second call leaves the pin alone
    CHECK(!s_log[0]);

    // An ordinary beep: every block written. audio_beep_active() holds from the open to the close, so the supply's
    // minute read keeps off the bus, and is false again after (#5474).
    clear();
    CHECK(!audio_beep_active());
    play_beep();
    CHECK(!strcmp(s_log, BEEP) && s_writes == blocks);
    CHECK(s_codec_calls == blocks + 3 && s_codec_calls_idle == 0 && !audio_beep_active());

    // The open fails: the amplifier is never raised, and the crumb says the beep is over.
    clear();
    s_fail_open = true;
    play_beep();
    CHECK(!strcmp(s_log, "crumb:beep.open open crumb:beep.done"));
    CHECK(s_codec_calls == 1 && s_codec_calls_idle == 0 && !audio_beep_active());

    // A write fails: the amplifier goes off and the codec closes, as after a whole beep.
    clear();
    s_fail_write_at = 3;
    play_beep();
    CHECK(!strcmp(s_log, BEEP) && s_writes == 3);
    CHECK(s_codec_calls_idle == 0 && !audio_beep_active());

    // A recording opens during the second block: the beep stops at the next block, the amplifier off, the codec closed.
    clear();
    s_record_at = 2;
    play_beep();
    CHECK(!strcmp(s_log, BEEP) && s_writes == 2);
    CHECK(s_codec_calls_idle == 0 && !audio_beep_active());

    // PCM accepted by the codec can still be in the 120 ms DMA ring when the amp turns off.
    clear();
    static int16_t spoken[700];
    for (int i=0;i<320;i++) spoken[i]=i%2 ? 4500 : -4500;
    CHECK(audio_speech_level()==0);
    CHECK(audio_speak(spoken, 700) && audio_speaking());
    CHECK(!audio_speak(spoken, 700));
    play_beep();
    CHECK(!audio_speaking() && audio_played() && !strcmp(s_log, BEEP));
    CHECK(s_speech_bytes >= (700 + 12 * 160) * 2);
    CHECK(audio_speech_level()==0);
    const int last = s_writes;
    clear();
    play_beep();
    CHECK(!audio_speaking() && audio_played());   // a chime cannot overwrite the speech outcome
    clear();
    CHECK(audio_speak(spoken, 700) && !audio_played());
    s_fail_open = true;
    play_beep();
    CHECK(!audio_speaking() && !audio_played() && !s_writes);
    for (int i = 1; i <= last; i++) {
        clear();
        CHECK(audio_speak(spoken, 700));
        s_fail_write_at = i;
        play_beep();
        CHECK(!audio_speaking() && !audio_played() && s_writes == i);
        clear();
        CHECK(audio_speak(spoken, 700));
        s_silence_at = i;
        play_beep();
        CHECK(!audio_speaking() && !audio_played() && s_writes == i);
    }
    clear();
    CHECK(audio_speak(spoken, 700));
    s_record_at = last;
    play_beep();
    CHECK(!audio_speaking() && !audio_played());
    clear();
    CHECK(audio_speak(spoken, 700));
    s_fail_close = true;
    play_beep();
    CHECK(!audio_speaking() && !audio_played());
    clear();
    CHECK(audio_speak(spoken, 700));
    audio_silence();
    play_beep();
    CHECK(!audio_speaking() && !audio_played() && s_writes == 0);
    // A recording already open: nothing at all, not even a crumb.
    clear();
    s_open = true;
    play_beep();
    CHECK(!s_log[0] && s_writes == 0 && !audio_beep_active());

    printf("test_audio_beep: %d checks ok\n", checks);
    return 0;
}
