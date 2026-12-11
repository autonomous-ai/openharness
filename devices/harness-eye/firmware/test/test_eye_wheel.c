// The wheel's filter (core/eye_wheel.h): a level counts once it holds for 2 samples of 20 ms, so a bounce is no press
// and a press or a hold gives one down and one up (the plan's Review Focus 1).
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>

#include "core/eye_wheel.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

// Feeds n samples of one level and counts what comes out.
static void feed(eye_wheel_t *w, bool down, int n, int *downs, int *ups)
{
    for (int i = 0; i < n; i++) {
        const int e = eye_wheel_sample(w, down);
        CHECK(e == 0 || e == 1 || e == -1);
        *downs += e == 1;
        *ups += e == -1;
    }
}

int main(void)
{
    int downs = 0, ups = 0;

    // A bounce: down for one sample, then up. Nothing.
    eye_wheel_t w = {0};
    feed(&w, true, 1, &downs, &ups);
    feed(&w, false, 50, &downs, &ups);
    CHECK(downs == 0 && ups == 0);

    // Two samples down give one +1, on the second.
    w = (eye_wheel_t){0};
    CHECK(eye_wheel_sample(&w, true) == 0);
    CHECK(eye_wheel_sample(&w, true) == 1);
    CHECK(w.down);

    // Held for 200 samples (4 s, past the 3 s hold): still that one +1.
    downs = ups = 0;
    feed(&w, true, 200, &downs, &ups);
    CHECK(downs == 0 && ups == 0);

    // A one-sample bounce while held is no release.
    feed(&w, false, 1, &downs, &ups);
    feed(&w, true, 10, &downs, &ups);
    CHECK(downs == 0 && ups == 0);

    // Let go: one -1, on the second sample up, then nothing.
    CHECK(eye_wheel_sample(&w, false) == 0);
    CHECK(eye_wheel_sample(&w, false) == -1);
    CHECK(!w.down);
    feed(&w, false, 200, &downs, &ups);
    CHECK(downs == 0 && ups == 0);

    // A contact chattering every sample never settles: nothing, whichever level it starts from.
    for (int start = 0; start < 2; start++) {
        w = (eye_wheel_t){.down = start};
        downs = ups = 0;
        for (int i = 0; i < 100; i++) {
            const int e = eye_wheel_sample(&w, (i + start) % 2 == 0 ? !start : start);
            downs += e == 1;
            ups += e == -1;
        }
        CHECK(downs == 0 && ups == 0);
        CHECK(w.down == (bool)start);
    }

    // Ten presses of 3 samples each, 3 samples apart: ten downs and ten ups, in turn.
    w = (eye_wheel_t){0};
    int last = -1;
    downs = ups = 0;
    for (int p = 0; p < 10; p++) {
        for (int i = 0; i < 6; i++) {
            const int e = eye_wheel_sample(&w, i < 3);
            if (e) {
                CHECK(e == -last);   // a down, then an up, never two of one
                last = e;
            }
            downs += e == 1;
            ups += e == -1;
        }
    }
    CHECK(downs == 10 && ups == 10);

    printf("test_eye_wheel: %d checks passed\n", checks);
    return 0;
}
