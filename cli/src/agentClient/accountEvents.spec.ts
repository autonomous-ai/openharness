import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountEvent, LabelledAgent } from '../accounts/events.js'
import type { SwitchBy } from '../accounts/types.js'
import { ACCOUNTS_USAGE } from './accounts.js'
import { accountsFollowed, eventFields, eventSaid, followAccounts, limitEnd, restOf, waitEnds, watchedAccount, type Happened } from './accountEvents.js'
import { EXIT, waitCommand, WATCH_USAGE, watchCommand, type ClientDeps, type WatchEvent } from './commands.js'
import { AgentClientError, type Daemon, type PushedEvent } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'
import type { Frame } from './model.js'
import { PS_USAGE, SHOW_USAGE, WAIT_USAGE } from './readUsage.js'

/** The computer's clock: UTC, 12-hour. */
vi.mock('../cable/dialClock.js', async (original) => ({
  ...await original<typeof import('../cable/dialClock.js')>(), hour24: () => false, localOffsetMin: () => 0,
}))

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const SECOND = 1_000, MINUTE = 60 * SECOND
const NOW = Date.parse('2026-12-19T14:00:00Z'), RESET = Date.parse('2026-12-19T15:45:00Z'), ISO = '2026-12-19T15:45:00.000Z'
/** What no line may hold, beside everything a machine answers. */
const EMAIL = 'ada@example.invalid', PLANTED = { email: EMAIL, organization: 'Planted', home: '/planted/home' }
const ALL = Number.MAX_SAFE_INTEGER

let dir = ''
beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  dir = mkdtempSync(join(tmpdir(), 'account-events-client-'))
  writeFileSync(join(dir, 'machine-name'), 'studio\n')
})
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

/** A machine's service, as its answers are (accounts/events.ts): an ask with the last number there is is held until there is another,
 *  25 s at most. */
class Service {
  seq = 0
  events: AccountEvent[] = []
  agents = new Map<string, LabelledAgent>()
  /** What it is asked, and when. */
  asks: { agents: unknown; after?: number; at: number }[] = []
  /** Where the next switch would go, asked by itself. */
  next: Json = { error: 'BUSY' }
  /** Instead of an answer. */
  instead: ((ask: Json) => Json | Promise<Json> | null) | null = null
  private held = new Set<(closed?: true) => void>()

  async answer(ask: Json): Promise<Json> {
    if (ask.next !== undefined) return this.next
    this.asks.push({ agents: ask.agents, ...(ask.after === undefined ? {} : { after: ask.after }), at: Date.now() - NOW })
    const other = this.instead?.(ask)
    if (other) return other
    const isLost = ask.after > this.seq
    const news = () => this.events.filter(({ seq, agentId }) => seq > (isLost ? 0 : ask.after) && ask.agents.includes(agentId))
    if (ask.after !== undefined && !isLost && !news().length) {
      await new Promise<void>((done, fail) => {
        const over = (closed?: true): void => { clearTimeout(timer); this.held.delete(hear); if (closed) fail(new AgentClientError('DISCONNECTED', 'closed')); else done() }
        const hear = (closed?: true): void => { if (closed || news().length) over(closed) }
        const timer = setTimeout(over, 25 * SECOND)
        this.held.add(hear)
      })
    }
    const agents = [...this.agents.values()].filter(({ id }) => ask.agents.includes(id)), events = ask.after === undefined ? [] : news()
    return { labels: true, cursor: this.seq, agents: agents.map((its) => ({ ...its, ...PLANTED })), events: events.map((its) => ({ ...its, ...PLANTED })), ...PLANTED }
  }
  /** Something happened to [id], which stands as [its] from now on. */
  tell(id: string, event: Omit<AccountEvent, 'seq' | 'agentId' | 'at' | 'account'> & { account?: string; at?: number } | null, its: Omit<LabelledAgent, 'id'>): void {
    this.agents.set(id, { id, ...its })
    if (!event) return
    this.events.push({ account: 'Personal', at: Date.now(), ...event, seq: ++this.seq, agentId: id })
    for (const hear of [...this.held]) hear()
  }
  close(): void { for (const hear of [...this.held]) hear(true) }
}

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id, sessionId: `s-${id}`, name: id, engine: 'claude', status: 'active', activity: { state: 'working' }, tmuxPane: `%${id}`,
  project: { cwd: `/work/${id}`, branch: 'main' }, createdAt: '2026-12-19T13:00:00Z', updatedAt: '2026-12-19T13:59:00Z', ...over,
})

/** A machine as both verbs see it. [hasPush]: this computer, which pushes each change; another machine's line pushes nothing, and
 *  doesn't say what its Harness can do. */
class Machine implements Daemon {
  service = new Service()
  frames: Frame[] = [frame('lead', { engine: 'claude' })]
  screens = new Map<string, Json>()
  turns = new Map<string, { ask: string; answer: string }>()
  requests: string[] = []
  closed = false
  features?: string[]
  watch?: Daemon['watch']
  private heard: ((agentId: string, event: PushedEvent) => void) | null = null
  constructor(readonly machineId: string, hasPush: boolean) {
    if (!hasPush) return
    this.features = ['dial-watch', 'restart-home']
    this.watch = async (_, heard) => { this.heard = heard; return true }
  }
  async request(type: string, payload: Json = {}, timeoutMs = 20 * SECOND): Promise<Json> {
    this.requests.push(type)
    switch (type) {
      case 'agents_list': return { agents: this.frames.filter((f) => payload.includeStopped || f.status !== 'stopped') }
      case 'agent_close': return this.screens.get(payload.agentId) ?? { activity: 'idle' }
      case 'session_get': {
        const turn = this.turns.get(payload.sessionId.slice(2))
        return { events: turn ? [{ type: 'user_message', payload: { content: turn.ask } }, ...turn.answer ? [{ type: 'text_delta', payload: { content: turn.answer } }, { type: 'done', payload: {} }] : []] : [], hasMore: false }
      }
      case 'accounts_list': {
        let timer: NodeJS.Timeout | undefined
        const late = new Promise<never>((_, fail) => { timer = setTimeout(() => { fail(new AgentClientError('TIMEOUT', `slow for ${EMAIL}`)) }, timeoutMs) })
        return Promise.race([this.service.answer(payload), late]).finally(() => { clearTimeout(timer) })
      }
      default: return { error: 'UNSUPPORTED' }
    }
  }
  close(): void { this.closed = true; this.service.close() }

  /** [id] is seen as [over], with [screen] in its pane, and its state is pushed. */
  is(id: string, over: Partial<Frame>, screen: Json = { activity: 'idle' }): void {
    this.frames = this.frames.map((f) => f.id === id ? { ...f, ...over } : f)
    this.screens.set(id, screen)
    this.heard?.(id, { type: 'agent_activity', payload: { agentId: id } })
  }
  works(id: string, ask: string): void { this.turns.set(id, { ask, answer: '' }); this.is(id, { activity: { state: 'working' }, status: 'active', updatedAt: new Date().toISOString() }) }
  idles(id: string, answer?: string, screen?: Json): void {
    if (answer !== undefined) this.turns.set(id, { ...this.turns.get(id)!, answer })
    this.is(id, { activity: { state: 'idle' }, updatedAt: new Date().toISOString() }, screen)
  }
}

type Verb = typeof waitCommand
interface Ran { code: number | null; out: string[]; err: string[]; took: number }
/** [argv] run by lead on [here], with each of [then] at its time, until it ends or [most] has passed. */
async function ran(verb: Verb, argv: string[], here: Machine, { office, then = {}, most = 40 * MINUTE, env = {} }: { office?: Machine | Record<string, Machine>; then?: Record<number, () => void>; most?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Ran> {
  const out: string[] = [], err: string[] = [], from = Date.now()
  const others = office instanceof Machine ? { 'office-id': office } : office ?? {}
  const deps: ClientDeps = {
    pane: '%lead', env, where: () => ({ port: 1, dataDir: dir, machineId: 'm' }), ledger: (at) => new Ledger(ledgerPath(at)),
    open: async (_, machineId) => !machineId || machineId === 'm' ? here : others[machineId],
    out: (line) => out.push(...line.split('\n')), err: (line) => err.push(...line.split('\n')),
    machines: async () => [{ machineId: 'm', label: 'studio', status: 'running', current: true },
      ...Object.keys(others).map((machineId) => ({ machineId, label: machineId.replace(/-id$/, ''), status: 'running', current: false }))],
  }
  for (const [ms, step] of Object.entries(then)) setTimeout(step, Number(ms))
  const its: Ran = { code: null, out, err, took: 0 }
  void verb(argv, deps).then((code) => { its.code = code; its.took = Date.now() - from })
  while (its.code === null && Date.now() - from < most) await vi.advanceTimersByTimeAsync(250)
  expect([...out, ...err].join('\n')).not.toMatch(/example\.invalid|planted/i)
  return its
}

/** The harness bob, on this computer or on the one called office, and how it is named. */
interface Place { bob: Machine; here: Machine; office: Machine | undefined; at: string[]; option: string }
function place(where: string, ...more: string[]): Place {
  const here = new Machine('m', true), office = where === 'here' ? undefined : new Machine('office-id', false), bob = office ?? here
  for (const id of ['bob', ...more]) { bob.frames.push(frame(id)); bob.turns.set(id, { ask: 'fix it', answer: '' }) }
  return { bob, here, office, at: office ? ['--machine', 'office'] : [], option: office ? ' --machine office' : '' }
}
/** One of the sentences that only the person can clear (model.ts). */
const HELD = 'This Harness install is incomplete. Reinstall Harness.'
const LIMIT = { window: '5h', resetsAt: RESET } as const, STANDS = { ...LIMIT, next: 'Work' }
const lines = (its: Ran): Json[] => its.out.map((line) => JSON.parse(line))
const waited = (its: Ran): Json => JSON.parse(its.out.join('\n')).harnesses[0]
const NEXT = (option: string): string => `Next: harness switch bob --account Work${option}  (to have it go on there)`

describe.each(['here', 'on another machine'])('a harness %s', (where) => {
  const wait = (p: Place, then: Record<number, () => void>, ...argv: string[]): Promise<Ran> => ran(waitCommand, [...p.at, 'bob', ...argv], p.here, { office: p.office, then })
  const watch = (p: Place, then: Record<number, () => void>, ...argv: string[]): Promise<Ran> => ran(watchCommand, [...p.at, 'bob', '--timeout', '2m', ...argv], p.here, { office: p.office, then })
  /** Codex draws no menu at its limit: its screen is idle, and its turn has no answer. */
  const stops = ({ bob }: Place, its: Omit<LabelledAgent, 'id'> = {}) => () => {
    bob.idles('bob')
    bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS, ...its })
  }

  it('that stops at its limit ends the wait with exit 3, the limit, its reset and where to go', async () => {
    const p = place(where), text = await wait(p, { 10_000: stops(p) })
    expect([text.code, text.err]).toEqual([EXIT.needsInput, []])
    expect(text.out).toEqual([
      'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm',
      '  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm',
      NEXT(p.option),
    ])
    expect(text.took).toBeLessThan(20_000)
    const q = place(where), json = waited(await wait(q, { 10_000: stops(q) }, '--json'))
    const at = new Date(Date.parse('2026-12-19T14:00:00Z') + text.took + 10_000).toISOString()
    expect(json).toEqual({
      name: 'bob', id: 'bob', state: 'needs-input', account: 'Personal', limit: { window: '5h', resetsAt: ISO, next: 'Work' },
      accountEvents: [{ event: 'limit', at, account: 'Personal', limit: { window: '5h', resetsAt: ISO, next: 'Work' } }],
      needsPerson: true, next: [{ run: `harness switch bob --account Work${q.option}`, when: 'to have it go on there' }],
    })
  })

  it('with Claude Code\'s menu on its screen: the same, once', async () => {
    const menu = ({ bob }: Place) => () => {
      stops({ bob } as Place)()
      bob.is('bob', { engine: 'claude' }, { activity: 'needs_input' })
    }
    const p = place(where), text = await wait(p, { 10_000: menu(p) })
    expect([text.code, text.out]).toEqual([EXIT.needsInput, ['bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm', '  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm', NEXT(p.option)]])
    // Harness closes that menu when it sees it.
    const q = place(where), said = await watch(q, { 10_000: menu(q), 20_000: () => { q.bob.is('bob', { updatedAt: 'later' }) } })
    expect(said.out.map((line) => line.replace(/^\S+ /, ''))).toEqual(['bob: working: asked: fix it', 'bob: limit: 5-hour limit on Personal, resets 3:45 pm', 'bob: needs person'])
  })

  it('at a limit of its credits: no account to go to', async () => {
    const p = place(where), limit = { window: 'other', resetsAt: null } as const
    const its = await wait(p, { 10_000: () => { p.bob.idles('bob'); p.bob.service.tell('bob', { kind: 'limit', limit }, { account: 'Personal', limit: { ...limit, next: null } }) } })
    expect([its.code, its.out]).toEqual([EXIT.needsInput, ['bob: needs the person · at its usage limit on Personal', '  14:00:10Z limit: usage limit on Personal', 'Next: tell the person: no switch helps with this limit']])
  })

  it('whose stop its machine is still working as its turn ends: the limit, though that machine answers after 2 s (#5964)', async () => {
    // Its service waits up to 1.5 s for the stop's work before it answers an ask for one agent (accounts/events.ts FRESH_MS), and
    // on a busy computer a Windows core, which runs every service in the core's process, took over 2 s for the whole answer.
    const p = place(where), { bob } = p
    const late = () => {
      bob.idles('bob')
      bob.service.instead = (ask) => ask.after !== undefined ? null : new Promise((done) => {
        setTimeout(() => {
          bob.service.instead = null
          bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
          done(bob.service.answer(ask))
        }, 3_000)
      })
    }
    const its = await wait(p, { 10_000: late })
    expect([its.code, its.err, its.out[0]]).toEqual([EXIT.needsInput, [], 'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm'])
    expect(its.out.at(-1)).toBe(NEXT(p.option))
  })

  it('that stops at its limit while the first ask is still on its way: the limit, though that ask is answered after 2 s (#5964)', async () => {
    // The first ask is what the wait has of the machine until it is answered, and the same busy computer answers it as late.
    const p = place(where), { bob } = p
    bob.service.instead = (ask) => ask.after !== ALL ? null : new Promise((done) => {
      setTimeout(() => {
        bob.service.instead = null
        done(bob.service.answer(ask))
      }, 3_000)
    })
    // Its turn ends within that ask; here that is pushed twice, so the wait looks at it before the ask is answered.
    const its = await wait(p, { 500: stops(p), 600: () => { bob.idles('bob') } })
    expect([its.code, its.err, its.out[0]]).toEqual([EXIT.needsInput, [], 'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm'])
    expect(its.out.at(-1)).toBe(NEXT(p.option))
  })

  it.each<[string, (ask: Json) => boolean]>([
    ['its own ask', (ask) => ask.after === undefined],
    ['the first ask, and every one after it', () => true],
  ])('whose machine does not answer %s for its account: that is said, on stderr, and exit 1, not idle and done (#5964)', async (_, silent) => {
    // No answer is not "no limit": the wait can't tell whether it stopped at one, and says so.
    const p = place(where), { bob } = p
    bob.service.instead = (ask) => silent(ask) ? new Promise(() => {}) : null
    const its = await wait(p, { 10_000: () => { bob.idles('bob') } })
    expect([its.code, its.out[0], its.err]).toEqual([EXIT.failed, `bob: idle · read it: harness show${p.option} bob`,
      [`bob: its machine did not say whether it is at a usage limit; read it: harness show${p.option} bob`]])
    const q = place(where)
    q.bob.service.instead = bob.service.instead
    expect(waited(await wait(q, { 10_000: () => { q.bob.idles('bob') } }, '--json'))).toMatchObject({ state: 'idle', accountUnknown: true })
  })

  it('whose limit was told before its machine stopped answering: it ends on that limit, in --json too, and says no answer came (#5964)', async () => {
    const hangs = (p: Place) => () => { stops(p)(); p.bob.service.instead = () => new Promise(() => {}) }
    const p = place(where), text = await wait(p, { 10_000: hangs(p) })
    expect([text.code, text.out[0], text.err]).toEqual([EXIT.needsInput, 'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm',
      [`bob: its machine did not say whether it is at a usage limit; read it: harness show${p.option} bob`]])
    const q = place(where), json = waited(await wait(q, { 10_000: hangs(q) }, '--json'))
    expect(json).toMatchObject({ state: 'needs-input', accountUnknown: true, account: 'Personal', limit: { window: '5h', resetsAt: ISO, next: 'Work' } })
  })

  /** What a machine says that has not read the agent's transcript yet (accounts/events.ts). */
  const UNREAD = { labels: true, cursor: 0, agents: [{ id: 'bob', account: 'Personal' }], events: [], unread: true }
  /** The asks for bob by itself as his turn is over, by when they came. */
  const afresh = ({ bob }: Place): number[] => bob.service.asks.filter(({ after }) => after === undefined).map(({ at }) => at)

  it('whose machine has not read of its stop yet as its turn ends: asked again, and the limit, once (#6048)', async () => {
    const p = place(where), { bob } = p
    let unread = 3
    const its = await wait(p, { 10_000: () => {
      bob.idles('bob')
      bob.service.instead = (ask) => {
        if (ask.after !== undefined) return null
        if (unread--) return UNREAD
        bob.service.instead = null
        bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
        return null
      }
    } })
    expect([its.code, its.err, its.out]).toEqual([EXIT.needsInput, [], [
      'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm',
      expect.stringMatching(/^ {2}14:00:\d\dZ limit: 5-hour limit on Personal, resets 3:45 pm$/),
      NEXT(p.option),
    ]])
    expect(afresh(p)).toHaveLength(4)
  })

  it('whose machine never reads whether it stopped: said as where none answers, exit 1 after 10 s, and watch says what it saw (#6048)', async () => {
    const never = (p: Place) => ({ 10_000: () => { p.bob.idles('bob', 'Done.'); p.bob.service.instead = (ask) => ask.after === undefined ? UNREAD : null } })
    const p = place(where), its = await wait(p, never(p)), asks = afresh(p)
    expect([its.code, its.out, its.err]).toEqual([EXIT.failed, [`bob: idle · read it: harness show${p.option} bob`],
      [`bob: its machine did not say whether it is at a usage limit; read it: harness show${p.option} bob`]])
    expect(asks.length).toBeGreaterThan(1)
    expect(asks.length).toBeLessThanOrEqual(10)
    expect(asks.at(-1)! - asks[0]).toBeLessThan(10_000)
    const q = place(where)
    expect(waited(await wait(q, never(q), '--json'))).toMatchObject({ state: 'idle', accountUnknown: true })
    const r = place(where)
    expect((await watch(r, never(r))).out.map((line) => line.replace(/^\S+ /, ''))).toEqual(['bob: working: asked: fix it', 'bob: done: Done.'])
  })

  it.each<[string, Json]>([
    ['goes down', { error: 'SERVICE_UNAVAILABLE' }],
    ['has just started again and knows no agent yet', { labels: true, cursor: 0, agents: [], events: [] }],
  ])('whose machine has not read of its stop yet, and whose accounts service then %s: asked again, and never idle by that (#6048)', async (_, answer) => {
    const then = ({ bob }: Place, isBack: boolean) => ({ 10_000: () => {
      let asks = 0
      bob.idles('bob')
      bob.service.instead = (ask) => {
        if (ask.after !== undefined) return null
        asks++
        if (asks === 1) return UNREAD
        if (!isBack || asks < 4) return answer
        bob.service.instead = null
        bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
        return null
      }
    } })
    const p = place(where), its = await wait(p, then(p, false))
    expect([its.code, its.err.length]).toEqual([EXIT.failed, 1])
    const q = place(where), back = await wait(q, then(q, true))
    expect([back.code, back.err]).toEqual([EXIT.needsInput, []])
  })

  it('whose accounts service is down as its turn ends, and back within seconds: asked again, and the limit (#6241)', async () => {
    const p = place(where), its = await wait(p, { 10_000: () => {
      let asks = 0
      p.bob.idles('bob')
      p.bob.service.instead = (ask) => {
        if (ask.after !== undefined) return null
        if (++asks < 3) return { error: 'SERVICE_UNAVAILABLE' }
        // It has just started, and knows no agent yet.
        if (asks === 3) return { labels: true, cursor: 0, agents: [], events: [] }
        p.bob.service.instead = null
        p.bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
        return null
      }
    } })
    expect([its.code, its.err]).toEqual([EXIT.needsInput, []])
  })

  it('whose accounts service is off for good, or that is watched while it is down: not asked again (#6241)', async () => {
    const p = place(where), q = place(where), off = { error: 'SERVICE_UNAVAILABLE' }
    const idles = ({ bob }: Place, answer: Json) => ({ 10_000: () => { bob.idles('bob', 'Done.'); bob.service.instead = () => answer } })
    const its = await wait(p, idles(p, { ...off, retryable: false }))
    expect([its.code, its.err.length, afresh(p).length]).toEqual([EXIT.failed, 1, 1])
    const watched = await watch(q, idles(q, off))
    expect(watched.out.at(-1)).toMatch(/bob: done: Done\.$/)
    // Once for each of the two lines that it said.
    expect(afresh(q).length).toBeLessThanOrEqual(2)
  })

  it('that finished is asked for once', async () => {
    const p = place(where)
    expect((await wait(p, { 10_000: () => { p.bob.idles('bob', 'Done.') } })).code).toBe(EXIT.ok)
    expect(afresh(p)).toHaveLength(1)
  })

  it('ends a wait for any while another still works', async () => {
    const p = place(where, 'zed'), its = await ran(waitCommand, [...p.at, 'bob,zed', '--any'], p.here, { office: p.office, then: { 10_000: stops(p) } })
    expect([its.code, its.out[0]]).toEqual([EXIT.needsInput, 'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm'])
    expect(its.out.join('\n')).not.toContain('zed')
  })

  it('that stood at it before: the same end, with no event, and watch says the limit first, at its time', async () => {
    const stood = () => {
      const p = place(where)
      p.bob.service.tell('bob', { kind: 'limit', limit: LIMIT, at: NOW - 20 * MINUTE }, { account: 'Personal', limit: STANDS })
      p.bob.idles('bob')
      return p
    }
    const p = stood(), text = await wait(p, {})
    expect([text.code, text.out]).toEqual([EXIT.needsInput, ['bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm', NEXT(p.option)]])
    expect(waited(await wait(stood(), {}, '--json'))).toMatchObject({ state: 'needs-input', accountEvents: [] })
    const said = await watch(stood(), {})
    expect(said.out.map((line) => line.replace(/^14:0\S+ /, ''))).toEqual(['13:40:00Z bob: limit: 5-hour limit on Personal, resets 3:45 pm', 'bob: needs person'])
    expect(lines(await watch(stood(), {}, '--json')).map(({ event, state, limit }) => [event, state, limit?.next])).toEqual([['limit', 'needs-input', 'Work'], ['needs_person', 'needs-input', undefined]])
  })

  it('whose reset has passed has not gone on', async () => {
    const passed = { window: 'week', resetsAt: NOW - MINUTE } as const
    const its = async (next: string | null): Promise<string[]> => {
      const p = place(where)
      p.bob.service.tell('bob', null, { account: 'Personal', limit: { ...passed, next } })
      p.bob.idles('bob')
      const { code, out } = await wait(p, {})
      expect(code).toBe(EXIT.needsInput)
      return out
    }
    expect(await its('Work')).toEqual(['bob: needs the person · its weekly limit on Personal has reset, and it has not gone on', NEXT(place(where).option)])
    expect((await its(null))[1]).toBe('Next: tell the person: a message has it go on')
    // Its machine keeps no event of that stop any more: said as of now.
    const p = place(where)
    p.bob.service.tell('bob', null, { account: 'Personal', limit: { ...passed, next: 'Work' } })
    p.bob.idles('bob')
    expect((await watch(p, {})).out.map((line) => line.replace(/^\S+ /, ''))).toEqual(['bob: limit: weekly limit on Personal has reset, and it has not gone on', 'bob: needs person'])
  })

  it('with no account to go to says when the first resets, or offers the one its machine finds now', async () => {
    const its = async (next: Json): Promise<string> => {
      const p = place(where)
      p.bob.service.next = next
      return (await wait(p, { 10_000: stops(p, { limit: { ...LIMIT, next: null } }) })).out.at(-1)!
    }
    expect(await its({ labels: true, after: 'Personal', next: null, firstReset: { label: 'Work', until: RESET - 15 * MINUTE } })).toBe('Next: tell the person: every Claude Code account is at its limit, first reset 3:30 pm')
    // No answer, or one with nothing in it, says nothing of the other accounts: a busy machine's is not "every account" (#5964).
    const unsaid = `Next: its machine did not say which account is next; read it: harness accounts --next claude${place(where).option}`
    expect(await its({ error: 'BUSY' })).toBe(unsaid)
    expect(await its(new Promise(() => {}))).toBe(unsaid)
    // As --next says it: not every account is at its limit.
    const paused = { labels: true, after: 'Personal', next: null, firstReset: null, paused: true }
    expect(await its(paused)).toBe('Next: tell the person: the other Claude Code accounts are paused')
    expect(await its({ ...paused, firstReset: { label: 'Work', until: RESET - 15 * MINUTE } })).toBe('Next: tell the person: the other Claude Code accounts are paused, first reset 3:30 pm')
    expect(await its({ labels: true, after: 'Personal', next: { label: 'Spare one', email: EMAIL }, firstReset: null })).toBe(`Next: harness switch bob --account "Spare one"${place(where).option}  (to have it go on there)`)
  })

  /** The automatic setting moves it as it stops: it is brought back on Work, idle on its old turn, and its message begins the next. */
  const moved = (p: Place): Record<number, () => void> => ({
    10_000: stops(p, { switching: { to: 'Work', by: 'auto' } }),
    20_000: () => { p.bob.is('bob', { status: 'stopped', activity: null }) },
    24_000: () => { p.bob.is('bob', { status: 'active', activity: { state: 'idle' } }); p.bob.service.tell('bob', null, { account: 'Work', switching: { to: 'Work', by: 'auto' } }) },
    40_000: () => {
      p.bob.works('bob', 'Continue where you left off.')
      p.bob.service.tell('bob', { kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by: 'auto' }, { account: 'Work' })
    },
    60_000: () => { p.bob.idles('bob', 'Fixed.') },
  })

  it('that is switched as it stops: the wait goes on, whatever its screen shows, and ends with the new turn', async () => {
    const p = place(where), text = await wait(p, moved(p))
    expect([text.code, text.out]).toEqual([EXIT.ok, [
      `bob: idle · read it: harness show ${p.office ? '--machine office ' : ''}bob`,
      '  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm',
      '  14:00:40Z switched: Personal to Work, automatically',
    ]])
    expect(text.took).toBeGreaterThan(60_000)
    const q = place(where), json = waited(await wait(q, moved(q), '--json'))
    expect(json).toMatchObject({ state: 'idle', account: 'Work', accountEvents: [{ event: 'limit' }, { event: 'switched', from: 'Personal', to: 'Work', by: 'auto' }] })
    expect([json.limit, json.lastSwitch]).toEqual([undefined, undefined])
  })

  it('that is switched as it stops, in watch: the limit, the switch, working, done, and nobody is needed', async () => {
    const p = place(where), text = await watch(p, moved(p))
    expect(text.out.map((line) => line.replace(/:\d\dZ /, ' '))).toEqual([
      '14:00 bob: working: asked: fix it',
      '14:00 bob: limit: 5-hour limit on Personal, resets 3:45 pm',
      '14:00 bob: switched: Personal to Work, automatically',
      '14:00 bob: working: asked: Continue where you left off.',
      '14:01 bob: done: Fixed.',
    ])
    const q = place(where), json = lines(await watch(q, moved(q), '--json')), at = (ms: number) => new Date(Date.parse(json[0].at) + ms).toISOString()
    expect(json.slice(1, 3)).toEqual([
      { event: 'limit', at: at(10_000), name: 'bob', id: 'bob', agent: 'Claude Code', state: 'idle', account: 'Personal', limit: { window: '5h', resetsAt: ISO, next: 'Work' } },
      { event: 'switched', at: at(40_000), name: 'bob', id: 'bob', agent: 'Claude Code', state: 'working', from: 'Personal', to: 'Work', by: 'auto' },
    ])
  })

  it('in watch, its account lines say its name as it is: no bidi override or zero-width mark (#6008)', async () => {
    const p = place(where)
    p.bob.frames = p.bob.frames.map((f) => ({ ...f, name: 'b\u202Eob\u200B' }))
    const text = await watch(p, moved(p))
    expect(text.out.map((line) => line.replace(/:\d\dZ /, ' '))).toContain('14:00 bob: switched: Personal to Work, automatically')
    for (const line of [...text.out, ...text.err]) expect(line).not.toMatch(/[\u200B\u202E]/)
  })

  /** The same once its switch has stood behind others from [from] until 4 minutes in. */
  const queuedThen = (p: Place, by: SwitchBy, from: number): Record<number, () => void> => ({
    [from]: () => { p.bob.service.tell('bob', null, { ...p.bob.service.agents.get('bob'), switching: { to: 'Work', by, waits: 'queue' } }) },
    [4 * MINUTE]: () => {
      p.bob.service.tell('bob', null, { ...p.bob.service.agents.get('bob'), switching: { to: 'Work', by } })
      p.bob.is('bob', { status: 'stopped', activity: null })
    },
    [4 * MINUTE + 10_000]: () => {
      p.bob.works('bob', 'Continue where you left off.')
      p.bob.service.tell('bob', { kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by }, { account: 'Work' })
    },
    [4 * MINUTE + 30_000]: () => { p.bob.idles('bob', 'Fixed.') },
  })
  it.each<[string, SwitchBy, string]>([['an automatic switch', 'auto', 'automatically'], ['a tap\'s switch', 'tap', 'by a tap']])('at its limit while %s stands behind others for over 2 minutes: nobody is needed, as it moves then', async (_, by, how) => {
    const then = (p: Place) => ({ ...queuedThen(p, by, 10_000), 10_000: stops(p, { switching: { to: 'Work', by, waits: 'queue' } }) })
    const p = place(where), its = await wait(p, then(p))
    expect([its.code, its.out.slice(1)]).toEqual([EXIT.ok, ['  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm', `  14:04:10Z switched: Personal to Work, ${how}`]])
    const q = place(where), said = await ran(watchCommand, [...q.at, 'bob', '--timeout', '5m'], q.here, { office: q.office, then: then(q) })
    expect(said.out.map((line) => line.replace(/^\S+ /, ''))).toEqual([
      'bob: working: asked: fix it', 'bob: limit: 5-hour limit on Personal, resets 3:45 pm', `bob: switched: Personal to Work, ${how}`, 'bob: working: asked: Continue where you left off.', 'bob: done: Fixed.',
    ])
  })

  it('whose switch waited for its turn, and comes to the queue just before its 2 minutes are over: it is not done until it has moved', async () => {
    const then = (p: Place) => ({
      1_000: () => { p.bob.service.tell('bob', null, { account: 'Personal', switching: { to: 'Work', by: 'tap', waits: 'turn' } }) },
      10_000: () => { p.bob.idles('bob', 'Done.') },
      ...queuedThen(p, 'tap', 2 * MINUTE + 9_000),
    })
    const p = place(where), its = await wait(p, then(p))
    expect([its.code, its.out.slice(1)]).toEqual([EXIT.ok, ['  14:04:10Z switched: Personal to Work, by a tap']])
    expect(its.took).toBeGreaterThan(4 * MINUTE)
    const q = place(where), said = await ran(watchCommand, [...q.at, 'bob', '--timeout', '5m'], q.here, { office: q.office, then: then(q) })
    expect(said.out.map((line) => line.replace(/^\S+ /, ''))).toEqual([
      'bob: working: asked: fix it', 'bob: switched: Personal to Work, by a tap', 'bob: working: asked: Continue where you left off.', 'bob: done: Fixed.',
    ])
  })

  it('whose switch goes back still stands at its limit', async () => {
    const back = (p: Place): Record<number, () => void> => ({
      10_000: stops(p, { switching: { to: 'Work', by: 'tap' } }),
      30_000: () => {
        const went = { kind: 'not_switched', from: 'Personal', to: 'Work', by: 'tap', why: 'went_back' } as const
        p.bob.service.tell('bob', went, { account: 'Personal', limit: { ...LIMIT, next: 'Spare' }, lastSwitch: { ...went, seq: 2, agentId: 'bob', at: Date.now(), account: 'Personal' } })
      },
    })
    const p = place(where), text = await wait(p, back(p))
    expect([text.code, text.out]).toEqual([EXIT.needsInput, [
      'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm',
      '  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm',
      '  14:00:30Z not switched: Work did not start, still on Personal',
      `Next: harness switch bob --account Spare${p.option}  (to have it go on there)`,
    ]])
    const q = place(where), said = lines(await watch(q, back(q), '--json'))
    expect(said.map(({ event }) => event)).toEqual(['working', 'limit', 'not_switched', 'needs_person'])
    expect(said[2]).toMatchObject({ from: 'Personal', to: 'Work', by: 'tap', why: 'went_back' })
    expect(said[3].state).toBe('needs-input')
  })

  it('that moves itself: the wait hears how it went, over a turn of 25 minutes, and ends with the turn after it', async () => {
    const p = place(where), its = await wait(p, {
      1_000: () => { p.bob.service.tell('bob', null, { account: 'Personal', switching: { to: 'Work', by: 'agent' } }) },
      [25 * MINUTE]: () => { p.bob.idles('bob', 'Switching.') },
      [25 * MINUTE + 15_000]: () => {
        p.bob.works('bob', 'Continue where you left off.')
        p.bob.service.tell('bob', { kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by: 'agent' }, { account: 'Work' })
      },
      [26 * MINUTE]: () => { p.bob.idles('bob', 'All done.') },
    }, '--timeout', '1h')
    expect([its.code, its.out.slice(1)]).toEqual([EXIT.ok, ['  14:25:15Z switched: Personal to Work, by an agent']])
    expect(its.took).toBeGreaterThan(26 * MINUTE)
  })

  /** The person picks an account for it by name as it works: the switch waits for the turn's end, 30 minutes at most. */
  const waits = { account: 'Personal', switching: { to: 'Work', by: 'tap', waits: 'turn' } } as const
  const picked = (p: Place): Record<number, () => void> => ({ 1_000: () => { p.bob.service.tell('bob', null, waits) } })
  const asks = (p: Place) => () => { p.bob.is('bob', { activity: { state: 'idle' } }, { activity: 'needs_input' }) }
  const closes = (p: Place) => () => { p.bob.is('bob', { status: 'stopped', activity: null }) }

  /** What both verbs say where the switch waits from 1 s on and [then] follows: each with its exit, and what watch says after the
   *  turn it finds. The wait is over within [within]. */
  const bothSay = async (then: (p: Place) => Record<number, () => void>, within = 60_000): Promise<[number | null, string[], string[], string[]]> => {
    const p = place(where), its = await wait(p, { ...picked(p), ...then(p) }, '--timeout', '1h')
    expect(its.took).toBeLessThan(within)
    const q = place(where), said = await ran(watchCommand, [...q.at, 'bob', '--timeout', `${within / 1_000}s`], q.here, { office: q.office, then: { ...picked(q), ...then(q) } })
    expect(said.out[0]).toContain('bob: working: asked: fix it')
    return [its.code, its.out, said.out.slice(1).map((line) => line.replace(/^\S+ /, '')), [...its.err, ...said.err]]
  }
  /** What the service still says of the switch is of no matter: the agent is looked at itself. */
  it.each<[string, (p: Place) => () => void, number, string, string]>([
    ['is closed', closes, EXIT.stopped, 'bob: stopped · it was stopped', 'bob: stopped'],
    ['is gone', ({ bob }) => () => { bob.frames = bob.frames.filter(({ id }) => id !== 'bob'); bob.is('bob', {}) }, EXIT.stopped, 'bob: gone · it is gone', 'bob: stopped'],
    ['is held', ({ bob }) => () => { bob.is('bob', { namedState: HELD }) }, EXIT.needsInput, `bob: held · ${HELD}`, `bob: held: ${HELD}`],
    ['failed', ({ bob }) => () => { bob.is('bob', { launch: { state: 'failed', error: 'ENGINE_EXITED', detail: 'It exited.' } } as Partial<Frame>) }, EXIT.failed, 'bob: failed · It exited.', 'bob: failed'],
    ['asks a question or a permission', asks, EXIT.needsInput, 'bob: needs the person · it waits on a question', 'bob: needs person'],
  ])('that %s while its switch only waits for its turn to end: both say that, as without a switch', async (_, what, code, waitSays, watchSays) => {
    const [ended, out, said, err] = await bothSay((p) => ({ 10_000: what(p) }), 20_000)
    expect([ended, out[0], said[0], err]).toEqual([code, expect.stringContaining(waitSays), expect.stringContaining(watchSays), []])
  })

  const IDLE = 'bob: idle · read it: harness show', DONE = 'bob: done: Done.'
  it.each<[string, Partial<AccountEvent>, string, Json?]>([
    ['no room there', { to: 'Work', why: 'no_room' }, 'Work is at its limit'],
    ['the account paused', { to: 'Work', why: 'paused' }, 'Work is paused'],
    ['the account signed out', { to: 'Work', why: 'signed_out' }, 'Work is signed out'],
    ['the account removed meanwhile', { to: 'Unknown account', why: 'signed_out' }, 'the other account is signed out'],
    ['unsent text', { to: 'Work', why: 'draft' }, 'it has unsent text', { activity: 'draft' }],
    ['background commands', { to: 'Work', why: 'commands' }, 'background commands would stop', { activity: 'idle', backgroundCommands: 2 }],
    ['nobody knows what', { to: 'Work', why: 'busy' }, 'it was busy'],
    ['a turn that ran long', { to: 'Work', why: 'waited' }, "its turn didn't end in 30 minutes"],
  ])('whose switch is refused at its turn\'s end for %s: both say so, and that the turn is done', async (_, its, why, screen) => {
    const [code, out, said] = await bothSay(({ bob }) => ({
      10_000: () => { bob.idles('bob', 'Done.', screen) },
      14_000: () => { bob.service.tell('bob', { kind: 'not_switched', from: 'Personal', by: 'tap', ...its }, { account: 'Personal' }) },
      // The text is gone, or the commands are over.
      30_000: () => { bob.idles('bob', 'Done.') },
    }))
    const line = `not switched: ${why}, still on Personal`
    expect([code, out]).toEqual([EXIT.ok, [expect.stringContaining(IDLE), `  14:00:14Z ${line}`]])
    expect(said.filter((each) => !/^bob: (working|background)/.test(each))).toEqual([`bob: ${line}`, DONE])
  })

  it('whose switch waited its 30 minutes: both say so, and go on with the turn', async () => {
    const [code, out, said] = await bothSay(({ bob }) => ({
      [30 * MINUTE]: () => { bob.service.tell('bob', { kind: 'not_switched', from: 'Personal', to: 'Work', by: 'tap', why: 'busy' }, { account: 'Personal' }) },
      [35 * MINUTE]: () => { bob.idles('bob', 'Done.') },
    }), 36 * MINUTE)
    expect([code, out.slice(1), said]).toEqual([EXIT.ok, ['  14:30:00Z not switched: it was busy, still on Personal'], ['bob: not switched: it was busy, still on Personal', DONE]])
  })

  it.each([5_000, 14_000])('whose switch is cancelled after %i ms, with its turn over at 10 s: it is done, with no word of a switch', async (at) => {
    const [code, out, said] = await bothSay(({ bob }) => ({ [at]: () => { bob.service.tell('bob', null, { account: 'Personal' }) }, 10_000: () => { bob.idles('bob', 'Done.') } }))
    expect([code, out, said]).toEqual([EXIT.ok, [expect.stringContaining(IDLE)], [DONE]])
  })

  it('whose switch the person\'s tap takes the place of: what is said is of the tap\'s', async () => {
    const tap = { account: 'Personal', switching: { to: 'Spare', by: 'tap', waits: 'turn' } } as const
    const asked = ({ bob }: Place) => () => { bob.service.tell('bob', null, { ...tap, switching: { to: 'Work', by: 'agent', waits: 'turn' } }) }
    const taps = ({ bob }: Place) => () => { bob.service.tell('bob', null, tap) }
    const [ended, , stopped] = await bothSay((p) => ({ 1_000: asked(p), 5_000: taps(p), 10_000: closes(p) }), 20_000)
    expect([ended, stopped]).toEqual([EXIT.stopped, ['bob: stopped']])
    const [code, out, said] = await bothSay((p) => ({
      1_000: asked(p), 5_000: taps(p), 10_000: () => { p.bob.idles('bob', 'Done.') },
      15_000: () => { p.bob.service.tell('bob', { kind: 'switched', account: 'Spare', from: 'Personal', to: 'Spare', by: 'tap' }, { account: 'Spare' }) },
    }))
    expect([code, out, said]).toEqual([EXIT.ok, [expect.stringContaining(IDLE), expect.stringMatching(/^  \S+Z switched: Personal to Spare, by a tap$/)], ['bob: switched: Personal to Spare, by a tap', DONE]])
  })

  it('whose switch waits on though its turn is over, as its end was never heard of: it is done 2 minutes later', async () => {
    const [code, out, said] = await bothSay(({ bob }) => ({ 10_000: () => { bob.idles('bob', 'Done.') } }), 3 * MINUTE)
    expect([code, out, said]).toEqual([EXIT.ok, [expect.stringContaining(IDLE)], [DONE]])
    // A turn in between begins that anew.
    const p = place(where), its = await wait(p, {
      ...picked(p), 10_000: () => { p.bob.idles('bob', 'Done.') }, 60_000: () => { p.bob.works('bob', 'and this') }, [5 * MINUTE]: () => { p.bob.idles('bob', 'Done.') },
    }, '--timeout', '1h')
    expect(its.took).toBeGreaterThan(7 * MINUTE)
    const q = place(where), json = lines(await ran(watchCommand, [...q.at, 'bob', '--timeout', '8m', '--json'], q.here, { office: q.office, then: {
      ...picked(q), 10_000: () => { q.bob.idles('bob', 'Done.') }, 60_000: () => { q.bob.is('bob', { activity: { state: 'working' } }) }, [5 * MINUTE]: () => { q.bob.idles('bob', 'Done.') },
    } }))
    expect(json.map(({ event }) => event)).toEqual(['working', 'done'])
    expect(Date.parse(json[1].at) - Date.parse(json[0].at)).toBeGreaterThan(7 * MINUTE - 5_000)
  })

  it('and whose machine can\'t read that its turn is over, nor whether it stopped at a limit then: said, with exit 1 (#6048)', async () => {
    const p = place(where), its = await wait(p, { ...picked(p), 10_000: () => {
      p.bob.idles('bob', 'Done.')
      p.bob.service.instead = (ask) => ask.after === undefined ? { ...UNREAD, agents: [{ id: 'bob', ...waits }] } : null
    } }, '--timeout', '1h', '--json')
    expect([its.code, its.err.length, waited(its)]).toEqual([EXIT.failed, 1, expect.objectContaining({ state: 'idle', accountUnknown: true, switching: waits.switching })])
    expect(its.took).toBeGreaterThan(2 * MINUTE)
  })

  it('and whose machine can\'t read that its turn is over, and whose accounts service is down at the next look: said, with exit 1 (#6048)', async () => {
    const p = place(where)
    let asks = 0
    const its = await wait(p, { ...picked(p), 10_000: () => {
      p.bob.idles('bob', 'Done.')
      p.bob.service.instead = (ask) => ask.after !== undefined ? null : asks++ ? { error: 'SERVICE_UNAVAILABLE' } : { ...UNREAD, agents: [{ id: 'bob', ...waits }] }
    } }, '--json')
    expect([its.code, its.err.length, waited(its)]).toEqual([EXIT.failed, 1, expect.objectContaining({ state: 'idle', accountUnknown: true })])
  })

  it.each<[string, (service: Service) => void, number]>([
    // No answer can't say it has not stopped at a limit, and no more can a service that is down: the wait says so, with 1 (#5964, #6241).
    ['is down', (service) => { service.instead = () => ({ error: 'SERVICE_UNAVAILABLE' }) }, EXIT.failed],
    ['stops answering', (service) => { service.instead = () => new Promise(() => {}) }, EXIT.failed],
    ['starts again without its file', (service) => { service.agents.clear(); service.seq = 0 }, EXIT.ok],
  ])('whose accounts service %s while the switch waits is what it looks like', async (_, makes, idleCode) => {
    const then = (p: Place, what: () => void) => ({ 5_000: () => { makes(p.bob.service); p.bob.service.close() }, 10_000: what })
    const [code, out, said, err] = await bothSay((p) => then(p, () => { p.bob.idles('bob', 'Done.') }))
    expect([code, out, said, err.length]).toEqual([idleCode, [expect.stringContaining(IDLE)], [DONE], idleCode === EXIT.ok ? 0 : 1])
    const [ended, , stopped] = await bothSay((p) => then(p, closes(p)))
    expect([ended, stopped]).toEqual([EXIT.stopped, ['bob: stopped']])
  })

  it('whose accounts service stops answering while the switch waits, and that works again until the wait times out: no word of an answer it did not end on (#5964)', async () => {
    // Its idle look found no answer and was held back for the switch the first ask told, then it worked again: that look is not how
    // it ended.
    const p = place(where)
    p.bob.service.tell('bob', null, waits)
    const its = await wait(p, {
      5_000: () => { p.bob.service.instead = () => new Promise(() => {}); p.bob.service.close() },
      10_000: () => { p.bob.idles('bob', 'Done.') }, 18_000: () => { p.bob.works('bob', 'and this') },
    }, '--timeout', '40s', '--json')
    expect([its.code, its.err, waited(its).state, waited(its).accountUnknown]).toEqual([EXIT.timeout, [], 'timeout', undefined])
  })

  it('whose accounts service is back with the switch still waiting: the switch is heard of', async () => {
    const [code, out, said] = await bothSay(({ bob }) => ({
      5_000: () => { bob.service.instead = () => ({ error: 'SERVICE_UNAVAILABLE' }); bob.service.close() },
      20_000: () => { bob.service.instead = null },
      40_000: () => { bob.idles('bob', 'Done.') },
      50_000: () => { bob.service.tell('bob', { kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by: 'tap' }, { account: 'Work' }) },
    }), 2 * MINUTE)
    expect([code, out.slice(1), said]).toEqual([EXIT.ok, ['  14:00:50Z switched: Personal to Work, by a tap'], ['bob: switched: Personal to Work, by a tap', DONE]])
  })

  it('whose computer does not answer for a minute, and is back, with the switch or without: both go on from there', async () => {
    const away = ({ bob }: Place, back: () => void) => {
      const request = bob.request.bind(bob)
      return {
        5_000: () => { bob.request = (_type, _payload, ms = 20_000) => new Promise((_, fail) => { setTimeout(() => { fail(new AgentClientError('TIMEOUT', 'slow')) }, ms) }); bob.service.close() },
        65_000: () => { bob.request = request; back() },
      }
    }
    const isBack = (p: Place, its: Omit<LabelledAgent, 'id'>, what: () => void) => away(p, () => { p.bob.service.tell('bob', null, its); what() })
    const [ended, , stopped] = await bothSay((p) => isBack(p, waits, closes(p)), 2 * MINUTE)
    expect([ended, stopped]).toEqual([EXIT.stopped, ['bob: stopped']])
    const [code, , said] = await bothSay((p) => isBack(p, { account: 'Personal' }, () => { p.bob.idles('bob', 'Done.') }), 2 * MINUTE)
    expect([code, said]).toEqual([EXIT.ok, [DONE]])
  })

  it('whose line is lost: both end with that, as without a switch', async () => {
    const lost = ({ bob }: Place) => ({ 10_000: () => { bob.request = async () => { throw new AgentClientError('DISCONNECTED', 'The connection to Harness closed.') }; bob.service.close() } })
    for (const verb of [waitCommand, watchCommand]) {
      const p = place(where), q = place(where)
      const its = await ran(verb, [...p.at, 'bob', '--timeout', '2m'], p.here, { office: p.office, then: { ...picked(p), ...lost(p) } })
      const without = await ran(verb, [...q.at, 'bob', '--timeout', '2m'], q.here, { office: q.office, then: lost(q) })
      expect([its.code, its.err]).toEqual([EXIT.failed, ['The connection to Harness closed.']])
      expect([its.code, its.err, its.out.length]).toEqual([without.code, without.err, without.out.length])
    }
  })

  it('that asks, works on and stops while its switch only waits, in watch: each is said', async () => {
    const p = place(where), its = await watch(p, { ...picked(p), 10_000: asks(p), 30_000: () => { p.bob.works('bob', 'yes') }, 60_000: closes(p) })
    expect([its.code, its.out.map((line) => line.replace(/^\S+ /, ''))]).toEqual([EXIT.stopped, ['bob: working: asked: fix it', 'bob: needs person', 'bob: working: asked: yes', 'bob: stopped']])
  })

  it('whose turn ends while its switch waits is not done: the switch comes right then', async () => {
    const then = (p: Place): Record<number, () => void> => ({
      ...picked(p), 10_000: () => { p.bob.idles('bob', 'Done.') },
      25_000: () => { p.bob.service.tell('bob', null, { account: 'Personal', switching: { to: 'Work', by: 'tap' } }); closes(p)() },
      40_000: () => {
        p.bob.works('bob', 'Continue where you left off.')
        p.bob.service.tell('bob', { kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by: 'tap' }, { account: 'Work' })
      },
      60_000: () => { p.bob.idles('bob', 'All done.') },
    })
    const p = place(where), its = await wait(p, then(p))
    expect([its.code, its.out.slice(1)]).toEqual([EXIT.ok, ['  14:00:40Z switched: Personal to Work, by a tap']])
    expect(its.took).toBeGreaterThan(60_000)
    const q = place(where)
    expect((await watch(q, then(q))).out.map((line) => line.replace(/^\S+ /, ''))).toEqual([
      'bob: working: asked: fix it', 'bob: switched: Personal to Work, by a tap', 'bob: working: asked: Continue where you left off.', 'bob: done: All done.',
    ])
  })

  it('whose turn outlasts its switch: the wait says so, and goes on with the turn', async () => {
    const p = place(where), its = await wait(p, {
      1_000: () => { p.bob.service.tell('bob', null, { account: 'Personal', switching: { to: 'Work', by: 'agent' } }) },
      [30 * MINUTE]: () => { p.bob.service.tell('bob', { kind: 'not_switched', from: 'Personal', to: 'Work', by: 'agent', why: 'busy' }, { account: 'Personal' }) },
      [35 * MINUTE]: () => { p.bob.idles('bob', 'Done.') },
    }, '--timeout', '1h')
    expect([its.code, its.out.slice(1)]).toEqual([EXIT.ok, ['  14:30:00Z not switched: it was busy, still on Personal']])
    expect(its.took).toBeGreaterThan(35 * MINUTE)
  })

  it('that is idle and moved in silence is idle, and says how the switch just before the wait ended', async () => {
    const p = place(where)
    p.bob.turns.set('bob', { ask: 'x', answer: 'Done.' })
    p.bob.idles('bob')
    const last = { seq: 1, agentId: 'bob', at: NOW - MINUTE, kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by: 'tap' } as const
    p.bob.service.tell('bob', last, { account: 'Work', lastSwitch: last })
    const text = await wait(p, {})
    expect([text.code, text.out.slice(1)]).toEqual([EXIT.ok, ['  13:59:00Z switched: Personal to Work, by a tap']])
    expect(waited(await wait(p, {}, '--json'))).toMatchObject({ accountEvents: [], lastSwitch: { event: 'switched', at: '2026-12-19T13:59:00.000Z', from: 'Personal', to: 'Work', by: 'tap' } })
  })

  it('at its limit is not waited for because of background commands or an answer that never comes', async () => {
    const p = place(where), its = await wait(p, { 10_000: () => { stops(p)(); p.bob.screens.set('bob', { activity: 'idle', backgroundCommands: 2 }) } })
    expect(its.code).toBe(EXIT.needsInput)
    expect(its.took).toBeLessThan(25_000)
  })

  it('that took a turn since it was last told to stand at its limit is done with that turn, in both', async () => {
    const stood = () => {
      const p = place(where)
      p.bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
      return p
    }
    // The person wrote to it, which is no event: the standing that was told last still has the limit.
    const then = ({ bob }: Place) => ({ 10_000: () => { bob.turns.set('bob', { ask: 'go on', answer: 'Done.' }); bob.service.tell('bob', null, { account: 'Personal' }); bob.idles('bob') } })
    const p = stood(), its = await wait(p, then(p))
    expect([its.code, its.out]).toEqual([EXIT.ok, [`bob: idle · read it: harness show ${p.office ? '--machine office ' : ''}bob`]])
    const q = stood(), said = await watch(q, then(q))
    expect(said.out.map((line) => line.replace(/^\S+ /, ''))).toEqual(['bob: working: asked: fix it', 'bob: done: Done.'])
  })

  it('says an event once when the service is away as it happens, and nothing twice over 10 asks that are held', async () => {
    const away = (p: Place): Record<number, () => void> => ({
      5_000: () => { p.bob.service.instead = () => ({ error: 'SERVICE_UNAVAILABLE' }); p.bob.service.close() },
      10_000: () => { p.bob.service.tell('bob', { kind: 'not_switched', from: 'Personal', to: 'Work', by: 'tap', why: 'draft' }, { account: 'Personal' }) },
      12_000: () => { p.bob.service.instead = null },
      [7 * MINUTE]: () => { p.bob.idles('bob', 'Done.') },
    })
    const p = place(where), its = await wait(p, away(p))
    expect([its.code, its.out.slice(1)]).toEqual([EXIT.ok, ['  14:00:10Z not switched: it has unsent text, still on Personal']])
    expect(p.bob.service.asks.filter(({ after }) => after === 1).length).toBeGreaterThan(10)
    const q = place(where), said = await ran(watchCommand, [...q.at, 'bob', '--timeout', '8m'], q.here, { office: q.office, then: away(q) })
    expect(said.out.map((line) => line.replace(/^\S+ /, ''))).toEqual(['bob: working: asked: fix it', 'bob: not switched: it has unsent text, still on Personal', 'bob: done: Done.'])
  })

  // One that answers, with nothing to say, changes nothing. One that gives no answer can't say whether it stopped at a limit:
  // the wait says so and ends with 1, and the watch says what it saw (#5964).
  it.each<[string, (service: Service) => void, boolean]>([
    ['an older machine', (service) => { service.instead = () => ({ error: 'UNSUPPORTED' }) }, true],
    ['one that answers with its apps\' list', (service) => { service.instead = () => ({ engines: [{ engine: 'codex', accounts: [{ email: EMAIL, name: EMAIL }] }] }) }, true],
    ['a service that is down', (service) => { service.instead = () => ({ error: 'SERVICE_UNAVAILABLE' }) }, false],
    ['a service that fails', (service) => { service.instead = () => ({ error: 'INTERNAL' }) }, false],
    ['one that never answers', (service) => { service.instead = () => new Promise(() => {}) }, false],
    ['a line that fails', (service) => { service.instead = () => Promise.reject(new AgentClientError('DISCONNECTED', EMAIL)) }, false],
  ])('%s: what both verbs always said, byte for byte, but that no answer came', async (_, makes, isAnswered) => {
    for (const json of [[], ['--json']]) {
      const p = place(where), q = place(where)
      makes(p.bob.service)
      makes(q.bob.service)
      const stopped = await wait(p, { 10_000: () => { stops(p)(); p.bob.turns.set('bob', { ask: 'fix it', answer: 'Limit.' }) } }, ...json)
      const read = `harness show ${p.office ? '--machine office ' : ''}bob`
      expect([stopped.code, stopped.err]).toEqual(isAnswered ? [EXIT.ok, []]
        : [EXIT.failed, [`bob: its machine did not say whether it is at a usage limit; read it: ${read}`]])
      const unknown = isAnswered ? {} : { accountUnknown: true }
      if (json.length) expect(JSON.parse(stopped.out.join('\n'))).toEqual({ harnesses: [{ name: 'bob', id: 'bob', state: 'idle', ...unknown, next: [{ run: read, when: 'to read its answer' }] }] })
      else expect(stopped.out).toEqual([`bob: idle · read it: ${read}`])
      const said = await watch(q, { 10_000: () => { stops(q)(); q.bob.turns.set('bob', { ask: 'fix it', answer: 'Limit.' }) } }, ...json)
      if (json.length) expect(lines(said).map(({ event, state }) => [event, state])).toEqual([['working', 'working'], ['done', 'idle']])
      else expect(said.out.map((line) => line.replace(/^\S+ /, ''))).toEqual(['bob: working: asked: fix it', 'bob: done: Limit.'])
      // No account is named, nor anything the machine planted; the field that says none answered names none.
      expect([stopped.out, stopped.err, said.out, said.err].join('\n').replace('"accountUnknown"', '')).not.toMatch(/example\.invalid|account/i)
    }
  })

  it('30 minutes in which it works: 75 asks at most, whatever the service answers, and no list more than without it', async () => {
    const listed = (p: Place): number => p.bob.requests.filter((type) => type === 'agents_list').length
    const quiet = async (makes: (service: Service) => void): Promise<{ asks: number; lists: number }> => {
      const p = place(where)
      makes(p.bob.service)
      expect((await wait(p, {}, '--timeout', '30m')).code).toBe(EXIT.timeout)
      return { asks: p.bob.service.asks.length, lists: listed(p) }
    }
    const none = await quiet((service) => { service.instead = () => ({ error: 'UNSUPPORTED' }) }), held = await quiet(() => {})
    expect(held.asks).toBeLessThanOrEqual(75)
    expect(held.lists).toBe(none.lists)
    expect(none.asks).toBeLessThanOrEqual(75)
    // One that holds nothing: the 65th that asks, or a broken one.
    const full = await quiet((service) => { service.instead = () => ({ labels: true, cursor: 0, agents: [], events: [], held: false }) })
    expect(full.asks).toBeLessThanOrEqual(75)
    expect(full.lists).toBe(none.lists)
  })

  it('leaves no timer and no line behind as it ends, though an ask is held then', async () => {
    const p = place(where)
    expect((await wait(p, { 10_000: () => { p.bob.idles('bob', 'Done.') } })).code).toBe(EXIT.ok)
    await vi.advanceTimersByTimeAsync(0)
    expect([vi.getTimerCount(), p.here.closed, p.bob.closed]).toEqual([0, true, true])
    const asks = p.bob.service.asks.length
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(p.bob.service.asks).toHaveLength(asks)
  })
})

describe('several at once', () => {
  it('on three machines, one of them older: each ends as its own machine says', async () => {
    const here = new Machine('m', true), office = new Machine('office-id', false), old = new Machine('old-id', false)
    const ledger = new Ledger(ledgerPath(dir)), lead = { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' }
    for (const [machine, id] of [[here, 'ann'], [office, 'bob'], [old, 'cid']] as const) {
      machine.frames.push(frame(id))
      machine.turns.set(id, { ask: 'fix it', answer: 'Stopped.' })
      ledger.append({ at: NOW, depth: 1, by: lead, child: { machineId: machine.machineId, agentId: id, name: id } })
      setTimeout(() => { machine.idles(id); machine.service.tell(id, { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS }) }, 10_000)
    }
    old.service.instead = () => ({ error: 'UNSUPPORTED' })
    const its = await ran(waitCommand, ['ann,bob,cid'], here, { office: { 'office-id': office, 'old-id': old } })
    expect([its.code, its.out]).toEqual([EXIT.needsInput, [
      'ann: needs the person · at its 5-hour limit on Personal, resets 3:45 pm', '  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm',
      'Next: harness switch ann --account Work  (to have it go on there)',
      'bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm', '  14:00:10Z limit: 5-hour limit on Personal, resets 3:45 pm',
      'Next: harness switch bob --account Work --machine office-id  (to have it go on there)',
      'cid: idle · read it: harness show cid',
    ]])
  })

  it('a wait by an agent that stands at a limit itself goes on for the one it names, and says nothing of its own', async () => {
    const p = place('here')
    p.here.service.tell('lead', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
    const its = await ran(waitCommand, ['bob'], p.here, { then: {
      5_000: () => { p.here.service.tell('lead', { kind: 'not_switched', from: 'Personal', to: 'Work', by: 'auto', why: 'commands' }, { account: 'Personal', limit: STANDS }); p.here.service.tell('bob', null, { account: 'Work' }) },
      10_000: () => { p.here.idles('bob', 'Done.') },
    } })
    expect([its.code, its.out]).toEqual([EXIT.ok, ['bob: idle · read it: harness show bob']])
    expect(p.here.service.asks.every(({ agents }) => JSON.stringify(agents) === '["bob"]')).toBe(true)
  })

  it('watch --mine names the machine of each', async () => {
    const here = new Machine('m', true), office = new Machine('office-id', false), ledger = new Ledger(ledgerPath(dir))
    for (const [machine, id] of [[here, 'ann'], [office, 'bob']] as const) {
      machine.frames.push(frame(id))
      ledger.append({ at: NOW, depth: 1, by: { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' }, child: { machineId: machine.machineId, agentId: id, name: id } })
    }
    const then = { 10_000: () => { for (const [machine, id] of [[here, 'ann'], [office, 'bob']] as const) { machine.idles(id); machine.service.tell(id, { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS }) } } }
    const its = await ran(watchCommand, ['--mine', '--timeout', '1m'], here, { office, then })
    expect(its.out.slice(2).map((line) => line.replace(/^\S+ /, '')).sort()).toEqual([
      'ann @studio: limit: 5-hour limit on Personal, resets 3:45 pm', 'ann @studio: needs person',
      'bob @office: limit: 5-hour limit on Personal, resets 3:45 pm', 'bob @office: needs person',
    ])
    const json = lines(await ran(watchCommand, ['--mine', '--json', '--timeout', '1m'], here, { office }))
    expect(json.filter(({ event }) => event === 'limit').map(({ name, machine }) => [name, machine]).sort()).toEqual([['ann', 'studio'], ['bob', 'office']])
  })

  it('a harness with no name, of no engine that is known, is named by its id', async () => {
    const id = '0123456789abcdef', unnamed = () => {
      const p = place('here')
      p.here.frames.push(frame(id, { name: undefined, engine: undefined }))
      p.here.service.tell(id, { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
      p.here.idles(id)
      return p.here
    }
    expect((await ran(waitCommand, [id], unnamed())).out).toEqual(['01234567: needs the person · at its 5-hour limit on Personal, resets 3:45 pm', 'Next: harness switch 01234567 --account Work  (to have it go on there)'])
    expect((await ran(watchCommand, [id, '--timeout', '1m'], unnamed())).out[0].replace(/^\S+ /, '')).toBe('01234567: limit: 5-hour limit on Personal, resets 3:45 pm')
  })

  it('a cloud harness is on no account here: its machine is not asked', async () => {
    const p = place('here')
    p.here.frames.push(frame('dev', { engine: 'devin', location: 'cloud', cloud: { state: 'idle' } as Frame['cloud'] }))
    expect((await ran(waitCommand, ['dev'], p.here)).out).toHaveLength(1)
    expect(p.here.service.asks).toEqual([])
    const accounts = accountsFollowed(Date.now, () => {}), dev = { daemon: p.here, frame: p.here.frames.at(-1)!, remote: false }
    accounts.look([dev])
    expect([accounts.now(dev), await accounts.fresh(dev), accounts.news(dev), accounts.stoppedAt(dev)]).toEqual([null, null, [], null])
  })

  it.each<[string, NodeJS.ProcessEnv, string]>([
    ['here', {}, 'harness switch bob --account Work'],
    ['on another machine', {}, 'harness switch bob --account Work --machine office'],
    ['on another machine', { HARNESS_VIA_MCP: '1' }, 'harness_switch (name: "bob", account: "Work", machine: "office")'],
  ])('a Codex agent is switched as a Claude Code one is (#5900): %s, the next step switches it %j', async (where, env, step) => {
    const p = place(where)
    p.bob.frames = p.bob.frames.map((each) => each.id === 'bob' ? { ...each, engine: 'codex' } : each)
    const its = await ran(waitCommand, [...p.at, 'bob'], p.here, { office: p.office, env,
      then: { 10_000: () => { p.bob.idles('bob'); p.bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS }) } } })
    expect([its.code, its.out.at(-1)]).toEqual([EXIT.needsInput, `Next: ${step}  (to have it go on there)`])
  })

  it('the example of the guide shows what wait prints, and takes its next step', async () => {
    const { here } = place('here'), limit = { window: '5h', resetsAt: Date.parse('2026-12-19T18:10:00Z') } as const
    here.frames.push(frame('api-tests'))
    here.service.tell('api-tests', { kind: 'limit', limit }, { account: 'Personal', limit: { ...limit, next: 'Work' } })
    here.idles('api-tests', 'x')
    const { out } = await ran(waitCommand, ['api-tests'], here)
    expect(ACCOUNTS_USAGE).toContain(`\n    ${out[0]}\n  ${/^Next: (.*?) {2}\(/.exec(out.at(-1)!)![1]}`)
  })

  it('through the tools, the next step is a tool call', async () => {
    const p = place('on another machine')
    const its = await ran(waitCommand, ['--machine', 'office', 'bob'], p.here, { office: p.office, env: { HARNESS_VIA_MCP: '1' },
      then: { 10_000: () => { p.bob.idles('bob'); p.bob.service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS }) } } })
    expect(its.out.at(-1)).toBe('Next: harness_switch (name: "bob", account: "Work", machine: "office")  (to have it go on there)')
  })

  it('this computer\'s Harness from before the accounts is asked nothing', async () => {
    const p = place('here')
    p.here.features = ['dial-watch']
    const its = await ran(waitCommand, ['bob'], p.here, { then: { 10_000: () => { p.here.idles('bob', 'Done.') } } })
    expect([its.code, its.out, p.here.service.asks]).toEqual([EXIT.ok, ['bob: idle · read it: harness show bob'], []])
  })
})

describe('followAccounts', () => {
  const on = (service: Service, ids = new Set(['bob'])) => {
    let heard = 0
    const daemon = new Machine('m', true)
    daemon.service = service
    const its = followAccounts(daemon, ids, () => { heard++ }, Date.now)
    its.look()
    return { its, ids, heard: () => heard, after: () => service.asks.map(({ after }) => after) }
  }
  const draft = { kind: 'not_switched', from: 'Personal', to: 'Work', by: 'tap', why: 'draft' } as const
  const kinds = (news: Happened[]): string[] => news.map(({ kind, at }) => `${kind} ${at - NOW}`)

  it('asks for all there is, then for what comes after it, one ask at a time, each held', async () => {
    const service = new Service()
    service.tell('bob', draft, { account: 'Personal' })
    const { its, heard, after } = on(service)
    await vi.advanceTimersByTimeAsync(0)
    // What happened before is no news.
    expect([after(), its.news('bob'), its.now('bob'), heard()]).toEqual([[ALL, 1], [], { id: 'bob', account: 'Personal' }, 0])
    its.look()
    await vi.advanceTimersByTimeAsync(60 * SECOND)
    expect(service.asks.map(({ at }) => at / SECOND)).toEqual([0, 0, 25, 50])
    service.tell('bob', { kind: 'limit', limit: LIMIT }, { account: 'Personal', limit: STANDS })
    await vi.advanceTimersByTimeAsync(0)
    expect([heard(), kinds(its.news('bob')), its.news('bob'), its.stoppedAt('bob')]).toEqual([1, ['limit 60000'], [], NOW + 60_000])
    expect(after().at(-1)).toBe(2)
    its.close()
  })

  it('a cursor lower than before: what is new is told, and nothing twice', async () => {
    const service = new Service()
    const { its, after } = on(service)
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    for (const ms of [0, 10, 20]) { service.tell('bob', { ...draft, at: NOW + ms }, {}); await vi.advanceTimersByTimeAsync(4 * SECOND); its.look() }
    expect(kinds(its.news('bob'))).toEqual(['not_switched 0', 'not_switched 10', 'not_switched 20'])
    // Its file is lost, with the last two in the new one again, and one that is new.
    service.seq = 0
    service.events = []
    for (const ms of [10, 20, 30]) service.tell('bob', { ...draft, at: NOW + ms }, {})
    service.seq = 2
    service.events = service.events.slice(1).map((event, i) => ({ ...event, seq: i + 1 }))
    // Its process began again without it, which ends the ask that was held.
    service.close()
    await vi.advanceTimersByTimeAsync(25 * SECOND)
    its.look()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(kinds(its.news('bob'))).toEqual(['not_switched 30'])
    its.look()
    expect(after().at(-1)).toBe(2)
    service.tell('bob', { ...draft, at: NOW + 40 }, {})
    await vi.advanceTimersByTimeAsync(0)
    expect(kinds(its.news('bob'))).toEqual(['not_switched 40'])
    its.close()
  })

  it.each<[string, (service: Service) => Json, number]>([
    ['is refused', () => ({ error: 'INVALID_REQUEST' }), 75],
    ['is not held', () => ({ labels: true, cursor: 4, agents: [], events: [], held: false }), 75],
    ['is answered with what was told', () => ({ labels: true, cursor: 4, agents: [], events: [{ ...draft, seq: 4, agentId: 'bob', at: NOW, account: 'Personal' }] }), 75],
    ['is answered with a lower number each time', (service) => ({ labels: true, cursor: 10_000 - service.asks.length, agents: [], events: [] }), 75],
    ['has something new each time', (service) => ({ labels: true, cursor: service.asks.length, agents: [], events: [{ ...draft, seq: service.asks.length, agentId: 'bob', at: Date.now(), account: 'Personal' }] }), 601],
  ])('an ask that %s is no round without an end: 30 minutes of looks, 4 a second', async (_, answer, most) => {
    const service = new Service()
    service.instead = () => answer(service)
    const { its } = on(service)
    for (let i = 0; i < 4 * 60 * 30; i++) { await vi.advanceTimersByTimeAsync(250); its.look() }
    expect(service.asks.length).toBeGreaterThan(most / 2)
    expect(service.asks.length).toBeLessThanOrEqual(most)
    its.close()
  })

  it('fresh: asked by itself within 10 s, with what happened until then, which the held ask doesn\'t tell again', async () => {
    const service = new Service(), { its, heard } = on(service)
    await vi.advanceTimersByTimeAsync(0)
    // Told to the one that asks, before those that are held hear of it.
    service.seq = 1
    service.events.push({ ...draft, seq: 1, agentId: 'bob', at: NOW, account: 'Personal' })
    service.agents.set('bob', { id: 'bob', account: 'Personal', limit: STANDS })
    expect([await its.fresh('bob'), kinds(its.news('bob'))]).toEqual([{ id: 'bob', account: 'Personal', limit: STANDS }, ['not_switched 0']])
    await vi.advanceTimersByTimeAsync(25 * SECOND)
    expect([kinds(its.news('bob')), heard()]).toEqual([[], 0])
    expect(service.asks.slice(2, 4).map(({ after }) => after)).toEqual([undefined, ALL])
    service.instead = () => new Promise(() => {})
    let asked: LabelledAgent | null | 'unanswered' | 'not yet' = 'not yet'
    void its.fresh('bob').then((value) => { asked = value })
    // Past the service's own wait for a stop being worked, and its answer (#5964).
    await vi.advanceTimersByTimeAsync(9_999)
    expect(asked).toBe('not yet')
    await vi.advanceTimersByTimeAsync(1)
    // No answer, which is not "nothing to say" (#5964), and not known any more either.
    expect([asked, its.now('bob')]).toEqual(['unanswered', null])
    its.close()
  })

  it('fresh comes after the first ask where that is under way, and says what it knows where the events can\'t be had', async () => {
    const service = new Service()
    service.tell('bob', draft, { account: 'Personal' })
    const { its } = on(service)
    expect([await its.fresh('bob'), its.news('bob')]).toEqual([{ id: 'bob', account: 'Personal' }, []])
    service.seq = 2
    service.instead = ({ after }) => after === ALL ? { error: 'SERVICE_UNAVAILABLE' } : null
    expect([await its.fresh('bob'), its.news('bob')]).toEqual([{ id: 'bob', account: 'Personal' }, []])
    its.close()
  })

  it('fresh asks again while its machine has not read the agent, 10 s in all, however long the last one takes (#6048)', async () => {
    const service = new Service(), { its } = on(service)
    await vi.advanceTimersByTimeAsync(0)
    const from = Date.now(), before = service.asks.length
    service.agents.set('bob', { id: 'bob', account: 'Personal' })
    // The second has no answer at all.
    service.instead = () => service.asks.length > before + 1 ? new Promise(() => {}) : { labels: true, cursor: 0, agents: [{ id: 'bob', account: 'Personal' }], events: [], unread: true }
    const asked = its.fresh('bob').then((value) => [value, Date.now() - from])
    await vi.advanceTimersByTimeAsync(20 * SECOND)
    expect(await asked).toEqual(['unanswered', 10_000])
    expect([service.asks.length - before, its.now('bob')]).toEqual([2, null])
    its.close()
  })

  it.each<[string, Json, Json?]>([
    ['shows a limit', { agents: [{ id: 'bob', account: 'Personal', limit: STANDS }], unread: true }],
    ['shows a switch', { agents: [{ id: 'bob', account: 'Personal', switching: { to: 'Work', by: 'auto' } }], unread: true }, { unread: true }],
    ['says it in no way that is known', { agents: [{ id: 'bob', account: 'Personal' }], unread: 'yes' }],
  ])('fresh takes an answer that %s, and asks no more (#6048)', async (_, answer, says = {}) => {
    const service = new Service(), { its } = on(service)
    await vi.advanceTimersByTimeAsync(0)
    service.instead = () => ({ labels: true, cursor: 0, events: [], ...answer })
    const asked = its.fresh('bob')
    await vi.advanceTimersByTimeAsync(20 * SECOND)
    expect([await asked, service.asks.filter(({ after }) => after === undefined).length]).toEqual([{ ...answer.agents[0], ...says }, 1])
    its.close()
  })

  it('fresh waits for the first ask, and no longer than that one does', async () => {
    const service = new Service()
    service.instead = () => new Promise(() => {})
    const { its } = on(service), from = Date.now(), asked = its.fresh('bob').then((value) => [value, Date.now() - from])
    await vi.advanceTimersByTimeAsync(20 * SECOND)
    // As long as its own asks: the first one is what it has of the machine until then (#5964).
    expect(await asked).toEqual(['unanswered', 10_000])
    expect(service.asks).toHaveLength(1)
    // It is back before anything else was asked.
    service.instead = null
    service.tell('bob', draft, { account: 'Personal' })
    expect(await its.fresh('bob')).toEqual({ id: 'bob', account: 'Personal' })
    expect(its.news('bob')).toEqual([])
    its.close()
  })

  it('names 128 at most, none where there is nobody, and another once it is followed', async () => {
    const service = new Service(), ids = new Set<string>(), { its } = on(service, ids)
    expect(service.asks).toEqual([])
    for (let i = 0; i < 200; i++) ids.add(`h${i}`)
    its.look()
    await vi.advanceTimersByTimeAsync(0)
    expect((service.asks[0].agents as string[]).length).toBe(128)
    ids.clear()
    ids.add('zed')
    await vi.advanceTimersByTimeAsync(25 * SECOND)
    expect(service.asks.at(-1)!.agents).toEqual(['zed'])
    its.close()
  })

  it('once it is closed nothing is heard or asked', async () => {
    const service = new Service(), { its, heard } = on(service)
    await vi.advanceTimersByTimeAsync(0)
    its.close()
    service.tell('bob', draft, {})
    await vi.advanceTimersByTimeAsync(MINUTE)
    its.look()
    expect([heard(), its.news('bob'), service.asks.length]).toEqual([0, [], 2])
  })
})

describe('how an event is said', () => {
  const event = (over: Partial<Happened>): Happened => ({ seq: 1, agentId: 'bob', at: NOW, kind: 'limit', account: 'Personal', limit: LIMIT, next: 'Work', ...over })
  const went = (over: Partial<Happened> = {}): Happened => event({ kind: 'switched', limit: undefined, from: 'Personal', to: 'Work', by: 'agent', next: null, ...over })
  const not = (over: Partial<Happened>): Happened => went({ kind: 'not_switched', ...over })

  it.each<[string, Happened, string]>([
    ['a limit', event({}), 'limit: 5-hour limit on Personal, resets 3:45 pm'],
    ['a model\'s, with no reset known', event({ limit: { window: 'model', model: 'Opus', resetsAt: null } }), 'limit: Opus limit on Personal'],
    ['of an account nobody can tell', event({ account: 'Unknown account' }), 'limit: 5-hour limit, resets 3:45 pm'],
    ['of a person with one account', event({ account: 'System default', next: null }), 'limit: 5-hour limit, resets 3:45 pm'],
    ['on System default, with another to go to', event({ account: 'System default' }), 'limit: 5-hour limit on System default, resets 3:45 pm'],
    ['a switch by an agent', went(), 'switched: Personal to Work, by an agent'],
    ['by a tap', went({ by: 'tap' }), 'switched: Personal to Work, by a tap'],
    ['by itself', went({ by: 'auto' }), 'switched: Personal to Work, automatically'],
    ['from an account that is gone', went({ from: 'Unknown account' }), 'switched: to Work, by an agent'],
    ['to one that is gone', went({ to: undefined }), 'switched: from Personal, by an agent'],
    ['between two that are', went({ from: undefined, to: 'Unknown account' }), 'switched: by an agent'],
    ['one whose message may be lost', went({ why: 'unsure' }), 'switched: Personal to Work, by an agent, check that it went on'],
    ['one that came back', not({ why: 'went_back' }), 'not switched: Work did not start, still on Personal'],
    ['to one at its limit', not({ why: 'no_room' }), 'not switched: Work is at its limit, still on Personal'],
    ['to one the person paused', not({ why: 'paused' }), 'not switched: Work is paused, still on Personal'],
    ['with none to go to', not({ why: 'no_room', to: undefined }), 'not switched: no account has room, still on Personal'],
    ['to one that is signed out', not({ why: 'signed_out' }), 'not switched: Work is signed out, still on Personal'],
    ['with background commands', not({ why: 'commands' }), 'not switched: background commands would stop, still on Personal'],
    ['with a draft', not({ why: 'draft' }), 'not switched: it has unsent text, still on Personal'],
    ['in two panes', not({ why: 'two_panes' }), 'not switched: it is open in another pane, still on Personal'],
    ['while it worked', not({ why: 'busy' }), 'not switched: it was busy, still on Personal'],
    ['on a full disk', not({ why: 'disk' }), 'not switched: not enough disk space, still on Personal'],
    ['with another copy there', not({ why: 'other_copy' }), 'not switched: Work already has another copy of this conversation, still on Personal'],
    ['with its history on another disk', not({ why: 'history_apart' }), 'not switched: Work keeps its history on another disk, still on Personal'],
    ['as it asks the person', not({ why: 'asks' }), 'not switched: it waits on a choice in its terminal, still on Personal'],
    ['when something could not be read just now', not({ why: 'not_ready' }), "not switched: it couldn't be switched just now, still on Personal"],
    ['on an account no one lists', not({ why: 'home_unknown' }), "not switched: Harness can't tell which account it is on, still on Personal"],
    ['refused by the lab', not({ why: 'lab_refused', account: 'Work' }), 'not switched: Codex can\'t continue this conversation on Work'],
    ['to one whose login no longer works', not({ why: 'login_expired', account: 'Work' }), 'not switched: Work has to be signed in to again'],
    ['with no end known', not({ why: 'unsure' }), 'not switched: it is not known how it ended, check the agent'],
    ['that stopped', not({ why: 'stopped' }), 'not switched: it stopped on the way'],
    ['for a reason that is newer than this', not({ why: undefined }), 'not switched: still on Personal'],
    ['with nothing known', not({ why: undefined, from: undefined, to: undefined }), 'not switched: it is not known why'],
    ['that came back from nowhere known', not({ why: 'went_back', from: undefined, to: 'Unknown account' }), 'not switched: the other account did not start'],
    ['to nowhere known, signed out', not({ why: 'signed_out', from: undefined, to: undefined }), 'not switched: the other account is signed out'],
    ['to nowhere known, with a copy', not({ why: 'other_copy', from: undefined, to: undefined }), 'not switched: the other account already has another copy of this conversation'],
    ['to nowhere known, refused', not({ why: 'lab_refused', to: undefined }), 'not switched: Codex can\'t continue this conversation on the other account'],
  ])('%s', (_, its, line) => {
    expect(eventSaid(its, 'Codex')).toBe(line)
  })

  it('a limit that is said late, as of when it happened; one that stands, as of now', () => {
    expect(eventSaid(event({}), 'Codex', RESET)).toBe('limit: 5-hour limit on Personal has reset, and it has not gone on')
  })

  it('for a program: what is known, and times as ISO', () => {
    expect(eventFields(event({ limit: { window: 'model', model: 'Opus', resetsAt: RESET }, next: null }))).toEqual({ account: 'Personal', limit: { window: 'model', model: 'Opus', resetsAt: ISO, next: null } })
    expect(eventFields(event({ account: 'Unknown account', limit: { window: 'other', resetsAt: null } }))).toEqual({ limit: { window: 'other', resetsAt: null, next: 'Work' } })
    expect(eventFields(went())).toEqual({ from: 'Personal', to: 'Work', by: 'agent' })
    expect(eventFields(not({ why: 'draft', from: 'Unknown account', to: undefined }))).toEqual({ by: 'agent', why: 'draft' })
  })
})

describe('what a look means', () => {
  const at = { id: 'bob', account: 'Personal', limit: STANDS }, going = { id: 'bob', switching: { to: null, by: 'auto' } } as const
  const waits = { id: 'bob', switching: { to: 'Work', by: 'tap', waits: 'turn' } } as const, queued = { id: 'bob', switching: { to: 'Work', by: 'auto', waits: 'queue' } } as const
  it.each<[string, string, LabelledAgent | null, string | null]>([
    ['idle, at no limit', 'idle', { id: 'bob' }, 'idle'], ['idle, nothing known', 'idle', null, 'idle'],
    ['idle at its limit', 'idle', at, 'limit'], ['its menu', 'needs-input', at, 'limit'], ['a question of another turn', 'needs-input', { id: 'bob' }, 'needs-input'],
    ['stopped, held or failed, also at a limit', 'stopped', at, 'stopped'], ['stopped on its way to another account', 'stopped', going, null], ['idle on its way', 'idle', going, null],
    ['at its limit on its way', 'limit', { ...at, ...going }, null], ['at a limit that is gone', 'limit', { id: 'bob' }, null], ['at a limit nobody can tell now', 'limit', null, null],
    ...['stopped', 'gone', 'closed', 'held', 'failed', 'needs-input'].map((looked): [string, string, LabelledAgent, string] => [`${looked} while its switch waits`, looked, waits, looked]),
    ...['stopped', 'gone', 'closed', 'held', 'failed'].map((looked): [string, string, LabelledAgent, string] => [`${looked} at its limit while its switch waits`, looked, { ...at, ...waits }, looked]),
    ...['stopped', 'gone', 'closed', 'held', 'failed', 'needs-input'].map((looked): [string, string, LabelledAgent, string] => [`${looked} while its switch stands in the queue`, looked, queued, looked]),
    ...['stopped', 'gone', 'closed', 'held', 'failed'].map((looked): [string, string, LabelledAgent, string] => [`${looked} at its limit while its switch stands in the queue`, looked, { ...at, ...queued }, looked]),
    ['idle as its switch waits', 'idle', waits, null], ['at its limit as its switch waits', 'limit', { ...at, ...waits }, null], ['its menu as its switch waits', 'needs-input', { ...at, ...waits }, null],
  ])('%s', (_, looked, its, end) => { expect(waitEnds(looked, its)).toBe(end) })

  it('at rest for 2 minutes while its switch waits for its turn is what it looks like; while one stands in the queue or moves it never is', () => {
    const ends = (looked: string, its: LabelledAgent) => [119_999, 120_000].map((restedMs) => waitEnds(looked, its, restedMs))
    expect([ends('idle', waits), ends('limit', { ...at, ...waits }), ends('needs-input', { ...at, ...waits }), ends('idle', going)]).toEqual([[null, 'idle'], [null, 'limit'], [null, 'limit'], [null, null]])
    expect(['idle', 'done', 'background', 'limit', 'needs-input'].map((looked) => ends(looked, { ...at, ...queued }))).toEqual(Array(5).fill([null, null]))
  })

  it('the 2 minutes are those of a switch that waits for its turn, each time anew', () => {
    let now = NOW
    const rest = restOf(() => now), after = (its: LabelledAgent, ms: number): number => { now += ms; return rest.for(its) }
    expect([after(waits, 0), after(waits, 100_000), after(queued, 100_000), after(waits, 100_000), after(waits, 100_000)]).toEqual([0, 100_000, 0, 0, 100_000])
  })

  it('a limit never offers an account by a name that is none, and reads well with none', () => {
    const end = (over: Partial<LabelledAgent>, next: string | null) => limitEnd({ ...at, ...over, limit: { ...LIMIT, next } }, 'Codex', NOW, null, (label) => ({ run: `switch ${label}`, when: 'to go on' }), 'accounts --next codex')
    expect(end({ account: 'Unknown account' }, 'Unknown account')).toEqual({ said: 'at its 5-hour limit, resets 3:45 pm', next: [{ tell: 'its machine did not say which account is next; read it: accounts --next codex' }] })
    expect(end({ account: undefined }, 'Work')).toEqual({ said: 'at its 5-hour limit, resets 3:45 pm', next: [{ run: 'switch Work', when: 'to go on' }] })
    expect(end({ account: null }, null).said).toBe('at its 5-hour limit, resets 3:45 pm')
    expect(end({ account: 'System default' }, null).said).toBe('at its 5-hour limit, resets 3:45 pm')
    expect(end({ account: 'System default' }, 'Work').said).toBe('at its 5-hour limit on System default, resets 3:45 pm')
  })
})

describe('watchedAccount', () => {
  const stop: Happened = { seq: 1, agentId: 'bob', at: NOW - MINUTE, kind: 'limit', account: 'Personal', limit: LIMIT, next: 'Work' }
  const switched: Happened = { seq: 2, agentId: 'bob', at: NOW, kind: 'switched', account: 'Work', from: 'Personal', to: 'Work', by: 'auto', next: null }
  const at = { id: 'bob', account: 'Personal', limit: STANDS }, going = { switching: { to: 'Work', by: 'auto' } } as const
  /** Each look in turn: how it stands then, what is heard with that, and what the look found; and all that comes of it. */
  async function watched(...looks: [its: LabelledAgent | null, news: Happened[], event: WatchEvent | 'limit'][]): Promise<string[]> {
    const said: string[] = []
    let its: LabelledAgent | null = null, news: Happened[] = [], stoppedAt: number | null = null
    const accounts = { now: () => its, fresh: async () => its, news: () => news.splice(0), stoppedAt: () => stoppedAt, look: () => {}, close: () => {} }
    const account = watchedAccount(accounts, { daemon: new Machine('m', true), frame: { id: 'bob' }, remote: false }, ({ kind, at: when, account: on }) => { said.push(`${kind} ${(when - NOW) / MINUTE} ${on}`) }, () => NOW)
    for (const [stands, heard, event] of looks) {
      its = stands
      news = [...heard]
      stoppedAt = heard.find(({ kind }) => kind === 'limit')?.at ?? stoppedAt
      said.push(`${await account.saidAs(event)}`)
    }
    return said
  }

  it('a stop: its limit, then that it needs the person, once, however it looks; and again at the next', async () => {
    expect(await watched([at, [stop], 'needs_person'], [at, [], 'limit'], [at, [], 'background'], [at, [], 'stopped'])).toEqual(['limit -1 Personal', 'needs_person', 'said', 'said', 'stopped'])
    expect(await watched([at, [stop], 'limit'], [{ id: 'bob' }, [], 'working'], [at, [{ ...stop, at: NOW }], 'limit'])).toEqual(['limit -1 Personal', 'needs_person', 'working', 'limit 0 Personal', 'needs_person'])
  })

  it('a limit that stands with no event told is said as of now, and not again as that comes', async () => {
    expect(await watched([at, [], 'limit'], [at, [stop], 'limit'])).toEqual(['limit 0 Personal', 'needs_person', 'said'])
    expect(await watched([{ id: 'bob', limit: STANDS }, [], 'idle'])).toEqual(['limit 0 Unknown account', 'needs_person'])
  })

  it('on its way to another account it is nothing until it is there, but for the turn it was in', async () => {
    const way = { id: 'bob', account: 'Personal', ...going }
    expect(await watched([way, [], 'working'], [way, [], 'done'], [way, [], 'stopped'], [way, [], 'working'], [{ id: 'bob', account: 'Work' }, [switched], 'working'])).toEqual(['working', 'null', 'null', 'null', 'switched 0 Work', 'working'])
    expect(await watched([{ ...at, ...going }, [], 'stopped'], [{ ...at, ...going }, [], 'working'])).toEqual(['limit 0 Personal', 'null', 'null'])
  })

  it('while its switch only waits it is what it looks like, but for idle and its limit', async () => {
    const waits = { switching: { to: 'Work', by: 'tap', waits: 'turn' } } as const, way = { id: 'bob', account: 'Personal', ...waits }
    const events = ['working', 'needs_person', 'held', 'failed', 'stopped', 'done', 'idle', 'background', 'working'] as const
    expect(await watched(...events.map((event): [LabelledAgent, Happened[], WatchEvent] => [way, [], event]))).toEqual(['working', 'needs_person', 'held', 'failed', 'stopped', 'null', 'null', 'null', 'working'])
    expect(await watched([{ ...at, ...waits }, [stop], 'needs_person'], [{ ...at, ...waits }, [], 'limit'], [{ ...at, ...waits }, [], 'stopped'])).toEqual(['limit -1 Personal', 'null', 'null', 'stopped'])
  })

  it('looked at as if at a limit that it has left, or that nobody can tell now, it is looked at again', async () => {
    expect(await watched([{ id: 'bob' }, [], 'limit'], [null, [], 'limit'], [null, [], 'done'])).toEqual(['null', 'null', 'done'])
  })
})

it('the help of each verb says what it says of accounts, limits and switches', () => {
  expect(WAIT_USAGE).toContain('usage limit')
  expect(WAIT_USAGE).toMatch(/3 one needs the person \([^)]*usage limit/)
  expect(WATCH_USAGE).toMatch(/limit \(.*switched \(.*not_switched/s)
  expect(PS_USAGE).toMatch(/account .*runs on/)
  expect(SHOW_USAGE).toMatch(/account .*usage limit/s)
})
