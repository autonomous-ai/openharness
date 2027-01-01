/**
 * "Put a frame around the cover photo?" "Let Lamp do it, and make it blue.": the act is Lamp's now, with what they say behind "do it". Only a day or a sum had gone along (other.ts).
 * With anything else Lamp got "Do it, and make it blue.", no frame and no photo in it, and the one that asked was told nothing (2027-01-01).
 */
import type { ChiefAgent } from '../types.js'
import { doubts, isForChief, isQuestion, plain, takenBack } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { givenTo, givesPlainly, isOfThem, takesItBack } from './other.js'
import { behindAnswer } from './second.js'
import { sentences } from './speech.js'

/** "Let Lamp do it", and all that stands behind it. In English something is done to "it", in Vietnamese "làm" says it alone. */
const DOES_IT = /^(.*?(?<!\p{L})(?:(?:do|handle|take care of|(?:do|handle)e?s|takes care of) (?:it|that|this|them|these|those)|(?:làm|lo)(?: (?:nó|(?:việc|cái|chuyện|vụ) (?:đó|này|ấy)))?)(?: (?:instead|please|đi|giúp|luôn))*)(?!\p{L})([\s,;–-]+|\.\s+(?=(?:and|but|only|just|not|with|without|và|nhưng|mà|chỉ|không phải|đừng)\s))(\S.*)$/iu
/** What begins so is of the act, said on the same breath. All else may be a word on something else: it is read back with the act first. */
const GOES_ON = /^(?:and|but|only|just|with|without|not|once|after|before|when|whenever|until|till|by(?! the way)|in|on|at|using|like|except|và|nhưng|mà|chỉ|với|bằng|sau|trước|khi|lúc|đến|tới|trừ|rồi|không phải|đừng)(?= )/u
/** "Để Garden làm không ổn." and "Nhờ Garden làm rồi mà." tell of it, and "if you can't" is for the one that asked. */
const TELLS = /^(?:không|chưa|rồi|xong|được|already|now that)(?= |$)/u, FOR_ASKER = /^(?:(?:and|but|so|và|nhưng|còn) )?(?:(?:if|unless|when|so|then|while|as) )?(?:you|u)(?= |$)/u
/** A second act in it that may not be taken back, however it is said: "after deleting the old cover", "rồi gửi luôn". */
const GRAVE = /(?:^| )(?:(?:delet|remov|eras|dropp?|clear|clean|wip|pay|settl|post|publish|send|shar|releas|merg|deploy|ship|push|submit|order|buy|sell|cancel|restart|mail|email|upload|throw|trash|shipp|submitt|cancell|wipp|launch|transfer|install|reset)(?:e|es|s|ing|ed)?|sent|paid|put(?:ting)? (?:it |that |them )?(?:live|online)|xóa|xoá|bỏ|dọn|gửi|đăng|trả|đóng|gộp|mua|bán|hủy|huỷ|chuyển|phát hành|khởi động lại)(?= |$)/u
const JOINS = /^(?:(?:and|but|so|also|by the way|as i said|và|nhưng|mà|với lại) )+/u, BUT_I = /^(?:but|nhưng|mà) (?:i|we|it s|it is|that s|(?:để )?(?:tôi|anh|chị|mình))(?= |$)/u, WISHES = /^(?:i|we|tôi|anh|em|chị|mình) (?:(?:still|just|also|only|really|cũng|chỉ|vẫn|còn) )*(?:want|need|like|love|prefer|hate|d|would|think|muốn|cần|thích|nghĩ)(?= |$)/u
const CLOSES = /(?:[\s,]+(?:please|thanks|chief|nhé|nha|ạ)|\s*,\s*(?:thank you|cảm ơn|em|đi)|(?<!\s(?:cho|của|với|và|và cả|tặng))\s+em)+$/iu

/** [behind]: what they say behind the act stands in [more], and where it is 'loose' it goes nowhere before they have heard it with the act. */
export type Given = NonNullable<ReturnType<typeof givenTo>> & { behind?: 'plain' | 'loose' }
/** To whom they hand what [asker] asked, as givenTo (other.ts) has it, and with what of theirs behind it. */
export function givenWith(words: string, order: string, its: string, agents: ChiefAgent[], asker = ''): Given | undefined {
  const plainly = givenTo(words, order, its, agents, asker), [, act = '', joint = '', behind = ''] = DOES_IT.exec(words.trim().replace(/[\s.!…]+$/u, '')) ?? []
  // "Let Lamp do it tomorrow, no, wait." went as that day.
  if (plainly?.more !== undefined && takenBack(words)) return undefined
  if ((plainly && !plainly.isNotClear) || !behind || isQuestion(words) || takenBack(words) || !givesPlainly(behindAnswer(act), agents)) return plainly
  const given = givenTo(act, order, its, agents, asker), more = behind.replace(CLOSES, ''), said = plain(more), bare = said.replace(JOINS, ''), isOwn = !WISHES.test(bare) && !BUT_I.test(said) && isOfThem(bare, its)
  // Another name in it is for the model, and so is what they are not sure of, take back, or say to Chief or to the one that asked.
  if (!given || given.isNotClear || given.more !== undefined || (!/\S/u.test(joint) && TELLS.test(said)) || FOR_ASKER.test(said)) return plainly
  if (sentences(more).some((one) => doubts(one) || takesItBack(one, act) || isForChief(one.replace(/^(?:and|và|rồi)\s+/iu, ''))) || mentioned(agents, more).some(({ score }) => score >= NAMED)) return plainly
  if (isOwn && sentences(more).length === 1) return given
  const isPlain = GOES_ON.test(said) && !BUT_I.test(said) && !WISHES.test(bare) && sentences(more).length === 1 && !GRAVE.test(said)
  return { ...given, more: GOES_ON.test(said) ? more.replace(/^\p{Lu}/u, (one) => one.toLowerCase()) : more, behind: isPlain ? 'plain' : 'loose' }
}
