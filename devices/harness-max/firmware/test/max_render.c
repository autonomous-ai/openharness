// Renders Harness Max M0's Not connected scene (main/app/max_m0_scene.c) to a PPM, for the golden (test/golden.sh).
//   max_render <plain|dot> <out.ppm>   plain: the scene alone; dot: with the touch dot at (1500, 240)
#include <stdio.h>
#include <string.h>

#include "max_m0_scene.h"

static ht_scene_t s;
static uint16_t px[HT_WIDTH * HT_HEIGHT];

int main(int argc, char **argv)
{
    if (argc != 3) {
        fprintf(stderr, "usage: max_render <plain|dot> <out.ppm>\n");
        return 2;
    }
    if (strcmp(argv[1], "plain") == 0) {
        max_m0_scene(&s, NULL);
    } else if (strcmp(argv[1], "dot") == 0) {
        max_m0_scene(&s, &(max_m0_dot_t){1500, 240});
    } else {
        fprintf(stderr, "max_render: unknown screen %s\n", argv[1]);
        return 2;
    }
    ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px);
    FILE *f = fopen(argv[2], "wb");
    if (!f) { perror(argv[2]); return 1; }
    fprintf(f, "P6\n%d %d\n255\n", HT_WIDTH, HT_HEIGHT);
    // RGB565 widened to 8 bits a channel the way the Pro's pod_render.c does, so both goldens read the same.
    for (int i = 0; i < HT_WIDTH * HT_HEIGHT; i++) {
        unsigned v = px[i];
        unsigned char rgb[3] = {(unsigned char)((v >> 11) * 255 / 31), (unsigned char)(((v >> 5) & 63) * 255 / 63),
                                (unsigned char)((v & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, f);
    }
    // A short write (full disk, size limit) must fail the golden, not hash a cut image.
    const int write_failed = ferror(f);
    if (fclose(f) != 0 || write_failed) { perror(argv[2]); return 1; }
    printf("%s: %d runs\n", argv[1], s.count);
    return 0;
}
