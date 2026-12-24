// When the batch voice route stops asking Deepgram first, and when it asks again (#6077). The clock is the test's own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeepgramError } from './deepgramWav.js'
import { createDeepgramSkip, type DeepgramPlace, type DeepgramSkip } from './deepgramSkip.js'
import { logger } from '../utils/logger.js'

let now: number
let skip: DeepgramSkip
let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  now = 1_000
  skip = createDeepgramSkip('nova-2', () => now)
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  info = vi.spyOn(logger, 'info').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

/** A call that begins now and faults when the test says. */
const begin = (code: string) => {
  let fault!: () => void
  const call = expect(skip.watch('open', () => new Promise((_resolve, reject) => {
    fault = () => reject(new DeepgramError(code, 'its words'))
  }))).rejects.toMatchObject({ code })
  return async () => { fault(); await call }
}
const answers = (place: DeepgramPlace = 'open') => skip.watch(place, async () => 'words')
const faults = (code: string, place: DeepgramPlace = 'open') =>
  expect(skip.watch(place, async () => { throw new DeepgramError(code, 'its words') })).rejects.toMatchObject({ code })

describe('the skip starts', () => {
  it('after one timeout', async () => {
    expect(skip.place()).toBe('open')
    await faults('timeout')
    expect(skip.place()).toBe('skip')
    expect(warn.mock.calls).toEqual([['voice-stt deepgram skip started', { model: 'nova-2', cause: 'timeout' }]])
  })

  it.each(['network', 'key', '401', '402', '403', '429', '500', '503'])('after three %s in a row, not two', async (code) => {
    await faults(code)
    await faults(code)
    expect(skip.place()).toBe('open')
    await faults(code)
    expect(skip.place()).toBe('skip')
    expect(warn.mock.calls).toEqual([['voice-stt deepgram skip started', { model: 'nova-2', cause: code }]])
  })

  it('not when an answer comes between them', async () => {
    await faults('503')
    await faults('503')
    await answers()
    await faults('503')
    await faults('503')
    expect(skip.place()).toBe('open')
  })

  it('only when the three are within 60 s', async () => {
    await faults('503')
    now += 30_000
    await faults('503')
    now += 30_001
    await faults('503')
    expect(skip.place()).toBe('open')
    // The last two and this one are.
    await faults('503')
    expect(skip.place()).toBe('skip')
  })

  it('never for a fault that can be the clip\'s own, which resets nothing either', async () => {
    for (const code of ['400', '413', '415', 'response']) for (let i = 0; i < 4; i++) await faults(code)
    await expect(skip.watch('open', async () => { throw new Error('a bug') })).rejects.toThrow('a bug')
    expect(skip.place()).toBe('open')
    await faults('503')
    await faults('503')
    await faults('400')
    await faults('503')
    expect(skip.place()).toBe('skip')
  })
})

describe('a fault of a call that began before Deepgram last answered', () => {
  it('starts nothing: one begun while it was down, timing out after the skip ended', async () => {
    await faults('timeout')
    now += 30_000
    const late = begin('timeout')
    now += 30_000
    await answers(skip.place())
    now += 30_000
    await late()
    expect(skip.place()).toBe('open')
    expect(warn).toHaveBeenCalledOnce()
  })

  it('starts nothing: one slow clip while others are answered', async () => {
    const slow = begin('timeout')
    now += 5_000
    await answers()
    now += 15_000
    await slow()
    expect(skip.place()).toBe('open')
  })

  it('is not one of the three either', async () => {
    const late = begin('503')
    now += 1_000
    await answers()
    now += 1_000
    await faults('503')
    await faults('503')
    await late()
    expect(skip.place()).toBe('open')
    await faults('503')
    expect(skip.place()).toBe('skip')
  })

  it('counts as ever when the answer came before it began', async () => {
    await answers()
    now += 1
    const slow = begin('timeout')
    now += 20_000
    await slow()
    expect(skip.place()).toBe('skip')
  })
})

it('each model has its own: faults, answers, trial and lines', async () => {
  const other = createDeepgramSkip('nova-3', () => now)
  await faults('503')
  await faults('503')
  now += 1
  await other.watch('open', async () => 'words')
  await faults('503')
  expect([skip.place(), other.place()]).toEqual(['skip', 'open'])
  now += 60_000
  expect(other.place()).toBe('open')
  await other.watch('open', async () => 'words')
  expect([skip.place(), skip.place()]).toEqual(['trial', 'skip'])
  await expect(other.watch('open', async () => { throw new DeepgramError('timeout', 'its words') })).rejects.toThrow()
  await answers('trial')
  expect([skip.place(), other.place()]).toEqual(['open', 'skip'])
  expect(warn.mock.calls).toEqual([
    ['voice-stt deepgram skip started', { model: 'nova-2', cause: '503' }],
    ['voice-stt deepgram skip started', { model: 'nova-3', cause: 'timeout' }],
  ])
  expect(info.mock.calls).toEqual([['voice-stt deepgram skip ended', { model: 'nova-2', ms: 60_000, skipped: 2 }]])
})

describe('while skipping', () => {
  beforeEach(() => faults('timeout'))

  it('lasts 60 s, then lets one clip at a time try', () => {
    now += 59_999
    expect(skip.place()).toBe('skip')
    now += 1
    expect([skip.place(), skip.place(), skip.place()]).toEqual(['trial', 'skip', 'skip'])
  })

  it('a trial that is answered ends it, said once with its length and its clips', async () => {
    skip.place()
    now += 60_000
    expect(skip.place()).toBe('trial')
    skip.place()
    now += 2_000
    await answers('trial')
    expect([skip.place(), skip.place()]).toEqual(['open', 'open'])
    await answers()
    expect(info.mock.calls).toEqual([['voice-stt deepgram skip ended', { model: 'nova-2', ms: 62_000, skipped: 2 }]])
  })

  it('a trial that fails gives another 60 s, and says nothing', async () => {
    for (let i = 0; i < 3; i++) {
      now += 60_000
      expect(skip.place()).toBe('trial')
      await faults('402', 'trial')
      now += 59_999
      expect(skip.place()).toBe('skip')
      now += 1 - 60_000
    }
    expect(warn).toHaveBeenCalledOnce()
    expect(info).not.toHaveBeenCalled()
  })

  it('a trial with any other end frees its place for the next clip', async () => {
    now += 60_000
    expect(skip.place()).toBe('trial')
    await faults('400', 'trial')
    expect(skip.place()).toBe('trial')
    await expect(skip.watch('trial', async () => { throw new Error('a bug') })).rejects.toThrow('a bug')
    expect(skip.place()).toBe('trial')
  })

  it('any answer ends it, and a fault that is no trial\'s does not extend it or free the trial\'s place', async () => {
    now += 59_000
    await faults('timeout')
    now += 1_000
    expect(skip.place()).toBe('trial')
    await faults('timeout')
    expect(skip.place()).toBe('skip')
    await answers()
    expect(skip.place()).toBe('open')
    expect(warn).toHaveBeenCalledOnce()
  })
})
