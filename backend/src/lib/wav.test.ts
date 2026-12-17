import { describe, expect, it } from 'vitest'
import { wavPcm } from './wav.js'
import { wavFile } from './wav.test-support.js'

/** A whole chunk: its 4-letter id, its size, its bytes, and a pad byte when the size is odd. */
function chunk(id: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(id, 0, 'ascii')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)])
}

// #5574: Parakeet takes raw samples and their rate, so the backend must find them in a WAV it did not write.
describe('wavPcm', () => {
  it('the rate and samples of a 44-byte header', () => {
    const file = wavFile({ rate: 22_050 })
    expect(wavPcm(file)).toEqual({ sampleRate: 22_050, pcm: file.subarray(44) })
  })

  it('finds the samples past another chunk', () => {
    // macOS's `say` and afconvert write a FLLR chunk before the samples.
    const fllr = wavFile({ before: chunk('FLLR', Buffer.from([9, 9, 9, 9])) })
    expect(wavPcm(fllr)?.pcm).toEqual(fllr.subarray(44 + 12))
    // A chunk of odd size is followed by one pad byte the walk must step over.
    const odd = wavFile({ before: chunk('LIST', Buffer.from([7, 7, 7])) })
    expect(wavPcm(odd)?.pcm).toEqual(odd.subarray(44 + 12))
    // A data chunk that claims more than arrived (a streamed header) is cut at the end of the file.
    const streamed = wavFile()
    streamed.writeUInt32LE(0xffff_ffff, 40)
    expect(wavPcm(streamed)?.pcm).toEqual(streamed.subarray(44))
  })

  it('refuses what LINEAR_PCM mono cannot carry', () => {
    expect(wavPcm(wavFile({ channels: 2 }))).toBeNull()
    expect(wavPcm(wavFile({ bits: 8 }))).toBeNull()
    const noData = wavFile()
    noData.write('junk', 36, 'ascii')
    expect(wavPcm(noData)).toBeNull()
    expect(wavPcm(Buffer.from('not a wav, only text long enough to pass for a header'))).toBeNull()
  })
})
