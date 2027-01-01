/**
 * Whether what they say narrows the thing that is asked about: "only the ones from May", "not Dana's", "No, 60.", "Tomorrow morning.", "Can it go on Monday?". What cannot be
 * taken back never goes without that. "I'm not sure yet.", "I just had lunch." and "That's not bad." narrow nothing: a delete was asked about without end behind them (2027-01-01).
 */
import { isNo, isQuestion, onlyWhen, plain, saysWhen, shares } from './heard.js'

/** Which of them: "only the first two", "I mean the ones from June". "The game last night" and "the last bus" are none of them, and "the last one was funny" tells of one. */
const MANY = '(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|few|half|one|ones|hai|ba|bốn|năm|mấy)'
const WHICH = new RegExp(`(?:^| )(?:(?:the|not|except|but|those|these|chỉ|trừ) (?:\\p{L}+ ){0,2}ones?|(?:only|just) (?:(?!one )\\p{L}+ ){0,2}ones?|(?:the|only|just|not|except|but) (?:the )?(?:first|last)(?: ${MANY})*(?= (?:of|from|in|on|with|please|only)(?: |$)|$)|(?:the|only|just|not|except|but) (?:the )?half(?= of |$)|(?:chỉ|trừ) (?:mấy |những |các )?(?:cái|dòng|bản))(?= |$)(?!(?: ones?)? (?:is|was|are|were|s|looks?|sounds?|second|minute|moment|more|thing|day|question) )(?!(?: ones?)? (?:second|minute|moment|thing|day|question)$)`, 'u')
/** They tell of them, and want nothing of it: "She took the blue one.", "The one on TV was great." "I only want the ones from May" does. */
const WANTS = /^(?:(?:yes|no|but|and|so|well|sorry) )*(?:(?:maybe|perhaps) (?:i |we |you )?(?:only|just|not|keep|the)|let s (?:only|just|not|keep|leave|do|take)|(?:i (?:think|guess|d say) )?(?:i|we|you|it s) (?:think |guess )?(?:d like |(?:(?:can|could|should|may|must|would|d|ll|have to|need to) )?(?:only|just|really|rather|mean|meant|want|wanted|need|said|prefer|keep|leave|not|delete|remove|pay|publish)(?= )))/u, TELLS = /^(?!(?:(?:yes|no|but|and|so) )*(?:the|those|these) (?:\p{L}+ ){0,2}ones? (?!on |in |at |from |of |with )\p{L}+ \p{L}+$)(?:(?:yes|no|but|and|so|well|oh) )*(?:the|those|these) (?!.*(?:^| )(?:that|which|who) ).*(?:^| )(?:is|was|are|were|had|has|got|did|said|goes|went|go|came|won|works?|looks?|sounds?)(?= |$)/u
/** Of what is asked only this wants something: "Can we only take the ones from May?". "Did you watch the game last night?" does not. */
const ASKS_FOR = /^(?:(?:and|but|so|yes|no|ok|okay) )*(?!(?:can|could|may) i (?:have|get|eat|take|see|watch|try) )(?:(?:can|could|should|would|shouldn|couldn|can|wouldn)(?: t)?|shall|may|might|what about|how about|what if|why not|why don t we|do (?:we|you) (?:only|want|just)|is it (?:ok|okay|fine|possible|all right|alright) (?:if|to)|do you mind|would you mind|aren t we|do we have to)(?= )/u
const HALF = /^(?:(?:no|yes|only|just|but|make it|pay|delete|do) )*half(?: of (?:it|them|that))?$/u
/** "My wife took the last one.", "Grab the big one for me." and "The new one broke." have such a one in them, and are of none of these: May was gone for the first (2027-01-01). Only
 *  what is plainly that is left out: a limit that is lost is worse than small talk that is read back. */
const DID = /(?:^| )(?:took|had|has|got|ate|saw|bought|lost|found|made|broke|came|went|missed|finished|wants|likes|loves|(?<!^(?:.* )?(?:i|we|you)(?: (?:only|just|really|do|don t|still))* )want)(?= |$)/u, MEANS = /(?:^| )(?:to|only|just) (?:keep|save|spare|skip|leave|delete|remove|pay|publish|send|hide|archive|do)(?= |$)/u
const HANDS = /^(?:(?:yes|no|but|and|so|well|please|just|can you|could you|will you) )*(?:grab|eat|drink|try|pass|hand|give|bring|buy|fetch|show|take(?! .*ones(?: |$))|get(?! rid ))(?= )|(?:^| )me (?=the )|(?:^| )for me(?: please)?$/u, TOLD = /^(?:broke|fell|died|arrived|failed|ended|finished|started|stopped|came|went|leaked|melted|cracked|burned)(?= |$)/u
/** "I was thinking only the last two." */
const LIMITS = /^i (?:was|am|m) (?:thinking|saying|hoping|meaning) (?:of )?(?:only|just)(?= )/u
const isPick = (said: string): boolean => {
  const at = WHICH.exec(said), head = said.slice(0, at?.index ?? 0)
  return at !== null && !TOLD.test(said.slice(at.index + at[0].length).trim()) && !HANDS.test(said) && (!DID.test(head) || MEANS.test(`${head} `))
}
/** "Keep Dana's.", "Can you leave out the newest?", "Everything but the newest." "Keep them." is their no. */
const NOT_ALL = /^(?:(?:yes|no|but|and|please|can we|could we|can you|could you) )*(?:not all(?: of (?:it|them|those|these))?|leave (?!(?:it|them|that|this|me) out).+ out)$/u
const SPARES = /^(?:(?:yes|no|but|and|please|just|can you|could you|can we|could we|let s|is it (?:ok|okay|possible) to|(?:do|would) you mind|aren t we) )*(?:(?:keep(?:ing)?|leave out|skip|spare|(?:don t|do not) (?:delete|remove|pay|publish|send|touch))|(?:everything|all|all of them|all of it) (?:but|except)|(?:giữ|chừa|bỏ qua|đừng xo[áa]|đừng xóa)(?: lại)?) (?!(?:it|them|that|this|those|these|all|both|everything|going|on|me|up|in|lại|nó|hết|yet|now|please|anything|you|calm|quiet)(?= |$))\p{L}/u
/** "Maybe leave the newest.", "Shouldn't the wedding stay?", "The wedding stays.", "Mấy tấm mờ thôi." Who can stay with them is somebody of theirs. */
const STAYS = /^(?:(?:yes|no|but|and|maybe|perhaps|please|just) )*(?:leave (?:(?:the|my|our|those|these) )?(?:\p{L}+ )?(?:newest|latest|oldest|biggest|smallest|(?:last|first)(?: \p{L}+)?|rest|\p{L}+ (?:s|ones?))(?: (?:in|alone|there|out|please))?|(?:(?:should|shouldn|can|can t|could|couldn)(?: t)? )?(?:the|those|these|\p{L}+ s) (?:\p{L}+ ){0,4}?(?:(?:should|must|can|has to|have to|needs? to) )?(?:stays?|be kept|remains?)(?: please)?|(?:(?:ừ|không|à|có) )*(?:mấy|những|các|riêng) (?!giờ|bữa|hôm|người|đứa)\p{L}+ .*thôi(?: (?:nhé|nha|ạ))?)$/u
/** It is of them, of the day, or of what was just said. */
const CHAT = /^(?:(?:oh|well|hmm?|but|and|so|yeah|yes|no) )*(?:i|i m|it s|it is|it was|that s|that is|that was|this is|we|we re|you|you re|he|he s|she|she s|they|they re|there|there s|who|why|what|how|let|let s|maybe|perhaps) /u
const LED = /(?:^| )(?:only|except|without|not|chỉ|trừ) (.+)$/u, FOR = /^(?!at all(?: |$))(?:for|to|in|from|on|at|cho|ở|từ|của|tháng|ngày) /u
const OWNS = /(?:^| )(?:only|just|except|without|not|but) (?!(?:it|that|this|he|she|there|here|what|who|how|where|let) )\p{L}+ s(?= |$)/u, NAMES = /(?:^|\s)(?:only|just|except|without|not)\s+(?:for\s+|to\s+)?(?!I(?:\s|['’]))\p{Lu}\p{L}+/iu
/** "No pictures.", "No photo.", "No ads or prices.": what a post or a bill can go without. "No dinner." is none, so one of a thing is only what is named here. */
const A_PART = '(?:\\p{L}+[^\\Ws]s|photo|picture|image|video|clip|logo|link|price|map|title|caption|headline|music|tip|discount|attachment|signature|footer|header|banner|badge|button|form|table|chart|watermark|ad|advert|hashtag|emoji|quote|cover)'
export const PARTS = `(?:(?:an?|any) )?(?!(?:news|gas|bus|always|yes|this)(?= |$))${A_PART}(?:,? (?:or|and|nor) (?:(?:no|not|without) )?${A_PART})?(?: (?:on|in|with) (?:it|this|them))?`
/** "Not the pictures.", "No comments.", "Only the text.": right behind what was read back, or behind their yes to it, it is a part of it, though no word of the question has it. */
const LED_BY = '(?:(?:yes|yeah|yep|ok|okay|sure|no|but|and|please|just) )*'
const PART = new RegExp(`^${LED_BY}(?:(?:not|without|except|minus|only|just) (?:the|any|our|my|his|her|their|those|these|\\p{L}+ s) (?:\\p{L}+ ){0,2}\\p{L}+|(?:not|without|except|minus|no) ${PARTS}|trừ (?:mấy|các|những|phần|cái) .+)(?: please)?$`, 'u'), NONE = new RegExp(`^${LED_BY}no ${PARTS}(?: please)?$`, 'u')
/** "Not my problem.", "No worries.", "Just the wind." */
const SAYING = / (?:(?:days?|times?|points?|ends?|problems?|faults?|cases?|ways?|moments?|kinds?|places?|reasons?|business|questions?|things?|plans?|issues?|ideas?|chances?|doubts?|worries|thanks|regrets)(?= |$)|(?:best|worst|same|usual|wind|again|world|\p{L}+ of us)$)/u
/** "Only the text.", and not "only the first two", which is so many of them. */
export const isPart = (words: string): boolean => { const said = plain(words); return PART.test(said) && !SAYING.test(said) && !WHICH.test(said) }
/** "No photo." leaves one out. "No, June." takes the place of what was said. */
export const isNone = (words: string): boolean => { const said = plain(words); return NONE.test(said) && !SAYING.test(said) }
/** A no that goes on to something else than what they want instead. */
const NO_MORE = /^(?:keep|too|wait|thanks|thank you|not|don t|do not|never|stop|leave|forget|hold|let|i|maybe|later|sorry|nothing|way|idea|no|that|it|please|khoan|đừng|thôi|để)(?= |$)/u
const NOW = /^(?:.* )?(?:now|today|tonight|bây giờ|hôm nay|tối nay)$/u

/** So much, where a sum or a number was asked about: "No, 60.", "Fifty dollars.", "Could it be 50 instead?". "Dinner at 7." is none. */
const NUMBER = '(?:\\d[\\d .]*|(?:twen|thir|for|fif|six|seven|eigh|nine)ty(?: (?:one|two|three|four|five|six|seven|eight|nine))?|ten|(?:a|one|two|three|four|five) hundred|\\p{L}+ mươi)', LEAD = '(?:(?:yes|no|nope|but|only|just|not|make it|say|pay|rather|chỉ|không) )*'
const SO_MUCH = new RegExp(`^${LEAD}${NUMBER}(?: \\p{L}+)?(?: (?:only|instead|then|please|thôi))*$|^(?:can|could|should) (?:it|we|you|that) (?:be|make it|pay|do) ${NUMBER}(?= |$)`, 'u'), IN_ALL = new RegExp(`(?:^| )(?:${NUMBER} not|not ${NUMBER}|(?:more|less|over|under) than|at most|no more than|up to) ${NUMBER}(?= |$)|^${LEAD}(?:the first )?(?:${NUMBER}|two|three|four|five|six|seven|eight|nine) of (?:them|those|these)$`, 'u'), HAS_NUMBER = new RegExp(`(?:^| )${NUMBER}(?= |$)`, 'u')
/** "Can it go on Monday?", "Could you do that tomorrow?", "Is Monday okay?": they ask, and want it then. "Can we talk tomorrow?" is of them. */
const wantsThen = (said: string, of: string): boolean => {
  if (NOW.test(said)) return false
  const is = (/^(?:is|would) (.+?) (?:be )?(?:ok|okay|fine|alright|all right|possible|good|better)$/u.exec(said) ?? /^(?:what|how) about (.+)$/u.exec(said))?.[1]
  if (is !== undefined) return saysWhen(is)
  const [, who = '', what = ''] = /(?:^| )(?:talk|speak|discuss|decide|meet|call)(?= |$)/u.test(said) ? [] : /^(?:can|could|should|may|might|what if) (it|they|that|this|we|you|i) (.+)$/u.exec(said) ?? [], own = what.split(' ')
  return (!/^(?:we|you|i)$/u.test(who) || /(?:^| )(?:it|that|this|them|those|these)(?= )/u.test(what) || shares(what, of)) && own.slice(0, 5).some((_, at) => saysWhen(own.slice(at).join(' ')))
}
/** "Vợ anh muốn giữ hai cái đầu." */
const WANTS_KEPT = /^(?!.*(?:không|chẳng|chưa|đừng) )(?:\p{L}+ ){1,3}(?:muốn|nên|phải) (?=(?:giữ|chừa) (?:lại )?(?:(?:mấy|những|các|một|hai|ba|bốn|năm|\d+) )?(?:cái|dòng|tấm|bản) )/u
const ASKS = /^(?:(?:so|and|then|now|please|ok|okay),? )*(?:(?:shall|should|may|can|could|must) \p{L}+|(?:do you )?want (?:me|us) to|(?:do|would) you (?:want|like) (?:me |us )?to|is it (?:ok|okay|all right|alright|fine) (?:if (?:i|we)|to)) /iu
/** "I don't want to delete the last one.", "We can't delete Dana's." Of all of it the same is their no, and no limit. */
const NOT_WANTED = /^(?:(?:yes|no|but|and|well|sorry) )*(?:(?:nobody|no one) wants to|(?:\p{L}+ ){1,3}(?:(?:do|does|don|doesn) (?:not|t) want to|(?:can|should|shouldn) (?:not|t)|cannot)) (?=(?:delete|remove|pay|publish|send|lose) (?:.* )?(?:ones?|first|last|newest|latest|oldest|biggest|smallest|half|\p{L}+ s)(?: |$))/u
const SAID_FIRST = /^(?:(?:yes|yeah|yep|ok|okay|sure|please|and)[, ]+)*(?:(go ahead|go on|go for it)|(\p{L}+) (?:it|them|those|these|that)(?: all(?! (?:but|except) )| (?:all )?of (?:it|them))?|(\p{L}+)(?= (?:only|just) ))[,.;:]? +(?=but |(?:and )?(?:only|just|not|no|without|except|minus|keep|leave|skip|spare|save|(?:all|everything) (?:but|except)) )/iu
/** "Publish it, but no ads.", "Delete them, but keep the first two.": without the act that was asked about, which is their yes, it is how they want it. */
export function behindIts(heard: string, of: string): string {
  const said = SAID_FIRST.exec(heard.trim()), act = (said?.[2] ?? said?.[3])?.toLowerCase()
  // "Archive them, but keep the last one.", to "Delete them, or archive them?": that is another act, and theirs.
  const [first] = plain((of.match(/[^.?!]+\?/u)?.[0] ?? '').trim().replace(ASKS, '')).split(' ')
  return said && (act === undefined || act === 'do' || (act === first && !/^(?:keep|leave|save|hold|wait|skip|spare|i|the|it|a)$/u.test(act))) ? heard.trim().slice(said[0].length) : heard
}
/** [of] is what was asked, and [isBack]: it had been read back to them. */
export function narrows(words: string, of: string, isBack_ = false): boolean {
  const heard = behindIts(words, of), isBack = isBack_ || heard !== words
  // "Tell them to keep Dana's.": what they are told is what it is.
  const said = plain(heard).replace(/^(?:(?:please|and|but|yes|no) )*(?:tell|ask) \p{L}+ (?:to )?(?=\p{L})/u, '').replace(WANTS_KEPT, '').replace(NOT_WANTED, 'don t ')
  if (isQuestion(heard) && !ASKS_FOR.test(said) && !STAYS.test(said) && !wantsThen(said, of)) return false
  if (wantsThen(said, of) || (WHICH.test(said) && !/(?:^| )(?:only|just) one (?!of |from |in |on |with |for |please)/u.test(said) && !TELLS.test(said) && isPick(said) && (isQuestion(heard) || WANTS.test(said) || !CHAT.test(said) || LIMITS.test(said))) || HALF.test(said) || SPARES.test(said) || NOT_ALL.test(said) || STAYS.test(said) || (HAS_NUMBER.test(plain(of)) && (SO_MUCH.test(said) || IN_ALL.test(said)))) return true
  if (isQuestion(heard) || CHAT.test(said)) return false
  if (onlyWhen(heard) && !NOW.test(said)) return true
  const rest = LED.exec(said)?.[1], [head = '', ...more] = heard.split(/[,.;]\s*/u), instead = plain(more.join(' '))
  if (OWNS.test(said) || (rest !== undefined && (FOR.test(rest) || shares(rest, of))) || new RegExp(NAMES.source, 'u').test(heard.replace(/^\p{Lu}/u, (one) => one.toLowerCase()))) return true
  if ((isBack || /^(?:yes|yeah|yep|ok|okay|sure) but /u.test(said)) && PART.test(said) && !SAYING.test(said)) return true
  // "To the testers only."
  if (FOR.test(said) && /(?: only| thôi)$/u.test(said)) return true
  return isBack && isNo(head) && instead !== '' && instead.split(' ').length < 5 && !NO_MORE.test(instead)
}
/** "Garden has seen them all.", "Garden is done with them, so delete them.", "Garden xem hết rồi.": who looked, and that it is over. "Garden has seen two of them.", "Garden has gone." and "Garden hasn't seen them." are not. */
const OF_ALL = '(?:(?:at|over|through|it|them|those|these|that|all|of|the|everything|now|already|folders?|photos?|old|nine|\\d+|with) ?)*'
const WHO = '((?!(?:when|if|once|after|until|till|unless|before|as|while|whether|maybe|perhaps|khi|nếu|sau|đợi|chờ|lúc|bao) )\\p{L}+(?: \\p{L}+)??)', SO_GO = '(?:(?:(?:so|and|then|now|please|just|you can|we can|go ahead and) )*(?:go ahead|do it|(?:delete|remove|clear|erase|trash|pay|publish|send|post) (?:it|them|those|these)(?: all)?)(?: (?:now|please|then))*)?'
const HAS_LOOKED = new RegExp(`^(?:(?:yes|no|ok|okay|oh|well|and|but|so) )*${WHO} (?:(?:(?:has|have|s|ve) )?(?:(?:now|already|just|finally) )*(?:seen|saw|checked|reviewed|approved|looked|finished|(?:been|gone|went) (?:over|through))|(?:is|am|are|s|m|re) (?:(?:now|already|all) )*(?:done|finished|through))(?= |$) ?${OF_ALL}${SO_GO}$`
  + `|^(?:(?:ừ|ờ|vâng|à|thì) )*${WHO} (?:đã )?(?:xem|coi|kiểm tra|duyệt|đọc) (?:(?:hết|xong|qua|tất|cả|nó|chúng|cái|các|mấy|những|đó|này|thư|mục|ảnh|chín|\\d+) )*rồi(?: (?:nên |thì )?(?:xóa|xoá|gỡ|dọn|trả|đăng|gửi) (?:đi|hết|luôn))?$`, 'u')
/** Who has looked, as they said it. */
export const whoLooked = (heard: string): string | undefined => { const at = heard.includes('?') ? null : HAS_LOOKED.exec(plain(heard)); return at?.[1] ?? at?.[2] }
/** Nothing but that [who] is to look first: "Garden needs to see them first.", "Let Garden look at all of them." What [who] needs of them, or has to do with them, stays: "I need two of those." had gone with "I looked at them already." */
export const waitsForLook = (part: string, who: string): boolean => {
  const said = plain(part).replace(/^(?:(?:but|and|nhưng|mà|let|để) )+/u, '')
  return said.startsWith(`${who} `) && /^(?:(?:still|first|has|have|had better|must|needs?|should|ought|wants?|is|will|to|phải|cần|nên|muốn|còn|sẽ) )*(?:see|look|check|review|approve|read|go (?:over|through)|xem|coi|kiểm tra|duyệt|đọc)(?: (?:at|over|through|it|them|those|these|that|all|of|the|everything|folders?|photos?|old|nine|\d+|first|before that|hết|qua|lại|trước|đã|nó|chúng|cái|các|mấy|những|đó|này|thư|mục|ảnh|cũ|chín))*$/u.test(said.slice(who.length + 1))
}
/** "Site has seen them all.", "Garden hasn't seen them all.": told of somebody, and no word that all of it goes. */
const TELLS_OF_ONE = /^(?!(?:i|we|you|it|that|this|they|these|those) )(?:\p{L}+ ){1,2}(?:has|hasn t|have|haven t|had|hadn t|is|isn t|did|didn t|saw|s) /u
/** "Xóa hết mấy cái còn lại.", "Delete all the others.": that is what is left beside what they need, and no word for the whole. It had taken that back, and all nine were gone (2027-01-01). */
export const ofTheRest = (heard: string): boolean => /(?:^| )(?:còn lại|kia|(?:mấy|những|các|cái|phần|đống) (?:\p{L}+ ){0,3}khác|the rest|(?:the|those|these) other(?:s| ones| \p{L}+)?|remaining)(?= |$)/u.test(plain(heard))
/** "Delete all of them.": whatever they had said of some of them before is over. */
export const wantsAll = (heard: string): boolean => {
  const said = plain(heard)
  return !isQuestion(heard) && !TELLS_OF_ONE.test(said) && !(whoLooked(heard) !== undefined && !/(?:them|it|those|these) all$| (?:hết|tất cả)(?: đi| luôn)?$/u.test(said)) && !ofTheRest(heard) && !SPARES.test(said) && !CHAT.test(said) && !/(?:^| )(?:not|don t|never|forget|đừng|không)(?= )/u.test(said) && (/(?:^| )(?:all of (?:them|it|those|these)|them all|it all|all (?:the )?\d+|(?:tất cả|hết)(?= (?:đi|luôn|nha|nhé)|$))(?= |$)/u.test(said) || /^(?:(?:yes|no|just|please|delete|remove|clear|pay|publish|send|take|do|xo[áa]|xóa) )*(?:all|everything)(?: (?:please|then|now))?$/u.test(said))
}
