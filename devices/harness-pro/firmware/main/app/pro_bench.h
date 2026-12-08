// The beep bench (#4851), built only with `idf.py -DPRO_BEEP_BENCH=1 build`: a screen of two buttons, Play and Stop, in
// place of Pod. Play loops the product's notification beep one step at a time (audio_bench_beep), each step logged and
// crumbed before it runs, until Stop; the serial log then names the step that hangs board V3. Everything else (cable,
// update, sleep, the side button) stays the product's.
#pragma once

#include <stdbool.h>

#include "terminal.h"

typedef enum { PRO_BENCH_NONE, PRO_BENCH_PLAY, PRO_BENCH_STOP } pro_bench_button_t;
typedef enum { PRO_BENCH_KEEP, PRO_BENCH_START, PRO_BENCH_HALT } pro_bench_action_t;

#define PRO_BENCH_RUNNING_TEXT "Beeping every second"
#define PRO_BENCH_STOPPED_TEXT "Stopped"

// Under pro_app's lock.
typedef struct {
    bool running;                 // Play was tapped last: the loop runs (after a Stop it ends its beep in progress)
    bool held;                    // a contact is down
    pro_bench_button_t pressed;   // the button under that contact's first point
} pro_bench_t;

// A button's box on the glass; PRO_BENCH_NONE: an empty box.
ht_rect_t pro_bench_button_rect(pro_bench_button_t button);
pro_bench_button_t pro_bench_hit(int x, int y);
// One touch sample. A tap acts on its release, inside the button its press landed on: Play when stopped starts the
// loop, Stop when running ends it; anything else keeps the state.
pro_bench_action_t pro_bench_touch(pro_bench_t *b, bool down, int x, int y);
// The bench screen, over a cleared scene.
void pro_bench_draw(const pro_bench_t *b, ht_scene_t *scene);

// Device only, with no lock held: carry out a tap's action on the bench task.
void pro_bench_apply(pro_bench_action_t action);
