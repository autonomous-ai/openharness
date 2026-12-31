/**
 * How much is kept of words said to an agent that are not the person's: of another agent's, who sent them and how they begin;
 * of a program's, one line. What is cut is kept nowhere. And how a line is put right that was taken for the person's, which
 * each computer does alike, by the line that tells of it (kept.ts `add`).
 */
import { cutText } from '../../lib/cleanText.js'
import type { KeptLine } from './kept.js'

/** Of another agent's words, past its header. */
const WORDS_MAX = 500
/** Of a program's: more than again.ts knows a prompt by. */
const LINE_MAX = 200
const MORE = ' …'
/** Who sent it, as its first line says (messages/model.ts `header`, messages/tell.ts, Claude Code's own tags). */
const HEADER = /^(?:\[[^\]\n]{1,1200}\]|<[^>\n]{1,1200}>)\s*/
/** The note on the agent's tab, which stands before the first message there (messages/model.ts). */
const NOTE = /^\[Harness\] Agent Messages are on in /
const MESSAGE = /^\[m[0-9a-z]{7} from /m
/** The id of the message that [text] is, as it is kept; undefined for other words. */
export const messageIn = (text: string): string | undefined => /^\[(m[0-9a-z]{7}) from /.exec(text)?.[1]
/** What a line says that tells of an answer pressed by another agent, where that is found only after it was written. */
export const PRESSED = '[another agent pressed that answer]'
/** The same of a program's words, where those are kept of another agent, which had the conversation before. */
export const PROGRAMS = '[a program wrote what is told of here]'
/** The most lines that one tells of, and so many that began alike are looked at: the newest. */
export const BACK_MOST = 20

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The first [max] of [text], in whole words. What was cut so before stays as it is. */
function begins(text: string, max: number): string {
  if (text.length <= max + MORE.length) return text
  const cut = cutText(text, max), end = /\s/.test(text[cut.length]!) ? cut.length : cut.search(/\s\S*$/)
  // One word that is most of it, a link, is cut in its middle.
  return `${cut.slice(0, end > max / 2 ? end : cut.length).trimEnd()}${MORE}`
}

/** What is kept of a program's words. */
export const programWords = (text: string): string => begins(oneLine(text), LINE_MAX)

/** What is kept of another agent's. */
export function agentWords(text: string): string {
  const at = NOTE.test(text) ? Math.max(0, text.search(MESSAGE)) : 0, header = HEADER.exec(text.slice(at))?.[0] ?? ''
  return `${header}${begins(text.slice(at + header.length), WORDS_MAX)}`
}

type Line = Omit<KeptLine, 'n'>

/** [line] as it is kept of a program, or of whoever wrote it that is not the person. */
export function shortened<L extends Line>(line: L): L {
  const text = line.program ? programWords(line.text) : agentWords(line.text)
  return { ...line, text, ...(oneLine(text) === oneLine(line.text) ? {} : { cut: true as const }) }
}

/** [line], taken for the person's until [by] told that it is not: an answer that another agent pressed, or a program's words.
 *  They stay whole: that they are not the person's may be the mistake. */
export function takenBack<L extends Line>(line: L, by: Pick<KeptLine, 'text' | 'd'>): L {
  return line.from === 'person' ? { ...line, from: 'other', ...(by.text === PRESSED ? {} : { program: true }), ...(by.d && { d: true }) } : line
}
