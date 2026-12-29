# The single "main" component of Harness Eye: the pure core and scenes (core/, screens/), the device layer beside them,
# and, compiled where they are at the Eye's 412 x 412 glass, the dial's cable frame and the Pro's compositor.
if(NOT IDF_TARGET STREQUAL "esp32s3")
    message(FATAL_ERROR "The Harness Eye firmware builds for esp32s3 only (got ${IDF_TARGET})")
endif()

get_filename_component(DIAL_MAIN ${CMAKE_CURRENT_LIST_DIR}/../../../harness-device/firmware/main ABSOLUTE)
get_filename_component(PRO_FW ${CMAKE_CURRENT_LIST_DIR}/../../../harness-pro/firmware ABSOLUTE)

# Every source under main/, so a device task adds its files without editing this list. IDF first reads this file in
# script mode for its requirements, where CMake refuses CONFIGURE_DEPENDS; the build's own read re-globs on each build.
if(CMAKE_SCRIPT_MODE_FILE)
    file(GLOB_RECURSE EYE_SRCS ${CMAKE_CURRENT_LIST_DIR}/*.c)
else()
    file(GLOB_RECURSE EYE_SRCS CONFIGURE_DEPENDS ${CMAKE_CURRENT_LIST_DIR}/*.c)
endif()

idf_component_register(
    SRCS
        ${EYE_SRCS}
        "${DIAL_MAIN}/cable_frame.c"
        "${DIAL_MAIN}/hello_pace.c"
        "${DIAL_MAIN}/cable_json_guard.c"
        "${PRO_FW}/main/display/terminal.c"
        "${PRO_FW}/main/display/pro_canvas.c"
        "${PRO_FW}/main/pod/pod_draw.c"
        "${PRO_FW}/main/display/pro_frame.c"
    # Sources include each other from main/ ("core/eye_machine.h"), and the shared ones from their own roots.
    INCLUDE_DIRS
        "."
        "${DIAL_MAIN}"
        "${PRO_FW}/main"
        "${PRO_FW}/main/display"
    REQUIRES
        esp_driver_uart
        esp_driver_i2s
        esp_driver_spi
        esp_driver_gpio
        driver
        esp_lcd
        esp_timer
        esp_psram
        nvs_flash
        json
        mbedtls
        esp_rom
        esp_app_format
        sscma_client
        esp_io_expander_pca95xx_16bit
        espressif__esp_lcd_spd2010
        espressif__led_strip
        espressif__esp_jpeg
        espressif__esp_new_jpeg
        espressif__esp_io_expander
)

# The compositor at the Eye's round glass. The SPD2010 takes writes 4 columns aligned (pro_frame.c's PRO_X_ALIGN).
target_compile_definitions(${COMPONENT_LIB} PRIVATE HT_WIDTH=412 HT_HEIGHT=412 PRO_X_ALIGN=4)

# Text atlases are baked at build time by the Pro's generator (never committed). The text font is chosen as the Pro
# chooses it (-DPRO_FONT=/path/font.ttf, else macOS Helvetica when present, else the bundled Liberation Sans), named in
# the configure output and passed to both bakes, so the Eye's faces and the Pro's atlases come from one font.
if(PRO_FONT)
    set(PRO_FONT_SRC ${PRO_FONT})
    set(PRO_FONT_WHY "-DPRO_FONT")
elseif(EXISTS /System/Library/Fonts/Helvetica.ttc)
    set(PRO_FONT_SRC /System/Library/Fonts/Helvetica.ttc)
    set(PRO_FONT_WHY "macOS system sans")
else()
    set(PRO_FONT_SRC ${PRO_FW}/fonts/LiberationSans-Regular.ttf)
    set(PRO_FONT_WHY "bundled Liberation Sans")
endif()
if(NOT EXISTS ${PRO_FONT_SRC})
    message(FATAL_ERROR "Pro font not found: ${PRO_FONT_SRC}")
endif()
message(STATUS "Eye text font: ${PRO_FONT_SRC} (${PRO_FONT_WHY})")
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
set(PRO_FONTS_C ${CMAKE_BINARY_DIR}/pro_fonts.c)
add_custom_command(
    OUTPUT ${PRO_FONTS_C}
    COMMAND ${PRO_PYTHON} ${PRO_FW}/scripts/gen_fonts.py --font ${PRO_FONT_SRC} --out ${PRO_FONTS_C}
    DEPENDS ${PRO_FW}/scripts/gen_fonts.py ${PRO_FONT_SRC} ${PRO_FW}/fonts/Inter-SemiBold.ttf ${PRO_FW}/fonts/Inter-Bold.ttf
            ${PRO_FW}/fonts/Inter-Regular.ttf ${PRO_FW}/fonts/JetBrainsMono-Medium.ttf   # the faces gen_fonts.py bakes too
    COMMENT "Baking Pro text atlases"
    VERBATIM)
# The Eye's own faces (screens/eye_fonts.h), from the same font; ✓ and ✗ from Inter when it lacks them.
set(EYE_FONTS_C ${CMAKE_BINARY_DIR}/eye_fonts.c)
add_custom_command(
    OUTPUT ${EYE_FONTS_C}
    COMMAND ${PRO_PYTHON} ${PRO_FW}/scripts/gen_fonts.py --eye --font ${PRO_FONT_SRC} --out ${EYE_FONTS_C}
    DEPENDS ${PRO_FW}/scripts/gen_fonts.py ${PRO_FONT_SRC} ${PRO_FW}/fonts/Inter-Regular.ttf
    COMMENT "Baking the Eye's faces"
    VERBATIM)
target_sources(${COMPONENT_LIB} PRIVATE ${PRO_FONTS_C} ${EYE_FONTS_C})
