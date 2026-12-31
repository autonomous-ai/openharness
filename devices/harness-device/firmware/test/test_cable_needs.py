"""The needs rows off the wire: the real callback, dispatch, handlers, capability and rows, with the board's cJSON.

A row is what a press names to the computer, so one that does not fit is dropped whole, never cut. Requires IDF_PATH.
"""
from pathlib import Path
import os
import re
import subprocess
import tempfile
from native_shapes import MAIN

source = Path(os.environ.get('CABLE_NEEDS_SOURCE', MAIN / 'cable_client.c')).read_text()
json_dir = Path(os.environ['IDF_PATH']) / 'components/json/cJSON'


def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match.group(0) + '\n'


# The dispatcher's own preamble and the four messages this is about, in its order.
whole = function('handle_message')
cases = re.findall(r'^    if \(strcmp\(t, "(?:welcome|needs|needs\.text|clarify\.result)"\) == 0\) [^\n]*$', whole, re.M)
assert len(cases) == 4, f'handle_message takes no needs, needs.text or clarify.result: {cases}'
dispatch = whole[:whole.index('    if (strcmp(t, "welcome")')] + '\n'.join(cases) + '\n    s_unknown++;\n}\n'

code = r'''
#include "cJSON.h"
#include "cable_features.h"
#include "cable_frame.h"
#include "cable_json_guard.h"
#include "ui/habitat/needs.h"
#include <assert.h>
#include <ctype.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
// Every log line, in a ring; the measure's lines ("session up " and a number) also counted, the last one kept.
static char logged[8][96], timed_last[96];
static unsigned log_count, timed_count;
static void log_line(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void log_line(const char *fmt, ...) {
    char *line = logged[log_count++ % 8];
    va_list ap; va_start(ap, fmt); vsnprintf(line, sizeof logged[0], fmt, ap); va_end(ap);
    if (!strncmp(line, "session up ", 11) && isdigit((unsigned char)line[11])) { timed_count++; strcpy(timed_last, line); }
}
#define ESP_LOGI(tag, ...) log_line(__VA_ARGS__)
#define EXT_RAM_BSS_ATTR
#define portMAX_DELAY 0
static atomic_bool s_session;
static atomic_uint s_features;
static bool s_shown;
static int64_t s_last_rx_us, clock_us, s_host_at_us = -1;
static uint32_t s_bad, s_unknown, s_agents_generation;
static int s_agents_lock, s_agent_count, s_agents_total, s_machines;
static bool s_has_window, s_agents_machine_view, s_agents_building;
static int s_needs_list = -1;
static char s_agents_tab[48], s_machine_name[40], s_machine_id[48];
static unsigned allocations, live, fail_at;
static void *allocate(size_t n) {
    if (++allocations == fail_at) return NULL;
    void *p = malloc(n); if (p) live++; return p;
}
static void deallocate(void *p) { if (p) { assert(live); live--; free(p); } }
static int64_t esp_timer_get_time(void) { return ++clock_us; }
static void fw_update_slice(const uint8_t *p, size_t n) { (void)p; (void)n; assert(!"firmware"); }
static void handle_pet_slice(const uint8_t *p, size_t n) { (void)p; (void)n; assert(!"pet"); }
static void fw_update_abort(const char *why) { (void)why; }
static void pet_forget_transfer(void) {}
static unsigned pet_refusals;
static void pet_refuse_transfer(void) { pet_refusals++; }
static void ui_request_agent_reload(void) {}
static void ui_machines_clear(void) {}
static void ui_apps_forget(void) {}
static void cable_machines_clear(int *m) { (void)m; }
static void cable_link_set_log_framing(bool on) { (void)on; }
static unsigned disconnects, machines_asked, agents_asked;
static void ui_set_connected(bool on) { disconnects += !on; }
static void ui_glass_session(void) {}
static unsigned chief_welcomes, chief_fresh, chief_unlinks;
static bool chief_named, chief_anew;
static unsigned chief_moves;
static bool ui_chief_welcome(bool chief, bool fresh, bool moved)
{
    chief_welcomes++; chief_fresh += fresh; chief_moves += moved; chief_named = chief;
    return chief_anew;
}
static void ui_chief_unlinked(void) { chief_unlinks++; }
static bool ui_chief_here(void) { return chief_named; }
enum { FOR_DIAL = 1, FOR_CHIEF = 2 };
static bool s_chief;   // Chief's end of the cable is test_chief_wire.c's
static void pro_cable_on_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t len, void *ctx) { (void)version; (void)type; (void)payload; (void)len; (void)ctx; }
static void pro_cable_passes(const cJSON *root) { (void)root; }
static void ui_set_selected_machine(const char *id) { (void)id; }
static void last_words_report(void) {}
static void xSemaphoreTake(int lock, int wait) { (void)lock; (void)wait; }
static void xSemaphoreGive(int lock) { (void)lock; }
static cJSON *msg(const char *t) {
    machines_asked += !strcmp(t, "machines.list");
    agents_asked += !strcmp(t, "agents.list");
    return NULL;
}
static bool send_json(cJSON *root) { (void)root; return true; }

// What the UI is told, and the rows themselves: the production module, so the two halves meet here.
static ht_needs_t needs;
static unsigned replaces, forgets, results, beeps;
static ht_need_t rows[HT_NEEDS_MAX];
static int row_count, row_total;
static bool ui_needs_replace(const ht_need_t *r, int count, int total) {
    assert(count >= 0 && count <= HT_NEEDS_MAX);
    replaces++; row_count = count; row_total = total;
    memcpy(rows, r, (size_t)count * sizeof *r);
    return ht_needs_replace(&needs, r, count, total, 1000);
}
static void ui_needs_forget(void) { forgets++; ht_needs_forget(&needs); }
static char result_id[16], result_request[24], result_line[120];
static bool result_ok, result_has_line;
static void ui_clarify_result(const char *id, const char *request, bool ok, const char *line) {
    assert(id && *id && strlen(id) < sizeof result_id && request && *request && strlen(request) < sizeof result_request);
    assert(!line || strlen(line) < sizeof result_line);
    results++; result_ok = ok; result_has_line = line != NULL;
    strcpy(result_id, id); strcpy(result_request, request); strcpy(result_line, line ? line : "");
}
static void audio_notify_done(void) { beeps++; }
static unsigned texts;
static char text_id[16], text_full[HT_NEEDS_TEXT_BYTES];
static void ui_needs_text(const char *id, const char *text) {
    assert(id && *id && strlen(id) < sizeof text_id && text && *text && strlen(text) < sizeof text_full);
    texts++; strcpy(text_id, id); strcpy(text_full, text);
}
'''
for name in ['cable_client_supports', 'str_of', 'bool_of', 'count_of', 'need_text', 'handle_needs', 'handle_needs_text',
             'handle_clarify_result', 'lists_forget', 'session_up', 'link_down', 'session_down']:
    code += function(name)
code += dispatch + function('frame_for') + function('on_frame')
code += r'''
static char wire[CABLE_MAX_PAYLOAD + 1];
static void deliver(void) {
    on_frame(1, CABLE_TYPE_JSON, (const uint8_t *)wire, strlen(wire), NULL);
    assert(!live);
}
static void say(const char *json) { assert(strlen(json) < sizeof wire); strcpy(wire, json); deliver(); }
#define WELCOME_NEEDS "{\"t\":\"welcome\",\"features\":[\"form\",\"needs\"]}"
#define WELCOME_OLD   "{\"t\":\"welcome\",\"features\":[\"form\"]}"
#define WELCOME_CHIEF "{\"t\":\"welcome\",\"features\":[\"form\",\"chief\"]}"
#define WELCOME_TEXT  "{\"t\":\"welcome\",\"features\":[\"form\",\"needs\",\"needsText\"]}"

enum { FIELDS = 13 };
static const char *const KEYS[FIELDS] = {"id", "agentId", "name", "machine", "engine", "text", "where",
                                         "ageS", "kind", "act", "ring", "take", "once"};
static const char *const PLAIN[FIELDS] = {NULL, "\"agent\"", "\"Cody\"", "\"Mac\"", "\"claude\"", "\"Ship it?\"", "\"Orca\"",
                                          "5", "\"card\"", "\"v\"", NULL, NULL, NULL};
// A row with one field of the test's own JSON; "-" leaves that field out.
static void row(const char *id, const char *key, const char *json) {
    size_t n = strlen(wire);
    const char *sep = "{";
    for (int i = 0; i < FIELDS; i++) {
        char own[32]; snprintf(own, sizeof own, "\"%s\"", id);
        const char *value = key && !strcmp(KEYS[i], key) ? json : i ? PLAIN[i] : own;
        if (!value || !strcmp(value, "-")) continue;
        n += (size_t)snprintf(wire + n, sizeof wire - n, "%s\"%s\":%s", sep, KEYS[i], value);
        assert(n < sizeof wire);
        sep = ",";
    }
    strcat(wire, "}");
}
static void begin(const char *total) {
    snprintf(wire, sizeof wire, "{\"t\":\"needs\",\"total\":%s,\"items\":[", total);
}
static void end(void) { strcat(wire, "]}"); deliver(); }
// One row of the test's own between two whole ones: it is there or it is not, and they are whole either way.
static bool kept(const char *key, const char *json) {
    unsigned before = replaces;
    begin("3"); row("first", NULL, NULL); strcat(wire, ","); row("tested", key, json); strcat(wire, ",");
    row("last", NULL, NULL); end();
    assert(replaces == before + 1 && (row_count == 2 || row_count == 3) && row_total == 3);
    const ht_need_t *a = &rows[0], *z = &rows[row_count - 1];
    assert(!strcmp(a->id, "first") && !strcmp(z->id, "last"));
    for (int i = 0; i < 2; i++, a = z)
        assert(!strcmp(a->agent, "agent") && !strcmp(a->name, "Cody") && !strcmp(a->machine, "Mac") &&
               !strcmp(a->engine, "claude") && !strcmp(a->text, "Ship it?") && !strcmp(a->where, "Orca") &&
               a->kind == HT_NEED_CARD && a->act == HT_NEED_VOICE && !a->ring && !a->take && !a->once);
    return row_count == 3;
}
static const char *drawn(const ht_need_t *r, int field) {
    const char *const of[] = {r->id, r->agent, r->name, r->machine, r->engine, r->text, r->where};
    return of[field];
}
static void text_fields(void) {
    static const struct { size_t max; bool must; } limit[] = {
        {15, true}, {47, true}, {39, false}, {39, false}, {11, false}, {239, true}, {23, false}};
    for (int f = 0; f < 7; f++) {
        for (size_t n = 0; n <= limit[f].max * 2 + 2; n++) {
            char json[600] = "\"";
            memset(json + 1, 'a' + f, n); strcpy(json + 1 + n, "\"");
            bool fits = n <= limit[f].max && (n || !limit[f].must);
            assert(kept(KEYS[f], json) == fits);
            if (fits) assert(strlen(drawn(&rows[1], f)) == n && !strncmp(drawn(&rows[1], f), json + 1, n));
        }
        static const char *const not_text[] = {"7", "true", "null", "[]", "{\"a\":\"b\"}"};
        for (unsigned i = 0; i < sizeof not_text / sizeof *not_text; i++) assert(!kept(KEYS[f], not_text[i]));
        assert(kept(KEYS[f], "-") == !limit[f].must);
    }
    // Bytes, not letters: 119 letters of two bytes and one of one are the 239.
    char json[600] = "\"";
    for (int i = 0; i < 119; i++) strcat(json, "\xc3\xa9");
    strcat(json, "a\"");
    assert(kept("text", json) && strlen(rows[1].text) == 239);
    json[strlen(json) - 2] = 0; strcat(json, "\xc3\xa9\"");
    assert(!kept("text", json));
}
static void other_fields(void) {
    // The dial keeps no age, but a row with one that is no number of 0..86400 is malformed, and dropped (Q7).
    static const struct { const char *json; bool fits; } ages[] = {
        {"0", true}, {"1", true}, {"2.9", true}, {"86400", true}, {"86401", false}, {"-1", false},
        {"1e999", false}, {"-1e999", false}, {"\"5\"", false}, {"true", false}, {"null", false}, {"-", false}};
    for (unsigned i = 0; i < sizeof ages / sizeof *ages; i++) assert(kept("ageS", ages[i].json) == ages[i].fits);
    static const struct { const char *json; uint8_t act; } acts[] = {
        {"\"\"", 0}, {"\"v\"", HT_NEED_VOICE}, {"\"vc\"", HT_NEED_VOICE | HT_NEED_CLARIFY},
        {"\"vcx\"", HT_NEED_VOICE | HT_NEED_CLARIFY}, {"\"cv\"", HT_NEED_VOICE | HT_NEED_CLARIFY},
        {"\"xyz\"", 0}, {"\"V\"", 0}, {"3", 0}, {"-", 0}};
    for (unsigned i = 0; i < sizeof acts / sizeof *acts; i++)
        assert(kept("act", acts[i].json) && rows[1].act == acts[i].act);
    static const struct { const char *json; int kind; } kinds[] = {
        {"\"card\"", HT_NEED_CARD}, {"\"wait\"", HT_NEED_WAIT}, {"\"pane\"", HT_NEED_PANE},
        {"\"Card\"", -1}, {"\"cards\"", -1}, {"\"\"", -1}, {"0", -1}, {"-", -1}};
    for (unsigned i = 0; i < sizeof kinds / sizeof *kinds; i++) {
        assert(kept("kind", kinds[i].json) == (kinds[i].kind >= 0));
        if (kinds[i].kind >= 0) assert(rows[1].kind == kinds[i].kind);
    }
    static const char *const not_true[] = {"false", "1", "\"true\"", "null", "-"};
    for (unsigned i = 0; i < sizeof not_true / sizeof *not_true; i++) {
        unsigned before = beeps;
        assert(kept("ring", not_true[i]) && !rows[1].ring && beeps == before);
        assert(kept("take", not_true[i]) && !rows[1].take);
    }
    unsigned before = beeps;
    assert(kept("ring", "true") && rows[1].ring && !rows[1].take && !rows[1].once && beeps == before + 1);
    assert(kept("take", "true") && rows[1].take && !rows[1].ring && !rows[1].once && beeps == before + 1);
    // `once` (C7, the PM's answer e): the stamp of the row's last newness, 0 if it was never new. A bell mark, never a
    // ring, and never a `seen` of the frame's own.
    static const struct { const char *json; uint64_t stamp; } stamps[] = {
        {"0", 0}, {"1", 1}, {"7.0", 7}, {"1e3", 1000}, {"999999999999", 999999999999u}};
    for (unsigned i = 0; i < sizeof stamps / sizeof *stamps; i++)
        assert(kept("once", stamps[i].json) && rows[1].once && rows[1].stamp == stamps[i].stamp && !rows[1].ring &&
               !rows[1].take && beeps == before + 1);
    assert(kept("once", "5,\"seen\":true") && rows[1].once && !needs.row[1].seen);
    // Any other is no `once` (on doubt, ring): the row counts as an older daemon's does, whatever was seen of it.
    static const char *const no_stamp[] = {"true", "false", "-1", "0.5", "999999999999.5", "1000000000000", "1e999",
                                           "-1e999", "\"5\"", "null", "[]", "{}", "-"};
    for (unsigned i = 0; i < sizeof no_stamp / sizeof *no_stamp; i++) {
        assert(kept("once", "5"));
        needs.row[1].seen = true;
        assert(kept("once", no_stamp[i]) && !rows[1].once && !rows[1].stamp && !needs.row[1].seen);
    }
    // What a person saw stays seen with the stamp it had, and not with another.
    assert(kept("once", "5"));
    needs.row[1].seen = true;
    assert(kept("once", "5") && needs.row[1].seen);
    assert(kept("once", "6") && !needs.row[1].seen);
    // A row that rings and does not fit rings nothing: an id of 16, with its ring behind it.
    assert(!kept("id", "\"0123456789abcdef\",\"ring\":true") && beeps == before + 1);
}
static size_t fullest;
static void lists(void) {
    static const struct { const char *json; int total; } totals[] = {
        {"0", 0}, {"2", 2}, {"999", 999}, {"1000", 999}, {"1e999", 999}, {"-1", 0}, {"\"7\"", 0}, {"null", 0}};
    for (unsigned i = 0; i < sizeof totals / sizeof *totals; i++) {
        begin(totals[i].json); row("only", NULL, NULL); end();
        assert(row_count == 1 && row_total == totals[i].total);
        assert(needs.total == (totals[i].total > 1 ? totals[i].total : 1));
    }
    say("{\"t\":\"needs\",\"items\":[]}"); assert(!row_count && !row_total && !needs.count);
    // One more than are held: the first HT_NEEDS_MAX. A row that was dropped takes nobody's place.
    for (int bad = 0; bad < 2; bad++) {
        begin("21");
        for (int i = 0; i <= HT_NEEDS_MAX; i++) {
            char id[16]; snprintf(id, sizeof id, "row-%d", i);
            if (i) strcat(wire, ",");
            row(id, bad && !i ? "text" : i == HT_NEEDS_MAX ? "ring" : NULL, bad && !i ? "\"\"" : "true");
        }
        unsigned before = beeps; end();
        assert(row_count == HT_NEEDS_MAX && row_total == 21 && beeps == before + (unsigned)bad && needs.count == HT_NEEDS_MAX);
        for (int i = 0; i < HT_NEEDS_MAX; i++) { char id[16]; snprintf(id, sizeof id, "row-%d", i + bad); assert(!strcmp(rows[i].id, id)); }
    }
    begin("1"); strcat(wire, "7,\"row\",null,[],{},"); row("only", NULL, NULL); end();
    assert(row_count == 1 && !strcmp(rows[0].id, "only"));
    // A list that is no list keeps the dial's rows.
    static const char *const no_list[] = {"{\"t\":\"needs\"}", "{\"t\":\"needs\",\"total\":0}", "{\"t\":\"needs\",\"items\":null}",
        "{\"t\":\"needs\",\"items\":{\"id\":\"a\"}}", "{\"t\":\"needs\",\"items\":\"[]\"}", "{\"t\":\"needs\",\"total\":0,\"items\":[}"};
    unsigned before = replaces;
    for (unsigned i = 0; i < sizeof no_list / sizeof *no_list; i++) say(no_list[i]);
    assert(replaces == before && needs.count == 1);
    // The daemon's fullest frame, eight rows with every field at its limit and each letter of the text escaped, is read.
    begin("999");
    for (int i = 0; i < 8; i++) {
        size_t n = strlen(wire);
        snprintf(wire + n, sizeof wire - n, "%s{\"id\":\"row-%011d\",\"agentId\":\"%047d\",\"name\":\"%039d\",\"machine\":\"%039d\","
            "\"engine\":\"%011d\",\"text\":\"", i ? "," : "", i, i, i, i, i);
        for (int c = 0; c < 239; c++) strcat(wire, "\\\"");
        n = strlen(wire);
        snprintf(wire + n, sizeof wire - n, "\",\"ageS\":86400,\"kind\":\"card\",\"act\":\"vc\",\"where\":\"%023d\","
            "\"ring\":true,\"take\":true,\"once\":999999999999}", i);
    }
    fullest = strlen(wire) + 2;
    assert(fullest <= 7936);
    before = beeps; end();
    assert(row_count == 8 && row_total == 999 && beeps == before + 1 && strlen(rows[7].text) == 239 && rows[7].once &&
           rows[7].stamp == 999999999999u);
    // Out of memory at any point of the parse: no row of it is taken, and the ones there stay.
    begin("2"); row("one", NULL, NULL); strcat(wire, ","); row("two", "ring", "true"); strcat(wire, "]}");
    unsigned first = allocations; deliver(); unsigned count = allocations - first;
    assert(row_count == 2 && count > 20);
    before = replaces;
    for (unsigned i = 1; i <= count; i++) { fail_at = allocations + i; deliver(); assert(replaces == before && needs.count == 2); }
    fail_at = 0;
}
// One frame of list `list`, its rows named `id` and their place, `more` or the last (#5826).
static void part(int list, int offset, int count, bool more, const char *id) {
    snprintf(wire, sizeof wire, "{\"t\":\"needs\",\"total\":20,\"list\":%d,\"offset\":%d,%s\"items\":[", list, offset,
             more ? "\"more\":true," : "");
    for (int i = 0; i < count; i++) {
        char name[16]; snprintf(name, sizeof name, "%s%d", id, offset + i);
        if (i) strcat(wire, ",");
        row(name, i ? NULL : "ring", "true");
    }
    end();
}
// Twenty rows come in three frames and land once, whole, with the last. A list with a frame missing, or with another's,
// lands nothing: the dial's rows stay, and the next whole list is taken.
static void parts(void) {
    unsigned r = replaces, b = beeps;
    part(1, 0, 8, true, "a"); part(1, 8, 8, true, "a"); assert(replaces == r);
    part(1, 16, 4, false, "a"); assert(replaces == ++r && needs.count == 20 && beeps == ++b);
    for (int i = 0; i < 20; i++) { char id[16]; snprintf(id, sizeof id, "a%d", i); assert(!strcmp(needs.row[i].id, id)); }
    part(2, 0, 8, true, "b"); part(2, 16, 4, false, "b");
    part(3, 0, 8, true, "b"); part(4, 8, 8, true, "b"); part(3, 8, 8, true, "b"); part(3, 16, 4, false, "b");
    assert(replaces == r && !strcmp(needs.row[0].id, "a0") && beeps == b);
    part(5, 0, 8, true, "c"); link_down("unplug"); say(WELCOME_NEEDS); part(5, 8, 2, false, "c"); assert(replaces == r);
    part(6, 0, 8, true, "c"); part(6, 8, 2, false, "c"); part(6, 8, 2, false, "c");
    assert(replaces == ++r && needs.count == 10 && !strcmp(needs.row[9].id, "c9"));
}
static void clarify(void) {
    unsigned before = results;
    say("{\"t\":\"clarify.result\",\"id\":\"0123abcd\",\"requestId\":\"clarify-1\",\"ok\":true}");
    assert(results == before + 1 && result_ok && !result_has_line);
    assert(!strcmp(result_id, "0123abcd") && !strcmp(result_request, "clarify-1"));
    static const char *const not_ok[] = {"false", "1", "\"true\"", "null"};
    for (unsigned i = 0; i < sizeof not_ok / sizeof *not_ok; i++) {
        char json[160]; snprintf(json, sizeof json,
            "{\"t\":\"clarify.result\",\"id\":\"0123abcd\",\"requestId\":\"clarify-1\",\"ok\":%s,\"message\":\"Answered elsewhere.\"}", not_ok[i]);
        say(json); assert(results == before + 2 + i && !result_ok && !strcmp(result_line, "Answered elsewhere."));
    }
    before = results;
    for (size_t n = 1; n <= 240; n++) {
        char json[400], line[241]; memset(line, 'm', n); line[n] = 0;
        snprintf(json, sizeof json, "{\"t\":\"clarify.result\",\"id\":\"0123abcd\",\"requestId\":\"r\",\"message\":\"%s\"}", line);
        say(json); // a line that does not fit is left out: the page has its own words for a send that failed
        assert(results == ++before && !result_ok && result_has_line == (n <= 119) && (n > 119 || !strcmp(result_line, line)));
    }
    say("{\"t\":\"clarify.result\",\"id\":\"0123abcd\",\"requestId\":\"r\",\"ok\":false,\"message\":7}");
    assert(results == ++before && !result_has_line);
    for (size_t n = 0; n <= 32; n++) {
        char json[200], id[33]; memset(id, 'i', n); id[n] = 0;
        snprintf(json, sizeof json, "{\"t\":\"clarify.result\",\"id\":\"%s\",\"requestId\":\"r\",\"ok\":true}", id);
        say(json); before += n && n <= 15; assert(results == before);
        snprintf(json, sizeof json, "{\"t\":\"clarify.result\",\"id\":\"i\",\"requestId\":\"%s\",\"ok\":true}", id);
        say(json); before += n && n <= 23; assert(results == before);
    }
    say("{\"t\":\"clarify.result\",\"id\":7,\"requestId\":\"r\",\"ok\":true}");
    say("{\"t\":\"clarify.result\",\"id\":\"i\",\"requestId\":7,\"ok\":true}");
    say("{\"t\":\"clarify.result\",\"ok\":true}");
    assert(results == before);
}
static const char LIST[] = "{\"t\":\"needs\",\"total\":1,\"items\":[{\"id\":\"0123abcd\",\"agentId\":\"a\",\"text\":\"Ship it?\","
    "\"ageS\":0,\"kind\":\"card\",\"act\":\"v\",\"ring\":true,\"take\":true}]}";
static const char RESULT[] = "{\"t\":\"clarify.result\",\"id\":\"0123abcd\",\"requestId\":\"clarify-1\",\"ok\":true}";
// With no `needs` in this session's welcome neither frame is the dial's business.
static void unheard(void) {
    unsigned r = replaces, c = results, b = beeps;
    say(LIST); say(RESULT);
    assert(replaces == r && results == c && beeps == b && !needs.count);
}
static void capability(void) {
    unheard();                                       // before any welcome
    say(WELCOME_OLD); assert(s_session && !forgets); // a daemon without it
    unheard();
    say(WELCOME_NEEDS); assert(!forgets);
    say(LIST); assert(replaces == 1 && needs.count == 1 && beeps == 1 && needs.row[0].state == HT_NEED_AHEAD);
    say(RESULT); assert(results == 1);
    say(WELCOME_NEEDS); assert(!forgets && needs.count == 1); // every keepalive is welcomed
    // The daemon went back to an older one while the session stood: it neither sends rows nor takes an answer to one.
    say(WELCOME_OLD); assert(forgets == 1 && !needs.count);
    unheard();
    say(WELCOME_OLD); assert(forgets == 1);
    say(WELCOME_NEEDS); say(LIST); assert(needs.count == 1);
    session_down("silence"); assert(forgets == 2 && !needs.count && !s_session);
    unheard();                                       // a frame that was still in the wire
    session_down("silence"); assert(forgets == 2);   // a session ends once
    say(WELCOME_NEEDS); assert(forgets == 2);
    say(LIST); assert(needs.count == 1);
}
// `needs.text` {id, text}: a card's whole text, which a cut would make say something else. Whole or nothing.
static void whole_text(const char *id, const char *text) {
    snprintf(wire, sizeof wire, "{\"t\":\"needs.text\",\"id\":%s,\"text\":%s}", id, text);
    deliver();
}
static void whole_texts(void) {
    static char text[1000];
    // 956 letters and a three-byte one: the 959 a slot holds.
    memset(text, 'a', 957); strcpy(text + 957, "\xe2\x82\xac\"");
    text[0] = '"';
    unsigned before = texts;
    // Without needsText, or with it but without needs, the frame is not the dial's business.
    say(WELCOME_NEEDS); whole_text("\"0123abcd\"", "\"Ship it?\""); assert(texts == before);
    say("{\"t\":\"welcome\",\"features\":[\"form\",\"needsText\"]}"); whole_text("\"0123abcd\"", "\"Ship it?\"");
    assert(texts == before);
    say(WELCOME_TEXT);
    whole_text("\"0123abcd\"", "\"Ship it?\"");
    assert(texts == ++before && !strcmp(text_id, "0123abcd") && !strcmp(text_full, "Ship it?"));
    whole_text("\"0123456789abcde\"", text);
    assert(texts == ++before && !strcmp(text_id, "0123456789abcde") && strlen(text_full) == 959 &&
           !strcmp(text_full + 956, "\xe2\x82\xac"));
    // One byte more is no whole text the dial could keep.
    memset(text, 'a', 958); strcpy(text + 958, "\xe2\x82\xac\""); text[0] = '"';
    whole_text("\"0123abcd\"", text);
    static const char *const no_id[] = {"\"\"", "\"0123456789abcdef\"", "7", "null", "true", "[]", "{}"};
    for (unsigned i = 0; i < sizeof no_id / sizeof *no_id; i++) whole_text(no_id[i], "\"Ship it?\"");
    static const char *const no_text[] = {"\"\"", "7", "null", "true", "[]", "{}"};
    for (unsigned i = 0; i < sizeof no_text / sizeof *no_text; i++) whole_text("\"0123abcd\"", no_text[i]);
    say("{\"t\":\"needs.text\",\"id\":\"0123abcd\"}");
    say("{\"t\":\"needs.text\",\"text\":\"Ship it?\"}");
    assert(texts == before);
}
// Unplugged: the link goes, the rows and the features stay until the silence rule. A welcome inside the hold is a new
// session that asks for the lists and clears nothing, unless it is an older daemon's.
static void hold(void) {
    session_down("silence");
    say(WELCOME_NEEDS); say(LIST); assert(s_session && needs.count == 1);
    unsigned f = forgets, offs = disconnects, m = machines_asked, a = agents_asked;
    link_down("unplug");
    assert(!s_session && needs.count == 1 && forgets == f && cable_client_supports(CABLE_FEATURE_NEEDS));
    say(WELCOME_NEEDS);
    assert(s_session && needs.count == 1 && forgets == f && disconnects == offs);
    assert(machines_asked == m + 1 && agents_asked == a + 1);
    link_down("unplug");
    say(WELCOME_OLD); assert(forgets == f + 1);
    session_down("silence"); assert(!s_session && forgets == f + 2 && disconnects == offs + 1);
    session_down("silence"); assert(forgets == f + 2 && disconnects == offs + 1);
}
// `session up <N> ms after host`: once, at the welcome that starts a session after a host arrival.
static void timed(void) {
    session_down("silence");
    unsigned n = timed_count;
    clock_us += 1000000;   // the fake clock ticks a microsecond a read: an arrival 420 ms back needs a clock past it
    s_host_at_us = clock_us - 420000;
    say(WELCOME_NEEDS);
    assert(timed_count == n + 1 && !strcmp(timed_last, "session up 420 ms after host") && s_host_at_us == -1);
    say(WELCOME_NEEDS); assert(timed_count == n + 1);                         // a keepalive
    link_down("unplug"); say(WELCOME_NEEDS); assert(timed_count == n + 1);    // no arrival since the last line
    link_down("unplug"); s_host_at_us = clock_us - 75000; assert(timed_count == n + 1);
    say(WELCOME_NEEDS);
    assert(timed_count == n + 2 && !strcmp(timed_last, "session up 75 ms after host") && s_host_at_us == -1);
}
// Each welcome says whether there is Chief, and whether a session begins with it; the end of the screen's hold, that nobody is there.
static void chief(void) {
    session_down("test"); chief_welcomes = chief_fresh = chief_unlinks = pet_refusals = 0;
    say(WELCOME_OLD); assert(chief_welcomes == 1 && chief_fresh == 1 && !chief_named);
    // The pet that was on its way goes as he comes, once: his face takes the memory.
    say(WELCOME_CHIEF); assert(chief_welcomes == 2 && chief_fresh == 1 && chief_named && pet_refusals == 1);
    say(WELCOME_CHIEF); assert(pet_refusals == 1); chief_welcomes--;
    link_down("unplug"); assert(!chief_unlinks);
    say(WELCOME_CHIEF); assert(chief_welcomes == 3 && chief_fresh == 2 && !chief_unlinks);
    // Another computer before the silence of the last one is over, with an unplug between or none; after that silence it is the first one.
    assert(!chief_moves);
    say("{\"t\":\"welcome\",\"machine\":{\"id\":\"another\"},\"features\":[\"chief\"]}"); assert(chief_moves == 1);
    say("{\"t\":\"welcome\",\"machine\":{\"id\":\"another\"},\"features\":[\"chief\"]}"); assert(chief_moves == 1);
    link_down("unplug"); say("{\"t\":\"welcome\",\"machine\":{\"id\":\"a third\"},\"features\":[\"chief\"]}"); assert(chief_moves == 2);
    session_down("test"); assert(chief_unlinks == 1);
    say(WELCOME_CHIEF); assert(chief_moves == 2);
    // There was no memory for his face, and this welcome answers the greeting that no longer names him: today's lists begin from nothing, as after a
    // new connection. The link has not gone, nor has what crosses it.
    s_agents_lock = 1; s_agent_count = 3; unsigned asked = agents_asked, machines = machines_asked, cleared = forgets, offs = disconnects;
    chief_anew = true; say(WELCOME_OLD); chief_anew = false;
    assert(!s_agent_count && agents_asked == asked + 1 && machines_asked == machines + 1 && forgets == cleared + 1);
    assert(s_session && s_shown && disconnects == offs && chief_unlinks == 1);
    say(WELCOME_OLD); assert(agents_asked == asked + 1 && forgets == cleared + 1);
    session_down("test");
}
int main(void) {
    cJSON_Hooks hooks = {.malloc_fn = allocate, .free_fn = deallocate}; cJSON_InitHooks(&hooks);
    capability(); text_fields(); other_fields(); lists(); parts(); clarify(); whole_texts(); hold(); timed(); chief();
    assert(!s_unknown);
    printf("Needs off the wire: each field at and over its limit, one row too many, lists that are none, a list in several frames, every allocation failure, "
           "the capability and the session's end, whole texts, the hold through an unplug, the timed welcome; %u lists and %u results, the fullest %zu B PASS\n", replaces,
           results, fullest);
}
'''
with tempfile.TemporaryDirectory(prefix='harness-cable-needs-') as folder:
    out = Path(folder)
    (out / 'needs_wire.c').write_text(code)
    flags = ['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
             '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds')]
    subprocess.run(flags + ['-Wno-deprecated-declarations', '-c', str(json_dir / 'cJSON.c'),
                            '-o', str(out / 'cJSON.o')], check=True)
    subprocess.run(flags + ['-I', str(MAIN), '-I', str(json_dir), str(out / 'needs_wire.c'),
                            *(str(MAIN / f) for f in ('cable_features.c', 'cable_json_guard.c', 'ui/habitat/needs.c')),
                            str(out / 'cJSON.o'), '-lm', '-o', str(out / 'needs_wire')], check=True)
    subprocess.run([str(out / 'needs_wire')], check=True)
