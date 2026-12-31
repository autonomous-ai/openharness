#include "faces.h"

#include <stddef.h>

ht_faces_turn_t ht_faces_welcome(ht_faces_t *f, bool chief, bool fresh, void *(*take)(void))
{
    if (f->no_room && !fresh) {   // there is no Chief here now, also where a welcome still names him: one to a greeting from before
        const bool anew = f->said && !chief;
        if (anew) f->said = false;
        return anew ? HT_FACES_ANEW : HT_FACES_STAY;
    }
    f->no_room = false;
    const bool same = chief == (fresh ? f->chief : f->said);
    f->said = chief;
    if (same) return HT_FACES_STAY;
    if (!chief) {
        if (!f->chief) return HT_FACES_STAY;   // there was no memory for his face
        f->chief = false;
        return HT_FACES_TO_TODAY;
    }
    if (!f->room) f->room = take();
    f->no_room = !f->room;
    if (f->no_room) return HT_FACES_NO_ROOM;
    f->chief = true;
    return HT_FACES_TO_CHIEF;
}
bool ht_faces_may_name(const ht_faces_t *f, bool session) { return !(session && f->no_room); }
void *ht_faces_let_go(ht_faces_t *f)
{
    if (f->chief) return NULL;
    void *room = f->room;
    f->room = NULL;
    return room;
}
ht_face_t ht_faces_shown(const ht_faces_t *f, bool update) { return f->chief && !update ? HT_FACE_CHIEF : HT_FACE_TODAY; }
ht_face_t ht_faces_touch(ht_faces_t *f, bool update, bool down)
{
    const ht_face_t shown = ht_faces_shown(f, update);
    if (down && !f->down) f->began = shown;
    f->down = down;
    if (f->began != shown) f->began = HT_FACE_NOBODY;
    return f->began;
}
void ht_faces_touch_cancel(ht_faces_t *f) { f->down = false; }
ht_face_t ht_faces_press(ht_faces_t *f, bool update) { return f->pressed = ht_faces_shown(f, update); }
ht_face_t ht_faces_release(ht_faces_t *f, bool update)
{
    const ht_face_t on = f->pressed;
    f->pressed = HT_FACE_NOBODY;
    return on == ht_faces_shown(f, update) ? on : HT_FACE_NOBODY;
}
bool ht_faces_held(const ht_faces_t *f) { return f->chief && f->pressed == HT_FACE_CHIEF; }
