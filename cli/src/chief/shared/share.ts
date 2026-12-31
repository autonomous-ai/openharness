/**
 * One Chief for one person, on every computer of theirs (devices/harness-pro/docs/chief.md, "One Chief, every computer"):
 * the devices process's part. It gives what Chief wrote here to the person's other computers and takes what those wrote,
 * says which computer's Chief is the one that thinks and at which one they are, and has a decision answered once and a talk
 * on at one Pro.
 *
 * Every request is an exchange: each side says how far it has everything and gives what the other was last known to lack,
 * so one round makes both the same, whoever asked. A computer where Chief never ran takes part all the same.
 */
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { ChiefLine } from '../types.js'
import { Book, empty, holding, KINDS, none, pageIn, type Forgot, type Have, type Kind, type Line, type Lines, type Page } from './book.js'
import { dropSteps, expireSteps, hasLook, keepSteps } from '../watch/store.js'
import { newerOwn, ownIn, readOwn, setOwn, takeOwn, type Chosen, type Mind, type OwnModels } from './ownModel.js'

/** After a line, for those that come with it. */
export const SOON_MS = 300
/** How often a Chief at work says so to the others at work, and after how long without a word it is over. */
export const HERE_MS = 30_000
export const OVER_MS = 90_000
/** Out of reach for this long it is over sooner: a network is gone for a moment many times a day. */
export const GONE_MS = 10_000
/** For what was missed. */
export const AGAIN_MS = 10 * 60_000
/** What a computer said is as it was for this long: it is asked each AGAIN_MS at least, and has a moment to answer. */
const LATELY_MS = AGAIN_MS + 60_000
/** A tick this late says that this computer slept. */
const SLEPT_MS = 3 * HERE_MS
/** One that is on and did not answer is asked again: it may be starting, or back before the relay has noticed. Each wait is
 *  twice the last. */
export const RETRY_MS = 1_000
export const RETRY_MOST_MS = 60_000
/** The longest Chief waits, as it starts, for every other computer that is on: thinking before it has heard them, it would
 *  bring again what the person has decided there. */
export const FIRST_MS = 10_000
/** A decision is held for the computer that answers it for this long, unless its line says sooner what became of it. */
export const TAKEN_MS = 2 * 60_000
/** Chief's own answer, in Auto, waits so long for each other computer. */
export const TAKE_MS = 700
/** [isAsking]: Chief's own, in Auto, which only asks yet: it holds up none of their own words. */
interface Taken { by: string; w: string; at: number; isAsking?: true }
/** A word of where they are is told again with the next exchange. */
const MOVE_MS = 3_000
const ASK_MS = 15_000
const PRUNE_MS = 24 * 60 * 60_000
/** Chief's process has 5 s to close in (chief/host.ts), and is killed then. */
const HOLD_MS = 15_000
/** Lines in one request, before they are packed: they pack to a tenth, and are fewer where they pack badly. */
export const PAGE_BYTES = 768 * 1024
/** A pack as it is sent. The relay takes 256 KB from a computer, sealed, which adds a third. */
export const PACK_BYTES = 160 * 1024
/** What a pack may open to. */
const OPEN_BYTES = 4 * 1024 * 1024
/** More rounds than a hundred years of decisions take. */
const ROUNDS = 10_000

const pack = promisify(gzip), unpack = promisify(gunzip)
/** They said that Chief is to be quiet until then: `q` counts these, each one more than the highest its computer held. */
interface QuietLine { on: string; q: number; until: string }
/** setTimeout waits 24.8 days at most. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

const isTime = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
const isLetters = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9]{8}$/.test(value)
const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})

/** Where the person is, as each computer says it of itself. */
interface At {
  /** The number of the move by which they were last here, 0 for never: the greatest is where they are. */
  n: number
  /** When this last changed, by that computer's own clock: of two words of it the newer counts, whichever comes first. */
  w: string
  /** How long ago they last did something there (ms), as this is said. */
  ago?: number
  /** A Pro is plugged in. */
  pro?: true
  /** A talk with Chief is on. */
  talk?: true
}

/** What one side of an exchange says. */
interface Said {
  me: string
  /** What it keeps: a Chief of before the journal would be given the same lines of it again and again, and takes none. */
  kinds?: readonly Kind[]
  /** When, by that computer's own clock. */
  t?: string
  have: Have
  /** How far the other was thought to have everything: the lines come after that. */
  base: Have
  /** `{ lines, page }`, packed. */
  pack?: string
  more?: true
  /** When this side's page was written. */
  page?: string
  /** The last time the person said forget, as far as this side knows. */
  forgot?: Pick<Forgot, 'w' | 'have'>
  /** Chief is at work there, and when its Pro last came. */
  since?: string
  /** How far any Chief it knows of has thought. */
  to?: string
  at?: At
  /** The person's own models, keys and all (ownModel.ts): never a line of the book. A Chief that says none, or is older than this field,
   *  leaves what is here as it is. */
  own?: OwnModels
}

function haveOf(value: unknown): Have {
  const have = none()
  for (const kind of KINDS) for (const [on, n] of Object.entries(object(object(value)[kind]))) if (isLetters(on) && Number.isSafeInteger(n) && (n as number) > 0) have[kind][on] = n as number
  return have
}

/** Whether the Pro of [a] came after that of [b]: one of the two thinks, also where both came in the same moment. */
const isLater = (a: Pick<Said, 'since' | 'me'>, b: Pick<Said, 'since' | 'me'>): boolean => a.since! > b.since! || (a.since === b.since && a.me > b.me)
/** Whether they were at [a] after they were at [b]: at one of the two, also where both were touched in the same moment. */
const isAfter = (a: Pick<Said, 'since' | 'me'> & { n: number }, b: Pick<Said, 'since' | 'me'> & { n: number }): boolean => a.n > b.n || (a.n === b.n && isLater(a, b))

function atIn(value: unknown): At | undefined {
  const { n, w, ago, pro, talk } = object(value), isCount = (one: unknown): one is number => Number.isSafeInteger(one) && (one as number) >= 0
  return isCount(n) && isTime(w) ? { n, w, ...(isCount(ago) && { ago }), ...(pro === true && { pro }), ...(talk === true && { talk }) } : undefined
}

/** Whether [a] has anything that [b] lacks. */
const isAhead = (a: Have, b: Have, kinds: readonly Kind[] = KINDS): boolean => kinds.some((kind) => Object.entries(a[kind]).some(([on, n]) => n > (b[kind][on] ?? 0)))

/** Null for what no Chief says. */
function saidIn(value: unknown): Said | null {
  const { me, t, have, base, pack, more, page, forgot, since, to, at, own } = object(value), { w, have: until } = object(forgot), where = atIn(at)
  const named = object(have)
  if (!isLetters(me)) return null
  const theirs = ownIn(own)
  return {
    me, ...(isTime(t) && { t }), have: haveOf(have), kinds: KINDS.filter((kind) => (kind !== 'journal' && kind !== 'quiet') || named[kind] !== undefined), base: haveOf(base), ...(typeof pack === 'string' && { pack }), ...(more === true && { more }),
    ...(isTime(page) && { page }), ...(isTime(w) && { forgot: { w, have: haveOf(until) } }), ...(isTime(since) && { since }), ...(isTime(to) && { to }), ...(where && { at: where }),
    ...(Object.keys(theirs).length && { own: theirs }),
  }
}

interface Peer {
  id: string
  /** What it last said of itself, and when that was heard (ms). Nothing before it was first heard. */
  said?: Said
  heardAt?: number
  /** Since when it is out of reach (ms). */
  goneAt?: number
  /** Whether they are there, by its last word. */
  at?: At
  /** It is being told whether they are here; [isDue]: once more, as that changed since. [isSeen]: they did something here. */
  telling?: { isDue: boolean; isSeen: boolean }
  exchanging: Promise<void> | null
  /** One that was begun before it was last back: what it waits for was lost. */
  attempt: number
  isDue: boolean
  /** It answered that it knows no such request: asked again when it is next back. */
  isOld: boolean
  /** How often in a row it did not answer. */
  failures: number
  retry?: NodeJS.Timeout
}

export interface ShareDeps {
  /** Chief's own folder for the account signed in here; null with nobody signed in. */
  folder(): string | null
  /** The account's other computers that are pinned here. Null while the list is not known. */
  computers(): Array<{ id: string; isOn: boolean }> | null
  /** One sealed request to one of them. Rejects with its error's code. */
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** A line for this computer's Chief. */
  tell(line: ChiefLine): unknown
  /** Runs [body] with this computer's Chief ended, or ending, and starts it again after where it ran. */
  without<T>(body: () => Promise<T>): Promise<T>
  /** All until [until], ISO, is forgotten here, and Chief's process is still down: what is kept beside its folder goes with it. */
  forgot(until: string): void
  /** What `isWaiting` says may be another answer now. */
  changed?(): void
  /** How loud a Pro is to speak, as the person asked for last at any of their computers. */
  volume?(pro: string, level: number): void
  /** They took the talk that was on here over at another computer: here it is over. */
  over?(): void
  /** Whether Chief is to be quiet changed, at this computer or another, or its time ran out. */
  quiet?(): void
  log(line: string): void
  now?: () => number
}

export class Share {
  private readonly now: () => number
  private readonly peers = new Map<string, Peer>()
  private open: Book | null = null
  /** When a Pro last came here, once Chief is at work here. */
  private since: string | undefined
  private proAt: string | undefined
  private thinks: boolean | undefined
  /** The others were heard, or had time to answer. */
  private isSettled = false
  /** How far this computer's Chief has thought. */
  private to: string | undefined
  /** Those they answered through a Chief, for good. */
  private readonly said = new Set<string>()
  /** Whether they are here (`At`), when they last did something here, and when the others last heard of that (ms). */
  private readonly here: Omit<At, 'ago'> = { n: 0, w: '' }
  private actedAt = -Infinity
  private seenAt = -Infinity
  /** A talk is on at another computer, or none is, as Chief was told since it is there. */
  private isElsewhere: boolean | undefined
  /** A Pro is plugged in here or at another computer, or none is, as Chief was told since it is there. */
  private isPlugged: boolean | undefined
  private readonly taken = new Map<string, Taken>()
  private readonly timers = new Map<'soon' | 'here' | 'again' | 'prune' | 'first' | 'gone' | 'quiet', NodeJS.Timeout>()
  /** When this computer was last seen awake, and when old talk was last taken out (ms). */
  private tickedAt = 0
  private prunedAt = 0
  private working: Promise<unknown> = Promise.resolve()
  private isStopped = false

  constructor(private readonly deps: ShareDeps) { this.now = deps.now ?? Date.now }

  // ── What happens here ─────────────────────────────────────────────────────────────────────────────

  /** A Pro with Chief said hello on this computer. Its Chief is the one that thinks, once it is there. */
  proCame(): void {
    // Whether Chief is to be quiet outlives a restart of either process.
    void this.alone(() => this.book()?.readOnSoon()).catch((error: unknown) => this.deps.log(`[chief] share: quiet was not read (${errorKind(error)})`))
    this.proAt = new Date(this.now()).toISOString()
    if (this.since) this.since = this.proAt
    this.isHere('pro', true)
    this.begin()
    this.hearFirst()
    this.exchangeAll()
    this.decide()
  }

  /** The last Pro here was unplugged. */
  proWent(): void {
    this.isHere('pro', false)
    this.plugs()
  }

  /** Before it thinks here, every other computer that is on is to be heard, FIRST_MS at most: what is known of them may be
   *  old. With none it goes on as it was. */
  private hearFirst(): void {
    this.isSettled = this.isAllHeard()
    if (this.isSettled) return
    if (this.thinks) this.deps.tell({ thinks: this.thinks = false })
    this.arm('first', FIRST_MS, () => { this.isSettled = true; this.decide() })
  }

  private arm(name: 'soon' | 'first' | 'gone', ms: number, run: () => void): void {
    clearTimeout(this.timers.get(name))
    if (!this.isStopped) this.timers.set(name, setTimeout(run, ms))
  }

  chiefCame(): void {
    this.since = this.proAt ?? new Date(this.now()).toISOString()
    this.thinks = undefined
    this.isElsewhere = undefined
    this.isPlugged = undefined
    // It read its files before it could be told of what came into them meanwhile.
    this.deps.tell({ shared: true })
    this.deps.changed?.()
    this.begin()
    this.hearFirst()
    this.exchangeAll()
    this.decide()
  }

  /** The account's computers are known, for the first time or anew. */
  listed(): void {
    if (!this.proAt && !this.isWaiting) return
    this.exchangeAll((peer) => !peer.said)
    this.decide()
  }

  /** Every other computer that is on was heard lately. */
  private isAllHeard(): boolean {
    return this.deps.computers()?.every(({ id, isOn }) => { const { heardAt, isOld } = this.peer(id); return !isOn || isOld || (heardAt !== undefined && this.now() - heardAt < LATELY_MS) }) ?? false
  }

  chiefWent(): void {
    this.since = undefined
    this.thinks = undefined
    this.deps.changed?.()
    // The next one need not wait to find out.
    this.exchangeAll((peer) => peer.said?.since !== undefined)
  }

  /** Chief wrote in its files. [to]: it has thought about everything until then. */
  wrote(to?: string): void {
    if (isTime(to)) this.to = to
    this.begin()
    this.arm('soon', SOON_MS, () => { this.exchangeAll() })
  }

  back(machineId: string): void {
    if (!this.deps.computers()?.some(({ id }) => id === machineId)) return
    const peer = this.peer(machineId)
    peer.isOld = false
    peer.goneAt = undefined
    // It may have started again, with its clock set right.
    if (peer.at) peer.at = { ...peer.at, w: '' }
    peer.failures = 0
    peer.attempt++
    peer.exchanging = null
    if (this.proAt || this.isWaiting) void this.exchange(peer)
  }

  /** Out of reach: its Chief is over soon. */
  gone(machineId: string): void {
    const peer = this.peers.get(machineId)
    if (!peer?.said || peer.goneAt !== undefined) return
    peer.goneAt = this.now()
    this.arm('gone', GONE_MS, () => this.decide())
  }

  /** The devices process has started, with what an earlier one kept: a computer may still have to be told to forget. */
  resume(): void {
    // Also where nobody is waited for: what is past its time goes from every copy.
    this.tidy()
    if (!this.isWaiting) return
    this.begin()
    this.deps.changed?.()
  }

  stop(): void {
    this.isStopped = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    for (const { retry } of this.peers.values()) clearTimeout(retry)
    this.timers.clear()
  }

  private begin(): void {
    if (this.timers.has('here') || this.isStopped) return
    this.tickedAt = this.now()
    this.timers.set('here', setInterval(() => {
      this.wake()
      this.tickedAt = this.now()
      this.exchangeAll((peer) => peer.said?.since !== undefined)
      this.decide()
    }, HERE_MS))
    this.timers.set('again', setInterval(() => {
      const owed = this.owed()
      this.exchangeAll(({ id }) => this.proAt !== undefined || this.since !== undefined || owed.includes(id))
    }, AGAIN_MS))
    this.tidy()
  }

  /** Once a day. */
  private tidy(): void {
    if (this.timers.has('prune') || this.isStopped) return
    const prune = (): void => { void this.alone(() => this.prune()).catch((error: unknown) => this.deps.log(`[chief] share: old talk was not taken out (${errorKind(error)})`)) }
    this.timers.set('prune', setInterval(prune, PRUNE_MS))
    prune()
  }

  /** This computer slept: what it knows of the others is from before. */
  private wake(): void {
    if (!this.timers.has('here') || this.now() - this.tickedAt < SLEPT_MS) return
    this.tickedAt = this.now()
    if (this.since) this.hearFirst()
    this.exchangeAll()
  }

  /** The same forgetting mark for the words and the book. */
  get forgotten(): string | undefined { return this.book()?.forgot?.w }

  /** Once a day, on a computer that only has a copy too. */
  private prune(): void {
    if (this.now() - this.prunedAt < PRUNE_MS - HERE_MS) return
    this.prunedAt = this.now()
    const book = this.book()
    if (!book) return
    book.prune()
    expireSteps(book.folder, this.now())
  }

  // ── The files ─────────────────────────────────────────────────────────────────────────────────────

  /** One thing at a time with the files: a long one is read with pauses. */
  private alone<T>(run: () => Promise<T> | T): Promise<T> {
    const mine = this.working.then(run, run)
    this.working = mine.catch(() => {})
    return mine
  }

  private book(): Book | null {
    const folder = this.deps.folder()
    if (!folder) return this.open = null
    if (this.open?.folder !== folder) {
      this.volumes.clear()
      this.steps = undefined
      this.said.clear()
      this.quietLine = undefined
      this.open = new Book(folder, this.now, (kind, line) => {
        if (kind === 'decisions') this.became(line)
        else if (kind === 'settings') this.setTo(line)
        else if (kind === 'quiet') this.heardQuiet(line)
      })
      for (const peer of this.peers.values()) peer.said = undefined
      // One that broke off between the folder and the words on their way has not done those yet.
      if (this.open.forgot) this.deps.forgot(this.open.forgot.w)
      const kept = readState(join(folder, 'share.json'), 'cache', jsonObject), { to, n } = kept.state === 'ok' ? kept.value : {}
      this.farthest = isTime(to) ? to : undefined
      this.here.n = Number.isSafeInteger(n) && (n as number) > 0 ? n as number : 0
    }
    return this.open
  }

  /** What of another computer's, and of where they are, outlives this process. */
  private keep(): void {
    if (this.open) atomicWriteFile(join(this.open.folder, 'share.json'), JSON.stringify({ to: this.farthest, ...(this.here.n && { n: this.here.n }) }), 'cache')
  }

  /** How far a Chief on another computer has thought, the farthest there is. Outlives this process: the computer that said
   *  it may be closed by then. */
  private farthest: string | undefined
  private reached(to: string | undefined): void {
    // By that computer's clock. What is still to come nobody has thought about: the next one left out what stopped until then.
    if (to !== undefined && Date.parse(to) > this.now()) to = new Date(this.now()).toISOString()
    if (to === undefined || (this.farthest !== undefined && to <= this.farthest)) return
    this.farthest = to
    this.keep()
  }

  /** The newest word on each Pro's loudness. */
  private readonly volumes = new Map<string, { w: string; on: string; level: number }>()
  /** And on the mode (decide/mode.ts), which is one for the person. */
  private mode: { w: string; on: string; is: string } | undefined
  /** The newest word on the log of Chief's steps (watch/store.ts), and that it is about to be done here. */
  private steps: { w: string; on: string; is: boolean; isToDo?: boolean } | undefined
  private setTo(line: Line): void {
    if (typeof line.steps === 'boolean') return this.setSteps(line, line.steps)
    const { on, w, pro, volume: level, mode } = line as Line & { pro: string; volume: number; mode?: string }, had = this.volumes.get(pro)
    if (mode !== undefined && !(this.mode && (this.mode.w > w || (this.mode.w === w && this.mode.on > on)))) this.mode = { w, on, is: mode }
    // The mode is a setting too, and none of a Pro's.
    if (level === undefined || (had && (had.w > w || (had.w === w && had.on > on)))) return
    this.volumes.set(pro, { w, on, level })
    if (had?.level !== level) this.deps.volume?.(pro, level)
  }
  private setSteps({ on, w }: Line, is: boolean): void {
    const had = this.steps
    if (had && (had.w > w || (had.w === w && had.on > on))) return
    this.steps = { w, on, is, isToDo: true }
    if (had?.isToDo) return
    // Once all that is in the file is read: a word that was taken back since deletes nothing.
    const folder = this.open?.folder
    queueMicrotask(() => {
      const { steps } = this
      if (!steps || !folder || folder !== this.deps.folder()) return
      steps.isToDo = false
      try { (hasLook({ w: steps.w, steps: steps.is }, this.now()) ? keepSteps : dropSteps)(folder) } catch (error) { this.deps.log(`[chief] share: the log of the steps · ${errorKind(error)}`) }
    })
  }
  volumeOf(pro: string): number | undefined { return this.volumes.get(pro)?.level }

  /** The person asked for it here. */
  async setVolume(pro: string, level: number): Promise<void> {
    await this.alone(() => {
      const book = this.book()
      // What another computer said of it before is read first.
      book?.readOn()
      book?.write('settings', { pro, volume: level }, this.volumes.get(pro)?.w)
    })
    this.wrote()
  }

  // ── Quiet ──────────────────────────────────────────────────────────────────────────────────────────

  /** The newest word on quiet of any of the person's computers. Newest by its count, never by a clock: two computers' clocks differ
   *  by minutes. A clock is only asked when it ends by itself. */
  private quietLine: QuietLine | undefined
  private heardQuiet(line: Line): void {
    // Until 2026-12-31 a hold of a light wrote one too, with no end: nothing would ever take that back.
    if (line.by !== 'said') return
    const { on, q, until } = line as Line & QuietLine, had = this.quietLine
    if (had && (had.q > q || (had.q === q && had.on >= on))) return
    this.quietLine = { on, q, until }
    clearTimeout(this.timers.get('quiet'))
    this.timers.delete('quiet')
    const left = Date.parse(until) - this.now()
    // Past the longest a timer waits it is looked at again then.
    if (left > 0 && !this.isStopped) this.timers.set('quiet', setTimeout(() => { this.timers.delete('quiet'); this.deps.quiet?.() }, Math.min(left, LONGEST_TIMER_MS)).unref())
    this.deps.quiet?.()
  }

  /** Chief is to say nothing of its own: they asked so at one of their computers, until a time that has not come. */
  get isQuiet(): boolean {
    return this.quietLine !== undefined && Date.parse(this.quietLine.until) > this.now()
  }

  /** They told Chief to be quiet until [until], which never shortens a quiet that stands; or, with a time that has passed, that it is over. */
  async told(until: string): Promise<void> {
    await this.alone(() => {
      const book = this.book()
      // What another computer said of it before is read first.
      book?.readOn()
      const had = this.quietLine
      if (Date.parse(until) <= this.now() ? !this.isQuiet : this.isQuiet && had!.until >= until) return
      // `is` and `by` as a computer with an older Harness reads them.
      book?.write('quiet', { q: (had?.q ?? 0) + 1, is: true, until, by: 'said' })
    })
    // The others are told at once: it cuts what they say.
    this.begin()
    this.exchangeAll()
  }

  // ── The exchange ──────────────────────────────────────────────────────────────────────────────────

  private peer(id: string): Peer {
    let peer = this.peers.get(id)
    if (!peer) this.peers.set(id, peer = { id, exchanging: null, attempt: 0, isDue: false, isOld: false, failures: 0 })
    return peer
  }

  private exchangeAll(which: (peer: Peer) => boolean = () => true, withOld = false): Promise<void>[] {
    return (this.deps.computers() ?? []).filter(({ isOn }) => isOn).map(({ id }) => this.peer(id)).filter((peer) => (withOld || !peer.isOld) && which(peer)).map((peer) => this.exchange(peer))
  }

  private askAgain(peer: Peer): void {
    clearTimeout(peer.retry)
    if (this.isStopped || !(this.proAt || this.isWaiting)) return
    // One that is off is heard of when it is back. One taken for old may only have been starting: its answer is the same then.
    const most = peer.isOld ? AGAIN_MS : RETRY_MOST_MS
    peer.retry = setTimeout(() => { this.exchangeAll((one) => one === peer, true) }, Math.min(RETRY_MS * 2 ** (peer.failures - 1), most))
  }

  /** Until neither has more for the other. One at a time with each: what comes up meanwhile goes in one more. */
  private exchange(peer: Peer): Promise<void> {
    peer.isDue = true
    const { attempt } = peer
    return peer.exchanging ??= (async () => {
      let lines = 0
      try {
        while (peer.isDue && !this.isStopped) {
          peer.isDue = false
          for (let round = 0; round < ROUNDS; round++) {
            const before = peer.said, mine = await this.say(peer), askedAt = this.now()
            if (!mine) return
            const answer = await this.deps.ask(peer.id, { chief: mine }, ASK_MS)
            if (attempt !== peer.attempt) return
            const theirs = saidIn(answer.chief)
            if (!theirs) throw new Error(typeof answer.error === 'string' ? answer.error : 'NO_ANSWER')
            const took = await this.hear(peer, theirs, askedAt)
            lines += took
            // On while either side gains: it has more to give, or it took what it was given and still lacks some. What it
            // had was not known before the first round, so nothing was given then.
            const tookOurs = !before || isAhead(theirs.have, before.have)
            if (!(theirs.more && took) && !(tookOurs && await this.owes(peer))) break
          }
        }
        peer.failures = 0
      } catch (error) {
        if (attempt !== peer.attempt) return
        // The lane's own error says what it was in its message, as a code.
        const code = /^[A-Z][A-Z0-9_]{1,39}$/.exec((error as Error).message)?.[0], failed = code ? Object.assign(new Error(code), { code }) : error
        const wasOld = peer.isOld
        if (code === 'UNSUPPORTED' || code === 'BAD_REQUEST') {
          peer.isOld = true
          // Nothing was ever kept there.
          if (this.open) this.isTold(this.open, peer.id)
        }
        if (peer.isOld && !wasOld) this.deps.log('[chief] share: a computer has no Chief to share with')
        else if (!peer.failures) this.deps.log(`[chief] share: a computer did not answer (${errorKind(failed)})`)
        peer.failures++
        this.askAgain(peer)
      } finally {
        if (attempt === peer.attempt) peer.exchanging = null
        if (lines) this.deps.log(`[chief] share: ${lines} lines from another computer`)
        this.decide()
      }
    })()
  }

  /** Whether [peer] lacks something that is here. */
  private owes(peer: Peer): Promise<boolean> {
    return this.alone(() => { const book = this.book(); return !!book && !!peer.said && isAhead(book.have(), peer.said.have, peer.said.kinds) })
  }

  private say(peer: Peer): Promise<Said | null> {
    return this.alone(async () => {
      const book = this.book()
      if (!book) return null
      await book.readOnSoon()
      const { said } = peer, page = book.page(), { forgot } = book
      const isNewer = said && page && (said.page === undefined || page.w > said.page)
      let packed: string | undefined, more = false
      for (let most = PAGE_BYTES; said; most /= 4) {
        const found = book.after(said.have, most, said.kinds), count = KINDS.reduce((sum, kind) => sum + found.lines[kind].length, 0)
        more = found.more
        // After all lines: what left it is among them, and would be kept there once more.
        const givenPage = isNewer && !more ? { page } : {}
        if (!count && !givenPage.page) break
        if (count) await book.kept()
        packed = (await pack(JSON.stringify({ ...(count && { lines: found.lines }), ...givenPage }))).toString('base64')
        if (packed.length <= PACK_BYTES || count <= 1) break
      }
      const to = [this.to, this.farthest].filter((at) => at !== undefined).sort().at(-1), own = readOwn(book.folder)
      return {
        me: book.me, t: new Date(this.now()).toISOString(), have: book.have(), base: said?.have ?? none(), ...(packed !== undefined && { pack: packed }), ...(more && { more: true as const }),
        ...(page && { page: page.w }), ...(forgot && { forgot: { w: forgot.w, have: forgot.have } }), ...(this.since && { since: this.since }), ...(to !== undefined && { to }),
        ...(this.here.w && { at: this.at() }),
        ...(Object.keys(own).length && { own }),
      }
    })
  }

  /** Takes what the other gave, and tells how many lines were new. */
  private hear(peer: Peer, said: Said, askedAt = Infinity): Promise<number> {
    return this.alone(async () => {
      let book = this.book()
      if (!book) return 0
      if (said.forgot && !(book.forgot && book.forgot.w >= said.forgot.w)) {
        await this.forgetHere(book.folder, said.forgot)
        book = this.book()!
        this.deps.log('[chief] share: the person said forget on another computer, and it is forgotten here')
      }
      if (book.forgot && said.forgot && said.forgot.w >= book.forgot.w) this.isTold(book, peer.id)
      // A mind of theirs set at another computer: this computer's Chief starts again on it.
      if (said.own && newerOwn(readOwn(book.folder), said.own).length) {
        const { folder } = book, own = said.own
        await this.deps.without(async () => { takeOwn(folder, own) })
        this.deps.log('[chief] share: the person set their own model on another computer')
      }
      let lines = empty(), page: Page | undefined
      if (said.pack) {
        const opened = object(JSON.parse((await unpack(Buffer.from(said.pack, 'base64'), { maxOutputLength: OPEN_BYTES })).toString('utf8')))
        lines = Object.fromEntries(KINDS.map((kind) => [kind, (Array.isArray(object(opened.lines)[kind]) ? object(opened.lines)[kind] as unknown[] : []).filter((line): line is string => typeof line === 'string')])) as Lines
        page = pageIn(opened.page)
      }
      // It gave this before it knew of a forgetting that is known here: what it wrote since may be about something from before, and its page of it. It
      // hears of that now, and gives what is left then.
      if (book.forgot && !(said.forgot && said.forgot.w >= book.forgot.w)) { lines = empty(); page = undefined }
      const count = book.take(lines, said.base)
      this.prune()
      const isNew = page && book.takePage(page)
      // It has told more of itself since it was asked, and this was still on its way: that its Chief has opened meanwhile stands. Its clock
      // tells the order of those two alone, as one that was set back would silence it for as long.
      const isPast = (peer.heardAt ?? 0) >= askedAt && (said.t ?? '') < (peer.said?.t ?? '')
      if (!isPast) peer.said = said
      peer.heardAt = this.now()
      peer.goneAt = undefined
      this.isAt(peer, said.at)
      this.reached(said.to)
      if (count || isNew) this.deps.tell({ shared: true })
      return count
    })
  }

  /** What another computer of the account asks: it was checked to be one. */
  async heard(machineId: string, payload: unknown): Promise<Record<string, unknown>> {
    const { take, me, move, seen } = object(payload)
    if (move !== undefined) {
      const at = atIn(move)
      if (!at) return { error: 'BAD_REQUEST' }
      if (seen === true) this.deps.tell({ seen })
      this.isAt(this.peer(machineId), at)
      this.placed()
      return { ok: true }
    }
    if (take !== undefined) {
      const { id, w, mode } = object(take)
      if (!(typeof id === 'string' && id.length <= 40 && isTime(w) && isLetters(me) && (mode === undefined || mode === '' || isTime(mode)))) return { error: 'BAD_REQUEST' }
      return { ok: (mode === undefined || this.leavesIt(mode)) && this.giveUp(id, w, me, mode !== undefined) }
    }
    const said = saidIn(payload)
    if (!said) return { error: 'BAD_REQUEST' }
    const peer = this.peer(machineId)
    peer.isOld = false
    try {
      const count = await this.hear(peer, said)
      if (count) this.deps.log(`[chief] share: ${count} lines from another computer`)
      this.decide()
      const answer = await this.say(peer)
      return answer ? { chief: answer } : { error: 'NOT_READY' }
    } catch (error) {
      this.deps.log(`[chief] share: what another computer gave was not taken (${errorKind(error)})`)
      return { error: 'NOT_TAKEN' }
    }
  }

  /** The person set [mind] at this computer, to their own or back to ours (null): this Chief starts again on it, and every other computer
   *  of theirs is given it at once, or as soon as it is back. Rejects with nobody signed in. */
  async own(mind: Mind, chosen: Chosen | null): Promise<void> {
    await this.alone(async () => {
      const book = this.book()
      if (!book) throw new Error('NOT_SIGNED_IN')
      const { folder, me } = book
      await this.deps.without(async () => { setOwn(folder, me, mind, chosen) })
    })
    this.exchangeAll()
  }

  // ── Forgetting ────────────────────────────────────────────────────────────────────────────────────

  /**
   * The person said forget. Chief's process ends, all it kept here is deleted, and it starts over; then each of their other
   * computers does the same, once they are [listed]. Gives the ids of those that could not be told yet: each is as soon as
   * it is back. Rejects when it could not be done here.
   */
  async forget(listed?: Promise<unknown>): Promise<string[]> {
    await this.alone(async () => {
      const book = this.book()
      if (!book) throw new Error('NOT_SIGNED_IN')
      await this.forgetHere(book.folder)
    })
    this.deps.log('[chief] share: the person said forget, and it is forgotten here')
    this.deps.changed?.()
    await listed?.catch(() => { /* the list known from before */ })
    await Promise.all(this.exchangeAll())
    const owed = this.owed()
    if (owed.length) this.begin()
    return owed
  }

  private async forgetHere(folder: string, said?: Pick<Forgot, 'w' | 'have'>): Promise<void> {
    try {
      await this.deps.without(() => holding(folder, () => {
        new Book(folder, this.now).forget(said)
        this.deps.forgot(new Book(folder, this.now).forgot!.w)
      }, HOLD_MS))
    } finally {
      this.open = null
      this.to = this.farthest = undefined
      this.taken.clear()
      this.said.clear()
    }
  }

  private isTold(book: Book, id: string): void {
    if (!book.forgot?.told || book.forgot.told.includes(id)) return
    book.told(id)
    this.deps.changed?.()
  }

  /** The computers that do not know yet that the person said forget here. */
  private owed(): string[] {
    let told: string[] | undefined
    try { told = this.book()?.forgot?.told } catch { /* a folder that cannot be read has been told nothing */ }
    return told ? (this.deps.computers() ?? []).map(({ id }) => id).filter((id) => !told.includes(id)) : []
  }

  /** Whether this computer has to hear when another is back: Chief is at work here, or one there has not forgotten yet. */
  get isWaiting(): boolean { return this.since !== undefined || this.owed().length > 0 }

  // ── Who thinks ────────────────────────────────────────────────────────────────────────────────────

  /** The other computers whose Chief is at work. */
  private others(): Peer[] {
    const now = this.now()
    return [...this.peers.values()].filter(({ said, heardAt, goneAt }) => said?.since !== undefined && now - heardAt! < OVER_MS && !(goneAt !== undefined && now - goneAt >= GONE_MS))
  }

  /** The Chief whose Pro came last, of those at work. Told to this computer's when it changes. */
  private decide(): void {
    if (!this.since || this.isStopped) return
    this.wake()
    this.placed()
    if (!this.isSettled && !this.isAllHeard()) return
    this.isSettled = true
    clearTimeout(this.timers.get('first'))
    // Opened, it knows how far another computer's Chief had thought, also with that computer off. One that cannot be opened
    // is said by the exchange that meets it: Chief thinks alone then.
    let me = ''
    try { me = this.book()?.me ?? '' } catch { /* as said */ }
    const mine = { since: this.since, me }, thinks = !this.others().some(({ said }) => isLater(said!, mine))
    if (this.thinks === thinks) return
    this.thinks = thinks
    this.deps.tell({ thinks: this.thinks, ...(this.thinks && this.farthest !== undefined && { from: this.farthest }) })
  }

  // ── Where they are ────────────────────────────────────────────────────────────────────────────────

  /** They did something here: touched a Pro, spoke to it, or unlocked this computer. */
  acted(): void {
    if (!this.book()) return
    this.wake()
    this.actedAt = this.now()
    if (this.came() || this.now() - this.seenAt >= HERE_MS) this.moved(true)
  }

  /** They are here and not where they were. False: they were here last already. */
  private came(): boolean {
    // More than any that is known, also of a computer that is off: that has it still when it is back.
    const most = Math.max(0, ...[...this.peers.values()].map(({ at }) => at?.n ?? 0))
    if (this.here.n > most) return false
    this.here.n = most + 1
    this.keep()
    return true
  }

  private at(): At {
    const ago = Math.round(this.now() - this.actedAt)
    return { ...this.here, ...(Number.isFinite(ago) && { ago: Math.max(0, ago) }) }
  }

  /** A talk with Chief is on here, or is over. */
  talks(on: boolean): void { this.isHere('talk', on) }

  /** Chief may begin a talk here: they were here last, and none is on elsewhere. Of the others it need not have heard where
   *  they did something here just now: they are back at a computer that slept. */
  get mayBegin(): boolean {
    if (!this.here.pro || !this.since || this.isElsewhere || !(this.isSettled || this.now() - this.actedAt < HERE_MS)) return false
    return !this.others().some((peer) => peer.at?.pro && this.isAfterHere(peer))
  }

  private isAfterHere({ said, at }: Peer): boolean {
    return isAfter({ ...said!, n: at?.n ?? 0 }, { since: this.since, me: this.open?.me ?? '', n: this.here.n })
  }

  private isHere(what: 'pro' | 'talk', is: boolean): void {
    if (is === (this.here[what] ?? false)) return
    if (is) this.here[what] = true
    else delete this.here[what]
    this.moved()
  }

  /** The others at work are told, one word at a time each and always the newest. One that is lost comes with the next exchange. */
  private moved(isSeen = false): void {
    // Later than the last word, also in the same moment and on a clock that was set back.
    this.here.w = new Date(Math.max(this.now(), this.here.w ? Date.parse(this.here.w) + 1 : 0)).toISOString()
    if (isSeen) this.seenAt = this.now()
    if (!this.since || this.isStopped) return
    for (const peer of this.others()) {
      if (peer.telling) {
        peer.telling.isDue = true
        peer.telling.isSeen ||= isSeen
        continue
      }
      const telling: NonNullable<Peer['telling']> = { isDue: true, isSeen }
      peer.telling = telling
      void (async () => {
        while (telling.isDue && !this.isStopped) {
          // What happens in the same moment goes in one.
          await Promise.resolve()
          const seen = telling.isSeen
          telling.isDue = telling.isSeen = false
          await this.deps.ask(peer.id, { chief: { move: this.at(), ...(seen && { seen }) } }, MOVE_MS).catch(() => { /* as said */ })
        }
        peer.telling = undefined
      })()
    }
  }

  private isAt(peer: Peer, at: At | undefined): void {
    if (!at || (peer.at && peer.at.w > at.w)) return
    peer.at = at
    // They were here after that, and it was not known here: this computer had slept, or could not be reached.
    if (at.ago !== undefined && this.now() - this.actedAt < at.ago && this.came()) this.moved()
  }

  /** What the others say of where they are is known: a talk that they took over there is over here. */
  private placed(): void {
    const talks = this.others().filter(({ at }) => at?.talk), taker = this.here.talk && talks.find((peer) => this.isAfterHere(peer))
    if (taker) {
      this.talks(false)
      this.deps.over?.()
      // Their next words are to what was said here: it is given now, and waits for no other line.
      void this.exchange(taker)
    }
    if (this.isElsewhere !== talks.length > 0) {
      this.isElsewhere = talks.length > 0
      this.deps.tell({ talks: this.isElsewhere })
    }
    this.plugs()
  }

  /** Chief is told whether a Pro is plugged in at any of the computers, as that changes. */
  private plugs(): void {
    const is = this.here.pro === true || this.others().some(({ at }) => at?.pro)
    if (!this.since || this.isPlugged === is) return
    this.isPlugged = is
    this.deps.tell({ plugged: is })
  }

  // ── Once ──────────────────────────────────────────────────────────────────────────────────────────

  /** The person's words for a decision are about to go: it leaves the light of every other Pro. False when they answered it at another
   *  computer. That its agent gets an answer once, its own computer sees to (cable/chiefAnswer.ts): nobody is waited for here. [forThem]: it is Chief that
   *  answers it, in Auto (decide/auto.ts). That waits for every computer, and one that is silent stops it: they may be answering it there. */
  async take(id: string, forThem = false): Promise<boolean> {
    const me = this.book()?.me
    if (!me) return true
    // What they said elsewhere is known then. Before the hold: a line of this decision's own lets go of one, and what was picked for it was written a moment ago.
    if (forThem) this.book()?.readOn()
    for (const [one, { at }] of this.taken) if (this.now() - at >= TAKEN_MS) this.taken.delete(one)
    const held = this.taken.get(id)
    if (this.said.has(id) || (held && held.by !== me && (forThem || !held.isAsking))) return false
    const mine: Taken = { by: me, w: new Date(this.now()).toISOString(), at: this.now(), ...(forThem && { isAsking: true }) }
    this.taken.set(id, mine)
    const asks = { me, take: { id, w: mine.w, ...(forThem && { mode: this.mode?.w ?? '' }) } }
    const answers = Promise.all(this.others().map((peer) => this.deps.ask(peer.id, { chief: asks }, forThem ? TAKE_MS : ASK_MS).then(({ ok }) => ok === true, () => false)))
    if (!forThem) return true
    const isFree = !(await answers).includes(false)
    if (this.taken.get(id) !== mine) return false
    if (!isFree) this.taken.delete(id)
    delete mine.isAsking
    return isFree
  }

  /** Chief may answer for them at another computer: not while they talk with it here, nor where they went out of Auto after [w], the last that was known there. */
  private leavesIt(w: string): boolean {
    this.book()?.readOn()
    return !this.here.talk && !(this.mode && this.mode.is !== 'auto' && this.mode.w > w)
  }

  /** Another computer answers it. False when this one does. Their own words go before Chief's, which only asks yet. */
  private giveUp(id: string, w: string, by: string, forThem: boolean): boolean {
    // Answered here, and the other has not had the line: what was taken is forgotten in minutes, and by a restart.
    this.book()?.readOn()
    if (this.said.has(id)) return false
    const held = this.taken.get(id)
    if (held && held.by !== by && this.now() - held.at < TAKEN_MS && (forThem || !held.isAsking) && (held.by === this.book()?.me || held.w < w)) return false
    this.taken.set(id, { by, w, at: this.now(), ...(forThem && { isAsking: true }) })
    this.deps.tell({ taken: id })
    return true
  }

  /** A line of a decision that is being answered: it says what became of that. One whose words did not arrive may be
   *  answered anywhere again; one that was answered here stays so for those who have not had the line. */
  private became(line: Line): void {
    const { on, id, how } = line as Line & { id: string }
    if (how === 'said') this.said.add(id)
    if (this.taken.get(id)?.by === on && !(how && on === this.open?.me)) this.taken.delete(id)
  }
}
