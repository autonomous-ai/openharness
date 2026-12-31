/**
 * Which of the options the agent itself proposes. It is the strongest single fact there is of what the person will choose: who goes by it alone has
 * 513 of 678 calls of one person right, and recalling, which was not told it, 521 (2026-12-30). So it is read by itself, by the model's one word. Where that
 * is not sure, or the writer of the options had marked another (291 of 2,634 such marks were wrong), it is thought about twice, with the options in opposite
 * orders, and what most of all these say is it.
 */
import type { Decision } from '../types.js'
import { quoted } from '../brain/describe.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, LookFailed, reason, type LookAccess, type Reasoned } from '../brain/reason.js'
import { laid, letterOf } from './recall.js'

/** Its standing prompt, `prompts/think-proposes.md`. */
export const PROPOSES_PROMPT = 'think-proposes'
/** The end of what it wrote: there it says what it would do. */
const SAID_CHARS = 2_500
const SURE = 0.6
/** Chief's pick waits for it, and so may the person. */
const WORD_MS = 10_000
const THOUGHT_MS = 30_000
const THINKING = 1_500

/** The option by its place, -1 for none of them, and undefined where nobody could say. [mark]: what the writer of the options took it for. [turn]: where its thoughts stand in the line: before
 *  the looks and while they talk, as they are of a question that is open. */
export async function proposes({ said, question, options, mark }: Pick<Decision, 'question' | 'options'> & { said: string; mark?: number }, access: LookAccess, signal: AbortSignal, turn: Pick<Reasoned, 'first' | 'last'> = { first: true }): Promise<number | undefined> {
  const end = said.trim().slice(-SAID_CHARS)
  if (!end) return undefined
  const system = prompt(PROPOSES_PROMPT), order = options.map((_, option) => option)
  const text = (order: number[]): string => `The end of what the agent wrote:\n${quoted(end)}\n\nThe question: ${question}\nOptions:\n${laid(order.map((option) => options[option]!))}`
  const chances = await chancesOf({ system, text: text(order), access, words: [...order.map((place) => letterOf(place).toLowerCase()), '0'], timeoutMs: WORD_MS, signal }).catch(() => undefined)
  const best = chances ? chances.indexOf(Math.max(...chances)) : -1, word = chances && (best === options.length ? -1 : best)
  if (word !== undefined && chances![best]! >= SURE && (mark === undefined || mark === word)) return word

  const thought = async (order: number[]): Promise<number | undefined> => {
    try {
      const { text: written } = await reason({ system, text: text(order), access, thinking: THINKING, maxTokens: THINKING + 500, timeoutMs: THOUGHT_MS, signal, ...turn })
      const named = /(?:^|[^\p{L}\p{N}])([A-Z0])[^\p{L}\p{N}]*$/u.exec(written.trim())?.[1]
      return named === '0' ? -1 : named === undefined ? undefined : order[named.charCodeAt(0) - 65]
    } catch (error) {
      if (error instanceof LookFailed) return undefined
      throw error
    }
  }
  const [one, other] = await Promise.all([thought(order), thought([...order].reverse())])
  if (one === undefined && other === undefined) return undefined
  const votes = [word, mark, one, other].filter((vote) => vote !== undefined), count = (of: number): number => votes.filter((vote) => vote === of).length
  const most = Math.max(...votes.map(count)), first = [...new Set(votes)].filter((vote) => count(vote) === most)
  return one === other ? one : first.length === 1 ? first[0] : word
}
