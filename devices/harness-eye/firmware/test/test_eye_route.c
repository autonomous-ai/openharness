// eye_route: every host frame becomes one event. A JSON frame the wire reads whole is EV_MSG with its fields; any other
// frame (a refused message, a type the host may not send, nothing at all) is EV_DROPPED. Each read vector of argv[1]
// (test/vectors/eye_wire.txt) goes through the router, so the router and the wire agree line by line. Host-only.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>

#include "cable_frame.h"
#include "core/eye_route.h"
#include "core/eye_wire.h"

static int checks, failures;

static void fail(const char *name, const char *what)
{
    printf("  FAIL %-28s %s\n", name, what);
    failures++;
}

#define CHECK(name, c) do { checks++; if (!(c)) fail(name, #c); } while (0)

static const char LOOK[] = "{\"t\":\"eye.look\",\"ask\":\"9f86d081884c7d659a2feaa0c55ad015\",\"agent\":\"Builder08\","
                           "\"lab\":\"Anthropic\",\"engine\":\"Claude Code\",\"kind\":\"look\"}";

// Garbage first, so a field the router forgets to write shows.
static eye_event_t route(uint8_t type, const void *payload, size_t len, uint32_t now_ms)
{
    eye_event_t ev;
    memset(&ev, 0x5a, sizeof ev);
    eye_route(type, payload, len, now_ms, &ev);
    return ev;
}

static void dropped(const char *name, uint8_t type, const void *payload, size_t len)
{
    const eye_event_t ev = route(type, payload, len, 4242);
    CHECK(name, ev.kind == EYE_EV_DROPPED);
    CHECK(name, ev.now_ms == 4242);
    CHECK(name, ev.gen == 0);
}

// The vector file's look, field by field.
static void look_gives_msg(void)
{
    const eye_event_t ev = route(CABLE_TYPE_JSON, LOOK, strlen(LOOK), 1234);
    CHECK(__func__, ev.kind == EYE_EV_MSG);
    CHECK(__func__, ev.now_ms == 1234);
    CHECK(__func__, ev.gen == 0);
    CHECK(__func__, ev.u.msg.kind == EYE_IN_LOOK);
    CHECK(__func__, !strcmp(ev.u.msg.ask, "9f86d081884c7d659a2feaa0c55ad015"));
    CHECK(__func__, !strcmp(ev.u.msg.agent, "Builder08"));
    CHECK(__func__, !strcmp(ev.u.msg.lab, "Anthropic"));
    CHECK(__func__, !strcmp(ev.u.msg.engine, "Claude Code"));
    CHECK(__func__, !ev.u.msg.listen);
    CHECK(__func__, ev.u.msg.secs == 0);
}

// An unknown t, broken JSON and a guard failure: each is the wire's own refusal, and each is a drop.
static void refusals_give_dropped(void)
{
    static const char *const unknown = "{\"t\":\"eye.ask\",\"ask\":\"9f86d081884c7d659a2feaa0c55ad015\"}";
    static const char *const broken = "{\"t\":\"ping\",}";
    static const char *const deep = "{\"t\":\"ping\",\"x\":[[[[[[[[[[[[1]]]]]]]]]]]]}";
    eye_in_t in;
    CHECK(__func__, eye_wire_read((const uint8_t *)unknown, strlen(unknown), &in) == EYE_READ_UNKNOWN);
    CHECK(__func__, eye_wire_read((const uint8_t *)broken, strlen(broken), &in) == EYE_READ_JSON);
    CHECK(__func__, eye_wire_read((const uint8_t *)deep, strlen(deep), &in) == EYE_READ_GUARD);
    dropped("unknown_t", CABLE_TYPE_JSON, unknown, strlen(unknown));
    dropped("broken_json", CABLE_TYPE_JSON, broken, strlen(broken));
    dropped("guard", CABLE_TYPE_JSON, deep, strlen(deep));
}

// A type the host may not send is dropped even when its bytes are a valid look: the type, not the bytes, says what a
// frame is, and an image, sound, firmware, log or pet frame from the host is none of the Eye's messages.
static void other_types_give_dropped(void)
{
    static const uint8_t types[] = { CABLE_TYPE_IMG, CABLE_TYPE_PCM, CABLE_TYPE_FW, CABLE_TYPE_LOG, CABLE_TYPE_PET,
                                     0x00, 0x07, 0xff };
    for (size_t i = 0; i < sizeof types; i++) {
        char name[32];
        snprintf(name, sizeof name, "type_0x%02x", types[i]);
        dropped(name, types[i], LOOK, strlen(LOOK));
    }
}

// Frames the decoder can hand over but no reader takes: nothing, a NUL inside, and more than the envelope carries.
static void bounds_give_dropped(void)
{
    static const char nul[] = "{\"t\":\"ping\"}\0x";
    dropped("empty", CABLE_TYPE_JSON, "", 0);
    dropped("null", CABLE_TYPE_JSON, NULL, 0);
    dropped("nul_inside", CABLE_TYPE_JSON, nul, sizeof nul - 1);
    const size_t big = CABLE_MAX_PAYLOAD + 1;
    char *p = malloc(big);
    if (!p) { fail(__func__, "no memory"); return; }
    memset(p, ' ', big);
    memcpy(p, "{\"t\":\"ping\"}", 12);   // a ping padded past the envelope's payload cap
    dropped("over_payload_cap", CABLE_TYPE_JSON, p, big);
    free(p);
}

// now_ms is the event's own clock, copied as given, the wrap included.
static void now_copied(void)
{
    static const uint32_t times[] = { 0, 1, 20000, 0x7fffffffu, 0xffffffffu };
    for (size_t i = 0; i < sizeof times / sizeof times[0]; i++) {
        CHECK(__func__, route(CABLE_TYPE_JSON, "{\"t\":\"ping\"}", 12, times[i]).now_ms == times[i]);
        CHECK(__func__, route(CABLE_TYPE_IMG, "x", 1, times[i]).now_ms == times[i]);
    }
}

// Tabs split a vector line; the JSON never holds one.
static int split(char *line, char **field, int max)
{
    int n = 0;
    for (char *p = line; n < max; n++) {
        field[n] = p;
        char *tab = strchr(p, '\t');
        if (!tab) return n + 1;
        *tab = 0;
        p = tab + 1;
    }
    return n;
}

// Every read vector through the router: a dropped one ("-") is EV_DROPPED, every other is EV_MSG with what the wire
// itself reads from the same bytes.
static int vectors(const char *path)
{
    FILE *f = fopen(path, "r");
    if (!f) { fail("vectors", "cannot open the vector file"); return 0; }
    int reads = 0;
    char *line = NULL;
    size_t cap = 0;
    ssize_t len;
    while ((len = getline(&line, &cap, f)) > 0) {
        while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) line[--len] = 0;
        if (len == 0 || line[0] == '#') continue;
        char *field[5];
        if (split(line, field, 5) != 4 || strcmp(field[0], "read")) continue;
        reads++;
        const char *name = field[1], *json = field[2];
        const eye_event_t ev = route(CABLE_TYPE_JSON, json, strlen(json), 777);
        CHECK(name, ev.now_ms == 777);
        if (!strcmp(field[3], "-")) {
            CHECK(name, ev.kind == EYE_EV_DROPPED);
            continue;
        }
        eye_in_t want;
        CHECK(name, eye_wire_read((const uint8_t *)json, strlen(json), &want) == EYE_READ_OK);
        CHECK(name, ev.kind == EYE_EV_MSG);
        CHECK(name, !memcmp(&ev.u.msg, &want, sizeof want));
    }
    free(line);
    fclose(f);
    return reads;
}

int main(int argc, char **argv)
{
    if (argc < 2) { fprintf(stderr, "usage: %s test/vectors/eye_wire.txt\n", argv[0]); return 2; }
    look_gives_msg();
    refusals_give_dropped();
    other_types_give_dropped();
    bounds_give_dropped();
    now_copied();
    if (!vectors(argv[1])) fail("vectors", "no read lines");
    printf("test_eye_route: %s: %d checks, %d failure(s)\n", failures ? "FAILED" : "ok", checks, failures);
    return failures ? 1 : 0;
}
