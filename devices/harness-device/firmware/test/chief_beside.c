// The Chief half of test_chief_beside.c: built with chief_build.h, so that its headers and names are the Pro's.
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "chief_panel.h"
#include "pod/home/ph.h"
#include "pod/round_light.h"

static pod_ui_t ui;
static ht_scene_t scene;
static uint16_t px[HT_WIDTH * HT_HEIGHT];

// One picture of the light with a pet of Chief's copy on it, and a turn of its Needs you rows.
void beside_draw(unsigned n)
{
    if (!n) {
        pod_ui_init(&ui);
        if (!round_light_take()) abort();
        round_light_make();
    }
    static ht_need_t row;
    row.id[0] = (char)('a' + n % 26);
    pod_ui_needs_on(&ui, true);
    pod_ui_needs(&ui, &row, 1, 1000 + 33 * n);
    ui.model.chief.ready = true;
    ht_scene_clear(&scene, 0);
    pod_ui_render(&ui, &scene, 1000 + 33 * n);
    const ht_pet_t *pet = &ht_pets[n % ht_pet_count];
    if (!pod_cell(&scene, 20, 200, &pet->cells[0], 8)) abort();
    ph_light_paint();
    chief_raster(&scene, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px);
}

void beside_colour(unsigned rgb, uint16_t out[1])
{
    ht_scene_clear(&scene, ht_rgb(rgb));
    chief_raster(&scene, (ht_rect_t){0, 0, 1, 1}, out);
}
