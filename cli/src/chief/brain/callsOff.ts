/** Words that call off an order before it went: code stops it, whatever a model makes of them (2026-12-31). */
import type { ChiefAgent } from '../types.js'
import { content, isOrder, isQuestion, plain } from './heard.js'
import { mentioned, NAMED } from './names.js'

/** An order that has not gone: to whom, and in what words of theirs. */
export interface Waiting { agent: string; words: string }
export interface CalledOff {
  /** Of those that wait. None: they call something off, and code can't tell which. */
  agents: string[]
  /** They named none, or all of them: it may be of what went as well. */
  isBare: boolean
  /** What they want beside that, in their words. */
  rest: string
}

const LEAD = '(?:no|nope|nah|oh|wait|hey|hmm?|well|so|ok|okay|yes|yeah|chief|sorry|please|actually|and|but|just|thanks|thank you|hold on|hang on|on second thoughts?|i changed my mind|changed my mind|i mean|(?:can|could|would|will) you|let s|à|ơ|ừ|ê|em|ơi|này|chief ơi|thôi|khoan|đã|nhầm|rồi|mà|nhưng|giờ|được rồi|đổi ý|cho (?:anh|chị|tôi|mình))'
const ONLY_LEAD = new RegExp(`^${LEAD}(?: ${LEAD})*$`, 'u')
/** What only ends it. */
const TAIL = /(?: (?:please|now|then|for now|after all|instead|too|as well|any ?more|again|yet|thanks|thank you|at all|of it|nhé|nha|nhá|đi|nữa|luôn|em|ạ|đã|rồi|đâu|lại|giúp (?:anh|chị|tôi|mình)))+$/u
/** Of one that waits: "cancel the Garden one", "bỏ cái cho Garden". */
const DROPS = new RegExp(`^(?:${LEAD} )*(?:i want to |i d like to )?(?:cancel|scrap|drop|scratch|skip|revoke|withdraw|undo|kill|stop|halt|hold(?: off(?: on)?| back)?|never ?mind(?: about)?|forget(?: about)?|leave out|call off|pull|bỏ(?: qua)?|huỷ(?: bỏ)?|hủy(?: bỏ)?|dừng|ngừng|ngưng|thu hồi|rút(?: lại)?|quên|khỏi|khỏi cần|không cần)(?: (.+))?$`, 'u')
const NOT_TO = new RegExp(`^(?:${LEAD} |không )*(?:(?:i )?(?:don t|do not|dont) (?:want (?:you )?to )?|no need to |(?:đừng|khỏi|không cần|không) (?:có )?)(?:send|tell|ask|bother|message|give|pass|do|gửi|nhắn|bảo|nói|báo|kêu|làm|chuyển|giao|hỏi|đưa)(?: (.+))?$`, 'u')
/** "Không gửi cho Garden" says that it did not go as well: only with one of these is it a wish. */
const WISHES = /(?:^| )(?:thôi|khoan|nữa|đừng|khỏi|không cần|don t|do not|dont|no need)(?= |$)/u
const NOT = new RegExp(`^(?:${LEAD} )*(?:not|không phải(?: là)?) (.+)$`, 'u')
const LEAVES = new RegExp(`^(?:${LEAD} )*(?:leave|take|để) (.+?) (?:out|off|alone|be|yên)$`, 'u')
/** "Cái cho Garden thì thôi." */
const BEHIND = /^(.+?) (?:thì )?(?:thôi|bỏ|khỏi|huỷ|hủy|khỏi gửi|đừng gửi)$/u
const BARE = /^(?:it|its|that|this|that one|this one|the order|that order|the message|that message|nó|(?:cái|việc|tin|lệnh)(?: (?:đó|đấy|này|kia))?|đó|đấy|này|(?:ask|tell)(?: (?:it|that))?)$/u
const ALL = /^(?:(?:them|it|those|these) all|(?:all|both|every(?:thing| one))(?: (?:of )?(?:it|that|them|those|these|orders|messages|the orders|the messages))?|them(?: both)?|those|these|(?:the )?(?:whole|entire) (?:lot|thing)|everything|(?:cả|tất cả|toàn bộ|hết)(?: (?:hai|ba|mọi thứ|các (?:tin|lệnh)|đi))*|mọi thứ|hai cái|chúng)$/u
/** Says nothing of which one. */
const PLAIN_WORDS = /(?:^| )(?:the|a|my|your|that|this|one|ones|order|message|note|word|thing|task|request|to|for|of|from|with|about|s|it|cái|việc|lệnh|tin|lời|nhắn|phần|vụ|cho|của|gửi|đến|tới|bên|con|agent|thằng|đó|này|kia)(?= |$)/gu
const ORDINALS: ReadonlyArray<[RegExp, (n: number) => number]> = [
  [/^(?:the |cái |việc )?(?:first|đầu(?: tiên)?|thứ nhất)(?: (?:one|order|message))?$/u, () => 0],
  [/^(?:the |cái |việc )?(?:second|thứ hai)(?: (?:one|order|message))?$/u, () => 1],
  [/^(?:the |cái |việc )?(?:third|thứ ba)(?: (?:one|order|message))?$/u, () => 2],
  [/^(?:the |cái |việc )?(?:last|latter|cuối(?: cùng)?|sau)(?: (?:one|order|message))?$/u, (n) => n - 1],
]
/** "Khoan hủy.", "Không bỏ." says the opposite, and only a comma tells it from "Không, bỏ đi.". */
const UNDOES_NOT = /(?:^|[^\p{L}])(?:không|khoan|chưa|đừng)\s+(?:huỷ|hủy|bỏ|rút|quên|dừng|ngừng)/iu

/** What [heard] calls off of [waiting]. [order]: whom their orders were for, as they said them, with what went. Undefined where it calls nothing off,
 *  or only what does not wait. */
export function callsOff(heard: string, waiting: Waiting[], order: string[], agents: ChiefAgent[]): CalledOff | undefined {
  if (!waiting.length) return undefined
  const all = [...new Set(waiting.map(({ agent }) => agent))], off = new Set<string>(), rest: string[] = []
  let isBare = false, isOff = false, isLost = false, isOther = false
  const named = (words: string): string[] => mentioned(agents, words).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
  /** Which one [what] is. */
  const take = (what: string, isSure: boolean): boolean => {
    let its = what
    while (TAIL.test(its)) its = its.replace(TAIL, '')
    its = its.trim()
    if (isSure && (!its || BARE.test(its) || TAIL.test(` ${its}`))) { isOff = isBare = true; return true }
    if (isSure && ALL.test(its)) { isOff = isBare = true; for (const one of all) off.add(one); return true }
    const at = ORDINALS.find(([is]) => is.test(its))?.[1](order.length), whom = at === undefined ? named(its) : order[at] === undefined ? [] : [order[at]!]
    if (whom.length) {
      const its_ = whom.filter((id) => all.includes(id))
      // It went, or was never told anything: that is no matter of what waits.
      if (!its_.length) { isOther = true; return isSure && at !== undefined }
      isOff = true
      // "Cancel the Garden meeting", where that order is of roses.
      const names = new Set(agents.filter(({ id }) => whom.includes(id)).flatMap(({ name }) => content(name))), known = new Set(waiting.filter(({ agent }) => its_.includes(agent)).flatMap(({ words }) => content(words)))
      const beside = at === undefined ? content(its.replace(PLAIN_WORDS, ' ')).filter((word) => !names.has(word) && !known.has(word) && !named(word).length) : []
      if (beside.length && waiting.some(({ agent, words }) => its_.includes(agent) && words)) { isLost = true; return true }
      for (const one of its_) off.add(one)
      return true
    }
    if (!isSure) return false
    const about = new Set(content(its.replace(PLAIN_WORDS, ' '))), fits = all.filter((id) => waiting.some(({ agent, words }) => agent === id && content(words).some((word) => about.has(word))))
    isOff = true
    if (fits.length === 1) off.add(fits[0]!)
    else isLost = true
    return true
  }
  for (const piece of heard.split(/(?<=[,.;:!?…])\s+|\s[–-]\s|\s+(?=(?:but|then|nhưng|rồi|mà)\s)|\s+(?=(?:and|và)\s+(?:tell|ask|have|get|let|how|what|bảo|nhắn|hỏi|nói)\s)/iu)) {
    const words = plain(piece)
    if (!words || ONLY_LEAD.test(words)) {
      // "Thôi." right behind an order is to that.
      if (/(?:^| )(?:thôi|đổi ý|changed my mind)(?= |$)/u.test(words) && !/\?\s*$/u.test(piece)) isBare = isOff = true
      continue
    }
    const drops = UNDOES_NOT.test(piece.normalize('NFC')) || /\?\s*$/u.test(piece) && !/^(?:(?:can|could|would|will) you|chief|please)(?= )/u.test(words) ? undefined
      : (WISHES.test(words) ? NOT_TO.exec(words) : null) ?? DROPS.exec(words) ?? undefined
    if (drops && take(drops[1] ?? '', true)) continue
    const by = /\?\s*$/u.test(piece) ? undefined : (NOT.exec(words) ?? LEAVES.exec(words) ?? BEHIND.exec(words)) || undefined
    if (by && take(by[1]!, false)) continue
    // "The Garden one, forget it."
    const alone = words.replace(PLAIN_WORDS, ' ').trim(), whose = alone.split(/\s+/u).length <= 3 && !isOrder(piece) && !isQuestion(piece) ? named(alone).filter((id) => all.includes(id)) : []
    if (whose.length && !isOff && !rest.length) { rest.push(piece); for (const one of whose) off.add(one); continue }
    rest.push(piece)
  }
  if (!isOff) return undefined
  // It is of another one, that went.
  if (isOther && !off.size && !isLost) return undefined
  if (!off.size && isBare && all.length === 1) off.add(all[0]!)
  const left = rest.filter((one) => isOrder(one) || isQuestion(one) || named(one).some((id) => !off.has(id))).join(' ')
  return { agents: isLost ? [] : [...off], isBare: isBare && !named(heard).length, rest: left }
}
