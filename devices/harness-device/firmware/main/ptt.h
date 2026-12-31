// The dial's two keys: the side button (BOOT, GPIO0) and, where there is one, the PWR key. ptt.c says what each does.
// Held at power-on, BOOT is the factory reset (board.c).
#pragma once

// Start their task. Call after the UI and the codec are up.
void ptt_start(void);
