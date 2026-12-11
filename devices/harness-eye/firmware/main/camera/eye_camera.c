// The camera task. The client's calls follow Seeed's bsp_sscma_client_init (sensecap-watcher.c at the commit SEEED.md
// pins) and #5153's probe; a look runs in the plan's order for the turn.
//
// One client for the firmware's life, never deleted: the vendored sscma_client_del frees the reply queue while its
// monitor task still waits on it, then deletes that task, which writes into the freed queue, and it can kill the
// process task in the middle of an SPI transfer. So the Himax is powered per capture and the client is told it is gone
// (`inited` false: its process task stops polling) instead of being made and deleted.
//
// Expander writes race: the driver keeps the output register in RAM, so two tasks writing it can undo each other. The
// Himax's power (pin 11) and reset (pin 7) are written only here, in the camera task: the client writes pin 7 only from
// the task that calls it (new, reset), and that is this one.
#include "camera/eye_camera.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "board/eye_board.h"
#include "board/eye_pins.h"
#include "cJSON.h"
#include "core/eye_lens.h"
#include "core/eye_turn.h"
#include "driver/spi_master.h"
#include "esp_heap_caps.h"
#include "esp_jpeg_enc.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "jpeg_decoder.h"
#include "mbedtls/base64.h"
#include "sscma_client_commands.h"
#include "sscma_client_io.h"
#include "sscma_client_ops.h"

static const char *TAG = "eye";

enum {
    CAM_W = 640,
    CAM_H = 480,
    CAM_SENSOR = 1,         // the Himax's one sensor
    CAM_OPT_640x480 = 3,    // its size options 0-3; 4-6 are refused (#5153)
    PREV_W = CAM_W / 2,
    PREV_H = CAM_H / 2,
    // Power-on to the Himax answering: up to 2.2 s measured (#5153), 0.55 s on the bench's Watcher. The bound for a
    // Himax that does not send INIT@STAT; the reset pulse's 300 ms is inside it.
    CAM_BOOT_MS = 2500,
    CAM_ID_MS = 1500,       // the one ask for the booted Himax's id, which it answers in ms; a stop waits at most this
    CAM_HALT_MS = 5000,     // longer than any one step (an sscma command's 2 s, the decode and encode)
    CAM_CMDS = 4,           // the machine queues at most power, then look or live, before a stop
    CAM_STACK = 12288,      // the decoder's and the prebuilt encoder's frames
    CAM_PRIO = 3,           // under the client's own tasks (5 and 4), so the image it hands over is read
};

#define BIT_IMAGE BIT0   // the callback is done with a sample's image (raw JPEG, or none)
#define BIT_TAKEN BIT1   // the machine took the last live frame
#define BIT_STOP BIT2    // end the running job; cleared when the stop's own command runs
#define BIT_BOOTED BIT3  // the Himax sent INIT@STAT since the last power-on

typedef enum { CMD_ON, CMD_OFF, CMD_LOOK, CMD_LIVE, CMD_SYNC } cmd_kind_t;
typedef struct {
    cmd_kind_t kind;
    uint32_t gen;
} cmd_t;

static eye_post_fn s_post;
static QueueHandle_t s_cmds;
static SemaphoreHandle_t s_done;   // the stop's own command has run
static EventGroupHandle_t s_bits;

// The camera task's own.
static sscma_client_handle_t s_client;   // NULL when it could not be made: every power-on then fails
static bool s_powered, s_ready;

// A sample's image, handed from the client's monitor task to the camera task under s_raw_lock. The callback writes
// only while s_want is set, so once the camera task clears it nothing there writes or signals.
static SemaphoreHandle_t s_raw_lock;
static bool s_want, s_raw_nomem;
static uint8_t *s_raw;
static size_t s_raw_len;

_Static_assert(CAM_BOOT_MS + CAM_ID_MS < EYE_CAM_READY_MS, "the warm-up fits the machine's bound, with room to spare");

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

static bool stopping(void) { return xEventGroupGetBits(s_bits) & BIT_STOP; }

static void post_fail_event(uint32_t gen)
{
    s_post(&(eye_event_t){.kind = EYE_EV_CAM_FAIL, .now_ms = now_ms(), .gen = gen});
}

// A macro, so the step is a literal inside the format: the line is fixed words a check can see in the source, with no
// %s (the log line rule, test/test_log_words.py).
#define post_fail(gen, step)                    \
    do {                                        \
        ESP_LOGE(TAG, "eye cam fail " step);    \
        post_fail_event(gen);                   \
    } while (0)

// The client's monitor task, on the Himax's INIT@STAT (the process task queues it there): only the bit, so that task
// does no other work.
static void on_connect(sscma_client_handle_t client, const sscma_client_reply_t *reply, void *ctx)
{
    (void)client;
    (void)reply;
    (void)ctx;
    xEventGroupSetBits(s_bits, BIT_BOOTED);
}

// The client's monitor task. The image's base64 is decoded straight from the reply into PSRAM, with no copy of the
// text; the camera task does the rest.
static void on_event(sscma_client_handle_t client, const sscma_client_reply_t *reply, void *ctx)
{
    (void)client;
    (void)ctx;
    const char *b64 = cJSON_GetStringValue(cJSON_GetObjectItem(cJSON_GetObjectItem(reply->payload, "data"), "image"));
    if (!b64) return;
    xSemaphoreTake(s_raw_lock, portMAX_DELAY);
    if (s_want) {
        s_want = false;
        const size_t len = strlen(b64);
        size_t n = 0;
        uint8_t *raw = NULL;
        // A first pass with no buffer gives the decoded length, and rejects text that is not base64.
        if (mbedtls_base64_decode(NULL, 0, &n, (const unsigned char *)b64, len) == MBEDTLS_ERR_BASE64_BUFFER_TOO_SMALL &&
            n) {
            raw = heap_caps_malloc(n, MALLOC_CAP_SPIRAM);
            s_raw_nomem = !raw;
            if (raw && mbedtls_base64_decode(raw, n, &n, (const unsigned char *)b64, len)) {
                free(raw);
                raw = NULL;
            }
        }
        s_raw = raw;
        s_raw_len = n;
        xEventGroupSetBits(s_bits, BIT_IMAGE);
    }
    xSemaphoreGive(s_raw_lock);
}

// One sample's raw JPEG in PSRAM. NULL when stopped (nothing posted) or failed (posted).
static uint8_t *sample(uint32_t gen, size_t *len)
{
    xEventGroupClearBits(s_bits, BIT_IMAGE);
    xSemaphoreTake(s_raw_lock, portMAX_DELAY);
    s_want = true;
    s_raw_nomem = false;
    xSemaphoreGive(s_raw_lock);
    // A Himax that answers but sends no image fails here too, so Aim, which has no timer of the machine's, ends.
    const EventBits_t got = sscma_client_sample(s_client, 1) == ESP_OK
                                ? xEventGroupWaitBits(s_bits, BIT_IMAGE | BIT_STOP, pdFALSE, pdFALSE,
                                                      pdMS_TO_TICKS(EYE_CAM_FRAME_MS))
                                : 0;
    xSemaphoreTake(s_raw_lock, portMAX_DELAY);
    s_want = false;
    uint8_t *raw = s_raw;
    const bool nomem = s_raw_nomem;
    *len = s_raw_len;
    s_raw = NULL;
    xSemaphoreGive(s_raw_lock);
    if (got & BIT_STOP) {
        free(raw);
        return NULL;
    }
    if (!raw && nomem) post_fail(gen, "nomem");
    else if (!raw) post_fail(gen, "sample");
    return raw;
}

// The 1/2-scale preview: native RGB565 (not byte-swapped), turned. NULL on a failure, which it posts.
static uint16_t *preview(uint32_t gen, uint8_t *raw, size_t len)
{
    esp_jpeg_image_cfg_t cfg = {
        .indata = raw,
        .indata_size = len,
        .out_format = JPEG_IMAGE_FORMAT_RGB565,
        .out_scale = JPEG_IMAGE_SCALE_1_2,
    };
    esp_jpeg_image_output_t info;
    if (esp_jpeg_get_image_info(&cfg, &info) != ESP_OK) {
        post_fail(gen, "preview");
        return NULL;
    }
    if (info.width != CAM_W || info.height != CAM_H) {   // the full size, before the scale
        post_fail(gen, "size");
        return NULL;
    }
    uint16_t *px = heap_caps_malloc(PREV_W * PREV_H * 2, MALLOC_CAP_SPIRAM);
    if (!px) {
        post_fail(gen, "nomem");
        return NULL;
    }
    cfg.outbuf = (uint8_t *)px;
    cfg.outbuf_size = PREV_W * PREV_H * 2;
    if (esp_jpeg_decode(&cfg, &info) != ESP_OK) {
        free(px);
        post_fail(gen, "preview");
        return NULL;
    }
    eye_turn_180((uint8_t *)px, PREV_W, PREV_H, 2);
    return px;
}

// 4:2:0 at EYE_JPEG_QUALITY into `out` (EYE_JPEG_MAX bytes). The encoder writes no EXIF, so no orientation tag goes
// out; the turn is ours, not the encoder's rotate (which needs YUYV input).
static bool encode(const uint8_t *rgb, size_t rgb_len, uint8_t *out, uint32_t *out_len)
{
    jpeg_enc_config_t cfg = DEFAULT_JPEG_ENC_CONFIG();
    cfg.width = CAM_W;
    cfg.height = CAM_H;
    cfg.src_type = JPEG_PIXEL_FORMAT_RGB888;
    cfg.subsampling = JPEG_SUBSAMPLE_420;
    cfg.quality = EYE_JPEG_QUALITY;
    cfg.rotate = JPEG_ROTATE_0D;
    cfg.task_enable = false;   // one task, no helper
    jpeg_enc_handle_t enc = NULL;
    int n = 0;
    const bool ok = jpeg_enc_open(&cfg, &enc) == JPEG_ERR_OK &&
                    jpeg_enc_process(enc, rgb, (int)rgb_len, out, EYE_JPEG_MAX, &n) == JPEG_ERR_OK && n > 0 &&
                    n <= EYE_JPEG_MAX;
    if (enc) jpeg_enc_close(enc);
    *out_len = (uint32_t)n;
    return ok;
}

// The look's JPEG, turned: decoded whole to RGB888, turned, encoded again. NULL on a failure, which it posts; a frame
// the encoder cannot fit in EYE_JPEG_MAX is one.
static uint8_t *turned_jpeg(uint32_t gen, uint8_t *raw, size_t len, uint32_t *out_len)
{
    const size_t rgb_len = CAM_W * CAM_H * 3;
    // On the S3 the encoder needs its input 16-byte aligned, or columns wrap to the other side (esp_new_jpeg's README).
    uint8_t *rgb = heap_caps_aligned_alloc(16, rgb_len, MALLOC_CAP_SPIRAM);
    uint8_t *jpeg = heap_caps_malloc(EYE_JPEG_MAX, MALLOC_CAP_SPIRAM);
    if (!rgb || !jpeg) {
        heap_caps_free(rgb);
        free(jpeg);
        post_fail(gen, "nomem");
        return NULL;
    }
    // The ROM decoder writes R, G, B from low to high address, the order the encoder reads.
    esp_jpeg_image_cfg_t cfg = {
        .indata = raw,
        .indata_size = len,
        .outbuf = rgb,
        .outbuf_size = rgb_len,
        .out_format = JPEG_IMAGE_FORMAT_RGB888,
        .out_scale = JPEG_IMAGE_SCALE_0,
    };
    esp_jpeg_image_output_t info;
    const bool decoded = esp_jpeg_decode(&cfg, &info) == ESP_OK;
    bool encoded = false;
    if (decoded) {
        eye_turn_180(rgb, CAM_W, CAM_H, 3);
        encoded = encode(rgb, rgb_len, jpeg, out_len);
    }
    heap_caps_free(rgb);
    if (!encoded) {
        free(jpeg);
        if (!decoded) post_fail(gen, "decode");
        else post_fail(gen, "encode");
        return NULL;
    }
    return jpeg;
}

// Reset held, then the power cut: the Himax's own port then answers no one (the spec's Security), and the client's
// process task, told the Himax is gone, polls it no more. Reset stays low until the next power-on, so no high line
// feeds an unpowered chip.
static void power_off(void)
{
    s_ready = false;
    if (!s_powered) return;
    s_client->inited = false;
    esp_io_expander_set_level(eye_board_expander(), EYE_EXP_CAM_RST, 0);   // a failed write is logged by the driver
    eye_board_himax_power(false);   // aborts if it fails: the reboot's first act powers the Himax off
    s_powered = false;
}

static void power_on(uint32_t gen)
{
    s_ready = false;
    if (!s_client) {
        post_fail(gen, "ready");
        return;
    }
    xEventGroupClearBits(s_bits, BIT_BOOTED);
    const int64_t t0 = esp_timer_get_time();
    eye_board_himax_power(true);
    s_powered = true;
    // The reset pulse (100 ms low, then high) starts the Himax from a known state with the client's receive buffer
    // empty. sscma_client_init is not used: past its first call it no longer resets, and it drops the id strings
    // without freeing them, which would leak on each look.
    sscma_client_reset(s_client);
    s_client->inited = true;
    // Nothing is asked while the Himax boots: the vendored client's request list has no lock, and a request that times
    // out frees the queue its reply may still be sent to. The Himax sends INIT@STAT once booted (438 ms after power-on
    // on the bench's Watcher, every time, its id answering at once), so the wait ends on that, or on a stop, or at
    // CAM_BOOT_MS for a Himax that does not send it. Then one ask for its id with a wait long enough that a booted
    // Himax never misses it.
    const int64_t left_ms = CAM_BOOT_MS - (esp_timer_get_time() - t0) / 1000;
    if (left_ms > 0) xEventGroupWaitBits(s_bits, BIT_BOOTED | BIT_STOP, pdFALSE, pdFALSE, pdMS_TO_TICKS(left_ms));
    if (stopping()) return;
    sscma_client_reply_t reply;
    const bool up = sscma_client_request(s_client, CMD_PREFIX CMD_AT_ID CMD_QUERY CMD_SUFFIX, &reply, true,
                                         pdMS_TO_TICKS(CAM_ID_MS)) == ESP_OK;
    if (up) sscma_client_reply_clear(&reply);
    if (stopping()) return;
    // The size is set once, here: a change on a running Himax gives one dark frame, and the first frame after this
    // is exposed right (#5153). SSCMA has no exposure, flip or mirror command.
    if (!up || sscma_client_set_sensor(s_client, CAM_SENSOR, CAM_OPT_640x480, true) != ESP_OK) {
        post_fail(gen, "ready");
        return;
    }
    s_ready = true;
    s_post(&(eye_event_t){.kind = EYE_EV_CAM_READY, .now_ms = now_ms(), .gen = gen});
}

static void look(uint32_t gen)
{
    if (!s_ready) {
        post_fail(gen, "sample");
        return;
    }
    size_t len = 0;
    uint8_t *raw = sample(gen, &len);
    // The frame is in PSRAM (or there is none): the Himax goes off at once, before the frame is worked on. The
    // machine's own power-off at EV_FRAME then finds it off.
    power_off();
    if (!raw) return;
    uint16_t *prev = stopping() ? NULL : preview(gen, raw, len);
    if (!prev) {
        free(raw);
        return;
    }
    eye_event_t ev = {.kind = EYE_EV_FRAME, .gen = gen};
    ev.u.frame.w = CAM_W;
    ev.u.frame.h = CAM_H;
    ev.u.frame.preview = prev;
    // The lens check runs on the preview first: a dark or covered frame is never encoded.
    ev.u.frame.seen = eye_lens_judge(prev, PREV_W, PREV_H, &ev.u.frame.luma, &ev.u.frame.spread);
    if (ev.u.frame.seen == EYE_SEEN_CLEAR) {
        const int64_t t0 = esp_timer_get_time();
        ev.u.frame.jpeg = stopping() ? NULL : turned_jpeg(gen, raw, len, &ev.u.frame.jpeg_len);
        if (!ev.u.frame.jpeg) {
            free(raw);
            free(prev);
            return;
        }
        const int64_t ms = (esp_timer_get_time() - t0) / 1000;
        ev.u.frame.encode_ms = ms > UINT16_MAX ? UINT16_MAX : (uint16_t)ms;
    }
    free(raw);
    if (stopping()) {
        free(ev.u.frame.jpeg);
        free(prev);
        return;
    }
    ev.now_ms = now_ms();
    s_post(&ev);   // both buffers are the machine's now
}

static void live(uint32_t gen)
{
    if (!s_ready) {
        post_fail(gen, "sample");
        return;
    }
    while (!stopping()) {
        size_t len = 0;
        uint8_t *raw = sample(gen, &len);
        if (!raw) return;
        uint16_t *prev = preview(gen, raw, len);
        free(raw);
        if (!prev) return;
        if (stopping()) {
            free(prev);
            return;
        }
        eye_event_t ev = {.kind = EYE_EV_FRAME, .now_ms = now_ms(), .gen = gen};
        ev.u.frame.w = CAM_W;
        ev.u.frame.h = CAM_H;
        ev.u.frame.preview = prev;
        // Aim's lens state
        ev.u.frame.seen = eye_lens_judge(prev, PREV_W, PREV_H, &ev.u.frame.luma, &ev.u.frame.spread);
        // Cleared before the post: the machine may take the frame before this task waits for it.
        xEventGroupClearBits(s_bits, BIT_TAKEN);
        s_post(&ev);
        // One frame in flight: the next sample waits for the machine to take this one.
        xEventGroupWaitBits(s_bits, BIT_TAKEN | BIT_STOP, pdFALSE, pdFALSE, portMAX_DELAY);
    }
}

// Seeed's bsp_sscma_client_init, with the CONFIG_SSCMA_* values its Kconfig defaults to (the vendored client has no
// Kconfig). Run in the camera task, so the client's writes to the reset pin come from it.
static void setup(void)
{
    // The client's own lines can quote a reply, and a reply can carry a frame: none of them goes out (the spec's log
    // rule). Failures are this file's fixed lines.
    esp_log_level_set("sscma_client", ESP_LOG_NONE);
    esp_log_level_set("sscma_client.io", ESP_LOG_NONE);
    esp_log_level_set("sscma_client.io.spi", ESP_LOG_NONE);

    const sscma_client_io_spi_config_t io_cfg = {
        .sync_gpio_num = EYE_EXP_CAM_SYNC,
        .cs_gpio_num = EYE_CAM_CS,
        .pclk_hz = EYE_CAM_SPI_HZ,
        .spi_mode = 0,
        .wait_delay = 2,
        .io_expander = eye_board_expander(),
        .flags.sync_use_expander = true,
    };
    sscma_client_config_t cfg = SSCMA_CLIENT_CONFIG_DEFAULT();
    cfg.event_queue_size = 2;
    cfg.tx_buffer_size = 8192;
    cfg.rx_buffer_size = 98304;   // a 640 x 480 frame's base64 is about 14 KB (#5153)
    cfg.process_task_stack = 4096;
    cfg.process_task_priority = 5;
    cfg.process_task_affinity = -1;
    cfg.monitor_task_stack = 4096;
    cfg.monitor_task_priority = 4;
    cfg.monitor_task_affinity = -1;
    cfg.reset_gpio_num = EYE_EXP_CAM_RST;
    cfg.io_expander = eye_board_expander();
    cfg.flags.reset_use_expander = true;
    // sscma_client_new makes the reset pin an output at the level the boot left in the register (0): the Himax,
    // unpowered, is also held in reset.
    sscma_client_io_handle_t io = NULL;
    if (sscma_client_new_io_spi_bus((sscma_client_spi_bus_handle_t)(intptr_t)SPI2_HOST, &io_cfg, &io) != ESP_OK ||
        sscma_client_new(io, &cfg, &s_client) != ESP_OK) {
        s_client = NULL;
        ESP_LOGE(TAG, "eye cam fail nomem");
        return;
    }
    const sscma_client_callback_t cbs = {.on_event = on_event, .on_connect = on_connect};   // copied by the client
    sscma_client_register_callback(s_client, &cbs, NULL);
}

static void camera_task(void *arg)
{
    (void)arg;
    setup();
    for (;;) {
        cmd_t c;
        xQueueReceive(s_cmds, &c, portMAX_DELAY);
        // A job queued before a stop belongs to the capture the stop ended: it is not run.
        if (stopping() && (c.kind == CMD_ON || c.kind == CMD_LOOK || c.kind == CMD_LIVE)) continue;
        switch (c.kind) {
        case CMD_ON:
            power_on(c.gen);
            break;
        case CMD_LOOK:
            look(c.gen);
            break;
        case CMD_LIVE:
            live(c.gen);
            break;
        case CMD_OFF:
            power_off();
            /* fall through */
        case CMD_SYNC:
            xEventGroupClearBits(s_bits, BIT_STOP);
            xSemaphoreGive(s_done);
            break;
        }
    }
}

static void command(cmd_kind_t kind, uint32_t gen)
{
    const cmd_t c = {.kind = kind, .gen = gen};
    xQueueSend(s_cmds, &c, portMAX_DELAY);
}

// Ends the running job, then runs `kind` after it and waits: on return the camera task writes and posts no more until
// the next command. An event it posted just before is the machine's to drop by its gen.
static void halt(cmd_kind_t kind)
{
    xEventGroupSetBits(s_bits, BIT_STOP);
    command(kind, 0);
    if (xSemaphoreTake(s_done, pdMS_TO_TICKS(CAM_HALT_MS)) == pdTRUE) return;
    // A camera task that does not stop could still write into a buffer the machine is about to free, and could leave
    // the Himax powered: the reboot's first act powers it off.
    ESP_LOGE(TAG, "eye cam stuck");
    abort();
}

void eye_camera_init(eye_post_fn post)
{
    s_post = post;
    s_cmds = xQueueCreate(CAM_CMDS, sizeof(cmd_t));
    s_done = xSemaphoreCreateBinary();
    s_bits = xEventGroupCreate();
    s_raw_lock = xSemaphoreCreateMutex();
    if (!s_cmds || !s_done || !s_bits || !s_raw_lock ||
        xTaskCreate(camera_task, "eye_cam", CAM_STACK, NULL, CAM_PRIO, NULL) != pdPASS) {
        ESP_LOGE(TAG, "eye cam fail nomem");
        abort();
    }
}

void eye_camera_power(bool on, uint32_t gen)
{
    if (on) command(CMD_ON, gen);
    else halt(CMD_OFF);
}

void eye_camera_look(uint32_t gen) { command(CMD_LOOK, gen); }

void eye_camera_live(uint32_t gen) { command(CMD_LIVE, gen); }

void eye_camera_stop(void) { halt(CMD_SYNC); }

void eye_camera_frame_taken(void) { xEventGroupSetBits(s_bits, BIT_TAKEN); }
