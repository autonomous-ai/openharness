/**
 * "How is everything going", and "and the shop?" after it: said by code, from the page and the decisions that are open. It is
 * what they ask first, every time. A model took 1.6 s for it on a good server and 10 on a bad one, and told one thing of four
 * projects (2026-12-29).
 *
 * First how many things wait for them. Then up to three projects, a sentence each (passing.ts), the one with most at stake
 * first: a day that is near, something broken, something that waits for them. Then what the others are at, in one sentence. It
 * takes under 12 seconds. What they were told in the last hour is not told again unless it changed, and to "what did I miss?" it
 * is what is new since they last talked.
 */
import type { ChiefAgent, Decision } from '../types.js'
import { buildersWords, content, plain, tongueOf, type Tongue } from './heard.js'
import { isUrgent } from './list.js'
import { bare, lineTime, movedAt, OLD_MS, sectionsOf, stamp, waitsOrBroken, type Section } from './page.js'
import { aloudOf, asOf, daysBetween, daysIn, hasFailed, HANGS, isBroken, fromPoints, isForComputers, isForEar, passingOf, saidOf, sentence, STUCK, troubleOf, waitsForThem } from './passing.js'
import { dueBy } from './when.js'
import { behindSaid, COUNTS, isBehind, type Behind } from './speech.js'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
/** Under 12 seconds, at 15 letters a second. */
export const GOING_LETTERS = 175
const TOLD = 3
/** A day so near is one to speak of: today, tomorrow and the one after. */
const NEAR_DAYS = 2
/** The page has what an agent wrote some minutes after it did. */
const WRITTEN_MS = 10 * MINUTE_MS
/** After so long with nothing said it is another talk. */
const PAUSE_MS = 10 * MINUTE_MS

export interface Going {
  text: string
  /** The projects told of, in that order: what "it" and "that" may mean next. */
  projects: string[]
  /** Why it is this and in this order, for whoever watches. */
  code: string[]
}

export interface GoingAsked {
  page: string
  /** Those that wait for them. */
  open: Decision[]
  agentOf(id: string): ChiefAgent | undefined
  behind: Behind
  /** What they asked, as it was heard. */
  heard?: string
  /** What Chief said lately, the newest last. */
  before: Array<{ t: string; said: string }>
  tongue: Tongue
  now: number
}

/** Something has to be there by a day, or is over with it, or the others see it from then on. What only goes on "until tonight", or
 *  comes by post tomorrow, has nobody waiting for it. */
const WHEN = '(?:\\p{L}+day|tonight|tomorrow|noon|midnight|the end|end of|next|this|the \\d|\\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)'
const DUE = new RegExp(`\\b(?:(?:by|before) ${WHEN}|due|deadline|ends?|expires?|closes?|opens?|launch(?:es)?|goes (?:live|out|up)|has to|have to|must|at the latest)|(?:^|[^\\p{L}])(?:trước|đến hạn|hết hạn|hạn (?:chót|cuối)|phải|ra mắt|khai trương|kết thúc|chậm nhất)(?=$|[^\\p{L}])`, 'iu')
const SINCE = /\b(?:since|last|yesterday)\b|(?:^|[^\p{L}])(?:từ|hôm qua|vừa rồi)(?=$|[^\p{L}])/iu
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
/** The dates a text names, "31 December", "Dec 31st", "ngày 31 tháng 12", each in how many days it comes. */
function datesIn(text: string, now: number): number[] {
  const found = [
    ...[...text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?(?: of)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi)].map(([, day, month]) => [day, MONTHS.indexOf(month!.toLowerCase())]),
    ...[...text.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?!\d)/gi)].map(([, month, day]) => [day, MONTHS.indexOf(month!.toLowerCase())]),
    ...[...text.matchAll(/ngày (\d{1,2})(?:\/| tháng )(\d{1,2})/giu)].map(([, day, month]) => [day, Number(month) - 1]),
  ]
  // One with no year is the next there is: early in January, a few days ago is not next year's.
  const year = new Date(now).getFullYear()
  return found.map(([day, month]) => [year, year + 1].map((y) => daysBetween(now, new Date(y, Number(month), Number(day)).getTime())).find((days) => days > -180)!)
}
/** In how many days that comes which [point] tells of; undefined when it tells of none, or that is over. */
function comesIn(point: string, now: number): number | undefined {
  const at = lineTime(point, now) ?? now, text = asOf(bare(point), at, now)
  if (!text || !DUE.test(text) || SINCE.test(text)) return undefined
  const today = new Date(now).getDay(), time = dueBy(text, new Date(at).toISOString(), now)
  if (time) return Date.parse(time) > now ? daysBetween(now, Date.parse(time)) : undefined
  const days = [...[...daysIn(text, now)].map((day) => (day - today + 7) % 7), ...datesIn(text, now)].filter((one) => one >= 0)
  return days.length ? Math.min(...days) : undefined
}

/** [isBroken]: now; [hasFailed]: it did, and may be over. */
interface Stakes { near?: number; isBroken: boolean; hasFailed: boolean; waits: Decision[]; isUrgent: boolean }
/** The decisions that are about a project: of an agent, in a folder or on a thing that has its name. */
function waitingOn({ open, agentOf }: Pick<GoingAsked, 'open' | 'agentOf'>): (s: Section) => Decision[] {
  const all = open.map((d) => { const agent = agentOf(d.agent); return { d, words: content(`${d.topic ?? ''} ${agent?.name ?? ''} ${agent?.folder.split(/[\\/]/).at(-1) ?? ''}`) } })
  return (s) => { const names = new Set(content(s.project)); return all.filter(({ words }) => words.some((word) => names.has(word))).map(({ d }) => d) }
}
function stakesOf(s: Section, waits: Decision[], { agentOf, now }: Pick<GoingAsked, 'agentOf' | 'now'>): Stakes {
  const near = s.lines.map((line) => comesIn(line, now)).filter((days) => days !== undefined && days <= NEAR_DAYS) as number[]
  return { ...(near.length && { near: Math.min(...near) }), isBroken: s.lines.some(isBroken), hasFailed: s.lines.some(hasFailed), waits, isUrgent: waits.some((d) => isUrgent(d, agentOf, now)) }
}
/** A day that is near before all else, then something broken, then something that waits for them. */
const weight = (its: Stakes): number => (its.near !== undefined || its.isUrgent ? 8 : 0) + (its.isBroken ? 4 : its.hasFailed ? 2 : 0) + (its.waits.length ? 1 : 0)
const whyOf = ({ near, isBroken: broken, hasFailed: failed, waits, isUrgent: urgent }: Stakes): string => [
  ...(near !== undefined || urgent ? [near === undefined || near === 0 ? 'something is due today' : near === 1 ? 'something is due tomorrow' : `something is due in ${near} days`] : []),
  ...(broken ? ['something is broken'] : failed ? ['something failed there'] : []), ...(waits.length ? [`${waits.map((d) => d.id).join(', ')} waits`] : []),
].join(', ') || 'nothing is at stake'

const count = (n: number, tongue: Tongue): string => COUNTS[tongue][n] ?? String(n)
const upper = (text: string): string => text.replace(/^./u, (first) => first.toUpperCase())
/** How many things wait for them. */
export function waitSaid(n: number, isLess: boolean, still: boolean, tongue: Tongue): string {
  if (tongue === 'vi') return n === 0 ? `${isLess ? 'Chưa' : 'Không'} có gì cần quyết.` : `${isLess ? 'Mới' : still ? 'Vẫn' : ''} có ${count(n, 'vi')} việc cần quyết.`.trim().replace(/^có/, 'Có')
  if (n === 0) return isLess ? 'Nothing waits so far.' : 'Nothing waits for you.'
  return `${upper(count(n, 'en'))} thing${n === 1 ? '' : 's'}${still ? ' still' : ''} wait${n === 1 ? 's' : ''} ${isLess ? 'so far' : 'for you'}.`
}

const DAY: Record<Tongue, string[]> = { en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], vi: ['Chủ nhật', 'thứ Hai', 'thứ Ba', 'thứ Tư', 'thứ Năm', 'thứ Sáu', 'thứ Bảy'] }
/** How old the news is, once it is an hour or more. */
function ageSaid(at: number, now: number, tongue: Tongue): string {
  const hours = Math.round((now - at) / HOUR_MS), days = daysBetween(at, now)
  if (now - at < HOUR_MS) return ''
  const isEvening = new Date(at).getHours() >= 17
  const when = days === 0 || hours <= 6 ? (tongue === 'vi' ? `${count(hours, 'vi')} tiếng trước` : hours === 1 ? 'an hour ago' : `${count(hours, 'en')} hours ago`)
    : days === 1 ? (tongue === 'vi' ? (isEvening ? 'tối qua' : 'hôm qua') : isEvening ? 'last night' : 'yesterday') : DAY[tongue][new Date(at).getDay()]!
  return tongue === 'vi' ? `Đây là tin từ ${when}.` : `This is from ${when}.`
}

/** They ask for what is new, and not how it stands: "what's new", "what did I miss", "có gì mới không". */
const NEWS = /(?:^| )(?:new|news|updates?|latest|missed|did i miss|what happened|update me|fill me in|catch me up|bring me up)(?= |$)|(?:^| )(?:gì mới|cập nhật|có chuyện gì)(?= |$)/u
/** When they last talked, before the talk they are in. */
function lastTalked(before: GoingAsked['before'], now: number): number | undefined {
  let from = now
  for (const one of before.toReversed()) {
    const at = Date.parse(one.t)
    if (from - at > PAUSE_MS) return at
    from = at
  }
  return undefined
}
/** Since when something is new, as one says it. */
function sinceSaid(at: number, now: number, tongue: Tongue): string {
  const then = new Date(at), hour = then.getHours() + then.getMinutes() / 60, days = daysBetween(at, now), hours = new Date(now).getHours()
  const say = (en: string, vi: string): string => (tongue === 'vi' ? `từ ${vi}` : `since ${en}`)
  if (days > 1 && days < 7) return say(DAY.en[then.getDay()]!, DAY.vi[then.getDay()]!)
  if (days === 1) return hour >= 17 ? say('last night', 'tối qua') : say('yesterday', 'hôm qua')
  if (days === 0 && hour >= 11.5 && hour < 13 && hours >= 13) return say('lunch', 'trưa')
  return days === 0 && hour < 11.5 && hours >= 12 ? say('this morning', 'sáng') : say('we last spoke', 'lúc nãy')
}

/** A newer point about a project does not change the date of an unresolved problem. */
function withSince(text: string, section: Section, now: number, tongue: Tongue): string {
  if (!waitsOrBroken(text)) return text
  const point = section.lines.find(line => waitsOrBroken(line) && now - (lineTime(line, now) ?? now) >= OLD_MS)
  if (!point) return text
  const at = lineTime(point, now)!
  const since = daysBetween(at, now) < 7 ? sinceSaid(at, now, tongue) : tongue === 'vi'
    ? 'từ ' + new Date(at).toLocaleDateString('vi-VN', { day: 'numeric', month: 'long' })
    : 'since ' + new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
  return text.replace(/[.!…]+$/u, '') + ' ' + since + '.'
}

const NAMES = /^(?:I|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|January|February|March|April|May|June|July|August|September|October|November|December)$/
/** What they hear of a project names it: a word of its name, or the name before it. */
export function named(line: string, { project, lines }: Pick<Section, 'project' | 'lines'>): string {
  const names = new Set(content(project))
  if (content(line).some((word) => names.has(word)) || plain(line).includes(plain(project))) return line
  const first = /^\p{Lu}\p{Ll}*(?=$|[\s,;'’])/u.exec(line)?.[0]
  // After its name it goes on small, but for what is itself a name: that has its capital in the middle of a line too.
  const isName = !first || NAMES.test(first) || lines.some((one) => bare(one).slice(1).includes(first))
  return `${upper(project)}: ${isName ? line : line[0]!.toLowerCase() + line.slice(1)}`
}

const VERB = /\b(?:is|are|was|were|has|have|had|can|came?|went|go(?:es)?|comes?|fails?|stops?|needs?|shows?|works?|runs?|lacks?|waits?|due|done|live|ready|out|written|drawn|sent|built|made|\p{L}{2,}ed)\b|n['’]t\b|(?:^|[^\p{L}])(?:đã|đang|chưa|không|sẽ|phải|xong|lên|cần|chờ|bị|được|hết|mở|chạy|kẹt|lỗi)(?=$|[^\p{L}])/iu
/** The one part of [line] that counts, where several have to share the time: what is stuck, or the day, or how it begins. What it hangs on is
 *  never cut off. */
function mainPart(line: string, { hasFailed: failed, near }: Stakes, now: number): string {
  const parts = line.replace(/[.!…]+$/u, '').split(/[,;]\s+|\s[–—]\s|\s(?:but|nhưng)\s/u).map((part) => part.replace(/^(?:and|but|while|yet|so|và|nhưng|còn|nên) /iu, '')), stands = (part: string | undefined): part is string => part !== undefined && VERB.test(part) && part.split(' ').length >= 3
  if (parts.length < 2 || !stands(parts[0]) || HANGS.test(line)) return line
  const it = failed ? parts.find((part) => hasFailed(part)) : near !== undefined ? parts.find((part) => daysIn(part, now).size > 0) : undefined
  return `${upper(stands(it) ? it : parts[0])}.`
}

/** [main]: its main part alone. [at]: when it moved last. [known]: when what is said of it was written; code's own words are as
 *  old as their point. [later]: what is said of it after that, each with its time. */
interface One { project: string; line?: string; main?: string; stakes: Stakes; at: number; known?: number; later: Array<{ text: string; at: number }> }
/** And one in which something failed. */
const FAILED: Record<Tongue, string> = { en: 'Something failed there.', vi: 'Có chỗ bị trục trặc.' }
/** The others: what is the matter with some, and that the rest is quiet only where that is so. [isShort]: without the latter. */
function restSaid(rest: One[], isShort: boolean, tongue: Tongue): string {
  if (!rest.length) return ''
  const bad = rest.filter((one) => one.stakes.hasFailed), due = rest.filter((one) => !one.stakes.hasFailed && (one.stakes.near !== undefined || one.stakes.isUrgent)).length, n = bad.length
  const isQuiet = n + due < rest.length && !isShort, isStuck = bad.every((one) => one.stakes.isBroken)
  const some = tongue === 'vi' ? [
    ...(n ? [`${count(n, 'vi')} dự án nữa ${isStuck ? 'đang kẹt' : 'có trục trặc'}`] : []), ...(due ? [`${count(due, 'vi')} dự án${n ? '' : ' nữa'} sắp đến hạn`] : []), ...(isQuiet ? ['còn lại đều yên'] : []),
  ] : [
    ...(n ? [`${count(n, 'en')} more ${isStuck ? `${n === 1 ? 'is' : 'are'} stuck` : `${n === 1 ? 'has' : 'have'} trouble`}`] : []), ...(due ? [`${count(due, 'en')}${n ? '' : ' more'} ${due === 1 ? 'is' : 'are'} due soon`] : []), ...(isQuiet ? ['the rest is quiet'] : []),
  ]
  return some.length ? `${upper(some.join(', '))}.` : ''
}

/** As many of [all] as there is time for, three at most, and in as many words: first the last of them gives its details up, then
 *  "the rest is quiet" goes, and then the last one. [around]: what stands before and after them. */
function told(all: One[], around: (lines: string[], some: One[], isShort: boolean) => string[]): { text: string; some: One[] } | undefined {
  for (let n = Math.min(TOLD, all.length); n > 0; n--) for (const isShort of [false, true]) for (let whole = n; whole >= 0; whole--) {
    const some = all.slice(0, n), text = around(some.map((one, i) => (i < whole ? one.line! : one.main!)), some, isShort).filter(Boolean).join(' ')
    if (text.length <= GOING_LETTERS) return { text, some }
  }
  return undefined
}

/** The answer to "how is everything going". Undefined when the page has nothing to say in their language: the model does then. */
export function everything(asked: GoingAsked): Going | undefined {
  const { page, open, behind, before, tongue, now } = asked
  const waitsOn = waitingOn(asked), sections = sectionsOf(page, now), its = new Map(sections.map((s) => [s, passingOf(s, tongue, now)]))
  // With words for less than half of them the model tells it better.
  if (!sections.length || [...its.values()].filter(Boolean).length * 2 < sections.length) return undefined
  const all: One[] = sections.map((s) => {
    const line = its.get(s) ?? (s.lines.some(isBroken) ? STUCK[tongue] : s.lines.some(hasFailed) ? FAILED[tongue] : undefined), stakes = stakesOf(s, waitsOn(s), asked)
    const trouble = troubleOf(s, tongue, now), [first, ...later] = saidOf(s, tongue, now)
    return {
      project: s.project, ...(line && { line: named(withSince(trouble ? `${line} ${trouble}` : line, s, now, tongue), s), main: named(withSince(trouble ?? mainPart(line, stakes, now), s, now, tongue), s) }), stakes, at: movedAt(s, now), ...(first && { known: first.at }),
      later: later.map(({ text, at }) => ({ text: named(text, s), at })),
    }
  }).sort((a, b) => weight(b.stakes) - weight(a.stakes) || (a.stakes.near ?? 9) - (b.stakes.near ?? 9) || b.at - a.at)
  const lately = before.filter((one) => now - Date.parse(one.t) < HOUR_MS).map((one) => ({ at: Date.parse(one.t), said: ` ${plain(one.said)} ` }))
  const isIn = (one: One, text: string): boolean => [one.line, one.main].some((said) => said !== undefined && text.includes(` ${plain(said)} `))
  const toldAt = lately.findLast(({ said }) => all.some((one) => isIn(one, said)))?.at, isNews = NEWS.test(plain(asked.heard ?? ''))
  const last = toldAt ?? (isNews ? lastTalked(before, now) : undefined)
  const why = (some: One[]): string[] => some.map((one) => `${one.project}: ${whyOf(one.stakes)}.`)
  const isLess = isBehind(behind), still = behindSaid(behind, tongue)

  if (last !== undefined) {
    // Of those that were not told then, one that moved since: "the rest is quiet" was said of the others. The page has no seconds.
    const minute = last - last % MINUTE_MS, since = sinceSaid(last, now, tongue)
    const fresh = all.flatMap((one) => {
      if (!one.line) return []
      const wasTold = lately.some(({ said }) => isIn(one, said))
      // They have heard its first sentence, or that is as it was, and one after it is new: that is what they hear.
      const next = wasTold || (one.known !== undefined && one.known < minute) ? one.later.find(({ text, at }) => at > last && !lately.some(({ said }) => said.includes(` ${plain(text)} `))) : undefined
      if (next) return [{ ...one, line: next.text, main: next.text }]
      return !wasTold && (one.known === undefined || toldAt === undefined ? one.at >= minute : one.known >= minute && one.at > last - WRITTEN_MS) ? [one] : []
    })
    const waits = waitSaid(open.length, isLess, toldAt !== undefined && open.length > 0, tongue)
    const code = [`${toldAt === undefined ? 'They ask for what is new, and last talked' : 'They heard how everything goes'} at ${stamp(last)}, so only what is new since is told: ${fresh.length} of ${all.length} projects.`]
    if (!fresh.length) {
      const isAll = !open.length && !isLess
      const nothing = tongue === 'vi' ? (isAll ? `Chưa có gì mới ${since}, cũng không có gì cần quyết.` : `Chưa có gì mới ${since}.`) : isAll ? `Nothing new ${since}, and nothing waits for you.` : `Nothing new ${since}.`
      return { text: [nothing, isAll ? '' : waits, still].filter(Boolean).join(' '), projects: [], code }
    }
    const found = told(fresh, (lines, some, isShort) => {
      const more = fresh.length - some.length
      const news = [tongue === 'vi' ? `Có tin mới ${since}.` : `This is new ${since}.`, ...lines, more && !isShort ? (tongue === 'vi' ? `Còn ${count(more, 'vi')} dự án nữa có tin mới.` : `${upper(count(more, 'en'))} more moved.`) : '']
      // What waits comes first to who was away, and last to who heard it a moment ago.
      return toldAt === undefined ? [waits, isShort ? '' : still, ...news] : [...news, waits, isShort ? '' : still]
    })
    return found && { text: found.text, projects: found.some.map((one) => one.project), code: [...code, ...why(found.some)] }
  }

  const age = ageSaid(Math.max(...all.map((one) => one.at)), now, tongue)
  const found = told(all.filter((one) => one.line), (lines, some, isShort) => [waitSaid(open.length, isLess, false, tongue), still, age, ...lines, restSaid(all.filter((one) => !some.includes(one)), isShort, tongue)])
  if (!found) return undefined
  const rest = all.filter((one) => !found.some.includes(one))
  return {
    text: found.text, projects: found.some.map((one) => one.project),
    code: [`Said by code, from the page: ${found.some.length} of ${all.length} projects, the one with most at stake first.`, ...why(found.some), ...(rest.length ? [`Left for when they ask: ${rest.map((one) => one.project).join(', ')}.`] : [])],
  }
}

const NO_TROUBLE: Record<Tongue, string> = { en: 'Nothing that I know of.', vi: 'Chưa thấy gì hỏng cả.' }
/** What is wrong there: the sentence written for them that says so, else as the page has it. */
const wrongIn = (s: Section, tongue: Tongue, now: number): string => aloudOf(s, tongue, now).find(hasFailed) ?? fromPoints({ project: s.project, lines: s.lines.filter(hasFailed) }, tongue, now) ?? (s.lines.some(isBroken) ? STUCK : FAILED)[tongue]
/** The answer to "is anything broken?": each project in which something is, what is stuck now before what failed. The model took five
 *  seconds for it, and said "Nothing broken, the fix failed both tries" (2026-12-30). Undefined where the page is empty. */
export function troubles({ page, behind, tongue, now }: Pick<GoingAsked, 'page' | 'behind' | 'tongue' | 'now'>): Going | undefined {
  const sections = sectionsOf(page, now), still = behindSaid(behind, tongue)
  if (!sections.length) return undefined
  const bad = sections.filter((s) => s.lines.some(hasFailed)).map((s) => ({ project: s.project, line: named(withSince(wrongIn(s, tongue, now), s, now, tongue), s), isNow: s.lines.some(isBroken), at: movedAt(s, now) })).sort((a, b) => Number(b.isNow) - Number(a.isNow) || b.at - a.at)
  const code = [`Said by code, from the page: something is stuck or failed in ${bad.length} of ${sections.length} projects.`]
  for (let n = Math.min(TOLD, bad.length); n > 0; n--) {
    const more = bad.length - n, others = !more ? '' : tongue === 'vi' ? `${upper(count(more, 'vi'))} dự án nữa có trục trặc.` : `${upper(count(more, 'en'))} more ${more === 1 ? 'has' : 'have'} trouble.`
    const some = bad.slice(0, n), text = [...some.map((one) => one.line), others, still].filter(Boolean).join(' ')
    if (text.length <= GOING_LETTERS || n === 1) return { text, projects: some.map((one) => one.project), code }
  }
  return { text: [NO_TROUBLE[tongue], still].filter(Boolean).join(' '), projects: [], code }
}

/** What may stand around a project's name when they only want to know how it stands. "Update the shop" and "tell the shop" are
 *  orders. */
const AROUND = new RegExp(`(?:^| )(?:${[
  '(?:can you |could you )?(?:tell|give) me(?: (?:something|more))?', '(?:any |an |the |a )?(?:quick )?(?:updates?|news|status|word|progress|latest)(?: (?:on|about|of|for|from|with))', '(?:updates?|news|status|progress)$', 'where (?:are|do|does|is)(?: (?:we|it))?(?: (?:at|stand))?(?: (?:with|on))?',
  'thế còn', 'còn', 'kể(?: cho)?(?: nghe)?(?: về)?', 'tình hình', 'tiến độ', 'cập nhật(?: về)?', 'có gì mới(?: không)?', '(?:thì )?(?:sao|thế nào|ra sao)(?: rồi)?', '(?:tới|đến) đâu(?: rồi)?',
].join('|')})(?= |$)`, 'gu')
const ASKING = new Set('and what whats about how hows s re is are the my our its it going doing coming along with for of on any anything new there now so okay ok then also stand at thì rồi vậy về cái bên dự án vụ à nhỉ đang nhé'.split(' '))
/** The one project they name, with nothing else asked of it. Undefined when that is none, or more than one. */
function asksOf(sections: Section[], heard: string): Section | undefined {
  const rest = plain(heard).replace(AROUND, ' ').split(' ').filter((word) => word && !ASKING.has(word))
  if (!rest.length || rest.length > 5) return undefined
  const stems = (text: string): string[] => plain(text).split(' ').map((word) => content(word)[0] ?? word)
  const own = stems(rest.join(' ')), fits = sections.filter((s) => { const names = stems(s.project); return own.every((word) => names.includes(word)) })
  // "And the shop" beside a Shop and a Shop site is the one that is called just that.
  const whole = fits.filter((s) => stems(s.project).length === own.length)
  return whole.length === 1 ? whole[0] : fits.length === 1 ? fits[0] : undefined
}

/** The one project [heard] asks how it stands, by the page's name for it. */
export const projectAsked = (page: string, heard: string, now: number): string | undefined => asksOf(sectionsOf(page, now), heard)?.project

/** The answer to "and the shop?": what the page has of it. Undefined when they ask more than that, or it cannot be said as it stands. */
export function project({ page, open, agentOf, heard, tongue, now }: Pick<GoingAsked, 'page' | 'open' | 'agentOf' | 'tongue' | 'now'> & { heard: string }): Going | undefined {
  const its = asksOf(sectionsOf(page, now), heard)
  if (!its) return undefined
  const waits = waitingOn({ open, agentOf })(its).length, age = ageSaid(movedAt(its, now), now, tongue), aloud = aloudOf(its, tongue, now).map(line => withSince(line, its, now, tongue))
  if (aloud.length) return { text: [age, ...aloud, waits ? waitSaid(waits, false, false, tongue) : ''].filter(Boolean).join(' '), projects: [its.project], code: [`Said by code, as it was written of ${its.project} for them.`] }
  const points = its.lines.flatMap((line) => {
    const text = asOf(bare(line), lineTime(line, now) ?? now, now)
    return text && tongueOf(text, tongue) === tongue && isForEar(text, tongue) && !isForComputers(text) && !buildersWords(`${text} ${text.toLowerCase()}`, heard).length && (waits > 0 || !waitsForThem(text)) ? [withSince(sentence(text), its, now, tongue)] : []
  })
  const some: string[] = []
  // What is broken is never what there was no room for.
  const first = [...points].sort((a, b) => Number(hasFailed(b)) - Number(hasFailed(a)))
  for (const point of first) if ([age, ...some, point].join(' ').length <= GOING_LETTERS) some.push(point)
  const lines = points.filter((point) => some.includes(point)), said = lines.length ? lines : [fromPoints(its, tongue, now)].filter((one) => one !== undefined)
  if (!said.length) return undefined
  return { text: [age, ...said].filter(Boolean).join(' '), projects: [its.project], code: [`Said by code, from the page: ${lines.length} of the ${its.lines.length} lines on ${its.project}.`] }
}
