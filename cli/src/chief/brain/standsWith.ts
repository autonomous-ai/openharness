/**
 * What they said of a part, to a question that is still open: it stands with that question until it is settled. "The girl still needs the beach folder." "So keep that one, and delete the rest?" "Yes."
 * had read back "delete the nine folders?", made of the option alone, and the yes to that deleted them all (2027-01-01).
 */
import type { Decision } from '../types.js'
import { content, doubts, isOrder, isQuestion, isYesOrNo, plain, shares, within, type Tongue } from './heard.js'
import { wantsAll } from './narrows.js'
import { figures } from './when.js'
import { asksThemAgain, saysStillOpen, sentences } from './speech.js'
import { namesNoPart } from './someStay.js'
import { behindAnswer, isMore, isOwnDay, limitsIt, notThose, REMOVES, staysOf } from './second.js'

type Asked = Pick<Decision, 'question' | 'spoken' | 'options'>
const LEAVES = /(?:^| )(?:nothing (?:is|gets|goes)|hold|for now|not yet|wait|để sau|khoan|đợi|chờ|hoãn)(?= |$)/u
/** "The beach folder can go.", to "Delete the nine folders?": what goes, and no part that stays. */
const GOES = [/^(?:(?:only|just) )?(.+?) (?:can|may|could|should) go$/iu, /^(?:I am|I['’]m|we are|we['’]re) done with (.+)$/iu, /^(?:I|we) (?:don['’]t|do not|no longer) need (.+?)(?: any ?more| any longer)?$/iu, /^(?:chỉ |mỗi )?(.+?)(?: thì)? (?:bỏ|xóa|xoá) (?:được|đi)(?: rồi)?$/iu, /^(?:anh |em |mình |tôi )?không cần (.+?)(?: nữa)?$/iu]
/** "My sister needs them." keeps all of it: where Chief had no word for that, it stands there too. */
const NEEDS_IT = /(?:^| )(?:needs?|needed|uses?|using|important|cần|dùng|xài|quan trọng)(?= |$)/u
const NEEDS_NOT = /(?:^| )(?:do not|don t|no longer|didn t|doesn t|does not) need |(?:^| )không cần(?= |$)/u
/** "They need to go." agrees, and "I need to do it." is of something else. */
const NEEDS_GONE = /(?:^| )needs? (?:to (?:go|do|be (?:deleted|removed|gone|cleared|erased|thrown))|you)(?= |$)|(?:^| )cần (?:làm|xóa|xoá|bỏ|dọn)(?= |$)/u
/** "I'm not sure about the wedding ones.", "I have to show two to Mum tonight.": whatever else it sounds like, it speaks of some of them. "I don't need the wedding ones.": only those may go. */
const OF_SOME = /(?:^| )(?:ones|them|those|two|cái)(?= |$)(?! nhiều )/u, NO_NEED_OF = /^(?:i|we) (?:do not|don t|no longer) need the \S+ ones$/u
/** Talk that is of no work, and a remark on the question itself. A closed list, as of their own day (second.ts): a silly word too many is heard in the read-back, where a part that is missing is not. */
const TALK = new RegExp([
  '^(?:it is|it s|today is) (?:(?:so|very|really|too|a bit|quite|getting) )*(?:warm|hot|cold|late|early|dark|raining|loud|quiet|sunny|windy|nice)(?: (?:in here|here|out|outside|today|now|already))*$',
  '^(?:you|i|we|he|she|they) (?:sound|look|looks|sounds|am|m|are|re|is|s|feel|feels) (?:(?:so|very|really|a bit|quite) )*(?:tired|hungry|thirsty|sleepy|cold|hot|busy|late|home|back)(?: (?:today|now|already|tonight|again))*$',
  '^(?:that is a |that s a |a )?(?:good|great|nice|fair|hard|tough|funny|interesting) (?:question|point|one|idea|day)$', '^(?:\\S+ ){1,4}(?:is|are|s) (?:(?:quite|such|really) )*(?:a lot|a pity|a shame|so many|many|too many|plenty)$',
  '^(?:he|she|they) said (?:he|she|they) (?:was|is|were|are|will|would) (?:coming|late|back|home|leaving)(?: .*)?$', '^i had (?:such )?a (?:\\S+ )?day$', '^the (?:kettle|phone|door|bell|soup|tea|coffee|radio|tv|dog|cat) is (?:on|ringing|open|ready|barking|hungry|boiling)$',
  '^(?:i )?(?:did not|didn t) know(?: that)?$', '^(?:chưa|không) chắc(?: (?:lắm|đâu|nữa))?$', '^.+ nhiều (?:thế|quá|vậy|ghê)$', '^(?:hôm nay |trời |mình |tôi )*(?:mệt|nóng|lạnh|đói|khát|mưa)(?: (?:quá|ghê|thế|rồi))*$', '^(?:câu hỏi|hỏi) hay(?: (?:đấy|đó))?$',
].join('|'), 'u')
/** "That's a lot of folders.", "So many.", "Nhiều thế.": how many there are, and no part of them. "A lot of them are Ben's." is one. */
const HOW_MANY = /^(?:(?:wow|oh|well|hmm|gosh|ôi|ồ|chà|sao|mà) )*(?:(?:that|it|this|those|these|they|there)(?: is| are| s| re)? )?(?:(?:quite|such|really|just|so|rather) )*(?:a lot|lots|loads|many|too many|plenty)(?: of)?(?: (.+))?$/u
const HOW_MANY_VI = /^(?:(?:wow|ôi|ồ|chà|sao|mà) )*(?:có )?(?:nhiều|lắm)(?: (.+?))? (?:thế|quá|vậy|ghê|nhỉ)$|^(?:(?:wow|ôi|ồ|chà|sao|mà) )*(.+ )?nhiều (?:thế|quá|vậy|ghê|nhỉ)(?: nhỉ)?$/u
const isOnNumber = (said: string, asked: string): boolean => {
  const at = HOW_MANY.exec(said) ?? HOW_MANY_VI.exec(said), its = new Set(`${plain(asked)} the of them those these it old cái trong đó này`.split(' '))
  // "Lots to leave.", "Nhiều cái của mình quá.": any word more, and it is a part. "Leave" is a word of its answers, and not of what is asked.
  return at !== null && (at[1] ?? at[2] ?? '').trim().split(' ').every((word) => word === '' || its.has(word) || its.has(word.replace(/s$/u, '')))
}
/** What was met with "Got it. Still open: …?" is kept with the question, whatever it is of: "They belong to Ben." */
const mayBePart = (one: string, asked: string): boolean => { const said = plain(one); return !isOnNumber(said, asked) && (NO_NEED_OF.test(said) || (!isOrder(one) && !NEEDS_NOT.test(said) && (OF_SOME.test(said) || (!TALK.test(said) && !doubts(one) && !isOwnDay(said))))) }
/** "Never mind the calendar.", "I don't need those two any more.", "Thôi, mình không cần nữa.": what they said of a part before is no more. Only where all of the sentence says so, and of that very thing:
 *  "Never mind the rest." and "I don't need more than two." had taken the two out, and all nine were gone (2027-01-01). */
const LEAD_BACK = '^(?:(?:actually|no|oh|well|okay|ok|thôi|à|ờ) )*'
const OF_THEM = '(?:it|them|those|these|any|(?:the |those |these )?two|mấy cái đó|hai cái đó|cái đó|nó)'
const TAKES_BACK = new RegExp(`${LEAD_BACK}(?:i|we) (?:do not|don t|no longer) need ${OF_THEM}(?: two)?(?: any ?more| any longer| now)?$|^(?:(?:actually|no|oh|well|wait) )*(?:i|we) (?:do not|don t)$|${LEAD_BACK}(?:mình|tôi|em|anh) không cần(?: ${OF_THEM})? nữa$`, 'u')
const NEVER_MIND = new RegExp(`${LEAD_BACK}(?:never mind|nevermind|forget about) (?:the |my |our )?(\\S.*)$`, 'u')
const IS_THEIRS = /^(?:(?:but|and|nhưng|mà) )?(?:i|we|mình|tôi|em|anh) /u
/** "No, I do not." */
export const needsNone = (heard: string): boolean => TAKES_BACK.test(plain(heard))
const takesBack = (heard: string, had: readonly string[]): boolean => {
  if (!had.length) return false
  const said = plain(heard), thing = content(NEVER_MIND.exec(said)?.[1] ?? ''), known = new Set(content(had.join(' ')))
  return (TAKES_BACK.test(said) && had.every((one) => IS_THEIRS.test(plain(one)))) || (thing.length > 0 && thing.every((word) => known.has(word)))
}
/** "Xoá cả chín cái." */
const TAKES_ALL = /^(?:(?:ừ|ờ|vâng|thôi|thì) )*(?:xóa|xoá|gỡ|bỏ|dọn) (?:cả|hết)(?= |$)/u
/** "All nine." */
const isAllNine = (one: string, of: string): boolean => /^all (?:the )?\S+$/u.test(plain(one)) && figures(one).some(({ is }) => is !== undefined && figures(of).some((its) => its.is === is))
const ofIt = ({ question, spoken, options }: Asked): string => `${question} ${spoken} ${options.join(' ')}`
/** What a yes is to: the last sentence, behind its dash. "So I'll hold it — should the page go online without that?" holds nothing off. */
const lastOf = (before: string): string => sentences(before).at(-1)?.split(/\s[–—-]\s/u).at(-1) ?? ''
const newIn = (part: string, d: Asked): string => { const of = new Set(content(ofIt(d))); return content(part).filter((word) => !of.has(word)).join(' ') }

/** Chief's sentence speaks of that part, or keeps one: "Then keep those two and delete the rest?", to "I need two of those for the calendar." */
export const speaksOf = (d: Asked, part: string, before: string): boolean => shares(newIn(part, d), before) || staysOf(lastOf(before), ofIt(d)) === 'part' || (REMOVES.test(plain(ofIt(d))) && REMOVES.test(plain(lastOf(before))))
/** "Then keep those two and delete the rest?": whatever stays, the others go. */
const TAKES_REST = /(?:^| )(?:delete|remove|erase|clear|drop|throw away|wipe|trash|xóa|xoá|gỡ|bỏ|dọn) (?:(?:all|of|the|hết|mấy|những|các|cái|phần) )*(?:rest|others?|remaining|còn lại|kia)(?= |$)/u
/** Chief's own sentence [before] leaves all of it as it is, or for later: a yes to that is a yes to no part of the order. */
export const leavesAll = (d: Asked, before: string): boolean => !saysStillOpen(before) && (LEAVES.test(plain(lastOf(before))) || (!TAKES_REST.test(plain(lastOf(before))) && ['all', 'unsure'].includes(staysOf(lastOf(before), ofIt(d)) ?? '')))
/** Their words as they stand behind the order: what goes is all that goes. */
function asPart(one: string, d: Asked, tongue: Tongue): string {
  const goes = REMOVES.test(plain(ofIt(d))) ? GOES.map((way) => way.exec(one)?.[1]).find((it) => it !== undefined) : undefined
  return goes === undefined ? one : `${tongue === 'vi' ? 'nhưng chỉ' : 'but only'} ${goes.replace(tongue === 'vi' ? /^\p{Lu}(?=\p{Ll}+ \p{Ll})/u : /^(?:The|That|Those|This|These|My|Our)(?= )/u, (word) => word.toLowerCase())}`
}
/** Their words of a part of [d], in what was said since it was put to them. "Delete all of them." ends that, and so does a no to the whole. */
export function standsWith(d: Asked, since: ReadonlyArray<{ heard: string; said: string; /** Another one is to look first: the question is as open as before. */ isOpen?: boolean }>, tongue: Tongue): string | undefined {
  const of = ofIt(d), words: string[] = []
  for (const { heard, said, isOpen } of since) {
    const one = behindAnswer(heard).trim().replace(/[\s.!…]+$/u, ''), stays = staysOf(heard, of)
    // "Not all of them." and "Just the ski trip." name a part too.
    const isUnmet = isOpen === true || saysStillOpen(said), isBack = takesBack(heard, words), isPart = !isBack && REMOVES.test(plain(of)) && (namesNoPart(one, of) || notThose(one, of) || limitsIt(one.replace(/^just (?=(?:the|those|these|my|our) )/iu, 'only ')))
    // Who is to look at all of them first has said yes to none.
    if (!isPart && !isOpen && ((stays === 'all' && !(isUnmet && !isBack && NEEDS_IT.test(plain(heard)) && !isYesOrNo(heard))) || wantsAll(heard) || TAKES_ALL.test(plain(heard)) || isAllNine(one, of) || isBack)) { words.length = 0; continue }
    // "I still need some of them." has no word that the question has not, and says all of it.
    const isNeeded = isUnmet && NEEDS_IT.test(plain(one)) && !NEEDS_GONE.test(plain(one)) && mayBePart(one, `${d.question} ${d.spoken}`)
    if (!isPart && (!isMore(one) || isYesOrNo(heard) || isQuestion(heard) || (within(one, of) && !isNeeded) || (stays === undefined && isOrder(one)))) continue
    // Where no rule knows it for a limit, Chief took it up in its own sentence, and not to have it said once more.
    const isNew = newIn(one, d), part = asPart(one, d, tongue)
    if ((stays !== undefined || (isUnmet && mayBePart(one, `${d.question} ${d.spoken}`)) || limitsIt(heard) || isPart || (isNew !== '' && !asksThemAgain(said) && shares(isNew, said))) && !words.some((had) => plain(had) === plain(part))) words.push(part)
  }
  return words.length ? words.join(', ') : undefined
}
