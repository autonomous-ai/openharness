import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceFailed } from '../chief/model.js'
import type { VoiceAccess } from '../chief/types.js'
import { VoiceWatch } from './chiefVoice.js'

/** What the service does with each request: its sound, or the error it fails with; no service at all. */
let does: Array<'sound' | Error | null>
let asked: string[]
let changes: boolean[]
let logs: string[]
let isWanted: boolean
const refused = new VoiceFailed('sign in', 'HTTP_401'), away = new VoiceFailed('the voice cannot be reached', 'UNREACHABLE')
const watch = () => new VoiceWatch({
  voice: async (): Promise<VoiceAccess | null> => does[0] === null ? (asked.push('none'), does.length > 1 && does.shift(), null) : { async *speak(text) {
    asked.push(text)
    const what = does.length > 1 ? does.shift()! : does[0]!
    if (what !== 'sound') throw what
    yield Buffer.alloc(320)
  } },
  changed: (isOut) => changes.push(isOut), wanted: () => isWanted, log: (line) => logs.push(line),
})
const say = async (one: VoiceWatch, text = 'The shop is open.', signal = new AbortController().signal): Promise<void> => {
  for await (const _ of (await one.access())?.speak(text, signal) ?? []) { /* its sound */ }
}

beforeEach(() => { vi.useFakeTimers(); does = ['sound']; asked = []; changes = []; logs = []; isWanted = true })
afterEach(() => { vi.useRealTimers() })

describe('whether Chief has a voice', () => {
  it.each<[string, Error | null]>([['refused', refused], ['refused another way', new VoiceFailed('sign in', 'HTTP_403')], ['none on this computer', null]])('it is out at once where it is %s', async (_name, what) => {
    does = [what]
    await say(watch()).catch(() => {})
    expect(changes).toEqual([true])
    expect(logs).toEqual([expect.stringMatching(/^\[chief\] voice out · (?:VoiceFailed HTTP_40[13]|none on this computer)$/)])
  })

  it('it is out when it failed twice running, not when a clip was cut off or one worked between', async () => {
    const one = watch(), cut = new AbortController()
    cut.abort()
    does = [away, 'sound', away, away]
    await say(one, 'a', cut.signal).catch(() => {})
    does = [away, 'sound', away, away]
    for (const text of ['b', 'c', 'd']) await say(one, text).catch(() => {})
    expect(changes).toEqual([])
    await say(one, 'e').catch(() => {})
    expect(changes).toEqual([true])
    // One that stops in the middle of a sentence is no cut of theirs.
    const stalled = new AbortController(), two = watch()
    stalled.abort(new Error('the voice stopped'))
    does = [away]
    await say(two, 'f', stalled.signal).catch(() => {})
    await say(two, 'g', stalled.signal).catch(() => {})
    expect(changes).toEqual([true, true])
  })

  it('it is tried again after 5, 10, 20 and then every 30 seconds, and is back once it speaks', async () => {
    const one = watch()
    does = [refused]
    await say(one).catch(() => {})
    asked = []
    const at: number[] = []
    for (let second = 1; second <= 100; second++) {
      await vi.advanceTimersByTimeAsync(1_000)
      if (asked.length > at.length) at.push(second)
    }
    expect(at).toEqual([5, 15, 35, 65, 95])
    expect(changes).toEqual([true])
    does = ['sound']
    await vi.advanceTimersByTimeAsync(30_000)
    expect(changes).toEqual([true, false])
    expect(logs).toEqual([expect.stringContaining('voice out · VoiceFailed HTTP_401'), expect.stringMatching(/^\[chief\] voice back · out for \d+s$/)])
    asked = []
    await vi.advanceTimersByTimeAsync(120_000)
    expect(asked).toEqual([])
    // And out once more by its own reasons.
    does = [refused]
    await say(one).catch(() => {})
    expect(changes).toEqual([true, false, true])
  })

  it('it is tried at once when they touch the Pro, one try at a time', async () => {
    const one = watch()
    does = [refused]
    await say(one).catch(() => {})
    asked = []
    let looked = 0
    for (const _ of [1, 2]) void one.look().then(() => { looked++ })
    expect(looked).toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    expect([asked.length, looked]).toEqual([1, 2])
    does = ['sound']
    void one.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([true, false])
    // Nothing to look for while it is there.
    asked = []
    void one.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toEqual([])
  })

  it('it is not tried while no Pro is there, and again as one comes', async () => {
    const one = watch()
    does = [refused]
    await say(one).catch(() => {})
    asked = []
    isWanted = false
    await vi.advanceTimersByTimeAsync(300_000)
    expect(asked).toEqual([])
    isWanted = true
    does = ['sound']
    void one.look()
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([true, false])
  })

  it('it is asked no more once the devices stop', async () => {
    const one = watch()
    does = [refused]
    await say(one).catch(() => {})
    asked = []
    one.stop()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(asked).toEqual([])
  })
})
