# esp_driver_usb_serial_jtag (project override)

A copy of ESP-IDF 5.5.4's `components/esp_driver_usb_serial_jtag` (Apache-2.0, Espressif headers kept; `test_apps/`
dropped). A project component of the same name replaces the IDF one. Two changes:

- Two atomic RX counters in the ISR and `usb_serial_jtag_rx_stats()`: bytes pulled from the hardware FIFO, and
  ring-buffer pushes that failed. They tell a loss below the driver (USB) from a loss above it (ring full, framing).
- `src/usj_fifo.h`: a send no longer reads EP1, which could take bytes out of a waiting received packet (#5191).
  ESP-IDF 5.5.5, 6.0.1 and 6.1 have the same fix, 6.0 does not. `test/run.sh` fails if a copy from IDF brings the
  read back.

Re-copy from IDF when the IDF version moves.
