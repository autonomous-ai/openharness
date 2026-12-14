// The phone's sign-in on Windows, run on any OS: the platform win32, node:path win32's, and Windows-shaped paths over a fake
// file system, as kit/launchExecutable.windows.spec.ts tests a launch's search. The login starts what a launch of its engine
// runs: the engine's .exe, or the script npm's .cmd shim runs, under node; never the sh script npm writes beside the shim,
// which nothing on Windows runs (#5390). engineSignIn.windows.real.spec.ts starts one on real Windows.
import type * as fs from 'node:fs'
import type * as nodePath from 'node:path'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

/** The fake file system: each file's text by its path in lower case, as Windows reads a name in any case. */
const files = new Map<string, string>()
/** Only a Windows path is the fake's; any other is this host's, as the modules and the shim's fixture are read. */
const windowsPath = (path: unknown): boolean => /^[A-Za-z]:\\/.test(String(path))
const missing = (path: unknown) => Object.assign(new Error(`ENOENT: ${String(path)}`), { code: 'ENOENT' })
vi.mock('node:path', async (original) => {
  const real = await original<typeof nodePath>()
  return { ...real, ...real.win32, default: real.win32, win32: real.win32, posix: real.posix }
})
vi.mock('node:fs', async (original) => {
  const real = await original<typeof fs>()
  return {
    ...real,
    accessSync: vi.fn((path: fs.PathLike, mode?: number) => {
      if (!windowsPath(path)) return real.accessSync(path, mode)
      if (!files.has(String(path).toLowerCase())) throw missing(path)
    }),
    readFileSync: vi.fn((path: fs.PathOrFileDescriptor, options?: unknown) => {
      if (!windowsPath(path)) return (real.readFileSync as (...args: unknown[]) => unknown)(path, options)
      const text = files.get(String(path).toLowerCase())
      if (text === undefined) throw missing(path)
      return text
    }),
  }
})
/** What the login started, and the options it was started with: nothing runs. */
const spawned = vi.hoisted(() => [] as Array<{ file: string; args: readonly string[] }>)
const startOptions = vi.hoisted(() => [] as Array<{ windowsHide?: boolean }>)
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: vi.fn((file: string, args: readonly string[], options: { windowsHide?: boolean }) => {
    spawned.push({ file, args })
    startOptions.push(options)
    return {}
  }),
}))

/** npm's own shim (lib/windows/fixtures/npm-codex.cmd), as npm writes it for Codex. */
const SHIM = readFileSync(new URL('./windows/fixtures/npm-codex.cmd', import.meta.url), 'utf8')
const HOME = 'C:\\Users\\u'
/** Harness's own Node, on the search path; npm's shim runs its script under the node it finds there. */
const NODE = 'C:\\harness\\node.exe'
const put = (...paths: string[]): void => { for (const path of paths) files.set(path.toLowerCase(), path.endsWith('.cmd') ? SHIM : '') }

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  // The home as Node reads it on this host and on Windows.
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, HOME)
  vi.stubEnv('PATH', 'C:\\harness')
  put(NODE)
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.unstubAllEnvs()
  files.clear()
  spawned.length = 0
  startOptions.length = 0
})

const login = async (engine: 'claude' | 'codex') => (await import('./engineSignIn.js')).startEngineLogin(engine)

describe("an engine's login on Windows starts what a launch of the engine runs", () => {
  it('Codex npm installed for Harness: the script its .cmd shim runs, under node, never the sh shim beside it', async () => {
    const script = `${HOME}\\.local\\node_modules\\@openai\\codex\\bin\\codex.js`
    put(`${HOME}\\.local\\codex`, `${HOME}\\.local\\codex.cmd`, script)
    await login('codex')
    expect(spawned).toEqual([{ file: NODE, args: [script, 'login'] }])
  })

  it("Claude Code's own install: its .exe", async () => {
    put(`${HOME}\\.local\\bin\\claude.exe`)
    await login('claude')
    expect(spawned).toEqual([{ file: `${HOME}\\.local\\bin\\claude.exe`, args: ['auth', 'login', '--claudeai'] }])
  })

  it("Codex npm installed on the person's search path: the script its .cmd shim runs, under node", async () => {
    const npm = `${HOME}\\AppData\\Roaming\\npm`
    vi.stubEnv('PATH', `${npm};C:\\harness`)
    put(`${npm}\\codex`, `${npm}\\codex.cmd`, `${npm}\\node_modules\\@openai\\codex\\bin\\codex.js`)
    await login('codex')
    expect(spawned).toEqual([{ file: NODE, args: [`${npm}\\node_modules\\@openai\\codex\\bin\\codex.js`, 'login'] }])
  })
})

describe("an engine's login on Windows opens no console window", () => {
  // The daemon has no console of its own: a console program it starts without windowsHide gets a new one, which
  // flashes up as the phone starts a sign-in (docs/windows-rules.md, rule 1).
  it.each(['claude', 'codex'] as const)('%s: started hidden', async (engine) => {
    put(`${HOME}\\.local\\bin\\${engine}.exe`)
    await login(engine)
    // The flag alone: the options also carry the environment, which no failure should print.
    expect(spawned).toEqual([{ file: `${HOME}\\.local\\bin\\${engine}.exe`, args: expect.any(Array) }])
    expect(startOptions.map((options) => options.windowsHide)).toEqual([true])
  })
})
