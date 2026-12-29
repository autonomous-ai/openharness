/**
 * Whether the person's accounts last: "how's the limit?", "are we going to run out?". Asked of the model it searched forty-five
 * times and never answered (the owner's worst moment, 2026-12-29). The devices know it, so code says it, and only when asked.
 */
import type { ChiefAccount } from '../types.js'
import { plain, type Tongue } from './heard.js'
import { whenSaid } from './when.js'
import { led } from './words.js'

const HOUR = 60 * 60_000
const LENGTH = { session: 5 * HOUR, week: 7 * 24 * HOUR }
/** What has been read longer ago than this may be anything by now. */
const OLD_MS = 6 * HOUR
/** With less of a window gone, a pace says nothing yet. */
const LEAST = 0.05

const LIMIT = '(?:(?:usage|token|rate|session|weekly|plan|claude|codex) )?(?:limits?|quotas?|allowance|tokens|usage|credits?)', HẠN = '(?:hạn mức|giới hạn|quota|token|limit|lượt)'
const ASKS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops'])}(?:${[
  `how(?: s| is| are| about| do| does)? (?:the |our |my |your |it with the |we (?:doing )?(?:on|with) (?:the |our )?)*${LIMIT}(?: (?:look|looking|doing|going|now|today|this week|left|holding up))*`, `(?:what(?: s| is| are| about)|how much|how many)(?: of)? (?:the |our |my |left of (?:the |our |my )?)*${LIMIT}(?: (?:is|are|do i have|do we have|have we|have i|got|left|now|status|today|this week|used|at))*`,
  `(?:are|is|will|do|did|have) (?:we|i|it|they|any(?:one|thing)|all|claude|codex)(?: (?:be|get|going to|gonna|close to|near|about to|at|hit|hitting|still))* (?:(?:run|running) out(?: of (?:${LIMIT}))?|out of ${LIMIT}|(?:the |our |a |any )?${LIMIT}|at risk)(?: (?:soon|today|tonight|this week|yet|left|now))*`,
  `(?:any|is there(?: any| a)?) (?:risk|danger)(?: (?:of|with|on|from) (?:running out|hitting)?(?: ?(?:the |our )?${LIMIT})?)?`, `(?:do|have) (?:we|i) (?:have |got )?(?:enough|any)(?: ${LIMIT})?(?: left)?(?: for (?:today|tonight|the week|this week))?`,
  `(?:còn|hết|dùng hết|xài hết|tới|đụng|chạm)(?: (?:bao nhiêu|được bao nhiêu|nhiều))? ${HẠN}(?: (?:không|chưa|hả|vậy|nữa|rồi))*`, `${HẠN}(?: (?:còn|đang|sao|thế nào|ra sao|tới đâu|bao nhiêu|được|nhiều|không|chưa|rồi|vậy|hết))+`, `(?:có )?(?:sắp )?(?:hết|cạn) ${HẠN}(?: (?:không|chưa))?`,
].join('|')})(?: (?:are we at risk|any risk|is it enough|(?:will|do|does) (?:they|it) last|có ổn không|ổn không))?(?: (?:chief|please|then|nhỉ|vậy))*$`, 'u')
/** They ask how much is left of what they may use, or whether it lasts. */
export const asksLimits = (words: string): boolean => ASKS.test(plain(words))

/** An account as a person would say it: by the name they gave it, else by its engine and where it is signed in. */
const called = ({ name, engine, machines }: ChiefAccount, tongue: Tongue): string => {
  if (name && name !== 'System default') return name
  return machines[0] ? `${engine} ${tongue === 'vi' ? 'trên' : 'on'} ${machines[0]}` : engine
}

/** In one sentence: what is at its limit, else what will be before it starts anew, else how far the fullest is. */
export function limitsSaid(accounts: ChiefAccount[], now: number, tongue: Tongue): string {
  const isVi = tongue === 'vi', at = (time: number): string => whenSaid(time, now, tongue)
  const spent = accounts.filter((one) => one.atLimit && Date.parse(one.atLimit) > now).sort((a, b) => a.atLimit!.localeCompare(b.atLimit!))
  const windows = accounts.flatMap((account) => account.limits.filter((one) => now - Date.parse(one.at) < OLD_MS && (!one.resetsAt || Date.parse(one.resetsAt) > now)).map((one) => {
    const reset = one.resetsAt ? Date.parse(one.resetsAt) : undefined, length = LENGTH[one.window], gone = reset === undefined ? 0 : (length - (reset - now)) / length
    // At the pace of this window so far.
    const out = reset !== undefined && gone >= LEAST && one.used > 0 && one.used / gone > 100 ? now + (100 - one.used) / (one.used / (gone * length)) : undefined
    return { account, ...one, reset, out }
  }))
  if (spent.length) {
    const [first] = spent, more = spent.length - 1, back = at(Date.parse(first.atLimit!))
    if (isVi) return `[concerned] ${called(first, tongue)} hết hạn mức rồi, ${back} mới có lại.${more ? ` Còn ${more} tài khoản nữa cũng vậy.` : ''}`
    return `[concerned] ${called(first, tongue)} is at its limit, and back ${back}.${more ? ` So ${more === 1 ? 'is one more' : `are ${more} more`}.` : ''}`
  }
  const soon = windows.filter((one) => one.out !== undefined && one.out < one.reset!).sort((a, b) => a.out! - b.out!)[0]
  if (soon) {
    const who = called(soon.account, tongue)
    return isVi ? `[concerned] Cứ đà này ${who} hết hạn mức ${at(soon.out!)}, ${at(soon.reset!)} mới có lại.` : `[concerned] At this pace ${who} runs out ${at(soon.out!)}, and is back ${at(soon.reset!)}.`
  }
  const fullest = windows.sort((a, b) => b.used - a.used)[0]
  if (!fullest) return isVi ? '[sorry] Giờ chưa xem được hạn mức.' : "[sorry] I can't see the limits right now."
  const who = called(fullest.account, tongue), of = isVi ? (fullest.window === 'week' ? 'tuần này' : 'lượt này') : fullest.window === 'week' ? 'the week' : 'its five hours'
  return isVi ? `[cheerful] Vẫn đủ. Nhiều nhất là ${who}, đã dùng ${Math.round(fullest.used)} phần trăm ${of}.` : `[cheerful] No risk. The fullest is ${who}, at ${Math.round(fullest.used)} percent of ${of}.`
}
