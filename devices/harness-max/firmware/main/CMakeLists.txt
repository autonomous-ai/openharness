# The single "main" component of Harness Max: the board, the panel, touch and the turn behind the Pro's pro_display.h;
# the microphone and the chime behind the Pro's audio_capture.h (max_audio.c, max_beep.c); the app (max_app.c, over
# the pure max_feed, max_view, max_gesture, max_talk and max_beat); and, compiled where they are at the Max's
# 1920 x 480 glass, the Pro's compositor, its cable, its voice and recorder, its Pod model and pets, its Needs you
# card, and its settings and boot diagnostics.
if(NOT IDF_TARGET STREQUAL "esp32p4")
    message(FATAL_ERROR "The Harness Max firmware builds for esp32p4 only (got ${IDF_TARGET})")
endif()

get_filename_component(PRO_FW ${CMAKE_CURRENT_LIST_DIR}/../../../harness-pro/firmware ABSOLUTE)
set(PRO_MAIN ${PRO_FW}/main)

idf_component_register(
    SRCS
        "app_main.c"
        "app/max_app.c"
        "app/max_app_icons.c"
        "app/max_beat.c"
        "app/max_feed.c"
        "app/max_gesture.c"
        "app/max_talk.c"
        "app/max_view.c"
        "audio/max_audio.c"
        "audio/max_beep.c"
        "board/board_max.c"
        "board/max_i2c.c"
        "display/max_display.c"
        "display/max_land.c"
        "display/max_panel.c"
        "display/max_touch.c"
        "display/max_turn.c"
        "display/max_turn_ppa.c"
        "${PRO_MAIN}/audio/beep_tone.c"
        "${PRO_MAIN}/audio/pro_recorder.c"
        "${PRO_MAIN}/audio/pro_voice.c"
        "${PRO_MAIN}/audio/voice_buffer.c"
        "${PRO_MAIN}/cable/cable_features.c"
        "${PRO_MAIN}/cable/cable_frame.c"
        "${PRO_MAIN}/cable/cable_json_guard.c"
        "${PRO_MAIN}/cable/cable_link.c"
        "${PRO_MAIN}/cable/cable_machines.c"
        "${PRO_MAIN}/cable/hello_pace.c"
        "${PRO_MAIN}/cable/pro_cable.c"
        "${PRO_MAIN}/display/gt911.c"
        "${PRO_MAIN}/display/terminal.c"
        "${PRO_MAIN}/display/touch_health.c"
        "${PRO_MAIN}/display/pro_canvas.c"
        "${PRO_MAIN}/display/pro_frame.c"
        "${PRO_MAIN}/pod/engine_logos.c"
        "${PRO_MAIN}/pod/needs.c"
        "${PRO_MAIN}/pod/pets.c"
        "${PRO_MAIN}/pod/pets_ask.c"
        "${PRO_MAIN}/pod/pets_codex.c"
        "${PRO_MAIN}/pod/pod_apps.c"
        "${PRO_MAIN}/pod/pod_card.c"
        "${PRO_MAIN}/pod/pod_draw.c"
        "${PRO_MAIN}/pod/pod_model.c"
        "${PRO_MAIN}/pod/pod_pet.c"
        "${PRO_MAIN}/pod/pod_shared.c"
        "${PRO_MAIN}/pod/pod_time.c"
        "${PRO_MAIN}/sys/config_store.c"
        "${PRO_MAIN}/sys/crash_record.c"
        "${PRO_MAIN}/sys/device_mac.c"
        "${PRO_MAIN}/sys/fw_update.c"
        "${PRO_MAIN}/sys/last_words.c"
        "${PRO_MAIN}/sys/ram_telemetry.c"
    # The Pro's sources include their neighbours bare (cable_link.c's "last_words.h", pod_pet.c's "pets.h"), so their
    # folders are include folders too.
    INCLUDE_DIRS
        "."
        "app"
        "board"
        "display"
        "${PRO_MAIN}/display"
        "${PRO_MAIN}"
        "${PRO_MAIN}/sys"
        "${PRO_MAIN}/cable"
        "${PRO_MAIN}/pod"
    # esp_driver_i2s: esp_codec_dev takes it privately, so max_audio.c's driver/i2s_std.h resolves only through it.
    REQUIRES
        esp_driver_gpio
        esp_driver_i2c
        esp_driver_i2s
        esp_driver_ppa
        esp_driver_tsens
        esp_lcd
        esp_timer
        esp_psram
        esp_hw_support
        spi_flash
        esp_system
        json
        nvs_flash
        app_update
        esp_app_format
        esp_partition
        hal
        mbedtls
        esp_driver_usb_serial_jtag
)

# The compositor at the Max's glass. The Pro's build sets none of these, so its own sizes stay 720 x 720 and 24 lines.
target_compile_definitions(${COMPONENT_LIB} PRIVATE HT_WIDTH=1920 HT_HEIGHT=480 PRO_STRIP_LINES=12)
# The roster is the one ring that is shown (pod_model.h); the Pro holds the agents of every app.
target_compile_definitions(${COMPONENT_LIB} PRIVATE POD_AGENTS_MAX=100)
# needs.c and the card view agree on the letter (needs.h)
target_compile_definitions(${COMPONENT_LIB} PRIVATE HT_NEEDS_PITCH=48 HT_NEEDS_WINDOW=336 HT_NEEDS_WINDOW_LINE=288)
# The Pro's hello says it is a Max and offers updates (ota "v1"; max_app.c takes an offer behind the voice gate). The
# daemon offers a Max the `harness-max` manifest key, and nothing while that key is absent from the manifest.
# The Pro's build sets neither.
target_compile_definitions(${COMPONENT_LIB} PRIVATE "CABLE_BOARD=\"max\"" CABLE_HELLO_OTA=1)

# As the Pro: snprintf() truncates safely, and -O2's format-truncation analysis errors on same-size copies.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-format-truncation)
# As the Pro: IDF's two panic entry points pass through last_words.c first, which records the panic's start in RTC memory
# and restarts at once after a fault in the USB-Serial-JTAG block (#4851, #6131).
target_link_libraries(${COMPONENT_LIB} INTERFACE "-Wl,--wrap=panicHandler" "-Wl,--wrap=xt_unhandled_exception")

# Text atlases are baked at build time by the Pro's generator from the Pro's fonts (never committed). The text font is
# fixed to the bundled Liberation Sans, so every machine bakes the same atlases; the pets draw with its faces.
set(PRO_FONTS_C ${CMAKE_BINARY_DIR}/pro_fonts.c)
set(PRO_FONT_SRC ${PRO_FW}/fonts/LiberationSans-Regular.ttf)
# The IDF virtualenv has no Pillow, so pick the first interpreter that does (override: -DPRO_PYTHON=...).
if(NOT PRO_PYTHON)
    foreach(candidate ${PYTHON} /usr/local/bin/python3 /opt/homebrew/bin/python3 /usr/bin/python3 python3)
        if(NOT PRO_PYTHON)
            execute_process(COMMAND ${candidate} -c "import PIL" RESULT_VARIABLE _pil_rc
                            OUTPUT_QUIET ERROR_QUIET)
            if(_pil_rc EQUAL 0)
                set(PRO_PYTHON ${candidate})
            endif()
        endif()
    endforeach()
endif()
if(NOT PRO_PYTHON)
    message(FATAL_ERROR "Pillow is needed to bake the fonts: pip3 install pillow (or set -DPRO_PYTHON)")
endif()
add_custom_command(
    OUTPUT ${PRO_FONTS_C}
    COMMAND ${PRO_PYTHON} ${PRO_FW}/scripts/gen_fonts.py --font ${PRO_FONT_SRC} --out ${PRO_FONTS_C}
    DEPENDS ${PRO_FW}/scripts/gen_fonts.py ${PRO_FONT_SRC} ${PRO_FW}/fonts/Inter-SemiBold.ttf ${PRO_FW}/fonts/Inter-Bold.ttf
            ${PRO_FW}/fonts/Inter-Regular.ttf ${PRO_FW}/fonts/JetBrainsMono-Medium.ttf   # the faces gen_fonts.py bakes too
    COMMENT "Baking Pro text atlases"
    VERBATIM)
# The Max's own faces (app/max_fonts.h), from the Pro's committed Inter TTFs alone.
set(MAX_FONTS_C ${CMAKE_BINARY_DIR}/max_fonts.c)
add_custom_command(
    OUTPUT ${MAX_FONTS_C}
    COMMAND ${PRO_PYTHON} ${PRO_FW}/scripts/gen_fonts.py --max --out ${MAX_FONTS_C}
    DEPENDS ${PRO_FW}/scripts/gen_fonts.py ${PRO_FW}/fonts/Inter-SemiBold.ttf ${PRO_FW}/fonts/Inter-Regular.ttf
            ${PRO_FW}/fonts/Inter-Bold.ttf
    COMMENT "Baking the Max's faces"
    VERBATIM)
target_sources(${COMPONENT_LIB} PRIVATE ${PRO_FONTS_C} ${MAX_FONTS_C})
