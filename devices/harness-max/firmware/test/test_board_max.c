// The coprocessor and amplifier holds and the board lines (board_max.c), on the Pro's host_esp stubs.
#include "board_max.h"

#include "driver/gpio.h"
#include "esp_log.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// Every gpio call in order, so the test sees that the level comes before the config.
enum { CALL_SET_LEVEL, CALL_CONFIG, CALL_GET_LEVEL };
typedef struct {
    int kind;
    gpio_num_t gpio;
    uint32_t level;
    gpio_config_t cfg;
} call_t;
static call_t s_calls[8];
static int s_ncalls;
static int s_pad;   // what the fake pad reads back
static esp_err_t s_config_err;   // what gpio_config returns

static void record(call_t c)
{
    if (s_ncalls < (int)(sizeof s_calls / sizeof s_calls[0])) s_calls[s_ncalls] = c;
    s_ncalls++;
}

esp_err_t gpio_set_level(gpio_num_t gpio, uint32_t level)
{
    record((call_t){.kind = CALL_SET_LEVEL, .gpio = gpio, .level = level});
    return ESP_OK;
}

esp_err_t gpio_config(const gpio_config_t *cfg)
{
    record((call_t){.kind = CALL_CONFIG, .cfg = *cfg});
    return s_config_err;
}

int gpio_get_level(gpio_num_t gpio)
{
    record((call_t){.kind = CALL_GET_LEVEL, .gpio = gpio});
    return s_pad;
}

static char s_lines[4][256];
static int s_nlines;

void host_esp_logi(const char *tag, const char *fmt, ...)
{
    CHECK(strcmp(tag, "board") == 0);
    if (s_nlines < 4) {
        va_list ap;
        va_start(ap, fmt);
        vsnprintf(s_lines[s_nlines], sizeof s_lines[0], fmt, ap);
        va_end(ap);
    }
    s_nlines++;
}

static const char *BOARD_LINE = "board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271";
static const char *HELD_LINE = "coprocessor held in reset (GPIO54 low)";

static void reset(int pad)
{
    s_ncalls = 0;
    s_nlines = 0;
    s_pad = pad;
    s_config_err = ESP_OK;
}

static void test_hold_sets_low_before_config(void)
{
    reset(0);
    CHECK(board_max_hold_coprocessor());
    CHECK(s_ncalls >= 2);
    CHECK(s_calls[0].kind == CALL_SET_LEVEL);
    CHECK(s_calls[0].gpio == 54);
    CHECK(s_calls[0].level == 0);
    int configs = 0;
    for (int i = 0; i < s_ncalls; i++) {
        if (s_calls[i].kind != CALL_CONFIG) continue;
        configs++;
        CHECK(s_calls[i].cfg.pin_bit_mask == 1ULL << 54);
        CHECK(s_calls[i].cfg.mode == GPIO_MODE_INPUT_OUTPUT);
        CHECK(s_calls[i].cfg.pull_up_en == GPIO_PULLUP_DISABLE);
        CHECK(s_calls[i].cfg.pull_down_en == GPIO_PULLDOWN_DISABLE);
    }
    CHECK(configs == 1);
}

static void test_hold_reads_the_pad_back(void)
{
    reset(1);
    CHECK(!board_max_hold_coprocessor());
    CHECK(s_calls[s_ncalls - 1].kind == CALL_GET_LEVEL);
    CHECK(s_calls[s_ncalls - 1].gpio == 54);
    reset(0);
    CHECK(board_max_hold_coprocessor());
}

// The speaker amplifier's enable: low before it is an output, so the speaker never pops at boot.
static void test_hold_amp_low_before_output(void)
{
    reset(0);
    CHECK(board_max_hold_amp());
    CHECK(s_ncalls == 2);
    CHECK(s_calls[0].kind == CALL_SET_LEVEL);
    CHECK(s_calls[0].gpio == 53);
    CHECK(s_calls[0].level == 0);
    CHECK(s_calls[1].kind == CALL_CONFIG);
    CHECK(s_calls[1].cfg.pin_bit_mask == 1ULL << 53);
    CHECK(s_calls[1].cfg.mode == GPIO_MODE_OUTPUT);
    CHECK(s_calls[1].cfg.pull_up_en == GPIO_PULLUP_DISABLE);
    CHECK(s_calls[1].cfg.pull_down_en == GPIO_PULLDOWN_DISABLE);
    CHECK(s_calls[1].cfg.intr_type == GPIO_INTR_DISABLE);
    CHECK(s_nlines == 0);
}

// A pin that did not become an output is not holding the amplifier: the speaker is skipped (the Pro's #4851).
static void test_hold_amp_config_failed(void)
{
    reset(0);
    s_config_err = ESP_FAIL;
    CHECK(!board_max_hold_amp());
    CHECK(s_ncalls == 2);
    CHECK(s_calls[1].kind == CALL_CONFIG);
}

static void test_describe_held(void)
{
    reset(0);
    board_max_describe(true);
    CHECK(s_nlines == 2);
    CHECK(strcmp(s_lines[0], BOARD_LINE) == 0);
    CHECK(strcmp(s_lines[1], HELD_LINE) == 0);
}

static void test_describe_not_held(void)
{
    reset(1);
    board_max_describe(false);
    CHECK(s_nlines == 1);
    CHECK(strcmp(s_lines[0], BOARD_LINE) == 0);
}

int main(void)
{
    test_hold_sets_low_before_config();
    test_hold_reads_the_pad_back();
    test_hold_amp_low_before_output();
    test_hold_amp_config_failed();
    test_describe_held();
    test_describe_not_held();
    printf("test_board_max: %d checks passed\n", checks);
    return 0;
}
