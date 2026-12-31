/**
 * The words of each computer's agents, and how those agents stand, on every computer of the person's where a Harness Pro
 * was within 7 days (proTime.ts). The devices process's part. Listen, in a process of its own, writes the words of this
 * computer's agents; this reads them, gives them to the others and writes what the others gave. So a file of words has
 * one process that writes it, and this one never changes a file of this computer's own.
 *
 * It goes with Chief's notes (share.ts) in the same request, as an exchange of its own: words never hold up a decision.
 *
 * No message is left out without being counted, whatever breaks:
 * - Every message has a number that rises over the whole computer that wrote it. One number says how far another has them,
 *   with the letters of the count it is of (`run`): where Listen could not go on with its count, there are others, and it
 *   begins again.
 * - Listen writes while this reads, a file an agent. So the newest number there is, is found first, and then every file is
 *   looked at again, up to that number: what has a lower one was written before it. A line counts once its end is there.
 * - A page says from which number to which it holds everything. It is taken only by who has all before it, and that far is
 *   had once the words are on the disk. What was given and is not on this disk goes there first: after a power cut its
 *   number would be another message's.
 * - A request or an answer that is lost changes nothing but who knows what: the same is given again, and what is there
 *   is not written twice. What one has is only ever told by itself.
 * - A clock set back changes no number and no order: time decides only what is too old for one that is far behind, and what
 *   was said before the person said forget.
 *
 * An agent deleted here is told of ([forgot]) after Listen has let it go: it is told of once, and what Listen wrote of it
 * after that would stay in its file here. No words are given under its id any more, whatever their number.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { isName } from '../../accounts/shared.js'
import { QUOTA_LIMIT } from '../../cable/quotaStop.js'
import type { AccountThere } from '../listen/accounts.js'
import { cutText } from '../../lib/cleanText.js'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, atomicWriteFileAsync, jsonObject, probeState, requireState } from '../../lib/secureState.js'
import { MESSAGE_MAX } from '../listen/history.js'
import { isFileName, Kept, KEPT_BYTES, KEPT_DAYS, shared, type KeptLine, type Mark, type Newest } from '../listen/kept.js'
import { AT_DESK_MS } from '../listen/presence.js'
import { redact } from '../listen/redact.js'
import { BACK_MOST } from '../listen/theirs.js'
import type { ChiefAgent, ChiefMessage, ChiefState } from '../types.js'
import { ProTime, type ProNews } from './proTime.js'

/** Words are gathered for so long from the first of them. */
export const GATHER_MS = 2_000
/** For what was missed, and so that the others know that a Pro is still there. */
export const AGAIN_MS = 60 * 60_000
/** One that did not answer is asked again, each wait twice the last. */
export const RETRY_MS = 1_000
export const RETRY_MOST_MS = 60_000
const ASK_MS = 15_000
const DAY_MS = 24 * 60 * 60_000
/** Of words, and of agents' states, in one request, before they are packed. */
export const PAGE_BYTES = 768 * 1024
/** A pack as it is sent. The relay takes 256 KB from a computer, sealed, which adds a third. */
export const PACK_BYTES = 160 * 1024
/** What a pack may open to. */
const OPEN_BYTES = 4 * 1024 * 1024
/** More messages than a page holds: none is shorter than 64 bytes. */
const MESSAGES_MOST = PAGE_BYTES / 64
/** What one that lacks more than a page is given: from so many days back, and the newest so many bytes. */
export const BEHIND_DAYS = 7
export const BEHIND_BYTES = 16 * 1024 * 1024
/** So much more is gathered before the oldest of it is let go: it is put in order for that each time. */
const SLACK_BYTES = 1024 * 1024
/** The other computers' words may take half of what all may. */
const OTHERS_BYTES = KEPT_BYTES / 2
/** More agents than run on one computer. */
export const ROWS_MOST = 1_000
/** What stands for leave to run a command, which is answered on its computer: the command goes no further. */
export const LEAVE = 'It waits for leave to run a command.'
/** What stands for a question whose words nobody can read. */
export const WAITS = 'It waits on you.'
/** The agents whose words are kept of one other computer: past it those silent longest go, as they do by their age. */
export const FILES_MOST = 2_000
/** The agents deleted last. */
const PURGED_MOST = 500
/** Far past a clock's seconds. A number near the end of what counts exactly would leave none for the next. */
const NUMBER_MOST = 1e11
/** Longer than any message that was cut: a cut one has a mark between its two ends. */
const TEXT_MOST = MESSAGE_MAX + 200
const NAME_MOST = 200
const OPTIONS_MOST = 20
const OPTION_MOST = 500
/** More rounds than BEHIND_BYTES take where they pack badly. */
const ROUNDS = 1_000
/** Another program may hold a file for a moment (a scanner on Windows). One that nobody could read for so long, and in so
 *  many tries, is left out. */
const HELD_MS = 60_000
const TRIES = 3
/** Tries further apart than this are no longer of one time that it is held. */
const APART_MS = 5 * RETRY_MOST_MS
/** Faults of no one file, or of one that was only written anew: tried again, never a reason to leave it out. */
const PASSING: ReadonlySet<unknown> = new Set(['ENOENT', 'MOVED', 'ENOSPC', 'EDQUOT', 'EROFS', 'EMFILE', 'ENFILE'])

const pack = promisify(gzip), unpack = promisify(gunzip)
const FROM: ReadonlySet<unknown> = new Set<ChiefMessage['from']>(['person', 'agent', 'other', 'harness'])
const STATES: ReadonlySet<unknown> = new Set<ChiefState>(['working', 'idle', 'asking', 'failed', 'stopped', 'gone'])
const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isStamp = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value)
const isRun = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/.test(value)
const stamp = (): string => randomBytes(8).toString('hex')
const coded = (code: string): Error => Object.assign(new Error(code), { code })
const iso = (time: number): string => new Date(time).toISOString()
/** An engine writes a line's time in its own way. Null for none, and for a year that no order by letters holds for. */
function timeIn(value: unknown, most = Infinity): string | null {
  const time = typeof value === 'string' && value.length <= 40 ? Math.min(Date.parse(value), most) : NaN
  return time >= 0 && time < 253_402_300_800_000 ? iso(time) : null
}

/** Only names and readings, never the login, path or credentials. */
export function accountsInWords(value: unknown): AccountThere[] {
  return list(value).slice(0, 64).flatMap((one): AccountThere[] => {
    const { name, engine, limits, atLimit } = object(one)
    if (typeof name !== 'string' || !isName(name) || name.includes('@') || (engine !== 'Codex' && engine !== 'Claude Code')) return []
    const readings = list(limits).slice(0, 16).flatMap((entry): AccountThere['limits'] => {
      const { window, model, used, at, resetsAt } = object(entry), read = timeIn(at), end = timeIn(resetsAt)
      if ((window !== 'session' && window !== 'week') || !read || typeof used !== 'number' || !(used >= 0 && used <= 100)) return []
      if (model !== undefined && (typeof model !== 'string' || !QUOTA_LIMIT.test(model))) return []
      return [{ window, used, at: read, ...(typeof model === 'string' && { model }), ...(end && { resetsAt: end }) }]
    })
    const until = timeIn(atLimit)
    return [{ name: redact(name), engine, limits: readings, ...(until && { atLimit: until }) }]
  })
}

/** One of a computer's agents, as the others know it. */
export interface AgentRow extends Pick<ChiefAgent, 'id' | 'name' | 'engine' | 'engineId' | 'folder' | 'state' | 'question' | 'startedBy' | 'at' | 'conversation' | 'app'> {
  /** Commands that still run once its turn is over. `waits`: it goes on when they end. */
  background?: { count: number; waits?: true }
}

/** A question's id, which only has to be the same each time. One read off a screen is made of its words (`screen:…`,
 *  listen/own/states.ts): it is given as a digest, which is a plain one itself. */
const questionId = (id: string): string => (/^[\w:.-]{1,200}$/.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32))

/** An engine's own id of a conversation: no path and no words. */
const isConversation = (value: unknown): value is string => typeof value === 'string' && /^[\w:.-]{1,200}$/.test(value)

/** [value] with what an agent's row may hold and nothing else: before it is sent, and as it comes. */
export function rowIn(value: unknown, now: number): AgentRow | null {
  const { id, name, engine, engineId, folder, state, question, startedBy, at, background, conversation, app } = object(value), time = timeIn(at, now)
  if (typeof id !== 'string' || !isFileName(id) || !STATES.has(state) || time === null) return null
  const text = (one: unknown, most = NAME_MOST): string => (typeof one === 'string' ? cutText(redact(one), most) : '')
  // No app's name is a path.
  const asked = object(question), { count, waits } = object(background), isOutside = typeof app === 'string' && app !== '' && !/[\\/]/.test(app)
  return {
    id, name: text(name), engine: text(engine), ...(typeof engineId === 'string' && /^[a-z0-9-]{1,40}$/.test(engineId) && { engineId }),
    // Its name alone: a path never leaves its computer.
    folder: text(typeof folder === 'string' ? folder.split(/[\\/]/).filter(Boolean).at(-1) : ''),
    state: state as ChiefState, at: time,
    // Of one in another app whatever it asks is answered there, and for leave it has LEAVE itself (own/outside.ts).
    ...(typeof asked.id === 'string' && typeof asked.text === 'string' && { question: asked.isLeave === true && !isOutside
      ? { id: questionId(asked.id), text: asked.text === WAITS ? WAITS : LEAVE, options: [], isLeave: true as const }
      : { id: questionId(asked.id), text: text(asked.text, MESSAGE_MAX), options: list(asked.options).slice(0, OPTIONS_MOST).map((one) => text(one, OPTION_MOST)), ...(isOutside && { isLeave: true as const }) } }),
    ...(typeof startedBy === 'string' && { startedBy: text(startedBy) }),
    ...(isCount(count) && count > 0 && { background: { count, ...(waits === true && { waits }) } }),
    ...(isConversation(conversation) && { conversation }),
    ...(isOutside && { app: text(app) }),
  }
}

/** As it is kept here, where `shared` makes `onScreen` of `aside` again; `update` last, as a search looks for it there. One
 *  said later than [now], by a clock that is ahead, was said now. */
function messageIn(value: unknown, now: number): KeptLine | null {
  const { n, at, from, text, cut, update, program, onScreen, b } = object(value), time = timeIn(at, now)
  if (!isCount(n) || time === null || !FROM.has(from) || typeof text !== 'string' || !text || text.length > TEXT_MOST) return null
  // The other computer may run an older mask.
  return {
    n, at: time, from: from as ChiefMessage['from'], text: redact(text), ...(cut === true && { cut }), ...(program === true && { program }),
    ...(onScreen === true && from === 'agent' && { aside: true as const }), ...(isBefore(b, n) && { b }), ...(update === true && { update }),
  }
}

/** Whether [b] is what a line numbered [n] may tell of: numbers of lines before it, no more than it can name. */
const isBefore = (b: unknown, n: number): b is number[] => Array.isArray(b) && b.length > 0 && b.length <= BACK_MOST && b.every((one) => isCount(one) && one < n)

/** How far a computer has another's words: the last number and the letters of its count; and of its agents' states the last
 *  change (`rev`) since that one started (`on`). */
interface Has { run?: string; n: number; on?: string; rev?: number }

/** What one side of an exchange says. */
interface Said {
  v: 1
  /** When, by its own clock. */
  t: string
  /** When a Pro was last at each computer (proTime.ts). */
  pro: ProNews
  /** The last keyboard or mouse touch here, in milliseconds by the same clock as [t]. */
  deskAt?: number
  /** What was said until then is forgotten: the person's last word on it that this side knows of (book.ts `Forgot`). */
  forgotten?: string
  /** The last agent deleted at the other that this side was told of. */
  told: number
  /** It wants the other's: a Pro was there within 7 days. */
  have?: Has
  /** The pack has every message after `from`, up to `to`; `newest` is the last number given there. */
  words?: { run: string; from: number; to: number; newest: number }
  /** The pack has every change after `from`, up to `rev`; with no `from`, all agents there are. `more`: up to there alone. */
  states?: { on: string; rev: number; from?: number; more?: true }
  /** The pack has agents that were deleted there: the number of the last there is. */
  purges?: number
  /** `{ words: { agent: [message] }, states: [row], gone: [agent], purged: [[number, agent]] }`, packed. */
  pack?: string
}

/** Null for what this version does not know. */
function saidIn(value: unknown): Said | null {
  const { v, t, pro, forgotten, told, have, words, states, purges, pack, deskAt } = object(value), at = timeIn(t), until = timeIn(forgotten)
  if (v !== 1 || at === null) return null
  const has = object(have), { run, from, to, newest } = object(words), { on, rev, from: since, more } = object(states)
  return {
    v, t: at, pro: object(pro) as ProNews, ...(until !== null && { forgotten: until }), told: isCount(told) ? told : 0,
    ...(isCount(deskAt) && deskAt > 0 && deskAt <= Date.parse(at) && { deskAt }),
    ...(isCount(has.n) && { have: { ...(isRun(has.run) && { run: has.run }), n: has.n, ...(isStamp(has.on) && isCount(has.rev) && { on: has.on, rev: has.rev }) } }),
    ...(isRun(run) && isCount(from) && isCount(to) && isCount(newest) && from < to && newest <= NUMBER_MOST && { words: { run, from, to, newest } }),
    ...(isStamp(on) && isCount(rev) && { states: { on, rev, ...(isCount(since) && { from: since }), ...(more === true && { more }) } }),
    ...(isCount(purges) && { purges }), ...(typeof pack === 'string' && { pack }),
  }
}

/** An agent deleted here. [r] rises, by which the others say what they were told. */
interface Purge { r: number; id: string; w: string }

/** Words of another computer that are to go, whose file could not be changed yet: what was said until [until], or all. */
interface Unclean { machine: string; agent: string; until?: string }

/** What this computer has of another's. */
interface Had {
  run?: string
  n: number
  /** The last deleted agent it was told of. */
  purged: number
  /** As a count began that is not the one before: when each agent that is here last spoke, and the number of that. Up to the
   *  number that was the newest then, only what was said after it is new here. Each stays until the new count is past its
   *  number: before that its file has to begin anew for the next word. */
  before?: { until: number; agents: Map<string, { at: string; n: number }> }
}

/** `words.json`, and the folder it is in. */
interface Store {
  folder: string
  self: string
  deskAt?: number
  kept: Kept
  had: Map<string, Had>
  purged: Purge[]
  /** The last word to forget (`Said.forgotten`) that was carried out here, and until when it counts by this clock: one from
   *  a clock that is ahead counts until the moment it was heard. [had]: up to where each computer's words were had then, but
   *  for those that stayed. The notes hear of it by themselves, with which of theirs go (share.ts), and then all of Chief's
   *  is deleted here: what came between the two is asked for again from there. */
  carried?: { mark: string; until: string; had: Map<string, { run?: string; n: number }> }
  /** Written down before any of it counts as gone, and tried until it is. */
  unclean: Unclean[]
}

function savedIn(value: Record<string, unknown>): Pick<Store, 'had' | 'purged' | 'carried' | 'unclean'> {
  const had = Object.entries(object(value.had)).flatMap(([machine, one]): Array<[string, Had]> => {
    const { run, n, purged, before } = object(one), { until, agents } = object(before)
    if (!isCount(n) || !isCount(purged)) return []
    const spoke = Object.entries(object(agents)).flatMap(([agent, last]) => { const { at, n } = object(last); return typeof at === 'string' && isCount(n) ? [[agent, { at, n }] as const] : [] })
    return [[machine, { ...(isRun(run) && { run }), n, purged, ...(isCount(until) && { before: { until, agents: new Map(spoke) } }) }]]
  })
  const { mark, until, had: then } = object(value.carried)
  const there = Object.entries(object(then)).flatMap(([machine, one]) => { const { run, n } = object(one); return isCount(n) ? [[machine, { ...(isRun(run) && { run }), n }] as const] : [] })
  return {
    had: new Map(had), purged: list(value.purged).filter((one): one is Purge => { const { r, id, w } = object(one); return isCount(r) && typeof id === 'string' && typeof w === 'string' }),
    ...(typeof mark === 'string' && typeof until === 'string' && { carried: { mark, until, had: new Map(there) } }),
    unclean: list(value.unclean).flatMap((one) => {
      const { machine, agent, until } = object(one)
      return typeof machine === 'string' && typeof agent === 'string' && isFileName(machine) && isFileName(agent) ? [{ machine, agent, ...(typeof until === 'string' && { until }) }] : []
    }),
  }
}
const saved = ({ had, purged, carried, unclean }: Store): string => JSON.stringify({
  had: Object.fromEntries([...had].map(([machine, { before, ...one }]) => [machine, { ...one, ...(before && { before: { until: before.until, agents: Object.fromEntries(before.agents) } }) }])), purged,
  ...(carried && { carried: { ...carried, had: Object.fromEntries(carried.had) } }), ...(unclean.length && { unclean }),
})

/** The other computers' words alone: Listen writes this one's, and takes out what is old of them. */
class Others extends Kept {
  constructor(folder: string, private readonly self: string) { super(folder) }
  override files(): ReturnType<Kept['files']> { return super.files().filter(({ machine }) => machine !== this.self) }
}

type Where = Mark & { agent: string }
/** What a peer is given, and what it had as that was put together. */
interface Page extends Pick<Said, 'words' | 'states' | 'purges' | 'pack'> { base: string }

interface Peer {
  id: string
  /** By the peer's clock, so a second copy of the same touch cannot make it recent again. */
  deskAt?: number
  /** It has answered or asked since this process started. */
  isHeard: boolean
  /** The last agent deleted here that it was told of; nothing before it was heard. */
  told?: number
  /** How far it last said it has this computer's; nothing while it wants none. */
  has?: Has
  /** Where all that it lacks stands, from one number to another, while that is given a page at a time. */
  behind?: { run: string; from: number; top: number; marks: Where[]; left: number }
  /** The last page made for it, and what of. */
  given?: { key: string; page: Page }
  /** What it was not given for its age or its length, to be told once it has what came after. */
  left?: { run: string; from: number; count: number }
  /** Its agents as it last told of them, and until which change. [coming]: as they will be, until all of that has come. */
  rows: Map<string, AgentRow>
  accounts?: AccountThere[]
  coming?: Map<string, AgentRow>
  on?: string
  rev: number
  /** Agents deleted there: a page that was on its way then may still name them. */
  deleted: Set<string>
  exchanging: Promise<void> | null
  /** One that was begun before it was last back: what it waits for was lost. */
  attempt: number
  isDue: boolean
  /** It is to be asked, also with nothing to give it. */
  isAsked: boolean
  /** It knows no such request: its Harness is too old. Asked again when it is next back. */
  isOld: boolean
  /** How often in a row it did not answer. */
  failures: number
  /** What it gave last could not be taken. */
  isRefused: boolean
  /** It has more agents than are kept, which was said. */
  isFull: boolean
  retry?: NodeJS.Timeout
}
const fresh = (): Omit<Peer, 'id' | 'attempt'> => ({
  isHeard: false, told: undefined, has: undefined, behind: undefined, given: undefined, left: undefined, rows: new Map(), coming: undefined, on: undefined, rev: 0,
  deleted: new Set(), exchanging: null, isDue: false, isAsked: false, isOld: false, failures: 0, isRefused: false, isFull: false,
})

export interface WordsDeps {
  /** Chief's own folder for the account signed in here; null with nobody signed in. */
  folder(): string | null
  /** This computer's id in the account, empty while it is not known. */
  self(): string
  /** The account's other computers that are pinned here. Null while the list is not known. */
  computers(): Array<{ id: string; isOn: boolean }> | null
  /** One sealed request to one of them. Rejects with its error's code. */
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** This computer's agents as they are now. */
  states(): AgentRow[]
  accounts?(): AccountThere[]
  /** Until when the person had everything forgotten, as Chief's notes have it (book.ts `Forgot.w`). */
  forgotten(): string | undefined
  /** Another computer's words came in, or all that is new of how its agents stand. [tookBack]: the numbers of lines that were
   *  here as the person's and are not. */
  changed(machine: string, tookBack?: number[], agents?: string[]): void
  desk?(at: number): void
  /** A Pro is at one of the computers within 7 days, or no longer is: Chief listens here, or ends. */
  turned(isOn: boolean, alone: boolean): void
  apps?(isOn: boolean): void
  saved?(last: number): void
  /** Reachability can change without any new messages. */
  reach?(machine: string): void
  log(line: string): void
  now?(): number
}

export class Words {
  private readonly now: () => number
  private readonly pro: ProTime
  private readonly peers = new Map<string, Peer>()
  private open: Store | null = null
  /** This computer's agents as they were last told of, each with the change it came with; null for one that is gone. */
  private table = new Map<string, { raw: string; row: AgentRow | null; size: number; rev: number }>()
  private on = stamp()
  private rev = 0
  private accountsHere: AccountThere[] = []
  private accountsRev = 0
  /** Since when each file cannot be read or written, by its computer and agent. */
  private readonly faults = new Map<string, { since: number; last: number; tries: number; isOut: boolean }>()
  /** For what could not be deleted yet (`Store.unclean`). */
  private cleaning: NodeJS.Timeout | undefined
  private cleanings = 0
  private soon: NodeJS.Timeout | undefined
  private again: NodeJS.Timeout | undefined
  private prunedAt = -Infinity
  private came = 0
  private working: Promise<unknown> = Promise.resolve()
  private isStopped = false

  constructor(private readonly deps: WordsDeps) {
    this.now = deps.now ?? Date.now
    this.pro = new ProTime({
      folder: deps.folder, self: deps.self, log: deps.log, now: this.now,
      saved: deps.saved,
      apps: deps.apps,
      changed: (isOn, here) => {
        if (!isOn) this.rest()
        deps.turned(isOn, isOn && !here)
      },
    })
  }

  // ── What happens here ─────────────────────────────────────────────────────────────────────────────

  /** At the start, and whenever the account's computers are known anew. */
  listed(): void {
    this.pro.check()
    this.start()
    // Of another account all are new; and who deleted an agent here is known from the file.
    try { if (this.pro.isOn() || this.isThere()) this.store() } catch { /* the exchange that meets it says so */ }
    this.exchangeAll(true, ({ isHeard }) => !isHeard)
  }

  proCame(): void {
    this.pro.came()
    this.start()
    this.exchangeAll(true)
  }

  proWent(): void { this.pro.went() }

  readsApps(): void {
    if (!this.isStopped && this.pro.readsApps()) this.exchangeAll(true)
  }

  /** A touch needs no page of words. Otherwise, words of the same moment go with a state. */
  wrote(what: 'words' | 'states', deskAt?: number): void {
    if (deskAt !== undefined) {
      const store = this.open, now = this.now(), ago = now - deskAt
      if (this.isStopped || !store || store.folder !== this.deps.folder() || ago < 0 || ago >= AT_DESK_MS) return
      if (store.deskAt !== undefined && deskAt <= store.deskAt && store.deskAt <= now) return
      store.deskAt = deskAt
      this.exchangeAll(true, ({ id }) => this.pro.isAt(id))
      return
    }
    if (what === 'states') this.give()
    else if (this.pro.isOn() && !this.isStopped) this.soon ??= setTimeout(() => { this.soon = undefined; this.give() }, GATHER_MS)
  }

  /** [machineId] can be reached again. */
  back(machineId: string): void {
    if (!this.deps.computers()?.some(({ id }) => id === machineId)) return
    const peer = this.peer(machineId)
    clearTimeout(peer.retry)
    peer.isOld = false
    peer.failures = 0
    peer.attempt++
    peer.exchanging = null
    this.exchange(peer, true)
  }

  /** The other computers, for who asks whether Chief hears them. */
  machines(): Array<{ id: string; isOn: boolean; isHeard: boolean; isOld: boolean }> {
    return (this.deps.computers() ?? []).map(({ id, isOn }) => { const { isHeard, isOld } = this.peer(id); return { id, isOn, isHeard, isOld } })
  }

  /** [machine]'s agents, as it last told of them. */
  accounts(machine: string): AccountThere[] { return this.peers.get(machine)?.accounts ?? [] }

  states(machine: string): AgentRow[] { return [...this.peers.get(machine)?.rows.values() ?? []] }
  /** An empty list counts once the first complete roster has arrived. */
  hasTold(machine: string): boolean {
    const peer = this.peers.get(machine)
    return peer?.on !== undefined && !peer.coming
  }
  get isOn(): boolean { return this.pro.isOn() }

  /** The person said forget, here or elsewhere, and all of Chief's was deleted here (book.ts). How far each computer's words
   *  are had is no part of it, and is written anew at once: a restart would have them come again. */
  async forgotAll(): Promise<void> {
    await this.alone(async () => {
      // Asked for, not only noticed: what was being taken meanwhile may have written the file again.
      const store = this.store(true)
      if (store) await this.carry(store)
    })
    this.exchangeAll(true)
  }

  /**
   * What [agent] said is to be kept no longer, or what any agent of [machine] said. How far that computer's words are had
   * stays, so none of it comes again. For an agent of this computer, deleted here, Listen takes its words out itself and is
   * done with that by now, and every other computer is told to do the same. Rejects as long as it is not known whose Chief
   * this is: nothing was done then.
   */
  async forgot(machine: string, agent?: string): Promise<void> {
    const isOwn = await this.alone(async () => {
      const store = this.store()
      if (!store) throw new Error('NO_STORE')
      if (machine !== store.self) for (const one of agent === undefined ? store.kept.files().filter((file) => file.machine === machine).map((file) => file.agent) : [agent]) {
        this.clear(store, { machine, agent: one, until: iso(this.now()) }, () => { store.kept.forget(machine, one) })
      }
      else if (agent !== undefined) {
        // Listen's file tells of it at every start of this.
        if (store.purged.some(({ id }) => id === agent)) return false
        const now = this.now()
        // By the clock, so that it rises also where the file was lost.
        store.purged = [...store.purged.filter(({ id }) => id !== agent), { r: Math.max((store.purged.at(-1)?.r ?? 0) + 1, now), id: agent, w: iso(now) }].slice(-PURGED_MOST)
      }
      await this.keep(store)
      return machine === store.self
    })
    if (isOwn) this.exchangeAll(false)
  }

  stop(): void {
    this.isStopped = true
    this.pro.stop()
    clearInterval(this.again)
    clearTimeout(this.cleaning)
    this.rest()
  }

  private start(): void {
    if (this.again || this.isStopped) return
    const prune = (): void => { this.alone(() => this.prune()).catch((error: unknown) => this.deps.log(`[chief] words: what is old was not taken out (${errorKind(error)})`)) }
    this.again = setInterval(() => {
      if (this.came) this.deps.log(`[chief] words: ${this.came} from other computers in the last hour`)
      this.came = 0
      if (this.wants()) this.exchangeAll(true)
      prune()
    }, AGAIN_MS)
    prune()
  }

  private rest(): void {
    clearTimeout(this.soon)
    this.soon = undefined
    for (const { retry } of this.peers.values()) clearTimeout(retry)
  }

  // ── The files ─────────────────────────────────────────────────────────────────────────────────────

  /** One thing at a time with the files: a long one is read with pauses. */
  private alone<T>(run: () => Promise<T> | T): Promise<T> {
    const mine = this.working.then(run, run)
    this.working = mine.catch(() => {})
    return mine
  }

  /** Words were ever here, or an agent was deleted. */
  private isThere(): boolean { const folder = this.deps.folder(); return folder !== null && existsSync(join(folder, 'words.json')) }

  /** Another one once another account is signed in: what was begun with the last one is over (`isOver`). [isAnew]: all of
   *  Chief's was deleted here. */
  private store(isAnew = false): Store | null {
    const folder = this.deps.folder(), self = this.deps.self()
    if (!folder || !self) return null
    const file = join(folder, 'words.json'), write = (store: Store): void => { atomicWriteFile(file, saved(store), 'cache', { durable: true }) }
    if (this.open?.folder !== folder || this.open.self !== self) {
      const read = requireState(file, jsonObject, 'cache'), store: Store = { folder, self, kept: new Others(folder, self), ...savedIn(read ?? {}) }
      if (!read) write(store)
      this.open = store
      this.faults.clear()
      this.cleanings = 0
      if (store.unclean.length) this.cleanSoon()
      for (const peer of this.peers.values()) { clearTimeout(peer.retry); Object.assign(peer, fresh(), { attempt: peer.attempt + 1 }) }
    } else if (isAnew || !existsSync(file) || !existsSync(this.open.kept.folder)) {
      // The person said forget, and all of it was deleted: what is known of the others stays, and what comes now is kept.
      this.open.kept = new Others(folder, self)
      const { carried, had } = this.open
      // These had carried it out before, and took what was said since: that went with the rest, and is had again.
      if (carried && carried.mark === timeIn(this.deps.forgotten())) {
        for (const [machine, { run, n, purged }] of had) {
          const then = carried.had.get(machine), isSame = then !== undefined && then.run === run
          had.set(machine, { ...(isSame && run !== undefined && { run }), n: isSame ? Math.min(then.n, n) : 0, purged })
        }
      }
      for (const peer of this.peers.values()) peer.behind = peer.given = undefined
      write(this.open)
      this.pro.anew()
    }
    return this.open
  }

  private isOver(store: Store): boolean { return this.isStopped || this.store() !== store }

  /** On the disk once it is done, as what it speaks of is by then. */
  private async keep(store: Store): Promise<void> {
    await atomicWriteFileAsync(join(store.folder, 'words.json'), saved(store), 'cache', { durable: true })
  }

  private async prune(): Promise<void> {
    const now = this.now()
    // Later than now: the clock was set back since.
    if ((this.prunedAt <= now && now - this.prunedAt < DAY_MS) || !this.isThere()) return
    this.prunedAt = now
    await this.store()?.kept.prune(now, OTHERS_BYTES)
  }

  /** [run] on the file of [agent] of [machine]. One that cannot be read for long is left out, with [otherwise] for what it
   *  would have given: it stops neither the other agents nor the other computers. */
  private async spare<T>(machine: string, agent: string, run: () => Promise<T> | T, otherwise: T): Promise<T> {
    const one = `${machine}/${agent}`
    try {
      const done = await run()
      this.faults.delete(one)
      return done
    } catch (error) {
      this.failed(one, error)
      return otherwise
    }
  }

  /** Throws [error] on while the file is worth another try. By the time and not by the tries alone: all the computers may ask
   *  for it within the same moment. */
  private failed(one: string, error: unknown): void {
    if (PASSING.has((error as NodeJS.ErrnoException).code)) throw error
    const now = this.now(), had = this.faults.get(one)
    const fault = had && (had.isOut || Math.abs(now - had.last) < APART_MS) ? had : { since: now, last: now, tries: 0, isOut: false }
    this.faults.set(one, fault)
    // Later than now: the clock was set back.
    fault.since = Math.min(fault.since, now)
    fault.last = now
    fault.tries++
    if (fault.isOut) return
    if (fault.tries < TRIES || now - fault.since < HELD_MS) throw error
    fault.isOut = true
    this.deps.log(`[chief] words: the words of an agent are left out, as their file cannot be used (${errorKind(error)})`)
  }

  /** What was said until the person's last word to forget goes, whichever computer that is known from. */
  private async carry(store: Store, heard?: string): Promise<void> {
    const { carried, kept } = store, mark = [timeIn(this.deps.forgotten()) ?? '', heard ?? '', carried?.mark ?? ''].sort().at(-1)!
    if (!mark || mark === carried?.mark) return
    const until = [timeIn(mark, this.now())!, carried?.until ?? ''].sort().at(-1)!, had = new Map([...store.had].map(([machine, { run, n }]) => [machine, { ...(run !== undefined && { run }), n }]))
    for (const { machine, agent } of kept.files()) {
      this.clear(store, { machine, agent, until }, () => {
        kept.dropUntil(machine, agent, until)
        const its = had.get(machine)
        // What stays was said since, and is asked for again if it goes with all of Chief's.
        if (its) for (const { n } of kept.marks(machine, agent)) its.n = Math.max(0, Math.min(its.n, n - 1))
      })
      await nextTurn()
    }
    store.carried = { mark, until, had }
    await this.keep(store)
  }

  /** Takes [one] out by [run]. Where its file cannot be changed now that is noted in [store], which the caller saves with what
   *  it did, and it is done as soon as it can be. */
  private clear(store: Store, one: Unclean, run: () => void): void {
    try { run() } catch (error) {
      const before = store.unclean.find(({ machine, agent }) => machine === one.machine && agent === one.agent)
      const isAll = one.until === undefined || (before !== undefined && before.until === undefined)
      store.unclean = [...store.unclean.filter((other) => other !== before), isAll ? { machine: one.machine, agent: one.agent } : { ...one, until: [one.until!, before?.until ?? ''].sort().at(-1)! }]
      if (!before && store.unclean.length === 1) this.deps.log(`[chief] words: some that are forgotten could not be deleted yet (${errorKind(error)})`)
      this.cleanSoon()
    }
  }

  private cleanSoon(): void {
    if (this.isStopped) return
    this.cleaning ??= setTimeout(() => {
      this.cleaning = undefined
      this.alone(() => this.clean()).catch((error: unknown) => {
        this.deps.log(`[chief] words: that some were deleted could not be written down (${errorKind(error)})`)
      })
    }, Math.min(RETRY_MS * 2 ** this.cleanings, RETRY_MOST_MS))
  }

  /** Whether a Pro is still there or not: the person said forget. */
  private async clean(): Promise<void> {
    const store = this.isStopped ? null : this.store()
    if (!store?.unclean.length) { this.cleanings = 0; return }
    const { kept, unclean } = store, left: Unclean[] = []
    for (const one of unclean) {
      try {
        if (one.until === undefined) kept.forget(one.machine, one.agent)
        else kept.dropUntil(one.machine, one.agent, one.until)
      } catch { left.push(one) }
      await nextTurn()
    }
    store.unclean = left
    this.cleanings = left.length ? this.cleanings + 1 : 0
    if (left.length) this.cleanSoon()
    if (left.length < unclean.length) await this.keep(store)
  }

  // ── What the others lack ──────────────────────────────────────────────────────────────────────────

  /** What of this computer's agents changed since they were last looked at. */
  private look(): void {
    const accounts = accountsInWords(this.deps.accounts?.())
    if (JSON.stringify(accounts) !== JSON.stringify(this.accountsHere)) {
      this.accountsHere = accounts
      this.accountsRev = ++this.rev
    }
    const there = new Set<string>()
    for (const given of this.deps.states().slice(0, ROWS_MOST)) {
      const had = this.table.get(given.id), raw = JSON.stringify(given)
      there.add(given.id)
      if (had?.raw === raw) continue
      const row = rowIn(given, this.now()), text = JSON.stringify(row)
      // What changed may be of no concern to the others.
      if (row && had?.row && text === JSON.stringify(had.row)) had.raw = raw
      else if (row) this.table.set(given.id, { raw, row, size: text.length, rev: ++this.rev })
    }
    for (const [id, { row }] of this.table) if (row && !there.has(id)) this.table.set(id, { raw: '', row: null, size: id.length, rev: ++this.rev })
    if (this.table.size <= ROWS_MOST * 2) return
    // Those that are gone are told of no longer: every computer is given all there are.
    this.table = new Map([...this.table].filter(([, { row }]) => row))
    this.on = stamp()
  }

  /** The letters of Listen's count, and the last number it wrote down. Null until Listen has begun one: then it has no words
   *  that anybody could go on from. */
  private count(store: Store): { run: string; n: number } | null {
    const read = probeState(join(store.folder, 'own.json'), jsonObject), { run, n } = read.state === 'ok' ? read.value : {}
    return isRun(run) ? { run, n: isCount(n) ? n : 0 } : null
  }

  private newest({ kept, self }: Store, machine = self): Map<string, Newest> {
    return kept.newest(machine, (agent, error) => this.failed(`${machine}/${agent}`, error))
  }

  /** Where each message after [after] stands, up to number [top], the oldest first; [left]: how many at least are too old, or
   *  too many. Read from each file's end, no further back than what is given. */
  private async missing(store: Store, after: number, top: number): Promise<{ marks: Where[]; left: number }> {
    const { kept, self } = store, forgotten = store.carried?.until ?? ''
    // Looked at anew: an agent that was passed by may have written before the one with the newest number did.
    const files = [...this.newest(store)].filter(([, { n }]) => n > after).sort(([, a], [, b]) => b.n - a.n)
    // By the newest message there is where that is before now: a clock that jumped ahead makes nothing old.
    const latest = files.reduce((most, [, { at }]) => Math.max(most, Date.parse(at) || 0), 0), since = iso(Math.min(this.now(), latest) - BEHIND_DAYS * DAY_MS)
    let found: Where[] = [], bytes = 0, left = 0, floor = after
    const old: Where[] = []
    let oldBytes = 0, oldCount = 0
    const order = (a: Where, b: Where): number => a.n - b.n
    const letGo = (): void => {
      found.sort(order)
      let first = 0
      while (bytes > BEHIND_BYTES) bytes -= found[first++]!.length
      if (!first) return
      floor = found[first - 1]!.n
      left += first
      found = found.slice(first)
    }
    for (const [agent, { n }] of files) {
      if (n <= floor) { left++; continue }
      await this.spare(self, agent, () => {
        // A conversation taken up again leaves old ones between the new: that many in a row are the end of what counts.
        let past = 0
        for (const { n, at, start, length } of kept.marks(self, agent)) {
          if (n <= floor || past >= PAGE_BYTES) break
          if (n > top) continue
          if (at >= since && at > forgotten) {
            past = 0
            found.push({ n, at, start, length, agent })
            if ((bytes += length) > BEHIND_BYTES + SLACK_BYTES) letGo()
            continue
          }
          past += length
          if (at <= forgotten) continue
          oldCount++
          if ((oldBytes += length) <= PAGE_BYTES) old.push({ n, at, start, length, agent })
        }
      }, undefined)
      await nextTurn()
    }
    letGo()
    // One that lacks a page or less has only just missed them: it is given them all, also an old conversation taken up again.
    if (bytes + oldBytes <= PAGE_BYTES) return { marks: [...found, ...old].sort(order), left: 0 }
    return { marks: found.sort(order), left: left + oldCount }
  }

  /** The next page for [peer], or null when it lacks nothing. One that wants no words is told of deleted agents all the same. */
  private async page(peer: Peer, store: Store): Promise<Page | null> {
    if (this.isOver(store)) throw coded('CHANGED')
    await this.carry(store)
    const { told } = peer, has = this.pro.isAt(peer.id) ? peer.has : undefined
    if (told === undefined) return null
    const { kept, self } = store, last = store.purged.at(-1)?.r ?? 0
    // Told of more than there were: this file was lost since, and the numbers in it.
    const purged = store.purged.filter(({ r }) => r > (told > last ? 0 : told))
    if (has) this.look()
    const isAll = has !== undefined && has.on !== this.on
    const accounts = has && (isAll || this.accountsRev > has.rev!) ? this.accountsHere : undefined
    const changes = has ? [...this.table].filter(([, { row, rev }]) => (isAll ? row : rev > has.rev!)).sort(([, a], [, b]) => a.rev - b.rev) : []
    const count = has ? this.count(store) : null, there = count ? Math.max(0, ...[...this.newest(store).values()].map(({ n }) => n)) : 0
    // The count as it was last written down may be past the last line there is, whose agent was deleted.
    const newest = Math.max(there, count?.n ?? 0), from = has && has.run === count?.run && has.n <= newest ? has.n : 0
    if (!isAll && !accounts && !changes.length && !purged.length && there <= from) return null
    const base = JSON.stringify([peer.has, told]), key = JSON.stringify([base, count?.run, there, this.on, this.rev, last, store.carried?.until])
    if (peer.given?.key === key) return peer.given.page
    let { behind } = peer
    if (!count || there <= from) behind = undefined
    else if (!behind || behind.run !== count.run || from < behind.from || from >= behind.top) behind = { run: count.run, from, top: there, ...(await this.missing(store, from, there)) }
    peer.behind = behind
    const deleted = new Set(store.purged.map(({ id }) => id)), forgotten = store.carried?.until ?? ''
    const marks = behind?.marks.filter(({ n, at, agent }) => n > from && at > forgotten && !deleted.has(agent)) ?? []
    for (let most = PAGE_BYTES; ; most /= 4) {
      // Before 2027 each agent had numbers of its own. What shares one goes together, as a page ends between two numbers;
      // in the end what does not fit is left out, for it would hold up all that comes after it.
      const isLeast = most < 1
      let given = 0, bytes = 0, until = 0, size = 0
      while (given < marks.length && (bytes < most || (!isLeast && marks[given]!.n === marks[given - 1]!.n))) bytes += marks[given++]!.length
      while (until < changes.length && size < most) size += changes[until++]![1].size
      const its = marks.slice(0, given), to = its.at(-1)?.n, next = marks.slice(given).findIndex(({ n }) => n !== to)
      const crowd = isLeast ? (next < 0 ? marks.length - given : next) : 0
      const words: Array<[string, ChiefMessage[]]> = []
      for (const agent of new Set(its.map((mark) => mark.agent))) {
        const lines = await this.spare(self, agent, async () => {
          // Written anew since: where the lines stand is to be found again.
          peer.behind = undefined
          const found = kept.lines(self, agent, its.filter((mark) => mark.agent === agent)).filter((line) => FROM.has(line.from)).map((line) => ({ ...shared(line), ...(line.b && { b: line.b }) }))
          peer.behind = behind
          await kept.keep(self, [agent])
          return found
        }, [])
        if (lines.length) words.push([agent, lines])
      }
      const some = changes.slice(0, until), rows = some.flatMap(([, { row }]) => row ?? []), gone = some.filter(([, { row }]) => !row).map(([id]) => id)
      const body = { ...(accounts && { accounts }), ...(words.length && { words: Object.fromEntries(words) }), ...(rows.length && { states: rows }), ...(gone.length && { gone }), ...(purged.length && { purged: purged.map(({ r, id }) => [r, id]) }) }
      const packed = Object.keys(body).length ? (await pack(JSON.stringify(body))).toString('base64') : undefined
      if (packed && packed.length > PACK_BYTES && !isLeast) continue
      const left = (behind?.from === from ? behind.left : 0) + crowd, isPart = until < changes.length
      if (behind && left) peer.left = { run: behind.run, from, count: left }
      const page: Page = {
        base,
        ...(behind && { words: { run: behind.run, from, to: given + crowd < marks.length ? to! : behind.top, newest } }),
        ...((isAll || some.length || accounts) && { states: { on: this.on, rev: isPart ? some.at(-1)![1].rev : this.rev, ...(!isAll && { from: has!.rev! }), ...(isPart && { more: true as const }) } }),
        ...(purged.length && { purges: last }), ...(packed !== undefined && { pack: packed }),
      }
      peer.given = { key, page }
      return page
    }
  }

  // ── The exchange ──────────────────────────────────────────────────────────────────────────────────

  private peer(id: string): Peer {
    let peer = this.peers.get(id)
    if (!peer) this.peers.set(id, peer = { id, attempt: 0, ...fresh() })
    return peer
  }

  /** Whether the others' words are wanted here. */
  private wants(): boolean { return this.pro.isAt(this.deps.self()) }

  private exchangeAll(isAsked: boolean, which: (peer: Peer) => boolean = () => true): void {
    for (const { id, isOn } of this.deps.computers() ?? []) {
      const peer = this.peer(id)
      if (isOn && !peer.isOld && which(peer)) this.exchange(peer, isAsked)
    }
  }

  /** To those that want them. One that has not said yet how far it has them is asked. */
  private give(): void { this.exchangeAll(false, ({ id }) => this.pro.isAt(id)) }

  /** With no Pro for 7 days nothing is asked, but where an agent was deleted here: every computer is to know that. */
  private mayAsk(): boolean {
    return !this.isStopped && (this.pro.isOn() || (this.open?.purged.some(({ w }) => Date.parse(w) > this.now() - KEPT_DAYS * DAY_MS) ?? false))
  }

  private askAgain(peer: Peer): void {
    clearTimeout(peer.retry)
    if (this.isStopped) return
    // One that is off is heard of when it is back.
    peer.retry = setTimeout(() => { this.exchangeAll(true, (one) => one === peer) }, Math.min(RETRY_MS * 2 ** (peer.failures - 1), RETRY_MOST_MS))
  }

  /** Until neither has more for the other. One at a time with each: what comes up meanwhile goes in the next. */
  private exchange(peer: Peer, isAsked: boolean): void {
    if (!this.mayAsk()) return
    // Another account may be signed in by now, and then nothing that was begun counts.
    try { this.store() } catch { /* said below */ }
    peer.isDue = true
    peer.isAsked ||= isAsked
    const { attempt } = peer, isPast = (): boolean => this.isStopped || attempt !== peer.attempt
    peer.exchanging ??= (async () => {
      try {
        const store = this.store()
        for (let round = 0; peer.isDue && store; round++) {
          if (round === ROUNDS) throw coded('NO_END')
          const isAsking = peer.isAsked || peer.told === undefined
          peer.isDue = peer.isAsked = false
          const page = await this.alone(() => this.page(peer, store))
          if (isPast()) return
          if (!page && !isAsking) continue
          const answer = await this.deps.ask(peer.id, { chief: { words: this.say(peer, store, page) } }, ASK_MS)
          if (isPast()) return
          const theirs = saidIn(object(answer.chief).words)
          if (!theirs) throw new Error(typeof answer.error === 'string' ? answer.error : 'NO_ANSWER')
          // What it gave is had now, and it does not know that: it is told, and gives what comes after.
          if (await this.hear(peer, theirs, store)) peer.isAsked = true
          if (page && JSON.stringify([peer.has, peer.told]) === page.base) throw coded('NOT_TAKEN')
          // How far it has them is known now, perhaps for the first time: it is given what it still lacks.
          peer.isDue = true
        }
        peer.failures = 0
        clearTimeout(peer.retry)
      } catch (error) {
        if (isPast()) return
        // The lane's own error says what it was in its message, as a code.
        const code = /^[A-Z][A-Z0-9_]{1,39}$/.exec((error as Error).message)?.[0], failed = code ? coded(code) : error
        peer.isOld = code === 'UNSUPPORTED' || code === 'BAD_REQUEST'
        if (peer.isOld) this.deps.reach?.(peer.id)
        if (!peer.failures++) this.deps.log(peer.isOld ? '[chief] words: a computer has a Harness too old for them' : `[chief] words: an exchange with a computer failed (${errorKind(failed)})`)
        if (!peer.isOld) this.askAgain(peer)
      } finally {
        if (attempt === peer.attempt) peer.exchanging = null
      }
    })()
  }

  private say(peer: Peer, store: Store, page: Page | null): Said {
    const { run, n, purged } = store.had.get(peer.id) ?? { n: 0, purged: 0 }, { base: _, ...given } = page ?? { base: '' }
    const now = this.now(), { deskAt } = store
    return {
      v: 1, t: iso(now), pro: this.pro.said(), ...(store.carried && { forgotten: store.carried.mark }), told: purged,
      ...(deskAt !== undefined && deskAt <= now && now - deskAt < AT_DESK_MS && this.pro.isAt(peer.id) && { deskAt }),
      ...(this.wants() && { have: { ...(run !== undefined && { run }), n, ...(peer.on !== undefined && { on: peer.on, rev: peer.rev }) } }), ...given,
    }
  }

  /** Takes what the other gave to [store], and tells whether this computer has more of it now. */
  private async hear(peer: Peer, said: Said, store: Store): Promise<boolean> {
    const first = !peer.isHeard || peer.isOld
    const tookBack: number[] = []
    const { isMore, isNews, written } = await this.alone(async () => {
      if (this.isOver(store)) throw coded('CHANGED')
      peer.isHeard = true
      peer.isOld = false
      if (this.pro.hear(said.pro, said.t)) this.exchangeAll(true, (other) => other !== peer)
      if (said.deskAt !== undefined && said.deskAt > (peer.deskAt ?? 0) && this.wants()) {
        peer.deskAt = said.deskAt
        const ago = Date.parse(said.t) - said.deskAt
        if (ago < AT_DESK_MS) this.deps.desk?.(this.now() - ago)
      }
      peer.told = said.told
      peer.has = said.have
      if (peer.left && said.have?.run === peer.left.run && said.have.n > peer.left.from) {
        this.deps.log(`[chief] words: ${peer.left.count} or more are too old or too many for a computer that was far behind`)
        peer.left = undefined
      }
      await this.carry(store, said.forgotten)
      return this.take(peer, said, store, tookBack)
    }).catch((error: unknown) => {
      // They are right here all the same, and are not found so again when the page comes once more.
      if (tookBack.length) this.deps.changed(peer.id, tookBack)
      throw error
    })
    if (isNews) this.deps.changed(peer.id, tookBack.length ? tookBack : undefined, written)
    else if (first) this.deps.reach?.(peer.id)
    return isMore
  }

  /** By the id the request came from: what a payload names is an agent of that computer, never of another. The lines that were
   *  put right are added to [tookBack] as they are, whatever fails after. */
  private async take(peer: Peer, said: Said, store: Store, tookBack: number[]): Promise<{ isMore: boolean; isNews: boolean; written: string[] }> {
    const { kept } = store, now = this.now()
    const opened = said.pack === undefined ? {} : object(JSON.parse((await unpack(Buffer.from(said.pack, 'base64'), { maxOutputLength: OPEN_BYTES })).toString('utf8')))
    const words = Object.entries(object(opened.words)), gone = list(opened.gone), rows = list(opened.states)
    if (words.length > FILES_MOST || words.reduce((sum, [, its]) => sum + list(its).length, 0) > MESSAGES_MOST || rows.length + gone.length > ROWS_MOST * 2) throw coded('TOO_MANY')
    const had = store.had.get(peer.id) ?? { n: 0, purged: 0 }, next: Had = { ...had }
    let isNews = false
    if (said.purges !== undefined) {
      // More were told of than there are: that computer lost their numbers, and begins again.
      if (had.purged > said.purges) next.purged = 0
      for (const [r, id] of list(opened.purged).map(list)) {
        if (!isCount(r) || r <= next.purged || r > said.purges) continue
        if (typeof id === 'string' && isFileName(id)) {
          this.clear(store, { machine: peer.id, agent: id }, () => { kept.forget(peer.id, id) })
          peer.deleted.add(id)
          isNews = true
        }
        next.purged = r
      }
    }
    const written: string[] = []
    let came = 0, refused = 0, isFuller = false
    if (said.words && this.wants()) {
      const { run, from, newest } = said.words, to = Math.min(said.words.to, newest)
      // Another count than the one before; or this has more than was ever given, which it was told wrongly.
      const isAnew = run !== had.run || had.n > newest
      // One that begins further on than all that is here was made for a time when more was: it is given again from there.
      if (isAnew ? from === 0 : from <= had.n && to > had.n) {
        if (isAnew) {
          next.run = run
          next.n = 0
          next.before = { until: newest, agents: new Map([...this.newest(store, peer.id)].filter(([, { n }]) => n > 0)) }
          // First of all: once some of it is written, nobody could tell it from what was there before.
          await this.save(store, peer, { ...next, purged: had.purged })
        } else if (had.before) next.before = { ...had.before, agents: new Map(had.before.agents) }
        for (const [agent, its] of words) {
          const all = (isFileName(agent) ? list(its) : []).map((one) => messageIn(one, now)).filter((one) => one !== null)
          refused += list(its).length - all.length
          const before = next.before?.agents.get(agent), { until = 0 } = next.before ?? {}
          const lines = all.filter(({ n, at }) => n > next.n && n <= to && at > (store.carried?.until ?? '') && !(before && n <= until && at <= before.at)).sort((a, b) => a.n - b.n)
          if (!lines.length || peer.deleted.has(agent)) continue
          came += await this.spare(peer.id, agent, () => {
            const last = kept.last(peer.id, agent)
            isFuller ||= last === 0
            // What is there has numbers of the count before, and these would stand among them.
            if (before && last === before.n && lines[0]!.n <= last) kept.forget(peer.id, agent)
            const taken = kept.take(peer.id, agent, lines)
            tookBack.push(...taken.tookBack)
            return taken.fresh
          }, 0)
          if (before) next.before!.agents.set(agent, { ...before, n: 0 })
          // Also one with nothing new: a process that was killed may not have come to this.
          written.push(agent)
          await nextTurn()
        }
        await Promise.all(written.map((agent) => this.spare(peer.id, agent, () => kept.keep(peer.id, [agent]), undefined)))
        next.n = to
        if (next.before && to >= next.before.until) {
          const agents = new Map([...next.before.agents].filter(([, { n }]) => n > to))
          if (agents.size) next.before.agents = agents
          else delete next.before
        }
      }
    }
    if (isFuller) this.letGo(peer, store)
    const isMore = next.run !== had.run || next.n !== had.n || next.purged !== had.purged
    if (isMore) await this.save(store, peer, next)
    this.came += came
    if (refused) this.deps.log(`[chief] words: ${refused} from another computer are no messages`)
    const isStanding = this.wants() && this.stand(peer, said.states, rows, gone, opened.accounts)
    return { isMore: isMore || isStanding, isNews: isNews || came > 0 || (isStanding && !peer.coming), written }
  }

  private async save(store: Store, peer: Peer, next: Had): Promise<void> {
    const had = store.had.get(peer.id)
    store.had.set(peer.id, next)
    try { await this.keep(store) } catch (error) {
      if (had) store.had.set(peer.id, had)
      else store.had.delete(peer.id)
      throw error
    }
  }

  /** Of more agents than are kept of one computer, those silent longest. */
  private letGo(peer: Peer, store: Store): void {
    const agents = [...this.newest(store, peer.id)].sort(([, a], [, b]) => a.n - b.n), over = agents.length - FILES_MOST
    if (over <= 0) return
    for (const [agent] of agents.slice(0, over)) this.clear(store, { machine: peer.id, agent, until: iso(this.now()) }, () => { store.kept.forget(peer.id, agent) })
    if (!peer.isFull) this.deps.log(`[chief] words: a computer has more than ${FILES_MOST} agents, and the words of those silent longest go`)
    peer.isFull = true
  }

  /** Its agents as they are now: all at once, when the last of a list that takes several pages has come. */
  private stand(peer: Peer, states: Said['states'], rows: unknown[], gone: unknown[], accounts: unknown): boolean {
    if (!states) return false
    const { on, rev, from, more } = states
    if (from === undefined ? on === peer.on && rev <= peer.rev : on !== peer.on || from > peer.rev || rev <= peer.rev) return false
    const coming = from === undefined ? new Map<string, AgentRow>() : peer.coming ?? new Map(peer.rows)
    for (const id of gone) coming.delete(id as string)
    for (const one of rows) {
      const row = rowIn(one, this.now())
      if (row && (coming.has(row.id) || coming.size < ROWS_MOST)) coming.set(row.id, row)
    }
    if (more) peer.coming = coming
    else {
      peer.rows = coming
      peer.coming = undefined
      if (accounts !== undefined || from === undefined) peer.accounts = accountsInWords(accounts)
    }
    peer.on = on
    peer.rev = rev
    return true
  }

  /** What another computer of the account asks: it was checked to be one. */
  async heard(machineId: string, payload: unknown): Promise<Record<string, unknown>> {
    const said = saidIn(payload)
    if (!said || !isFileName(machineId) || machineId === this.deps.self()) return { error: 'BAD_REQUEST' }
    this.start()
    const peer = this.peer(machineId)
    let store: Store | null
    try {
      store = this.isStopped ? null : this.store()
      if (!store) return { error: 'NOT_READY' }
      await this.hear(peer, said, store)
      peer.isRefused = false
    } catch (error) {
      if (!peer.isRefused) this.deps.log(`[chief] words: what another computer gave was not taken (${errorKind(error)})`)
      peer.isRefused = true
      return { error: 'NOT_TAKEN' }
    }
    let page: Page | null = null
    try { page = await this.alone(() => this.page(peer, store)) } catch (error) {
      // It is told what was taken all the same, and given its own as soon as that can be read.
      if (!peer.failures++) this.deps.log(`[chief] words: what another computer lacks could not be read (${errorKind(error)})`)
      this.askAgain(peer)
    }
    return this.isOver(store) ? { error: 'NOT_READY' } : { chief: { words: this.say(peer, store, page) } }
  }
}
