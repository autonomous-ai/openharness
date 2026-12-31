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
import { asksElse, asksMore, content, plain, shares } from './heard.js'
import { bare, hasFailed, lineTime, sectionsOf, waitsForThem, type Left, type Section } from './page.js'
import { fromPoints, saidOf } from './passing.js'
import { inWords } from './picking.js'
import { behindSaid, COUNTS, isBehind, sentences, type Behind } from './speech.js'
import { figures } from './when.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const TOLD = 3
/** So many lines a model is given. */
const LINES = 8
/** Out of the journal at most: more than anybody is told of, so that what is counted is so. */
const LEFT = 100
/** After so long with nothing said it is another talk. */
const PAUSE_MS = 10 * MINUTE
const AHEAD_MS = 5 * MINUTE

/** From then on, or until [to], and how it is said: "in the last hour". [isMore]: they have heard some of it, and ask for the rest. */
export interface Stretch { from: number; to?: number; said: string; isMore?: true }

const counted = (n: number): string => COUNTS.en[n] ?? String(n)
const PRE = '(?:(?:in|over|during|from|for|on|within|of) )?', LAST = `${PRE}(?:the )?(?:last|past) `, CLOCK = '(\\d{1,2})(?: (\\d{1,2}))?(?: o clock| oclock)?(?: (am|pm))?'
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
  [new RegExp(`${LAST}(?:(\\d{1,3}) |((?:1 )?couple (?:of )?)|((?:1 )?few ))?(hour|minute|min)s?(?: or (?:so|(\\d{1,3})))?`), ([, one, two, few, unit, other], now) => {
    const n = other ?? one
    const isHours = unit === 'hour', many = n ? Number(n) : two ? 2 : few ? (isHours ? 3 : 10) : 1
    return backBy(now, many * (isHours ? 60 : 1), few ? `few ${unit === 'hour' ? 'hours' : 'minutes'}` : `${many === 1 ? '' : `${counted(many)} `}${isHours ? 'hour' : 'minute'}${many === 1 ? '' : 's'}`)
  }],
  [/(?:since|after|while|during|over) (?:(?:i|we) (?:went|left|broke|stopped|was|were|had)(?: out| having)?(?: (?:to|for|at))? )?(?:my |our )?lunch(?: ?time)?/, (_, now) => ({ from: atHour(now, 11.5), said: 'since lunch' })],
  [/since (?:noon|midday)/, (_, now) => ({ from: atHour(now, 12), said: 'since noon' })],
  [/since midnight/, (_, now) => ({ from: atHour(now, 0), said: 'since midnight' })],
  [/since (?:this |the )?morning/, (_, now) => ({ from: atHour(now, 0), said: 'since this morning' })],
  [/since last night/, (_, now) => ({ from: atHour(now, 17, 1), said: 'since last night' })],
  [/since yesterday/, (_, now) => ({ from: atHour(now, 0, 1), said: 'since yesterday' })],
  [new RegExp(`since (?:about |around )?${CLOCK}`), ([, hour, minute = '0', half], now) => {
    const from = clockBefore(now, Number(hour), Number(minute), half)
    return from === undefined ? undefined : { from, said: `since ${Number(minute) ? `${hour}:${minute.padStart(2, '0')}` : counted(Number(hour))}` }
  }],
  [new RegExp(`${PRE}(?:earlier )?this (morning|afternoon|evening)(?: so far)?`), ([, part], now) => ({ from: atHour(now, PARTS[part!]![0]), to: atHour(now, PARTS[part!]![1]), said: `this ${part}` })],
  [new RegExp(`${PRE}(?:so far )?(?:earlier )?today(?: so far)?`), (_, now) => ({ from: atHour(now, 0), said: 'today' })],
]
const whole = (...some: string[]): RegExp => new RegExp(`^(?:${some.join('|')})(?: (?:for (?:me|us)|at all|in general|overall|so far|exactly|with (?:them|everyone|everybody|(?:the|my) (?:team|agents))))*$`, 'u')
const LEAD = /^(?:(?:so|and|ok|okay|hey|hi|hello|chief|well|please|now|then|um|uh|er|hmm|just|also|yeah|alright) )+|(?: (?:please|chief|then|now|thanks))+$/gu
const THEY = '(?:they|everyone|everybody|anyone|anybody|(?:all )?(?:of )?(?:the|my) (?:team|agents))', NEW = '(?:new|important|interesting|big|good|bad|else)'
const DID = '(?:happened|changed|finished|done|shipped|completed|moved)', DO = '(?:happen|change|finish|ship|move|come (?:up|in)|get (?:done|finished|shipped))', WENT = '(?:(?:got|came|went) (?:done|finished|shipped|completed|changed|in|up|on|out))'
/** What stands beside it where they ask for all there was, and for nothing by name. What they did themselves, or have to do, is none of it, nor what somebody
 *  else is to be told. */
const ASKS = whole(
  `(?:(?:is|are|was|were) there |has there been |do (?:you|we) have |got )?any(?:thing|one)?(?: (?:${NEW}|news|updates?|changes?))*(?: (?:happen|${DID}|${WENT}|(?:that )?(?:i|we) (?:missed|(?:should|need to|must|have to) know(?: about)?)|worth knowing))?`,
  `did any(?:thing|one)(?: ${NEW})* ${DO}`, `(?:did|has|have) ${THEY} (?:do|done|finish(?:ed)?|ship(?:ped)?|complete[d]?|get|got|gotten) anything(?: done)?`,
  `what(?: all| else)?(?: (?:s|is|was|has|have|ve))?(?: been)? (?:new|${DID})`, 'what(?: (?:s|has|have|ve))? been (?:going on|happening|up)', `what(?: all| else)? ${WENT}`,
  'what (?:did|do|have) (?:i|we) miss(?:ed)?', 'what (?:i|we) missed', `what (?:did|have|has|ve) ${THEY} (?:all )?(?:do|done|get done|got done|finish(?:ed)?|ship(?:ped)?|complete[d]?|been (?:doing|up to|working on))`,
  'what (?:should (?:i|we)|do (?:i|we) need to) know(?: about)?', 'what (?:are|is|s) the (?:news|updates?|latest)', '(?:the |any )?(?:news|updates?)',
  `(?:give|get|tell) (?:me|us) (?:(?:1|an|the) )?(?:(?:quick|short|brief) )?(?:summary|overview|rundown|recap|updates?|news|highlights?)`, `tell (?:me|us) (?:about )?what (?:(?:s|is|was) )?(?:new|${DID}|${WENT}|(?:i|we) missed)`,
  '(?:catch|fill|bring) (?:me|us) (?:up|in)(?: to (?:speed|date))?', 'update (?:me|us)', '(?:1 )?(?:(?:quick|short|brief) )?(?:summary|overview|rundown|recap)',
)

/** The stretch of time that they ask about, where they want to know what there was in it and nothing by name. */
export function stretchIn(heard: string, now: number): Stretch | undefined {
  // "9 a.m." is "9 1 m" in figures.
  const said = figures(heard).map(({ word, is }) => (is === undefined ? word : String(is))).join(' ').replace(/(?<=\d) 1 m(?= |$)/gu, ' am').replace(/(?<=\d) p m(?= |$)/gu, ' pm')
  for (const [way, read] of WAYS) {
    const m = new RegExp(`(?:^| )(?:${way.source})(?= |$)`, 'u').exec(said)
    if (!m) continue
    const rest = said.replace(m[0], ' ').replace(/\s+/gu, ' ').trim().replace(LEAD, '').replace(/^(?:can|could|would|will) you (?:please )?(?=give|tell|catch|fill|bring|update)/u, '')
    if (!ASKS.test(rest)) return undefined
    const its = read(m, now)
    return its && its.from < now ? { from: its.from, ...(its.to !== undefined && its.to <= now && { to: its.to }), said: its.said } : undefined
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
  const first = before.findLast((one) => !asksRest(one.heard)), its = first && stretchIn(first.heard, Date.parse(first.t))
  return its && { ...its, isMore: true }
}

/** The page has no seconds. */
const minuteOf = (at: number): number => at - (at % MINUTE)
/** What left the page in that time. Another computer's clock may be a little ahead, as it may on the page. */
export const leftIn = (lookBack: (asked: Asked) => Promise<Left[]>, { from, to = Infinity }: Stretch, now: number): Promise<Left[]> => lookBack({ from: minuteOf(from), to, most: LEFT, now: now + AHEAD_MS })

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
  /** What it is called in English; undefined where it has no such name. */
  topicOf(d: Decision): string | undefined
  /** What Chief said lately, the newest last. */
  before: readonly Before[]
  behind: Behind
  now: number
}

const KINDS = ['needs them', 'done', 'stuck', 'under way'] as const
/** One thing there was. [line]: as it is said aloud, where code has words for it; [own]: without its project's name. */
interface Thing { is: (typeof KINDS)[number]; project: string; text: string; at: number; line?: string; own?: string; decision?: string }
const DONE = new RegExp(`\\b(?:done|finished|completed?|shipped|delivered|published|ready|live|works?|merged|sent|built|made|written|drawn|printed|released|deployed|launched|fixed|mended|solved|resolved|repaired|pass(?:es|ed)?|went (?:out|live|up)|(?:is|are|was|were|has|have|been) (?:(?:now|all|been) )*(?!blocked|stalled|delayed|planned|needed|paused|stopped|limited|supposed|expected|scheduled|based|required|allowed|related|interested|asked|wanted|closed|opened|reopened|removed|dropped|cancel)\\p{L}{3,}ed)\\b`, 'iu')
const UNDER_WAY = /\b(?:not?|never|yet|still|next|will|when|if|until|only|being|begun|began|starts|started|planned|plans? to|needs?|to do|under way|half|almost|nearly|partly|mostly|works? on|(?:is|are|now) \p{L}+ing)\b|n['’]t\b/iu
/** What comes after it, which takes nothing back: "Next: pictures for the guide" of a guide that is finished. */
const FOLLOWS = /^(?:next|then|later|planned|to do|still to)\b|\b(?:will|planned|being|starts|started|begun|began)\b/iu

/** The numbers in it, in figures: "part two". */
const numbersIn = (text: string): string[] => figures(text).flatMap(({ word, is }) => (is === undefined || word === 'a' || word === 'an' ? [] : [String(is)]))
const wordsOf = (text: string): Set<string> => new Set([...content(text), ...numbersIn(text)])
/** What [text] is of, without how that is: "the menu page" of "the menu page is live". */
const subjectOf = (text: string): string[] => [...wordsOf(text.replace(new RegExp(DONE.source, 'giu'), ' '))]
/** What [other] says later is of the very same: then that is how it is. "The menu page is live in French" is of another than what is so of the Spanish one. */
function isOver(text: string, other: string): boolean {
  if (plain(text) === plain(other)) return true
  const its = subjectOf(text), said = wordsOf(other)
  return its.length > 0 && !FOLLOWS.test(other) && its.every((word) => said.has(word))
}
/** A line as it is said: its own words where they are for the ear, else the sentence that was written for them of it. */
function lineOf(section: Section, line: string, now: number): Pick<Thing, 'line' | 'own'> {
  const own = fromPoints({ project: section.project, lines: [line] }, 'en', now), words = new Set(content(bare(line)))
  const said = own ?? saidOf(section, 'en', now).find(({ text }) => content(text).filter((word) => words.has(word)).length >= 2)?.text
  return said ? { line: named(said, section), own: said } : {}
}
const isDone = (text: string): boolean => DONE.test(text) && !UNDER_WAY.test(text) && !hasFailed(text) && !waitsForThem(text)
const DENIES = /\b(?:not?|never|yet)\b|n['’]t\b/iu
/** They have heard it since, said of this project: the tests of another one passing is no word of these. What is stuck is held to its very words, as "the gate works"
 *  has all the words of "the gate does not work". */
const wasTold = ({ is, project, line, own, text, at, decision }: Thing, before: readonly Before[]): boolean => before.some((one) => {
  if (Date.parse(one.t) < at) return false
  if (decision !== undefined && (one.table === decision || one.began?.includes(decision))) return true
  const names = content(project), its = [...wordsOf(text)], has = (said: string, what?: string): boolean => what !== undefined && ` ${plain(said)} `.includes(` ${plain(what)} `)
  const isOf = (said: string): boolean => has(said, project) || (names.length > 0 && names.every((name) => content(said).includes(name)))
  return sentences(one.said).some((said) => {
    if (has(said, line)) return true
    // One that names nobody is of whom they had asked about.
    if (is === 'needs them' || !(isOf(said) || (isOf(one.heard) && !/^[^:]{1,40}: /u.test(said)))) return false
    const known = wordsOf(said)
    return has(said, own) || (is !== 'stuck' && !DENIES.test(said) && its.length > 0 && its.filter((word) => known.has(word)).length / its.length > 0.75)
  })
})

/** All that falls in it and they have not heard, each once: what needs them first, then what is done, then what is stuck, then what goes on; the newest first. */
export function gathered({ stretch: { from, to = Infinity }, page, left, open, nameOf, isCovered, topicOf, before, now }: StretchAsked): Thing[] {
  const isIn = (at: number): boolean => at >= minuteOf(from) && at < to, sections = sectionsOf(page, now)
  const needs = open.filter((d) => isIn(Date.parse(d.t))).map((d): Thing => {
    const who = nameOf(d.agent), isHidden = isCovered(d), topic = isHidden ? undefined : topicOf(d)
    return { is: 'needs them', project: who, text: isHidden ? 'it waits for their answer' : d.question, at: Date.parse(d.t), line: topic === undefined ? `${who} waits for you.` : `${who} asks about ${inWords(topic, 'en')} and waits for you.`, decision: d.id }
  })
  const onPage = sections.flatMap((section) => section.lines.map((line): Thing => {
    const text = bare(line), is = hasFailed(text) ? 'stuck' : waitsForThem(text) ? 'needs them' : isDone(text) ? 'done' : 'under way'
    return { is, project: section.project, text, at: lineTime(line, now) ?? 0, ...(is !== 'needs them' && lineOf(section, line, now)) }
  }))
  // A question that is open tells of it, and is counted as one that waits.
  const now_ = onPage.filter((one) => isIn(one.at) && !(one.is === 'needs them' && open.some((d) => shares(one.project, `${nameOf(d.agent)} ${d.topic ?? ''}`))))
  // Of what left the page only what was done is told, and only where nothing says otherwise since, or the same in other words.
  const was = left.map((one) => ({ ...one, time: Date.parse(one.at) }))
  const gone = was.flatMap(({ project, text, time }, i): Thing[] => {
    const later = [...onPage.filter(({ at }) => at >= minuteOf(time)), ...was.filter((one, j) => one.time > time || (one.time === time && j < i))].filter((one) => plain(one.project) === plain(project))
    if (!isIn(time) || !isDone(text) || later.some((one) => isOver(text, one.text))) return []
    return [{ is: 'done', project, text, at: time, ...lineOf({ project, lines: [text], passing: {} }, text, now) }]
  })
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
