// touch_health.c (#5471): the touch reads counted, and a stuck bus logged once with its count, not once a poll.
#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "display/touch_health.h"

#define LINES_MAX 16
static char s_lines[LINES_MAX][160];
static int s_line_count;

// Each line as the device prints it, its tag first ("W: " marks a warning).
void host_esp_logi(const char *tag, const char *fmt, ...)
{
    assert(s_line_count < LINES_MAX);
    char *line = s_lines[s_line_count++];
    const bool warn = strncmp(fmt, "W: ", 3) == 0;
    const int n = snprintf(line, sizeof s_lines[0], "%s%s: ", warn ? "W: " : "", tag);
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line + n, sizeof s_lines[0] - (size_t)n, fmt + (warn ? 3 : 0), ap);
    va_end(ap);
}

const char *esp_err_to_name(esp_err_t code)
{
    return code == ESP_ERR_TIMEOUT         ? "ESP_ERR_TIMEOUT"
           : code == ESP_ERR_INVALID_STATE ? "ESP_ERR_INVALID_STATE"
                                           : "ESP_FAIL";
}

static touch_health_stats_t stats(void)
{
    touch_health_stats_t s;
    touch_health_stats(&s);
    return s;
}

// The module's state lives for the program, as on the device: one test, in order.
int main(void)
{
    // Good reads are counted, and the longest kept; nothing is logged.
    touch_health_read(ESP_OK, 1, 1000);
    touch_health_read(ESP_OK, 3, 1020);
    touch_health_read(ESP_OK, 2, 1040);
    assert(stats().reads == 3 && stats().read_max_ms == 3 && stats().timeouts == 0 && !stats().stuck);
    assert(s_line_count == 0);

    // A few failures in a row are not a stuck bus: a codec may hold it a moment. They are counted all the same.
    for (int i = 0; i < TOUCH_STUCK_AFTER - 1; i++) touch_health_read(ESP_ERR_TIMEOUT, 5, 2000 + (uint32_t)i * 20);
    assert(!stats().stuck && s_line_count == 0 && stats().timeouts == TOUCH_STUCK_AFTER - 1);
    touch_health_read(ESP_OK, 1, 2200);
    assert(s_line_count == 0);

    // TOUCH_STUCK_AFTER in a row: one line, with the kind and the count, and none for the many after it.
    for (int i = 0; i < TOUCH_STUCK_AFTER; i++) touch_health_read(ESP_ERR_TIMEOUT, 5, 3000 + (uint32_t)i * 20);
    assert(stats().stuck && s_line_count == 1);
    assert(strcmp(s_lines[0], "W: touch: i2c stuck · ESP_ERR_TIMEOUT · 8 failed reads") == 0);
    for (int i = 0; i < 500; i++)
        touch_health_read(i % 2 ? ESP_ERR_INVALID_STATE : ESP_ERR_TIMEOUT, 5, 3200 + (uint32_t)i * 20);
    assert(s_line_count == 1);
    assert(stats().read_max_ms == 5);

    // The first good read after it: one line, with how many failed and over how long, from the first of them.
    touch_health_read(ESP_OK, 2, 13180);
    assert(!stats().stuck && s_line_count == 2);
    assert(strcmp(s_lines[1], "touch: i2c back · 508 failed reads over 10180 ms") == 0);
    touch_health_read(ESP_OK, 2, 13200);
    assert(s_line_count == 2);

    // A late read is counted at its length.
    touch_health_read(ESP_OK, 14, 13220);
    assert(stats().read_max_ms == 14);
    assert(stats().reads == 3 + (TOUCH_STUCK_AFTER - 1) + 1 + TOUCH_STUCK_AFTER + 500 + 3);
    assert(stats().timeouts == (TOUCH_STUCK_AFTER - 1) + TOUCH_STUCK_AFTER + 250);

    // The touch loop's silence is caught by another task: told once past TOUCH_SILENT_MS, and once when it is back.
    s_line_count = 0;
    touch_health_watch(500);   // before the loop's first pass: nothing to say
    assert(s_line_count == 0);
    touch_health_pass(20000);
    touch_health_watch(20000 + TOUCH_SILENT_MS);
    assert(s_line_count == 0);
    touch_health_watch(20001 + TOUCH_SILENT_MS);
    assert(s_line_count == 1 && strcmp(s_lines[0], "W: touch: task silent · 2001 ms") == 0);
    touch_health_watch(80000);
    touch_health_watch(140000);
    assert(s_line_count == 1);
    touch_health_pass(141000);
    touch_health_watch(141020);
    assert(s_line_count == 2 && strcmp(s_lines[1], "touch: task back · silent 121000 ms") == 0);
    // A loop that keeps passing is never told again.
    touch_health_pass(201000);
    touch_health_watch(201020);
    assert(s_line_count == 2);

    // A controller closed for failed reads opens again soon once, then every TOUCH_RETRY_US until a read works: each
    // reopen clears the shared bus, and one that answers the probe but fails every read must not cut the codec's
    // transfers ten times a second.
    assert(touch_health_reopen_us(false) == TOUCH_REOPEN_US);
    assert(touch_health_reopen_us(true) == TOUCH_RETRY_US);
    assert(TOUCH_REOPEN_US <= 100000 && TOUCH_RETRY_US >= 5000000);
    printf("test_touch_health: ok\n");
    return 0;
}
