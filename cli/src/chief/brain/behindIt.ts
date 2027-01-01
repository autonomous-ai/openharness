/**
 * What stands behind an order in the same breath, once the order itself has gone: they take it back, give it to somebody else, or say more of it.
 * The second reader tells (reads.ts), asked as it is of any question. A no has to be one to the order itself ("Does Walnut do this?"), and whom else
 * they name is put as a choice between the two: code knows that Beacon is an agent, and the reader does not. Of 150 made-up ones in English and
 * Vietnamese 141 were read as they were meant, in 0.4 s (testing/behindScore.ts).
 */
import type { ChiefAgent } from '../types.js'
import { plain, type Tongue } from './heard.js'
import { handles, shorten, twinsOf } from './names.js'
import type { Heard, Reading } from './reads.js'

export type Behind = 'stops' | 'other' | 'more'
/** As [who] was told to do [words], and they said [behind] right after it. [other]: the agent that they name there. */
export function asBehind(who: string, words: string, behind: string, tongue: Tongue, other?: string): Heard {
  const isVi = tongue === 'vi', told = isVi ? `Đã giao cho ${who}: ${words}.` : `${who} was told: ${words}.`
  const [question, options] = other
    ? [isVi ? `Ai làm việc này, ${who} hay ${other}: ${words}?` : `Who does this, ${who} or ${other}: ${words}?`, [who, other]]
    : isVi ? [`${who} làm việc này: ${words}?`, [`Đúng, ${who} làm, và đây là làm thế nào`, 'Không, dừng lại, không ai làm nữa']] : [`Does ${who} do this: ${words}?`, [`Yes, ${who} does it, and this is how`, 'No, stop it, nobody does it now']]
  return { d: { question, options, spoken: `${told} ${question}` }, since: [], heard: behind }
}
/** It goes on from what was said, or says like what: that takes nothing back, and gives it to nobody. */
const GOES_ON = /^(?:but|and|like|nhưng|và|rồi|như|giống)(?= |$)/u
export const goesOn = (behind: string): boolean => GOES_ON.test(plain(behind))
/** From here on it is that. Below it, all they said goes to whoever has the first of it, who reads it itself. */
const STOPS = 0.8, OTHER = 0.7
export function behindOf(reading: Reading | undefined, behind: string, isOther: boolean): Behind {
  if (!reading || goesOn(behind)) return 'more'
  const { options: [, second = 0], ways } = reading
  if (isOther) return second >= OTHER ? 'other' : 'more'
  return second + ways.over + ways.later >= STOPS ? 'stops' : 'more'
}

/** Before what they mean instead: "no wait,", "à nhầm,", "ý là". */
const TURNS = /^(?:(?:no|nope|nah|wait|oh|hmm?|sorry|actually|rather|well|i mean(?:t)?|i meant to say|à|ơ|ờ|ừ|mà|không|khoan|đã|nhầm(?: rồi)?|thôi|ý (?:mình |tôi |anh |chị )?là)(?: |$))+/u
/** A limit to the order before it, whatever its words look like: "nhưng đừng sửa gì" has the "gì" of a question. */
export const limitsIt = (behind: string): boolean => /^(?:but|nhưng)(?= )/u.test(plain(behind)) && !behind.includes('?')
export const turnsRound = (behind: string): boolean => TURNS.test(plain(behind))
/** What gives it to somebody, and says nothing of what is to be done. */
const HANDS = new Set('tell ask have let give hand pass get make to for it that this do does did can should could will is take takes handle one not instead better work job bảo nói nhờ để cho giao chuyển qua sang đưa kêu hỏi làm lo việc vụ cái đó này kia mới đúng thì hơn chứ cơ phải là của giúp thay luôn hãy người'.split(' '))
/** The order [first] was for whom [was] names. Behind it they name [name], and nothing else that is to be done: it is that order, for that one. Else what
 *  they said behind it is the order. */
export function forOther(first: string, was: string, behind: string, name: string): string {
  const its = plain(behind).replace(TURNS, ''), known = new Set(plain(`${first} ${name} ${was}`).split(' '))
  if (its.split(' ').some((word) => !known.has(word) && !HANDS.has(word))) {
    const words = behind.trim().split(/\s+/u), from = words.findIndex((_, i) => plain(words.slice(i).join(' ')) === its)
    return from < 0 ? its : words.slice(from).join(' ')
  }
  const at = first.toLowerCase().indexOf(was.toLowerCase())
  return at < 0 ? '' : `${first.slice(0, at)}${name}${first.slice(at + was.length)}`
}

/** "No, the other one.", right after an order went to [to], and another has the same name: that one. "Wrong one." is that too, where two have it.
 *  "The one in Cursor", "Docs in Cursor": as what tells them apart says. Undefined: they say more than that, or mean the one that has it. */
export function otherMeant(heard: string, to: string, agents: ChiefAgent[]): string | undefined {
  const its = agents.find(({ id }) => id === to), twins = its ? twinsOf(its, agents) : []
  if (!its || !twins.length || heard.includes('?')) return undefined
  const name = plain(shorten(its.name)), words = plain(heard).replace(LEADS, ''), rest = words.replace(NOT_THAT, '').replace(LEADS, '').replace(MEANS, '').replace(ENDS, '').trim()
  const names = handles(agents), apart = (agent: ChiefAgent): string[] => { const say = plain(names.get(agent.id) ?? ''), where = say.slice(name.length + 1); return say.startsWith(`${name} `) ? [say, `the ${say}`, `the one ${where}`, where] : [] }
  const said = twins.filter((one) => apart(one).includes(rest))
  if (said.length === 1) return said[0]!.id
  const isOther = rest ? OTHERS.has(rest) || rest === `the other ${name}` || rest === `${name} kia` : words !== '' && NOT_THAT.test(`${words} `)
  return isOther && twins.length === 1 ? twins[0]!.id : undefined
}
const LEADS = /^(?:(?:no|nope|nah|oh|wait|sorry|actually|oops|chief|à|ơ|ê|không|khoan|nhầm|rồi)(?: |$))+/u
const NOT_THAT = /^(?:not (?:that|this)(?: one)?|(?:(?:that|it) (?:s|is|was) )?(?:the )?wrong (?:one|agent)|(?:không phải|nhầm) (?:cái|đứa|con)(?: (?:đó|đấy|này))?)(?: |$)/u
const MEANS = /^(?:(?:i )?(?:mean|meant)|(?:(?:it|that) (?:s|is|was) )?(?:meant )?for|(?:tell|to|give it to|send it to)|ý là|gửi cho|cho|bảo) /u
const ENDS = / (?:please|instead|not that one|not this one|nhé|đi|cơ|mà)$/u
const OTHERS = new Set(['the other one', 'the other', 'other one', 'the other agent', 'the second one', 'cái kia', 'đứa kia', 'con kia'])
