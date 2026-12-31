/** A Muse Code in a terminal of the person's own, as the devices list it: found by its record, moved by its hooks. */
import { OpenSessions } from '../../lib/sessionSearch/external.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ObservedHookEvent } from '../../core/observedHook.js'
import { STOP_HOOK_GRACE_MS } from '../../core/turns/turnHooks.js'
import type { SessionOwner } from '../../lib/sessionSearch/external.js'
import type { HostAdapter } from './adapter.js'
import { type ObservedActions, type ObservedDeps, ObservedSource } from './observed.js'
import { createTabsAdapter } from './tabs.js'
import type { TypeResult } from './types.js'

const ID = '01a2c652-b9c3-7f81-9f70-746379d1199a', NEXT = '01a2c653-0000-7000-8000-000000000001'
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function setup(more: Partial<ObservedDeps> = {}) {
  const clock = { t: 1_000_000 }
  const owners = new Map<string, SessionOwner>()
  const turns = new Map<string, boolean>()
  const typed: string[] = []
  const messages: (string | undefined)[] = []
  const adapter = (id: string): HostAdapter => ({
    id, paneOf: () => ({ adapter: id, id: '%1' }), canFocus: () => false, focus: async () => false, tap: 'instead',
    type: async (_pane, text, _engine, _atPrompt, _session, message): Promise<TypeResult> => { typed.push(`${id}: ${text}`); messages.push(message); return true },
  })
  const adapters = [adapter('tabs')]
  const owner = vi.fn(async (id: string) => owners.get(id) ?? null)
  const told: unknown[][] = []
  const alive = { is: true }
  const dial = { on: true }
  const log = { over: true }
  const src = new ObservedSource({
    now: () => clock.t, platform: 'win32', alive: () => alive.is, processes: async () => [{ pid: alive.is ? 42 : 43, ppid: 1, executable: 'muse-bin', args: 'muse-bin', generation: 'g' }],
    openSessions: { owners: async () => owners, owner, busy: async ({ record }: { record: string }) => turns.get(record) ?? false } as unknown as ObservedDeps['openSessions'],
    sessionRows: { find: async (ids: ReadonlyMap<string, string>) => new Map([...ids.keys()].map((id) => [id, { cwd: '/work/notes', transcriptPath: null }])) } as unknown as ObservedDeps['sessionRows'],
    lastAnswer: async (engine, path) => `${engine} ${path} said`, museLog: async (id) => `/m/${id}`, museOver: async () => log.over, museTold: (...said) => { told.push(said); return dial.on },
    fileStamp: async () => null, excluded: ['/data/harness'], log: () => {},
    actions: { adapters, modReady: () => false, codexHomes: () => [], count: () => {}, canOpen: () => false } as unknown as ObservedActions, ...more,
  })
  const own = (id: string, over: Partial<SessionOwner> = {}): void => { owners.set(id, { pid: 42, engine: 'muse', tty: null, record: id, ...over }) }
  const ev = (event: ObservedHookEvent['event'], sessionId = ID): ObservedHookEvent => ({ engine: 'muse', sessionId, event, cwd: '/work/notes', callerPid: 42, hostHints: {} })
  const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }
  return { src, told, alive, dial, log, clock, owners, turns, own, ev, owner, typed, messages, adapters, adapter, settle, list: () => src.list().map(({ sessionId, state, name }) => [sessionId, state, name]) }
}

it('lists one its record just told of, idle, by its folder', async () => {
  const m = setup()
  m.own(ID)
  await m.src.lookFor(ID)
  expect(m.list()).toEqual([[ID, 'idle', 'notes']])
})

it('lists one a hook tells of by the look alone, and then goes by its hooks: works, done, its answer', async () => {
  const m = setup()
  m.own(ID)
  m.src.ingest(m.ev('session-start'))
  m.src.ingest(m.ev('turn-start'))
  expect(m.list()).toEqual([])
  await m.settle()
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
  m.src.ingest(m.ev('turn-stop'))
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  expect(m.list()).toEqual([[ID, 'done', 'notes']])
  expect(m.src.list()[0].lastAnswer).toBe(`muse /m/${ID} said`)
})

// Muse sends Stop with its answer, then checks for seconds that the task is finished: 'Double checking'.
it('works on past its Stop until its log says the turn is over', async () => {
  const m = setup()
  m.own(ID)
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  m.log.over = false
  m.src.ingest(m.ev('turn-stop'))
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS + 20_000)
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
  m.log.over = true
  await vi.advanceTimersByTimeAsync(1_000)
  expect(m.list()).toEqual([[ID, 'done', 'notes']])
  // The person's word skips the check: that turn is over as the next begins.
  m.src.ingest(m.ev('turn-start'))
  m.log.over = false
  m.src.ingest(m.ev('turn-stop'))
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  m.src.ingest(m.ev('turn-start'))
  m.log.over = true
  await vi.advanceTimersByTimeAsync(5_000)
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
})

it('says whose hook told of one it does not list, so the look finds it where Muse keeps no record', async () => {
  const m = setup()
  m.src.ingest(m.ev('turn-start'))
  expect(m.told).toEqual([[ID, 42, m.clock.t]])
  m.own(ID)
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  m.src.ingest(m.ev('turn-stop'))
  expect(m.told).toHaveLength(3)
})

it('looks once for a conversation it does not list, at its start or its first turn heard, and never without a dial', async () => {
  const m = setup()
  m.dial.on = false
  m.src.ingest(m.ev('turn-start'))
  expect(m.owner).not.toHaveBeenCalled()
  m.dial.on = true
  m.src.ingest(m.ev('turn-stop'))
  expect(m.owner).not.toHaveBeenCalled()
  for (let turn = 0; turn < 3; turn++) {
    m.src.ingest(m.ev('turn-start'))
    m.src.ingest(m.ev('turn-stop'))
    await m.settle()
  }
  // One look, asked twice.
  expect(m.owner).toHaveBeenCalledTimes(2)
  // Opened again (`muse resume`).
  m.own(ID)
  m.src.ingest(m.ev('session-start'))
  await m.settle()
  expect(m.list()).toHaveLength(1)
})

/** In a tmux pane of the person's own, seen in iTerm2. */
const inTmux = (nested: () => Promise<unknown>): Partial<ObservedDeps> => ({
  platform: 'darwin', nested, apps: async () => new Map(), tty: async () => undefined,
  table: async () => [{ pid: 42, ppid: 7, executable: 'muse', args: 'muse' }, { pid: 7, ppid: 1, executable: 'tmux', args: 'tmux' }],
  madeBy: async () => new Map([[42, { host: 'tmux', tty: '/dev/ttys001', maker: 7 }]]),
} as unknown as Partial<ObservedDeps>)

it('keeps the place the look found, which its hooks say nothing of', async () => {
  const m = setup({ ...inTmux(async () => ({ app: 'iterm', tty: '/dev/ttys009', pid: 99, pane: { host: 'tmux', id: '%3' } })), tty: async () => ({ tty: '/dev/ttys001', start: 's' }) })
  m.own(ID, { tty: '/dev/ttys001' })
  await m.src.scanOpen()
  await m.settle()
  const place = () => m.src.list().map(({ app, host, nest, appPending }) => ({ app, host, nest, appPending }))
  expect(place()).toEqual([{ app: 'iterm', host: 'tmux', nest: 'tmux', appPending: undefined }])
  // Over SSH a hook may say so, for the dial's counts alone.
  m.src.ingest({ ...m.ev('turn-start'), hostHints: { SSH_CONNECTION: '1' } })
  await m.settle()
  expect(place()).toEqual([{ app: 'iterm', host: 'tmux', nest: 'tmux', appPending: undefined }])
  // The tab tmux is seen in, not its pane's own terminal.
  expect(m.src.tabTty(m.src.list()[0].id)).toBe('/dev/ttys009')
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
})

it('takes its hooks in the order they came, one heard while the look still places it too', async () => {
  let land = (): void => {}
  const m = setup(inTmux(() => new Promise((done) => { land = () => done(undefined) })))
  m.own(ID, { tty: '/dev/ttys001' })
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  m.src.ingest(m.ev('turn-stop'))
  land()
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  expect(m.list()).toEqual([[ID, 'done', 'notes']])
})

it('keeps the agent after /clear while its process runs, and lets it go with the process', async () => {
  const m = setup()
  m.own(ID)
  await m.src.lookFor(ID)
  m.src.ingest(m.ev('session-end'))
  m.clock.t += 60_000
  await m.src.tick()
  expect(m.list()).toEqual([[ID, 'idle', 'notes']])
  m.clock.t += 60_000
  await m.src.tick()
  expect(m.list()).toHaveLength(1)
  m.alive.is = false
  m.clock.t += 60_000
  await m.src.tick()
  expect(m.list()).toEqual([])
})

it('never lists one in a Harness pane, whose hooks say nothing of where it runs', async () => {
  const m = setup()
  m.own(ID, { harness: true })
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  expect(m.list()).toEqual([])
})

it('looks once more where the first look began before it opened, and no more', async () => {
  const m = setup()
  m.owner.mockResolvedValueOnce(null)
  m.own(ID)
  await m.src.lookFor(ID)
  expect(m.list()).toHaveLength(1)
  m.owner.mockClear()
  await m.src.lookFor(NEXT)
  expect(m.owner).toHaveBeenCalledTimes(2)
})

it('goes by the process the look found, whatever a hook names: on Windows one of a moment, where its climb failed', async () => {
  const m = setup()
  m.own(ID)
  for (const event of ['session-start', 'turn-start'] as const) m.src.ingest({ ...m.ev(event), callerPid: 9999 })
  await m.settle()
  m.src.ingest({ ...m.ev('turn-stop'), callerPid: 9998 })
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  expect(m.list()).toEqual([[ID, 'done', 'notes']])
  // Its process is still there.
  m.clock.t += 60_000
  await m.src.tick()
  expect(m.list()).toHaveLength(1)
})

it('is brought forward by the app its hook names on Windows, whose processes the look reads none of', async () => {
  const m = setup({ actions: { adapters: [], modReady: () => false, codexHomes: () => [], count: () => {}, canOpen: (_id: string, { bundle }: { bundle?: string }) => bundle !== undefined } as unknown as ObservedActions })
  m.own(ID)
  m.src.ingest({ ...m.ev('turn-start'), hostHints: { __CFBundleIdentifier: 'com.microsoft.WindowsTerminal' } })
  await m.settle()
  const [agent] = m.src.list()
  expect(agent.appPending).toBeUndefined()
  expect(m.src.capabilities(agent).focus).toBe(true)
  // One whose parents could not be read says nothing: it stays where it was.
  m.src.ingest(m.ev('turn-stop'))
  expect(m.src.capabilities(m.src.list()[0]).focus).toBe(true)
})

it('is brought forward on macOS by the app the look read, as its hook names none', async () => {
  const opened: unknown[] = []
  const select = vi.fn(() => true)
  const m = setup({ platform: 'darwin', apps: async () => new Map([[42, 'terminal-app']]), tty: async () => ({ tty: '/dev/ttys004' }),
    actions: { adapters: [createTabsAdapter({ isOpen: () => true, select })], modReady: () => false, codexHomes: () => [], count: () => {}, canOpen: (_id: string, { bundle }: { bundle?: string }) => bundle !== undefined,
      open: async (_id: string, target: unknown) => { opened.push(target); return true } } as unknown as ObservedActions })
  m.own(ID)
  await m.src.scanOpen()
  expect(m.src.capabilities(m.src.list()[0]).focus).toBe(true)
  for (const event of ['turn-start', 'turn-stop'] as const) {
    m.src.ingest(m.ev(event))
    await m.settle()
    const [agent] = m.src.list()
    expect(m.src.capabilities(agent).focus).toBe(true)
    expect(await m.src.focus(agent, () => true)).toBe(true)
  }
  expect(opened).toEqual([{ bundle: 'com.apple.Terminal' }, { bundle: 'com.apple.Terminal' }])
  // Its own tab, where Harness Device's watch is open.
  expect(select.mock.calls).toEqual([[{ app: 'terminal-app', tty: '/dev/ttys004' }, true], [{ app: 'terminal-app', tty: '/dev/ttys004' }, true]])
})

it('looks again with a hook that came while a look found nothing', async () => {
  const m = setup()
  m.owner.mockResolvedValueOnce(null).mockImplementationOnce(async () => { m.own(ID); return null })
  m.src.ingest(m.ev('turn-start'))
  m.src.ingest(m.ev('session-start'))
  await m.settle()
  expect(m.list()).toHaveLength(1)
})

it('looks again at a turn whose hook names another process than the one looked for', async () => {
  const m = setup()
  m.src.ingest({ ...m.ev('session-start'), callerPid: 9999 })
  m.src.ingest(m.ev('turn-start'))
  m.owner.mockResolvedValueOnce(null).mockImplementationOnce(async () => { m.own(ID); return null })
  await m.settle()
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
})

it('tells its list where one taken up elsewhere is found no more, and where one is back after /clear', async () => {
  const m = setup()
  m.own(ID)
  await m.src.lookFor(ID)
  const lists: number[] = []
  m.src.onChange(() => { lists.push(m.src.list().length) })
  m.src.ingest(m.ev('session-end'))
  lists.length = 0
  m.clock.t += 60_000
  await m.src.tick()
  expect(lists).toEqual([1])
  m.owners.clear()
  m.src.ingest({ ...m.ev('session-start'), callerPid: 43 })
  await m.settle()
  expect(lists.at(-1)).toBe(0)
})

it('ends a turn stopped with Esc, which no hook tells, by its log, and tells nothing as done', async () => {
  const m = setup()
  m.own(ID)
  m.turns.set(ID, true)
  await m.src.lookFor(ID)
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
  m.clock.t += 60_000
  await m.src.checkWorking()
  expect(m.list()).toEqual([[ID, 'working', 'notes']])
  m.turns.set(ID, false)
  await m.src.checkWorking()
  expect(m.list()).toEqual([[ID, 'idle', 'notes']])
  expect(m.src.list()[0].unseenDone).toBe(false)
})

it('has the conversation after /clear in place of the one before', async () => {
  const m = setup()
  m.own(ID)
  await m.src.lookFor(ID)
  m.owners.clear()
  m.own(NEXT)
  await m.src.lookFor(NEXT)
  expect(m.list()).toEqual([[NEXT, 'idle', 'notes']])
})

it('takes words by its own way in alone, never another terminal\'s, which does not look at its box', async () => {
  const m = setup()
  m.own(ID)
  await m.src.lookFor(ID)
  expect(m.src.capabilities(m.src.list()[0]).voice).toBe(false)
  m.adapters.push(m.adapter('muse'))
  m.src.ingest(m.ev('session-start'))
  expect(m.src.capabilities(m.src.list()[0]).voice).toBe(true)
  expect(await m.src.send(m.src.list()[0], 'go on', 'plain', '0a1b')).toEqual({ ok: true })
  expect([m.typed, m.messages]).toEqual([['muse: go on'], ['0a1b']])
})

// Muse's hooks carry none of its terminal's variables, so the process that made its terminal is read for each (paneOf by
// Place.ptyOwner, museConsole.ts).
it.each<[string, (m: ReturnType<typeof setup>) => Promise<void>]>([
  ['its record told of', async (m) => { await m.src.lookFor(ID) }],
  ['a hook told of', async (m) => { m.src.ingest(m.ev('session-start')); await m.settle() }],
])('takes words on macOS and Linux once its terminal is known to be one that types them: %s', async (_how, tells) => {
  for (const [host, takes] of [['kitty', true], ['terminal', false], [undefined, false]] as const) {
    const ptyOwner = vi.fn(async (_pid: number) => host as string | undefined)
    const m = setup({ platform: 'linux', ptyOwner })
    const muse = m.adapter('muse')
    m.adapters.splice(0, 1, { ...muse, paneOf: (place) => (place.ptyOwner === 'kitty' ? muse.paneOf(place) : undefined) })
    m.own(ID)
    await tells(m)
    await m.settle()
    expect(ptyOwner.mock.calls, String(host)).toEqual([[42]])
    const [agent] = m.src.list()
    expect(m.src.capabilities(agent).voice, String(host)).toBe(takes)
    expect((await m.src.send(agent, 'go on')).ok, String(host)).toBe(takes)
    expect(m.typed, String(host)).toEqual(takes ? ['muse: go on'] : [])
  }
})

// A `ps` that timed out on a busy computer said nothing of the terminal, and no hook of Muse's places it again.
it('asks again at a later hook for a maker that was not read', async () => {
  let asked = 0
  const ptyOwner = vi.fn(async () => { if (++asked === 1) throw new Error('timed out'); return 'kitty' })
  const m = setup({ platform: 'linux', ptyOwner })
  const muse = m.adapter('muse')
  m.adapters.splice(0, 1, { ...muse, paneOf: (place) => (place.ptyOwner === 'kitty' ? muse.paneOf(place) : undefined) })
  m.own(ID)
  await m.src.lookFor(ID)
  await m.settle()
  expect(m.src.capabilities(m.src.list()[0]).voice).toBe(false)
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  expect(ptyOwner).toHaveBeenCalledTimes(1)
  m.clock.t += 10_000
  m.src.ingest(m.ev('turn-stop'))
  await m.settle()
  expect(ptyOwner).toHaveBeenCalledTimes(2)
  expect(m.src.capabilities(m.src.list()[0]).voice).toBe(true)
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  expect(ptyOwner).toHaveBeenCalledTimes(2)
})

it('reads no maker of its terminal on Windows, where its words need none', async () => {
  const ptyOwner = vi.fn(async () => 'kitty')
  const m = setup({ ptyOwner })
  m.own(ID)
  await m.src.lookFor(ID)
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  expect(ptyOwner).not.toHaveBeenCalled()
})

// On Windows a Muse never prompted is listed by its process (museOpen.ts unpromptedId) until its first hook names its
// conversation: that conversation is the same row, under the same id, so what the dial said to it stays with it.
it('joins the first conversation to the row of its process never prompted: one row, the same id', async () => {
  const m = setup()
  const process = 'process:42:999000'
  m.own(process)
  m.own('process:43:999000', { pid: 43 })
  await m.src.scanOpen()
  expect(m.list()).toEqual([[process, 'idle', 'notes'], ['process:43:999000', 'idle', 'notes']])
  const id = m.src.list()[0].id
  m.owners.delete(process)
  m.own(ID)
  m.src.ingest(m.ev('session-start'))
  m.src.ingest(m.ev('turn-start'))
  await m.settle()
  expect(m.list()).toEqual([[ID, 'working', 'notes'], ['process:43:999000', 'idle', 'notes']])
  expect(m.src.list()[0].id).toBe(id)
  // Its hooks go on finding it.
  m.src.ingest(m.ev('turn-stop'))
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  expect(m.list()[0]).toEqual([ID, 'done', 'notes'])
  expect(m.src.list()[0]).toMatchObject({ id, lastAnswer: `muse /m/${ID} said` })
  // A /clear after it is another conversation, as ever.
  m.owners.clear()
  m.own(NEXT)
  await m.src.lookFor(NEXT)
  expect(m.list()).toEqual([['process:43:999000', 'idle', 'notes'], [NEXT, 'idle', 'notes']])
})

// The scan a start asks for came within 5 s of another and was given that one's answer (the arm64 runner, 2026-12-30).
it('lists two that open within a moment of each other, with one scan more for a burst', async () => {
  const rows: string[] = []
  let looks = 0
  const m = setup({ openSessions: new OpenSessions({
    providers: [{ engine: 'muse', scan: async () => [], owners: async () => rows.map((sessionId, at) => ({ sessionId, pid: 42 + at, record: sessionId })) }],
    view: () => { looks++; return {} as never }, ttys: async () => new Map(), harnessTtys: async () => new Set(), now: () => 1_000_000,
  }) })
  await m.src.scanOpen()
  rows.push('process:42:1')
  await m.src.scanAfter()
  expect(m.list().map(([id]) => id)).toEqual(['process:42:1'])
  rows.push('process:43:2')
  const asked = [m.src.scanAfter(), m.src.scanAfter(), m.src.scanAfter()]
  await Promise.all(asked)
  expect(m.list().map(([id]) => id)).toEqual(['process:42:1', 'process:43:2'])
  expect(looks).toBe(3)
  // One that opens while a scan runs has a scan of its own after it.
  const under = m.src.scanAfter()
  await Promise.resolve()
  await Promise.resolve()
  rows.push('process:44:3')
  await Promise.all([under, m.src.scanAfter()])
  expect(m.list()).toHaveLength(3)
})

it('lets a row of a process never prompted go with its process', async () => {
  const m = setup()
  m.own('process:42:999000')
  await m.src.scanOpen()
  m.alive.is = false
  m.clock.t += 60_000
  await m.src.tick()
  expect(m.list()).toEqual([])
})
