#include "stt_codec.h"

#include <stdio.h>
#include <string.h>

#include "cJSON.h"

static void le16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void le32(uint8_t *p, uint32_t v) { le16(p, (uint16_t)v); le16(p + 2, (uint16_t)(v >> 16)); }

void stt_wav_header(uint8_t out[STT_WAV_HEADER], uint32_t pcm_bytes, uint32_t rate)
{
    memcpy(out, "RIFF", 4);
    le32(out + 4, 36 + pcm_bytes);
    memcpy(out + 8, "WAVEfmt ", 8);
    le32(out + 16, 16);           // fmt chunk size
    le16(out + 20, 1);            // PCM
    le16(out + 22, 1);            // mono
    le32(out + 24, rate);
    le32(out + 28, rate * 2);     // byte rate: 16-bit mono
    le16(out + 32, 2);            // block align
    le16(out + 34, 16);           // bits per sample
    memcpy(out + 36, "data", 4);
    le32(out + 40, pcm_bytes);
}

// ── protobuf, the few wire shapes this needs ──────────────────────────────────────────────────────────

static size_t varint_len(uint64_t v)
{
    size_t n = 1;
    while (v >= 0x80) { v >>= 7; n++; }
    return n;
}

static size_t put_varint(uint8_t *p, uint64_t v)
{
    size_t n = 0;
    while (v >= 0x80) { p[n++] = (uint8_t)(v | 0x80); v >>= 7; }
    p[n++] = (uint8_t)v;
    return n;
}

#define TAG(field, wire) ((uint8_t)(((field) << 3) | (wire)))
enum { WIRE_VARINT = 0, WIRE_I64 = 1, WIRE_LEN = 2, WIRE_I32 = 5 };

size_t stt_riva_prefix(uint8_t *out, size_t cap, const char *language_code, uint32_t rate,
                       uint32_t pcm_bytes)
{
    size_t lang = strlen(language_code);
    if (lang > 32) return 0;
    uint8_t config[64];
    size_t c = 0;
    config[c++] = TAG(1, WIRE_VARINT); config[c++] = 1;                       // encoding = LINEAR_PCM
    config[c++] = TAG(2, WIRE_VARINT); c += put_varint(config + c, rate);     // sample_rate_hertz
    config[c++] = TAG(3, WIRE_LEN);    c += put_varint(config + c, lang);     // language_code
    memcpy(config + c, language_code, lang); c += lang;
    config[c++] = TAG(4, WIRE_VARINT); config[c++] = 1;                       // max_alternatives = 1
    config[c++] = TAG(7, WIRE_VARINT); config[c++] = 1;                       // audio_channel_count = 1
    config[c++] = TAG(11, WIRE_VARINT); config[c++] = 1;                      // enable_automatic_punctuation

    // RecognizeRequest { config(1), audio(2) }; the audio's bytes are not part of the prefix.
    uint64_t msg = 1 + varint_len(c) + c + 1 + varint_len(pcm_bytes) + (uint64_t)pcm_bytes;
    size_t need = 5 + 1 + varint_len(c) + c + 1 + varint_len(pcm_bytes);
    if (need > cap || msg > 0xffffffffu) return 0;
    size_t n = 0;
    out[n++] = 0;                                  // gRPC: not compressed
    out[n++] = (uint8_t)(msg >> 24); out[n++] = (uint8_t)(msg >> 16);
    out[n++] = (uint8_t)(msg >> 8);  out[n++] = (uint8_t)msg;
    out[n++] = TAG(1, WIRE_LEN); n += put_varint(out + n, c);
    memcpy(out + n, config, c); n += c;
    out[n++] = TAG(2, WIRE_LEN); n += put_varint(out + n, pcm_bytes);
    return n;
}

bool stt_grpc_message(const uint8_t *body, size_t len, const uint8_t **msg, size_t *msg_len)
{
    if (len < 5 || body[0] != 0) return false;
    uint32_t n = ((uint32_t)body[1] << 24) | ((uint32_t)body[2] << 16) | ((uint32_t)body[3] << 8) | body[4];
    if (n > len - 5) return false;
    *msg = body + 5;
    *msg_len = n;
    return true;
}

typedef struct { const uint8_t *p, *end; } pb_t;

static bool get_varint(pb_t *r, uint64_t *v)
{
    *v = 0;
    for (int shift = 0; shift < 64; shift += 7) {
        if (r->p >= r->end) return false;
        uint8_t b = *r->p++;
        *v |= (uint64_t)(b & 0x7f) << shift;
        if (!(b & 0x80)) return true;
    }
    return false;
}

// The next field: its number, and for a LEN field its bytes. Other wire types are skipped over.
// Returns false at the end (*ok true) or on a malformed field (*ok false).
static bool next_field(pb_t *r, uint32_t *field, pb_t *sub, bool *ok)
{
    *ok = true;
    if (r->p >= r->end) return false;
    uint64_t key, v;
    if (!get_varint(r, &key) || (key >> 3) == 0 || (key >> 3) > 0x1fffffff) { *ok = false; return false; }
    *field = (uint32_t)(key >> 3);
    sub->p = sub->end = NULL;
    switch (key & 7) {
    case WIRE_VARINT: if (!get_varint(r, &v)) { *ok = false; return false; } break;
    case WIRE_I64: if (r->end - r->p < 8) { *ok = false; return false; } r->p += 8; break;
    case WIRE_I32: if (r->end - r->p < 4) { *ok = false; return false; } r->p += 4; break;
    case WIRE_LEN:
        if (!get_varint(r, &v) || v > (uint64_t)(r->end - r->p)) { *ok = false; return false; }
        sub->p = r->p; sub->end = r->p + v; r->p += v;
        break;
    default: *ok = false; return false;
    }
    return true;
}

// The longest prefix of s[0..n) that fits in room bytes and ends on a UTF-8 character boundary.
static size_t utf8_fit(const char *s, size_t n, size_t room)
{
    if (n <= room) return n;
    size_t k = room;
    while (k > 0 && ((unsigned char)s[k] & 0xc0) == 0x80) k--;
    return k;
}

// Appends s[0..n), trimmed, to out with one space before it when out already has words.
static void append_words(char *out, size_t cap, size_t *used, const char *s, size_t n)
{
    while (n && (unsigned char)*s <= ' ') { s++; n--; }
    while (n && (unsigned char)s[n - 1] <= ' ') n--;
    if (!n || *used + 1 >= cap) return;
    if (*used) {
        if (*used + 2 >= cap) return;
        out[(*used)++] = ' ';
    }
    size_t k = utf8_fit(s, n, cap - 1 - *used);
    memcpy(out + *used, s, k);
    *used += k;
    out[*used] = 0;
}

stt_pick_t stt_riva_transcript(const uint8_t *msg, size_t len, char *out, size_t cap)
{
    if (!cap) return STT_PICK_BAD;
    out[0] = 0;
    size_t used = 0;
    pb_t resp = { msg, msg + len }, result, alt, field;
    uint32_t f;
    bool ok;
    while (next_field(&resp, &f, &result, &ok)) {
        if (f != 1 || !result.p) continue;                         // results(1)
        bool first_alt = true;
        while (next_field(&result, &f, &alt, &ok)) {
            if (f != 1 || !alt.p || !first_alt) continue;           // alternatives(1), the first only
            first_alt = false;
            while (next_field(&alt, &f, &field, &ok))
                if (f == 1 && field.p)                              // transcript(1)
                    append_words(out, cap, &used, (const char *)field.p, (size_t)(field.end - field.p));
            if (!ok) return STT_PICK_BAD;
        }
        if (!ok) return STT_PICK_BAD;
    }
    if (!ok) return STT_PICK_BAD;
    return used ? STT_PICK_TEXT : STT_PICK_EMPTY;
}

static stt_pick_t pick_string(const cJSON *item, char *out, size_t cap)
{
    if (!cap) return STT_PICK_BAD;
    out[0] = 0;
    if (!cJSON_IsString(item) || !item->valuestring) return STT_PICK_BAD;
    size_t used = 0;
    append_words(out, cap, &used, item->valuestring, strlen(item->valuestring));
    return used ? STT_PICK_TEXT : STT_PICK_EMPTY;
}

stt_pick_t stt_deepgram_transcript(const char *json, char *out, size_t cap)
{
    cJSON *root = cJSON_Parse(json);
    const cJSON *results = cJSON_GetObjectItemCaseSensitive(root, "results");
    const cJSON *channels = cJSON_GetObjectItemCaseSensitive(results, "channels");
    const cJSON *alts = cJSON_GetObjectItemCaseSensitive(cJSON_GetArrayItem(channels, 0), "alternatives");
    const cJSON *text = cJSON_GetObjectItemCaseSensitive(cJSON_GetArrayItem(alts, 0), "transcript");
    stt_pick_t r = pick_string(text, out, cap);
    cJSON_Delete(root);
    return r;
}

stt_pick_t stt_openai_text(const char *json, char *out, size_t cap)
{
    cJSON *root = cJSON_Parse(json);
    stt_pick_t r = pick_string(cJSON_GetObjectItemCaseSensitive(root, "text"), out, cap);
    cJSON_Delete(root);
    return r;
}

size_t stt_multipart_head(char *out, size_t cap, const char *boundary, const char *model)
{
    int n = snprintf(out, cap,
                     "--%s\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n%s\r\n"
                     "--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.wav\"\r\n"
                     "Content-Type: audio/wav\r\n\r\n",
                     boundary, model, boundary);
    return n > 0 && (size_t)n < cap ? (size_t)n : 0;
}

size_t stt_multipart_tail(char *out, size_t cap, const char *boundary)
{
    int n = snprintf(out, cap, "\r\n--%s--\r\n", boundary);
    return n > 0 && (size_t)n < cap ? (size_t)n : 0;
}

static const char *const GRPC_NAMES[] = {
    "OK", "CANCELLED", "UNKNOWN", "INVALID_ARGUMENT", "DEADLINE_EXCEEDED", "NOT_FOUND",
    "ALREADY_EXISTS", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED",
    "OUT_OF_RANGE", "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS", "UNAUTHENTICATED",
};

void stt_failure_words(int http_status, int grpc_status, char *out, size_t cap)
{
    if (grpc_status == 7 || grpc_status == 16 || http_status == 401 || http_status == 403)
        snprintf(out, cap, "Key refused");
    else if (grpc_status == 4)
        snprintf(out, cap, "Timed out");
    else if (grpc_status > 0 && grpc_status < (int)(sizeof GRPC_NAMES / sizeof GRPC_NAMES[0]))
        snprintf(out, cap, "Service error %s", GRPC_NAMES[grpc_status]);
    else if (grpc_status > 0)
        snprintf(out, cap, "Service error gRPC %d", grpc_status);
    else
        snprintf(out, cap, "Service error %d", http_status);
}
