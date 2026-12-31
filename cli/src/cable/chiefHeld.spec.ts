import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChiefLine } from '../chief/types.js'
import type { Sent } from './chiefSend.js'
import { ChiefHeld, endOf, LOST, type ChiefHeldDeps, type Seen } from './chiefHeld.js'

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-29T10:20:30+07:00') }) })
afterEach(() => { vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const WORDS = 'Yes, open it.\nBut not to Europe.'
type Prompt = { ask: string; at?: number }
function setup(over: Partial<ChiefHeldDeps> = {}) {
  /** What the agent does, and everything it was ever asked. */
  const agent = { state: 'working' as Seen['state'], asked: [] as Prompt[] | undefined, isPart: false, isOff: false, isComing: false }
  const chief = { isThere: true }
  const told: ChiefLine[] = [], logged: string[] = []
  const sent: string[] = [], send = vi.fn<ChiefHeldDeps['send']>(async ({ text }) => { sent.push(text); return { ok: true, held: false } })
  const deps: ChiefHeldDeps = {
    send,
    file: join(mkdtempSync(join(tmpdir(), 'chief-held-')), 'chief-held.json'), here: () => 'm1',
    look: vi.fn(async (_machine: string, _agentId: string, since: number) => agent.isOff ? undefined
      : { state: agent.state, ...(agent.asked && { asked: agent.asked.filter(({ at }) => at === undefined || at >= since) }), ...(agent.isPart && { isPart: true as const }), ...(agent.isComing && { coming: true as const }) }),
    tell: (line) => { if (chief.isThere) told.push(line); return chief.isThere }, log: (line) => { logged.push(line) }, ...over,
  }
  let held = new ChiefHeld(deps)
  /** It is asked [ask] now, or [ago] ms before. */
  const asks = (ask: string, ago = 0) => { agent.asked!.push({ ask, at: Date.now() - ago }) }
  return {
    get held() { return held }, agent, asks, chief, deps, told, logged, sent, send,
    /** The devices start again, Harness here with them: the file is all there is. */
    restart: () => { held.stop(); held = new ChiefHeld(deps) },
    follow: (more: Partial<Parameters<ChiefHeld['follow']>[0]> = {}) => {
      const id = randomUUID()
      held.follow({ id, agentId: 'a1', machine: 'm1', words: WORDS, at: Date.now(), said: 'held', ...more })
      return id
    },
  }
}

describe('words an agent did not have yet', () => {
  it('are told to be taken once they stand in its conversation, and once', async () => {
    const { asks, deps, follow, logged, told } = setup()
    const id = follow({ machine: 'm2' })
    asks('Something else')
    await pass(60_000)
    expect(told).toEqual([])
    expect(deps.look).toHaveBeenLastCalledWith('m2', 'a1', new Date('2026-12-29T10:20:29+07:00').getTime())
    asks('Yes, open it.\nBut not to Europe.')
    await pass(5_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: true } }])
    await pass(600_000)
    expect(told).toHaveLength(1)
    expect(logged).toEqual(['[chief] held · taken after 65s'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('are not lost while they wait there: neither by its rest nor by what else it was asked; one that is gone is', async () => {
    const { agent, asks, follow, told } = setup()
    const id = follow()
    Object.assign(agent, { state: 'rests', isComing: true })
    for (const other of ['One', 'Two', 'Three', 'Four']) asks(other)
    await pass(10 * 60_000)
    expect(told).toEqual([])
    // Half a minute from when they wait no more.
    agent.isComing = false
    agent.asked = []
    await pass(29_000)
    expect(told).toEqual([])
    agent.isComing = true
    agent.state = 'gone'
    await pass(30_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.gone } }])
  })

  it('that it was asked before too are not taken by that: "Yes." is said again and again', async () => {
    const { agent, asks, follow, told } = setup()
    asks('Yes.', 5_000)
    const id = follow({ words: 'Yes.' })
    agent.state = 'rests'
    await pass(40_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.rested, again: true } }])
  })

  it('count as taken in one prompt with others, from the start of a line on; not when they are only said in it', async () => {
    const { agent, asks, follow, told } = setup()
    asks('The others say: Yes, open it. But not to Europe.')
    const id = follow()
    agent.state = 'waits'
    await pass(30_000)
    expect(told).toEqual([])
    asks('First this.\nYes, open it. But not to Europe. And tell me.')
    await pass(5_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: true } }])
  })

  it('are lost once it rests without them for half a minute, and no sooner: they may be on their way', async () => {
    const { agent, follow, told } = setup()
    const id = follow()
    agent.state = 'rests'
    await pass(30_000)
    // It went on, or somebody types there: the half minute begins anew.
    agent.state = 'draft'
    await pass(5_000)
    agent.state = 'rests'
    await pass(30_000)
    expect(told).toEqual([])
    await pass(10_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.rested, again: true } }])
  })

  it('are not known to be lost where its conversation was not read back to them: it may have begun another since', async () => {
    const { agent, follow, told } = setup()
    const id = follow()
    Object.assign(agent, { state: 'rests', isPart: true })
    await pass(60_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.unknown, unknown: true } }])
  })

  it('are lost on an agent that never rests once it took three later ones: one or two may have been before them', async () => {
    const { asks, follow, told } = setup()
    const id = follow()
    asks('One.')
    asks('Two.')
    await pass(120_000)
    expect(told).toEqual([])
    asks('Three.')
    await pass(25_000)
    expect(told).toEqual([])
    await pass(10_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.passed, again: true } }])
  })

  it.each(['stopped', 'gone'] as const)('are lost with an agent that is %s, unless it had them', async (end) => {
    const { agent, follow, told } = setup()
    const id = follow()
    agent.state = end
    await pass(5_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST[end] } }])
    const had = setup()
    const taken = had.follow()
    had.asks(WORDS)
    had.agent.state = end
    await pass(5_000)
    expect(had.told).toEqual([{ sent: { id: taken, agentId: 'a1', ok: true } }])
  })

  it('wait on while its computer is away, a day at most', async () => {
    const { agent, deps, follow, told } = setup()
    const id = follow()
    agent.isOff = true
    await pass(10 * 60_000)
    expect(told).toEqual([])
    // Every 5 s at first, every half minute after three.
    expect(vi.mocked(deps.look).mock.calls.length).toBeLessThan(55)
    await pass(24 * 3_600_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.late, unknown: true } }])
  })
})

describe('what is told of them', () => {
  /** What Chief hears of words it was told [said] of, that end so. */
  const heard = async (said: 'held' | 'taken' | 'unknown', end: (one: ReturnType<typeof setup>) => void) => {
    const one = setup()
    one.follow({ said })
    one.agent.state = 'rests'
    end(one)
    await pass(45_000)
    // Over, told or not.
    expect(vi.getTimerCount()).toBe(0)
    return one.told.map((line) => 'sent' in line && (line.sent.ok || line.sent.reason))
  }

  it('is no more than it said already', async () => {
    const taken = (one: ReturnType<typeof setup>) => one.asks(WORDS), lost = () => {}
    const cannotSay = (one: ReturnType<typeof setup>) => { one.agent.asked = undefined }, hasNoTimes = (one: ReturnType<typeof setup>) => { one.agent.asked = [{ ask: WORDS }] }
    expect(await heard('held', taken)).toEqual([true])
    expect(await heard('unknown', taken)).toEqual([true])
    expect(await heard('taken', taken)).toEqual([])
    for (const said of ['held', 'unknown', 'taken'] as const) expect(await heard(said, lost)).toEqual([LOST.rested])
    // Nobody can say whether they came. That was the answer already, but where they were promised.
    for (const unsure of [cannotSay, hasNoTimes]) {
      expect(await heard('held', unsure)).toEqual([LOST.unknown])
      expect(await heard('unknown', unsure)).toEqual([])
      expect(await heard('taken', unsure)).toEqual([])
    }
  })

  it('of one that was stopped, and whose conversation cannot be read, is that nobody knows', async () => {
    expect(await heard('held', ({ agent }) => { agent.state = 'stopped'; agent.asked = undefined })).toEqual([LOST.unknown])
  })
})

describe('over a restart', () => {
  it('of Harness they are followed on, and none of their words are on disk', async () => {
    const { asks, deps, follow, restart, told } = setup()
    const id = follow()
    expect(readFileSync(deps.file, 'utf8')).not.toMatch(/Europe|open/)
    restart()
    asks(WORDS)
    await pass(5_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: true } }])
    expect(JSON.parse(readFileSync(deps.file, 'utf8'))).toEqual({ held: [] })
  })

  // An answer that was being typed as Harness started again, and the agent worked on for hours.
  it('of Harness, on an agent that works on they are lost with its next prompt: nothing here holds them any more', async () => {
    const { asks, follow, restart, told } = setup()
    const id = follow()
    await pass(8_000)
    restart()
    await pass(120_000)
    expect(told).toEqual([])
    asks('Another.')
    await pass(65_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.restart, again: true } }])
  })

  it('of Harness, words left in its box are sent by nobody; one at work elsewhere waits as before', async () => {
    const { agent, follow, restart, told } = setup()
    const id = follow(), far = follow({ agentId: 'a2', machine: 'm2' })
    restart()
    agent.state = 'draft'
    await pass(65_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.restart, again: true } }])
    agent.state = 'rests'
    await pass(65_000)
    expect(told.slice(1)).toEqual([{ sent: { id: far, agentId: 'a2', ok: false, reason: LOST.rested, again: true } }])
  })

  it('of Harness, what waited in it for another app is lost with it', () => {
    const one = setup()
    const id = one.follow({ machine: undefined })
    one.restart()
    one.held.came()
    expect(one.told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.restart } }])
  })

  it('of Chief, what came of them meanwhile is told once it is there', async () => {
    const one = setup()
    const id = one.follow()
    one.chief.isThere = false
    one.agent.state = 'gone'
    await pass(5_000)
    expect([one.told, one.logged]).toEqual([[], ['[chief] held · lost after 5s · to be told']])
    one.held.came()
    one.chief.isThere = true
    one.held.came()
    one.held.came()
    expect(one.told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.gone } }])
    expect(one.logged).toHaveLength(1)
  })
})

describe('what is kept', () => {
  it('is what another app tells the end of, by its id, and nothing once everything is forgotten', async () => {
    const one = setup()
    const id = one.follow({ machine: undefined })
    one.held.ended('another', { ok: true })
    one.held.ended(id, { ok: false, reason: LOST.busy })
    expect(one.told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.busy } }])
    one.follow()
    one.agent.state = 'gone'
    one.held.forget(Date.now())
    await pass(60_000)
    expect(one.told).toHaveLength(1)
    expect(JSON.parse(readFileSync(one.deps.file, 'utf8'))).toEqual({ held: [] })
  })

  it('that is forgotten while it is looked at is told of no more', async () => {
    let seen!: (seen: Seen) => void
    const one = setup({ look: () => new Promise((resolve) => { seen = resolve }) })
    one.follow()
    await pass(5_000)
    one.held.forget(Date.now())
    seen({ state: 'gone' })
    await pass(0)
    expect(one.told).toEqual([])
  })

  it('was sent after the forgetting, which this computer heard of later: it is followed on', async () => {
    const one = setup(), until = Date.now()
    one.follow({ at: until })
    const id = one.follow({ at: until + 1 })
    one.agent.state = 'gone'
    one.held.forget(until)
    await pass(60_000)
    expect(one.told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: expect.any(String) } }])
  })

  it('is bounded, read back whole or not at all, and followed in memory when it cannot be written', async () => {
    const one = setup()
    for (let n = 0; n < 51; n++) one.follow({ agentId: `a${n}` })
    const { held } = JSON.parse(readFileSync(one.deps.file, 'utf8')) as { held: Array<{ agentId: string }> }
    expect(held.map(({ agentId }) => agentId)).toEqual(Array.from({ length: 50 }, (_, n) => `a${n + 1}`))
    writeFileSync(one.deps.file, JSON.stringify({ held: [{ id: 1 }, null, held[0]] }))
    one.agent.state = 'gone'
    one.restart()
    await pass(5_000)
    expect(one.told).toEqual([{ sent: { id: expect.any(String), agentId: 'a1', ok: false, reason: LOST.gone } }])
    const nowhere = setup({ file: join(tmpdir(), 'no', 'such', 'folder', 'x.json') })
    const id = nowhere.follow()
    nowhere.agent.state = 'gone'
    await pass(5_000)
    expect(nowhere.told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.gone } }])
    expect(nowhere.logged[0]).toMatch(/^\[chief\] held not kept · \w+$/)
  })

  it('goes on when a look fails', async () => {
    const { follow, logged, told } = setup({ look: vi.fn(async (): Promise<Seen> => ({ state: 'gone' })).mockRejectedValueOnce(new Error('x')) })
    follow()
    await pass(5_000)
    expect([told, logged]).toEqual([[], ['[chief] held · Error']])
    await pass(5_000)
    expect(told).toHaveLength(1)
  })

  it('is told by a dial\'s own lines for another app', () => {
    expect(endOf({ kind: 'queued', name: 'api' })).toBeUndefined()
    expect(endOf({ kind: 'sent', name: 'api' })).toEqual({ ok: true })
    expect([endOf({ kind: 'replaced' }), endOf({ kind: 'stayed_busy', name: 'api' }), endOf({ kind: 'no_answer', name: 'api' }), endOf({ kind: 'refused', app: 'orca' })].map((end) => end?.reason))
      .toEqual([LOST.replaced, LOST.busy, LOST.unknown, LOST.refused])
    // Only what surely never got there may go again, and nothing that newer words took the place of.
    expect([endOf({ kind: 'stayed_busy', name: 'api' }), endOf({ kind: 'no_answer', name: 'api' }), endOf({ kind: 'replaced' })].map((end) => [end?.again, end?.unknown])).toEqual([[true, undefined], [undefined, true], [undefined, undefined]])
  })
})

describe('an order for an agent that asks something on its screen', () => {
  let made = 0
  const waits = (held: ChiefHeld, words: { agentId: string; machine: string; text: string }): string | undefined => { const id = `w${++made}`; return held.wait({ id, ...words }) ? id : undefined }
  const STOP = { agentId: 'a1', machine: 'm2', text: 'Stop.' }
  it('waits, goes by itself once that is answered, and is told as taken', async () => {
    const { agent, held, logged, sent, send, told } = setup()
    agent.state = 'waits'
    const id = waits(held, STOP)
    await pass(10 * 60_000)
    held.closed('a1')
    await pass(0)
    expect([sent, told]).toEqual([[], []])
    agent.state = 'working'
    held.closed('a2')
    await pass(0)
    expect(sent).toEqual([])
    held.closed('a1')
    await pass(0)
    expect(send.mock.calls).toEqual([[STOP, id]])
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: true } }])
    await pass(600_000)
    expect([sent, told.length, vi.getTimerCount()]).toEqual([['Stop.'], 1, 0])
    expect(logged.join()).not.toContain('Stop')
  })
  it('goes too where nobody said that the question is gone', async () => {
    const { agent, held, sent } = setup()
    agent.state = 'waits'
    waits(held, STOP)
    await pass(10_000)
    agent.state = 'rests'
    await pass(5_000)
    expect(sent).toEqual(['Stop.'])
  })
  it('waits on where it asks the next thing by then', async () => {
    const { agent, held, sent, send, told } = setup()
    agent.state = 'waits'
    const id = waits(held, STOP)
    agent.state = 'working'
    send.mockResolvedValueOnce({ ok: true, held: true, asks: true, id })
    held.closed('a1')
    await pass(0)
    expect([send.mock.calls.length, told]).toEqual([1, []])
    held.closed('a1')
    await pass(0)
    expect([sent, told]).toEqual([['Stop.'], [{ sent: { id, agentId: 'a1', ok: true } }]])
  })
  it('goes nowhere once they dropped it', async () => {
    const { agent, held, sent, told } = setup()
    agent.state = 'waits'
    const id = waits(held, STOP)!, other = waits(held, { ...STOP, text: 'Then the page.' })
    // What it has not, another computer may have.
    expect([await held.drop(id), await held.drop(id), await held.drop('nobody')]).toEqual([true, undefined, undefined])
    agent.state = 'rests'
    await pass(5_000)
    expect([sent, told]).toEqual([['Then the page.'], [{ sent: { id: other, agentId: 'a1', ok: true } }]])
  })
  it('goes before those said after it, each as the one before it has gone', async () => {
    const { agent, held, sent, told } = setup()
    agent.state = 'waits'
    waits(held, STOP)
    waits(held, { ...STOP, agentId: 'a2', text: 'Of another.' })
    expect([held.waits('a1'), held.waits('a3')]).toEqual([true, false])
    // Its question is over by now, and nobody had said so.
    agent.state = 'working'
    waits(held, { ...STOP, text: 'Go on, all is well.' })
    await pass(0)
    expect(sent).toEqual(['Stop.', 'Go on, all is well.'])
    expect([told.length, held.waits('a1')]).toEqual([2, false])
  })
  it('is written nowhere any more once this process ends: the next one tells of those that waited', async () => {
    const all = setup()
    let land = (_: Sent): void => {}
    all.send.mockImplementationOnce(() => new Promise((resolve) => { land = resolve }))
    all.agent.state = 'waits'
    const ids = [waits(all.held, STOP), waits(all.held, { ...STOP, text: 'Then the page.' })]
    all.agent.state = 'working'
    all.held.closed('a1')
    await pass(0)
    all.held.stop()
    land({ ok: true, held: true, asks: true, id: 'x' })
    await pass(0)
    const { held } = JSON.parse(readFileSync(all.deps.file, 'utf8')) as { held: Array<{ id: string }> }
    expect(held.map(({ id }) => id)).toEqual(ids)
  })
  it('typed into a running turn is there where nobody can tell, and is lost where its conversation shows none of it', async () => {
    for (const [asked, end] of [[[{ ask: 'Stop.' }], { ok: true }], [undefined, { ok: true }], [[], { ok: false, reason: LOST.rested, again: true }]] as const) {
      const { agent, held, send, told } = setup()
      agent.state = 'working'
      const id = waits(held, STOP)
      send.mockResolvedValueOnce({ ok: true, held: true, isTyped: true, id })
      held.closed('a1')
      await pass(0)
      expect(told).toEqual([])
      Object.assign(agent, { state: 'rests', asked })
      await pass(120_000)
      expect(told).toEqual([{ sent: { id, agentId: 'a1', ...end } }])
      held.stop()
    }
  })
  it('is dropped on its way as far as it did not get there', async () => {
    const LATE = 2_000
    for (const [sent, is, isAfter, end] of [
      [{ ok: true, held: false }, false, undefined, { ok: true }], [{ ok: true, held: true }, undefined, undefined, undefined],
      [{ ok: true, held: true, asks: true, id: 'x' }, true, true, undefined], [{ ok: false, reason: 'It already has an unsent draft, which was left alone.' }, true, true, undefined],
      [{ ok: false, reason: LOST.unknown, unknown: true }, undefined, undefined, undefined],
    ] as const) {
      for (const isLate of [false, true]) {
        const { agent, held, send, told } = setup()
        let land = (_: Sent): void => {}
        send.mockImplementationOnce(() => new Promise((resolve) => { land = resolve }))
        agent.state = 'working'
        const id = waits(held, STOP)!
        held.closed('a1')
        await pass(0)
        const dropped = held.drop(id)
        if (isLate) await pass(LATE)
        land(sent)
        await pass(0)
        expect([sent, isLate, await dropped]).toEqual([sent, isLate, isLate ? undefined : is])
        // Told of later, so that Chief knows: that it never went, too.
        expect(told).toEqual(end ? [{ sent: { id, agentId: 'a1', ...end } }] : isLate && isAfter ? [{ sent: { id, agentId: 'a1', ok: false, reason: LOST.dropped } }] : [])
        held.closed('a1')
        await pass(5_000)
        expect(send).toHaveBeenCalledTimes(1)
        held.stop()
      }
    }
  })
  it('that waits for a busy agent by then may still get there, and nobody says that it is had', async () => {
    const { held, follow } = setup()
    expect(await held.drop(follow())).toBeUndefined()
  })
  it('is looked for in its conversation where Harness ended while it was on its way', async () => {
    const all = setup()
    all.send.mockImplementationOnce(() => new Promise(() => {}))
    all.agent.state = 'working'
    const id = waits(all.held, STOP)
    all.held.closed('a1')
    await pass(0)
    all.restart()
    all.asks('Stop.')
    await pass(5_000)
    expect(all.told).toEqual([{ sent: { id, agentId: 'a1', ok: true } }])
  })
  it('stays before what is only followed, where more wait than are kept', async () => {
    const { agent, held, follow, sent } = setup()
    agent.state = 'waits'
    waits(held, STOP)
    for (let i = 0; i < 60; i++) follow()
    agent.state = 'rests'
    held.closed('a1')
    await pass(0)
    expect(sent).toEqual(['Stop.'])
  })
  it('is refused where fifty wait, and none of those is lost, not one on its way either', async () => {
    const { agent, held, follow, send, sent } = setup()
    agent.state = 'waits'
    const ids = Array.from({ length: 50 }, (_, n) => waits(held, { ...STOP, agentId: `a${n}`, text: `${n}` }))
    expect([new Set(ids).size, ids.includes(undefined), waits(held, STOP)]).toEqual([50, false, undefined])
    let land = (_: Sent): void => {}
    send.mockImplementationOnce(() => new Promise((resolve) => { land = resolve }))
    agent.state = 'working'
    held.closed('a0')
    await pass(0)
    for (let n = 0; n < 60; n++) follow()
    land({ ok: true, held: true, asks: true, id: 'x' })
    await pass(5_000)
    expect([send.mock.calls.length, sent.length]).toEqual([51, 50])
  })
  it('several go in the order they were said', async () => {
    const { agent, held, sent } = setup()
    agent.state = 'waits'
    for (const text of ['One.', 'Two.', 'Three.']) waits(held, { ...STOP, text })
    agent.state = 'rests'
    await pass(15_000)
    expect(sent).toEqual(['One.', 'Two.', 'Three.'])
  })
  it('is followed on as any words where the agent is busy by then', async () => {
    const { agent, asks, held, send, told } = setup()
    agent.state = 'working'
    send.mockResolvedValueOnce({ ok: true, held: true, id: 'x' })
    const id = waits(held, STOP)
    await pass(65_000)
    expect([send.mock.calls.length, told]).toEqual([1, []])
    asks('Stop.')
    await pass(5_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: true } }])
  })
  it.each<[string, (s: ReturnType<typeof setup>) => void, string]>([
    ['its agent is stopped', ({ agent }) => { agent.state = 'stopped' }, LOST.stopped], ['its agent is closed', ({ agent }) => { agent.state = 'gone' }, LOST.gone],
    ['it is refused', ({ agent, send }) => { agent.state = 'rests'; send.mockResolvedValueOnce({ ok: false, reason: 'It already has an unsent draft, which was left alone.' }) }, 'It already has an unsent draft, which was left alone.'],
  ])('is told as lost where %s', async (_name, comes, reason) => {
    const all = setup()
    all.agent.state = 'waits'
    const id = waits(all.held, STOP)
    comes(all)
    await pass(5_000)
    expect([all.sent, all.told]).toEqual([[], [{ sent: { id, agentId: 'a1', ok: false, reason } }]])
  })
  it('is told as lost where Harness started again meanwhile: its words are on no disk', async () => {
    const all = setup()
    all.agent.state = 'waits'
    all.chief.isThere = false
    const id = waits(all.held, STOP)
    expect(readFileSync(all.deps.file, 'utf8')).not.toContain('Stop')
    all.restart()
    all.agent.state = 'rests'
    await pass(60_000)
    all.chief.isThere = true
    all.held.came()
    expect([all.sent, all.told]).toEqual([[], [{ sent: { id, agentId: 'a1', ok: false, reason: LOST.restart, again: true } }]])
  })
  it('is told as lost after a day, and one that cannot be asked keeps it until then', async () => {
    const { agent, held, sent, told } = setup()
    agent.isOff = true
    const id = waits(held, STOP)
    await pass(23 * 3_600_000)
    expect(told).toEqual([])
    await pass(2 * 3_600_000)
    expect([sent, told]).toEqual([[], [{ sent: { id, agentId: 'a1', ok: false, reason: LOST.late, unknown: true } }]])
  })
  it('is let go of with all that Chief keeps', async () => {
    const { agent, held, sent, told } = setup()
    agent.state = 'waits'
    waits(held, STOP)
    held.forget(Date.now())
    agent.state = 'rests'
    held.closed('a1')
    await pass(60_000)
    expect([sent, told]).toEqual([[], []])
  })
})
