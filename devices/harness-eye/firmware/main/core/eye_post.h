// The app's queue post, one type for every part that posts events (camera, mic, link), so the parts cannot drift apart.
#pragma once

#include "core/eye_machine.h"

typedef void (*eye_post_fn)(const eye_event_t *ev);
