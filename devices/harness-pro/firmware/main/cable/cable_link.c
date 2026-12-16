#include "cable_link.h"

#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "last_words.h"
#include "task_stacks.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "hal/usb_serial_jtag_ll.h"
#include "sys/ram_telemetry.h"

static const char *TAG = "cable";

// Driver FIFOs.
//
// ⚠️ RX IS NOT A CONVENIENCE — IT IS THE ONLY THING BETWEEN A SLOW READER AND SILENT DATA LOSS. There is
// no back-pressure on this peripheral. The IDF driver's ISR (esp_driver_usb_serial_jtag/src/
// usb_serial_jtag.c) does:
//
//     rx_fifo_len = usb_serial_jtag_ll_read_rxfifo(buf, USB_SER_JTAG_RX_MAX_SIZE);
//     xRingbufferSendFromISR(rx_ring_buf, buf, rx_fifo_len, &xTaskWoken);
//
// It drains the hardware FIFO unconditionally and ignores the ringbuffer's return value, so a full ring
// means those bytes are simply gone — and because emptying the HW FIFO is what lets the peripheral ACK
// the next OUT packet, the host is never NAK'd and never learns anything went missing. Not reading fast
// enough does not slow the sender down; it shreds the stream.
//
// Measured on this hardware by the sibling firmware, not theorised: with a smaller ring a firmware
// transfer died at 0 of 1,342,160 bytes written. Each 8 KB slice takes ~16 ms to reach flash, and at USB
// full speed ~16 KB arrives while the reader task is inside that write.
//
// So the rule this file keeps: RX_BUF ≥ the largest number of bytes the peer may have in flight while
// this task is blocked. The firmware transfer is the only sender that can saturate the link, and its
// credit window is 16 KB (docs/cable.md, "Firmware update"). 32 KB is that window twice
// over, for scheduling jitter. Changing either number without the other reintroduces exactly this bug.
#define USJ_RX_BUF (32 * 1024)

// TX is sized so the largest thing this link really sends — a PCM chunk plus framing — fits in one go and
// the write does not block halfway through a frame waiting for the host to drain. (CABLE_MAX_PAYLOAD is
// 8192, but that is a bound on damage from a corrupt length field, not a size anything actually sends.)
#define USJ_TX_BUF 2048

// One read's worth of bytes off the port. Small on purpose: the decoder is where reassembly happens, so
// this only has to keep the syscall rate sane, and every byte of it is internal RAM.
#define READ_CHUNK 256

// How long a read parks waiting for bytes. Not a poll interval — the driver wakes the task as soon as
// anything arrives. It only bounds how long the task sleeps with nothing to do.
#define READ_WAIT_MS 100

// The host writes a frame in one go, so a frame whose bytes stop for this long has lost its tail (the USB path drops
// whole 64-byte packets) or the host stopped mid-write. Waiting for the rest would swallow the next frame instead:
// a legal-length header holds the decoder until its payload length is met. Only time the reader spent waiting for
// bytes counts (#5472): while it is away (a callback's flash erase, the tick) the tail waits in the ring, and the next
// read brings it at once.
#define FRAME_IDLE_US INT64_C(300000)

// How long a write waits for the host to make room. Finite, and that is the point: an unplugged cable or
// an unopened port fills the TX FIFO and never drains it, and portMAX_DELAY there parks whatever task
// called send() forever. This device is unplugged or in front of a machine with no daemon most of the
// time, so "nobody is reading" has to be an ordinary, survivable answer.
#define WRITE_WAIT_MS 100

// A log line waits far less than a real message. Logging must never become back-pressure on the firmware:
// ESP_LOG is called from every task in the system, and at WRITE_WAIT_MS an unread port would stall each
// of them for a tenth of a second per line. A dropped log line costs a line; a stalled LVGL task costs
// the screen.
#define LOG_WRITE_WAIT_MS 5

// How long cable_link_replug holds D+ low. A host sees a detach within microseconds and debounces the attach for 100 ms,
// so this is a sure unplug without being a long one.
#define REPLUG_LOW_MS 100

// Reader task stack: STACK_CABLE_LINK (task_stacks.h). The frame callback runs on this task, so it carries whatever
// the message layer does — JSON parsing, Pod's feeds, and during a firmware install esp_ota_write() plus a SHA-256
// over the image read back out of flash. The host proxy (test_pro_cable.c) measured the parser at 6.9 KB on Linux
// clang-18 with sanitizers; the failure the margin is against is real — the OTA path on this board's own earlier
// firmware overflowed an 8 KiB stack and shipped devices that could not update themselves.

// The reader's own sends go through a queue that the cable_tx task writes (#5472): a write waits for the port (a
// recording holds it up to 100 ms a chunk, a host not reading fills it), and a reader parked there leaves the 32 KB
// ring filling and its partial frame aging. Bounded in entries and bytes, from BSS. Updates (re-asks the device makes
// again) may fill TX_UPDATE_SLOTS of it; the rest is kept for replies the daemon waits on (pong, settings.state, fw.*),
// which are never shed: one with no room waits at most AWAITED_WAIT_MS for the sender, then is dropped and counted.
#define TX_QUEUE_SLOTS 16
#define TX_UPDATE_SLOTS 8
#define TX_QUEUE_BYTES 4096
#define AWAITED_WAIT_MS 200
// A drop is named in the log at most once a minute: a host that stopped reading would otherwise write a wall of them.
#define TX_DROP_LOG_US INT64_C(60000000)
// The reader's longest time away from reading is reported per minute.
#define AWAY_WINDOW_US INT64_C(60000000)

// One log line's worth of formatted text. Anything longer is truncated rather than split: a log line is
// diagnostic, and half of one that arrives is worth more than a mechanism that could deadlock producing
// the other half.

static cable_decoder_t s_decoder;
static cable_frame_cb  s_cb;
static cable_tick_cb   s_tick;
static void           *s_ctx;
static atomic_bool     s_running;
static atomic_uint     s_rx_bytes, s_frames_ok;   // written on the reader, read by the heartbeat
// Partial frames dropped by the idle timeout, and of those the ones dropped as a read brought bytes (#5191): the
// reader had been away for the timeout while the tail may have waited in the ring, so that frame was whole.
static atomic_uint     s_expired, s_expired_late;

// Serialises the shared encode buffer AND the write, so two tasks sending at once cannot interleave
// halves of two frames onto the wire. A frame split down the middle by a second sender is not something
// the far end can resync out of — both halves have valid magic and neither has a valid CRC.
static SemaphoreHandle_t s_tx_lock;

// The reader's send queue (#5472). s_tx_queue_lock guards it; it is held only to copy, never across a write. Entries
// are packed in order in s_tx_bytes, so shedding one from the middle is a memmove of at most TX_QUEUE_BYTES.
typedef struct {
    uint8_t  type;
    bool     update;
    uint16_t len;
} tx_entry_t;
static SemaphoreHandle_t s_tx_queue_lock;
static SemaphoreHandle_t s_tx_room;   // given by the sender each time it takes an entry
static tx_entry_t s_tx_q[TX_QUEUE_SLOTS];
static uint8_t    s_tx_bytes[TX_QUEUE_BYTES];
static size_t     s_tx_count, s_tx_used;
static TaskHandle_t s_reader, s_tx;
static atomic_uint s_tx_shed, s_tx_dropped;
static atomic_uint s_away_max_ms;   // the reader's longest time away from reading in the last whole minute

// 8.2 KB of BSS rather than a stack array (it would not fit) or a malloc (a failed allocation mid-session
// on a microcontroller is a worse outcome than a known, always-paid 8 KB).
//
// Full-size on purpose, even though nothing sends anything close: at CABLE_MAX_FRAME the encoder can
// never fail for lack of room here, so a -1 from cable_frame_encode means exactly one thing — the payload
// is over the protocol's own limit — instead of two things that need telling apart.
static uint8_t s_tx_frame[CABLE_MAX_FRAME];

// ── log framing ─────────────────────────────────────────────────────────────────────────────────────

// Hooks can still be executing on the other core when the session ends. Keep
// the previous function valid for their whole lifetime; never clear it to NULL.
static _Atomic(vprintf_like_t) s_prev_vprintf = vprintf;
static atomic_bool s_log_framing;
static atomic_uint s_dropped_logs;

static bool send_locked(uint8_t type, const uint8_t *payload, size_t payload_len, TickType_t wait)
{
    int len = cable_frame_encode(type, payload, payload_len, s_tx_frame, sizeof(s_tx_frame));
    if (len < 0) return false;
    return usb_serial_jtag_write_bytes(s_tx_frame, (size_t)len, wait) == len;
}

static int log_vprintf(const char *fmt, va_list args)
{
    // ESP_EARLY_LOG/panic output bypasses this hook. Ordinary logs from an ISR
    // cannot take a mutex or safely fall back to the libc console.
    if (xPortInIsrContext()) return 0;
    if (!atomic_load(&s_log_framing)) return atomic_load(&s_prev_vprintf)(fmt, args);

    static char line[CABLE_LOG_LINE_MAX];   // guarded by s_tx_lock, like s_tx_frame
    if (!s_running || xSemaphoreGetMutexHolder(s_tx_lock) == xTaskGetCurrentTaskHandle() ||
        xSemaphoreTake(s_tx_lock, pdMS_TO_TICKS(LOG_WRITE_WAIT_MS)) != pdTRUE) {
        // Recursion or congestion costs one diagnostic, never a raw console
        // write mixed into a protocol frame or an unbounded wait by the caller.
        atomic_fetch_add_explicit(&s_dropped_logs, 1, memory_order_relaxed);
        return 0;
    }
    int n = vsnprintf(line, sizeof(line), fmt, args);
    if (n > 0) {
        size_t len = (size_t)n < sizeof(line) - 1 ? (size_t)n : sizeof(line) - 1;
        // Trailing newline is the console's business, not the protocol's: the frame IS the line.
        while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) len--;
        // Into the RTC ring first — that copy survives the reboot the next line may be the last before.
        if (len > 0) last_words_add(line, len);
        if (len > 0 && !send_locked(CABLE_TYPE_LOG, (const uint8_t *)line, len, pdMS_TO_TICKS(LOG_WRITE_WAIT_MS)))
            atomic_fetch_add_explicit(&s_dropped_logs, 1, memory_order_relaxed);
    }
    xSemaphoreGive(s_tx_lock);
    return n;
}

void cable_link_set_log_framing(bool on)
{
    if (!s_running) return;
    if (on) {
        if (!atomic_load(&s_log_framing)) {
            atomic_store(&s_prev_vprintf, esp_log_set_vprintf(log_vprintf));
            atomic_store(&s_log_framing, true);
        }
        return;
    }
    // Restore the plain console FIRST, then say so — so the line explaining what happened is written the
    // way whoever is now watching the port with a serial monitor can read it.
    if (atomic_exchange(&s_log_framing, false)) {
        esp_log_set_vprintf(atomic_load(&s_prev_vprintf));
    }
}

// ── link ────────────────────────────────────────────────────────────────────────────────────────────

// Counts each decoded frame, then hands it on.
static void count_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t payload_len, void *ctx)
{
    atomic_fetch_add_explicit(&s_frames_ok, 1, memory_order_relaxed);
    s_cb(version, type, payload, payload_len, ctx);
}

static int64_t s_idle_us;   // reader only: time spent waiting for bytes since the last byte came

// One read's worth: expire a stale partial frame, then feed. `waited_us`: how long the read waited for the port.
// Split from the loop for the host test.
static void reader_step(const uint8_t *chunk, int n, int64_t waited_us)
{
    // This task owns the decoder. Expire before feeding a newly arrived read too: a read that waited out the window
    // and then brought bytes followed a real gap.
    s_idle_us += waited_us;
    if (s_decoder.len && s_idle_us >= FRAME_IDLE_US) {
        const uint32_t corrupt = s_decoder.corrupt_frames;
        cable_decoder_expire(&s_decoder, count_frame, s_ctx);
        if (s_decoder.corrupt_frames != corrupt) {
            atomic_fetch_add_explicit(&s_expired, 1, memory_order_relaxed);
            if (n > 0) atomic_fetch_add_explicit(&s_expired_late, 1, memory_order_relaxed);
        }
        s_idle_us = 0;
    }
    // Never fails and never rejects: everything arriving here is untrusted, starts mid-stream after
    // every boot, and the only useful response to a byte that makes no sense is to step over it.
    if (n > 0) {
        atomic_fetch_add_explicit(&s_rx_bytes, (unsigned)n, memory_order_relaxed);
        s_idle_us = 0;
        cable_decoder_feed(&s_decoder, chunk, (size_t)n, count_frame, s_ctx);
    }
}

// The reader's time away from reading: from a read's return to the next read. Reader only.
static int64_t s_read_done_us, s_away_window_us, s_away_max_us;
static void reader_read_done(void) { s_read_done_us = esp_timer_get_time(); }
static void reader_read_starts(void)
{
    const int64_t now = esp_timer_get_time();
    if (s_read_done_us && now - s_read_done_us > s_away_max_us) s_away_max_us = now - s_read_done_us;
    if (now - s_away_window_us >= AWAY_WINDOW_US) {
        atomic_store_explicit(&s_away_max_ms, (unsigned)(s_away_max_us / 1000), memory_order_relaxed);
        s_away_max_us = 0;
        s_away_window_us = now;
    }
}

// One turn of the reader: a read, timed, then its frames and the tick. Split from the loop for the host test.
static void reader_turn(uint8_t chunk[READ_CHUNK])
{
    reader_read_starts();
    const int64_t start = esp_timer_get_time();
    const int n = usb_serial_jtag_read_bytes(chunk, READ_CHUNK, pdMS_TO_TICKS(READ_WAIT_MS));
    reader_read_done();
    reader_step(chunk, n, esp_timer_get_time() - start);
    if (s_tick) s_tick(s_ctx);
}

static void reader_task(void *arg)
{
    (void)arg;
    s_reader = xTaskGetCurrentTaskHandle();   // from here on this task's sends are queued
    s_away_window_us = esp_timer_get_time();
    uint8_t chunk[READ_CHUNK];
    while (1) reader_turn(chunk);
}

// ── the reader's send queue ─────────────────────────────────────────────────────────────────────────

static void tx_remove(size_t i, size_t offset)
{
    const size_t len = s_tx_q[i].len;
    memmove(s_tx_bytes + offset, s_tx_bytes + offset + len, s_tx_used - offset - len);
    memmove(&s_tx_q[i], &s_tx_q[i + 1], (s_tx_count - i - 1) * sizeof(s_tx_q[0]));
    s_tx_count--;
    s_tx_used -= len;
}

// Shed the oldest queued update. Queue lock held.
static bool tx_shed_oldest_update(void)
{
    size_t offset = 0;
    for (size_t i = 0; i < s_tx_count; offset += s_tx_q[i].len, i++) {
        if (!s_tx_q[i].update) continue;
        tx_remove(i, offset);
        atomic_fetch_add_explicit(&s_tx_shed, 1, memory_order_relaxed);
        return true;
    }
    return false;
}

typedef enum { TX_QUEUED, TX_FULL, TX_SHED } tx_put_t;

// Queue lock held. An update fills at most TX_UPDATE_SLOTS of the queue and makes room by shedding the oldest
// update; an awaited reply may fill all of it and makes room the same way, never by shedding another awaited reply.
static tx_put_t tx_put(uint8_t type, const uint8_t *payload, size_t len, bool update)
{
    if (update) {
        // The same re-ask already waiting covers this one: its answer is newer than what prompted both.
        size_t offset = 0;
        for (size_t i = 0; i < s_tx_count; offset += s_tx_q[i].len, i++)
            if (s_tx_q[i].update && s_tx_q[i].type == type && s_tx_q[i].len == len &&
                !memcmp(s_tx_bytes + offset, payload, len))
                return TX_QUEUED;
    }
    const size_t slots = update ? TX_UPDATE_SLOTS : TX_QUEUE_SLOTS;
    const size_t bytes = update ? TX_QUEUE_BYTES * TX_UPDATE_SLOTS / TX_QUEUE_SLOTS : TX_QUEUE_BYTES;
    // Shed only when shedding helps: with every update gone the awaited replies alone must leave room, or the
    // updates would be lost for nothing.
    size_t kept = 0, kept_bytes = 0;
    for (size_t i = 0; i < s_tx_count; i++)
        if (!s_tx_q[i].update) { kept++; kept_bytes += s_tx_q[i].len; }
    if (kept >= slots || kept_bytes + len > bytes) {
        if (!update) return TX_FULL;
        atomic_fetch_add_explicit(&s_tx_shed, 1, memory_order_relaxed);   // no room to make: this one goes
        return TX_SHED;
    }
    while (s_tx_count >= slots || s_tx_used + len > bytes) tx_shed_oldest_update();
    s_tx_q[s_tx_count++] = (tx_entry_t){ .type = type, .update = update, .len = (uint16_t)len };
    memcpy(s_tx_bytes + s_tx_used, payload, len);
    s_tx_used += len;
    return TX_QUEUED;
}

static bool tx_enqueue(uint8_t type, const uint8_t *payload, size_t len, bool update)
{
    if (len > TX_QUEUE_BYTES) {
        ESP_LOGE(TAG, "refusing to queue %u-byte payload (max %d)", (unsigned)len, TX_QUEUE_BYTES);
        return false;
    }
    const int64_t deadline = esp_timer_get_time() + AWAITED_WAIT_MS * INT64_C(1000);
    for (;;) {
        xSemaphoreTake(s_tx_queue_lock, portMAX_DELAY);
        const tx_put_t put = tx_put(type, payload, len, update);
        xSemaphoreGive(s_tx_queue_lock);
        if (put == TX_QUEUED) { xTaskNotifyGive(s_tx); return true; }
        if (put == TX_SHED) return false;
        // An awaited reply and a queue of them: wait for the sender to take one, but never past the deadline.
        const int64_t left_us = deadline - esp_timer_get_time();
        if (left_us <= 0 || xSemaphoreTake(s_tx_room, pdMS_TO_TICKS(left_us / 1000)) != pdTRUE) break;
    }
    atomic_fetch_add_explicit(&s_tx_dropped, 1, memory_order_relaxed);
    static int64_t logged_us = -TX_DROP_LOG_US;
    const int64_t now = esp_timer_get_time();
    if (now - logged_us >= TX_DROP_LOG_US) {
        logged_us = now;
        ESP_LOGW(TAG, "reply dropped: the send queue stayed full %d ms (tx_dropped=%u)", AWAITED_WAIT_MS,
                 atomic_load_explicit(&s_tx_dropped, memory_order_relaxed));
    }
    return false;
}

// Write the oldest queued frame, as cable_link_send would. False when the queue is empty.
static bool tx_send_one(void)
{
    if (xSemaphoreTake(s_tx_lock, portMAX_DELAY) != pdTRUE) return false;
    xSemaphoreTake(s_tx_queue_lock, portMAX_DELAY);
    if (!s_tx_count) {
        xSemaphoreGive(s_tx_queue_lock);
        xSemaphoreGive(s_tx_lock);
        return false;
    }
    // Encode under both locks: the frame buffer is s_tx_lock's, the payload the queue's. Then the queue is free.
    const int len = cable_frame_encode(s_tx_q[0].type, s_tx_bytes, s_tx_q[0].len, s_tx_frame, sizeof(s_tx_frame));
    tx_remove(0, 0);
    xSemaphoreGive(s_tx_queue_lock);
    xSemaphoreGive(s_tx_room);
    // A short write is the host not reading, as for any send: the reply is lost, like one sent directly.
    if (len > 0) usb_serial_jtag_write_bytes(s_tx_frame, (size_t)len, pdMS_TO_TICKS(WRITE_WAIT_MS));
    xSemaphoreGive(s_tx_lock);
    return true;
}

static void tx_task(void *arg)
{
    (void)arg;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        while (tx_send_one()) {}
    }
}

// What cable_link_start made before it failed. A task is deleted before the locks it uses.
static void start_undo(void)
{
    if (s_tx) vTaskDelete(s_tx);
    s_tx = NULL;
    SemaphoreHandle_t *locks[] = { &s_tx_lock, &s_tx_queue_lock, &s_tx_room };
    for (size_t i = 0; i < sizeof(locks) / sizeof(locks[0]); i++) {
        if (*locks[i]) vSemaphoreDelete(*locks[i]);
        *locks[i] = NULL;
    }
}

bool cable_link_start(cable_frame_cb cb, cable_tick_cb tick, void *ctx)
{
    if (s_running) return true;

    s_cb = cb;
    s_tick = tick;
    s_ctx = ctx;
    cable_decoder_init(&s_decoder);

    s_tx_lock = xSemaphoreCreateMutex();
    s_tx_queue_lock = xSemaphoreCreateMutex();
    s_tx_room = xSemaphoreCreateBinary();
    if (!s_tx_lock || !s_tx_queue_lock || !s_tx_room) {
        ESP_LOGE(TAG, "no memory for the tx locks — link disabled");
        start_undo();
        return false;
    }

    usb_serial_jtag_driver_config_t cfg = {
        .tx_buffer_size = USJ_TX_BUF,
        .rx_buffer_size = USJ_RX_BUF,
    };
    esp_err_t err = usb_serial_jtag_driver_install(&cfg);
    if (err != ESP_OK) {
        // Say what it costs. The symptom lands far from here — the dial comes up, draws its screen, and
        // simply never hears from the machine — so the log line has to name the cause itself.
        ESP_LOGE(TAG, "usb_serial_jtag driver install failed (%s) — no link to the daemon",
                 esp_err_to_name(err));
        start_undo();
        return false;
    }

    // The console writes through the driver from here on, so the driver's ISR is the only writer of the TX FIFO. The
    // no-driver console wrote the FIFO directly and raced the ISR, which skips its "FIFO empty" interrupt when it finds
    // the FIFO full: a candidate for the cold-start link that sent nothing until a replug. Bounded like before: a host
    // that is not reading costs one 50 ms wait, then the console drops until the FIFO moves again.
    usb_serial_jtag_vfs_use_driver();

    // The new task may receive a welcome before xTaskCreate returns. Make the
    // installed driver/send path visible before that callback can run.
    s_running = true;
    // The sender first: the reader queues its sends from its first frame.
    if (xTaskCreate(tx_task, "cable_tx", STACK_CABLE_TX, NULL, 5, &s_tx) != pdPASS ||
        xTaskCreate(reader_task, "cable_link", STACK_CABLE_LINK, NULL, 5, NULL) != pdPASS) {
        s_running = false;
        ESP_LOGE(TAG, "link task create failed — no link to the daemon");
        usb_serial_jtag_vfs_use_nonblocking();   // back off the driver before it goes
        usb_serial_jtag_driver_uninstall();
        start_undo();
        return false;
    }

    ESP_LOGI(TAG, "usb link up on the native port (frame v%d, max frame %d B)",
             CABLE_FRAME_VERSION, CABLE_MAX_FRAME);
    return true;
}

// `lock_wait`: how long to wait for another sender to finish; `write_wait`: how long the FIFO may stay full.
// The minute's longest send, from asking for the TX lock to the write done or given up (#5478).
static meter_t s_send;

uint32_t cable_link_send_max_take(void) { return meter_take(&s_send); }

static bool send_waiting(uint8_t type, const uint8_t *payload, size_t payload_len, TickType_t lock_wait, TickType_t write_wait)
{
    if (!s_running) return false;

    const int64_t asked = esp_timer_get_time();
    if (xSemaphoreTake(s_tx_lock, lock_wait) != pdTRUE) {   // busy: only the no-wait caller gives up here
        meter_note(&s_send, esp_timer_get_time() - asked);
        return false;
    }
    const bool ok = send_locked(type, payload, payload_len, write_wait);
    const bool too_big = payload_len > CABLE_MAX_PAYLOAD;
    xSemaphoreGive(s_tx_lock);
    meter_note(&s_send, esp_timer_get_time() - asked);

    if (ok) return true;
    if (too_big) {
        // A bug on this side, and one the far end could only ever report back as noise, so it has to be
        // caught and named here.
        ESP_LOGE(TAG, "refusing to send %u-byte payload (max %d)", (unsigned)payload_len, CABLE_MAX_PAYLOAD);
        return false;
    }
    // DEBUG, not WARN. "Nobody is draining the port" is this device's resting state, not a fault: it is
    // unplugged, or plugged into a machine with no daemon. At WARN the log would be a wall of identical
    // lines whenever nothing is wrong, which is how a log stops being read at all.
    ESP_LOGD(TAG, "short write (host not reading)");
    return false;
}

// On the reader every send is queued (#5472): it must get back to reading.
static bool on_reader(void) { return s_reader && xTaskGetCurrentTaskHandle() == s_reader; }

bool cable_link_send(uint8_t type, const uint8_t *payload, size_t payload_len)
{
    if (s_running && on_reader()) return tx_enqueue(type, payload, payload_len, false);
    return send_waiting(type, payload, payload_len, portMAX_DELAY, pdMS_TO_TICKS(WRITE_WAIT_MS));
}

bool cable_link_send_update(uint8_t type, const uint8_t *payload, size_t payload_len)
{
    if (s_running && on_reader()) return tx_enqueue(type, payload, payload_len, true);
    return send_waiting(type, payload, payload_len, portMAX_DELAY, pdMS_TO_TICKS(WRITE_WAIT_MS));
}

bool cable_link_send_nowait(uint8_t type, const uint8_t *payload, size_t payload_len)
{
    if (s_running && on_reader()) return tx_enqueue(type, payload, payload_len, true);
    // No wait for the lock, but a short one for the write: a zero write wait can put half a frame on the
    // wire, and the far end's resync then costs the next, whole frame too. 10 ms drains a frame to a host
    // that is reading and still bounds the caller when it is not.
    return send_waiting(type, payload, payload_len, 0, pdMS_TO_TICKS(10));
}

bool cable_link_host_present(void)
{
    // Guarded on s_running because the driver call is undefined before install, and "no driver" is
    // indistinguishable from "no host" to everything above: both mean nothing can be said on this port.
    return s_running && usb_serial_jtag_is_connected();
}

void cable_link_replug(void)
{
    if (!s_running) return;
    // D+ without its pull-up is no device on the bus; the pull-downs stay off and leave the lines to the host's own.
    const usb_serial_jtag_pull_override_vals_t off = { .dp_pu = false, .dm_pu = false, .dp_pd = false, .dm_pd = false };
    usb_serial_jtag_ll_phy_enable_pull_override(&off);
    vTaskDelay(pdMS_TO_TICKS(REPLUG_LOW_MS));
    usb_serial_jtag_ll_phy_disable_pull_override();
}

bool cable_link_rx_pending(void)
{
    return s_decoder.len != 0;   // the reader's own state, read on the reader (the tick)
}

void cable_link_counters(uint32_t *corrupt_frames, uint32_t *discarded_bytes)
{
    if (corrupt_frames) *corrupt_frames = s_decoder.corrupt_frames;
    if (discarded_bytes) *discarded_bytes = s_decoder.discarded_bytes;
}

cable_link_stats_t cable_link_stats(void)
{
    // The decoder's two counters are plain words that only the reader writes; a 32-bit read is not torn.
    uint32_t isr_rx = 0, ring_drop = 0;
    usb_serial_jtag_rx_stats(&isr_rx, &ring_drop);
    return (cable_link_stats_t){
        .isr_rx = isr_rx,
        .ring_drop = ring_drop,
        .rx_bytes = atomic_load_explicit(&s_rx_bytes, memory_order_relaxed),
        .frames_ok = atomic_load_explicit(&s_frames_ok, memory_order_relaxed),
        .corrupt_frames = s_decoder.corrupt_frames,
        .discarded_bytes = s_decoder.discarded_bytes,
        .dropped_logs = atomic_load_explicit(&s_dropped_logs, memory_order_relaxed),
        .expired = atomic_load_explicit(&s_expired, memory_order_relaxed),
        .expired_late = atomic_load_explicit(&s_expired_late, memory_order_relaxed),
        .tx_shed = atomic_load_explicit(&s_tx_shed, memory_order_relaxed),
        .tx_dropped = atomic_load_explicit(&s_tx_dropped, memory_order_relaxed),
        .away_max_ms = atomic_load_explicit(&s_away_max_ms, memory_order_relaxed),
    };
}

void cable_link_reset_decoder(void)
{
    cable_decoder_reset(&s_decoder);
}
