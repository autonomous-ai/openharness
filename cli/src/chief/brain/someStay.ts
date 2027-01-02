/**
 * "Not all of them." and "only some" say that a part is to be left out, and not which. Read back in those words, one yes had the agent choose what it deletes (2027-01-01):
 * they are asked which, and only what they name then goes into what is read back.
 */
import { doubts, isOrder, isQuestion, isYesOrNo, plain, type Tongue } from './heard.js'
import { behindAnswer, isCondition, isOfDay, keepsPart, limitsIt, lowered, notThose, REMOVES, staysOf } from './second.js'
import { whatStaysSaid } from './speech.js'
import { isWait } from './opening.js'

const LEAD = '^(?:(?:but|and|or|please|well|maybe|though|nhưng|mà|và|thì|thôi|à) )*', ACT = '(?:delete|remove|erase|clear|drop|wipe|trash|clean|throw away|publish|pay|post|send|do|take)', ACT_VI = '(?:xóa|xoá|gỡ|bỏ|dọn|đăng|trả|gửi|lấy)'
/** What follows the last group is to be of the thing itself, or it names a part. */
const SOME = [
  new RegExp(`${LEAD}(?:just |only )?(?:not|(?:do not|don t|never) ${ACT}) (?:quite |nearly )?(?:all|everything|every(?: single)? one|the (?:whole )?(?:lot|thing))(?: of)?(?= |$)(.*)$`, 'u'),
  new RegExp(`${LEAD}(?:(?:just|only|keep|leave|save|spare|${ACT}|(?:i|we)(?: still)? (?:need|want)(?: to keep)?) )*(?:some|a few|a couple|(?:a )?parts?|a bit|half|most|several)(?: of)?(?= |$)(.*?)(?: (?:(?:should|must|can|have to|need to) )?(?:stay|remain|go))?$`, 'u'),
  new RegExp(`${LEAD}(?:không phải(?: là)?|(?:không|đừng) ${ACT_VI}) (?:tất cả|toàn bộ)(?= |$)(.*)$|${LEAD}không phải(?: là)? hết(?= |$)(.*)$`, 'u'),
  new RegExp(`${LEAD}(?:(?:chỉ|giữ|giữ lại|chừa|chừa lại|cần|${ACT_VI}) )*(?:một ít|một số|một vài|vài|một phần|một nửa)(?= |$)(.*)$`, 'u'),
]
const OF_IT = new Set('of it them those these that this the my our all please then though now today yet ones one thanks cái trong số đó này ấy thôi nhé nha đi đã ạ nó chúng tấm'.split(' '))
/** [part] says that some of [of] is left out, and not what. */
export function namesNoPart(part: string, of: string): boolean {
  const said = plain(part), its = new Set(plain(of).split(' '))
  // "Only half." of a bill says how much.
  if (!REMOVES.test(plain(of)) && /(?:^| )(?:half|một nửa)(?= |$)/u.test(said)) return false
  return SOME.some((one) => { const at = one.exec(said); return at !== null && (at[1] ?? at[2] ?? '').trim().split(' ').every((word) => word === '' || OF_IT.has(word) || its.has(word)) })
}
/** "I'm on the phone.", "That's a hard one.": talk, and the name of nothing. */
const IS_TALK = /^(?:i|im|you|we|he|she|it|they|there|let|what|that s|that is|this is|don t|give|mình|tôi|anh|em|chị|nó|họ|để|đợi|chờ)(?= |$)/u
const isNamed = (part: string, of: string): boolean => !namesNoPart(part, of) && (keepsPart(part, of) || notThose(part, of) || (limitsIt(part) && !isCondition(part)))
/** [words], an order with what limits it behind, without what names no part. [isOpen]: nothing behind that names one, so nobody has said what is left out. */
export function namedOnly(words: string, of: string, own: readonly string[] = []): { words: string; isOpen: boolean } {
  const all = words.split(/([,.;]\s+|\s+(?=(?:but|nhưng)\s))/u), isOne = (at: number): boolean => at > 0 && at % 2 === 0
  const out = all.flatMap((one, at) => (isOne(at) && namesNoPart(one.replace(/[\s.!…]+$/u, ''), of) && !own.some((its) => ` ${plain(its)} `.includes(` ${plain(one)} `)) ? [at] : []))
  if (!out.length) return { words, isOpen: false }
  const kept = all.flatMap((one, at) => (out.includes(at) || at % 2 === 1 ? [] : [at === 0 ? one : `${out.includes(at - 2) ? ', ' : all[at - 1]!}${one}`]))
  return { words: kept.join(''), isOpen: !all.some((one, at) => isOne(at) && at > out.at(-1)! && isNamed(one, of)) }
}
/** "All of them." and "None.", to that. */
export const keepsAll = (heard: string): boolean => /^(?:(?:oh|well|keep|no|giữ|thôi|à) )*(?:all|every one|everything|tất cả|hết)(?: (?:of (?:it|them|those)|nine|đi|nhé|chúng|mấy cái đó))*(?: please)?$/u.test(plain(heard))
export const keepsNone = (heard: string): boolean => /^(?:(?:oh|well|no|thôi|à) )*(?:none|nothing|không (?:giữ )?cái nào(?: cả)?)(?: of (?:it|them|those))?(?: please)?$/u.test(plain(heard))
/** Words that name no part of anything: what is asked itself, all of it, or when. */
const NO_PART = new Set(`a an the my our your all any anything nothing none everything thing things stuff single one ones of it them that this these those to for at in on with and or but so please really just only ever never not no nope don t do does did is are be i we you me us
  want need like have let keep leave save spare stay stays alone touch delete remove erase clear drop throw wipe trash clean away out go gone publish post pay send lose move change mess okay ok thanks thank now yet today tonight tomorrow later soon before after until till this next week month year morning evening
  monday tuesday wednesday thursday friday saturday sunday photo photos picture pictures pics image images file files folder folders album albums still either whole entire there here right sure sorry actually
  không đừng chưa thôi khỏi xóa xoá gỡ bỏ dọn đụng chạm vào gì cả hết nào cái con tấm mấy những các giữ để lại nguyên yên đó này ấy kia của mình tôi anh em chị nó chúng nhé nha ạ đi nữa thì là mà và ảnh hình thư mục tệp file hôm nay mai tuần này sau trước bây giờ lúc được muốn cần đăng trả gửi tất toàn bộ đâu`.split(/\s+/u))
/** [words] name something that is less than [of]: "not the wedding", "just the ski trip", and not "don't delete my photos". */
export function namesPart(words: string, of: string): boolean {
  const its = new Set(plain(of).split(' '))
  return plain(words).split(' ').some((word) => word !== '' && !NO_PART.has(word) && !its.has(word) && !its.has(`${word}s`) && !its.has(word.replace(/s$/u, '')))
}
/** What they say to "Which ones should stay?", as it stands behind the order: "but keep the wedding" of "The wedding.". Undefined: it names none. */
export function keptOf(heard: string, of: string, tongue: Tongue): string | undefined {
  const said = behindAnswer(heard).trim().replace(/[\s.!…]+$/u, '').replace(/,? (?:please|thanks|thank you|nhé|nha|ạ)$/iu, ''), isVi = tongue === 'vi'
  if (said === '' || isYesOrNo(heard) || isQuestion(heard) || isWait(heard) || doubts(heard) || isOfDay(said, of) || keepsAll(heard) || keepsNone(heard) || namesNoPart(said, of)) return undefined
  // "Only the ski trip can go."
  const goes = REMOVES.test(plain(of)) ? /^(?:(?:only|just) )?(.+?) (?:can|may|could|should) go$/iu.exec(said)?.[1] : undefined
  if (goes !== undefined) return `but only ${lowered(goes)}`
  if (staysOf(said, of) === 'part' || limitsIt(said) || notThose(said, of)) return lowered(said)
  if (IS_TALK.test(plain(said)) || staysOf(said, of) !== undefined || isOrder(said) || REMOVES.test(plain(said))) return undefined
  const its = lowered(said).replace(isVi ? /^\p{Lu}(?=\p{Ll}* \p{Ll})/u : /^(?:Those|These|This|That|All)(?= )/u, (one) => one.toLowerCase())
  return `${isVi ? 'nhưng' : 'but'} ${REMOVES.test(plain(of)) ? (isVi ? 'giữ' : 'keep') : isVi ? 'không có' : 'without'} ${its}`
}
/** "Delete the others.", "mấy tấm khác thì bỏ hết": which those are says only what stays. "The other folder" is one, and "mấy tấm kia" may be just those. */
const REST = /(?:^| )(?:the rest|(?:the |all |these |those )+(?:others|other (?:ones|\d+|two|three|four|five|six|seven|eight|nine|ten|\p{L}+s)|remaining(?: \p{L}+)?)|(?:everything|anything|all) else|(?:mấy|những|các|phần|đống|mọi) (?:\p{L}+ ){0,3}khác|còn lại)(?= |$)/u
const GOES = /(?:^| )(?:get rid of|(?:can|may|could|should|must|to)(?: all| now| too)? go|goes|go away|be gone|vứt|cho đi)(?= |$)/u
/** Words in which something is said to stay: "but keep the map", "không xóa ảnh cưới". */
const SPARES = /(?:^| )(?:but|except|excluding|keep|keeps|keeping|leave|leaving|spare|save|without|not|don t|doesn t|never|stay|stays|need|needs|wants|apart from|aside from|other than|than|nhưng|trừ|giữ|chừa|để lại|đừng|không|còn cần|cần|ngoài)(?= |$)/u
const clauses = (words: string): string[] => words.split(/[,.;:!?…]+|\s+(?=(?:but|and|then|except|apart|aside|other than|nhưng|và|còn|rồi|trừ|ngoài)\s)/iu).map((one) => one.trim()).filter(Boolean)
/** "Don't delete the wedding pictures, mum needs them.": a thing is named there, and is to stay. */
export const saysStays = (words: string): boolean => clauses(words).some((one) => { const own = plain(one).replace(REST, ' '); return SPARES.test(own) && namesPart(own.replace(SPARES, ' '), '') })
/** [words] take away what is left beside something, and name nothing that stays: a yes to that would have the agent choose, or take all (2027-01-02). */
export const takesRest = (words: string): boolean => clauses(words).some((one) => REST.test(plain(one)) && (REMOVES.test(plain(one)) || GOES.test(plain(one)))) && !saysStays(words)
export const whatStays = (of: string, tongue: Tongue): string => whatStaysSaid(REMOVES.test(plain(of)), tongue)
