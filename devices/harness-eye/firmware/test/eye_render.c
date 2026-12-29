// Dev tool for golden.sh and contact_sheet.py (not run by run.sh): draws one Eye screen of a fixed view to a 412 x 412
// PPM with eye_screens_build and ht_raster, the code the glass runs.
//   eye_render <screen>[@ms] <out.ppm>   ms: since the shot (shutter), or into the listen (listening)
//   eye_render --list                    every screen, one a line
// The frame is a synthetic test pattern made here (colour bars over a grey ramp), never a photo, and the levels are
// fixed: the same screen always gives the same bytes.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "screens/eye_screens.h"
#include "terminal.h"

enum { GLASS = 412, T0 = 100000, LISTEN_SECS = 10 };

static const char *const SCREENS[] = {
    "ready", "ready:next", "aim", "aim:frame", "aimed",
    "looking", "looking:next", "looking:frame", "looking:long",
    "shutter@0", "shutter@120", "shutter@300", "sent",
    "listening@0", "listening@2500", "listening:30",
    "verdict:pass", "verdict:fail", "verdict:plain", "verdict:long",
    "dark", "covered", "unplugged", "off",
};

static ht_scene_t S;
static eye_view_t V;
static uint16_t px[GLASS * GLASS];
static uint16_t frame[EYE_FRAME_W * EYE_FRAME_H];

// Seven colour bars over the top two thirds, a grey ramp black to white under them: hue, edges and tone all show.
static void pattern(void)
{
    static const unsigned bars[] = {0xffffff, 0xffff00, 0x00ffff, 0x00ff00, 0xff00ff, 0xff0000, 0x0000ff};
    enum { NBARS = sizeof bars / sizeof bars[0], BARS_H = EYE_FRAME_H * 2 / 3 };
    for (int y = 0; y < EYE_FRAME_H; y++)
        for (int x = 0; x < EYE_FRAME_W; x++) {
            unsigned g = (unsigned)(x * 255 / (EYE_FRAME_W - 1));
            frame[y * EYE_FRAME_W + x] = ht_rgb(y < BARS_H ? bars[x * NBARS / EYE_FRAME_W] : g << 16 | g << 8 | g);
        }
}

static void with_frame(void)
{
    V.frame = frame;
    V.frame_rev = 1;
    V.shot_ms = T0 - 1000;   // long past the shutter: only shutter@ms shows the flash
}

// The view for name (without its @ms) and the time to draw it at; false when name is not a screen.
static bool fixture(const char *name, uint32_t ms, uint32_t *now)
{
    memset(&V, 0, sizeof V);
    strcpy(V.agent, "Builder08");
    strcpy(V.lab, "Anthropic");
    strcpy(V.engine, "Claude Code");
    *now = T0;
    // Sixty bytes each: the longest names the wire keeps, cut with … on the glass.
    static const char LONG_AGENT[] = "Builder08-firmware-reviewer-with-a-very-long-name-on-the-Eye";
    static const char LONG_LAB[] = "Anthropic Research Laboratory of Very Long Organisation Name";
    if (!strcmp(name, "ready")) V.screen = EYE_SCR_READY;
    else if (!strcmp(name, "ready:next")) { V.screen = EYE_SCR_READY; strcpy(V.next, "Builder09"); }
    else if (!strcmp(name, "aim")) V.screen = EYE_SCR_AIM;
    else if (!strcmp(name, "aim:frame")) { V.screen = EYE_SCR_AIM; with_frame(); }
    else if (!strcmp(name, "aimed")) V.screen = EYE_SCR_AIMED;
    else if (!strcmp(name, "looking")) V.screen = EYE_SCR_LOOKING;
    else if (!strcmp(name, "looking:next")) { V.screen = EYE_SCR_LOOKING; strcpy(V.next, "Builder09"); }
    else if (!strcmp(name, "looking:frame")) { V.screen = EYE_SCR_LOOKING; with_frame(); }
    else if (!strcmp(name, "looking:long")) {
        V.screen = EYE_SCR_LOOKING;
        with_frame();
        snprintf(V.agent, sizeof V.agent, "%s", LONG_AGENT);
        snprintf(V.lab, sizeof V.lab, "%s", LONG_LAB);
        snprintf(V.next, sizeof V.next, "%s", LONG_AGENT);
    } else if (!strcmp(name, "shutter")) {
        V.screen = EYE_SCR_LOOKING;
        with_frame();
        V.shot_ms = T0;
        *now = T0 + ms;
    } else if (!strcmp(name, "sent")) { V.screen = EYE_SCR_SENT; with_frame(); }
    else if (!strcmp(name, "listening") || !strcmp(name, "listening:30")) {
        static const uint8_t levels[EYE_WAVE_BARS] = {20, 60, 140, 255, 180, 90, 200, 120, 40, 10};
        V.screen = EYE_SCR_LISTENING;
        memcpy(V.level, levels, sizeof levels);
        // The count the machine shows ms into a listen: whole seconds left, rounded up.
        uint32_t total = (name[9] ? 30u : LISTEN_SECS) * 1000u;
        V.secs_left = (uint8_t)((total - (ms < total ? ms : total) + 999) / 1000);
    } else if (!strncmp(name, "verdict:", 8)) {
        const char *k = name + 8;
        V.screen = EYE_SCR_VERDICT;
        if (!strcmp(k, "pass")) { V.ring = EYE_RING_PASS; strcpy(V.text, "\xe2\x9c\x93 The dial shows the new face"); }
        else if (!strcmp(k, "fail")) { V.ring = EYE_RING_FAIL; strcpy(V.text, "\xe2\x9c\x97 The screen is still blank"); }
        else if (!strcmp(k, "plain")) strcpy(V.text, "Looks right to me");
        else if (!strcmp(k, "long")) {   // sixty characters, the most a show text holds: two lines
            V.ring = EYE_RING_PASS;
            strcpy(V.text, "\xe2\x9c\x93 The new face is on the dial and each label reads clear now");
        } else return false;
    }
    else if (!strcmp(name, "dark")) V.screen = EYE_SCR_DARK;
    else if (!strcmp(name, "covered")) V.screen = EYE_SCR_COVERED;
    else if (!strcmp(name, "unplugged")) V.screen = EYE_SCR_UNPLUGGED;
    else if (!strcmp(name, "off")) V.screen = EYE_SCR_OFF;
    else return false;
    return true;
}

static bool write_ppm(const char *path)
{
    FILE *f = fopen(path, "wb");
    if (!f) { perror(path); return false; }
    fprintf(f, "P6\n%d %d\n255\n", GLASS, GLASS);
    for (int i = 0; i < GLASS * GLASS; i++) {
        unsigned v = px[i];
        unsigned char rgb[3] = {(unsigned char)((v >> 11) * 255 / 31), (unsigned char)(((v >> 5) & 63) * 255 / 63),
                                (unsigned char)((v & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, f);
    }
    return fclose(f) == 0;
}

int main(int argc, char **argv)
{
    if (argc == 2 && !strcmp(argv[1], "--list")) {
        for (size_t i = 0; i < sizeof SCREENS / sizeof SCREENS[0]; i++) puts(SCREENS[i]);
        return 0;
    }
    if (argc != 3) { fprintf(stderr, "usage: eye_render <screen>[@ms] <out.ppm> | --list\n"); return 2; }
    char name[64];
    snprintf(name, sizeof name, "%s", argv[1]);
    char *at = strchr(name, '@');
    uint32_t ms = 0, now;
    if (at) { *at = 0; ms = (uint32_t)strtoul(at + 1, NULL, 10); }
    pattern();
    if (!fixture(name, ms, &now)) { fprintf(stderr, "unknown screen: %s\n", argv[1]); return 2; }
    eye_screens_build(&S, &V, now);
    ht_raster(&S, (ht_rect_t){0, 0, GLASS, GLASS}, px);
    return write_ppm(argv[2]) ? 0 : 1;
}
