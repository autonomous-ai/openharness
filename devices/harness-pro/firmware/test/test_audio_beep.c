// audio_capture.c (#4851): both codecs are opened once and never closed. The NS4150B enable (GPIO54) is driven low before it
// becomes an output, the ES8311 gets no amplifier pin and no GPIO interface, and play_beep raises the pin only while something
// plays, on every path (a codec that does not open, a failed write, a recording that begins mid-beep), with each step's crumb
// written before the step. And Chief's words: their own volume, the fade they start with, and what is said of them and of the
// supply while they play. The source is included so its static play_beep can be driven; every IDF call is a recording stub.
#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/audio_capture.c"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// What the speaker path did, in order, as words: "pa=0", "pa=1", "pa:out", "open", "mic", "vol", "write" (once for a run of
// blocks), "crumb:<phase>".
static char s_log[1024];
static int s_writes;          // blocks written since the log was cleared
static int s_fail_write_at;   // the block whose write fails (1-based; 0: none)
static int s_record_at;       // the block during whose write a recording opens (1-based; 0: none)
static int s_silence_at, s_speech_bytes;
// The speaker waits for more of the clip: what comes then, and when (ms into this wait).
static struct { int after_ms; unsigned have; bool whole, silence, record; } s_then;
static int s_waited_ms, s_level_dry;
static int s_more_at;   // the block during whose write more of the clip comes (1-based; 0: none), and how much there is then
static unsigned s_more_have;
static bool s_more_whole;
static bool s_fail_open;
static int64_t s_now_us;   // moves while the speaker waits, and by this much with each block that it plays
static int s_block_us;
static int s_stale;   // blocks that wait in the microphone's queue
static int s_mic_amp, s_mic_blocks;   // how loud those are, on top of an offset; and how many more come with each block played
static bool s_amp;   // the amplifier is on
static int s_turned_at;   // the block after which a clip was turned down (0: it was not)
static int s_turns, s_turns_ms[4];   // … how often, and when
static int s_falls_to = -1;   // what it is turned down to
static int s_volume = SPEECH_MOST;   // what the next clip must play at
static int s_beeps_at = BEEP_VOLUME;   // … and a beep
// The flash: what it holds, how often it was written, and that no sample was out by then.
#define ANY_PORT (1ull << 56)   // the usual of a port that gives next to nothing: no clip begins under it
static uint64_t s_flash = ANY_PORT;
static int s_flash_writes, s_flash_reason = ESP_RST_POWERON;
uint64_t config_load_speech(void) { return s_flash; }
void config_save_speech(uint64_t kept)
{
    if (kept == s_flash) return;
    if (kept & 0xFF) CHECK(!s_writes && !s_amp);   // before the amplifier is on
    s_flash = kept;
    s_flash_writes++;
}
esp_reset_reason_t esp_reset_reason(void) { return s_flash_reason; }
static unsigned *s_levels;   // the light's level at each block written, when asked for
static int s_levels_n;
static int16_t s_heard[AUDIO_SAMPLE_RATE * 2];   // what reached the codec of a clip, its silent end included
static size_t s_heard_n;
// The supply, one entry a read, the last one held; and the read that gets no answer (1-based; 0: none).
static struct { unsigned vbus, vsys; bool limited; } s_supply[320] = {{5000, 4900, false}};
static int s_supply_n = 1, s_supply_reads, s_supply_fails_at;
bool power_supply(unsigned *vbus_mv, unsigned *vsys_mv, bool *limited)
{
    CHECK(audio_speaking() == audio_beep_active() && !s_open);   // while Chief's words play, or at rest
    const int i = s_supply_reads < s_supply_n ? s_supply_reads : s_supply_n - 1;
    if (++s_supply_reads == s_supply_fails_at) return false;
    *vbus_mv = s_supply[i].vbus; *vsys_mv = s_supply[i].vsys; *limited = s_supply[i].limited;
    return true;
}
static char s_lines[24][320];   // ESP_LOGI, since the log was cleared; the W ones marked "W: "
static int s_nlines;
void host_esp_logi(const char *tag, const char *fmt, ...)
{
    (void)tag;
    va_list ap;
    va_start(ap, fmt);
    CHECK(s_nlines < 24);
    vsnprintf(s_lines[s_nlines++], sizeof s_lines[0], fmt, ap);
    va_end(ap);
}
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
    s_heard_n = 0;
    s_supply_reads = s_nlines = s_turned_at = 0;
    s_waited_ms = s_more_at = 0;
    memset(&s_then, 0, sizeof s_then);
    s_fail_open = false;
    s_open = false;
    s_codec_calls = s_codec_calls_idle = 0;
}

// ---- the stubs ----
esp_err_t gpio_set_level(gpio_num_t gpio, uint32_t level)
{
    CHECK(gpio == BSP_PA_IO);   // the only pin the speaker path drives
    s_amp = level;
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
esp_err_t i2s_channel_read(i2s_chan_handle_t h, void *data, size_t len, size_t *got, uint32_t timeout_ms)
{
    CHECK(h == (i2s_chan_handle_t)(void *)&s_rx_tok && data && len == DMA_FRAMES * 2 && !timeout_ms && !s_open);
    *got = s_stale ? len : 0;
    for (size_t i = 0; i < len / 2; i++) ((int16_t *)data)[i] = (int16_t)(700 + (i % 16 < 8 ? s_mic_amp : -s_mic_amp));
    return s_stale-- > 0 ? ESP_OK : ESP_FAIL;
}
esp_err_t i2s_channel_disable(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
esp_err_t i2s_del_channel(i2s_chan_handle_t h) { (void)h; return ESP_OK; }
i2c_master_bus_handle_t board_i2c_get(void) { return (i2c_master_bus_handle_t)(void *)&s_bus_tok; }
// The two codecs as audio_quiet finds and leaves them: their registers, by address. s_deaf: the one that does not answer.
static uint8_t s_chip[128][256];
static int s_deaf, s_handles;
esp_err_t i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *cfg, i2c_master_dev_handle_t *dev)
{
    CHECK(bus == board_i2c_get() && (cfg->device_address == 0x18 || cfg->device_address == 0x40));
    char word[8];
    snprintf(word, sizeof word, "i2c:%02x", cfg->device_address);
    note(word);
    *dev = (i2c_master_dev_handle_t)(void *)s_chip[cfg->device_address];
    s_handles++;
    return ESP_OK;
}
esp_err_t i2c_master_bus_rm_device(i2c_master_dev_handle_t dev) { (void)dev; s_handles--; return ESP_OK; }
static bool deaf(i2c_master_dev_handle_t dev) { return (void *)dev == (void *)s_chip[s_deaf]; }
esp_err_t i2c_master_transmit_receive(i2c_master_dev_handle_t dev, const uint8_t *w, size_t wn, uint8_t *r, size_t rn, int timeout_ms)
{
    CHECK(wn == 1 && rn == 1 && timeout_ms > 0 && timeout_ms <= 50);
    if (deaf(dev)) return ESP_FAIL;
    *r = ((uint8_t *)(void *)dev)[*w];
    return ESP_OK;
}
esp_err_t i2c_master_transmit(i2c_master_dev_handle_t dev, const uint8_t *w, size_t n, int timeout_ms)
{
    CHECK(n == 2 && timeout_ms > 0 && timeout_ms <= 50 && !deaf(dev));
    ((uint8_t *)(void *)dev)[w[0]] = w[1];
    return ESP_OK;
}
void i2s_ll_tx_disable_clock(i2s_dev_t *hw) { (void)hw; note("i2s:tx"); }
void i2s_ll_rx_disable_clock(i2s_dev_t *hw) { (void)hw; note("i2s:rx"); }
void i2s_ll_reset_register(int id) { CHECK(id == I2S_NUM_0); note("i2s:reset"); }
void i2s_ll_enable_bus_clock(int id, bool enable) { CHECK(id == I2S_NUM_0 && !enable); note("i2s:off"); }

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
    CHECK(fs->sample_rate == AUDIO_SAMPLE_RATE && fs->channel == 1 && fs->bits_per_sample == 16);
    note(dev == &s_spk_tok ? "open" : "mic");
    CHECK(dev != &s_spk_tok || !s_mic_on);   // it stops the clock that the microphone runs on too
    codec_call();
    return s_fail_open ? -1 : ESP_CODEC_DEV_OK;
}
int esp_codec_dev_set_out_vol(esp_codec_dev_handle_t dev, int volume)
{
    CHECK(dev == &s_spk_tok && volume == (!audio_speaking() ? s_beeps_at : s_writes ? s_falls_to : s_volume));
    if (audio_speaking() && s_writes && s_turns < 4) s_turns_ms[s_turns++] = (int)(s_now_us / 1000);
    if (audio_speaking() && s_writes) { s_turned_at = s_writes; s_falls_to = volume > 30 ? 30 : 0; }   // while it plays: the codec's volume alone, no other step
    else note("vol");
    codec_call();
    return ESP_CODEC_DEV_OK;
}
int esp_codec_dev_set_in_gain(esp_codec_dev_handle_t dev, float db_value) { (void)dev; (void)db_value; return 0; }
int esp_codec_dev_write(esp_codec_dev_handle_t dev, void *data, int len)
{
    CHECK(dev == &s_spk_tok && data == s_tone && len > 0 && len <= (int)sizeof s_tone);
    if (!log_ends_with("write")) note("write");
    s_writes++;
    s_now_us += s_block_us;
    if (audio_speaking() && s_writes==1) {
        CHECK(!audio_played());
        CHECK(atomic_load(&s_have) != 700 || audio_speech_level() > 0);   // the light is with the words from their first block
        CHECK(s_nlines == 1 && !strncmp(s_lines[0], "chief plays volume=", 19));   // said before a sample leaves
    }
    if (audio_speaking()) {
        if (s_heard_n + (size_t)len / 2 <= sizeof s_heard / sizeof s_heard[0]) memcpy(s_heard + s_heard_n, data, (size_t)len);
        s_heard_n += (size_t)len / 2;
        if (s_speech_bytes >= (int)atomic_load(&s_have) * 2) {
            static const int16_t silence[TONE_BLOCK_SAMPLES];
            CHECK(!memcmp(data, silence, (size_t)len));
        }
        s_speech_bytes += len;
        if (s_levels && s_writes <= s_levels_n) s_levels[s_writes - 1] = audio_speech_level();
        if (s_writes == s_silence_at) audio_silence();
        if (s_writes == s_more_at) audio_speak_more(s_more_have, s_more_whole);
    }
    codec_call();
    if (audio_speaking() && s_mic_blocks) { s_stale = s_mic_blocks; s_mic_amp = 3000; }   // the clip is heard
    if (s_writes == s_record_at) s_open = true;   // audio_capture_start, on the recorder's task
    return s_writes == s_fail_write_at ? -1 : ESP_CODEC_DEV_OK;
}
static int s_fail_reads;
int esp_codec_dev_read(esp_codec_dev_handle_t dev, void *data, int len) { (void)data; (void)len; CHECK(dev == &s_mic_tok && s_mic_on); return s_fail_reads-- > 0 ? -1 : ESP_CODEC_DEV_OK; }
int esp_codec_dev_close(esp_codec_dev_handle_t dev)
{
    note(dev == &s_spk_tok ? "close" : "mic close");
    codec_call();
    return ESP_CODEC_DEV_OK;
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
uint32_t ulTaskNotifyTake(BaseType_t clear_on_exit, TickType_t wait) { (void)clear_on_exit; CHECK(wait == pdMS_TO_TICKS(audio_speech_ready() ? 1000 : 100)); return 1; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdPASS; }
int64_t esp_timer_get_time(void) { return s_now_us; }
void vTaskDelay(TickType_t ticks)
{
    CHECK(audio_speaking() && audio_beep_active() && ticks == pdMS_TO_TICKS(10));
    s_now_us += 10000;
    s_waited_ms += 10;
    if (s_waited_ms > 10 && s_waited_ms < SPEECH_DRY_MS - 20) CHECK(audio_speech_waits() == (s_waited_ms > SPEECH_GAP_MS));   // the light thinks
    s_level_dry = (int)audio_speech_level();
    if (s_waited_ms != s_then.after_ms) return;
    if (s_then.have) audio_speak_more(s_then.have, s_then.whole);
    if (s_then.silence) audio_silence();
    if (s_then.record) s_open = true;
}
const char *esp_err_to_name(esp_err_t code) { (void)code; return "err"; }

// A whole beep: each crumb before its step, the amplifier on only while it sounds. The codec is neither opened nor closed.
static const char *const BEEP = "crumb:beep.open vol crumb:beep.pa_on pa=1 crumb:beep.write write crumb:beep.pa_off pa=0 crumb:beep.done";
// Chief's words: the same, with their volume in the crumb.
static const char *const WORDS = "crumb:beep.open vol crumb:beep.pa_on pa=1 crumb:say.v60 write crumb:beep.pa_off pa=0 crumb:beep.done";

// A clip at each volume the computer may set: the codec gets it, the chime after it keeps its own. None passes the most the
// board has always stood.
static void words_have_their_own_volume(const int16_t *pcm, unsigned count)
{
    CHECK(SPEECH_MOST == 60);
    static const struct { unsigned told; int plays; const char *crumb; } v[] = {
        {0, 0, "crumb:say.v0 "}, {42, 42, "crumb:say.v42 "}, {60, 60, "crumb:say.v60 "}, {61, 60, "crumb:say.v60 "}, {100, 60, "crumb:say.v60 "},
        {4294967295u, 60, "crumb:say.v60 "}};
    for (size_t i = 0; i < sizeof v / sizeof v[0]; i++) {
        audio_speech_volume(v[i].told);
        s_volume = v[i].plays;
        for (int again = 0; again < 2; again++) {   // kept until the next one
            clear();
            CHECK(audio_speak(pcm, count, true));
            play_beep();
            CHECK(audio_played() && strstr(s_log, v[i].crumb));
            clear();
            play_beep();
            CHECK(!strcmp(s_log, BEEP));
        }
    }
}

// Full scale from the first sample to the last, a square wave: it starts at nothing, is itself after 100 ms, and is never
// louder than it was made. A clip shorter than the fade is only quieter.
static void words_fade_in(void)
{
    static int16_t loud[3000];
    for (int i = 0; i < 3000; i++) loud[i] = i / 8 % 2 ? INT16_MAX : INT16_MIN;
    clear();
    CHECK(audio_speak(loud, 3000, true));
    play_beep();
    CHECK(audio_played() && s_heard_n > 3000 && s_heard[0] == 0);
    for (int i = 0; i < 1600; i++) {
        const int want = loud[i] * i / 1600;
        CHECK(s_heard[i] == want && abs(s_heard[i]) <= 32768 * i / 1600);
    }
    CHECK(!memcmp(s_heard + 1600, loud + 1600, 1400 * sizeof loud[0]));
    for (size_t i = 3000; i < s_heard_n; i++) CHECK(!s_heard[i]);
    clear();
    CHECK(audio_speak(loud, 3, true));
    play_beep();
    CHECK(audio_played() && s_heard[0] == 0 && s_heard[1] == -20 && s_heard[2] == -40 && s_heard[3] == 0);
}

static void supply(int n, unsigned vbus, unsigned vsys, bool limited)   // the next n reads
{
    while (n--) { s_supply[s_supply_n].vbus = vbus; s_supply[s_supply_n].vsys = vsys; s_supply[s_supply_n++].limited = limited; }
}
static int16_t s_half[AUDIO_SAMPLE_RATE / 2];   // half a second, 25 blocks: one read before the amplifier, then one a block
static void say_half(int volume)
{
    clear();
    audio_speech_volume((unsigned)volume);
    s_volume = volume;
    CHECK(audio_speak(s_half, AUDIO_SAMPLE_RATE / 2, true));
}

// The line before the clip and the one after it: volume, peak and rms, where the supply stood and the lowest it was read at.
static void words_say_what_they_drew(void)
{
    for (int i = 0; i < AUDIO_SAMPLE_RATE / 2; i++) s_half[i] = i % 2 ? 3000 : -4000;   // rms 3535, 3554 with the peak
    s_half[77] = -32768;
    s_supply_n = 0;
    supply(2, 5010, 4890, false); supply(1, 4990, 4880, false); supply(1, 4980, 4850, false); supply(3, 5010, 4900, false); supply(1, 4940, 4850, false);
    say_half(60);
    play_beep();
    CHECK(audio_played() && s_supply_reads == 26 && s_nlines == 4);
    CHECK(!strcmp(s_lines[0], "chief plays volume=60 vbus_mv=5000 peak=32768 rms=3554 ms=500"));
    CHECK(!strcmp(s_lines[1], "chief supply ms=0 vbus_mv=4980 vsys_mv=4850 limited=0"));   // each new low of 25 mV, at once
    CHECK(!strcmp(s_lines[2], "chief supply ms=0 vbus_mv=4940 vsys_mv=4850 limited=0"));
    CHECK(!strcmp(s_lines[3], "chief played=8000 total=8000 ok=1 volume=60 peak=32768 rms=3554 dry_ms=0 vbus_mv=5010 vbus_min_mv=4940 vsys_mv=4890 "
                              "vsys_min_mv=4850 limited=0 reads=26 lost=0 mic_before=0 mic=0"));
    // What the microphone hears: the room before it, and the clip in it. Its offset is no sound, and nothing is read while they record.
    CHECK(audio_capture_start() && s_mic_on);   // a speaker that failed had closed it
    audio_capture_stop();
    say_half(60);
    s_stale = 11; s_mic_amp = 100; s_mic_blocks = 2;
    play_beep();
    s_mic_blocks = s_mic_amp = 0;
    unsigned before = 0, mic = 0;
    CHECK(sscanf(strstr(s_lines[s_nlines - 1], " mic_before="), " mic_before=%u mic=%u", &before, &mic) == 2);
    CHECK(before >= 60 && before <= 140 && mic >= 2000 && mic <= 4000);
    // A chip that stops answering is left alone, and the clip plays on.
    say_half(60);
    s_supply_fails_at = 3;
    play_beep();
    s_supply_fails_at = 0;
    CHECK(audio_played() && s_supply_reads == 3 && !s_turned_at && strstr(s_lines[s_nlines - 1], " reads=2 lost=1"));
    // A chime reads nothing.
    clear();
    play_beep();
    CHECK(!s_supply_reads && s_nlines == 1 && !strcmp(s_lines[0], "beep"));
    // Silence, and full scale throughout.
    static int16_t flat[320];
    clear();
    audio_speech_volume(60); s_volume = 60;
    CHECK(audio_speak(flat, 320, true));
    play_beep();
    CHECK(!strcmp(s_lines[0], "chief plays volume=60 vbus_mv=5000 peak=0 rms=0 ms=20"));
    for (int i = 0; i < 320; i++) flat[i] = INT16_MIN;
    clear();
    CHECK(audio_speak(flat, 320, true));
    play_beep();
    CHECK(!strcmp(s_lines[0], "chief plays volume=60 vbus_mv=5000 peak=32768 rms=32768 ms=20"));
}

static void starts(uint64_t kept, int reason)   // the Pro, with this in its flash
{
    s_flash = kept;
    s_flash_reason = reason;
    port_usual_starts(&s_port, 1);   // a port that gives more than it mostly does
    atomic_store(&s_took_power, speech_power_starts(&s_power, kept, reason == ESP_RST_POWERON));
    s_flash = speech_power_kept(&s_power);
    s_flash_writes = 0;
    atomic_store(&s_rest_mv, 0);
    atomic_store(&s_bears, SPEECH_MOST);
}

// A clip under which the supply falls is turned down at that read, and those after it are no louder on this port, whatever the computer says, for an hour.
// Falling: 250 mV less at the input or 150 less inside than before the amplifier drew, or the chip holding the input current back.
static void a_falling_supply_turns_it_down(void)
{
    static const struct { unsigned vbus, vsys; bool limited, falls; } to[] = {
        {4749, 4900, false, true}, {4750, 4900, false, false}, {5000, 4749, false, true}, {5000, 4750, false, false}, {5000, 4900, true, true}};
    for (size_t i = 0; i < sizeof to / sizeof to[0]; i++) {
        starts(0, ESP_RST_POWERON);
        s_supply_n = 0;
        s_falls_to = 45;
        supply(4, 5000, 4900, false); supply(1, to[i].vbus, to[i].vsys, to[i].limited); supply(1, 5000, 4900, false);
        say_half(60);
        play_beep();
        CHECK(audio_played() && s_turned_at == (to[i].falls ? 4 : 0));
        CHECK(strstr(s_lines[s_nlines - 1], to[i].falls ? " ok=1 volume=45 " : " ok=1 volume=60 "));
        for (int clip = 0; clip < 5; clip++) {   // the next ones too
            if (clip == 4) s_now_us += 3600 * 1000000LL;
            say_half(60);
            s_volume = to[i].falls && clip < 4 ? 45 : 60;
            s_supply_reads = 5;   // the supply stands again
            play_beep();
            CHECK(audio_played() && !s_turned_at);
        }
    }
    // One that stood low before the amplifier drew, or was held back already, has not fallen.
    starts(0, ESP_RST_POWERON);
    s_supply_n = 0;
    supply(1, 4600, 4600, true);
    say_half(60);
    s_volume = 50;
    play_beep();
    CHECK(audio_played() && !s_turned_at);
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
    starts(0, ESP_RST_POWERON);
}

// The chip measures each value once a second, and says the same one until then (seen on 31 December over 16 clips): a step down is judged by a value from after it. That it holds the
// current back it says as it is. The Pro of that day, at 4.97 V: one value of 4753 inside, and the clip was over 0.4 s later, and Chief mute for good.
static int16_t s_long[AUDIO_SAMPLE_RATE * 4];
static void long_clip(int volume)
{
    clear();
    s_turns = 0;
    s_now_us = 0;
    s_falls_to = 45;
    s_volume = volume;
    audio_speech_volume(60);
    CHECK(audio_speak(s_long, AUDIO_SAMPLE_RATE * 4, true));
    play_beep();
}
static void one_value_is_one_step(void)
{
    s_block_us = 20000;
    starts(0, ESP_RST_POWERON);
    s_supply_n = 0;
    supply(20, 4971, 4957, false); supply(50, 4964, 4753, false); supply(1, 4964, 4892, false);
    long_clip(60);
    CHECK(audio_played() && s_turns == 1 && !strcmp(s_lines[2], "W: chief turned down to 45: the supply fell") && s_nlines == 4);
    // It is as low in each value: a step for each, and the end.
    starts(0, ESP_RST_POWERON);
    s_supply_n = 0;
    supply(20, 4971, 4957, false); supply(1, 4964, 4753, false);
    long_clip(60);
    CHECK(!audio_played() && s_turns == 2 && s_turns_ms[1] - s_turns_ms[0] >= 1150 && s_turns_ms[1] - s_turns_ms[0] <= 1300);
    CHECK(s_now_us / 1000 - s_turns_ms[1] >= 1150 && s_now_us / 1000 - s_turns_ms[1] <= 1300);
    CHECK(!strcmp(s_lines[s_nlines - 2], "W: chief stopped: the supply still falls") && log_ends_with("crumb:beep.done"));
    // The next one is heard, and a chime.
    s_supply_n = 0;
    supply(1, 4971, 4957, false);
    long_clip(30);
    CHECK(audio_played() && !s_turns);
    s_beeps_at = 30;
    clear();
    play_beep();
    CHECK(!strcmp(s_log, BEEP));
    s_beeps_at = BEEP_VOLUME;
    // Held back it is at once, and a step is seen in it at once: 200 ms each.
    starts(0, ESP_RST_POWERON);
    s_supply_n = 0;
    supply(20, 4971, 4957, false); supply(1, 4964, 4940, true);
    long_clip(60);
    CHECK(!audio_played() && s_turns == 2 && s_turns_ms[1] - s_turns_ms[0] == 200 && s_now_us / 1000 - s_turns_ms[1] >= 200 && s_now_us / 1000 - s_turns_ms[1] <= 240);
    s_block_us = 0;
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
    starts(0, ESP_RST_POWERON);
}

// A clip of which nothing sounded is another matter than one that was cut in the middle (app/pro_app.c opens no microphone after it).
static void an_unheard_clip_is_known(void)
{
    say_half(60);
    play_beep();
    CHECK(audio_played() && !audio_unheard());
    say_half(60);
    s_silence_at = 3;
    play_beep();
    CHECK(!audio_played() && !audio_unheard());
    starts((uint64_t)3 << 16 | (uint64_t)4600 << 40, ESP_RST_POWERON);
    s_supply_n = 0;
    supply(1, 4600, 4600, false);
    say_half(60);
    CHECK(!audio_unheard());   // not known yet
    play_beep();
    CHECK(!audio_played() && !s_writes && audio_unheard());
    starts(0, ESP_RST_POWERON);
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
    say_half(60);
    s_fail_open = true;
    s_spk_on = false;
    play_beep();
    CHECK(!audio_played() && audio_unheard());
    clear();
    say_half(60);
    play_beep();
    CHECK(audio_played() && !audio_unheard());
}

// On a weak port the codec gets the volume that it bears, and the sound comes up to it over 300 ms, from two fifths of it on. On a good one each sample is the clip's own after 100 ms.
static void a_weak_port_is_spared(void)
{
    static int16_t loud[AUDIO_SAMPLE_RATE];
    for (int i = 0; i < AUDIO_SAMPLE_RATE; i++) loud[i] = i / 8 % 2 ? INT16_MAX : INT16_MIN;
    static const struct { unsigned mv; int volume; } to[] = {{5000, 60}, {4685, 60}, {4640, 55}, {4600, 50}, {4400, 30}};
    for (size_t m = 0; m < sizeof to / sizeof to[0]; m++) {
        starts(0, ESP_RST_POWERON);
        s_supply_n = 0;
        supply(1, to[m].mv, 4600, false);
        clear();
        audio_speech_volume(60);
        s_volume = to[m].volume;
        CHECK(audio_speak(loud, AUDIO_SAMPLE_RATE, true));
        play_beep();
        CHECK(audio_played() && !s_turned_at);
        for (int i = 0; i < AUDIO_SAMPLE_RATE; i++) {
            int want = i < 1600 ? loud[i] * i / 1600 : loud[i];
            if (to[m].volume < 60 && i < 4800) want = want * (9600 + 3 * i) / 24000;
            CHECK(s_heard[i] == want);
        }
    }
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
}

// A port teaches its own usual, and keeps it over a start. A clip that begins under it is softer, on a supply that is good by every other rule; and so is each in the
// hour after a start from a loss of power under a clip.
static void a_moment_under_the_usual(void)
{
    starts(0, ESP_RST_POWERON);
    port_usual_starts(&s_port, 0);
    for (int i = 0; i < 24; i++) {
        s_supply_n = 0;
        supply(1, 4975, 4960, false);
        say_half(60);
        s_volume = i < 8 ? 45 : 60;
        play_beep();
        CHECK(audio_played() && !!strstr(s_lines[0], " usual_mv=0") == (i < 8));
    }
    CHECK(s_flash >> 56 == 197 && s_flash_writes <= 6);
    static const struct { unsigned mv; int volume; } to[] = {{4933, 45}, {4950, 60}, {4873, 45}, {4975, 60}};
    for (int again = 0; again < 2; again++) {
        for (int i = 0; i < 4; i++) {
            s_supply_n = 0;
            supply(1, to[i].mv, 4960, false);
            atomic_store(&s_rest_mv, 0);
            say_half(60);
            s_volume = to[i].volume;
            play_beep();
            CHECK(audio_played() && !!strstr(s_lines[0], " usual_mv=49") == (to[i].volume == 45));
        }
        s_flash_reason = ESP_RST_SW;   // an update: known at once
        atomic_store(&s_rest_mv, 0);
        supply_starts();
    }
    clear();
    s_power.proven = 0;
    (void)speech_power_begins(&s_power, 60, 4975);   // the power goes under a clip
    power_kept();
    s_flash_reason = ESP_RST_POWERON;
    supply_starts();
    CHECK(atomic_load(&s_took_power) && s_flash >> 56 == 197);
    for (int i = 0; i < 6; i++) {
        if (i == 5) s_now_us += 3600 * 1000000LL;
        say_half(60);
        s_volume = i < 5 ? 45 : 60;
        play_beep();
        CHECK(audio_played());
    }
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
    starts(0, ESP_RST_POWERON);
}

// The flash hears of a clip before the amplifier is on, and after it is off. So the start after a power loss knows that this was it, and at what supply; one after an update does not blame it.
static void the_flash_knows_first(void)
{
    s_supply_n = 0;
    supply(1, 4600, 4500, false);
    starts(0, ESP_RST_POWERON);
    say_half(60);
    s_volume = 50;
    play_beep();
    CHECK(audio_played() && s_flash_writes == 2 && !(s_flash & 0xFF));
    say_half(60);
    s_fail_open = true;
    s_spk_on = false;                 // the codec does not open: nothing was tried
    play_beep();
    CHECK(!audio_played() && !(s_flash & 0xFF));
    clear();
    (void)speech_power_begins(&s_power, 45, 4600);   // the power goes in the middle
    starts(speech_power_kept(&s_power), ESP_RST_POWERON);
    CHECK(s_power.most == 30 && s_power.mv == 4600 && atomic_load(&s_took_power));
    say_half(60);
    s_volume = 30;
    play_beep();
    CHECK(audio_played() && strstr(s_lines[0], "volume=30 vbus_mv=4600"));
    (void)speech_power_begins(&s_power, 30, 4600);
    starts(speech_power_kept(&s_power), ESP_RST_POWERON);
    say_half(60);
    play_beep();
    CHECK(!audio_played() && !s_writes && !strcmp(s_log, "") && !strncmp(s_lines[0], "W: chief is not heard", 21));
    s_beeps_at = 0;
    rests_at(4600);
    clear();
    play_beep();
    CHECK(!s_log[0]);                 // nor a chime
    (void)speech_power_begins(&s_power, 60, 4800);
    starts(speech_power_kept(&s_power) & ~(0xFFFFull << 40), ESP_RST_SW);
    CHECK(!atomic_load(&s_took_power) && speech_power_volume(&s_power, 60, 4800) == 60);
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
    starts(0, ESP_RST_POWERON);
    rests_at(5000);
    s_beeps_at = BEEP_VOLUME;
}

// After a start nothing is heard until the supply has stood still for a second, or six are over: a chime is left out, and a clip is told to wait. At rest it is read on.
static void the_start_settles(void)
{
    unsigned mv, volume;
    bool took;
    atomic_store(&s_ready, false);
    s_rests = 0;
    s_awake_us = s_now_us;
    s_supply_n = 0;
    supply(4, 4780, 4800, false); supply(3, 4690, 4700, false); supply(1, 4600, 4580, false); supply(30, 4640, 4600, false);
    clear();
    play_beep();
    CHECK(!s_log[0] && !audio_supply(&mv, &volume, &took));
    int reads = 0;
    while (!audio_speech_ready()) { s_now_us += 100000; supply_rests(); CHECK(++reads < 40); }
    CHECK(reads == 17 && audio_supply(&mv, &volume, &took) && mv == 4640 && volume == 55 && !took);   // ten of one kind, 4600 and 4640 being that
    s_open = true;   // a recording has the bus to itself
    s_supply_reads = 0;
    supply_rests();
    CHECK(!s_supply_reads);
    s_open = false;
    // One that never stands still, or does not answer, is waited for no longer than six seconds.
    for (int deaf = 0; deaf < 2; deaf++) {
        atomic_store(&s_ready, false);
        s_rests = 0;
        s_awake_us = s_now_us;
        for (reads = 0; !audio_speech_ready(); reads++) {
            s_supply_n = 0;
            supply(1, reads % 2 ? 4800 : 4600, 4600, false);
            s_supply_reads = 0;
            s_supply_fails_at = deaf;
            s_now_us += 100000;
            supply_rests();
        }
        CHECK(reads == 60);
        s_supply_fails_at = 0;
    }
    s_supply_n = 0;
    supply(1, 5000, 4900, false);
    s_supply_reads = 0;
    supply_rests();
    CHECK(audio_supply(&mv, &volume, &took) && mv == 5000 && volume == 60);
}

// Chief's words come as they are spoken. What is there in time plays without a gap. Where it runs dry the speaker waits, its
// light going down, and goes on with what comes, faded in; the last thing it may learn is that this was all.
static int16_t s_talk[8000];   // half a second
static void talk(unsigned have)
{
    for (int i = 0; i < 8000; i++) s_talk[i] = (int16_t)(1000 + i);
    clear();
    audio_speech_volume(60); s_volume = 60;
    CHECK(audio_speak(s_talk, have, false));
}
static bool heard_all(unsigned gap)   // every sample once, in order; `gap`: where it was faded in again (0: nowhere)
{
    for (unsigned i = 0; i < 8000; i++) {
        const bool again = gap && i >= gap;
        const int in = (int)(again ? i - gap : i), over = again ? 160 : 1600;
        if (s_heard[i] != (in < over ? s_talk[i] * in / over : s_talk[i])) return false;
    }
    for (size_t i = 8000; i < s_heard_n; i++) if (s_heard[i]) return false;
    return s_heard_n >= 8000 + 12 * 160;
}
static void words_come_as_they_are_spoken(void)
{
    talk(4000);
    s_more_at = 5; s_more_have = 8000; s_more_whole = true;
    play_beep();
    CHECK(audio_played() && heard_all(0) && !s_waited_ms && !strcmp(s_log, WORDS));
    CHECK(strstr(s_lines[0], " ms=250") && strstr(s_lines[s_nlines - 1], "played=8000 total=8000 ok=1 ") && strstr(s_lines[s_nlines - 1], " dry_ms=0 "));
    // 100 samples more than whole blocks: they wait for the rest too.
    talk(3940);
    s_then.after_ms = 500; s_then.have = 8000; s_then.whole = true;
    play_beep();
    CHECK(audio_played() && heard_all(3840) && s_waited_ms == 500 && s_level_dry == 0);
    CHECK(strstr(s_lines[s_nlines - 1], "played=8000 total=8000 ok=1 ") && strstr(s_lines[s_nlines - 1], " dry_ms=500 "));
    // That was all: said late, with nothing more to play.
    talk(8000);
    s_then.after_ms = 40; s_then.have = 8000; s_then.whole = true;
    play_beep();
    CHECK(audio_played() && heard_all(0) && s_waited_ms == 40);
    talk(7900);   // and with a last part of a block still in hand
    s_then.after_ms = 40; s_then.have = 7900; s_then.whole = true;
    play_beep();
    CHECK(audio_played() && s_speech_bytes >= (7900 + 12 * 160) * 2 && strstr(s_lines[s_nlines - 1], "played=7900 total=7900 ok=1 "));
}

// Nothing more comes: 25 seconds, and the clip is over, not played. A touch or a recording ends the wait at once.
static void words_that_run_dry(void)
{
    talk(4000);
    play_beep();
    CHECK(!audio_speaking() && !audio_played() && s_waited_ms == SPEECH_DRY_MS && !audio_speech_level() && !audio_speech_waits() && log_ends_with("crumb:beep.done"));
    CHECK(strstr(s_log, "crumb:beep.pa_off pa=0 crumb:beep.done") && strstr(s_lines[s_nlines - 1], "played=3840 total=4000 ok=0 "));
    CHECK(s_supply_reads == 1 + 12);   // the chip is asked before and after each block, not while nothing plays
    talk(4000);
    s_then.after_ms = SPEECH_DRY_MS - 10; s_then.have = 8000; s_then.whole = false;   // more, in time: as long again from there
    play_beep();
    CHECK(!audio_played() && s_waited_ms == SPEECH_DRY_MS - 10 + SPEECH_DRY_MS && s_writes == 25);
    for (int how = 0; how <= 1; how++) {
        talk(4000);
        s_then.after_ms = 200; s_then.silence = !how; s_then.record = how;
        play_beep();
        CHECK(!audio_speaking() && !audio_played() && s_waited_ms == 200 && log_ends_with("crumb:beep.done"));
        s_open = false;
    }
    talk(4000);
    s_then.after_ms = 10; s_then.have = 8000; s_then.whole = true;
    s_fail_write_at = 14;
    play_beep();
    CHECK(!audio_played() && s_writes == 14);
}

// The light's level over the same words, made four times quieter, as they are, and with no peak to spare: the same breath. It
// moves between the soft and the loud ones, tops out only on the loudest, and a clip of next to nothing does not move it.
static void the_light_breathes_at_any_loudness(void)
{
    static int16_t words[320 * 12];   // the first half is as loud as the second, comes up and fades: the second is looked at
    static const int amp[12] = {30, 10, 10, 2, 2, 0, 2, 10, 30, 10, 2, 0};   // of 32; the second half: soft, middle, loud, middle, soft, a pause
    unsigned all[3][12];
    const unsigned *seen[3] = {all[0] + 6, all[1] + 6, all[2] + 6};
    for (int how = 0; how < 3; how++) {
        const int scale = how == 0 ? 256 : 1024;
        for (int i = 0; i < 320 * 12; i++) {
            int v = amp[i / 320] * scale * (i / 4 % 2 ? 1 : -1);
            if (how == 2) v = v > 16000 ? 32000 : v < -16000 ? -32000 : v * 2;   // twice as loud, the loud ones held
            words[i] = (int16_t)(v > 32767 ? 32767 : v < -32768 ? -32768 : v);
        }
        clear();
        CHECK(audio_speak(words, 320 * 12, true));
        s_levels = all[how]; s_levels_n = 12;
        play_beep();
        s_levels = NULL;
        CHECK(audio_played() && !audio_speech_level());
        CHECK(seen[how][0] < 20 && seen[how][2] >= 80 && seen[how][1] > seen[how][0] + 15 && seen[how][2] > seen[how][1] + 15);
        CHECK(seen[how][4] < seen[how][3] && seen[how][5] < seen[how][4]);   // it falls, not at once
    }
    for (int k = 0; k < 6; k++) CHECK(seen[0][k] + 1 >= seen[1][k] && seen[1][k] + 1 >= seen[0][k]);
    for (int i = 0; i < 320 * 12; i++) words[i] = i % 2 ? 9 : -9;
    clear();
    CHECK(audio_speak(words, 320 * 12, true));
    s_levels = all[0]; s_levels_n = 12;
    play_beep();
    s_levels = NULL;
    for (int k = 0; k < 6; k++) CHECK(seen[0][k] < 5);
}

int main(void)
{
    const int blocks = (int)((beep_tone_samples() + TONE_BLOCK_SAMPLES - 1) / TONE_BLOCK_SAMPLES);
    CHECK(blocks > 3);

    // What the image before this one left on goes off: the amplifier first, as the rest may be heard in it, then both codecs in their own
    // driver's words, then the clock they run on. How they were found is told as they say it.
    clear();
    s_chip[0x18][0x0D] = 0x01;
    s_chip[0x18][0x32] = 0xBF;
    CHECK(!strcmp(audio_quiet(), "es8311 0D=01 es7210 06=00"));
    CHECK(!strcmp(s_log, "pa=0 pa:out i2c:18 i2c:40 i2s:tx i2s:rx i2s:reset i2s:off") && !s_handles);
    CHECK(!s_chip[0x18][0x32] && s_chip[0x18][0x0D] == 0xFC && !s_chip[0x18][0x01] && s_chip[0x18][0x00] == 0x1F);
    CHECK(s_chip[0x40][0x06] == 0x07 && s_chip[0x40][0x01] == 0x7F && s_chip[0x40][0x40] == 0xC0);
    for (int reg = 0x47; reg <= 0x4C; reg++) CHECK(s_chip[0x40][reg] == 0xFF);
    // One that does not answer keeps nothing else on.
    clear();
    s_deaf = 0x18;
    s_chip[0x40][0x06] = 0x00;
    CHECK(!strcmp(audio_quiet(), "es8311 0D=? es7210 06=00") && s_chip[0x40][0x06] == 0x07 && !s_handles);
    CHECK(!strcmp(s_log, "pa=0 pa:out i2c:18 i2c:40 i2s:tx i2s:rx i2s:reset i2s:off"));
    s_deaf = 0;

    // Init: the pin is low before it is an output, and nothing else touches it; the codec can drive no pin. Both codecs are opened,
    // the microphone last. A speaker that does not open then is tried again as it is needed, and the amplifier is never raised without it.
    clear();
    s_fail_open = true;
    audio_beep_init();
    CHECK(!strcmp(s_log, "pa=0 pa:out open mic") && s_mic && !s_mic_on && !s_spk_on);
    atomic_store(&s_ready, true);   // the start is over (the_start_settles)
    clear();
    s_fail_open = true;
    play_beep();
    CHECK(!strcmp(s_log, "crumb:beep.open open crumb:beep.done") && s_codec_calls == 1 && s_codec_calls_idle == 0 && !audio_beep_active());
    clear();
    play_beep();
    CHECK(!strncmp(s_log, "crumb:beep.open open vol ", 25) && s_spk_on);
    CHECK(s_es8311_cfg.pa_pin == -1 && s_es8311_cfg.gpio_if == NULL);
    CHECK(s_es8311_cfg.codec_mode == ESP_CODEC_DEV_WORK_MODE_DAC);
    CHECK(s_task_fn == beep_task && s_beep_task);
    clear();
    audio_beep_init();   // once only: a second call leaves the pin alone
    CHECK(!s_log[0]);

    // An ordinary beep: every block written. audio_beep_active() holds from its first step to its last, so the supply's
    // minute read keeps off the bus, and is false again after (#5474).
    clear();
    CHECK(!audio_beep_active());
    play_beep();
    CHECK(!strcmp(s_log, BEEP) && s_writes == blocks);
    CHECK(s_codec_calls == blocks + 1 && s_codec_calls_idle == 0 && !audio_beep_active());

    // The microphone: opened when it could not be at the start, and once. What it heard while nobody listened is dropped, and an
    // overflow counts only while somebody does.
    clear();
    s_stale = 11;
    CHECK(audio_capture_start() && !strcmp(s_log, "mic") && s_mic_on && s_stale == -1 && s_open);
    clear();
    s_open = true;
    CHECK(!audio_capture_overruns() && !rx_overrun(NULL, NULL, NULL) && audio_capture_overruns() == 1);
    audio_capture_stop();
    (void)rx_overrun(NULL, NULL, NULL);
    CHECK(audio_capture_overruns() == 1);
    s_stale = 0;
    CHECK(audio_capture_start() && !s_log[0] && !audio_capture_overruns());
    audio_capture_stop();

    // The room, while nobody records: what is there and no more. None during a recording, a clip or a chime, and it opens no microphone.
    int16_t there[DMA_FRAMES];
    clear();
    s_stale = 2;
    CHECK(audio_capture_room(there, DMA_FRAMES) && audio_capture_room(there, DMA_FRAMES) && !audio_capture_room(there, DMA_FRAMES));
    s_stale = 9;
    s_open = true;
    CHECK(!audio_capture_room(there, DMA_FRAMES));
    s_open = false;
    atomic_store(&s_speaking, true);
    CHECK(!audio_capture_room(there, DMA_FRAMES));
    atomic_store(&s_speaking, false);
    atomic_store(&s_beep_active, true);
    CHECK(!audio_capture_room(there, DMA_FRAMES));
    atomic_store(&s_beep_active, false);
    s_mic_on = false;
    CHECK(!audio_capture_room(there, DMA_FRAMES) && !s_mic_on);
    s_mic_on = true;
    CHECK(s_stale == 9 && !s_log[0] && audio_capture_room(there, DMA_FRAMES));
    s_stale = 0;

    // One that gives nothing is closed, and opened anew by the next read: a recording may still come of it.
    uint8_t heard[320];
    clear();
    CHECK(audio_capture_start() && audio_capture_read(heard, sizeof heard) == sizeof heard && !s_log[0]);
    s_fail_reads = 1;
    CHECK(audio_capture_read(heard, sizeof heard) == -1 && !strcmp(s_log, "mic close") && !s_mic_on);
    CHECK(audio_capture_read(heard, sizeof heard) == sizeof heard && !strcmp(s_log, "mic close mic") && s_mic_on);
    audio_capture_stop();
    CHECK(audio_capture_read(heard, sizeof heard) == -1);

    // A write fails: the amplifier goes off, as after a whole beep, and the next one opens the codec anew. The microphone's, whose clock
    // that stops, is closed for it, and opened by the next recording.
    clear();
    s_fail_write_at = 3;
    play_beep();
    CHECK(!strcmp(s_log, "crumb:beep.open vol crumb:beep.pa_on pa=1 crumb:beep.write write close crumb:beep.pa_off pa=0 crumb:beep.done") && s_writes == 3 && !s_spk_on);
    CHECK(s_codec_calls_idle == 0 && !audio_beep_active());
    clear();
    play_beep();
    CHECK(!strncmp(s_log, "crumb:beep.open mic close open vol ", 35) && s_writes == blocks && s_spk_on && !s_mic_on);
    CHECK(s_codec_calls_idle == 0 && !audio_beep_active());
    clear();
    CHECK(audio_capture_start() && !strcmp(s_log, "mic") && s_mic_on);
    audio_capture_stop();

    // A recording begins during the second block: the beep stops at the next block, the amplifier off.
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
    CHECK(audio_speak(spoken, 700, true) && audio_speaking());
    CHECK(!audio_speak(spoken, 700, true));
    play_beep();
    CHECK(!audio_speaking() && audio_played() && !strcmp(s_log, WORDS));
    CHECK(s_speech_bytes >= (700 + 12 * 160) * 2);
    CHECK(audio_speech_level()==0);
    const int last = s_writes;
    clear();
    play_beep();
    CHECK(!audio_speaking() && audio_played());   // a chime cannot overwrite the speech outcome
    clear();
    CHECK(audio_speak(spoken, 700, true) && !audio_played());
    s_spk_on = false;   // a codec that never opened
    s_fail_open = true;
    play_beep();
    CHECK(!audio_speaking() && !audio_played() && !s_writes);
    for (int i = 1; i <= last; i++) {
        clear();
        CHECK(audio_speak(spoken, 700, true));
        s_fail_write_at = i;
        play_beep();
        CHECK(!audio_speaking() && !audio_played() && s_writes == i);
        clear();
        CHECK(audio_speak(spoken, 700, true));
        s_silence_at = i;
        play_beep();
        CHECK(!audio_speaking() && !audio_played() && s_writes == i);
    }
    clear();
    CHECK(audio_speak(spoken, 700, true));
    s_record_at = last;
    play_beep();
    CHECK(!audio_speaking() && !audio_played());
    clear();
    CHECK(audio_speak(spoken, 700, true));
    audio_silence();
    play_beep();
    CHECK(!audio_speaking() && !audio_played() && s_writes == 0);
    words_have_their_own_volume(spoken, 700);
    words_fade_in();
    words_say_what_they_drew();
    a_falling_supply_turns_it_down();
    one_value_is_one_step();
    an_unheard_clip_is_known();
    a_weak_port_is_spared();
    a_moment_under_the_usual();
    the_flash_knows_first();
    the_start_settles();
    words_come_as_they_are_spoken();
    words_that_run_dry();
    the_light_breathes_at_any_loudness();
    // A recording already open: nothing at all, not even a crumb.
    clear();
    s_open = true;
    play_beep();
    CHECK(!s_log[0] && s_writes == 0 && !audio_beep_active());

    printf("test_audio_beep: %d checks ok\n", checks);
    return 0;
}
