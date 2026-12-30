/**
 * Every send to an agent, beside what was heard and what Chief had said before it, for the person to tell whether it was right (chief.md,
 * "Counting it"). Read from the talk's own lines, which hold all of it: nothing is kept twice. What the person says of one is a line of
 * marks.jsonl, on this computer. Code marks those that a person should look at; it never says that one was right.
 */
import type { Exchange } from './brain/brief.js'
import { afterYes, content, isYes, takesBackBefore } from './brain/heard.js'

/** `unknown`: nobody knows whether it arrived. */
export type Came = 'taken' | 'held' | 'failed' | 'unknown'
export type Doubt = 'unknown' | 'misheard' | 'not asked' | 'not their words' | 'from what Chief said' | 'others there' | 'taken back'
/** A line of talk.jsonl: the computer it was said at, and its number there. */
export type TalkRow = Exchange & { on: string; n: number }
export interface KeptSend {
  /** `<computer>:<line>:<which>`, as `harness chief counts sends right` takes it. */
  id: string
  at: string
  agent: string
  heard: string
  /** What Chief had said last before they spoke: a question, or an order read back. */
  before: string
  text: string
  decision?: string
  came: Came
  doubts: Doubt[]
  /** What the person said of it. */
  right?: boolean
}
/** A mark of a send, in marks.jsonl, is told from a mark of a step by this. */
export const SEND_MARK = 'send:'

/** What Chief adds to their words by itself (brain/deliver.ts). */
const FRAME = /(?:That is my answer to|What I said aloud to Chief:|Đây là câu trả lời cho) "[^]*?"(?=\s|$)/gu

/** Each send of [rows], the oldest first. [landed]: the end of one that was held, by its id. [marks]: what the person said of each, by its id. */
export function keptSends(rows: readonly TalkRow[], landed: ReadonlyMap<string, boolean>, marks: ReadonlyMap<string, boolean>): KeptSend[] {
  const said = new Map<string, string>(), last = new Map<string, KeptSend[]>(), all: KeptSend[] = []
  for (const row of [...rows].sort((a, b) => (a.t < b.t ? -1 : 1))) {
    const before = said.get(row.on) ?? ''
    // "Scratch that." right after it: what went is to be looked at.
    if (row.heard && takesBackBefore(row.heard)) for (const one of last.get(row.on) ?? []) if (!one.doubts.includes('taken back')) one.doubts.push('taken back')
    const these: KeptSend[] = []
    for (const [i, sent] of (row.sent ?? []).entries()) {
      // An end that the devices could not tell is written as that (brain/deliver.ts).
      const came: Came = (sent as { unknown?: true }).unknown ? 'unknown' : !sent.ok ? 'failed' : !sent.held ? 'taken' : !sent.id || !landed.has(sent.id) ? 'unknown' : landed.get(sent.id) ? 'taken' : 'failed'
      const text = sent.text ?? '', theirs = new Set(content(row.heard)), known = new Set([...theirs, ...content(before)])
      const words = content(text.replace(FRAME, ' '))
      // A yes alone is to what Chief had said; anything else, and its words there may be an agent's that Chief only quoted.
      const isBareYes = isYes(row.heard) && content(afterYes(row.heard)).length === 0
      const doubts: Doubt[] = [
        ...(came === 'unknown' ? ['unknown' as const] : []),
        ...(row.isDoubted ? ['misheard' as const] : []),
        ...(sent.decision && row.table !== sent.decision ? ['not asked' as const] : []),
        ...(words.some((word) => !known.has(word)) ? ['not their words' as const] : []),
        ...(!isBareYes && words.some((word) => known.has(word) && !theirs.has(word)) ? ['from what Chief said' as const] : []),
        ...(row.many ? ['others there' as const] : []),
      ]
      const id = `${row.on}:${row.n}:${i}`, right = marks.get(id)
      these.push({ id, at: row.t, agent: sent.agent, heard: row.heard, before, text, ...(sent.decision && { decision: sent.decision }), came, doubts, ...(right !== undefined && { right }) })
    }
    if (row.heard) last.set(row.on, these)
    all.push(...these)
    if (row.said) said.set(row.on, row.said)
  }
  return all
}

/** One the person should look at and has said nothing of. */
export const isToLookAt = (one: KeptSend): boolean => one.doubts.length > 0 && one.right === undefined

/** What a terminal may obey: controls, and the marks that turn the order of letters. */
const OBEYED = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
const escaped = (text: string): string => text.replace(OBEYED, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, '0')}`)
/** Quoted, and nothing in it moves a cursor or turns what follows. */
const quoted = (text: string): string => `"${escaped(text.replace(/["\\]/g, (one) => `\\${one}`))}"`

/** For them alone, on their own computer: their words and the agent's, quoted and escaped. */
export function sendsSaid(all: readonly KeptSend[]): string[] {
  return all.flatMap((one) => [
    `${escaped(one.id)}  ${new Date(one.at).toLocaleString()}  to ${escaped(one.agent)}  ${one.came}${one.doubts.length ? `  look at: ${one.doubts.join(', ')}` : ''}${one.right === undefined ? '' : one.right ? '  right' : '  wrong'}`,
    `  Chief had said: ${quoted(one.before)}`,
    `  Heard: ${quoted(one.heard)}`,
    `  Sent: ${quoted(one.text)}`,
  ])
}
