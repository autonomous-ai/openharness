/**
 * How this computer's agents stand, told as it happens: Harness's daemon pushes each change to the line that watches them
 * (core/toolWatches.ts), and its list is asked for only what no event says. A state is told once the words before it are
 * (own.ts): whoever hears that an agent is done has its last words by then.
 */
import { AgentClientError, type Daemon, type PushedEvent } from '../../../agentClient/daemon.js'
import { backgroundIn, backgroundOf, isAgent, listedStateOf, namedStateOf, stateOf, type Frame } from '../../../agentClient/model.js'
import { TOOL_WATCH_MAX_AGENTS } from '../../../core/toolWatches.js'
import type { QuestionView } from '../../../engines/facets/screen.js'
import { approves } from '../../../engines/kit/questionPane.js'
import { quotaStop } from '../../../cable/quotaStop.js'
import { CLOUD_AGENTS, isCloudAgent } from '../../../lib/cloudAgents.js'
import { errorKind } from '../../../lib/log.js'
import { engineName, header, type DeliveryStatus, type Message } from '../../../messages/model.js'
import { LEAVE, rowIn, WAITS, type AgentRow } from '../../shared/words.js'
import type { ChiefState, Log } from '../../types.js'
import { accountsIn, type AccountThere } from '../accounts.js'
import { keptText, questionIn } from '../history.js'
import { isFileName } from '../kept.js'
import type { Roster } from '../roster.js'
import type { Added, Conversation, Own, Stands } from './own.js'

/** One that stopped longer ago than this is told of no more. */
const DAY_MS = 86_400_000
/** How many agents that nobody saw go have their words taken after one list: each is written down, and told of to the other
 *  computers, of the last 200 alone (shared/statesFile.ts). */
const LOST_MOST = 50
/** An agent that the daemon's files never have: a cloud one (lib/cloudAgents.ts `cloudHarnessIn`), or one outside Harness, whose id is
 *  made of its conversation (cable/hosts/observed.ts `observedAgentId`, a UUID of version 5; Harness's own are of version 4). */
const UNFILED_ID = /^cloud_|^[0-9a-f]{8}-[0-9a-f]{4}-5/
/** What an agent's row in a list weighs, and how much of lists the daemon is asked for a second. */
const ROW_BYTES = 2_000
const LIST_BYTES_A_SECOND = 20_000
/** How often the messages service is asked for commands that ran: of the many of a turn, not each asks. Its first ask is for
 *  so many of the newest, and each further one for four times as many. */
const HANDED_MS = 5_000
const MESSAGES = 25
/** How many messages the service is asked about at once: whether they were given (messages/service.ts `DELIVERED_IDS`). */
const WAITING_MOST = 50
/** How often the wait for a cloud agent that the list lacks is doubled at most: to 4 minutes. */
const AWAY_MOST = 3
/** A record that left the daemon's folder is seen to be gone so much later at most. */
const GONE_MS = 10_000
/** A guest's own folder on a computer shared with other accounts (lib/guestAccounts.ts `guestHomeRoot`, `guestUserFor`). */
const GUEST_FOLDER = /[\\/](?:HarnessGuests|harness-guests)[\\/]|[\\/]hg_[0-9a-f]{12}(?:[\\/]|$)/

export interface StatesPace {
  /** After an event that needs the list: so a burst asks once. */
  soon: number
  /** After a turn's end, for the commands it left and the last it was told: the daemon looks for both within 2 s
   *  (services/background.ts, messages/mailbox.ts `PUMP_MS`). */
  ended: number
  /** How long a turn's end waits for the list, which alone says that the turn failed: twice in that time it goes past its pace. */
  how: number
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
  /** How long a state waits for the words before it: a drive, or a messages service, that does not answer holds up no more than
   *  that. The service is asked again once `most` is over, and no state waits for it until then. */
  words: number
  /** How long a daemon that has only started may take to know which agents are at work: its own evidence of that is as old at
   *  most (lib/turnActivity.ts `WORK_EVIDENCE_MS`). */
  known: number
  /** How often the accounts are read. */
  accounts: number
}
export const STATES_PACE: StatesPace = { soon: 50, ended: 3_000, how: 1_000, left: 60_000, list: 30_000, retry: 1_000, most: 60_000, gone: 60_000, answer: 20_000, words: 5_000, known: 30_000, accounts: 300_000 }

/** An agent's row is another; or it was deleted, and its words here are gone already; or the accounts are others. */
export type StatesNews = { row: AgentRow } | { purged: string } | { accounts: true }

export interface States {
  rows(): AgentRow[]
  /** The person's accounts that this computer is signed in to, as last read. */
  accounts(): AccountThere[]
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
  own: Pick<Own, 'follow' | 'standing' | 'stands' | 'add' | 'forget' | 'kept' | 'before' | 'hadLast'>
  roster(changed: () => void): Pick<Roster, 'knows' | 'isGuest' | 'clouds' | 'close'>
  /** Every agent the daemon still has by its own files, running or stopped, of the registries that were set aside only by those
   *  since [after]; null where that is not known (../roster.ts). */
  remains(after?: number): Set<string> | null
  /** The conversation [agent] had as it was set aside, another having it then, where no agent there is has that now (../roster.ts). */
  leftAlone(agent: string): Pick<Conversation, 'engine' | 'session'> | null
  /** Tells of each agent whose record leaves the daemon's folder of those that stopped, until it is called off (../roster.ts). */
  gone(heard: (agent: string) => void): () => void
  /** How an agent stood when Listen was last there, where that is known. */
  stood?(agent: string): ChiefState | undefined
  /** The agent that started this one, by name, as this computer recorded it. */
  starterOf(agent: string): string | undefined
  /** Chief's own folder: a session that works there is Chief's. */
  ownFolder: string
  log: Log
  now(): number
  pace?: StatesPace
}

type Question = NonNullable<AgentRow['question']>
/** A question on a screen. [said]: the words it is kept by, where they could be read. [isLikeLeave]: that it is leave only its
 *  choices say. [isQueued]: Codex asks it and works on. */
interface Screen { id: string; question?: Question; said?: string; isLikeLeave?: boolean; isQueued?: boolean }
/** What is waited for until `done`, or for so long at most. */
interface Wait { until: Promise<void>; done(): void }

interface Followed {
  id: string
  /** Its row in the last list, with what events have said since. */
  frame: Frame
  /** The last event that said how it stands, and the last that told of its screen, by their number. */
  heardAt: number
  screenAt: number
  /** The daemon's run that last said how it stands. */
  run?: string
  /** The question open on its screen; without `question` while its words are asked for. */
  screen?: Screen
  /** Its turn is over as far as is known: what its conversation still asks, nobody waits for. */
  isOver: boolean
  /** The last call that a turn left without its result. A question among those is over in the turns after it too. */
  left?: string
  metAt: number
  /** When its last turn ended and when it was last asked what others told it; before the first of each, how far back that goes. */
  endedAt: number
  askedAt: number
  /** What others told it is to be asked: since when, and of whom is known what it was after this, by `tick`. */
  toAsk?: { from: number; after: number }
  /** The messages of the last day that wait to be given to it, and when each was sent: each is asked about by its id. */
  waits: Map<string, number>
  /** The messages that were given on to its words, of those in the last answer. */
  handed: Set<string>
  /** What is only on its screen, or holds it, and is with its words. */
  aside?: string
  /** Since when it is held: unknown where it was as it was met. */
  heldAt?: string
  /** Its words could not take one of these: it is given again with its next. */
  isRefused: boolean
  row?: AgentRow
  isDue: boolean
  isSettling: boolean
  /** The words before its state, and how its last turn went. */
  words?: Wait
  how?: Wait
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
export const waitFor = (ms: number): Wait => {
  let done = (): void => {}
  const until = new Promise<void>((over) => { const timer = setTimeout(over, ms); done = () => { clearTimeout(timer); over() } })
  return { until, done }
}
/** Whether [row] says another than [before]. Since when is no news of its own: a clock that is set back changes that alone. */
const isAnother = (row: AgentRow, before: AgentRow | undefined): boolean => JSON.stringify({ ...row, at: '' }) !== JSON.stringify({ ...before, at: '' })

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
 *  this. So is one that nobody can read, and one whose choices approve something: it may be that. */
function askedIn(id: string, payload: Record<string, unknown> = {}): Screen {
  const asked = questionIn(payload) ?? questionIn({ question: string(payload.line) }), queued = payload.queued === true ? { isQueued: true } : {}
  const isLikeLeave = !payload.permission && asked !== null && approves({ kind: 'question', question: '', rows: asked.options.map((label, i) => ({ number: `${i + 1}`, label, checked: false })) } as QuestionView)
  if (payload.permission || isLikeLeave) return { id, question: { id, text: LEAVE, options: [], isLeave: true }, said: LEAVE, isLikeLeave, ...queued }
  return asked ? { id, question: { id, text: asked.words, options: asked.options }, said: asked.text, ...queued } : { id, question: { id, text: WAITS, options: [], isLeave: true }, ...queued }
}

/** What the messages service gave agents at a call of theirs. [from], by the clock: it is all since then. [asked]: when it was, by `tick`. */
interface Given { from: number; asked: number; rows: Message[] }
const statusesOf = ({ statuses }: Message & { statuses?: unknown }): Array<Partial<DeliveryStatus>> => (Array.isArray(statuses) ? statuses : [])
/** When [message] was given to [agent] at a call; one that was typed in is in its conversation. */
const givenAt = (message: Message, agent?: string): number | undefined =>
  statusesOf(message).flatMap(({ via, state, agentId, at }) => (via === 'hook' && state === 'delivered' && (agent === undefined || agentId === agent) ? Number(at) || [] : []))[0]

export function openStates({ open, own, roster: openRoster, remains, leftAlone, gone: watchGone, stood, starterOf, ownFolder, log, now, pace = STATES_PACE }: StatesOptions): States {
  const followed = new Map<string, Followed>(), followers = new Set<(news: StatesNews) => void>(), said = new Set<string>()
  const sayOnce = (line: string): void => { if (!said.has(line)) { said.add(line); log(line) } }
  let line: Daemon | null = null, watches: Array<{ line: Daemon; key: string }> = [], watched = new Set<string>()
  let isPushed: boolean | null = null, isClosed = false, failures = 0, events = 0
  /** Which list is wanted, whether one is asked for now, and when the last was. */
  let wanted: 'live' | 'whole' | null = null, isPressing = false, isLooking = false, listedAt = -Infinity, wholeAt = -Infinity
  let isMet = false
  /** The daemon's run that the last list was of, and until when it may not have read every conversation, by `tick`. */
  let run: string | undefined, unreadTo = -Infinity
  /** How many looks there were at the list for a cloud agent that it lacks. */
  let looksAway = 0
  let accounts: AccountThere[] = [], accountsAt = -Infinity
  const waiting: Array<() => void> = []
  const timers = new Map<'open' | 'list' | 'later' | 'gone' | 'words' | 'given' | 'known' | 'accounts', NodeJS.Timeout>(), openings = new Set<Wait>()
  /** The guests' agents, known as such also once the registry has them no more: an id for each that one starts while this runs. */
  const guests = new Set<string>()
  /** The agents whose words are here and that no whole list has nor any file of the daemon's, and since when. */
  let lost = new Map<string, number>()
  /** Those whose record left its folder since they were last listed, and when: with nothing else of one, it was deleted then. */
  const unrecorded = new Map<string, number>()
  /** The words of the questions on screens: whether they are to be asked for, are asked for now and are again after that. */
  let isUnread = false, isAsking = false, isAskedAgain = false, unread = 0, wordsLine: Daemon | undefined
  let given: Promise<Given> = Promise.resolve({ from: Infinity, asked: -Infinity, rows: [] })
  const UNASKED = new AgentClientError('UNAVAILABLE', 'It is not asked now.')
  /** When the messages service was last asked, and until when it is not, by `tick`. */
  let givenAskedAt = -Infinity, silentTo = -Infinity

  const arm = (what: 'open' | 'list' | 'later' | 'gone' | 'words' | 'given' | 'known' | 'accounts', ms: number, act: () => void): void => {
    clearTimeout(timers.get(what))
    if (!isClosed) timers.set(what, setTimeout(() => { timers.delete(what); act() }, ms))
  }
  const tell = (news: StatesNews): void => {
    for (const told of [...followers]) try { told(news) } catch (error) { log(`[chief] listen: a state was not taken · ${errorKind(error)}`) }
  }

  // ── A row ─────────────────────────────────────────────────────────────────────────────────────────

  /** What its conversation asks, and waits for. */
  const askedOf = ({ id, isOver, left }: Followed): Question | undefined => {
    const standing = isOver ? undefined : own.standing(id)
    return standing?.asked && standing.id !== left ? { id: standing.id, text: standing.asked.words, options: standing.asked.options } : undefined
  }
  const questionOf = (one: Followed): Question | undefined => {
    const asked = askedOf(one), { screen } = one
    // While leave is asked for, an answer to anything else would go to that.
    return asked && (!screen?.question?.isLeave || screen.isLikeLeave) ? asked : screen?.question
  }
  /** It was pushed that its turn ended or began: what its conversation asks is left for good. A list says so of a daemon that has
   *  only started and has not read its conversation too: by that alone nothing is. A call is read a moment after it is made: as
   *  the next turn begins, one is found that was not there yet. */
  const turn = (one: Followed, isOver: boolean): void => {
    if (isOver || one.isOver) one.left = own.standing(one.id)?.id
    one.isOver = isOver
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
      engine: isCloudAgent(frame.engine) ? CLOUD_AGENTS[frame.engine].name : engineName(frame.engine ?? ''), engineId: frame.engine,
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
    if (!row || !isAnother(row, one.row)) return
    // For a limit, or a reason that nothing says: how much is left will be asked.
    if (row.state === 'failed' && one.row?.state !== 'failed') readAccountsIn(pace.ended)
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
    const words = one.words = waitFor(pace.words)
    while (one.isDue) {
      one.isDue = false
      // What came while they were read is told after what its conversation has by then.
      try { await Promise.race([own.stands(one.id, howOf(one)).then(() => (one.isDue ? undefined : addRest(one))), words.until]) } catch (error) { sayOnce(`[chief] listen: a state was told before its words · ${errorKind(error)}`) }
      await one.how?.until
    }
    words.done()
    one.isSettling = false
    if (!isClosed && followed.get(one.id) === one) show(one)
    meet()
  }
  const unfollow = own.follow(({ agent, messages, hasCalled }) => {
    const one = followed.get(agent)
    if (!one) return
    if (messages.some(({ from, text }) => from === 'harness' && quotaStop(text, now()))) readAccountsIn(pace.ended)
    if (hasCalled) {
      toAsk(one, one.askedAt, tick())
      askGiven()
    }
    // One that settles is shown with what this said.
    if (one.isRefused && messages.length && !one.isSettling) due(one)
    else if (!one.isSettling) show(one)
  })

  // ── What stands in no conversation ────────────────────────────────────────────────────────────────

  /** Has what others told [one] since [from] asked for, of whoever knew it [after] then. */
  const toAsk = (one: Followed, from: number, after: number): void => {
    one.toAsk = { from: Math.min(from, one.toAsk?.from ?? Infinity), after: Math.max(after, one.toAsk?.after ?? -Infinity) }
  }
  /** Has it asked for whoever needs it, once it may be again. */
  const askGiven = (): void => {
    const ms = Math.max(givenAskedAt + HANDED_MS, silentTo) - tick()
    if (ms > 0) { if (!timers.has('given')) arm('given', ms, askGiven); return }
    for (const one of followed.values()) if (one.toAsk) due(one)
  }
  /** Has what waited for [one] and was given to it since asked for, from when the first of that was sent. True: there is any. */
  const askWaited = async (one: Followed, its: Daemon): Promise<boolean> => {
    const { id, waits } = one
    let isAny = false
    for (const [message, at] of waits) if (at < now() - DAY_MS) waits.delete(message)
    const ids = [...waits.keys()]
    for (let i = 0; i < ids.length; i += WAITING_MOST) {
      const { messages } = await its.request('agent_messages', { action: 'delivered', agentId: id, ids: ids.slice(i, i + WAITING_MOST) }, pace.words)
      if (!Array.isArray(messages)) throw new AgentClientError('NO_MESSAGES', 'no messages')
      for (const { id: message } of messages as Message[]) {
        const at = waits.get(message)
        if (at === undefined || !one.toAsk) continue
        // Before that moment: others may have been sent at the same.
        one.toAsk.from = Math.min(one.toAsk.from, at - 1)
        waits.delete(message)
        isAny = true
      }
    }
    return isAny
  }
  /** What was given since [from], and to [one] of what waited for it. One ask at a time: what one agent needs is most often enough
   *  for the next. */
  const givenSince = (one: Followed, since: number, after: number): Promise<Given> => given = given.catch((): Given => ({ from: Infinity, asked: -Infinity, rows: [] })).then(async (known) => {
    const isEnough = known.from <= since && known.asked > after
    if (isEnough && !one.waits.size) return known
    const its = line
    if (!its || tick() < silentTo) throw UNASKED
    try {
      // What is known already may be from just before one was given.
      if (!await askWaited(one, its) && isEnough) return known
      const from = Math.min(since, one.toAsk?.from ?? Infinity)
      for (let limit = MESSAGES; ; limit *= 4) {
        const asked = givenAskedAt = tick(), { messages } = await its.request('agent_messages', { action: 'history', limit }, pace.words)
        if (!Array.isArray(messages)) throw new AgentClientError('NO_MESSAGES', 'no messages')
        // They are listed by when they were sent. With fewer than were asked for there are no more.
        const rows = messages as Message[], oldest = rows.length < limit ? -Infinity : rows[0]!.at
        if (oldest > from) continue
        for (const row of rows) if (row.at > now() - DAY_MS) for (const { state, agentId } of statusesOf(row)) if (state === 'queued') followed.get(agentId ?? '')?.waits.set(row.id, row.at)
        return { from: oldest, asked, rows: rows.filter((row) => typeof row.text === 'string' && givenAt(row) !== undefined) }
      }
    } catch (error) {
      silentTo = tick() + pace.most
      askGiven()
      throw error
    }
  })
  /** Gives what [one] was told at its calls, and what is on its screen or its row alone, on to its words. */
  const addRest = async (one: Followed): Promise<void> => {
    one.isRefused = false
    // By when this began: what is forgotten meanwhile is of before.
    const { toAsk: wanted } = one, at = iso(now()), isGone = (): boolean => isClosed || followed.get(one.id) !== one
    if (wanted) try {
      const { rows, asked } = await givenSince(one, wanted.from, wanted.after)
      if (isGone()) return
      const its = rows.flatMap((row) => { const when = givenAt(row, one.id); return when !== undefined && when > one.metAt - DAY_MS ? [{ row, when }] : [] })
      const lines = its.filter(({ row }) => !one.handed.has(row.id)).sort((a, b) => a.when - b.when).flatMap(({ row, when }): Added[] => {
        const words = keptText(`${header(row)}\n${row.text}`)
        return words ? [{ at: iso(when), from: 'other', ...words, ...(row.fyi ? { program: true } : {}) }] : []
      })
      if (lines.length && !own.add(one.id, lines)) { one.isRefused = true; return }
      one.handed = new Set(its.map(({ row }) => row.id))
      one.askedAt = now() - (tick() - asked)
      if (one.toAsk === wanted) one.toAsk = undefined
    } catch (error) { if (!isClosed && error !== UNASKED) sayOnce(`[chief] listen: what an agent was told at a call was not read · ${errorKind(error)}`) }
    if (isGone()) return
    const { frame, screen, heldAt } = one, held = namedStateOf(frame)
    // Its words are still to come, or nobody can read them.
    if (screen && !screen.said) return
    const key = screen ? screen.id : held?.held ? held.sentence : undefined
    if (key !== undefined && key !== one.aside) {
      const isLeave = screen?.question?.isLeave && !screen.isLikeLeave
      // One that its conversation has is there already: a queued one has its answer there at once.
      if (!screen || isLeave || !(screen.isQueued || own.standing(one.id)?.asked)) if (!own.add(one.id, [{ at, from: screen ? 'agent' : 'harness', text: screen ? screen.said! : key, about: key, ...(!screen && heldAt ? { since: heldAt } : {}) }])) { one.isRefused = true; return }
    }
    one.aside = key
  }

  // ── What is pushed ────────────────────────────────────────────────────────────────────────────────

  const heard = (agent: string, { type, payload }: PushedEvent): void => {
    const one = followed.get(agent)
    if (!one || isClosed) return
    const number = ++events, state = string(payload.state), isWorking = type === 'agent_activity' && state === 'working'
    if (type === 'user_message') { turn(one, false); return }
    if (type === 'agent_activity' || type === 'turn_ended') {
      one.heardAt = number
      one.run = run
      // How its last turn went, and what that left, is of the turn before.
      const { lastTurn, background, ...frame } = one.frame, isNext = isWorking || type === 'turn_ended'
      one.frame = { ...(isNext ? frame : one.frame), activity: { state: state || 'idle' } }
      if (isNext) { turn(one, !isWorking); clearTimeout(one.ended); one.how?.done() }
      // A turn is open.
      else if (state === 'unknown') one.isOver = false
      // Whether one is queued only its words say, and they say as well whether it is still open.
      if (isWorking && one.screen?.question && !one.screen.isQueued) { one.screen = undefined; one.screenAt = number }
    }
    if (type === 'turn_ended') {
      // From the turn's start, not from the last ask: the messages service lists by when each was sent, and one may have waited.
      const { endedAt } = one, last = (): void => toAsk(one, endedAt, tick())
      one.endedAt = now()
      one.how = waitFor(pace.how)
      ask('live', true)
      last()
      one.ended = setTimeout(() => { ask('live'); last(); due(one) }, pace.ended)
    }
    if (type === 'agent_deleted') turn(one, true)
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
        const its = wordsLine = await opening((agent, payload) => { words.set(agent, payload) })
        // What it says as it opens comes before any answer.
        try { await its.request('agents_watch', { agentIds: [] }, pace.answer); isRead = true } finally { its.close() }
        unread = 0
      } catch (error) {
        if (!isClosed && !unread) log(`[chief] listen: a question was not read · ${errorKind(error)}`)
        // One may be open that nothing else tells of. With no line at all they are asked for as there is one.
        if (line) arm('words', Math.min(pace.most, pace.retry * 2 ** unread++), askWords)
      }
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

  /** Has the list asked for soon. `whole`: with those that stopped. [isPressed]: a turn's end waits for it. */
  const ask = (which: 'live' | 'whole', isPressed = false): void => {
    if (wanted !== 'whole') wanted = which
    const isSooner = isPressed && !isPressing
    isPressing ||= isPressed
    if (!line || isLooking || (timers.has('list') && !isSooner)) return
    const paced = followed.size * ROW_BYTES / LIST_BYTES_A_SECOND * 1_000
    arm('list', Math.max(pace.soon, listedAt + (isPressing ? Math.min(paced, pace.how / 2) : paced) - tick()), () => void look())
  }
  const look = async (isFirst = false): Promise<void> => {
    const its = line
    if (!its) return
    isLooking = true
    try {
      await lookOnce(its)
      // As a line opens, what happened between the list and the watch is asked for at once.
      if (isFirst && wanted && line === its) await lookOnce(its)
    } catch (error) { fell(error, its) }
    // Another may be open by now, and has its own.
    if (line !== its) return
    isLooking = false
    if (isFirst) { failures = 0; isMet = true; meet() }
    lookLater()
    if (wanted) ask(wanted)
  }
  const lookOnce = async (its: Daemon): Promise<void> => {
    // Whole once a day at least, for those that nobody saw go.
    const from = events, isWhole = wanted === 'whole' || tick() - wholeAt >= DAY_MS
    wanted = null
    isPressing = false
    listedAt = tick()
    const { agents, error } = await its.request('agents_list', { includeStopped: isWhole }, pace.answer)
    if (!Array.isArray(agents)) throw new AgentClientError(string(error) || 'NO_LIST', 'no list')
    if (line !== its) return
    if (isWhole) wholeAt = tick()
    const listed = new Set<string>(), epoch = (agents as Frame[]).flatMap(({ activity }) => (activity as { epoch?: string } | undefined)?.epoch ?? [])[0] ?? ''
    if (epoch !== run) { run = epoch; unreadTo = tick() + pace.known }
    for (const frame of (agents as Frame[]).filter((one) => isAgent(one) && isFileName(one.id))) {
      if (isAnothers(frame)) { if (followed.has(frame.id)) letGo(frame.id); continue }
      listed.add(frame.id)
      unrecorded.delete(frame.id)
      take(frame, from)
    }
    for (const one of [...followed.values()]) if (!listed.has(one.id)) await miss(one, isWhole, its)
    if (isWhole && line === its) takeLost(agents as Frame[])
    for (const one of [...followed.values()]) {
      const row = rowOf(one)
      if (one.row?.state === 'stopped' && row?.state === 'stopped' && now() - Date.parse(one.row.at) > DAY_MS) leave(one)
      else if (row && isAnother(row, one.row)) due(one)
    }
    if (line === its) await watch(its)
    if (isUnread && line === its) { isUnread = false; askWords() }
  }
  /** [frame] of [one], if it is known. A daemon that has only started lists each as at rest until it has read its conversation:
   *  of one that was at work that is no end of its turn before an event says so, or a list once all are read. */
  const asKnown = (frame: Frame, one: Followed | undefined): Frame => {
    const left = unreadTo - tick(), before = one ? stateIn(one.frame) : stood?.(frame.id)
    if (left <= 0 || isCloud(frame) || before !== 'working' || (one && one.run === run) || stateIn(frame) !== 'idle') return frame
    if (!timers.has('known')) arm('known', left, () => ask('live'))
    return { ...frame, activity: { state: 'unknown' } }
  }
  /** What a list that was asked for after the event numbered [from] says of an agent. */
  const take = (told: Frame, from: number): void => {
    const one = followed.get(told.id), frame = asKnown(told, one), runs = frame === told ? run : one?.run
    const { id, sessionId, status, updatedAt } = frame, state = stateIn(frame)
    // What a cloud agent asks is pushed to no tool.
    if (isCloud(frame) && state === 'asking' && (!one || stateIn(one.frame) !== 'asking')) isUnread = true
    if (!one) {
      if (!isCloud(frame)) {
        // It has said nothing yet; a guest's agent never does. And one that the registry does not name yet may be a guest's:
        // that is told as it does.
        if (!sessionId || (status !== 'stopped' && !roster.knows(id))) return
      }
      if (status === 'stopped' && !(now() - Date.parse(string(updatedAt)) < DAY_MS)) return
      // As its conversation is, what it was told is gone back a day for.
      const met = now(), from = met - DAY_MS
      followed.set(id, { id, frame, run: runs, heardAt: 0, screenAt: 0, isOver: state === 'stopped' || frame.activity?.state === 'idle', metAt: met, endedAt: from, askedAt: from, toAsk: { from, after: tick() - HANDED_MS }, waits: new Map(), handed: new Set(), isRefused: false, isDue: false, isSettling: false })
      return
    }
    one.missingSince = undefined
    one.isKnown = false
    one.run = runs
    const before = stateIn(one.frame), hold = namedStateOf(one.frame)
    // An event that came after the list was asked for knows better.
    if (one.heardAt <= from) {
      one.frame = frame
      if (frame.activity?.state !== 'idle') one.isOver = false
      one.how?.done()
    } else {
      const { activity, lastTurn, background } = one.frame
      one.frame = { ...frame, activity, lastTurn, background }
    }
    const held = namedStateOf(one.frame)
    if (held?.held && held.sentence !== hold?.sentence) one.heldAt = iso(now())
    const isEnded = before === 'working' && stateIn(one.frame) !== 'working'
    // Its turn ended, and nothing told of that.
    if (isEnded) toAsk(one, one.endedAt, tick())
    if (state === 'stopped' || (isEnded && one.frame.activity?.state === 'idle')) one.isOver = true
    if (one.screen && (state === 'stopped' || (isCloud(frame) && state !== 'asking'))) one.screen = undefined
  }
  /** Never another account's: a guest of this computer's has agents of its own here, and the list says nothing of it. */
  const isAnothers = (frame: Frame): boolean => {
    const { claudeHome, codexHome } = frame as { claudeHome?: unknown; codexHome?: unknown }
    // The registry has those that run, and the list one that stopped too.
    if (roster.isGuest(frame.id)) guests.add(frame.id)
    return guests.has(frame.id) || GUEST_FOLDER.test([frame.project?.cwd, frame.project?.root, claudeHome, codexHome].map(string).join('\n'))
      || string(frame.project?.cwd).startsWith(ownFolder)
  }
  /** One that the list left out: stopped, which only the whole list says. In neither it may be starting again, or held since
   *  the daemon was: it is deleted when that no longer knows its conversation either. */
  const miss = async (one: Followed, isWhole: boolean, its: Daemon): Promise<void> => {
    if (!isWhole) { if (stateIn(one.frame) !== 'stopped') wanted = 'whole'; return }
    one.frame = { ...one.frame, status: 'stopped' }
    one.isOver = true
    one.missingSince ??= tick()
    if (isLong(one.id, one.missingSince)) {
      const is = await isDeleted(one, its)
      one.isKnown = is === false
      if (is && forget(one.id)) return
    }
    // One that the daemon knows is looked for again when the registry is another.
    if (!one.isKnown) arm('gone', pace.gone, () => ask('whole'))
  }
  /** Whether one that no list has since [since] may count as deleted: at once where its record was seen to go. */
  const isLong = (id: string, since: number): boolean => unrecorded.has(id) || tick() - since >= pace.gone
  /** Null: what the daemon's files have can't be told now. */
  const isDeleted = async ({ id, frame }: Followed, its: Daemon): Promise<boolean | null> => {
    // A cloud agent never is: its service has it, and may only be off.
    if (isCloud(frame)) return false
    for (const session of [id, frame.sessionId]) if (session && (await its.request('session_get', { sessionId: session, limit: 1 }, pace.answer)).error !== 'NOT_FOUND') return false
    // It says so of one whose record it can't read, too.
    return isUnheard(id)
  }
  /** Whether no file of the daemon's has [id]. A registry set aside before its record was seen to go says nothing of it. */
  const isUnheard = (id: string): boolean | null => {
    const left = remains((unrecorded.get(id) ?? -Infinity) - GONE_MS)
    return left && !left.has(id)
  }
  /** Takes the words of those that were deleted while Listen was off, or long after they stopped: two whole lists so long apart are
   *  without them, and so is every file of the daemon's. [frames]: such a list. Where one of all this can't be told, none are. */
  const takeLost = (frames: Frame[]): void => {
    let gone: string[] = []
    try {
      // A list with none of the daemon's own may come from one that has not read its registry.
      const listed = new Set(frames.map(({ id }) => id)), isRead = frames.some((frame) => !isCloud(frame)), left = isRead ? remains() : null
      if (isRead) gone = own.kept().filter((id) => !(listed.has(id) || followed.has(id) || UNFILED_ID.test(id)) && (unrecorded.has(id) ? isUnheard(id) : left && !left.has(id)))
    } catch (error) { sayOnce(`[chief] listen: the words of agents that nobody saw go were not looked for · ${errorKind(error)}`) }
    lost = new Map(gone.map((id) => [id, lost.get(id) ?? tick()]))
    for (const [id] of [...lost].filter(([id, since]) => isLong(id, since)).slice(0, LOST_MOST)) if (forget(id)) lost.delete(id)
    if (lost.size) arm('gone', pace.gone, () => ask('whole'))
  }
  /** Lets an agent that was deleted go with its words, and those of whoever was set aside for it: the daemon keeps such a record for
   *  good, and tells nothing more of it. */
  const forget = (id: string): boolean => own.before(id).filter((had) => { const talk = leftAlone(had); return talk && own.hadLast(talk) === id }).every(letGo) && letGo(id)
  /** Lets one go with its words. False: they could not be taken, and it is kept until they can. */
  const letGo = (id: string): boolean => {
    const one = followed.get(id)
    try { own.forget(id) } catch (error) { sayOnce(`[chief] listen: the words of an agent that is gone were not taken · ${errorKind(error)}`); return false }
    if (one) leave(one)
    unrecorded.delete(id)
    tell({ purged: id })
    return true
  }
  const leave = (one: Followed): void => {
    stopWaiting(one)
    followed.delete(one.id)
  }
  const stopWaiting = ({ ended, words, how }: Followed): void => { clearTimeout(ended); words?.done(); how?.done() }
  /** What nobody pushes: where nothing is pushed at all, a cloud agent's at work, the commands that a turn left, and a cloud
   *  agent that the list lacks: ever more seldom, as its service may be off for long. Else that one's file tells of its changes. */
  const lookLater = (): void => {
    const all = [...followed.values()].filter(({ frame }) => stateIn(frame) !== 'stopped')
    const isAway = [...roster.clouds()].some((id) => followed.get(id)?.missingSince !== undefined || !followed.has(id))
    const ms = !isPushed || all.some(({ frame }) => isCloud(frame) && stateIn(frame) === 'working') ? pace.list
      : all.some(({ frame }) => backgroundIn(stateOf(frame), backgroundOf(frame)).background) ? pace.left
        : isAway ? pace.list * 2 ** Math.min(looksAway++, AWAY_MOST) : 0
    if (ms) arm('later', ms, () => ask('live'))
  }

  /** Has the accounts read, now and from then on. */
  const readAccountsIn = (ms: number): void => { if (line) arm('accounts', ms, () => void readAccounts()) }
  const readAccounts = async (): Promise<void> => {
    const its = line
    if (!its) return
    accountsAt = tick()
    readAccountsIn(pace.accounts)
    try {
      // Null: they could not be read. What was said last has its time.
      const read = accountsIn(await its.request('accounts_list', { labels: true }, pace.answer), now())
      if (isClosed || !read || JSON.stringify(read) === JSON.stringify(accounts)) return
      accounts = read
      tell({ accounts: true })
    } catch (error) { sayOnce(`[chief] listen: the accounts were not read · ${errorKind(error)}`) }
  }

  // ── The line ──────────────────────────────────────────────────────────────────────────────────────

  /** A line; one that opens too late, or after the end, is closed. */
  const opening = async (asked: Parameters<StatesOptions['open']>[0] = () => {}): Promise<Daemon> => {
    const its = open(asked), wait = waitFor(pace.answer)
    let isLate = false
    openings.add(wait)
    its.then((one) => { if (isLate) one.close() }, () => {})
    try {
      return await Promise.race([its, wait.until.then(() => { isLate = true; throw new AgentClientError('TIMEOUT', 'The line did not open in time.') })])
    } finally { openings.delete(wait); wait.done() }
  }
  const start = async (): Promise<void> => {
    try {
      const its = await opening()
      if (isClosed) { its.close(); return }
      line = its
    } catch (error) { fell(error, line); return }
    readAccountsIn(Math.max(0, accountsAt + pace.accounts - tick()))
    wanted = 'whole'
    looksAway = 0
    silentTo = -Infinity
    // What came while there was none nobody told.
    for (const one of followed.values()) toAsk(one, one.endedAt, tick())
    await look(true)
  }
  /** [its] fell, or none opened. The rows stay as they were until one does. */
  const fell = (error: unknown, its: Daemon | null): void => {
    if (isClosed || its !== line && !watches.some((watch) => watch.line === its)) return
    closeLines()
    for (const what of ['list', 'later', 'gone', 'words', 'given', 'accounts'] as const) { clearTimeout(timers.get(what)); timers.delete(what) }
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
  /** Follows every agent by what the daemon pushes: so many a line, the first of them on the line itself. One that stopped may
   *  still be deleted. */
  const watch = async (its: Daemon): Promise<void> => {
    const all = [...followed.values()].filter(({ frame }) => !isCloud(frame))
    const groups = Array.from({ length: Math.max(1, Math.ceil(all.length / TOOL_WATCH_MAX_AGENTS)) }, (_, i) => all.slice(i * TOOL_WATCH_MAX_AGENTS, (i + 1) * TOOL_WATCH_MAX_AGENTS))
    for (const { line: extra } of watches.splice(groups.length)) extra.close()
    for (const [i, group] of groups.entries()) {
      // A watch is told once that an agent went, and it goes as it stops too: from then on it is watched anew.
      const ids = group.map(({ id }) => id), key = group.map(({ id, frame }) => `${id} ${stateIn(frame) === 'stopped'}`).join()
      if (watches[i]?.key === key) continue
      const one = i === 0 ? its : watches[i]?.line ?? await opening()
      // Of turns alone: a question is looked for on a screen for a window or a dial, and told here too then.
      let isWatched: boolean | undefined
      try { isWatched = await one.watch?.(ids, heard, (error) => fell(error, one), { turnsOnly: true }) } finally { if (one !== its && (!isWatched || line !== its)) one.close() }
      if (line !== its) return
      if (!isWatched) { pushes(false); return }
      watches[i] = { line: one, key }
    }
    const isNew = all.some(({ id }) => !watched.has(id))
    watched = new Set(all.map(({ id }) => id))
    pushes(true)
    // What befell one between the list and its watch.
    if (isNew) { wanted ??= 'live'; isUnread = true }
  }

  const roster = openRoster(() => { looksAway = 0; ask([...followed.values()].some(({ missingSince }) => missingSince !== undefined) ? 'whole' : 'live') })
  const stopGone = watchGone((agent) => { unrecorded.set(agent, now()); ask('whole') })
  void start()

  return {
    rows: () => [...followed.values()].flatMap(({ row }) => row ?? []),
    accounts: () => accounts,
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
      stopGone()
      for (const timer of timers.values()) clearTimeout(timer)
      for (const one of followed.values()) stopWaiting(one)
      for (const wait of openings) wait.done()
      closeLines()
      wordsLine?.close()
      followers.clear()
    },
  }
}
