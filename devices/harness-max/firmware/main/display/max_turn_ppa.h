// The strip turn (max_turn.h) on the ESP32-P4's pixel-processing accelerator: its scale-rotate-mirror engine at scale 1,
// rotating by MAX_TURN_CCW_DEGREES, pixel for pixel what max_turn_pixels writes.
//
// One client and one turn in flight: the caller waits for a turn to land before it queues the next. ESP-IDF 5.5's
// driver frees the PPA in its interrupt before it calls back, so the next turn always finds the PPA free. (Two turns
// queued at once can strand the second one in the driver's queue.)
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

// Registers the PPA client, once.
esp_err_t max_turn_ppa_open(void);

// Queues the turn of `src` (w x h, rows packed) into the block at (x, y) of the portrait picture `pic` (pic_w x pic_h
// RGB565, pic_bytes long) and returns. `landed` is given from the PPA's interrupt when the pixels are in `pic`, which
// can be before this returns. `src` must not change until then.
// Before the turn starts, the driver writes `src`'s cache lines back to memory and drops `pic`'s cache lines for every
// row the turn touches, without writing them back. So `pic` must be DMA-capable, start on a cache line and be a whole
// number of lines long, and the CPU must hold no unwritten line of those rows.
// An error means nothing was queued and `landed` will not be given.
esp_err_t max_turn_ppa_into(const uint16_t *src, int w, int h, uint16_t *pic, int pic_w, int pic_h, size_t pic_bytes,
                            int x, int y, SemaphoreHandle_t landed);
