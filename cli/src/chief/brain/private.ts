import { createHash } from 'node:crypto'
import type { ChiefAgent, Decision } from '../types.js'
import { namesIn } from './could.js'
import { COMMON, has, isClauseOpener, plain, type Tongue } from './heard.js'
import { project } from './names.js'
import { asDigits } from './sound.js'
import { stamp } from './page.js'
import type { News } from './report.js'

/** A sum can be private even when a look marked the rest public. A count or a time is not a sum. */
const MONEY = /[\p{Sc}₫]\s*\d|\d[\d.,]*\s*(?:[\p{Sc}₫]|(?:usd|vnd|eur|gbp|đồng|dong|đ|dollars?|euros?|pounds?|cents?|triệu|tỷ|nghìn|ngàn|k)\b)|\b(?:usd|vnd|eur|gbp)\s*\d/iu
// Only the last number before the unit matters: "twenty-five pounds", "bốn trăm nghìn", "ba chục đô".
const SPOKEN_SUM = /(?:^| )(\p{L}+)(?: (?:hundred|trăm|chục))? (?:thousand|million|billion|trillion|usd|vnd|eur|gbp|dollars?|euros?|pounds?|cents?|đồng|đô|triệu|nghìn|ngàn|tỷ|tỉ)(?= |$)/gu
const NUMBER_WORD = /^(?:a|an|zero|hundred|thousand|million|billion|không|một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|tám|chín|mười|mươi|trăm|chục|nghìn|ngàn|triệu|tỷ|tỉ)$/u
export function hasMoney(words: string, markedOrdinary = false): boolean {
  if (MONEY.test(words)) return true
  for (const [sum, word] of plain(words).matchAll(SPOKEN_SUM)) {
    // The model can distinguish a count from a sum. An explicit currency still wins.
    if (markedOrdinary && / (?:thousand|million|billion|trillion|triệu|nghìn|ngàn|tỷ|tỉ)$/u.test(sum)) continue
    if (NUMBER_WORD.test(word) || asDigits(word) !== word) return true
  }
  return false
}

const PERSONAL = has('salar(?:y|ies)|wages?|bonus(?:es)?|medical|doctors?|clinics?|hospitals?|diagnos(?:is|es)|surgery|medicine|medication|prescriptions?|lab results?|passcodes?|home address|'
  + 'lương|thưởng|tiền công|bệnh|bác sĩ|khám|chẩn đoán|phẫu thuật|xét nghiệm|thuốc|địa chỉ nhà')
const SUBJECT = has('pay(?:s|ing|roll|ment|ments|check|slip)?|health|passwords?|sức khỏe|sức khoẻ|mật khẩu')
const FILE = /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}_-]+\.)+[a-z\d]{1,8}(?![\p{L}\p{N}])/giu
const PARTY = has('customers?|clients?|contracts?|deals?|agreements?|khách hàng|hợp đồng|thỏa thuận|thoả thuận')
// A heading keeps its capital inside the question: "Use Blue cover?".
const LABEL = new Set(('blue green red white black button menu map poster new old draft photo edit open print save page layout time '
  + 'tựa bố giao màu nút ảnh trang tiêu bản hình đổi mở in lưu').split(' '))

function namesSomeone(text: string, known: Set<string>): string[] {
  const words = text.normalize('NFC').replace(FILE, '')
  // A capital after a break can begin an action or name its subject.
  const names = words.split(/[:.?]\s+/u).flatMap((clause, index) => {
    const inside = namesIn(clause)
    const first = index > 0 ? /^(\p{Lu}[\p{L}\p{N}]+)/u.exec(clause)?.[1] : undefined
    if (!first) return inside
    const word = plain(first)
    return isClauseOpener(word) || NUMBER_WORD.test(word) || asDigits(word) !== word ? inside : [first, ...inside]
  })
  const owner = /^\s*(\p{Lu}\p{L}+)[’']s\b/u.exec(words)?.[1]
  if (owner) names.push(owner)
  return names.filter(name => {
    const word = plain(name)
    return !COMMON.has(word) && !LABEL.has(word) && !known.has(word)
  })
}

type Matter = Pick<Decision, 'agent' | 'message' | 'topic' | 'question' | 'spoken' | 'order' | 'warning' | 'facts' | 'options' | 'isPrivate' | 'checkedNames'>

const wordsOf = (d: Matter): string[] => {
  const w = d.warning
  return [d.topic, d.question, d.spoken, d.order, w?.action, w?.instruction, w?.did, w?.against, w?.plan, ...d.options, ...d.facts]
    .filter((s): s is string => !!s)
}

/** A change of words needs a new judgment, also on another computer. */
function privacy(d: Matter, agents: ChiefAgent[], reviewing = false, disagree = false): boolean | { names: string[]; key: string; words: string[]; particular: boolean } {
  if (d.isPrivate === true && !reviewing) return true
  const w = d.warning
  const words = wordsOf(d)
  if (words.some(s => hasMoney(s) || PERSONAL.test(plain(s)))) return true
  const subject = words.some(s => SUBJECT.test(plain(s)))
  if (subject && !d.checkedNames && !reviewing) return true
  // Old public choices predate the extra question. Do not start a new check every time a row is read.
  if (!reviewing && d.isPrivate === false && !d.checkedNames) return false
  const known = new Set(agents.flatMap(a => plain(a.name + (a.id === d.agent ? ' ' + project(a) : '')).split(' ')))
  const topic = d.topic && !/[’']s\b/u.test(d.topic) ? d.topic.replace(/^\s*\S+\s*/u, '') : d.topic
  const names = [...new Set([topic, d.question, d.spoken].flatMap(s => s ? namesSomeone(s, known) : []))]
  if (subject && names.length) return true
  const particular = d.isPrivate !== undefined && words.some(s => PARTY.test(plain(s)))
  const disputed = disagree && words.some(s => s.match(FILE) || /\p{N}/u.test(s))
  // A feature can be named after a private subject. At opening, ask what these words actually reveal.
  if (d.isPrivate === true && !disputed && !subject) return true
  if (!names.length && !particular && !disputed && !subject) return false
  // Message numbers are local. Facts can be added later, and the money and subject checks above still apply to them.
  const key = createHash('sha256').update(JSON.stringify([d.agent, d.topic, d.question, d.spoken, d.order, w, d.options, names, ...(subject ? [d.facts] : [])])).digest('hex')
  return d.checkedNames === key ? false : { names, key, words, particular }
}

export function privateRow(d: Decision, agents: ChiefAgent[]): boolean {
  return privacy(d, agents) !== false
}

// Only a verdict on its own line counts, even if the judge adds an explanation below it.
function verdictOf(answer: string): string {
  const first = answer.trim().split(/\r?\n/u, 1)[0]!.trim().toLowerCase()
  return first.replace(/^\*\*(yes|no|unsure)\*\*$/u, '$1')
}

/** A row can arrive before the look. Keep the answer with the exact words that were judged. */
export function openPrivacy(agents: () => ChiefAgent[], judge: ((text: string, signal: AbortSignal) => Promise<string>) | undefined, rows: () => Decision[], isWork?: (words: string[], signal: AbortSignal) => Promise<boolean>) {
  const stop = new AbortController()
  const retryAfter = [10_000, 30_000]
  const checks = new Map<string, { text: string; public: boolean; pending: boolean; tries: number; next: number }>()
  let timer: NodeJS.Timeout | undefined
  const textOf = (d: Decision) => JSON.stringify([d.agent, ...wordsOf(d)])
  const needs = (d: Decision) => d.isPrivate === undefined || (d.isPrivate === false && privateRow(d, agents()))
  const covered = (d: Decision): boolean => {
    if (d.isPrivate === true) return true
    if (!needs(d)) return false
    const check = checks.get(d.id)
    return !check?.public || check.text !== textOf(d)
  }
  // News is offered at its usual time, and told where it is known by then that it is only of work.
  const publicNews = new WeakSet<News>()
  const reviewNews = (news: News, source: string, signal: AbortSignal) => {
    if (!isWork || news.isPrivate !== false || hasMoney(news.what, true) || PERSONAL.test(plain(news.what))) return
    void isWork([source, news.what], AbortSignal.any([signal, stop.signal])).then(may => { if (may) publicNews.add(news) }, () => {})
  }
  // A verdict lasts for these words. A failed check is retried only while its row still needs one.
  const refresh = (asked = false) => {
    if (!judge || stop.signal.aborted) return
    clearTimeout(timer)
    const active = rows().filter(d => needs(d) && !wordsOf(d).some(s => hasMoney(s) || PERSONAL.test(plain(s))))
    const ids = new Set(active.map(d => d.id))
    for (const [id, check] of checks) if (!ids.has(id) && !check.pending) checks.delete(id)
    let next = Infinity
    for (const d of active) {
      const text = textOf(d), previous = checks.get(d.id)
      if (previous?.pending) continue
      const check = previous?.text === text ? previous : { text, public: false, pending: false, tries: 0, next: 0 }
      if (check.next === Infinity) continue
      if (!asked && check.next > Date.now()) {
        next = Math.min(next, check.next)
        continue
      }
      checks.set(d.id, check)
      check.pending = true
      const until = Date.now() + 5_000
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5_000)])
      void judge(wordsOf(d).join('\n'), signal).then(answer => {
        if (signal.aborted || Date.now() >= until) return
        const verdict = verdictOf(answer)
        if (verdict === 'yes' || verdict === 'no') {
          check.public = verdict === 'no'
          check.next = Infinity
        }
      }).catch(() => {}).finally(() => {
        check.pending = false
        if (check.next !== Infinity) check.next = Date.now() + (retryAfter[check.tries++] ?? 120_000)
        refresh()
      })
    }
    if (Number.isFinite(next)) timer = setTimeout(refresh, Math.max(0, next - Date.now()))
  }
  return { covered, reviewNews, coveredNews: (news: News) => !publicNews.has(news), refresh, close: () => { stop.abort(); clearTimeout(timer) } }
}

export async function checkNames(d: Matter, agents: ChiefAgent[], ask: ((question: string) => Promise<string>) | undefined, disagree: boolean, source?: string, isWork?: (words: string[]) => Promise<boolean>): Promise<Pick<Matter, 'isPrivate' | 'checkedNames'>> {
  const check = privacy(d, agents, true, disagree)
  if (check === true || (check && check.names.length > 8)) return { isPrivate: true }
  if (source || isWork) {
    // Without the agent's own words nobody knows whom the short ones leave out.
    const clear = source && await isWork?.([source, d.spoken]).catch(() => false)
    return clear ? { isPrivate: false, ...(check && { checkedNames: check.key }) } : { isPrivate: true }
  }
  if (!check) return { isPrivate: false }
  if (!ask) return { isPrivate: true }
  const names = check.names.map(n => JSON.stringify(n)).join(' or ')
  const question = check.words.some(s => SUBJECT.test(plain(s))) ? 'Is any of this private? yes / no / unsure' : check.particular || !names ? 'Is this about one particular customer, client, deal or contract, or a person? yes / no / unsure'
    : `Is ${names} a person, a customer, a company or a deal here? yes / no / unsure`
  const text = [question, ...check.words].join('\n')
  const end = Date.now() + 10_000
  let answer = await ask(text).catch(() => '')
  if (!answer.trim() && Date.now() < end) answer = await ask(text).catch(() => '')
  return Date.now() < end && verdictOf(answer) === 'no' ? { isPrivate: false, checkedNames: check.key } : { isPrivate: true }
}

/** Never "check the screen": what is private is offered aloud, and a yes hears it (owner, 2026-12-30: always voice, never UI). */
const HEAR: Record<Tongue, string> = { en: 'Want to hear it?', vi: 'Nghe luôn nhé?' }, DETAILS: Record<Tongue, string> = { en: 'Want the details?', vi: 'Nghe chi tiết nhé?' }
const NEWS: Record<Tongue, string> = { en: HEAR.en, vi: 'Nghe luôn không?' }
/** [isTold]: its agent asked nothing, and that it is theirs to decide Chief found: then it has no question. */
export const screenQuestion = (who: string, tongue: Tongue, isTold = false): string => isTold ? who + (tongue === 'vi' ? ' có chuyện muốn báo. ' : ' has something for you. ') + NEWS[tongue]
  : tongue === 'vi' ? who + ' có câu hỏi. ' + HEAR.vi
    : who + ' has a question for you. ' + HEAR.en
/** Several of them in one breath, with one question behind them. */
export const screenAll = (notices: string[], tongue: Tongue): string => notices.length < 2 ? notices.join('')
  : [...notices.map(one => [HEAR[tongue], NEWS[tongue], DETAILS[tongue]].reduce((said, ask) => said.endsWith(ask) ? said.slice(0, -ask.length).trim() : said, one)), HEAR[tongue]].join(' ')

export function screenWarning(d: Decision, who: string, tongue: Tongue): string {
  const did = d.warning?.did
  const time = did ? did.match(/\b\d{1,2}:\d{2}\b/u)?.[0] : d.due ? stamp(d.due).slice(-5) : undefined
  const when = tongue === 'vi' ? time?.replace(':', ' giờ ') : time
  const text = did
    ? tongue === 'vi' ? (when ? 'Lúc ' + when + ', ' : '') + who + ' đã làm trái lời dặn.'
      : (when ? 'At ' + when + ', ' : '') + who + ' went against your instructions.'
    : tongue === 'vi' ? 'Việc ' + who + ' định làm' + (when ? ' lúc ' + when : '') + ' trái với lời dặn trước đó.'
      : who + "'s plan" + (when ? ' for ' + when : '') + ' goes against your instructions.'
  return text + ' ' + HEAR[tongue]
}

export function screenNews(who: string, news: News, tongue: Tongue): string {
  if (news.how !== 'done') return who + (tongue === 'vi' ? ' có tin mới. ' : ' has news. ') + HEAR[tongue]
  return who + (tongue === 'vi' ? ' làm xong rồi. ' : ' finished. ') + DETAILS[tongue]
}
