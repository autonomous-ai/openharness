/**
 * Finds references to Codex state folders, without executing a shell or reading a sign-in. This is
 * a bounded reader of literal shell configuration, not a shell interpreter: computed paths remain
 * available through explicit linking (see `codexProfiles.ts`).
 *
 * Ported from the Flutter desktop app's `lib/core/codex_profile_discovery.dart` (this is the "get
 * data" half of the feature moving down onto the machine the agent will actually launch on, so it
 * works for a remote machine too — see `codex_profiles_list` in `backendSocket.ts`).
 *
 * Every read is async and the 3 s bound is a timer, because the scan runs in daemon processes, the
 * core's among them: read synchronously, one `readSync` stalled 12 s held an answer 12,133 ms, and
 * a 100 ms timer beside it fired at 12,012 ms, every agent's terminal blocked with it (#5388). Reads
 * go one at a time, so a scan stuck on one holds one of libuv's 4 threadpool threads, never more. So asks share the
 * scan under way for their key, a scan cut off at its bound is not restarted until it settles, and at most
 * [MAX_SCANS] are in flight: stuck scans never take the whole pool, and every ask answers within 3 s of its arrival.
 */

import { access, open, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'path'
import { homeIsAbsolute } from '../engines/kit/homeAdoption.js'
import { errorKind } from './log.js'

const MAX_FILE_BYTES = 64 * 1024
const MAX_FILES = 256
const MAX_ENTRIES = 512
const MAX_DEPTH = 4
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
 * Only what discovery reads: the home, PATH, CODEX_HOME (which may be a drive-letter path), XDG_CONFIG_HOME, and every
 * absolute-path value, which a shell file may reference. Anything else (TERM, a missing or empty PATH) shares the scan.
 */
function scanKey({ home, environment }: CodexProfileDiscoveryOptions): string {
  const paths = Object.keys(environment).sort()
    .filter((name) => environment[name].startsWith('/'))
    .map((name) => [name, environment[name]])
  return JSON.stringify([home, environment.PATH ?? '', environment.CODEX_HOME ?? '', environment.XDG_CONFIG_HOME ?? '', ...paths])
}

function listing(discovery: CodexProfileDiscovery, complete: boolean): DiscoveredProfiles {
  return { paths: new Set(discovery.paths), complete, read: { ...discovery.read } }
}

function start(key: string, options: CodexProfileDiscoveryOptions, deps: DiscoveryDeps): Promise<DiscoveredProfiles> {
  const discovery = new CodexProfileDiscovery(options.home, options.environment, deps.fs)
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

class CodexProfileDiscovery {
  readonly paths = new Set<string>()
  readonly read = { folders: 0, files: 0 }
  stopped = false
  private readonly visited = new Set<string>()
  private readonly binDirectories = new Set<string>()
  private readonly deadline: number

  constructor(
    private readonly home: string,
    private readonly environment: Record<string, string>,
    private readonly fs: DiscoveryFs,
  ) {
    this.deadline = Date.now() + TIMEOUT_MS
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

  async scan(): Promise<void> {
    const variables: Record<string, string> = { HOME: this.home, PATH: this.environment.PATH ?? '' }
    for (const [key, value] of Object.entries(this.environment)) {
      if (value.startsWith('/') || key === 'PATH') variables[key] = value
    }
    const inherited = this.environment.CODEX_HOME
    if (inherited && homeIsAbsolute(inherited)) this.paths.add(inherited)
    const config = this.environment.XDG_CONFIG_HOME || join(this.home, '.config')
    await this.conventionalHomes(this.home)
    await this.conventionalHomes(config)

    // Finder does not inherit the user's shell PATH. Include its usual private bin locations and
    // read startup files directly instead of sourcing them.
    this.binDirectories.add(join(this.home, '.local', 'bin'))
    this.binDirectories.add(join(this.home, 'bin'))
    await this.readShell(join(this.home, '.zshenv'), variables, 0)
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
    for (const path of rcFiles) await this.readShell(path, variables, 0)
    for (const folder of [join(config, 'fish', 'conf.d'), join(config, 'fish', 'functions')]) {
      for (const entry of await this.entries(folder)) {
        if (entry.endsWith('.fish')) await this.readShell(entry, variables, 0)
      }
    }
    this.addBinDirectories(this.environment.PATH)
    // Files explicitly referenced by aliases/source have priority over a PATH full of unrelated
    // tools. A huge tool installation must not stall a dialog.
    for (const folder of [...this.binDirectories].slice(0, 24)) {
      for (const entry of await this.entries(folder)) {
        if (this.visited.size >= MAX_FILES) break
        await this.readShell(entry, { ...variables }, 0, true)
      }
    }
  }

  private async entries(path: string): Promise<string[]> {
    if (this.timedOut()) return []
    this.read.folders++
    try {
      return (await this.fs.readdir(path)).slice(0, MAX_ENTRIES).map((name) => join(path, name))
    } catch {
      return []
    }
  }

  private async conventionalHomes(root: string): Promise<void> {
    for (const entry of await this.entries(root)) {
      const base = entry.split('/').pop() ?? entry
      const name = base.replace(/^\./, '')
      if (!name.toLowerCase().startsWith('codex')) continue
      if (this.timedOut()) return
      // Its config, never its sign-in: whether a sign-in file is there is not Harness's to look at (loginReads.spec.ts).
      try {
        await this.fs.access(join(entry, 'config.toml'))
        this.paths.add(entry)
      } catch {
        // No config: not a Codex home.
      }
    }
  }

  private addBinDirectories(path: string | undefined): void {
    if (!path) return
    for (const segment of path.split(':')) {
      if (segment.startsWith('/')) this.binDirectories.add(segment)
    }
  }

  private async readShell(
    path: string,
    variables: Record<string, string>,
    depth: number,
    executable = false,
  ): Promise<void> {
    if (this.timedOut() || depth > MAX_DEPTH || this.visited.size >= MAX_FILES) return
    // These are Codex data, never configuration scripts to inspect.
    if (isDataFile(path)) return
    let file: DiscoveryFile
    // Checked after each call, not only before: a call that returns past the bound may be one a stalled disk held, and the
    // next would stall too, keeping a threadpool thread and this scan's place under MAX_SCANS (#5388).
    try {
      const st = await this.fs.stat(path)
      if (this.timedOut()) return
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return
      if (executable && (st.mode & ANY_EXEC_MODE) === 0) return
      const resolved = await this.fs.realpath(path)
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
      const slice = buffer.subarray(0, bytesRead)
      if (slice.includes(0)) return
      let content: string
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(slice)
      } catch {
        return // An executable binary is not shell configuration.
      }
      if (executable && !SHEBANG_RE.test(content)) return
      await this.readCommands(content, variables, depth)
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
        if (source != null && source.startsWith('/')) await this.readShell(source, variables, depth + 1)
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
          await this.readShell(word, { ...variables }, depth + 1, true)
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
    const value = decoded?.[2]
    if (value == null) {
      delete variables[name] // a computed reassignment invalidates the old value
      return true
    }
    if (name === 'CODEX_HOME' && value.startsWith('/')) this.paths.add(value)
    if (name === 'PATH') this.addBinDirectories(value)
    if (value.startsWith('/') || name === 'PATH') {
      variables[name] = value
    } else {
      delete variables[name]
    }
    return true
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
