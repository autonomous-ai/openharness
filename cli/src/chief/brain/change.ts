/**
 * They change their mind just after it was sent. By then the next question may be before them, and "no, I meant white" went to its
 * agent as the answer; "cancel that" was met with nothing, as if it had been done. What was sent is sent: that agent is told at once, and
 * they hear so by its name. They are asked first only where these may not be their words, or what they want instead cannot be undone.
 */
import type { Decision } from '../types.js'
import type { Exchange } from './brief.js'
import { wasSaid } from './when.js'
import { meant, asksByNo, asksDecided, clauses, content, decidedOf, doubts, isAbout, isForChief, isGlad, isNo, isOrder, isQuestion, isYes, isYesOrNo, optionOf, plain, saysWhen, shares, understood, type Tongue } from './heard.js'
import { CHANGE_MS, yesOrNoIn } from './other.js'
import { bareOption, SAID, sayable, sentences } from './speech.js'
import { goesOn } from './behindIt.js'
import { agrees_ } from './letgo.js'
import { drops, holdsBack, led } from './words.js'

/** What was sent last, and the question it answered where it was an answer. */
export interface Gone { agents: string[]; decision?: Decision }

const CHANGED = /(?:^| )(?:(?:and )?(?:did|have) (?:i|we) change(?:d)? (?:my|our) mind|(?:và )?(?:mình |tôi |anh |chị )?có (?:đổi ý|thay đổi ý kiến))(?: |$)/u

const TODAY = /^(?:what did (?:i|we) change (?:my|our) mind about today|hôm nay (?:mình |tôi |anh |chị )?(?:đã )?(?:có )?đổi ý (?:về )?(?:việc )?gì)$/u
const APPROVAL = /^(?:(?:when )?did (?:i|we) approve|(?:khi nào |lúc nào )?(?:mình|tôi|anh|chị) (?:đã )?duyệt)(?= |$)/u
/** These questions need the person's own words, even where an agent has a plan of its own. */
export const asksChanged = (heard: string): boolean => CHANGED.test(plain(heard)) || TODAY.test(plain(heard))
export const asksApproval = (heard: string): boolean => APPROVAL.test(plain(heard)) && isQuestion(heard)

const fill = (said: string, by: Record<string, string>): string => said.replace(/\{(\w+)\}/gu, (_, name: string) => by[name] ?? '')

const option = (d: Decision): string => sayable((typeof d.call === 'number' ? d.options[d.call] : d.words) ?? '', 80).replace(/[.!?…]+$/u, '')
const sameQuestion = (a: Decision, b: Decision): boolean => a.agent === b.agent && plain(a.question) === plain(b.question) && plain(a.topic ?? '') === plain(b.topic ?? '')
const CANCEL = /(?:^| )(?:cancel|call off|hủy|huỷ|hủy bỏ|rút lại)(?= |$)/u
const OTHER_ACTION = /(?:^| )(?:remind|nhắc|ask again|hỏi lại)(?= |$)/u
const REMINDER = /^(?:just |only |please |chỉ )?(?:remind (?:me|us)|nhắc (?:mình|tôi|anh|chị|em))(?= |$)/u

/** An approval has a question, a positive choice and a time. An offer, a reminder and a failed send have none of these together. */
function approvalSaid(heard: string, decisions: Decision[], answers: Decision[], past: Exchange[], now: number, tongue: Tongue): string {
  const subject = content(plain(heard).replace(APPROVAL, '').replace(/(?:lúc|khi) nào$/u, '').replace(/ngày mai/gu, 'mai'))
  const matches = (text: string): boolean => {
    const words = content(text)
    return subject.every(word => words.includes(word))
  }
  const plans = decisions.filter(d => matches(d.question + ' ' + (d.topic ?? '')))
  const yes = answers.findLast(d => plans.includes(d) && typeof d.call === 'number' && d.call !== d.no && (d.yes === d.call || isYes(option(d)))
    && !CANCEL.test(plain(d.question)) && !OTHER_ACTION.test(plain(d.question)))
  if (!yes) {
    const reminders = past.flatMap(one => {
      if (one.isDoubted || !plans.some(d => one.table === d.id || one.heard === d.words)) return []
      return sentences(one.heard).filter(line => REMINDER.test(plain(line)) && !isQuestion(line))
    })
    const reminder = reminders.length === 1 && sayable(reminders[0]!, 80)
    return SAID.noApproval[tongue] + (reminder ? ' ' + fill(SAID.askedToRemind[tongue], { words: reminder }) : '')
  }
  const time = (at: string): string => wasSaid(Date.parse(at), now, tongue)
  const answer = fill(SAID.approvedAt[tongue], { when: time(yes.called!) })
  const cancelled = past.findLast(one => one.t > yes.called! && !one.isDoubted && !isQuestion(one.heard) && CANCEL.test(plain(one.heard))
    && matches(one.heard) && one.sent?.some(to => to.ok && to.agent === yes.agent))
  return cancelled ? answer + ' ' + fill(SAID.cancelledAt[tongue], { when: time(cancelled.t) }) : answer
}

/** The person can replace an option with words of their own, without the agent asking the question again. */
function changedToday(answers: Decision[], past: Exchange[], now: number, tongue: Tongue): string {
  const today = (time: string): boolean => new Date(time).toDateString() === new Date(now).toDateString()
  let latest = '', was = '', chose = ''
  for (const d of answers) {
    const first = option(d)
    if (!first) continue
    const next = answers.find(other => other.called! > d.called! && sameQuestion(d, other))
    if (next && today(next.called!) && next.called! > latest && option(next) && plain(option(next)) !== plain(first)) {
      latest = next.called!
      was = first
      chose = option(next)
    }
    for (const one of past) {
      if (one.t <= d.called! || one.t <= latest || (next && one.t >= next.called!) || !today(one.t) || one.isDoubted || isQuestion(one.heard)) continue
      // "Change it to …" immediately after their choice is a revision even when the agent never took it.
      const change = /(?:^| )(?:change|switch|đổi|chuyển) (?:(.+?) )?(?:to|thành|sang) (.+)$/iu.exec(sentences(one.heard)[0] ?? '')
      if (!change) continue
      const recent = Date.parse(one.t) - Date.parse(d.called!) < CHANGE_MS && !one.sent?.length
        && /^(?:it|that|nó|cái đó)?$/u.test(plain(change[1] ?? ''))
        && !answers.some(other => other.called! > d.called! && other.called! <= one.t)
      const explicit = one.sent?.some(to => to.ok && to.agent === d.agent) && shares(one.heard, d.question + ' ' + (d.topic ?? ''))
      if (!recent && !explicit) continue
      const replacement = sayable(change[2]!.split(/ (?:and|và) /iu)[0] ?? '', 80).replace(/[.!?…]+$/u, '')
      if (!replacement || plain(replacement) === plain(first)) continue
      latest = one.t
      was = first
      chose = replacement
    }
  }
  return latest ? fill(SAID.changedChoice[tongue], { was, option: chose }) : SAID.noChangeToday[tongue]
}

/** Compare the choices on the same question by their words. The option numbers can move. */
export function callsSaid(heard: string, decisions: Decision[], tongue: Tongue, past: Exchange[], now: number): string | undefined {
  const change = asksChanged(heard)
  if (!change && !asksDecided(heard) && !asksApproval(heard)) return undefined
  const answers = decisions.filter(d => (d.how === 'said' || d.how === 'typed') && d.called)
    .sort((a, b) => a.called!.localeCompare(b.called!) || (a.w ?? '').localeCompare(b.w ?? ''))
  if (asksApproval(heard)) return approvalSaid(heard, decisions, answers, past, now, tongue)
  if (TODAY.test(plain(heard))) return changedToday(answers, past, now, tongue)
  const subject = content(plain(decidedOf(heard)).replace(CHANGED, ' ').trim().replace(/^về | không$/gu, ''))
  if (!subject.length) return undefined
  const names = (text: string): boolean => {
    const words = content(text)
    return subject.every(word => words.includes(word))
  }
  const named = answers.filter(d => names(d.topic ?? ''))
  if (!change && !named.length) return undefined
  const matches = named.length ? named : answers.filter(d => names(d.question))
  const last = matches.at(-1)
  if (!last) return SAID.noDecision[tongue]
  const calls = matches.filter(d => sameQuestion(d, last))
  const chose = option(last)
  if (!chose) return SAID.noDecision[tongue]
  const reason = sayable(last.reason ?? '', 90).replace(/[.!?…]+$/u, '')
  const why = reason ? ' ' + fill(SAID.gaveReason[tongue], { reason: reason.replace(/^The /u, 'the ') }) : ''
  const answer = fill(SAID.chose[tongue], { option: chose })
  if (!change) return answer + why
  if (calls.length === 1) return `${answer} ${SAID.oneDecision[tongue]}${why}`
  const previous = calls.findLast(d => option(d) && plain(option(d)) !== plain(chose))
  if (!previous) return fill((calls.length === 2 ? SAID.choseAgain : SAID.choseEachTime)[tongue], { option: chose }) + why
  return fill(SAID.changedChoice[tongue], { was: option(previous), option: chose }) + why
}
/** Whom to tell, in what words, and how that is asked. */
export interface Change { agents: string[]; words: string; said: string; /** It takes back what went, and says nothing in its place. */ isStop?: true; /** What they choose in its place, of that question. */ of?: { decision: string; option: number }; /** Nothing in it leaves open what they want instead. */ isSure?: boolean }

/** What goes before the word that counts. */
const LED = /^(?:(?:no|nope|nah|wait|oh|hey|sorry|hmm?|well|ok|okay|actually|rather|i mean|i meant|i said|make (?:it|that)|let s|go with|use|take|à|ơ|không|khoan|đã|nhầm|không phải|ý là) )+/u
const NOT = /^(?:not|không phải|đừng) (?:the )?/u
const OTHER = /^(?:(?:the|cái) )?(?:other|kia)(?: (?:one|cái|cơ))?$/u
/** They want back what was sent, whatever is before them. */
const BACK = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'no', 'stops'], 'hold on|hold it|hang on')}(?:(?:cancel|undo|scratch|revert) (?:that|it|this)|cancel|call (?:that|it|this) off|(?:i )?(?:have |ve )?changed my mind|take (?:it|that) back|don t send (?:it|that)|huỷ (?:nó|đi|cái đó)|hủy (?:nó|đi|cái đó)|rút lại|đổi ý(?: rồi)?|(?:thôi )?đừng gửi(?: nữa)?)(?: (?:please|now|again|nhé|đi))*$`, 'u')
/** One of these at least is in what halts it: "Sorry" alone halts nothing. */
const HALTS = /(?:^| )(?:no|nope|nah|wait|not yet|không|khoan|nhầm)(?= |$)/u
/** And these only where nothing else was asked since, or that in the same breath: "no" alone is its answer. */
const HALT = /^(?:(?:no|nope|nah|wait|oh|sorry|actually|not yet|à|ơ|không|khoan|đã|nhầm|rồi)(?: |$))+$/u

/** So does this, where nothing was asked since: "never mind", right after "Sent to Van!", was met with silence, and Van went on with it. */
const NEVER = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'], 'you know what|hold on|hold it|hang on')}(?:never ?mind|forget (?:it|that|about (?:it|that))|bỏ đi|quên đi)(?: (?:it|that|then|please|now|nhé|đi))*$`, 'u')

/** "Không đổi ý.", "Khoan hủy đi." says the opposite, and only a comma tells it from "Không, hủy đi.": without one it takes nothing back. */
const UNDOES_NOT = /(?:^|[^\p{L}])(?:chưa|đừng|(?<!(?:không|khoan)\s+)(?:không|khoan))\s+(?:huỷ|hủy|rút lại|đổi ý(?!\s+rồi)|bỏ đi|quên đi)/iu
export const wantsBack = (heard: string): boolean => { const words = plain(heard); return !UNDOES_NOT.test(heard.normalize('NFC')) && (BACK.test(words) || NEVER.test(words)) }

/** All of it only stops: "Wait, stop.", "Hold on.", "No, don't do that." What they had said a moment before, and Chief was still thinking about, goes nowhere then. */
const ONLY_STOPS = /^(?:(?:no|nope|nah|wait|stop|oh|sorry|actually|please|chief|hold (?:on|off|it|that)|hang on|not (?:that|yet|now)|don t(?: do| send)?(?: (?:it|that))?|do not(?: do| send)?(?: (?:it|that))?|(?:leave|stop|scratch|cancel|forget) (?:it|that)|không|khoan|đã|nhầm|thôi|dừng(?: lại)?|đừng|ơi|em|à|ơ)(?: |$))+$/u
const STOPS = /(?:^| )(?:no|nope|nah|wait|stop|hold|hang|not|don t|leave|scratch|cancel|forget|không|khoan|nhầm|thôi|dừng|đừng)(?= |$)/u
export const onlyStops = (heard: string): boolean => { const words = plain(heard); return ONLY_STOPS.test(words) && STOPS.test(words) }

/** "Wait." "No, hold on." "Khoan đã." is said to Chief: it holds its tongue, and listens for what comes. */
const WAITS = /^(?:(?:no|nope|nah|wait|oh|sorry|actually|please|chief|hold (?:on|it)|hang on|à|ơ|không|khoan|đã|nhầm|rồi)(?: |$))+$/u
export const saysWait = (heard: string): boolean => { const words = plain(heard); return WAITS.test(words) && /(?:^| )(?:wait|hold|hang|khoan)(?= |$)/u.test(words) }
/** "Oh no.", "no wait", with the next question before them since the same breath: neither its answer nor a word to anybody. */
export const startles = (heard: string): boolean => { const words = plain(heard); return HALT.test(words) && HALTS.test(words) && words !== 'wait' && !holdsBack(words) && !words.split(' ').every(isNo) }
/** "Oh no.", and not "Oh, no.", or "Nhầm rồi.": something is wrong, and nobody knows what. It is no answer. */
export const isDismay = (heard: string): boolean => startles(heard) && !saysWait(heard) && (/^\W*oh\s+no(?!\p{L})/iu.test(heard) || /(?:^| )nhầm(?= |$)/u.test(plain(heard)))
/** "Actually, no.", "No, sorry.", "Ơ không." to a question is its no. */
export const isNoAfterAll = (heard: string): boolean => startles(heard) && !saysWait(heard) && !isDismay(heard) && /(?:^| )(?:no|nope|nah|không)(?= |$)/u.test(plain(heard))
/** "Never mind.", "forget it" may be of whatever was spoken of last, as "cancel that" is not. */
export const neverMinds = (heard: string): boolean => NEVER.test(plain(heard))
/** "Stop.", "No, stop that.", "Thôi, dừng lại đi.": right after an order it is to that order, and further from it to nothing that went. */
const STOP = /^(?:(?:no|nope|nah|oh|wait|hey|sorry|actually|please|ok|okay|chief|không|khoan|đã|nhầm|thôi|ơ|à|ê|hold on|hang on) )*(?:(?:stop|halt)(?: (?:it|that|this|there))?|(?:dừng|ngừng|ngưng)(?: (?:lại|nó|việc đó|cái đó))?)(?: (?:stop|please|now|right there|dừng|ngay|đi|em|nhé|nha|lại|đã|liền))*$/u
/** So long after their own order a bare "Stop." is to that. */
export const STOP_MS = 10_000
export const stopsThat = (heard: string): boolean => {
  if (/\?\s*$/.test(heard)) return false
  if (STOP.test(plain(heard))) return true
  // "Stop, don't do that.": what comes behind the stop is that stop once more. "Don't. Stop at the shop." does not begin with one.
  const parts = heard.split(/[,.!;…]+/u).filter((one) => plain(one)), end = parts.findIndex((_, at) => STOP.test(plain(parts.slice(0, at + 1).join(' '))))
  return end >= 0 && !wantsBack(heard) && parts.slice(end + 1).every((one) => saysWait(one) || (NONE.test(plain(one)) && !UNDOES_NOT.test(one.normalize('NFC'))))
}
const ITS_STOP = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'], 'hold on|hang on|hey|khoan|đã|dừng(?: lại)?|ngừng(?: lại)?|stop')}(stop|halt|cancel|dừng|ngừng|ngưng|hủy|huỷ|don t|do not|đừng|khoan) (.+)$`, 'u')
const ITS_FILL = new Set('the a it them that this those these all any more now please yet no stop lại nữa nhé nha đi em ngay nó chúng việc mấy cái đó'.split(' '))
const rootOf = (word: string): string => word.replace('oá', 'óa').replace(/(?:ment|ion|ing|es|ed|e|s)$/u, '').replace(/([^aeiou])\1$/u, '$1')
const rootsOf = (texts: string[]): Set<string> => new Set(texts.flatMap((one) => plain(one).split(' ')).filter((word) => word && !ITS_FILL.has(word)).map(rootOf))
/** "Don't send it." and "Cancel it." are of the question ([open]) that speaks of sending or cancelling. */
export const answersOpen = (heard: string, open: string[]): boolean => {
  const asked = rootsOf(open), its = plain(heard).split(' ').map(rootOf)
  return (['send', 'gửi'].some((one) => its.includes(one)) && ['send', 'mail', 'email', 'post', 'share', 'forward', 'gửi', 'đăng'].some((one) => asked.has(rootOf(one)))) || ['cancel', 'undo', 'scratch', 'revert', 'hủy', 'huỷ', 'rút'].map(rootOf).some((one) => its.includes(one) && asked.has(one))
}
/** "Don't delete them!", "Stop deleting.", of the delete that [went]: it is that they stop, with another question ([open]) before them too.
 *  "Don't print it." is of the question that has that word, and "Don't delete the blue ones." leaves the rest to go on. */
export const stopsWhatWent = (heard: string, went: string[], open: string[]): boolean => {
  if (/\?\s*$/.test(heard) || NO_STOP.test(heard.normalize('NFC')) || /(?:don['’]?t|do not|never)\s+(?:stop|halt|cancel)/iu.test(heard)) return false
  const [, how, what] = ITS_STOP.exec(plain(heard)) ?? [], its = rootsOf(what ? [what] : []), has = rootsOf(went), asked = rootsOf(open)
  return how !== undefined && its.size > 0 && [...its].every((one) => has.has(one)) && !(/^(?:do|đừng|khoan)/u.test(how) && !/(?:^| )(?:stop|dừng|ngừng)(?= )/u.test(plain(heard)) && [...its].some((one) => asked.has(one)))
}
const ENOUGH = /^(?:(?:no|oh|please|ok|okay|just|không|thôi|ơ|à) )*(?:leave (?:it|that)(?: (?:there|alone|be))?|(?:(?:that|it) (?:s|is) )?enough|để (?:đó|đấy|yên)|đủ|không cần)(?: (?:please|now|already|rồi|đi|em|nhé|nha|nữa|đã))*$/u
/** So does "Dừng lại đi, đủ rồi." or "Leave it.": a stop in any words, with nothing to do instead. Only enough to ask by. */
export const maybeStops = (heard: string): boolean => {
  if (/\?\s*$/.test(heard)) return false
  const parts = heard.split(/[,.!;…]+/u).filter((one) => plain(one)), others = parts.filter((one) => !stopsThat(one) && !ENOUGH.test(plain(one)))
  return parts.length > others.length && !others.some((one) => isOrder(one))
}
/** In so many words they want back what went. A no is none: it may be to anything, and by a no nothing goes. */
export const takesBack = (heard: string): boolean => { const words = plain(heard); return wantsBack(heard) || stopsThat(heard) || /^(?:(?:no|oh|wait|actually|please|ok|okay|sorry) )*(?:drop|scrap) (?:it|that|this)(?: (?:please|then|now))*$/u.test(words) }

/** They stop what has just been sent, whatever else is before them: "wait, no", "undo that". */
export const halts = (heard: string): boolean => { const words = plain(heard); return wantsBack(heard) || (HALT.test(words) && HALTS.test(words)) }

/** A no with nothing else before them, right after a sending: "Don't.", "Later.", "Để sau." Of a question it would be the answer. */
const NONE = /^(?:(?:no|nope|nah|oh|wait|actually|please|ok|okay|sorry|thôi|à|ơ|không|khoan) )*(?:(?:do not|don t|dont)(?: (?:send|do|tell|pass)(?: (?:it|that|this|them|him|her))?(?: on)?)?|later|not now|not yet|hold (?:it|on|off)|(?:cancel|drop|scrap) (?:it|that|this)|đừng(?: (?:gửi|nhắn|làm|báo))?(?: (?:nó|nữa|vội|đi))*|thôi|để sau|khoan(?: đã)?|hủy|huỷ)(?: (?:yet|now|please|then|for now|nhé|nha|đi|đã))*$/u
export const wantsNone = (heard: string): boolean => !/\?\s*$/.test(heard) && ((NONE.test(plain(heard)) && !UNDOES_NOT.test(heard.normalize('NFC'))) || halts(heard) || stopsThat(heard))
/** Not "but", which goes on from the order ("but it's not necessary"), nor "mà thôi", which is "and no more" ("chạy test mà thôi"). What need not be sent is what the order makes: "viết báo cáo, không cần gửi". */
const NEEDLESS = new RegExp(`^${led(['sounds', 'okays', 'no', 'stops'], 'so|then|now|mà|rồi|thì|vậy|thế')}(?:${[
  '(?:there (?:s|is) )?no need(?: (?:to do|for) (?:it|that|this))?', '(?:(?:it|that|this) )?(?:(?:(?:s|is) )?(?:not|no longer)|isn t|won t be) (?:needed|necessary)', '(?:(?:it|that|this) (?:s|is) )?unnecessary',
  'you don t (?:need|have) to(?: do (?:it|that|this))?', 'not any ?more', 'don t bother(?: (?:him|her|them))?',
  '(?:(?:không|khỏi|chẳng) cần|khỏi)(?: (?:thiết|làm|(?:gửi|nhắn)(?= nữa)))?', 'thôi (?:không cần|khỏi) (?:gửi|nhắn)', 'thôi không(?: (?:làm|cần))?', 'à mà thôi',
].join('|')})(?: (?:now|then|after all|any ?more|please|thanks|chief|nữa|đâu|đi|luôn|em|nhé|nha|ạ))*$`, 'u')
/** An order that takes something away, or ends it. */
const AWAY = /(?:^| )(?:remove|delete|drop|disable|close|cancel|stop|clear|clean|hide|undo|throw|get rid|(?:take|turn|switch) (?:\S+ ){0,4}(?:off|out|down)|xoá|xóa|bỏ|gỡ|tắt|đóng|dừng|huỷ|hủy|dọn|ẩn)(?= |$)/u
/** Of a thing, and with no "no" or "actually" before it. */
const OF_IT = /^(?:(?:so|then|now) )?(?:it|that|this|isn t|not (?:needed|necessary)|no longer|unnecessary|(?:there (?:s|is) )?no need for|(?:không|chẳng) cần)(?= |$)/u
/** Right behind an order: they want it no more. "Actually, no need.", "don't bother", "thôi khỏi". Of a question before them it would be an answer to that.
 *  [order]: "Remove the old banner. It's not needed any more." says why, and takes nothing back. */
export const needless = (heard: string, order = ''): boolean => { const words = plain(heard); return !/\?\s*$/.test(heard) && !UNDOES_NOT.test(heard.normalize('NFC')) && NEEDLESS.test(words) && !(OF_IT.test(words) && AWAY.test(plain(order))) }
/** What is said to be fine, or of little weight, is wanted still: "it's not that important". Nor is "mà thôi" ("and no more") of the order. */
const LITTLE = /(?:^| )(?:matter|important|nothing|fine|quan trọng|không có gì)(?= |$)|^mà thôi/u
/** "No, leave it.", "để đó": of the order, or of how the thing is. Only enough to ask by, where other words of theirs are not known for more ("cancel that"). */
export const mayLeave = (heard: string): boolean => { const words = plain(heard); return !/\?\s*$/.test(heard) && !UNDOES_NOT.test(heard.normalize('NFC')) && !needless(heard) && !wantsNone(heard) && !neverMinds(heard) && !goesOn(heard) && drops(words) && !LITTLE.test(words) }
/** A no or a wait, and not in so many words that they want it back: nothing goes by it. */
export const onlyNo = (heard: string): boolean => wantsNone(heard) && !takesBack(heard)
const FLAT_NO = /^(?:(?:no way|no|nope|nah|not that|absolutely not|i said no|i (?:don t|do not) want (?:it|that|this)|(?:don t|do not|dont)(?: (?:do|send|tell)(?: (?:it|that|this|them|him|her))?)?|không|đừng(?: (?:làm|gửi|nhắn|báo))?(?: (?:nó|nữa|thế|vậy|việc đó))?|oh|actually|please|ok|okay|sorry|wait|chief|well|thanks|thank you|after all|thôi|à|ơ|dạ|cảm ơn|em|nhé|nha|ạ)(?: |$))+$/u
/** "No, thanks." and "No, sorry." are soon to what Chief has said, and "Don't do that, thank you." is not. */
export const isPolite = (heard: string): boolean => { const words = plain(heard); return /(?:^| )(?:sorry|thanks|thank you|cảm ơn)(?= |$)/u.test(words) && !/(?:^| )(?:don t|do not|dont|đừng)(?= |$)/u.test(words) }
/** "Don't do that.", "No, don't.", "Actually no.": a no and nothing else. Right behind an order, with nothing asked since, it stops that one. "Later." and "Oh no." may be of anything. */
export const flatNo = (heard: string): boolean => { const words = plain(heard); return !/\?\s*$/.test(heard) && FLAT_NO.test(words) && /(?:^| )(?:no|nope|nah|not|don t|do not|dont|không|đừng)(?= |$)/u.test(words) && !saysWait(heard) && !isDismay(heard) }
const DONT = /^(?:(?:no|nope|nah|oh|please|actually|sorry|ok|okay|wait|không|thôi) )*(?:(?:don t|do not|dont|đừng) (?!(?:just|only|forget|chỉ|quên)(?= ))(.+)|no (.+) after all)$/u
/** It goes, and not as it was said, or not now. */
const NOT_SO = / (?:there|here|yet|now|today|like (?:that|this)|again|twice)$/u
/** "Don't tell Docs.", "Don't ask it yet.", of one of [names], who has just been told. */
export const dontTell = (heard: string, names: readonly string[]): boolean => {
  const who = /^(?:tell|ask|message|bother|send (?:it|that|this) to|nhắn|bảo|hỏi|nói với|gửi cho) (.+)$/u.exec(DONT.exec(plain(heard))?.[1]?.replace(NOT_SO, '') ?? '')?.[1]
  return who !== undefined && !/\?\s*$/.test(heard) && names.includes(who)
}
/** "Don't add the logo." behind "Add the logo.": all of what went, or a part of it. Undefined: of something else. */
export const dontOf = (heard: string, went: string): 'all' | 'part' | undefined => {
  const found = /\?\s*$/.test(heard) ? undefined : DONT.exec(plain(heard)), its = content((found?.[1] ?? found?.[2] ?? '').replace(NOT_SO, '')), has = content(went)
  return !its.length || !its.every((word) => has.includes(word)) ? undefined : has.every((word) => its.includes(word)) && !NOT_SO.test(plain(heard)) ? 'all' : 'part'
}
const FEW = '(?:^(?:(?:please|just|và|hãy) )*)'
/** An order that is itself a no: a flat no behind it is that once more. */
export const isOfNo = (went: string): boolean => new RegExp(`${FEW}(?:no|not|don t|do not|never|không|đừng)(?= |$)`, 'u').test(plain(went))
/** One that ends something, or keeps it as it is: what a flat no behind it means they are asked, as "stop that" may undo what they want. */
export const holdsStill = (went: string): boolean => new RegExp(`${FEW}(?:wait|hold|stop|halt|pause|leave|keep|cancel|khoan|dừng|ngừng|ngưng|tạm dừng|hủy|huỷ|giữ|để yên)(?= |$)`, 'u').test(plain(went))
/** [words] without what is in them twice in a row: "to to", "Yes. Yes.". A figure may be: "1 1". */
const once = (words: string[]): string[] => {
  for (let n = 1; n <= words.length / 2; n++) for (let at = 0; at + 2 * n <= words.length; at++) {
    const part = words.slice(at, at + n)
    if (!part.some((word) => /\d/u.test(word)) && part.every((word, i) => words[at + n + i] === word)) return once(words.toSpliced(at, n))
  }
  return words
}
/** The same recording, made out as [text] once [known] of it was answered, brings nothing more: the same words with other signs, some of them
 *  twice, with a "please" or a "đi", or fewer; or one yes for another. */
export const bringsNothing = (text: string, known: string): boolean => {
  const its = once(meant(text)), was = once(meant(known)), agrees = (words: string): boolean => (isYes(words) && isYesOrNo(words)) || agrees_(words)
  return its.every((word, i) => word === was[i]) || (agrees(text) && agrees(known))
}
/** What an agent that they stop by its name is told, whatever it is at. */
export const stopWork = (tongue: Tongue): string => (tongue === 'vi' ? 'Dừng việc đang làm nhé.' : 'Please stop what you are doing.')
/** "Khoan dừng Falcon.", "Falcon không dừng.", "Falcon bảo dừng." say the opposite, or only tell of a stop: a comma makes an order of them, or the name between. */
export const NO_STOP = /(?:^|[^\p{L}])(?:không|khoan|đã|bảo|nhắn|nói|kêu)\s+(?:dừng|ngừng|ngưng)(?!\p{L})/iu
/** "Stop Falcon.", "Tell Falcon to stop.", "Falcon and Harbor, stop.": whom they stop by name, of [names] by id, where the words say nothing else. */
export function stopsWhom(heard: string, names: ReadonlyMap<string, string>): string[] {
  if (/\?\s*$/.test(heard) || NO_STOP.test(heard.normalize('NFC'))) return []
  const who: string[] = []
  let words = ` ${plain(heard)} `
  // "New Falcon" is not Falcon.
  for (const [id, name] of [...names].sort(([, a], [, b]) => b.length - a.length)) {
    const its = ` ${plain(name)} `
    if (!words.includes(its)) continue
    who.push(id)
    words = words.replace(its, ' * ')
  }
  const rest = words.replace(/ \*(?: (?:and |và )?\*)* /u, ' ').trim().replace(/(?:^| )(?:(?:tell|ask|get)(?: to)?|have|bảo|nhắn|nói|kêu)(?= (?:stop|dừng|ngừng|ngưng)(?: |$))/u, '').trim()
  return who.length && !rest.includes('*') && stopsThat(rest) ? who : []
}
/** To an agent that has the first of it: what they meant, in full. */
export const meantSaid = (words: string, tongue: Tongue): string => `${tongue === 'vi' ? 'Ý mình là' : 'I meant'}: ${words}`

/** What tells an agent to stop what was just sent, and how they are asked. */
export const stopping = (who: string, tongue: Tongue): { words: string; said: string } => ({ words: tongue === 'vi' ? 'Dừng việc vừa rồi nhé, đổi ý rồi.' : 'Please stop that: I changed my mind.', said: tongue === 'vi' ? `[curious] Dừng ${who} nhé?` : `[curious] Stop ${who}?` })

const COUNT = /(?:^| )(?:\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\p{L}+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred)(?= |$)/u
/** "No, twenty." to "Print twelve menus.", "No, on Friday." to "Open it on Monday.": another number or time than the one in [order], and nothing else. Of these the model often only said "Twenty, not
 *  twelve.", and that agent heard nothing. What is another thing ("No, the vase.") it tells from what is for Chief ("No, the volume."), and code cannot (2027-01-02). */
export function otherCount(heard: string, order: string): boolean {
  const its = /^(?:(?:no|nope|nah|oh|wait|sorry) )+(?:i (?:said|meant|mean) )?(.+)$/u.exec(plain(heard))?.[1], said = plain(order), has = (words: string): boolean => ` ${said} `.includes(` ${words} `)
  if (!its || isQuestion(heard) || has(its)) return false
  if (saysWhen(its)) return said.split(' ').some((_, at, all) => saysWhen(all.slice(at).join(' ')))
  return COUNT.test(its) && COUNT.test(said) && its.split(' ').every((word) => COUNT.test(word) || has(word))
}

/** What has one that is through with [order] make it as it was. */
export const undoing = (order: string, tongue: Tongue): string => (tongue === 'vi' ? `Hoàn tác việc này nhé: "${order}"` : `Please undo that: "${order}"`)

/** Whether [words] are one of those two, as "Stop Site?" has them go. */
export const isStopping = (words: string | undefined): boolean => (['en', 'vi'] as const).some((tongue) => words === stopWork(tongue) || words === stopping('', tongue).words)

/** The same, to one who got what was meant for another of its name. */
export const notForIt = (tongue: Tongue): string => (tongue === 'vi' ? 'Dừng việc vừa rồi nhé, gửi nhầm rồi.' : 'Please stop that: it was not meant for you.')

/** The words of a change are Chief's own, and what it asks about it says as much in fewer. */
/** "Actually, all of them.", "Just the two.", "Hai đi.": how many, and not a word of what. */
export const isOnlyHowMany = (words: string): boolean => HOW_MANY.test(plain(words))
const HOW_MANY = /^(?:(?:oh|ah|no|yes|yeah|ok|okay|actually|just|only|and|then|well|wait|à|ừ|ờ|không|thôi|thật ra|thực ra|chỉ|và|thì|lấy|cho) )*(?:(?:all|both|half|most|each|every one)(?: of)?(?: the)?(?: (?:two|three|four|five|six|seven|eight|nine|ten))?|(?:the )?(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|\p{N}+)|tất cả|cả hai|cả|hết|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)(?: (?:of them|them|of it|ones?|only|please|instead|then|now|cái|hết|thôi|luôn|đi|nhé|nha|ạ|em))*$/u
export const isChange = (words: string): boolean => /(?:, instead of my last answer\.|, thay cho câu trả lời vừa rồi\.|^(?:Please undo that|Hoàn tác việc này nhé): "[^]*"|^Please (?:wait with|stop) that: (?:I changed my mind|it was not meant for you)\.|^(?:Khoan làm|Dừng) việc vừa rồi nhé, (?:đổi ý|gửi nhầm) rồi\.)$/u.test(words)

const asks = (d: Decision): string => `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`
/** What of [heard] changes what was just sent ([last]). [asked]: what is before them since. [isFirst]: that was put in the same
 *  breath or just after it, and this is the first they say since. */
export function changeOf(heard: string, last: Gone | undefined, asked: Decision | undefined, isFirst: boolean, nameOf: (agent: string) => string, tongue: Tongue): Change | undefined {
  if (!last?.agents.length || /\?\s*$/.test(heard)) return undefined
  const said = plain(heard)
  // "Not yet", with a question before them, says whether to do that: a yes to "Shall I tell Site to wait with it?" stopped the one before it.
  if (asked && holdsBack(said)) return undefined
  const rest = said.replace(LED, ''), d = last.decision, isVi = tongue === 'vi', who = nameOf(last.agents[0]!)
  if (d && last.agents.length === 1 && typeof d.call === 'number' && rest && !(asked && (shares(rest, asks(asked)) || optionOf(asked.options, rest) !== undefined))) {
    const isTwo = d.options.length === 2, isNot = NOT.test(rest), named = understood(d, rest.replace(NOT, '')), option = typeof named === 'object' && !isYes(rest) && !isNo(rest) ? named.option : undefined
    // Not that one, of two, is the other.
    const other = isTwo && (OTHER.test(rest) || (isNot && option === d.call)) ? 1 - d.call : isNot ? undefined : option
    if (other !== undefined && other !== d.call) {
      const wish = bareOption(d.options[other]!), small = wish.replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())
      return { agents: last.agents, of: { decision: d.id, option: other }, isSure: OTHER.test(rest) || (typeof named === 'object' && named.sure), words: isVi ? `${wish}, thay cho câu trả lời vừa rồi.` : `${wish}, instead of my last answer.`, said: isVi ? `[curious] Nhắn ${who}: ${small}, thay cho câu trước nhé?` : `[curious] Shall I tell ${who}: ${small} instead?` }
    }
  }
  if (UNDOES_NOT.test(heard.normalize('NFC')) || (!BACK.test(said) && !(NEVER.test(said) && (asked === undefined || isFirst)))) return undefined
  const all = last.agents.length === 1 ? who : isVi ? 'họ' : 'them'
  return { agents: last.agents, isStop: true, ...stopping(all, tongue) }
}

/** The first they say after "Sent!" and the next question in one breath is an answer to that one only where it says so: a yes, a no or an
 *  option of it, or something about it. "No, green" and "only the front" went there, and were for the door. */
export function isForNext(heard: string, asked: Decision): boolean {
  if (isYesOrNo(heard) || isQuestion(heard) || isForChief(heard) || isOrder(heard) || doubts(heard) || isGlad(heard)) return true
  const isOne = (words: string): boolean => { const choice = understood(asked, words); return typeof choice === 'object' && choice.sure }, word = yesOrNoIn(heard)
  // "Yes, but not on Friday": what takes a yes was just asked.
  if (isOne(heard) || (word !== undefined && isYes(word) && isOne(word))) return true
  return clauses(heard).some((one) => !isYesOrNo(one) && isAbout(one, `${asks(asked)} ${asked.facts.join(' ')} ${asked.why}`))
}

/** "Chưa được" is one no: its second word alone would be a yes, and "Open it, đúng không?" came back to that. */
const NOT_YET = /(?:^| )(?:không|chưa|chẳng|chả) (?:được|có|ổn|ok|oke|okay|đúng|phải)(?= |$)/gu
/** "No, okay?" is a no: what stands right behind it wants their nod, and turns nothing. */
const NO_OKAY = /(?:^| )(no|nope|nah) (?:ok|okay|alright|fine)$/u
const BETWEEN = new Set('wait actually sorry hmm hm oh well i mean meant uh um à ơ mà khoan đã thì là'.split(' '))
/** Both yes and no, and nothing else: the last of them, which they are asked about. "No, wait, yes" had gone as it was. "Được chưa?" is neither. */
export function lastOf(heard: string): string | undefined {
  if (asksByNo(heard)) return undefined
  const all = plain(heard).replace(NOT_YET, ' không').trim().split(' ').filter((word) => !BETWEEN.has(word)), kind = all.map((word) => word === 'thôi' || isNo(word) ? 'no' : isYes(word) ? 'yes' : undefined)
  return all.length > 1 && !kind.includes(undefined) && kind.includes('yes') && kind.includes('no') ? NO_OKAY.exec(plain(heard))?.[1] ?? kind.at(-1) : undefined
}
