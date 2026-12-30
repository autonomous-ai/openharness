// Harness Pro and Max: the USB-Serial-JTAG FIFO of the P4 (rev 3), with one access to EP1 per byte (#5191).
// EP1 is one register for both directions: a read takes a received byte, a write queues a byte to send. ESP-IDF
// 5.5.4's usb_serial_jtag_ll_write_txfifo reads EP1 before each write, so a send could take bytes out of a received
// packet that still waited. ESP-IDF 5.5.5 dropped that read (espressif/esp-idf 72d7affdb7), and so does this.
// ESP-IDF 5.5.5, 6.0.1 and 6.1 have that fix, 6.0 does not: on a version with it, delete this file and what tests it
// in test/run.sh, and go back to the two IDF functions.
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
        REG_WRITE(USB_DEVICE_EP1_REG, buf[i]);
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

// Our copy of the driver cannot call these: it no longer compiles. A file copied again from IDF drops the include of
// this one, and test/run.sh fails on it.
#pragma GCC poison usb_serial_jtag_ll_write_txfifo usb_serial_jtag_ll_read_rxfifo
