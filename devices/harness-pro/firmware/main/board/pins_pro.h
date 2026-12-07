// Pin map for Harness Pro (ESP32-P4, 720x720 square LCD). Reached through board_pins.h, never directly.
//
// Module: WT01P4C5-S1 (Wireless-Tag) — ESP32-P4 + ESP32-C5 in one package, 16 MB flash, 32 MB hex PSRAM.
// Board: PCB_LCD_ESP32P4_V3 (schematic 2026-11-06), the only board this firmware builds for.
//
// The numbers V3 left as they were come from the vendor's HARDWARE.md §10, written from the BSP that runs on
// this hardware (where the schematic and that document disagreed, the document won: it had been on a bench).
// The numbers V3 changed come from the hardware team's V3 pin map.
//
// What moved since the earlier board (V1/V2), so an old log can be read:
//   - power: IP5306 charger (0x75) + PWR_HOLD latch on GPIO1 + VBAT divider on GPIO20 -> AXP2101 PMIC (0x34), no latch
//   - GPIO1: PWR_HOLD -> TUSB320 INT_N (open-drain). GPIO1 MUST NEVER BE DRIVEN: it would fight the TUSB320.
//   - GPIO3: WS2812 -> AXP2101 IRQ (open-drain)
//   - side button: GPIO2 active-low -> GPIO6 active-high
//   - mic data (ES7210 SDOUT1): GPIO46 -> GPIO49
//   - WS2812 LED: GPIO3 -> GPIO20
//   - haptic: GPIO28 -> GPIO47 (CN4, not fitted)
//   - new: USB2 VBUS switch (SY6280) on GPIO50, high = on
//
// V3 parts this firmware does not use (no define; listed so their pins are not taken by mistake):
//   - TUSB320 USB-C controller at 0x47, ID on GPIO0 (its INT_N is BSP_TUSB320_INT below)
//   - QMI8658 IMU at 0x6B, INT on GPIO46
//   - microSD power switch on GPIO45, low = on (10k pull-down: on by default)
//   - LCD TE on GPIO2
//   - BOOT key on GPIO35
//   - ESP32-C5 boot straps on GPIO51-53
//
// The ESP32-C5 half of the module is the Wi-Fi coprocessor (internal SDIO on P4 GPIO14-19). This firmware has no
// Wi-Fi; it only holds the C5 in reset: GPIO13 is its enable, low = reset.
#pragma once

#define BSP_C5_RESET         13           // the C5's enable: low = held in reset, high = running

// ---- LCD panel: ST7703I 720x720 over MIPI-DSI ----
#define BSP_LCD_H_RES         720
#define BSP_LCD_V_RES         720
#define BSP_LCD_BIT_PER_PIXEL 16          // RGB565

#define BSP_LCD_RST          4            // ST7703 reset. A SEPARATE LINE from the touch reset below —
                                          // an earlier revision of this board tied them together and
                                          // this one does not, so the two reset sequences must not be
                                          // merged (HARDWARE.md §13).
#define BSP_LCD_DSI_LANES    2
#define BSP_LCD_DSI_LANE_MBPS 480
#define BSP_LCD_DSI_PHY_LDO_CHAN 3        // internal LDO channel VO3 …
#define BSP_LCD_DSI_PHY_LDO_MV   2500     // … at 2500 mV, powered before the DSI bus is created

// ---- Backlight: PWM into the feedback pin of an AP3032 boost ----
// Real dimming: duty is INVERTED (a higher duty is dimmer), so pro_panel_bus.c converts a percentage
// rather than writing it straight through.
#define BSP_LCD_BL_PWM       21           // LEDC
#define BSP_LCD_BL_EN        11           // boost enable (also pulled up by R27)
#define BSP_LCD_BL_FREQ_HZ   5000
#define BSP_LCD_BL_RES_BITS  10

// ---- I2C bus: touch + both codecs + the power IC ----
// Hand-fitted 2.2k pull-ups to 3V3 on both lines, with the P4's internal pull-ups on top.
#define BSP_I2C_PORT         1
#define BSP_I2C_SDA          7
#define BSP_I2C_SCL          8
#define BSP_I2C_FREQ_HZ      400000

// ---- Capacitive touch: GT911 ----
// ⚠️ GT911 LATCHES ITS OWN I2C ADDRESS from the level of INT at the rising edge of RESET, so the order
// in board_pro.c is load-bearing and the esp_lcd_touch driver must be given GPIO_NUM_NC for its reset:
// the board layer has already done it by hand (HARDWARE.md §5).
#define BSP_TOUCH_RST        26
#define BSP_TOUCH_INT        27
#define BSP_TOUCH_ADDR       0x5D         // primary; 0x14 is the fallback the probe tries next
#define BSP_TOUCH_ADDR_ALT   0x14

// ---- Audio: ES8311 (speaker DAC + amp) + ES7210 (3-mic array), one shared I2S bus ----
#define BSP_I2S_MCLK         23
#define BSP_I2S_BCLK         22
#define BSP_I2S_WS           10
#define BSP_I2S_DOUT         9            // P4 → ES8311 (speaker)
#define BSP_I2S_DIN          49           // ES7210 SDOUT1 → P4 (microphones)
#define BSP_PA_IO            54           // CTRL_SPK → NS4150B amplifier enable

// THREE mics, and the TDM slot order is NOT the physical order. Measured on the earlier board (V3's vendor firmware
// keeps it; not yet measured on V3):
//   slot 0 = MIC1 (front-left)   slot 1 = MIC3 (rear)   slot 2 = MIC2 (front-right)   slot 3 = unwired
// Two kinds of mask follow from that and they must never be swapped even though their bit ranges
// overlap: gain is set per PHYSICAL mic, capture channels are chosen per SERIALIZED TDM slot.
#define BSP_ES7210_TDM_SLOTS 4
#define BSP_ES7210_SLOT_MIC1 0
#define BSP_ES7210_SLOT_MIC3 1
#define BSP_ES7210_SLOT_MIC2 2

// ---- Power: AXP2101 PMIC ----
// It keeps the supply up by itself from VBUS: there is no latch to hold. power_pro.c switches its chargers off.
#define BSP_AXP2101_I2C_ADDR 0x34
#define BSP_AXP2101_IRQ      3            // open-drain, pulled up on the board: input only
#define BSP_PWR_BTN          6            // the side button: Q8 holds it low at rest, R35 (10k) pulls it high on a press
#define BSP_PWR_BTN_ACTIVE   1            // the level that means pressed

// ---- USB ----
#define BSP_TUSB320_INT      1            // TUSB320 INT_N, open-drain: input only, NEVER driven
#define BSP_USB2_HOST_EN     50           // SY6280 enable for USB2's VBUS, high = on; held low (the Pro never hosts)

// ---- Other peripherals ----
#define BSP_WS2812_IO        20           // single RGB LED, RMT, GRB order
#define BSP_HAPTIC_IO        47           // vibration motor on CN4 (not fitted), LEDC PWM

// ---- microSD (SDMMC slot 0 — fixed IO MUX pins on the P4, not remappable) ----
#define BSP_SD_D0            39
#define BSP_SD_D1            40
#define BSP_SD_D2            41
#define BSP_SD_D3            42
#define BSP_SD_CLK           43
#define BSP_SD_CMD           44
#define BSP_SD_LDO_CHAN      4            // internal LDO VO4 …
#define BSP_SD_LDO_MV        3300         // … at 3300 mV, required before a card will mount

// ---- Buttons ----
// The side button (BSP_PWR_BTN above) is the only button this firmware reads. The BOOT key (GPIO35) is the
// ROM's download-mode key, not a user button.
