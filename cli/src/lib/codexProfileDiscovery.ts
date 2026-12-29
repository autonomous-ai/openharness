/**
 * Finds references to Codex state folders, without executing a shell or reading a sign-in. This is
 * a bounded reader of literal shell configuration, not a shell interpreter: computed paths remain
 * available through explicit linking (see `codexProfiles.ts`).
 *
 * One reader, with each platform's sources (#5399). Codex reads one thing, the CODEX_HOME variable (else
 * `~/.codex`, `%USERPROFILE%\.codex` on Windows), so a second home is named where that variable is set: on a Mac or
 * Linux in shell startup files and shell scripts on PATH; on Windows in `.cmd`, `.bat` and `.ps1` wrappers on Path
 * and in PowerShell profiles. Every file is data: only a literal CODEX_HOME is taken, and nothing is ever run.
 *
 * Ported from the Flutter desktop app's `lib/core/codex_profile_discovery.dart` (this is the "get
 * data" half of the feature moving down onto the machine the agent will actually launch on, so it
 * works for a remote machine too — see `codex_profiles_list` in accounts/profileLists.ts).
 *
 * Every read is async and the 3 s bound is a timer, because the scan runs in daemon processes, the
 * core's among them: read synchronously, one `readSync` stalled 12 s held an answer 12,133 ms, and
 * a 100 ms timer beside it fired at 12,012 ms, every agent's terminal blocked with it (#5388). Reads
 * go one at a time, so a scan stuck on one holds one of libuv's 4 threadpool threads, never more. So asks share the
 * scan under way for their key, a scan cut off at its bound is not restarted until it settles, and at most
 * [MAX_SCANS] are in flight: stuck scans never take the whole pool, and every ask answers within 3 s of its arrival.
 */

import { access, open, readdir, realpath, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { homeIsAbsolute } from '../engines/kit/homeAdoption.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { errorKind } from './log.js'

const MAX_FILE_BYTES = 64 * 1024
// Files opened, each one counted: a file read again (sourced after a refusal as a command) counts again.
const MAX_FILES = 256
const MAX_ENTRIES = 512
const MAX_DEPTH = 4
// More is no one's profiles but a file's own making, and each found path costs its caller a stat and a realpath.
const MAX_PATHS = 64
const TIMEOUT_MS = 3_000
// A stuck read holds one of libuv's 4 threadpool threads until it returns; a scan past its bound still counts until then.
const MAX_SCANS = 2
// Keys whose newest listing is kept, for an ask over MAX_SCANS: the oldest is dropped.
const NEWEST_KEYS = 8
// Any execute bit (owner/group/other) — same test as Dart's `stat.mode & 0x49`.
const ANY_EXEC_MODE = 0o111
const DATA_FILE_RE = /\.(?:jsonl?|toml|sqlite3?|db)$/i
const SHEBANG_RE = /^#![^\n]*\b(?:ba|z|fi|da|k)?sh\b/

export interface CodexProfileDiscoveryOptions {
  home: string
  environment: Record<string, string>
  /** Whose sources to read: the host's, or in a spec Windows' on any OS. */
  platform?: NodeJS.Platform
}

/** The file calls discovery makes: `node:fs/promises`'s, or a spec's. */
export interface DiscoveryFs {
  readdir(path: string): Promise<string[]>
  stat(path: string): Promise<{ isFile(): boolean; size: number; mode: number }>
  realpath(path: string): Promise<string>
  access(path: string): Promise<void>
  open(path: string, flags: 'r'): Promise<DiscoveryFile>
}

export interface DiscoveryFile {
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

export interface DiscoveryDeps {
  fs: DiscoveryFs
}

/** What a scan found. `complete` is false when its bound or a failure cut it off; `read` counts its calls. */
export interface DiscoveredProfiles {
  paths: Set<string>
  complete: boolean
  read: { folders: number; files: number }
}

const NODE_FS: DiscoveryFs = { readdir: (path) => readdir(path), stat, realpath: (path) => realpath(path), access, open }

interface Scan {
  discovery: CodexProfileDiscovery
  answer: Promise<DiscoveredProfiles>
}

/** The unsettled scans, by key: one past its bound stays here until its stuck read returns. */
const scans = new Map<string, Scan>()
/** The newest listing of at most NEWEST_KEYS keys, oldest first. */
const newest = new Map<string, DiscoveredProfiles>()
/** Bumped by resetDiscoveryForTests: a scan from before it changes nothing when it settles. */
let generation = 0
/** Whether the cap has turned an ask away since a scan last settled: stuck scans may turn away every ask for minutes. */
let capLogged = false

/**
 * Discover candidate `CODEX_HOME`-shaped folders on this machine, answering within [TIMEOUT_MS] of the ask with what
 * was found by then, even when a read never returns. Never rejects.
 *
 * Asks with the same key (what discovery reads, by value) share one scan, and an ask that joins a scan under way gets
 * that scan's answer, whatever `deps` it passed. Once the scan is past its bound, an ask gets what it has found so far,
 * marked incomplete. An ask that would start a scan beyond [MAX_SCANS] starts none: it gets its key's newest listing, or
 * an empty one, marked incomplete.
 */
export async function discoverCodexProfiles(
  options: CodexProfileDiscoveryOptions, deps: DiscoveryDeps = { fs: NODE_FS },
): Promise<DiscoveredProfiles> {
  const key = scanKey(options)
  const running = scans.get(key)
  // Stopped means past its bound: its answer is out, and only a stuck read keeps it unsettled.
  if (running) return running.discovery.stopped ? listing(running.discovery, false) : running.answer
  if (scans.size >= MAX_SCANS) {
    if (!capLogged) console.warn(`[codex-profiles] ${MAX_SCANS} scans still running; answered from the last listing`)
    capLogged = true
    return { paths: new Set(newest.get(key)?.paths), complete: false, read: { folders: 0, files: 0 } }
  }
  return start(key, options, deps)
}

/** Test seam: forget the scans under way, the newest listings and whether the cap was logged. */
export function resetDiscoveryForTests(): void {
  scans.clear()
  newest.clear()
  capLogged = false
  generation++
}

/**
 * Only what discovery reads: the platform, the home, PATH, CODEX_HOME, XDG_CONFIG_HOME, and every absolute-path value,
 * which a file may reference. Anything else (TERM, a missing or empty PATH) shares the scan.
 */
function scanKey({ home, environment, platform = hostPlatform() }: CodexProfileDiscoveryOptions): string {
  const value = (name: string) => variable(environment, name, platform) ?? ''
  const paths = Object.keys(environment).sort()
    .filter((name) => homeIsAbsolute(environment[name], platform))
    .map((name) => [name, environment[name]])
  return JSON.stringify([platform, home, value('PATH'), value('CODEX_HOME'), value('XDG_CONFIG_HOME'), ...paths])
}

/** A variable of the environment: Windows names them case-insensitively (its PATH is spelled `Path`). */
function variable(environment: Record<string, string>, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return environment[name]
  const key = Object.keys(environment).find((each) => each.toUpperCase() === name)
  return key === undefined ? undefined : environment[key]
}

function listing(discovery: CodexProfileDiscovery, complete: boolean): DiscoveredProfiles {
  return { paths: new Set(discovery.paths), complete, read: { ...discovery.read } }
}

function start(key: string, options: CodexProfileDiscoveryOptions, deps: DiscoveryDeps): Promise<DiscoveredProfiles> {
  const discovery = new CodexProfileDiscovery(options.home, options.environment, deps.fs, options.platform ?? hostPlatform())
  const at = generation
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<'bound'>((resolve) => {
    timer = setTimeout(() => {
      discovery.stop()
      resolve('bound')
    }, TIMEOUT_MS)
    timer.unref()
  })
  let failure: unknown
  const scanned = discovery.scan().then(() => 'scanned' as const, (error: unknown) => {
    failure = error
    return 'failed' as const
  })
  // Settled, its read returned: the key may scan again, and what it found is its key's newest listing.
  void scanned.then(() => {
    if (generation !== at) return
    scans.delete(key)
    capLogged = false
    newest.delete(key)
    newest.set(key, listing(discovery, false))
    for (const oldest of newest.keys()) {
      if (newest.size <= NEWEST_KEYS) break
      newest.delete(oldest)
    }
  })
  const answer = Promise.race([scanned, bound]).then((outcome) => {
    clearTimeout(timer)
    const found = listing(discovery, outcome === 'scanned' && !discovery.stopped)
    // Best-effort: whatever was found before the failure is still useful, and incomplete so nothing is taken away on it.
    if (outcome === 'failed') console.warn(`[codex-profiles] discovery stopped: ${errorKind(failure)}`)
    else if (discovery.full) console.warn(`[codex-profiles] discovery stopped at ${MAX_PATHS} profiles`)
    else if (!found.complete) {
      console.warn(`[codex-profiles] discovery stopped at its 3 s bound after ${found.read.folders} folders and ${found.read.files} files`)
    }
    return found
  })
  scans.set(key, { discovery, answer })
  return answer
}

function isDataFile(path: string): boolean {
  return DATA_FILE_RE.test(path)
}

/** How a file is read: shell configuration, or Windows' cmd and PowerShell scripts. */
type Kind = 'shell' | 'cmd' | 'powershell'

class CodexProfileDiscovery {
  readonly paths = new Set<string>()
  readonly read = { folders: 0, files: 0 }
  stopped = false
  /** Stopped at MAX_PATHS. */
  full = false
  private readonly visited = new Set<string>()
  /** Every file asked for, as named and how (a command needs an execute bit, a sourced file does not): a file naming
   *  one script thousands of times costs one look. */
  private readonly requested = new Set<string>()
  private readonly binDirectories = new Set<string>()
  private readonly deadline: number
  private readonly windows: boolean
  private readonly path: typeof posix

  constructor(
    private readonly home: string,
    private readonly environment: Record<string, string>,
    private readonly fs: DiscoveryFs,
    private readonly platform: NodeJS.Platform,
  ) {
    this.deadline = Date.now() + TIMEOUT_MS
    this.windows = platform === 'win32'
    this.path = this.windows ? win32 : posix
  }

  /** The bound's timer: the scan stops at its next call, once the one it is stuck on returns. */
  stop(): void {
    this.stopped = true
  }

  private timedOut(): boolean {
    if (this.stopped) return true
    if (Date.now() > this.deadline) this.stopped = true
    return this.stopped
  }

  private env(name: string): string | undefined {
    return variable(this.environment, name, this.platform)
  }

  /** A local absolute path; on Windows no `:` past the drive's, which names a file's alternate data stream. */
  private absolute(path: string): boolean {
    return homeIsAbsolute(path, this.platform) && !(this.windows && path.slice(2).includes(':'))
  }

  private addPath(path: string): void {
    if (this.paths.size >= MAX_PATHS) {
      this.full = true
      this.stopped = true
      return
    }
    this.paths.add(path)
  }

  async scan(): Promise<void> {
    // What a file may reference: PATH, every absolute value and the home, which a shell names HOME and Windows
    // USERPROFILE (cmd has no HOME, and PowerShell's $HOME is USERPROFILE). Windows names variables case-insensitively.
    const variables: Record<string, string> = this.windows ? {} : { HOME: this.home }
    for (const [key, value] of Object.entries(this.environment)) {
      const name = this.windows ? key.toUpperCase() : key
      if (this.absolute(value) || name === 'PATH') variables[name] = value
    }
    variables.PATH = this.env('PATH') ?? ''
    if (this.windows) variables.USERPROFILE ??= this.home
    const inherited = this.env('CODEX_HOME')
    if (inherited && this.absolute(inherited)) this.addPath(inherited)
    // A relative or remote XDG_CONFIG_HOME is not one: XDG ignores a relative one, and a share would be read over SMB.
    const xdg = this.env('XDG_CONFIG_HOME')
    const config = xdg && this.absolute(xdg) ? xdg : this.path.join(this.home, '.config')
    await this.conventionalHomes(this.home)
    await this.conventionalHomes(config)
    if (this.windows) await this.powershellProfiles(variables)
    else await this.shellStartup(variables, config)
    this.addBinDirectories(this.env('PATH'))
    // Files explicitly referenced by aliases/source have priority over a PATH full of unrelated
    // tools. A huge tool installation must not stall a dialog. Windows' Path lists the system's folders before the
    // user's, so the user's own (npm's among them) go first there, as ~/.local/bin and ~/bin do on a Mac.
    let folders = [...this.binDirectories]
    if (this.windows) {
      const own = (folder: string) => folder.toLowerCase().startsWith(`${this.home.toLowerCase()}\\`)
      folders = [...folders.filter(own), ...folders.filter((folder) => !own(folder))]
    }
    for (const folder of folders.slice(0, 24)) {
      for (const entry of await this.entries(folder)) {
        if (this.read.files >= MAX_FILES) break
        // A Mac or Linux runs a shell script by its execute bit and shebang; Windows runs a wrapper by its name.
        const kind = this.windows ? scriptKind(entry) : 'shell'
        if (kind) await this.readFile(entry, { ...variables }, 0, kind, true)
      }
    }
  }

  /** A Mac's and Linux's: the shells' startup files, read directly instead of sourced. */
  private async shellStartup(variables: Record<string, string>, config: string): Promise<void> {
    const join = (...parts: string[]) => this.path.join(...parts)
    // Finder does not inherit the user's shell PATH. Include its usual private bin locations.
    this.binDirectories.add(join(this.home, '.local', 'bin'))
    this.binDirectories.add(join(this.home, 'bin'))
    await this.readFile(join(this.home, '.zshenv'), variables, 0, 'shell')
    const zdot = variables.ZDOTDIR || this.home
    const rcFiles = new Set([
      join(zdot, '.zshenv'),
      join(zdot, '.zprofile'),
      join(zdot, '.zshrc'),
      join(zdot, '.zlogin'),
      join(this.home, '.profile'),
      join(this.home, '.bash_profile'),
      join(this.home, '.bash_login'),
      join(this.home, '.bashrc'),
      join(this.home, '.bash_aliases'),
      join(config, 'fish', 'config.fish'),
    ])
    for (const path of rcFiles) await this.readFile(path, variables, 0, 'shell')
    for (const folder of [join(config, 'fish', 'conf.d'), join(config, 'fish', 'functions')]) {
      for (const entry of await this.entries(folder)) {
        if (entry.endsWith('.fish')) await this.readFile(entry, variables, 0, 'shell')
      }
    }
  }

  /**
   * Windows': the current user's PowerShell profiles, all hosts' first as PowerShell loads them, for PowerShell 7
   * (`PowerShell`) and Windows PowerShell 5.1 (`WindowsPowerShell`), under Documents and under OneDrive's Documents,
   * where OneDrive's folder backup moves it.
   */
  private async powershellProfiles(variables: Record<string, string>): Promise<void> {
    const join = (...parts: string[]) => this.path.join(...parts)
    const oneDrive = this.env('ONEDRIVE')
    const documents = [join(this.home, 'Documents'), ...(oneDrive && this.absolute(oneDrive) ? [join(oneDrive, 'Documents')] : [])]
    for (const folder of documents) {
      for (const shell of ['PowerShell', 'WindowsPowerShell']) {
        for (const name of ['profile.ps1', 'Microsoft.PowerShell_profile.ps1']) {
          await this.readFile(join(folder, shell, name), variables, 0, 'powershell')
        }
      }
    }
  }

  private async entries(path: string): Promise<string[]> {
    if (this.timedOut()) return []
    this.read.folders++
    try {
      return (await this.fs.readdir(path)).slice(0, MAX_ENTRIES).map((name) => this.path.join(path, name))
    } catch {
      return []
    }
  }

  private async conventionalHomes(root: string): Promise<void> {
    for (const entry of await this.entries(root)) {
      const name = this.path.basename(entry).replace(/^\./, '')
      if (!name.toLowerCase().startsWith('codex')) continue
      if (this.timedOut()) return
      // Its config, never its sign-in: whether a sign-in file is there is not Harness's to look at (loginReads.spec.ts).
      try {
        await this.fs.access(this.path.join(entry, 'config.toml'))
        this.addPath(entry)
      } catch {
        // No config: not a Codex home.
      }
    }
  }

  private addBinDirectories(path: string | undefined): void {
    if (!path) return
    for (const raw of path.split(this.windows ? ';' : ':')) {
      // Windows lets a Path entry be quoted ("C:\Program Files\x").
      const segment = this.windows ? raw.trim().replace(/^"(.*)"$/, '$1') : raw
      if (this.absolute(segment)) this.binDirectories.add(segment)
    }
  }

  private async readFile(
    path: string,
    variables: Record<string, string>,
    depth: number,
    kind: Kind,
    executable = false,
  ): Promise<void> {
    if (this.timedOut() || depth > MAX_DEPTH || this.read.files >= MAX_FILES) return
    // These are Codex data, never configuration scripts to inspect.
    const asked = `${kind}:${executable}:${path}`
    if (isDataFile(path) || this.requested.has(asked)) return
    this.requested.add(asked)
    let file: DiscoveryFile
    let resolved: string
    // Checked after each call, not only before: a call that returns past the bound may be one a stalled disk held, and the
    // next would stall too, keeping a threadpool thread and this scan's place under MAX_SCANS (#5388).
    try {
      const st = await this.fs.stat(path)
      if (this.timedOut()) return
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return
      if (executable && kind === 'shell' && (st.mode & ANY_EXEC_MODE) === 0) return
      resolved = await this.fs.realpath(path)
      if (isDataFile(resolved)) return
      if (this.visited.has(resolved)) return
      this.visited.add(resolved)
      if (this.timedOut()) return
      file = await this.fs.open(path, 'r')
      this.read.files++
    } catch {
      // A missing, unreadable or broken link does not hide the other profiles.
      return
    }
    try {
      if (this.timedOut()) return // Its close is the one call left.
      // Cap the read too: a file can grow after stat. No named pipes/devices.
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      if (bytesRead > MAX_FILE_BYTES) return
      const content = text(buffer.subarray(0, bytesRead), kind !== 'shell')
      if (content == null) return // An executable binary is not configuration.
      if (kind === 'shell') {
        // Not a script to run: still a file a line may source, as its exec-bit refusal leaves it.
        if (executable && !SHEBANG_RE.test(content)) {
          this.visited.delete(resolved)
          return
        }
        await this.readCommands(content, variables, depth)
      } else if (kind === 'cmd') {
        await this.readCmd(content, variables, depth)
      } else {
        await this.readPowerShell(content, variables, depth)
      }
    } catch {
      // Unreadable once opened (e.g. a device file slipping past the stat check).
    } finally {
      await file.close()
    }
  }

  private async readCommands(content: string, variables: Record<string, string>, depth: number): Promise<void> {
    for (const rawCommand of shellCommands(content)) {
      if (this.timedOut()) return
      let start = 0
      while (start < rawCommand.length && (rawCommand[start] === 'then' || rawCommand[start] === 'do')) start++
      const command = rawCommand.slice(start)
      if (command.length === 0) continue
      const first = literal(command[0], variables)
      if (first === 'alias') {
        for (const token of command.slice(1)) {
          const match = /^[\w-]+=([\s\S]*)$/.exec(token)
          if (!match || depth >= MAX_DEPTH) continue
          const body = literal(match[1], variables)
          if (body != null) await this.readCommands(body, { ...variables }, depth + 1)
        }
        continue
      }
      if ((first === 'source' || first === '.') && command.length >= 2) {
        const source = literal(command[1], variables)
        if (source != null && source.startsWith('/')) await this.readFile(source, variables, depth + 1, 'shell')
        continue
      }
      // fish: set -gx CODEX_HOME /path; set --export CODEX_HOME /path.
      if (first === 'set') {
        const values = command.slice(1).filter((word) => !word.startsWith('-'))
        if (values.length === 2) this.assignment(`${values[0]}=${values[1]}`, variables)
        continue
      }
      let prefix = true
      for (const token of command) {
        if (!prefix) break
        if (this.assignment(token, variables)) continue
        const word = literal(token, variables)
        if (
          word != null &&
          new Set(['export', 'local', 'declare', 'typeset', 'readonly', 'exec', 'env', 'command', 'then', 'do']).has(word)
        ) {
          continue
        }
        if (token.startsWith('-')) continue
        // Follow literal executable shortcuts, including aliases pointing to a script outside PATH.
        // The script supplies evidence; its name need not mention Codex. Never execute the shortcut
        // to ask it for an answer.
        if (word != null && word.startsWith('/')) {
          await this.readFile(word, { ...variables }, depth + 1, 'shell', true)
        }
        prefix = false
      }
    }
  }

  private assignment(token: string, variables: Record<string, string>): boolean {
    const raw = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(token)
    const value0 = literal(token, variables)
    const decoded = value0 == null ? null : /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(value0)
    const name = raw?.[1] ?? decoded?.[1]
    if (!name) return false
    this.take(name, decoded?.[2] ?? null, variables)
    return true
  }

  /** A variable a file sets: CODEX_HOME is a profile when absolute; PATH adds bin folders; a computed value is unknown. */
  private take(name: string, value: string | null, variables: Record<string, string>): void {
    const key = this.windows ? name.toUpperCase() : name
    if (value == null) {
      delete variables[key] // a computed reassignment invalidates the old value
      return
    }
    if (key === 'CODEX_HOME' && this.absolute(value)) this.addPath(value)
    if (key === 'PATH') this.addBinDirectories(value)
    if (this.absolute(value) || key === 'PATH') {
      variables[key] = value
    } else {
      delete variables[key]
    }
  }

  /** A script one of Windows' files names by a literal path: read by its kind, never run. */
  private async follow(path: string | null, variables: Record<string, string>, depth: number): Promise<void> {
    const kind = path == null ? null : scriptKind(path)
    if (path != null && kind && this.absolute(path)) await this.readFile(path, { ...variables }, depth + 1, kind)
  }

  /**
   * cmd's `set NAME=value` and `set "NAME=value"`, `%NAME%` of a variable already known, and a script it runs by a
   * literal path (`call` or as its first word). Anything else, `^` escapes, `!delayed!` expansion and `%~` modifiers
   * included, is computed: nothing is taken from it.
   */
  private async readCmd(content: string, variables: Record<string, string>, depth: number): Promise<void> {
    for (const line of content.split(/\r?\n/)) {
      for (const part of cmdCommands(line)) {
        if (this.timedOut()) return
        const command = part.trim().replace(/^@\s*/, '')
        const word = /^[^\s"]*/.exec(command)?.[0].toLowerCase() ?? ''
        if (word === 'rem' || command.startsWith('::')) break
        if (word === 'set') {
          const assignment = cmdAssignment(command.slice(3))
          if (assignment) this.take(assignment.name, cmdLiteral(assignment.value, variables), variables)
          continue
        }
        const target = word === 'call' ? command.slice(4).trim() : command
        if (target.startsWith(':')) continue // a label of the same script
        const first = /^"([^"]*)"|^[^\s]+/.exec(target)
        if (first) await this.follow(cmdLiteral(first[1] ?? first[0], variables), variables, depth)
      }
    }
  }

  /**
   * PowerShell's `$env:NAME = '…'` (also `${env:NAME}`), `Set-Item Env:NAME '…'`,
   * `[Environment]::SetEnvironmentVariable('NAME', '…'[, scope])`, and a script it dot-sources, calls with `&` or runs
   * by a literal path. A value is a literal, or a double-quoted string of literals, `$env:NAME` and `$HOME`; anything
   * else (`$(…)`, other variables, operators, Invoke-Expression) is computed: nothing is taken from it.
   */
  private async readPowerShell(content: string, variables: Record<string, string>, depth: number): Promise<void> {
    for (const statement of powershellStatements(content)) {
      if (this.timedOut()) return
      const words = statement.words
      const first = words[0]
      const lower = first.toLowerCase()
      const env = /^\$(?:env:([A-Za-z_][A-Za-z0-9_]*)|\{env:([A-Za-z_][A-Za-z0-9_]*)\})$/i.exec(first)
      if (env) {
        const name = env[1] ?? env[2]
        // After `=` a bare word is a command PowerShell runs: only a string, $env:NAME or $HOME is a value.
        const value = words.length === 3 && /^(?:'(?:[^']|'')*'|"(?:[^"`]|""|`[\s\S])*"|\$(?:env:\w+|\{env:\w+\}|HOME))$/i.test(words[2])
          ? psLiteral(words[2], variables) : null
        if (words[1] === '=') this.take(name, value, variables)
        // `$env:Path += ";C:\tools"`, a profile's way to add a folder.
        else if (words[1] === '+=') {
          const path = name.toUpperCase() === 'PATH' && value != null ? `${variables.PATH ?? ''}${value}` : null
          this.take(name, path, variables)
        }
        continue
      }
      if (lower === 'set-item' || lower === 'si') {
        const set = setItem(words.slice(1))
        if (set) this.take(set.name, psLiteral(set.value, variables), variables)
        continue
      }
      const call = /^\[(?:System\.)?Environment\]::SetEnvironmentVariable\(\s*('[^']*'|"[^"]*")\s*,\s*('[^']*'|"[^"]*")\s*(?:,[^,()]*)?\)$/i
        .exec(statement.text)
      if (call) {
        const name = psLiteral(call[1], variables)
        if (name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) this.take(name, psLiteral(call[2], variables), variables)
        continue
      }
      const target = first === '.' || first === '&' ? words[1] : first
      if (target !== undefined) await this.follow(psLiteral(target, variables), variables, depth)
    }
  }
}

/**
 * Keep quotes until interpretation, so '$HOME' stays literal while "$HOME" expands. In an alias the
 * outer quotes are removed before reading its body.
 */
function* shellCommands(source: string): Generator<string[]> {
  const input = source.replace(/\\\r\n/g, '').replace(/\\\n/g, '')
  let words: string[] = []
  let word = ''
  let quote: string | null = null
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (c === '\\' && quote !== "'" && i + 1 < input.length) {
      word += c
      i++
      word += input[i]
      continue
    }
    if (quote != null) {
      word += c
      if (c === quote) quote = null
      continue
    }
    if (c === '$' && i + 1 < input.length && input[i + 1] === '{') {
      const end = input.indexOf('}', i + 2)
      if (end < 0) return
      word += input.slice(i, end + 1)
      i = end
      continue
    }
    if (c === '$' && i + 1 < input.length && input[i + 1] === '(') {
      // Keep computed expressions opaque, including nested commands, so their contents can never
      // become profile declarations of their own.
      let level = 1
      const start = i
      i += 2
      while (i < input.length && level > 0) {
        if (input[i] === '(') level++
        if (input[i] === ')') level--
        i++
      }
      if (level > 0) return
      word += input.slice(start, i)
      i--
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      word += c
      continue
    }
    if (c === '#' && word.length === 0) {
      while (i < input.length && input[i] !== '\n') i++
      if (words.length > 0) yield words
      words = []
      continue
    }
    if (' \t\r\n;|&(){}'.includes(c)) {
      if (word.length > 0) {
        words.push(word)
        word = ''
      }
      if ('\n;|&(){}'.includes(c) && words.length > 0) {
        yield words
        words = []
      }
    } else {
      word += c
    }
  }
  if (quote != null) return
  if (word.length > 0) words.push(word)
  if (words.length > 0) yield words
}

/**
 * Only literal paths and simple variable references. No command substitution, eval, globbing,
 * parameter operators or positional arguments are interpreted.
 */
function literal(raw: string, variables: Record<string, string>): string | null {
  let out = ''
  let quote: string | null = null
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '\\' && quote !== "'") {
      i++
      if (i >= raw.length) return null
      out += raw[i]
      continue
    }
    if (c === "'" || c === '"') {
      if (quote == null) {
        quote = c
        continue
      }
      if (quote === c) {
        quote = null
        continue
      }
    }
    if (quote !== "'" && c === '$') {
      const match = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(raw.slice(i))
      const value = match == null ? undefined : variables[match[1] ?? match[2]]
      if (match == null || value == null) return null
      out += value
      i += match[0].length - 1
      continue
    }
    if (quote !== "'" && c === '`') return null
    if (quote == null && '*?[]'.includes(c)) return null
    // Tilde expands only at the start of a word or an assignment's value.
    if (quote == null && c === '~' && (i === 0 || raw[i - 1] === '=') && (i + 1 === raw.length || raw[i + 1] === '/')) {
      out += variables.HOME ?? ''
      continue
    }
    out += c
  }
  return quote == null ? out : null
}

/** What a Windows file runs as, by its name: Windows has no execute bit. */
function scriptKind(path: string): Kind | null {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase()
  return extension === 'cmd' || extension === 'bat' ? 'cmd' : extension === 'ps1' ? 'powershell' : null
}

/**
 * A file's text, or null for a binary. Windows' files may open with a byte-order mark, Windows PowerShell's `>>`
 * writes UTF-16LE, and a file with no mark that is not UTF-8 is the system's ANSI code page, read as Windows-1252,
 * as cmd and Windows PowerShell 5.1 read it. Shell files are UTF-8 with no NUL.
 */
function text(bytes: Buffer, windows: boolean): string | null {
  if (windows && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le')
  const body = windows && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
  if (body.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return windows ? new TextDecoder('windows-1252').decode(body) : null
  }
}

/** A cmd line's commands, split at `&`, `&&`, `|` and `||` outside quotes; `^` escapes the next character. */
function* cmdCommands(line: string): Generator<string> {
  let command = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') quoted = !quoted
    if (c === '^' && !quoted && i + 1 < line.length) {
      command += c + line[++i]
      continue
    }
    if ((c === '&' || c === '|') && !quoted) {
      if (line[i + 1] === c) i++
      yield command
      command = ''
      continue
    }
    command += c
  }
  yield command
}

/** `set`'s argument: `NAME=value` or `"NAME=value"`; none for a switch (`/a`, `/p`) or a malformed one. */
function cmdAssignment(rest: string): { name: string; value: string } | null {
  if (!/^\s/.test(rest)) return null
  let body = rest.trim()
  if (body.startsWith('"')) {
    const close = body.lastIndexOf('"')
    if (close <= 0) return null
    body = body.slice(1, close)
  }
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(body)
  return match ? { name: match[1], value: match[2].trimEnd() } : null
}

/** A cmd word with `%NAME%` of a known variable expanded; null for anything computed or escaped. */
function cmdLiteral(raw: string, variables: Record<string, string>): string | null {
  if (/[\^!"`]/.test(raw)) return null
  let failed = false
  const out = raw.replace(/%([^%]*)%/g, (_whole, name: string) => {
    const value = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? variables[name.toUpperCase()] : undefined
    if (value == null) failed = true
    return value ?? ''
  })
  return failed || out.includes('%') ? null : out
}

interface PowerShellStatement {
  /** Its words, quotes kept; `=` is a word of its own. */
  words: string[]
  /** Its text, as written. */
  text: string
}

/**
 * PowerShell statements, split at newlines, `;`, `|` and braces outside strings, so a function's body is read as its
 * own statements. Comments (`#`, `<# … #>`) are dropped; a here-string (`@' … '@`) is one opaque word.
 */
function* powershellStatements(source: string): Generator<PowerShellStatement> {
  let words: string[] = []
  let word = ''
  let start = 0
  // Where a comment cut the statement's text, so a trailing `# note` is not part of it.
  let textEnd: number | undefined
  const endWord = () => {
    if (word.length > 0) words.push(word)
    word = ''
  }
  function* endStatement(at: number): Generator<PowerShellStatement> {
    endWord()
    if (words.length > 0) yield { words, text: source.slice(start, textEnd ?? at).trim() }
    words = []
    start = at + 1
    textEnd = undefined
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '<' && source[i + 1] === '#' && word.length === 0) {
      const close = source.indexOf('#>', i + 2)
      if (close < 0) return
      i = close + 1
      continue
    }
    if (c === '#' && word.length === 0) {
      textEnd ??= i
      while (i + 1 < source.length && source[i + 1] !== '\n') i++
      continue
    }
    // `${env:NAME}` is one word: its braces are no block.
    if (c === '$' && source[i + 1] === '{') {
      const close = source.indexOf('}', i + 2)
      if (close < 0) return
      word += source.slice(i, close + 1)
      i = close
      continue
    }
    if (c === '@' && (source[i + 1] === "'" || source[i + 1] === '"') && word.length === 0) {
      const close = source.indexOf(`\n${source[i + 1]}@`, i + 2)
      if (close < 0) return
      word = source.slice(i, close + 3)
      i = close + 2
      continue
    }
    if (c === "'" || c === '"') {
      // '' and "" are a quote inside; a backtick escapes the next character in a double-quoted string.
      let j = i + 1
      for (; j < source.length; j++) {
        if (c === '"' && source[j] === '`') j++
        else if (source[j] === c && source[j + 1] === c) j++
        else if (source[j] === c) break
      }
      if (j >= source.length) return
      word += source.slice(i, j + 1)
      i = j
      continue
    }
    if (c === '=' && word.length > 0 && words.length === 0 && /^\$/.test(word)) {
      endWord()
      words.push('=')
      continue
    }
    if (c === '=' && word.length === 0 && words.length === 1) {
      words.push('=')
      continue
    }
    if (c === '\n' || c === ';' || c === '|' || c === '{' || c === '}') {
      yield* endStatement(i)
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      continue
    }
    word += c
  }
  yield* endStatement(source.length)
}

/**
 * A PowerShell word's literal value: a single-quoted string as written, a double-quoted one with `$env:NAME`,
 * `${env:NAME}` and `$HOME` of known values, or a bare path. Null for anything computed.
 */
function psLiteral(raw: string, variables: Record<string, string>): string | null {
  const known = (name: string | undefined) => (name == null ? undefined : variables[name.toUpperCase()])
  const expand = (body: string): string | null => {
    let failed = false
    const out = body.replace(/\$(?:env:([A-Za-z_][A-Za-z0-9_]*)|\{env:([A-Za-z_][A-Za-z0-9_]*)\}|(HOME)\b)/gi,
      (_whole, env?: string, braced?: string, home?: string) => {
        // PowerShell's $HOME is USERPROFILE.
        const value = known(env ?? braced ?? (home ? 'USERPROFILE' : undefined))
        if (value == null) failed = true
        return value ?? ''
      })
    return failed || /[$`]/.test(out) ? null : out
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'")
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return expand(raw.slice(1, -1).replace(/""/g, '"'))
  if (/["'(),@{}\[\]]/.test(raw)) return null
  return expand(raw)
}

/** Set-Item's environment target and value: `-Path Env:NAME -Value v`, or the two positionally. */
function setItem(args: string[]): { name: string; value: string } | null {
  let path: string | undefined
  let value: string | undefined
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].toLowerCase()
    if (arg === '-path' || arg === '-literalpath') path = args[++i]
    else if (arg === '-value') value = args[++i]
    else if (arg === '-force') continue
    else if (arg.startsWith('-')) return null
    else positional.push(args[i])
  }
  path ??= positional.shift()
  value ??= positional.shift()
  const env = path == null ? null : /^["']?env:\\?([A-Za-z_][A-Za-z0-9_]*)["']?$/i.exec(path)
  return env && value != null && positional.length === 0 ? { name: env[1], value } : null
}
