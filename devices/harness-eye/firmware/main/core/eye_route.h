#pragma once
// The link's router: one frame the decoder took from the host becomes one event for the machine. A frame is outside
// text, so nothing in it is trusted: only a JSON frame the wire reads whole becomes a message, and every other frame is
// still posted, as a drop, because it counts toward `unknown` and is a host frame for the 20 s silence rule.
// Pure: no hardware, no allocation beyond cJSON's while reading.
#include <stddef.h>
#include <stdint.h>

#include "core/eye_machine.h"

// One decoded host frame → the event to post. Json → EV_MSG on EYE_READ_OK, else EV_DROPPED; any other type from the
// host → EV_DROPPED. now_ms is the event's time. *out is written whole.
void eye_route(uint8_t type, const uint8_t *payload, size_t len, uint32_t now_ms, eye_event_t *out);
