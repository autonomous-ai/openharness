/**
 * The words that say nothing by themselves and only stand before what counts: "oh", "so", "hey Chief", "please", "okay". A list that reads a
 * sentence says which kinds of them may stand before its own words, and never which words: there had been sixty-one versions of that, no two alike,
 * and "well, another time" was no later, as that list did not know "well". As in plain() (heard.ts): lower case, one space between.
 */
const KINDS = {
  sounds: 'u+h*m+|u+h+|e+r+m*|e+h+|h+m+|a+h+|o+h+|wow|well|à|ờ+m*|ừm+|ơ|ồ|ủa|ê|này',
  joins: 'and|so|then|but|or|also|now|và|thì|mà|rồi|nên|còn|nhưng|vậy|thế',
  calls: 'chief|hey|hi|yo|chief ơi|em ơi',
  kind: 'please|just|can you|could you|cứ|hãy',
  okays: 'ok|okay|oke|right|alright|all right|good|great|fine|cool|perfect',
  yes: 'yes|yeah|yep|yup|sure|ừ|vâng|dạ|có|được',
  no: 'no|nope|nah|không|thôi',
  /** They stop themselves, or correct it. */
  stops: 'wait|sorry|actually|khoan|đã|nhầm',
  thinks: 'i think|i guess|i say|i said|i d say|i would say|i mean|anyway|honestly',
  /** Before "later" it says why; before anything else it says that they do not know. */
  doubts: 'maybe|i m not sure|not sure|i don t know(?: yet)?|chưa biết',
}
export type Kind = keyof typeof KINDS

/** Any number of these, each with the space behind it. [more]: what only that list lets pass. */
export const led = (kinds: Kind[], more?: string): string => `(?:(?:${[...kinds.map((kind) => KINDS[kind]), ...(more ? [more] : [])].join('|')}) )*`
