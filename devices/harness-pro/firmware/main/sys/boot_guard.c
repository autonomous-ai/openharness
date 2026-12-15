// boot_guard.h: the boot-loop guard's count and action (#5470).
#include "boot_guard.h"

uint32_t bg_next(bool valid, uint32_t count, bg_end_t prev)
{
    if (!valid || prev == BG_END_CLEAN) return 0;
    if (prev == BG_END_BROWNOUT || prev == BG_END_USJ) return count;
    return count == UINT32_MAX ? count : count + 1;
}

uint32_t bg_usj_next(bool valid, uint32_t streak, bg_end_t prev)
{
    if (!valid) streak = 0;
    if (prev == BG_END_BROWNOUT) return streak;
    if (prev != BG_END_USJ) return 0;
    return streak == UINT32_MAX ? streak : streak + 1;
}

bg_act_t bg_act(uint32_t count, bool other_valid)
{
    if (count < BG_LIMIT) return BG_STAY;
    return other_valid ? BG_FALLBACK : BG_HOLD;
}
