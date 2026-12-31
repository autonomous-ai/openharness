/** No clip stays open for long in silence while orders go: what is through is said, and the rest in a clip of its own (2026-12-31). Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefClip } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** A Pro that plays what it gets: a second for fifteen letters, one clip at a time, and it says as each is over. */
class PlayingPro extends FakeDevices {
  tells: (id: number) => void = () => {}
  /** The longest that a clip lay open with nothing to play. */
  stillest = 0
  private open?: { id: number; until: number; isWhole: boolean }
  override async say(clip: ChiefClip): Promise<boolean> {
    const now = Date.now(), on = this.open?.id === clip.id ? this.open : undefined
    if ((this.open && !on) || on?.isWhole) return false
    if (!await super.say(clip)) return false
    if (on) this.stillest = Math.max(this.stillest, now - on.until)
    const until = Math.max(now, on?.until ?? 0) + clip.text.length / 15 * 1_000, its = { id: clip.id, until, isWhole: !clip.more }
    this.open = its
    if (its.isWhole) setTimeout(() => { this.open = undefined; this.tells(clip.id) }, until - now)
    return true
  }
}

const SITE = 'Tell Site to draft a lunch invitation for noon.', GARDEN = 'Tell Garden to water the roses.', BOTH = `${SITE} ${GARDEN}`
const ORDERS = [{ agents: ['Site'], message: 'Draft a lunch invitation for noon.', words: SITE }, { agents: ['Garden'], message: 'Water the roses.', words: GARDEN }] as const
let devices: PlayingPro, decisions: Decisions, talk: Talk, its: FakeReader, dir: string, steps: number, judgeMs: number, sendMs: Record<string, number>, fails: Set<string>, answers: string, isInTurn: boolean
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms) })
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new PlayingPro(); its = new FakeReader(); dir = folder(); steps = judgeMs = 0; sendMs = {}; fails = new Set(); answers = ''; isInTurn = false
  const agents = new Map(['Site', 'Garden'].map((name) => [its.add(name).id, name]))
  devices.taking = async ({ agentId }) => { const name = agents.get(agentId)!; await wait(sendMs[name] ?? 0); return fails.has(name) ? { ok: false, reason: 'It has stopped.' } : { ok: true } }
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader: its, decisions, devices, fits: async ({ to }) => { if (to === 'Garden') await wait(judgeMs); return 'so' } })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery, devices, log: () => {},
    session: { ask: async (_, { onCalls, signal } = {}) => {
      const turn = talk.turn()!, all = ORDERS.filter(({ words }) => turn.heard.includes(words))
      const calls: Calls = { all: all.map((input) => ({ name: 'tell', input })), whole: Promise.resolve(), begun: 0 }
      if (all.length) onCalls?.(calls)
      const run = async (input: typeof ORDERS[number]): Promise<void> => {
        if (signal?.aborted) return
        calls.begun++
        await delivery.tell(turn, { ...input, agents: [...input.agents] })
        calls.over = (calls.over ?? 0) + 1; calls.onOver?.()
      }
      if (isInTurn) for (const one of all) await run(one)
      else await Promise.all(all.map(run))
      return { text: `<say>${all.length ? '' : answers}</say>`, tokens: 1 }
    }, close: async () => {} },
    whom: async () => 4, trace: (step) => step.id ?? `t${++steps}`,
  })
  devices.tells = (id) => talk.line({ said: { id, ok: true } })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const hear = (text: string): void => talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } })
const said = (): string[] => devices.clips.map((one) => one.text)
const went = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
const GOING = /^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\./

describe('two orders close together', () => {
  // As Claude Code runs them, one after another, and all at once.
  it.each([false, true])('the second is judged for long: the first is told of meanwhile, and the second in a clip of its own (one after another: %s)', async (inTurn) => {
    isInTurn = inTurn; judgeMs = 20_000
    hear(BOTH); await pass(12_000)
    expect(said()).toEqual([expect.stringMatching(/Site/)])
    expect(said()[0]).not.toMatch(/Garden/)
    await pass(15_000)
    expect(said()).toHaveLength(2)
    expect(said()[1]).toMatch(/Garden/)
    expect(said()[1]).not.toMatch(/Site/)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(devices.stillest).toBeLessThan(7_000)
  })
  it('both are quick: one clip, as before', async () => {
    judgeMs = 2_000
    hear(BOTH); await pass(12_000)
    expect(said()).toHaveLength(1)
    expect(said()[0]).toMatch(/Site.*Garden/)
  })
  it.each(['Thanks.', 'Okay.', 'How is Site doing?'])('they speak as the second is judged still, and it is not lost: "%s"', async (words) => {
    judgeMs = 12_000; answers = '[calm] It is nearly there.'
    hear(BOTH); await pass(11_000)
    expect(said()).toHaveLength(1)
    hear(words); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().slice(1).join(' ')).toMatch(/Garden/)
  })
  it('one that has not begun is not lost either', async () => {
    isInTurn = true; sendMs = { Site: 14_000 }
    hear(BOTH); await pass(10_000)
    expect(said()).toEqual([expect.stringMatching(GOING)])
    hear('Thanks.'); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().slice(1).join(' ')).toMatch(/Garden/)
  })
  it.each(['No, stop.', 'Never mind that.'])('they take it back as it is judged still: it goes to nobody ("%s")', async (words) => {
    judgeMs = 12_000
    hear(BOTH); await pass(11_000)
    hear(words); await pass(40_000)
    expect(went()).not.toContain(ORDERS[1].message)
  })
  it('they say nothing for the whole time that the microphone is open: it goes all the same, and they hear so', async () => {
    judgeMs = 20_000
    hear(BOTH); await pass(12_000)
    talk.line({ over: 'silence' }); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().slice(1).join(' ')).toMatch(/Garden/)
  })
})

describe('one order, and an agent that is slow to take it', () => {
  it('one line as it goes, and what came of it in a clip of its own', async () => {
    sendMs = { Site: 18_000 }
    hear(SITE); await pass(12_000)
    expect(said()).toEqual([expect.stringMatching(GOING)])
    await pass(15_000)
    expect(said()).toHaveLength(2)
    expect(said()[1]).toMatch(/Site/)
    expect(said()[1]).not.toMatch(GOING)
    expect(went()).toHaveLength(1)
  })
  it.each([['Thanks.', 'words'], ['', 'silence']])('it did not get there, and they had gone on (%s%s): they hear of it', async (words) => {
    sendMs = { Site: 18_000 }; fails.add('Site')
    hear(SITE); await pass(12_000)
    if (words) hear(words); else talk.line({ over: 'silence' })
    await pass(3 * 60_000)
    expect(said().slice(1).join(' ')).toMatch(/Site/)
  })
})
