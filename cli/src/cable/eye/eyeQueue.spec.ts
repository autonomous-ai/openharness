import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEyeQueue, type EyeAsker, type EyeCaller, type EyeQueue, type EyeTicket } from './eyeQueue.js'
import { EYE_ID, EYE_IMAGE_MAX_BYTES, EYE_WHY, type EyeAskLine, type EyeDone, type EyeFailWhy, type EyeHostMessage,
  type EyeKind, type EyeMessage } from './eyeWire.js'

// The nth ask id of a test is n in hex, so a test can name the id of an ask that is still waiting: the Eye never sees
// it, and nothing else would tell it.
const ids = vi.hoisted(() => ({ next: 0 }))
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>()
  // Only an ask id's 16 bytes: lib/log.ts draws its own key at import.
  const randomBytes = (size: number): Buffer => {
    if (size !== 16) return real.randomBytes(size)
    const bytes = Buffer.alloc(size)
    bytes.writeUInt32BE(++ids.next, size - 4)
    return bytes
  }
  return { ...real, randomBytes, default: { ...real, randomBytes } }
})
const askId = (n: number): string => n.toString(16).padStart(32, '0')

const MINUTE = 60_000
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
const OTHER = Buffer.from('not the photo')
const PCM_1S = Buffer.alloc(32_000, 7)
const PCM_5S = Buffer.alloc(5 * 32_000, 9)
// frame says noPhoto or noSound, by the ask's kind.
const MOCKUP_WORDS: Record<Exclude<EyeFailWhy, 'busy' | 'frame'>, string> = {
  dark: 'Too dark. Turn on the bench light.',
  empty: 'Nothing in view. Ask a person to aim the Eye.',
  blurry: 'Blurry. Move the Eye closer.',
  covered: 'Lens covered. Ask a person to uncover it.',
  off: 'The Eye is off. Ask a person to turn it on.',
}

interface Caller extends EyeCaller { lines: EyeAskLine[]; dones: EyeDone[] }
function caller(): Caller {
  const lines: EyeAskLine[] = []
  const dones: EyeDone[] = []
  return { lines, dones, line: (line) => void lines.push(line), done: (done) => void dones.push(done) }
}

let queue: EyeQueue
let sent: EyeHostMessage[]
let logs: string[]
let writes: number
let written: string[]
let removed: string[]
let changes: number

function make(): EyeQueue {
  queue = createEyeQueue({
    send: (message) => void sent.push(message),
    // As the real files do: nothing is written when the sha256 does not match.
    files: {
      write(kind, bytes, sha256) {
        writes++
        if (sha(bytes) !== sha256) return null
        const path = `/data/eye/${askId(written.length + 100)}/${kind === 'look' ? 'look.jpg' : 'listen.wav'}`
        written.push(path)
        return path
      },
      remove: (path) => void removed.push(path),
    },
    log: (line) => void logs.push(line),
    changed: () => void changes++,
  })
  return queue
}

const state = (on: boolean): EyeMessage => ({ t: 'eye.state', lens: 'clear', aimed: true, on })

/** An Eye that greeted and said it is on. */
function ready(): EyeQueue {
  make()
  queue.up(true)
  queue.heard(state(true))
  return queue
}

const asker = (n: number): EyeAsker => ({ agentId: `agent-${n}`, agent: `Builder${n}`, engine: 'Claude Code', lab: 'Anthropic' })

function ask(n: number, request: { kind: EyeKind; secs?: number } = { kind: 'look' }): { c: Caller; ticket: EyeTicket | null } {
  const c = caller()
  return { c, ticket: queue.ask(asker(n), request, c) }
}

const looks = () => sent.filter((message) => message.t === 'eye.look')
const lastLook = (): string => (looks().at(-1) as { ask: string }).ask
const outcomes = () => queue.activity().map((entry) => entry.outcome)
const fail = (id: string, why: EyeFailWhy) => queue.heard({ t: 'eye.fail', ask: id, why })

function frame(id: string, bytes = JPEG, sha256 = sha(bytes)): void {
  queue.heard({ t: 'eye.frame.begin', ask: id, bytes: bytes.length, sha256, w: 640, h: 480, mime: 'image/jpeg' })
  queue.data('img', bytes)
  queue.heard({ t: 'eye.frame.end', ask: id })
}

function sound(id: string, bytes: Buffer, sha256 = sha(bytes)): void {
  queue.heard({ t: 'eye.sound.begin', ask: id, bytes: bytes.length, rate: 16000, bits: 16, ch: 1 })
  queue.data('pcm', bytes)
  queue.heard({ t: 'eye.sound.end', ask: id, sha256 })
}

beforeEach(() => {
  vi.useFakeTimers()
  ids.next = 0
  sent = []
  logs = []
  writes = 0
  written = []
  removed = []
  changes = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the Eye line', () => {
  it("a look captures only on the host's eye.look for the current ask, only while the Eye is on", () => {
    ready()
    const a = ask(1)
    const b = ask(2, { kind: 'listen', secs: 5 })
    const c = ask(3)
    expect(looks()).toEqual([
      { t: 'eye.look', ask: askId(1), agent: 'Builder1', lab: 'Anthropic', engine: 'Claude Code', kind: 'look' },
    ])
    expect(askId(1)).toMatch(EYE_ID)
    expect(a.c.lines).toEqual([{ line: 'capturing' }])
    expect(b.c.lines).toEqual([{ line: 'queued', ahead: 1, current: 'Builder1', kind: 'look' }])
    expect(c.c.lines).toEqual([{ line: 'queued', ahead: 2, current: 'Builder1', kind: 'look' }])

    frame(askId(1))
    expect(a.c.dones).toEqual([{ done: 0, path: written[0] }])
    expect(looks().slice(1)).toEqual([
      { t: 'eye.look', ask: askId(2), agent: 'Builder2', lab: 'Anthropic', engine: 'Claude Code', kind: 'listen', secs: 5 },
    ])
    expect(b.c.lines.at(-1)).toEqual({ line: 'capturing' })
    expect(c.c.lines.at(-1)).toEqual({ line: 'queued', ahead: 1, current: 'Builder2', kind: 'listen' })

    sound(askId(2), PCM_1S)
    expect(looks().map((look) => (look as { ask: string }).ask)).toEqual([askId(1), askId(2), askId(3)])
    frame(askId(3))
    expect(c.c.dones).toEqual([{ done: 0, path: written[2] }])

    queue.heard(state(false))
    const d = ask(4)
    expect(d.c.dones).toEqual([{ done: 4, why: EYE_WHY.off }])
    expect(looks()).toHaveLength(3)

    queue.heard(state(true))
    ask(5)
    expect(looks()).toHaveLength(4)
    expect(lastLook()).toBe(askId(5))
    expect(outcomes()).toEqual(['sent', 'sent', 'sent', 'fail-off'])
    for (const message of sent) expect(['eye.look', 'eye.close', 'eye.queue']).toContain(message.t)
  })

  it('an Eye turned off mid-capture ends the ask as off at once, and nothing it sends after is delivered', () => {
    ready()
    const a = ask(1)
    const b = ask(2)
    queue.heard({ t: 'eye.frame.begin', ask: askId(1), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' })
    queue.heard(state(false))
    expect(a.c.dones).toEqual([{ done: 4, why: EYE_WHY.off }])
    expect(b.c.dones).toEqual([{ done: 4, why: EYE_WHY.off }])
    expect(queue.capturing()).toBe(false)

    // The frame the Eye was sending, then its own eye.fail off: both for an ask that ended.
    queue.data('img', JPEG)
    queue.heard({ t: 'eye.frame.end', ask: askId(1) })
    fail(askId(1), 'off')
    expect(writes).toBe(0)
    expect(a.c.dones).toHaveLength(1)
    expect(looks()).toHaveLength(1)
    expect(outcomes()).toEqual(['fail-off', 'fail-off'])
    expect(logs).toContain('[eye] unasked data')
    // Off is the Eye's own: it stopped the capture itself, so the host closes nothing.
    expect(sent.filter((message) => message.t === 'eye.close')).toEqual([])
  })

  it("an eye.fail off with no eye.state yet marks the Eye off: the next ask gets no eye.look", () => {
    ready()
    const a = ask(1)
    const b = ask(2)
    fail(askId(1), 'off')
    expect(a.c.dones).toEqual([{ done: 4, why: EYE_WHY.off }])
    expect(b.c.dones).toEqual([{ done: 4, why: EYE_WHY.off }])
    expect(looks()).toHaveLength(1)
    expect(outcomes()).toEqual(['fail-off', 'fail-off'])
  })

  it("an ask waits for the Eye's first eye.state and is never failed as off by a default", () => {
    make()
    queue.up(true)
    const a = ask(1)
    expect(a.c.dones).toEqual([])
    expect(looks()).toEqual([])
    queue.heard(state(true))
    expect(lastLook()).toBe(askId(1))

    // A restarted Eye says its state again: the one from before is forgotten.
    queue.up(false)
    queue.up(true)
    const b = ask(2)
    expect(b.c.dones).toEqual([])
    expect(looks()).toHaveLength(1)
    queue.heard(state(false))
    expect(b.c.dones).toEqual([{ done: 4, why: EYE_WHY.off }])
    expect(looks()).toHaveLength(1)
  })

  it('data for any ask but the current one is dropped', () => {
    ready()
    ask(1)
    frame(askId(1))
    const a = ask(2)
    ask(3)
    logs.length = 0
    const before = writes

    // A waiting ask's id, then an old one's.
    frame(askId(3))
    frame(askId(1))
    expect(writes).toBe(before)
    expect(logs).toEqual(['[eye] unasked data'])
    expect(queue.capturing()).toBe(true)
    expect(a.c.lines).toEqual([{ line: 'capturing' }])
    expect(a.c.dones).toEqual([])

    frame(askId(2))
    expect(a.c.dones).toEqual([{ done: 0, path: written[1] }])
    // At most once a second.
    queue.data('img', JPEG)
    expect(logs.filter((line) => line === '[eye] unasked data')).toHaveLength(1)
    vi.advanceTimersByTime(1_000)
    queue.data('img', JPEG)
    expect(logs.filter((line) => line === '[eye] unasked data')).toHaveLength(2)
  })

  it("a sound's bytes during a look are dropped, and the photo still comes whole", () => {
    ready()
    const a = ask(1)
    queue.heard({ t: 'eye.frame.begin', ask: askId(1), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' })
    queue.data('pcm', JPEG)
    expect(logs).toEqual(['[eye] unasked data'])
    queue.data('img', JPEG)
    queue.heard({ t: 'eye.frame.end', ask: askId(1) })
    expect(a.c.dones).toEqual([{ done: 0, path: written[0] }])
  })

  it("an end for another ask's id ends nothing", () => {
    ready()
    const a = ask(1)
    ask(2)
    queue.heard({ t: 'eye.frame.begin', ask: askId(1), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' })
    queue.data('img', JPEG)
    queue.heard({ t: 'eye.frame.end', ask: askId(2) })
    expect(writes).toBe(0)
    expect(a.c.dones).toEqual([])
    expect(logs).toEqual(['[eye] unasked data'])
    queue.heard({ t: 'eye.frame.end', ask: askId(1) })
    expect(a.c.dones).toEqual([{ done: 0, path: written[0] }])
  })

  it('a second begin mid-transfer is dropped: the bytes already in are kept', () => {
    ready()
    const a = ask(1)
    const begin: EyeMessage = { t: 'eye.frame.begin', ask: askId(1), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' }
    queue.heard(begin)
    queue.data('img', JPEG.subarray(0, 4))
    queue.heard(begin)
    expect(logs).toEqual(['[eye] unasked data'])
    queue.data('img', JPEG.subarray(4))
    queue.heard({ t: 'eye.frame.end', ask: askId(1) })
    expect(a.c.dones).toEqual([{ done: 0, path: written[0] }])
  })

  it('with no Eye up an ask gets exit 5 and leaves no entry', () => {
    make()
    const a = ask(1)
    expect(a.ticket).toBeNull()
    expect(a.c.dones).toEqual([{ done: 5, why: 'No Eye on this computer.' }])
    expect(queue.activity()).toEqual([])
    expect(logs).toEqual([])
    expect(sent).toEqual([])
  })

  it('the bounds', () => {
    ready()
    for (let n = 1; n <= 5; n++) expect(ask(n).ticket).not.toBeNull()
    const sixth = ask(6)
    expect(sixth.ticket).toBeNull()
    expect(sixth.c.dones).toEqual([{ done: 6, why: 'The Eye is busy: 4 in line.' }])
    // While its first waits, and before the line's own bound.
    const again = ask(2)
    expect(again.ticket).toBeNull()
    expect(again.c.dones).toEqual([{ done: 6, why: 'You already asked.' }])

    expect(queue.activity()).toEqual([
      { at: Date.now(), agent: 'Builder6', lab: 'Anthropic', kind: 'look', outcome: 'busy' },
      { at: Date.now(), agent: 'Builder2', lab: 'Anthropic', kind: 'look', outcome: 'busy' },
    ])
    expect(logs).toEqual(['[eye] ask · look · busy · line 5', '[eye] ask · look · busy · line 5'])
    expect(changes).toBe(2)
    expect(looks()).toHaveLength(1)
  })

  it('200 asks at once keep 5 and refuse 195 at once with exit 6', () => {
    ready()
    const asks = Array.from({ length: 200 }, (_, index) => ask(index + 1))
    expect(asks.filter((one) => one.ticket !== null)).toHaveLength(5)
    const refused = asks.filter((one) => one.ticket === null)
    expect(refused).toHaveLength(195)
    for (const one of refused) expect(one.c.dones).toEqual([{ done: 6, why: EYE_WHY.lineFull }])
    expect(looks()).toHaveLength(1)
  })

  it('the line times out at 5 min', () => {
    // Greeted, with no state yet: no turn comes.
    make()
    queue.up(true)
    const a = ask(1)
    vi.advanceTimersByTime(2 * MINUTE)
    const b = ask(2)
    vi.advanceTimersByTime(3 * MINUTE - 1)
    expect(a.c.dones).toEqual([])
    vi.advanceTimersByTime(1)
    expect(a.c.dones).toEqual([{ done: 6, why: 'No turn in 5 min. Ask again.' }])
    expect(outcomes()).toEqual(['timeout'])
    expect(logs).toEqual(['[eye] ask · look · timeout · line 1'])
    expect(sent.at(-1)).toEqual({ t: 'eye.queue', next: [{ agent: 'Builder2', lab: 'Anthropic' }] })

    // The next keeps its place, on its own clock.
    expect(b.c.dones).toEqual([])
    queue.heard(state(true))
    expect(looks()).toEqual([expect.objectContaining({ ask: askId(2) })])
    expect(b.c.lines.at(-1)).toEqual({ line: 'capturing' })
  })

  it('a look has 15 s from its eye.look, a listen of 5 s has 15 s', () => {
    ready()
    const a = ask(1)
    const b = ask(2, { kind: 'listen', secs: 5 })
    vi.advanceTimersByTime(14_999)
    expect(a.c.dones).toEqual([])
    vi.advanceTimersByTime(1)
    expect(a.c.dones).toEqual([{ done: 4, why: 'No photo came through. Ask again.' }])
    expect(sent).toContainEqual({ t: 'eye.close', ask: askId(1), why: 'timeout' })
    expect(lastLook()).toBe(askId(2))

    vi.advanceTimersByTime(14_999)
    expect(b.c.dones).toEqual([])
    vi.advanceTimersByTime(1)
    expect(b.c.dones).toEqual([{ done: 4, why: 'No sound came through. Ask again.' }])
    expect(sent).toContainEqual({ t: 'eye.close', ask: askId(2), why: 'timeout' })
    expect(outcomes()).toEqual(['fail-frame', 'fail-frame'])
  })

  it('an image over 256 KiB, or a wrong sha256, writes nothing', () => {
    ready()
    const a = ask(1)
    queue.heard({ t: 'eye.frame.begin', ask: askId(1), bytes: EYE_IMAGE_MAX_BYTES + 1, sha256: sha(JPEG), w: 640, h: 480,
      mime: 'image/jpeg' })
    expect(a.c.dones).toEqual([{ done: 4, why: 'No photo came through. Ask again.' }])
    expect(sent).toContainEqual({ t: 'eye.close', ask: askId(1), why: 'timeout' })

    const b = ask(2)
    frame(askId(2), JPEG, sha(OTHER))
    expect(b.c.dones).toEqual([{ done: 4, why: 'No photo came through. Ask again.' }])
    expect(sent).toContainEqual({ t: 'eye.close', ask: askId(2), why: 'timeout' })

    expect(written).toEqual([])
    expect(outcomes()).toEqual(['fail-frame', 'fail-frame'])
  })

  it('more bytes than the begin said, fewer at its end, or the other kind, write nothing', () => {
    ready()
    const more = ask(1)
    queue.heard({ t: 'eye.frame.begin', ask: askId(1), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' })
    queue.data('img', JPEG)
    queue.data('img', JPEG.subarray(0, 1))
    expect(more.c.dones).toEqual([{ done: 4, why: EYE_WHY.noPhoto }])

    const fewer = ask(2)
    queue.heard({ t: 'eye.frame.begin', ask: askId(2), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' })
    queue.data('img', JPEG.subarray(0, 4))
    queue.heard({ t: 'eye.frame.end', ask: askId(2) })
    expect(fewer.c.dones).toEqual([{ done: 4, why: EYE_WHY.noPhoto }])

    const other = ask(3)
    queue.heard({ t: 'eye.sound.begin', ask: askId(3), bytes: PCM_1S.length, rate: 16000, bits: 16, ch: 1 })
    expect(other.c.dones).toEqual([{ done: 4, why: EYE_WHY.noPhoto }])

    expect(writes).toBe(0)
    expect(outcomes()).toEqual(['fail-frame', 'fail-frame', 'fail-frame'])
    for (const n of [1, 2, 3]) expect(sent).toContainEqual({ t: 'eye.close', ask: askId(n), why: 'timeout' })
  })

  it("a sound's bytes are even, at least 1 s and at most its seconds", () => {
    ready()
    let n = 0
    for (const bytes of [31_998, 32_001, 5 * 32_000 + 2]) {
      const one = ask(++n, { kind: 'listen', secs: 5 })
      queue.heard({ t: 'eye.sound.begin', ask: askId(n), bytes, rate: 16000, bits: 16, ch: 1 })
      expect(one.c.dones).toEqual([{ done: 4, why: 'No sound came through. Ask again.' }])
    }
    const whole = ask(++n, { kind: 'listen', secs: 5 })
    sound(askId(n), PCM_5S)
    expect(whole.c.dones).toEqual([{ done: 0, path: written[0] }])
    expect(outcomes()).toEqual(['fail-frame', 'fail-frame', 'fail-frame', 'sent'])
  })

  it("a sound is checked against the sha256 its eye.sound.end carries", () => {
    ready()
    const wrong = ask(1, { kind: 'listen', secs: 1 })
    sound(askId(1), PCM_1S, sha(OTHER))
    expect(wrong.c.dones).toEqual([{ done: 4, why: EYE_WHY.noSound }])
    expect(written).toEqual([])

    const right = ask(2, { kind: 'listen', secs: 1 })
    sound(askId(2), PCM_1S)
    expect(right.c.dones).toEqual([{ done: 0, path: written[0] }])
    expect(outcomes()).toEqual(['fail-frame', 'sent'])
  })

  it('eye.fail frame is exit 4, fail-frame, with no photo or no sound', () => {
    ready()
    const look = ask(1)
    fail(askId(1), 'frame')
    const listen = ask(2, { kind: 'listen', secs: 5 })
    fail(askId(2), 'frame')
    expect(look.c.dones).toEqual([{ done: 4, why: EYE_WHY.noPhoto }])
    expect(listen.c.dones).toEqual([{ done: 4, why: EYE_WHY.noSound }])
    expect(outcomes()).toEqual(['fail-frame', 'fail-frame'])
  })

  it('each eye.fail gives its words', () => {
    ready()
    let n = 0
    for (const [why, words] of Object.entries(MOCKUP_WORDS)) {
      const one = ask(++n)
      fail(askId(n), why as EyeFailWhy)
      expect(one.c.dones).toEqual([{ done: 4, why: words }])
    }
    // eye.fail off, the last, marked the Eye off: a person turns it on again.
    queue.heard(state(true))
    const busy = ask(++n)
    fail(askId(n), 'busy')
    expect(busy.c.dones).toEqual([{ done: 6, why: 'The Eye is busy. Ask again.' }])
    expect(outcomes()).toEqual(['fail-dark', 'fail-empty', 'fail-blurry', 'fail-covered', 'fail-off', 'busy'])
    expect(sent.filter((message) => message.t === 'eye.close')).toEqual([])
  })

  it('an eye.fail for any ask but the current one ends nothing', () => {
    ready()
    const a = ask(1)
    const b = ask(2)
    fail(askId(2), 'dark')
    fail(askId(9), 'dark')
    expect(a.c.dones).toEqual([])
    expect(b.c.dones).toEqual([])
    expect(queue.capturing()).toBe(true)
  })

  it('the caller quits', () => {
    ready()
    const a = ask(1)
    const b = ask(2)
    const c = ask(3)

    // Waiting: it leaves the line, and those behind it move up.
    b.ticket!.cancel()
    expect(b.c.dones).toEqual([])
    expect(c.c.lines.at(-1)).toEqual({ line: 'queued', ahead: 1, current: 'Builder1', kind: 'look' })
    expect(sent.at(-1)).toEqual({ t: 'eye.queue', next: [{ agent: 'Builder3', lab: 'Anthropic' }] })

    // Capturing: the Eye is told, and the next ask's eye.look follows.
    a.ticket!.cancel()
    const close = sent.findIndex((message) => message.t === 'eye.close')
    expect(sent[close]).toEqual({ t: 'eye.close', ask: askId(1), why: 'cancelled' })
    expect(sent[close + 1]).toMatchObject({ t: 'eye.look', ask: askId(3) })
    expect(a.c.dones).toEqual([])

    // After its file was written, before its path was taken.
    frame(askId(3))
    c.ticket!.cancel()
    c.ticket!.cancel()
    expect(removed).toEqual([written[0]])

    // A path that was taken stays.
    const d = ask(4)
    frame(askId(4))
    queue.delivered(written[1])
    d.ticket!.cancel()
    expect(removed).toEqual([written[0]])
    expect(outcomes()).toEqual(['cancelled', 'cancelled', 'sent', 'sent'])
  })

  it('a path forgotten past 20 unread is not removed: the files keep 20 and deleted it already', () => {
    ready()
    const asks = Array.from({ length: 21 }, (_, index) => {
      const one = ask(index + 1)
      frame(lastLook())
      return one
    })
    asks[0].ticket!.cancel()
    expect(removed).toEqual([])
    asks[20].ticket!.cancel()
    expect(removed).toEqual([written[20]])
  })

  it('the Eye goes', () => {
    ready()
    const asks = [ask(1), ask(2), ask(3)]
    queue.heard({ t: 'eye.frame.begin', ask: askId(1), bytes: JPEG.length, sha256: sha(JPEG), w: 640, h: 480, mime: 'image/jpeg' })
    queue.data('img', JPEG.subarray(0, 3))
    const before = sent.length

    queue.up(false)
    for (const one of asks) expect(one.c.dones).toEqual([{ done: 5, why: 'No Eye on this computer.' }])
    expect(outcomes()).toEqual(['unplugged', 'unplugged', 'unplugged'])
    expect(sent).toHaveLength(before)
    expect(queue.capturing()).toBe(false)
    vi.advanceTimersByTime(5 * MINUTE)
    for (const one of asks) expect(one.c.dones).toHaveLength(1)
    expect(ask(4).c.dones).toEqual([{ done: 5, why: EYE_WHY.noEye }])
    expect(writes).toBe(0)
  })

  it("rebind moves the ask's later lines and its done line to the new caller", () => {
    ready()
    ask(1)
    const b = ask(2)
    const again = caller()
    b.ticket!.rebind(again)
    // Its place at once, as the last line said it: the next comes only when it moves.
    expect(again.lines).toEqual([{ line: 'queued', ahead: 1, current: 'Builder1', kind: 'look' }])
    frame(askId(1))
    expect(again.lines.at(-1)).toEqual({ line: 'capturing' })
    frame(askId(2))
    expect(again.dones).toEqual([{ done: 0, path: written[1] }])
    expect(b.c.lines).toEqual([{ line: 'queued', ahead: 1, current: 'Builder1', kind: 'look' }])
    expect(b.c.dones).toEqual([])

    // Once more after its done line: it is given that line, and the Eye is not asked again.
    const third = caller()
    b.ticket!.rebind(third)
    expect(third.dones).toEqual([{ done: 0, path: written[1] }])
    expect(looks()).toHaveLength(2)
  })

  it("capturing() is true only between an eye.look and its ask's end; activity keeps the last 20, oldest first", () => {
    make()
    queue.up(true)
    ask(1)
    expect(queue.capturing()).toBe(false)
    queue.heard(state(true))
    expect(queue.capturing()).toBe(true)
    fail(askId(1), 'dark')
    expect(queue.capturing()).toBe(false)

    for (let n = 2; n <= 21; n++) {
      ask(n, n === 21 ? { kind: 'listen', secs: 3 } : { kind: 'look' })
      fail(askId(n), 'dark')
    }
    const activity = queue.activity()
    expect(activity).toHaveLength(20)
    expect(activity[0]).toEqual({ at: Date.now(), agent: 'Builder2', lab: 'Anthropic', kind: 'look', outcome: 'fail-dark' })
    expect(activity.at(-1)).toEqual({ at: Date.now(), agent: 'Builder21', lab: 'Anthropic', kind: 'listen', secs: 3,
      outcome: 'fail-dark' })
    expect(changes).toBe(21)
  })

  it('a file written ends done, with its measure', () => {
    ready()
    const a = ask(1)
    vi.advanceTimersByTime(300)
    frame(askId(1))
    expect(a.c.dones).toEqual([{ done: 0, path: written[0] }])
    expect(logs).toEqual(['[eye] file · look · 300 ms · 1 × 64 KiB', '[eye] ask · look · sent · line 1 · wait 0 s'])
    expect(outcomes()).toEqual(['sent'])

    // A listen 2 s in line: its wait, and 160,000 bytes as 3 steps of 64 KiB.
    ask(2)
    const c = ask(3, { kind: 'listen', secs: 5 })
    vi.advanceTimersByTime(2_000)
    fail(askId(2), 'dark')
    vi.advanceTimersByTime(5_000)
    sound(askId(3), PCM_5S)
    expect(c.c.dones).toEqual([{ done: 0, path: written[1] }])
    expect(logs.slice(-2)).toEqual(['[eye] file · listen · 5000 ms · 3 × 64 KiB', '[eye] ask · listen · sent · line 2 · wait 2 s'])
  })

  it('measures name no agent, path or text', () => {
    ready()
    ask(1)
    ask(2, { kind: 'listen', secs: 5 })
    const c = ask(3)
    for (let n = 4; n <= 7; n++) ask(n)
    ask(2)
    frame(askId(1))
    sound(askId(2), PCM_1S)
    c.ticket!.cancel()
    vi.advanceTimersByTime(5 * MINUTE)
    queue.data('pcm', PCM_1S)
    queue.up(false)

    expect(logs.length).toBeGreaterThan(5)
    for (const line of logs) {
      expect(line).toMatch(/^\[eye\] [a-z0-9 ·×.-]+$/i)
      for (const word of ['Builder', 'agent-', 'Anthropic', 'Claude', '/data', 'look.jpg', 'listen.wav']) {
        expect(line).not.toContain(word)
      }
    }
  })
})
