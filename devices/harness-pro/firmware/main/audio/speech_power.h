// How loud the speaker may be on the port that the Pro hangs on. On 30 December 2026 a second device came onto its hub: the supply stood at 4.60 V, not 4.80,
// and the Pro restarted forty times, each time a moment after Chief began to speak. A loud voice draws about a tenth of an ampere on the average and near ten
// times that at its peaks. The port broke down under them, and with no battery all power is gone within a millisecond, before anybody can look. So the
// volume is found before the first sample leaves: from the supply at rest, and from what was borne on this port before.
// Pure: the supply is read, the flash written and the volume set by audio_capture.c.
// (Holding down the peaks alone, and leaving the rest as loud as it was, gains a single dB: the computer has pressed his voice flat already.)
#pragma once

#include <stdbool.h>
#include <stdint.h>

// Volumes as the codec has them, half a dB each. From 60 to 45 the amplifier's peaks fall to a fifth, and to 30 once more.
// At 4.68 V a voice at 60 held that evening, and at 4.65 and less it did not.
#ifndef SPEECH_MOST   // the round dial's is its own (chief_build.h)
#define SPEECH_MOST 60
#endif
enum { SPEECH_LEAST = 30, SUPPLY_GOOD_MV = 4680 };

typedef struct {
    uint8_t tries, most, lost;   // the volume of the clip that plays, 0 none; no more than this, 0 not a word; how often one took the power, up to 3
    uint16_t tries_mv, mv;       // the supply at rest as that clip began; … and as one took the power, or made it fall: 0, it never did
    uint8_t whole;               // clips heard whole on a good port since it did
    uint8_t proven;              // the loudest that was heard whole since the start
} speech_power_t;

// The flash keeps the first five, so that a start knows what the last one died of.
uint64_t speech_power_kept(const speech_power_t *);
// At a start: `kept` from the flash, and whether the start came from a loss of power. A clip that was playing then is what took it.
// True if one did.
bool speech_power_starts(speech_power_t *, uint64_t kept, bool power_lost);
// The volume for a clip at `mv` where `told` is wanted; 0: not a word is safe.
unsigned speech_power_volume(const speech_power_t *, unsigned told, unsigned mv);
// A clip begins, at this volume. True if the flash has to know first: on a weak port each time, on a good one until this has been borne since the start.
bool speech_power_begins(speech_power_t *, unsigned volume, unsigned mv);
// It is over, heard whole or cut. True if the flash is to be written.
bool speech_power_over(speech_power_t *, unsigned mv, bool whole);
// The supply falls while it plays: the next volume down, 0 where there is none and the clip ends. The next clip has SPEECH_LEAST even then: only a loss of
// power at that, on a port under SUPPLY_GOOD_MV, leaves none.
unsigned speech_power_falls(speech_power_t *, unsigned volume, unsigned mv);
