#include "pod/pod_wake.h"

#define HOUR_MS 3600000u

bool pod_wake_dark(bool locked, uint32_t now_ms, uint32_t last_activity_ms)
{
    // A stamp after `now` (another task's, between the caller's clock read and this call) is no time passed, never a 49-day wrap.
    // It counts only while locked, and every way to be lit and locked stamps it: a wake, the lock, an open voice or update.
    return locked && (int32_t)(now_ms - last_activity_ms) >= (int32_t)POD_LOCKED_AWAKE_MS;
}

bool pod_wake_hour(pod_wake_hour_t *h, bool awake, uint32_t now_ms, unsigned *minutes)
{
    if (!h->started) {
        *h = (pod_wake_hour_t){.started = true, .awake = awake, .hour_start_ms = now_ms, .last_ms = now_ms};
        return false;
    }
    if (h->awake) h->awake_ms += now_ms - h->last_ms;   // the step just ended counts as it was
    h->awake = awake;
    h->last_ms = now_ms;
    if (now_ms - h->hour_start_ms < HOUR_MS) return false;
    *minutes = (h->awake_ms + 30000u) / 60000u;   // to the nearest minute
    h->hour_start_ms = now_ms;
    h->awake_ms = 0;
    return true;
}
