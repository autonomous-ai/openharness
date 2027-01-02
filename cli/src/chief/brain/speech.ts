/**
 * What Chief may say aloud, and in which language. Whether an agent took the person's words is said here, from what the
 * delivery answered; a sentence of the model's that has them think so is taken out (claims.ts).
 */
import type { ChiefState, Decision, Over, Reader } from '../types.js'
import { FEELINGS } from './feeling.js'
import { blockedSaid, inApp } from '../blocked.js'
import { AWAY, SHORT } from '../standby.js'
import { usedUpTexts } from '../usedUp.js'
import { isNo, isYes, isGladYes, afterYes, NO_LIMIT, buildersWords, content, isYesOrNo, plain, tongueOf, onlyWhen, wrongTongue, type Tongue, isQuestion, shares } from './heard.js'
import { MASK, redact } from '../listen/redact.js'
import { literal } from './literal.js'
import { DOES_VI } from './words.js'
import { thenSaid, wasSaid } from './when.js'
import { withoutOffers } from './offerMark.js'

/** What came of words for one agent, with the name the person knows it by. */
export interface Told { who: string; ok: boolean; held?: boolean; asks?: true; unknown?: true; reason?: string; resting?: true; over?: Over; /** They answered a question of its. */ decision?: string; /** Whether its turn was stopped first (`Devices.send`). */ stop?: 'over' | 'on'; inApp?: string }

/** The capital a sentence begins with, where it goes on inside another. "I" keeps its own. */
export const INSIDE = /^(?!I(?:['’\s]|$))\p{Lu}(?=\p{Ll}|\s)/u
/** 16 s is the longest clip the Pro has room for: 14 of them at 15 letters a second, as check.ts counts what is spoken. */
export const MOST_LETTERS = 14 * 15

export const sentences = (text: string): string[] => text.match(/[^.!?…]+(?:[.!?…]+(?=\s|$)|[.!?…]+(?=\S)[^.!?…]*)*[.!?…]*/gu)?.map((one) => one.trim()).filter(Boolean) ?? []

/** What another Chief in the room takes for the answer of its own person, right after a question of its own. Two Pros in one office, 2026-12-29. */
const ANSWERS = 'yes|yep|yeah|no|nope|okay|ok|sure|all right|alright|exactly|correct|absolutely|definitely|indeed|agreed|go ahead|mhm|not yet|not now|later'
  + '|có|không|ừ|ừm|ờ|được|dạ|vâng|rồi|oke|đúng|chuẩn|chính xác|chưa|xong|đồng ý|để sau|không (?:cần|sao|phải)'
const IN_FRONT = new RegExp(`(^|[.!?…]\\s+)((?:\\[\\w+\\]\\s*)?)(?:(?:${ANSWERS})(?:,? (?:then|chief|rồi|vậy|thế|đâu|nhé|nha|ạ))*(?:\\s*[,;:–—]\\s*|[.!…]+\\s+))+(?!(?:(?:then|chief|rồi|vậy|thế|đâu|nhé|nha|ạ)[\\s,.!…]*)+$)(?![\\s\\d])(\\p{L})`, 'giu')
/** [said] with none of these in front of a sentence of it: "No, that one still waits.", "Not yet. It waits for you." No other
 *  Chief sends it as an answer. Where it is the answer to what they asked it comes back at the voice (withYes). What is nothing but such a word stays: there is a sentence to be found for that (standby.ts). */
export const withoutAnswer = (said: string): string => said.replace(IN_FRONT, (_, before: string, mark: string, first: string) => before + mark + first.toUpperCase())
const YES_OR_NO = /^(?:yes|yep|yeah|no|nope|not yet|exactly|correct|(?:(?:dạ|vâng)[ ,]+)?(?:có|không|chưa|rồi|đúng|xong|được)(?: (?:rồi|đâu|ạ|nhé|nha))*)(?=[\s,;:.!…–—])/iu
/** A sentence [as] code has it, and as the model wrote it [with] its yes or no in front. */
export interface Fronted { as: string; with: string }
/** To "Is it live?" the yes or the no is the answer: "No, it ships Friday." had been heard as "It ships Friday." */
export function yesInFront(said: string): Fronted | undefined {
  const text = said.replace(/^\s*(?:\[\w+\]\s*)*/u, ''), [front] = text.matchAll(IN_FRONT), [first] = sentences(withoutAnswer(text))
  return front?.index === 0 && first && YES_OR_NO.test(text) ? { as: first, with: front[0] + first.slice(front[3]!.length) } : undefined
}
/** [text] with that word where it stood, if it still begins with that sentence. */
export const withYes = (text: string, front?: Fronted): string => {
  const mark = /^\s*(?:\[\w+\]\s*)*/u.exec(text)![0], rest = text.slice(mark.length)
  return front && rest.startsWith(front.as) ? mark + front.with + rest.slice(front.as.length) : text
}
/** It is nothing but such words. */
export const isAnswerAlone = (said: string): boolean => /\p{L}/u.test(said) && withoutAnswer(`${said.replace(/[\s.!…]+$/u, '')}. a`) === 'A'

/** What only a computer calls a thing: groups of letters and digits held together (pump-7b2d, SN-2024-0012, e2:e0:00:0c), a
 *  long number, a hash. A model or a version (claude-opus-5-6, UTF-8) is not one. */
const ID = /\b(?:(?:[\p{L}\p{N}]+[-_:])+(?:[\p{L}\p{N}]*\d[\p{L}\p{N}]*\p{L}[\p{L}\p{N}]*|\p{L}[\p{L}\p{N}]*\d[\p{L}\p{N}]{2,}|\d{3,})(?:[-_:][\p{L}\p{N}]+)*|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}|\d{7,})\b/giu
const nameless = (id: string): string => { const kind = /^\p{L}{3,}(?=[-_:])/u.exec(id)?.[0]; return kind ? `one ${kind}` : '' }

/** [text] masked, and what is hidden said in words: the voice drops what stands in brackets, and nothing would be heard or shown there. */
export function hiddenSaid(text: string): string {
  const masked = redact(text)
  if (!masked.includes(MASK)) return text
  const isVi = tongueOf(masked) === 'vi'
  return masked.replace(/(^|\s)(là|is|was|are|be)\s\[secret\]/giu, (_, before: string, is: string) => `${before}${/^là$/iu.test(is) ? 'đã giấu' : `${is} hidden`}`)
    .replaceAll(MASK, isVi ? 'một mã đã giấu' : 'a hidden one')
}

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
  // What they are asked is what they answer: the rest is cut before it.
  const all = sentences(bare), { needs, more } = askedIn(all), kept = new Set(fitting(all, [...needs, ...more], most))
  for (const i of all.keys()) {
    if (kept.has(i)) continue
    if (lengthOf(all, [...kept, i]) > most) break
    kept.add(i)
  }
  return all.filter((_, i) => kept.has(i)).join(' ') || `${bare.slice(0, most - 1).replace(/\s+\S*$/, '')}…`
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

/** It has written the first word of what they hear. How it is said ("[warm]") is none. */
export function hasWord(wrote: string): boolean {
  const text = inMarks(withoutOffers(wrote)).replace(NAMES_MARKS, ' '), said = isFelt(text) ? text : /<\s*say\s*>((?:(?!<\s*say\s*>)[^])*)$/iu.exec(text)?.[1] ?? ''
  return /[\p{L}\p{N}]/u.test(said.replace(/\[[^\]]*(?:\]|$)|<[^>]*(?:>|$)/gu, ''))
}

/** What they listen to: a sentence, two at most, and about so many letters together. More only when they ask for more. */
export const FEW = { sentences: 2, letters: 110 }
export const MORE = { sentences: 4, letters: MOST_LETTERS }
/** It tells of a question without a mark: "Pottery asks whether to fire clay or glass." */
const TELLS_ASK = /(?:^|[^\p{L}])(?:asks?|is asking|wants? to know|needs? (?:your|you to|an answer)|waits? for (?:your|an) (?:answer|word)|hỏi|muốn biết|(?:cần|chờ|đợi) (?:anh|chị|bạn|em|câu trả lời))(?![\p{L}])/iu
const TIME = /\d{1,2}(?::\d\d| ?[ap]\.?m\b|h\d*| giờ)|\b(?:noon|midnight|tonight|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|o['’]clock|minutes?|hours?|(?:by|at|before|until|till) (?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))\b|(?:^|[^\p{L}])(?:giờ|phút|trưa|tối nay|chiều nay|hôm nay|ngày mai|mai|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật)(?![\p{L}])/iu
/** Until when, and what happens then: the one with a time, the other without. */
const UNTIL = /\b(?:by|before|until|till|deadline|within|needs?|goes? with|or (?:it|they|he|she|i|we)(?:['’]ll| will)?)\b|(?:^|[^\p{L}])(?:trước|hạn|chậm nhất|muộn nhất|đến|tới|cần)(?![\p{L}])/iu
const ELSE = /\b(?:otherwise|without (?:an|your) answer|with no answer|if (?:you|i|it) (?:don['’]t|do not|say nothing|hear(?:s)? nothing))\b|(?:^|[^\p{L}])(?:nếu không|không thì|nếu anh không|nếu chị không)(?![\p{L}])/iu
const WHICH = /\bwhich\b|(?<!(?:thế|khi|lúc|chừng) )(?<![\p{L}])nào(?![\p{L}])/iu, CHOICES = /\b(?:or|either|between)\b|(?:^|[^\p{L}])(?:hay|hoặc|giữa)(?![\p{L}])/iu, TWO = /\b(?:and|or|while|but|between)\b|(?:^|[^\p{L}])(?:và|còn|hay|hoặc|giữa|nhưng)(?![\p{L}])/iu
/** Which of [all] are what they are asked, until when, and what there is to choose, the most needed first: what stands beside them goes before any of these. [more]: the other questions. */
function askedIn(all: string[]): { needs: number[]; more: number[] } {
  const isTime = (one: string): boolean => TIME.test(one) && UNTIL.test(one), keys = [...all.keys()], marked = keys.filter((i) => all[i]!.endsWith('?'))
  // Told with no mark it is one where its time stands with it: a list of all that waits is no question.
  const at = marked.at(-1) ?? keys.findLast((i) => TELLS_ASK.test(all[i]!) && !isTime(all[i]!) && all.slice(i + 1, i + 3).some((one) => isTime(one) || ELSE.test(one))) ?? keys.findLast((i) => TELLS_ASK.test(all[i]!) && isTime(all[i]!))
  if (at === undefined) return { needs: [], more: [] }
  // Elsewhere a time is of something else: "The release goes out by noon. Shall I tell Docs?".
  const asks = marked.length ? marked : [at]
  const until = keys.filter((i) => i !== at && !marked.includes(i) && (ELSE.test(all[i]!) || (isTime(all[i]!) && (TELLS_ASK.test(all[i]!) || asks.some((one) => i > one && i <= one + 2)))))
  // "Which should it fire?" is nothing without the sentence beside it that names the two.
  const names = marked.some((i) => WHICH.test(all[i]!)) && !marked.some((i) => CHOICES.test(all[i]!)) ? [at - 1, at + 1].find((i) => all[i] !== undefined && !until.includes(i) && !marked.includes(i) && TWO.test(all[i]!)) : undefined
  return { needs: [at, ...until, ...(names === undefined ? [] : [names])], more: marked.slice(0, -1) }
}
const lengthOf = (all: string[], some: Iterable<number>): number => [...some].reduce((sum, i) => sum + all[i]!.length + 1, -1)
/** Those of [needs] that fit in [most] letters. */
const fitting = (all: string[], needs: number[], most: number): number[] => needs.reduce<number[]>((kept, i) => (lengthOf(all, [...kept, i]) <= most ? [...kept, i] : kept), [])
/** What of [text] is said after [said]: what it asks them, whole, its first sentence, and others while there is room. [clip]: as much as there is room for at all. */
export function few(text: string, most: { sentences: number; letters: number; clip?: number }, said = ''): string {
  const before = sentences(said), all = sentences(text).filter((one) => !before.includes(one)), room = (most.clip ?? MOST_LETTERS) - (said ? said.length + 1 : 0)
  const asked = askedIn([...before, ...all]), ofAll = (some: number[]): number[] => some.map((i) => i - before.length).filter((i) => i >= 0), needs = ofAll(asked.needs), first = before.length || !all.length ? [] : [0]
  // The question itself is heard however long it is, and so is an answer with nothing but that behind it. Else what answers them comes before their other questions.
  const kept = new Set([...needs.slice(0, 1), ...(needs.length < 2 && !asked.more.length ? first : []), ...fitting(all, [...new Set([...needs, ...first, ...ofAll(asked.more)])], room)])
  let count = before.length + (needs.length ? 1 : 0) + (first.length && kept.has(0) && !needs.includes(0) ? 1 : 0), letters = said.length + Math.max(0, lengthOf(all, kept))
  for (const [i, one] of all.entries()) {
    if (kept.has(i)) continue
    if (count >= most.sentences || letters + one.length + 1 > most.letters) break
    kept.add(i)
    count++
    letters += one.length + 1
  }
  return all.filter((_, i) => kept.has(i)).join(' ')
}

/** "I'll remind you at nine", "I'll bring it back in two hours", "chín giờ em sẽ nhắc anh": only code can, of a question that waits. */
const REMINDER_SAID = /(?:^|[^\p{L}])(?:(?:i|we)(?:['’]ll| will|['’]m going to| can|['’]ve| have) (?:\p{L}+ )?(?:remind|wake|reminded|ask you again|bring (?:it|that|this|them) (?:back|up)|set (?:a|an|the|your|that) (?:reminder|timer|alarm))|(?:reminder|timer|alarm)(?:['’]s| is)? set|(?:em|mình|chief|tôi) (?:sẽ |đã đặt )?nhắc (?:anh|chị|bạn|hẹn|nhé|nha|lại)|sẽ nhắc(?=[\s.!…]*$))(?![\p{L}])/iu
const SPEAKS_OF_REMINDING = /(?:^|[^\p{L}])(?:remind(?:er|ing)?|wake|alarm|timer|forget|nhắc|quên|báo thức|hẹn giờ)(?![\p{L}])/iu, ASKS_THEN = /(?:^|[^\p{L}])(?:hỏi lại|(?:sẽ|em|mình|tôi|chief) (?:sẽ )?hỏi (?:anh|chị|bạn|em)|(?:i|we)(?:['’]ll| will) (?:ask|check|come back))(?![\p{L}])/iu, DENIES = /(?:can(?:no|['’])t|not|no|chưa|không)(?![\p{L}])/iu
/** [heard]: what they said, of which nobody is named. "Mười phút nữa nhắc nha." to a wish to be reminded promises it as well. */
export const promisesReminder = (said: string, heard = ''): boolean => sentences(said).some((one) => !one.endsWith('?')
  && (REMINDER_SAID.test(one) || (SPEAKS_OF_REMINDING.test(heard) && (ASKS_THEN.test(one) || (SPEAKS_OF_REMINDING.test(one) && !DENIES.test(one))))))
const OFFERS_TO_DO = /^(?:\[\w+\] )?(?:(?:should|shall|may|can|could) (?:i|we)|(?:do|would) you (?:want|like) me to|want me to|(?:để )?(?:hỏi|nhắn|báo|nhắc|bảo) )/iu
/** The model offers to do something, though it names nobody: "Should I ask it why?" */
export const offersToDo = (one: string): boolean => one.endsWith('?') && OFFERS_TO_DO.test(one)
/** Only what [text] asks them. */
export const questionsIn = (text: string): string => sentences(text).filter((one) => one.endsWith('?')).join(' ')

/** Two of one agent are named once: "Shop's questions". */
export const eachOnce = (topics: readonly string[]): string[] => [...new Set(topics)].map((one) => (topics.filter((other) => other === one).length > 1 ? one.replace(/(?<=['’]s question)$/u, 's').replace(/^câu hỏi của /u, 'các câu hỏi của ') : one))
export const list = (names: string[], and: string): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`
const some = (names: string[], and: string, others: (n: number) => string): string =>
  names.length <= 3 ? list(names, and) : `${names.slice(0, 2).join(', ')} ${and} ${others(names.length - 2)}`

/** A few ways to say that an agent has it: the same word every time is dull. "On its way" is said of what nobody has yet. */
const WENT_TO: Record<Tongue, Array<(who: string) => string>> = {
  en: [(who) => `Sent to ${who}!`, (who) => `Done, it is with ${who}.`, (who) => `It is with ${who} now.`],
  vi: [(who) => `Gửi cho ${who} rồi nhé!`, (who) => `${who} nhận được rồi.`, (who) => `${who} có rồi nhé.`],
}
/** So many words of an answer are said whole. A longer one is on the screen, and none is cut: "Đổi thời gian chờ xuống năm, gửi cho …" was said of five seconds (2026-12-31).
 *  Vietnamese writes a word in two. */
const ANSWER_WORDS: Record<Tongue, number> = { en: 6, vi: 12 }
const LIMITED = /(?:^| )(?:but|only|except|nhưng|mà|chỉ|trừ)(?= |$)/u
/** Of whoever says it, or of what only they see: out of Chief's mouth it is another thing. */
const OF_THEIRS = /(?:^| )(?:i|we|(?<!the )us|me|my|mine|our|ours|let s|tôi|mình|tụi mình|anh|chị|em|con)(?= |$)|^(?:here|there|wait|hold on|this|that|these|those|send|sent|but|not (?:now|yet|today|tonight)|đây|đó|khoan|chờ|đợi|gửi|nhưng)(?= |$)/u
/** The answer that went, whole, with what and to whom: "Navy, sent to Shop." Undefined where it is long or has a limit, or its words say nothing by themselves, as a bare yes. */
export function answerSaid(went: string, to: string[], tongue: Tongue): string | undefined {
  const isVi = tongue === 'vi', who = some([...new Set(to)], isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`), said = bareOption(sayable(went, 1_000))
  if (!said || said.split(' ').length > ANSWER_WORDS[tongue] || plain(said) !== plain(bareOption(went)) || LIMITED.test(plain(said))) return undefined
  if (/[?"“”‘]/u.test(went) || isYesOrNo(said) || onlyWhen(said) || afterYes(said) !== said || OF_THEIRS.test(plain(said)) || tongueOf(said, tongue) !== tongue || redact(went) !== went) return undefined
  return isVi ? `${said}, gửi cho ${who} rồi.` : `${said}, sent to ${who}.`
}
/** Up to so many words of what went are said as they are; of a longer one what is beside the matter is left out. Vietnamese writes a word in two. */
const WENT_WORDS: Record<Tongue, number> = { en: 15, vi: 25 }
/** And no more than so many: about ten seconds. */
const WENT_MOST: Record<Tongue, number> = { en: 32, vi: 45 }
const COURTESY = /(?:^|[,\s]+)(?:please|kindly|just|thanks|thank you|if (?:you can|possible)|when you (?:can|get a chance|have a moment)|for me|giúp (?:anh|chị|em|mình|tôi)|làm ơn|cảm ơn|nếu được)(?=[\s,.!?]|$)/giu
/** Why they want it. Where a time or a number is in it, it is of the matter. */
const REASON = /^(?:because|since|as (?:it|the|we|i|they)|so that|vì|tại vì|bởi vì|để cho)(?= )/iu
const OF_WHEN = /\d|(?:^| )(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight|morning|afternoon|evening|night|tonight|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|week|month|giờ|sáng|trưa|chiều|tối|mai|tuần|tháng|thứ)(?= |$)/u
/** What went and to whom, so that who hears a wrong one can take it back: "Told Shop: use navy." Of a longer one its beginning, and that there is more. Undefined where it cannot be said aloud. [isHeld]: a busy one gets it later. */
export function wentSaid(went: string, to: string[], tongue: Tongue, isHeld = false): string | undefined {
  const isVi = tongue === 'vi', who = some([...new Set(to)], isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`), said = sayable(unlabelled(went), 1_000).replace(/["“”]/gu, '').trim(), all = said.split(/\s+/u).filter(Boolean)
  if (!all.length || tongueOf(said, tongue) !== tongue || redact(went) !== went) return undefined
  const long = all.join(' '), parts = long.split(/(?<=[,.;!?…])\s+/u), count = (text: string): number => text.split(/\s+/u).filter(Boolean).length
  const matter = count(long) <= WENT_WORDS[tongue] ? long : parts.filter((one) => !REASON.test(one) || OF_WHEN.test(plain(one))).join(' ').replace(COURTESY, '').replace(/^[\s,]+/u, '').trim() || long
  // Whole parts of it, and never the beginning of one.
  const kept = matter.split(/(?<=[,.;!?…])\s+/u), isAll = count(matter) <= WENT_MOST[tongue] || kept.length === 1
  while (!isAll && kept.length > 1 && count(kept.join(' ')) > WENT_MOST[tongue]) kept.pop()
  const what = kept.join(' ').replace(INSIDE, (first) => first.toLowerCase()).replace(/[\s.,;:!?…]+$/u, '').replace(/[.!?…]+(?=\s)/gu, ',').replace(/, (?:And|Then|Also|Rồi|Xong|Và)(?= )/gu, (one) => one.toLowerCase())
  const isAsked = isQuestion(went), led = isHeld ? sendingSaid('busy', to, tongue).replace(/\.$/u, '') : `${isVi ? (isAsked ? 'Đã hỏi' : 'Đã nhắn') : isAsked ? 'Asked' : 'Told'} ${who}`
  return `${led}${isAll ? '' : isVi ? ' hết rồi, mở đầu là' : ' all of it, and it begins'}: ${what}.`
}
/** What they ask, out of the order in which they gave it themselves. Undefined where that is too long to be said whole. */
export function orderedSaid(went: string, who: string, tongue: Tongue, /** Its agent has written nothing since. */ isQuiet: boolean): string | undefined {
  const said = wentSaid(went.split('\n\n')[0]!, [who], tongue)
  if (!said || / all of it, and it begins: | hết rồi, mở đầu là: /u.test(said)) return undefined
  const told = tongue === 'vi' ? said : `You told${said.replace(/^Told/u, '')}`
  return !isQuiet ? told : `${told} ${tongue === 'vi' ? `${who} chưa xác nhận.` : `${who} hasn't confirmed it yet.`}`
}
/** So many words of what stood beside a yes are said, and of more only that they went. */
const BESIDE_WORDS: Record<Tongue, number> = { en: 12, vi: 20 }
/** So is "the second one": by its place. */
const PLACE = /(?<!\p{L})(?:(?:the )?(?:first|second|third|last|other)(?: (?:one|option|choice))?|option (?:one|two|three|\d)|(?:cái |phương án |câu )?(?:đầu(?: tiên)?|thứ (?:nhất|hai|ba)|cuối(?: cùng)?|kia))(?!\p{L})/iu
/** "Make it ten then" is the ten, and nothing beside it. */
const TAKES_IT = /(?<!\p{L})(?:make|take|go with|going with|pick|choose|use|prefer|lấy|chọn|dùng)(?!\p{L})/giu
/** What they said behind their yes went as well, beside the order or the answer, and [line] says nothing of it: "Told Cleaner: keep the pictures from 2022, with “the ones from 2021 too”." [text]: all that went, [went]: what [line] says of it. [isAnswer]: that is their answer, and so is told what they said behind the answer itself: "Fine, ten. But let people ask for more.", and they had heard of the ten alone (2027-01-01). */
export function besideSaid(line: string, text: string, went: string, tongue: Tongue, isAnswer = false): string {
  const theirs = (/What I said aloud to Chief: "([^]*)"\s*$/u.exec(text)?.[1]?.split(' … ').at(-1) ?? '').replace(NO_LIMIT, ''), behind = afterYes(theirs), known = new Set(content(`${went} ${line}`))
  // "The fair gate." says which of two questions theirs is to, and the agent's own question names that. "Not for the gate" is a limit.
  const ofAsked = new Set(content(/That is my answer to "([^]*?)"(?= What I said| Chief had| It stands|\s*$)/u.exec(text)?.[1] ?? '')), LIMITS = /(?:^| )(?:but|only|except|not|no|never|without|don t|nhưng|mà|chỉ|trừ|không|đừng)(?= |$)/u
  const isOfIt = (one: string): boolean => content(one.replace(TAKES_IT, ' ').replace(PLACE, ' ')).every((word) => known.has(word) || (ofAsked.has(word) && !LIMITS.test(plain(one)))) || isYesOrNo(one) || isGladYes(one), parts = behind.split(/(?<=[,;.!?…])\s+/u), from = parts.findIndex((one) => !isOfIt(one)), rest = from < 0 ? '' : parts.slice(from).join(' ')
  // What they chose by, its own words or its place, stands before that: "the bluish one" is the navy in other words, and nothing beside it.
  const before = theirs.slice(0, theirs.length - rest.length), isAfter = isAnswer && !rest.endsWith('?') && (shares(before, went) || PLACE.test(before))
  const more = (behind === theirs && !isAfter) || isNo(theirs.slice(0, theirs.length - behind.length)) ? '' : (isAfter ? rest : behind).replace(/^[\s,;–-]*(?:(?:and|then|also|but|và|rồi|xong|nhưng)[\s,]+)*/iu, '').replace(/["“”]/gu, '').replace(/[\s.!…]+$/u, '')
  if (!content(more).some((word) => !known.has(word)) || redact(more) !== more) return line
  const isShort = more.split(/\s+/u).length <= BESIDE_WORDS[tongue] && tongueOf(more, tongue) === tongue
  return `${line.replace(/\.$/u, '')}, ${isShort ? `${tongue === 'vi' ? 'kèm' : 'with'} “${more}”` : tongue === 'vi' ? 'kèm cả phần nói thêm' : 'with all that you said behind it'}.`
}
/** What Chief put to an order that only points is said too, or they cannot take back what they had not said: "Told Falcon: add that, with “Thursday has the most orders”.", and behind a line that does not say the order, "Sent to Docs and Site! With “…”." Of a longer one, that it went. */
export function alongSaid(line: string, along: string, tongue: Tongue, { isOrder, isAloud }: { isOrder: boolean; isAloud: boolean }): string {
  const its = along.replace(/["“”]/gu, '').replace(/[\s.!…]+$/u, ''), isShort = its.split(/\s+/u).length <= BESIDE_WORDS[tongue] && tongueOf(its, tongue) === tongue && isAloud
  const said = isShort ? `${tongue === 'vi' ? 'kèm' : 'with'} “${its}”.` : tongue === 'vi' ? 'kèm điều vừa nói ở đây.' : 'with what I had just said.'
  return isOrder ? `${line.replace(/\.$/u, '')}, ${said}` : `${line} ${said[0]!.toUpperCase()}${said.slice(1)}`
}
/** What was asked for in [words] did not go, and nobody knows what else to do with it. It says whose words it means: "That is not sent yet", behind an order
 *  that had just gone, was heard of that one, and who says it again sends it twice. */
export function notSentSaid(words: string, tongue: Tongue, why?: 'offline' | 'limited'): string {
  const all = sayable(words, 1_000).replace(/["“”.!…]+/gu, ' ').replace(/\s+/g, ' ').trim(), some = all.split(' ').slice(0, 12).join(' ')
  if (!all) return SAID[why === 'offline' ? 'offlineUnsent' : why ? 'unsentAway' : 'unsent'][tongue]
  const said = `${tongue === 'vi' ? 'Chưa gửi lời nhắn' : "I didn't send"} "${some}${some === all ? '' : '…'}".`
  return why === 'offline' ? `${SAID.offline[tongue]} ${said}` : why ? `[sorry] ${said} ${sentences(SAID.unsentAway[tongue])[1]}` : `[sorry] ${said} ${questionsIn(SAID.unsent[tongue])}`
}
/** That Chief cannot think ([first]), of an order that it is not sent: in a few words where that was the last they heard of it, a moment ago. Another hour is told whole, and so is the
 *  first order that is not sent: "either" would be heard of one before it that had gone. */
export function noThinkingSaid(first: string, tongue: Tongue, { past, now }: { past: ReadonlyArray<{ t: string; said: string }>; now(): number }, isUnsent = false): string {
  const again = [SAID.still, SAID.stillUnsent].flatMap((one) => Object.values(one)), told = past.findLast(({ said }) => !endsIn(said, again))
  const days = [...usedUpTexts('en', now()), ...usedUpTexts('vi', now())], all = [...days, ...(days.includes(first) ? [] : [SAID.away, SAID.down, SAID.unsentAway].flatMap((one) => Object.values(one)))]
  const isAgain = told !== undefined && now() - Date.parse(told.t) < STILL_MS && endsIn(told.said, all) && (!isUnsent || past.slice(past.indexOf(told)).some(({ said }) => saysUnsent(said)))
  return isAgain ? SAID[isUnsent ? 'stillUnsent' : 'still'][tongue] : first
}
const endsIn = (said: string, these: readonly string[]): boolean => these.some((one) => untagged(said).endsWith(untagged(one)))
const STILL_MS = 5 * 60_000
const untagged = (said: string): string => said.replace(/\[\w+\] /g, '')
/** What became of a sending. `gone`: its agent has it. `busy`: its own program holds it for it. `waits`: that agent asks something first. `going`: typed,
 *  and nothing confirmed. `not gone`: it was let go of. */
export type Sending = 'gone' | 'busy' | 'waits' | 'going' | 'unknown' | 'not gone' | 'taken back' | 'failed'
/** What is said of a sending to these agents: from the delivery's own state, in this one place, and by nobody else. [isAsked]: they ask whether it arrived. [way]: they have just given it, and this is which way to say so.
 *  [what]: what it is, where nothing before has said. */
export function sendingSaid(state: Sending, to: string | string[], tongue: Tongue, { isAsked = false, way, what = 'it', isBrought = false, before = '' }: { isAsked?: boolean; way?: number; what?: 'it' | 'message' | 'answer'; isBrought?: boolean; before?: string } = {}): string {
  const isVi = tongue === 'vi', all = [...new Set([to].flat())], isOne = all.length === 1, who = some(all, isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`)
  // An answer is said plainly.
  const feels = (how: string): string => (isAsked ? '' : `[${how}] `)
  switch (state) {
    case 'gone':
      if (way !== undefined) return WENT_TO[tongue][way % 3]!(who)
      return isVi ? `${who} nhận được rồi.` : `${who} ${isOne ? 'has' : 'have'} it.`
    case 'busy': return isVi ? `${feels('reassuring')}${who} đang bận, làm xong sẽ nhận được.` : `${feels('reassuring')}${who} ${isOne ? 'is' : 'are'} busy, and ${isOne ? 'gets' : 'get'} it when ${isOne ? 'it finishes' : 'they finish'}.`
    case 'waits': return waitsSaid(all, tongue, isBrought && isOne, before)
    case 'taken back': return isVi ? `[calm] Đã hủy trước khi tin nhắn đến ${who}.` : `[calm] I canceled it before it reached ${who}.`
    case 'unknown': return isVi ? `[concerned] Không rõ ${who} đã nhận ${{ it: 'được', message: 'lời nhắn', answer: 'câu trả lời' }[what]} chưa.` : `[concerned] I can't tell whether ${who} got ${what === 'it' ? 'it' : `your ${what}`}.`
    case 'failed': return isVi ? `${feels('sorry')}Chưa gửi được cho ${who}.` : `${feels('sorry')}${isAsked ? 'It' : 'That'} did not reach ${who}.`
    case 'going': return SAID.underway[tongue]
    case 'not gone': return SAID.unsaid[tongue]
  }
}
/** One that the word to stop did not stop: it is at work still, or in an app where nothing stops it. */
const wentOnSaid = ({ who, inApp }: Told, tongue: Tongue): string => (inApp === undefined ? (tongue === 'vi' ? `[concerned] ${who} chưa dừng, vẫn đang làm.` : `[concerned] ${who} did not stop. It is still at work.`)
  : tongue === 'vi' ? `[sorry] Không ngắt được ${who}${inApp && ` trong ${inApp}`}. Làm xong thì ${who} mới nhận được lời dừng.` : `[sorry] I can't interrupt ${who}${inApp && ` in ${inApp}`}. It gets your stop when it finishes.`)
/** They took back what these had already, and each was told to stop: what became of that ([told]). [isBeside]: who gets it instead is said behind it. */
/** "Stop." may be to what has just gone to these, or the answer to [other], who asks whether to stop something. */
export const whichStopsSaid = (who: string[], other: string, tongue: Tongue): string => tongue === 'vi' ? `[curious] Dừng cái nào: ${some(who, 'và', (n) => `${n} agent khác`)}, hay việc ${other} đang hỏi?` : `[curious] Which one should stop: ${some(who, 'and', (n) => `${n} others`)}, or what ${other} asks about?`
export function stoppedSaid(told: Told[], tongue: Tongue, isBeside = false): string {
  const known = told.filter((one) => one.stop || one.inApp !== undefined)
  if (known.length) {
    const names = known.filter((one) => one.stop === 'over').map(({ who }) => who), rest = told.filter((one) => !known.includes(one))
    return [
      names.length ? (tongue === 'vi' ? `[calm] ${list(names, 'và')} đã dừng.` : `[calm] ${list(names, 'and')} ${names.length === 1 ? 'has' : 'have'} stopped.`) : '',
      ...known.filter((one) => one.stop !== 'over').map((one) => wentOnSaid(one, tongue)),
      rest.length ? stoppedSaid(rest, tongue, isBeside) : '',
    ].filter(Boolean).join(' ').replace(/(?<=.)\[\w+\] /gu, '')
  }
  const isVi = tongue === 'vi', all = [...new Set(told.map((one) => one.who))], who = some(all, isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`)
  const hadIt = isVi ? `[calm] Lời đã tới ${who} rồi` : `[calm] It had reached ${who} already`
  if (isBeside && told.every((one) => one.ok && !one.held)) return isVi ? `[calm] Đã nhắn ${who} dừng lại.` : `[calm] I told ${who} to stop.`
  if (told.every((one) => one.ok && !one.held)) return isVi ? `${hadIt}, nên đã nhắn ${who} dừng lại.` : `${hadIt}. I told ${who} to stop.`
  if (told.every((one) => one.ok && !one.asks)) return `${isVi ? `[calm] Đã nhắn ${who} dừng lại.` : `[calm] I told ${who} to stop.`} ${sendingSaid('busy', all, tongue, { isAsked: true })}`
  // Whether the first ones are there is not known by this. One that asks something gets this once that is over.
  const isOnWay = told.every((one) => one.ok)
  return `${isVi ? `[calm] ${isOnWay ? 'Đang' : 'Đã thử'} nhắn ${who} dừng lại.` : isOnWay ? `[calm] I'm telling ${who} to stop.` : `[calm] I tried to tell ${who} to stop.`} ${outcomeSaid(told, tongue).replace(/\[\w+\] /gu, '')}`
}
/** They want back what these have finished with already. Whether it came out as they wanted nobody has looked at. [isUndone]: they are asked whether it is to be made as it was. */
export function throughSaid(who: string[], isUndone: boolean, tongue: Tongue): string {
  const isVi = tongue === 'vi', all = some(who, isVi ? 'và' : 'and', (n) => `${n} ${isVi ? 'agent khác' : 'others'}`), isOne = who.length === 1
  return isVi ? `[calm] ${all} làm xong việc đó rồi.${isUndone ? ` Bảo ${all} hoàn tác nhé?` : ''}` : `[calm] ${all} ${isOne ? 'has' : 'have'} finished with that already.${isUndone ? ` Should I ask ${isOne ? 'it' : 'them'} to undo it?` : ''}`
}
/** What was read back for more of them went to [to] alone. */
export function othersWaitSaid(to: string[], others: string[], tongue: Tongue): string {
  const isVi = tongue === 'vi', n = others.length, count = COUNTS[tongue][n] ?? String(n), who = list(to, isVi ? 'và' : 'and')
  if (isVi) return `Mới xác nhận cho ${who} thôi. ${n === 1 ? others[0]! : `${count[0]!.toUpperCase()}${count.slice(1)} agent còn lại`} vẫn chờ.`
  return `Only ${who} ${to.length === 1 ? 'has' : 'have'} your go-ahead. ${n === 1 ? `${others[0]!} is` : `The other ${count} are`} still waiting.`
}
/** One of those that were told, or several that got the same words. */
export interface Went { state: Sending; who: string[]; went: string }
/** So many of their words are said again at most. */
const TOLD_WORDS = 25
/** They ask what an agent was told: the words that went, and what became of them. [isAsk]: they call it asking. */
export function toldSaid(all: Went[], tongue: Tongue, isAsk = false): string {
  const isVi = tongue === 'vi', and = isVi ? 'và' : 'and', verb = isAsk ? 'asked' : 'told'
  const told = all.map(({ state, who, went }) => {
    const words = sayable(went, 1_000).replace(/["“”]+/gu, '').replace(/[.!…]+$/u, '').trim(), some = words.split(' ')
    return { state, who: list(who, and), words: `${some.slice(0, TOLD_WORDS).join(' ')}${some.length > TOLD_WORDS ? '…' : ''}`, isAct: !isVi && startsDoing(words, 'en') && !/[.!?…] /u.test(words), isThere: state === 'gone' || state === 'busy' }
  })
  // "I told Docs to print the map, and Site to write the intro."
  if (told.every(({ isAct, isThere }) => isAct && isThere)) return `I ${verb} ${list(told.map(({ who, words }) => `${who} to ${words.replace(INSIDE, (first) => first.toLowerCase())}`), and).replace(/ and (?=[^,]*$)/u, told.length === 2 ? ', and ' : ' and ')}.`.replace(/…\.$/u, '…')
  return told.map(({ state, who, words }) => {
    const quote = `"${words}".`
    switch (state) {
      case 'gone': case 'busy': return `${isVi ? `Đã nhắn ${who},` : `I ${verb} ${who},`} ${quote}`
      case 'going': case 'waits': return `${isVi ? `Lời nhắn này đang được chuyển cho ${who}.` : `This is on its way to ${who}.`} ${quote}`
      case 'unknown': return `${isVi ? `Không rõ ${who} đã nhận được lời nhắn này chưa.` : `I can't tell whether ${who} got this.`} ${quote}`
      default: return `${isVi ? `Lời nhắn này không đến được ${who}.` : `This didn't reach ${who}.`} ${quote}`
    }
  }).join(' ')
}
/** [told] went a while ago: it is said with when that was. [none]: they ask what was just told, and in this talk nothing was, to [who]. */
export function toldThen(told: string, when: string, none: { who?: string } | undefined, tongue: Tongue): string {
  if (tongue === 'vi') return none ? `Trong cuộc này chưa nhắn gì${none.who ? ` cho ${none.who}` : ''}. Lần trước là ${when}: ${told}` : `Lần đó là ${when}: ${told}`
  return none ? `Nothing${none.who ? ` to ${none.who}` : ''} in this talk. The last was ${when}: ${told}` : `That was ${when}: ${told}`
}
/** They ask what was told, and the last that they wanted sent never went. */
/** What went, in a few words, for behind "Shop has it:". Undefined for a yes or a no alone. */
const whatWent = (went: string): string | undefined => {
  const words = sayable(went, 1_000).replace(/["“”]+/gu, '').replace(/[.!…]+$/u, '').trim(), some = words.split(' ')
  return !words || isYesOrNo(words) ? undefined : `${some.slice(0, TOLD_WORDS).join(' ')}${some.length > TOLD_WORDS ? '…' : ''}`.replace(INSIDE, (first) => first.toLowerCase())
}
/** They ask whether [who] got something, and it did: said with what that was, as they walk away on it. */
export function hasThatSaid(who: string[], went: string, tongue: Tongue): string {
  const isVi = tongue === 'vi', what = whatWent(went), isNo = !what && isYesOrNo(went) && !isYes(went), all = list(who, isVi ? 'và' : 'and'), has = isVi ? `${all} nhận được` : `${all} ${who.length > 1 ? 'have' : 'has'}`
  if (!went) return sendingSaid('gone', who, tongue, { isAsked: true })
  if (!what) return isVi ? `${has} câu trả lời rồi: ${isNo ? 'không' : 'có'}.` : `${has} your ${isNo ? 'no' : 'yes'}.`
  return `${has}${isVi ? ' rồi' : ' it'}: ${what}${/[.!?…]$/u.test(what) ? '' : '.'}`
}
/** It went to [to], and not to [who], of whom they ask. */
export const wentElsewhereSaid = (to: string[], who: string, tongue: Tongue): string => tongue === 'vi' ? `Lời đó gửi cho ${list(to, 'và')}, chưa gửi cho ${who}.` : `That went to ${list(to, 'and')}, not to ${who}.`
/** They ask whether [who] has what went nowhere. Behind it comes [asks], whether it goes now. With no "Not yet." in front: another Chief in the room takes that for its own person's (withoutAnswer). */
export const notYetThat = (who: string | undefined, asks: string, tongue: Tongue): string => `${tongue === 'vi' ? (who ? `${who} chưa nhận được lời đó.` : 'Lời đó chưa gửi.') : who ? `${who} doesn't have that yet.` : "That hasn't gone yet."} ${asks.replace(/^\[\p{L}+\] /u, '')}`
/** [isAble]: what they say again can go by now. */
export const neverWentSaid = (who: string | undefined, isAble: boolean, tongue: Tongue): string => tongue === 'vi' ? `Lời đó chưa gửi được${who ? ` cho ${who}` : ''}.${isAble ? ' Nói lại là gửi ngay.' : ''}` : `That did not go${who ? ` to ${who}` : ''}.${isAble ? ' Say it again, and I will send it.' : ''}`
/** Whether [said] told them that what they wanted sent did not go. */
export const saysUnsent = (said: string): boolean => /(?:I didn't send|Chưa gửi lời nhắn) "/u.test(said) || [SAID.unsent, SAID.unsentAway, SAID.stillUnsent].flatMap((one) => Object.values(one)).some((one) => untagged(said).includes(untagged(sentences(one)[0]!)))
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
/** They have just heard that nobody knows whether their words got there. Nothing is asked with it. */
export const saysUnknown = (said: string): boolean => /(?:I can't tell whether [^.]* got (?:it|your (?:message|answer))|Không rõ [^.]* đã nhận (?:được|lời nhắn|câu trả lời) chưa)\.$/u.test(said.trim())
const WAITS = /(?:[^\s.!?][^.!?]* (?:has a question open|each have a question open|đang có câu hỏi mở)\. )?(?:I'll pass (?:your message|it) |Sẽ chuyển (?:lời )?cho |Khi câu hỏi đóng lại sẽ |Câu nào đóng lại thì chuyển ).*?\.(?= |$) ?/u
/** [who] is one of those that [said] tells of, and not a part of a longer name: "Site" is not "Site map". */
const tellsOf = (said: string, who: string): boolean => new RegExp(`(?<=^|(?:to|and|cho|và|,) )${literal(who)}(?=,| (?:and|và|has|each|đang|đều|when|once|as|khi) )`, 'u').test(said)
/** [said] without what tells of orders that wait. */
export const butWaits = (said: string): string => said.replace(WAITS, '')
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
  const failed = names(not), blocked = failed.length === 1 ? blockedSaid(failed[0]!, not[0]!.reason, tongue, took.length + held.length + waits.length > 0) : undefined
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
/** When something was: of today the clock is enough, of another day it says which. */
const clockThen = (time: string, now: number, tongue: Tongue): string => (new Date(time).toDateString() === new Date(now).toDateString() ? `${tongue === 'vi' ? 'lúc' : 'at'} ${clock(time)}` : wasSaid(Date.parse(time), now, tongue))

/** The computers it does not hear from now, named: what is there is as it last was. */
export function awaySaid(machines: ReturnType<Reader['machines']>, tongue: Tongue): string {
  const off = machines.filter(({ isOld }) => !isOld).map(({ name }) => name), all = namesSaid(off, tongue)
  return [off.length && (tongue === 'vi' ? `Hiện chưa liên lạc được với ${all}.` : `I can't reach ${all} now.`), oldSaid(machines, tongue)].filter(Boolean).join(' ')
}

/** Those among [machines] whose Harness is too old to tell what its agents say, as a sentence of its own; nothing for none. */
export function oldSaid(machines: ReturnType<Reader['machines']>, tongue: Tongue): string {
  const old = machines.filter(({ isOld }) => isOld).map(({ name }) => name), all = namesSaid(old, tongue)
  if (!old.length) return ''
  return tongue === 'vi' ? `${all} cần cập nhật Harness.` : `I can't hear ${all} until ${old.length > 1 ? 'their' : 'its'} Harness is updated.`
}

export const namesSaid = (names: readonly string[], tongue: Tongue): string => names.length < 2 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} ${tongue === 'vi' ? 'và' : 'and'} ${names.at(-1)}`

/** That there is more to look at, as a sentence of its own; nothing when there is not. */
export function behindSaid(b: Behind, tongue: Tongue, now = Date.now()): string {
  if (!isBehind(b)) return ''
  if (tongue === 'vi') return b.since ? `Từ ${clockThen(b.since, now, tongue).replace(/^lúc /u, '')} đến giờ chưa xem được các agent.` : b.agents ? `Còn ${b.agents} agent chưa đọc xong.` : 'Đang đọc các agent.'
  return b.since ? `I could not look at your agents since ${clockThen(b.since, now, tongue).replace(/^(?:at|on) /u, '')}.` : b.agents ? `I am still reading ${b.agents === 1 ? 'one' : b.agents} of your agents.` : 'I am still reading your agents.'
}
/** That nothing waits, or the truth when that is not known. */
export const nothingSaid = (b: Behind, tongue: Tongue, now?: number): string => isBehind(b) ? `${tongue === 'vi' ? 'Chưa có gì.' : 'Nothing so far.'} ${behindSaid(b, tongue, now)}` : SAID.nothing[tongue]

/** What waits for them, as the start of an answer: how many, and which. [topics]: as a person says them, the most pressing first. */
export function countSaid(topics: string[], b: Behind, tongue: Tongue): string {
  const n = topics.length
  if (n === 0) return isBehind(b) ? nothingSaid(b, tongue) : tongue === 'vi' ? 'Không có gì cần quyết.' : 'Nothing needs you.'
  const more = behindSaid(b, tongue), count = COUNTS[tongue][n] ?? String(n), which = list(eachOnce(topics), tongue === 'vi' ? 'và' : 'and')
  if (tongue === 'vi') return `${more ? 'Mới có' : 'Có'} ${count} việc cần quyết${n <= 3 ? `: ${which}` : `, gấp nhất là ${topics[0]}`}.${more ? ` ${more}` : ''}`
  const waits = `${n === 1 ? 'One thing waits' : `${count.replace(/^./, (first) => first.toUpperCase())} wait`} ${more ? 'so far' : 'for you'}`
  return `${waits}${n <= 3 ? `: ${which}` : `, ${topics[0]} first`}.${more ? ` ${more}` : ''}`
}
/** Its agent was told that it is settled already. */
/** "Fix the typo, sent to Lamp, and Shop knows." */
export const andKnowsSaid = (line: string, name: string, tongue: Tongue): string => `${line.trim().replace(/[.!…]+$/u, '')}, ${tongue === 'vi' ? `và ${name} biết rồi` : `and ${name} knows`}.`
export const knowsSaid = (name: string, tongue: Tongue): string => (tongue === 'vi' ? `[cheerful] ${name} biết rồi nhé.` : `[cheerful] ${name} knows.`)
/** They take it for one like it that they settled: what this one is, and its question, without what that one was. Undefined where its words
 *  tell of no other. */
export function anotherSaid(spoken: string, tongue: Tongue): string | undefined {
  const all = sentences(spoken)
  return all.length < 3 ? undefined : [tongue === 'vi' ? '[calm] Đó là việc khác.' : '[calm] That was another one.', ...all.slice(1)].join(' ')
}
/** Their own last call. [topic]: as a person says it. */
export const decidedSaid = (topic: string, words: string, tongue: Tongue): string => { const said = few(words, { sentences: 1, letters: 80 }).replace(/[.!?…]+$/, ''); return tongue === 'vi' ? `[calm] Về ${topic}: đã trả lời "${said}".` : `[calm] On ${topic}, you said "${said}".` }
/** The letter or number that an option stood under, with what it says behind it: "A: one family ticket", and not "Gate A: open", "A. Keller", "E. coli", the drive "C:", a list of its own or a bare "B". */
const LABEL = /^(?!E\. coli|C\. (?:elegans|diff)|[CD]: (?:drive|disk|is|has)(?!\p{L})|1[.)].*\s2[.)]\s)(?:(?:[Oo]ption|[Cc]hoice|[Pp]hương án|[Ll]ựa chọn) )?(?:\(?(?:[A-Ha-h]|[1-9])[:)]|(?:[A-Ha-h]|[1-9])\.(?=\s+\p{Ll})|[1-9]\.(?=\s+\p{L}))\s+(?=\S)/u
export const unlabelled = (option: string): string => option.replace(LABEL, '')
/** An option without its label, and the yes or no it begins with, as it is said back. */
export const bareOption = (option: string): string => unlabelled(option).replace(/^(?:yes|no|có|không|ừ|vâng|dạ|thôi)\s*[,:–-]\s*(?=\S)/iu, '').replace(/[.!?…]+$/, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase())
/** They chose it by its place, before they had heard it: what that is, and whether it goes. */
export function chosenSaid(option: string, at: number, who: string, tongue: Tongue): string {
  const its = bareOption(option).replace(INSIDE, (first) => first.toLowerCase())
  return tongue === 'vi' ? `Cái thứ ${['nhất', 'hai', 'ba'][at]}: ${its}. Báo ${who} vậy nhé?` : `The ${['first', 'second', 'third'][at]} one: ${its}. Shall I tell ${who}?`
}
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
  if (options.filter((one) => bareOption(one).trim()).length < 2) return undefined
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
/** Where what they said yes to is answered. */
export const isThereSaid = (app: string, tongue: Tongue): string => (tongue === 'vi' ? `Đang ở ${app}.` : `It is in ${app}.`)
/** The same of several: by their names only where they are not all in one app. */
export const areThereSaid = (all: ReadonlyArray<{ name: string; app: string }>, tongue: Tongue): string => {
  const [one, ...more] = all, vi = tongue === 'vi'
  if (more.every(({ app }) => app === one!.app)) return more.length ? (vi ? `Đều đang ở ${one!.app}.` : `They are in ${one!.app}.`) : isThereSaid(one!.app, tongue)
  return vi ? `${list(all.map(({ name, app }) => `${bareOf(name, app)} ở ${app}`), 'và')}.` : `${list(all.map(({ name, app }) => `${bareOf(name, app)} is in ${app}`), 'and')}.`
}
/** All of them, for when they ask what they can choose from. Nothing where there are not two: that is no choice. */
export const optionsSaid = (options: string[], tongue: Tongue): string => {
  const each = options.map(bareOption).filter((one) => one.trim())
  if (each.length < 2) return ''
  return sayable(`${each.slice(0, -1).join(', ')}, ${tongue === 'vi' ? 'hay' : 'or'} ${each.at(-1)}?`)
}
/** Whether their last word arrived, from what the delivery answered and what is in the agent's conversation since. */
/** Asked about one that got nothing, where something did go to another: "Nothing was sent lately." was not so (2027-01-01). */
export const noneWentSaid = (who: string, tongue: Tongue, isLately = false): string => (tongue === 'vi' ? `${isLately ? 'Gần đây chưa' : 'Chưa'} gửi gì cho ${who}.` : `Nothing went to ${who}${isLately ? ' lately' : ''}.`)
export function arrivedSaid(last: { who: string[]; how: 'has' | 'held' | 'asks' | 'not' | 'unknown' } | undefined, tongue: Tongue): string {
  if (!last) return tongue === 'vi' ? 'Gần đây chưa gửi gì.' : 'Nothing was sent lately.'
  return sendingSaid(({ has: 'gone', held: 'busy', asks: 'waits', not: 'failed', unknown: 'unknown' } as const)[last.how], last.who, tongue, { isAsked: true })
}

/** "Ask Garden what the map costs": it is asked that, and not "to what the map costs". */
export const ASKS_IT = /^(?:what|how|why|when|where|who|whom|whose|which|whether|if)(?= )/iu
/** Up to twelve in words. */
const SMALL = { en: ' one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '), vi: ' một hai ba bốn năm sáu bảy tám chín'.split(' ') }
/** Numbers in words, up to as many as wait at most: a figure before a full stop reads as the number of a list, and is dropped. */
export const COUNTS: Record<Tongue, string[]> = {
  en: Array.from({ length: 50 }, (_, n) => (n < 20 ? SMALL.en[n]! : [['twenty', 'thirty', 'forty'][Math.floor(n / 10) - 2], SMALL.en[n % 10]].filter(Boolean).join('-'))),
  vi: Array.from({ length: 50 }, (_, n) => (n < 10 ? SMALL.vi[n]! : [n < 20 ? 'mười' : `${SMALL.vi[Math.floor(n / 10)]} mươi`, n % 10 === 5 ? 'lăm' : n > 20 && n % 10 === 1 ? 'mốt' : SMALL.vi[n % 10]].filter(Boolean).join(' '))),
}
/** Which of a few they mean; with none to name, only that. */
export function whichSaid(names: string[], tongue: Tongue, n = 1): string {
  if (names.length < 2 || names.length > 3) return tongue === 'vi' ? (n === 2 ? 'Hai agent nào?' : 'Agent nào?') : n === 2 ? 'Which two?' : 'Which one?'
  const all = list(names, tongue === 'vi' ? 'hay' : 'or')
  if (n === 2) return tongue === 'vi' ? `Hai agent nào, ${all}?` : `Which two, ${all}?`
  return tongue === 'vi' ? `${all.replace(/^\p{Ll}/u, (first) => first.toUpperCase())}?` : `Which one, ${all}?`
}
/** An order for many, said back once with how many get it. */
export function crowdSaid(n: number, order: string, tongue: Tongue): string {
  const what = goesOut(askedOf(order, order, [], true) ?? order, tongue), count = COUNTS[tongue][n] ?? String(n)
  return tongue === 'vi' ? `Cả ${count}, ${what} nhé?` : `${n === 2 ? 'Both' : `All ${count}`}, ${what}?`
}
/** An answer that comes long after the question: [said], with what they had asked (about [who]) before it. */
export function lateSaid({ heard, said, who }: { heard: string; said: string; who?: string }, tongue: Tongue): string {
  const asked = heard.trim().replace(/[.!?…]+$/, '').replace(INSIDE, (letter) => letter.toLowerCase()), isShort = asked.length <= 60
  return `${tongue === 'vi' ? (who ? `Lúc nãy hỏi về ${who}: ` : isShort ? `Lúc nãy hỏi: ${asked}? ` : '') : who ? `You asked about ${who}: ` : isShort ? `You asked: ${asked}? ` : ''}${said}`
}
/** Chief is back: with the answer to what they had asked meanwhile ([late], about [who]), else with what waits, in half a sentence. */
export function backSaid_(late: { heard: string; said: string; who?: string } | undefined, topics: string[], tongue: Tongue): string {
  const isVi = tongue === 'vi', [first] = topics, n = topics.length, count = COUNTS[tongue][n] ?? String(n)
  const begun = isVi ? '[cheerful] Có lại rồi.' : "[cheerful] I'm back."
  if (late) return `${begun} ${lateSaid(late, tongue)}`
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
/** That their question goes to who may know, or went and has no answer yet: said in place of that offer, always with who that is: "I'm asking it."
 *  had left open whether an agent was asked at all, and which (2026-12-31). */
export const askingSaid = (who: string[], tongue: Tongue, /** What they are asked: "what it is called". */ what = ''): string => { const asked = what && ` ${what}`; return tongue === 'vi' ? `Để hỏi ${list(who, 'và')}${asked}.` : `I'm asking ${list(who, 'and')}${asked}.` }
const WHOM_WORDS = new Set('which one agent of them the or and do you mean is it that for cái agent nào hay hoặc và ý là của bên ai'.split(' '))
/** [question] asks which of them is meant: "Garden or Shop?", "Which one should stop, Garden or Shop?" To "You mean Garden and Kitchen?" a yes is for both. */
export const asksWhichOf = (question: string, names: readonly string[]): boolean => question.trimEnd().endsWith('?') && ((/(?:^| )(?:or|hay|hoặc)(?= )/u.test(plain(question)) && asksOnlyWhom(question, names)) || /^(?:which (?:one|agent|of (?:them|those|the two))|who (?:should|do you)|(?:con|đứa|agent) nào|(?:nhắn|bảo) (?:cho )?(?:ai|con nào|đứa nào))(?= |$)/u.test(plain(question.replace(/^\s*\[\w+\]\s*/u, ''))))
/** "Which one? Bakery, Shop, or Docs?", "Bakery hay Shop?": it asks which agent, and nothing else. */
export function asksOnlyWhom(text: string, names: readonly string[]): boolean {
  if (!text.trimEnd().endsWith('?')) return false
  const all = names.map(plain).filter(Boolean).sort((a, b) => b.length - a.length)
  let left = ` ${plain(text)} `, n = 0
  for (const name of all) while (left.includes(` ${name} `)) { left = left.replace(` ${name} `, ' '); n++ }
  return n > 1 && left.split(' ').every((word) => !word || WHOM_WORDS.has(word))
}
const END = '(?![\\p{L}\\p{N}])', THEM = 'them|it|họ|nó|bên đó'
/** What [text] says with no word that an agent named so is asked: "Nobody has said, I'll ask Shop.", "Chưa ai nói, để hỏi Shop xem." [name]: that agent, or
 *  undefined for "them". Undefined where it says no such thing. Only what was really asked may be said so (talk/says.ts, 2026-12-31). */
export function promisedAsk(text: string, names: readonly string[]): { rest: string; name?: string } | undefined {
  const who = [...names].sort((a, b) => b.length - a.length).map(literal).concat(THEM).join('|')
  const asks = new RegExp(`^\\s*(?:(?:so|and|but|then|nên|vậy|rồi|thì|còn) )*(?:(?:i(?:['’]ll| will|['’]m| am)|let me) (?:(?:just|now|go|and) )*(?:ask|asking|check with|checking with)|(?:(?:để|sẽ|đang|em|mình|tôi|chief) )+(?:thử )?hỏi(?: lại| thử)?) (${who})${END}`, 'iu')
  let name: string | undefined, has = false
  const rest = sentences(text).flatMap((one) => {
    if (one.endsWith('?')) return [one]
    const parts = one.split(/(?<=[,;:–—]) ?/u), at = parts.findIndex((part) => asks.test(part))
    if (at < 0) return [one]
    has = true
    name ??= names.find((each) => each.toLowerCase() === asks.exec(parts[at]!)![1]!.toLowerCase())
    const before = parts.slice(0, at).join(' ').replace(/[\s,;:–—-]+$/u, '')
    return before ? [`${before}.`] : []
  }).join(' ')
  return has ? { rest, ...(name !== undefined && { name }) } : undefined
}
/** Behind "No, let Harbor pay half.", to what Walnut asks. */
export const whoDoesSaid = (asker: string, other: string, tongue: Tongue): string => (tongue === 'vi' ? `Ai làm việc đó, ${asker} hay ${other}?` : `Who should do it, ${asker} or ${other}?`)
/** "Ask them.", and nobody knows what. */
export const askWhatSaid = (who: string, tongue: Tongue): string => (tongue === 'vi' ? `[curious] Hỏi ${who} chuyện gì?` : `[curious] What should I ask ${who}?`)
/** A bare yes behind a no of theirs, with something else in between: nothing is open there, and silence had said nothing of it (2027-01-01). [isNo]: they had said it in so many words. */
export const noStandsSaid = (who: string, isNo: boolean, tongue: Tongue): string => (tongue === 'vi' ? (isNo ? `Vừa nãy đã nói không với ${who} rồi, vẫn vậy nhé.` : `${who} có câu trả lời rồi, vẫn vậy nhé.`)
  : isNo ? `You said no to ${who}, and that stands.` : `${who} has your answer, and that stands.`)
export const askedSaid = (who: string[], tongue: Tongue): string => (tongue === 'vi' ? `Đã hỏi ${list(who, 'và')}, đang chờ trả lời.`
  : `I've asked ${list(who, 'and')}, and ${who.length > 1 ? 'they have' : 'it has'} not answered yet.`)
/** They called it off before it went. */
export const calledOffSaid = (who: string[], tongue: Tongue): string => `${tongue === 'vi' ? 'Chưa gửi cho' : 'Not sent to'} ${namesSaid(who, tongue)}.`
/** An order of theirs that has not gone, and that code does not send by itself any more. [isWhich]: of several they may want one. */
export function notYetSaid(who: string[], tongue: Tongue, isWhich = false): string {
  const names = namesSaid(who, tongue), isOne = who.length < 2
  if (tongue === 'vi') return `${names} chưa nhận được. ${isWhich && !isOne ? 'Vẫn gửi cho bên nào?' : 'Gửi nhé?'}`
  return `${names} ${isOne ? 'has' : 'have'} not got it yet. ${isWhich && !isOne ? 'Which one should still go?' : 'Send it?'}`
}
/** Words of theirs that were held for a busy agent and never got there. [isAnswer]: to a question of its. */
export function lostSaid(who: string[], isAnswer: boolean, tongue: Tongue, /** Nobody knows whether they got there. */ isUnknown = false): string {
  const to = [...new Set(who)], names = list(to, tongue === 'vi' ? 'và' : 'and')
  if (isUnknown) return sendingSaid('unknown', to, tongue, { what: isAnswer ? 'answer' : 'message' })
  // One yes sends all of them: they hear how many.
  if (who.length > to.length) {
    const n = COUNTS[tongue][who.length] ?? `${who.length}`, isTwo = who.length === 2
    if (tongue === 'vi') return `[sorry] Có ${n} lời nhắn không đến được ${names}. Gửi lại cả ${n} nhé?`
    return `[sorry] ${n[0]!.toUpperCase()}${n.slice(1)} of your messages didn't reach ${names}. Should I resend ${isTwo ? 'both' : `all ${n}`}?`
  }
  return tongue === 'vi' ? `[sorry] ${isAnswer ? 'Câu trả lời' : 'Lời nhắn'} cho ${names} chưa tới nơi. Gửi lại nhé?` : `[sorry] Your ${isAnswer ? 'answer' : 'word'} to ${names} did not arrive. Send it again?`
}
/** Its agent took something else of theirs since: they may have said it another way, so it is not taken for granted that it is still wanted. [words]:
 *  what never got there. */
export function stillSaid(who: string, words: string, tongue: Tongue): string {
  const what = goesOut(words, tongue).replace(/^\p{L}/u, (first) => first.toUpperCase())
  if (tongue === 'vi') return `[sorry] Lời '${what}' chưa tới ${who}. Vẫn gửi chứ?`
  return `[sorry] '${what}' never reached ${who}. Still send it?`
}
/** "Docs in iTerm", as one of two is called, where the app is said beside it. */
const bareOf = (name: string, app?: string): string => (app !== undefined && name.endsWith(` in ${app}`) ? name.slice(0, -` in ${app}`.length) : name)
/** Leave to run a command, which nothing said can give: who asks for it and on which computer (as said after "On your", names.ts `yourComputer`; none for
 *  one it no longer knows), one after the other, and nothing asked, nor the command (part 8). Then those outside Harness, by their [app]: whatever
 *  one asks there is answered there. */
export function leaveSaid(asks: ReadonlyArray<{ who: string[]; machine?: string; app?: string }>, tongue: Tongue): string {
  const vi = tongue === 'vi', every = asks.map(({ who, ...its }) => ({ names: [...new Set(who)].map((one) => bareOf(one, its.app)), ...its }))
  const all = every.filter(({ app }) => app === undefined), apps = every.filter(({ app }) => app !== undefined), isOne = apps.flatMap(({ names }) => names).length === 1
  const inApps = list(apps.map(({ names, app }) => inApp(list(names, vi ? 'và' : 'and'), app!, vi)), vi ? 'và' : 'and')
  const there = !apps.length ? [] : [vi ? `${inApps} ${isOne ? '' : 'đều '}đang chờ trả lời. Mở lên để trả lời nhé.` : `${inApps} ${isOne ? 'needs' : 'need'} you. Open ${isOne ? 'it' : 'them'} to answer.`]
  if (!all.length) return there.join(' ')
  const each = all.map(({ names, machine }) => vi ? `${list(names, 'và')} ${names.length > 1 ? 'đều ' : ''}cần quyền chạy ${names.length > 1 ? '' : 'một '}lệnh${machine ? ` trên ${machine}` : ''}.`
    : `${list(names, 'and')} ${names.length > 1 ? 'each need' : 'needs'} permission to run a command${machine ? ` on your ${machine}` : ''}.`)
  return [...each, vi ? 'Không thể duyệt bằng giọng nói.' : `I can't approve ${all.flatMap(({ names }) => names).length > 1 ? 'those' : 'it'} by voice.`, ...there].join(' ')
}
/** What else waits, with the last one before them. [question]: that one's. */
export const onlyThisSaid = (question: string, tongue: Tongue): string => tongue === 'vi' ? `[cheerful] Hết rồi, chỉ còn việc này: ${question.replace(INSIDE, (first) => first.toLowerCase())}` : `[cheerful] Nothing else. Only this one: ${question.replace(INSIDE, (first) => first.toLowerCase())}`
/** What would go out, as a question says it: all of it, or how it begins and that there is more. "Shall I tell Site?" told them nothing of
 *  what they were to say yes to (2026-12-29). */
const THEY = '(?:all|both|each|every one|everyone|everybody|them|these|those|it|him|her)(?: (?:of them|of these|of those|three|four|two|five))?|(?:cả |tất cả |mấy |hai |ba )*(?:tụi nó|bọn nó|đứa nó|đứa|tất cả|cả hai|cả ba|nó|họ)'
const ALL_OF = '(?:all|both|each)(?: of (?:them|these|those))?|every one|everyone|everybody|tất cả|cả hai|cả ba'
const ASKS_AT = '(?:^|[.!?,;:] *|(?:^|[\\s,])(?:please|and|then|also|now|just|okay|ok|so|but|chief|i|you|(?:remember|forget|want you|like you|need you) to|rồi|và|nhớ|quên|hãy|giúp|em|với|lại|cũng) )'
const A_FACT = '(?:whether|if|what|when|who|whose|which|how|why|where|about)', TELLS_ANOTHER = /(?:^|[^\p{L}])(?:tell|ask \S+ to|have|let|bảo|nói|nhắn|nhờ|kêu)(?![\p{L}])[^.!?;]*$/iu
/** "Ask Kite for the bill": what Kite reads, "Give me the bill.", for "Ask for the bill." has it go and ask (2026-12-31). [said]: all that they said, which tells whether [names] are
 *  asked, or are told to ask somebody. [isAlone]: only the message is known, and "ask her about it" may be of anybody. Undefined: it is another order. */
export function askedOf(message: string, said: string, names: readonly string[], isAlone = false): string | undefined {
  const all = said.trim(), one = message.trim().replace(/^(?:(?:and|then|also|now|just|okay|ok|so|please|(?:can|could|will|would) you|remember to|don't forget to|rồi|và|nhớ|đừng quên|giúp|em)(?: |, ))+/iu, ''), named = names.map(literal).join('|')
  const many = (who: string): string => `(?:(?:the|my|our|con|bạn|đứa) )?(?:${who})(?:(?:,| and|, and| or| với| và) (?:${who}))*(?: (?:each|both|all|mỗi đứa|mỗi người))?`
  const at = (who: string): RegExpExecArray | null => new RegExp(`${ASKS_AT}(?:ask|hỏi|xin) ${who}(?![\\p{L}\\p{N}])(?! to )`, 'iu').exec(all)
  // Behind "tell Kite to" it is Kite that asks: "them" are others then. By its name it is Kite that is asked.
  const isNamed = named !== '' && at(many(named)) !== null, them = at(many(isAlone ? ALL_OF : THEY)), isThem = them !== null && !TELLS_ANOTHER.test(all.slice(0, them.index))
  // "Ask the painter for it": whom they ask is no name, and the message leaves it out.
  const loose = new RegExp(`${ASKS_AT}ask (?!for |${A_FACT} |to )(?:(?!to |for )\\S+ ){1,6}(?:for|${A_FACT}) `, 'iu').exec(all)
  const isLeftOut = new RegExp(`^(?:please )?ask (?:for|${A_FACT}) `, 'iu').test(one) && loose !== null && !TELLS_ANOTHER.test(all.slice(0, loose.index))
  if (!isNamed && !isThem && !isLeftOut) return undefined
  const whom = many(named ? `${named}|${THEY}` : THEY), take = (way: string): string | undefined => new RegExp(way, 'isu').exec(one)?.[1]
  const whole = (lead: string, rest: string): string => `${lead} ${rest}`.replace(/[.?!…]*$/u, '.')
  const thing = take(`^(?:please )?ask (?:${whom} )?(?:me )?for (\\S.*)$`)
  if (thing !== undefined) return whole('Give me', thing.replace(/^(?:its|their|his|her) /iu, 'your '))
  const fact = take(`^(?:please )?ask (?:${whom} )?(${A_FACT} \\S.*)$`)
  if (fact !== undefined) return whole('Tell me', fact)
  const wanted = take(`^(?:hỏi (?:${whom} )?xin|xin) (?:${whom} )?(\\S.*)$`)
  if (wanted !== undefined) return whole('Cho tôi', wanted)
  const known = take(`^hỏi (?:${whom} )?(?:(?:xem|coi|thử|là) )*(\\S.*)$`)
  return known === undefined ? undefined : whole('Cho biết', known)
}
/** "Tell Kite not to print it.", to Kite: "do not print it." [name]: for a RegExp. */
const notTo = (words: string, name: string): string => words.replace(new RegExp(`^(?:please )?(?:tell|ask) ${name} (?:not to|to not) (?=\\S)`, 'iu'), 'do not ')
/** What [who] is to do, of all they said: "Shall I tell Kite: tell Kite to print it., Go ahead?" said whom it is for twice (2026-12-30). */
export function partOf(whole: string, who: string): string {
  const words = askedOf(whole, whole, [who], true) ?? whole
  const name = literal(who), own = notTo(words.trim(), name).replace(new RegExp(`^(?:please )?(?:(?:tell|ask|have|get) ${name}(?: to |: ?)|(?:nhờ |bảo |nhắn |nói (?:với )?)${name}(?:: ?| )|${name}(?: ơi)?[,:] )(?=\\S)`, 'iu'), '')
  return own.replace(/[.!…]+,\s+(\p{L})/gu, (_, first: string) => `, ${first.toLowerCase()}`)
}
/** "Tell Kite to print it.", to Kite: "Print it." They said it of Kite, to Chief, and Kite had got it as it was (2027-01-01). "Kite, tell them to wait" and "nói với Kite là mình đóng cửa" stay as they are. */
export function orderTo(words: string, who: string): string {
  const name = literal(who), own = notTo(words, name).replace(new RegExp(`^(?:please )?(?:(?:tell|ask|have|get) ${name} to |(?:nhờ|bảo|kêu|nhắn|nói với) ${name} (?!(?:là|rằng) ))(?=\\S)`, 'iu'), '')
  return own === words ? words : own.replace(/^\p{Ll}/u, (one) => one.toUpperCase())
}
/** What [who] is to do by an order to it, however it is put: "Have Kite print it." too, which has no "to". [words] as they are where they order it nothing. */
export function orderedOf(words: string, who: string): string {
  const own = partOf(words, who), has = own === words && !/\?\s*$/u.test(words) ? words.replace(new RegExp(`^(?:please )?have ${literal(who)} (?=\\p{L})`, 'iu'), '') : own
  return has === words ? words : has.replace(/^\p{Ll}/u, (one) => one.toUpperCase())
}
/** "Remember to ask Kite for the bill": what Kite is asked or told, and nothing of the asking, for it is not to ask itself. Undefined: they said it another way. */
export function remindedOf(words: string, who: string): string | undefined {
  const name = literal(who), one = words.trim().replace(/[.!…]+$/u, '').replace(/\s+(?:nha|nhé|nhe|please)$/iu, '')
  const [, isAsked, rest] = new RegExp(`^(?:please )?(?:(?:remember|(?:don['’]?t|do not|never) forget) to|nhớ|đừng quên) (?:(ask ${name}(?! to )(?: for| about)?|hỏi ${name})|(?:tell|ask) ${name}(?: to)?|(?:nhờ|bảo|kêu|nhắn|nhắc|nói(?: với)?) ${name})(?::|,)? (\\S.*)$`, 'iu').exec(one) ?? []
  return rest === undefined ? undefined : `${rest.replace(/^\p{Ll}/u, (first) => first.toUpperCase()).replace(/\?+$/u, '')}${isAsked || rest.endsWith('?') ? '?' : '.'}`
}
/** All of [words] stands in what they said themselves ([theirs], a line for each time), piece by piece as they said it. */
export function saidIt(words: string, theirs: string): boolean {
  const lines = theirs.split('\n').map((one) => ` ${plain(one)} `), pieces = words.split(/[.,;:!?…]+(?=\s|$)/u).map(plain).filter(Boolean)
  return pieces.length > 0 && pieces.every((piece) => lines.some((line) => line.includes(` ${piece} `)))
}
/** The longest that is read back to them whole. */
export const MOST_WHOLE = 260
function goesOut(words: string, tongue: Tongue, isWhole = false): string {
  // Chief's own "nhé?" comes behind it.
  const all = words.trim().replace(/(?:[\s,]+(?:nhé|nha|nhá))?[.!?…]*$/iu, '').split(/[.!?…]+\s+/).map((one, at) => (at ? one.replace(/^\p{L}/u, (first) => (/^I(?:\b|['’])/.test(one) ? first : first.toLowerCase())) : one.replace(INSIDE, (first) => first.toLowerCase()))).join(', ')
  if (all.length <= 90 || isWhole) return all
  // At a comma, else at a word that does not hang.
  const cut = all.slice(0, 60), at = cut.lastIndexOf(', '), part = at > 25 ? cut.slice(0, at) : cut.replace(/\s+\S*$/u, '').replace(/(?:[\s,;:–-]+(?:and|or|then|but|the|a|an|to|of|in|on|for|with|my|và|hoặc|rồi|thì|của|cho|với|ở))+$/iu, '')
  return `${part}, ${tongue === 'vi' ? 'và phần còn lại như vừa nói' : 'and the rest as you said it'}`
}
/** Whether they want that told to [who], in their own words. [isWhole]: the words are not theirs, and all of them are said: "the rest as you said it" is
 *  so of nothing that they never said. */
export const tellSaid = (who: string, words: string, tongue: Tongue, isWhole = false): string => { const what = goesOut(partOf(words, who), tongue, isWhole); return tongue === 'vi' ? `[curious] Nói ${who}: ${what} nhé?` : `[curious] Shall I tell ${who}: ${what}?` }
/** So does "Falcon only said that it is at it, but it hasn't said how many." */
export const endsUntold = (text: string, names: string[]): boolean => text.split(/[,;]\s+/u).some((part) => saysUntold(part, names) || /(?:^| )thì chưa (?:có )?ai (?:nói|báo|kể)$/u.test(plain(part)))
/** That an agent has not told it: behind this it is asked (`whoKnows`). */
export const untoldSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `${who} chưa nói.` : `${who} hasn't said.`
/** Nothing carried an order of theirs: said before they are asked for it. */
export const nothingWentSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `[calm] Chưa gửi gì cho ${who}.` : `[calm] Nothing went to ${who} yet.`
/** What they wanted of Chief itself beside an order, and it has no way to do. */
export const cannotSaid = (what: string, tongue: Tongue): string => {
  const its = what.replace(/[\s.!…]+$/u, '').replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())
  return its.length > 60 ? (tongue === 'vi' ? '[sorry] Phần còn lại thì chưa làm được.' : "[sorry] The rest of that I can't do yet.") : tongue === 'vi' ? `[sorry] Còn "${its}" thì chưa làm được.` : `[sorry] As for "${its}", I can't do that yet.`
}
const AGAIN = /(?<=(?:^|[^\p{L}])(?:send|tell|ask|pass|try)(?: (?!to )[^\s?"“]+){0,2})\s+again(?![\p{L}])(?! and again)|(?<=(?:^|[^\p{L}])(?:gửi|nhắn|bảo|hỏi))\s+lại(?![\p{L}])/giu
/** [asks], of what never went: "Shall I send it again?" says that it had. */
export const withoutAgain = (asks: string): string => asks.replace(AGAIN, '')
/** [says] without that one of [names], or any agent, cannot do it: nobody knows that before it is asked. */
export function withoutTheirs(says: string, names: readonly string[]): string {
  const who = ['your agents', ...names.map(literal)].join('|'), none = '(?:none|neither|any) of (?:your|the|them)(?: agents)?|no agent'
  const its = new RegExp(String.raw`(?:^|[\s,;]+(?:(?:and|but|so|và|mà)[\s,]+)?)(?:(?:neither|nor) can (?:${who}|${none})|(?:${none}) can|(?:${who}) (?:can(?:no|['’])t|is(?:n['’]t| not) able|are(?:n['’]t| not) able|(?:cũng )?(?:không|chưa|chẳng)))(?![\p{L}])[^.!?;,]*`, 'giu')
  return sentences(says).map((one) => one.replace(its, '')).filter((one) => /[\p{L}]/u.test(one.replace(/\[\w+\]/gu, ''))).map((one) => (/[.!?…]$/u.test(one) ? one : `${one}.`)).join(' ')
}
/** Whether [said] told them so, and asked whether it goes now. */
export const asksUnsent = (said: string): boolean => /(?:Nothing went to \S.* yet[.]|Chưa gửi gì cho [^.]+[.]) .*[?]$/u.test(said)
/** They do not want it told now. */
export const notToldSaid = (who: string[], tongue: Tongue): string => { const [last, ...more] = [...who].reverse(), all = [more.reverse().join(', '), last].filter(Boolean); return tongue === 'vi' ? `Chưa nói gì với ${all.join(' và ')}.` : `I won't tell ${all.join(' or ')} yet.` }
const STAYS_WHICH = { en: ['[curious] Which ones should stay?', '[curious] What should be left out?'], vi: ['[curious] Giữ lại cái nào?', '[curious] Bỏ lại cái nào?'] } as const
/** Some of it is to be left out, and they have not said what (someStay.ts). */
export const whatStaysSaid = (isRemoved: boolean, tongue: Tongue): string => STAYS_WHICH[tongue][isRemoved ? 0 : 1]
export const asksWhatStays = (said: string): boolean => Object.values(STAYS_WHICH).flat().some((one) => said.endsWith(one.replace(/^\[\w+\] /u, '')))
/** They want it told another time, which Chief cannot promise. */
export const tellNowSaid = (who: string[], words: string, tongue: Tongue): string => { const what = goesOut(who.length === 1 ? partOf(words, who[0]!) : words, tongue), to = list(who, tongue === 'vi' ? 'và' : 'and'); return tongue === 'vi' ? `[curious] Nói ${to} ngay bây giờ: ${what} nhé?` : `[curious] Tell ${to} now: ${what}?` }
/** Whether what they said of an option was the answer. */
export const sendsSaid = (option: string, who: string[], tongue: Tongue): string => { const what = bareOption(option).replace(INSIDE, (first) => first.toLowerCase()), [last, ...more] = [...who].reverse(), all = [more.reverse().join(', '), last].filter(Boolean); return tongue === 'vi' ? `[curious] Gửi ${what} cho ${all.join(' và ')} nhé?` : `[curious] Send ${what} to ${all.join(' and ')}?` }
/** What the model hands over, as code asks it: always with the name, and with all that goes (offerMark.ts). [asks]: it is a question to that agent. */
export function offerSaid(who: string, words: string, tongue: Tongue, asks = words.trim().endsWith('?')): string {
  const what = goesOut(partOf(words, who), tongue, true), isOne = sentences(words).length < 2
  if (asks) return tongue === 'vi' ? `[curious] Hỏi ${who} ‘${what}’ nhé?` : `[curious] Should I ask ${who}, ‘${what}’?`
  if (tongue === 'vi') return `[curious] Bảo ${who} ${isOne ? what : `‘${what}’`} nhé?`
  return isOne && ORDERS.test(plain(words)) ? `[curious] Should I tell ${who} ${toDo(what)}?` : `[curious] Should I tell ${who}, ‘${what}’?`
}
/** "Shop asks: …": whose it is, before what it asks. */
export const TOLD = /^[^?]*?(?<!\p{L})(?:asks|asked|said|says|wrote|writes|hỏi|nói|viết)\s*:\s*/iu
/** What an agent asks, told with its name. The mark stands last: by it all that hears a question knows one. */
export const asksSaid = (who: string, question: string, tongue: Tongue): string => `[curious] ${who} ${tongue === 'vi' ? 'hỏi' : 'asks,'} ‘${question.replace(TOLD, '').replace(INSIDE, (first) => first.toLowerCase()).replace(/\?+$/u, '')}’?`
/** The model would tell [who] something, and handed over nothing that a yes could be to. */
/** They want to hear a question of [who], and none is on the list. */
export const noQuestionSaid = (who: string | undefined, tongue: Tongue): string => tongue === 'vi' ? `[calm] Chưa có câu hỏi nào${who ? ` của ${who}` : ''} đang chờ.` : `[calm] I have no open question${who ? ` from ${who}` : ''}.`
/** What they most likely said, asked back with what it is for and whom it goes to: "Navy?" said neither, and the yes to it went to another agent (2026-12-31). */
export function saidBackTo(option: string, { topic, who }: { topic?: string; who: string }, tongue: Tongue): string {
  const isBare = isAnswerAlone(bareOption(option)), its = isBare && tongue === 'en' ? `A ${bareOption(option).replace(INSIDE, (first) => first.toLowerCase())}` : bareOption(option), at = topic?.replace(/^the /iu, '').replace(INSIDE, (first) => first.toLowerCase())
  // "The beta: open it, to Site?": what is to be done with it, and not what it is.
  const act = startsDoing(option, tongue) || startsDoing(option, 'en') || /(?:^| )(?:it|them|nó)(?= |$)/u.test(plain(option))
  if (act && at && !shares(option, at)) return `${topic!.replace(/^\p{Ll}/u, (first) => first.toUpperCase())}: ${its.replace(INSIDE, (first) => first.toLowerCase())}, ${tongue === 'vi' ? `gửi ${who} nhé` : `to ${who}`}?`
  if (act) return `${its}, ${tongue === 'vi' ? `gửi ${who} nhé` : `to ${who}`}?`
  if (tongue === 'vi') return `${its}${at ? ` cho ${at}` : ''}, gửi ${who} nhé?`
  return `${its}${at ? ` for the ${at}` : ''}, to ${who}?`
}
/** The same behind what the model wrote of a long one: "The primer up front, yes?" */
export const toWhomSaid = (text: string, who: string, tongue: Tongue): string => `${text.replace(/[,\s]*(?:yes|right|correct|is that right|đúng không|phải không|nhé|nha)?\s*\?\s*$/iu, '')}, ${tongue === 'vi' ? `gửi ${who} nhé` : `to ${who}`}?`
/** What Chief had asked to send, asked once more: they have heard all of it a moment ago. */
export const sendItSaid = (who: string[], tongue: Tongue): string => (tongue === 'vi' ? `[curious] Gửi cho ${list(who, 'và')} nhé?` : `[curious] Shall I send it to ${list(who, 'and')}?`)
/** What they want read has its answer. */
export const hasAnswerSaid = (who: string, option: string, tongue: Tongue): string => { const its = bareOption(option).replace(INSIDE, (first) => first.toLowerCase()); return tongue === 'vi' ? `[calm] Câu đó trả lời ${who} rồi: ${its}.` : `[calm] ${who} has your answer: ${its}.` }
export const whatSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `[curious] Nhắn gì cho ${who}?` : `[curious] What should I tell ${who}?`
/** What was said to it cannot be told from what is another's. */
export const whatToDoSaid = (who: string, tongue: Tongue): string => tongue === 'vi' ? `[curious] ${who} cần làm gì?` : `[curious] What should ${who} do?`
export const ORDERS = /^(?:add|allow|ask|begin|book|bring|build|buy|cancel|change|check|clean|clear|close|continue|copy|cut|delay|delete|deploy|do|double|drop|empty|finish|fix|get|give|go|hold|keep|leave|let|look|make|merge|move|open|order|pause|pay|pick|play|post|publish|pull|push|put|raise|release|remove|rename|replace|restart|run|save|send|set|share|ship|show|sign|skip|start|stay|stop|swap|switch|take|tell|test|throw|try|turn|use|wipe|wait|write)(?= |$)/i
/** It says what is done, and not which one: "keep it closed", and not "Monday". */
/** "To print it", and "not to print it" of "don't print it". */
export const toDo = (words: string): string => (/^(?:do not|don['’]t) /iu.test(words) ? words.replace(/^\S+(?: not)? /iu, 'not to ') : `to ${words}`)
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
const A_PLACE = /^(?:in|on|at|by|for|from|to|of|after|before|until|during|with|without|within|under|over|above|below|between|behind|beside|near|next to|along|around|across|through)(?= )/iu
/** Nobody picked one of the ways: no advice is made up. */
const NO_VIEW: Record<Tongue, string> = { en: '[calm] I can\'t tell which is better.', vi: '[calm] Chưa rõ cách nào hơn.' }
/** Chief's own view, by code: what it would pick, and why. Both were written as the decision was opened. Undefined when they are in
 *  another language than theirs. */
export function viewSaid(d: { options: string[]; pick: number; why: string }, tongue: Tongue): string | undefined {
  if (d.options[d.pick] === undefined) return NO_VIEW[tongue]
  // An option may be in their own voice: "I'll add the key tonight".
  const option = bareOption(d.options[d.pick]!).replace(/^(?:(?:I|we)(?:['’]ll| will|['’]d| would| can)|let me|let['’]s|(?:tôi|anh|em|chị|mình) sẽ|để (?:tôi|anh|em|chị|mình))\s+(?=\S)/iu, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase()), why = d.why.trim().replace(/([^.!?…])$/, '$1.')
  if (!option || option.length > 80 || why.length > 120 || tongueOf(option) !== tongue || (why && tongueOf(why) !== tongue)) return undefined
  const said = option.replace(INSIDE, (first) => first.toLowerCase())
  // "I'd go with on the shady side." is no English.
  return `[calm] ${tongue === 'vi' ? 'Nên ' : `I'd ${ORDERS.test(option) ? '' : A_PLACE.test(option) ? 'say ' : 'go with '}`}${said}.${why && ` ${why}`}`
}
/** Why Chief would do it, where only the model of their own picked that (own.ts): it gives no reason, and none is made up. */
export const BY_THEIRS: Record<Tongue, string> = { en: '[calm] It goes by what you chose before, with ones like it.', vi: '[calm] Dựa theo những lần trước, với việc giống vậy.' }
/** Why they are asked, by code, from what was written as it was opened: why it is theirs, and the question again, or [ofView] why Chief
 *  would pick what it just said. Undefined where that is in another language, or they have heard it: [before] is what Chief said last. */
export function whySaid(d: { because?: string; why: string; spoken: string }, ofView: boolean, tongue: Tongue, before = ''): string | undefined {
  if (ofView && !d.why) return BY_THEIRS[tongue]
  const reason = (ofView ? d.why : d.because ?? '').trim().replace(/([^.!?…])$/, '$1.')
  if (!reason || reason.length > 100 || tongueOf(reason, tongue) !== tongue || plain(before).includes(plain(reason))) return undefined
  const asks = ofView ? '' : questionsIn(d.spoken)
  return `[calm] ${[reason, tongueOf(asks, tongue) === tongue ? asks : ''].filter(Boolean).join(' ')}`
}
const OFFERS = /\b(?:shall|should|can|could|want me to|like me to) (?:I )?(?:go (?:and )?)?ask\b|(?:^|[^\p{L}])hỏi (?=.*(?:nhé|nha|không|chứ|xem)\?$)/iu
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
const TELLS_IT = /^(.*\b(?:(?:shall|should|can|could|may) I|want me to|like me to) (?:tell|ask) |(?:.*[^\p{L}])?(?:bảo|nói với|nhắn|hỏi) )(?:it|him|her|this one|that one|nó)(?= .*\?$)/iu
/** "Should I tell it to stop?": the same with a name in it, where it asks that of one with none. */
export const itTold = (question: string): ((name: string) => string) | undefined => (TELLS_IT.test(question) ? (name) => question.replace(TELLS_IT, (_, lead: string) => lead + name) : undefined)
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
const UNSEEN = /^(?:(?:I|we) (?:have not|haven['’]t|have) (?:seen|heard|read) (?:anything|nothing)|(?:nobody|no one)(?: has|['’]s) (?:said|told|written)|(?:em |tôi |mình )?(?:chưa|không) (?:thấy|nghe) (?:gì|ai|có gì)|chưa (?:có )?ai (?:nói|báo|viết))/iu
/** "Falcon hasn't said how long it takes.", "Nobody has said yet.", "Falcon chưa nói mất bao lâu.": what they ask nobody has told. "Falcon hasn't said anything new." is how it stands. */
export const saysUntold = (text: string, names: string[]): boolean => {
  const who = ['it', 'they', ...names.map(plain).filter(Boolean)].join('|'), ai = ['nó', 'bên đó', ...names.map(plain).filter(Boolean)].join('|')
  const said = '(?:said|say|told|tell|mentioned|mention|written|given)', noi = '(?:nói|báo|viết|kể|cho biết|ghi|nhắc)'
  return new RegExp(`^(?:(?:but|so|and|well|mà|thì|à) )*(?:(?:nobody|no one|none of them) (?:has |have )?(?:yet )?${said}|(?:${who}) (?:(?:has|have) (?:not|never)|hasn t|haven t|did not|didn t|does not|doesn t)(?: (?:yet|really|actually))? ${said}|(?:(?:${ai}) (?:vẫn |cũng )?)?chưa (?:có )?(?:ai |thấy ai )?${noi})(?= |$)(?! (?:anything|a word|much|more|gì)(?:$| (?:yet|new|more|else|since|to you|today|cả|thêm|mới|hết|nữa)))`, 'u').test(plain(text))
}
/** What is so already of an agent: what it has, had or did. "Moves", "goes ahead" and "drops" may be from now on, because of them. */
const STATE = /^(?:(?:already|still|also|just|only) )*(?:has|had|uses|shows|reads|lists|wrote|made|put|built|\p{L}{2,}ed) \S/u
/** Word from here to an agent, or what it does because of it. */
const CONVEYS = /(?:^| )(?:i|me|my|we|us|you|your|told|asked|informed|notified|pinged|reminded|briefed|contacted|confirmed|received|agreed|updated|heard|knows?|aware|messages?|words?|notes?|noted|orders?|answers?|requests?|instructions?|corrections?|updates?|changes?|go ahead|green light|all clear|okay|passed|sent|been|given|everything|on (?:its|the) way|(?:has|had) (?:it|that|them|this)|picked|start(?:s|ed)?|stop(?:s|ped)?|wait(?:s|ed)?|rest(?:s|ed)?|paused?|will|ll|gonna|going|from (?:now|here|today)|right away)(?= |$)|(?: now| today| next| then)$/u
/** They ask what Chief did or whether word reached somebody, or would have it done: "Can Kite move it?" is an order. */
const OF_SENDING = /(?:^| )(?:you|your|i|my|told|tell|asked|sent|send|messages?|words?|orders?|answer|hear|heard|knows?|chief|up to date|able)(?= |$)|^(?:(?:so|and|but|well|okay|ok|hey|then) )*(?:can|could|will|would|should|may|might|shall)(?= )/u
/** "Docs already has the new time.", to "Did Docs get the new time?": how [who], whom they ask about, stands. Nothing in it is of word that went there. In English alone, and only what is plain:
 *  anything else is read (claims.ts). */
export const tellsItsState = (heard: string, text: string, who: string): boolean => {
  const said = ` ${plain(heard)} `, name = plain(who), one = plain(text)
  if (!name || !isQuestion(heard) || !said.includes(` ${name} `) || OF_SENDING.test(said.replaceAll(` ${name} `, ' ').trim())) return false
  const at = one.startsWith(`${name} `) ? one.slice(name.length + 1) : ''
  // "Mail has it: the invitation now says one in the afternoon.": what it has is told behind it. "Mail has it." alone may be of word that went.
  const shown = /^(?:already )?has it /u.test(at) ? plain(/^[^:;–—]*\bhas it\s*[:;–—]\s*(.+)$/u.exec(text)?.[1] ?? '') : ''
  if (shown) return / (?:says|reads|shows) \S/u.test(shown) && !CONVEYS.test(shown)
  return STATE.test(at) && content(at).length > 0 && !CONVEYS.test(at)
}
const UNTOLD_EN = /(?:said|say|told|tell|mentioned|mention)(?: (?:yet|you|us|me|anyone))? ((?:what|which|who|whose|when|where|why|how|whether|if) [^,;:–—.!]+)/iu, UNTOLD_VI = /(?:nói|báo|kể|cho biết) (?!(?:gì|rõ|ra)(?= |[.,;]|$))([^,;:–—.!]+)/iu
/** What it is that nobody has told: "what it is called", of "Nobody has said what it is called, Shop would know." */
export const untoldWhat = (text: string, tongue: Tongue): string => (tongue === 'vi' ? UNTOLD_VI : UNTOLD_EN).exec(text)?.[1]?.replace(/ yet$/iu, '').trim() ?? ''
/** [text] is that nobody has said it, and asks nothing. */
export const saysUnseen = (text: string): boolean => UNSEEN.test(text) && !text.includes('?')

/** How work stands, told to its owner in the words of those who build it: what is wrong with that. */
export function notPlain(text: string, heard: string): string | undefined {
  const builders = buildersWords(text, heard)
  return builders.length ? `They do not know what ${builders.slice(0, 3).map((word) => `"${word}"`).join(', ')} means.` : undefined
}
/** Those of its sentences that are in their language. */
export const inTongue = (text: string, tongue: Tongue): string => sentences(text).filter((one) => !wrongTongue(one, tongue)).join(' ')
/** All that [text] tells beside its question was in [heard] already, or it tells nothing. */
export const tellsNothingNew = (text: string, heard: string, alike: (a: string, b: string) => number, most: number): boolean => sentences(text).filter((one) => !one.endsWith('?')).every((one) => saysAgain(one, heard, alike, most))
/** One of the sentences of [text] is [one] again, or nearly. */
export const saysAgain = (one: string, text: string, alike: (a: string, b: string) => number, most: number): boolean => sentences(text).some((other) => alike(other, one) >= most)

/** One agent in a sentence of code's own, when the model's does not come at once: [words] is the last thing it wrote. */
export function glanceSaid({ name, state, at, words }: { name: string; state: ChiefState; at: string; words: string }, tongue: Tongue, now = Date.now()): string {
  const first = sentences(sayable(words, 400))[0] ?? ''
  const said = first.length <= 130 ? first : `${first.slice(0, 129).replace(/\s+\S*$/, '')}…`
  const told = said && !/[.!?…]$/.test(said) ? `${said}.` : said
  if (tongue === 'vi') {
    const is = state === 'working' ? `${name} đang làm.` : state === 'failed' ? `${name} dừng vì lỗi.` : state === 'idle' || state === 'asking' ? `${name} xong ${clockThen(at, now, tongue)}.` : `${name} đã đóng.`
    return told ? `${is} Lần cuối nó viết: ${told}` : is
  }
  const is = state === 'working' ? `${name} is at work.` : state === 'failed' ? `${name} stopped on a failure.` : state === 'idle' || state === 'asking' ? `${name} finished ${clockThen(at, now, tongue)}.` : `${name} is closed.`
  return told ? `${is} It last said: ${told}` : is
}

/** What was answered while they were away to what they had asked for themselves: [says], in the agent's own words, or what it is about. */
export function answersSaid(all: Array<{ who: string; asked: string; says?: string; isDone?: boolean }>, tongue: Tongue): string {
  const isVi = tongue === 'vi'
  return all.slice(0, 2).map(({ who, asked, says, isDone }) => says ? `${who} ${isVi ? 'báo' : 'says'}: ${says}.` : `${who} ${isDone ? isVi ? 'làm xong việc này' : 'is done with this' : isVi ? 'đã dừng ở việc này' : 'has stopped on this'}: ${asked}.`).join(' ')
}
/** What is put off, and no time was named: when it is asked again, as it is. */
export function hoursSaid(until: number, now: number, tongue: Tongue): string {
  const hours = (until - now) / 3_600_000
  return Math.abs(hours - 1) < 0.02 ? SHORT.later[tongue] : thenSaid(until, now, tongue)
}
/** A yes, and nothing is open: [then]: when that is asked again which they had put off. */
export const noYesSaid = (then: string, tongue: Tongue): string => `${tongue === 'vi' ? 'Giờ không có gì chờ trả lời.' : 'Nothing waits for a yes now.'} ${then.replace(/^\[\w+\] /u, '')}`
/** What is said when there is no answer to give. */
export const SAID = {
  forMe: { en: '[curious] Was that for me?', vi: '[curious] Câu vừa rồi là cho Chief à?' },
  closer: { en: '[calm] You sound far away. {question}', vi: '[calm] Nghe xa quá. {question}' },
  /** Who answers "You sound far away. Shall I ...?" from where they sit does not know that it has to be said from nearer. */
  comeCloser: { en: '[calm] Come a little closer and say yes.', vi: '[calm] Lại gần hơn một chút rồi nói có nhé.' },
  /** And who said no, or picks one of two. */
  againCloser: { en: '[calm] Come a little closer and say it again.', vi: '[calm] Lại gần hơn một chút rồi nói lại nhé.' },
  /** Their no from there, to an order that waits for their yes. */
  noneFromFar: { en: '[calm] Okay, nothing sent.', vi: '[calm] Được, chưa gửi gì cả.' },
  sayCloser: { en: 'Could you say that again, closer to me?', vi: 'Lại gần nói lại giúp nhé?' },
  open: { en: 'Got it. Still open: {question}', vi: 'Nghe rồi. Vẫn còn câu này: {question}' },
  openStill: { en: 'Got it. That question is still open.', vi: 'Nghe rồi. Câu hỏi đó vẫn còn.' },
  notIn: { en: 'I only got part of that. Could you say the whole message again?', vi: 'Mới nghe được một phần. Nói lại cả câu giúp nhé?' },
  shorter: { en: 'That is more than I can read back. Could you say it shorter?', vi: 'Dài quá, đọc lại không hết. Nói gọn hơn giúp nhé?' },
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
  ruleAsks: { en: "Got it. I'll ask you first each time.", vi: 'Đã rõ. Lần nào cũng sẽ hỏi lại trước.' },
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
  /** The quiet that they wanted is over. */
  talksAgain: { en: '[cheerful] Speaking up again.', vi: '[cheerful] Nói lại đây.' },
  /** Chief broke as it sent, and nothing shows what came of that. */
  maybeWent: { en: "[concerned] I can't tell whether that got there.", vi: '[concerned] Không rõ câu đó đã tới nơi chưa.' },
  /** There is no clock but for a question that waits. */
  noReminders: { en: "[sorry] I can't set reminders yet.", vi: '[sorry] Hiện chưa đặt được lời nhắc.' },
  cannot: { en: '[sorry] I cannot do that yet.', vi: '[sorry] Việc đó chưa làm được.' },
  unseen: { en: '[sorry] I have not seen anything about that.', vi: '[sorry] Chưa thấy gì về việc đó.' },
  /** Of their own mind, where nothing in the talk tells it. */
  notToldMe: { en: '[calm] You have not told me that yet.', vi: '[calm] Chuyện đó chưa nghe nói tới.' },
  nothingOfIt: { en: '[calm] Nobody has said anything of it.', vi: '[calm] Chưa ai nói gì về cái đó.' },
  noAnswer: { en: '[sorry] I have no answer to that.', vi: '[sorry] Câu này chưa trả lời được.' },
  /** There was one, and it may not be said as it was. */
  notSure: { en: "[sorry] I can't say that for sure.", vi: '[sorry] Câu này chưa nói chắc được.' },
  /** Twice nothing could be made of what was heard, where others speak: they lead from here. */
  loud: { en: "[calm] It's too noisy for me to hear clearly. I'll pause here.", vi: '[calm] Ở đây ồn quá, nghe không rõ. Tạm dừng nhé.' },
  worksOn: { en: 'It works on meanwhile.', vi: 'Trong lúc đó nó vẫn làm tiếp.' },
  again: { en: '[curious] Send it again?', vi: '[curious] Gửi lại nhé?' },
  /** To what cannot be taken back they said neither yes nor no. */
  unsure: { en: "[calm] That wasn't a clear yes, so nothing was sent.", vi: '[calm] Chưa rõ là đồng ý, nên chưa gửi gì cả.' },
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
  readsApps: { en: '[cheerful] I read your agents in other apps now, too.', vi: '[cheerful] Giờ Chief đọc cả agent trong các ứng dụng khác nữa.' },
  isReady: { en: 'Ready when you are.', vi: 'Sẵn sàng nhé.' },
  whichOne: { en: '[curious] Who should I tell?', vi: '[curious] Nhắn cho ai đây?' },
  whichStops: { en: '[curious] Who should I tell to stop?', vi: '[curious] Nhắn ai dừng lại đây?' },
  whom: { en: '[curious] Who should I tell, and what should I say?', vi: '[curious] Nhắn cho ai, và nhắn gì?' },
  closed: { en: '[concerned] That agent is closed now. Nothing was sent.', vi: '[concerned] Agent đó đã đóng rồi. Chưa gửi gì cả.' },
  preparing: { en: "[concerned] I'm still getting ready. Give me a few minutes.", vi: '[concerned] Chief đang chuẩn bị, chờ vài phút nhé.' },
  setupNetwork: { en: "[concerned] I can't get online to finish setting up. I'll keep trying.", vi: '[concerned] Chưa vào được mạng để chuẩn bị xong. Chief sẽ thử tiếp.' },
  setupRests: { en: "[concerned] I can't finish setting up today. I'll try again tomorrow.", vi: '[concerned] Hôm nay chưa chuẩn bị xong được. Mai Chief sẽ thử tiếp.' },
  setupDisk: { en: "[concerned] This computer is out of space, so I can't finish setting up.", vi: '[concerned] Máy này hết chỗ trống nên Chief chưa chuẩn bị xong được.' },
} as const satisfies Record<string, Record<Tongue, string>>
/** Whether it is still needed: "that" where they have just heard of it, else by its name. "Forget it." came six sentences after the question, and
 *  "So you don't need that one any more?" told them nothing of what they let go of (the walk, 2026-12-29). */
export const needlessSaid = (topic: string | undefined, tongue: Tongue): string => (topic === undefined ? SAID.needless[tongue] : tongue === 'vi' ? `[curious] ${topic}: không cần nữa, đúng không?` : `[curious] ${topic}: not needed any more?`)
/** Chief asks for their words again, and nothing else: whatever was asked before is not what a yes to this is to. "Which one is that?" "Say that
 *  once more?" "Okay." deleted a banner (2026-12-29). Half of what they said is asked for in the same words, and is still to what was asked before. */
/** That it was heard, and the question once more: no more than that it is open where they know it ([isKnown]), or where it says nothing by itself ("Okay?"). */
export function heardOpenSaid(spoken: string, isKnown: boolean, tongue: Tongue): string {
  const question = sentences(spoken).findLast((one) => one.endsWith('?')) ?? ''
  return isKnown || content(question).length < 2 || tongueOf(question, tongue) !== tongue ? SAID.openStill[tongue] : SAID.open[tongue].replace('{question}', () => question)
}
/** They were told that it was heard, and that the question is open still: what they said stands with that question (standsWith.ts). */
export const saysStillOpen = (said: string): boolean => [SAID.open, SAID.openStill].some((one) => Object.values(one).some((way) => said.includes(way.replace(' {question}', ''))))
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
/** Chief has asked for the rest so. */
export const asksRest = (said: string): boolean => /… (?:what|gì)\?$/u.test(said.trim())
const REST_WORDS = 8
const HEADS = new Set(content('and but only except unless until if when yes và nhưng chỉ trừ miễn khi nếu ừ'))
/** Chief could not put all of what they said to them, and asked for it: no yes to that is one to what it had asked before. */
export const asksHalf = (said: string): boolean => Object.values(SAID.notIn).some((one) => said.endsWith(one)) || /… (?:what|gì)\?$/u.test(said) || /(?:^| )(?:(?:I only heard|Chỉ nghe được): |\p{Lu}\p{L}+ (?:what|sao|gì nữa)\? )/u.test(said) && asksWhole(said)
/** Chief asked for the whole of what they said once more. */
export const asksWhole = (said: string): boolean => [SAID.unsent, SAID.whole, SAID.notIn].flatMap((one) => Object.values(one)).some((one) => said.endsWith(sentences(one).at(-1)!))
/** Chief could not answer what they asked. */
export const hadNoAnswer = (said: string): boolean => [SAID.noAnswer, SAID.notSure].flatMap((one) => Object.values(one)).some((one) => said.endsWith(one.replace(/^\[\w+\] /, '')))
