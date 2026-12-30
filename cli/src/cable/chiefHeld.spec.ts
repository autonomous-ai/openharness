import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChiefLine } from '../chief/types.js'
import { ChiefHeld, endOf, LOST, type ChiefHeldDeps, type Seen } from './chiefHeld.js'

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-29T10:20:30+07:00') }) })
afterEach(() => { vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const WORDS = 'Yes, open it.\nBut not to Europe.'
type Prompt = { ask: string; at?: number }
function setup(over: Partial<ChiefHeldDeps> = {}) {
  /** What the agent does, and everything it was ever asked. */
  const agent = { state: 'working' as Seen['state'], asked: [] as Prompt[] | undefined, isOff: false }
  const chief = { isThere: true }
  const told: ChiefLine[] = [], logged: string[] = []
  const deps: ChiefHeldDeps = {
    file: join(mkdtempSync(join(tmpdir(), 'chief-held-')), 'chief-held.json'), here: () => 'm1',
    look: vi.fn(async (_machine: string, _agentId: string, since: number) => agent.isOff ? undefined
      : { state: agent.state, ...(agent.asked && { asked: agent.asked.filter(({ at }) => at === undefined || at >= since) }) }),
    tell: (line) => { if (chief.isThere) told.push(line); return chief.isThere }, log: (line) => { logged.push(line) }, ...over,
  }
  let held = new ChiefHeld(deps)
  /** It is asked [ask] now, or [ago] ms before. */
  const asks = (ask: string, ago = 0) => { agent.asked!.push({ ask, at: Date.now() - ago }) }
  return {
    get held() { return held }, agent, asks, chief, deps, told, logged,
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

  it('that it was asked before too are not taken by that: "Yes." is said again and again', async () => {
    const { agent, asks, follow, told } = setup()
    asks('Yes.', 5_000)
    const id = follow({ words: 'Yes.' })
    agent.state = 'rests'
    await pass(40_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.rested } }])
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
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.rested } }])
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
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.passed } }])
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
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.late } }])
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
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.restart } }])
  })

  it('of Harness, words left in its box are sent by nobody; one at work elsewhere waits as before', async () => {
    const { agent, follow, restart, told } = setup()
    const id = follow(), far = follow({ agentId: 'a2', machine: 'm2' })
    restart()
    agent.state = 'draft'
    await pass(65_000)
    expect(told).toEqual([{ sent: { id, agentId: 'a1', ok: false, reason: LOST.restart } }])
    agent.state = 'rests'
    await pass(65_000)
    expect(told.slice(1)).toEqual([{ sent: { id: far, agentId: 'a2', ok: false, reason: LOST.rested } }])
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
  })
})
