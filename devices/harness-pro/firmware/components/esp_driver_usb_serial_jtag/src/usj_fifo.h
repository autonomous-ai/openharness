// The P4's USB-Serial-JTAG FIFO as ESP-IDF 5.5.4 drives it (#5191): each byte sent reads EP1, then writes it.
#pragma once
#include <stdint.h>
#include "hal/usb_serial_jtag_ll.h"
#include "soc/soc.h"
#include "soc/usb_serial_jtag_reg.h"

// Queues up to len bytes while the hardware has room; returns how many it took.
static inline int usj_fifo_write(const uint8_t *buf, uint32_t len)
{
    uint32_t i = 0;
    for (; i < len && (REG_READ(USB_DEVICE_EP1_CONF_REG) & USB_SERIAL_JTAG_SERIAL_IN_EP_DATA_FREE); i++) {
        REG_WRITE(USB_DEVICE_EP1_REG, (REG_READ(USB_DEVICE_EP1_REG) & ~0xFFu) | buf[i]);
    }
    return (int)i;
}

// Takes up to len received bytes, never reading EP1 without a byte waiting; returns how many it took.
static inline int usj_fifo_read(uint8_t *buf, uint32_t len)
{
    uint32_t i = 0;
    for (; i < len && (REG_READ(USB_DEVICE_EP1_CONF_REG) & USB_SERIAL_JTAG_SERIAL_OUT_EP_DATA_AVAIL); i++) {
        buf[i] = (uint8_t)REG_READ(USB_DEVICE_EP1_REG);
    }
    return (int)i;
}
