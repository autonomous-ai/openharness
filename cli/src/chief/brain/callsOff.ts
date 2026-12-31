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

const LEAD = '(?:no|nope|nah|oh|wait|hey|hmm?|um+|uh+|oops|my bad|well|so|ok|okay|yes|yeah|chief|sorry|please|actually|and|but|just|thanks|thank you|hold (?:on|up)|hang on|on second thoughts?|i changed my mind|changed my mind|i mean|(?:can|could|would|will) you|let s|à|ơ|ừ|ê|em|ơi|này|chief ơi|thôi|khoan|đã|nhầm|rồi|mà|nhưng|giờ|được rồi|ấy(?: đừng)?|(?:(?:anh|chị|tôi|mình) )?đổi ý|cho (?:anh|chị|tôi|mình))'
const ONLY_LEAD = new RegExp(`^${LEAD}(?: ${LEAD})*$`, 'u')
const FIRST_LEAD = new RegExp(`^(?:${LEAD} )+`, 'u')
/** What only ends it. */
const TAIL = /(?: (?:please|now|then|for now|after all|instead|too|as well|any ?more|again|yet|thanks|thank you|at all|of it|nhé|nha|nhá|đi|nữa|luôn|em|ạ|đã|rồi|đâu|lại|vội|until i (?:say|tell you)(?: so)?|will you|(?:giúp|giùm|dùm)(?: (?:anh|chị|tôi|mình))?))+$/u
/** Of one that waits: "cancel the Garden one", "bỏ cái cho Garden". */
const drops = (verbs: string): RegExp => new RegExp(`^(?:${LEAD} )*(?:(?:i want to|i d like to|let s) )?(?:${verbs})(?: (.+))?$`, 'u')
/** Said of an order, whatever stands behind it. */
const CALLS_OFF = drops('cancel|scrap|abort|revoke|withdraw|call off|forget(?: about)?|(?:huỷ|hủy)(?: bỏ)?(?: (?:giúp|giùm|dùm)(?: (?:anh|chị|tôi|mình))?)?|thu hồi')
/** And these of any thing: "skip the intro", "stop at six", "bỏ thêm muối" call off nothing. Only where what stands behind them is an order that waits. */
const DROPS = drops('drop|scratch|skip|undo|kill|stop|halt|nix|ditch|delete|remove|get rid of|ignore|disregard|(?:i )?take back|hold(?: off(?: on)?| back)?|never ?mind(?: about)?|leave out|pull|bỏ(?: qua)?|gỡ|xoá|xóa|dừng|ngừng|ngưng|rút(?: lại)?|quên|khỏi(?: cần)?|không cần(?! (?:vội|gấp)(?= |$))')
const TAKES_BACK = new RegExp(`^(?:${LEAD} )*(?:i )?take (.+) back$`, 'u')
const NOT_TO = new RegExp(`^(?:${LEAD} |không )*(?:(?:(?:i |you )?(?:don t|do not|dont) |let s not )(?:(?:want (?:you )?|need |have )to )?|can you not |no need to |(?:(?:anh|chị|tôi|mình) )?(?:không muốn|đừng|khỏi|không cần|không|chưa|khoan(?: hãy)?) (?:có )?)(?:send|tell|ask|bother|message|give|pass|do|gửi|nhắn|bảo|nói|báo|kêu|làm|chuyển|giao|hỏi|đưa)(?: (?:gì )?(.+))?$`, 'u')
/** "Không gửi cho Garden" says that it did not go as well: only with one of these is it a wish. */
const WISHES = /(?:^| )(?:thôi|khoan|nữa|vội|đừng|khỏi|không cần|không muốn|don t|do not|dont|no need|not)(?= |$)/u
const NOT = new RegExp(`^(?:${LEAD} )*(?:not(?! (?:just|only|even|sure)(?= |$))|không phải(?: là)?) (.+)$`, 'u')
/** "Cancel everything but Site.", "cancel the Garden one, not Site": that one goes. */
const BUT = /^(.+?) (?:but|except(?: for)?|trừ|ngoại trừ) (.+)$/u
const SPARES = /^(?:but|nhưng|not|except|keep|trừ|ngoại trừ|giữ|không phải)(?= )/u
const NOT_DO = new RegExp(`^(?:${LEAD} )*(?:don t|do not|dont|đừng) (.+)$`, 'u')
const LEAVES = new RegExp(`^(?:${LEAD} )*(?:leave|take|để) (.+?) (?:out|off|alone|be|yên)$`, 'u')
/** "Cái cho Garden thì thôi." "Gửi cho Garden thôi." is for that one alone. */
const BEHIND = /^(.+?) (?:thì thôi|(?:thì )?(?:thôi )?(?:bỏ|khỏi|huỷ|hủy|khỏi gửi|đừng gửi)(?: (?:đi|nhé|nha|nữa|luôn))*)$/u
/** It goes, and not as it was said: "don't tell Garden before six", "cancel it if it rains". */
const LIMITS = /(?:^| )(?:before|after|until|till|unless|if|when|once|at|by|tomorrow|tonight|today|later|trước|sau khi|đến khi|tới khi|nếu|khi|lúc|mai|tối nay)(?= |$)/u
/** "Tell Garden: cancel that." is what Garden is told. */
const TELLS = /^(?:(?:and|then|but|also|please|và|rồi|còn) )*(?:tell|ask|message|nhắn|bảo|nói(?: với| cho)?|kêu) (?:(?:the|con|bên) )?(.+)$/u
const REASON = /^(?:(?:because|since|as|vì|tại) |(?:it|that|this|there|he|she|we|they|i)(?: s| is| was| ll| ve| m| re| have| has| do| don t| can| can t| need| did| already)(?= |$)|trời |nó |(?:thanks?|thank you|cảm ơn|cám ơn)(?= |$))/u
const BARE = /^(?:it|its|that|this|that one|this one|the order|that order|the message|that message|nó|(?:cái|việc|tin|lệnh)(?: (?:đó|đấy|này|kia|(?:vừa|mới)(?: (?:rồi|nãy))?))?|(?:what )?i (?:just )?said(?: (?:that|this|anything))?|anything|either|đó|đấy|này|(?:ask|tell)(?: (?:it|that))?)$/u
const ALL = /^(?:(?:them|it|those|these) all|(?:all|both|every(?:thing| one))(?: (?:of )?(?:it|that|them|those|these|orders|messages|the orders|the messages))?|them(?: both)?|those|these|(?:the )?(?:whole|entire) (?:lot|thing)|everything|(?:cả|tất cả|toàn bộ|hết)(?: (?:hai|ba|mọi thứ|các (?:tin|lệnh)|đi))*|mọi thứ|hai cái|chúng)$/u
/** Says nothing of which one. */
const PLAIN_WORDS = /(?:^| )(?:the|a|my|your|that|this|one|ones|order|message|note|word|thing|task|request|to|for|of|from|with|about|s|it|cái|việc|lệnh|tin|lời|nhắn|phần|vụ|cho|của|gửi|đến|tới|bên|con|agent|thằng|đó|này|kia|i|said|told|anything|vừa|mới|rồi|nãy)(?= |$)/gu
const ORDINALS: ReadonlyArray<[RegExp, (n: number) => number]> = [
  [/^(?:the |that |cái |việc )?(?:first|đầu(?: tiên)?|thứ nhất)(?: (?:one|order|message))?$/u, () => 0],
  [/^(?:the |that |cái |việc )?(?:second|thứ hai)(?: (?:one|order|message))?$/u, () => 1],
  [/^(?:the |that |cái |việc )?(?:third|thứ ba)(?: (?:one|order|message))?$/u, () => 2],
  [/^(?:the |that |cái |việc )?(?:last|latter|cuối(?: cùng)?|sau)(?: (?:one|order|message))?$/u, (n) => n - 1],
]
/** Which of [n] in a row [words] mean: "the second one", "cái cuối". */
export const placeIn = (words: string, n: number): number | undefined => ORDINALS.find(([is]) => is.test(words))?.[1](n)
/** "Khoan hủy.", "Không bỏ." says the opposite, and only a comma tells it from "Không, bỏ đi.". */
const UNDOES_NOT = /(?:^|[^\p{L}])(?:không|khoan|chưa|đừng)\s+(?:huỷ|hủy|bỏ|rút|quên|dừng|ngừng)/iu

/** What [heard] calls off of [waiting]. [order]: whom their orders were for, as they said them, with what went. Undefined where it calls nothing off,
 *  or only what does not wait. */
export function callsOff(heard: string, waiting: Waiting[], order: string[], agents: ChiefAgent[]): CalledOff | undefined {
  if (!waiting.length) return undefined
  const all = [...new Set(waiting.map(({ agent }) => agent))], off = new Set<string>(), rest: string[] = []
  let isCalled = false, isCanceled = false, isSaid = false, isBare = false, isOff = false, isLost = false, isOther = false, isMaybe = false, isByWords = false
  const named = (words: string): string[] => {
    const all = mentioned(agents, words).filter(({ score }) => score >= NAMED), whole = all.filter(({ agent }) => ` ${plain(words)} `.includes(` ${plain(agent.name)} `))
    // "Garden" is not Garden Shop, where both are there.
    return all.filter((one) => whole.includes(one) || !whole.some(({ agent }) => plain(one.agent.name).includes(plain(agent.name)))).map(({ agent }) => agent.id)
  }
  /** "Don't water the roses." is all of that order. */
  const isWholeOf = (never: string[], { agent, words }: Waiting): boolean => {
    const its = content(plain(words).replace(/^(?:tell|ask|have|nhắn|bảo|nói|kêu) /u, '')).filter((word) => !content(agents.find(({ id }) => id === agent)?.name ?? '').includes(word))
    return its.length > 1 && its.every((word) => never.includes(word)) && never.every((word) => its.includes(word))
  }
  /** Which one [what] is. [how]: what stands before it is said of an order alone, of any thing, of telling somebody, or calls nothing off by itself. */
  const take = (what: string, how: 'order' | 'thing' | 'telling' | 'maybe'): boolean => {
    let its = what.replace(/ (?:because|cause|since|vì|tại) .+$/u, '')
    while (TAIL.test(its)) its = its.replace(TAIL, '')
    its = its.trim()
    const isSure = how !== 'maybe'
    if (isSure && (!its || BARE.test(its) || TAIL.test(` ${its}`))) { isOff = isBare = true; return true }
    if (isSure && ALL.test(its)) { isOff = isBare = true; for (const one of all) off.add(one); return true }
    // "Cancel everything except Garden."
    const but = isSure ? BUT.exec(its) : null
    if (but && ALL.test(but[1]!)) {
      const kept = named(but[2]!)
      if (!kept.length) return false
      isOff = true
      for (const one of all) if (!kept.includes(one)) off.add(one)
      return true
    }
    if (LIMITS.test(its)) return false
    const at = placeIn(its, order.length), names = at === undefined ? named(its) : order[at] === undefined ? [] : [order[at]!]
    // "The Garden one" may be the one that Site is told of Garden.
    const whom = at !== undefined || names.some((id) => all.includes(id) || order.includes(id)) ? names : []
    if (whom.length) {
      const its_ = whom.filter((id) => all.includes(id))
      // It went: that is no matter of what waits.
      if (!its_.length) { isOther = true; return isSure && at !== undefined }
      // "Cancel the Garden meeting", where that order is of roses.
      const called = new Set(agents.filter(({ id }) => whom.includes(id)).flatMap(({ name }) => content(name))), known = new Set(waiting.filter(({ agent }) => its_.includes(agent)).flatMap(({ words }) => content(words)))
      const beside = at === undefined ? content(its.replace(PLAIN_WORDS, ' ')).filter((word) => !called.has(word) && !known.has(word) && !named(word).length) : []
      if (beside.length && waiting.some(({ agent, words }) => its_.includes(agent) && words)) {
        if (how !== 'order') return false
        isOff = isLost = true
        return true
      }
      isOff = true
      for (const one of its_) off.add(one)
      return true
    }
    if (!isSure) return false
    const about = content(its.replace(PLAIN_WORDS, ' ')), fits = all.filter((id) => waiting.some(({ agent, words }) => agent === id && about.length > 0 && about.every((word) => content(words).includes(word))))
    if (fits.length === 1 && how !== 'telling') { isOff = isByWords = true; off.add(fits[0]!); return true }
    if (names.length) { isOther = true; return false }
    if (how !== 'order') return false
    isOff = isLost = true
    return true
  }
  const pieces = heard.split(/(?<=[,.;:!?…])\s+|\s[–-]\s|\s+(?=(?:but|then|nhưng|rồi|mà)\s)|\s+(?=(?:and|và)\s+(?:tell|ask|have|get|let|how|what|bảo|nhắn|hỏi|nói)\s)/iu)
  for (const [i, piece] of pieces.entries()) {
    const words = plain(piece).replace(/(?<= |^)(\S+)(?: \1)+(?= |$)/gu, '$1'), told = /[,:]\s*$/u.test(piece) ? TELLS.exec(words)?.[1] : undefined
    if (told && content(told).every((word) => named(word).length > 0 || named(told).some((id) => agents.some((one) => one.id === id && content(one.name).includes(word))))) { rest.push(...pieces.slice(i)); break }
    if (!words || ONLY_LEAD.test(words)) {
      // "Thôi." right behind an order is to that. "Đổi ý rồi, lấy hoa cúc." changes it.
      if (/(?:^| )(?:thôi|đổi ý|changed my mind)(?= |$)/u.test(words) && !/\?\s*$/u.test(piece)) isMaybe = true
      continue
    }
    const isAsked = /\?\s*$/u.test(piece) && !/^(?:(?:can|could|would|will) you|chief|please)(?= )/u.test(words) && !/ will you$/u.test(words), isNot = isAsked || UNDOES_NOT.test(piece.normalize('NFC'))
    // "Khoan gửi cho Garden đi.", with no comma, may want it sent.
    const notTo = !isAsked && WISHES.test(words) && !/(?:^|[^\p{L}])khoan\s+gửi.*\sđi\W*$/iu.test(piece.normalize('NFC')) ? NOT_TO.exec(words) : null
    if (notTo && take(notTo[1] ?? '', 'telling')) continue
    const calls = isNot ? null : CALLS_OFF.exec(words), drop = isNot ? null : TAKES_BACK.exec(words) ?? DROPS.exec(words)
    if ((calls && take(calls[1] ?? '', 'order')) || (drop && take(drop[1] ?? '', 'thing'))) { isCanceled = true; continue }
    const spared = isCanceled && SPARES.test(words) && !isOrder(piece) && !isQuestion(piece) ? named(words) : []
    if (spared.length && content(words).every((word) => named(word).length > 0 || /^(?:keep|giữ)$/u.test(word))) { for (const one of spared) off.delete(one); continue }
    // "Cancel Site, no, Garden.": which of the two is not for code to say.
    const other = isCanceled && !isAsked ? words.replace(FIRST_LEAD, '') : ''
    if (other && content(other.replace(PLAIN_WORDS, ' ')).every((word) => named(word).length > 0) && named(other).some((id) => all.includes(id) && !off.has(id))) { isOff = isLost = true; continue }
    const never = isAsked ? [] : content((NOT_DO.exec(words)?.[1] ?? '').replace(PLAIN_WORDS, ' ')), itself = never.length && !LIMITS.test(words) ? waiting.filter((one) => isWholeOf(never, one)) : []
    if (itself.length) { isOff = isByWords = true; for (const { agent } of itself) off.add(agent); continue }
    const by = isAsked ? undefined : (NOT.exec(words) ?? LEAVES.exec(words) ?? BEHIND.exec(words)) || undefined
    if (by && take(by[1]!, 'maybe')) { isSaid = true; continue }
    // "The Garden one, forget it."
    const alone = words.replace(PLAIN_WORDS, ' ').trim(), whose = alone.split(/\s+/u).length <= 3 && !isOrder(piece) && !isQuestion(piece) ? named(alone).filter((id) => all.includes(id)) : []
    if (whose.length && !isOff && !rest.length) { rest.push(piece); isCalled = true; for (const one of whose) off.add(one); continue }
    rest.push(piece)
  }
  const left = rest.filter((one) => !REASON.test(plain(one)) && (isOrder(one) || isQuestion(one) || (content(one).length > 0 && (!named(one).length || named(one).some((id) => !off.has(id))))))
  if (isMaybe && !left.length) isOff = isBare = true
  // "Never mind the roses, do the tulips." puts that order right.
  if (!isOff || (isByWords && left.length)) return undefined
  // "Not research, just a quick look." is of no order.
  if (isSaid && !isCanceled && left.some((one) => !isOrder(one) && !isQuestion(one) && !named(one).length)) return undefined
  // "Garden, cancel the party." is an order for it.
  if (isLost && isCalled) return undefined
  // It is of another one, that went.
  if (isOther && !off.size && !isLost) return undefined
  if (!off.size && isBare && all.length === 1) off.add(all[0]!)
  return { agents: isLost ? [] : [...off], isBare: isBare && !named(heard).length, rest: left.join(' ') }
}
