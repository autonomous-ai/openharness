import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ledger, ledgerPath } from '../agentClient/ledger.js'
import type { AgentView, Asker } from '../core/api.js'
import { keepStarters, keptStartersPath, readKeptStarters } from '../lib/keptStarters.js'
import { processLockIdentity } from '../lib/processLiveness.js'
import { joinedPath } from '../lib/startedChildren.js'
import { type CloseChildrenDeps, createCloseChildren, personsOwn } from './closeChildren.js'
import { MessageError } from './model.js'

/** The person at this computer, their window or phone over the relay, and another of their computers over its own link. */
const PERSON: Asker = { local: true, owner: true }
const WINDOW: Asker = { local: false, owner: true, accountOwner: true }
const LAPTOP: Asker = { local: false, owner: true, machine: { machineId: 'm2', label: 'laptop' } }
/** A link that may control this computer and is neither the person's own window nor one of their computers (a verified
 *  machine share), and another account's guest. */
const RELAY_ONLY: Asker = { local: false, owner: true }
const GUEST: Asker = { local: false, owner: false, guest: 'bob' }

let dir = ''
let agents: AgentView[] = []
let logs: string[] = []
const NAMES = [{ machineId: 'm2', name: 'Mac Studio' }, { machineId: 'm3', name: 'Mac mini' }]

/** A live harness here: [startedBy] 'agent' for one an agent started, with the starter its row names, if any. */
const harness = (agentId: string, startedBy?: 'agent', parentAgentId?: string) =>
  ({ agentId, ...(startedBy ? { startedBy } : {}), ...(parentAgentId ? { parentAgentId } : {}) }) as unknown as AgentView
/** [by] on [byMachine] started [child] on [machineId] at [at]. */
const started = (at: number, by: string, child: string, machineId: string, byMachine = 'm1') =>
  new Ledger(ledgerPath(dir)).append({ at, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine: 'claude' },
    child: { machineId, agentId: child, name: child } })

/** This computer, m1, as the messages service gives it; the other computers as `fromAsker` judges them there. */
function make(over: Partial<CloseChildrenDeps> = {}) {
  const deps: CloseChildrenDeps = {
    self: () => 'm1', dataDir: dir, ledger: new Ledger(ledgerPath(dir)), live: () => agents, now: () => Date.now(),
    log: (line) => { logs.push(line) },
    ask: vi.fn(async () => ({ live: [] })),
    machines: vi.fn(async () => NAMES),
    fromAsker: (claimed, asker) => { if (asker.machine?.machineId !== claimed) throw new MessageError('NOT_YOURS') },
    ...over,
  }
  return { ...createCloseChildren(deps), deps }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'close-children-'))
  logs = []
  // `lead` runs here, m1. It started kidHere (its row names it), tabKid (in another tab: only its line names it), typedKid
  // (which the person has since typed into), and k1, k2 on m2 and k3 on m3. otherKid is another agent's; personKid the
  // person's own.
  agents = [harness('lead'), harness('kidHere', 'agent', 'lead'), harness('tabKid', 'agent'), harness('typedKid', 'agent', 'lead'),
    harness('otherKid', 'agent', 'other'), harness('personKid')]
  started(1, 'lead', 'k3', 'm3')
  started(2, 'lead', 'k1', 'm2')
  started(3, 'lead', 'k2', 'm2')
  started(4, 'lead', 'tabKid', 'm1')
  writeFileSync(joinedPath(dir), JSON.stringify({ version: 1, joined: { typedKid: 1, joinedKid: 1 } }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('children: what a closing agent started, here and on each other computer (#5704)', () => {
  it('counts the live children here less those the person joined, and names each other computer, uncounted', async () => {
    const { children, deps } = make()
    const answer = { here: 2, away: [{ machineId: 'm2', name: 'Mac Studio', count: null }, { machineId: 'm3', name: 'Mac mini', count: null }], notAsked: [] }
    expect(await children({ agentIds: ['lead'] }, PERSON)).toEqual(answer)
    expect(await children({ agentIds: ['lead'] }, WINDOW)).toEqual(answer)
    expect(await children({ agentIds: ['lead'] }, LAPTOP)).toEqual(answer)
    expect(deps.ask).not.toHaveBeenCalled()
    // Not final while the other computers are still to be counted.
    expect(logs).toEqual([])
  })

  it('asks each other computer once, one at a time, and counts what it says live', async () => {
    let answerM2: (answer: Record<string, unknown>) => void = () => {}
    const ask = vi.fn((machineId: string) => machineId === 'm2'
      ? new Promise<Record<string, unknown>>((done) => { answerM2 = done })
      : Promise.resolve({ live: [] }))
    const { children } = make({ ask })
    const answer = children({ agentIds: ['lead'], away: true }, PERSON)
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    // m3 is asked only once m2 has answered.
    await Promise.resolve()
    expect(ask).toHaveBeenCalledTimes(1)
    answerM2({ live: ['k1', 'x'] })
    expect(await answer).toEqual({ here: 2, away: [{ machineId: 'm2', name: 'Mac Studio', count: 1 }, { machineId: 'm3', name: 'Mac mini', count: 0 }], notAsked: [] })
    expect(ask.mock.calls).toEqual([
      ['m2', { action: 'children_live', from: { machineId: 'm1', agentIds: ['lead'] }, agentIds: ['k2', 'k1'] }, 4_000],
      ['m3', { action: 'children_live', from: { machineId: 'm1', agentIds: ['lead'] }, agentIds: ['k3'] }, 4_000],
    ])
    expect(logs).toEqual(['[messages] children: 2 here, 1 away, 0 not asked'])
  })

  it('names a computer that does not answer in 4 s, refuses, or comes after 12 s, as not asked', async () => {
    vi.useFakeTimers()
    // Newest first: m8, m7, m6, m5, m4, then m2 and m3 from before.
    for (const [i, machineId] of ['m4', 'm5', 'm6', 'm7', 'm8'].entries()) started(10 + i, 'lead', `k${machineId}`, machineId)
    const never = new Promise<Record<string, unknown>>(() => {})
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _ms: number): Promise<Record<string, unknown>> => {
      if (machineId === 'm7') {
        await new Promise((done) => setTimeout(done, 1_000))
        throw new MessageError('UNKNOWN_ACTION')
      }
      if (machineId === 'm6') return { stopped: [] }
      if (machineId === 'm5') return { live: ['km5'] }
      return never
    })
    const { children } = make({ ask })
    let answer: Record<string, unknown> | undefined
    void children({ agentIds: ['lead'], away: true }, PERSON).then((a) => { answer = a })
    await vi.advanceTimersByTimeAsync(11_999)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    const named = (machineId: string) => ({ machineId, name: NAMES.find((n) => n.machineId === machineId)?.name ?? machineId })
    expect(answer).toEqual({ here: 2, away: [{ ...named('m5'), count: 1 }], notAsked: ['m8', 'm7', 'm6', 'm4', 'm2', 'm3'].map(named) })
    // m8 waited 4 s, m7 refused at 5 s, m4 waited until 9 s: m2 had the 3 s left, and m3 none.
    expect(ask.mock.calls.map(([machineId, , ms]) => [machineId, ms]))
      .toEqual([['m8', 4_000], ['m7', 4_000], ['m6', 4_000], ['m5', 4_000], ['m4', 4_000], ['m2', 3_000]])
    expect(logs).toEqual(['[messages] children: 2 here, 1 away, 6 not asked'])
  })

  it('names each computer by the account\'s list, else by its id\'s start, within 3 s', async () => {
    started(5, 'lead', 'k9', '7f3a9c2e5d1b4a60')
    const ask = (machines: CloseChildrenDeps['machines']) => make({ machines }).children({ agentIds: ['lead'] }, PERSON)
    const away = (names: [string, string, string]) =>
      ['7f3a9c2e5d1b4a60', 'm2', 'm3'].map((machineId, i) => ({ machineId, name: names[i], count: null }))
    expect(await ask(async () => [{ machineId: 'm2', name: 'Mac Studio' }])).toEqual({ here: 2, away: away(['7f3a9c2e', 'Mac Studio', 'm3']), notAsked: [] })
    expect(await ask(async () => null)).toEqual({ here: 2, away: away(['7f3a9c2e', 'm2', 'm3']), notAsked: [] })
    expect(await ask(async () => { throw new Error('backend away') })).toEqual({ here: 2, away: away(['7f3a9c2e', 'm2', 'm3']), notAsked: [] })
    vi.useFakeTimers()
    const machines = vi.fn(() => new Promise<null>(() => {}))
    let answer: Record<string, unknown> | undefined
    void ask(machines).then((a) => { answer = a })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toEqual({ here: 2, away: away(['7f3a9c2e', 'm2', 'm3']), notAsked: [] })
    expect(machines).toHaveBeenCalledTimes(1)
  })

  it('reads no list when no other computer is named', async () => {
    agents.push(harness('soloKid', 'agent', 'solo'))
    // The same agent id on another computer is another agent: what it started is not this one's.
    started(6, 'solo', 'x', 'm3', 'm2')
    const { children, deps } = make()
    expect(await children({ agentIds: ['solo'] }, PERSON)).toEqual({ here: 1, away: [], notAsked: [] })
    expect(deps.machines).not.toHaveBeenCalled()
    expect(deps.ask).not.toHaveBeenCalled()
    expect(logs).toEqual(['[messages] children: 1 here, 0 away, 0 not asked'])
  })

  it('reads 128 parents, 128 lines, 16 computers and 64 ids at most', async () => {
    const fillers = Array.from({ length: 127 }, (_, i) => `p${i}`)
    // `late` is the 129th parent asked: neither its harness here nor its line is read.
    agents.push(harness('lateKid', 'agent', 'late'))
    started(400, 'late', 'lk', 'm20')
    // The oldest of 129 lines: past the newest 128, its computer is not named.
    started(100, 'boss', 'g0', 'gone')
    const others = Array.from({ length: 17 }, (_, i) => `m${i + 3}`)
    others.forEach((machineId, i) => started(101 + i, 'boss', `k-${machineId}`, machineId))
    for (let i = 0; i <= 110; i++) started(200 + i, 'boss', `c${i}`, 'm2')
    const ask = vi.fn(async (_machineId: string, payload: Record<string, unknown>) => ({ live: payload.agentIds }))
    const { children } = make({ ask, machines: async () => null })
    const answer = await children({ agentIds: ['boss', ...fillers, 'late'], away: true }, PERSON)
    // m2's lines are the newest: it is first, then m19 down to m5, the 16th; m4 and m3 are not asked.
    const counted = ['m19', 'm18', 'm17', 'm16', 'm15', 'm14', 'm13', 'm12', 'm11', 'm10', 'm9', 'm8', 'm7', 'm6', 'm5']
      .map((machineId) => ({ machineId, name: machineId, count: 1 }))
    expect(answer).toEqual({ here: 0, away: [{ machineId: 'm2', name: 'm2', count: 64, more: true }, ...counted],
      notAsked: [{ machineId: 'm4', name: 'm4' }, { machineId: 'm3', name: 'm3' }] })
    const m2 = ask.mock.calls[0][1].agentIds as string[]
    expect([m2.length, m2[0], m2[63]]).toEqual([64, 'c110', 'c47'])
  })

  it('counts no child the close closes too, here or on another computer, of the first 128 closing', async () => {
    const ask = vi.fn(async () => ({ live: ['k1', 'k2'] }))
    const { children } = make({ ask })
    // A tab closed with lead: kidHere, k1 on m2 and k3 on m3 close with it.
    const closing = ['lead', 'kidHere', 'k1', 'k3']
    expect(await children({ agentIds: ['lead'], closing }, PERSON))
      .toEqual({ here: 1, away: [{ machineId: 'm2', name: 'Mac Studio', count: null }], notAsked: [] })
    expect(await children({ agentIds: ['lead'], closing, away: true }, PERSON))
      .toEqual({ here: 1, away: [{ machineId: 'm2', name: 'Mac Studio', count: 1 }], notAsked: [] })
    // m2 is asked of k2 alone, so an older computer counts no closing one either; m3 is not asked.
    expect(ask.mock.calls).toEqual([['m2', { action: 'children_live', from: { machineId: 'm1', agentIds: ['lead'] }, agentIds: ['k2'] }, 4_000]])
    const fillers = Array.from({ length: 128 }, (_, i) => `f${i}`)
    expect((await children({ agentIds: ['lead'], closing: [...fillers, 'kidHere'] }, PERSON)).here).toBe(2)
    await expect(children({ agentIds: ['lead'], closing: 'kidHere' }, PERSON)).rejects.toMatchObject({ code: 'INVALID_RECORD' })
  })

  it('refuses one who is not the person', async () => {
    const { children } = make()
    for (const asker of [GUEST, RELAY_ONLY]) {
      expect(personsOwn(asker)).toBe(false)
      await expect(children({ agentIds: ['lead'] }, asker)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
    }
    for (const asker of [PERSON, WINDOW, LAPTOP]) expect(personsOwn(asker)).toBe(true)
    await expect(children({ agentIds: 'lead' }, PERSON)).rejects.toMatchObject({ code: 'INVALID_RECORD' })
  })

  it('says it cannot count while it cannot tell the person\'s harnesses from the rest', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(joinedPath(dir), 0o000)
    try {
      const { children, childrenLive } = make()
      await expect(children({ agentIds: ['lead'] }, PERSON)).rejects.toMatchObject({ code: 'MESSAGES_UNAVAILABLE' })
      expect(() => childrenLive({ from: { machineId: 'm2', agentIds: ['lead'] }, agentIds: ['kid'] }, LAPTOP))
        .toThrow(expect.objectContaining({ code: 'MESSAGES_UNAVAILABLE' }))
    } finally { chmodSync(joinedPath(dir), 0o600) }
  })
})

describe('children_live: which of another computer\'s children here are live (#5704)', () => {
  it('children_live answers only for the asker\'s starters, live, agent-started and not the person\'s', () => {
    // This computer, m1, holds what m2's `lead` started here.
    for (const [i, kid] of ['liveKid', 'joinedKid', 'goneKid', 'personKid2', 'rowKid', 'movedKid', 'unaskedKid'].entries()) started(50 + i, 'lead', kid, 'm1', 'm2')
    started(60, 'other', 'otherKid2', 'm1', 'm2')
    started(61, 'lead', 'farKid', 'm1', 'm3')
    started(62, 'someone', 'movedKid', 'm1')
    agents.push(harness('liveKid', 'agent'), harness('joinedKid', 'agent'), harness('personKid2'), harness('rowKid', 'agent', 'local'),
      harness('movedKid', 'agent'), harness('unaskedKid', 'agent'), harness('otherKid2', 'agent'), harness('farKid', 'agent'))
    const { childrenLive } = make()
    expect(childrenLive({ from: { machineId: 'm2', agentIds: ['lead'] },
      agentIds: ['liveKid', 'joinedKid', 'goneKid', 'personKid2', 'rowKid', 'movedKid', 'otherKid2', 'farKid'] }, LAPTOP))
      .toEqual({ live: ['liveKid'] })
  })

  it('children_live refuses a from that is not the asking computer, or is this one', () => {
    const { childrenLive } = make()
    const asked = (from: unknown, agentIds: unknown = ['k1']) => ({ from, agentIds })
    expect(() => childrenLive(asked({ machineId: 'm3', agentIds: ['lead'] }), LAPTOP)).toThrow(expect.objectContaining({ code: 'NOT_YOURS' }))
    expect(() => childrenLive(asked({ machineId: 'm2', agentIds: ['lead'] }), PERSON)).toThrow(expect.objectContaining({ code: 'NOT_YOURS' }))
    for (const wrong of [asked({ machineId: 'm1', agentIds: ['lead'] }), asked(undefined), asked({ machineId: 'a/b', agentIds: ['lead'] }),
      asked({ machineId: 'm2', agentIds: 'lead' }), asked({ machineId: 'm2', agentIds: ['lead'] }, 'k1')]) {
      expect(() => childrenLive(wrong, LAPTOP)).toThrow(expect.objectContaining({ code: 'INVALID_RECORD' }))
    }
  })

  it('children_live reads 128 parents and 64 ids at most', () => {
    started(70, 'lead', 'edgeKid', 'm1', 'm2')
    agents.push(harness('edgeKid', 'agent'))
    const { childrenLive } = make()
    const fillers = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`)
    expect(childrenLive({ from: { machineId: 'm2', agentIds: ['lead'] }, agentIds: ['edgeKid'] }, LAPTOP)).toEqual({ live: ['edgeKid'] })
    expect(childrenLive({ from: { machineId: 'm2', agentIds: [...fillers(128), 'lead'] }, agentIds: ['edgeKid'] }, LAPTOP)).toEqual({ live: [] })
    expect(childrenLive({ from: { machineId: 'm2', agentIds: ['lead'] }, agentIds: [...fillers(64), 'edgeKid'] }, LAPTOP)).toEqual({ live: [] })
  })
})

describe('keep_children: Only keeps what the closing agents started (#5704)', () => {
  const kept = () => readKeptStarters(dir, Date.now())
  /** m2 asks this computer, m1, with `from` naming [machineId] and its agents [agentIds]. */
  const from = (machineId: unknown, agentIds: unknown = ['lead'], keep?: false) =>
    ({ from: { machineId, agentIds }, ...(keep === false ? { keep } : {}) })

  it('keeps the parents here, and asks each computer with their children to keep them', async () => {
    const ask = vi.fn(async () => ({ kept: true }))
    const { keep } = make({ ask })
    expect(await keep({ agentIds: ['lead'] }, PERSON)).toEqual({ notKept: [] })
    expect(kept()).toEqual([{ machineId: 'm1', agentId: 'lead' }])
    expect(ask.mock.calls).toEqual([
      ['m2', { action: 'keep_children', from: { machineId: 'm1', agentIds: ['lead'] } }, 4_000],
      ['m3', { action: 'keep_children', from: { machineId: 'm1', agentIds: ['lead'] } }, 4_000],
    ])
    expect(logs).toEqual(['[messages] keep_children: only, 1 here, 0 not kept'])
  })

  it('refuses one who is not the person, and keeps nothing', async () => {
    const { keep, deps } = make()
    for (const asker of [GUEST, RELAY_ONLY]) {
      await expect(keep({ agentIds: ['lead'] }, asker)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
    }
    await expect(keep({ agentIds: 'lead' }, PERSON)).rejects.toMatchObject({ code: 'INVALID_RECORD' })
    expect(kept()).toEqual([])
    expect(deps.ask).not.toHaveBeenCalled()
  })

  it('names a computer that does not answer, refuses (UNKNOWN_ACTION) or comes after 12 s as not kept', async () => {
    vi.useFakeTimers()
    // Newest first: m8, m7, m6, m5, m4, then m2 and m3 from before.
    for (const [i, machineId] of ['m4', 'm5', 'm6', 'm7', 'm8'].entries()) started(10 + i, 'lead', `k${machineId}`, machineId)
    const never = new Promise<Record<string, unknown>>(() => {})
    const ask = vi.fn(async (machineId: string, _payload: Record<string, unknown>, _ms: number): Promise<Record<string, unknown>> => {
      if (machineId === 'm7') {
        await new Promise((done) => setTimeout(done, 1_000))
        throw new MessageError('UNKNOWN_ACTION')
      }
      if (machineId === 'm6') return { kept: false }
      if (machineId === 'm5') return { kept: true }
      return never
    })
    const { keep } = make({ ask })
    let answer: Record<string, unknown> | undefined
    void keep({ agentIds: ['lead'] }, PERSON).then((a) => { answer = a })
    await vi.advanceTimersByTimeAsync(11_999)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    const named = (machineId: string) => ({ machineId, name: NAMES.find((n) => n.machineId === machineId)?.name ?? machineId })
    expect(answer).toEqual({ notKept: ['m8', 'm7', 'm6', 'm4', 'm2', 'm3'].map(named) })
    // m8 waited 4 s, m7 refused at 5 s, m4 waited until 9 s: m2 had the 3 s left, and m3 none.
    expect(ask.mock.calls.map(([machineId, , ms]) => [machineId, ms]))
      .toEqual([['m8', 4_000], ['m7', 4_000], ['m6', 4_000], ['m5', 4_000], ['m4', 4_000], ['m2', 3_000]])
    expect(logs).toEqual(['[messages] keep_children: only, 1 here, 6 not kept'])
  })

  it('asks nothing when no child is on another computer', async () => {
    agents.push(harness('soloKid', 'agent', 'solo'))
    // The same agent id on another computer is another agent: what it started is not this one's.
    started(6, 'solo', 'x', 'm3', 'm2')
    const { keep, deps } = make()
    expect(await keep({ agentIds: ['solo'] }, PERSON)).toEqual({ notKept: [] })
    expect(kept()).toEqual([{ machineId: 'm1', agentId: 'solo' }])
    expect(deps.ask).not.toHaveBeenCalled()
    expect(deps.machines).not.toHaveBeenCalled()
    expect(logs).toEqual(['[messages] keep_children: only, 1 here, 0 not kept'])
  })

  it('says MESSAGES_UNAVAILABLE and asks no one when the file cannot be written', async () => {
    // A live process holds the file's lock past the quarter second a writer waits for it.
    writeFileSync(`${keptStartersPath(dir)}.lock`, JSON.stringify({ pid: process.pid, ...processLockIdentity(process.pid) }))
    const { keep, deps } = make()
    await expect(keep({ agentIds: ['lead'] }, PERSON)).rejects.toMatchObject({ code: 'MESSAGES_UNAVAILABLE' })
    await expect(keep({ agentIds: ['lead'], keep: false }, PERSON)).rejects.toMatchObject({ code: 'MESSAGES_UNAVAILABLE' })
    expect(deps.ask).not.toHaveBeenCalled()
    expect(logs).toEqual([])
  })

  it('from another computer: keeps only its starters this computer has children of', async () => {
    // m2's lead started leadKid here; its solo, only on m3; its moved started movedKid here, which someone here has since
    // started again. m3's far started farKid here: another computer's agent, whatever its id.
    started(50, 'lead', 'leadKid', 'm1', 'm2')
    started(51, 'solo', 'soloKid', 'm3', 'm2')
    started(52, 'moved', 'movedKid', 'm1', 'm2')
    started(53, 'someone', 'movedKid', 'm1')
    started(54, 'far', 'farKid', 'm1', 'm3')
    const { keep } = make()
    expect(await keep(from('m2', ['lead', 'solo', 'moved', 'far', 'nobody']), LAPTOP)).toEqual({ kept: true })
    expect(kept()).toEqual([{ machineId: 'm2', agentId: 'lead' }])
    // The asking computer logs the person's choice.
    expect(logs).toEqual([])
  })

  it('from another computer: refuses it from a pane here, from a computer naming another, or naming this one', async () => {
    started(50, 'lead', 'leadKid', 'm1', 'm2')
    const { keep } = make()
    await expect(keep(from('m2'), PERSON)).rejects.toMatchObject({ code: 'REMOTE_ONLY' })
    await expect(keep(from('m3'), LAPTOP)).rejects.toMatchObject({ code: 'NOT_YOURS' })
    for (const wrong of [from('m1'), from('a/b'), from(undefined), from('m2', 'lead'), { from: 'm2' }]) {
      await expect(keep(wrong, LAPTOP)).rejects.toMatchObject({ code: 'INVALID_RECORD' })
    }
    expect(kept()).toEqual([])
  })

  it('keep: false forgets them here and on each computer told, and logs all', async () => {
    keepStarters(dir, [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'other' }], Date.now())
    const ask = vi.fn(async (machineId: string) => (machineId === 'm2' ? { kept: true } : { kept: false }))
    const { keep } = make({ ask })
    expect(await keep({ agentIds: ['lead'], keep: false }, PERSON)).toEqual({ notKept: [{ machineId: 'm3', name: 'Mac mini' }] })
    expect(kept()).toEqual([{ machineId: 'm1', agentId: 'other' }])
    expect(ask.mock.calls).toEqual([
      ['m2', { action: 'keep_children', from: { machineId: 'm1', agentIds: ['lead'] }, keep: false }, 4_000],
      ['m3', { action: 'keep_children', from: { machineId: 'm1', agentIds: ['lead'] }, keep: false }, 4_000],
    ])
    expect(logs).toEqual(['[messages] keep_children: all, 1 here, 1 not kept'])
    // Told by m2: its lead's keep here is forgotten, and no one else's.
    started(50, 'lead', 'leadKid', 'm1', 'm2')
    keepStarters(dir, [{ machineId: 'm2', agentId: 'lead' }], Date.now())
    expect(await keep(from('m2', ['lead'], false), LAPTOP)).toEqual({ kept: true })
    expect(kept()).toEqual([{ machineId: 'm1', agentId: 'other' }])
    expect(logs).toHaveLength(1)
  })
})
