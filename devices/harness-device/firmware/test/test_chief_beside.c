// Today's dial with Chief in the same program. run.sh builds it twice, alone and with the Chief copy of the Pro's files
// (-DCHIEF), and both must write the same pictures. Its own terminal.c, needs.c and pets.c: what Chief draws in between
// touches none of what they hold.
#include "../main/ui/habitat/character.h"
#include "../main/ui/habitat/needs.h"
#include "../main/ui/habitat/pets.h"
#include "pet_layout.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#ifdef CHIEF
void beside_draw(unsigned n);
void beside_colour(unsigned rgb, uint16_t out[1]);
const size_t *beside_pets(size_t *bytes);
void beside_pet_colour(const char *engine, unsigned rgb[3]);
#endif

static uint16_t px[HT_WIDTH * HT_HEIGHT];
static ht_needs_t needs;

int main(void)
{
#ifdef CHIEF
    // The pets are one set for both, so both must take its types for the same.
    static const size_t LAYOUT[] = PET_LAYOUT;
    size_t bytes;
    const size_t *chiefs = beside_pets(&bytes);
    assert(bytes == sizeof LAYOUT);
    for (size_t i = 0; i < sizeof LAYOUT / sizeof LAYOUT[0]; i++)
        if (chiefs[i] != LAYOUT[i]) { fprintf(stderr, "pet_layout.h: number %zu is %zu to today's dial and %zu to Chief\n", i, LAYOUT[i], chiefs[i]); return 1; }
#endif
    ht_character_t c = {0};
    assert(ht_character_select(&c, HT_CHARACTER_FOCUS));
    static ht_need_t rows[2] = {{.id = "n1", .agent = "a", .text = "Run it now?", .kind = HT_NEED_PANE},
                                    {.id = "n2", .agent = "b", .text = "Or later?", .kind = HT_NEED_PANE}};
    ht_needs_replace(&needs, rows, 2, 2, 1000);
    for (unsigned n = 0; n < 60; n++) {
#ifdef CHIEF
        beside_draw(n);
#endif
        const ht_character_face_t f = {.recipient = "firmware", .engine = ht_pets[n % ht_pet_count].engine, .activity = "Working", .elapsed = n, .status = "",
            .foreground = 0xffff, .mood = n % 3 ? HT_CHARACTER_IDLE : HT_CHARACTER_DONE, .asking = n % 4 == 1, .clock_ms = 1 + 170 * n};
        ht_scene_t scene;
        ht_scene_clear(&scene, 0);
        ht_character_face(&scene, &c, &f, 0xffff, n % 2 ? "All tests pass. Nothing is committed yet." : "");
        ht_raster(&scene, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px);
        fwrite(px, sizeof px, 1, stdout);
        const ht_need_t *need = ht_needs_of(&needs, n % 2 ? "a" : "b");
        assert(need && needs.count == 2);
        fwrite(need, sizeof *need, 1, stdout);
    }
#ifdef CHIEF
    // Claude is orange to Chief too, and Codex blue.
    unsigned claude[3], codex[3];
    beside_pet_colour("claude", claude);
    beside_pet_colour("codex", codex);
    assert(claude[0] > claude[1] + 40 && claude[0] > claude[2] + 40);
    assert(codex[2] > codex[1] + 40 && codex[2] > codex[0] + 80);
    // The same colour is the same two bytes from either: the Pro's files write the low one first, this panel wants the high one.
    static const unsigned COLOURS[] = {0x03060B, 0xFF0000, 0x00FF00, 0x0000FF, 0x88E7FF, 0x3FCB86};
    for (unsigned i = 0; i < sizeof COLOURS / sizeof COLOURS[0]; i++) {
        uint16_t theirs, today;
        beside_colour(COLOURS[i], &theirs);
        ht_scene_t scene;
        ht_scene_clear(&scene, ht_rgb(COLOURS[i]));
        ht_raster(&scene, (ht_rect_t){0, 0, 1, 1}, &today);
        assert(today == theirs);
    }
#endif
    return 0;
}
