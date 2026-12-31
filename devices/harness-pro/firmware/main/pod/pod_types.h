#pragma once
// Types Pod shares with the dial's generated pets (pets.h). They match the round dial's terminal.h field for
// field, except that ht_cell_frame_t adds the two patch fields the dial lacks (scripts/prune_pets.py pads the
// imported frames with NULL, NULL); the Pro's terminal.h has neither. ht_cell_at is implemented in pod_draw.c.
#include <stdbool.h>
#include <stdint.h>
#include "terminal.h"
#include "engine_logos.h"

enum { HT_CELL_COLS_MAX = 480 };   // the widest frame the rasters unpack a row of (the builder's props: 259)
#ifdef POD_PETS_DIAL   // the round dial's Chief draws the pets that are in its image already (its terminal.h): the same cells, with no patch
typedef struct { uint16_t cols; uint8_t rows, cell; const uint16_t *palette; const uint8_t *cells; const uint16_t *row_at; } ht_cell_frame_t;
static inline const uint8_t *ht_cell_patch(const ht_cell_frame_t *f, int row) { (void)f; (void)row; return 0; }
#else
typedef struct {
    uint16_t cols, rows;
    uint8_t cell;
    const uint16_t *palette;   // panel byte order
    const uint8_t *cells;
    const uint16_t *row_at;
    // An edge patch (#4912), NULL when there is none (patch_at is then NULL too). Same format as packed cells: each
    // row is (skip, count) byte pairs, each followed by count non-zero palette indices; patch_at[r] is where row r
    // starts. A patch index replaces the cell's index, and it is non-zero only where the cell is non-zero.
    const uint8_t *patch;
    const uint16_t *patch_at;
} ht_cell_frame_t;
static inline const uint8_t *ht_cell_patch(const ht_cell_frame_t *f, int row) { return f->patch ? f->patch + f->patch_at[row] : 0; }   // that row's
#endif

typedef struct { uint16_t w, h; const uint16_t *px; const uint8_t *a; } ht_icon_t;

uint8_t ht_cell_at(const ht_cell_frame_t *frame, int col, int row);

// One pre-rendered logo: size x size RGB565 in native order (ht_pro_image wants native) plus alpha8, from
// scripts/pod_gen_logos.py. Pod never scales a logo at runtime: it draws one of the sizes in pod_logo_sizes.
typedef struct { uint16_t size; const uint16_t *px; const uint8_t *a; } pod_logo_t;
// light: the art is pale enough to vanish on white glass, so it sits on a dark chip / cover. logos: one per pod_logo_sizes.
typedef struct { const char *engine; bool light; const pod_logo_t *logos; } pod_mark_t;
extern const pod_mark_t pod_marks[];
extern const unsigned pod_mark_count;
const pod_mark_t *pod_mark(const char *engine);
