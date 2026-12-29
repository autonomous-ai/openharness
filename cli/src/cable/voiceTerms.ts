/**
 * The words a note is likely to hold, for the recognizer that makes it out: what a person says is mostly the names of their
 * agents and the words of what waits, and it was told none of them, so that what it made of an answer went to an agent as one
 * (2026-12-29). They go with the sound to the speech service, and from there to the recognizer
 * (devices/harness-pro/docs/chief.md, "Heard right"), so nothing is among them that is not said aloud: no key, by the filter
 * that keeps keys out of what Chief remembers, no path, no address, no id.
 */
import { shorten, tidy } from '../chief/brain/names.js'
import { redact } from '../chief/listen/redact.js'

/** The recognizer's makers advise 20 to 50 (developers.deepgram.com/docs/keyterm): with more it hears some where none was
 *  said. The service takes twice as many (backend/src/lib/voiceTerms.ts). */
export const VOICE_TERMS_MAX = 50
/** The recognizer takes 500 tokens of them in all, about three bytes each. Twice this is still a header that any proxy lets by. */
const TERMS_BYTES = 1_500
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
const said = (text: string): string => redact(text).includes('[secret]') ? '' : tidy(text.replace(/\S+@\S+/g, ' '))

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
  let bytes = 0
  for (const text of texts) {
    for (const term of termsOf(text)) {
      if (term.length < 2 || term.length > TERM_CHARS || !/\p{L}/u.test(term) || terms.has(term.toLowerCase())) continue
      bytes += Buffer.byteLength(term)
      if (terms.size === VOICE_TERMS_MAX || bytes > TERMS_BYTES) return [...terms.values()]
      terms.set(term.toLowerCase(), term)
    }
  }
  return [...terms.values()]
}
