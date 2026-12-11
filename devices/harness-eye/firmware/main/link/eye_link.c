#include "link/eye_link.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cable_frame.h"
#include "core/eye_log.h"
#include "core/eye_route.h"
#include "driver/uart.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "sdkconfig.h"

static const char *TAG = "eye";

// The console's UART is the cable (sdkconfig.defaults): one port, one rate, so the ROM's and the panic handler's text
// and the link's frames share a wire, and the host's decoder steps over the text.
#define PORT ((uart_port_t)CONFIG_ESP_CONSOLE_UART_NUM)
#define RX_BUF (16 * 1024)
// Two full slices: the machine's next slice goes into the ring while the last one still drains.
#define TX_BUF (16 * 1024)
#define READ_CHUNK 256
// How long the reader parks with nothing to read. Not a poll: it wakes on the first byte. It bounds only how soon an
// idle gap is seen.
#define READ_WAIT_MS 100
// A frame from the host is written whole, and at 921600 even the largest takes under 100 ms. A gap of a second inside
// one means its sender stopped (a host killed mid-write); its half would otherwise swallow the next session's
// `welcome` as payload, so it is forgotten.
#define FRAME_IDLE_MS 1000
// A log line waits for the lock past the longest send (a slice behind a full TX ring, about 180 ms), so a line is lost
// only when the link is wedged, and no task's log waits longer than this.
#define LOG_WAIT_MS 250
// The TX buffer at the line rate: 16 KiB at 921600 8N1 leaves in about 180 ms, and a writer holding the driver's lock
// adds at most one frame. Past this the UART is not moving at all.
#define DRAIN_MS 500
// The frame callback parses JSON here (cJSON, its depth bounded to 12 by the guard).
#define READER_STACK 6144

static eye_post_fn s_post;
static cable_decoder_t s_decoder;      // the reader task's own
static eye_event_t s_event;            // the reader task's own; post copies it

// Serialises the encode buffer and the write: two frames interleaved on the wire are two bad CRCs.
static StaticSemaphore_t s_tx_store;
static SemaphoreHandle_t s_tx;
static uint8_t s_frame[CABLE_MAX_FRAME];      // under s_tx; full size, so encode fails only on a payload over the cap
static char s_log_raw[EYE_LOG_MAX + 3];       // under s_tx: a whole line, its CR, LF and NUL; the rest is cut anyway
static char s_log_line[EYE_LOG_MAX + 1];      // under s_tx

static StaticTask_t s_reader_tcb;
static StackType_t s_reader_stack[READER_STACK];

// The caller holds s_tx. False only for a payload over CABLE_MAX_PAYLOAD.
static bool send_locked(uint8_t type, const void *data, size_t len)
{
    const int n = cable_frame_encode(type, data, len, s_frame, sizeof s_frame);
    if (n < 0) return false;
    uart_write_bytes(PORT, s_frame, (size_t)n);
    return true;
}

static int log_vprintf(const char *fmt, va_list args)
{
    // No lock can be taken in an ISR. A log from inside a send (from the UART driver, this task holding the lock)
    // would wait on itself, so it is dropped, never waited for.
    if (xPortInIsrContext() || xSemaphoreGetMutexHolder(s_tx) == xTaskGetCurrentTaskHandle()) return 0;
    if (xSemaphoreTake(s_tx, pdMS_TO_TICKS(LOG_WAIT_MS)) != pdTRUE) return 0;
    const int n = vsnprintf(s_log_raw, sizeof s_log_raw, fmt, args);
    if (n > 0) {
        const size_t raw = (size_t)n < sizeof s_log_raw ? (size_t)n : sizeof s_log_raw - 1;
        const size_t len = eye_log_line(s_log_line, sizeof s_log_line, s_log_raw, raw);
        if (len) send_locked(CABLE_TYPE_LOG, s_log_line, len);
    }
    xSemaphoreGive(s_tx);
    return n;
}

static void on_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t len, void *ctx)
{
    (void)version;
    (void)ctx;
    eye_route(type, payload, len, (uint32_t)(esp_timer_get_time() / 1000), &s_event);
    s_post(&s_event);
}

static void reader(void *arg)
{
    (void)arg;
    uint8_t chunk[READ_CHUNK];
    TickType_t last = 0;
    for (;;) {
        // uart_read_bytes waits for all it is asked for, so it is asked for one byte (it wakes on the first), and then
        // for what has already arrived: a short `ping` is fed at once, not after the wait.
        int n = uart_read_bytes(PORT, chunk, 1, pdMS_TO_TICKS(READ_WAIT_MS));
        size_t more = 0;
        if (n == 1 && uart_get_buffered_data_len(PORT, &more) == ESP_OK && more) {
            if (more > sizeof chunk - 1) more = sizeof chunk - 1;
            const int m = uart_read_bytes(PORT, chunk + 1, more, 0);
            if (m > 0) n += m;
        }
        const TickType_t now = xTaskGetTickCount();
        if (s_decoder.len && now - last >= pdMS_TO_TICKS(FRAME_IDLE_MS)) cable_decoder_reset(&s_decoder);
        if (n > 0) {
            // Every byte here is outside text: the decoder steps over noise, and eye_route reads only what the wire
            // accepts whole.
            cable_decoder_feed(&s_decoder, chunk, (size_t)n, on_frame, NULL);
            last = now;
        }
    }
}

void eye_link_init(eye_post_fn post)
{
    s_post = post;
    cable_decoder_init(&s_decoder);
    s_tx = xSemaphoreCreateMutexStatic(&s_tx_store);
    const uart_config_t cfg = {
        .baud_rate = CONFIG_ESP_CONSOLE_UART_BAUDRATE,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };
    // Fixed arguments on the console's own port: a failure is a build that cannot reach the host at all, so it stops
    // here with IDF's report on the console, rather than running an Eye nobody can hear.
    ESP_ERROR_CHECK(uart_driver_install(PORT, RX_BUF, TX_BUF, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_param_config(PORT, &cfg));
    // From here, ESP_LOG's text never reaches the wire bare.
    esp_log_set_vprintf(log_vprintf);
    xTaskCreateStatic(reader, "eye_link", READER_STACK, NULL, 5, s_reader_stack, &s_reader_tcb);
}

void eye_link_send(uint8_t type, const uint8_t *data, size_t len)
{
    xSemaphoreTake(s_tx, portMAX_DELAY);
    const bool sent = send_locked(type, data, len);
    xSemaphoreGive(s_tx);
    // A payload over the envelope's cap is a bug on this side; the host could only see it as noise.
    if (!sent) ESP_LOGE(TAG, "eye link too big n=%u", (unsigned)len);
}

void eye_link_drain(void)
{
    if (uart_wait_tx_done(PORT, pdMS_TO_TICKS(DRAIN_MS)) == ESP_OK) return;
    // A wire that does not drain cannot be let go of with the ask's bytes in it: the signal would go off while they may
    // still leave. The reboot drops them unsent, and only then is the LED off.
    ESP_LOGE(TAG, "eye link stuck");
    abort();
}

void eye_link_log(const char *line)
{
    char out[EYE_LOG_MAX + 1];
    // A line past EYE_LOG_MAX is cut there, so nothing beyond it need be read.
    const size_t len = eye_log_line(out, sizeof out, line, strnlen(line, EYE_LOG_MAX + 1));
    if (len) eye_link_send(CABLE_TYPE_LOG, (const uint8_t *)out, len);
}
