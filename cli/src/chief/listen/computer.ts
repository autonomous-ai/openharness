/**
 * One computer of the person's, followed: its agents as its daemon lists them, and what each of them says. Chief is a
 * tool client there, like the `harness` verbs, over one line it keeps open. On this computer the daemon tells it of each
 * change (`agents_watch`); another is looked at, as the relay carries no watch.
 */
import { AgentClientError, type Daemon, type Where } from '../../agentClient/daemon.js'
import { isAgent, listedStateOf, namedStateOf, type Frame, type HistoryEvent } from '../../agentClient/model.js'
import { TOOL_WATCH_MAX_AGENTS } from '../../core/toolWatches.js'
import { keepsStore } from '../../engines/otherEngines.js'
import { isPersonDialog } from '../../cable/dialogLines.js'
import { quotaStop } from '../../cable/quotaStop.js'
import { CLOUD_AGENTS, isCloudAgent } from '../../lib/cloudAgents.js'
import { DIALOG_LINES } from '../../lib/dialogLines.js'
import { errorKind } from '../../lib/log.js'
import { engineName, header, type Message } from '../../messages/model.js'
import type { ChiefAgent, ChiefChange, ChiefMessage, ChiefState, Log, PastAnswer } from '../types.js'
import { accountsIn, type AccountThere } from './accounts.js'
import { beginningOf, comesByItself, wordOf } from './again.js'
import { spread, Turns, type Turn } from './dates.js'
import { keptText, questionIn, saidIn, saidInTurn, SCHEDULED, type Asked, type Said, type Standing } from './history.js'
import { isFileName, KEPT_DAYS, shared, type Kept, type KeptLine } from './kept.js'
import { answersIn } from './past.js'
import { afterSigns, CONTEXT, holds, newAfter, signs, type Mark } from './position.js'
import type { Slots } from './slots.js'

export const DAY_MS = 86_400_000
/** How far a turn's page is widened when what is kept is not in it, and how many pages are read for one agent. */
const WIDE_PAGE = 400
const PAGES_MAX = 60
/** So many pages of a day on end that the index knows nothing of, and it is given up. */
const BLIND_PAGES = 3
/** What came since a read not longer ago than this lies near enough between then and now; past it the index is asked. */
const NEAR_MS = 90_000
/** The numbers left free before the first message kept of an agent, for the rest of its day (`readOlder`). */
const NUMBERS_BEFORE = 10_000
/** After so many turns back without its place, an agent's place is looked for by its words, more turns at once. */
const TURNS_BACK = 8
/** The conversations an agent was in that it is known where they were read to. */
const MARKS_MAX = 8
/** How often a screen of another computer's is read for one agent, and how often one that cannot be read is tried again
 *  before the next change of it. */
const INSPECT_MS = 10_000
const TRIES = 5
/** The looks for a turn's last words, each twice as long after the one before: a minute in all. */
const LATE_LOOKS = 5
/** The turns gone through for the last time the person wrote. */
const TURNS_MAX = 600
/** How far back what is kept is gone through as Chief starts, for prompts that came by themselves. */
const LOOKED_BACK_MS = 2 * DAY_MS
/** Agents at work are read in their turn, one after the other, and after each its computer has a rest so many times as
 *  long as the read took: the page of a turn that goes on for an hour is 1 MB. */
const REST = { here: 25, there: 100 }
/** How often another computer's whole list is asked, for an agent that came and went between two looks: with the stopped
 *  ones it is up to 1.3 MB, and a relay may drop its line every minute. */
const WHOLE_MS = 600_000
/** The keys that answer a question are pressed as near to its answer as this; of what is read long after, whose times are
 *  spread, as near as that. */
const ANSWERED_MS = 10_000
const ANSWERED_LATE_MS = 300_000
/** How long what the search index said of the conversations that were worked on serves for every agent. */
const WORKED_MS = 60_000
/** The messages service notes what it gave at a call up to so long after its agent wrote that down. */
const HANDED_LATE_MS = 20_000
/** The most messages the messages service keeps of all tabs (messages/model.ts `LIMITS.history`). */
const MESSAGES_MAX = 2_000
/** As many as one ask of the messages service takes (messages/service.ts `WHO_IDS`). */
const WHO_MAX = 64
/** What an agent's row in the list weighs, and how much of lists a computer may cost a second. */
const ROW_BYTES = 2_000
const LIST_BYTES_A_SECOND = 20_000

export interface Pace {
  /** How often another computer is looked at: by a small ask, each agent's state, and by its list this often at least.
   *  Its list says all and is large (215 KB for 124 agents), so where nothing smaller answers it is asked less. */
  look: number
  list: number
  /** After a push, before the list is asked, so a burst asks once; and again after, for what was written on late. */
  soon: number
  settle: number
  /** The first wait before a line that fell is opened again, and before a read that failed; each doubles up to `most`. */
  retry: number
  most: number
  /** How long an agent is in no list before it counts as deleted. */
  gone: number
  /** How long a computer may take to answer, or its line to open: a line that fell without a word answers nothing. */
  answer: number
  /** How often each computer's accounts are read. */
  accounts: number
  /** The longest rest after a read of an agent at work. */
  rest: number
}

/** What Chief keeps of an agent's request to run a command: never the command (a misheard yes would run what nobody read). */
export const LEAVE = 'It waits for leave to run a command.'
const LEAVE_ASKED: Asked = { words: LEAVE, options: [], text: LEAVE }
export const PACE: Pace = { look: 3_000, list: 30_000, soon: 50, settle: 2_000, retry: 1_000, most: 60_000, gone: 60_000, answer: 20_000, accounts: 300_000, rest: 300_000 }

export interface ComputerDeps {
  where: Where
  open(where: Where, machineId: string, asked: (agentId: string, payload: Record<string, unknown>) => void): Promise<Daemon>
  kept: Kept
  /** The reads of every computer, at most so many at once. */
  reads: Slots
  /** An agent changed, and what it holds is on disk. */
  changed(change: ChiefChange): void
  /** What is known of an agent moved, with nothing to tell of it. [isNews]: of the computer itself. */
  moved(isNews?: boolean): void
  /** Another computer's line fell: it may be off, which the account's list says. */
  fell(): void
  /** What was taken for the person's words to an agent, last at [was], were a program's. */
  tookBack(was: string): void
  /** Of this computer's own agents, what only its files say: another account's, a program's. */
  roster: { knows(agentId: string): boolean; isGuest(agentId: string): boolean; isProgram(agentId: string): boolean; controlled(agentId: string): boolean | null }
  /** Whether a decision waits on the agent: only then is it asked who typed there (`settleGuests`). */
  matters(agentId: string): boolean
  /** The agent that started this one, by name, as this computer recorded it. */
  starterOf(machineId: string, agentId: string): string | undefined
  /** Chief's own folder: a session that works there is Chief's. */
  ownFolder: string
  log: Log
  now(): number
  pace: Pace
}

/** What is known of an agent, and how far it was read. */
interface Followed {
  agent: ChiefAgent
  frame: Frame | null
  /** What its row said (`updatedAt`) when it was last read. Null: not since Chief started, and something may be new. */
  readTo: string | null
  mark: Mark | null
  /** Where those it was in before were read to, the newest first: it may go back to one. */
  marksBefore: Mark[]
  /** Its last day before the turn that was read first is still to be read, back from this cursor. */
  older: Older | null
  /** What of it was read so far, which outlives a line that falls. */
  day: Day | null
  isReadingOlder: boolean
  /** It made calls since its messages were last looked for: some come with a call, and are in no history. */
  hasCalled: boolean
  /** Those given to it by then (ms) are kept. */
  handedTo: number | null
  /** Something may be new in it. */
  isDue: boolean
  isReading: boolean
  failures: number
  /** All it had written by then (ms) was read. */
  readAt: number | null
  /** When it was first heard of since. */
  heardAt: number | null
  /** The question open on its screen, as its computer told it. */
  onScreen: { id: string; asked: Asked } | null
  /** The one it stands at by its own history. */
  inHistory: { id: string; asked: Asked } | null
  /** On another computer, whose screens are not told: its screen waits on the person, for a dialog when it says which. */
  waits: { dialog: string } | null
  inspectedAt: number
  /** What its state was at the last small look. */
  glanced: string | null
  /** The question, or what holds it, that is written down already. */
  written: string | null
  /** Looks left for the last words of a turn that is over: an engine may write them after it told its end. */
  awaits: number
  /** When the person last wrote was looked for further back than what is kept. */
  isDated: boolean
  told: { state?: ChiefState; question?: string }
  missingSince: number | null
  retry: NodeJS.Timeout | null
}

/** What was read of a conversation: what is new in it, when that is known, and where it was read to. */
interface Past { said: Said[]; dates: Map<number, number>; standing?: Standing; mark: Mark; isFirst?: true }

/** `before`, `until`: the cursor of the turn that was read first, none where its conversation began with that, and when it
 *  began. `after`: its numbers begin past this one. */
export interface Older { session: string; before: string; until: number; after: number }
interface Day { said: Said[]; dates: Map<number, number>; cursor: string; limit: number; pages: number; blind: number; turns: Turns }

/** What a computer's messages service gave at a tool call, and the keys it pressed, from one time to another. */
interface Given { from: number; until: number; rows: Message[] }
const NONE_GIVEN: Given = { from: Infinity, until: -Infinity, rows: [] }

/** What of an agent outlives a restart, beside its row in state.json. */
export interface Resumed { agent: ChiefAgent; mark?: Mark; marksBefore?: Mark[]; older?: Older }

const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const iso = (at: number): string => new Date(at).toISOString()
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Words typed so close to a guest taking control or letting it go may be either's: they are nobody's for sure. */
const HANDS_CHANGE_MS = 2_000
/** The invitations of one agent whose history is asked: a harness is shared with a few people. With more, nobody can tell. */
const HISTORIES_MAX = 8

/** The daemon's answer where it has no Share: one from before it knows no such request (backendSocket.ts), and Share is
 *  off in it when it did not start there or was switched off (core/serviceHost.ts). A Share whose process does not start
 *  is answered as one that is there and silent, `retryable` (core/serviceLinks.ts): nobody can tell. */
const isNoShare = (reply: Record<string, unknown>): boolean =>
  reply.error === 'UNSUPPORTED' || reply.error === 'SERVICE_UNAVAILABLE' && reply.retryable === false

/** A guest's own folder on a computer shared with other accounts (lib/guestAccounts.ts `guestHomeRoot`, `guestUserFor`). */
const GUEST_FOLDER = /[\\/](?:HarnessGuests|harness-guests)[\\/]|[\\/]hg_[0-9a-f]{12}(?:[\\/]|$)/

function stateIn(frame: Frame): ChiefState {
  const state = listedStateOf(frame)
  if (state === 'stopped' || state === 'offline') return 'stopped'
  if (state === 'failed' || state === 'held') return 'failed'
  if (state === 'needs-input') return 'asking'
  if (state === 'idle') return frame.lastTurn === 'failed' ? 'failed' : 'idle'
  // Unknown is a turn that is open and has said nothing for a while (lib/turnActivity.ts).
  return 'working'
}

/** The line that is gone, as against a request the daemon refused. */
const TOO_LARGE = 'ENGINE_REPLY_TOO_LARGE'
const LOST = new Set(['DISCONNECTED', 'DAEMON_UNREACHABLE', 'NO_PEER_LINK', 'MACHINE_OFFLINE', 'MACHINE_UNAVAILABLE', 'NOT_SIGNED_IN'])
const isLost = (error: unknown): boolean => error instanceof AgentClientError && LOST.has(error.code)
/** A small ask that is not answered in time: its line fell without a word. */
const isDead = (error: unknown): boolean => isLost(error) || error instanceof AgentClientError && error.code === 'TIMEOUT'
/** For how long ago, on a clock that nobody sets. */
const tick = (): number => performance.now()

/** The line that [opening] gives within [ms]; one that opens later is closed. */
async function within(opening: Promise<Daemon>, ms: number): Promise<Daemon> {
  let timer: NodeJS.Timeout | undefined, isLate = false
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => { isLate = true; fail(new AgentClientError('TIMEOUT', 'The line did not open in time.')) }, ms) })
  opening.then((line) => { if (isLate) line.close() }, () => {})
  try { return await Promise.race([opening, late]) } finally { clearTimeout(timer) }
}

export class Computer {
  readonly agents = new Map<string, Followed>()
  isReachable = false
  /** The person's accounts on it, as it last told them. */
  accounts: AccountThere[] = []
  private accountsAt = -Infinity
  private line: Daemon | null = null
  private readonly watches: Array<{ line: Daemon; key: string }> = []
  private isPushed = false
  private isClosed = false
  private isOpening = false
  private looking: Promise<void> | null = null
  private wanted: 'live' | 'whole' | null = null
  private failures = 0
  private readonly guests = new Set<string>()
  /** Of every agent listed, for those they started. */
  private readonly names = new Map<string, string>()
  private readonly timers = new Map<'open' | 'look' | 'settle' | 'gone' | 'work' | 'accounts', NodeJS.Timeout>()
  /** When its whole list was last read (`tick`). */
  private wholeAt = -Infinity
  private questions: Promise<void> | null = null

  constructor(readonly id: string, public name: string, private readonly deps: ComputerDeps) {}

  rename(name: string): void {
    this.name = name
    for (const { agent } of this.agents.values()) agent.machineName = name
  }

  private get isHere(): boolean { return this.id === this.deps.where.machineId }

  /** On the line there is now, for what goes on over several. */
  private readonly ask: Daemon['request'] = async (...request) => {
    if (!this.line) throw new AgentClientError('DISCONNECTED', 'off')
    return this.line.request(...request)
  }

  /** Agents known from before Chief started. */
  resume(known: readonly Resumed[]): void {
    for (const { agent, mark, marksBefore, older } of known) {
      const f = this.begin(agent.id, { ...agent, question: undefined })
      f.mark = mark ?? null
      f.marksBefore = marksBefore ?? []
      f.older = older ?? null
      f.isDated = true
      f.told = { state: agent.state }
      const last = this.deps.kept.last(this.id, agent.id), isAhead = last > agent.last
      // More was written down than state.json had time to say.
      if (isAhead) { agent.last = f.agent.last = last; f.mark = null; this.recount(f) }
      // What a turn went on to say while Chief was down is new, whatever its row says.
      f.readTo = agent.state === 'working' || agent.state === 'asking' || isAhead ? null : agent.at
    }
  }

  /** Opens the line and keeps it. Resolves once every agent there was read, or could not be. */
  async start(): Promise<void> {
    if (this.isClosed || this.line || this.isOpening) return
    this.isOpening = true
    try {
      const asked = new Map<string, Record<string, unknown>>()
      let isStarted = false
      const line = await this.open((agentId, payload) => {
        if (isStarted) this.showQuestions(new Map([[agentId, payload]]))
        else asked.set(agentId, payload)
      })
      if (this.isClosed) { line.close(); return }
      this.line = line
      this.isReachable = true
      this.failures = 0
      this.arm('accounts', Math.max(0, this.accountsAt + this.deps.pace.accounts - tick()))
      await this.look(this.isWholeDue ? 'whole' : 'live')
      isStarted = true
      this.showQuestions(asked)
      await this.settled()
      this.deps.moved(true)
    } catch (error) {
      if (!this.line) this.openAgain(error)
      else this.deps.log(`[chief] listen: a look failed · ${errorKind(error)}`)
    } finally {
      this.isOpening = false
      // It fell while it was being set up, and its time to be opened again went by meanwhile.
      if (!this.line && !this.timers.has('open')) this.arm('open', this.deps.pace.retry)
      this.lookLater()
    }
  }

  private open(asked: (agentId: string, payload: Record<string, unknown>) => void): Promise<Daemon> {
    return within(this.deps.open(this.deps.where, this.id, asked), this.deps.pace.answer)
  }

  private get isWholeDue(): boolean { return tick() - this.wholeAt > WHOLE_MS }

  private openAgain(error: unknown): void {
    this.isReachable = false
    const wait = Math.min(this.deps.pace.most, this.deps.pace.retry * 2 ** this.failures++)
    // Said once: a computer that is off is no news.
    if (this.failures === 1) this.deps.log(`[chief] listen: ${this.isHere ? 'this computer' : 'a computer'} is out of reach · ${errorKind(error)}`)
    this.deps.moved(true)
    if (!this.isHere && this.failures === 1) this.deps.fell()
    this.arm('open', wait)
  }

  /** The account's list has it off: nothing is asked of it until the list has it on again (reader.ts). */
  turnedOff(): void {
    clearTimeout(this.timers.get('open'))
    this.timers.delete('open')
    this.failures = 0
  }

  /** [line] fell; one that was let go already is no news. */
  private lost(error: unknown, line: Daemon): void {
    if (line !== this.line && !this.watches.some((watch) => watch.line === line)) return
    this.dropLines()
    // What is written until the line is back is not heard as it comes.
    for (const f of this.agents.values()) f.heardAt = null
    this.openAgain(error)
  }

  private dropLines(): void {
    for (const { line } of this.watches.splice(0)) if (line !== this.line) line.close()
    this.line?.close()
    this.line = null
    this.isPushed = false
  }

  private arm(what: 'open' | 'look' | 'settle' | 'gone' | 'work' | 'accounts', ms: number): void {
    clearTimeout(this.timers.get(what))
    this.timers.delete(what)
    if (this.isClosed || (what === 'look' && this.isPushed && !this.hasCloud())) return
    const run = { open: () => this.start(), look: () => this.lookAround(), settle: () => this.look('live'), gone: () => this.look('whole'), work: () => this.readAtWork(), accounts: () => this.readAccounts() }[what]
    this.timers.set(what, setTimeout(() => {
      this.timers.delete(what)
      void Promise.resolve(run()).catch(() => {}).finally(() => { if (what === 'look' && this.line) this.lookLater() })
    }, ms))
  }

  /** A cloud agent's changes are pushed to no tool (core/agents/cloud.ts), so the computer it is listed on is looked at,
   *  often while it works. */
  private hasCloud(isAtWork = false): boolean {
    return [...this.agents.values()].some((f) => f.frame?.location === 'cloud' && f.agent.state !== 'stopped' && (!isAtWork || f.agent.state === 'working'))
  }

  private lookLater(): void { this.arm('look', this.isPushed && !this.hasCloud(true) ? this.deps.pace.list : this.deps.pace.look) }

  /** The regular look at a computer that pushes nothing: the small ask, and the list when that says something moved, when
   *  it is due, or when nothing smaller answers there (its Agent Messages are off), as often as the list's size allows. */
  private async lookAround(): Promise<void> {
    const line = this.line
    if (!line) return
    const waited = tick() - this.listedAt, { list } = this.deps.pace
    if (this.isHere || waited >= list) return this.look(!this.isHere && this.isWholeDue ? 'whole' : 'live')
    try {
      if (tick() >= this.glanceFrom ? await this.hasMoved(line) : waited >= this.agents.size * ROW_BYTES / LIST_BYTES_A_SECOND * 1_000) await this.look('live')
    } catch (error) { if (isDead(error)) this.lost(error, line); else throw error }
  }
  private listedAt = -Infinity
  /** When the messages service is asked again, after it could not say: it may be off, or only starting. */
  private glanceFrom = -Infinity

  /** What an agent says in the middle of its turn is pushed to nobody: of those at work whose row moved, the one that was
   *  read longest ago is read, and then the next after a rest. */
  private async readAtWork(): Promise<void> {
    const { look, rest } = this.deps.pace, from = tick()
    this.isReadingAtWork = true
    try {
      // Another computer is looked at anyway.
      if (this.isHere && !this.movedAtWork().length && from - this.listedAt >= look) await this.look('live')
      const [f] = this.movedAtWork()
      if (f) { this.read(f); await this.settled(f) }
    } finally { this.isReadingAtWork = false }
    if (this.isAtWork) this.arm('work', Math.min(rest, Math.max(look / 3, (tick() - from) * REST[this.isHere ? 'here' : 'there'])))
  }
  private isReadingAtWork = false

  private movedAtWork(): Followed[] {
    return [...this.agents.values()].filter((f) => f.agent.state === 'working' && f.frame && string(f.frame.updatedAt) !== f.readTo && !f.isReading && !f.retry)
      .sort((a, b) => (a.readAt ?? 0) - (b.readAt ?? 0))
  }

  private get isAtWork(): boolean { return !!this.line && [...this.agents.values()].some(({ agent }) => agent.state === 'working') }

  /** Each live agent's state as its computer's messages service says it, the busy ones first, against the last time. */
  private async hasMoved(line: Daemon): Promise<boolean> {
    const live = [...this.agents.values()].filter(({ frame, agent }) => frame && frame.location !== 'cloud' && agent.state !== 'stopped')
      .sort((a, b) => Number(b.agent.state === 'working') - Number(a.agent.state === 'working') || b.agent.at.localeCompare(a.agent.at)).slice(0, WHO_MAX)
    if (!live.length) return false
    const reply = await line.request('agent_messages', { action: 'who', agentIds: live.map(({ agent }) => agent.id) }, this.deps.pace.answer)
    if (!Array.isArray(reply.agents)) { this.glanceFrom = tick() + this.deps.pace.most * 10; return true }
    const now = new Map((reply.agents as Array<Record<string, unknown>>).map((row) => [string(row.agentId), `${string(row.state)} ${string(row.summary)}`]))
    let hasMoved = false
    for (const f of live) {
      const state = now.get(f.agent.id) ?? ''
      if (f.glanced !== null && f.glanced !== state) hasMoved = true
      f.glanced = state
    }
    return hasMoved
  }

  private async readAccounts(): Promise<void> {
    const { line } = this
    if (!line) return
    this.accountsAt = tick()
    this.arm('accounts', this.deps.pace.accounts)
    try {
      // One that could not read them tells them next time, and what it said last has its time.
      this.accounts = accountsIn(await line.request('accounts_list', { labels: true }, this.deps.pace.answer), this.deps.now()) ?? this.accounts
    } catch (error) {
      if (isLost(error)) this.lost(error, line)
      else this.deps.log(`[chief] listen: the accounts were not read · ${errorKind(error)}`)
    }
  }

  // ── The list ──────────────────────────────────────────────────────────────────────────────────────

  /** Asks what each agent is doing, and reads those that moved. One look at a time: one asked for meanwhile comes after. */
  look(which: 'live' | 'whole'): Promise<void> {
    if (this.wanted !== 'whole') this.wanted = which
    return this.looking ??= (async () => {
      let line = this.line
      try {
        while (this.wanted && this.line && !this.isClosed) {
          const isWhole = this.wanted === 'whole'
          this.wanted = null
          line = this.line
          await this.lookOnce(line, isWhole)
        }
      } catch (error) {
        if (isDead(error)) this.lost(error, line!)
        else this.deps.log(`[chief] listen: a look failed · ${errorKind(error)}`)
      }
    // Not in there: with the line down it ends before it is kept, and no look would come after it.
    })().finally(() => { this.looking = null })
  }

  /** How many commands agent [id] still runs though its turn is over, as its row says now: the daemon looks 2 s after a turn and
   *  each minute from then on, and pushes that to no tool. Null: not listed, or this computer does not answer. */
  async runs(id: string): Promise<number | null> {
    try {
      const { agents } = await this.ask('agents_list', { includeStopped: true }, this.deps.pace.answer)
      const row = (Array.isArray(agents) ? agents as Array<Frame & { background?: { count?: unknown } }> : []).find((frame) => frame?.id === id)
      return row ? Number(row.background?.count) || 0 : null
    } catch { return null }
  }

  private async lookOnce(line: Daemon, isWhole: boolean): Promise<void> {
    const reply = await line.request('agents_list', { includeStopped: isWhole }, this.deps.pace.answer)
    if (!Array.isArray(reply.agents)) throw new AgentClientError(string(reply.error) || 'NO_LIST', 'no list')
    this.listedAt = tick()
    if (isWhole) this.wholeAt = tick()
    const frames = (reply.agents as Frame[]).filter((frame) => isAgent(frame) && isFileName(frame.id))
    const unsure = await this.findGuests(line, frames), listed = new Set<string>()
    for (const { id, name } of frames) if (name) this.names.set(id, name)
    // The newest first: so are they read.
    for (const frame of frames.sort((a, b) => string(b.updatedAt).localeCompare(string(a.updatedAt)))) {
      if (this.isAnothers(frame)) {
        if (this.agents.delete(frame.id)) this.deps.kept.forget(this.id, frame.id)
        continue
      }
      listed.add(frame.id)
      if (!unsure.has(frame.id)) this.heed(frame)
    }
    for (const f of [...this.agents.values()]) if (!listed.has(f.agent.id)) await this.miss(f, isWhole, line)
    if (this.isHere) await this.watch(line)
    this.awaitLastWords()
    if (this.isAtWork && !this.isReadingAtWork && !this.timers.has('work')) this.arm('work', this.deps.pace.look)
    this.deps.moved()
  }

  /** Nothing is pushed of what is written after a turn's end, so one that is over and has no answer yet is looked at. */
  private awaitLastWords(): void {
    const waiting = [...this.agents.values()].filter((f) => f.awaits > 0 && f.agent.state !== 'working')
    if (!waiting.length || !this.isPushed) return
    this.arm('settle', this.deps.pace.settle * 2 ** (LATE_LOOKS - Math.max(...waiting.map((f) => f.awaits))))
    for (const f of waiting) f.awaits--
  }

  /** Never another account's: a guest of this computer's has agents of its own here, and the list says nothing of it. */
  private isAnothers(frame: Frame): boolean {
    const { claudeHome, codexHome } = frame as { claudeHome?: unknown; codexHome?: unknown }
    const folder = [frame.project?.cwd, frame.project?.root, claudeHome, codexHome].map(string).join('\n')
    return this.guests.has(frame.id) || this.isHere && this.deps.roster.isGuest(frame.id) || GUEST_FOLDER.test(folder)
      || string(frame.project?.cwd).startsWith(this.deps.ownFolder)
  }

  /**
   * Finds the guests among those that are new, and gives the ones nobody can tell of yet, which are looked at again next
   * time: here, one the registry does not name yet; elsewhere, one that computer's messages service left out, or could not
   * say of though it has before. It says nothing at all where Agent Messages are off, as they are at first: there an agent is
   * known by its home and its folder alone, and a guest's has no conversation that its computer could read.
   */
  private async findGuests(line: Daemon, frames: readonly Frame[]): Promise<Set<string>> {
    const unknown = frames.filter((frame) => frame.sessionId && frame.status !== 'stopped' && frame.location !== 'cloud' && !this.agents.has(frame.id) && !this.guests.has(frame.id)).map((frame) => frame.id)
    if (this.isHere) return new Set(unknown.filter((id) => !this.deps.roster.knows(id)))
    const unsure = new Set<string>()
    for (let i = 0; i < unknown.length; i += WHO_MAX) {
      const ids = unknown.slice(i, i + WHO_MAX), reply = await line.request('agent_messages', { action: 'who', agentIds: ids }, this.deps.pace.answer)
      const rows = Array.isArray(reply.agents) ? reply.agents as Array<Record<string, unknown>> : null
      if (rows) this.saysWho = true
      for (const row of rows ?? []) if (row.guest === true) this.guests.add(string(row.agentId))
      if (this.saysWho) for (const id of ids) if (!rows?.some((row) => row.agentId === id)) unsure.add(id)
    }
    return unsure
  }
  private saysWho = false

  private begin(id: string, agent?: ChiefAgent): Followed {
    const f: Followed = {
      agent: agent ?? { id, machine: this.id, machineName: this.name, name: '', engine: '', folder: '', state: 'idle', last: this.deps.kept.last(this.id, id), answered: 0, person: 0, personAt: '', at: '' },
      frame: null, readTo: null, mark: null, marksBefore: [], older: null, day: null, isReadingOlder: false, hasCalled: false, handedTo: null, isDue: false, isReading: false, failures: 0, readAt: null, heardAt: null, onScreen: null, inHistory: null, waits: null, inspectedAt: -Infinity, glanced: null, written: null, awaits: 0, isDated: false, told: {}, missingSince: null, retry: null,
    }
    this.agents.set(id, f)
    return f
  }

  /** What a row says of its agent now. */
  private heed(frame: Frame): void {
    const isStopped = frame.status === 'stopped', updatedAt = string(frame.updatedAt)
    let f = this.agents.get(frame.id)
    if (!f) {
      // It has said nothing yet; a guest's agent never does, as its conversation is in the guest's own home.
      if (frame.location !== 'cloud' && !frame.sessionId) return
      if (isStopped && !(this.deps.now() - Date.parse(updatedAt) < DAY_MS)) return
      f = this.begin(frame.id)
    }
    const { agent } = f, was = agent.state
    f.frame = frame
    f.missingSince = null
    agent.name = frame.name || frame.id.slice(0, 8)
    agent.engine = isCloudAgent(frame.engine) ? CLOUD_AGENTS[frame.engine].name : engineName(frame.engine ?? '')
    agent.folder = (frame.project?.worktree && frame.project.root ? frame.project.root : frame.project?.cwd) ?? ''
    const conversation = frame.location === 'cloud' ? frame.id : frame.sessionId
    if (conversation) agent.conversation = conversation
    else delete agent.conversation
    const starter = this.starterOf(frame)
    if (starter) agent.startedBy = starter
    if (isStopped) f.onScreen = f.inHistory = f.waits = null
    // Its turn is open and has said nothing for a while: at work on a long call, or waiting on the person.
    if (!this.isHere && !isStopped && frame.location !== 'cloud') {
      if (frame.activity?.state === 'working') f.onScreen = f.waits = null
      else if (frame.activity?.state === 'unknown' || f.onScreen) void this.inspect(f, frame)
    }
    this.setState(f)
    const hasMoved = updatedAt !== f.readTo
    if (agent.state === 'working') agent.at = updatedAt
    // One that could not be read has its own time to be tried again.
    if (!f.retry && (f.isDue || hasMoved && (f.readTo === null || agent.state !== 'working' || was !== agent.state))) this.read(f)
    else {
      if (!hasMoved && f.readAt !== null) f.readAt = this.deps.now()
      // A read that is under way tells it with the words it finds.
      if (!f.isReading) this.tell(f, [])
      // What a restart cut short goes on.
      if (f.older) this.readBack(f)
    }
  }

  private setState(f: Followed): void {
    if (!f.frame) return
    const question = f.onScreen ?? f.inHistory, state = stateIn(f.frame)
    f.agent.state = question && state !== 'stopped' ? 'asking' : state
    if (question && state !== 'stopped') f.agent.question = { id: question.id, text: question.asked.words, options: question.asked.options, ...(question.asked === LEAVE_ASKED && { isLeave: true as const }) }
    else delete f.agent.question
  }

  private starterOf(frame: Frame): string | undefined {
    const parent = frame.parentAgentId ? this.names.get(frame.parentAgentId) : undefined
    if (parent) return parent
    return frame.startedBy === 'agent' || frame.parentAgentId ? this.deps.starterOf(this.id, frame.id) ?? 'another agent' : undefined
  }

  /** An agent the list left out: stopped, which only the whole list says. One in neither may be starting again, or held
   *  since its computer was: it is deleted when its computer no longer knows its conversation either. */
  private async miss(f: Followed, isWhole: boolean, line: Daemon): Promise<void> {
    const { agent } = f
    if (!isWhole) { if (agent.state !== 'stopped') this.wanted = 'whole'; return }
    const now = tick()
    f.missingSince ??= now
    f.onScreen = f.inHistory = f.waits = null
    f.frame = null
    agent.state = 'stopped'
    delete agent.question
    this.tell(f, [])
    if (now - f.missingSince < this.deps.pace.gone || !(await this.isDeleted(f, line))) { this.arm('gone', this.deps.pace.gone); return }
    this.agents.delete(agent.id)
    if (f.retry) clearTimeout(f.retry)
    this.deps.kept.forget(this.id, agent.id)
    this.deps.changed({ agent: { ...agent, state: 'gone' }, messages: [], ended: false })
  }

  private async isDeleted({ agent, mark }: Followed, line: Daemon): Promise<boolean> {
    for (const id of [agent.id, mark?.session]) {
      if (id && (await line.request('session_get', { sessionId: id, limit: 1 }, this.deps.pace.answer)).error !== 'NOT_FOUND') return false
    }
    return true
  }

  // ── What is pushed ────────────────────────────────────────────────────────────────────────────────

  /** Follows every live agent here by what the daemon pushes: 128 a line, the first of them on the line itself. */
  private async watch(line: Daemon): Promise<void> {
    if (!line.watch) return
    const ids = [...this.agents.values()].filter((f) => f.frame && f.frame.location !== 'cloud' && f.agent.state !== 'stopped').map((f) => f.agent.id)
    const groups = Array.from({ length: Math.max(1, Math.ceil(ids.length / TOOL_WATCH_MAX_AGENTS)) }, (_, i) => ids.slice(i * TOOL_WATCH_MAX_AGENTS, (i + 1) * TOOL_WATCH_MAX_AGENTS))
    for (const { line: extra } of this.watches.splice(groups.length)) extra.close()
    let isPushed = true
    for (const [i, group] of groups.entries()) {
      const key = group.join(' ')
      if (this.watches[i]?.key === key) continue
      const own = i === 0 ? line : this.watches[i]?.line ?? await this.open(() => {})
      // Of turns alone: a question is looked for on a screen for a window or a dial, and told here too then.
      const isWatched = await own.watch!(group, (agentId, event) => this.heard(agentId, event.type), (error) => this.lost(error, own), { turnsOnly: true })
      if (isWatched) this.watches[i] = { line: own, key }
      else { isPushed = false; if (own !== line) own.close(); break }
    }
    if (isPushed !== this.isPushed) {
      this.isPushed = isPushed
      this.lookLater()
    }
  }

  private heard(agentId: string, type: string): void {
    const f = this.agents.get(agentId)
    if (!f || this.isClosed) return
    f.isDue = true
    f.heardAt ??= this.deps.now()
    f.awaits = LATE_LOOKS
    if (f.retry) { clearTimeout(f.retry); f.retry = null }
    if (type === 'commander_question') void this.askQuestions()
    if (type === 'commander_question_close') f.onScreen = null
    this.soon()
  }

  /** A look soon, and one once it is quiet. */
  soon(): void {
    if (!this.line) return
    this.arm('settle', this.deps.pace.settle)
    this.pending ??= setTimeout(() => { this.pending = null; void this.look('live') }, this.deps.pace.soon)
  }
  private pending: NodeJS.Timeout | null = null

  /** The words of the questions open here: a daemon says them as a line opens, and never after (agentClient/daemon.ts). */
  private askQuestions(): Promise<void> {
    return this.questions ??= (async () => {
      const asked = new Map<string, Record<string, unknown>>()
      try {
        const line = await this.open((agentId, payload) => asked.set(agentId, payload))
        try { await line.request('agents_watch', { agentIds: [] }) } finally { line.close() }
        this.showQuestions(asked)
      } catch (error) { this.deps.log(`[chief] listen: a question was not read · ${errorKind(error)}`) }
    })().finally(() => { this.questions = null })
  }

  /** Whether [f] waits on the person, on a computer that tells of its questions only as the line opens: it reads its own
   *  screen, for an agent whose turn is open and quiet, or whose question may have been answered. */
  private async inspect(f: Followed, frame: Frame): Promise<void> {
    const { line } = this, now = tick()
    if (!line || now - f.inspectedAt < Math.min(INSPECT_MS, this.deps.pace.list / 3)) return
    f.inspectedAt = now
    try {
      const reply = await line.request('agent_close', { agentId: frame.id, sessionId: frame.sessionId ?? '', createdAt: frame.createdAt ?? '', mode: 'inspect' }, this.deps.pace.answer)
      const waits = reply.activity === 'needs_input' ? { dialog: isPersonDialog(reply.dialog) ? DIALOG_LINES[reply.dialog] : '' } : null
      if (!waits) {
        if (!f.waits && !f.onScreen) return
        f.waits = f.onScreen = null
      } else {
        if (f.waits || f.onScreen) return
        f.waits = waits
      }
      this.setState(f)
      this.read(f)
    } catch (error) {
      if (isLost(error)) this.lost(error, line)
      else this.deps.log(`[chief] listen: a screen was not read · ${errorKind(error)}`)
    }
  }

  private showQuestions(payloads: ReadonlyMap<string, Record<string, unknown>>): void {
    for (const [agentId, payload] of payloads) {
      const f = this.agents.get(agentId), id = string(payload.requestId)
      if (!f || !id || f.onScreen?.id === id) continue
      // Leave to run a command is answered on that computer: its command is neither kept nor said.
      const asked = payload.permission ? LEAVE_ASKED : questionIn(payload) ?? questionIn({ question: string(payload.line) })
      if (!asked) continue
      f.onScreen = { id, asked }
      f.isDue = true
      this.setState(f)
      this.read(f)
    }
  }

  // ── What an agent said ────────────────────────────────────────────────────────────────────────────

  /** Each of [agents] that is due was read, or could not be; every live one when none is named. */
  private async settled(...agents: Followed[]): Promise<void> {
    const isBusy = (f: Followed): boolean => f.isReading && f.agent.state !== 'stopped'
    while ((agents.length ? agents : [...this.agents.values()]).some(isBusy) && this.line) await new Promise<void>((done) => { this.idle.push(done) })
  }

  /** Which read goes first: what is new, then when the person last wrote, then the day behind the first turn; this
   *  computer's before another's, a live agent's before a stopped one's, the newest first. */
  private rank(f: Followed, what: 'new' | 'date' | 'older'): number {
    return { new: 2e14, date: 1e14, older: 0 }[what] + (this.isHere ? 5e13 : 0) + (f.agent.state === 'stopped' ? 0 : 2e13) + (Date.parse(string(f.frame?.updatedAt)) || 0)
  }
  private readonly idle: Array<() => void> = []

  private read(f: Followed): void {
    f.isDue = true
    if (f.isReading) return
    f.isReading = true
    void (async () => {
      let { line } = this
      try {
        while (f.isDue && f.frame && this.line && !this.isClosed) {
          f.isDue = false
          line = this.line
          await this.deps.reads.run(this.rank(f, 'new'), () => this.readOnce(f, line!))
          f.failures = 0
          if (!f.isDated) await this.deps.reads.run(this.rank(f, 'date'), () => this.date(f, line!))
        }
        if (f.older) this.readBack(f)
      } catch (error) {
        f.isDue = true
        if (isLost(error)) this.lost(error, line!)
        else {
          const wait = Math.min(this.deps.pace.most, this.deps.pace.retry * 2 ** f.failures++)
          if (f.failures === 1) this.deps.log(`[chief] listen: a conversation was not read · ${errorKind(error)}`)
          // After that it is read when it is next heard of, or its row next moves.
          if (f.failures > TRIES) { f.isDue = false; f.readTo = string(f.frame?.updatedAt) }
          else f.retry = setTimeout(() => { f.retry = null; if (this.agents.get(f.agent.id) === f && this.line) this.read(f) }, wait)
        }
      } finally {
        f.isReading = false
        for (const done of this.idle.splice(0)) done()
      }
    })()
  }

  private readBack(f: Followed): void {
    const { line } = this
    if (f.isReadingOlder || !line) return
    f.isReadingOlder = true
    this.deps.reads.run(this.rank(f, 'older'), () => this.readOlder(f)).catch((error: unknown) => {
      if (isLost(error)) this.lost(error, line)
      else this.deps.log(`[chief] listen: the day before was not read · ${errorKind(error)}`)
    }).finally(() => { f.isReadingOlder = false })
  }

  private async readOnce(f: Followed, line: Daemon): Promise<void> {
    const frame = f.frame
    if (!frame) return
    // Between two conversations: nothing to read yet.
    if (frame.location !== 'cloud' && !frame.sessionId) { f.readTo = string(frame.updatedAt); this.tell(f, []); return }
    const { heardAt } = f, startedAt = this.deps.now()
    f.heardAt = null
    const past = frame.location === 'cloud' ? await this.cloudPast(f, frame, line) : await this.past(f, frame, line)
    const { said, standing, mark } = past
    await this.settleAuthors(f, said, past.dates)
    if (this.isClosed || this.agents.get(f.agent.id) !== f) return
    f.inHistory = standing?.asked ? { id: standing.id, asked: standing.asked } : null
    if (f.waits && !f.inHistory) {
      const words = f.waits.dialog || (standing ? LEAVE : 'It waits on you.')
      f.onScreen = { id: `screen:${standing?.id ?? words}`, asked: !f.waits.dialog && standing ? LEAVE_ASKED : { words, options: [], text: words } }
    }
    const { agent } = f, timed = this.timed(f, frame, past, heardAt), first = Date.parse(timed[0]?.at ?? '') || startedAt
    await this.settleAnswers(f, said, timed, startedAt - (f.readAt ?? 0) < NEAR_MS ? ANSWERED_MS : ANSWERED_LATE_MS)
    if (past.isFirst && f.older) f.older.until = first
    f.hasCalled ||= said.some(({ from }) => from === 'tool')
    f.handedTo ??= past.isFirst ? first : Date.parse(this.deps.kept.read(this.id, agent.id, { limit: 1 })[0]?.at ?? '') || first
    // None comes after its last call; and while it works, one that came a moment ago is soon enough with the next.
    const handed = f.hasCalled ? await this.handed(f, f.handedTo, agent.state === 'working' ? startedAt - this.deps.pace.list * 4 : Math.min(startedAt, (Date.parse(string(frame.updatedAt)) || startedAt) + HANDED_LATE_MS)) : null
    if (this.isClosed || this.agents.get(agent.id) !== f) return
    const lines: Array<Omit<KeptLine, 'n'>> = inPlace(timed, handed?.lines ?? [])
    if (handed) { f.handedTo = handed.until; f.hasCalled = agent.state === 'working' }
    lines.push(...this.asides(f, frame, lines))
    const messages = lines.length ? this.deps.kept.append(this.id, agent.id, lines, agent.last + (past.isFirst && f.older ? NUMBERS_BEFORE : 0)) : []
    for (const line of messages) {
      agent.last = line.n
      if (line.from === 'person' || line.from === 'other' && !line.program) agent.answered = line.n
      if (line.from === 'person') { agent.person = line.n; agent.personAt = line.at; f.isDated = true }
    }
    if (agent.state !== 'working' && (messages.at(-1)?.from === 'agent' || messages.at(-1)?.from === 'harness')) f.awaits = 0
    if (f.mark && f.mark.session !== mark.session) f.marksBefore = [f.mark, ...f.marksBefore].filter(({ session }) => session !== mark.session).slice(0, MARKS_MAX)
    f.mark = mark
    f.readAt = startedAt
    f.readTo = string(frame.updatedAt)
    agent.at = f.readTo
    this.setState(f)
    // It stopped at a limit, or for a reason that no history has (Codex's): the person will ask how much is left.
    if (agent.state === 'failed' || messages.some(({ from, text }) => from === 'harness' && quotaStop(text, startedAt))) this.arm('accounts', this.deps.pace.settle)
    this.tell(f, messages.map(shared))
  }

  /**
   * What its conversation holds past what is kept, oldest first, a page at a time back from its end. The first time it is
   * the turn it is in alone, so every agent is known in seconds; the day before that comes after (`readOlder`).
   */
  private async past(f: Followed, frame: Frame, line: Daemon): Promise<Past> {
    const session = string(frame.sessionId), now = this.deps.now()
    const kept = this.deps.kept.tail(this.id, f.agent.id, CONTEXT + 4), lastAt = Date.parse(kept.at(-1)?.at ?? '') || 0, turns = new Turns(line, session)
    // Both are asked at once where both are needed: a first read, over the relay.
    if (!kept.length) turns.at(0).catch(() => {})
    const isAnother = !!f.mark && f.mark.session !== session, place = isAnother ? f.marksBefore.find((mark) => mark.session === session) ?? null : f.mark
    // It went on in the one it left after that was last read (`/clear`), and may have had others since.
    const left = isAnother && kept.length ? await this.sinceIn(f, session, kept, lastAt) : null
    let isPlaceKnown = !!place, limit = 1, before: string | undefined
    let said: Said[] = [], standing: Standing | undefined, mark: Mark = { session, cursor: '', taken: 0 }, lastTurn = 0
    /** An update is told once, wherever its place is found. */
    const toldUpdates = new Set(kept.filter(({ update }) => update).map(({ text }) => text))
    /** When its prompts came, by their place from the end. */
    const dated = new Map<number, number>()
    const withLeft = (fresh: Said[], dates: Map<number, number>): Past => ({
      said: left ? [...left.said, ...fresh] : fresh, dates: left ? new Map([...left.dates, ...[...dates].map(([i, at]) => [i + left.said.length, at] as const)]) : dates, standing, mark,
    })
    /** Those from [at] on. When the last of them came its row says, so one alone needs no more. */
    const from = async (at: number): Promise<Past> => {
      const fresh = said.slice(at).filter(({ update, text }) => !update || !toldUpdates.has(text))
      return withLeft(fresh, now - (f.readAt ?? lastAt) < NEAR_MS || fresh.length < 2 ? new Map() : await turns.datesOf(fresh, lastAt))
    }
    for (let pages = 1; ; pages++) {
      const page = await line.request('session_get', { sessionId: session, limit, ...(before ? { before } : {}) }, this.deps.pace.answer)
      if (page.error === TOO_LARGE) {
        // Its turns one at a time. One turn too large by itself is told by the index; and nothing before it is matched,
        // so what came after it is new.
        if (limit > 1) { limit = 1; pages--; continue }
        if (pages > 1) return from(0)
        const last = Date.parse(this.deps.kept.read(this.id, f.agent.id, { limit: 1 })[0]?.at ?? '')
        return this.fromIndex(turns, last || now - DAY_MS, f.agent.state === 'working', session)
      }
      if (typeof page.error === 'string') throw new AgentClientError(page.error, 'not read')
      const part = saidIn(Array.isArray(page.events) ? page.events as HistoryEvent[] : [], now, hasUpdates(frame))
      // An engine that keeps its conversation in a database may still be writing the last words.
      if (pages === 1 && f.agent.state === 'working' && keepsStore(string(frame.engine)) && part.said.at(-1)?.from === 'agent') part.said.pop()
      const cursor = string(page.oldestCursor), isWhole = page.hasMore !== true || !cursor
      if (pages === 1) { standing = part.standing; mark = { session, cursor, taken: signs(part.said).length }; lastTurn = part.said.length }
      said = [...part.said, ...said]
      if (!kept.length) {
        const isOld = now - Date.parse(string(frame.updatedAt)) > DAY_MS, hasOlder = !isOld && (!isWhole || (await this.conversations(f.agent.id, now - DAY_MS, session)).length > 0)
        f.older = hasOlder ? { session, before: isWhole ? '' : cursor, until: now, after: f.agent.last } : null
        return { ...await from(0), isFirst: true }
      }
      if (place?.cursor === cursor) {
        if (isAnother || holds(place, part.said, kept)) return from(afterSigns(part.said, place.taken))
        isPlaceKnown = false
      }
      // By its words only where its place is not known, or not there any more: a crash, a history written anew.
      if (isPlaceKnown && !isWhole && pages < TURNS_BACK) { before = cursor; continue }
      const at = newAfter(kept, said, isWhole)
      if (at !== null) return from(at)
      // Another conversation than the one that is kept: what of it came after that, its last turn at least where it was never
      // read before.
      for (const [i, when] of await turns.datesOf(part.said, lastAt)) dated.set(said.length - i, when)
      if (isWhole || pages >= PAGES_MAX || !(await turns.hasMore(lastAt))) {
        const start = said.length - Math.max(0, ...dated.keys(), isAnother && place ? 0 : lastTurn)
        return withLeft(said.slice(start), new Map([...dated].map(([back, when]) => [said.length - back - start, when])))
      }
      limit = WIDE_PAGE
      before = cursor
    }
  }

  /** The last day of an agent that was read for the first time, up to the turn it was in then: written before that, and
   *  told as what it is, no news. A line that falls in it goes on, once it is back, where it was. */
  private async readOlder(f: Followed): Promise<void> {
    if (!f.older) return
    const { session, before, until, after } = f.older, { id } = f.agent, dayAgo = this.deps.now() - DAY_MS
    const day = f.day ??= { said: [], dates: new Map(), cursor: before, limit: WIDE_PAGE, pages: 0, blind: 0, turns: new Turns({ request: this.ask }, session) }
    const { turns } = day
    turns.reach(dayAgo).catch(() => {})
    await turns.startBefore(until)
    let isBegun = !day.cursor
    while (!isBegun && day.pages < PAGES_MAX && day.blind < BLIND_PAGES) {
      const page = await this.ask('session_get', { sessionId: session, limit: day.limit, before: day.cursor }, this.deps.pace.answer)
      if (page.error === TOO_LARGE && day.limit > 1) { day.limit = 1; continue }
      if (page.error === TOO_LARGE || page.staleCursor) break
      if (typeof page.error === 'string') throw new AgentClientError(page.error, 'not read')
      const part = saidIn(Array.isArray(page.events) ? page.events as HistoryEvent[] : [], this.deps.now(), hasUpdates(f.frame)).said, found = await turns.datesOf(part, dayAgo)
      day.dates = new Map([...found, ...[...day.dates].map(([i, at]) => [i + part.length, at] as const)])
      day.said = [...part, ...day.said]
      day.cursor = string(page.oldestCursor)
      day.limit = WIDE_PAGE
      day.pages++
      day.blind = found.size ? 0 : day.blind + 1
      isBegun = page.hasMore !== true || !day.cursor
      if (!isBegun && !(await turns.hasMore(dayAgo))) break
    }
    const start = Math.min(...day.dates.keys(), day.said.length), rows: Turn[] = []
    // The conversations it had that day before this one.
    const others = isBegun ? await this.conversations(id, dayAgo, session) : []
    for (const other of others) rows.push(...await new Turns({ request: this.ask }, other).since(dayAgo))
    const earlier = inRows(rows), said = [...earlier.said, ...day.said.slice(start)], dates = new Map([...earlier.dates, ...[...day.dates].map(([i, at]) => [i - start + earlier.said.length, at] as const)])
    const byThemselves = await this.settleAuthors(f, said, dates), times = spread(said, dates, { before: until })
    const timed = said.map((one, i) => lineOf(one, times[i]))
    const lines = inPlace(timed, (await this.handed(f, times[0] ?? until, until)).lines.filter(({ at }) => at < iso(until)))
    if (this.isClosed || this.agents.get(id) !== f) return
    // What came first may be a schedule's, which only what was before it tells.
    this.takeBack(f, (line) => this.isScheduled(line, said) || byThemselves.has(beginningOf(line.text)))
    const older = this.deps.kept.prepend(this.id, id, lines, after)
    // Only now: Windows lets no file be written anew while another program has it open, and then the next look tries again.
    f.older = f.day = null
    f.marksBefore.push(...others.map((other) => ({ session: other, cursor: '(index)', taken: 0 })))
    this.recount(f)
    if (older.length) this.deps.changed({ agent: structuredClone(f.agent), messages: older.map(shared), ended: false, older: true })
    this.deps.moved()
    if (!f.isDated) await this.date(f, { request: this.ask })
  }

  /** What [f] had and said after what is [kept], before [session]: the rest of the conversation it left, then each it had
   *  since. Its computer answers for none of them any more, and its search index still does. */
  private async sinceIn(f: Followed, session: string, kept: readonly KeptLine[], lastAt: number): Promise<Pick<Past, 'said' | 'dates'>> {
    const left = f.mark!.session, rows = await new Turns({ request: this.ask }, left).after(kept, lastAt)
    this.worked = null
    for (const other of await this.conversations(f.agent.id, lastAt, session, left, ...f.marksBefore.map((mark) => mark.session))) rows.push(...await new Turns({ request: this.ask }, other).since(lastAt))
    return inRows(rows)
  }

  /** The conversations agent [id] had from [since] on but for [others], the one that ended first first. */
  private async conversations(id: string, since: number, ...others: string[]): Promise<string[]> {
    if (!this.worked || this.worked.since > since || tick() - this.worked.at > WORKED_MS) {
      const asked = this.ask('session_search', { query: '', limit: 100, from: Math.floor(since), to: Math.ceil(this.deps.now() + DAY_MS) }, this.deps.pace.answer)
      this.worked = { since, at: tick(), hits: asked.then((reply) => (Array.isArray(reply.hits) ? reply.hits as Array<Record<string, unknown>> : [])) }
      asked.catch(() => { this.worked = null })
    }
    return (await this.worked.hits).filter(({ agentId, sessionId, at }) => agentId === id && !others.includes(string(sessionId)) && Number(at) > since).sort((a, b) => Number(a.at) - Number(b.at)).map(({ sessionId }) => string(sessionId))
  }
  /** What its search index said last of the conversations that were worked on, and by which agent. */
  private worked: { since: number; at: number; hits: Promise<Array<Record<string, unknown>>> } | null = null

  /** The newest message from the person, and to it, as its file has them. */
  private recount(f: Followed): void {
    const { agent } = f, { kept } = this.deps
    agent.answered = kept.find(this.id, agent.id, (line) => line.from === 'person' || line.from === 'other' && !line.program)?.n ?? 0
    const person = kept.find(this.id, agent.id, (line) => line.from === 'person')
    agent.person = person?.n ?? 0
    if (person) { agent.personAt = person.at; f.isDated = true }
  }

  /** Of what is kept as the person's, all that [isIts] holds for is a program's. */
  private takeBack(f: Followed, isIts: (line: KeptLine) => boolean): void {
    const { agent } = f, { kept } = this.deps, was = agent.personAt, isTaken = (line: KeptLine): boolean => line.from === 'person' && isIts(line)
    if (!kept.find(this.id, agent.id, isTaken)) return
    kept.amend(this.id, agent.id, (line) => (isTaken(line) ? { ...line, from: 'other', program: true } : line))
    this.recount(f)
    // They may have written to it before all that is kept.
    if (!agent.person) { agent.personAt = ''; f.isDated = false }
    this.deps.tookBack(was)
  }

  /** What came by itself in the last days, and a Chief of before kept as the person's. Once every computer's agents are known. */
  settleKept(): void {
    const since = iso(this.deps.now() - LOOKED_BACK_MS)
    for (const f of this.agents.values()) {
      if (f.agent.personAt < since) continue
      const again = new Map<string, KeptLine[]>()
      for (const line of this.deps.kept.findAll(this.id, f.agent.id, isPrompt, '', Infinity, since)) {
        const beginning = beginningOf(line.text)
        if (beginning) again.set(beginning, [...again.get(beginning) ?? [], line])
      }
      const known = new Set([...again].flatMap(([beginning, lines]) => (cameByThemselves(lines[0].text, lines) ? [beginning] : [])))
      if (!known.size) continue
      try { this.takeBack(f, (line) => known.has(beginningOf(line.text))) } catch (error) { this.deps.log(`[chief] listen: whose words were kept was not put right · ${errorKind(error)}`) }
    }
  }

  /** The turns after [time] as the index has them: the one still written on ([isOpen]) waits until it is not. */
  private async fromIndex(turns: Turns, time: number, isOpen: boolean, session: string): Promise<Past> {
    const found = await turns.since(time)
    return { ...inRows(isOpen ? found.slice(0, -1) : found), mark: { session, cursor: '(index)', taken: 0 } }
  }

  /** A cloud agent's conversation, which its maker's service keeps with its times (cloud/service.ts). */
  private async cloudPast(f: Followed, frame: Frame, line: Daemon): Promise<Past> {
    const session = frame.id, taken = f.mark?.session === session ? f.mark.taken : 0
    const reply = await line.request('cloud_transcript', { agentId: frame.id, after: taken }, this.deps.pace.answer)
    if (typeof reply.error === 'string') throw new AgentClientError(reply.error, 'not read')
    const messages = (Array.isArray(reply.messages) ? reply.messages : []) as Array<{ from?: unknown; text?: unknown; at?: unknown }>
    const said: Said[] = [], dates = new Map<number, number>()
    for (const { from, text, at } of messages) {
      const one = saidIn([from === 'person' ? { type: 'user_message', payload: { content: text } } : { type: 'text_delta', payload: { content: text } }], this.deps.now()).said[0]
      if (!one) continue
      const time = Date.parse(string(at))
      if (Number.isFinite(time)) dates.set(said.length, time)
      said.push(one)
    }
    return { said, dates, mark: { session, cursor: '', taken: typeof reply.total === 'number' ? reply.total : taken + messages.length } }
  }

  /** Each with its time (dates.ts `spread`): after what was read and kept before, a prompt that was heard of when it was,
   *  and the newest when its row last moved. */
  private timed(f: Followed, frame: Frame, { said, dates }: Past, heardAt: number | null): Array<Omit<KeptLine, 'n'>> {
    const now = this.deps.now(), from = Math.max(Date.parse(this.deps.kept.tail(this.id, f.agent.id, 1).at(-1)?.at ?? '') || 0, f.readAt ?? 0)
    if (heardAt !== null && said[0]?.prompt !== undefined && !dates.has(0)) dates.set(0, heardAt)
    const times = spread(said, dates, { ...(from ? { from } : {}), to: Math.min(now, Date.parse(string(frame.updatedAt)) || now), before: now })
    return said.map((one, i) => lineOf(one, Math.min(now, times[i])))
      .filter((line) => line.at >= iso(now - KEPT_DAYS * DAY_MS))
  }

  /**
   * What other agents told [f] after [from], and up to [until] at least, that no prompt brought: given at a tool call by the
   * messages hook, news no one has to act on most of all (messages/model.ts `fyi`), which answers nothing it asked. No
   * history has it; the messages service does, for the last 2,000 messages of all.
   */
  private async handed(f: Followed, from: number, until: number): Promise<{ lines: Array<Omit<KeptLine, 'n'>>; until: number }> {
    const given = await this.givenIn(from, until), { id } = f.agent
    const lines = given.rows.flatMap((row) => {
      const at = givenAt(row, id), kept = at !== null && at > from && at <= given.until ? keptText(`${header(row)}\n${row.text}`) : null
      if (!kept || this.deps.kept.find(this.id, id, (line) => !!line.aside && line.text.startsWith(`[${row.id} `), `[${row.id} `)) return []
      return [{ at: iso(at!), from: 'other' as const, ...kept, ...(row.fyi ? { program: true as const } : {}), aside: true as const }]
    })
    return { lines, until: given.until }
  }

  /** What the messages service knows from [from] to [until] at least. One ask at a time: what one agent needs is most often
   *  enough for the next. */
  private givenIn(from: number, until: number): Promise<Given> {
    return this.given = this.given.catch(() => NONE_GIVEN).then((known) => this.givenSince(from, until, known))
  }

  private async givenSince(from: number, until: number, known: Given): Promise<Given> {
    if (known.from <= from && known.until >= until) return known
    for (let limit = 25; ; limit *= 4) {
      const now = this.deps.now(), rows = await this.messages({ limit }), oldest = Number(rows[0]?.at), isAll = rows.length < limit || limit >= MESSAGES_MAX
      // As new as can be, also where the clock was set back since [until].
      if (isAll || oldest <= from) return { from: isAll ? -Infinity : oldest, until: now, rows: rows.filter((row) => row.keys || givenAt(row) !== null) as unknown as Message[] }
    }
  }
  private given = Promise.resolve(NONE_GIVEN)

  /** What stands on its screen or its row and in no history: a permission it asks, a sign-in only the person can do. */
  private asides(f: Followed, frame: Frame, lines: ReadonlyArray<Omit<KeptLine, 'n'>>): Array<Omit<KeptLine, 'n'>> {
    const held = namedStateOf(frame)
    const aside = f.onScreen && !f.inHistory ? { key: f.onScreen.id, from: 'agent' as const, text: f.onScreen.asked.text }
      : held?.held ? { key: held.sentence, from: 'harness' as const, text: held.sentence } : null
    if (!aside || f.written === aside.key) return []
    f.written = aside.key
    // Written before Chief was started again.
    if (!lines.length && this.deps.kept.read(this.id, f.agent.id, { limit: 1 })[0]?.text === aside.text) return []
    return [{ at: iso(this.deps.now()), from: aside.from, text: aside.text, aside: true }]
  }

  /**
   * A prompt with no mark is the person's, but for those its agent's history and its computer tell: a schedule's, which a
   * call of the agent's own set, one that comes by itself (again.ts; [dates]: when those that are known came), and a
   * program's (`harness reply`, a harness a program owns). What was kept as the person's before it was known is put right.
   * Gives how those begin that come by themselves.
   */
  private async settleAuthors(f: Followed, said: Said[], dates: ReadonlyMap<number, number>): Promise<Set<string>> {
    const notTheirs = (one: Said): void => { one.from = 'other'; one.program = true }
    const { id } = f.agent, byThemselves = new Set<string>()
    if (this.isHere && this.deps.roster.isProgram(id)) { for (const one of said) if (one.from === 'person') notTheirs(one); return byThemselves }
    const again = new Map<string, { text: string; prompt: string; times: number[] }>()
    for (const [i, one] of said.entries()) {
      if (one.from !== 'person' || one.prompt === undefined) continue
      if (this.isScheduled(one, said) || this.isScheduledIn(id, one)) { notTheirs(one); continue }
      const beginning = beginningOf(one.text)
      if (!beginning) continue
      const its = again.get(beginning) ?? { text: one.text, prompt: one.prompt, times: [] }
      its.times.push(dates.get(i) ?? this.deps.now())
      again.set(beginning, its)
    }
    const isLate = new Set<string>()
    for (const [beginning, { text, prompt, times }] of again) {
      const before = this.deps.kept.findAll(this.id, id, (line) => isPrompt(line) && beginningOf(line.text) === beginning, wordOf(beginning), 4)
      // Nothing is kept yet: the index knows of before.
      if (!f.agent.last) times.push(...await new Turns({ request: this.ask }, string(f.frame?.sessionId)).timesOf(prompt, 1))
      if (!cameByThemselves(text, before, times)) continue
      byThemselves.add(beginning)
      if (before.some(({ from }) => from === 'person')) isLate.add(beginning)
    }
    for (const one of said) if (one.from === 'person' && one.prompt !== undefined && byThemselves.has(beginningOf(one.text))) notTheirs(one)
    if (isLate.size) this.takeBack(f, (line) => isLate.has(beginningOf(line.text)))
    if (said.some((one) => one.from === 'person' && one.prompt !== undefined)) {
      const replies = await this.messages({ tabId: 'replied', limit: 50 })
      const words = new Set(replies.filter((row) => isTo(row, id)).map((row) => oneLine(string(row.text))))
      for (const one of said) if (one.from === 'person' && one.prompt !== undefined && words.has(oneLine(one.prompt))) notTheirs(one)
    }
    await this.settleGuests(f, said, dates)
    return byThemselves
  }

  /** What the person seemed to type into an agent that a decision waits on, and that a guest may control, is not theirs where
   *  `notTheirsAt` says so: it is that agent's news, which answers nothing and is learnt from by nobody. */
  private async settleGuests(f: Followed, said: Said[], dates: ReadonlyMap<number, number>): Promise<void> {
    const theirs = [...said.entries()].filter(([, one]) => one.from === 'person' && one.prompt !== undefined)
    if (!theirs.length || !this.deps.matters(f.agent.id)) return
    const notTheirs = await this.notTheirsAt(f.agent.id, theirs.map(([i]) => dates.get(i)))
    for (const [k, [, one]] of theirs.entries()) if (notTheirs[k]) { one.from = 'other'; one.program = true }
  }

  /**
   * Of words typed into [agentId] at [times], those that are not the person's for sure: a guest invited with Can control held
   * control then (Share's history of it, sharing/controlHistory.ts), or control changed hands about then, or it cannot be told:
   * Share does not answer, or the time is unknown. Asked of Share over the agent's own computer's line, which starts Share
   * there if it is off; here, only for an agent Share's own file gives such an invitation.
   */
  private async notTheirsAt(agentId: string, times: ReadonlyArray<number | undefined>): Promise<boolean[]> {
    const theirs = times.map(() => false)
    if (!times.length || (this.isHere && this.deps.roster.controlled(agentId) === false)) return theirs
    const spans = await this.controlSpans(agentId)
    if (spans?.length === 0) return theirs
    if (!spans) this.deps.log('[chief] listen: Share did not say who held control, so what was typed there answers nothing')
    return times.map((at) => !spans || at === undefined || spans.some((span) => at >= span.at - HANDS_CHANGE_MS && at <= (span.until ?? Infinity) + HANDS_CHANGE_MS))
  }

  /** Every time a guest held control of [agentId], an open one with no end: none where that computer has no Share, so
   *  nobody was ever given control there. Null: Share is there and did not say, or its history cannot be read. */
  private async controlSpans(agentId: string): Promise<Array<{ at: number; until: number | null }> | null> {
    try {
      const list = await this.ask('harness_share_list', { agentId }, this.deps.pace.answer)
      if (isNoShare(list)) return []
      if (!Array.isArray(list.shares)) return null
      const held = (list.shares as Array<Record<string, unknown>>).filter((share) => share.hasHistory === true)
      if (held.length > HISTORIES_MAX) return null
      const spans: Array<{ at: number; until: number | null }> = []
      for (const share of held) {
        const reply = await this.ask('harness_share_list', { agentId, history: share.id }, this.deps.pace.answer)
        const history = reply.history as { spans?: unknown } | null | undefined
        if (!history || !Array.isArray(history.spans)) return null
        for (const span of history.spans as Array<Record<string, unknown>>) {
          if (typeof span.at !== 'number') return null
          spans.push({ at: span.at, until: typeof span.until === 'number' ? span.until : null })
        }
      }
      return spans
    } catch {
      // Whatever kept it from answering (a line that fell, a daemon that knows no Share), nobody can tell who typed.
      return null
    }
  }

  /** A question may be answered by another agent's keys (`harness keys`): they were pressed after it was asked, which is the
   *  last thing said before its answer, and by the time that was given, [slack] more or less. */
  private async settleAnswers(f: Followed, said: readonly Said[], lines: Array<Omit<KeptLine, 'n'>>, slack: number): Promise<void> {
    const past = said.length - lines.length
    for (const [i, line] of lines.entries()) {
      if (!said[i + past].answers) continue
      const asked = Date.parse(lines[i - 1]?.at ?? this.deps.kept.tail(this.id, f.agent.id, 1).at(-1)?.at ?? '') || 0, answered = Date.parse(line.at)
      const { rows } = await this.givenIn(asked, Math.min(answered + slack, this.deps.now()))
      if (rows.some((row) => row.keys && isTo(row, f.agent.id) && row.at >= asked - ANSWERED_MS && row.at <= answered + slack)) line.from = 'other'
    }
  }

  private async messages(ask: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const reply = await this.ask('agent_messages', { action: 'history', ...ask }, this.deps.pace.answer)
    return Array.isArray(reply.messages) ? reply.messages as Array<Record<string, unknown>> : []
  }

  /** Whether a call among [others] set [one] to be asked. */
  private isScheduled(one: Pick<Said, 'text'>, others: ReadonlyArray<Pick<Said, 'from' | 'text'>>): boolean {
    const words = oneLine(one.text)
    return others.some((other) => {
      if (other.from !== 'tool') return false
      const at = other.text.indexOf(SCHEDULED), prompt = at < 0 ? '' : other.text.slice(at + SCHEDULED.length)
      return !!prompt && (prompt === words || prompt.length > 1_800 && words.startsWith(prompt.slice(0, 1_800)))
    })
  }

  private isScheduledIn(id: string, one: Pick<Said, 'text'>): boolean {
    return !!this.deps.kept.find(this.id, id, (line) => this.isScheduled(one, [line]), longestIn(oneLine(one.text)))
  }

  /** When the person last wrote to it, further back than what is kept: Live's order is by it (chief.md). */
  private async date(f: Followed, line: Pick<Daemon, 'request'>): Promise<void> {
    const session = string(f.frame?.sessionId)
    if (session) {
      const isKnown = (ask: string): boolean => { const words = oneLine(ask); return !!this.deps.kept.find(this.id, f.agent.id, ({ program, text }) => program === true && oneLine(text) === words, longestIn(words)) }
      const at = await new Turns(line, session).lastFromPerson(TURNS_MAX, isKnown)
      if (at !== null && iso(at) > f.agent.personAt) f.agent.personAt = iso(at)
    }
    f.isDated = true
    this.deps.moved()
  }

  /** What the person answered its agents with in that time, the newest first (past.ts). Null while it is out of reach. */
  async answered({ since, until }: { since: string; until: string }, isWanted: (said: string) => boolean): Promise<PastAnswer[] | null> {
    const { line } = this
    if (!line) return null
    try {
      const reply = await line.request('agents_list', { includeStopped: true }, this.deps.pace.answer), { roster } = this.deps
      const listed = (Array.isArray(reply.agents) ? reply.agents as Frame[] : []).filter((frame) => isAgent(frame) && isFileName(frame.id) && frame.sessionId && frame.location !== 'cloud' && string(frame.updatedAt) >= since)
      // Only of those it is known of whose they are. This is done once: what is left out now is not looked for later.
      const unsure = await this.findGuests(line, listed)
      const frames = listed.filter((frame) => !unsure.has(frame.id) && !this.isAnothers(frame) && !(this.isHere && (!roster.knows(frame.id) || roster.isProgram(frame.id))))
      const replies = new Set((await this.messages({ tabId: 'replied', limit: 50 })).map((row) => oneLine(string(row.text))))
      const time = { since: Date.parse(since), until: Date.parse(until), isWanted, isReply: (words: string) => replies.has(words) }
      const found: PastAnswer[] = []
      for (const { id, sessionId } of frames) {
        const answers = await answersIn(new Turns({ request: this.ask }, string(sessionId)), time)
        // Nothing is learnt from what a guest may have typed.
        const notTheirs = await this.notTheirsAt(id, answers.map(({ at }) => Date.parse(at)))
        for (const [i, one] of answers.entries()) if (!notTheirs[i]) found.push({ agent: id, machine: this.id, ...one })
      }
      return found.sort((a, b) => b.at.localeCompare(a.at))
    } catch (error) {
      if (isDead(error)) return null
      throw error
    }
  }

  /** Reads what [agentId] wrote since, when it is at work: asked for now, not at its turn's end. */
  async refresh(agentId: string): Promise<void> {
    const f = this.agents.get(agentId)
    if (!f || f.agent.state !== 'working' || !this.line) return
    f.isDue = true
    // Its row says when it last moved; over the relay that takes longer than it is worth.
    if (this.isHere) await this.look('live')
    if (f.isDue) this.read(f)
    await this.settled(f)
  }

  private tell(f: Followed, messages: ChiefMessage[]): void {
    const { agent, told } = f, question = agent.question?.id
    const isNews = agent.state !== told.state || question !== told.question
    if (!isNews && !messages.length) return
    const isOver = agent.state !== 'working'
    const ended = isOver && (told.state === 'working' || isNews && (agent.state === 'asking' || agent.state === 'failed') || messages.some(({ from }) => from === 'agent' || from === 'harness'))
    f.told = { state: agent.state, ...(question ? { question } : {}) }
    this.deps.changed({ agent: structuredClone(agent), messages, ended })
  }

  /** What outlives a restart. */
  known(): Resumed[] {
    return [...this.agents.values()].map(({ agent, mark, marksBefore, older }) => ({ agent, ...(mark ? { mark } : {}), ...(marksBefore.length ? { marksBefore } : {}), ...(older ? { older } : {}) }))
  }

  close(): void {
    this.isClosed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    if (this.pending) clearTimeout(this.pending)
    for (const f of this.agents.values()) if (f.retry) clearTimeout(f.retry)
    this.dropLines()
    for (const done of this.idle.splice(0)) done()
  }
}

/** Whether what it tells between two calls is among its thoughts (history.ts). */
const hasUpdates = (frame: Frame | null): boolean => string(frame?.engine) === 'claude'

/** A line that was given to its agent with no sign of who wrote it, or is known as a program's. */
const isPrompt = ({ from, program }: KeptLine): boolean => from === 'person' || program === true
/** Whether [text] is a program's, as [lines] that begin like it are, or by when they came, and more like it at [times]. */
const cameByThemselves = (text: string, lines: readonly KeptLine[], times: readonly number[] = []): boolean =>
  lines.some(({ program }) => program) || comesByItself(text, [...times, ...lines.map(({ at }) => Date.parse(at))])

/** The longest word of [text], to find its line by. */
const longestIn = (text: string): string => text.slice(0, 1_000).split(' ').reduce((a, b) => (b.length > a.length ? b : a), '')

/** What [rows] of the search index hold, each from its own time on. */
function inRows(rows: readonly Turn[]): Pick<Past, 'said' | 'dates'> {
  const said: Said[] = [], dates = new Map<number, number>()
  for (const row of rows) {
    const its = saidInTurn(row)
    if (its.length) dates.set(said.length, row.at)
    said.push(...its)
  }
  return { said, dates }
}

const lineOf = ({ from, text, cut, program, aside, update }: Said, at: number): Omit<KeptLine, 'n'> =>
  ({ at: iso(at), from, text, ...(cut ? { cut } : {}), ...(program ? { program } : {}), ...(aside ? { aside } : {}), ...(update ? { update } : {}) })

/** When a message was given at a tool call, to [agentId] or to anyone; null when it was not. */
function givenAt(row: Record<string, unknown> | Message, agentId?: string): number | null {
  const statuses = (row as { statuses?: unknown }).statuses
  const given = (Array.isArray(statuses) ? statuses as Array<Record<string, unknown>> : []).find((status) => status.via === 'hook' && status.state === 'delivered' && (agentId === undefined || status.agentId === agentId))
  return given ? Number(given.at) : null
}

/** [lines] with [others] each where its time puts it. Both oldest first. */
function inPlace(lines: ReadonlyArray<Omit<KeptLine, 'n'>>, others: ReadonlyArray<Omit<KeptLine, 'n'>>): Array<Omit<KeptLine, 'n'>> {
  const all = [...lines]
  for (const other of others) {
    const at = all.findIndex((line) => line.at > other.at)
    all.splice(at < 0 ? all.length : at, 0, other)
  }
  return all
}

/** Whether a row of a computer's messages went to [agentId]. */
const isTo = ({ to }: { to?: unknown }, agentId: string): boolean => Array.isArray(to) && to.some((one: { agentId?: unknown } | null) => one?.agentId === agentId)
