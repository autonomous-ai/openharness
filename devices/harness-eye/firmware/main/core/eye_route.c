#include "core/eye_route.h"

#include <string.h>

#include "cable_frame.h"
#include "core/eye_wire.h"

void eye_route(uint8_t type, const uint8_t *payload, size_t len, uint32_t now_ms, eye_event_t *out)
{
    memset(out, 0, sizeof *out);
    out->now_ms = now_ms;
    // eye_wire_read bounds the bytes (the guard's size and depth) before cJSON sees them, and checks every field.
    const bool msg = type == CABLE_TYPE_JSON && eye_wire_read(payload, len, &out->u.msg) == EYE_READ_OK;
    out->kind = msg ? EYE_EV_MSG : EYE_EV_DROPPED;
}
