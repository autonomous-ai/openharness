/**
 * Whether what they say beside the question before them is about something else. "No, Docs is fine", to "The welcome letter is
 * ready. Send it?", went to the letter's agent as its answer (a walk, 2026-12-29). An answer that names another agent, or
 * another of what waits, is not one to that question by itself, whatever it begins with: they are asked.
 */
import type { ChiefAgent, Decision } from '../types.js'
import { afterYes, clauses, content, isNo, isQuestion, isYes, passesOn, plain, saysNot, saysThanks, saysWhen, tellsWhat } from './heard.js'
import { type Mention, mentioned, NAMED, SURE } from './names.js'
import { hasNear } from './nearName.js'
import { sentences } from './speech.js'

/** Whom [words] names, where they want something told: "tell Docs to wait", "have Docs wait". "Hold the beta launch" may name no agent called "beta". */
export function whomTold(words: string, agents: ChiefAgent[]): string[] {
  const said = plain(words), named = mentioned(agents, words).filter(({ score }) => score >= NAMED)
  return (passesOn(said.replace(/^(?:(?:and|then|also|but|và|rồi|còn) )+/u, '')) ? named : named.filter(({ heard }) => new RegExp(`(?:^| )have (?:the )?${heard} `, 'u').test(said))).map(({ agent }) => agent.id)
}
/** [words] are an order to others than [id]: "ask Lamp to draw the map, but keep it small". Put another way it is found by orderToOne.ts. */
export function ordersOther(words: string, agents: ChiefAgent[], id: string): boolean {
  const told = whomTold(words, agents)
  return told.length > 0 && !told.includes(id)
}
/** What may stand around a name where somebody is to do what was asked, and says nothing more of it. */
const FILLS = /(?:^| )(?:please|just|to|do|doing|handle|take care of|it|that|this|one|them|for me|instead|then|thanks|thank you|cảm ơn|làm|lo|đi|nhé|nha|ạ|luôn|giúp|hộ|việc|đó|này|nó|em|anh|chị)(?= |$)/gu
const LEAD = /^(?:(?:actually|well|hmm|oh|wait|sorry|à|thật ra|yes|yeah|yep|yup|ok|okay|sure|go ahead|no|nope|nah|stop(?! @)|forget it|but|please|just|not (?:now|yet|today)|maybe later|later|ừ+|ừa|vâng|dạ|không|thôi|khoan(?: đã)?|để sau|chưa|nhưng|mà) )+/u, YES_LEAD = /(?:^| )(?:yes|yeah|yep|yup|ok|okay|sure|go ahead|ừ+|ừa|vâng|dạ) /u, NO_LEAD = /(?:^| )(?:no|nope|nah|stop|forget it|not (?:now|yet|today)|later|không|thôi|khoan(?: đã)?|để sau|chưa) /u
const GIVES_TO = /^(?:ask|tell|have|let|get|bảo|nhắn|nhờ|kêu|để) @(?= |$)/u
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
/** Said of the same: "let Harbor settle it", to "Pay it?". */
const SAME_VERBS = [/^(?:pay|settle|trả|đóng|thanh)$/u, /^(?:delete|remove|erase|drop|clear|clean|xóa|bỏ|dọn)$/u, /^(?:post|publish|send|share|release|đăng|gửi)$/u, /^(?:open|share|mở)$/u]
/** "Do the deleting", "handle the payment", "lo việc xóa": what is done stands in it as a thing. */
const DOES_A = /^(?:do|does|handles?|makes?|manages?|làm|lo|xử lý) (?:(?:the|all|of|this|that|việc|vụ|chuyện|cái) )*/u
const AS_THING: Array<[RegExp, string]> = [[/^(?:delet(?:ing|ion)|remov(?:ing|al)|erasing|clearing(?: (?:up|out))?|clean(?:ing)? ?(?:up|out)?)(?= |$)/u, 'delete'], [/^(?:pay(?:ing|ments?)|settling)(?= |$)/u, 'pay'], [/^(?:publish(?:ing)?|publication|posting|releas(?:e|ing)|sending|sharing)(?= |$)/u, 'publish'], [/^(?=(?:xóa|dọn|trả|thanh toán|thanh tóan|đăng|gửi)(?: |$))/u, '']]
const asVerb = (act: string): string => { const thing = act.replace(DOES_A, ''), way = thing === act ? undefined : AS_THING.find(([how]) => how.test(thing)); return way ? thing.replace(way[0], way[1]).trim() : act }
/** To pay, delete or publish, by the word [act] begins with: "Trả đi.", whatever it is that is paid. To open a thing may show it to others: "The beta is ready. Open it?". */
export const isGraveVerb = (act: string): boolean => SAME_VERBS.some((same) => same.test(spelt(act).split(' ')[0]!))
/** One spelling for both places of the tone. */
const spelt = (words: string): string => plain(words).replace(/oá(?= |$)/gu, 'óa').replace(/oà(?= |$)/gu, 'òa').replaceAll('uỷ', 'ủy')
/** "I want Harbor to pay it.", "That's for Harbor.", "Việc đó của Sóng." And "give it to Harbor", which may be the thing itself: only behind a no, and not where it is to be sent. */
const FOR_IT = /^(?:(?:i|we) (?:want|d like|would like|d rather(?: have)?|prefer)|(?:that s|that is|it s|this is|that one s) for|leave (?:it|that|this|them) to|(?:anh |em |chị )?muốn|giao(?: (?:nó|việc đó|việc này))? cho|(?:việc )?(?:đó|này) (?:là )?(?:của|cho)) (?=@(?: |$))/u
const HANDS_IT = /^(?:give|pass|hand) (?:it|that|this|them) to (?=@(?: |$))/u
/** It is done, or is none of it: "Harbor trả rồi.", "Harbor already pays it.", "Harbor shouldn't." */
const IS_DONE = /(?: |^)(?:rồi|already|paid|xong|chưa|not|never|không|đừng|chẳng|(?:do|does|did|wo|ca|should|could|would|must|is)n t)(?= |$)/u
const UNIT = '(?:euros?|dollars?|bucks|pounds?|đô|đồng|euro|k|nghìn|ngàn|triệu|trăm|tỷ)'
/** So much, and no more: "60", "60 dollars", "500 nghìn", "at most 60", "half". */
const SO_MUCH = new RegExp(`^(?:(?:only|just|chỉ) )?((?:(?:at most|up to|no more than|tối đa|nhiều nhất) )?\\d[\\d ]*(?: ${UNIT})*|(?:at most |up to )?half|một nửa|phân nửa)(?: (?:only|thôi))?$`, 'u')
const SMALL = /^(?:the|a|an|all|of|for|us|me|my|our|cái|hết|cả|please|now|only|chỉ|thôi)$/u
/** "Let Lamp take care of it.", "Lamp should fix it.", "Để Lamp lo.": that Lamp is to do it stands there. A name with a yes or a no alone is none of that, as the ear may have got it wrong. Behind "No, " it stands as
 *  well, and leaves out the one that asks: that was asked about first (2027-01-01). "Không để Lamp làm." may be "don't let", and "not now" puts it off. */
const HANDS_OVER = /^(?:(?:let|have|get) @ (?!know )\S|(?:ask|tell) @ to \S|(?:i|we) (?:want|need|d like|would like) @ to |@ (?:should|must|has to|needs to|ought to) \S|(?:để|nhờ|bảo|kêu) @ (?!(?:đi|nhé|nha|ạ|em|luôn)(?: |$))\S)/u
const NO_ALONE = /^(?:(?:actually|well|hmm|oh|wait|no|nope|nah|stop|forget it|please|just|à|không|thôi|khoan(?: đã)?) )+$/u
export function givesPlainly(words: string, agents: ChiefAgent[]): boolean {
  const said = namedOne(words, agents)?.said, lead = said === undefined ? '' : LEAD.exec(said)?.[0] ?? ''
  if (said === undefined) return false
  const rest = said.slice(lead.length)
  return HANDS_OVER.test(rest) && (!NO_LEAD.test(lead) || (NO_ALONE.test(lead) && /^(?:let|have|get|ask|tell|để|nhờ|bảo|kêu) /u.test(rest) && !/(?:^|\s)không(?=\s)/iu.test(words.normalize('NFC'))))
}
/** [left] of [words], as they said it: "tomorrow" of "Let Lamp do it tomorrow please." Counted from the end, only the "please" was left, and it went at once (2027-01-01). */
function asSaid(words: string, left: string): string {
  const all = words.trim().split(/\s+/u), forms = all.map(spelt), of = left.split(' ')
  let from = all.length, to: number | undefined
  for (const word of [...of].reverse()) {
    from = forms.slice(0, from).lastIndexOf(word)
    if (from < 0) return left
    to ??= from
  }
  return all.slice(from, to! + 1).join(' ').replace(/[\s.,;!]+$/u, '')
}
/** To "Pay them?" of another agent: "Yes, ask Harbor.", "No, let Harbor pay it." and "Harbor pays it." have that done by Harbor. [order]: what would be done; [its]: the question and the option, whose
 *  verb they may say as well; [asker]: the one that asks, whom they may say it is not for. [more]: the other sum, or the time, they say with it. [isNotClear]: that one is to do something, and code
 *  cannot tell that it is all of that. [isFirst]: the name stands first, as in an answer that tells of it. Undefined: they name nobody or several, or only have that one asked or told of it. */
export function givenTo(words_: string, order: string, its: string, agents: ChiefAgent[], asker = ''): { id: string; more?: string; isNotClear?: true; isFirst?: true } | undefined {
  const not = asker && new RegExp(`,?\\s*(?:(?:and |but )?not|instead of|rather than|chứ không(?: phải)?|không phải|thay)\\s+${asker.replace(/[^\p{L}\p{N} ]/gu, '.')}(?=[\\s.,!]*$)`, 'iu'), words = not ? words_.replace(not, '') : words_
  const one = namedOne(words, agents), said_ = one?.said.replace(/^can (@ .* instead)$/u, 'let $1').replace(/^((?:\S+ )*?)that s @ s job$/u, '$1that s for @') ?? '', lead = LEAD.exec(said_)?.[0] ?? '', rest_ = said_.slice(lead.length), isNo_ = NO_LEAD.test(lead), isYes_ = YES_LEAD.test(lead) && !isNo_
  if (!one || (isQuestion(words) && said_ === one.said)) return undefined
  const has = new Set(spelt(`${order} ${its}`).split(' ')), isSent = SAME_VERBS[2]!.test(spelt(order).split(' ')[0]!), isFor = FOR_IT.test(rest_) || (isNo_ && !isSent && HANDS_IT.test(rest_))
  const rest = isFor ? rest_.replace(FOR_IT, '').replace(HANDS_IT, '') : rest_, gives = rest.replace(GIVES_TO, ''), isGiven = isFor || gives !== rest, isFirst = !isGiven
  if (IS_DONE.test(rest) || !(isGiven || /^@(?= |$)/u.test(rest))) return undefined
  const said = spelt(gives !== rest ? gives : rest.replace(/^@ ?/u, '')).trim().replace(/^(?:should|can|could|will|would|may|must|shall|has to|needs to|ought to|is to|nên|sẽ|cứ|có thể|phải)(?= |$) ?/u, '').replace(/(?:^|(?<= ))(?:takes? care of|sees? to|looks? after|deals? with)(?= |$)/u, 'do'), all = asVerb(said.replace(/^(?:(?:to|just|please|then) )+/u, '')).replace(/^thanh (?:toán|tóan)(?= |$)/u, 'trả').split(' ').filter(Boolean)
  const isIts = (verb: string): boolean => has.has(verb) || SAME_VERBS.some((same) => same.test(verb) && [...has].some((word) => same.test(word)))
  const first = all[0] ?? '', verb = [first, first.replace(/s$/u, ''), first.replace(/es$/u, '')].find((form) => form !== '' && (/^(?:do|handle|làm|lo)$/u.test(form) || (isFor && form === 'did') || isIts(form)))
  // With no yes or no before it, "ask Harbor" may be for anything: that Harbor is to do it stands there. Behind a no "ask Harbor" is a question for it.
  if (verb === undefined) {
    if (all.join(' ').replace(FILLS, '').trim() === '') return (isYes_ ? isGiven : isFor || / instead$/u.test(rest) || (isNo_ && !/^(?:ask|tell|get|hỏi|nhắn) @/u.test(rest))) ? { id: one.id } : undefined
    return isNo_ && /^(?:let|have|để|nhờ|ask @ to|tell @ to) /u.test(rest) ? { id: one.id, isNotClear: true } : undefined
  }
  const left = all.slice(1).join(' ').replace(FILLS, '').replace(/^for /u, '').trim(), isMany = new Set(spelt(`${order} ${its}`).match(/\d+/gu)).size > 1 || /(?:^| )(?:both|all|two|three|each|hai|cả|and|và)(?= |$)/u.test(spelt(order))
  const unclear = isNo_ ? { id: one.id, isNotClear: true as const } : undefined, much = SO_MUCH.exec(left)?.[1]
  if (much !== undefined) return !isMany && has.has(much.split(' ')[0]!) ? { id: one.id, ...(isFirst && { isFirst }) } : { id: one.id, more: much, ...(isFirst && { isFirst }) }
  if (left !== '' && saysWhen(left)) return { id: one.id, more: asSaid(words, left), ...(isFirst && { isFirst }) }
  // "To pay the first one" is another thing, and "to pay the florist" is this one. Of two it may be one of them.
  const things = left.split(' ').filter((word) => word !== '' && !SMALL.test(word) && !new RegExp(`^${UNIT}$`, 'u').test(word)), isWhole = !isMany || spelt(order).split(' ').slice(1).every((word) => SMALL.test(word) || things.includes(word))
  return things.every((word) => has.has(word)) && (things.length === 0 || isWhole) ? { id: one.id, ...(isFirst && { isFirst }) } : unclear
}
/** What they say to "Who should do it, Walnut or Harbor?" ([before]), as a no that names who does it. "Not Walnut." leaves Harbor. */
export function whoSaid(heard: string, before: string, asker: string, agents: ChiefAgent[]): string {
  const named = mentioned(agents, heard), other = mentioned(agents, before).find((one) => one.agent.id !== asker)
  const isNotAsker = named.length === 1 && named[0]!.agent.id === asker && /(?:^| )(?:not|anyone but|anybody but|\p{L}+n t|đừng|không|trừ)(?= |$)/u.test(plain(heard))
  return isNotAsker && other ? `No, ${other.agent.name}.` : isNo(heard) ? heard : `No, ${heard}`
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
const TELLS_OF = /^(?:i|we|they|it|that|this|those|these|he|she|my|our|the \p{L}+|anh|chị|em|mình|tôi|nó|họ|cái) .*@|^@(?: (?:and|or|và|với) @)* (?!is (?:to|fine|ok|okay|good|better|enough|right|free|next)(?: |$))(?:is|are|was|were|has|have|had|\p{L}+n t|still|already|always|never|just|said|told|paid|sent|need|use|want|like|love|\p{L}{2,}(?:s|ed)|đang|cần|còn|dùng|xài|nói|bảo|chưa|đã|vẫn|muốn|thích|trả|giữ|mới|cũng|found|made|took|did|got|gave|broke|wrote|lost|saw|set|built|left|kept|made|hasn|isn)(?= |$)|^của @(?= |$)/u
/** "No, Harbor is using them.", "Không, Sóng đang dùng.": another agent stands in the reason of their no, and is given nothing. "No, Harbor.", "No, ask Harbor." and "No, Harbor should do it." are of that one. */
export function tellsOfAnother(heard: string, agents: ChiefAgent[]): boolean {
  const [, rest] = /^\s*(?:no|nope|nah|không|khoan|đừng)\s*[,.!–-]\s*(\S[^]*)$/iu.exec(heard) ?? []
  if (!rest || isQuestion(heard)) return false
  const said = mentioned(agents, rest).reduce((all, one) => ` ${all} `.replaceAll(` ${plain(one.heard)} `, ' @ ').trim(), plain(rest))
  return said.includes('@') && !GIVEN.test(said) && TELLS_OF.test(said)
}
const GIVES_IT = /^(?:(?:just|please|cứ|thì|thôi) )*(?:(?:send|give|hand|pass|forward|show) (?:it|them|that|those|this|the \p{L}+)(?: over)? to|(?:gửi|đưa|giao|chuyển)(?: (?:nó|cái đó|cái này|hết))? (?:cho|qua|sang)) @(?: (?:instead|only|please|thôi|đi|nhé|nha|ấy))*$/u
/** "No, send it to Harbor.": what was asked about is to go to that one instead. Only the no of it had gone, and nobody heard of the rest (2027-01-01). */
export function givesItAway(heard: string, agents: ChiefAgent[], own: string): boolean {
  const [, rest] = /^\s*(?:no|nope|nah|không|khoan|đừng)\s*[,.!–-]?\s+(\S[^]*)$/iu.exec(heard) ?? []
  if (!rest || isQuestion(heard)) return false
  const all = mentioned(agents, rest)
  return all.length === 1 && all[0]!.agent.id !== own && GIVES_IT.test(` ${plain(rest)} `.replace(` ${plain(all[0]!.heard)} `, ' @ ').trim())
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
const DO_IT = /(?:[\s,]+(?:làm (?:nó|(?:việc|cái|chuyện) (?:đó|này))|làm|thay|luôn|đi|nha|nhé|với))+[\s.!…]*$/iu
/** Behind their yes there is only that those are to have it, or to do it: "tell Docs", "Docs should do it", "để Docs làm đi". One that is only spoken of ("Docs said so", "I'll tell Docs") is asked about. */
const TO_THEM = /^(?:(?:please|but|and|also|just|mà|thì|nhưng|và) )*(?:(?:tell|ask|have|let|get|to|for|(?:send|give|pass)(?: (?:it|that|this))?(?: on)? to|nhắn|bảo|nói|cho|để|nhờ|kêu|(?:gửi|đưa|giao)(?: cho)?) )?(?:cả )?@(?: (?:and|và|với|,)? ?@)*(?:(?: (?:to|should|can|could|cũng))? (?:do|làm|lo)(?: (?:it|that|this|nó|(?:việc|cái|chuyện) (?:đó|này)))?| (?:it|that|this))?(?: (?:too|also|as well|instead|please|now|then|both|thay|luôn|đi|nha|nhé|với|nữa|cũng|cả))*$/u
/**
 * "Yes. Tell Docs.", to what was offered for Shop: a yes, and behind it a name and nothing to do of its own. What was offered is for Docs, then. Behind a full stop the yes
 * had been read by itself, and Shop got it (2026-12-31); the recognizer sets those as it likes. [to]: whom it was for. isPlain: nothing else is said, so it can go at once. Undefined where they name no other, or say more of that one.
 */
export function yesForOther(heard: string, agents: ChiefAgent[], to: readonly string[], agrees: (words: string) => boolean): { agents: string[]; isPlain: boolean } | undefined {
  const [, first = '', then = ''] = /^\s*([^.!?…,]+)[.!…,]+\s+(\S[^]*)$/u.exec(heard) ?? [], behind = afterYes(heard)
  const rest = behind !== heard ? behind : agrees(first) ? then : '', said_ = mentioned(agents, rest).reduce((all, one) => ` ${all} `.replace(` ${plain(one.heard)} `, ' @ ').trim(), plain(rest)), lead = heard.slice(0, heard.length - rest.length)
  // "Yes, as Garden said.", "Ừ, Garden nói với tôi rồi.": it only speaks of that one.
  if (/^(?:as|like|như) @|^@ (?:told|said|says|asked|thinks|knows|agrees|(?:cũng )?(?:nói|bảo|biết|đồng ý))(?= |$)|^tôi (?:bảo|nói|nhắn) @ rồi/u.test(said_)) return undefined
  if (!rest || isNo(lead) || !(isYes(lead) || agrees(lead)) || isQuestion(rest) || saysNot(rest) || saysThanks(rest)) return undefined
  const all = mentioned(agents, rest).filter(({ score }) => score >= NAMED), named = [...new Set(all.map(({ agent }) => agent.id))]
  // "The ones from Shop." says which, and nobody it is for.
  if (all.some((one) => OF_ONE.test(plain(rest).split(` ${plain(one.heard)}`)[0]!)) || named.every((id) => to.includes(id)) || tellsWhat(rest.replace(DO_IT, ''), all.map((one) => one.heard))) return undefined
  const as = plain(rest).replace(/(?<=(?:^| )(?:làm|lo|thay)) luôn(?= |$)/gu, ''), agents_ = AS_WELL.test(as) && !(named.length > 1 && !/(?:^| )(?:also|too|as well|cũng|nữa|luôn)(?= |$)/u.test(as)) ? [...new Set([...to, ...named])] : named
  const only = all.map((one) => plain(one.heard)).sort((a, b) => b.length - a.length).reduce((left, name) => left.replaceAll(` ${name} `, ' @ '), ` ${plain(rest).replaceAll(' ', '  ')} `).replace(/ +/gu, ' ').trim()
  return { agents: agents_, isPlain: TO_THEM.test(only) }
}

const NOT_THAT_ONE = /^(?:(?:no|nope|nah|sorry|wait|actually|oh|not that one|không|không phải|à|khoan|nhầm) )*(?:(?:i (?:said|meant|mean)|(?:it|that) (?:s|is|was) for|(?:tôi|anh|chị|em|mình) nói(?: là)?|ý (?:tôi|anh|chị|em|mình) là) )?/u
/** Not "Print it.", with one called Print, nor "Docs too.", which is for both. */
const THAT_ONE = /^(?:(?:(?:tell|ask|for|to|(?:give|send|pass) (?:it|that|this) to|nhắn|bảo|nói|hỏi|cho) )?@|(?:(?:let|have|get|để|cho|nhờ|kêu|bảo) )?@ (?:(?:to|should|can) )?(?:do|handle|take|làm)(?: (?:it|that|this|việc này|việc đó))?)(?: (?:instead|then|please|đi|thay|nhé|nha|chứ|cơ))*$/u
const THAT_ONE_TOO = /^(?:(?:and|và) )?(?:tell|ask|nhắn|bảo|nói|hỏi) (?:cả )?@ (?:too|also|as well|nữa|luôn)(?: (?:please|đi|nhé|nha))?$|^(?:also|and also) (?:tell|ask) @(?: please)?$/u
/** "Order.", "No, Order.", "No, I said Order.", to what was read back for Otter: nothing but the name of another. It is no yes to that, and that one is asked about: either name may be the one that was misheard.
 *  "Tell Order instead.", "No, Order should do it.": that one is meant, and it goes at once where the two sound nothing alike. */
export function onlyOther(heard: string, agents: ChiefAgent[], to: readonly string[]): { agents: string[]; isPlain: boolean } | undefined {
  const all = isQuestion(heard) ? [] : mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  // "Not Otter" is no name of who is to have it.
  const said = all.reduce((left, { agent, heard: one }) => (to.includes(agent.id) ? left.replace(new RegExp(` (?:not|instead of|rather than|không phải|chứ không phải) ${plain(one)} `, 'u'), ' instead ') : left), ` ${plain(heard)} `).trim()
  const left = all.filter(({ agent, heard: one }) => !to.includes(agent.id) || ` ${said} `.includes(` ${plain(one)} `)), named = [...new Set(left.map(({ agent }) => agent.id))]
  const rest = left.reduce((all_, one) => ` ${all_} `.replace(` ${plain(one.heard)} `, ' @ ').trim(), said)
  // "Tell Order too.": the first was not said yes to, so both are asked about in one.
  if (named.length === 1 && !to.includes(named[0]!) && THAT_ONE_TOO.test(rest)) return { agents: [...to, ...named], isPlain: false }
  if (named.length !== 1 || to.includes(named[0]!) || !THAT_ONE.test(rest.replace(NOT_THAT_ONE, ''))) return undefined
  const isNear = agents.some((one) => one.id === named[0] && hasNear(agents.filter(({ id }) => id === one.id || to.includes(id)), one))
  return { agents: named, isPlain: !isNear && (/(?:^| )(?:instead|thay)(?= |$)/u.test(rest) || (isNo(heard.split(/[,.!]/u)[0]!) && /(?:^| )(?:do|handle|take|làm)(?= |$)/u.test(rest))) }
}

const YES_FIRST = /^\s*((?:yes|yeah|yep|yup|okay|ok|sure|ừ|có|vâng|dạ)(?:[\s,]+(?:yes|yeah|ừ|please|do (?:it|that|so)|go ahead|sounds good|go for it|em|em ơi|that(?:['’]?s| is) (?:fine|right|good|okay|ok)|làm đi|được|nhé|nha))*)(?:([.!;,]*)\s+(?:and then|and also|and|but|then also|then|also|và rồi|nhưng mà|nhưng|mà|và|rồi|xong rồi|xong|với lại)(?=[\s,])[\s,]*|([.!;,]+)\s+|\s+)(\S[^]*)$/iu
/** What an order for another begins with: "Oh, and tell Garden …", "But do tell Garden …", "Với lại bảo Garden …". */
const LEADS = '(?:(?:and|also|but|then|please|do|so|ok|okay|oh|uh|um|hmm|hey|well|right|by the way|while you re at it|và|rồi|còn|nhưng|mà|với lại|với|à|ờ|ừm|tiện thể|nhân tiện|luôn tiện) )*'
/** However it is put, it is for the one named in it: "I'd like Garden to …", "One more thing, tell Garden to …", "Garden, fix …", "Maybe Garden could …", "Bên Garden thì …". Not what was so, or is not to be: "I told Garden", "don't tell Garden". */
const toIt = (name: string, mayDo: boolean): RegExp => new RegExp(`^(?!.* rồi$|(?:\\S+ )*(?:i|we|tôi|anh|chị|em|mình) (?:ll|will|can|m going to|re going to|sẽ) )(?!.*(?:(?<=.)(?:^| )(?:if|nếu)|(?:^| )(?:whether|what|whoever|which|(?<!don )(?:n t|not|never)|t (?!forget)|đừng|không|chưa|cái|mấy))(?= .*${name}(?: |$)))(?:(?:\\S+ ){0,9}(?:tell|ask|have|get|let|make|remind|message|text|ping|bảo|hỏi|nhờ|kêu|nói|nhắn|nhắc|dặn|để)(?: (?:the|cho|với))? ${name}(?! (?:that|the) )|(?:\\S+ ){0,6}(?:need|want|like|expect|cần|muốn) ${name}(?= (?:to )?)|(?:maybe |perhaps |also |now |giờ )*(?:for |as for |bên |phía |phần |còn )?${name}${mayDo ? '(?: (?:can|could|should|may|might|will|thì|cứ|giờ))(?! (?:have it|be ))' : '(?= thì )'})(?= )`, 'u')
/** What holds back the yes beside it, or turns it: nobody but the model can take that apart. */
const HANGS_ON = /(?:^| )(?:but|unless|(?:don t|do not)(?! forget)|no(?= (?:wait|no|don|do|not|never|leave|keep|actually)(?= |$))|not yet|never mind|or wait|wait no|hold on|hang on|actually|nhưng|mà|khoan|đừng|thôi|khỏi)(?= |$)|(?: |^)no$/u
/** An order that is over with these words. Behind any other, "make a backup", "stop one sec", "stop, keep the drafts", more may be said, of what was asked as well, and nobody can list how. */
const IS_OVER = /^(?:know )?(?:to )?(?:(?:please|just) )*(?:(?:stop|pause|wait|go on|go ahead|continue|carry on|keep going|start|begin|hurry(?: up)?)(?: (?:now|too|as well|please|working|again|at once|right away))*|(?:cứ )?(?:dừng|ngừng|nghỉ|chờ|đợi|tiếp tục|làm tiếp|chạy tiếp|bắt đầu)(?: (?:lại|đi|nha|nhé|luôn|ngay|tay|nữa))*)$/u
/** Nothing of its own to do: the other is to have what was asked, and that is no order beside it. */
const DOES_IT = /^(?:to |should |can )?(?:do|handle|take care of|take|see to|look after|deal with|on|làm|lo)(?: (?:it|that|this|them|those|these|đi|nó|việc đó|cái đó|luôn|nha|nhé))*(?: instead(?: of .+)?)?$/u
/** Of nothing that was asked or ordered: "Thanks.", "I'm off to lunch.", "That's all for now." What is not plainly that is kept: a limit that is lost is worse. */
const REMARK = /^(?:(?:and|so|ok|okay|well|oh|sorry) )*(?:(?:i m|i am|we re) (?:off|going (?:out|home|to (?:lunch|bed|work))|heading|leaving|on my way|on the (?:phone|road|train))|i ll be (?:back|right back|there|late|out)|(?:be )?(?:right )?back (?:in|soon|later)|see you|talk (?:to you )?(?:soon|later)|that s (?:all|it)(?: for (?:now|today))?$|that will be all|good (?:work|job|night|morning)|nice (?:work|job)|well done|great(?: work| job)?$|it s (?:getting )?(?:late|hot|cold|dark)|i was on the phone|bye|(?:tôi|anh|em|chị|mình) (?:đi|ra|về) (?:ăn|ngủ|họp|ngoài|nhà|làm)|xong rồi|vậy thôi|thế thôi|giỏi lắm|tốt lắm)(?= |$)(?!.* (?:draft|only|but|except|before|until|unless|nếu|trừ|chỉ)(?: |$))/u
/** "Oh, and tell Garden …" leaves an "Oh.", and "Yes, okay." an "okay": nothing of either's. */
const SOUND = /^(?:(?:and|oh|ah|uh|um|mm+|hmm+|ok|okay|yes|yeah|yep|right|well|so|hey|please|à|ờ|ừm?|đó|đấy|nhé|nha|em) ?)+$/u
const isRemark = (one: string): boolean => saysThanks(one) || REMARK.test(plain(one)) || SOUND.test(plain(one))
/**
 * "Yes and tell Garden to stop." is a yes and an order for another, as "Yes. Tell Garden to stop." is: the recognizer sets full stops as it likes. Without one the order was lost in silence, or
 * went to the first of them with the yes (2027-01-01). [isLoose]: that yes is not enough for what cannot be taken back, as only a comma stands behind it, or more than the order. [isDoubted]: "okay, tell Garden to stop", "yes, but tell Garden to stop first"
 * and "yes tell Garden to stop" are hardly a yes at all. [isOver]: nothing more is to come of the order. [besides]: what they said around the order, or behind a comma in it. [isMixed]: other sentences stand beside the order, and [then] is all of them. [before]: what was asked.
 */
export function yesAnd(heard: string, agents: ChiefAgent[], its: readonly string[], before: string): { first: string; then: string; isLoose: boolean; isDoubted: boolean; isMixed: boolean; besides: string[]; ahead: string[]; orders: string[]; isOver: boolean } | undefined {
  // "Go ahead, and ask Garden to check them." agrees as "Yes" does; without the comma it only leads to the order.
  // "Sorry, I was on the phone. Yes. And tell Garden to stop.": the yes stands behind what is of them.
  const spoken = sentences(heard), at = spoken.findIndex((one) => YES_FIRST.test(`${one} .`)), begins = at > 0 && spoken.slice(0, at).every((one) => isRemark(one) || isOfThem(one, before)) ? spoken.slice(at).join(' ') : heard
  const said_ = begins.replace(/^\s*(?:(?:thanks|thank you|great|perfect|oh|well|mm+|hmm+|uh|um|à|ờ|cảm ơn)[\s,.!]+)+(?=\S)/iu, ''), [, first, , mark, rest = ''] = YES_FIRST.exec(said_) ?? /^\s*(go ahead|do it|do that|sounds good|được(?: rồi)?|làm đi)()([,.!]+)\s+(?:(?:and|then|also|và|rồi)\s+)*(\S[^]*)$/iu.exec(said_) ?? [], isJoined = first !== undefined && new RegExp(`^[\\s.!;,]+(?:and|then|also|và|rồi|xong|với)(?=[\\s,])`, 'iu').test(said_.trimStart().slice(first.length))
  // "Yes, but only the ones from May, and tell Garden to stop.": the limit stands by itself, as behind the order.
  const names = agents.map(({ name }) => name.replace(/[^\p{L}\p{N} ]/gu, '.')).join('|'), whole = names ? rest.replace(new RegExp(`,?\\s+(?:and|và|rồi) (?=(?:tell|ask|have|get|remind|bảo|nhờ|kêu|nhắn|nói) (?:the |cho |với )?(?:${names})\\s)`, 'giu'), '. ') : rest
  // "Yes, delete them, and tell Garden to stop." says the yes twice.
  const known = new Set(plain(before).split(' ')), isSaidAgain = (one: string): boolean => { const [, act] = /^(\S+)(?: (?:it|them|that|this|those|these|all|now|nó|hết|đi|luôn|nha|nhé))+$/u.exec(plain(one)) ?? []; return act !== undefined && known.has(act) && !HOLDS.test(act) }
  const all = sentences(whole).filter((one) => !isRemark(one) && !isSaidAgain(one)), isHung = HANGS_ON.test(plain(all.join(' ')))
  if (!first || !all.length || (isHung && all.length === 1)) return undefined
  const was = new Set(content(before))
  let isMore = all.length > 1
  const over = new Set<string>()
  const orders = all.filter((one) => {
    const all_ = plain(one).replace(new RegExp(`^${LEADS}`, 'u'), ''), said = all_.replace(/^(?:could|can|would|will) you (?:please |also )?(?=(?:tell|ask|have|get|let|remind) )/u, '')
    return mentioned(agents, one).some((it) => {
      const name = plain(it.heard), strict = it.score >= NAMED && !its.includes(it.agent.id) ? new RegExp(`^(?:(?:tell|ask|have|get|let|remind|bảo|hỏi|nhờ|kêu|nói|nhắn|nhắc|dặn|để|cho)(?: (?:the|cho|với))? ${name}|${name}(?= please )|${name}(?= .*(?:đi|nhé|nha)$)|${name} (?:should|must|has to|needs to|nên|phải${isJoined ? '|can' : ''}))(?= )`, 'u').exec(said) : null
      // Found anywhere in it, or behind a comma: it is hardly all they say, so what cannot be taken back is asked for once more.
      const at = strict ?? (it.score >= NAMED && !its.includes(it.agent.id) ? toIt(name, isJoined || /[.!;]/u.test(mark ?? '')).exec(all_) ?? (new RegExp(`^\\P{L}*(?:\\p{L}+\\s+){0,3}${name}\\s*,\\s*\\p{L}`, 'iu').test(one) ? new RegExp(`^(?:\\S+ ){0,3}${name}(?= )`, 'u').exec(all_) : null) : null)
      if (!its.includes(it.agent.id) && new RegExp(`^(?:stop|pause|dừng|ngừng) ${name}(?: (?:now|please|too|lại|đi|nhé|luôn))*$`, 'u').test(said)) { over.add(one); return true }
      // "When you're done, tell Garden to …" asks nothing, whatever it begins with.
      if (said === all_ && (strict ? isQuestion(one) : one.includes('?'))) return false
      if (at && !strict) isMore = true
      const does = at ? said.slice(at[0].length).trim() : '', words = content(does)
      if (at && IS_OVER.test(plain(does))) over.add(one)
      else if (at) isMore = true
      // "Yes, ask Shop about it as well." gives that one nothing of its own to do.
      return does.replace(FILLS, ' ').replace(/(?:^| )(?:as well|too|also|about|với|cũng)(?= |$)/gu, ' ').trim() !== '' && !DOES_IT.test(does) && !(words.length > 0 && words.every((word) => was.has(word)))
    })
  })
  if (!orders.length) return undefined
  // "Yes. Tell Garden to stop. Keep the drafts." By itself the first was a yes, and the drafts were gone. What stands around the order goes with it to who hears it: "Not the drinks." may be of either.
  const isMixed = isHung || orders.length < all.length, then = (isMixed ? all : orders).join(' ').trim()
  const isDoubted = !isMixed && !isJoined && (mark === undefined || (/^,+$/u.test(mark) && /^(?:okay|ok|sure|có|được|được rồi|go ahead|sounds good)$/u.test(plain(first))))
  return { first: first.trim(), then: `${then.charAt(0).toUpperCase()}${then.slice(1)}`, isLoose: isDoubted || (!isJoined && /^,+$/u.test(mark ?? '')) || isMore || isMixed, isDoubted, isMixed, besides: [...all.filter((one) => !orders.some((order) => order.includes(one.replace(/[\s.!…]+$/u, '')))), ...orders.flatMap((one) => one.split(/[,;]\s*/u).slice(1))].filter((one) => one.trim() !== '' && !/\?\s*$/u.test(one) && !isRemark(one)), ahead: all.slice(0, all.indexOf(orders[0]!)), orders, isOver: orders.every((one) => over.has(one)) }
}
/** A sentence of its own of them or of the day: "I need a coffee.", "What a day." Not surely small talk, so a delete is asked for again; but it is no part of it. */
const OF_THEM = /^(?:(?:and|so|ok|okay|well|oh|sorry|right|hey|gosh|god|man|wow|xin lỗi|ôi|à|ờ) )*(?:(?:i|i m|i ve|we|we re|you|you re|my|our|what an?|the \p{L}+ (?:is|are|was|were)|it s|have an?|where (?:did|are|is) (?:i|my)|(?:it s )?time for (?:lunch|dinner|bed|breakfast|coffee|a (?:break|coffee|walk))|hôm nay|nãy|nãy giờ|tôi|anh|em|chị|mình|trời|(?:đói|mệt|buồn ngủ|khát|nóng|lạnh)(?: \p{L}+)*)(?= |$)|(?:good )?(?:morning|evening|afternoon|hello|hi)(?: chief)?$)/u
const LIMITS = /(?:^| )(?:draft|drafts|them|those|these|ones?|only (?!have|got|need|wanted)|but|except|before|after|until|unless|if|when|first|nothing|none|not|never|\p{L}+n t|copy|nếu|trừ|chỉ (?!có một phút)|nháp|cái|xo[áa]|xóa|sao lưu|đừng|không|chưa|trước|sau)(?= |$)/u
export const isOfThem = (one: string, before: string): boolean => { const said = plain(one), was = new Set(content(before)); return OF_THEM.test(said) && !LIMITS.test(` ${said} `) && !/\d/u.test(said) && !content(one).some((word) => was.has(word)) }
const HOLDS = /^(?:keep|leave|stay|chang|mind|never|wait|hold|forget|scratch|cancel|skip|think|yet|later|not|don|no|on|let|can|should|need|still|want|alone|giữ|khoan|đợi|chờ|thôi|đừng|lại|đã|sau|để)/u
/** "Keep the drafts.", "I changed my mind.", behind a yes to deleting them: it takes that back, and names nothing that [before] did not. "Keep the May ones." limits it. */
const TAKES_BACK = /(?:^| )(?:chang(?:e|ed) my mind|(?:on )?second thought|scratch that|take (?:it|that|the yes) back|take back (?:the|my) yes|forget (?:it|that|the first)|never mind|rather not|not after all|(?:i )?meant no|(?:was|is|made) (?:a|my) mistake|not (?:so )?sure(?: anymore| any more)?(?: about (?:it|that|them))?|(?:do|does|did) no harm|ask me again|(?:look at|check|go through) (?:them|it|those|these) (?:again|my\p{L}*sel\p{L}+)|still need (?:them|it|those|these)|(?:should|must) (?:leave|not)|shouldn t|don t (?:do|let)|not to|not (?:do|yet)|đổi ý|mà thôi|nghĩ (?:thêm|lại|đã)|chưa làm|đừng làm|khoan|khỏi|à nhầm|cứ để (?:đấy|đó|yên)|vẫn cần (?:mấy cái đó|nó|chúng))(?= |$)|(?:^| )leave (?:the \p{L}+|them|it) (?:where|as) (?:they|it)(?= |$)|(?:^| )(?:undo|on reflection|sleep on|too soon|forget what i said|(?:didn t|did not) mean|nói nhầm|từ từ|thì thôi|kệ (?:nó|đi)|(?:cứ )?để vậy)(?= |$)|(?:^| )(?:it s|that s|is) a no(?= |$)|(?:^| )leave (?:the |it|them)(?:\p{L}+ )?alone$|^(?:actually )?nope?(?! (?:hurry|rush|problem|worries|pressure|stress)(?: |$))(?= |$)/u, NAMES_SOME = /(?:^| )(?:the \p{L}+ ones?|ones?|from|before|until|first|last|only|except|half|chỉ|trừ|cái|tháng|trước|cuối|của)(?= |$)/u
/** "No, sorry, no.", "Hmm, no.": nothing but a no. */
const BARE_NO = /^(?:(?:no|nope|nah|sorry|hmm+|wait|oh|uh|um|actually|không|thôi|à|ờ|nhầm|xin lỗi) )*(?:no|nope|nah|không|thôi)(?: (?:sorry|no|wait|không|thôi|nhé|nha|em))*$/u
const PUTS_OFF = /^(?:(?:but|and|actually|no|oh|hmm|sorry|well|nhưng|mà|à) )*(?:hang on|hold on|wait|not (?:just )?(?:yet|now)|let me (?:talk|speak|ask|check|think|see|look)|forget (?:the|about)|khoan|từ từ|để (?:anh|tôi|em|mình) (?:hỏi|xem|nghĩ|coi))(?= |$)/u
export const takesItBack = (one: string, before: string): boolean => {
  if (BARE_NO.test(plain(one))) return true
  // "Into the trash, don't wipe them." says how, and "copy them, and then delete them" what comes before.
  if (/(?:^| )(?:trash|thùng rác|hẳn|rồi (?:hẵng|hãy|mới))(?= |$)/u.test(plain(one))) return false
  if (TAKES_BACK.test(plain(one)) && !NAMES_SOME.test(plain(one).replace(/(?:^| )(?:the first (?:thing|one)|my\p{L}*sel\p{L}+ first|mấy cái đó)(?= |$)/u, ''))) return true
  const was = new Set(content(before)), said = plain(one).split(' ').filter((word) => HOLDS.test(word))
  // "May" and "Dana's" are names of some of them.
  return !/\s\p{Lu}\p{Ll}/u.test(one.trim()) && said.some((word) => !/^(?:on|can|should|let|still|want|need|sau|đã|lại|để)/u.test(word)) && content(one).every((word) => HOLDS.test(word) || was.has(word))
}
/** "But not Shop.", "Shop should stop too.", "As for Shop, let me talk to Anna first.", or any of those: nothing is to come of their yes. [to]: whom it was for. */
export const takesYesBack = (one: string, before: string, to: string): boolean => takesItBack(one, before) || PUTS_OFF.test(plain(one).replace(new RegExp(`^(?:(?:but|and|nhưng|còn) )*(?:as for |for )?${plain(to)} (?:thì )?`, 'u'), '')) || plain(one).replace(/^(?:but|nhưng) /u, '') === `not ${plain(to)}` || new RegExp(`^${plain(to)} (?:should|can|must|has to|needs to) (?:stop|wait|hold)(?= |$)`, 'u').test(plain(one))
/** "Tell Garden to stop. It should write down where it was.", "And to save its work." */
const MORE_OF_IT = /^(?:and )?(?:then )?(?:(?:it|he|she) (?:should|can|could|must|may|needs? to|has to) |to (?!the |my |our )|nó (?:nên|phải|cứ) )/u
const SPARES = /^(?:but |nhưng )?(?:keep|leave|spare|skip|nothing|none|(?:every|any)thing (?:but|except)|all (?:but|except)|giữ|chừa|để lại)(?= )| thì (?:giữ|chừa|để)(?= |$)/u
/** "Until Monday." may be how long it stops, and "I mean Docs." puts right who does. */
const MAY_BE_OF_IT = /^(?:(?:until|till|for (?:an?|now|\d+)|đến|tới)(?= )|(?:no |sorry |oh )*(?:i mean|i meant|ý (?:tôi|anh|em) là) (?!no(?: |$)))/u
export const isMoreOfIt = (one: string): boolean => MAY_BE_OF_IT.test(plain(one)) || (MORE_OF_IT.test(plain(one)) && !LIMITS.test(` ${plain(one)} `))
/** Plainly a limit: it may go with the yes as it is. Of anything else nobody can tell whether it takes the yes back, so they are asked. */
const A_LIMIT = /^(?:(?:but|and|yes|nhưng|mà) )*(?:(?:just|only|not|except|without|minus|for|on(?! reflection)|in|from|at|before|by|after|until|unless|if|once|when|as (?:long|soon) as|provided|tomorrow|tonight|chỉ|trừ|sau|trước|cho|ở|trên|khi|nếu|chờ|đợi|mai|tối nay)(?= )|.* (?:only|thôi|at most|first|trước)$)/u
export const isLimit = (one: string): boolean => A_LIMIT.test(plain(one)) || SPARES.test(plain(one))
/** It is said to another agent, or begins with one: "Docs too.", "Tell Docs as well." One that is named further on ("once Docs has read them") stands in what is said of the yes. */
export const isToOther = (one: string, agents: ChiefAgent[], its: readonly string[]): boolean => mentioned(agents, one).some((it) => it.score >= NAMED && !its.includes(it.agent.id) && new RegExp(`^${LEADS}(?:(?:tell|ask|have|get|let|remind|bảo|hỏi|nhờ|kêu|nói|nhắn|nhắc|dặn|để)(?: (?:the|cho|với))? )?${plain(it.heard)}(?= |$)`, 'u').test(plain(one)))
/** "Garden told me.", "I asked Garden about it.", "Garden will be happy.": how they know, or what comes of it. */
const KNOWN_OF_IT = /(?:^| )(?:told|said|says|asked|agrees?|agreed|(?:is|was|will be) (?:fine|happy|glad|okay|ok)(?: with (?:it|that))?|knows|i ll (?:tell|ask)|nói|bảo|hỏi|biết|đồng ý)(?= |$)/u
/** "Yes. Garden's stay.", "Yes, skip what Garden made.": what stands behind the yes names another agent and tells that one nothing, so it may limit what they say yes to. Taken for a remark of that one it was
 *  left out, and the delete went whole (2027-01-01). */
export function limitNaming(heard: string, agents: ChiefAgent[], its: readonly string[]): string | undefined {
  const behind = afterYes(heard).replace(/^[\s,.;!–-]+/u, '').replace(/[\s.!…]+$/u, ''), first = heard.slice(0, heard.lastIndexOf(behind)).replace(/[\s,.;!–-]+(?:(?:but|and|nhưng|mà|và)\s*)?$/iu, ''), others = !isYes(first) ? [] : mentioned(agents, behind).filter((one) => one.score >= NAMED && !its.includes(one.agent.id))
  // "Yes, like Docs.", "okay so Docs has it" and "ừ, Docs làm đi" limit nothing.
  if (!others.length || isQuestion(behind) || /^(?:like|so|as|such|như|giống)(?= )|(?: (?:đi|nhé|nha))$/u.test(plain(behind)) || KNOWN_OF_IT.test(plain(behind)) || whomTold(behind, agents).some((id) => !its.includes(id)) || others.some(({ heard: name }) => toIt(plain(name), true).test(plain(behind)) || plain(behind).replace(/^(?:but|not|nhưng|không phải) /u, '') === plain(name))) return undefined
  return behind.replace(/^(?:but|and|nhưng|mà|và)\s+(?=(?:keep|leave|skip|only|giữ|chừa|chỉ)\s)/iu, '')
}
/** What stands beside an order for another is of their yes as well. Behind "tell Garden to stop" nothing more is Garden's; behind any other order only what spares some, or what [isLeft] of it. */
export const isOfTheYes = (one: string, { before, isOver, isOthers, isLeft }: { before: string; isOver: boolean; isOthers: (one: string) => boolean; isLeft?: (one: string) => boolean }): boolean =>
  !isOthers(one) && !isOfThem(one, before) && !(isMoreOfIt(one) && !MAY_BE_OF_IT.test(plain(one))) && (isOver || SPARES.test(plain(one)) || (content(one).length > 0 && content(one).some((word) => content(before).includes(word))) || isLeft?.(one) === true)
