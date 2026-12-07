# Bootloader hook: ESP32-C5 held in reset as early as possible (see c5_hold.c). WHOLE_ARCHIVE because the hook is a
# weak reference in the bootloader: nothing else would pull this object out of the archive.
idf_component_register(SRCS "c5_hold.c"
                       PRIV_REQUIRES hal soc esp_rom
                       WHOLE_ARCHIVE)
