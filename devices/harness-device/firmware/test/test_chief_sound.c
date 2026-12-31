// The one speaker and microphone between today's driver (main/audio_capture.c) and Chief's (the Pro's), both whole, on codecs that note what is done to
// them: today's chime and recording are the same before he comes and after he goes, he has both codecs open for as long as he is there and opens none
// at a turn, and neither ever touches them while the other has them.
#include <assert.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "audio/audio_capture.c"

// today's, by their own names
#undef audio_capture_start
#undef audio_capture_read
#undef audio_capture_stop
bool audio_capture_start(void);
int audio_capture_read(uint8_t *buf, int len);
void audio_capture_stop(void);
void audio_notify_init(void);
void audio_notify_done(void);
bool audio_notify_set_muted(bool muted);
void today_task(void);
void today_overrun(void);
extern uint64_t chief_sound_flash;

#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n  %s\n", __FILE__, __LINE__, #c, s_log); abort(); } } while (0)

static char s_log[4096];
static void note(const char *what)
{
    const size_t n = strlen(s_log);
    if (n >= strlen(what) && !strcmp(s_log + n - strlen(what), what)) return;   // a run of the same is one
    snprintf(s_log + n, sizeof s_log - n, "%s%s", n ? " " : "", what);
}
static void clear(void) { s_log[0] = 0; }

// ---- tasks: each runs on this thread, for as many wakes as it is given ----
static struct { TaskFunction_t fn; int told; } s_task[2];
static int s_tasks, s_turns, s_locked;
static jmp_buf s_out;
static int64_t s_us = 60 * 1000000LL;
int64_t esp_timer_get_time(void) { return s_us; }
BaseType_t xTaskCreate(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio, TaskHandle_t *out)
{
    (void)name; (void)stack; (void)arg; (void)prio;
    assert(s_tasks < 2);
    s_task[s_tasks].fn = fn;
    *out = (TaskHandle_t)(void *)&s_task[s_tasks++];
    return pdPASS;
}
BaseType_t xTaskNotifyGive(TaskHandle_t t) { ((__typeof__(&s_task[0]))(void *)t)->told = 1; return pdPASS; }
static int s_who;
uint32_t ulTaskNotifyTake(BaseType_t all, TickType_t wait)
{
    (void)all;
    if (!s_turns--) longjmp(s_out, 1);
    const int told = s_task[s_who].told;
    s_task[s_who].told = 0;
    if (!told && wait == portMAX_DELAY) longjmp(s_out, 1);
    if (!told) s_us += (int64_t)wait * 1000;
    return (uint32_t)told;
}
static bool turn(int who, int turns)   // false: it waits for the codecs
{
    s_who = who;
    s_turns = turns;
    const int how = setjmp(s_out);
    if (!how) s_task[who].fn(NULL);
    return how == 1;
}
enum { TODAY, CHIEF };
void vTaskDelay(TickType_t t) { s_us += (int64_t)t * 1000; }
SemaphoreHandle_t xSemaphoreCreateMutex(void) { return (SemaphoreHandle_t)(void *)&s_locked; }
void vSemaphoreDelete(SemaphoreHandle_t m) { (void)m; }
BaseType_t xSemaphoreTake(SemaphoreHandle_t m, TickType_t wait)
{
    (void)m;
    if (s_locked && !wait) return pdFALSE;
    if (s_locked) longjmp(s_out, 2);
    s_locked = 1;
    return pdTRUE;
}
BaseType_t xSemaphoreGive(SemaphoreHandle_t m) { (void)m; assert(s_locked); s_locked = 0; return pdTRUE; }

// ---- the codecs ----
static int k_mic, k_spk, k_rx, k_tx, k_any;
static bool s_mic_open, s_spk_open, s_amp;
static int s_vol, s_blocks, s_silence_after, s_highest, s_first, s_light;   // the highest sample that was written; what the light had to go by
static bool s_ring_clears;
esp_err_t i2s_new_channel(const i2s_chan_config_t *cfg, i2s_chan_handle_t *tx, i2s_chan_handle_t *rx)
{
    s_ring_clears = cfg->auto_clear;
    *tx = (void *)&k_tx;
    *rx = (void *)&k_rx;
    return ESP_OK;
}
esp_err_t i2s_channel_init_std_mode(i2s_chan_handle_t h, const i2s_std_config_t *cfg) { (void)h; (void)cfg; return ESP_OK; }
esp_err_t i2s_channel_register_event_callback(i2s_chan_handle_t h, const i2s_event_callbacks_t *cb, void *ctx) { (void)h; (void)cb; (void)ctx; return ESP_OK; }
esp_err_t i2s_channel_enable(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
esp_err_t i2s_channel_disable(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
esp_err_t i2s_del_channel(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
esp_err_t i2s_channel_read(i2s_chan_handle_t h, void *dest, size_t n, size_t *got, uint32_t wait) { (void)dest; (void)n; (void)wait; CHECK(h == (void *)&k_rx && s_mic_open); *got = 0; return -1; }
const audio_codec_data_if_t *audio_codec_new_i2s_data(audio_codec_i2s_cfg_t *cfg) { (void)cfg; return (void *)&k_any; }
const audio_codec_ctrl_if_t *audio_codec_new_i2c_ctrl(audio_codec_i2c_cfg_t *cfg) { (void)cfg; return (void *)&k_any; }
const audio_codec_gpio_if_t *audio_codec_new_gpio(void);
int audio_codec_delete_gpio_if(const audio_codec_gpio_if_t *c);
const audio_codec_gpio_if_t *audio_codec_new_gpio(void) { return (void *)&k_any; }
const audio_codec_if_t *es7210_codec_new(es7210_codec_cfg_t *cfg) { (void)cfg; return (void *)&k_any; }
const audio_codec_if_t *es8311_codec_new(es8311_codec_cfg_t *cfg) { (void)cfg; return (void *)&k_any; }
int audio_codec_delete_codec_if(const audio_codec_if_t *c) { (void)c; return 0; }
int audio_codec_delete_ctrl_if(const audio_codec_ctrl_if_t *c) { (void)c; return 0; }
int audio_codec_delete_data_if(const audio_codec_data_if_t *c) { (void)c; return 0; }
int audio_codec_delete_gpio_if(const audio_codec_gpio_if_t *c) { (void)c; return 0; }
esp_codec_dev_handle_t esp_codec_dev_new(esp_codec_dev_cfg_t *cfg) { return cfg->dev_type == ESP_CODEC_DEV_TYPE_IN ? &k_mic : &k_spk; }
void esp_codec_dev_delete(esp_codec_dev_handle_t d) { (void)d; }
int esp_codec_dev_open(esp_codec_dev_handle_t d, esp_codec_dev_sample_info_t *fs)
{
    (void)fs;
    CHECK(s_locked);   // whoever has them
    bool *open = d == &k_mic ? &s_mic_open : &s_spk_open;
    CHECK(!*open);
    *open = true;
    if (d == &k_spk) s_amp = true;   // today's ES8311 has the amplifier's pin, and raises it
    note(d == &k_mic ? "mic" : "spk");
    return ESP_CODEC_DEV_OK;
}
int esp_codec_dev_close(esp_codec_dev_handle_t d)
{
    CHECK(s_locked);
    bool *open = d == &k_mic ? &s_mic_open : &s_spk_open;
    CHECK(*open);
    *open = false;
    if (d == &k_spk) s_amp = false;
    note(d == &k_mic ? "mic-off" : "spk-off");
    return ESP_CODEC_DEV_OK;
}
int esp_codec_dev_set_out_vol(esp_codec_dev_handle_t d, int v) { (void)d; s_vol = v; char w[12]; snprintf(w, sizeof w, "vol%d", v); note(w); return ESP_CODEC_DEV_OK; }
int esp_codec_dev_set_in_gain(esp_codec_dev_handle_t d, float g) { (void)d; (void)g; return ESP_CODEC_DEV_OK; }
int esp_codec_dev_write(esp_codec_dev_handle_t d, void *data, int len)
{
    for (int i = 0; i < len / 2; i++) if (abs(((int16_t *)data)[i]) > s_highest) s_highest = abs(((int16_t *)data)[i]);
    if (audio_speech_level() && s_blocks > 0) s_light = (int)audio_speech_level();
    CHECK(d == &k_spk && s_spk_open && s_amp && s_locked);
    s_us += 20000;
    if (++s_blocks == s_silence_after) audio_silence();
    if (!s_first && s_highest) s_first = s_blocks;
    note("sound");
    return ESP_CODEC_DEV_OK;
}
int esp_codec_dev_read(esp_codec_dev_handle_t d, void *data, int len) { CHECK(d == &k_mic && s_mic_open && s_locked); memset(data, 0, (size_t)len); return ESP_CODEC_DEV_OK; }
esp_err_t gpio_set_level(int pin, uint32_t level) { CHECK(pin == 46); s_amp = level; return ESP_OK; }   // this dial's amplifier, not the Pro's
esp_err_t gpio_config(const gpio_config_t *cfg) { (void)cfg; return ESP_OK; }
i2c_master_bus_handle_t board_i2c_get(void) { return NULL; }
void last_words_phase(lw_task_t task, const char *phase) { (void)task; (void)phase; }
static esp_reset_reason_t s_reset = ESP_RST_POWERON;
esp_reset_reason_t esp_reset_reason(void) { return s_reset; }
const char *esp_err_to_name(esp_err_t e) { (void)e; return ""; }
#undef config_load_muted
#undef config_save_muted
bool config_load_muted(void) { return false; }
bool config_save_muted(bool m) { (void)m; return true; }

static const char CHIME[] = "spk vol100 sound spk-off";
static void chime(const char *want)
{
    s_us += 31 * 1000000LL;
    clear();
    audio_notify_done();
    turn(TODAY, 1);
    CHECK(!strcmp(s_log, want));
}
static void today_records(void)
{
    uint8_t pcm[320];
    clear();
    CHECK(audio_capture_start() && audio_capture_read(pcm, sizeof pcm) == sizeof pcm);
    audio_capture_stop();
    CHECK(!strcmp(s_log, "mic mic-off") && !s_locked);
}
static int16_t s_words[AUDIO_SAMPLE_RATE];
static void says(unsigned told, const char *want, bool whole)
{
    audio_speech_volume(told);
    clear();
    CHECK(audio_speak(s_words, AUDIO_SAMPLE_RATE, true));
    turn(CHIEF, 1);
    CHECK(!audio_speaking() && audio_played() == whole && !s_amp && s_locked);
    CHECK(!strcmp(s_log, want));
}
static void comes(void)
{
    clear();
    audio_take();
    CHECK(!audio_speech_ready());
    CHECK(turn(CHIEF, 1));
    CHECK(!strcmp(s_log, "spk mic") && s_mic_open && s_spk_open && s_locked && !s_amp);   // the speaker first, and it does not hum
    turn(CHIEF, 20);
    CHECK(audio_speech_ready());
}
static void goes(void)
{
    clear();
    audio_let_go();
    turn(CHIEF, 1);
    CHECK(!strcmp(s_log, "mic-off spk-off") && !s_locked && !audio_speech_ready());
}

int main(void)
{
    for (int i = 0; i < AUDIO_SAMPLE_RATE; i++) s_words[i] = (int16_t)(i % 50 < 25 ? 8000 : -8000);
    audio_notify_init();
    CHECK(s_tasks == 1 && s_ring_clears);   // Chief costs nothing before he comes; and a ring that runs dry is silent, not the last tenth of a second again
    chime(CHIME);
    today_records();

    // His task is there first, and touches nothing until he is to have them.
    clear();
    CHECK(audio_prepare() && s_tasks == 2);
    turn(CHIEF, 20);
    CHECK(!s_log[0] && !s_locked && !audio_speech_ready() && !chief_audio_capture_start());
    chime(CHIME);

    // A recording of today's is open as he comes: he waits for it, and has nothing until it is over.
    CHECK(audio_capture_start());
    clear();
    audio_take();
    CHECK(s_tasks == 2 && !turn(CHIEF, 1) && !s_log[0]);
    CHECK(!audio_speech_ready() && !chief_audio_capture_start());
    audio_capture_stop();
    turn(CHIEF, 1);
    goes();
    chime(CHIME);

    comes();
    chime("");   // not beside him
    s_highest = s_first = s_blocks = 0;
    says(60, "vol90 sound", true);
    CHECK(s_highest > 15000 && s_highest <= 26029);   // made loud for the small speaker (small_speaker.c) …
    CHECK(s_first == 11);   // the amplifier has 200 ms to come up: at once, the first word was not heard …
    CHECK(s_light == 60);   // … and the light goes by the words as they came: a clip as loud all through is 60
    says(33, "vol49 sound", true);   // level 1; and 2.2 dB a level
    says(57, "vol85 sound", true);
    // A chime is one that was asked for. As he comes back before the codecs were given back they are his still, and nothing sounds.
    s_us += 2000000;
    clear();
    audio_take();
    audio_let_go();
    audio_take();
    turn(CHIEF, 1);
    CHECK(!s_log[0]);
    audio_beep();
    turn(CHIEF, 1);
    CHECK(strstr(s_log, "sound") && !s_amp);
    // He records, and no codec is opened or closed for it; what overran before is not this recording's.
    uint8_t pcm[320];
    clear();
    today_overrun();
    CHECK(chief_audio_capture_start() && !chief_audio_capture_overruns() && chief_audio_capture_read(pcm, sizeof pcm) == sizeof pcm);
    CHECK(!audio_speak(s_words, 100, true));
    today_overrun();
    CHECK(chief_audio_capture_overruns() == 1);
    chief_audio_capture_stop();
    CHECK(!s_log[0] && s_mic_open);
    s_blocks = 0;
    s_silence_after = 15;
    says(60, "vol90 sound", false);   // a touch
    CHECK(s_blocks == 15);
    s_silence_after = 0;
    goes();
    chime(CHIME);
    today_records();
    comes();
    says(60, "vol90 sound", true);
    goes();
    s_us += 2000000;
    audio_beep();   // asked for while he has no speaker: it is not made up for as he comes
    turn(CHIEF, 1);
    comes();
    goes();
    audio_take();   // and there again before the task looked
    audio_let_go();
    audio_take();
    turn(CHIEF, 1);
    CHECK(s_locked);

    // The power went as he spoke: what the flash holds then. The next start is quieter, and none of them is silent.
    static const unsigned falls[][2] = {{90, 80}, {80, 60}, {60, 45}, {45, SPEECH_LEAST}, {SPEECH_LEAST, SPEECH_LEAST}};
    for (int i = 0; i < 5; i++) {
        const unsigned tries = falls[i][0];
        chief_sound_flash = (chief_sound_flash & ~0xFFULL) | tries | (uint64_t)SUPPLY_GOOD_MV << 24;
        for (int start = 0; start < 2; start++) {   // the one after it, and the next, which nothing took
            s_reset = start ? ESP_RST_SW : ESP_RST_POWERON;
            supply_starts();
            CHECK(speech_power_volume(&s_power, 90, SUPPLY_GOOD_MV) == falls[i][1]);
        }
    }
    puts("chief sound: PASS (both drivers on one set of codecs: lent, given back, today's chime and recording as before)");
    return 0;
}
