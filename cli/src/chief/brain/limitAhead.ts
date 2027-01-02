/** They answer what an agent asks before Chief has put it to them, as they saw it on the list: "Yes, but keep the third one." What is to be left out of it goes into what is read back. */
import type { Decision } from '../types.js'
import { goesAhead } from './choice.js'
import { beginsNo, content, isLedByAnswer, plain } from './heard.js'
import { literalName } from './literal.js'
import { A_LIMIT, limitsIt, POINTS_AT, REMOVES, saysWhatStays, yesIn } from './second.js'

/** "Everything except the third one.", "Not the third one.": no yes stands before it, and what stays is said all the same. */
const ALL_BUT = /^(?:(?:everything|all|all of it|all of them|tất cả|hết) (?:but|except|trừ)|(?:but )?not (?:the|my|our|his|her|their|this|that|these|those)) /u
/** All of it stays: that is a no, and no limit. */
const ALL_STAYS = /^(?:but |nhưng )?(?:please )?(?:keep|leave|save|giữ|để)(?: (?:it|them|those|these|that|this|all|everything|alone|there|as|is|are|they|nó|chúng|hết|lại|tất cả|nguyên|yên|đó|đi|nhé|for now|for the moment|for a while|bây giờ|đã))*$/u
/** "Never mind, keep them.", "Actually no, keep the third one.", "Không, giữ cái thứ ba.": that turns it down or stops it, whatever stands behind. */
const TURNS_DOWN = /^(?:(?:actually|well|oh|um|uh|hmm|sorry|à|ờ|khoan) )*(?:no|nope|nah|never mind|nevermind|forget it|hold on|hang on|wait|stop|không|thôi|khoan|đừng)(?= |$)/u
/** "but not now", "but later", "but no": when, or not at all, and nothing of what is to be left out. */
const NOT_NOW = /^(?:but |nhưng )?(?:no|not (?:now|yet|today|tonight|right now|just yet|at the moment)|later|later on|(?:để |lúc )?(?:sau|lúc khác|mai)|chưa|chưa phải (?:lúc này|bây giờ)|không phải (?:lúc này|bây giờ)|không)(?: (?:please|then|though|nhé|nha|đi|đã))*$/u
/** What is of a part of it, or of when. Chief had not asked them this, so "Yes, go ahed." and "Yes, tell me everything." may be to anything. */
const OF_IT = /^(?:and |nhưng |but )?(?:apart from|other than|besides|minus|skip|if|when|once|as long as|from|in|on|at|for|with|and|tomorrow|tonight|today|next|nếu|khi|miễn|ngày|tuần)(?= |$)/u
/** "Both of them, one after the other.": how they want to hear what waits. */
const IN_TURN = /^(?:one (?:after the other|after another|by one|at a time)|in turn|lần lượt|từng (?:cái|việc|câu)(?: một)?)(?: (?:please|then|nhé|nha|đi))*$/u
/** "Go ahead", "delete them": what [d] asks for, and nothing of its own. "Delete the blue lamp" is another thing than the notes. */
const isJustIt = (first: string, d: Decision): boolean => {
  if (goesAhead(d, first) !== undefined) return true
  const act = plain(first), its = content(`${d.question} ${d.spoken}`)
  return REMOVES.test(act) && REMOVES.test(plain(d.question)) && content(act.replace(REMOVES, ' ')).every((word) => its.includes(word))
}
/** "but keep the third one" of "Yes, but keep the third one.", "Go ahead, except the other ones.", "Keep the third one.": what is behind a yes and is none itself (`yesIn`). Undefined: "Yes, mum.", "No, keep them all.", and what broke off. */
export function limitAhead(heard: string, d: Decision, name: string): string | undefined {
  if (beginsNo(heard) || TURNS_DOWN.test(plain(heard))) return undefined
  const of = `${name}. ${d.question}`, leads = (first: string): boolean => isJustIt(first, d)
  // With no yes before it only what says what stays is one.
  const is = yesIn(heard, of, leads) ?? (!isLedByAnswer(heard) && !REMOVES.test(plain(heard).split(' ')[0]!) && (ALL_BUT.test(plain(heard)) || limitsIt(heard) || saysWhatStays(heard, d.question)) ? yesIn(`Yes, ${heard}`, of, leads) : undefined)
  if (is?.is !== 'limit') return undefined
  const said = plain(is.limit), isOfIt = [A_LIMIT, POINTS_AT, OF_IT].some((one) => one.test(said)) || limitsIt(`Yes, ${is.limit}`) || saysWhatStays(is.limit, d.question)
  return !isOfIt || IN_TURN.test(said) || ALL_STAYS.test(said) || NOT_NOW.test(said) ? undefined : is.limit
}
/** "No, keep them.", "Never mind, leave them." and "Keep them.", to what would take something away: the no to it, though nobody had read it out. */
export function keepsAll(heard: string, d: Decision): boolean {
  const said = plain(heard), rest = said.replace(TURNS_DOWN, '').trim()
  return REMOVES.test(plain(d.question)) && rest !== '' && ALL_STAYS.test(rest)
}
/** "Yes, but ask Kite first.", "Kite, keep the kettle on.": said to another agent than [d]'s, or for it. "But not the garden one" only has a word of a name in it. */
export function isForOther(heard: string, others: readonly string[]): boolean {
  const all = heard.split(/[.!?…;,]+\s*/u).map((one) => plain(one).replace(/^(?:(?:and|but|then|please|yes|no|và|nhưng|rồi) )+/u, '')).filter(Boolean)
  return others.some((name) => { const is = plain(name); return is !== '' && all.some((one) => one === is || new RegExp(`^(?:tell|ask|have|let|give|bảo|nhắn|nhắc|kêu|dặn|hỏi|để|giao cho) ${literalName(is)}(?= |$)`, 'u').test(one)) })
}
