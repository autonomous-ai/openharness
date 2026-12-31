#pragma once
// Chief's light on the round dial (round_light.c): the Pro's own (harness-pro, main/pod/home/ph_light.c), painted in a way that this chip has the memory and the time for.
// It is asked for by the calls of ph.h, and drawn with its scene, strip by strip. Until it is ready a scene has none.
#include <stdbool.h>
#include <stdint.h>

enum { LIGHT_PIECES = 4 };

// Takes the memory for it: 0.9 MB of PSRAM, and 68 KB inside the chip, in LIGHT_PIECES pieces, which is as fast as the light needs. A piece that has no
// block there lies in PSRAM too, and a picture takes longer. False, and nothing is taken, where even that does not fit.
bool round_light_take(void);
int round_light_inside(void);   // how many of its pieces are inside the chip: LIGHT_PIECES is all
// Works out the light's colours and its maps, once, before the first picture: it takes the dial long enough to be seen, so in a task of its own.
void round_light_make(void);
bool round_light_ready(void);
// For pod_key.c: points from..to of row y of the ring on a key, at twice its size on the glass. out[0] is the row's point 0.
void round_light_key_row(uint16_t *out, int y, int from, int to);
