// Which of the dial's two faces is on the glass, and whose a touch or a press of the button is: today's, or Chief's, which a computer that has him asks for in its welcome.
// Pure C11, under the display lock. ui_habitat.c acts on what this says.
#pragma once
#include <stdbool.h>

typedef enum { HT_FACE_TODAY, HT_FACE_CHIEF, HT_FACE_NOBODY } ht_face_t;
typedef enum { HT_FACES_STAY, HT_FACES_TO_CHIEF, HT_FACES_TO_TODAY, HT_FACES_NO_ROOM, HT_FACES_ANEW } ht_faces_turn_t;
typedef struct {
    bool said;         // the last welcome named Chief
    bool chief;        // the dial has his face. Only a welcome without him ends that: not his going, nor the cable's
    void *room;        // his face's memory. It outlives `chief` until the render task has let go of what it draws
    bool no_room;      // this session had no memory for his face
    bool down;         // a finger is on the glass,
    ht_face_t began;   // on this face; nobody's once another one came under it
    ht_face_t pressed; // the face that the side button went down on, nobody's once it is up
} ht_faces_t;

// A welcome: whether it names Chief, and whether a session begins with it. `take` is asked for the memory, once a session where there is none: his
// face never comes later under a hand, as some memory came free. With none the dial greets again and does not name him (ht_faces_may_name): the
// computer then takes it for one with today's face alone. HT_FACES_ANEW: the welcome that answers that, with which the session begins anew.
ht_faces_turn_t ht_faces_welcome(ht_faces_t *, bool chief, bool fresh, void *(*take)(void));
// Whether a greeting may name Chief: not where this session had no memory for him, until the cable goes.
bool ht_faces_may_name(const ht_faces_t *, bool session);
// The memory that nothing needs any more, once; else NULL. For the render task between two pictures.
void *ht_faces_let_go(ht_faces_t *);
// The face on the glass. An update's pages are today's, over whichever face there is.
ht_face_t ht_faces_shown(const ht_faces_t *, bool update);
// Whose this sample of a touch is.
ht_face_t ht_faces_touch(ht_faces_t *, bool update, bool down);
// The driver dropped the contact and swallows its lift: the next sample begins a new one.
void ht_faces_touch_cancel(ht_faces_t *);
// The side button. Whose a press is; and whose its release: the same face's, or nobody's where another one came meanwhile.
ht_face_t ht_faces_press(ht_faces_t *, bool update);
ht_face_t ht_faces_release(ht_faces_t *, bool update);
// It is held, and Chief's face, which is there still, has the press: also under an update, as a talk may be open there.
bool ht_faces_held(const ht_faces_t *);
