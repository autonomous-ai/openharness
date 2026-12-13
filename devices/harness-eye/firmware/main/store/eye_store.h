// The Eye's one byte in flash: `off` (NVS namespace `eye`, key `off`, u8), read at boot by the rule in
// core/eye_offkey.h and written when the wheel turns the Eye off or on.
#pragma once

#include <stdbool.h>

// Starts NVS and returns whether the Eye starts off. When the rule says off and the key did not, it saves off, so the
// next boot reads the same answer from the key.
bool eye_store_load_off(void);
// Failures log `eye store fail`; the Eye keeps the state it is in.
void eye_store_save_off(bool off);
