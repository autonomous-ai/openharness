// eye_log_line: what goes out as a CABLE_TYPE_LOG frame is printable ASCII, 1-200 characters, with no CR/LF and no
// colour codes (the rule agreed with M2, #5157), whatever the line was. The measures and the device layer's fixed
// lines pass unchanged. Host-only.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "core/eye_log.h"

static int checks, failures;

static void fail(const char *name, const char *what)
{
    printf("  FAIL %-28s %s\n", name, what);
    failures++;
}

#define CHECK(name, c) do { checks++; if (!(c)) fail(name, #c); } while (0)

// The host's own rule, checked on every line the formatter makes: printable ASCII, 1-200, NUL-terminated.
static void host_takes(const char *name, const char *out, size_t n)
{
    CHECK(name, n >= 1 && n <= EYE_LOG_MAX);
    CHECK(name, strlen(out) == n);
    for (size_t i = 0; i < n; i++) CHECK(name, out[i] >= 0x20 && out[i] <= 0x7e);
    CHECK(name, out[n - 1] != ' ');
}

static void gives(const char *name, const char *in, size_t len, const char *want)
{
    char out[EYE_LOG_MAX + 1];
    memset(out, 0x5a, sizeof out);
    const size_t n = eye_log_line(out, sizeof out, in, len);
    CHECK(name, n == strlen(want));
    if (n != strlen(want) || strcmp(out, want)) {
        char msg[512];
        snprintf(msg, sizeof msg, "want \"%s\", got %zu \"%.*s\"", want, n, (int)(n <= EYE_LOG_MAX ? n : 0), out);
        fail(name, msg);
        return;
    }
    if (n) host_takes(name, out, n);
}

#define GIVES(name, in, want) gives(name, in, sizeof in - 1, want)

static void gives_nothing(const char *name, const char *in, size_t len)
{
    char out[EYE_LOG_MAX + 1];
    memset(out, 0x5a, sizeof out);
    CHECK(name, eye_log_line(out, sizeof out, in, len) == 0);
    CHECK(name, out[0] == 0);
}

// ESP_LOG's own newline is cut; the line is otherwise as written.
static void esp_log_newline_cut(void)
{
    GIVES("crlf", "I (123) x: done\r\n", "I (123) x: done");
    GIVES("lf", "I (123) x: done\n", "I (123) x: done");
    GIVES("trailing_spaces", "I (123) x: done   \n", "I (123) x: done");
    GIVES("nothing_to_cut", "I (123) x: done", "I (123) x: done");
}

// A colour code is ESC [ ... m: the ESC becomes '?', and no byte under 0x20 or over 0x7e is left.
static void colour_codes_shown_not_sent(void)
{
    GIVES("colour", "\x1b[0;32mI (5) x: done\x1b[0m\n", "?[0;32mI (5) x: done?[0m");
}

// One frame is one line: a CR or LF inside, a tab, a NUL or DEL is a '?', never a break.
static void control_bytes_inside(void)
{
    GIVES("lf_inside", "eye a\nb", "eye a?b");
    GIVES("crlf_inside", "eye a\r\nb\n", "eye a??b");
    GIVES("tab", "eye\ta", "eye?a");
    GIVES("del", "eye\x7f", "eye?");
    gives("nul", "eye\0a", 5, "eye?a");
}

// A name, a lab or a show text never belongs in a line; if one slips through, its UTF-8 reaches the host as '?'s.
static void utf8_gives_question_marks(void)
{
    GIVES("vietnamese", "eye Ti\xe1\xba\xbfng", "eye Ti???ng");
    GIVES("emoji", "eye \xf0\x9f\x91\x81", "eye ????");
    GIVES("check_mark", "eye \xe2\x9c\x93 ok", "eye ??? ok");
    GIVES("latin1", "eye caf\xe9", "eye caf?");
}

// Every byte value: what comes out is the byte when printable, else '?'.
static void every_byte(void)
{
    for (int b = 0; b < 256; b++) {
        char in[3] = { 'e', (char)b, 'e' }, out[EYE_LOG_MAX + 1];
        const size_t n = eye_log_line(out, sizeof out, in, sizeof in);
        const bool printable = b >= 0x20 && b <= 0x7e;
        // A space or CR/LF before the last 'e' is inside the line, so it stays (the space) or becomes '?'.
        CHECK("every_byte", n == 3);
        CHECK("every_byte", out[1] == (printable ? (char)b : '?'));
        host_takes("every_byte", out, n);
    }
}

// 250 characters give the first 200; exactly 200 stay; 201 lose one. A space left at the cut is cut too.
static void cut_at_200(void)
{
    char in[251], want[EYE_LOG_MAX + 1];
    for (int i = 0; i < 250; i++) in[i] = (char)('a' + i % 26);
    in[250] = 0;
    memcpy(want, in, EYE_LOG_MAX);
    want[EYE_LOG_MAX] = 0;
    gives("250", in, 250, want);
    gives("200", in, 200, want);
    gives("201", in, 201, want);
    want[199] = 0;
    gives("199", in, 199, want);
    in[199] = ' ';
    gives("space_at_cut", in, 250, want);
    // A long line whose end is its newline: the cut is the 200, and the newline is gone with the rest.
    in[199] = 'r';
    in[248] = '\r';
    in[249] = '\n';
    want[199] = 'r';
    gives("long_crlf", in, 250, want);
}

// A smaller buffer holds cap - 1 characters and its NUL; a buffer of 0 gets nothing written.
static void small_cap(void)
{
    char out[8];
    memset(out, 0x5a, sizeof out);
    CHECK("cap_8", eye_log_line(out, sizeof out, "eye look closed", 15) == 7);
    CHECK("cap_8", !strcmp(out, "eye loo"));
    memset(out, 0x5a, sizeof out);
    CHECK("cap_1", eye_log_line(out, 1, "eye off", 7) == 0);
    CHECK("cap_1", out[0] == 0);
    memset(out, 0x5a, sizeof out);
    CHECK("cap_0", eye_log_line(out, 0, "eye off", 7) == 0);
    CHECK("cap_0", (unsigned char)out[0] == 0x5a);
    memset(out, 0x5a, sizeof out);
    CHECK("cap_space_at_cut", eye_log_line(out, 5, "eye on", 6) == 3);
    CHECK("cap_space_at_cut", !strcmp(out, "eye"));
}

static void nothing_to_send(void)
{
    gives_nothing("empty", "", 0);
    gives_nothing("null", NULL, 0);
    gives_nothing("crlf_only", "\r\n\r\n\n", 5);
    gives_nothing("spaces_only", "   \n", 4);
}

// Task 6's measures and the device layer's fixed lines, the numbers at their widest: each passes unchanged, both bare
// (the executor's LOG action) and as ESP_LOG writes it (level, time and tag in front, its newline after).
static void fixed_lines_unchanged(void)
{
    static const char *const lines[] = {
        "eye look sent capture_ms=4294967295 encode_ms=65535 send_ms=4294967295 size16k=16 luma=255 spread=255",
        "eye look sent capture_ms=812 encode_ms=250 send_ms=2310 size16k=7 luma=93 spread=31",
        "eye look fail-dark capture_ms=4294967295 luma=255 spread=255",
        "eye look fail-covered capture_ms=310 luma=4 spread=1",
        "eye look fail-frame capture_ms=5000",
        "eye look fail-off capture_ms=0",
        "eye look fail-busy capture_ms=0",
        "eye look closed",
        "eye look dropped",
        "eye listen sent secs=30",
        "eye listen fail-off secs=1",
        "eye listen fail-frame secs=5",
        "eye listen fail-busy secs=5",
        "eye listen closed secs=5",
        "eye listen dropped secs=5",
        "eye aim secs=4294967295",
        "eye off",
        "eye on",
        "eye unknown n=4294967295",
        "eye queue full",
        "eye link too big n=4294967295",
        "eye store fail open err=4354",
        "eye store fail write err=-1",
        "eye board himax on fail",
        "eye panel nomem",
    };
    for (size_t i = 0; i < sizeof lines / sizeof lines[0]; i++) {
        gives(lines[i], lines[i], strlen(lines[i]), lines[i]);
        char esp[EYE_LOG_MAX + 2], want[EYE_LOG_MAX + 1];
        snprintf(want, sizeof want, "I (4294967295) eye: %s", lines[i]);
        snprintf(esp, sizeof esp, "%s\n", want);
        gives(lines[i], esp, strlen(esp), want);
    }
}

int main(void)
{
    esp_log_newline_cut();
    colour_codes_shown_not_sent();
    control_bytes_inside();
    utf8_gives_question_marks();
    every_byte();
    cut_at_200();
    small_cap();
    nothing_to_send();
    fixed_lines_unchanged();
    printf("test_eye_log: %s: %d checks, %d failure(s)\n", failures ? "FAILED" : "ok", checks, failures);
    return failures ? 1 : 0;
}
