/**
 * What the person told Chief, for Think's page (chief.md, "Think hears what the person tells Chief"). Think was told the agents, the
 * decisions and the rules, and nothing of the talk: "the demo has moved to Friday", said to Chief, was on no page, and Chief could
 * tell the old day tomorrow.
 *
 * Read from this computer's own lines of `talk.jsonl`, by a mark of how far they were told, kept beside Think's own: a restart, or a
 * round that was cut, loses nothing and tells nothing twice. A Pro that moves to another computer talks into that one's lines, and
 * that one's Think tells them: two computers never tell the same line. Only a talk that is over is told: it has an end, or nothing
 * came for two minutes, or it was there before this process began.
 */
import { join } from 'node:path'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import { type Book, parsed } from '../shared/book.js'
import type { Exchange } from './brief.js'
import { isAsSent } from './forYou.js'
import { isQuestion, isYesOrNo, plain, saysBye } from './heard.js'
import { stamp } from './page.js'
import { isGreeting } from './opening.js'

/** A talk with nothing new for this long was cut off, and is over. */
export const ENDS_MS = 2 * 60_000
/** Of what is told at once, in bytes of the file. */
const MOST_BYTES = 32 * 1024

export interface Told {
  /** Their words, with when they were said and what of them went to an agent already. */
  lines: Array<{ t: string; heard: string; went: string[] }>
  /** The last line of this computer's that is told with them. */
  upTo: number
}

export interface ToldChief {
  /** What they said in talks that are over and Think was not told yet. */
  since(): Told | undefined
  /** For Think, in the words of its session. */
  part(told: Told): string
  /** Think has taken it. */
  had(told: Told): void
  /** Whether a round has something of this to tell. */
  due(): boolean
  /** Up to when what they said here was taken in by a round of [at]: a line not told yet holds it back to just before it.
   *  Undefined where that cannot be read: the page keeps the mark it had. */
  takenUpTo(at: number): Record<string, string> | undefined
}

/** Where one part of what they said ends and the next begins: "Yes, and the demo moved to Friday." */
const CLAUSES = /(?<=[,;.!?])\s+(?:(?:and|but|also|then|và|rồi|còn) )?/iu
/** [heard] without what went to an agent, where code can tell it: a part of it that says those very words, or the yes or no that
 *  answered. Undefined where it cannot: then the model is told what went, and takes only the rest. */
function rest(heard: string, sent: NonNullable<Exchange['sent']>): string | undefined {
  let parts = heard.split(CLAUSES).filter(Boolean)
  for (const one of sent.filter((each) => each.ok && each.text)) {
    const words = plain(one.text!.split('\n')[0]!), before = parts.length
    parts = parts.filter((part) => { const it = plain(part); return !(it && (it.includes(words) || words.includes(it))) })
    if (one.decision && parts.length && isYesOrNo(parts[0]!)) parts = parts.slice(1)
    if (parts.length === before) return undefined
  }
  return parts.join(' ').trim()
}

/** Nothing for the page: what code knows is no news, or reaches Think by another way. */
const isNothing = (one: Exchange): boolean => !one.heard || !one.said || one.over === true || isQuestion(one.heard) || isYesOrNo(one.heard)
  || isGreeting(one.heard) || saysBye(one.heard)
  // Chief asked whether their very words go somewhere: it was not sure they were for it, or heard right. Not told, yes or no.
  || (one.stands?.offer !== undefined && one.stands.offer.fact === undefined && plain(one.stands.offer.words) === plain(one.heard))

/** What they said to Chief or decided in it: no page has it before Think was given it (part 6). */
export const isTold = (one: Exchange): boolean => !isNothing(one) || one.sent?.some((sent) => sent.ok) === true

/** A fact stays theirs even if Chief offered to pass it on. Only the receipt for that offer takes it off the page. */
function wentWithYes(lines: Exchange[], i: number): boolean {
  const offer = lines[i]?.stands?.offer
  if (offer?.fact === undefined) return false
  const next = lines[i + 1], second = next?.stands?.offer
  const reply = next?.stands?.second && second?.fact === offer.fact && second.agent === offer.agent && second.words === offer.words ? lines[i + 2] : next
  return reply?.sent?.some((sent) => sent.agent === offer.agent && sent.ok && isAsSent(sent.text, offer.words)) === true
}

export function openToldChief({ book, folder, now = Date.now }: { book: Book; folder: string; now?: () => number }): ToldChief {
  const file = join(folder, 'told-chief.json'), began = now()
  const read = readState(file, 'cache', jsonObject)
  const mark: Record<string, number> = read.state === 'ok' ? Object.fromEntries(Object.entries(read.value).filter((one): one is [string, number] => typeof one[1] === 'number')) : {}
  const from = (): number => mark[book.me] ?? 0
  // The first time, talk from before is no news: it was had as it was said.
  if (read.state !== 'ok') had({ upTo: book.have().talk[book.me] ?? 0 })
  const behind = (): boolean => (book.have().talk[book.me] ?? 0) > from()

  const since = (): Told | undefined => {
    if (!behind()) return undefined
    const have = book.have()
    const { lines } = book.after({ ...have, talk: { ...have.talk, [book.me]: from() } }, MOST_BYTES)
    const ours = lines.talk.map(parsed).filter((line) => line !== null && line.on === book.me).map((line) => line as unknown as Exchange & { n: number; w: string })
    // The end of the last talk that is over: its own end, a pause of two minutes before the next line, or before this process began.
    let end = -1
    ours.forEach((one, i) => {
      const next = ours[i + 1], at = Date.parse(one.w)
      if (one.over || at < began || (next ? Date.parse(next.w) - at : now() - at) >= ENDS_MS) end = i
    })
    if (end < 0) return undefined
    const over = ours.slice(0, end + 1)
    const told = over.filter((one, i) => !isNothing(one) && !wentWithYes(over, i)).flatMap((one) => {
      const went = (one.sent ?? []).filter((sent) => sent.ok && sent.text), left = went.length ? rest(one.heard, went) : undefined
      if (left !== undefined) return left && /\p{L}/u.test(left) ? [{ t: one.t, heard: redact(left), went: [] }] : []
      return [{ t: one.t, heard: redact(one.heard), went: went.map((sent) => redact(sent.text!)) }]
    })
    // Nothing of it for the page: no round for that.
    if (!told.length) { had({ upTo: over.at(-1)!.n }); return undefined }
    return { lines: told, upTo: over.at(-1)!.n }
  }
  function had({ upTo }: Pick<Told, 'upTo'>): void {
    mark[book.me] = Math.max(upTo, from())
    atomicWriteFile(file, JSON.stringify(mark), 'cache')
  }

  return {
    since,
    part: ({ lines }) => [
      'WHAT THE PERSON TOLD CHIEF in talks that are over, in their own words, with when. Put on the page what they tell of a project, as theirs and',
      'with that time ("you said, 15:02"). The newer word counts. Where an agent wrote otherwise after it, the line says both, each with its time.',
      'A joke, or what is not clear, you leave out. It makes no rule, and nothing of it goes to an agent. What went to an agent is known already:',
      'only the rest of that line is news.',
      ...lines.map(({ t, heard, went }) => `- ${stamp(t)}: "${heard}"${went.length ? ` (of it this went to an agent: ${went.map((one) => `"${one.split('\n')[0]}"`).join(', ')})` : ''}`),
    ].join('\n'),
    had,
    due: () => behind() && since() !== undefined,
    takenUpTo(at) {
      if (!behind()) return { [book.me]: new Date(at).toISOString() }
      const have = book.have()
      const first = book.after({ ...have, talk: { ...have.talk, [book.me]: from() } }, MOST_BYTES).lines.talk.map(parsed).find((line) => line !== null && line.on === book.me)
      const t = typeof first?.t === 'string' ? Date.parse(first.t) : Number.NaN
      return Number.isFinite(t) ? { [book.me]: new Date(Math.min(at, t - 1)).toISOString() } : undefined
    },
  }
}
