#pragma once
// Live's keys, the figures on them and the ring of light on one of them (docs/live-talk.md, "How it looks"). They are pictures that were made on a computer and come packed in the
// image (scripts/gen_live_art.py). What lies on a key is mixed with it as light is: a figure stands on its cap with a soft shadow. The round dial's
// keys are of black glass, and green.
#include "pod_types.h"

#ifdef POD_KEY_ROUND   // the round dial's: discs on a bare plate, each drawn where a view wants it
enum { POD_KEY_W = 150, POD_KEY_H = 150, POD_KEY_FACE = 82, POD_KEY_LAMPS = 8 };
#else
enum {
    POD_KEY_W = 232, POD_KEY_H = 210,   // a key's place. Nine of them meet, with no gap between two
    POD_KEY_FACE = 88,                  // from its top to the middle of the key's face, which is what a key's things are measured from
    POD_KEY_LAMPS = 16,                 // the steps of the lamp in a green one, from dim, 0, to full
};
#endif
typedef enum { POD_KEY_UP, POD_KEY_HALF, POD_KEY_DOWN, POD_KEY_RING } pod_key_depth_t;   // RING: down, with light around its foot, on the Pro alone

// Unpacks all of it into PSRAM, once, in a task of its own as the Pro starts: 0.7 s there. Until it is `ready` nothing of Live can be drawn.
void pod_key_unpack(void);
bool pod_key_ready(void);

// Each of these adds a fixed number of runs, empty ones where it shows nothing: so a picture in which one thing changes is drawn anew there and nowhere else (ht_damage).

// The plate that the keys stand in, with nine ivory ones at rest: its rows from .. from + h, at y. One run.
void pod_key_plate(ht_scene_t *s, int y, int h, int from);
// The plate's edge at y, under which keys go: its shadow on what lies below it, or above where it is the lower edge. much: 0 .. 255 of it. One run.
void pod_key_shade(ht_scene_t *s, int y, bool below, unsigned much);
// The light of a green key that is out of sight under that edge. x: the left of its place. One run.
void pod_key_glow(ht_scene_t *s, int x, int y, bool below, unsigned much);
// What the place at (x, y) shows that the plate does not: a key that is pressed, or `green` round its foot, 0 .. 255 of it, or one that `moves` over the plate to another place. Two runs. Returns how many px its face is down.
// POD_KEY_ROUND: the key itself, those at rest too, with its shadow, which falls on keys below it that were drawn before: the upper ones first.
int pod_key(ht_scene_t *s, int x, int y, pod_key_depth_t depth, unsigned green, unsigned lamp, bool moves);
// The figure of an engine around the middle of a face. It moves while its agent works, and stands still else: that is all a key says of it. An engine without one has its mark, which nods
// as it works; the last of them is for engines that nobody knows. green: how much of that, 0 .. 255, its key shows. much: 0 .. 255 of the figure. One run.
void pod_key_figure(ht_scene_t *s, int cx, int cy, const char *engine, bool works, unsigned green, unsigned much, uint32_t now_ms);
// A picture of light, added to what is there at half its size: `much` of it, 0 .. 255. One run.
void pod_key_light(ht_scene_t *s, int cx, int cy, const ht_pro_bitmap_t *picture, unsigned much);
void pod_key_nothing(ht_scene_t *s);   // one empty run

// What the key shows whose place has its corner at (x, y), read from the runs of a scene, for the tests. figure: its engine, "" for one that nobody knows, NULL for none. green, much, light: how
// much there is of the green, of the figure and of the ring, of 255.
typedef struct { pod_key_depth_t depth; bool works; uint8_t green, lamp, much, light; const char *figure; } pod_key_t;
pod_key_t pod_key_read(const ht_scene_t *, int x, int y);
unsigned pod_key_read_glow(const ht_scene_t *, int x, int y, bool below);   // how much light comes out there
unsigned pod_key_read_shade(const ht_scene_t *, int y, bool below);
#ifndef ESP_PLATFORM
void pod_key_forget(void);   // as before it is unpacked
#endif
