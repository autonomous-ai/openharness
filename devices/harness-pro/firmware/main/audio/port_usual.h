// What the Pro's port mostly gives, and whether it gives that now. On 31 December 2026 the power went twice under Chief's voice at a supply that speech_power.h
// calls good. Both clips began 40 and 100 mV under what that port gave at the start of all the others, which held: something else was drawing on it just then.
// So the supply at the start of a clip is held against this port's own usual, and under it he speaks softer. Nothing here knows a voltage: each port teaches its own.
// Pure: the supply is read, the flash written and the volume set by audio_capture.c.
#pragma once

#include <stdbool.h>
#include <stdint.h>

enum {
    PORT_NEAR_MV = 25,        // no further under the usual than this is the usual
    PORT_CAREFUL = 45,        // how loud he is else: the amplifier's peaks are a fifth of those at 60
    PORT_CLIPS = 32,          // so many clips are the usual …
    PORT_KNOWN = 8,           // … and from so many on it is known
    PORT_LOW_EVERY_MS = 15 * 60 * 1000,   // a weak moment is not the usual, however much he says in it. An hour of it is: the fifth of these
    PORT_CAREFUL_MS = 60 * 60 * 1000,     // after a clip under which the supply fell
};

typedef struct {
    uint16_t begun[PORT_CLIPS];   // the supply at rest as the last clips began, mV
    uint8_t clips, at;
    uint8_t kept;                 // what the flash has of the usual
    uint16_t usual;               // an eighth of the clips began lower; 0: not known
    bool low, fell;
    int64_t low_ms, fell_ms;      // when a low one was last taken in; when the supply last fell
} port_usual_t;

void port_usual_starts(port_usual_t *, uint8_t kept);   // `kept` from the flash, 0 none
uint8_t port_usual_kept(port_usual_t *);                // for the flash: the same until the usual has moved by more than one step of it
// How loud a clip may be that begins at `mv`, where `wanted` is as loud as he should be.
unsigned port_usual_volume(const port_usual_t *, unsigned wanted, unsigned mv, int64_t now_ms);
void port_usual_begun(port_usual_t *, unsigned mv, int64_t now_ms);   // a clip did, at that
void port_usual_fell(port_usual_t *, int64_t now_ms);                 // the supply did, under a clip: the power went, or he was turned down
