# The Pro's bootloader half of wdt_pc.h, compiled where it is: save each core's last PC and SP after a watchdog reset,
# before the bootloader re-arms the recorder, for the next boot's crash record. IDF links bootloader_components/ into the
# bootloader build by itself. wdt_pc.c defines bootloader_hooks_include itself, so no WHOLE_ARCHIVE.
get_filename_component(PRO_FW "${CMAKE_CURRENT_LIST_DIR}/../../../../harness-pro/firmware" ABSOLUTE)
idf_component_register(SRCS "${PRO_FW}/bootloader_components/wdt_pc/wdt_pc.c"
                       PRIV_INCLUDE_DIRS "${PRO_FW}/main/sys"
                       PRIV_REQUIRES hal soc esp_rom)
