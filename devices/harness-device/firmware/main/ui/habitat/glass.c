#include "glass.h"

static uint32_t least(uint32_t a, uint32_t b) { return a < b ? a : b; }

void ht_glass_link(ht_glass_t *g, bool up, uint32_t now)
{
    if (g->linked && !up) {
        g->gone = now;
        if (g->heard) g->lit = now;   // lit untouched for hours: the five minutes start here
    }
    g->linked = up;
}
void ht_glass_session(ht_glass_t *g, uint32_t now)
{
    if (g->heard) g->lit = now;   // the daemon started again: time for its word to come, not dark at once
    g->heard = g->locked = false;
}
bool ht_glass_wake(ht_glass_t *g, bool dark)
{
    const bool repeated = !g->heard;
    g->heard = true;
    g->locked = false;
    return dark && !(g->off && repeated);
}
void ht_glass_lock(ht_glass_t *g)
{
    g->heard = g->locked = true;
    g->off = false;   // dark by the lock from here on: the unlock lights it
}
void ht_glass_alert(ht_glass_t *g, uint32_t now)
{
    if (g->heard) g->lit = now;
}
ht_glass_due_t ht_glass_due(ht_glass_t *g, uint32_t now, uint32_t idle, bool dark)
{
    if (dark) {
        // Gone this long, a glass the person turned off is dark as any other: the link lights it.
        if (g->off && !g->linked && now - g->gone > HT_GLASS_IDLE_MS) g->off = false;
        return HT_GLASS_STAY;
    }
    const uint32_t quiet = g->lit ? least(idle, now - g->lit) : idle;
    if (g->locked) return quiet >= HT_GLASS_LOCKED_MS ? HT_GLASS_SLEEP : HT_GLASS_STAY;
    if (!g->linked || !g->heard) return quiet > HT_GLASS_IDLE_MS ? HT_GLASS_SLEEP : HT_GLASS_STAY;
    return !g->rest && !g->chief && least(quiet, now - g->news) >= HT_GLASS_REST_MS ? HT_GLASS_REST : HT_GLASS_STAY;
}
void ht_glass_shift(uint32_t minute, int *dx, int *dy)
{
    *dx = (int)(minute * 7 % 25) - 12;
    *dy = (int)(minute * 5 % 23) - 11;
}
