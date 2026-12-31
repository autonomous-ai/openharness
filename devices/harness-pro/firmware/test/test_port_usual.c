// What a port mostly gives (main/audio/port_usual.c), and that under it, and for an hour after a fall, Chief speaks softer.
#include <stdio.h>
#include <stdlib.h>

#include "audio/port_usual.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static port_usual_t P;
static int64_t now;
static unsigned clip(unsigned mv)   // one, ten seconds after the last; how loud it was
{
    now += 10000;
    const unsigned v = port_usual_volume(&P, 60, mv, now);
    port_usual_begun(&P, mv, now);
    return v;
}
static void starts(uint8_t kept) { now = 0; port_usual_starts(&P, kept); }

// The afternoon of 31 December: the first of a talk begins at 5.00 V, the others at 4.96 to 4.98, and two that began lower took the power. Any port, up or down from there.
static void the_afternoon(void)
{
    static const unsigned mv[] = {5000, 4973, 4969, 4976, 4973, 4975, 4975, 4975, 4970, 4974, 4976, 4976, 4966, 4975, 4979, 4970, 4969, 4974, 4974, 4975,
                                  4977, 4968, 4968, 4976, 4978, 4968, 4969, 4975, 4973, 4974, 4974, 4977, 5003, 4968, 5006, 4978, 4975, 4976, 4977, 4976,
                                  4976, 4979, 4979, 4976, 4974, 4978, 4971, 4976, 4987, 4972, 4975, 4976, 5006, 5007, 5009, 5008, 5006, 5009, 4956};
    enum { N = sizeof mv / sizeof *mv };
    for (int port = -300; port <= 400; port += 100) {
        starts(0);
        for (int i = 0; i < N; i++) CHECK(clip(mv[i] + port) == (i < PORT_KNOWN ? 45 : 60));
        CHECK(clip(4933 + port) == 45 && clip(4873 + port) == 45);
        CHECK(clip(4975 + port) == 60);
        CHECK(port_usual_volume(&P, 30, 4873 + port, now) == 30 && port_usual_volume(&P, 0, 4873 + port, now) == 0);   // softer, never louder
    }
}

// However much he says in a weak moment, it is no usual within the hour; after that it is, and the way up again is as open.
static void a_weak_moment_is_not_the_usual(void)
{
    starts(0);
    for (int i = 0; i < 40; i++) (void)clip(4975);
    int soft = 0;
    while (clip(4873) == 45) soft++;
    CHECK(soft * 10 >= 59 * 60 && soft * 10 <= 62 * 60);
    CHECK(P.usual == 4873);
    for (int i = 0; i < PORT_CLIPS; i++) CHECK(clip(4975) == 60);
    CHECK(P.usual == 4975 && clip(4873) == 45);
}

// The supply fell under a clip: an hour of care, on whatever port, and it is over by itself.
static void after_a_fall(void)
{
    starts(200);
    CHECK(clip(5000) == 60);
    port_usual_fell(&P, now);
    int soft = 0;
    while (clip(5000) == 45) soft++;
    CHECK(soft == 359);
    port_usual_fell(&P, now);
    CHECK(clip(5100) == 45);
}

// The flash: known from the first clip on after a start, and hardly ever written.
static void the_flash(void)
{
    starts(0);
    CHECK(!port_usual_kept(&P) && port_usual_volume(&P, 60, 5000, 0) == 45);
    for (int i = 0; i < PORT_KNOWN; i++) (void)clip(4978);
    const uint8_t kept = port_usual_kept(&P);
    CHECK(kept == 197);
    int writes = 0;
    uint8_t was = kept;
    for (int i = 0; i < 2000; i++) {
        (void)clip(4968 + (unsigned)(i * 7919 % 40));
        const uint8_t is = port_usual_kept(&P);
        writes += is != was;
        was = is;
    }
    CHECK(writes <= 1);
    starts(kept);
    CHECK(P.usual == 4970 && clip(4975) == 60 && clip(4933) == 45 && port_usual_kept(&P) == kept);
    for (unsigned mv = 0; mv <= 9000; mv += 50) {   // whatever a chip may say
        starts(0);
        for (int i = 0; i < 40; i++) (void)clip(mv);
        const uint8_t k = port_usual_kept(&P);
        CHECK(mv < 3010 ? !k : k == (mv >= 5550 ? 255 : (mv - 3000) / 10));
    }
}

int main(void)
{
    the_afternoon();
    a_weak_moment_is_not_the_usual();
    after_a_fall();
    the_flash();
    printf("test_port_usual: %d checks passed\n", checks);
    return 0;
}
