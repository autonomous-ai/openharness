/**
 * What they ask of an agent's own work, and nobody has said: Chief asks that agent, and says that it does. "Should I ask Falcon, ‘how long does it take’?" had them
 * say it twice. Only a plain question, in their own words, that has it do nothing: "can Docs paint the door red?" is a wish, "should Docs drop the table?" is
 * theirs to say, and of what cannot be taken back nothing goes without their yes. In doubt they are asked, as ever.
 */
import type { ChiefAgent } from '../types.js'
import { asksIfAny, asksView, beginsNo, content, isOrder, isQuestion, isShaky, isYesOrNo, ordersIt, plain, wishesForWork, type Tongue } from './heard.js'
import { lastingOf } from './lasting.js'
import { leadsWithYes } from './opening.js'
import { mentioned, NAMED } from './names.js'

/** One plain question begins like this, or in Vietnamese has such a word. */
const PLAINLY = /^(?:(?:and|so|but|then|well|chief|hey) )*(?:what|which|when|where|who|whose|why|how|is|are|was|were|does|do|did|has|have|had)(?= )|(?:^| )(?:gì|nào|ai|đâu|sao|mấy|bao nhiêu|bao lâu|bao giờ|không|chưa|hay|à|hả)(?= |$)/u
/** Asked like that, it would have something done, or says how they want it: "is it okay if Docs waits", "why not drop it", "Docs dừng lại được chưa". */
const WISHES = new RegExp(`(?:^| )(?:${[
  'please', 'can', 'could', 'would', 'will', 'should', 'shall', 'may', 'might', 'must', 'wouldn t', 'couldn t', 'shouldn t', 'can t', 'won t', 'able to', 'going to', 'gonna', 'finally', 'better', 'rather', 'instead', 'let s', 'have to', 'need to',
  '(?:okay|ok|fine|alright|all right|allowed|safe|possible|time) (?:if|to|for|that)', 'why (?:not|don t|doesn t|isn t|aren t)', 'how about', 'what about', 'what if', '(?:do|does|did) (?:we|i) (?:want|need|have)',
  'giúp', 'giùm', 'dùm', 'hộ', 'nhờ', 'làm ơn', 'nên', 'hay là', 'hay thôi', 'thử', 'luôn', 'đi', 'nhé', 'nha', 'được', 'chịu', '(?<!bản )sao (?:\\p{L}+ ){0,2}không', 'thì sao nếu', 'khỏi', 'thôi', 'đừng', 'khoan',
].join('|')})(?= |$)`, 'u')
/** Said of what "would be in the report", none of these wants it done. */
const WOULD_BE = /^(?:what|which|how (?:long|much|many|often|big)|where|when|who) (?:\p{L}+ ){0,2}(?:would|will|can|could) (?:\p{L}+ ){0,2}(?:be|take|cost|look|happen|change|get|see|have|need)(?= |$)/u
/** Of Chief, or of what it has just said. */
const OF_CHIEF = /(?:^| )(?:you|your|yours|theo em|em (?:nghĩ|thấy|chọn|là)|what was that|what time|mấy giờ rồi|needs? me|cần (?:anh|chị|mình|tôi))(?= |$)|^(?:what|huh what|sorry|pardon|gì|gì cơ|cái gì|là sao|sao|sao cơ|hả|ai|đâu)$/u
/** What an agent would write back is not for a loudspeaker, nor for its chat. */
const SECRET = /(?:^| )(?:passwords?|passcode|secrets?|tokens?|api keys?|credentials?|pin|mật khẩu|mã bí mật|khóa api|khoá api|mã pin)(?= |$)/u
/** "It", "that": which one, only the talk tells. */
const POINTS = /(?:^| )(?:it|its|that|this|them|those|these|they|he|she|nó|đó|này|kia|ấy|vậy|thế)(?= |$)/u
/** A word that asks, where the recognizer wrote no question mark. */
const ASKS = /(?:^| )(?:what|which|when|where|who|whose|why|how|mấy|bao nhiêu|bao lâu|khi nào|chỗ nào|ở đâu|cái gì|vì sao|tại sao)(?= |$)/u
/** "Sao phải đổi?" has "phải đổi" in it, and wants nothing changed. */
const WHY = /^(?:(?:and|so|but|well|thế|vậy|mà) )*(?:why|sao|tại sao|vì sao)(?= )/u
/** So long a question goes as it was said. */
const LONGEST = 200

/** So long after it was asked it is at it still, and is not asked the same again. */
export const ASKED_MS = 10 * 60_000
/** [words] ask [agents] something about their own work. [isModels]: the model takes them for a question, too. [isOfIts]: they answer a question of its own with it, or had asked it for that: what "it" is, it knows. */
export function asksOfWork(words: string, agents: string[], all: ChiefAgent[], { unsure, isOfIts, isModels = false }: { unsure?: string[]; isOfIts: boolean; isModels?: boolean }): boolean {
  const said = plain(words), named = mentioned(all, words).filter(({ score }) => score >= NAMED).map((one) => one.agent.id)
  // "How long does it take? Start it tonight.", "yes, but how long?": there is more in it than the question.
  const isOne = !/[.?!;:…,–—][\s"”»]*\S/u.test(words.trim()) && (asksIfAny(words) || (!leadsWithYes(words) && !beginsNo(words) && !isYesOrNo(words.split(' ')[0]!)))
  return isOne && (isQuestion(words) || (isModels && ASKS.test(said))) && words.length <= LONGEST && (PLAINLY.test(said) || (isModels && ASKS.test(said))) && (WOULD_BE.test(said) || !WISHES.test(said))
    && !OF_CHIEF.test(said) && !SECRET.test(said) && !asksView(words) && !isOrder(words) && (WHY.test(said) || !wishesForWork(words)) && !ordersIt(words, named.length ? mentioned(all, words).map(({ heard }) => heard) : [])
    && !isShaky(words, unsure) && lastingOf(words, all.map(({ name }) => name)) === undefined && named.every((id) => agents.includes(id)) && (isOfIts || (content(words).length > 0 && !POINTS.test(said)))
}
/** What the model would ask is what they asked, in whatever words. */
export function isTheirs(question: string, words: string): boolean {
  const [its, own] = [content(question), content(words)], isShort = !its.length || !own.length, of = isShort ? plain(question).split(' ') : its, said = new Set(isShort ? plain(words).split(' ') : own)
  return of.filter((one) => said.has(one)).length * 2 >= Math.min(of.length, said.size)
}

export const askingSaid = (who: string[], tongue: Tongue): string => (tongue === 'vi' ? `Đang hỏi ${listed(who, 'và')}.` : `I'm asking ${listed(who, 'and')}.`)
const listed = (who: string[], and: string): string => (who.length < 2 ? who.join('') : `${who.slice(0, -1).join(', ')} ${and} ${who.at(-1)}`)
