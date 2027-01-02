/**
 * What they said of a part, to a question that is still open: it stands with that question until it is settled. "The girl still needs the beach folder." "So keep that one, and delete the rest?" "Yes."
 * had read back "delete the nine folders?", made of the option alone, and the yes to that deleted them all (2027-01-01).
 */
import type { Decision } from '../types.js'
import { content, doubts, isOrder, isQuestion, isYesOrNo, plain, shares, within, type Tongue } from './heard.js'
import { ofTheRest, waitsForLook, wantsAll, whoLooked } from './narrows.js'
import { figures } from './when.js'
import { asksThemAgain, saysStillOpen, sentences } from './speech.js'
import { namesNoPart } from './someStay.js'
import { behindAnswer, isBareNot, isMore, limitsIt, notThose, REMOVES, staysOf, takesIt } from './second.js'

type Asked = Pick<Decision, 'question' | 'spoken' | 'options'>
const LEAVES = /(?:^| )(?:nothing (?:is|gets|goes)|hold|for now|not yet|wait|để sau|khoan|đợi|chờ|hoãn)(?= |$)/u
/** "The beach folder can go.", to "Delete the nine folders?": what goes, and no part that stays. */
const GOES = [/^(?:(?:please|only|just) )*(?:delete|remove|get rid of|throw (?:away|out)|clear|erase|drop) (?!.* (?:too|also|as well)$)(?!(?:the )?(?:rest|others?)$)(.+)$/iu, /^(?:xóa|xoá|bỏ|gỡ|dọn) (?!.* (?:nữa|luôn)$)(?!.*còn lại)(.+?)(?: (?:thôi|đi|nhé|nha))*$/iu, /^(?:(?:only|just) )?(.+?) (?:can|may|could|should) go$/iu, /^(?:I am|I['’]m|we are|we['’]re) done with (.+)$/iu, /^(?:I|we) (?:don['’]t|do not|no longer) need (.+?)(?: any ?more| any longer)?$/iu, /^(?:chỉ |mỗi )?(.+?)(?: thì)? (?:bỏ|xóa|xoá) (?:được|đi)(?: rồi)?$/iu, /^(?:anh |em |mình |tôi )?không cần (.+?)(?: nữa)?$/iu]
/** "My sister needs them." keeps all of it: where Chief had no word for that, it stands there too. */
const NEEDS_IT = /(?:^| )(?:needs?|needed|uses?|using|important|cần|dùng|xài|quan trọng)(?= |$)/u
const NEEDS_NOT = /(?:^| )(?:do not|don t|no longer|didn t|doesn t|does not) need |(?:^| )không cần(?= |$)/u
/** "They need to go." agrees, and "I need to do it." is of something else. */
const NEEDS_GONE = /(?:^| )needs? (?:to (?:go|do|be (?:deleted|removed|gone|cleared|erased|thrown))|you)(?= |$)|(?:^| )cần (?:làm|xóa|xoá|bỏ|dọn)(?= |$)/u
/** "I don't need them today." and "I'm not sure about that." name no part, whoever reads them: the yes behind them decides. "I don't need the wedding ones." does: only those may go. So does "I'm not sure about the wedding ones." */
const OF_SOME = /(?:^| )(?:ones|them|those|two|cái)(?= |$)(?! nhiều )/u
export const isOfSome = (one: string): boolean => OF_SOME.test(plain(one))
const NO_NEED_OF = /^(?:i|we) (?:do not|don t|no longer) need the \S+ ones$/u
const namesNone = (one: string): boolean => { const said = plain(one); return (doubts(one) && !OF_SOME.test(said) && !content(one).some((word) => !/^(?:sure|know|certain|chắc|biết)$/u.test(word))) || (NEEDS_NOT.test(said) && !NO_NEED_OF.test(said)) }
/** "That's a lot of folders.", "So many.", "Nhiều thế.": how many there are, and no part of them. "A lot of them are Ben's." is one. */
const HOW_MANY = /^(?:(?:wow|oh|well|hmm|gosh|ôi|ồ|chà|sao|mà) )*(?:(?:that|it|this|those|these|they|there)(?: is| are| s| re)? )?(?:(?:quite|such|really|just|so|rather) )*(?:a lot|lots|loads|many|too many|plenty)(?: of)?(?: (.+))?$/u
const HOW_MANY_VI = /^(?:(?:wow|ôi|ồ|chà|sao|mà) )*(?:có )?(?:nhiều|lắm)(?: (.+?))? (?:thế|quá|vậy|ghê|nhỉ)$|^(?:(?:wow|ôi|ồ|chà|sao|mà) )*(.+ )?nhiều (?:thế|quá|vậy|ghê|nhỉ)(?: nhỉ)?$/u
const isOnNumber = (said: string, asked: string): boolean => {
  const at = HOW_MANY.exec(said) ?? HOW_MANY_VI.exec(said), its = new Set(`${plain(asked)} the of them those these it old cái trong đó này`.split(' '))
  // "Lots to leave.", "Nhiều cái của mình quá.": any word more, and it is a part. "Leave" is a word of its answers, and not of what is asked.
  return at !== null && (at[1] ?? at[2] ?? '').trim().split(' ').every((word) => word === '' || its.has(word) || its.has(word.replace(/s$/u, '')))
}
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
/** "Some are still his." */
const WHOSE = /(?:^| )(mine|yours|hers|his|ours|theirs)$/u
export const saysWhose = (one: string): boolean => WHOSE.test(plain(one))
const newIn = (part: string, d: Asked): string => { const of = new Set(content(ofIt(d))); return [...content(part).filter((word) => !of.has(word)), WHOSE.exec(plain(part))?.[1] ?? ''].filter(Boolean).join(' ') }

/** Chief's sentence speaks of that part, or keeps one: "Then keep those two and delete the rest?", to "I need two of those for the calendar." */
export const speaksOf = (d: Asked, part: string, before: string): boolean => shares(newIn(part, d), before) || staysOf(lastOf(before), ofIt(d)) === 'part' || (REMOVES.test(plain(ofIt(d))) && REMOVES.test(plain(lastOf(before))))
/** "Then keep those two and delete the rest?": whatever stays, the others go. */
const TAKES_REST = /(?:^| )(?:delete|remove|erase|clear|drop|throw away|wipe|trash|xóa|xoá|gỡ|bỏ|dọn) (?:(?:all|of|the|hết|mấy|những|các|cái|phần) )*(?:rest|others?|remaining|còn lại|kia)(?= |$)/u
/** "The rest can go", "còn lại thì xóa hết". */
const REST_GOES = /(?:^| )(?:rest|others?|còn lại|kia)(?: thì)? (?:(?:can|may|could|should|to) )?(?:goes?|be (?:deleted|removed)|xóa|xoá|gỡ|bỏ|dọn)(?= |$)/u
const KEEPS_WHAT = [/^(?:(?:should|shall) I |I(?:['’]ll| will) |(?:you|we) )?(?:keep|leave|spare) (?!(?:it|you|an eye|in mind|track|quiet|going|up|(?:the|this|that) question)(?: |$))(.+)$/iu, /^(?:(?:mình|em|anh|chị|cứ|chỉ|để(?: (?:mình|em|anh|chị))?) )*(?:giữ|chừa|để(?! (?:mình|em|anh|chị|nhớ|giữ)(?: |$)))(?: lại)? (?!câu hỏi|(?:lại|yên|nguyên|đó|đấy)$)(.+?)(?: lại| ra)?$/iu]
const WHAT_STAYS = [/^(?!.*\b(?:says?|said|asks?|asked|whether|if)\b)(.+?) (?:should |would |will |can )?(?:stays?|remains?)$/iu, /^(.+?)(?: thì (?:giữ|để|chừa)(?: lại)?| (?:giữ|để|ở) lại)$/iu]
/** What Chief says of its own doing keeps nothing of theirs: "I'll keep the recipes question warm for later" had gone to the agent as a part that stays (2027-01-02). Beside what is deleted, "for later" is of the part. */
const OF_ITS_OWN = /(?:^| )(?:question|câu hỏi)(?= |$)|(?:^| )(?:for later|in mind|open|warm|on hold|ready|on (?:my|the) list|để sau)$/u
/** Asked, only what is said of the question itself is: "So keep the ones on the list?" is of a part of theirs. */
const OF_THE_QUESTION = /(?:^| )(?:question|câu hỏi)(?: (?:for later|in mind|open|warm|on hold|ready|để sau|lại))*$/u
/** What is done with the others, and no one more of what stays. */
const ITS_OTHERS = /(?:^| )(?:rest|others?|remaining|go|goes|gone|còn lại|kia)(?= |$)/u
/** "Delete all but the meatless ones?", "Trừ mấy món chay, còn lại xóa nhé?" */
const BUT_NOT = /(?:^|\s)(?:except(?: for)?|apart from|(?:all|everything)(?: of (?:them|those))? but|(?:ngoại )?trừ(?: ra)?|ngoài)\s+(.+?)(?: (?:can )?go(?:es)?)?$/iu
/** "Only delete the fish ones?", "Chỉ xóa mấy món mặn thôi nhé?" */
const GOES_ALONE = /(?:^|\s)(?:(?:only|just) (?:delete|remove|erase|clear|drop|trash)|(?:delete|remove|erase|clear|drop|trash) (?:only|just)|chỉ (?:xóa|xoá|bỏ|gỡ|dọn))\s+([^,;]+?)(?: thôi)?(?=[,;]|$)/iu
/** A thing by its name, and not "those two", "all nine for now" or "hai cái đó". */
const NO_NAME = /^(?:the|a|an|it|them|this|that|these|those|ones?|two|three|four|some|all|both|for|now|alone|there|here|\d+|hai|ba|bốn|mấy|những|các|cái|con|đó|này|kia|ấy|nó|chúng|hết|lại|đã|thôi|tạm|yên)$/u
const POINTS = /(?:^| )(?:those|these|them|that one|this one|đó|này|ấy)(?= |$)/u
/** "But keep the meatless ones", of Chief's "So keep the meatless ones, and delete the rest?": what it said of [d] that stays, or that goes alone, by its name. A yes to that is a yes to just this, and it was read back without it: all twelve were gone (2027-01-01). */
export function keptBy(said: string, d: Asked, tongue: Tongue): string | undefined {
  if (!REMOVES.test(plain(ofIt(d)))) return undefined
  const each = sentences(said.normalize('NFC')), isAsked = (one: string): boolean => each.some((whole) => whole.trim().endsWith('?') && whole.includes(one))
  const all = each.flatMap((one) => one.split(/\s+[–—-]\s+/u)).filter((one) => !/ (?:or|hay|hoặc) /u.test(plain(one))).map((one) => one.trim().replace(/[\s.!?…]+$/u, '').replace(/(?:\s+(?:then|nhé|nha|hả|đúng không|phải không))+$/iu, ''))
  const isMoreOf = (one: string | undefined): one is string => one !== undefined && !REMOVES.test(plain(one)) && !ITS_OTHERS.test(plain(one)) && !/^(?:then|with|without|for|as|in|on|at|until|since|because)(?: |$)/iu.test(one) && !KEEPS_WHAT.some((way) => way.test(one)) && !isQuestion(one) && !isOrder(one) && !isYesOrNo(one)
  const pieces = (one: string): string[] => one.split(/\s*[,;]\s*(?:(?:and|but|và|nhưng|rồi)\s+)?|\s+(?:and|but|và|nhưng|rồi)\s+/iu).map((piece) => piece.replace(/^(?:(?:so|then|ok|okay|and|but|vậy|thì|thế|nhưng|và)\s+)+/iu, '')).filter(Boolean)
  // "Keep the cake ones and the soup, delete the rest?": what does nothing of its own is one more of what stays.
  const listed = (first: string, more: string[]): string => { const its = [first]; for (const one of more) { if (!isMoreOf(one)) break; its.push(one) } return its.join(tongue === 'vi' ? ' và ' : ' and ') }
  const things = all.flatMap((one) => {
    const its = pieces(one), found = its.flatMap((piece, at) => {
      const [keeps, stays] = [KEEPS_WHAT, WHAT_STAYS].map((ways) => ways.map((way) => way.exec(piece)?.[1]).find((thing) => thing !== undefined && !REMOVES.test(plain(thing)) && !ITS_OTHERS.test(plain(thing))))
      if (keeps !== undefined && (isAsked(one) ? OF_THE_QUESTION : OF_ITS_OWN).test(plain(keeps)) && !its.some((other) => REMOVES.test(plain(other)) || ITS_OTHERS.test(plain(other)))) return []
      if (keeps !== undefined) return [listed(keeps, its.slice(at + 1))]
      if (stays === undefined) return []
      let from = at; while (from > 0 && isMoreOf(its[from - 1])) from -= 1
      return [[...its.slice(from, at), stays].join(tongue === 'vi' ? ' và ' : ' and ').replace(/^(?:should|shall|will|would|can) /iu, '')]
    }), but = BUT_NOT.exec(one)?.[1]
    if (found.length || but === undefined) return found
    const [first, ...more] = pieces(but); return [listed(first!.replace(/ (?:ra|để lại|giữ lại)$/iu, ''), more)]
  })
  const isNamed = (thing: string | undefined): thing is string => content(newIn(thing ?? '', d)).some((word) => !NO_NAME.test(word) && figures(word).every((one) => one.is === undefined))
  const stays = things.find(isNamed), goes = all.map((one) => GOES_ALONE.exec(one)?.[1]).map((one) => { const [first, ...more] = pieces(one ?? ''); return listed(first!, more) }).find(isNamed)
  // "Only delete the fish ones, and keep the soup?": what goes alone says all of it.
  return goes !== undefined ? (tongue === 'vi' ? `nhưng chỉ ${goes}` : `but only ${goes}`) : stays !== undefined ? (tongue === 'vi' ? `nhưng để lại ${stays}` : `but keep ${stays}`) : undefined
}
/** Chief's own sentence [before] leaves all of it as it is, or for later: a yes to that is a yes to no part of the order. */
export const leavesAll = (d: Asked, before: string): boolean => !saysStillOpen(before) && keptBy(lastOf(before), d, 'en') === undefined && (LEAVES.test(plain(lastOf(before))) || (!TAKES_REST.test(plain(lastOf(before))) && !REST_GOES.test(plain(lastOf(before))) && ['all', 'unsure'].includes(staysOf(lastOf(before), ofIt(d)) ?? '')))
/** "Delete them, or leave them?", "xóa hay để lại?", however its agent put the two: a yes is to neither. */
export const goesOrStays = (ways: string, d: Asked): boolean => {
  const sides = plain(ways).split(/ (?:or|hay|hoặc) /u), goes = sides.map((one) => REMOVES.test(one) || /(?:^| )(?:deleted|removed|erased|cleared|dropped|wiped|trashed|go|gone)(?= |$)/u.test(one)), stays = sides.map((one) => /(?:^| )(?:keep|leave|stay|remain|giữ|chừa|để (?:lại|yên|đó))(?= |$)/u.test(one))
  return sides.length > 1 && REMOVES.test(plain(ofIt(d))) && goes.some((is, at) => is && !stays[at]) && stays.some((is, at) => is && !goes[at])
}
/** "Pay half of it." */
const HALF = /^(?:(?:please|just|only) )*(?:pay|send|publish|post|trả|gửi|đăng) ((?:half|part|some|một nửa|một phần)(?= |$).*)$/iu
const ALL_OF = /^(?:them|it|those|these|chúng|nó|luôn|hết)(?: all| hết| luôn)*(?= |$)(.*)$/iu
/** Their words as they stand behind the order: what goes is all that goes. */
function asPart(one: string, d: Asked, tongue: Tongue): string {
  // "I'm done with lunch." is of no folder.
  // "Get rid of the blurry ones." is, with no word of the question in it.
  const goes = REMOVES.test(plain(ofIt(d))) ? GOES.map((way, n) => (n < 2 || shares(one, ofIt(d)) ? way.exec(one)?.[1] : undefined)).find((it) => it !== undefined) : HALF.exec(one)?.[1]
  // "Delete them after Lamp has made a copy.": that is how all of them go. "Xóa luôn đi." is the order once more.
  const how = goes === undefined ? undefined : ALL_OF.exec(goes)
  if (how) return how[1]?.trim() || one
  return goes === undefined ? one : `${tongue === 'vi' ? 'nhưng chỉ' : 'but only'} ${goes.replace(tongue === 'vi' ? /^\p{Lu}(?=\p{Ll}+ \p{Ll})/u : /^(?:The|That|Those|This|These|My|Our)(?= )/u, (word) => word.toLowerCase())}`
}
/** "Delete them, but only after lunch.": the order itself is in it already. */
const behindAct = (one: string, of: string): string => { const act = /^(.+?),? (?=(?:but|except|nhưng|trừ) )/iu.exec(one); return act && !/^(?:all|everything|tất cả|hết)$/iu.test(act[1]!) && (takesIt(act[1]!) || within(act[1]!, of)) ? one.slice(act[0].length) : one }
/** Their words of a part of [d], in what was said since it was put to them. "Delete all of them." ends that, and so does a no to the whole. With [isAll] it is whatever they said that the question has no word of, and that is
 *  not [isAside]: "Sam is still using the boat pictures." was known to no rule, and two yeses had deleted those too (2027-01-01). */
export function standsWith(d: Asked, since: ReadonlyArray<{ heard: string; said: string; isAside?: boolean; /** What Chief said to it that stays (keptBy). */ kept?: string; /** Another one is to look first: the question is as open as before. */ isOpen?: boolean }>, tongue: Tongue, isAll = false, limits: (words: string) => boolean = () => false): string | undefined {
  const of = ofIt(d), words: string[] = []
  for (const { heard, said, isAside, isOpen, kept } of since) {
    // Who was to look at it first has: nothing of that stays. "Garden has seen them all." left it in what Attic got (2027-01-01).
    const looked = whoLooked(heard)
    if (looked !== undefined && words.some((had) => waitsForLook(had, looked))) { words.splice(0, words.length, ...words.filter((had) => !waitsForLook(had, looked))); continue }
    const one = behindAct(behindAnswer(heard).trim().replace(/[\s.!?…]+$/u, ''), of), stays = staysOf(heard, of), isBare = sentences(one).every((it) => isBareNot(it, of)), isMany = isOnNumber(plain(one), `${d.question} ${d.spoken}`), isWanted = isAll && !isAside && !namesNone(one) && !isBare && !isMany
    // "Not all of them." and "Just the ski trip." name a part too.
    const isUnmet = isOpen === true || saysStillOpen(said), isBack = takesBack(heard, words), isPart = !isBack && !isAside && (limits(one) || (REMOVES.test(plain(of)) && (namesNoPart(one, of) || notThose(one, of) || limitsIt(one.replace(/^just (?=(?:the|those|these|my|our) )/iu, 'only ')))))
    // Who is to look at all of them first has said yes to none.
    if (!isPart && !isOpen && ((stays === 'all' && !(isUnmet && !isBack && NEEDS_IT.test(plain(heard)) && !isYesOrNo(heard))) || wantsAll(heard) || (TAKES_ALL.test(plain(heard)) && !ofTheRest(heard)) || isAllNine(one, of) || isBack)) { words.length = 0; continue }
    if (kept !== undefined && !words.some((had) => plain(had) === plain(kept))) words.push(kept)
    // In Chief's words, which are an order, it is there once.
    // "Keep those two for Leo" does not say which: that is in theirs.
    if (kept !== undefined && (isAside || isYesOrNo(heard) || (!POINTS.test(plain(kept)) && shares(newIn(kept, d), heard)))) continue
    // "I still need some of them." has no word that the question has not, and says all of it.
    const isNeeded = isWanted && NEEDS_IT.test(plain(one)) && !NEEDS_GONE.test(plain(one))
    if (!isPart && (isYesOrNo(heard) || (!saysWhose(one) && (!isMore(one) || (within(one, of) && !isNeeded))) || (!isWanted && (isQuestion(heard) || (stays === undefined && isOrder(one)))))) continue
    // Where no rule knows it for a limit, Chief took it up in its own sentence, and not to have it said once more.
    const isNew = newIn(one, d), part = asPart(one, d, tongue)
    if ((stays !== undefined || (isUnmet && !isAside && !namesNone(one) && !isBare && !isMany) || limitsIt(heard) || isPart || (isNew !== '' && (isWanted || (!isAside && !asksThemAgain(said) && shares(isNew, said))))) && !words.some((had) => plain(had) === plain(part))) words.push(part)
  }
  return words.length ? words.join(', ') : undefined
}
