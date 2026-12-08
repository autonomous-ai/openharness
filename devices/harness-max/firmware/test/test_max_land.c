// The wait for an in-flight PPA turn (main/display/max_land.c): landed, late in the grace, or lost.
// Built alone: cc ... -I main/display main/display/max_land.c this.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#include "max_land.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// A turn that lands on the `lands_on`th take (1-based; 0: never), recording each take's ms.
typedef struct {
    int lands_on, calls;
    uint32_t ms[4];
} fake_turn_t;

static bool take(void *ctx, uint32_t ms)
{
    fake_turn_t *t = ctx;
    CHECK(t->calls < 4);
    t->ms[t->calls++] = ms;
    return t->calls == t->lands_on;
}

static void test_landed(void)
{
    fake_turn_t t = {.lands_on = 1};
    uint32_t waited = 99;
    CHECK(max_land_wait(take, &t, &waited) == MAX_LAND_LANDED);
    CHECK(t.calls == 1 && t.ms[0] == 250);
    CHECK(waited == 0);
}

static void test_late(void)
{
    fake_turn_t t = {.lands_on = 2};
    uint32_t waited = 0;
    CHECK(max_land_wait(take, &t, &waited) == MAX_LAND_LATE);
    CHECK(t.calls == 2 && t.ms[0] == 250 && t.ms[1] == 750);
    CHECK(waited == 250);
}

static void test_lost(void)
{
    fake_turn_t t = {.lands_on = 0};
    uint32_t waited = 0;
    CHECK(max_land_wait(take, &t, &waited) == MAX_LAND_LOST);
    CHECK(t.calls == 2 && t.ms[0] == 250 && t.ms[1] == 750);
    CHECK(waited == 1000);
}

int main(void)
{
    test_landed();
    test_late();
    test_lost();
    printf("test_max_land: %d checks passed\n", checks);
    return 0;
}
