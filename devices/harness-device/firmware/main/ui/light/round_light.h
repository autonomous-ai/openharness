#pragma once
// Chief's light on the round dial (round_light.c): the Pro's own (harness-pro, main/pod/home/ph_light.c), painted in a way that this chip has the memory and the time for.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Takes the memory for it: 0.8 MB of PSRAM, and 66 KB in one block inside the chip, which is as fast as the light needs. Where there is no such block that lies in PSRAM
// too, and a picture takes longer. False, and nothing is taken, where even that does not fit.
bool round_light_take(void);
bool round_light_fast(void);   // it has its block inside the chip
// Works out the light's colours and its map, once, before the first picture: it takes the dial long enough to be seen, so in a task of its own.
void round_light_make(void);
bool round_light_ready(void);

// The light is asked for by the calls of ph.h, and ph_light_paint() makes it ready to be drawn. Then, in the same task:
typedef struct { int16_t x, y, w, h; } round_light_box_t;
round_light_box_t round_light_box(void);    // where it is, in part outside the glass as it leaves
unsigned round_light_picture(void);         // another number with every picture that looks different
void ph_light_paint(void);
// Draws it into the points of `clip`, which it covers whole: dark where the light is not. The strips of a picture from the top down cost least. swap: as the panel wants its bytes.
void round_light_raster(round_light_box_t clip, uint16_t *out, bool swap);
