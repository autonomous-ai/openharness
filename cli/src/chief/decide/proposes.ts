/**
 * Which of the options the agent itself proposes. It is the strongest single fact there is of what the person will choose: who goes by it alone has
 * 513 of 678 calls of one person right, and recalling, which was not told it, 521 (2026-12-30). So it is read by itself, by the model's one word:
 * where the writer of the options had marked it as well, 291 marks of 2,634 were wrong. Under [SURE] one thought says it.
 */
import type { Decision } from '../types.js'
import { quoted } from '../brain/describe.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, LookFailed, reason, type LookAccess } from '../brain/reason.js'

/** Its standing prompt, `prompts/think-proposes.md`. */
export const PROPOSES_PROMPT = 'think-proposes'
/** The end of what it wrote: there it says what it would do. */
const SAID_CHARS = 2_500
const SURE = 0.6
/** Nobody waits for it, and what does wait is Chief's pick. */
const WORD_MS = 10_000
const THOUGHT_MS = 30_000
const THINKING = 1_500

const letterOf = (option: number): string => String.fromCharCode(65 + option)

/** The option by its place, -1 for none of them, and undefined where nobody could say. */
export async function proposes({ said, question, options }: Pick<Decision, 'question' | 'options'> & { said: string }, access: LookAccess, signal: AbortSignal): Promise<number | undefined> {
  const end = said.trim().slice(-SAID_CHARS)
  if (!end) return undefined
  const system = prompt(PROPOSES_PROMPT), text = `The end of what the agent wrote:\n${quoted(end)}\n\nThe question: ${question}\nOptions:\n${options.map((option, i) => `${letterOf(i)}. ${option}`).join('\n')}`
  const words = [...options.map((_, i) => letterOf(i).toLowerCase()), '0'], place = (at: number): number => (at === options.length ? -1 : at)
  const chances = await chancesOf({ system, text, access, words, timeoutMs: WORD_MS, signal }).catch(() => undefined), best = chances ? chances.indexOf(Math.max(...chances)) : -1
  if (chances && chances[best]! >= SURE) return place(best)
  try {
    const { text: thought } = await reason({ system, text, access, thinking: THINKING, maxTokens: THINKING + 500, timeoutMs: THOUGHT_MS, signal, last: true })
    const named = /(?:^|[^\p{L}\p{N}])([A-Z0])[^\p{L}\p{N}]*$/u.exec(thought.trim())?.[1], at = named === undefined ? -1 : named === '0' ? options.length : named.charCodeAt(0) - 65
    return named === undefined || at > options.length || (at === options.length && named !== '0') ? undefined : place(at)
  } catch (error) {
    if (error instanceof LookFailed) return undefined
    throw error
  }
}
