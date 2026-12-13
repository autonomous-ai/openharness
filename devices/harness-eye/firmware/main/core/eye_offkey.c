#include "core/eye_offkey.h"

bool eye_offkey_at_boot(bool erased, eye_key_read_t read, uint8_t value)
{
    // An erase lost the key, so a missing key after it says nothing about what was stored.
    if (erased) return true;
    if (read == EYE_KEY_MISSING) return false;
    return read != EYE_KEY_VALUE || value != 0;
}
