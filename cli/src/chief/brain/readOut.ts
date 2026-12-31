/**
 * "Yes, read me Shop's question.", "Ừ, đọc câu hỏi của Shop đi.": they want to hear what an agent asks. Code has the very words of it, so no model is
 * asked. One had told of the question in its own words, that was taken for a claim that something went, and they heard nothing for 14 s (2026-12-31).
 */
import { plain } from './heard.js'
import { handles, mentioned, NAMED } from './names.js'
import type { ChiefAgent } from '../types.js'
import { led } from './words.js'

const HEAD = `^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'stops'], 'go (?:on|ahead)|of course|go for it|i (?:want|d like|would like)(?: you)? to|(?:let|have) (?:me|us|s)|would you|will you|được rồi|cho(?: (?:anh|chị|em|tôi|mình|tui))?|anh|chị|em|tôi|mình|muốn|để')}`
const TAIL = '(?: (?:please|now|then|again|out|aloud|loud|out loud|to me|to us|for me|chief|thanks|whole|in full|đi|nhé|nha|nào|xem|xem nào|với|lại|lên|coi|vậy|thế|đó|đấy|ạ|giúp|cho|nghe|anh|chị|em|tôi|mình|tui|luôn))*$'
const ITS = '(?:(?:the|that|this|its|their|his|her|whole|open|waiting) )*(?:@ (?:s )?)?(?:question|questions)(?: (?:from|of|by) @)?', ITS_VI = '(?:(?:cái|nguyên) )*(?:câu hỏi|câu)(?: (?:của|bên|từ))?(?: @)?(?: (?:đó|này|ấy))?'
/** It says whose, or that it is a question: this can be nothing else, whenever it is said. */
const QUESTION = new RegExp(`${HEAD}(?:${[
  `(?:read|say|tell|give|hear|repeat|play)(?: (?:me|us|out|to me))* (?:${ITS}|(?:it|that) from @|@|what @ (?:asks|asked|is asking|s asking|wants to know))`,
  `what(?: (?:is|was|s))? ${ITS}`, 'what (?:does|did|is|was|s) @ (?:ask|asks|asking|asked|want to know|want from me)', 'what @ (?:asks|asked|is asking)',
  `(?:đọc|nói|nghe|kể|nhắc)(?: (?:cho|anh|chị|em|tôi|mình|tui|nghe|lại))* ${ITS_VI}`, '@ (?:đang )?hỏi (?:cái )?gì(?: (?:nói|đọc))?', `${ITS_VI} (?:là )?(?:gì|sao)`,
].join('|')})${TAIL}`, 'u')
/** Of what Chief has just said that it has, or asked: "read it to me", "OK, what is it?", "what does Shop want?". */
const IT = new RegExp(`${HEAD}(?:${[
  '(?:read|say|tell|give|hear|play)(?: (?:me|us|it|that|this|out|about it|more|all of it))*', 'what(?: (?:is|was|s))? (?:it|that|this|up)(?: about)?', 'what (?:does|did|do) (?:@|it|they|he|she|you) (?:want|need|say|have)(?: to (?:know|ask))?(?: (?:from|of) (?:me|us))?', 'ask away', '(?:read|give|tell|let)(?: me)?(?: hear)? the one (?:from|of) @', '(?:tell me )?what @ (?:wants|needs|says|has)', 'shoot|fire away|i m listening|i m all ears',
  '(?:đọc|nói|kể|nghe)(?: (?:cho|anh|chị|em|tôi|mình|tui|nghe|xem|đi|lên|thử))*', '(?:cái |chuyện |việc |có )?(?:gì|chuyện gì|việc gì)', '@ (?:đang )?(?:cần|muốn(?: hỏi)?|nói)(?: (?:cái )?gì)?', '(?:có )?hỏi gì(?: (?:thì )?hỏi)?',
].join('|')})${TAIL}`, 'u')

/** "Read mebakary's question", "the question from Mishak": the voice wrote a name that nobody has. */
const OF_NOBODY = /(?<=(?:^| )(?:read|tell|give|say|hear|repeat|play|is|was|s)(?: (?:me|us|out))* )(?!(?:the|that|this|its|their|whole) question)(?:\p{L}+ ){1,4}(?=questions?(?: |$))|(?<=(?:^| )questions? (?:from|of|by) )\p{L}+(?: \p{L}+)?(?=$| (?:please|now|then|to me|out))|(?<=(?:^| )(?:câu hỏi|câu) (?:của|bên|từ) )\p{L}+(?: \p{L}+)??(?=$| (?:đi|nhé|nha|nào|xem|với|lại|lên|coi|cho))/u
/** They want to hear the one of [of] that Chief has just said it has. Whose they say, as it was heard, may be a name that nobody has: it is that one. */
export function wantsOffered(heard: string, agents: ChiefAgent[], of: ReadonlySet<string>): boolean {
  const own = wantsRead(heard, agents, true)
  if (own) return own.of === undefined || of.has(own.of)
  if (mentioned(agents, heard).some(({ agent, score }) => score >= NAMED && !of.has(agent.id))) return false
  return QUESTION.test(plain(heard).replace(OF_NOBODY, (words) => (/ $/u.test(words) ? '@ ' : '@')))
}

/** To read is of the very words of it. */
export const READS = /(?:^|\s)(?:read|đọc)(?!\p{L})/iu

/** They want to hear a question: of whom, where they say. [isUp]: Chief has just asked for a minute, or that very question. */
export function wantsRead(heard: string, agents: ChiefAgent[], isUp: boolean): { of?: string } | undefined {
  // "Shops question": the voice writes no apostrophe, and that is no other name.
  const own = handles(agents), words = plain(heard).split(' ').map((word) => { const its = [...own.values()].find((name) => `${plain(name)}s` === word); return its ? plain(its) : word }).join(' ')
  const named = mentioned(agents, words).filter(({ score }) => score >= NAMED), whose = new Set(named.map(({ agent }) => agent.id))
  if (whose.size > 1) return undefined
  const said = named.reduce((text, one) => text.replace(` ${plain(one.heard)} `, ' @ '), ` ${words} `).trim()
  return QUESTION.test(said) || (isUp && IT.test(said)) ? { of: [...whose][0] } : undefined
}

/** They choose one by its place among the options, and say nothing of what it is: "go with the second option", "cái đầu tiên". */
export const choosesByPlace = (heard: string): boolean => PLACE.test(plain(heard))
const PLACE = /(?:^| )(?:(?:option|number|choice) (?:one|two|three|four|\d|a|b|c)|(?:first|second|third|fourth|last|other) (?:one|option|choice)|(?:lựa chọn|phương án|cái|số) (?:thứ |số )?(?:một|nhất|hai|ba|tư|bốn|đầu tiên|đầu|cuối|sau|kia|\d))(?: |$)/u
