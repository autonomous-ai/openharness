#include "core/eye_wheel.h"

int eye_wheel_sample(eye_wheel_t *w, bool raw_down)
{
    // `same` counts the samples in a row at the other level; one back at the settled level starts it over, so only a
    // level held for 2 samples (20-40 ms, longer than a contact's bounce) is a change.
    if (raw_down == w->down) {
        w->same = 0;
        return 0;
    }
    if (++w->same < 2) return 0;
    w->same = 0;
    w->down = raw_down;
    return raw_down ? 1 : -1;
}
