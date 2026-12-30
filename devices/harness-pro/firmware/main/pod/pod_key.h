#pragma once
// Live's keys and the figures on them. No picture of a key is stored in the image: each is worked out from a few numbers, its shape, the light from above, the lamp behind it. That
// takes the Pro some 40 ms a key, so every look a key can have is worked out once after a start, in slices, and kept in PSRAM (4 MB), and so is every step of the figures (1 MB).
// Until all keys and the figures at rest are there, and where there is no room for one, it is drawn flat. The render task's alone.
#include "pod_types.h"

// Black plastic; green plastic with a lamp behind it; dark glass, for the light of who speaks.
typedef enum { POD_KEY_BLACK, POD_KEY_GREEN, POD_KEY_GLASS } pod_key_look_t;

enum {
    POD_KEY_W = 204, POD_KEY_H = 188,      // with its side: its cap stands POD_KEY_DEEP px out of the board
    POD_KEY_DEEP = 11, POD_KEY_LINE = 9,   // how far it goes in under a finger, and stays in while they are on its line
    POD_KEY_ROOM = 12,                     // how far its shadow and its glow reach out over the board: not as far as the next key
    POD_KEY_LAMPS = 16,                    // the steps of the lamp behind a green one, from dim, 0, to full
};

// The key in the rect (x, y, POD_KEY_W, POD_KEY_H) as it is `in` px deep. Returns how deep it is drawn, for what lies on it: the nearest of the depths that are kept.
int pod_key(ht_scene_t *s, int x, int y, pod_key_look_t look, unsigned lamp, int in);

// The figure of an engine around (cx, cy), on a key of this look. It moves while its agent works, and stands still else: that is all a key says of it. An engine without one has its
// mark, which nods as it works. opacity: 255, or less for an agent that is not there.
void pod_key_figure(ht_scene_t *s, int cx, int cy, const char *engine, bool works, pod_key_look_t on, unsigned opacity, uint32_t now_ms);

// Works out the next slice of what is kept, 3 ms on the Pro and 8 at most. False once all is there. Live is drawn with it from `ready` on: the keys and the figures at rest, a sixth of the
// work. The figures at work come after them, and are drawn by the player (pod_pet.h) until then.
bool pod_key_work(void);
bool pod_key_ready(void);
size_t pod_key_bytes(void);   // what they take of the PSRAM

// What a run of a scene shows, for the tests: a key's look, lamp and depth; whose figure, and whether it works.
typedef struct { pod_key_look_t look; uint8_t lamp, in; } pod_key_t;
bool pod_key_of(const ht_run_t *, pod_key_t *);
const char *pod_key_figure_of(const ht_run_t *, bool *works);
#ifndef ESP_PLATFORM
extern size_t pod_key_room;     // how much PSRAM a test leaves for them
void pod_key_forget(void);      // as after a start
#endif
