// Host-test stand-in for soc/usb_serial_jtag_reg.h (ESP32-P4): the FIFO register and its state bits.
#pragma once
#define USB_DEVICE_EP1_REG 0x500D2000u
#define USB_DEVICE_EP1_CONF_REG 0x500D2004u
#define USB_SERIAL_JTAG_SERIAL_IN_EP_DATA_FREE (1u << 1)
#define USB_SERIAL_JTAG_SERIAL_OUT_EP_DATA_AVAIL (1u << 2)
