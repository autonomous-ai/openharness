// gt911.c (#5471): one report read as esp_lcd_touch_gt911 1.1 read it, with every transfer bounded, and a read that
// stops at its first failed transfer. The I2C device is a script: each transfer's answer, in order, and a record of
// what was sent with which timeout.
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "display/gt911.h"

#define CALLS_MAX 8

typedef struct {
    bool read;              // a write-then-read (register, then bytes back), or a write alone
    uint16_t reg;
    uint8_t value;          // a write's byte
    size_t len;             // a read's length
    int timeout_ms;
} call_t;

static call_t s_calls[CALLS_MAX];
static int s_count;
// The device's answers: the status byte, the point bytes, and an error for the nth transfer (from 0), or none.
static uint8_t s_status;
static uint8_t s_points[GT911_POINTS_MAX * 8];
static int s_fail_at = -1;
static esp_err_t s_fail_with;

static i2c_master_dev_handle_t const DEV = (i2c_master_dev_handle_t)0x5D;

static void device(uint8_t status)
{
    memset(s_calls, 0, sizeof s_calls);
    s_count = 0;
    s_status = status;
    memset(s_points, 0, sizeof s_points);
    s_fail_at = -1;
}

static esp_err_t answered(void)
{
    assert(s_count < CALLS_MAX);
    return s_count == s_fail_at ? s_fail_with : ESP_OK;
}

esp_err_t i2c_master_transmit_receive(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size,
                                      uint8_t *read, size_t read_size, int timeout_ms)
{
    assert(dev == DEV && write_size == 2);
    const uint16_t reg = (uint16_t)(write[0] << 8 | write[1]);
    const esp_err_t err = answered();
    s_calls[s_count++] = (call_t){ .read = true, .reg = reg, .len = read_size, .timeout_ms = timeout_ms };
    if (err != ESP_OK) return err;
    if (reg == 0x814E) {
        assert(read_size == 1);
        read[0] = s_status;
    } else {
        assert(reg == 0x814F && read_size <= sizeof s_points);
        memcpy(read, s_points, read_size);
    }
    return ESP_OK;
}

esp_err_t i2c_master_transmit(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size, int timeout_ms)
{
    assert(dev == DEV && write_size == 3);
    const esp_err_t err = answered();
    s_calls[s_count++] =
        (call_t){ .reg = (uint16_t)(write[0] << 8 | write[1]), .value = write[2], .timeout_ms = timeout_ms };
    return err;
}

const char *esp_err_to_name(esp_err_t code) { (void)code; return "?"; }

// A contact's 8 bytes: track id, x (lo, hi), y (lo, hi), size (lo, hi), reserved.
static void point(int n, uint16_t x, uint16_t y)
{
    uint8_t *p = &s_points[n * 8];
    p[0] = (uint8_t)n;
    p[1] = (uint8_t)x; p[2] = (uint8_t)(x >> 8);
    p[3] = (uint8_t)y; p[4] = (uint8_t)(y >> 8);
    p[5] = 30; p[6] = 0;
}

static void every_transfer_bounded(void)
{
    for (int i = 0; i < s_count; i++) assert(s_calls[i].timeout_ms == GT911_I2C_TIMEOUT_MS);
}

static void test_one_contact(void)
{
    device(0x81);
    point(0, 300, 612);
    gt911_points_t last = {0};
    assert(gt911_read(DEV, &last) == ESP_OK);
    assert(last.count == 1 && last.x[0] == 300 && last.y[0] == 612);
    // The status, the points, then the status cleared.
    assert(s_count == 3);
    assert(s_calls[0].read && s_calls[0].reg == 0x814E && s_calls[0].len == 1);
    assert(s_calls[1].read && s_calls[1].reg == 0x814F && s_calls[1].len == 8);
    assert(!s_calls[2].read && s_calls[2].reg == 0x814E && s_calls[2].value == 0);
    every_transfer_bounded();
}

static void test_two_contacts(void)
{
    device(0x82);
    point(0, 10, 20);
    point(1, 700, 33);
    gt911_points_t last = {0};
    assert(gt911_read(DEV, &last) == ESP_OK);
    assert(last.count == 2 && last.x[1] == 700 && last.y[1] == 33);
    assert(s_calls[1].len == 16);
}

// Between its reports the controller says nothing new: a held finger stays held, so a 4 ms poll is no lift.
static void test_no_new_report_keeps_the_last(void)
{
    device(0x00);
    gt911_points_t last = { .count = 1, .x = {300}, .y = {612} };
    assert(gt911_read(DEV, &last) == ESP_OK);
    assert(last.count == 1 && last.x[0] == 300 && last.y[0] == 612);
    assert(s_count == 2 && !s_calls[1].read && s_calls[1].reg == 0x814E && s_calls[1].value == 0);
    every_transfer_bounded();
}

// A new report of no contact is a lift, and one of more than it can hold is dropped as none, as the vendor's was.
static void test_lift_and_too_many(void)
{
    device(0x80);
    gt911_points_t last = { .count = 1 };
    assert(gt911_read(DEV, &last) == ESP_OK && last.count == 0 && s_count == 2);
    device(0x86);
    last.count = 1;
    assert(gt911_read(DEV, &last) == ESP_OK && last.count == 0 && s_count == 2);
}

// A failed transfer is the read's error, and nothing more is sent on that bus.
static void test_stops_at_the_first_failure(void)
{
    gt911_points_t last = { .count = 1, .x = {300}, .y = {612} };
    device(0x81);
    s_fail_at = 0;
    s_fail_with = ESP_ERR_TIMEOUT;
    assert(gt911_read(DEV, &last) == ESP_ERR_TIMEOUT);
    assert(s_count == 1);
    assert(last.count == 1);   // no report was read: nothing is known of the finger

    // A new report whose points could not be read leaves none: the vendor's invalidated them before the read.
    device(0x81);
    s_fail_at = 1;
    s_fail_with = ESP_ERR_INVALID_STATE;
    assert(gt911_read(DEV, &last) == ESP_ERR_INVALID_STATE);
    assert(s_count == 2 && last.count == 0);

    // The clear that fails is the read's error too.
    device(0x81);
    point(0, 5, 6);
    s_fail_at = 2;
    s_fail_with = ESP_FAIL;
    last.count = 1;
    assert(gt911_read(DEV, &last) == ESP_FAIL);
    assert(s_count == 3 && last.count == 0);

    // So is the clear after a status with nothing new, which the vendor's ignored: a stuck bus is counted at every
    // transfer that fails. The finger is as it was.
    device(0x00);
    s_fail_at = 1;
    s_fail_with = ESP_ERR_TIMEOUT;
    last = (gt911_points_t){ .count = 1, .x = {300}, .y = {612} };
    assert(gt911_read(DEV, &last) == ESP_ERR_TIMEOUT);
    assert(s_count == 2 && last.count == 1);
    every_transfer_bounded();
}

int main(void)
{
    test_one_contact();
    test_two_contacts();
    test_no_new_report_keeps_the_last();
    test_lift_and_too_many();
    test_stops_at_the_first_failure();
    printf("test_gt911: ok\n");
    return 0;
}
