/**
 * An agent on an added account has that account's folder in its pane (CLAUDE_CONFIG_DIR, CODEX_HOME). A Harness started
 * from such a pane took that folder for System default: the account left the list, its agents stood under System default,
 * and a switch to it failed every time (#6416). Folders are made up, in a throwaway home.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountOf } from '../accounts/choices.js'
import { createAccountStore } from '../accounts/store.js'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED } from '../lib/claudeHomes.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { accountHome } from '../lib/accountHome.js'
import { accountFoldersOf, leaveOutAccountFolders, leaveOutAtStart, startsDaemon } from './loadEnv.js'

let home = ''
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'account-env-'))) })
afterEach(() => { for (const path of [home, CLAUDE_LINKED, CODEX_LINKED]) rmSync(path, { recursive: true, force: true }) })
const folder = (...path: string[]): string => {
  const made = join(home, ...path)
  mkdirSync(made, { recursive: true })
  return made
}
const ENGINES = [
  { engine: 'claude', name: 'CLAUDE_CONFIG_DIR', profiles: 'claude-profiles', own: '.claude', list: CLAUDE_LINKED },
  { engine: 'codex', name: 'CODEX_HOME', profiles: 'codex-profiles', own: '.codex', list: CODEX_LINKED },
] as const

describe.each(ENGINES)('$name as a daemon process starts', ({ engine, name, profiles, own, list }) => {
  const left = (value: string): NodeJS.ProcessEnv => {
    const env = { PATH: '/bin', [name]: value }
    expect(leaveOutAccountFolders(env, home)).toEqual(name in env ? [] : [engine])
    return env
  }

  it('is left out when it names one of Harness\'s account folders', () => {
    expect(left(folder('.harness', profiles, '2'))).toEqual({ PATH: '/bin' })
  })
  it('is left out when a link leads into one, and when that folder is gone', () => {
    folder('.harness', profiles, '2')
    symlinkSync(join(home, '.harness', profiles, '2'), join(home, 'my-link'), 'junction')
    expect(left(join(home, 'my-link'))).toEqual({ PATH: '/bin' })
    expect(left(join(home, '.harness', profiles, '7'))).toEqual({ PATH: '/bin' })
  })
  it('is looked for by its real place too, which a pane can have where a link leads to it', () => {
    folder('disk', profiles, '2')
    symlinkSync(join(home, 'disk'), join(home, '.harness'), 'junction')
    const real = realpathSync(join(home, 'disk', profiles))
    expect(accountFoldersOf(profiles, home)).toEqual(expect.arrayContaining([join(home, '.harness', profiles), real]))
    expect(left(join(real, '2'))).toEqual({ PATH: '/bin' })
  })
  it('is left out in other letters where the disk takes them for the same', (test) => {
    const two = folder('.harness', profiles, 'Two'), other = two.toUpperCase()
    try { realpathSync(other) } catch { return test.skip() }
    expect(left(other)).toEqual({ PATH: '/bin' })
  })
  it('stays when the person moved the engine there', () => {
    for (const theirs of [folder(own), folder('work'), folder('.harness', `${profiles}-mine`, '2'), folder('.harness', 'mine'), folder('.harness', profiles), folder('Work', profiles, '2')]) {
      expect(left(theirs)).toEqual({ PATH: '/bin', [name]: theirs })
    }
    // Not there yet, and one in Harness's folder that is a link to the person's own.
    expect(left(join(home, 'later'))).toEqual({ PATH: '/bin', [name]: join(home, 'later') })
    symlinkSync(folder('work'), join(home, '.harness', profiles, '3'), 'junction')
    expect(left(join(home, '.harness', profiles, '3'))).toEqual({ PATH: '/bin', [name]: join(home, '.harness', profiles, '3') })
    expect(left('')).toEqual({ PATH: '/bin', [name]: '' })
  })
  it.runIf(process.platform === 'linux')('is left out before and after Harness\'s folder moved to the XDG ones', () => {
    const moved = folder('.local', 'share', 'harness', profiles, '2')
    writeFileSync(join(home, '.local', 'share', 'harness', '.harness-root'), '1\n')
    expect(left(moved)).toEqual({ PATH: '/bin' })
    expect(left(join(home, '.harness', profiles, '2'))).toEqual({ PATH: '/bin' })
  })

  it('keeps the account in the list, with its agents, also those saved while it was missing', async () => {
    const two = folder('.harness', profiles, '2'), sessions = engine === 'claude' ? 'projects' : 'sessions'
    folder(own, sessions, 'p')
    symlinkSync(join(home, own, sessions), join(two, sessions), 'junction')
    mkdirSync(dirname(list), { recursive: true, mode: 0o700 })
    writeFileSync(list, JSON.stringify([two]), { mode: 0o600 })
    const env: NodeJS.ProcessEnv = { HOME: home, [name]: two }
    const store = createAccountStore(folder('data'), { now: Date.now, home, env: async () => env })
    leaveOutAccountFolders(env, home)
    await store.look()
    expect(store.list(engine).map((account) => account.home)).toEqual([null, two])
    const transcriptPath = join(two, sessions, 'p', 's.jsonl')
    const on = (row: object) => accountOf({ engine, claudeHome: null, codexHome: null, transcriptPath, ...row } as AgentView, store.list(engine), { home, env: async () => env })
    expect((await on({ [engine === 'claude' ? 'claudeHome' : 'codexHome']: two }))?.home).toBe(two)
    // Made on "System default" while that was folder 2: its row says the folder of a Codex, and a Claude Code's conversation does.
    if (engine === 'claude') expect((await on({}))?.home).toBe(two)
  })
})

describe('which processes leave them out', () => {
  it('are the daemon\'s own, however they are started: never a hook or another command, which run in the agent\'s pane', () => {
    for (const args of [['__harnessd'], ['__run'], ['__service', 'edge'], ['start', '-f'], ['start', '--foreground']]) {
      expect(startsDaemon(['node', '/cli/cli.js', ...args]), args.join(' ')).toBe(true)
    }
    expect(startsDaemon(['node', '/src/cli.ts', 'start'])).toBe(true)
    for (const args of [[], ['start'], ['restart'], ['send', '-f'], ['__harnessd-probe']]) {
      expect(startsDaemon(['node', '/cli/cli.js', ...args]), args.join(' ')).toBe(false)
    }
  })

  it('stay out of the way of a path that is not whole, also where the folder it starts from is gone', () => {
    const cwd = vi.spyOn(process, 'cwd').mockImplementation(() => { throw new Error('ENOENT: uv_cwd') })
    try {
      const env = { CLAUDE_CONFIG_DIR: '~/.claude-work', CODEX_HOME: 'codex' }
      expect(leaveOutAccountFolders(env, home)).toEqual([])
      expect(env).toEqual({ CLAUDE_CONFIG_DIR: '~/.claude-work', CODEX_HOME: 'codex' })
    } finally { cwd.mockRestore() }
  })

  it('say it once: the master and the core on an output that is the log, a service and Windows not', () => {
    const line = '[env] claude · an added account\'s folder is not System default\'s · left out'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const start = (command: string, platform: NodeJS.Platform, path = join(accountHome(), '.harness', 'claude-profiles', '2')) => {
      log.mockClear()
      return [leaveOutAtStart(['node', '/cli/cli.js', command], { CLAUDE_CONFIG_DIR: path }, platform), log.mock.calls.length]
    }
    try {
      expect(start('__harnessd', 'darwin')).toEqual([line, 1])
      expect(log.mock.calls[0]![0]).toMatch(/^\S+ \S+ \[env\] claude · /)
      expect(start('__run', 'linux')).toEqual([line, 1])
      expect(start('__service', 'linux')).toEqual([line, 0])
      expect(start('__harnessd', 'win32')).toEqual([line, 0])
      expect(start('device', 'darwin')).toEqual([null, 0])
      expect(start('__run', 'darwin', join(home, 'work'))).toEqual([null, 0])
    } finally { log.mockRestore() }
  })

  const run = (args: string[], over: NodeJS.ProcessEnv) => {
    const script = join(home, 'process.ts')
    writeFileSync(script, `import { env } from ${JSON.stringify(fileURLToPath(new URL('./env.ts', import.meta.url)))}
      console.log(JSON.stringify({ claude: process.env.CLAUDE_CONFIG_DIR ?? null, codex: process.env.CODEX_HOME ?? null, codexHome: env.CODEX_HOME }))`)
    const tsx = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [tsx, script, ...args], { encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, ADAPTER_DATA_DIR: join(home, 'data'), ...over } })
    expect(result.status, result.stderr).toBe(0)
    const lines = result.stdout.trim().split('\n')
    return { said: lines.slice(0, -1), ...JSON.parse(lines.at(-1)!) as { claude: string | null; codex: string | null; codexHome: string } }
  }

  // A master from before this, updating itself, hands its environment on: the new build's own processes leave them out.
  it.each(['__harnessd', '__run', '__service'])('%s has neither, nor a setting read from them, and says so once with no path', (command) => {
    const claude = folder('.harness', 'claude-profiles', '2'), codex = folder('.harness', 'codex-profiles', '3')
    const { said, ...has } = run([command], { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex })
    expect(has).toEqual({ claude: null, codex: null, codexHome: join(home, '.codex') })
    // Windows' master says it once its log is open (masterProcess.spec.ts).
    expect(said).toEqual(process.platform === 'win32' || command === '__service' ? []
      : [expect.stringMatching(/^\S+ \S+ \[env\] claude, codex · an added account's folder is not System default's · left out$/)])
  })
  it('a hook\'s command keeps both', () => {
    const claude = folder('.harness', 'claude-profiles', '2'), codex = folder('.harness', 'codex-profiles', '3')
    expect(run(['device'], { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex })).toEqual({ said: [], claude, codex, codexHome: codex })
  })
  it('one the env file names is left out too', () => {
    const file = join(home, 'harness.env')
    writeFileSync(file, `CODEX_HOME=${folder('.harness', 'codex-profiles', '3')}\n`)
    expect(run(['__run'], { HARNESS_ENV_FILE: file })).toMatchObject({ codex: null, codexHome: join(home, '.codex') })
  })
  it('the person\'s own, which the env file names, is theirs again', () => {
    const file = join(home, 'harness.env'), own = folder('work')
    writeFileSync(file, `CODEX_HOME=${own}\n`)
    expect(run(['__run'], { HARNESS_ENV_FILE: file, CODEX_HOME: folder('.harness', 'codex-profiles', '3') })).toMatchObject({ codex: own, codexHome: own })
  })
})
