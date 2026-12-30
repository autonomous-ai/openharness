// Host-test stand-in for esp_system.h (fw_update.c's weak restart; the test overrides it).
#pragma once
void esp_restart(void);
typedef void (*shutdown_handler_t)(void);
static inline int esp_register_shutdown_handler(shutdown_handler_t handle) { return handle ? 0 : -1; }
