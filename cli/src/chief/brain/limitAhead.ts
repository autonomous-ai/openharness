/** They answer what an agent asks before Chief has put it to them, as they saw it on the list: "Yes, but keep the third one." What is to be left out of it goes into what is read back. */
import type { Decision } from '../types.js'
import { goesAhead } from './choice.js'
import { beginsNo, content, isYes, plain, stopsShort } from './heard.js'
import { behindAnswer, limitOf, limitsIt, REMOVES, saysWhatStays } from './second.js'

/** Up to the first mark, or the word that leads a limit. */
const FIRST = /^(.+?)(?:\s*[,.;!…–]\s*|\s+(?=(?:but|except|only|without|nhưng|trừ|chỉ)\s))(\S.*)$/iu
/** "Everything except the third one.", "Not the third one." */
const ALL_BUT = /^(?:(?:everything|all|all of it|all of them|tất cả|hết) (?:but|except|trừ)|(?:but )?not (?:the|my|our|his|her|their|this|that|these|those)) /u
/** All of it stays: that is a no, and no limit. */
const ALL_STAYS = /^(?:but |nhưng )?(?:please )?(?:keep|leave|save|giữ|để)(?: (?:it|them|those|these|that|this|all|everything|alone|there|as|is|are|they|nó|chúng|hết|lại|tất cả|nguyên|yên|đó|đi|nhé))*$/u
/** "Go ahead", "delete them": what [d] asks for, and nothing of its own. "Delete the blue lamp" is another thing than the notes. */
const isJustIt = (first: string, d: Decision): boolean => {
  if (isYes(first) || goesAhead(d, first) !== undefined) return true
  const act = plain(first), its = content(`${d.question} ${d.spoken}`)
  return REMOVES.test(act) && REMOVES.test(plain(d.question)) && content(act.replace(REMOVES, ' ')).every((word) => its.includes(word))
}
/** "but keep the third one" of "Yes, but keep the third one.", "Go ahead, except the other ones.", "Keep the third one.". Undefined: "Yes, mum.", "No, keep them all.", and what broke off. */
export function limitAhead(heard: string, d: Decision): string | undefined {
  if (beginsNo(heard) || stopsShort(heard)) return undefined
  let rest = heard.trim()
  for (let next = FIRST.exec(rest); next && isJustIt(next[1]!, d); next = FIRST.exec(rest)) rest = next[2]!
  // Another thing is to go: that is an order of its own.
  if (REMOVES.test(plain(FIRST.exec(rest)?.[1] ?? '').split(' ')[0]!)) return undefined
  const said = rest !== heard.trim() || ALL_BUT.test(plain(rest)) ? `Yes, ${rest.replace(/^(?:everything|all(?: of (?:it|them))?|tất cả|hết) (?=except |trừ )/iu, '')}` : heard
  if (!limitsIt(said) && !saysWhatStays(said, d.question)) return undefined
  const limit = limitOf(said) ?? behindAnswer(said).trim().replace(/[\s.!…]+$/u, '')
  return ALL_STAYS.test(plain(limit)) ? undefined : limit
}
