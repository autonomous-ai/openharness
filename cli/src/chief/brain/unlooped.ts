/**
 * The words of a recording, before anything reads them. The recognizer may write one word or a few again and again where somebody hums or a fan runs, and for each one more Chief's patterns of what
 * people lead in with take twice as long: "hey chief" 26 times held all of it for four seconds, and a longer row for good (2027-01-02).
 */
import type { ChiefLine } from '../types.js'

/** So many words that come again together are seen, and so often they are kept. */
const WORDS = 6, TIMES = 6
/** A number is read out digit by digit, and a code letter by letter: of those so many stay, as they are theirs. */
const SIGNS = 16, SIGN = /^(?:\d+|[a-z]|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|không|một|hai|ba|bốn|tư|năm|sáu|bảy|tám|chín|mười)$/u
/** So many letters are six minutes of speech, and nobody says so much to Chief in one go. A note for an agent does not come here: it goes as it is (line/line.ts). */
const LETTERS = 6_000

/** [text] with one blank where there are many, and a row of the same as long as it may be. */
function kept(text: string): string {
  const [lead = ''] = /^[^\p{L}\p{N}\p{M}]*/u.exec(text) ?? [], all: string[] = [], keys: string[] = []
  // Each word with all behind it up to the next, so that what is left is as it was written.
  for (const [one] of text.slice(lead.length).replace(/\s{2,}/gu, ' ').matchAll(/[\p{L}\p{N}\p{M}]+[^\p{L}\p{N}\p{M}]*/gu)) {
    all.push(one)
    keys.push(one.replace(/[^\p{L}\p{N}\p{M}]+$/u, '').normalize('NFC').toLowerCase())
    for (let n = 1; n <= WORDS; n++) {
      const times = keys.slice(-n).every((key) => SIGN.test(key)) ? Math.max(TIMES, Math.ceil(SIGNS / n)) : TIMES, from = keys.length - n * (times + 1)
      if (from < 0 || !keys.slice(from + n).every((key, i) => key === keys[from + i])) continue
      // The second goes: the first and the last have the marks of what stands around them.
      all.splice(from + n, n); keys.splice(from + n, n)
      break
    }
  }
  return lead.replace(/\s{2,}/gu, ' ') + all.join('')
}

/** [line] as it came in, with the words in it as they can have been said. Too many for that are none, and they are asked for them again. */
export function unlooped(line: ChiefLine): ChiefLine {
  if ('heard' in line) {
    const { unsure, ...its } = line.heard, text = kept(its.text)
    return { heard: text.length <= LETTERS ? { ...line.heard, text } : { ...its, text: '', tooMany: true } }
  }
  const short = (text: string): string => { const its = kept(text); return its.length <= LETTERS ? its : '' }
  if ('perhaps' in line) return { perhaps: { ...line.perhaps, text: short(line.perhaps.text) } }
  if ('aside' in line) return { aside: { ...line.aside, text: short(line.aside.text) } }
  return line
}
