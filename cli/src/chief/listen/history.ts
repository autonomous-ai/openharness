/** An agent's conversation as its computer's history reader answers it (`session_get`), as Chief keeps it: what was said
 *  to it, what it said and asked, and each call it made in one line. Never a result, a thought or a picture; that the
 *  person sent one, or stopped it, or refused a call, stands in square brackets, as those are no words of theirs. */
import type { HistoryEvent } from '../../agentClient/model.js'
import { quotaStop } from '../../cable/quotaStop.js'
import { cutText } from '../../lib/cleanText.js'
import { toolText } from '../../lib/sessionSearch/turns.js'
import type { ChiefMessage } from '../types.js'
import { authorOf } from './authors.js'
import { redact, redactEnd, redactStart } from './redact.js'

/** The most one message is: past it, its start and its end. */
export const MESSAGE_MAX = 8_000
const START = 5_000
const END = MESSAGE_MAX - START
const GAP = '\n…\n'
/** Read of a longer one: its keys are looked for in what may be kept, and a margin past it. */
const SCANNED = 16_000
/** A call that says what to ask later holds the prompt itself, to know it by when it comes (own/whose.ts). */
const SCHEDULES = /cron|schedule|wakeup|trigger|remind/i
const LINE_MAX = 600

/** A message that has no number yet. */
export interface Said {
  from: ChiefMessage['from'] | 'tool'
  text: string
  cut?: true
  /** Of `other`: a program's, a hook's or a schedule's, not an agent's. */
  program?: true
  /** A prompt as the engine has it, to find its time and its author by. Never kept. */
  prompt?: string
  /** It answers a question on the agent's screen, by its words or a choice. */
  answers?: true
  /** What it told the person between two calls ([saidIn] `hasUpdates`). A Chief of before 2026-12-30 kept none, so no place is known by it. */
  update?: true
  /** Not as its history has it, so never matched against that (kept.ts). */
  aside?: true
}

/** What is told of a conversation: all but the commands that ran. */
export type Word = Said & { from: ChiefMessage['from'] }
export const isWord = (one: Said): one is Word => one.from !== 'tool'

/** A question as an agent asks it. `text` is its words with each choice on a line of its own (`- …`), as it is kept. */
export interface Asked { words: string; options: string[]; text: string }

/** What its turn stands at: a call with no result yet, and the question it asks when it is one. */
export interface Standing { id: string; call: string; asked?: Asked }

/** [text] as it is kept: no key in it, and its start and its end when it is long. Null for nothing. */
export function keptText(text: string): { text: string; cut?: true } | null {
  const long = text.length > SCANNED * 2
  const clean = (long ? redactStart(text, SCANNED) : redact(text)).trim()
  if (!long && clean.length <= MESSAGE_MAX) return clean ? { text: clean } : null
  const end = long ? redactEnd(text, SCANNED).trim() : clean
  return { text: `${cutText(clean, START)}${GAP}${end.slice(-END).replace(/^[\uDC00-\uDFFF]/, '')}`, cut: true }
}

const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** A call's input. Codex gives that of its own tools as the JSON text its model wrote. */
function inputOf(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return value
  try { return JSON.parse(value) } catch { return value }
}

/** The input's strings with no key in them, before any of them is cut: half a key is no shape a mask knows. */
function safeInput(input: unknown): unknown {
  if (typeof input === 'string') return redact(input)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value]))
}

/** The prompt [input] hands to a schedule, on one line; null when [tool] sets none. */
function scheduledPrompt(tool: string, input: unknown): string | null {
  const prompt = string(record(input).prompt)
  return prompt && SCHEDULES.test(tool) ? oneLine(redact(prompt.replace(CUT_SHORT, ''))) : null
}

/** How a schedule's call is kept: `<tool> asks: <prompt>`. */
export const SCHEDULED = ' asks: '

function toolLine(tool: string, input: unknown): string {
  const prompt = scheduledPrompt(tool, input)
  if (prompt) return `${oneLine(tool)}${SCHEDULED}${cutText(prompt, 2_000)}`
  return cutText(oneLine(redact(toolText(tool, safeInput(input)))), LINE_MAX)
}

/** The question [input] asks, no key in it; null when it asks nothing. */
export function questionIn(input: unknown): Asked | null {
  const raw = record(input)
  const questions = (Array.isArray(raw.questions) ? raw.questions : [raw]).map(record)
  const asked = questions.flatMap((question) => {
    const words = string(question.question) || string(question.prompt) || string(question.q) || string(question.title) || string(question.header)
    if (!words) return []
    const options = (Array.isArray(question.options) ? question.options : Array.isArray(question.choices) ? question.choices : [])
      .map((option) => ({ label: string(option) || string(record(option).label), about: string(record(option).description) })).filter((option) => option.label)
    return [{ words, options }]
  })
  const kept = keptText(asked.map(({ words, options }) =>
    [words, ...options.map(({ label, about }) => `- ${oneLine(label)}${about ? `: ${oneLine(about)}` : ''}`)].join('\n')).join('\n\n'))
  if (!kept) return null
  return {
    text: kept.text,
    words: redact(asked.map(({ words }) => words).join('\n')).trim(),
    // One question's choices are its answer's; of several, no one list is.
    options: asked.length === 1 ? asked[0].options.map(({ label }) => redact(oneLine(label))) : [],
  }
}

const QUESTION_TOOLS = new Set(['AskUserQuestion', 'request_user_input', 'request_user_input_async'])
const PLAN_TOOL = 'ExitPlanMode'
const APPROVE = 'Approve this plan?'
/** Where a computer cut a long input short (engines/claude/normalize.ts `MAX_OUTPUT`). */
const CUT_SHORT = /\n…\[truncated\]$/

/** What [tool] asks the person: a question of its own, or a plan to approve. Null when it asks nothing. */
function askedBy(tool: string, input: unknown): (Asked & { cut?: true }) | null {
  if (QUESTION_TOOLS.has(tool)) return questionIn(input)
  const plan = tool === PLAN_TOOL ? string(record(input).plan) : '', kept = plan && keptText(`${APPROVE}\n\n${plan.replace(CUT_SHORT, '\n…')}`)
  return kept ? { words: APPROVE, options: [], ...kept, ...(CUT_SHORT.test(plan) ? { cut: true } : {}) } : null
}

/** What the person chose or wrote, from the result of the call that asked: Claude Code's and OpenCode's sentence
 *  (`"<question>"="<answer>"`), Codex's JSON. Null when they answered nothing. */
function answerIn(output: string): string | null {
  const said = [...output.matchAll(/"="([\s\S]*?)"(?=[,.]|\s|$)/g)].map((match) => match[1])
  if (said.length) return said.filter(Boolean).join('\n') || null
  let parsed: unknown
  try { parsed = JSON.parse(output) } catch { return null }
  const found: string[] = []
  const walk = (value: unknown, key: string): void => {
    if (typeof value === 'string') { if (/answer|response|selected/i.test(key) && value.trim()) found.push(value) }
    else if (Array.isArray(value)) for (const item of value) walk(item, key)
    else for (const [name, item] of Object.entries(record(value))) walk(item, /answer|response|selected/i.test(key) && name !== 'question' ? key : name)
  }
  walk(parsed, '')
  return found.join('\n') || null
}

/** A turn as the index has it, a long one in several, each with its own time. */
export interface Turn { at: number; ask: string; answer: string; tools: string }

/** A turn as the search index has it: what was asked, what was said and called, without the order of the last two. */
export function saidInTurn({ ask, answer, tools }: Turn): Said[] {
  const said: Said[] = [], author = authorOf(ask), words = author && keptText(author.text), text = keptText(answer)
  if (author && words) said.push({ from: author.from, ...words, aside: true, prompt: ask, ...(author.program ? { program: true } : {}) })
  for (const call of tools.split('\n').filter(Boolean)) said.push({ from: 'tool', text: cutText(oneLine(redact(call)), LINE_MAX), aside: true })
  if (text) said.push({ from: 'agent', ...text, aside: true })
  return said
}

/** What Claude Code answers a call with that the person refused, or that they stopped it in, and what they wrote then. */
const REFUSED = /^The user doesn't want to (?:proceed with this tool use|(take this action right now))\./
const REFUSED_WITH = /\bthe user said:\s*([\s\S]+?)(?:\n\nNote: The user's next message|$)/
const APPROVED = /^User has approved\b/
const FAILED = /^API Error\b/

/** What the person did to [tool]'s call, by its result: their words, or the deed in brackets. Null: nothing. */
function doneTo(tool: string, output: string, isError: boolean): string | null {
  const answer = QUESTION_TOOLS.has(tool) ? answerIn(output) : tool === PLAN_TOOL && !isError && APPROVED.test(output) ? '[approved the plan]' : null
  if (answer || !isError) return answer
  const refused = REFUSED.exec(output)
  return refused && (REFUSED_WITH.exec(output)?.[1] ?? (refused[1] ? '[stopped it]' : '[refused this]'))
}

/** What the reader of Claude Code's history puts at the end of a thought it cut. */
const CUT_THOUGHT = '[truncated]'

/** Told the type of each event before it counts, lets those of [calls] go that get no result any more: the agent went on after the
 *  prompt that followed them, as one that was shut at a question and started again does. */
export function lettingGo(calls: Map<string, unknown>): (type: string | undefined) => ReadonlySet<string> {
  const old = new Set<string>()
  return (type) => {
    if (type === 'user_message') for (const id of calls.keys()) old.add(id)
    else if (type === 'text_delta' || type === 'tool_start') { for (const id of old) calls.delete(id); old.clear() }
    return old
  }
}

/**
 * [events] oldest first, as messages; and what the last turn stands at. [hasUpdates]: its engine is Claude Code, whose history has a
 * thought without its words, and with its words, as the same kind of block, what it tells the person between two calls: "The build is
 * green, now the docs." ("progress updates"). Chief knew nothing of a third of what agents told, the night's main news among it. A
 * thought that has its words all the same, of a model that is not Anthropic's, is cut for its length.
 * Calls that get no result any more are let go (`lettingGo`).
 */
export function saidIn(events: readonly HistoryEvent[], now: number, hasUpdates = false): { said: Said[]; standing?: Standing } {
  const said: Said[] = []
  const calls = new Map<string, { tool: string; input: unknown }>()
  const letGo = lettingGo(calls)
  const add = (from: Said['from'], text: string, more: Partial<Said> = {}): void => {
    const kept = keptText(text)
    if (kept) said.push({ from, ...kept, ...more })
  }
  for (const { type, payload = {} } of events) {
    letGo(type)
    if (type === 'user_message') {
      const prompt = string(payload.content), author = authorOf(prompt), hasPicture = Array.isArray(payload.images) && payload.images.length > 0
      if (author) add(author.from, `${author.text}${hasPicture && !author.text.includes('[Image') ? ' [a picture]' : ''}`, { prompt, ...(author.program ? { program: true } : {}) })
      else if (hasPicture) add('person', '[a picture]', { prompt })
    } else if (type === 'text_delta') {
      const text = string(payload.content)
      add(FAILED.test(text) || quotaStop(text, now) ? 'harness' : 'agent', text)
    } else if (type === 'thinking_delta') {
      const text = string(payload.content)
      if (hasUpdates && !text.endsWith(CUT_THOUGHT)) add('agent', text, { update: true })
    } else if (type === 'tool_start') {
      const tool = string(payload.tool), id = string(payload.id), input = inputOf(payload.input), asked = askedBy(tool, input)
      calls.set(id, { tool, input })
      if (asked) add('agent', asked.text, asked.cut ? { cut: true } : {})
      else said.push({ from: 'tool', text: toolLine(tool, input) })
    } else if (type === 'tool_end') {
      const id = string(payload.id), call = calls.get(id)
      calls.delete(id)
      const answer = doneTo(call?.tool ?? '', string(payload.output), payload.isError === true)
      if (answer) add('person', answer, { answers: true })
    }
  }
  const last = [...calls].at(-1)
  if (!last) return { said }
  const [id, { tool, input }] = last
  const asked = askedBy(tool, input)
  return { said, standing: { id, call: toolLine(tool, input), ...(asked ? { asked } : {}) } }
}
