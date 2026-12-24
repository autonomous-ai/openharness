/**
 * A command's permission card on a dial (#6063). The round dial's question screen keeps 255 bytes and offers no answer
 * past them, so the card it gets is the command alone, and one too long for it says yes in the app, which shows it whole.
 * A round dial that says `questionLong` keeps 1,000 bytes of the words and scrolls them, its answers after their end
 * (#6066): its card holds a command whole up to there.
 */
import type { ReviewedAnswer } from './questionInbox.js'

/** A command card's approving row on a dial too small for its command (#6063): the phone and the Desktop show it whole,
 *  and say yes there. The dial's own yes to it is refused (cableSession.ts `answer`). */
export const IN_APP = ' (in the app)'
const ON_COMPUTER = ' (answer on the computer)'

/** What the round dial keeps of a question's key, its words and each option (ui_habitat.c `[256]`): one longer turns
 *  the question off, its No too. */
const DIAL_FIELD_BYTES = 255
/** What a dial that says `questionLong` keeps of a question's words (ui_habitat.c `QUESTION_TEXT_BYTES`). Its options
 *  are as before, and so is the key it is given, which it sends back with every answer. */
const DIAL_LONG_WORDS_BYTES = 1000
/** A card's first words where it is not sure it holds the command whole, as the card every client shows starts
 *  (engines/kit/questionPane.ts `permissionCard`). */
const NOT_WHOLE = 'Not the whole command: '

/** [text] in [max] bytes at most: as it is, or cut on a whole letter and ending `…`. */
function within(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text
  let cut = '', room = max - Buffer.byteLength('\u2026')
  for (const letter of text) {
    room -= Buffer.byteLength(letter)
    if (room < 0) break
    cut += letter
  }
  return `${cut}\u2026`
}

/** An option within a dial's field, its ending that says where it is answered kept. */
function optionWithin(label: string): string {
  const end = [IN_APP, ON_COMPUTER].find((suffix) => label.endsWith(suffix)) ?? ''
  return `${within(label.slice(0, label.length - end.length), DIAL_FIELD_BYTES - Buffer.byteLength(end))}${end}`
}

interface Asked { key: string; q: string; options: string[] }
/** A command's card in each form a dial is given, and as the core asked it. */
interface Given { dial: Asked; long: Asked; core: Asked }
/** By agent and request, the question as each dial was given it and as the core asked it: its answer goes back in the
 *  core's words, which a reviewed answer is checked against. The last 64. */
const given = new Map<string, Given>()
const GIVEN_MAX = 64
const givenKey = (agentId: string, requestId: string) => `${agentId}\u0000${requestId}`

/** The card's words and rows for a dial that keeps [wordsBytes] of them. */
function formOf(asked: Asked, command: string, whole: boolean, wordsBytes: number): Asked {
  const words = `${whole ? 'Allow: ' : NOT_WHOLE}${command}`
  const fits = whole && Buffer.byteLength(words) <= wordsBytes
  // A row cut is not seen whole either: one that approves is the app's, as for a command cut or not known whole.
  const options = asked.options.map((label) => optionWithin(/^No\b/.test(label) || label.endsWith(ON_COMPUTER)
    || fits && Buffer.byteLength(label) <= DIAL_FIELD_BYTES ? label : `${label}${IN_APP}`))
  return { key: within(asked.key, DIAL_FIELD_BYTES), q: within(words, wordsBytes), options }
}

/**
 * A command's card as the dial asks it (#6063, the PO): `Allow: ` and the command alone, never the card's heading. One
 * past the dial's field is cut on a whole letter, ending `…`, and each row that approves, not answered on the computer
 * already, reads `(in the app)`; so does an approving row cut to fit, whose words the dial can't show whole. Its key is
 * cut too. On such a card the dial answers No alone (answersYesInApp). A command the card is not sure it holds whole
 * says so in place of `Allow: `, and no row that approves is the dial's, as on the cards. Any other question as asked.
 *
 * This is the card of a dial that keeps 255 bytes, which every dial can show; a session whose dial keeps more takes
 * its own by dialForm.
 */
export function dialCommandCard(agentId: string, requestId: string, questions: unknown[], permission: unknown): unknown[] {
  const { command, whole } = permission && typeof permission === 'object' ? permission as { command?: unknown; whole?: unknown } : {}
  if (typeof command !== 'string' || questions.length !== 1) return questions
  const [asked] = questions as Array<{ key?: unknown; q?: unknown; options?: unknown }>
  if (!asked || typeof asked.key !== 'string' || typeof asked.q !== 'string' || !Array.isArray(asked.options)
    || !asked.options.every((label): label is string => typeof label === 'string')) return questions
  const core = { key: asked.key, q: asked.q, options: [...asked.options] }
  const dial = formOf(core, command, whole === true, DIAL_FIELD_BYTES)
  const at = givenKey(agentId, requestId)
  given.delete(at)
  given.set(at, { dial, long: formOf(core, command, whole === true, DIAL_LONG_WORDS_BYTES), core })
  if (given.size > GIVEN_MAX) given.delete(given.keys().next().value!)
  return [{ ...asked, ...dial }]
}

/** Which of a card's forms [question] is, by its key, words and rows. */
function formAt(asked: Given, question: { key?: unknown; q?: unknown; options?: unknown } | undefined): Asked | undefined {
  return [asked.dial, asked.long].find((form) => question?.key === form.key && question.q === form.q
    && JSON.stringify(question.options) === JSON.stringify(form.options))
}

/**
 * A command's card as [long] says this dial keeps it: one that says `questionLong` reads up to 1,000 bytes of the
 * command, any other the 255 of dialCommandCard. Either form is taken, as a dial plugged in beside another is filled
 * from that one's questions. Anything else as it came.
 */
export function dialForm(agentId: string, requestId: string, questions: unknown, long: boolean): unknown {
  const asked = given.get(givenKey(agentId, requestId))
  if (!asked || !Array.isArray(questions) || questions.length !== 1 || !formAt(asked, questions[0])) return questions
  return [{ ...questions[0], ...(long ? asked.long : asked.dial) }]
}

/** An option the dial picked, in the core's words; one that is the app's stays as the dial read it, no row of the core's. */
function coreOption(form: Asked, core: Asked, label: string): string {
  const at = form.options.indexOf(label)
  // Two cut alike are neither: the dial can't say which it picked.
  return at < 0 || form.options.lastIndexOf(label) !== at || label.endsWith(IN_APP) && !core.options[at].endsWith(IN_APP) ? label : core.options[at]
}

/** A question's words as the core asked them, where the dial was given its own: its ring and its drawer row read alike. */
export function coreWords(agentId: string, requestId: string, q: string): string {
  const asked = given.get(givenKey(agentId, requestId))
  return asked && (asked.dial.q === q || asked.long.q === q) ? asked.core.q : q
}

/** A dial's answer by key (cableSession `answer`) in the words the core asked. */
export function coreAnswer(agentId: string, requestId: string, answers: Record<string, string>): Record<string, string> {
  const asked = given.get(givenKey(agentId, requestId))
  if (!asked) return answers
  // By key alone the dial doesn't say which form it read: the one that has the row it picked, the smaller first.
  const form = asked.dial.options.includes(answers[asked.dial.key]) ? asked.dial : asked.long
  return Object.fromEntries(Object.entries(answers).map(([key, label]) =>
    key === asked.dial.key ? [asked.core.key, coreOption(form, asked.core, label)] : [key, label]))
}

/** A dial's reviewed answer in the words the core asked, as its question is checked against the screen's. */
export function coreReviewed<T extends Pick<ReviewedAnswer, 'agentId' | 'requestId' | 'questions' | 'answers' | 'selections' | 'freeTextKeys'>>(answer: T): T {
  const asked = given.get(givenKey(answer.agentId, answer.requestId))
  if (!asked || !Array.isArray(answer.questions) || answer.questions.length !== 1) return answer
  const [question] = answer.questions
  const form = formAt(asked, question)
  if (!form) return answer
  const key = asked.core.key, was = form.key
  return {
    ...answer,
    questions: [{ ...question, ...asked.core, options: [...asked.core.options] }],
    answers: Object.fromEntries(Object.entries(answer.answers).map(([k, v]) => k === was ? [key, coreOption(form, asked.core, v)] : [k, v])),
    selections: Object.fromEntries(Object.entries(answer.selections).map(([k, v]) => k === was ? [key, v.map((label) => coreOption(form, asked.core, label))] : [k, v])),
    ...(answer.freeTextKeys ? { freeTextKeys: answer.freeTextKeys.map((k) => k === was ? key : k) } : {}),
  }
}

/** The keys of the questions a row of which is the app's to answer. */
const inAppKeys = (questions: unknown): Set<string> => new Set((Array.isArray(questions) ? questions : [])
  .filter((q) => Array.isArray(q?.options) && q.options.some((label: unknown) => typeof label === 'string' && label.endsWith(IN_APP)))
  .map((q) => q.key))

/** Whether a dial's answer to a question a row of which is the app's says anything but its No: a yes in no row's words
 *  too, which its firmware never sends, and the core would read as yes by its start (Builder09's review). */
const yesInApp = (inApp: Set<string>, key: string, label: string): boolean =>
  label.endsWith(IN_APP) || (inApp.has(key) && !/^No\b/.test(label))

/** Whether a reviewed answer from a dial picks, or speaks to, a card whose yes is the app's: refused, the No still taken. */
export function saysYesInApp(answer: Pick<ReviewedAnswer, 'questions' | 'selections' | 'freeTextKeys'>): boolean {
  const inApp = inAppKeys(answer.questions)
  return Object.entries(answer.selections).some(([key, picked]) => picked.some((label) => yesInApp(inApp, key, label)))
    || (answer.freeTextKeys ?? []).some((key) => inApp.has(key))
}

/** saysYesInApp for the dial's quick answer, each question's key to the row picked. */
export function answersYesInApp(questions: unknown, asked: Record<string, string>): boolean {
  const inApp = inAppKeys(questions)
  return Object.entries(asked).some(([key, label]) => yesInApp(inApp, key, label))
}
