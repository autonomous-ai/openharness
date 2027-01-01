import { afterEach, describe, expect, it, vi } from 'vitest'

import type { About } from '../chief/types.js'
import { NOT_CONNECTED, NOT_LINKED } from '../device/deviceLink.js'
import { TERMINAL_LEASE_REFUSED } from '../lib/terminalTypes.js'
import { askedDigest } from '../chief/shared/saw.js'
import { createChiefSend, isAbout, REASONS, SEND_MS, type Became, type ChiefSendDeps, type Sent } from './chiefSend.js'
import { createChiefWords, type ChiefWordsDeps } from './chiefWords.js'

afterEach(() => { vi.useRealTimers() })

const ABOUT: About = { conversation: 's1', asked: 'a1b2', read: ['a1b2'] }
const TO = { agentId: 'a1', text: 'Open it to everyone.' }, SENT: Became = { ok: true, held: false }

describe('the person\'s words as a prompt', () => {
  const words = (over: Partial<ChiefWordsDeps> = {}) => {
    const deps = { outside: vi.fn<ChiefWordsDeps['outside']>(() => undefined), ended: vi.fn<ChiefWordsDeps['ended']>(), pane: vi.fn<ChiefWordsDeps['pane']>(() => undefined), elsewhere: vi.fn<ChiefWordsDeps['elsewhere']>(async () => SENT), waits: { isBehind: vi.fn(() => false), held: vi.fn(), fated: vi.fn() }, ...over }
    return { deps: vi.mocked(deps as ChiefWordsDeps), say: () => createChiefWords(deps)({ id: 's1', ...TO }) }
  }
  it.each<[string, Partial<ChiefWordsDeps>, Became]>([
    ['taken in a pane', { pane: async () => ({ end: 'reached' }) }, { ok: true, held: false }],
    ['held by the core', { pane: async () => ({ end: 'queued' }) }, { ok: true, held: true, follow: 'held' }],
    ['in the box of one at work: an end to its turn loses them', { pane: async () => ({ end: 'reached', reason: 'typed_mid_turn' }) }, { ok: true, held: false, follow: 'taken' }],
    ['never answered', { pane: async () => ({ end: 'unknown' }) }, { ok: false, reason: REASONS.unknown, unknown: true, follow: 'unknown' }],
    ['behind a question', { pane: async () => ({ end: 'refused', reason: 'question_open' }) }, { ok: false, reason: REASONS.question }],
    ['behind a question of a session it resumes', { pane: async () => ({ end: 'refused', reason: 'resume_open' }) }, { ok: false, reason: REASONS.question }],
    ['behind a permission', { pane: async () => ({ end: 'refused', reason: 'permission_open' }) }, { ok: false, reason: REASONS.permission }],
    ['behind a menu', { pane: async () => ({ end: 'refused', reason: 'menu_open' }) }, { ok: false, reason: REASONS.screen }],
    ['behind a draft', { pane: async () => ({ end: 'refused', reason: 'draft_open' }) }, { ok: false, reason: REASONS.draft }],
    ['typed, its Enter withheld', { pane: async () => ({ end: 'refused', reason: 'enter_withheld' }) }, { ok: false, reason: REASONS.draft }],
    ['behind words left in its box', { pane: async () => ({ end: 'refused', reason: 'left_in_box_unreadable' }) }, { ok: false, reason: REASONS.draft }],
    ['on a screen nobody could read', { pane: async () => ({ end: 'refused', reason: 'screen_unreadable' }) }, { ok: false, reason: REASONS.refused, again: true }],
    ['on a pane another held', { pane: async () => ({ end: 'refused', reason: TERMINAL_LEASE_REFUSED }) }, { ok: false, reason: REASONS.refused, again: true }],
    ['to an agent that is gone', { pane: async () => ({ end: 'refused', reason: 'agent_gone' }) }, { ok: false, reason: REASONS.gone }],
    ['to one whose engine went', { pane: async () => ({ end: 'refused', reason: 'runtime_gone_pre_paste' }) }, { ok: false, reason: REASONS.gone }],
    ['to one that was stopped', { pane: async () => ({ end: 'refused', reason: 'stopped' }) }, { ok: false, reason: REASONS.gone }],
    ['past what waits for it', { pane: async () => ({ end: 'refused', reason: 'queue_full' }) }, { ok: false, reason: REASONS.full }],
    ['refused for no reason given', { pane: async () => ({ end: 'refused' }) }, { ok: false, reason: REASONS.refused }],
    ['taken in another app', { outside: () => ({ ok: true }) }, { ok: true, held: false }],
    ['held for another app\'s turn to end', { outside: async () => ({ ok: true, queued: true }) }, { ok: true, held: true, follow: 'held' }],
    ['refused by another app, in its words', { outside: async () => ({ ok: false, message: 'Type in Orca for chats.', reason: 'x' }) }, { ok: false, reason: 'Type in Orca for chats.' }],
    ['refused by it with a reason alone', { outside: () => ({ ok: false, reason: 'it runs outside Harness' }) }, { ok: false, reason: 'it runs outside Harness' }],
    ['refused by it with no word', { outside: () => ({ ok: false }) }, { ok: false, reason: REASONS.refused }],
    ['to one with no pane', { elsewhere: async () => ({ ok: false, reason: REASONS.stopped }) }, { ok: false, reason: REASONS.stopped }],
  ])('%s', async (_name, over, want) => {
    expect(await words(over).say()).toEqual(want)
  })

  it('of Chief\'s own go to a pane that is told so, and to nobody who cannot say that he rests', async () => {
    const say = (over: Partial<ChiefWordsDeps>) => { const { deps } = words(over); return { deps, became: createChiefWords(deps)({ id: 's1', ...TO, rests: true }) } }
    const pane = say({ pane: vi.fn(async () => ({ end: 'reached' as const })) })
    expect(await pane.became).toEqual({ ok: true, held: false })
    expect(pane.deps.pane).toHaveBeenCalledWith('a1', TO.text, true, undefined)
    // They go now or not at all: neither behind others nor kept for later.
    expect(pane.deps.waits.isBehind).not.toHaveBeenCalled()
    for (const reason of ['not_resting', 'cancelled']) expect(await say({ pane: async () => ({ end: 'refused', reason }) }).became).toEqual({ ok: false, reason: REASONS.busy })
    const app = say({ outside: vi.fn(() => ({ ok: false as const, message: REASONS.busy })) })
    expect(await app.became).toEqual({ ok: false, reason: REASONS.busy })
    expect(app.deps.outside).toHaveBeenCalledWith('a1', TO.text, expect.any(Function), true)
    const cloud = say({})
    expect(await cloud.became).toEqual({ ok: false, reason: REASONS.busy })
    expect(cloud.deps.elsewhere).not.toHaveBeenCalled()
  })
  it('that the core holds are kept with what it makes of them, and those behind others are not handed to it', async () => {
    const send = { id: 's1', ...TO }, pane = vi.fn<ChiefWordsDeps['pane']>(async () => ({ end: 'queued' })), held = words({ pane })
    await held.say()
    expect(held.deps.waits.held).toHaveBeenCalledWith(send)
    pane.mock.calls[0]![3]!('refused', 'draft_open')
    expect(held.deps.waits.fated).toHaveBeenCalledWith('s1', 'refused', 'draft_open')
    const behind = words({ pane: vi.fn(async () => ({ end: 'reached' as const })), waits: { isBehind: () => true, held: vi.fn(), fated: vi.fn() } })
    expect(await behind.say()).toEqual({ ok: true, held: true, follow: 'held' })
    expect(behind.deps.pane).not.toHaveBeenCalled()
  })
  it('go one way alone, and an app tells what came of those it held under the send\'s id', async () => {
    const pane = words({ pane: vi.fn(async () => ({ end: 'reached' as const })) })
    await pane.say()
    expect(pane.deps.elsewhere).not.toHaveBeenCalled()
    let tell!: Parameters<ChiefWordsDeps['outside']>[2]
    const app = words({ outside: (_agentId, _text, told) => { tell = told; return { ok: true, queued: true } } })
    await app.say()
    expect(app.deps.pane).not.toHaveBeenCalled()
    tell({ ok: true })
    expect(app.deps.ended.mock.calls).toEqual([['s1', { ok: true }]])
  })
})

function setup(over: Partial<ChiefSendDeps> = {}) {
  const logged: string[] = []
  const deps = {
    here: () => 'm1', machineOf: () => 'm1', machine: () => ({ name: 'studio', off: false }),
    take: vi.fn<ChiefSendDeps['take']>(async () => SENT), ask: vi.fn<ChiefSendDeps['ask']>(async (_machine, chief) => 'ready' in chief ? READY : { became: SENT }),
    look: vi.fn<ChiefSendDeps['look']>(async () => ({ state: 'rests' })), plain: vi.fn<ChiefSendDeps['plain']>(async () => true),
    question: vi.fn<ChiefSendDeps['question']>(() => undefined), answer: vi.fn<ChiefSendDeps['answer']>(async () => true), press: vi.fn<ChiefSendDeps['press']>(async () => true),
    follow: vi.fn<ChiefSendDeps['follow']>(), wait: vi.fn<ChiefSendDeps['wait']>(() => true), waits: vi.fn<ChiefSendDeps['waits']>(() => false), taken: vi.fn(), log: (line: string) => { logged.push(line.replace(/ · \d+ms$/, ' · ms')) }, ...over,
  }
  return { deps: vi.mocked(deps as ChiefSendDeps), logged, send: createChiefSend(deps) }
}
const READY = { ready: true }
const ID = expect.stringMatching(/^[0-9a-f-]{36}$/)

describe('a word to stop', () => {
  const STOP = { ...TO, text: 'Please stop.', stops: true as const }
  it('goes as that to the computer its agent is on, and what came of it is told', async () => {
    const own = setup({ take: async () => ({ ok: true, held: false, stop: 'over' }) })
    expect(await own.send(STOP)).toEqual({ ok: true, held: false, stop: 'over' })
    expect(own.logged).toEqual(['[chief] send · taken · stop over · ms'])
    const far = setup({ ask: vi.fn(async (_machine, chief) => 'ready' in chief ? READY : { became: { ok: true, held: true, follow: 'held', inApp: 'Cursor' } }) })
    expect(await far.send({ ...STOP, machine: 'm2' })).toEqual({ ok: true, held: true, inApp: 'Cursor', id: ID })
    expect(far.deps.ask.mock.calls[1]![1]).toEqual({ send: { id: ID, ...STOP } })
    expect(far.logged).toEqual(['[chief] send · held · stop in app · ms'])
  })
  it('what another computer makes up of it is neither told nor logged', async () => {
    const far = setup({ ask: vi.fn(async (_machine, chief) => 'ready' in chief ? READY : { became: { ok: true, held: false, stop: 'their words', inApp: 7 } as never }) })
    expect(await far.send({ ...STOP, machine: 'm2' })).toEqual({ ok: true, held: false })
    expect(far.logged).toEqual(['[chief] send · taken · ms'])
  })
  it('that waits behind a question interrupts nothing once it goes', async () => {
    const { deps, send } = setup({ take: async () => ({ ok: false, reason: REASONS.question }) })
    expect(await send(STOP)).toEqual({ ok: true, held: true, asks: true, id: ID })
    expect(deps.wait.mock.calls[0]![0]).not.toHaveProperty('stops')
  })
  describe('to a computer whose Harness knows nothing of Chief', () => {
    const older = (over: Partial<ChiefSendDeps>) => setup({ ask: async () => ({ error: 'BAD_REQUEST' }), ...over })
    const asked = [{ ask: STOP.text }]
    it('presses the Stop that it has, and the words come once its agent rests', async () => {
      vi.useFakeTimers()
      let isOver = false
      const { deps, send } = older({ look: vi.fn(async () => (isOver ? { state: 'rests' as const, asked } : { state: 'working' as const })), press: vi.fn(async () => { isOver = true; return true }) })
      deps.plain.mockImplementation(async () => { expect(isOver).toBe(true); return true })
      const sent = send({ ...STOP, machine: 'm2' })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await sent).toEqual({ ok: true, held: false, stop: 'over' })
      expect(deps.press).toHaveBeenCalledWith('a1')
    })
    it('says that it did not stop, and presses nothing for other words or for one at rest', async () => {
      const on = older({ look: async () => ({ state: 'working' }), press: async () => false })
      expect(await on.send({ ...STOP, machine: 'm2' })).toEqual({ ok: true, held: true, stop: 'on', id: ID })
      const other = older({ look: async () => ({ state: 'working' }) })
      await other.send({ ...TO, machine: 'm2' })
      expect(other.deps.press).not.toHaveBeenCalled()
      const rests = older({ look: async () => ({ state: 'rests', asked }) })
      expect(await rests.send({ ...STOP, machine: 'm2' })).toEqual({ ok: true, held: false })
      expect(rests.deps.press).not.toHaveBeenCalled()
    })
  })
})

describe('what became of words Chief sends', () => {
  it('is said by the computer the agent is on, which is told what they answer', async () => {
    const own = setup()
    expect(await own.send({ ...TO, decision: 'd1', about: ABOUT })).toEqual(SENT)
    expect(own.deps.take.mock.calls).toEqual([[{ id: ID, ...TO, decision: 'd1', about: ABOUT }]])
    expect(own.deps.ask).not.toHaveBeenCalled()
    const far = setup()
    expect(await far.send({ ...TO, machine: 'm2', about: ABOUT })).toEqual(SENT)
    expect(far.deps.ask.mock.calls).toEqual([['m2', { ready: true }, expect.any(Number)], ['m2', { send: { id: ID, ...TO, about: ABOUT } }, expect.any(Number)]])
    expect(far.deps.take).not.toHaveBeenCalled()
  })

  it.each<[Became, Sent]>([
    [{ ok: true, held: true, follow: 'held' }, { ok: true, held: true, id: ID }],
    [{ ok: true, held: false, follow: 'taken' }, { ok: true, held: false }],
    [{ ok: false, reason: REASONS.unknown, unknown: true, follow: 'unknown' }, { ok: false, reason: REASONS.unknown, unknown: true, id: ID }],
    [{ ok: false, reason: REASONS.unknown, unknown: true }, { ok: false, reason: REASONS.unknown, unknown: true }],
    [{ ok: false, reason: REASONS.closed, over: 'closed' }, { ok: false, reason: REASONS.closed, over: 'closed' }],
  ])('%j is followed where they went as a prompt, and lights the Pro green once they are taken', async (became, want) => {
    const before = Date.now(), { deps, logged, send } = setup({ take: async () => became })
    expect(await send(TO)).toEqual(want)
    expect(deps.follow.mock.calls).toEqual(became.follow ? [[{ ...TO, id: ID, machine: 'm1' }, { at: expect.any(Number), said: became.follow }]] : [])
    for (const [, { at }] of deps.follow.mock.calls) expect(at).toBeGreaterThanOrEqual(before)
    expect(deps.taken.mock.calls).toEqual(want.ok && !want.held ? [[TO]] : [])
    // By a fixed word, never what an app or a computer said of itself, and no digest.
    expect(logged).toEqual([expect.stringMatching(/^\[chief\] send · (held|taken|refused · (unknown|closed)) · ms$/)])
  })

  it('that nobody answers is over while the light still thinks: it may have arrived', async () => {
    vi.useFakeTimers()
    const { deps, send } = setup({ take: () => new Promise(() => {}) })
    let answer: Sent | undefined
    void send(TO).then((one) => { answer = one })
    // The words to hear and the answer to say have to fit in the Pro's minute with it.
    await vi.advanceTimersByTimeAsync(SEND_MS - 1)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toEqual({ ok: false, reason: REASONS.unknown, unknown: true, id: ID })
    expect(SEND_MS).toBeLessThanOrEqual(45_000)
    expect(deps.taken).not.toHaveBeenCalled()
    await setup().send(TO)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is no order that waits for a question found after that: they were told that nobody knows', async () => {
    vi.useFakeTimers()
    const { deps, send } = setup({ take: () => new Promise((done) => { setTimeout(() => done({ ok: false, reason: REASONS.question }), SEND_MS + 1_000) }) })
    const sent = send(TO)
    await vi.advanceTimersByTimeAsync(SEND_MS + 2_000)
    expect(await sent).toMatchObject({ ok: false, unknown: true })
    expect(deps.wait).not.toHaveBeenCalled()
  })
})

// "Tell Docs to stop" was typed into "Delete them?" on its screen (2026-12-30).
describe('an order for an agent that asks something on its screen', () => {
  const ASKS: Became = { ok: false, reason: REASONS.question }
  it.each<[string, Partial<ChiefSendDeps>, { machine?: string; decision?: string }]>([
    ['here', { take: async () => ASKS }, {}], ['of an idea of Chief\'s own', { take: async () => ASKS }, { decision: 'd1' }],
    ['at another computer', { ask: async (_machine, chief) => ('ready' in chief ? READY : { became: ASKS }) }, { machine: 'm2' }],
  ])('waits until that is over, %s', async (_name, over, more) => {
    const { deps, logged, send } = setup(over)
    expect(await send({ ...TO, ...more })).toEqual({ ok: true, held: true, asks: true, id: ID })
    expect(deps.wait.mock.calls).toEqual([[{ ...TO, machine: 'm1', ...more, id: ID }]])
    expect([deps.follow.mock.calls, deps.taken.mock.calls, logged]).toEqual([[], [], ['[chief] send · waits · ms']])
  })
  it('is refused where it takes a permission, or where too many wait, and an answer never waits', async () => {
    const no = setup({ take: async () => ({ ok: false, reason: REASONS.permission }) }), answer = setup({ take: async () => ASKS })
    expect([await no.send(TO), await answer.send({ ...TO, about: ABOUT })]).toEqual([{ ok: false, reason: REASONS.permission }, { ok: false, reason: REASONS.question }])
    for (const { deps } of [no, answer]) expect(deps.wait).not.toHaveBeenCalled()
    expect(await setup({ take: async () => ASKS, wait: () => false }).send(TO)).toEqual({ ok: false, reason: REASONS.full })
  })
  it('waits behind one that waits already, and an answer does not', async () => {
    const { deps, send } = setup({ waits: (agentId) => agentId === 'a1' })
    expect(await send(TO)).toEqual({ ok: true, held: true, asks: true, id: ID })
    expect([deps.wait.mock.calls, deps.take.mock.calls]).toEqual([[[{ ...TO, machine: 'm1', id: ID }]], []])
    expect([await send({ ...TO, about: ABOUT }), await send(TO, 'w0')]).toEqual([SENT, SENT])
  })
  it('waits on where its computer cannot be reached just then, and is given up where that takes none', async () => {
    const off = { ok: true, held: true, asks: true, id: 'w0' }, far = { ...TO, machine: 'm2' }
    expect(await setup({ machine: () => ({ name: 'studio', off: true }) }).send(far, 'w0')).toEqual(off)
    expect(await setup({ ask: async () => { throw new Error(NOT_CONNECTED) } }).send(far, 'w0')).toEqual(off)
    expect(await setup({ ask: async () => { throw new Error(NOT_LINKED) } }).send(far, 'w0')).toEqual({ ok: false, reason: 'studio is not linked to this computer.' })
  })
  it('is sent anew each time it is tried, waits on under the one id they were told, and has its end under that alone', async () => {
    const setups = ([ASKS, { ok: true, held: true, follow: 'held' }, { ok: false, reason: REASONS.unknown, unknown: true, follow: 'unknown' }, SENT, { ok: true, held: false, follow: 'taken' }] as Became[]).map((became) => setup({ take: vi.fn(async () => became) }))
    expect(await Promise.all(setups.map(({ send }) => send(TO, 'w0')))).toEqual([{ ok: true, held: true, asks: true, id: 'w0' }, { ok: true, held: true, id: 'w0' }, { ok: false, reason: REASONS.unknown, unknown: true, id: 'w0' }, SENT, { ok: true, held: true, isTyped: true, id: 'w0' }])
    for (const { deps } of setups) expect([deps.take.mock.calls, deps.wait.mock.calls, deps.follow.mock.calls]).toEqual([[[{ ...TO, id: ID }]], [], []])
  })
})

describe('between two computers', () => {
  const far = { ...TO, machine: 'm2' }
  /** It is there, and is never heard of again once the words went. */
  const silent: ChiefSendDeps['ask'] = async (_machine, chief) => { if ('ready' in chief) return READY; throw new Error('the lane closed') }
  it('an answer that is lost is asked for by its id, and the words go once', async () => {
    vi.useFakeTimers()
    const { deps, send } = setup()
    deps.ask.mockResolvedValueOnce(READY).mockRejectedValueOnce(new Error('notice_post timed out')).mockResolvedValueOnce({ pending: true }).mockResolvedValueOnce({ became: SENT })
    const sent = send(far)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await sent).toEqual(SENT)
    const [, [, first]] = deps.ask.mock.calls, { id } = (first as { send: { id: string } }).send
    expect(deps.ask.mock.calls.map(([, chief]) => chief).slice(2)).toEqual([{ became: id }, { became: id }])
  })

  it('that says nothing more leaves nobody knowing, and it is followed', async () => {
    vi.useFakeTimers()
    const { deps, send } = setup({ ask: vi.fn(silent) })
    const sent = send(far)
    await vi.advanceTimersByTimeAsync(SEND_MS)
    expect(await sent).toEqual({ ok: false, reason: REASONS.unknown, unknown: true, id: ID })
    expect(deps.follow).toHaveBeenCalledOnce()
    expect(vi.mocked(deps.ask).mock.calls.filter(([, chief]) => 'send' in chief)).toHaveLength(1)
  })

  it('an answer that nobody knows of is not looked for among the prompts: it may stand on a screen', async () => {
    vi.useFakeTimers()
    const { deps, send } = setup({ ask: vi.fn(silent) })
    const sent = send({ ...far, about: ABOUT })
    await vi.advanceTimersByTimeAsync(SEND_MS)
    expect(await sent).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
    expect(deps.follow).not.toHaveBeenCalled()
  })

  it('one that is starting is waited for, and the words go once it is there', async () => {
    vi.useFakeTimers()
    const { deps, send } = setup()
    deps.ask.mockRejectedValueOnce(new Error('NOT_READY'))
    const sent = send(far)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await sent).toEqual(SENT)
    expect(deps.ask.mock.calls.map(([, chief]) => Object.keys(chief)[0])).toEqual(['ready', 'ready', 'send'])
  })

  it.each<[string, Partial<ChiefSendDeps>, string]>([
    ['off', { machine: () => ({ name: 'studio', off: true }) }, 'studio is off.'],
    ['not linked', { ask: async () => { throw new Error(NOT_LINKED) } }, 'studio is not linked to this computer.'],
    ['not to be reached', { ask: async () => { throw new Error(NOT_CONNECTED) } }, 'studio cannot be reached now.'],
    ['gone since it was last heard', { ask: async () => { throw new Error('notice_post timed out') } }, 'studio cannot be reached now.'],
  ])('one that is %s is named, and nothing was sent', async (_name, over, reason) => {
    expect(await setup(over).send(far)).toEqual({ ok: false, reason })
  })
})

// Two agents on a computer with an ordinary Harness "did not get" what they were told, though a dial's words get there (2026-12-31).
describe('to a computer whose Harness knows nothing of Chief', () => {
  const far = { ...TO, machine: 'm2' }
  const plainly = (over: Partial<ChiefSendDeps> = {}) => { vi.useFakeTimers(); return setup({ ask: async () => { throw new Error('BAD_REQUEST') }, ...over }) }
  const became = async (sent: Promise<Sent>): Promise<Sent> => { await vi.advanceTimersByTimeAsync(20_000); return sent }
  it.each(['BAD_REQUEST', 'UNSUPPORTED', 'NOT_ALLOWED'])('they go as a dial\'s do (%s), once, and are there as they stand in its conversation', async (code) => {
    let n = 0
    const { deps, send } = plainly({ ask: async () => { throw new Error(code) }, look: vi.fn(async () => ({ state: n ? 'working' as const : 'rests' as const, asked: n++ > 2 ? [{ ask: 'Open it to\neveryone.' }] : [] })) })
    expect(await became(send(far))).toEqual({ ok: true, held: false })
    expect(deps.plain.mock.calls).toEqual([['a1', TO.text]])
    expect(deps.taken).toHaveBeenCalledOnce()
  })
  it('one at work has them later, and that is followed', async () => {
    const { deps, send } = plainly({ look: async () => ({ state: 'working' }) })
    expect(await became(send(far))).toEqual({ ok: true, held: true, id: ID })
    expect(deps.follow).toHaveBeenCalledWith({ ...far, id: ID }, { at: expect.any(Number), said: 'held' })
  })
  it('where they never show nobody knows, and that is followed', async () => {
    const { deps, send } = plainly({ look: async () => ({ state: 'rests', asked: [{ ask: 'Something else.' }] }) })
    expect(await became(send(far))).toEqual({ ok: false, reason: REASONS.unknown, unknown: true, id: ID })
    expect(deps.plain).toHaveBeenCalledOnce()
  })
  it.each([['draft', REASONS.draft], ['stopped', REASONS.stopped], ['gone', REASONS.gone]] as const)('nothing goes to one that is as %s', async (state, reason) => {
    const { deps, send } = plainly({ look: async () => ({ state }) })
    expect(await became(send(far))).toEqual({ ok: false, reason })
    expect(deps.plain).not.toHaveBeenCalled()
  })
  it('nor where its computer cannot be asked, or has no way for them', async () => {
    const one = plainly({ look: async () => undefined })
    expect(await became(one.send(far))).toEqual({ ok: false, reason: 'studio cannot be reached now.' })
    expect(one.deps.plain).not.toHaveBeenCalled()
    expect(await became(plainly({ plain: async () => false }).send(far))).toEqual({ ok: false, reason: REASONS.refused })
  })
  describe('that asks something on its screen', () => {
    const open = { requestId: 'q1', questions: [{ key: 'k', q: 'Which colour?', options: ['Blue', 'Green'], canText: true }], permission: false }
    const about: About = { conversation: 's1', read: [], screen: { id: 'q1', words: askedDigest('Which colour?', ['Blue', 'Green']) }, option: 'Green' }
    const asks = (over: Partial<ChiefSendDeps> = {}) => { let n = 0; return plainly({ look: async () => ({ state: n++ < 2 ? 'waits' : 'working' }), question: () => open, ...over }) }
    it('their answer is given as a dial gives one, and is there once that question is gone', async () => {
      const { deps, send } = asks()
      expect(await became(send({ ...far, text: 'The green one.', about }))).toEqual({ ok: true, held: false })
      expect(deps.answer.mock.calls).toEqual([['a1', expect.objectContaining({ requestId: 'q1', answers: { k: 'Green' } })]])
      expect(deps.plain).not.toHaveBeenCalled()
    })
    it('no word goes into a permission, nor one to another question than they heard', async () => {
      const permission = asks({ question: () => ({ ...open, permission: true }) }), other = asks({ question: () => ({ ...open, requestId: 'q2', questions: [{ ...open.questions[0], q: 'Which size?' }] }) })
      expect(await became(permission.send({ ...far, about }))).toEqual({ ok: false, reason: REASONS.permission })
      expect(await became(other.send({ ...far, about }))).toEqual({ ok: false, reason: REASONS.changed, over: 'changed' })
      for (const { deps } of [permission, other]) expect([deps.answer.mock.calls, deps.plain.mock.calls]).toEqual([[], []])
    })
    it('the same question under another id is that question', async () => {
      const { deps, send } = asks({ question: () => ({ ...open, requestId: 'q9' }) })
      expect(await became(send({ ...far, about }))).toEqual({ ok: true, held: false })
      expect(deps.answer).toHaveBeenCalledOnce()
    })
    it('an order waits until that is over, as anywhere', async () => {
      const { deps, send } = asks()
      expect(await became(send(far))).toEqual({ ok: true, held: true, asks: true, id: ID })
      expect(deps.plain).not.toHaveBeenCalled()
    })
  })
})

it('what an answer is held to is digests of so many letters', () => {
  for (const its of [ABOUT, { ...ABOUT, conversation: '' }, { ...ABOUT, screen: { words: '' } }, { ...ABOUT, option: 'Yes' }]) expect(isAbout(its)).toBe(true)
  for (const not of [undefined, {}, { ...ABOUT, option: 'a'.repeat(1_001) }, { ...ABOUT, option: '' }, { ...ABOUT, conversation: undefined }, { ...ABOUT, read: 'a' }, { ...ABOUT, read: ['x'.repeat(65)] }, { ...ABOUT, read: Array(17).fill('a') }, { ...ABOUT, screen: { id: 7 } }]) expect(isAbout(not)).toBe(false)
})
