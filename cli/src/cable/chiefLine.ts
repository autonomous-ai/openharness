/**
 * What Chief's sends know of an agent (devices/harness-pro/docs/chief.md, `chiefSend`), over the line a tool has to a computer's daemon
 * (agentClient/daemon.ts): on its own computer, where its conversation stands before the person's words go to it (chiefAnswer.ts), and the
 * answer to a question on its screen; and on any computer, what became of words it did not have yet (chiefHeld.ts).
 *
 * The person waits for "Sent". So a line is kept to this computer's daemon, whose agents are asked for as the person begins to talk.
 */
import type { Asked, Daemon } from '../agentClient/daemon.js'
import type { Place } from './chiefAnswer.js'
import type { Seen } from './chiefHeld.js'
import type { OpenQuestion, QuestionAnswer } from './chiefQuestion.js'
import { REASONS, type Became } from './chiefSend.js'

/** A session with another computer, its handshake included, takes a second or two. */
const OPEN_MS = 15_000
/** One question to a computer that is there. */
const ASK_MS = 10_000
/** A line is kept this long after it was last used. */
const KEPT_MS = 10 * 60_000
/** The person's notes come seconds apart. An agent made since the last list is looked for when it is spoken to. */
const LIST_EVERY_MS = 10_000
/** So much of a conversation is read first, never less than its last row; then pages as long as they come
 *  (sessionSearch/store.ts), and so many of them. */
const TAIL_CHARS = 4_000
const TAIL_PAGE_CHARS = 64_000
const TAIL_PAGES = 8
/** A question stands in the conversation, where Chief reads it, about a second before its screen is read. */
const SOON_MS = 3_000
/** Driving a dialog takes seconds of keys and redraws. */
const ANSWER_MS = 45_000

/** An agent's row, the part this reads (agentClient/model.ts `Frame`). */
export interface Row { id: string; engine?: string; sessionId?: string; createdAt?: string; updatedAt?: string; status?: string; location?: string }
export type Screen = 'working' | 'needs_input' | 'idle' | 'draft' | 'unknown' | undefined

export interface ChiefLineDeps {
  /** Opens a line to a computer (agentClient/daemon.ts `openDaemon`). [asked]: each question open there, as the line opens. */
  open(machineId: string, asked?: Asked): Promise<Daemon>
  /** This computer. */
  here(): string
  /** Whether a computer is known to be off. */
  isOff(machineId: string): boolean
}

export interface ChiefLine {
  /** Words may follow in some seconds: the line to this computer is opened, and its agents are asked for. */
  warm(): void
  /** Where the conversation of an agent of this computer is, read back until something of [read] is found. Undefined where it has none. */
  place(agentId: string, read: readonly string[]): Promise<Place | undefined>
  /** What an agent of this computer has open on its screen, looked for and waited for a moment: with no window and no dial nobody else looks. */
  asked(agentId: string): Promise<OpenQuestion | undefined>
  /** Undefined when that question is open no more: nothing was typed. */
  answer(agentId: string, answer: QuestionAnswer): Promise<Became | undefined>
  /** Words for an agent of this computer that has no pane: one in the cloud, or why there is none. */
  say(agentId: string, words: string): Promise<Became>
  /** What an agent does now on that computer, and what it was asked since then. Undefined while its computer cannot be asked. */
  look(machineId: string, agentId: string, since: number): Promise<Seen | undefined>
  stop(): void
}

const text = (value: unknown): string => typeof value === 'string' ? value : ''
const no = (reason: string): Became => ({ ok: false, reason })
const UNKNOWN: Became = { ok: false, reason: REASONS.unknown, unknown: true }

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

  /** [act] on the line to this computer: one kept from before may have died since, so it is opened once more. */
  const here = async <T>(act: (line: Line) => Promise<T>): Promise<T> => {
    for (;;) {
      const machineId = deps.here(), isNew = !kept.has(machineId), one = lineTo(machineId)
      let line: Line | undefined
      try {
        line = await one.line
        return await act(line)
      } catch (error) {
        drop(machineId, one)
        if (isNew) throw error
      }
    }
  }

  return {
    warm() {
      here((line) => line.isOld ? line.list() : Promise.resolve()).catch(() => {})
    },
    async place(agentId, read) {
      const { placeOf } = await import('./chiefPlace.js')
      return here(async (line) => {
        // It may be in another conversation since it was listed.
        await line.list()
        const row = await line.row(agentId)
        return row && placeOf(row, read, { ask: (type, payload) => line.ask(type, payload), screen: async () => (await inspect(line, row)).screen })
      })
    },
    async asked(agentId) {
      let done!: (open: OpenQuestion | undefined) => void
      const asked = new Promise<OpenQuestion | undefined>((resolve) => { done = resolve })
      const hear: Asked = (id, payload) => {
        if (id === agentId && text(payload.requestId)) done({ requestId: text(payload.requestId), questions: Array.isArray(payload.questions) ? payload.questions : [], permission: payload.permission !== undefined, ...(payload.queued === true && { queued: true }) })
      }
      const timer = setTimeout(() => done(undefined), SOON_MS)
      // A daemon tells the open questions with their words as a line opens, and a watch that one was asked, without them.
      const lines: Array<Promise<Daemon>> = [], open = (): Promise<Daemon> => {
        const line = deps.open(deps.here(), hear)
        lines.push(line)
        return line
      }
      try {
        open().then((line) => line.watch?.([agentId], (_id, { type }) => { if (type === 'commander_question') open().catch(() => {}) })).catch(() => {})
        return await asked
      } finally {
        clearTimeout(timer)
        for (const line of lines) line.then((one) => one.close(), () => {})
      }
    },
    async answer(agentId, answer) {
      // Its keys may have gone when the line breaks: nothing is asked twice.
      try {
        const { ok, error, detail } = await (await lineTo(deps.here()).line).ask('question_response', { agentId, ...answer }, ANSWER_MS)
        if (ok === true) return { ok: true, held: false }
        if (error === 'STALE_QUESTION') return undefined
        // The core's own sentence, fixed there (lib/questionController.ts). With no error it said nothing of the answer.
        return error === undefined ? UNKNOWN : no(text(detail) || REASONS.refused)
      } catch {
        return UNKNOWN
      }
    },
    async say(agentId, words) {
      const row = await here(async (line) => { await line.list(); return line.row(agentId) })
      if (row?.location === 'cloud') {
        try {
          const answer = await (await lineTo(deps.here()).line).ask('cloud_send', { agentId, text: words }, 60_000)
          return typeof answer.error === 'string' ? no(text(answer.detail) || REASONS.refused) : { ok: true, held: false }
        } catch {
          return UNKNOWN
        }
      }
      if (row) return no(row.status === 'offline' ? REASONS.stopped : REASONS.refused)
      return no(await here((line) => stoppedRow(line, agentId)) ? REASONS.stopped : REASONS.gone)
    },
    async look(machineId, agentId, since) {
      if (deps.isOff(machineId)) return undefined
      const one = lineTo(machineId)
      try {
        return await look(await one.line, agentId, since)
      } catch {
        // It is asked again soon, on a new line.
        drop(machineId, one)
        return undefined
      }
    },
    stop() { for (const [machineId, one] of kept) drop(machineId, one) },
  }
}

/** The windows' read of an agent's screen (agentClient/commands.ts `inspect`): it closes nothing. No screen for one that is
 *  not the one listed any more. */
async function inspect(line: Line, { id, sessionId, createdAt, location }: Row): Promise<{ screen: Screen; coming?: boolean }> {
  // It has none.
  if (location === 'cloud') return { screen: undefined }
  const { activity, inputUnderWay } = await line.ask('agent_close', { agentId: id, sessionId: sessionId ?? '', createdAt: createdAt ?? '', mode: 'inspect' })
  return { screen: activity as Screen, coming: inputUnderWay === true }
}

async function look(line: Line, agentId: string, since: number): Promise<Seen> {
  let row = await line.row(agentId), seen = row && await inspect(line, row)
  if (!seen?.screen) {
    // In another conversation since it was listed, or gone.
    await line.list()
    row = await line.row(agentId)
    seen = row && await inspect(line, row)
  }
  const stopped = row ? undefined : await stoppedRow(line, agentId), sessionId = (row ?? stopped)?.sessionId
  const told = sessionId ? await asksSince(line, sessionId, since) : undefined
  const screen = seen?.screen, state = !row ? (stopped ? 'stopped' : 'gone') : screen === 'needs_input' ? 'waits' : screen === 'idle' ? 'rests' : screen === 'draft' ? 'draft' : 'working'
  return { state, ...(state === 'working' && screen !== 'working' && { isUnread: true as const }), ...(seen?.coming && { coming: true }), ...told }
}

/** The prompts of a conversation since then, and whether it was read back to before that, as its computer's search index has them, each with its time: one taken in the
 *  middle of a turn too. Undefined where it has none of that conversation. */
async function asksSince(line: Line, sessionId: string, since: number): Promise<{ asked: Array<{ ask: string; at?: number }>; isPart?: true } | undefined> {
  const asked: Array<{ ask: string; at?: number }> = []
  let before: number | undefined, isPart = true
  for (let page = 0; page < TAIL_PAGES; page++) {
    const { rows, hasMore, now } = await line.ask('session_tail', { sessionId, maxChars: page === 0 ? TAIL_CHARS : TAIL_PAGE_CHARS, ...(before !== undefined && { beforeTurn: before }) })
    if (!Array.isArray(rows)) return undefined
    // By its own clock, put to this one's.
    const ahead = typeof now === 'number' ? now - Date.now() : 0
    let isAllSince = rows.length > 0
    for (const { ask, at } of rows as Array<{ ask?: unknown; at?: unknown }>) {
      const when = typeof at === 'number' ? at - ahead : undefined
      if (when === undefined || when < since) isAllSince = false
      if (when !== undefined && when < since) isPart = false
      if (text(ask) && (when === undefined || when >= since)) asked.push({ ask: text(ask), ...(when !== undefined && { at: when }) })
    }
    before = (rows[0] as { turn?: number } | undefined)?.turn
    if (!isAllSince || hasMore !== true || typeof before !== 'number') break
  }
  return { asked, ...(isPart && { isPart }) }
}

/** An agent that is in no list of the live, where it is only stopped. */
async function stoppedRow(line: Line, agentId: string): Promise<Row | undefined> {
  const { agents } = await line.ask('agents_list', { includeStopped: true })
  return Array.isArray(agents) ? (agents as Row[]).find((agent) => agent?.id === agentId) : undefined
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
