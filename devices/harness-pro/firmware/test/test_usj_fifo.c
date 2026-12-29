// usj_fifo.h over a model of the P4's EP1 (#5191): one register for both directions, where a read takes the next
// received byte whoever asks, and a write queues a byte to send.
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "usj_fifo.h"

#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static uint8_t s_rx[64], s_tx[64];
static size_t s_rx_len, s_rx_at, s_tx_len;
static int s_empty_reads;   // EP1 read with no byte waiting

uint32_t host_reg_read(uint32_t addr)
{
    if (addr == USB_DEVICE_EP1_CONF_REG) {
        return (s_tx_len < sizeof s_tx ? USB_SERIAL_JTAG_SERIAL_IN_EP_DATA_FREE : 0)
             | (s_rx_at < s_rx_len ? USB_SERIAL_JTAG_SERIAL_OUT_EP_DATA_AVAIL : 0);
    }
    CHECK(addr == USB_DEVICE_EP1_REG);
    if (s_rx_at == s_rx_len) { s_empty_reads++; return 0; }
    return s_rx[s_rx_at++];
}

void host_reg_write(uint32_t addr, uint32_t value)
{
    CHECK(addr == USB_DEVICE_EP1_REG && value <= 0xFF && s_tx_len < sizeof s_tx);
    s_tx[s_tx_len++] = (uint8_t)value;
}

static void received(size_t n)
{
    for (size_t i = 0; i < n; i++) s_rx[i] = (uint8_t)(0xA0 + i);
    s_rx_len = n;
    s_rx_at = s_tx_len = 0;
    s_empty_reads = 0;
}

int main(void)
{
    uint8_t out[80], in[64];
    for (size_t i = 0; i < sizeof out; i++) out[i] = (uint8_t)i;

    // The driver's interrupt sends before it receives: a send of any size leaves the waiting packet whole.
    for (uint32_t send = 0; send <= 64; send++) {
        received(64);
        CHECK(usj_fifo_write(out, send) == (int)send);
        CHECK(s_tx_len == send && memcmp(s_tx, out, send) == 0);
        CHECK(usj_fifo_read(in, sizeof in) == 64);
        CHECK(memcmp(in, s_rx, 64) == 0);
    }

    // With nothing received, neither direction reads EP1.
    received(0);
    CHECK(usj_fifo_write(out, 10) == 10 && usj_fifo_read(in, sizeof in) == 0);
    CHECK(s_empty_reads == 0);

    // A full send FIFO takes no more, and a read stops at the length asked for.
    received(5);
    CHECK(usj_fifo_write(out, sizeof out) == 64);
    CHECK(usj_fifo_read(in, 3) == 3 && usj_fifo_read(in, sizeof in) == 2);
    puts("test_usj_fifo: ok");
    return 0;
}
