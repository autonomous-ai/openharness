#include "pod/round_pet.h"

#include <string.h>

#include "pod/pod_key.h"
#include "pod/pod_pet.h"

void round_pet(ht_scene_t *s, int cx, int cy, const char *engine, bool listens, uint32_t now, uint32_t since)
{
    enum { RUNS = 10, WIDE = 132, SIDE = 106 };   // as large as the round glass takes: Claude's is wide
    const int first = s->count;
    if (engine) {
        const int side = !strcmp(engine, "claude") ? WIDE : SIDE, x = cx - side / 2, y = cy - side / 2;
        if (listens) pod_pet_draw_flat(s, x, y, side, engine, POD_SCENE_LISTEN, now, 0, 0x000000, 8);   // the glass is as good as black: a frame is made smaller once
        else pod_pet_draw_black(s, x, y, side, engine, POD_SCENE_SEND, now, now - since, 8);
    }
    while (s->count < first + RUNS && s->count < HT_RUNS) pod_key_nothing(s);
}
