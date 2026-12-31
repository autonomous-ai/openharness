#include "voice_buffer.h"
#include <assert.h>
#include <math.h>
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
void voice_buffer_forget(voice_buffer_t *b)
{
    atomic_store_explicit(&b->head, atomic_load_explicit(&b->tail, memory_order_acquire), memory_order_release);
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

enum { FULL_SCALE = 32000, START_MOST = 16 * 250, START_CLEAR = 16 * 20, START_NEVER = 16 * 1000 };

bool voice_start_feed(voice_start_t *start, const int16_t *pcm, size_t samples)
{
    if (start->over || !samples) return false;
    unsigned full = 0;
    for (size_t i = 0; i < samples; i++) {
        if (pcm[i] < FULL_SCALE && pcm[i] > -FULL_SCALE) continue;
        full++;
        start->last = (int)(start->seen + i) + 1;
        if (!start->first) start->first = start->last;
    }
    start->seen += (unsigned)samples;
    if (full * 4 >= samples) start->bang = true;   // no voice does that for 10 ms
    start->over = start->bang ? start->seen - (unsigned)start->last >= START_CLEAR || start->seen >= START_NEVER : start->seen >= START_MOST;
    return start->bang;
}

// An office holds 190 to 380 units of mean amplitude by itself. A threshold of 275 whatever the room heard somebody speak in
// that without end, and in a quiet one missed who speaks low. Twice the room passes no noise, not one that swells either; in a
// loud one a step above it does, as its hiss is steady (2026-12-29: ten sentences over three kinds of noise, 60 to 473 rms).
enum { ROOM_FIRST = 250, ROOM_MOST = 400, VOICE_LEAST = 130, HUM_LOW = 100, VALLEY = 120 };

// A desk's own noise is as loud as who sits at it: 473 rms nobody, 473 and 668 a sentence and a "Hi." (2026-12-29). But a voice
// hums: its sound comes back 67 to 360 times a second, as good as the same. A knock, a key and paper do not, or not for long.
// 80 ms of it, six tenths of the sound and half above the room: ten of ten sentences and nine of ten single short words as low as
// 5 dB over the floor and with a room's echo in them, no typing, no paper, and one in twenty of the knocks that ring.
enum { HUM_NOW = 96, HUM_LEAST = 11, HUM_MOST = 60, HEARD = 16 * 80, HUM_GAP = 3, VOICE_TAIL = 30 };
_Static_assert(HUM_NOW + HUM_MOST <= VOICE_HUM, "the longest period is looked back to");

static bool hums(const int16_t *low)
{
    const int16_t *now = low + VOICE_HUM - HUM_NOW;
    float own = 1;
    for (int i = 0; i < HUM_NOW; i++) own += (float)now[i] * now[i];
    for (int back = HUM_LEAST; back <= HUM_MOST; back++) {
        float both = 0, then = 1;
        for (int i = 0; i < HUM_NOW; i++) {
            both += (float)now[i] * now[i - back];
            then += (float)now[i - back] * now[i - back];
        }
        if (both > 0 && both * both >= .36f * own * then) return true;
    }
    return false;
}

// A full office hums without end: 1,189 rms of it, and 3,350 with a sentence in it (2026-12-29), and no pause was heard after that
// for 12 s. Who speaks to the Pro is nearer than who is heard in it. Ten sentences in a crowd of seven others, in seven rooms, three
// times each: their end is heard 1.2 s after the last word, 2.2 at the latest, and none is cut; without this, never in that office.
enum { OTHERS = 100, LATELY = 80 };   // the least of a room where others are heard; and how many blocks half of "lately" is

static unsigned loudest(const voice_activity_t *state) { return state->loudest[0] > state->loudest[1] ? state->loudest[0] : state->loudest[1]; }

static unsigned theirs(const voice_activity_t *state)
{
    const unsigned most = loudest(state), before = state->theirs * 7 / 8;
    return most > before ? most : before;
}

// Others are heard where it was never quiet for five seconds: whoever speaks alone takes a breath in that time.
static bool crowd(const voice_activity_t *state)
{
    for (int i = 0; i < 4; i++) if (state->floors[i] < OTHERS * 16) return false;
    return true;
}

unsigned voice_activity_near(const voice_activity_t *state, unsigned person)
{
    unsigned behind = UINT32_MAX, blocks = 0;
    for (int i = 0; i < 4; i++) if (state->floors[i] < behind) behind = state->floors[i];
    behind = crowd(state) ? behind * 3 / 32 : 0;
    const unsigned half = (person + 1) / 2, least = half > behind ? half : behind ? behind : 1;
    while (blocks < VOICE_LATELY && state->hums[(state->at + VOICE_LATELY - 1 - blocks) % VOICE_LATELY] < least) blocks++;
    return blocks * 10;
}

void voice_activity_word(voice_activity_t *state)
{
    if (loudest(state) * 2 >= state->theirs) state->theirs = theirs(state);   // else it was somebody farther off, who tells nothing about them
}

unsigned voice_activity_since(const voice_activity_t *state)
{
    const unsigned least = crowd(state) ? theirs(state) : 1;   // twice how loud it has to be
    unsigned blocks = 0;
    while (blocks < VOICE_LATELY && state->hums[(state->at + VOICE_LATELY - 1 - blocks) % VOICE_LATELY] * 2u < least) blocks++;
    return blocks * 10;
}

void voice_activity_start(voice_activity_t *state, unsigned room)
{
    voice_activity_t next = {.room = room ? room : ROOM_FIRST * 16, .lowest = UINT32_MAX, .windows = state->windows};
    memcpy(next.floors, state->floors, sizeof next.floors);   // of the last recording, as the room is
    *state = next;
}

bool voice_activity_feed(voice_activity_t *state, const int16_t *pcm, size_t samples)
{
    if (!samples || samples > 160) return false;
    unsigned sum = 0;
    const size_t fours = samples / 4;
    memmove(state->low, state->low + fours, (VOICE_HUM - fours) * sizeof state->low[0]);
    int four = 0;
    for (size_t i = 0; i < samples; i++) {
        state->y = pcm[i] - state->x + state->y * 61 / 64;   // under 120 Hz it is a hum of the room or an offset, no voice
        state->x = pcm[i];
        sum += (unsigned)(state->y < 0 ? -state->y : state->y);
        four += state->y;
        if (i % 4 == 3) {
            state->low[VOICE_HUM - fours + i / 4] = (int16_t)(four / 8);   // twice the full scale fits
            four = 0;
        }
    }
    const unsigned level = sum / (unsigned)samples;
    if (!state->level) state->level = level;
    // The room, in sixteenths: down to what is quieter within a tenth of a second. Up to what has been the least for 1.2 s, as
    // a voice always has its valleys in that time.
    state->level = (state->level * 7 + level) / 8;
    const unsigned now = state->level * 16;
    if (now < state->lowest) state->lowest = now;
    if (now < state->room) state->room -= (state->room - now) / 8;
    if (++state->blocks == VALLEY) {
        if (state->lowest > state->room) state->room = state->lowest;
        state->floors[state->windows++ % 4] = state->lowest;
        state->lowest = UINT32_MAX;
        state->blocks = 0;
    }
    if (state->room > ROOM_MOST * 16) state->room = ROOM_MOST * 16;
    const unsigned room = state->room / 16, least = room < 250 ? room * 2 : room + 250, low = room * 3 / 2;
    const bool loud = level >= (least > VOICE_LEAST ? least : VOICE_LEAST), hum = level >= (low > HUM_LOW ? low : HUM_LOW) && hums(state->low);
    if (hum) {
        state->hum += (unsigned)samples;
        state->gap = 0;
        if (state->hum > state->longest) state->longest = state->hum;
        if (state->hum >= HEARD) state->heard = true;
    } else if (++state->gap > HUM_GAP) {
        state->hum = 0;
    }
    if (++state->lately == LATELY) {
        state->lately = 0;
        state->loudest[1] = state->loudest[0];
        state->loudest[0] = 0;
    }
    if (hum && state->level > state->loudest[0]) state->loudest[0] = state->level;
    state->away = hum && state->level * 2 >= state->theirs ? 0 : state->away + 1;
    // Nothing to see up to a fifth over the room, all of it at eight times the room.
    const float times = (float)level / (float)(room > 40 ? room : 40), over = times > 1.2f ? 38.f * log2f(times / 1.2f) : 0.f;
    const unsigned shows = over > 100.f ? 100 : (unsigned)over, falls = state->loudness * 6 / 7;
    state->loudness = shows > falls ? shows : falls;
    // Require 100 ms of activity, allowing brief gaps within a word. It is over 20 ms after the last.
    if (loud || hum) {
        state->energy += (unsigned)samples;
        if (state->energy > 16 * 120) state->energy = 16 * 120;
    } else state->energy = state->energy > samples ? state->energy - (unsigned)samples : 0;
    const bool lasts = state->energy >= 16 * 100, others = state->theirs && crowd(state);
    state->hums[state->at] = (uint16_t)(hum && lasts ? state->level : 0);
    state->at = (state->at + 1) % VOICE_LATELY;
    // After a voice only what is within 300 ms of its hum is of it: keys and paper right after the words do not go on for them.
    return lasts && (!state->heard || (others ? state->away <= VOICE_TAIL / 2 : state->gap <= VOICE_TAIL));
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

// How long one swing of the sound lasts, in samples at 4 kHz, between them too: the shortest that fits about as well as the best.
static float period(const int16_t *low)
{
    const int16_t *now = low + VOICE_HUM - HUM_NOW;
    float own = 1, best = 0, fits[HUM_MOST + 1];
    for (int i = 0; i < HUM_NOW; i++) own += (float)now[i] * now[i];
    for (int back = HUM_LEAST; back <= HUM_MOST; back++) {
        float both = 0, then = 1;
        for (int i = 0; i < HUM_NOW; i++) {
            both += (float)now[i] * now[i - back];
            then += (float)now[i - back] * now[i - back];
        }
        fits[back] = both > 0 ? both / sqrtf(own * then) : 0;
        if (fits[back] > best) best = fits[back];
    }
    for (int back = HUM_LEAST + 1; back < HUM_MOST; back++) {
        const float a = fits[back - 1], b = fits[back], c = fits[back + 1];
        if (b >= .85f * best && b >= a && b >= c) return back + (a - 2 * b + c < 0 ? .5f * (a - c) / (a - 2 * b + c) : 0);
    }
    return 0;
}

// A compressor that started was taken for people, ten times in 17 minutes of an empty office (2027-01-01): it hums as a voice does until
// the room is learnt anew, five seconds later. But who speaks holds no tone: the pitch of a voice moves by 1.4 to 23 of a hundred within
// 40 ms in most of its blocks, a machine's in one of ten, and music stands and jumps. Seventeen kinds of noise in five rooms: no machine
// that runs evenly and no music is taken for people, a drill is; of twenty made-up voices at a desk's distance 97 of 100 are heard.
// About a second of that begins it. What hums and stands takes back three fifths of what moves gives, a pause a tenth; ten seconds without end it.
enum { ROOM_MOVES = 10, ROOM_STANDS = 6, ROOM_VOICED = 400, ROOM_QUIET = 1000 };

bool voice_room_feed(voice_room_t *room, const voice_activity_t *state, bool near)
{
    const float now = near ? period(state->low) : 0, then = room->period[room->at];
    room->period[room->at] = now;
    room->at = (room->at + 1) % ROOM_GLIDE;
    const bool both = now > 0 && then > 0;
    const float by = !both ? 1 : now > then ? now / then : then / now;
    const bool moves = by >= 1.014f && by <= 1.23f;
    room->voiced += moves ? ROOM_MOVES : both ? -ROOM_STANDS : -1;
    if (room->voiced < 0) room->voiced = 0;
    if (room->voiced > ROOM_VOICED) room->voiced = ROOM_VOICED;
    room->quiet = moves && room->voiced >= ROOM_VOICED / 3 ? 0 : room->quiet + (room->quiet < ROOM_QUIET);
    if (room->quiet == ROOM_QUIET) room->talk = false;
    else if (room->voiced == ROOM_VOICED) room->talk = true;
    return room->talk;
}
