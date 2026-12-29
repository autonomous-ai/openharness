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

// Whether somebody speaks: Chief's end-of-utterance signal, independent of the visual meter. The threshold follows the room:
// `room`, how loud it is with nobody speaking, is kept from one recording to the next.
typedef struct { unsigned warm, energy, level, room, lowest, blocks; int x, y; } voice_activity_t;
void voice_activity_start(voice_activity_t *state, unsigned room);   // the last recording's, 0 before the first
bool voice_activity_feed(voice_activity_t *state, const int16_t *pcm, size_t samples);   // at most 10 ms at 16 kHz
