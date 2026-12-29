// Host-test stand-in for esp_err.h: the board's boot test (test_eye_board_boot.c).
#pragma once
#include <stdlib.h>

typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_INVALID_STATE 0x103
// As on the device: an error aborts.
#define ESP_ERROR_CHECK(x)                                                                                             \
    do {                                                                                                               \
        if ((x) != ESP_OK) abort();                                                                                    \
    } while (0)
