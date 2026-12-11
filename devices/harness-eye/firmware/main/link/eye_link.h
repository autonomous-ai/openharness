#pragma once
// The cable to the host: UART0 at the console's rate, framed by the dial's envelope. One reader task turns the host's
// frames into the machine's events; every sender shares one TX lock, so two frames never interleave on the wire. Every
// ESP_LOG line goes out as a CABLE_TYPE_LOG frame, made to the host's rule by eye_log_line.
#include <stddef.h>
#include <stdint.h>

#include "core/eye_post.h"

// UART0 at CONFIG_ESP_CONSOLE_UART_BAUDRATE, RX 16 KiB, TX 16 KiB; then ESP_LOG is framed and the reader runs, posting
// one event per host frame (eye_route). Call it once, before any other eye_link call.
void eye_link_init(eye_post_fn post);
// One frame, under the TX lock. Waits for room in the TX buffer: the UART drains at its line rate whether or not the
// host reads, so the wait is bounded by the bytes ahead of it.
void eye_link_send(uint8_t type, const uint8_t *data, size_t len);
// Returns once every byte written so far has left the wire (the TX buffer and the FIFO empty). Bounded at 500 ms,
// where 16 KiB takes about 180 ms: past it the UART is wedged, so it logs `eye link stuck` and aborts.
void eye_link_drain(void);
// eye_log_line, then a CABLE_TYPE_LOG frame (the machine's LOG action).
void eye_link_log(const char *line);
