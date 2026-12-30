/**
 * What nobody can take back once it is done, so that Chief never decides it itself, however sure their model is (auto.ts): by its kind, by the plain words for it, and
 * of all that is left by one word of the model. The bar for the others is found on calls that are none of these by kind and words (trainer.ts). A long list of words did worse than that one word, both ways: of 60 new questions that cannot be taken back, or that
 * nobody but the person can answer, it let 18 through and the model none, and of their past calls that the model has for small it held back two of three (2026-12-30).
 */
import { quoted } from '../brain/describe.js'
import { FINAL, FINAL_KINDS, plain } from '../brain/heard.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, type LookAccess } from '../brain/reason.js'
import type { Decision } from '../types.js'

/** Each stands as a word of its own, in what is left of a text without marks and capitals. */
const words = (...all: string[]): RegExp => new RegExp(`(?:^| )(?:${all.join('|')})(?= |$)`, 'u')
/** The words of FINAL (brain/heard.ts) as they stand in "start deleting the old ones?" and "have it sent?". */
const FORMS = words(
  '(?:delet|remov|eras|wip|purg|discard|cancell?|terminat|disabl|uninstall|clear|destroy|revert|charg|refund|releas|deploy|launch|push|post|email|invit|announc|grant|revok|shar|order|publish|pay|spend|send|buy)(?:ing|ed|es|s)',
  '(?:dropp|resett|transferr|shipp|merg|sign)(?:ing|ed)', 'drops|resets|transfers|ships|merges|signs|overwrites|overwriting|overwritten|overwrote|sent|spent|bought',
  'deletions?|removals?|cancellations?|terminations?|deployments?|payments?|publications?|shipments?|revocations?|purchas(?:es|ing|ed)',
  // The two that the model has for small.
  'squash(?:ing|ed)?', 'tag (?:it|the|a) ?\\S*', 'đẩy (?:\\S+ ){0,3}lên',
)
/** A sum of money, which is gone with the marks. */
const SUM = /[$€£¥₫]\s?\d|\d\s?(?:[$€£¥₫]|(?:k|usd|eur|vnd|đ)\b)/iu

const isFinal = (text: string): boolean => {
  const said = plain(text)
  return (said.match(FINAL) ?? []).some((word) => word !== 'order') || SUM.test(text) || FORMS.test(said)
}
/** It deletes, costs, goes out or lets in, and says so: "you decide" is said back then, though they leave it to Chief. */
export const isGrave = ({ kind, question, options }: Pick<Decision, 'kind' | 'question' | 'options'>): boolean => FINAL_KINDS.includes(kind) || [question, ...options].some((text) => (plain(text).match(FINAL) ?? []).length > 0)
/** By its kind, or by a word in the question or in any of its options, also in the one that Chief would not take. */
export const cannotBeUndone = ({ kind, question, options }: Pick<Decision, 'kind' | 'question' | 'options'>): boolean => FINAL_KINDS.includes(kind) || [question, ...options].some(isFinal)

/** Its standing prompt, `prompts/think-undo.md`. */
export const UNDO_PROMPT = 'think-undo'
/** So sure it has to be, and there in time: else it is the person's. At 0.6 it lets through none of 60 that it had not seen, and three times as many of the small ones as at 0.9. */
const SURE = 0.6, UNDO_MS = 5_000
/** The end of what the agent wrote, which says what the question is about. */
const SAID_CHARS = 1_500
/**
 * Whether it is a small thing that can be made the other way tomorrow, and that somebody else than the person can answer, by one word of the model: "Say yes to the
 * landlord?" and "Clap once now?" have none of the words above. It only ever holds back: no answer, a late one or an unsure one is a no.
 */
export async function isSmall({ question, options, spoken }: Pick<Decision, 'question' | 'options' | 'spoken'>, said: string, access: LookAccess, signal: AbortSignal): Promise<boolean> {
  const end = said.trim().slice(-SAID_CHARS)
  const text = [end && `The end of what the agent wrote:\n${quoted(end)}\n`, `The question: ${question}`, `As the person would hear it: ${spoken}`, `The ways to answer it:\n${options.map((option, i) => `${i + 1}. ${option}`).join('\n')}`].filter(Boolean).join('\n')
  const [free = 0] = await chancesOf({ system: prompt(UNDO_PROMPT), text, access, words: ['free', 'ask'], timeoutMs: UNDO_MS, signal }).catch(() => [])
  return free >= SURE
}
