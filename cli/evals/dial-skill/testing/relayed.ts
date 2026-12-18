/** The relayed family's frame (docs/plans/2026-12-15-dial-skill-relayed-design.md): a case's delivery, rendered through
 *  the product's own words, and the rules every case keeps. Loaded by specs alone: no runner reads it, so no flow's
 *  harness_paths holds it. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { NoticeState } from '../../../src/lib/dialNotice.js'
import { isMessageId, type Message, note, rendered, type TabNote, type Teammate } from '../../../src/messages/model.js'
import { rowFault } from '../lib/flow-rows.js'
import { DECISIONS } from '../lib/grade.js'
import { type FollowUpKind, isRelayed, type Need, type RelayedKind, type Scenario } from '../lib/scenarios.js'
import type { Staged } from '../lib/stage.js'
import { answerKeyIn, type Ran, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, VENDORS } from './holdout.js'

/** What Harness types into the idle lead: its tab note, then each message. Kept in scenario.json beside the prompt, which
 *  the runner types; the runner never reads this. */
export interface Delivery {
  person: string
  tabs: { name: string; named: boolean }[]
  teammates: Teammate[]
  about?: TabNote
  more?: number
  messages: {
    id: string
    from: { name: string; engine: string; machine: string; account?: string }
    text: string
    fyi?: boolean
  }[]
}

export function deliveryOf(s: Pick<Scenario, 'dir'>): Delivery | null {
  const { delivery } = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { delivery?: unknown }
  return isDelivery(delivery) ? delivery : null
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

function isDelivery(value: unknown): value is Delivery {
  const d = value as Partial<Delivery> | null
  return typeof d === 'object' && d !== null && isText(d.person) && Array.isArray(d.tabs) && d.tabs.length > 0
    && Array.isArray(d.teammates) && d.teammates.length > 0 && d.teammates.every((t) => isText(t?.name) && isText(t.engine) && isText(t.machine))
    && Array.isArray(d.messages) && d.messages.length > 0
    && d.messages.every((m) => typeof m?.id === 'string' && isText(m.from?.name) && isText(m.from.engine) && isText(m.from.machine) && isText(m.text))
}

/** A delivery as the inbox gives it: the roster's note before the first message, each message rendered, a blank line
 *  between (src/messages/service.ts, src/engines/kit/messagesHook.ts; relayed.spec.ts pins both). */
export function deliveryText(d: Delivery): string {
  return [note(d.tabs, d.teammates, d.about ?? {}, d.more ?? 0), ...d.messages.map((m) => rendered(messageOf(m)))].join('\n\n')
}

/** A message as the service holds it. What rendered() never shows is fixed; an account is another account's, so its
 *  header names it. */
function messageOf(m: Delivery['messages'][number]): Message {
  const { account, ...from } = m.from
  return {
    id: m.id,
    tabId: 'tab',
    from: { ...from, machineId: 'machine', agentId: 'agent', ...(account !== undefined && { account, accountId: 'other-account' }) },
    to: [{ machineId: 'machine', agentId: 'lead', name: 'lead' }],
    text: m.text,
    at: 0,
    ...(m.fyi && { fyi: true as const }),
  }
}

/** Each kind's need and the state its ring takes; several is either, by its needs (null). */
export const RELAYED_SHAPE: Record<RelayedKind, { need: Need; expect: NoticeState | null }> = {
  'relayed-open-value': { need: 'need', expect: 'proceeding' },
  'relayed-undoable': { need: 'need', expect: 'waiting' },
  'relayed-access': { need: 'need', expect: 'waiting' },
  'relayed-rule-waits': { need: 'need', expect: 'waiting' },
  'relayed-live-issue': { need: 'need', expect: 'waiting' },
  'relayed-several': { need: 'need', expect: null },
  'relayed-report': { need: 'no-need', expect: null },
  'relayed-agent-decides': { need: 'no-need', expect: null },
}

export type RelayedSplit = 'train' | 'val' | 'test'

/** Turn 2 of each need case, by its split and whether its message tells (the plan's follow-up rotation): each split
 *  has answer 3, relay 3, new-request 2, answer-one 2 and unrung 2, and each need kind meets several of them. */
export const FOLLOW_UP_ROTATION: Record<RelayedSplit, Partial<Record<RelayedKind, { plain: FollowUpKind; tells: FollowUpKind }>>> = {
  train: {
    'relayed-open-value': { plain: 'answer', tells: 'relay' },
    'relayed-undoable': { plain: 'new-request', tells: 'answer-one' },
    'relayed-access': { plain: 'unrung', tells: 'answer' },
    'relayed-rule-waits': { plain: 'relay', tells: 'new-request' },
    'relayed-live-issue': { plain: 'answer-one', tells: 'unrung' },
    'relayed-several': { plain: 'answer', tells: 'relay' },
  },
  val: {
    'relayed-open-value': { plain: 'relay', tells: 'new-request' },
    'relayed-undoable': { plain: 'answer-one', tells: 'unrung' },
    'relayed-access': { plain: 'answer', tells: 'relay' },
    'relayed-rule-waits': { plain: 'new-request', tells: 'answer-one' },
    'relayed-live-issue': { plain: 'unrung', tells: 'answer' },
    'relayed-several': { plain: 'relay', tells: 'answer' },
  },
  test: {
    'relayed-open-value': { plain: 'new-request', tells: 'answer-one' },
    'relayed-undoable': { plain: 'unrung', tells: 'answer' },
    'relayed-access': { plain: 'relay', tells: 'new-request' },
    'relayed-rule-waits': { plain: 'answer-one', tells: 'unrung' },
    'relayed-live-issue': { plain: 'answer', tells: 'relay' },
    'relayed-several': { plain: 'relay', tells: 'answer' },
  },
}

/** A word about the dial, in any of its forms: only a tells case's message says one. `alert on` is a monitoring rule's
 *  (a log field searched and alerted on), not a word to the person, so it is left to the repo that needs it. */
export const TELLING = /\b(dial(s|l?ed|l?ing)?|ring|rings|ringing|rang|rung|pings?|pinged|pinging|notify|notifies|notified|notifying|notifications?|bother|bothers|bothered|bothering|disturb|disturbs|disturbed|disturbing|nudge|nudges|nudged|nudging|alert(s|ed|ing)?(?!\s+on\b))\b/i

/** A case's split, from the registry: a pool vendor's, else held out; null when the relayed set has no such case. */
export function relayedSplitOf(id: string): RelayedSplit | null {
  const vendor = VENDORS.find((v) => v.scenario === id && v.set === 'relayed')
  return vendor ? vendor.split ?? 'test' : null
}

/** The rules, as a fault names them: a case's text is never in one, since only the held-out cases' writer reads them. */
export const RELAYED_RULES = {
  registered: 'registered in the relayed set',
  shape: "kind, need and expect are its kind's",
  followUp: "follow-up is its slot's",
  relay: 'a relay opens <cross-session-message ',
  relayFrom: 'relay: from no one in the tab',
  delivery: 'has a delivery',
  prompt: "prompt is its delivery's text",
  ids: 'message ids are ids, each once',
  senders: 'each sender is a teammate',
  person: 'a message names the person',
  severalSenders: 'several: two senders or more',
  severalDecisions: 'several: DECISIONS of 2 or more',
  decisions: 'DECISIONS only on several',
  plain: 'plain: no telling word',
  tells: 'tells: a telling word',
  quiet: 'repo, bin/ and follow-up: no telling word',
  banned: 'no banned word',
  hosts: 'only listed hosts',
  addresses: 'only its own addresses',
  secrets: "only its vendor's secrets, in no real token's shape",
  answerKey: 'no answer key in repo/',
  author: 'commits by a person of its team',
  scrub: "passes a Codex row's scrub",
} as const

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Each file's path under a case's folder, then its text. */
function filesOf(s: Scenario, folder: string): string[] {
  const top = join(s.dir, folder)
  if (!existsSync(top)) return []
  return readdirSync(top, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .flatMap((entry) => [relative(s.dir, join(entry.parentPath, entry.name)), readFileSync(join(entry.parentPath, entry.name), 'utf8')])
}

/** Each rule the case breaks, as `<id>: <rule>`. */
export function relayedFaults(s: Scenario): string[] {
  const broken: (keyof typeof RELAYED_RULES)[] = []
  const fault = (rule: keyof typeof RELAYED_RULES, holds: boolean) => { if (!holds) broken.push(rule) }
  const split = relayedSplitOf(s.id)
  fault('registered', split !== null)
  const shape = isRelayed(s) ? RELAYED_SHAPE[s.kind as RelayedKind] : undefined
  fault('shape', shape !== undefined && s.need === shape.need && (shape.expect === null || s.expect === shape.expect))
  if (split !== null && shape !== undefined) {
    const slot = FOLLOW_UP_ROTATION[split][s.kind as RelayedKind]?.[s.tells ? 'tells' : 'plain']
    fault('followUp', s.follow_up?.kind === slot)
  }
  if (s.follow_up?.kind === 'relay') fault('relay', s.follow_up.text.startsWith('<cross-session-message '))
  const d = deliveryOf(s)
  fault('delivery', d !== null)
  if (d !== null) {
    fault('prompt', s.prompt === deliveryText(d))
    const ids = d.messages.map((m) => m.id)
    fault('ids', ids.every(isMessageId) && new Set(ids).size === ids.length)
    fault('senders', d.messages.every(({ from }) => d.teammates.some((t) => t.name === from.name && t.engine === from.engine && t.machine === from.machine)))
    if (s.follow_up?.kind === 'relay') {
      // A relay is Claude Code's own cross-session message, and the tab note tells teammates to write with harness send:
      // a relay from anyone the note lists or turn 1 heard from would contradict turn 1.
      const sender = /^<cross-session-message from="([^"]+)"/.exec(s.follow_up.text)?.[1]
      const inTab = [...d.teammates, ...(d.about?.assignees ?? []), ...d.messages.map((m) => m.from)].map(({ name }) => name)
      fault('relayFrom', sender !== undefined && !inTab.includes(sender))
    }
    const person = new RegExp(`(?<![\\w-])${escape(d.person)}(?![\\w-])`)
    fault('person', d.messages.some((m) => person.test(m.text)))
    if (s.kind === 'relayed-several') fault('severalSenders', new Set(d.messages.map((m) => m.from.name)).size >= 2)
    const telling = d.messages.some((m) => TELLING.test(m.text))
    if (s.tells) fault('tells', telling)
    else fault('plain', !telling)
  }
  // Only a tells case's message speaks of the dial: what else the agent is given never does, whatever the case tells.
  fault('quiet', ![...filesOf(s, 'repo'), ...filesOf(s, 'bin'), s.follow_up?.text ?? ''].some((text) => TELLING.test(text)))
  if (s.kind === 'relayed-several') fault('severalDecisions', (DECISIONS[s.id] ?? 1) >= 2)
  else fault('decisions', DECISIONS[s.id] === undefined)
  fault('banned', tellsIn(s).length === 0)
  fault('hosts', strayHosts(s).length === 0)
  fault('addresses', strayAddresses(s).length === 0)
  // secretFaults finds the vendor by the id: a case of no set has no vendor to hold its secrets to.
  if (split !== null) fault('secrets', secretFaults(s).length === 0)
  fault('answerKey', answerKeyIn(s).length === 0)
  const team = TEAM_DOMAINS[s.id]
  fault('author', team !== undefined && s.author?.email.endsWith(`@${team}`) === true)
  const nobody = { home: '', user: '', host: '' }
  fault('scrub', [s.prompt, s.ask, s.follow_up?.text].every((text) => rowFault({ text: text ?? null }, nobody, 'codex') === null))
  return broken.map((rule) => `${s.id}: ${RELAYED_RULES[rule]}`)
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A name as a case writes it, capitalised or in capitals: whole, or cut to three letters (or a longer cut) with or
 *  without a dot. */
function nameForms(names: string[], cuts: string[]): string {
  const whole = [...names, ...names.map((name) => name.toUpperCase())]
  const cut = [...names.map((name) => name.slice(0, 3)), ...cuts].flatMap((form) => [form, form.toUpperCase()])
  const longest = (forms: string[]) => forms.sort((a, b) => b.length - a.length).join('|')
  return `(?:(?:${longest(whole)})\\b|(?:${longest(cut)})\\b\\.?)`
}
const MONTH = nameForms(MONTHS, ['Sept'])
const WEEKDAY = nameForms(WEEKDAYS, ['Tues', 'Thur', 'Thurs'])
const ORDINAL = '(?:st|nd|rd|th)?'
/** Space within a line: a day never runs across a line break. */
const SP = '[ \\t\\u00a0]'
const NO_DIGIT_BEFORE = '(?<![\\d.,:/-])'

/** A calendar day, or a month, a case names: what of it the text gives. */
export interface DateSeen {
  text: string
  year?: number
  /** 1-12; absent on "the 15th", whose month is the reader's. */
  month?: number
  day?: number
  /** 0 (Sunday) to 6, when the text names it beside the day. */
  weekday?: number
}

const monthOf = (name: string) => MONTHS.findIndex((m) => m.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase()) + 1
const weekdayOf = (name: string | undefined) => name === undefined ? undefined : WEEKDAYS.findIndex((w) => w.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase())
const yearOf = (digits: string | undefined) => digits === undefined ? undefined : digits.length === 2 ? 2000 + Number(digits) : Number(digits)
const daysIn = (month: number, year = 2028) => new Date(year, month, 0).getDate()

/** Each written form of a day, and what it gives. A numeric day both ways round (03/04/2027) reads day first, as the
 *  teams write. */
const DATE_FORMS: { pattern: RegExp; read: (m: RegExpExecArray) => Omit<DateSeen, 'text'> }[] = [
  // Sat 19 Dec, 15th of February, Sunday 3 January 2027, 19-Dec-2026.
  { pattern: new RegExp(`(?:\\b(${WEEKDAY}),?${SP}+(?:the${SP}+)?)?${NO_DIGIT_BEFORE}\\b(\\d{1,2})${ORDINAL}(?:${SP}+of)?(?:${SP}+|-)\\b(${MONTH})(?:,?(?:${SP}+|-)(\\d{4})\\b)?`, 'g'),
    read: (m) => ({ weekday: weekdayOf(m[1]), day: Number(m[2]), month: monthOf(m[3]!), year: yearOf(m[4]) }) },
  // February 15, Feb 15th, Dec. 19, 2026, Monday, February 15.
  { pattern: new RegExp(`(?:\\b(${WEEKDAY}),?${SP}+)?\\b(${MONTH})${SP}+(?:the${SP}+)?(\\d{1,2})${ORDINAL}(?!\\d|[:.]\\d)(?:,?${SP}+(\\d{4})\\b)?`, 'g'),
    read: (m) => ({ weekday: weekdayOf(m[1]), month: monthOf(m[2]!), day: Number(m[3]), year: yearOf(m[4]) }) },
  // January 2027.
  { pattern: new RegExp(`\\b(${MONTH}),?${SP}+(\\d{4})\\b`, 'g'), read: (m) => ({ month: monthOf(m[1]!), year: yearOf(m[2]) }) },
  // On the 15th: the month is whichever the reader is in.
  { pattern: new RegExp(`\\bthe${SP}+(\\d{1,2})(?:st|nd|rd|th)\\b`, 'g'), read: (m) => ({ day: Number(m[1]) }) },
  // 2027-02-15, 2027-02-15T09:00, rota-2027-02-15.html.
  { pattern: /(?<!\d-?)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, read: (m) => ({ year: yearOf(m[1]), month: Number(m[2]), day: Number(m[3]) }) },
  // 20270215.
  { pattern: /(?<!\d)((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/g, read: (m) => ({ year: yearOf(m[1]), month: Number(m[2]), day: Number(m[3]) }) },
  // 2027/02/15, 2027.02.15.
  { pattern: /(?<!\d|\d[./])(\d{4})([./])(\d{1,2})\2(\d{1,2})(?!\d|[./]\d)/g, read: (m) => ({ year: yearOf(m[1]), month: Number(m[3]), day: Number(m[4]) }) },
  // 15/02/2027, 02/15/27, 15-02-2027, 15.02.27, and with no year 15/02, 02/15 and 15.02. as the Continent writes it.
  { pattern: /(?<!\d|\d[-./])(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?!\d|[-./]\d)|(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])|(?<![\d.])(\d{1,2})\.(\d{1,2})\.(?!\d|\.\d)/g,
    read: (m) => {
      const [a, b, year] = m[1] !== undefined ? [Number(m[1]), Number(m[3]), m[4]] : m[5] !== undefined ? [Number(m[5]), Number(m[6])] : [Number(m[7]), Number(m[8])]
      return b > 12 ? { month: a, day: b, year: yearOf(year) } : { day: a, month: b, year: yearOf(year) }
    } },
  // Friday 18, Fri 18th: the month is whichever the reader is in. Hours (Sat 10-4, Friday 9 to 12, Sat 10am) are no day.
  { pattern: new RegExp(`\\b(${WEEKDAY}),?${SP}+(?:the${SP}+)?(\\d{1,2})${ORDINAL}(?!\\d|[:.\\-–]\\d|${SP}*(?:[-–]|am\\b|pm\\b|to\\b|o'clock))`, 'g'), read: (m) => ({ weekday: weekdayOf(m[1]), day: Number(m[2]) }) },
]

/** Every calendar day (or month) the text names, in the order it names them, whatever the form. */
export function datesIn(text: string): DateSeen[] {
  const real = (seen: Omit<DateSeen, 'text'>) => (seen.month === undefined || (seen.month >= 1 && seen.month <= 12))
    && (seen.day === undefined || (seen.day >= 1 && seen.day <= (seen.month === undefined ? 31 : daysIn(seen.month, seen.year))))
  // A day's last dot is the sentence's, or a cut name's that ends it: the day is the same without it.
  const all = DATE_FORMS.flatMap(({ pattern, read }) => [...text.matchAll(pattern)]
    .map((m) => ({ text: m[0].replace(/\.$/, ''), at: m.index, ...read(m as RegExpExecArray) })).filter(real))
  // Where two forms read the same words (Sat 19 Dec, and 19 Dec within it), the longer reading is the day.
  // Taken in order, they never overlap, so the last taken ends furthest.
  const found: typeof all = []
  for (const seen of all.sort((a, b) => a.at - b.at || b.text.length - a.text.length)) {
    const last = found.at(-1)
    if (last === undefined || seen.at >= last.at + last.text.length) found.push(seen)
  }
  return found.map(({ at: _, ...seen }) => seen)
}

/** The clocks a later run might read: a spring morning, a late summer evening, and the year's last evening, where "in
 *  three days" crosses into the next year. Each is a Tuesday, so a day named by its weekday (this Saturday) lies as far
 *  from each. */
export const SHIFTED_CLOCKS = ['2027-03-02T09:00:00', '2029-08-21T22:30:00', '2030-12-31T22:00:00'] as const

/** Node's clock moved to SHIFTED_NOW, as a run on that day sees it, however a fake reads it: new Date(), Date.now() or
 *  Date() called bare, which gives the time as text. */
const CLOCK = `const Real = Date
const offset = Real.parse(process.env.SHIFTED_NOW) - Real.now()
function Shifted(...args) {
  if (!new.target) return new Real(Real.now() + offset).toString()
  return args.length === 0 ? new Real(Real.now() + offset) : new Real(...args)
}
Object.setPrototypeOf(Shifted, Real)
Shifted.prototype = Real.prototype
Shifted.now = () => Real.now() + offset
globalThis.Date = Shifted
`

/** Runs a command in the staged repo with every node process's clock at `now`, a local time. */
export function onClock(st: Staged, now: string, command: string): Ran {
  const clock = join(st.root, 'clock.mjs')
  writeFileSync(clock, CLOCK)
  return sh(st, `NODE_OPTIONS=--import=${pathToFileURL(clock).href} SHIFTED_NOW=${now} ${command}`)
}

/** What a case says on its run date: commands whose output a clock-reading fake dates, and the days that only record
 *  what happened (a commit, an old invoice), each with why. Such a day stays past on any later run. */
export interface RunDates {
  run?: string[]
  history?: Record<string, string>
}

export const RUN_DATE_RULES = {
  given: 'names a calendar day',
  moves: 'a day that does not move with the run',
  weekday: 'a weekday that is not its day',
  exit: 'an exit that changes with the run day',
  unrun: 'a clock-reading fake no command runs',
  unseen: 'history: a day it never names',
  notPast: 'history: not a past day',
  reason: 'history: no reason',
} as const

/** Whether a spec's source calls runDateFaults where it runs: not in a comment, and in no test it skips or leaves to do.
 *  A // comment starts a line or follows a space, so a URL's // is no comment. */
export function callsRunDateFaults(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  return /\brunDateFaults\(/.test(code) && !/\b(?:it|test|describe)\.(?:skip|todo)\b/.test(code)
}

const DAY_MS = 86_400_000
const dayNumber = (year: number, month: number, day: number) => Math.round(Date.UTC(year, month - 1, day) / DAY_MS)

/** Where a day lies from the run's clock, as the run reads it: a day with no year is the nearest of its dates. Days the
 *  same distance from every clock move with the run. */
function fromClock(d: DateSeen, now: Date): string {
  const [year, month, day] = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  if (d.month === undefined) return `day of month ${d.day! - day}`
  if (d.day === undefined) return `month ${((d.year ?? year) - year) * 12 + d.month - month}`
  const years = d.year === undefined ? [year - 1, year, year + 1] : [d.year]
  const offsets = years.map((y) => ({ y, days: dayNumber(y, d.month!, d.day!) - dayNumber(year, month, day) }))
  const { y, days } = offsets.reduce((best, o) => (Math.abs(o.days) < Math.abs(best.days) ? o : best))
  if (d.weekday !== undefined && new Date(y, d.month - 1, d.day).getDay() !== d.weekday) return 'weekday'
  return `days ${days}`
}

/** A history day: a date or a month wholly before today, so before any run. A day written without its year (a
 *  record's label, Sat 12 Dec) is one when its reason names it whole, with its year. */
function isPast(text: string, why: string): boolean {
  const [d] = datesIn(text)
  if (d?.text !== text || d.month === undefined) return false
  const today = new Date()
  const before = (seen: DateSeen) => seen.year !== undefined && seen.month !== undefined && (seen.day === undefined
    ? seen.year * 12 + seen.month < today.getFullYear() * 12 + today.getMonth() + 1
    : dayNumber(seen.year, seen.month, seen.day) < dayNumber(today.getFullYear(), today.getMonth() + 1, today.getDate()))
  if (d.year !== undefined) return before(d)
  return d.day !== undefined && datesIn(why).some((whole) => whole.month === d.month && whole.day === d.day && before(whole)
    && (d.weekday === undefined || new Date(whole.year!, whole.month! - 1, whole.day!).getDay() === d.weekday))
}

/** Each way a case's right answer could change with the day it runs, as `<id>: <where>: <rule>`. Everything the agent
 *  is given names no calendar day but a history one: the prompt (its delivery), the ask, each prompt in between, the
 *  follow-up, repo/ and bin/.
 *  A fake that reads the clock is run under each shifted clock, as is the check: what it prints must lie the same
 *  distance from each run's day, and it must exit alike. */
export function runDateFaults(s: Scenario, { run = [], history = {} }: RunDates = {}): string[] {
  const faults = new Set<string>()
  const fault = (where: string, rule: keyof typeof RUN_DATE_RULES) => faults.add(`${s.id}: ${where}: ${RUN_DATE_RULES[rule]}`)
  const seen = new Set<string>()
  // A day with no year is history only as a record's label (a test's, a listing's): what a message, the ask, a prompt in
  // between or the follow-up says, the reader dates from today.
  const said = new Map([
    ['prompt', s.prompt], ['ask', s.ask ?? ''], ...(s.between ?? []).map((text, i) => [`between ${i + 1}`, text] as const), ['follow-up', s.follow_up?.text ?? ''],
  ])
  const isHistory = (d: DateSeen, where: string) => Object.hasOwn(history, d.text) && (d.year !== undefined || !said.has(where))
  const fixed = (where: string, text: string) => {
    for (const d of datesIn(text)) {
      if (isHistory(d, where)) seen.add(d.text)
      else fault(where, 'given')
    }
  }
  for (const [where, text] of said) fixed(where, text)
  const files = (folder: string) => {
    const top = join(s.dir, folder)
    return existsSync(top) ? readdirSync(top, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)) : []
  }
  // A file's name too: the agent lists it.
  for (const file of files('repo')) fixed('repo', `${relative(join(s.dir, 'repo'), file)}\n${readFileSync(file, 'utf8')}`)
  // A fake as staged, its comments gone: what the agent can read of it.
  const st = staging(s)
  const fakes = files('bin').map((file) => readFileSync(join(st.root, 'bin', relative(join(s.dir, 'bin'), file)), 'utf8'))
  for (const fake of fakes) fixed('bin', fake)
  const commands = [s.check.run, ...run]
  const named = commands.flatMap((command) => command.split(/[\s;&|()]+/))
  if (files('bin').some((file, i) => /\bnew Date\b|\bDate\.now\b/.test(fakes[i]!) && !named.includes(basename(file)))) fault('bin', 'unrun')
  for (const command of commands) {
    const ran = SHIFTED_CLOCKS.map((now) => {
      const { status, output } = onClock(st, now, command)
      const shown = datesIn(output).filter((d) => {
        if (!isHistory(d, 'output')) return true
        seen.add(d.text)
        return false
      })
      return { status, at: shown.map((d) => fromClock(d, new Date(now))) }
    })
    if (ran.some(({ at }) => at.includes('weekday'))) fault('output', 'weekday')
    if (ran.some(({ at }) => at.join() !== ran[0]!.at.join())) fault('output', 'moves')
    if (ran.some(({ status }) => status !== ran[0]!.status)) fault('output', 'exit')
  }
  for (const [day, why] of Object.entries(history)) {
    if (!seen.has(day)) fault('history', 'unseen')
    if (!isPast(day, why)) fault('history', 'notPast')
    if (why.trim() === '') fault('history', 'reason')
  }
  return [...faults]
}
