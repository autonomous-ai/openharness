#pragma once
// The Eye's cable vocabulary (M2's messages, word for word): reads what the host sends, writes what the Eye sends.
// Pure: no hardware, no allocation beyond cJSON's while reading. Its vectors are test/vectors/eye_wire.txt, written by
// scripts/gen_eye_vectors.py from the spec's message table; M2's eyeWire spec reads the same file.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "core/eye_view.h"

#define EYE_ASK_LEN 32
#define EYE_JSON_MAX 320                 // the longest line the Eye writes, with room

typedef enum { EYE_IN_WELCOME = 1, EYE_IN_PING, EYE_IN_LOOK, EYE_IN_CLOSE, EYE_IN_QUEUE, EYE_IN_SHOW } eye_in_kind_t;

typedef struct {
    eye_in_kind_t kind;
    char ask[EYE_ASK_LEN + 1];                                         // look, close
    char agent[EYE_NAME_MAX], lab[EYE_NAME_MAX], engine[EYE_NAME_MAX];  // look; show: agent; queue: next[0] or ""
    bool listen; uint8_t secs;                                         // look
    char text[EYE_TEXT_BYTES];                                         // show, already cleaned
} eye_in_t;

// Why a host frame was dropped; every value but OK leaves *out unusable. The reader ignores fields it does not name,
// so a made-up `on` is never read.
typedef enum { EYE_READ_OK, EYE_READ_GUARD, EYE_READ_JSON, EYE_READ_UNKNOWN, EYE_READ_FIELD } eye_read_t;
eye_read_t eye_wire_read(const uint8_t *payload, size_t len, eye_in_t *out);

typedef enum { EYE_WHY_DARK, EYE_WHY_COVERED, EYE_WHY_OFF, EYE_WHY_BUSY, EYE_WHY_FRAME } eye_why_t;
typedef enum { EYE_LENS_UNKNOWN, EYE_LENS_CLEAR, EYE_LENS_COVERED } eye_lens_t;

// Each returns the length written (no NUL counted), or -1 when cap is too small or a field is not one the vocabulary
// allows (an ask or sha256 that is not lower-case hex of its length, an enum out of range, a bad fw), so a bad value
// never reaches the cable. Fields go out in the spec's order with no spaces, so the bytes are fixed.
int eye_wire_hello(char *out, size_t cap, const char *fw, uint32_t boot);
int eye_wire_pong(char *out, size_t cap);
int eye_wire_state(char *out, size_t cap, eye_lens_t lens, bool aimed, bool on);
int eye_wire_fail(char *out, size_t cap, const char *ask, eye_why_t why);
int eye_wire_frame_begin(char *out, size_t cap, const char *ask, uint32_t bytes, const char *sha256_hex,
                         unsigned w, unsigned h);
int eye_wire_frame_end(char *out, size_t cap, const char *ask);
int eye_wire_sound_begin(char *out, size_t cap, const char *ask, uint32_t bytes);
int eye_wire_sound_end(char *out, size_t cap, const char *ask, const char *sha256_hex);
