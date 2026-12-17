// The GT911's config block on the Pro (#5613): read whole, tuned to GT911_TUNING, checksummed. Pure, so the host tests
// cover it; touch_gt911.c moves it over the bus. The Max's GT9271 is not touched.
//
// The block is 0x8047..0x8100: 184 config bytes, their checksum (0x80FF) and Config_Fresh (0x8100), which makes the
// chip take a written block. The chip keeps it in its own flash, across firmware: so it is written only when a value
// differs, once a unit.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define GT911_CONFIG_REG 0x8047
#define GT911_CONFIG_LEN 186

// The five values that set how a touch is reported: two whole registers and three low nibbles.
typedef struct {
    uint8_t touch_level;   // 0x8053: how firm a touch must be to be reported
    uint8_t leave_level;   // 0x8054: how light before it is a lift
    uint8_t shake;         // 0x804F, nibble: frames a press must last before it is reported
    uint8_t report;        // 0x8056, nibble: the report period is 5 + N ms
    uint8_t idle_s;        // 0x8055, nibble: idle seconds before low-power scanning; 15 is the most the chip takes
} gt911_tuning_t;

// What the Pro writes: one line to change.
extern const gt911_tuning_t GT911_TUNING;

// The block's checksum, as the chip wants it at 0x80FF: the two's complement of the sum of its 184 config bytes.
uint8_t gt911_config_checksum(const uint8_t cfg[GT911_CONFIG_LEN]);

// Whether [cfg] carries [t] already.
bool gt911_config_has(const uint8_t cfg[GT911_CONFIG_LEN], const gt911_tuning_t *t);

// [cfg], a block read from the chip, set to [t]: the high nibbles kept, the checksum redone and Config_Fresh set.
// False, and [cfg] untouched, when it carries [t] already or its own checksum is wrong (a block misread is never written
// back).
bool gt911_config_tune(uint8_t cfg[GT911_CONFIG_LEN], const gt911_tuning_t *t);
