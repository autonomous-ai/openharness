// The SenseCAP Watcher's pins, from Seeed's components/sensecap-watcher/include/sensecap-watcher.h at the commit
// components/seeed/SEEED.md pins (Apache-2.0, Seeed Tech. Co., Ltd.), renamed for the Eye. A changed pin is a new
// pin of that commit, never an edit. GPIO41 and GPIO42 (BSP_KNOB_A/B, the wheel's turn) are left unset: the Eye reads
// only the wheel's press.
#pragma once

// The general I2C bus: the expander and the mic's ES7243E (BSP_GENERAL_I2C_*).
#define EYE_I2C_PORT 0
#define EYE_I2C_SDA 47
#define EYE_I2C_SCL 48
#define EYE_I2C_HZ 400000

// The PCA9535 expander at 0x21 (sensecap-watcher.c's bsp_io_expander_init), its INT on GPIO2 (BSP_IO_EXPANDER_INT).
#define EYE_EXP_INT 2
// Its pins, as the masks the esp_io_expander calls take.
#define EYE_EXP_VBUS (1u << 2)         // BSP_PWR_VBUS_IN_DET: low while USB power is in
#define EYE_EXP_WHEEL (1u << 3)        // BSP_KNOB_BTN: low while the wheel is pressed
#define EYE_EXP_CAM_SYNC (1u << 6)     // BSP_SSCMA_CLIENT_SPI_SYNC
#define EYE_EXP_CAM_RST (1u << 7)      // BSP_SSCMA_CLIENT_RST
#define EYE_EXP_PWR_LCD (1u << 9)      // BSP_PWR_LCD
#define EYE_EXP_PWR_SYSTEM (1u << 10)  // BSP_PWR_SYSTEM
#define EYE_EXP_PWR_HIMAX (1u << 11)   // BSP_PWR_AI_CHIP
#define EYE_EXP_OUTPUTS 0xdf00u        // DRV_IO_EXP_OUTPUT_MASK: P1.0-P1.7 but P1.3; the rest are inputs

// SPI2: the Himax (and the SD card's slot, whose CS is held high so it stays off the bus).
#define EYE_SPI2_SCLK 4
#define EYE_SPI2_MOSI 5
#define EYE_SPI2_MISO 6
#define EYE_CAM_CS 21
#define EYE_CAM_SPI_HZ (12 * 1000 * 1000)   // BSP_SSCMA_CLIENT_SPI_CLK
#define EYE_SD_CS 46

// SPI3 in QSPI: the SPD2010 panel, 412 x 412, with no reset line (BSP_LCD_GPIO_RST is NC) and its backlight on GPIO8.
#define EYE_LCD_PCLK 7
#define EYE_LCD_DATA0 9
#define EYE_LCD_DATA1 1
#define EYE_LCD_DATA2 14
#define EYE_LCD_DATA3 13
#define EYE_LCD_CS 45
#define EYE_LCD_BL 8

// The RGB LED (BSP_RGB_CTRL): one WS2812.
#define EYE_LED 40

// I2S0, the mic (BSP_I2S_GPIO_CFG).
#define EYE_I2S_MCLK 10
#define EYE_I2S_BCLK 11
#define EYE_I2S_WS 12
#define EYE_I2S_DIN 15
#define EYE_I2S_DOUT 16
