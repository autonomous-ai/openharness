#include "audio/max_beep.h"

#include "audio/beep_tone.h"

size_t max_beep_play(const max_beep_io_t *io, int16_t block[MAX_BEEP_BLOCK])
{
    // A recording comes first: the chip is never opened for a chime it would have to give back at once.
    if (io->mic_wants(io->ctx) || !io->open(io->ctx)) return 0;
    const size_t total = beep_tone_samples();
    size_t offset = 0;
    while (offset < total) {
        if (io->mic_wants(io->ctx)) break;   // the recorder claimed the chip: let go within one block
        size_t count = total - offset;
        if (count > MAX_BEEP_BLOCK) count = MAX_BEEP_BLOCK;
        beep_tone_render(block, offset, count);
        if (!io->write(io->ctx, block, count)) break;
        offset += count;
    }
    io->close(io->ctx);
    return offset;
}
