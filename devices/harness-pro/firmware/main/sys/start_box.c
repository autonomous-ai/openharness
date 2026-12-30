#include "sys/start_box.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

#include "board/power.h"
#include "cable/cable_link.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"

static const char *TAG = "start";
static const char *const NAME[START_STEPS] = {[START_NONE] = "", [START_PANEL] = "panel", [START_MIC] = "mic", [START_SPEAKER] = "speaker",
                                              [START_LIGHT] = "light", [START_APP] = "app", [START_CABLE] = "cable", [START_UP] = "up"};

// Longer than it takes until too much current is cut: 175 and 200 ms after a loud sound began, about 80 ms after the light came up at full.
// So a loss of power falls into the pause behind the step that caused it.
enum { PAUSE_MS = 250 };

static struct { uint32_t ms; unsigned vbus, vsys; bool read, limited; } s_at[START_STEPS];
static uint8_t s_before;      // the last step of the start before this one, NONE not known
static const char *s_found = "";
static bool s_reported;

void start_box_open(const char *found)
{
    s_found = found;
    nvs_handle_t h;
    if (nvs_open("start", NVS_READONLY, &h) != ESP_OK) return;
    if (nvs_get_u8(h, "step", &s_before) != ESP_OK || s_before >= START_STEPS) s_before = START_NONE;
    nvs_close(h);
}

static void keep(start_step_t step)
{
    nvs_handle_t h;
    if (nvs_open("start", NVS_READWRITE, &h) != ESP_OK) return;
    if (nvs_set_u8(h, "step", (uint8_t)step) == ESP_OK) (void)nvs_commit(h);
    nvs_close(h);
}

void start_step(start_step_t step)
{
    if (step < START_CABLE) vTaskDelay(pdMS_TO_TICKS(PAUSE_MS));   // the cable comes after the first picture, which has taken longer
    s_at[step].ms = (uint32_t)(esp_timer_get_time() / 1000);
    s_at[step].read = power_supply(&s_at[step].vbus, &s_at[step].vsys, &s_at[step].limited);
    if (step != START_UP) {
        char line[96], supply[48] = "";
        if (s_at[step].read) snprintf(supply, sizeof supply, ", vbus %u vsys %u%s", s_at[step].vbus, s_at[step].vsys, s_at[step].limited ? " limited" : "");
        snprintf(line, sizeof line, "start: %s next%s at %u ms", NAME[step], supply, (unsigned)s_at[step].ms);
        cable_link_log_early(line);
    }
    keep(step);
}

void start_box_report(void)
{
    if (s_reported) return;
    s_reported = true;
    if (s_before != START_NONE && s_before != START_UP) ESP_LOGW(TAG, "the start before this one went no further than '%s'", NAME[s_before]);
    char line[400];
    int n = snprintf(line, sizeof line, "start: found %s", s_found);
    for (int i = START_PANEL; i <= START_UP && n < (int)sizeof line; i++) {
        n += snprintf(line + n, sizeof line - (size_t)n, "; %s %u ms", NAME[i], (unsigned)s_at[i].ms);
        if (s_at[i].read && n < (int)sizeof line)
            n += snprintf(line + n, sizeof line - (size_t)n, " %u/%u%s", s_at[i].vbus, s_at[i].vsys, s_at[i].limited ? " limited" : "");
    }
    ESP_LOGI(TAG, "%s", line);
}
