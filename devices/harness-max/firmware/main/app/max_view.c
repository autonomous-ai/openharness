#include "max_view.h"

#include "max_app_icons.h"
#include "max_fonts.h"
#include "pro_canvas.h"

// v5's tokens.
#define GROUND 0x000000
#define INK 0xEAEAF0
#define DIM 0xADA6AD
#define LINE 0x16161C
#define LAVENDER 0xC6AAEF
#define TILE_BORDER 0x2A2A32
#define TILE_FILL 0x0B0B0E

#define UNLINKED_TILE 120
#define UNLINKED_GAP 40
#define APP_X 40
#define APP_ICON_Y 104
#define APP_ICON 104
#define APP_NAME_Y 232
#define APP_NAME_W 220
#define COLUMN_LINE_X 272
#define RIGHT_LINE_X 1744
#define EMPTY_Y 200

static const char NOT_CONNECTED[] = "Not connected", NO_AGENTS[] = "No agents yet";

// The Harness tile at side S: a rounded square in the border colour, its fill inset 2 px, and the "H" cell centred.
// The Pro's one-pixel stroke run cannot draw v5's 2 px inset border, so it is two rects.
static void harness_tile(ht_scene_t *s, int x, int y, int S, const ht_pro_font_t *h_face)
{
    const int radius = (24 * S + 50) / 100;   // v5's 24 % of the side, rounded
    ht_pro_rect_aa(s, x, y, S, S, radius, ht_rgb(TILE_BORDER));
    ht_pro_rect_aa(s, x + 2, y + 2, S - 4, S - 4, radius - 2, ht_rgb(TILE_FILL));
    const int hw = ht_pro_width(h_face, "H");
    ht_pro_text(s, x + (S - hw) / 2, y + (S - h_face->height) / 2, hw, h_face, ht_rgb(LAVENDER), "H");
}

static void unlinked(ht_scene_t *s)
{
    const int tw = ht_pro_width(&mx_sb_52, NOT_CONNECTED);
    const int x0 = (HT_WIDTH - (UNLINKED_TILE + UNLINKED_GAP + tw)) / 2;
    harness_tile(s, x0, (HT_HEIGHT - UNLINKED_TILE) / 2, UNLINKED_TILE, &mx_bd_50);
    // The text cell, not its ink, is centred: as the mockup's flex row centres the line box.
    ht_pro_text(s, x0 + UNLINKED_TILE + UNLINKED_GAP, (HT_HEIGHT - mx_sb_52.height) / 2, tw, &mx_sb_52, ht_rgb(DIM),
                NOT_CONNECTED);
}

static void app_column(ht_scene_t *s, const max_screen_t *screen)
{
    if (screen->app_id && !screen->app_id[0]) {
        harness_tile(s, APP_X, APP_ICON_Y, APP_ICON, &mx_bd_44);
    } else {
        // An app with no baked icon shows its name alone (PM decision 6 on the plan).
        const max_app_icon_t *icon = max_app_icon(screen->app_id);
        if (icon) {
            const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
            ht_pro_image(s, APP_X, APP_ICON_Y, &b);
        }
    }
    ht_pro_text(s, APP_X, APP_NAME_Y, APP_NAME_W, &mx_sb_46, ht_rgb(INK), screen->app_name);
    ht_pro_rect(s, COLUMN_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
}

uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    (void)now_ms;   // nothing on these screens moves
    ht_scene_clear(s, ht_rgb(GROUND));
    hits->n = 0;
    switch (screen->kind) {
    case MAX_SCREEN_UNLINKED:
        unlinked(s);
        break;
    case MAX_SCREEN_EMPTY: {
        app_column(s, screen);
        const int tw = ht_pro_width(&mx_sb_48, NO_AGENTS), span = RIGHT_LINE_X - COLUMN_LINE_X;
        ht_pro_text(s, COLUMN_LINE_X + (span - tw) / 2, EMPTY_Y, tw, &mx_sb_48, ht_rgb(DIM), NO_AGENTS);
        break;
    }
    case MAX_SCREEN_OVERVIEW:
        app_column(s, screen);
        break;
    }
    return UINT32_MAX;
}

const char *max_view_hit(const max_hits_t *hits, int x, int y)
{
    for (int i = 0; i < hits->n; i++) {
        const max_hit_t *h = &hits->hit[i];
        if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h) return h->agent;
    }
    return NULL;
}
