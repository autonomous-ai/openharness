"""Run the real connection loops with an adversarial task-start/read schedule."""
from pathlib import Path
import os
import re
import subprocess
import tempfile

main = Path(__file__).resolve().parent / '../main'
client = (main / 'cable_client.c').read_text()
link = (main / 'cable_link.c').read_text()
screens = (main / 'ui/ui_screens.h').read_text()

def function(source, name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match.group(0) + '\n'

# Single-writer ownership is part of the contract, not a timing hope: the hello task reads the host and the session
# flag, and writes nothing the reader owns.
for owned in ('session_down(', 'link_down(', 's_last_rx_us', 's_shown', 's_host_at_us', 's_host_gone_us', 's_session ='):
    assert owned not in function(client, 'session_task'), owned
assert 'static int64_t' in client and 'static atomic_bool' in client

code = r'''
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <stdatomic.h>
#include <setjmp.h>
#include "hello_pace.h"
#define READ_CHUNK 256
#define READ_WAIT_MS 100
#define FRAME_IDLE_US INT64_C(15000000)
#define SILENCE_MS 15000
#define READER_STACK 8192
#define USJ_TX_BUF 2048
#define USJ_RX_BUF 32768
#define CABLE_FRAME_VERSION 1
#define CABLE_MAX_FRAME 8204
#define CABLE_MAX_AGENTS 4
#define CABLE_PROTO_VERSION 3
#define ESP_LOGI(...) ((void)0)
#define ESP_LOGE(...) ((void)0)
#define ESP_OK 0
#define pdPASS 1
#define pdMS_TO_TICKS(ms) (ms)
typedef int esp_err_t;
typedef void (*cable_frame_cb)(uint8_t,uint8_t,const uint8_t *,size_t,void *);
typedef void (*cable_tick_cb)(void *);
typedef struct { int tx_buffer_size,rx_buffer_size; } usb_serial_jtag_driver_config_t;
static bool connected, driver, fail_driver, fail_reader, new_task_ready, s_started;
typedef void *TaskHandle_t;
static TaskHandle_t hello_handle;
static unsigned attempts, fail_at, live, hellos, notifications;
static atomic_bool s_session, s_running;
static void *s_tx_lock, *s_agents_lock, *s_models_sem;
static int s_machines;
static int64_t now, s_last_rx_us;
static unsigned read_index, ticks, down_count, frames;
static int owner;
static jmp_buf loop_done;
static cable_frame_cb s_cb;
static cable_tick_cb s_tick;
static void *s_ctx;
typedef struct {size_t len;} decoder_t;
static decoder_t s_decoder;
typedef int cable_agent_t;
static cable_agent_t *s_agents;
static int64_t esp_timer_get_time(void) { return now; }
static void fw_update_tick(void) {}
'''
# The wordmark's hint: the production enum and wait, the session layer's state, and a fake USB host and screen.
code += re.search(r'typedef enum \{[^}]*\} ui_link_hint_t;', screens).group(0) + '\n'
code += re.search(r'^#define OPEN_APP_HINT_MS\s+\d+', client, re.M).group(0) + '\n'
code += re.search(r'^#define HOST_GONE_MS\s+\d+', client, re.M).group(0) + '\n'
code += r'''
static bool s_usb_host, usb_host = true, s_shown;
static int64_t s_alone_since_us, s_host_at_us = -1, s_host_gone_us = -1;
static ui_link_hint_t s_link_hint, hint_shown;
static unsigned hint_calls, disconnects, aborts, framing_offs, pet_forgets;
static bool usb_serial_jtag_is_connected(void) { return usb_host; }
static void ui_set_link_hint(ui_link_hint_t hint) { hint_calls++; hint_shown = hint; }
static bool s_chief;
static void chief_face_tick(void *ctx) { (void)ctx; }
static void ui_chief_unlinked(void) {}
static bool no_chief;   // there is no memory for his face
static bool ui_chief_may_name(bool session) { return !(session && no_chief); }
static bool chief_on;   // his face has the memory of the custom pets
static bool ui_custom_pets(void) { return !chief_on; }
static void ui_set_connected(bool value) { connected = value; disconnects += !value; }
// The real end of a session, on its one owner: nothing the daemon vouched for outlives it, the needs rows among them.
#define portMAX_DELAY 0
static atomic_uint s_features;
static int s_agent_count, s_agents_total;
static bool s_has_window, s_agents_machine_view, s_agents_building;
static int s_needs_list = -1;
static char s_agents_tab[48], s_machine_name[40], s_machine_id[48];
static uint32_t s_agents_generation;
static unsigned needs_forgotten;
static void xSemaphoreTake(void *lock,int wait) { (void)lock; (void)wait; }
static void xSemaphoreGive(void *lock) { (void)lock; }
static void ui_request_agent_reload(void) {}
static void cable_machines_clear(int *m) { assert(m == &s_machines); }
static void ui_machines_clear(void) { assert(owner == 1); down_count++; }
static void ui_apps_forget(void) {}
static void ui_needs_forget(void) { assert(owner == 1 && !s_session && !s_features && connected); needs_forgotten++; }
static void cable_link_set_log_framing(bool on) { assert(!on); framing_offs++; }
static void fw_update_abort(const char *why) { assert(!strcmp(why, "session down")); aborts++; }
static void pet_forget_transfer(void) { pet_forgets++; }
#undef ESP_LOGI
#define ESP_LOGI(tag,...) ((void)(0 && printf(__VA_ARGS__)))
'''
code += function(client, 'lists_forget')
code += function(client, 'link_down')
code += function(client, 'session_down')
code += '''
#undef ESP_LOGI
#define ESP_LOGI(...) ((void)0)
'''
code += function(client, 'session_tick')
code += r'''
static void on_frame(uint8_t version,uint8_t type,const uint8_t *p,size_t n,void *ctx) {
    (void)version; (void)type; (void)p; (void)n; assert(ctx == NULL && owner == 1);
    frames++; s_last_rx_us = now; s_session = true; connected = true;
}
static void cable_decoder_init(decoder_t *d) { d->len = 0; }
static void cable_decoder_reset(decoder_t *d) { d->len = 0; }
static void cable_decoder_feed(decoder_t *d,const uint8_t *p,size_t n,cable_frame_cb cb,void *ctx) {
    (void)d; assert(n == 1); cb(1,1,p,n,ctx);
}
static void counted_tick(void *ctx) { ticks++; session_tick(ctx); }
static int usb_serial_jtag_read_bytes(uint8_t *p,size_t n,int timeout) {
    assert(n == READ_CHUNK && timeout == 100 && owner == 1);
    switch (read_index++) {
    case 0: now = (INT64_C(1) << 32) - 1; p[0] = 0; return 1;
    case 1: now += 100; return 0; // 32-bit low word rolled over, still connected.
    case 2: assert(s_session); now += INT64_C(15000001); return -1;
    case 3: assert(!s_session && down_count == 1); p[0] = 0; return 1;
    default: assert(s_session && down_count == 1); longjmp(loop_done,1);
    }
}
static bool allocation(void) { return ++attempts != fail_at; }
static void *tracked_calloc(size_t n,size_t size) {
    if(!allocation())return NULL;
    void *p=calloc(n,size);assert(p);live++;return p;
}
static void tracked_free(void *p) { if(p){assert(live);live--;free(p);} }
static void *xSemaphoreCreateMutex(void) { return tracked_calloc(1,1); }
static void *xSemaphoreCreateBinary(void) { return tracked_calloc(1,1); }
static void vSemaphoreDelete(void *lock) { assert(lock);tracked_free(lock); }
static int usb_serial_jtag_driver_install(const usb_serial_jtag_driver_config_t *cfg) {
    assert(cfg->rx_buffer_size == USJ_RX_BUF);
    driver = allocation() && !fail_driver; return !driver;
}
static void usb_serial_jtag_driver_uninstall(void) { driver = false; }
static void cable_machines_init(int *m) { *m = 1; }
// The real hello task on the kernel's own delay (1 ms ticks): it wakes on the tick `ticks` after the one it called
// in, a few µs late by an amount that varies wake to wake, as on the chip. A script of host and session by time; it
// leaves by longjmp.
#define pdTRUE 1
static bool hello_run;
static jmp_buf hello_done;
static int64_t hello_at[16], woke_at[128];
static unsigned hello_sent, woke;
static uint32_t ulTaskNotifyTake(int clear, int wait) { (void)clear; (void)wait; return 1; }
static void send_hello(void) { assert(hello_run && hello_sent < 16); hello_at[hello_sent++] = now; }
static void vTaskDelay(int ticks) {
    static const int64_t late_us[] = {9, 2, 6, 1};
    assert(hello_run && woke < 128);
    now = (now / 1000 + ticks) * 1000 + late_us[woke % 4];
    woke_at[woke++] = now;
    usb_host = now >= 3100000;
    s_session = now >= 4000000;
    no_chief = now >= 6000000 && now < 7000000;
    chief_on = now >= 8000000 && now < 9000000;
    if (now > 26000000) longjmp(hello_done, 1);
}
'''
code += function(client, 'session_task')
code += r'''
static void reader_task(void *arg);
static int xTaskCreate(void (*task)(void *),const char *name,int stack,void *arg,int priority,void *handle) {
    (void)name; (void)stack; (void)arg; (void)priority;
    if(!allocation())return 0;
    if (task != reader_task) {
        assert(task == session_task && handle && !hellos);
        hello_handle=(void *)2;*(TaskHandle_t *)handle=hello_handle;hellos++;return pdPASS;
    }
    if (fail_reader) return 0;
    assert(driver && s_running && s_tick && !connected && s_last_rx_us == now);
    // A welcome can arrive on the new reader before xTaskCreate returns.
    owner = 1; s_cb(1,1,NULL,0,s_ctx); owner = 0; new_task_ready = true;
    return pdPASS;
}
static void vTaskDelete(TaskHandle_t task) { assert(task==hello_handle&&hellos);hellos--;hello_handle=NULL; }
static void xTaskNotifyGive(TaskHandle_t task) {
    assert(task==hello_handle&&hellos&&s_running&&driver&&new_task_ready);notifications++;
}
// The host has no PSRAM: the roster's PSRAM request finds none and falls back to the tracked calloc.
#define MALLOC_CAP_SPIRAM 1
#define MALLOC_CAP_8BIT 2
static void *heap_caps_calloc(size_t n,size_t size,int caps) { (void)n; (void)size; (void)caps; return NULL; }
#define calloc tracked_calloc
#define free tracked_free
'''
code += function(link, 'reader_task')
code += function(link, 'cable_link_start')
code += function(client, 'cable_client_start')
code += r'''
int main(void) {
    // Array, both metadata locks, handshake task, transmit lock, driver, reader.
    // Every startup failure must release all resources and allow a clean retry.
    for(unsigned failure=1;failure<=7;failure++) {
        attempts=0;fail_at=failure;
        assert(!cable_client_start());
        assert(!s_agents&&!s_agents_lock&&!s_models_sem&&!s_tx_lock&&!s_started);
        assert(!s_running&&!driver&&!hellos&&!live&&!notifications);
    }
    attempts=fail_at=0;
    now = 91; assert(cable_client_start());
    assert(new_task_ready && s_running && connected && s_session && notifications==1);
    unsigned calls=attempts;assert(cable_client_start());assert(calls==attempts&&notifications==1);
    s_tick = counted_tick; owner = 1;
    if (!setjmp(loop_done)) reader_task(NULL);
    assert(ticks == 4 && frames == 3 && down_count == 1 && needs_forgotten == 1);
    // The wordmark's hint: one call per change, never one per tick.
    int64_t t = INT64_C(100000000);
    s_session = false; hint_calls = 0; usb_host = false;
    now = t; session_tick(NULL); assert(hint_shown == UI_LINK_HINT_NO_COMPUTER && hint_calls == 1);
    now = t += 100000; session_tick(NULL); assert(hint_calls == 1);
    // The host is back but no daemon has spoken: the wordmark alone for 5 s, then "open the app".
    usb_host = true; now = t += 100000; session_tick(NULL); assert(hint_shown == UI_LINK_HINT_NONE && hint_calls == 2);
    now = t + 4900000; session_tick(NULL); assert(hint_shown == UI_LINK_HINT_NONE && hint_calls == 2);
    now = t + 5000000; session_tick(NULL); assert(hint_shown == UI_LINK_HINT_OPEN_APP && hint_calls == 3);
    now = t + 5100000; session_tick(NULL); assert(hint_calls == 3);
    now = t += 5100000; s_session = true; s_last_rx_us = now;
    session_tick(NULL); assert(hint_shown == UI_LINK_HINT_NONE && hint_calls == 4);
    now = t + 100000; session_tick(NULL); assert(hint_calls == 4);
    // Silence ends the session: the 5 s count starts there, not at the last frame.
    connected = true; s_features = 1023;
    now = t += 15000001; session_tick(NULL); assert(!s_session && down_count == 2 && hint_calls == 4);
    assert(needs_forgotten == 2);
    now = t + 4900000; session_tick(NULL); assert(hint_calls == 4);
    now = t + 5000000; session_tick(NULL); assert(hint_shown == UI_LINK_HINT_OPEN_APP && hint_calls == 5);
    // Unplugged: the link goes at 300 ms of absence, the screen keeps everything it shows.
    t = INT64_C(200000000);
    now = t - 100000; session_tick(NULL);
    s_session = true; s_shown = true; connected = true; s_features = 1023; s_last_rx_us = now;
    unsigned downs = down_count, forgot = needs_forgotten, offs = disconnects;
    unsigned aborted = aborts, framed = framing_offs, pets = pet_forgets;
    usb_host = false;
    now = t; session_tick(NULL); assert(s_session);
    now = t + 299000; session_tick(NULL); assert(s_session);
    now = t + 300000; session_tick(NULL);
    assert(!s_session && s_shown && connected && s_features == 1023);
    assert(aborts == aborted + 1 && framing_offs == framed + 1 && pet_forgets == pets + 1);
    assert(down_count == downs && needs_forgotten == forgot && disconnects == offs);
    // The hold clears at the silence rule, once, and drops no transfer the link drop already dropped.
    now = s_last_rx_us + 15000000; session_tick(NULL);
    assert(connected && s_features == 1023 && down_count == downs && needs_forgotten == forgot);
    now = s_last_rx_us + 15000001; session_tick(NULL);
    assert(!connected && !s_shown && s_features == 0 && down_count == downs + 1 && needs_forgotten == forgot + 1);
    assert(disconnects == offs + 1 && pet_forgets == pets + 1 && aborts == aborted + 1);
    now += 1000000; session_tick(NULL);
    assert(down_count == downs + 1 && needs_forgotten == forgot + 1 && disconnects == offs + 1);
    // A USB blip: a present tick starts the 300 ms again, so a transfer survives a short misread.
    t = INT64_C(300000000);
    usb_host = true; now = t - 100000; session_tick(NULL);
    s_session = true; s_shown = true; connected = true; s_last_rx_us = now;
    usb_host = false; now = t; session_tick(NULL);
    usb_host = true; now = t + 100000; session_tick(NULL);
    usb_host = false; now = t + 200000; session_tick(NULL);
    now = t + 499000; session_tick(NULL); assert(s_session);
    now = t + 500000; session_tick(NULL); assert(!s_session && connected);
    now = s_last_rx_us + 15000001; session_tick(NULL); assert(!connected && !s_shown);
    // The arrival is timed on the raw read: no 300 ms rule on the way in.
    t = INT64_C(400000000); s_host_at_us = -1;
    usb_host = false; now = t; session_tick(NULL); assert(s_host_at_us == -1);
    usb_host = true; now = t + 100000; session_tick(NULL); assert(s_host_at_us == t + 100000);
    now = t + 200000; session_tick(NULL); assert(s_host_at_us == t + 100000);
    usb_host = false; now = t + 300000; session_tick(NULL);
    usb_host = true; now = t + 350000; session_tick(NULL); assert(s_host_at_us == t + 350000);
    // A blip under a session is no arrival: a session that starts later (a daemon back after the silence) is not
    // timed from it.
    s_host_at_us = -1; s_session = true; s_shown = true; s_last_rx_us = t + 400000;
    usb_host = false; now = t + 400000; session_tick(NULL);
    usb_host = true; now = t + 500000; session_tick(NULL); assert(s_session && s_host_at_us == -1);
    // No session ever (boot, a charge-only cable): nothing to clear.
    s_session = false; s_shown = false; usb_host = false;
    offs = disconnects; forgot = needs_forgotten; downs = down_count;
    for (now = t = INT64_C(500000000); now <= t + 16000000; now += 100000) session_tick(NULL);
    assert(disconnects == offs && needs_forgotten == forgot && down_count == downs);
    owner = 0; s_running = false; connected = false;
    vSemaphoreDelete(s_tx_lock);s_tx_lock=NULL;usb_serial_jtag_driver_uninstall();
    fail_driver = true; assert(!cable_link_start(on_frame,session_tick,NULL));
    assert(!s_running && !driver && !s_tx_lock);
    fail_driver = false; fail_reader = true;
    assert(!cable_link_start(on_frame,session_tick,NULL));
    assert(!s_running && !driver && !s_tx_lock);
    free(s_agents);
    vSemaphoreDelete(s_agents_lock);vSemaphoreDelete(s_models_sem);vTaskDelete(hello_handle);
    assert(!live&&!hellos);
    // The hello task: 2 s alone, a hello at the first wake after the host arrives and at every wake after it, none
    // skipped on the wakes' jitter, until a session; then 15 s after the last. Never two within 250 ms.
    now = 5; usb_host = false; s_session = false; hello_run = true;
    if (!setjmp(hello_done)) session_task(NULL);
    hello_run = false;
    assert(hello_sent >= 2 && hello_at[0] == 5);
    unsigned w = 0;
    while (woke_at[w] - hello_at[0] < 2000000) w++;
    assert(hello_at[1] == woke_at[w]);
    unsigned h = 2;
    for (w = 0; woke_at[w] < 4000000; w++)
        if (woke_at[w] >= 3100000) assert(h < hello_sent && hello_at[h++] == woke_at[w]);
    assert(h >= 5 && hello_at[h - 1] - hello_at[2] < (int64_t)(h - 3) * 252000);   // three or more, a wake apart
    // In the session, what it says of Chief changes, and back, and then of the pets: each at the next wake, once. Then 15 s after the last.
    while (woke_at[w] < 6000000) w++;
    assert(hello_at[h++] == woke_at[w]);
    for (int64_t t = 7000000; t < 10000000; t += 1000000) {
        while (woke_at[w] < t) w++;
        assert(hello_at[h++] == woke_at[w]);
    }
    while (woke_at[w] - hello_at[h - 1] < 15000000) w++;
    assert(hello_sent == h + 1 && hello_at[h] == woke_at[w]);
    for (unsigned i = 1; i < hello_sent; i++) assert(hello_at[i] - hello_at[i - 1] >= 250000);
    puts("USB session: seven startup failures/retries, idempotence, early welcome, idle/error reads, timeout/reconnect, 64-bit wrap, the needs rows forgotten, the wordmark hint, the link dropped at unplug with the screen held until silence, the arrival timed and the hello on arrival PASS");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-cable-session-') as folder:
    out = Path(folder)
    (out / 'session.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
                    '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
                    '-I', str(main), str(out / 'session.c'), str(main / 'hello_pace.c'),
                    '-o', str(out / 'session')], check=True)
    subprocess.run([str(out / 'session')], check=True)
