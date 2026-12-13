// Host-test stand-in for esp_log.h: logging is dropped, but the arguments are still compiled and the format is checked.
#pragma once
#include <stdio.h>
#define ESP_LOGE(tag, ...) ((void)(tag), (void)(0 && printf(__VA_ARGS__)))
#ifdef HOST_ESP_LOG_HOOK
// A test that reads what the code logs (test_pro_cable: the `session up <N> ms after host` measure) defines this. It gets
// the info lines as they are and the warnings marked "W: ", so a test can tell which level a line went out at.
void host_esp_logi(const char *tag, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
#define ESP_LOGI(tag, ...) host_esp_logi(tag, __VA_ARGS__)
#define ESP_LOGW(tag, ...) host_esp_logi(tag, "W: " __VA_ARGS__)   // the format is a literal, as ESP-IDF's own macro needs
#else
#define ESP_LOGI(tag, ...) ((void)(tag), (void)(0 && printf(__VA_ARGS__)))
#define ESP_LOGW(tag, ...) ((void)(tag), (void)(0 && printf(__VA_ARGS__)))
#endif
#define ESP_LOGD(tag, ...) ((void)(tag), (void)(0 && printf(__VA_ARGS__)))
#include <stdarg.h>
typedef int (*vprintf_like_t)(const char *, va_list);
vprintf_like_t esp_log_set_vprintf(vprintf_like_t func);
