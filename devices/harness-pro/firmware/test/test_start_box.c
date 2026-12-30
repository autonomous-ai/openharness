// start_box.c: the steps of a start. Each is said to the computer and kept in flash before it begins, with a pause and the supply read in between,
// and the next start says how far the one before it got when that did not come to its end.
#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sys/start_box.c"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n[%s]\n", __FILE__, __LINE__, #c, s_did); abort(); } checks++; } while (0)

static char s_did[4096];   // what happened, in order: "wait:250", "keep:3", "say:<line>", "log:<line>"
static void did(const char *fmt, ...)
{
    va_list a;
    va_start(a, fmt);
    const size_t n = strlen(s_did);
    vsnprintf(s_did + n, sizeof s_did - n, fmt, a);
    va_end(a);
    strncat(s_did, "\n", sizeof s_did - strlen(s_did) - 1);
}
static int64_t s_now_ms;
int64_t esp_timer_get_time(void) { return s_now_ms * 1000; }
void vTaskDelay(TickType_t ticks) { s_now_ms += ticks; did("wait:%u", (unsigned)ticks); }
static bool s_supply = true;
bool power_supply(unsigned *vbus, unsigned *vsys, bool *limited)
{
    *vbus = 5012; *vsys = 4790; *limited = false;
    return s_supply;
}
void cable_link_log_early(const char *line) { did("say:%s", line); }
void host_esp_logi(const char *tag, const char *fmt, ...)   // a warning begins with "W: "
{
    char line[512];
    va_list a;
    va_start(a, fmt);
    CHECK(vsnprintf(line, sizeof line, fmt, a) < (int)sizeof line);
    va_end(a);
    if (!strncmp(line, "W: ", 3)) did("warn:%s", line + 3);
    else did("log:%s", line);
    (void)tag;
}
static int s_flash = -1;   // what it holds, -1 nothing
static bool s_no_flash;
esp_err_t nvs_open(const char *ns, nvs_open_mode_t mode, nvs_handle_t *out)
{
    CHECK(!strcmp(ns, "start"));
    *out = 1;
    return s_no_flash ? ESP_FAIL : mode == NVS_READONLY && s_flash < 0 ? ESP_FAIL : ESP_OK;
}
void nvs_close(nvs_handle_t h) { (void)h; }
esp_err_t nvs_get_u8(nvs_handle_t h, const char *key, uint8_t *out) { (void)h; (void)key; if (s_flash < 0) return ESP_FAIL; *out = (uint8_t)s_flash; return ESP_OK; }
static int s_set = -1;
esp_err_t nvs_set_u8(nvs_handle_t h, const char *key, uint8_t v) { (void)h; (void)key; s_set = v; return ESP_OK; }
esp_err_t nvs_commit(nvs_handle_t h) { (void)h; s_flash = s_set; did("keep:%d", s_flash); return ESP_OK; }

static void boots(const char *found)
{
    memset(s_at, 0, sizeof s_at);
    s_before = START_NONE;
    s_reported = false;
    s_now_ms = 1700;
    s_did[0] = 0;
    start_box_open(found);
}
static void up_to(start_step_t last) { for (int i = START_PANEL; i <= (int)last; i++) start_step((start_step_t)i); }
static const char *after(const char *a, const char *b)   // b, and not before a
{
    const char *p = strstr(s_did, a);
    return p ? strstr(p, b) : NULL;
}

int main(void)
{
    // The first start with it: nothing is known of the one before.
    boots("speaker off, mic off");
    up_to(START_UP);
    CHECK(s_flash == START_UP);
    start_box_report();
    CHECK(!strstr(s_did, "warn:") && strstr(s_did, "log:start: found speaker off, mic off; panel "));

    // Each step: a pause longer than what a protection takes to cut (200 ms at the most seen), then said with the supply as it stands, then
    // kept, and only then it begins, which is as the call returns.
    boots("speaker on, mic on");
    start_step(START_PANEL);
    CHECK(!strncmp(s_did, "wait:250\nsay:start: panel next, vbus 5012 vsys 4790 at 1950 ms\nkeep:1\n", 70));
    s_did[0] = 0;
    start_step(START_MIC);
    CHECK(after("wait:250", "say:start: mic next") && after("say:", "keep:2") && s_flash == START_MIC);

    // The power goes in it. The next start says so, once, and where it stood.
    boots("speaker on, mic on");
    up_to(START_UP);
    start_box_report();
    CHECK(strstr(s_did, "warn:the start before this one went no further than 'mic'") && after("warn:", "log:start: found speaker on, mic on; panel 1950 ms 5012/4790"));
    s_did[0] = 0;
    start_box_report();
    CHECK(!s_did[0]);

    // One that came to its end leaves no word behind, though the Pro was unplugged later.
    boots("speaker on, mic on");
    CHECK(s_before == START_UP);
    up_to(START_UP);
    start_box_report();
    CHECK(!strstr(s_did, "warn:"));

    // The cable comes behind the first picture, and waits for nothing more. Nor does the end, and it is no line of its own.
    s_did[0] = 0;
    start_step(START_CABLE);
    CHECK(!strstr(s_did, "wait:") && strstr(s_did, "say:start: cable next"));
    s_did[0] = 0;
    start_step(START_UP);
    CHECK(!strstr(s_did, "wait:") && !strstr(s_did, "say:"));

    // A chip that tells no supply, a flash that takes nothing, a record nobody knows: the start goes on.
    s_supply = false;
    s_no_flash = true;
    boots("");
    up_to(START_UP);
    start_box_report();
    CHECK(strstr(s_did, "say:start: panel next at 1950 ms") && !strstr(s_did, "warn:"));
    s_no_flash = false;
    s_flash = 200;
    boots("");
    up_to(START_UP);
    start_box_report();
    CHECK(!strstr(s_did, "warn:"));
    printf("test_start_box: %d checks ok\n", checks);
    return 0;
}
