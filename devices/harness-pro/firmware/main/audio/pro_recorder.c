// Continuous 10 ms capture; a separate lower-priority sender absorbs cable backpressure. From the round firmware's
// audio_client_habitat.c (the Pod build), reduced to the one thing the Pro does: a plain voice message to an agent,
// with no draft/form/carry/selection/search/question contexts and no /goal or /loop. It sends over pro_cable.
#include "audio/pro_recorder.h"

#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "audio/audio_capture.h"
#include "audio/voice_buffer.h"
#include "cable/cable_frame.h"
#include "cable/cable_types.h"
#include "cable/pro_cable.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sys/config_store.h"
#include "sys/ram_telemetry.h"
#include "task_stacks.h"

#define CAPTURE_SAMPLES 160       // 10 ms at 16 kHz
#define BUFFER_BYTES 32768        // the same ring as the round firmware: a power of two, in PSRAM
// One cable frame of PCM, 32 ms. The sender waits for a whole one (or the clip's end): ~31 frames a second, not one per
// 10 ms capture, so the port is taken a third as often (#5475). The daemon appends any chunk up to CABLE_MAX_PAYLOAD.
#define VOICE_CHUNK 1024
_Static_assert(VOICE_CHUNK + CABLE_HEADER_BYTES + CABLE_CRC_BYTES <= CABLE_MAX_FRAME, "a PCM frame fits the cable's limit");
// The tail moves in whole chunks until the clip's last, so a chunk never wraps the ring: a peek sees it whole.
_Static_assert(BUFFER_BYTES % VOICE_CHUNK == 0, "whole chunks tile the ring");

static const char *TAG = "pro_rec";
static TaskHandle_t s_capture_task, s_sender_task;
static uint8_t *s_storage;
static voice_buffer_t s_buffer;
static atomic_bool s_active, s_recording, s_stop, s_abort, s_quiet, s_capture_done, s_mic_tried, s_heard, s_voice;
static atomic_bool s_speaking, s_word;
static atomic_bool s_settled;   // the microphone's own start is over: what is in the ring may go
static atomic_uint s_loudness, s_since, s_level, s_near, s_person;
static atomic_uint s_envelope;   // the meter's
static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;
static char s_agent[ID_MAX], s_to[ID_MAX], s_upload[24], s_reply[16], s_lang[CFG_VLANG_MAX];   // s_reply: a Needs you row's id
// Where s_upload stands with the daemon, under s_mux, so a cancel and the sender's end-or-abort decision cannot both
// tell it. s_discarded holds a cancel that came after voice.end, for the sender to send.
static enum { UPLOAD_CLOSED, UPLOAD_SENDING, UPLOAD_ENDED } s_phase;
static char s_discarded[24];
// The utterance that goes on after this one, under s_mux. The capture task says where it begins and whether a voice was heard before that; the
// sender goes over to it there, or ends there where it was dropped meanwhile.
static struct { enum { NEXT_NONE, NEXT_ASKED, NEXT_BEGINS } is; bool heard, dropped; uint32_t from; char upload[24]; } s_next;
static atomic_bool s_turns;
static uint32_t s_produced, s_high_water, s_read_max_us;
// The capture task's. The room it learnt stays for the next recording.
static voice_activity_t s_activity;
static struct { int bang_first, bang_last; unsigned forgot, clipped; } s_start;   // samples: the full scale at the start, what went with it, and any after it

// The capture task's, between two blocks: the next utterance begins with the frame that is not full yet. What its ear knows of the room it keeps.
static void next_begins(voice_gate_t *gate)
{
    if (!atomic_load(&s_turns)) return;
    portENTER_CRITICAL(&s_mux);
    s_next.from = atomic_load(&s_buffer.head) & ~(VOICE_CHUNK - 1u);
    s_next.heard = s_activity.heard;
    s_next.is = NEXT_BEGINS;
    portEXIT_CRITICAL(&s_mux);
    *gate = (voice_gate_t){0};
    voice_activity_start(&s_activity, s_activity.room);
    atomic_store(&s_heard, false);
    atomic_store(&s_voice, false);
    atomic_store(&s_speaking, false);
    atomic_store(&s_word, false);
    atomic_store_explicit(&s_since, VOICE_LATELY * 10, memory_order_relaxed);
    atomic_store_explicit(&s_level, 0, memory_order_relaxed);
    atomic_store_explicit(&s_near, VOICE_LATELY * 10, memory_order_relaxed);
    atomic_store(&s_turns, false);
}

static void capture(void *unused)
{
    (void)unused;
    int16_t pcm[CAPTURE_SAMPLES];
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        voice_gate_t gate = {0};
        voice_level_t meter = {0};
        voice_start_t start = {0};
        const unsigned room = s_activity.room;
        voice_activity_start(&s_activity, room);
        memset(&s_start, 0, sizeof s_start);
        unsigned failures = 0;
        const bool opened = audio_capture_start();
        atomic_store(&s_mic_tried, true);
        if (!opened) {
            atomic_store(&s_abort, true);
        } else {
            while (!atomic_load(&s_stop)) {
                next_begins(&gate);
                const int64_t before = esp_timer_get_time();
                const int n = audio_capture_read((uint8_t *)pcm, sizeof pcm);
                const uint32_t elapsed = (uint32_t)(esp_timer_get_time() - before);
                if (elapsed > s_read_max_us) s_read_max_us = elapsed;
                if (n <= 0) {
                    if (++failures >= 3) { atomic_store(&s_abort, true); break; }
                    vTaskDelay(pdMS_TO_TICKS(2));
                    continue;
                }
                failures = 0;
                if (audio_capture_overruns()) {
                    ESP_LOGE(TAG, "DMA dropped samples; discarding this utterance");
                    atomic_store(&s_abort, true);
                    break;
                }
                if (atomic_load(&s_abort)) break;
                if (voice_start_feed(&start, pcm, (size_t)n / 2)) {   // no gate, meter or room learns from it, and it is not sent
                    gate = (voice_gate_t){0};
                    meter = (voice_level_t){0};
                    voice_activity_start(&s_activity, room);
                    voice_buffer_forget(&s_buffer);
                    s_start.bang_first = start.first;
                    s_start.bang_last = start.last;
                    s_start.forgot = start.seen;
                    s_produced = 0;
                    atomic_store(&s_speaking, false);
                    atomic_store_explicit(&s_envelope, 0, memory_order_relaxed);
                    if (start.over) atomic_store(&s_settled, true);
                    continue;
                }
                for (int i = 0; i < n / 2; i++) s_start.clipped += pcm[i] >= 32000 || pcm[i] <= -32000;
                voice_gate_feed(&gate, pcm, (size_t)n / 2, AUDIO_SAMPLE_RATE);
                if (atomic_exchange(&s_word, false)) voice_activity_word(&s_activity);
                atomic_store(&s_speaking, voice_activity_feed(&s_activity, pcm, (size_t)n / 2));
                atomic_store_explicit(&s_since, voice_activity_since(&s_activity), memory_order_relaxed);
                atomic_store_explicit(&s_level, s_activity.theirs, memory_order_relaxed);
                atomic_store_explicit(&s_near, voice_activity_near(&s_activity, atomic_load_explicit(&s_person, memory_order_relaxed)), memory_order_relaxed);
                (void)voice_level_feed(&meter, pcm, (size_t)n / 2);
                atomic_store_explicit(&s_envelope, meter.envelope, memory_order_relaxed);
                atomic_store(&s_heard, gate.heard);
                atomic_store(&s_voice, s_activity.heard);
                atomic_store_explicit(&s_loudness, s_activity.loudness, memory_order_relaxed);
                if (!voice_buffer_write(&s_buffer, (uint8_t *)pcm, (size_t)n)) {
                    ESP_LOGE(TAG, "cable stalled beyond the PCM buffer; discarding utterance");
                    atomic_store(&s_abort, true);
                    break;
                }
                s_produced += (uint32_t)n;
                const uint32_t used = voice_buffer_used(&s_buffer);
                if (used > s_high_water) s_high_water = used;
                if (start.over) atomic_store(&s_settled, true);
                if (start.over && used >= VOICE_CHUNK) xTaskNotifyGive(s_sender_task);   // it sends whole chunks only: no wake before
            }
            audio_capture_stop();
        }
        next_begins(&gate);   // asked for as it stopped: it has what was not sent yet
        atomic_store(&s_speaking, false);
        atomic_store_explicit(&s_loudness, 0, memory_order_relaxed);
        atomic_store_explicit(&s_envelope, 0, memory_order_relaxed);
        atomic_store(&s_recording, false);
        atomic_store_explicit(&s_capture_done, true, memory_order_release);
        xTaskNotifyGive(s_sender_task);
    }
}

// voice.end. One the cable did not take (the port held past its wait, #5475) is tried once more.
static bool tell_end(const char *upload, bool heard) { return pro_cable_voice_end(upload, heard) || pro_cable_voice_end(upload, heard); }

// Whether the next utterance begins at the tail: all of this one is sent.
static bool next_is_here(bool *heard)
{
    portENTER_CRITICAL(&s_mux);
    const bool here = s_next.is == NEXT_BEGINS && s_next.from == atomic_load(&s_buffer.tail);
    *heard = s_next.heard;
    portEXIT_CRITICAL(&s_mux);
    return here;
}

static void sender(void *unused)
{
    (void)unused;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        // Before any new voice.begin: the daemon must hear the old clip's cancel first. Both are read in one step: a
        // cancel that landed before the start is then never left behind it.
        char cancel[sizeof s_discarded];
        portENTER_CRITICAL(&s_mux);
        snprintf(cancel, sizeof cancel, "%s", s_discarded);
        s_discarded[0] = 0;
        const bool started = atomic_load(&s_active);
        portEXIT_CRITICAL(&s_mux);
        // Not taken (the port held past its wait, #5475): once more, or the daemon delivers a clip the person discarded.
        if (cancel[0] && !pro_cable_voice_cancel(cancel) && !pro_cable_voice_cancel(cancel))
            ESP_LOGE(TAG, "discard not sent: the cable did not take it twice");
        if (!started) continue;
        char agent[ID_MAX], to[ID_MAX], upload[24], reply[sizeof s_reply], lang[CFG_VLANG_MAX];
        portENTER_CRITICAL(&s_mux);
        snprintf(agent, sizeof agent, "%s", s_agent);
        snprintf(to, sizeof to, "%s", s_to);
        snprintf(upload, sizeof upload, "%s", s_upload);
        snprintf(reply, sizeof reply, "%s", s_reply);
        snprintf(lang, sizeof lang, "%s", s_lang);
        portEXIT_CRITICAL(&s_mux);
        int64_t began = esp_timer_get_time();
        xTaskNotifyGive(s_capture_task);
        if (!pro_cable_voice_begin(agent, lang, AUDIO_SAMPLE_RATE, upload, reply[0] ? reply : NULL, to))
            atomic_store(&s_abort, true);
        uint32_t delivered = 0, send_max_us = 0, before = 0;   // before: what the utterances before this one took of `produced`
        bool dropped = false;
        for (;;) {
            if (atomic_load(&s_abort)) break;
            // Acquire done before the looks at the ring: a capture that has finished has published its last bytes, which go out
            // whatever their size; until then only whole chunks do.
            const bool done = atomic_load_explicit(&s_capture_done, memory_order_acquire);
            bool voice;
            if (next_is_here(&voice)) {
                if (!tell_end(upload, voice)) { atomic_store(&s_abort, true); break; }
                portENTER_CRITICAL(&s_mux);
                dropped = s_next.dropped;
                if (!dropped) snprintf(s_upload, sizeof s_upload, "%s", s_next.upload);
                memset(&s_next, 0, sizeof s_next);
                portEXIT_CRITICAL(&s_mux);
                ESP_LOGI(TAG, "voice_ms=%lu delivered=%lu heard=%d, and it goes on%s", (unsigned long)((esp_timer_get_time() - began) / 1000), (unsigned long)delivered, voice,
                         dropped ? " unsent" : "");
                if (dropped) break;
                snprintf(upload, sizeof upload, "%s", s_upload);
                before += delivered;
                delivered = 0;
                began = esp_timer_get_time();
                if (!pro_cable_voice_begin(agent, lang, AUDIO_SAMPLE_RATE, upload, NULL, to)) atomic_store(&s_abort, true);
                continue;
            }
            const uint8_t *data;
            const size_t n = done || atomic_load(&s_settled) ? voice_buffer_peek(&s_buffer, &data, VOICE_CHUNK) : 0;
            if (!n && done) break;
            if (n < VOICE_CHUNK && !done) {
                ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(100));
                continue;
            }
            const int64_t sent = esp_timer_get_time();
            const bool ok = pro_cable_voice_pcm(data, n);
            const uint32_t elapsed = (uint32_t)(esp_timer_get_time() - sent);
            if (elapsed > send_max_us) send_max_us = elapsed;
            if (!ok) { atomic_store(&s_abort, true); break; }
            voice_buffer_consume(&s_buffer, n);
            delivered += (uint32_t)n;
        }
        atomic_store(&s_stop, true);
        while (!atomic_load_explicit(&s_capture_done, memory_order_acquire)) ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(20));
        portENTER_CRITICAL(&s_mux);
        bool aborted = atomic_load(&s_abort) && !dropped;
        s_phase = aborted || dropped ? UPLOAD_CLOSED : UPLOAD_ENDED;
        memset(&s_next, 0, sizeof s_next);
        portEXIT_CRITICAL(&s_mux);
        // Taken by neither try, the clip ends as a refused frame ends it, with voice.abort, which a cancel meanwhile needs no second of.
        const bool heard = atomic_load(&s_voice);
        if (!aborted && !dropped && !tell_end(upload, heard)) {
            portENTER_CRITICAL(&s_mux);
            s_phase = UPLOAD_CLOSED;
            s_discarded[0] = 0;
            portEXIT_CRITICAL(&s_mux);
            atomic_store(&s_abort, true);
            aborted = true;
        }
        // A dead cable (pro_rec_abort(quiet)) is sent nothing.
        if (aborted && !atomic_load(&s_quiet)) (void)pro_cable_voice_abort(upload, "capture or cable interrupted");
        ESP_LOGI(TAG,
                 "voice_ms=%lu produced=%lu delivered=%lu ring_peak=%lu read_max_us=%lu send_max_us=%lu "
                 "rx_overruns=%lu aborted=%d heard=%d loud=%d hum_ms=%u room=%u bang_ms=%d-%d forgot_ms=%u clipped=%u stack_rx=%u stack_tx=%u",
                 (unsigned long)((esp_timer_get_time() - began) / 1000), (unsigned long)(s_produced - before),
                 (unsigned long)delivered, (unsigned long)s_high_water, (unsigned long)s_read_max_us,
                 (unsigned long)send_max_us, (unsigned long)audio_capture_overruns(), aborted,
                 heard, atomic_load(&s_heard), s_activity.longest / 16, s_activity.room / 16, s_start.bang_first / 16, s_start.bang_last / 16, s_start.forgot / 16,
                 s_start.clipped, (unsigned)uxTaskGetStackHighWaterMark(s_capture_task),
                 (unsigned)uxTaskGetStackHighWaterMark(NULL));
        // The next utterance cannot reuse the metadata or the ring until capture and finalisation finished.
        atomic_store_explicit(&s_active, false, memory_order_release);
    }
}

bool pro_rec_init(void)
{
    if (s_storage) return true;
    s_storage = ram_psram_alloc(BUFFER_BYTES, "voice_stream_ring");
    if (!s_storage) {
        ESP_LOGE(TAG, "PCM buffer allocation failed");
        return false;
    }
    voice_buffer_init(&s_buffer, s_storage, BUFFER_BYTES);
    const BaseType_t a = xTaskCreatePinnedToCore(capture, "voice_capture", STACK_VOICE, NULL, 6, &s_capture_task, 0);
    const BaseType_t b = xTaskCreatePinnedToCore(sender, "voice_send", STACK_VOICE, NULL, 4, &s_sender_task, 0);
    if (a != pdPASS || b != pdPASS) {
        if (s_capture_task) vTaskDelete(s_capture_task);
        if (s_sender_task) vTaskDelete(s_sender_task);
        s_capture_task = s_sender_task = NULL;
        heap_caps_free(s_storage);
        s_storage = NULL;
        ESP_LOGE(TAG, "audio task allocation failed");
        return false;
    }
    ESP_LOGI(TAG, "10 ms PCM capture; independent sender; %d-byte ring", BUFFER_BYTES);
    return true;
}

bool pro_rec_start(const char *agent_id, const char *lang, const char *upload_id, const char *reply_id, const char *to)
{
    if (!s_capture_task || !s_sender_task) {
        ESP_LOGE(TAG, "audio unavailable");
        return false;
    }
    if (reply_id && strlen(reply_id) >= sizeof s_reply) return false;   // cut, it would name another row
    portENTER_CRITICAL(&s_mux);
    if (atomic_load(&s_active)) {
        portEXIT_CRITICAL(&s_mux);
        return false;
    }
    snprintf(s_agent, sizeof s_agent, "%s", agent_id ? agent_id : "");
    snprintf(s_to, sizeof s_to, "%s", to ? to : "");
    snprintf(s_upload, sizeof s_upload, "%s", upload_id ? upload_id : "");
    snprintf(s_reply, sizeof s_reply, "%s", reply_id ? reply_id : "");
    s_phase = UPLOAD_SENDING;
    snprintf(s_lang, sizeof s_lang, "%s", lang ? lang : "");
    s_produced = s_high_water = s_read_max_us = 0;
    voice_buffer_init(&s_buffer, s_storage, BUFFER_BYTES);
    atomic_store(&s_heard, false);
    atomic_store(&s_voice, false);
    atomic_store(&s_speaking, false);
    atomic_store(&s_word, false);
    atomic_store(&s_since, VOICE_LATELY * 10);
    atomic_store(&s_level, 0);
    atomic_store(&s_near, VOICE_LATELY * 10);
    atomic_store(&s_settled, false);
    atomic_store(&s_loudness, 0);
    atomic_store(&s_envelope, 0);
    atomic_store(&s_stop, false);
    atomic_store(&s_abort, false);
    atomic_store(&s_quiet, false);
    atomic_store(&s_capture_done, false);
    atomic_store(&s_mic_tried, false);
    memset(&s_next, 0, sizeof s_next);
    atomic_store(&s_turns, false);
    atomic_store(&s_recording, true);
    atomic_store(&s_active, true);
    portEXIT_CRITICAL(&s_mux);
    xTaskNotifyGive(s_sender_task);
    return true;
}

bool pro_rec_next(const char *upload_id)
{
    portENTER_CRITICAL(&s_mux);
    const bool now = atomic_load(&s_recording) && atomic_load(&s_settled) && !atomic_load(&s_stop) && !atomic_load(&s_abort) && s_next.is == NEXT_NONE;
    if (now) {
        snprintf(s_next.upload, sizeof s_next.upload, "%s", upload_id);
        s_next.is = NEXT_ASKED;
        atomic_store(&s_turns, true);
    }
    portEXIT_CRITICAL(&s_mux);
    return now;
}
bool pro_rec_turns(void) { return atomic_load(&s_turns); }

void pro_rec_stop(void)
{
    if (atomic_load(&s_active)) atomic_store(&s_stop, true);
}

void pro_rec_abort(bool quiet)
{
    if (!atomic_load(&s_active)) return;
    if (quiet) atomic_store(&s_quiet, true);
    atomic_store(&s_abort, true);
    atomic_store(&s_stop, true);
}

void pro_rec_cancel(const char *upload_id)
{
    bool wake = false;
    portENTER_CRITICAL(&s_mux);
    if (upload_id && upload_id[0] && s_next.is != NEXT_NONE && !strcmp(upload_id, s_next.upload)) {   // what was said before it goes all the same
        s_next.dropped = true;
        atomic_store(&s_stop, true);
    } else if (upload_id && upload_id[0] && !strcmp(upload_id, s_upload)) {
        if (s_phase == UPLOAD_SENDING) {
            atomic_store(&s_abort, true);
            atomic_store(&s_stop, true);
        } else if (s_phase == UPLOAD_ENDED) {
            s_phase = UPLOAD_CLOSED;
            snprintf(s_discarded, sizeof s_discarded, "%s", s_upload);
            wake = true;
        }
    }
    portEXIT_CRITICAL(&s_mux);
    if (wake) xTaskNotifyGive(s_sender_task);
}

bool pro_rec_active(void) { return atomic_load_explicit(&s_active, memory_order_acquire); }
bool pro_rec_recording(void) { return atomic_load(&s_recording); }
bool pro_rec_mic_tried(void) { return atomic_load(&s_mic_tried); }
bool pro_rec_heard(void) { return atomic_load(&s_heard); }
bool pro_rec_voice(void) { return atomic_load(&s_voice); }
bool pro_rec_speaking(void) { return atomic_load(&s_speaking); }
void pro_rec_word(void) { atomic_store(&s_word, true); }
unsigned pro_rec_level(void) { return atomic_load_explicit(&s_level, memory_order_relaxed); }
void pro_rec_person(unsigned level) { atomic_store_explicit(&s_person, level, memory_order_relaxed); }
unsigned pro_rec_near(void) { return atomic_load_explicit(&s_near, memory_order_relaxed); }
unsigned pro_rec_since(void) { return atomic_load_explicit(&s_since, memory_order_relaxed); }
unsigned pro_rec_loudness(void) { return atomic_load_explicit(&s_loudness, memory_order_relaxed); }
uint32_t pro_rec_envelope(void) { return atomic_load_explicit(&s_envelope, memory_order_relaxed); }
