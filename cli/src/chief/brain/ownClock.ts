/**
 * What of a breath is for a clock, and so for Chief alone: "Garden, water the plants, and set a timer for ten minutes." Garden had got the timer too, and nobody heard of it (2027-01-02).
 * There is no such clock yet (when.ts), and they hear that.
 */
import type { ChiefAgent } from '../types.js'
import { plain } from './heard.js'
import { mentioned } from './names.js'
import { remindsOf } from './when.js'

/** What joins it to what stands before it: "and", ". Also", ", rồi". */
const NEXT = /(?:\s*[,.;!?]\s*|\s+(?=(?:and|then|also|but|plus|và|rồi)\s))(?:(?:and|then|also|but|plus|oh|please|và|rồi|với lại|nhớ)[\s,]+)*(?=(?:(?:can|could|would|will) you (?:please )?)?(?:set|start|give|remind|wake|nhắc|đặt|hẹn|gọi|đánh thức)\s)/giu
const LEADS = /^[\s,.;!?]*(?:(?:and|then|also|but|plus|và|rồi)[\s,]+)*/iu
/** A timer that is a part of something: "set a timer for the quiz on the page" is work of an agent's. */
const ON_A_THING = /(?:^|\s)(?:on|onto|into|in|to|of|trên|trong|vào|của)\s+(?:the|this|that|its|my|our|your|every|each|trang|bản|cái)\s+(?!(?:morning|afternoon|evening|night|hour|half|next|week)(?!\p{L}))\p{L}/iu
const IS_TIMER = /^(?:(?:can|could|would|will) you )?(?:please )?(?:set|start|give|đặt|hẹn)\s/iu
/** Where the next thing begins behind a timer. What they want to be reminded of may have an "and" in it: "remind me to buy milk and eggs". */
const OVER = /\s*[,;]\s|\s+(?:and|then|but|và|rồi)\s|[.!?…](?=\s|$)/iu, SENTENCE = /[.!?…](?=\s|$)/u
/** "Garden", "Hey Garden" and "Tell Garden to": what stands right behind that is for the one of that name. */
const ONLY_CALLS = /^(?:(?:hey|hi|ok|okay|please|so|and|then|also|now|tell|ask|have|let|get|to|the|both|bảo|nhờ|kêu|nhắn|này|ơi|và|rồi)(?:\s+|$))*$/iu

/** What is asked of a clock in [words], from [at] on. */
function clockAt(words: string, at: number): string | undefined {
  const rest = words.slice(at), one = rest.slice(0, (IS_TIMER.test(rest) ? OVER : SENTENCE).exec(rest)?.index ?? rest.length)
  return remindsOf(one) !== undefined && !(IS_TIMER.test(one) && ON_A_THING.test(one)) ? one : undefined
}
/** Where [words] ask for a clock, beside something else: from, and to. */
function clocksIn(agents: ChiefAgent[], words: string): Array<[from: number, to: number]> {
  const out: Array<[number, number]> = [], first = clockAt(words, 0), behind = first === undefined ? '' : words.slice(first.length)
  // "Set a timer for ten minutes, and tell Garden to water the plants."
  if (first !== undefined && mentioned(agents, behind).length) out.push([0, words.length - behind.replace(LEADS, '').length])
  for (const { index, 0: gap } of words.matchAll(NEXT)) {
    const at = index + gap.length, one = clockAt(words, at)
    if (one === undefined) continue
    const before = plain(words.slice(0, index)), bare = mentioned(agents, before, () => true).reduce((left, { heard }) => left.replace(heard, ' '), before)
    if (!ONLY_CALLS.test(bare.trim().replace(/\s+/gu, ' '))) out.push([index, at + one.length])
  }
  return out
}
/** [words] without that. */
export function withoutClock(agents: ChiefAgent[], words: string): string {
  return clocksIn(agents, words).reduceRight((left, [from, to]) => left.slice(0, from) + left.slice(to), words)
}
/** They want a clock of Chief, beside what they say to an agent. */
export const asksClock = (agents: ChiefAgent[], words: string): boolean => clocksIn(agents, words).length > 0
