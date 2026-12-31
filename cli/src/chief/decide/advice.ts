/**
 * What Chief would do, in a few words behind the question (devices/harness-pro/docs/decision-model.md): "Site is ready. Open it now, or on Monday? I'd say
 * Monday." It is the pick on record, their own model's where there is one (brain/better.ts), and the row on the Pro shows the very same: `pickOf` is the
 * one place that tells it.
 */
import { isIdea } from '../brain/check.js'
import { offers, plain, tongueOf, understood, type Advice, type Tongue } from '../brain/heard.js'
import { lastingIn } from '../brain/lasting.js'
import { bareOption, inSentence, startsDoing } from '../brain/speech.js'
import type { Decision, Mode } from '../types.js'

/** With nothing from their own model or from recalling by then, the look's pick is Chief's. */
const PICKED_MS = 20_000
const ROW_LETTERS = 56
/** So much is heard behind a question, and so much of a reason: a longer one is for when they ask. */
export const MOST_WORDS = 8
const  REASON = { words: 6, letters: 45 }

/** A decision that is before them, with what Chief said behind it that it would do. */
export type Advised = Decision & { advice?: Advice }
/** What they heard: [text] is without that, as the question is what they answer, and what most rules read. */
export const asHeard = (said: string, advice: Advice | undefined): { text: string; full?: string } => (advice && said.endsWith(` ${advice.said}`) ? { text: said.slice(0, -advice.said.length).trimEnd(), full: said } : { text: said })

type Asked = Pick<Decision, 'options' | 'spoken' | 'yes' | 'no' | 'pick' | 'why'>

/** Nothing brings it back: "there is no copy", "the only copy", "it can't be undone", "không có bản sao". */
const NO_WAY_BACK = /(?:^| )(?:(?:no|never|not|without|isn t|hasn t|aren t|haven t)(?: \S+){0,3}? (?:cop(?:y|ies)|backups?|backed up)|(?:only|last) (?:copy|copies)|(?:can t|cannot|can not|won t|never) (?:be |get |bring )?(?:\S+ )?(?:undone|restored|recovered|brought back|back)|(?:exists?|lives?) only here|(?:không|chưa|chẳng|chả)(?: hề)?(?: có| còn)?(?: \S+)? (?:bản sao|sao lưu|bản lưu|backup)|(?:không|chẳng)(?: thể)? (?:lấy|khôi phục|phục hồi|hoàn tác)(?: lại)?(?: được)?|bản (?:sao )?duy nhất|mất (?:luôn|hẳn|vĩnh viễn))(?= |$)/u
const GONE: Record<Tongue, string> = { en: 'There is no copy, so it would be gone for good.', vi: 'Không có bản sao, xóa là mất luôn.' }
/** [d] with a pick that Chief may stand behind: that nobody uses a thing with no copy was its reason to delete it (2026-12-31), and what is gone for good is
 *  theirs to say. It would keep it then, and that is why. What was picked stays on record. */
export function heedful<D extends Decision>(d: D): D {
  if (!NO_WAY_BACK.test(plain([d.question, d.spoken, ...d.facts].join(' . '))) || lastingIn(d, d.pick) !== 'delete') return d
  const keeps = d.options.findIndex((_, at) => lastingIn(d, at) !== 'delete')
  return keeps < 0 ? d : { ...d, pick: keeps, why: GONE[tongueOf(d.spoken)] }
}

/** Which option Chief would take of [d], once that is known. Undefined in `ask`, and for an idea of its own: that is what it would do. */
export function pickOf(d: Decision, mode: Mode, now: number): number | undefined {
  if (mode === 'ask' || isIdea(d) || d.options.length < 2 || d.options[d.pick] === undefined) return undefined
  return d.by === 'own' || d.beside !== undefined || pickedIn(d, now) <= 0 ? heedful(d).pick : undefined
}
/** So many ms until the look's pick is Chief's. */
export const pickedIn = (d: Pick<Decision, 't'>, now: number): number => Date.parse(d.t) + PICKED_MS - now

/** The option as a row shows it: its own words, cut where it is whole. */
export function rowPick(option: string): string {
  const said = bareOption(option)
  if (said.length <= ROW_LETTERS) return said
  const some = said.slice(0, ROW_LETTERS + 1).replace(/\s+\S*$/u, '').split(/\s+/)
  // Its last part may not be whole: "One shared shelf | on the external".
  let end = some.findLastIndex((word, i) => i > 2 && HANGS_ON.test(word))
  while (end > 3 && HANGS_ON.test(some[end - 1]!)) end--
  return some.slice(0, end < 0 ? undefined : end).join(' ').replace(/[\s,;:–—-]+$/u, '').slice(0, ROW_LETTERS)
}
/** What stands behind "Advice:" on its row. Of an idea of its own that is what Chief would have done, in the first words of what goes to the agent: its "Do it"
 *  says nothing of what (2026-12-31). */
export function rowAdvice(d: Decision, mode: Mode, now: number): string | undefined {
  if (isIdea(d)) return mode === 'ask' ? undefined : rowPick(d.order!.split(/[,.:;](?=\s)/u)[0]!)
  const pick = pickOf(d, mode, now)
  return pick === undefined ? undefined : rowPick(d.options[pick]!)
}
/** Something more has to follow it. */
const HANGS_ON = /^(?:on|in|at|to|for|of|with|by|from|into|onto|over|under|beside|until|so|that|and|or|but|as|if|when|while|because|than|via|ở|trên|dưới|trong|vào|để|cho|và|với|của|từ|khi|nếu|vì|rồi|hay|hoặc)$/iu

export const count = (text: string): number => text.split(/\s+/).filter(Boolean).length
/** "I'll add the key" is an option in their own voice. */
export const THEIR_VOICE = /^(?:(?:I|we)(?:['’]ll| will|['’]d| would| can)|let me|let['’]s|(?:tôi|anh|em|chị|mình) sẽ|để (?:tôi|anh|em|chị|mình))\s+(?=\S)/iu
/** Nothing but a yes or a no, and when. */
export const ONLY_SAYS = /^(?:yes|no|not (?:yet|now|today|tonight)|later|có|không|chưa|để sau)$/u
/** The shortest way to say [option]: its own words, or those the question had for it. */
export function inWords(d: Asked, option: number): string | undefined {
  const own = bareOption(d.options[option]!).replace(THEIR_VOICE, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase()), asked = offers(d.spoken), tongue = tongueOf(d.spoken)
  // "Open it to everyone tonight?" is what a yes does, and the option may say no more than "Yes".
  const isYes = takes(d) === option, parts = asked.second === undefined ? (isYes ? [asked.first] : []) : [asked.first, asked.second].filter((part) => { const one = understood({ ...d, spoken: '' }, part); return typeof one === 'object' && one.option === option })
  const ways = [own, ...parts.filter((part) => startsDoing(part, tongue))].map((way) => way.trim().replace(/[.!?…]+$/, '')).filter((way) => way && count(way) <= MOST_WORDS && (tongueOf(way, tongue) === tongue))
  // A yes or a no by itself comes last: "I'd open it" says which.
  return ways.sort((a, b) => Number(ONLY_SAYS.test(plain(a))) - Number(ONLY_SAYS.test(plain(b))) || count(a) - count(b))[0]
}
/** The option that a bare yes to the question itself takes, where it takes one: whatever Chief said that it would do. */
export function takes(d: Pick<Advised, 'options' | 'spoken' | 'yes' | 'no' | 'advice'>): number | undefined {
  const yes = understood({ ...d, advice: undefined }, 'yes')
  return typeof yes === 'object' && yes.sure ? yes.option : undefined
}

/** One short sentence, with its reason where that is a few words. Undefined where nobody could follow it. */
export function adviceSaid(d: Asked, option: number): string | undefined {
  const tongue = tongueOf(d.spoken), what = inWords(d, option)
  if (what === undefined) return undefined
  const said = inSentence(what), isDone = startsDoing(what, tongue), why = option === d.pick ? d.why.trim().replace(/[.!…]+$/, '') : ''
  const because = why && !why.includes('?') && count(why) <= REASON.words && why.length <= REASON.letters && tongueOf(why, tongue) === tongue ? `: ${inSentence(why)}` : ''
  if (tongue === 'vi') return `${isDone ? 'Nên' : 'Chief chọn'} ${said}${because}.`
  return `I'd ${isDone ? '' : 'say '}${said}${because}.`
}

const DOUBLES = new Set('begin cut drop get let pin plug put quit run scan set ship shut sit skip split stop swap'.split(' '))
const ing = (verb: string): string => (DOUBLES.has(verb) ? `${verb}${verb.at(-1)}ing` : /[^aeiouy]e$|[aeiou][^aeiou]e$|ue$/u.test(verb) && !/(?:ee|oe|ye)$/u.test(verb) ? `${verb.slice(0, -1)}ing` : `${verb}ing`)
/** Which one went, where a bare yes took what Chief would do and the question would have had another for it: "Keeping it closed." */
export function tookSaid(d: Asked, option: number): string | undefined {
  const tongue = tongueOf(d.spoken), what = inWords(d, option)
  if (what === undefined) return undefined
  const said = inSentence(what)
  if (tongue === 'vi') return startsDoing(what, tongue) ? `Vậy ${said} nhé.` : ONLY_SAYS.test(plain(what)) ? `Vậy là ${said}.` : `Chốt ${said}.`
  // Nothing of Chief's begins with a yes or a no: another Chief in the room could take it for its person's (chief.md).
  if (!startsDoing(what, tongue)) return ONLY_SAYS.test(plain(what)) ? `Then ${/^(?:yes|no)$/u.test(plain(what)) ? `it's a ${said}` : said}.` : `${what} it is.`
  const [verb = '', ...rest] = what.split(' ')
  return `${[ing(verb.toLowerCase()).replace(/^\p{Ll}/u, (first) => first.toUpperCase()), ...rest].join(' ')}.`
}
