# Harness Max firmware: one ESP-IDF project for the bring-up board, a Waveshare ESP32-P4-NANO-WIFI6-DB with the
# 8.8-DSI-TOUCH-A panel (480 x 1920 OTA7290B turned landscape, GT9271 touch). No audio. It compiles the Pro's compositor,
# cable and Pod model where they are (main/CMakeLists.txt). Build:
#
#   . ~/esp/esp-idf-5.5.4/export.sh
#   idf.py -B build -DPROJECT_VER=0.0.99-dev build
cmake_minimum_required(VERSION 3.16)

# The target is part of the project: default it so a bare `idf.py build` does the right thing.
if(NOT DEFINED IDF_TARGET AND NOT DEFINED ENV{IDF_TARGET})
    set(IDF_TARGET esp32p4)
endif()

# ESP-IDF reads sdkconfig.defaults ONLY when creating sdkconfig; after that sdkconfig decides the build.
# Stamp the hash of the defaults beside sdkconfig and, when they disagree, set the old sdkconfig aside so
# IDF re-seeds it. A deliberate tweak belongs in sdkconfig.defaults, where it is reviewable.
if(DEFINED SDKCONFIG)
    get_filename_component(_sdkcfg "${SDKCONFIG}" ABSOLUTE BASE_DIR "${CMAKE_CURRENT_LIST_DIR}")
else()
    set(_sdkcfg "${CMAKE_CURRENT_LIST_DIR}/sdkconfig")
endif()
set(_stamp "${_sdkcfg}.defaults.stamp")
file(SHA256 "${CMAKE_CURRENT_LIST_DIR}/sdkconfig.defaults" _defaults_hash)
set(_prev_hash "")
if(EXISTS "${_stamp}")
    file(READ "${_stamp}" _prev_hash)
    string(STRIP "${_prev_hash}" _prev_hash)
endif()
if(EXISTS "${_sdkcfg}" AND NOT _prev_hash STREQUAL _defaults_hash)
    message(WARNING
        "sdkconfig.defaults changed since ${_sdkcfg} was generated -- regenerating it.\n"
        "Previous config saved as ${_sdkcfg}.superseded.")
    file(RENAME "${_sdkcfg}" "${_sdkcfg}.superseded")
endif()
file(WRITE "${_stamp}" "${_defaults_hash}")

# The Pro's patched USB-Serial-JTAG driver, in place of IDF's: the same driver with the isr_rx and ring_drop counters the
# cable's heartbeat reports, and sends that do not read the receive FIFO (#5191). Of the Pro's bootloader hooks:
# - the bootloader takes the Pro's wdt_pc (bootloader_components/wdt_pc): a watchdog reset leaves each core's PC for the
#   next boot's crash record;
# - c5_hold stays the Pro's: it holds the Pro module's ESP32-C5 in reset through GPIO13, and whether the Max board has
#   that line is open (#5049).
get_filename_component(_pro_usj
    "${CMAKE_CURRENT_LIST_DIR}/../../harness-pro/firmware/components/esp_driver_usb_serial_jtag" ABSOLUTE)
set(EXTRA_COMPONENT_DIRS "${_pro_usj}")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

# A reproducible build (#5524): IDF maps its own, this project's and the build's paths, but the Pro's sources
# main/CMakeLists.txt compiles and the Pro's driver above are outside them. Mapped to one fixed name, the image's
# __FILE__ strings and debug paths (and so its app ELF sha256) are the same from any checkout.
get_filename_component(_pro_fw "${CMAKE_CURRENT_LIST_DIR}/../../harness-pro/firmware" ABSOLUTE)
idf_build_set_property(COMPILE_OPTIONS "-fdebug-prefix-map=${_pro_fw}=/PRO_FW" APPEND)
idf_build_set_property(COMPILE_OPTIONS "-fmacro-prefix-map=${_pro_fw}=/PRO_FW" APPEND)

project(harness_max)

# The crash hooks are in the image and in internal RAM, or the build fails (#6131).
idf_build_get_property(_python PYTHON)
add_custom_command(TARGET ${CMAKE_PROJECT_NAME}.elf POST_BUILD
    COMMAND ${_python} -I ${CMAKE_CURRENT_LIST_DIR}/../../firmware-release/check_panic_hooks.py
            ${CMAKE_NM} $<TARGET_FILE:${CMAKE_PROJECT_NAME}.elf>
    VERBATIM)
