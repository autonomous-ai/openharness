// The boot `off` rule (core/eye_offkey.h): a stored 1 is off, a stored 0 or no key is on, and no NVS failure turns
// the Eye on (the plan's Review Focus 4).
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#include "core/eye_offkey.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

int main(void)
{
    CHECK(eye_offkey_at_boot(false, EYE_KEY_VALUE, 1));
    CHECK(!eye_offkey_at_boot(false, EYE_KEY_VALUE, 0));
    CHECK(!eye_offkey_at_boot(false, EYE_KEY_MISSING, 0));
    CHECK(eye_offkey_at_boot(false, EYE_KEY_ERROR, 0));

    // An erased NVS lost whatever was stored, so it is off whatever the read says.
    CHECK(eye_offkey_at_boot(true, EYE_KEY_VALUE, 0));
    CHECK(eye_offkey_at_boot(true, EYE_KEY_VALUE, 1));
    CHECK(eye_offkey_at_boot(true, EYE_KEY_MISSING, 0));
    CHECK(eye_offkey_at_boot(true, EYE_KEY_ERROR, 0));

    // A byte that is neither 0 nor 1 is not a choice anyone made: off.
    for (unsigned v = 2; v <= 255; v++) CHECK(eye_offkey_at_boot(false, EYE_KEY_VALUE, (uint8_t)v));

    printf("test_eye_offkey: %d checks passed\n", checks);
    return 0;
}
