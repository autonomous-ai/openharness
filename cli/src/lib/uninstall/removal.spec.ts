import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { freshMarker } from '../startIfDown.js'
import { systemRoot } from '../windows/powershell.js'
import { WAIT_TRIES, checkRemovable, finalRemovalDeps, finalRemovalScript, inlineFs, listEntries, removalPlan, removeInline, removeNow, scheduleFinalRemoval, type FinalRemovalDeps, type InlineFs, type PlanInput, type RemovalPlan, type RootEntry } from './removal.js'
import { UNINSTALL_MARKER } from './marker.js'

const d = (name: string): RootEntry => ({ name, dir: true })
const f = (name: string): RootEntry => ({ name, dir: false })
const mac = { platform: 'darwin' as const, root: '/u/.harness', cliDir: '/u/.harness/cli', dataDir: '/u/.harness/cli/data' }
const entries = [d('auth'), d('bin'), d('cli'), f('computer-id'), d('desktop-app-v2'), d('dsh'), d('runtime'), d('pty'), d('tui')]
const cliEntries = [f('cli.js'), f('notify.mjs'), f('package.json'), d('data')]

/** Whether this account can make a file symlink: on Windows a standard user without Developer Mode cannot. */
function canLinkFiles(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'removal-probe-'))
  try { writeFileSync(join(dir, 'f'), ''); symlinkSync(join(dir, 'f'), join(dir, 'l'), 'file'); return true } catch { return false } finally { rmSync(dir, { recursive: true, force: true }) }
}
const fileLinks = canLinkFiles()

describe('removalPlan', () => {
  it('takes the whole root but the desktop app\'s own state', () => {
    const plan = removalPlan({ ...mac, entries, cliEntries, keepData: false })
    expect(plan.remove.map((t) => t.path)).toEqual(['auth', 'bin', 'cli', 'computer-id', 'dsh', 'runtime', 'pty', 'tui'].map((n) => `/u/.harness/${n}`))
    expect(plan.kept).toEqual(['desktop-app-v2'])
    expect(plan.removeRoot).toBe(false)
    expect(removalPlan({ ...mac, entries: entries.filter((e) => e.name !== 'desktop-app-v2'), cliEntries, keepData: false }).removeRoot).toBe(true)
  })

  it('with --keep-data takes the program only', () => {
    const plan = removalPlan({ ...mac, entries, cliEntries, keepData: true })
    expect(plan.remove).toEqual([
      { path: '/u/.harness/bin', dir: true }, { path: '/u/.harness/runtime', dir: true }, { path: '/u/.harness/pty', dir: true },
      { path: '/u/.harness/cli/cli.js', dir: false }, { path: '/u/.harness/cli/notify.mjs', dir: false }, { path: '/u/.harness/cli/package.json', dir: false },
    ])
    expect(plan.kept).toEqual(['auth', 'computer-id', 'desktop-app-v2', 'dsh', 'tui', 'cli/data'])
    expect(plan.removeRoot).toBe(false)
  })

  it('uses Windows paths for a Windows root, version folders and pointers included', () => {
    const plan = removalPlan({
      platform: 'win32', root: 'C:\\Users\\u\\.harness', cliDir: 'C:\\Users\\u\\.harness\\cli', dataDir: 'C:\\Users\\u\\.harness\\cli\\data',
      entries: [d('bin'), d('cli'), d('runtime')], cliEntries: [d('0.5.1'), d('0.5.2'), f('current'), f('notify.mjs'), d('data')], keepData: true,
    })
    expect(plan.remove.map((t) => t.path)).toEqual([
      'C:\\Users\\u\\.harness\\bin', 'C:\\Users\\u\\.harness\\runtime', 'C:\\Users\\u\\.harness\\cli\\0.5.1',
      'C:\\Users\\u\\.harness\\cli\\0.5.2', 'C:\\Users\\u\\.harness\\cli\\current', 'C:\\Users\\u\\.harness\\cli\\notify.mjs',
    ])
    expect(plan.kept).toEqual(['cli\\data'])
  })

  // The uninstall's own marker goes after everything else (removeNow, finalRemovalScript), whatever --keep-data keeps.
  it('leaves the uninstall marker out of what it removes and of what it keeps', () => {
    for (const keepData of [false, true]) {
      const plan = removalPlan({ ...mac, entries: [...entries.filter((e) => e.name !== 'desktop-app-v2'), f(UNINSTALL_MARKER)], cliEntries, keepData })
      expect(plan.remove.map((t) => t.path)).not.toContain(`/u/.harness/${UNINSTALL_MARKER}`)
      expect(plan.kept).not.toContain(UNINSTALL_MARKER)
      expect(plan.removeRoot).toBe(!keepData)
    }
  })

  it('leaves a CLI folder that is not the product root\'s (ADAPTER_CLI_DIR set elsewhere)', () => {
    const plan = removalPlan({ ...mac, cliDir: '/opt/harness-cli', entries: [d('bin'), d('auth')], cliEntries, keepData: true })
    expect(plan.remove.map((t) => t.path)).toEqual(['/u/.harness/bin'])
  })
})

describe('removalPlan refuses a root that is not a .harness folder of its own', () => {
  const plan = (root: string, platform: NodeJS.Platform = 'darwin', home?: string) =>
    () => removalPlan({ platform, root, home, cliDir: `${root}/cli`, dataDir: `${root}/cli/data`, entries: [d('bin')], cliEntries: [], keepData: false })

  it('an empty root', () => {
    expect(plan('')).toThrow(/Harness will not remove/)
    expect(plan('   ')).toThrow(/Harness will not remove/)
    expect(plan('', 'win32')).toThrow(/Harness will not remove/)
  })

  it('a drive root, a share root or the file system root', () => {
    expect(plan('/')).toThrow(/Harness will not remove/)
    expect(plan('C:\\', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('C:', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('\\\\server\\share\\', 'win32')).toThrow(/Harness will not remove/)
  })

  it('the person\'s home, and a root their home is inside', () => {
    expect(plan('/u/.harness', 'darwin', '/u/.harness')).toThrow(/home/)
    expect(plan('/u/.harness', 'darwin', '/u/.harness/me')).toThrow(/home/)
    expect(plan('C:\\Users\\.harness', 'win32', 'c:\\users\\.HARNESS')).toThrow(/home/)
    expect(plan('C:\\Users\\.harness', 'win32', 'C:\\Users\\.harness\\u')).toThrow(/home/)
    expect(plan('/u/.harness', 'darwin', '/u')).not.toThrow()
  })

  it('a path with .. in it, even one that would end inside a .harness', () => {
    expect(plan('/u/x/../.harness')).toThrow(/Harness will not remove/)
    expect(plan('/u/.harness/..')).toThrow(/Harness will not remove/)
    expect(plan('C:\\Users\\u\\..\\.harness', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('C:\\Users\\u\\...\\.harness', 'win32')).toThrow(/Harness will not remove/)
  })

  it('a folder not named .harness', () => {
    expect(plan('/u/harness')).toThrow(/\.harness/)
    expect(plan('/u/.harness-old')).toThrow(/\.harness/)
    expect(plan('/u/.harness/cli')).toThrow(/\.harness/)
    expect(plan('C:\\Users\\u', 'win32')).toThrow(/\.harness/)
    expect(plan('C:\\Users\\u\\.harness.', 'win32')).toThrow(/\.harness/)
  })

  it('a relative path, a drive-relative one, a device path, and one with a quote or a line break', () => {
    expect(plan('.harness')).toThrow(/Harness will not remove/)
    expect(plan('u/.harness')).toThrow(/Harness will not remove/)
    expect(plan('\\Users\\u\\.harness', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('C:Users\\u\\.harness', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('\\\\?\\C:\\Users\\u\\.harness', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('\\\\.\\C:\\Users\\u\\.harness', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('C:\\Users\\a"b\\.harness', 'win32')).toThrow(/Harness will not remove/)
    expect(plan('/u\n/.harness')).toThrow(/Harness will not remove/)
  })

  it('takes a Windows .harness of any case, and a trailing separator', () => {
    expect(plan('C:\\Users\\u\\.Harness', 'win32')).not.toThrow()
    expect(plan('C:\\Users\\u\\.harness\\', 'win32')).not.toThrow()
    expect(plan('/u/.harness/')).not.toThrow()
  })

  it('an entry whose name would reach outside the root', () => {
    const base = { ...mac, cliEntries: [], keepData: false }
    for (const name of ['', '.', '..', 'a/b', '../x']) expect(() => removalPlan({ ...base, entries: [d(name)] }), name).toThrow(/Harness will not remove/)
    const win = { platform: 'win32' as const, root: 'C:\\U\\.harness', cliDir: 'C:\\U\\.harness\\cli', dataDir: 'C:\\U\\.harness\\cli\\data', cliEntries: [], keepData: false }
    for (const name of ['a\\b', 'bin.', 'bin ', 'x:stream', '...', 'a"b']) expect(() => removalPlan({ ...win, entries: [d(name)] }), name).toThrow(/Harness will not remove/)
    expect(() => removalPlan({ ...mac, keepData: true, entries: [d('cli')], cliEntries: [f('../../etc')] })).toThrow(/Harness will not remove/)
  })

  it('names only paths strictly inside the root', () => {
    const p = removalPlan({ ...mac, entries, cliEntries, keepData: false })
    for (const t of p.remove) expect(t.path.startsWith('/u/.harness/')).toBe(true)
  })
})

// On Linux Harness keeps its files in two XDG folders, each named harness (config/harnessHome.ts xdgRoots): a removal
// takes those two as the rule resolves them, and still refuses any other folder not named .harness.
describe('removalPlan on Linux\'s two roots', () => {
  const DATA = '/h/.local/share/harness'
  const STATE = '/h/.local/state/harness'
  afterEach(() => { vi.unstubAllEnvs() })
  const plan = (root: string, platform: NodeJS.Platform = 'linux') =>
    () => removalPlan({ platform, root, home: '/h', cliDir: `${DATA}/cli`, dataDir: `${DATA}/cli/data`, entries: [d('bin')], cliEntries: [], keepData: false })

  it('on Linux a root is one of the two XDG roots, exactly', () => {
    for (const root of [DATA, STATE, `${STATE}/`]) expect(plan(root), root).not.toThrow()
    for (const root of ['/h/.local/share', '/h/.local/share/harness2', `${DATA}/cli`, '/tmp/harness', '/h/harness', '/h/.local/harness']) {
      expect(plan(root), root).toThrow(`Harness will not remove "${root}": it is not a folder named .harness, ${DATA} or ${STATE}.`)
    }
    // XDG_DATA_HOME names where the data root is: its harness is the root, never that folder nor its parent, nor the default.
    vi.stubEnv('XDG_DATA_HOME', '/d/share')
    expect(plan('/d/share/harness')).not.toThrow()
    for (const root of ['/d/share', '/d', DATA]) expect(plan(root), root).toThrow(/Harness will not remove/)
    vi.stubEnv('XDG_STATE_HOME', '/s')
    expect(plan('/s/harness')).not.toThrow()
    expect(plan(STATE)).toThrow(/Harness will not remove/)
    // A variable that is not a full path is ignored, as the rule ignores it.
    vi.stubEnv('XDG_DATA_HOME', 'share')
    expect(plan(DATA)).not.toThrow()
    // Off Linux no rule runs: a folder named harness is refused, as before.
    expect(plan(DATA, 'darwin')).toThrow(`Harness will not remove "${DATA}": it is not a folder named .harness.`)
  })

  it('a root named .harness passes as before, on every platform', () => {
    for (const platform of ['linux', 'darwin'] as const) expect(plan('/h/.harness', platform), platform).not.toThrow()
    vi.stubEnv('XDG_DATA_HOME', '/d/share')
    expect(plan('/h/.harness')).not.toThrow()
    expect(() => removalPlan({
      platform: 'win32', root: 'C:\\Users\\h\\.harness', home: 'C:\\Users\\h', cliDir: 'C:\\Users\\h\\.harness\\cli',
      dataDir: 'C:\\Users\\h\\.harness\\cli\\data', entries: [d('bin')], cliEntries: [], keepData: false,
    })).not.toThrow()
  })

  it('the program is found per root', () => {
    const at = (root: string, entries: RootEntry[], keepData: boolean) => removalPlan({
      platform: 'linux', root, home: '/h', cliDir: `${DATA}/cli`, dataDir: `${DATA}/cli/data`, entries, cliEntries, keepData,
    })
    // What the table gives each root, and in each a name of the other root's program, which is not this root's.
    const dataEntries = [d('auth'), d('bin'), d('cli'), f('computer-id'), d('dsh'), d('runtime')]
    const stateEntries = [d('bin'), d('logs'), d('pty'), d('runtime'), f(UNINSTALL_MARKER)]
    // --keep-data: the data root's data stays, and both roots' program goes.
    const data = at(DATA, dataEntries, true)
    expect(data.remove.map((t) => t.path)).toEqual([`${DATA}/bin`, `${DATA}/cli/cli.js`, `${DATA}/cli/notify.mjs`, `${DATA}/cli/package.json`])
    expect(data.kept).toEqual(['auth', 'computer-id', 'dsh', 'runtime', 'cli/data'])
    const state = at(STATE, stateEntries, true)
    expect(state.remove.map((t) => t.path)).toEqual([`${STATE}/pty`, `${STATE}/runtime`])
    expect(state.kept).toEqual(['bin', 'logs'])
    // The uninstall marker is the state root's, and removeNow's to take last, whatever --keep-data keeps.
    for (const keepData of [false, true]) {
      const marked = at(STATE, stateEntries, keepData)
      expect(marked.remove.map((t) => t.path)).not.toContain(`${STATE}/${UNINSTALL_MARKER}`)
      expect(marked.kept).not.toContain(UNINSTALL_MARKER)
    }
    // Without --keep-data each root goes whole.
    expect(at(DATA, dataEntries, false)).toMatchObject({ kept: [], removeRoot: true })
    expect(at(STATE, stateEntries, false)).toMatchObject({ kept: [], removeRoot: true })
  })
})

describe('removalPlan with --keep-data keeps the person\'s data', () => {
  it('keeps cli\\data of any case on Windows', () => {
    const plan = removalPlan({
      platform: 'win32', root: 'C:\\Users\\u\\.harness', cliDir: 'C:\\Users\\U\\.HARNESS\\cli', dataDir: 'c:\\users\\u\\.harness\\CLI\\Data',
      entries: [d('auth'), d('bin'), d('cli')], cliEntries: [d('0.5.1'), d('data')], keepData: true,
    })
    expect(plan.remove.map((t) => t.path)).toEqual(['C:\\Users\\u\\.harness\\bin', 'C:\\Users\\U\\.HARNESS\\cli\\0.5.1'])
    expect(plan.kept).toEqual(['auth', 'cli\\data'])
  })

  it('keeps an entry the data folder is inside, and everything when the data is the CLI folder itself', () => {
    const nested = removalPlan({ ...mac, dataDir: '/u/.harness/cli/data/v2', entries: [d('bin'), d('cli')], cliEntries: [d('data'), f('cli.js')], keepData: true })
    expect(nested.remove.map((t) => t.path)).toEqual(['/u/.harness/bin', '/u/.harness/cli/cli.js'])
    expect(nested.kept).toEqual(['cli/data'])
    const inBin = removalPlan({ ...mac, dataDir: '/u/.harness/bin/data', entries: [d('bin'), d('runtime')], cliEntries: [], keepData: true })
    expect(inBin.remove.map((t) => t.path)).toEqual(['/u/.harness/runtime'])
    const whole = removalPlan({ ...mac, dataDir: '/u/.harness/cli', entries: [d('bin'), d('cli')], cliEntries: [f('cli.js'), d('sessions')], keepData: true })
    expect(whole.remove.map((t) => t.path)).toEqual(['/u/.harness/bin'])
  })
})

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const home = () => { const dir = mkdtempSync(join(tmpdir(), 'removal-')); dirs.push(dir); return dir }
const planOf = (root: string, keepData = false, extra: Partial<PlanInput> = {}) => removalPlan({
  platform: process.platform, root, cliDir: join(root, 'cli'), dataDir: join(root, 'cli', 'data'), entries: listEntries(root), cliEntries: listEntries(join(root, 'cli')), keepData, ...extra,
})

describe('removeNow', () => {
  it('checkRemovable refuses before anything goes what removeNow and the last step would refuse at the end', () => {
    const base = home()
    const root = join(base, '.harness')
    mkdirSync(join(root, 'cli'), { recursive: true })
    const plan = planOf(root)
    expect(checkRemovable(plan)).toBe(root)
    // The last step's temp folder inside the root: the script would remove itself and its log.
    expect(() => checkRemovable(plan, { tempDir: join(root, 'tmp') })).toThrow(`Harness will not remove "${root}": the temp folder ${join(root, 'tmp')} is inside it.`)
    expect(checkRemovable(plan, { tempDir: join(base, 'tmp') })).toBe(root)
    // A root that is a link: a junction on Windows, which any user can make.
    const elsewhere = join(base, 'elsewhere')
    mkdirSync(elsewhere)
    const linked = join(home(), '.harness')
    symlinkSync(elsewhere, linked, 'junction')
    expect(() => checkRemovable({ root: linked, remove: [], kept: [], removeRoot: true })).toThrow(`Harness will not remove "${linked}": it is a link to another folder.`)
    expect(() => checkRemovable({ ...plan, remove: [{ path: join(base, 'x'), dir: true }] })).toThrow(/is not inside/)
    expect(existsSync(elsewhere) && existsSync(join(root, 'cli'))).toBe(true)
  })

  it('removes the uninstall marker after the plan, then the root; with --keep-data the marker still goes', () => {
    for (const keepData of [false, true]) {
      const root = join(home(), '.harness')
      mkdirSync(join(root, 'cli', 'data'), { recursive: true })
      writeFileSync(join(root, 'cli', 'cli.js'), '')
      writeFileSync(join(root, UNINSTALL_MARKER), '1\n')
      expect(removeNow(planOf(root, keepData))).toEqual([])
      expect(existsSync(join(root, UNINSTALL_MARKER))).toBe(false)
      expect(existsSync(root)).toBe(keepData)
    }
  })

  it('removes the plan and the root, and says what is left', () => {
    const root = join(home(), '.harness')
    mkdirSync(join(root, 'cli', 'data'), { recursive: true })
    writeFileSync(join(root, 'cli', 'cli.js'), '')
    writeFileSync(join(root, 'computer-id'), 'x')
    const plan = removalPlan({ platform: process.platform, root, cliDir: join(root, 'cli'), dataDir: join(root, 'cli', 'data'), entries: listEntries(root), cliEntries: listEntries(join(root, 'cli')), keepData: false })
    expect(removeNow(plan)).toEqual([])
    expect(existsSync(root)).toBe(false)
  })

  // The managed grid installs its bin folder read-only (0555, ~/.harness/runtime/grid-<v>-<platform>/bin): on macOS
  // `harness uninstall` then said "could not remove ~/.harness/runtime" and left the root (task B5.14, 2026-10-18).
  // A folder of the plan that will not let go of its entries is made writable, its links never followed, and removed.
  it.runIf(process.platform !== 'win32')('removes a read-only folder in the plan, as the managed grid installs it', () => {
    const base = home()
    const root = join(base, '.harness')
    const bin = join(root, 'runtime', 'grid-0.3.59-darwin-arm64', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'grid'), 'g')
    const outside = join(base, 'outside')
    mkdirSync(outside)
    chmodSync(outside, 0o555)
    symlinkSync(outside, join(bin, 'outside-link'))
    chmodSync(join(bin, 'grid'), 0o555)
    chmodSync(bin, 0o555)
    try {
      expect(removeNow(planOf(root))).toEqual([])
      expect(existsSync(root)).toBe(false)
      // The link's far side is not the root's: its mode is left as it was.
      expect(statSync(outside).mode & 0o777).toBe(0o555)
    } finally {
      chmodSync(outside, 0o755)
      if (existsSync(bin)) chmodSync(bin, 0o755)
    }
  })

  // A folder its owner cannot read (0o000, or 0o300: writable but not listable) must not end the retry for the rest:
  // each folder is opened up before it is listed, and one that still fails leaves only itself (B5.14 review).
  it.runIf(process.platform !== 'win32')('removes folders whose owner cannot list them, 0o000 and 0o300', () => {
    const root = join(home(), '.harness')
    const runtime = join(root, 'runtime')
    for (const [name, mode] of [['none', 0o000], ['write-only', 0o300]] as const) {
      const dir = join(runtime, 'grid', name, 'inner')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'f'), 'x')
      chmodSync(join(runtime, 'grid', name), mode)
    }
    chmodSync(join(runtime, 'grid'), 0o555)
    try {
      expect(removeNow(planOf(root))).toEqual([])
      expect(existsSync(root)).toBe(false)
    } finally {
      if (existsSync(root)) for (const dir of [join(runtime, 'grid'), join(runtime, 'grid', 'none'), join(runtime, 'grid', 'write-only')]) { try { chmodSync(dir, 0o755) } catch { /* gone */ } }
    }
  })

  it('with --keep-data leaves cli/data and the rest of the person\'s data', () => {
    const root = join(home(), '.harness')
    mkdirSync(join(root, 'cli', 'data', 'sessions'), { recursive: true })
    mkdirSync(join(root, 'bin'), { recursive: true })
    mkdirSync(join(root, 'auth'), { recursive: true })
    writeFileSync(join(root, 'cli', 'data', 'sessions', 's.json'), 's')
    writeFileSync(join(root, 'auth', 'session.json'), 'a')
    writeFileSync(join(root, 'cli', 'cli.js'), '')
    writeFileSync(join(root, 'bin', 'harness'), '')
    expect(removeNow(planOf(root, true))).toEqual([])
    expect(readFileSync(join(root, 'cli', 'data', 'sessions', 's.json'), 'utf8')).toBe('s')
    expect(readFileSync(join(root, 'auth', 'session.json'), 'utf8')).toBe('a')
    expect(existsSync(join(root, 'bin'))).toBe(false)
    expect(existsSync(join(root, 'cli', 'cli.js'))).toBe(false)
  })

  it('removes a link, never what it points to, at the root and deeper', () => {
    const base = home()
    const outside = join(base, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'k')
    const root = join(base, '.harness')
    mkdirSync(join(root, 'cli'), { recursive: true })
    symlinkSync(outside, join(root, 'linked'), 'junction')
    symlinkSync(outside, join(root, 'cli', 'linked'), 'junction')
    const plan = planOf(root)
    expect(plan.remove.find((t) => t.path === join(root, 'linked'))).toEqual({ path: join(root, 'linked'), dir: false, link: true })
    expect(removeNow(plan)).toEqual([])
    expect(existsSync(root)).toBe(false)
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('k')
  })

  // Skipped where this account cannot make a file symlink (Windows, a standard user without Developer Mode).
  it.skipIf(!fileLinks)('removes a file link, never the file it points to', () => {
    const base = home()
    writeFileSync(join(base, 'keep.txt'), 'k')
    const root = join(base, '.harness')
    mkdirSync(root)
    symlinkSync(join(base, 'keep.txt'), join(root, 'keep-link'), 'file')
    expect(removeNow(planOf(root))).toEqual([])
    expect(existsSync(root)).toBe(false)
    expect(readFileSync(join(base, 'keep.txt'), 'utf8')).toBe('k')
  })

  it('refuses a root that is itself a link, and touches nothing behind it', () => {
    const base = home()
    const real = join(base, 'real', '.harness')
    mkdirSync(join(real, 'bin'), { recursive: true })
    writeFileSync(join(real, 'bin', 'harness'), 'h')
    const root = join(base, '.harness')
    symlinkSync(real, root, 'junction')
    expect(() => removeNow(planOf(root))).toThrow(/link/)
    expect(readFileSync(join(real, 'bin', 'harness'), 'utf8')).toBe('h')
  })

  it('refuses a plan, however made, that names a path outside its root', () => {
    const base = home()
    const root = join(base, '.harness')
    mkdirSync(root)
    writeFileSync(join(base, 'precious'), 'p')
    const bad: RemovalPlan[] = [
      { root, remove: [{ path: join(base, 'precious'), dir: false }], kept: [], removeRoot: false },
      { root, remove: [{ path: `${root}/../precious`, dir: false }], kept: [], removeRoot: false },
      { root, remove: [{ path: root, dir: true }], kept: [], removeRoot: false },
      { root: base, remove: [{ path: join(base, 'precious'), dir: false }], kept: [], removeRoot: true },
    ]
    for (const plan of bad) expect(() => removeNow(plan)).toThrow(/Harness will not remove/)
    expect(readFileSync(join(base, 'precious'), 'utf8')).toBe('p')
  })

  it('removes the root only when it is empty, never with what the plan did not name', () => {
    const root = join(home(), '.harness')
    mkdirSync(join(root, 'bin'), { recursive: true })
    const plan = planOf(root)
    writeFileSync(join(root, 'arrived-later'), 'x')
    expect(removeNow(plan)).toEqual([root])
    expect(readFileSync(join(root, 'arrived-later'), 'utf8')).toBe('x')
  })
})

// Windows, in the command itself and before the last step: what is still there afterwards reaches the summary. Every
// case runs over a throwaway tree, with the pass's own disk calls changed one at a time, and never waits for real.
describe('removeInline', () => {
  const waits: number[] = []
  afterEach(() => { waits.length = 0 })
  /** The real disk with [changed] in place of its own calls. */
  const disk = (changed: Partial<InlineFs> = {}): InlineFs => ({ ...inlineFs, wait: (ms) => { waits.push(ms) }, ...changed })
  const failure = (code: string) => Object.assign(new Error(code), { code })
  const put = (path: string, text = 'x') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text) }
  /** What an installed Harness looks like on Windows, its uninstall under way. */
  const installed = () => {
    const base = home()
    const root = join(base, '.harness')
    for (const file of [
      ['auth', 'session.json'], ['bin', 'harness.exe'], ['cli', '0.7.3', 'cli.js'], ['cli', 'bin', 'harness-dsh.mjs'], ['cli', 'current'],
      ['cli', 'data', 'hook-credential'], ['cli', 'data', 'hook-token'], ['cli', 'data', 'sessions', 's.json'], ['computer-id'],
      ['pty', 'hn.json'], ['runtime', 'node-v24', 'node.exe'], [UNINSTALL_MARKER],
    ]) put(join(root, ...file))
    return { base, root, token: join(root, 'cli', 'data', 'hook-token') }
  }
  /** Every file and empty folder under [dir], by its path in it. */
  const tree = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const inner = entry.isDirectory() ? tree(join(dir, entry.name)) : []
    return inner.length ? inner.map((path) => `${entry.name}/${path}`) : [entry.name]
  }).sort()
  /** What the inline pass leaves to the last step. */
  const LAST_STEP = ['bin/harness.exe', 'runtime/node-v24/node.exe', UNINSTALL_MARKER]
  /** [dir] moved away, and a link to [target] in its place. */
  const becomesLink = (dir: string, target: string) => { renameSync(dir, `${dir}-moved`); symlinkSync(target, dir, 'junction') }

  it('removes the plan but the root\'s own bin and runtime, and never the marker nor the root', () => {
    const { root } = installed()
    expect(removeInline(planOf(root), { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(waits).toEqual([])
  })

  it('never takes the marker, even from a plan that names it', () => {
    const { root } = installed()
    const plan = planOf(root)
    plan.remove.push({ path: join(root, UNINSTALL_MARKER), dir: false })
    expect(removeInline(plan, { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
  })

  it('with --keep-data leaves cli/data, auth and the rest of the person\'s data', () => {
    const { root } = installed()
    expect(removeInline(planOf(root, true), { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual([
      'auth/session.json', 'bin/harness.exe', 'cli/data/hook-credential', 'cli/data/hook-token', 'cli/data/sessions/s.json', 'computer-id',
      'runtime/node-v24/node.exe', UNINSTALL_MARKER,
    ])
  })

  it('leaves what the plan keeps, and what came into the root since', () => {
    const { root } = installed()
    put(join(root, 'desktop-app-v2', 'state.json'))
    const plan = planOf(root)
    put(join(root, 'arrived-later'))
    expect(removeInline(plan, { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual(['arrived-later', 'bin/harness.exe', 'desktop-app-v2/state.json', 'runtime/node-v24/node.exe', UNINSTALL_MARKER])
  })

  // On Windows a name is the same in any case: a Bin is the bin harness.exe runs from.
  it('leaves bin, runtime and the marker of any case on Windows, and takes a cli\\bin', () => {
    const root = 'C:\\Users\\u\\.harness'
    const files = new Set(['Bin\\harness.exe', 'RUNTIME\\node.exe', 'Uninstalling', 'cli\\bin\\x.mjs', 'auth\\session.json'].map((file) => win32.join(root, file)))
    const left = removeInline(
      { root, remove: ['Bin', 'RUNTIME', 'Uninstalling', 'cli', 'AUTH'].map((name) => ({ path: win32.join(root, name), dir: true })), kept: [], removeRoot: true },
      {
        platform: 'win32', home: 'C:\\Users\\u',
        fs: {
          // A disk in memory: a folder is there while a file is in it.
          list: (dir) => {
            const under = [...files].filter((file) => file.startsWith(`${dir}\\`)).map((file) => file.slice(dir.length + 1).split('\\'))
            if (!under.length) throw failure('ENOENT')
            return [...new Map(under.map(([name, ...rest]) => [name, { name, dir: rest.length > 0 }])).values()]
          },
          unlink: (path) => { files.delete(path) },
          rmdir: () => {}, isLink: () => false, wait: (ms) => { waits.push(ms) },
        },
      },
    )
    expect(left).toEqual([])
    expect([...files]).toEqual([`${root}\\Bin\\harness.exe`, `${root}\\RUNTIME\\node.exe`, `${root}\\Uninstalling`])
  })

  // Seen on 0.6.87 (hook-token) and 0.7.3 (computer-id): the delete answers, and the name stays listed.
  it('names a file whose delete returned and whose name stays listed, its siblings gone', () => {
    const { root, token } = installed()
    const left = removeInline(planOf(root), { fs: disk({ unlink: (path) => { if (path !== token) inlineFs.unlink(path) } }) })
    expect(left).toEqual([{ path: token, code: null }])
    expect(tree(root)).toEqual(['bin/harness.exe', 'cli/data/hook-token', 'runtime/node-v24/node.exe', UNINSTALL_MARKER])
    // 11 tries, so about 5 s in all, however many files there are.
    expect(waits).toEqual(Array(10).fill(500))
  })

  // Windows refuses every open of a name it is still deleting, so the tries after the first throw EPERM.
  it('a delete that returned once is still being deleted, whatever the later tries answer', () => {
    const { root, token } = installed()
    let asked = 0
    const left = removeInline(planOf(root), { fs: disk({ unlink: (path) => { if (path !== token) inlineFs.unlink(path); else if (++asked > 1) throw failure('EPERM') } }) })
    expect(left).toEqual([{ path: token, code: null }])
    expect(asked).toBe(11)
  })

  it('names a file whose delete threw every time, with its code', () => {
    const { root, token } = installed()
    const left = removeInline(planOf(root), { fs: disk({ unlink: (path) => { if (path === token) throw failure('EPERM'); inlineFs.unlink(path) } }) })
    expect(left).toEqual([{ path: token, code: 'EPERM' }])
    expect(tree(root)).toEqual(['bin/harness.exe', 'cli/data/hook-token', 'runtime/node-v24/node.exe', UNINSTALL_MARKER])
    expect(waits).toEqual(Array(10).fill(500))
  })

  it('tries a held file again, and stops once nothing is left', () => {
    const { root, token } = installed()
    let held = 2
    const left = removeInline(planOf(root), { fs: disk({ unlink: (path) => { if (path === token && held-- > 0) throw failure('EBUSY'); inlineFs.unlink(path) } }) })
    expect(left).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(waits).toEqual([500, 500])
  })

  it('names each of several files by its own path', () => {
    const { root, token } = installed()
    const id = join(root, 'computer-id')
    const left = removeInline(planOf(root), {
      fs: disk({ unlink: (path) => { if (path === token) throw failure('EBUSY'); if (path !== id) inlineFs.unlink(path) } }),
    })
    expect(left).toHaveLength(2)
    expect(left).toContainEqual({ path: token, code: 'EBUSY' })
    expect(left).toContainEqual({ path: id, code: null })
  })

  // The folder's listing decides: a delete that says ENOENT of a name still listed has removed nothing.
  it('a name still listed is never read as gone, whatever its delete said', () => {
    const { root, token } = installed()
    const left = removeInline(planOf(root), { fs: disk({ unlink: (path) => { if (path === token) throw failure('ENOENT'); inlineFs.unlink(path) } }) })
    expect(left).toEqual([{ path: token, code: 'ENOENT' }])
  })

  it('names a folder it cannot list, with the code, and takes nothing in it', () => {
    const { root } = installed()
    const data = join(root, 'cli', 'data')
    const left = removeInline(planOf(root), { fs: disk({ list: (dir) => { if (dir === data) throw failure('EPERM'); return inlineFs.list(dir) } }) })
    expect(left).toEqual([{ path: data, code: 'EPERM' }])
    expect(tree(data)).toEqual(['hook-credential', 'hook-token', 'sessions/s.json'])
    expect(readdirSync(join(root, 'cli'))).toEqual(['data'])
  })

  it('names a folder that cannot be listed again after its deletes', () => {
    const { root } = installed()
    const data = join(root, 'cli', 'data')
    let listed = 0
    const left = removeInline(planOf(root), { fs: disk({ list: (dir) => { if (dir === data && ++listed % 2 === 0) throw failure('EACCES'); return inlineFs.list(dir) } }) })
    expect(left).toEqual([{ path: data, code: 'EACCES' }])
  })

  it('nothing is left of what is already gone', () => {
    const { root } = installed()
    expect(removeInline(planOf(root), { fs: disk({ list: () => { throw failure('ENOENT') } }) })).toEqual([])
    // Another program's delete of the same file, between the listing and this one's.
    const raced = disk({ unlink: (path) => { inlineFs.unlink(path); throw failure('ENOENT') }, rmdir: (path) => { inlineFs.rmdir(path); throw failure('ENOENT') } })
    expect(removeInline(planOf(root), { fs: raced })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    const plan = planOf(root)
    rmSync(root, { recursive: true })
    expect(removeInline(plan, { fs: disk() })).toEqual([])
    expect(waits).toEqual([])
  })

  it('names a folder only when nothing in it is: one that would not go, and one Windows still lists', () => {
    const { root } = installed()
    const sessions = join(root, 'cli', 'data', 'sessions')
    const auth = join(root, 'auth')
    const left = removeInline(planOf(root), {
      fs: disk({ rmdir: (path) => { if (path === sessions) throw failure('ENOTEMPTY'); if (path !== auth) inlineFs.rmdir(path) } }),
    })
    expect(left).toHaveLength(2)
    expect(left).toContainEqual({ path: sessions, code: 'ENOTEMPTY' })
    expect(left).toContainEqual({ path: auth, code: null })
  })

  it('a folder whose delete returned once is still being deleted when it cannot be listed any more', () => {
    const { root } = installed()
    const auth = join(root, 'auth')
    let accepted = false
    const left = removeInline(planOf(root), {
      fs: disk({
        rmdir: (path) => { if (path === auth) accepted = true; else inlineFs.rmdir(path) },
        list: (dir) => { if (dir === auth && accepted) throw failure('EPERM'); return inlineFs.list(dir) },
      }),
    })
    expect(left).toEqual([{ path: auth, code: null }])
  })

  it('takes at its next try what came into a folder of the plan meanwhile', () => {
    const { root, token } = installed()
    let late = true
    const left = removeInline(planOf(root), {
      fs: disk({ unlink: (path) => { inlineFs.unlink(path); if (path === token && late) { late = false; put(join(root, 'cli', 'data', 'late')) } } }),
    })
    expect(late).toBe(false)
    expect(left).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
  })

  it('removes a folder link as a link, at the root and deeper, and never what it points to', () => {
    const { base, root } = installed()
    const outside = join(base, 'outside')
    put(join(outside, 'deep', 'keep.txt'), 'k')
    symlinkSync(outside, join(root, 'linked'), 'junction')
    symlinkSync(outside, join(root, 'cli', 'data', 'linked'), 'junction')
    expect(removeInline(planOf(root), { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(tree(outside)).toEqual(['deep/keep.txt'])
  })

  // A listing that marks a junction as both: it is a link first.
  it('never enters what the listing calls a link and a folder', () => {
    const { base, root } = installed()
    const outside = join(base, 'outside')
    put(join(outside, 'keep.txt'), 'k')
    symlinkSync(outside, join(root, 'cli', 'linked'), 'junction')
    const both = disk({ list: (dir) => inlineFs.list(dir).map((entry) => (entry.link ? { ...entry, dir: true } : entry)) })
    expect(removeInline(planOf(root), { fs: both })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(tree(outside)).toEqual(['keep.txt'])
  })

  it('never enters a link the listing calls a folder: it stays, ELOOP', () => {
    const { base, root } = installed()
    const outside = join(base, 'outside')
    put(join(outside, 'keep.txt'), 'k')
    const linked = join(root, 'cli', 'linked')
    symlinkSync(outside, linked, 'junction')
    const misread = disk({ list: (dir) => inlineFs.list(dir).map((entry) => (entry.link ? { name: entry.name, dir: true } : entry)) })
    expect(removeInline(planOf(root), { fs: misread })).toEqual([{ path: linked, code: 'ELOOP' }])
    expect(tree(outside)).toEqual(['keep.txt'])
  })

  // Skipped where this account cannot make a file symlink (Windows, a standard user without Developer Mode).
  it.skipIf(!fileLinks)('removes a file link, a dangling one too, never the file it points to', () => {
    const { base, root } = installed()
    put(join(base, 'keep.txt'), 'k')
    symlinkSync(join(base, 'keep.txt'), join(root, 'cli', 'data', 'linked'), 'file')
    symlinkSync(join(base, 'nothing-here'), join(root, 'dangling'), 'file')
    expect(removeInline(planOf(root), { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(readFileSync(join(base, 'keep.txt'), 'utf8')).toBe('k')
  })

  it('a folder turned into a link between two tries is not entered', () => {
    const { base, root, token } = installed()
    const outside = join(base, 'outside')
    put(join(outside, 'hook-token'), 'k')
    let held = true
    const left = removeInline(planOf(root), {
      fs: disk({
        unlink: (path) => { if (path === token && held) throw failure('EBUSY'); inlineFs.unlink(path) },
        wait: () => { if (held) becomesLink(dirname(token), outside); held = false },
      }),
    })
    expect(held).toBe(false)
    // The link itself is in a folder the plan takes, and goes as any link does.
    expect(left).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(readFileSync(join(outside, 'hook-token'), 'utf8')).toBe('k')
  })

  it('a folder on the way to a target turned into a link between two tries is left, ELOOP', () => {
    const { base, root } = installed()
    const current = join(root, 'cli', 'current')
    const outside = join(base, 'outside')
    put(join(outside, 'current'), 'k')
    let held = true
    const entered: string[] = []
    const left = removeInline(planOf(root, true), {
      fs: disk({
        unlink: (path) => { if (path === current && held) throw failure('EBUSY'); inlineFs.unlink(path) },
        list: (dir) => { if (!held) entered.push(dir); return inlineFs.list(dir) },
        wait: () => { if (held) becomesLink(join(root, 'cli'), outside); held = false },
      }),
    })
    expect(left).toEqual([{ path: join(root, 'cli'), code: 'ELOOP' }])
    expect(entered).not.toContain(join(root, 'cli'))
    expect(readFileSync(join(outside, 'current'), 'utf8')).toBe('k')
  })

  // Its listing at the last try is the far side's: what it does not list is not gone.
  it('a folder turned into a link under the last try is left, ELOOP, never read as empty', () => {
    const { base, root } = installed()
    const current = join(root, 'cli', 'current')
    const outside = join(base, 'outside')
    put(join(outside, 'keep.txt'), 'k')
    let asked = 0
    const left = removeInline(planOf(root, true), {
      fs: disk({
        unlink: (path) => {
          if (path !== current) return inlineFs.unlink(path)
          if (++asked === 11) becomesLink(join(root, 'cli'), outside)
          throw failure('EBUSY')
        },
      }),
    })
    expect(left).toEqual([{ path: join(root, 'cli'), code: 'ELOOP' }])
    expect(tree(outside)).toEqual(['keep.txt'])
  })

  it.each([false, true])('a root turned into a link between two tries is left, ELOOP, and nothing behind it is touched (--keep-data: %s)', (keepData) => {
    const { root } = installed()
    const current = join(root, 'cli', 'current')
    const other = installed().root
    const before = tree(other)
    let held = true
    const left = removeInline(planOf(root, keepData), {
      fs: disk({
        unlink: (path) => { if (path === current && held) throw failure('EBUSY'); inlineFs.unlink(path) },
        wait: () => { if (held) becomesLink(root, other); held = false },
      }),
    })
    // With --keep-data the plan takes some of the root and some of its cli.
    expect(left).toEqual([root, ...(keepData ? [join(root, 'cli')] : [])].map((path) => ({ path, code: 'ELOOP' })))
    expect(tree(other)).toEqual(before)
    expect(existsSync(join(`${root}-moved`, 'cli', 'current'))).toBe(true)
  })

  it.each([['its own files', 'data'], ['a folder in it', 'sessions']])('a folder turned into a link while the pass is in %s takes nothing of its far side', (_, under) => {
    const { base, root } = installed()
    const data = join(root, 'cli', 'data')
    const outside = join(base, 'outside')
    for (const file of ['hook-credential', 'hook-token']) put(join(outside, file), 'k')
    mkdirSync(join(outside, 'sessions'))
    let swapped = false
    removeInline(planOf(root), {
      fs: disk({
        // After the first file deleted in that folder, whichever it is.
        unlink: (path) => {
          inlineFs.unlink(path)
          if (!swapped && dirname(path) === (under === 'data' ? data : join(data, under))) { swapped = true; becomesLink(data, outside) }
        },
      }),
    })
    expect(swapped).toBe(true)
    expect(tree(outside)).toEqual(['hook-credential', 'hook-token', 'sessions'])
  })

  it('an empty folder is not removed through a link that came on the way to it', () => {
    const { base, root } = installed()
    const data = join(root, 'cli', 'data')
    const sessions = join(data, 'sessions')
    const outside = join(base, 'outside')
    mkdirSync(join(outside, 'sessions'), { recursive: true })
    // The folder's second listing, which finds it empty, is the last thing before its own removal.
    let listed = 0
    removeInline(planOf(root), {
      fs: disk({
        list: (dir) => {
          const entries = inlineFs.list(dir)
          if (dir === sessions && ++listed === 2) becomesLink(data, outside)
          return entries
        },
      }),
    })
    expect(listed).toBe(2)
    expect(tree(outside)).toEqual(['sessions'])
  })

  // A name Windows would read as another path: what it names could be outside the folder.
  it('leaves a name that could reach outside its folder, and calls nothing on it', () => {
    const { base, root } = installed()
    put(join(base, 'precious'), 'p')
    const cli = join(root, 'cli')
    const touched: string[] = []
    const left = removeInline(planOf(root), {
      fs: disk({
        list: (dir) => [...inlineFs.list(dir), ...(dir === cli ? [f('..'), d('.'), f('../../precious')] : [])],
        unlink: (path) => { touched.push(path); inlineFs.unlink(path) },
        rmdir: (path) => { touched.push(path); inlineFs.rmdir(path) },
      }),
    })
    expect(left.map((each) => each.code)).toEqual(['EINVAL', 'EINVAL', 'EINVAL'])
    expect(touched.filter((path) => path.includes('..') || /[\\/]\.$/.test(path) || path === cli)).toEqual([])
    expect(readFileSync(join(base, 'precious'), 'utf8')).toBe('p')
    expect(tree(cli)).toEqual([])
  })

  it('refuses a plan, however made, that names a path outside its root, and removes nothing', () => {
    const { base, root } = installed()
    put(join(base, 'precious'), 'p')
    const before = tree(base)
    const good = planOf(root)
    const bad: RemovalPlan[] = [
      { ...good, remove: [...good.remove, { path: join(base, 'precious'), dir: false }] },
      { ...good, remove: [...good.remove, { path: `${root}/cli/../../precious`, dir: false }] },
      { ...good, remove: [...good.remove, { path: root, dir: true }] },
      { ...good, root: base },
    ]
    for (const plan of bad) expect(() => removeInline(plan, { fs: disk() })).toThrow(/Harness will not remove/)
    expect(() => removeInline(good, { fs: disk(), home: root })).toThrow(/home/)
    expect(tree(base)).toEqual(before)
  })

  it('refuses a root that is itself a link, and touches nothing behind it', () => {
    const { root } = installed()
    const before = tree(root)
    const linked = join(home(), '.harness')
    symlinkSync(root, linked, 'junction')
    expect(() => removeInline(planOf(linked), { fs: disk() })).toThrow(/it is a link to another folder/)
    expect(tree(root)).toEqual(before)
  })

  it('run again, reports only what is still listed, then nothing once it is free', () => {
    const { root, token } = installed()
    const held = disk({ unlink: (path) => { if (path !== token) inlineFs.unlink(path) } })
    expect(removeInline(planOf(root), { fs: held })).toEqual([{ path: token, code: null }])
    expect(removeInline(planOf(root), { fs: held })).toEqual([{ path: token, code: null }])
    waits.length = 0
    expect(removeInline(planOf(root), { fs: disk() })).toEqual([])
    expect(tree(root)).toEqual(LAST_STEP)
    expect(removeInline(planOf(root), { fs: disk() })).toEqual([])
    expect(waits).toEqual([])
  })
})

describe('finalRemovalScript', () => {
  const plan = {
    root: 'C:\\Users\\u 100%\\.harness', removeRoot: true, kept: [],
    remove: [{ path: 'C:\\Users\\u 100%\\.harness\\bin', dir: true }, { path: 'C:\\Users\\u 100%\\.harness\\cli\\current', dir: false }],
  }
  const script = finalRemovalScript({ pid: 4321, plan, log: 'C:\\T\\harness-uninstall-4321.log', systemRoot: 'C:\\Windows' })

  it('waits for this process, then removes each path and the root, with every % doubled', () => {
    const lines = script.split('\r\n')
    expect(lines[0]).toBe('@echo off')
    expect(lines).toContain('"C:\\Windows\\System32\\tasklist.exe" /FI "PID eq 4321" /NH 2>nul | "C:\\Windows\\System32\\find.exe" " 4321 " >nul')
    expect(lines).toContain('rmdir /s /q "C:\\Users\\u 100%%\\.harness\\bin" 2>nul')
    // A file (or a link) is never given to del as a folder: del on a junction empties the folder it points to.
    expect(lines).toContain('rmdir "C:\\Users\\u 100%%\\.harness\\cli\\current" 2>nul')
    expect(lines).toContain('if not exist "C:\\Users\\u 100%%\\.harness\\cli\\current\\*" del /f /q "C:\\Users\\u 100%%\\.harness\\cli\\current" 2>nul')
    // The root goes only when empty: never with something the plan did not name.
    expect(lines).toContain('rmdir "C:\\Users\\u 100%%\\.harness" 2>nul')
    expect(lines.filter((line) => line.startsWith('rmdir /s'))).toEqual(['rmdir /s /q "C:\\Users\\u 100%%\\.harness\\bin" 2>nul'])
    expect(lines.indexOf(':remove')).toBeGreaterThan(lines.indexOf(':wait'))
  })

  // The desktop app does not start the daemon while the marker is there: it goes once every other path is gone or has
  // been tried for the last time, and before the root, which it would otherwise keep from being empty.
  it('removes the uninstall marker after every other path, retries included, then the root', () => {
    const lines = script.split('\r\n')
    const marker = `if not exist "C:\\Users\\u 100%%\\.harness\\${UNINSTALL_MARKER}\\*" del /f /q "C:\\Users\\u 100%%\\.harness\\${UNINSTALL_MARKER}" 2>nul`
    const at = lines.indexOf(marker)
    expect(at).toBeGreaterThan(lines.lastIndexOf('goto again'))
    expect(at).toBeGreaterThan(lines.indexOf('rmdir /s /q "C:\\Users\\u 100%%\\.harness\\bin" 2>nul'))
    expect(at).toBeLessThan(lines.indexOf('rmdir "C:\\Users\\u 100%%\\.harness" 2>nul'))
    // Once in the script: before it, a busy path is retried with the marker still there.
    expect(lines.filter((line) => line === marker)).toHaveLength(1)
    expect(lines.filter((line) => line === 'rmdir "C:\\Users\\u 100%%\\.harness" 2>nul')).toHaveLength(1)
    const kept = finalRemovalScript({ pid: 4321, plan: { ...plan, removeRoot: false }, log: 'C:\\T\\l.log', systemRoot: 'C:\\Windows' }).split('\r\n')
    expect(kept).toContain(marker)
    expect(kept).not.toContain('rmdir "C:\\Users\\u 100%%\\.harness" 2>nul')
  })

  it('waits a bounded time, with delayed expansion off', () => {
    const lines = script.split('\r\n')
    expect(lines[1]).toBe('setlocal DisableDelayedExpansion')
    expect(lines).toContain(`if %tries% GEQ ${WAIT_TRIES} goto remove`)
  })

  // The command is not over once the last step is scheduled: its inline pass runs inside that wait. Cut short, the step
  // ran beside it, and took the marker that keeps the desktop app from starting a daemon.
  it('waits for the command as long as the uninstall marker counts, no less and no more', () => {
    const dir = mkdtempSync(join(tmpdir(), 'removal-marker-'))
    try {
      const file = join(dir, UNINSTALL_MARKER)
      writeFileSync(file, '1000\n')
      const secondsIn = (seconds: number) => freshMarker(file, (1000 + seconds) * 1000)
      expect([secondsIn(WAIT_TRIES - 1), secondsIn(WAIT_TRIES)]).toEqual([true, false])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('refuses at run time a root that has become a link', () => {
    const lines = script.split('\r\n')
    expect(lines).toContain('for %%A in ("C:\\Users\\u 100%%\\.harness") do set "attr=-%%~aA"')
    expect(lines).toContain('if not "%attr%"=="%attr:l=%" goto refused')
    expect(lines.indexOf('if not "%attr%"=="%attr:l=%" goto refused')).toBeLessThan(lines.indexOf(':again'))
    expect(script).toContain(':refused\r\n>"C:\\T\\harness-uninstall-4321.log" echo Harness did not remove C:\\Users\\u 100%%\\.harness')
  })

  it('lists what stayed in its log, escaped for echo, and deletes itself without cmd reading it again', () => {
    expect(script).toContain('if exist "C:\\Users\\u 100%%\\.harness\\bin" >>"C:\\T\\harness-uninstall-4321.log" echo C:\\Users\\u 100%%\\.harness\\bin')
    expect(script.trimEnd().endsWith('(goto) 2>nul & del "%~f0"')).toBe(true)
    const odd = finalRemovalScript({ pid: 1, plan: { root: 'C:\\a&b (x)^!\\.harness', remove: [], kept: [], removeRoot: true }, log: 'C:\\T\\l.log', systemRoot: 'C:\\Windows' })
    expect(odd).toContain('if exist "C:\\a&b (x)^!\\.harness" >>"C:\\T\\l.log" echo C:\\a^&b ^(x^)^^!\\.harness')
  })

  it('refuses a plan with a bad root, a path outside it, a bad pid, or a quote in a path', () => {
    const ok = { pid: 1, log: 'C:\\T\\l.log', systemRoot: 'C:\\Windows' }
    const bad: Array<[RemovalPlan, Partial<typeof ok>]> = [
      [{ ...plan, root: 'C:\\' }, {}],
      [{ ...plan, root: 'C:\\Users\\u' }, {}],
      [{ ...plan, root: 'C:\\Users\\u\\..\\.harness', remove: [] }, {}],
      [{ ...plan, root: '' }, {}],
      [{ ...plan, remove: [{ path: 'C:\\Users\\u 100%\\other', dir: true }] }, {}],
      [{ ...plan, remove: [{ path: 'C:\\Users\\u 100%\\.harness\\..\\..', dir: true }] }, {}],
      [plan, { pid: 0 }],
      [plan, { pid: 1.5 }],
      [plan, { log: 'C:\\T\\a"b.log' }],
      [plan, { systemRoot: 'C:\\Win"dows' }],
    ]
    for (const [p, o] of bad) expect(() => finalRemovalScript({ ...ok, ...o, plan: p })).toThrow(/Harness will not remove/)
    expect(() => finalRemovalScript({ ...ok, plan: { ...plan, root: 'C:\\Users\\u\\.harness', remove: [] }, home: 'C:\\Users\\u\\.harness' })).toThrow(/home/)
  })
})

describe('scheduleFinalRemoval', () => {
  const plan = { root: 'C:\\U\\.harness', remove: [], kept: [], removeRoot: true }
  /** A temp folder in memory: what the step wrote and what it removed again. */
  function deps(overrides: Partial<FinalRemovalDeps> = {}) {
    const files = new Map<string, string>()
    const written: string[] = []
    const scripts: Array<Record<string, string>> = []
    const base: FinalRemovalDeps = {
      pid: 77, tempDir: 'C:\\T', systemRoot: 'C:\\Windows', now: () => 1000,
      write: (path, text) => { written.push(path); files.set(path, text) },
      remove: (path) => { files.delete(path) },
      powershell: (_script, inputs = {}) => { scripts.push(inputs); return { status: 0, stdout: '', stderr: '' } },
      ...overrides,
    }
    return { base, files, written, scripts }
  }
  const wmiOff = () => ({ status: 3, stdout: '', stderr: 'Win32_Process.Create returned 2' })

  it('starts cmd.exe through WMI, outside this process\'s job, with only the script\'s name', () => {
    const t = deps()
    expect(scheduleFinalRemoval(plan, t.base)).toEqual({ ok: true, script: 'C:\\T\\harness-uninstall-77-1000.cmd', log: 'C:\\T\\harness-uninstall-77-1000.log' })
    expect(t.written).toEqual(['C:\\T\\harness-uninstall-77-1000.cmd'])
    // Only the script's name, from the temp folder: cmd /c would expand a %VAR% in a full path such as C:\Users\a%OS%b.
    expect(t.scripts[0]).toEqual({ HARNESS_CMD: 'C:\\Windows\\System32\\cmd.exe', HARNESS_UNINSTALL_SCRIPT: 'harness-uninstall-77-1000.cmd', HARNESS_UNINSTALL_CWD: 'C:\\T' })
  })

  it('when WMI fails, says so and what to do, and leaves nothing in the temp folder', () => {
    const t = deps({ powershell: wmiOff })
    expect(scheduleFinalRemoval(plan, t.base)).toEqual({
      ok: false,
      reason: 'Windows did not start the step that removes Harness\'s files once this command has ended.',
      manual: 'When this command has finished, delete C:\\U\\.harness yourself.',
      detail: 'Win32_Process.Create returned 2',
    })
    expect(t.written).toEqual(['C:\\T\\harness-uninstall-77-1000.cmd'])
    expect([...t.files.keys()]).toEqual([])
    const thrown = deps({ powershell: () => ({ status: null, stdout: '', stderr: '', error: new Error('spawnSync powershell.exe ENOENT') }) })
    expect(scheduleFinalRemoval(plan, thrown.base)).toMatchObject({ ok: false, detail: 'spawnSync powershell.exe ENOENT' })
    expect([...thrown.files.keys()]).toEqual([])
  })

  it('when WMI refuses a standard user signed in over SSH, says so and that the desktop works', () => {
    // The prelude's stderr (the exception's message) when WMI refuses a network logon, as for hb512 over SSH on the VM
    // (B5.12: HRESULT 0x80041003, "Access denied").
    const refused = () => ({ status: 1, stdout: '', stderr: 'Access denied ' })
    expect(scheduleFinalRemoval(plan, deps({ powershell: refused }).base)).toEqual({
      ok: false,
      reason: 'Windows did not start the step that removes Harness\'s files once this command has ended.',
      manual: 'Windows refused to start it, as it does for a standard user signed in over SSH; run harness uninstall at the desktop, or delete C:\\U\\.harness yourself.',
      detail: 'Access denied',
    })
    const keep = { root: 'C:\\U\\.harness', removeRoot: false, kept: ['auth'], remove: [{ path: 'C:\\U\\.harness\\bin', dir: true }] }
    expect(scheduleFinalRemoval(keep, deps({ powershell: refused }).base)).toMatchObject({
      manual: 'Windows refused to start it, as it does for a standard user signed in over SSH; run harness uninstall at the desktop, or delete these yourself:\n  C:\\U\\.harness\\bin',
    })
  })

  it('names what to delete by hand without the root when the plan keeps something in it', () => {
    const keep = { root: 'C:\\U\\.harness', removeRoot: false, kept: ['auth', 'cli\\data'], remove: [{ path: 'C:\\U\\.harness\\bin', dir: true }, { path: 'C:\\U\\.harness\\cli\\0.5.1', dir: true }] }
    expect(scheduleFinalRemoval(keep, deps({ powershell: wmiOff }).base)).toMatchObject({
      ok: false, manual: 'When this command has finished, delete these yourself:\n  C:\\U\\.harness\\bin\n  C:\\U\\.harness\\cli\\0.5.1',
    })
  })

  it('reports a script it could not write', () => {
    const unwritable = deps({ write: () => { throw new Error('EACCES') } })
    expect(scheduleFinalRemoval(plan, unwritable.base)).toEqual({
      ok: false,
      reason: 'Harness could not save the step that removes its files once this command has ended.',
      manual: 'When this command has finished, delete C:\\U\\.harness yourself.',
      detail: 'could not write C:\\T\\harness-uninstall-77-1000.cmd: EACCES',
    })
    expect(unwritable.scripts).toEqual([])
  })

  it('refuses a bad root or temp folder before writing or starting anything', () => {
    const t = deps()
    expect(() => scheduleFinalRemoval({ ...plan, root: 'C:\\Users\\u' }, t.base)).toThrow(/Harness will not remove/)
    expect(() => scheduleFinalRemoval(plan, deps({ tempDir: 'T' }).base)).toThrow(/Harness will not remove/)
    // The script and its log must outlive the removal: never a temp folder in the root.
    expect(() => scheduleFinalRemoval(plan, deps({ tempDir: 'C:\\U\\.harness\\tmp' }).base)).toThrow(/Harness will not remove/)
    expect(() => scheduleFinalRemoval(plan, deps({ tempDir: 'c:\\u\\.HARNESS' }).base)).toThrow(/Harness will not remove/)
    expect(t.written).toEqual([])
    expect(t.scripts).toEqual([])
  })
})

describe('finalRemovalDeps', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  // The step's cmd.exe and the tools in its script: a SystemRoot or windir variable is whoever runs the command's.
  it('finds Windows\' own folder through the file system, never a SystemRoot or windir variable', () => {
    vi.stubEnv('SystemRoot', 'D:\\Elsewhere')
    vi.stubEnv('windir', 'D:\\Elsewhere')
    const deps = finalRemovalDeps()
    expect(deps.systemRoot).not.toContain('Elsewhere')
    expect(deps.systemRoot).toBe(systemRoot())
  })
})
