// pod_wake.h: the glass's sleep and its timed wakes (#5465).
#include "pod/pod_wake.h"

#define HOUR_MS 3600000u

pod_wake_do_t pod_wake_due(bool asleep, uint32_t now_ms, uint32_t last_activity_ms, uint32_t asleep_since_ms)
{
    if (asleep) return now_ms - asleep_since_ms >= POD_WAKE_EVERY_MS ? POD_WAKE_TIMED : POD_WAKE_STAY;
    return now_ms - last_activity_ms > POD_SLEEP_AFTER_MS ? POD_WAKE_SLEEP : POD_WAKE_STAY;
}

uint32_t pod_wake_next_ms(bool asleep, uint32_t now_ms, uint32_t last_activity_ms, uint32_t asleep_since_ms)
{
    if (pod_wake_due(asleep, now_ms, last_activity_ms, asleep_since_ms) != POD_WAKE_STAY) return 0;
    if (asleep) return POD_WAKE_EVERY_MS - (now_ms - asleep_since_ms);
    return POD_SLEEP_AFTER_MS + 1 - (now_ms - last_activity_ms);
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
