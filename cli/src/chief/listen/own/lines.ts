/**
 * What one new line of a conversation's file says, by the engine's own reader of a whole history. A line says it alone but
 * for what one before it set: an answer needs the call that asked. So the lines whose call has no result yet are kept, and
 * read again before each new one, and only what comes after what they alone say is new (56 recorded and made-up samples
 * read so say the same as the whole file, 2026-12-30). No engine's reader changes for it.
 */
import type { HistoryEvent } from '../../../agentClient/model.js'
import { agyMessagesToEvents } from '../../../engines/agy/normalizer.js'
import { ampMessagesToEvents, ampRecord } from '../../../engines/amp/normalizer.js'
import { messagesToEvents, stopHookContinuation } from '../../../engines/claude/normalize.js'
import { codexGoalOf, codexMessagesToEvents } from '../../../engines/codex/normalizer.js'
import { commandcodeMessagesToEvents } from '../../../engines/commandcode/normalizer.js'
import { copilotMessagesToEvents } from '../../../engines/copilot/normalizer.js'
import { cursorMessagesToEvents } from '../../../engines/cursor/normalizer.js'
import { grokMessagesToEvents } from '../../../engines/grok/normalizer.js'
import { museMessagesToEvents } from '../../../engines/muse/normalizer.js'
import { ompMessagesToEvents } from '../../../engines/omp/normalizer.js'
import { piMessagesToEvents } from '../../../engines/pi/normalizer.js'
import { epochMs } from '../../../lib/sessionSearch/externals/support.js'
import { copilotOwnLine, museOwnStream } from '../../../lib/transcriptReader.js'
import { isWord, lettingGo, saidIn, type Said, type Standing, type Word } from '../history.js'
import { scheduledIn } from './whose.js'

/** The most that is kept for the calls still open. The samples have 3 at once at most; one that never gets its result (an
 *  engine that was killed) stays, and each new line reads all that is kept again. */
export const OPEN_LINES = 64
export const OPEN_BYTES = 1024 * 1024

/** The most a time can be, in ms (ECMAScript). */
const TIME_MAX = 8.64e15

type History = (lines: string[]) => unknown[]
/** A cloud agent's conversation, as its service writes it here (cloud/service.ts `TranscriptMessage`). */
const cloudMessagesToEvents: History = (lines) => lines.flatMap((line) => {
  const message = JSON.parse(line) as { from?: unknown; text?: unknown } | null
  return typeof message?.text === 'string' ? [{ type: message.from === 'person' ? 'user_message' : 'text_delta', payload: { content: message.text } }] : []
})
const HISTORIES: Readonly<Record<string, History>> = {
  claude: messagesToEvents,
  // A sub-agent's own words stay out of its parent's, and its file unread.
  codex: (lines) => codexMessagesToEvents(lines, () => null),
  cursor: (lines) => cursorMessagesToEvents(lines, ''),
  grok: grokMessagesToEvents, agy: agyMessagesToEvents, copilot: copilotMessagesToEvents, pi: piMessagesToEvents, omp: ompMessagesToEvents,
  commandcode: commandcodeMessagesToEvents, muse: museMessagesToEvents, amp: ampMessagesToEvents, cloud: cloudMessagesToEvents,
}
/** The reader of [engine]'s whole history; undefined for one that keeps no file. */
export const historyOf = (engine: string): History | undefined => HISTORIES[engine]

/** When [line] was written, in ms, by its own field: one inside it may be a call's input, a file's or another's. Null when
 *  it tells none, as Cursor's never do. */
export function timeOf(engine: string, line: string): number | null {
  let row: Record<string, unknown> | null
  try { row = JSON.parse(line) as Record<string, unknown> | null } catch { return null }
  // `at` is what our own plugin for Amp writes (engines/amp/contract.ts), and our cloud service.
  const time = row?.timestamp ?? row?.recorded_at ?? row?.created_at ?? (engine === 'amp' || engine === 'cloud' ? row?.at : undefined)
  const ms = epochMs(time)
  return ms !== null && Math.abs(ms) <= TIME_MAX ? ms : null
}

/** A line that says one word in Claude Code's history, unless what came before hides it. */
const WORD = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '.' }] } })

/** Whether [line] of Codex's begins a turn of the person's or of another's, or ends one; undefined for any other line. A turn that
 *  was typed in is marked `user`, an editor's or an older version's has no mark, and `codex exec` marks its own,
 *  also in a conversation that the person began. One out of its queue is marked so, and not by whom it was put there. By a mark that
 *  is not known here it is another's. */
function codexTurn(line: string): 'person' | 'queue' | 'another' | 'over' | undefined {
  if (!/"(?:task_started|task_complete|turn_aborted)"/.test(line)) return undefined
  const { type, payload } = JSON.parse(line) as { type?: unknown; payload?: { type?: unknown; turn_attribution?: { turn_trigger?: unknown } | null } }
  if (type !== 'event_msg') return undefined
  if (payload?.type === 'task_complete' || payload?.type === 'turn_aborted') return 'over'
  if (payload?.type !== 'task_started') return undefined
  const trigger = payload.turn_attribution?.turn_trigger
  return trigger === 'queue' ? 'queue' : ['user', undefined, null].includes(trigger as string) ? 'person' : 'another'
}

/** Why a line is kept that has no open call: how the ones after it are read hangs on it. */
type Sets = 'hidden' | 'continued' | 'goal' | 'turn'
interface KeptLine { line: string; at: number; sets?: Sets }
interface Read { events: number; said: Said[]; standing?: Standing; open: string }

/** What is in [all] and not in [before], which it has in the same order. New words are not always the last: a prompt Amp
 *  queued stands before the calls of its turn once the turn ends. */
function added(before: readonly Said[], all: readonly Said[]): Said[] {
  let i = 0
  const found = all.filter((one) => {
    const had = before[i], isHad = had !== undefined && had.from === one.from && had.text === one.text
    if (isHad) i++
    return !isHad
  })
  // Had by other words now: then the last ones are the new ones.
  return i === before.length ? found : all.slice(before.length)
}

/** A sub-agent's line in its parent's file, as older Claude Code has them: its words are not the agent's. */
function isSidechain(line: string): boolean {
  if (!line.includes('"isSidechain"')) return false
  try { return (JSON.parse(line) as { isSidechain?: unknown } | null)?.isSidechain === true } catch { return false }
}

export class Lines {
  /** The last line held a command's call. */
  hasCalled = false
  /** The last line is of a turn that its engine marks as another's than the person's. */
  isAnothers = false
  /** It is one out of the engine's queue: another's too, unless it is known who put it there. */
  isQueued = false
  /** What a call in it has a schedule ask later. */
  scheduled: string[] = []
  /** The call that has no result yet, and the question it asks. */
  standing: Standing | undefined
  private kept: KeptLine[] = []
  private before: Read
  private readonly history: History
  /** Claude Code's reader leaves out a hook's line that is the first of all it is given: it is given a word before. */
  private readonly lead: string[]

  /** [session]: the conversation's id, for an engine that has others' lines in the same file. */
  constructor(private readonly engine: string, private readonly now: () => number, private readonly session: string) {
    this.history = HISTORIES[engine] ?? (() => [])
    this.lead = engine === 'claude' ? [WORD] : []
    this.before = this.readAll([])
  }

  /** Where the oldest line starts that the next ones are read with. */
  get since(): number | undefined { return this.kept[0]?.at }

  /** What [line], which starts at [at], says: no line for a command, only `hasCalled`. */
  read(line: string, at: number): Word[] {
    this.hasCalled = false
    this.scheduled = []
    if ((this.engine === 'muse' && !museOwnStream(line, this.session)) || (this.engine === 'copilot' && !copilotOwnLine(line)) || (this.engine === 'claude' && isSidechain(line))) return []
    const { before } = this
    let all: Read
    // One that is JSON and no record (`null`) breaks some of the readers.
    try { all = this.readAll([...this.kept, { line, at }]) } catch { return [] }
    const said = added(before.said, all.said)
    this.keep({ line, at }, all)
    this.standing = all.standing
    this.hasCalled = said.some(({ from }) => from === 'tool')
    this.scheduled = scheduledIn(said)
    this.isAnothers = this.engine === 'codex' && this.kept.some(({ sets }) => sets === 'turn')
    this.isQueued = this.isAnothers && this.kept.some(({ line: one, sets }) => sets === 'turn' && codexTurn(one) === 'queue')
    return said.filter(isWord)
  }

  private readAll(lines: readonly KeptLine[]): Read {
    const events = this.history([...this.lead, ...lines.map(({ line }) => line)]) as HistoryEvent[], open = new Map<string, unknown>(), letGo = lettingGo(open)
    let old: ReadonlySet<string> = new Set()
    for (const { type, payload = {} } of events) {
      old = letGo(type)
      // Antigravity's calls have no id: its reader counts them, from another start once a line is let go.
      const id = String(payload.id)
      if (type === 'tool_start') open.set(id, [this.engine === 'agy' ? '' : id, payload.tool, payload.input])
      else if (type === 'tool_end') open.delete(id)
    }
    return { events: events.length, ...saidIn(events, this.now(), this.engine === 'claude'), open: JSON.stringify([...open].map(([id, call]) => (old.has(id) ? [call, 'old'] : call))) }
  }

  /** Keeps [entry] if a later line needs it, and lets those go that none needs any more. */
  private keep(entry: KeptLine, all: Read): void {
    const was = this.kept, sets = this.setBy(entry.line, all.events > this.before.events)
    let kept = was.filter(({ sets: set }) => set === undefined || !this.isOver(set, entry.line, sets, all))
    if (all.open !== this.before.open) {
      kept = [...kept, { ...entry, sets }]
      // Every call that was open still is: each line kept is needed.
      if (!all.open.startsWith(this.before.open.slice(0, -1))) kept = this.needed(kept, all.open)
    }
    else if (sets) kept = [...kept, { ...entry, sets }]
    if (kept.length === was.length && kept.every((one, i) => one === was[i])) return
    const isTooMuch = (): boolean => kept.length > OPEN_LINES || kept.reduce((sum, { line }) => sum + line.length, 0) > OPEN_BYTES
    while (isTooMuch()) kept = kept.toSpliced(Math.max(0, kept.findIndex(({ sets: set }) => !set)), 1)
    this.kept = kept
    this.before = this.readAll(kept)
  }

  /** Those of [lines] without which the open calls would be others than [open]: the lines of the calls, and those with the
   *  result of another call of the same line. */
  private needed(lines: KeptLine[], open: string): KeptLine[] {
    let needed = lines
    for (const one of lines) {
      const without = needed.filter((other) => other !== one)
      if (!one.sets && this.readAll(without).open === open) needed = without
    }
    return needed
  }

  /** What [line] sets for those after it, if anything. [isTold]: it said something itself. */
  private setBy(line: string, isTold: boolean): Sets | undefined {
    if (this.engine === 'codex') return ['another', 'queue'].includes(codexTurn(line)!) ? 'turn' : codexGoalOf(line) === null ? undefined : 'goal'
    if (this.engine === 'amp') return ampRecord(line)?.t === 'turn_start' ? 'turn' : undefined
    if (this.engine !== 'claude') return undefined
    if (isTold) return line.includes('"attachment"') && stopHookContinuation(JSON.parse(line) as Record<string, unknown>) !== null ? 'continued' : undefined
    return line.includes('"user"') && this.isHiding([line]) ? 'hidden' : undefined
  }

  /** A prompt that Claude Code's reader hides (an auto-fix of its platform's), with all that follows until the person writes. */
  private isHiding(lines: string[]): boolean { return !saidIn(this.history([...lines, WORD]) as HistoryEvent[], this.now()).said.some(({ text }) => text === '.') }

  /** Whether what an earlier line set ends with [line], which [sets] something itself. */
  private isOver(set: Sets, line: string, sets: Sets | undefined, all: Read): boolean {
    if (set === 'goal') return sets === 'goal'
    if (set === 'turn') return this.engine === 'codex' ? codexTurn(line) !== undefined : sets === 'turn' || ampRecord(line)?.t === 'turn_end'
    if (set === 'continued') return all.events > this.before.events
    const opener = this.kept.find((one) => one.sets === 'hidden')!
    return sets === 'hidden' || !this.isHiding([opener.line, line])
  }
}
