/**
 * The questions agents have open on their screens, on every computer, and what the person's word is as an answer to one
 * (devices/harness-pro/docs/chief.md, `chiefSend`).
 *
 * Chief answers what an agent asks, never what its engine does: a command, a tool, a plan, a limit that can be paid away.
 * The core marks the approvals it knows (`permission`), and not every one is known: Codex's `Allow the … MCP server to run
 * tool …?`, Claude Code's way out of plan mode and its `Add funds …` come as questions. So a question is answered only
 * where it is known for the agent's own.
 */

import { redact } from '../chief/listen/redact.js'
import type { OnScreen } from '../chief/types.js'

/** As the core shapes a question (engines/facets/screen.ts `ShapedQuestion`). */
interface Shaped { key: string; q: string; options: string[]; multi: boolean; canText?: true }

export interface OpenQuestion {
  requestId: string
  questions: readonly unknown[]
  /** It asks to be let do something, or its engine waits on a dialog of its own. */
  permission: boolean
  /** Asked while the agent works on (#5520): words reach it beside the question. */
  queued?: boolean
}

/** One an agent, the newest. Many more than wait at once; the one heard of longest ago goes first. */
const KEPT_MAX = 256
/** A question stands in the conversation, where Chief reads it, about a second before its screen is read. */
const SOON_MS = 3_000
/** What the core types into a question's own row (lib/questionController.ts, `freeTextKeys`). */
const TYPED_MAX_BYTES = 1_200
/** Codex's own questions end on it, and have no row to type in (0.149.0 to 0.180.0, engines/codex/__fixtures__). */
const CODEX_LAST = 'None of the above'

export class OpenQuestions {
  private readonly open = new Map<string, OpenQuestion>()
  private readonly waiting = new Map<string, Set<(question: OpenQuestion) => void>>()

  asked(agentId: string, question: OpenQuestion): void {
    this.open.delete(agentId)
    this.open.set(agentId, question)
    if (this.open.size > KEPT_MAX) this.open.delete(this.open.keys().next().value!)
    for (const told of this.waiting.get(agentId) ?? []) told(question)
  }

  /** What it has open, or is told of in the next moments. */
  async soon(agentId: string): Promise<OpenQuestion | undefined> {
    const known = this.open.get(agentId)
    if (known) return known
    const waits = this.waiting.get(agentId) ?? new Set()
    this.waiting.set(agentId, waits)
    let timer: NodeJS.Timeout | undefined
    let told = (_question: OpenQuestion): void => {}
    try {
      return await new Promise((resolve) => {
        told = resolve
        waits.add(told)
        timer = setTimeout(() => resolve(undefined), SOON_MS)
      })
    } finally {
      clearTimeout(timer)
      waits.delete(told)
      if (waits.size === 0) this.waiting.delete(agentId)
    }
  }

  /** The close of an older question leaves the newer one open. */
  closed(agentId: string, requestId: string): void {
    if (this.open.get(agentId)?.requestId === requestId) this.open.delete(agentId)
  }

  of(agentId: string): OpenQuestion | undefined {
    return this.open.get(agentId)
  }
}

/** An answer as `question_response` takes one that was read before it was given (lib/questionController.ts): the core types
 *  it only into this very question, and never into a permission. */
export interface QuestionAnswer {
  requestId: string
  answers: Record<string, string>
  expectedQuestions: Shaped[]
  selectedLabels: Record<string, string[]>
  freeTextKeys?: string[]
  allowPermissions: false
}

function shaped(question: unknown): Shaped | undefined {
  const { key, q, options, multi, canText } = (question ?? {}) as Record<string, unknown>
  if (typeof key !== 'string' || !key || typeof q !== 'string' || !q || !Array.isArray(options)
    || !options.every((option): option is string => typeof option === 'string' && option !== '')) return undefined
  return { key, q, options, multi: multi === true, ...(canText === true && { canText }) }
}

/** Of a question on a screen that is answered (services/devicesListener.ts), so much of its words and of the choice goes with the answer. */
export const ON_SCREEN_MAX = 1_000
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
/** [open] is the question that Chief read, with the choice that is to be picked in it. Its conversation and its screen have an id each for the same one,
 *  so its words tell too, as Chief reads them: with no key in them, and as many as were sent. */
export function isAsked(open: OpenQuestion, { id, text, option }: OnScreen): boolean {
  if (open.requestId === id) return true
  const all = open.questions.map(shaped), words = redact(all.map((one) => one?.q ?? '').join('\n')).trim()
  return flat(words.slice(0, ON_SCREEN_MAX)) === flat(text) && (option === undefined || all.some((one) => one?.options.some((label) => plain(redact(label)) === plain(option))))
}

/** A choice as it is said: agents mark the one they would take. */
const plain = (label: string): string => label.replace(/\s+/g, ' ').trim().replace(/ ?\(recommended\)$/i, '').toLowerCase()

/**
 * The person's word as the answer to [open], or why it is none: one of the question's own choices when [text] is just that,
 * otherwise all of it, in their words. A choice picked from "Yes, but not Europe yet" would drop the half that matters.
 */
export function answerTo(open: OpenQuestion, text: string): QuestionAnswer | { reason: string } {
  if (open.questions.length > 1) return { reason: 'It asks several things at once on its screen. That is answered at the keyboard.' }
  const asked = shaped(open.questions[0])
  if (!asked || asked.multi || !(asked.canText || open.queued || asked.options.at(-1) === CODEX_LAST)) {
    return { reason: 'What it asks on its screen is answered at the keyboard.' }
  }
  const { key, options, canText } = asked
  const given = { requestId: open.requestId, expectedQuestions: [asked], allowPermissions: false as const }
  const picked = options.find((label) => plain(label) === plain(text))
  if (picked !== undefined) return { ...given, answers: { [key]: picked }, selectedLabels: { [key]: [picked] } }
  if (!canText) return { reason: `It takes only one of its own answers on its screen: ${options.join(', ')}.` }
  // The core types no control character but a line's end.
  const typed = text.replace(/[\x00-\x09\x0b-\x1f\x7f]+/g, ' ').trim()
  if (Buffer.byteLength(typed) > TYPED_MAX_BYTES) return { reason: 'That is too long for the answer on its screen. Say it in fewer words.' }
  return { ...given, answers: { [key]: typed }, selectedLabels: { [key]: [] }, freeTextKeys: [key] }
}
