"""Run the production button task against presses: what the UI is told, and when the glass turns off and on."""
from pathlib import Path
import re
import subprocess
import tempfile

here = Path(__file__).resolve().parent
source = (here / '../main/ptt.c').read_text()


def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match.group(0) + '\n'


code = r'''
#include <assert.h>
#include <setjmp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#define ESP_LOGI(...) ((void)0)
#define pdMS_TO_TICKS(n) (n)
#define BSP_BOOT_BUTTON 0
#define GPIO_MODE_INPUT 1
#define GPIO_PULLUP_ENABLE 1
#define GPIO_INTR_ANYEDGE 3
#define ESP_OK 0
#define ESP_ERR_INVALID_STATE 0x103
#define pdTRUE 1
#define pdFALSE 0
typedef int esp_err_t, BaseType_t;
typedef void *TaskHandle_t;
typedef struct { uint64_t pin_bit_mask; int mode, pull_up_en, intr_type; } gpio_config_t;
static int gpio_config(const gpio_config_t *c) { assert(c->pin_bit_mask == 1ULL << BSP_BOOT_BUTTON && c->pull_up_en); return 0; }
// One letter a poll, 100 ms apart: '_' the button is down, '-' it is up, 'p' up and the PWR key was tapped. What happened
// is one letter each: w wakes, s sleeps, P pressed, W pressed and it woke the glass, r released; '.' is each poll's end.
static const char *polls;
static int poll_at;
static bool asleep, pmic;
static char log_[256];
static jmp_buf done;
static void say(char c) { size_t n = strlen(log_); assert(n + 1 < sizeof log_); log_[n] = c; log_[n + 1] = 0; }
static struct { bool has_pmic; } board_;
static __typeof__(board_) *board(void) { board_.has_pmic = pmic; return &board_; }
static bool power_take_pwrkey_tap(void) { assert(pmic); return polls[poll_at] == 'p'; }
// With Chief's face on: when the contact changes, in ms, from up, and each change is an interrupt. What happened is told with its time.
static const int *edges;
static int now_ms, told;
static bool woken;
static void (*irq)(void *);
static void *irq_arg;
static int passed(int at) { int n = 0; while (edges[n] && edges[n] <= at) n++; return n; }
static int gpio_get_level(int pin) { assert(pin == BSP_BOOT_BUTTON); return edges ? !(passed(now_ms) & 1) : polls[poll_at] != '_'; }
static int64_t esp_timer_get_time(void) { return edges ? now_ms * 1000LL : poll_at * 100000LL; }
static void to(int at) {
    for (int n = passed(now_ms); n < passed(at); n++) irq(irq_arg);
    now_ms = at;
    if (now_ms > 3000) longjmp(done, 1);
}
static void vTaskDelay(int ticks) {
    if (edges) { to(now_ms + ticks); return; }
    assert(ticks == 100); say('.'); if (!polls[++poll_at]) longjmp(done, 1);
}
static unsigned ulTaskNotifyTake(int clear, int ticks) {
    assert(edges && clear && ticks <= 100);   // today's face has its poll alone, whatever the interrupt says
    const int next = edges[passed(now_ms)];
    if (!woken) to(next && next < now_ms + ticks ? next : now_ms + ticks);
    woken = false;
    return 1;
}
static void vTaskNotifyGiveFromISR(TaskHandle_t t, BaseType_t *wake) { (void)t; (void)wake; woken = true; }
#define portYIELD_FROM_ISR() ((void)0)
static TaskHandle_t xTaskGetCurrentTaskHandle(void) { return &now_ms; }
static int gpio_install_isr_service(int flags) { (void)flags; return ESP_ERR_INVALID_STATE; }   // the touch has done it
static int gpio_isr_handler_add(int pin, void (*f)(void *), void *arg) { assert(pin == BSP_BOOT_BUTTON); irq = f; irq_arg = arg; return ESP_OK; }
#define ESP_LOGW(...) assert(!"no interrupt")
static int locked;
static void display_lock(void) { locked++; }
static void display_unlock(void) { assert(locked > 0); locked--; }
static bool display_is_asleep(void) { return asleep; }
static void display_wake(void) { assert(locked); asleep = false; say('w'); }
static void display_sleep(void) { assert(locked); asleep = true; say('s'); }
static void tell(char c) {
    say(c);
    if (edges) { told = now_ms; const size_t n = strlen(log_); snprintf(log_ + n, sizeof log_ - n, "%d ", now_ms); }
}
static bool ui_button_quick(void) { return edges; }
static void ui_button_pressed(bool woke) { tell(woke ? 'W' : 'P'); }
static void ui_button_released(void) { tell('r'); }
static bool held;
static void ui_button_held(void) { assert(!asleep); held = true; }   // before the glass is dark
static const char *TAG = "ptt";
'''
code += ''.join(re.findall(r'^#define (?:POLL_MS|BOOT_LONG_PRESS_MS|BOUNCE_MS)\b[^\n]*\n', source, re.M))
code += function('button_irq') + function('screen_toggle') + function('ptt_task')
code += r'''
static const char *run(const char *presses, bool sleeping, bool has_pmic) {
    edges = NULL; woken = held = false; polls = presses; poll_at = 0; asleep = sleeping; pmic = has_pmic; log_[0] = 0; (void)TAG;
    if (!setjmp(done)) ptt_task(NULL);
    assert(!locked);
    return log_;
}
static void expect(const char *presses, bool sleeping, const char *want) {
    for (int key = 0; key < 2; key++) {
        const char *got = run(presses, sleeping, key);
        if (strcmp(got, want)) { fprintf(stderr, "%s: %s, want %s\n", presses, got, want); assert(false); }
    }
}
static void quick(const int *when, const char *want) {
    edges = when; now_ms = 0; woken = held = asleep = false; log_[0] = 0; pmic = false;
    if (!setjmp(done)) ptt_task(NULL);
    assert(!locked);
    if (strcmp(log_, want)) { fprintf(stderr, "%s, want %s\n", log_, want); assert(false); }
}
int main(void) {
    // Chief's face: a press counts as it comes, not at the next poll, and so does its release.
    quick((int[]){250, 420, 0}, "P250 r420 ");
    quick((int[]){301, 340, 0}, "P301 r340 ");
    // The contact bounces at each end of a press: that is one press.
    quick((int[]){250, 252, 253, 257, 259, 420, 421, 423, 424, 426, 0}, "P250 r420 ");
    // Shorter than the bounces are waited for: its release is not lost.
    quick((int[]){250, 262, 0}, "P250 r280 ");
    // Held, the glass turns off once, 0.8 s on, and who has the press hears of it before.
    quick((int[]){250, 1400, 0}, "P250 s"); assert(held);
    quick((int[]){250, 1000, 0}, "P250 r1000 "); assert(!held);
    // A tap: the press at its edge, the release when it comes, once each.
    expect("--__--", false, "..P..r..");
    expect("-_-_-", false, ".P.r.P.r.");
    expect("----", false, "....");
    // On a dark glass it wakes, and the UI is told so.
    expect("-_--", true, ".wW.r..");
    expect("-_-_-", true, ".wW.r.P.r.");
    // Held for 0.8 s the glass turns off, once; that press has no release, and the next one does.
    expect("-_______-", false, ".P.......r.");
    expect("-_________-", false, ".P........s..");
    expect("-____________-", false, ".P........s.....");
    expect("-_________-_-", false, ".P........s..wW.r.");
    // Held from a dark glass: it wakes at the press and turns off again.
    expect("-_________-", true, ".wW........s..");
    // Held already as the task starts, as it was.
    expect("__-", false, "P..r.");
    // The PWR key toggles the glass and tells the UI nothing. A board without one is never asked.
    assert(!strcmp(run("-p-p-", false, true), ".s..w.."));
    assert(!strcmp(run("-p-p-", false, false), "....."));
    puts("button: PASS (production task; press and bounce on Chief's face without a poll's wait, press, release, a press that wakes the glass, a hold that turns it off, the PWR key)");
}
'''
with tempfile.TemporaryDirectory(prefix='harness-ptt-') as directory:
    root = Path(directory)
    (root / 'ptt.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', '-Wno-clobbered', '-Wno-unknown-warning-option',
                    '-O1', '-g', '-fsanitize=undefined,bounds', str(root / 'ptt.c'), '-o', str(root / 'ptt')], check=True)
    subprocess.run([str(root / 'ptt')], check=True)
