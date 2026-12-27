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
bool voice_activity_feed(voice_activity_t *state, const int16_t *pcm, size_t samples)
{
    if (!samples || samples > 160) return false;
    // Centred mean absolute amplitude rejects a DC offset. Require 100 ms of activity, allowing
    // brief gaps within a word. The release on this signal is at most 100 ms.
    int sum = 0;
    unsigned clipped = 0;
    for (size_t i = 0; i < samples; i++) {
        sum += pcm[i];
        if (pcm[i] >= 32000 || pcm[i] <= -32000) clipped++;
    }
    if (state->warm < 16 * 180) {
        state->warm += (unsigned)samples;
        if (clipped * 8 >= samples) {
            state->energy = 0;
            return false;
        }
    }
    int mean = sum / (int)samples;
    unsigned amplitude = 0;
    for (size_t i = 0; i < samples; i++) {
        int d = pcm[i] - mean;
        amplitude += (unsigned)(d < 0 ? -d : d);
    }
    // The Pro's room floor can sustain 190 units. Leave margin for fan noise
    // while retaining a close, quiet reply around 320.
    if (amplitude >= 275 * samples) {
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
