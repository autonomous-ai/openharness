/**
 * "Anything in the last hour?", "What happened this morning?", "Anything since I went to lunch?": what falls in that stretch of time, gathered by
 * code as they ask, from the page and from what has left it (the journal) together. A thing that was done within the hour may be on the page no
 * more, and the page alone had nothing to say of it.
 *
 * Three things at most are told: what needs them, then what is done, then what is stuck; and how many more there are. What they have heard is not
 * told again. Of what left the page only what was done is told: how anything is now stands on the page alone. Where code is not sure that it was
 * done, or that it is so still, the model tells it from the same lines: "nothing new" is never said of what code could not read.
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
  const hours = half ? [(hour % 12) + (half.startsWith('p') ? 12 : 0)] : hour > 0 && hour <= 12 ? [hour % 12, (hour % 12) + 12] : [hour]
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
const SUMMARY = '(?:(?:1|an|the) )?(?:(?:quick|short|brief) )?(?:summary|overview|rundown|recap|updates?|news|highlights?)', TELL = '(?:tell (?:me|us)|let (?:me|us) know)'
const ASKS = whole(
  `(?:(?:is|are|was|were) there |(?:has|have) there been |do (?:you|we) have |got )?any(?:thing|one)?(?: (?:${NEW}|news|updates?|changes?))*(?: (?:happen|${DID}|${WENT}|(?:that )?(?:i|we) (?:missed|(?:should|need to|must|have to) know(?: about)?)|worth knowing))?`,
  `did any(?:thing|one)(?: ${NEW})* ${DO}`, `(?:has|have|is|was) any(?:thing|one)(?: ${NEW})*(?: been)? (?:${NEW}|${DID}|${WENT}|come (?:up|in))`, `(?:did|has|have) ${THEY} (?:do|done|finish(?:ed)?|ship(?:ped)?|complete[d]?|get|got|gotten) anything(?: done)?`,
  `what(?: all| else)?(?: (?:s|is|was|has|have|ve))?(?: been)? (?:new|${DID})`, 'what(?: (?:s|has|have|ve))? been (?:going on|happening|up)', `what(?: all| else)? ${WENT}`,
  'what (?:did|do|have) (?:i|we) miss(?:ed)?', 'what (?:i|we) missed', `(?:did|have) (?:i|we) miss(?:ed)? any(?:thing|one)(?: ${NEW})*`,
  `what (?:did|have|has|ve) ${THEY} (?:all )?(?:do|done|get done|got done|finish(?:ed)?|ship(?:ped)?|complete[d]?|been (?:doing|up to|working on))`, 'what did we (?:all )?(?:get (?:done|finished|shipped)|finish|ship|complete)',
  'what (?:should (?:i|we)|do (?:i|we) need to) know(?: about)?', 'what (?:are|is|s) the (?:news|updates?|latest)', '(?:the |any )?(?:news|updates?)', 'what about',
  `(?:give|get|tell) (?:me|us) ${SUMMARY}(?: (?:of|on|from))?`, `(?:can|could|may) (?:i|we) (?:get|have) ${SUMMARY}`, `${TELL} (?:about )?(?:what|everything|anything)(?: that)? (?:(?:s|is|was) )?(?:new|${DID}|${WENT}|(?:i|we) missed)`,
  '(?:catch|fill|bring) (?:me|us) (?:up|in)(?: to (?:speed|date))?(?: on)?', 'update (?:me|us)(?: on)?', '(?:1 )?(?:(?:quick|short|brief) )?(?:summary|overview|rundown|recap)',
)
/** With "this afternoon" bare behind it, it may be a wish for then, or their answer: "Update me this afternoon.", "What about today?" */
const FOR_THEN = /^(?:give|get|catch|fill|bring|update|what about|(?:can|could|may) (?:i|we))\b/u, BARE_PART = /^ ?(?:so far |earlier )?(?:this|today)\b/u

/** The stretch of time that they ask about, where they want to know what there was in it and nothing by name. */
export function stretchIn(heard: string, now: number): Stretch | undefined {
  // "9 a.m." is "9 1 m" in figures.
  const said = figures(heard).map(({ word, is }) => (is === undefined ? word : String(is))).join(' ').replace(/(?<=\d) 1 m(?= |$)/gu, ' am').replace(/(?<=\d) p m(?= |$)/gu, ' pm')
  for (const [way, read] of WAYS) {
    const m = new RegExp(`(?:^| )(?:${way.source})(?= |$)`, 'u').exec(said)
    if (!m) continue
    // "What has been going on this morning?": the word before it may be the question's own.
    const [rest, kept] = [' ', ` ${/^ ?(in|on)\b/u.exec(m[0])?.[1] ?? ''} `].map((held) => said.replace(m[0], held).replace(/\s+/gu, ' ').trim().replace(LEAD, '').replace(/^(?:can|could|would|will) you (?:please )?(?=give|tell|let|catch|fill|bring|update)/u, '')) as [string, string]
    if (!(ASKS.test(rest) || ASKS.test(kept)) || (FOR_THEN.test(rest) && BARE_PART.test(m[0]))) return undefined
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

const KINDS = ['needs them', 'done', 'stuck', 'gone from the page', 'under way'] as const
/** One thing there was; 'gone from the page': whether it was done, and is so still, is not for code to say. [line]: as it is said aloud, where code has words for it; [own]: without its project's name. */
interface Thing { is: (typeof KINDS)[number]; project: string; text: string; at: number; line?: string; own?: string; decision?: string }
const NOT_DONE = 'blocked|stalled|delayed|planned|needed|paused|stopped|limited|supposed|expected|scheduled|based|required|allowed|related|interested|asked|wanted|closed|opened|reopened|removed|dropped|cancel|queued|postponed|reverted|rolled|failed|disabled|rejected|refused|assigned|reserved|estimated|started'
const DONE = new RegExp(`\\b(?:done|finished|completed?|shipped|delivered|published|ready|live|works?|merged|sent|built|made|written|drawn|printed|released|deployed|launched|fixed|mended|solved|resolved|repaired|pass(?:es|ed)?|went (?:out|live|up)|(?:is|are|was|were|has|have|been) (?:(?:now|all|been) )*(?:up|out|found|gone|green|(?!${NOT_DONE})\\p{L}{3,}ed))\\b|^(?!${NOT_DONE})\\p{L}{3,}ed\\b`, 'iu')
/** It may go on, or be still to come. */
const UNDER_WAY = /\b(?:not?|never|yet|still|next|will|would|should|can|could|may|might|must|when|if|until|only|but|except|being|begun|began|starts|started|planned|plans? to|needs?|to (?:do|be)|(?:has|have) to|under way|half|almost|nearly|partly|mostly|percent|\p{L}+ of (?:\d+|two|three|four|five|six|seven|eight|nine|ten)|\d+ of \d+|works? on|working on|(?:is|are|now) \p{L}+ing)\b|%|n['’]t\b/iu
/** Work on something else that comes after: "Next: pictures for the guide" of a guide that is finished. */
const FOLLOWS = /^(?:next|then|later|planned|to do)\b/iu
/** It was surely not done: stuck, or being worked on. Any other line without a word of being done is for the model: "Customers can pay by card again". */
const isNotDone = (text: string): boolean => FOLLOWS.test(text) || waitsForThem(text) || /^(?:stuck|working on|waiting)\b/iu.test(text) || (hasFailed(text) && !/\b(?:again|back|through|now)\b/iu.test(text))
  || (/^[^,:;]*\b(?:is|are) (?:still )?(?:being|working on|writing|building|drawing|making|choosing|looking|testing|checking|fixing|planning|preparing|waiting)\b/iu.test(text) && !/\b(?:again|now)\b/iu.test(text))
/** It takes back something that was done. */
const UNDOES = /\b(?:taken (?:down|off|out|back)|offline|roll(?:ed|s|ing)? back|pulled|(?:down|off|back)\b.{0,12}\bagain|undone|reverted|removed|deleted|cancell?ed|reopened|rebuilt|withdrawn|broken)\b/iu
const isAllDone = (text: string): boolean => DONE.test(text) && !UNDER_WAY.test(text) && !hasFailed(text) && !waitsForThem(text)

/** The numbers in it, in figures: "part two". */
const numbersIn = (text: string): string[] => figures(text).flatMap(({ word, is }) => (is === undefined || word === 'a' || word === 'an' ? [] : [String(is)]))
const wordsOf = (text: string): Set<string> => new Set([...content(text), ...numbersIn(text)])
/** What [text] is of, without how that is: "the menu page" of "the menu page is live". */
const subjectOf = (text: string): string[] => [...wordsOf(text.replace(new RegExp(DONE.source, 'giu'), ' '))]
const holds = (words: ReadonlySet<string>, its: string[]): boolean => its.length > 0 && its.every((word) => words.has(word))
/** "Order" and "orders". */
const isNear = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))
/** What [other], a later line of the same project, makes of [text]: it says the same or says how that is now ('over'); it may ('unsure'); or it is of
 *  something else (undefined). */
function madeOf(text: string, other: string): 'over' | 'unsure' | undefined {
  const its = subjectOf(text), theirs = wordsOf(other)
  if (plain(text) === plain(other) || holds(theirs, [...wordsOf(text)])) return subjectOf(other).every((word) => its.includes(word)) || !isAllDone(other) ? 'over' : undefined
  if (UNDOES.test(other) || hasFailed(other)) return holds(theirs, its) ? 'over' : its.some((word) => [...theirs].some((one) => isNear(word, one))) || /\b(?:everything|all|it|both)\b/iu.test(other) ? 'unsure' : undefined
  if (isAllDone(other)) return holds(theirs, its) && holds(new Set(its), subjectOf(other)) ? 'over' : undefined
  return !FOLLOWS.test(other) && holds(theirs, its) ? 'unsure' : undefined
}
/** A line as it is said: its own words where they are for the ear, else the sentence that was written for them of it. */
function lineOf(section: Section, line: string, now: number): Pick<Thing, 'line' | 'own'> {
  const text = bare(line), words = new Set(content(text)), points = fromPoints({ project: section.project, lines: [line] }, 'en', now)
  // What stands behind a colon may be the news: "Checked the orders: two are wrong".
  const own = points && content(/[:;](.*)$/su.exec(text)?.[1] ?? '').every((word) => content(points).includes(word)) ? points : undefined
  const said = own ?? saidOf(section, 'en', now).find(({ text }) => content(text).filter((word) => words.has(word)).length >= 2)?.text
  return said ? { line: named(said, section), own: said } : {}
}
const DENIES = /\b(?:not?|never|yet|will|almost|nearly|half|partly|mostly)\b|n['’]t\b/iu
/** They have heard it since, said of this project: the tests of another one passing is no word of these. What is stuck is held to its very words, as "the gate works"
 *  has all the words of "the gate does not work". */
function wasTold(thing: Thing, before: readonly Before[], projects: readonly string[], all: readonly Thing[]): boolean {
  const { is, project, line, own, text, at, decision } = thing
  const has = (said: string, what?: string): boolean => what !== undefined && ` ${plain(said)} `.includes(` ${plain(what)} `)
  const namedIn = (said: string): string[] => projects.filter((name) => has(said, name) || holds(new Set(content(said)), content(name)))
  const its = [...wordsOf(text)], subject = subjectOf(text)
  return before.some((one) => {
    if (Date.parse(one.t) < at) return false
    if (decision !== undefined && (one.table === decision || one.began?.includes(decision))) return true
    // A sentence that names nobody is of whom the one before it was, the first of whom they had asked about.
    let of = namedIn(one.heard)
    return sentences(one.said).some((said) => {
      if (has(said, line)) return true
      const names = namedIn(said), asked = of
      if (names.length) of = names
      if (is === 'needs them') return false
      // What says another thing in its very words is of that one, also where these are in them: "the first page of the menu is printed".
      const isIts = has(said, own)
      if (all.some((other) => other !== thing && other.project === project && has(said, other.own) && plain(other.own!) !== plain(own ?? '') && holds(wordsOf(other.text), subject))) return false
      // In its own very words it is so too where the sentence names another in passing: "The guide for the shop is finished."
      if (isIts && [...asked, ...names].includes(project)) return true
      if (!of.includes(project)) return false
      const known = wordsOf(said)
      return (is !== 'stuck' && !DENIES.test(said) && its.length > 0 && subject.every((word) => known.has(word)) && its.filter((word) => known.has(word)).length / its.length >= 0.75)
    })
  })
}

/** All that falls in it and they have not heard, each once: what needs them first, then what is done, then what is stuck, then what goes on; the newest first. */
export function gathered({ stretch: { from, to = Infinity }, page, left, open, nameOf, isCovered, topicOf, before, now }: StretchAsked): Thing[] {
  const isIn = (at: number): boolean => at >= minuteOf(from) && at < to, sections = sectionsOf(page, now)
  const needs = open.filter((d) => isIn(Date.parse(d.t))).map((d): Thing => {
    const who = nameOf(d.agent), isHidden = isCovered(d), topic = isHidden ? undefined : topicOf(d)
    return { is: 'needs them', project: who, text: isHidden ? 'it waits for their answer' : d.question, at: Date.parse(d.t), line: topic === undefined ? `${who} waits for you.` : `${who} asks about ${inWords(topic, 'en')} and waits for you.`, decision: d.id }
  })
  const onPage = sections.flatMap((section) => section.lines.map((line): Thing => {
    const text = bare(line), is = hasFailed(text) ? 'stuck' : waitsForThem(text) ? 'needs them' : isAllDone(text) ? 'done' : 'under way'
    return { is, project: section.project, text, at: lineTime(line, now) ?? 0, ...(is !== 'needs them' && lineOf(section, line, now)) }
  }))
  // A question that is open tells of it, and is counted as one that waits.
  const now_ = onPage.filter((one) => isIn(one.at) && !(one.is === 'needs them' && open.some((d) => shares(one.project, `${nameOf(d.agent)} ${d.topic ?? ''}`))))
  // Of what left the page only what was done is told, and only where no later line says otherwise, or the same.
  const was = left.map((one) => ({ ...one, time: Date.parse(one.at) }))
  const gone = was.flatMap(({ project, text, time }, i): Thing[] => {
    const later = [...onPage.filter(({ at }) => at >= minuteOf(time)), ...was.filter((one, j) => one.time > time || (one.time === time && j < i))].filter((one) => plain(one.project) === plain(project))
    const made = later.map((one) => madeOf(text, one.text))
    if (!isIn(time) || made.includes('over') || (!DONE.test(text.replace(/\bbeing \p{L}+/giu, 'being')) && isNotDone(text))) return []
    return [{ is: isAllDone(text) && !made.includes('unsure') ? 'done' : 'gone from the page', project, text, at: time, ...lineOf({ project, lines: [text], passing: {} }, text, now) }]
  })
  const all = [...needs, ...now_, ...gone], projects = [...new Set([...sections.map(({ project }) => project), ...all.map(({ project }) => project)])]
  return all.filter((one) => !wasTold(one, before, projects, all)).sort((a, b) => KINDS.indexOf(a.is) - KINDS.indexOf(b.is) || b.at - a.at)
}

const upper = (text: string): string => text.replace(/^./u, (first) => first.toUpperCase())
/** How many more there are, and that something is wrong with some. */
function moreSaid(rest: Thing[]): string {
  const n = rest.length, bad = rest.filter(({ is }) => is === 'stuck').length
  if (!n) return ''
  if (!bad) return `${upper(counted(n))} more besides.`
  return bad === n ? `${upper(counted(n))} more ${n === 1 ? 'has' : 'have'} trouble.` : `${upper(counted(n))} more, and ${counted(bad)} of those ${bad === 1 ? 'has' : 'have'} trouble.`
}

/** The answer. Undefined where code is not sure of one, or one of the first has no words for the ear: the model tells it then, from the same lines. */
export function stretchSaid(asked: StretchAsked): Going | undefined {
  const { stretch, open, behind } = asked, all = gathered(asked), first = all.slice(0, TOLD)
  if (all.some(({ is }) => is === 'gone from the page') || first.some(({ line }) => !line)) return undefined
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
