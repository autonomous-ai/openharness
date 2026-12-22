/** Other Codex processes, on lists the tests wrote. Nothing here starts but ps, and it is asked of this process alone. */
import type { SpawnSyncReturns } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  blocking, commandPids, isBrief, ofHarness, ofOrca, OTHERS_WAIT_MS, pinIgnored, readTable, startedAt, waitForOthers, type Ignored, type Login, type Proc,
} from './lib/codexOthers.js'
import { seam } from './lib/codexSeam.js'

type Said = Pick<SpawnSyncReturns<string>, 'status' | 'stdout'>

/** What ps was asked, and what it says in place of the real one. */
const ps = vi.hoisted(() => ({
  asked: [] as { args: string[]; options: Record<string, unknown> }[],
  says: null as ((args: string[], real: () => Said) => Said) | null,
}))

// No test may read this Mac's list: other people's Codex is on it.
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>()
  const none = (): never => {
    throw new Error('nothing is started here but ps')
  }
  const spawnSync = (file: string, args: string[], options: Record<string, unknown>): Said => {
    if (file !== '/bin/ps') none()
    ps.asked.push({ args, options })
    const real = (): Said => {
      const pid = `${process.pid}`
      const own = args.flatMap((arg) => arg === '-A' ? ['-p', pid] : [arg])
      if (!own.includes('-p') || !own.every((arg) => ['-ww', '-E', '-p', pid, `${pid},${pid}`, '-o', 'pid=', 'ppid=', 'lstart=', 'stat=', 'comm=', 'ucomm=', 'args='].includes(arg))) none()
      return actual.spawnSync(file, own, { ...options, encoding: 'utf8' })
    }
    return ps.says ? ps.says(args, real) : real()
  }
  return { ...actual, spawn: none, spawnSync, exec: none, execSync: none, execFile: none, execFileSync: none, fork: none }
})

const title = process.title
beforeEach(() => {
  ps.asked = []
  ps.says = null
  // The pids here are made up: one may be a process of this Mac, so no signal may leave, even from code that is wrong.
  vi.spyOn(process, 'kill').mockImplementation(() => true)
})
afterEach(() => {
  const signals = vi.mocked(process.kill).mock.calls
  process.title = title
  vi.restoreAllMocks()
  vi.useRealTimers()
  expect(signals).toEqual([])
})

const START = 'Mon Nov 30 04:46:23 2026'
const LATER = 'Mon Nov 30 04:46:24 2026'

/** One process, launchd's child unless it is told otherwise. */
const proc = (pid: number, name: string, o: Partial<Proc> = {}): Proc => ({ pid, ppid: 1, start: START, name, command: name, ...o })

/** The app-server a person told the pass to ignore. */
const SERVER = proc(500, 'codex', { command: '/Applications/ChatGPT.app/Contents/Resources/codex app-server --x' })
const IGNORED: Ignored = { pid: 500, start: START, command: SERVER.command }

const refused = (exit: 2 | 6, message: unknown = expect.any(String)) => expect.objectContaining({ name: 'Refused', exit, message })

describe('blocking', () => {
  it.each(['codex', 'codex-code-mode-host', 'codex-exec-server', 'codex-linux', 'codex helper'])('blocks on %s', (name) => {
    const other = proc(7, name)
    expect(blocking([proc(6, 'zsh'), other, proc(8, 'node')], [])).toEqual([other])
  })

  it.each([
    ['node', 'node codex.js'],
    ['mycodex', 'mycodex exec'],
    ['zsh', 'zsh -c "codex exec"'],
    ['sandbox-exec', 'sandbox-exec -p x /opt/homebrew/bin/codex'],
    ['codesign', 'codesign -v /opt/homebrew/bin/codex'],
    ['', ''],
  ])('does not block on %s, whatever its command line says', (name, command) => {
    expect(blocking([proc(7, name, { command })], [])).toEqual([])
  })

  it('names each one, and none on a list with no Codex', () => {
    const two = [proc(7, 'codex'), proc(9, 'codex-exec-server')]
    expect(blocking([two[0]!, proc(8, 'zsh'), two[1]!], [])).toEqual(two)
    expect(blocking([], [])).toEqual([])
  })

  it('lets an ignored process by while its pid, start and command line are the same, and no other', () => {
    expect(blocking([proc(6, 'zsh'), SERVER], [IGNORED])).toEqual([])
    const second = { ...SERVER, pid: 501 }
    expect(blocking([SERVER, second], [IGNORED])).toEqual([second])
    expect(blocking([SERVER, second], [IGNORED, { ...IGNORED, pid: 501 }])).toEqual([])
  })

  it.each<[string, Partial<Proc>]>([
    ['start', { start: LATER }],
    ['command line', { command: `${SERVER.command} --y` }],
    ['command line, now unread', { command: '' }],
    ['name', { name: 'codex-exec-server' }],
    ["name, now no Codex's", { name: 'node' }],
    ['start, name and command line', proc(500, 'zsh', { start: LATER })],
  ])('blocks on an ignored pid with a changed %s', (_, change) => {
    const changed = { ...SERVER, ...change }
    expect(blocking([changed], [IGNORED])).toEqual([changed])
  })

  it('does not wait for an ignored process that has ended', () => {
    expect(blocking([proc(6, 'zsh')], [IGNORED])).toEqual([])
  })

  it('blocks on an ignored process with a child that is not ignored: it is in use', () => {
    expect(blocking([SERVER, proc(510, 'zsh', { ppid: 500 })], [IGNORED])).toEqual([SERVER])
    const host = proc(511, 'codex-code-mode-host', { ppid: 500 })
    expect(blocking([SERVER, host], [IGNORED])).toEqual([SERVER, host])
  })

  it('lets it by again with the child ignored too, or gone', () => {
    const child = { ...SERVER, pid: 501, ppid: 500 }
    const both = [IGNORED, { ...IGNORED, pid: 501 }]
    expect(blocking([SERVER, child], [IGNORED])).toEqual([SERVER, child])
    expect(blocking([SERVER, child], both)).toEqual([])
    expect(blocking([SERVER], both)).toEqual([])
  })

  it('blocks on both when an ignored child changed, and on the child alone when only it is in use', () => {
    const both = [IGNORED, { ...IGNORED, pid: 501 }]
    const child = { ...SERVER, pid: 501, ppid: 500 }
    const changed = { ...child, start: LATER }
    expect(blocking([SERVER, changed], both)).toEqual([SERVER, changed])
    expect(blocking([SERVER, child, proc(520, 'zsh', { ppid: 501 })], both)).toEqual([child])
  })
})

describe("blocking: the run's own processes", () => {
  const own = proc(100, 'codex')
  const host = proc(101, 'codex-code-mode-host', { ppid: 100 })
  /** One process under another, the first under `pid`. */
  const line = (pid: number, ...names: string[]): Proc[] => names.map((name, i) => proc(pid + 10 + i, name, { ppid: i ? pid + 9 + i : pid }))

  it.each([
    [['codex']],
    [['codex-code-mode-host']],
    [['zsh', 'codex']],
    [['zsh', 'sandbox-exec', 'zsh', 'codex']],
    [['zsh', 'codex-exec-server']],
    [['codex', 'zsh', 'codex']],
    [[...Array<string>(40).fill('sh'), 'codex']],
  ])('are those under it, whatever is between, and no other Codex: %j', (names) => {
    const list = [proc(1, 'launchd', { ppid: 0 }), own, ...line(100, ...names)]
    expect(blocking(list, [], own)).toEqual([])
    expect(blocking(list.toReversed(), [], own), 'in any order').toEqual([])
  })

  it('are other Codex when nothing says which run they are under', () => {
    expect(blocking([own, host], [])).toEqual([own, host])
    const [shell, codex] = line(100, 'zsh', 'codex')
    expect(blocking([own, shell!, codex!], [])).toEqual([own, codex])
  })

  it('are not those of another Codex, nor what the run is under', () => {
    const other = proc(200, 'codex')
    const [shell, theirs] = line(200, 'zsh', 'codex')
    expect(blocking([own, host, other, shell!, theirs!], [], own)).toEqual([other, theirs])
    const [above, run, beside] = [proc(50, 'codex'), { ...own, ppid: 50 }, proc(51, 'codex', { ppid: 50 })]
    expect(blocking([above, run, beside], [], run)).toEqual([above, beside])
  })

  it('are not one that launchd took, nor what is under one it took', () => {
    const [shell, codex] = line(100, 'zsh', 'codex')
    const launchd = proc(1, 'launchd', { ppid: 0 })
    expect(blocking([launchd, own, { ...codex!, ppid: 1 }], [], own).map(({ pid }) => pid)).toEqual([codex!.pid])
    expect(blocking([launchd, own, { ...shell!, ppid: 1 }, codex!], [], own)).toEqual([codex])
  })

  it('are not one with a parent that cannot be read', () => {
    const [shell, sandbox, codex] = line(100, 'zsh', 'sandbox-exec', 'codex')
    expect(blocking([own, shell!, sandbox!, codex!], [], own), 'the control').toEqual([])
    expect(blocking([own, shell!, codex!], [], own)).toEqual([codex])
    expect(blocking([own, sandbox!, codex!], [], own)).toEqual([codex])
    for (const ppid of [0, 999_999, NaN]) expect(blocking([own, { ...codex!, ppid }], [], own)).toHaveLength(1)
  })

  it('are not one in a loop of parents, which ends', () => {
    const loop = [proc(301, 'sh', { ppid: 303 }), proc(302, 'sh', { ppid: 301 }), proc(303, 'sh', { ppid: 302 })]
    const codex = [proc(304, 'codex', { ppid: 302 }), proc(305, 'codex', { ppid: 305 }), proc(306, 'codex', { ppid: 307 })]
    expect(blocking([own, ...loop, ...codex, proc(307, 'sh', { ppid: 306 })], [], own)).toEqual(codex)
  })

  it('are none when the pid is now another process, or is gone', () => {
    const [shell, codex] = line(100, 'zsh', 'codex')
    const now = { ...own, start: LATER }
    expect(blocking([now, shell!, codex!], [], own)).toEqual([now, codex])
    expect(blocking([shell!, codex!], [], own)).toEqual([codex])
  })

  it('may have a pid that was an ignored one, but for what is no codex*', () => {
    const [shell, codex] = line(100, 'zsh', 'codex')
    const pinned = ({ pid }: Proc): Ignored[] => [{ pid, start: LATER, command: 'codex app-server' }]
    expect(blocking([own, shell!, codex!], pinned(codex!), own)).toEqual([])
    expect(blocking([own, shell!, codex!], pinned(shell!), own)).toEqual([shell])
  })

  it('one left after its run blocks the next', () => {
    // launchd takes it when its Codex ends.
    const left = { ...host, ppid: 1 }
    expect(blocking([left], [], own)).toEqual([left])
    expect(blocking([left], [])).toEqual([left])
    expect(blocking([proc(100, 'codex', { start: LATER }), host], [], own)).toHaveLength(2)
    expect(blocking([host], [], own)).toEqual([host])
  })
})

describe('blocking: a Codex of another login', () => {
  // The homes given are the eval's and the account's ~/.codex, and the login is in a folder of its own: here folders of the
  // test's. A Codex that can refresh it is told by the folder its home is, or by the login being its auth.json.
  let root = ''
  let lines: string[] = []
  const at = (...names: string[]): string => join(root, ...names)
  const login = (): Login => ({
    homes: [at('eval-home'), at('account', '.codex')], auth: at('store', 'auth.json'), out: (line) => lines.push(line), told: new Set(),
  })
  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-others-')))
    lines = []
    for (const folder of ['eval-home', 'account/.codex', 'store', 'adapter-test-home-x/.codex', 'other-home']) mkdirSync(at(folder), { recursive: true })
    // The login, and another of a home that is passed by.
    for (const file of ['store/auth.json', 'other-home/auth.json']) writeFileSync(at(file), '{}\n')
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  /** A codex* as ps has it, and its home as its environment names it. */
  const codex = (pid: number, path: string, home: string | undefined, o: Partial<Proc> = {}): Proc =>
    proc(pid, basename(path), { path, command: `${path} app-server`, ...home === undefined ? {} : { home }, ...o })
  const passed = (p: Proc): string => `Codex passed by · pid ${p.pid} · ${p.path} · its home is ${p.home}`

  // pid 46310 stopped a climb pass at 12:41 UTC while other sessions ran the cli's specs: a stand-in for Codex that a spec
  // starts, in the system's temp folder, its CODEX_HOME a folder there too, or its HOME, which vitest.setup.ts makes one.
  it('passes by a stand-in that a spec started, its home a temp folder, and says so once of each', () => {
    const stub = codex(46310, at('engine-process-Q1', 'codex'), at('other-home'))
    const standIn = codex(46311, 'codex', at('adapter-test-home-x', '.codex'))
    const nowhere = codex(46312, at('engine-process-Q2', 'codex'), at('no-home', '.codex'))
    const l = login()
    for (let look = 0; look < 3; look++) expect(blocking([proc(6, 'zsh'), stub, standIn, nowhere], [], null, l)).toEqual([])
    expect(lines).toEqual([passed(stub), passed(standIn), passed(nowhere)])
    const again = { ...stub, start: LATER }
    expect(blocking([again], [], null, l)).toEqual([])
    expect(lines.at(-1), 'a pid that is now another process').toBe(passed(again))
  })

  it.each<[string, () => string | undefined]>([
    ["the eval's home", () => at('eval-home')],
    ["the account's ~/.codex", () => at('account', '.codex')],
    ['~/.codex by another path', () => `${at('account', '.codex', '..', '.codex')}/`],
    ['~/.codex through a link', () => {
      symlinkSync(at('account', '.codex'), at('to-codex'))
      return at('to-codex')
    }],
    ['not known: its environment is not read', () => undefined],
    ['relative to where it works', () => 'account/.codex'],
    // Each pass, probe and check has a home of its own, whose auth.json is the link to the login.
    ["another pass's, its auth.json the link to the login", () => {
      mkdirSync(at('another-pass'))
      symlinkSync(at('store', 'auth.json'), at('another-pass', 'auth.json'))
      return at('another-pass')
    }],
    // Where whether its auth.json is the login cannot be told, it is.
    ['a folder whose auth.json cannot be looked at', () => {
      mkdirSync(at('loop'))
      symlinkSync('auth.json', at('loop', 'auth.json'))
      return at('loop')
    }],
    ['a folder with an auth.json, where the login is not there', () => {
      rmSync(at('store', 'auth.json'))
      return at('other-home')
    }],
  ])('still blocks on one whose home is %s, in a temp folder or not', (_, home) => {
    const there = home()
    const both = [codex(70, at('engine-process-Q1', 'codex'), there), codex(71, '/opt/homebrew/bin/codex', there)]
    expect(blocking(both, [], null, login())).toEqual(both)
    expect(lines).toEqual([])
  })

  // The climb runs on the account's own login, --codex-auth ~/.codex/auth.json, which the Codex app, the daemon's usage read
  // and the person's own sessions share by the person's choice (#5468): a Codex whose home is the login's folder is one of them.
  it.each<[string, () => string]>([
    ['its path', () => at('store')],
    ['another path', () => `${at('store', '..', 'store')}/`],
    ['a link', () => {
      symlinkSync(at('store'), at('to-store'))
      return at('to-store')
    }],
  ])("passes by one whose home is the login's own folder, by %s, and says so once", (_, home) => {
    const there = home()
    const one = codex(70, '/opt/homebrew/bin/codex', there)
    const l = login()
    for (let look = 0; look < 3; look++) expect(blocking([one], [], null, l)).toEqual([])
    expect(lines).toEqual([`Codex passed by · pid 70 · /opt/homebrew/bin/codex · its home is the login's folder, ${there}`])
    // An ignored pid that is now another process blocks, whatever its home.
    const now = { ...SERVER, start: LATER, home: there }
    expect(blocking([now], [IGNORED], null, login())).toEqual([now])
  })

  it('blocks on ~/.codex where it is not there yet: Codex makes it', () => {
    rmSync(at('account', '.codex'), { recursive: true })
    const one = codex(70, '/opt/homebrew/bin/codex', at('account', '.codex'))
    expect(blocking([one], [], null, login())).toEqual([one])
  })

  it('keeps --codex-ignore-pid: the app-server under ~/.codex blocks unless it is ignored, and an ignored pid now another process blocks, whatever its home', () => {
    const server = { ...SERVER, path: '/Applications/ChatGPT.app/Contents/Resources/codex', home: at('account', '.codex') }
    expect(blocking([server], [], null, login())).toEqual([server])
    expect(blocking([server], [IGNORED], null, login())).toEqual([])
    const now = { ...server, start: LATER, home: at('other-home') }
    expect(blocking([now], [IGNORED], null, login())).toEqual([now])
    expect(lines).toEqual([])
  })

  it("keeps the run's own out, and Orca's as before", () => {
    const own = codex(100, '/opt/homebrew/bin/codex', at('eval-home'))
    const host = codex(101, '/opt/homebrew/bin/codex-code-mode-host', at('eval-home'), { ppid: 100 })
    const app = proc(50, 'Orca', { orca: true })
    const orcas = codex(51, '/Applications/Orca.app/x/codex', at('account', '.codex'), { ppid: 50 })
    expect(blocking([own, host, app, orcas], [], own, login())).toEqual([orcas])
    expect(ofOrca([own, host, app, orcas], orcas, [])).toBe(true)
  })

  it('reads its home from ps, and passes it by', () => {
    const path = at('engine-process-Q1', 'codex')
    answering({
      all: said(`46310     1 ${START}     ${path}\n${OWN}`),
      args: said(`46310 ${path} wait\n${OWN_ARGS}`),
      env: said(`46310 ${path} wait HOME=${at('adapter-test-home-x')} TMPDIR=${root}\n${OWN_ARGS}`),
    })
    const table = readTable()
    expect(table[0]).toMatchObject({ pid: 46310, name: 'codex', home: at('adapter-test-home-x', '.codex') })
    expect(blocking(table, [], null, login())).toEqual([])
  })

  it('a wait goes on at once beside one, and says so once', async () => {
    const stub = codex(46310, at('engine-process-Q1', 'codex'), at('other-home'))
    const clock = { now: () => 0, sleep: () => Promise.reject(new Error('it waited')) }
    await waitForOthers([], (line) => lines.push(line), login(), clock, { stub: null, table: () => [stub], waitMs: null })
    expect(lines).toEqual([passed(stub)])
  })
})

describe('ofOrca', () => {
  const app = proc(50, 'Orca', { orca: true })
  const codex = proc(51, 'codex', { ppid: 50 })
  /** Whether what has pid 51 is Orca's own on this list, in either order: the order of pids is the system's. */
  const isOrcas = (table: Proc[], ignored: Ignored[] = []): boolean[] =>
    [table, table.toReversed()].map((list) => ofOrca(list, list.find(({ pid }) => pid === 51)!, ignored))

  it.each(['codex', 'codex-code-mode-host', 'codex-exec-server'])("is a %s whose parent is Orca's app itself", (name) => {
    expect(isOrcas([proc(1, 'launchd', { ppid: 0 }), app, { ...codex, name }])).toEqual([true, true])
  })

  it.each<[string, Proc[]]>([
    ['one whose parent is a shell under it', [app, proc(60, 'zsh', { ppid: 50 }), { ...codex, ppid: 60 }]],
    ['one whose parent is another app named Orca', [proc(50, 'Orca'), codex]],
    ["one whose parent is another app named Orca, beside Orca's", [app, proc(60, 'Orca'), { ...codex, ppid: 60 }]],
    ["one whose parent's line is gone", [proc(1, 'launchd', { ppid: 0 }), codex]],
    ['one that launchd took', [proc(1, 'launchd', { ppid: 0 }), app, { ...codex, ppid: 1 }]],
    ["one that Orca's codex started", [app, proc(52, 'codex', { ppid: 50 }), { ...codex, ppid: 52 }]],
    ["one under a shell of Orca's codex", [app, proc(52, 'codex', { ppid: 50 }), proc(53, 'zsh', { ppid: 52 }), { ...codex, ppid: 53 }]],
    ["one that is the parent of Orca's app", [{ ...app, ppid: 51 }, { ...codex, ppid: 1 }]],
    ["one beside Orca's app", [{ ...app, ppid: 60 }, proc(60, 'zsh'), { ...codex, ppid: 60 }]],
    ['what is no codex*', [app, { ...codex, name: 'zsh' }]],
    ["one whose parent's pid is used again by another", [proc(50, 'zsh', { start: LATER }), codex]],
    ["one whose parent's pid is used again by Orca: it is younger than its child", [{ ...app, start: LATER }, codex]],
    ['one whose parent is younger, though its start sorts before', [{ ...app, start: 'Fri Dec  4 01:00:00 2026' }, codex]],
    ["one whose parent's pid is on the list twice", [app, proc(50, 'zsh'), codex]],
    ["one whose parent's start cannot be read", [{ ...app, start: '' }, codex]],
    ['one whose own start cannot be read', [app, { ...codex, start: '' }]],
  ])('is not %s', (_, table) => {
    expect(isOrcas(table)).toEqual([false, false])
  })

  it.each([START, 'Sun Nov 29 23:59:59 2026', 'Sat Dec  5 09:01:02 2025'])('is one whose parent is as old or older: %s', (start) => {
    expect(isOrcas([{ ...app, start }, codex])).toEqual([true, true])
  })

  it('compares starts in the zone ps gives them in', () => {
    const zone = process.env.TZ
    // Here 01:30 of this night is no time: a start read as one of this zone is taken for an hour later.
    process.env.TZ = 'Europe/London'
    try {
      const [older, younger] = ['Sun Mar 29 01:30:00 2026', 'Sun Mar 29 02:15:00 2026']
      expect(isOrcas([{ ...app, start: older }, { ...codex, start: younger }])).toEqual([true, true])
      expect(isOrcas([{ ...app, start: younger }, { ...codex, start: older }])).toEqual([false, false])
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('is none that the person named to be passed by: what stops for that one stops', () => {
    expect(isOrcas([app, codex], [IGNORED]), 'the control: another was named').toEqual([true, true])
    expect(isOrcas([app, codex, proc(54, 'zsh', { ppid: 51 })], [{ pid: 51, start: START, command: 'codex' }]), 'in use').toEqual([false, false])
    expect(isOrcas([app, codex], [{ pid: 51, start: LATER, command: 'codex' }]), 'now another').toEqual([false, false])
  })

  it('loosens nothing of blocking, with a run and without, nor of a wait', async () => {
    const run = proc(100, 'codex')
    expect(blocking([app, codex], [])).toEqual([codex])
    expect(blocking([app, codex, run], [], run)).toEqual([codex])
    const { done, lines } = wait(() => [app, codex])
    await expect(done).rejects.toThrow(refused(6, 'Codex still runs · pid 51: pass stopped'))
    expect(lines).toEqual(['waiting for Codex · pid 51 · up to 10 min'])
  })
})

describe('ofHarness', () => {
  const daemon = proc(60, 'harnessd-edge')
  const codex = proc(61, 'codex', { ppid: 60, command: 'codex app-server' })
  /** Whether what has pid 61 is Harness's own on this list, in either order: the order of pids is the system's. */
  const isHarness = (table: Proc[], ignored: Ignored[] = []): boolean[] =>
    [table, table.toReversed()].map((list) => ofHarness(list, list.find(({ pid }) => pid === 61)!, ignored))

  it.each(['codex', 'codex-code-mode-host', 'codex-exec-server'])("is a %s whose parent is Harness's own daemon", (name) => {
    expect(isHarness([proc(1, 'launchd', { ppid: 0 }), daemon, { ...codex, name }])).toEqual([true, true])
  })

  it.each<[string, Proc[]]>([
    ...['harnessd', 'harnessd-edgex', 'xharnessd-edge', 'Harnessd-edge', 'harnessd-edge '].map((name): [string, Proc[]] =>
      [`one whose parent is named ${JSON.stringify(name)}`, [{ ...daemon, name }, codex]]),
    ["one whose parent is the terminal app", [{ ...daemon, name: 'Orca', orca: true }, codex]],
    ['one whose parent is a shell under it', [daemon, proc(70, 'zsh', { ppid: 60 }), { ...codex, ppid: 70 }]],
    ["one whose parent's line is gone", [codex]],
    ['what is no codex*', [daemon, { ...codex, name: 'zsh' }]],
    ["one whose parent's pid is used again by the daemon: it is younger than its child", [{ ...daemon, start: LATER }, codex]],
    ["one whose parent's pid is on the list twice", [daemon, proc(60, 'zsh'), codex]],
    ["one whose parent's start cannot be read", [{ ...daemon, start: '' }, codex]],
  ])('is not %s', (_, table) => {
    expect(isHarness(table)).toEqual([false, false])
  })

  it('is none that the person named to be passed by: what stops for that one stops', () => {
    expect(isHarness([daemon, codex], [IGNORED]), 'the control: another was named').toEqual([true, true])
    expect(isHarness([daemon, codex], [{ pid: 61, start: LATER, command: codex.command }]), 'now another').toEqual([false, false])
  })

  it('loosens nothing of blocking, nor of a wait', async () => {
    expect(blocking([daemon, codex], [])).toEqual([codex])
    const { done, lines } = wait(() => [daemon, codex])
    await expect(done).rejects.toThrow(refused(6, 'Codex still runs · pid 61: pass stopped'))
    expect(lines).toEqual(['waiting for Codex · pid 61 · up to 10 min'])
  })
})

describe('isBrief', () => {
  /** A process as ps gives it: its path is argv[0] as it was started, a symlink's own, and its command line starts with it. */
  const ran = (path: string, args: string): Proc => proc(77, basename(path), { path, command: `${path} ${args}` })

  it.each([
    ['codex', '--version'], ['codex', '-V'], ['codex', '--help'], ['codex', '-h'], ['codex', '--version --help'],
    ['/opt/homebrew/bin/codex', '--version'],
    ['/usr/local/bin/codex-aarch64-apple-darwin', '--version'],
    ['/Applications/Some App.app/Contents/Resources/codex', '--version'],
  ])('is a codex that only prints its version or help: %s %s', (path, args) => {
    expect(isBrief(ran(path, args))).toBe(true)
  })

  it.each<[string, Proc]>([
    ['codex', proc(77, 'codex', { path: 'codex' })],
    ['codex --help exec', ran('codex', '--help exec')],
    ['codex exec --version', ran('codex', 'exec --version')],
    ['codex --version --yolo', ran('codex', '--version --yolo')],
    ['codex app-server', ran('codex', 'app-server')],
    ['codex --versions', ran('codex', '--versions')],
    // A path may hold spaces, so what follows another path is no flag of its own.
    ['codex exec run /opt/homebrew/bin/codex --version', ran('codex', 'exec run /opt/homebrew/bin/codex --version')],
    ['codex resume /x/codex -h', ran('codex', 'resume /x/codex -h')],
    ['codex exec -- /codex --version', ran('codex', 'exec -- /codex --version')],
    ['a codex whose arguments are unread', proc(77, 'codex', { path: 'codex', command: '' })],
    ['a codex whose path is not known', proc(77, 'codex', { command: 'codex --version' })],
    ['a codex whose command line does not start with its path', proc(77, 'codex', { path: '/opt/homebrew/bin/codex', command: 'codex --version' })],
    ['a node that runs codex --version', ran('/usr/local/bin/node', '/opt/homebrew/bin/codex --version')],
  ])('is not %s', (_, p) => {
    expect(isBrief(p)).toBe(false)
  })
})

describe('pinIgnored', () => {
  it('pins the pid, the start and the command line of each', () => {
    const second = { ...SERVER, pid: 501, start: LATER, command: 'codex app-server' }
    expect(pinIgnored([501, 500], [proc(6, 'zsh'), SERVER, second])).toEqual([
      { pid: 501, start: LATER, command: 'codex app-server' }, IGNORED,
    ])
    expect(pinIgnored([], [SERVER])).toEqual([])
  })

  it.each<[string, Proc[]]>([
    ['is gone', [proc(6, 'codex', { command: 'codex app-server' })]],
    ['is not named codex', [{ ...SERVER, name: 'codex-app-server' }]],
    ['is named for something else', [{ ...SERVER, name: 'node' }]],
    ['has no app-server in its command line', [{ ...SERVER, command: 'codex exec hi' }]],
    ['has app-server only inside another word', [{ ...SERVER, command: 'codex exec -C /tmp/app-server-2 hi' }]],
    ['has a command line that could not be read', [{ ...SERVER, command: '' }]],
  ])('refuses a pid that %s', (_, table) => {
    expect(() => pinIgnored([500], table)).toThrow(refused(2, 'pid 500 is no codex app-server'))
  })

  it('refuses them all for one', () => {
    expect(() => pinIgnored([500, 501], [SERVER])).toThrow(refused(2, 'pid 501 is no codex app-server'))
  })
})

/** What ps prints, column by column, with this process among them, as it always is. */
const OWN = `${String(process.pid).padStart(5)} ${String(process.ppid).padStart(5)} ${START}     node\n`
/** The command line of this process, which any whole answer of the second ps has too. */
const OWN_ARGS = `${String(process.pid).padStart(5)} node vitest\n`
const OTHERS = `  501     1 ${START}     /Applications/VMware Fusion.app/Contents/Library/vmware-vmx
  640   612 Sat Dec  5 09:01:02 2026     /Applications/ChatGPT.app/Contents/Resources/codex
12345   640 ${START}     /Volumes/My Tools/bin/codex-exec-server
`
const COMMANDS = `  640 /Applications/ChatGPT.app/Contents/Resources/codex app-server --a "b  c"
12345 /Volumes/My Tools/bin/codex-exec-server --listen x\n${OWN_ARGS}`
const said = (stdout: string, status: number | null = 0): Said => ({ stdout, status })
/** ps answering with these columns, then these command lines, and with no kernel's name. */
const listing = (first: Said, second: Said = said('', 1)) => {
  ps.says = (args) => args.includes('-A') ? first : args.includes('ucomm=') ? said('', 1) : second
}
/** ps answering each read of its own: the columns, the kernel's names, the command lines and the environments. */
const answering = (o: { all: Said; kernel?: Said; args?: Said; env?: Said }) => {
  ps.says = (args) => (args.includes('-A') ? o.all : args.includes('ucomm=') ? o.kernel : args.includes('-E') ? o.env : o.args) ?? said('', 1)
}

describe('readTable', () => {
  it('reads a path with spaces and a whole command line', () => {
    listing(said(OTHERS + OWN), said(COMMANDS))
    expect(readTable()).toEqual([
      { pid: 501, ppid: 1, start: START, name: 'vmware-vmx', command: '' },
      {
        pid: 640, ppid: 612, start: 'Sat Dec  5 09:01:02 2026', name: 'codex', path: '/Applications/ChatGPT.app/Contents/Resources/codex',
        command: '/Applications/ChatGPT.app/Contents/Resources/codex app-server --a "b  c"',
      },
      { pid: 12345, ppid: 640, start: START, name: 'codex-exec-server', path: '/Volumes/My Tools/bin/codex-exec-server', command: '/Volumes/My Tools/bin/codex-exec-server --listen x' },
      { pid: process.pid, ppid: process.ppid, start: START, name: 'node', command: '' },
    ])
  })

  it('reads what the real ps says of this process: its path with spaces, its parent, its start in UTC', () => {
    process.title = '/Applications/A B.app/Contents/MacOS/c d'
    const table = readTable()
    expect(table).toEqual([{ pid: process.pid, ppid: process.ppid, start: expect.any(String), name: 'c d', command: '' }])
    expect(Math.abs(Date.parse(`${table[0]!.start} UTC`) - performance.timeOrigin)).toBeLessThan(10_000)
  })

  it('reads the whole command line the real ps prints for a Codex', () => {
    process.title = '/Applications/A B.app/Contents/MacOS/c d --e f'
    // In the test's own line alone, this process is a Codex; no process has the name.
    ps.says = (args, real) => {
      const { status, stdout } = real()
      return { status, stdout: args.includes('-A') ? stdout.replace(/(:\d\d \d{4} +).*/, '$1/AB.app/codex') : stdout }
    }
    const [own] = readTable()
    expect(own).toMatchObject({ pid: process.pid, name: 'codex' })
    expect(own!.command.trimEnd()).toBe('/Applications/A B.app/Contents/MacOS/c d --e f')
    expect(own!.command).not.toContain(process.env.PATH)
  })

  it("reads the environment of a Codex alone: the columns it asks for, an environment of its own", () => {
    listing(said(OTHERS + OWN), said(COMMANDS))
    readTable()
    expect(ps.asked.map(({ args }) => args)).toEqual([
      ['-ww', '-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm='],
      // Its path holds a space, as a title does.
      ['-ww', '-p', `12345,${process.pid}`, '-o', 'pid=', '-o', 'ucomm='],
      // A command line, or an environment, may hold another program's secrets: only a Codex is asked for its own.
      ['-ww', '-p', `640,12345,${process.pid}`, '-o', 'pid=', '-o', 'args='],
      ['-ww', '-E', '-p', `640,12345,${process.pid}`, '-o', 'pid=', '-o', 'args='],
    ])
    for (const { args, options } of ps.asked) {
      expect(args.filter((arg, i) => /^-?[a-z]*e[a-z]*$/i.test(arg) && args[i - 1] !== '-o')).toEqual(args.includes('-E') ? ['-E'] : [])
      // A start must read the same in a later pass, in any zone or language; and nothing of the runner's reaches ps.
      expect(options).toMatchObject({ env: { LC_ALL: 'C', TZ: 'UTC' } })
      expect(Object.keys(options.env as object)).toHaveLength(2)
    }
  })

  it('bounds each ps, with room for a list past the 1 MiB Node takes', () => {
    listing(said(OTHERS + OWN), said(COMMANDS))
    readTable()
    expect(ps.asked).toHaveLength(4)
    for (const { options } of ps.asked) {
      expect(options.timeout).toBe(10_000)
      expect(options.maxBuffer).toBeGreaterThanOrEqual(16 << 20)
    }
  })

  it('asks for no command line when no Codex is there', () => {
    listing(said(OWN))
    readTable()
    expect(ps.asked).toHaveLength(1)
  })

  it('a pid that the second ps gives no whole answer for blocks when its name does, ignored or not', () => {
    const start = 'Sat Dec  5 09:01:02 2026'
    const command = '/Applications/ChatGPT.app/Contents/Resources/codex app-server --a "b  c"'
    listing(said(OTHERS.split('\n')[1] + '\n' + OWN), said(COMMANDS))
    expect(blocking(readTable(), [{ pid: 640, start, command }])).toEqual([])
    for (const second of [said(''), said('', 1), said(COMMANDS, null), said('640\nnot a line\n')]) {
      listing(said(OTHERS + OWN), second)
      expect(readTable().map((p) => p.command)).toEqual(['', '', '', ''])
      expect(blocking(readTable(), [{ pid: 640, start, command }]).map((p) => p.pid)).toEqual([640, 12345])
    }
  })

  it('leaves out a Codex that ended between the two reads, and blocks on one the second gives no whole answer for', () => {
    const first = said(`   60     1 ${START}     /opt/homebrew/bin/multica\n   77    60 ${START}     /opt/homebrew/bin/codex\n${OWN}`)
    // A whole answer has this process: one without pid 77, or with it ended, says it is gone.
    for (const second of [said(OWN_ARGS), said(`   77 <defunct>\n${OWN_ARGS}`)]) {
      listing(first, second)
      expect(readTable().map(({ pid }) => pid)).toEqual([60, process.pid])
    }
    for (const second of [said(OWN_ARGS, 1), said(''), said('   77 /opt/homebrew/bin/codex --version\n')]) {
      listing(first, second)
      expect(blocking(readTable(), []).map(({ pid }) => pid)).toEqual([77])
    }
  })

  it('a Codex whose arguments ps cannot read is named in brackets, and is still one', () => {
    listing(said(`  640     1 ${START}     (codex)\n  641     1 ${START}     (codex-code-mode-)\n  642     1 ${START}     (zsh)\n${OWN}`))
    expect(readTable().map((p) => p.name)).toEqual(['codex', 'codex-code-mode-', 'zsh', 'node'])
    expect(blocking(readTable(), []).map((p) => p.pid)).toEqual([640, 641])
  })

  it.each<[string, true | undefined]>([
    ['/Applications/Orca.app/Contents/MacOS/Orca', true],
    ['Orca', undefined],
    ['/Orca', undefined],
    ['(Orca)', undefined],
    ['(/Applications/Orca.app/Contents/MacOS/Orca)', undefined],
    ['/Applications/Orca.app/Contents/MacOS/Orca ', undefined],
    ['/Applications/Orca.app/Contents/MacOS/Orca --x', undefined],
    ['/Applications/Orca.app/Contents/MacOS/Orca2', undefined],
    ['/Applications/Orca.app/Contents/MacOS/Other', undefined],
    ['/Applications/Orca.app/Contents/MacOS/zsh', undefined],
    ['/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper', undefined],
    ['/Applications/Orca Beta.app/Contents/MacOS/Orca', undefined],
    ['/Applications/My/Applications/Orca.app/Contents/MacOS/Orca', undefined],
    ['/Users/person/Applications/Orca.app/Contents/MacOS/Orca', undefined],
    ['/Volumes/Orca/Orca.app/Contents/MacOS/Orca', undefined],
    ['/applications/orca.app/contents/macos/orca', undefined],
    ['', undefined],
    ['<defunct>', undefined],
  ])("takes the app at its one whole path for Orca's, and no other: %s", (comm, is) => {
    listing(said(`  700     1 ${START}     ${comm}\n  701   700 ${START}     /opt/x/codex\n${OWN}`), said(`  701 /opt/x/codex login\n${OWN_ARGS}`))
    const table = readTable()
    const codex = table.find(({ pid }) => pid === 701)!
    expect([table.find(({ pid }) => pid === 700)?.orca, codex.orca, ofOrca(table, codex, [])]).toEqual([is, undefined, is === true])
    // It is read from the one list, and what Orca was started with, or has for its environment, is asked for by nobody.
    expect(ps.asked.map(({ args }) => args)).toEqual([
      expect.arrayContaining(['-A']), ['-ww', '-p', `701,${process.pid}`, '-o', 'pid=', '-o', 'args='], ['-ww', '-E', '-p', `701,${process.pid}`, '-o', 'pid=', '-o', 'args='],
    ])
    expect(table.filter(({ command }) => command !== '')).toEqual([codex])
  })

  it("keeps Orca's name as any other's, and nothing of its path", () => {
    listing(said(`  700     1 ${START}     /Applications/Orca.app/Contents/MacOS/Orca\n${OWN}`))
    expect(readTable()[0]).toEqual({ pid: 700, ppid: 1, start: START, name: 'Orca', command: '', orca: true })
  })

  it('leaves out a process that has ended and waits for its parent: it runs nothing and no signal reaches it', () => {
    listing(said(`  640   500 ${START}     <defunct>\n${OWN}`))
    expect(readTable().map((p) => p.pid)).toEqual([process.pid])
  })

  it('keeps a process with no name: it may be a child of an ignored one', () => {
    listing(said(`  640   500 ${START}     \n${OWN}`))
    expect(readTable()[0]).toEqual({ pid: 640, ppid: 500, start: START, name: '', command: '' })
  })

  it.each<[string, Said]>([
    ['when ps fails', said(OTHERS + OWN, 1)],
    ['when ps is cut', said(OTHERS + OWN, null)],
    ['when ps does not start', { status: null, stdout: null as unknown as string }],
    ['that is empty', said('')],
    ['without this process', said(OTHERS)],
    ['with a line that cannot be read', said(`${OTHERS}  640 codex\n${OWN}`)],
    ['in another form', said(OWN.replace(START, '30/11/2026 04:46:23'))],
  ])('takes no list %s', (_, first) => {
    listing(first)
    expect(() => readTable()).toThrow(refused(6, 'the process list cannot be read'))
  })

  it("reads Multica's codex --version from ps as brief", () => {
    const row = (path: string, args: string): Proc => {
      listing(said(`   60     1 ${START}     /opt/homebrew/bin/multica\n   77    60 ${START}     ${path}\n${OWN}`), said(`   77 ${path} ${args}\n${OWN_ARGS}`))
      return readTable().find(({ pid }) => pid === 77)!
    }
    const multica = row('/opt/homebrew/bin/codex', '--version')
    expect(multica).toMatchObject({ ppid: 60, name: 'codex', path: '/opt/homebrew/bin/codex', command: '/opt/homebrew/bin/codex --version' })
    expect(isBrief(multica)).toBe(true)
    expect(isBrief(row('/Applications/Some App.app/Contents/Resources/codex', '--version'))).toBe(true)
    expect(isBrief(row('/opt/homebrew/bin/codex', 'exec --version'))).toBe(false)
  })

  it("takes a test's list in place of the Mac's, whole", () => {
    expect(readTable({ stub: null, table: () => [SERVER], waitMs: null })).toEqual([SERVER])
    expect(readTable({ stub: null, table: () => [], waitMs: null })).toEqual([])
    expect(ps.asked).toEqual([])
  })
})

describe('readTable: what is a Codex, and its home', () => {
  // pid 71336 stopped a climb pass as "another Codex": a node whose title npm made of its command line, which ends in a spec
  // whose name begins with codex. ps gives a title for the path, spaces and slashes and all.
  const TITLE = 'npm exec vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/audit.spec.ts '
    + 'evals/dial-skill/auditRun.spec.ts evals/dial-skill/climbRings.spec.ts evals/dial-skill/codex-scan.spec.ts'

  it('takes no process for a Codex by a title that ends in a codex* name: the kernel names it', () => {
    answering({ all: said(`71336 71300 ${START}     ${TITLE}\n${OWN}`), kernel: said(`71336 node            \n${process.pid} node\n`) })
    const table = readTable()
    expect(table[0]).toEqual({ pid: 71336, ppid: 71300, start: START, name: 'node', command: '' })
    expect(blocking(table, [])).toEqual([])
    // That is asked of it alone, and no command line or environment is.
    expect(ps.asked.map(({ args }) => args)).toEqual([expect.arrayContaining(['-A']), ['-ww', '-p', `71336,${process.pid}`, '-o', 'pid=', '-o', 'ucomm=']])
  })

  it('the real ps names this process node, though its title ends in a codex* name', () => {
    process.title = TITLE
    const [own] = readTable()
    expect(own).toMatchObject({ pid: process.pid, name: 'node', command: '' })
    expect(blocking([own!], [])).toEqual([])
  })

  it.each<[string, Said]>([
    ['the kernel names codex*', said(`  640 codex-aarch64-a\n${process.pid} node\n`)],
    ['the kernel name cannot be read', said('', 1)],
    ['the kernel name has no whole answer', said('  640 node\n')],
  ])('takes a Codex at a path with spaces where %s', (_, kernel) => {
    const path = '/Applications/Some App.app/Contents/Resources/codex'
    answering({ all: said(`  640     1 ${START}     ${path}\n${OWN}`), kernel, args: said(`  640 ${path} app-server\n${OWN_ARGS}`) })
    const table = readTable()
    expect(table[0]).toMatchObject({ name: 'codex', path, command: `${path} app-server` })
    expect(blocking(table, [])).toEqual([table[0]])
  })

  const CODEX = `  640     1 ${START}     /opt/x/codex\n  641     1 ${START}     /bin/zsh\n${OWN}`
  const COMMAND = '/opt/x/codex app-server'
  /** The home readTable gives the Codex at 640, with this environment, as ps -E prints it after its command line. */
  const homeOf = (env: Said): string | undefined => {
    answering({ all: said(CODEX), args: said(`  640 ${COMMAND}\n${OWN_ARGS}`), env })
    return readTable()[0]!.home
  }

  it.each<[string, string, string | undefined]>([
    ['its CODEX_HOME', 'HOME=/Users/a b CODEX_HOME=/tmp/c d TERM=x', '/tmp/c d'],
    ['its HOME, with no CODEX_HOME', 'TERM=x HOME=/var/folders/t/T/adapter-test-home-x', '/var/folders/t/T/adapter-test-home-x/.codex'],
    ['its HOME, with an empty CODEX_HOME', 'CODEX_HOME= HOME=/h', '/h/.codex'],
    ['none, with neither', 'TERM=x', undefined],
    ['none, with CODEX_HOME twice', 'CODEX_HOME=/a X=1 CODEX_HOME=/b', undefined],
    ['none, with HOME twice and no CODEX_HOME', 'HOME=/a LESS=-R HOME=/b', undefined],
    // A name may hold any character but =, as ps -E prints them: one is not taken into the value before it.
    ['its HOME, before a name with a dash', 'HOME=/h weird-name=x B=2', '/h/.codex'],
    ['its CODEX_HOME, before a function bash exported', 'CODEX_HOME=/c BASH_FUNC_f%%=() {  echo hi\\012} B=2', '/c'],
  ])('a Codex has %s for its home', (_, env, home) => {
    expect(homeOf(said(`  640 ${COMMAND} ${env}\n${OWN_ARGS}`))).toBe(home)
  })

  it.each<[string, Said]>([
    ['no environment after its command line', said(`  640 ${COMMAND}\n${OWN_ARGS}`)],
    ['another command line', said(`  640 /opt/x/codex exec CODEX_HOME=/tmp/c\n${OWN_ARGS}`)],
    ['no line', said(OWN_ARGS)],
    ['no whole answer', said(`  640 ${COMMAND} CODEX_HOME=/tmp/c\n`)],
    ['a failure', said(`  640 ${COMMAND} CODEX_HOME=/tmp/c\n${OWN_ARGS}`, 1)],
  ])('a Codex has no home where ps -E gives %s', (_, env) => {
    expect(homeOf(env)).toBeUndefined()
  })

  it('asks the environment of a Codex alone, and keeps nothing of it but the home', () => {
    expect(homeOf(said(`  640 ${COMMAND} CODEX_HOME=/tmp/c SECRET=x\n${OWN_ARGS}`))).toBe('/tmp/c')
    expect(ps.asked.map(({ args }) => args).at(-1)).toEqual(['-ww', '-E', '-p', `640,${process.pid}`, '-o', 'pid=', '-o', 'args='])
    expect(JSON.stringify(readTable())).not.toContain('SECRET')
  })

  it('a Codex whose environment the real ps does not print, as once a process titled itself, has no home and blocks', () => {
    process.title = 'codex app-server'
    ps.says = (args, real) => {
      const { status, stdout } = real()
      return { status, stdout: args.includes('-A') ? stdout.replace(/(:\d\d \d{4} +).*/, '$1/opt/x/codex') : stdout }
    }
    const [own] = readTable()
    expect(own).toMatchObject({ name: 'codex', command: expect.stringMatching(/^codex app-server/) })
    expect(own!.home).toBeUndefined()
    expect(ps.asked.map(({ args }) => args).at(-1)).toContain('-E')
    expect(blocking([own!], [], null, { homes: [], auth: null, out: () => {}, told: new Set() })).toEqual([own])
  })
})

describe('startedAt', () => {
  const own = `${process.pid} ${START}     S   \n`
  const answers = (stdout: string, status: number | null = 0): void => { ps.says = () => said(stdout, status) }

  it("is as readTable has it of this process: another pass compares the two", () => {
    expect(startedAt(process.pid)).toBe(readTable()[0]!.start)
  })

  it('asks once, of that pid and of this one, whose answer is on any list, and of no name and no command line', () => {
    answers(own)
    startedAt(77)
    expect(ps.asked.map(({ args }) => args)).toEqual([['-ww', '-p', `${process.pid},77`, '-o', 'pid=', '-o', 'lstart=', '-o', 'stat=']])
    expect(ps.asked[0]!.options).toMatchObject({ env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 10_000 })
  })

  it.each<[string, string, string | null]>([
    ['one that runs', `${own}   77 ${LATER}     Ss+ \n`, LATER],
    ['one that runs, listed first', `   77 ${LATER}     R\n${own}`, LATER],
    ['one nobody has', own, null],
    ['another that has its digits', `${own}  177 ${LATER}     S   \n`, null],
    ['one that has ended, and nobody asked how', `${own}   77 ${LATER}     Z   \n`, null],
  ])('%s', (_, stdout, start) => {
    answers(stdout)
    expect(startedAt(77)).toBe(start)
  })

  it.each<[string, string, (number | null)?]>([
    ['nothing', ''], ['nothing, with a failure', '', 1], ['nothing, as it was ended', '', null], ['that pid alone', `   77 ${LATER}     S   \n`],
    ['a line that is none', `${own}   77 ${LATER}\n`], ['a whole answer, and fails', own, 1],
  ])('throws where ps says %s: one that cannot be told has not ended', (_, stdout, status) => {
    answers(stdout, status)
    expect(() => startedAt(77)).toThrow(refused(6, 'the process list cannot be read'))
  })
})

describe('seam', () => {
  it('is empty in a process no test preloads', () => {
    expect(seam).toEqual({ stub: null, table: null, waitMs: null })
  })
})

/** A wait on a clock of the test's, which only a sleep moves, and what is listed so many ms after its start. */
function wait(listed: (ms: number) => Proc[], ignored: Ignored[] = [], waitMs: number | null = null) {
  const lines: string[] = []
  const looks: number[] = []
  let ms = 0
  const clock = {
    now: () => 5_000 + ms,
    sleep: async (more: number) => {
      // A wait that is wrong must fail here, as no timeout reaches a loop on this clock.
      if (!(more > 0) || ms > OTHERS_WAIT_MS) throw new Error(`a sleep of ${more} ms after ${ms} ms`)
      ms += more
    },
  }
  const table = () => {
    looks.push(ms)
    return listed(ms)
  }
  return { done: waitForOthers(ignored, (line) => lines.push(line), null, clock, { stub: null, table, waitMs }), lines, looks }
}

describe('waitForOthers', () => {
  const CODEX = proc(7, 'codex')

  it('goes on at once, and says nothing, when no other Codex runs', async () => {
    const { done, lines, looks } = wait(() => [proc(6, 'zsh'), SERVER], [IGNORED])
    await done
    expect(lines).toEqual([])
    expect(looks).toEqual([0])
  })

  it('waits, says so once a process, and goes on when it has ended', async () => {
    const { done, lines, looks } = wait((ms) => [
      ...(ms < 60_000 ? [CODEX] : []), ...(ms >= 30_000 && ms < 90_000 ? [proc(9, 'codex-exec-server')] : []),
    ])
    await done
    expect(lines).toEqual(['waiting for Codex · pid 7 · up to 10 min', 'waiting for Codex · pid 9 · up to 10 min'])
    expect(looks.at(-1)).toBeGreaterThanOrEqual(90_000)
    expect(looks.at(-1)).toBeLessThanOrEqual(95_000)
  })

  it('says it of each that runs at once, and again of a pid that is now another process', async () => {
    const { done, lines } = wait((ms) => ms < 20_000 ? [CODEX, proc(9, 'codex')] : ms < 40_000 ? [{ ...CODEX, start: LATER }] : [])
    await done
    expect(lines.map((line) => line.split(' · ')[1])).toEqual(['pid 7', 'pid 9', 'pid 7'])
  })

  it('looks again every few seconds, and no oftener', async () => {
    const { done, looks } = wait((ms) => ms < 60_000 ? [CODEX] : [])
    await done
    const gaps = looks.slice(1).map((look, i) => look - looks[i]!)
    expect(looks.at(-1)).toBeGreaterThanOrEqual(60_000)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1_000)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(5_000)
  })

  it('stops with exit 6 after 10 minutes, naming the pid', async () => {
    const { done, lines, looks } = wait(() => [proc(6, 'zsh'), CODEX])
    await expect(done).rejects.toThrow(refused(6, 'Codex still runs · pid 7: pass stopped'))
    expect(OTHERS_WAIT_MS).toBe(600_000)
    expect(looks.at(-1)).toBe(600_000)
    expect(lines).toEqual(['waiting for Codex · pid 7 · up to 10 min'])
  })

  it('counts the 10 minutes of the wait, not of each Codex', async () => {
    const { done, looks } = wait((ms) => [proc(1_000 + Math.floor(ms / 60_000), 'codex')])
    await expect(done).rejects.toThrow(refused(6))
    expect(looks.at(-1)).toBe(600_000)
  })

  it('goes on when it ends as the time is up', async () => {
    const { done, looks } = wait((ms) => ms < 600_000 ? [CODEX] : [])
    await done
    expect(looks.at(-1)).toBe(600_000)
  })

  it("waits as long as a test's preload says", async () => {
    const short = wait(() => [CODEX], [], 1_500)
    await expect(short.done).rejects.toThrow(refused(6))
    expect(short.looks.at(-1)).toBe(1_500)
    const none = wait(() => [CODEX], [], 0)
    await expect(none.done).rejects.toThrow(refused(6))
    expect(none.looks).toEqual([0])
    expect(none.lines).toHaveLength(1)
  })

  it('waits for an ignored process that is in use, and for one that changed', async () => {
    const used = wait((ms) => [SERVER, ...(ms < 10_000 ? [proc(510, 'zsh', { ppid: 500 })] : [])], [IGNORED])
    await used.done
    expect(used.lines).toEqual(['waiting for Codex · pid 500 · up to 10 min'])
    expect(used.looks.at(-1)).toBeGreaterThanOrEqual(10_000)
    const changed = wait(() => [{ ...SERVER, start: LATER }], [IGNORED])
    await expect(changed.done).rejects.toThrow(refused(6, 'Codex still runs · pid 500: pass stopped'))
  })

  it('reads an ignored process again at every look', async () => {
    // It is in use, then another process by its pid when that use ends.
    const { done } = wait((ms) => ms < 10_000 ? [SERVER, proc(510, 'zsh', { ppid: 500 })] : [{ ...SERVER, start: LATER }], [IGNORED])
    await expect(done).rejects.toThrow(refused(6))
  })

  it('a code-mode host left after a run blocks the next', async () => {
    const { done, lines } = wait(() => [proc(101, 'codex-code-mode-host')])
    await expect(done).rejects.toThrow(refused(6, 'Codex still runs · pid 101: pass stopped'))
    expect(lines).toEqual(['waiting for Codex · pid 101 · up to 10 min'])
  })

  it('stops when the list cannot be read', async () => {
    listing(said(''))
    await expect(waitForOthers([], () => {})).rejects.toThrow(refused(6, 'the process list cannot be read'))
  })

  it('sends no signal, waiting or stopping', async () => {
    await wait((ms) => ms < 30_000 ? [CODEX] : []).done
    await expect(wait(() => [CODEX]).done).rejects.toThrow()
    expect(() => pinIgnored([7], [CODEX])).toThrow()
    expect(commandPids([CODEX, proc(8, 'sleep', { ppid: 7 })], 7)).toEqual([8])
    expect(process.kill).not.toHaveBeenCalled()
  })

  it("by itself reads the Mac's list, on the real clock", async () => {
    vi.useFakeTimers()
    listing(said(OTHERS + OWN), said(COMMANDS))
    const lines: string[] = []
    const stopped = expect(waitForOthers([], (line) => lines.push(line))).rejects.toThrow(refused(6, 'Codex still runs · pid 640: pass stopped'))
    // A Mac's clock set forward ends no wait.
    vi.setSystemTime(Date.now() + 3_600_000)
    await vi.advanceTimersByTimeAsync(599_000)
    const looked = ps.asked.length
    expect(looked).toBeGreaterThan(2)
    await vi.advanceTimersByTimeAsync(1_000)
    await stopped
    expect(ps.asked.length).toBeGreaterThan(looked)
    expect(lines).toHaveLength(2)
  })
})

describe('commandPids', () => {
  const codex = proc(100, 'codex')
  const host = proc(101, 'codex-code-mode-host', { ppid: 100 })

  it('names the command of a direct call', () => {
    expect(commandPids([codex, proc(102, 'zsh', { ppid: 100 }), proc(103, 'sleep', { ppid: 102 })], 100)).toEqual([103])
  })

  it("names the command of code mode, a child of Codex and not of its host", () => {
    expect(commandPids([codex, host, proc(102, 'zsh', { ppid: 100 }), proc(103, 'sleep', { ppid: 102 })], 100)).toEqual([103])
    expect(commandPids([codex, host, proc(102, 'sleep', { ppid: 100 })], 100)).toEqual([102])
  })

  it('names one under the host too', () => {
    expect(commandPids([codex, host, proc(102, 'sleep', { ppid: 101 })], 100)).toEqual([102])
  })

  it('names each, deepest first, and none that has a child', () => {
    const table = [
      proc(108, 'tee', { ppid: 102 }), codex, host, proc(102, 'zsh', { ppid: 100 }), proc(103, 'npm', { ppid: 102 }),
      proc(104, 'node', { ppid: 103 }), proc(105, 'sleep', { ppid: 104 }), proc(106, 'cat', { ppid: 100 }), proc(107, 'sh', { ppid: 103 }),
    ]
    expect(commandPids(table, 100)).toEqual([105, 107, 108, 106])
  })

  it('never names a codex* process, nor the command that runs one', () => {
    expect(commandPids([codex, host], 100)).toEqual([])
    const inner = proc(103, 'codex', { ppid: 102 })
    const shell = proc(102, 'zsh', { ppid: 100 })
    expect(commandPids([codex, host, shell, inner], 100)).toEqual([])
    expect(commandPids([codex, shell, inner, proc(104, 'codex-code-mode-host', { ppid: 103 }), proc(105, 'sleep', { ppid: 103 })], 100)).toEqual([105])
  })

  it('names nothing of another Codex, and nothing of one that is gone', () => {
    const table = [codex, proc(102, 'sleep', { ppid: 100 }), proc(200, 'codex'), proc(202, 'sleep', { ppid: 200 }), proc(6, 'zsh')]
    expect(commandPids(table, 100)).toEqual([102])
    expect(commandPids(table, 300)).toEqual([])
  })

  /** A list that ends a walk which does not end: no timeout reaches one. */
  const bounded = (table: Proc[]): Proc[] => {
    let looks = 0
    return Object.assign([...table], {
      filter: (keep: (p: Proc) => boolean): Proc[] => {
        if (++looks > 300) throw new Error('the walk does not end')
        return table.filter(keep)
      },
    })
  }

  // Only a pid that is on the list twice puts a loop under the Codex that does not hold it.
  it.each<[string, Proc[], number[]]>([
    ['a loop that holds the Codex', [
      { ...codex, ppid: 103 }, proc(102, 'zsh', { ppid: 100 }), proc(103, 'npm', { ppid: 102 }),
      proc(104, 'sleep', { ppid: 103 }), proc(105, 'cat', { ppid: 102 }), proc(106, 'tee', { ppid: 100 }),
    ], [104, 105, 106]],
    ['a loop below it', [
      codex, proc(102, 'zsh', { ppid: 100 }), proc(103, 'npm', { ppid: 102 }), proc(102, 'node', { ppid: 103, start: LATER }),
      proc(104, 'sleep', { ppid: 103 }), proc(105, 'cat', { ppid: 102 }), proc(106, 'tee', { ppid: 100 }),
    ], [104, 105, 106]],
    ['a Codex that is its own parent', [
      { ...codex, ppid: 100 }, proc(102, 'zsh', { ppid: 100 }), proc(103, 'sleep', { ppid: 102 }), proc(106, 'tee', { ppid: 100 }),
    ], [103, 106]],
    ['a process below it that is its own parent', [
      codex, proc(102, 'zsh', { ppid: 100 }), proc(102, 'node', { ppid: 102, start: LATER }),
      proc(103, 'sleep', { ppid: 102 }), proc(106, 'tee', { ppid: 100 }),
    ], [103, 106]],
  ])('ends on %s, and names each command once', (_, table, pids) => {
    expect(commandPids(bounded(table), 100)).toEqual(pids)
  })
})
