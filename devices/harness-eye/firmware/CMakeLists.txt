# Harness Eye firmware: one ESP-IDF project for the SenseCAP Watcher (ESP32-S3, 32 MB flash, 8 MB octal PSRAM). It
# compiles the dial's cable and the Pro's compositor where they are (main/CMakeLists.txt). Build:
#
#   . ~/esp/esp-idf-5.5.4/export.sh
#   idf.py -B build build
cmake_minimum_required(VERSION 3.16)

# The target is part of the project: default it so a bare `idf.py build` does the right thing.
if(NOT DEFINED IDF_TARGET AND NOT DEFINED ENV{IDF_TARGET})
    set(IDF_TARGET esp32s3)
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

# Seeed's camera client and I/O expander, vendored byte for byte at a pinned commit (components/seeed/SEEED.md).
set(EXTRA_COMPONENT_DIRS "${CMAKE_CURRENT_LIST_DIR}/components/seeed")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(harness_eye)
