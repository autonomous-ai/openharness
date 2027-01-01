/**
 * "Tell Falcon to fix them.", behind "Harbor found two broken links.": Falcon knows of no links. The thing goes in by its name, or they are asked what.
 * Whether an order lacks its thing is asked here alone: as the model is told of their words, as it calls tell, and as one is read back.
 */
import type { ChiefAgent } from '../types.js'
import type { Turn } from './deliver.js'
import { asksNicely, content, isOrder, isQuestion, isYes, plain } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { isOfThemselves } from './quickOne.js'
import { sentences } from './speech.js'
import { isBareOrder, pointerIn, toldLast, whichThingSaid } from './thatOne.js'

type Talk = Pick<Turn, 'heard' | 'before' | 'talk' | 'asked'>
/** What was last spoken of is another agent's than [agent]'s. An order of theirs to that one they name themselves: "the same green". */
export function toldOfAnother({ before, talk }: Pick<Talk, 'before' | 'talk'>, agent: string, agents: ChiefAgent[]): boolean {
  const last = talk?.at(-1), isNamed = (words: string): boolean => mentioned(agents, words, () => true).some((one) => one.score >= NAMED && one.agent.id !== agent)
  return isNamed(before) || (last !== undefined && !isOrder(last.heard) && isNamed(`${last.heard} ${last.said}`))
}
/** Where [agent]'s own question is before them, or it was told something just now, "it" is that, for it and for them. */
export const knowsIt = (agent: string, { asked, talk }: Pick<Talk, 'asked' | 'talk'>): boolean => (asked !== undefined && [asked, ...asked.also ?? []].some((one) => one.agent === agent)) || talk?.at(-1)?.sent?.some((one) => one.agent === agent) === true
/** Their own words say "it" too: where they name the thing, one that leaves it out is the model's to mend (fits.ts). */
const POINTS = /(?:^| )(?:it|this|that|these|those|them|nó|chúng|(?:cái|điều|chuyện|việc) (?:đó|này|ấy|kia|nãy)|như vậy)(?= |$)/u
export const saysOnlyIt = (heard: string): boolean => POINTS.test(plain(heard))
/** So long what it did last is what "it" is for its agent, where nobody spoke of anything else. */
const WORK_MS = 12 * 3_600_000
/** "Tell Falcon to print it.", and nothing was told before: what Falcon works on, or has just done, or what they spoke of with Chief. "Them" are more than that one thing, and a way ("như vậy") is no thing. */
function isOfItsWork({ talk }: Talk, agent: ChiefAgent | undefined, order: string, agents: ChiefAgent[]): boolean {
  const last = talk?.at(-1), isOf = last !== undefined && !isOrder(last.heard) && mentioned(agents, `${last.heard} ${last.said}`, () => true).some((one) => one.score >= NAMED && one.agent.id === agent?.id)
  // "Let Falcon do it." has it go on.
  if (isOf || /(?:^do (?:it|that)| like (?:it|that|this)|(?:^| )như vậy)$/u.test(plain(order))) return true
  return !/^(?:them|these|those|chúng|mấy|những)/u.test(pointerIn(order) ?? '') && agent !== undefined && (agent.state === 'working' || agent.state === 'asking' || (agent.last > 0 && Date.now() - Date.parse(agent.at) < WORK_MS))
}
/** What [sentence] has the one named [name] in it do: "Okay, can you tell Falcon to fix them?" is "fix them". Undefined: it orders nothing of that one. */
function orderIn(sentence: string, name: string): string | undefined {
  if (isQuestion(sentence) && !asksNicely(sentence)) return undefined
  const at = sentence.toLowerCase().indexOf(name.toLowerCase()), head = plain(sentence.slice(0, at)), tail = sentence.slice(at + name.length), does = tail.replace(/^(?:\s+ơi)?[\s,:]+(?:to )?/iu, '').replace(/[\s.?!…]+$/u, '')
  if (!does) return sentence.slice(0, at).replace(/[\s,]+$/u, '')
  return /(?:^| )(?:tell|ask|have|get|let|bảo|nhắn|nhờ|kêu|nói với)$/u.test(head) || /^(?:\s+ơi|\s*[,:])/iu.test(tail) ? does : undefined
}
/** [order] to [agent] says no more of its thing than "them", and that agent cannot know what it is. [waits]: whose questions are open. What nobody's news told goes along with it (`withWhatBefore`). */
export function lacksIt(turn: Talk, agent: string, order: string, agents: ChiefAgent[], waits: readonly string[]): boolean {
  const { heard, before } = turn
  return saysOnlyIt(heard) && !isYes(heard) && !isOfThemselves(before) && !waits.includes(agent) && !knowsIt(agent, turn) && isBareOrder(order, heard, before)
    // A question before them names what they speak of, and "Fix what?" does not.
    && (toldLast(before) === '' ? !(before.includes('?') && content(before).length > 2) && !isOfItsWork(turn, agents.find(({ id }) => id === agent), order, agents) : toldOfAnother(turn, agent, agents))
}
/** What the model is told of it before it writes: told only as its first call was refused, it took a second more, and asked "Put what?" where one thing alone could be meant (2027-01-01). */
export function thingLine(turn: Talk, agents: ChiefAgent[], waits: readonly string[], nameOf: (id: string) => string): string | undefined {
  for (const { agent, heard } of mentioned(agents, turn.heard).filter(({ score }) => score >= NAMED)) {
    const order = orderIn(sentences(turn.heard).find((one) => one.toLowerCase().includes(heard.toLowerCase())) ?? turn.heard, heard), it = order && pointerIn(order)
    if (!order || !it || !lacksIt(turn, agent.id, order, agents, waits)) continue
    const told = toldLast(turn.before), act = plain(order), which = whichThingSaid(order).replace(/^\[\w+\] /u, '')
    return told === ''
      ? `${nameOf(agent.id)} does not know what "${it}" is in "${act}". Where one of you two named that thing in this talk, put its name in place of "${it}", in tell, at your first call. Where nobody did, send nothing, and ask only "${which}".`
      : `By "${it}" in "${act}" they mean a thing in what you said last: "${told}" ${nameOf(agent.id)} has not heard that. In tell, at your first call, put the name of that thing in place of "${it}": one phrase out of those words, and nothing else of them. It is the one that the order fits: do not ask. Only where two things there fit it alike, send nothing, and ask only "${which}".`
  }
  return undefined
}
