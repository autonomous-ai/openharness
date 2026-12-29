#include "voice_buffer.h"
#include <assert.h>
#include <string.h>
void voice_buffer_init(voice_buffer_t *b, uint8_t *storage, uint32_t capacity)
{
    assert(capacity && !(capacity & (capacity - 1)));
    b->data = storage;
    b->capacity = capacity;
    atomic_store(&b->head, 0);
    atomic_store(&b->tail, 0);
}
bool voice_buffer_write(voice_buffer_t *b, const uint8_t *data, size_t size)
{
    uint32_t head = atomic_load_explicit(&b->head, memory_order_relaxed);
    uint32_t tail = atomic_load_explicit(&b->tail, memory_order_acquire);
    if (size > b->capacity - (uint32_t)(head - tail))
        return false;
    uint32_t pos = head & (b->capacity - 1);
    size_t first = b->capacity - pos;
    if (first > size)
        first = size;
    memcpy(b->data + pos, data, first);
    memcpy(b->data, data + first, size - first);
    atomic_store_explicit(&b->head, head + (uint32_t)size, memory_order_release);
    return true;
}
size_t voice_buffer_peek(voice_buffer_t *b, const uint8_t **data, size_t limit)
{
    uint32_t tail = atomic_load_explicit(&b->tail, memory_order_relaxed);
    uint32_t head = atomic_load_explicit(&b->head, memory_order_acquire);
    uint32_t pos = tail & (b->capacity - 1);
    size_t size = head - tail;
    if (size > b->capacity - pos)
        size = b->capacity - pos;
    if (size > limit)
        size = limit;
    *data = b->data + pos;
    return size;
}
void voice_buffer_consume(voice_buffer_t *b, size_t size)
{
    assert(size <= voice_buffer_used(b));
    atomic_fetch_add_explicit(&b->tail, (unsigned)size, memory_order_release);
}
uint32_t voice_buffer_used(voice_buffer_t *b)
{
    // Called by either owner for telemetry, never to decide overwrite permission.
    uint32_t tail = atomic_load_explicit(&b->tail, memory_order_acquire);
    return atomic_load_explicit(&b->head, memory_order_acquire) - tail;
}
void voice_gate_feed(voice_gate_t *gate, const int16_t *pcm, size_t samples, unsigned rate)
{
    if (gate->heard || !samples)
        return;
    uint32_t energy = 0;
    for (size_t i = 0; i < samples; i++) {
        int v = pcm[i];
        energy += (uint32_t)(v < 0 ? -v : v);
    }
    if (energy / samples > 600)
        gate->loud_samples += (uint32_t)samples;
    else
        gate->loud_samples = 0;
    if (gate->loud_samples >= rate * 320 / 1000)
        gate->heard = true;
}

// The codec can emit a clipped pulse as the mic takes over from the speaker. Keep the PCM intact for
// transcription and count clean speech immediately, including a short "yes" at mic open.
// An office holds 190 to 380 units of mean amplitude by itself. A threshold of 275 whatever the room heard somebody speak in
// that without end, and in a quiet one missed who speaks low. Twice the room passes no noise, not one that swells either; in a
// loud one a step above it does, as its hiss is steady (2026-12-29: ten sentences over three kinds of noise, 60 to 473 rms).
enum { ROOM_FIRST = 250, ROOM_MOST = 400, VOICE_LEAST = 130, VALLEY = 120 };

void voice_activity_start(voice_activity_t *state, unsigned room)
{
    *state = (voice_activity_t){.room = room ? room : ROOM_FIRST * 16, .lowest = UINT32_MAX};
}

bool voice_activity_feed(voice_activity_t *state, const int16_t *pcm, size_t samples)
{
    if (!samples || samples > 160) return false;
    unsigned sum = 0, clipped = 0;
    for (size_t i = 0; i < samples; i++) {
        if (pcm[i] >= 32000 || pcm[i] <= -32000) clipped++;
        state->y = pcm[i] - state->x + state->y * 61 / 64;   // under 120 Hz it is a hum or an offset, no voice
        state->x = pcm[i];
        sum += (unsigned)(state->y < 0 ? -state->y : state->y);
    }
    const unsigned level = sum / (unsigned)samples;
    if (state->warm < 16 * 180) {
        if (!state->warm) state->level = level;
        state->warm += (unsigned)samples;
        if (clipped * 8 >= samples) {   // the finger's knock on the glass
            state->energy = 0;
            return false;
        }
    }
    // The room, in sixteenths: down to what is quieter within a tenth of a second. Up to what has been the least for 1.2 s, as
    // a voice always has its valleys in that time.
    state->level = (state->level * 7 + level) / 8;
    const unsigned now = state->level * 16;
    if (now < state->lowest) state->lowest = now;
    if (now < state->room) state->room -= (state->room - now) / 8;
    if (++state->blocks == VALLEY) {
        if (state->lowest > state->room) state->room = state->lowest;
        state->lowest = UINT32_MAX;
        state->blocks = 0;
    }
    if (state->room > ROOM_MOST * 16) state->room = ROOM_MOST * 16;
    const unsigned room = state->room / 16, least = room < 250 ? room * 2 : room + 250;
    // Require 100 ms of activity, allowing brief gaps within a word. The release on this signal is at most 100 ms.
    if (level >= (least > VOICE_LEAST ? least : VOICE_LEAST)) {
        state->energy += (unsigned)samples;
        if (state->energy > 16 * 200) state->energy = 16 * 200;
    } else state->energy = state->energy > samples ? state->energy - (unsigned)samples : 0;
    return state->energy >= 16 * 100;
}

unsigned voice_level_feed(voice_level_t *meter, const int16_t *pcm, size_t samples)
{
    if (!samples) return 0;
    int lo = pcm[0], hi = pcm[0];
    for (size_t i = 1; i < samples; i++) {
        if (pcm[i] < lo) lo = pcm[i];
        if (pcm[i] > hi) hi = pcm[i];
    }
    // Peak-to-peak rejects DC offsets; release smoothing survives the slower visual sampling.
    uint32_t span = (uint32_t)(hi - lo);
    meter->envelope = meter->envelope * 31 / 32;
    if (span > meter->envelope) meter->envelope = span;
    uint32_t value = meter->envelope;
    return value < 64 ? 0 : value < 180 ? 1 : value < 500 ? 2 : value < 1600 ? 3 : 4;
}
