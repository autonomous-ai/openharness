/**
 * What an agent reads of what they said aloud, beneath their order. In the same breath people speak to somebody beside them, ask Chief something and correct
 * themselves: "nina could you pass that cup" had gone to an agent with a right order. No rule of names or commas tells that from "wait until I have looked",
 * their meaning does: where the model's quote of the order leaves words out, the small judge is asked for one word, whether the agent has to know them.
 *
 * To lose a condition is worse than a colleague's sentence that goes along. So all of it stays in any doubt, without a verdict in time, and where the
 * order has a word that is not in the quote. Of 80 made-up sentences, half of them unseen, none of 40 that were needed was lost and 37 to 39 of 40 others were cut, in 0.45 s
 * (testing/neededScore.ts).
 */
import { redact } from '../listen/redact.js'
import { content, plain } from './heard.js'
import { prompt } from './prompts.js'
import { LookFailed, oddsOf, type LookAccess } from './reason.js'

export interface LeftOver { /** All that they said. */ heard: string; /** What of it is left over. */ left: string; /** What goes to the agent. */ message: string; /** Its name. */ to: string }
/** The log of the odds that the agent has to know it. Rejects where the model tells nothing. */
export type Needs = (asked: LeftOver, signal: AbortSignal) => Promise<number>

/** An order waits for no more than that. */
const NEEDS_MS = 1_200
/** From here on it stays. */
export const NEEDED = -3

export const needsBy = (access: LookAccess, log: (line: string) => void): Needs => async ({ heard, left, message, to }, signal) => {
  try {
    // Asked for the other word, as what cannot be read counts against that (reason.ts): then it stays.
    return -await oddsOf({ system: prompt('needed'), text: redact(`All that the person said: "${heard}"\nChief passes on to ${to}: "${message}"\nLeft over: "${left}"`), access, of: 'beside', against: 'needed', timeoutMs: NEEDS_MS, signal, isToSend: true })
  } catch (error) {
    if (!signal.aborted) log(`needed: nobody could tell, so all of it stays (${error instanceof LookFailed ? error.kind : 'error'})`)
    throw error
  }
}

/** Of [heard] what the agent reads: [words], the order in it, where it can do without the rest; else all of it. */
export async function shownOf({ heard, words, message, to }: { heard: string; words: string; message: string; /** The names of all who get it. */ to: readonly string[] }, needs: Needs | undefined, signal: AbortSignal): Promise<string> {
  const all = heard.normalize('NFC'), at = placeOf(all, words)
  if (!needs || !at) return heard
  const left = [all.slice(0, at.from), all.slice(at.to)].map((one) => one.trim()).filter((one) => plain(one) !== '').join(' … '), quote = all.slice(at.from, at.to), known = new Set(content(quote))
  // Whom this order is for stands right before the quote, and is no more of it.
  const more = ` ${plain(`${/^.*[.!?…;](?=\s)/su.exec(all.slice(0, at.from))?.[0] ?? ''} ${all.slice(at.to)}`)} `
  // Where the rest names one who gets it, it is more of the same order, or the same again for another of them.
  if (left === '' || !content(message).every((word) => known.has(word)) || to.some((name) => more.includes(` ${plain(name)} `))) return heard
  const odds = await needs({ heard: all, left, message, to: to.join(' and ') }, signal).catch(() => undefined)
  return odds !== undefined && odds < NEEDED ? quote : heard
}

/** Where [words] stand in [heard], whole words with the signs that hang on them. Undefined where they do not, or twice, as nobody can tell which they meant, or where they end within a number. */
function placeOf(heard: string, words: string): { from: number; to: number } | undefined {
  const parts = [...heard.matchAll(/[\p{L}\p{N}\p{M}]+/gu)], want = plain(words).split(' ').filter(Boolean), said = parts.map(([one]) => plain(one))
  const found = want.length ? parts.flatMap((_, at) => (want.every((word, i) => said[at + i] === word) ? at : [])) : []
  if (found.length !== 1) return undefined
  const last = parts[found[0]! + want.length - 1]!, end = last.index + last[0].length, from = parts[found[0]!]!.index
  if (/^[.,:/–-]\p{N}/u.test(heard.slice(end)) || /\p{N}[.,:/–-]$/u.test(heard.slice(0, from))) return undefined
  return { from: from - /(?:(?<=\s|^)[^\s\p{L}\p{N}\p{M}]+)?$/u.exec(heard.slice(0, from))![0].length, to: end + /^(?:[^\s\p{L}\p{N}\p{M},;:–-]*)/u.exec(heard.slice(end))![0].length }
}
