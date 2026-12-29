// The phone's sign-in on Windows, run on any OS: the platform win32, node:path win32's, and Windows-shaped paths over a fake
// file system, as kit/launchExecutable.windows.spec.ts tests a launch's search. The login starts what a launch of its engine
// runs: the engine's .exe, or the script npm's .cmd shim runs, under node; never the sh script npm writes beside the shim,
// which nothing on Windows runs (#5390). engineSignIn.windows.real.spec.ts starts one on real Windows.
import type * as fs from 'node:fs'
import type * as nodePath from 'node:path'
import type { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import type { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ProcessRow } from './processTable.js'
import { windowsProcessRows } from './windows/processTable.js'
import { endProcessTree } from './windows/treeKill.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

/** The fake file system: each file's text by its path in lower case, as Windows reads a name in any case. */
const files = new Map<string, string>()
/** Of those, the links, each one's target by its path in lower case: a Store app's alias is one into WindowsApps
 *  (lib/windows/storeAppAlias.ts). */
const links = new Map<string, string>()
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
    // The folder Claude Code's BROWSER writes into, and the `.cmd` that is its BROWSER (#5460): the fake's too, in the
    // temporary folder this spec gives (TMPDIR).
    mkdtempSync: vi.fn((prefix: string, options?: unknown) => {
      if (!windowsPath(prefix)) return (real.mkdtempSync as (...args: unknown[]) => unknown)(prefix, options)
      files.set(`${prefix}000000`.toLowerCase(), '')
      return `${prefix}000000`
    }),
    writeFileSync: vi.fn((path: fs.PathOrFileDescriptor, data: unknown, options?: unknown) => {
      if (!windowsPath(path)) return (real.writeFileSync as (...args: unknown[]) => unknown)(path, data, options)
      files.set(String(path).toLowerCase(), String(data))
    }),
    rmSync: vi.fn((path: fs.PathLike, options?: fs.RmOptions) => {
      if (!windowsPath(path)) return real.rmSync(path, options)
      for (const name of [...files.keys()]) if (name === String(path).toLowerCase() || name.startsWith(`${String(path).toLowerCase()}\\`)) files.delete(name)
    }),
    readFileSync: vi.fn((path: fs.PathOrFileDescriptor, options?: unknown) => {
      if (!windowsPath(path)) return (real.readFileSync as (...args: unknown[]) => unknown)(path, options)
      const text = files.get(String(path).toLowerCase())
      if (text === undefined) throw missing(path)
      return text
    }),
    lstatSync: vi.fn((path: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (!windowsPath(path)) return real.lstatSync(path, options)
      if (!files.has(String(path).toLowerCase())) throw missing(path)
      return { isSymbolicLink: () => links.has(String(path).toLowerCase()) }
    }),
    readlinkSync: vi.fn((path: fs.PathLike, options?: fs.EncodingOption) => {
      if (!windowsPath(path)) return real.readlinkSync(path, options)
      const target = links.get(String(path).toLowerCase())
      if (target === undefined) throw Object.assign(new Error(`EINVAL: ${String(path)}`), { code: 'EINVAL' })
      return target
    }),
  }
})
/** What the login started, and the options it was started with: nothing runs. */
const spawned = vi.hoisted(() => [] as Array<{ file: string; args: readonly string[] }>)
const startOptions = vi.hoisted(() => [] as Array<{ windowsHide?: boolean; env?: NodeJS.ProcessEnv }>)
/** Each process started, as a stand-in that runs until it is ended, its pid 4321 on. */
type Child = EventEmitter & { pid: number; stdin: PassThrough; stdout: PassThrough; stderr: PassThrough
  exitCode: number | null; signalCode: NodeJS.Signals | null; kill: ReturnType<typeof vi.fn> }
const children = vi.hoisted(() => [] as Child[])
vi.mock('node:child_process', async (original) => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  return {
    ...await original<typeof import('node:child_process')>(),
    spawn: vi.fn((file: string, args: readonly string[], options: { windowsHide?: boolean; env?: NodeJS.ProcessEnv }) => {
      spawned.push({ file, args })
      startOptions.push(options)
      const child = Object.assign(new EventEmitter(), { pid: 4321 + children.length, stdin: new PassThrough(), stdout: new PassThrough(),
        stderr: new PassThrough(), exitCode: null, signalCode: null, kill: vi.fn() })
      children.push(child)
      return child
    }),
  }
})
// The Windows tree kill, watched and never run on this computer: a spec reads which pid an ended sign-in ended.
vi.mock('./windows/treeKill.js', async (original) => ({
  ...await original<typeof import('./windows/treeKill.js')>(), endProcessTree: vi.fn(async () => 'sent' as const),
}))
// Windows' process table, as a spec gives it: never read from a host.
vi.mock('./windows/processTable.js', async (original) => ({
  ...await original<typeof import('./windows/processTable.js')>(), windowsProcessRows: vi.fn(async () => null),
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
  // The temporary folder, as this host names it and as Windows does: what a login writes there is the fake's.
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, 'C:\\Temp')
  put(NODE)
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.unstubAllEnvs()
  files.clear()
  links.clear()
  spawned.length = 0
  startOptions.length = 0
  children.length = 0
})

const login = async (engine: 'claude' | 'codex') => (await import('./engineSignIn.js')).startEngineLogin(engine)

describe("an engine's login on Windows starts what a launch of the engine runs", () => {
  it('Codex npm installed for Harness: the script its .cmd shim runs, under node, never the sh shim beside it', async () => {
    const script = `${HOME}\\.local\\node_modules\\@openai\\codex\\bin\\codex.js`
    put(`${HOME}\\.local\\codex`, `${HOME}\\.local\\codex.cmd`, script)
    await login('codex')
    expect(spawned).toEqual([{ file: NODE, args: [script, 'login'] }])
  })

  // #5460: Claude Code hands BROWSER its localhost page on Windows too; BROWSER is a `.cmd` that writes the command line it
  // was run by. Codex's BROWSER is set on Linux alone.
  it("Claude Code's login has a .cmd for BROWSER, that writes its command line; Codex's has none", async () => {
    // This process's own BROWSER, which would pass through as a person's does, is taken away.
    vi.stubEnv('BROWSER', undefined)
    put(`${HOME}\\.local\\bin\\claude.exe`, `${HOME}\\.local\\bin\\codex.exe`)
    const claude = await login('claude')
    const folder = 'C:\\Temp\\harness-claude-sign-in-000000'
    expect(startOptions[0]!.env).toMatchObject({ BROWSER: `${folder}\\browser.cmd`, HARNESS_SIGN_IN_PAGE: `${folder}\\page` })
    expect(files.get(`${folder}\\browser.cmd`.toLowerCase())).toBe('@echo off\r\nsetlocal DisableDelayedExpansion\r\n'
      + 'set "page=%HARNESS_SIGN_IN_PAGE%"\r\nsetlocal EnableDelayedExpansion\r\n>"!page!.tmp" echo(!CMDCMDLINE!\r\n'
      + 'move /y "!page!.tmp" "!page!" >nul\r\n')
    expect(claude.page?.()).toBeNull()
    files.set(`${folder}\\page`.toLowerCase(), 'C:\\WINDOWS\\system32\\cmd.exe /c C:\\Temp\\browser.cmd "https://claude.com/x?a=1&b=2"\r\n')
    expect(claude.page?.()).toBe('https://claude.com/x?a=1&b=2')
    claude.done()
    expect([...files.keys()].filter((name) => name.startsWith('c:\\temp\\'))).toEqual([])
    const codex = await login('codex')
    expect(startOptions[1]!.env?.BROWSER).toBeUndefined()
    expect(codex.page).toBeUndefined()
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

describe("an engine's login on Windows starts neither a Store app's alias nor a bare name", () => {
  // A Store app's alias is no engine, as a launch finds (docs/windows-rules.md): older Claude desktop apps registered
  // `claude.exe`. And `spawn` looks for a bare name in the working folder before the search path.
  const WINDOWS_APPS = `${HOME}\\AppData\\Local\\Microsoft\\WindowsApps`
  const alias = (engine: string): void => {
    const path = `${WINDOWS_APPS}\\${engine}.exe`.toLowerCase()
    files.set(path, '')
    links.set(path, `C:\\Program Files\\WindowsApps\\App_1.0.0.0_x64__8wekyb3d8bbwe\\${engine}.exe`)
  }
  const NOT_INSTALLED = { claude: 'Claude Code isn\'t installed on this computer.', codex: 'Codex isn\'t installed on this computer.' }

  it.each(['claude', 'codex'] as const)("%s with a Store app's alias on the search path alone: not installed, nothing starts", async (engine) => {
    vi.stubEnv('PATH', `${WINDOWS_APPS};C:\\harness`)
    alias(engine)
    await expect(login(engine)).rejects.toThrow(NOT_INSTALLED[engine])
    expect(spawned).toEqual([])
  })

  it.each(['claude', 'codex'] as const)('%s found nowhere: not installed, never its bare name', async (engine) => {
    await expect(login(engine)).rejects.toThrow(NOT_INSTALLED[engine])
    expect(spawned).toEqual([])
  })

  it("Codex past a Store app's alias, npm's shim later on the search path: the script that shim runs, under node", async () => {
    const npm = `${HOME}\\AppData\\Roaming\\npm`
    vi.stubEnv('PATH', `${WINDOWS_APPS};${npm};C:\\harness`)
    alias('codex')
    put(`${npm}\\codex.cmd`, `${npm}\\node_modules\\@openai\\codex\\bin\\codex.js`)
    await login('codex')
    expect(spawned).toEqual([{ file: NODE, args: [`${npm}\\node_modules\\@openai\\codex\\bin\\codex.js`, 'login'] }])
  })

  it.each(['claude', 'codex'] as const)('%s: the sign-in says so in a fixed line, and its log names the line', async (engine) => {
    const logged: string[] = []
    const { EngineSignIns } = await import('./engineSignIn.js')
    const signIns = new EngineSignIns(undefined, vi.fn(), Date.now, () => {}, () => {}, (line) => { logged.push(line) })
    expect(await signIns.read({ operationId: 'op1', engine })).toEqual({ error: 'ENGINE_UNAVAILABLE', detail: NOT_INSTALLED[engine] })
    expect(logged).toEqual([`[engine-sign-in] ${engine} · not started · ${engine}NotInstalled`])
    expect(spawned).toEqual([])
  })
})

describe("a sign-in on Windows ends its engine's whole tree", () => {
  // A kill there is TerminateProcess of one process: what it started, an engine's own program behind a wrapper with its
  // login server on 127.0.0.1, ends with it only where that wrapper ties it so. So what a sign-in ends, its tree ends, as
  // a launch's engine does (lib/ptyHostBackend.ts).
  type SignIns = InstanceType<typeof import('./engineSignIn.js').EngineSignIns>
  const tick = () => new Promise((resolve) => { setImmediate(resolve) })
  const signInsHere = async (): Promise<SignIns> =>
    new (await import('./engineSignIn.js')).EngineSignIns(undefined, vi.fn(), Date.now, () => {}, () => {}, () => {})
  const ask = (signIns: SignIns, operationId: string) => signIns.read({ operationId, engine: 'codex' })

  beforeEach(() => {
    vi.mocked(endProcessTree).mockClear()
    put(`${HOME}\\.local\\bin\\codex.exe`)
  })

  it.each<[string, (signIns: SignIns, child: Child) => Promise<unknown>]>([
    ['its page refused', async (signIns, child) => {
      child.stderr.write('navigate to this URL to authenticate:\n\nhttps://evil.example/oauth/authorize\n')
      await tick()
      expect(await ask(signIns, 'op1')).toMatchObject({ error: 'SIGN_IN_FAILED' })
    }],
    ['replaced by another', (signIns) => ask(signIns, 'op2')],
  ])('%s: its tree, never a kill of its process alone', async (_, ends) => {
    const signIns = await signInsHere()
    await ask(signIns, 'op1')
    const [child] = children
    await ends(signIns, child!)
    expect(vi.mocked(endProcessTree).mock.calls).toEqual([[4321, expect.objectContaining({ self: process.pid })]])
    expect(child!.kill).not.toHaveBeenCalled()
  })

  /** A replaced sign-in's tree end, run for real on [table], and what it ended in order: by pid, or by the child's own
   *  handle. [exited]: the child exits as its table is read. */
  async function endedOn(table: ProcessRow[], exited = false): Promise<string[]> {
    const signIns = await signInsHere()
    await ask(signIns, 'op1')
    const [child] = children
    await ask(signIns, 'op2')
    const ended: string[] = []
    const byPid = vi.spyOn(process, 'kill').mockImplementation((pid) => { ended.push(`pid ${pid}`); return true })
    onTestFinished(() => { byPid.mockRestore() })
    child!.kill.mockImplementation((signal: string) => { ended.push(`child ${signal}`); return true })
    const [[pid, deps]] = vi.mocked(endProcessTree).mock.calls
    vi.mocked(windowsProcessRows).mockImplementationOnce(async () => {
      if (exited) child!.exitCode = 1
      return table
    })
    const real = await vi.importActual<typeof import('./windows/treeKill.js')>('./windows/treeKill.js')
    await real.endProcessTree(pid!, deps!)
    return ended
  }
  const row = (pid: number, parentPid: number, started: number): ProcessRow =>
    ({ pid, parentPid, executable: 'codex.exe', startMarker: `w:${started}`, args: '' })

  it('what its process started first, then its process, by its own handle', async () => {
    expect(await endedOn([row(4321, 1, 100), row(4400, 4321, 200)])).toEqual(['pid 4400', 'child SIGKILL'])
  })

  // Until Node has seen it exit, Windows gives its pid to no other process; once it has, its pid, and the parent pid of
  // what it started, can be another's.
  it('one that exited as its table was read: its process alone, by its handle', async () => {
    expect(await endedOn([row(4321, 1, 100), row(4400, 4321, 200)], true)).toEqual(['child SIGKILL'])
  })
})
