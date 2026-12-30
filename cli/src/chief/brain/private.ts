import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { Decision, Log } from '../types.js'
import type { Tongue } from './heard.js'
import { stamp } from './page.js'
import type { News } from './report.js'

const WEEK = 7 * 24 * 60 * 60_000
const MOST = 64
const DIGEST = /^[0-9a-f]{16}$/

/** First sight on this computer, in Chief's folder. A missing or unreadable time is never proof of a familiar Pro. */
export function proAges(folder: string, now: () => number, log: Log) {
  const file = join(folder, 'pro-ages.json')
  const read = readState(file, 'cache', jsonObject)
  const seen = new Map<string, number>()
  if (read.state === 'ok') for (const [id, at] of Object.entries(read.value).slice(0, MOST)) {
    if (DIGEST.test(id) && typeof at === 'number' && Number.isSafeInteger(at) && at > 0) seen.set(id, at)
  }
  return (pros?: string[]): number => {
    if (!pros?.length || pros.length > MOST || pros.some(id => !DIGEST.test(id))) return Infinity
    const at = now()
    let changed = false
    for (const id of pros) {
      if (seen.has(id)) continue
      if (seen.size === MOST) seen.delete(seen.keys().next().value!)
      seen.set(id, at)
      changed = true
    }
    if (changed) try { atomicWriteFile(file, JSON.stringify(Object.fromEntries(seen)), 'cache') }
    catch (error) { log(`Chief: first sight of a Pro could not be kept: ${errorKind(error)}`) }
    return Math.max(...pros.map(id => (seen.get(id) ?? at) + WEEK))
  }
}

/** A sum can be private even when a look marked the rest public. A count or a time is not a sum. */
const MONEY = /[\p{Sc}₫]\s*\d|\d[\d.,]*\s*(?:[\p{Sc}₫]|(?:usd|vnd|eur|gbp|đồng|dong|đ|dollars?|euros?|pounds?|cents?|triệu|tỷ|nghìn|ngàn|k)\b)|\b(?:usd|vnd|eur|gbp)\s*\d/iu
export const hasMoney = (words: string): boolean => MONEY.test(words)

export function privateRow(d: Decision): boolean {
  if (d.isPrivate !== false) return true
  const w = d.warning
  return [d.topic, d.question, d.spoken, d.order, w?.action, w?.did, w?.against, w?.plan, ...d.options, ...d.facts].some(s => s && hasMoney(s))
}

/** Never "check the screen": what is private is offered aloud, and a yes hears it (anh Dee, 2026-12-30: always voice, never UI). */
const HEAR: Record<Tongue, string> = { en: 'Want to hear it?', vi: 'Nghe luôn nhé?' }, DETAILS: Record<Tongue, string> = { en: 'Want the details?', vi: 'Nghe chi tiết nhé?' }
export const screenQuestion = (who: string, tongue: Tongue): string => tongue === 'vi'
  ? who + ' có câu hỏi. ' + HEAR.vi
  : who + ' has a question for you. ' + HEAR.en
/** Several of them in one breath, with one question behind them. */
export const screenAll = (notices: string[], tongue: Tongue): string => notices.length < 2 ? notices.join('')
  : [...notices.map(one => [HEAR[tongue], DETAILS[tongue]].reduce((said, ask) => said.endsWith(ask) ? said.slice(0, -ask.length).trim() : said, one)), HEAR[tongue]].join(' ')

export const tappedPrivate = (tongue: Tongue): string => tongue === 'vi'
  ? "Đã hiện trên màn hình. Muốn Chief đọc to thì nói 'đọc đi'."
  : "It's on screen. To hear it out loud, say 'read it to me.'"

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
