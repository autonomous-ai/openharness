# The round dial's speech-to-text test (#5617). TEST ONLY: never merged, released or uploaded.
#
#   idf.py -B /private/tmp/claude-501/b5617 build
#
# It reuses the dial's board, touch, mic and fonts from ../firmware/main by path, and adds Wi-Fi and three
# STT calls. The keys file is read at configure time into stt_keys.h in the BUILD folder, never the repo.
cmake_minimum_required(VERSION 3.16)

# sdkconfig lives in the build folder: this folder stays clean, and a fresh build folder is a fresh config.
set(SDKCONFIG "${CMAKE_BINARY_DIR}/sdkconfig")

set(STT_KEYS_FILE "$ENV{HOME}/.config/dial-stt/keys.env")
if(NOT EXISTS "${STT_KEYS_FILE}")
    message(FATAL_ERROR
        "stt-test: the keys file ${STT_KEYS_FILE} is missing.\n"
        "Create it (chmod 600) with the lines WIFI_SSID=, WIFI_PASSWORD=, DEEPGRAM_API_KEY=, NVIDIA_API_KEY= "
        "and OPENAI_API_KEY=. Empty values are allowed.")
endif()
if(NOT PYTHON)
    set(PYTHON python3)
endif()
execute_process(
    COMMAND "${PYTHON}" "${CMAKE_CURRENT_LIST_DIR}/gen_keys.py" "${STT_KEYS_FILE}"
            "${CMAKE_BINARY_DIR}/stt_keys/stt_keys.h"
    RESULT_VARIABLE _keys_rc)
if(NOT _keys_rc EQUAL 0)
    message(FATAL_ERROR "stt-test: could not read the keys file (see the line above)")
endif()
# An edit to the keys file re-runs this step on the next build.
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${STT_KEYS_FILE}")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
idf_build_set_property(MINIMAL_BUILD ON)
project(dial_stt_test)
