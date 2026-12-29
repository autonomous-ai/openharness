// The wheel's press, filtered: a contact bounces for a few ms as it closes and opens, and a person expects one press to
// be one press (the plan's Review Focus 1). The app samples the expander's pin every 20 ms and posts what this returns.
// Pure: no hardware, no clock but the samples' own pace.
#pragma once

#include <stdbool.h>
#include <stdint.h>

// Zeroed: the wheel up, as it is at rest.
typedef struct { bool down; uint8_t same; } eye_wheel_t;

// One 20 ms sample of the wheel. Returns +1 (down), -1 (up) or 0 once the level is stable for 2 samples.
int eye_wheel_sample(eye_wheel_t *w, bool raw_down);
