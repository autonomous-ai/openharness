/**
 * What only leads up to a sentence, and what only ends it: "um, okay so, tell Docs to wait, okay?". Some hundred functions read what they
 * say, each with a list of its own of what may stand before it, and no two alike: with a head like that before the review's 1,882 sentences
 * two thousand readings changed.
 * "Oh, have the shop agent wait" was no order any more, and "um, another time" no later; two thousand more with such an end: "tell Docs to
 * wait, okay?" was a question. It is taken off once, before anything reads it.
 * What was said is kept as it was said.
 */
import { asksStatus, isHum, isNoise, isQuestion, isYesOrNo, plain, stopsShort, wantsQuiet } from './heard.js'

/** They say nothing by themselves, with or without a comma. */
const SOUNDS = 'u+h*m+|u+h+|e+r+m*|h+m+|a+h+|o+h+|hey there|hey|hi there|hi|and so|and then|and|then|well then|well|ok(?:ay)? so|al(?:l )?right so|so then|à|ừm+|ờm*|ơ|ủa|thì|mà|này|nè|(?:em|chief) ơi'
/** These may be part of what comes after them: "so far", "please do". */
const PAIRS = 'so(?! (?:far|good|much|many|long|nice|bad|funny|tired|sorry|sad|happy|cool|great|sweet|sure|that)\\b)|please(?! do\\b)'
/** And these stand for a yes as well: only before a comma, or before one who speaks. */
const WORDS = 'look|listen|you know|ok(?:ay)?|al(?:l )?right|right|good|great|cool|fine|rồi|vậy|thế'
const NAME = '(?:hey |hi |ok(?:ay)? )?chief'
const LED = new RegExp(`^\\s*(?:(?:${SOUNDS}|${PAIRS}|${NAME})(?:\\s*[,.!…]+\\s*|\\s+(?:[–-]\\s+)?)|(?:${WORDS}|so|please)(?:\\s*[,.!…]+\\s*|\\s+[–-]\\s+|\\s+(?=(?:i|we|you|he|she|they|it|there|this|that|these|the|my|what|who|how|why|when|where|which|is|are|was|did|do|does|can|could|let|let's|tell|ask|have|bảo|nhắn)(?:['’ ]|$))))(?=\\S)`, 'iu')
/** That a question comes, and nothing of it: "cho anh hỏi, …", "may I ask, …", "quick question: …". "Cho anh hỏi vợ đã" and "let me ask my wife" want time, and are
 *  followed by none. */
const OPENS = new RegExp(`^\\s*(?:${[
  'cho (?:(?:anh|chị|tôi|mình|em) )?hỏi(?: (?:chút|tí|xíu|cái|nhỏ|nhanh|thăm|là|một câu|cái này))*\\s*[,:]?', '(?:anh|chị|tôi|mình) (?:muốn )?hỏi(?:(?: (?:chút|tí|xíu|cái|nhỏ|nhanh|thăm|là|một câu|cái này))+\\s*[,:]?|\\s*[,:])',
  '(?:(?:may|can|could) i (?:just )?ask|let me ask)(?:(?: you)?(?: (?:something|one thing|a (?:quick )?question))+\\s*[,:.]?| you\\s*[,:]|\\s*[,:])', '(?:(?:i have|i ve got|i[\'’]ve got|just|one) )?(?:a )?(?:(?:quick|small|short) )?question\\s*[,:.]',
].join('|')})\\s+(?=\\S)`, 'iu')
/** What a yes before it is part of: "okay, but only the front", "right, not tonight". */
const LEANS = /^(?:but|only|just|except|not|and|or|with|without|then|so|nhưng|chỉ|trừ|đừng|không)(?= |$)/u
const AGREES = /^\s*(?:ok(?:ay)?|al(?:l )?right|right|good|great|cool|fine|rồi)\b/iu
/** With these a head is one thing: "so what", "well done", "hey you", "right now", "chief ơi". */
const TOGETHER = /^(?:what|done|long|now|do|you|good|far|there|on|off|chief|em|anh|ơi|à|ạ|hả|hở)$/u, DISMAY = /^\s*(?:o+h+|a+h+|ơ|ủa)\b/iu

/** What it comes after, and what then says something: "okay" is a yes to a question, and "and then" goes on from the half they had said. */
export type After = 'question' | 'half'
const SAYS: Record<After, RegExp> = { question: AGREES, half: /^\s*(?:and|then|so|thì|mà|này|vậy|thế)(?!\p{L})/iu }

/** Their words without that; the same where nothing is left, or where the head makes them another. */
export function withoutLead(words: string, after?: After): string {
  if (isHum(words)) return words
  let rest = words
  for (let n = 0; n < 5; n++) {
    const asks = rest.replace(OPENS, '')
    if (asks !== rest && (isQuestion(asks) || asksStatus(asks))) { rest = asks; continue }
    const at = LED.exec(rest)
    if (!at) break
    const next = rest.slice(at[0].length), left = plain(next)
    if (after && SAYS[after].test(at[0])) break
    // "Oh no" is no no, "Chief, stop." is to Chief for its name alone, and "and then the" stops in the middle.
    if (!left || TOGETHER.test(left) || (DISMAY.test(at[0]) && left === 'no') || (AGREES.test(at[0]) && LEANS.test(left)) || (wantsQuiet(rest) && !wantsQuiet(next)) || (stopsShort(rest) && !stopsShort(next))) break
    rest = next
  }
  return rest
}

/** What is said after a sentence for the sake of being kind, or to be heard. "Until then" and "tell Docs thanks" have it in them. */
const ENDS = new RegExp([
  '\\s*,\\s*(?:please|thanks(?: a lot| so much)?|thank you(?: (?:so|very) much)?|chief|then|ok(?:ay)?|al(?:l )?right|you know|will you|would you|em|(?:em|chief) ơi)\\s*[?.!…]*\\s*$',
  '(?<!\\b(?:say|says|said|and|a))\\s+please\\s*[.!…]*\\s*$', '(?<!\\b(?:until|till|by|since|back|and|than|before|after|now|what|even|just|only))\\s+then\\s*[.!…]*\\s*$', '(?<!\\b(?:the|my|your|a|tell|ask|hey|hi|hello|is|and|to|for))\\s+chief\\s*[.!…]*\\s*$',
  '\\s+(?:nhé|nha|nghen|ạ)\\s*[.!…]*\\s*$',
].map((one) => `(?:${one})`).join('|'), 'iu')
/** Words that are nothing without what came after them. */
const HANGS = /^(?:many|so|well|and|but|or|hey|hi|hello|good|what|how|why|the|a|yes|yeah|no|ok|okay|rồi|dạ|vâng|ừ)$/u
/** "Không em.", "làm đi em.", "được chưa em?": whom they say it to, as "Chief" is, and nothing that they say. */
const TO_EM = /^(.*[^\s,])\s*,?\s+em(?:\s+(?:ơi|à|ạ|nhé|nha))*(\s*[.!?…]*)\s*$/isu
/** Only behind a yes or a no, or behind what ends a sentence: "hỏi em", "của em" and "tuỳ em" have it in them. */
const BEFORE_EM = /^(?:thôi|(?:thôi )?khỏi|khoan)$|\S (?:nhé|nha|đi|rồi|luôn|đâu|chứ|đã|ạ|thôi|vậy|hả|không|chưa|nào|đó|đấy|gì|sao|nữa|hết)$/u
/** And this asks somebody to speak, who has come to the desk: no yes to anything. */
const SPEAK_UP = /(?:^| )(?:nói|hỏi|kể) đi$/u
/** Their words without that end; the same where nothing else is left, or a word that has its sense from it: "well then", "yes please". */
export function withoutEnd(words: string): string {
  let rest = words
  for (let n = 0; n < 4; n++) {
    const em = TO_EM.exec(rest)
    if (em && !SPEAK_UP.test(plain(em[1]!)) && (isYesOrNo(em[1]!) || BEFORE_EM.test(plain(em[1]!)))) { rest = `${em[1]}${em[2]!.trim()}`; continue }
    const at = ENDS.exec(rest)
    if (!at) break
    const next = rest.slice(0, at.index), left = plain(next)
    if (!left || HANGS.test(left) || isNoise(next) || (wantsQuiet(rest) && !wantsQuiet(next))) break
    rest = next
  }
  return rest
}
/** What they said, with nothing around it that says nothing. */
export const bareWords = (words: string, after?: After): string => withoutEnd(withoutLead(words, after))

const LOOSE = /^([^]*[^\s.!?…])\s*[.!]\s+(then|so|please|thanks|thank you|ok(?:ay)?|all right|nhé|nha)\s*[.!]?\s*$/iu
/** "The pinwheel. Then": a last word that the recognizer set apart from its sentence, back in it. It read as a beginning, the microphone stayed 15 seconds for more, and a choice was lost (2027-01-01).
 *  "Then" and "so" begin something as often ("Okay. So"), and "No, wait. Okay." is a yes: they are back only behind a choice, [isChoice]. Nor behind what is no whole sentence itself. */
export function withLoose(words: string, isChoice: (of: string) => boolean): string {
  const [, of, last] = LOOSE.exec(words) ?? []
  return of === undefined || stopsShort(of) || (/^(?:then|so|ok(?:ay)?|all right)$/iu.test(last!) && !isChoice(of)) ? words : `${of}, ${last!.toLowerCase()}.`
}

/** [heard] as they said it, where only its lead and its end are missing: a part of what they said stays that part. */
export const asSaid = ({ heard, whole }: { heard: string; whole?: string }): string => whole !== undefined && bareWords(whole) === bareWords(heard) ? whole : heard

/** [heard] with the word that joins it to what was just said, where one was taken off: "And the other one?" asks on, and "the other one?" may be a choice. For whoever has to tell those apart. */
export function withJoin({ heard, whole }: { heard: string; whole?: string }): string {
  if (whole === undefined || bareWords(whole) !== bareWords(heard)) return heard
  const its = bareWords(whole, 'half')
  return its.length > heard.length ? its : heard
}

const calls = (words: string): number => plain(words).match(/(?:^| )chief(?= |$)/g)?.length ?? 0
/** They said "Chief" to it, in what was taken off: that is for nobody else. */
export const callsChief = (heard: string, whole?: string): boolean => whole !== undefined && calls(whole) > calls(heard)
/** They said it to "em", in what was taken off: Chief, or somebody younger in the room. */
export const callsEm = (heard: string, whole?: string): boolean => whole !== undefined && TO_EM.test(whole) && !TO_EM.test(heard)
