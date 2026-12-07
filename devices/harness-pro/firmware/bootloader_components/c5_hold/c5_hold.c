// Holds the module's ESP32-C5 (the unused Wi-Fi coprocessor) in reset from the bootloader on, instead of from
// app_main (~1.5 s later). Its enable is P4 GPIO13, pulled up inside the module: low = reset. app_main drives the
// same level again through board_pro_hold_coprocessor() and keeps it there.
#include <stdbool.h>

#include "esp_rom_gpio.h"
#include "hal/gpio_ll.h"
#include "hal/rtc_io_ll.h"
#include "soc/gpio_sig_map.h"

#define C5_RESET_GPIO 13 // BSP_C5_RESET in main/board/pins_pro.h; the bootloader cannot include the app's pin map

void bootloader_after_init(void)
{
    gpio_ll_set_level(&GPIO, C5_RESET_GPIO, 0);                     // level first: the pin never drives high
    rtcio_ll_function_select(C5_RESET_GPIO, RTCIO_LL_FUNC_DIGITAL); // GPIO0-15 are LP pads: take digital control
    esp_rom_gpio_pad_select_gpio(C5_RESET_GPIO);
    esp_rom_gpio_connect_out_signal(C5_RESET_GPIO, SIG_GPIO_OUT_IDX, false, false);
    gpio_ll_output_enable(&GPIO, C5_RESET_GPIO);
}
