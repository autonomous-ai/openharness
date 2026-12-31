// The Chief half of test_chief_beside.c: built with chief_build.h, so that its headers and names are the Pro's.
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "chief_panel.h"
#include "pet_layout.h"
#include "pod/home/ph.h"
#include "pod/pets.h"
#include "pod/round_light.h"
#include "pod/round_pet.h"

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

const size_t *beside_pets(size_t *bytes)
{
    static const size_t LAYOUT[] = PET_LAYOUT;
    *bytes = sizeof LAYOUT;
    return LAYOUT;
}

// The mean colour of what a pet that listens has on the glass, as the panel gets it: red, green and blue, 0 .. 255.
void beside_pet_colour(const char *engine, unsigned rgb[3])
{
    ht_scene_clear(&scene, 0);
    round_pet(&scene, HT_WIDTH / 2, HT_WIDTH / 2, engine, true, 0, 0);
    chief_raster(&scene, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px);
    unsigned long sum[3] = {0}, n = 0;
    for (int i = 0; i < HT_WIDTH * HT_HEIGHT; i++) {
        const uint8_t *b = (const uint8_t *)&px[i];
        const unsigned p = (unsigned)b[0] << 8 | b[1];   // this panel takes the high byte first
        if (!p) continue;
        sum[0] += (p >> 11) * 255 / 31; sum[1] += (p >> 5 & 63) * 255 / 63; sum[2] += (p & 31) * 255 / 31;
        n++;
    }
    for (int i = 0; i < 3; i++) rgb[i] = (unsigned)(sum[i] / (n ? n : 1));
}

void beside_colour(unsigned rgb, uint16_t out[1])
{
    ht_scene_clear(&scene, ht_rgb(rgb));
    chief_raster(&scene, (ht_rect_t){0, 0, 1, 1}, out);
}
