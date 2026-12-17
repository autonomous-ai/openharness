// The round 466 face for the STT test: the dial's CO5300 panel, a PSRAM frame, and text in the dial's own
// fixed-cell fonts (../firmware/main/ui/habitat/fonts.c: Geist Mono for Latin-1, Geist for Vietnamese).
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define SCREEN_W 466
#define SCREEN_H 466

typedef enum { FONT_16, FONT_20, FONT_28 } screen_font_t;   // cells 10x22, 12x28, 17x38

// Panel and frame. Call after board_detect() (the panel's reset pin comes from it).
void screen_init(void);

int screen_cell_w(screen_font_t f);
int screen_cell_h(screen_font_t f);

// Drawing goes to the frame; screen_flush() sends the whole frame to the panel. One task draws.
void screen_clear(uint16_t rgb565);
void screen_fill(int x, int y, int w, int h, uint16_t rgb565);
// UTF-8, at most max_cells characters; a character no font has is drawn as '?'. Returns cells drawn.
int screen_text(int x, int y, screen_font_t f, uint16_t fg, uint16_t bg, const char *utf8, int max_cells);
void screen_text_center(int y, screen_font_t f, uint16_t fg, uint16_t bg, const char *utf8);
void screen_flush(void);

// Characters in a UTF-8 string.
int screen_cells(const char *utf8);
// The x range inside the round face for a band [y, y + h), less margin on each side.
void screen_chord(int y, int h, int margin, int *x0, int *x1);
// One wrapped line of at most max_cells characters from s: its length in bytes, broken at a space when it
// can be, or at a newline. *next is where the line after it starts (spaces skipped). NULL when s is spent.
int screen_take_line(const char *s, int max_cells, const char **next);
