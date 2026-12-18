import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountMachine } from '../lib/accountDial.js'
import { NoticeSyncs, type NoticeSyncsDeps } from './noticeSyncs.js'

const SELF = 'machine-self'
const B = 'machine-b'
const C = 'machine-c'
const AGENT = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'

const machine = (machineId: string): AccountMachine => ({ machineId, name: machineId.toUpperCase() })
const card = (id: string) =>
  ({ id, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent: { id: AGENT, name: 'api', engine: 'claude', pane: true } })

interface Ask {
  machineId: string; payload: Record<string, unknown>; timeoutMs: number
  answer(payload: Record<string, unknown>): void; fail(error: unknown): void
}

/** A dial host whose linked machines are [machines]; each ask waits until the test answers it. */
function host(machines: AccountMachine[], opts: { dial?: boolean; held?: Record<string, string[]> } = {}) {
  let at = 0
  let dial = opts.dial ?? true
  const asks: Ask[] = []
  const apply = vi.fn<NoticeSyncsDeps['apply']>()
  const log = vi.fn<(line: string) => void>()
  const syncs = new NoticeSyncs({
    machines: () => machines,
    dialHere: () => dial,
    held: (machineId) => opts.held?.[machineId] ?? [],
    ask: (machineId, payload, timeoutMs) => new Promise((answer, fail) => { asks.push({ machineId, payload, timeoutMs, answer, fail }) }),
    apply,
    self: () => SELF,
    now: () => at,
    log,
  })
  const to = (): string[] => asks.map(({ machineId }) => machineId)
  return { syncs, asks, apply, log, to, at: (ms: number) => { at = ms }, plug: (on: boolean) => { dial = on } }
}

/** An answer is read a few microtasks after its promise settles. */
const settled = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('NoticeSyncs', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  it('syncs each linked machine when a dial attaches, naming the ids it holds', () => {
    const h = host([machine(B), machine(C)], { held: { [B]: ['0000000a', '0000000b'] } })
    h.syncs.attached()
    expect(h.asks.map(({ machineId, payload }) => ({ machineId, payload }))).toEqual([
      { machineId: B, payload: { kind: 'sync', machineId: SELF, held: ['0000000a', '0000000b'] } },
      { machineId: C, payload: { kind: 'sync', machineId: SELF, held: [] } },
    ])
  })

  it('syncs sixteen machines at most', () => {
    const many = Array.from({ length: 17 }, (_, k) => machine(`machine-${k}`))
    const h = host(many)
    h.syncs.attached()
    expect(h.to()).toEqual(many.slice(0, 16).map(({ machineId }) => machineId))
  })

  it('syncs a machine that comes online', () => {
    const h = host([machine(B), machine(C)], { held: { [C]: ['0000000c'] } })
    h.syncs.online(C)
    expect(h.asks.map(({ machineId, payload }) => ({ machineId, payload }))).toEqual([
      { machineId: C, payload: { kind: 'sync', machineId: SELF, held: ['0000000c'] } },
    ])
  })

  it('syncs a machine at most once a minute, however often it flaps', async () => {
    const h = host([machine(B)])
    for (const s of [0, 10, 20, 30, 50]) {
      h.at(s * 1000)
      h.syncs.online(B)
      // The minute counts from the send, whatever came back: a failed sync is not tried again sooner.
      if (s === 10) { h.asks[0].fail(new Error('UNSUPPORTED')); await settled() }
    }
    expect(h.to()).toEqual([B])
    h.at(61_000)
    h.syncs.online(B)
    expect(h.to()).toEqual([B, B])
  })

  it('syncs each machine within its own minute when a dial is plugged in again and again', () => {
    const h = host([machine(B), machine(C)])
    h.syncs.online(B)
    h.at(30_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, C])
    h.at(45_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, C])
    h.at(61_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, C, B])
    h.at(91_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, C, B, C])
  })

  it('sends nothing with no dial here, or to an unlinked machine', () => {
    const h = host([machine(B)], { dial: false })
    h.syncs.attached()
    h.syncs.online(B)
    expect(h.asks).toEqual([])
    // Nothing sent, so B's minute has not started: the dial's attach syncs it at once.
    h.plug(true)
    h.syncs.attached()
    expect(h.to()).toEqual([B])
    h.syncs.online('machine-unlinked')
    expect(h.to()).toEqual([B])
  })

  it('applies a valid answer: the restored cards shown, the gone ids closed', async () => {
    const h = host([machine(B)], { held: { [B]: ['0000000a'] } })
    h.syncs.online(B)
    h.asks[0].answer({ requestId: 'r1', post: { kind: 'post', machineId: B, restored: true, cards: [card('0000000b')] }, gone: ['0000000a'] })
    await settled()
    expect(h.apply.mock.calls).toEqual([
      [B, { post: { kind: 'post', machineId: B, restored: true, cards: [card('0000000b')] }, gone: ['0000000a'] }],
    ])
    expect(h.log.mock.calls).toEqual([['[device] notice · sync · ok']])
  })

  it('ignores an answer it cannot read, and an older CLI\'s, logging each by its kind', async () => {
    const names = ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
    const h = host(names.map((n) => machine(`machine-${n}`)))
    h.syncs.attached()
    const [b, c, d, e, f, g, i, j, k] = h.asks
    b.answer({ post: { kind: 'post', machineId: C, restored: true, cards: [] }, gone: [] }) // another machine's cards
    c.answer({ post: { kind: 'post', machineId: C, restored: false, cards: [] }, gone: [] }) // cards that would ring
    d.fail(new Error('UNSUPPORTED')) // an older CLI's core
    e.fail(new Error('UNSUPPORTED'))
    f.fail(new Error('NOT_ALLOWED')) // that computer has no pin for this one
    g.fail(new Error('notice_post timed out'))
    i.fail(new Error('words another computer wrote, /Users/someone'))
    j.answer({})
    k.fail('UNSUPPORTED') // not an Error: no code to trust
    await settled()
    expect(h.apply).not.toHaveBeenCalled()
    // One line a sync, at most one a minute for each of 16 machines: the second of a kind is the one a replug's was.
    expect(h.log.mock.calls.map(([line]) => line.slice('[device] notice · sync · '.length))).toEqual([
      'unreadable', 'unreadable', 'unsupported', 'unsupported', 'not_allowed', 'error', 'error', 'unreadable', 'error',
    ])
    // Nothing is tried again.
    expect(h.asks).toHaveLength(9)
  })

  it('waits 25 s for an answer from a computer whose devices start', async () => {
    const h = host([machine(B)])
    h.syncs.online(B)
    expect(h.asks[0].timeoutMs).toBe(25_000)
    // B's core starts its devices on demand, up to 20 s, before they answer.
    setTimeout(() => { h.asks[0].answer({ post: { kind: 'post', machineId: B, restored: true, cards: [] }, gone: [] }) }, 20_000)
    await vi.advanceTimersByTimeAsync(20_000)
    await settled()
    expect(h.apply).toHaveBeenCalledOnce()
  })

  it('sends a sync that failed again once that machine answers under a session, once (#5597, the real check)', async () => {
    // The real pair: A synced the Mac Studio while their sealed session was still being made, the frame was dropped, and
    // the session was up 1.7 s later with nothing sent again, so B never heard of A's dial.
    const h = host([machine(B), machine(C)])
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    expect(h.to()).toEqual([B, C])
    // Heard from under a session: the sync goes again, within the same minute, with what it holds now.
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, C, B])
    // Once within its minute: a second word that it is alive, or a resend that failed again, sends nothing more yet.
    h.syncs.alive(B)
    h.asks[2].fail(new Error('timeout'))
    await settled()
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, C, B])
    // A machine whose sync went through, or failed for a reason a session does not change, is not asked again.
    h.asks[1].answer({ post: { kind: 'post', machineId: C, restored: true, cards: [] }, gone: [] })
    await settled()
    h.syncs.alive(C)
    const refused = host([machine(B)])
    refused.syncs.online(B)
    refused.asks[0].fail(new Error('NOT_ALLOWED'))
    await settled()
    refused.syncs.alive(B)
    expect([h.to(), refused.to()]).toEqual([[B, C, B], [B]])
    // Nor with no dial here any more, nor once it left the account's linked machines.
    const unplugged = host([machine(B)])
    unplugged.syncs.attached()
    unplugged.asks[0].fail(new Error('NOT_CONNECTED'))
    await settled()
    unplugged.plug(false)
    unplugged.syncs.alive(B)
    expect(unplugged.to()).toEqual([B])
  })

  it('keeps a resend that failed on the way owed, sent at an alive a minute on, until a sync answers or is refused (#5597)', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    // The first resend goes at the first answer, as the session comes up.
    h.syncs.alive(B)
    h.asks[1].fail(new Error('notice_post timed out'))
    await settled()
    // Failed on the way again: still owed, but not before its minute.
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
    h.at(60_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B, B])
    // An answer ends it.
    h.asks[2].answer({ post: { kind: 'post', machineId: B, restored: true, cards: [] }, gone: [] })
    await settled()
    h.at(120_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B, B])
    // So does a refusal, which a session does not change.
    const refused = host([machine(B)])
    refused.syncs.attached()
    refused.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    refused.syncs.alive(B)
    refused.asks[1].fail(new Error('NOT_ALLOWED'))
    await settled()
    refused.at(60_000)
    refused.syncs.alive(B)
    expect(refused.to()).toEqual([B, B])
  })

  it('forgets what a machine that left the linked machines is owed, and owes 16 at most (#5597)', async () => {
    const list = [machine(B)]
    const h = host(list)
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    // B left the account's linked machines: its answer sends nothing, nor does it once B is back.
    list.splice(0, 1, machine(C))
    h.syncs.alive(B)
    list.push(machine(B))
    h.syncs.alive(B)
    expect(h.to()).toEqual([B])
    // Seventeen owed: the oldest is forgotten.
    const many = Array.from({ length: 17 }, (_, i) => machine(`machine-${i}`))
    const full = host(many)
    full.syncs.attached()
    many.push(...many.splice(0, 16))
    full.syncs.online('machine-16')
    for (const ask of full.asks) ask.fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    many.splice(0, many.length, ...Array.from({ length: 17 }, (_, i) => machine(`machine-${i}`)))
    full.syncs.alive('machine-0')
    full.syncs.alive('machine-1')
    expect(full.to().slice(17)).toEqual(['machine-1'])
  })

  it('sends a replug inside the minute at the first alive after it, once (#5597)', async () => {
    const answer = { post: { kind: 'post', machineId: B, restored: true, cards: [] }, gone: [] }
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].answer(answer)
    await settled()
    // Unplugged and in again, twice, and B come online, inside B's minute: B is asked nothing before it is over.
    h.at(10_000)
    h.syncs.attached()
    h.syncs.online(B)
    h.syncs.attached()
    h.at(59_999)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B])
    h.at(60_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
    h.asks[1].answer(answer)
    await settled()
    // Once: nothing was dropped since.
    h.at(120_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
  })

  // B is heard from every 5 s of the dial's ticks (services/fleetRouter.spec.ts), so this is the longest B waits to be told.
  it.each([[60_000, 60_000], [59_999, 64_999], [1, 64_999]])('a replug %i ms after the last sync is told by %i ms', (replug, told) => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.at(replug)
    h.syncs.attached()
    let at = replug
    for (let heard = 4_999; h.to().length < 2 && heard <= 120_000; heard += 5_000) {
      if (heard < replug) continue
      h.at(at = heard)
      h.syncs.alive(B)
    }
    expect(h.to()).toEqual([B, B])
    expect(at).toBe(told)
  })

  it('owes nothing when nothing was dropped, and sends nothing once the dial is gone again (#5597)', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    // Still in flight, and then answered, a minute on: no event came meanwhile.
    h.at(60_000)
    h.syncs.alive(B)
    h.asks[0].answer({ post: { kind: 'post', machineId: B, restored: true, cards: [] }, gone: [] })
    await settled()
    h.syncs.alive(B)
    expect(h.to()).toEqual([B])
    const unplugged = host([machine(B)])
    unplugged.syncs.attached()
    unplugged.at(10_000)
    unplugged.syncs.attached()
    unplugged.plug(false)
    unplugged.at(60_000)
    unplugged.syncs.alive(B)
    expect(unplugged.to()).toEqual([B])
  })

  it('still sends a sync that failed at the next alive when a replug came inside its minute (#5597)', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    h.at(1_000)
    h.syncs.attached()
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
  })

  it('logs every sync\'s outcome, by its kind alone: a replug\'s failure was hidden behind the first one\'s line (#5597)', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    h.at(60_000)
    h.syncs.attached()
    h.asks[1].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    h.syncs.alive(B)
    h.asks[2].answer({ post: { kind: 'post', machineId: B, restored: true, cards: [] }, gone: [] })
    await settled()
    expect(h.log.mock.calls.map(([line]) => line)).toEqual([
      '[device] notice · sync · error', '[device] notice · sync · error', '[device] notice · sync · ok',
    ])
  })

  it('keeps no timer', async () => {
    const h = host([machine(B), machine(C)])
    h.syncs.attached()
    h.at(61_000)
    h.syncs.online(B)
    expect(h.asks).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(0)
    h.asks[0].fail(new Error('UNSUPPORTED'))
    h.asks[1].answer({})
    await settled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
