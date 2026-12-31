# Chief on the round dial: the Pro's own files where they are, each with chief_build.h before it, which gives them this glass's sizes and the names
# that both firmwares have a prefix. A component of its own, as nothing else of the dial is built so. test/chief_sim.sh builds the same files for the
# host, and test_chief_names.py holds the two lists to each other. Its pets are today's dial's own.
get_filename_component(PRO_FW ${CMAKE_CURRENT_LIST_DIR}/../../../../harness-pro/firmware ABSOLUTE)
set(PRO_MAIN ${PRO_FW}/main)
set(PRO_SRCS
    app/pod_glue.c
    app/pro_app.c
    audio/audio_capture.c
    audio/beep_tone.c
    audio/pro_recorder.c
    audio/pro_voice.c
    audio/speech_power.c
    audio/voice_buffer.c
    cable/cable_features.c
    cable/cable_json_guard.c
    cable/pro_cable.c
    display/pro_canvas.c
    display/terminal.c
    pod/decisions.c
    pod/engine_logos.c
    pod/needs.c
    pod/pod_apps.c
    pod/pod_draw.c
    pod/pod_inflate.c
    pod/pod_key.c
    pod/pod_model.c
    pod/pod_nav.c
    pod/pod_pet.c
    pod/pod_shared.c
    pod/pod_time.c
    pod/pod_wake.c
    pod/home/ph_chief.c
    pod/home/ph_decisions.c
    pod/home/ph_ink.c
    pod/home/ph_overview.c
)
list(TRANSFORM PRO_SRCS PREPEND "${PRO_MAIN}/")
file(GLOB CHIEF_SRCS "${CMAKE_CURRENT_LIST_DIR}/*.c" "${CMAKE_CURRENT_LIST_DIR}/pod/*.c")
idf_component_register(
    SRCS ${CHIEF_SRCS} ${PRO_SRCS}
    INCLUDE_DIRS "."
    PRIV_INCLUDE_DIRS "${PRO_MAIN}/display" "${PRO_MAIN}"
    PRIV_REQUIRES app_update esp_app_format esp_codec_dev esp_driver_gpio esp_driver_i2c esp_driver_i2s esp_driver_usb_serial_jtag esp_timer json nvs_flash
)
# format-truncation: as the Pro and main have it.
target_compile_options(${COMPONENT_LIB} PRIVATE -include "${CMAKE_CURRENT_LIST_DIR}/chief_build.h" -Wno-format-truncation)

# The Pro's text atlases, baked at build time from its fonts as the Max does it. The IDF virtualenv has no Pillow, so pick the first interpreter
# that does (override: -DPRO_PYTHON=...).
set(PRO_FONTS_C ${CMAKE_BINARY_DIR}/pro_fonts.c)
set(PRO_FONT_SRC ${PRO_FW}/fonts/LiberationSans-Regular.ttf)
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
    COMMENT "Baking the Pro's text atlases"
    VERBATIM)
target_sources(${COMPONENT_LIB} PRIVATE ${PRO_FONTS_C})
