# The STT test's own code, and the dial's board, touch, mic and fonts by path. Nothing of ../firmware is
# changed: those files compile here as they are, and app.c and screen.c give them what they ask of the rest
# of the dial (the display lock, the touch hooks, the beep's mute setting).
set(DIAL "${CMAKE_CURRENT_LIST_DIR}/../../firmware/main")

idf_component_register(
    SRCS
        "app.c"
        "screen.c"
        "stt_call.c"
        "stt_codec.c"
        "${DIAL}/board/board.c"
        "${DIAL}/board/board_table.c"
        "${DIAL}/board/board_i2c.c"
        "${DIAL}/ui/habitat/touch_habitat.c"
        "${DIAL}/ui/habitat/fonts.c"
        "${DIAL}/audio_capture.c"
    INCLUDE_DIRS "."
    PRIV_INCLUDE_DIRS
        "${DIAL}"
        "${DIAL}/board"
        "${DIAL}/ui"
        "${DIAL}/ui/habitat"
        # stt_keys.h, generated from the keys file by ../CMakeLists.txt: the build folder, never the repo
        "${CMAKE_BINARY_DIR}/stt_keys"
    REQUIRES
        driver
        esp_lcd
        esp_timer
        esp_wifi
        esp_netif
        esp_event
        esp_http_client
        esp-tls
        mbedtls
        json
)
