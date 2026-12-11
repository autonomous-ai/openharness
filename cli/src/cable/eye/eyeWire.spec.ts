// The Eye's words: what the host may say to it, what it may say back, and the bounds on each (eyeWire.ts).
import { describe, expect, it } from 'vitest'

import { CABLE_MAX_PAYLOAD, CableDecoder, CableType, type CableFrame } from '../cableFrame.js'
import {
  EYE_IMAGE_MAX_BYTES,
  EYE_LISTEN_S,
  EYE_PCM_BYTES_PER_S,
  EYE_TEXT_MAX,
  EYE_WHY,
  encodeEyeMessage,
  eyeText,
  listenSeconds,
  readEyeMessage,
  type EyeHostMessage,
} from './eyeWire.js'

const ASK = '0123456789abcdef0123456789abcdef'
const SHA = 'a'.repeat(64)

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

/** The frames `bytes` holds, as a reader on the far end of the cable sees them. */
function frames(bytes: Uint8Array): CableFrame[] {
  const out: CableFrame[] = []
  new CableDecoder().feed(bytes, (frame) => out.push(frame))
  return out
}

/** Every field name any member of a union has. */
type AnyKey<T> = T extends unknown ? keyof T : never
// The compile-time half of the rule below: `tsc` fails here the day a host message is named for an allow, or grows a
// field named `allow`.
const hostSaysNoAllow: [Extract<EyeHostMessage['t'], `${string}allow${string}`>] extends [never]
  ? 'allow' extends AnyKey<EyeHostMessage> ? never : true
  : never = true

describe('the Eye\'s words', () => {
  it('the host\'s vocabulary has no allow', () => {
    expect(hostSaysNoAllow).toBe(true)
    expect(() => encodeEyeMessage({ t: 'eye.allow', ask: ASK } as never)).toThrow()
    // A field the type does not name never reaches the wire, whatever a caller casts past the compiler.
    const [frame] = frames(encodeEyeMessage({ t: 'eye.close', ask: ASK, why: 'cancelled', allow: true } as never))
    expect(JSON.parse(new TextDecoder().decode(frame.payload))).toEqual({ t: 'eye.close', ask: ASK, why: 'cancelled' })
  })

  it('writes each host message as one Json frame', () => {
    const messages: EyeHostMessage[] = [
      { t: 'welcome', proto: 1 },
      { t: 'ping' },
      { t: 'eye.ask', ask: ASK, agent: 'Builder09', engine: 'Claude Code', lab: 'Anthropic', kind: 'look' },
      { t: 'eye.ask', ask: ASK, agent: 'Builder09', engine: 'Codex', lab: 'OpenAI', kind: 'listen', secs: 5 },
      { t: 'eye.close', ask: ASK, why: 'denied' },
      { t: 'eye.queue', next: [{ agent: 'Builder01', lab: 'OpenAI' }] },
      { t: 'eye.show', agent: 'Builder09', text: 'Tests pass ✓' },
    ]
    for (const message of messages) {
      const got = frames(encodeEyeMessage(message))
      expect(got).toHaveLength(1)
      expect(got[0].type).toBe(CableType.Json)
      expect(JSON.parse(new TextDecoder().decode(got[0].payload))).toEqual(message)
    }
  })

  it('reads each Eye message with its fields in bounds', () => {
    const good = [
      { t: 'hello', product: 'eye', fw: '0.1.0', proto: 1, boot: 0 },
      { t: 'hello', product: 'eye', fw: '0.1.0', proto: 1, boot: 2 ** 32 - 1 },
      { t: 'pong' },
      { t: 'eye.answer', ask: ASK, allow: true },
      { t: 'eye.answer', ask: ASK, allow: false },
      { t: 'eye.frame.begin', ask: ASK, bytes: EYE_IMAGE_MAX_BYTES, sha256: SHA, w: 640, h: 480, mime: 'image/jpeg' },
      { t: 'eye.frame.end', ask: ASK },
      { t: 'eye.sound.begin', ask: ASK, bytes: 30 * EYE_PCM_BYTES_PER_S, sha256: SHA, rate: 16000, bits: 16, ch: 1 },
      { t: 'eye.sound.end', ask: ASK },
      { t: 'eye.fail', ask: ASK, why: 'dark' },
      { t: 'eye.fail', ask: ASK, why: 'busy' },
      { t: 'eye.state', lens: 'covered', aimed: false, on: true },
    ]
    for (const message of good) expect(readEyeMessage(json(message))).toEqual(message)
    // `caps` is the Eye's to add to; the host reads no field it does not use, and hands none on.
    expect(readEyeMessage(json({ t: 'hello', product: 'eye', fw: '1', proto: 1, boot: 7, caps: ['look'] })))
      .toEqual({ t: 'hello', product: 'eye', fw: '1', proto: 1, boot: 7 })
  })

  it('reads each Eye message only with its fields in bounds', () => {
    const frameBegin = { t: 'eye.frame.begin', ask: ASK, bytes: 1000, sha256: SHA, w: 640, h: 480, mime: 'image/jpeg' }
    const soundBegin = { t: 'eye.sound.begin', ask: ASK, bytes: 32_000, sha256: SHA, rate: 16000, bits: 16, ch: 1 }
    const hello = { t: 'hello', product: 'eye', fw: '0.1.0', proto: 1, boot: 1 }
    const bad: unknown[] = [
      { ...frameBegin, bytes: 262_145 },
      { ...frameBegin, mime: 'image/png' },
      { ...frameBegin, sha256: 'a'.repeat(63) },
      { ...frameBegin, ask: 'not-an-ask' },
      { ...frameBegin, ask: ASK.toUpperCase() },
      { ...soundBegin, rate: 44100 },
      { ...soundBegin, bits: 8 },
      { ...soundBegin, ch: 2 },
      { ...soundBegin, bytes: 30 * EYE_PCM_BYTES_PER_S + 2 },
      { t: 'eye.answer', ask: ASK, allow: 'yes' },
      { t: 'eye.fail', ask: ASK, why: 'other' },
      { t: 'eye.state', lens: 'clear', aimed: 1, on: true },
      { t: 'eye.frame.end' },
      { t: 'hello', product: 'eye', fw: '0.1.0', proto: 1 },
      { ...hello, boot: -1 },
      { ...hello, boot: 2 ** 32 },
      { ...hello, boot: 1.5 },
      { ...hello, fw: 'x'.repeat(33) },
      { t: 'eye.allow', ask: ASK },
      [hello],
      'hello',
      null,
    ]
    for (const message of bad) expect(readEyeMessage(json(message)), JSON.stringify(message)).toBeNull()
    expect(readEyeMessage(new TextEncoder().encode('{"t":"pong"'))).toBeNull()
    expect(readEyeMessage(new Uint8Array([0x7b, 0xff, 0x7d]))).toBeNull()
    const padded = json({ t: 'pong', pad: ' '.repeat(CABLE_MAX_PAYLOAD) })
    expect(padded.length).toBeGreaterThan(CABLE_MAX_PAYLOAD)
    expect(readEyeMessage(padded)).toBeNull()
  })

  it('eyeText keeps the Eye\'s characters and turns any other into one ?', () => {
    const printable = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).join('')
    expect(eyeText(printable.slice(0, EYE_TEXT_MAX))).toBe(printable.slice(0, EYE_TEXT_MAX))
    expect(eyeText('Done ✓ failed ✗')).toBe('Done ✓ failed ✗')
    expect(eyeText('x'.repeat(61))).toBe('x'.repeat(60))
    expect(eyeText('✓'.repeat(61))).toBe('✓'.repeat(60))
    expect(eyeText('café 😀 a\nb\tc\u0007')).toBe('caf? ? a?b?c?')
    expect(eyeText('\ud83d')).toBe('?')
    expect(eyeText('')).toBeNull()
    for (const text of ['x'.repeat(61), 'café 😀\n', '😀'.repeat(70), printable]) {
      expect(eyeText(eyeText(text)!)).toBe(eyeText(text))
    }
  })

  it('listenSeconds takes 1 to 30, with or without an s', () => {
    expect(EYE_LISTEN_S).toEqual({ min: 1, max: 30 })
    expect(['1', '30', '5s'].map(listenSeconds)).toEqual([1, 30, 5])
    for (const word of ['0', '31', '5.5', '5 s', 'abc', '', '05', '-5', '1e1', ' 5']) {
      expect(listenSeconds(word), word).toBeNull()
    }
  })

  it('says every why in a few words', () => {
    for (const why of Object.values(EYE_WHY)) {
      expect(why.length).toBeGreaterThan(0)
      expect(why.length).toBeLessThanOrEqual(60)
    }
    for (const why of ['dark', 'empty', 'blurry', 'covered', 'off', 'busy'] as const) expect(EYE_WHY[why]).toBeTruthy()
  })
})
