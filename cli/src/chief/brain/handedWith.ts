/**
 * "Put a frame around the cover photo?" "Let Lamp do it, and make it blue.": the act is Lamp's now, with what they say behind "do it". Only a day or a sum had gone along (other.ts).
 * With anything else Lamp got "Do it, and make it blue.", no frame and no photo in it, and the one that asked was told nothing (2027-01-01).
 */
import type { ChiefAgent } from '../types.js'
import { doubts, isForChief, isQuestion, plain, saysBye, shortOf, takenBack, wantsQuiet } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { givenTo, givesPlainly, isOfThem, takesItBack } from './other.js'
import { quietWish } from './quiet.js'
import { behindAnswer } from './second.js'
import { sentences } from './speech.js'

/** "Let Lamp do it", and all that stands behind it. In English something is done to "it", in Vietnamese "làm" says it alone. */
const DOES_IT = /^(.*?(?<!\p{L})(?:(?:do|handle|take care of|(?:do|handle)e?s|takes care of) (?:it|that|this|them|these|those)|(?:làm|lo)(?: (?:nó|(?:việc|cái|chuyện|vụ) (?:đó|này|ấy)))?)(?: (?:instead|please|đi|giúp|luôn))*)(?!\p{L})([\s,;–-]+|\.\s+(?=(?:and|but|only|just|not|with|without|và|nhưng|mà|chỉ|không phải|đừng)\s))(\S.*)$/iu
/** What begins so is of the act, said on the same breath. All else may be a word on something else: it is read back with the act first. */
const GOES_ON = /^(?:and|but|only|just|with|without|not|once|right away|right now|now|as soon as|asap|quickly|fast|ngay|liền|nhanh|after|before|when|whenever|until|till|by(?! the way)|in|on|at|using|like|except|và|nhưng|mà|chỉ|với|bằng|sau|trước|khi|lúc|đến|tới|trừ|rồi|không phải|đừng)(?= |$)/u
/** "Để Garden làm không ổn." and "Nhờ Garden làm rồi mà." tell of it, and "if you can't" is for the one that asked. */
const TELLS = /^(?:không|chưa|rồi|xong|được|already|now that)(?= |$)/u, FOR_ASKER = /^(?:(?:and|but|so|và|nhưng|còn) )?(?:(?:if|unless|when|so|then|while|as) )?(?:you|u)(?= |$)/u
/** A second act in it that may not be taken back, however it is said: "after deleting the old cover", "rồi gửi luôn". */
const GRAVE = /(?:^| )(?:(?:delet|remov|eras|dropp?|clear|clean|wip|pay|settl|post|publish|send|shar|releas|merg|deploy|ship|push|submit|order|buy|sell|cancel|restart|mail|email|upload|throw|trash|shipp|submitt|cancell|wipp|launch|transfer|install|reset)(?:e|es|s|ing|ed)?|sent|paid|put(?:ting)? (?:it |that |them )?(?:live|online)|xóa|xoá|bỏ|dọn|gửi|đăng|trả|đóng|gộp|mua|bán|hủy|huỷ|chuyển|phát hành|khởi động lại)(?= |$)/u
/** And so is a word to somebody else: "and answer Anna", "và viết cho Anna". */
const TO_SOMEONE = /(?:^| )(?:(?:answer|reply|respond|forward|write to)(?= \S)|(?:give|hand|show|read)(?: \S+){1,4} to (?!(?:me|us)(?= |$))\S|tell (?!(?:me|us)(?= |$))\S|let (?!(?:me|us|it|them)(?= |$))(?:\S+ ){1,3}know|(?:nhắn|báo) (?!(?:lại|cho|với|tới|tôi|anh|chị|em|mình|khi|nếu|lúc|xong)(?= |$))\S|(?:viết|đưa|nói|nhắn|giao|gởi|báo)(?: \S+){0,4}? (?:cho|với|tới) (?!(?:tôi|anh|chị|em|mình|nó)(?:$| (?:khi|biết|trước|sau|lúc|nhé|nha)(?= |$)))\S)/u
/** Said alone these are Chief's own, and so they are behind it: "and keep quiet for an hour" had gone to Lamp, and it was not quiet (2027-01-01). */
const ASKS_ON = /^(?:(?:please|just|then) )*(?:(?:don t|do not|stop|quit) (?:ask|asking|bother|bothering|remind|reminding)(?= |$)|(?:go (?:on )?to |on to |move on(?: to)? |skip(?: to)? |take )?(?:the )?next(?: (?:one|question|thing))?$|move on$|(?:yes|no|có|ừ|không) (?:to|for|cho|với) |(?:đừng|thôi|ngưng|ngừng|khỏi) (?:hỏi|nhắc)(?= |$)|(?:bỏ qua |qua |sang |tới )?(?:câu|cái|việc) (?:tiếp|sau|kế)(?: theo)?$)/u
/** "And let me know", "but ask me first": to whoever does it, though alone it would be to Chief. */
const FOR_DOER = /^(?:(?:please|just) )*(?:let (?:me|us) know(?= |$)|(?:tell|ask|show|ping|call|remind|check|look)(?= ).* (?:first|(?:when|once|before|after|if) (?:it|that|you|they|he|she) .+|how it .+)$|(?:check|compare|look (?:at|over|through)|list|kiểm tra|xem lại) (?!(?:what|who|whom|whose|whether|if|when|where|why|how|on|in|with|my|our|xem|ai|có|gì)(?= |$))\S|cho (?:tôi|anh|em|chị|mình) (?:biết|xem)(?= |$)|(?:xem|kiểm tra|hỏi).* trước$)/u
const isOfChief = (one: string): boolean => ASKS_ON.test(plain(one)) || wantsQuiet(one) || quietWish(one, 0) !== undefined || shortOf(one) !== undefined || saysBye(one) || (isForChief(one) && !FOR_DOER.test(plain(one)))
const JOINS = /^(?:(?:and|but|so|also|by the way|as i said|và|nhưng|mà|với lại) )+/u, BUT_I = /^(?:but|nhưng|mà) (?:i|we|it s|it is|that s|(?:để )?(?:tôi|anh|chị|mình))(?= |$)/u, WISHES = /^(?:i|we|tôi|anh|em|chị|mình) (?:(?:still|just|also|only|really|cũng|chỉ|vẫn|còn) )*(?:want|need|like|love|prefer|hate|d|would|think|muốn|cần|thích|nghĩ)(?= |$)/u
const CLOSES = /(?:[\s,]+(?:please|thanks|chief|okay|ok|nhé|nha|ạ)|\s*,\s*(?:thank you|cảm ơn|em|đi)|(?<!\s(?:cho|của|với|và|và cả|tặng))\s+em)+$/iu

/** [behind]: what they say behind the act stands in [more], and where it is 'loose' it goes nowhere before they have heard it with the act. */
export type Given = NonNullable<ReturnType<typeof givenTo>> & { behind?: 'plain' | 'loose'; /** What is Chief's own in it, which it does once the act has gone. */ then?: string }
/** To whom they hand what [asker] asked, as givenTo (other.ts) has it, and with what of theirs behind it. */
export function givenWith(words_: string, order: string, its: string, agents: ChiefAgent[], asker = ''): Given | undefined {
  const words = words_.replace(/,?\s+(?:instead of|rather than) (?:you|yourself)(?=[\s.!,]|$)/iu, '')
  const plainly = givenTo(words, order, its, agents, asker), [, act = '', joint = '', behind = ''] = DOES_IT.exec(words.trim().replace(/[\s.!…]+$/u, '')) ?? []
  // "Let Lamp do it tomorrow, no, wait." went as that day.
  if (plainly?.more !== undefined && takenBack(words)) return undefined
  if ((plainly && !plainly.isNotClear) || !behind || isQuestion(words) || takenBack(words) || !givesPlainly(behindAnswer(act), agents)) return plainly
  const given = givenTo(act, order, its, agents, asker), more = `, ${behind}`.replace(CLOSES, '').replace(/^, /u, ''), said = plain(more), bare = said.replace(JOINS, ''), isOwn = !WISHES.test(bare) && !BUT_I.test(said) && isOfThem(bare, its)
  // Another name in it is for the model, and so is what they are not sure of, take back, or say to Chief or to the one that asked.
  if (given && !given.isNotClear && given.more === undefined && !more) return given
  if (!given || given.isNotClear || given.more !== undefined || (!/\S/u.test(joint) && TELLS.test(said)) || FOR_ASKER.test(said)) return plainly
  const all = sentences(more).map((one) => one.replace(/^(?:(?:and|but|then|now|và|nhưng|rồi)\s+)+/iu, ''))
  if (sentences(more).some((one) => doubts(one) || takesItBack(one, act)) || mentioned(agents, more).some(({ score }) => score >= NAMED)) return plainly
  // Quiet begins before all else, and comes back here with the act alone (talk/byCode.ts).
  if (all.some(isOfChief)) return all.every(isOfChief) && quietWish(more, 0) === undefined ? { ...given, then: all.join(' ') } : plainly
  if (isOwn && sentences(more).length === 1) return given
  const isPlain = GOES_ON.test(said) && !BUT_I.test(said) && !WISHES.test(bare) && sentences(more).length === 1 && !GRAVE.test(said) && !TO_SOMEONE.test(said) && !all.some(isForChief)
  return { ...given, more: GOES_ON.test(said) ? more.replace(/^\p{Lu}/u, (one) => one.toLowerCase()) : more, behind: isPlain ? 'plain' : 'loose' }
}
