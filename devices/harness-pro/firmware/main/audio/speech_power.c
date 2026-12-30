#include "audio/speech_power.h"

enum { LOWER = 45, BETTER_MV = 100 };   // a port that gives that much more is another one, or has nobody else on it any more

uint64_t speech_power_kept(const speech_power_t *p)
{
    return p->tries | (uint64_t)p->most << 8 | (uint64_t)p->lost << 16 | (uint64_t)p->tries_mv << 24 | (uint64_t)p->mv << 40;
}

static unsigned lower(unsigned volume) { return volume > LOWER ? LOWER : volume > SPEECH_LEAST ? SPEECH_LEAST : 0; }

static void learns(speech_power_t *p, unsigned volume, unsigned mv)   // it did not bear this one
{
    p->most = (uint8_t)lower(volume);
    p->mv = (uint16_t)mv;
    p->whole = p->proven = 0;
    if (p->lost < 3) p->lost++;
}

bool speech_power_starts(speech_power_t *p, uint64_t kept, bool power_lost)
{
    *p = (speech_power_t){.tries = (uint8_t)kept, .most = (uint8_t)(kept >> 8), .lost = (uint8_t)(kept >> 16), .tries_mv = (uint16_t)(kept >> 24), .mv = (uint16_t)(kept >> 40)};
    const bool took = p->tries && power_lost;
    if (took) learns(p, p->tries, p->tries_mv);
    p->tries = 0;
    return took;
}

unsigned speech_power_volume(const speech_power_t *p, unsigned told, unsigned mv)
{
    const unsigned less = mv < SUPPLY_GOOD_MV ? (SUPPLY_GOOD_MV - mv) / 8 : 0;   // at 4.60 V ten of them, 5 dB: a third of the draw
    unsigned most = less < SPEECH_MOST - SPEECH_LEAST ? SPEECH_MOST - less : SPEECH_LEAST;
    if (p->mv && mv < (unsigned)p->mv + BETTER_MV && p->most < most) most = p->most;
    return told < most ? told : most;
}

bool speech_power_begins(speech_power_t *p, unsigned volume, unsigned mv)
{
    if (mv >= SUPPLY_GOOD_MV && volume <= p->proven) return false;
    p->tries = (uint8_t)volume;
    p->tries_mv = (uint16_t)mv;
    return true;
}

bool speech_power_over(speech_power_t *p, unsigned mv, bool whole)
{
    bool news = p->tries != 0;
    if (whole) {
        if (p->tries > p->proven) p->proven = p->tries;
        // They may have pulled the plug as it spoke, which looks the same. On a good port that is forgiven after a few clips, and more slowly the next time.
        if (p->mv >= SUPPLY_GOOD_MV && mv >= SUPPLY_GOOD_MV && ++p->whole >= (p->lost < 2 ? 3 : 30)) {
            p->mv = p->most = 0;
            news = true;
        }
    }
    p->tries = 0;
    return news;
}

unsigned speech_power_falls(speech_power_t *p, unsigned volume, unsigned mv)
{
    learns(p, volume, mv);
    return p->most;
}
