/**
 * What they say so plainly that no model is needed for it: an order for an agent that they name, and whether one was done. The
 * model's first word can take five seconds, and twice in one morning an order was lost to that (2026-12-29).
 *
 * An order found here goes out with nobody asking back, so what is not sure is none, and the model has it: whom it is for, half
 * a sentence, a condition that only they can know, a thought, what they told already or do not want told.
 */
import type { ChiefAgent, ChiefState } from '../types.js'
import { content, isForChief, isNo, isQuestion, letsItBe, plain, saysBye, saysThanks, tongueOf, type Tongue } from './heard.js'
import { byPlace, mentioned, NAMED, named, namedIn, namesOf, onlyNames, SURE, whichOf } from './names.js'
import { drops } from './words.js'
import { arrivedSaid, sayable, sentences } from './speech.js'
import { DOES_EN } from './words.js'

export type Order = {
  /** Their own words, turned to speak to it: "Stop until tomorrow." */
  message: string
  /** What they asked or ordered besides, whole. */
  besides?: string
} & (
  /** Whom it is for, by id. */
  | { agents: string[]; asks?: undefined }
  /** The one it may be for: they are asked first. They said one word of its name ("the desk agent") or what sounds like it ("Cora"
   *  for Coral PM), it is a word like any other ("the shop"), or this may be a wish and no order ("I want Docs to stop"). */
  | { asks: string; agents?: undefined }
)

const either = (words: string): string => `(?:${words})`
/** One of [words] stands in a text, as a word of its own. */
const has = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}'])${either(words)}(?![\\p{L}\\p{M}'])`, 'iu')
const starts = (words: string): RegExp => new RegExp(`^${either(words)}(?![\\p{L}\\p{M}'])`, 'iu')
const ends = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}'])${either(words)}$`, 'iu')
const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

const HESITATES = /(?<![\p{L}\p{M}'])(?:u+h+|u+m+|e+r+m*|h+m+|ừm+|ờm*|ơ+)(?![\p{L}\p{M}'])[,.…]*/giu
const clean = (heard: string): string => heard.normalize('NFC').replace(/[‘’]/g, '\'').replace(/[“”]/g, '"').replace(HESITATES, ' ').replace(/\s+/g, ' ').trim()

// ── The order: who says it ────────────────────────────────────────────────────────────────────────────

/** Said before an order, and no part of it. A yes or a no is none of these: it may answer what Chief had asked. */
const LEAD = new RegExp(`^(?:${either([
  'ok|okay|oke|hey|hi|so|well|and|then|alright|all right|right|please|chief|now|also|just|good|great|thanks|thank you|let\'s|let us', '(?:no,? )?i said(?: to)?', 'i (?:want|need|would like) (?:you )?to(?= (?:tell|ask|have|get|let|remind))|i\'d like (?:you )?to(?= (?:tell|ask|have|get|let|remind))', 'go(?: ahead)? and',
  'à|này|nè|rồi|vậy|vậy thì|thì|thế|giờ|bây giờ|em ơi|ơi|em|làm ơn|phiền em|giúp anh|nhờ em|hãy|cứ',
].join('|'))}[,.!:]? )+`, 'iu')
const ASKED_KINDLY = /^(?:can|could|would|will) you (?:please |just )*/iu

/** How an order for an agent begins, and what may follow its name. */
const HEADS: Array<[RegExp, Way]> = [
  [/^(?:tell|message|notify|text|remind) /iu, 'tell'], [/^(?:ask|get|order|instruct) /iu, 'to'], [/^(?:have|make) /iu, 'do'], [/^let /iu, 'let'],
  [/^(?:i (?:want|need|would like)|i'd like) /iu, 'to'], [/^i (?:don't|do not) want /iu, 'not'],
  [/^(?:bảo|kêu|nhờ|dặn|yêu cầu|nhắc|(?:nhắn|nói|báo)(?: cho| với| tin cho)?) /iu, 'bảo'], [/^cho /iu, 'cho'], [/^(?:anh|chị|tôi|mình) (?:muốn|cần) /iu, 'bảo'], [/^(?:anh|chị|tôi|mình) không muốn /iu, 'không'],
]
/** Said to pass something on, and for nothing else. */
const TOLD = starts('tell|message|notify|text|remind|ask|order|instruct|bảo|kêu|nhờ|dặn|yêu cầu|nhắc|nhắn|nói|báo')
type Way = 'tell' | 'to' | 'do' | 'let' | 'not' | 'bảo' | 'cho' | 'không'

interface Word { text: string; from: number; to: number }
const wordsOf = (text: string): Word[] => [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((one) => ({ text: one[0].toLowerCase(), from: one.index, to: one.index + one[0].length }))
/** Around a name, and no part of it. */
const BESIDE = set('the my our that this both con thằng đứa bên cái cả'), AFTER = set('agent one session harness bot thread'), A_PERSON = set('guy team')
/** One of several with one name (names.ts `apart`): who can say which. */
const ONE_OF = set('other third fourth fifth old number')
const NAME_WORDS = 12

/** How many words [said] begins with that are of [its] name as they are written, where there are two or more and no other agent has
 *  them all: "desk plants" of Cut back desk plants. Else 0; undefined where others have them too, and nobody can tell whose. */
function partOf(its: ChiefAgent, said: string[], agents: ChiefAgent[]): number | undefined {
  const names = namesOf(agents), known = (agent: ChiefAgent): Set<string> => { const { say, full } = names.get(agent.id)!; return new Set(wordsOf(`${say} ${full}`).map(({ text }) => text)) }
  const all = known(its), end = said.findIndex((word) => !all.has(word)), part = said.slice(0, end < 0 ? said.length : end)
  while (BETWEEN.has(part.at(-1)!)) part.pop()
  const many = part.length ? agents.filter((agent) => { const one = known(agent); return part.every((word) => one.has(word)) }).length : 0
  return many > 1 ? undefined : part.length >= 2 ? part.length : 0
}
/** Also in a name, and after one: "tell Wall clock to stop", of a Wall clock that learns to chime. */
const BETWEEN = set('to that is and not of the là')

/** Those named at the start of [text], and what comes after. Undefined: somebody is not. `isMaybe`: of one of them
 *  they said one word, or what only sounds like it, or it may be a thing ("the shop", "the mail guy"). `areAgents`: they are said to be ("the desk agent"). */
export function namesAt(text: string, agents: ChiefAgent[]): { ids: string[]; rest: string; isMaybe: boolean; areAgents: boolean } | undefined {
  const words = wordsOf(text), ids: string[] = []
  let isMaybe = false, areAgents = true
  for (let at = 0; ;) {
    const begun = at
    while (words[at] && BESIDE.has(words[at].text)) at++
    // "Agent 2", as Chief says it of one that is called "2".
    const isSaidSo = words[at]?.text === 'agent' && words[at + 1] !== undefined
    if (isSaidSo) at++
    const isThing = !isSaidSo && words[begun]?.text === 'the'
    if (ONE_OF.has(words[at]?.text)) return undefined
    const next = words.slice(at, at + NAME_WORDS).map((word) => word.text).join(' ')
    // After "tell" a name stands, so one that sounds like it counts: clear of any other, as its very name always is.
    const [found, other] = mentioned(agents, `tell ${next}`).filter(({ heard, score }) => score >= SURE && `${next} `.startsWith(`${heard} `))
    if (!found || (other && found.score - other.score < (found.score === 1 ? 0.04 : 0.1))) return undefined
    // "Tell that one to wait", with an agent called "1".
    if (found.isWord && at > begun && !isSaidSo && !AFTER.has(words[at + 1]?.text)) return undefined
    if (!ids.includes(found.agent.id)) ids.push(found.agent.id)
    // By code alone an order goes to a name as it is written, or to two words that are its alone (the lead, 2026-12-29).
    const isWhole = found.score === 1, part = isWhole ? 0 : partOf(found.agent, words.slice(at).map(({ text }) => text), agents)
    if (part === undefined) return undefined
    const size = part || found.heard.split(' ').length
    at += size
    const isAgent = words[at] !== undefined && AFTER.has(words[at].text), isPerson = words[at] !== undefined && A_PERSON.has(words[at].text)
    if (isAgent || isPerson) at++
    areAgents &&= isAgent
    if ((!isWhole && !part) || isPerson || (isThing && size === 1 && !isAgent)) isMaybe = true
    if (!words[at]) return { ids, rest: '', isMaybe, areAgents }
    // "Site's owner" is another.
    if (words[at].text === 's') return undefined
    const between = text.slice(words[at - 1].to, words[at].from)
    if (/^(?:and|plus|và|với|cùng)$/.test(words[at].text)) { at++; continue }
    // "Site, Docs and Shop": after a comma another may come, or what they are to do.
    if (/,/.test(between) && namesAt(text.slice(words[at].from), agents)) continue
    return { ids, rest: text.slice(words[at].from), isMaybe, areAgents }
  }
}

/** An order as it begins, [rest] with the name. */
export function headOf(text: string): { head: string; rest: string; isEnglish: boolean } | undefined {
  const asked = text.replace(LEAD, '').replace(ASKED_KINDLY, ''), found = HEADS.find(([one, way]) => way !== 'not' && way !== 'không' && one.test(asked))
  return found && { head: found[0].exec(asked)![0], rest: asked.replace(found[0], ''), isEnglish: !['bảo', 'cho'].includes(found[1]) }
}
/** "Docs to stamp it", "Docs thì quét nhà", behind an order for another. */
const BESIDE_OF = /^(?:(?:not )?to|thì|cứ|hãy|đừng|khỏi) (?=\p{L})/iu
export const isBesideOf = (rest: string): boolean => BESIDE_OF.test(rest)
/** What is to be done, with no word before it that passes it on: "Docs, put it outside", "Docs ơi lau bàn giúp anh", "it is Docs that should wait". */
const IS_THE_ONE = /^(?:(?:không phải|not) (?<not>.+?),? (?:mà|but) )?(?<who>.+?) (?:mới )?(?:là (?:người|đứa|con|bên)(?: phải| sẽ)?|is the one (?:to|(?:who|that) (?:should|has to|must|needs to))) (?<does>.+)$/iu
/** "Not Docs, Site is the one to wait", without all that only says whom: "Site wait". */
export const withoutWhom = (words: string): string => { const one = IS_THE_ONE.exec(words.trim())?.groups; return one ? `${one.who} ${one.does}` : words }
const OI = /^ơi[, ]+/iu, ASKS_IT = /(?:^(?:hãy|cứ|đừng|nhớ|làm ơn) )|(?: (?:nhé|nha|nghe|đi|giúp|giùm|dùm|hộ)(?: (?:anh|em|chị|tôi|mình|với))*)$/iu
const NOT_THEM = /^(?:no,? )?(?:not|không phải) /iu, SHOULD = /^(?:(?:is the one (?:who |that )?)?(?:should|must|has to|needs to)|is the one to|(?:mới )?là (?:người|đứa|con|bên)(?: phải| sẽ)?|mới phải) /iu
/** What stands behind "not Kite" and "không phải Tre", where that is somebody else's: "Rook should move the tray", "tell Rook to wait". */
function behindNot(text: string, agents: ChiefAgent[]): { rest: string; not: string[] } | undefined {
  if (!NOT_THEM.test(text)) return undefined
  // With a comma the two names are not one list.
  const [, one, other] = /^([^,;.]+)[,;.] (.+)$/u.exec(text.replace(NOT_THEM, '')) ?? [], isApart = one !== undefined && namesAt(one, agents)?.rest === ''
  const not = namesAt(isApart ? one : text.replace(NOT_THEM, ''), agents), rest = (isApart ? other : not?.rest)?.trim().replace(/^(?:but|mà) /iu, '')
  return not && rest ? { rest, not: not.ids } : undefined
}
/** "Docs work fine" says how they are. */
const HOW_IT_IS = set('work look cost need rest'), STATES = /(?:^| )(?:yet|fine|well|great|now|already)$/u

function unled(text: string, agents: ChiefAgent[]): { agent: string; message: string } | undefined {
  if (/\?\s*$/u.test(text)) return undefined
  const one = IS_THE_ONE.exec(text)?.groups, whom = namesAt(one ? one.who! : text, agents)
  if (!whom || whom.isMaybe || whom.ids.length !== 1 || (one ? whom.rest !== '' : whom.rest === '')) return undefined
  const said = (one ? one.does! : whom.rest).replace(/[.!…\s]+$/u, '').replace(/^[, ]*(?:can|could|would|will) you /iu, ''), isCalled = OI.test(said), rest = said.replace(OI, '').replace(/^(?:please|just|làm ơn) /iu, ''), first = wordsOf(rest)[0]?.text ?? ''
  const bare = rest.replace(NICETIES, '').replace(/ đi$/iu, '').trim(), isVi = tongueOf(rest) === 'vi' || isCalled || ASKS_IT.test(rest)
  const does = isVi ? (one !== undefined || isCalled || ASKS_IT.test(rest)) && !/^(?:đang|đã|chưa|bị|vẫn|ở)(?= )/iu.test(rest) && !ASKS_VI.test(bare) : (one !== undefined || ((DOES_EN.has(first) || FORBIDS.test(rest)) && !HOW_IT_IS.has(first) && !STATES.test(plain(bare)))) && wordsOf(bare).length > 1
  return does && bare !== '' && wordsOf(bare).length <= LONGEST ? { agent: whom.ids[0]!, message: ended(bare) } : undefined
}

// ── The order: what of it is for the agent ────────────────────────────────────────────────────────────

const WHERE = 'the|it|that|this|there|they|we|he|she|my|our|any|anything|everything|all|i|you'
/** A question for Chief, after "and", or that they want it brought again: "tell Docs to wait and remind me tomorrow". */
const ASKS_NEXT = starts(`(?:next(?: one| please)?|the next one)$|remind me|ask me (?:again|later|about|tomorrow|tonight|in|on|at)|bring (?:it|that|this) (?:back|up)|(?:come|get) back to me|nhắc(?: lại)? (?:tôi|anh|em|chị|mình)|hỏi lại (?:tôi|anh|em|chị|mình)|(?:what|who|anything) else|(?:is|are|was|were|does|did|has|have|do|can|could|will|would|should) (?:${WHERE})|(?:what|how|when|where|who|why|which)(?:'s| is| are| was| were| did| do| does| has| have| will| about| many| much)`)
const IS_OF = /^(?:is|are|was|were|does|did|has|have|how is|how are|how's|what about|how about) (.+)$/iu
const ASKS_VI = ends('chưa|không|sao rồi|thế nào(?: rồi)?|gì|đâu|sao|bao nhiêu|mấy giờ|hả|vậy|à|nhỉ|chứ|nào|được không')

/** Where in [text] something else begins that they want: a question to Chief, or an order for another. -1: nowhere. null: it may,
 *  and nobody can tell from this. */
function besidesAt(text: string, agents: ChiefAgent[]): number | null {
  const bye = /[, ]+(?:and )?(?:that's (?:all|it)|that is all|that will be all|bye|goodbye|good night|see you(?: later| tomorrow)?|thế thôi|vậy thôi|thế là hết)$/iu.exec(text)
  if (bye) return bye.index + /^[, ]+(?:and )?/iu.exec(bye[0])![0].length
  for (const { index, 0: joint, 1: comma = '' } of text.matchAll(/([,;])? (?:(?:oh )?and also|(?:oh )?and then|(?:oh )?and|also|but|then|còn|rồi|và|với lại|nhưng) |[,;] /giu)) {
    const at = index + joint.length, next = text.slice(at)
    const isOrder = HEADS.some(([head, way]) => way !== 'not' && way !== 'không' && head.test(next) && namesAt(next.replace(head, ''), agents) !== undefined)
    const of = IS_OF.exec(next)?.[1]
    if (isOrder || ASKS_NEXT.test(next) || (of && namesAt(of, agents))) return has('what|which|who|how|where').test(text.slice(0, index)) ? null : at
    // "Stop and Site too" is for both, and "wait for Mail and Docs" is not.
    const also = namesAt(next.replace(/^(?:also|the same for|same for) /iu, ''), agents)
    if (also && /^(?:too|also|as well|then)?$/iu.test(also.rest) && !mentioned(agents, text.slice(0, index)).some(({ heard, score }) => score >= NAMED && plain(text.slice(0, index)).endsWith(heard))) return null
    // "Site to stop and Docs to wait"; "check it and tell me", which either may be meant to do.
    if (starts('(?:tell|show|give|read|let) (?:me|us)|i (?:want|need|would like)|i\'d like|(?:báo|nói|nhắn|kể|cho)(?: lại)?(?: cho)? (?:anh|chị|tôi|mình)').test(next) || starts('(?:not )?to|should|can|must|needs to|has to').test(namesAt(next, agents)?.rest ?? '')) return null
    if (tongueOf(next) === 'vi' && ASKS_VI.test(next)) return comma || /[,;]|còn/u.test(joint) ? at : null
    // "Còn Docs thì làm tiếp" is for Docs.
    if (/còn/iu.test(joint) && namesAt(next, agents)) return null
  }
  return -1
}

/** All they want told is to drop it. After anything else the same words take that back. */
const DROPS = new RegExp(`^(?:please )?(?:${either('forget|cancel|drop|skip|scratch|never ?mind')}(?: about)?(?: (?:it|that|this))?|(?:thôi |khỏi |huỷ |hủy )?bỏ(?: (?:nó|cái đó|cái này|việc đó))?(?: đi)?)$`, 'iu')
/** They took it back, or are not sure of it. */
const TAKEN_BACK = has('(?:just |only )?(?:kidding|joking)|a joke|đùa|giỡn|no wait|wait no|actually|i mean|i meant|sorry|scratch that|never ?mind|forget (?:it|that)|on second thought|maybe|perhaps|i think|i guess|not sure|probably|no no|no (?:tell|ask)|hold on|strike that|or'
  + '|(?<!(?:send|make|do|with|has|have|had|is|are|was|were|there|and|but|add|use|leave|show|take|want|wants|need|needs|get|give|write|allow|say|says|in|at|by|for|of|means|so) )no(?! (?:more|longer|one)(?= |$)) \\p{L}+|không (?:thứ|mai|ngày|hôm|tuần|tối|sáng|chiều|\\d+)'
  + '|à không|không phải|ý (?:anh|em|chị|tôi|mình)(?: là)?|nhầm|thôi khỏi|hay|hay là|hoặc|hoặc là|có lẽ|chắc|chắc là|hình như|(?<!^)khoan|quên đi|thôi không|không (?:bảo|nhắn)|(?<=\\s)à (?:\\d+|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)')
/** Words about the talk, or to Chief: an agent has heard nothing of it. */
const OF_THE_TALK = has('you|your|yours|you\'re|(?:that|this|these|those|which|another|the (?:first|second|third|fourth|last|other|same|next|previous|former|latter)) ones?|the (?:first|second|third|last|other|same)(?: (?:option|way|choice|idea))?(?= |$)(?! \\p{L})|the same|the other (?:one|option|way)|do (?:that|this|so)|(?:the|that|this) (?:thing|stuff|usual)(?! \\p{L})|last time|(?:like|as) (?:before|always|usual)'
  + '|(?:what|as|like|how) (?:i|we|he|she|they) (?:said|say|told|want|wanted|asked|meant|suggested|decided|think|discussed|agreed)|em|chief|cái (?:đó|này|kia|ấy|thứ \\p{L}+|đầu|đầu tiên|cuối)|như (?:vậy|thế|anh|chị|mình)|giống (?:vậy|thế)|phương án|lựa chọn|theo ý')
const POINTS = ends('that|this|those|these|(?<!say )so|whatever|next|same for \\p{L}+|vậy|thế|(?:việc|điều|vụ|chuyện|làm) (?:đó|này|kia)')
/** A condition, and those of them that an agent can see for itself. To wait for a word of theirs is one it can keep. */
const CONDITION = has('if|unless|when|whenever|in case|as long as|provided|assuming|whether|(?<!at )once(?! more| again| and for all)|as soon as|(?<!a )while|depending|nếu|trừ khi|trừ phi|khi nào|lúc nào|miễn là|hễ|một khi|khi|lúc(?! (?:\\d|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mấy|sáng|trưa|chiều|tối))')
const SEEN = new RegExp([
  '\\b(?:when|once|as soon as) (?:it|this|that|they|everything|all|the \\p{L}+)(?:\'s| is| are|\'re| has| have)?(?: all)? (?:done|finished|ready|over|complete|completed|green|passed|passes|pass|finish|finishes|ends?)(?![\\p{L}])', '(?:khi|sau khi)(?: làm| chạy)? xong(?! việc của)',
  '\\b(?:check|see|find out|figure out|test|look) (?:if|whether)(?![\\p{L}])', '^(?:wait|stop|hold|pause|stay|keep|rest|don\'t|do not)(?![\\p{L}\']).* (?:until|till) (?!you)', '^(?:chờ|đợi|dừng|ngưng|nghỉ|giữ|đừng|tạm).* (?:tới|đến) (?:khi|lúc)(?! em)',
].join('|'), 'giu')
const WAITS_FOR = /\b(?:until|till) (?:i|we|he|she|they|it|docs)\b/iu
/** Half a sentence: more was to come. */
const CUT_OFF = ends('say|tell|to|the|a|an|and|but|of|with|for|from|at|if|as|my|his|her|our|their|its|is|are|was|be|not|don\'t|do|does|very|than|because|until|till|into|about|when|và|với|của|là|thì|mà|để|nhưng|nếu|khi|vì|cho|rồi|bị|đang|sẽ|tới|đến')
const NICETIES = new RegExp(`(?:(?:^|[, ]+)${either('please|thanks|thank you|(?:cảm|cám) ơn(?: (?:em|nhiều))?|okay|ok|chief|then|will you|would you|can you|could you|nhé|nha|nghe|ạ|em|em ơi|(?:giùm|giúp|dùm|hộ)(?: (?:anh|chị|tôi|mình))?|cho (?:anh|chị|tôi|mình) với')})+[.!]*$`, 'iu')

const NO_VERB = set('the a an my our his her their its it i we he she they what when where who how why which that this these those yes no yeah about of from in on at for with everything something anything nothing more all one two three')
const SAME_WHEN_DONE = set('open run set put cut read split cost shut')
const FORBIDS = starts('don\'t|do not|never|no more|not (?:now|yet|today)')
/** What may be let: "let Site look bad" is no order. */
const LET = starts('go on|go ahead|continue|carry on|keep going|run|finish|start|stop|wait|rest|sleep|ship it|do it')
const CHO = starts('dừng|ngưng|nghỉ|tạm|chạy|làm tiếp|tiếp tục|bắt đầu|chờ|đợi|đăng')
const TELLS = has('is|are|was|were|am|has|have|had|can|can\'t|cannot|could|couldn\'t|will|won\'t|would|wouldn\'t|should|shouldn\'t|must|mustn\'t|may|might|do|does|don\'t|doesn\'t|did|didn\'t|isn\'t|aren\'t|wasn\'t|need|needs|want|wants|prefer|like|likes|love|hate|know|see|saw|found|said|look|looks|work|works|ship|launch|start|starts|stop|stops|go|goes|come|comes|get|gets|cost|costs|take|takes|leave|leaves|\\p{L}{2,}ed'
  + '|it\'s|that\'s|there\'s|i\'m|we\'re|they\'re|he\'s|she\'s|i\'ll|we\'ll|it\'ll|they\'ll')
/** "It can go on", of the agent itself. "It should be blue" is of what it makes. */
const OF_ITSELF = /(?<=^| (?:and|but|so|that) )(?:it|he|she|they) (can|may|should|must|has to|have to|needs to|need to|can't|cannot|can not|shouldn't|should not|must not|mustn't|doesn't have to|does not have to|doesn't need to|does not need to|don't have to|do not have to) (?!(?:be|have|look|work|say|cost|fit|show|match|read)\b)/giu
const toYou = (text: string): string => text.replace(OF_ITSELF, (_, modal: string) => `you ${modal.toLowerCase().replace(/^has/, 'have').replace(/^needs/, 'need').replace(/^doesn't/, 'don\'t').replace(/^does not/, 'do not')} `)
/** "And not to start again", after another "to". */
const inside = (text: string): string => text.replace(/(?<= (?:and|but) )not to (?=\p{L})/giu, 'do not ').replace(/(?<= (?:and|but|then) )to (?=\p{L})/giu, '')

/** One question more, with no "and" before it: "stop is the page live", "stop what's next". */
const RUNS_ON = new RegExp(`^(?!.*(?<![\\p{L}])(?:what|who|how|where|which|why|that|because|sure|if|whether)(?![\\p{L}])).* (?:is|are|was|were|does|did|has|can|could|will|would|should|do) (?:the|it|that|this|there|they|we|he|she|my|our|i|any)(?![\\p{L}])|^(?:stop|wait|pause|hold|continue|go on|start|finish|hurry|rest)(?: \\p{L}+){0,3} (?:what|how|who|why|when|where|which)(?:'s| is| are| did| do| does| has)(?![\\p{L}])`, 'iu')

/** What is said to the agent, from what came after its name. Undefined: that is no order. */
function turned(rest: string, way: Way): string | undefined {
  if (way === 'bảo' || way === 'cho' || way === 'không') {
    const said = rest.replace(/^(?:(?:biết|là|rằng|nó|thì|hãy)[,:]? )+/iu, '')
    if (starts('về|của|khi nào|bao giờ|gì|sao|ai|đâu|là|ừ|(?:không|có|được|ok|okay|oke|rồi|biết)$').test(said) || (way === 'cho' && !CHO.test(said))) return undefined
    return way === 'không' ? `không ${said}` : said
  }
  // "Not to wait for Docs and to go on": how far the "not" goes is theirs to say.
  if (/^(?:to )?(?:not|never) .* and to /iu.test(rest)) return undefined
  const not = /^(?:not to|to not|to never|never to) (?:please )?(.+)$/iu.exec(rest), to = /^to (?:please |just )*(.+)$/iu.exec(rest)?.[1]
  if (not) return `${/never/i.test(rest.slice(0, 9)) ? 'never' : 'do not'} ${not[1]}`
  // "I want Docs to be the first page", "I need Docs to finish before I decide": how they would like it, and no order.
  if (/^to (?:be|have|win|look|feel|seem|become|stay|know|see)(?![\p{L}])/iu.test(rest) || (/^(?:to|not to) /iu.test(rest) && / (?:before|so|so that) (?:i|we) /iu.test(rest))) return undefined
  if (to) return NO_VERB.has(wordsOf(to)[0]?.text ?? 'the') ? undefined : way === 'not' ? `don't ${to}` : inside(to)
  const first = wordsOf(rest)[0]?.text ?? ''
  // "Have Docs run yet" asks, and "have Docs open on the big screen" tells: the same words as an order's.
  if (way === 'do') return DOES_EN.has(first) && !SAME_WHEN_DONE.has(first) ? rest : undefined
  if (way === 'let' && !/^know /iu.test(rest)) return LET.test(rest) ? rest : undefined
  if (way !== 'tell' && way !== 'let') return undefined
  const clause = rest.replace(/^(?:know )?(?:that )?/iu, '')
  if (way === 'tell' && clause === rest && (DOES_EN.has(first) || FORBIDS.test(rest))) return rest
  return !starts('about|of|off|what|how|why|who|where|which|when|yes|no|yeah|nope|ok|okay|something|everything|anything|nothing$|more|with|for|at|in|on|by|from|to|plus|and|not|than|like|as').test(clause) && wordsOf(clause).length > 2 && TELLS.test(clause) ? toYou(clause) : undefined
}

const NOTS = /(?<![\p{L}\p{M}])(?:not|no|never|nobody|nothing|none|without|nor|neither|\p{L}+n't|cannot|đừng|không|chưa|khỏi|chẳng|chả)(?![\p{L}\p{M}])/giu
/** Each "not" of [heard], and "don't" for any with an n't in it. */
const nots = (text: string): string[] => (text.match(NOTS) ?? []).map((word) => word.toLowerCase().replace(/^\p{L}+n't$/u, 'not').replace('cannot', 'not')).sort()
const LONGEST = 60
/** As a sentence. */
const ended = (text: string): string => `${text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())}.`

/** They take it back, or put another thing or number in its place, where they are to say it whole. */
const UNSAID = has('no wait|wait no|scratch that|strike that|never ?mind|forget (?:it|that)|kidding|joking|on second thought|no (?:\\d+|two|three|four|five|six|seven|eight|nine|ten)|à không|thôi khỏi|thôi không|quên đi|nhầm|đùa|giỡn|(?<=\\s)à (?:\\d+|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)')
/** An order for somebody that code cannot carry out as it is, in their own words: what they are asked about. Not where they take it back, or broke off. */
export function saidFor(heard: string, agents: ChiefAgent[]): { agents: string[]; message: string } | undefined {
  const text = heard.trim().replace(LEAD, '').replace(ASKED_KINDLY, ''), head = headOf(text), whom = head && namesAt(head.rest, agents)
  const message = whom?.rest.replace(/^(?:(?:please )?to|thì|là|rằng) /iu, '').replace(/[.!…\s]+$/u, '') ?? ''
  if (!whom || !message || /\?$/u.test(message) || UNSAID.test(message) || CUT_OFF.test(message) || wordsOf(message).length > LONGEST) return undefined
  return { agents: whom.ids, message: ended(message) }
}

/** The order in [heard] that code can carry out as it is, or nothing. [agents]: all there are. */
export function order(heard: string, agents: ChiefAgent[], isNext = false): Order | undefined {
  const behind = behindNot(heard.trim(), agents)
  if (behind) {
    const whom = namesAt(behind.rest, agents), does = whom && SHOULD.test(whom.rest) ? whom.rest.replace(SHOULD, '').replace(/[.!…\s]+$/u, '') : '', its = whom ? undefined : order(behind.rest, agents)
    const [agent] = whom?.ids ?? its?.agents ?? [], message = does ? ended(does) : its?.message
    return agent && message && !whom?.isMaybe && (whom?.ids ?? its!.agents!).length === 1 && !behind.not.includes(agent) && !/\?\s*$/u.test(behind.rest) ? { asks: agent, message } : undefined
  }
  const all = clean(heard), led = all.replace(LEAD, ''), asked = led.replace(ASKED_KINDLY, ''), isAsked = asked !== led
  const [head, begun] = HEADS.find(([one]) => one.test(asked)) ?? []
  if (!head || !begun) {
    // Behind an order for another it needs no word that passes it on: "bảo Site lau bàn, Docs quét nhà".
    const next = isNext ? namesAt(asked, agents) : undefined
    const its = unled(asked, agents) ?? (isNext && next && next.ids.length === 1 && !next.isMaybe && next.rest ? { agent: next.ids[0]!, message: ended(next.rest.replace(/[.!…\s]+$/u, '')) } : undefined)
    return its && { asks: its.agent, message: its.message }
  }
  const whom = namesAt(asked.replace(head, ''), agents)
  if (!whom?.rest) return undefined
  // "Tell Site dừng lại".
  const way = (begun === 'tell' || begun === 'to') && tongueOf(whom.rest) === 'vi' ? 'bảo' : begun
  // A pause of theirs is a full stop to a transcriber: "Tell Site to stop. Until tomorrow."
  const [first = '', ...others] = sentences(whom.rest.replace(/[.…]+ (until|till|and|but|because|so|then|with|without|for|by|before|after|tới|đến|cho tới|vì|nhưng|rồi|và) /giu, (_, word: string) => ` ${word.toLowerCase()} `)), next = others.join(' ')
  const at = besidesAt(first, agents)
  if (at === null) return undefined
  const besides = [at < 0 ? '' : first.slice(at), next && !saysThanks(next) ? next : ''].filter(Boolean).join(' ')
  // What comes after it is for Chief when it asks, or orders something else. Else it may be more of the order.
  if (next && besides.endsWith(next) && at < 0 && !saysBye(next) && !/\?\s*$/.test(next) && !ASKS_VI.test(plain(next)) && !ASKS_NEXT.test(next) && order(next, agents) === undefined) return undefined
  const own = (at < 0 ? first : first.slice(0, at).replace(/[,;]? (?:(?:oh )?and also|(?:oh )?and then|(?:oh )?and|also|but|then|còn|rồi|và|với lại|nhưng) $|[,; ]+$/iu, ''))
  if (/\?\s*$/.test(own) && !isAsked) return undefined
  const bare = own.replace(/[.!?…\s]+$/, '').replace(NICETIES, '').trim(), message = turned(bare, way)
  if (message && DROPS.test(message) && whom.ids.length === 1) return { asks: whom.ids[0], message: ended(message), ...(besides && { besides }) }
  if (!message || TAKEN_BACK.test(bare) || OF_THE_TALK.test(bare) || POINTS.test(message) || CUT_OFF.test(/^(?:là|rằng|biết) /iu.test(whom.rest) ? message.replace(/ rồi$/iu, '') : message) || (ASKS_VI.test(message) && !/^(?:đừng|không|khỏi|chưa) .* gì$/iu.test(message)) || wordsOf(message).length > LONGEST) return undefined
  if ((way !== 'tell' || DOES_EN.has(wordsOf(message)[0].text)) && RUNS_ON.test(message)) return undefined
  // "Bảo Site Docs dừng": both, or that of the one to the other.
  if (way === 'bảo' && !/^(?:là|rằng|biết) /iu.test(whom.rest) && namesAt(message, agents)) return undefined
  if (CONDITION.test(message.replace(SEEN, ' ')) || (WAITS_FOR.test(message) && !message.match(SEEN))) return undefined
  if (nots(all).join() !== nots(`${/^no,? i said/iu.test(all) ? 'no ' : ''}${message} ${besides}`).join()) return undefined
  const its = { message: ended(message), ...(besides && { besides }) }
  // "Let the kettle run", "I want Docs to stop": it may be meant for nobody, unless they ask it of Chief.
  const isWish = !whom.areAgents && !TOLD.test(asked) && !/^let .* know /iu.test(asked) && !(isAsked || /(?<![\p{L}])(?:please|you to|làm ơn)(?![\p{L}])/iu.test(all))
  if (!whom.isMaybe && !isWish) return { agents: whom.ids, ...its }
  return whom.ids.length === 1 && !(whom.isMaybe && isWish) ? { asks: whom.ids[0], ...its } : undefined
}

/** Their order, where several are called what they said: "tell web to stop", with a web in the shop and one in the bakery. */
export function orderForOne(heard: string, agents: ChiefAgent[]): { of: string[]; message: string; besides?: string } | undefined {
  const of = named(agents, heard).either.find((group) => group.length > 1 && group.every(({ score }) => score === 1))?.map(({ agent }) => agent.id)
  if (!of) return undefined
  // As if there were the first of them alone.
  const its = order(heard, agents.filter(({ id }) => id === of[0] || !of.includes(id)))
  return its?.agents?.length === 1 && its.agents[0] === of[0] ? { of, message: its.message, ...(its.besides && { besides: its.besides }) } : undefined
}

// ── Whether it was done ───────────────────────────────────────────────────────────────────────────────

/** Words of theirs that went to an agent. */
export interface SentTo { agent: string; at: string; words: string; ok: boolean; held?: boolean }

const whole = (words: string): RegExp => new RegExp(`^${either(words)}$`, 'u')
const IT = '(?:it|they|he|she|them|him|her)', NÓ = '(?:nó|tụi nó|bọn nó|bên đó|đứa đó|con đó)'
const YET = '(?: (?:yet|already|now|then|right|by now|so far|back))*', CHƯA = '(?:chưa|không|rồi hả|rồi à|rồi phải không|rồi đúng không|hả)'
/** They ask whether it has their words, or what it wrote. */
const HAS_IT = whole([
  `(?:does|do|did|has|have) ${IT} (?:have|get|got|gotten|receive|received|hear|heard|know|see|seen|read|understand|understood)(?: (?:it|that|this|them|me|about it|(?:the|my) (?:message|order|words|note)))?${YET}`, `did (?:it|that|this|(?:the|my) (?:message|order|note)) (?:get|go|come|make it)(?: (?:through|there|over))*(?: to ${IT})?${YET}`, `${IT} (?:has|got) it right`,
  `(?:was|were|has|have|is) ${IT} (?:been )?told(?: (?:it|that|about it))?${YET}`, `(?:has|have|did|does) ${IT} (?:answer|answered|reply|replied|respond|responded|react|reacted|write|written|say|said|come|got|get)(?: (?:anything|something|back|to (?:me|it|that)|about it))*${YET}`,
  `(?:(?:is|was) there |do we have |(?:(?:did|have) you )?(?:get|got|hear|heard) )?(?:(?:(?:any|an|a|no) (?:answer|reply|response|word|news|reaction)|anything|something|nothing|back)${YET} )?from ${IT}${YET}`, `what (?:did|does|has|is) ${IT} (?:say|said|saying|answer|answered|reply|replied|write|written)(?: (?:to (?:me|it|that)|about it))?${YET}`,
  `${NÓ} (?:đã |có )?(?:nhận|nhận được|biết|nghe|nghe được|hiểu|thấy|đọc)(?: (?:tin|được|nó|tin nhắn|cái đó|chuyện đó))* ${CHƯA}`, `(?:${NÓ} (?:đã |có )?(?:nhắn|viết|nói|báo)|(?:${NÓ} )?(?:đã |có )?(?:trả lời|phản hồi))(?: (?:gì|lại|được|cho anh|anh))* ${CHƯA}`, `${NÓ} (?:vẫn )?(?:chưa|không) (?:nhận|nhận được|trả lời|phản hồi|nghe)(?: (?:gì|lại|được))* (?:hả|à|sao)`, `${NÓ} (?:trả lời|viết|nói|nhắn)(?: lại)? (?:gì|sao|thế nào)`,
].join('|'))
/** Of these, what it says by itself, whether or not it was told anything. */
const WROTE_IT = whole([
  `what (?:did|does|has|is) ${IT} (?:say|said|saying|write|written)(?: (?:to (?:me|it|that)|about it))?${YET}`, `(?:has|have|did|does) ${IT} (?:write|written|say|said)(?: (?:anything|something|back|to (?:me|it|that)|about it))*${YET}`,
  `(?:(?:is|was) there |do we have |(?:(?:did|have) you )?(?:get|got|hear|heard) )?(?:(?:any|a|no) (?:word|news)|anything|something|nothing)${YET} from ${IT}${YET}`, `${NÓ} (?:viết|nói|nhắn)(?: lại)? (?:gì|sao|thế nào)`,
].join('|'))
/** They ask whether it was told, and the last of it is what. */
const TOLD_IT = new RegExp(`^(?:(?:did|have) you (?:tell|told|ask|asked|message|messaged|write|written)(?: to)? ${IT}(?: (?:not )?(?:to|that) (?<en>.+?))?${YET}|(?:em |đã |em đã )?(?:bảo|nhắn|nói|báo|kêu|dặn)(?: cho| với)? ${NÓ}(?: (?:là )?(?<vi>.+?))? ${CHƯA})$`, 'u')
/** They ask whether it did something, the last of it being what. */
const DID_IT = new RegExp(`^(?:(?:did|has|have|is|are|was|were) ${IT} (?:all )?(?<en>.+?)${YET}|${NÓ} (?:đã |có )?(?<vi>.+?) ${CHƯA}|${NÓ} (?:vẫn )?(?:chưa|không) (?<no>.+?) (?:hả|à|sao)|(?<done>(?:${IT} |all )?(?:done|finished|ready) yet|(?:làm )?(?:xong|sẵn sàng) ${CHƯA}))$`, 'u')
/** Done or being done, whatever it was. */
const DONE = whole('do it|done it|done|finished|finish|ready|complete|completed|work|worked|working|running|going|busy|at work|on it|at it|manage|managed|xong|xong việc|làm|làm xong|làm được|làm theo|hoàn thành|sẵn sàng')
const HALT = '(?:stop|stopped|wait|waited|waiting|pause|paused|hold|dừng|dừng lại|ngưng|ngưng lại|nghỉ|chờ|đợi)', HALTS = whole(HALT), TO_HALT = has(HALT)
/** Words that change nothing of what is asked. */
const REALLY = / (?:really|actually|even|ever|finally|just|still|thật|thiệt|hẳn|thật sự)(?= )/gu

const near = (a: string, b: string): boolean => { const least = Math.min(a.length, b.length), same = least >= 5 ? least - 1 : least; return a === b || (least >= 3 && Math.abs(a.length - b.length) <= 4 && a.slice(0, same) === b.slice(0, same)) }
/** [what] says something, and each word of it that does is in [words]. */
const isOf = (what: string, words: string): boolean => { const known = content(words), said = content(what); return said.length > 0 && said.every((word) => known.some((one) => near(word, one))) }

const unshort = (heard: string): string => ` ${plain(clean(heard)).replace(/(?<=^| )(did|has|have|is|are|was|were|does)n t(?= )/g, '$1')} `.replace(REALLY, '')
/** Without what only stands around the question, and with one "it" for whatever was called that. */
const bareAsk = (said: string, it: string): string => said.trim().replace(/(?:^|(?<= ))(?:the|my|our|con|thằng|đứa|bên|cái) (?=(?:it|nó)(?: |$))/gu, '').replace(/(?<=(?:^| )(?:it|nó)) (?:agent|one|guy|session|bot)(?= |$)/gu, '').replace(/(?:it|nó)(?: (?:and|và|với) (?:it|nó))+/gu, it)
  .replace(/^(?:(?:and|so|ok|okay|hey|chief|well|but|then|vậy|thế|à|ờ|rồi|chief ơi|em ơi) )+/u, '').replace(/(?: (?:em|vậy|thế|nhỉ|ạ|chief|please|do you know))+$/u, '')

/** "Is it ready?", "xong chưa?": whether something is done, and nothing says what. 'many': "are they done?". */
export function asksReady(heard: string): 'one' | 'many' | undefined {
  const one = bareAsk(unshort(heard), 'it').replace(/^(is|was|has|did) (?:this|that)(?: one| thing)?(?= )/u, '$1 it').replace(/^(?:cái|việc|vụ|chuyện) (?:đó|này|kia|ấy)(?= )/u, 'nó'), did = DID_IT.exec(one)?.groups
  if (!did || !DONE.test(did.en ?? did.vi ?? did.no ?? 'done')) return undefined
  return /(?:^| )(?:they|them|all|tụi nó|bọn nó)(?= |$)/u.test(one) ? 'many' : 'one'
}

/** What stands around a name and changes nothing of it: "Docs, I think", "no, wait, Docs", "Docs đúng không". */
const AROUND = /(?<=^| )(?:i (?:think|guess|mean|meant|said)|let me (?:see|think)|give me|it s|it is|that s|give it to|of course|definitely|surely|maybe|perhaps|probably|right|well|hmm+|um+|uh+|oh|ok|okay|yes|yeah|sorry|wait|actually|just|only|please|chắc(?: là)?|hình như|có lẽ|(?:anh|chị|tôi|mình) (?:nghĩ|nói)(?: là)?|ý (?:anh|chị|tôi|mình)(?: là)?|của (?:anh|chị|tôi|mình)|(?:đúng|phải) không|hả|à|ạ|ừ|ờ|dạ|nhé|nha|thôi$|em|chief)(?= |$)/gu
/** A no to the one they name, wherever it stands: "Docs, no", "anyone but Docs". */
const NOT_THAT = /(?<=^| )(?:no|nope|nah|not|never|(?:do|is|was)n? t|but|except|without|skip|leave|không|đừng|trừ|khỏi|chưa|bỏ|thôi|đâu phải)(?= |$)/u
/** And to what went before it, where a pause parts them: "No, Docs". "No Docs" is to that one. */
const NO_FIRST = /^\s*(?:(?:no|nope|nah|không|thôi)\s*[,.!–-]+\s*)+/iu
const aroundOff = (heard: string): string => plain(heard.replace(NO_FIRST, '')).replace(AROUND, ' ').replace(/ +/g, ' ').trim()
const WANTS_NEWS = /^(?:i|we) (?:(?:want|need|d like|would like|wanna) (?:to )?(?:know|hear|see)|wonder)(?= |$)|(?:^| )(?:status|news|latest|update|tình hình|cập nhật|muốn biết|(?:ra )?sao(?: rồi)?|thế nào(?: rồi)?)(?= |$)/u
const AND_THAT = /^(?:thế |vậy )?(?:and|but|so|then|or|còn)(?= )/u
/** What may stand around a name that is plainly said: "Yes, Docs", "it's the docs one", "Docs, please". Nothing that doubts, turns down or adds. */
const SAYS_IT = /(?<=^| )(?:yes|yeah|yep|ok|okay|oh|ah|uh+|um+|hmm+|well|please|just|only|it s|it is|that s|i (?:mean|meant|said)|give it to|tell|to|for|of course|definitely|surely|thanks|thank you|then$|ừ|ờ|dạ|à|ạ|nhé|nha|đi|là|chỉ|cho|bảo|(?:ý|của) (?:anh|chị|tôi|mình)|em|chief|thôi$)(?= |$)/gu
const isName = (agents: ChiefAgent[], one: string): boolean => (!byPlace(one) && onlyNames(agents, agents.map(({ id }) => id), one) && whichOf(agents, agents.map(({ id }) => id), one) !== undefined) || mentioned(agents, one).some(({ heard: name, score }) => score >= NAMED && one.replace(name, '').replace(/(?<=^| )(?:the|one|agent|con|cái)(?= |$)/gu, '').trim() === '')
/** They plainly say which agent they mean, and nothing else: its name, "the docs one", "Docs and Site", or "both" and "the first" of [among], those
 *  they were asked about. "Docs can't" and "Docs is fine" sent the order to it, ten times of ten (2026-12-30). */
export function saysWhom(agents: ChiefAgent[], heard: string, among: string[] = [], isAskedWho = false): boolean {
  const said = plain(heard.replace(LET_ME, ' ')).replace(SAYS_IT, ' ').replace(/ +/g, ' ').trim()
  const each = said.split(/ (?:and|và|với) /u), isNone = (one: string): boolean => TURNS_DOWN.test(one) || (MAY_TURN_DOWN.test(one) && !agents.some(({ id, name }) => (isAskedWho || among.includes(id)) && plain(name) === one)) || isNo(one) || drops(one) || letsItBe(one)
  // "For Archive." is that agent, whatever else the word may say.
  if (agents.some(({ name }) => FOR_NAME.exec(plain(heard))?.[1] === plain(name))) return true
  // "It's for the docs" says what the order is for.
  if (said === '' || isNone(said) || each.some(isNone) || each.some((one) => beginsOne(agents, one, among)) || FOR_THING.test(plain(heard))) return false
  return (whichOf(agents, among, said) !== undefined && (byPlace(said) || onlyNames(agents, among, said))) || each.every((one) => isName(agents, one))
}
/** One word that a longer name begins with: "Ignore." may be of the agent "Ignore list", and is what to do as well. "The ignore one" is that agent, and so is
 *  "Shop." to "Shop redesign or Docs?". */
const beginsOne = (agents: ChiefAgent[], said: string, among: string[]): boolean => {
  const [word, ...more] = new Set(said.split(' '))
  return more.length === 0 && agents.some(({ name }) => plain(name).startsWith(`${word} `)) && !agents.some(({ id, name }) => among.includes(id) && plain(name).startsWith(`${word} `)) && !agents.some(({ name }) => plain(name) === word)
}
/** Whether [heard], to Chief's [question] about an order, leaves open whom that is for. [among]: `whomAsked`. A name is no answer to that where the
 *  question named nobody and did not ask who: "Where should it go?" "To the shop." sent the order to Shop. */
export const leavesWhom = (agents: ChiefAgent[], among: string[], question: string, heard: string): boolean => (among.length === 0 && !WHO.test(plain(question))) || !saysWhom(agents, heard, among, WHO.test(plain(question)))
/** They think aloud: "Let me see, Docs." "Let me see the docs" asks for something. */
const LET_ME = /\blet me (?:see|think)\s*[,.;:…–-]/giu
const FOR_NAME = /^(?:(?:yes|yeah|no|it s|that s|ok|okay|à|ừ) )*(?:for|cho) (.+?)(?: (?:please|thanks|nhé|đi|ạ))*$/u
const FOR_THING = /(?:^| )for the (?!.*(?:^| )(?:one|agent)(?= |$))/u
/** These by themselves are no name, though an agent is called "Cancel button", or "Skip": "the skip one" is. */
const TURNS_DOWN = new RegExp(`^(?:${[
  'cancel later never nevermind skip sorry stop wait nothing none neither nobody nope nah no not undo leave drop pause hold quit abort forget delete remove clear reset close exit end kill enough back done over off out away',
  'yes sure maybe perhaps right wrong true false good great fine nice bad same different other else another again more less next new old now today tonight tomorrow soon here there that this what why how when',
  'hello hi hey bye help mute quiet silence louder continue go start keep save change check look listen think repeat thôi bỏ không khoan dừng huỷ hủy đúng sai được tốt lại nữa khác',
].join(' ').split(' ').join('|')}|not now|go on|go back|để sau)$`, 'u')
/** These may do so too, but where the question has just named an agent that is called that, or asked which one it is for. */
const MAY_TURN_DOWN = /^(?:ignore|dismiss|discard|revert|archive|reject|refuse|decline|deny|disregard|scrap|block|hide|exclude|omit|withdraw|retract|halt|cease|void|trash|dump|cut|erase|wipe|silent)$/u
const PLEASE = '(?:(?:please|chief|ok|okay|so|and|then|now|well|can you|could you|will you|would you) )*'
/** Whom an order is for: "Tell the docs one to wait." "I want one of them to wait." "One of them should wait." */
const TELL = new RegExp(`^${PLEASE}(?:(?:tell|ask|have|get|let|make|remind|order|message|send|give|i (?:want|need|d like|would like)|bảo|nhắn|nói với|kêu|nhờ|dặn|yêu cầu) )(.+)$`, 'u')
const SHOULD_DO = new RegExp(`^${PLEASE}(.+?) (?:should|must|has to|have to|needs to|need to|phải|nên) `, 'u')
/** "Tell one of them to update the docs" is for nobody that it names. */
const ANY_ONE = new RegExp(`^${PLEASE}(?:just |only )?(?:one|two|three|any|either|some|someone|somebody|anyone|anybody|another|whoever|them|they|an? agent|một|ai|con nào|đứa nào|chúng nó|tụi nó)(?= |$)`, 'u')
/** "Tell it to use the other one": the one that the talk is of. */
const OF_IT = /^(?:it|him|her|nó)(?= |$)/u
const addressOf = (order: string): string => {
  const said = plain(order.replace(/:/g, ' that ')), rest = TELL.exec(said)?.[1], who = rest === undefined ? SHOULD_DO.exec(said)?.[1] ?? said : rest
  if (ANY_ONE.test(who)) return ''
  // Without a "to" it is in the first words: "have the docs one stop".
  return rest === undefined ? who : /^(.+?) (?:to|that|this|about|if|whether|not|when|rằng|là)(?= |$)/u.exec(rest)?.[1] ?? rest.split(' ').slice(0, 3).join(' ')
}
/** "Get the docs updated", "Make the docs shorter": that is done to them. "Have the docs one stop" is for one. */
const OF_A_THING = new RegExp(`^${PLEASE}(?:have|get|let|make|i (?:want|need|d like|would like)) (?:the|my|our|this|that) (?!.*(?:^| )(?:one|agent|to)(?= |$))`, 'u')
const WHO = /(?:^| )(?:who|whom|whose|(?:which|what) (?:one|agent|session|project|of (?:them|those|these))|which (?:do|did|should)|which$|or another agent|hay agent khác|ai|(?:agent|con|đứa|thằng|bên|cái) nào)(?= |$)/u
/** "Which page?" is of a thing, and "the docs page" its answer. */
const OF_THING = /(?:^| )(?:which|what) (?!(?:one|ones|agent|session|project|of|do|did|should|is|are|was)(?= |$))\p{L}/u
/** "To Docs or to Site?" is of a place. */
const OF_PLACE = /^(?:to|on|in|into|onto|from|at|under|above) /u
/** Chief's [question] asks which agent an order of theirs is for: those that it names, none where it names nobody. An agent that [heard] names is an
 *  answer to that where the question names one too, or asks who, or where the order is for nobody yet: "Do you mean Docs?" "Docs can't." sent it the
 *  order. "What should it say?" "That the shop is open." is none. Undefined: it asks something else. */
export function whomAsked(agents: ChiefAgent[], said: string, question: string, heard: string): string[] | undefined {
  const among = namedIn(agents, question).map(({ id }) => id), asks = plain(question), to = OF_A_THING.test(plain(said)) && order(said, agents) === undefined ? '' : addressOf(said), isIt = OF_IT.test(to), isNamed = !isIt && names(agents, to)
  if ((isIt || isNamed) && OF_PLACE.test(asks)) return undefined
  // "Should I ask Site and Docs to publish it?" is of all that the order is for, till they say something of one of them.
  const theirs = new Set(mentioned(agents, to).filter((one) => one.score >= NAMED).map(({ agent }) => agent.id))
  if (among.length > 1 && !WHO.test(asks) && !/ (?:or|hay|hoặc) /u.test(asks) && among.every((id) => theirs.has(id)) && !names(agents, heard)) return undefined
  if (among.length > 1) return among
  if (isNamed || (isIt && OF_THING.test(asks))) return undefined
  if (WHO.test(asks)) return names(agents, heard) || !isIt ? among : undefined
  return names(agents, heard) && (among.length > 0 || !isIt) ? among : undefined
}
/** Asked back about an order, they ask something of their own. It is a question, or what they want to
 *  hear of an agent: "The blue one?" and "the news" are answers, "How is Docs?" and "the news on Docs" are not. Which agent: `saysWhom`. */
export function asksOwn(agents: ChiefAgent[], heard: string): boolean {
  return asksNews(agents, heard) || (NOT_THAT.test(aroundOff(heard)) && names(agents, aroundOff(heard)))
}
const names = (agents: ChiefAgent[], said: string): boolean => mentioned(agents, said).some((one) => one.score >= NAMED)
/** The same, where a no to an agent is none: that says something of whom they mean. */
export function asksNews(agents: ChiefAgent[], heard: string): boolean {
  const said = aroundOff(heard), isAnd = AND_THAT.test(said) && (/\?\s*$/.test(heard) || /^(?:thế |vậy )?còn /u.test(said)), isTag = /,\s*(?:is|was) (?:it|that)\s*\?\s*$/iu.test(heard)
  if (isQuestion(said) || asksReady(heard)) return true
  return names(agents, said) && (isAnd || isTag || isForChief(said) || WANTS_NEWS.test(said))
}

/** The agents whose doing they ask about: whether they have it, answered it or did it. Those they name, or else those that the
 *  last of [sent] went to. Nothing: they ask something else, or of something else than what was sent. */
export const asksDone = (heard: string, agents: ChiefAgent[], sent: readonly SentTo[]): string[] | undefined => whetherDone(heard, agents, sent)?.whom
/** The same, and whether they ask if it was done, and not only if it has their word. */
export function whetherDone(heard: string, agents: ChiefAgent[], sent: readonly SentTo[]): { whom: string[]; isDid: boolean } | undefined {
  let said = unshort(heard)
  // Where a name stands nothing else could: what is around it has to be the question.
  const names = mentioned(agents, said).filter((one) => one.score >= NAMED), ids: string[] = []
  const isVi = tongueOf(said) === 'vi', it = isVi ? 'nó' : 'it'
  for (const { heard: name } of names) {
    const same = names.filter((one) => one.heard === name)
    if (same.length > 1) return undefined
    if (!said.includes(` ${name} `)) continue
    said = said.replace(` ${name} `, ` ${it} `)
    ids.push(same[0].agent.id)
  }
  const one = bareAsk(said, it)
  const last = sent.at(-1)
  // "It" beside a name is what was said to it.
  const whom = ids.length ? ids : last ? sent.filter(({ at }) => at === last.at).map(({ agent }) => agent) : []
  if (!whom.length) return undefined
  // What it wrote is no answer of an order that it never had: "what did Docs say?" "Docs wasn't told."
  if (HAS_IT.test(one)) return WROTE_IT.test(one) && whom.some((id) => !sent.some(({ agent }) => agent === id)) ? undefined : { whom, isDid: false }
  const told = TOLD_IT.exec(one)?.groups, did = told ? undefined : DID_IT.exec(one)?.groups
  if (!told && !did) return undefined
  const what = told ? told.en ?? told.vi ?? '' : did!.en ?? did!.vi ?? did!.no ?? 'done'
  if (told && !what) return { whom, isDid: false }
  // One that was never told anything has only that for an answer, and it is none to "is Site done".
  return whom.every((id) => {
    const its = sent.findLast(({ agent }) => agent === id)?.words
    return its === undefined ? told !== undefined || HALTS.test(what) : (!told && DONE.test(what)) || (HALTS.test(what) && TO_HALT.test(its)) || isOf(what, its)
  }) ? { whom, isDid: !told } : undefined
}

/** What is known of an agent that they ask about. */
export interface Since {
  /** As it is called. */
  who: string
  state: ChiefState
  /** What became of the last words to it. Left out: none were sent. */
  sent?: { ok: boolean; unknown?: true; held?: boolean; asks?: true; unwanted?: true }
  /** The last thing it wrote since. */
  wrote?: string
}

const WROTE = 110
const IS: Record<ChiefState, Record<Tongue, string>> = {
  working: { en: 'It is at work.', vi: 'Nó đang làm.' }, idle: { en: 'It is not at work.', vi: 'Nó đang nghỉ.' }, asking: { en: 'It asks you something now.', vi: 'Nó đang hỏi.' },
  failed: { en: 'It stopped on a failure.', vi: 'Nó dừng vì lỗi.' }, stopped: { en: 'It is closed.', vi: 'Nó đã đóng.' }, gone: { en: 'It is closed.', vi: 'Nó đã đóng.' },
}

/** Whether each has it, and what it wrote since: made from what is known, with nothing guessed. [isDid]: they ask whether it did it, and
 *  hear that first. "Did Cleaner stop?" got "Cleaner has it, and is at work." (2026-12-29). */
export function sinceSaid(all: readonly Since[], tongue: Tongue, isDid = false): string {
  const isVi = tongue === 'vi', join = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${isVi ? 'và' : 'and'} ${names.at(-1)}`)
  const same = new Map<string, Since[]>()
  for (const one of all) { const key = JSON.stringify([one.sent, one.state, one.wrote]); same.set(key, [...same.get(key) ?? [], one]) }
  return [...same.values()].map((some) => {
    const [{ sent, state, wrote }] = some, names = some.map(({ who }) => who), who = join(names), isOne = names.length === 1
    if (!sent) return isVi ? `Chưa nhắn gì cho ${who}. ${IS[state].vi}` : `${who} ${isOne ? 'wasn\'t' : 'weren\'t'} told. ${isOne ? IS[state].en : IS[state].en.replace(/^It is/, 'They are').replace(/^It asks/, 'They ask').replace(/^It/, 'They')}`
    if (!sent.ok || sent.held) return arrivedSaid({ who: names, how: sent.unwanted || sent.unknown ? 'unknown' : !sent.ok ? 'not' : sent.asks ? 'asks' : 'held' }, tongue)
    const first = sentences(sayable(wrote ?? '', 400))[0] ?? '', short = first.length <= WROTE ? first : `${first.slice(0, WROTE - 1).replace(/\s+\S*$/, '')}…`
    const has = isVi ? `${who} nhận rồi` : `${who} ${isOne ? 'has' : 'have'} it`
    if (short) return `${has}, ${isVi ? 'và viết' : 'and wrote'}: ${/[.!?…]$/.test(short) ? short : `${short}.`}`
    if (state === 'asking') return isVi ? `${has}, và đang hỏi lại.` : `${has}, and ${isOne ? 'asks' : 'ask'} you something now.`
    if (isDid) {
      const isAtIt = state === 'working', your = isVi ? '' : `${who} ${isOne ? 'has' : 'have'} your word`
      return isVi ? `${isAtIt ? '' : 'Chưa thấy. '}${has}, ${isAtIt ? 'vẫn đang làm' : 'chưa viết gì thêm'}.` : isAtIt ? `${your}, and ${isOne ? 'is' : 'are'} still at work.` : `Not that I know. ${your}, and ${isOne ? 'hasn\'t' : 'haven\'t'} written since.`
    }
    if (state === 'working') return isVi ? `${has}, đang làm.` : `${has}, and ${isOne ? 'is' : 'are'} at work.`
    return isVi ? `${has}, chưa viết gì thêm.` : `${has}, and ${isOne ? 'hasn\'t' : 'haven\'t'} written since.`
  }).join(' ')
}
