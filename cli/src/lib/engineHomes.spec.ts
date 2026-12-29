import * as fs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import {
  adoptEngineHomes, adoptHomes, claudeProjectsRoots, codexHomeRoots, launchClaudeConfigDir, launchCodexHome, launchHomeOf, movedEngineHomes, movedHomes,
  ownHomeOf, profileEnvironment, resetEngineHomes, sessionClaudeHome, sessionCodexHome, sessionFolderOf, sessionRoots,
  confirmHomes, durableEngineHomes, nativeSessionRoots, recoverEngineHomes, engineHomeSnapshot, homeHolding, transcriptIn,
} from './engineHomes.js'

// The login shell's environment, as the daemon captured it at start-up: none, unless a test says so.
const shell = vi.hoisted(() => ({ env: {} as NodeJS.ProcessEnv }))
vi.mock('./loginShellEnv.js', () => ({ loginShellEnvironment: () => shell.env }))
const host = vi.hoisted(() => ({ win32: false }))
vi.mock('../engines/kit/windowsFiles.js', async original => {
  const actual = await original<typeof import('../engines/kit/windowsFiles.js')>()
  return { ...actual, hostPlatform: () => host.win32 ? 'win32' : actual.hostPlatform() }
})
vi.mock('../engines/kit/homeAdoption.js', async original => {
  const actual = await original<typeof import('../engines/kit/homeAdoption.js')>()
  return { ...actual, homeIsNetworkOrDevice: (path: string, platform?: NodeJS.Platform) => path.startsWith('//net/') || actual.homeIsNetworkOrDevice(path, platform) }
})
const clock = vi.hoisted(() => ({ remaining: Infinity }))
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => --clock.remaining < 0 ? 3_001 : 0 } })) // past NATIVE_EVIDENCE_MS
vi.mock('node:fs', async original => {
  const actual = await original<typeof fs>()
  return { ...actual, linkSync: vi.fn(actual.linkSync), lstatSync: vi.fn(actual.lstatSync), opendirSync: vi.fn(actual.opendirSync) }
})

const saved = () => join(env.ADAPTER_DATA_DIR, 'engine-homes.json')
/** A home absolute on this host: `/one` here, `<drive>:\one` on Windows, where Harness takes only a drive-rooted home. */
const hostHome = (posix: string) => resolve(posix)
const defaults = { claudeHome: hostHome('/home/someone/.claude'), codexHome: hostHome('/home/someone/.codex') }

describe('the homes the person moved', () => {
  let root: string
  let originalData: string
  beforeEach(async () => {
    clock.remaining = Infinity
    const actual = await vi.importActual<typeof fs>('node:fs')
    vi.mocked(fs.linkSync).mockReset().mockImplementation(actual.linkSync)
    vi.mocked(fs.lstatSync).mockReset().mockImplementation(actual.lstatSync)
    vi.mocked(fs.opendirSync).mockReset().mockImplementation(actual.opendirSync)
    root = mkdtempSync(join(tmpdir(), 'engine-homes-'))
    originalData = env.ADAPTER_DATA_DIR
    env.ADAPTER_DATA_DIR = join(root, 'data')
    mkdirSync(env.ADAPTER_DATA_DIR, { mode: 0o700 })
    resetEngineHomes()
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    env.ADAPTER_DATA_DIR = originalData
    resetEngineHomes()
  })

  it('adopts each absolute home that is not the daemon\'s own, once, beside the defaults', () => {
    const claude = join(root, 'claude-work'), codex = join(root, 'codex-work')
    expect(adoptEngineHomes({ CLAUDE_CONFIG_DIR: claude, CODEX_HOME: `${codex}/` }, defaults)).toEqual({ claude, codex })
    // The same environment again moves nothing new.
    expect(adoptEngineHomes({ CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex }, defaults)).toEqual({ claude: null, codex: null })
    expect(claudeProjectsRoots(hostHome('/own/projects'))).toEqual([hostHome('/own/projects'), join(claude, 'projects')])
    expect(codexHomeRoots(hostHome('/own/codex'))).toEqual([hostHome('/own/codex'), codex])
    expect(movedEngineHomes()).toEqual({ claude: [claude], codex: [codex] })
  })

  it.each(['\\\\server\\share\\.claude', '\\\\?\\C:\\Users\\u\\.claude', '//server/share/.claude', '\\\\.\\pipe\\x'])(
    'on Windows drops the network or device path %s for that engine alone, says so once, and writes nothing', (path) => {
      host.win32 = true
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        expect(adoptEngineHomes({ CODEX_HOME: path }, defaults)).toEqual({ claude: null, codex: null })
        expect(adoptEngineHomes({ CODEX_HOME: path }, defaults)).toEqual({ claude: null, codex: null })
        expect(confirmHomes({ CODEX_HOME: path })).toEqual({ claude: null, codex: null })
        expect(warn).toHaveBeenCalledTimes(1)
        expect(String(warn.mock.calls[0][0])).toContain('CODEX_HOME names a network or device path, which Harness does not use for an engine home on Windows. Set it to')
        expect(existsSync(saved())).toBe(false)
      } finally { host.win32 = false; warn.mockRestore() }
    })

  it('drops a network Codex home alone: the valid Claude home beside it is adopted', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const claude = join(root, 'claude-work')
      expect(adoptEngineHomes({ CLAUDE_CONFIG_DIR: claude, CODEX_HOME: '//net/x' }, defaults)).toEqual({ claude, codex: null })
      expect(movedEngineHomes().claude).toEqual([claude])
      expect(movedEngineHomes().codex).toEqual([])
    } finally { warn.mockRestore() }
  })

  it('reads stay lenient on Windows: a network CODEX_HOME never throws from the read paths', () => {
    host.win32 = true
    try {
      const environment = { CODEX_HOME: '\\\\server\\share\\x', CLAUDE_CONFIG_DIR: '\\\\server\\share\\y' }
      expect(() => sessionCodexHome({})).not.toThrow()
      expect(() => sessionClaudeHome({})).not.toThrow()
      expect(() => launchCodexHome(null, environment)).not.toThrow()
      expect(() => launchClaudeConfigDir(environment)).not.toThrow()
    } finally { host.win32 = false }
  })

  // POSIX only: on Windows a leading double slash is a network path, refused above.
  it.skipIf(process.platform === 'win32')('does not change on mac or Linux: a leading double slash is an ordinary path there', () => {
    const odd = '//server/share/.codex'
    expect(adoptEngineHomes({ CODEX_HOME: odd }, defaults).codex).toBe(resolve(odd))
  })

  it('takes no relative, `~`, empty or unset path, and not the daemon\'s own home', () => {
    for (const value of ['work/.claude', '~/.claude-work', '   ', undefined]) {
      expect(adoptEngineHomes({ CLAUDE_CONFIG_DIR: value, CODEX_HOME: value }, defaults)).toEqual({ claude: null, codex: null })
    }
    expect(adoptEngineHomes({ CLAUDE_CONFIG_DIR: `${defaults.claudeHome}/`, CODEX_HOME: defaults.codexHome }, defaults)).toEqual({ claude: null, codex: null })
    expect(movedEngineHomes()).toEqual({ claude: [], codex: [] })
    expect(existsSync(saved())).toBe(false)
  })

  // The login shell is read after the registry checks the saved agents' transcripts: a home known only
  // from this boot's shell lost every agent bound in it at each restart.
  it('remembers what it adopted in the data folder, and knows it on the next boot before any root is asked for', () => {
    const claude = join(root, 'claude-work'), codex = join(root, 'codex-work')
    adoptEngineHomes({ CLAUDE_CONFIG_DIR: claude }, defaults)
    adoptEngineHomes({ CODEX_HOME: codex }, defaults)
    expect(durableEngineHomes()).toEqual({ claude: [claude], codex: [codex] })
    resetEngineHomes()
    expect(claudeProjectsRoots(hostHome('/own'))).toEqual([hostHome('/own'), join(claude, 'projects')])
    resetEngineHomes()
    expect(codexHomeRoots(hostHome('/own'))).toEqual([hostHome('/own'), codex])
  })

  it('reads past a malformed or foreign file: only absolute paths it has not read already', () => {
    writeFileSync(saved(), JSON.stringify({ claude: [hostHome('/a/claude'), 'relative', 7, hostHome('/a/claude')], codex: 'not a list' }))
    expect(movedEngineHomes()).toEqual({ claude: [hostHome('/a/claude')], codex: [] })
    resetEngineHomes()
    writeFileSync(saved(), '{ not json')
    expect(movedEngineHomes()).toEqual({ claude: [], codex: [] })
  })

  it('refreshes a previously read home list when another process adopts a new login', () => {
    writeFileSync(saved(), JSON.stringify({ codex: [join(root, 'previous')] }))
    expect(codexHomeRoots(hostHome('/default'))).toEqual([hostHome('/default'), join(root, 'previous')])
    writeFileSync(saved(), JSON.stringify({ codex: [join(root, 'previous'), join(root, 'new-login')] }))
    expect(codexHomeRoots(hostHome('/default'))).toEqual([hostHome('/default'), join(root, 'previous'), join(root, 'new-login')])
    rmSync(saved())
    expect(codexHomeRoots(hostHome('/default'))).toEqual([hostHome('/default'), join(root, 'previous'), join(root, 'new-login')])
  })

  it('holds an unwritable adoption without exposing it as a usable root, then confirms the same request after recovery', () => {
    const blocked = join(root, 'blocked')
    writeFileSync(blocked, 'a file where the folder should be')
    const before = env.ADAPTER_DATA_DIR
    env.ADAPTER_DATA_DIR = join(blocked, 'data')
    try {
      const claude = join(root, 'claude-work')
      expect(() => adoptEngineHomes({ CLAUDE_CONFIG_DIR: claude }, defaults)).toThrow(/held/)
      expect(claudeProjectsRoots(hostHome('/own'))).toEqual([hostHome('/own')])
      expect(() => nativeSessionRoots('codex')).toThrow(/held/)
      rmSync(blocked)
      mkdirSync(env.ADAPTER_DATA_DIR, { recursive: true, mode: 0o700 })
      expect(() => nativeSessionRoots('codex')).toThrow('previously observed or unsaved home')
      expect(adoptEngineHomes({ CLAUDE_CONFIG_DIR: claude }, defaults)).toEqual({ claude, codex: null })
      expect(claudeProjectsRoots(hostHome('/own'))).toEqual([hostHome('/own'), join(claude, 'projects')])
      expect(confirmHomes({ CLAUDE_CONFIG_DIR: claude })).toEqual({ claude, codex: null })
    } finally {
      env.ADAPTER_DATA_DIR = before
    }
    mkdirSync(root, { recursive: true })
  })

  it('shares held observations with native roots and empty-environment recovery', async () => {
    const actual = await vi.importActual<typeof fs>('node:fs')
    const file = saved(), requested = join(root, 'requested'), competitor = join(root, 'competitor')
    let listings = 0
    vi.mocked(fs.linkSync).mockImplementation((from, to) => {
      if (String(to).endsWith(`${sep}000.json`)) actual.writeFileSync(file, JSON.stringify({ codex: [competitor] }), { mode: 0o600 })
      return actual.linkSync(from, to)
    })
    vi.mocked(fs.opendirSync).mockImplementation((path, options) => {
      const dir = actual.opendirSync(path, options)
      // The fourth listing of the journal is the last of the final read's final pass.
      if (String(path) === file + '.adoptions' && ++listings === 4) {
        const close = dir.closeSync.bind(dir)
        dir.closeSync = () => { close(); clock.remaining = 1 }
      }
      return dir
    })
    expect(() => confirmHomes({ CODEX_HOME: requested })).toThrow('work deadline')
    clock.remaining = Infinity
    vi.mocked(fs.opendirSync).mockImplementation(actual.opendirSync)
    actual.writeFileSync(file, '{}', { mode: 0o600 })
    expect(movedHomes('codex')).not.toContain(competitor)
    expect(() => nativeSessionRoots('codex')).toThrow('previously observed or unsaved home')
    expect(recoverEngineHomes().codex).toEqual([requested, competitor])
    expect(nativeSessionRoots('codex')).toContain(join(competitor, 'sessions'))
  })

  it('does not transfer catalog observations or pending requests into another data directory', () => {
    adoptHomes({ CODEX_HOME: join(root, 'first-catalog-home') })
    env.ADAPTER_DATA_DIR = join(root, 'second-catalog')
    mkdirSync(env.ADAPTER_DATA_DIR, { mode: 0o700 })
    expect(movedHomes('codex')).toEqual([])
    expect(nativeSessionRoots('codex')).toEqual([join(env.CODEX_HOME, 'sessions')])
    expect(confirmHomes({ CODEX_HOME: join(root, 'second-catalog-home') }).codex).toBe(join(root, 'second-catalog-home'))
    expect(recoverEngineHomes().codex).toEqual([join(root, 'second-catalog-home')])
  })

  it('requires a fresh final proof for an explicit immutable batch snapshot', () => {
    const before = join(root, 'before'), after = join(root, 'after')
    adoptHomes({ CODEX_HOME: before })
    const snapshot = engineHomeSnapshot()
    expect(() => snapshot.homes.codex.push(after)).toThrow(TypeError)
    expect(sessionRoots('codex', undefined, snapshot)).toContain(join(before, 'sessions'))
    expect(sessionCodexHome({ transcriptPath: join(before, 'sessions', 'thread.jsonl') }, snapshot)).toBe(before)
    writeFileSync(saved(), JSON.stringify({ codex: [after] }), { mode: 0o600 })
    expect(() => snapshot.verify()).toThrow('changed during the operation')
    const fresh = engineHomeSnapshot()
    expect(fresh.homes.codex).toEqual([before, after])
    expect(() => fresh.verify()).not.toThrow()
  })

  it('a bound conversation stays in its known home even when the current shell changes or a service has no shell cache', () => {
    const home = join(root, 'previous-login'), current = join(root, 'current-login')
    adoptEngineHomes({ CODEX_HOME: home }, defaults)
    shell.env = { CODEX_HOME: current }
    try {
      for (const folder of ['sessions', 'archived_sessions']) {
        const transcriptPath = join(home, folder, 'thread.jsonl')
        expect(sessionCodexHome({ transcriptPath })).toBe(home)
        expect(sessionCodexHome({ transcriptPath, codexHome: hostHome('/explicit-profile') })).toBe(hostHome('/explicit-profile'))
      }
      expect(sessionCodexHome({ transcriptPath: join(home, 'sessions-other', 'thread.jsonl') })).toBe(current)
      expect(sessionCodexHome({ transcriptPath: join(home, '..', 'elsewhere', 'thread.jsonl') })).toBe(current)
      shell.env = {}
      expect(sessionCodexHome({ transcriptPath: join(home, 'sessions', 'thread.jsonl') })).toBe(home)
    } finally { shell.env = {} }
  })

  // Each engine's session store declares its movable home (engines/sessionStoreContracts.ts): which variable moves
  // it, the daemon's own, and the folder its sessions are in below it.
  it('adopts and searches every engine\'s home by its declared session store', () => {
    expect(ownHomeOf('claude')).toBe(dirname(env.CLAUDE_PROJECTS_DIR))
    expect(ownHomeOf('codex')).toBe(env.CODEX_HOME)
    const claude = join(root, 'claude-work'), codex = join(root, 'codex-work')
    // The daemon's own homes, as declared, move nothing.
    expect(adoptHomes({ CLAUDE_CONFIG_DIR: dirname(env.CLAUDE_PROJECTS_DIR), CODEX_HOME: env.CODEX_HOME })).toEqual({ claude: null, codex: null })
    expect(adoptHomes({ CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex })).toEqual({ claude, codex })
    expect([movedHomes('claude'), movedHomes('codex'), movedHomes('pi'), movedHomes('toString')]).toEqual([[claude], [codex], [], []])
    expect(sessionRoots('claude')).toEqual([env.CLAUDE_PROJECTS_DIR, join(claude, 'projects')])
    // Claude Code's sessions follow no profile of an agent's own; Codex's are on that profile alone.
    const profile = hostHome('/profile')
    expect(sessionRoots('claude', profile)).toEqual(sessionRoots('claude'))
    expect(sessionRoots('codex')).toEqual([join(env.CODEX_HOME, 'sessions'), join(codex, 'sessions')])
    expect(sessionRoots('codex', profile)).toEqual([join(profile, 'sessions')])
    expect([sessionRoots('pi'), sessionRoots('opencode', profile)]).toEqual([[], []])
    // The sessions folder a session's file is in, for the parent beside it.
    expect(sessionFolderOf('codex', { transcriptPath: join(codex, 'archived_sessions', 'thread.jsonl') })).toBe(join(codex, 'sessions'))
    expect(sessionFolderOf('codex', { profile, transcriptPath: join(codex, 'sessions', 'thread.jsonl') })).toBe(join(profile, 'sessions'))
    // An agent launched on its own profile is given it by the variable that moves its engine's home.
    expect([profileEnvironment('codex', profile), profileEnvironment('claude', profile), profileEnvironment('pi', profile)])
      .toEqual([{ CODEX_HOME: profile }, undefined, undefined])
  })

  it('names the home that holds a transcript, a named one before the default, whose homes the adopted ones are too', () => {
    const a = join(root, 'a'), a2 = join(root, 'a-2'), b = join(root, 'b')
    adoptEngineHomes({ CLAUDE_CONFIG_DIR: a, CODEX_HOME: a }, defaults)
    const inA = join(a, 'projects', 'p', 's.jsonl'), rollout = join(a, 'sessions', '2026', '12', '18', 'rollout-s.jsonl')
    expect(homeHolding('claude', inA, [null, a])).toBe(a)
    expect(homeHolding('claude', inA, [a, null])).toBe(a)
    expect(homeHolding('claude', inA, [null, b])).toBeNull()
    expect(homeHolding('claude', join(env.CLAUDE_PROJECTS_DIR, 'p', 's.jsonl'), [b, null])).toBeNull()
    expect(homeHolding('codex', rollout, [null, a])).toBe(a)
    expect(homeHolding('codex', join(env.CODEX_HOME, 'sessions', 'rollout-s.jsonl'), [a, null])).toBeNull()
    // Neither: another home, one whose name only begins the same, the home's other folders, the sessions folder itself.
    expect(homeHolding('claude', inA, [b])).toBeUndefined()
    expect(homeHolding('claude', join(a2, 'projects', 'p', 's.jsonl'), [null, a])).toBeUndefined()
    expect(homeHolding('claude', join(a, 'projects-2', 's.jsonl'), [null, a])).toBeUndefined()
    expect(homeHolding('claude', join(a, 'projects'), [null, a])).toBeUndefined()
    expect(homeHolding('claude', rollout, [null, a])).toBeUndefined()
    // An engine that keeps no sessions folder has no home that holds one.
    expect(homeHolding('pi', inA, [null, a])).toBeUndefined()
  })

  it('takes another case and either separator as the same folder on Windows alone', () => {
    const home = 'C:\\Users\\Someone\\claude-b'
    expect(homeHolding('claude', 'c:/users/someone/CLAUDE-B/projects/p/s.jsonl', [home], 'win32')).toBe(home)
    expect(homeHolding('claude', 'C:\\Users\\Someone\\claude-b-2\\projects\\p\\s.jsonl', [home], 'win32')).toBeUndefined()
    expect(homeHolding('claude', 'D:\\Users\\Someone\\claude-b\\projects\\p\\s.jsonl', [home], 'win32')).toBeUndefined()
    expect(homeHolding('claude', '/homes/B/projects/p/s.jsonl', ['/homes/b'], 'linux')).toBeUndefined()
  })

  // Codex names its rollouts by its home's real path, and the list may hold a link to that home. Windows follows no link.
  describe.skipIf(process.platform === 'win32')('through a link to it', () => {
    /** How often a path under [root] was looked up, by its real path too. The catalog's own reads are not counted. */
    const looked = () => vi.mocked(fs.lstatSync).mock.calls.map(([path]) => String(path).split(basename(root))[1])
      .filter(below => below && !below.startsWith(join(sep, 'data'))).length

    it('the home that holds a transcript is found by its folder, and answered as it was named', () => {
      const real = join(root, 'real'), link = join(root, 'link'), other = join(root, 'other')
      mkdirSync(join(real, 'sessions', '2026'), { recursive: true }); mkdirSync(join(other, 'sessions'), { recursive: true })
      symlinkSync(real, link)
      const rollout = join('sessions', '2026', 'rollout-s.jsonl')
      expect(homeHolding('codex', join(real, rollout), [other, link])).toBe(link)
      expect(homeHolding('codex', join(link, rollout), [other, real])).toBe(real)
      expect(homeHolding('codex', join(real, rollout), [other, null])).toBeUndefined()
      adoptEngineHomes({ CODEX_HOME: link }, defaults)
      expect(homeHolding('codex', join(real, rollout), [other, null])).toBeNull()
      // A home that is gone holds nothing. One that could not be looked up may hold it: that is no answer.
      expect(homeHolding('codex', join(root, 'gone', rollout), [other, link, null])).toBeUndefined()
      expect(() => homeHolding('codex', join(root, 'no\0home', rollout), [other, link, null])).toThrow(IdentityReadUnavailable)
    })

    it('two homes that share one sessions folder are told apart by the home the path names', () => {
      const a = join(root, 'a'), b = join(root, 'b'), linkB = join(root, 'link-b')
      mkdirSync(join(a, 'projects', 'p'), { recursive: true }); mkdirSync(b)
      symlinkSync(join(a, 'projects'), join(b, 'projects')); symlinkSync(b, linkB)
      adoptEngineHomes({ CLAUDE_CONFIG_DIR: a }, defaults)
      expect(homeHolding('claude', join(a, 'projects', 'p', 's.jsonl'), [linkB, null])).toBeNull()
      expect(homeHolding('claude', join(b, 'projects', 'p', 's.jsonl'), [a, linkB])).toBe(linkB)
    })

    it('a named home is found before the default, though an adopted home is the same folder', () => {
      const real = join(root, 'real'), link = join(root, 'link')
      mkdirSync(join(real, 'sessions'), { recursive: true }); symlinkSync(real, link)
      adoptEngineHomes({ CODEX_HOME: real }, defaults)
      expect(homeHolding('codex', join(real, 'sessions', 'rollout-s.jsonl'), [null, link])).toBe(link)
    })

    it('nothing is looked up when the text already names the home', () => {
      const a = join(root, 'a'), b = join(root, 'b')
      adoptEngineHomes({ CODEX_HOME: a }, defaults)
      vi.mocked(fs.lstatSync).mockClear()
      expect(homeHolding('codex', join(b, 'sessions', 'rollout-s.jsonl'), [a, b, null])).toBe(b)
      expect(homeHolding('codex', join(env.CODEX_HOME, 'sessions', 'rollout-s.jsonl'), [a, b, null])).toBeNull()
      expect(homeHolding('codex', join(a, 'sessions', 'rollout-s.jsonl'), [null])).toBeNull()
      expect(looked()).toBe(0)
      // What it is compared with: a path no home's text holds is.
      homeHolding('codex', join(root, 'c', 'sessions', 'rollout-s.jsonl'), [a, b, null])
      expect(looked()).toBeGreaterThan(0)
    })
  })

  it('finds a transcript\'s place in another home', () => {
    const rest = ['Dự án của tôi', 'phiên 1.jsonl']
    expect(transcriptIn(join(root, 'nhà cũ', 'projects', ...rest), join(root, 'nhà cũ'), join(root, 'home b')))
      .toBe(join(root, 'home b', 'projects', ...rest))
    expect(transcriptIn('/a/sessions/2026/12/18/rollout-s.jsonl', '/a', '/b', 'linux')).toBe('/b/sessions/2026/12/18/rollout-s.jsonl')
    expect(transcriptIn('c:/users/someone/a/projects/Dự án/s.jsonl', 'C:\\Users\\Someone\\A', 'D:\\b', 'win32')).toBe('D:\\b\\projects\\Dự án\\s.jsonl')
    // Not in the sessions folder: an archived rollout, another home's, one whose name only begins the same.
    expect(transcriptIn('/a/archived_sessions/rollout-s.jsonl', '/a', '/b', 'linux')).toBeNull()
    expect(transcriptIn('/a-2/sessions/rollout-s.jsonl', '/a', '/b', 'linux')).toBeNull()
    expect(transcriptIn('/a/sessions', '/a', '/b', 'linux')).toBeNull()
    expect(transcriptIn('D:\\a\\projects\\p\\s.jsonl', 'C:\\a', 'C:\\b', 'win32')).toBeNull()
  })

  it('Claude settings follow the bound home or current shell, with the settings default separate from folder trust', () => {
    const previous = join(root, 'previous-claude'), current = join(root, 'current-claude')
    adoptEngineHomes({ CLAUDE_CONFIG_DIR: previous }, defaults)
    shell.env = { CLAUDE_CONFIG_DIR: current }
    try {
      expect(sessionClaudeHome({})).toBe(current)
      expect(sessionClaudeHome({ transcriptPath: join(previous, 'projects', 'workspace', 'thread.jsonl') })).toBe(previous)
      expect(sessionClaudeHome({ transcriptPath: join(previous, 'projects-other', 'thread.jsonl') })).toBe(current)
      expect(sessionClaudeHome({ transcriptPath: join(previous, 'projects', '..', '..', 'thread.jsonl') })).toBe(current)
      shell.env = {}
      expect(sessionClaudeHome({ transcriptPath: join(previous, 'projects', 'workspace', 'thread.jsonl') })).toBe(previous)
      expect(sessionClaudeHome({})).toBe(dirname(env.CLAUDE_PROJECTS_DIR))
    } finally { shell.env = {} }
  })
})

// The home an agent launched now writes in, for what has to be in that engine's own config before it
// starts (its folder trust): the pane runs through the person's login shell, so the home that shell
// moves is the engine's, over the daemon's own environment; an agent's own Codex profile outranks both.
describe('the home an engine launched now uses', () => {
  afterEach(() => { shell.env = {}; vi.unstubAllEnvs() })

  it('Codex: the agent\'s own profile, else the CODEX_HOME the environment moves, else the daemon\'s', () => {
    expect(launchCodexHome(hostHome('/profiles/work'), { CODEX_HOME: hostHome('/moved') })).toBe(hostHome('/profiles/work'))
    expect(launchCodexHome(null, { CODEX_HOME: `${hostHome('/moved')}/` })).toBe(hostHome('/moved'))
    expect(launchCodexHome(undefined, {})).toBe(env.CODEX_HOME)
    // A relative or `~` path is not one the engine resolves the same way from every folder.
    expect(launchCodexHome(null, { CODEX_HOME: '~/codex' })).toBe(env.CODEX_HOME)
    expect(launchCodexHome(null, { CODEX_HOME: '  ' })).toBe(env.CODEX_HOME)
  })

  it('Claude Code: the CLAUDE_CONFIG_DIR the environment moves, else the home folder, as Claude Code resolves .claude.json', () => {
    expect(launchClaudeConfigDir({ CLAUDE_CONFIG_DIR: hostHome('/claude-work') })).toBe(hostHome('/claude-work'))
    expect(launchClaudeConfigDir({ CLAUDE_CONFIG_DIR: 'relative' })).toBe(homedir())
    expect(launchClaudeConfigDir({})).toBe(homedir())
  })

  it('launchHomeOf honours the profile for CLAUDE_CONFIG_DIR homes (the trust file resolves into it)', () => {
    const trustHome = { variable: 'CLAUDE_CONFIG_DIR', otherwise: 'home' } as const
    expect(launchHomeOf(trustHome, hostHome('/profiles/work'), { CLAUDE_CONFIG_DIR: hostHome('/moved') })).toBe(hostHome('/profiles/work'))
    expect(launchHomeOf(trustHome, null, { CLAUDE_CONFIG_DIR: hostHome('/moved') })).toBe(hostHome('/moved'))
  })

  it('reads the login shell\'s environment over the daemon\'s own: the profile is what the pane runs', () => {
    vi.stubEnv('CODEX_HOME', hostHome('/daemon-codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', hostHome('/daemon-claude'))
    expect(launchCodexHome(null)).toBe(hostHome('/daemon-codex'))
    expect(launchClaudeConfigDir()).toBe(hostHome('/daemon-claude'))
    shell.env = { CODEX_HOME: hostHome('/profile-codex'), CLAUDE_CONFIG_DIR: hostHome('/profile-claude') }
    expect(launchCodexHome(null)).toBe(hostHome('/profile-codex'))
    expect(launchClaudeConfigDir()).toBe(hostHome('/profile-claude'))
  })

  // Every Codex row's thread name asks for its home at each discovery pass. A copy of both environments for each was most
  // of the title sync's cost at 128 idle harnesses (#5674): the home is one variable, read alone.
  it('launchCodexHome copies no environment: with a profile it reads none, without one only CODEX_HOME', () => {
    const asked: string[] = []
    const watched = (values: NodeJS.ProcessEnv): NodeJS.ProcessEnv => new Proxy(values, {
      ownKeys: () => { throw new Error('the environment was copied') },
      get: (target, key) => { asked.push(String(key)); return Reflect.get(target, key) },
      has: (target, key) => { asked.push(String(key)); return Reflect.has(target, key) },
      getOwnPropertyDescriptor: (target, key) => { asked.push(String(key)); return Reflect.getOwnPropertyDescriptor(target, key) },
    })
    const daemon = process.env
    shell.env = watched({ CODEX_HOME: hostHome('/profile-codex') })
    process.env = watched({ ...daemon, CODEX_HOME: hostHome('/daemon-codex') })
    let homes: string[]
    let askedWithProfile: string[]
    try {
      homes = [launchCodexHome(hostHome('/profiles/work'))]
      askedWithProfile = asked.splice(0)
      homes.push(launchCodexHome(null))
      shell.env = watched({})
      homes.push(launchCodexHome(null))
    } finally { process.env = daemon }
    expect(homes).toEqual([hostHome('/profiles/work'), hostHome('/profile-codex'), hostHome('/daemon-codex')])
    expect(askedWithProfile).toEqual([])
    expect(new Set(asked)).toEqual(new Set(['CODEX_HOME']))
  })
})
