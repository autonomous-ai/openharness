/** Chief's part of the devices' listener (devicesListener.ts), and with it the client Chief's process speaks to it by
 *  (devices/chiefClient.ts), on a real socket. */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODES, type ChiefLine, type ChiefRow } from '../chief/types.js'
import { OPTION_MAX as CHOSEN_MAX } from '../cable/chiefQuestion.js'
import { createChiefClient, CHOICE_MAX, KEYS_MAX, OPTION_MAX, OPTIONS_MAX, SAY_WAIT_MS, SEND_WAIT_MS } from '../devices/chiefClient.js'
import { devicesListenerPath } from '../devices/listenerPath.js'
import {
  CHIEF_CLIP_ID_MAX, CHIEF_FORGET_MS, CHIEF_OPTION_MAX, CHIEF_OPTIONS_MAX, CHIEF_ROW_TEXT_MAX, CHIEF_ROWS_MAX, CHIEF_KEYS_MAX, CHIEF_KEYS_MAX_BYTES, CHIEF_LINES_MAX, CHIEF_MAX_BYTES, CHIEF_SEND_MAX_BYTES, CHIEF_SEND_MS, CHIEF_TEXT_MAX, CHIEF_TEXT_MAX_BYTES,
  chiefHandlers, chiefStream, NOT_NOW, openDevicesListener, REFUSED, type ChiefActs, type DevicesListener, type ListenerHandler, type ListenerStream, type StreamEnd,
} from './devicesListener.js'

const listeners: DevicesListener[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const listener of listeners.splice(0)) await listener.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const NONE = { pro: false, quiet: false }
const AWAKE = { pro: true, quiet: false }
const STOP = { touch: 'stop' } as const

/** Chief's stream, what it logged and how often it said that nobody hears it any more. */
function chiefOf() {
  const logged: string[] = []
  const opened = vi.fn(), ended = vi.fn()
  return { chief: chiefStream({ log: (line) => logged.push(line), opened, ended }), logged, opened, ended }
}
/** A stream as the listener hands one to open: it takes a line only when the test says it can. */
function handMade() {
  const over = new AbortController()
  const lines: unknown[] = []
  let run = (): void => {}
  let free = false
  const stream: ListenerStream = {
    write: (line) => {
      if (!free) return false
      free = false
      lines.push(line)
      return true
    },
    onWritable: (listener) => { run = listener },
    finish: () => {},
    ended: over.signal,
  }
  return { stream, lines, drain: (times = 1) => { for (; times > 0; times--) { free = true; run() } }, end: (reason: StreamEnd) => over.abort(reason) }
}

describe('Chief\'s stream', () => {
  it('its message fits, a standby\'s too', () => {
    const { chief } = chiefOf()
    expect(chief.handler.maxBytes).toBe(CHIEF_MAX_BYTES)
    expect(Buffer.byteLength('{"type":"chief","standby":false}')).toBeLessThanOrEqual(CHIEF_MAX_BYTES)
  })

  it('replays the active Pro’s digest and tells a switch between two awake Pros', () => {
    const { chief } = chiefOf(), one = handMade()
    const a = { ...AWAKE, device: '0000000000000001' }, b = { ...AWAKE, device: '0000000000000002' }
    chief.pro(a)
    chief.handler.open({ type: 'chief' }, one.stream)
    chief.pro(b)
    chief.pro(b)
    one.drain(3)
    expect(one.lines).toEqual([a, b])
  })

  it('says how the Pro is as it opens, then each line in the order it came, one at a time', () => {
    const { chief } = chiefOf()
    chief.pro(AWAKE)
    const one = handMade()
    chief.handler.open({ type: 'chief' }, one.stream)
    expect(chief.isOpen()).toBe(true)
    expect(chief.tell({ heard: { id: 'v', text: 'Yes.' } })).toBe(true)
    chief.pro({ pro: true, quiet: true })
    expect(chief.tell(STOP)).toBe(true)
    expect(one.lines).toEqual([])
    one.drain()
    expect(one.lines).toEqual([AWAKE])
    one.drain(5)
    expect(one.lines).toEqual([AWAKE, { heard: { id: 'v', text: 'Yes.' } }, { pro: true, quiet: true }, STOP])
    // With nothing waiting, a line goes as it comes.
    chief.tell(STOP)
    expect(one.lines).toHaveLength(5)
  })

  it('says a change of the Pro once, and what it is now to the next stream', () => {
    const { chief } = chiefOf()
    const one = handMade()
    chief.handler.open({ type: 'chief' }, one.stream)
    one.drain()
    chief.pro(NONE)
    chief.pro(AWAKE)
    chief.pro({ ...AWAKE })
    one.drain(3)
    expect(one.lines).toEqual([NONE, AWAKE])
    one.end('gone')
    chief.pro(NONE)
    const next = handMade()
    chief.handler.open({ type: 'chief' }, next.stream)
    next.drain()
    expect(next.lines).toEqual([NONE])
  })

  it('says whether this computer is locked once that is known: on each change, and to the next stream', () => {
    const { chief } = chiefOf()
    const one = handMade()
    chief.handler.open({ type: 'chief' }, one.stream)
    one.drain()
    chief.locked(true)
    chief.locked(true)
    chief.locked(false)
    one.drain(3)
    expect(one.lines).toEqual([NONE, { locked: true }, { locked: false }])
    const next = handMade()
    chief.handler.open({ type: 'chief' }, next.stream)
    next.drain(3)
    expect(next.lines).toEqual([NONE, { locked: false }])
  })

  it('tells nobody what no stream hears, and keeps none of it', () => {
    const { chief, opened, ended } = chiefOf()
    expect(chief.isOpen()).toBe(false)
    expect(chief.tell(STOP)).toBe(false)
    const one = handMade()
    chief.handler.open({ type: 'chief' }, one.stream)
    one.drain(3)
    expect(one.lines).toEqual([NONE])
    one.end('stalled')
    expect(ended).toHaveBeenCalledOnce()
    expect(chief.isOpen()).toBe(false)
    expect(chief.tell(STOP)).toBe(false)
    chief.handler.open({ type: 'chief' }, handMade().stream)
    expect(opened).toHaveBeenCalledTimes(2)
  })

  it('an older stream\'s end changes nothing for the newer one', () => {
    const { chief, opened, ended, logged } = chiefOf()
    const older = handMade(), newer = handMade()
    chief.handler.open({ type: 'chief' }, older.stream)
    chief.handler.open({ type: 'chief', standby: true }, newer.stream)
    older.end('replaced')
    // Chief was there all the time.
    expect(opened).toHaveBeenCalledOnce()
    expect(ended).not.toHaveBeenCalled()
    expect(chief.tell(STOP)).toBe(true)
    newer.drain(2)
    expect(newer.lines).toEqual([NONE, STOP])
    expect(logged).toEqual(['[devices] chief · open', '[devices] chief · open', '[devices] chief · ended · replaced'])
  })

  it('holds no more than a person says while one line drains', () => {
    const { chief } = chiefOf()
    chief.handler.open({ type: 'chief' }, handMade().stream)
    // The first is how the Pro is.
    for (let i = 1; i < CHIEF_LINES_MAX; i++) expect(chief.tell(STOP)).toBe(true)
    expect(chief.tell(STOP)).toBe(false)
  })
})

function acts() {
  const did = {
    list: vi.fn(), say: vi.fn(() => true), makes: vi.fn(), through: vi.fn(), end: vi.fn(), over: vi.fn(), keys: vi.fn(), news: vi.fn(),
    send: vi.fn<ChiefActs['send']>(async () => ({ ok: true, held: false })),
    volume: vi.fn<ChiefActs['volume']>((level) => level ?? 8),
    wrote: vi.fn(), wordsWritten: vi.fn(), readsApps: vi.fn(), model: vi.fn(), take: vi.fn<ChiefActs['take']>(async (id) => id !== 'd2-bbb'), drop: vi.fn<ChiefActs['drop']>(async (id) => (id === 'w3' ? undefined : id === 'w1')),
    past: vi.fn<ChiefActs['past']>(async (machine) => (machine === 'm1' ? { answers: [], more: true } : null)),
    forget: vi.fn<ChiefActs['forget']>(async () => ({ ok: true, later: ['Laptop'] })),
    own: vi.fn<ChiefActs['own']>(async () => {}),
  }
  return { did, handlers: chiefHandlers(did) }
}
const gone = new AbortController().signal
const handle = (handler: ListenerHandler, message: Record<string, unknown>) => handler.handle(message, gone)

describe('Chief\'s messages', () => {
  it('the decisions are rows with an id a Pro takes, each handed on as its fields alone', () => {
    const { did, handlers } = acts()
    const row: ChiefRow = { id: 'd142-k3f', topic: 'Phone prices', agent: 'button edge' }
    const longest = Array.from({ length: CHIEF_ROWS_MAX }, (_, i) => ({ id: `${i}`.padStart(24, 'd'), topic: '\u0001'.repeat(CHIEF_ROW_TEXT_MAX - 1) + 'x', agent: 'a'.repeat(CHIEF_ROW_TEXT_MAX), icon: 'idea' as const, engine: 'e'.repeat(24), since: 2 ** 32 - 1, urgent: 'a'.repeat(CHIEF_ROW_TEXT_MAX),
      options: Array.from({ length: CHIEF_OPTIONS_MAX }, () => '\u0001'.repeat(CHIEF_OPTION_MAX - 1) + 'x'), pick: '\u0001'.repeat(CHIEF_OPTION_MAX - 1) + 'x' }))
    for (const rows of [[], [{ ...row, why: 'x' }, { ...row, engine: 'codex', since: 1_798_000_000, urgent: 'by 18:00', pick: 'Take them' }], longest]) expect(handle(handlers.chiefList, { type: 'chiefList', rows })).toBeUndefined()
    expect(did.list.mock.calls).toEqual([[[], undefined], [[row, { ...row, engine: 'codex', since: 1_798_000_000, urgent: 'by 18:00', pick: 'Take them' }], undefined], [longest, undefined]])
    expect(Buffer.byteLength(JSON.stringify({ type: 'chiefList', rows: longest, mode: 'advice' }))).toBeLessThanOrEqual(handlers.chiefList.maxBytes)
    for (const bad of [undefined, 7, [...longest, row], [null], [{ ...row, id: 'd'.repeat(25) }], [{ ...row, id: 'd 1' }], [{ ...row, topic: ' ' }], [{ ...row, topic: undefined }],
      [{ ...row, agent: 'a'.repeat(CHIEF_ROW_TEXT_MAX + 1) }], [{ ...row, urgent: true }], [{ ...row, since: '9m' }], [{ ...row, since: -1 }], [{ ...row, since: 1.5 }], [{ ...row, since: 2 ** 32 }],
      [{ ...row, options: 'Yes' }], [{ ...row, options: [' '] }], [{ ...row, options: [7] }], [{ ...row, options: ['a'.repeat(CHIEF_OPTION_MAX + 1)] }],
      [{ ...row, options: Array.from({ length: CHIEF_OPTIONS_MAX + 1 }, () => 'x') }], [{ ...row, pick: ' ' }], [{ ...row, pick: 'a'.repeat(CHIEF_OPTION_MAX + 1) }]]) expect(handle(handlers.chiefList, { type: 'chiefList', rows: bad })).toBe(REFUSED)
    expect(did.list).toHaveBeenCalledTimes(3)
  })

  it('a row goes on with its icon, and one that names no icon there is keeps its place, without it', () => {
    const { did, handlers } = acts(), row = { id: 'd1', topic: 'Old photos', agent: 'desk plants' }
    for (const icon of ['idea', 'ship', 'care']) {
      expect(handle(handlers.chiefList, { type: 'chiefList', rows: [{ ...row, icon }] })).toBeUndefined()
      expect(did.list).toHaveBeenLastCalledWith([{ ...row, icon }], undefined)
    }
    for (const icon of ['', 'moon', 'IDEA', 7, null, {}, ['idea'], 'constructor']) {
      expect(handle(handlers.chiefList, { type: 'chiefList', rows: [{ ...row, icon }] })).toBeUndefined()
      expect(did.list, String(icon)).toHaveBeenLastCalledWith([row], undefined)
    }
  })

  // It comes from an agent's frame, maybe of a newer computer, and only picks a picture.
  it('a row whose engine is none a Pro could know keeps its place, without it', () => {
    const { did, handlers } = acts()
    const good = { id: 'd1', topic: 'Phone prices', agent: 'button edge', engine: 'codex' }, plain = { id: 'd2', topic: 'The label', agent: 'Porch' }
    for (const engine of ['', 'Claude Code', 'e'.repeat(25), 7, null, {}]) {
      expect(handle(handlers.chiefList, { type: 'chiefList', rows: [good, { ...plain, engine }] })).toBeUndefined()
      expect(did.list.mock.lastCall).toEqual([[good, plain], undefined])
    }
  })

  it('the mode stands over them, and is one of three', () => {
    const { did, handlers } = acts()
    for (const mode of MODES) expect(handle(handlers.chiefList, { type: 'chiefList', rows: [], mode })).toBeUndefined()
    for (const mode of ['next', 'Auto', 1, null]) expect(handle(handlers.chiefList, { type: 'chiefList', rows: [], mode })).toBe(REFUSED)
    expect(did.list.mock.calls).toEqual(MODES.map((mode) => [[], mode]))
  })

  const CLIP = { type: 'chiefSay', id: 7, text: 'Open it?' }

  it('a clip is handed on as its fields alone: taken, or not now', () => {
    const { did, handlers } = acts()
    expect(handle(handlers.chiefSay, { ...CLIP, extra: 'x' })).toEqual({ ok: true })
    expect(handle(handlers.chiefSay, { ...CLIP, answers: 'v1', about: 'd1', ends: true, id: CHIEF_CLIP_ID_MAX })).toEqual({ ok: true })
    // One that goes on, and its end, which may have no text.
    expect(handle(handlers.chiefSay, { ...CLIP, more: true })).toEqual({ ok: true })
    expect(handle(handlers.chiefSay, { ...CLIP, text: '' })).toEqual({ ok: true })
    expect(did.say.mock.calls).toEqual([[{ id: 7, text: 'Open it?' }], [{ id: CHIEF_CLIP_ID_MAX, text: 'Open it?', answers: 'v1', about: 'd1', ends: true }],
      [{ id: 7, text: 'Open it?', more: true }], [{ id: 7, text: '' }]])
    // An agent on its own line, in the voice it has.
    expect(handle(handlers.chiefSay, { ...CLIP, to: 'a1', voice: 'AEW6JTgnyoPaoB9zlK3S' })).toEqual({ ok: true })
    expect(did.say).toHaveBeenLastCalledWith({ id: 7, text: 'Open it?', to: 'a1', voice: 'AEW6JTgnyoPaoB9zlK3S' })
    expect(handle(handlers.chiefSay, { ...CLIP, news: true })).toEqual({ ok: true })
    expect(did.say).toHaveBeenLastCalledWith({ id: 7, text: 'Open it?', news: true })
    did.say.mockReturnValue(false)
    expect(handle(handlers.chiefSay, CLIP)).toBe(NOT_NOW)
  })

  it('one that begins a talk is answered once it sounds, or never will', async () => {
    const { did, handlers } = acts()
    did.say.mockReturnValueOnce(Promise.resolve(true) as never).mockReturnValueOnce(Promise.resolve(false) as never)
    expect(await handle(handlers.chiefSay, CLIP)).toEqual({ ok: true })
    expect(await handle(handlers.chiefSay, CLIP)).toBe(NOT_NOW)
    expect(handlers.chiefSay.answerMs).toBeLessThan(SAY_WAIT_MS)
  })

  it.each<[string, Record<string, unknown>]>([
    ['no id', { id: undefined }], ['an id of 0', { id: 0 }], ['half an id', { id: 1.5 }], ['an id in words', { id: '7' }],
    ['an id past what a Pro reads', { id: CHIEF_CLIP_ID_MAX + 1 }], ['no text', { text: undefined }], ['an empty text', { text: ' \n' }],
    ['a text too long', { text: 'a'.repeat(CHIEF_TEXT_MAX + 1) }], ['an empty answer', { answers: '' }], ['an answer that is no id', { answers: 7 }],
    ['what it is about no id', { about: 'd 1' }], ['nobody whose line it is', { to: '' }], ['a line no Pro can name', { to: 'a'.repeat(48) }],
    ['a voice that is none', { voice: 'Sophie?' }], ['a voice that is no word', { voice: 7 }], ['a word on its end that is no yes', { ends: false }], ['a word on more that is no yes', { more: false }], ['a word on news that is no yes', { news: 1 }],
  ])('a clip with %s is refused', (_name, over) => {
    const { did, handlers } = acts()
    expect(handle(handlers.chiefSay, { ...CLIP, ...over })).toBe(REFUSED)
    expect(did.say).not.toHaveBeenCalled()
  })

  it('what may be said in a moment is words, or none', () => {
    const { did, handlers } = acts()
    expect(handle(handlers.chiefMakes, { type: 'chiefMakes', text: 'The beta is ready.', extra: 'x' })).toBeUndefined()
    expect(handle(handlers.chiefMakes, { type: 'chiefMakes' })).toBeUndefined()
    expect(did.makes.mock.calls).toEqual([['The beta is ready.'], [undefined]])
    for (const text of ['', ' ', 7, null, 'x'.repeat(CHIEF_TEXT_MAX + 1)]) expect(handle(handlers.chiefMakes, { type: 'chiefMakes', text })).toBe(REFUSED)
    expect(did.makes).toHaveBeenCalledTimes(2)
  })

  it('how likely it is that they were through is one of a recording, from 0 to 1', () => {
    const { did, handlers } = acts()
    for (const chance of [0, 0.25, 1]) expect(handle(handlers.chiefThrough, { type: 'chiefThrough', id: 'v1', chance, extra: 'x' })).toBeUndefined()
    expect(did.through.mock.calls).toEqual([['v1', { chance: 0 }], ['v1', { chance: 0.25 }], ['v1', { chance: 1 }]])
    for (const bad of [{ id: undefined }, { id: '' }, { id: 7 }, { chance: undefined }, { chance: '1' }, { chance: -0.1 }, { chance: 1.1 }, { chance: null }, { chance: NaN }]) {
      expect(handle(handlers.chiefThrough, { type: 'chiefThrough', id: 'v1', chance: 0.5, ...bad })).toBe(REFUSED)
    }
    expect(did.through).toHaveBeenCalledTimes(3)
    // Or that Chief has what comes next, or whose they were: each by itself.
    for (const read of [{ ready: true }, { ready: true, plain: true }, { ready: true, asks: true }, { ready: true, asks: false }, { room: true }]) {
      expect(handle(handlers.chiefThrough, { type: 'chiefThrough', id: 'v1', ...read })).toBeUndefined()
      expect(did.through).toHaveBeenLastCalledWith('v1', read)
    }
    for (const bad of [{}, { plain: true }, { asks: true }, { ready: true, asks: 1 }, { ready: false }, { room: 1 }]) expect(handle(handlers.chiefThrough, { type: 'chiefThrough', id: 'v1', ...bad })).toBe(REFUSED)
    expect(Buffer.byteLength(JSON.stringify({ type: 'chiefThrough', id: 'v'.repeat(64), chance: 1 / 3 }))).toBeLessThanOrEqual(handlers.chiefThrough.maxBytes)
  })

  it('nothing to say says whether what was heard was for Chief', () => {
    const { did, handlers } = acts()
    for (const message of [{}, { renews: true }]) expect(handle(handlers.chiefEnd, { type: 'chiefEnd', ...message })).toBeUndefined()
    expect(handle(handlers.chiefEnd, { type: 'chiefEnd', renews: true, answers: 'v1' })).toBeUndefined()
    expect(did.end.mock.calls).toEqual([[false, undefined], [true, undefined], [true, 'v1']])
    expect(handle(handlers.chiefEnd, { type: 'chiefEnd', over: true })).toBeUndefined()
    expect(did.over).toHaveBeenCalledTimes(1)
    for (const bad of [{ renews: 'yes' }, { renews: false }, { answers: '' }, { answers: 7 }, { over: false }, { over: 'lost' }, { over: true, renews: true }]) expect(handle(handlers.chiefEnd, { type: 'chiefEnd', ...bad })).toBe(REFUSED)
    expect([did.end.mock.calls.length, did.over.mock.calls.length]).toEqual([3, 1])
    expect(Buffer.byteLength(JSON.stringify({ type: 'chiefEnd', renews: true, answers: 'v'.repeat(64) }))).toBeLessThanOrEqual(handlers.chiefEnd.maxBytes)
  })

  it.each([['Live\'s order', 'chiefKeys', 'keys'], ['whose tiles are green', 'chiefNews', 'news']] as const)('%s is a Pro\'s worth of ids, each once', (_name, type, act) => {
    const { did, handlers } = acts()
    const ids = Array.from({ length: CHIEF_KEYS_MAX }, (_, i) => `${i}`.padStart(47, 'a'))
    expect(handle(handlers[type], { type, ids })).toBeUndefined()
    expect(handle(handlers[type], { type, ids: ['b', 'a', 'b'] })).toBeUndefined()
    expect(handle(handlers[type], { type, ids: [] })).toBeUndefined()
    expect(did[act].mock.calls).toEqual([[ids], [['b', 'a']], [[]]])
    for (const bad of [undefined, 'a', [...ids, 'x'], [''], [7], ['a'.repeat(48)], ['a\n'], ['ờ'.repeat(16)]]) {
      expect(handle(handlers[type], { type, ids: bad })).toBe(REFUSED)
    }
    expect(did[act]).toHaveBeenCalledTimes(3)
    expect(Buffer.byteLength(JSON.stringify({ type, ids }))).toBeLessThanOrEqual(CHIEF_KEYS_MAX_BYTES)
  })

  it('how loud it speaks is told, and set within what there is', () => {
    const { did, handlers } = acts()
    expect(handle(handlers.chiefVolume, { type: 'chiefVolume' })).toEqual({ level: 8 })
    expect(handle(handlers.chiefVolume, { type: 'chiefVolume', level: 10 })).toEqual({ level: 10 })
    for (const level of [0, 11, 7.5, '7', null]) expect(handle(handlers.chiefVolume, { type: 'chiefVolume', level })).toBe(REFUSED)
    expect(did.volume.mock.calls).toEqual([[undefined], [10]])
  })

  it('words for an agent are handed on, and answered with what came of them', async () => {
    const { did, handlers } = acts()
    expect(await handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Ship it.', extra: 1 })).toEqual({ ok: true, held: false })
    expect(await handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Ship it.', machine: 'm2' })).toEqual({ ok: true, held: false })
    expect(did.send.mock.calls).toEqual([[{ agentId: 'a1', text: 'Ship it.' }], [{ agentId: 'a1', text: 'Ship it.', machine: 'm2' }]])
    // Chief's own go only while that agent rests: that has to get to the one that types them.
    await handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Stop it.', stops: true })
    expect(did.send.mock.calls.pop()).toEqual([{ agentId: 'a1', text: 'Stop it.', stops: true }])
    expect(handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Stop it.', stops: 'yes' })).toBe(REFUSED)
    await handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Ship it.', rests: true })
    expect(did.send.mock.calls.pop()).toEqual([{ agentId: 'a1', text: 'Ship it.', rests: true }])
    for (const bad of [{ machine: '' }, { machine: 7 }, { machine: null }, { machine: 'm'.repeat(129) }, { machine: 'm\n' }, { agentId: '' }, { agentId: 7 }, { agentId: 'a'.repeat(129) }, { agentId: 'a\u0007' }, { text: '' }, { text: '  ' }, { text: 'a'.repeat(CHIEF_TEXT_MAX + 1) }, { text: 7 }, { rests: false }, { rests: 1 }]) {
      expect(handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Ship it.', ...bad })).toBe(REFUSED)
    }
    expect(did.send).toHaveBeenCalledTimes(2)
    // With the question on its screen that they answer, and the choice.
    const about = { conversation: 's1', asked: 'a1b2', screen: { id: 'q1', words: 'c3d4' }, read: ['a1b2'] }
    for (const it of [about, { ...about, option: 'Yes' }]) {
      await handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Ship it.', about: it })
      expect(did.send).toHaveBeenLastCalledWith({ agentId: 'a1', text: 'Ship it.', about: it })
    }
    for (const bad of [null, 'q1', {}, { ...about, screen: { id: '', words: 'c3d4' } }, { ...about, asked: 7 }, { ...about, option: 7 }, { ...about, option: 'a'.repeat(1_001) }]) {
      expect(handle(handlers.chiefSend, { type: 'chiefSend', agentId: 'a1', text: 'Ship it.', about: bad })).toBe(REFUSED)
    }
  })

  it('a local word notification carries no words or paths', () => {
    const { did, handlers } = acts()
    expect(handle(handlers.chiefWords, { type: 'chiefWords' })).toBeUndefined()
    expect(handle(handlers.chiefWords, { type: 'chiefWords', text: 'a message' })).toBe(REFUSED)
    expect(did.wordsWritten).toHaveBeenCalledOnce()
    expect(handle(handlers.chiefReadsApps, { type: 'chiefReadsApps' })).toBeUndefined()
    expect(handle(handlers.chiefReadsApps, { type: 'chiefReadsApps', machine: 'another' })).toBe(REFUSED)
    expect(did.readsApps).toHaveBeenCalledOnce()
  })

  it('what Chief wrote is told with how far it has thought, a time or nothing', () => {
    const { did, handlers } = acts()
    for (const message of [{}, { to: '2026-12-29T03:00:00.000Z' }]) expect(handle(handlers.chiefWrote, { type: 'chiefWrote', ...message })).toBeUndefined()
    expect(did.wrote.mock.calls).toEqual([[undefined], ['2026-12-29T03:00:00.000Z']])
    for (const to of ['now', 7, null, '2026-12-29T03:00:00Z']) expect(handle(handlers.chiefWrote, { type: 'chiefWrote', to })).toBe(REFUSED)
  })

  it('that its model is out or answers again is told as a yes or a no', () => {
    const { did, handlers } = acts()
    for (const out of [true, false]) expect(handle(handlers.chiefModel, { type: 'chiefModel', out })).toBeUndefined()
    handle(handlers.chiefModel, { type: 'chiefModel', out: true, until: 1_767_225_600_000 })
    expect(did.model.mock.calls).toEqual([[true, undefined], [false, undefined], [true, 1_767_225_600_000]])
    expect(JSON.stringify({ type: 'chiefModel', out: true, until: 1_767_225_600_000 }).length).toBeLessThan(handlers.chiefModel.maxBytes / 2)
    for (const until of ['7', 1.5, null]) expect(handle(handlers.chiefModel, { type: 'chiefModel', out: true, until })).toBe(REFUSED)
    for (const out of [undefined, 1, 'yes']) expect(handle(handlers.chiefModel, { type: 'chiefModel', out })).toBe(REFUSED)
  })

  it('a page of what they answered before is that computer\'s, and none while it has none to give', async () => {
    const { did, handlers } = acts()
    expect(await handle(handlers.chiefPast, { type: 'chiefPast', machine: 'm1', limit: 200 })).toEqual({ answers: [], more: true })
    expect(await handle(handlers.chiefPast, { type: 'chiefPast', machine: 'm2', limit: 1, before: '2026-12-29T03:00:00.000Z' })).toBe(NOT_NOW)
    expect(did.past.mock.calls).toEqual([['m1', { limit: 200 }], ['m2', { limit: 1, before: '2026-12-29T03:00:00.000Z' }]])
    for (const bad of [{ limit: 5 }, { machine: '', limit: 5 }, { machine: 'm1' }, { machine: 'm1', limit: 0 }, { machine: 'm1', limit: 501 }, { machine: 'm1', limit: 1.5 }, { machine: 'm1', limit: 5, before: 'now' }, { machine: 'm1', limit: 5, before: 7 }]) {
      expect(handle(handlers.chiefPast, { type: 'chiefPast', ...bad })).toBe(REFUSED)
    }
    expect(did.past).toHaveBeenCalledTimes(2)
  })

  it('an answer about to go is told whether it may', async () => {
    const { did, handlers } = acts()
    expect([await handle(handlers.chiefTake, { type: 'chiefTake', id: 'd1-aaa' }), await handle(handlers.chiefTake, { type: 'chiefTake', id: 'd2-bbb' })]).toEqual([{ ok: true }, { ok: false }])
    for (const id of ['', '../x', 7, 'd'.repeat(41)]) expect(handle(handlers.chiefTake, { type: 'chiefTake', id })).toBe(REFUSED)
    expect(did.take).toHaveBeenCalledTimes(2)
    expect(await handle(handlers.chiefTake, { type: 'chiefTake', id: 'd1-aaa', forThem: true })).toEqual({ ok: true })
    expect(did.take).toHaveBeenLastCalledWith('d1-aaa', true)
    expect(handle(handlers.chiefTake, { type: 'chiefTake', id: 'd1-aaa', forThem: 1 })).toBe(REFUSED)
  })

  it('an order that waits is dropped by its id, and says whether it still waited, where that is known', async () => {
    const { handlers } = acts()
    expect(await Promise.all(['w1', 'w2', 'w3'].map((id) => handle(handlers.chiefDrop, { type: 'chiefDrop', id })))).toEqual([{ ok: true }, { ok: false }, {}])
    for (const id of ['', 7, 'w'.repeat(65)]) expect(handle(handlers.chiefDrop, { type: 'chiefDrop', id })).toBe(REFUSED)
  })

  it('forget is answered once it is done, with who could not be told yet', async () => {
    const { did, handlers } = acts()
    expect(await handle(handlers.chiefForget, { type: 'chiefForget' })).toEqual({ ok: true, later: ['Laptop'] })
    expect(did.forget).toHaveBeenCalledOnce()
    expect(handlers.chiefForget.answerMs).toBe(CHIEF_FORGET_MS)
  })

  // "Your own model" (part 9): what is set goes on as it came, and nothing that could carry a key elsewhere or break a header does.
  it('a mind set to their own model goes on as it was set, back to ours with null, and nothing that is not right', async () => {
    const { did, handlers } = acts(), key = 'sk-made-up-0123456789abcdef'
    expect(await handle(handlers.chiefOwnModel, { type: 'chiefOwnModel', mind: 'talk', url: 'https://models.example', model: 'their-talk', key })).toEqual({ ok: true })
    expect(await handle(handlers.chiefOwnModel, { type: 'chiefOwnModel', mind: 'think', url: 'https://models.example', model: 'their-think' })).toEqual({ ok: true })
    expect(await handle(handlers.chiefOwnModel, { type: 'chiefOwnModel', mind: 'ideas', gone: true })).toEqual({ ok: true })
    expect(did.own.mock.calls).toEqual([['talk', { url: 'https://models.example', model: 'their-talk', key }], ['think', { url: 'https://models.example', model: 'their-think' }], ['ideas', null]])
    for (const wrong of [{ mind: 'all', gone: true }, { mind: 'talk', url: 'http://models.example', model: 'm' }, { mind: 'talk', url: 'https://models.example/', model: 'm' },
      { mind: 'talk', url: 'https://models.example', model: 'm', key: `${key}\n` }, { mind: 'talk', url: 'https://models.example', model: 'm m' }]) {
      expect(await handle(handlers.chiefOwnModel, { type: 'chiefOwnModel', ...wrong })).toBe(REFUSED)
    }
    expect(did.own).toHaveBeenCalledTimes(3)
    did.own.mockRejectedValueOnce(new Error('NOT_SIGNED_IN'))
    expect(await handle(handlers.chiefOwnModel, { type: 'chiefOwnModel', mind: 'talk', gone: true })).toEqual({ ok: false })
  })

  it('the longest message fits, and the client waits past the devices\' own bound', () => {
    // A control letter is six bytes once escaped.
    const longest = { type: 'chiefSay', id: CHIEF_CLIP_ID_MAX, text: `a${'\u0001'.repeat(CHIEF_TEXT_MAX - 1)}`, answers: 'v'.repeat(64), about: 'd'.repeat(24), to: 'a'.repeat(47), voice: 'v'.repeat(64), ends: true }
    expect(Buffer.byteLength(JSON.stringify(longest))).toBeLessThanOrEqual(CHIEF_TEXT_MAX_BYTES)
    const most = '\u0001'.repeat(CHOICE_MAX), word = 'a'.repeat(64)
    const furthest = { type: 'chiefSend', agentId: 'a'.repeat(128), text: longest.text, machine: 'm'.repeat(128), decision: 'd'.repeat(24), about: { conversation: 's'.repeat(256), asked: word, screen: { id: 'q'.repeat(256), words: word }, read: Array(16).fill(word), option: most } }
    expect(Buffer.byteLength(JSON.stringify(furthest))).toBeLessThanOrEqual(CHIEF_SEND_MAX_BYTES)
    expect(CHOICE_MAX).toBe(CHOSEN_MAX)
    expect(SEND_WAIT_MS).toBeGreaterThan(CHIEF_SEND_MS)
    expect(KEYS_MAX).toBe(CHIEF_KEYS_MAX)
  })
})

describe.skipIf(process.platform === 'win32')('Chief\'s process and the devices, on a real socket', () => {
  async function both() {
    const dir = mkdtempSync('/tmp/hdc-')
    dirs.push(dir)
    const { did, handlers } = acts()
    const { chief, ended, logged } = chiefOf()
    const path = devicesListenerPath(dir)!
    const listener = await openDevicesListener({ path, handlers: { chief: chief.handler, ...handlers }, log: (line) => logged.push(line) })
    listeners.push(listener!)
    return { client: createChiefClient(dir), chief, did, ended, listener: listener!, logged, path }
  }
  const raw = (path: string, body: unknown): Promise<number> => new Promise((resolve, reject) => {
    const sent = request({ socketPath: path, agent: false, method: 'POST', path: '/' }, (res) => { res.resume().on('end', () => resolve(res.statusCode!)) })
    sent.on('error', reject)
    sent.end(JSON.stringify(body))
  })

  it('what the person says reaches Chief, and what Chief says and sends reaches the devices', async () => {
    const { client, chief, did } = await both()
    chief.pro(AWAKE)
    const lines: ChiefLine[] = []
    const row: ChiefRow = { id: 'd1', topic: 'Phone prices', agent: 'button edge' }
    await client.list([row], 'auto')
    const open = client.openChief((line) => lines.push(line))
    await vi.waitFor(() => expect(lines).toEqual([AWAKE]))
    // Said again as the stream opened.
    await vi.waitFor(() => expect(did.list.mock.calls).toEqual([[[row], 'auto'], [[row], 'auto']]))
    const said: ChiefLine[] = [{ heard: { id: 'v1', text: 'Mở cho mọi người đi.' } }, { touch: 'next', decision: 'd1' }, { over: 'tap' }]
    for (const line of said) chief.tell(line)
    await vi.waitFor(() => expect(lines).toEqual([AWAKE, ...said]))

    expect(await client.say({ id: 6, text: 'Sent!', ends: true })).toBe(true)
    expect(did.say).toHaveBeenLastCalledWith({ id: 6, text: 'Sent!', ends: true })
    expect(await client.say({ id: 7, text: 'Open it?', answers: 'v1', about: 'd1', ends: true })).toBe(true)
    expect(did.say).toHaveBeenLastCalledWith({ id: 7, text: 'Open it?', answers: 'v1', about: 'd1', ends: true })
    did.say.mockReturnValue(false)
    expect(await client.say({ id: 8, text: 'Hello.' })).toBe(false)
    await client.end()
    await client.end(true)
    expect(did.end.mock.calls).toEqual([[false, undefined], [true, undefined]])
    await client.keys(['a2', 'a1'])
    expect(did.keys).toHaveBeenLastCalledWith(['a2', 'a1'])
    did.send.mockResolvedValue({ ok: false, reason: 'It has a question open on its screen.' })
    expect(await client.send({ agentId: 'a1', text: 'Ship it.', decision: 'd1' })).toEqual({ ok: false, reason: 'It has a question open on its screen.' })
    expect(did.send).toHaveBeenLastCalledWith({ agentId: 'a1', text: 'Ship it.', decision: 'd1' })
    // The question on its screen that this answers, and the choice, which is whole or none.
    const its = { conversation: 's1', read: ['a1b2'] }, about = { ...its, option: 'Yes' }
    await client.send({ agentId: 'a1', text: 'Ship it.', decision: 'd1', about })
    expect(did.send).toHaveBeenLastCalledWith({ agentId: 'a1', text: 'Ship it.', decision: 'd1', about })
    await client.send({ agentId: 'a1', text: 'Ship it.', decision: 'd1', about: { ...its, option: 'a'.repeat(CHOICE_MAX + 1) } })
    expect(did.send).toHaveBeenLastCalledWith({ agentId: 'a1', text: 'Ship it.', decision: 'd1', about: its })
    open.close()
    await vi.waitFor(() => expect(chief.isOpen()).toBe(false))
  })

  it('409 is "not now": answered, and never counted as a message dropped', async () => {
    const { did, path } = await both()
    did.say.mockReturnValue(false)
    const clip = { type: 'chiefSay', id: 1, text: 'Hello.' }
    expect(await raw(path, clip)).toBe(409)
    did.say.mockReturnValue(true)
    expect(await raw(path, clip)).toBe(200)
    expect(await raw(path, { ...clip, id: 0 })).toBe(400)
    expect(await raw(path, { type: 'chiefList', rows: [] })).toBe(204)
  })

  it('the devices going is told to Chief as no Pro', async () => {
    const { client, chief, listener, ended } = await both()
    chief.pro(AWAKE)
    const lines: ChiefLine[] = []
    const open = client.openChief((line) => lines.push(line))
    await vi.waitFor(() => expect(lines).toEqual([AWAKE]))
    await listener.close()
    await vi.waitFor(() => expect(lines).toEqual([AWAKE, NONE]))
    expect(ended).toHaveBeenCalledOnce()
    open.close()
  })
})
