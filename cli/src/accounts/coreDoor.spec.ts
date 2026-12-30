import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentClientError, openDaemon, type ClientSocket, type Daemon } from '../agentClient/daemon.js'
import { limitMenuAnswer } from '../cable/limitMenu.js'
import type { AgentView } from '../core/api.js'
import { AskQuestionController, type PaneView } from '../lib/questionController.js'
import { AGAIN_MS, createCoreDoor, RESTART_MS, WATCHES } from './coreDoor.js'

const KEY = 'a'.repeat(16)
const WINDOW = { window: 'five_hour', usedPercent: 40, resetsAt: null, at: 1 }

/** A daemon that answers every request with [reply], or rejects with it. */
function door(reply: Record<string, unknown> | Error) {
  const request = vi.fn<Daemon['request']>(async () => {
    if (reply instanceof Error) throw reply
    return reply
  })
  const close = vi.fn()
  const open = vi.fn(async () => ({ machineId: 'machine-1', request, close }))
  return { core: createCoreDoor(open), request, close, open }
}

afterEach(() => { vi.useRealTimers() })

describe('a line to the core that does not open', () => {
  // As on Windows, where the core can wait for a list of the computer's processes that never ends.
  it.each<[string, (core: ReturnType<typeof createCoreDoor>) => Promise<unknown>]>([
    ['a look', (core) => core.look(ROW)],
    ['a look that waits', (core) => core.settled(ROW, new AbortController().signal)],
    ['a restart', (core) => core.restart({ row: ROW, sessionId: 's1', home: null, bytes: 1, commandsMayEnd: 0, creationId: 'c1' })],
    ['whether it can move one', (core) => core.moves()],
  ])('is given up after 20 s, and closed should it open later: %s', async (_, asks) => {
    vi.useFakeTimers()
    let opens!: (line: Daemon) => void
    const close = vi.fn(), request = vi.fn()
    const asked = asks(createCoreDoor(() => new Promise((resolve) => { opens = resolve }))).then(() => 'answered', (error: AgentClientError) => error.code)
    await vi.advanceTimersByTimeAsync(19_999)
    expect(await Promise.race([asked, 'waits'])).toBe('waits')
    await vi.advanceTimersByTimeAsync(1)
    expect(await Promise.race([asked, 'waits'])).toBe('TIMEOUT')
    opens({ machineId: 'machine-1', request, close })
    await vi.advanceTimersByTimeAsync(0)
    expect([request.mock.calls.length, close.mock.calls.length, vi.getTimerCount()]).toEqual([0, 1, 0])
  })
})

describe('whether an agent can be brought back on another account', () => {
  it.each<[string, readonly string[] | undefined, boolean]>([
    ['one that says so', ['dial-watch', 'restart-home'], true], ['an older one', ['dial-watch'], false], ['one that names nothing', undefined, false],
  ])('%s', async (_, features, can) => {
    const close = vi.fn(), request = vi.fn()
    expect(await createCoreDoor(async () => ({ machineId: 'machine-1', request, close, ...(features ? { features } : {}) })).moves()).toBe(can)
    expect([request.mock.calls.length, close.mock.calls.length]).toEqual([0, 1])
  })
})

describe("an account's usage, as usage_read says it", () => {
  it('is its windows, and whose they are', async () => {
    const { core, request, close } = door({ providers: [{ provider: 'claude', account: KEY, outcome: 'unreachable', windows: [WINDOW] }] })
    expect(await core.usage('claude', 'id-1')).toEqual({ key: KEY, windows: [WINDOW] })
    expect(request.mock.calls).toEqual([['usage_read', { profile: { engine: 'claude', id: 'id-1' } }]])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('afresh, as a Refresh of that account asks it, or by what is known alone, as a stop at a limit does', async () => {
    const { core, request } = door({ providers: [] })
    await core.usage('claude', 'id-1', 'fresh')
    await core.usage('claude', 'id-1', 'known')
    expect(request.mock.calls).toEqual([
      ['usage_read', { profile: { engine: 'claude', id: 'id-1' }, fresh: true }],
      ['usage_read', { profile: { engine: 'claude', id: 'id-1' }, known: true }],
    ])
  })

  it.each<[string, Record<string, unknown>]>([
    ['nobody known', { providers: [{ provider: 'claude', account: null, windows: [WINDOW] }] }],
    ['no report', { providers: [{ provider: 'claude', account: KEY, outcome: 'unreachable' }] }],
    ['a folder no longer linked', { error: 'PROFILE_UNKNOWN' }],
  ])('is none with %s', async (_, reply) => {
    expect(await door(reply).core.usage('claude', 'id-1')).toBeNull()
  })

  // Both services start beside each other, and a list asked for at once found the accounts up and the usage not yet.
  it('is asked for once more when its service is not up yet, and rejects when it still is not', async () => {
    vi.useFakeTimers()
    const { core, request, close } = door({ error: 'SERVICE_UNAVAILABLE' })
    request.mockResolvedValueOnce({ error: 'SERVICE_UNAVAILABLE' }).mockResolvedValueOnce({ providers: [{ provider: 'claude', account: KEY, windows: [WINDOW] }] })
    const read = core.usage('claude', 'id-1')
    await vi.advanceTimersByTimeAsync(AGAIN_MS)
    expect(await read).toEqual({ key: KEY, windows: [WINDOW] })
    const off = expect(core.usage('claude', 'id-1')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await vi.advanceTimersByTimeAsync(AGAIN_MS)
    await off
    expect([request.mock.calls.length, close.mock.calls.length]).toEqual([4, 4])
  })

  it('rejects when cut off, and leaves no line open', async () => {
    const { core, close } = door(new AgentClientError('TIMEOUT', 'late'))
    await expect(core.usage('codex', 'id-1')).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe("the sign-ins into an account's folder, ended", () => {
  it('asks for all of them, by the account alone', async () => {
    const { core, request, close } = door({ ok: true, state: 'cancelled' })
    await core.endSignIn('id-1')
    expect(request.mock.calls).toEqual([['engine_sign_in', { account: 'id-1', cancel: true }]])
    expect(close).toHaveBeenCalledTimes(1)
  })

  // An older one refuses a cancel with no operation id, and one that answers anything else has not ended them.
  it.each<[string, Record<string, unknown> | Error, string]>([
    ['refused', { error: 'ACCOUNT_NOT_FOUND', detail: 'No such account.' }, 'ACCOUNT_NOT_FOUND'],
    ['answered with a sign-in that goes on', { ok: true, state: 'checking' }, 'INVALID_REPLY'],
    ['not answered in time', new AgentClientError('TIMEOUT', 'late'), 'TIMEOUT'],
  ])('rejects when %s, and leaves no line open', async (_, reply, code) => {
    const { core, close } = door(reply)
    await expect(core.endSignIn('id-1')).rejects.toMatchObject({ code })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('how the last one stands, by the account alone', async () => {
    const { core, request } = door({ ok: true, state: 'left' })
    expect(await core.signInStands('id-1')).toBe('left')
    expect(request.mock.calls).toEqual([['engine_sign_in', { account: 'id-1' }]])
    // Its folder is gone, so nothing signs in there.
    expect(await door({ error: 'ACCOUNT_NOT_FOUND', detail: 'No such account.' }).core.signInStands('id-1')).toBe('none')
    await expect(door({ error: 'INVALID_REQUEST' }).core.signInStands('id-1')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })
})

// #6146: one that waits for its engine can't be switched off an account that is removed.
describe('an agent closed now', () => {
  it.each([[{ closed: true }, true], [{ closed: true, withoutConversation: true }, true], [{ error: 'AGENT_CHANGED' }, false], [{ error: 'STOP_UNCONFIRMED' }, false]])(
    'by its row and its conversation: %j is %s', async (reply, closed) => {
      const { core, request, close } = door(reply)
      expect(await core.close(ROW)).toBe(closed)
      expect(request.mock.calls).toEqual([['agent_close', {
        agentId: ROW.agentId, sessionId: ROW.sessionId, createdAt: new Date(ROW.registeredAt).toISOString(), mode: 'now' }, 60_000]])
      expect(close).toHaveBeenCalledTimes(1)
    })
})

// An account taken off takes its stopped agents to System default (#5895).
describe("a stopped agent's record, onto System default", () => {
  it('asks for that record alone, and says it was done', async () => {
    const { core, request, close } = door({ ok: true })
    expect(await core.toDefault('a1', '/fixture/work')).toBe('done')
    // No path: where the conversation is on System default is the core's to say.
    expect(request.mock.calls).toEqual([['agent_saved_home', { agentId: 'a1', home: '/fixture/work' }]])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each([['AGENT_BUSY', 'running'], ['DELETE_IN_PROGRESS', 'running'], ['AGENT_NOT_FOUND', 'gone'], ['INVALID_HOME', 'elsewhere']])(
    'says %s as %s', async (error, said) => {
      expect(await door({ error }).core.toDefault('a1', '/fixture/work')).toBe(said)
    })

  it.each<[string, Record<string, unknown> | Error, string]>([
    ['refused for any other reason', { error: 'UNAVAILABLE' }, 'UNAVAILABLE'],
    ['refused as its conversation is not on System default', { error: 'CONVERSATION_NOT_COPIED' }, 'CONVERSATION_NOT_COPIED'],
    ['not answered in time', new AgentClientError('TIMEOUT', 'late'), 'TIMEOUT'],
  ])('rejects when %s, and leaves no line open', async (_, reply, code) => {
    const { core, close } = door(reply)
    await expect(core.toDefault('a1', '/fixture/work')).rejects.toMatchObject({ code })
    expect(close).toHaveBeenCalledTimes(1)
  })
})

type Answer = Record<string, unknown> | 'silent' | 'broken'
/** One line as the daemon has it. `ended`: closed by the door, not by the daemon. */
interface Line { ended: boolean; push(type: string, agentId?: string): void; breaks(): void }

/** A daemon on real lines (`openDaemon`), each request answered by [answer]. `silent` leaves one without an answer, and
 *  `broken` ends the line it came on. [open]: the questions it tells each line of as that opens (localWsServer.ts). */
function daemon(answer: (type: string, payload: Record<string, unknown>, line: Line) => Answer, features: unknown = ['restart-home'],
  open: () => unknown[] = () => []) {
  const lines: Line[] = []
  const sent: Array<{ type: string; payload: Record<string, unknown> }> = []
  const state = { down: false }
  const connect = (): ClientSocket => {
    const socket = new EventEmitter()
    const push = (frame: unknown) => { queueMicrotask(() => { socket.emit('message', Buffer.from(JSON.stringify(frame)), false) }) }
    const line: Line = {
      // One that doesn't open has nothing to close.
      ended: state.down,
      push: (type, agentId = AGENT) => push({ type, agentId, payload: { agentId } }),
      breaks: () => { socket.emit('close', 1006) },
    }
    lines.push(line)
    // Once openDaemon listens: it waits for the socket first.
    process.nextTick(() => { if (state.down) socket.emit('error', new Error('refused')); else socket.emit('open') })
    return Object.assign(socket, {
      close: () => { line.ended = true; queueMicrotask(() => socket.emit('close', 1000)) },
      send: (text: string) => {
        const { type, payload: { requestId, ...payload } } = JSON.parse(text)
        if (type === 'machine_select') { push({ type: 'connected', payload: { features } }); open().forEach(push); return }
        sent.push({ type, payload })
        const reply = answer(type, payload, line)
        if (reply === 'broken') line.breaks()
        else if (reply !== 'silent') push({ type: `${type}_result`, payload: { requestId, ...reply } })
      },
    }) as unknown as ClientSocket
  }
  const core = createCoreDoor((asked) => openDaemon({ port: 1, dataDir: '/nowhere', machineId: 'm1' }, 'm1', connect, asked))
  const types = () => sent.map(({ type }) => type)
  return { core, sent, lines, types, state }
}

const AGENT = 'agent-1'
const ROW = { agentId: AGENT, sessionId: 'session-1', engine: 'claude', registeredAt: Date.UTC(2026, 11, 18) } as AgentView
const INSPECT = { type: 'agent_close', payload: { agentId: AGENT, sessionId: 'session-1', createdAt: '2026-12-18T00:00:00.000Z', mode: 'inspect' } }
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

/** Every test below: each line is closed by the door, and no timer is left. */
function nothingLeft() {
  const made: ReturnType<typeof daemon>[] = []
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(async () => {
    await tick()
    expect(vi.getTimerCount()).toBe(0)
    for (const { lines } of made.splice(0)) expect(lines.filter((line) => !line.ended)).toEqual([])
  })
  return (...given: Parameters<typeof daemon>) => {
    const one = daemon(...given)
    made.push(one)
    return one
  }
}

describe('a look at an agent', () => {
  const daemon = nothingLeft()

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['idle', { activity: 'idle', backgroundCommands: 2 }, { state: 'idle', dialog: null, commands: 2 }],
    ['idle, its commands not known', { activity: 'idle', backgroundCommands: null }, { state: 'idle', dialog: null, commands: 0 }],
    // Its screen says how many, and the process table can't: `background` is there beside a count that is null.
    ['idle, a Codex\'s', { activity: 'idle', backgroundCommands: null, background: { count: 2 } }, { state: 'idle', dialog: null, commands: 2 }],
    ['idle, none of a Codex\'s', { activity: 'idle', backgroundCommands: null, background: { count: 0 } }, { state: 'idle', dialog: null, commands: 0 }],
    ['working, its turn held open by its commands', { activity: 'working', background: { count: 2, waits: true } }, { state: 'working', dialog: null, commands: 0 }],
    ['idle, a message on its way to it', { activity: 'idle', backgroundCommands: 0, inputUnderWay: true }, { state: 'idle', dialog: null, commands: 0, coming: true }],
    ['working', { activity: 'working' }, { state: 'working', dialog: null, commands: 0 }],
    ['at a dialog', { activity: 'needs_input', dialog: 'account' }, { state: 'asks', dialog: 'account', commands: 0 }],
    ['at a question', { activity: 'needs_input' }, { state: 'asks', dialog: null, commands: 0 }],
    ['with unsent text', { activity: 'draft' }, { state: 'draft', dialog: null, commands: 0 }],
    ['not readable', { activity: 'unknown' }, { state: 'unreadable', dialog: null, commands: 0 }],
    ['in a state this one has no word for', { activity: 'dreaming' }, { state: 'unknown', dialog: null, commands: 0 }],
    ['another by now', { error: 'AGENT_CHANGED' }, { state: 'unknown', dialog: null, commands: 0 }],
    ['closed by now', { closed: true }, { state: 'unknown', dialog: null, commands: 0 }],
  ])('%s', async (_, reply, look) => {
    const { core, sent } = daemon(() => reply)
    expect(await core.look(ROW)).toEqual(look)
    expect(sent).toEqual([INSPECT])
  })

  it('rejects when the line breaks', async () => {
    await expect(daemon(() => 'broken').core.look(ROW)).rejects.toMatchObject({ code: 'DISCONNECTED' })
  })
})

describe('an agent followed until it no longer works', () => {
  const daemon = nothingLeft()
  /** A daemon whose agent does what `doing.now` says. */
  function working(activity = 'working', watched: Answer = { ok: true }) {
    const doing = { now: activity }
    const made = daemon((type) => type === 'agents_watch' ? watched : { activity: doing.now })
    const looks = () => made.types().filter((type) => type === 'agent_close').length
    return { ...made, doing, looks }
  }
  const never = () => new AbortController().signal

  it('is the first look when it does not work then', async () => {
    const { core, sent } = working('draft')
    expect(await core.settled(ROW, never())).toMatchObject({ state: 'draft' })
    expect(sent).toEqual([{ type: 'agents_watch', payload: { agentIds: [AGENT] } }, INSPECT])
  })

  // A core that has only just started finds its agents before it reads them.
  it('looks again when it can\'t be read yet', async () => {
    const { core, doing } = working('unknown')
    const settled = core.settled(ROW, never())
    await tick()
    doing.now = 'idle'
    await tick(1_000)
    expect(await settled).toMatchObject({ state: 'idle' })
  })

  it('looks again at each change the daemon pushes', async () => {
    const { core, lines, doing } = working()
    const signal = never(), on = vi.spyOn(signal, 'addEventListener'), off = vi.spyOn(signal, 'removeEventListener')
    const settled = core.settled(ROW, signal)
    await tick()
    lines[0].push('agent_activity')
    await tick()
    doing.now = 'needs_input'
    lines[0].push('commander_question')
    expect(await settled).toMatchObject({ state: 'asks' })
    // A switch that waits holds its signal for long: nothing is left on it.
    expect(off.mock.calls.map(([, listener]) => listener)).toEqual(on.mock.calls.map(([, listener]) => listener))
  })

  it('hears a change pushed during a look', async () => {
    const doing = { now: 'working' }
    const { core } = daemon((type, _, line) => {
      if (type === 'agents_watch') return { ok: true }
      const { now } = doing
      if (now === 'working') { doing.now = 'idle'; line.push('turn_ended') }
      return { activity: now }
    })
    expect(await core.settled(ROW, never())).toMatchObject({ state: 'idle' })
  })

  // The pane draws its spinner for as long as the person's own Stop hooks run, and its going is pushed by nothing.
  it('looks a few times more when the pane still draws the work that ended, and then not at all', async () => {
    const { core, lines, doing, looks } = working()
    const settled = core.settled(ROW, never())
    await tick(60 * 60_000)
    const before = looks()
    expect(before).toBeLessThanOrEqual(4)
    await tick(60 * 60_000)
    expect(looks()).toBe(before)
    lines[0].push('turn_ended')
    await tick()
    expect(looks()).toBe(before + 1)
    doing.now = 'idle'
    await tick(1_000)
    expect(await settled).toMatchObject({ state: 'idle' })
  })

  // A switch that waits for a turn's end wakes at a rest no turn end was heard for (#5849): a question is no rest.
  it('until it is at rest, when that is asked: idle, or with unsent text', async () => {
    for (const rest of ['idle', 'draft']) {
      const { core, lines, doing } = working('needs_input')
      const rested = core.rested(ROW, never())
      await tick()
      doing.now = 'unknown'
      lines[0].push('agent_activity')
      await tick()
      doing.now = rest
      lines[0].push('agent_activity')
      expect(await rested).toMatchObject({ state: rest })
    }
  })

  // The automatic switch, and one that was told Now, look this way: neither asks the person about a count the restart doesn't.
  it('says the commands that the restart goes by, and those a screen alone counts only where they are asked for', async () => {
    const { core } = daemon((type) => type === 'agents_watch' ? { ok: true } : { activity: 'idle', backgroundCommands: null, background: { count: 2 } })
    const without = [await core.settled(ROW, never()), await core.rested(ROW, never()), await core.look(ROW, false)]
    expect(without).toEqual(Array(3).fill({ state: 'idle', dialog: null, commands: 0 }))
    expect(await core.settled(ROW, never(), true)).toEqual({ state: 'idle', dialog: null, commands: 2 })
  })

  it('does not look for a change of another agent', async () => {
    const { core, lines, looks } = working()
    const off = new AbortController()
    const settled = expect(core.settled(ROW, off.signal)).rejects.toThrow()
    await tick(60 * 60_000)
    const before = looks()
    lines[0].push('turn_ended', 'agent-2')
    await tick(60 * 60_000)
    expect(looks()).toBe(before)
    off.abort()
    await settled
  })

  it.each<[string, Answer]>([['it waits for a change', { ok: true }], ['the daemon has not answered the watch', 'silent']])(
    'ends at once when it is called off while %s', async (_, watched) => {
    const off = new AbortController(), reason = new Error('called off')
    const ended = expect(working('working', watched).core.settled(ROW, off.signal)).rejects.toBe(reason)
    await tick(10)
    off.abort(reason)
    await ended
  })

  it('closes a line that opened after it was called off', async () => {
    const close = vi.fn()
    let opened!: (line: Daemon) => void
    const core = createCoreDoor(() => new Promise<Daemon>((resolve) => { opened = resolve }))
    const off = new AbortController()
    const ended = expect(core.settled(ROW, off.signal)).rejects.toThrow()
    off.abort()
    await ended
    opened({ machineId: 'm1', request: async () => ({}), close })
    await tick()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('opens nothing when it is called off already', async () => {
    const { core, lines } = working()
    await expect(core.settled(ROW, AbortSignal.abort())).rejects.toThrow()
    expect(lines).toEqual([])
  })

  it.each<[string, (made: ReturnType<typeof working>) => void, Answer, string]>([
    ['the line breaks while it waits', (made) => { made.lines[0].breaks() }, { ok: true }, 'DISCONNECTED'],
    ['the daemon follows it for nobody', () => {}, { error: 'TOO_MANY' }, 'WATCH_REFUSED'],
  ])('rejects when %s', async (_, then, watched, code) => {
    const made = working('working', watched)
    const ended = expect(made.core.settled(ROW, never())).rejects.toMatchObject({ code })
    await tick()
    then(made)
    await ended
  })

  it(`follows ${WATCHES} at once, and one more waits its turn`, async () => {
    const { core, lines, doing } = working()
    const offs = Array.from({ length: WATCHES + 3 }, () => new AbortController())
    const all = offs.map((off) => core.settled(ROW, off.signal).then(({ state }) => state, () => 'off'))
    await tick()
    expect(lines).toHaveLength(WATCHES)
    // The first in line is called off as a place comes free: the place goes to the next.
    offs[WATCHES].abort()
    offs[0].abort()
    await tick()
    expect(lines).toHaveLength(WATCHES + 1)
    // Called off once it has its place, it gives it on to the last one, still in line.
    offs[WATCHES + 1].abort()
    await tick()
    expect(lines).toHaveLength(WATCHES + 2)
    doing.now = 'idle'
    for (const line of lines) line.push('turn_ended')
    expect(await Promise.all(all)).toEqual(['off', ...Array(WATCHES - 1).fill('idle'), 'off', 'off', 'idle'])
    // Every place is free again.
    doing.now = 'working'
    const off = new AbortController()
    const again = Array.from({ length: WATCHES + 1 }, () => core.settled(ROW, off.signal).catch(() => 'off'))
    await tick()
    expect(lines).toHaveLength(2 * WATCHES + 2)
    off.abort()
    await Promise.all(again)
  })
})

/** As the core tells a line that opens what is asked now, in the words of Claude Code's limit menu. */
const question = (options: string[], more: Record<string, unknown> = {}, agentId = AGENT, q = 'What do you want to do?') =>
  ({ type: 'commander_question', agentId, payload: { requestId: 'q_1', questions: [{ key: q, q, options, multi: false, ...more }] } })

describe("Claude Code's limit menu, closed", () => {
  const daemon = nothingLeft()
  const Q = 'What do you want to do?', ASKS = { activity: 'needs_input' }
  const MENU = ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 17 at 3:50pm', 'Upgrade your plan']
  const STOP = { type: 'question_response', payload: { agentId: AGENT, ...limitMenuAnswer(MENU, 'stop') } }

  // It was open before this service was: the line is told of it as it opens.
  it.each<[Record<string, unknown>, 'closed' | null]>([
    [{ ok: true }, 'closed'], [{ error: 'STALE_QUESTION', detail: 'x' }, null], [{ error: 'ANSWER_BUSY' }, null], [{}, null],
  ])('by its first row and all it shows, answered %j', async (reply, closed) => {
    let activity = 'needs_input'
    const { core, sent } = daemon((type) => {
      if (type === 'agent_close') return { activity }
      if (type === 'question_response') activity = 'idle'
      return type === 'question_response' ? reply : { ok: true }
    }, [], () => [question(['Tea', 'Coffee'], {}, 'agent-2'), question(MENU)])
    expect(await core.closeLimitMenu(ROW)).toBe(closed)
    expect(sent.slice(0, 2)).toEqual([INSPECT, STOP])
    expect(sent.slice(2)).toEqual(closed ? [{ type: 'agents_watch', payload: { agentIds: [AGENT] } }, INSPECT] : [])
  })

  it.each<[string, unknown, 'unknown' | null]>([
    ['another in its words', question(['Stop and wait for the build', 'Wait here, then continue', 'Skip it']), 'unknown'],
    ['one with its first and last rows', question(MENU.with(1, 'Buy more')), 'unknown'],
    // As Claude Code 2.1.357 can draw it (#6023): no row of it waits, so none is pressed.
    ['a limit menu that no form knows', question(['Stop and wait for limit to reset', "Don't continue automatically", 'Switch to usage credits']), 'unknown'],
    // Claude Code's own menu has no such row, and each question of an agent's has.
    ['one with all its rows that takes any text', question(MENU, { canText: true }), null],
    ['one of another agent beside one that has none of its rows', question(['Tea', 'Coffee']), 'unknown'],
    ['a dialog that names no question', { type: 'commander_question', agentId: AGENT, payload: { requestId: 'd_1', questions: [], dialog: 'login' } }, null],
  ])("is never taken for another question, and says whether that is a menu: %s", async (_, asked, found) => {
    const { core, types } = daemon((type) => type === 'agent_close' ? ASKS : { ok: true }, [], () => [question(MENU, {}, 'agent-2'), asked])
    expect(await core.closeLimitMenu(ROW)).toBe(found)
    expect(types()).toEqual(['agent_close'])
  })

  it.each<[string, Record<string, unknown>]>([
    ['works', { activity: 'working' }], ['is idle, and the core still holds its question', { activity: 'idle' }],
    ['stands at a dialog that has a name', { activity: 'needs_input', dialog: 'permission' }],
  ])('is not looked for further where the agent %s', async (_, look) => {
    const { core, types } = daemon(() => look, [], () => [question(MENU)])
    expect(await core.closeLimitMenu(ROW)).toBeNull()
    expect(types()).toEqual(['agent_close'])
  })

  // The pane shows it before the core has read it there, every 1.5 s, and what is pushed has no words.
  it('drawn a moment ago is waited for until the core tells of it', async () => {
    let open: unknown[] = [], activity = 'needs_input'
    const { core, lines, types } = daemon((type) => {
      if (type === 'question_response') { activity = 'idle'; open = [] }
      return type === 'agent_close' ? { activity } : { ok: true }
    }, [], () => open)
    const closed = core.closeLimitMenu(ROW)
    await tick(500)
    expect(types()).not.toContain('question_response')
    open = [question(MENU)]
    lines.find((line) => !line.ended)!.push('commander_question')
    await tick()
    expect(types().filter((type) => type === 'question_response')).toHaveLength(1)
    expect(await closed).toBe('closed')
  })

  it('that the core never tells of is given up after 10 s, with nothing pressed', async () => {
    const { core, types } = daemon((type) => type === 'agent_close' ? ASKS : { ok: true })
    let closed: 'closed' | 'unknown' | null | undefined
    void core.closeLimitMenu(ROW).then((answer) => { closed = answer })
    await tick(9_999)
    expect(closed).toBeUndefined()
    await tick(1)
    expect([closed, types().includes('question_response')]).toEqual([null, false])
  })

  it('rejects when the line breaks as it is looked for', async () => {
    const { core } = daemon((type) => type === 'agents_watch' ? 'broken' : ASKS)
    await expect(core.closeLimitMenu(ROW)).rejects.toMatchObject({ code: 'DISCONNECTED' })
  })

  // The core keeps a question until it missed it twice, about 3 s: an agent looked at before then would seem to ask.
  it('is waited for until the core has let it go', async () => {
    let activity = 'needs_input'
    const { core, lines, types } = daemon((type) => type === 'agent_close' ? { activity } : { ok: true }, [], () => [question(MENU)])
    let closed: 'closed' | 'unknown' | null | undefined
    void core.closeLimitMenu(ROW).then((answer) => { closed = answer })
    await tick(500)
    expect([closed, types().at(-1)]).toEqual([undefined, 'agent_close'])
    activity = 'idle'
    lines.at(-1)!.push('commander_question_close')
    await tick()
    expect(closed).toBe('closed')
  })

  it.each<[string, Answer, Answer]>([
    ['another question is there', { activity: 'needs_input', dialog: 'permission' }, { ok: true }],
    ['the core never lets it go', ASKS, { ok: true }],
    ['the agent can\'t be followed', ASKS, { error: 'INVALID_REQUEST' }],
  ])('and then %s: whoever looks next says so', async (_, look, follows) => {
    let pressed = false
    const { core } = daemon((type) => {
      if (type === 'question_response') pressed = true
      return type === 'agent_close' ? pressed ? look : ASKS : type === 'agents_watch' ? follows : { ok: true }
    }, [], () => [question(MENU)])
    const closed = core.closeLimitMenu(ROW)
    await tick(10_000)
    expect(await closed).toBe('closed')
  })

  it('asks nothing of a Codex, which has no such menu', async () => {
    const { core, lines } = daemon(() => ({ ok: true }))
    expect(await core.closeLimitMenu({ ...ROW, engine: 'codex' })).toBeNull()
    expect(lines).toEqual([])
  })

  // The core refuses an answer under an id that isn't the question's, so it goes under none.
  it.each<[string, string, string[], string | null]>([
    ['the menu', Q, MENU, '1'],
    ['another question', 'Which cache should the session store use?', ['Redis', 'None'], null],
    ['the menu of another reset, drawn since it was looked at', Q, MENU.with(1, 'Wait here, then continue automatically at 4pm'), null],
    ["an agent's own question of its words, asked since", Q, ['Stop and wait for the build', 'Go on', 'Skip it'], null],
  ])("is typed by the core's own answer into %s", async (_, title, options, typed) => {
    const view: PaneView = { kind: 'question', question: title, multi: false, typeRow: null, rows: options.map((label, at) => ({ number: String(at + 1), label, checked: false })) }
    const applied: string[] = []
    const answers = new AskQuestionController({
      getSession: () => ROW as never, capture: async () => '', readQuestion: async () => applied.length ? null : view, wait: async () => {},
      sendKey: async () => true, sendText: async () => true, acquireControl: () => () => {},
      questionControlFor: () => ({ apply: async (step) => { applied.push(step.kind === 'select' ? step.row.number : step.kind); return true } }),
    })
    const request = vi.fn<Daemon['request']>(async (type, payload) =>
      type === 'question_response' ? { ...await answers.answer(payload!) } : applied.length ? { activity: 'idle' } : ASKS)
    const close = vi.fn(), open = vi.fn()
    const core = createCoreDoor(async (asked) => {
      open()
      asked?.(AGENT, question(MENU).payload)
      return { machineId: 'm1', request, close }
    })
    expect(await core.closeLimitMenu(ROW)).toBe(typed === null ? null : 'closed')
    expect(applied).toEqual(typed === null ? [] : [typed])
    expect(request.mock.calls.find(([type]) => type === 'question_response')![1]).toMatchObject({ requestId: '' })
    expect(close).toHaveBeenCalledTimes(open.mock.calls.length)
  })
})

describe("Claude Code's limit menu, waited at", () => {
  const daemon = nothingLeft()
  const Q = 'What do you want to do?', ASKS = { activity: 'needs_input' }
  const MENU = ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 17 at 3:50pm', 'Upgrade your plan']

  it.each<[string, Record<string, unknown> | Error, boolean | string]>([
    ['taken', { ok: true }, true], ['no longer that menu', { error: 'STALE_QUESTION', detail: 'x' }, false],
    ['not taken', { error: 'ANSWER_FAILED', detail: 'x' }, 'ANSWER_FAILED'], ['an answer it does not know', {}, 'INVALID_REPLY'],
    ['cut off', new AgentClientError('DISCONNECTED', 'gone'), 'DISCONNECTED'],
  ])('%s', async (_, reply, comes) => {
    const { core, sent } = daemon((type) => {
      if (type === 'agent_close') return ASKS
      if (reply instanceof Error) throw reply
      return reply
    }, [], () => [question(MENU)])
    expect(await core.waitAtLimitMenu(ROW, MENU).catch((error: AgentClientError) => error.code)).toBe(comes)
    expect(sent).toEqual([INSPECT, { type: 'question_response', payload: { agentId: AGENT, ...limitMenuAnswer(MENU, 'wait') } }])
  })

  // As the core tells a line that opens what is asked now, whatever rows the app sent.
  it.each<[string, unknown]>([
    ["the agent's own question with all its rows, which takes any text", question(MENU, { canText: true })],
    ['the menu of another reset', question(MENU.with(1, 'Wait here, then continue automatically at 4pm'))],
    ['another question', question(['Tea', 'Coffee'])],
  ])('answers nothing where what is open is %s', async (_, asked) => {
    const { core, types } = daemon((type) => type === 'agent_close' ? ASKS : { ok: true }, [], () => [asked])
    expect(await core.waitAtLimitMenu(ROW, MENU)).toBe(false)
    expect(types()).toEqual(['agent_close'])
  })

  it('answers nothing where the agent asks nothing any more, and asks nothing of a Codex', async () => {
    const { core, types } = daemon(() => ({ activity: 'idle' }), [], () => [question(MENU)])
    expect(await core.waitAtLimitMenu(ROW, MENU)).toBe(false)
    expect(types()).toEqual(['agent_close'])
    expect(await core.waitAtLimitMenu({ ...ROW, engine: 'codex' }, MENU)).toBe(false)
    expect(types()).toEqual(['agent_close'])
  })

  it('asks nothing about the rows of another dialog', async () => {
    const { core, open } = door({ ok: true })
    expect(await core.waitAtLimitMenu(ROW, ['Run the tests', 'Wait here, then continue', 'Stop here'])).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  /** The core's own answering of a pane that shows [views] one after another, the last one again and again; what was pressed or typed there. */
  function pane(...views: ([question: string, rows: string[], typed?: string] | null)[]) {
    const did: string[] = []
    const rowsOf = (labels: string[]) => labels.map((label, at) => ({ number: String(at + 1), label, checked: false }))
    const answers = new AskQuestionController({
      getSession: () => ROW as never, capture: async () => '', wait: async () => {},
      readQuestion: async (): Promise<PaneView> => {
        const view = did.length ? null : views.length > 1 ? views.shift()! : views[0]
        return view && { kind: 'question', question: view[0], multi: false, rows: rowsOf(view[1]), typeRow: view[2] ? { number: '9', label: view[2], checked: false } : null }
      },
      sendKey: async (_id, key) => { did.push(key); return true }, sendText: async (_id, text) => { did.push(text); return true }, acquireControl: () => () => {},
      questionControlFor: () => ({ apply: async (step) => { did.push(step.kind === 'select' ? step.row.number : JSON.stringify(step)); return true } }),
    })
    // The menu closes between the look and the answer, or another takes its place: the core types by the pane alone.
    const core = createCoreDoor(async (asked) => {
      asked?.(AGENT, question(MENU).payload)
      return { machineId: 'm1', close: () => {}, request: async (type, payload) => {
        if (type !== 'question_response') return ASKS
        const result = await answers.answer(payload!)
        return result.ok ? { ok: true } : { error: result.error }
      } }
    })
    return { core, did }
  }

  it('presses its second row alone', async () => {
    const { core, did } = pane([Q, MENU])
    expect([await core.waitAtLimitMenu(ROW, MENU), did]).toEqual([true, ['2']])
  })

  it.each<[string, Parameters<typeof pane>]>([
    ['no dialog, whatever is written in the box', [null]],
    ['the menu of another reset', [[Q, MENU.with(1, 'Wait here, then continue automatically at 4pm')]]],
    ['a menu with no such row', [[Q, [MENU[0], MENU[2]]]]],
    ['a menu with one row more', [[Q, [...MENU, 'Something else']]]],
    ["an agent's own question of the same words, which takes any text", [[Q, ['Run the tests', 'Stop here'], 'Type something.']]],
    ['one with a row that begins as its does', [[Q, ['Stop', 'Wait', 'Upgrade'], 'Type something.']]],
    ['another question', [['Which cache should the session store use?', MENU]]],
  ])('presses and types nothing into %s', async (_, views) => {
    const { core, did } = pane(...views)
    expect([await core.waitAtLimitMenu(ROW, MENU), did]).toEqual([false, []])
  })

  it('two at once press it once', async () => {
    const { core, did } = pane([Q, MENU])
    const ends = await Promise.all([1, 2].map(() => core.waitAtLimitMenu(ROW, MENU).catch((error: AgentClientError) => error.code)))
    expect([ends.sort(), did]).toEqual([['ANSWER_BUSY', true], ['2']])
    expect([await core.waitAtLimitMenu(ROW, MENU), did]).toEqual([false, ['2']])
  })
})

// #6018: Claude Code 2.1.357 ends the menu in another row than `Upgrade your plan` (cable/limitMenu.ts). It is closed and
// waited at all the same, by its first and second rows, and never by a row after them.
describe("Claude Code's limit menu of usage credits (#6018)", () => {
  const daemon = nothingLeft()
  const Q = 'What do you want to do?', ASKS = { activity: 'needs_input' }
  const STOP = 'Stop and wait for limit to reset', WAIT = 'Wait here, then continue automatically at Dec 26 at 8am'
  const FORMS: Array<[string, string[]]> = [
    ['usage credits', [STOP, WAIT, 'Switch to usage credits']],
    ['funds for usage credits', [STOP, WAIT, 'Add funds to continue with usage credits']],
    ['two rows', [STOP, WAIT]],
    ['four rows', [STOP, WAIT, 'Switch to usage credits', 'Upgrade your plan']],
  ]

  it.each(FORMS)('of %s is closed by its first row, named with every row', async (_, rows) => {
    let activity = 'needs_input'
    const { core, sent } = daemon((type) => {
      if (type === 'question_response') activity = 'idle'
      return type === 'agent_close' ? { activity } : { ok: true }
    }, [], () => [question(rows)])
    expect(await core.closeLimitMenu(ROW)).toBe('closed')
    expect(sent.slice(0, 2)).toEqual([INSPECT, { type: 'question_response', payload: { agentId: AGENT, answers: { [Q]: STOP },
      expectedQuestions: [{ key: Q, q: Q, options: rows, multi: false }] } }])
  })

  it.each(FORMS)('of %s is waited at by its second row, named with every row', async (_, rows) => {
    const { core, sent } = daemon((type) => type === 'agent_close' ? ASKS : { ok: true }, [], () => [question(rows)])
    expect(await core.waitAtLimitMenu(ROW, rows)).toBe(true)
    expect(sent).toEqual([INSPECT, { type: 'question_response', payload: { agentId: AGENT, answers: { [Q]: WAIT },
      expectedQuestions: [{ key: Q, q: Q, options: rows, multi: false }] } }])
  })

  it.each(FORMS)("of %s: the core's own answer presses its first row to close it and its second to wait, never another", async (_, rows) => {
    for (const [ask, pressed] of [['close', '1'], ['wait', '2']] as const) {
      const applied: string[] = []
      const view: PaneView = { kind: 'question', question: Q, multi: false, typeRow: null,
        rows: rows.map((label, at) => ({ number: String(at + 1), label, checked: false })) }
      const answers = new AskQuestionController({
        getSession: () => ROW as never, capture: async () => '', readQuestion: async () => applied.length ? null : view, wait: async () => {},
        sendKey: async () => true, sendText: async () => true, acquireControl: () => () => {},
        questionControlFor: () => ({ apply: async (step) => { applied.push(step.kind === 'select' ? step.row.number : step.kind); return true } }),
      })
      const core = createCoreDoor(async (asked) => {
        asked?.(AGENT, question(rows).payload)
        return { machineId: 'm1', close: () => {}, request: async (type, payload) =>
          type === 'question_response' ? { ...await answers.answer(payload!) } : applied.length ? { activity: 'idle' } : ASKS }
      })
      expect(await (ask === 'close' ? core.closeLimitMenu(ROW) : core.waitAtLimitMenu(ROW, rows))).toBe(ask === 'close' ? 'closed' : true)
      expect(applied).toEqual([pressed])
    }
  })

  // An agent's own question in the same words has a row to type into, and Claude Code's menu none.
  it.each(FORMS)("is never taken for an agent's own question in the words of %s", async (_, rows) => {
    const { core, types } = daemon((type) => type === 'agent_close' ? ASKS : { ok: true }, [], () => [question(rows, { canText: true })])
    expect([await core.closeLimitMenu(ROW), await core.waitAtLimitMenu(ROW, rows)]).toEqual([null, false])
    expect(types()).toEqual(['agent_close', 'agent_close'])
  })
})

describe('a restart into another home', () => {
  const daemon = nothingLeft()
  const ask = { row: ROW, sessionId: 'session-1', home: '/fixture/b', bytes: 120, commandsMayEnd: 0, creationId: 'creation-0000001' }
  const CREATED = { state: 'created', agent: { id: AGENT, sessionId: 'session-1' }, resumed: true }
  const notIdle = (reason: string) => ({ state: 'failed', failure: { code: 'SESSION_NOT_IDLE', reason } })

  it('names the conversation as it was copied', async () => {
    const { core, sent } = daemon(() => CREATED)
    expect(await core.restart(ask)).toEqual({ ran: 'new', sessionId: 'session-1' })
    await core.restart({ ...ask, home: null, commandsMayEnd: 2 })
    const payload = { agentId: AGENT, home: '/fixture/b', sessionId: 'session-1', transcriptBytes: 120, creationId: 'creation-0000001' }
    expect(sent).toEqual([{ type: 'agent_restart', payload }, { type: 'agent_restart', payload: { ...payload, home: null, endBackground: 2 } }])
  })

  // As a person asks for one from its menu (#6398): with a home, the core would wait for its rest.
  it('of one that stays where it is names the agent alone, and its end is read as any', async () => {
    const { core, sent } = daemon(() => CREATED)
    expect(await core.restartHere(ROW, 'creation-0000002')).toEqual({ ran: 'new', sessionId: 'session-1' })
    expect(sent).toEqual([{ type: 'agent_restart', payload: { agentId: AGENT, creationId: 'creation-0000002' } }])
    expect(await daemon(() => ({ error: 'AGENT_CHANGED' })).core.restartHere(ROW, 'creation-0000003')).toEqual({ refused: 'changed' })
  })

  // The service that asked for it is gone, and the core made it all the same (#6398).
  it('that an earlier service asked for is asked about alone, until it is over', async () => {
    let asked = 0
    const { core, sent } = daemon(() => ++asked < 3 ? { state: 'pending' } : CREATED)
    const ended = core.restartEnd(ROW, 'creation-0000002')
    await tick(10_000)
    expect(await ended).toEqual({ ran: 'new', sessionId: 'session-1' })
    expect(sent).toEqual(Array(3).fill({ type: 'agent_create_status', payload: { creationId: 'creation-0000002' } }))
    expect(await settledIn(daemon(() => ({ state: 'missing' })).core.restartEnd(ROW, 'creation-0000003'))).toEqual({ refused: 'other' })
  })

  // An older daemon would restart the agent in the home it has, and say that it did.
  it.each([[['dial-watch']], [undefined]])('is sent to no daemon that does not name it (%j)', async (features) => {
    const { core, sent } = daemon(() => CREATED, features ?? null)
    expect(await core.restart(ask)).toEqual({ refused: 'unsupported' })
    expect(sent).toEqual([])
  })

  it.each<[string, Record<string, unknown>, unknown]>([
    ['in another conversation', { state: 'created', agent: { sessionId: 'session-2' } }, { ran: 'new', sessionId: 'session-2' }],
    ['in none yet', { state: 'created', agent: { sessionId: '' } }, { ran: 'new', sessionId: null }],
    ['and it was closed since', { state: 'unavailable', createdAgentId: AGENT }, { ran: 'none' }],
    ['back in the old home', { state: 'failed', failure: { code: 'RESTART_FAILED', reason: 'old_home' } }, { ran: 'old', sessionId: 'session-1' }],
    ['in neither', { state: 'unconfirmed', reason: 'none' }, { ran: 'none' }],
    ['refused: it works', notIdle('working'), { refused: 'working' }],
    ['refused: it asks', notIdle('needs_input'), { refused: 'asks' }],
    ['refused: unsent text', notIdle('draft'), { refused: 'draft' }],
    ['refused: background commands', notIdle('background'), { refused: 'commands' }],
    ['refused: it was used meanwhile', notIdle('used'), { refused: 'changed' }],
    ['refused: it could not be read', notIdle('unknown'), { refused: 'changed' }],
    ['refused: for a reason with no name here', notIdle('asleep'), { refused: 'other' }],
    ['refused: the conversation went on', { state: 'failed', failure: { code: 'AGENT_CHANGED' } }, { refused: 'changed' }],
    ['refused: the copy is not there', { state: 'failed', failure: { code: 'CONVERSATION_NOT_COPIED' } }, { refused: 'changed' }],
    ['refused: no such home', { error: 'INVALID_HOME' }, { refused: 'other' }],
    ['refused: not this agent', { state: 'failed', failure: { code: 'HOME_UNSUPPORTED' } }, { refused: 'other' }],
    ['refused: with a code unknown here', { state: 'failed', failure: { code: 'constructor' } }, { refused: 'other' }],
    ['called off before', { state: 'cancelled' }, { refused: 'other' }],
  ])('ends %s', async (_, reply, end) => {
    const { core, types } = daemon(() => reply)
    expect(await core.restart(ask)).toEqual(end)
    expect(types()).toEqual(['agent_restart'])
  })

  it.each<[string, Answer]>([['the line broke', 'broken'], ['no answer came', 'silent'], ['the core failed as it answered', { error: 'INTERNAL' }]])(
    'finds its end by its creationId when %s, and restarts nothing twice', async (_, first) => {
    let asked = 0
    const { core, sent, types } = daemon((type) => type === 'agent_restart' ? first : ++asked < 3 ? { state: 'pending' } : CREATED)
    const restarted = core.restart(ask)
    await tick(RESTART_MS + 10_000)
    expect(await restarted).toEqual({ ran: 'new', sessionId: 'session-1' })
    expect(types()).toEqual(['agent_restart', ...Array(3).fill('agent_create_status')])
    expect(sent[1].payload).toEqual({ creationId: 'creation-0000001' })
  })

  it('asks a daemon that comes back', async () => {
    const made = daemon((type) => {
      if (type !== 'agent_restart') return { state: 'unconfirmed', reason: 'none' }
      made.state.down = true
      return 'broken'
    })
    const restarted = made.core.restart(ask)
    await tick(5_000)
    expect(made.types()).toEqual(['agent_restart'])
    made.state.down = false
    await tick(10_000)
    expect(await restarted).toEqual({ ran: 'none' })
  })

  it('is refused when the daemon never had it', async () => {
    const { core } = daemon((type) => type === 'agent_restart' ? 'broken' : { state: 'missing' })
    expect(await settledIn(core.restart(ask))).toEqual({ refused: 'other' })
  })

  // Refused would say that nothing was closed.
  it.each<[string, Answer, Answer]>([
    ['the daemon does not know', { state: 'unconfirmed' }, 'silent'],
    ['it is under way for good', 'broken', { state: 'pending' }],
    ['the receipt cannot be read', 'broken', { error: 'CREATION_STORAGE_FAILED' }],
    ['it answers with a state unknown here', { state: 'perhaps' }, 'silent'],
    ['nothing answers', 'broken', 'broken'],
  ])('rejects when %s', async (_, first, then) => {
    const { core, types } = daemon((type) => type === 'agent_restart' ? first : then)
    const ended = expect(core.restart(ask)).rejects.toMatchObject({ code: 'RESTART_UNCONFIRMED' })
    await tick(30 * 60_000)
    await ended
    expect(types().filter((type) => type === 'agent_restart')).toHaveLength(1)
  })
})

/** [work]'s end, with the time it takes gone by. */
async function settledIn<T>(work: Promise<T>): Promise<T> { await tick(10_000); return work }

describe('words for an agent', () => {
  const daemon = nothingLeft()
  const INPUT = 'program:00000000-0000-4000-8000-000000000001'

  it.each<[string, Answer, string]>([
    ['its turn began', { state: 'taken', takenAt: 1 }, 'taken'],
    ['it was gone', { state: 'rejected', reason: 'agent_gone' }, 'rejected'],
    ['Enter was held back, so they may be in its box', { state: 'rejected', reason: 'enter_withheld' }, 'unsure'],
    ['the paste failed partway', { state: 'rejected', reason: 'paste_failed' }, 'unsure'],
    ['its turn was not seen', { state: 'unknown', reason: 'x' }, 'unsure'],
    ['no turn began in time', { state: 'timeout', written: true }, 'unsure'],
    ['it was called off before any of it was typed', { state: 'timeout', cancelled: true, written: false }, 'rejected'],
    ['a word unknown here', { state: 'perhaps' }, 'unsure'],
    ['the daemon takes no such input', { error: 'UNSUPPORTED' }, 'rejected'],
    ['the daemon failed', { error: 'INTERNAL' }, 'unsure'],
    ['the line broke', 'broken', 'unsure'],
    ['no answer came', 'silent', 'unsure'],
  ])('%s', async (_, reply, end) => {
    const { core, sent } = daemon(() => reply)
    const said = core.say(AGENT, 'Go on.', INPUT)
    await tick(10 * 60_000)
    expect(await said).toBe(end)
    expect(sent).toEqual([{ type: 'input_ack', payload: expect.objectContaining({ agentId: AGENT, text: 'Go on.', inputId: INPUT }) }])
  })

  it('waits longer than the daemon may take to answer', async () => {
    const { core, sent } = daemon(() => 'silent')
    let ended = false
    const said = core.say(AGENT, 'Go on.', INPUT).finally(() => { ended = true })
    await tick()
    const { ackMs, takenMs } = sent[0].payload as { ackMs: number; takenMs: number }
    await tick(ackMs + takenMs)
    expect(ended).toBe(false)
    await tick(60_000)
    expect(await said).toBe('unsure')
  })

  it('rejects when no line opens: nothing was sent', async () => {
    const made = daemon(() => ({ state: 'taken' }))
    made.state.down = true
    await expect(made.core.say(AGENT, 'Go on.', INPUT)).rejects.toMatchObject({ code: 'DAEMON_UNREACHABLE' })
  })
})

describe('Esc in the pane of an agent, to stop its turn', () => {
  const daemon = nothingLeft()

  it('is one key by the core\'s key door, for the engine it was seen running, pressed only within 5 s', async () => {
    const { core, sent } = daemon(() => ({ ok: true, pressed: 1 }))
    expect(await core.interrupt(ROW)).toBe('taken')
    expect(sent).toEqual([{ type: 'agent_keys', payload: { agentId: AGENT, keys: ['Escape'], engine: 'claude', deadlineMs: Date.now() + 5_000 } }])
  })

  it.each<[string, Answer, string]>([
    ['the pane was busy', { ok: false, code: 'PANE_BUSY', pressed: 0 }, 'rejected'],
    ['another engine runs there', { ok: false, code: 'AGENT_CHANGED', pressed: 0 }, 'rejected'],
    ['a daemon with no key door', { error: 'UNSUPPORTED' }, 'rejected'],
    ['the key may have gone in', { ok: false, code: 'KEY_NOT_TAKEN', pressed: 0, key: 'Escape', possibly: true }, 'possibly'],
    ['the line broke', 'broken', 'possibly'],
    ['no answer came', 'silent', 'possibly'],
  ])('%s', async (_, reply, end) => {
    const { core } = daemon(() => reply)
    const pressed = core.interrupt(ROW)
    await tick(20_000)
    expect(await pressed).toBe(end)
  })

  it('presses nothing when no line opens', async () => {
    const made = daemon(() => ({ ok: true, pressed: 1 }))
    made.state.down = true
    expect(await made.core.interrupt(ROW)).toBe('rejected')
    expect(made.sent).toEqual([])
  })
})
