/**
 * "Ask Garden to delete the drafts, but keep the map." had "delete the drafts" read back, and the yes to that deleted the map too (2027-01-01): what the model leaves out of an order that is read back
 * is put to it in their own words. Only what is surely a limit to that order is: a thing, a part, a time or a condition of it, in a shape known here. "No rush", "but thanks", "not now, sweetheart"
 * stand beside an order as well, and would go with it. In doubt the order stays as the model wrote it, and is read back so.
 */
import { content, plain, shares, tongueOf } from './heard.js'
import { lowered, REMOVES } from './second.js'

const SOME = String.raw`(?:the|those|these|my|our|his|her|their|its)\s+\S+(?:\s+\S+){0,11}|(?:two|three|four|five|\d+)(?:\s+\S+){0,6}|mine|ours|(?:that|this)\s+one|(?!(?:it|that|he|she|what|there|let|who)['’])\p{L}+['’]s(?:\s+\S+){0,4}`
const ALL = String.raw`all\s+of\s+(?:it|them)|everything`
const SOME_VI = String.raw`(?!gìn|sức|cơm|chỗ|làm|gì|nhà|kệ|ý|trật tự|im|yên|máy)\S+(?:\s+\S+){0,7}`
const DAY = String.raw`(?:(?:this|next|the)\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|week(?:end)?|month|noon|midnight|tomorrow|tonight|january|february|march|april|may|june|july|august|september|october|november|december|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+(?:[:.]\d+)?)(?:\s+(?:am|pm|o['’]clock|morning|evening|night|noon|\d+))?`
const DAY_VI = String.raw`(?:thứ|chủ nhật|ngày|tháng|tuần|mai|mốt|trưa|chiều|tối|sáng|\d|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)(?:\s+\S+){0,5}`
const shape = (source: string): RegExp => new RegExp(`^(?:${source})$`, 'iu')
/** "Keep the map", "leave the map alone", "without touching the map". */
const KEEPS = shape(String.raw`(?:keep|leave|spare|save|(?:hold|hang) on to|without touching|(?:don['’]?t|do not) touch)\s+(?:${SOME})|(?:(?:giữ|chừa)(?:\s+lại)?|để\s+lại)\s+${SOME_VI}`)
/** "Not the map", "except for mine", "without the photos", "only the first two". */
const NOT = shape(String.raw`(?:not|minus|except(?:\s+for)?|apart from|aside from|other than)\s+(?:${SOME}|${ALL})|without\s+(?:${SOME})|(?:only|just)\s+(?:(?:the|those|these)\s+\S+(?:\s+\S+){0,6}|two|three|\d+)|(?:trừ|ngoại trừ)\s+(?!khi\s|phi\s)${SOME_VI}`)
/** "Everything but the map." */
const BUT = shape(String.raw`but\s+(?:${SOME})`), OF_ALL = /\b(?:all|everything|anything)(?:\s+of\s+(?:it|them))?\s*$/iu
const WHEN = shape(String.raw`(?:not\s+(?:before|until|till|after|on)|only\s+(?:after|on|from))\s+${DAY}|(?:(?:đừng|không|chưa|khoan)(?:\s+\S+)?|chỉ)\s+(?:trước|sau|vào|quá)\s+${DAY_VI}`), HAS_DAY = /(?:^| )(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|week(?:end)?|month|noon|midnight|today|tomorrow|tonight|later|by|(?:at|until) \S+|hôm nay|mai|mốt|thứ \S+|chủ nhật|tuần|tháng|ngày)(?= |$)/u
const STAYS = shape(String.raw`(?:the|those|these|my|our)\s+(?:\S+\s+){1,4}(?:stays?|remains?|(?:has|have) to stay|(?:must|should) stay)(?:\s+(?:there|with \S+|where (?:it is|they are)))?|\S+(?:\s+\S+){0,4}\s+(?:thì|phải)\s+(?:(?:để|giữ|chừa)\s+lại|giữ|chừa)`)
/** Of who or what it hangs on they say themselves: "if you don't mind", "if I may", "if possible" hang on nothing. */
const HANGS = String.raw`(?:only\s+(?:if|when)|unless|as long as|trừ khi|chỉ khi|chỉ nếu)\s+(?:(?:it|they|there|nó|chúng)\s|@)|(?:if|nếu)\s+@|if\s+\p{L}+\s+(?:says|agrees|approves|has\s+(?:read|seen|checked|approved))(?=\s|$)`, NO_CONDITION = /\b(?:you|i|me|we|possible|trouble|mind)\b|(?<!\p{L})(?:em|anh|mày|được|tiện|rảnh)(?!\p{L})/iu
/** Things people say these words of that are no part of an order: "not the best month", "leave the door open". */
const NO_PART = /\b(?:best|worst|ever|my day|point|problem|time|end|door|lights?|noise|kids?|cup of tea)\b|too (?:late|much)|\b(?:open|closed|on|off|up|down|quiet|running|coming|me|us)$/iu
/** They put it right: "no, delete everything", "sorry, except the map". "No rush" and "Sorry, the dog barks" do not. */
const RIGHTS = /^(?:(?:oh|ah|well|hm+|à|ừ|mà) )*(?:(?:no|wait|sorry|actually|không|thôi|khoan|nhầm) )+(?=\S)/u
/** The model has a limit in it, in whatever words, or says no to something: it is not for code to say that theirs is another. */
const LIMITED = /(?:^| )(?:but|except|excluding|keep|keeping|leave|leaving|spare|sparing|without|unless|only|if|not|no|don t|isn t|aren t|apart|aside|other than|skip|nhưng|trừ|giữ|chừa|đừng|không|chỉ|nếu|chưa|để lại)(?= |$)/u
const LEADS = /^(?:(?:oh|ah|well|and|but|then|just(?=\s+not)|please|yes|à|ờ|và|nhưng|mà|riêng)[\s,]+)+/iu
const PARTS = /,\s*|;\s*|(?<!\b(?:and|và|only|even))\s+(?=(?:but|except|unless|without|minus|apart from|aside from|other than|only if|only after|as long as|nhưng|trừ|nếu|if)\s|(?:and|và)\s+(?:keep|leave|spare|save|hold on|hang on|giữ|chừa)\s)/iu

/** What is said there, clause by clause. All that hangs on a "don't" is none of it: "don't go and delete the map". */
const clausesOf = (text: string): string[] => text.split(/[,.;:!?…]+/u).flatMap((one) => {
  const parts = one.split(/\s(?=(?:and|then|và|rồi|mà)\s)/iu).map(plain), at = parts.findIndex((part) => /(?:^| )(?:don t|not|never|đừng|không|khỏi|chớ)(?= \S)/u.test(part))
  return at < 0 ? parts : parts.slice(0, at + 1)
}).filter(Boolean)
const verbsOf = (goes: string): string[] => [plain(goes).split(' ')[0]!, ...(REMOVES.test(plain(goes)) ? ['delete', 'remove', 'erase', 'clear', 'drop', 'throw', 'wipe', 'trash', 'xóa', 'xoá', 'gỡ', 'bỏ', 'dọn'] : [])]
const ARTICLES = /^(?:(?:the|those|these|my|our|his|her|their|its|cái|mấy|cả|luôn|nốt) )+/u
/** What a limit is about: "the map" of "but keep the map" and of "the map has to stay". */
const thingOf = (limit: string): string => plain(limit).replace(/^(?:(?:but|and|nhưng|và|mà|riêng) )*(?:(?:don t|do not|đừng) \S+(?: (?:tới|vào|đến))?|(?:hold|hang) on to|without(?: touching)?|except(?: for)?|apart from|aside from|other than|keep|leave|spare|save|not|minus|(?:ngoại )?trừ|(?:giữ|chừa|để)(?: lại)?) /u, '')
  .replace(/ (?:stays?|remains?|(?:has|have) to stay|(?:must|should) stay|thì|phải)(?: .*)?$| (?:alone|ra|lại)$/u, '').replace(/^(?:but|nhưng) /u, '').replace(ARTICLES, '')
/** Whether [said] takes [limit] out of the order [goes]: it names that very thing, and says that it goes as well. "Print the map too" and "Anna needs the map too" do not, and no hurry does. */
export function goesToo(said: string, limit: string, goes: string): boolean {
  const thing = thingOf(limit), verbs = verbsOf(goes)
  return clausesOf(said).some((one, n, all) => {
    const bare = one.replace(/^(?:(?:yes|yeah|ok|okay|and|then|but|no|oh|ah|well|actually|please|just|also|ừ|ờ|à|mà|và|rồi|thôi|cứ) )+/u, '').replace(/(?: (?:too|as well|also|then|please|now|today|luôn|nữa|đi|nhé|nha|nhá|ạ))+$/u, ''), [first = '', ...rest] = bare.split(' ')
    if (verbs.includes(first) && rest.join(' ').replace(ARTICLES, '') === thing) return true
    return bare.replace(/ (?:can go|goes)$/u, '').replace(ARTICLES, '') === thing && (/ (?:can go|goes)$/u.test(bare) || /(?:^| )(?:all of (?:it|them)|everything|hết|tất cả)$/u.test(all[n - 1] ?? ''))
  })
}

/** What [heard], the words for just this order, limits it to, and [goes], the order as it was written, has no word of. [names]: of the agents. [isApart]: another order stands in the same breath, and
 *  whose a sentence behind both is cannot be told. Undefined: nothing, or it is not sure. */
export function lostLimit(goes: string, heard: string, names: readonly string[], isApart = false): string | undefined {
  const order = plain(goes), act = order.split(' ')[0]!, takes = REMOVES.test(order), isOwn = tongueOf(goes) === tongueOf(heard)
  // "Pay the new bill", of "pay the bill, but not the old one", has it in other words.
  const known = new Set(content(heard))
  if (LIMITED.test(` ${order}`) || (isOwn && content(goes).some((word) => !known.has(word)))) return undefined
  const sentences = heard.trim().split(/(?<=[.!?…])\s+/u), at = sentences.findIndex((one) => shares(one, goes))
  if (at < 0) return undefined
  const who = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|') || '(?!)'
  const hangs = shape(String.raw`(?:${HANGS.replaceAll('@', String.raw`(?:the|those|these|our|nobody|no one|không ai|cái|bản|tấm|mấy|${who})\s`)}).+`), needs = shape(String.raw`but\s+(?:${who})\s+(?:still\s+)?needs\s+(?:the|its|his|her|their)\s+.+`)
  const isLimit = (part: string, before: string, isNext: boolean): boolean => {
    const bare = part.replace(LEADS, '')
    if (NO_PART.test(bare)) return false
    if (STAYS.test(bare)) return takes
    if (NOT.test(bare)) return !isNext || takes
    if (KEEPS.test(bare)) return !isNext || (takes && tongueOf(bare) === 'en')
    if (isNext) return false
    const not = new RegExp(String.raw`^(?:don['’]?t|do not|đừng)\s+${act}\s+(?:${SOME}|${ALL}|hết|tất cả|${SOME_VI})$`, 'iu')
    return WHEN.test(bare) ? !HAS_DAY.test(order) : (BUT.test(part) && OF_ALL.test(before)) || (not.test(bare) && !/\b(?:it|that|this)$/iu.test(bare)) || /^đừng\s+(?:đụng|động)\s+(?:(?:tới|vào|đến)\s+)?\S+/iu.test(bare) && !names.some((name) => plain(bare).includes(plain(name))) || (needs.test(part) && takes) || (!/^and\s/iu.test(part) && hangs.test(bare) && !NO_CONDITION.test(bare))
  }
  const lost: string[] = []
  let to = 0
  for (const [n, sentence] of sentences.slice(at, isApart ? at + 1 : undefined).entries()) {
    const from = heard.indexOf(sentence, to), text = sentence.replace(/[\s.!?…]+$/u, '')
    to = from + sentence.length
    if (n > 0) {
      // Right behind it, and the whole of a sentence: "Not the map though."
      const whole = tidy(tidy(text.replace(/^(?:(?:oh|ah|well|hm+|no|wait|sorry|actually|à|ờ|mà|không|thôi|khoan)[\s,]+)+/iu, '')).replace(/\s+(?:too|as well|also|either|nữa|luôn)$/iu, ''))
      if (sentence.trim().endsWith('?') || whole.includes(',') || !(isLimit(whole, '', true) || (takes && /\snữa$/iu.test(tidy(text)) && KEEPS.test(whole) && !NO_PART.test(whole)))) { to = from; break }
      lost.push(whole)
      continue
    }
    let isIn = false, before = ''
    for (const one of text.split(PARTS)) {
      const part = tidy(one)
      if (isIn && isLimit(part, before, false)) lost.push(part)
      isIn ||= shares(one, goes); before = `${before} ${one}`
    }
  }
  if (!lost.length) return undefined
  // What they say behind it may take it back: "no, delete everything".
  const behind = heard.slice(heard.indexOf(lost[0]!) + lost[0]!.length), isRighted = clausesOf(behind).some((one, n, all) => {
    const bare = one.replace(RIGHTS, ''), isLed = bare !== one || (n > 0 && RIGHTS.test(`${all[n - 1]!} x`))
    return isLed && !NO_PART.test(bare) && ((verbsOf(goes).includes(bare.split(' ')[0]!) && /^\S+(?: (?:it|them|all|everything|nó|chúng|hết|tất cả|luôn)(?: .*)?)?$/u.test(bare)) || lost.some((limit) => bare.replace(/ (?:too|as well)$/u, '').replace(ARTICLES, '') === thingOf(limit)))
  })
  if (isRighted || lost.some((one) => goesToo(behind, one, goes))) return undefined
  return lost.map((one) => lowered(one.replace(/^and\s+|^và\s+/iu, ''))).join(', ')
}
const tidy = (part: string): string => part.trim().replace(/(?:[\s,]+(?:though|please|nhé|nha|nhá|ạ|đi|thôi))+$/iu, '').trim()
