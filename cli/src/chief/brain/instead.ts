/**
 * "No, 60.", straight to "Pay the bill of 80 euros?": a no that says what they want instead is a yes to it with something else in it, and as weighty as that is. "No, too early.", "No, ask Dana
 * first." and "No, keep them." say why, or what comes before it, and are a no: those go as they are. In English whatever is none of these counts.
 */
import { isNo, isQuestion, onlyWhen, plain, saysWhen } from './heard.js'
import { isResting } from './lasting.js'
import { narrows } from './narrows.js'

/** What nobody means anything by: "No, uh, 60.", "No, wait, 60.", "No, about 60." */
const FILLS = /^(?:(?:uh|um|uhm|er|erm|hmm?|ah|oh|well|so|wait(?! (?:for|until|till) )|sorry|actually|rather|please|like|about|i think|i d say|let s (?:do|say|pay)|make it|it s|it is|i said|i meant|i mean|we ll|i want to|i d like to|ờ|ừm|à|ừ|thì|chắc|khoan)(?= ) )*/u
/** What has to come before it, or is not so: a no, whatever it names. "The first 50." is some of them. */
const BEFORE = /^(?!.*(?:^| )(?:the|only|just|not) first(?: |$)).* (?:first|trước|đã|cái đã)$/u, NOT = /^(?:still |just |it s |that s |they re |he s |she s |(?:it|that|this|they|those) (?:is|are|was|were)n t )*(?:not |(?<=n t ))(?!.*(?: ones?$|\d| s (?:\p{L}+)$| s$))/u
const AS_IT_IS = /^(?:cứ )?giữ (?:nguyên|hết|cả|tất cả|đó|đấy)(?= |$)/u
const IT_WAS = /^(?:it|that|this|he|she|they|we|you|i) (?:was|were|got|gave|had|did|said|paid|agreed|never|already|can|cannot|will|still)(?= |$)|^(?:those|these|they) (?:are|were|look|belong|have)(?= )|^(?:it|he|she) (?!s )\p{L}+s(?= )| rồi$/u
/** To whom, from where, with what, when. "For now.", "on no account", "in a minute" and "by myself" name none of it. */
const TO = /^(?:(?:only|just|chỉ) )?(?:to|from|by|in|with|without|on|at|for|after|before|until|during|except|minus|cho|từ|bằng|qua|sau|trừ) (?!(?:now|once|no|nobody|all|least|most|be|heaven|heavens|god|goodness|sure|certain|real|me|my own|myself|hold|second|the contrary|the third|the last time|it|that|this|them|case|later|safety|privacy|good|fun|the love|the moment|the time|a (?:minute|moment|second|sec|bit|while|start|change)|fact|general|principle|yên|tôi|anh|em|con|từ|chắc|mọi giá|lẽ)(?= |$))(?!.* reasons?$)[\p{L}\d]+/u
/** Begins as those do, and names nothing: "for now", "by myself", "in that state". */
const IDIOM = { test: (said: string): boolean => /^(?:(?:only|just) )?(?:to|from|by|in|with|without|on|at|for|after|before|until|during|except|minus)(?= )/u.test(said) && !TO.test(said) }
/** Which: "the regulars", "just the duplicates", "Dana's", "duplicates only", "Dana and Marco", "everyone but Marco". */
const THOSE = /^(?:(?:only|just|chỉ) )?(?:the|these|those|mấy|những) (?!(?:hell|same|end)(?= |$))\p{L}+(?: \p{L}+){0,2}$/u, OWNED = /^(?:(?:only|just) )?(?!(?:for|in|on|to|at|by|it|that|this|he|she|there|here|what|who|how|where|let|everything|everyone|everybody|nothing|nobody|one) )\p{L}+(?: \p{L}+)? s(?: \p{L}+)?$/u, ONLY = /^(?!(?:for|if|when) )\p{L}+(?: \p{L}+){0,3} (?:only|thôi)$/u
const ALL_BUT = /^(?:everyone|everybody|everything|all|tất cả|mọi người) (?:but|except|before|after|from|trừ) \p{L}+/u, NAMES = /^\p{Lu}\p{L}+ (?:and|or|với|và) \p{Lu}\p{L}+[.!]*$/u
/** A sentence of its own, that tells how things are: "the sink still leaks", "those matter". */
const TELLS = /(?:^| )(?:is|are|was|were|has|have|had|does|do|did|can|will|would|needs?|stays?|looks?|already|still|never|always|said|says|loves?|likes?|wants?|matters?|thinks?|knows?|hates?|works|uses?|comes?|came|goes|went|got|costs?|pays|owes?|broke|breaks|leaks?|stinks|sucks|drips|(?:dis)?agrees?|it|them|no|rồi|đã|đang|chưa|là|cần|còn|thích|muốn)(?= |$)|^the \p{L}+ \p{L}+ed$/u
/** The act itself, of something else: "pay 60", "send it to the regulars". Nothing but the act: "pay it", "delete them now". */
const ACTS = /^(?:pay|send|e?mail|post|publish|transfer|give|delete|remove|clear|archive|share|gửi|trả|xo[áa]|xóa|đăng|chuyển) /u, BARE = /^(?:it|them|him|her|that|this|those|these|all|now|please|me|us|đi|nó|hết|luôn|ngay|nhé|nha|rồi|not|nothing|no|none|never)(?: |$)/u, THAT = /^(?:it|them|him|her|that|those|these|nó) /u
/** Another sum, where one was asked about. "Two weeks ago." and "in 2024" are none. */
const SUM = /(?:^| )(?:\d[\d .]*|twelve|fifteen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|(?:a |\p{L}+ )?(?:hundred|thousand)|half|một nửa|\p{L}+ (?:trăm|mươi|chục|nghìn|ngàn|triệu)|(?:two|three|four|five|six|seven|eight|nine|ten) (?!of |reasons|things|people|times|days?|weeks?|months?|years?|hours?|minutes?)\p{L}+|(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười) (?:ký|kí|cân|bao|cái|tấm|hộp|thùng|chai|gói|con|quyển|bản|bịch|ly))(?= |$)(?! ?(?:days?|weeks?|months?|years?|hours?|minutes?|am|pm|o clock|percent sure|ngày|tuần|tháng|năm|giờ|phút)(?: |$))/u, HAS_SUM = /\d|hundred|thousand|trăm|nghìn|triệu/u
const ONLY_SUM = /^(?:\d[\d .]*|(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\p{L}+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mươi|lăm|trăm|nghìn|ngàn|triệu)(?: |$))+)\s*(?:euros?|dollars?|pounds?|bucks|percent|đồng|đô|k)?$/u
/** What a reason, a refusal, or something before it begins with. Whatever else stands behind the no is what they want instead: "store credit", "exchange it", "through PayPal". */
const REASON = /^(?:(?:just|only) )?(?:too|so|way|much|many|not|never|no|none|nobody|nothing|absolutely|definitely|certainly|probably|maybe|really|already|still|(?!(?:month|week|dai|year|ear|fami)ly)\p{L}+ly|of course|all (?:good|fine|right|done|set|clear)|good|bad|wrong|terrible|awful|stupid|silly|very|pretty|quite|kind of|same|god|hell|sounds?|feels?|seems?|smells?|\p{L}+ (?:hasn|haven|isn|aren|wasn|didn|doesn|won|can|couldn) t|hang on|hold on|(?:one|a|just a|another) (?:moment|sec|second|minute)|worries|deal|clue|period|full stop|end of|case closed|cheers|ta|mate|boss|guys|man|buddy|hmm+|eh|ha(?:ha)+|damn|ouch|wow|amen|thanks?|please|sir|dear|chief|sorry|next(?= (?:one|question|topic|please)|$)|go|back to|enough|joking|kidding|checking|asking|looking|curious|because|since|if|unless|whatever(?= you|$)|why|how|who|what|when|where|which|are|is|am|do|does|did|don t|have|has|i|we|he|she|they|it|that s?|this|there|you|some(?:one|body)|both|over|on (?:hold|second)|a (?:bad|terrible|stupid|silly|waste|joke|mistake|shame|pity|scam|rip|disaster|bit|little|lot)|my (?:mistake|fault|bad)|under no|as (?:i|if|we|you|usual|always)|ask|tell|show|check|let|call|phone|talk|speak|read|look|see|wait|hold|leave|keep|stop|cancel|forget|scratch|skip|drop it|give (?:me|it|us)|give \p{L}+ (?:a|an|another|some|more|one more) (?:\p{L}+ )?(?:weeks?|days?|minutes?|moment|time|chance|bit|while)|(?:my|our|his|her|their|the) \p{L}+ (?:\p{L}+n t|starts?|ends?|arrives?|fails?|leaves?|sounds?|works?|wants?|stinks|sucks|drips|leaks|belongs?|never|goes?|moved?)|\p{L}+ (?:starts?|fails?|arrives?|sounds?)|think|find|remind|listen|carry on|come on|out of|hands off|write to|in the end)(?= |$)|(?: |^)(?:ideas?|mistake|nonsense|joke|problem|reasons?|sense|fault|point|rush|hurry|chance|heavens?|yet|either)$/u
/** "Marco pays him." tells, "Marco's" and "Marco and Dana" do not. "The first" of a sentence has its capital anyway. */
const DOES = /^\p{Lu}\p{L}+ (?!and |or )(?:\p{L}+(?:s|ed)|set|saw|paid|sent|did|got|told|made|took|gave)(?= |[.!]*$)/u
/** One word that says why: "risky", "broken". */
const HOW = /^(?!money|copy|weekly|monthly|daily|yearly|monday|friday)\p{L}*(?:y|ous|less|ful|ble|ive|ed|ing|ant|ent)$|^(?:late|dumb|mad|spam|cheap|broken|fake|rubbish|garbage|zero|private|nah|nope|yep|ok|okay|next|later|tôi)$/u
const REASON_VI = /^(?:(?:thôi|thì|mà|vì|tại) )*(?:anh|em|chị|tôi|mình|bọn|tụi|nó|họ|ai|con|cô|chú|bác|để|giữ|khoan|đợi|chờ|hỏi|xem|coi|kiểm tra|gọi|nói|bảo|nhắn|đưa|bỏ|dừng|hủy|huỷ|nghe|đọc|nghĩ|từ từ|cho chắc|bằng mọi giá|cho xong|cảm ơn|cám ơn|đừng|chưa|khỏi|không|chẳng|sai|hỏng|dở|xấu|sớm|muộn|đắt|mắc|vô lý|bậy|kỳ|tiếc|nhầm|hôm qua|vì|tại|nếu|sao|gì|thế|vậy|ừ|tốt|thật|chắc|lạ|chết|trời|ok)(?= |$)|(?: |^)(?:rồi|quá|đã|cần|còn|thích|muốn|chưa|đang|sai|hỏng|hư|mà|là|có|không|được|bị|vẫn|sẽ|phải|thật|đâu|gì|sao|nào|đắt|mắc|lắm|nữa|cả|hết|đi)(?= |$)/u
const LATER = /^(?:(?:only|just|chỉ) )?(?:tonight|this (?:evening|afternoon|weekend)|later today|tối nay|chiều nay|cuối (?:tháng|tuần|ngày))(?= |$)/u

const KEEPS = /^(?:just |only |cứ |chỉ )*(?:keep|leave|giữ|để)(?: (?:it|them|at|on|with|all|the|nguyên|đủ|cả))* (?=\S)/u
/** The numbers in [text], each whole: "mười" is none of "mười hai". */
const counts = (text: string): string[] => plain(text).split(' ').map((one) => (ONLY_SUM.test(one) ? one : ',')).join(' ').split(',').map((one) => one.trim()).filter(Boolean)
/** "No, keep twelve.", where twelve is what there is and the yes would cut it to six. To a yes that names no number they may keep some of them: that is something else. */
function keepsCount(said: string, asked: string, yes: string): boolean {
  const kept = said.replace(KEEPS, ''), [count, ...more] = counts(kept), its = counts(yes)
  return kept !== said && count !== undefined && !more.length && kept.startsWith(count) && kept.split(' ').length - count.split(' ').length < 3 && its.length > 0 && !its.includes(count) && counts(asked).includes(count)
}

/** [asked] with its answers, and [yes], the one that has it done. */
export function saysInstead(words: string, asked: string, yes: string): boolean {
  const heard = words.replace(/^\s*(?:(?:uh|um|er|oh|hmm?|well|ờ|à)(?=[\s,.…])[\s,.…]*)+/iu, '')
  const all = plain(heard), [, only = ''] = /^\s*(?:(?:no|nope|nah)\s+(?!way|need|problem|idea|one|more)|không\s+(?=\d))([^,.;–-]+)[.!\s]*$/iu.exec(heard) ?? [], [first = '', ...more] = heard.split(/[,.;–-]\s*/u)
  // "No the empty ones.": the recognizer leaves commas out. "Không trả 500." is a no to it all the same.
  const head = only ? 'no' : first, rest = only || more.join(' ').trim()
  // "60, not 80.", "Not 80, 60."
  if (/^(?:\D+ )?\d+(?: \p{L}+)? not \d|^not \d+ (?:\p{L}+ )?\d/u.test(all)) return narrows(heard, asked)
  // "60.", "Sixty euros.", "60 thôi." to a bill of 80: the bare sum went at once, and "No, 60." was read back (2027-01-01).
  const bare = all.replace(FILLS, '').replace(/^(?:just|only|chỉ) | (?:please|instead|only|then|thôi|nhé|nha|đi)$/gu, '')
  if (HAS_SUM.test(asked) && !isNo(head) && ONLY_SUM.test(bare)) return !isQuestion(heard) && !` ${plain(asked)} `.includes(` ${bare.replace(/ \p{L}+$/u, '')} `)
  if (!isNo(head) || rest === '' || isQuestion(heard)) return false
  const said = plain(rest).replace(FILLS, ''), size = said.split(' ').length
  if (keepsCount(said, asked, yes)) return false
  // "No, leave the weddings." spares some. "Leave the photos." spares them all.
  const spared = /^leave (?!it|them|that|this|those|these|everything|all|me|us)(?:the |my |our )?(\p{L}+)$/u.exec(said)?.[1]
  if (spared && !plain(asked).includes(spared)) return true
  // "No, use the other card.", "Không, trả một nửa trước."
  if (/^use (?!it|them|that|this)/u.test(said) || /(?:^| )(?:một nửa|phân nửa)(?= |$)/u.test(said)) return true
  if (BEFORE.test(said) || NOT.test(said) || IT_WAS.test(said) || (isResting(said) && (AS_IT_IS.test(said) || !narrows(said, asked)))) return false
  if (HAS_SUM.test(asked) && SUM.test(said) && size < 7) return !/(?:^| )(?:was|were|had|did|got|gave|paid|agreed|said|too|crazy|is(?! (?:enough|fine|plenty|ok|okay|better|right)(?: |$))|enough of|quá|19\d\d|20\d\d)(?= |$)/u.test(said)
  if (/^(?:once|as soon as|not until|when(?! (?:i|you) )) \S/u.test(said)) return true
  if (TELLS.test(said) && THOSE.test(said)) return false
  if (narrows(heard, asked) || narrows(said, asked) || LATER.test(said)) return true
  if (size < 5 && !/(?:^| )(?:i|we|he|she|they|it|tôi|anh|em|con)(?= )/u.test(said) && said.split(' ').some((_, at, words) => at < 3 && saysWhen(words.slice(0, at + 1).join(' ').replace(/^để /u, '')))) return true
  const led = said.replace(/^(?:just|only|chỉ) /u, ''), [verb = '', ...of] = led.split(' ')
  const act = plain(yes.replace(/^(?:yes|có|ừ)(?=\W|$)[\s,.:–-]*/iu, '') || asked.split(/(?<=[.!?])\s+/u).findLast((one) => one.endsWith('?')) || '').split(' ')
  if (of.length && (ACTS.test(led) || act.includes(verb))) {
    const what = of.join(' '), behind = THAT.test(what) ? of.slice(1).join(' ').replace(/^(?:off|on|out|up|down|away|over) (?!the |my )/u, '') : ''
    if (!BARE.test(what) || (behind && (TO.test(behind) || onlyWhen(behind)))) return true
  }
  const does = said.replace(/^(\p{L}+) (?:it|them|him|her)(?= |$)/u, '$1').replace(/ of (?:it|them|those|that)$/u, '')
  if (!/[^\u0000-\u007f’]/u.test(rest) && size < 8 && !/^(?:it|that|this)(?: i)? s /u.test(plain(rest)) && ![TELLS.test(does), REASON.test(said), DOES.test(rest), IDIOM.test(said), size === 1 && HOW.test(said)].some(Boolean)) return true
  if (/[^\u0000-\u007f’]/u.test(heard) && size > 1 && size < 7 && !REASON_VI.test(said) && !TELLS_VI.test(said) && !IDIOM.test(said)) return true
  return NAMES.test(rest) || /^(?:(?:just|only) )?to (?:me|us)$/u.test(said) || ALL_BUT.test(said) || (!TELLS.test(said) && (TO.test(said) || THOSE.test(said) || OWNED.test(said) || ONLY.test(said)))
}
/** Behind a no they may want it all the same: "No, go ahead.", "No, wait, pay it." */
const WANTS_IT = /^(?:(?:just|please|well|okay|ok|wait|cứ|thôi|thì) )*(?:yes|yeah|yep|sure|do(?: (?:it|that|so))?|go(?: (?:ahead|for it|on|now))?|all good|fine|(?:it s|that s|i m) (?:fine|okay|ok|good|all right|right)|okay|ok|(?:it |that )?(?:looks|sounds) (?:good|great|fine|perfect|right)|(?:i m )?happy with (?:it|them|that)|(?:put|post|send) (?:it|them) (?:up|out|on)|thanh toán (?:đi|luôn|ngay)(?: .*)?|làm (?:đi|luôn))(?= |$)|^(?:ừ|có|được|đồng ý)(?: (?:đi|rồi|em|nha|nhé|mà|chứ))?$/u
const UNSURE = /(?:^| )(?:not sure|don t know(?! (?:who|them|him|her|that|this|the))|maybe|perhaps|không chắc|không biết(?! ai)|chắc là|hay là)(?= |$)/u
const AFTER_NO = /^\s*(?:(?:uh|um|er|oh|hmm?|well|ờ|à)[\s,.…]+)*(?:(?:no|nope|nah)(?: (?:thanks|thank you|way|please|problem|worries))?|không(?: (?:được|cần|đâu))?|khoan|đừng)\s*[,.!–-]\s*(\S[^]*)$/iu
/** "cái này lừa đảo đấy", "ảnh của vợ anh", "công ty trả khoản đó": it tells something of the thing. */
const TELLS_VI = / (?:đấy|đó|lắm|đâu|rồi|mà)$|^(?:cái|khoản|món) (?:này|đó|kia|ấy) | của (?:anh|em|chị|tôi|mình|mẹ|ba|bố|vợ|chồng|con|họ|công ty|người khác)(?: |$)|(?:^| )(?:riêng|lừa|lừa đảo)(?= |$)/u
/** "No, it's fine, send it.", "Không, em trả luôn đi.": the act stands behind their no, and is neither done, nor not to be, nor theirs to do. */
export function wantsIt(heard: string, yes: string): boolean {
  const [, rest = ''] = AFTER_NO.exec(heard) ?? [], [act] = plain(yes.replace(/^(?:yes|có|ừ)(?=\W|$)[\s,.:–-]*/iu, '')).split(' ')
  const act_ = /^(?:delete|remove|clear|wipe|erase)$/u.test(act ?? '') ? '(?:delete|remove|clear|wipe|erase)' : act
  const does = act ? new RegExp(`(?:^|(?:^| )(?:do|just|please|you|to|and|then|cứ|em|thì) |^(?:\\p{L}+ ){0,2}(?=${act_} (?:luôn|đi)))${act_}(?= (?:it|them|him|her|that|all|now|luôn|đi|hết|nó|nha|nhé)(?: |$)|$)`, 'u') : undefined
  // To a delete, that they need it no more is no reason against it.
  const isDone = /^(?:delete|remove|clear|wipe|erase|xo[áa]|xóa|dọn|bỏ)$/u.test(act ?? '') && /(?:^| )(?:(?:don t|do not|no longer) (?:need|want|use)|(?:i m|we re) (?:done|finished|through) with|không (?:cần|dùng|xài|giữ))(?= |$)/u.test(plain(rest))
  return !isQuestion(heard) && (isDone || rest.split(/[,.;!…]+\s*|\s(?=(?:but|nhưng) )/u).map(plain).some((one) => WANTS_IT.test(one) || (does?.test(one) === true && !/(?:^| )(?:rồi|already|not|never|\p{L}+n t|đừng|chưa|không|my\p{L}*sel\p{L}+|ourselves|tự)(?= |$)/u.test(one))))
}
/** "No, I still need them.", "Không, anh trả rồi.": a no with its reason. Neither a yes to it nor something else instead, and nothing to ask them about. */
export function refuses(heard: string, asked: string, yes: string): boolean {
  // "Không, anh có đặt đâu." is none, whatever its "có" makes of it.
  return AFTER_NO.test(heard) && (!isQuestion(heard) || / đâu\s*[.!]*$/u.test(heard)) && !UNSURE.test(plain(heard)) && !saysInstead(heard, asked, yes) && !wantsIt(heard, yes)
}
