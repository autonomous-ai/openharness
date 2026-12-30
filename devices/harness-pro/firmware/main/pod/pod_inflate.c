// DEFLATE (pod_inflate.h): the codes are read bit by bit, as the RFC tells them.
#include "pod/pod_inflate.h"

#include <string.h>

enum { LONGEST = 15, LITERALS = 288, DISTANCES = 32, END = 256 };
typedef struct { const uint8_t *at, *end; uint32_t bits; unsigned held; bool bad; } bits_t;
typedef struct { uint16_t count[LONGEST + 1], symbol[LITERALS]; } code_t;   // how many codes there are of each length, and what they stand for, in order

static unsigned take(bits_t *b, unsigned n)
{
    while (b->held < n) {
        if (b->at == b->end) { b->bad = true; return 0; }
        b->bits |= (uint32_t)*b->at++ << b->held;
        b->held += 8;
    }
    const unsigned v = b->bits & ((1u << n) - 1);
    b->bits >>= n;
    b->held -= n;
    return v;
}

static void build(code_t *c, const uint8_t *lengths, int n)
{
    uint16_t from[LONGEST + 2] = {0};
    memset(c->count, 0, sizeof c->count);
    for (int i = 0; i < n; i++) c->count[lengths[i]]++;
    c->count[0] = 0;
    for (int l = 1; l <= LONGEST; l++) from[l + 1] = (uint16_t)(from[l] + c->count[l]);
    for (int i = 0; i < n; i++) if (lengths[i]) c->symbol[from[lengths[i]]++] = (uint16_t)i;
}

static int next(bits_t *b, const code_t *c)
{
    int code = 0, first = 0, index = 0;
    for (int l = 1; l <= LONGEST; l++) {
        code |= (int)take(b, 1);
        const int count = c->count[l];
        if (code - first < count) return c->symbol[index + code - first];
        index += count;
        first = (first + count) << 1;
        code <<= 1;
    }
    b->bad = true;
    return END;
}

// The two codes of a block, which are packed as well.
static void read_codes(bits_t *b, code_t *literals, code_t *distances)
{
    static const uint8_t ORDER[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
    uint8_t lengths[LITERALS + DISTANCES] = {0};
    const int nl = (int)take(b, 5) + 257, nd = (int)take(b, 5) + 1, n = (int)take(b, 4) + 4;
    for (int i = 0; i < n; i++) lengths[ORDER[i]] = (uint8_t)take(b, 3);
    build(literals, lengths, 19);
    memset(lengths, 0, sizeof lengths);
    for (int i = 0; i < nl + nd && !b->bad;) {
        const int s = next(b, literals);
        if (s < 16) { lengths[i++] = (uint8_t)s; continue; }
        const uint8_t again = s == 16 && i ? lengths[i - 1] : 0;
        int times = s == 16 ? 3 + (int)take(b, 2) : s == 17 ? 3 + (int)take(b, 3) : 11 + (int)take(b, 7);
        if (i + times > nl + nd) b->bad = true;
        for (; times && !b->bad; times--) lengths[i++] = again;
    }
    build(literals, lengths, nl < LITERALS ? nl : LITERALS);
    build(distances, lengths + nl, nd);
}

static void fixed_codes(code_t *literals, code_t *distances)
{
    uint8_t lengths[LITERALS];
    for (int i = 0; i < LITERALS; i++) lengths[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
    build(literals, lengths, LITERALS);
    memset(lengths, 5, DISTANCES);
    build(distances, lengths, DISTANCES);
}

bool pod_inflate(uint8_t *to, size_t size, const uint8_t *from, size_t length)
{
    static const uint16_t LENGTH[29] = {3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
    static const uint8_t LENGTH_BITS[29] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
    static const uint16_t DISTANCE[30] = {1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
    bits_t b = {.at = from, .end = from + length};
    code_t literals, distances;
    size_t at = 0;
    for (bool last = false; !last && !b.bad;) {
        last = take(&b, 1);
        const unsigned kind = take(&b, 2);
        if (kind == 0) {   // as it is
            b.bits = b.held = 0;
            const unsigned n = take(&b, 16), check = take(&b, 16);
            if ((n ^ check) != 0xFFFF || (size_t)(b.end - b.at) < n || size - at < n) return false;
            memcpy(to + at, b.at, n);
            b.at += n;
            at += n;
            continue;
        }
        if (kind == 1) fixed_codes(&literals, &distances);
        else if (kind == 2) read_codes(&b, &literals, &distances);
        else return false;
        for (int s; !b.bad && (s = next(&b, &literals)) != END;) {
            if (s < END) {
                if (at == size) return false;
                to[at++] = (uint8_t)s;
                continue;
            }
            if ((s -= END + 1) >= 29) return false;
            const size_t n = LENGTH[s] + take(&b, LENGTH_BITS[s]);
            const int d = next(&b, &distances);
            if (d >= 30) return false;
            const size_t back = DISTANCE[d] + take(&b, d < 4 ? 0 : (unsigned)d / 2 - 1);
            if (back > at || n > size - at) return false;
            for (const size_t end = at + n; at < end; at++) to[at] = to[at - back];   // it may reach into what it writes
        }
    }
    return !b.bad && at == size;
}
