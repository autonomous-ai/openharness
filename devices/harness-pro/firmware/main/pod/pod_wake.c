// pod_wake.h: the lit glass's rest screen and its locked minute (#5465, #5553).
#include "pod/pod_wake.h"

#define HOUR_MS 3600000u

// The time since a stamp. One after `now` (another task's, stamped between the caller's clock read and this call) is no
// time passed, never a 49-day wrap. The activity stamp counts only while locked, and every way to be lit and locked
// stamps it (a wake, the lock, an open voice or update); the rest screen re-stamps the change every 10 min. So a
// negative difference that matters is only that.
static uint32_t since(uint32_t now_ms, uint32_t stamp_ms)
{
    const int32_t d = (int32_t)(now_ms - stamp_ms);
    return d < 0 ? 0 : (uint32_t)d;
}

pod_wake_do_t pod_wake_due(bool locked, uint32_t now_ms, uint32_t last_change_ms, uint32_t last_activity_ms)
{
    if (locked && since(now_ms, last_activity_ms) >= POD_LOCKED_AWAKE_MS) return POD_WAKE_SLEEP;
    return since(now_ms, last_change_ms) >= POD_REST_AFTER_MS ? POD_WAKE_REST : POD_WAKE_STAY;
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
