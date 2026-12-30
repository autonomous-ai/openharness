/**
 * What of an agent's or a person's words goes to a model that others run (Talk and Ideas, part 14, 9): every key masked, no code, and at
 * most a few sentences of one message. Chief speaks and needs no code; the less goes out, the less can slip through a mask that does
 * not know a key's form. What is cut is said to be cut, so that the model does not tell half a thing as the whole of it.
 */
import { redact } from '../listen/redact.js'

/** A message, as a model of others reads it: about five sentences. */
export const OTHERS_LETTERS = 500
/** What an agent ran: its first words. */
export const RAN_LETTERS = 160
export const CODE_LEFT_OUT = '[code left out]'
export const CUT_END = '[the rest is cut]'
export const CUT_START = '[the start is cut]'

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

/** [text] at most [most] letters: whole sentences from its start, or with [keepsEnd] from its end, and the cut said. */
function cut(text: string, most: number, keepsEnd: boolean): string {
  if (text.length <= most) return text
  const room = most - (keepsEnd ? CUT_START : CUT_END).length - 1, ends = [...text.matchAll(ENDS)].map((one) => one.index! + 1)
  if (keepsEnd) {
    const from = ends.find((at) => text.length - at <= room && text.slice(at).trim())
    const kept = from !== undefined ? text.slice(from).trim() : text.slice(-room).replace(/^\S*\s/, '')
    return `${CUT_START} ${kept}`
  }
  const to = ends.filter((at) => at <= room).at(-1)
  const kept = to !== undefined ? text.slice(0, to).trim() : text.slice(0, room + 1).replace(/\s\S*$/, '')
  return `${kept} ${CUT_END}`
}

/** Whether [text] asks something: a question mark that ends a word, not one of a link. */
export const asksIn = (text: string): boolean => /\?(?=[\s"')\]]|$)/.test(text)

/** [text] as a model of others may be given it. [asks]: an agent's words that ask something, whose newest part is never cut. */
export function outward(text: string, { most = OTHERS_LETTERS, asks = false, flat = false }: { most?: number; asks?: boolean; /** On one line. */ flat?: boolean } = {}): string {
  const kept = withoutCode(redact(text)).trim()
  return cut(flat ? kept.replace(/\s+/g, ' ') : kept, most, asks)
}
