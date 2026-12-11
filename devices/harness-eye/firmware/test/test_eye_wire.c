// eye_wire: the Eye's reader and writer against the generated vocabulary vectors (argv[1], test/vectors/eye_wire.txt),
// then the cases a UTF-8 text file cannot carry (malformed bytes) and the writers' refusals. Host-only.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>

#include "cJSON.h"
#include "core/eye_wire.h"

static int checks, failures;

static void fail(const char *name, const char *what)
{
    printf("  FAIL %-28s %s\n", name, what);
    failures++;
}

#define CHECK(c) do { checks++; if (!(c)) fail(__func__, #c); } while (0)

// ── read lines ──────────────────────────────────────────────────────────────────────────────────────

// The fields each message yields, in the vectors' key order; "t" is the kind.
static const char *const WELCOME_KEYS[] = { "t", NULL };
static const char *const LOOK_KEYS[] = { "t", "ask", "agent", "lab", "engine", "listen", "secs", NULL };
static const char *const CLOSE_KEYS[] = { "t", "ask", NULL };
static const char *const QUEUE_KEYS[] = { "t", "agent", NULL };
static const char *const SHOW_KEYS[] = { "t", "agent", "text", NULL };

static const struct { const char *t; eye_in_kind_t kind; const char *const *keys; } KINDS[] = {
    { "welcome", EYE_IN_WELCOME, WELCOME_KEYS }, { "ping", EYE_IN_PING, WELCOME_KEYS },
    { "eye.look", EYE_IN_LOOK, LOOK_KEYS }, { "eye.close", EYE_IN_CLOSE, CLOSE_KEYS },
    { "eye.queue", EYE_IN_QUEUE, QUEUE_KEYS }, { "eye.show", EYE_IN_SHOW, SHOW_KEYS },
};

// A string field of eye_in_t: NUL-terminated inside its array, and equal to the expected value.
static void same_string(const char *name, const char *key, const char *got, size_t cap, const cJSON *want)
{
    char msg[512];
    if (!cJSON_IsString(want)) { snprintf(msg, sizeof msg, "%s: the vector's value is not a string", key); fail(name, msg); return; }
    if (!memchr(got, 0, cap)) { snprintf(msg, sizeof msg, "%s: not NUL-terminated within %zu bytes", key, cap); fail(name, msg); return; }
    if (strcmp(got, want->valuestring)) {
        snprintf(msg, sizeof msg, "%s: want \"%s\", got \"%s\"", key, want->valuestring, got);
        fail(name, msg);
    }
}

static void compare_field(const char *name, const char *key, const eye_in_t *in, const cJSON *want)
{
    char msg[128];
    if (!strcmp(key, "ask")) same_string(name, key, in->ask, sizeof in->ask, want);
    else if (!strcmp(key, "agent")) same_string(name, key, in->agent, sizeof in->agent, want);
    else if (!strcmp(key, "lab")) same_string(name, key, in->lab, sizeof in->lab, want);
    else if (!strcmp(key, "engine")) same_string(name, key, in->engine, sizeof in->engine, want);
    else if (!strcmp(key, "text")) same_string(name, key, in->text, sizeof in->text, want);
    else if (!strcmp(key, "listen")) {
        if (!cJSON_IsBool(want) || in->listen != cJSON_IsTrue(want)) {
            snprintf(msg, sizeof msg, "listen: want %s, got %s", cJSON_IsTrue(want) ? "true" : "false",
                     in->listen ? "true" : "false");
            fail(name, msg);
        }
    } else if (!strcmp(key, "secs")) {
        if (!cJSON_IsNumber(want) || in->secs != want->valueint) {
            snprintf(msg, sizeof msg, "secs: want %d, got %u", want->valueint, in->secs);
            fail(name, msg);
        }
    } else {
        snprintf(msg, sizeof msg, "the test does not know the field %s", key);
        fail(name, msg);
    }
}

static void run_read(const char *name, const char *json, const char *expected)
{
    eye_in_t in;
    memset(&in, 0x5a, sizeof in);   // garbage, so a field the reader forgets to set shows
    const eye_read_t r = eye_wire_read((const uint8_t *)json, strlen(json), &in);
    checks++;
    char msg[128];
    if (!strcmp(expected, "-")) {
        if (r == EYE_READ_OK) fail(name, "read a message the vectors drop");
        return;
    }
    if (r != EYE_READ_OK) { snprintf(msg, sizeof msg, "dropped (eye_read_t %d), the vectors read it", (int)r); fail(name, msg); return; }

    cJSON *want = cJSON_Parse(expected);
    const cJSON *t = cJSON_GetObjectItemCaseSensitive(want, "t");
    if (!cJSON_IsString(t)) { fail(name, "the vector's expected fields have no t"); cJSON_Delete(want); return; }
    for (size_t k = 0; k < sizeof KINDS / sizeof KINDS[0]; k++) {
        if (strcmp(KINDS[k].t, t->valuestring)) continue;
        if (in.kind != KINDS[k].kind) {
            snprintf(msg, sizeof msg, "kind: want %d (%s), got %d", (int)KINDS[k].kind, KINDS[k].t, (int)in.kind);
            fail(name, msg);
        }
        int n = 0;
        for (const char *const *key = KINDS[k].keys; *key; key++, n++) {
            if (!strcmp(*key, "t")) continue;
            const cJSON *v = cJSON_GetObjectItemCaseSensitive(want, *key);
            if (!v) { snprintf(msg, sizeof msg, "the vector has no %s", *key); fail(name, msg); continue; }
            compare_field(name, *key, &in, v);
        }
        if (cJSON_GetArraySize(want) != n) fail(name, "the vector names a field its message does not yield");
        cJSON_Delete(want);
        return;
    }
    snprintf(msg, sizeof msg, "the test does not know t \"%s\"", t->valuestring);
    fail(name, msg);
    cJSON_Delete(want);
}

// ── write lines ─────────────────────────────────────────────────────────────────────────────────────

// Each case's arguments; scripts/gen_eye_vectors.py writes the same values.
#define ASK "9f86d081884c7d659a2feaa0c55ad015"
#define SHA "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

static int w_hello(char *o, size_t c) { return eye_wire_hello(o, c, "0.1.0", 3735928559u); }
static int w_pong(char *o, size_t c) { return eye_wire_pong(o, c); }
static int w_state_unknown(char *o, size_t c) { return eye_wire_state(o, c, EYE_LENS_UNKNOWN, false, true); }
static int w_state_covered(char *o, size_t c) { return eye_wire_state(o, c, EYE_LENS_COVERED, true, true); }
static int w_state_clear_off(char *o, size_t c) { return eye_wire_state(o, c, EYE_LENS_CLEAR, true, false); }
static int w_fail_dark(char *o, size_t c) { return eye_wire_fail(o, c, ASK, EYE_WHY_DARK); }
static int w_fail_covered(char *o, size_t c) { return eye_wire_fail(o, c, ASK, EYE_WHY_COVERED); }
static int w_fail_off(char *o, size_t c) { return eye_wire_fail(o, c, ASK, EYE_WHY_OFF); }
static int w_fail_busy(char *o, size_t c) { return eye_wire_fail(o, c, ASK, EYE_WHY_BUSY); }
static int w_fail_frame(char *o, size_t c) { return eye_wire_fail(o, c, ASK, EYE_WHY_FRAME); }
static int w_frame_begin(char *o, size_t c) { return eye_wire_frame_begin(o, c, ASK, 123456, SHA, 640, 480); }
static int w_frame_end(char *o, size_t c) { return eye_wire_frame_end(o, c, ASK); }
static int w_sound_begin(char *o, size_t c) { return eye_wire_sound_begin(o, c, ASK, 5u * 16000u * 2u); }
static int w_sound_end(char *o, size_t c) { return eye_wire_sound_end(o, c, ASK, SHA); }

static struct { const char *name; int (*write)(char *, size_t); bool seen; } WRITERS[] = {
    { "hello", w_hello, false }, { "pong", w_pong, false },
    { "state_unknown_false_true", w_state_unknown, false }, { "state_covered", w_state_covered, false },
    { "state_clear_off", w_state_clear_off, false },
    { "fail_dark", w_fail_dark, false }, { "fail_covered", w_fail_covered, false }, { "fail_off", w_fail_off, false },
    { "fail_busy", w_fail_busy, false }, { "fail_frame", w_fail_frame, false },
    { "frame_begin", w_frame_begin, false }, { "frame_end", w_frame_end, false },
    { "sound_begin_5s", w_sound_begin, false }, { "sound_end", w_sound_end, false },
};

static void run_write(const char *name, const char *want)
{
    char msg[2 * EYE_JSON_MAX + 32];
    for (size_t k = 0; k < sizeof WRITERS / sizeof WRITERS[0]; k++) {
        if (strcmp(WRITERS[k].name, name)) continue;
        WRITERS[k].seen = true;
        char out[EYE_JSON_MAX];
        const int n = WRITERS[k].write(out, sizeof out);
        checks++;
        if (n < 0 || (size_t)n != strlen(want) || memcmp(out, want, (size_t)n)) {
            snprintf(msg, sizeof msg, "bytes differ\n       want %s\n       got  %.*s", want, n < 0 ? 0 : n, out);
            fail(name, msg);
            return;
        }
        // The cap: exactly the length plus its NUL fits, one byte less is refused.
        checks++;
        if (WRITERS[k].write(out, (size_t)n + 1) != n || WRITERS[k].write(out, (size_t)n) != -1)
            fail(name, "a cap of length + 1 must fit and a cap of length must be refused");
        return;
    }
    fail(name, "no writer case in the test for this vector");
}

// ── what the vector file cannot carry ───────────────────────────────────────────────────────────────

static eye_read_t read_str(const char *json, eye_in_t *in)
{
    return eye_wire_read((const uint8_t *)json, strlen(json), in);
}

// A malformed UTF-8 sequence is one character, drawn as `?`: a lead cut short by an ASCII byte, a byte that cannot
// start one, a stray continuation, an overlong form, a surrogate, and a lead cut short by the end.
static void show_text_malformed(void)
{
    eye_in_t in;
    CHECK(read_str("{\"t\":\"eye.show\",\"agent\":\"B\",\"text\":\"a\xe2\x9c" "b\xff" "c\x80" "d\xc0\xaf" "e\xed\xa0\x80"
                   "f\xf0\x9f\x98\"}", &in) == EYE_READ_OK);
    CHECK(!strcmp(in.text, "a?b?c?d?e?f?"));
}

// A raw NUL inside the payload is no message: the guard refuses control bytes.
static void nul_in_payload(void)
{
    eye_in_t in;
    static const uint8_t msg[] = "{\"t\":\"ping\"\0}";
    CHECK(eye_wire_read(msg, sizeof msg - 1, &in) != EYE_READ_OK);
}

// Writers refuse a value the vocabulary does not allow, so it never reaches the cable.
static void writers_refuse_bad_fields(void)
{
    char out[EYE_JSON_MAX];
    CHECK(eye_wire_fail(out, sizeof out, "9F86D081884C7D659A2FEAA0C55AD015", EYE_WHY_DARK) == -1);
    CHECK(eye_wire_fail(out, sizeof out, ASK "0", EYE_WHY_DARK) == -1);
    CHECK(eye_wire_fail(out, sizeof out, NULL, EYE_WHY_DARK) == -1);
    CHECK(eye_wire_fail(out, sizeof out, ASK, (eye_why_t)5) == -1);
    CHECK(eye_wire_state(out, sizeof out, (eye_lens_t)3, false, true) == -1);
    CHECK(eye_wire_frame_end(out, sizeof out, "9f86d081884c7d659a2feaa0c55ad01") == -1);
    CHECK(eye_wire_frame_begin(out, sizeof out, ASK, 1, "ba7816bf", 640, 480) == -1);
    CHECK(eye_wire_sound_end(out, sizeof out, ASK, SHA "0") == -1);
    CHECK(eye_wire_hello(out, sizeof out, "0.1.0\",\"on\":true", 1) == -1);
    CHECK(eye_wire_hello(out, sizeof out, "", 1) == -1);
}

// ── driver ──────────────────────────────────────────────────────────────────────────────────────────

static int split(char *line, char **fields, int max)
{
    int n = 0;
    char *p = line;
    while (n < max) {
        fields[n++] = p;
        char *tab = strchr(p, '\t');
        if (!tab) break;
        *tab = 0;
        p = tab + 1;
    }
    return n;
}

int main(int argc, char **argv)
{
    if (argc < 2) { fprintf(stderr, "usage: %s test/vectors/eye_wire.txt\n", argv[0]); return 2; }
    FILE *f = fopen(argv[1], "r");
    if (!f) { fprintf(stderr, "cannot open %s\n", argv[1]); return 2; }

    int reads = 0;
    char *line = NULL;
    size_t cap = 0;
    ssize_t len;
    while ((len = getline(&line, &cap, f)) > 0) {
        while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) line[--len] = 0;
        if (len == 0 || line[0] == '#') continue;
        char *field[5];
        const int n = split(line, field, 5);
        if (n == 4 && !strcmp(field[0], "read")) { run_read(field[1], field[2], field[3]); reads++; }
        else if (n == 3 && !strcmp(field[0], "write")) run_write(field[1], field[2]);
        else { fail(field[0], "unreadable vector line"); }
    }
    free(line);
    fclose(f);

    if (!reads) fail("vectors", "no read lines");
    for (size_t k = 0; k < sizeof WRITERS / sizeof WRITERS[0]; k++)
        if (!WRITERS[k].seen) fail(WRITERS[k].name, "a writer case with no vector");

    show_text_malformed();
    nul_in_payload();
    writers_refuse_bad_fields();

    printf("test_eye_wire: %s: %d checks, %d failure(s)\n", failures ? "FAILED" : "ok", checks, failures);
    return failures ? 1 : 0;
}
