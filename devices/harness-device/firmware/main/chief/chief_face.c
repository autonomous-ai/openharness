#include "chief_face.h"

#include "app/pod_glue.h"
#include "chief_panel.h"
#include "pod/home/ph.h"

typedef struct {
    pod_ui_t ui;
    ht_scene_t scene[2];
    int front;   // the scene of the last picture. The render task alone moves it, so a face that begins anew leaves it
} chief_face_t;
static chief_face_t *s_face;
_Static_assert(CHIEF_PARTS_MAX == HT_DAMAGE_MAX, "every part that ht_damage names");

size_t chief_face_size(void) { return sizeof *s_face; }

void chief_face_begin(void *room)
{
    s_face = room;
    pod_ui_init(&s_face->ui);
}

void chief_face_link(bool up)
{
    // Whether Chief is there was the last session's word: the light goes out. As the Pro has it (pro_app_link).
    if (!up) s_face->ui.model.chief = (struct pod_chief){.theirs = s_face->ui.model.chief.theirs};
    pod_ui_link(&s_face->ui, up);
}

bool chief_face_touch(bool down, int x, int y, uint32_t now_ms)
{
    bool changed = false;
    pod_ui_touch(&s_face->ui, down, x, y, now_ms, &changed);
    s_face->ui.dirty |= changed;
    return changed;
}

void chief_face_touch_cancel(void) { pod_ui_touch_cancel(&s_face->ui); }

bool chief_face_take(uint32_t now_ms, bool whole)
{
    const bool due = pod_ui_clock_tick(&s_face->ui, now_ms);
    if (!pod_ui_take_changed(&s_face->ui) && !due && !whole) return false;
    s_face->front ^= 1;
    ht_scene_t *scene = &s_face->scene[s_face->front];
    ht_scene_clear(scene, 0);
    pod_ui_render(&s_face->ui, scene, now_ms);
    return true;
}

uint32_t chief_face_wake_ms(uint32_t now_ms) { return pod_ui_wake_ms(&s_face->ui, now_ms); }

int chief_face_changed(bool whole, chief_part_t part[CHIEF_PARTS_MAX])
{
    ph_light_paint();
    ht_damage_t d;
    ht_damage(whole ? NULL : &s_face->scene[s_face->front ^ 1], &s_face->scene[s_face->front], &d);
    for (int i = 0; i < d.count; i++) part[i] = (chief_part_t){d.rect[i].x, d.rect[i].y, d.rect[i].w, d.rect[i].h};
    return d.count;
}

void chief_face_raster(chief_part_t p, uint16_t *out) { chief_raster(&s_face->scene[s_face->front], (ht_rect_t){p.x, p.y, p.w, p.h}, out); }
