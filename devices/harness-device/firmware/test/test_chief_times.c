// What the dial's log says of Chief's screens (chief_times.h).
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "chief_times.h"

int main(void)
{
    ht_chief_times_t t = {0}, left;
    char rest[8] = "chief", live[8] = "live";   // a name is told by its letters
    // The first screen: there is none that was left.
    assert(!ht_chief_times_on(&t, rest, 1000, &left));
    ht_chief_times_drew(&t, 30000, 35000);
    ht_chief_times_drew(&t, 10000, 41000);
    assert(!ht_chief_times_on(&t, "chief", 1500, &left));   // still the same
    // Its times, as it is left.
    assert(ht_chief_times_on(&t, live, 2000, &left));
    assert(!strcmp(left.screen, "chief") && left.pictures == 2 && left.raster_us == 40000 && left.raster_max_us == 30000 && left.all_us == 76000 && left.all_max_us == 41000);
    // One that nothing was drawn of has none.
    assert(!ht_chief_times_on(&t, "chief", 2100, &left));

    // The memory, once for each screen since the dial's start, after two seconds of it, and not while his light is still being made.
    assert(!ht_chief_times_settled(&t, 4099, false));
    assert(!ht_chief_times_settled(&t, 4100, true));
    assert(ht_chief_times_settled(&t, 4200, false));
    assert(!ht_chief_times_settled(&t, 4300, false));
    ht_chief_times_on(&t, "listen", 5000, &left);
    assert(!ht_chief_times_settled(&t, 5100, false) && ht_chief_times_settled(&t, 7000, false));
    ht_chief_times_on(&t, "chief", 8000, &left);
    assert(!ht_chief_times_settled(&t, 20000, false));      // said before
    // The clock comes round.
    ht_chief_times_on(&t, "decisions", 0xFFFFFF00u, &left);
    assert(!ht_chief_times_settled(&t, 0xFFFFFFF0u, false) && ht_chief_times_settled(&t, 1800, false));
    // More screens than there is room for: they are not said again and again.
    const char *more[] = {"a", "b", "c", "d", "e", "f", "g", "h", "i"};
    int said = 0;
    for (int round = 0; round < 2; round++) for (int i = 0; i < 9; i++) {
        ht_chief_times_on(&t, more[i], 10000, &left);
        said += ht_chief_times_settled(&t, 13000, false);
    }
    assert(said == HT_CHIEF_SCREENS - 3);
    puts("chief times: ok");
    return 0;
}
