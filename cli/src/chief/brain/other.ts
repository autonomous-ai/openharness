/**
 * Whether what they say beside the question before them is about something else. "No, Docs is fine", to "The welcome letter is
 * ready. Send it?", went to the letter's agent as its answer (a walk, 2026-12-29). An answer that names another agent, or
 * another of what waits, is not one to that question by itself, whatever it begins with: they are asked.
 */
import type { ChiefAgent, Decision } from '../types.js'
import { afterYes, clauses, content, isNo, isQuestion, isYes, passesOn, plain, saysNot, saysThanks, tellsWhat } from './heard.js'
import { type Mention, mentioned, NAMED, SURE } from './names.js'

/** Whom [words] names, where they want something told: "tell Docs to wait", "have Docs wait". "Hold the beta launch" may name no agent called "beta". */
export function whomTold(words: string, agents: ChiefAgent[]): string[] {
  const said = plain(words), named = mentioned(agents, words).filter(({ score }) => score >= NAMED)
  return (passesOn(said.replace(/^(?:(?:and|then|also|but|và|rồi|còn) )+/u, '')) ? named : named.filter(({ heard }) => new RegExp(`(?:^| )have (?:the )?${heard} `, 'u').test(said))).map(({ agent }) => agent.id)
}
/** What may stand around a name where somebody is to do what was asked, and says nothing more of it. */
const FILLS = /(?:^| )(?:please|just|to|do|doing|handle|take care of|it|that|this|one|them|for me|instead|then|làm|lo|đi|nhé|nha|ạ|luôn|giúp|hộ|việc|đó|này|nó|em|anh|chị)(?= |$)/gu
const LEAD = /^(?:(?:yes|yeah|yep|yup|ok|okay|sure|go ahead|no|nope|nah|but|please|just|ừ+|ừa|vâng|dạ|không|thôi|nhưng|mà) )+/u, YES_LEAD = /(?:^| )(?:yes|yeah|yep|yup|ok|okay|sure|go ahead|ừ+|ừa|vâng|dạ) /u, NO_LEAD = /(?:^| )(?:no|nope|nah|không|thôi) /u
const GIVES_TO = /^(?:ask|tell|have|let|get|bảo|nhắn|nhờ|kêu|để) @(?= |$)/u, DOES = /(?: |^)(?:do|handle|take care of|làm|lo)(?= |$)/u
const BESIDES = /(?:^| )(?:and|also|as well|too|both|about|cả|cũng|nữa|và|ask|tell|have|let|get|give|bảo|nhắn|nhờ|hỏi|kêu|để|giao|cho)(?= |$)/gu
/** Whom they name, and what they say with @ for that name. */
const namedOne = (words: string, agents: ChiefAgent[]): { id: string; said: string } | undefined => {
  const named = mentioned(agents, words).filter(({ score }) => score >= NAMED), said = ` ${plain(words)} `
  if (new Set(named.map(({ agent }) => agent.id)).size !== 1) return undefined
  const at = named.find(({ heard }) => said.includes(` ${plain(heard)} `))
  return at && { id: at.agent.id, said: said.replace(` ${plain(at.heard)} `, ' @ ').trim() }
}
/** Behind a yes they name somebody, and nothing that is to be done: "Yes, ask Harbor as well." */
export const onlyNames = (words: string, agents: ChiefAgent[]): boolean => {
  const one = namedOne(words, agents), lead = LEAD.exec(one?.said ?? '')?.[0] ?? ''
  return one !== undefined && YES_LEAD.test(lead) && !NO_LEAD.test(lead) && one.said.slice(lead.length).replace(BESIDES, '').replace(FILLS, '').replace('@', '').trim() === ''
}
/** To "Pay them?" of another agent: "Yes, ask Harbor." and "Let Harbor do it." have that done by Harbor. [option]: what would be done, whose first word they may say as well.
 *  Undefined: it says more, names nobody or several, or only has that one asked or told of it. */
export function givenTo(words: string, option: string, agents: ChiefAgent[]): string | undefined {
  const one = namedOne(words, agents), lead = LEAD.exec(one?.said ?? '')?.[0] ?? '', rest = one?.said.slice(lead.length) ?? '', behind = rest.replace(GIVES_TO, '')
  if (!one || behind === rest || isQuestion(words)) return undefined
  // With no yes before it, "ask Harbor" may be for anything: that Harbor is to do it stands there.
  if ((!YES_LEAD.test(lead) || NO_LEAD.test(lead)) && !DOES.test(rest)) return undefined
  // "Ask Harbor to pay them." names what is done, and "to pay the first one" is another thing.
  const its = plain(option).split(' ')[0]!, left = behind.replace(FILLS, '').trim()
  return left === '' || left === its ? one.id : undefined
}
/** Of those, whom it is told to: "tell Site to ask Garden for the list" is Site's alone. */
export function toldTo(words: string, agents: ChiefAgent[]): string[] {
  const to = whomTold(words, agents)
  if (to.length < 2) return to
  const said = ` ${plain(words)} `, all = mentioned(agents, words).filter(({ agent }) => to.includes(agent.id)).map(({ agent, heard }) => ({ id: agent.id, from: said.indexOf(` ${plain(heard)} `), length: plain(heard).length + 1 })).sort((a, b) => a.from - b.from)
  let end = 0, isTold = true
  return all.filter(({ from, length }, i) => {
    const between = said.slice(end, from).trim()
    if (i > 0 && !JOINS.test(between)) isTold = NEXT.test(between)
    end = from + length
    return isTold
  }).map(({ id }) => id)
}
/** "Tell Site and Garden", and "tell Site to wait, and Garden to go on". */
const JOINS = /^(?:(?:and|or|both|also|too|then|the|to|và|với|cùng|cả|cho|con|bên)(?: |$))*$/u, NEXT = /(?:^| )(?:and|và)(?: (?:also|then|tell|ask|have|the|nhắn|bảo|cho|con|bên))*$/u
/** What of [heard] can be an answer: not what they ask Chief, nor an order for an agent it names. */
const answering = (heard: string, agents: ChiefAgent[]): string[] => clauses(heard).filter((one) => !whomTold(one, agents).length)

/** What of [heard] is for [asker]: without an order for another agent, and '' where that is all there is. "Yes, and tell the price page to use
 *  title 2" had gone to the one that asked as it was (2026-12-29). */
export function theirPart(heard: string, agents: ChiefAgent[], asker: string): string {
  const all = clauses(heard), own = all.filter((one) => !whomTold(one, agents).some((id) => id !== asker))
  return own.length === all.length ? heard : own.join(', ')
}

/** For so long after it was sent they may still change it. */
export const CHANGE_MS = 2 * 60_000
/** Those they just answered, by what they could choose there: "the white one was what I wanted" is about that, and not about what
 *  is before them since. */
export const answeredLately = (all: Decision[], at: number): Decision[] => all.filter((d) => d.how === 'said' && d.called !== undefined && at - Date.parse(d.called) < CHANGE_MS).map((d) => ({ ...d, topic: `${d.topic ?? ''} ${d.options.join(' ')}` }))
/** The agents they name, but for one whose name is a word of the question itself, where no name stands: "hold the beta launch until Friday", to
 *  "Open the beta tonight?", speaks of no agent called "beta". */
export function othersNamed(heard: string, asked: Pick<Decision, 'spoken' | 'question' | 'options' | 'topic'> | undefined, agents: ChiefAgent[]): Mention[] {
  const its = new Set(asked ? content(`${asked.spoken} ${asked.question} ${asked.options.join(' ')} ${asked.topic ?? ''}`) : [])
  return mentioned(agents, heard).filter((one) => one.score >= SURE || !content(one.heard).length || !content(one.heard).every((word) => its.has(word)))
}
const GIVEN = /^(?:(?:please|just|cứ|thì|thôi) )*(?:tell|ask|let|have|get|give|hand|send|pass|leave|bảo|hỏi|để|nhờ|cho|kêu|gọi|đưa|giao|nhắn|nói)(?= )|(?:^| )(?:do|does|did|handle|làm|lo) (?:it|that|this|them)$| (?:đi|nhé|nha|làm)$/u
const TELLS_OF = /^(?:i|we|they|it|that|this|those|these|he|she|my|our|the \p{L}+|anh|chị|em|mình|tôi|nó|họ|cái) .*@|^@(?: (?:and|or|và|với) @)* (?!is (?:to|fine|ok|okay|good|better|enough|right|free|next)(?: |$))(?:is|are|was|were|has|have|had|\p{L}+n t|still|already|always|never|just|said|told|paid|sent|need|use|want|like|love|\p{L}{2,}(?:s|ed)|đang|cần|còn|dùng|xài|nói|bảo|chưa|đã|vẫn|muốn|thích|trả|giữ|mới|cũng)(?= |$)/u
/** "No, Harbor is using them.", "Không, Sóng đang dùng.": another agent stands in the reason of their no, and is given nothing. "No, Harbor.", "No, ask Harbor." and "No, Harbor should do it." are of that one. */
export function tellsOfAnother(heard: string, agents: ChiefAgent[]): boolean {
  const [, rest] = /^\s*(?:no|nope|nah|không|khoan|đừng)\s*[,.!–-]\s*(\S[^]*)$/iu.exec(heard) ?? []
  if (!rest || isQuestion(heard)) return false
  const said = mentioned(agents, rest).reduce((all, one) => ` ${all} `.replaceAll(` ${plain(one.heard)} `, ' @ ').trim(), plain(rest))
  return said.includes('@') && !GIVEN.test(said) && TELLS_OF.test(said)
}
/** They name another agent than [asked] is of, or another of what waits. */
export function namesOther(heard: string, asked: Decision, open: Decision[], agents: ChiefAgent[]): boolean {
  if (tellsOfAnother(heard, agents)) return false
  const said = answering(heard, agents).join(', '), about = `${asked.spoken} ${asked.question} ${asked.options.join(' ')} ${asked.topic ?? ''}`
  const own = new Set([asked.agent, ...asked.also?.map((side) => side.agent) ?? [], ...mentioned(agents, about).map((one) => one.agent.id)])
  if (mentioned(agents, said).some((one) => one.score >= NAMED && !own.has(one.agent.id))) return true
  // Of a topic one word is enough, where nothing else that waits has it and the question itself does not.
  const others = open.filter((d) => d.id !== asked.id).map((d) => [...new Set(content(d.topic ?? ''))]), known = new Set(content(about)), words = new Set(content(said))
  return others.some((topic) => topic.some((word) => words.has(word) && !known.has(word) && others.filter((one) => one.includes(word)).length === 1))
}

/** The yes or no it begins with, or that stands by itself in it. */
export function yesOrNoIn(heard: string): string | undefined {
  const first = /^\s*([\p{L}\p{M}]+)/u.exec(heard)?.[1] ?? ''
  return [...clauses(heard), first].find((one) => isYes(one) || isNo(one))
}

const AS_WELL = /(?:^| )(?:and|also|too|as well|both|và|cả|cũng|nữa|luôn)(?= |$)/u
const OF_ONE = /(?:^| )(?:from|of|by|about|in|at|on|with|like|của|từ|về|ở|trong|như)(?: the)?$/u
/** What only says that it is to be done, behind whom: "bảo Docs làm đi". */
const DO_IT = /(?:[\s,]+(?:làm|thay|luôn|đi|nha|nhé|với))+[\s.!…]*$/iu
/** Behind their yes there is only that those are to have it, or to do it: "tell Docs", "Docs should do it", "để Docs làm đi". One that is only spoken of ("Docs said so", "I'll tell Docs") is asked about. */
const TO_THEM = /^(?:(?:please|but|and|also|just|mà|thì|nhưng|và) )*(?:(?:tell|ask|have|let|get|to|for|(?:send|give|pass)(?: (?:it|that|this))?(?: on)? to|nhắn|bảo|nói|cho|để|nhờ|kêu|(?:gửi|đưa|giao)(?: cho)?) )?(?:cả )?@(?: (?:and|và|với|,)? ?@)*(?:(?: (?:to|should|can|could|cũng))? (?:do|làm|lo)(?: (?:it|that|this))?| (?:it|that|this))?(?: (?:too|also|as well|instead|please|now|then|both|thay|luôn|đi|nha|nhé|với|nữa|cũng|cả))*$/u
/**
 * "Yes. Tell Docs.", to what was offered for Shop: a yes, and behind it a name and nothing to do of its own. What was offered is for Docs, then. Behind a full stop the yes
 * had been read by itself, and Shop got it (2026-12-31); the recognizer sets those as it likes. [to]: whom it was for. isPlain: nothing else is said, so it can go at once. Undefined where they name no other, or say more of that one.
 */
export function yesForOther(heard: string, agents: ChiefAgent[], to: readonly string[], agrees: (words: string) => boolean): { agents: string[]; isPlain: boolean } | undefined {
  const [, first = '', then = ''] = /^\s*([^.!?…,]+)[.!…,]+\s+(\S[^]*)$/u.exec(heard) ?? [], behind = afterYes(heard)
  const rest = behind !== heard ? behind : agrees(first) ? then : '', lead = heard.slice(0, heard.length - rest.length)
  if (!rest || isNo(lead) || !(isYes(lead) || agrees(lead)) || isQuestion(rest) || saysNot(rest) || saysThanks(rest)) return undefined
  const all = mentioned(agents, rest).filter(({ score }) => score >= NAMED), named = [...new Set(all.map(({ agent }) => agent.id))]
  // "The ones from Shop." says which, and nobody it is for.
  if (all.some((one) => OF_ONE.test(plain(rest).split(` ${plain(one.heard)}`)[0]!)) || named.every((id) => to.includes(id)) || tellsWhat(rest.replace(DO_IT, ''), all.map((one) => one.heard))) return undefined
  const as = plain(rest).replace(/(?<=(?:^| )(?:làm|lo|thay)) luôn(?= |$)/gu, ''), agents_ = AS_WELL.test(as) && !(named.length > 1 && !/(?:^| )(?:also|too|as well|cũng|nữa|luôn)(?= |$)/u.test(as)) ? [...new Set([...to, ...named])] : named
  const only = all.map((one) => plain(one.heard)).sort((a, b) => b.length - a.length).reduce((left, name) => left.replaceAll(` ${name} `, ' @ '), ` ${plain(rest).replaceAll(' ', '  ')} `).replace(/ +/gu, ' ').trim()
  return { agents: agents_, isPlain: TO_THEM.test(only) }
}
