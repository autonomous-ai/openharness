// The app: the machine's task, which owns all state and runs every action (the executor), and the parts that feed its
// one queue (the link's reader, the camera, the mic, the wheel and VBUS poll, the tick).
#pragma once

#include <stdbool.h>

#include "core/eye_post.h"

// The queue, before any part that posts to it starts. Every event's time is after this call's.
void eye_app_init(void);
// The link's reader: never waits. A host frame that finds half the queue or less free is dropped (outside input is
// bounded by design, and the host's own timeouts cover it) and counted in `eye queue full`, so host frames never take
// the room the camera's and the mic's posts need while the machine waits on them at a stop.
void eye_app_post_host(const eye_event_t *ev);
// The camera, the mic and the wheel: they wait for room, because their events hand over a buffer or a press that a
// drop would lose. Host frames never fill the queue, so their wait is only behind the machine's own pace.
void eye_app_post(const eye_event_t *ev);
// After the board, the panel, the link, the camera and the mic are up: the machine starts (off: the stored state, and
// VBUS as read now), then the wheel and VBUS poll and the tick.
void eye_app_start(bool off);
