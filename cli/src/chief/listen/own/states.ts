/**
 * How this computer's agents stand, told as it happens: Harness's daemon pushes each change to the line that watches them
 * (core/toolWatches.ts), and its list is asked for only what no event says. A state is told once the words before it are
 * (own.ts): whoever hears that an agent is done has its last words by then.
 */
import { AgentClientError, type Daemon, type PushedEvent } from '../../../agentClient/daemon.js'
import { backgroundIn, backgroundOf, isAgent, listedStateOf, namedStateOf, stateOf, type Frame } from '../../../agentClient/model.js'
import { TOOL_WATCH_MAX_AGENTS } from '../../../core/toolWatches.js'
import { CLOUD_AGENTS, isCloudAgent } from '../../../lib/cloudAgents.js'
import { errorKind } from '../../../lib/log.js'
import { engineName, header, LIMITS, type Message } from '../../../messages/model.js'
import { rowIn, type AgentRow } from '../../shared/words.js'
import type { ChiefState, Log } from '../../types.js'
import { LEAVE } from '../computer.js'
import { keptText, questionIn } from '../history.js'
import { isFileName } from '../kept.js'
import type { Roster } from '../roster.js'
import type { Added, Own, Stands } from './own.js'

/** One that stopped longer ago than this is not told of when it is first met. */
const DAY_MS = 86_400_000
/** What an agent's row in a list weighs, and how much of lists the daemon is asked for a second. */
const ROW_BYTES = 2_000
const LIST_BYTES_A_SECOND = 20_000
/** How old an answer of the messages service may be that serves a command that ran: of the many of a turn, not each asks.
 *  Its first ask is for so many of the newest, and each further one for four times as many. */
const HANDED_MS = 5_000
const MESSAGES = 25
/** What stands for a question whose words could not be had. */
const WAITS = 'It waits on you.'
/** A guest's own folder on a computer shared with other accounts (lib/guestAccounts.ts `guestHomeRoot`, `guestUserFor`). */
const GUEST_FOLDER = /[\\/](?:HarnessGuests|harness-guests)[\\/]|[\\/]hg_[0-9a-f]{12}(?:[\\/]|$)/

export interface StatesPace {
  /** After an event that needs the list: so a burst asks once. */
  soon: number
  /** After a turn's end, for the commands it left and the last it was told: the daemon looks for both within 2 s
   *  (services/background.ts, messages/mailbox.ts `PUMP_MS`). */
  ended: number
  /** How often the list is asked while an agent has some, as the daemon looks each minute, and tells nobody. */
  left: number
  /** And where nothing is pushed. */
  list: number
  /** The first wait before a line that fell is opened again; each doubles up to `most`. */
  retry: number
  most: number
  /** How long an agent is in no list before it counts as deleted. */
  gone: number
  /** How long the daemon may take to answer, or a line to open. */
  answer: number
  /** How long a state waits for the words before it: a drive that does not answer holds up no more than that. */
  words: number
}
export const STATES_PACE: StatesPace = { soon: 50, ended: 3_000, left: 60_000, list: 30_000, retry: 1_000, most: 60_000, gone: 60_000, answer: 20_000, words: 5_000 }

/** An agent's row is another; or it was deleted, and its words here are gone already. */
export type StatesNews = { row: AgentRow } | { purged: string }

export interface States {
  rows(): AgentRow[]
  /** Resolves once all that the daemon's first list has stand there: before that some lack. */
  met(): Promise<void>
  follow(told: (news: StatesNews) => void): () => void
  /** How many commands an agent still runs though its turn is over, as the daemon says now. Null: it does not say. */
  runs(agent: string): Promise<number | null>
  close(): void
}

export interface StatesOptions {
  /** A line to this computer's daemon. [asked]: each question that is open as it opens, with its words. */
  open(asked: (agent: string, payload: Record<string, unknown>) => void): Promise<Daemon>
  own: Pick<Own, 'follow' | 'standing' | 'stands' | 'add' | 'forget'>
  roster(changed: () => void): Pick<Roster, 'knows' | 'isGuest' | 'close'>
  /** The agent that started this one, by name, as this computer recorded it. */
  starterOf(agent: string): string | undefined
  /** Chief's own folder: a session that works there is Chief's. */
  ownFolder: string
  log: Log
  now(): number
  pace?: StatesPace
}

type Question = NonNullable<AgentRow['question']>
/** A question on a screen. [said]: the words it is kept by, where they could be read. */
interface Screen { id: string; question?: Question; said?: string }

interface Followed {
  id: string
  /** Its row in the last list, with what events have said since. */
  frame: Frame
  /** The last event that said how it stands, and the last that told of its screen, by their number. */
  heardAt: number
  screenAt: number
  /** The question open on its screen; without `question` while its words are asked for. */
  screen?: Screen
  /** Its turn ended and none began since: what its conversation still asks, nobody waits for. */
  isOver: boolean
  metAt: number
  /** When its last turn ended and when it was last asked what others told it; before the first of each, how far back that goes. */
  endedAt: number
  askedAt: number
  /** What others told it is to be asked: since when, and of whom is known what it was after this, by `tick`. */
  toAsk?: { from: number; after: number }
  /** The messages that were given on to its words, of those in the last answer. */
  handed: Set<string>
  /** What is only on its screen, or holds it, and is with its words. */
  aside?: string
  /** Its words may still lack one of these. */
  isUnsaid: boolean
  row?: AgentRow
  isDue: boolean
  isSettling: boolean
  /** Has it be told without the words that are waited for. */
  stopWaiting?: () => void
  /** Until the commands its turn left are asked for. */
  ended?: NodeJS.Timeout
  /** Since when no list has it. */
  missingSince?: number
  /** No list has it, and the daemon knows it all the same: one that waits to be started again. */
  isKnown?: boolean
}

const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const iso = (at: number): string => new Date(at).toISOString()
/** For how long ago, on a clock that nobody sets. */
const tick = (): number => performance.now()
const isCloud = ({ location }: Frame): boolean => location === 'cloud'

function stateIn(frame: Frame): ChiefState {
  const state = listedStateOf(frame)
  if (state === 'stopped' || state === 'offline') return 'stopped'
  if (state === 'failed' || state === 'held') return 'failed'
  if (state === 'needs-input') return 'asking'
  if (state === 'idle') return frame.lastTurn === 'failed' ? 'failed' : 'idle'
  // Unknown is a turn that is open and has said nothing for a while (lib/turnActivity.ts).
  return 'working'
}

/** A question as the daemon tells it. Leave to run a command is answered on that computer: the command goes no further than
 *  this. So is one that nobody can read: it may be that. */
function askedIn(id: string, payload: Record<string, unknown> = {}): Screen {
  if (payload.permission) return { id, question: { id, text: LEAVE, options: [], isLeave: true }, said: LEAVE }
  const asked = questionIn(payload) ?? questionIn({ question: string(payload.line) })
  return asked ? { id, question: { id, text: asked.words, options: asked.options }, said: asked.text } : { id, question: { id, text: WAITS, options: [], isLeave: true } }
}

/** What the messages service gave agents at a call of theirs. [from], by the clock: it is all since then. [asked]: when it was, by `tick`. */
interface Given { from: number; asked: number; rows: Message[] }
/** When [message] was given to [agent] at a call; one that was typed in is in its conversation. */
const givenAt = ({ statuses }: Message & { statuses?: unknown }, agent?: string): number | undefined =>
  (Array.isArray(statuses) ? statuses as Array<Record<string, unknown>> : []).flatMap(({ via, state, agentId, at }) => (via === 'hook' && state === 'delivered' && (agent === undefined || agentId === agent) ? Number(at) || [] : []))[0]

export function openStates({ open, own, roster: openRoster, starterOf, ownFolder, log, now, pace = STATES_PACE }: StatesOptions): States {
  const followed = new Map<string, Followed>(), followers = new Set<(news: StatesNews) => void>(), said = new Set<string>()
  const sayOnce = (line: string): void => { if (!said.has(line)) { said.add(line); log(line) } }
  let line: Daemon | null = null, watches: Array<{ line: Daemon; key: string }> = [], watched = new Set<string>()
  let isPushed: boolean | null = null, isClosed = false, failures = 0, events = 0
  /** Which list is wanted, whether one is asked for now, and when the last was. */
  let wanted: 'live' | 'whole' | null = null, isLooking = false, listedAt = -Infinity
  let isMet = false
  const waiting: Array<() => void> = []
  const timers = new Map<'open' | 'list' | 'later' | 'gone', NodeJS.Timeout>()
  let isAsking = false, isAskedAgain = false, given: Promise<Given> = Promise.resolve({ from: Infinity, asked: -Infinity, rows: [] })

  const arm = (what: 'open' | 'list' | 'later' | 'gone', ms: number, act: () => void): void => {
    clearTimeout(timers.get(what))
    if (!isClosed) timers.set(what, setTimeout(() => { timers.delete(what); act() }, ms))
  }
  const tell = (news: StatesNews): void => {
    for (const told of [...followers]) try { told(news) } catch (error) { log(`[chief] listen: a state was not taken · ${errorKind(error)}`) }
  }

  // ── A row ─────────────────────────────────────────────────────────────────────────────────────────

  const questionOf = ({ id, screen, isOver }: Followed): Question | undefined => {
    const standing = isOver ? undefined : own.standing(id)
    // While leave is asked for, an answer to anything else would go to that.
    if (screen?.question?.isLeave || !standing?.asked) return screen?.question
    return { id: standing.id, text: standing.asked.words, options: standing.asked.options }
  }
  const startedBy = ({ id, frame, row }: Followed): string | undefined => {
    const { parentAgentId } = frame
    if (!parentAgentId && frame.startedBy !== 'agent') return undefined
    // Its name is not in every list.
    return (parentAgentId && followed.get(parentAgentId)?.frame.name) || row?.startedBy || starterOf(id) || 'another agent'
  }
  const rowOf = (one: Followed): AgentRow | null => {
    const { id, frame, row: before } = one, listed = stateIn(frame), question = listed === 'stopped' ? undefined : questionOf(one), starter = startedBy(one)
    const row = rowIn({
      id, state: question ? 'asking' : listed, question, name: frame.name || id.slice(0, 8),
      engine: isCloudAgent(frame.engine) ? CLOUD_AGENTS[frame.engine].name : engineName(frame.engine ?? ''),
      folder: (frame.project?.worktree && frame.project.root ? frame.project.root : frame.project?.cwd) ?? '',
      at: before?.at ?? (frame.updatedAt || iso(now())),
      conversation: isCloud(frame) ? id : frame.sessionId, ...(starter ? { startedBy: starter } : {}), ...backgroundIn(stateOf(frame), backgroundOf(frame)),
    }, now())
    // Since when it stands so.
    if (row && before && (row.state !== before.state || row.question?.id !== before.question?.id)) row.at = iso(now())
    return row
  }
  const show = (one: Followed): void => {
    const row = rowOf(one)
    if (!row || JSON.stringify(row) === JSON.stringify(one.row)) return
    one.row = row
    tell({ row })
  }
  const meet = (): void => {
    if (!isMet || [...followed.values()].some(({ isSettling }) => isSettling)) return
    for (const done of waiting.splice(0)) done()
  }
  const howOf = ({ frame }: Followed): Stands => (!isPushed || isCloud(frame) ? 'untold' : stateIn(frame) === 'working' ? 'work' : 'rest')
  /** Something of it is another: told once the words before that are. */
  const due = (one: Followed): void => {
    one.isDue = true
    if (!one.isSettling) void settle(one)
  }
  const settle = async (one: Followed): Promise<void> => {
    one.isSettling = true
    const late = new Promise<void>((done) => { const timer = setTimeout(done, pace.words); one.stopWaiting = () => { clearTimeout(timer); done() } })
    while (one.isDue) {
      one.isDue = false
      // What came while they were read is told after what its conversation has by then.
      try { await Promise.race([own.stands(one.id, howOf(one)).then(() => (one.isDue ? undefined : addRest(one))), late]) } catch (error) { sayOnce(`[chief] listen: a state was told before its words · ${errorKind(error)}`) }
    }
    one.stopWaiting?.()
    one.isSettling = false
    if (!isClosed && followed.get(one.id) === one) show(one)
    meet()
  }
  const unfollow = own.follow(({ agent, messages, hasCalled }) => {
    const one = followed.get(agent)
    if (!one) return
    if (hasCalled) toAsk(one, one.askedAt, tick() - HANDED_MS)
    // One that settles is shown with what this said.
    if (hasCalled || (one.isUnsaid && messages.length && !one.isSettling)) due(one)
    else if (!one.isSettling) show(one)
  })

  // ── What stands in no conversation ────────────────────────────────────────────────────────────────

  /** Has what others told [one] since [from] asked for, of whoever knew it [after] then. */
  const toAsk = (one: Followed, from: number, after: number): void => {
    one.toAsk = { from: Math.min(from, one.toAsk?.from ?? Infinity), after: Math.max(after, one.toAsk?.after ?? -Infinity) }
  }
  /** One ask at a time: what one agent needs is most often enough for the next. */
  const givenSince = (from: number, after: number): Promise<Given> => given = given.catch((): Given => ({ from: Infinity, asked: -Infinity, rows: [] })).then(async (known) => {
    if (known.from <= from && known.asked > after) return known
    if (!line) throw new AgentClientError('DISCONNECTED', 'The line fell.')
    for (let limit = MESSAGES; ; limit *= 4) {
      const asked = tick(), { messages } = await line.request('agent_messages', { action: 'history', limit }, pace.answer)
      if (!Array.isArray(messages)) throw new AgentClientError('NO_MESSAGES', 'no messages')
      const rows = messages as Message[], oldest = rows.length < limit || limit >= LIMITS.history ? -Infinity : rows[0]!.at
      if (oldest <= from) return { from: oldest, asked, rows: rows.filter((row) => typeof row.text === 'string' && givenAt(row) !== undefined) }
    }
  })
  /** Gives what [one] was told at its calls, and what is on its screen or its row alone, on to its words. */
  const addRest = async (one: Followed): Promise<void> => {
    one.isUnsaid = true
    const { toAsk: wanted } = one
    if (wanted) try {
      const { rows, asked } = await givenSince(wanted.from, wanted.after)
      if (isClosed || followed.get(one.id) !== one) return
      const its = rows.flatMap((row) => { const when = givenAt(row, one.id); return when !== undefined && when > one.metAt - DAY_MS ? [{ row, when }] : [] })
      const lines = its.filter(({ row }) => !one.handed.has(row.id)).sort((a, b) => a.when - b.when).flatMap(({ row, when }): Added[] => {
        const words = keptText(`${header(row)}\n${row.text}`)
        return words ? [{ at: iso(when), from: 'other', ...words, ...(row.fyi ? { program: true } : {}) }] : []
      })
      if (lines.length && !own.add(one.id, lines)) return
      one.handed = new Set(its.map(({ row }) => row.id))
      one.askedAt = now() - (tick() - asked)
      if (one.toAsk === wanted) one.toAsk = undefined
    } catch (error) { if (!isClosed) sayOnce(`[chief] listen: what an agent was told at a call was not read · ${errorKind(error)}`) }
    const { frame, screen } = one, held = namedStateOf(frame)
    // Its words are still to come, or nobody can read them.
    if (screen && !screen.said) return
    const key = screen ? screen.id : held?.held ? held.sentence : undefined
    if (key !== undefined && key !== one.aside) {
      const isLeave = screen?.question?.isLeave
      // One that its conversation has is there already.
      if (!screen || isLeave || !own.standing(one.id)?.asked) if (!own.add(one.id, [{ at: iso(now()), from: screen ? 'agent' : 'harness', text: screen ? screen.said! : key }])) return
    }
    one.aside = key
    one.isUnsaid = one.toAsk !== undefined
  }

  // ── What is pushed ────────────────────────────────────────────────────────────────────────────────

  const heard = (agent: string, { type, payload }: PushedEvent): void => {
    const one = followed.get(agent)
    if (!one || isClosed) return
    const number = ++events, state = string(payload.state), isWorking = type === 'agent_activity' && state === 'working'
    if (type === 'user_message') { one.isOver = false; return }
    if (type === 'agent_activity' || type === 'turn_ended') {
      one.heardAt = number
      // How its last turn went, and what that left, is of the turn before.
      const { lastTurn, background, ...frame } = one.frame, isAnother = isWorking || type === 'turn_ended'
      one.frame = { ...(isAnother ? frame : one.frame), activity: { state: state || 'idle' } }
      if (isAnother) { one.isOver = !isWorking; clearTimeout(one.ended) }
      if (isWorking) { one.screen = undefined; one.screenAt = number }
    }
    if (type === 'turn_ended') {
      // From the turn's start, not from the last ask: the messages service lists by when each was sent, and one may have waited.
      const { endedAt } = one, last = (): void => { ask('live'); toAsk(one, endedAt, tick()) }
      one.endedAt = now()
      last()
      one.ended = setTimeout(() => { last(); due(one) }, pace.ended)
    }
    if (type === 'agent_synced' || type === 'agent_deleted') { ask(type === 'agent_deleted' ? 'whole' : 'live'); return }
    if (type === 'commander_question') {
      one.screenAt = number
      if (one.screen?.id !== payload.requestId) one.screen = { id: string(payload.requestId) }
      askWords()
      return
    }
    if (type === 'commander_question_close') {
      if (one.screen?.id !== payload.requestId) return
      one.screenAt = number
      one.screen = undefined
    }
    due(one)
  }

  /** The words of the questions open now: a daemon says them as a line opens, and never after (agentClient/daemon.ts). */
  const askWords = (): void => {
    if (isAsking) { isAskedAgain = true; return }
    isAsking = true
    void (async () => {
      const from = events, words = new Map<string, Record<string, unknown>>()
      let isRead = false
      try {
        const its = await opening((agent, payload) => { words.set(agent, payload) })
        // What it says as it opens comes before any answer.
        try { await its.request('agents_watch', { agentIds: [] }, pace.answer); isRead = true } finally { its.close() }
      } catch (error) { if (!isClosed) log(`[chief] listen: a question was not read · ${errorKind(error)}`) }
      for (const one of followed.values()) {
        const payload = words.get(one.id), before = JSON.stringify(one.screen)
        // One that was told of since is read next.
        if (isClosed || one.screenAt > from) continue
        if (payload) one.screen = askedIn(string(payload.requestId), payload)
        else if (isRead) one.screen = undefined
        else if (one.screen && !one.screen.question) one.screen = askedIn(one.screen.id)
        if (JSON.stringify(one.screen) !== before) due(one)
      }
    })().finally(() => {
      isAsking = false
      if (isAskedAgain && !isClosed) { isAskedAgain = false; askWords() }
    })
  }

  // ── The list ──────────────────────────────────────────────────────────────────────────────────────

  /** Has the list asked for soon. `whole`: with those that stopped. */
  const ask = (which: 'live' | 'whole'): void => {
    if (wanted !== 'whole') wanted = which
    if (!line || isLooking || timers.has('list')) return
    const { size } = followed
    arm('list', Math.max(pace.soon, listedAt + size * ROW_BYTES / LIST_BYTES_A_SECOND * 1_000 - tick()), () => void look())
  }
  const look = async (isFirst = false): Promise<void> => {
    const its = line
    if (!its) return
    isLooking = true
    try {
      // As a line opens, what happened between the list and the watch is asked for at once.
      do await lookOnce(its); while (isFirst && wanted && line === its)
    } catch (error) { fell(error, its) }
    // Another may be open by now, and has its own.
    if (line !== its) return
    isLooking = false
    if (isFirst) { failures = 0; isMet = true; meet() }
    lookLater()
    if (wanted) ask(wanted)
  }
  const lookOnce = async (its: Daemon): Promise<void> => {
    const from = events, isWhole = wanted === 'whole'
    wanted = null
    listedAt = tick()
    const { agents, error } = await its.request('agents_list', { includeStopped: isWhole }, pace.answer)
    if (!Array.isArray(agents)) throw new AgentClientError(string(error) || 'NO_LIST', 'no list')
    if (line !== its) return
    const listed = new Set<string>()
    for (const frame of (agents as Frame[]).filter((one) => isAgent(one) && isFileName(one.id))) {
      if (isAnothers(frame)) { forget(frame.id); continue }
      listed.add(frame.id)
      take(frame, from)
    }
    for (const one of [...followed.values()]) if (!listed.has(one.id)) await miss(one, isWhole, its)
    for (const one of followed.values()) if (JSON.stringify(rowOf(one)) !== JSON.stringify(one.row)) due(one)
    if (line === its) await watch(its)
  }
  /** What a list that was asked for after the event numbered [from] says of an agent. */
  const take = (frame: Frame, from: number): void => {
    const { id, sessionId, status, updatedAt } = frame, one = followed.get(id)
    if (!one) {
      if (!isCloud(frame)) {
        // It has said nothing yet; a guest's agent never does. And one that the registry does not name yet may be a guest's:
        // that is told as it does.
        if (!sessionId || (status !== 'stopped' && !roster.knows(id))) return
      }
      if (status === 'stopped' && !(now() - Date.parse(string(updatedAt)) < DAY_MS)) return
      // As its conversation is, what it was told is gone back a day for.
      const met = now(), from = met - DAY_MS
      followed.set(id, { id, frame, heardAt: 0, screenAt: 0, isOver: false, metAt: met, endedAt: from, askedAt: from, toAsk: { from, after: tick() - HANDED_MS }, handed: new Set(), isUnsaid: false, isDue: false, isSettling: false })
      return
    }
    one.missingSince = undefined
    one.isKnown = false
    const before = stateIn(one.frame)
    // An event that came after the list was asked for knows better.
    if (one.heardAt <= from) {
      one.frame = frame
      if (frame.activity?.state !== 'idle') one.isOver = false
    } else {
      const { activity, lastTurn, background } = one.frame, { lastTurn: _, background: __, ...rest } = frame
      one.frame = { ...rest, activity, ...(lastTurn === undefined ? {} : { lastTurn }), ...(background === undefined ? {} : { background }) }
    }
    // Its turn ended, and nothing told of that.
    if (before === 'working' && stateIn(one.frame) !== 'working') toAsk(one, one.endedAt, tick())
  }
  /** Never another account's: a guest of this computer's has agents of its own here, and the list says nothing of it. */
  const isAnothers = (frame: Frame): boolean => {
    const { claudeHome, codexHome } = frame as { claudeHome?: unknown; codexHome?: unknown }
    return roster.isGuest(frame.id) || GUEST_FOLDER.test([frame.project?.cwd, frame.project?.root, claudeHome, codexHome].map(string).join('\n'))
      || string(frame.project?.cwd).startsWith(ownFolder)
  }
  /** One that the list left out: stopped, which only the whole list says. In neither it may be starting again, or held since
   *  the daemon was: it is deleted when that no longer knows its conversation either. */
  const miss = async (one: Followed, isWhole: boolean, its: Daemon): Promise<void> => {
    if (!isWhole) { if (stateIn(one.frame) !== 'stopped') wanted = 'whole'; return }
    one.frame = { ...one.frame, status: 'stopped' }
    one.missingSince ??= tick()
    if (tick() - one.missingSince >= pace.gone) {
      one.isKnown = !(await isDeleted(one, its))
      if (!one.isKnown && forget(one.id)) return
    }
    // One that the daemon knows is looked for again when the registry is another.
    if (!one.isKnown) arm('gone', pace.gone, () => ask('whole'))
  }
  const isDeleted = async ({ id, frame }: Followed, its: Daemon): Promise<boolean> => {
    for (const session of [id, frame.sessionId]) if (session && (await its.request('session_get', { sessionId: session, limit: 1 }, pace.answer)).error !== 'NOT_FOUND') return false
    return true
  }
  /** Lets an agent go with its words. False: they could not be taken, and it is kept until they can. */
  const forget = (id: string): boolean => {
    const one = followed.get(id)
    if (!one) return true
    try { own.forget(id) } catch (error) { sayOnce(`[chief] listen: the words of an agent that is gone were not taken · ${errorKind(error)}`); return false }
    clearTimeout(one.ended)
    one.stopWaiting?.()
    followed.delete(id)
    tell({ purged: id })
    return true
  }
  /** What nobody pushes: where nothing is pushed at all, a cloud agent's changes, and the commands that a turn left. */
  const lookLater = (): void => {
    const all = [...followed.values()].filter(({ frame }) => stateIn(frame) !== 'stopped')
    const ms = !isPushed || all.some(({ frame }) => isCloud(frame)) ? pace.list : all.some(({ frame }) => backgroundIn(stateOf(frame), backgroundOf(frame)).background) ? pace.left : 0
    if (ms) arm('later', ms, () => ask('live'))
  }

  // ── The line ──────────────────────────────────────────────────────────────────────────────────────

  /** A line; one that opens too late is closed. */
  const opening = async (asked: Parameters<StatesOptions['open']>[0] = () => {}): Promise<Daemon> => {
    let timer: NodeJS.Timeout | undefined, isLate = false
    const its = open(asked), late = new Promise<never>((_, fail) => { timer = setTimeout(() => { isLate = true; fail(new AgentClientError('TIMEOUT', 'The line did not open in time.')) }, pace.answer) })
    its.then((one) => { if (isLate) one.close() }, () => {})
    try { return await Promise.race([its, late]) } finally { clearTimeout(timer) }
  }
  const start = async (): Promise<void> => {
    try {
      const its = await opening()
      if (isClosed) { its.close(); return }
      line = its
    } catch (error) { fell(error, line); return }
    wanted = 'whole'
    // What came while there was none nobody told.
    for (const one of followed.values()) toAsk(one, one.endedAt, tick())
    await look(true)
  }
  /** [its] fell, or none opened. The rows stay as they were until one does. */
  const fell = (error: unknown, its: Daemon | null): void => {
    if (isClosed || its !== line && !watches.some((watch) => watch.line === its)) return
    closeLines()
    for (const what of ['list', 'later', 'gone'] as const) { clearTimeout(timers.get(what)); timers.delete(what) }
    pushes(null)
    if (!failures) log(`[chief] listen: this computer's agents are out of reach · ${errorKind(error)}`)
    arm('open', Math.min(pace.most, pace.retry * 2 ** failures++), () => void start())
  }
  const closeLines = (): void => {
    const all = new Set([line, ...watches.map((watch) => watch.line)])
    line = null
    watches = []
    watched = new Set()
    for (const one of all) one?.close()
  }
  /** Whether changes are pushed; null while there is no line. */
  const pushes = (is: boolean | null): void => {
    if (is === isPushed) return
    if (is !== null) sayOnce(`[chief] listen: ${is ? 'this computer\'s agents are told of as they change' : `nothing is pushed of this computer's agents · looked at every ${pace.list / 1_000} s`}`)
    isPushed = is
    for (const one of followed.values()) due(one)
  }
  /** Follows every live agent by what the daemon pushes: so many a line, the first of them on the line itself. */
  const watch = async (its: Daemon): Promise<void> => {
    const ids = [...followed.values()].filter(({ frame }) => !isCloud(frame) && stateIn(frame) !== 'stopped').map(({ id }) => id)
    const groups = Array.from({ length: Math.max(1, Math.ceil(ids.length / TOOL_WATCH_MAX_AGENTS)) }, (_, i) => ids.slice(i * TOOL_WATCH_MAX_AGENTS, (i + 1) * TOOL_WATCH_MAX_AGENTS))
    for (const { line: extra } of watches.splice(groups.length)) extra.close()
    for (const [i, group] of groups.entries()) {
      const key = group.join(' ')
      if (watches[i]?.key === key) continue
      const one = i === 0 ? its : watches[i]?.line ?? await opening()
      // Of turns alone: a question is looked for on a screen for a window or a dial, and told here too then.
      let isWatched: boolean | undefined
      try { isWatched = await one.watch?.(group, heard, (error) => fell(error, one), { turnsOnly: true }) } finally { if (one !== its && (!isWatched || line !== its)) one.close() }
      if (line !== its) return
      if (!isWatched) { pushes(false); return }
      watches[i] = { line: one, key }
    }
    const isNew = ids.some((id) => !watched.has(id))
    watched = new Set(ids)
    pushes(true)
    // What befell one between the list and its watch.
    if (isNew) { wanted ??= 'live'; askWords() }
  }

  const roster = openRoster(() => ask([...followed.values()].some(({ missingSince }) => missingSince !== undefined) ? 'whole' : 'live'))
  void start()

  return {
    rows: () => [...followed.values()].flatMap(({ row }) => row ?? []),
    met: () => new Promise((done) => { waiting.push(done); meet() }),
    follow(told) { followers.add(told); return () => { followers.delete(told) } },
    async runs(agent) {
      try {
        const { agents } = await line!.request('agents_list', { includeStopped: false }, pace.answer), frame = (agents as Frame[]).find(({ id }) => id === agent)
        // One that stopped runs none.
        return frame ? backgroundOf(frame)?.count ?? 0 : followed.has(agent) ? 0 : null
      } catch { return null }
    },
    close() {
      isClosed = true
      unfollow()
      roster.close()
      for (const timer of timers.values()) clearTimeout(timer)
      for (const { ended, stopWaiting } of followed.values()) { clearTimeout(ended); stopWaiting?.() }
      closeLines()
      followers.clear()
    },
  }
}
