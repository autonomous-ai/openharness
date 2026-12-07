// pro_button_filter.h: the side button's level becomes "down" by the board's active level, then debounces. Host-only.
#include <assert.h>
#include <stdio.h>

#include "board/pro_button_filter.h"

int main(void)
{
    assert(pro_button_raw_down(1, 1));                      // V3: active-high, pressed reads 1
    assert(!pro_button_raw_down(0, 1));
    assert(pro_button_raw_down(0, 0));                      // an active-low board: pressed reads 0
    assert(!pro_button_raw_down(1, 0));

    pro_button_filter_t held = {0};
    for (uint32_t t = 0; t <= 2000; t += 20) {
        bool down = pro_button_sample(&held, pro_button_raw_down(1, 1), t);
        assert(down == (t >= 80));                          // down only after the 80 ms debounce
    }

    pro_button_filter_t rest = {0};
    for (uint32_t t = 0; t <= 2000; t += 20)
        assert(!pro_button_sample(&rest, pro_button_raw_down(0, 1), t)); // V3 at rest reads 0: never down

    printf("test_pro_button: ok\n");
    return 0;
}
