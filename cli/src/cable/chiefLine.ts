/**
 * The person's decision, sent to an agent on another of their computers (devices/harness-pro/docs/chief.md, `chiefSend`),
 * over the line a tool has to that computer's daemon, the paired relay that `harness tell --machine` takes
 * (agentClient/daemon.ts).
 *
 * The dial's own way there, the fleet's lane, says nothing of what became of words (services/fleetRouter.ts `sendTurn`:
 * `message` carries no ack), and what the far core tells its windows of a message is never told to a tool. So it is read:
 * an agent at rest has taken words once they are the newest it was asked, which that computer writes down as a turn starts.
 * Nothing less is called sent. An answer to a question is told what became of it, on any computer.
 *
 * The person waits for "Sent", and a round trip over the relay is the best part of half a second whatever it carries (0.41
 * to 0.55 s between two of the owner's Macs; the list of that Mac's agents, its stopped ones with them, 966 KB and 2 s). So
 * a send makes two: a line is kept to each computer, whose agents are asked for as the person begins to talk, what has to
 * be known first is asked at once, and the looks after the words do not wait for one another.
 */
import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import { errorKind } from '../lib/log.js'
import type { QuestionAnswer } from './chiefQuestion.js'
import { REASONS, type Sent } from './chiefSend.js'

/** A session with another computer, its handshake included, takes a second or two. */
const OPEN_MS = 15_000
/** One question to a computer that is there. */
const ASK_MS = 10_000
/** A line is kept this long after it was last used. */
const KEPT_MS = 10 * 60_000
/** The person's notes come seconds apart. An agent made since the last list is looked for when it is spoken to. */
const LIST_EVERY_MS = 10_000
/** An idle agent's turn starts a second or two after its words are typed: a loaded computer took 16 s to the paste alone
 *  (agentClient/commands.ts PROGRAM_REPLY_TIMEOUT_MS). */
const TAKEN_MS = 25_000
/** Between two looks: at first an answer is expected any moment, later it is waited for. */
const LOOK_MS = 200
const LATER_MS = 500
const SOON_LOOKS = 10
/** The prompts a computer keeps of each agent (lib/recapReads.ts RECENT_TURNS), and how much of one (lib/commander.ts). */
const ASKS = 3
const ASK_CHARS = 1_000
/** Driving a dialog takes seconds of keys and redraws. */
const ANSWER_MS = 45_000

/** An agent's row, the part this reads (agentClient/model.ts `Frame`). */
interface Row { id: string; sessionId?: string; createdAt?: string; status?: string; location?: string }
type Screen = 'working' | 'needs_input' | 'idle' | 'draft' | undefined

export interface ChiefLineDeps {
  /** Opens a line to a computer (agentClient/daemon.ts `openDaemon`). */
  open(machineId: string): Promise<Daemon>
  /** A computer's name, and whether it is known to be off. */
  machine(machineId: string): { name: string; off: boolean }
  /** The person's other computers that are there. */
  others(): readonly string[]
  /** Whether what that agent has open on its screen, as its computer last said, asks for permission. */
  permission(agentId: string): boolean
  log(line: string): void
}

export interface ChiefLine {
  /** Words may follow in some seconds: the line to each computer is opened, and its agents are asked for. */
  warm(): void
  say(machineId: string, agentId: string, words: string): Promise<Sent>
  /** Undefined when that question is open no more: nothing was typed. */
  answer(machineId: string, agentId: string, answer: QuestionAnswer): Promise<Sent | undefined>
  stop(): void
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, ASK_CHARS)
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const no = (reason: string): Sent => ({ ok: false, reason })

/** A line and the live agents at its end, as they were last listed. */
class Line {
  private rows = new Map<string, Row>()
  private listing: Promise<void> | undefined
  private listed = -Infinity
  constructor(private readonly daemon: Daemon) {}

  ask(type: string, payload: Record<string, unknown>, ms = ASK_MS): Promise<Record<string, unknown>> {
    return this.daemon.request(type, payload, ms)
  }
  close(): void { this.daemon.close() }

  async row(agentId: string): Promise<Row | undefined> {
    await this.listing
    return this.rows.get(agentId)
  }
  get isOld(): boolean { return performance.now() - this.listed >= LIST_EVERY_MS }
  /** The live ones alone: with the stopped, a list was seven times as long. */
  list(): Promise<void> {
    return this.listing ??= this.ask('agents_list', {}).then(({ agents }) => {
      this.rows = new Map((Array.isArray(agents) ? agents as Row[] : []).map((agent) => [agent.id, agent]))
      this.listed = performance.now()
    }).finally(() => { this.listing = undefined })
  }
}

interface Kept { line: Promise<Line>; idle?: NodeJS.Timeout }

export function createChiefLine(deps: ChiefLineDeps): ChiefLine {
  const kept = new Map<string, Kept>()

  const drop = (machineId: string, one: Kept): void => {
    if (kept.get(machineId) === one) kept.delete(machineId)
    clearTimeout(one.idle)
    one.line.then((line) => line.close(), () => {})
  }
  const lineTo = (machineId: string): Kept => {
    let one = kept.get(machineId)
    if (!one) {
      one = { line: opened(deps.open(machineId)) }
      kept.set(machineId, one)
    }
    clearTimeout(one.idle)
    one.idle = setTimeout(drop, KEPT_MS, machineId, one).unref()
    return one
  }

  /** [act] on the line to that computer. It calls [typing] as something goes that may be typed. */
  const on = async <T>(machineId: string, act: (line: Line, typing: () => void) => Promise<T>): Promise<T | Sent> => {
    const { name, off } = deps.machine(machineId)
    if (off) return no(`${name} is off.`)
    for (;;) {
      const isNew = !kept.has(machineId), one = lineTo(machineId)
      let typed = false
      try {
        return await act(await one.line, () => { typed = true })
      } catch (error) {
        drop(machineId, one)
        const code = error instanceof AgentClientError ? error.code : errorKind(error)
        deps.log(`[chief] line · ${code}${typed ? ' · words gone' : isNew ? '' : ' · opened again'}`)
        // It never opened, it broke, or that computer stopped answering. Before the words went, nothing was sent; and one
        // kept from before may have died since, so it is opened once more.
        if (typed) return no(REASONS.unknown)
        if (isNew) return no(code === 'NO_PEER_LINK' ? `${name} is not linked to this computer.` : `${name} cannot be reached now.`)
      }
    }
  }

  return {
    warm() {
      for (const machineId of deps.others()) {
        const one = lineTo(machineId)
        one.line.then((line) => line.isOld ? line.list() : undefined).catch(() => drop(machineId, one))
      }
    },
    say: (machineId, agentId, words) => on(machineId, (line, typing) => say(line, agentId, words, {
      typing, waits: () => no(deps.permission(agentId) ? REASONS.permission : REASONS.question), log: deps.log,
    })),
    answer: (machineId, agentId, answer) => on(machineId, async (line, typing): Promise<Sent | undefined> => {
      typing()
      const { ok, error, detail } = await line.ask('question_response', { agentId, ...answer }, ANSWER_MS)
      if (ok === true) return { ok: true, held: false }
      if (error === 'STALE_QUESTION') return undefined
      // The core's own sentence, fixed there (lib/questionController.ts). With no error it said nothing of the answer.
      return no(error === undefined ? REASONS.unknown : text(detail) || REASONS.refused)
    }),
    stop() { for (const [machineId, one] of kept) drop(machineId, one) },
  }
}

/** The line, within OPEN_MS: one that opens later is closed. */
async function opened(opening: Promise<Daemon>): Promise<Line> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('the line did not open')), OPEN_MS) })
  try {
    const daemon = await Promise.race([opening, late])
    // This computer's daemon tells each open question as a line opens, under the question's own id, which its answer goes by
    // too: read as the answer's reply, the question had Chief say of an answer just given that it was not taken. They come
    // before the reply to anything asked, so they are let by here.
    await daemon.request('agents_watch', { agentIds: [] }, ASK_MS)
    return new Line(daemon)
  } catch (error) {
    opening.then((daemon) => daemon.close(), () => {})
    throw error
  } finally { clearTimeout(timer) }
}

interface Saying { typing(): void; waits(): Sent; log(line: string): void }

/** Throws when the line does. */
async function say(line: Line, agentId: string, words: string, { typing, waits, log }: Saying): Promise<Sent> {
  const began = performance.now()
  const screen = async ({ sessionId, createdAt }: Row): Promise<Screen> =>
    // The windows' read of its screen (agentClient/commands.ts `inspect`): it closes nothing. None for an agent that is not
    // the one listed any more.
    (await line.ask('agent_close', { agentId, sessionId: sessionId ?? '', createdAt: createdAt ?? '', mode: 'inspect' })).activity as Screen
  /** What it was asked last, the newest first. */
  const asks = async (): Promise<string[]> => {
    const { asks: asked } = await line.ask('agent_recent', { agentId, n: ASKS })
    return Array.isArray(asked) ? asked as string[] : []
  }
  const look = (row: Row) => row.location === 'cloud' ? undefined : Promise.all([screen(row), asks()])

  let row = await line.row(agentId)
  let seen = row && await look(row)
  if (!row || (seen && !seen[0])) {
    // In no list yet; or in another conversation, or gone, since the last.
    await line.list()
    row = await line.row(agentId)
    if (!row) {
      const { agents } = await line.ask('agents_list', { includeStopped: true })
      return no(Array.isArray(agents) && (agents as Row[]).some((agent) => agent?.id === agentId) ? REASONS.stopped : REASONS.gone)
    }
    seen = await look(row)
  }
  if (!seen) {
    typing()
    const answer = await line.ask('cloud_send', { agentId, text: words }, 60_000)
    return typeof answer.error === 'string' ? no(text(answer.detail) || REASONS.refused) : { ok: true, held: false }
  }
  const known = row, [shows, before] = seen
  if (row.status === 'offline') return no(REASONS.stopped)
  if (shows === 'needs_input') return waits()
  if (shows === 'draft') return no(REASONS.draft)

  const sent = performance.now()
  typing()
  // As any window sends a person's words. Nothing answers it, and its own wait is this line's. `marksPuts`: what stands in the
  // agent's box is nobody's of this line's, so they wait until it is empty (core/input.ts).
  line.ask('message', { agentId, content: words, mode: 'auto', resumeLatest: true, marksPuts: true }, TAKEN_MS + ASK_MS).catch(() => {})
  const told = (what: string): void => log(`[chief] line · ${what} · looked ${Math.round(sent - began)}ms, then ${Math.round(performance.now() - sent)}ms`)
  if (shows !== 'working') {
    const mine = flat(words), was = JSON.stringify(before)
    // The same words as often as they are kept: once more changes no list, but it works again.
    const isTaken = before.length === ASKS && before.every((ask) => ask === mine) ? async () => await screen(known) === 'working'
      : async () => { const now = await asks(); return now[0] === mine && JSON.stringify(now) !== was }
    if (await looked(isTaken)) {
      told('taken')
      return { ok: true, held: false }
    }
  }
  // Asked on the same line, so answered once the words got there. One at work reads them at its next step, or once its turn
  // ends. What stands in the way of any other?
  const after = await screen(known)
  told(after === 'working' ? 'held' : 'not taken')
  if (after === 'needs_input') return waits()
  return after === 'working' ? { ok: true, held: true } : no(REASONS.unknown)
}

/** Whether [isTaken] was so within TAKEN_MS, asked again and again without waiting for the answer before. */
async function looked(isTaken: () => Promise<boolean>): Promise<boolean> {
  let next: NodeJS.Timeout | undefined, late: NodeJS.Timeout | undefined
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const look = (n: number): void => {
        next = setTimeout(() => {
          isTaken().then((is) => { if (is) resolve(true) }, reject)
          look(n + 1)
        }, n < SOON_LOOKS ? LOOK_MS : LATER_MS)
      }
      look(0)
      late = setTimeout(resolve, TAKEN_MS, false)
    })
  } finally {
    clearTimeout(next)
    clearTimeout(late)
  }
}
