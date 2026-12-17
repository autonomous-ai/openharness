// A PCM WAV built byte by byte, for the tests of what the backend reads out of one (wav.ts, fallbackStt.ts).

/**
 * A PCM WAV of `seconds` of varied, non-zero samples (defaults: 0.5 s, 16 kHz, mono, 16-bit), so a test that
 * compares the samples sent cannot pass on zeros or on the header's bytes. `before` is a whole chunk, header
 * included, placed between `fmt ` and `data`, as macOS tools write a `FLLR` chunk there.
 */
export function wavFile(o: { seconds?: number; rate?: number; channels?: number; bits?: number; before?: Buffer } = {}): Buffer {
  const { seconds = 0.5, rate = 16_000, channels = 1, bits = 16, before = Buffer.alloc(0) } = o
  const blockAlign = channels * (bits / 8)
  const data = Buffer.alloc(Math.round(seconds * rate) * blockAlign)
  for (let i = 0; i < data.length; i++) data[i] = ((i * 37) % 251) + 1
  const head = Buffer.alloc(36)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(4 + 24 + before.length + 8 + data.length, 4)
  head.write('WAVE', 8, 'ascii')
  head.write('fmt ', 12, 'ascii')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(channels, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * blockAlign, 28)
  head.writeUInt16LE(blockAlign, 32)
  head.writeUInt16LE(bits, 34)
  const dataHead = Buffer.alloc(8)
  dataHead.write('data', 0, 'ascii')
  dataHead.writeUInt32LE(data.length, 4)
  return Buffer.concat([head, before, dataHead, data])
}
