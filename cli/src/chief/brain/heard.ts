/**
 * What the person said, as far as a program can tell: the language, whether it chose, ordered, asked or was only a sound.
 * What is plain here needs no model, and what a model makes of the rest is held to it (deliver.ts, talk.ts).
 */
import { doneBehind } from './behind.js'
import { soundsLike } from './names.js'
import type { Decision } from '../types.js'
import { GLAD_WORDS, holdsBack, led, MAYBE_NO, MAYBE_YES, MERE_OKAYS, NO_WORDS, OF_AN_END, proposes, saysEnough, YES_WORDS } from './words.js'

export type Tongue = 'en' | 'vi'

/** One line of text as two people would say it is the same. */
export const plain = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim()
const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
/** Of these words, one stands in [text], or the whole of it is one, once made `plain`. */
export const has = (words: string): RegExp => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u')
const whole = (words: string): RegExp => new RegExp(`^(?:${words})$`, 'u')

const VIETNAMESE = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/iu
/** Vietnamese as many type it, without its marks. No English word is written so. */
const UNMARKED = set('khong ko hok duoc dc nhung nguoi viec chua muon vay giup xong dang nhe thoi truoc sau roi voi nua phai sao nhieu lam mau trang sua kiem them gui viet doi dep cua neu tren duoi ngay gio moi cung bao tiep phan bang vang xanh gia khach loi vao muc tieng dung chay xoa thu minh chi anh cac nhanh cham het luon cho nen')
/** Written so in both. */
const EITHER_WAY = set('ten gap may sang di de la co ban cai dau mai nay gi nao ai em oi a nha hai ba mot tao bo hay o ra len lai tu ta to xem ok okay bi the tai can do me no so an on in')
/** What English is held together by, but for what is a Vietnamese word too. One of these, and it is English that happens to have such words. */
const ENGLISH = set('the is are was were be been am i you he she it we they my your his her its our their him us them and or but not yes of at for from with by this that these those does did could will would should have has had what where when who why how if then please go get let up out tell ask')
/** Whether [text] is Vietnamese without a mark in it. A name says nothing of it: one that begins large, but for the first word of all. */
function isUnmarked(text: string): boolean {
  const words = text.normalize('NFC').split(/\s+/u).filter((word) => /\p{L}/u.test(word)).filter((word, at) => at === 0 || !/^[^\p{L}]*\p{Lu}/u.test(word)).map(plain)
  const its = words.filter((word) => UNMARKED.has(word)).length, both = words.filter((word) => EITHER_WAY.has(word)).length
  if (words.length === 1) return /^(?:khong|duoc|chua|roi)$/.test(words[0]!) && !/\p{Lu}{2}/u.test(text)
  return !words.some((word) => ENGLISH.has(word)) && its > 0 && its + both >= Math.max(2, 0.4 * words.length)
}
/** Said in both languages, or in neither: the last language goes on. */
const EITHER = whole('ok|okay|oke|chief|hey|hello|hi|uh|um|hmm')

/** The language of [text], or [before] when its words are of both. */
export function tongueOf(text: string, before: Tongue = 'en'): Tongue {
  if (VIETNAMESE.test(text.normalize('NFC')) || isUnmarked(text)) return 'vi'
  return plain(text).split(' ').every((word) => !word || EITHER.test(word)) ? before : 'en'
}
/** A name inside an English sentence does not change its language. */
export function languageOf(text: string): Tongue | undefined {
  const words = wordsOf(text)
  // A name addressed at the start of a sentence can be followed by a comma.
  if (words.length > 1 && /^\p{Lu}.*,$/u.test(words[0]!)) words.shift()
  if (words.some(saysVietnamese)) return 'vi'
  return plain(words.join(' ')).split(' ').every((word) => !word || EITHER.test(word)) ? undefined : 'en'
}

/** The last answered words on each Pro outlive the short window of exchanges. Keep only a time and a language, even across a long talk elsewhere. */
export function lastTongues() {
  type Last = { t: string; tongue: Tongue }
  const byPro = new Map<string, Last>()
  let anywhere: Last | undefined
  return {
    remember({ t, device, heard, said }: { t: string; device?: string; heard: string; said: string }) {
      if (!heard || !said) return
      const tongue = languageOf(heard)
      if (!tongue) return
      const last = { t, tongue }
      if (!anywhere || t >= anywhere.t) anywhere = last
      if (!device || (byPro.get(device)?.t ?? '') > t) return
      byPro.delete(device)
      byPro.set(device, last)
      if (byPro.size > 50) byPro.delete(byPro.keys().next().value!)
    },
    of(device: string | undefined, otherwise: Tongue): Tongue {
      return (device ? byPro.get(device) : undefined)?.tongue ?? anywhere?.tongue ?? otherwise
    },
  }
}
/** Whether an answer is in the other language than [tongue]. A name or a title in it does not make it so. */
export function wrongTongue(answer: string, tongue: Tongue): boolean {
  const words = plain(answer).split(' ').filter((word) => /\p{L}/u.test(word))
  const theirs = words.filter((word) => VIETNAMESE.test(word)).length
  // A few Vietnamese words can have no mark at all ("Site xong"); no English one has any.
  // Without its marks it is no English, and nothing to be said aloud in Vietnamese either.
  return tongue === 'en' ? words.length >= 2 && (theirs / words.length > 0.4 || (!theirs && isUnmarked(answer))) : words.length >= 4 && theirs === 0
}

/** English words that are written with a mark, and make no topic Vietnamese. */
const LOANS = /^(?:caf[ée]s?|r[ée]sum[ée]s?|fianc[ée]e?s?|d[ée]cor|entr[ée]es?|clich[ée]s?|saut[ée]|pur[ée]e|expos[ée]|cr[èe]me|br[ûu]l[ée]e|souffl[ée]|à)$/iu
/** Whether a topic of a few words is in the other language than [tongue]. One word tells it, but no name in it: "Lease for Hương". [question]: what it is the topic of, which tells it where
 *  no word of the topic does ("Xem trang web"). */
export function isOtherTopic(topic: string, question: string | undefined, tongue: Tongue): boolean {
  const all = wordsOf(topic), isMarked = all.some((word) => VIETNAMESE.test(word.normalize('NFC')))
  if (tongue === 'vi') return !isMarked && all.length > 1 && question !== undefined && wordsOf(question).length > 3 && tongueOf(question, 'vi') === 'en'
  return all.some(saysVietnamese) || (!isMarked && all.length > 1 && !/['’]s /u.test(topic) && question !== undefined && wordsOf(question).some(saysVietnamese))
}
const wordsOf = (text: string): string[] => text.split(/\s+/u).filter((word) => /\p{L}/u.test(word))
/** A name says nothing of it: one that begins large, but for the first word of all. */
const saysVietnamese = (word: string, at: number): boolean => VIETNAMESE.test(word.normalize('NFC')) && !LOANS.test(plain(word)) && !/['’]s$/u.test(word) && (at === 0 || !/^[^\p{L}]*\p{Lu}/u.test(word))

/** What an answer in English is made of beside `ENGLISH`, and no Vietnamese word. */
const TO_DO = set('which now tonight today tomorrow until keep leave wait open use delete remove send only both yes first later new old all')
/** Whether an answer they can choose, or one sentence, is in the other language than [tongue]: "Yes, send it" among Vietnamese ones is too short for `wrongTongue`, and "Keep Hương" is English. */
export function isOtherPart(part: string, tongue: Tongue): boolean {
  const words = wordsOf(part), isEnglish = words.map(plain).some((word) => ENGLISH.has(word) || TO_DO.has(word))
  if (tongue === 'vi') return wrongTongue(part, 'vi') || (words.length > 1 && isEnglish && !VIETNAMESE.test(part.normalize('NFC')))
  return wrongTongue(part, 'en') && words.some((word) => saysVietnamese(word, 1)) && !(words.length < 12 && isEnglish)
}

const SOUNDS = set('uh um uhm umm hmm hm hmmm mm mmm ah oh er erm eh huh ờ à ơ ừm hừm ờm')
const FILLER = set('chief hey hi ok okay oke um uh uhm er hmm hm ah oh so well please thanks yeah then now just nhé nha ạ ơi đi à ừm ờ dạ này thì')
/** The words of [text] that say something, in order. */
export const meant = (text: string): string[] => plain(text).replace(/(?:^| )thank you(?= |$)/g, ' ').split(' ').filter((word) => word && !FILLER.has(word))
/** What a person hums for yes, as transcribers write it: "Mhmm.", "Mm-hmm", "Uh-huh", "Ừm", "Ờ". "Hmm" and "Ờm" are thinking. */
const HUM_YES = 'm+ ?h+m+|u+m+ ?h+[um]+|u+h+ ?h[um]+h*|a+h+ ?h+a+h*|ừ+m*|ừa|ờ+|dạ'
/** And for no. "Uh, uh" is thinking too, so this one is known by its dash. */
const HUM_NO = /^\W*(?:n?uh+-uh+|unh+-unh+|mm+-mm+)\W*$/iu
const IS_HUM = whole(HUM_YES)
/** It says yes or no with no word: an answer after a question, and nothing at all after anything else. */
export const isHum = (text: string): boolean => IS_HUM.test(plain(text)) || HUM_NO.test(text)
/** One with no word in it at all, which may be anybody's in the room: "Mhmm.", "uh-huh", "uh-uh". "Ừ" and "dạ" are words. */
export const isBareHum = (text: string): boolean => isHum(text) && !/^(?:ừ+|ừa|dạ)$/u.test(plain(text))
/** A yes to something that is before them no more. "Mm-hm" may be to anybody, "ừ" is a word. */
export const isYesAnew = (text: string): boolean => !isBareHum(text) && (isHum(text) || (isYes(text) && isYesOrNo(text)))
/** A sound, not a turn: nobody expects an answer to it. */
export const isNoise = (text: string): boolean => !isHum(text) && !ONE_SOUND.test(text) && plain(text).split(' ').every((word) => !word || SOUNDS.has(word))

export const COMMON = set('to of in on at for from by with and or but is are was were be been being am i me my we us our you your they them their theirs he she him his her hers it its what which who whom when '
  + 'how why can could will would should may might must now then there here not all any some so if as about up out let get got have has had do does did want need think guess know '
  + 'see say said mean like really very also too more much many well just still even than that this these those the a an one ones thing things something anything nothing everything someone anyone please okay maybe kind sort lets s t re ve ll d m '
  + 'cho là và của với một các những thì mà ở để tôi em anh chị bạn mình nó họ gì sao nào khi nếu đã đang sẽ rồi còn cũng thôi nữa lại ra vào lên xuống cái con chiếc việc hãy xin cứ giúp '
  + 'cần phải nên đó này kia đây ấy vậy nghĩ biết thấy muốn')
const BARE = set('yes yeah yep yup no nope nah sure go ahead first second third last option right correct exactly fine good approve approved có không ừ được đúng đồng ý duyệt làm đầu tiên thứ nhất hai ba chọn lấy')
/** "Adds", "adding" and "added" are "add": a choice was refused over that s. */
const stem = (word: string): string => word.replace(/(?<=[a-z]{3})(?:ing|ed|es|s)$/, '').slice(0, 5)
/** The words that carry a meaning of their own, by what they begin with, so "opens" and "opening" meet; numbers whole. */
export const content = (text: string): string[] => meant(text).filter((word) => word.length > 1 && !COMMON.has(word) && !BARE.has(word)).map((word) => (/\d/.test(word) ? word : stem(word)))
export const shares = (a: string, b: string): boolean => { const known = new Set(content(b)); return content(a).some((word) => known.has(word)) }
/** What any question has, whatever it is about: "What time is your train?" takes up nothing of "The train of thought took some time". */
const EVERYDAY = new Set(content('come coming going put long short big small time times day days week month year hour minute today tonight tomorrow yesterday morning afternoon evening night back again where done ready finished open opens closed free late early '
  + 'start stop find found make made take took give gave look looking tell told ask asked call called bring brought work works working place room home house people everybody nobody somebody new old good great nice better best left right next last other another name kind way '
  + 'chúng ta mấy giờ phút ngày hôm nay qua mai sáng trưa chiều tối tuần tháng năm đâu về đi đến tới chưa trên dưới trong ngoài trước sau báo hỏi nói bảo bao nhiêu người ai vừa mới lúc ăn làm đặt xong nhà phòng chỗ tên'))
/** [words] take up something of its own that is in [said]: "Where did we put the brass cloth?", of a brass clock. No everyday word is that, nor what is written as a name is ("Dana", and [names], the agents'). */
export function takesUp(words: string, said: string, names: readonly string[]): boolean {
  const called = new Set(names.flatMap(content)), known = new Set(content(said)), named = new Set((words.match(/(?<=[\p{L}\p{N},;] )\p{Lu}[\p{L}\p{N}]*/gu) ?? []).flatMap(content))
  return content(words).some((word) => known.has(word) && !EVERYDAY.has(word) && !called.has(word) && !named.has(word))
}
const numbers = (text: string): string[] => text.match(/\d+(?:[.,:]\d+)*/g) ?? []
/** [text] says nothing that is not in [source]: no word that means something, and no number. */
export function within(text: string, source: string): boolean {
  const known = new Set(content(source)), counted = new Set(numbers(source))
  return content(text).every((word) => known.has(word)) && numbers(text).every((n) => counted.has(n))
}

/** An answer that only gives back what was heard: "My name is Kim." "Your name is Kim." There was nothing to say to it. */
export const echoes = (said: string, heard: string): boolean => content(said).length > 0 && within(said, heard)

/** "Mấy tấm đó của mẹ." is "those", and asks nothing: taken for a question, it was no limit, and those were deleted with the rest (2027-01-01). "Mấy giờ rồi" and "Mấy trang vậy" ask. */
const ASKS = /^(?:how|what|why(?! not(?= |$))|when|who|whom|where|which|whose|is|are|was|were|does|did|has|have (?:you|they|we)|do (?:you|we|they|i)|can (?:you|we|i|it|they)|could (?:you|we|i|it|they)|will (?:it|they|that|this)|would (?:it|you|they|that)|should (?:we|i|it|they)|tại sao|vì sao|sao|bao nhiêu|ai|khi nào|bao giờ|ở đâu)(?= |$)|^mấy (?:giờ(?= |$)|(?:phút|ngày|hôm|tuần|tháng|năm|lần) nữa(?= |$)|\S+$|.* (?:vậy|thế|nhỉ|hả|ai)$)/u
const ENDS_ASKING = / (?:không|chưa|gì|sao|nào|thế nào|bao nhiêu|mấy|đâu|hả|nhỉ)(?: (?:vậy|thế|đấy|đó|nữa|ta|ạ|hả|nhỉ))?$/u
/** "It is ready, right?", without its mark. "Van is right" and "not right now" ask nothing. */
const ENDS_RIGHT = /(?<! (?:is|s|are|re|was|were|am|m|be|been|all|looks|sounds|seems|quite|not|just|so|very|exactly)) (?:right|correct)$/u
/** Of two words: "xong chưa", "được không". */
const ASKS_SHORT = /^(?:(?!(?:vẫn|còn|cũng|mới|thì|là|không) )\p{L}+ chưa|(?:được|ok|oke|okay|ổn|đúng|phải|có|cần|nên) không)(?: (?:vậy|thế|ạ|hả|nhỉ))?$/u
/** "Sao cũng được" is any of them, "không sao đâu" and "khỏi cần đâu" no trouble, "tôi nghĩ là không" a no, "khi nào xong thì báo tôi" an order. */
const ASKS_NOTHING = /(?:^| )cũng (?:được|ok|oke|okay|ổn)(?= |$)|(?:nghĩ|chắc|lẽ|đoán|sợ|thấy) là không$|^(?:(?:tôi|mình|anh|em|chị|thôi|à|ờ|ừ|mà|dạ) )*(?:không|chưa|chẳng|chả|khỏi|đừng|hổng|hông|ko) (?:\p{L}+ ){0,3}(?:gì|nào|ai|đâu)(?: (?:em|nhé|nha|mà|ạ|à|hết|cả|chief))*$|^(?:(?:thôi|à|ờ|mà) )*(?:có )?cần(?: gì| phải \p{L}+)? đâu(?: (?:em|nhé|nha|mà|ạ|à))*$|^(?:khi nào|bao giờ|lúc nào) .* (?:báo|nhắn|nhắc|gọi|bảo|nói)(?= |$)/u
/** The words of a question in what asks nothing: said with force ("mở đi chứ sao", "chứ còn gì nữa"), some other day ("để hôm nào đó"), a
 *  condition ("khi nào xong thì mở"), whatever somebody decides ("Mia quyết thế nào thì vậy"), and not yet ("tôi chưa", "giờ thì chưa"). */
const SAYS_SO = new RegExp([
  'chứ (?:còn )?(?:sao|gì)(?: (?:nữa|không))?$', '(?:^| )(?:hôm|khi|lúc|dịp|bữa|ngày) nào (?:đó|đấy|khác)(?: (?:đi|nhé|nha|vậy))?$', '^(?:khi nào|bao giờ|lúc nào|chừng nào) \\S.* (?:thì|hãy) \\S',
  '(?:thế nào|sao|gì|nào) thì (?:vậy|thế|tuỳ|tùy|sao|làm)(?= |$)', '^(?:tuỳ|tùy|theo) ', '^(?:(?:tôi|mình|anh|em|chị|nó|họ)|.* thì) (?:vẫn )?chưa$', '^(?:mấy|những|các|cái|ảnh|phần) .* thì không$', '(?:^| )hình như (?:là )?(?:không|chưa)$', '^có (?:gì|sao) đâu$',
].join('|'), 'u')
const DONE_FORM = '(?:\\p{L}{2,}ed|done|gone|run|come|been|seen|written|sent|made|built|put|set|read|cut|got|gotten|found|left|lost|met|paid|said|told|begun|broken|chosen|fallen|given|known|shown|spoken|taken|thrown|won|hit|shut|sold|bought|brought|caught|kept|held|heard|let|spent|stuck|frozen)', HAVE = '^(?:(?:so|and|but|ok|okay|hey|well|then|now|chief|oh) )*have '
const HAVE_THEY = new RegExp(`${HAVE}(?:we|they|you|i)(?= )`, 'u'), HAVE_DONE = new RegExp(`${HAVE}(?!(?:them|him|her|it) )(?:[\\p{L}\\p{N}]+ ){1,5}?${DONE_FORM}(?= |$)`, 'u')
/** Without a mark: "have the letters sent" is a wish, and "have the tests passed" none. */
const HAVE_COME = new RegExp(`${HAVE}(?!(?:them|him|her|it) )(?:[\\p{L}\\p{N}]+ ){1,5}(?:passed|arrived|answered|gone|come|failed|finished|stopped|started|called|replied)$|${HAVE}.* (?:yet|already)$`, 'u')
/** "Have the tests passed?", "have Docs run yet": they ask how it stands, and it begins as "have Docs stop" does. Whoever asked that heard "That is not sent yet." */
const asksIfDone = (text: string): boolean => { const said = plain(text); return HAVE_THEY.test(said) || HAVE_COME.test(said) || (/\?\s*$/.test(text) && HAVE_DONE.test(said)) }
/** "phần đó đọc mất mấy giây": the word that asks stands in the middle, and nobody wrote a question mark. Behind "chỉ" it tells, and so it may with a full stop. */
export const asksHowMuch = (text: string): boolean => !/[.!…]\s*$/.test(text) && /(?:^| )(?<!(?:chỉ|không|chẳng|chưa|cũng|đâu có) )(?:mất|hết|tốn|cần) (?:mấy|bao nhiêu|bao lâu)(?= |$)(?!.* (?:cũng|đâu)(?: |$))/u.test(plain(text))
const FACT = /(?:^| )(?:when|how (?:many|much|long|far|old|big|often|high|deep)|which|what (?:time|day|date|size|number)|where|bao (?:nhiêu|lâu|giờ|xa)|mấy|(?:hôm|khi|lúc|ngày|tháng|cỡ|chỗ) nào|ở đâu)(?= |$)/u
/** They ask for one certain thing, a time, a number or a place, and not how something stands. */
export const asksFact = (text: string): boolean => isQuestion(text) && FACT.test(plain(text)) && !asksStatus(text) && !asksTaste(text) && !asksDecided(text)
const OPENS_ASKING = /^(?:(?:so|and|but|well|oh|ok|okay|hey|also|then|now|chief|hm+|um|uh) )*(?:how|what|whats|when|where|who|whom|whose|which|why)(?= |$)/u, ASKS_WHAT_VI = /(?:^| )(?:sao|gì|ai|nào|đâu|mấy|bao)(?= |$)/u
/** They ask whether it is so: "Is the gate painted?" To that a yes or a no is the answer, and to "How is the gate?" none. */
export const asksWhether = (text: string): boolean => isQuestion(text) && !asksFact(text) && !OPENS_ASKING.test(plain(text)) && !ASKS_WHAT_VI.test(plain(text))
/** They think aloud, and ask nobody: "that saved us a lot last time, or was it the other one.", "một cái ở đâu ta.", "I wonder if Harbor should have waited." With a question mark
 *  it is a question, and "I wonder if the page is up." is one without. */
const MUSES = /(?!^) or was (?:it|that) the other(?: one)?$|^(?:(?:hm+|so|well|oh|ah) )*i wonder (?:if|whether) (?:\S+ ){1,4}(?:should|shouldn t)(?: not)? have (?:\p{L}{2,}(?:ed|en)|been|gone|done|kept|left|sent|put|told|made|run|shut|built|cut|let|said|held|bought|paid)(?: \S+){0,5}$/u, MUSES_VI = /, [^,]* (?:đâu|gì|nào) ta\.$/iu
export const thinksAloud = (text: string): boolean => /[.…]\s*$/.test(text) && !(ASKS.test(plain(text)) || SAID_NO.test(plain(text)) || /^(?:not|no|yes|không|có|ừ) /u.test(plain(text))) && (MUSES.test(plain(text)) || MUSES_VI.test(text.trim().normalize('NFC')))
const TASTE = new RegExp([
  '(?:look|looks|feel|feels|seem|seems|sound|sounds) (?:even |really |just |a bit |too |so |all |more |less )*(?:right|wrong|good|bad|nice|nicer|better|worse|best|pretty|ugly|odd|strange|weird|silly|cheap|busy|plain|empty|heavy|cold|warm|dull|loud|natural|friendly|modern|clean|ok|okay|fine)',
  '(?:nicer|prettier|uglier|worth (?:it|the|that|doing))', '(?:good|bad|better|right|best|wise|smart) (?:idea|choice|way|move|thing to do)', '(?<=^(?:(?:so|and|but|well|chief) )*)(?:would|do) you (?:do|take|pick|go|choose|like|prefer|think|say)',
  '(?:nhìn|trông|nghe|coi) (?:\\S+ )?(?:có )?(?:ổn|đẹp|xấu|kỳ|kì|hợp|rối|sang|được)', '(?:đẹp|xấu|hợp|hay) hơn', 'có (?:đáng|nên|kỳ|kì|đẹp|hợp|xấu)', '(?:có )?đáng không', 'ý (?:hay|kiến em)',
].map((one) => `(?:^| )${one}(?= |$)`).join('|'), 'u')
/** They ask what looks right, is nicer, or is worth it: theirs to weigh, and no fact that an agent could tell them. */
export const asksTaste = (text: string): boolean => TASTE.test(plain(text))
/** They ask something. "Can you open it" is one too: it gets an answer, or a question back, before anything is sent. */
export function isQuestion(text: string): boolean {
  if (/\?\s*$/.test(text)) return true
  const said = meant(text).join(' ')
  // Of all their words: "thì" and "ok" are among those that mean nothing by themselves.
  if (SAID_NO.test(plain(text)) || [said, plain(text)].some((one) => ASKS_NOTHING.test(one) || SAYS_SO.test(one))) return false
  return ASKS.test(said) || asksIfDone(text) || YET.test(said) || ASKS_SHORT.test(said) || (said.split(' ').length >= 3 && (ENDS_ASKING.test(` ${said}`) || ENDS_RIGHT.test(` ${plain(text)}`)))
}
/** "Have Docs run yet": a question that a transcriber wrote without its mark. */
const YET = /^(?:has|have|did|is|are|was|were|do|does|had) .* (?:yet|already)$/u

const YES = HUM_YES + '|yes|yeah|yep|yup|sure|sure thing|ok|okay|oke|absolutely|definitely|please do|do it|do that|go|go ahead|go for it|approve|approved|approve it|agreed|sounds good|let s do it|let s go|có|có chứ|vâng|được|được rồi|đồng ý|duyệt|duyệt đi|chốt|làm đi|làm luôn(?: đi)?|ok đi'
const NO = 'no|nope|nah|no no|no thanks|no thank you|don t|do not|don t do it|please don t|không|không không|không nhé|không được|dạ không|đừng|đừng làm|chưa|chưa được|hold off|not yet'
/** They like it, before what they say: "great" of "great, go ahead". "Hay" by itself is "or" as well. With "okay" behind it it may only take note. */
const LIKED = `(?:(?:${GLAD_WORDS.replace('|hay|', '|')}) )`, OKAYS = `(?:(?:${MERE_OKAYS})(?: |$))+`
const SAID_YES = new RegExp(`^(?!${LIKED}+${OKAYS}$)${LIKED}*(?:(?:${HUM_YES}|${YES_WORDS})(?: |$))+$`, 'u'), ONLY_OKAY = new RegExp(`^${OKAYS}$`, 'u')
const SAID_NO = whole(NO_WORDS)
const IS_GLAD = new RegExp(`^${led(['sounds', 'okays', 'yes'])}(?:(?:that s |that is |sounds )?(?:${GLAD_WORDS})(?: |$))+(?:then|thanks|chief|nhé)?$`, 'u'), IS_MAYBE = [MAYBE_YES, MAYBE_NO].map((ways) => new RegExp(`^${led(['sounds', 'joins', 'okays', 'yes', 'no'])}(?:${ways})$`, 'u'))
/** "Great.": to an offer of Chief's that is a yes. Right after a question it may be to what was said before that. */
export const isGladYes = (words: string): boolean => IS_GLAD.test(plain(words))
const HAS_YES = has(YES)
/** "Anything but navy.": any of them, and that one not. "Nothing but navy." is that very one. */
const ANY_BUT = has('(?:any(?:thing|one)?|every(?:thing|one)?|all|whatever|whichever)(?: (?!but|except)\\p{L}+)? (?:but|except|other than|apart from)')
/** They want any but what stands behind that; with [option], any but that one. */
export const anyBut = (words: string, option?: string): boolean => { const at = ANY_BUT.exec(plain(words)); return at !== null && (option === undefined || shares(plain(words).slice(at.index + at[0].length), option)) }
const HAS_NO = has(`${NO}|not|never`)
const NOT_NO = /(?:^| )(?:no (?:problem|worries|doubt|issue|objection)|không (?:sao|vấn đề|có vấn đề))(?= |$)/u
const YES_OPTION = /^(?:yes|có|đồng ý)(?= |$)/u
export const NO_OPTION = /^(?:no|not|don t|không|đừng|chưa|khoan)(?= |$)/u
/** "Okay, do that": whatever was just put forward. */
const ASSENT = whole(`(?:(?:ok|okay|yes|yeah|alright|all right|fine|great|sure|right|then|good|perfect) )*(?:(?:do|let s do|go with|let s go with|take|go for) (?:that|it|this|so|the same|yours|that one|your (?:pick|idea|choice|suggestion|advice|way|plan|recommendation)|what you (?:said|say|suggest|suggested|think|would do|d do))|as you (?:say|said|suggest|think)|i agree|agree|agreed|works for me|makes sense|you re right|that works|that one|exactly|do as you (?:say|said|suggest))(?: then| please| now)?`
  + '|(?:(?:ok|ừ|được|vâng|rồi|thì) )*(?:làm (?:vậy|thế|như vậy|như thế|theo vậy|theo ý đó|cái đó)|theo (?:ý )?(?:đó|vậy|thế|em|chief)|như (?:vậy|thế)|vậy đi|thế đi|chốt (?:vậy|thế|cái đó)|được đó|hợp lý|chuẩn|đúng rồi|cái đó)(?: đi| nhé| luôn| nha)*')
const PICKS = '(?:(?:um|oh|well|no|yes|yeah|actually|then|ừ|không|thôi) )*(?:(?:take|do|pick|choose|go (?:with|for)|let(?: u)? ?s (?:take|do|go with|go for)|i d (?:take|say|go with|pick|prefer)|i ll (?:take|go with|have)|i (?:want|like|prefer|pick|choose)|make it|lấy|chọn|làm|theo) )?', KINDLY = '(?: (?:please|then|after all|you said|you named|better|đi|nhé|nha|ạ|em))*'
const NTH = [
  whole(`${PICKS}(?:(?:the )?(?:first|1st|number one|option (?:one|1))(?: one| option)?|the former|(?:cái |phương án )?(?:đầu tiên|đầu|thứ nhất|số một|số 1))${KINDLY}`),
  whole(`${PICKS}(?:(?:the )?(?:second|2nd|number two|option (?:two|2))(?: one| option)?|(?:cái |phương án )?(?:thứ hai|thứ 2|số hai|số 2))${KINDLY}`),
  whole(`${PICKS}(?:(?:the )?(?:third|3rd|number three|option (?:three|3))(?: one| option)?|(?:cái |phương án )?(?:thứ ba|thứ 3|số ba|số 3))${KINDLY}`),
]
const LAST_ONE = whole(`${PICKS}(?:the last(?: one| option)?|the latter|cái (?:cuối|cuối cùng|sau|sau cùng))${KINDLY}`)
/** The options in the order that [said] names them, each by a word that no other has. Undefined: one of them is not in it. */
function inOrderOf(options: string[], said: string): number[] | undefined {
  const heard = plain(said).split(' ').map(stem), own = options.map((option) => [...new Set(plain(option).split(' ').map(stem))])
  const whole_ = options.map((option) => plain(said).indexOf(plain(option)))
  const at = whole_.every((one) => one >= 0) && new Set(whole_).size === whole_.length ? whole_
    : own.map((words, i) => heard.findIndex((word) => words.includes(word) && !COMMON.has(word) && own.every((others, other) => other === i || !others.includes(word))))
  return at.some((one) => one < 0) ? undefined : options.map((_, i) => i).sort((a, b) => at[a]! - at[b]!)
}
const HAS_NTH = has('first|second|third|last|former|latter|đầu tiên|thứ nhất|thứ hai|thứ ba|cuối')
const BEFORE = new RegExp(`^${led(['sounds', 'joins', 'calls', 'thinks'], 'let s go with|go with|i ll take|i pick|i choose|chọn|lấy')}`, 'u')
const AFTER = /(?: (?:please|thanks|thank you|chief|then|nhé|nha|đi|ạ|luôn|em ơi|em))+$/u

const only = (options: string[], is: (option: string) => boolean): number | undefined => {
  const found = options.flatMap((option, index) => (is(plain(option)) ? [index] : []))
  return found.length === 1 ? found[0] : undefined
}
/** The option [words] are, when they are exactly one. */
export const optionOf = (options: string[], words: string): number | undefined => { const said = plain(words); return only(options, (option) => said !== '' && option === said) }

const forms = (words: string): string[] => { const said = plain(words).replace(/(?:^| )let us(?= )/g, " let s").trim(), bare = said.replace(BEFORE, ''); return [said, bare, bare.replace(AFTER, '')] }
/** To what Chief had just asked: "Correct." was no yes to code, and the opposite of what they had agreed to went (2026-12-29). */
const CORRECT = whole('(?:(?:yes|yeah|yep|ok|okay|oh|ah|hmm?|well|sure|ừ|dạ|vâng) )*(?:correct|exactly(?: right)?|precisely|indeed|that s (?:right|correct|it|true)|that is (?:right|correct|true)|you(?: ve)? got it|you re right|quite right|đúng(?: (?:rồi|vậy|thế))?|chính xác(?: rồi)?|chuẩn(?: rồi)?)(?: (?:yes|yeah|chief|exactly|correct|đó|đấy|nha|nhé))*')
export const isYes = (words: string): boolean => forms(words).some((form) => SAID_YES.test(form) || ASSENT.test(form) || CORRECT.test(form))
export const isNo = (words: string): boolean => HUM_NO.test(words) || (forms(words).some((form) => SAID_NO.test(form)) && !(MARK.test(words) && asksByNo(words)))
const ASK_IT = whole('(?:(?:yes|yeah|yep|ok|okay|sure|please|ừ|ờ|vâng|được|có) )*(?:go ahead (?:and )?)?(?:(?:do )?(?:ask|tell)(?: (?:it|them|him|her|that|away))?|(?:hỏi|nói|bảo)(?: (?:đi|nó|giúp|hộ|luôn|xem|thử))*)(?: (?:please|then|now|nhé|nha))*')
/** Yes, ask it: to "Shall I ask Site?". */
export const wantsAsked = (words: string): boolean => !isQuestion(words) && (isYes(words) || ASK_IT.test(plain(words)))
/** "Yes, ask them.": that an agent is to be asked, and not what. */
export const asksThem = (words: string): boolean => !isQuestion(words) && ASK_IT.test(plain(words)) && /(?:^| )(?:ask|hỏi)(?= |$)/u.test(plain(words))
/** "That one", "your idea": a yes only where Chief has just put something forward. */
const TO_WHAT = whole('(?:(?:ok|okay|yes|yeah|alright|sure|right|good|let s|go with|take|go for) )*(?:that one|the same|yours|your (?:pick|idea|choice|suggestion|advice|way|plan|recommendation)|what you (?:said|say|suggest|suggested|think|would do|d do)|as you (?:say|said|suggest|think)|do as you (?:say|said|suggest)|theo (?:ý )?(?:đó|vậy|thế|em|chief)|cái đó)(?: (?:then|please|now|đi|nhé|luôn|nha))*')
/** A yes that says nothing of what to: "that one" does. */
export const isPlainYes = (words: string): boolean => isYes(words) && !forms(words).some((form) => TO_WHAT.test(form))
/** They do not know, or need a moment. That is no answer, whatever comes with it: a model once sent "I don't know" as one. */
const DOUBTS = whole(`${led(['sounds', 'joins', 'okays', 'yes'])}(?:` + [
  '(?:(?:i|we) )?(?:really |honestly |just |still )*(?:don t|do not|dunno|didn t)(?: really)?(?: know)(?: .*)?', 'dunno(?: .*)?', '(?:i have |i ve )?(?:got )?no (?:idea|clue)(?: .*)?', '(?:(?:i m|i am|we re|im) )?(?:still |really |honestly )*(?:not|un) ?(?:so |really |too |quite |entirely |yet )?(?:sure|certain|decided)(?: .*)?', '(?:i m |i am )?(?:still )?(?:undecided|unsure|torn|thinking)(?: .*)?',
  'maybe(?: .*)?', 'perhaps(?: .*)?', 'possibly(?: .*)?', 'probably(?: .*)?', '(?:i )?(?:guess|suppose)(?: .*)?', '(?:it )?(?:might|could) be(?: .*)?', '(?:it |that )?(?:all )?depends(?: .*)?', '(?:let me|i (?:need|have|want|ve got|got) to|i ll have to|gotta|i ll) think(?: .*)?', '(?:just )?(?:give me |gimme )?(?:a|one|another|two) (?:sec|secs|second|seconds|moment|minute|minutes)(?: .*)?',
  '(?:hold on|hang on|wait|wait up)(?: (?:a|one) (?:sec|second|moment|minute|bit))?', '(?:that s |it s )?(?:hard|difficult|tough|tricky) to (?:say|tell|decide|choose)(?: .*)?', '(?:that s a )?(?:good question|tough one|tough call|hard one)', 'what do you think(?: .*)?', 'i can(?:t| t| not|not) (?:decide|say|tell|choose)(?: .*)?',
  '(?:(?:anh|em|chị|tôi|mình|mình cũng|anh cũng) )?(?:cũng )?(?:chưa|không|chẳng|ko|hổng) (?:biết|chắc|rõ|nghĩ ra|quyết được|quyết)(?: .*)?', '(?:để|cho) (?:(?:anh|em|chị|tôi|mình) )?(?:nghĩ|coi|xem|tính|suy nghĩ|cân nhắc)(?: .*)?', '(?:có lẽ|chắc là|hình như|có thể|có khi)(?: .*)?', 'chắc (?:vậy|thế|được|ok)', 'khoan(?: đã| khoan)?', '(?:chờ|đợi)(?: (?:chút|tí|xíu|một chút|một tí|đã|anh|em|tí đã|chút đã))*', 'khó (?:nói|nghĩ|quyết|chọn)(?: .*)?', '(?:em|chief) (?:nghĩ|thấy) (?:sao|thế nào)(?: .*)?', 'tính sao(?: .*)?',
].join('|') + ')')
export const doubts = (words: string): boolean => DOUBTS.test(plain(words))
/** Nothing but a yes or a no: it is about what was just put to them, and says nothing by itself. */
export const isYesOrNo = (words: string): boolean => !isQuestion(words) && (isYes(words) || isNo(words))
const MARK = /\?\s*$/, SAID_SO = /(?:^| )(?:why not|sao không)$|^\S+ \S+.* (?:ok|okay|alright|all right|please|nhé|nha)$/u
/** "Dark green?", "Go ahead?" and "Yes?", as a recognizer writes a voice that goes up: what they want, or what they ask. "Why not?" is a yes all
 *  the same, and "open it, okay?" an order. */
export const endsAsking = (words: string): boolean => MARK.test(words) && !SAID_SO.test(plain(words))
/** The word at the end of a question that is a no by itself: "được chưa?", "vậy ok không em?". */
const ASKING_NO = / (?:không|chưa)(?: (?:vậy|thế|ạ|hả|nhỉ|ta|em|anh|chị|chief))*$/u
/** Before it stands no more than a sound, or what makes it one: "dạ không?", "vẫn chưa", "không không", "chắc là không". */
const ONLY_NO = new RegExp(`^${led(['sounds', 'calls'], 'dạ|ừ|vâng|thôi|vẫn|cũng|thì')}$|(?:^| )(?:là|không|chưa) $`, 'u')
const AFTER_STOP = /[,.;:!…]\s*(?:không|chưa)(?:\s+(?:không|chưa|vậy|thế|ạ|hả|nhỉ|ta|em|anh|chị|chief))*[\s?.!…]*$/iu
/** It asks by that word, and says no no: "ok không?" does, and "ok, không." does not. */
export const asksByNo = (words: string): boolean => {
  const said = plain(words)
  return ASKING_NO.test(said) && isQuestion(words) && !ONLY_NO.test(`${said.replace(ASKING_NO, '')} `) && !AFTER_STOP.test(words)
}
/** All of it asks whether that is so: "vậy được không?", "chắc chưa?". It is about what was just said, whatever that was. */
export const asksIfSo = (words: string): boolean => asksByNo(words) && (isYes(beforeNo(words)) || /(?:^| )(?:chắc|ổn)$/u.test(beforeNo(words)))
/** What they say without that word: "để sau được" of "để sau được không?" is a time all the same. */
export const beforeNo = (words: string): string => asksByNo(words) ? plain(words).replace(ASKING_NO, '') : words
/** What they say there, without its mark. */
export const unasked = (words: string): string => words.replace(MARK, '')
/** When: an answer by itself. "Thứ hai" is Monday, and the second one after "cái". */
const TIME = /(?:^| )(?:today|tonight|tomorrow|(?:next |this )?(?:morning|evening|noon|night|week|weekend|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|january|february|march|april|june|july|august|september|october|november|december|hôm nay|tối nay|sáng mai|ngày mai|mai|tuần sau|tháng sau|chủ nhật|(?<!cái |phương án |cái số |lựa chọn )thứ (?:hai|ba|tư|năm|sáu|bảy))(?= |$)/u
/** Words about the talk itself: "your idea", "the other one". Who did not hear it cannot follow them. */
const TALK = new Set(content('idea pick choice suggestion suggested advice view plan way option other others same else instead recommendation recommend opinion ý kiến gợi khác kia').concat(['other', 'same', 'else']))
/** [question] says again what stands in [source], a wish of theirs or the choice itself, and nothing about the talk: only then is
 *  a yes to it something that an agent can carry out. A name in capitals counts, whatever word it looks like ("US"). */
export function restates(question: string, source: string): boolean {
  const capitals = (text: string): string[] => text.match(/\b\p{Lu}{2,}\b/gu) ?? []
  const own = [...content(question).filter((word) => !/^(?:only|excep|just)$/.test(word)), ...capitals(question)], known = new Set([...content(source), ...capitals(source)])
  return own.length > 0 && own.every((word) => known.has(word))
}
/** The words say what is wanted by themselves, to one who knows only the question. */
export const saysWhat = (words: string): boolean => content(words).some((word) => !TALK.has(word)) || TIME.test(plain(words))

/** What Chief put forward last of a decision: its own `view`, when they had asked for that; an option it said `back` to them; the
 *  `other` one, after their no to the first. */
export interface Put { /** Undefined: its own view, and nobody can tell which of them that is. */ option?: number; how: 'view' | 'back' | 'other'; /** An idea of Chief's own, and whether this agent is to have it. */ to?: string }
/** With the decision that it is of: a yes is to that one, whatever stood before them. One left out was filled with an older question of another agent (2026-12-31). */
export interface PutOf extends Put { of: string }
/** What Chief would do of what is before them, as they heard it behind the question (decide/advice.ts): "I'd keep it closed." A bare yes takes it. [isCut]:
 *  they cut in on it, and may not have heard it. */
export interface Advice { option: number; said: string; isCut?: true }
/** What they chose, as code understands it. Not [sure]: it is said back to them first, and their next yes is to that. */
export interface Choice {
  option: number
  sure: boolean
  how?: 'other'
  /** Not to do it: nothing that has to be taken back. */
  not?: true
}

/** "What should happen to them?", "Giao tới đâu?": no yes or no answers it, whatever its options are called. "When it is ready, put it up?" has a word of those and
 *  is a question of yes and no. */
const AUX = "(?:['’]s\\b| (?:else|is|are|was|were|do|does|did|should|shall|can|could|may|might|must|will|would|to|has|have|exactly)\\b|\\?)"
const OPEN = new RegExp([
  `(?:^|[:;–-] ?|^(?:(?:so|and|but|well|then|now|okay|ok|for|in|on|at|with|if|when|once|after|before)\\b[^,]*, ?)|^(?:so|and|but|well|then|now|okay|ok) )(?:(?:for|to|in|on|at|by|with|from|of|until|under|into|onto|around|between) )?(?:(?:which|who|whom|whose)\\b|what(?:${AUX}|(?! (?:about|if|we|it|you|they)\\b) [^,]*$)|how (?!about\\b)|(?:when|where|why)${AUX})`,
  '^(?:what|where) (?!about\\b|if\\b)[^,]*$',
  // "Of these, which one goes first?" "Drop the label, which nobody reads?" is of yes and no.
  `, ?(?:which (?:ones?|of)\\b|what(?:['’]s\\b| (?!about\\b|if\\b))|how (?:much|many|long|often|should|do|does|can)\\b|(?:when|where|why)${AUX}|who (?:should|shall|gets)\\b)`,
  '^(?:of|for|the|these|those|on|with) [^,]*, (?:which|who|whom|whose|what|where|when|how)\\b[^,]*$',
  // Asked round a corner: "Could you say which one?", "Site asks where they should go?" An order to ask or say something is of yes and no.
  '^(?:(?:(?:can|could|will|would) you|please) (?:please )?(?:say|tell (?:me|us)|pick|choose|decide|let me know)|tell me|let me know|do you know|any (?:ideas?|thoughts?|wish(?:es)?|preference)|(?!(?:should|shall|have|let|make|do|ask|tell)\\b)\\p{L}+ (?:asks|wonders|wants to know))(?: (?:on|about|of|as to))? (?:which|what|where|when|who|whom|why|how)\\b',
  // "They should go where?"
  '^(?!.*\\bno matter\\b)(?:they|it|he|she|that|those|these|this|you want (?:it|them)) [^,]* (?:where|when|who|whom|what|which(?: one)?|how (?:much|many|long))\\?+$',
].join('|'), 'iu')
const OPEN_VI = /(?:^|[^\p{L}])(?:gì|nào|đâu|(?<!(?:bản|không|ngôi|vì) )sao(?! (?:lưu|chép|kê))|ai|bao nhiêu|bao giờ|bao lâu|mấy (?:giờ|ngày|tuần|tháng|lần|người)(?! (?:này|đó|kia)))(?=$|[^\p{L}])|(?:^| )mấy(?! (?:anh|chị|em|bạn|cô|chú)(?= |\?))(?: \p{L}+)?(?: (?:ạ|hả|vậy|thế|anh|chị|em))*\?$/iu, STILL_OPEN = /^(?!(?:báo|ghi|nói|hỏi|nhắn|cho) )(?:.*[^\p{L}])?(?:thế nào|làm gì|tới đâu|ở đâu|đi đâu|ra sao|(?:cho|với|của|nhờ|giao) ai|bao nhiêu)(?=$|[^\p{L}])[^,]*(?:nhé|nha|chứ)\s*\?+$|^(?:mấy giờ|ai|cái nào)(?! cũng) [^,]*(?:nhé|nha|chứ)\s*\?+$/iu
/** "Whichever is broken goes", "nobody uses it": nothing is asked with those words. */
const NONE_ASKED_VI = /(?:^|[^\p{L}])(?:không sao(?: đâu)?|(?:không|chẳng|chưa|đừng)(?: [\p{L}]+){0,3}? (?:ai|gì|nào|đâu|sao)(?: đâu)?|những (?:\p{L}+ )?(?:gì|ai|nào)|hết (?:\p{L}+ )?(?:gì|ai|nào)|bất (?:kỳ|kì|cứ) (?:\p{L}+ )?(?:ai|gì|nào|đâu)|(?:ai|gì|nào|đâu) (?:đó|đấy)|(?:ai|nào|gì|đâu) cũng|(?:nào|ai|đâu|gì|bao nhiêu|bao giờ)(?= [^,?]*,? thì ))(?=$|[^\p{L}])/giu
/** "Có gì cần đổi không anh?", "Khi nào xong thì đăng luôn?": a yes answers it. "Giao tới đâu ạ?" is only polite. */
const ENDS_VI = /(?:^|[^\p{L}])(?:nhé|nha|chứ|không|chưa|chăng|hông|luôn)(?: (?:anh|chị|em|bạn|ạ|nhỉ|vậy|hả|à))*\s*\?+$/iu
export const asksOpenly = (spoken: string): boolean => {
  const asks = spoken.normalize('NFC').split(/(?<=[.!?…])\s+/).findLast((sentence) => sentence.endsWith('?')) ?? '', own = asks.replace(/\bAI\b/g, 'it').replace(NONE_ASKED_VI, ' ')
  return OPEN.test(asks) || (OPEN_VI.test(own) && (!ENDS_VI.test(own) || STILL_OPEN.test(own)))
}
/** The question [spoken] ends in: what it offers first, and second. "Do this, or not?" offers one thing. [one]: it has no "or" but that, and does not ask openly. */
export function offers(spoken: string): { first: string; second?: string; orNot: boolean; one: boolean } {
  const asks = spoken.split(/(?<=[.!?…])\s+/).findLast((sentence) => sentence.endsWith('?')) ?? spoken
  const [first, ...more] = asks.replace(/\?+$/, '').split(/,?\s+(?:or|hay(?: là)?|hoặc)\s+/iu)
  const second = more.length === 1 ? more[0] : undefined
  const one = (more.length === 0 && !asksOpenly(spoken)) || (second !== undefined && ONLY_NOT.test(plain(second)))
  return { first, one, ...(second !== undefined && { second }), orNot: one || (second !== undefined && OR_NOT.test(plain(second))) }
}
/** "Fix it or not?", "Sửa hay không anh?": nothing else is offered. */
const ONLY_NOT = /^(?:not|no|không|chưa|hông)(?: (?:anh|chị|em|bạn|ạ|nhỉ|vậy|thế|hả|nhé|please))*$/u
const OR_NOT = /^(?:not|no|skip|leave|wait|hold|keep|drop|stop|don t|later|never|cancel|không|chưa|thôi|bỏ|để|khoan|đợi|chờ|giữ)(?= |$)/u
/** The one option that says most of what [clause] says, [but] one that is something else. */
function fitting(options: string[], clause: string, but?: number): number | undefined {
  const said = new Set(content(clause))
  const [best, next] = options.map((option, index) => ({ index, there: new Set(content(option).filter((word) => said.has(word))).size })).filter(({ index }) => index !== but).sort((a, b) => b.there - a.there)
  return best && best.there > 0 && best.there > (next?.there ?? 0) ? best.index : undefined
}

/** An option that lets the thing rest. */
export const RESTS = /^(?:hold|leave|skip|wait|keep|postpone|delay|pause|stop|don t|do not|not|giữ|để|khoan|chờ|đợi|hoãn|đừng|chưa|thôi|bỏ qua)(?= |$)/u
/** Of two, the one that does, where the other does something. */
export const restsIn = (options: string[]): number | undefined => (options.length === 2 ? only(options, (option) => RESTS.test(option.replace(/^(?:yes|no|có|không) /u, ''))) : undefined)
/** What a no most likely means, of "this, or that?": the second. */
const skips_ = (options: string[], offered: ReturnType<typeof offers>): number | undefined => (offered.second === undefined ? undefined : fitting(options, offered.second))
/** What cannot end a choice: "put it", "keep the", "move it to". "Leave it" and "hold it" can. */
const CUT = /(?:^| )(?:put|turn|switch|take|set|bring|pull|push|roll|make|give|move|change|đưa|đặt|treo|chuyển|đổi|dời|cho)(?: (?:it|that|this|them|these|those|nó|cái này|cái đó|sang))?$|(?:^| )(?:the|a|an|my|our|your|and|or|to|for|with|from|of|into|sang|vào|và|hoặc|của|với)$/u
const THE_LAST = /(?:^| )(?:the|my|our|your) \p{L}+$/u, OPENS_ONE = /(?:^| )(?:on|in|off|at|by|under|over)$/u
/** [words] are how [option] begins, and stop in the middle of it, as a pause cuts it: "put it" of "put it up", "keep the old" of "keep the old picture". */
export function isHalf(option: string, words: string): boolean {
  const all = plain(option.replace(/^(?:yes|no|có|không)(?=\W)/iu, '')), said = plain(words).replace(/^(?:(?:yes|yeah|ok|okay|ừ|please) )+(?=\S)/u, '')
  if (!said || !all.startsWith(`${said} `)) return false
  const next = all.slice(said.length + 1).split(' ')[0]!
  return CUT.test(said) || (OPENS_ONE.test(said) && /^(?:the|a|an|my|our|your)$/u.test(next)) || (THE_LAST.test(said) && !COMMON.has(next) && !TIME.test(next))
}
/** "Do it", where a yes says only that. */
const DOES = whole(`(?:(?:${YES}|alright|all right|fine|great|right|then|rồi|thì) )*(?:(?:please |let s )?do (?:it|that|so)|please do|go ahead|go for it|(?:cứ )?làm (?:đi|luôn|vậy|thế|như vậy|như thế|cái đó))(?: (?:then|please|now|đi|nhé|luôn|nha))*`)
/** "Do it", "yes, go ahead": more than a yes to whatever was asked last. */
export const saysDo = (words: string): boolean => forms(words).some((form) => DOES.test(form))

/** They tell how it is, or what others do or want: "it's closed" and "they want it open" went as their own answer (2026-12-29). */
export const tellsOf = (words: string): boolean => TELLS_OF.test(plain(words))
/** The word that is an agent's name is a thing's here: "a clover green sofa", "màu mực". */
export const namesAThing = (words: string, name: string): boolean => { const its = plain(name).replace(/^(?:a|an|some|màu|quả|trái|cây) |[^\p{L}\p{N} ]/gu, ''); return new RegExp(`(?:^| )(?:(?:a|an|some) ${its} \\S|(?:màu|quả|trái|cây) ${its}(?= |$))`, 'u').test(plain(words)) }
/** All of it does, and none of it is a wish or an assent of theirs: "they want it, so open it" is one, "hold it until the euros are
 *  tested", and "that's fine with me". Of two things ([isWhether] false) "dark green is nicer" is their choice, and what others want is none. */
export const tellsOfOthers = (words: string, isWhether: boolean): boolean => words.split(/(?<=[.;!?…])\s+|\s*[,–—]\s+|\s+(?:so|but|and|nên|nhưng|và)\s+/iu).filter((one) => plain(one) !== '').every((one) => (isWhether ? tellsOf(one) : OTHERS.test(plain(one))) && !isYesOrNo(one) && !ASSENTS.test(plain(one)) && readsAsAnswer(one, '') !== 'plain')
const ASSENTS = has('fine|good|ok|okay|great|right|perfect|correct|alright|better|best|enough|i said|i told you|with me|to me|được|ổn|đúng|tốt')
const OF_OTHERS = 'he|she|they|somebody|someone|everybody|everyone|people|said|says|told|họ|tụi nó|người ta|ai đó|nghe nói', OTHERS = has(OF_OTHERS)
const TELLS_OF = has(`${OF_OTHERS}|it s|it is|is|are|was|were|thought|nó đang|nó bị|đã`)

/**
 * What they chose of a decision they were just asked, when code can tell. [put]: what Chief put forward last. [before]: what it
 * said last, which may have named the options again. [isBack]: it has just asked the two options back.
 *
 * Sure: an option's own words, or a few that are in no other one; "the second one", where they heard them in that order; a yes
 * to what was put forward last. A bare yes or no takes the option that Think said it takes (`yes`, `no`), or one that begins so
 * itself. Where neither is known, or the question had an "or" in it, it could be to either: one of them is said back, then the
 * other (both at once were asked three times over, and nothing was ever sent). "Do it", to "do this, or not?", is to do it.
 * `neither`: a no, and nothing says what instead. Undefined: for the model.
 *
 * Where Chief had said what it would do ([d].advice), a yes takes that. "Open it tonight? I'd keep it closed.": a no may be to either then, and
 * so may "do it".
 */
/** None of what was put to them: "neither", "không cái nào". To whether something is done it is no answer that code can tell. */
const NEITHER = whole('(?:(?:um|oh|well|hmm?|no|sorry|không|thôi) )*(?:neither(?: one| of (?:them|those|these|the two))?|none(?: of (?:them|those|these|the two|it))?|not either(?: one)?|(?:i )?(?:don t|do not) (?:really )?(?:like|want) (?:either(?: of (?:them|those))?|any of (?:them|those))|(?:không|chẳng) (?:cái|màu|phương án) nào|(?:cả hai|hai cái)(?: đều)? không)(?: (?:please|thanks|thank you|really|actually|cả|hết|nhé))*')
/** Not now, whatever was asked: to "Wait with it?" it is to wait. */
const HOLDS = whole('(?:(?:um|oh|well|no|please|không|thôi|dạ) )*(?:not (?:yet|now)|hold off|hold (?:it|on to it)|chưa(?: được)?|khoan(?: đã)?)(?: (?:please|then|chief|đi|nhé|nha|em))*')
/** They see it as Chief does, or not: of what it said that it would do, and of nothing else. */
const LEADS_IT = '(?:(?:um|oh|well|hmm?|yes|yeah|yep|ok|okay|right|sure|alright|no|dạ|ừ|vâng|không|thôi) )*'
const WITH_IT = whole(`${LEADS_IT}(?:me too|same(?: here)?|(?:i )?agree(?:d)? with (?:you|that|it)|good (?:call|thinking|point|one)|fair (?:enough|point)|so (?:would|do) i|(?:i m|i am) with you(?: (?:on|there)(?: that| this)?)?|my thoughts? exactly|exactly (?:my thoughts?|what i (?:think|thought|d do|would do|d say))|(?:that s |that is )?what i(?: d| would)? (?:think|thought|do|say|said)|i(?: d| would)? (?:think|say|do) (?:so|the same|that) too|(?:anh|em|chị|tôi|mình|tui) cũng (?:nghĩ|thấy|định|tính|muốn) (?:vậy|thế|như vậy|như thế)|(?:(?:cứ|vậy|thì) )*(?:nghe|theo|làm theo) (?:ý )?(?:em|chief)|cứ (?:vậy|thế|như vậy|như thế)(?: mà làm)?)(?: (?:then|there|totally|completely|đi|nhé|nha|luôn))*`)
const AGAINST_IT = whole(`${LEADS_IT}(?:i (?:really )?(?:disagree|don t agree|do not agree|wouldn t|would not|see it differently)(?: with (?:you|that|it))?|i don t see it that way|you re wrong|that s wrong|(?:anh|em|chị|tôi|mình|tui) (?:không|chẳng) (?:đồng ý|nghĩ vậy|nghĩ thế|thấy vậy)|(?:anh|em|chị|tôi|mình|tui) (?:nghĩ|thấy) khác)(?: (?:there|really|at all|đâu))*`)
const IF_YOU_SAY = whole(`${LEADS_IT}(?:if (?:you|that s what you) (?:say|think|insist)(?: so)?|if you(?: re| are) sure|em chắc thì (?:được|ok|làm đi)|nếu em (?:thấy vậy|nói vậy|chắc))(?: (?:then|đi))*`)
/** A yes with any of these in it may be to the thing itself, whatever is said before it: "Good, do it.", "approved", "let's go" had sent the "leave it" that Chief
 *  would have done (chief-check, 2026-12-30). */
const DOING = has('do|does|done|go|goes|going|proceed|approve|approved|ship|run|start|move|make|get|take|let s|let us|now|làm|duyệt|triển|triển khai|tiến hành|chạy|luôn|liền|ngay|tiến')
/** "Do that." is to what Chief would do, and "do it" to what the question is about. */
const THAT_WAY = /(?:^| )(?:that|do so|(?:as|what|like) you|your|yours|theo (?:ý )?(?:em|chief)|(?:làm|cứ) (?:vậy|thế)|như (?:vậy|thế)|cái đó)(?= |$)|^(?:vậy|thế) (?:đi|nhé|nha)$/u
/** Not to do it, said of the thing itself: a "no" by itself may be to Chief. */
const NOT_IT = whole('(?:(?:um|oh|well|no|please|không|thôi) )*(?:(?:don t|do not|đừng)(?: (?:do it|open it|làm))?|(?:i d |i would |we d )?(?:rather|better) not|let s not|not yet|hold off|chưa(?: được)?)(?: (?:please|then|đi|nhé|nha))*')
const JUST_WHEN = whole('(?:(?:yes|yeah|no|nope|right|do it|let s do it|ừ|không|thôi|làm) )*(now|today|tonight|bây giờ|hôm nay|tối nay)')
const NOT_THAT_ONE = '(?:not (?:that|this)(?: one)?|(?:không phải|không lấy|đừng lấy) (?:cái )?(?:đó|này|vậy))'
const THE_OTHER = whole(`(?:(?:um|oh|well|hmm?|no|sorry|actually|then|không|thôi|à|mà|${NOT_THAT_ONE}) )*(?:(?:rather|i (?:meant?|said|want|like|prefer|choose|pick|ll (?:take|go with|have))|i d (?:rather|say|take|prefer|like|go with|pick)|take|do|pick|choose|make it|go (?:with|for)|let(?: u)? ?s (?:take|do|go with|go for)|ý (?:mình|tôi|anh|chị|em) là|lấy|chọn|làm|thích|theo) )?(?:the other(?: one| way| option)?|cái kia|cái còn lại|cách kia|ngược lại)(?: (?:better|more|please|then|instead|hơn|đi|nhé|nha|ạ|em))*`)
const ONLY_NOT_THAT = whole(`(?:(?:um|oh|well|hmm?|no|không|thôi) )*${NOT_THAT_ONE}(?: (?:please|then|đâu|em|nha|nhé))*`)
/** Of two, the one that was not named, and nothing more: "not that one, the other one" sets no limit to it. */
export const saysTheOther = (words: string): boolean => forms(words).some((form) => THE_OTHER.test(form) || ONLY_NOT_THAT.test(form))
const LIKES_IT = new RegExp(`^\\s*(?:(?:that(?:['’]s| is) |sounds )?(?:${GLAD_WORDS})\\s*[,.!…]+\\s+)+(?=\\S)`, 'iu')
export function understood(d: Pick<Decision, 'options' | 'spoken' | 'yes' | 'no'> & { advice?: Advice; kind?: Decision['kind'] }, words: string, put?: Put, before = '', isBack = false): Choice | 'neither' | 'either' | undefined {
  const { options } = d, advice = put || isBack ? undefined : d.advice
  // "Yes.", to "No, delete them, yes?", is to that, though an option is called "Yes".
  if (put !== undefined && put.how !== 'view' && put.option !== undefined && isYes(words) && isYesOrNo(words)) return { option: put.option, sure: true }
  for (const form of forms(words)) {
    const exact = optionOf(options, form)
    if (exact !== undefined) return { option: exact, sure: true }
  }
  // "Keep them after all.", "give them away instead.": only that they have changed their mind stands beside it.
  // "Give the old ones away" is "give them away", where it is the old ones that were asked about.
  const asks = plain(d.spoken).split(' ')
  const bare = plain(words).replace(/(?: (?:after all|instead|rather|please|then))+$/u, '').replace(/^(?:(?:actually|well|oh|wait|sorry) )*(?:tell (?:them|it) to )?/u, '')
    .replace(/(?<= )the ((?:\p{L}+ )?)ones?(?= |$)/u, (all, which: string) => (which === '' || asks.includes(which.trim()) ? 'them' : all)), settled = bare === plain(words) ? undefined : optionOf(options, bare)
  if (settled !== undefined) return { option: settled, sure: true }
  // "Perfect, print it.": they like it, and say what they want. "Cool, no." is said back, and "great, but not yet" is clear.
  const wish = words.replace(LIKES_IT, '')
  if (wish !== words && !isYes(words) && !ONLY_OKAY.test(plain(wish))) {
    const choice = understood(d, wish, put, before, isBack)
    if (typeof choice === 'object') return isNo(wish) && !holdsBack(plain(wish)) ? { ...choice, sure: false } : choice
  }
  const offered = offers(d.spoken)
  if (!offered.one && NEITHER.test(plain(words))) return 'neither'
  const other = (option: number | undefined): number | undefined => (options.length === 2 && option !== undefined ? 1 - option : undefined)
  const yes = only(options, (option) => YES_OPTION.test(option)), no = only(options, (option) => NO_OPTION.test(option)), says = (one: RegExp): boolean => forms(words).some((form) => one.test(form))
  if (advice && says(WITH_IT)) return { option: advice.option, sure: !advice.isCut }
  if (advice && says(IF_YOU_SAY)) return { option: advice.option, sure: false }
  if (advice && says(AGAINST_IT)) { const left = other(advice.option); return left === undefined ? 'neither' : { option: left, sure: false, how: 'other' } }
  // "Great.", "I think so.", "not really": said back.
  // "Chắc không." is "probably not", and with its mark "are you sure?".
  const [mayBe, mayNot] = IS_MAYBE.map((one) => one.test(plain(words)) && !(MARK.test(words) && asksByNo(words)))
  if (!isYesOrNo(words) && (mayBe || mayNot || isGladYes(words))) {
    if (put?.option !== undefined) return mayNot ? 'neither' : { option: put.option, sure: true }
    const takes = advice && (!mayNot || !offered.one) ? (mayNot ? other(advice.option) : advice.option) : !offered.one || isBack ? undefined : mayNot ? d.no ?? no ?? other(yes) : d.yes ?? yes ?? other(no)
    if (takes !== undefined) return { option: takes, sure: false }
  }
  if (isQuestion(words) || doubts(words) || wantsForMe(words, options) || saysHowItStands(words, options) || (!put && !advice && forms(words).some((form) => TO_WHAT.test(form)))) return undefined
  // What a yes to that is to, only who said it can tell.
  if (put && put.option === undefined && isYesOrNo(words)) return undefined
  if (isYes(words)) {
    if (put?.option !== undefined) return { option: put.option, sure: true }
    // "Put a primer first, or skip it?": what is skipped is a primer too, so that one is found first, and the other is to do it.
    const skips = no ?? (offered.orNot && offered.second !== undefined ? fitting(options, offered.second) : undefined)
    const doing = yes ?? other(skips) ?? fitting(options, offered.first, skips), isDoing = forms(words).some((form) => DOES.test(form))
    if (advice) {
      if ((isDoing || DOING.test(plain(words))) && !says(THAT_WAY) && offered.orNot && doing !== undefined && doing !== advice.option) return { option: doing, sure: false }
      // "Keep the old one? I'd delete it." "Okay." may be to keeping it, and there is no way back from the other. Nor may "Delete it? I'd keep it.", "Yes." reach its agent as a no.
      const its = offered.one ? d.yes ?? yes ?? other(no) : undefined, isHeavy = its !== undefined && its !== advice.option && ([its, advice.option].some((one) => (plain(options[one] ?? '').match(FINAL) ?? []).length > 0) || (d.kind !== undefined && FINAL_KINDS.includes(d.kind)))
      return { option: advice.option, sure: its === advice.option || (!advice.isCut && !isHeavy) }
    }
    if (doing !== undefined && offered.orNot && !isBack && isDoing) return { option: doing, sure: true }
    const takes = offered.one && !isBack ? d.yes ?? yes ?? other(no) : undefined
    if (takes !== undefined) return { option: takes, sure: true }
    // "Dark green, or light green?", and "Fix it, or leave it?" as well: a yes is to neither, and the first of them had been put forward for it, which nobody had said (the product
    // owner, 2027-01-01). "Do it." is to fixing it.
    return doing !== undefined && offered.one && !isBack ? { option: doing, sure: false } : 'either'
  }
  if (isNo(words)) {
    // A no to what was put forward leaves the other one where the question is whether to do it. Of two colours it may be neither.
    const left = put && (offered.one || offered.orNot) ? other(put.option) : undefined
    if (put) return left === undefined || put.how === 'other' ? 'neither' : { option: left, sure: false, how: 'other' }
    if (isBack) return 'neither'
    const takes = offered.one ? d.no ?? no ?? other(yes) : undefined, rests = restsIn(options)
    // "The letter is written. Wait with it?" "Not yet." is to wait, and had sent it (chief-cable, 2026-12-30).
    if (takes !== undefined && rests !== undefined && rests !== takes && says(HOLDS)) return { option: rests, sure: true, not: true }
    if (advice) {
      const left = takes ?? other(advice.option)
      return left === undefined ? 'neither' : { option: left, sure: takes !== undefined && (takes !== advice.option || says(NOT_IT)), ...(takes === undefined ? { how: 'other' } : rests === undefined || rests === takes ? { not: true } : {}) }
    }
    const skips = takes === undefined && options.length === 2 && offered.orNot ? skips_(options, offered) : undefined
    // A no to "Keep the old one?" does something: what of that they never heard is said back (isTold).
    return takes !== undefined ? { option: takes, sure: true, ...((rests === undefined || rests === takes) && { not: true }) } : skips !== undefined ? { option: skips, sure: false } : 'neither'
  }
  // What was put forward: behind the question, or as Chief's own view since ("What would you do?"): "The other one." had been asked "... what?" there.
  const left = saysTheOther(words) ? other(advice?.option ?? put?.option) : undefined
  if (left !== undefined) return { option: left, sure: false, how: 'other' }
  // "Now.", of "open it now, or on Monday?": too common a word to tell anything elsewhere.
  const when = forms(words).map((form) => JUST_WHEN.exec(form)?.[1]).find((one) => one !== undefined), then = when === undefined ? undefined : only(options, (option) => ` ${option} `.includes(` ${when} `))
  if (then !== undefined) return { option: then, sure: true }
  const nth = NTH.findIndex(says), order = nth >= 0 || says(LAST_ONE) ? inOrderOf(options, before) ?? inOrderOf(options, d.spoken) : undefined, at = order?.[nth >= 0 ? nth : order.length - 1]
  if (at !== undefined) return { option: at, sure: true }
  // "Drop it", "keep it in": all that these words say is in one option alone.
  const named = got(words) || words, one = !HAS_NO.test(plain(words)) && !anyBut(words) && !tellsOf(words) && plain(named).split(' ').length <= 5 ? inOne(named, options) : undefined
  return one === undefined ? undefined : { option: one, sure: put?.option === one || !isHalf(options[one]!, words) }
}

/** The words that carry a meaning, whole. */
const telling = (text: string): string[] => meant(text).filter((word) => word.length > 1 && !COMMON.has(word))
/** The option these words were before a transcriber took them for others ("Trouble label on rock" was "Drop the label"): every
 *  word of it is there, and one at least only by its sound. "Turn the label down" is an order of its own: "turn" is no "drop", and
 *  "don't trop the label" is none of it. */
export function misheard(options: string[], words: string): number | undefined {
  const heard = telling(words), hasAll = (option: string): boolean => { const own = telling(option); return own.length > 0 && own.every((word) => heard.some((one) => stem(one) === stem(word))) }
  if (options.some(hasAll)) return undefined
  const found = options.flatMap((option, index) => {
    // "Leave it" has one word, and "I love the new logo" one that sounds like it: one of them at least is there as it is.
    const own = telling(option).filter((word) => !BARE.has(word))
    const literal = own.filter((word) => heard.some((one) => stem(one) === stem(word)))
    const bySound = own.filter((word) => !literal.includes(word) && heard.some((one) => !BEGINS.has(one) && soundsLike(word, one)))
    return bySound.length && literal.length && literal.length + bySound.length === own.length && heard.length <= own.length + 2 && isSameWay(option, words) ? [index] : []
  })
  return found.length === 1 ? found[0] : undefined
}
/** How an answer or an order in one's own words begins, and what it may be alone: a time, a number, "the green one". */
const BEGINS = new Set(('add allow always ask before begin bring build buy call cancel change check choose clean close come continue copy create cut delay delete deploy do don double drop finish fix follow get give go hide hold increase just keep leave let limit '
  + 'lower make merge move never not only open pause pay pick play post publish put raise reduce release remove rename replace restart return roll run save say send set share ship show skip start stop swap switch take tell test try turn undo update use wait write yes no but if when once until unless after with without for '
  + 'instead rather either neither both all none half except '
  + 'ừ vâng dạ được để đợi chờ làm dùng bỏ giữ chỉ không đừng mở đóng xoá xóa thêm sửa đổi chuyển gửi bật tắt dừng chạy thử nhưng nếu khi sau trước cho cả lấy chọn hoãn dời viết đăng tạm cứ thôi').split(' '))
/** "I'd rather wait", "we should keep it": said of oneself, and a choice all the same. */
/** [words] name a thing that [of] has, and not only what is done with it, or when: "open the window tonight" says nothing of "Open the beta tonight". */
export const namesThing = (words: string, of: string): boolean => { const things = new Set(meant(plain(of).replace(new RegExp(TIME, 'gu'), ' ')).filter((word) => !BEGINS.has(word)).flatMap((word) => content(word))); return things.size > 0 ? content(words).some((word) => things.has(word)) : shares(words, of) }
const WANTS = /^(?:(?:i|we) (?:want|d rather|would rather|rather|d prefer|prefer|need|d like|would like|say|choose|pick|ll take|vote for|should|d (?:keep|wait|leave|open|go|do))|let s|(?:anh|em|chị|tôi|mình) (?:muốn|chọn|thích)) /u
/** It says how something is, and not what should be done with it. */
const TELLS_HOW = /(?:^| )(?:is|are|was|were|am|s|looks?|seems?|sounds?|feels?|has|have|had|does|did|works?|broke|came|went|love|like|hate|think|là|đang|đã|bị|trông|nhìn|có vẻ|hình như|thấy|thích|nghĩ)(?= |$)/u
const NUMBER = /(?:^| )(?:\d+|two|three|four|five|six|seven|eight|nine|ten|twenty|half|hundred|thousand|percent|euros?|dollars?)(?= |$)/u
/** A reason, and what comes of it: "the launch moved to spring, so no". */
const SO = /(?:^| )(?:so|therefore|nên|vậy nên|thế nên|vậy thì) (?:(?:it|that) (?:s|is) )?(?:a )?(?:yes|yeah|yep|no|nope|có|ừ|không|thôi)$/u
/**
 * Whether these words can be an answer to the question in one's own words. `plain`: they begin as an answer or an order does
 * ("open it, but not in Europe"), or end as one. `maybe`: they have a word in common with [about] (the question, its options, its facts, what its
 * agent works on), or are a time or a number. Else they were heard wrong, or meant for another.
 */
export function readsAsAnswer(words: string, about: string): 'plain' | 'maybe' | undefined {
  const said = meant(words)
  if (!said.length || doubts(words) || isQuestion(words) || !saysWhat(words)) return undefined
  if (BEGINS.has(said[0]) || WANTS.test(`${said.join(' ')} `) || SO.test(plain(words))) return 'plain'
  return !TELLS_HOW.test(said.join(' ')) && (shares(words, about) || TIME.test(said.join(' ')) || NUMBER.test(said.join(' '))) ? 'maybe' : undefined
}
export const FINAL = /(?<=^| )(?:delete|drop|remove|erase|wipe|purge|clear|destroy|discard|overwrite|reset|revert|cancel|terminate|disable|uninstall|pay|buy|spend|order|charge|refund|transfer|publish|ship|release|deploy|launch|merge|push|send|post|email|invite|announce|grant|revoke|share|sign|xoá|xóa|huỷ|hủy|mua|trả|chuyển tiền|thanh toán|phát hành|triển khai|công bố|gửi|đăng|cấp)(?= |$)/gu
const LINKS = /(?<=^| )(?:trong(?= )|tức(?= là ))/gu
export const FINAL_KINDS = ['delete', 'spend', 'ship', 'access']
/**
 * They know what they say yes to. An option may say more than they heard where nothing is lost with it. What cannot be taken
 * back, by its kind or by what the option says, is done only when they heard it: "Run the cleanup?" had a yes that was "Yes, and
 * delete the old database". [told]: what they heard and said of it.
 */
export function isTold(d: Pick<Decision, 'kind' | 'options' | 'yes' | 'no'>, choice: Choice, told: string): boolean {
  const option = d.options[choice.option]
  // "Hide the column in the table" says no more than "The table is wide. Shall I hide the column?": the word between is nothing new.
  if (within(plain(option).replace(LINKS, ' '), told)) return true
  const isLasting = (plain(option).match(FINAL) ?? []).some((word) => !within(word, told))
  // "Did you mean for the label to go?" is "Drop the label" in other words: Think said so, and they heard what it is done to.
  const isSame = (choice.not ? d.no : d.yes) === choice.option && within(plain(option).replace(FINAL, ' '), told)
  return (!isLasting || isSame) && (choice.not === true || !FINAL_KINDS.includes(d.kind))
}
/** The option its own view was, the way it said it: "I would leave it off" was taken for its pick, "Put it up", and a "do that" sent that
 *  (2026-12-29). Its pick where it says something of that one alone. Undefined: nobody can tell. */
export function viewOf(d: Pick<Decision, 'options' | 'pick' | 'spoken'>, text: string): number | undefined {
  // "Yes" says nothing by itself: it is to do what they are asked.
  const own = d.options.map((option) => new Set(content(option).length || !YES_OPTION.test(plain(option)) ? content(option) : content(offers(d.spoken).first)))
  const views = text.split(/[.:;,!?…]+(?:\s+|$)|\s[-–—]\s/u).flatMap((part): Array<number | undefined> => {
    const said = new Set(content(part)), named = own.map((words) => (words.size ? [...words].filter((word) => said.has(word)).length / words.size : 0)), best = named.indexOf(Math.max(...named))
    const one = named[best]! >= 0.8 && named[best]! >= named[d.pick]! + 0.3 ? best : named[d.pick]! > 0 ? d.pick : undefined
    if (one === undefined) return []
    // A "not" turns what stands right after it, and nobody can tell what one elsewhere is to: "put it up because it does not cost much".
    const words = plain(part).replace(new RegExp(NEGATES, 'gu'), ' not').trim().split(' '), before = words.slice(0, words.findIndex((word) => content(word).some((it) => own[one]!.has(it))))
    const isTurned = before.slice(before.findLastIndex((word) => content(word).length > 0) + 1).includes('not')
    if (!isTurned && words.includes('not')) return [undefined]
    return [isTurned === saysNot(d.options[one]!) ? one : d.options.length === 2 ? 1 - one : undefined]
  })
  return new Set(views).size === 1 ? views[0] : undefined
}

/**
 * The words can be this choice: they say yes, no or which one, or name the option, or do as they were asked ("open it"). "How
 * many are there?" and "well, I think the" choose nothing. With no option ([picked] null) they have to say something of their own.
 */
export function chooses(d: Pick<Decision, 'options' | 'spoken'>, picked: number | null, words: string): boolean {
  if (isQuestion(words)) return false
  if (picked === null) return saysWhat(words)
  const said = plain(words)
  if (HAS_YES.test(said) || HAS_NO.test(said) || HAS_NTH.test(said)) return true
  const first = content(words)[0]
  return shares(words, d.options[picked]) || (first !== undefined && !STATES.test(said) && content(d.spoken).includes(first))
}
/** It tells how a thing is ("the beta page looks broken"), where "let's open it" does as they were asked. */
const STATES = /^(?:the|a|an|this|that|these|those|it|its|there|my|our|your|their|his|her|he|she|they|cái|con|bản|trang|nó|họ|đứa)(?= |$)/u
const ELSE = whole('(?:(?:and|so|ok|okay|yeah|yes|no|nope|thanks|rồi|thế|vậy) )*(?:what(?: s)? else(?: is)?(?: (?:there|waiting|open|left|needs me|do you (?:need|have)))?(?: for me)?|(?:is there )?anything else(?: (?:waiting|open|left|for me|there))*|what about the (?:others?|rest)(?: ones?)?|the (?:others?|rest)(?: ones?)?|còn (?:gì|việc gì|cái gì|cái nào|việc nào)(?: nữa)?(?: (?:đang )?(?:chờ|đợi))?(?: không)?|(?:mấy |những )?cái (?:khác|còn lại)(?: thì sao)?)')
/** They ask what waits beside the one before them. */
export const asksElse = (words: string): boolean => ELSE.test(plain(words))
const WHY = whole('(?:(?:but|and|so|ok|okay|hmm|well|wait|chief|mà|ủa|ơ) )*(?:why(?: (?:is (?:that|this|it)(?: so)?|that|this|now|me|tonight|today|so|do you ask|are you asking(?: (?:me|that|this))?|should i|do i (?:have|need) to|does (?:it|that) matter|do you need me|you ask))?|how come|what for|for what|what s the reason|(?:tại |vì )?sao(?: (?:vậy|thế|lại|hỏi|cần|phải|vào|tối nay|hôm nay|bây giờ))*|để làm gì|lý do(?: là)? gì|cần gì)(?: (?:then|chief|exactly|vậy|thế|nhỉ))?')
/** They ask why, and nothing else: of what is before them. */
export const asksWhy = (words: string): boolean => WHY.test(plain(words))
/** "Why not tonight?", "sao không mở tối nay": what there is against it. "Why not" by itself is a yes, and what stands behind its comma is theirs to say. */
const WHY_NOT = /^(?:(?:but|and|so|then|ok|okay|hm+|well|oh|chief|mà|nhưng|vậy|thế|ủa|ơ) )*(?:why not|why (?:don t|do not|shouldn t|can t|won t|not) (?:we|i|you|they|it)|(?:(?:tại|vì) )?sao (?:(?:lại|mình|anh|em|ta|chúng ta) )*(?:không|chưa)) (?!(?:then|chief|please|really|indeed|em|anh|chị|nhỉ|ta|chứ|ha|nhé|nha) ?$)/u
export const asksWhyNot = (words: string): boolean => { const all = words.split(/[,.;!?…]+\s+/u), last = plain(all.at(-1)!); return WHY_NOT.test(`${last} `) && !/^(?:.* )?(?:why not|sao không|sao chưa)$/u.test(last) && !all.slice(0, -1).some(isYes) }
/** They ask for Chief's own view, and of nothing but [about], which is before them. "I don't know" before it says why they ask. */
export const asksViewOf = (words: string, about: string): boolean => asksView(words) && within(words, `${about} don know clue think recommend suggest prefer advise pick choose choice opinion view advice take yourself idea better best gut theo`)
/** So they do of [d], which is before them, whose agent is [name]: code has that. "Which one did you recommend earlier?" asks of more. */
export const asksViewOn = (words: string, d: Pick<Decision, 'question' | 'spoken' | 'options' | 'topic'>, name: string): boolean => asksViewOf(words, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''} ${name}`)
const RETRY = has('again|retry|resend|once more|gửi lại|thử lại|lần nữa')
/** Told that it did not arrive, they say so in fewer words, and nothing beside it. */
const SENDS_IT = /^(?:(?:yes|yeah|ok|okay|well|then|so|please|and|ừ|thì|vậy|rồi) )*(?:(?:just )?send (?:it|that|them|both)|gửi(?: nó)?(?: (?:đi|luôn|giúp|nhé))+)(?: (?:then|now|please|nhé|đi))*$/u
const SENDS_OFF = /^(?:(?:yes|yeah|ok|okay|well|then|so|please|and|now|ừ|thì|vậy|rồi) )*(?:(?:just |go ahead and )*send (?:it|that)(?: (?:through|off|over|out|along))?|gửi(?: nó)?(?: (?:đi|luôn|giúp|nhé|nha))+)(?: (?:then|now|please|nhé|nha|đi|luôn))*$/u
/** "Send it through, then.": what waits for their yes is to go, and they do not say what that is. Something else may come behind it. */
export const sendsOff = (words: string): boolean => SENDS_OFF.test(plain(words.trim().split(/[.!?…;]+\s+|\s[—–-]\s/u)[0]!))
/** They want what did not arrive tried again, or do not: "don't send it again" had sent it again (2026-12-29). */
export const isRetry = (words: string): boolean => (RETRY.test(plain(words)) || SENDS_IT.test(plain(words))) && !isQuestion(words) && !saysNot(words)
export const isNoRetry = (words: string): boolean => isNo(words) || (RETRY.test(plain(words)) && !isQuestion(words) && saysNot(words))
const FIRST_YES = new RegExp(`^(?:${YES}|go|let s)(?= |$)`, 'u')
const FIRST_NO = new RegExp(`^(?:${NO}|not|never)(?= |$)`, 'u')
const UNSURE = /^(?:(?:i |i m |tôi |em |mình )?(?:no idea|no clue|not sure|don t know|dunno|không biết|chưa biết|không chắc|không rõ))(?= |$)/u
const OF_CHIEF = '(?:tell|read|explain|remind|play)(?: (?:it|that|this|them))?(?: to)? (?:me|us)|let (?:me|us) (?:know|hear)|(?:nói|kể|đọc|giải thích)(?: (?:thêm|lại|cho|đi|rõ|kỹ|kĩ|anh|em|chị|tôi|mình))* (?:nghe|biết|thêm|rõ)'
const ITS_OWN = new RegExp(`(?:^| )(?:${OF_CHIEF})(?= |$)`, 'u')
const FOR_ME = new RegExp(`(?:^| )(?:${OF_CHIEF}|(?:show|give|leave|get|send|bring|find|ask|keep|help|spare)(?: (?:it|that|this|them))?(?: to)? (?:me|us)|let (?:me|us) (?:see|look|read|have)|cho (?:anh|em|chị|tôi|mình) (?:xem|coi|biết|nghe|hỏi))(?= |$)`, 'u')
/** They want something for themselves. That chooses none of [options], whatever word one of them has as well: "Tell me more." to "Tell
 *  them the date?" went out as "Yes, tell them" (2026-12-29). An option that says so itself ("Show me first") is that one. */
export const wantsForMe = (words: string, options: string[]): boolean => { const it = FOR_ME.exec(plain(words))?.[0].trim(); return it !== undefined && !options.some((one) => plain(one).includes(it)) && inOne(got(words), options) === undefined }
/** "Give me the dark green one" is the dark green one. */
const GETS = /^(?:give|get|send|bring|leave|let (?:me|us) have)(?= |$)/u
const got = (words: string): string => { const said = plain(words), it = FOR_ME.exec(said)?.[0].trim(); return it === undefined ? words : GETS.test(it) ? said.replace(it, ' ').trim() : '' }
/** The one option that has all they name. */
const inOne = (words: string, options: string[]): number | undefined => {
  const own = content(words), all = own.length ? options.flatMap((option, index) => { const known = new Set(content(option)); return own.every((word) => known.has(word)) ? [index] : [] }) : []
  return all.length === 1 ? all[0] : undefined
}
/** And only Chief can give it: "tell me more" is nothing for an agent. */
export const asksOfChief = (words: string): boolean => ITS_OWN.test(plain(words))
/** They gave an answer to what they were just asked: it begins as one, or names an option. */
export function isAnswer(d: Pick<Decision, 'options'>, text: string): boolean {
  if (isQuestion(text) || wantsForMe(text, d.options)) return false
  // "Okay, the page looks broken" is no yes; "okay" is. "No idea" is no no.
  const said = (meant(text).join(' ') || plain(text)).replace(/^let us(?= )/, 'let s')
  if (UNSURE.test(said)) return false
  return FIRST_YES.test(said) || FIRST_NO.test(said) || HAS_NTH.test(said) || saysWhen(text) || shares(text, d.options.join(' '))
}
/** What takes back all that was said before it, wherever it stands. */
const NOT_MEANT = /(?:^| )(?:just kidding|(?:i m |just )?(?:kidding|joking)|no wait|wait no|actually no|on second thought(?: no)?|i take that back|scratch that|strike that|đùa(?: thôi| đấy| tí| chút)|nói chơi thôi|à không|à thôi)$/u
/** And what an agent may be told to do as well: only where it stands by itself. "Tell Docs to cancel that" is an order. */
const NOT_THAT = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'no', 'stops'])}(?:never ?mind(?: that| it)?|forget (?:it|that|about it)|cancel (?:that|it)|that was a joke|maybe not|or maybe not|thôi|thôi khỏi|thôi bỏ đi|bỏ đi|quên đi|khỏi)$`, 'u')
/** They stop themselves: "Sure, delete them. Actually, keep them." What only opens a sentence ("oh") does so before a no. */
const STOPS_SELF = 'no|nope|nah|wait|hang on|hold on|hold it|on second thoughts?|actually no|không|khoan|khoan đã|thôi|à thôi|à mà thôi|à không|ấy|ấy ấy|chết|nhầm', OPENS = 'actually|oh|uh|um|hm+|sorry|well|then|just|please|à|ơ|ờ|ừm|mà'
const HALT = new RegExp(`^(?:${STOPS_SELF})(?= |$)`, 'u'), LEAD = new RegExp(`^(?:${STOPS_SELF}|${OPENS})(?: |$)`, 'u')
const THAT = '(?:it|that|this|them|those|these|one|ones|any|all|of|everything|anything|nó|cái đó|cái này|gì|hết|nữa|đi|nha|nhé|đã|vậy)'
const LEAVES_IT = new RegExp(`^(?:(?:leave|keep|let) ${THAT}(?: (?:alone|be|there|for now|private|secret|hidden|as (?:it|they) (?:is|are)|how (?:it|they) (?:is|are)|(?:until|till) .+))*|(?:cứ )?(?:để (?:đó|yên|im|nguyên)|giữ (?:lại|nguyên|kín))(?: ${THAT})*)$`, 'u')
const FORGETS = new RegExp(`^(?:forget|ignore|disregard|scratch|scrap|skip) (?:${THAT}|what i said|(?:that )?i (?:just )?said(?: (?:that|it|so|anything|yes))?)$|^(?:bỏ|quên) (?:đi|nó|cái đó)$`, 'u')
const DO_NOT = /^(?:don t|do not|let s not|never|đừng|khỏi|không|chớ)(?: (.+))?$/u
/** "Hold on, don't pass that on yet": nothing of it is to go, whatever word was used for it before. */
const PASSES_ON = new RegExp(`^(?:pass|send|tell|say|gửi|nói|chuyển)(?: (?:${THAT}|on|yet|now|vội|ngay))*$`, 'u')
/** Why they take it back: "I said it too fast". */
const TOO_SOON = /^(?:i|we|tôi|em|anh|chị|mình) (?:just )?(?:said|spoke|answered|nói|trả lời|lỡ)(?= |$)/u
/** What comes behind a yes or an order turns it round, and puts nothing else in its place: "Wait, no, don't pay that." "Keep the ones from May" is less of
 *  it, and "open the other one" something else. [question]: what it is said to, with the act in it that a bare "yes" does not name. */
function turnsRound(parts: string[], question: string): boolean {
  // "No, no, leave them be." and "Wait, don't." are a no from the first word.
  const first = parts.findIndex((one) => !LEAD.test(one) && !isNo(one) && !saysNot(one))
  if (first < 0) return false
  let isStopped = false, isOpened = false
  const before = new Set(parts.slice(0, first + 1).flatMap((one) => content(one))), asks = new Set(content(question)), isAct = (its: string): boolean => question !== '' && !` ${plain(question)} `.includes(` ${its.split(' ')[0]} `)
  for (let at = first + 1; at < parts.length; at++) {
    let its = parts[at]!
    for (let lead = LEAD.exec(its); lead && its !== ''; lead = LEAD.exec(its)) {
      // "Don't" is what they say, and "không gửi" as well.
      if (DO_NOT.test(its) && its !== 'không' && !/^không (?:không|đừng|khỏi|để|giữ) /u.test(its)) break
      if (HALT.test(its)) isStopped = true; else isOpened = true
      its = its.slice(lead[0].length)
    }
    // "Tháng hai, không phải tháng một" says which one, and calls nothing off.
    const not = !isStopped && /^không phải \S/u.test(its) ? null : DO_NOT.exec(its), isLeft = LEAVES_IT.test(its), isSaidBefore = not?.[1] === undefined || content(not[1]).every((word) => before.has(word)), isAsked = !isSaidBefore && content(not![1]!).every((word) => before.has(word) || asks.has(word))
    const turns = (isStopped && not?.[1] !== undefined && PASSES_ON.test(not[1])) || (isAsked && (isStopped || isOpened)) || (isLeft && isOpened && isAct(its)) || (not && isSaidBefore && (isStopped || isOpened || (not[1] !== undefined && content(not[1]).length > 0))) || (FORGETS.test(its) && (isStopped || isOpened)) || (isLeft && (isStopped || (isOpened && parts.slice(first, at).some((one) => !isYes(one) && !LEAD.test(one)))))
    // Why, may stand behind it: "don't, it is not ready". What is an order of its own is the last word then.
    if (turns) return parts.slice(at + 1).every((one) => !isYes(one) && (STATES.test(one) || TOO_SOON.test(one) || LEAD.test(one) || LEAVES_IT.test(one) || DO_NOT.test(one)))
    for (const word of content(its)) before.add(word)
  }
  return false
}
/** One of the ways they were asked about, in its own words: "wait with it", of "Order it, or wait with it?". That is the answer, whatever else it sounds like. */
export function isOneAsked(words: string, options: string[], question: string): boolean {
  const said = plain(words).replace(/(?: (?:please|then|nhé|nha|đi|ạ))+$/u, ''), behind = plain(afterYes(words)).replace(/(?: (?:please|then|nhé|nha|đi|ạ))+$/u, '').replace(new RegExp(`^(?:(?:${OPENS}) )+`, 'u'), '')
  const named = question.split(/[?.!:;]/u).filter((one) => /(?:^|[\s,])(?:or|hay|hoặc)\s/iu.test(one)).flatMap((one) => one.split(/,\s*(?:(?:or|hay|hoặc)\s+)?|\s(?:or|hay|hoặc)\s/iu)).map(plain)
  const own = options.map((one) => ({ way: plain(afterYes(one)), isNo: /^(?:no|không)(?!\p{L})/iu.test(one.trim()) }))
  // Behind a yes the option that says no is not what they want.
  return [...named.map((way) => ({ way, isNo: false })), ...own].some(({ way, isNo }) => way !== '' && !isYesOrNo(way) && (way === said || (way === behind && !(isNo && afterYes(words) !== words))))
}
/** They take back in the same breath what they said: nothing of it goes to anyone. "Yes, cancel it" is the answer where [asked] is
 *  whether to cancel it. */
export function takenBack(words: string, asked?: Pick<Decision, 'options' | 'spoken'>, question = ''): boolean {
  if (question && isOneAsked(words, asked?.options ?? [], question)) return false
  // Piece by piece: "open it, wait, no" says it in two, and "open it but never mind" has no comma.
  const parts = piecesOf(words), last = parts.at(-1) ?? '', two = parts.length > 2 ? `${parts.at(-2)} ${last}` : ''
  const isAnswer = asked !== undefined && shares(last, `${asked.spoken} ${asked.options.join(' ')}`)
  return (parts.length > 1 && NOT_THAT.test(last) && !isAnswer) || (NOT_MEANT.test(last) && !(parts.length === 1 && NOT_MEANT.exec(last)!.index === 0)) || NOT_MEANT.exec(two)?.index === 0 || turnsRound(parts, question)
}
/** It is only a taking back, of what they said before it: "Scratch that.", "Thôi bỏ đi." */
export function takesBackBefore(words: string): boolean {
  const parts = piecesOf(words)
  return parts.length === 1 && (NOT_MEANT.exec(parts[0]!)?.index === 0 || NOT_THAT.test(parts[0]!))
}
/** What they say piece by piece, without the words that only join them. */
export const piecesOf = (words: string): string[] => words.split(/[,.;!?…]+|\s[–-]\s|\s(?=(?:but|and|though|nhưng|mà|và)\s)/iu).map((one) => plain(one).replace(/^(?:(?:but|and|or|though|nhưng|mà|và)(?: |$))+/u, '')).filter(Boolean)
/** What they want, where they end in doubt of it, or want time for it: "open it" of "open it, but I'm not sure" and of "open it and let me think
 *  about it". */
export function beforeDoubt(words: string): string | undefined {
  const at = [...words.matchAll(/\s*(?:[,.;!?…]+|\s[–-]\s|\s(?=(?:but|and|though|nhưng|mà|và)\s))\s*(?:(?:but|and|though|nhưng|mà|và)\s+)*(?=\S)/giu)].at(-1)
  if (!at || isQuestion(words)) return undefined
  const [sure, last] = [words.slice(0, at.index), words.slice(at.index + at[0].length)]
  // "No, wait." is a no, and "open it, wait" is about to be something else.
  return plain(sure) !== '' && doubts(last) && !(isNo(sure) && /^(?:please )?(?:wait|hold (?:on|it|off)|chờ|khoan|đợi)(?: đã| please)?$/u.test(plain(last))) ? sure : undefined
}
const NEGATES = has('not|never|no|nor|none|nothing|nobody|without|cannot|(?:don|doesn|didn|won|wouldn|isn|aren|wasn|shouldn|mustn|needn|can|couldn) t|không|đừng|chưa|chẳng|chả|khỏi|cấm')
/** What is said after a yes or a no that stands by itself: "No, keep it closed" does not say not to. */
const bared = (text: string): string => text.normalize('NFC').replace(/^(?:\s*(?:yes|yeah|yep|ok|okay|sure|no|nope|nah|có|không|ừ|vâng|dạ|được|rồi)\s*[,:;.!–-]+\s*)+(?=\S)/iu, '')
export const saysNot = (text: string): boolean => NEGATES.test(plain(bared(text)))
/** Every one of [words] is doubted. Some of them may be missing, and nobody knows which: nothing goes to an agent on these, whatever was
 *  asked, offered or said before them. */
export function isAllDoubted(words: string, unsure: string[] | undefined): boolean {
  const doubted = new Set(unsure?.flatMap((one) => plain(one).split(' '))), said = plain(words)
  return said !== '' && said.split(' ').every((one) => doubted.has(one))
}
/** [words] are a yes by what is doubted alone: "Wait. Delete them.", where the end may be somebody else's, in one breath with theirs. Where all of it is doubted that is known already. */
export function isYesInDoubt(words: string, unsure: string[] | undefined): boolean {
  if (!unsure?.length || isAllDoubted(words, unsure)) return false
  const doubted = new Set(unsure.flatMap((one) => plain(one).split(' '))), [out, left] = [true, false].map((is) => plain(words).split(' ').filter((one) => doubted.has(one) === is)) as [string[], string[]]
  return out.some((one) => isYes(one) || content(one).length > 0) && !left.some(isYes)
}
/** What they want rests on a word that the recognizer itself doubts: a yes, a no, a not, or one that carries a meaning; or it doubts
 *  every one of them, "do it" too, as some may be missing. It is asked back then, in a few words, and not sent. */
export function isShaky(words: string, unsure: string[] | undefined): boolean {
  if (isAllDoubted(words, unsure)) return true
  const doubted = new Set(unsure?.flatMap((one) => one.split(/[^\p{L}\p{N}\p{M}]+/u)).map((one) => one.trim()).filter(Boolean)), said = new Set(plain(words).split(' '))
  // In capitals it is a name, whatever word it looks like: "US".
  return [...doubted].some((one) => { const word = plain(one); return said.has(word) && (/\d|\p{Lu}{2}/u.test(one) || content(word).length > 0 || isYes(word) || isNo(word) || NEGATES.test(word)) })
}
/** [text] and [words] want the same: neither says not to where the other does. A model left that word out, and "don't tell Docs to
 *  deploy" went as "Deploy." */
export const isSameWay = (text: string, words: string): boolean => saysNot(text) === saysNot(words)
/** [option] can be what [words] want: "don't run it" is "No, leave it", and never "Yes, run it". */
export const agrees = (option: string, words: string): boolean => isSameWay(option, words) || (NO_OPTION.test(plain(option)) && saysNot(words) && !shares(bared(option), words))
const parted = (words: string): string[] => words.split(/(?<=[.;!?…])\s+|,\s+(?:and |then |và |rồi )*|\s+(?:and then|and|và|rồi)\s+(?=(?:how|what|is|are|when|where|why|who|tell|ask|show)(?= ))/iu).map((one) => one.trim()).filter((one) => plain(one) !== '')
const isAsked = (one: string): boolean => isQuestion(one) || isForChief(one)
/** [parts] of what they said as one again: "No., keep it" had reached an agent, for a no with its full stop (2026-12-30). */
export const asSpoken = (parts: string[]): string => parts.reduce((all, one) => (all === '' ? one : `${all}${/[.!?…;:]$/u.test(all) ? '' : ','} ${one}`), '')
/** [words] clause by clause, without those that ask Chief something: "open it, and how are the docs". */
export function clauses(words: string): string[] {
  const all = parted(words), own = all.filter((one) => !isAsked(one))
  return own.length ? own : all
}
/** Words of a limit that limit nothing, where nothing follows them: the yes beside them is a plain one. */
export const NO_LIMIT = /(?<!\p{L})(?:not (?:a |any )?(?:problem|issue|trouble)|(?:that['’]?s|that is|it['’]?s|it is|this is) the only (?:way|thing|choice|option)|but of course|without (?:a |any )?(?:doubt|question|hesitation)|after all(?:,? why not)?|once and for all|if you (?:don['’]?t|do not) mind|if (?:it|that) helps|before it['’]?s too late|(?<=[,.!] ?)(?:no (?:problem|worries|doubt|question)|(?:don['’]?t|do not) worry|đừng lo|không (?:sao|(?:có )?vấn đề gì|có gì))(?: (?:đâu|cả))?)(?=\s*(?:[,.!;…]|$))/giu
/** A yes or a no stands before what they say, and so it is an answer first: "yes, Docs can do it". "Không phải Docs" has none. */
export const isLedByAnswer = (words: string): boolean => afterYes(words) !== words && !/^\s*(?:no|không) (?=\S)/iu.test(words)
/** What comes after a yes or a no: "tell Porch to wait" of "yes, tell Porch to wait". A "no" or "không" right behind a yes that runs on into what they say is a word
 *  of that, and no answer: "no videos" of "yes, no videos", "không phải hôm nay" of "ừ, không phải hôm nay". */
const ANSWER_BEFORE = /^\s*(?:(?:no|không)\s+(?=\S))*(?:(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|nope|nah|có|ừ|vâng|dạ|được|rồi)(?:\s*[,.!…–-]+\s*|\s+)|(?:no|không)\s*[,.!…–-]+\s*|no\s+(?=(?:tell|ask|let|have|keep|leave|wait|stop|don|do|it|that|this|i|we|you|not|just|only|the)(?![\p{L}-]))))*(?=\S)/iu
export const afterYes = (words: string): string => words.replace(ANSWER_BEFORE, '')
/** An order that begins with a yes, without it: "Pay the two bills." of "Yes, pay the two bills.". Undefined: it has none, or what comes after it hangs on it ("yes, but only the small ones"), or is a yes as well ("yes, go ahead"). */
export function withoutYes(words: string): string | undefined {
  const rest = /^\s*(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|ừ|vâng|dạ|có|được)\s*[,.!…–-]+\s*)+(?!(?:but|and|only|just|if|as|nhưng|mà|và|chỉ|nếu)(?!\p{L}))(\p{L}.*)$/isu.exec(words)?.[1]
  return rest === undefined || isYes(rest) ? undefined : `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`
}
/** "Có bản sao không?" asks, and its "có" is no yes. "Có, sao không?" is one, and so may "có sao không" be, "có nhưng chưa" and "có em à". */
const HAS_IT = /^\s*có\s+(?!(?:chứ|rồi|nhé|nha|sao|nhưng|mà|thì)(?!\p{L}))[^,.;:!?…–]*[^\s,.;:!?…–]\s+(?:(?:không|chưa)(?:\s+(?:ạ|vậy|thế|em|anh|chị)){0,2}\s*[.?]*|(?:à|hả)(?:\s+(?:em|anh|chị))?\s*\?+)\s*$/iu
const BUT_NOT = /(?:^| )(?:nhưng|mà|thì|còn) (?:không|chưa)(?= |$)/u
export const asksIfAny = (words: string): boolean => HAS_IT.test(words.normalize('NFC')) && !BUT_NOT.test(plain(words))
/** Somebody is to be told something, and not the one that asks ("it", "them"): that is no answer to it. */
const TELLS_ONE = /^(?:(?:can|could|would|will) you |go |let s |i want you to |i need you to |please |just )*(?:tell|ask|remind|message|notify|bảo|nhắn|nói với|nói cho|kêu|nhờ|nhắc|báo|yêu cầu|dặn) (?!(?:it|him|her|them|this|that|these|those|me|us|you|nó|họ|tụi nó|bọn nó|tôi|anh|em|chị|mình)(?= |$))(?<who>\S+(?: \S+)?)/u
/** Behind a yes or a no comes something that is no answer to who asks: an order for another than [who], or that they do not know. "Yes, tell
 *  everyone to stop" and "yes, the beta, I am not sure yet" had gone to it as they were. */
export function turnsAway(words: string, who: string): boolean {
  const rest = afterYes(words), told = TELLS_ONE.exec(plain(rest))?.groups?.who, last = parted(rest).at(-1) ?? ''
  return (told !== undefined && !shares(told, who)) || doubts(last)
}
/** There is more than one thing in [words], as far as marks and joining words show: a question at the end may have an order before it. */
export const hasMoreParts = (words: string): boolean => /[,.;:!?…]\s|\s(?:and|but|còn|mà)\s/iu.test(words.trim())
/** They ask Chief something beside what they say. */
export const asksBeside = (words: string): boolean => { const all = parted(words); return all.length > 1 && all.some(isAsked) }
/**
 * Every word they said that carries a meaning stands in [text], or in what they were asked ([asked]): only then is it their order
 * in other words. "Open the beta tomorrow" is no "Open the beta tonight", and "tell Docs to avoid the deploy" no "Deploy."
 * [names]: words that only say to whom. [others]: what the choices they did not take say.
 */
export function saysAll(text: string, words: string, asked: string, names: string[] = [], others: string[] = []): boolean {
  const its = new Set(content(text)), other = new Set(others.flatMap((one) => content(one)).filter((word) => !its.has(word)))
  const known = new Set([...its, ...content(asked).filter((word) => !other.has(word)), ...names.flatMap((name) => content(name))])
  return content(words).every((word) => known.has(word) || PASSING.has(word))
}
const NOT_TOLD = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops'])}(?:don t|do not|never|no need to|(?:you )?(?:don t|do not) (?:need|have) to|đừng|khỏi|không cần|chưa cần|khoan(?: hãy)?) (?:tell|ask|message|notify|remind|warn|inform|bảo|nhắn|nhắc|báo|nhờ|dặn|hỏi|nói (?:với|cho|gì))(?! (?:me|us|tôi|anh|em|chị|mình)(?= |$))(?= |$)`, 'u')
/** What in [words] says not to tell somebody something, and the rest of them. Undefined when nothing does. */
export function forbidden(words: string): { not: string; rest: string } | undefined {
  const parts = words.split(/[,.;!?…]+\s*|\s(?:but|instead|and then|nhưng|thay vào đó)\s|(?<!(?:^|\s)(?:don['’]?t|not|never|to|you|and|or|đừng|khỏi|không|chưa|cần|khoan|hãy))\s(?=(?:tell|ask|bảo|nhắn|nhờ|nhắc|dặn)\s)/iu).filter(Boolean), not = parts.filter((part) => NOT_TOLD.test(plain(part)))
  return not.length ? { not: not.join('. '), rest: parts.filter((part) => !not.includes(part)).join('. ') } : undefined
}
/** The option is the opposite of what they said: "no" with "Yes, open it". */
export function against(option: string, words: string): boolean {
  const said = plain(words), is = plain(option)
  const no = HAS_NO.test(said) && !NOT_NO.test(said), yes = HAS_YES.test(said)
  return (no && !yes && YES_OPTION.test(is)) || (yes && !no && NO_OPTION.test(is))
}
/** Words that name nothing, so they are about what was just asked: "yes", "the first one". */
export const isBare = (words: string): boolean => content(words).length === 0

const ORDER = /^(?:(?:can|could|would|will) you |go |let s |i want you to |i need you to )?(?:tell|ask|have|get(?! back )|make|remind|order|message|send|notify|let)(?! (?:me|us|you)(?= |$))(?= )|^(?:bảo|nhắn|nói với|nói cho|kêu|nhờ|nhắc|gửi|báo|yêu cầu|dặn)(?! (?:tôi|em|anh|chị|mình)(?= |$))(?= )/u
/** They give an order for an agent. */
export const isOrder = (text: string): boolean => ORDER.test(meant(text).join(' ')) && !asksIfDone(text)
const TELLS = /^(?:(?:can|could|would|will) you |go |let s |i want you to |i need you to )?(?:tell|ask|remind|order|message|send|notify) |^(?:bảo|nhắn|nói với|nói cho|kêu|nhờ|nhắc|gửi|báo|yêu cầu|dặn) /u
/** And one that is to be passed on, whoever it is for: "tell them to go". "Get the door" is said to whoever is near. */
export const passesOn = (text: string): boolean => isOrder(text) && TELLS.test(meant(text).join(' '))
const SHOULD = /(?:^| )(?:should|must|shall|(?:need|needs|has|have|had better) to|can (?:go|start|stop|continue|proceed)|(?:cần|phải|nên|cứ|hãy|được phép))(?= )/u
/** What an agent said, as they tell it: "Site said the total is wrong" was met with "I didn't send that" (2026-12-31). "Site nói với Docs …" may be an order. */
const HAS_SAID = /^(?:(?:just|also|now|has|had|vừa|mới|đã|cũng|có|lại|đang|cứ) )*(?:said|says|told|tells|thinks|thought|claims|wrote|(?:nói|kể|than|khoe|nghĩ|báo|bảo) (?:là|rằng)|(?:nói|than|khoe|nghĩ)(?! (?:với|cho|giúp|lại|chuyện|nhỏ)))(?= )/u
export const reportsOf = (words: string, names: string[]): boolean => {
  const said = plain(words)
  return names.some((name) => plain(name) !== '' && said.startsWith(`${plain(name)} `) && HAS_SAID.test(said.slice(plain(name).length + 1)))
}
/** A wish can be about the work without saying who should do it. It is reason to ask, not permission to send. */
export function wishesForWork(words: string): boolean {
  const said = plain(words)
  return SHOULD.test(said) || /(?:^| )ought to /u.test(said)
}
const TO_CHIEF = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays'])}(?:(?:show|give|tell|read|get|let|send|bring|remind|play|find|explain|say|ask|keep|help|wake|call) (?:me|us)|(?:check|look|see|watch|find out|figure out|explain|describe|summari[sz]e|say|speak|repeat|read|talk|list|compare|think|remember|note|forget|kiểm tra|xem|coi|đọc|nói|kể|giải thích|tóm tắt|nhớ|ghi nhớ|cho (?:tôi|anh|em|chị|mình) (?:biết|xem|nghe)))(?= |$)`, 'u')
/** Said to Chief itself, though it begins as an order does: "show me what Docs did". */
export const isForChief = (words: string): boolean => TO_CHIEF.test(plain(words)) || isNote(words)
const NOTES = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays'])}(?:(?:keep|bear|have) in mind|(?:please )?note that|(?:just )?so you know|for the record|for your information|fyi|(?:don t|do not|never) forget that|remember that|(?:xin )?lưu ý(?: là| rằng)?|(?:ghi )?nhớ (?:(?:giúp|giùm|hộ|cho) )?(?:(?:tôi|anh|em|chị|mình) )?(?:là|rằng))(?= )`, 'u')
/** They tell Chief something to know: "keep in mind that Ben is away". It is no order, whatever verb it begins with, and nothing that Chief cannot do. */
export function isNote(words: string): boolean { return NOTES.test(plain(words)) }
/** A yes to something, by whatever they call it: "the lamp one is okay", "đèn thì ok rồi đó". "Okay, good" and "that's okay" are none, nor is how a day was. */
const APPROVES = new RegExp([
  '^(?:chief )?(?:the|this|that) (?!(?:is|s|was) )(?:.+ )?(?:is|s|looks) (?:ok|okay|fine (?:by|with) (?:me|us)|good to go)$', '(?:^| )(?:approved?|go ahead)(?= |$)', '^(?:i|we) (?:m|am|are|re) (?:ok|okay|fine|good) with (?!you|that$|it$)',
  '^(?:yes|yeah|ừ|có) (?:to|for|với|cho) ', '^(?!(?:ừ|dạ|vậy|à|thế|vâng|anh|em|chị|tôi|mình|thôi) (?:thì |là )?ok)(?:.+ )(?:ok|okay|oke|okie|được) rồi(?: (?:đó|nhé|nha|đấy|em|chief))*$',
  '(?:^| )(?:duyệt|đồng ý|chốt|cho phép) (?!được)',
].join('|'), 'u')
/** They want to hear or to have something, whoever is to do it: "đọc cho anh nghe với", "xem giúp", "I want to hear it". */
const FOR_THEM = /^(?:i|we) (?:want|d like|would like) to (?:hear|see|know|listen)(?= |$)|(?:^| )(?:anh|em|chị|tôi|mình) muốn (?:nghe|xem|biết)(?= |$)|(?:^| )(?:cho|để) (?:tôi|anh|em|chị|mình) (?:nghe|xem|biết)(?= |$)|(?:^| )(?:giúp|giùm|dùm|hộ)(?= |$)|(?:^| )(?:nghe|xem|làm) (?:với|đi|cái)$/u
/** "Book me a table", "send it over, please". */
const ASKS_FOR = /^(?:(?:chief|please|just|and|so|then) )*(?!(?:they|he|she|it|that|this|you|gave|cost|made|told|sent|got|took|saved) )\p{L}+ (?:me|us) (?:an?|the|some|that|this|one|it|my|our)(?= |$)|(?:^| )please$|^(?:chief )?please(?= )/u
const RULES = /^(?:always|never|only|just|keep in mind)(?= )/u
/** What was, or how it is, and what they do themselves: "làm xong hết rồi", "chạy êm ghê", "để anh tính nhé". */
const ONLY_TELLS = /(?:^| )(?:ghê|lắm|quá|rồi)$|^để (?:tôi|anh|em|chị|mình) (?!nghe|xem|biết)|^(?:i|we) (?:ll|will) /u
/** A Vietnamese verb alone orders nothing: "mở hàng đông", and "mở nó đi". */
const URGES = /(?:^| )(?:đi|nhé|nha|với|luôn|lên|lại)(?: (?:em|nhé|nha|đi|chief))*$/u
/** They want something of this: to hear it, to have it done, or a yes of theirs to count. "Noted." to it is taken for done. What they only tell, what is
 *  to be kept in mind and a no ask for nothing. */
export function asksForIt(words: string): boolean {
  const said = plain(words), first = meant(words)[0]
  if (!said || isNote(words) || beginsNo(words) || saysNot(words) || RULES.test(said)) return false
  if (APPROVES.test(said)) return true
  if (ONLY_TELLS.test(said)) return false
  if (isForChief(words) || isOrder(words) || parted(words).some(isOrder) || FOR_THEM.test(said) || ASKS_FOR.test(said)) return true
  return BEGINS.has(first) && !JOINS.has(first) && said.split(' ').length > 1 && (tongueOf(words) === 'vi' ? URGES.test(said) : !TELLS_HOW.test(said))
}
/** Verbs that only say to pass something on, and words that only say to whom. */
const PASSING = new Set(['everyone', 'everybody', 'both', 'others', 'rest', 'tất', 'cả', 'mọi', 'người', 'tell', 'ask', 'have', 'let', 'get', 'make', 'remind', 'order', 'message', 'send', 'notify', 'say', 'agent', 'agents', 'one', 'bảo', 'nhắn', 'nói', 'kêu', 'nhờ', 'nhắc', 'gửi', 'báo', 'yêu', 'cầu', 'dặn', 'con', 'thằng', 'đứa'].flatMap((word) => [word, stem(word)]))
/**
 * There is something to do in [words] for an agent that heard nothing of the talk: said to it ("tell Docs to wait"), or begun as
 * an order is ("stop Pumps until tomorrow", "Site should wait"). [names]: the words that only name whom. A question to Chief,
 * how something looks, a doubt and a bare name are nothing to carry out.
 */
export function ordersIt(words: string, names: string[]): boolean {
  if (doubts(words)) return false
  const isTold = isOrder(words) || parted(words).some(isOrder) || isOrder(orderBehind(words)) || asksNamed(words, names), said = meant(words)
  const does = (): boolean => (names.length ? isSaidTo(words, names) : (BEGINS.has(said[0]) && !JOINS.has(said[0])) || SHOULD.test(plain(words)) || WANTS.test(`${said.join(' ')} `))
  if (!isTold && (isQuestion(words) || !does())) return false
  return tellsWhat(words, names)
}
/** "Hỏi Docs khi nào xong", as "ask Docs when it is done". Only of one of [names], and with something to ask: "hỏi vợ đã" is time to think, and
 *  "hỏi Docs đi" tells nobody what. "Hỏi Docs chưa?" asks Chief whether it has. */
export function asksNamed(words: string, names: string[]): boolean {
  const its = names.length ? new RegExp(`^(?:(?:em|chief|rồi|ừ|ok|giúp|hãy|nhờ em) )*hỏi (?:con |bên )?(?:${names.map(plain).filter(Boolean).join('|')}) (.+)$`, 'u').exec(plain(words)) : null
  return its !== null && !/^(?:chưa|rồi)(?= |$)/u.test(its[1]!) && tellsWhat(its[1]!, names)
}
/** They want one of [names] asked for something, and not told to do it: "Ask Shop when it opens.", "Hỏi Shop có mấy trang." "Again" wants it asked whatever is known. */
export function isToAskOf(words: string, names: string[]): boolean {
  const said = plain(words), name = names.map(plain).filter(Boolean).join('|')
  return name !== '' && !/(?:^| )(?:again|once more|lại|lần nữa)(?= |$)/u.test(said) && new RegExp(`(?:^| )(?:ask (?:the |my )?(?:${name}) (?!(?:please |kindly |not )*(?:to|for) )|hỏi (?:con |bên )?(?:${name}) )`, 'u').test(said) && !hasMoreBehind(words, names)
}
/** That, and nothing before or behind it that only leans to it: "Ask Shop when it opens." is decided, and "Maybe ask Shop …", "I could ask Shop …" are not. */
export const ordersToAsk = (words: string, names: string[]): boolean => isToAskOf(words, names) && /^(?:(?:please|ok|okay|yes|hey|and|so|now|then|just|chief|can you|could you|will you|ơi|à|ừ|rồi|giúp|làm ơn|em) )*(?:ask|hỏi) /u.test(plain(words))
  && !/(?:^| )(?:maybe|perhaps|or not|i think|i guess|should i|later|có lẽ|chắc|hay thôi|để sau)(?= |$)/u.test(plain(words))
/** Something stands behind the ask: "… how many pages there are, and print the map". An answer to the one settles nothing of the other. */
const hasMoreBehind = (words: string, names: string[]): boolean => {
  const low = words.normalize('NFC').toLowerCase(), at = Math.min(...names.map((one) => low.indexOf(one.normalize('NFC').toLowerCase())).filter((one) => one >= 0)), behind = words.normalize('NFC').slice(Number.isFinite(at) ? at : 0)
  return hasMoreParts(behind) || /(?:^| )(?:then|rồi|xong)(?= )/u.test(plain(behind))
}
/** Words an answer begins with, and no order does. */
const JOINS = set('yes no but if when once until unless after before with without for instead rather either neither both all none half except not nhưng nếu khi sau trước cho cả không')
/** The order is for one of [names], and not only about it: "Docs should wait", "stop Docs", "I want Docs to wait", "Docs, use the
 *  pictures". "Close Docs", "leave Docs alone" and "no, Docs is fine" went to Docs as orders (chief-review, 2026-12-29). */
function isSaidTo(words: string, names: string[]): boolean {
  const name = `(?:the |my |con |bên )?(?:${names.map(plain).filter(Boolean).join('|')})(?: (?:agent|one|page|session|harness))?`, said = plain(words)
  return new RegExp(`(?:^| )${name} (?:(?:should|must|shall)(?! (?:be|have|not be)(?= |$))|(?:needs?|has|have|had better|ought) to(?! be(?= |$))|can (?:go|start|stop|continue|proceed)|cần|phải|nên|cứ|hãy)(?= )`, 'u').test(said)
    || new RegExp(`^(?:(?:please|ok|okay|and|so|then|now|just|chief) )*(?:stop|pause|hold|halt|resume|restart|unpause|wake|dừng|tạm dừng|ngưng|cho|để) ${name}(?= |$)`, 'u').test(said)
    || new RegExp(`(?:^| )(?:(?:want|need|like) ${name} to|(?:muốn|cần) ${name}) (?=\\p{L})`, 'u').test(said)
    || BEGINS.has(meant(saidOf(words, names))[0] ?? '')
}
const ONLY_YES_NO = /^(?:yes|yeah|yep|yup|no|nope|nah|sure|ok|okay|oke|m+h+m+|không|có|ừ+m*|ừa|dạ|vâng|được)$/u
/** More is said than whom it is for. */
export function tellsWhat(words: string, names: string[]): boolean {
  const only = new Set(names.flatMap((name) => plain(name).split(' ')).flatMap((word) => [word, stem(word)]))
  return meant(words).some((word) => word.length > 1 && !COMMON.has(word) && !PASSING.has(word) && !ONLY_YES_NO.test(word) && !only.has(word) && !only.has(stem(word)) && !TALK.has(stem(word)))
}
const TAKES_BACK = has('forget|drop|remove|delete|cancel|undo|scrap|ignore|stop|no longer|any ?more|never ?mind|take (?:it|that|this) back|instead|change|replace|from now on|always|never|quên|bỏ|xóa|xoá|hủy|huỷ|không cần|đừng|khỏi|thay|đổi|từ giờ|từ nay|thôi')
/** They take back [rule], one of [all], or put another in its place. */
export const takesBack = (words: string, rule: string, all: number): boolean => TAKES_BACK.test(plain(words)) && (all === 1 || shares(words, rule) || /(?:^| )(?:rules?|luật|quy tắc)(?= |$)/u.test(plain(words)))

const LIMITS = /^(?:(?:only|just|except|without|unless|until|once|instead|not (?!sure|now|really|yet$)|if|when|with|wait (?:until|till|for)|hold (?:it|off|them|that)|keep|use|make|put|change|move|drop|add|remove|leave|delay|start with|limit|chỉ|đừng|trừ|nếu|khi nào|đợi|chờ|giữ|dùng|đổi|thêm|bỏ|tạm) )/u
/** "Open it, but not in Europe", "mở cho mọi người, trừ châu Âu". */
const LIMITED = has('only|but|except|without|unless|until|just|first|instead|after|before|chỉ|trừ|nhưng|ngoại trừ|cho đến khi|đến khi|sau khi|trước khi|thay vì')
/** A yes or a no at its head. "Go back to the other tab" has none. An "okay" is one where a word joins the rest to it, as in "okay but quick": "okay,
 *  change it to yellow" may only lead up to something else. */
const LED_BY = /^(?:(?:yes|yeah|yep|yup|sure|no|nope|nah|có|không|ừ|vâng|dạ|được)|(?:ok|okay)(?= (?:but|if|unless|as long as|provided|once|after|until|till|nhưng|nếu|miễn|sau khi) )) /u
const AROUND_TIME = /(?<=^| )(?:yes|yeah|ok|okay|no|well|but|and|then|just|do|it|this|that|next|the|on|at|in|by|to|from|of|until|till|after|before|not|only|around|about|wait|please|maybe|better|first|đi|nhé|nha|thôi|để|đến|tới|vào|lúc|sau|trước|khoảng|tầm|buổi|chờ|đợi|hãy|làm|nó|đã)(?= |$)/gu
const N_HOUR = '(?:\\d{1,2}(?: \\d{2})?(?: ?[ap] ?m)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười(?: một| hai)?)', MEAL = '(?:lunch|dinner|breakfast|work|hours|closing|opening)(?: ?time)?|(?:giờ )?(?:ăn |nghỉ )(?:sáng|trưa|tối)'
const CLOCK = new RegExp(`(?<=^| )(?:(?:half|quarter) (?:past|to) ${N_HOUR}|${N_HOUR}(?: (?:o clock|[ap] ?m|sharp|thirty|fifteen|forty five|giờ|rưỡi|sáng|trưa|chiều|tối))*|noon|midnight|first thing|early|late|(?:the )?(?:end|beginning|start|middle) of|${MEAL}|đầu|cuối|giữa|giờ|sáng|trưa|chiều|tối)(?= |$)`, 'gu')
const AT_HOUR = new RegExp(`(?:^| )(?:at|by|before|after|around|until|till|lúc|trước|sau|khoảng|tầm) (?:about )?(?:(?:half|quarter) (?:past|to) )?(?:${N_HOUR}|noon|midnight|${MEAL})(?= |$)|(?:^| )${N_HOUR} (?:giờ|o clock|[ap] ?m)(?= |$)`, 'u'), A_MEAL = new RegExp(`(?:^| )(?<!(?:after|before|at|around|over|during|by|sau|trước|lúc|giờ) )(?:${MEAL})(?= |$)`, 'u')
/** Nothing but when: "tomorrow at nine", "on Friday, after lunch". To a question that asks for a time it is as clear as an answer can be,
 *  and got nothing at all (2026-12-29). "The meeting moved to Tuesday" says more, and "lunch at twelve" is somebody's lunch. */
export function saysWhen(words: string): boolean {
  const said = plain(words)
  if (isQuestion(words) || !(TIME.test(said) || AT_HOUR.test(said)) || A_MEAL.test(said)) return false
  return said.replace(new RegExp(TIME, 'gu'), ' ').replace(/ +/g, ' ').trim().replace(CLOCK, ' ').replace(/ +/g, ' ').trim().replace(AROUND_TIME, ' ').trim() === ''
}
const SO_MANY = '(?:an|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|\\d{1,2}|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)', LED_BY_YES = /^(?:yes|yeah|yep|yup|sure|definitely|absolutely|vâng|dạ|ừ+m*|ừa|có|được)(?: (?:please|but|then|sure|do it|em|nhưng|thì|làm|mà))* /u
const IN_SO_LONG = new RegExp(`^(?:(?:in|after) (?:about |around |like |maybe )?(?:${SO_MANY} (?:minutes?|mins?|hours?)|half an hour)|(?:khoảng |tầm |chừng )?(?:${SO_MANY} (?:phút|tiếng|giờ)|nửa tiếng) nữa)(?: (?:please|or so|then|nhé|nha|em|ạ|đi|làm))*$`, 'u')
/** Only a time, and nothing to do at it: "Tomorrow", "In five minutes". */
export const onlyWhen = (words: string): boolean => IN_SO_LONG.test(plain(words)) || saysWhen(words)
/** With one of these in it a time is none to do it at: "but not today", "maybe next month", "để mai". */
export const NOT_THEN = has('not|no|maybe|perhaps|later|soon|another|other|không|chưa|đừng|chắc|sau|lát|tí|chút|khác|để')
/** "Yes, tonight.", "yes, in five minutes.": a yes, and when, and nothing else. "In five minutes" by itself, "okay, five minutes" and "yes, one moment" want that time first. */
export function yesAndWhen(words: string): boolean {
  const said = plain(words), yes = LED_BY_YES.exec(said)?.[0]
  return yes !== undefined && !isQuestion(words) && !NOT_THEN.test(said) && (IN_SO_LONG.test(said.slice(yes.length)) || saysWhen(said.slice(yes.length)))
}
const ONLY = new RegExp(`^${led(['sounds', 'joins', 'kind', 'okays', 'yes', 'no'])}(?:only|just|except|but not|not (?:in|on|for|at|before|until)|wait (?:until|till|for)|chỉ|trừ|đợi|chờ (?:đến|tới))(?= )`, 'u')
/**
 * Own words answer a question only where they speak of it, or, to one that takes a yes or a no, where they say when, or only what.
 * "Let me ask my wife first" and 131 more of the 1,882 that the review tries went to an agent as its answer, for their first word alone.
 * Undefined: they are in another language than the question, and only a model can tell.
 */
/** What a sentence may begin with and say nothing yet. */
const LEADS = /^(?:yes|yeah|yep|yup|no|nope|nah|sure|ok|okay|well|so|then|and|but|please|oh|um|uh|right|alright|không|có|ừ|dạ|vâng|được|thôi|rồi)$/u
const AT_TIME = new RegExp(`^(?:(?:at|on|in|by|around|about|maybe|from|early|late|vào|lúc) )*(?:\\d|${TIME.source.replace('(?:^| )', '')})`, 'u')
/** They answer what [asks], and say nothing beside it: a yes, a no, a choice by its words, what is to be done with it, when. With more in it
 *  the same beginning may be somebody else's in the room, right after Chief had asked: "no, she told me yesterday", "hold that door". */
export function onlyAnswers(words: string, asks: string): boolean {
  const all = plain(words).split(' '), from = all.findIndex((word) => !LEADS.test(word)), rest = all.slice(from).join(' ')
  if (from < 0) return true
  const known = new Set(content(asks)), of = (word: string): boolean => content(word).every((one) => known.has(one)), first = all[from]!
  return (BEGINS.has(first) || WANTS.test(`${rest} `) || /^(?:the|that|this|cái)$/u.test(first) || (content(first).length > 0 && of(first)) || AT_TIME.test(rest))
    && rest.replace(new RegExp(TIME, 'gu'), ' ').split(' ').every((word) => BEGINS.has(word) || /^\d+$/.test(word) || of(word))
}
const WITH_LIMIT = has('only|but|except|without|unless|until|first|instead|after|before|once|if|when|chỉ|trừ|nhưng|ngoại trừ|cho đến khi|đến khi|sau khi|trước khi|thay vì|nếu|khi')
/** What is done with a thing. */
const DOES_WITH = new Set([...BEGINS].filter((word) => !/^(?:but|if|when|once|until|unless|after|with|without|for|instead|rather|either|neither|both|all|none|half|except|yes|no|never|not|only|just|always|nhưng|nếu|khi|sau|trước|cho|cả|ừ|vâng|dạ|được|không|chỉ|đừng|cứ|thôi)$/u.test(word)))
export function answersIt(words: string, d: Pick<Decision, 'question' | 'spoken' | 'options' | 'topic' | 'facts' | 'yes' | 'no'>): boolean | undefined {
  if (isAbout(words, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''} ${d.facts.join(' ')}`)) return true
  if (tongueOf(words) !== tongueOf(d.spoken)) return undefined
  const yes = understood(d, 'yes'), said = plain(words), all = said.split(' '), known = new Set(content(`${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''} ${d.facts.join(' ')}`))
  // "Just leave the cups there" is said to somebody else. "But check the links first" says more of what was asked.
  if (!WITH_LIMIT.test(said) && all.some((word, at) => DOES_WITH.has(word) && ownThing(all, at, known))) return false
  // "Wait until Monday", and not "the meeting moved to Tuesday".
  return typeof yes === 'object' && yes.sure && (LED_BY.test(said) || isNo(clauses(words)[0] ?? '') || ONLY.test(said) || saysWhen(words) || holdsBack(said))
}
/** Beside when, and that they are to be asked, [words] name something, and none of it is of [about]. */
export function namesElse(words: string, about: string): boolean {
  const known = new Set(content(about)), things = meant(plain(words).replace(new RegExp(TIME, 'gu'), ' ')).filter((word) => !BEGINS.has(word) && !ASKED_FOR.has(word) && !/^\d+$/.test(word) && content(word).length > 0)
  return things.length > 0 && !things.some((word) => known.has(content(word)[0]!))
}
const ASKED_FOR = set('remind come back bring later again minute minutes hour hours second seconds half one two three four five six seven eight nine ten fifteen twenty thirty phút tiếng giờ nữa sau lát chút tí nhắc hỏi tới đến quay hoãn dời tạm bây')
/** They begin as what somebody wants does, whatever it is about. */
export const readsAsWish = (words: string): boolean => readsAsAnswer(words, '') === 'plain' || ONLY.test(plain(words))
/** Words that say by themselves what they want of the open question ([about] it): they go as they are, and no model is asked. */
export function isOwnAnswer(words: string, about: string): boolean {
  const said = meant(words)
  if (/\b(?:me|us)\b/u.test(words)) return false
  if (yesAndWhen(words)) return true
  if (readsAsAnswer(words, '') !== 'plain') return false
  return LIMITS.test(`${said.join(' ')} `) || (BEGINS.has(said[0]) && !isForChief(words) && !isOrder(words) && !/^(?:skip|play|send|give|say)$/.test(said[0]) && (LIMITED.test(said.join(' ')) || (saysNot(words) && shares(words, about))))
}
const ALONE = /^(?:(?:well|so|and|but|then|nhưng|mà|thì) )*(?:(?:until|till|unless|except|without|by|before|after|once|if|when|not(?= (?:in|on|for|at|before|until|till|after|to|with|by) )|as long as|đến|tới|cho đến|trừ|ngoại trừ|miễn(?: là)?|sau|trước|nếu|khi|không(?= (?:ở|cho|trong|trước|sau|vào) )|chỉ(?= (?:cho|ở|trong|từ|đến|tới|với|vào|trước|sau|mấy|một|hai|ba|những|các|cái|phần|bên|buổi|\d)))|(only|just)) (.+)$/u
/** "By the way", "after all", "if you like", "once more": none is a limit. */
const NONE_ALONE = /^(?:(?:well|so|and|but|then) )*(?:by (?:the way|all means|any chance)|after (?:all|you)|once (?:more|again)|without (?:a |any )?(?:doubt|question|problem)|(?:if|when|as long as) you(?= |$)|not (?:at all|to worry|for me)|(?:only|just) (?:a (?:moment|second|minute|sec)|now|yes|no)|khi nào|trước (?:mắt|hết)|nếu (?:được|cần))/u
/** "Draft the letter", "archive them": what is to be done, in a verb that no list has. "For the kitchen" is none. */
const DOES_IT = /^(?!(?:for|on|in|at|with|to|from|by|of|during|between|until|till|after|before|if|when|the|all|both|half) )\p{L}+ (?:the|a|an|my|our|your|it|them|this|that|these|those)(?= |$)/u
/** Only a limit, with no yes to what it limits and nothing to do: "until six", "only for the shop", "not in Europe". "Only open it for the shop" and
 *  "if it rains, close it" say what is to be done. */
export function isLimitAlone(words: string): boolean {
  const [, ...its] = ALONE.exec(plain(words)) ?? [], [only, rest] = its
  if (rest === undefined || isQuestion(words) || isForChief(words) || words.split(/[,;.!]+\s*/u).some((one) => isYesOrNo(one)) || NONE_ALONE.test(plain(words)) || (only !== undefined && (DOES_WITH.has(rest.split(' ')[0]!) || DOES_IT.test(rest)))) return false
  return !words.split(/[,;.!]+\s|(?<= )(?:then|thì) /u).slice(1).some((one) => DOES_WITH.has(plain(one).replace(/^(?:then|and|please|thì|và) /u, '').split(' ')[0]!))
}
/** "That one still waits": the verb of an option, of the thing itself. It tells how it stands, and chooses nothing. */
export const saysHowItStands = (words: string, options: string[]): boolean => {
  const said = plain(words).split(' ')
  return options.some((option) => { const verb = meant(option).find((word) => content(word).length > 0); return verb !== undefined && !said.includes(verb) && (said.includes(`${verb}s`) || said.includes(`${verb}es`)) })
}
/**
 * The option these words choose of a decision that was not just asked, but named: "for the docs page, use the pictures". They
 * say nothing that is not its own or in [names], do what one option does, and nothing that is in another alone.
 */
export function chosenOf(d: Pick<Decision, 'question' | 'options' | 'spoken'>, words: string, names: string): number | undefined {
  if (isQuestion(words) || doubts(words) || ASKING.test(plain(words)) || wantsForMe(words, d.options) || saysHowItStands(words, d.options)) return undefined
  const named = new Set(content(names)), said = content(words).filter((word) => !named.has(word)), about = new Set(content(`${d.question} ${d.spoken}`))
  const own = d.options.map((option) => content(option)), of = own.map((all) => new Set(all))
  if (!said.every((word) => about.has(word) || of.some((one) => one.has(word)))) return undefined
  const telling = said.filter((word) => of.some((one) => one.has(word)) && !of.every((one) => one.has(word)))
  const fits = d.options.flatMap((option, index) => (own[index][0] !== undefined && telling.includes(own[index][0]) && telling.every((word) => of[index].has(word)) && agrees(option, words) ? [index] : []))
  return fits.length === 1 ? fits[0] : undefined
}
const THING = '(?:\\s+(?:one|page|thing|question|agent|decision|part))', THE = '(?:(?:the|my|that|cái|con|vụ|bên|việc)\\s+)?'
/** What is said of the one they name, where the name stands apart from it: "the docs one, use topics", "use topics for the docs
 *  one". '' anywhere else: "no, Docs is fine" and "keep an eye on Docs" are about Docs, and no answer to what it asks. [names]:
 *  how it can be named. */
export function saidOf(words: string, names: string[]): string {
  const name = [...new Set(names.map(plain).filter(Boolean))].sort((a, b) => b.length - a.length).map((one) => one.split(' ').join('[\\s-]+')).join('|')
  if (!name) return ''
  const first = new RegExp(`^\\s*(?:(?:and|ok|okay|so|then|now)[,\\s]+)*(?:(?:for|on|about|with|as for|về|cho|còn|với)\\s+)?${THE}(?:${name})(?:${THING}\\s*[,:;–-]?|\\s*[,:;–-])\\s+(?=\\S)`, 'iu')
  const last = new RegExp(`[,\\s]+(?:for|cho)\\s+${THE}(?:${name})${THING}?\\s*[.!]*$`, 'iu')
  const said = words.normalize('NFC'), rest = first.test(said) ? said.replace(first, '') : last.test(said) ? said.replace(last, '') : ''
  return /\p{L}/u.test(rest) ? rest.trim() : ''
}
const AS_ONE = '(?:one|thing|question|decision|page|part|agent)', OF = '(?:for|on|about|with|as for|về|cho|còn|với)', A_THE = '(?:the|my|that|cái|con|vụ|bên|việc)'
const IT_FIRST = new RegExp(`^\\s*(?:(?:and|ok|okay|so|then|now)[,\\s]+)*(${OF}\\s+)?((?:${A_THE}\\s+)?[^,:;.!?]{1,40}?)(?:(\\s+${AS_ONE})\\s*[,:;–-]?|\\s*[,:;–-])\\s+(\\S.*)$`, 'iu')
const IT_LAST = new RegExp(`^(.*\\S)[,\\s]+(?:for|cho)\\s+((?:${A_THE}\\s+)?[^,:;.!?]{1,40}?)(\\s+${AS_ONE})?\\s*[.!]*$`, 'iu')
/** "Shop is the one with the signs." tells of it, and is nothing that they want. */
const TELLS_OF_IT = /^(?:@|it|that|this|he|she|they|these|those|we|i|there|nó|đó|đây|họ) (?:s|is|isn t|was|wasn t|are|re|were|has|had|have|did|does|made|makes|always|never|là|đã|đang|vẫn|từng|có|lúc nào cũng|luôn)(?= |$)/u
/** What stands between a verb and its thing. */
const ITS_THING = /^(?:the|that|this|those|these|my|your|his|her|our|their|cái|con|chiếc|mấy)$/u
/** The verb at [at] is for a thing that nobody had asked about: "hold that door", right after "Send it now, or hold it?", went to the agent
 *  as the answer (2026-12-29). */
const ownThing = (all: readonly string[], at: number, known: ReadonlySet<string>): boolean => {
  if (!ITS_THING.test(all[at + 1] ?? '')) return false
  const rest = all.slice(at + 2), end = rest.findIndex((word, i) => !content(word).length || (i > 0 && BEGINS.has(word))), thing = rest.slice(0, end < 0 ? undefined : end)
  return thing.length > 0 && !thing.some((word) => content(word).some((one) => known.has(one)))
}
/** [words] speak of what is asked: half at least of the things they name are in it, or, where they name none, what is to be done.
 *  "Keep an eye on Site" has a word of "Keep it closed", and is about something else. Another time, and a "not", are no things: "open it
 *  tomorrow" and "don't open it" are about "Open it tonight?", and so is all that they want with its own verb and "it". */
export function isAbout(words: string, asks: string): boolean {
  const known = new Set(content(asks)), said = plain(words), has = (word: string): boolean => content(word).some((one) => known.has(one))
  if (said.split(' ').some((word, at, all_) => BEGINS.has(word) && has(word) && /^(?:it|this|that|them|these|those|only|nó|đi|luôn|cho|ngay)$/u.test(all_[at + 1] ?? '') && !ownThing(all_, at, known))) return true
  const all = meant(said.replace(new RegExp(NEGATES, 'gu'), ' ').replace(new RegExp(TIME, 'gu'), (time) => (has(time) ? time : ' '))).filter((word) => content(word).length > 0 && !/^\d+$/.test(word)), things = all.filter((word) => !BEGINS.has(word))
  return things.length ? things.filter(has).length * 2 >= things.length : all.length > 0 && all.every(has)
}
/**
 * What they want of one that waits, where they name it first or last and apart: "the docs one, use topics", "the pump, tonight",
 * "use dates for the guide". [isIt]: they said THE one, or speak of what is asked ([asks]: the question and its options), so it
 * answers that. By a name or a topic alone it may be for the agent, or for somebody in the room: "the green box, put it on the
 * shelf". Undefined: they do not name it so.
 */
export function saidOfIt(words: string, { topic, agent, asks }: { topic: string; agent: string; asks: string }): { words: string; isIt: boolean } | undefined {
  const said = words.normalize('NFC'), topics = new Set(content(topic)), names = new Set(content(agent))
  const of = (clause: string, isOne: boolean, rest: string): { words: string; isIt: boolean } | undefined => {
    const own = content(clause)
    if (!own.length || !own.every((word) => names.has(word) || topics.has(word)) || !/\p{L}/u.test(rest)) return undefined
    return { words: rest.trim(), isIt: isOne || isAbout(rest, asks) }
  }
  const first = IT_FIRST.exec(said), last = IT_LAST.exec(said), name = plain(agent), tells = (part: string): boolean => { const its = plain(part); return TELLS_OF_IT.test(name && its.startsWith(`${name} `) ? `@${its.slice(name.length)}` : its) }
  // "It is the docs one, use topics" says what they want behind that, and "Shop is the one with the signs" nothing.
  if (last ? tells(last[1]!) : plain(said).startsWith(`${name} `) && tells(said)) return undefined
  const isOne = (thing: string | undefined): boolean => thing !== undefined && !/agent/i.test(thing)
  return (first && of(first[2]!, isOne(first[3]), first[4]!)) ?? (last && of(last[2]!, isOne(last[3]), last[1]!)) ?? undefined
}
/** To "Shall I tell Docs: use topics?": no, with or without a reason. What else they want then is another thing. */
export const beginsNo = (words: string): boolean => isNo(words) || (/^\s*(?:no|nope|nah|không|thôi)\s*[,.!–-]/iu.test(words) && !parted(words).slice(1).some((one) => isOrder(one) || readsAsAnswer(one, '') === 'plain'))
const ASKING = has('what|how|why|which|who|whether|when|where|about|gì|sao|nào|thế nào|bao nhiêu|không biết')
/** Of a few just spoken of, those that are left. */
const THE_REST = /(?:^| )(?:the (?:others?|rest)|còn lại|mấy (?:đứa|con) (?:kia|khác))(?= |$)/u
export const saysTheRest = (words: string): boolean => THE_REST.test(plain(words))

/** The part of [heard] that [words] are, in the person's own spelling. When the model got a few words of a quote wrong, all of it. */
export function theirWords(heard: string, words: string): string | undefined {
  const said = plain(words)
  if (!said) return undefined
  const parts = [...heard.normalize('NFC').matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
  const all = parts.map((part) => plain(part[0]))
  const want = said.split(' ')
  for (let at = 0; at + want.length <= all.length; at++) {
    if (!want.every((word, i) => all[at + i] === word)) continue
    const end = parts[at + want.length - 1]
    return heard.normalize('NFC').slice(parts[at].index, end.index + end[0].length)
  }
  const known = new Set(all)
  return want.filter((word) => known.has(word)).length / want.length >= 0.6 ? heard.trim() : undefined
}

const EACH = has('always|every time|each time|every single time|whenever|any time|anytime|from now on|from here on|never|luôn|luôn luôn|lần nào|mỗi lần|mỗi khi|lúc nào|bao giờ|hễ|từ nay|từ giờ|từ bây giờ')
/** "I'll check with you first each time": only a rule that was kept has Chief do so. */
export const promisesEach = (said: string): boolean => EACH.test(plain(said)) && has('(?:i ll|i will|we ll)(?: \\S+){0,2} (?:ask|check|confirm|run it|read)|hỏi lại|đọc lại|(?:sẽ|cũng) hỏi').test(plain(said))
/** Their word for "each time" stands in it: the model had copied "check with me before" as such a word, and one order became a rule. */
export const saysEach = (heard: string, each: string): boolean => EACH.test(plain(each)) && ` ${plain(heard)} `.includes(` ${plain(each)} `)
/** A quote alone proves nothing about how long they meant it. Read the entire turn before cutting off a lead. [isToAsk]: the model says that Chief is to ask them first each time, however they put that. */
export function ruleWords(heard: string, unsure?: string[], isToAsk = false): string | undefined {
  const said = plain(heard)
  if (isQuestion(heard) || takenBack(heard) || doubts(heard) || isShaky(heard, unsure)) return undefined
  if (has('haha|lol|joking|kidding|a joke|just for fun|đùa|giỡn|nói chơi|à không|actually|i mean|maybe|perhaps|or|hoặc|có lẽ|hình như').test(said)) return undefined
  const words = heard.normalize('NFC').trim().replace(/[.!…]+$/u, '')
    .replace(/^(?:(?:chief|please|làm ơn)[,\s]+)+/iu, '')
  if (/[!?;]|\.\s/u.test(words)) return undefined
  if (isToAsk) return words
  const lead = /^(?:from now on|remember(?: to| that)?|từ (?:nay|giờ|bây giờ)(?: trở đi)?|(?:ghi )?nhớ(?: là| rằng)?)[,:\s]+/iu.exec(words)
  const rule = words.slice(lead?.[0].length ?? 0).trim()
  const body = plain(rule)
  if (!body || /^(?:when|where|why|how|if|whether|lúc|khi|nếu|không biết|never mind|never heard|never seen|never on|always been|always a|always the|always wanted|always thought)(?: |$)/u.test(body)) return undefined
  // A thing already in the conversation belongs to that turn. "Remember to" can be a single job.
  if (has('it|that|this|them|nó|cái đó|cái này|cái đấy').test(body)) return undefined
  if (lead && /^(?:remember to|(?:ghi )?nhớ)$/u.test(plain(lead[0])) &&
      !has('always|never|every|each time|daily|weekly|monthly|on (?:mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays)|luôn|bao giờ|mỗi|hàng ngày|hằng ngày|hàng tuần|hằng tuần|ngày nào cũng|lần nào cũng').test(body)) return undefined
  if (lead || /^(?:always|never|luôn(?: luôn)?|(?:đừng|không) bao giờ) \S/u.test(body)) return rule
  // A timed instruction can stand on its own. A bare "not today" is also an answer to a question.
  const directive = /^(?:(?:today|hôm nay|for now|tạm thời) )?(?:no|do not|don t|đừng|không|cấm|chớ) \S/u
  return directive.test(body) && has('today|tomorrow|tonight|until|till|through|for now|temporarily|hôm nay|ngày mai|tối nay|đến|tới|tạm thời').test(body) ? rule : undefined
}

/** "Which sound would work better after dark?" is for Chief to weigh, and "Which of them sold best?" is not. */
const WEIGHS = [
  /\b(?:which|what)(?: [\p{L}-]+){0,3} (?:(?:would|will|might|should|does|do) (?:[\p{L}-]+ )?(?:be|work|look|sound|fit|suit|feel|go|do|seem)|is|are|works|looks|sounds|fits|suits|feels|goes|seems)(?: [\p{L}-]+){0,2} (?:better|best|nicer|nicest)(?= (?:for|after|at|in|on|up|with|here|there|now|then|to|as|by|during|before)(?!\p{L})|\W*$)/iu,
  /(?:^|\s)nào (?:(?:sẽ|thì|có vẻ|trông|nghe|là) )*(?:hợp|tốt|hay|đẹp|ổn|phù hợp) (?:hơn|nhất)(?!\p{L})/iu,
]
export const asksToWeigh = (text: string): boolean => { const said = text.normalize('NFC'); return WEIGHS.some((one) => one.test(said)) }
const VIEW = [
  /\bwhat (?:would you|should (?:i|we)|do you say|(?:do|did) you (?:think|recommend|suggest|prefer|advise|reckon|make of))\b/i, /\b(?:which|how) (?:one |option )?(?:would|do|should) (?:you|i|we)\b/i,
  /\byour (?:own )?(?:pick|choice|call|view|opinion|advice|take|recommendation|suggestion|thoughts?|gut|preference)\b/i,
  /\byou(?:['’]d| would)? (?:think|recommend|suggest|prefer|advise|pick|choose|go with)\b/i, /\b(?:any|a) (?:advice|recommendation|suggestion|thoughts)\b/i,
  /\bshould (?:i|we)\b/i, /\bif you were (?:me|i)\b/i, /\bhelp me (?:decide|choose|pick)\b/i, /\bwhat(?:['’]s| is) (?:best|better|the best|the right)\b/i,
  /nghĩ (?:sao|gì|thế nào|như thế nào|ra sao|nên)/i, /thấy (?:sao|thế nào|nên)/i, /theo (?:em|bạn|mày|ý|chief|cậu|chú)/i,
  /(?:^|\s)nên\s.*(?:không|gì|nào|sao|\?)/i, /(?:ý kiến|khuyên|đề xuất|gợi ý|tư vấn)/i, /chọn (?:gì|cái nào|cái gì|giúp|bên nào)/i,
]
/** "What would you look after first?", "where should I start?": what waits for them is an answer to that. */
export const asksWhatFirst = (text: string): boolean => /^(?:(?:so|and|ok|okay|chief|well|then|now) )*(?:(?:what|which|who)(?: \p{L}+)? (?:would|should|do|comes?|goes|is|s|needs?)(?= ).* (?:first|most urgent|most important)|what s (?:first|most urgent|most important|urgent)|what comes first|where (?:would|should|do) (?:you|i|we) (?:start|begin)|(?:nên |phải )?(?:làm|lo|xem|bắt đầu).* (?:trước|từ đâu)|(?:cái|việc|chuyện) (?:gì|nào) (?:gấp|trước|quan trọng) ?(?:nhất|tiên)?)(?= |$)/u.test(plain(text))
const OF_ALL = has([
  'who else|what else|anything else|anyone|anybody|everyone|everybody|everything|all of (?:them|you|it)|did i miss|have i missed|needs? me|need from me|(?:the|any|all) (?:others|rest|agents)|my agents',
  // "When does the shop open?" is of the shop.
  '(?:what(?! time)|which|who|anything|something|how many|how much|any|are there|is there)(?= ).* (?:open|waiting|pending|left|due|outstanding|urgent|stuck|blocked|questions?|on my plate|on my list|to do|for me|from me|more)', 'anything (?:more|urgent)|what more|read me the questions|(?:have|need) to do anything|is it urgent',
  'what s next|what (?:should|can|do|must|shall) i do(?= (?:now|next|today|first|then)|$)|is that (?:all|it)|am i done', 'còn (?:gì|ai|việc|cái|lại)|ai nữa|gì nữa|mọi (?:người|thứ|việc)|tất cả|đang chờ|chờ (?:anh|chị|em|tôi|mình)|cần (?:anh|chị|tôi|mình)|(?:gì|nào|ai).* gấp',
  'mấy (?:đứa|agent)|cả (?:nhóm|đội)|tiếp theo|(?:làm|cần làm) gì (?:tiếp|nữa|bây giờ|trước|đây)|ai đang (?:đợi|chờ|cần)|(?:hết|xong hết) chưa|câu hỏi nào',
].join('|'))
/** They ask of more than one thing, or of whatever there is: what any agent waits for may be the answer. */
export const asksOfAll = (text: string): boolean => OF_ALL.test(plain(text))
/** They ask what Chief would do: only then is it told its own pick. */
export const asksView = (text: string): boolean => { const said = text.normalize('NFC'); return VIEW.some((one) => one.test(said)) }
const LEFT = whole([
  '(?:(?:i m|i am|im) )?(?:not (?:really |so |too )?|un)sure(?: yet)?(?: you (?:tell me|decide|choose|pick))?', '(?:i )?(?:really |honestly )?(?:don t|do not|dunno) know(?: yet| either| really)?(?: you (?:tell me|decide|choose|pick))?', '(?:i have )?no idea', 'i (?:really )?(?:don t|do not) (?:care|mind)(?: which(?: one)?)?',
  '(?:(?:it s|that s|it is|that is) )?(?:all |entirely )?up to you', 'you (?:decide|tell me|choose|pick)(?: one)?(?: for me)?', '(?:i ll |i will |i )?leave (?:it|that|this) (?:up )?to you', 'i trust you(?: (?:on|with) (?:this|that|it)(?: one)?)?',
  '(?:either|any|both)(?: (?:one|way|of (?:them|these|those)))? (?:is|are|works?|will do|would be)(?: (?:fine|good|ok|okay|great|for me|with me|by me))*', '(?:whatever|whichever)(?: one)?(?: (?:works|is best|is better|you (?:like|want|prefer|think)))?', 'which(?: one)? (?:is|s) (?:better|best)',
  '(?:tùy|tuỳ)(?: (?:em|chief|bạn|cậu|anh|chị|mày))?(?: (?:quyết|chọn|thôi|đó|hết|cả))*', '(?:em|chief|bạn|cậu) (?:(?:tự|cứ) )?(?:quyết|chọn|quyết định|lo)(?: (?:đi|giùm|giúp|hộ|cho|thay))*(?: (?:anh|chị|tôi|mình))?(?: đi)?', '(?:sao|gì|cái nào|kiểu nào|thế nào|phương án nào) cũng (?:được|ok|tốt)',
  '(?:(?:anh|chị|tôi|mình) )?(?:chưa|không|chẳng) (?:biết|chắc|rõ)(?: (?:nữa|luôn|lắm|sao))*(?: (?:em|chief) (?:tự |cứ )?(?:quyết|chọn).*)?', '(?:cái nào|phương án nào) (?:tốt|hay|ổn)(?: hơn| nhất)?',
].join('|'))
/** They leave what they were just asked to Chief. It never decides: they hear its view, and their next yes takes that. */
export const leavesIt = (text: string): boolean => (LEFT.test(meant(text).join(' ')) || LEFT.test(plain(text))) && (!doubts(text) || TO_YOU.test(plain(text)))
/** "I don't know" alone is a doubt; with "you decide" it is left to Chief. */
/** In so many words: "you decide", "up to you", "em quyết đi". "I don't mind" and "either is fine" only may. */
export const handsOver = (text: string): boolean => YOUR_CALL.test(plain(text)) || (leavesIt(text) && HANDS_OVER.test(plain(text)))
const HANDS_OVER = /(?:^| )(?:you (?:decide|choose|pick)|up to you|(?:to|trust) you|(?:em|chief|bạn|cậu) (?:(?:tự|cứ) )?(?:quyết|chọn|lo)|(?:tùy|tuỳ) (?:em|chief|bạn|cậu))(?= |$)/u
const YOUR_CALL = /^(?:(?:it s |that s |ok |okay |well )*)your (?:call|choice|decision|pick)(?: chief| then)?$/u
const TO_YOU = /(?:^| )(?:you (?:tell me|decide|choose|pick)|up to you|(?:em|chief) (?:tự |cứ )?(?:quyết|chọn))(?= |$)/u


const PICTURE = new RegExp([
  'what(?: s| is) (?:going on|happening|up|new|the latest|the news|the status|the state of things)', 'what(?: s| is) (?:everyone|everybody|the team) (?:doing|up to)', 'how(?: s| is| are) (?:it|things|everything|everyone|everybody|we|the team)(?: going| doing| looking)?',
  '(?:is there )?(?:anything|something) new', 'any (?:news|updates?)', '(?:catch|bring) me up(?: to (?:speed|date))?', '(?:give me )?(?:a |an |the )?(?:quick )?(?:status|update|overview|summary|rundown)(?: report)?', 'update me', 'fill me in', 'what did i miss', 'what happened(?: while i was (?:away|gone|out|asleep)| last night| overnight| today)?', 'what have i missed',
  '(?:có )?gì mới(?: không)?(?: rồi)?', 'có chuyện gì(?: không| vậy)?', 'tình hình(?: sao| thế nào| ra sao)?(?: rồi)?', 'mọi (?:thứ|việc|chuyện) (?:sao|thế nào|ra sao|tới đâu|đến đâu)(?: rồi)?', 'sao rồi', 'thế nào rồi', 'đang có gì', 'có gì hot', 'báo cáo(?: nhanh)?', 'tóm tắt(?: nhanh)?', 'cập nhật(?: đi)?',
].map((one) => `(?:^| )(?:${one})(?= |$)`).join('|'), 'u')
const DAYS = '(?:on )?(?:mon|tues|wednes|thurs|fri|satur|sun)day', FOR_THAT = '(?: (?:a lot|so much|very much|again|for (?:(?:all )?(?:your|the) \\p{L}+|that|now|today|everything|all of (?:that|it))))*'
/** What stands around a goodbye, and is none: "got it", "I'm good", "thanks for your help". */
const BESIDE_BYE = `(?:ok|okay|alright|all right|right|great|good|cool|nice|lovely|excellent|perfect|well|so|yeah|yep|yes|no|nope|got it|i see|fine|then|now|chief|nothing else|for now|for today|(?:many )?thanks${FOR_THAT}|thank you${FOR_THAT}|(?:i m|i am|we re|we are) (?:all )?(?:good|fine|set)|have fun|ừ|rồi|cảm ơn|cám ơn|được rồi|nhiều|em|ơi|nhé|nha|ạ|đó|chào(?: (?:em|chief))?)`
const A_BYE = `(?:that s (?:all|it|everything)(?: (?:for now|for today|i (?:need|needed|wanted)))?|that will be all|that ll be all|we re done|i m done|i m off|(?:good ?)?bye(?: bye)?|goodbye|good night|see (?:you|ya)(?: (?:later|soon|tomorrow|tonight|then|around|next week|at (?:lunch|dinner|work|home|\\p{N}+)|in (?:a (?:bit|while|minute)|the (?:morning|evening))|${DAYS}))?|(?:talk|speak) (?:to you )?(?:later|soon|tomorrow)|catch you later|(?:i ll )?be (?:right )?back(?: (?:later|soon|tonight|tomorrow|then|in (?:a (?:bit|while|minute)|an hour)))?|i ll (?:check|come|drop|look|stop) (?:back|in|by)(?: in)?(?: with you)? (?:later|soon|tonight|tomorrow|in (?:a (?:bit|while)|an hour))|(?:lát|chút|tí)(?: nữa)? (?:quay lại|nói tiếp|ghé lại)|take care|have a (?:good|nice|great) (?:one|day|night|evening|weekend)|cheers|thế thôi|vậy thôi|thôi nhé|thế là xong|xong rồi|hết rồi|tạm biệt|chào nhé|hẹn gặp lại|mai gặp(?: lại)?|(?:anh|chị|tôi|mình) đi (?:đây|nhé|trước))`
const BYE = new RegExp(`^(?:(?:${BESIDE_BYE}|${A_BYE})(?: |$))+$`, 'u'), HAS_BYE = new RegExp(`(?:^| )${A_BYE}(?= |$)`, 'u')
const HUSH = '(?:stop|stop it|stop talking|be quiet|quiet|shut up|hush|enough|that s enough|im đi|im lặng|dừng|dừng lại|thôi đi)'
/** That it hears nothing more, and lets them be. */
const DEAF = '(?:stop|quit) (?:listening|recording|hearing)(?: (?:to )?(?:me|us|this))?|(?:don t|do not) (?:listen|record)(?: (?:to )?(?:me|us|this))?|(?:turn|switch|shut) (?:off )?(?:the |your )?(?:mic|microphone)(?: off)?|mute(?: yourself| the (?:mic|microphone))?|(?:go|get) away|leave (?:me|us)(?: alone)?|let me be|(?:đừng|thôi|ngừng|ngưng) (?:nghe|ghi âm|thu âm)(?: (?:nữa|anh|chị|tôi|mình))*|tắt (?:mic|micro|míc)|đi chỗ khác|để (?:anh|chị|tôi|mình) yên'
const TO_HUSH = whole(`${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'])}(?:chief(?: ơi)? (?:please )?${HUSH}|${HUSH} chief|stop talking|(?:be )?quiet|shut up|hush|im đi|im lặng|${DEAF})(?: (?:please|now|thanks|đi|nhé|nha))*`)
/** They tell Chief itself to stop: by its name, or by what nobody says to an agent. "Stop." alone may be for one. */
export const wantsQuiet = (text: string): boolean => TO_HUSH.test(plain(text))
/** They have had enough for now, and that answers nothing; but where [d] asks whether it is enough, or whether to stop, it is their answer. */
export function hadEnough(words: string, d?: Pick<Decision, 'question' | 'spoken' | 'options'>): boolean {
  const said = plain(words)
  // "Mấy cái còn lại để sau" begins as a question does.
  if (!saysEnough(said) || /\?\s*$/.test(words)) return false
  const asks = new Set(d ? plain(`${d.question} ${d.spoken} ${d.options.join(' ')}`).split(' ') : [])
  return !said.split(' ').some((word) => OF_AN_END.has(word) && asks.has(word)) && !d?.options.some((one) => saysEnough(plain(one)) || saysEnough(`let s ${plain(one)}`))
}
const STOP = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'])}(?:stop|dừng|ngừng)(?: (?:lại|now|please|đi|nhé))*$`, 'u')
/** "Stop." and no more: right after something went it may be to that. */
export const saysStop = (words: string): boolean => STOP.test(plain(words))
/** What they say before that, by itself: "Yes." of "Yes. Enough for now." After "ship it", "stop" alone may be to that. */
export function beforeEnough(words: string): string | undefined {
  for (const at of words.matchAll(/(?:[.!?…;]+\s+|,?\s+(?=(?:and|but|then|và|mà|nhưng|rồi)\s))(?:(?:and|but|then|và|mà|nhưng|rồi)\s+)*/giu)) {
    const then = plain(words.slice(at.index + at[0].length))
    if (at.index > 0 && then.includes(' ') && saysEnough(then)) return words.slice(0, at.index + /^[.!?…;]*/.exec(at[0])![0].length).trim()
  }
  return undefined
}
/** They end the talk. */
export const saysBye = (text: string): boolean => { const said = plain(text); return BYE.test(said) && HAS_BYE.test(said) }
const THANKS = whole('(?:(?:ok|okay|great|cool|perfect|good|nice) )*(?:thanks|thank you|many thanks|thanks a lot|thank you (?:so|very) much|cảm ơn|cám ơn)(?: (?:chief|a lot|so much|very much|nhiều|nhé|nha))*')
/** They like what they hear, and say nothing else: "good", "oh nice", "tốt lắm". */
const GLAD = whole('(?:(?:oh|ok|okay|wow|ah|very|that s|that is|so|à|ồ) )*(?:good|great|nice|cool|perfect|excellent|awesome|amazing|wonderful|lovely|brilliant|fantastic|good (?:job|work|to know|to hear|news)|nice (?:one|work|job)|well done|got it|i see|finally|tốt|hay|giỏi|ngon|tuyệt|tuyệt vời|quá tốt|được đó|biết rồi|vậy hả)(?: (?:chief|then|now|lắm|quá|đó|đấy|rồi|nhé|em|good job|well done|nice work|thanks|thank you))*')
export const isGlad = (text: string): boolean => GLAD.test(plain(text))
/** They thank, and say nothing else. */
export const saysThanks = (text: string): boolean => THANKS.test(plain(text))
/** They ask for the whole picture, not for one agent: the answer is what is new since they last talked. */
export function asksPicture(text: string): boolean {
  const said = meant(text).join(' ')
  const found = PICTURE.exec(said)
  // "What's new with Docs" is about Docs.
  return found !== null && content(said.replace(found[0], ' ')).length === 0
}
const SENT = new RegExp(`^(?:so |and |ok |okay )*(?:${[
  '(?:did|have) (?:you|u) (?:send|sent|pass|passed|tell|told|deliver|delivered)(?: (?:it|that|this|them|my (?:answer|message|decision|word)|the (?:answer|message|decision)|him|her|on))*(?: (?:yet|already|on|along))*',
  '(?:did|has|have) (?:it|that|this|they|he|she|my (?:answer|message|decision)|the (?:answer|message|decision)) (?:get|got|gone|go|been|reach|reached|arrive|arrived|receive|received|have)(?: (?:sent|there|it|that|out|through|delivered|my (?:answer|message|decision)|the (?:answer|message)|them|him|her))*(?: (?:yet|already))?',
  '(?:is|was) (?:it|that|this|my (?:answer|message|decision)) (?:sent|delivered|there|through|out)(?: yet| already)?', 'sent(?: it| that)?(?: yet| already)?',
  '(?:(?:nó|em|chief) )?(?:(?:đã|có) )?(?:gửi|báo|nhắn|chuyển|nói)(?: (?:nó|cho nó|đi|được|rồi))* (?:chưa|không)', '(?:(?:nó|bên đó) )?(?:(?:đã|có) )?(?:nhận|tới|đến)(?: (?:được|nơi|rồi))* (?:chưa|không)',
].join('|')})$`, 'u')
const AS_WRITTEN = new RegExp(`^(?:(?:ok|okay|so|and|yes|please|now|can you|could you|then|rồi|vậy|ừ) )*(?:${[
  '(?:(?:read|say|tell|give) )(?:(?:me|us) )?(?:(?:it|that|this|the question|its question|their question) )?(?:to me |for me )?(?:exactly |just )?(?:as (?:it (?:is|was) |they |it |he |she |\\p{L}+ )?(?:written|wrote it|wrote that)|word for word|in (?:its|their|the) (?:own|original|exact) (?:words|language)|(?:in )?the original(?: (?:words|question|text))?|(?:its|their|the) (?:own|exact|original) words|what (?:it|they|he|she) wrote(?: word for word| exactly)?)',
  'what (?:exactly )?(?:did|does|do) (?:it|they|he|she|\\p{L}+) (?:write|say|ask) (?:exactly|word for word)', 'what exactly did (?:it|they|he|she|\\p{L}+) write', "what (?:are|were|is|was) (?:its|their|the) (?:exact|own|original) words", 'word for word',
  '(?:đọc|nói)(?: (?:lại|cho|giúp|\\p{L}+)){0,3} (?:nguyên văn|bản gốc|câu gốc|đúng như \\p{L}+ viết|y như \\p{L}+ viết)', '(?:nguyên văn|bản gốc|câu gốc)(?: (?:là gì|thế nào|viết gì|ra sao))?',
].join('|')})(?: (?:please|now|again|đi|nhé|nha|giúp|với|xem|nào))*$`, 'u')
/** They ask for the question as its agent wrote it, and not as Chief says it. */
export const asksAsWritten = (text: string): boolean => AS_WRITTEN.test(plain(text))
const BOTH = /(?<=^| )(?:they (?:both|all)|(?:both|all)(?: (?:of them|agents))?|cả hai(?: (?:bên|đứa|nó))?|hai (?:bên|đứa|nó))(?= |$)/u
/** They ask whether their own last word arrived. [names]: how agents were named in it, as it was heard ("did sight get it"). */
export function asksSent(text: string, names: string[]): { of?: string } | undefined {
  // "Did both of them get that?" went to the model, and "both are at work on it" came of it, where neither had said a word (2027-01-01).
  const said = plain(text).replace(BOTH, (one) => (/^(?:cả|hai)/u.test(one) ? 'nó' : 'they')).replace(/^do (?=they )/u, 'did ')
  if (SENT.test(said)) return {}
  for (const name of names) {
    const its = ` ${plain(name)} `
    if (its.trim() && ['it', 'nó'].some((it) => SENT.test(` ${said} `.replace(its, ` ${it} `).replace(/ (?:the|to|cho) (it|nó) /, ' $1 ').trim()))) return { of: name }
  }
  return undefined
}
const WHAT_TOLD = new RegExp(`^(?:so |and |ok |okay )*(?:${[
  'what (?:exactly )?(?:(?:did|have) (?:you|i|we)|you) (?:just )?(?:tell|told|say|said|send|sent|ask|asked|pass|passed|write|written|wrote)(?: on)?(?: to)? (?:it|them|him|her)(?: (?:to do|just now|exactly|earlier|then|before))*',
  '(?:(?:em|chief|mình) )?(?:(?:đã|vừa|mới) )*(?:gửi|báo|nhắn|chuyển|nói|bảo|dặn)(?: (?:là|những))? gì (?:với|cho|tới|đến) nó(?: (?:rồi|vậy|thế|đấy|đó|nhỉ|hả))*',
  '(?:(?:em|chief|mình) )?(?:(?:đã|vừa|mới) )*(?:gửi|báo|nhắn|nói với|bảo|dặn)(?: cho)? nó (?:(?:làm|những|là) )?gì (?:rồi|vậy|thế|đấy|đó|nhỉ|hả)(?: (?:rồi|vậy|thế|đấy|đó|nhỉ|hả))*',
].join('|')})$`, 'u')
const WHAT_EACH = new RegExp(`^(?:so |and |ok |okay )*(?:${[
  'what (?:exactly )?(?:went|was (?:sent|told)|did (?:you|i|we) (?:just )?(?:tell|say|send|ask|pass))(?: (?:out|on))?(?: to)? (?:each(?: one)?(?: of them)?|both(?: of them)?|all of them|every one of them|them each|who)(?: (?:exactly|just now|then))*',
  'what (?:exactly )?did (?:each(?: one)?(?: of them)?|both(?: of them)?|they each|all of them) (?:get|receive|hear)(?: (?:exactly|from (?:you|me)))*',
  'who (?:got|was told|heard) what(?: exactly)?',
  '(?:(?:em|chief|mình) )?(?:(?:đã|vừa|mới) )*(?:gửi|báo|nhắn|chuyển|nói|bảo|dặn) (?:những )?gì (?:với|cho|tới|đến) (?:từng|mỗi|cả hai) (?:bên|đứa|nó|agent)(?: (?:rồi|vậy|thế|đấy|đó|nhỉ|hả))*',
  '(?:từng|mỗi|cả hai) (?:bên|đứa|nó|agent)(?: (?:đã|được))* nhận (?:được )?(?:những )?gì(?: (?:rồi|vậy|thế|đấy|đó|nhỉ|hả))*',
].join('|')})$`, 'u')
/** They ask what each of those got that they had something told to: who got nothing is named in the answer. */
export const asksWhatEach = (text: string): boolean => WHAT_EACH.test(plain(text))
const TO_HEAR = /^(?:(?:ok|okay|so|and|yes|please|can you|could you) )*(?:(?:read|tell|give) (?:me|us)(?: out)? (?:\p{L}+ ){1,4}(?:question|questions)|read (?:out )?(?:\p{L}+ ){1,4}(?:question|questions)(?: (?:to|for) me)?|what (?:does|do|is|are) (?:\p{L}+ ){1,3}(?:need|want|ask|asking|waiting for)(?: (?:from|of|for) me| me)?)(?: (?:please|again|now))*$|^(?:đọc|nói)(?: (?:cho|giúp) \p{L}+)? câu hỏi (?:của )?(?:\p{L}+ ?){1,3}$|^(?:\p{L}+ ){1,3}(?:đang )?(?:hỏi|cần)(?: \p{L}+)? gì(?: (?:vậy|thế|đấy|đó|nhỉ|hả))*$/u
/** They ask for the question of an agent itself: it is read to them, and what Chief would do is said once they ask that. */
export const asksToHear = (text: string): boolean => TO_HEAR.test(plain(text))
/** "What was my last message to Shop?": the one before the last was told for it (2027-01-01). */
const WHAT_LAST = new RegExp(`^(?:so |and |ok |okay )*(?:${[
  'what (?:exactly )?(?:was|is|s) (?:my|your|our|the) (?:very )?(?:last|latest|most recent) (?:message|order|request|instruction|note|word|words|thing)(?: (?:that )?(?:i|you|we)(?: have| had)? (?:sent|gave|given|told|asked|said|wrote|written|passed))?(?: on)?(?: to| for)? it(?: (?:exactly|again))*',
  'what (?:exactly )?did (?:i|you|we) last (?:tell|ask|send|say|write|pass)(?: on)?(?: to)? it(?: (?:exactly|again|to do))*',
  '(?:tin nhắn|lời nhắn|tin|lời|lệnh)(?: (?:cuối|cuối cùng|gần nhất|mới nhất|sau cùng))+(?: (?:của )?\\p{L}+)?(?: (?:gửi|nhắn|đưa|bảo|dặn))?(?: (?:cho|với|tới|đến))? nó là gì(?: (?:vậy|thế|đấy|đó|nhỉ|hả))*',
].join('|')})$`, 'u')
/** They ask what an agent was told, or was asked by them, or the last of it. [names] as for `asksSent`. */
export function asksTold(text: string, names: string[]): { of?: string; isHalfHeard?: true; isLast?: true } | undefined {
  const said = plain(text)
  for (const name of names) if (plain(name) && ['it', 'nó'].some((it) => WHAT_LAST.test(` ${said} `.replace(` ${plain(name)} `, ` ${it} `).trim()))) return { of: name, isLast: true }
  if (WHAT_TOLD.test(said)) return {}
  for (const name of names) {
    const its = ` ${plain(name)} `
    if (its.trim() && WHAT_TOLD.test(` ${said} `.replace(its, ' it ').trim())) return { of: name }
    if (its.trim() && WHAT_TOLD.test(` ${said} `.replace(its, ' nó ').trim())) return { of: name }
  }
  // "What did you just chào share", "Rõp nhận được lời nhắn gì": the name was heard wrong, and it is of what went last. With a name that is one, of that.
  if (!EN_JUST.test(said) && !VI_GOT.test(said)) return undefined
  const of = names.find((name) => plain(name) !== '' && ` ${said} `.includes(` ${plain(name)} `))
  return { ...(of !== undefined && { of }), isHalfHeard: true }
}
/** What was just sent, with a verb or a name that nobody may know. What Chief did beside sending is none of it. */
export const EN_JUST = /^(?:so |and |ok |okay )*what (?:exactly )?did you just (?!(?:say|hear|do|mean|call|read|look|see|find|learn|think|decide|pick|choose|change|play|set|show|open|get|want|ask me|tell me|told me)(?: |$))\p{L}+(?: \p{L}+){1,3}$/u
const VI_GOT = /^(?:\p{L}+ ){1,3}(?:(?:đã|vừa|mới) )*nhận (?:được )?(?:lời nhắn|tin nhắn|lời|tin) (?:gì|nào)(?: (?:rồi|chưa|vậy|thế|đấy|đó|nhỉ|hả))*$|^(?:(?:chief|mình) )?(?:(?:vừa|mới) )+(?:nhắn|gửi|báo|chuyển|bảo|dặn) (?:gì cho \p{L}+(?: \p{L}+)?|(?:cho )?\p{L}+ (?:những )?gì)(?: (?:rồi|vậy|thế|đấy|đó|nhỉ|hả))*$/u
const STATUS = [
  /(?:^| )(?:update|status|progress|news|latest|report|summary|overview|rundown) (?:on|of|about|for|with|from) \p{L}/u, /^(?:so |and )?how(?: s| is| are) (?!you)\p{L}.*$/u, /^(?:so |and )?where (?:are|do) we (?:at |stand |be )?(?:with|on) /u,
  /(?:^| )what(?: s| is) (?:new|the latest|happening|going on|the status|the state) (?:with|on|in|of) \p{L}/u, /^how far (?:is|are|along|did) /u, /\p{L} (?:tới|đến) đâu(?: rồi)?$/u, /\p{L} (?:sao|thế nào|ra sao) rồi$/u, /(?:^| )(?:tình hình|tiến độ|cập nhật)(?: về)? \p{L}/u, /\p{L} có gì mới(?: không)?$/u,
]
/** They ask how one piece of work stands, as its owner: what is new, what comes next, what is stuck. */
const THEIR_WISH = /(?:^| )(?:(?:i|we) (?:(?:also|just|really) )?(?:want|need)|(?:i|we) (?:d|would) (?:also )?like|(?:i|we) could use|(?:can|could|may) (?:i|we)(?: (?:please|also|just))* (?:have|get)|(?:can|could|would|will) you(?: (?:please|also|just))* (?:(?:get|send|bring|give) (?:me|us)|ask for)|(?:get|give|send|bring) (?:me|us)|cần|muốn|xin|lấy|cho (?:anh|chị|em|tôi|mình|tao))(?= |$)/u, ASKS_NICELY = /(?:^| )(?:(?:can|could|may) (?:i|we)|(?:can|could|would|will) you)(?= )|(?:^| )(?:được không|nhé|nha)$/u
/** A question that wants something done: "can you have it paint the fence?" */
export const asksNicely = (text: string): boolean => ASKS_NICELY.test(plain(text))
/** What is only told or read to them, how it stands, what is new, what one wrote; and what is to go away from one. */
const NOT_A_THING = /(?:^| )(?:latest|news|new|anything|something|nothing|word|updates?|status|progress|know|hear|see|read|show|tell|gì|tin|cập nhật|tình hình|tiến độ|biết|nghe|xem|đọc|kể|removed?|gone|hide|hidden|keep|deleted?|dropped|bỏ|gỡ|xoá|xóa|giấu)(?= |$)/u
/** They want to have a thing from one of [names], or from all of them: "I want a summary from Harbor", "cho anh một câu từ mỗi đứa". Of "tell Shop to get the logo from Harbor" it is Shop's. */
export function wantsFrom(words: string, names: string[]): boolean {
  const said = plain(words), all = names.map(plain).filter(Boolean)
  const from = new RegExp(`(?:^| )(?:from|từ) (?:the |con |bên )?(?:${[...all, 'everyone', 'everybody', '(?:each|every one|all|both) of them', 'them all', '(?:all|each of) (?:the|my) agents', 'mọi người', 'tất cả', '(?:mỗi|từng|mấy|cả mấy) (?:đứa|agent|bên)', 'cả nhóm'].join('|')})(?= |$)`, 'u').exec(said)
  if (from === null || (isQuestion(words) && !ASKS_NICELY.test(said))) return false
  return (THEIR_WISH.test(said.slice(0, from.index)) || /^(?:an?|one|two|three) .* please$/u.test(said)) && !NOT_A_THING.test(said) && !all.some((name) => ` ${said.slice(0, from.index)} `.includes(` ${name} `))
}
export const asksStatus = (text: string): boolean => !asksPicture(text) && STATUS.some((one) => one.test(plain(text)))
const AT_IT = new RegExp([
  '(?:^| )(?:done|finished|ready|busy|working|idle|free|through|started|at it)(?: (?:yet|now|already|again|today))*$', '(?:^| )(?:stuck|blocked|finish|finishing|still (?:at|on|busy|working|going|running))(?= |$)',
  '(?:^| )what(?: s| is| are) (?:\\p{L}+ ){1,3}(?:doing|at|up to|working on)(?: (?:now|right now|today))?$', '(?:^| )(?:xong|kẹt|đang làm|đang bận|đang chạy)(?= |$)',
].join('|'), 'u')
/** They ask how one stands, or whether it is at it, done or stuck: "is Otter done yet". What it did, or has, is none of that. */
export const asksHowOneIs = (text: string): boolean => asksStatus(text) || (isQuestion(text) && !asksFact(text) && AT_IT.test(plain(text)))
const MORE = whole([
  '(?:(?:can|could) you )?(?:tell|give|say)(?: me)?(?: a (?:bit|little))? more(?: (?:about|on|of) (?:it|that|this))?', '(?:(?:some|a (?:bit|little)|any) )?more(?: (?:details?|info|information|about (?:it|that|this)|on (?:it|that|this)))?', 'more please', '(?:the )?details', '(?:go|carry) on', 'go into (?:more )?detail', 'what else(?: is there)?', '(?:and )?anything else', 'and(?: then)?', 'continue',
  '(?:nói|kể|cho|cho biết)(?: rõ| kỹ)? thêm(?: (?:về (?:nó|cái đó|việc đó)|chút|một chút))?', '(?:nói )?(?:chi tiết|rõ|kỹ) hơn(?: (?:chút|một chút))?', 'thêm', 'chi tiết', '(?:còn )?gì nữa(?: không)?', 'còn gì(?: nữa)?(?: không)?', 'tiếp', 'rồi sao(?: nữa)?',
].join('|'))
/** They want more of what was just said. */
export const asksMore = (text: string): boolean => MORE.test(meant(text).join(' ')) || MORE.test(plain(text))
const LONG = /\b(?:in (?:more |full )?detail|explain|walk me through|tell me everything|the whole (?:story|thing)|read (?:me |it |them |the )?(?:all|out|whole)|every (?:single )?one|list (?:them|all)|long version|elaborate)\b|(?:chi tiết|giải thích|kỹ hơn|rõ hơn|kể hết|đọc hết|tất cả|từng cái)/iu
/** What is said so only of the day or the hour: "what time is it", "is it raining". */
const OF_THE_DAY = has('time|day|date|weather|rain|raining|snow|snowing|cold|hot|sunny|windy|mấy giờ|thời tiết|trời|mưa|nắng')
/** "And who are they", as a transcriber may write it with no mark. */
const JOINED = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays'])}`, 'u')
/** "Did Site get it", whoever that is. */
const GOT_IT = /^((?:did|has|have|was|were|is) )(?:the )?\p{L}+(?: \p{L}+)?(?= (?:get|got|gotten|receive|received|hear|heard|told|have)(?= |$))/u
const OF_IT = has('it|that|this|they|them|those|these|nó|cái này|cái đó|việc này|việc đó')
/** They ask about [d], which is before them, and propose nothing: "what does it cost?". What Chief tells them then leaves it before them, and a yes
 *  after that is to it. After "I'm eating" it is not. */
export function asksOfIt(words: string, d: Pick<Decision, 'question' | 'spoken' | 'options' | 'topic' | 'facts'>): boolean {
  // Of several sentences the one that asks: "The poster is ready. Print it?"
  const asked = /[^.!?…]+\?\s*$/u.exec(words)?.[0] ?? words, said = plain(asked).replace(JOINED, ''), all = said.split(' ')
  if (asksElse(words) || asksPicture(words)) return false
  if (asksMore(words) || asksWhy(words) || asksWhatFor(words) || asksOptions(words)) return !proposes(said) || asksMore(words)
  if (!isQuestion(words) && !isQuestion(said)) return false
  if (proposes(said) || OF_THE_DAY.test(said) || asksSent(words, []) || asksSent(said.replace(GOT_IT, '$1it'), []) || asksDecided(words)) return false
  // "Why now?", "how much?", "xong chưa?": what names nothing at all is about what lies before them, and not about Chief or people.
  const its = `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''} ${d.facts.join(' ')}`
  return OF_IT.test(said) || shares(asked, its) || (content(said.replace(/(?:^| )(?:xong|chưa|rồi)(?= |$)/gu, ' ')).length === 0 && all.length <= 4 && !/(?:^| )(?:you|we|i|everyone|everybody|anyone|anybody|there|chief|em|con|mẹ|bố|đi)(?= |$)/u.test(said))
}
const OF_A_DAY = /(?<![\p{L}\p{N}])(?:now|today|tonight|tomorrow|morning|evening|night|hôm nay|tối nay|ngày mai)(?![\p{L}\p{N}])/giu
const OF_WHAT = /(?:^| )(?:is|are|was|were|does|do|did|has|have|will|can) (?:there (?=(?:a|an|any|some|no) ))?(?:(?:the|my|our|your|a|an|any|some|no) )?(\p{L}+)(?: (\p{L}+))?/u
/** "Which shops are open?" */
const OF_WHICH = /(?:^| )(?:which|what) (?!(?:is|are|was|were|does|do|did|has|have|will|can|s) )(\p{L}+)(?: (\p{L}+))?/u
/** What an agent makes, under any name, or nothing named at all: "Is the app ready?", "Is everything tested?" */
const OF_WORK = /^(?:apps?|sites?|website|pages?|tests?|builds?|versions?|release|code|everything|everyone|anything|anyone|all|there|we|i|you)$/u
/** How any thing may be, by what it begins with (content): a pharmacy is open or closed as a beta is. */
const HOW_IT_IS = /^(?:open|close?|ready|done|pass|free|finis|late|live|start|stop)$/u
/** What they asked shares no more with [d] than a word that anything has, and neither has the answer: "Is the shop open?" "It is open until nine."
 *  "Yes." had opened the beta. "Is the page ready?" "All 31 checks pass." is of it. */
export function sharesByChance(words: string, answer: string, d: Parameters<typeof asksOfIt>[1], agent: string): boolean {
  if (OF_IT.test(plain(words)) || asksMore(words) || asksWhy(words) || asksWhatFor(words) || asksOptions(words)) return false
  const its = `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''} ${d.facts.join(' ')}`, known = new Set(content(its.replace(OF_A_DAY, ' ')))
  if (!shares(words, its)) return false
  const both = new Set(content(`${words} ${answer}`.replace(OF_A_DAY, ' ')).filter((word) => known.has(word))), [, of, next = ''] = OF_WHICH.exec(plain(words)) ?? OF_WHAT.exec(plain(words)) ?? []
  return both.size === 0 || ((both.size === 1 || [...both].every((word) => HOW_IT_IS.test(word))) && of !== undefined && !OF_WORK.test(of) && !OF_WORK.test(next) && !shares(of, `${its} ${agent}`))
}
/** They only ask something, of the day or of another matter, and nothing of [d]: "What if we skip it?" and "That is too expensive." may be of it. Nor
 *  do they chat with Chief of itself: a "No." behind "Did you watch the game?" goes on with that. */
export const asksElsewhere = (words: string, d: Parameters<typeof asksOfIt>[1]): boolean => isQuestion(words) && !proposes(plain(words)) && !/^(?:did|do|have|would) you /u.test(plain(words)) && (OF_THE_DAY.test(plain(words)) || !maybeOfIt(words, d))
const SINCE_WHEN = /^(?:since|happe)$/u
/** They did not hear it well, or do not know yet. */
const STAYS = /^(?:(?:hm+|well|oh|um+|uh|ờ|à) )*(?:sorry|pardon|(?:i )?(?:don t know|m not sure|am not sure)|not sure|không biết|chưa biết)(?: (?:yet|really|though|nữa))?$/u
/** They have stayed with [d]: they ask of it, answer, think aloud, or say what has no word of its own ("What would you do?", "And since when?"). A joke, the weather
 *  and how Chief is are something else, as is whatever only may be of it: nothing comes by itself behind that. */
export const staysWith = (words: string, d: Parameters<typeof asksOfIt>[1]): boolean => {
  const said = plain(words), isBare = content(words).every((word) => SINCE_WHEN.test(word)) && !/(?:^| )(?:you|chief|em)(?= |$)/u.test(said)
  if (OF_THE_DAY.test(said)) return false
  return isYesOrNo(words) || isHum(words) || thinksAloud(words) || STAYS.test(said) || asksAgain(words) || asksMore(words) || asksView(words) || isBare || (isQuestion(words) ? maybeOfIt(words, d) : shares(words, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`))
}
/** They speak of [d], or of what may be it: "can we take them back?" */
export const maybeOfIt = (words: string, d: Parameters<typeof asksOfIt>[1]): boolean => asksOfIt(words, d) || OF_IT.test(plain(words)) || shares(words, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`)
const PUTS_FORWARD = /^(?:how about|what about|what if|why (?:not|don t|can t|shouldn t)|sao không)(?= |$)/u
const VERB = '(?:is|are|am|was|were|do|does|did|has|have|had|will|would|can|could|should|s|re)', NOBODY_ELSE = '(?!(?:you|it|he|she|they|we|i|the|this|that|these|those) )', WHICH = '(?:what|which|whose)'
const ASKS_WHAT = new RegExp(`^(?:${[
  'how (?:many|much) \\p{L}+', `how (?:come|${VERB})`, `how ${NOBODY_ELSE}\\p{L}+ ${VERB}`, `(?:what|when|where|why|who|whom|which|whose) ${VERB}`, `${WHICH} ${NOBODY_ELSE}\\p{L}+ (?:\\p{L}+ )?${VERB}`, '(?:whats|hows|wheres|whos|whens)', 'who (?!knows|cares)\\p{L}+',
  'what (?:happened|changed|broke|failed|waits|went|comes|goes|remains)', '(?:tại sao|vì sao|bao nhiêu|khi nào|bao giờ)(?!.* thì )',
].join('|')})(?= |$)`, 'u')
/** "Do the blue one" and "have them wait" are wishes. */
const ASKS_WHETHER = new RegExp(`^(?:(?:do|have) (?:you|we|they|i|people|any\\p{L}*)|(?:is|are|was|were|does|did|has|had|will) (?:(?:the|it|that|this|these|those|there|any\\p{L}*|some\\p{L}*|every\\p{L}*|all|both|my|our|your|his|her|their|he|she|they|we|you|i)|\\p{L}+ (?:\\p{L}+ )?(?:done|ready|finished|open|closed|up|down|back|live|busy|stuck|tested|working|running|over|in|out|on|off)))(?= |$)`, 'u')
const ASKS_NONE = /^(?:did (?:that|it|this)(?: (?:already|yesterday|before|myself))*|are you (?:kidding|serious|joking|crazy)(?: .*)?)$/u
/** A long sentence that ends in "đâu" may be an answer. */
const SHORT_ASKS = 8
/** A question by the order of its words, whatever stands at its end: "when is it ready". "When it's ready", "what Mia says" and "is fine" are answers. */
export function asksStraight(words: string): boolean {
  const said = plain(words)
  if (PUTS_FORWARD.test(said) || ASKS_NONE.test(said)) return false
  return ASKS_WHAT.test(said) || ASKS_WHETHER.test(said) || (isQuestion(words) && said.split(' ').length <= SHORT_ASKS && ENDS_ASKING.test(` ${said}`))
    || (MARK.test(words) && (/^(?:how|what|when|where|why|who|which|whose)$/u.test(said) || /(?:^| )(?:mấy|bao nhiêu|gì|nào|sao|đâu|ai|chưa)(?= |$)/u.test(said)))
}
/** All of it is a question of how something is: "when does the ferry leave?". "How about Friday?" and "can we open it tomorrow?" put something forward, and "is it too
 *  early?" doubts. */
export const asksAFact = (words: string): boolean => asksStraight(words) && (ASKS_WHAT.test(plain(words)) || !proposes(plain(words)))
/** The question behind a yes, that wants an answer before it: "is it tested?" of "yes, but is it tested?". "Yes, and can you change the title?" is more of what
 *  they want, "yes, how about Friday?" another way to have it, and "yes, but when the tests pass" says when. */
export function askedBehindYes(words: string): string | undefined {
  const [, first = '', then = ''] = /^\s*(.+?)(?:\s*[.,;!…–-]+\s*|\s+(?=(?:but|nhưng)\s))(?:(?:but|and|so|though|nhưng|mà|và)\s+)?(\S[^]*)$/iu.exec(words) ?? []
  // "Yes, print it. How many pages are there?" is their yes, and something else.
  return isYes(first) && asksStraight(then.split(/(?<=[.;!?…])\s+/u)[0]!) ? then : undefined
}
const THERE = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'yes', 'no'])}(?:i (?:can |do |did |still )*(?:hear|heard) (?:you|that|it|chief)(?: (?:fine|now|well|clearly|loud and clear|the first time|already|too))*|(?:i m|i am) (?:still |right |all )*(?:listening|here|there|ears|with you)(?: now)?|(?:(?:anh|chị|tôi|mình|em) )?(?:vẫn |đang )*nghe(?: (?:rồi|đây|nè|thấy|được|rõ|mà))+)$`, 'u')
/** "Yes, I can hear you.": that is to Chief, and no yes to what it had asked. */
export const saysThere = (words: string): boolean => THERE.test(plain(words))
/** They asked for more than the sentence or two that an answer is. */
export const wantsMore = (text: string): boolean => asksMore(text) || LONG.test(text.normalize('NFC'))
/** What only those who build it say. */
const BUILDERS = /\b(?:specs?|unit tests?|e2e|test suites?|branch(?:es)?|commits?|committed|merged?|merging|rebas(?:ed?|ing)|refactor(?:s|ed|ing)?|pull requests?|PRs?|repos?|repositor(?:y|ies)|CI|lint(?:er|ing)?|endpoints?|payloads?|schemas?|stack traces?|push(?:ed|ing)|TypeScript|APIs?|SDK|JSON|HTTP|regex|codebase)\b/g
/** "Merged" and "merging" are "merge" in another form. */
const formOf = (word: string): string => word.replace(/(?:ing|ed|es|e|s)$/u, '').replace(/(.)\1$/u, '$1')
/** The words of [text] that only those who build it say, but for those the person says themselves, in whatever form. */
export const buildersWords = (text: string, heard: string): string[] => { const theirs = new Set(plain(heard).split(' ').map(formOf)); return [...new Set(text.match(BUILDERS) ?? [])].filter((word) => !plain(word).split(' ').some((one) => theirs.has(formOf(one)))) }

/** "Tell me about the shop", with or without "can you" before it. */
const TELLS_ME = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays'])}(?:(?:can|could|will|would) you (?:(?:please|just|quickly|also) )*)?(?:(?:tell|give|show|read|explain)(?: (?:it|that|this))?(?: to)? (?:me|us)|explain|describe|summari[sz]e|compare|(?:kể|giải thích|tóm tắt|nói)(?: cho)? (?:tôi|anh|em|chị|mình) (?:nghe|biết|hiểu)|(?:em )?cho (?:tôi|anh|em|chị|mình) (?:biết|nghe|(?:xem|coi)(?= .)))(?= |$)`, 'u')
/** Something is to be done for it: now, or as soon as something else has happened. */
const WANTS_DONE = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays'])}(?:can|could|will|would) you(?= |$)|(?:^| )(?:được|giúp)(?: (?:không|hông))?$`, 'u')
const ONCE = /(?:^| )(?:(?:tell|let) (?:me|us) (?:know )?(?:when|once|if|whenever|as soon as)|(?:remind|wake|call|warn) (?:me|us)|(?:báo|nhắc|gọi) (?:tôi|anh|em|chị|mình)|khi nào \p{L}.* thì)(?= |$)/u
const wantsTold = (text: string): boolean => TELLS_ME.test(plain(text)) || (!WANTS_DONE.test(plain(text)) && (isQuestion(text) || asksStatus(text) || asksPicture(text) || wantsMore(text) || asksBackground(text)))
/** It stands beside a question, and wants nothing itself: "good morning", "by the way", "quick question", "I mean the shop". */
const BESIDE = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'thinks', 'yes', 'no'], 'sorry|thanks|thank you|really|hello|good (?:morning|afternoon|evening)|by the way|chào|xin chào|cảm ơn')}(?:(?:(?:i (?:have|ve got|got)|just|one|another) )*(?:a )?(?:(?:quick|small|short|last|other) )*question|i mean (?:the|that|this|my|your) \\p{L}+|(?:em|anh|chị|bạn)(?: ơi)?)? *$`, 'u')
/** A thing or two, of a list of them: "the shop, the docs and the blog". With a question before them it is what they take: "the first one". */
const A_THING = /^(?:the|my|your|our|a|an|cái)(?= )/u
/** "If I plug it in now, how long does it take?" */
const LEADS_IN = new RegExp(`^${led(['sounds', 'joins', 'okays'])}(?:if|when|once|after|before|since|because|as|now that|with|without|for|in|on|at|of|about|nếu|khi|sau|trước|với|về|ở|trong)(?= )`, 'u')
/** Each part of it asks, or stands beside what does. Behind "how many pages are there?" came "Yes, print it.", and whoever answers a question has no tool for
 *  that: it was lost without a word (2026-12-30). What code is not sure of here takes the longer way, where nothing is lost. */
const asksThroughout = (text: string, isAsked: boolean): boolean => text.split(/(?<=[.;!?…])\s+/u).filter((one) => plain(one) !== '').every((sentence) => {
  const all = parted(sentence)
  // Behind a question the mark at its end is that question's: "is it tested, yes print it?"
  const asks = (one: string, at: number): boolean => wantsTold(at > 0 && wantsTold(all[0]!) ? one.replace(/^(?:and|or|but|so|then|và|hay|hoặc)\s+|[?\s]+$/giu, '') : one)
  return all.every((one, at) => asks(one, at) || (BESIDE.test(`${plain(one)} `) && !(isAsked && (isYes(one) || isNo(one) || shortOf(one) === 'nothing'))) || (!isAsked && at > 0 && A_THING.test(plain(one)))
    || (at < all.length - 1 && LEADS_IN.test(plain(one)) && wantsTold(all.at(-1)!)))
})
/** And where a transcriber sets no mark at all: "how many pages are there yes print it", "mấy trang vậy ừ in đi". "What did you tell Docs" is no order. */
const RUNS_ON = /^\S+(?: \S+)+? (?:(?:yes|yeah|yep|ừ|được rồi|thôi|vậy thì) \S|(?:no|okay|ok) (?:wait|don t|do it|do that|go|keep|leave|print|send|đừng|làm|để)|then (?:tell|print|do|send|make|start|stop|open|go)(?= |$)|(?<!(?:you|i|we|they|he|she|to|did|who|could|can|would|should) )(?:tell|remind) \S|(?<!(?:ai|em|anh|chị|đã|chưa|có|nên|cần|phải|vừa|mới|được|nó) )(?:bảo|nhắn|kêu|nhờ|nhắc|đừng|khoan) \S|(?!(?:ai|nào|giờ|mình|anh|em|nó|phải|cần|sẽ|đang|sắp|chưa|đã|về|ra|rồi|nghe) )\S+ (?:đi|luôn)$|(?:để sau|để mai|chốt|duyệt)$)/u
const MARKED = /[.,;:!?…]\s*\S/u
/** What they want done behind a question, where nothing stands between the two: "print it" of "how many pages are there print it". */
const behindIt = (text: string): string | undefined => (MARKED.test(text) ? undefined : doneBehind(plain(text), wantsTold))
/** The same, where it may go to an agent. "Anh không gửi cho shop" is no question with an order behind it: "không" is the verb's no there. */
const orderBehind = (text: string): string => { const its = behindIt(text); return its === undefined || /(?:^| )(?:không|hông|chưa) $/u.test(plain(text).slice(0, -its.length)) ? '' : its }
/** They want to be told something, and nothing done: a question, or "tell me about the shop". [isAsked]: with a question before them, to which "what if we
 *  wait until Monday?" may be their answer. */
export function wantsAnswer(text: string, isAsked = false): boolean {
  const said = plain(text)
  if (ONCE.test(said) || (isAsked && proposes(said)) || (!MARKED.test(text) && RUNS_ON.test(said)) || behindIt(text) !== undefined) return false
  return wantsTold(text) && ((isAsked && askedBehindYes(text) !== undefined) || asksThroughout(text, isAsked))
}

const BACKGROUND = whole([
  '(?:sorry )?what (?:are you|is this|s this|is it|s it|was this) (?:talking about|on about|asking about|all about|about|for)', '(?:sorry )?what(?: s| is) this(?: again| now)?', 'what do you mean(?: by that| exactly)?', '(?:what s |what is |give me |tell me |i need )?(?:some |more |the |a bit of )?(?:context|background)(?: please)?',
  'who(?: s| is) (?:this|that|asking|it)(?: for| from| about)?', 'why (?:are you|do you|is it|are they|does it|is this) (?:asking|ask|asks|coming)(?: me| to me)?(?: this| that)?', 'why me',
  '(?:sorry )?i (?:(?:still|really|just) )*(?:don t|do not|didn t) (?:(?:really|quite) )?(?:understand|get it|get that|follow|remember)(?: (?:that|this|it|the question|you))?', 'i (?:don t|do not) know what (?:this|that|it|you)(?: \\p{L}+){0,4}', 'i m (?:lost|confused)', 'which (?:one|project|agent|thing|task) is (?:this|that|it)(?: about)?', 'remind me what (?:this|that|it) (?:is|was)(?: about)?',
  '(?:đang )?(?:nói|hỏi) (?:về )?(?:cái )?gì(?: vậy| thế| đấy| đó)?', '(?:cái |việc |chuyện )?(?:này|đó|đấy) là (?:cái |việc |chuyện )?(?:gì|sao)(?: vậy| thế)?', '(?:là|nghĩa là|ý là|tức là) (?:sao|gì)(?: vậy| thế)?', 'chuyện gì(?: vậy| thế| đấy)?', 'ai hỏi(?: vậy| thế)?', 'sao (?:lại )?hỏi(?: (?:tôi|mình|anh|em|chị))?(?: vậy)?', '(?:tôi |mình |anh |em |chị )?(?:không|chưa|chẳng) hiểu(?: gì| lắm| câu hỏi)?', '(?:cho )?(?:xin )?(?:thêm )?bối cảnh',
].join('|'))
const WHICH_ONE = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'stops'])}(?:(?:which|(?:which|what) (?:one|thing))(?: (?:is|was|s) (?:that|this|it))?(?: (?:again|now))*|(?:cái|vụ|việc|chuyện) nào(?: (?:vậy|thế|đó|đấy|ta|nhỉ|nữa))*)$`, 'u')
/** They ask which one is before them: the thing and whose it is, and no more. "What is it about?" asks for what is behind it. */
export const asksWhichOne = (text: string): boolean => WHICH_ONE.test(plain(text))
/** They do not know what they are being asked: who, what for, why them. Not "pardon?", which wants it again. */
export const asksBackground = (text: string): boolean => BACKGROUND.test(meant(text).join(' ')) || BACKGROUND.test(plain(text))
const WHAT_FOR = whole([
  'what(?: what)?(?: s| is| are|re) (?:\\p{L}+ ){1,7}(?<!(?:wait|look|ask|go|work|pay|hop|search|aim|call|head|prepar|plann|hold|stand|vot|car)ing )for', 'what(?: s| is) the (?:issue|problem|matter|story|question)(?: here| with (?:this|that|it))?', 'what do you mean by (?:\\p{L}+ ?){1,7}', '(?:what|why) (?:do|did|does|would) (?:you|we|they|it|i) (?:even )?need (?:\\p{L}+ ){1,6}for', 'what(?: s| is) (?:it|this|that|the point)',
  '(?:\\p{L}+ ){1,7}(?:để làm gì|dùng làm gì|là để làm gì)(?: vậy| thế| ta)?', '(?:để|dùng) làm gì(?: vậy| thế)?', '(?:có )?(?:vấn đề|chuyện) gì(?: ở đây)?(?: vậy| thế)?',
].join('|'))
const ONLY_LEADS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'stops'], 'sorry|well')}$`, 'u')
/** The same with a question before them, of a thing in it: "what's the test key for?", "what do you mean by the second one?". The names in it
 *  are misheard as often as not. */
export const asksWhatFor = (text: string): boolean => {
  const is = (one: string): boolean => asksBackground(one) || WHAT_FOR.test(meant(one).join(' ')) || WHAT_FOR.test(plain(one)), all = parted(text)
  // "I still don't get it, what is it for?" "Yes, please." has two parts as well, and asks nothing.
  return is(text) || (all.some(is) && all.every((one) => is(one) || ONLY_LEADS.test(`${plain(one)} `)))
}
const OPTIONS = /\bwhat (?:are|were) (?:my|the|our) (?:options|choices)\b|\bwhat can i (?:choose|pick|say|answer)\b|\b(?:which|what) (?:options|choices)\b|\b(?:read|list|give|tell) (?:me )?(?:the|my) (?:options|choices)\b|(?:lựa chọn|phương án) (?:nào|gì)|(?:những|các) (?:lựa chọn|phương án)/iu
/** "Read me both subject lines again.", "What does Shop let me pick from?", "Đọc cả ba đi.": all of them, by how many there are. "Use both", "Show both" and "Tell me all about it" are not that. */
const ALL_OF_THEM = new RegExp(`^(?:(?:please|can you|could you|would you|will you|chief|ok|okay|and|so|now|then|yes|sorry|just|let me|i want to|em|vậy|thế) )*(?:${[
  // "Read both pages." may be for an agent, "Read me both pages." is not.
  '(?:read|list|tell|say|repeat|hear)(?: (?:me|us|out|again|back|to me))* (?:both|(?:all )?(?:the )?(?:two|three|four))(?: (?:again|please|now|to me|for me|out loud))*', '(?:read|list|tell|repeat)(?: (?:out|again|back))* (?:me|us)(?: (?:out|again|back))* (?:both|(?:all )?(?:the )?(?:two|three|four))(?: (?!(?:to|and|of|then|that|who|agents?) )\\p{L}+){0,3}',
  '(?:read|list|give|tell|say|repeat|show|hear)(?: (?:me|us|out|again|back))* (?:both|(?:all )?(?:the )?(?:two|three|four)|all|each|every)(?: of)?(?: (?:the|my))? (?:options?|choices?|ways?)(?: \\p{L}+){0,3}', '(?:what are|what were) (?:both|(?:all )?the (?:two|three|four))(?: (?!and )\\p{L}+){0,3}', 'both (?:\\p{L}+ ){1,4}(?:please|again)',
  '(?:đọc|nói|kể|nhắc)(?: lại| cho (?:tôi|anh|chị|em|mình)(?: nghe)?| tôi| hết)* cả (?:hai|ba|bốn)(?: (?:đi|nhé|nha|nào|xem|lại|em|ạ|cho (?:tôi|anh|chị|em|mình)(?: nghe)?|cái|câu|cách|lựa chọn|phương án))*',
].join('|')})$|\\bwhat (?:does|do|can) .{1,40}\\b(?:let|allow|give) (?:me|us)(?: to)? (?:pick|choose)\\b|(?:^| )cho (?:\\p{L}+ )?chọn (?:(?:những|các) )?(?:gì|cái nào)(?= |$)`, 'u')
/** They ask what they can choose from: only then are the options read to them. */
export const asksOptions = (text: string): boolean => OPTIONS.test(text.normalize('NFC')) || ALL_OF_THEM.test(plain(text))
const DECIDED = /\bwhat (?:did|have) (?:i|we) (?:decide|decided|say|said|choose|chosen|chose|pick|picked|order|ordered|answer|answered|tell|told)\b|\bmy (?:last|latest) (?:decision|answer|order)s?\b|(?:tôi|mình|anh|em|chị)?\s*(?:đã )?(?:quyết|chọn|trả lời|dặn|bảo)(?: định)? (?:gì|cái gì|sao|thế nào)/iu
/** They ask what they decided or ordered themselves. */
export const asksDecided = (text: string): boolean => DECIDED.test(text.normalize('NFC'))
/** What they ask that of: "about the lock", of "what did I say about the lock?". */
export const decidedOf = (text: string): string => text.normalize('NFC').replace(DECIDED, ' ')
const STUCK = /\b(?:stuck|blocked|failing|failed|in trouble|having (?:trouble|problems))\b|(?:kẹt|bị chặn|bị lỗi|gặp vấn đề|mắc)/iu, WAITS = /\b(?:waits?|waiting)\b|(?:đang|còn) (?:chờ|đợi)/iu
/** What waits is a list, and who waits are agents: "What waits?" got "Site waits for your word.", and not what for (picking.ts). */
const WHO = /\b(?:who|anyone|anybody|everyone|(?:which|what|any) agents?)\b|(?:^|\s)(?:ai|agent nào|có ai|đứa nào|con nào)(?:\s|$)/iu
/** They ask which agents cannot go on. */
export const asksStuck = (text: string): boolean => isQuestion(text) && ((WAITS.test(text.normalize('NFC')) && WHO.test(text.normalize('NFC'))) || (STUCK.test(text.normalize('NFC')) && /\b(?:who|anyone|anybody|any|which|what|everyone)\b|(?:^|\s)(?:ai|agent nào|cái nào|có ai|đứa nào|con nào)(?:\s|$)/iu.test(text.normalize('NFC'))))
const FAILS = '(?:broken|stuck|failing|down|blocked|on fire|crashing|not working)', FAILS_VI = '(?:hỏng|lỗi|kẹt|trục trặc|sập|treo)'
const TROUBLE = whole(`${led(['sounds', 'joins', 'calls', 'okays'])}(?:${[
  `(?:is )?(?:there )?(?:anything|something) (?:still |currently )?${FAILS}`, `what(?: s| is) (?:still |currently )?${FAILS}`, 'what (?:isn t|is not|doesn t|does not) work(?:ing)?', '(?:is|does) (?:anything|something) not work(?:ing)?',
  'did (?:anything|something) (?:break|fail|crash|go wrong)', `(?:(?:có|còn) )?(?:gì|cái gì|cái nào|chỗ nào)(?: (?:đang|bị|còn))* ${FAILS_VI}`, '(?:(?:có|còn) )?(?:lỗi|trục trặc|sự cố) (?:gì|nào)',
].join('|')})(?: (?:right now|now|today|tonight|overnight|last night|yesterday|at the moment|anywhere|không|vậy|rồi|nhỉ|à))*`)
/** "Is anything broken?", of all their work. "Any problems?" may be with what was just spoken of. */
export const asksTrouble = (text: string): boolean => TROUBLE.test(plain(text))

/** "Did you see the match?": of what a person saw or did, which Chief never did. */
export const asksAPerson = (words: string): boolean => new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays'])}(?:did|have|were|had) you (?:(?:ever|also|even|already|guys) )*(?:see|seen|hear|heard|watch|watched|eat|eaten|sleep|slept|go|gone|been|get home|meet|met|bring|brought|buy|bought|drive|driven|have (?:lunch|dinner|breakfast))(?= |$)`, 'u').test(plain(words))
const STOPS = /(?:^| )(?:the|a|an|my|your|our|their|his|its|this one is|and|or|but|if|that s|because|so that|than|as|which|is|are|was|were|can you|could you|can i|can we|i|we|i want|i want to|i need|i need to|i would like|i d like|let s|tell|ask|what about|how about|what s|thằng|cái|con|cái vụ|cái con|vụ|mấy|những|các|và|nhưng|hoặc|nếu|thì là|vì|bởi vì|của|với|về|cho|bảo|nhắn|hỏi|nói với|hỏi thằng|bảo con|anh muốn|tôi muốn)$/u
/** A word that goes before another, after a thing: "the score on". By itself it may end a sentence: "what's going on", "who is it for". */
const HANGS = /(?:^| )(?:the|a|an|my|our|your|this|that|any|some) \p{L}+(?: \p{L}+)? (?:on|of|for|with|from|in|at|by|into|about)$/u
const GOES_TOGETHER = /(?:ing|^go|^gone|^carry|^come|^hold|^hang|^keep|^log|^sign|^turn|^switch|^bring|^send|^check|^look|^wait|^count|^drop|^plug|^move|^put|^leave|^stay|^get|^let)$/u
/** And what ends in a small word and is whole: "how far it is", "as they are", "what they want to", "đừng hỏi". */
const WHOLE = /\p{L} (?:it|that|this|they|he|she|we|you|there|i) (?:is|are|was|were|am)$|(?:^| )(?:(?:what|whatever|if|when|where|as|how|who) (?:\p{L}+ ){0,2}|(?:don t|do not|didn t|doesn t|not|never) )(?:want|need|have|like|used|able|going) to$|(?:^| )(?:(?:đừng|đi|thôi|ừ|dạ|không|chưa|để \p{L}+) (?:hỏi|cho|về|với|bảo|nhắn)|(?:của|sinh nhật|ảnh|hình|lớp|phòng|vợ) con|(?:khi|đi|trước|lúc|ra|sẽ|chưa|mới|anh|em|chị|họ) về|(?:\d+|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mấy) (?:cái|con|chiếc|tấm|cuốn))$/u
const TOLD = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes'])}(?:tell|ask|bảo|nhắn|nói với|hỏi|kêu|báo) (?:the )?@$`, 'u')
/** The head of a sentence and nothing more, also with the full stop that a recognizer puts there: "But." was answered with how a project
 *  stood (2026-12-29). "So?" is a question. */
const BEGUN = new RegExp(`^${led(['sounds'])}(?:but|and|so|because|cause|or|if|when|although|though|unless|while|plus|nhưng|nhưng mà|mà|và|vì|bởi vì|tại|tại vì|nếu|nếu mà|còn|với lại)$`, 'u')
export const isBegun = (words: string): boolean => BEGUN.test(plain(words)) && !words.includes('?')
/** What they say stops in the middle, as a pause cut it: "What is the state of", "tell Docs to". What comes next belongs to it.
 *  [names]: the agents they name, where nothing had asked whom: "Tell Docs." has no order in it yet. */
export function stopsShort(words: string, names: string[] = []): boolean {
  const said = plain(words), all = said.split(' ')
  if (isBegun(words)) return true
  if (names.some((name) => TOLD.test(said.replace(plain(name), '@')))) return true
  if (/[.?!…]\s*$/.test(words) || all.length < 2 || WHOLE.test(said)) return false
  // "Sure. Just": they are looking for the word, or were called away.
  if (breaksOff(words) !== undefined) return true
  if (/ to$/u.test(said)) return !/(?:^| )(?:up|used|listen|listening|talk|talking|go|going|come|have|got) to$/u.test(said) && !/^(?:who|what|where) .*(?:it|that|this|you|they) /u.test(said)
  if (STOPS.test(said)) return !/(?:^| )(?:so|think|hope|guess|where was|where am) i$/u.test(said) && !/^(?:yes|no|ok|okay) (?:it is|they are|i was|it was)$/u.test(said)
  return HANGS.test(said) && !all.slice(0, -1).some((word) => GOES_TOGETHER.test(word))
}
/** "I think that", "the one that", "so that": what they say of it is still to come. */
const LEADS_ON = /(?:^| )(?:(?:so|such|now|given|provided|except|think|thinks|thought|hope|hopes|believe|guess|suppose|mean|means|is|was|one|ones|all|everything|something|anything|nothing|sure|afraid|glad|sorry|aware|out)|(?:the|a|an|any|every|some|my|your|our|their|his|her|its) \p{L}+|(?:tell|tells|told|remind|reminds) (?:(?:the|my|our) )?\p{L}+) that$/u
const HALF_OPENS = /^(?:(?:and|but|so|or|well|okay|ok|yes|no) )*(?:if|when|whenever|while|before|after|because|unless|until|since|once|though|although|as|with|for|like|about|of)(?= )/u
/** A whole sentence that ends in "that" or "it", with its full stop: "My boss has to say that." */
export const endsInThat = (words: string): boolean => { const said = plain(words); return /[.!]\s*$/u.test(words) && !/(?:…|\.{2,})\s*$/u.test(words) && /^\S+ .*\S+ (?:that|this|it|them)$/u.test(said) && !LEADS_ON.test(said) && !HALF_OPENS.test(said) }
const COUNT = '(?:\\d+(?:[.:,]\\d+)*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|half|một|mốt|hai|ba|bốn|năm|lăm|sáu|bảy|tám|chín|mười|mươi|trăm|nghìn|ngàn)'
const COUNTED = new RegExp(`(?<![\\p{L}\\p{N}])(?:an?|the|some|${COUNT})(?![\\p{L}\\p{N}])`, 'iu')
/** The last number that they said is a time, and of a time more may come: "at three, no, four" … "thirty". */
const TIMED = new RegExp(`(?<![\\p{L}\\p{N}])(?:at|by|until|lúc|trước|tới)\\s${COUNT}(?:[\\s-]${COUNT})*(?![\\p{L}\\p{N}])(?![^]*(?<![\\p{L}\\p{N}])(?:an?|some|${COUNT})(?![\\p{L}\\p{N}]))`, 'iu')
/** What stands before the right number, set off from the rest: "wait two", "make that one" and "there are actually two" put nothing right, and go on. */
const RATHER = `(?:[,.;–—-]\\s*|\\s(?=no,? wait ))(?:(?:(?:oh|uh|um|no(?! one)|no,? wait|sorry|actually|hold on|(?:or )?rather|i mean|i meant|à|không|khoan|nhầm|ý là|đổi thành)[\\s,.]+|wait[,.]\\s*|make (?:it|that) (?!one))+)`
const PUT_RIGHT = new RegExp(`${RATHER}(?:(?:just|only|chỉ) )?${COUNT}(?:[\\s-]${COUNT})*(?:,? (?:please|instead|then|of them|nhé|thôi))*[.!]?\\s*$`, 'iu')
/** So long is what puts it right at the most: looked for in all that they said, a long one took seconds. */
const RATHER_LETTERS = 60
/** They put a number right, and that was all: "Tell Site to draft a slogan, no, wait, two." What is counted they have said before it. */
export function endsInCount(words: string): boolean {
  const said = words.normalize('NFC'), from = Math.max(0, said.length - RATHER_LETTERS), end = said.slice(from), at = /\.{2,}\s*$/u.test(end) ? -1 : end.search(PUT_RIGHT), before = said.slice(0, from + at)
  return at >= 0 && COUNTED.test(before) && !TIMED.test(before)
}
const TAIL = /(?:^| )(?:but (?:not|only|just|also)|just|only|maybe|so|well|also|like|u+h*m+|u+h+|but|and|or|if|when|because|cause|unless|with|the|a|an|my|our|i|we|let s|let me|can|could|nhưng mà|nhưng|mà|và|chỉ|để|tại vì|tại|vì|nếu|khi|với|hay|hoặc|cho|thì|là)$/u
/** The answer that they gave, where they broke off behind it: "sure" of "sure. Just", "open it" of "open it, but". [options]: what may be chosen. */
export function breaksOff(words: string, options: string[] = []): string | undefined {
  const all = plain(words)
  if (isYesOrNo(words) || isQuestion(words)) return undefined
  let said = all
  while (TAIL.test(said)) said = said.replace(TAIL, '').trim()
  return said !== all && said !== '' && (isYesOrNo(said) || optionOf(options, said) !== undefined) ? said : undefined
}
const LET_BE = /(?:^| )(?:(?:let s |let us |can we |we can |could we |just |i d |i would |please )*(?:skip|leave|park) (?:this|that|it|this one|that one)(?: (?:one|for now|for later|here|for today|then|be|there|open))*|not (?:this|that)(?: one)? (?:now|today|yet)|bỏ qua(?: (?:cái này|cái đó|đi|đã))*|để (?:đó|cái này lại)(?: (?:đã|đi))*)$/u
/** They want what is before them left as it is, whatever they say before that: "Hm, hard to say. Skip that one for now." */
export const letsItBe = (words: string): boolean => !isQuestion(words) && LET_BE.test(plain(words)) && !/^(?:please |chief )?(?:tell|ask|have|get|make|bảo|nhắn)(?= )/u.test(plain(words))
/** They want the last thing said again, in as many ways as they ask for it: "Come again? What was that?" */
const JUST_SO = /(?<![\p{L}])(?:exactly as (?:it|they|he|she) (?:said|wrote|put)|word for word|nguyên văn|từng chữ)(?![\p{L}])/iu
/** "What did Docs write, word for word?", "Could you repeat it word for word?": what its agent wrote, and not how Chief told it. */
export const asksJustSo = (words: string): boolean => JUST_SO.test(words) || /(?:^| )(?:exact words?|verbatim|nguyên câu)(?= |$)/u.test(plain(words))
export const asksAgain = (words: string): boolean => { const all = parted(words); return ONE_SOUND.test(words) || (all.length > 0 && all.every((one) => shortOf(one) === 'again' || AGAIN.test(plain(one))) && all.some((one) => shortOf(one) === 'again' || !/^(?:sorry|what|huh|excuse me)$/.test(plain(one)))) }
/** "Huh?" was a sound to code, and got nothing for good. */
const ONE_SOUND = /^\W*(?:(?:sorry|wait|oh)[\s,]+)?(?:huh|hm+|eh|what|sorry|pardon|hả|hở|hử|gì)\s*\?+\s*$/iu
// No sounds before it: "uh, huh?" would be every "uh-huh".
const AGAIN = new RegExp(`^${led(['joins', 'calls', 'okays', 'stops'], 'excuse me|oh|well')}(?:what (?:was|did) (?:said|that|it|the question|you (?:just )?(?:say|ask|said)|chief say)(?: (?:again|just now|to me|me|before))*|what(?: s| is) the question(?: again)?|(?:can|could) you (?:say|repeat) (?:it|that)(?: again)?(?: please)?|say (?:it |that )?(?:again|once more)|i (?:didn t|did not|couldn t) (?:hear|catch|get|understand)(?: (?:you|that|it|what you said))?|(?:one|once) more(?: time)?|sorry|what|huh|excuse me|(?:em )?(?:vừa )?nói (?:gì|cái gì)(?: (?:vậy|thế|đó))?|nghe không (?:rõ|kịp)|không nghe (?:rõ|kịp|thấy))$`, 'u')

const WHAT_WAS_ASKED = new RegExp(`^${led(['joins', 'calls', 'okays', 'stops'], 'excuse me|oh|well')}(?:what did you (?:just )?want(?: (?:to know|to ask|from me|me to (?:say|answer)))?|(?:tell|ask|told|to) (?:who|whom|which one)(?: (?:what|again|exactly))?|(?:who|which one|which|whom)(?: (?:was|is) (?:it|that|this)(?: (?:for|to|again|about))?)?|tell (?:them|it|him|her) what|(?:em |chief )?(?:vừa |mới )?(?:nãy )?(?:hỏi|nói|nhắn|bảo) (?:gì|cái gì|ai|cho ai|đứa nào|cái nào)(?: (?:vậy|thế|đó|cơ|nhỉ|ạ))*|(?:cái|đứa|ai|con) nào(?: (?:vậy|thế|đó|cơ|nhỉ|ạ))*|ai (?:vậy|thế|cơ))$`, 'u')
/** They ask what Chief has just asked them, or of whom that was: "Tell who?" It is for where Chief had offered something, and tells nothing anywhere else. */
export const asksWhatAsked = (words: string): boolean => asksAgain(words) || WHAT_WAS_ASKED.test(plain(words))
const IT_ALL = '(?:it|that|them|this|those|these|both|all|everything|the (?:whole|two|both|parts?|orders?|messages?))'
const READ_IT = new RegExp(`^(?:(?:wait|ok|okay|sorry|well|and|so|hold on|please|chief|khoan|đợi đã|ừ|à) )*(?:(?:(?:could|can|would|will) you )?(?:please )?(?:read|say|repeat|go over|run through) (?:back )?(?:(?:to )?me )?(?:back )?${IT_ALL}|(?:let me|can i|could i|i (?:want|need|d like) to) hear ${IT_ALL}|(?:em |chief )?đọc lại(?= (?:đi|đã|nhé|nha)$)|(?:em |chief )?đọc (?:lại )?(?:cho )?(?:anh |chị |em |mình |tôi )?(?:nghe )?(?:lại )?(?:cả|hết|toàn bộ|hai|nó|cái đó|lời đó|tin đó))(?= |$)(.*)$`, 'u')
const OF_READING = /^(?:both|all|of|it|that|them|the|two|whole|parts?|orders?|messages?|thing|things|together|again|back|to|me|once|more|please|before|until|so|i|we|can|decide|say|yes|answer|agree|choose|confirm|send|it|goes|go|you|in|full|first|aloud|out|loud|cho|anh|chị|em|mình|tôi|nghe|lại|đã|trước|khi|quyết|định|trả|lời|gửi|hai|cả|phần|cái|việc|nhé|nha|đi|với|một|lần|nữa|hết|rồi|để)$/u
/** "Could you read me both parts together before I decide?", to what was read back: no "wait", and nothing but that (2027-01-01). */
export const wantsItReadBack = (words: string): boolean => { if (/^(?:please )?(?:say|nói) (?:it|that|this|đi|nó)(?: please| nhé| ạ)?$/u.test(plain(words))) return false; const rest = READ_IT.exec(plain(words))?.[1]; return rest !== undefined && rest.split(' ').every((word) => word === '' || OF_READING.test(word)) }
/** The asking, and nothing that is asked: these, the name of who asks, and the words that every question has. */
const OF_ASKING = new Set(content('ask asks asked asking question want wants tell decide answer again agent thing exactly hỏi câu muốn biết ai thế vậy cơ nhỉ'))
const NAMES_ASKING = has('asks?|asked|asking|questions?|wants?|wanted|decide|hỏi|muốn'), WHAT_OR_WHO = has('what|who|whom|which|gì|ai|nào'), ASKS_MORE = has('why|how|when|where|sao|khi nào|bao giờ|lúc nào|thế nào')
/** "Who asked for that?": who wants it done, and the question says nothing of that. */
const WHO_WANTS_IT = /(?:^| )who (?:asked for|asks for|wanted|wants) (?:it|that|this|them|these|those)(?= |$)/u
/** "What did it ask?", "Who wants to know?", of whoever [name] is: of the question itself, and that is its answer. There is nothing of the matter in it that an agent could be asked. */
export function asksTheQuestion(words: string, name = ''): boolean {
  const said = plain(words), its = new Set(content(name))
  return NAMES_ASKING.test(said) && WHAT_OR_WHO.test(said) && !ASKS_MORE.test(said) && !WHO_WANTS_IT.test(said) && content(words).every((word) => OF_ASKING.has(word) || its.has(word))
}

const ADDS_TO = /^(?:(?:oh|ok|okay|yes|à|ừ) )*(?:and|also|plus|và|cả|thêm)(?= )| (?:too|as well|also|nữa)$/u
/** "And for the evening texts as well." Behind an order, it adds to that. */
export const addsToIt = (words: string): boolean => ADDS_TO.test(plain(words))

const WHAT_IT_WAS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays'])}(?:what (?:was|is|s) (?:it|that|the question|the thing)(?: (?:about|again|then|you (?:asked|wanted)))*|what did you (?:just )?(?:ask|want)(?: me)?(?: again)?|(?:câu hỏi|chuyện đó|việc đó|cái đó|hồi nãy|nãy) (?:là )?(?:hỏi )?gì(?: (?:vậy|thế|nhỉ|đó))*)$`, 'u')
/** "So, what was it?": the question that they had put off, and not what Chief said to that. */
export const asksWhatItWas = (words: string): boolean => WHAT_IT_WAS.test(plain(words))

/** Said to Chief alone, and answered with no model: the whole of what they said is one of these. */
export type Short = 'skip' | 'next' | 'needs' | 'later' | 'again' | 'nothing'
const SHORT: Record<Short, RegExp> = {
  next: whole('next|next one|next please|(?:and |so )?what(?: s| is) next|the next one|go on|keep going|continue|what else|anything else|tiếp|tiếp đi|tiếp theo|tiếp tục|cái tiếp|cái tiếp theo|cái khác|còn gì nữa|còn gì nữa không|gì nữa'),
  needs: whole('(?:so )?what needs me|what(?: s| is) (?:on )?(?:the|my) list|what do i have|what have you got(?: for me)?|how many (?:are )?(?:waiting|wait)(?: for me)?|(?:is there )?anything (?:the |my )?(?:team|agents) needs? (?:me for|from me)|đang có gì chờ|có mấy việc|what do you need(?: from me)?|what(?: s| is) waiting(?: for me)?|what(?: s| is) (?:there )?for me|(?:is there )?anything (?:for me|that needs me|need me|needs me|waiting for me|to decide)|(?:do you|does anyone|does anybody) need me|who needs me|what do i (?:need|have) to (?:decide|do)|what should i decide|any decisions|any decisions for me|what are the decisions|có gì cần (?:(?:tôi|mình|anh|em|chị) )?(?:quyết|quyết định|duyệt)(?: không)?|có gì cần không|cần (?:quyết|duyệt) gì(?: không)?|có việc gì cần (?:quyết|duyệt|làm)(?: không)?|ai cần (?:tôi|mình|anh|em|chị)|đang chờ gì'),
  later: whole('later|not now|maybe later|ask me later|remind me later|do it later|let s do it later|để sau|để sau đi|để sau nhé|lát nữa|lát nữa đi|chút nữa|khi khác|hỏi sau|hỏi lại sau'),
  skip: whole('skip|skip (?:it|this|that|this one|that one)|not this one|not that one|pass|bỏ qua|bỏ qua cái (?:này|đó)|cái này thôi khỏi'),
  again: whole('again|repeat|repeat that|repeat it|say that again|say it again|come again|what was that|what did you say|sorry what|pardon|gì cơ|hả|pardon me|(?:once more|one more time)(?: please)?|(?:please |can you |could you )*(?:repeat (?:that|it)|say (?:that|it)(?: please| for me)* (?:again|slowly|slower|once more|one more time))(?: (?:again|slowly|slower|please|for me|once more|one more time))*|(?:em |chief )?(?:nói|nhắc|lặp) lại(?: (?:đi|nào|xem|coi|nghe|giúp|cái|với|lần nữa|em|chief|cho|anh|chị|tôi|mình))*'),
  nothing: whole('never mind|nevermind|nothing|forget it|forget that|cancel|cancel that|thôi|thôi khỏi|không có gì|khỏi|bỏ đi'),
}
export function shortOf(text: string): Short | undefined {
  const said = plain(text)
  const bare = said.replace(/^(?:(?:chief|hey|hi|ok|okay|oke|um|uh|so|well|yeah)\s+)+/, '').replace(/(?:\s+(?:chief|please|thanks|thank you|then|now|nhé|nha|ạ|vậy))+$/, '')
  return (Object.keys(SHORT) as Short[]).find((kind) => SHORT[kind].test(said) || SHORT[kind].test(bare))
}

/** Nobody but they themselves can be meant with these: "nothing", "let's leave it there", "I'll read it first". */
const OF_US = [
  /^(?:no thanks|no thank you|nothing(?: (?:thanks|for now|else|more))*|that s (?:all|it)|(?:không|chưa) (?:cần|có gì)(?: (?:gì|đâu|nữa|hết))*|thôi(?: (?:khỏi|được rồi|nhé|nha))*)$/u,
  /^(?:let s|let us) (?:(?:leave|keep) (?:it|that|this|them|those|things|everything)(?: \S+){1,3}|(?:wait|hold off)(?: \S+)*)$/u,
  /^(?:thôi )?cứ để (?:vậy|thế|đó|yên|nguyên)(?: (?:vậy|thế|đi|đã|nha|nhé|nữa))*$/u,
  /^(?:i ll|i will|i m going to|i want to|we ll|let me) (?!(?:(?:talk|speak|chat) about|discuss|go over|go through) (?!.*(?:^| )(?:with|to)(?= )))(?!(?:have|get|need|like|want|tell|ask|hear|know)(?= ))\S+(?: \S+)*$/u,
  /^để (?:anh|em|chị|tôi|mình|tui) (?!bảo |nhờ |nhắn |nghe |(?:nói|bàn|kể)(?: chuyện)? về (?!.* với \S+ (?:đã|trước)$))\S+(?: \S+)*$/u,
  /^(?:chờ|đợi) .+ (?:rồi|mới) (?:hẵng |mới )?(?:quyết|tính|hay)(?: \S+)?$/u,
]
/** And these an agent may be told as well: "leave it off for now", "wait for the number". */
const AS_IT_IS = [...OF_US,
  /^(?:please |just )*(?:leave|keep) (?:it|that|this|them|those|things|everything)(?: (?:there|off|on|alone|here|at that|like that|as (?:it|they) (?:is|are)|for now|for today|then))+$/u,
  /^(?:thôi )?để (?:vậy|thế|đó|yên|nguyên)(?: (?:vậy|thế|đi|đã|nha|nhé|nữa))*$/u,
  /^(?:wait|hold off|chờ|đợi)(?: (?:for|until|till|with|on|có|đến|tới|cho) .+)?$/u,
]
const OF_SELF = /^(?:i ll|i will|i m going to|i want to|we ll|let me|để (?:anh|em|chị|tôi|mình|tui))(?= )/u
const ASKS_WHICH = /(?:^| )(?:which|what|who|whose|where|nào|ai|gì|đâu)(?= |$)/u
const OF_THEIRS = /^(?:i|we|anh|em|chị|tôi|mình|tụi mình) (?:haven t|have not|don t|do not|didn t|m not|am not|chưa|không|đang)(?= )/u
/** They want all left as it is, and nothing sent: "Nothing. Let's leave it there.", "No thanks. I'll read the draft before I decide." It was told to them as
 *  an order that did not go (2026-12-30). [isSure]: no agent can be meant with it. To Chief's own "Which one?" "let me see, Docs" is what they pick. */
export function leavesAsIs(words: string, isSure = false, question = ''): boolean {
  const all = words.split(/[.;!…]+\s*/u).map((one) => plain(one).replace(/^chief(?: ơi| à)? ?| chief(?: ơi| à)?$/gu, '')).filter(Boolean)
  if (ASKS_WHICH.test(plain(question)) && all.every((one) => OF_SELF.test(one))) return false
  return !isQuestion(words) && !words.includes('?') && all.some((one) => (isSure ? OF_US : AS_IT_IS).some((way) => way.test(one))) && all.every((one) => isNo(one) || OF_THEIRS.test(one) || AS_IT_IS.some((way) => way.test(one)))
}
