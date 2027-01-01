/**
 * "Put a frame around the cover photo?" "Let Lamp do it, and make it blue.": the act is Lamp's now, with what they say behind "do it". Only a day or a sum had gone along (other.ts).
 * With anything else Lamp got "Do it, and make it blue.", no frame and no photo in it, and the one that asked was told nothing (2027-01-01).
 */
import type { ChiefAgent } from '../types.js'
import { doubts, isForChief, isQuestion, plain, saysBye, takenBack, wantsQuiet } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { givenTo, givesPlainly, isOfThem, takesItBack } from './other.js'
import { behindAnswer } from './second.js'
import { sentences } from './speech.js'
import { setsLoudness } from './volume.js'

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
/**
 * What can be nothing but Chief's own, by all of its words: that is done by Chief, and the act goes alone. "And keep quiet for an hour" had gone to Lamp (2027-01-01). All else may be a limit of the act, as
 * "no to the beach folder" is and "read me the names first": that is read back with it. [STOPS]: they want no more of Chief now.
 */
const STOPS = /^(?:(?:please|just|then|now) )*(?:(?:(?:don t|do not) (?:ask|bother|remind)|(?:stop|quit) (?:asking|bothering|reminding))(?: (?:me|us|again|anymore|any more|now|today|please))*|(?:no|đừng có) more questions?(?: (?:for|now|today|tonight|please))*|(?:đừng|thôi|ngưng|ngừng|khỏi) (?:hỏi|nhắc)(?: (?:lại|nữa|tôi|anh|chị|em|mình|hôm nay|đi|nhé|nha))*|không hỏi nữa)$/u
const GOES_TO = /^(?:(?:please|just|then|now) )*(?:let s (?:go on|carry on|move on|continue)|move on|(?:(?:let s )?(?:go(?: on)? to|on to|move on to|skip(?: to)?|read me) )(?:the )?next(?: (?:one|question))|(?:the )?next question|(?:bỏ qua |qua |sang |tới |đọc )?câu (?:tiếp|sau|kế)(?: theo)?)$/u
/** Nor is their answer to another question: that one is put to them next. */
const TO_OTHER = /^(?:yes|no|có|ừ|không) (?:to|for|cho|với) (?:(?:the )?(?:other|next)(?: (?:one|question))?|(?:câu|cái) (?:kia|sau|tiếp))$/u
/** Where what was asked has to do with it the word may be of the act: "Ask the guests?" "…, and don't ask again.", "Rotate the first photo?" "…, and skip the next one.", "Cut the film?" "…, and turn the volume down.". */
const COUNTS = /(?:^| )(?:first|second|third|last|next|each|every|đầu|thứ|cuối|tiếp|từng|mỗi)(?= |$)/u, SOUNDS = /(?:^| )(?:films?|movies?|trailers?|calls?|meetings?|streams?|talks?|presentations?|cuộc gọi|cuộc họp|videos?|clips?|songs?|music|audio|sounds?|intros?|record\p{L}*|podcasts?|radio|voices?|volume|speakers?|phim|nhạc|bài hát|âm thanh|âm lượng|thu âm|ghi âm|loa|tiếng|giọng)(?= |$)/u
const isOfAct = (one: string, its: string): boolean => { const was = new Set(plain(its).split(' ')); return plain(one).split(' ').some((word) => !LINKS.has(word) && [...was].some((its_) => its_ === word || (Math.min(its_.length, word.length) > 2 && (its_.startsWith(word) || word.startsWith(its_)) && !LINKS.has(its_)))) }
const LINKS = new Set('the a an it that this them one now and then please just to go on me us s do don t not no more you em anh chị tôi mình đi nhé nha lại nữa hôm nay today'.split(' '))
const OF_VOLUME = /(?:^| )(?:volume|voice|âm lượng|tiếng|loa)(?= |$)/u
/** "Be quiet", and until it is done: no time that a clock knows. quiet.ts leaves it beside anything else, as a song sings it: here it stands behind an order of theirs. */
const LAST = /^(.*\S)(?:\s*[,.;]\s*(?:(?:and|then|và|rồi)\s+)?|\s+(?:and|then|và|rồi)\s+)(\S.*)$/iu
export const quietBehind = (words: string, its: string): string | undefined => {
  if (SOUNDS.test(plain(its))) return undefined
  const [, before = '', last = ''] = LAST.exec(words.trim().replace(/[\s.!…]+$/u, '')) ?? [], said = plain(last).replace(/ (?:until|till|while|tới khi|đến khi|cho tới khi|cho đến khi)(?= ).*$/u, '').replace(/^(?:keep|stay) quiet$/u, 'be quiet')
  // "Mute the mic" and "leave me alone" are more than that.
  return before && wantsQuiet(said) && /(?:^| )(?:quiet|silence|silent|hush|im lặng|yên lặng|im)(?= |$)/u.test(said) ? before.replace(/[\s,;]+$/u, '') : undefined
}
/** "And let me know", "but ask me first": to whoever does it, though alone it would be to Chief. */
const FOR_DOER = /^(?:(?:please|just) )*(?:let (?:me|us) know(?= |$)|(?:tell|ask|show|ping|call|remind|check|look)(?= ).* (?:first|(?:when|once|before|after|if) (?:it|that|you|they|he|she) .+|how it .+)$|(?:check|compare|look (?:at|over|through)|list|kiểm tra|xem lại) (?!(?:what|who|whom|whose|whether|if|when|where|why|how|on|in|with|my|our|xem|ai|có|gì)(?= |$))\S|cho (?:tôi|anh|em|chị|mình) (?:biết|xem)(?= |$)|(?:xem|kiểm tra|hỏi).* trước$)/u
/** It may be to another question, or for Chief to keep in mind: "and yes to the other one", "and remind me tomorrow". */
const ASIDE = /^(?:(?:yes|no|có|ừ|không) (?:to|for|cho|với)|remind|nhắc)(?= |$)|(?:^| )next(?= |$)|(?:^| )(?:tiếp|sau)$/u
const JOINS = /^(?:(?:and|but|so|also|by the way|as i said|và|nhưng|mà|với lại) )+/u, BUT_I = /^(?:but|nhưng|mà) (?:i|we|it s|it is|that s|(?:để )?(?:tôi|anh|chị|mình))(?= |$)/u, WISHES = /^(?:i|we|tôi|anh|em|chị|mình) (?:(?:still|just|also|only|really|cũng|chỉ|vẫn|còn) )*(?:want|need|like|love|prefer|hate|d|would|think|muốn|cần|thích|nghĩ)(?= |$)/u
/** A kind word at its end, set off: "sign it with love and thanks" is all of the act. */
const CLOSES = /(?:(?:^|\s*,)\s*(?:(?:(?:and|và)\s+)?(?:please|thanks|thank you|okay|ok|cảm ơn(?: (?:em|nhé|nha))*)|chief|em|đi)|(?<!\s(?:and|or|và|hoặc|word|words|chữ|từ|là))\s+(?:please|nhé|nha|ạ)|(?<!\s(?:cho|của|với|và|và cả|tặng|tên|hoặc|là))\s+em)+$/iu

/** [behind]: what they say behind the act stands in [more], and where it is 'loose' it goes nowhere before they have heard it with the act. */
export type Given = NonNullable<ReturnType<typeof givenTo>> & { behind?: 'plain' | 'loose'; /** What is Chief's own in it, which it does once the act has gone. */ then?: string; /** And they want no more of Chief now. */ isLast?: true }
/** To whom they hand what [asker] asked, as givenTo (other.ts) has it, and with what of theirs behind it. */
export function givenWith(words_: string, order: string, its: string, agents: ChiefAgent[], asker = ''): Given | undefined {
  const words = words_.replace(/,?\s+(?:instead of|rather than) (?:you|yourself)(?=[\s.!,]|$)/iu, '')
  const plainly = givenTo(words, order, its, agents, asker), [, act = '', joint = '', behind = ''] = DOES_IT.exec(words.trim().replace(/[\s.!…]+$/u, '')) ?? []
  // "Let Lamp do it tomorrow, no, wait." went as that day.
  if (plainly?.more !== undefined && takenBack(words)) return undefined
  if ((plainly && !plainly.isNotClear) || !behind || isQuestion(words) || takenBack(FOR_DOER.test(plain(behind).replace(JOINS, '')) ? act : words) || !givesPlainly(behindAnswer(act), agents)) return plainly
  const given = givenTo(act, order, its, agents, asker), more = `, ${behind}`.replace(CLOSES, '').replace(/^, /u, ''), said = plain(more), bare = said.replace(JOINS, ''), isOwn = !WISHES.test(bare) && !BUT_I.test(said) && isOfThem(bare, its)
  // Another name in it is for the model, and so is what they are not sure of, take back, or say to Chief or to the one that asked.
  if (given && !given.isNotClear && given.more === undefined && !more) return given
  if (!given || given.isNotClear || given.more !== undefined || (!/\S/u.test(joint) && TELLS.test(said)) || FOR_ASKER.test(said)) return plainly
  const all = sentences(more).map((one) => one.replace(/^(?:(?:and|but|then|now|và|nhưng|rồi)\s+)+/iu, ''))
  if (all.some((one) => !FOR_DOER.test(plain(one)) && (doubts(one) || takesItBack(one, act))) || mentioned(agents, more).some(({ score }) => score >= NAMED)) return plainly
  const isStop = (one: string): boolean => (STOPS.test(plain(one)) && !isOfAct(one, its)) || saysBye(one), isLoud = (one: string): boolean => OF_VOLUME.test(plain(one)) && !SOUNDS.test(plain(its)) && setsLoudness(one), isNext = (one: string): boolean => (GOES_TO.test(plain(one)) && !isOfAct(one, its) && !COUNTS.test(plain(its))) || TO_OTHER.test(plain(one))
  if (all.length && all.every((one) => isStop(one) || isLoud(one) || isNext(one))) {
    const isLast = all.some(isStop), then = [...all.filter(isLoud), ...(isLast ? [] : all.filter(isNext).map((one) => (TO_OTHER.test(plain(one)) ? 'next question' : one)))].join('. ')
    return { ...given, ...(then && { then }), ...(isLast && { isLast: true as const }) }
  }
  if (isOwn && sentences(more).length === 1) return given
  const isPlain = GOES_ON.test(said) && !BUT_I.test(said) && !WISHES.test(bare) && sentences(more).length === 1 && !GRAVE.test(said) && !TO_SOMEONE.test(said) && !all.some((one) => isForChief(one) || ASIDE.test(plain(one)))
  return { ...given, more: GOES_ON.test(said) ? more.replace(/^\p{Lu}/u, (one) => one.toLowerCase()) : more, behind: isPlain ? 'plain' : 'loose' }
}
