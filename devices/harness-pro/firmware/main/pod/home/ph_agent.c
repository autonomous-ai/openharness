// Agent art for a held Live tile.

#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { PET_SIDE = 260, ALT_SIDE = 280 };
// The pet, 2x, its feet on `foot`, centred on cx. An engine with no pet: its 72 px logo or the ">_" outline. Returns the top of what is drawn.
int ph_room_pet(ht_scene_t *s, const pod_model_t *m, const pod_agent_t *a, pod_scene_t scene, int cx, int foot, uint32_t now_ms, uint32_t started_ms)
{
    (void)m;
    const int side = scene == POD_SCENE_WORK_ALT ? ALT_SIDE : PET_SIDE;
    int h = pod_pet_ink_h(a->engine, scene, side, 16);
    if (!h) {
        ph_engine_logo(s, cx-36, foot-76, 72, a->engine, 0x03060B);
        return foot - 80;
    }
    int cy = foot - h / 2;
    pod_pet_snow(s, a->engine, cx - side / 2, cy - side / 2, side, now_ms);   // in season: under the pet
    pod_pet_draw_black(s, cx - side / 2, cy - side / 2, side, a->engine, scene, now_ms, started_ms, 16);   // the room is black: no warm rim (#4912)
    return foot - h - pod_pet_xmas_reach(a->engine, scene).rise;   // in season the hat's top
}
