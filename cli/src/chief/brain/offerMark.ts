/**
 * An offer is a thing the model hands over, and no sentence that code guesses at: <offer code="…" to="Shop">Use the blue cover.</offer>, behind what it says. Only a
 * mark that is whole, alone, with the code of this talk and the name of one agent is an offer. The code stands at the end of each request and nowhere else: what an
 * agent, a page or a file has the model write is none. And no mark is said, shown or given to the model, however it is written.
 */
import { randomBytes } from 'node:crypto'

const LT = '(?:[<＜‹]|&(?:amp;)*(?:lt|#0*60|#x0*3c);?)', GT = '(?:[>＞›]|&(?:amp;)*(?:gt|#0*62|#x0*3e);?)', GAP = '[\\s\\u200b-\\u200d\\u2060\\ufeff]*'
const NAME = [...'offer'].join(GAP), BEGIN = `${LT}${GAP}${NAME}(?![\\p{L}\\p{N}])`, END = `${LT}${GAP}/${GAP}${NAME}(?![\\p{L}\\p{N}])`
/** To its own end, or to where the next mark begins, or to where the text breaks off. */
const REST = `(?:(?!${GT})[^<＜])*(?:${GT}|$|(?=[<＜]))`
const TAGS = new RegExp(`(?:${BEGIN}|${END})${REST}`, 'giu'), OPENS = new RegExp(`${BEGIN}${REST}`, 'giu')
const WHOLE = new RegExp(`${BEGIN}${REST}[^]*?(?:${END}${REST}|(?=<\\s*/?\\s*say\\s*>)|$)`, 'giu')
/** The first letters of a mark that is still being written. */
const BEGUN = new RegExp(`${LT}${GAP}/?${GAP}(?:o${GAP}(?:f${GAP}(?:f${GAP}(?:e${GAP}r?)?)?)?)?$`, 'iu')
/** As it has to stand. */
const STRICT = /^<offer\s+(?:code="([^"<>]*)"\s+to="([^"<>]*)"|to="([^"<>]*)"\s+code="([^"<>]*)")\s*>([^<>]*)<\/offer\s*>$/u

const until = (text: string, out: (text: string) => string): string => { for (let was = text, n = 0; ; n++) { const is = out(was); if (is === was || n > 20) return is; was = is } }

/** [text], as the model is given it: what it says stays, the marks in it go. One that goes may leave another behind. */
export const withoutTags = (text: string): string => until(text, (one) => one.replace(TAGS, ' '))
/** What the model wrote, or has written so far, with no offer in it: neither the mark nor what stands in it. */
export const withoutOffers = (text: string): string => until(text, (one) => one.replace(WHOLE, ' ').replace(TAGS, ' ')).replace(BEGUN, '')

export const newCode = (): string => randomBytes(4).toString('hex')
/** The last line of a request. The code stands in it as in the mark: named in words it is masked, as a secret of theirs is. */
export const codeLine = (code: string): string => `What they said to tell or ask one of their agents goes with tell. Where two agents fit, ask which; where it is for a person, tell nobody. Only what they did not think of themselves is an offer, with code="${code}"`
/** What is kept or shown of a run: no code, wherever it stands. */
export const withoutCode = (text: string, code: string): string => text.replaceAll(new RegExp(code, 'giu'), '…')

/** Marks that turn the reading round: they are read otherwise than they are said. */
const TURNS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
/** So long an offer is heard whole. */
const LONGEST = 160
export type Marked = { to: string; words: string } | 'broken'
/** What the model offers in [wrote]. 'broken': it has the code of this talk and is no whole offer. Undefined: it offers nothing, or that is not its own. */
export function markIn(wrote: string, code: string): Marked | undefined {
  const opens = wrote.match(OPENS) ?? []
  if (!opens.some((one) => one.includes(code))) return undefined
  const whole = opens.length === 1 ? wrote.match(WHOLE)?.map((one) => STRICT.exec(one.trim()))[0] : undefined
  if (!whole || (whole[1] ?? whole[4]) !== code) return 'broken'
  const to = (whole[2] ?? whole[3])!.trim(), words = whole[5]!.replace(TURNS, '').replace(/\s+/gu, ' ').trim()
  // A line that begins with such a mark is a command to a terminal, and no words for an agent.
  return to && words.length <= LONGEST && !words.includes(code) && /\p{L}.*\p{L}/u.test(words) && !/^[/!#\\`$@]/u.test(words) ? { to, words } : 'broken'
}
