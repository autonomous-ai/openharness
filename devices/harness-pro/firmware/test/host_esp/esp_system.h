// Host-test stand-in for esp_system.h (fw_update.c's weak restart; the test overrides it).
#pragma once
void esp_restart(void);
typedef void (*shutdown_handler_t)(void);
static inline int esp_register_shutdown_handler(shutdown_handler_t handle) { return handle ? 0 : -1; }
// The reasons the speaker asks after (audio_capture.c), as esp_system.h numbers them.
typedef enum { ESP_RST_UNKNOWN, ESP_RST_POWERON, ESP_RST_EXT, ESP_RST_SW, ESP_RST_PANIC, ESP_RST_INT_WDT, ESP_RST_TASK_WDT, ESP_RST_WDT, ESP_RST_DEEPSLEEP, ESP_RST_BROWNOUT } esp_reset_reason_t;
esp_reset_reason_t esp_reset_reason(void);
