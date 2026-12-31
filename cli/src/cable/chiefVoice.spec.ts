import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceFailed } from '../chief/voiceFailed.js'
import type { VoiceAccess } from '../chief/types.js'
import { VoiceWatch } from './chiefVoice.js'

/** What the service does with each request, the last one from then on: its sound, some of it and then an error, or an error at once;
 *  no service at all. */
let does: Array<'sound' | Error | ['sound', Error] | null>
let untils: Array<number | undefined>
let asked: string[]
let changes: boolean[]
let logs: string[]
let isWanted: boolean
const PLAIN = 'Okay.', SHOP = 'The shop is open.'
const refused = new VoiceFailed('sign in', 'HTTP_401'), away = new VoiceFailed('the voice cannot be reached', 'UNREACHABLE')
const watch = () => new VoiceWatch({
  voice: async (): Promise<VoiceAccess | null> => does[0] === null ? null : { async *speak(text, _signal, its) {
    asked.push(its ? `${its}: ${text}` : text)
    const what = does.length > 1 ? does.shift()! : does[0]!
    if (what instanceof Error) throw what
    yield Buffer.alloc(320)
    if (what !== 'sound') throw what[1]
  } },
  changed: (isOut, until) => { changes.push(isOut); untils.push(until) }, wanted: () => isWanted, log: (line) => logs.push(line),
})
/** How many pieces of sound came of it. */
const say = async (one: VoiceWatch, text = SHOP, signal = new AbortController().signal): Promise<number> => {
  let pieces = 0
  for await (const _ of (await one.access())?.speak(text, signal) ?? []) pieces++
  return pieces
}

beforeEach(() => { vi.useFakeTimers(); does = ['sound']; asked = []; changes = []; untils = []; logs = []; isWanted = true })
afterEach(() => { vi.useRealTimers() })

describe('whether Chief has a voice', () => {
  it('the way to it is opened as it was asked for last, and whether there is one is not looked into', async () => {
    const opens = vi.fn(async () => {}), voice = vi.fn(async (): Promise<VoiceAccess | null> => ({ opens, async *speak() { throw refused } }))
    const one = new VoiceWatch({ voice, changed: (isOut) => { changes.push(isOut) }, wanted: () => true, log: () => {} })
    await one.opens()
    expect([voice.mock.calls.length, changes]).toEqual([0, []])
    await one.access()
    // No sign-in for a moment: at a pause of theirs that would have ended the talk.
    voice.mockResolvedValue(null)
    await one.opens()
    expect([opens.mock.calls.length, voice.mock.calls.length, changes]).toEqual([1, 1, []])
    await one.access()
    await one.opens()
    expect([opens.mock.calls.length, changes]).toEqual([1, [true]])
  })

  it('an agent says it in its own, also as it is said once more; the plain word is Chief\'s', async () => {
    does = [away, 'sound']
    for await (const _ of (await watch().access())!.speak(SHOP, new AbortController().signal, 'an agent\'s')) { /* It speaks. */ }
    expect(asked).toEqual([`an agent's: ${SHOP}`, PLAIN, `an agent's: ${SHOP}`])
    expect(changes).toEqual([])
  })

  // Behind the sign-in a key that the relay refuses is the server's 502: no code tells it from a bad moment.
  it.each<[string, Error]>([['is refused', refused], ['is refused behind the sign-in', new VoiceFailed('the voice did not answer', 'HTTP_502')], ['cannot be reached', away]])(
    'it is out within the one clip that %s: one plain word is asked at once, and fails too', async (_name, what) => {
      does = [what]
      let wasOut: boolean[] | undefined
      expect(await say(watch()).catch((error: unknown) => { wasOut = [...changes]; return error })).toBe(what)
      // By the time the clip is given up, so that the light still thinks as it says why.
      expect(wasOut).toEqual([true])
      expect(asked).toEqual([SHOP, PLAIN])
      expect(logs).toEqual([`[chief] voice out · VoiceFailed ${(what as VoiceFailed).code}`])
    })

  // On 2026-12-31 the day's voice was used up at 17:34, and the service was asked for a word every half minute from then on.
  it('used up for the day it is out at once, until then, and is asked for nothing by itself', async () => {
    const until = Date.now() + 5 * 3_600_000, used = new VoiceFailed('the server answered HTTP_429', 'HTTP_429', until), one = watch()
    does = [used]
    await expect(say(one)).rejects.toBe(used)
    expect([asked, changes, untils]).toEqual([[SHOP], [true], [until]])
    await vi.advanceTimersByTimeAsync(4 * 3_600_000)
    await expect(say(one)).rejects.toMatchObject({ code: 'USED_UP', until })
    expect([asked, changes]).toEqual([[SHOP], [true]])
    does = ['sound']
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect([asked, changes]).toEqual([[SHOP, SHOP], [true, false]])
    expect(await say(one)).toBe(1)
    // Any other fault is tried by the one word again.
    asked = []; does = [away, 'sound']
    await say(one)
    expect(asked).toEqual([SHOP, PLAIN, SHOP])
  })
  it('but at a touch, once a minute at most: the day may be made longer meanwhile, and it is back at once', async () => {
    const until = Date.now() + 5 * 3_600_000, one = watch()
    does = [new VoiceFailed('the server answered HTTP_429', 'HTTP_429', until)]
    await say(one).catch(() => {})
    asked = []
    for (let second = 0; second < 90; second += 10) { await one.look(); await vi.advanceTimersByTimeAsync(10_000) }
    // By what was refused: one word may fit still where no sentence does.
    expect([asked, changes.at(-1)]).toEqual([[SHOP, SHOP], true])
    does = ['sound']
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked).toHaveLength(2)
    await one.look()
    expect([asked.length, changes.at(-1)]).toEqual([3, false])
    expect(await say(one)).toBe(1)
    asked = []
    await vi.advanceTimersByTimeAsync(6 * 3_600_000)
    expect(asked).toEqual([])
  })
  it('and where it is used up still, it is asked once more and no more until the next hour that is told', async () => {
    const one = watch(), used = (hours: number) => new VoiceFailed('the server answered HTTP_429', 'HTTP_429', Date.now() + hours * 3_600_000)
    does = [used(1), used(3), 'sound']
    await say(one).catch(() => {})
    await vi.advanceTimersByTimeAsync(2.9 * 3_600_000)
    expect([asked, changes]).toEqual([[SHOP, SHOP], [true, true]])
    await vi.advanceTimersByTimeAsync(0.2 * 3_600_000)
    expect(changes).toEqual([true, true, false])
  })
  it('a voice that is away, and is found used up as it is tried again, waits for that hour as well', async () => {
    const one = watch(), until = Date.now() + 3_600_000
    does = [away, away, new VoiceFailed('the server answered HTTP_429', 'HTTP_429', until)]
    await say(one).catch(() => {})
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(asked).toEqual([SHOP, PLAIN, PLAIN])
    // And why is told, for whoever touches it.
    expect([changes, untils]).toEqual([[true, true], [undefined, until]])
  })
  it('a touch that does not reach it says nothing of the day: it is used up still, and tried by the same words', async () => {
    const one = watch(), until = Date.now() + 5 * 3_600_000, used = new VoiceFailed('the server answered HTTP_429', 'HTTP_429', until)
    does = [used, away, used]
    await say(one).catch(() => {})
    await one.look()
    await vi.advanceTimersByTimeAsync(3_600_000)
    await one.look()
    expect([asked, changes, untils]).toEqual([[SHOP, SHOP, SHOP], [true], [until]])
  })
  it('away at the hour it was to be new, that hour is not told any more', async () => {
    const one = watch(), until = Date.now() + 3_600_000
    does = [new VoiceFailed('the server answered HTTP_429', 'HTTP_429', until), away]
    await say(one).catch(() => {})
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect([changes, untils]).toEqual([[true, true], [until, undefined]])
    // And it is tried as often as any that is away.
    expect(asked).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toHaveLength(3)
  })
  it('found used up by a sentence while it is away, it waits for that hour, and is tried then', async () => {
    const one = watch(), until = Date.now() + 3_600_000
    does = [away, away, new VoiceFailed('the server answered HTTP_429', 'HTTP_429', until), 'sound']
    await say(one).catch(() => {})
    await say(one).catch(() => {})
    expect([asked, untils]).toEqual([[SHOP, PLAIN, SHOP], [undefined, until]])
    await vi.advanceTimersByTimeAsync(3_600_000 - 1_000)
    expect(asked).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(2_000)
    expect([asked.length, changes.at(-1)]).toEqual([4, false])
  })

  it('it is out where this computer has none', async () => {
    does = [null]
    await say(watch())
    expect([changes, logs]).toEqual([[true], ['[chief] voice out · none on this computer']])
  })

  it('a clip that failed is said once more where one plain word is spoken: it was that moment', async () => {
    does = [away, 'sound']
    expect(await say(watch())).toBe(1)
    expect(asked).toEqual([SHOP, PLAIN, SHOP])
    expect([changes, logs]).toEqual([[], []])
  })

  it('or it is that text, which some filter refuses: that one is not said, and Chief is there', async () => {
    const filtered = new VoiceFailed('sign in', 'HTTP_403'), one = watch()
    does = [filtered, 'sound', filtered, 'sound']
    await expect(say(one)).rejects.toBe(filtered)
    expect(asked).toEqual([SHOP, PLAIN, SHOP])
    expect(await say(one, 'Two things wait.')).toBe(1)
    expect(changes).toEqual([])
  })

  it('one that breaks off in the middle is not said again; whether it is out is looked into meanwhile', async () => {
    const one = watch()
    does = [['sound', away], 'sound']
    await expect(say(one)).rejects.toBe(away)
    await vi.advanceTimersByTimeAsync(0)
    expect([asked, changes]).toEqual([[SHOP, PLAIN], []])
    does = [['sound', away], away]
    await expect(say(one)).rejects.toBe(away)
    await vi.waitFor(() => expect(changes).toEqual([true]))
  })

  it('one that they cut off says nothing of it; one that stopped by itself does', async () => {
    const cut = new AbortController(), stalled = new AbortController()
    cut.abort()
    stalled.abort(new Error('the voice stopped'))
    does = [away]
    await say(watch(), SHOP, cut.signal).catch(() => {})
    expect([asked, changes]).toEqual([[SHOP], []])
    await say(watch(), SHOP, stalled.signal).catch(() => {})
    expect(changes).toEqual([true])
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

// On 2026-12-31 one clip of 59 had its first sound after 3.2 s, the others within 0.8 s.
describe('a voice that is slow to its first sound', () => {
  /** Each asking: after how long its first sound is there, or it fails. */
  let ways: Array<{ after: number; fails?: Error; isEmpty?: true }>
  let stopped: number[]
  let said: string[]
  const slow = () => new VoiceWatch({
    voice: async (): Promise<VoiceAccess | null> => ({ async *speak(text, signal, its) {
      const n = said.push(its ? `${its}: ${text}` : text), { after, fails, isEmpty } = ways[n - 1]!
      signal.addEventListener('abort', () => stopped.push(n))
      await new Promise<void>((done, fail) => {
        setTimeout(done, after)
        signal.addEventListener('abort', () => fail(signal.reason as Error))
      })
      if (fails) throw fails
      if (isEmpty) return
      yield Buffer.of(n, 0)
      yield Buffer.of(n, 1)
    } }),
    changed: (isOut) => { changes.push(isOut) }, wanted: () => true, log: (line) => logs.push(line),
  })
  /** The pieces that came, and after how long the first. */
  const heard = async (signal = new AbortController().signal, its?: string): Promise<{ pieces: number[][]; ms?: number }> => {
    const from = Date.now(), pieces: number[][] = []
    let ms: number | undefined
    for await (const piece of (await slow().access())!.speak(SHOP, signal, its)) {
      ms ??= Date.now() - from
      pieces.push([...piece])
    }
    return { pieces, ms }
  }
  beforeEach(() => { ways = []; stopped = []; said = [] })

  it('is asked a second time after 1 s, and the sooner one is heard, whole and alone', async () => {
    ways = [{ after: 3_200 }, { after: 250 }]
    const all = heard(undefined, 'an agent\'s')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await all).toEqual({ pieces: [[2, 0], [2, 1]], ms: 1_250 })
    expect(said).toEqual([`an agent's: ${SHOP}`, `an agent's: ${SHOP}`])
    expect(stopped[0]).toBe(1)
    expect([changes, logs]).toEqual([[], ['[chief] voice slow to its first sound · asked again · the second was sooner']])
  })

  it('the first is heard where that comes sooner after all', async () => {
    ways = [{ after: 1_200 }, { after: 900 }]
    const all = heard()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await all).toEqual({ pieces: [[1, 0], [1, 1]], ms: 1_200 })
    expect(stopped[0]).toBe(2)
    expect(logs).toEqual(['[chief] voice slow to its first sound · asked again · the first was sooner'])
  })

  it('one that comes in time is asked for once', async () => {
    ways = [{ after: 900 }]
    const all = heard()
    await vi.advanceTimersByTimeAsync(4_000)
    expect((await all).pieces).toHaveLength(2)
    expect([said.length, logs]).toEqual([1, []])
  })

  it.each([
    ['the second', [{ after: 1_500 }, { after: 100, fails: new VoiceFailed('it is speaking', 'SPEECH_BUSY') }], 1],
    ['the first', [{ after: 1_500, fails: away }, { after: 800 }], 2],
  ])('%s fails: the other is waited for, and the voice is not out', async (_name, both, n) => {
    ways = both
    const all = heard()
    await vi.advanceTimersByTimeAsync(4_000)
    expect((await all).pieces).toEqual([[n, 0], [n, 1]])
    expect([said.length, changes]).toEqual([2, []])
  })

  it('one that ends without a sound is not the sooner one', async () => {
    ways = [{ after: 1_500 }, { after: 100, isEmpty: true }]
    const all = heard()
    await vi.advanceTimersByTimeAsync(4_000)
    expect((await all).pieces).toEqual([[1, 0], [1, 1]])
  })

  // The service speaks four at once for one person, and refuses the fifth.
  it('is asked once each where two are asked for at a time: they would take the room of what comes next', async () => {
    ways = [{ after: 2_500 }, { after: 2_500 }]
    const voice = (await slow().access())!
    const all = Promise.all([SHOP, 'Docs is done.'].map(async (text) => {
      let pieces = 0
      for await (const _ of voice.speak(text, new AbortController().signal)) pieces++
      return pieces
    }))
    await vi.advanceTimersByTimeAsync(4_000)
    expect([await all, said.length]).toEqual([[2, 2], 2])
  })

  it('both fail: it is as one that failed', async () => {
    ways = [{ after: 1_500, fails: away }, { after: 100, fails: away }, { after: 0, fails: away }, { after: 0, fails: away }]
    const all = heard().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await all).toBe(away)
    expect(changes[0]).toBe(true)
  })

  it('they cut Chief off: both are stopped, and nothing is asked for after that', async () => {
    ways = [{ after: 3_000 }, { after: 3_000 }]
    const cut = new AbortController(), all = heard(cut.signal).catch((error: Error) => error.name)
    await vi.advanceTimersByTimeAsync(1_500)
    cut.abort()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await all).toBe('AbortError')
    expect([said.length, new Set(stopped), changes]).toEqual([2, new Set([1, 2]), []])
  })
})
