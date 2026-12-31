/**
 * "Tell Mill to cut the paper.", and the model's tool named Oven: it went to Oven, and they heard "Sent to Oven!" (2026-12-31). Whom their words speak to is
 * held against whom it would go to, at the door of every sending (deliver.ts). Names that only stand in what is told say nothing: "tell Mill that Oven is done".
 */
import type { ChiefAgent } from '../types.js'
import { afterYes, isYesOrNo, plain } from './heard.js'
import { mentioned, NAMED } from './names.js'

const VERB = '(?:tell|ask|have|get|let|remind|order|message|notify|bảo|nhờ|nhắn|kêu|nói|nhắc|dặn|báo|hỏi|yêu cầu)'
const LED = '(?:(?:and|then|but|also|please|now|just|yes|yeah|yep|ok|okay|no|sure|so|well|can you|could you|would you|will you|go|và|rồi|còn|nhưng|ừ|dạ|vâng|được|thôi|à|em|chief) )*'
const NEXT = new RegExp(`(?:[,;.!?…]+\\s*|\\s+)(?=${LED}${VERB} )|[.!?;…]+\\s+`, 'iu')
const TOLD = new RegExp(`^${LED}${VERB} (?:(?:the|both|cho|với|cả|giúp|giùm|lại|hộ) )*(@\\d+(?: (?:(?:and|or|và|với|cùng|cả|hay|hoặc) )*@\\d+)*)?`, 'u')
const CALLED = [new RegExp(`^${LED}(@\\d+(?: (?:and |và |với )?@\\d+)*)$`, 'u'), / (?:for|to|cho|với|bên) (@\d+(?: (?:and |và |với )?@\d+)*)(?: (?:please|then|too|nha|nhé|đi|luôn|ạ))*$/u]

/** Whom [heard] speaks to, by id, and whom it names where it speaks to nobody. Undefined: it says "them", "him": who that is only the talk knows. */
export function spokenTo(heard: string, agents: ChiefAgent[]): { to: Set<string>; beside: Set<string> } | undefined {
  const to = new Set<string>(), beside = new Set<string>()
  for (const part of heard.split(NEXT)) {
    const named = mentioned(agents, part).filter(({ score }) => score >= NAMED)
    const said = named.reduce((text, one, at) => text.replace(` ${plain(one.heard)} `, ` @${at} `), ` ${plain(part)} `).replace(/ s (?=@)/gu, ' ').trim()
    const ids = (text = ''): string[] => [...text.matchAll(/@(\d+)/gu)].map(([, at]) => named[Number(at)]!.agent.id)
    const told = TOLD.exec(said)
    if (told) {
      if (!told[1]) return undefined
      ids(told[1]).forEach((id) => to.add(id))
      continue
    }
    // "Mill, cut the paper.", "Yes. Mill.", "cut the paper, Mill".
    const called = part.split(',').flatMap((one) => { const bare = named.reduce((text, its, at) => text.replace(` ${plain(its.heard)} `, ` @${at} `), ` ${plain(one)} `).trim(); return CALLED.flatMap((form) => ids(form.exec(bare)?.[1])) })
    called.forEach((id) => to.add(id))
    named.forEach(({ agent }) => { if (!called.includes(agent.id)) beside.add(agent.id) })
  }
  return { to, beside }
}
/** They speak to others, and not to [id]: nothing of that goes to it. */
export function isForOthers(heard: string, agents: ChiefAgent[], id: string): boolean {
  const is = spokenTo(heard, agents)
  return is !== undefined && is.to.size > 0 && !is.to.has(id) && !is.beside.has(id)
}
/** All of it is told to others: none of it answers [id]. "Yes, and tell Mill to wait" has a yes for whoever asked. */
export const isAllForOthers = (heard: string, agents: ChiefAgent[], id: string): boolean => isForOthers(heard, agents, id) && !isYesOrNo(heard.split(/[,.;!]/u)[0]!) && afterYes(heard) === heard
  && heard.split(NEXT).filter((one) => /\p{L}/u.test(one)).every((part) => isForOthers(part, agents, id))
