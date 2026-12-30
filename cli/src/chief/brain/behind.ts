/**
 * Something to do, behind a question, where a transcriber sets no mark between the two: "how many pages are there print it", "is it tested open it".
 * Taken for the question alone it was answered, and nothing was done. What is wrongly found here only takes the longer way, where the model has its
 * tools: an answer comes a second or two later, and nothing is lost.
 */
import { DOES_EN, DOES_VI } from './words.js'

const words = (some: string): ReadonlySet<string> => new Set(some.split(' '))
const PEOPLE = 'i you we they he she', SUBJECTS = words(`${PEOPLE} it that this there`)
/** Behind one of these a verb is the question's own, or none at all: "who can print it", "how do I open it", "is the print ready". */
const BEFORE_ITS_OWN = words(`${PEOPLE} to who whom whose what which how why when where that not never don t doesn didn won can could will would shall should may might must do does did has have the a an my your our his her its their this these those some any no at in on of for with by about from after before without into as than new next last make makes made let lets help helps see hear heard watch`)
/** And from one of these on somebody does it: "did the new shop open the page", "what happens when they merge it". */
const SOMEBODY_DOES = words('do does did didn doesn don has have can could will would won shall should may might must let lets make makes made see hear heard watch help helps when if before after once until because while that how come where')
/** No verb of doing follows this one: "how is the shop". */
const IS = words('is are was were s re')
/** With one of these behind them the question is whole: "what did docs say", "how long does it take", "has anybody looked at it". */
const ENDS_WITH = words('it them enough anything something nothing say said tell told cost costs take need want mean mind think know hear happen come look like feel exist matter belong depend seem work fail break finish end stand get go do help')
/** What is done with it: "print it", "delete the old ones", "buy two", "take it down", "reply to them". */
const ITS_THING = words('it that this them those these the a an my our his her both all everything one two three four five more'), GOES_WITH = words('to up off out down back over in on with')
/** Told to do besides DOES_EN: to an agent, with its name alone behind them, or whatever follows. */
const TO_AN_AGENT = words('ask message notify stop pause hold start restart resume cancel delete remove send show merge deploy ship'), BESIDES = words('let tell remind do mail email hide')
const ALONE = words('stop wait cancel'), GOES = /(?:^| )(?:do (?:it|that|so)|go (?:ahead|for it|on)|try again)$/u
/** Where a Vietnamese question ends, those of them that end nothing else, and what begins one that has its verb behind a "không". */
const ENDS_VI = words('chưa không hông vậy thế hả nhỉ rồi'), ENDS_ALL_VI = words('vậy thế rồi'), ASKS_VI = words('ai sao nếu nên khi lúc')
const DONE_VI = new Set([...DOES_VI, 'bảo', 'nhắn', 'kêu', 'nhờ', 'nhắc', 'chờ', 'đợi', 'ngưng', 'huỷ', 'hủy', 'tiếp'].filter((word) => !/^(?:có|nên|cần|được|phải|muốn|để)$/u.test(word)))

/** The word at [at] tells somebody to do something, by what stands behind it. */
function tells(all: string[], at: number): boolean {
  const word = all[at]!, next = all[at + 1], isLast = at === all.length - 2
  if (!DOES_EN.has(word) && !BESIDES.has(word) && !TO_AN_AGENT.has(word)) return false
  if (next === undefined) return ALONE.has(word)
  return ITS_THING.has(next) || /^\d+$/.test(next) || (word === 'wait' && /^(?:for|until|till)$/u.test(next)) || (!isLast && (GOES_WITH.has(next) || /^(?:let|tell|ask|remind)$/.test(word))) || (isLast && TO_AN_AGENT.has(word))
}

/** "Did docs print it" is one question, and "what did docs say print it" none. [all]: what stands before that verb. */
function isWhole(all: string[]): boolean {
  if (BEFORE_ITS_OWN.has(all.at(-1)!)) return false
  // "Is that the last one": nobody does anything in it.
  const from = all.findLastIndex((one, at) => (SOMEBODY_DOES.has(one) || (one === 'who' && at > 0)) && !(one === 'that' && IS.has(all[at - 1] ?? '')))
  // "Which agents run the tests" is one too.
  if (from < 0) return !/^(?:which|whose)$/u.test(all[0]!) || all.some((one) => IS.has(one))
  const who = all.slice(from + 1)
  return who.some((one) => IS.has(one)) || (who.length > 1 && (SUBJECTS.has(who[0]!) || who.some((one, at) => at > 0 && (ENDS_WITH.has(one) || DOES_EN.has(one) || /\p{L}{3}ed$/u.test(one)))))
}

/** What is to be done, behind a question that is over; undefined where nothing is. [said]: as plain() has it (heard.ts). [asks]: whether that much of
 *  it is a question by itself. */
export function doneBehind(said: string, asks: (before: string) => boolean): string | undefined {
  const all = said.split(' '), goesAt = GOES.test(said) ? said.replace(GOES, '').split(' ').length : -1
  const at = all.findIndex((word, at) => {
    if (at < 2) return false
    const last = all[at - 1]!, before = all.slice(0, /^(?:and|then)$/u.test(last) ? at - 1 : at)
    const isOne = DONE_VI.has(word) && ENDS_VI.has(last)
      // "Docs chưa mở nó à" and "sao không mở nó" have the verb themselves.
      ? at < all.length - 1 && !ENDS_VI.has(all.at(-1)!) && all.at(-1) !== 'à' && (ENDS_ALL_VI.has(last) || !before.slice(0, -1).some((one) => ASKS_VI.has(one)))
      : (at === goesAt || tells(all, at)) && isWhole(before)
    return isOne && asks(before.join(' '))
  })
  return at < 0 ? undefined : all.slice(at).join(' ')
}
