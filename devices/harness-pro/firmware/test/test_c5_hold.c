// bootloader_components/c5_hold: the bootloader hook against recording pad stubs. GPIO13 is the ESP32-C5's enable,
// pulled up in the module: if it ever drives high the C5 boots, so the order of the pad calls is the behaviour.
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

#include "esp_rom_gpio.h"
#include "hal/gpio_ll.h"
#include "hal/rtc_io_ll.h"
#include "soc/gpio_sig_map.h"

void bootloader_after_init(void);

enum kind { SET_LEVEL, OUTPUT_ENABLE, FUNC_SELECT, PAD_SELECT, CONNECT_OUT };
typedef struct { enum kind kind; uint32_t gpio, a, b, c; } event_t;

#define MAX_EVENTS 32
static event_t s_ev[MAX_EVENTS];
static unsigned s_n;

gpio_dev_t GPIO;

static void record(enum kind kind, uint32_t gpio, uint32_t a, uint32_t b, uint32_t c)
{
    assert(s_n < MAX_EVENTS);
    s_ev[s_n++] = (event_t){ kind, gpio, a, b, c };
}

void gpio_ll_set_level(gpio_dev_t *hw, uint32_t gpio, uint32_t level) { assert(hw == &GPIO); record(SET_LEVEL, gpio, level, 0, 0); }
void gpio_ll_output_enable(gpio_dev_t *hw, uint32_t gpio) { assert(hw == &GPIO); record(OUTPUT_ENABLE, gpio, 0, 0, 0); }
void rtcio_ll_function_select(int gpio, int func) { record(FUNC_SELECT, (uint32_t)gpio, (uint32_t)func, 0, 0); }
void esp_rom_gpio_pad_select_gpio(uint32_t gpio) { record(PAD_SELECT, gpio, 0, 0, 0); }
void esp_rom_gpio_connect_out_signal(uint32_t gpio, uint32_t signal, bool out_inv, bool oen_inv)
{
    record(CONNECT_OUT, gpio, signal, out_inv, oen_inv);
}

// Index of the only event of this kind; asserts there is exactly one.
static unsigned only(enum kind kind)
{
    unsigned at = MAX_EVENTS, count = 0;
    for (unsigned i = 0; i < s_n; i++) {
        if (s_ev[i].kind == kind) { at = i; count++; }
    }
    assert(count == 1);
    return at;
}

int main(void)
{
    bootloader_after_init();

    for (unsigned i = 0; i < s_n; i++) {
        assert(s_ev[i].gpio == 13);                                     // nothing but the C5's enable
        assert(!(s_ev[i].kind == SET_LEVEL && s_ev[i].a != 0));         // never a high level
    }

    unsigned enable = only(OUTPUT_ENABLE);
    unsigned low = s_n;
    for (unsigned i = 0; i < s_n; i++) {
        if (s_ev[i].kind == SET_LEVEL && s_ev[i].a == 0) { low = i; break; }
    }
    assert(low < enable);                                               // low is latched before the pad drives

    unsigned func = only(FUNC_SELECT);
    assert(s_ev[func].a == RTCIO_LL_FUNC_DIGITAL && func < enable);
    assert(only(PAD_SELECT) < enable);
    unsigned out = only(CONNECT_OUT);
    assert(s_ev[out].a == SIG_GPIO_OUT_IDX && s_ev[out].b == 0 && s_ev[out].c == 0 && out < enable);

    puts("test_c5_hold: ok");
    return 0;
}
