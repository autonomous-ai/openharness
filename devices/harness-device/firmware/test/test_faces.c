// Which face the dial has, for each sequence of welcomes, and whose a touch is.
#include "../main/ui/habitat/faces.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

static bool full;
static unsigned taken;
static void *take(void) { taken++; return full ? NULL : malloc(1); }
static void end(ht_faces_t *f) { free(f->room); full = false; taken = 0; }

static void no_chief(void)
{
    ht_faces_t f = {0};
    for (int i = 0; i < 3; i++) assert(ht_faces_welcome(&f, false, !i, take) == HT_FACES_STAY);
    assert(!taken && !f.room && ht_faces_shown(&f, false) == HT_FACE_TODAY && !ht_faces_let_go(&f));
    end(&f);
}
static void chief_comes_and_goes(void)
{
    ht_faces_t f = {0};
    assert(ht_faces_welcome(&f, true, true, take) == HT_FACES_TO_CHIEF && taken == 1);
    assert(ht_faces_shown(&f, false) == HT_FACE_CHIEF);
    // Every greeting that keeps the session is welcomed, and so is a cable that is back: nothing begins anew.
    assert(ht_faces_welcome(&f, true, false, take) == HT_FACES_STAY);
    assert(ht_faces_welcome(&f, true, true, take) == HT_FACES_STAY);
    assert(taken == 1 && !ht_faces_let_go(&f));
    // An update is over it, and no other page of today's.
    assert(ht_faces_shown(&f, true) == HT_FACE_TODAY && ht_faces_shown(&f, false) == HT_FACE_CHIEF);
    // A welcome without him: today's face, and the memory goes once, as the render task says.
    void *room = f.room;
    assert(ht_faces_welcome(&f, false, false, take) == HT_FACES_TO_TODAY);
    assert(ht_faces_shown(&f, false) == HT_FACE_TODAY && f.room == room);
    assert(ht_faces_welcome(&f, false, false, take) == HT_FACES_STAY);
    assert(ht_faces_let_go(&f) == room && !ht_faces_let_go(&f));
    free(room);
    assert(ht_faces_welcome(&f, true, true, take) == HT_FACES_TO_CHIEF && taken == 2);
    // Back before the render task let go: the same memory.
    room = f.room;
    ht_faces_welcome(&f, false, false, take);
    assert(ht_faces_welcome(&f, true, false, take) == HT_FACES_TO_CHIEF && f.room == room && taken == 2);
    end(&f);
}
static void no_room(void)
{
    ht_faces_t f = {0};
    full = true;
    assert(ht_faces_welcome(&f, true, true, take) == HT_FACES_NO_ROOM);
    assert(ht_faces_shown(&f, false) == HT_FACE_TODAY && !ht_faces_let_go(&f));
    // Said once and tried once a session: the face does not change under a hand because memory came free.
    full = false;
    for (int i = 0; i < 3; i++) assert(ht_faces_welcome(&f, true, false, take) == HT_FACES_STAY);
    assert(taken == 1 && ht_faces_shown(&f, false) == HT_FACE_TODAY);
    assert(ht_faces_welcome(&f, true, true, take) == HT_FACES_TO_CHIEF && taken == 2);
    end(&f);
    // The next computer has no Chief: nothing to say.
    f = (ht_faces_t){0};
    full = true;
    ht_faces_welcome(&f, true, true, take);
    assert(ht_faces_welcome(&f, false, true, take) == HT_FACES_STAY);
    end(&f);
}
static void touches(void)
{
    ht_faces_t f = {0};
    assert(ht_faces_touch(&f, false, false) == HT_FACE_TODAY);
    assert(ht_faces_touch(&f, false, true) == HT_FACE_TODAY);
    // Chief comes under the finger: the rest of the contact, and its lift, are for nobody.
    ht_faces_welcome(&f, true, true, take);
    assert(ht_faces_touch(&f, false, true) == HT_FACE_NOBODY);
    assert(ht_faces_touch(&f, false, false) == HT_FACE_NOBODY);
    assert(ht_faces_touch(&f, false, true) == HT_FACE_CHIEF && ht_faces_touch(&f, false, false) == HT_FACE_CHIEF);
    // An update comes, and is over, under one finger: that finger is nobody's to its end.
    assert(ht_faces_touch(&f, false, true) == HT_FACE_CHIEF);
    assert(ht_faces_touch(&f, true, true) == HT_FACE_NOBODY);
    assert(ht_faces_touch(&f, false, true) == HT_FACE_NOBODY && ht_faces_touch(&f, false, false) == HT_FACE_NOBODY);
    assert(ht_faces_touch(&f, true, true) == HT_FACE_TODAY && ht_faces_touch(&f, true, false) == HT_FACE_TODAY);
    // He goes under the finger; and the driver drops a contact, whose lift it swallows: the next one is new.
    assert(ht_faces_touch(&f, false, true) == HT_FACE_CHIEF);
    ht_faces_welcome(&f, false, false, take);
    assert(ht_faces_touch(&f, false, true) == HT_FACE_NOBODY);
    ht_faces_touch_cancel(&f);
    assert(ht_faces_touch(&f, false, true) == HT_FACE_TODAY);
    end(&f);
}
static void presses(void)   // of the side button
{
    ht_faces_t f = {0};
    assert(ht_faces_press(&f, false) == HT_FACE_TODAY && !ht_faces_held(&f) && ht_faces_release(&f, false) == HT_FACE_TODAY);
    // Chief comes under it: today's face, which nobody sees, hears of no release.
    assert(ht_faces_press(&f, false) == HT_FACE_TODAY);
    ht_faces_welcome(&f, true, true, take);
    assert(!ht_faces_held(&f) && ht_faces_release(&f, false) == HT_FACE_NOBODY);
    assert(ht_faces_press(&f, false) == HT_FACE_CHIEF && ht_faces_held(&f) && ht_faces_release(&f, false) == HT_FACE_CHIEF);
    assert(!ht_faces_held(&f) && ht_faces_release(&f, false) == HT_FACE_NOBODY);   // it is over
    // An update's page has today's button. One that comes under a press gets no release; held on, what the press began on Chief's face is his still.
    assert(ht_faces_press(&f, true) == HT_FACE_TODAY && ht_faces_release(&f, true) == HT_FACE_TODAY);
    assert(ht_faces_press(&f, true) == HT_FACE_TODAY && !ht_faces_held(&f) && ht_faces_release(&f, false) == HT_FACE_NOBODY);
    assert(ht_faces_press(&f, false) == HT_FACE_CHIEF && ht_faces_held(&f) && ht_faces_release(&f, true) == HT_FACE_NOBODY);
    // His face goes under it.
    assert(ht_faces_press(&f, false) == HT_FACE_CHIEF);
    ht_faces_welcome(&f, false, false, take);
    assert(!ht_faces_held(&f) && ht_faces_release(&f, false) == HT_FACE_NOBODY);
    end(&f);
}
int main(void)
{
    no_chief();
    chief_comes_and_goes();
    no_room();
    touches();
    presses();
    puts("faces: every order of welcomes, no memory, an update over it and whose a touch or a press is PASS");
}
