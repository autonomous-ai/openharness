/**
 * One Chief for one person, on every computer of theirs (devices/harness-pro/docs/chief.md, "One Chief, every computer"):
 * the devices process's part. It gives what Chief wrote here to the person's other computers and takes what those wrote,
 * says which computer's Chief is the one that thinks, and has a decision answered once.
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
import { Book, empty, KINDS, none, type Have, type Lines, type Page } from './book.js'

/** After a line, for those that come with it. */
export const SOON_MS = 300
/** How often a Chief at work says so to the others at work, and after how long without a word it is over. */
export const HERE_MS = 30_000
export const OVER_MS = 90_000
/** For what was missed. */
export const AGAIN_MS = 10 * 60_000
/** The longest Chief waits, as it starts, for what the other computers have: thinking before, it would bring again what the
 *  person has decided there. */
export const FIRST_MS = 10_000
/** The person is waiting for their words to go. */
export const TAKE_MS = 700
/** A decision is held for the computer that answers it for this long, unless its line says sooner what became of it. */
export const TAKEN_MS = 2 * 60_000
const ASK_MS = 15_000
const PRUNE_MS = 24 * 60 * 60_000
/** Lines in one request, before they are packed: they pack to a tenth, and to a third at worst. */
export const PAGE_BYTES = 768 * 1024
/** What a pack may open to. */
const OPEN_BYTES = 4 * 1024 * 1024
/** More rounds than a hundred years of decisions take. */
const ROUNDS = 10_000
const PAGE_MD_BYTES = 64 * 1024

const pack = promisify(gzip), unpack = promisify(gunzip)
const isTime = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
const isLetters = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9]{8}$/.test(value)
const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})

/** What one side of an exchange says. */
interface Said {
  me: string
  have: Have
  /** How far the other was thought to have everything: the lines come after that. */
  base: Have
  /** `{ lines, page }`, packed. */
  pack?: string
  more?: true
  /** When this side's page was written. */
  page?: string
  forgot?: string
  /** Chief is at work there, and when its Pro last came. */
  since?: string
  /** How far any Chief it knows of has thought. */
  to?: string
}

function haveOf(value: unknown): Have {
  const have = none()
  for (const kind of KINDS) for (const [on, n] of Object.entries(object(object(value)[kind]))) if (isLetters(on) && Number.isSafeInteger(n) && (n as number) > 0) have[kind][on] = n as number
  return have
}

/** Whether [a] has anything that [b] lacks. */
const isAhead = (a: Have, b: Have): boolean => KINDS.some((kind) => Object.entries(a[kind]).some(([on, n]) => n > (b[kind][on] ?? 0)))

/** Null for what no Chief says. */
function saidIn(value: unknown): Said | null {
  const { me, have, base, pack, more, page, forgot, since, to } = object(value)
  if (!isLetters(me)) return null
  return {
    me, have: haveOf(have), base: haveOf(base), ...(typeof pack === 'string' && { pack }), ...(more === true && { more }),
    ...(isTime(page) && { page }), ...(isTime(forgot) && { forgot }), ...(isTime(since) && { since }), ...(isTime(to) && { to }),
  }
}

interface Peer {
  id: string
  /** What it last said of itself; nothing before it was first heard. */
  said?: Said
  /** When its Chief was last heard of (ms), while it is at work. */
  heardAt?: number
  exchanging: Promise<void> | null
  /** One that was begun before it was last back: what it waits for was lost. */
  attempt: number
  isDue: boolean
  /** It answered that it knows no such request: asked again when it is next back. */
  isOld: boolean
  isSilent: boolean
}

export interface ShareDeps {
  /** Chief's own folder for the account signed in here; null with nobody signed in. */
  folder(): string | null
  /** The account's other computers that are on, and pinned here. Null while the list is not known. */
  peers(): string[] | null
  /** One sealed request to one of them. Rejects with its error's code. */
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** A line for this computer's Chief. */
  tell(line: ChiefLine): unknown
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
  private readonly taken = new Map<string, { by: string; w: string; at: number; isSure: boolean }>()
  private readonly timers = new Map<'soon' | 'here' | 'again' | 'prune' | 'first', NodeJS.Timeout>()
  private working: Promise<unknown> = Promise.resolve()
  private isStopped = false

  constructor(private readonly deps: ShareDeps) { this.now = deps.now ?? Date.now }

  // ── What happens here ─────────────────────────────────────────────────────────────────────────────

  /** A Pro with Chief said hello on this computer. Its Chief is the one that thinks, once it is there. */
  proCame(): void {
    this.proAt = new Date(this.now()).toISOString()
    if (this.since) this.since = this.proAt
    this.begin()
    this.exchangeAll()
    this.decide()
  }

  chiefCame(): void {
    this.since = this.proAt ?? new Date(this.now()).toISOString()
    this.thinks = undefined
    this.begin()
    if (!this.isSettled && !this.timers.has('first')) this.timers.set('first', setTimeout(() => this.settle(), FIRST_MS))
    this.first()
    this.decide()
  }

  /** The account's computers are known, for the first time or anew. */
  listed(): void { if (this.since || this.proAt) this.first() }

  private first(): void {
    const isKnown = this.deps.peers() !== null
    void Promise.all(this.exchangeAll((peer) => !peer.said || !this.isSettled)).then(() => { if (isKnown && this.since) this.settle() })
  }

  private settle(): void {
    clearTimeout(this.timers.get('first'))
    this.isSettled = true
    this.decide()
  }

  chiefWent(): void {
    this.since = undefined
    this.thinks = undefined
    // The next one need not wait to find out.
    this.exchangeAll((peer) => peer.heardAt !== undefined)
  }

  /** Chief wrote in its files. [to]: it has thought about everything until then. */
  wrote(to?: string): void {
    if (isTime(to)) this.to = to
    this.begin()
    clearTimeout(this.timers.get('soon'))
    this.timers.set('soon', setTimeout(() => { this.exchangeAll() }, SOON_MS))
  }

  back(machineId: string): void {
    const peer = this.peer(machineId)
    peer.isOld = false
    peer.attempt++
    peer.exchanging = null
    if (this.since || this.proAt) void this.exchange(peer)
  }

  /** Out of reach: its Chief is over at once. */
  gone(machineId: string): void {
    const peer = this.peers.get(machineId)
    if (!peer?.heardAt) return
    peer.heardAt = undefined
    this.decide()
  }

  stop(): void {
    this.isStopped = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private begin(): void {
    if (this.timers.has('here') || this.isStopped) return
    this.timers.set('here', setInterval(() => { this.exchangeAll((peer) => peer.heardAt !== undefined); this.decide() }, HERE_MS))
    this.timers.set('again', setInterval(() => { this.exchangeAll() }, AGAIN_MS))
    this.timers.set('prune', setInterval(() => { void this.alone(() => this.book()?.prune()).catch(() => { /* tomorrow */ }) }, PRUNE_MS))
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
    if (this.open?.folder !== folder || this.open.isOver) {
      this.open = new Book(folder, this.now, (kind, line, stamp) => { if (kind === 'decisions') this.became(line, stamp.on) })
      for (const peer of this.peers.values()) peer.said = undefined
      const kept = readState(join(folder, 'share.json'), 'cache', jsonObject)
      this.farthest = kept.state === 'ok' && isTime(kept.value.to) ? kept.value.to : undefined
    }
    return this.open
  }

  /** How far a Chief on another computer has thought, the farthest there is. Outlives this process: the computer that said
   *  it may be closed by then. */
  private farthest: string | undefined
  private reached(to: string | undefined): void {
    if (to === undefined || (this.farthest !== undefined && to <= this.farthest)) return
    this.farthest = to
    if (this.open) atomicWriteFile(join(this.open.folder, 'share.json'), JSON.stringify({ to }), 'cache')
  }

  // ── The exchange ──────────────────────────────────────────────────────────────────────────────────

  private peer(id: string): Peer {
    let peer = this.peers.get(id)
    if (!peer) this.peers.set(id, peer = { id, exchanging: null, attempt: 0, isDue: false, isOld: false, isSilent: false })
    return peer
  }

  private exchangeAll(which: (peer: Peer) => boolean = () => true): Promise<void>[] {
    return (this.deps.peers() ?? []).map((id) => this.peer(id)).filter((peer) => !peer.isOld && which(peer)).map((peer) => this.exchange(peer))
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
            const before = peer.said, mine = await this.say(peer)
            if (!mine) return
            const answer = await this.deps.ask(peer.id, { chief: mine }, ASK_MS)
            if (attempt !== peer.attempt) return
            const theirs = saidIn(answer.chief)
            if (!theirs) throw new Error(typeof answer.error === 'string' ? answer.error : 'NO_ANSWER')
            const took = await this.hear(peer, theirs)
            lines += took
            // On while either side gains: it has more to give, or it took what it was given and still lacks some. What it
            // had was not known before the first round, so nothing was given then.
            const tookOurs = !before || isAhead(theirs.have, before.have)
            if (!(theirs.more && took) && !(tookOurs && await this.owes(peer))) break
          }
        }
        peer.isSilent = false
      } catch (error) {
        if (attempt !== peer.attempt) return
        const code = (error as Error).message
        if (code === 'UNSUPPORTED' || code === 'BAD_REQUEST') peer.isOld = true
        if (!peer.isSilent) this.deps.log(`[chief] share: a computer ${peer.isOld ? 'has no Chief to share with' : `did not answer (${/^[A-Z][A-Z0-9_]{1,39}$/.test(code) ? code : errorKind(error)})`}`)
        peer.isSilent = true
      } finally {
        if (attempt === peer.attempt) peer.exchanging = null
        if (lines) this.deps.log(`[chief] share: ${lines} lines from another computer`)
        this.decide()
      }
    })()
  }

  /** Whether [peer] lacks something that is here. */
  private owes(peer: Peer): Promise<boolean> {
    return this.alone(() => { const book = this.book(); return !!book && !!peer.said && isAhead(book.have(), peer.said.have) })
  }

  private say(peer: Peer): Promise<Said | null> {
    return this.alone(async () => {
      const book = this.book()
      if (!book) return null
      await book.readOnSoon()
      const { said } = peer, page = book.page(), { forgot } = book
      const given: { lines?: Lines; page?: Page } = {}
      let more = false
      if (said) {
        const found = book.after(said.have, PAGE_BYTES)
        more = found.more
        if (KINDS.some((kind) => found.lines[kind].length)) given.lines = found.lines
        if (page && (said.page === undefined || page.w > said.page)) given.page = page
      }
      const to = [this.to, this.farthest].filter((at) => at !== undefined).sort().at(-1)
      return {
        me: book.me, have: book.have(), base: said?.have ?? none(),
        ...((given.lines || given.page) && { pack: (await pack(JSON.stringify(given))).toString('base64') }), ...(more && { more: true as const }),
        ...(page && { page: page.w }), ...(forgot !== undefined && { forgot }), ...(this.since && { since: this.since }), ...(to !== undefined && { to }),
      }
    })
  }

  /** Takes what the other gave, and tells how many lines were new. */
  private hear(peer: Peer, said: Said): Promise<number> {
    return this.alone(async () => {
      let book = this.book()
      if (!book) return 0
      let isNew = false
      if (said.forgot !== undefined && book.forget(said.forgot)) {
        isNew = true
        this.farthest = this.to = undefined
        book = this.book()!
        this.deps.log('[chief] share: the person said forget on another computer, and it is forgotten here')
      }
      let lines = empty(), page: Page | undefined
      if (said.pack) {
        const opened = object(JSON.parse((await unpack(Buffer.from(said.pack, 'base64'), { maxOutputLength: OPEN_BYTES })).toString('utf8')))
        lines = Object.fromEntries(KINDS.map((kind) => [kind, (Array.isArray(object(opened.lines)[kind]) ? object(opened.lines)[kind] as unknown[] : []).filter((line): line is string => typeof line === 'string')])) as Lines
        const { w, text } = object(opened.page)
        if (isTime(w) && typeof text === 'string' && Buffer.byteLength(text) <= PAGE_MD_BYTES) page = { w, text }
      }
      const count = book.take(lines, said.base)
      // A Chief that thinks keeps its own page.
      if (page && !this.thinks && book.takePage(page)) isNew = true
      peer.said = said
      peer.heardAt = said.since === undefined ? undefined : this.now()
      this.reached(said.to)
      if (count || isNew) this.deps.tell({ shared: true })
      return count
    })
  }

  /** What another computer of the account asks: it was checked to be one. */
  async heard(machineId: string, payload: unknown): Promise<Record<string, unknown>> {
    const { take, me } = object(payload)
    if (take !== undefined) {
      const { id, w } = object(take)
      return typeof id === 'string' && id.length <= 40 && isTime(w) && isLetters(me) ? { ok: this.giveUp(id, w, me) } : { error: 'BAD_REQUEST' }
    }
    const said = saidIn(payload)
    if (!said) return { error: 'BAD_REQUEST' }
    const peer = this.peer(machineId)
    peer.isOld = peer.isSilent = false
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

  // ── Who thinks ────────────────────────────────────────────────────────────────────────────────────

  /** The Chief whose Pro came last, of those at work. Told to this computer's when it changes. */
  private decide(): void {
    if (!this.since || !this.isSettled || this.isStopped) return
    // Opened, it knows how far another computer's Chief had thought, also with that computer off.
    const { since } = this, me = this.book()?.me ?? ''
    const isLater = [...this.peers.values()].some(({ said, heardAt }) => heardAt !== undefined && this.now() - heardAt < OVER_MS && said?.since !== undefined
      && (said.since > since || (said.since === since && said.me > me)))
    if (this.thinks === !isLater) return
    this.thinks = !isLater
    this.deps.tell({ thinks: this.thinks, ...(this.thinks && this.farthest !== undefined && { from: this.farthest }) })
  }

  // ── Once ──────────────────────────────────────────────────────────────────────────────────────────

  /** Whether the person's words for a decision may go from here: nobody has answered it, or is answering, elsewhere. */
  async take(id: string): Promise<boolean> {
    const me = this.book()?.me
    if (!me) return true
    const held = this.taken.get(id)
    if (held && held.by !== me && this.now() - held.at < TAKEN_MS) return false
    const mine = { by: me, w: new Date(this.now()).toISOString(), at: this.now(), isSure: false }
    this.taken.set(id, mine)
    const others = [...this.peers.values()].filter(({ heardAt }) => heardAt !== undefined && this.now() - heardAt < OVER_MS)
    // One that does not answer in time stops nothing.
    const answers = await Promise.all(others.map((peer) => this.deps.ask(peer.id, { chief: { me, take: { id, w: mine.w } } }, TAKE_MS).then(({ ok }) => ok !== false, () => true)))
    if (this.taken.get(id) !== mine) return false
    if (answers.includes(false)) { this.taken.delete(id); return false }
    mine.isSure = true
    return true
  }

  /** Another computer answers it. False when this one does: it was first, or its words are on their way. */
  private giveUp(id: string, w: string, by: string): boolean {
    const held = this.taken.get(id)
    if (held && held.by !== by && this.now() - held.at < TAKEN_MS && (held.isSure || held.w < w || (held.w === w && held.by < by))) return false
    this.taken.set(id, { by, w, at: this.now(), isSure: false })
    this.deps.tell({ taken: id })
    return true
  }

  /** A line of a decision that is being answered: it says what became of that. One whose words did not arrive may be
   *  answered anywhere again; one that was answered here stays so for those who have not had the line. */
  private became(line: string, on: string): void {
    if (!this.taken.size) return
    let record: { id?: unknown; how?: unknown }
    try { record = JSON.parse(line) as typeof record } catch { return }
    const held = typeof record.id === 'string' ? this.taken.get(record.id) : undefined
    if (held && held.by === on && !(record.how && on === this.open?.me)) this.taken.delete(record.id as string)
  }
}
