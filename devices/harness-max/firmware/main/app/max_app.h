// Harness Max M1's app (max_app.c): the Pro's cable callbacks into the feed, the render and touch tasks, the heartbeat.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// The lock, the model and the two tasks. Before pro_cable_start(): the callbacks the cable makes are this app's.
void max_app_start(void);
// True once the first frame is on the glass; false when none came in timeout_ms (fw_confirm_*, sys/fw_update.h).
bool max_app_wait_first_frame(uint32_t timeout_ms);
