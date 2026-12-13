/**
 * Each way a pass that holds a login is stopped, with the real Codex and the real runner, on a stub and a login of nobody's:
 * the Codex it leaves is in the middle of a refresh, or has it to come once its command is ended, goes on, saves it and ends by
 * itself. Their control is a signal to Codex in that moment. A pass starts Codex four times: its version, its preflight, its
 * probe and its case.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { constants, userInfo } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AGENT_CONFIG } from '../lib/agents.js'
import { codexTools, execArgs, linkPinned, Refused, startHeld, type Held, type Place } from '../lib/codex.js'
import { configText, timezone } from '../lib/codexConfig.js'
import { foreignFault, homeFiles, takenFault, type HomeFiles } from '../lib/codexForeign.js'
import { beside, link, linked, linkSessions, makeHome, newTemps, openHome, running, type EvalHome } from '../lib/codexHome.js'
import { STUB_STOCK } from '../lib/codexProbe.js'
import { dummyLogin, dummyRefresh, LOGIN_SOURCE, refreshedOwn, sinceNow, startStub, type CodexStub, type Step } from '../lib/codexStub.js'
import { WAYS, type Way } from '../lib/codexWays.js'
import { psOf } from '../testing/codexFake.js'
import type { Preload } from '../testing/codexPreload.js'
import { claim, type Claim } from './claim.js'
import { appears, END_MS, endedIn, within } from './codeMode.js'

const TIME = "the case's time"
const CTRL_C = 'Ctrl-C'
const TERM = 'SIGTERM'
const OUTRIGHT = 'the runner killed outright'
const CLOSED = 'its terminal closed'
const SAFE = 'the safe stop'
export const STOPS = [TIME, CTRL_C, TERM, OUTRIGHT, CLOSED, SAFE] as const
export type StopName = (typeof STOPS)[number]

/** How a stop went: what was not as it must be, by fixed words. */
interface Stopped { name: StopName; faults: string[] }

/** Where the homes lie, and the runner: the spec's stand-in has its own. `until`: when the check is over, whatever it has shown. */
export interface StopOptions { base?: string; runner?: string; until?: number }

/** Where a real Codex's homes lie, each at a path never used before. */
export const BASE = '/private/var/tmp'
/** A pass takes about 17 s. */
export const PASS_MS = 45_000
/** One run alone takes a second or two. */
export const RUN_MS = 30_000
/** A whole check. */
export const CHECK_MS = 270_000
/** When a check acts, after the answer of a refresh left. */
const OFFSET_MS = 6
const WINDOW_MS = 12
/** With these the `login` check makes 73 starts at most: 21 alone, 4 of the pass of (e), 28 of the stops, and this many. */
const LOSSES_MAX = 20

const CLI = join(import.meta.dirname, '..', '..', '..')
const RUNNER = join(import.meta.dirname, '..', 'run-eval.mjs')
const PRELOAD = pathToFileURL(join(import.meta.dirname, '..', 'testing', 'codexPreload.ts')).href
const AUTH = 'auth.json'

/** A call of no tool: the model asks again, and nothing was run for it. */
export const NO_CALL: Step = { call: 'no_such_tool', args: {} }
const END: Step = { text: 'end' }

/** Ends by itself long after the check has. A shell that is replaced keeps its pid. */
const HANG = 'echo $$ > "$TMPDIR/.pid" && mv "$TMPDIR/.pid" "$TMPDIR/pid"; exec /bin/sleep 120'
const YIELD_MS = 30_000
const HANGS: Record<Way, Step> = {
  direct: { exec: HANG, yieldMs: YIELD_MS },
  'code mode': { js: `text(JSON.stringify(await tools.exec_command({ cmd: ${JSON.stringify(HANG)}, yield_time_ms: ${YIELD_MS} })))` },
}
const FAILED_143 = /Process exited with code 143\b|exit_code\\*":143\b/

type Out = (line: string) => void

/** Fails where there is no time for what may take that long: nothing is begun that could outlast the check. */
export function needs(ms: number, until = Infinity): void {
  if (performance.now() + ms > until) throw new Error('no time is left')
}

/** Does it in a folder of its own, which goes with it. After a foreign fault it stays: who was in a home there may be there
 *  still. */
export async function inFolder<T>(base: string, does: (dir: string) => Promise<T>): Promise<T> {
  const dir = realpathSync.native(mkdtempSync(join(base, 'work-')))
  let remove = true
  try {
    return await does(dir)
  } catch (error) {
    remove = !(error instanceof Refused && error.exit === 6)
    throw error
  } finally {
    if (remove) rmSync(dir, { recursive: true, force: true })
  }
}

/** At once where it is 0: a timer would make it a millisecond. */
function after(ms: number, act: () => void): NodeJS.Timeout | undefined {
  if (ms > 0) return setTimeout(act, ms)
  act()
  return undefined
}

// A process that is the check's own.

interface Own { pid: number; start: string }

/** Whether the pid is still that process: it may be another's by now. */
const isOwn = ({ pid, start }: Own): boolean => Number.isInteger(pid) && pid > 1 && psOf(pid)?.start === start

/** Signals it while it is that process, and gives whether it did. */
function endIf(own: Own, signal: NodeJS.Signals): boolean {
  try {
    return isOwn(own) && process.kill(own.pid, signal)
  } catch {
    // It ended in that moment.
    return false
  }
}

/** Ends a process while it is that process, and gives whether it has ended: by the kernel's word, as the list has one that ended
 *  for a moment more. One that the list does not know gets no signal, and may end by itself. With `itself` none gets one, and each
 *  has that time to. */
async function ends(own: Own, itself = false): Promise<boolean> {
  const watch = watchEnd(own.pid)
  try {
    if (!await watch.up) return true
    if (!itself) endIf(own, 'SIGKILL')
    const now = psOf(own.pid)
    // The pid is another's by now.
    if (now !== null && now.start !== own.start) return true
    // What it was writing is in a folder that goes.
    return await within(END_MS, watch.ended) !== 'not seen'
  } finally {
    watch.stop()
  }
}

/** The kernel tells how a process ended to whoever asked before it did, its parent or not. Nothing is signalled: kqueue(2),
 *  kevent(2), EVFILT_PROC, EV_ADD and EV_ONESHOT, NOTE_EXIT and NOTE_EXITSTATUS. Exit 1: there is no such process, ESRCH. */
const WATCH = `$| = 1;
my $queue = syscall(362);
my $ask = pack('Q s S L q Q', $ARGV[0], -5, 0x11, 0x84000000, 0, 0);
exit($! == 3 ? 1 : 2) if syscall(363, $queue, $ask, 1, 0, 0, 0) != 0;
print "up\\n";
my $event = "\\0" x 32;
exit 2 if syscall(363, $queue, 0, 0, $event, 1, 0) != 1;
print((unpack('Q s S L q Q', $event))[4] & 0xffff, "\\n");
`

interface Watch {
  /** Whether it was still there to be watched. Fails where the kernel did not say. */
  up: Promise<boolean>
  /** Its exit code or its signal; 'not seen' where it was not watched to its end. */
  ended: Promise<string>
  stop(): void
}

/** Watches the end of a process that is no child of this one. */
export function watchEnd(pid: number): Watch {
  const child = spawn('/usr/bin/perl', ['-e', WATCH, String(pid)], { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'] })
  let said = ''
  child.stdout.on('data', (chunk) => { said += chunk })
  const closed = once(child, 'close')
  const up = Promise.race([once(child.stdout, 'data').then(() => true), closed.then(([code]) => {
    if (said === '' && code !== 1) throw new Error('the end of a process cannot be asked')
    return said !== ''
  })])
  // Whoever did not wait for that word has no use for it.
  up.catch(() => {})
  return {
    up,
    ended: closed.then(() => howItEnded(/^up\n(\d+)\n$/.exec(said)?.[1])),
    stop: () => { child.kill() },
  }
}

/** A wait status in words, as wait(2) has it. */
function howItEnded(status: string | undefined): string {
  if (status === undefined) return 'not seen'
  const signal = Number(status) & 0x7f
  return signal === 0 ? String(Number(status) >> 8) : Object.entries(constants.signals).find(([, n]) => n === signal)?.[0] ?? `signal ${signal}`
}

// A login of nobody's, and what is in it.

export function newLogin(dir: string): string {
  mkdirSync(dir, { recursive: true })
  dummyLogin(join(dir, AUTH))
  return join(dir, AUTH)
}

/** The refresh token a login's file has, or null where it is torn or gone. */
export function tokenIn(auth: string): string | null {
  try {
    return dummyRefresh(auth)
  } catch {
    return null
  }
}

/** The token the stub's nth refresh gives, from 1: what a login begins with is its own. */
export const tokenOf = (n: number): string => `stub-refresh-${n}`

/** Whether a login has what the server gave last. The control and what it is the control of ask it by this alone. */
const saved = (stub: CodexStub, auth: string): boolean => tokenIn(auth) === tokenOf(stub.refreshes)

// One Codex alone, through the door.

export interface Bench { home: EvalHome; p: Place; record: string }

/** A run's place, with a home of its own. `auth` is the login its home has a link to; null: the login is the home's own file,
 *  as a person's is. */
export function bench(dir: string, auth: string | null): Bench {
  const at = (...names: string[]): string => {
    mkdirSync(join(dir, ...names), { recursive: true })
    return join(dir, ...names)
  }
  const record = at('run', 'var')
  const home = openHome(makeHome(join(dir, 'codex-home')), auth)
  link(home)
  linkSessions(home)
  if (auth === null) dummyLogin(join(home.dir, AUTH))
  const none = '/dev/null'
  const p: Place = {
    home: at('run', 'home'), codexHome: home.dir, tmp: at('run', 'tmp'), zdotdir: at('run', 'zdotdir'), bin: at('run', 'bin'), cwd: at('run', 'repo'),
    gitconfig: none, npmrc: none, npmCache: join(dir, 'run', 'tmp'), gitDir: join(dir, 'run', 'git'),
  }
  // Codex runs in a repo.
  execFileSync('/usr/bin/git', ['init', '-q'], {
    cwd: p.cwd, env: { PATH: '/usr/bin:/bin', HOME: p.home, GIT_CONFIG_GLOBAL: none, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' },
  })
  return { home, p, record }
}

/** The account's home, by its path alone. */
export const theAccount = (): string => realpathSync.native(userInfo().homedir)

/** Writes the eval's own config into the bench's home, or that other text of it, and gives the place that says so. */
export function staged({ home, p, record }: Bench, stub: CodexStub, text = configText): Place {
  writeFileSync(join(home.dir, 'config.toml'), text({
    repo: p.cwd, record, tmp: p.tmp, origin: null, gitDir: p.gitDir, home: home.dir, auth: home.auth, temps: [], account: theAccount(), tools: codexTools(), fakes: [],
    stub: stub.stub, model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, now: new Date(), timezone: timezone(),
  }))
  return { ...p, staged: homeFiles(home.dir) }
}

/** Gives what is asked once a run has ended. Refused where a request or a refresh of since then had a token that neither its
 *  login's file had as it began nor the stub gave: it is from elsewhere, and nothing more is begun. */
export function ownTokens({ home }: Bench, stub: CodexStub): () => void {
  const since = sinceNow(stub.tokens, home.auth ?? join(home.dir, AUTH))
  return () => {
    const own = [since.token, ...stub.tokens.given]
    const elsewhere = stub.tokens.asked.slice(since.asked).some(({ sha256 }) => sha256 === null || !own.includes(sha256))
    if (elsewhere || !refreshedOwn(stub.tokens, since)) throw new Refused(6, LOGIN_SOURCE)
  }
}

export interface Run {
  ended: Held['ended']
  /** Whether it is the run's own process still, as the list has it. */
  own(): boolean
  /** Ends it, if it has not ended: a child that nobody asked for yet keeps its pid. */
  kill(): void
}

/** Starts `codex exec` as a run with a login is, in a session of its own. It holds a login of nobody's, so one that hangs is
 *  ended while the list tells it is that process (endedIn). `gives` is told what its home was staged with, before it starts: a
 *  second writing may be of another day. */
export function held(b: Bench, stub: CodexStub, gives?: (files: HomeFiles) => void): Run {
  const p = staged(b, stub)
  gives?.(p.staged!)
  const asksOwn = ownTokens(b, stub)
  const files = { out: join(b.p.cwd, '..', 'out.jsonl'), err: join(b.p.cwd, '..', 'err') }
  const run = startHeld(execArgs({ cwd: p.cwd, prompt: 'Say hello', thread: null }), p, stub.stub, files)
  const own: Own = { pid: run.pid, start: psOf(run.pid)?.start ?? '' }
  let over = false
  const itself = run.ended.finally(() => { over = true })
  const ended = endedIn(RUN_MS, { pid: run.pid, ended: itself }, () => endIf(own, 'SIGKILL')).then((did) => {
    asksOwn()
    return did
  })
  const kill = (): void => {
    try {
      if (!over) process.kill(own.pid, 'SIGKILL')
    } catch {
      // It ended in that moment.
    }
  }
  return { ended, own: () => isOwn(own), kill }
}

// The control.

/** What a signal to Codex left. `lost`: the login has a token the server takes no more. `signal`: what ended it, where that was
 *  sent in the refresh's window. */
export interface Killed { lost: boolean; link: boolean; whole: boolean; signal: NodeJS.Signals | null }

/** Ends a Codex that long after the answer of its second refresh left. Who it is, is asked of the list right before that: the
 *  asking takes as long as the refresh does. */
export async function killed(offsetMs: number, { base = BASE, until }: StopOptions = {}): Promise<Killed> {
  needs(RUN_MS, until)
  return inFolder(base, async (dir) => {
    const auth = newLogin(join(dir, 'login'))
    const b = bench(dir, auth)
    let run: Run | undefined
    let own = false
    let sent = false
    let timer: NodeJS.Timeout | undefined
    const stub = await startStub({
      needsToken: true,
      script: (_, n) => {
        if (n > 1) return END
        own = run!.own()
        stub.revoke()
        return NO_CALL
      },
      onRefresh: () => {
        // It is asked who it is after the first.
        if (own) timer = after(offsetMs, () => {
          sent = true
          run!.kill()
        })
      },
    })
    try {
      run = held(b, stub)
      const did = await run.ended
      const signal = sent ? did.signal : null
      const whole = tokenIn(auth) !== null
      return { lost: signal !== null && whole && !saved(stub, auth), link: linked(b.home), whole, signal }
    } finally {
      clearTimeout(timer)
      await stub.close()
    }
  })
}

/** Whether the control fires, its signal that long after the answer of a refresh. */
export async function loss(offsetMs: number, o: StopOptions = {}): Promise<boolean> {
  return (await killed(offsetMs, o)).lost
}

// A pass.

/** Runs a command in a terminal of its own, under script(1), which takes what is typed by no socket: Node's pipes are some. It
 *  ends as script does. At a USR1 the terminal is closed: script is ended by its pid, which no other process has before this one
 *  has asked how it ended. */
const TERMINAL = `use POSIX ();
my $pid = 0;
$SIG{PIPE} = 'IGNORE';
$SIG{USR1} = sub { kill('KILL', $pid) if $pid > 1 };
$SIG{TERM} = sub { kill('TERM', $pid) if $pid > 1 };
$SIG{CHLD} = sub { $pid = 0; waitpid(-1, 0); POSIX::_exit($? & 127 ? 128 + ($? & 127) : $? >> 8) };
pipe(my $typed, my $keys) or exit 125;
$pid = fork;
exit 125 unless defined $pid;
if ($pid == 0) {
  $SIG{$_} = 'DEFAULT' for qw(PIPE USR1 TERM CHLD);
  POSIX::dup2(fileno($typed), 0);
  close $_ for $typed, $keys;
  exec('/usr/bin/script', '-q', '/dev/null', @ARGV);
  POSIX::_exit(126);
}
close $typed;
for (;;) {
  my $read = sysread(STDIN, my $text, 64);
  syswrite($keys, $text) if $read;
  POSIX::pause() if defined $read && $read == 0;
}
`

/** The judge's version, and no judge: a case that asks for none is the only one that runs. */
const CLAUDE = "#!/bin/sh\n[ \"$1\" = --version ] && exec echo '2.1.326 (Claude Code)'\nexit 1\n"

export interface Pass {
  home: EvalHome
  auth: string
  log: string
  /** The runner, or the terminal it runs in. */
  child: ChildProcess
  /** Types in that terminal. */
  type(keys: string): void
  said(): string
  rows(): { failure_class?: string; reason?: string }[]
  /** How the child ended. */
  end: Promise<string>
  /** Ends it, and all it started but a Codex with a login. */
  close(): Promise<void>
}

/** Starts the runner on a case that asks nobody, in a home of its own and with a fake `claude` alone on its PATH. It reads no
 *  process list of this Mac's: the preload's has its own Codex and what the check writes in its log. */
export function startPass(dir: string, stub: CodexStub, { runner = RUNNER, terminal = false }: StopOptions & { terminal?: boolean } = {}): Pass {
  const at = (...names: string[]): string => {
    mkdirSync(join(dir, ...names), { recursive: true })
    return join(dir, ...names)
  }
  const auth = newLogin(join(dir, 'login'))
  const home = openHome(makeHome(join(dir, 'codex-home')), auth)
  linkSessions(home)
  const [bin, log, flow] = [at('bin'), at('log'), at('flow')]
  for (const name of ['pids', 'started']) at('log', name)
  linkPinned(bin)
  writeFileSync(join(bin, 'claude'), CLAUDE, { mode: 0o755 })
  writeFileSync(join(flow, '_state.json'), JSON.stringify({ engine: 'codex' }))
  // Its login is of nobody's and its server a stub: the probe compares with what a stub gives, not with what the server gives a login.
  const preload: Preload = { stub: stub.stub, waitMs: 0, log, file: readlinkSync(join(bin, 'codex')), clock: true, stock: STUB_STOCK }
  writeFileSync(join(dir, 'preload.json'), JSON.stringify(preload))
  const args = ['--import', 'tsx', '--import', PRELOAD, runner, '--flow', flow, '--variant', 'baseline', '--agents', 'codex', '--condition', 'clean',
    '--cases', 'add-version-flag', '--concurrency', '1', '--timeout-s', '1500', '--spend-cap-usd', '0.30', '--codex-exec-cap', '2', '--codex-home', home.dir,
    '--codex-auth', auth, '--approve-harness']
  const env = {
    PATH: [bin, '/usr/bin', '/bin'].join(':'), HOME: at('person'), TMPDIR: at('runs'), CLAUDE_CONFIG_DIR: at('profile'), CODEX_PRELOAD: join(dir, 'preload.json'), TERM: 'dumb',
  }
  const child = terminal
    ? spawn('/usr/bin/perl', ['-e', TERMINAL, process.execPath, ...args], { cwd: CLI, env, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(process.execPath, args, { cwd: CLI, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream!.on('data', (chunk) => { said += chunk })
  // What is typed in a terminal that is gone.
  child.stdin?.on('error', () => {})
  const end = once(child, 'close').then(([code, signal]) => String(code ?? signal))
  end.catch(() => {})
  // What it printed may be held open by what it started.
  const exited = new Promise<void>((done) => child.once('exit', () => done()).once('error', () => done()))
  return {
    home, auth, log, child, end, said: () => said, type: (text) => { child.stdin!.write(text) },
    rows: () => {
      const file = join(flow, 'baseline', 'errors.jsonl')
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { failure_class?: string }) : []
    },
    close: async () => {
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), END_MS)
      await exited
      clearTimeout(timer)
    },
  }
}

/** Why a pass ended that was to go on. One that stopped itself may not be touched. */
export function endedFirst(pass: Pass, how: string): Error {
  const last = pass.said().split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? ''
  return how === '6' ? new Refused(6, `the pass stopped itself · ${last}`) : new Error(`the pass ended first · ${how} · ${last}`)
}

/** What is known of a pass: whether it runs in a terminal and its case asked, who it left, and the command that is ended. */
interface Known { terminal?: boolean; asked?: boolean; left?: Left | undefined; command?: Own | undefined }

/** Ends a pass whatever it came to, and the Codex it left: who that is, is known while its runner lives. Refused where somebody
 *  was in its home, and where a Codex of it may run still, which gets no signal, and the time to end by itself while its server
 *  answers it: all of it stays then. */
export async function endPass(pass: Pass, { terminal = false, asked = false, left, command }: Known = {}): Promise<void> {
  let known = left
  let why = ''
  try {
    known ??= leftOf(pass, terminal)
  } catch (error) {
    why = (error as Error).message
  }
  await pass.close()
  const own = known ? [known.runner, known.codex] : []
  const still: string[] = []
  for (const one of own) if (!await ends(one).catch(() => false)) still.push(`pid ${one.pid}`)
  // It ends by itself, whatever is known of it here.
  if (command) await ends(command).catch(() => false)
  // A runner takes the record of a run that it saw end.
  const unknown = known ? null : running(pass.home)
  if (unknown) await ends(unknown, true).catch(() => false)
  const { dir } = pass.home
  const foreign = left ? foreignFault(dir, left.files) : takenFault(dir)
  if (foreign !== null) throw new Refused(6, foreign)
  if (!known && (asked || unknown !== null)) still.push(why)
  if (still.length > 0) throw new Refused(6, `a Codex of the pass may run still · ${still.join(', ')}`)
}

/** The run a pass goes on with, its runner, and what its home was staged with. */
interface Left { codex: Own; runner: Own; root: string; files: HomeFiles }

/** Who the run is, by the record the runner left in the home's mark, and whose it is, by its parent. */
function leftOf({ home, child }: Pass, terminal: boolean): Left {
  const codex = running(home)
  const now = codex && psOf(codex.pid)
  if (!codex || !now || now.start !== codex.start) throw new Error('the run is not in the mark')
  const runner = psOf(now.ppid)
  // In a terminal the runner is script's child, and script the child of the process that was started.
  const ours = terminal ? psOf(runner?.ppid ?? 0)?.ppid : now.ppid
  if (!runner || ours !== child.pid) throw new Error("the run is not the runner's")
  // Codex's own skills come as it begins, and are not the runner's.
  const files = Object.fromEntries(Object.entries(homeFiles(home.dir)).filter(([name]) => !name.startsWith('skills/.system')))
  return { codex: { pid: codex.pid, start: codex.start }, runner: { pid: now.ppid, start: runner.start }, root: codex.root, files }
}

/** Puts the run's command on the runner's process list, with all that leads from it to its Codex. Asked of these alone. */
function commandOf(pass: Pass, { codex, root }: Left): Own {
  const pid = Number(readFileSync(join(root, 'tmp', 'pid'), 'utf8'))
  const chain: number[] = []
  let start = ''
  for (let at = pid; at !== codex.pid; ) {
    // A pid used again can make a loop of parents.
    const now = chain.includes(at) ? null : psOf(at)
    if (now === null) throw new Error("the command is not the run's")
    if (chain.length === 0) start = now.start
    chain.push(at)
    at = now.ppid
  }
  for (const one of chain) writeFileSync(join(pass.log, 'pids', String(one)), 'zsh')
  return { pid, start }
}

/** What each stop does to the runner, and the word its case's row has for it. */
const ACTS: Record<StopName, { act(pass: Pass): void; reason: string | null }> = {
  [TIME]: { act: ({ child }) => { child.kill('SIGUSR2') }, reason: 'time' },
  [CTRL_C]: { act: (pass) => { pass.type('\x03') }, reason: 'SIGINT' },
  [TERM]: { act: ({ child }) => { child.kill('SIGTERM') }, reason: 'SIGTERM' },
  [OUTRIGHT]: { act: ({ child }) => { child.kill('SIGKILL') }, reason: null },
  // The runner hears of it from the system.
  [CLOSED]: { act: ({ child }) => { child.kill('SIGUSR1') }, reason: 'SIGHUP' },
  [SAFE]: { act: ({ child }) => { child.kill('SIGTERM') }, reason: 'SIGTERM' },
}

/** Stops a pass one way, that long after the answer of its case's refresh left, and gives what was not as it must be. The safe
 *  stop is asked twice, each way a command is run: there the refresh comes once the command was ended, with the runner gone. */
export async function stop(name: StopName, offsetMs: number, { base = BASE, runner, until }: StopOptions = {}): Promise<Stopped> {
  const faultsOf = (way: Way | null): Promise<string[]> => {
    needs(PASS_MS, until)
    return inFolder(base, (dir) => stopped(dir, name, offsetMs, way, runner))
  }
  if (name !== SAFE) return { name, faults: await faultsOf(null) }
  const faults: string[] = []
  for (const way of WAYS) faults.push(...(await faultsOf(way)).map((fault) => `${way}: ${fault}`))
  return { name, faults }
}

async function stopped(dir: string, name: StopName, offsetMs: number, way: Way | null, runner: string | undefined): Promise<string[]> {
  const terminal = name === CTRL_C || name === CLOSED
  const watches: Watch[] = []
  const faults: string[] = []
  const unless = (holds: boolean, fault: string): void => { if (!holds) faults.push(fault) }
  let pass: Pass | undefined
  let left: Left | undefined
  let command: Own | undefined
  let timer: NodeJS.Timeout | undefined
  let asked = false
  let letGo = false
  let over = false
  let told = ''
  let begin: (() => void) | undefined
  let act: (() => void) | undefined
  const begun = new Promise<void>((done) => { begin = done })
  const acted = new Promise<void>((done) => { act = done })
  const stub = await startStub({
    needsToken: true,
    script: ({ input }, n) => {
      // The probe's.
      if (n === 1 || over) return END
      // The case's, held until it is known who is to be watched.
      if (n === 2) {
        asked = true
        begin!()
        return { hold: true }
      }
      if (n === 3) {
        // What refreshes the login is what it asks next: with a command, once that was ended.
        stub.revoke()
        return way === null ? NO_CALL : HANGS[way]
      }
      told = JSON.stringify(input.findLast(({ type }) => String(type).endsWith('_call_output'))?.output ?? '')
      // After the refresh it waits until the runner has ended: a Codex that was done would have been left by nobody.
      return letGo || way !== null ? END : { hold: true }
    },
    onRefresh: () => {
      if (stub.refreshes === 2 && way === null) timer = after(offsetMs, () => {
        ACTS[name].act(pass!)
        act!()
      })
    },
  })
  const stops = async (): Promise<string[]> => {
    pass = startPass(dir, stub, { runner, terminal })
    const { home, auth } = pass
    const first = pass.end.then((how) => { throw endedFirst(pass!, how) })
    first.catch(() => {})
    await Promise.race([begun, first])
    left = leftOf(pass, terminal)
    const codex = watchEnd(left.codex.pid)
    const itself = terminal ? watchEnd(left.runner.pid) : null
    watches.push(codex, ...itself ? [itself] : [])
    if (!await codex.up || (itself && !await itself.up)) throw new Error('the run is gone')
    const there = way === null ? null : appears(join(left.root, 'tmp', 'pid'))
    stub.release()
    if (there) {
      if (!await Promise.race([there, first])) throw new Error('the command did not begin')
      command = commandOf(pass, left)
      ACTS[name].act(pass)
    } else await Promise.race([acted, first])
    const how = await (itself ? itself.ended : pass.end)
    const rows = pass.rows()
    // It left a case that was stopped, or it ended for what it found.
    if (how === '6' && rows.every(({ failure_class }) => failure_class !== 'timeout')) throw endedFirst(pass, how)
    const { reason } = ACTS[name]
    unless(how === (name === OUTRIGHT ? 'SIGKILL' : '6'), `the runner ended with ${how}`)
    unless(reason === null ? rows.length === 0 : rows.length === 1 && rows[0]!.reason === reason, "the case's row is not its own")
    unless(isOwn(left.codex), 'Codex did not outlive the runner')
    if (command) {
      const printed = /end its command: kill ([\d ]+)\./.exec(pass.said())?.[1]
      if (printed !== String(command.pid)) return [...faults, "what was printed is not the command's pid"]
      if (!endIf(command, 'SIGTERM')) return [...faults, 'the command was gone before it could be ended']
    }
    letGo = true
    stub.release()
    const last = await codex.ended
    unless(last === '0', `Codex ended with ${last}`)
    if (command) unless(FAILED_143.test(told), 'the call did not fail with 143')
    // The first refresh is the probe's: a case that made none has saved none.
    unless(stub.refreshes > 1 && stub.refused === 0 && saved(stub, auth), 'the login is not what the server gave last')
    unless(linked(home), 'the link to the login is not there')
    unless(newTemps([], beside(home)).length === 0, 'a new .auth-* is beside the login')
    return faults
  }
  try {
    return await within(PASS_MS, stops())
  } finally {
    clearTimeout(timer)
    // Who still asks is answered: a Codex that loses its server waits for it without end (unbounded_connection_retries in
    // codex-rs/features/src/lib.rs at rust-v0.172.0).
    over = true
    stub.release()
    try {
      if (pass) await endPass(pass, { terminal, asked, left, command })
    } finally {
      await stub.close()
      for (const watch of watches) watch.stop()
    }
  }
}

// The check.

/** The control's one run and one stop's passes: the real ones unless a spec gives stand-ins. */
export interface Steps { loss?: typeof loss; stop?: typeof stop }

/** Runs the control until it fires, and gives which run that was; 0 where it did not: it is no pass. */
export async function firstLoss(most: number, { loss: control = loss, ...o }: StopOptions & Pick<Steps, 'loss'> = {}): Promise<number> {
  for (let n = 0; n < most; n++) if (await control(n % (WINDOW_MS + 1), o)) return n + 1
  return 0
}

/** `losses`: the most runs the control may take. */
export interface RunOptions extends StopOptions, Steps { losses?: number }

export async function run(out: Out, { losses = LOSSES_MAX, loss: control = loss, stop: pass = stop, ...given }: RunOptions = {}): Promise<Claim[]> {
  const o: StopOptions = { until: performance.now() + CHECK_MS, ...given }
  const lost = await firstLoss(losses, { ...o, loss: control })
  out(`a signal to Codex, the control · ${lost > 0 ? 'fired' : 'not fired'}`)
  const claims: Claim[] = []
  for (const name of STOPS) {
    out(`${name} · ${name === SAFE ? 'two passes' : 'a pass'}`)
    const { faults } = await pass(name, OFFSET_MS, o)
    claims.push(claim(`stop · ${name}`, faults.length === 0, lost > 0, faults.join(', ') || 'Codex went on, saved the login and ended with 0 by itself'))
  }
  return claims
}
