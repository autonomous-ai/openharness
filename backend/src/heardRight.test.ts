import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { compared, inAnOffice, measure, samplesOf } from './heardRight.js'
import { checkedTerms } from './lib/voiceTerms.js'

let folder: string
let deepgram: WebSocketServer
let url: string
/** What each stream brought: its terms, and its sound. */
let streams: Array<{ terms: string[]; pcm: Buffer }>
/** What is heard, without the terms and with them. */
let answers: Record<'without' | 'with', Array<[word: string, confidence: number]>>

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'heard-right-'))
  streams = []
  deepgram = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => deepgram.once('listening', resolve))
  url = `ws://127.0.0.1:${(deepgram.address() as AddressInfo).port}/v1/listen`
  deepgram.on('connection', (ws) => {
    const stream = { terms: [] as string[], pcm: Buffer.alloc(0) }
    streams.push(stream)
    ws.on('message', (data: Buffer, binary) => {
      if (binary) { stream.pcm = Buffer.concat([stream.pcm, data]); return }
      const frame = JSON.parse(data.toString()) as { type: string; keyterms?: string[] }
      if (frame.type === 'Configure') { stream.terms = frame.keyterms!; ws.send(JSON.stringify({ type: 'ConfigureSuccess' })) }
      if (frame.type !== 'Finalize') return
      const words = answers[stream.terms.length > 0 ? 'with' : 'without'].map(([punctuated_word, confidence]) => ({ punctuated_word, word: punctuated_word, confidence }))
      ws.send(JSON.stringify({ type: 'Results', start: 0, duration: stream.pcm.length / 32_000, is_final: true, from_finalize: true,
        channel: { alternatives: [{ transcript: words.map(({ punctuated_word: word }) => word).join(' '), words }] } }))
    })
  })
})
afterEach(async () => {
  for (const ws of deepgram.clients) ws.terminate()
  await new Promise<void>((resolve) => deepgram.close(() => resolve()))
  rmSync(folder, { recursive: true, force: true })
})

/** A WAV as ffmpeg writes one, with a chunk of its own before the sound. */
function wav(samples: Int16Array, rate = 16_000): Buffer {
  const list = Buffer.from('LIST\x04\x00\x00\x00INFO', 'latin1'), head = Buffer.alloc(36), data = Buffer.alloc(8)
  head.write('RIFF', 0); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34)
  data.write('data', 0); data.writeUInt32LE(samples.length * 2, 4)
  return Buffer.concat([head, list, data, Buffer.from(samples.buffer)])
}
const tone = (ms: number, hz = 200): Int16Array => Int16Array.from({ length: ms * 16 }, (_, i) => Math.round(8_000 * Math.sin(2 * Math.PI * hz * i / 16_000)))
const level = (samples: Int16Array): number => Math.sqrt(samples.reduce((sum, one) => sum + one * one, 0) / samples.length)

describe('heard right', () => {
  it('hears the same sound twice, without the words and with them, and says what each made wrong and doubted', async () => {
    answers = { without: [['Trouble', 0.4], ['label', 0.9], ['on', 0.9], ['clock.', 0.5]], with: [['Keep', 0.9], ['the', 0.9], ['label', 0.6], ['on', 0.9], ['the', 0.9], ['clock', 0.9], ['face.', 0.9]] }
    writeFileSync(join(folder, 'sentences.txt'), 'Keep the label on the clock face.\n')
    writeFileSync(join(folder, 'terms.txt'), 'clock face\nKeep the label\nKettle\n')
    writeFileSync(join(folder, '01-anna.wav'), wav(tone(200)))
    writeFileSync(join(folder, '1-bert.wav'), wav(tone(200, 300)))
    writeFileSync(join(folder, 'loud.wav'), wav(tone(200), 44_100))
    const lines: string[] = []
    expect(await measure(folder, { apiKey: 'key', lang: 'en', snr: 10, url, chunkMs: 0 }, (line) => lines.push(line))).toBe(true)
    expect(streams).toHaveLength(4)
    expect(streams.filter(({ terms }) => terms.length > 0).map(({ terms }) => terms)).toEqual([['clock face', 'Keep the label', 'Kettle'], ['clock face', 'Keep the label', 'Kettle']])
    // Each sound went out once without them and once with them.
    expect(new Set(streams.map(({ pcm }) => pcm.toString('base64'))).size).toBe(2)
    expect(lines).toEqual([
      'loud.wav is no 16 kHz mono WAV of 16 bits: left out.',
      '',
      '01-anna.wav',
      '  said     Keep the label on the clock face.',
      '  without  Trouble label on clock.  · doubts Trouble, clock',
      '  with     Keep the label on the clock face.  · doubts label',
      '',
      '1-bert.wav',
      '  said     Keep the label on the clock face.',
      '  without  Trouble label on clock.  · doubts Trouble, clock',
      '  with     Keep the label on the clock face.  · doubts label',
      '',
      '2 recordings, en, an office 10 dB under the voice, 3 terms',
      '         words wrong   terms missed   terms nobody said   of the wrong ones, doubted   of the right ones, doubted',
      'without  8 of 14       4 of 4         0                   2 of 2                       2 of 6',
      'with     0 of 14       0 of 4         0                   0 of 0                       2 of 14',
    ])
  })

  it('says so of a stream that failed, and that nothing was measured when all did', async () => {
    writeFileSync(join(folder, 'a.wav'), wav(tone(100)))
    const lines: string[] = []
    await new Promise<void>((resolve) => deepgram.close(() => resolve()))
    expect(await measure(folder, { apiKey: 'key', lang: 'en', snr: 10, url, chunkMs: 0 }, (line) => lines.push(line))).toBe(false)
    expect(lines.filter((line) => line.startsWith('  with'))).toEqual([expect.stringMatching(/^ {2}without {2}not heard: \S+/), expect.stringMatching(/^ {2}with {5}not heard: \S+/)])
    expect(lines.join('\n')).not.toContain('key ')
  })

  it('counts the words said that came out otherwise, or not at all, and one that nobody said', () => {
    expect(compared('Keep the label on.', 'keep THE Label, on')).toEqual({ words: 4, errors: 0, wrong: [], heard: ['keep', 'the', 'label', 'on'] })
    expect(compared('Tell desk plants to wait', 'Tell desk plans wait now')).toEqual({ words: 5, errors: 3, wrong: [2, 4], heard: ['tell', 'desk', 'plans', 'wait', 'now'] })
    expect(compared('Giữ nhãn', '')).toEqual({ words: 2, errors: 2, wrong: [], heard: [] })
  })

  it('puts an office as far under the voice as it is told, the same one each time', () => {
    const speech = tone(1_000), others = [tone(700, 500), tone(400, 900)]
    const noisy = inAnOffice(speech, others, 10, 7)
    expect(inAnOffice(speech, others, 10, 7)).toEqual(noisy)
    expect(inAnOffice(speech, others, 10, 8)).not.toEqual(noisy)
    expect(20 * Math.log10(level(speech) / level(noisy.map((one, i) => one - speech[i]!)))).toBeCloseTo(10, 0)
  })

  it('reads the sound behind other chunks, and none of another kind', () => {
    expect(samplesOf(wav(tone(10)))).toEqual(tone(10))
    expect(samplesOf(wav(tone(10), 8_000))).toBeUndefined()
    expect(samplesOf(Buffer.from('no sound'))).toBeUndefined()
  })

  it('has thirty sentences of its own, and terms that the server takes, each as it stands', () => {
    const own = (name: string) => readFileSync(new URL(`./heardRight/${name}.txt`, import.meta.url), 'utf8').trim().split('\n')
    expect(own('sentences')).toHaveLength(30)
    expect(checkedTerms(own('terms'))).toEqual(own('terms'))
  })
})
