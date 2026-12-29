/** An agent's conversation as its computer's history reader answers it (`session_get`), as Chief keeps it: what was said
 *  to it, what it said and asked, and each call it made in one line. Never a result, a thought or a picture. */
import type { HistoryEvent } from '../../agentClient/model.js'
import { quotaStop } from '../../cable/quotaStop.js'
import { cutText } from '../../lib/cleanText.js'
import { toolText } from '../../lib/sessionSearch/turns.js'
import type { ChiefMessage } from '../types.js'
import { authorOf } from './authors.js'
import type { Turn } from './dates.js'
import { redact } from './redact.js'

/** The most one message is: past it, its start and its end. */
export const MESSAGE_MAX = 8_000
const START = 5_000
const END = MESSAGE_MAX - START
const GAP = '\n…\n'
/** Read of a longer one: its keys are looked for in what may be kept, and a margin past it. */
const SCANNED = 16_000
/** A call that says what to ask later holds the prompt itself, to know it by when it comes (computer.ts). */
const SCHEDULES = /cron|schedule|wakeup|trigger|remind/i
const LINE_MAX = 600

/** A message that has no number yet. */
export interface Said {
  from: ChiefMessage['from']
  text: string
  cut?: true
  /** Of `other`: a program's, a hook's or a schedule's, not an agent's. */
  program?: true
  /** A prompt as the engine has it, to find its time and its author by. Never kept. */
  prompt?: string
  /** It answers a question on the agent's screen, by its words or a choice. */
  answers?: true
  /** Not as its history has it, so never matched against that (kept.ts). */
  aside?: true
}

/** A question as an agent asks it. `text` is its words with each choice on a line of its own (`- …`), as it is kept. */
export interface Asked { words: string; options: string[]; text: string }

/** What its turn stands at: a call with no result yet, and the question it asks when it is one. */
export interface Standing { id: string; call: string; asked?: Asked }

/** [text] as it is kept: no key in it, and its start and its end when it is long. Null for nothing. */
export function keptText(text: string): { text: string; cut?: true } | null {
  const long = text.length > SCANNED * 2
  const clean = redact(long ? cutText(text, SCANNED) : text).trim()
  if (!long && clean.length <= MESSAGE_MAX) return clean ? { text: clean } : null
  const end = long ? redact(text.slice(-SCANNED)).trim() : clean
  return { text: `${cutText(clean, START)}${GAP}${end.slice(-END).replace(/^[\uDC00-\uDFFF]/, '')}`, cut: true }
}

const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The input's strings with no key in them, before any of them is cut: half a key is no shape a mask knows. */
function safeInput(input: unknown): unknown {
  if (typeof input === 'string') return redact(input)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value]))
}

/** The prompt [input] hands to a schedule, on one line; null when [tool] sets none. */
function scheduledPrompt(tool: string, input: unknown): string | null {
  const prompt = string(record(input).prompt)
  return prompt && SCHEDULES.test(tool) ? oneLine(redact(prompt.replace(/\n…\[truncated\]$/, ''))) : null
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
    const words = string(question.question) || string(question.prompt) || string(question.q) || string(question.header)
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

/** A turn as the search index has it: what was asked, what was said and called, without the order of the last two. */
export function saidInTurn({ ask, answer, tools }: Turn): Said[] {
  const said: Said[] = [], author = authorOf(ask), words = author && keptText(author.text), text = keptText(answer)
  if (author && words) said.push({ from: author.from, ...words, aside: true, prompt: ask, ...(author.program ? { program: true } : {}) })
  for (const call of tools.split('\n').filter(Boolean)) said.push({ from: 'tool', text: cutText(oneLine(redact(call)), LINE_MAX), aside: true })
  if (text) said.push({ from: 'agent', ...text, aside: true })
  return said
}

/** What the person wrote as they refused a call (Claude Code: `… the user said:`). */
const REFUSED_WITH = /\bthe user said:\s*([\s\S]+?)(?:\n\nNote: The user's next message|$)/
const FAILED = /^API Error\b/

/** [events] oldest first, as messages; and what the last turn stands at. */
export function saidIn(events: readonly HistoryEvent[], now: number): { said: Said[]; standing?: Standing } {
  const said: Said[] = []
  const calls = new Map<string, { tool: string; input: unknown }>()
  const add = (from: Said['from'], text: string, more: Partial<Said> = {}): void => {
    const kept = keptText(text)
    if (kept) said.push({ from, ...kept, ...more })
  }
  for (const { type, payload = {} } of events) {
    if (type === 'user_message') {
      const prompt = string(payload.content), author = authorOf(prompt)
      if (author) add(author.from, author.text, { prompt, ...(author.program ? { program: true } : {}) })
      else if (Array.isArray(payload.images) && payload.images.length) add('person', '[a picture]', { prompt })
    } else if (type === 'text_delta') {
      const text = string(payload.content)
      add(FAILED.test(text) || quotaStop(text, now) ? 'harness' : 'agent', text)
    } else if (type === 'tool_start') {
      const tool = string(payload.tool), id = string(payload.id)
      calls.set(id, { tool, input: payload.input })
      const question = QUESTION_TOOLS.has(tool) ? questionIn(payload.input) : null
      if (question) add('agent', question.text)
      else said.push({ from: 'tool', text: toolLine(tool, payload.input) })
    } else if (type === 'tool_end') {
      const id = string(payload.id), output = string(payload.output), call = calls.get(id)
      calls.delete(id)
      const answer = call && QUESTION_TOOLS.has(call.tool) ? answerIn(output) : payload.isError === true ? REFUSED_WITH.exec(output)?.[1] : null
      if (answer) add('person', answer, { answers: true })
    }
  }
  const last = [...calls].at(-1)
  if (!last) return { said }
  const [id, { tool, input }] = last
  const asked = QUESTION_TOOLS.has(tool) ? questionIn(input) : null
  return { said, standing: { id, call: toolLine(tool, input), ...(asked ? { asked } : {}) } }
}
