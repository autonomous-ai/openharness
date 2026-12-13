// The boot `off` rule: whether the Eye starts off, from what NVS gave for the `off` key. A stored 1 is off, a stored 0
// or no key yet is on; a read error, an NVS erased at init, or any other byte is off. No failure turns the Eye on,
// because an Eye that wakes on while its owner turned it off would look when told not to.
#pragma once

#include <stdbool.h>
#include <stdint.h>

typedef enum { EYE_KEY_VALUE, EYE_KEY_MISSING, EYE_KEY_ERROR } eye_key_read_t;

// erased: nvs_flash_init had to erase the partition. value counts only when read is EYE_KEY_VALUE.
// Returns whether the Eye starts off.
bool eye_offkey_at_boot(bool erased, eye_key_read_t read, uint8_t value);
