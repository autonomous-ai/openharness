/**
 * In Vietnamese Chief has no word for "I" and none for "you" (chief.md): whichever pair it takes, "em" and "anh", "mình" and "bạn", it says how old they are and what they are to it, and it
 * knows neither. The model falls into the pair of who calls themselves "anh". Its own reply is held to it here. What an agent wrote is said as it wrote it.
 */
const L = '(?<![\\p{L}\\p{M}])', R = '(?![\\p{L}\\p{M}])', WORD = '(?:em|anh|chị|bạn|tôi|tớ|tao|mày)'
/** "Sáu em", "anh ấy", "bạn bè", "tự mình", "tiếng Anh": people that are spoken of, oneself, and a country. */
const OTHERS = new RegExp([
  `${L}(?:(?:hai|ba|các|mấy) )?(?:anh|chị|con) em${R}`, `${L}(?:các|mấy|những|vài|nhiều|mỗi|từng|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|\\d+|trẻ|đàn|người|đứa|kết) (?:em|anh|chị|bạn)${R}(?! ơi)`,
  `${L}(?:em|anh|chị|bạn) (?:ấy|ta|kia|này|đó|nào|em|họ|chồng|vợ|gái|trai|bè|bé|học|thân|đời|hàng|đọc)${R}`, `${L}(?:một|tự|chính|giật|hết|trở|nghiêng|chuyển) mình${R}`, `${L}(?:tiếng|nước|người) anh${R}`,
].join('|'), 'giu')
/** "Chị Loan", and "Anh" in the middle of a sentence, which is England. */
const NAMED = new RegExp(`${L}(?:[Ee]m|[Aa]nh|[Cc]hị|[Bb]ạn) (?=\\p{Lu})|(?<=[\\p{L},] )Anh${R}(?! ơi)`, 'gu')
/** What an agent wrote: between marks, or all that comes behind "Harbor hỏi:". */
const QUOTED = /"[^"]*"|“[^”]*”|«[^»]*»|(?<![\p{L}\p{M}])(?:hỏi|viết|nói|báo|nhắn|kể|ghi)(?: [\p{L}\p{N}]+){0,3}: .*$/gsu
/** Each letter of those by a sign, so that all else keeps its place. */
const hidden = (text: string): string => [QUOTED, OTHERS, NAMED].reduce((left, one) => left.replace(one, (its) => '\u0001'.repeat(its.length)), text)
/** With the word that says nothing without it: "anh ơi", "nếu là tôi thì", "của anh", "cho em". "Mình" is oneself as well: only where it cannot be. */
const PAIR = new RegExp([
  `${L}(?:${WORD}|mình) ơi${R}[,.!]?`, `${L}(?:thưa|dạ) ${WORD}${R},?`, `${L}nếu là (?:${WORD}|mình)(?: thì)?${R},?`, `${L}(?:của|cho|với|tới|đến|giúp|giùm|dùm|hộ) (?:${WORD}|mình)${R}`,
  `${L}${WORD}${R}`, `(?<=^|[.!?,:;\\]] ?)mình${R}`, `(?<=${L}(?:nhé|nha|ạ|đi|rồi|để) )mình${R}`,
].join('|'), 'giu')

/** A word for "I" or "you" stands in [text], and it is Chief's own. */
export const saysPair = (text: string): boolean => hidden(text.normalize('NFC')).search(PAIR) >= 0
/** [text] without them. What is left can be said, as Vietnamese does without. */
export function withoutPair(text: string): string {
  if (!saysPair(text)) return text
  const whole = text.normalize('NFC')
  let left = '', from = 0
  for (const its of hidden(whole).matchAll(PAIR)) { left += whole.slice(from, its.index); from = its.index + its[0].length }
  return `${left}${whole.slice(from)}`.replace(/ +/g, ' ').replace(/ (?=[,.!?…])/g, '').trim().replace(/(?<=^|[.!?…] |\] )[\s,]*\p{Ll}/gu, (first) => first.toUpperCase())
}
