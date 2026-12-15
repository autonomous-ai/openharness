// The boot-loop guard (#5470), its pure half: how many boots in a row ended abnormally before they were ever good, and
// what to do about it. The count lives in RTC memory (last_words.c) behind a magic, so a power-on, which leaves it as
// garbage, starts it at zero; the boot that becomes good (fw_confirm_due held) sets it to zero at that moment.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define BG_LIMIT 3u   // three quick abnormal boots in a row: 0.1.36 looped every 1.8 s, and nothing else did so

typedef enum {
    BG_END_CLEAN,      // a restart on purpose: an OTA, esptool's reset, a reflash, a power-on's own boot
    BG_END_ABNORMAL,   // a panic, a watchdog, a CPU lockup, an unknown reset
    BG_END_BROWNOUT,   // the power, not the image: neither counts nor clears
    BG_END_USJ,        // usj.reset, the USB block's fault on every image (#4851): neither counts nor clears; its own streak
} bg_end_t;

typedef enum { BG_STAY, BG_FALLBACK, BG_HOLD } bg_act_t;

// The count for this boot: from the stored one (valid: its magic held) and how the boot before it ended.
uint32_t bg_next(bool valid, uint32_t count, bg_end_t prev);
// boot.fallback at BG_LIMIT: the other OTA slot if it holds a valid image, else the hold (one plain screen line).
bg_act_t bg_act(uint32_t count, bool other_valid);

// The usj.reset streak, kept beside the count: usj.resets in a row, cleared like the count by a good boot, a clean or an
// abnormal end; a brownout leaves it. Three or more are their own kind in the boot line, so a loop of them shows.
#define BG_USJ_STREAK 3u
uint32_t bg_usj_next(bool valid, uint32_t streak, bg_end_t prev);
static inline bool bg_usj_streak(uint32_t streak) { return streak >= BG_USJ_STREAK; }
