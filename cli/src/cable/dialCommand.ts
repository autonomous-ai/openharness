/**
 * A command's permission card on a dial (#6063). The round dial's question screen keeps 255 bytes and offers no answer
 * past them, so the card it gets is the command alone, and one too long for it says yes in the app, which shows it whole.
 */
import type { ReviewedAnswer } from './questionInbox.js'

/** What the round dial's question screen keeps of a question (ui_habitat.c `prompt[256]`): past it, it offers no answer. */
export const DIAL_PROMPT_BYTES = 255
/** A command card's approving row on a dial too small for its command (#6063): the phone and the Desktop show it whole,
 *  and say yes there. The dial's own yes to it is refused (cableSession.ts `answer`). */
export const IN_APP = ' (in the app)'
const ON_COMPUTER = ' (answer on the computer)'

/**
 * A command's card as the dial asks it (#6063, the PO): `Allow: ` and the command alone, never the card's heading. One
 * past DIAL_PROMPT_BYTES is cut on a whole letter, ending `…`, and each row that approves, not answered on the computer
 * already, reads `(in the app)`. The key stays the core's, which the answer goes back under. Any other question as asked.
 */
export function dialCommandCard(questions: unknown[], permission: unknown): unknown[] {
  const command = permission && typeof permission === 'object' ? (permission as { command?: unknown }).command : undefined
  if (typeof command !== 'string' || questions.length !== 1) return questions
  const [asked] = questions as Array<{ q?: unknown; options?: unknown }>
  if (!asked || typeof asked.q !== 'string' || !Array.isArray(asked.options)) return questions
  const whole = `Allow: ${command}`
  if (Buffer.byteLength(whole) <= DIAL_PROMPT_BYTES) return [{ ...asked, q: whole }]
  let cut = ''
  for (const letter of whole) {
    if (Buffer.byteLength(cut + letter) > DIAL_PROMPT_BYTES - Buffer.byteLength('\u2026')) break
    cut += letter
  }
  const options = asked.options.map((label: unknown) => typeof label === 'string' && !/^No\b/.test(label) && !label.endsWith(ON_COMPUTER)
    ? `${label}${IN_APP}` : label)
  return [{ ...asked, q: `${cut}\u2026`, options }]
}

/** Whether a reviewed answer from a dial picks, or speaks to, a card whose yes is the app's: refused, the No still taken. */
export function saysYesInApp(answer: Pick<ReviewedAnswer, 'questions' | 'selections' | 'freeTextKeys'>): boolean {
  const inApp = new Set(answer.questions.filter((q) => q.options.some((label) => label.endsWith(IN_APP))).map((q) => q.key))
  return Object.values(answer.selections).some((picked) => picked.some((label) => label.endsWith(IN_APP)))
    || (answer.freeTextKeys ?? []).some((key) => inApp.has(key))
}
