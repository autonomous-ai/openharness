/**
 * A daemon under test on Windows, with a stand-in dial (dialWindows.e2e.ts). `IsolatedDaemon` (daemon.ts) needs tmux,
 * zsh and Unix sockets, none of which Windows has, so this is a harness of its own, sealed the same way: a throwaway
 * root holds the profile, the data folder and every engine home; it is signed out, sets no hook up, names engines
 * and editors that are not there, and finds programs only in Windows' own folders, so nothing of the account it runs as
 * is read or changed.
 *
 * The dial: `HARNESS_SERIAL_BIN` names a program, so the serial stand-in (src/cable/__fixtures__/fakeHarnessSerial.mjs)
 * runs as one, the run's own `node.exe`. The daemon starts it as `node.exe watch`, `node.exe open COM77` and
 * `node.exe probe COM77`, and Node reads `watch`, `open` and `probe` as scripts in its working folder, which is the
 * daemon's: the home, whatever folder it was started in (lib/workingFolder.ts). Three one-line files there put their
 * name back in `argv` and run the stand-in. Its `open` carries the port to the `FakeDial` this
 * serves on a pipe of the run's (`FAKE_SERIAL_OPEN=bridge:`), and its `watch` says the person is at the screen, which
 * the dial's discovery waits for. No product code knows about any of it.
 *
 * The daemon runs from the run's bundle (`E2E_BUNDLE=1`, bundle.ts) and the pty host `HARNESS_PTY_BIN` names, both
 * required.
 *
 * The hand-check desk (scripts/windows-dial-e2e/desk.mts) starts it two more ways: on a real dial, through the signed
 * harness-serial.exe it names, sealed as here; and, for the VM's test user only, with that account's own profile,
 * engines, editors and apps, and Harness's folders kept in one folder of its own.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { NOTIFY_MODE_FILE } from '../../src/cable/notifyMode.js'
import { switchTo, writeVersionFolder } from '../../src/lib/windows/cliVersions.js'
import { daemonEnvironment } from '../../src/testing/daemonEnvironment.js'
import { artifactLog } from './artifacts.js'
import { CLI_ROOT, listeningPort, until } from './daemon.js'
import { SETTINGS } from './desk.js'
import { FakeDial } from './fakeDial.js'

const exec = promisify(execFile)

/** The profile's folder: spaces, Vietnamese letters, `'`, `&` and `%`, each of which a shell or a quoting rule could
 *  break (the plan's Review Focus 3). Every path the daemon is given is under it. */
export const PROFILE_NAME = "Nguyễn Văn A' & 100%"

const STAND_IN = join(CLI_ROOT, 'src', 'cable', '__fixtures__', 'fakeHarnessSerial.mjs')

export interface WindowsDaemonOptions {
  env?: Record<string, string>
  /** What `PORT` is set to; a free port when unset. */
  port?: number
  /**
   * Where Harness's folders are kept, in place of a throwaway root, and kept after `close`. The account's own profile,
   * engines, editors and apps are then used, and its hooks set up: the VM's test user only.
   */
  own?: string
  /** What the stand-in dial's greeting names (`appFilter: 'v1'`, …), as a firmware that speaks them does. */
  capabilities?: Record<string, string>
  /** Each piece of what the daemon prints, as it comes: its output, then its log (`log`). */
  onOutput?: (text: string) => void
  /** Run once Harness's folders are made, before the daemon starts: a sign-in put in place, or the stores an app keeps in
   *  the profile. `applications` is where a sealed daemon looks for the apps (`HARNESS_APPLICATIONS_DIR`), missing until
   *  this writes one; none with `own`, whose daemon looks for the account's own. What it throws is thrown back, and
   *  nothing is started. */
  prepare?: (folders: { auth: string; profile: string; applications?: string }) => void | Promise<void>
  /** Start from the run's bundle installed as this version, as the installer lays one out: only such a daemon updates. */
  installed?: string
}

/** A real dial on [port], run through [serialBin], a signed harness-serial.exe, in place of the stand-in. Always sealed. */
export interface RealDialOptions extends Omit<WindowsDaemonOptions, 'own' | 'capabilities'> {
  dial: { port: string; serialBin: string }
}

/** What a daemon of the account reads of its profile and apps, passed on as they are when it is not sealed (`own`).
 *  The engine homes too: a caller that names a throwaway one keeps the daemon's dial setup out of the account's own
 *  ~/.claude and ~/.codex, which it filled on the VM when they were dropped (2026-11-20). */
const ACCOUNT_NAMES = ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'USERNAME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']

/** The homes of a daemon of the account (`own`) on [profile]: what of ACCOUNT_NAMES [inherited] sets, and its hooks set up. */
export function ownHomes(profile: string, inherited: NodeJS.ProcessEnv): Record<string, string> {
  return { HOME: profile, ...Object.fromEntries(ACCOUNT_NAMES.flatMap((name) => inherited[name] ? [[name, inherited[name]!]] : [])), DISABLE_HOOK_INSTALL: 'false' }
}

export interface WindowsDaemon<Dial extends FakeDial | null = FakeDial> {
  dataDir: string
  /** The throwaway root, or the `own` folder. */
  root: string
  /** What `PORT` is set to: it names the daemon's pipe record. */
  port: number
  env: NodeJS.ProcessEnv
  dial: Dial
  /** `harness <args>` from the run's bundle, as a shell of this daemon's runs it. Its stderr also goes to the
   *  `harness-<port>.log` artifact. */
  harness(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }>
  /** Everything the daemon has printed so far: its output, and what this start wrote to its data folder's harness.log,
   *  where a Windows master not run in a terminal sends its lines and its children's (masterProcess.ts `windowsMaster`). */
  log(): string
  /** Started again, in the same folders and with the same environment, once a stop or [kill] has ended it. */
  start(): Promise<void>
  /** Its master and its core ended by pid at the same moment, as Task Manager ends one: ended alone, the master has its core
   *  stop in order and the core is started again. */
  kill(): Promise<void>
  close(): Promise<void>
}

/** A sealed daemon's PATH: Windows' own folders (cmd, taskkill, WMI's tools, PowerShell), never the account's, whose
 *  folders hold its own engines: an owner's `claude` found there would run `claude plugin` for a dial setup. */
export function sealedPath(systemRoot: string): string {
  return [win32.join(systemRoot, 'System32'), systemRoot, win32.join(systemRoot, 'System32', 'Wbem'), win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')].join(';')
}

/** A sealed root's profile and the folders in it a daemon's programs keep their state in, each named. */
function sealedHomes(root: string) {
  const profile = join(root, PROFILE_NAME)
  return {
    HOME: profile,
    USERPROFILE: profile,
    LOCALAPPDATA: join(profile, 'AppData', 'Local'),
    APPDATA: join(profile, 'AppData', 'Roaming'),
    TEMP: join(profile, 't'),
    TMP: join(profile, 't'),
    CLAUDE_PROJECTS_DIR: join(profile, '.claude', 'projects'),
    CODEX_HOME: join(profile, '.codex'),
  }
}

/**
 * What a program a desk starts beside its sealed daemon runs with (herdr, its panes, a stand-in engine in one): the
 * daemon's homes, Claude Code's named too, and of the account only what a program needs to start (daemonEnvironment),
 * its PATH among it. Started with the account's profile, herdr put its Codex hook into the owner's ~/.codex (the Dell,
 * 2026-11-20); with these, what it and its panes set up stays in the root, beside the daemon that finds them there.
 */
export function besideEnvironment(root: string, inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const homes = sealedHomes(root)
  return daemonEnvironment(inherited, { ...homes, CLAUDE_CONFIG_DIR: join(homes.USERPROFILE, '.claude') })
}

/** How long a close waits for a daemon taskkill was sent to. */
const KILLED_WAIT_MS = 15_000

/** [exited] within [ms]: a daemon taskkill did not end (a process Windows cannot end, a pid it refused) is named,
 *  never waited for forever. */
export async function endedWithin(exited: Promise<void>, ms: number, pid: number | undefined): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the daemon (pid ${pid}) did not end in ${ms / 1000} s after taskkill`)), ms)
  })
  try {
    await Promise.race([exited, late])
  } finally {
    clearTimeout(timer)
  }
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  await new Promise<void>((done) => server.close(() => done()))
  if (!address || typeof address === 'string') throw new Error('no free port')
  return address.port
}

export function startWindowsDaemon(options?: WindowsDaemonOptions): Promise<WindowsDaemon>
export function startWindowsDaemon(options: RealDialOptions): Promise<WindowsDaemon<null>>
export async function startWindowsDaemon(options: WindowsDaemonOptions | RealDialOptions = {}): Promise<WindowsDaemon<FakeDial | null>> {
  const bundle = process.env.E2E_BUNDLE_PATH
  if (!bundle) throw new Error('E2E_BUNDLE_PATH is not set: run with E2E_BUNDLE=1 through vitest.e2e.windows.config.ts')
  const ptyHost = process.env.HARNESS_PTY_BIN
  if (!ptyHost) throw new Error('HARNESS_PTY_BIN is not set: name the harness-pty.exe built from pty/')

  const real = 'dial' in options ? options.dial : null
  const own = 'own' in options ? options.own : undefined
  const root = own ?? mkdtempSync(join(tmpdir(), 'harness-dial-win-'))
  // The stand-in's files this start wrote: with `own` they are in the account's home, and taken out of it.
  const standIns: string[] = []
  const discard = (): void => {
    for (const file of standIns) rmSync(file, { force: true })
    if (!own) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  const sealed = sealedHomes(root)
  const profile = own ? process.env.USERPROFILE ?? homedir() : sealed.USERPROFILE
  // Harness's folders are where they are on a person's computer, the profile's `.harness`, unless they are kept in `own`.
  const harnessDir = own ?? join(profile, '.harness')
  const dirs = {
    data: join(harnessDir, 'data'), runtime: join(harnessDir, 'runtime'), auth: join(harnessDir, 'auth'),
    dsh: join(harnessDir, 'dsh'), routes: join(harnessDir, 'hook-routes'), devices: join(harnessDir, 'devices'), work: join(root, 'work'),
    pty: join(harnessDir, 'pty'),
  }
  for (const dir of [...Object.values(dirs), ...(own ? [] : Object.values(sealed))]) mkdirSync(dir, { recursive: true })
  // Notifications on All in a throwaway root: the tests were written for it, and Needs you, the default since #4906, is
  // set by the tests that want it. An `own` folder keeps the account's setting.
  if (!own) writeFileSync(join(dirs.data, NOTIFY_MODE_FILE), '{"mode":"full"}\n')
  const endpoint = `\\\\.\\pipe\\harness-e2e-${randomBytes(8).toString('hex')}`
  const missing = join(root, 'missing')
  // The account's own ChatGPT is a Store package, which a sealed daemon would ask Windows for: a folder of the root stands
  // in for it (chatGptPlaces, cable/hosts/appPlaces.ts).
  const applications = join(root, 'Applications')
  const systemRoot = process.env.SystemRoot
  if (!own && !systemRoot) throw new Error('SystemRoot is not set: a sealed daemon finds programs only in its folders')
  // The profile, every engine home and every editor: the root's, which name engines and editors that are not there, or
  // the account's own.
  const homes: Record<string, string> = own
    ? ownHomes(profile, process.env)
    : {
        ...sealed,
        DISABLE_HOOK_INSTALL: 'true',
        CLAUDE_PATH: join(missing, 'claude.exe'),
        CODEX_PATH: join(missing, 'codex.exe'),
        HARNESS_VSCODE_BIN: join(missing, 'code.cmd'),
        HARNESS_CURSOR_BIN: join(missing, 'cursor.cmd'),
        HARNESS_APPLICATIONS_DIR: applications,
        PATH: sealedPath(systemRoot!),
      }
  // The stand-in dial, found on its own port and served through the stand-in for harness-serial.exe; or a real one, on
  // the port named and through the harness-serial.exe named.
  const dialEnv: Record<string, string> = real
    ? { HARNESSD_TEST_DIAL_PORT: real.port, HARNESS_SERIAL_BIN: real.serialBin }
    : {
        HARNESSD_TEST_DIAL_PORT: 'COM77',
        HARNESS_SERIAL_BIN: process.execPath,
        FAKE_SERIAL_LINES: JSON.stringify([JSON.stringify({ console: true, ports: [] })]),
        FAKE_SERIAL_OPEN: `bridge:${endpoint}`,
      }
  const port = options.port ?? await freePort()
  let script = bundle
  // Sealed, the account's PATH goes whatever its capitals (cmd hands a child `Path`): the root's alone is left.
  const inherited = own ? process.env : Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'))
  const env = daemonEnvironment(inherited, {
    NODE_ENV: 'test',
    ...homes,
    PORT: String(port),
    // A bridge port of its own, never the account's daemon's (daemon.ts says why).
    HARNESS_CONNECTIONS_PORT: '0',
    ADAPTER_DATA_DIR: dirs.data,
    ADAPTER_RUNTIME_DIR: dirs.runtime,
    ADAPTER_COMPUTER_ID_FILE: join(root, 'computer-id'),
    HARNESS_AUTH_DIR: dirs.auth,
    HARNESS_DEVICES_DIR: dirs.devices,
    DSH_DIR: dirs.dsh,
    HARNESS_HOOK_ROUTES_DIR: dirs.routes,
    HARNESS_PTY_BIN: ptyHost,
    // Named, not left to the profile: with `own` the profile is the account's, whose pty home the real Harness's host
    // serves, and `close` ends this home's host.
    HARNESS_PTY_DIR: dirs.pty,
    // Signed out, and alone: nothing reaches beyond the machine.
    BACKEND_WS_URL: 'ws://127.0.0.1:9',
    WEB_URL: 'http://127.0.0.1:9',
    HARNESS_STORE_CATALOG_URL: 'http://127.0.0.1:9/catalog.json',
    ADAPTER_UPDATE_DISABLE: 'true',
    ANALYTICS_ENABLED: 'false',
    DISABLE_GRID_INSTALL: 'true',
    CABLE_DISABLE: 'false',
    ...dialEnv,
    ...options.env,
    // The dial is never flashed: after the caller's own, so nothing turns it off.
    CABLE_FW_DISABLE: 'true',
  })

  try {
    if (!real) {
      const standIn = JSON.stringify(pathToFileURL(STAND_IN).href)
      for (const mode of ['watch', 'open', 'probe']) {
        // In the daemon's home, the profile; a file of the name already there (the account's, with `own`) is never
        // written over.
        const file = join(profile, `${mode}.js`)
        writeFileSync(file, `process.argv.splice(2, 0, ${JSON.stringify(mode)}); import(${standIn})\n`, { flag: 'wx' })
        standIns.push(file)
      }
    }
    await options.prepare?.({ auth: dirs.auth, profile, applications: own ? undefined : applications })
    if (options.installed) {
      const cliDir = join(harnessDir, 'cli')
      script = join(writeVersionFolder(cliDir, options.installed, readFileSync(bundle), readFileSync(join(dirname(bundle), 'notify.mjs'))), 'cli.js')
      switchTo(cliDir, options.installed)
    }
  } catch (error) {
    discard()
    throw error
  }
  const dial = real ? null : await FakeDial.listen(endpoint, { settings: SETTINGS, keepsSettings: true, capabilities: 'capabilities' in options ? options.capabilities : undefined })
  let output = ''
  const logName = `daemon-${port}.log`
  const logFile = join(dirs.data, 'harness.log')
  // From where the log ends now: an `own` folder's log holds earlier runs, whose ready lines are not this start's.
  let logAt = (() => { try { return statSync(logFile).size } catch { return 0 } })()
  let child!: ChildProcess
  let exited!: Promise<void>
  const take = (text: string): void => {
    output += text
    artifactLog(logName, text)
    options.onOutput?.(text)
  }
  // The master's output is not a terminal here, so on Windows it says only its first line there and writes the rest,
  // its children's lines among them, to harness.log (masterProcess.ts `windowsMaster`): the log is followed. A decoder,
  // since a read can end inside a character of the profile's name.
  const decoder = new StringDecoder('utf8')
  const follow = (): void => {
    let fd: number
    try { fd = openSync(logFile, 'r') } catch { return } // not written yet
    try {
      // Trimmed by the master (master.ts `trimLogEvery`): followed from its new end.
      logAt = Math.min(logAt, fstatSync(fd).size)
      const chunk = Buffer.alloc(64 * 1024)
      for (let read; (read = readSync(fd, chunk, 0, chunk.length, logAt)) > 0; logAt += read) {
        const text = decoder.write(chunk.subarray(0, read))
        if (text) take(text)
      }
    } finally {
      closeSync(fd)
    }
  }
  const following = setInterval(follow, 100)

  const harness = (args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> => new Promise((resolve, reject) => {
    const run = spawn(process.execPath, [bundle, ...args], { cwd: dirs.work, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    run.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    run.stderr!.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderr += text
      artifactLog(`harness-${port}.log`, text)
    })
    const timer = setTimeout(() => run.kill(), 60_000)
    run.once('error', (error) => { clearTimeout(timer); reject(error) })
    run.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })

  const close = async (): Promise<void> => {
    try {
      if (child.exitCode === null && child.signalCode === null) {
        await harness(['stop']).catch(() => null)
        const stopped = await Promise.race([exited.then(() => true), new Promise<boolean>((done) => setTimeout(() => done(false), 15_000))])
        if (!stopped) {
          // What a stop did not end: the master and its whole tree, the core and the services under it.
          await exec('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).catch(() => null)
          await endedWithin(exited, KILLED_WAIT_MS, child.pid)
        }
      }
    } finally {
      clearInterval(following)
      follow()
    }
    // The terminal host outlives the daemon by design, as tmux does (ptyHost/launch.ts), and holds its lock in the pty
    // home, so the root cannot be removed while it runs. It is ended as `harness uninstall` ends it: its panes, then a
    // shutdown, and only a process proven to serve this home is ended by its pid. Loaded here, as daemon.ts loads
    // what reads config/env.ts.
    const { endPtyHosts, ptyHostsDeps } = await import('../../src/lib/uninstall/ptyHosts.js')
    const left = (await endPtyHosts(ptyHostsDeps(dirs.pty))).filter((host) => host.how === 'left')
    await dial?.close()
    if (left.length) throw new Error(`the terminal host of ${dirs.pty} was left running: ${left.map((host) => `pid ${host.pid}, ${host.detail}`).join('; ')}`)
    discard()
  }

  const start = async (): Promise<void> => {
    follow()
    const from = output.length
    const said = (): string => output.slice(from)
    // On Windows a start keeps the whole environment it is given (lib/startEnvironment.ts): no env file is needed.
    child = spawn(process.execPath, [script, 'start', '-f'], { cwd: dirs.work, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    child.stdout!.on('data', (chunk: Buffer) => take(chunk.toString('utf8')))
    child.stderr!.on('data', (chunk: Buffer) => take(chunk.toString('utf8')))
    exited = new Promise<void>((done) => child.once('exit', () => done()))
    const died = exited.then((): never => {
      follow()
      throw new Error(`the daemon exited while starting:\n${said().slice(-4000)}`)
    })
    died.catch(() => {}) // observed below while starting; afterwards an exit is the test's business
    await Promise.race([
      died,
      (async () => {
        await until('the daemon to answer on its port', async () => {
          const at = listeningPort(said())
          if (at === null) throw new Error('the daemon has not said which port it listens on yet')
          const response = await fetch(`http://127.0.0.1:${at}/api/health`, { signal: AbortSignal.timeout(5_000) })
          return response.ok
        }, 90_000, 200)
        await until('the daemon to finish starting', () => /\[cli\] ready/.test(said()), 60_000, 100)
      })(),
    ])
  }
  const kill = async (): Promise<void> => {
    const core = Number([...output.matchAll(/core ready \(pid (\d+)\)/g)].at(-1)![1])
    for (const pid of [core, child.pid!]) process.kill(pid)
    await exited
    await until('the core to be gone', () => { try { process.kill(core, 0); return false } catch { return true } }, KILLED_WAIT_MS)
  }

  try {
    await start()
  } catch (error) {
    // Both, when closing fails too: what it left (a folder held open) must not hide why the start failed.
    const closing = await close().then(() => null, (failure: unknown) => failure)
    if (closing) throw new AggregateError([error, closing], `${String(error)}\nand closing failed: ${String(closing)}`)
    throw error
  }
  return { dataDir: dirs.data, root, port, env, dial, harness, log: () => output, start, kill, close }
}
