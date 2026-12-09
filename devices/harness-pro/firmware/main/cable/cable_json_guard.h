#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "cable_frame.h"

enum { CABLE_JSON_MAX = CABLE_MAX_PAYLOAD + 1, CABLE_JSON_DEPTH = 12,
       CABLE_JSON_TOKENS = 512 };

// Each way the guard refuses a frame, named in the refusal's measure line (pro_cable.c).
typedef enum {
    CABLE_GUARD_OK,
    CABLE_GUARD_SIZE,        // NULL, empty, or CABLE_JSON_MAX bytes and more
    CABLE_GUARD_START,       // the first letter is not `{`
    CABLE_GUARD_CONTROL,     // a control byte
    CABLE_GUARD_BRACKET,     // a close that does not match its open
    CABLE_GUARD_TRAILING,    // something after the closing brace
    CABLE_GUARD_UNFINISHED,  // it ends inside a string or a container
    CABLE_GUARD_DEPTH,       // nested past CABLE_JSON_DEPTH
    CABLE_GUARD_TOKENS,      // past CABLE_JSON_TOKENS
} cable_guard_why_t;

// Bound recursive JSON parsing before it reaches cJSON. The cable vocabulary
// uses at most a few object/array layers; the parser's default 1000-level limit
// cannot fit the device's reader stack (STACK_CABLE_LINK). No allocation or recursion here.
// Lexical values/keys/containers also have a budget: a flat array must not
// spend the whole internal heap on cJSON nodes. No extra payload copy is needed.
// This checks framing/shape only; cJSON still validates the complete grammar.
// False: refused, and `why` (may be NULL) says how; true sets it to CABLE_GUARD_OK.
bool cable_json_guard(const uint8_t *bytes, size_t length, cable_guard_why_t *why);
// The reason's word in the measure line: "size", "tokens", ...
const char *cable_guard_why_name(cable_guard_why_t why);
