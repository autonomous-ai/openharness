/**
 * A stack script's daemon runs under a throwaway home inside the stack's root, with none of the developer's own places
 * (#5022): its session search indexed the developer's sessions, its Codex agents took their ~/.codex and reached their
 * live Codex app-server, and its devices read their Orca accounts. Every value here is made up.
 */
import { execFile } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TILE_SHELL } from './daemonStubs.js'
import { SYSTEM_FOLDERS } from './testPath.js'
import { stackDaemonEnv } from './stackDaemonEnv.js'

// Whether the tile shell is there is this spec's to say: PR CI's unit runner has no /bin/zsh, which only a stack's panes
// run, never the helper, and every test failed there on its refusal. Every other path is the disk's.
const shell = vi.hoisted(() => ({ present: true }))
vi.mock('node:fs', async (real) => {
  const actual = await real<typeof import('node:fs')>()
  return { ...actual, existsSync: (path: Parameters<typeof actual.existsSync>[0]) => path === TILE_SHELL ? shell.present : actual.existsSync(path) }
})

const exec = promisify(execFile)
const inside = (folder: string, path: string | undefined) => {
  if (!path) return false
  const from = relative(folder, path)
  return from !== '' && !from.startsWith('..') && !isAbsolute(from)
}

describe.skipIf(process.platform === 'win32')('stackDaemonEnv', () => {
  let root = ''
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'stack-env-')))
    shell.present = true
    // The developer's own places, as their shell exports them.
    vi.stubEnv('CODEX_HOME', '/fake/developer/.codex')
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/fake/developer/.claude')
    vi.stubEnv('XDG_DATA_HOME', '/fake/developer/.local/share')
    vi.stubEnv('HARNESS_CONNECTIONS_DIR', '/fake/developer/connections')
    vi.stubEnv('FAKE_DEVELOPER_TOKEN', 'not-a-secret')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('makes a fresh home inside the root, and every home name points there', async () => {
    const env = await stackDaemonEnv(root, {})
    const home = join(root, 'home')
    expect(statSync(home).isDirectory()).toBe(true)
    expect([env.HOME, env.USERPROFILE, env.ZDOTDIR]).toEqual([home, home, home])
    for (const name of ['APPDATA', 'LOCALAPPDATA', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'TMPDIR']) expect(inside(root, env[name]), name).toBe(true)
    expect(inside(home, env.CODEX_HOME) && inside(home, env.CLAUDE_CONFIG_DIR)).toBe(true)
  })

  it('passes none of the developer\'s places or secrets, only what the script gives', async () => {
    const env = await stackDaemonEnv(root, { XDG_DATA_HOME: join(root, 'share'), CLAUDE_CONFIG_DIR: join(root, 'claude') })
    expect(env.CODEX_HOME).not.toBe('/fake/developer/.codex')
    expect(env.HARNESS_CONNECTIONS_DIR).toBeUndefined()
    expect(env.FAKE_DEVELOPER_TOKEN).toBeUndefined()
    expect(env.XDG_DATA_HOME).toBe(join(root, 'share'))
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, 'claude'))
  })

  // What a daemon binds or claims on the whole computer, not in its home: the developer's daemon's bridge port (51793),
  // its PORT (18473) and the default tmux server (/tmp/tmux-<uid>/default).
  it('takes none of the developer\'s daemon\'s ports or tmux server, unless the script names its own', async () => {
    const env = await stackDaemonEnv(root, {})
    expect(env.HARNESS_CONNECTIONS_PORT).toBe('0')
    expect(Number(env.PORT)).toBeGreaterThan(0)
    expect(env.PORT).not.toBe('18473')
    expect(env.TMUX_TMPDIR).toBe(root)
    const second = join(root, 'second')
    mkdirSync(second)
    const own = await stackDaemonEnv(second, { HARNESS_CONNECTIONS_PORT: '51999', PORT: '18999', TMUX_TMPDIR: join(second, 'tmux') })
    expect([own.HARNESS_CONNECTIONS_PORT, own.PORT, own.TMUX_TMPDIR]).toEqual(['51999', '18999', join(second, 'tmux')])
  })

  it('finds no program of the developer\'s: its stubs first on PATH, then the root\'s tools and the system\'s', async () => {
    const env = await stackDaemonEnv(root, {})
    const [stubs, ...rest] = env.PATH!.split(':')
    expect(inside(root, stubs)).toBe(true)
    for (const folder of rest) expect(inside(root, folder) || SYSTEM_FOLDERS.includes(folder), folder).toBe(true)
    expect(env.SHELL).toBe('/bin/zsh')
  })

  it('stubs Orca: the launcher on its PATH and the app\'s own are one that refuses', async () => {
    const env = await stackDaemonEnv(root, {})
    const stubs = env.PATH!.split(':')[0]!
    const launcher = env.HARNESS_ORCA_APP_BIN!
    expect(inside(root, launcher)).toBe(true)
    // Where Orca installs its launcher, which is what devices/orcaHomes.ts accepts as Orca's.
    expect(realpathSync(launcher)).toMatch(/\/resources\/bin\/orca$/)
    for (const name of ['orca', 'orca-ide']) expect(realpathSync(join(stubs, name))).toBe(realpathSync(launcher))
    await expect(exec(join(stubs, 'orca'), ['account', 'list', '--json'])).rejects.toMatchObject({ code: 1 })
  })

  // lsof names a file by its real path: a root through a link (macOS's /var is /private/var) had every file filtered
  // out, the stack's own too.
  it.skipIf(!SYSTEM_FOLDERS.some((folder) => existsSync(join(folder, 'lsof'))))('lets its open scan see a file held in a root given through a link', async () => {
    const linked = join(root, 'linked')
    symlinkSync(join(root, 'real'), linked)
    mkdirSync(join(root, 'real'))
    const env = await stackDaemonEnv(linked, {})
    const held = openSync(join(linked, 'held.jsonl'), 'w')
    try {
      const { stdout } = await exec(join(env.PATH!.split(':')[0]!, 'lsof'), ['-a', '-p', String(process.pid), '-Fpn'])
      expect(stdout).toContain(`n${join(root, 'real', 'held.jsonl')}`)
    } finally { closeSync(held) }
  })

  it('refuses a home outside the root, and the real home', async () => {
    await expect(stackDaemonEnv(root, { HOME: '/fake/elsewhere' })).rejects.toThrow(/outside/)
    await expect(stackDaemonEnv(root, { CODEX_HOME: '/fake/developer/.codex' })).rejects.toThrow(/outside/)
    // Every place an engine's launch reads (engines/kit/nativeLocations.ts), not only the ones the helper names.
    await expect(stackDaemonEnv(root, { XDG_DATA_HOME: '/fake/developer/.local/share' })).rejects.toThrow(/XDG_DATA_HOME is outside/)
    await expect(stackDaemonEnv(root, { OPENCODE_CONFIG_DIR: '/fake/developer/.opencode' })).rejects.toThrow(/OPENCODE_CONFIG_DIR is outside/)
    await expect(stackDaemonEnv(root, { HOME: homedir() })).rejects.toThrow(/real home|outside/)
    // A root that holds the real home: nothing is made in it.
    await expect(stackDaemonEnv(dirname(homedir()), { HOME: homedir() })).rejects.toThrow(/real home/)
    await expect(stackDaemonEnv('relative/root', {})).rejects.toThrow(/absolute/)
  })

  it('refuses with no zsh, and makes nothing in the root', async () => {
    shell.present = false
    await expect(stackDaemonEnv(root, {})).rejects.toThrow(`stackDaemonEnv: ${TILE_SHELL} is required`)
    expect(existsSync(join(root, 'home'))).toBe(false)
  })

  it('refuses a home that is there already', async () => {
    await stackDaemonEnv(root, {})
    await expect(stackDaemonEnv(root, {})).rejects.toThrow()
  })
})
