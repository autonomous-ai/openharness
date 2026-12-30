// Host test for cable_link.c's reader: the partial-frame timeout, the counters, and the queue every task's sends go
// through (#5472, #5475), the voice sender's own path and the send times. The source is included so its static reader_step() and queue can be driven with a fake clock and a recording
// frame callback; the USB driver and FreeRTOS are stubs.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

#include "cable/cable_link.c"

static int64_t now_us = 1000000;
int64_t esp_timer_get_time(void) { return now_us; }
esp_err_t usb_serial_jtag_driver_install(usb_serial_jtag_driver_config_t *cfg) { (void)cfg; return ESP_OK; }
esp_err_t usb_serial_jtag_driver_uninstall(void) { return ESP_OK; }
// Bytes already in the driver's ring come back at once; with none, the read waits out its timeout on the clock.
static const uint8_t *ring;
static size_t ring_len;
int usb_serial_jtag_read_bytes(void *b, uint32_t n, TickType_t t)
{
    if (!ring_len) { now_us += (int64_t)t * 1000; return 0; }
    const size_t k = ring_len < n ? ring_len : n;
    memcpy(b, ring, k);
    ring += k;
    ring_len -= k;
    return (int)k;
}

// The wire: each frame written, and how long the host takes to drain one (a recording holding the port, a host not
// reading). The time passes on the clock of whichever task wrote.
static int written;
static uint8_t written_type[32];
static char written_text[32][64];
static int64_t write_stall_us;
int usb_serial_jtag_write_bytes(const void *s, size_t n, TickType_t t)
{
    (void)t;
    now_us += write_stall_us;
    const uint8_t *f = s;
    if (written < 32 && n >= 8) {
        written_type[written] = f[3];
        size_t len = n - 8 < 63 ? n - 8 : 63;
        memcpy(written_text[written], f + 6, len);
        written_text[written][len] = 0;
    }
    written++;
    return (int)n;
}
bool usb_serial_jtag_is_connected(void) { return true; }
static uint32_t stub_isr = 7, stub_drop = 2;
void usb_serial_jtag_rx_stats(uint32_t *a, uint32_t *b) { *a = stub_isr; *b = stub_drop; }
vprintf_like_t esp_log_set_vprintf(vprintf_like_t f) { return f; }
int xPortInIsrContext(void) { return 0; }

// Which task is running: the reader, its sender, or another (the touch, render and voice tasks).
struct host_task { int unused; };
static struct host_task reader_handle, tx_handle, other_handle, touch_handle, render_handle, voice_handle;
static TaskHandle_t current = &other_handle;
TaskHandle_t xTaskGetCurrentTaskHandle(void) { return current; }
TaskHandle_t xSemaphoreGetMutexHolder(SemaphoreHandle_t m) { (void)m; return NULL; }
void vSemaphoreDelete(SemaphoreHandle_t m) { (void)m; }
void last_words_add(const char *l, size_t n) { (void)l; (void)n; }
struct host_mutex { int unused; };
static struct host_mutex tx_mutex, queue_mutex, a_binary;
static TaskHandle_t tx_holder, queue_holder;
SemaphoreHandle_t xSemaphoreCreateMutex(void) { return &tx_mutex; }
// The room semaphore as FreeRTOS keeps it: each give adds one up to its max (a binary one holds one), each take takes one.
static unsigned room_count, room_max;
SemaphoreHandle_t xSemaphoreCreateBinary(void) { room_max = 1; return &a_binary; }
SemaphoreHandle_t xSemaphoreCreateCounting(unsigned max, unsigned initial) { room_max = max; room_count = initial; return &a_binary; }
// Room for an awaited reply: none comes unless a test drains the queue meanwhile (`while_waiting`, run as the waiter
// sleeps); with no give by then, the wait passes its time on the clock.
static int room_waits;
static void (*while_waiting)(void);
static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)
// The port held by another task (the sender mid-write) for longer than anyone waits: a wait passes on the clock and fails.
static bool tx_busy;
BaseType_t xSemaphoreTake(SemaphoreHandle_t m, TickType_t w)
{
    if (m == &tx_mutex && tx_busy) { now_us += (int64_t)w * 1000; return pdFALSE; }
    if (m == &tx_mutex) { CHECK(!tx_holder && !queue_holder); tx_holder = current; return pdTRUE; }   // one order
    if (m == &queue_mutex) { CHECK(!queue_holder); queue_holder = current; return pdTRUE; }
    CHECK(!queue_holder);   // never wait for room holding the queue
    if (room_count) { room_count--; return pdTRUE; }
    room_waits++;
    if (while_waiting) { void (*during)(void) = while_waiting; while_waiting = NULL; during(); }
    if (room_count) { room_count--; return pdTRUE; }
    now_us += (int64_t)w * 1000;
    return pdFALSE;
}
BaseType_t xSemaphoreGive(SemaphoreHandle_t m)
{
    if (m == &tx_mutex) { CHECK(tx_holder == current); tx_holder = NULL; }
    if (m == &queue_mutex) { CHECK(queue_holder == current); queue_holder = NULL; }
    if (m == &a_binary && room_count < room_max) room_count++;   // a give past the max is lost, as FreeRTOS loses it
    return pdTRUE;
}
static int tx_wakes;
BaseType_t xTaskNotifyGive(TaskHandle_t t) { if (t == &tx_handle) tx_wakes++; return pdPASS; }
uint32_t ulTaskNotifyTake(BaseType_t clear, TickType_t wait) { (void)clear; (void)wait; return 1; }
BaseType_t xTaskCreate(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o) { (void)f; (void)n; (void)s; (void)a; (void)p; (void)o; return pdPASS; }
const char *esp_err_to_name(esp_err_t e) { (void)e; return "err"; }
void usb_serial_jtag_vfs_use_driver(void) {}
void usb_serial_jtag_vfs_use_nonblocking(void) {}
// The P4 v3 PHY's CONF0 bits, as the LL writes them: D+'s pull-up is on at reset; the override only switches who
// drives the pulls, and turning it off leaves the bits as last written (#5655).
static struct { bool dp_pullup, dp_pulldown, dm_pullup, dm_pulldown, override; } conf0 = { .dp_pullup = true };
static bool replug_went_low;
void usb_serial_jtag_ll_phy_enable_pull_override(const usb_serial_jtag_pull_override_vals_t *v)
{
    conf0.dp_pullup = v->dp_pu; conf0.dp_pulldown = v->dp_pd; conf0.dm_pullup = v->dm_pu; conf0.dm_pulldown = v->dm_pd;
    conf0.override = true;
    if (!v->dp_pu) replug_went_low = true;
}
void usb_serial_jtag_ll_phy_disable_pull_override(void) { conf0.override = false; }
void vTaskDelay(TickType_t t) { (void)t; }
void vTaskDelete(TaskHandle_t t) { (void)t; }

static int got;
static uint8_t got_type[8];
static void on_frame(uint8_t version, uint8_t type, const uint8_t *p, size_t n, void *ctx)
{
    (void)version; (void)p; (void)n; (void)ctx;
    if (got < 8) got_type[got] = type;
    got++;
}

// A frame of `n` payload bytes of 'x' into `out`; returns its length.
static size_t frame(uint8_t *out, size_t n)
{
    uint8_t payload[400];
    memset(payload, 'x', n);
    return (size_t)cable_frame_encode(CABLE_TYPE_JSON, payload, n, out, 1024);
}

// A read that waited `ms` for bytes, then brought `n` of them (none: it timed out).
static void read_after(int ms, const uint8_t *chunk, int n)
{
    now_us += (int64_t)ms * 1000;
    reader_step(chunk, n, (int64_t)ms * 1000);
}

static bool send_text(const char *text) { return cable_link_send(CABLE_TYPE_JSON, (const uint8_t *)text, strlen(text)); }
static bool update_text(const char *text) { return cable_link_send_update(CABLE_TYPE_JSON, (const uint8_t *)text, strlen(text)); }
// What the sender task puts on the wire, as it would: each queued reply in turn, on its own clock.
static void drain(void)
{
    TaskHandle_t was = current;
    current = &tx_handle;
    while (tx_send_one()) {}
    current = was;
}
static void drain_one(void)
{
    TaskHandle_t was = current;
    current = &tx_handle;
    CHECK(tx_send_one());
    current = was;
}

static void reader_timeout(void)
{
    uint8_t a[1024], b[1024];
    const size_t la = frame(a, 100), lb = frame(b, 20);

    // Whole frames pass straight through.
    read_after(0, a, (int)la);
    CHECK(got == 1 && s_decoder.len == 0 && !cable_link_rx_pending());

    // The tail of a frame is lost (a dropped USB packet) and nothing follows: after 300 ms of reads with no bytes the
    // partial is dropped, counted corrupt, and the next frame decodes at once. Before: it sat there for 15 s.
    read_after(0, a, 64);
    CHECK(s_decoder.len == 64 && cable_link_rx_pending());          // the self re-plug waits on this
    read_after(100, NULL, 0);
    read_after(100, NULL, 0);
    read_after(99, NULL, 0);
    CHECK(s_decoder.len == 64 && s_decoder.corrupt_frames == 0 && cable_link_rx_pending());   // not yet
    read_after(2, NULL, 0);
    CHECK(s_decoder.len == 0 && s_decoder.corrupt_frames == 1 && !cable_link_rx_pending());
    read_after(0, b, (int)lb);
    CHECK(got == 2);

    // The same loss, but the next frame arrives after a 400 ms wait in the same read: the stale partial goes first.
    read_after(0, a, 64);
    read_after(400, b, (int)lb);
    CHECK(got == 3 && s_decoder.corrupt_frames == 2 && s_decoder.len == 0);
    // Both drops are counted as expiries; this one came as a read brought bytes, so it is the late kind (#5191).
    CHECK(cable_link_stats().expired == 2 && cable_link_stats().expired_late == 1);

    // A whole frame sitting behind the lost tail is salvaged by the resync instead of being thrown away with it.
    uint8_t mix[1024];
    memcpy(mix, a, 30);                       // 30 bytes of a 100 B frame, then a complete 20 B frame behind a gap
    memcpy(mix + 30, b, lb);
    read_after(0, mix, (int)(30 + lb));       // the decoder wants 114 B for the first header: waits
    CHECK(got == 3 && s_decoder.len == 30 + lb);
    read_after(301, NULL, 0);
    CHECK(got == 4 && s_decoder.len == 0 && s_decoder.corrupt_frames == 3);

    // A partial frame keeps its whole window from the last byte it received: the rest arriving inside it completes it.
    uint8_t two[1024];
    memcpy(two, b, lb);
    memcpy(two + lb, a, 50);                  // a whole frame, then half of another
    read_after(0, two, (int)(lb + 50));
    CHECK(got == 5 && s_decoder.len == 50);
    read_after(250, NULL, 0);
    CHECK(s_decoder.len == 50);               // 250 ms of waiting for bytes: still waiting
    read_after(0, a + 50, (int)(la - 50));    // the rest arrives in time
    CHECK(got == 6 && s_decoder.len == 0 && s_decoder.corrupt_frames == 3);

    // A lone trailing magic byte is not a partial frame: dropped quietly, not counted.
    uint8_t lone = CABLE_MAGIC_0;
    read_after(0, &lone, 1);
    read_after(400, NULL, 0);
    CHECK(s_decoder.len == 0 && s_decoder.corrupt_frames == 3);

    // A frame longer than one read (a 295 B welcome over 256 B reads) is pending between the two reads, done after.
    uint8_t w[1024];
    const size_t lw = frame(w, 295 - 8);
    CHECK(lw == 295 && lw > READ_CHUNK);
    read_after(0, w, READ_CHUNK);
    CHECK(got == 6 && cable_link_rx_pending());
    read_after(0, w + READ_CHUNK, (int)(lw - READ_CHUNK));
    CHECK(got == 7 && !cable_link_rx_pending());

    // #5472: the reader away from reading (its callbacks, its tick, a send) is no idle time. The tail of a frame that
    // came in while it was away is in the ring, and the next read brings it at once: the frame is whole, not expired.
    read_after(0, a, 64);
    now_us += 400 * 1000;                     // away: a flash erase, a tick's work
    read_after(0, a + 64, (int)(la - 64));
    CHECK(got == 8 && s_decoder.len == 0 && s_decoder.corrupt_frames == 3);
    CHECK(cable_link_stats().expired == 3 && cable_link_stats().expired_late == 1);

    // The driver's counters ride the stats.
    cable_link_stats_t st = cable_link_stats();
    CHECK(st.isr_rx == 7 && st.ring_drop == 2 && st.frames_ok == 8);
    CHECK(st.corrupt_frames == 3 && st.rx_bytes > 0);
    CHECK(st.expired == 3 && st.expired_late == 1);   // a lone magic byte is no expiry
}

// #5472: a reply sent on the reader goes to the queue, and the reader goes back to reading at once, however long the
// port takes: a recording holds it up to 100 ms a chunk, and a host not reading fills it. The sender task writes it.
static void reader_never_waits_on_a_send(void)
{
    uint8_t a[1024];
    const size_t la = frame(a, 100);
    written = 0;
    write_stall_us = 400 * 1000;
    current = &reader_handle;
    read_after(0, a, 64);                      // half a frame in
    const int64_t before = now_us;
    CHECK(send_text("{\"t\":\"pong\"}"));      // the tick answers a ping: queued, not written
    CHECK(now_us == before && written == 0 && tx_wakes > 0);
    read_after(0, a + 64, (int)(la - 64));     // the tail, there all along
    CHECK(s_decoder.len == 0 && s_decoder.corrupt_frames == 3 && cable_link_stats().expired == 3);
    drain();                                    // the sender writes it, on its own time
    CHECK(written == 1 && !strcmp(written_text[0], "{\"t\":\"pong\"}"));
    write_stall_us = 0;
    current = &other_handle;
}

static bool nowait_text(const char *text) { return cable_link_send_nowait(CABLE_TYPE_JSON, (const uint8_t *)text, strlen(text)); }

// #5475: the touch and render tasks never wait on the port either. Their sends go to the same queue, at once, however
// long the port takes; the sender writes them in each task's order.
static void other_tasks_never_wait_on_a_send(void)
{
    current = &touch_handle;
    cable_link_sender(CABLE_SENDER_TOUCH);
    current = &render_handle;
    cable_link_sender(CABLE_SENDER_RENDER);
    written = 0;
    write_stall_us = 400 * 1000;                        // the host is not reading: each write takes 400 ms
    const int64_t before = now_us;
    current = &touch_handle;
    CHECK(send_text("{\"t\":\"agent.open\"}"));          // a tap
    CHECK(nowait_text("{\"t\":\"scroll\",\"dy\":-5}")); // a drag's two moves, the same: both go, neither stands for the other
    CHECK(nowait_text("{\"t\":\"scroll\",\"dy\":-5}"));
    current = &render_handle;
    CHECK(nowait_text("{\"t\":\"player.library.get\"}"));
    CHECK(update_text("{\"t\":\"needs.text\"}"));       // a card's whole text: a re-ask, the update kind
    CHECK(send_text("{\"t\":\"needs.ignore\"}"));       // the tick's ✕ effect: an action
    CHECK(now_us == before && written == 0);           // not one of them waited
    // The host reads again: the sender writes them all, in order.
    write_stall_us = 0;
    drain();
    CHECK(written == 6 && !strcmp(written_text[0], "{\"t\":\"agent.open\"}") &&
          !strcmp(written_text[2], "{\"t\":\"scroll\",\"dy\":-5}") && !strcmp(written_text[4], "{\"t\":\"needs.text\"}") &&
          !strcmp(written_text[5], "{\"t\":\"needs.ignore\"}"));
    current = &other_handle;
}

// A full queue: a droppable send (a scroll echo, the library request) is dropped and counted at once; a person's action
// waits TX_ACTION_ROOM_WAIT_MS for room, never longer, then fails so the screen can say it did not go.
static void full_queue_from_other_tasks(void)
{
    current = &touch_handle;
    written = 0;
    for (int i = 0; i < TX_QUEUE_SLOTS; i++) CHECK(send_text("{\"t\":\"needs.ignore\"}"));
    const uint32_t shed = cable_link_stats().tx_shed, dropped = cable_link_stats().tx_dropped;
    int64_t before = now_us;
    CHECK(!nowait_text("{\"t\":\"scroll\",\"dy\":3}"));
    current = &render_handle;
    CHECK(!nowait_text("{\"t\":\"player.library.get\"}"));
    // A card's whole text asked and a read receipt: re-asks, dropped at once, counted, never a wait.
    CHECK(!update_text("{\"t\":\"needs.text\"}") && !update_text("{\"t\":\"notif.read\"}"));
    CHECK(now_us == before && cable_link_stats().tx_shed == shed + 4 && cable_link_stats().tx_dropped == dropped);
    const int waits = room_waits;
    before = now_us;
    current = &touch_handle;
    CHECK(!send_text("{\"t\":\"app.pick\"}"));
    CHECK(now_us - before == TX_ACTION_ROOM_WAIT_MS * 1000 && room_waits > waits);
    CHECK(cable_link_stats().tx_dropped == dropped + 1);
    // Room comes while it waits (the sender wrote one): it goes in.
    while_waiting = drain_one;
    CHECK(send_text("{\"t\":\"app.pick\"}"));
    drain();
    CHECK(written == TX_QUEUE_SLOTS + 1 && !strcmp(written_text[TX_QUEUE_SLOTS], "{\"t\":\"app.pick\"}"));
    current = &other_handle;
}

// Two tasks wait for room in a full queue, and the sender frees two slots before either runs: each wakes, neither sleeps
// out its wait while room is there (review of #5475: a binary semaphore keeps one of two gives).
static void other_waiter_takes_its_room(void)
{
    TaskHandle_t was = current;
    drain_one();
    drain_one();
    current = &touch_handle;   // the first waiter, woken by the first give
    CHECK(room_count > 0);
    room_count--;
    CHECK(send_text("{\"t\":\"agent.open\"}"));
    current = was;
}
static void second_waiter_wakes_for_room(void)
{
    current = &touch_handle;
    written = 0;
    drain();
    room_count = 0;   // no give left from before: both wait
    for (int i = 0; i < TX_QUEUE_SLOTS; i++) CHECK(send_text("{\"t\":\"settings.state\"}"));
    current = &render_handle;
    while_waiting = other_waiter_takes_its_room;
    const int64_t before = now_us;
    CHECK(send_text("{\"t\":\"needs.ignore\"}"));
    CHECK(now_us == before);
    drain();
    CHECK(written == TX_QUEUE_SLOTS + 2);
    current = &other_handle;
}

// The voice sender keeps its own path: its voice.begin, PCM and voice.end go out in its order, written by itself, and
// a port held past VOICE_LOCK_WAIT_MS fails the send (the recorder aborts the clip), never a wait without end.
static void voice_keeps_its_own_path(void)
{
    current = &voice_handle;
    written = 0;
    const uint8_t pcm[1024] = {0};
    CHECK(cable_link_send_voice(CABLE_TYPE_JSON, (const uint8_t *)"{\"t\":\"voice.begin\"}", 19));
    CHECK(cable_link_send_voice(CABLE_TYPE_PCM, pcm, sizeof pcm));
    CHECK(cable_link_send_voice(CABLE_TYPE_JSON, (const uint8_t *)"{\"t\":\"voice.end\"}", 17));
    CHECK(written == 3 && written_type[1] == CABLE_TYPE_PCM && !strcmp(written_text[2], "{\"t\":\"voice.end\"}"));
    tx_busy = true;
    const int64_t before = now_us;
    CHECK(!cable_link_send_voice(CABLE_TYPE_PCM, pcm, sizeof pcm));
    CHECK(now_us - before == VOICE_LOCK_WAIT_MS * 1000);
    tx_busy = false;
    current = &other_handle;
}

// #5475's measure: the longest time a send call took per sending task since the last look, then zero.
static void send_times_measured(void)
{
    uint32_t max_us[CABLE_SENDERS];
    cable_link_sender_max_take(max_us);   // a fresh period
    write_stall_us = 50 * 1000;
    current = &touch_handle;
    CHECK(send_text("{\"t\":\"agent.open\"}"));          // queued: no time
    current = &voice_handle;
    CHECK(cable_link_send_voice(CABLE_TYPE_PCM, (const uint8_t *)"ab", 2));   // written: 50 ms
    drain();                                             // the sender's write: 50 ms
    current = &render_handle;
    for (int i = 0; i < TX_QUEUE_SLOTS; i++) CHECK(send_text("{\"t\":\"needs.ignore\"}"));
    CHECK(!send_text("{\"t\":\"needs.ignore\"}"));      // an action, waited for room: 200 ms
    write_stall_us = 0;
    drain();
    cable_link_sender_max_take(max_us);
    CHECK(max_us[CABLE_SENDER_TOUCH] == 0 && max_us[CABLE_SENDER_VOICE] == 50000 && max_us[CABLE_SENDER_TX] == 50000);
    CHECK(max_us[CABLE_SENDER_RENDER] == TX_ACTION_ROOM_WAIT_MS * 1000 && max_us[CABLE_SENDER_BUTTON] == 0);
    cable_link_sender_max_take(max_us);
    for (int i = 0; i < CABLE_SENDERS; i++) CHECK(max_us[i] == 0);
    current = &other_handle;
}

// The queue keeps the reader's order, sheds the oldest update first when full, and never sheds a reply the daemon
// awaits: one with no room waits for it at most TX_ACTION_ROOM_WAIT_MS, then is dropped and counted.
static void queue_bounds(void)
{
    current = &reader_handle;
    written = 0;
    char text[64];

    // Order kept.
    CHECK(send_text("{\"t\":\"a\"}") && update_text("{\"t\":\"b\"}") && send_text("{\"t\":\"c\"}"));
    drain();
    CHECK(written == 3 && !strcmp(written_text[0], "{\"t\":\"a\"}") && !strcmp(written_text[1], "{\"t\":\"b\"}")
          && !strcmp(written_text[2], "{\"t\":\"c\"}"));

    // A burst of the same re-ask (agent.updated after agent.updated) queues it once: the one waiting answers them all.
    written = 0;
    for (int i = 0; i < 20; i++) CHECK(update_text("{\"t\":\"agents.list\"}"));
    CHECK(send_text("{\"t\":\"pong\"}") && update_text("{\"t\":\"agents.list\"}"));
    drain();
    CHECK(written == 2 && cable_link_stats().tx_shed == 0);

    // Updates fill their share; the next one sheds the oldest, never an awaited reply.
    written = 0;
    const uint32_t shed = cable_link_stats().tx_shed;
    CHECK(send_text("{\"t\":\"pong\"}"));
    for (int i = 0; i < TX_UPDATE_SLOTS; i++) {
        snprintf(text, sizeof(text), "{\"t\":\"u%d\"}", i);
        CHECK(update_text(text));
    }
    CHECK(cable_link_stats().tx_shed == shed + 1);          // u0 went to make room: the pong took a slot
    drain();
    CHECK(written == TX_UPDATE_SLOTS && !strcmp(written_text[0], "{\"t\":\"pong\"}") && !strcmp(written_text[1], "{\"t\":\"u1\"}"));

    // Awaited replies take the room updates may not: past the updates' share, up to the whole queue.
    written = 0;
    for (int i = 0; i < TX_UPDATE_SLOTS; i++) {
        snprintf(text, sizeof(text), "{\"t\":\"u%d\"}", i);
        CHECK(update_text(text));
    }
    for (int i = TX_UPDATE_SLOTS; i < TX_QUEUE_SLOTS; i++) CHECK(send_text("{\"t\":\"settings.state\"}"));
    CHECK(room_waits == 0);
    // Full: the next awaited reply sheds the oldest update instead.
    CHECK(send_text("{\"t\":\"fw.progress\"}"));
    CHECK(room_waits == 0 && cable_link_stats().tx_shed == shed + 2);
    drain();
    CHECK(written == TX_QUEUE_SLOTS && !strcmp(written_text[TX_QUEUE_SLOTS - 1], "{\"t\":\"fw.progress\"}"));

    // All awaited and full: the next waits for room. Room comes (the sender wrote one): it goes in.
    written = 0;
    for (int i = 0; i < TX_QUEUE_SLOTS; i++) CHECK(send_text("{\"t\":\"settings.state\"}"));
    while_waiting = drain_one;
    CHECK(send_text("{\"t\":\"pong\"}"));
    CHECK(room_waits == 1 && cable_link_stats().tx_dropped == 0);
    // No room in TX_ACTION_ROOM_WAIT_MS: dropped, counted, and the reader was away no longer than that.
    const int64_t before = now_us;
    CHECK(!send_text("{\"t\":\"pong\"}"));
    CHECK(cable_link_stats().tx_dropped == 1 && now_us - before <= TX_ACTION_ROOM_WAIT_MS * 1000);
    // An update into a queue of awaited replies is shed itself: nothing older to shed.
    CHECK(!update_text("{\"t\":\"agents.list\"}"));
    CHECK(cable_link_stats().tx_shed == shed + 3);
    drain();
    CHECK(written == 1 + TX_QUEUE_SLOTS);

    // A payload over the whole queue is a bug on this side: refused, never queued.
    static uint8_t big[TX_QUEUE_BYTES + 1];
    memset(big, 'x', sizeof(big));
    CHECK(!cable_link_send(CABLE_TYPE_JSON, big, sizeof(big)));
    current = &other_handle;
}

// An update that cannot fit even after every queued update is shed sheds nothing else (review of #5472): the queue
// holds more awaited replies than the updates' share, so shedding the old refresh would lose both.
static void update_that_cannot_fit(void)
{
    current = &reader_handle;
    written = 0;
    const uint32_t shed = cable_link_stats().tx_shed;
    CHECK(update_text("{\"t\":\"swarms.list\"}"));
    for (int i = 0; i < TX_UPDATE_SLOTS; i++) CHECK(send_text("{\"t\":\"settings.state\"}"));
    CHECK(!update_text("{\"t\":\"agents.list\"}"));
    CHECK(cable_link_stats().tx_shed == shed + 1);            // the new one only
    drain();
    CHECK(written == TX_UPDATE_SLOTS + 1 && !strcmp(written_text[0], "{\"t\":\"swarms.list\"}"));
    // The same for an awaited reply too big for the room the updates hold: they stay, it waits and is dropped.
    static char big[TX_QUEUE_BYTES - 64];
    memset(big, ' ', sizeof(big));
    big[0] = '{'; big[sizeof(big) - 1] = '}';
    CHECK(send_text("{\"t\":\"settings.state\"}") && update_text("{\"t\":\"swarms.list\"}"));
    CHECK(cable_link_send(CABLE_TYPE_JSON, (const uint8_t *)big, sizeof(big)));   // fits beside them: no shedding
    const uint32_t dropped = cable_link_stats().tx_dropped;
    CHECK(!cable_link_send(CABLE_TYPE_JSON, (const uint8_t *)big, sizeof(big)));
    CHECK(cable_link_stats().tx_shed == shed + 1 && cable_link_stats().tx_dropped == dropped + 1);
    written = 0;
    drain();
    CHECK(written == 3 && !strcmp(written_text[1], "{\"t\":\"swarms.list\"}"));
    current = &other_handle;
}

// The reader's loop as it runs: away 400 ms in its tick (a stalled send, a flash erase) while the tail of a frame lands
// in the ring. The next read brings it at once and the frame is whole: the loop counts only the reads' own waits.
static int64_t tick_away_us;
static void slow_tick(void *ctx) { (void)ctx; now_us += tick_away_us; tick_away_us = 0; }
static void reader_loop_away(void)
{
    current = &reader_handle;
    s_tick = slow_tick;
    uint8_t a[1024], chunk[READ_CHUNK];
    const size_t la = frame(a, 100);
    const int before = got;
    const uint32_t expired = cable_link_stats().expired;
    ring = a; ring_len = 64;
    tick_away_us = 400 * 1000;
    reader_turn(chunk);                       // half a frame, then the tick is away 400 ms
    ring = a + 64; ring_len = la - 64;        // the tail landed meanwhile
    reader_turn(chunk);
    CHECK(got == before + 1 && s_decoder.len == 0 && cable_link_stats().expired == expired);
    // With nothing in the ring, each read waits 100 ms: the partial expires on the third empty one, not before.
    ring = a; ring_len = 64;
    reader_turn(chunk);
    reader_turn(chunk); reader_turn(chunk);
    CHECK(s_decoder.len == 64);
    reader_turn(chunk);
    CHECK(s_decoder.len == 0 && cable_link_stats().expired == expired + 1);
    s_tick = NULL;
    current = &other_handle;
}

// The reader's longest time away from reading, per minute: the measure #5472 asks for.
static void away_measure(void)
{
    current = &reader_handle;
    s_away_window_us = now_us;   // a fresh window: the loop test above was away 400 ms
    s_away_max_us = 0;
    reader_read_done();
    now_us += 120 * 1000;                     // 120 ms of callbacks and tick
    reader_read_starts();
    reader_read_done();
    now_us += 30 * 1000;
    reader_read_starts();
    now_us += 60 * 1000 * 1000;               // a minute on
    reader_read_done();
    reader_read_starts();
    CHECK(cable_link_stats().away_max_ms == 120);
    current = &other_handle;
}

// The self re-plug drops D+ for a moment and then leaves the PHY as it found it: D+'s pull-up on, nothing pulled down,
// the override off. A pull-up left off is a Pro gone from the bus until a power-on, since a restart keeps CONF0
// (#5655: the hub reset, the re-plug, then "Check the USB cable." all night).
static void replug_restores_the_pullup(void)
{
    replug_went_low = false;
    cable_link_replug();
    CHECK(replug_went_low);
    CHECK(conf0.dp_pullup && !conf0.dp_pulldown && !conf0.dm_pullup && !conf0.dm_pulldown && !conf0.override);
}

// ---- a line from before the driver, straight into the block ----
static uint8_t fifo[256];
static size_t fifo_len, fifo_room;
static int fifo_flushes;
uint32_t host_reg_read(uint32_t addr)
{
    CHECK(addr == USB_DEVICE_EP1_CONF_REG);   // never EP1: a read takes a byte of what waits there
    now_us += 1;
    return fifo_len < fifo_room ? USB_SERIAL_JTAG_SERIAL_IN_EP_DATA_FREE : 0;
}
void host_reg_write(uint32_t addr, uint32_t value)
{
    CHECK(addr == USB_DEVICE_EP1_REG && fifo_len < fifo_room && value <= 0xFF);
    fifo[fifo_len++] = (uint8_t)value;
}
void usb_serial_jtag_ll_txfifo_flush(void) { fifo_flushes++; }
static char early_line[96];
static void early_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t n, void *ctx)
{
    (void)version; (void)ctx;
    CHECK(type == CABLE_TYPE_LOG && n < sizeof early_line);
    memcpy(early_line, payload, n);
    early_line[n] = 0;
}
static void line_before_the_driver(void)
{
    static cable_decoder_t d;
    cable_decoder_init(&d);
    fifo_room = sizeof fifo;
    cable_link_log_early("start: panel next, vbus 5012 vsys 4790 at 1990 ms");
    cable_decoder_feed(&d, fifo, fifo_len, early_frame, NULL);
    CHECK(!strcmp(early_line, "start: panel next, vbus 5012 vsys 4790 at 1990 ms") && fifo_flushes == 1);   // a frame as any other
    // Nobody reads: it is lost, and the start does not wait for it.
    fifo_len = 0;
    fifo_room = 64;
    const int64_t from = now_us;
    cable_link_log_early("start: a line that is longer than what the block holds while nobody takes it");
    CHECK(fifo_len == 64 && now_us - from >= 5000 && now_us - from < 5100);
}

int main(void)
{
    line_before_the_driver();
    // The link as it starts, its room semaphore what cable_link_start makes; the queue's lock told from the port's.
    CHECK(cable_link_start(on_frame, NULL, NULL) && s_running && s_tx_room == &a_binary);
    s_tx = &tx_handle;
    s_tx_queue_lock = &queue_mutex;
    fifo_len = 0;
    cable_link_log_early("the driver has it now");
    CHECK(!fifo_len);

    reader_timeout();
    reader_never_waits_on_a_send();
    queue_bounds();
    update_that_cannot_fit();
    reader_loop_away();
    away_measure();
    other_tasks_never_wait_on_a_send();
    full_queue_from_other_tasks();
    second_waiter_wakes_for_room();
    voice_keeps_its_own_path();
    send_times_measured();
    replug_restores_the_pullup();

    // The minute's longest write to the port, from asking for the TX lock to the write done, then 0 for the next (#5478).
    // Since #5475 the writers are cable_tx (each queued frame, written as the sender drains) and the voice path.
    s_running = true;
    current = &other_handle;
    const uint8_t hello[] = "{}";
    (void)cable_link_send_max_take();   // a fresh minute: the checks above sent too
    CHECK(cable_link_send_max_take() == 0);
    write_stall_us = 40000;
    CHECK(cable_link_send(CABLE_TYPE_JSON, hello, 2));
    CHECK(cable_link_send_max_take() == 0);   // queued: nothing written yet
    drain();
    write_stall_us = 5000;
    CHECK(cable_link_send_nowait(CABLE_TYPE_JSON, hello, 2));
    drain();
    CHECK(cable_link_send_max_take() == 40000);
    CHECK(cable_link_send_max_take() == 0);
    write_stall_us = 60000;
    current = &voice_handle;
    CHECK(cable_link_send_voice(CABLE_TYPE_PCM, hello, 2));
    CHECK(cable_link_send_max_take() == 60000);
    current = &other_handle;
    write_stall_us = 0;
    s_running = false;

    printf("test_cable_link: %d checks passed\n", checks);
    return 0;
}
