#include "audio/port_usual.h"

#include <string.h>

enum { STEP_MV = 10, FROM_MV = 3000 };   // the flash has one byte for it: 1 is 3.01 V, 255 is 5.55

static bool low(const port_usual_t *p, unsigned mv) { return p->usual && mv + PORT_NEAR_MV < p->usual; }

static void learns(port_usual_t *p)
{
    if (p->clips < PORT_KNOWN) return;
    uint16_t up[PORT_CLIPS];
    for (int i = 0; i < p->clips; i++) {
        int k = i;
        for (; k && up[k - 1] > p->begun[i]; k--) up[k] = up[k - 1];
        up[k] = p->begun[i];
    }
    p->usual = up[p->clips / 8];
}

void port_usual_starts(port_usual_t *p, uint8_t kept)
{
    memset(p, 0, sizeof *p);
    if (!kept) return;
    p->kept = kept;
    p->usual = (uint16_t)(FROM_MV + kept * STEP_MV);
    p->clips = PORT_CLIPS;
    for (int i = 0; i < PORT_CLIPS; i++) p->begun[i] = p->usual;
}

uint8_t port_usual_kept(port_usual_t *p)
{
    if (p->usual <= FROM_MV) return p->kept;
    const int is = (p->usual - FROM_MV) / STEP_MV, by = is - p->kept;
    if (is && (!p->kept || by > 1 || by < -1)) p->kept = (uint8_t)(is > 255 ? 255 : is);
    return p->kept;
}

unsigned port_usual_volume(const port_usual_t *p, unsigned wanted, unsigned mv, int64_t now_ms)
{
    const bool as_ever = p->usual && !low(p, mv) && !(p->fell && now_ms - p->fell_ms < PORT_CAREFUL_MS);
    return as_ever || wanted < PORT_CAREFUL ? wanted : PORT_CAREFUL;
}

void port_usual_begun(port_usual_t *p, unsigned mv, int64_t now_ms)
{
    if (low(p, mv)) {
        if (p->low && now_ms - p->low_ms < PORT_LOW_EVERY_MS) return;
        p->low = true;
        p->low_ms = now_ms;
    }
    p->begun[p->at] = (uint16_t)mv;
    p->at = (uint8_t)((p->at + 1) % PORT_CLIPS);
    if (p->clips < PORT_CLIPS) p->clips++;
    learns(p);
}

void port_usual_fell(port_usual_t *p, int64_t now_ms)
{
    p->fell = true;
    p->fell_ms = now_ms;
}
