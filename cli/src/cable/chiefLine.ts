/**
 * The person's decision, sent to an agent on another of their computers (devices/harness-pro/docs/chief.md, `chiefSend`),
 * over the line a tool has to that computer's daemon, the paired relay that `harness tell --machine` takes
 * (agentClient/daemon.ts).
 *
 * The dial's own way there, the fleet's lane, says nothing of what became of words (services/fleetRouter.ts `sendTurn`:
 * `message` carries no ack), and what the far core tells its windows of a message is never told to a tool. So it is read:
 * an agent has taken words once they stand in its conversation as the person's newest, as the start of its turn or in the
 * middle of one. Nothing less is called sent. An answer to a question is told what became of it, on any computer.
 */
import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import type { HistoryEvent } from '../agentClient/model.js'
import { errorKind } from '../lib/log.js'
import type { QuestionAnswer } from './chiefQuestion.js'
import { REASONS, type Sent } from './chiefSend.js'

/** A session with another computer, its handshake included, takes a second or two. */
const OPEN_MS = 15_000
/** One question to a computer that is there. */
const ASK_MS = 10_000
/** An idle agent's turn starts a second or two after its words are typed: a loaded computer took 16 s to the paste alone
 *  (agentClient/commands.ts PROGRAM_REPLY_TIMEOUT_MS). */
const TAKEN_MS = 25_000
/** One at work reads them at its next step, or once its turn ends. The person is waiting for Chief's answer. */
const BUSY_MS = 5_000
const LOOK_EVERY_MS = 500
/** Driving a dialog takes seconds of keys and redraws. */
const ANSWER_MS = 45_000
/** The newest of a conversation: what it says in half a second, with room. */
const PAGE = 40

/** An agent's row, the part this reads (agentClient/model.ts `Frame`). */
interface Row { id: string; sessionId?: string; createdAt?: string; status?: string; location?: string }
type Screen = 'working' | 'needs_input' | 'idle' | 'draft' | undefined

export interface ChiefLineDeps {
  /** Opens a line to a computer (agentClient/daemon.ts `openDaemon`). */
  open(machineId: string): Promise<Daemon>
  /** A computer's name, and whether it is known to be off. */
  machine(machineId: string): { name: string; off: boolean }
  /** Whether what that agent has open on its screen, as its computer last said, asks for permission. */
  permission(agentId: string): boolean
  log(line: string): void
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
const no = (reason: string): Sent => ({ ok: false, reason })

export interface ChiefLine {
  say(machineId: string, agentId: string, words: string): Promise<Sent>
  /** Undefined when that question is open no more: nothing was typed. */
  answer(machineId: string, agentId: string, answer: QuestionAnswer): Promise<Sent | undefined>
}

export function createChiefLine(deps: ChiefLineDeps): ChiefLine {
  /** [act] on a line of its own to that computer. It calls [typing] as something goes that may be typed. */
  const on = async <T>(machineId: string, act: (line: Daemon, typing: () => void) => Promise<T>): Promise<T | Sent> => {
    const { name, off } = deps.machine(machineId)
    if (off) return no(`${name} is off.`)
    let line: Daemon | undefined
    let typed = false
    try {
      line = await opened(deps.open(machineId))
      return await act(line, () => { typed = true })
    } catch (error) {
      // It never opened, it broke, or that computer stopped answering. Before the words went, nothing was sent.
      const code = error instanceof AgentClientError ? error.code : errorKind(error)
      deps.log(`[chief] line · ${code}${typed ? ' · words gone' : ''}`)
      return no(typed ? REASONS.unknown : code === 'NO_PEER_LINK' ? `${name} is not linked to this computer.` : `${name} cannot be reached now.`)
    } finally { line?.close() }
  }
  return {
    say: (machineId, agentId, words) => on(machineId, (line, typing) => over(line, agentId, words, typing,
      () => no(deps.permission(agentId) ? REASONS.permission : REASONS.question))),
    answer: (machineId, agentId, answer) => on(machineId, async (line, typing): Promise<Sent | undefined> => {
      // This computer's daemon tells each open question as a line opens, under the question's own id, which its answer goes
      // by too: read as the answer's reply, the question had Chief say of an answer just given that it was not taken. So
      // they are let by first: they come before the reply to anything asked.
      await line.request('agents_watch', { agentIds: [] }, ASK_MS)
      typing()
      const { ok, error, detail } = await line.request('question_response', { agentId, ...answer }, ANSWER_MS)
      if (ok === true) return { ok: true, held: false }
      if (error === 'STALE_QUESTION') return undefined
      // The core's own sentence, fixed there (lib/questionController.ts). With no error it said nothing of the answer.
      return no(error === undefined ? REASONS.unknown : text(detail) || REASONS.refused)
    }),
  }
}

/** The line, within OPEN_MS: one that opens later is closed. */
async function opened(opening: Promise<Daemon>): Promise<Daemon> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('the line did not open')), OPEN_MS) })
  try {
    return await Promise.race([opening, late])
  } catch (error) {
    opening.then((line) => line.close(), () => {})
    throw error
  } finally { clearTimeout(timer) }
}

/** Throws when the line does. [typing] is called as the words go, and [waits] says what its screen waits for. */
async function over(line: Daemon, agentId: string, words: string, typing: () => void, waits: () => Sent): Promise<Sent> {
  const ask = async (type: string, payload: Record<string, unknown>, ms = ASK_MS): Promise<Record<string, unknown>> => line.request(type, payload, ms)
  const row = async (): Promise<Row | undefined> => {
    const { agents } = await ask('agents_list', { includeStopped: true })
    return Array.isArray(agents) ? (agents as Row[]).find((agent) => agent?.id === agentId) : undefined
  }
  const screen = async ({ sessionId, createdAt }: Row): Promise<Screen> =>
    // The windows' read of its screen (agentClient/commands.ts `inspect`): it closes nothing.
    (await ask('agent_close', { agentId, sessionId: sessionId ?? '', createdAt: createdAt ?? '', mode: 'inspect' })).activity as Screen
  /** How often the newest page says these words as the person's. */
  const said = async (sessionId: string | undefined): Promise<number> => {
    if (!sessionId) return 0
    const { events } = await ask('session_get', { sessionId, limit: PAGE })
    return (Array.isArray(events) ? events as HistoryEvent[] : [])
      .filter((event) => event?.type === 'user_message' && flat(text(event.payload?.content)) === flat(words)).length
  }

  const agent = await row()
  if (!agent) return no(REASONS.gone)
  if (agent.location === 'cloud') {
    typing()
    const answer = await ask('cloud_send', { agentId, text: words }, 60_000)
    return typeof answer.error === 'string' ? no(text(answer.detail) || REASONS.refused) : { ok: true, held: false }
  }
  if (agent.status === 'stopped' || agent.status === 'offline') return no(REASONS.stopped)
  const before = await screen(agent)
  if (before === 'needs_input') return waits()
  if (before === 'draft') return no(REASONS.draft)
  const earlier = await said(agent.sessionId)

  typing()
  // As any window sends a person's words. Nothing answers it, and its own wait is this line's.
  line.request('message', { agentId, content: words, mode: 'auto', resumeLatest: true }, TAKEN_MS + ASK_MS).catch(() => {})
  const until = performance.now() + (before === 'working' ? BUSY_MS : TAKEN_MS)
  let { sessionId } = agent
  while (performance.now() < until) {
    await wait(LOOK_EVERY_MS)
    // A new agent has no conversation until its first words.
    sessionId ||= (await row())?.sessionId
    if (await said(sessionId) > earlier) return { ok: true, held: false }
  }
  // Each look was answered after the words went on the same line, so that computer has them. What stands in their way?
  const after = await screen(agent)
  if (after === 'needs_input') return waits()
  return after === 'working' ? { ok: true, held: true } : no(REASONS.unknown)
}
