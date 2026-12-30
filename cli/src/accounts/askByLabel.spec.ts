import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { createAskByLabel, stillOn, type AskByLabelDeps } from './askByLabel.js'
import type { Look } from './coreDoor.js'
import type { Account, AccountState, Identity, SwitchBy, SwitchWhy } from './types.js'

/** The switcher, as far as an ask can tell: what it is asked, and what the agent's row says then. The real one is in
 *  services/accounts.spec.ts. */
const MINUTE = 60_000, NOW = 1_790_000_000_000
const folder = (id: string, name: string | null, over: Partial<Account> = {}): Account =>
  ({ id, engine: 'claude', home: `/made-up/${id}`, name, made: true, key: id.repeat(16), number: 1, ...over })
const A = folder('a', 'Personal'), B = folder('b', 'Work', { number: 2 }), C = folder('c', null, { number: 3 })

let accounts: Account[], identities: Map<string, Identity>, row: AgentView, doing: Look
/** The agent can't be looked at, or that isn't known yet. */
let unseen: Error | Promise<Error> | null
let state: AccountState | null, under: 'same' | 'ALREADY' | null, until: number | null
/** What the switcher's check says, as asked [by] someone. */
let check: ((by: SwitchBy) => Promise<{ why: SwitchWhy; until?: number; commands?: number } | null>), wanted: object[], read: string[]
/** The background commands the agent runs (null: nobody can count them), and the Nows the switcher was told: `true` with the
 *  consent to stop all of its work. */
let running: number | null, hurried: [string, number, true?][]
let asks: ReturnType<typeof createAskByLabel>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  accounts = [A, B, C]
  identities = new Map(accounts.map(({ id, key }) => [id, { state: 'in', key: key!, email: 'planted@example.invalid', organization: 'planted', plan: null }]))
  row = { agentId: 'one', engine: 'claude', active: true, claudeHome: A.home, transcriptPath: null } as unknown as AgentView
  doing = { state: 'idle', dialog: null, commands: 0 }; unseen = null
  state = null; under = null; until = null; check = async () => null; wanted = []; read = []; running = 0; hurried = []
  const deps: AskByLabelDeps = {
    store: { look: async () => {}, list: (engine) => accounts.filter((each) => each.engine === engine) },
    switcher: {
      meets: () => under, hurry: async (agentId: string, mayEnd: number, stopsWork?: boolean) => {
        hurried.push(stopsWork ? [agentId, mayEnd, true] : [agentId, mayEnd])
        if (state) says({ ...state, show: 'moving' })
        return 'ok'
      }, heldUntil: async () => until, check: (_row, _to, _mayEnd, by) => check(by), takesNew: (_to, by) => check(by), state: () => state,
      ask: ({ row: its, to, ...want }) => {
        wanted.push({ agentId: its.agentId, to: to!.id, ...want })
        if (under) return { error: 'ALREADY' }
        under = 'same'
        says({ show: want.self ? 'waiting' : 'moving', to: to!.id })
        return { state: want.self ? 'waiting' : 'moving', ended: Promise.resolve('done') }
      },
    },
    door: { look: async () => { if (unseen) throw await unseen; return doing } },
    commands: async () => running,
    rows: async () => [row],
    identity: (id) => identities.get(id) ?? { state: 'unknown' },
    readNow: async ({ id }) => { read.push(id); identities.set(id, identities.get(id) ?? { state: 'in', key: id.repeat(16), email: null, organization: null, plan: null }); return identities.get(id)! },
    canMove: async () => true, home: '/made-up', env: async () => ({}), now: () => NOW,
  }
  asks = createAskByLabel(deps)
})
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

/** The agent's row says this from now on. */
function says(its: AccountState | null): void {
  state = its
  asks.changed('one')
}
const ask = (over: object = {}, closed?: AbortSignal) => asks.answer({ agentId: 'one', label: 'Work', by: 'agent', ...over }, closed)
const turns = async (): Promise<void> => { for (let i = 0; i < 50; i++) await Promise.resolve() }
const both = { account: 'Work', from: 'Personal' }

describe('an ask by a label', () => {
  it('is the person\'s pick of that account, by an agent, which ends none of its commands', async () => {
    const answer = ask()
    await turns()
    says({ show: 'moved', from: 'a', to: 'b' })
    expect(await answer).toEqual({ state: 'done', ...both })
    expect(wanted).toEqual([{ agentId: 'one', to: 'b', stop: null, by: 'agent', named: true, mayEnd: 0, self: false }])
  })

  it('of a Codex agent is asked for as a Claude Code one\'s is (#5900)', async () => {
    accounts = [folder('x', 'Personal', { engine: 'codex' }), folder('y', 'Work', { engine: 'codex' })]
    row = { ...row, engine: 'codex', claudeHome: null, codexHome: '/made-up/x' }
    const answer = ask()
    await turns()
    says({ show: 'moved', from: 'x', to: 'y' })
    expect(await answer).toEqual({ state: 'done', account: 'Work', from: 'Personal' })
    expect(wanted).toEqual([{ agentId: 'one', to: 'y', stop: null, by: 'agent', named: true, mayEnd: 0, self: false }])
  })

  it.each<[string, AccountState | null, object]>([
    ['it waits for its agent after all', { show: 'waiting', from: 'a', to: 'b' }, { state: 'waiting', ...both }],
    ['it moved, and nobody knows if the message was taken', { show: 'moved', why: 'unsure', from: 'a', to: 'b' }, { state: 'done', ...both }],
    ...(['busy', 'asks', 'waited', 'disk', 'draft', 'other_copy', 'two_panes', 'signed_out', 'went_back', 'lab_refused', 'stopped', 'unsure', 'history_apart', 'not_ready',
      'home_unknown'] as const).map(
      (why): [string, AccountState, object] => [why, { show: 'refused', why, from: 'a', to: 'b' }, { error: why.toUpperCase(), ...both }]),
    ['no_room', { show: 'refused', why: 'no_room', from: 'a', to: 'b', resetsAt: NOW + MINUTE }, { error: 'NO_ROOM', ...both, resetsAt: NOW + MINUTE }],
    ['commands', { show: 'refused', why: 'commands', from: 'a', to: 'b', commands: 2 }, { error: 'COMMANDS', ...both, commands: 2 }],
    ['the lab refused it there, and it is back', { show: 'refused', why: 'lab_refused', from: 'a', to: 'b', back: true }, { error: 'LAB_REFUSED', ...both, back: true }],
    ['the person cancelled it', null, { error: 'CANCELLED', ...both }],
    ['the person picked another account', { show: 'moving', from: 'a', to: 'c' }, { error: 'ALREADY', ...both }],
    ['the person took the choice', { show: 'moving', stop: 's' }, { error: 'ALREADY', ...both }],
  ])('is answered as it ends, or waits: %s', async (_, its, answer) => {
    const asked = ask()
    await turns()
    asks.changed('two')
    says({ show: 'moving', from: 'a', to: 'b' })
    says(its)
    // What comes after that is another's.
    says(null)
    expect(await asked).toEqual(answer)
  })

  it('is answered after 25 s: it goes on', async () => {
    const asked = ask()
    await vi.advanceTimersByTimeAsync(24_999)
    let over = false
    void asked.then(() => { over = true })
    await turns()
    expect(over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await asked).toEqual({ state: 'moving', ...both })
  })

  it.each([['working', {}], ['asks', { asks: true }]] as const)('for an agent at work or that asks (%s) is answered at once, with another switch before it too: what it waits for', async (its, more) => {
    doing = { ...doing, state: its }
    expect(await ask()).toEqual({ state: 'waiting', ...both, ...more })
  })

  // Asked again while it waits, once the queue came to it, or as a Now went back to waiting: what it does then, not before (#6023).
  it.each<[string, object, AccountState['show'] | null]>([
    ['asked again', {}, 'waiting'], ['after others in the queue', {}, null], ['whose Now went back to it', { now: true }, null],
  ])('that comes to wait says so of an agent that asks by then: %s', async (_, over, before) => {
    const waits: AccountState = { show: 'waiting', from: 'a', to: 'b' }
    for (const [state_, more] of [['asks', { asks: true }], ['working', {}]] as const) {
      under = before && 'same'
      state = before && { ...waits, show: before }
      doing = { ...doing, state: before ? state_ : 'idle' }
      const answer = ask(over)
      await turns()
      doing = { ...doing, state: state_ }
      says(waits)
      expect(await answer).toEqual({ state: 'waiting', ...both, ...more })
    }
  })

  it('that waits for an agent nobody can look at waits for its turn', async () => {
    under = 'same'
    state = { show: 'waiting', from: 'a', to: 'b' }
    unseen = new Error('planted')
    expect(await ask()).toEqual({ state: 'waiting', ...both })
  })

  it('that waits says so after 25 s too, where its agent is still being looked at', async () => {
    under = 'same'
    state = { show: 'waiting', from: 'a', to: 'b' }
    unseen = new Promise(() => {})
    const asked = ask()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await asked).toEqual({ state: 'waiting', ...both })
  })

  it('of itself is answered at once, whatever its screen shows', async () => {
    expect(await ask({ self: true })).toEqual({ state: 'waiting', ...both })
    expect(wanted).toMatchObject([{ self: true }])
  })

  it('that can\'t be checked in 25 s is refused, and is not asked of anybody later', async () => {
    let checked!: () => void
    check = () => new Promise((resolve) => { checked = () => { resolve(null) } })
    const asked = ask()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await asked).toEqual({ error: 'BUSY' })
    checked()
    await turns()
    expect(wanted).toEqual([])
  })

  it('whose connection closed leaves no timer, no listener and no answer to wait for; one that was not queued yet never is', async () => {
    const first = new AbortController(), asked = ask({}, first.signal)
    await turns()
    expect([wanted.length, vi.getTimerCount(), getEventListeners(first.signal, 'abort').length]).toEqual([1, 1, 1])
    first.abort()
    expect(await asked).toEqual({ state: 'moving', ...both })
    expect([vi.getTimerCount(), getEventListeners(first.signal, 'abort').length]).toEqual([0, 0])
    state = under = null
    let checked!: () => void
    check = () => new Promise((resolve) => { checked = () => { resolve(null) } })
    const second = new AbortController(), other = ask({}, second.signal)
    await turns()
    second.abort()
    expect(await other).toEqual({ error: 'BUSY' })
    checked()
    await turns()
    expect(wanted).toHaveLength(1)
  })

  it('closed just as it was queued is over too', async () => {
    const closed = new AbortController()
    const asked = ask({}, closed.signal)
    vi.spyOn(asks, 'changed').mockImplementation(() => { closed.abort() })
    expect(await asked).toEqual({ state: 'moving', ...both })
  })

  it('that comes twice at once is one: the second finds the first under way, and both hear its end', async () => {
    const checks = vi.fn(async () => null)
    check = checks
    const one = ask(), two = ask()
    await turns()
    says({ show: 'moved', from: 'a', to: 'b' })
    expect(await Promise.all([one, two])).toEqual([{ state: 'done', ...both }, { state: 'done', ...both }])
    expect([checks.mock.calls.length, wanted.length]).toEqual([1, 1])
  })

  it('for another agent doesn\'t wait for it', async () => {
    check = () => new Promise(() => {})
    const stuck = ask(), other = ask({ agentId: 'two' })
    expect(await other).toEqual({ error: 'NOT_FOUND' })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await stuck).toEqual({ error: 'BUSY' })
  })

  it('that broke leaves the next one its turn', async () => {
    check = async () => {
      check = async () => null
      throw new Error('planted')
    }
    const broken = ask(), next = ask()
    await expect(broken).rejects.toThrow()
    await turns()
    says({ show: 'moved', from: 'a', to: 'b' })
    expect(await next).toEqual({ state: 'done', ...both })
  })

  it('of one that is being restarted, whose engine is gone just then, joins it', async () => {
    row = { ...row, active: false } as AgentView
    expect(await ask()).toEqual({ error: 'NOT_FOUND' })
    under = 'same'
    state = { show: 'moving', from: 'a', to: 'b' }
    const asked = ask()
    await turns()
    says({ show: 'moved', from: 'a', to: 'b' })
    expect(await asked).toEqual({ state: 'done', ...both })
    expect(wanted).toEqual([])
  })

  it('that the person was faster than is ALREADY, before the checks and after them', async () => {
    under = 'ALREADY'
    expect(await ask()).toEqual({ error: 'ALREADY', ...both })
    under = null
    check = async () => { under = 'ALREADY'; return null }
    expect(await ask()).toEqual({ error: 'ALREADY', ...both })
  })

  it('is held by the minute, rounded up, and says how long ago it was, and a person\'s is not', async () => {
    until = NOW + 5 * MINUTE + 1
    expect(await ask()).toEqual({ error: 'TOO_SOON', ...both, minutes: 6, ago: 4 })
    until = NOW + 1
    expect(await ask()).toEqual({ error: 'TOO_SOON', ...both, minutes: 1, ago: 9 })
    doing = { ...doing, state: 'working' }
    expect(await ask({ by: 'tap' })).toEqual({ state: 'waiting', ...both })
    expect(wanted).toMatchObject([{ by: 'tap', mayEnd: 0, self: false }])
  })

  it('finds the folder of one account that is signed in, though nobody asked since the service started', async () => {
    const twin = folder('d', 'Work', { number: 2, key: B.key })
    accounts = [A, B, twin, C]
    identities = new Map([['b', { state: 'out' }]])
    doing = { ...doing, state: 'working' }
    expect(await ask()).toMatchObject({ state: 'waiting' })
    expect(wanted).toMatchObject([{ to: 'd' }])
    // Those alone whose answer says which it is, and the one its agent is on.
    expect(read.sort()).toEqual(['a', 'd'])
  })

  it('for the account it is on is nothing to do, signed in or out', async () => {
    expect(await ask({ label: ' personal ' })).toEqual({ state: 'already', account: 'Personal' })
    // Signed out, it is still whose it was.
    identities.set('a', { state: 'out' })
    expect([await ask({ label: 'Personal' }), wanted]).toEqual([{ state: 'already', account: 'Personal' }, []])
  })

  // The one it is on is its folder: another of the same sign-in is somewhere to go, so its own can be removed (#5893).
  it('for another folder of the same sign-in is a switch', async () => {
    accounts = [A, { ...B, key: A.key }, C]
    identities.set('b', identities.get('a')!)
    const answer = ask()
    await turns()
    says({ show: 'moved', from: 'a', to: 'b' })
    expect(await answer).toEqual({ state: 'done', ...both })
    expect(wanted).toMatchObject([{ to: 'b' }])
  })

  it('goes on to the check when it can\'t be told where the agent is', async () => {
    row = { ...row, claudeHome: '/made-up/elsewhere' } as AgentView
    check = async () => ({ why: 'busy' })
    expect(await ask()).toEqual({ error: 'BUSY', account: 'Work' })
  })
})

describe('an ask by a label for an account the person paused (#5904)', () => {
  beforeEach(() => { check = async (by) => by === 'agent' ? { why: 'paused' } : null })

  it("an agent's switch by label to a paused account: PAUSED, nothing queued", async () => {
    expect(await ask()).toEqual({ error: 'PAUSED', ...both })
    expect(wanted).toEqual([])
  })

  it('the same by tap goes', async () => {
    const asked = ask({ by: 'tap' })
    await turns()
    says({ show: 'moved', from: 'a', to: 'b' })
    expect(await asked).toEqual({ state: 'done', ...both })
    expect(wanted).toMatchObject([{ to: 'b', by: 'tap' }])
  })
})

describe('an ask by a label to switch now', () => {
  it('stops the turn with the background commands that run now, and answers what it stopped', async () => {
    running = 2
    doing = { state: 'working', dialog: null, commands: 0 }
    const answer = ask({ now: true, by: 'tap' })
    await turns()
    says({ show: 'moved', from: 'a', to: 'b', stoppedTurn: true, commands: 2, survivors: 1 })
    expect(await answer).toEqual({ state: 'done', ...both, stoppedTurn: true, commands: 2, survivors: 1 })
    expect(wanted).toEqual([{ agentId: 'one', to: 'b', stop: null, by: 'tap', named: true, mayEnd: 2, self: false, now: true }])
  })

  it('of one whose switch there waits already has that one stop its turn: no second switch', async () => {
    under = 'same'
    state = { show: 'waiting', from: 'a', to: 'b' }
    running = 1
    const answer = ask({ now: true, by: 'tap' })
    await turns()
    says({ show: 'moved', from: 'a', to: 'b', stoppedTurn: true })
    expect(await answer).toEqual({ state: 'done', ...both, stoppedTurn: true })
    expect([wanted, hurried]).toEqual([[], [['one', 1]]])
  })

  it("is no agent's for itself, and no guest's", async () => {
    expect(await ask({ now: true, self: true })).toEqual({ error: 'NOW_ON_SELF' })
    expect(await ask({ now: 'yes' })).toEqual({ error: 'INVALID_REQUEST' })
    row = { ...row, guest: 'kim@example.invalid' }
    expect(await ask({ now: true })).toEqual({ error: 'NOT_YOURS' })
    expect([wanted, hurried]).toEqual([[], []])
  })

  // #6398: only a person, at a place that says so, stops all of its work. An agent's, a script's or a routine's stops the turn.
  describe('with its background commands', () => {
    const waiting = (): void => { under = 'same'; state = { show: 'waiting', from: 'a', to: 'b' } }
    const COUNTED: [string, number | null, object][] = [['two of them', 2, { commands: 2 }], ["what can't be counted", null, {}]]

    it.each(COUNTED)("is refused an agent before its turn is stopped, with %s: the switch is not asked for, nor the one that waits hurried", async (_, count, more) => {
      running = count
      doing = { state: 'working', dialog: null, commands: 0 }
      for (const its of [() => undefined, waiting]) {
        its()
        // One that says it is the person's consent is an agent's all the same.
        for (const over of [{}, { stopsWork: true }]) {
          const answer = ask({ now: true, ...over })
          await turns()
          says({ show: 'moved', from: 'a', to: 'b', stoppedTurn: true })
          expect(await answer).toEqual({ error: 'COMMANDS', ...both, ...more })
          if (its === waiting) waiting()
          else { under = null; state = null }
        }
      }
      expect([wanted, hurried]).toEqual([[], []])
    })

    it('with none of them, an agent stops the turn as before, and never with the consent', async () => {
      for (const over of [{}, { stopsWork: true }]) {
        const answer = ask({ now: true, ...over })
        await turns()
        says({ show: 'moved', from: 'a', to: 'b', stoppedTurn: true })
        expect(await answer).toMatchObject({ state: 'done', stoppedTurn: true })
        under = null
      }
      expect(wanted).toEqual(Array(2).fill({ agentId: 'one', to: 'b', stop: null, by: 'agent', named: true, mayEnd: 0, self: false, now: true }))
    })

    it.each(COUNTED)("goes with the person's consent, asked for or waiting already, with %s", async (_, count) => {
      running = count
      doing = { state: 'working', dialog: null, commands: 0 }
      const over = { now: true, by: 'tap', stopsWork: true }
      const answer = ask(over)
      await turns()
      says({ show: 'moved', from: 'a', to: 'b' })
      expect(await answer).toEqual({ state: 'done', ...both })
      waiting()
      const again = ask(over)
      await turns()
      says({ show: 'moved', from: 'a', to: 'b' })
      expect(await again).toEqual({ state: 'done', ...both })
      expect(wanted).toEqual([expect.objectContaining({ by: 'tap', now: true, stopsWork: true })])
      expect(hurried).toEqual([['one', expect.any(Number), true]])
    })

    it('its consent is true or no request, and none without now', async () => {
      for (const over of [{ now: true, stopsWork: 'yes' }, { now: true, stopsWork: false }, { stopsWork: true }]) {
        const gone = new AbortController(), answer = ask({ by: 'tap', ...over }, gone.signal)
        await turns()
        gone.abort()
        expect(await answer).toEqual({ error: 'INVALID_REQUEST' })
      }
      expect([wanted, hurried]).toEqual([[], []])
    })

    it.each([[{ messageLost: true }], [{ commandNotRun: true }], [{ messageLost: true, commandNotRun: true }]])('what waited in its queue and was not sent again is in the answer: %j', async (unsent) => {
      const answer = ask({ now: true, by: 'tap', stopsWork: true })
      await turns()
      says({ show: 'moved', from: 'a', to: 'b', ...unsent } as AccountState)
      expect(await answer).toEqual({ state: 'done', ...both, ...unsent })
    })
  })
})

describe('what an agent is told when it stays', () => {
  it.each<[SwitchWhy, string | null]>([
    ['no_room', 'Still on Personal: Account 3 is at its limit. Go on.'],
    ['signed_out', 'Still on Personal: Account 3 is signed out. Go on.'],
    ['went_back', 'Still on Personal: Account 3 did not start. Go on.'],
    ['commands', 'Still on Personal: background commands would stop. Go on.'],
    ['other_copy', 'Still on Personal: Account 3 already has another copy of this conversation. Go on.'],
    ['disk', 'Still on Personal: not enough disk space to switch. Go on.'],
    ['two_panes', 'Still on Personal: this conversation is open in another pane. Go on.'],
    ['busy', 'Still on Personal: the switch to Account 3 did not go through. Go on.'],
    ['asks', 'Still on Personal: a choice was open in this terminal. Go on.'],
    ['history_apart', 'Still on Personal: Account 3 keeps its own history. Go on.'],
    ['not_ready', "Still on Personal: the switch to Account 3 couldn't be made just now. Go on."],
    ['paused', 'Still on Personal: Account 3 is paused. Go on.'],
    // Told only of one back where it was (switcher.ts): Codex refused another account's conversation (#5900).
    ['lab_refused', "Still on Personal: Codex can't continue this conversation on Account 3. Go on."],
    // Nothing is typed behind the person's text, and the others are not where they were, or nowhere.
    ['draft', null], ['unsure', null], ['stopped', null], ['home_unknown', null],
  ])('for %s: %s', (why, line) => {
    expect(stillOn(A, C, why)).toBe(line)
  })

  // Its folder is on no list (#6416).
  it('names nothing for one that is on none of the accounts', () => {
    expect(stillOn(undefined, C, 'signed_out')).toBe('Not switched: Account 3 is signed out. Go on.')
    expect(stillOn(undefined, C, 'draft')).toBeNull()
  })

  it('names no email, nor an account that is gone', () => {
    expect(stillOn({ ...A, name: 'planted@example.invalid' }, undefined, 'signed_out')).toBe('Still on Account 1: that account is signed out. Go on.')
  })
})

describe('a start by a label', () => {
  const start = (over: object = {}, closed?: AbortSignal) => asks.start({ engine: 'claude', start: 'Work', ...over }, closed)

  it('finds the folder of one account that is signed in, though nobody asked since the service started', async () => {
    const twin = folder('d', 'Work', { number: 2, key: B.key })
    accounts = [A, B, twin, C]
    identities = new Map([['b', { state: 'out' }]])
    expect(await start()).toEqual({ labels: true, account: 'Work', claudeHome: twin.home })
    expect(wanted).toEqual([])
  })

  it('that can\'t be read in 25 s is refused: no account is named in place of that one', async () => {
    check = () => new Promise(() => {})
    const asked = start()
    let over = false
    void asked.then(() => { over = true })
    await vi.advanceTimersByTimeAsync(24_999)
    expect(over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await asked).toEqual({ error: 'BUSY' })
  })

  it('with by agent is PAUSED for a paused account; by tap or with no by, its folder (#5904)', async () => {
    check = async (by) => by === 'agent' ? { why: 'paused' } : null
    expect(await start({ by: 'agent' })).toEqual({ error: 'PAUSED', account: 'Work' })
    for (const by of [{ by: 'tap' }, {}]) expect(await start(by)).toEqual({ labels: true, account: 'Work', claudeHome: B.home })
  })

  it('with a by of another word is INVALID_REQUEST, and nothing is checked', async () => {
    check = async () => { throw new Error('not checked') }
    for (const by of ['auto', 'person', 1, null]) expect(await start({ by })).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('is over when the connection that asked is gone', async () => {
    check = () => new Promise(() => {})
    const gone = new AbortController(), asked = start({}, gone.signal)
    await turns()
    gone.abort()
    expect(await asked).toEqual({ error: 'BUSY' })
    expect(getEventListeners(gone.signal, 'abort')).toEqual([])
  })
})
