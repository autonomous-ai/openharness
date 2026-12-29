/**
 * Whether a question to the person still waits, after more was said to its agent or by it. A later word is no answer by
 * itself: they wrote to an agent about two other things, it worked on, and its question waited an hour while Chief said
 * that nothing waits (2026-12-29).
 */
import type { ChiefMessage, Decision, Reader } from '../types.js'
import { alike } from './check.js'
import { quoted, shown } from './describe.js'
import { stamp } from './page.js'

const THEIRS_CHARS = 2_000
const ITS_CHARS = 700
/** Of what was said since, so much is read at once. */
export const PART = 25
/** A question may wait for days while its agent works on. */
const SINCE = 20_000

/** All that was written after message [n] of an agent's, oldest first. [isFresh]: with what it writes at this moment. */
export const writtenSince = (reader: Pick<Reader, 'agent' | 'read'>, agent: string, n: number, isFresh = false): Promise<ChiefMessage[]> =>
  reader.read(agent, { after: n, ...(!isFresh && { before: (reader.agent(agent)?.last ?? n) + 1 }), limit: SINCE })

const REQUEST = /\b(?:let me know|your call|up to you|(?:please|could you|can you) (?:confirm|decide|choose|pick|tell|send|say|approve|check|answer)|tell me (?:which|whether|if|when|what|how)|wait(?:ing)? (?:for|on) you(?:r)?|needs? you(?:r)?)\b/i
/** Whether an agent's message may ask the person for something. Code's guess, and a wide one: a look says whether it does. */
export function asks(text: string): boolean {
  const said = text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ')
  return /\?(?=[\s"'”’)*_]|$)/.test(said) || REQUEST.test(said)
}

/** Whether all that a message asks is [question] once more, in much the same words. */
export function asksSame(question: string, text: string): boolean {
  const all = (text.match(/[^.!?\n]+\?/g) ?? []).map((one) => one.trim())
  return all.length > 0 && all.every((one) => alike(question, one) >= 0.85)
}

const NEEDS_NOT = /\b(?:no longer (?:need|needs|needed|matters?|relevant|open)|never ?mind|(?:my|the|that|this) question (?:is|was|has been) (?:settled|answered|closed|moot|gone)|(?:ignore|forget|skip) (?:my|the|that) (?:last |earlier )?question|(?:do not|don['’]t) need (?:your|an) (?:answer|word|decision|yes) any ?more)\b/i
const TOOK = /\b(?:I(?:['’]ve| have|['’]ll| will)? (?:just |now )?(?:went|go|going|gone|took|take|taken|chose|choose|chosen|picked|pick|used|use|decided)|(?:went|going) with)\b/i
const letters = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
/** Words of an option that do not tell it from another. */
const ANY = new Set('and for from now off out the this that with use take keep put make let get have not yes'.split(' '))

/**
 * The agent's own message that makes its question moot beyond doubt: it says it no longer needs the answer, or that it took
 * one of its own options. What is not plain is for the model.
 */
export function settledItself(options: string[], since: ChiefMessage[]): { by: ChiefMessage; why: string } | undefined {
  for (const m of since) {
    if (m.from !== 'agent') continue
    if (NEEDS_NOT.test(m.text)) return { by: m, why: 'it says that it no longer needs the answer' }
    if (asks(m.text)) continue
    for (const said of m.text.split(/(?<=[.!;\n])\s*/)) {
      if (!TOOK.test(said)) continue
      const has = new Set(letters(said))
      const took = options.filter((o) => { const words = letters(o.replace(/^(?:yes|no)\s*[,:–-]\s*/i, '')).filter((w) => w.length > 2 && !ANY.has(w)); return words.length > 0 && words.every((w) => has.has(w)) })
      if (took.length === 1) return { by: m, why: `it says that it took "${took[0]}"` }
    }
  }
  return undefined
}

/** The question, the message it came from, and what was said since: all there is to judge by. [left]: so many were read
 *  before, and answer nothing. */
export function stillText({ name, decision: d, asked, since, left = 0 }: { name: string; decision: Pick<Decision, 'id' | 'question' | 'options'>; asked?: ChiefMessage; since: ChiefMessage[]; left?: number }): string {
  return [
    `The question, of the agent ${name}${asked ? `, asked ${stamp(asked.at)}` : ''}:\n${quoted([d.question, ...d.options.map((o, i) => `${i}: ${o}`)].join('\n'))}`,
    ...(asked ? [`The message it came from:\n${shown(asked, THEIRS_CHARS)}`] : []),
    `What was said since, oldest first${left ? `, without ${left} earlier messages that answer nothing` : ''}:\n${since.map((m) => shown(m, m.from === 'person' ? THEIRS_CHARS : ITS_CHARS)).join('\n')}`,
  ].join('\n\n')
}

export type Still = { is: 'open' } | { is: 'answered'; by: ChiefMessage; option?: number } | { is: 'moot'; by: ChiefMessage }

/**
 * What the model says of it, held to the messages: an answer is a message someone wrote to the agent since, and what makes
 * it moot is the agent's own. Whatever else it says, the question is open. Undefined when it says nothing that can be read.
 */
export function readStill(text: string, since: ChiefMessage[], options: string[]): { still: Still; why: string } | undefined {
  let said: { is?: unknown; message?: unknown; option?: unknown; why?: unknown }
  try { said = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as typeof said } catch { return undefined }
  if (typeof said?.is !== 'string') return undefined
  const why = typeof said.why === 'string' ? said.why.trim() : ''
  const by = since.find((m) => m.n === Number(String(said.message ?? '').replace('#', '')))
  const is = said.is.trim().toLowerCase()
  if (is === 'answered' && by && (by.from === 'person' || by.from === 'other')) {
    // By its number, or as a small model does, in its words.
    const named = options.findIndex((o) => o.trim().toLowerCase() === String(said.option ?? '').trim().toLowerCase())
    const option = named >= 0 ? named : /^\d+$/.test(String(said.option ?? '').trim()) ? Number(said.option) : -1
    return { still: { is: 'answered', by, ...(option >= 0 && option < options.length && { option }) }, why }
  }
  if (is === 'moot' && by?.from === 'agent') return { still: { is: 'moot', by }, why }
  return { still: { is: 'open' }, why }
}
