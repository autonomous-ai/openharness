// How long max_display.c waits for an in-flight PPA turn to land. Pure C, no ESP-IDF, so the host test checks it.
//
// A turn lands in about a millisecond. One that has not landed in MAX_LAND_MS gets a further MAX_LAND_GRACE_MS: a turn
// landing in the grace is on the glass, late; one landing in neither is lost, and the CPU turns that strip again. The
// board never resets for a slow PPA.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define MAX_LAND_MS 250u
#define MAX_LAND_GRACE_MS 750u

typedef enum { MAX_LAND_LANDED, MAX_LAND_LATE, MAX_LAND_LOST } max_land_t;

// True when the turn landed within ms (max_display.c: a take of the turn's semaphore).
typedef bool (*max_land_take_t)(void *ctx, uint32_t ms);

// Waits through take, MAX_LAND_MS then, if the turn has not landed, MAX_LAND_GRACE_MS. *waited_ms: the ms waited
// without the turn landing (0 when LANDED, MAX_LAND_MS when LATE, both waits when LOST).
max_land_t max_land_wait(max_land_take_t take, void *ctx, uint32_t *waited_ms);
