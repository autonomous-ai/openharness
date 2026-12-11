#include "core/eye_wire.h"

#include <stdio.h>
#include <string.h>

#include "cJSON.h"
#include "cable_json_guard.h"

#define EYE_SHA_LEN 64
#define EYE_FW_MAX 32

static bool is_hex(const char *s, size_t len)
{
    if (!s || strnlen(s, len + 1) != len) return false;
    for (size_t i = 0; i < len; i++)
        if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return false;
    return true;
}

static const char *str(const cJSON *m, const char *key)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(m, key);
    return cJSON_IsString(v) && v->valuestring ? v->valuestring : NULL;
}

// A whole number in [lo, hi]: 2.5, "5" and 1e9 are refused, not rounded or clipped.
static bool whole(const cJSON *v, int lo, int hi, int *got)
{
    if (!cJSON_IsNumber(v) || !(v->valuedouble >= lo && v->valuedouble <= hi)) return false;
    *got = (int)v->valuedouble;
    return *got == v->valuedouble;
}

// At most EYE_NAME_MAX - 1 bytes, never ending inside a character: when the cut lands on a continuation byte, step
// back to the lead of its character (a character has at most 3 continuation bytes, so a run of stray ones stops it).
static void copy_name(char dst[EYE_NAME_MAX], const char *src)
{
    size_t n = strnlen(src, EYE_NAME_MAX);
    if (n == EYE_NAME_MAX) {
        n = EYE_NAME_MAX - 1;
        while (n > EYE_NAME_MAX - 4 && ((uint8_t)src[n] & 0xC0) == 0x80) n--;
    }
    memcpy(dst, src, n);
    dst[n] = 0;
}

// One character at p: its length, and its code point or -1 when malformed. A malformed sequence counts as one
// character: a byte that cannot start one, or a lead with the continuation bytes that follow it, up to its length
// (cut short, overlong, a surrogate or past U+10FFFF). Never reads past a NUL: NUL is no continuation byte.
static size_t next_char(const uint8_t *p, int32_t *cp)
{
    size_t need;
    int32_t v, min;
    if (p[0] < 0x80) { *cp = p[0]; return 1; }
    if (p[0] >= 0xC0 && p[0] <= 0xDF) { need = 1; v = p[0] & 0x1F; min = 0x80; }
    else if (p[0] >= 0xE0 && p[0] <= 0xEF) { need = 2; v = p[0] & 0x0F; min = 0x800; }
    else if (p[0] >= 0xF0 && p[0] <= 0xF7) { need = 3; v = p[0] & 0x07; min = 0x10000; }
    else { *cp = -1; return 1; }
    size_t i = 1;
    for (; i <= need && (p[i] & 0xC0) == 0x80; i++) v = (v << 6) | (p[i] & 0x3F);
    *cp = i <= need || v < min || v > 0x10FFFF || (v >= 0xD800 && v <= 0xDFFF) ? -1 : v;
    return i;
}

// Show text as the screen draws it: printable ASCII, ✓ and ✗ kept, any other character `?`, at most EYE_TEXT_MAX
// characters, so the screen never meets a byte its faces cannot draw.
static void clean_text(char dst[EYE_TEXT_BYTES], const char *src)
{
    const uint8_t *p = (const uint8_t *)src;
    size_t o = 0;
    for (unsigned chars = 0; *p && chars < EYE_TEXT_MAX; chars++) {
        int32_t cp;
        const size_t n = next_char(p, &cp);
        if (cp >= 0x20 && cp <= 0x7E) dst[o++] = (char)cp;
        else if (cp == 0x2713 || cp == 0x2717) { memcpy(dst + o, p, 3); o += 3; }
        else dst[o++] = '?';
        p += n;
    }
    dst[o] = 0;
}

static eye_read_t read_look(const cJSON *m, eye_in_t *out)
{
    const char *ask = str(m, "ask"), *agent = str(m, "agent"), *lab = str(m, "lab"), *engine = str(m, "engine");
    const char *kind = str(m, "kind");
    // The screen names the asker and its lab while it captures (the PM's third term): neither may be empty.
    if (!is_hex(ask, EYE_ASK_LEN) || !agent || !*agent || !lab || !*lab || !engine || !kind) return EYE_READ_FIELD;
    if (!strcmp(kind, "listen")) {
        int secs;
        if (!whole(cJSON_GetObjectItemCaseSensitive(m, "secs"), 1, 30, &secs)) return EYE_READ_FIELD;
        out->listen = true;
        out->secs = (uint8_t)secs;
    } else if (strcmp(kind, "look")) {
        return EYE_READ_FIELD;
    }
    out->kind = EYE_IN_LOOK;
    memcpy(out->ask, ask, EYE_ASK_LEN + 1);
    copy_name(out->agent, agent);
    copy_name(out->lab, lab);
    copy_name(out->engine, engine);
    return EYE_READ_OK;
}

static eye_read_t read_message(const cJSON *m, eye_in_t *out)
{
    const char *t = str(m, "t");
    if (!t) return EYE_READ_UNKNOWN;
    if (!strcmp(t, "welcome")) {
        int proto;
        out->kind = EYE_IN_WELCOME;
        return whole(cJSON_GetObjectItemCaseSensitive(m, "proto"), 1, 1, &proto) ? EYE_READ_OK : EYE_READ_FIELD;
    }
    if (!strcmp(t, "ping")) {
        out->kind = EYE_IN_PING;
        return EYE_READ_OK;
    }
    if (!strcmp(t, "eye.look")) return read_look(m, out);
    if (!strcmp(t, "eye.close")) {
        const char *ask = str(m, "ask"), *why = str(m, "why");
        if (!is_hex(ask, EYE_ASK_LEN) || !why || (strcmp(why, "cancelled") && strcmp(why, "timeout")))
            return EYE_READ_FIELD;
        out->kind = EYE_IN_CLOSE;
        memcpy(out->ask, ask, EYE_ASK_LEN + 1);
        return EYE_READ_OK;
    }
    if (!strcmp(t, "eye.queue")) {
        // Only the first waiting agent is shown (the pill), so only it is read.
        const cJSON *next = cJSON_GetObjectItemCaseSensitive(m, "next");
        if (!cJSON_IsArray(next)) return EYE_READ_FIELD;
        const char *agent = "";
        if (next->child && (!cJSON_IsObject(next->child) || !(agent = str(next->child, "agent")))) return EYE_READ_FIELD;
        out->kind = EYE_IN_QUEUE;
        copy_name(out->agent, agent);
        return EYE_READ_OK;
    }
    if (!strcmp(t, "eye.show")) {
        const char *agent = str(m, "agent"), *text = str(m, "text");
        if (!agent || !text) return EYE_READ_FIELD;
        out->kind = EYE_IN_SHOW;
        copy_name(out->agent, agent);
        clean_text(out->text, text);
        return EYE_READ_OK;
    }
    return EYE_READ_UNKNOWN;
}

eye_read_t eye_wire_read(const uint8_t *payload, size_t len, eye_in_t *out)
{
    memset(out, 0, sizeof *out);
    // The guard bounds depth and size before cJSON parses: its recursion must fit the link task's stack.
    if (!cable_json_guard(payload, len)) return EYE_READ_GUARD;
    cJSON *m = cJSON_ParseWithLength((const char *)payload, len);
    if (!m) return EYE_READ_JSON;
    const eye_read_t r = cJSON_IsObject(m) ? read_message(m, out) : EYE_READ_JSON;
    cJSON_Delete(m);
    if (r != EYE_READ_OK) memset(out, 0, sizeof *out);
    return r;
}

static int fit(int n, size_t cap)
{
    return n >= 0 && (size_t)n < cap ? n : -1;
}

// fw goes out unescaped, so only characters that need no JSON escape are allowed.
static bool is_fw(const char *fw)
{
    const size_t n = fw ? strnlen(fw, EYE_FW_MAX + 1) : 0;
    if (n == 0 || n > EYE_FW_MAX) return false;
    for (size_t i = 0; i < n; i++)
        if (!((fw[i] >= '0' && fw[i] <= '9') || (fw[i] >= 'a' && fw[i] <= 'z') || (fw[i] >= 'A' && fw[i] <= 'Z') ||
              fw[i] == '.' || fw[i] == '-' || fw[i] == '+'))
            return false;
    return true;
}

int eye_wire_hello(char *out, size_t cap, const char *fw, uint32_t boot)
{
    if (!is_fw(fw)) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"hello\",\"product\":\"eye\",\"fw\":\"%s\",\"proto\":1,"
                                  "\"caps\":[\"look\",\"listen\",\"show\"],\"boot\":%lu}",
                        fw, (unsigned long)boot), cap);
}

int eye_wire_pong(char *out, size_t cap)
{
    return fit(snprintf(out, cap, "{\"t\":\"pong\"}"), cap);
}

int eye_wire_state(char *out, size_t cap, eye_lens_t lens, bool aimed, bool on)
{
    static const char *const LENS[] = { "unknown", "clear", "covered" };
    if ((unsigned)lens >= sizeof LENS / sizeof LENS[0]) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"eye.state\",\"lens\":\"%s\",\"aimed\":%s,\"on\":%s}", LENS[lens],
                        aimed ? "true" : "false", on ? "true" : "false"), cap);
}

int eye_wire_fail(char *out, size_t cap, const char *ask, eye_why_t why)
{
    static const char *const WHY[] = { "dark", "covered", "off", "busy", "frame" };
    if (!is_hex(ask, EYE_ASK_LEN) || (unsigned)why >= sizeof WHY / sizeof WHY[0]) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"eye.fail\",\"ask\":\"%s\",\"why\":\"%s\"}", ask, WHY[why]), cap);
}

int eye_wire_frame_begin(char *out, size_t cap, const char *ask, uint32_t bytes, const char *sha256_hex,
                         unsigned w, unsigned h)
{
    if (!is_hex(ask, EYE_ASK_LEN) || !is_hex(sha256_hex, EYE_SHA_LEN)) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"eye.frame.begin\",\"ask\":\"%s\",\"bytes\":%lu,\"sha256\":\"%s\","
                                  "\"w\":%u,\"h\":%u,\"mime\":\"image/jpeg\"}",
                        ask, (unsigned long)bytes, sha256_hex, w, h), cap);
}

int eye_wire_frame_end(char *out, size_t cap, const char *ask)
{
    if (!is_hex(ask, EYE_ASK_LEN)) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"eye.frame.end\",\"ask\":\"%s\"}", ask), cap);
}

int eye_wire_sound_begin(char *out, size_t cap, const char *ask, uint32_t bytes)
{
    if (!is_hex(ask, EYE_ASK_LEN)) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"eye.sound.begin\",\"ask\":\"%s\",\"bytes\":%lu,\"rate\":16000,"
                                  "\"bits\":16,\"ch\":1}",
                        ask, (unsigned long)bytes), cap);
}

int eye_wire_sound_end(char *out, size_t cap, const char *ask, const char *sha256_hex)
{
    if (!is_hex(ask, EYE_ASK_LEN) || !is_hex(sha256_hex, EYE_SHA_LEN)) return -1;
    return fit(snprintf(out, cap, "{\"t\":\"eye.sound.end\",\"ask\":\"%s\",\"sha256\":\"%s\"}", ask, sha256_hex), cap);
}
