/**
 * Chief's words for itself: `page.json`, what matters now, Think's (brain/page.ts); and how the person wants things done, in
 * their words. A rule is a line of `rules.jsonl` each time it is kept or dropped, on any computer of theirs (shared/
 * book.ts). `rules.md` is written from it, a rule a line, and is theirs to change: what they did there is taken up before
 * it is written again, and `rules.was` is how it was written last.
 */
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, readState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import { lookBack, type Asked } from './back.js'
import { PAGE_MOST, sectionsOf, type Left, type Section } from './page.js'
import type { Book, PageMarks } from '../shared/book.js'
import { ruleEnd } from './when.js'
import type { Log } from '../types.js'

/** All the rules together at most. */
export const NOTE_BYTES = 8 * 1024

export interface Notes {
  page(): string
  /** Written whole, with what is given of its marks (shared/book.ts); the others stay. Throws past 16 KB. */
  writePage(text: string, marks?: PageMarks): void
  marks(): PageMarks
  /** The projects with a line that Think was not given and has not written: another computer's. None before Think was given any. */
  unread(): Section[]
  /** Those that were written on two computers apart, both forms in one. */
  apart(): Section[]
  /** Think has these as they stand here, and with [isAll] no others; what comes back takes that back. */
  give(sections: Section[], isAll?: boolean): () => void
  /** Oldest first. */
  rules(): string[]
  /** False when it is there already, or there is no room for it. */
  addRule(words: string, until?: number): boolean
  /** Asked for by name. These still have a line in the book. */
  expired(): Array<{ rule: string; until: number }>
  /** By its number, from 1. The rule it was, if there was one. */
  dropRule(number: number): string | undefined
  /** What left it, out of the journal. */
  lookBack(asked: Asked): Promise<Left[]>
  /** Another computer's lines are in the file, or its page: what they say is so here too. */
  shared(): void
}

/** A line of `rules.jsonl`. */
interface Said { rule: string; kept?: boolean; w: string; until?: number }
/** The newest word on a rule, and since when it holds. */
interface Word extends Said { kept: boolean; since: string }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const keyOf = (rule: string): string => rule.toLowerCase()
const rulesIn = (text: string): Map<string, string> => new Map(text.split('\n').map((line) => oneLine(line.replace(/^\s*[-*]\s*/, ''))).filter((line) => line && !line.startsWith('#')).map((rule) => [keyOf(rule), rule]))
const textOf = (rules: string[]): string => rules.map((rule) => `- ${rule}\n`).join('')

export async function openNotes({ book, log, now = () => Date.now() }: { book: Book; log: Log; now?: () => number }): Promise<Notes> {
  const words = new Map<string, Word>()
  const read = (file: string): string | undefined => {
    const found = readState(join(book.folder, file), 'cache', (text) => text)
    if (found.state === 'unreadable') log('notes: the rules in the person\'s own file could not be read')
    return found.state === 'ok' ? found.value : undefined
  }
  book.unkept = (error) => log(`notes: what left the page could not be kept in the journal (${errorKind(error)})`)

  const holdsAt = (word: Word, time: number): boolean => word.kept && (word.until === undefined || time < word.until)
  const hear = ({ rule, kept = true, w, until }: Said): void => {
    const key = keyOf(rule), had = words.get(key)
    if (had && had.w >= w) {
      // An older word that comes late: it held from then on.
      if (had.kept && kept && w < had.since) had.since = w
      return
    }
    const since = had?.kept && kept && had.until === until ? had.since : w
    words.set(key, { rule, kept, w, since, until })
  }
  const holds = (rule: string): boolean => {
    const word = words.get(keyOf(rule))
    return word !== undefined && holdsAt(word, now())
  }
  const say = (rule: string, kept: boolean, until?: number): void => {
    hear(book.write('rules', { t: new Date(now()).toISOString(), rule, kept, ...(until !== undefined && { until }) }, words.get(keyOf(rule))?.w))
  }
  // The clock is read on every use, including in a session that was open before the end.
  const rules = (): string[] => {
    const time = now()
    return [...words.values()].filter((word) => holdsAt(word, time)).sort((a, b) => (a.since < b.since ? -1 : 1)).map(({ rule }) => rule)
  }

  /** What the person changed in the file themselves. */
  const takeUp = (): void => {
    const file = read('rules.md')
    // One that cannot be read, or is gone while an editor saves it, says nothing: every rule was dropped by it, everywhere.
    if (file === undefined) return
    const edited = rulesIn(file), was = rulesIn(read('rules.was') ?? '')
    for (const [key, rule] of edited) {
      // A saved copy of a line that has since ended cannot start it again.
      if (was.has(key) || words.get(key)?.kept) continue
      const end = ruleEnd(rule, now())
      if (end === undefined) say(redact(rule), true)
      else if (end !== 'unclear' && 'until' in end && end.until > now()) say(redact(rule), true, end.until)
    }
    for (const [key, rule] of was) if (!edited.has(key) && holds(rule)) say(rule, false)
  }
  const write = (): void => {
    const text = textOf(rules())
    if (text === read('rules.md') && text === read('rules.was')) return
    // What was said is in `rules.jsonl`. An editor may have the file open, which on Windows none is put in the place of: it is
    // written with the next word on a rule.
    try {
      for (const file of ['rules.md', 'rules.was']) atomicWriteFile(join(book.folder, file), text, 'cache')
    } catch (error) { log(`notes: the rules could not be written in the person's own file (${errorKind(error)})`) }
  }
  const hearAll = (): void => {
    takeUp()
    book.news('rules', (line) => hear(line as unknown as Said))
    write()
  }
  // What was dropped elsewhere meanwhile is known before the file is held against how it was.
  book.news('rules', (line) => hear(line as unknown as Said))
  hearAll()

  const marks = (): PageMarks => { const { read, of, told } = book.page() ?? {}; return { ...(read && { read }), ...(of && { of }), ...(told && { told }) } }
  /** The page with no key in it, also where it was written by a Chief that did not know that one. */
  let masked = { was: '', is: '' }
  const page = (): string => { const was = book.page()?.text ?? ''; if (was !== masked.was) masked = { was, is: redact(was) }; return masked.is }
  const sections = (): Section[] => sectionsOf(page(), now())
  const keyFor = ({ project }: Section): string => project.toLowerCase()
  let given: ReadonlyMap<string, readonly string[]> | undefined
  return {
    unread: () => (given === undefined ? [] : sections().filter((one) => one.lines.some((line) => !given!.get(keyFor(one))?.includes(line)))),
    apart: () => { const { apart = [] } = book.page() ?? {}; return apart.length ? sections().filter((one) => apart.includes(keyFor(one))) : [] },
    give(some, isAll) {
      const before = given
      given = new Map([...(isAll ? [] : given ?? []), ...some.map((one) => [keyFor(one), one.lines] as const)])
      return () => { given = before }
    },
    page,
    marks,
    lookBack: async (asked) => (await lookBack(book, asked)).map((one) => ({ ...one, text: redact(one.text) })),
    writePage(next, given) {
      const kept = redact(next)
      if (Buffer.byteLength(kept) > PAGE_MOST) throw new Error('the page is too long')
      book.writePage(kept, given)
    },
    rules,
    expired() {
      const time = now()
      return [...words.values()].flatMap(({ rule, until, kept }) => kept && until !== undefined && until <= time ? [{ rule, until }] : [])
    },
    addRule(said, until) {
      const rule = redact(oneLine(said))
      takeUp()
      if (!rule || holds(rule) || Buffer.byteLength(textOf([...rules(), rule])) > NOTE_BYTES) return false
      if (until !== undefined && (!Number.isFinite(until) || until <= now())) return false
      say(rule, true, until)
      write()
      return true
    },
    dropRule(number) {
      const gone = rules()[number - 1]
      if (gone === undefined) return undefined
      takeUp()
      say(gone, false)
      write()
      return gone
    },
    shared: hearAll,
  }
}
