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
function host(machines: AccountMachine[], opts: { dial?: boolean; held?: Record<string, string[]>; heldRows?: Record<string, string[]> } = {}) {
  let at = 0
  let dial = opts.dial ?? true
  const asks: Ask[] = []
  const apply = vi.fn<NoticeSyncsDeps['apply']>()
  const log = vi.fn<(line: string) => void>()
  const syncs = new NoticeSyncs({
    machines: () => machines,
    dialHere: () => dial,
    held: (machineId) => opts.held?.[machineId] ?? [],
    heldRows: (machineId) => opts.heldRows?.[machineId] ?? [],
    ask: (machineId, payload, timeoutMs) => new Promise((answer, fail) => { asks.push({ machineId, payload, timeoutMs, answer, fail }) }),
    apply,
    self: () => SELF,
    now: () => at,
    log,
  })
  const to = (): string[] => asks.map(({ machineId }) => machineId)
  return { syncs, asks, apply, log, to, at: (ms: number) => { at = ms }, plug: (on: boolean) => { dial = on } }
}

/** B's answer with nothing to show or close. */
const OK = { post: { kind: 'post', machineId: B, restored: true, cards: [], rows: [] }, gone: [], goneRows: [] }

/** An answer is read a few microtasks after its promise settles. */
const settled = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('NoticeSyncs', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  // Its rows' ids apart from its cards', as a computer older than rows refuses a whole sync naming an id it does not
  // know (#5683, noticeFrames.ts idsOf).
  it('syncs each linked machine when a dial attaches, naming the card and row ids it holds', () => {
    const h = host([machine(B), machine(C)], { held: { [B]: ['0000000a', '0000000b'] }, heldRows: { [B]: ['s0000000a'] } })
    h.syncs.attached()
    expect(h.asks.map(({ machineId, payload }) => ({ machineId, payload }))).toEqual([
      { machineId: B, payload: { kind: 'sync', machineId: SELF, held: ['0000000a', '0000000b'], heldRows: ['s0000000a'] } },
      { machineId: C, payload: { kind: 'sync', machineId: SELF, held: [], heldRows: [] } },
    ])
  })

  it('syncs sixteen machines at most', () => {
    const many = Array.from({ length: 17 }, (_, k) => machine(`machine-${k}`))
    const h = host(many)
    h.syncs.attached()
    expect(h.to()).toEqual(many.slice(0, 16).map(({ machineId }) => machineId))
  })

  it('syncs a machine whose cards closed as it was out of reach once it is heard again, whether the list says it came online or not', async () => {
    const h = host([machine(B), machine(C)])
    h.syncs.lost(B)
    h.syncs.lost(C)
    expect(h.asks).toHaveLength(0)
    h.syncs.alive(B)
    h.syncs.online(C)
    expect(h.to()).toEqual([B, C])
    for (const { machineId, answer } of h.asks) answer({ ...OK, post: { ...OK.post, machineId } })
    await settled()
    h.syncs.alive(B)
    h.syncs.alive(C)
    expect(h.asks).toHaveLength(2)

    // With no dial here nothing is owed: the next one to come asks every machine.
    const unplugged = host([machine(B)], { dial: false })
    unplugged.syncs.lost(B)
    unplugged.plug(true)
    unplugged.syncs.alive(B)
    expect(unplugged.asks).toHaveLength(0)
  })

  it('syncs a machine that comes online', () => {
    const h = host([machine(B), machine(C)], { held: { [C]: ['0000000c'] }, heldRows: { [C]: ['w0000000c'] } })
    h.syncs.online(C)
    expect(h.asks.map(({ machineId, payload }) => ({ machineId, payload }))).toEqual([
      { machineId: C, payload: { kind: 'sync', machineId: SELF, held: ['0000000c'], heldRows: ['w0000000c'] } },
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

  it('counts each machine\'s syncs apart: one at its bound holds no other back', () => {
    const list = [machine(B)]
    const h = host(list)
    for (const s of [0, 1, 2]) { h.at(s * 1000); h.syncs.attached() }
    list.push(machine(C))
    h.at(3_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, B, B, C])
    h.at(4_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, B, B, C, C])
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

  it('applies a valid answer with when it was asked for: the restored cards shown, the gone ids closed', async () => {
    const h = host([machine(B)], { held: { [B]: ['0000000a'] } })
    h.at(5)
    h.syncs.online(B)
    h.at(9)
    h.asks[0].answer({ requestId: 'r1', post: { kind: 'post', machineId: B, restored: true, cards: [card('0000000b')] }, gone: ['0000000a'] })
    await settled()
    expect(h.apply.mock.calls).toEqual([
      [B, { post: { kind: 'post', machineId: B, restored: true, cards: [card('0000000b')], rows: [] }, gone: ['0000000a'], goneRows: [] }, 5],
    ])
    expect(h.log.mock.calls).toEqual([['[device] notice · sync · ok']])
  })

  // B back within a minute on a CLI older than rows: it posts and closes none, so nothing else would take its rows here.
  it('closes every row the sync named when the answer knows no rows, and none when it says none is gone', async () => {
    const heldRows = ['s0000000a', 'w0000000b']
    const h = host([machine(B), machine(C)], { heldRows: { [B]: [...heldRows], [C]: ['s0000000c'] } })
    h.syncs.attached()
    h.asks[0].answer({ ok: true, post: { kind: 'post', machineId: B, restored: true, cards: [card('0000000b')] }, gone: [] })
    h.asks[1].answer({ ok: true, post: { kind: 'post', machineId: C, restored: true, cards: [], rows: [] }, gone: [], goneRows: [] })
    await settled()
    expect(h.apply.mock.calls).toEqual([
      [B, { post: { kind: 'post', machineId: B, restored: true, cards: [card('0000000b')], rows: [] }, gone: [], goneRows: heldRows }, 0],
      [C, { post: { kind: 'post', machineId: C, restored: true, cards: [], rows: [] }, gone: [], goneRows: [] }, 0],
    ])
  })

  it('applies an answer but for its rows of a later CLI\'s kinds, said once in fixed words', async () => {
    const h = host([machine(B)])
    h.syncs.online(B)
    const later = { id: 'x0000000a', kind: 'later', line: 'words of a later CLI' }
    h.asks[0].answer({ ...OK, post: { ...OK.post, cards: [card('0000000b')], rows: [later, { ...later, id: 'x0000000b' }] } })
    await settled()
    expect(h.apply).toHaveBeenCalledWith(B, expect.objectContaining({ post: expect.objectContaining({ cards: [card('0000000b')], rows: [] }) }), 0)
    expect(h.log.mock.calls).toEqual([['[device] notice · sync · ok'], ['[device] notice · row · unknown kind']])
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
    // One line a sync, at most three a minute for each of 16 machines: the second of a kind is the one a replug's was.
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

  it('asks at once at a replug inside the minute, which changes what that machine heard', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].answer(OK)
    await settled()
    h.at(1_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, B])
    // It told B all there is: none is owed.
    h.asks[1].answer(OK)
    await settled()
    h.at(61_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
  })

  it('sends a coming online inside the minute at the first alive after it, once (#5597)', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].answer(OK)
    await settled()
    h.at(10_000)
    h.syncs.online(B)
    h.syncs.online(B)
    h.at(59_999)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B])
    h.at(60_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
    h.asks[1].answer(OK)
    await settled()
    // Once: nothing was dropped since.
    h.at(120_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B])
  })

  it('asks three times in any minute at a cable that flaps, then once more when the minute is over, and no more', async () => {
    const h = host([machine(B)])
    const at: number[] = []
    const seen = (now: number) => {
      for (const ask of h.asks.slice(at.length)) { at.push(now); ask.answer(OK) }
    }
    for (let now = 0; now <= 240_000; now += 1_000) {
      h.at(now)
      // Ten replugs in 20 s; B is heard from every 5 s.
      if (now < 20_000 && now % 2_000 === 0) h.syncs.attached()
      if (now % 5_000 === 0) h.syncs.alive(B)
      seen(now)
      await settled()
    }
    expect(at).toEqual([0, 2_000, 4_000, 65_000])
  })

  // B is heard from every 5 s of the dial's ticks (services/fleetRouter.spec.ts), so this is the longest B waits to be told.
  it.each([
    ['the second in a minute', [0, 1], 1],
    ['the third in a minute', [0, 1, 59_999], 59_999],
    ['the fourth in a minute', [0, 1, 2, 3], 64_999],
    ['a minute after three', [0, 1, 2, 60_002], 60_002],
  ])('a replug, %s, is told by its bound', (_, plugs, told) => {
    const h = host([machine(B)])
    let at = 0
    for (at of plugs) { h.at(at); h.syncs.attached() }
    for (let heard = 4_999; h.to().length < plugs.length && heard <= 120_000; heard += 5_000) {
      h.at(at = heard)
      h.syncs.alive(B)
    }
    expect(h.to()).toHaveLength(plugs.length)
    expect(at).toBe(told)
  })

  it('counts a resend among the three: one at the bound goes once the minute lets it', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    h.syncs.alive(B)
    h.at(1_000)
    h.syncs.attached()
    expect(h.to()).toEqual([B, B, B])
    h.asks[2].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    h.at(59_999)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B, B])
    h.at(60_000)
    h.syncs.alive(B)
    expect(h.to()).toEqual([B, B, B, B])
  })

  it('lets a sync out as the cable was pulled add and undo nothing once a later one went', async () => {
    const replugged = () => {
      const h = host([machine(B)])
      h.syncs.attached()
      h.at(1_000)
      h.syncs.attached()
      expect(h.to()).toEqual([B, B])
      return h
    }
    /** Heard from now and a minute on: what is owed goes. */
    const heard = (h: ReturnType<typeof host>) => {
      h.syncs.alive(B)
      h.at(61_000)
      h.syncs.alive(B)
      return h.to().length
    }
    // It fails late: after the later one was answered, and while that one waits.
    const answered = replugged()
    answered.asks[1].answer(OK)
    await settled()
    answered.asks[0].fail(new Error('notice_post timed out'))
    await settled()
    expect(heard(answered)).toBe(2)
    const waiting = replugged()
    waiting.asks[0].fail(new Error('notice_post timed out'))
    await settled()
    expect(heard(waiting)).toBe(2)
    // It answers late: its cards and rows are older than the later one's, so they are not shown again.
    const late = replugged()
    late.asks[1].answer(OK)
    await settled()
    late.asks[0].answer({ post: { ...OK.post, cards: [card('0000000b')] }, gone: ['0000000a'], goneRows: ['s0000000a'] })
    await settled()
    expect(late.apply.mock.calls).toEqual([[B, OK, expect.any(Number)]])
    expect(late.log.mock.calls).toEqual([['[device] notice · sync · ok'], ['[device] notice · sync · late']])
    // Nor does it answer for the later one, which failed.
    const failed = replugged()
    failed.asks[1].fail(new Error('E2EE_SESSION_GONE'))
    failed.asks[0].answer(OK)
    await settled()
    failed.syncs.alive(B)
    expect(failed.to()).toEqual([B, B, B])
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
    unplugged.syncs.online(B)
    unplugged.plug(false)
    unplugged.at(60_000)
    unplugged.syncs.alive(B)
    expect(unplugged.to()).toEqual([B])
  })

  it('still sends a sync that failed at the next alive when that machine came online inside its minute (#5597)', async () => {
    const h = host([machine(B)])
    h.syncs.attached()
    h.asks[0].fail(new Error('E2EE_SESSION_GONE'))
    await settled()
    h.at(1_000)
    h.syncs.online(B)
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
