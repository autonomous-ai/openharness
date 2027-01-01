/**
 * An order to one agent, however it is put: "Let Lamp print the map", "I want Lamp to …", "Lamp should …", "Lamp, …", "Để Lamp in bản đồ". Beside a question of another agent's that is open it is no answer to that:
 * "Lamp, draw all of them but the last one.", to "Delete the 9 old photo folders?" of Otter's, had deleted all nine, and Lamp heard nothing (2027-01-01).
 */
import { namesNoPart, namesPart } from './someStay.js'
import type { ChiefAgent, Decision } from '../types.js'
import { afterYes, content, isQuestion, isYesOrNo, passesOn, plain, shares, tongueOf, type Tongue } from './heard.js'
import { lastingOf } from './lasting.js'
import { mentioned, NAMED } from './names.js'
import { givenTo } from './other.js'
import { isNoToIt, limitOf, notThose, REMOVES, saysWhatStays, staysOf } from './second.js'
import { sentences } from './speech.js'
import { standsWith } from './standsWith.js'

/** What leads up to it. */
const LEADS = String.raw`(?:(?:and|also|but|then|please|so|ok|okay|oh|uh|um|hmm|hey|well|right|now|maybe|perhaps|by the way|wait|hold on|for|khoan|này|và|rồi|còn|nhưng|mà|với lại|à|ờ|ừm|tiện thể|thì)[\s,]+)*`
/** What one is to have or to see is said of the matter itself: "Lamp should have a copy first", "Lamp must not lose them". What it is to keep is, where the question has a word of it. */
const HAS = /^(?:(?:not|never|also|still|không|chưa|đừng) )*(?:have|has|lose|see|get|need|know|be|look|stay|remain|có|cần|xem|biết|mất|còn)(?= |$)/u, KEEPS = /^(?:(?:still|also|not) )*(?:keep|giữ(?: lại)?) /u
/** "Lamp can wait.", "Lamp should decide that.": of the question, or of whose turn it is. */
const OF_TURN = /^(?:not |just |also )?(?:wait|decide|choose|pick|answer|help|go|come|say|speak|talk|start|continue|handle|take (?:it|that|care|over)|do (?:it|that|this|them|so)|chờ|đợi|quyết|chọn|trả lời|nói|giúp|làm (?:đi|nó|việc đó))(?= |$)/u
/** Words for what was asked about, with no name of it. */
const THOSE = /(?:^| )(?:ones?|them|those|these|rest|others?|mấy cái|chúng|còn lại)(?= |$)/u
/** "Lamp, not Otter", "Lamp, too", "Lamp, the second one": nothing that is to be done. */
const DOES = /^(?!(?:not|no|too|also|as|and|or|the|a|an|that|this|i|we|it|is|was|has|had|cũng|và|hay|hoặc|không|chứ|cái|là|rằng|rồi|xong|đã|đang|vừa|mới) )(?:\S+ )+\S+$/u

/** Those whom an order beside [d] may be for: not its own, and none that the question itself names. */
export function othersThan(agents: ChiefAgent[], d: Pick<Decision, 'agent' | 'question' | 'spoken' | 'options'>): ChiefAgent[] {
  const named = mentioned(agents, matterOf(d)).map(({ agent }) => agent.id)
  return agents.filter(({ id }) => id !== d.agent && !named.includes(id))
}
export const matterOf = ({ question, spoken, options }: Pick<Decision, 'question' | 'spoken' | 'options'>): string => `${question} ${spoken} ${options.join(' ')}`
/** [matter]: all that the open question says. Undefined where it is none, or where it may be said of that. */
export function orderToOne(words: string, agents: ChiefAgent[], matter: string): { agent: string; words: string } | undefined {
  const all = words.normalize('NFC').trim()
  if (isQuestion(all)) return undefined
  for (const { agent, heard, score } of mentioned(agents, all)) {
    if (score < NAMED) continue
    const name = heard.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ /gu, '[\\s-]+')
    const take = (way: string): string | undefined => new RegExp(`^${LEADS}${way}(\\S[^]*)$`, 'iu').exec(all)?.[1]?.trim()
    // Chief is to tell it: whatever it is to do, it is that one's.
    const passed = take(`(?:(?:tell|ask|remind|message) ${name}(?: to |: ?)|(?:nói|kêu|bảo|nhờ|nhắn|dặn)(?: với)? ${name}(?::| thì| rằng)? |let ${name} know (?:that )?)`)
    // Said to it, or wanted of it.
    const told = take(`(?:(?:let|have|get|make) ${name}(?: to)? (?!know )|(?:i|we)(?:['’]d)? (?:just |also |really )*(?:want|need|(?:would )?like) ${name} to |(?:để|cho) ${name}(?: thì)? |(?:tôi|anh|em|chị|mình) (?:muốn|cần) ${name} |${name}(?: ơi| à| này| ạ| nè)?\\s*(?:[,:]|[.?…]+(?=\\s)) ?|${name} ơi )`)
    // Said of it: "Lamp can print it", "And Lamp prints the map", "Lamp in bản đồ nhé".
    const of = told === undefined ? take(`${name} (?:should|must|can|could|ought to|has to|needs to|is to|phải|nên|cần|cứ|hãy|thì) `) ?? (/^(?:and|then|also|và|rồi) /iu.test(all) ? verbOf(take(`${name} (?=\\S+s )`)) : undefined) ?? (/(?:^| )(?:đi|nhé|nha)(?=\s*(?:[,.!]|$))/iu.test(all) ? take(`${name} `) : undefined) : undefined
    // "Keep the map, Lamp."
    const act = passed ?? told ?? of ?? new RegExp(`^(\\S[^]*?)\\s*, ?${name}(?: ơi| nhé| nha)?[.!…]*$`, 'iu').exec(all)?.[1]
    if (act === undefined || (of !== undefined && OF_TURN.test(plain(act))) || !DOES.test(plain(act)) || isYesOrNo(act) || (passed === undefined && (HAS.test(plain(act)) || (KEEPS.test(plain(act)) && (THOSE.test(plain(act)) || shares(plain(act).replace(KEEPS, ''), matter)))))) continue
    return { agent: agent.id, words: act.replace(/^\p{Ll}/u, (one) => one.toUpperCase()) }
  }
  return undefined
}
/** What is to be looked at, by the question alone: "Delete the 9 old photo folders?". Undefined where it names no thing ("Is it okay to go live?"). */
function thingOf(spoken: string): string | undefined {
  const asks = (sentences(spoken).at(-1) ?? '').normalize('NFC').trim()
  if (tongueOf(asks) === 'vi') {
    const all = /^(?:(?:em|mình|có|để|cho) )?(?!(?:có|đã|đang|sẽ|được|nên|cần|là|bao|mấy|ai|sao) )\p{L}+ (?:hết |luôn )?([^?,;:]+)\?$/iu.exec(asks)?.[1]
    const thing = all?.split(/ (?=(?:cho|sang|vào|lên|ra|với|trên|từ|đến|tới|thành|bằng|lúc|hôm|tối|ngay|bây giờ) )/u)[0]!.replace(/(?: (?:đi|nhé|nha|được|không|chưa|luôn|ngay|anh|em|chị|ạ|hả|à|giờ|bây giờ))+$/u, '').trim()
    return thing && !/^(?:đi|nhé|nha|được|không|chưa|luôn|nó|lại)(?= |$)/u.test(thing) && !/ (?:hay|và) /u.test(thing) ? thing : undefined
  }
  const all = /^(?:(?:should|shall|can|may) i )?(?!(?:is|are|was|were|do|does|did|can|could|should|shall|will|would|has|have|want|need|may|who|what|which|when|how|why)\b)\p{L}+ (?:(?:off|on|up|out|down|away|over) )?((?:the|those|these|our|all|\d+) [^?,;:]+)\?$/iu.exec(asks)?.[1]
  // "Delete the folder with the backups?" says which. "Replace the map with the new one?" does not.
  const ends = REMOVES.test(plain(asks)) ? /(?: (?:now|tonight|today|tomorrow|first|again|instead|too))+$/iu : / (?:with|to|into|in|on|at|from|for|by|as|now|tonight|today|tomorrow|first|again|instead|too)(?: .*)?$/iu, thing = all?.replace(ends, '')
  return thing && / /u.test(thing) && !/ (?:or|and) /iu.test(thing) ? thing : undefined
}
/** What the one that looks first is asked to do. */
export const lookAt = (spoken: string): string | undefined => { const thing = thingOf(spoken); return thing && (tongueOf(spoken) === 'vi' ? `xem ${thing} trước` : `look at ${thing} first`) }
const LOOKS = '(?:see|look(?: at| over)?|(?:have|take) a look(?: at)?|check|review|read|go (?:through|over)|xem|coi|kiểm tra|đọc)', BEHIND = '(?:(?:no|yes|yeah|ok|okay|sure|first|i think|wait|hold on|not yet|but|and|well|leave (?:them|it)|ừ|không|khoan|chưa|nhưng|đã|thôi) )*'
/** "Garden has to see them first.", to what Attic asks ([spoken]): no "later", and no answer. Garden is to look, and the question waits for them (2027-01-01). Undefined where it is to see something else, or to do more than look. */
export function looksFirst(words: string, others: ChiefAgent[], spoken: string): string | undefined {
  const all = plain(words), at = mentioned(others, words).filter(({ score }) => score >= NAMED)
  if (isQuestion(words) || at.length !== 1) return undefined
  // "Garden không" is heard as that name too.
  const own = plain(at[0]!.agent.name), heard = plain(at[0]!.heard), name = heard.startsWith(`${own} `) ? own : heard
  const rest = new RegExp(`^${BEHIND}${name} (?:(?:still|also|vẫn|còn) )?(?:has to|have to|s got to|needs to|must|wants to|had better|phải|cần|muốn) ${LOOKS}(?= |$)(.*)$`, 'u').exec(all)?.[1]
    // As an order it is said of these things only with its "first".
    ?? new RegExp(`^${BEHIND}(?:(?:let|have) ${name}|i (?:want|need) ${name} to|(?:để|cho) ${name}|${name}(?: should| ought to| nên)?) ${LOOKS}(?= |$)(.* (?:first|trước)(?: (?:đã|nhé|nha|đi))*)$`, 'u').exec(all)?.[1]
  // "The photo" is another thing than "the 9 old photo folders".
  const its = plain(thingOf(spoken) ?? '').split(' '), said = rest?.trim().split(' ').filter((word) => word !== '' && !/^(?:it|them|those|these|that|this|the|all|of|first|before|though|too|lại|qua|trước|đã|nó|chúng|cái|các|những|mấy|đó|này|hết|tất|cả|nhé|nha|đi)$/u.test(word))
  return said && (said.length === 0 || (said.every((word) => its.includes(word)) && (tongueOf(words) === 'vi' || said.at(-1) === its.at(-1)))) ? at[0]!.agent.id : undefined
}
/** Their words are to "Should I ask Garden to look at it first?", and not to what [d] asks: a yes, a no, "Ask Garden.", or a yes with more that is of neither the other question nor another agent. 'alone': there is nothing more in them. */
export function isToLook(words: string, name: string, agents: ChiefAgent[], d: Pick<Decision, 'options' | 'spoken'>): 'alone' | 'more' | undefined {
  const does = plain(sentences(d.spoken).at(-1) ?? '').split(' ')[0]!, its = `${d.options.filter((one) => !isYesOrNo(one)).join(' ')} ${/^(?:ask|tell)$/u.test(does) ? '' : does}`
  if (isYesOrNo(words)) return 'alone'
  if (shares(words, its) || mentioned(agents, words).some(({ agent, score }) => score >= NAMED && agent.name !== name)) return undefined
  const [, yes, more] = /^((?:(?:yes|yeah|yep|yup|sure|ok|okay|ừ|ờ|vâng|được|có) )*)(.*)$/u.exec(`${plain(words)} `)!, rest = more!.replace(new RegExp(`(?:^| )(?:${plain(name)}|nó)(?= )`, 'u'), ' it ').trim()
  const isPlain = rest.split(/ +/).every((word) => /^(?:|please|ask|tell|let|have|do|that|it|them|to|look|first|go|ahead|now|then|bảo|hỏi|nhờ|cho|để|xem|trước|đi|nhé|nha|đã)$/u.test(word))
  return isPlain && (yes !== '' || /^(?:please )?(?:ask|tell|bảo|hỏi|nhờ|để|cho) it(?= |$)/u.test(rest)) ? 'alone' : yes !== '' && !isQuestion(words) ? 'more' : undefined
}
/** "Garden has to see them first.", "Garden wants two of them.": what one has to do with what is asked of another, and no order to it. "Garden needs to stop." is of Garden alone. */
const OF_THOSE = /(?:^| )(?:ones?|them|those|these|rest|others?|(?:see|check|read|use|have|need|needs|want|wants|keep) it|xem|dùng|mấy cái|chúng|còn lại)(?= |$)/u
/** Done with those themselves. "Use the blue one for the cover", "fix the other page" and "send them the map" are of something else. */
const WITH_THOSE = new RegExp(String.raw`${OF_THOSE.source.replace(/\(\?= \|\$\)$/u, '')}(?= (?:first|before|after|until|too|again|today|trước|đã|nữa|sau)(?= |$)|$)`, 'u')
/** What one of [others] has to do: "see them first". */
const actOfOne = (words: string, others: ChiefAgent[]): string | undefined => mentioned(others, words).flatMap(({ heard, score }) => (score < NAMED ? [] : new RegExp(`^(?:(?:but|and|nhưng|mà) )?${plain(heard)} (?:(?:still|also|vẫn|còn) )?(?:has to|have to|needs?|must|should|wants?|uses?|works|had better|phải|cần|đang|muốn|dùng) (.+)$`, 'u').exec(plain(words))?.[1] ?? []))[0]
export const saysOfOne = (words: string, others: ChiefAgent[], matter: string): boolean => {
  const act = isQuestion(words) || orderToOne(words, others, matter) !== undefined ? undefined : actOfOne(words, others)
  return act !== undefined && (OF_THOSE.test(act) || shares(act, matter))
}
/** "Garden has to check them.", to "Delete the 9 old photo folders?", reads as an order to Garden too: where what is asked cannot be taken back, it is of that first. "Garden should print the map, but keep the old colors." is Garden's alone. */
export const hasToDo = (words: string, others: ChiefAgent[]): boolean => !isQuestion(words) && WITH_THOSE.test(actOfOne(words.split(',')[0]!, others) ?? '')
/** "prints the map, but keeps the colors", as it is told to do it. */
const verbOf = (act: string | undefined): string | undefined => act?.replace(/(^|[,;] (?:but |and )?|(?: and | but ))(\p{L}{2,}[^s\W])s(?= )/giu, '$1$2')

/** A no that stands by itself, or what puts it off: "No,", "Leave them, and", "Not now.", "Thôi,", "Để sau,". */
const A_NO = String.raw`(?:(?:oh|ah|uh|um|well|hmm|actually|sorry|à|ờ|ừm)[\s,]+)*(?:(?:no|nope|nah)(?:[\s,]+(?:no|stop|forget it|thanks|thank you))*|forget it|nothing goes|(?:leave|keep) (?:them|it|those|these|that)(?: all)?(?: alone| be)?|(?:maybe |perhaps )?(?:not (?:now|yet|today)|later|another time)|không|thôi|khỏi|chưa|khoan(?: đã)?|(?:để |lúc )(?:sau|khác)|(?:để|giữ)(?: (?:lại|đó|nguyên|chúng|nó|hết))+)(?:\s+(?:đi|nhé|nha|ạ|em|for now|please))*`
const NO_FIRST = new RegExp(String.raw`^(${A_NO})(?:\s*[.,;:!…–-]+\s*|\s+(?=(?:and|but|và|nhưng|mà|let|ask|tell|have|để|bảo|nhờ|kêu|nhắn|i(?:['’]d)?|\p{L}+ (?:muốn|cần))\s))(?:(?:and|but|then|instead|just|và|nhưng|mà)[\s,]+)*(\S[^]*)$`, 'iu'), NO_BARE = new RegExp(String.raw`^(${A_NO})\s+(\S[^]*)$`, 'iu')
/** That no, and what is behind it. With no stop to hear, the name of another ends it: "Not now Lamp print the map." */
function noThen(words: string, others: ChiefAgent[]): [first: string, then: string] | undefined {
  const all = words.normalize('NFC').trim(), [, first, then] = NO_FIRST.exec(all) ?? []
  if (then !== undefined) return [first!, then]
  const [, no, rest] = NO_BARE.exec(all) ?? [], name = rest && mentioned(others, rest).find(({ heard, score }) => score >= NAMED && rest.toLowerCase().startsWith(heard.toLowerCase()))?.heard
  if (!rest || !name) return undefined
  return [no!, orderToOne(rest, others, '') ? rest : `${rest.slice(0, name.length)},${rest.slice(name.length)}`]
}
/** A no with another's name behind it, whatever that one is to do: nothing of it limits what was asked. */
export const isNoWithAnother = (words: string, others: ChiefAgent[], matter: string): boolean => { const then = noThen(words, others)?.[1]; return then !== undefined && orderToOne(then, others, matter) !== undefined }
/** An order with something of its own to do. Of what was asked itself, "No, let Lamp do it.", "No, Lamp should delete half.", it is no second one. */
function ownOrder(words: string, then: string | undefined, others: ChiefAgent[], matter: string): { agent: string; words: string } | undefined {
  const order = then === undefined ? undefined : orderToOne(then, others, matter)
  // "No, let Lamp do the deleting." hands over what was asked: that is read back whole for Lamp (byCode.ts).
  const given = order && givenTo(words, '', matter, others)
  if (given && !given.isNotClear) return undefined
  // "Không, để Lamp xóa đi.", "No, let Lamp pay now." name nothing of their own: it is what was asked.
  const does = plain(order?.words ?? '').replace(/(?: (?:đi|nhé|nha|ạ|em|luôn|giúp|hộ|please|now|today|then|instead|too|for me|up|out|off|away|down))+$/u, '').split(' ')
  // The same is done with it, or something as weighty: "sort the photos" is another thing than "delete the photos".
  const act = order?.words.split(/[,;]|\s(?=(?:but|nhưng)\s)/iu)[0] ?? '', isSame = shares(does[0]!, matter) || (shares(act, matter) && lastingOf(act) !== undefined)
  return !order || does.length < (tongueOf(order.words) === 'vi' ? 3 : 2) || isSame || (REMOVES.test(plain(order.words)) && REMOVES.test(plain(matter))) || THOSE.test(plain(order.words)) || /^\S+ (?:it|that|this|nó)(?= |$)/u.test(plain(order.words)) || OF_TURN.test(plain(order.words)) ? undefined : order
}
const withoutJoin = (one: string): string => one.replace(/^(?:and|but|và|nhưng) /iu, '')
/** "Keep the boat folder.", to "Delete the 9 old photo folders?": the very thing that is asked about. "Keep the old colors" has no more than its "old". */
const keepsOfIts = (one: string, matter: string): boolean => {
  const said = one.replace(/(?: (?:alone|be))?[\s.!…]*$/iu, ''), isVi = tongueOf(one) === 'vi', thing = isVi ? content(said)[1] : content(said).length > 1 ? plain(said).split(' ').at(-1) : undefined
  // "The big photo" is none of "the 9 old photo folders", "the wedding photos" are in them.
  const all = isVi ? content(matter) : plain(matter).split(' '), isOne = (its: string, at: number): boolean => its === `${thing}s` || `${its}s` === thing || (its === thing && !(!isVi && !its.endsWith('s') && all[at + 1]?.endsWith('s')))
  return thing !== undefined && REMOVES.test(plain(matter)) && (staysOf(one, matter) === 'part' || notThose(one, matter)) && all.some(isOne)
}
/** "Ask Lamp to print the map, and keep the boat folder." in two, where what is behind the comma is of the question: the boats had gone to Lamp, or to nobody, and two yeses deleted them (2027-01-01). */
function tailOf(order: string, others: ChiefAgent[], matter: string): [order: string, its: string] | undefined {
  // "Lamp, clean up the page, but keep the big photo.": its name alone is no order yet.
  const at = [...order.matchAll(/,\s+(?:(?:and|but|và|nhưng) )?|\s+(?:and|but|và|nhưng) /giu)].find(({ index, 0: gap }) => keepsOfIts(order.slice(index + gap.length).replace(/[\s.!…]+$/u, '').split(',')[0]!, matter) && orderToOne(order.slice(0, index), others, matter) !== undefined)
  return at && [`${order.slice(0, at.index)}.`, order.slice(at.index + at[0].length)]
}
/** What they say of the question, and what is behind it for another: "No, not all of them." and "Let Lamp print the map.", with a comma or a full stop between them. */
function sentenceBehind(words: string, others: ChiefAgent[], matter: string): [lead: string, then: string, ahead: string] | undefined {
  const isOrder = (one: string): boolean => orderToOne(one, others, matter) !== undefined && !spares(one, others, matter), isIts = (one: string): boolean => keepsOfIts(one, matter) || (REMOVES.test(plain(matter)) && notThose(one, matter))
  const all = sentences(words.normalize('NFC').trim()).flatMap((one) => {
    const at = isOrder(one) ? undefined : [...one.matchAll(/,\s+(?:(?:and|và) )?/giu)].map(({ index, 0: gap }) => index + gap.length).find((start) => isOrder(one.slice(start)))
    return at === undefined ? [one] : [one.slice(0, at).replace(/,\s+(?:(?:and|và) )?$/iu, '.'), one.slice(at)]
  }).flatMap((one) => (isOrder(one) ? tailOf(one, others, matter) ?? [one] : [one]))
  // "Ask Lamp to print the map, and keep the boat folder." begins with the order, and says what stays all the same.
  const first = all.findIndex(isOrder), at = first === 0 && !all.slice(1).some((one) => isIts(withoutJoin(one))) ? all.findIndex((one, n) => n > 0 && isOrder(one)) : first
  // "Don't tell Otter, tell Lamp to stop.": that is of what was told, and not of the question.
  if (at < 0 || (at > 0 && passesOn(plain(all[0]!).replace(/^(?:(?:no|please|không|thôi) )*(?:don t|do not|never|đừng|khỏi) /u, '')))) return undefined
  // "And keep the boat folder." behind the order is of the question too, where it has a word of that: else it is the order's.
  const behind = all.slice(at + 1).map(withoutJoin)
  return [[...all.slice(0, at), ...behind.filter(isIts)].join(' ').replace(/[\s.!…]+$/u, ''), [all[at]!, ...all.slice(at + 1).filter((_, n) => !isIts(behind[n]!))].join(' '), all.slice(0, at).join(' ')]
}
/** "No, don't delete them.", "No, leave the folders alone.": what begins with a no is the no, where it names no part. "Not all of them." is none: some may go. */
const BEGINS_NO = /^(?:(?:oh|ah|well|sorry|please|à|ờ) )*(?:no|nope|nah|not|don t|do not|never|leave|keep|không|đừng|thôi|khỏi|chưa|giữ|để)(?= |$)/u
const isWholeNo = (lead: string, matter: string): boolean => (isNoToIt(lead, matter) || BEGINS_NO.test(plain(lead))) && !namesPart(lead, matter) && !lead.split(/[,.;]\s+/u).some((one) => namesNoPart(one, matter))
/** "No, let Lamp print the map.", "No, don't delete them. Let Lamp print the map.", to what Otter asks: the no is the answer, and behind it is an order for Lamp. */
export function noAhead(words: string, others: ChiefAgent[], matter: string): { first: string; then: string; order: { agent: string; words: string } } | undefined {
  const behind = sentenceBehind(words, others, matter)
  // "No, don't delete them. Ask Lamp to print the map, and keep the boat folder.": with all of it kept, what stays says no more.
  for (const [first, then] of [noThen(words, others), behind && isWholeNo(behind[0], matter) ? behind : behind?.[2] && isWholeNo(behind[2], matter) ? [behind[2].replace(/[\s.!…]+$/u, ''), behind[1]] : undefined].filter((one) => one !== undefined)) {
    const order = ownOrder(words, then, others, matter)
    // "No, stop." is the no here, and none of what else that calls off.
    if (order) return { first: /(?:^| )(?:stop|forget|nothing)(?= |$)/u.test(plain(first)) ? 'No.' : `${first}.`, then: `${then.charAt(0).toUpperCase()}${then.slice(1)}`, order }
  }
  return undefined
}
/** "No, not all of them. Let Lamp print the map.": what stays of it, and the order for Lamp. */
export function limitThen(words: string, others: ChiefAgent[], d: Pick<Decision, 'question' | 'spoken' | 'options'>, tongue: Tongue): { limit: string; then: string; order: { agent: string; words: string } } | undefined {
  const matter = matterOf(d), [lead, then] = sentenceBehind(words, others, matter) ?? []
  if (lead === undefined || !REMOVES.test(plain(matter)) || isWholeNo(lead, matter) || noAhead(words, others, matter)) return undefined
  const order = ownOrder(words, then, others, matter)
  const limit = [lead, afterYes(lead)].map((heard) => standsWith(d, [{ heard, said: '' }], tongue)).find((one) => one !== undefined)
  return limit === undefined || !order ? undefined : { limit, then: then!, order }
}
/** "Delete them, but Lamp should keep the wedding.": that limits the delete, whoever keeps it. */
const SPARES = /^(?:(?:still|also|just|please|only|vẫn|cứ|chỉ) )*(?:keep(?! an eye)|save|store|hold on to|back up|spare|have|get|giữ|lưu|cất|chừa|có)(?= |$)/u
/** "… but tell Lamp to take a copy first." */
const IS_BEFORE = /(?:^| )(?:copy|copies|backup|bản sao)(?= |$).* (?:first|before|trước)(?= |$)/u
const spares = (one: string, others: ChiefAgent[], matter: string): boolean => { const does = plain(orderToOne(one, others, matter)?.words ?? ''); return REMOVES.test(plain(matter)) && (SPARES.test(does) || IS_BEFORE.test(does)) }
/** "Let Lamp keep the Christmas ones" and "let Lamp have a copy" say what is to stay, "I want Lamp to print the map" does not. */
export const saysKept = (one: string, others: ChiefAgent[], matter: string): boolean => REMOVES.test(plain(matter)) && saysWhatStays(one, matter) && (orderToOne(one, others, matter) === undefined || spares(one, others, matter))
/** "Yes, but ask Lamp to keep the Christmas ones." */
export const keepsIts = (words: string, others: ChiefAgent[], matter: string): boolean => { const limit = limitOf(words); return limit !== undefined && spares(limit, others, matter) }
/** [words] without what is ordered of another agent in them: "I want Lamp to print the map" is nothing that they need of the matter, and it had gone to the one that asks; so had "No rush, but ask Lamp to print the map." (2027-01-01). */
export function withoutOrders(words: string, agents: ChiefAgent[], d: Pick<Decision, 'agent' | 'question' | 'spoken' | 'options'>): string {
  const others = othersThan(agents, d), all = words.normalize('NFC').trim(), isOrder = (one: string): boolean => orderToOne(one, others, matterOf(d)) !== undefined && !spares(one, others, matterOf(d))
  const then = noThen(all, others)?.[1] ?? all, begins = all.endsWith(then) ? all.slice(0, all.length - then.length) : '', from = begins ? then : all
  let isLess = false
  const kept = sentences(from).flatMap((one) => {
    const at = [0, ...[...one.matchAll(/,\s+/gu)].map(({ index, 0: gap }) => index + gap.length)].find((start) => isOrder(one.slice(start)))
    if (at === undefined) return [one]
    isLess = true
    return at === 0 ? tailOf(one, others, matterOf(d))?.slice(1) ?? [] : [one.slice(0, at).replace(/,\s*$/u, '.')]
  })
  return isLess ? `${begins}${kept.map((one, at) => (at ? one : withoutJoin(one))).join(' ')}`.trim() : words
}
/** What has to be before it, or who has a word in it: "ask Lamp first", "wait for Lamp", "after Lamp has a copy", "Lamp should decide". */
const BEFORE_IT = /(?:^| )(?:first|before|until|till|after|once|when|wait for|decides?|trước|sau khi|khi nào|chờ|đợi|quyết)(?= |$)/u
/** "Let Lamp check them first", behind a yes: the yes hangs on it, and "Delete them" had gone alone (2027-01-01). */
export const hangsOn = (words: string, others: ChiefAgent[], matter: string): boolean => { const does = plain(orderToOne(words, others, matter)?.words ?? ''); return hasToDo(words, others) || IS_BEFORE.test(does) || (BEFORE_IT.test(does) && OF_THOSE.test(does)) }
/** [words] name one of [others], and are of the question that is open all the same: a part that stays for it, or what has to be before it. Taken for that one's they were left out, and two yeses deleted it all (2027-01-01). */
export const limitsByOther = (words: string, others: ChiefAgent[], matter: string): boolean => !/\?\s*$/u.test(words) && mentioned(others, words).some(({ score }) => score >= NAMED) && orderToOne(words, others, matter) === undefined && (saysWhatStays(words, matter) || BEFORE_IT.test(plain(words)))
