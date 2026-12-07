// Host-test stand-in for esp_check.h: ESP_ERROR_CHECK aborts on an error, as on the device.
#pragma once
#include <stdlib.h>
#include "esp_err.h"

#define ESP_ERROR_CHECK(x) do { if ((x) != ESP_OK) abort(); } while (0)
