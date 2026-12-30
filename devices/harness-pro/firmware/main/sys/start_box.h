// The steps of a start, one after the other with a pause between them, and how far the start before this one got.
//
// Put on over 0.1.6428, 0.1.6430 took the board's supply down twice, 2.27 s after the restart and with no word (2026-12-30). The best guess: a
// restart resets the CPUs alone, so I2S and both codecs ran on from the image before, the light came up at full with the panel, and what the
// port gives was not enough for all of it. So what was left on goes off first (audio_quiet, pro_backlight_enable), the light comes up last and
// slowly, and each step is said to the computer before it begins, whose port stays open through a restart, and kept in flash, as a loss of
// power clears the RTC memory that crash_record.c writes to. When the cause is known the pauses and this record can go; the order stays.
#pragma once

typedef enum { START_NONE, START_PANEL, START_MIC, START_SPEAKER, START_LIGHT, START_APP, START_CABLE, START_UP, START_STEPS } start_step_t;

// Once the flash is up (config_store_init). `found`: what audio_quiet found on, for the report.
void start_box_open(const char *found);
// This step is next: after a pause, and with the supply as the one before has left it. The cable and the end wait for nothing.
void start_step(start_step_t);
// Once, at the first session: every step's time and supply, and the last step of a start before this one that did not come to its end.
void start_box_report(void);
