/**
 * Words that come again and again. What a daemon gives of a conversation says of no prompt who wrote it: a timer's and a
 * script's stand there as their agent's person wrote them, though the engine's own file marks a timer's. So their words
 * tell: nobody types the same 80 letters three times in a day. On one computer (2026-12-29) 1,722 of the 1,814 prompts of
 * two weeks that were typed in were a script's; all of them began alike three times in a day, though only 362 were the same
 * to their end, and of 6,174 prompts in 39 days none of the person's own did.
 */

/** So much of its beginning tells a text by, and so long a text nobody types three times in a day. */
const LONG = 80
/** One as long as this may be a timer's too, but only when it comes by the clock: a person gives an order again. */
const SHORT = 40
const TIMES = 3
/** A day and an hour: what comes twice a day at its hours comes three times in little more than a day. */
const DAY_MS = 25 * 3_600_000
/** By the clock: as far apart each time but for so much. A timer may write more than once at one moment. */
const APART = 0.1
const MOMENT_MS = 5_000
/** Where a beginning is looked for, with the numbers in it. */
const LOOKED_THROUGH = 600
const NUMBERS = /[\w.,:;/+%$€#@-]*\d[\w.,:;/+%$€#@-]*(?: [\w.,:;/+%$€#@-]*\d[\w.,:;/+%$€#@-]*)*/g
/** What Chief gives an agent for them (brain/deliver.ts): the same answer to the same question, as often as they give it. */
const ALOUD = /\n\n(?:(?:That is my answer to|My answer to|What I said aloud to Chief:|That is Chief's idea, and I said yes to it:) "|This is for you, [^\n]+\. I said it aloud to Chief\.)|^I said yes to this idea of Chief's: "/

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** What a prompt is known by when it comes again: how it begins, but for its numbers, as a script has others each time.
 *  Nothing for one that is too short to tell by, or that is theirs beyond doubt. */
export function beginningOf(text: string): string {
  if (ALOUD.test(text)) return ''
  const beginning = oneLine(text.slice(0, LOOKED_THROUGH)).replace(NUMBERS, '#').slice(0, LONG).trim()
  return beginning.length < SHORT ? '' : beginning
}

/** Whether prompts that begin like [text], and came to one agent at [times], are a program's. */
export const comesByItself = (text: string, times: readonly number[]): boolean => timesByItself(text, times).length > 0

/** Those of [times] that tell so, the first first: any three in a day, and the last ones where they are even. None: it is no program's. */
export function timesByItself(text: string, times: readonly number[]): number[] {
  const all = [...times].sort((a, b) => a - b), isLong = oneLine(text).length >= LONG, even = lastEven(all)
  const isThird = (i: number): boolean => all[i] - all[i - TIMES + 1] <= DAY_MS
  return all.filter((time, i) => (isLong && (isThird(i) || isThird(i + 1) || isThird(i + 2))) || even.some((one) => time >= one && time - one <= MOMENT_MS))
}

/** The last of [times], the first first, where they are even. */
function lastEven(times: readonly number[]): number[] {
  const last = times.filter((time, i) => !i || time - times[i - 1] > MOMENT_MS).slice(-(TIMES + 1)), gaps = last.slice(1).map((time, i) => time - last[i])
  if (gaps.length < TIMES - 1) return []
  const middle = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]
  return gaps.every((gap) => Math.abs(gap - middle) <= middle * APART) ? last : []
}

/** The longest word of [beginning] that is in each text that begins so, to find their lines by. */
export const wordOf = (beginning: string): string => beginning.split(' ').filter((word) => !word.includes('#')).reduce((a, b) => (b.length > a.length ? b : a), '')
