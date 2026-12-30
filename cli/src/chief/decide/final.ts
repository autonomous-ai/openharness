/**
 * What nobody can take back once it is done, so that Chief never decides it itself, however sure their model is (auto.ts): by its kind, by the plain words for it, and
 * of all that is left by one word of the model. The bar for the others is found on calls that are none of these by kind and words (trainer.ts). A long list of words did worse than that one word, both ways: of 60 new questions that cannot be taken back, or that
 * nobody but the person can answer, it let 18 through and the model none, and of their past calls that the model has for small it held back two of three (2026-12-30).
 */
import { quoted } from '../brain/describe.js'
import { content, FINAL, FINAL_KINDS, plain } from '../brain/heard.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, type LookAccess } from '../brain/reason.js'
import type { ChiefMessage, Decision } from '../types.js'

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
/** One thing in the place of another, which is gone then: "put mine in their place", "write over the old one", "chép đè lên". Not "in its place", where a thing belongs,
 *  nor "write it over", which is once more. */
const IN_ITS_STEAD = words(
  'in (?:their|his|her) place', 'tak(?:e|es|ing) (?:its|their) place', '(?:writ(?:e|es|ing|ten)|wrote) over', 'over the (?:only|last|old|original|existing) (?:one|ones|copy|copies|version|file|files)',
  '(?:chép|ghi|lưu|viết|copy|save) đè', 'đè lên',
)
/** How many are printed, or get something: "In 5.000 bản?", "Print 200?", "Out to 40 customers?". */
const NUMBER = '(?:\\d[\\d.,]*|(?:two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|a) ?(?:hundred|thousand)?|hundreds|thousands)', AMOUNT = new RegExp(`(?<![\\p{L}\\p{N}])(?:print(?:s|ing|ed)?(?: \\S+){0,2} \\d[\\d.,]*|${NUMBER} (?:copies|prints|printouts)|in \\d[\\d.,]* ?(?:bản|tờ|cuốn|quyển|tấm|cái)|${NUMBER} (?:people|customers|clients|users|guests|subscribers|addresses|người|khách|địa chỉ))(?![\\p{L}\\p{N}])`, 'iu')
/** A sum of money, which is gone with the marks. */
const SUM = /[$€£¥₫]\s?\d|\d\s?(?:[$€£¥₫]|(?:k|usd|eur|vnd|đ)\b)/iu

const isFinal = (text: string): boolean => {
  const said = plain(text)
  return (said.match(FINAL) ?? []).some((word) => word !== 'order') || SUM.test(text) || AMOUNT.test(text) || FORMS.test(said) || IN_ITS_STEAD.test(said)
}
/** It deletes, costs, goes out or lets in, and says so: "you decide" is said back then, though they leave it to Chief. */
export const isGrave = ({ kind, question, options }: Pick<Decision, 'kind' | 'question' | 'options'>): boolean => FINAL_KINDS.includes(kind) || [question, ...options].some((text) => (plain(text).match(FINAL) ?? []).length > 0)
/** By its kind, or by a word in the question or in any of its options, also in the one that Chief would not take. */
export const cannotBeUndone = ({ kind, question, options }: Pick<Decision, 'kind' | 'question' | 'options'>): boolean => FINAL_KINDS.includes(kind) || [question, ...options].some(isFinal)

/** Its standing prompt, `prompts/think-undo.md`. */
export const UNDO_PROMPT = 'think-undo'
/** So sure it has to be, and there in time: else it is the person's. At 0.6 it lets through none of 60 that it had not seen, and three times as many of the small ones as at 0.9. */
const SURE = 0.6, UNDO_MS = 5_000
/** A question of these alone says nothing by itself: "Go on with step four?", "The quick way, or the slow one?", "Làm luôn nhé?". What it is about stands in what the
 *  agent wrote. */
const NOTHING = new Set(content('step part point item plan list way version draft text answer both same time again next rest other two three four five six seven eight nine ten write written wrote propose describe above below '
  + 'run use take turn switch finish complete start begin continue proceed change keep leave stop wait act quick slow fast easy big bigger small smaller short long old new left right today tomorrow tonight lunch morning yet hold after before another away off over once twice '
  + 'hay hoặc luôn nhé nốt bước cuối cách dùng câu tiếp phần kế hoạch viết sẵn vậy thế này kia giữ bỏ chạy bắt đầu xong nhanh chậm lớn nhỏ trước sau khoan'))
const namesNothing = ({ question, options }: Pick<Decision, 'question' | 'options'>): boolean => [question, ...options].every((text) => content(text).every((word) => NOTHING.has(word)))
/**
 * Whether it is a small thing that can be made the other way tomorrow, and that somebody else than the person can answer, by one word of the model: "Say yes to the
 * landlord?" and "Clap once now?" have none of the words above. It only ever holds back: no answer, a late one or an unsure one is a no. [said]: the agent's message
 * that asks it, whole, as the harm may stand in one step of thirty. One that is not there, or was too long to be kept whole, tells nothing.
 */
export async function isSmall(d: Pick<Decision, 'question' | 'options' | 'spoken'>, said: Pick<ChiefMessage, 'text' | 'cut'> | undefined, access: LookAccess, signal: AbortSignal): Promise<boolean> {
  if (!said || said.cut || (namesNothing(d) && isFinal(said.text))) return false
  const text = [said.text.trim() && `What the agent wrote, all of it:\n${quoted(said.text)}\n`, `The question: ${d.question}`, `As the person would hear it: ${d.spoken}`, `The ways to answer it:\n${d.options.map((option, i) => `${i + 1}. ${option}`).join('\n')}`].filter(Boolean).join('\n')
  const [free = 0] = await chancesOf({ system: prompt(UNDO_PROMPT), text, access, words: ['free', 'ask'], timeoutMs: UNDO_MS, signal }).catch(() => [])
  return free >= SURE
}
