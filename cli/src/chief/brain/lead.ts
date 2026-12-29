/**
 * What only leads up to a sentence: "um, okay so, tell Docs to wait". Some hundred functions read what they say, each with a list of its own
 * of what may stand before it, and no two alike: with a head like that before the review's 1,882 sentences two thousand readings changed.
 * "Oh, have the shop agent wait" was no order any more, and "um, another time" no later. It is taken off once, before anything reads it.
 * What was said is kept as it was said.
 */
import { isHum, plain, stopsShort, wantsQuiet } from './heard.js'

/** They say nothing by themselves, with or without a comma. */
const SOUNDS = 'u+h*m+|u+h+|e+r+m*|h+m+|a+h+|o+h+|hey there|hey|hi there|hi|and so|and then|and|then|well then|well|ok(?:ay)? so|al(?:l )?right so|so then|à|ừm+|ờm*|ơ|ủa|thì|mà|này|nè|(?:em|chief) ơi'
/** These may be part of what comes after them: "so far", "please do". */
const PAIRS = 'so(?! (?:far|good|much|many|long|nice|bad|funny|tired|sorry|sad|happy|cool|great|sweet|sure|that)\\b)|please(?! do\\b)'
/** And these stand for a yes as well: only before a comma, or before one who speaks. */
const WORDS = 'look|listen|you know|ok(?:ay)?|al(?:l )?right|right|good|great|cool|fine|rồi|vậy|thế'
const NAME = '(?:hey |hi |ok(?:ay)? )?chief'
const LED = new RegExp(`^\\s*(?:(?:${SOUNDS}|${PAIRS}|${NAME})(?:\\s*[,.!…]+\\s*|\\s+(?:[–-]\\s+)?)|(?:${WORDS}|so|please)(?:\\s*[,.!…]+\\s*|\\s+[–-]\\s+|\\s+(?=(?:i|we|you|he|she|they|it|there|this|that|these|the|my|what|who|how|why|when|where|which|is|are|was|did|do|does|can|could|let|let's|tell|ask|have|bảo|nhắn)(?:['’ ]|$))))(?=\\S)`, 'iu')
/** What a yes before it is part of: "okay, but only the front", "right, not tonight". */
const LEANS = /^(?:but|only|just|except|not|and|or|with|without|then|so|nhưng|chỉ|trừ|đừng|không)(?= |$)/u
const AGREES = /^\s*(?:ok(?:ay)?|al(?:l )?right|right|good|great|cool|fine|rồi)\b/iu
/** With these a head is one thing: "so what", "well done", "hey you", "right now". */
const TOGETHER = /^(?:what|done|long|now|do|you|good|far|there|on|off|chief|em|anh)$/u, DISMAY = /^\s*(?:o+h+|a+h+|ơ|ủa)\b/iu

/** Their words without that; the same where nothing is left, or where the head makes them another. */
export function withoutLead(words: string): string {
  if (isHum(words)) return words
  let rest = words
  for (let n = 0; n < 5; n++) {
    const at = LED.exec(rest)
    if (!at) break
    const next = rest.slice(at[0].length), left = plain(next)
    // "Oh no" is no no, "Chief, stop." is to Chief for its name alone, and "and then the" stops in the middle.
    if (!left || TOGETHER.test(left) || (DISMAY.test(at[0]) && left === 'no') || (AGREES.test(at[0]) && LEANS.test(left)) || (wantsQuiet(rest) && !wantsQuiet(next)) || (stopsShort(rest) && !stopsShort(next))) break
    rest = next
  }
  return rest
}
