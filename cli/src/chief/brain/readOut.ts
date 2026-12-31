/**
 * "Yes, read me Shop's question.", "Ừ, đọc câu hỏi của Shop đi.": they want to hear what an agent asks. Code has the very words of it, so no model is
 * asked. One had told of the question in its own words, that was taken for a claim that something went, and they heard nothing for 14 s (2026-12-31).
 */
import { plain } from './heard.js'
import { heardAs } from './nearName.js'
import { handles, mentioned, NAMED } from './names.js'
import type { ChiefAgent } from '../types.js'
import { isEveryday, led } from './words.js'

const HEAD = `^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'stops'], 'go (?:on|ahead)|of course|go for it|i (?:want|d like|would like)(?: you)? to|(?:let|have) (?:me|us|s)|would you|will you|được rồi|cho(?: (?:anh|chị|em|tôi|mình|tui))?|anh|chị|em|tôi|mình|muốn|để')}`
const TAIL = '(?: (?:please|now|then|again|out|aloud|loud|out loud|to me|to us|for me|chief|thanks|whole|in full|once more|one more time|một lần nữa|lần nữa|đi|nhé|nha|nào|xem|xem nào|với|lại|lên|coi|vậy|thế|đó|đấy|ạ|giúp|cho|nghe|anh|chị|em|tôi|mình|tui|luôn))*$'
/** "Both of Shop's questions", "the two": more than one is wanted. */
const MANY = 'both|all|every|each|two|three|2|3', MANY_VI = 'cả|hết|tất cả|các|những|mấy|hai|ba'
const ITS = `(?:(?:the|that|this|of|its|their|his|her|whole|open|waiting|${MANY}) )*(?:@ (?:s )?)?(?:(?:${MANY}|open|waiting) )*(?:question|questions)(?: (?:from|of|by) @)?`, ITS_VI = `(?:(?:cái|nguyên|${MANY_VI}) )*(?:câu hỏi|câu)(?: (?:của|bên|từ))?(?: @)?(?: (?:đó|này|ấy))?`
const WANTS_MANY = new RegExp(`(?:^| )(?:questions|${MANY}|${MANY_VI})(?= |$)`, 'u')
/** It says whose, or that it is a question: this can be nothing else, whenever it is said. */
const QUESTION = new RegExp(`${HEAD}(?:${[
  `(?:read|say|tell|give|hear|repeat|play)(?: (?:me|us|out|to me))* (?:${ITS}|(?:it|that) from @|@|what @ (?:asks|asked|is asking|s asking|wants to know))`,
  `what(?: (?:is|was|are|s))? ${ITS}`, '(?:the )?@ (?:s )?questions?(?: (?:again|once more|one more time))', '(?:lại )?(?:câu hỏi|câu) (?:của |bên )?@ (?:lại|(?:một )?lần nữa)', 'what (?:does|did|is|was|s) @ (?:ask|asks|asking|asked|want to know|want from me)', 'what @ (?:asks|asked|is asking)',
  `(?:đọc|nói|nghe|kể|nhắc)(?: (?:cho|anh|chị|em|tôi|mình|tui|nghe|lại))* ${ITS_VI}`, '@ (?:đang )?hỏi (?:cái )?gì(?: (?:nói|đọc))?', `${ITS_VI} (?:là )?(?:gì|sao)`,
].join('|')})${TAIL}`, 'u')
/** Of what Chief has just said that it has, or asked: "read it to me", "OK, what is it?", "what does Shop want?". */
const IT = new RegExp(`${HEAD}(?:${[
  '(?:read|say|tell|give|hear|play)(?: (?:me|us|it|that|this|out|about it|more|all of it))*', 'what(?: (?:is|was|s))? (?:it|that|this|up)(?: about)?', 'what (?:does|did|do) (?:@|it|they|he|she|you) (?:want|need|say|have)(?: to (?:know|ask))?(?: (?:from|of) (?:me|us))?', 'ask away', '(?:read|give|tell|let)(?: me)?(?: hear)? the one (?:from|of) @', '(?:tell me )?what @ (?:wants|needs|says|has)', 'shoot|fire away|i m listening|i m all ears',
  '(?:đọc|nói|kể|nghe)(?: (?:cho|anh|chị|em|tôi|mình|tui|nghe|xem|đi|lên|thử))*', '(?:cái |chuyện |việc |có )?(?:gì|chuyện gì|việc gì)', '@ (?:đang )?(?:cần|muốn(?: hỏi)?|nói)(?: (?:cái )?gì)?', '(?:có )?hỏi gì(?: (?:thì )?hỏi)?',
].join('|')})${TAIL}`, 'u')

/** They ask about whoever Chief has just offered to tell of, or what it was to be about, [#]: "What's going on with Shop?", "Tell me about the bread bags." Or they choose, and have not heard between what: "Go with the second one." */
const OFFERED = new RegExp(`${HEAD}(?:${[
  'what(?: (?:is|was|s|does|did))? (?:going on|up|happening|new|the matter|wrong|the news|it|that)(?: (?:with|at|from|about|for))? (?:@|#)', 'what (?:about|of) (?:@|#|it|that)', '(?:tell me|let s hear|let me hear|hear|talk)(?: (?:more|all))? (?:about|of|from) (?:@|#|it|that)', '(?:what|which)(?: (?:is|are|were|s))? (?:the |my )?(?:options|choices|two)', '#', 'what does (?:@|it) (?:need|want)(?: .*)?',
  '(?:@ )?(?:i ll |i will |let s |we ll )?(?:go with|take|pick|choose|do) (?:the )?(?:first|second|third|last|other)(?: (?:one|option|choice))?', '(?:@ )?(?:the )?(?:first|second|third|last)(?: (?:one|option|choice))',
  '@ (?:đang )?(?:có )?(?:chuyện|việc|vụ)(?: (?:gì|sao))?', '(?:có )?(?:chuyện|việc) (?:gì|sao) (?:với|bên) @', '(?:nói|kể|nghe)(?: (?:cho|anh|chị|em|mình|nghe|xem))* (?:về|chuyện|vụ) (?:@|#)', '(?:@ )?(?:chọn|lấy) (?:cái|câu|phương án) (?:đầu|đầu tiên|thứ (?:nhất|hai|ba)|cuối|kia)',
].join('|')})${TAIL}`, 'u')
/** What [heard] is to the offer to hear of [of], about [topic]. "Shah, go with the second one." calls that one, by its sound. */
export function wantsOffered(heard: string, agents: ChiefAgent[], { of, topic = '' }: { of: string; topic?: string }): boolean {
  const own = handles(agents).get(of) ?? '', called = /^(\p{Lu}\p{L}+), (?=\S)/u.exec(heard.trim())?.[1], isCalled = called !== undefined && !isEveryday(called.toLowerCase()) && heardAs(called, own) >= CALLED
  const words = isCalled ? heard.trim().slice(called.length + 2) : heard, named = mentioned(agents, words).filter(({ score }) => score >= NAMED)
  if (named.some(({ agent }) => agent.id !== of)) return false
  const about = plain(topic), said = named.reduce((text, one) => text.replace(` ${plain(one.heard)} `, ' @ ').replace(` ${plain(one.heard)}s `, ' @ '), ` ${plain(words)} `)
  return OFFERED.test((about ? said.replace(` ${about} `, ' # ').replace(' the # ', ' # ') : said).trim())
}
const CALLED = 0.66
/** They choose among the options of what they have not heard, by place alone: which of [count] that is. "Shop. Go with the second option." */
export function placeChosen(heard: string, count: number): number | undefined {
  const [, first, last] = CHOOSES.exec(plain(heard)) ?? [], at = last ? count - 1 : first ? PLACES.findIndex((one) => one.split(' ').includes(first.split(' ').at(-1)!)) : -1
  return at >= 0 && at < count ? at : undefined
}
const PLACES = ['first đầu nhất', 'second hai', 'third ba']
const CHOOSES = /^(?:\S+ ){0,3}?(?:(?:go|going) with|take|pick|choose|chọn|lấy) (?:the |cái |phương án )?(?:(first|second|third|đầu|thứ (?:nhất|hai|ba))|(last|cuối))(?: tiên)?(?: (?:one|option|choice))?(?: (?:please|then|for me|đi|nha|nhé))*$/u
const BY_PLACE = /^(?:(?:ok|okay|yes|yeah|so|well|and|then|please|ừ|dạ|rồi) )*(?:(?:i ll|i will|we ll|we will|let s|i d|i would|it should|should|to) )?(?:(?:go|going|goes) (?:with|for)|take|takes|pick|choose|use|do|chọn|lấy|dùng|làm|theo)? ?(?:the |cái |câu |phương án )*(?:(first|second|third|đầu|thứ (?:nhất|hai|ba))|(last|cuối)|(?:option|number|choice|số|phương án|cách) (?:number )?(one|two|three|1|2|3|một|hai|ba))(?: (?:tiên|cùng))?(?: (?:one|option|choice))?(?: (?:please|then|for me|đi|nha|nhé|ạ|luôn))*$/u
const PLACED = [/^(?:first|đầu|thứ nhất|one|1|một)$/u, /^(?:second|thứ hai|two|2|hai)$/u, /^(?:third|thứ ba|three|3|ba)$/u], ONE_AT = ['the first one', 'the second one', 'the third one']
/** They name the agent, and of what it asks a place in the list and nothing else: "Shop, go with the second option.", "Tell Shop the first one." Said as heard.ts reads a place. */
export function placeFor(heard: string, agents: ChiefAgent[], id: string): string | undefined {
  if (heard.includes('?')) return undefined
  const named = mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  if (!named.length || named.some(({ agent }) => agent.id !== id)) return undefined
  // "Shop, option one." has "Shop option" for a name, as "the Shop one" is.
  const own = plain(handles(agents).get(id) ?? ''), left = named.reduce((text, one) => text.replace(` ${own && ` ${plain(one.heard)} `.includes(` ${own} `) ? own : plain(one.heard)} `, ' @ '), ` ${plain(heard)} `).replace(/ (?:(?:please )?(?:tell|bảo|nói|nhắn|kêu|for|to|with|cho|với|bên) )?@ /u, ' ').replace(/\s+/gu, ' ').trim()
  const [is, first, last, number] = BY_PLACE.exec(left) ?? [], at = is === undefined ? -1 : PLACED.findIndex((one) => one.test(first ?? number ?? ''))
  return last ? 'the last one' : ONE_AT[at]
}
/** To read is of the very words of it. */
export const READS = /(?:^|\s)(?:read|đọc)(?!\p{L})/iu

const NEEDS = /(?:^| )(?:needs?|wants?|asks?|asked|asking|waits?|waiting|questions?|things|cần|muốn|hỏi|chờ|đợi|chuyện|câu)(?= |$)/u
/** They ask what somebody wants of them, and not for one thing of it: what is left out of the answer is said then. */
export const wantsAll = (heard: string): boolean => { const said = plain(heard); return NEEDS.test(said) || WANTS_MANY.test(said) }
/** They want to hear a question: of whom, where they say, and whether it is all that one asks. [isUp]: Chief has just asked for a minute, or that very question. */
export function wantsRead(heard: string, agents: ChiefAgent[], isUp: boolean): { of?: string; all?: true } | undefined {
  // "Shops question": the voice writes no apostrophe, and that is no other name.
  const own = handles(agents), words = plain(heard).split(' ').map((word) => { const its = [...own.values()].find((name) => `${plain(name)}s` === word); return its ? plain(its) : word }).join(' ')
  const named = mentioned(agents, words).filter(({ score }) => score >= NAMED), whose = new Set(named.map(({ agent }) => agent.id))
  if (whose.size > 1) return undefined
  const said = named.reduce((text, one) => text.replace(` ${plain(one.heard)} `, ' @ '), ` ${words} `).trim()
  return QUESTION.test(said) || (isUp && IT.test(said)) ? { of: [...whose][0], ...(QUESTION.test(said) && WANTS_MANY.test(said) && { all: true as const }) } : undefined
}
