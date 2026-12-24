/**
 * The one door to Codex: nothing else here starts it (codex-scan.spec.ts). A Codex runs from a pinned binary, in a home
 * of its own and an environment built from nothing, so neither it nor what it starts meets the account's Codex, its login
 * or the runner's variables.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync, closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnGroup, type Exit } from './agents.js'
import { isStub } from './codexFlags.js'
import { changedFault, folded, foreignFault, homeFiles, IN_SESSIONS, inSessions, SESSIONS, UNREADABLE, type HomeFiles } from './codexForeign.js'
import type { Staged } from './stage.js'

export const CODEX_VERSION = '0.180.0'

/** Where a Codex runs: every path real and absolute. */
export interface Place {
  home: string
  codexHome: string
  tmp: string
  zdotdir: string
  bin: string
  cwd: string
  gitconfig: string
  npmrc: string
  npmCache: string
  /** Codex's own git calls are confined. */
  gitDir: string
  /** What the runner put in CODEX_HOME: homeFiles, once it had. A place with none is asked only what changed as a run went
   *  on, and no run without a stub starts there. */
  staged?: HomeFiles
  /** The dial skill's name, its folder's in the home's skills (Staged.skillName). */
  skillName?: string
}

/** http://127.0.0.1:<port>, nothing else. `oauth`: it answers the refresh of a dummy login too. */
export interface Stub { base: string; oauth: boolean }

/** The door's no, with the exit code the runner ends in. */
export class Refused extends Error {
  override name = 'Refused'
  /** A refusal after a run has what the run did as its cause. */
  constructor(readonly exit: 2 | 3 | 6, message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

/** The account's own Codex homes and Harness folder, by name, folded. */
const OWN = /^\.(CODEX|HARNESS$)/
const THE_ACCOUNTS = "the account's home, its .codex* or its .harness"

/** The refusal where the pinned files are not what they were: a kind of its own, as it is no word against the home. */
export class CodexChanged extends Refused {
  constructor(did?: unknown) {
    super(6, 'codex changed', { cause: did })
  }
}

const HOST = 'codex-code-mode-host'
/** What 0.180.0's package keeps beside bin/, as codex-package.json names it (install-context/src/lib.rs:273 at rust-v0.180.0).
 *  Codex puts codex-path first on its own PATH and on each command's (arg0/src/lib.rs:487, core/src/tools/runtimes/mod.rs:128)
 *  and runs its rg (install-context/src/lib.rs:151); it starts a helper from codex-resources before the one beside it (:175). */
const PACKAGE = ['codex-package.json', 'codex-path', 'codex-resources']
const RG = 'codex-path/rg'

/** No such port is served, so nothing but loopback answers. */
const DEAD = 'http://127.0.0.1:9'

const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

// macOS checks a new 300 MB binary at its first start.
const VERSION_TIMEOUT_MS = 60_000
const PRODUCT_TIMEOUT_MS = 120_000
const SERVER_SAYS_MS = 30_000
const SERVER_ENDS_MS = 10_000

// As many as macOS follows in one path (MAXSYMLINKS).
const LINKS_MAX = 32

/** Why no Codex may run with this HOME and CODEX_HOME, or null. Both are read as text first, so a path that names one of
 *  the account's folders meets no filesystem call. The account is never $HOME, which a caller may set. */
export function placeFault(p: Pick<Place, 'home' | 'codexHome'>, account = userInfo().homedir): string | null {
  const paths = [['HOME', p.home], ['CODEX_HOME', p.codexHome]] as const
  for (const [name, path] of paths) {
    const fault = textFault(name, path, account)
    if (fault !== null) return fault
  }
  for (const [name, path] of paths) {
    try {
      const real = realOf(path, account)
      if (real === null) return `${name} leads to ${THE_ACCOUNTS}`
      if (insideGit(real)) return `${name} is inside a git work tree`
      const fault = name === 'CODEX_HOME' ? sessionsFault(real, account) : null
      if (fault !== null) return fault
    } catch {
      return `${name} cannot be resolved`
    }
  }
  return null
}

/** Why a rollout of this CODEX_HOME would have a path the Harness daemon knows a home by, or null: its real path is the
 *  home's, or where a link at sessions leads. */
function sessionsFault(codexHome: string, account: string): string | null {
  if (inSessions(codexHome)) return `CODEX_HOME ${IN_SESSIONS}`
  const link = join(codexHome, SESSIONS)
  if (!lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) return null
  let to: string | null
  try {
    to = realOf(link, account)
  } catch {
    // Codex writes nothing by a link to nothing.
    return null
  }
  if (to === null) return `${SESSIONS} in CODEX_HOME leads to ${THE_ACCOUNTS}`
  return inSessions(to) ? `${SESSIONS} in CODEX_HOME leads to a folder named ${SESSIONS}` : null
}

/** Why none of the place's other paths may be given to a Codex, or null. What is not there yet leads nowhere. */
function pathsFault(p: Place): string | null {
  const account = userInfo().homedir
  for (const name of ['cwd', 'tmp', 'zdotdir', 'bin', 'gitconfig', 'npmrc', 'npmCache'] as const) {
    const fault = textFault(name, p[name], account)
    if (fault !== null) return fault
    try {
      if (realOf(p[name], account) === null) return `${name} leads to ${THE_ACCOUNTS}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return `${name} cannot be resolved`
    }
  }
  return null
}

/** What a path's own text already tells. Types are not checked where the eval runs. */
function textFault(name: string, path: string, account: string): string | null {
  if (!path || !isAbsolute(path)) return `${name} is not an absolute path`
  const [first] = relative(folded(account), folded(path)).split('/')
  return first === '' || OWN.test(first!) ? `${name} is ${THE_ACCOUNTS}` : null
}

/** `path` with its links followed one by one, or null where it reaches the account's home or one of its own folders,
 *  which is seen before anything inside is touched. The home is known by its inode: the disk ignores case, and macOS names
 *  one folder twice (/Users is /System/Volumes/Data/Users). Throws for a path that leads nowhere. */
function realOf(path: string, account: string): string | null {
  const home = statSync(account)
  const isHome = (dir: string): boolean => same(statSync(dir), home)
  const left = path.split('/').filter(Boolean)
  let at = '/'
  let links = 0
  while (left.length > 0) {
    const name = left.shift()!
    if (OWN.test(folded(name)) && isHome(at)) return null
    const next = join(at, name)
    if (!lstatSync(next).isSymbolicLink()) {
      at = next
      continue
    }
    if (++links > LINKS_MAX) throw new Error('too many links')
    const target = readlinkSync(next)
    if (isAbsolute(target)) at = '/'
    left.unshift(...target.split('/').filter(Boolean))
  }
  return isHome(at) ? null : at
}

function same(a: { ino: number; dev: number }, b: { ino: number; dev: number }): boolean {
  return a.ino === b.ino && a.dev === b.dev
}

function insideGit(dir: string): boolean {
  if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return true
  return dir !== '/' && insideGit(dirname(dir))
}

/** What gitDir holds and nothing else: a folder's names, a file's text. A folder comes before what is in it, so none is
 *  read before it is known to be no link. */
const GIT_DIR: [string, string[] | string][] = [
  ['', ['.git']],
  ['.git', ['HEAD', 'config', 'objects', 'refs']],
  ['.git/HEAD', 'ref: refs/heads/main\n'],
  ['.git/config', '[core]\n\trepositoryformatversion = 0\n\tbare = false\n'],
  ['.git/objects', []],
  ['.git/refs', []],
]

/** Why the place's gitDir is not as it must be, or null. It is made when there is none. Beside the repo is none of the
 *  folders the agent may write, but for one that was there before. */
function gitDirFault(p: Place): string | null {
  const reached = "the run's git folder is not out of the agent's reach"
  const { gitDir } = p
  const root = dirname(p.cwd)
  // Types are not checked where the eval runs.
  if (!gitDir || resolve(gitDir) !== gitDir || dirname(gitDir) !== root) return reached
  const agents = (path: string): boolean => [p.cwd, p.tmp].some((dir) => holds(dir, path))
  try {
    if (realOf(root, userInfo().homedir) !== root || agents(root)) return reached
    if (!lstatSync(gitDir, { throwIfNoEntry: false })) makeGitDir(gitDir)
    else if (agents(gitDir)) return reached
  } catch {
    return reached
  }
  return asMade(gitDir) ? null : "the run's git folder is not as the door makes it"
}

function makeGitDir(gitDir: string): void {
  for (const [name, what] of GIT_DIR) {
    if (typeof what === 'string') writeFileSync(join(gitDir, name), what, { flag: 'wx' })
    else mkdirSync(join(gitDir, name), { mode: 0o700 })
  }
}

function asMade(gitDir: string): boolean {
  try {
    return GIT_DIR.every(([name, what]) => {
      const path = join(gitDir, name)
      const stat = lstatSync(path)
      return typeof what === 'string'
        ? stat.isFile() && stat.nlink === 1 && readFileSync(path, 'utf8') === what
        : stat.isDirectory() && JSON.stringify(readdirSync(path).sort()) === JSON.stringify(what)
    })
  } catch {
    return false
  }
}

/** Whether `path`, a real one, is `dir` or lies in it. By inode: the disk ignores case. */
function holds(dir: string, path: string): boolean {
  const at = statSync(dir)
  while (!same(lstatSync(path), at)) {
    if (path === '/') return false
    path = dirname(path)
  }
  return true
}

/** A Codex's whole environment, and so the one of all it starts: nothing of the runner's. */
export function doorEnv(p: Place, stub: Stub | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: p.home,
    CODEX_HOME: p.codexHome,
    TMPDIR: p.tmp,
    ZDOTDIR: p.zdotdir,
    SHELL: '/bin/zsh',
    PATH: [p.bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    LANG: 'en_US.UTF-8',
    TERM: 'dumb',
    LOGNAME: userInfo().username,
    GIT_CONFIG_GLOBAL: p.gitconfig,
    npm_config_userconfig: p.npmrc,
    npm_config_cache: p.npmCache,
    // As lib/stage.ts: the Command Line Tools keep git and make.
    DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
    // Codex's own git calls are confined.
    GIT_DIR: join(p.gitDir, '.git'),
    GIT_WORK_TREE: p.gitDir,
  }
  if (!stub) return env
  if (!isStub(stub.base)) throw new Refused(2, 'a stub is at http://127.0.0.1:<port>')
  Object.assign(env, { HTTPS_PROXY: DEAD, HTTP_PROXY: DEAD, ALL_PROXY: DEAD, NO_PROXY: '127.0.0.1,localhost' })
  // Where Codex sends a refresh before the issuer a login names, or else OpenAI's (login/src/auth/manager.rs:2031 at
  // rust-v0.180.0): a dummy login names none.
  if (stub.oauth) env.CODEX_REFRESH_TOKEN_URL_OVERRIDE = `${stub.base}/oauth/token`
  return env
}

/** Each file of the folder the pinned binary lies in, by name, or of its package, by its path there. `sha` is null for what is no
 *  file. */
type Pinned = Record<string, { real: string; sha: string | null }>

let pin: { path: string; files: Pinned; parts: Pinned } | null = null

/** Finds codex on the runner's PATH and pins it, with the helpers beside it, by real path and SHA-256. Once: a pin taken
 *  again would take a changed binary for the first. */
export function pinCodex(): void {
  if (pin) return
  const path = onPath()
  if (path === null) throw new Refused(2, 'codex was not found on PATH')
  // What it was installed in is opened to the agent, deeper than the account's home is denied.
  if (holds(userInfo().homedir, dirname(path))) throw new Refused(2, "codex lies in the account's home")
  // A script starts another program, whose bytes no pin has.
  if (!isProgram(path)) throw new Refused(2, 'codex is no program of its own')
  const files = readPinned(dirname(path))
  if (files === null) throw new Refused(2, 'the folder codex lies in cannot be read whole')
  // What Codex starts is the one beside it.
  if (!files[HOST]?.sha) throw new Refused(2, `${HOST} is not beside codex`)
  const parts = readPackage(dirname(dirname(path)))
  if (parts === null) throw new Refused(2, "codex's package cannot be read whole")
  pin = { path, files, parts }
}

/** Throws when anything in the pinned folder is not what it was: a file's bytes or real path, one added or gone. `did` is what a
 *  run did, as of homeNow. */
export function checkPin(did?: unknown): void {
  const { path, files, parts } = thePin()
  const now = [readPinned(dirname(path)), readPackage(dirname(dirname(path)))]
  if (JSON.stringify(now) !== JSON.stringify([files, parts])) throw new CodexChanged(did)
}

/** Of codex and its own helpers. Whatever else lies in its folder is pinned too, and may be the person's: no word of it is kept. */
export function codexShas(): Record<string, string> {
  const { path, files, parts } = thePin()
  const shas: [string, string | null | undefined][] = [[HOST, files[HOST]?.sha], [RG, parts[RG]?.sha], [basename(path), files[basename(path)]?.sha]]
  return Object.fromEntries(shas.flatMap(([name, sha]) => sha ? [[name, sha]] : []))
}

/** The folder Codex was installed in, which a profile that denies Homebrew opens again. */
export function codexTools(): string {
  return dirname(dirname(thePin().path))
}

/** Puts `<dir>/codex`, a link to the pinned binary. */
export function linkPinned(dir: string): void {
  symlinkSync(thePin().path, join(dir, 'codex'))
}

function thePin(): { path: string; files: Pinned; parts: Pinned } {
  if (!pin) throw new Refused(2, 'codex is not pinned')
  return pin
}

function onPath(): string | null {
  const account = userInfo().homedir
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!isAbsolute(dir)) continue
    try {
      const real = realOf(join(dir, 'codex'), account)
      if (real === null || !statSync(real).isFile()) continue
      accessSync(real, constants.X_OK)
      return real
    } catch {
      // None there, or none that runs.
    }
  }
  return null
}

/** Null when the folder cannot be read whole, or a file in it leads into the account's own folders, which nothing reads. */
function readPinned(folder: string): Pinned | null {
  try {
    return pinOf(folder, readdirSync(folder).sort(), false)
  } catch {
    return null
  }
}

/** The package's parts beside bin/, whole: one that is not there is named by nothing, so one put there later is a change. Null as
 *  readPinned. */
function readPackage(folder: string): Pinned | null {
  try {
    return pinOf(folder, PACKAGE.filter((name) => lstatSync(join(folder, name), { throwIfNoEntry: false })), true)
  } catch {
    return null
  }
}

/** Each of `names` in a folder, by its path there, and with `deep` what is in each of them that is a folder: a link to one has its
 *  path alone. */
function pinOf(folder: string, names: string[], deep: boolean): Pinned | null {
  const account = userInfo().homedir
  const files: Pinned = {}
  for (const name of names) {
    const real = realOf(join(folder, name), account)
    if (real === null) return null
    const stat = statSync(real)
    files[name] = { real, sha: stat.isFile() ? sha256(real) : null }
    if (!deep || !stat.isDirectory() || lstatSync(join(folder, name)).isSymbolicLink()) continue
    const inner = pinOf(folder, readdirSync(join(folder, name)).sort().map((one) => join(name, one)), true)
    if (inner === null) return null
    Object.assign(files, inner)
  }
  return files
}

/** Whether a file is a program of this Mac's, by its first word (MH_MAGIC_64). */
function isProgram(file: string): boolean {
  const word = Buffer.alloc(4)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, word)
  } finally {
    closeSync(fd)
  }
  return word.readUInt32LE() === 0xfeed_facf
}

/** In pieces: the binary is 304 MB. */
function sha256(file: string): string {
  const hash = createHash('sha256')
  const piece = Buffer.allocUnsafe(1 << 20)
  const fd = openSync(file, 'r')
  try {
    for (let read = readSync(fd, piece); read > 0; read = readSync(fd, piece)) hash.update(piece.subarray(0, read))
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

/** What `codex --version` says, asked in a home of its own, or null when it says none. It begins no session, so there is no
 *  rollout a daemon could know that home by, and no link at sessions: linkSessions is of a file that imports this one. */
export async function codexVersion(): Promise<string | null> {
  // Asked of the temp folder, so nothing is made in a place the door refuses.
  refuse(placeFault({ home: tmpdir(), codexHome: tmpdir() }))
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-version-')))
  let remove = true
  try {
    const at = (name: string): string => {
      mkdirSync(join(root, name))
      return join(root, name)
    }
    const [home, codexHome, tmp] = [at('home'), at('codex-home'), at('tmp')]
    const none = '/dev/null'
    const p: Place = {
      home, codexHome, tmp, zdotdir: home, bin: at('bin'), cwd: home, gitconfig: none, npmrc: none, npmCache: tmp, gitDir: join(root, 'git'),
    }
    const run = await runCut(['--version'], p, { base: DEAD, oauth: false }, root, VERSION_TIMEOUT_MS)
    return run.code === 0 ? /^codex-cli (\S+)$/m.exec(run.stdout)?.[1] ?? null : null
  } catch (error) {
    if (error instanceof Refused && error.exit === 6 && !(error instanceof CodexChanged)) {
      // Who was in that home may be there still.
      remove = false
      error.message += ` · left ${root}`
    }
    throw error
  } finally {
    if (remove) rmSync(root, { recursive: true, force: true })
  }
}

/** `codex exec`'s arguments; `thread` resumes a session, which takes no -C. */
export function execArgs(q: { cwd: string; prompt: string; thread: string | null }): string[] {
  const exec = ['exec', '--json', '--strict-config', '--dangerously-bypass-hook-trust']
  return q.thread === null ? [...exec, '-C', q.cwd, q.prompt] : [...exec, 'resume', q.thread, q.prompt]
}

/** Runs Codex on a stub and cuts it past its time, as Claude's runs are: with all it started, and all that works in
 *  `root`. A signal in the middle of a token's refresh can end the login, so only a run that can hold none is cut. */
export async function runCut(args: string[], p: Place, stub: Stub, root: string, timeoutMs: number): Promise<Exit> {
  const { codex, after } = ready(p)
  return after(cut([codex, ...args], p, stub, root, timeoutMs))
}

/** runCut inside an outer seatbelt, for a run with no tool call: Codex's own seatbelt cannot nest. */
export async function runSealed(args: string[], p: Place, stub: Stub, seatbelt: string, timeoutMs: number): Promise<Exit> {
  const { codex, after } = ready(p)
  return after(cut([SANDBOX_EXEC, '-p', seatbelt, codex, ...args], p, stub, p.cwd, timeoutMs))
}

/** Runs a child of the product's dial setup, which may start the pinned Codex (linkPinned), as runSealed runs Codex. What
 *  it changes in the home is what it is run for. */
export async function startProduct(bin: string, args: string[], p: Place, stub: Stub, seatbelt: string): Promise<Exit> {
  ready(p)
  return lookedAt(cut([SANDBOX_EXEC, '-p', seatbelt, bin, ...args], p, stub, p.cwd, PRODUCT_TIMEOUT_MS), checkPin)
}

async function cut([bin, ...args]: string[], p: Place, stub: Stub, root: string, timeoutMs: number): Promise<Exit> {
  onStub(stub)
  // Every process the person works with would be cut with the run.
  if (holds(root, realpathSync(userInfo().homedir))) throw new Refused(2, "the run's root holds the account's home")
  return spawnGroup(bin!, args, { root, repo: p.cwd, env: doorEnv(p, stub) } as Staged, timeoutMs)
}

export interface Held {
  pid: number
  startedAt: number
  /** Refused when the home is not as it was. */
  ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

/** Starts Codex in a session of its own and leaves it alone: no signal, no timeout, no kill list, and its output in two
 *  new files, so it goes on when the runner is gone. It may hold a login. Nothing is thrown once it was started: who it is would
 *  be known to nobody. */
export function startHeld(args: string[], p: Place, stub: Stub | null, files: { out: string; err: string }): Held {
  if (!stub && !p.staged) throw new Refused(2, 'a run with no stub is told what its home was staged with')
  const { codex, after } = ready(p)
  const env = doorEnv(p, stub)
  const fds: number[] = []
  try {
    // wx: an earlier run's output, or a link in its place, is never written through.
    for (const file of [files.out, files.err]) fds.push(openSync(file, 'wx', 0o600))
    const child = spawn(codex, args, { cwd: p.cwd, env, detached: true, stdio: ['ignore', fds[0]!, fds[1]!] })
    const ended = after(new Promise<Awaited<Held['ended']>>((done) => child.on('exit', (code, signal) => done({ code, signal }))))
    // A refusal nobody waits for is no reason to end the runner.
    ended.catch(() => {})
    return { pid: started(child), startedAt: Date.now(), ended }
  } finally {
    for (const fd of fds) {
      try {
        closeSync(fd)
      } catch {
        // What Codex writes it writes by its own.
      }
    }
  }
}

export interface Server {
  pid: number
  send(message: object): void
  next(): Promise<object>
  end(): Promise<void>
}

/** `codex app-server` on a stub, one JSON message a line. It ends when its input does, so also with the runner. */
export function startServer(p: Place, stub: Stub, seatbelt: string): Server {
  const { codex, after } = ready(p)
  onStub(stub)
  const child = spawn(SANDBOX_EXEC, ['-p', seatbelt, codex, 'app-server'], { cwd: p.cwd, env: doorEnv(p, stub), stdio: ['pipe', 'pipe', 'ignore'] })
  const pid = started(child)
  const ended = new Promise<void>((done) => child.on('exit', () => done()))
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  // A message to a server that is gone: next() says so.
  child.stdin.on('error', () => {})
  return {
    pid,
    send: (message) => {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    },
    next: async () => {
      let timer: NodeJS.Timeout | undefined
      const silence = new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error('codex app-server said nothing')), SERVER_SAYS_MS)
      })
      try {
        const line = await Promise.race([lines.next(), silence])
        if (line.done) throw new Error('codex app-server ended')
        return JSON.parse(line.value) as object
      } finally {
        clearTimeout(timer)
      }
    },
    end: async () => {
      child.stdin.end()
      const timer = setTimeout(() => child.kill('SIGKILL'), SERVER_ENDS_MS)
      await ended
      clearTimeout(timer)
      await after(ended)
    },
  }
}

/** Asked before every start: the place, the home, then, last of all, the pin. Gives the binary's path, which no other file
 *  knows, and what is asked of the home and of the pin once the run has ended. */
function ready(p: Place): { codex: string; after<T>(run: Promise<T>): Promise<T> } {
  refuse(placeFault(p))
  refuse(pathsFault(p))
  refuse(gitDirFault(p))
  const before = homeNow(p)
  checkPin()
  const look = (did: unknown): void => {
    homeNow(p, before, did)
    // The host starts late in a run, so what it was started from may be another by then.
    checkPin(did)
  }
  return { codex: thePin().path, after: (run) => lookedAt(run, look) }
}

/** What a run did, once it was looked at. A refusal there goes before the error of a run that failed: a home that is somebody's
 *  ends the pass. */
async function lookedAt<T>(run: Promise<T>, look: (did: T | undefined) => void): Promise<T> {
  let did: T | undefined
  try {
    did = await run
    return did
  } finally {
    look(did)
  }
}

/** The home's files as they are. Refused when one is not the runner's, or not as it was: a home is used by one runner alone.
 *  `did` is what the run did, where that is known, which a refusal after it keeps. */
function homeNow(p: Place, before?: HomeFiles, did?: unknown): HomeFiles {
  const foreign = p.staged ? foreignFault(p.codexHome, p.staged, p.skillName) : null
  if (foreign !== null) throw new Refused(6, foreign, { cause: did })
  let now: HomeFiles
  try {
    now = homeFiles(p.codexHome)
  } catch {
    throw new Refused(6, UNREADABLE, { cause: did })
  }
  const changed = before ? changedFault(before, now, p.skillName) : null
  if (changed !== null) throw new Refused(6, changed, { cause: did })
  return now
}

function refuse(fault: string | null): void {
  if (fault !== null) throw new Refused(2, fault)
}

/** Types are not checked where the eval runs, and doorEnv takes no stub for a run that holds a login. */
function onStub(stub: Stub): void {
  if (!stub) throw new Refused(2, 'a run that may be cut takes a stub')
}

/** The child's pid; what keeps a child from starting reaches its caller here, and never the process as a whole. */
function started(child: ReturnType<typeof spawn>): number {
  child.on('error', () => {})
  if (child.pid === undefined) throw new Error('codex did not start')
  return child.pid
}
