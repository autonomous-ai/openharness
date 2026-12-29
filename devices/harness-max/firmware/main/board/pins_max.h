// Pin map of the Harness Max bring-up board: a Waveshare ESP32-P4-NANO-WIFI6-DB (ESP32-P4 v3.2, 16 MB flash, a Wi-Fi
// coprocessor over SDIO on GPIO14-19) with the Waveshare 8.8-DSI-TOUCH-A panel.
//
// bench-confirmed (bench 1, 2026-12-07): the GPIO54 hold line reads back low (current not measured); touch at 0x5D;
// the panel up through the display MCU at 0x45; I2C on GPIO7/8.
// The numbers come from Waveshare's BSP (`waveshare/esp32_p4_platform` 2.0.1, `waveshare/esp_lcd_ota7290b` 2.0.0) and
// the board's pages. GPIO54 is the coprocessor's C5_CHIP_PU on Waveshare's ESP32-P4-NANO-WIFI6-DB page, not measured.
// Where the bench disagrees, the bench wins: change them here and say so in this comment, as pins_pro.h does for the
// Pro.
#pragma once

// ---- The Wi-Fi coprocessor: unused in M0, its enable held low ----
#define MAX_COPRO_RESET       54          // C5_CHIP_PU: low = held in reset

// ---- Panel: OTA7290B, 480 x 1920 native portrait, MIPI-DSI ----
#define MAX_LCD_H_RES         480
#define MAX_LCD_V_RES         1920
#define MAX_LCD_BIT_PER_PIXEL 16          // RGB565
#define MAX_LCD_DSI_PHY_LDO_CHAN 3        // internal LDO channel VO3 feeds VDD_MIPI_DPHY …
#define MAX_LCD_DSI_PHY_LDO_MV   2500     // … at 2500 mV, up before the DSI bus is created
// No reset line: the panel comes up with the display board's power, below.

// ---- The display board's MCU: the panel's power and its backlight ----
// Register 0x95 powers the panel (0x11, then 0x17: the panel driver writes both while it opens the panel).
#define MAX_DISP_MCU_ADDR     0x45
#define MAX_DISP_MCU_I2C_HZ   100000      // the speed the BSP and the panel driver talk to it at
#define MAX_DISP_REG_LEVEL    0x96        // backlight 0x00 (dark) .. 0xFF

// ---- I2C: touch, codec and the display MCU on one bus ----
// The panel driver opens port 1 on GPIO7/8 by itself (literals in esp_lcd_ota7290b.c), so these must stay these.
#define MAX_I2C_PORT          1
#define MAX_I2C_SDA           7
#define MAX_I2C_SCL           8
#define MAX_I2C_HZ            400000

// ---- Touch: GT9271, read through the GT911 driver ----
// INT and RST are not wired to the P4, so the address is whatever the chip strapped itself to (probe both) and the
// controller is polled. 0x5D first: bench 1 found it there.
#define MAX_TOUCH_ADDR        0x5D
#define MAX_TOUCH_ADDR_ALT    0x14

// ---- Audio: ES8311 codec on I2S, speaker amplifier enable ----
// From Tony's spec and v4's pins_max.h; not yet measured on a board.
#define MAX_I2S_MCLK          13
#define MAX_I2S_BCLK          12
#define MAX_I2S_WS            10
#define MAX_I2S_DOUT          9           // to the codec's DAC
#define MAX_I2S_DIN           11          // from the codec's ADC
#define MAX_PA_IO             53          // the speaker amplifier's enable: high = on
