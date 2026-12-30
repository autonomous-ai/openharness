/**
 * What of an agent's or a person's words goes to a model that others run (Talk and Ideas, part 14, 9): every key masked, no code, and at
 * most a few sentences of one message. Chief speaks and needs no code; the less goes out, the less can slip through a mask that does
 * not know a key's form. What is cut is said to be cut, so that the model does not tell half a thing as the whole of it.
 */
import { redact } from '../listen/redact.js'
import { nearest } from '../listen/search.js'

/** A message, as a model of others reads it: about five sentences. */
export const OTHERS_LETTERS = 500
/** What an agent ran: its first words. */
export const RAN_LETTERS = 160
export const CODE_LEFT_OUT = '[code left out]'
export const CUT_END = '[the rest is cut]'
export const CUT_START = '[the start is cut]'
export const CUT_MIDDLE = '[the middle is cut]'
/** Less of a start than this says nothing of what is asked. */
const START_LEAST = 40

const FENCED = /^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*(?:```|~~~)[ \t]*$|(?![\s\S]))/gm
const INDENTED = /^(?: {4}|\t)/
/** A line of a list, which an indent nests, and never code. */
const LISTED = /^\s*(?:[-*+•]|\d+[.)])\s/
/** What a line of code has, and a sentence has not. */
const CODE = [
  /[;{}]\s*$/, /=>|::|->|!==?|===?|&&|\|\|/,
  /^\s*(?:import|export|const|let|var|function|def|class|return|async|await|public|private|fn|func|package|#include|SELECT|INSERT|UPDATE|DELETE|if\s*\(|for\s*\(|while\s*\()/,
  /\b[\w.]+\([^)]*\)\s*[;{]?\s*$/, /^\s*[$#>] \S/, /<\/?[a-z][\w-]*(?:\s[^>]*)?>/i, /^\s*[)\]}]+[;,]?\s*$/,
]
const isCode = (line: string): boolean => !LISTED.test(line) && CODE.some((one) => one.test(line))

/** [text] with every fenced block, and every indented one whose lines read as code, left out. */
function withoutCode(text: string): string {
  const lines = text.replace(FENCED, CODE_LEFT_OUT).split('\n'), kept: string[] = []
  for (let i = 0; i < lines.length;) {
    if (!INDENTED.test(lines[i]) || !lines[i].trim()) { kept.push(lines[i++]); continue }
    let end = i
    while (end < lines.length && INDENTED.test(lines[end]) && lines[end].trim()) end++
    const block = lines.slice(i, end)
    if (block.filter(isCode).length * 2 >= block.length) kept.push(CODE_LEFT_OUT)
    else kept.push(...block)
    i = end
  }
  return kept.join('\n')
}

/** Where sentences end in [text]: after a mark and a space, or a line's end. */
const ENDS = /[.!?…](?=\s)|\n/g

const ASKS = /\?(?=[\s"')\]]|$)/g
/** Where each sentence of [text] ends. */
const endsIn = (text: string): number[] => [...text.matchAll(ENDS)].map((one) => one.index! + 1)
/** Whether [text] asks something: a question mark that ends a word, not one of a link. */
export const asksIn = (text: string): boolean => [...text.matchAll(ASKS)].length > 0

/** [text]'s start in [room]: to a sentence's end where that keeps most of the room, or else to a word's. "Done. [the rest is cut]" keeps
 *  nothing of what was done. */
function head(text: string, room: number): string {
  const to = endsIn(text).filter((at) => at <= room && at >= Math.ceil(room * 2 / 3)).at(-1)
  return to !== undefined ? text.slice(0, to).trim() : text.slice(0, room + 1).replace(/\s\S*$/, '')
}
/** [text]'s end in [room], the same way. */
function tail(text: string, room: number): string {
  const from = endsIn(text).find((at) => text.length - at <= room && text.length - at >= Math.ceil(room * 2 / 3) && text.slice(at).trim())
  return from !== undefined ? text.slice(from).trim() : text.slice(-room).replace(/^\S*\s/, '')
}

/** [text] at most [most] letters, and the cut said. Of one that [asks], its question whole, and before it as much of its start as there
 *  is room for: what it asks, and what of. Only where the question fills the room is the start cut. */
function cut(text: string, most: number, asks: boolean): string {
  if (text.length <= most) return text
  if (!asks) return `${head(text, most - CUT_END.length - 1)} ${CUT_END}`
  // Its question: the sentence of its last question mark, with the questions just before it ("Should I open it tonight? Or wait?").
  const mark = [...text.matchAll(ASKS)].at(-1)?.index ?? text.length, before = [0, ...endsIn(text).filter((end) => end < mark)]
  let from = before.length - 1
  while (from > 0 && text.slice(before[from - 1], before[from]).trim().endsWith('?')) from--
  const at = before[from]!, question = text.slice(at).trim(), room = most - question.length - CUT_MIDDLE.length - 2
  return room >= START_LEAST ? `${head(text.slice(0, at).trim(), room)} ${CUT_MIDDLE} ${question}` : `${CUT_START} ${tail(text, most - CUT_START.length - 1)}`
}

/** What it came to stands at the top of an answer, and the words that they ask with may be a page below. */
const BEGINS = 240
/** How [text] begins, and where [words] stand nearest to one another in it, with what is around them. Not where one of them first comes
 *  up: a long report names the project at its top and its numbers a page below. Past [most] letters, where they stand alone. */
export function around(text: string, words: string, most = Infinity): string {
  const flat = text.replace(/\s+/g, ' ').trim(), { from, to } = nearest(flat.toLowerCase(), words.toLowerCase().split(/\s+/).filter(Boolean))
  const at = Math.max(0, from - 120), end = Math.min(flat.length, Math.max(at + 320, Math.min(to, at + 420) + 80))
  const shown = `${at > BEGINS ? `${flat.slice(0, BEGINS)} … ${flat.slice(at, end)}` : flat.slice(0, end)}${flat.length > end ? '…' : ''}`
  if (shown.length <= most) return shown
  const part = flat.slice(at, Math.min(end, at + most - 4))
  return `${at ? '… ' : ''}${part}${at + part.length < flat.length ? '…' : ''}`
}

/** [text] as a model of others may be given it. [asks]: an agent's words that ask something, whose newest part is never cut. [near]: the
 *  words a search found it by, shown on one line where they stand (around). Masked, then the code out of the whole message, and only then
 *  flattened and cut: on one line no fence or indent is left to find code by, and a cut inside a block leaves no fence of it. */
export function outward(text: string, { most = OTHERS_LETTERS, asks = false, flat = false, near }: { most?: number; asks?: boolean; /** On one line. */ flat?: boolean; near?: string } = {}): string {
  const kept = withoutCode(redact(text)).trim()
  if (near !== undefined) return around(kept, near, most)
  return cut(flat ? kept.replace(/\s+/g, ' ') : kept, most, asks)
}
