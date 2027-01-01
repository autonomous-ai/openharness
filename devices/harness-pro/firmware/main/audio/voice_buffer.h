#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdatomic.h>

// One producer, one consumer. Publish bytes only after copying; release space only after sending.
typedef struct {
    uint8_t *data;
    uint32_t capacity;
    atomic_uint head, tail;
} voice_buffer_t;
void voice_buffer_init(voice_buffer_t *b, uint8_t *storage, uint32_t capacity);
bool voice_buffer_write(voice_buffer_t *b, const uint8_t *data, size_t size);
size_t voice_buffer_peek(voice_buffer_t *b, const uint8_t **data, size_t limit);
void voice_buffer_consume(voice_buffer_t *b, size_t size);
void voice_buffer_forget(voice_buffer_t *b);   // the producer's: all it wrote, while the consumer has not looked yet
uint32_t voice_buffer_used(voice_buffer_t *b);

typedef struct {
    uint32_t loud_samples;
    bool heard;
} voice_gate_t;
void voice_gate_feed(voice_gate_t *gate, const int16_t *pcm, size_t samples, unsigned rate);

// The mic envelope, for the wave; the Max's Talk also counts speech from it for its silence rule (#5912). Never used
// to stop capture or modify PCM.
typedef struct { uint32_t envelope; } voice_level_t;
unsigned voice_level_feed(voice_level_t *meter, const int16_t *pcm, size_t samples);

// The microphone's own start: as its codec powers up, most recordings begin with 64 to 77 ms at full scale, somewhere in their
// first tenth of a second (22 recordings of 2026-12-29). It taught whoever listened a wrong room, and came before the first word.
typedef struct { unsigned seen; int first, last; bool bang, over; } voice_start_t;   // first, last: at full scale, in samples from 1
bool voice_start_feed(voice_start_t *start, const int16_t *pcm, size_t samples);   // true: forget this and all before it

// Whether somebody speaks: Chief's end-of-utterance signal, independent of the visual meter. The threshold follows the room:
// `room`, how loud it is with nobody speaking, is kept from one recording to the next. `heard`: a voice was in this one.
enum { VOICE_HUM = 160, VOICE_LATELY = 50 };   // 40 ms at 4 kHz; half a second of 10 ms blocks
typedef struct {
    unsigned energy, level, room, lowest, blocks, hum, gap, longest, loudness;   // loudness: 0..100 over the room, for the eye
    unsigned loudest[2], lately, floors[4], windows, theirs, away;   // see voice_activity_word
    int x, y;
    bool heard;
    int16_t low[VOICE_HUM];
    uint16_t hums[VOICE_LATELY];   // how loud each of the last blocks was, 0 if it was no voice
    unsigned at;
} voice_activity_t;
void voice_activity_start(voice_activity_t *state, unsigned room);   // the last recording's, 0 before the first
bool voice_activity_feed(voice_activity_t *state, const int16_t *pcm, size_t samples);   // 10 ms at 16 kHz
// The computer made out a word just now: the loudest hum of the last second is theirs. In a room where others are heard, what is
// not half as loud is somebody else from here on.
void voice_activity_word(voice_activity_t *state);
// Were a word made out now, how many milliseconds ago its voice was heard last, by the same rule; half a second at the most.
unsigned voice_activity_since(const voice_activity_t *state);
// How many ms ago a voice as near as `person`'s was heard last, half a second at the most: half as loud as they are, on the scale of `theirs`, and half as loud again as what never stopped
// behind it for five seconds: a fan, music, a full office. person 0: it is not known how loud they are, and any voice is as near.
unsigned voice_activity_near(const voice_activity_t *state, unsigned person);

// Whether people talk near the Pro while nobody records: Chief speaks up at another time then. A cough, a "hi" or a ring is none, nor is a machine: its pitch stands.
enum { ROOM_GLIDE = 4 };
typedef struct { int voiced; unsigned quiet, at; float period[ROOM_GLIDE]; bool talk; } voice_room_t;   // period: of the last blocks, 0 where no voice was near
bool voice_room_feed(voice_room_t *room, const voice_activity_t *state, bool near);   // each 10 ms, after voice_activity_feed: whether a voice near enough was heard just now
