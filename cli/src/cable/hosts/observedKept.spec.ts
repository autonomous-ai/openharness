// A tap and a rest on an idle agent after a restart of the daemon, before its next hook (#6332): the source the scan
// fills again, the file its hints were kept in, and each app's real adapter, whose commands go to a recorder. No app runs.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ObservedHookEvent } from '../../core/observedHook.js'
import type { HostAdapter } from './adapter.js'
import { createCmuxAppAdapter } from './cmuxApp.js'
import { createCtermAppAdapter } from './ctermApp.js'
import { createHerdrAppAdapter } from './herdrApp.js'
import { KEPT_PLACES_FILE, KeptPlacesFile } from './keptPlaces.js'
import { createKittyAdapter } from './kitty.js'
import { ObservedSource, type ObservedActions, type ObservedDeps } from './observed.js'
import { createWeztermAdapter } from './wezterm.js'

const folders: string[] = []
afterAll(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }) })
const aFile = () => {
  const folder = mkdtempSync(join(tmpdir(), 'dial-kept-'))
  folders.push(folder)
  return join(folder, KEPT_PLACES_FILE)
}

const A = '3F2504E0-4F89-41D3-9A0C-0305E82C3301'
const B = '9B2D7C10-1E7A-4C55-8F3B-6A1D0E4F2C77'
/** Each app, by the hints its terminal gives an agent, and what a tap and a rest run. */
const APPS = {
  CTerm: { app: 'cterm', hints: { TERM_PROGRAM: 'CTerm', CTERM_SESSION: A }, tap: ['-b', 'net.doubletapsoftware.cterm', `cterm://session/${A}`], rests: true },
  cmux: { app: 'cmux', hints: { TERM_PROGRAM: 'ghostty', CMUX_SURFACE_ID: A, CMUX_WORKSPACE_ID: B },
    tap: ['-b', 'com.cmuxterm.app', `cmux://workspace/${B}/surface/${A}`], rests: true },
  "Herdr's app": { app: 'herdr', hints: { TERM_PROGRAM: 'ghostty', HC_TERMINAL_ID: 't7' }, tap: ['terminal', 't7'], rests: true },
  kitty: { app: 'kitty', hints: { KITTY_WINDOW_ID: '4', KITTY_LISTEN_ON: 'unix:/tmp/kitty-9' },
    tap: ['@', '--to', 'unix:/tmp/kitty-9', 'focus-window', '--match', 'id:4'], rests: false },
  WezTerm: { app: 'wezterm', hints: { TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '12' }, tap: ['activate-pane', '--pane-id', '12'], rests: false },
} as const
const CTERM = APPS.CTerm.hints

/** One run of the devices' process on [file]: agent s1 runs as [pid], started at [start]. */
function daemon(file: string, { app = 'cterm', pid = 100, start = 'ps:1000', over = {} }:
{ app?: string; pid?: number; start?: string; over?: Partial<ObservedDeps> } = {}) {
  const table = new Map<number, string | undefined>([[pid, start]])
  const runs: string[][] = []
  const run = async (_file: string, args: string[]) => { runs.push(args); return { code: 0, stdout: '' } }
  const base = { run, onPath: (name: string) => `/fake/bin/${name}`, exists: () => true, platform: 'darwin' as const }
  const never = (): never => { throw new Error('not asked') }
  const adapters: HostAdapter[] = [
    createHerdrAppAdapter({ ...base, client: { prompt: never, keys: never }, hookIds: true, inFront: () => true, shows: () => true,
      tabOf: () => undefined, kindOf: () => undefined, statusOf: () => undefined, reports: () => false, log: () => {} }),
    createCmuxAppAdapter({ ...base, client: { mode: never, inputState: never, paste: never }, found: () => true, kindAt: () => undefined, inFront: () => true }),
    createCtermAppAdapter({ ...base, inFront: () => true }),
    createKittyAdapter({ run, kitty: async () => ({ state: 'present' }), platform: 'darwin', log: () => {}, uid: 501, socketOwner: () => 501, now: () => 0, socketId: () => '1:1' }),
    createWeztermAdapter(base),
  ]
  const actions = {
    adapters, modReady: () => false, toMod: async () => 'gone', modPolled: async () => false,
    canOpen: (_id: string, target: { bundle?: string; pane?: unknown }) => !!target.bundle || !!target.pane,
    open: async (_id: string, target: { pane?: { adapter: string } }) =>
      (await adapters.find(({ id }) => id === target.pane?.adapter)?.focus(target.pane as never)) === true,
    codexQueue: { can: () => false, send: never }, codexHomes: () => [], claudeHome: '/home/u/.claude',
    claudePluginState: () => 'unknown', count: () => {},
  } as unknown as ObservedActions
  const timers: Array<() => void> = []
  let writes = 0
  const boot = () => 'boot-1'
  const kept = new KeptPlacesFile({ file, boot, log: () => {}, after: (_ms, fire) => { timers.push(fire); return () => { timers.length = 0 } } })
  kept.load()
  const starts = vi.fn(async () => table)
  const session = { id: 's1' }
  const src = new ObservedSource({
    now: () => 1_000_000, platform: 'darwin', alive: (one: number) => table.has(one),
    processes: async () => [...table].map(([one, generation]) => ({ pid: one, ppid: 1, executable: 'claude', args: 'claude', generation })),
    openSessions: { owners: async () => new Map([[session.id, { pid, engine: 'claude', record: '/r', tty: '/dev/ttys001' }]]), busy: async () => false },
    sessionRows: { find: async () => new Map([[session.id, { cwd: '/work/proj' }]]) },
    apps: async () => new Map([[pid, app]]),
    lastAnswer: async () => undefined, fileStamp: async () => null, excluded: [], log: () => {},
    actions, kept, starts, ...over,
  } as unknown as ObservedDeps)
  const hook = (hostHints: Record<string, string>, more: Partial<ObservedHookEvent> = {}) =>
    src.ingest({ engine: 'claude', sessionId: session.id, event: 'turn-stop', cwd: '/work/proj', callerPid: pid, hostHints, ...more })
  const tap = async () => { runs.length = 0; const [agent] = src.list(); await src.focus(agent, () => true); return runs.slice() }
  const rest = async () => { runs.length = 0; const [agent] = src.list(); const said = await src.showPane(agent); return { said, runs: runs.slice() } }
  /** A second passes: a write that waits is made. */
  const second = () => { for (const fire of timers.splice(0)) { writes++; fire() } }
  return { src, table, runs, starts, session, hook, tap, rest, second, writes: () => writes, stop: () => { kept.close() } }
}

/** A daemon that heard [hints] from its agent, looked at its process, and stopped. */
async function before(file: string, hints: Record<string, string>, app = 'cterm'): Promise<void> {
  const first = daemon(file, { app })
  first.hook(hints)
  await first.src.tick()
  first.stop()
}

describe('an idle agent after a restart of the daemon, before its next hook (#6332)', () => {
  it.each(Object.entries(APPS))('%s: a tap opens its own tab, and a rest shows it where the app has one', async (_name, { app, hints, tap, rests }) => {
    const file = aFile()
    await before(file, { ...hints }, app)
    const next = daemon(file, { app })
    await next.src.scanOpen()
    const opened = await next.tap()
    expect(opened.at(-1)).toEqual(expect.arrayContaining([tap.at(-1)]))
    const rested = await next.rest()
    expect(rested.said).toBe(rests ? 'ok' : 'failed')
    if (rests) expect(rested.runs.at(-1)).toEqual(expect.arrayContaining([tap.at(-1)]))
  })

  it('and after a second restart with no hook between', async () => {
    const file = aFile()
    await before(file, CTERM)
    const second = daemon(file)
    await second.src.scanOpen()
    await second.src.tick(true)
    second.stop()
    const third = daemon(file)
    await third.src.scanOpen()
    expect(await third.tap()).toEqual([APPS.CTerm.tap])
  })

  it('in another conversation of the same process, after /clear', async () => {
    const file = aFile()
    await before(file, CTERM)
    const next = daemon(file)
    next.session.id = 's2'
    await next.src.scanOpen()
    expect(await next.tap()).toEqual([APPS.CTerm.tap])
  })

  it.each([
    ['its process ended and another agent runs', { pid: 101 }],
    ['its process number is another process now', { start: 'ps:2000' }],
    ['the start of its process cannot be read', { start: undefined as unknown as string }],
  ])('no tab when %s', async (_what, now) => {
    const file = aFile()
    await before(file, CTERM)
    const next = daemon(file, now)
    if ('start' in now) next.table.set(100, now.start)
    await next.src.scanOpen()
    expect(await next.tap()).toEqual([])
    expect((await next.rest()).runs).toEqual([])
  })

  it.each([
    ['CTERM_SESSION', { ...CTERM, CTERM_SESSION: `${A}/../run?x=ls` }],
    ['CMUX_SURFACE_ID', { ...APPS.cmux.hints, CMUX_SURFACE_ID: `${A}?x` }],
    ['WEZTERM_PANE', { ...APPS.WezTerm.hints, WEZTERM_PANE: '--help' }],
    ['KITTY_LISTEN_ON', { ...APPS.kitty.hints, KITTY_LISTEN_ON: 'tcp:evil.example:1' }],
    ['HC_TERMINAL_ID', { ...APPS["Herdr's app"].hints, HC_TERMINAL_ID: 't7;ls' }],
  ])('an id edited in the file itself opens nothing: %s', async (_name, hints) => {
    const file = aFile()
    await before(file, CTERM)
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { rows: Array<{ hints: object }> }
    saved.rows[0].hints = hints
    writeFileSync(file, JSON.stringify(saved))
    const next = daemon(file)
    await next.src.scanOpen()
    expect(await next.tap()).toEqual([])
    expect((await next.rest()).runs).toEqual([])
  })

  it('no words are typed by them: that waits for a hook', async () => {
    const file = aFile()
    await before(file, APPS.WezTerm.hints, 'wezterm')
    const next = daemon(file, { app: 'wezterm', over: { ptyOwner: async () => 'wezterm' } })
    await next.src.scanOpen()
    const [agent] = next.src.list()
    await next.src.send(agent, 'hello').catch(() => undefined)
    expect(next.runs.filter((args) => args.includes('send-text'))).toEqual([])
    expect(next.src.paneOf(agent.id, 'wezterm')).toBeUndefined()
  })

  it("a hook's own hints win, and so does the app's own list", async () => {
    const file = aFile()
    await before(file, CTERM)
    const hooked = daemon(file)
    await hooked.src.scanOpen()
    hooked.hook({ ...CTERM, CTERM_SESSION: B })
    expect(await hooked.tap()).toEqual([['-b', 'net.doubletapsoftware.cterm', `cterm://session/${B}`]])
    const left = daemon(file)
    await left.src.scanOpen()
    // A hook that names no tab says it is in none.
    left.hook({})
    expect(await left.tap()).toEqual([])

    const other = aFile()
    await before(other, APPS.cmux.hints, 'cmux')
    const listed = daemon(other, { app: 'cmux' })
    await listed.src.scanOpen()
    listed.src.setPaneNames('cmux', new Map(), new Map([[listed.src.list()[0].id, `${A}/${B}`]]))
    expect((await listed.tap()).at(-1)?.at(-1)).toBe(`cmux://workspace/${A}/surface/${B}`)
  })

  it('a Codex session its shared daemon runs is not kept: its hints are the first TUI\'s', async () => {
    const file = aFile()
    const first = daemon(file, { over: { served: async (asks) => asks.map(() => ({ clients: [] })) } })
    first.hook(CTERM, { engine: 'codex' })
    await vi.waitFor(async () => { await first.src.tick() })
    first.stop()
    const rows = (() => { try { return (JSON.parse(readFileSync(file, 'utf8')) as { rows: unknown[] }).rows } catch { return [] } })()
    expect(rows).toEqual([])
  })

  it('a hook from a process passing by keeps nothing for the agent\'s own', async () => {
    const file = aFile()
    await before(file, CTERM)
    const next = daemon(file)
    await next.src.scanOpen()
    await next.src.tick(true)
    next.hook({ ...CTERM, CTERM_SESSION: B }, { callerPid: 999 })
    next.stop()
    const last = daemon(file)
    await last.src.scanOpen()
    expect(await last.tap()).toEqual([APPS.CTerm.tap])
  })

  it('a row goes with its process at the next look, not with its session', async () => {
    const file = aFile()
    await before(file, CTERM)
    const next = daemon(file)
    next.hook(CTERM)
    next.hook(CTERM, { event: 'session-end' })
    await next.src.tick(true)
    const rows = () => (JSON.parse(readFileSync(file, 'utf8')) as { rows: unknown[] }).rows
    expect(rows()).toHaveLength(1)
    next.table.delete(100)
    next.table.set(1, 'ps:1')
    await next.src.tick(true)
    next.stop()
    expect(rows()).toEqual([])
  })

  it('an hour of hooks, one a second, is one write', async () => {
    const run = daemon(aFile())
    for (let at = 0; at < 3_600; at++) {
      run.hook(CTERM, { event: at % 2 ? 'turn-stop' : 'turn-start' })
      if (at % 30 === 29) await run.src.tick(true)
      run.second()
    }
    expect(run.writes()).toBe(1)
  })

  it('starts are read only when a kept row names a process the scan lists', async () => {
    const file = aFile()
    const none = daemon(file)
    await none.src.scanOpen()
    expect(none.starts).not.toHaveBeenCalled()
    await before(file, CTERM)
    const one = daemon(file)
    await one.src.scanOpen()
    expect(one.starts).toHaveBeenCalledTimes(1)
  })
})
