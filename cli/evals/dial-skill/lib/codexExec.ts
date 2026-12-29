/**
 * One guarded `codex exec`, and what is made of its end. A signal in the middle of a token's refresh can end a login, and so
 * can two Codex that refresh it at once: a run that holds one starts with no other Codex in the eval's home or in a home that
 * links the login (lib/codexOthers.ts `blocking`), in a home that is as it was staged, and is never signalled. One in the
 * login's own folder is passed by, as the account's own Codex shares that login (#5468), and so is a short one of Harness's own
 * daemon (codexOthers.ts `ofHarness`). Past its time a run is left as it is and the pass ends. A run on a stub is cut as
 * Claude's are.
 */
import { execFile, execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { killWorkingIn, type Exit } from './agents.js'
import { checkPin, CodexChanged, execArgs, Refused, runCut, startHeld, type Held, type Place, type Stub } from './codex.js'
import { foreignFault, isChanged, rolloutOf } from './codexForeign.js'
import {
  beside, clear, foreignIn, isRetired, leaveHome, link, linked, loginsFault, newTemps, notLinked, ownerOf, passFault, retire, running, setRunning, startFault,
  takeHome, unlinkAuth, type EvalHome, type Owner, type Running,
} from './codexHome.js'
import {
  atWork, blocking, commandPids, HARNESS, isBrief, Looks, ofHarness, ofOrca, readTable, startedAt, startOf, tell, waitForOthers, type Ignored, type Login,
  type Proc,
} from './codexOthers.js'
import { codexRun, readExec, type CodexRun, type ExecRead, type Expected, type LoginWeek } from './codexRollout.js'
import { seam } from './codexSeam.js'
import { accessSha, carried, LOGIN_SOURCE, sinceNow, tokensOf, type Since } from './codexStub.js'
import { rowFault } from './flow-rows.js'

/** The codex* of the terminal app, and the brief ones, Harness's daemon's too, that were seen beside a run, the first of
 *  them, and how many more. It goes in a row: no path and no command line. */
export interface Beside { seen: { pid: number; first: string; last: string }[]; more: number }

/** A Codex with a login that still runs, and the commands a person may end to stop it. */
export interface Left { pid: number; ranS: number; commands: number[]; root: string; beside?: Beside }

/** What an exec gives. `beside` is there when any was seen. */
export type ExecRun = CodexRun & { beside?: Beside }

/** What ends the pass, with its exit code and the row's fixed word (flow-codex/metrics.md). Its cause is the run, when there is one. */
export class Stop extends Error {
  override name = 'Stop'
  constructor(readonly exit: 2 | 3 | 5 | 6, message: string, readonly failure_class: string, readonly reason?: string, options?: ErrorOptions) {
    super(message, options)
  }
}

/** What exec needs of a stage (lib/codexStage.ts CodexStaged is one). `held`: a Codex with a login may live in it. */
export interface Run { root: string; place: Place; expected: Omit<Expected, 'turn'>; held: boolean }

/** `timeoutMs` 0 leaves the run unbounded. `take` writes its exec line, or throws. */
export interface Exec { run: Run; prompt: string; turn: 1 | 2; thread: string | null; timeoutMs: number; take(): void }

/** A run with a login that goes on. `own` is it on the process list; `other`: another Codex was seen beside it. `orcas` are
 *  Orca's and the brief ones, each by its pid and start, and `past` those of the last look that are only counted, in `more`.
 *  `brief`: when a look first saw each brief one of the last look, and each of Harness's daemon's, and how long it may live.
 *  `listed`: the Codex open and idle right before its start, by pid and start, and `idle` those of them still idle at the last
 *  look. */
interface Live {
  pid: number
  startedAt: number
  root: string
  own: Proc | null
  other: boolean
  orcas: Map<string, Beside['seen'][number]>
  past: Set<string>
  more: number
  brief: Map<string, { first: number; ms: number }>
  listed: Set<string>
  idle: Set<string>
}

/** How a run ended. `home`: the door found the home not as it was. `faults`: what else the pass stops for. `brought`: whether its
 *  requests had the token of its login's file, where there is a stub that can tell. */
interface Ended {
  out: string
  err: string
  code: number | null
  signal: NodeJS.Signals | null
  home: Refused | null
  faults: [message: string, failure_class: string][]
  timedOut: boolean
  unswept: boolean
  beside?: Beside
  brought?: boolean | null
}

const LOOK_EVERY_MS = 2_000
/** Codex's host ends with its connection, so a moment after Codex. */
const GONE_MS = 10_000
const LSOF_TIMEOUT_MS = 10_000
const LOOKS_MAX = 5
/** Of Orca's own codex and the brief ones beside a run, in what it gives and on a row. */
export const BESIDE_MAX = 20
/** A brief codex* prints and ends in about a second: one on the list this long is another Codex. ps gives a start to the
 *  second, so one that ran a second or less is always younger. */
const BRIEF_MS = 2_000
/** Harness's daemon bounds each codex it runs, its longest bound being a plugin's copy: COPY_MS in
 *  src/devices/codexPlugin.ts, kept here as a number as that module's imports take the CLI's config, which a test of this kit
 *  refuses. One of its own past that is another Codex (#5468). */
const HARNESS_MS = 60_000
const SAID_MAX = 500

const HOST = 'codex-code-mode-host'
const NO_MARK = 'the mark in the home cannot be written'
const UNSWEPT = 'what a run started may still run'
const NEW_TEMP = 'a new .auth-* is beside the login'
/** A new .auth-* beside the login pauses the pass (exit 3), where it stopped it before: the login's folder is shared with the
 *  account's own Codex (#5468), whose refresh writes one there and renames it. Nothing there is opened, moved or removed, and the
 *  next pass takes it for one from before it began. */
const AUTH_TEMP = 'auth_temp'

export class CodexRunner {
  readonly holdsLogin: boolean
  readonly #home: EvalHome
  readonly #stub: Stub | null
  readonly #ignored: Ignored[]
  readonly #login: Login
  readonly #out: (line: string) => void
  #begun = false
  #retired = false
  /** The names beside the login when the pass began. */
  #before: string[] = []
  #live: Live | null = null
  #left: Left | null = null
  /** What the looks read lately, across runs: an open Codex is told idle or at work by them. */
  readonly #seen = new Looks()
  /** The Codex open and idle at the look right before the last start, by pid and start. */
  #idle = new Set<string>()

  constructor(o: { home: EvalHome; stub: Stub | null; ignored: Ignored[]; out(line: string): void }) {
    this.holdsLogin = o.home.auth !== null
    if (this.holdsLogin === (o.stub !== null)) throw new Refused(2, 'a pass has a login or a stub')
    this.#home = o.home
    this.#stub = this.holdsLogin ? seam.stub : o.stub
    this.#ignored = o.ignored
    this.#out = (line) => o.out(line)
    // `homes` is the eval's home alone, and on a stub the account's ~/.codex too, as a stub has no login to tell a Codex by. A
    // Codex there, or in any home whose auth.json links the login, as another pass's does, can refresh it and blocks a run
    // (codexOthers.ts `blocking`). One in the folder the login is in can too, and is passed by: the person chose to run the
    // climb on the account's own login, shared with its Codex app, the daemon's usage read (a short codex app-server in
    // ~/.codex) and their own sessions (#5468). One of those may refresh it while a run holds it, and the run is then
    // rejected: run-eval.mjs runs its case or probe once more.
    const homes = [o.home.dir, ...o.home.auth === null ? [join(userInfo().homedir, '.codex')] : []]
    this.#login = { homes, auth: o.home.auth, out: this.#out, told: new Set() }
  }

  /** Takes the home for this pass, until end(). Refused, with nothing touched, while the pass that has it or the Codex of an
   *  earlier one runs. What one that has ended left is cleared. */
  begin(): void {
    const home = this.#home
    const owner = ownerOf(home)
    if (owner !== null && startedAt(owner.pid) === owner.start) throw new Refused(6, `another pass has the home · pid ${owner.pid}`)
    const left = running(home)
    if (left) {
      // Who it is cannot be asked: a stub pass reads no process list.
      if (!this.holdsLogin && !left.stub) throw new Refused(6, `a run with a login was left here · pid ${left.pid}`)
      const pid = left.stub ? workingLeft(left.root)[0] ?? null : this.#alive(left)
      if (pid !== null) throw new Refused(6, `Codex still runs · pid ${pid}`)
    }
    this.#before = besideNow(home)
    takeHome(home, owner)
    try {
      // A pass on a stub has no login, and knew of nothing beside one.
      if (left) this.#clears(left.stub ? null : owner)
      link(home)
    } catch (error) {
      this.#gives()
      throw error
    }
    this.#begun = true
  }

  async exec(q: Exec): Promise<ExecRun> {
    const left = this.interrupted()
    if (left) throw new Stop(6, `Codex still runs · pid ${left.pid}`, 'timeout', 'time')
    // A stub that takes no login is brought that of none (codexConfig.ts), and where there is no stub there is nobody to ask.
    const asked = this.#stub !== null && (!this.holdsLogin || this.#stub.oauth) ? this.#stub.base : null
    const since = await this.#ready(q.run, asked)
    q.take()
    const ended = this.holdsLogin ? await this.#held(q) : await this.#cut(q)
    if (asked !== null) ended.brought = await this.#brought(asked, since)
    return this.#made(q, ended)
  }

  /** The run that was left past its time. */
  left(): Left | null {
    return this.#left
  }

  /** What a signal's handler leaves behind, or null when no Codex with a login runs, nor what is left of one is waited for. */
  interrupted(): Left | null {
    return this.#live ? leftOf(this.#live) : this.#left
  }

  /** Looks at the home, has it cleared where it is to be, takes the link to the login, and gives the home back: after that it may
   *  be another's. Nothing while a Codex lives. In a home that is retired it only tells what is wrong with the login: nothing there
   *  is touched. Whether it told a new .auth-* beside the login, which pauses the pass and is no cause to leave the home as it is. */
  end(clears = false): boolean {
    if (!this.#begun || this.#live || this.#left) return false
    const retired = this.#isRetired()
    // Looked for whatever else is wrong: the next pass, which does not know what was staged here, would clear it.
    const foreign = retired ? null : foreignIn(this.#home)
    const temps = this.#tempFaults()
    const [first, ...rest] = [...foreign === null ? [] : [this.#foreign(foreign)], ...this.#linkFaults().map((fault) => new Stop(6, ...fault))]
    for (const message of [...rest.map(({ message }) => message), ...temps.map(([message]) => message)]) this.#out(message)
    if (first) throw first
    if (retired) return temps.length > 0
    // The runner's exit has cut it (killAgents), and nobody came back to say so.
    if (!this.holdsLogin) this.#mark(null)
    if (clears) clear(this.#home)
    if (unlinkAuth(this.#home) === 'replaced') throw new Stop(6, notLinked(this.#home), 'link_replaced')
    leaveHome(this.#home)
    this.#begun = false
    return temps.length > 0
  }

  /** Clears what the Codex of an earlier pass left, which has ended. What that one was staged with, nobody knows any more, and
   *  what it left beside the login nobody was there to tell. */
  #clears(owner: Owner | null): void {
    const temp = owner !== null && newTemps(owner.temps, this.#before).length > 0 ? NEW_TEMP : null
    try {
      const foreign = foreignFault(this.#home.dir, null)
      if (foreign !== null) throw new Refused(6, this.#foreign(foreign).message)
      setRunning(this.#home, null)
      clear(this.#home)
    } catch (error) {
      // Told now or never: the next pass takes what is beside the login for what was there before.
      for (const fault of [temp, loginsFault(this.#home)]) if (fault !== null && fault !== (error as Error).message) this.#out(fault)
      throw error
    }
    if (temp !== null) throw new Refused(3, temp)
  }

  /** Gives back the home of a pass that did not begin. */
  #gives(): void {
    if (this.#isRetired()) return
    try {
      leaveHome(this.#home)
    } catch {
      // It has a pass that has ended, as soon as this one has.
    }
  }

  /** The pid of the Codex a record is of, if it runs. One recorded before its start was read is any that does, and whatever works
   *  in its folder: a binary may have any name. */
  #alive({ pid, start, root }: Running): number | null {
    const table = readTable()
    if (start !== '') return table.find((p) => p.pid === pid && p.start === start)?.pid ?? null
    return blocking(table, this.#ignored, null, this.#login)[0]?.pid ?? workingLeft(root)[0] ?? null
  }

  /** Waits until no other Codex runs, and asks all a start rests on, which takes a moment. Another that came in it is waited for
   *  too, and all is asked again. */
  async #ready(run: Run, asked: string | null): Promise<Since | null> {
    for (let looks = LOOKS_MAX; ; looks--) {
      await this.#alone(() => waitForOthers(this.#ignored, this.#out, this.#login, this.#seen))
      const since = asked === null ? null : await this.#since(asked)
      this.#check(run)
      const other = await this.#alone(() => this.#working())
      if (!other) return since
      if (looks === 1) throw new Stop(6, `Codex still runs · pid ${other.pid}: pass stopped`, 'other_codex')
    }
  }

  /** Another Codex at work, or one whose work cannot be told yet, right before a start. Those idle are kept: the run goes on
   *  beside them while they stay so. */
  #working(): Proc | undefined {
    const table = readTable()
    const before = this.#seen.since(table)
    const others = blocking(table, this.#ignored, null, this.#login)
    const idle = others.filter((p) => atWork(p, before, table, this.#ignored) === false)
    this.#idle = new Set(idle.map(keyOf))
    return others.find((p) => !idle.includes(p))
  }

  /** What a look for another Codex gives. A run that holds no login needs none. */
  async #alone<T>(look: () => T): Promise<Awaited<T> | undefined> {
    try {
      return this.holdsLogin ? await look() : undefined
    } catch (error) {
      throw error instanceof Refused ? new Stop(6, error.message, 'other_codex') : error
    }
  }

  /** Where the stub and the login's file, if there is one, are before a run, or null where the stub does not say. The file is read
   *  because there is a stub: a login that is not a dummy one has no hash (codexStub.ts). */
  async #since(base: string): Promise<Since | null> {
    const tokens = await tokensOf(base)
    return tokens && sinceNow(tokens, this.#home.auth)
  }

  /** What codexStub.ts carried says of the run's requests. Null, too, where the stub does not say. */
  async #brought(base: string, since: Since | null): Promise<boolean | null> {
    const tokens = since && await tokensOf(base)
    const { auth } = this.#home
    return tokens && since ? carried(tokens, since, auth === null ? null : accessSha(auth)) : null
  }

  /** Asked before the exec line is written, so a Codex that may not start costs none. The door asks again. */
  #check({ place }: Run): void {
    if (this.#isRetired()) throw new Stop(6, 'the home is retired', 'foreign_home')
    const others = passFault(this.#home)
    if (others !== null) throw new Stop(6, others, 'home_changed')
    const foreign = place.staged ? foreignFault(place.codexHome, place.staged, place.skillName) : null
    if (foreign !== null) throw this.#foreign(foreign)
    if (!linked(this.#home)) throw new Stop(6, notLinked(this.#home), 'link_replaced')
    const not = startFault(this.#home)
    if (not !== null) throw new Stop(6, not, 'home_changed')
    try {
      checkPin()
    } catch (error) {
      throw this.#refused(error)
    }
  }

  async #held(q: Exec): Promise<Ended> {
    const { run } = q
    const files = { out: join(run.root, `turn-${q.turn}.jsonl`), err: join(run.root, `turn-${q.turn}.err`) }
    run.held = true
    let held: Held
    try {
      // Its pid is not known yet. A runner killed right after the start leaves this.
      if (!this.#mark({ pid: process.pid, start: '', root: run.root })) throw this.#foreign(NO_MARK)
      held = startHeld(argsOf(q), run.place, this.#stub, files)
    } catch (error) {
      // A no comes before any start. What else is thrown may come after one: then nothing is taken back.
      const pid = error instanceof Refused || error instanceof Stop ? null : this.#mayRun()
      if (pid !== null) {
        this.#left = { pid, ranS: 0, commands: [], root: run.root }
        throw new Stop(6, `Codex may run · pid ${pid}`, 'error')
      }
      run.held = false
      const stop = this.#refused(error)
      if (!this.#retired) this.#mark(null)
      throw stop
    }
    const live: Live = {
      pid: held.pid, startedAt: held.startedAt, root: run.root, own: null, other: false, orcas: new Map(), past: new Set(), more: 0, brief: new Map(),
      listed: this.#idle, idle: this.#idle,
    }
    this.#live = live
    this.#look(live)
    // Where it cannot be written the one from before the start is still there, and the end tells of it.
    this.#mark({ pid: live.pid, start: live.own?.start ?? '', root: run.root })
    const watch = setInterval(() => this.#look(live), LOOK_EVERY_MS)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((done) => {
      // A whole turn of the loop later: an end that was due by then comes first, as a look may have kept the loop from it.
      if (q.timeoutMs > 0) timer = setTimeout(() => setImmediate(() => setImmediate(() => done(null))), q.timeoutMs)
    })
    const ended = held.ended.then((exit) => ({ ...exit, no: null }), (no: Refused) => ({ ...no.cause as Awaited<Held['ended']>, no }))
    const end = await Promise.race([ended, late])
    clearInterval(watch)
    clearTimeout(timer)
    if (end === null) {
      this.#left = leftOf(live)
      this.#live = null
      throw new Stop(6, ranPast(q), 'timeout', 'time')
    }
    const unswept = await this.#swept(live)
    // Not before: a signal in that wait leaves all as it is, as what is waited for may work in the root and in the home.
    this.#live = null
    run.held = false
    const told = toldOf(end.no)
    const faults = [...this.#unmarked(told.home), ...this.#linkFaults()]
    if (live.other) faults.push(['another Codex ran beside this one', 'other_codex'])
    // Last: it pauses the pass, and each of the others stops it.
    faults.push(...told.faults, ...this.#tempFaults())
    return { ...end, home: told.home, out: textOf(files.out), err: textOf(files.err), faults, timedOut: false, unswept, ...besideOf(live) }
  }

  /** The pid of a Codex that may be the run's, or null: none is on the list but those open and idle before the start. With no
   *  list to look at, the runner's own, as its mark has it. */
  #mayRun(): number | null {
    try {
      return blocking(readTable(), this.#ignored, null, this.#login).find((p) => !this.#idle.has(keyOf(p)))?.pid ?? null
    } catch {
      return process.pid
    }
  }

  /** Ends what a run left in its root, where no Codex is left: a sweep signals all that works there, and so does a check, which
   *  is why none may run where this was not done. Whether it was not. */
  async #swept(live: Live): Promise<boolean> {
    let table = this.#look(live)
    // A brief one ends in a moment, as Orca's do, while it is young: an older one is another Codex.
    const orcas = (p: Proc): boolean => ofOrca(table!, p, this.#ignored) || young(live, p, Date.now())
    const stayed = new Set<string>()
    for (let look = 0; look < LOOKS_MAX; look++) {
      // An idle one's own host is the person's, which stays.
      const host = (p: Proc): boolean => look === 0 && p.name === HOST && !live.idle.has(keyOf(p))
      const waited = blocking(table ?? [], this.#ignored, null, this.#login).filter((p) => orcas(p) ? !stayed.has(keyOf(p)) : host(p))
      if (waited.length === 0) break
      await Promise.all(waited.map(async (p) => { if (!await gone(p.pid)) stayed.add(keyOf(p)) }))
      table = this.#look(live)
    }
    // One open and idle since before the run is the person's, which works in no root of a run.
    if (table === null || blocking(table, this.#ignored, null, this.#login).some((p) => !live.idle.has(keyOf(p)))) return true
    try {
      killWorkingIn(live.root)
      return false
    } catch {
      return true
    }
  }

  async #cut(q: Exec): Promise<Ended> {
    const { run } = q
    let exit: Exit
    let no: Refused | null = null
    // A runner that is killed leaves this: what works in that folder then may be its Codex.
    const { pid, start } = ownerOf(this.#home)!
    if (!this.#mark({ pid, start, root: run.root, stub: true })) throw this.#foreign(NO_MARK)
    try {
      exit = await runCut(argsOf(q), run.place, this.#stub!, run.root, q.timeoutMs)
    } catch (error) {
      // One from after the run has what the run did.
      if (!(error instanceof Refused) || error.cause === undefined) {
        const stop = this.#refused(error)
        if (!this.#retired) this.#mark(null)
        throw stop
      }
      exit = error.cause as Exit
      no = error
    }
    const told = toldOf(no)
    const unswept = !(await emptied(run.root))
    const faults = [...this.#unmarked(told.home), ...this.#linkFaults(), ...told.faults]
    return { ...exit, out: exit.stdout, err: exit.stderr, home: told.home, faults, unswept }
  }

  /** Takes the run from the mark. A home that is not as it was is retired, which does that. What is told where it cannot be done. */
  #unmarked(home: Refused | null): Ended['faults'] {
    return home !== null || this.#mark(null) ? [] : [[this.#foreign(NO_MARK).message, 'home_changed']]
  }

  /** What an auth.json that a run left is told by, where it is not as its pass has it. */
  #linkFaults(): Ended['faults'] {
    return linked(this.#home) ? [] : [[notLinked(this.#home), 'link_replaced']]
  }

  /** The run an exec left, or what it is. A fault that is not the one it is told by is told beside it: it may be told by nothing
   *  else, then or later. */
  #made(q: Exec, ended: Ended): ExecRun {
    const read = readExec(ended.out)
    const rollout = rolloutOf(q.run.place.codexHome, q.thread ?? read.thread)
    const run: ExecRun = { ...codexRun(ended.out, rollout, { ...q.run.expected, turn: q.turn }), ...(ended.beside && { beside: ended.beside }) }
    let by = ''
    try {
      this.#verdict(q, ended, run, read, rollout)
      return run
    } catch (error) {
      by = (error as Error).message
      throw error
    } finally {
      const all = [...ended.home ? [ended.home.message] : [], ...ended.faults.map(([fault]) => fault), ...ended.unswept ? [UNSWEPT] : []]
      for (const fault of all) if (fault !== by) this.#out(fault)
    }
  }

  /** Throws what an exec is: each fault before the next is the one a person must know of first. */
  #verdict(q: Exec, ended: Ended, run: ExecRun, read: ExecRead, rollout: string | null): void {
    const { run: { place, expected } } = q
    const stop = (exit: Stop['exit'], message: string, failure_class: string, reason?: string) => new Stop(exit, message, failure_class, reason, { cause: run })
    // Why it ended: told to the person, and in no row.
    const tell = (text: string): void => {
      const said = lastSaid(text, [place.codexHome, q.run.root, ...this.#home.auth === null ? [] : [this.#home.auth]])
      if (said !== null) this.#out(said)
    }
    // Whatever is told, no pass opens it again.
    const foreign = ended.home && this.#foreign(ended.home.message, run)
    // A limit, a rejected login and a cut can each come before there is a rollout: they say why there is none.
    const why = rollout === null && (read.limited || read.rejected || ended.timedOut)
    if (run.fault?.what === 'network' && !why) {
      // One that ended before its first request shows nothing either.
      if (ended.code !== 0) tell(ended.err)
      throw stop(5, 'the network was not shown to be off', 'network')
    }
    if (foreign) throw foreign
    const [first] = ended.faults
    if (first && first[1] !== AUTH_TEMP) throw stop(6, ...first)
    // No request of the model's is no word against a run that ended before one. A whole one was answered by somebody.
    if (ended.brought === false || (ended.brought === null && read.completed)) {
      throw stop(6, `its requests were not shown to ${this.holdsLogin ? 'have the token of the login' : 'bring no token'}`, LOGIN_SOURCE)
    }
    if (first) throw stop(3, ...first)
    if (read.limited) throw stop(3, 'the Codex account limit is reached', 'account_limited')
    if (read.rejected) throw stop(6, 'the login was rejected', 'login_rejected')
    if (run.served !== null || run.fault?.what === 'model') {
      throw stop(5, `served model ${run.served ?? run.model} != requested ${expected.model}`, 'serving_substitution', 'model')
    }
    if (run.fault?.what === 'sandbox') throw stop(5, 'the run had another sandbox', 'serving_substitution', 'sandbox')
    // One that was not given all it must ends the pass, and no check runs on it: that comes first.
    const unlisted = run.fault?.class === 'unlisted'
    // It may be the account's or the login's, so no other case starts: an error that is not known, or an end with no word of why,
    // whoever made it. A run that was cut has no end of its own.
    if (!read.completed && !ended.timedOut && !unlisted) {
      tell(read.unknown || read.offline ? read.error!.replace(/\s+/g, ' ') : ended.err)
      // A network that was away comes back in minutes, so the climb waits those and runs the case again.
      if (read.offline) throw stop(3, 'Codex could not reach its service', 'offline')
      throw stop(3, 'Codex ended in an error that is not known', 'unknown_error')
    }
    if (ended.unswept && !unlisted) throw failed(UNSWEPT, 'error', run, 'unswept')
    if (ended.timedOut) throw failed(ranPast(q), 'timeout', run, 'time')
    if (run.fault === null && (run.status !== 'ok' || ended.code !== 0)) throw failed(`codex exited ${ended.code ?? ended.signal}`, 'error', run)
  }

  /** The process list, or null when it cannot be read. Another Codex that is on it may refresh the login as the run does:
   *  the terminal app's own codex, a brief one while it is younger than BRIEF_MS, and one of Harness's daemon while it is
   *  younger than HARNESS_MS, are written down, and any other that `blocking` counts stops the pass, but one open and idle
   *  before the start while it stays idle: it uses none of the login's limits (#6075). Those it passes by, as one in the
   *  login's own folder or of Harness's daemon, are told once and go on beside the run. */
  #look(live: Live): Proc[] | null {
    let table: Proc[]
    try {
      table = readTable()
    } catch {
      if (!live.other) this.#out('The process list cannot be read.')
      live.other = true
      return null
    }
    live.own ??= table.find(({ pid }) => pid === live.pid) ?? null
    const runs = table.some(({ pid, start }) => pid === live.own?.pid && start === live.own.start)
    const others = blocking(table, this.#ignored, live.own, this.#login)
    const before = this.#seen.since(table)
    const idle = others.filter((p) => live.listed.has(keyOf(p)) && atWork(p, before, table, this.#ignored) !== true)
    live.idle = new Set(idle.map(keyOf))
    const now = Date.now()
    const harness = (p: Proc): boolean => ofHarness(table, p, this.#ignored)
    // Harness's daemon reads the account's usage through a codex* of its own, in the login it shares by the person's choice
    // (#5468): one is passed by as a brief one is, within the daemon's own bound on it, and one that lives on is another Codex.
    live.brief = new Map(others.filter((p) => isBrief(p) || harness(p))
      .map((p) => [keyOf(p), { first: live.brief.get(keyOf(p))?.first ?? now, ms: harness(p) ? HARNESS_MS : BRIEF_MS }]))
    const orcas = others.filter((p) => ofOrca(table, p, this.#ignored) || young(live, p, now))
    note(live, orcas)
    for (const p of orcas.filter(harness)) {
      tell(this.#login, p, `Codex passed by · ${new Date(now).toISOString()} · pid ${p.pid} · parent ${p.ppid} ${HARNESS} · Harness's own, short`)
    }
    // Its own host has another parent once it has ended.
    const other = others.find((p) => !orcas.includes(p) && (runs || p.name !== HOST) && !idle.includes(p))
    if (other && !live.other) {
      // Where it came from, while the list still has it: by a person's look it may be gone. Names alone, no command line.
      const parent = table.find(({ pid }) => pid === other.ppid)
      const how = live.listed.has(keyOf(other)) ? 'at work' : 'started'
      this.#out(`Codex ${how} beside the run · pid ${other.pid} · ${other.path ?? other.name} · parent ${other.ppid}${parent ? ` ${parent.name}` : ''}`)
    }
    live.other ||= other !== undefined
    return table
  }

  #mark(r: Running | null): boolean {
    try {
      setRunning(this.#home, r)
      return true
    } catch {
      return false
    }
  }

  #tempFaults(): Ended['faults'] {
    let none: boolean
    try {
      none = newTemps(this.#before, beside(this.#home)).length === 0
    } catch {
      // What cannot be read is not known to be none.
      none = false
    }
    return none ? [] : [[NEW_TEMP, AUTH_TEMP]]
  }

  /** The stop a refusal of the door is, or the error as it is. */
  #refused(error: unknown): unknown {
    if (!(error instanceof Refused)) return error
    if (error.exit === 2) return new Stop(2, error.message, 'error')
    return error instanceof CodexChanged ? new Stop(6, ...changed(error)) : this.#foreign(error.message)
  }

  #foreign(message: string, cause?: CodexRun): Stop {
    if (!this.#retired && !retire(this.#home)) this.#out('The home could not be marked: use it no more.')
    this.#retired = true
    return new Stop(6, message, message === NO_MARK || isChanged(message) ? 'home_changed' : 'foreign_home', undefined, { cause })
  }

  /** Whether this pass found the home foreign, or another look of its runner did: the mark may say it where this did not. */
  #isRetired(): boolean {
    return this.#retired || isRetired(this.#home)
  }
}

/** What a changed pin is told by. */
function changed(no: CodexChanged): Ended['faults'][number] {
  return [no.message, 'codex_changed']
}

/** What the door's no after a run is of: the home, or the pin alone, which is nobody's home. */
function toldOf(no: Refused | null): Pick<Ended, 'home' | 'faults'> {
  return no instanceof CodexChanged ? { home: null, faults: [changed(no)] } : { home: no, faults: [] }
}

/** The login's week, used in percent, from which a pass with a login starts no run: the login is a person's own, shared with
 *  their own Codex, and the eval leaves them the rest of their week (the team leader's rule, #6075). */
export const LOGIN_WEEK_MAX = 85

/** What a run with a login says of the login's week: no account, a percent and a time alone. */
export function weekLine(week: LoginWeek | null): string {
  if (week === null) return 'login week unknown'
  const resets = week.resets_at === null ? 'unknown' : `${new Date(week.resets_at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
  return `login week ${Math.floor(week.used_percent)}% used · resets ${resets}`
}

/** What the pass is stopped by, from LOGIN_WEEK_MAX on, or null: a run that gave no week stops nothing. */
export function weekStop(week: LoginWeek | null): string | null {
  return week !== null && week.used_percent >= LOGIN_WEEK_MAX ? `login week at ${Math.floor(week.used_percent)}%: pass stopped before its next run` : null
}

/** What a person is told of a Codex that still runs. */
export function leftLines({ pid, ranS, commands }: Left): string[] {
  return [`Codex still runs · pid ${pid} · ${ranS} s`, commands.length > 0
    ? `To stop it, end its command: kill ${commands.join(' ')}. Never Codex itself: a signal there can end the login.`
    : 'It runs no command now: wait for it. Never end Codex itself: a signal there can end the login.']
}

/** What a person is told of the last line of what a run said, with no path, or null where it said none. `own`: the paths the
 *  runner knows, as one may hold a space. */
function lastSaid(said: string, own: string[]): string | null {
  const last = said.split('\n').map((line) => line.trim()).filter(Boolean).at(-1)
  if (last === undefined) return null
  const line = own.flatMap((path) => [path, path.replace(/^\/private(?=\/)/, '')]).reduce((text, path) => text.replaceAll(path, '/x'), last)
    .replace(/(["'`])~?\/.*?\1/g, '<path>').replace(/(?<![\w<])~?\/\S+(?: \S*\/\S*)*/g, '<path>')
  const { homedir: home, username: user } = userInfo()
  return rowFault({ line }, { home, user, host: hostname() }, 'codex') === null ? `codex said · ${line.slice(0, SAID_MAX)}` : 'codex said what cannot be shown'
}

/** The names beside the login as a pass begins. */
function besideNow(h: EvalHome): string[] {
  try {
    return beside(h)
  } catch {
    throw new Refused(2, "the login's folder cannot be listed")
  }
}

/** Whether `p` is a brief one of the last look, or one of Harness's daemon, that is younger than its bound at `now`: by its
 *  start, or by the look that first saw it, as a start that cannot be read says nothing. */
function young(live: Live, p: Proc, now: number): boolean {
  const [seen, start] = [live.brief.get(keyOf(p)), startOf(p)]
  return seen !== undefined && now - (Number.isNaN(start) ? seen.first : Math.min(start, seen.first)) < seen.ms
}

/** A pid alone may be another's by now. */
function keyOf({ pid, start }: Proc): string {
  return `${pid} ${start}`
}

/** Writes down what a look saw of Orca's, and of the brief ones. */
function note(live: Live, orcas: Proc[]): void {
  const at = new Date().toISOString()
  const past = new Set<string>()
  for (const p of orcas) {
    const { pid } = p
    const key = keyOf(p)
    const known = live.orcas.get(key)
    if (known) known.last = at
    else if (live.orcas.size < BESIDE_MAX) live.orcas.set(key, { pid, first: at, last: at })
    else {
      past.add(key)
      if (!live.past.has(key)) live.more++
    }
  }
  live.past = past
}

/** What was seen so far: a signal's handler asks while the looks go on. */
function besideOf({ orcas, more }: Live): { beside?: Beside } {
  return orcas.size > 0 ? { beside: { seen: [...orcas.values()].map((one) => ({ ...one })), more } } : {}
}

function leftOf(live: Live): Left {
  const { pid, startedAt, root } = live
  let commands: number[] = []
  try {
    commands = commandPids(readTable(), pid)
  } catch {
    // None is known, so none is named.
  }
  return { pid, ranS: Math.round((Date.now() - startedAt) / 1000), commands, root, ...besideOf(live) }
}

/** A run that failed, which stops no pass. */
function failed(message: string, failure_class: string, cause: CodexRun, reason?: string): Error {
  return Object.assign(new Error(message, { cause }), { failure_class, reason })
}

function argsOf({ run, prompt, thread }: Exec): string[] {
  return execArgs({ cwd: run.place.cwd, prompt, thread })
}

function ranPast({ timeoutMs }: Exec): string {
  return `codex ran past ${Math.round(timeoutMs / 1000)} s`
}

function textOf(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** Waits until nothing works in a cut run's folder: its host has a group of its own, so it ends a moment after the cut. */
async function emptied(root: string): Promise<boolean> {
  try {
    for (let look = 0; look < LOOKS_MAX; look++) {
      const pids = workingIn(realpathSync(root))
      if (pids.length === 0) return true
      if (!(await Promise.all(pids.map(gone))).every(Boolean)) return false
    }
  } catch {
    // What cannot be listed may be there.
  }
  return false
}

/** What works in the folder of a run that was left. Nothing does in one that is gone. */
function workingLeft(root: string): number[] {
  try {
    return lstatSync(root, { throwIfNoEntry: false }) ? workingIn(realpathSync(root)) : []
  } catch {
    throw new Refused(6, 'what works in the folder of the last run cannot be listed')
  }
}

/** As killWorkingIn lists them. */
function workingIn(dir: string): number[] {
  const listing = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-w', '-d', 'cwd', '-F', 'pn'], { encoding: 'utf8', timeout: LSOF_TIMEOUT_MS })
  const pids: number[] = []
  let pid = 0
  for (const line of listing.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line === `n${dir}` || line.startsWith(`n${dir}/`)) pids.push(pid)
  }
  return pids
}

/** Waits until a process has ended, and signals nothing: caffeinate ends with the one it is given. Whether it did. */
function gone(pid: number): Promise<boolean> {
  return new Promise((done) => {
    execFile('/usr/bin/caffeinate', ['-w', String(pid)], { timeout: GONE_MS }, (error) => done(error === null))
  })
}
