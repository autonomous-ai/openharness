/**
 * From "that was wrong" to the step where it went wrong, as far as code can tell. Each kind of fault leaves its own trace:
 * words heard otherwise, something an agent wrote that the model was not given, a line where code held an answer back, or
 * seconds. What leaves none is the model's own thinking. The person's note weighs most: it says what they missed.
 */
import type { Step } from '../types.js'
import type { Cause, CauseKind, Took } from './protocol.js'

/** An answer is late past this: the person has looked away. */
const LATE_MS = 6_000

const HINTS: Record<Exclude<CauseKind, 'not-told'>, RegExp> = {
  misheard: /\b(?:mis-?hear|mis-?heard|didn['’]?t hear|heard (?:me |it |that )?wrong|i (?:said|asked)|not what i said|never said|i didn['’]?t say)\b|nghe (?:nhầm|sai|lộn)|(?:tôi|anh|em|mình) (?:nói|hỏi) (?:là|về|chứ)|không (?:hề )?nói/iu,
  late: /\b(?:slow|late|too long to|took (?:so |too |very )?long|waited|waiting|seconds|forever|lag)\b|chậm|lâu|(?:chờ|đợi)/iu,
  code: /\b(?:cut off|cut short|stopped|half|didn['’]?t send|not sent|never sent|did nothing|nothing happened|same (?:thing|answer) again|repeat(?:s|ed)?)\b|không gửi|chưa gửi|bị cắt|lặp lại/iu,
  thought: /\b(?:made (?:it |that )?up|invented|not true|wrong answer|confus\w+|mixed up|misunderst\w+|not what i (?:meant|asked)|irrelevant|too (?:technical|long|vague))\b|bịa|hiểu (?:nhầm|sai|lầm)|không đúng|khó hiểu/iu,
}
/** A line of [Step.code] where code held something back or found it wanting (brain/talk.ts, brain/deliver.ts). */
const HELD = /^took out|asked (?:for )?(?:it )?(?:once more|again)|nothing was (?:done|sent)|not sent|not said|held back|refused|did not take|is not read|cut to the|came to an end|only its plain sentences/iu
const UNCLEAR = /nobody can follow|a sound and no word|most likely said|may have been "/iu
const CUT = /cut it off|voice failed|did not come to its end/iu

const COMMON = new Set(('the and that this was were with from have has had not but for you your are what when which who why how did does done should would could about there their they them then than been being just only also into over more most some any all its it is said says say saw told tell chief wrong right agent agents know known because after before already still never ever really '
  + 'không của cho với này rồi đang được một những các như thì khi nào sao vậy phải chưa còn anh em tôi mình nói biết').split(' '))
/** The words that carry a note's meaning, and numbers. */
export const telling = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => (word.length > 3 || /\d/.test(word)) && !COMMON.has(word)))]
/** "releases" is in what says "release": the start of a word is enough. */
const has = (text: string, word: string): boolean => text.includes(word.length > 6 ? word.slice(0, -2) : word)

export interface Complaint {
  note: string
  heard?: Step
  /** Each time the model was asked on the way to it, looks too. */
  asked: Step[]
  /** What else stands on the way: what was sent, what broke, what was said. */
  others: Step[]
  took?: Took
  /** What agents wrote in the day before it. */
  wrote: Array<{ step: string; who: string; at: string; text: string }>
}

/** Every kind there is a trace of, the likeliest first. Never empty: with no trace at all the model thought wrong, or with no
 *  model asked, code answered. */
export function causesOf({ note, heard, asked, others, took, wrote }: Complaint): Cause[] {
  const found: Array<Cause & { weight: number }> = []
  const add = (what: CauseKind, step: string | undefined, text: string, weight: number): void => {
    const all = weight + (what !== 'not-told' && HINTS[what].test(note) ? 4 : 0)
    const had = found.find((one) => one.what === what)
    if (!had) found.push({ what, ...(step ? { step } : {}), text, weight: all })
    else if (all > had.weight) Object.assign(had, { step, text, weight: all })
  }
  const lines = [...(heard ? [heard] : []), ...asked, ...others].flatMap((step) => (step.code ?? []).map((line) => ({ step, line })))

  if (heard?.in) {
    const unclear = lines.find(({ line }) => UNCLEAR.test(line))
    add('misheard', heard.id, unclear ? unclear.line : `It heard: “${heard.in}”`, unclear ? 2.5 : 0)
  }
  if (took) {
    const most = [...took.parts].sort((a, b) => b.ms - a.ms)[0]
    add('late', asked[0]?.id ?? heard?.id, `${(took.ms / 1000).toFixed(1)} s until its first word${most ? `, ${(most.ms / 1000).toFixed(1)} s of it: ${most.what[0]!.toLowerCase()}${most.what.slice(1)}` : ''}`, took.ms > LATE_MS ? 2 : 0)
  }
  for (const step of others) if (step.kind === 'fault') add('code', step.id, step.title, 3.5)
  const held = lines.find(({ line }) => HELD.test(line) || CUT.test(line))
  if (held) add('code', held.step.id, held.line, CUT.test(held.line) ? 1.5 : 2)

  const given = asked.map((step) => [step.in, ...(step.runs ?? []).flatMap((run) => (run.tools ?? []).map((tool) => tool.out))].join('\n')).join('\n').toLowerCase()
  const words = telling(note), missing = words.filter((word) => !has(given, word))
  // Not in what it was given, and an agent had written it: one the note names, then the most of these words, then the
  // newest. An agent's own name says who, and not what.
  const by = missing.length ? wrote.map((one) => {
    const name = telling(one.who), text = one.text.toLowerCase()
    return { ...one, isNamed: name.length > 0 && name.every((word) => words.includes(word)), held: missing.filter((word) => !name.includes(word) && has(text, word)) }
  }).filter((one) => one.held.length).sort((a, b) => Number(b.isNamed) - Number(a.isNamed) || b.held.length - a.held.length || b.at.localeCompare(a.at))[0] : undefined
  if (by && (by.isNamed || by.held.length > 1 || by.held[0]!.length > 4 || /\d/.test(by.held[0]!))) add('not-told', by.step, `${by.who} wrote of ${by.held.slice(0, 3).map((word) => `“${word}”`).join(', ')}, and it was not given that.`, 3)

  const model = asked.at(-1)
  if (model) {
    const isTold = words.length > 0 && !missing.length
    add('thought', model.id, isTold ? 'All that you name was in what it was given.' : model.kind === 'look' ? 'The looks were given the agent\'s own words.' : 'What it was given is there to compare.', isTold ? 2 : 1)
  } else {
    const line = heard?.code?.[0]
    add('code', heard?.id, line ? `No model was asked. ${line[0]!.toUpperCase()}${line.slice(1)}` : 'No model was asked: code said it.', 1)
  }
  return found.filter((one) => one.weight > 0).sort((a, b) => b.weight - a.weight).map(({ weight: _, ...cause }) => cause)
}
