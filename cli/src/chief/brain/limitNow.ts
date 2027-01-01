/**
 * What was read back to them with a limit of theirs, and the one they have now: "No, June." to "delete them, but only the ones from May?" takes the place of May. It had been
 * put behind it ("only the ones from May, only the ones from June"), or the whole was read back as if they had never said any of it (2027-01-01). It is always read back again.
 */
import { content, isQuestion, plain, saysWhen } from './heard.js'
import { behindIts, isPart, narrows, PARTS, waitsForLook, wantsAll, whoLooked } from './narrows.js'

const L = '(?<![\\p{L}\\p{N}])', R = '(?![\\p{L}\\p{N}])'
const MONTH = new RegExp(`${L}(?:january|february|march|april|may|june|july|august|september|october|november|december|tháng (?:giêng|chạp|mười một|mười hai|\\p{L}+|\\d+))${R}`, 'giu')
const SUM = new RegExp(`${L}(?:\\d[\\d.,]*\\d|\\d|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|(?:a|one|two|three|four|five) hundred|ten|\\p{L}+ mươi)${R}`, 'giu')
const DAY = new RegExp(`${L}(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:ngày )?mai|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật)${R}`, 'giu')
const OWNER = /(?<![\p{L}\p{N}])\p{L}+['’]s(?![\p{L}\p{N}])/giu
/** What comes before the thing itself: "No, I mean only the ones from". */
const LEAD = new RegExp(`^(?:(?:yes|yeah|no(?! (?:one |${PARTS}$))|nope|nah|sorry|actually|wait|well|but|and|i mean(?:t)?|make it|có|ừ|không|nhầm|à|nhưng|mà|ý (?:mình|tôi|em|anh|chị) là)(?![\\p{L}\\p{N}'’])[\\s,.;–-]*)+`, 'iu')
const ONLY = /^(?:only|just|chỉ)(?= )/iu, FRAME = /^(?:(?:only|just|chỉ) )?(?:the ones? (?:from|of|in) |(?:from|in|on|of|của|vào) )?/iu
/** Beside what they had said, and not in its place: "Keep Dana's.", "Not the last one.", "Yes, apart from the last one.": in May's place it had let more go than May. */
const BESIDE = /^(?:(?:only|just) (?:keep|save|spare|leave|skip)|keep|leave|skip|spare|save|apart from|besides|anything but|not|no|except|without|minus|don['’]?t|do not|also|giữ|chừa|trừ|đừng|không)(?= )/iu, MOST = /^(?:all|everything|tất cả|hết)(?= |$)/iu
const FRAMES = /^(?:only|just|the|a|ones?|from|of|in|on|with|without|not|except|keep|leave|skip|spare|don|t|do|s|all|but|out|chỉ|trừ|giữ|đừng|không|thôi)$/u
const SENTENCE = /^(?:i|i m|i d|we|we d|you|let s|it s|that s|the ones? (?!(?:from|of|in|on|with) )\p{L}+ \p{L}+$|(?:the|those|these|\p{L}+ s) .*(?:stays?|be kept|remains?)$)(?= |$)/u
/** "And June.", "June too.": it is put to what they had, and takes the place of nothing. */
const ADDS = /^(?:(?:yes|yeah|oh|no|có|ừ|à) )*(?:and|plus|also|và|cả|thêm)(?= )| (?:too|as well|also|nữa)$/u, ADDED = /[\s,]+(?:too|as well|also|nữa)$/iu
const WHOM = /^(?:only |just )?(?:for|to) /iu
/** "Shouldn't the wedding stay?" is how they say that it is to be kept. */
const STAYS = /^(?:(?:maybe|but|and) )*(?:should|shouldn['’]?t|can|can['’]?t|could|couldn['’]?t) (.+?) (?:stay|be kept|remain)(?: please)?\??$/iu
/** "My wife wants to keep the first two.", "I think we should keep the last one.", "You can only delete the old ones.": the wish is what stands behind it. */
const KEEPS = /^(?!.*(?:not|never|nobody|no one|không|chẳng|chưa|đừng) )(?:(?:\p{L}+ ){1,3}(?:wants?|needs?|has|have|would like) to |(?:i(?: think| guess|['’]d say) )?(?:(?:i|we|you)(?: (?:should|must|can|could)|['’]d (?:like to|rather|better)|['’]ll) |let['’]s )|i (?:think|guess) we )(?=(?:keep|save|skip|leave|spare) )|^(?:i(?: think| guess|['’]d say) )?(?:(?:i|we|you) (?:should|must|can|could) |let['’]s )(?=(?:only|just) (?:delete|remove|pay|publish|send) )|^(?!.*(?:không|chẳng|chưa|đừng) )(?:\p{L}+ ){1,3}(?:muốn|nên|phải) (?=(?:giữ|chừa) )/iu
/** "Nobody wants to keep the first two." */
const NOBODY = /^(?:(?:nobody|no one|(?:\p{L}+ ){1,3}(?:do not|does not|don['’]?t|doesn['’]?t)) (?:wants?|needs?|has|have) to (?:keep|save|skip|leave|spare)|(?:không ai|(?:\p{L}+ ){0,2}không) (?:muốn|cần|phải) (?:giữ|chừa))(?= )/iu
/** "I don't want to delete the last one.", "Nobody wants to delete the last one.": it stays. */
const NOT_WANTED = /^(?:nobody|no one|(?:\p{L}+ ){1,3}(?:do not|does not|don['’]?t|doesn['’]?t)) wants? to (?=(?:delete|remove|pay|publish|send|lose) )|^(?:\p{L}+ ){1,3}(?:can['’]?t|cannot|can not|shouldn['’]?t|should not) (?=(?:delete|remove|pay|publish|send|lose) )/iu
/** "Can we keep Dana's?", "Can we only take the ones from May?": what they ask for is how it is to be. */
const POLITE = /^(?:(?:please|and|but) )*(?:can|could|shall|should|may|can['’]?t|couldn['’]?t|shouldn['’]?t) (?:we|you|i) (?:please )?(?=(?:keep|skip|spare|leave|only|just) )/iu
/** "Keep the old drafts.", where the old drafts are all that was asked about, is the other option in their own words, and "not yet" puts it off: put to a delete it had gone with it (2027-01-01). */
const LATER = /^not (?:yet|now|today|tonight|really|sure|so|at all|again|any ?more|that|this|it)(?= |$)/u, ALL_OF_IT = new Set('keep keeping leave save spare skip not except without don t do delete remove touch also apart from besides anything but the a an my our your those these them they it that this all both every everything of ones one please then there alone as is are now for giữ lại chừa trừ đừng không xoá xóa hết tất cả cả mấy những các cái này đó đi nhé nha ạ'.split(' '))
/** What is done to, in each sentence that asks for it: "Delete the 40 old drafts from May?" is of drafts, and May is a part of them, as Dana's is of "Dana's, Erin's and Maya's". */
const thingsOf = (of: string): Set<string> => new Set(of.split(/[.?!;:]\s*/u).flatMap((one) => {
  if (/^(?:the|there|it|its|they|these|those|a|an|all|some|nobody|no|\d+)(?= )/iu.test(one)) return []
  const [, thing = one, next = ''] = /^(.+?)(, | (?:and|or|with|without|for|to|of|from|on|in|at|by|that|which|và|với|cho|từ|của|ở) )/iu.exec(one) ?? []
  return /^(?:, | and | or | và )$/iu.test(next) && !/(?:^| )(?:ones?|them|it)$/iu.test(thing) ? [] : plain(thing).split(' ')
}))
const isAllOfIt = (own: string, of: string): boolean => { const its = thingsOf(of), said = plain(own); return !/^not all(?= |$)/u.test(said) && (LATER.test(said) || said.split(' ').every((word) => ALL_OF_IT.has(word) || its.has(word))) }
type Kind = 'when' | 'sum' | 'which' | 'act'
const PICKS = /(?:^| )(?:ones?|first|last|half|all|everything|newest|oldest|latest|biggest|smallest|cái|dòng|tấm|bản)(?= |$)/iu
/** May by itself is when. The ones from May are which of them, on whatever day. "Hide the prices" is something to do, and nothing takes its place. */
const kindOf = (part: string): Kind => {
  const own = part.replace(/^(?:but|and|nhưng|và) /iu, '')
  if (PICKS.test(own) || part.match(OWNER)) return part.match(SUM) && !PICKS.test(own) ? 'sum' : 'which'
  if (saysWhen(own.replace(ONLY, '').trim())) return 'when'
  return part.match(SUM) ? 'sum' : ONLY.test(own) || / (?:only|thôi)$/iu.test(own) ? 'which' : 'act'
}
const oneOf = (text: string, of: RegExp): string | undefined => { const all = text.match(of) ?? []; return all.length === 1 ? all[0] : undefined }
/** [own] is nothing but one of these, and [part] has just one: that one is put there, or beside it where they want it as well. */
function swapped(part: string, own: string, isMore = false): string | undefined {
  // "May and June", and then "No, July.": all of it gives way.
  for (const kind of [MONTH, DAY]) {
    const two = new RegExp(`(?:${kind.source})(?: (?:and|và) (?:on )?(?:${kind.source}))+`, 'iu').exec(part)?.[0], mine = own.replace(FRAME, '')
    if (two && oneOf(own, kind) === mine) return part.replace(two, () => (isMore ? `${two} ${kind === MONTH && /tháng/iu.test(two) ? 'và' : 'and'} ${mine}` : mine))
  }
  const bare = own.replace(FRAME, '').replace(/ (?:only|instead|then|please|thôi)$/iu, '')
  for (const kind of [MONTH, DAY, OWNER, SUM]) {
    const mine = oneOf(bare, kind), old = oneOf(part, kind)
    if (mine === undefined || old === undefined) continue
    // "60 dollars", for "50 dollars": the unit stands there already.
    const unit = bare.slice(bare.indexOf(mine) + mine.length).trim()
    if (bare !== mine && !(kind === SUM && bare.startsWith(mine) && !unit.includes(' '))) continue
    const isVi = /(?:tháng|thứ|chủ nhật|mai)/iu.test(old)
    if (isMore) { if (kind === SUM) return undefined; return part.replace(old, () => `${old} ${isVi ? `và ${mine.toLowerCase()}` : `and ${mine}`}`) }
    // "On Monday", and then "tomorrow".
    if (kind === DAY && /^(?:today|tonight|tomorrow)$/iu.test(mine)) return part.replace(new RegExp(`(?:on )?${old}`, 'u'), () => mine)
    const at = part.indexOf(old), behind = part.slice(at + old.length)
    return `${part.slice(0, at)}${mine}${unit ? ` ${unit}${behind.replace(/^ \S+/u, '')}` : behind}`
  }
  // "And Erin.", to "only Dana's".
  const its = isMore && /^\p{Lu}\p{L}+$/u.test(own) && !/^(?:thanks|thank|me|you|him|her|us|them|same|that|this|it|yes|no|good|nice|great|fine|okay|ok|sorry)$/iu.test(own) ? oneOf(part, OWNER) : undefined
  return its && part.replace(its, () => `${its} and ${own}'s`)
}
/**
 * The words as they are now. [was]: "Yes, but only the ones from May", or "Yes" where nothing limited it yet. [of]: what was asked. [isBack]: it stands before them as it was read
 * back. Undefined: they say nothing of how it is to be, or it is not clear.
 */
export function limitNow(was: string, heard: string, of: string, isBack = false): string | undefined {
  const all_ = behindIts(heard, of).trim().replace(/[\s.!…,;]+$/u, '').replace(/,? please$/iu, ''), isAsked = POLITE.test(all_), all = isAsked ? all_.replace(POLITE, '').replace(/[\s?]+$/u, '') : all_, stays = STAYS.exec(all.replace(LEAD, ''))?.[1], isMore = !stays && ADDS.test(plain(all)) && !/^(?:and|và) (?:only|just|chỉ) /iu.test(all), own = stays ? `keep ${stays}` : (isMore ? all.replace(ADDED, '') : all).replace(LEAD, '').replace(KEEPS, '').replace(NOT_WANTED, "don't ").replace(/^(?:maybe |perhaps |(?:please )?(?:tell|ask) (?:it|them|him|her|\p{Lu}\p{L}+) (?:to )?)+(?=\S)/iu, '').replace(/^(?:Only|Just|The|No|Keep|Leave|Skip|Spare|Save|Apart|Besides|Anything|Not|Except|Without|Don['’]?t|Do not|All|Everything|On|In|From|To|For|Tomorrow|Chỉ|Giữ|Chừa|Trừ|Đừng|Tất cả|Hết|Mấy|Những|Các|Riêng)(?!\p{L})/u, (one) => one.toLowerCase()), isVi = /^(?:có|ừ)(?!\p{L})/iu.test(was) || /(?:^| )(?:chỉ|nhưng)(?= )/iu.test(was)
  const old = was.replace(/[\s.!…]+$/u, ''), at = old.search(/[.!…]?, /u), head = at < 0 ? old : old.slice(0, at), rest = at < 0 ? '' : old.slice(at).replace(/^[.!…]?, /u, '')
  // "Garden has seen them all.", to "and say: Garden has to see them first?": that is over, and the rest stands.
  const looked = isBack ? whoLooked(heard) : undefined, its_ = looked === undefined || !rest ? [] : rest.split(/, /u), has = its_.filter((part) => !waitsForLook(part, looked!))
  if (has.length < its_.length) return [head, ...has].join(', ')
  // "Delete all of them.", to "delete them, and say: Garden has to see them first?": nothing of what stood beside it is left.
  if (isBack && rest && !/^(?:yes|có|ừ)$/iu.test(head) && !/^(?:keep|leave|save|hold|giữ|để) /iu.test(own) && wantsAll(heard) && content(own).every((word) => content(`${of} all`).includes(word))) return head
  // "On Friday, after lunch" is all one, and theirs: nothing of it is a limit to the rest.
  if (rest && saysWhen(head)) return undefined
  // "Mấy tấm mờ thôi." asks nothing: "mấy" is also how many.
  if (!own || / too (?:late|early|soon|much|many|long)$/iu.test(own) || (isQuestion(heard) && !stays && !isAsked && !/ thôi$/iu.test(own)) || NOBODY.test(own)) return undefined
  if (BESIDE.test(own) && isAllOfIt(own, of)) return undefined
  // "June.", by itself, is one only where a month stood.
  const parts = rest ? rest.replace(/^(?:but|nhưng) /iu, '').split(/, (?:but |nhưng )?/iu) : [], isOf = narrows(heard, of, isBack) || (rest !== '' && wantsAll(heard))
  if (!isOf && !(isBack && (parts.length ? parts : [head]).some((part) => swapped(part, own, isMore) !== undefined))) return undefined
  if (own.split(/\s+/u).length > 9) return undefined
  // "I only want the ones from May gone.": a sentence of its own is said as they said it, and nothing is put together with it.
  const isSentence = SENTENCE.test(plain(own)), isToStay = / (?:stays?|be kept|remains?)$/u.test(plain(own))
  if (isSentence && !(parts.length && isToStay)) return parts.length ? undefined : own
  const but = isVi ? 'nhưng' : 'but', put = (some: string[]): string => `${head}, ${/^not? /iu.test(some[0]!) || (/^(?:yes|có|ừ)$/iu.test(head) || /^(?:but|nhưng) /iu.test(rest)) && !MOST.test(some[0]!) && !BESIDE.test(some[0]!) ? `${but} ` : ''}${some.join(', ')}`
  // "The wedding stays." is beside what they had said, and lets nothing more go.
  if (isSentence) return put([...parts, own])
  const kind_ = kindOf(own), limits = kind_ === 'when' || MOST.test(own) || BESIDE.test(own) || ONLY.test(own) || / (?:only|thôi)$/iu.test(own) ? own : `${isVi ? 'chỉ' : 'only'} ${own}`
  if (!parts.length) { const other = isBack && !/^(?:yes|có|ừ)$/iu.test(head) ? swapped(head, own) : undefined; return other ?? put([limits]) }
  if (parts.some((part) => plain(part) === plain(own))) return old
  // "No, with the video.", to "without the video": the two would say both.
  const its = plain(own).split(' ').filter((word) => !FRAMES.test(word)), had = new Set(plain(rest).split(' '))
  if (its.length > 0 && its.every((word) => had.has(word))) return undefined
  // "Only the text.", to "only for members": what goes and whom it goes to are two things, and the post had gone to everybody.
  if (ONLY.test(own) && isPart(own) && parts.every((part) => swapped(part, own) === undefined && !isPart(part))) return put([...parts, own])
  if (BESIDE.test(own)) return put([...parts, /^(?:yes,? )?but /iu.test(all) ? `but ${own}` : own])
  if (isMore) {
    const at = parts.findIndex((part) => !BESIDE.test(part) && swapped(part, own, true) !== undefined)
    return put(at < 0 ? [...parts, `${isVi ? 'và' : 'and'} ${own}`] : parts.map((part, n) => (n === at ? swapped(part, own, true)! : part)))
  }
  // "60 on Monday" is two at once: which of them takes whose place is theirs to say.
  if (own.match(SUM) && own.match(DAY)) return undefined
  if (MOST.test(own)) {
    const left = parts.filter((part) => BESIDE.test(part) || !['which', 'sum'].includes(kindOf(part)))
    return put([own, ...left])
  }
  const isSum = parts.some((part) => !BESIDE.test(part) && kindOf(part) === 'sum'), kind = isSum && /(?:^| )half(?= |$)/iu.test(own) ? 'sum' : kindOf(limits)
  // One thing is put in the place of its like, and all else stands: the day was gone with the month (2027-01-01).
  const same = parts.findIndex((part) => !BESIDE.test(part) && swapped(part, own) !== undefined)
  if (same >= 0) return put(parts.map((part, n) => (n === same ? swapped(part, own)! : part)))
  // "Only for members." says to whom, and "only the text" what: neither takes the place of the other.
  const place = kind === 'act' ? -1 : parts.findIndex((part) => !BESIDE.test(part) && !(isPart(part) && WHOM.test(own)) && kindOf(part) === kind)
  if (place < 0) return put([...parts, limits])
  return put(parts.flatMap((part, n) => (n === place ? [limits] : !BESIDE.test(part) && !(isPart(part) && WHOM.test(own)) && kindOf(part) === kind ? [] : [part])))
}
