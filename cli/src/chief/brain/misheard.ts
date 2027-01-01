/** "The browse bell, then." to "The brass bell, or the wooden chimes?": a word written down as another that sounds like it. Read back as it was written, it stood beside the option as if it were a second thing (2027-01-02). */
import { bareOption } from './speech.js'
import { content, isNo, isQuestion, plain } from './heard.js'
import { sameWord } from './names.js'

/** What says nothing of its own beside a pick. Any other word may be a condition or a limit: "just one", "if he can", "when they say so". */
const BESIDE = new Set('the a an uh um er well oh ok okay so yes yeah yep sure then please thanks thank you i ll d we us let s take have want like go with pick choose get'.split(' '))
/** A number, or what somebody does, that sounds alike is another one: "the fifth cup" and "the fifty cups", "polished" and "published". */
const COUNTS_OR_DOES = /\p{N}|^(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|first|second|third|half)$|(?:teen|th|ty|ed|ing|s?hes)$/u
/** The words that say something, each as it stands there and as it is compared. */
const tellingOf = (text: string): Array<{ word: string; is: string }> => plain(text).split(' ').flatMap((word) => { const [is] = content(word); return is === undefined ? [] : [{ word, is }] })
/**
 * [said] names [option], which a reader took it for, but for one word that sounds like the one missing there. Only of a thing ("The brass bell"): an act, a name or a number that sounds alike is another one,
 * and so is "unpublished" beside "published". Their words are never changed for it: it only says what the read-back is to leave out.
 */
export function isMisheard(option: string, said: string): boolean {
  const its = bareOption(option)
  if (!/^(?:the |a |an (?=[aeiouh]))/iu.test(its) || isQuestion(said) || isNo(said)) return false
  const words = tellingOf(said).filter(({ word }) => !BESIDE.has(word)), has = tellingOf(its), wrong = words.filter(({ is }) => !has.some((one) => one.is === is)), [heard] = wrong
  if (!heard || wrong.length > 1 || words.length < 2) return false
  const own = plain(its).split(' ')
  if (plain(said).split(' ').some((word) => word !== heard.word && !own.includes(word) && !BESIDE.has(word))) return false
  const meant = has.filter(({ is, word }) => !words.some((one) => one.is === is) && sameWord(word, heard.word))
  return meant.length === 1 && ![meant[0]!.word, heard.word].some((word) => COUNTS_OR_DOES.test(word)) && !meant[0]!.word.endsWith(heard.word) && !heard.word.endsWith(meant[0]!.word) && !its.split(/\s+/u).slice(1).some((one) => /^\p{Lu}/u.test(one) && plain(one) === meant[0]!.word)
}
