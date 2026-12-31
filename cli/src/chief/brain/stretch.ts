/**
 * "Anything in the last hour?", "What happened this morning?", "Anything since I went to lunch?": what falls in that stretch of time, gathered by
 * code as they ask, from the page and from what has left it (the journal) together. A thing that was done within the hour may be on the page no
 * more, and the page alone had nothing to say of it.
 *
 * Three things at most are told: what needs them, then what is done, then what is stuck; and how many more there are. What they have heard is not
 * told again. Of what left the page only what was done is told: how anything is now stands on the page alone.
 */
import type { Decision } from '../types.js'
import type { Asked } from './back.js'
import type { Exchange } from './brief.js'
import { GOING_LETTERS, named, waitSaid, type Going } from './going.js'
import { asksElse, asksMore, content, has, isQuestion, plain, shares } from './heard.js'
import { bare, hasFailed, lineTime, sectionsOf, waitsForThem, type Left, type Section } from './page.js'
import { fromPoints, saidOf } from './passing.js'
import { inWords } from './picking.js'
import { behindSaid, COUNTS, isBehind, type Behind } from './speech.js'
import { figures } from './when.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const TOLD = 3
/** So many lines a model is given. */
const LINES = 8
/** Out of the journal at most: more than anybody is told of, so that what is counted is so. */
const LEFT = 100
/** After so long with nothing said it is another talk. */
const PAUSE_MS = 10 * MINUTE

/** From then until then, and how it is said: "in the last hour". [isMore]: they have heard some of it, and ask for the rest. */
export interface Stretch { from: number; to: number; said: string; isMore?: true }

const counted = (n: number): string => COUNTS.en[n] ?? String(n)
const PRE = '(?:(?:in|over|during|from|for|on|within|of) )?', LAST = `${PRE}(?:the )?(?:last|past) `, CLOCK = '(\\d{1,2})(?: (\\d{2}))?(?: o clock| oclock)?(?: (am|pm|a m|p m))?'
type Found = { from: number; to?: number; said: string } | undefined
/** At [hour] on the day of [now], or so many days before. */
const atHour = (now: number, hour: number, daysAgo = 0): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, 0, Math.round(hour * 60)).getTime() }
const backBy = (now: number, minutes: number, said: string): Found => (minutes > 0 && minutes <= 48 * 60 ? { from: now - minutes * MINUTE, said: `in the last ${said}` } : undefined)
/** The last time that a clock said so: "since nine". */
function clockBefore(now: number, hour: number, minute: number, half: string | undefined): number | undefined {
  if (hour > 23 || minute > 59) return undefined
  const hours = half ? [(hour % 12) + (half.startsWith('p') ? 12 : 0)] : hour <= 12 ? [hour % 12, (hour % 12) + 12] : [hour]
  return Math.max(...[0, 1].flatMap((days) => hours.map((h) => atHour(now, h + minute / 60, days))).filter((time) => time <= now))
}
const PARTS: Record<string, [from: number, to: number]> = { morning: [0, 12], afternoon: [12, 18], evening: [17, 24] }
/** Each way to name one, the longer before what it begins with. Numbers are figures there: "half an hour" is "half 1 hour". */
const WAYS: Array<[RegExp, (m: RegExpExecArray, now: number) => Found]> = [
  [new RegExp(`${LAST}(?:1 )?half (?:1 |of 1 )?hour`), (_, now) => backBy(now, 30, 'half hour')],
  [new RegExp(`${LAST}(?:(\\d{1,2}) )?hours?(?: and 1 half)`), ([, n = '1'], now) => backBy(now, Number(n) * 60 + 30, n === '1' ? 'hour and a half' : `${counted(Number(n))} and a half hours`)],
  [new RegExp(`${LAST}(\\d{1,2}) and 1 half hours`), ([, n], now) => backBy(now, Number(n) * 60 + 30, `${counted(Number(n))} and a half hours`)],
  [new RegExp(`${LAST}(?:(\\d{1,3}) |((?:1 )?couple (?:of )?)|((?:1 )?few ))?(hour|minute|min)s?(?: or so)?`), ([, n, two, few, unit], now) => {
    const isHours = unit === 'hour', many = n ? Number(n) : two ? 2 : few ? (isHours ? 3 : 10) : 1
    return backBy(now, many * (isHours ? 60 : 1), few ? `few ${unit === 'hour' ? 'hours' : 'minutes'}` : `${many === 1 ? '' : `${counted(many)} `}${isHours ? 'hour' : 'minute'}${many === 1 ? '' : 's'}`)
  }],
  [/(?:since|after|while) (?:(?:i|we) (?:went|left|broke|stopped|was|were)(?: out| having)?(?: (?:to|for|at))? )?(?:my |our )?lunch(?: ?time)?/, (_, now) => ({ from: atHour(now, 11.5), said: 'since lunch' })],
  [/since (?:noon|midday)/, (_, now) => ({ from: atHour(now, 12), said: 'since noon' })],
  [/since (?:this |the )?morning/, (_, now) => ({ from: atHour(now, 0), said: 'since this morning' })],
  [/since last night/, (_, now) => ({ from: atHour(now, 17, 1), said: 'since last night' })],
  [/since yesterday/, (_, now) => ({ from: atHour(now, 0, 1), said: 'since yesterday' })],
  [new RegExp(`since (?:about |around )?${CLOCK}`), ([, hour, minute = '0', half], now) => {
    const from = clockBefore(now, Number(hour), Number(minute), half)
    return from === undefined ? undefined : { from, said: `since ${Number(minute) ? `${hour}:${minute}` : counted(Number(hour))}` }
  }],
  [new RegExp(`${PRE}(?:earlier )?this (morning|afternoon|evening)(?: so far)?`), ([, part], now) => ({ from: atHour(now, PARTS[part!]![0]), to: atHour(now, PARTS[part!]![1]), said: `this ${part}` })],
  [new RegExp(`${PRE}(?:earlier )?today(?: so far)?`), (_, now) => ({ from: atHour(now, 0), said: 'today' })],
]
/** What may stand around it where they ask for all there was, and for nothing by name. */
const ALLOWED = new Set(('so and ok okay hey chief please well now then is are was were there has have had been anything something any what s ve re which new news update updates important interesting big else happen happened changed change '
  + 'done finished finish get got gets did do they everyone everybody anyone anybody the team agents all of i we me miss missed tell give quick short summary overview rundown recap catch fill bring up in to speed know should need needs my attention came come with on us just 1').split(' '))
const HEAD = has('anything|news|updates?|happened?|changed|done|finish(?:ed)?|do|miss(?:ed)?|new|summary|overview|rundown|recap|catch me up|fill me in|bring me up|update')
/** What they did themselves is no news: "what did I do today?" But what they missed is. */
const OWN = has('i|we'), MISSED = has('miss|missed|should|need')
const ASKS_FOR = /^(?:(?:so|and|ok|okay|hey|chief|well|please|now|then) )*(?:any(?:thing)? |any(?:thing)?$|what |catch me|fill me|bring me|(?:give|tell) (?:me|us) |update me)/

/** The stretch of time that they ask about, where they want to know what there was in it and nothing by name. */
export function stretchIn(heard: string, now: number): Stretch | undefined {
  const said = figures(heard).map(({ word, is }) => (is === undefined ? word : String(is))).join(' ')
  for (const [way, read] of WAYS) {
    const m = new RegExp(`(?:^| )(?:${way.source})(?= |$)`, 'u').exec(said)
    if (!m) continue
    const rest = said.replace(m[0], ' ').replace(/(?:^| )(?:can|could) you (?=give|tell|catch|fill|bring)/u, ' ').replace(/\s+/g, ' ').trim()
    if (!rest || !rest.split(' ').every((word) => ALLOWED.has(word)) || !HEAD.test(rest) || (OWN.test(rest) && !MISSED.test(rest)) || !(isQuestion(heard) || ASKS_FOR.test(rest))) return undefined
    const its = read(m, now)
    return its && its.from < now ? { from: its.from, to: Math.min(now, its.to ?? now), said: its.said } : undefined
  }
  return undefined
}

type Before = Pick<Exchange, 't' | 'heard' | 'said' | 'table' | 'began'>
/** An answer of this kind that left something out says so in these words. */
const LEFT_OUT = /\bmore (?:besides|has trouble|have trouble)\b|\bmore, and \S+ of those ha(?:s|ve) trouble\b/iu
const REST = /^(?:(?:and|so|ok|okay) )*(?:(?:what (?:are|is|s|about)|tell me|and) )?the (?:other|others|rest)(?: (?:one|ones|two|three|four|five|six|seven|eight|nine|ten|things?|of (?:it|them)))*$/u
const asksRest = (heard: string): boolean => asksElse(heard) || asksMore(heard) || REST.test(plain(heard))
/** They have just heard some of what there was, and that there is more, and ask for that: the same stretch, on until now. */
export function moreOf(heard: string, before: readonly Before[], now: number): Stretch | undefined {
  const last = before.at(-1)
  if (!last || !asksRest(heard) || !LEFT_OUT.test(last.said) || now - Date.parse(last.t) > PAUSE_MS) return undefined
  const first = before.findLast((one) => !asksRest(one.heard)), at = first && Date.parse(first.t), its = first && stretchIn(first.heard, at!)
  return its && { ...its, to: its.to === at ? now : its.to, isMore: true }
}

/** What left the page in that time. */
export const leftIn = (lookBack: (asked: Asked) => Promise<Left[]>, { from, to }: Stretch, now: number): Promise<Left[]> => lookBack({ from, to: to === now ? now + 1 : to, most: LEFT, now })

export interface StretchAsked {
  stretch: Stretch
  page: string
  /** What left it in that time. */
  left: Left[]
  /** Those that wait for them. */
  open: Decision[]
  nameOf(agent: string): string
  /** Somebody else may hear what that one is about. */
  isCovered(d: Decision): boolean
  /** What Chief said lately, the newest last. */
  before: readonly Before[]
  behind: Behind
  now: number
}

const KINDS = ['needs them', 'done', 'stuck', 'under way'] as const
/** One thing there was. [line]: as it is said aloud, where code has words for it. */
interface Thing { is: (typeof KINDS)[number]; project: string; text: string; at: number; line?: string; decision?: string }
const UNDER_WAY = /\b(?:not|yet|still|next|will|when|if|being|begun|began|starts|started|planned|plans? to|needs?|to do|under way|(?:is|are|now) \p{L}+ing)\b|n['’]t\b/iu

/** The same thing in other words, of one project: all that one says is in the other, or most of what both say. */
function isSame(a: Pick<Thing, 'project' | 'text'>, b: Pick<Thing, 'project' | 'text'>): boolean {
  if (plain(a.project) !== plain(b.project)) return false
  const [one, two] = [a, b].map(({ text }) => new Set(content(text))) as [Set<string>, Set<string>], both = [...one].filter((word) => two.has(word)).length
  return plain(a.text) === plain(b.text) || (both > 0 && (both === Math.min(one.size, two.size) || both / (one.size + two.size - both) >= 0.6))
}
/** A line as it is said: its own words where they are for the ear, else the sentence that was written for them of it. */
function lineOf(section: Section, line: string, now: number): string | undefined {
  const own = fromPoints({ project: section.project, lines: [line] }, 'en', now), words = new Set(content(bare(line)))
  const said = own ?? saidOf(section, 'en', now).find(({ text }) => content(text).filter((word) => words.has(word)).length >= 2)?.text
  return said && named(said, section)
}
/** They have heard it since. What is stuck is held to its very words: "the gate works" had all the words of "the gate does not work". */
const wasTold = ({ is, line, text, at, decision }: Thing, before: readonly Before[]): boolean => before.some((one) => {
  if (Date.parse(one.t) < at) return false
  if (decision !== undefined && (one.table === decision || one.began?.includes(decision))) return true
  if (line && ` ${plain(one.said)} `.includes(` ${plain(line)} `)) return true
  const its = content(text), said = new Set(content(one.said))
  return is === 'done' && its.length > 1 && its.filter((word) => said.has(word)).length / its.length > 0.75
})

/** All that falls in it and they have not heard, each once: what needs them first, then what is done, then what is stuck, then what goes on; the newest first. */
export function gathered({ stretch: { from, to }, page, left, open, nameOf, isCovered, before, now }: StretchAsked): Thing[] {
  // The page has no seconds.
  const isIn = (at: number): boolean => at >= from - (from % MINUTE) && (at < to || to === now), sections = sectionsOf(page, now)
  const needs = open.filter((d) => isIn(Date.parse(d.t))).map((d): Thing => {
    const who = nameOf(d.agent), isShort = isCovered(d) || !d.topic
    return { is: 'needs them', project: who, text: isShort ? 'it waits for their answer' : d.question, at: Date.parse(d.t), line: isShort ? `${who} waits for you.` : `${who} asks about ${inWords(d.topic!, 'en')} and waits for you.`, decision: d.id }
  })
  const onPage = sections.flatMap((section) => section.lines.map((line): Thing => {
    const text = bare(line), is = hasFailed(text) ? 'stuck' : waitsForThem(text) ? 'needs them' : UNDER_WAY.test(text) ? 'under way' : 'done', said = is === 'needs them' ? undefined : lineOf(section, line, now)
    return { is, project: section.project, text, at: lineTime(line, now) ?? 0, ...(said && { line: said }) }
  }))
  // A question that is open tells of it, and is counted as one that waits.
  const now_ = onPage.filter((one) => isIn(one.at) && !(one.is === 'needs them' && open.some((d) => shares(one.project, `${nameOf(d.agent)} ${d.topic ?? ''}`))))
  const gone: Thing[] = []
  for (const { project, text, at } of left) {
    const time = Date.parse(at), one: Thing = { is: 'done', project, text, at: time }
    if (!isIn(time) || hasFailed(text) || waitsForThem(text) || UNDER_WAY.test(text)) continue
    if ([...onPage, ...gone].some((other) => isSame(one, other)) || onPage.some((other) => other.is === 'stuck' && other.at >= time && plain(other.project) === plain(project) && shares(other.text, text))) continue
    const line = lineOf({ project, lines: [text], passing: {} }, text, now)
    gone.push({ ...one, ...(line && { line }) })
  }
  return [...needs, ...now_, ...gone].filter((one) => !wasTold(one, before)).sort((a, b) => KINDS.indexOf(a.is) - KINDS.indexOf(b.is) || b.at - a.at)
}

const upper = (text: string): string => text.replace(/^./u, (first) => first.toUpperCase())
/** How many more there are, and that something is wrong with some. */
function moreSaid(rest: Thing[]): string {
  const n = rest.length, bad = rest.filter(({ is }) => is === 'stuck').length
  if (!n) return ''
  if (!bad) return `${upper(counted(n))} more besides.`
  return bad === n ? `${upper(counted(n))} more ${n === 1 ? 'has' : 'have'} trouble.` : `${upper(counted(n))} more, and ${counted(bad)} of those ${bad === 1 ? 'has' : 'have'} trouble.`
}

/** The answer. Undefined where one of the first has no words for the ear: the model tells it then, from the same lines. */
export function stretchSaid(asked: StretchAsked): Going | undefined {
  const { stretch, open, behind } = asked, all = gathered(asked), first = all.slice(0, TOLD)
  if (first.some(({ line }) => !line)) return undefined
  const waits = open.filter(({ id }) => !all.some(({ decision }) => decision === id)).length, still = behindSaid(behind, 'en')
  const also = [stretch.isMore || !waits ? '' : waitSaid(waits, false, true, 'en'), still].filter(Boolean)
  const code = [`Gathered by code, from the page and from what left it: ${all.length} things ${stretch.said} that they have not heard.`]
  if (!all.length) return { text: [stretch.isMore ? 'That is all of it.' : `Nothing new ${isBehind(behind) ? 'so far ' : ''}${stretch.said}.`, ...also].join(' '), projects: [], code }
  for (let n = first.length; ; n--) {
    const text = [...first.slice(0, n).map(({ line }) => line), moreSaid(all.slice(n)), ...also].filter(Boolean).join(' ')
    if (text.length <= GOING_LETTERS || n === 1) return { text, projects: first.slice(0, n).map(({ project }) => project), code: [...code, ...first.slice(0, n).map(({ project, is }) => `${project}: ${is}.`)] }
  }
}

/** The same as a model reads it. */
export function stretchLines(asked: StretchAsked): string[] {
  const all = gathered(asked)
  return [...all.slice(0, LINES).map(({ project, is, at, text }) => `${project}, ${is}, at ${new Date(at).toTimeString().slice(0, 5)}: ${text}`), ...(all.length > LINES ? [`And ${all.length - LINES} more.`] : [])]
}
