/**
 * What one says of a project in passing, to somebody who walks by: one sentence, for "how is everything going" (going.ts).
 * The model writes it when the project's points change, in a call of its own beside Think's session, so that one which is no
 * good holds nothing up. It is kept only when it is short, says no more than the points do, and leaves out nothing that is
 * stuck. Without one, code takes the point that matters most.
 */
import { errorKind } from '../../lib/log.js'
import type { Log, Trace } from '../types.js'
import { invented, words } from './check.js'
import { buildersWords, plain, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { PASSING_PROMPT, type Asking } from './look.js'
import type { Notes } from './notes.js'
import { bare, lineTime, sectionsOf, stamp, withPassing, type Section } from './page.js'
import { asDigits, asSaid, COMPUTERS, IN, toYou } from './sound.js'
import { sayable } from './speech.js'

const MOST: Record<Tongue, number> = { en: 12, vi: 17 }
const MOST_LETTERS = 80
/** It is asked for so often with the same points. */
const TRIES = 2

const DAY_MS = 24 * 60 * 60_000
/** It has a mark, a path or an id in it: the voice would read that out, or leave it out (speech.ts). */
export const isForComputers = (text: string): boolean => COMPUTERS.test(text) || sayable(text, 1_000) !== text.replace(/\s+/g, ' ').trim()
const VERSION = /\bv\d|\bversions? \d|\b\d+\.\d+\.\d+|\b(?:build|release|bản) \d/iu
const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length

const WORK = '(?:work|start|open|load|connect|answer|respond|run|build|send|reach|charge|arrive|sign|log|print|play|sync|show)'
const BROKEN = new RegExp(`\\b(?:stuck|broken|breaks|fail(?:s|ing)?|crash(?:es|ing)|(?:is|are|went|goes) down|blocked|(?:cannot|can['’]t|do(?:es)? not|do(?:es)?n['’]t|won['’]t|will not|no longer) ${WORK}s?)\\b|(?:^|[^\\p{L}])(?:kẹt|lỗi|hỏng|sập|treo|bị chặn|thất bại|trục trặc|sự cố|(?:không|chưa) (?:chạy|vào|mở|gửi|kết nối|hoạt động) được)(?=$|[^\\p{L}])`, 'iu')
const MENDED = /\b(?:fixed|solved|resolved|repaired|works? (?:again|now)|working again|back up|no longer (?:fails?|breaks?|crashe?s?|stuck|broken|blocked|down))\b|đã sửa|sửa xong|hết lỗi|(?:chạy|hoạt động) lại/iu
/** Something in [text] is broken now, or cannot go on. That is always said. */
export const isBroken = (text: string): boolean => /^(?:stuck|kẹt)\b/iu.test(bare(text)) || (BROKEN.test(text) && !MENDED.test(text))
/** And here it did, and no word says that it is mended: "the import failed". */
export const hasFailed = (text: string): boolean => isBroken(text) || (/\b(?:broke|failed|crashed|failures?)\b/i.test(text) && !MENDED.test(text))

/** Trouble in any words: "the city hasn't sent the stops" tells of what is stuck as well. */
const LACKS = /\b(?:not|no|never|nobody|none|wait(?:s|ing)?|lacks?|missing|without|stops?|stopped|cuts? out|trouble|problems?|still)\b|n['’]t\b|(?:^|[^\p{L}])(?:chưa|không|chờ|thiếu|dừng|mất|chậm)(?=$|[^\p{L}])/iu

const DONE = /\b(?:done|finished|completed?|ready|live|launched|released|shipped|published|fixed|solved|approved|online|(?:is|are) (?:now )?(?:up|out)|works(?! on\b))\b|(?:^|[^\p{L}])(?:xong|hoàn thành|sẵn sàng|đã (?:lên|ra mắt|phát hành|sửa|duyệt|chạy|mở)|chạy được)(?=$|[^\p{L}])/iu
const NOT_YET = /\b(?:not|never|nearly|almost|half|partly|soon|before|until|once|when|to be|being|will|gets?|must|has to|next|in progress|under way|working on|draft)\b|n['’]t\b|(?:^|[^\p{L}])(?:chưa|không|sắp|gần|sẽ|phải|đang|trước khi|tiếp theo)(?=$|[^\p{L}])/iu
/** Others can see it: more than that it is done. */
const PUBLIC = /\b(?:live|online|launched|released|shipped|published|(?:is|are) (?:now )?out)\b|đã (?:lên|ra mắt|phát hành)/iu
const SEEN = /\b(?:up|out|open|opened|shows?|sent|on the (?:site|page|web)|in the (?:app|store)|people|customers|visitors)\b|(?:^|[^\p{L}])(?:lên|ra mắt|phát hành|mở|khách)(?=$|[^\p{L}])/iu
/** "2,000" and "14:05" are one. */
const clauses = (text: string): string[] => text.split(/(?:[;–—]|[,:.](?!\d))\s*|\s(?:and|but|while|và|nhưng|còn)\s/u).filter((one) => /\p{L}/u.test(one))
/** It says that something is there, and works. */
const saysDone = (clause: string): boolean => { const found = DONE.exec(clause); return found !== null && !NOT_YET.test(clause.slice(0, found.index)) }
const IS_NEXT = /^(?:next|then|later|planned|still to (?:do|come)|to do|tiếp theo|sắp tới|kế tiếp)(?=$|[^\p{L}])/iu
/** "41 of the 50": of the whole it says no more than that. */
const PARTLY = /\b(?:some|part|partly|first|half|most|many|still|goes on|under way|so far)\b/i
const PART = /\d[\d.,]* (?:of|out of|trên|trong) (?:the |its |all )?\d/iu
/** Said of a day that comes, and not of one that something was done on. */
const COMES = /\b(?:by|before|until|due|deadline|opens?|launch(?:es)?|starts?|begins?|ends?|goes?|expires?|closes?|has to|have to|must|will|next|at the latest)\b|(?:^|[^\p{L}])(?:trước|hạn|phải|sẽ|mở|ra mắt|bắt đầu|kết thúc|hết hạn|chậm nhất|tiếp theo)(?=$|[^\p{L}])/iu
/** A point that would bear that out: it tells of what is, not of what comes, is stuck or half there. */
const tellsDone = (point: string, clause: string): boolean => !IS_NEXT.test(point) && !/^(?:stuck|kẹt)\b/iu.test(point) && (!PART.test(point) || numbered(clause)) && clauses(point).some((one) => !NOT_YET.test(one))
  && (!PUBLIC.test(clause) || PUBLIC.test(point) || SEEN.test(point))
const numbered = (text: string): boolean => /\d|(?:^|[^\p{L}])(?:mười|mươi|trăm|nghìn|ngàn|triệu)(?=$|[^\p{L}])/iu.test(text) || [...words(text)].some((word) => /^\d/.test(word))
/** What waits for them is counted from the decisions that are open: said here it would be told after they had answered. */
const WAITS = /\b(?:wait(?:s|ing)? (?:for|on) (?:you|the person|them)\b|needs? (?:you|the person)\b|your (?:okay|ok|word|say|decision|choice|answer|yes|approval)\b|for you to\b)|chờ (?:bạn|anh|chị|quyết|duyệt|trả lời|ý)|cần (?:quyết|duyệt|bạn|anh|chị)/iu
export const waitsForThem = (text: string): boolean => WAITS.test(text)

const DAYS = 'sunday monday tuesday wednesday thursday friday saturday'.split(' ')
/** "Thứ hai" is Monday and "the second": a day has its capital, or stands where a time does. */
const NGAY = ['chủ nhật', ...['Hai', 'Ba', 'Tư', 'Năm', 'Sáu', 'Bảy'].map((name) => `thứ ${name}|(?:vào|trước|sau|từ|đến|tới|hôm|sáng|trưa|chiều|tối) thứ ${name.toLowerCase()}`)].map((name) => new RegExp(`(?:^|[^\\p{L}])(?:${name})(?=$|[^\\p{L}])`, 'u'))
const TODAY = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b|hôm nay|(?:sáng|trưa|chiều|tối|đêm) nay/iu
const TOMORROW = /\btomorrow\b|(?:ngày|sáng|trưa|chiều|tối) mai/iu
const YESTERDAY = /\b(?:yesterday|last night)\b|hôm qua|(?:sáng|trưa|chiều|tối|đêm) qua/iu
/** The days of the week that a text of [at] names, by their numbers. */
export function daysIn(text: string, at: number): Set<number> {
  const said = text.normalize('NFC').replace(/^(?:Thứ|Chủ)/u, (first) => first.toLowerCase()), day = new Date(at).getDay()
  return new Set([
    ...DAYS.flatMap((name, i) => (new RegExp(`\\b${name}`, 'i').test(said) ? [i] : [])), ...NGAY.flatMap((name, i) => (name.test(said) ? [i] : [])),
    ...(TODAY.test(said) ? [day] : []), ...(TOMORROW.test(said) ? [(day + 1) % 7] : []), ...(YESTERDAY.test(said) ? [(day + 6) % 7] : []),
  ])
}
const midnight = (at: number): number => new Date(at).setHours(0, 0, 0, 0)
/** Whole days from [from] to [to], by the calendar. */
export const daysBetween = (from: number, to: number): number => Math.round((midnight(to) - midnight(from)) / DAY_MS)
/** What was said at [at], as it is so now: yesterday's "tomorrow" is today. Undefined when its day has passed. */
export function asOf(text: string, at: number, now: number): string | undefined {
  const passed = daysBetween(at, now)
  if (passed <= 0) return text
  if (TODAY.test(text) || YESTERDAY.test(text)) return undefined
  if (TOMORROW.test(text)) return passed === 1 ? text.replace(/\btomorrow\b/gi, 'today').replace(/ngày mai/giu, 'hôm nay').replace(/(sáng|trưa|chiều|tối) mai/giu, '$1 nay') : undefined
  const day = new Date(at).getDay()
  return [...daysIn(text, at)].some((name) => (name - day + 7) % 7 < passed) ? undefined : text
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
/** The numbers of a Vietnamese sentence as English points have them: "1.240 người" is 1,240, "tháng 1" is January. */
const inEnglish = (said: string, facts: string[]): string => said.replace(/(?<=\d)\.(?=\d{3}(?!\d))/g, ',')
  .replace(/(tháng) (\d{1,2})(?!\d)/giu, (all, name: string, n: string) => (facts.some((fact) => new RegExp(`\\b${MONTHS[Number(n) - 1] ?? '-'}`, 'i').test(fact)) ? name : all))

/** That it goes well is said of anything. */
const EMPTY = /\b(?:is|are|goes?|going|doing|looks?|looking|coming|progressing|moving) (?:very |really |all )?(?:well|good|great|fine|okay|ok|nicely|smoothly|on track|as planned|along)\b|(?:mọi (?:thứ|việc)|tiến triển|đang|vẫn) (?:đều )?(?:ổn|tốt|suôn sẻ)/iu
/** What a sentence is held together by, and what is said of anything: no word of its points has to say it. */
const GLUE = words('yet far done ready live next come comes coming left still stuck fails failed works working finished fixed complete completed missing need needs needed waiting waits starts begun soon already good fine new last lần xong chưa kẹt lỗi tiếp theo đang rồi')
export interface Known { project: string; points: string[]; tongue: Tongue; now: number }
/** Why [said] is not what one says of the project in passing: every reason there is, or none when it is. [form]: how it is
 *  said. [claims]: it says what the points do not, or hides what they do. */
export function passingFaults(said: string, { project, points, tongue, now }: Known): { form: string[]; claims: string[] } {
  const count = wordsIn(said), facts = points.map(bare), form: string[] = [], claims: string[] = []
  if (count < 2) return { form: ['it says nothing'], claims }
  if (wrongTongue(said, tongue)) return { form: [`it is not in ${IN[tongue]}`], claims }
  if (count > MOST[tongue]) form.push(`it has ${count} words, ${MOST[tongue]} at most`)
  if (said.length > MOST_LETTERS) form.push(`it is ${said.length} letters long, ${MOST_LETTERS} at most`)
  if (said.includes('?')) form.push('it is a question')
  if (/[.!…]\s+\S/u.test(said)) form.push('it is more than one sentence')
  if (isForComputers(said)) form.push('it has a mark, a path or an id that only a computer uses')
  if (VERSION.test(said)) form.push('it has a version number')
  const [built] = [said, said.toLowerCase()].flatMap((text) => buildersWords(text, project))
  if (built) form.push(`"${built}" is a word for those who build it`)
  if (tongue === 'vi' && DAYS.some((name) => new RegExp(`\\b${name}`, 'i').test(said))) form.push('its day is in English')
  if (EMPTY.test(said)) claims.push('it only says that all is well')
  if (waitsForThem(said)) claims.push('it says that something waits for them, which is told apart from this')
  const number = invented(tongue === 'vi' ? inEnglish(said, facts) : said, [project, ...facts, ...facts.map((fact) => fact.toLowerCase().split(/[^\p{L}\p{N}]+/u).map(asDigits).join(' '))])
  if (number) claims.push(`it says ${number}, which its points do not`)
  if (facts.some(hasFailed) && !hasFailed(said) && !LACKS.test(said)) claims.push(facts.some(isBroken) ? 'it leaves out that something is stuck' : 'it leaves out that something failed')
  if (!facts.some(hasFailed) && hasFailed(said)) claims.push('it says that something is stuck or broken, which its points do not')
  if (MENDED.test(said) && !facts.some((fact) => MENDED.test(fact) || /\bagain\b|\bin order\b|gọn lại/iu.test(fact))) claims.push('it says that something is mended, which its points do not')

  // Of two languages only the above can be held against each other, and whether something is done, and when.
  const isSame = facts.some((fact) => !wrongTongue(fact, tongue) && tongueOf(fact, tongue) === tongue)
  const names = words(project), has = facts.map(words), means = (text: string): string[] => [...words(text)].filter((word) => !names.has(word) && !GLUE.has(word) && !/^\d/.test(word))
  const known = (word: string): boolean => has.some((its) => its.has(word))
  const named = new Set(points.flatMap((point) => [...daysIn(point, lineTime(point, now) ?? now)])), written = new Set(points.map((point) => new Date(lineTime(point, now) ?? now).getDay()))
  for (const clause of clauses(said)) {
    // What was done on the day it was written of may be said of that day. One that comes has to be there.
    if ([...daysIn(clause, now)].some((day) => !named.has(day) && (COMES.test(clause) || !written.has(day)))) claims.push(`it names a day in "${clause.trim()}" that its points do not`)
    const own = means(clause)
    if (isSame && own.length && !own.some(known)) { claims.push(`its points say nothing of "${clause.trim()}"`); continue }
    const shared = has.map((its) => [...words(clause)].filter((word) => its.has(word)).length), most = Math.max(...shared), near = facts.filter((_, i) => !isSame || shared[i] === most)
    if (saysDone(clause) && !near.some((fact) => tellsDone(fact, clause))) claims.push(`it says "${clause.trim()}", which its points do not`)
    else if (isSame && own.length && near.every((fact) => PART.test(fact)) && !numbered(said) && !PARTLY.test(said)) claims.push(`"${clause.trim()}" leaves out how much of it`)
  }
  if (isSame) {
    const own = means(said), strange = own.filter((word) => !known(word))
    if (!own.length && !numbered(said)) claims.push('it says nothing of what its points say')
    else if (strange.length * 2 > own.length) claims.push('most of it is in words that its points do not have')
  }
  return { form, claims }
}
/** All of it, for whoever has to say it again. */
const faultsOf = (said: string, known: Known): string[] => { const { form, claims } = passingFaults(said, known); return [...form, ...claims] }

/** [text] as a sentence: with a stop, to "you", and as people say it. */
export const sentence = (text: string): string => { const said = asSaid(toYou(text)).replace(/^\s*\[\w+\]\s*/, ''); return said && `${said[0]!.toUpperCase()}${said.slice(1)}${/[.!?…]$/u.test(said) ? '' : '.'}` }

/** What [text] begins with that stands by itself, in no more words than may be said in passing, the longest first. */
function beginnings(text: string, tongue: Tongue): string[] {
  const ends = [...text.matchAll(/[;–—(]|[,:.](?!\d)|\s(?:because|which|so that|after|but|while|and|vì|nên|nhưng|và)\s|$/gu)].map((m) => m.index)
  return ends.map((end) => text.slice(0, end).replace(/[\s,;:–—(-]+$/u, '')).filter((one) => wordsIn(one) >= (one.length + 1 >= text.length ? 2 : 3) && wordsIn(one) <= MOST[tongue] && one.length <= MOST_LETTERS).reverse()
}

/** What code says of a project that nothing was written of in passing: the first of its points that can be said, and what comes
 *  next only where that is all there is. Where something is stuck, or failed, it is that or nothing. */
export function fromPoints({ project, lines }: Pick<Section, 'project' | 'lines'>, tongue: Tongue, now: number): string | undefined {
  const stuck = lines.filter(hasFailed), isNext = (line: string): boolean => IS_NEXT.test(bare(line))
  for (const point of stuck.length ? stuck : [...lines.filter((line) => !isNext(line)), ...lines.filter(isNext)]) {
    const fact = asOf(bare(point), lineTime(point, now) ?? now, now)?.replace(/^(?:stuck|kẹt)\s*[:,–-]\s*/iu, '').replace(/^(next|tiếp theo)\s*[:–-]\s*/iu, '$1, ')
    if (!fact || waitsForThem(fact) || tongueOf(fact, tongue) !== tongue) continue
    // What follows a "stuck" may not say itself that it is.
    const said = beginnings(fact, tongue).find((one) => !faultsOf(one, { project, points: hasFailed(one) ? [point] : [fact], tongue, now }).length)
    if (said) return sentence(said)
  }
  return undefined
}

/** What is said of a project in passing now, in [tongue]: as it was written, or by code. */
export function passingOf(section: Section, tongue: Tongue, now: number): string | undefined {
  const written = section.passing[tongue]
  return (written && asOf(written.text, written.at, now)) ?? fromPoints(section, tongue, now)
}

const read = (text: string): Partial<Record<Tongue, string>> => {
  try {
    const said = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>
    return Object.fromEntries((['en', 'vi'] as const).flatMap((tongue) => { const one = said[tongue]; return typeof one === 'string' && one.trim() ? [[tongue, sentence(one)]] : [] }))
  } catch { return {} }
}

export interface PassingOptions {
  notes: Notes
  ask: Pick<Asking, 'passing'>
  /** The languages they speak with Chief. English is always written. */
  tongues?: () => Tongue[]
  trace: Trace
  log: Log
  signal: AbortSignal
  now?: () => number
}

/** Writes what is missing on the page, one project after another. */
export function openPassing({ notes, ask, tongues = () => [], trace, log, signal, now = Date.now }: PassingOptions): { look(cause?: string): void; done(): Promise<void> } {
  /** How often each was asked for, by its points and the language. */
  const tried = new Map<string, number>()
  const keyOf = (s: Section, tongue: Tongue): string => `${tongue}\n${plain(s.project)}\n${s.lines.join('\n')}`
  let running: Promise<void> | undefined
  // What waits for them is told apart, from what is open at that moment, and what only those who build it would say is not said
  // at all: the model is not given those lines.
  const given = (s: Section): string[] => s.lines.filter((line) => !waitsForThem(line) && (hasFailed(line) || !buildersWords(`${line} ${line.toLowerCase()}`, s.project).length))
  const missing = (s: Section): Tongue[] => (given(s).length ? [...new Set<Tongue>(['en', ...tongues()])].filter((tongue) => !s.passing[tongue] && (tried.get(keyOf(s, tongue)) ?? 0) < TRIES) : [])

  /** False when the model gave no answer: that is no fault of the words, and it is asked for again another time. */
  const write = async (section: Section, wants: Tongue[], cause: string | undefined): Promise<boolean> => {
    const { project } = section, lines = given(section), known = { project, points: lines, now: now() }
    const told = [`It is ${new Date(now()).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(now())}.`, `The project: ${project}`, `What is known of it:\n${lines.join('\n')}`].join('\n')
    const step = trace({ kind: 'check', title: `What to say of ${project} in passing`, ...(cause && { from: [cause] }), in: told, prompt: PASSING_PROMPT })
    const kept: Partial<Record<Tongue, string>> = {}, runs: Array<{ out: string; ms: number; failed?: string }> = [], code: string[] = []
    let left = wants, before = '', isMute = false
    for (let turn = 0; turn < TRIES && left.length && !isMute; turn++) {
      const began = Date.now()
      try {
        const { text: out, ...run } = await ask.passing(`${told}${before}\nIn ${left.map((tongue) => IN[tongue]).join(' and ')}.`, signal, trace.words?.(step))
        runs.push({ ...run, out })
        for (const tongue of left) tried.set(keyOf(section, tongue), (tried.get(keyOf(section, tongue)) ?? 0) + 1)
        const said = read(out), bad: string[] = []
        // They are one sentence in two languages, and only the English one can be held against English points.
        const claims = said.en === undefined || !left.includes('en') ? [] : passingFaults(said.en, { ...known, tongue: 'en' }).claims
        for (const tongue of left) {
          const why = said[tongue] === undefined ? ['it was not there'] : [...new Set([...faultsOf(said[tongue], { ...known, tongue }), ...claims])]
          if (why.length) bad.push(`${said[tongue] ? `"${said[tongue]}": ` : `The ${IN[tongue]} one: `}${why.join('; ')}.`)
          else kept[tongue] = said[tongue]
        }
        code.push(...bad.map((one) => `Not kept: ${one}`))
        before = `\nWhat you said before was no good. ${bad.join(' ')}`
        left = left.filter((tongue) => kept[tongue] === undefined)
      } catch (error) {
        if (signal.aborted) return false
        isMute = true
        runs.push({ out: '', ms: Date.now() - began, failed: error instanceof Error && 'kind' in error ? String(error.kind) : errorKind(error) })
      }
    }
    const page = Object.keys(kept).length ? withPassing(notes.page(), section, kept, now()) : undefined
    if (page !== undefined) notes.writePage(page)
    trace({
      id: step, title: kept.en ? `Of ${project} in passing: ${kept.en}` : `Of ${project} code says a line of the page`, runs,
      code: [...code, ...Object.values(kept).map((one) => `They hear: "${one}"`), ...(Object.keys(kept).length && page === undefined ? ['Its lines were others by then, so it is asked for again.'] : [])],
    })
    return !isMute
  }

  const all = async (cause: string | undefined): Promise<void> => {
    for (;;) {
      const next = sectionsOf(notes.page(), now()).find((s) => missing(s).length)
      if (!next || signal.aborted || !await write(next, missing(next), cause)) return
      if (tried.size > 1_000) tried.clear()
    }
  }
  return {
    /** Something on the page may have changed, in the step [cause]. */
    look(cause) {
      running ??= all(cause).catch((error: unknown) => { if (!signal.aborted) log(`[chief] think: a project could not be put in one sentence (${errorKind(error)})`) }).finally(() => { running = undefined })
    },
    done: async () => { await running },
  }
}
