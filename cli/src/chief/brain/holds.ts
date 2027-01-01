/**
 * Whether the lines of the page still hold. Think writes a project anew from what its agents say, and leaves a line beside the very message
 * that ended it: what was to be mended by the evening was still told as broken hours after it was mended, and of the 23 lines of a real page
 * eight were over (2026-12-30). So each line is held against what its agents said after it.
 *
 * Three quick answers name the message that comes closest and say whether it ends the line: they miss little, and take much for an end that is
 * none. So the line and that message alone are read again, three times and with some thought, and what all of those say is told to Think with
 * the message beside it. Think writes the page, and has the last word.
 */
import { errorKind } from '../../lib/log.js'
import type { ChiefAgent, ChiefMessage, Log, Reader, Trace } from '../types.js'
import { flat, quoted, withoutOrders } from './describe.js'
import { content, plain } from './heard.js'
import { ENDS_PROMPT, type Asking } from './look.js'
import type { Notes } from './notes.js'
import { bare, lineTime, sectionsOf, stamp, type Section } from './page.js'
import { failureOf, jsonIn, type Reasoning } from './reason.js'

const MINUTE = 60_000
/** So often a project is held against what was said since. */
const EVERY_MS = 5 * MINUTE
const VOTES = 3
/** Of each agent's newest messages so many are read, and those most like a line are shown with it. */
const READ = 400
const SHOWN = 6
const SHOWN_CHARS = 1_200
/** So many of those that are named are read again, by themselves. */
const NAMED = 2
const NAMED_CHARS = 2_500
/** The agents a project is known to be of: those of its newest lines. */
const AGENTS = 12

/** A line that is over, and the message that ended it. */
export interface Over { project: string; line: string; agent: ChiefAgent; message: ChiefMessage }
/** Something that was said, with the words in it that carry a meaning. */
export interface Said { agent: ChiefAgent; message: ChiefMessage; at: number; words: Words }
/** Which of the words that are looked for a message has, and how many it has in all. */
export interface Words { its: ReadonlySet<string>; size: number }

export interface HoldsOptions {
  reader: Pick<Reader, 'agent' | 'read'>
  notes: Pick<Notes, 'page'>
  ask: Pick<Asking, 'nears' | 'ends'>
  /** Whether that decision waits for them: a line that names it holds, whatever its agents say. */
  waits(decision: string): boolean
  nameOf(agent: ChiefAgent): string
  /** The agents of each project, by its name: kept over a restart by whoever opens this. */
  of: Record<string, string[]>
  /** Some are over, and Think can be told. */
  found(): void
  trace: Trace
  log: Log
  signal: AbortSignal
  now?: () => number
}

export interface Holds {
  /** [project] was written, from what each of these agents had said. */
  wrote(project: string, told: ReadonlyArray<{ agent: ChiefAgent; messages: ChiefMessage[] }>): void
  /** More may have been said since, up to the step [cause]. */
  look(cause?: string): void
  /** The lines that are over, stand on the page and were not told yet. */
  some(): Over[]
  told(over: readonly Over[]): void
  done(): Promise<void>
}

const isSaid = (m: ChiefMessage): boolean => m.from === 'agent' || m.from === 'person' || m.from === 'other'
const textOf = (m: ChiefMessage): string => (m.from === 'person' ? m.text : withoutOrders(m.text))
/** The words that `nearest` looks for with [line]. */
export const wordsOf = (line: string): string[] => content(bare(line))
/** All the words of some days' messages were tens of MB beside the messages. */
export function wordsIn(text: string, own: ReadonlySet<string>): Words {
  const all = new Set(content(text))
  return { its: new Set([...own].filter((word) => all.has(word))), size: all.size }
}
const keyOf = (project: string, line: string): string => `${plain(project)}\n${line}`

/** What was said from [after] on that is most like [line], [most] of it, oldest first. A word tells more the fewer messages have it, and one of a long
 *  message, which has many, tells less. The words of [all] are those of [line] at least (`wordsIn`). */
export function nearest(line: string, after: number, all: readonly Said[], most = SHOWN): Said[] {
  const count = new Map<string, number>()
  for (const { words } of all) for (const word of words.its) count.set(word, (count.get(word) ?? 0) + 1)
  const own = [...new Set(wordsOf(line))]
  const alike = ({ words }: Said): number => own.reduce((sum, word) => sum + (words.its.has(word) ? Math.log((1 + all.length) / count.get(word)!) : 0), 0) / (0.5 + words.size / 60)
  return all.filter((one) => one.at >= after).map((one) => ({ one, like: alike(one) })).filter(({ like }) => like > 0)
    .sort((a, b) => b.like - a.like).slice(0, most).map(({ one }) => one).sort((a, b) => a.at - b.at)
}

export function openHolds({ reader, notes, ask, waits, nameOf, of, found, trace, log, signal, now = Date.now }: HoldsOptions): Holds {
  let over: Over[] = []
  let running: Promise<void> | undefined
  /** Until when what was said has been held against each line, and when each project was looked at last. */
  const until = new Map<string, number>(), last = new Map<string, number>()
  const page = (): Section[] => sectionsOf(notes.page(), now())

  const thrice = (once: () => Promise<Reasoning>) => Promise.all(Array.from({ length: VOTES }, async (): Promise<{ out: string; ms: number; failed?: string }> => {
    const began = Date.now()
    try { const { text: out, ...run } = await once(); return { ...run, out } } catch (error) { return { out: '', ms: Date.now() - began, failed: failureOf(error) } }
  }))
  const isMute = (runs: ReadonlyArray<{ failed?: string }>): boolean => runs.every((run) => run.failed !== undefined)
  const who = ({ agent, message }: Said): string => (message.from === 'agent' ? nameOf(agent) : `${message.from === 'person' ? 'the person' : 'another agent'} to ${nameOf(agent)}`)

  /** False when the model gave no answer: that says nothing of the line, and it is asked another time. */
  const hold = async (project: string, line: string, all: readonly Said[], cause: string | undefined): Promise<boolean> => {
    const key = keyOf(project, line), its = `The line, on ${project}:\n${line.replace(/^\s*[-*•]\s*/, '')}`
    const near = nearest(line, Math.max((lineTime(line, now()) ?? 0) + MINUTE, (until.get(key) ?? 0) + 1), all)
    if (near.length) {
      const said = near.map((one, i) => `${i + 1}. [${stamp(one.at)}] ${who(one)}: ${flat(textOf(one.message), SHOWN_CHARS)}`)
      const quick = await thrice(() => ask.nears(`${its}\n\nWhat was said after it, oldest first:\n${said.join('\n')}`, signal))
      if (isMute(quick)) return false
      const named = new Map<Said, number>()
      for (const { out } of quick) {
        const answer = jsonIn(out), one = near[Number(answer?.message) - 1]
        if (answer?.over === true && one) named.set(one, (named.get(one) ?? 0) + 1)
      }
      for (const [one] of [...named].sort((a, b) => b[1] - a[1]).slice(0, NAMED)) {
        const text = `${its}\n\nThe message, ${who(one)}, ${stamp(one.at)}:\n${quoted(textOf(one.message).slice(0, NAMED_CHARS))}`
        const runs = await thrice(() => ask.ends(text, signal))
        if (isMute(runs)) return false
        const yes = runs.filter(({ out }) => jsonIn(out)?.over === true).length
        const isOver = yes === VOTES
        trace({
          kind: 'check', title: `${isOver ? 'Over' : 'Still so'}, on the page of ${project}: ${bare(line)}`, ...(cause && { from: [cause] }), agent: one.agent.id, in: text, prompt: ENDS_PROMPT, runs,
          code: [`${yes} of ${VOTES} say that this message ends it${isOver ? '. Think is told so, and writes the project again.' : ', and it takes all of them: it stays.'}`],
        })
        if (isOver) { over.push({ project, line, agent: one.agent, message: one.message }); break }
      }
    }
    if (all.length) until.set(key, Math.max(...all.map((one) => one.at)))
    return true
  }

  const project = async ({ project, lines }: Section, cause: string | undefined): Promise<boolean> => {
    const agents = of[plain(project)]!.flatMap((id) => reader.agent(id) ?? [])
    const own = new Set(lines.flatMap(wordsOf))
    const all = (await Promise.all(agents.map(async (agent) => (await reader.read(agent.id, { limit: READ })).filter(isSaid)
      .map((message): Said => ({ agent, message, at: Date.parse(message.at), words: wordsIn(message.text.slice(0, 2 * NAMED_CHARS), own) }))))).flat()
    const isWaiting = (line: string): boolean => (line.match(/\bd\d+(?:-\w+)?\b/g) ?? []).some(waits)
    return (await Promise.all(lines.filter((line) => !isWaiting(line)).map((line) => hold(project, line, all, cause)))).every(Boolean)
  }

  const every = async (cause: string | undefined): Promise<void> => {
    const sections = page(), here = new Set(sections.flatMap((s) => s.lines.map((line) => keyOf(s.project, line))))
    for (const key of until.keys()) if (!here.has(key)) until.delete(key)
    for (const s of sections) {
      const name = plain(s.project)
      if (!of[name]?.length || now() - (last.get(name) ?? -Infinity) < EVERY_MS) continue
      last.set(name, now())
      const isAnswered = await project(s, cause)
      if (signal.aborted) return
      if (some().length) found()
      if (!isAnswered) return
    }
  }

  const some = (): Over[] => {
    const here = new Set(page().flatMap((s) => s.lines.map((line) => keyOf(s.project, line))))
    return over = over.filter((one) => here.has(keyOf(one.project, one.line)))
  }

  return {
    wrote(project, told) {
      const sections = page(), names = new Set(sections.map((s) => plain(s.project))), its = sections.find((s) => plain(s.project) === plain(project))
      for (const name of Object.keys(of)) if (!names.has(name)) delete of[name]
      if (!its) return
      // A line ends with the minute of the message it comes from, and has many of its words: a third at least of 70 real ones, where another
      // of that minute had a quarter at most.
      const from = its.lines.flatMap((line) => {
        const at = lineTime(line, now()), words = new Set(content(bare(line)))
        const said = told.flatMap(({ agent, messages }) => messages.filter((m) => isSaid(m) && Math.floor(Date.parse(m.at) / MINUTE) * MINUTE === at)
          .map((m) => ({ id: agent.id, both: new Set(content(m.text).filter((word) => words.has(word))).size })))
        const [best] = said.sort((a, b) => b.both - a.both)
        return best && best.both * 3 >= words.size ? [best.id] : []
      })
      of[plain(project)] = [...new Set([...from, ...(of[plain(project)] ?? [])])].slice(0, AGENTS)
    },
    look(cause) {
      running ??= every(cause).catch((error: unknown) => { if (!signal.aborted) log(`[chief] think: whether the page still holds could not be told (${errorKind(error)})`) }).finally(() => { running = undefined })
    },
    some,
    told(these) { over = over.filter((one) => !these.includes(one)) },
    done: async () => { await running },
  }
}
