// The Eye's entry point: the parts in the order each needs the one before it, then the app's tasks.
#include <stdbool.h>
#include <stdio.h>

#include "app/eye_app.h"
#include "board/eye_board.h"
#include "camera/eye_camera.h"
#include "esp_log.h"
#include "link/eye_link.h"
#include "mic/eye_mic.h"
#include "pro_frame.h"
#include "store/eye_store.h"

static const char *TAG = "eye";

void app_main(void)
{
    // First, before anything is powered: the Himax off, then the LED off (a reset mid-look leaves the expander driving
    // the Himax and the LED showing red), then the system rail on.
    eye_board_boot();
    // The queue before the link, whose reader posts from its first frame.
    eye_app_init();
    // The link next, so every log line from here on (the store's, the board's) goes out as a frame.
    eye_link_init(eye_app_post_host);
    // The vendored sscma_client printf()s on a failed allocation, and stdout writes UART0, the cable, past the link's
    // driver: bytes that could land inside a frame. Nothing the Eye means to say goes by stdio (every line is an
    // ESP_LOG line, which the link frames), so stdout and stderr go nowhere.
    const FILE *out = freopen("/dev/null", "w", stdout), *err = freopen("/dev/null", "w", stderr);
    if (!out || !err) ESP_LOGE(TAG, "eye stdio fail");   // a stream that failed to reopen is closed: still no bytes
    const bool off = eye_store_load_off();
    eye_board_init();
    pro_frame_init();
    // After eye_board_init: SPI2, which it brings up, is the camera's bus.
    eye_camera_init(eye_app_post);
    eye_mic_init(eye_app_post);
    eye_app_start(off);
}
