/**
 * What Chief may say aloud, and in which language. Whether an agent took the person's words is said here, from what the
 * delivery answered; a sentence of the model's that says so is taken out (it once said "I'm sending PM the go-ahead" with
 * no tool to send with).
 */
import type { ChiefState, Decision, Over } from '../types.js'
import { FEELINGS } from './feeling.js'
import { blockedSaid } from '../blocked.js'
import { AWAY, SHORT } from '../standby.js'
import { buildersWords, content, plain, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { MASK } from '../listen/redact.js'
import { DOES_VI } from './words.js'
import { withoutOffers } from './offerMark.js'

/** What came of words for one agent, with the name the person knows it by. */
export interface Told { who: string; ok: boolean; held?: boolean; asks?: true; unknown?: true; reason?: string; resting?: true; over?: Over; /** They answered a question of its. */ decision?: string }

/** The capital a sentence begins with, where it goes on inside another. "I" keeps its own. */
export const INSIDE = /^(?!I(?:['’\s]|$))\p{Lu}(?=\p{Ll}|\s)/u
/** 16 s is the longest clip the Pro has room for: 14 of them at 15 letters a second, as check.ts counts what is spoken. */
export const MOST_LETTERS = 14 * 15

export const sentences = (text: string): string[] => text.match(/[^.!?…]+(?:[.!?…]+(?=\s|$)|[.!?…]+(?=\S)[^.!?…]*)*[.!?…]*/gu)?.map((one) => one.trim()).filter(Boolean) ?? []

/** What another Chief in the room takes for the answer of its own person, right after a question of its own. Two Pros in one office, 2026-12-29. */
const ANSWERS = 'yes|yep|yeah|no|nope|okay|ok|sure|all right|alright|exactly|correct|absolutely|definitely|indeed|agreed|go ahead|mhm|not yet|not now|later'
  + '|có|không|ừ|ừm|ờ|được|dạ|vâng|rồi|oke|đúng|chuẩn|chính xác|chưa|xong|đồng ý|để sau|không (?:cần|sao|phải)'
const IN_FRONT = new RegExp(`(^|[.!?…]\\s+)((?:\\[\\w+\\]\\s*)?)(?:(?:${ANSWERS})(?:,? (?:then|chief|rồi|vậy|thế|đâu|nhé|nha|ạ))*(?:\\s*[,;:–—]\\s*|[.!…]+\\s+))+(?!(?:(?:then|chief|rồi|vậy|thế|đâu|nhé|nha|ạ)[\\s,.!…]*)+$)(?![\\s\\d])(\\p{L})`, 'giu')
/** [said] with none of these in front of a sentence of it: "No, that one still waits.", "Not yet. It waits for you." Nothing is lost by it, and no other
 *  Chief sends it as an answer. What is nothing but such a word stays: there is a sentence to be found for that (standby.ts). */
export const withoutAnswer = (said: string): string => said.replace(IN_FRONT, (_, before: string, mark: string, first: string) => before + mark + first.toUpperCase())
/** It is nothing but such words. */
export const isAnswerAlone = (said: string): boolean => /\p{L}/u.test(said) && withoutAnswer(`${said.replace(/[\s.!…]+$/u, '')}. a`) === 'A'

/** What only a computer calls a thing: groups of letters and digits held together (pump-7b2d, SN-2024-0012, e2:e0:00:0c), a
 *  long number, a hash. A model or a version (claude-opus-5-6, UTF-8) is not one. */
const ID = /\b(?:(?:[\p{L}\p{N}]+[-_:])+(?:[\p{L}\p{N}]*\d[\p{L}\p{N}]*\p{L}[\p{L}\p{N}]*|\p{L}[\p{L}\p{N}]*\d[\p{L}\p{N}]{2,}|\d{3,})(?:[-_:][\p{L}\p{N}]+)*|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}|\d{7,})\b/giu
const nameless = (id: string): string => { const kind = /^\p{L}{3,}(?=[-_:])/u.exec(id)?.[0]; return kind ? `one ${kind}` : '' }

/** Without the sentences that would be heard with a hole: where a hidden value or an id with no kind to name it stood. */
export function withoutHoles(text: string): string {
  return sentences(text).filter((one) => !one.includes(MASK) && !(one.match(ID) ?? []).some((id) => !nameless(id))).join(' ')
}

/** [text] as it can be said: no marks, no links, no ids, whole sentences, no longer than a clip. */
export function sayable(text: string, most = MOST_LETTERS): string {
  const bare = text
    .replace(/```[^]*?(?:```|$)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/[*_`#>|~]+/g, '')
    .replace(/\s*\((?:d\d+|#\d+)\)|\bd\d+\b[:,]?\s?/g, ' ')
    .replace(ID, nameless)
    .replace(/\s+/g, ' ').replace(/ (?=[.,!?;:](?:\s|$))/g, '').trim()
  if (bare.length <= most) return bare
  // What they are asked comes last, and is what they answer: the rest is cut before it.
  const all = sentences(bare)
  const asks = all.at(-1)!.endsWith('?') && all.length > 1 && all.at(-1)!.length <= most * 0.7 ? all.pop()! : ''
  let kept = ''
  for (const one of all) {
    if (kept.length + one.length + 1 + (asks ? asks.length + 1 : 0) > most) break
    kept = kept ? `${kept} ${one}` : one
  }
  if (asks) return kept ? `${kept} ${asks}` : asks
  return kept || `${bare.slice(0, most - 1).replace(/\s+\S*$/, '')}…`
}

/** Now and then it writes the marks with other brackets, "[say][calm] …": they heard "I couldn't make that out" for a good answer (2026-12-30). */
const inMarks = (text: string): string => text.replace(/[[({]\s*(\/?)\s*say\s*[\])}]/giu, '<$1say>')
const SAY = /<\s*say\s*>([^]*?)(?:<\s*\/\s*say\s*>|$)/giu
const TAG = /<\s*\/?\s*say\s*\/?\s*>/giu
/** Its thinking may name the marks themselves. */
const NAMES_MARKS = /(?:between|inside|in|within|giữa) <\s*say\s*>[^<]{0,12}<\s*\/\s*say\s*>/giu
/** A sentence that tells what to do, or what they may have meant: the model talks to itself. */
const TO_ITSELF = /^(?:(?:ok(?:ay)?|so|hmm|well|wait|now)[,.]? )?(?:(?:i|we) (?:need|have|want|ought) to (?:ask|clarify|check|call|find|look|respond|answer|confirm|say|decide|determine|use)|(?:i|we) (?:should|must|could|can|will|['’]ll) (?:ask|clarify|call|respond|answer|use|probably|just|not)|let me (?:ask|check|look|think|see|clarify|call|search|find|confirm|try)|the (?:user|person|human)\b)|\bthe (?:user|person) (?:is|said|says|asked|asks|wants?|means?|might|may|could|seems)\b|\b(?:could|might|may) (?:just )?mean\b|\bclarifying question\b|\b(?:call|calling|use|using) (?:the )?(?:tool|decide|tell|search|read_agent|later|remember)\b|người dùng|(?:mình|tôi|em) (?:cần|phải|nên) (?:hỏi|kiểm tra|xem|gọi|trả lời)|^để (?:tôi|mình|em) (?:hỏi|kiểm tra|xem|tìm|nghĩ)/iu
/** That it was said to somebody else is told by saying nothing. It told that to the room itself (the owner's Pro, 2026-12-29). */
const NOT_ITS = /^(?:(?:okay|ok|so|oh|sorry)[,.]? )?(?:(?:it (?:sounds|seems) like )?(?:that|this|it)(?: one)?(?:['’]s| is| was| seems| sounds)(?: (?:probably|likely|just|like|meant|said|something))* (?:(?:for|to) (?:(?:someone|somebody) else|another person)(?! to )|not (?:meant |said )?(?:for|to) me)\b|(?:câu|cái|lời|chuyện) (?:đó|này|ấy|kia) (?:là |chắc |có lẽ )*(?:(?:nói |dành |để )?(?:cho|với) (?:người|ai) khác|không phải (?:nói |dành |để )?(?:cho|với) (?:mình|em|tôi))(?![\p{L}]))[^?]*$/iu
/** It has no marks, and begins with a feeling: then all of it is the answer. Its thinking never begins so (Qwen, 2026-12-29). */
const isFelt = (text: string): boolean => { const first = /^\s*\[([^\][\n]{2,20})\]/.exec(text)?.[1].trim().toLowerCase(); return first !== undefined && (FEELINGS as readonly string[]).includes(first) && !/<\s*\/?\s*say/iu.test(text) }
/** It can be said by itself: a word or two only when they end as a sentence does, or mean something ("Yes", "Docs"). */
const isSentence = (words: string): boolean => /\p{L}/u.test(words) && (/[.!?…]["'”)]*$/.test(words) || words.split(/\s+/).length >= 3 || !/^(?:and|or|then|so|but|the|a|an|to|of|in|on|with|if|as|is|it|và|hay|hoặc|rồi|thì|là|để)$/iu.test(words))
/**
 * What of the model's words is meant to be heard: only what stands between <say> and </say>. Undefined when it marked nothing.
 * [aside]: all the rest, its own thinking, for whoever watches. It once read twelve seconds of that aloud (2026-12-29).
 */
export function aloud(wrote: string): { said?: string; aside: string } {
  const text = inMarks(withoutOffers(wrote))
  if (isFelt(text)) return aloud(`<say>${text}</say>`)
  // Its thinking may name the marks themselves ("between <say> and </say>"): what stands between those is no sentence.
  const marked = [...text.replace(NAMES_MARKS, ' ').matchAll(SAY)].map(([, words]) => words.replace(TAG, ' ').trim()).filter((words) => words === '' || isSentence(words))
  const all = sentences(marked.join(' '))
  const itself = all.filter((one) => [TO_ITSELF, NOT_ITS].some((what) => what.test(one.replace(/^\[[^\]]*\]\s*/, ''))) && !one.endsWith('?'))
  // Where all that was marked is what it said to itself, it marked nothing: an empty mark, or that it was for somebody else, says that it means
  // to be silent.
  const said = itself.length ? all.filter((one) => !itself.includes(one)).join(' ') : marked.join(' ').trim()
  return { ...(marked.length > 0 && (said !== '' || itself.every((one) => NOT_ITS.test(one.replace(/^\[[^\]]*\]\s*/, '')))) && { said }), aside: [text.replace(SAY, '\n').replace(TAG, ' ').trim(), ...itself].filter(Boolean).join('\n').replace(/\n{3,}/g, '\n\n') }
}

const HEAR_IT = 'Do you want to hear it?'
/** What is said of a decision that no look had words for: only that it waits. */
export const waitsOnlySaid = (who: string): string => `${who} waits for a decision only you can make. ${HEAR_IT}`
/** Nor can its agent's own be said: a path, a link. */
export const hardToSay = (who: string, tongue: Tongue): string => (tongue === 'vi' ? `Cái này khó đọc thành lời. ${who} có đủ ở đó.` : `That one is hard to say aloud. ${who} has all of it.`)
/** They were not told what it is about: no word of theirs answers it yet. "No." to that sentence was "No, wait with it" for the agent, and
 *  "yes" was its yes (the end-to-end walk, 2026-12-29). */
export const isUntold = (d: Pick<Decision, 'spoken'>): boolean => d.spoken.endsWith(HEAR_IT)

/** Some forty tokens, half a second of its writing. */
const ASIDE_LETTERS = 160
/** No answer is as long as that. */
const SAID_LETTERS = 500
/** What it has written so far is what it thinks, and not what they hear: `before` any of that, or `after` it. */
export function strays(wrote: string): 'before' | 'after' | undefined {
  const text = inMarks(withoutOffers(wrote))
  if (isFelt(text)) return undefined
  const its = text.replace(NAMES_MARKS, ' '), around = its.replace(SAY, (all) => (all.length > SAID_LETTERS ? all : ' ')).trim()
  return around.length <= ASIDE_LETTERS ? undefined : /<\s*say\s*>[^]*?<\s*\/\s*say\s*>/iu.test(its) ? 'after' : 'before'
}

/** The sentences that stand whole between the marks while it is still writing: the last one may go on until the mark is closed. */
export function wholeSoFar(wrote: string): string[] {
  const text = inMarks(withoutOffers(wrote))
  // With no marks it ends where the answer does.
  if (isFelt(text)) return sentences(sayable(text, 1_000)).slice(0, -1)
  const at = text.search(/<\s*say\s*>/iu)
  if (at < 0) return []
  // The last of them: its thinking may have named the marks before that.
  const isClosed = text.search(/<\s*\/\s*say\s*>(?![^]*<\s*say\s*>)/iu) >= 0
  const all = sentences(sayable(aloud(text.replace(/<[^<>]*$/, '')).said ?? '', 1_000))
  return isClosed ? all : all.slice(0, -1)
}

/** What they listen to: a sentence, two at most, and about so many letters together. More only when they ask for more. */
export const FEW = { sentences: 2, letters: 110 }
export const MORE = { sentences: 4, letters: MOST_LETTERS }
/** What of [text] is said after [said]: its first sentence, others while there is room, and always the question it ends in. */
export function few(text: string, most: typeof FEW, said = ''): string {
  const before = sentences(said), all = sentences(text).filter((one) => !before.includes(one))
  const asks = all.at(-1)?.endsWith('?') ? all.pop()! : ''
  let count = before.length + (asks ? 1 : 0), letters = said.length + asks.length
  const kept: string[] = []
  for (const one of all) {
    if ((before.length || kept.length) && (count >= most.sentences || letters + one.length + 1 > most.letters)) break
    kept.push(one)
    count++
    letters += one.length + 1
  }
  return [...kept, asks].filter(Boolean).join(' ')
}

const TELLS = '(?:sen[dt]|told|tell|pass(?:ed)?|let|relay(?:ed)?|forward(?:ed)?|notif(?:y|ied)|inform(?:ed)?|deliver(?:ed)?|messaged?|instruct(?:ed)?|record(?:ed)?|answer(?:ed)?|repl(?:y|ied)|asked|g[ai]ven?|approved?|put)'
const TELLING = '(?:sending|telling|passing|letting|relaying|forwarding|notifying|informing|delivering|messaging|instructing|recording|answering|replying|asking|giving|approving)'
const DONE = '(?:sent|told|passed (?:on|along)|delivered|relayed|forwarded|notified|informed|on (?:its|the|their) way|recorded|noted|taken care of|handled|approved|confirmed)'
const WORD = '(?:message|answer|order|decision|word|call|go-ahead|request|instruction|reply|yes|okay|green light|all[- ]clear)s?'
const LEAD = '^(?:(?:ok(?:ay)?|oke|sure|got it|right|alright|great|perfect|yes|yep|fine|understood|will do|dạ|vâng|rồi|được|được rồi|có)[,.!; –-]+)*'
const ME = '(?:(?:em|tôi|mình|chief|tớ) )?'
const GUI = '(?:gửi|báo|nhắn|chuyển|truyền|thông báo|nói với|bảo|trả lời|nói lại)'
/** Said to the person themselves: "em đã nói với anh". */
const NOT_YOU_VI = '(?! (?:lại )?(?:cho |với )?(?:anh|chị|bạn)(?= |$|[,.!]))'
const claim = (pattern: string): RegExp => new RegExp(LEAD + pattern, 'iu')
/** "I'm sending it", "I'll tell Site", "On it": no model ever sends, so this is never so. "I told you" is not one of them. */
const WILL = [
  claim(`(?:i|we)(?:['’]m|['’]re| am| are) (?:just |now |also |already )*${TELLING}\\b(?! (?:you|me|because)\\b)`),
  claim(`(?:i|we)(?:['’]ll| will| can| am going to|['’]m going to) (?:just |now |also |go ahead and )*(?:${TELLS}|do|make|start|stop|open|close|publish|deploy|merge|delete|cancel|pause|run|fix|have)\\b(?! (?:you|me)\\b)`),
  claim(`${TELLING} (?:it|that|this|them|your|the)\\b(?! (?:is|was|would|could|means|needs)\\b)`),
  // "Letting Shop know now", "Telling Docs to start", and no "Letting guests know early is a good idea".
  claim(`(?:telling|asking|letting|notifying|informing|messaging|instructing|pinging) (?!(?:you|me|us) )[^,;:]{2,40}? (?:know|to)\\b(?!.*(?:^| )(?:is|was|would|could|means|needs|takes|costs|helps|makes)(?= |$))`),
  claim('(?:will do|on it|consider it done)\\b'), claim('(?:i|we)(?:[\'’]ll| will) (?:just |now )*get (?:\\p{L}+|both of them|all of them) (?:going|started|moving|on it|to it|to (?!know|see|hear))'),
  // The same after a clause: "Cleaner is deleting them, so I'll tell it to stop."
  new RegExp(`(?:[,;:] |\\b(?:so|and|then|now) )(?:i|we)(?:['’]ll| will| am going to|['’]m going to) (?:just |now |also |go ahead and )*${TELLS}\\b(?! (?:you|me)\\b)`, 'iu'),
  new RegExp(`(?:, |(?:^|[^\\p{L}])(?:nên|và|rồi) )(?:em|tôi|mình) (?:sẽ|đang) ${GUI}`, 'iu'),
  claim(`${ME}(?:đang|sẽ) ${GUI}`), claim(`để (?:em|tôi|mình|chief|tớ) ${GUI}`),
  new RegExp(`(?:^|[,;] |(?:^|[^\\p{L}])(?:nên|và|rồi|dạ|vâng) )(?:em|tôi|mình|tớ|chief) (?:${GUI}|kêu|dặn)(?: (?!không |chưa )[^ ,;]+){0,5} (?:ngay|luôn|liền|đây)(?![\\p{L}])`, 'iu'),
]
/** "Sent.", "I told Site", "Site has your answer": so only when code says it, or when they ask about what was sent before. */
const DID = [
  claim(`(?:i|we)(?:['’]ve| have)? (?:just |now |already |also |gone ahead and )*${TELLS}\\b(?! (?:you|me)\\b)`),
  claim(`${DONE}\\b(?! (?:you|me)\\b)`), claim('(?:all )?done(?: and dusted)?[.! ]*$'), claim('consider (?:it|that|this|them|\\p{L}+) (?:told|sent|passed on|informed)(?![\\p{L}])'), claim(`(?:they|both|it)(?:['’]ve|['’]s| have| has) (?:both |all |now |already )*been given (?:the|your|a) (?:${WORD}|all[- ]clear|green light)`), claim(`done, (?:they|it|he|she|\\p{L}+) (?:is with|(?:has|have|got) (?:it|that|this|them(?: now)?$|your|(?:the|a) (?:${WORD}|all[- ]clear|green light))) ?`), claim('xong,? (?:bên đó|nó|\\p{L}+) (?:đã )?nhận'),
  // "They've been told", and no "They've told the client", which an agent did.
  claim(`(?:it|that|this|they|both|(?:your|the|my) ${WORD})(?!(?:['’]ve| have| has)(?: now| just| already| all)* ${DONE})(?:['’]s|['’]re|['’]ve| is| are| has| have)(?: now| just| been| being| already| all)* ${DONE}\\b(?! (?:you|me)\\b)`),
  claim(`(?:your|the) ${WORD} (?:went|goes|is going|has gone|got) (?:out |over |through )?to\\b`),
  claim(`${WORD}(?:['’]s| has| have) been (?:passed (?:on|along)|relayed|forwarded)\\b`),
  /^\p{Lu}[\p{L}\p{N} '’-]{0,40}? (?:(?:now|already|just) )?(?:has|have|got|knows?)(?: (?:now|already|just))? (?:(?:been (?:told|notified|informed|given)|received (?:it|your|the))\b|(?:your|the) (?:message|answer|order|decision|word|call|go-ahead|request|instruction|reply)\b)/u,
  claim(`(?:just|already) (?:sent|told|passed|let|relayed|forwarded|notified|informed|messaged|asked|gave|pinged)\\b(?! (?:you|me)\\b)`), claim('going (?:out |over |straight )*to (?:them|\\p{L}+) (?:right )?now(?![\\p{L}])'),
  claim(`(?:they|both|everyone|everybody|(?:the )?\\p{L}+)(?:['’]ve|['’]s| have| has| is| are)? (?:now |already |all )?(?:(?:got|has|have) (?:your|the) (?:${WORD})(?=[.!,;]|$| now)|(?:been|both been|all been) (?:told|notified|informed)|in the loop(?=[.!,;]|$| now))`),
  claim(`(?:lời|lời nhắn|tin nhắn)(?: của)?(?: anh| chị)? (?:đã |vừa )?(?:tới|đến|qua|sang) `), claim('(?:bên )?\\p{L}+ (?:đã |vừa )?(?:được bật|có|nhận) đèn xanh'), claim(`(?:các bạn ấy|các bên|cả nhóm|cả hai|mọi người|bên đó|họ|tụi nó) (?:đã |vừa |đều )*được ${GUI}`),
  claim(`${ME}(?:đã|vừa|mới|vừa mới) ${GUI}${NOT_YOU_VI}`), claim(`${GUI}(?: (?:lời|tin|lại|đi|qua|giúp|cho|với|họ|bên đó|bên ấy))* (?:rồi|xong)`), claim('(?:đã )?xong(?: rồi)?[.! ]*$'),
]
/** "I won't send that", "Nothing was sent", "I'll hold it", "để đó": what did not go is the delivery's to know too, whatever they asked. */
const NOT_SENT = [
  claim(`(?:i|we)(?:['’]ll not| won['’]t| will not| didn['’]t| did not| haven['’]t| have not|['’]ve not| never|['’]m not| am not| are not)(?: be| been| yet| even| actually)* (?:${TELLS}|${TELLING})\\b(?! (?:you|me)\\b)`),
  claim("(?:nothing|none of (?:it|that)|no (?:message|order|answer))(?:['’]s| is| was| has| will)(?: been| be| yet)* (?:sent|passed (?:on|along)|delivered|relayed|forwarded)\\b"), claim('nothing (?:sent|went (?:out|to))\\b'),
  claim(`(?:it|that|this|(?:your|the|my) ${WORD})(?:['’]s not| is not| isn['’]t| was not| wasn['’]t| has not| hasn['’]t| won['’]t| will not)(?: been| be| yet)* (?:sent|passed (?:on|along)|delivered|relayed|forwarded)\\b`),
  claim("(?:i|we)(?:['’]ll| will|['’]m|['’]ve| have| am)? (?:just |now )?(?:hold|holding|held|keep|keeping|kept) (?:it|that|this|off|back|on to|onto|your)\\b"),
  claim(`${ME}(?:chưa|sẽ không|không|chẳng) (?:hề |có )?${GUI}`), claim(`${ME}(?:sẽ )?để (?:đó|yên|lại đó)`),
]
/** Said on its own after an order or an answer: that it is done, when an agent was only told. A bare "Okay." says so too. */
const ACTED = [
  /^(?:ok(?:ay)?|oke|sure(?: thing)?|got it|al?l? ?right|great|perfect|understood|fine|of course|very well|vâng|dạ|rồi|được|được rồi|ừ|oke luôn)[.! ]*$/iu,
  claim('(?:all set|approved|confirmed|noted|copy that|scheduled|cancell?ed|started|stopped|paused|opened|closed|published|deployed|merged|deleted|launched|updated|fixed)\\b'),
  /^\p{Lu}[\p{L}\p{N} '’-]{0,40}? (?:is|are) (?:now |already )?(?:on it|at it|doing (?:it|that)|(?:starting|opening|stopping|closing|publishing|deploying|merging|deleting|sending|running) (?:it|that|them))\b/u,
  claim('(?:now )?\\p{L}+ing (?:it|that|this|them|those|both|everything)\\b(?! (?:is|was|would|could|means|needs)\\b)'),
  claim(`(?:it|that|this|(?:the|your) \\p{L}+)(?:['’]s| is| are)(?: now| all)* (?:approved|confirmed|scheduled|cancell?ed|started|stopped|paused|opened|published|deployed|merged|deleted|launched)\\b`),
  claim(`${ME}(?:đã|vừa|đang|sẽ) (?:duyệt|dừng|mở|đóng|xoá|xóa|huỷ|hủy|đăng|bật|tắt|hoãn|dời|lưu|ghi nhận|triển khai|xử lý|làm|cho)\\b`), claim('(?:mở|dừng|đóng|xoá|xóa|đăng|làm|duyệt|hoãn)(?: \\p{L}+){0,2} (?:luôn|ngay|liền)\\b'),
]

/** After an order of theirs: what the agent will do now, as if it had been told ("Docs will use the three pictures only"). */
const PROMISED = [
  claim("(?:\\p{Lu}[\\p{L}\\p{N} '’-]{0,40}?|(?:it|they|both|the \\p{L}+))(?:['’]ll| will| is going to| are going to| can now| should now)(?: now| then| just| only)* \\p{L}"), claim("(?:\\p{Lu}[\\p{L}\\p{N} '’-]{0,40}?|nó|bên đó) sẽ \\p{L}"),
]
/** Small words in front of what is said: "Done, …", "Good call - …", "Xong rồi, …". What stands behind them is read as if it began the sentence. */
const FILLERS = "ok|okay|oke|okie|sure(?: thing)?|got it|you got it|(?:al?l? ?)?right(?: then| away)?|great|perfect|good(?: call| idea| choice| news)?|nice|cool|excellent|yes|yep|yeah|yup|fine|understood|absolutely|definitely|certainly|of course|(?:no|not a|never a) (?:problem|worries|worry|trouble|bother|sweat|issue)(?: at all)?|not at all|you bet|you(?:['’]re| are) (?:welcome|all set)|(?:leave|consider) (?:it|that|this) (?:with|to) me|my pleasure|(?:with |a )?pleasure|(?:happy|glad) to(?: help| do (?:that|it|so))?|gladly|lovely|wonderful|awesome|brilliant|fantastic|amazing|super|roger(?: that)?|very well|indeed|exactly|agreed|as you (?:wish|say|like)|makes sense|sounds (?:good|great|like a plan)|on it|i(?:['’]m| am) on it|will do|copy that|(?:it['’]s |that['’]s |all )?done(?: and dusted)?|all (?:set|good)|consider it done|there you go|thanks|thank you|well"
  + '|dạ|vâng|ừ|ừm|à|vậy|thế|xong(?: rồi| xuôi| hết)?|rồi|được(?: rồi| ạ)?|có|tốt(?: quá| rồi)?|hay(?: quá| đó)?|chuẩn|đã rõ|rõ(?: rồi)?|hiểu rồi|ghi nhận(?: rồi)?|yên tâm(?: đi| nhé)?|(?:đã |em )?(?:nhận|hiểu|nghe|nắm)(?: được)?(?: rồi)?|tất nhiên(?: rồi)?|dĩ nhiên(?: rồi)?|không (?:sao|có gì|thành vấn đề|vấn đề gì)(?: đâu| cả)?|(?:cứ )?để (?:em|mình|chief)(?: lo)?|cứ để đó|hợp lý|nhất trí|đồng ý|chốt|ngon|tuyệt(?: vời)?|chắc chắn(?: rồi)?|cảm ơn(?: anh| chị)?|nhé|nha|ạ|đó|chief|anh ơi|chị ơi'
/** A space alone is enough behind some of them: "Okay so I've told them". */
const BARES = new RegExp(`^[^\\p{L}\\p{N}]*(?:(?:${FILLERS})(?: (?:then|so|and|now|anh|chị|em|bạn|ơi|nhé|nha|ạ))*(?:(?: (?=(?:nhé|nha|ạ|đó)(?![\\p{L}])))|\\s*[^\\p{L}\\p{N}\\s'’]+\\s*|\\s*$)|(?:ok|okay|yes|yeah|done|vậy thì|thế thì|ừ thì|vậy|thế|thì|dạ|vâng|rồi|xong(?: rồi)?|à) )+`, 'iu')
/** [one] without them. They stand in its first words, or it is no reply. */
const bareOf = (one: string): string => one.slice(0, 120).replace(BARES, '') + one.slice(120)
const PAST = '(?:sent|told|passed|let|relayed|forwarded|notified|informed|delivered|messaged|instructed|asked|gave|given|approved|shared|pinged|alerted|briefed|conveyed|contacted|answered|replied|handed|reached out|signed off)'
const LIGHTLY = '(?:(?:just|now|already|also|since|gone ahead and|went ahead and|made sure to|\\p{L}+ly) )*'
const GONE_VI = '(?:rồi|xong)(?![\\p{L}])', BENDO = '(?:bên \\p{L}+|nó|họ|tụi nó|bọn nó|các bạn ấy|các bên|cả nhóm|mọi người)', LOI = '(?:lời(?: nhắn)?|tin(?: nhắn)?|thông tin|câu trả lời|ý(?: anh| chị)?)'
/** Where a clause of Chief's own begins, anywhere in a sentence. */
const CLAUSE = "(?:^|[,;:()–—-]\\s*|(?:^|[^\\p{L}])(?:and|so|then|but|because|since|as|now|và|nên|rồi|nhưng|vì|thì|là|xong|dạ|vâng|ừ|được) )"
/** Of Chief's own, so never an agent's work: "…, and I've told Docs", "…, và em đã nhắn Docs". */
const DID_ANYWHERE = [
  `(?:i|we)(?:['’]ve| have| did)? ${LIGHTLY}(?:${PAST}|put (?:it|that|this) (?:through|to|over)|(?:done|handled|taken care of|seen to) (?:it|that|this|them)|made sure (?:that )?\\p{L}+ (?:knows?|has|have|heard))(?![\\p{L}])(?! (?:you|me)(?![\\p{L}]))`,
  `\\p{L}+ (?:heard|got|has|have) (?:it |that |this )?(?:straight )?from me(?![\\p{L}])`,
  `(?:i|we) did ${LIGHTLY}(?:tell|let|pass|send|notify|inform|forward|relay)(?![\\p{L}])(?! (?:you|me)(?![\\p{L}]))`,
  `your ${WORD}(?:['’]s| is| was| has| has been| have been)? ${LIGHTLY}(?:${DONE}|went|gone|with \\p{L}+)(?![\\p{L}])(?! (?:you|me|up|live|down|wrong)(?![\\p{L}]))`,
  `(?:it|that|this)(?:['’]s| is| has)(?: been| now| already| just)* (?:passed (?:on|along)|relayed|on (?:its|the) way (?:to|over)(?![\\p{L}]))`,
  `(?:em|tôi|mình|tớ|chief)(?: cũng)? (?:đã|vừa|mới|vừa mới|có) (?:\\p{L}+ (?:và|rồi) )?(?:${GUI}|kêu|dặn|nói xong)(?![\\p{L}])${NOT_YOU_VI}`,
  `(?:em|tôi|mình|tớ|chief) (?:${GUI}|kêu|dặn)(?![\\p{L}])${NOT_YOU_VI}(?: (?!không |chưa )[^ ,;]+){0,8}? ${GONE_VI}`,
  `(?:em|tôi|mình|tớ|chief)(?: đã| vừa)? cho (?!anh |chị |bạn )(?:[^ ,;]+ ){1,4}(?:biết|hay)(?![\\p{L}])`,
].map((one) => new RegExp(`(?<=${CLAUSE})${one}`, 'giu')).concat(
  // To them or to a name: "it went out to the guests" is an agent's own work.
  new RegExp(`(?<=${CLAUSE})(?:[Ii]t|[Tt]hat|[Tt]his)(?:['’]s| is| has)?(?: now| already| just)* (?:gone|went) (?:(?:out|over|through|straight|right|on) )*to (?:them|both|all of them|\\p{Lu}\\p{L}*)(?![\\p{L}])`, 'gu'))
const WILL_ANYWHERE = [`(?<!không )(?:để |cho )(?:em|tôi|mình|tớ|chief) (?:${GUI}|kêu|dặn)(?![\\p{L}])${NOT_YOU_VI}`, `(?:i|we)(?:['’]m| am|['’]re| are) ${LIGHTLY}getting (?:it|that|this|your ${WORD}|\\p{L}+) (?:over |out |across )?to `, `(?:i|we)(?:['’]m| am|['’]re| are) ${LIGHTLY}${TELLING}(?![\\p{L}])(?! (?:you|me|because)(?![\\p{L}]))`].map((one) => new RegExp(`(?<=${CLAUSE})${one}`, 'giu'))
/** Behind a small word, or a claim that was taken out: by themselves these may be of an agent's own work. */
const WHO = "(?!(?:i|we|you|who|he|she|nobody|everyone) )(?:they|both|it|the \\p{L}+|\\p{L}[\\p{L}\\p{N}-]*)(?: both| all)?", NOW = '(?: now| already| too)*[.! ]*$'
const DID_BEHIND = [
  `^(?:your |the )?${WORD}(?:['’]s)? (?:is |was |has )?(?:been )?(?:sent|given|passed (?:on|along)|delivered|relayed|forwarded|out|gone)(?![\\p{L}])`,
  `^${PAST} (?:it|that|this|them|both|your|the ${WORD})(?![\\p{L}])`,
  `^${GUI}(?: (?:lời|tin|lại|đi|qua|giúp|cho|với|${BENDO}))* ${GONE_VI}`,
  `^(?:${BENDO}|\\p{L}+) (?:đã |vừa )*được ${GUI}`,
  `^(?:lời|lời nhắn|tin|tin nhắn|câu trả lời)(?: này| đó)? (?:đã |vừa )?(?:được )?${GUI}`,
].map((one) => new RegExp(one, 'iu'))
/** And these behind more than a yes: "Yes, Shop has it" may answer what they asked. */
const THEY_HAVE = [
  `^${WHO} (?:now |already )?knows?(?: now| already| about (?:it|that)| to (?:go ahead|start))*[.! ]*$`,
  `^${WHO}(?:['’](?:s|ve) got| (?:has|have|got)) (?:it|that|(?:your|the) (?:${WORD}|all[- ]clear|green light))${NOW}`,
  `^${WHO}(?:['’]s|['’]re| is| are) (?:now )?(?:with \\p{L}+|on it|going ahead|good to go)${NOW}`,
  `^(?:${BENDO}|\\p{L}+) (?:đã |cũng )*(?:biết|nắm|nhận|có)(?: được)?(?: ${LOI})? ${GONE_VI}`,
  `^(?:${BENDO}|\\p{L}+) (?:đã |vừa )?(?:nhận|nắm) (?:được )?${LOI}(?![\\p{L}])`,
].map((one) => new RegExp(one, 'iu'))
const ONLY_YES = /^(?:[^\p{L}]|yes|yeah|yep|yup|well|ừ|ừm|có|à|vậy|thế)*$/iu
/** "Let me pass that on": no model does. */
WILL.push(claim(`let me (?:just |now |quickly |go ahead and )*${TELLS}\\b(?! (?:you|me|think|see|know)\\b)`))
/** What stands right before it gives the words to somebody else: "Shop says: I have sent the invoice." */
const OF_OTHERS = /(?:^|[^\p{L}])(?:says?|said|wrote|writes|reports?|reported|asks?|asked|tells? \p{L}+|reads?|thinks?|báo|nói|viết|hỏi|nhắn|ghi|kêu)(?: that| là| rằng)?\s*[,:–—-]?\s*["“'‘]?\s*$/iu
const standsIn = (one: string, ways: RegExp[]): boolean => ways.some((way) => [...one.matchAll(way)].some(({ index }) => !OF_OTHERS.test(one.slice(0, index)) && (one.slice(0, index).match(/["“”]/gu)?.length ?? 0) % 2 === 0))
/** [one] says that something was sent or passed on, wherever in it that stands. */
/** "I'll remind you at nine", "chín giờ em sẽ nhắc anh": only code can, of a question that waits. */
const REMINDER_SAID = /(?:^|[^\p{L}])(?:(?:i|we)(?:['’]ll| will|['’]m going to| can|['’]ve| have) (?:\p{L}+ )?(?:remind|wake|reminded|set (?:a|an|the|your|that) (?:reminder|timer|alarm))|(?:reminder|timer|alarm)(?:['’]s| is)? set|(?:em|mình|chief|tôi) (?:sẽ |đã đặt )?nhắc (?:anh|chị|bạn|hẹn|nhé|nha|lại))(?![\p{L}])/iu
const SPEAKS_OF_REMINDING = /(?:^|[^\p{L}])(?:remind(?:er|ing)?|wake|alarm|timer|forget|nhắc|quên|báo thức|hẹn giờ)(?![\p{L}])/iu, ASKS_THEN = /(?:^|[^\p{L}])(?:hỏi lại|(?:sẽ|em|mình|tôi|chief) (?:sẽ )?hỏi (?:anh|chị|bạn|em)|(?:i|we)(?:['’]ll| will) (?:ask|check|come back))(?![\p{L}])/iu, DENIES = /(?:can(?:no|['’])t|not|no|chưa|không)(?![\p{L}])/iu
/** [heard]: what they said, of which nobody is named. "Mười phút nữa nhắc nha." to a wish to be reminded promises it as well. */
export const promisesReminder = (said: string, heard = ''): boolean => sentences(said).some((one) => !one.endsWith('?')
  && (REMINDER_SAID.test(one) || (SPEAKS_OF_REMINDING.test(heard) && (ASKS_THEN.test(one) || (SPEAKS_OF_REMINDING.test(one) && !DENIES.test(one))))))
const saysDid = (one: string, isBehind = false, isWord = false): boolean => {
  const bared = bareOf(one)
  if (bared === '') return /(?:^|[^\p{L}])(?:done|xong)(?![\p{L}])/iu.test(one)
  return [one, bared].some((way) => DID.some((claimed) => claimed.test(way))) || ((isBehind || bared !== one) && DID_BEHIND.some((claimed) => claimed.test(bared))) || ((isBehind || isWord || !ONLY_YES.test(one.slice(0, one.length - bared.length))) && THEY_HAVE.some((claimed) => claimed.test(bared) || (isWord && claimed.test(bared.split(/, | – | — /u)[0]!)))) || standsIn(one, DID_ANYWHERE)
}
/** Behind a claim it goes on from it: "Site should be picking it up any minute", "I'll tell you if Docs comes back." */
const FOLLOWS = /^(?:\p{L}+(?: \p{L}+)?(?:['’]ll| will| should| can)(?: now| then| just)* (?:be )?(?:pick(?:ing)? (?:it|that|this) up|start|get(?:ting)? (?:to|on|started|going)|take it|handle|do (?:it|that)|carry on)|(?:i|we)(?:['’]ll| will) (?:tell|let|give|keep|shout|ping) you |(?:em|mình|chief) (?:sẽ )?(?:báo|nói|cho) (?:lại )?(?:anh|chị)|có gì (?:mới )?)/iu
const OF_TELLING = new RegExp(`(?<![\\p{L}])(?:${TELLS}|${TELLING}|${GUI})(?![\\p{L}])`, 'iu')
/** By itself it says that all is done. */
const WHAT_ELSE = /^(?:(?:is there |do you need |need )?anything else|what(?: else|['’]s next| is next)|(?:anh |chị )?(?:cần|còn|muốn)(?: \p{L}+)? (?:gì|việc gì)(?: \p{L}+)? (?:nữa|thêm|khác))/iu
/** A question that a claim stands in front of, without it: "I've told Shop, anything else?" */
const asksOnly = (one: string): string | undefined => {
  const at = Math.max(...[', ', '; ', ' – ', ' — ', ' - '].map((mark) => one.lastIndexOf(mark))), rest = one.slice(at + 1).replace(/^[\s–—-]+/u, '')
  return at > 0 && rest && saysDid(`${one.slice(0, at)}.`) ? rest[0]!.toUpperCase() + rest.slice(1) : undefined
}
/**
 * [text] without the sentences that say something was sent or done for them, and whether there were any. `acting`: they gave an
 * order or an answer in this turn. `ordered`: it looks like an order, and nothing went. `sentBefore`: they ask, and something was
 * sent of late, so "I told Site at ten" may be so. `isWord`: they said yes or wanted something done, and asked nothing: "Yep, they know" and "Mail knows"
 * would be of that, and to a question they may be so.
 */
export function withoutClaims(text: string, { acting = false, ordered = false, sentBefore = false, isWord = false }: { acting?: boolean; ordered?: boolean; sentBefore?: boolean; isWord?: boolean } = {}): { text: string; claimed: boolean; /** One of them says that it is done already, and no more that it will be. */ isDone: boolean; /** One of them is of telling somebody, done or to come. */ isOfTelling: boolean; out: string[] } {
  const no = [...WILL, ...NOT_SENT, ...(acting ? ACTED : []), ...(ordered ? PROMISED : [])], out: string[] = [], kept: string[] = []
  let isDone = false
  for (const one of sentences(text)) {
    const did = !sentBefore && (one.endsWith('?') ? asksOnly(one) !== undefined : saysDid(one, isDone, isWord) || (isDone && FOLLOWS.test(one)))
    if (did) isDone = true
    if (did || (!one.endsWith('?') && ([one, bareOf(one)].some((way) => no.some((claimed) => claimed.test(way))) || standsIn(one, WILL_ANYWHERE)))) {
      out.push(one)
      if (one.endsWith('?')) kept.push(asksOnly(one)!)
    } else kept.push(one)
  }
  // "Perfect. I've told them.": what is left of that would say the same.
  const left = out.length ? kept.filter((one) => (one.endsWith('?') ? !WHAT_ELSE.test(one) : bareOf(one) !== '')) : kept
  return { text: left.join(' '), claimed: out.length > 0, isDone, isOfTelling: out.some((one) => OF_TELLING.test(one)), out }
}
/** Only what [text] asks them. */
export const questionsIn = (text: string): string => sentences(text).filter((one) => one.endsWith('?')).join(' ')

const list = (names: string[], and: string): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`
const some = (names: string[], and: string, others: (n: number) => string): string =>
  names.length <= 3 ? list(names, and) : `${names.slice(0, 2).join(', ')} ${and} ${others(names.length - 2)}`

/** A few ways to say that an agent has it: the same word every time is dull. "On its way" is said of what nobody has yet. */
const WENT_TO: Record<Tongue, Array<(who: string) => string>> = {
  en: [(who) => `Sent to ${who}!`, (who) => `Done, it is with ${who}.`, (who) => `It is with ${who} now.`],
  vi: [(who) => `Gửi cho ${who} rồi nhé!`, (who) => `${who} nhận được rồi.`, (who) => `${who} có rồi nhé.`],
}
/** What was asked for in [words] did not go, and nobody knows what else to do with it. It says whose words it means: "That is not sent yet", behind an order
 *  that had just gone, was heard of that one, and who says it again sends it twice. */
export function notSentSaid(words: string, tongue: Tongue): string {
  const all = sayable(words, 1_000).replace(/["“”.!…]+/gu, ' ').replace(/\s+/g, ' ').trim(), some = all.split(' ').slice(0, 12).join(' ')
  if (!all) return SAID.unsent[tongue]
  return `[sorry] ${tongue === 'vi' ? 'Chưa gửi lời nhắn' : "I didn't send"} "${some}${some === all ? '' : '…'}". ${questionsIn(SAID.unsent[tongue])}`
}
/** What became of a sending. `gone`: its agent has it. `busy`: its own program holds it for it. `waits`: that agent asks something first. `going`: typed,
 *  and nothing confirmed. `not gone`: it was let go of. */
export type Sending = 'gone' | 'busy' | 'waits' | 'going' | 'unknown' | 'not gone' | 'taken back' | 'failed'
/** What is said of a sending to these agents: from the delivery's own state, in this one place, and by nobody else. As they want it no more, something new
 *  is offered for one that is gone alone. [isAsked]: they ask whether it arrived. [way]: they have just given it, and this is which way to say so.
 *  [what]: what it is, where nothing before has said. */
export function sendingSaid(state: Sending, to: string | string[], tongue: Tongue, { isAsked = false, way, what = 'it', isBrought = false, before = '' }: { isAsked?: boolean; way?: number; what?: 'it' | 'message' | 'answer'; isBrought?: boolean; before?: string } = {}): string {
  const isVi = tongue === 'vi', all = [...new Set([to].flat())], isOne = all.length === 1, who = some(all, isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`)
  // An answer is said plainly.
  const feels = (how: string): string => (isAsked ? '' : `[${how}] `)
  switch (state) {
    case 'gone':
      if (way !== undefined) return WENT_TO[tongue][way % 3]!(who)
      if (isAsked) return isVi ? `${who} nhận được rồi.` : `${who} ${isOne ? 'has' : 'have'} it.`
      return isVi ? `[calm] Đã gửi cho ${who} rồi. Nhắn ${who} dừng lại nhé?` : `[calm] I've already sent it to ${who}. Should I ask ${who} to stop?`
    case 'busy': return isVi ? `${feels('reassuring')}${who} đang bận, làm xong sẽ nhận được.` : `${feels('reassuring')}${who} ${isOne ? 'is' : 'are'} busy, and ${isOne ? 'gets' : 'get'} it when ${isOne ? 'it finishes' : 'they finish'}.`
    case 'waits': return waitsSaid(all, tongue, isBrought && isOne, before)
    case 'taken back': return isVi ? `[calm] Đã hủy trước khi tin nhắn đến ${who}.` : `[calm] I canceled it before it reached ${who}.`
    case 'unknown': return isVi ? `[concerned] Không rõ ${who} đã nhận ${{ it: 'được', message: 'lời nhắn', answer: 'câu trả lời' }[what]} chưa.` : `[concerned] I can't tell whether ${who} got ${what === 'it' ? 'it' : `your ${what}`}.`
    case 'failed': return isVi ? `${feels('sorry')}Chưa gửi được cho ${who}.` : `${feels('sorry')}${isAsked ? 'It' : 'That'} did not reach ${who}.`
    case 'going': return SAID.underway[tongue]
    case 'not gone': return SAID.unsaid[tongue]
  }
}
/** They took back what these had already, and each was told to stop: what became of that ([told]). */
export function stoppedSaid(told: Told[], tongue: Tongue): string {
  const isVi = tongue === 'vi', all = [...new Set(told.map((one) => one.who))], who = some(all, isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`)
  const hadIt = isVi ? `[calm] Lời đã tới ${who} rồi` : `[calm] It had reached ${who} already`
  if (told.every((one) => one.ok && !one.held)) return isVi ? `${hadIt}, nên đã nhắn ${who} dừng lại.` : `${hadIt}. I told ${who} to stop.`
  if (told.every((one) => one.ok && !one.asks)) return `${isVi ? `[calm] Đã nhắn ${who} dừng lại.` : `[calm] I told ${who} to stop.`} ${sendingSaid('busy', all, tongue, { isAsked: true })}`
  // Whether the first ones are there is not known by this. One that asks something gets this once that is over.
  const isOnWay = told.every((one) => one.ok)
  return `${isVi ? `[calm] ${isOnWay ? 'Đang' : 'Đã thử'} nhắn ${who} dừng lại.` : isOnWay ? `[calm] I'm telling ${who} to stop.` : `[calm] I tried to tell ${who} to stop.`} ${outcomeSaid(told, tongue).replace(/\[\w+\] /gu, '')}`
}
/** They ask what an agent was told: the words that [went], and what became of them. */
export function toldSaid(state: Sending, who: string, went: string, tongue: Tongue): string {
  const all = sayable(went, 1_000).replace(/["“”]+/gu, '').replace(/[.!…]+$/u, '').trim().split(' '), isVi = tongue === 'vi'
  const words = `"${all.slice(0, 12).join(' ')}${all.length > 12 ? '…' : ''}".`
  switch (state) {
    case 'gone': case 'busy': return `${isVi ? `Đã nhắn ${who},` : `I told ${who},`} ${words}`
    case 'going': case 'waits': return `${isVi ? `Lời nhắn này đang được chuyển cho ${who}.` : `This is on its way to ${who}.`} ${words}`
    case 'unknown': return `${isVi ? `Không rõ ${who} đã nhận được lời nhắn này chưa.` : `I can't tell whether ${who} got this.`} ${words}`
    case 'failed': case 'not gone': case 'taken back': return `${isVi ? `Lời nhắn này không đến được ${who}.` : `This didn't reach ${who}.`} ${words}`
  }
}
/** An order waits until what these agents ask on their screens is over. [isBrought]: that question comes right after this. [before]: what is said
 *  ahead of it in the same breath, which tells already that there is a message. */
export function waitsSaid(who: string[], tongue: Tongue, isBrought = false, before = ''): string {
  const all = tongue === 'vi' ? some(who, 'và', (n) => `${n} agent khác`) : some(who, 'and', (n) => `${n} others`), isMany = who.length > 1
  if (tongue === 'vi') {
    if (!isBrought && !before) return isMany ? `${all} đều đang có câu hỏi mở. Câu nào đóng lại thì chuyển lời cho bên đó.` : `${all} đang có câu hỏi mở. Khi câu hỏi đóng lại sẽ chuyển lời.`
    return `Sẽ chuyển ${CANNOT_TELL.test(before) ? '' : 'lời '}cho ${all} khi câu hỏi ${isMany ? 'của từng bên' : isBrought ? 'này' : 'bên đó'} đóng lại.`
  }
  if (!isBrought && !before) return isMany ? `${all} each have a question open. I'll pass your message along as each closes.` : `${all} has a question open. I'll pass your message along when it closes.`
  return `I'll pass ${CANNOT_TELL.test(before) ? 'it' : 'your message'} to ${all} ${isMany ? "as each one's question closes" : isBrought ? 'once this question closes' : 'when its question closes'}.`
}
/** What stands last in what was said is of a message that may have arrived: the next word of it is "it". */
const CANNOT_TELL = /(?:I can't tell whether [^.]* got (?:it|your message)|Không rõ [^.]* đã nhận (?:được|lời nhắn) chưa)\.$/u
const WAITS = /(?:[^\s.!?][^.!?]* (?:has a question open|each have a question open|đang có câu hỏi mở)\. )?(?:I'll pass (?:your message|it) |Sẽ chuyển (?:lời )?cho |Khi câu hỏi đóng lại sẽ |Câu nào đóng lại thì chuyển ).*?\.(?= |$) ?/u
/** [who] is one of those that [said] tells of, and not a part of a longer name: "Site" is not "Site map". */
const tellsOf = (said: string, who: string): boolean => new RegExp(`(?<=^|(?:to|and|cho|và|,) )${who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=,| (?:and|và|has|each|đang|đều|when|once|as|khi) )`, 'u').test(said)
/** [said] tells that an order for the agent [who] waits. */
export const saysWaits = (said: string, who: string, names: string[] = []): boolean =>
  tellsOf(names.filter((name) => name !== who && name.includes(who)).reduce((text, name) => text.replaceAll(name, '…'), WAITS.exec(said)?.[0] ?? ''), who)
/** What was [said], as it is by now: of these [waits] alone that they wait. [before]: what they hear ahead of it this time. */
export function waitsYet(said: string, waits: string[], tongue: Tongue, before = ''): string {
  return said.replace(WAITS, (one: string, at: number) => {
    // "Docs, Site and 3 others" names not all of them.
    const who = [...new Set(waits)].filter((name) => /\d (?:others|agent khác)/u.test(one) || tellsOf(one, name))
    return who.length ? `${waitsSaid(who, tongue, who.length === 1 && /once this question|khi câu hỏi này/u.test(one), before || (/ (?:question open|câu hỏi mở)\./u.test(one) ? '' : said.slice(0, at).trim()))} ` : ''
  }).trim()
}
/** They want it no more, and it was taken back from [who]. [asking]: whose question still waits for them. */
export function canceledSaid(who: string[], asking: string[], tongue: Tongue): string {
  const isVi = tongue === 'vi', all = some(asking, isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`)
  return [sendingSaid('taken back', who, tongue), asking.length ? (isVi ? `${all} vẫn đang chờ trả lời.` : `${all} still ${asking.length > 1 ? 'need' : 'needs'} an answer.`) : ''].filter(Boolean).join(' ')
}
/** What became of what the person decided or ordered in this turn. "Sent" is said of what an agent took, and of nothing else.
 *  [way]: which way to say it, another each time. [isBrought]: what an agent asks first comes right after this. [before]: what is said ahead of it. */
export function outcomeSaid(told: Told[], tongue: Tongue, way = 0, isBrought = false, before = ''): string {
  const names = (of: Told[]): string[] => [...new Set(of.map((one) => one.who))]
  const took = names(told.filter((one) => one.ok && !one.held))
  const held = names(told.filter((one) => one.ok && one.held && !one.asks)), waits = names(told.filter((one) => one.ok && one.asks))
  const not = told.filter((one) => !one.ok && !one.unknown && !one.resting && !one.over), lost = names(told.filter((one) => one.unknown)), off = names(told.filter((one) => one.resting))
  // The person's answer went nowhere, as its question was not open any more where its agent is (cable/chiefAnswer.ts).
  const over = told.filter((one) => one.over), isAnswer = told.some((one) => one.unknown && one.decision !== undefined)
  const failed = names(not), blocked = failed.length === 1 ? blockedSaid(failed[0]!, not[0]!.reason, tongue) : undefined
  const out: string[] = []
  if (tongue === 'vi') {
    const nhom = (all: string[]) => some(all, 'và', (n) => `${n} agent khác`)
    if (took.length) out.push(sendingSaid('gone', took, tongue, { way }))
    if (held.length) out.push(sendingSaid('busy', held, tongue))
    if (off.length) out.push(`[sorry] ${nhom(off)} đang tắt, nên chưa nhận được.`)
    if (failed.length) out.push(blocked ? `[sorry] ${blocked}` : sendingSaid('failed', failed, tongue))
    for (const { who, over: what } of over) out.push(what === 'answered' ? `[calm] Câu của ${who} đã được trả lời rồi.` : `[calm] Câu hỏi của ${who} ${what === 'changed' ? 'đã đổi' : 'đã đóng'}. Chưa gửi câu trả lời.`)
    if (lost.length) out.push(sendingSaid('unknown', lost, tongue, { what: isAnswer ? 'answer' : 'message' }))
    if (waits.length) out.push(sendingSaid('waits', waits, tongue, { isBrought, before: out.at(-1) ?? before }))
    return out.join(' ')
  }
  const them = (all: string[]) => some(all, 'and', (n) => `${n} others`)
  if (took.length) out.push(sendingSaid('gone', took, tongue, { way }))
  if (held.length) out.push(sendingSaid('busy', held, tongue))
  if (off.length) out.push(`[sorry] ${them(off)} ${off.length === 1 ? 'is' : 'are'} not running, so nothing reached ${off.length === 1 ? 'it' : 'them'}.`)
  if (blocked) out.push(`[sorry] ${blocked}`)
  else if (failed.length) {
    const why = failed.length === 1 ? sayable(not[0].reason ?? '', 120) : ''
    out.push(`${sendingSaid('failed', failed, tongue)}${why ? ` ${/[.!?]$/.test(why) ? why : `${why}.`}` : ''}`)
  }
  for (const { who, over: what } of over) out.push(what === 'answered' ? `[calm] You have already answered ${who}.` : `[calm] ${who}'s question ${what === 'changed' ? 'changed' : 'is closed'}. I didn't send your answer.`)
  if (lost.length) out.push(sendingSaid('unknown', lost, tongue, { what: isAnswer ? 'answer' : 'message' }))
  if (waits.length) out.push(sendingSaid('waits', waits, tongue, { isBrought, before: out.at(-1) ?? before }))
  return out.join(' ')
}

/**
 * What nobody has looked at yet (think.ts `behind`): [agents] that stopped and were not, [starting] while the first reading goes
 * on, [since] when no look gets an answer. "Nothing needs you" is true only when there is none of it.
 */
export interface Behind { agents: number; starting: boolean; since?: string }
export const isBehind = (b: Behind): boolean => b.agents > 0 || b.starting || b.since !== undefined
const clock = (at: string): string => { const time = new Date(at); return `${time.getHours()}:${String(time.getMinutes()).padStart(2, '0')}` }

/** The computers it does not hear from now, named: what is there is as it last was. */
export function awaySaid(names: readonly string[], tongue: Tongue): string {
  const all = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} ${tongue === 'vi' ? 'và' : 'and'} ${names.at(-1)}`
  return tongue === 'vi' ? `Hiện chưa liên lạc được với ${all}.` : `I can't reach ${all} now.`
}

/** That there is more to look at, as a sentence of its own; nothing when there is not. */
export function behindSaid(b: Behind, tongue: Tongue): string {
  if (!isBehind(b)) return ''
  if (tongue === 'vi') return b.since ? `Từ ${clock(b.since)} đến giờ chưa xem được các agent.` : b.agents ? `Còn ${b.agents} agent chưa đọc xong.` : 'Đang đọc các agent.'
  return b.since ? `I could not look at your agents since ${clock(b.since)}.` : b.agents ? `I am still reading ${b.agents === 1 ? 'one' : b.agents} of your agents.` : 'I am still reading your agents.'
}
/** That nothing waits, or the truth when that is not known. */
export const nothingSaid = (b: Behind, tongue: Tongue): string => isBehind(b) ? `${tongue === 'vi' ? 'Chưa có gì.' : 'Nothing so far.'} ${behindSaid(b, tongue)}` : SAID.nothing[tongue]

/** What waits for them, as the start of an answer: how many, and which. [topics]: as a person says them, the most pressing first. */
export function countSaid(topics: string[], b: Behind, tongue: Tongue): string {
  const n = topics.length
  if (n === 0) return isBehind(b) ? nothingSaid(b, tongue) : tongue === 'vi' ? 'Không có gì cần quyết.' : 'Nothing needs you.'
  const more = behindSaid(b, tongue), count = COUNTS[tongue][n] ?? String(n), which = list(topics, tongue === 'vi' ? 'và' : 'and')
  if (tongue === 'vi') return `${more ? 'Mới có' : 'Có'} ${count} việc cần quyết${n <= 3 ? `: ${which}` : `, gấp nhất là ${topics[0]}`}.${more ? ` ${more}` : ''}`
  const waits = `${n === 1 ? 'One thing waits' : `${count.replace(/^./, (first) => first.toUpperCase())} wait`} ${more ? 'so far' : 'for you'}`
  return `${waits}${n <= 3 ? `: ${which}` : `, ${topics[0]} first`}.${more ? ` ${more}` : ''}`
}
/** Its agent was told that it is settled already. */
export const knowsSaid = (name: string, tongue: Tongue): string => (tongue === 'vi' ? `[cheerful] ${name} biết rồi nhé.` : `[cheerful] ${name} knows.`)
/** They take it for one like it that they settled: what this one is, and its question, without what that one was. Undefined where its words
 *  tell of no other. */
export function anotherSaid(spoken: string, tongue: Tongue): string | undefined {
  const all = sentences(spoken)
  return all.length < 3 ? undefined : [tongue === 'vi' ? '[calm] Đó là việc khác.' : '[calm] That was another one.', ...all.slice(1)].join(' ')
}
/** Their own last call. [topic]: as a person says it. */
export const decidedSaid = (topic: string, words: string, tongue: Tongue): string => { const said = few(words, { sentences: 1, letters: 80 }).replace(/[.!?…]+$/, ''); return tongue === 'vi' ? `[calm] Về ${topic}: đã trả lời "${said}".` : `[calm] On ${topic}, you said "${said}".` }
/** An option without the yes or no it begins with, as it is said back. */
export const bareOption = (option: string): string => option.replace(/^(?:yes|no|có|không|ừ|vâng|dạ|thôi)\s*[,:–-]\s*(?=\S)/iu, '').replace(/[.!?…]+$/, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase())
/** One option said back, as a question that a yes answers. */
export function backSaid(option: string, tongue: Tongue): string {
  const said = bareOption(option), vi = tongue === 'vi'
  // Of "Not yet, yes?" a "Yes?" was left (withoutAnswer), and the next Chief took that for its person's (2026-12-30).
  if (isAnswerAlone(said)) { const it = said.replace(INSIDE, (first) => first.toLowerCase()); return vi ? `Ý là ${it}, đúng không?` : `Do you mean ${it}?` }
  return `${said}, ${vi ? 'đúng không' : 'yes'}?`
}
/** What they most likely said, asked back. */
export const heardSaid = (option: string, tongue: Tongue): string => (isAnswerAlone(bareOption(option)) ? backSaid(option, tongue) : `${bareOption(option)}?`)
const BOTH_WORDS = 10
/** Two options asked back in at most ten words, or nothing when they are longer than that. */
export function bothSaid(options: string[], tongue: Tongue): string | undefined {
  const inside = (option: string): string => option.replace(INSIDE, (first) => first.toLowerCase())
  const each = options.map(bareOption)
  const short = each.map((option) => option.split(/\s*[:;,(–—]\s*| (?:and|but|with|then|và|rồi|nhưng) /)[0])
  const say = ([one, other]: string[]): string => `${one}, ${tongue === 'vi' ? 'hay' : 'or'} ${inside(other)}?`
  return [each, short].filter(([one, other]) => one !== other).map(say).find((question) => question.split(' ').length <= BOTH_WORDS)
}
/** [question] puts more than one thing to them. */
export const asksEither = (question: string): boolean => /[^\p{L}](?:or|hay|hoặc)[^\p{L}]/iu.test(question)
const OPEN = /^(?:(?:so|and|then|okay|ok|well|but|vậy|thế|rồi) )*(?:(?:until|till|by|since|from|for|at|in|on|to|with|of|about) )?(?:what|which|who|whom|whose|when|where|why|how)(?= |$)/u
const OPEN_VI = /(?:^| )(?:gì|nào|sao|ai|đâu|mấy|bao giờ|bao nhiêu)(?= |$)/u
const YES_NO_VI = /(?:^| )(?:không|chưa|chứ|nhé|nha|à|hả|đúng không|phải không)$/u
/** A yes or a no answers [question]. One that asks what, which or how, or one thing or the other, is answered by neither. */
export function takesYes(question: string): boolean {
  const clause = plain(question.split(/[,;:–—]\s+/).at(-1) ?? ''), all = plain(question)
  return !asksEither(question) && !OPEN.test(clause) && !OPEN.test(all) && (YES_NO_VI.test(all) || !OPEN_VI.test(all))
}
/** All of them, for when they ask what they can choose from. */
export const optionsSaid = (options: string[], tongue: Tongue): string => {
  const each = options.map(bareOption)
  return sayable(`${each.slice(0, -1).join(', ')}, ${tongue === 'vi' ? 'hay' : 'or'} ${each.at(-1)}?`)
}
/** Whether their last word arrived, from what the delivery answered and what is in the agent's conversation since. */
export function arrivedSaid(last: { who: string[]; how: 'has' | 'held' | 'asks' | 'not' | 'unknown' } | undefined, tongue: Tongue): string {
  if (!last) return tongue === 'vi' ? 'Gần đây chưa gửi gì.' : 'Nothing was sent lately.'
  return sendingSaid(({ has: 'gone', held: 'busy', asks: 'waits', not: 'failed', unknown: 'unknown' } as const)[last.how], last.who, tongue, { isAsked: true })
}

/** Up to twelve in words. */
const SMALL = { en: ' one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '), vi: ' một hai ba bốn năm sáu bảy tám chín'.split(' ') }
/** Numbers in words, up to as many as wait at most: a figure before a full stop reads as the number of a list, and is dropped. */
export const COUNTS: Record<Tongue, string[]> = {
  en: Array.from({ length: 50 }, (_, n) => (n < 20 ? SMALL.en[n]! : [['twenty', 'thirty', 'forty'][Math.floor(n / 10) - 2], SMALL.en[n % 10]].filter(Boolean).join('-'))),
  vi: Array.from({ length: 50 }, (_, n) => (n < 10 ? SMALL.vi[n]! : [n < 20 ? 'mười' : `${SMALL.vi[Math.floor(n / 10)]} mươi`, n % 10 === 5 ? 'lăm' : n > 20 && n % 10 === 1 ? 'mốt' : SMALL.vi[n % 10]].filter(Boolean).join(' '))),
}
/** Which of a few they mean; with none to name, only that. */
export function whichSaid(names: string[], tongue: Tongue): string {
  if (names.length < 2 || names.length > 3) return tongue === 'vi' ? 'Agent nào?' : 'Which one?'
  const all = list(names, tongue === 'vi' ? 'hay' : 'or')
  return tongue === 'vi' ? `${all.replace(/^\p{Ll}/u, (first) => first.toUpperCase())}?` : `Which one, ${all}?`
}
/** An order for many, said back once with how many get it. */
export function crowdSaid(n: number, order: string, tongue: Tongue): string {
  const what = goesOut(order, tongue), count = COUNTS[tongue][n] ?? String(n)
  return tongue === 'vi' ? `Cả ${count}, ${what} nhé?` : `${n === 2 ? 'Both' : `All ${count}`}, ${what}?`
}
/** Chief is back: with the answer to what they had asked meanwhile ([late], about [who]), else with what waits, in half a sentence. */
export function backSaid_(late: { heard: string; said: string; who?: string } | undefined, topics: string[], tongue: Tongue): string {
  const isVi = tongue === 'vi', [first] = topics, n = topics.length, count = COUNTS[tongue][n] ?? String(n)
  const begun = isVi ? '[cheerful] Có lại rồi.' : "[cheerful] I'm back."
  if (late) {
    const asked = late.heard.trim().replace(/[.!?…]+$/, '').replace(INSIDE, (letter) => letter.toLowerCase()), isShort = asked.length <= 60
    return `${begun} ${isVi ? (late.who ? `Lúc nãy hỏi về ${late.who}: ` : isShort ? `Lúc nãy hỏi: ${asked}? ` : '') : late.who ? `You asked about ${late.who}: ` : isShort ? `You asked: ${asked}? ` : ''}${late.said}`
  }
  if (!first) return begun
  if (isVi) return `${begun} ${n === 1 ? `Còn ${first} đang chờ.` : `Có ${count} việc đang chờ, ${first} trước.`}`
  return `${begun} ${n === 1 ? `${first.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())} waits for you.` : `${count.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())} things wait, ${first} first.`}`
}
/** [text] with no sentence twice in it, nor one that [said] has: a model wrote its question twice, and both were heard. */
export function once(text: string, said = ''): string {
  const known = new Set(sentences(said).map(plain))
  return sentences(text).filter((one) => { const words = plain(one); if (words !== '' && known.has(words)) return false; known.add(words); return true }).join(' ')
}
/** The agent that may know, offered: a yes to this asks it. */
export const askSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `Hỏi ${who} nhé?` : `Shall I ask ${who}?`
/** How words of theirs stand that never got there: they are asked ("ask"), as they cannot be taken back once they went, or told: that alone ("not"), or
 *  what became of them as they went once more by themselves. */
export type Lost = 'ask' | 'not' | 'went' | 'busy' | 'waits' | 'unknown'
/** Words of theirs that were held for a busy agent and never got there. [isAnswer]: to a question of its. */
export function lostSaid(who: string[], isAnswer: boolean, tongue: Tongue, how: Lost = 'not'): string {
  const isVi = tongue === 'vi', to = [...new Set(who)], names = list(to, isVi ? 'và' : 'and'), isMany = who.length > to.length
  if (how === 'unknown') return sendingSaid('unknown', to, tongue, { what: isAnswer ? 'answer' : 'message' })
  const n = COUNTS[tongue][who.length] ?? `${who.length}`, first = how === 'ask' || how === 'not' ? '' : isVi ? ' lần đầu' : ' the first time'
  const lost = isVi ? (isMany ? `[sorry] Có ${n} lời nhắn không đến được ${names}${first}.` : `[sorry] ${isAnswer ? 'Câu trả lời' : 'Lời nhắn'} cho ${names} chưa tới nơi${first}.`)
    : isMany ? `[sorry] ${n[0]!.toUpperCase()}${n.slice(1)} of your messages didn't reach ${names}${first}.` : `[sorry] Your ${isAnswer ? 'answer' : 'word'} to ${names} did not arrive${first}.`
  switch (how) {
    case 'not': return lost
    // One yes sends all of them: they hear how many.
    case 'ask': return `${lost} ${isVi ? `Gửi lại${isMany ? ` cả ${n}` : ''} nhé?` : isMany ? `Should I resend ${who.length === 2 ? 'both' : `all ${n}`}?` : 'Send it again?'}`
    case 'went': return `${lost} ${isVi ? 'Đã gửi lại rồi.' : `I sent ${who.length > 1 ? 'them' : 'it'} again.`}`
    case 'busy': case 'waits': return `${lost} ${sendingSaid(how, to, tongue, { isAsked: true })}`
  }
}
/** Its agent took something else of theirs since: they may have said it another way, so it is not sent again by itself. [words]: what never got there;
 *  without them where others may hear. [isAsked]: whether it is still to go. */
export function stillSaid(who: string, words: string | undefined, tongue: Tongue, isAsked = false): string {
  const what = words === undefined ? undefined : goesOut(words, tongue).replace(/^\p{L}/u, (first) => first.toUpperCase())
  if (tongue === 'vi') return `[sorry] ${what === undefined ? 'Lời nhắn trước' : `Lời '${what}'`} chưa tới ${who}.${isAsked ? ' Vẫn gửi chứ?' : ''}`
  return `[sorry] ${what === undefined ? `Your earlier word to ${who} never arrived.` : `'${what}' never reached ${who}.`}${isAsked ? ' Still send it?' : ''}`
}
/** Leave to run a command, which nothing said can give: who asks for it and on which computer (as said after "On your", names.ts `yourComputer`; none for
 *  one it no longer knows), one after the other, and nothing asked, nor the command (part 8). */
export function leaveSaid(asks: ReadonlyArray<{ who: string[]; machine?: string }>, tongue: Tongue): string {
  const vi = tongue === 'vi', all = asks.map(({ who, machine }) => ({ names: [...new Set(who)], machine }))
  const each = all.map(({ names, machine }) => vi ? `${list(names, 'và')} ${names.length > 1 ? 'đều ' : ''}cần quyền chạy ${names.length > 1 ? '' : 'một '}lệnh${machine ? ` trên ${machine}` : ''}.`
    : `${list(names, 'and')} ${names.length > 1 ? 'each need' : 'needs'} permission to run a command${machine ? ` on your ${machine}` : ''}.`)
  return [...each, vi ? 'Không thể duyệt bằng giọng nói.' : `I can't approve ${all.flatMap(({ names }) => names).length > 1 ? 'those' : 'it'} by voice.`].join(' ')
}
/** What else waits, with the last one before them. [question]: that one's. */
export const onlyThisSaid = (question: string, tongue: Tongue): string => tongue === 'vi' ? `[cheerful] Hết rồi, chỉ còn việc này: ${question.replace(INSIDE, (first) => first.toLowerCase())}` : `[cheerful] Nothing else. Only this one: ${question.replace(INSIDE, (first) => first.toLowerCase())}`
/** What would go out, as a question says it: all of it, or how it begins and that there is more. "Shall I tell Site?" told them nothing of
 *  what they were to say yes to (2026-12-29). */
/** What [who] is to do, of all they said: "Shall I tell Kite: tell Kite to print it., Go ahead?" said whom it is for twice (2026-12-30). */
export function partOf(words: string, who: string): string {
  const name = who.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), own = words.trim().replace(new RegExp(`^(?:please )?(?:(?:tell|ask|have|get) ${name}(?: to |: ?)|(?:nhờ |bảo |nhắn |nói (?:với )?)${name}(?:: ?| ))(?=\\S)`, 'iu'), '')
  return own.replace(/[.!…]+,\s+(\p{L})/gu, (_, first: string) => `, ${first.toLowerCase()}`)
}
/** All of [words] stands in what they said themselves ([theirs], a line for each time), piece by piece as they said it. */
export function saidIt(words: string, theirs: string): boolean {
  const lines = theirs.split('\n').map((one) => ` ${plain(one)} `), pieces = words.split(/[.,;:!?…]+(?=\s|$)/u).map(plain).filter(Boolean)
  return pieces.length > 0 && pieces.every((piece) => lines.some((line) => line.includes(` ${piece} `)))
}
/** The longest that is read back to them whole. */
export const MOST_WHOLE = 260
function goesOut(words: string, tongue: Tongue, isWhole = false): string {
  const all = words.trim().replace(/[.!?…]+$/, '').split(/[.!?…]+\s+/).map((one, at) => (at ? one.replace(/^\p{L}/u, (first) => (/^I(?:\b|['’])/.test(one) ? first : first.toLowerCase())) : one.replace(INSIDE, (first) => first.toLowerCase()))).join(', ')
  if (all.length <= 90 || isWhole) return all
  // At a comma, else at a word that does not hang.
  const cut = all.slice(0, 60), at = cut.lastIndexOf(', '), part = at > 25 ? cut.slice(0, at) : cut.replace(/\s+\S*$/u, '').replace(/(?:[\s,;:–-]+(?:and|or|then|but|the|a|an|to|of|in|on|for|with|my|và|hoặc|rồi|thì|của|cho|với|ở))+$/iu, '')
  return `${part}, ${tongue === 'vi' ? 'và phần còn lại như vừa nói' : 'and the rest as you said it'}`
}
/** Whether they want that told to [who], in their own words. [isWhole]: the words are not theirs, and all of them are said: "the rest as you said it" is
 *  so of nothing that they never said. */
export const tellSaid = (who: string, words: string, tongue: Tongue, isWhole = false): string => { const what = goesOut(partOf(words, who), tongue, isWhole); return tongue === 'vi' ? `[curious] Nói ${who}: ${what} nhé?` : `[curious] Shall I tell ${who}: ${what}?` }
/** What the model hands over, as code asks it: always with the name, and with all that goes (offerMark.ts). [asks]: it is a question to that agent. */
export function offerSaid(who: string, words: string, tongue: Tongue, asks = words.trim().endsWith('?')): string {
  const what = goesOut(partOf(words, who), tongue, true), isOne = sentences(words).length < 2
  if (asks) return tongue === 'vi' ? `[curious] Hỏi ${who} ‘${what}’ nhé?` : `[curious] Should I ask ${who}, ‘${what}’?`
  if (tongue === 'vi') return `[curious] Bảo ${who} ${isOne ? what : `‘${what}’`} nhé?`
  return isOne && ORDERS.test(plain(words)) ? `[curious] Should I tell ${who} to ${what}?` : `[curious] Should I tell ${who}, ‘${what}’?`
}
const TOLD = /^[^?]*?(?<!\p{L})(?:asks|asked|said|says|wrote|writes|hỏi|nói|viết)\s*:\s*/iu
/** What an agent asks, told with its name. The mark stands last: by it all that hears a question knows one. */
export const asksSaid = (who: string, question: string, tongue: Tongue): string => `[curious] ${who} ${tongue === 'vi' ? 'hỏi' : 'asks,'} ‘${question.replace(TOLD, '').replace(INSIDE, (first) => first.toLowerCase()).replace(/\?+$/u, '')}’?`
/** The model would tell [who] something, and handed over nothing that a yes could be to. */
export const whatSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `[curious] Nhắn gì cho ${who}?` : `[curious] What should I tell ${who}?`
export const ORDERS = /^(?:add|allow|ask|begin|book|bring|build|buy|cancel|change|check|clean|clear|close|continue|copy|cut|delay|delete|deploy|do|double|drop|empty|finish|fix|get|give|go|hold|keep|leave|let|look|make|merge|move|open|order|pause|pay|pick|play|post|publish|pull|push|put|raise|release|remove|rename|replace|restart|run|save|send|set|share|ship|show|sign|skip|start|stay|stop|swap|switch|take|tell|test|throw|try|turn|use|wipe|wait|write)(?= |$)/i
/** It says what is done, and not which one: "keep it closed", and not "Monday". */
export const startsDoing = (option: string, tongue: Tongue): boolean => (tongue === 'vi' ? DOING_VI.has(plain(option).split(' ')[0]!) : ORDERS.test(option) || ((TO_A_THING.test(option) || PARTS.test(option)) && !BEFORE_ONE.test(option) && !LETTERED.test(option)))
/** "Carry on", "wrap up", and not "black on white". */
const PARTS = /^\p{L}+ (?:on|off|up|down|out|over|back)$/iu
/** "Widen the margin", "clear them": what stands before a thing is what is done with it, but for "only the front" and "with the photos". */
const TO_A_THING = /^\p{L}+ (?:it|them|the|a|an|both|all|that|this|these|those|my|our|your|its|their|everything|nothing|each|any|another)(?= |$)/iu
/** "Draft A", "Plan B": one of several, by its letter. */
const LETTERED = /^\p{L}+ \p{Lu}$/u
const BEFORE_ONE = /^(?:only|just|even|not|all|both|half|most|some|either|neither|the|a|an|this|that|these|those|yes|no|in|on|at|by|for|from|to|of|off|out|up|down|over|under|through|throughout|round|around|across|along|past|above|below|into|onto|against|via|per|with|without|within|before|after|until|during|between|behind|beside|as|like|than|then|and|or|but|if|when|once|because|maybe|first|last|next|now|later|every|one|two|three)(?= )/iu
const DOING_VI = new Set([...DOES_VI, ...'đợi chờ khoan hoãn ngưng tắt bật nghỉ đi chuyển dời nhắc hỏi kiểm chạy'.split(' ')])
/** As it stands within a sentence. */
export const inSentence = (option: string): string => (A_DAY.test(option) ? option : option.replace(INSIDE, (first) => first.toLowerCase()))
const A_DAY = /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|January|February|March|April|May|June|July|August|September|October|November|December|Chief)(?=\W|$)/u
/** Chief's own view, by code: what it would pick, and why. Both were written as the decision was opened. Undefined when they are in
 *  another language than theirs. */
export function viewSaid(d: { options: string[]; pick: number; why: string }, tongue: Tongue): string | undefined {
  // An option may be in their own voice: "I'll add the key tonight".
  const option = bareOption(d.options[d.pick]!).replace(/^(?:(?:I|we)(?:['’]ll| will|['’]d| would| can)|let me|let['’]s|(?:tôi|anh|em|chị|mình) sẽ|để (?:tôi|anh|em|chị|mình))\s+(?=\S)/iu, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase()), why = d.why.trim().replace(/([^.!?…])$/, '$1.')
  if (!option || option.length > 80 || why.length > 120 || tongueOf(option) !== tongue || (why && tongueOf(why) !== tongue)) return undefined
  const said = option.replace(INSIDE, (first) => first.toLowerCase())
  return `[calm] ${tongue === 'vi' ? 'Nên ' : `I'd ${ORDERS.test(option) ? '' : 'go with '}`}${said}.${why && ` ${why}`}`
}
/** Why Chief would do it, where only the model of their own picked that (own.ts): it gives no reason, and none is made up. */
export const BY_THEIRS: Record<Tongue, string> = { en: '[calm] It goes by what you chose before, with ones like it.', vi: '[calm] Dựa theo những lần trước, với việc giống vậy.' }
/** Why they are asked, by code, from what was written as it was opened: why it is theirs, and the question again, or [ofView] why Chief
 *  would pick what it just said. Undefined where that is in another language, or they have heard it: [before] is what Chief said last. */
export function whySaid(d: { because?: string; why: string; spoken: string }, ofView: boolean, tongue: Tongue, before = ''): string | undefined {
  if (ofView && !d.why) return BY_THEIRS[tongue]
  const reason = (ofView ? d.why : d.because ?? '').trim().replace(/([^.!?…])$/, '$1.')
  if (!reason || reason.length > 100 || tongueOf(reason, tongue) !== tongue || (ofView && plain(before).includes(plain(reason)))) return undefined
  const asks = ofView ? '' : questionsIn(d.spoken)
  return `[calm] ${[reason, tongueOf(asks, tongue) === tongue ? asks : ''].filter(Boolean).join(' ')}`
}
const OFFERS = /\b(?:shall|should|can|could|want me to|like me to) (?:I )?(?:go (?:and )?)?ask\b|(?:^|[^\p{L}])hỏi (?=.*(?:nhé|nha|không|chứ)\?$)/iu
const LATER = /\b(?:later|(?:put|leave) (?:it|this|that) (?:off|for|until|till)|come back to (?:it|this)|another time)\b|(?:để sau|nhắc lại sau|lát nữa|hoãn|để mai|khi khác)/iu
/** [question] offers to put a decision off, and nothing else. */
export const offersLater = (question: string): boolean => LATER.test(question) && takesYes(question)
/** [question] offers to ask an agent. */
const TELLS_WHOM = /(?:\b(?:(?:shall|should|can|could|may) I|(?:do you )?want me to|(?:would|do) you like me to) (?:tell|ask) |\b(?:do|would) you (?:want|like) (?=\S+(?: \S+){0,3} to )|(?:^|[^\p{L}])(?:bảo|nói với|nhắn) )(.+?)\?$/iu
/** [question] has an agent do something. Where it does not say what ("shall I ask Docs to send it?"), no words of theirs from before stand for that. */
export const hasThemDo = (question: string): boolean => /\bask (?:\S+ ){1,4}to \S/iu.test(question)
/** Behind a dash, and in "or do you want to look first?" or "and tell Docs to wait", Chief speaks to the person: no order of theirs, and an agent had it. */
const TO_THEM = /\s[—–-]\s|—|[,;] (?:or|hay|hoặc)(?= )|[,;] (?:(?:and|then|and then|rồi|và|còn) )?(?:tell|ask|bảo|nhắn|nói với) /iu
/** "Do you want Docs told anything?", "có muốn bảo Docs làm gì không?": a yes to that says nothing of what. "See where it broke" does. */
const IS_OPEN = /^(?:to )?(?:\p{L}+ )?(?:anything|something|something else|anything else)$|^(?!.*(?:^| )(?:xem|hỏi|tìm|biết|kiểm tra)(?= )).*(?:^| )(?:gì|nào|ai|đâu|sao)(?: (?:khác|thêm|nữa|cả))*$/iu
/** A word for what was spoken of before: who was not there does not know what it is. */
const POINTS = /(?:^| )(?:it|that|this|them|those|these|nó|đó|này|kia|ấy)(?= |$|['’])/iu
/** "It would be good if ...", "it looks like ...", "it's time to ...": this "it" is for nothing that was spoken of. */
const EMPTY_IT = /(?:^| )it(?:['’](?:s|d|ll)| (?:is|was|would|will|might|may))(?: (?:be|not|really|also|much|very|so|about))*(?: (?:good|nice|great|better|best|lovely|helpful|useful|important)(?: if| that| to(?! go(?: |$)))| time to)(?= )|(?:^| )it (?:looks|seems|feels|sounds) (?:like|as if|that)(?= (?!an? ))/iu
/** "That button on the site", "cái nút đó ở trang đầu": said with where it is, which finds it. */
const NO_THING = '(?!(?:and|or|to|up|down|off|out|away|back|over|in|on|at|now|then|again) )', NO_TIME = '(?!(?:the |a |an )?(?:it|that|this|them|once|noon|midnight|night|morning|evening|afternoon|weekend|week|month|end|meantime|minute|hour|\\p{L}+day)(?= |$)|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?= |$))'
const PLACED = new RegExp(`(?:^| )(?:that|this|those|these)(?: ${NO_THING}\\p{L}+){1,2} (?:on|in|at|under|above|below|behind|beside|near) ${NO_TIME}\\p{L}+|(?:^| )(?:cái|con|tấm|mấy|những|các)(?: \\p{L}+){1,3}? (?:đó|này|kia|ấy) (?:ở|trên|dưới|trong|cạnh) (?!(?:đó|này|kia|đây|sáng|trưa|chiều|tối|đêm|tuần|tháng|ngày|hôm|lúc)(?= |$))\\p{L}+`, 'iu')
/** What Chief asks to tell, and whom ([names]), of "Shall I tell Shop to add the cake?": the model's own question, which says all that would go.
 *  [isPointing]: it says so only by what was spoken of ("add it now"). Undefined where it names more than one, or nobody. */
export function tellAsked(question: string, names: string[]): { name: string; words: string; isPointing?: true } | undefined {
  const rest = TELLS_WHOM.exec(question.trim())?.[1]
  if (rest === undefined) return undefined
  const name = names.filter((one) => rest.toLowerCase().startsWith(`${one.toLowerCase()} `) || rest.toLowerCase().startsWith(`${one.toLowerCase()}:`)).sort((a, b) => b.length - a.length)[0]
  if (name === undefined) return undefined
  // "I almost told Shop to rest: do you want Shop told to rest?" In two clauses of one agent only the last one asks.
  const last = /[,;:—–-]\s+(?!.*[,;:—–-]\s)(.+)$/u.exec(question)?.[1], asked = last === undefined ? undefined : tellAsked(last, names)
  // "Shall I tell Shop to wait, or shall I tell Shop to go on with it?" A yes says neither.
  if (asked && /^(?:or|hay|hoặc) /iu.test(last!)) return undefined
  if (asked?.name === name) return asked
  if (TO_THEM.test(rest)) return undefined
  const isVi = !/ (?:tell|ask) /iu.test(question), after = rest.slice(name.length)
  // "Shall I ask Mail about the demo?" asks something of it, in their words (offersToAsk).
  if (!isVi && !/^(?: to |: ?)/u.test(after)) return undefined
  const words = after.replace(/^(?: to |: ?| )/u, '').replace(/,? (?:(?:được|đúng|phải|thật) không|luôn nhé|nhé|nha|không|chứ|hả|à)$/iu, '').trim()
  if (words.split(' ').length < 2 || IS_OPEN.test(words) || /^(?:and|or|và|hay|hoặc|với) /iu.test(words)) return undefined
  return { name, words: words.replace(/^\p{Ll}/u, (first) => first.toUpperCase()), ...(POINTS.test(words.replace(EMPTY_IT, '').replace(PLACED, '')) && { isPointing: true as const }) }
}
export const offersToAsk = (question: string): boolean => OFFERS.test(question)
const WHAT = "(?:that|this|it|those|these|them)(?: (?:one|all))?", WOULD = '(?:(?:shall|should|can|could|may) i|(?:do you )?want me to|(?:would|do) you (?:like|want) me to)'
const LOOSELY = [
  `${WOULD} (?:just )?(?:pass|send|hand|forward|give|take|relay|mention|say|bring) ${WHAT}(?: (?:on|along|over|up))? to @`, `${WOULD} (?:just )?(?:pass|hand|forward) (?:on|along|over) ${WHAT} to @`,
  `${WOULD} (?:just )?(?:tell|let|give) @(?: know)?(?: (?:that|this|it|so|(?:about|of) ${WHAT}))?`, `(?:is|was) ${WHAT} (?:something |one |meant |a job |a thing )?for @(?: to (?:know|do|see|hear))?`,
  '(?:(?:em|tôi|mình|để em) )?(?:có (?:muốn|cần|nên) )?(?:(?:em|tôi|mình) )?(?:chuyển|nhắn|gửi|báo|nói|kể)(?: lại)?(?: (?:chuyện|điều|việc|ý|cái|lời|câu|câu hỏi))?(?: (?:đó|này|ấy|kia))?(?: lại)? (?:cho|với|tới|đến) @(?: (?:biết|hay|nghe))?(?: (?:chuyện|điều|việc|về chuyện) (?:đó|này|ấy))?',
  '(?:(?:em|tôi|mình|để em) )?(?:có (?:muốn|cần|nên) )?(?:(?:em|tôi|mình) )?(?:nhắn|báo|bảo)(?: cho)? @(?: (?:biết|hay|nghe))?(?: (?:(?:về )?(?:chuyện|điều|việc) )?(?:đó|này|ấy))?', '(?:chuyện|điều|việc|cái) (?:đó|này|ấy) (?:là )?(?:cho|dành cho|của) @',
].map((one) => new RegExp(`^(?:(?:so|and|okay|then|well|vậy|thế|rồi) )?${one}(?: (?:then|now|please|for you|luôn|nhé|nha|không|chứ|hả|à|phải không|đúng không|được không))*$`, 'u'))
/** [question] offers to tell [name] what they had said, and does not say what: "Shall I pass that on to Shop?", "Is that something for Shop?" */
export const passesOn = (question: string, name: string): boolean => LOOSELY.some((one) => one.test(` ${plain(question)} `.replace(` ${plain(name)} `, ' @ ').trim()))
const MEANING = /\b(?:which|(?:you|that) mean|did you say|what was that|catch (?:that|it)|(?:say|tell me) (?:it|that) (?:again|once more))\b|(?:^|[^\p{L}])(?:(?:cái|bên|con|người) nào|ý (?:là|bạn|anh|chị|em)|nói lại|(?:chưa|không) (?:nghe|rõ|hiểu)|nghe (?:chưa|không))(?=$|[^\p{L}])/iu
const DOES = /\b(?:shall|should|can|could|may) (?:I|we)\b|\b(?:want|like) me to\b|(?:^|[^\p{L}])(?:nhé|nha)\?$/iu
/** [question] asks only what they meant: "Which one, the door or the lamp?" What it offers to do for them is an answer to them. */
export const asksMeaning = (question: string): boolean => MEANING.test(question) && !DOES.test(question)
const UNSEEN = /^(?:(?:I|we) (?:have not|haven['’]t|have) (?:seen|heard|read) (?:anything|nothing)|(?:nobody|no one) has (?:said|told|written)|(?:em |tôi |mình )?(?:chưa|không) (?:thấy|nghe) (?:gì|ai|có gì)|chưa (?:có )?ai (?:nói|báo|viết))/iu
/** [text] is that nobody has said it, and asks nothing. */
export const saysUnseen = (text: string): boolean => UNSEEN.test(text) && !text.includes('?')

/** How work stands, told to its owner in the words of those who build it: what is wrong with that. */
export function notPlain(text: string, heard: string): string | undefined {
  const builders = buildersWords(text, heard)
  return builders.length ? `They do not know what ${builders.slice(0, 3).map((word) => `"${word}"`).join(', ')} means.` : undefined
}
/** Its sentences that are plain, if any is; else all of them, when nothing was said yet. */
export function plainest(text: string, heard: string, said = ''): string {
  const plain = sentences(text).filter((one) => !buildersWords(one, heard).length).join(' ')
  return plain || (said ? '' : text)
}
/** Those of its sentences that are in their language. */
export const inTongue = (text: string, tongue: Tongue): string => sentences(text).filter((one) => !wrongTongue(one, tongue)).join(' ')
/** All that [text] tells beside its question was in [heard] already, or it tells nothing. */
export const tellsNothingNew = (text: string, heard: string, alike: (a: string, b: string) => number, most: number): boolean => sentences(text).filter((one) => !one.endsWith('?')).every((one) => saysAgain(one, heard, alike, most))
/** One of the sentences of [text] is [one] again, or nearly. */
export const saysAgain = (one: string, text: string, alike: (a: string, b: string) => number, most: number): boolean => sentences(text).some((other) => alike(other, one) >= most)

/** One agent in a sentence of code's own, when the model's does not come at once: [words] is the last thing it wrote. */
export function glanceSaid({ name, state, at, words }: { name: string; state: ChiefState; at: string; words: string }, tongue: Tongue): string {
  const first = sentences(sayable(words, 400))[0] ?? ''
  const said = first.length <= 130 ? first : `${first.slice(0, 129).replace(/\s+\S*$/, '')}…`
  const told = said && !/[.!?…]$/.test(said) ? `${said}.` : said
  if (tongue === 'vi') {
    const is = state === 'working' ? `${name} đang làm.` : state === 'failed' ? `${name} dừng vì lỗi.` : state === 'idle' || state === 'asking' ? `${name} xong lúc ${clock(at)}.` : `${name} đã đóng.`
    return told ? `${is} Lần cuối nó viết: ${told}` : is
  }
  const is = state === 'working' ? `${name} is at work.` : state === 'failed' ? `${name} stopped on a failure.` : state === 'idle' || state === 'asking' ? `${name} finished at ${clock(at)}.` : `${name} is closed.`
  return told ? `${is} It last said: ${told}` : is
}

/** What was answered while they were away to what they had asked for themselves: [says], in the agent's own words, or what it is about. */
export function answersSaid(all: Array<{ who: string; asked: string; says?: string; isDone?: boolean }>, tongue: Tongue): string {
  const isVi = tongue === 'vi'
  return all.slice(0, 2).map(({ who, asked, says, isDone }) => says ? `${who} ${isVi ? 'báo' : 'says'}: ${says}.` : `${who} ${isDone ? isVi ? 'làm xong việc này' : 'is done with this' : isVi ? 'đã dừng ở việc này' : 'has stopped on this'}: ${asked}.`).join(' ')
}
/** What is said when there is no answer to give. */
export const SAID = {
  notIn: { en: 'I only got part of that. Could you say the whole message again?', vi: 'Mới nghe được một phần. Nói lại cả câu giúp nhé?' },
  ...AWAY, ...SHORT,
  noDecision: { en: "I couldn't find a decision on that.", vi: 'Chưa tìm thấy quyết định nào về việc đó.' },
  oneDecision: { en: "That's the only decision I found.", vi: 'Đó là quyết định duy nhất về việc này.' },
  chose: { en: 'You chose {option}.', vi: 'Đã chọn {option}.' },
  choseAgain: { en: 'You chose {option} both times.', vi: 'Cả hai lần đều chọn {option}.' },
  choseEachTime: { en: 'You chose {option} every time.', vi: 'Lần nào cũng chọn {option}.' },
  changedChoice: { en: 'You switched from {was} to {option}.', vi: 'Đã đổi từ {was} sang {option}.' },
  noChangeToday: { en: "I couldn't find a change of mind today.", vi: 'Hôm nay chưa thấy đổi ý về việc nào.' },
  noApproval: { en: 'I found no approval.', vi: 'Chưa thấy lời duyệt nào.' },
  askedToRemind: { en: 'You said, “{words}”', vi: 'Đã dặn: “{words}”' },
  approvedAt: { en: 'You said yes {when}.', vi: 'Đã đồng ý {when}.' },
  cancelledAt: { en: 'You cancelled it {when}.', vi: 'Đã hủy {when}.' },
  gaveReason: { en: 'You said {reason}.', vi: 'Lý do lúc đó là {reason}.' },
  ruleLasting: { en: 'Got it. From now on, ', vi: 'Đã rõ. Từ nay, ' },
  ruleTimed: { en: 'Got it. ', vi: 'Đã rõ. ' },
  ruleUntil: { en: ' until ', vi: ' đến ' },
  noDeploys: { en: 'No deploys', vi: 'Không deploy' },
  ruleHowLong: { en: 'How long should I keep that rule?', vi: 'Giữ quy tắc này đến khi nào?' },
  ruleDay: { en: 'Until {day} starts or until {day} ends?', vi: 'Đến đầu {day} hay hết {day}?' },
  ruleNone: { en: 'Nothing kept.', vi: 'Không lưu quy tắc nào.' },
  ruleSame: { en: 'Nothing changed.', vi: 'Vẫn như cũ.' },
  ruleDropped: { en: 'I dropped that rule.', vi: 'Đã bỏ quy tắc đó.' },
  ruleNoExpiry: { en: 'No rules have expired.', vi: 'Chưa có quy tắc nào hết hạn.' },
  /** To "Take your time.", while it reads the agents of somebody new. */
  reads: { en: "[cheerful] I'm on it.", vi: '[cheerful] Đang đọc đây.' },
  speaksUp: { en: 'I speak up when something does.', vi: 'Có là báo ngay.' },
  /** There is no clock but for a question that waits. */
  noReminders: { en: "[sorry] I can't set reminders yet.", vi: '[sorry] Hiện chưa đặt được lời nhắc.' },
  cannot: { en: '[sorry] I cannot do that yet.', vi: '[sorry] Việc đó chưa làm được.' },
  unseen: { en: '[sorry] I have not seen anything about that.', vi: '[sorry] Chưa thấy gì về việc đó.' },
  noAnswer: { en: '[sorry] I have no answer to that.', vi: '[sorry] Câu này chưa trả lời được.' },
  /** Twice nothing could be made of what was heard, where others speak: they lead from here. */
  loud: { en: "[calm] It's too noisy for me to hear clearly. I'll pause here.", vi: '[calm] Ở đây ồn quá, nghe không rõ. Tạm dừng nhé.' },
  worksOn: { en: 'It works on meanwhile.', vi: 'Trong lúc đó nó vẫn làm tiếp.' },
  /** Behind a no with something else to it. */
  instead: { en: 'What should I say instead?', vi: 'Vậy nói sao?' },
  /** They asked for something, and nothing came of it. No word of sending: it may have been to hear something. */
  notDone: { en: "[sorry] That didn't work. Could you say it another way?", vi: '[sorry] Chưa làm được. Nói cách khác giúp nhé?' },
  /** An order longer than anybody follows by ear. */
  tooLong: { en: "[sorry] I can't read all of that back. Nothing sent. Could you shorten it?", vi: '[sorry] Lời nhắn dài quá, không đọc lại hết được. Chưa gửi gì cả. Nói ngắn hơn giúp nhé?' },
  /** Its agent would be asked for more than they heard, and that is too much to say back. */
  moreToIt: { en: "[calm] There's more to this idea than you've heard. I haven't sent it.", vi: '[calm] Ý này còn phần chưa đọc hết. Chưa gửi gì cả.' },
  elsewhere: { en: '[calm] You have answered that at your other computer.', vi: '[calm] Cái này đã trả lời ở máy kia rồi.' },
  changed: { en: '[calm] One of them has changed since. I sent nothing, and will ask you again.', vi: '[calm] Có một agent vừa đổi rồi. Chief chưa gửi gì, và sẽ hỏi lại.' },
  isNew: { en: '[cheerful] The new version is on.', vi: '[cheerful] Bản mới chạy rồi.' },
  isReady: { en: 'Ready when you are.', vi: 'Sẵn sàng nhé.' },
  whom: { en: '[curious] Who should I tell, and what should I say?', vi: '[curious] Nhắn cho ai, và nhắn gì?' },
  closed: { en: '[concerned] That agent is closed now. Nothing was sent.', vi: '[concerned] Agent đó đã đóng rồi. Chưa gửi gì cả.' },
  missing: { en: '[concerned] I need Claude Code on this computer to answer.', vi: '[concerned] Máy này cần có Claude Code thì mới trả lời được.' },
} as const satisfies Record<string, Record<Tongue, string>>
/** Whether it is still needed: "that" where they have just heard of it, else by its name. "Forget it." came six sentences after the question, and
 *  "So you don't need that one any more?" told them nothing of what they let go of (the walk, 2026-12-29). */
export const needlessSaid = (topic: string | undefined, tongue: Tongue): string => (topic === undefined ? SAID.needless[tongue] : tongue === 'vi' ? `[curious] ${topic}: không cần nữa, đúng không?` : `[curious] ${topic}: not needed any more?`)
/** Chief asks for their words again, and nothing else: whatever was asked before is not what a yes to this is to. "Which one is that?" "Say that
 *  once more?" "Okay." deleted a banner (2026-12-29). Half of what they said is asked for in the same words, and is still to what was asked before. */
export const asksThemAgain = (said: string): boolean => !asksHalf(said) && [SAID.sorry, SAID.unsent, SAID.whole, SAID.instead, SAID.tooLong, SAID.notDone].some((one) => Object.values(one).some((way) => said.endsWith(questionsIn(way.replace(/^\[\w+\] /, '')))))
/** Nothing but that Chief has heard it. */
export const isBareNoted = (said: string): boolean => /^(?:(?:ok|okay|got it|noted|understood|will do|duly noted|alright|all right|sure|i hear you|(?:đã )?(?:ghi nhận|rõ|hiểu|nghe)(?: rồi)?|được rồi|vâng|dạ|chief|nhé|nha|ạ) ?)+$/u.test(plain(said.replace(/\[\w+\] ?/g, '')))
/** Which one is before them, and whose it is. */
export const thatOneSaid = (who: string[], spoken: string, tongue: Tongue): string => (tongue === 'vi' ? `[calm] Của ${list(who, 'và')}: ${spoken}` : who.length > 1 ? `[calm] That's for ${list(who, 'and')}. ${spoken}` : `[calm] That's ${who[0]}'s. ${spoken}`)
/** Half of a limit: they hear which half. It ends as notIn does, so a yes to it sends nothing. */
export const halfHeard = (half: string, tongue: Tongue): string => {
  const words = half.replace(/[\s.!…,;]+$/u, ''), one = words.charAt(0).toLowerCase() + words.slice(1)
  const [first] = /^(?:and|but|only|except|unless|until|if|when|và|nhưng|chỉ|trừ|miễn|khi|nếu)(?=\P{L}|$)/iu.exec(one) ?? [], ask = sentences(SAID.notIn[tongue]).at(-1)!
  // Of "but only" and "but yes" nothing is worth saying back.
  if (first && !content(one).some((word) => !HEADS.has(word))) return `${first.charAt(0).toUpperCase()}${first.slice(1)} ${tongue !== 'vi' ? 'what' : first.toLowerCase() === 'và' ? 'gì nữa' : 'sao'}? ${ask}`
  return `${tongue === 'vi' ? 'Chỉ nghe được' : 'I only heard'}: ${one}. ${ask}`
}
/** They found no more of it: its last sentence, or the end of that, with what is missing. */
export const restSaid = (half: string, tongue: Tongue): string => {
  const words = (sentences(half).at(-1) ?? half).replace(/[\s.!…,;:?]+$/u, '').split(/\s+/), end = words.slice(-REST_WORDS).join(' ')
  return `[curious] ${end.charAt(0).toUpperCase()}${end.slice(1)}… ${tongue === 'vi' ? 'gì' : 'what'}?`
}
const REST_WORDS = 8
const HEADS = new Set(content('and but only except unless until if when yes và nhưng chỉ trừ miễn khi nếu ừ'))
/** Chief could not put all of what they said to them, and asked for it: no yes to that is one to what it had asked before. */
export const asksHalf = (said: string): boolean => Object.values(SAID.notIn).some((one) => said.endsWith(one)) || /… (?:what|gì)\?$/u.test(said) || /(?:^| )(?:(?:I only heard|Chỉ nghe được): |\p{Lu}\p{L}+ (?:what|sao|gì nữa)\? )/u.test(said) && asksWhole(said)
/** Chief asked for the whole of what they said once more. */
export const asksWhole = (said: string): boolean => [SAID.unsent, SAID.whole, SAID.notIn].flatMap((one) => Object.values(one)).some((one) => said.endsWith(sentences(one).at(-1)!))
/** Chief could not answer what they asked. */
export const hadNoAnswer = (said: string): boolean => Object.values(SAID.noAnswer).some((one) => said.endsWith(one.replace(/^\[\w+\] /, '')))
