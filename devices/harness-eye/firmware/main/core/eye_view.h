#pragma once
// The screen model: what one frame of the Eye's screen shows. eye_machine fills it, eye_screens draws it. Pure data,
// no hardware, so the scenes and their goldens run on the host.
#include <stdbool.h>
#include <stdint.h>

#define EYE_NAME_MAX 64                  // bytes with the NUL, cut at a UTF-8 boundary
#define EYE_TEXT_MAX 60                  // characters of a show text
#define EYE_TEXT_BYTES (EYE_TEXT_MAX * 3 + 1)   // ✓ and ✗ are 3 bytes each; every other kept character is 1
#define EYE_FRAME_W 320
#define EYE_FRAME_H 240
#define EYE_WAVE_BARS 10

typedef enum { EYE_SCR_READY, EYE_SCR_AIM, EYE_SCR_AIMED, EYE_SCR_LOOKING, EYE_SCR_SENT, EYE_SCR_LISTENING,
               EYE_SCR_VERDICT, EYE_SCR_DARK, EYE_SCR_COVERED, EYE_SCR_UNPLUGGED, EYE_SCR_OFF } eye_screen_t;
typedef enum { EYE_RING_PLAIN, EYE_RING_PASS, EYE_RING_FAIL } eye_ring_t;

typedef struct {
    eye_screen_t screen;
    char agent[EYE_NAME_MAX], lab[EYE_NAME_MAX], engine[EYE_NAME_MAX];
    char next[EYE_NAME_MAX];        // the pill's agent; "" = no pill
    const uint16_t *frame;          // EYE_FRAME_W x EYE_FRAME_H native RGB565, already upright, or NULL
    uint32_t frame_rev;             // bumped with each new frame, so damage sees it
    uint32_t shot_ms;               // Looking: when the frame was taken (the shutter's flash runs from it)
    uint8_t secs_left;              // Listening
    uint8_t level[EYE_WAVE_BARS];   // Listening: the last levels 0..255, oldest first
    char text[EYE_TEXT_BYTES];      // Verdict
    eye_ring_t ring;                // Verdict
} eye_view_t;

// The red dot and ring are drawn: the screens that capture (the PM's first term).
static inline bool eye_view_signal(const eye_view_t *v)
{
    return v->screen == EYE_SCR_AIM || v->screen == EYE_SCR_LOOKING || v->screen == EYE_SCR_LISTENING;
}
