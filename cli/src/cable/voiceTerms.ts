/**
 * The words a note is likely to hold, for the recognizer that makes it out: what a person says is mostly the names of their
 * agents and the words of what waits, and it was told none of them, so that what it made of an answer went to an agent as one
 * (2026-12-29). They go with the sound to the speech service, and from there to the recognizer
 * (devices/harness-pro/docs/chief.md, "Heard right"), so nothing is among them that is not said aloud: no key, by the filter
 * that keeps keys out of what Chief remembers, no path, no address, no id.
 */
import { kept, shorten, tidy } from '../chief/brain/names.js'
import { redact } from '../chief/listen/redact.js'

/** The recognizer's makers advise 20 to 50 (developers.deepgram.com/docs/keyterm): with more it hears some where none was
 *  said. The service takes twice as many (backend/src/lib/voiceTerms.ts). */
export const VOICE_TERMS_MAX = 50
/** The recognizer takes 500 tokens of them in all, about three bytes each, and the service no list past that, by this very count
 *  (backend/src/lib/voiceTerms.ts). So many are still a header that any proxy lets by. */
const TOKENS_MAX = 500
const tokensOf = (term: string): number => term.split(' ').reduce((n, word) => n + Math.ceil(Buffer.byteLength(word) / 3), 0)
/** Of these at most so many are words that stand for many agents: the rest is for what waits, and for whole names. */
export const COMMON_MAX = 20
/** With an upload. JSON in base64url, as a name has letters no header takes. */
export const VOICE_TERMS_HEADER = 'x-harness-voice-terms'
/** So many words are one thing said; of a longer text each word that says what it is about. */
const PHRASE_WORDS = 5
const TERM_CHARS = 60
/** Said in every talk, and heard right without help: the recognizer's makers advise against them. An agent may be called "Yes" and most
 *  choices have one in it, and a yes that is heard where none was said sends. */
const EVERYDAY = new Set((
  'yes yeah yep yup no nope not ok okay sure fine right good great thanks thank please hello hi hey bye a an the and or but if so then now later soon today tonight tomorrow again once first last next one two three '
  + 'i me my we us our you your he she it its they them their this that these those here there all both none some any more most less much many each other same such own way thing things everything nothing something anything '
  + 'go going gone come do does doing done did dont is are was were be been being have has had can cant could will wont would should want need '
  + 'send stop start keep drop delete remove cancel close open wait hold leave let put take give get make show tell say ask try use run add move change skip pick choose set turn '
  + 'ship launch publish build fix test merge push deploy undo redo finish continue '
  + 'about after also because before from into just only over than under until up out off down of for to on in at by with very yet still while what when where which who whom why how too '
  + 'có không ừ ờ vâng dạ được rồi thôi chưa đừng để sau trước gửi đi xóa xoá bỏ giữ mở đóng dừng chờ đợi làm lại luôn ngay bây giờ hôm nay mai nữa nó cái này kia đó đây cho với tôi mình anh chị em bạn nhé nha ạ à đúng sai hãy thử sửa chạy xong hết '
  + 'tất cả một hai ba vẫn còn sẽ đang đã và hay hoặc thì là mà gì sao nào ai').split(' '))
const isEveryday = (word: string): boolean => EVERYDAY.has(word.toLowerCase().replace(/['’]/g, ''))
/** Letters no other language has: a word of Vietnamese is one to three syllables, each written apart. */
const VIETNAMESE = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i

/** [text] as it is said. None of one with a key in it, masked already or not: what is left of it says no more what it was. */
const said = kept((text) => redact(text).includes('[secret]') ? '' : tidy(text.replace(/\S+@\S+/g, ' ')))

/** What people put between the parts of a title: "gateUS // Night Shift // PM", "Harbor: draw the map". Each part is said alone. */
const BETWEEN = /\s*(?:\/{2,}|[|·•→»—–])\s*|\s+-\s+|:\s+/u
const PART_WORDS = 3
/** A capital inside, a digit, or no vowel: no recognizer knows it. All capitals are said by their letters, and it knows those. */
const isCoined = (word: string): boolean => /\p{Ll}\p{Lu}/u.test(word) || (/\d/.test(word) && /\p{L}/u.test(word)) || (/^[b-df-hj-np-tv-xz]{3,}$/i.test(word) && word !== word.toUpperCase())

/**
 * What people say for an agent instead of its name: the word that all of a project have in theirs, a part of the title, the tab. A term helps the phrase that it is:
 * "to boost one multi-word phrase, join the words", and each other term "is processed individually" (developers.deepgram.com/docs/keyterm, read on 2026-12-30). So
 * whoever said the project's name alone was helped by none of the ten names it stood in, and it was heard as a person's (2026-12-30). As the same page has it, a
 * name goes as it is to be written, once, with its capitals inside ("iPhone"), and no word goes that everybody says.
 *
 * [agents]: whom they wrote to last first. A word counts that two of them have in their names, or in the folders they work in, and one that no recognizer can know. [tabs]: with the
 * place among the agents of the first that is in it.
 */
export function commonTerms(agents: ReadonlyArray<{ name: string; folder?: string }>, tabs: ReadonlyArray<{ name: string; first: number }>): string[] {
  interface Found { term: string; isPart: boolean; isSure: boolean; first: number; of: Set<number> }
  const found = new Map<string, Found>()
  const add = (term: string, first: number, more: { isPart?: boolean; isSure?: boolean; of?: number } = {}): void => {
    if (term.length < 2 || !/\p{L}/u.test(term)) return
    const key = term.toLowerCase(), its = found.get(key) ?? { term, isPart: false, isSure: false, first, of: new Set<number>() }
    found.set(key, its)
    // As the tab writes it, or whoever put a capital inside.
    if (more.isSure && !its.isSure) its.term = term
    its.isPart ||= more.isPart === true
    its.isSure ||= more.isSure === true
    its.first = Math.min(its.first, first)
    if (more.of !== undefined) its.of.add(more.of)
  }
  for (const [i, { name, folder }] of agents.entries()) {
    if (!said(name)) continue
    const of = (part: string, isFolder: boolean): void => {
      const words = part.split(' '), isVietnamese = VIETNAMESE.test(part)
      // What they write small beside capitals is a thing and no name: that is heard without help. A folder's name is one, but nobody says that of a single agent.
      const isThing = (word: string): boolean => !isFolder && /\p{Lu}/u.test(name) && !/\p{Lu}/u.test(word), isSure = (word: string): boolean => !isFolder && isCoined(word)
      if (words.length > 1 && words.length <= (isVietnamese ? PHRASE_WORDS : PART_WORDS) && !isThing(part)) add(part, i, { of: i, isPart: true })
      // Nor does a lone syllable of Vietnamese say anything.
      for (const word of words) if (isSure(word) || !(isVietnamese || isThing(word))) add(word, i, { of: i, isSure: isSure(word) })
    }
    for (const part of name.split(BETWEEN).map(said).filter(Boolean)) of(part, false)
    if (folder && said(folder)) of(said(folder), true)
  }
  for (const { name, first } of tabs) if (said(name)) add(said(name), first, { isSure: true })
  const shared = [...found.values()].filter(({ term, isSure, of }) => (isSure || of.size > 1) && !term.split(' ').every(isEveryday))
  const parts = shared.filter(({ isPart }) => isPart).map((part) => ({ ...part, words: part.term.toLowerCase().split(' ') }))
  // "Night" and "Shift" are said as "Night Shift", where nobody has one of them alone.
  const isInPart = ({ term, of }: Found): boolean => [...of].every((i) => parts.some((part) => part.of.has(i) && part.words.includes(term.toLowerCase())))
  return shared.filter((one) => one.isSure || one.isPart || !isInPart(one)).sort((a, b) => a.first - b.first || Number(b.isSure) - Number(a.isSure)).slice(0, COMMON_MAX).map(({ term }) => term)
}

/** An agent's title as Chief says it, and as it is asked for. */
export const saidName = (title: string): string => shorten(said(title))

function termsOf(text: string): string[] {
  const whole = said(text), words = whole.split(' ')
  if (words.every(isEveryday)) return []
  if (words.length <= PHRASE_WORDS) return [whole]
  if (VIETNAMESE.test(whole)) return Array.from({ length: Math.ceil(words.length / 3) }, (_, i) => words.slice(i * 3, i * 3 + 3)).filter((some) => !some.every(isEveryday)).map((some) => some.join(' '))
  return words.filter((word) => word.length >= 4 && !isEveryday(word))
}

/** [texts] as terms, the likeliest first: as many as help. */
export function voiceTerms(texts: Iterable<string>): string[] {
  const terms = new Map<string, string>()
  let tokens = 0
  for (const text of texts) {
    for (const term of termsOf(text)) {
      if (term.length < 2 || term.length > TERM_CHARS || !/\p{L}/u.test(term) || terms.has(term.toLowerCase())) continue
      tokens += tokensOf(term)
      if (terms.size === VOICE_TERMS_MAX || tokens > TOKENS_MAX) return [...terms.values()]
      terms.set(term.toLowerCase(), term)
    }
  }
  return [...terms.values()]
}
