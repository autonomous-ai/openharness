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
/** Heard right without help, or saying nothing of what a text is about. */
const PLAIN = new Set(('about after also and because been before being could does doing each from have into just more most only other over same should some such tell than that '
  + 'their them then there these they this those under until very want were what when where which while whom whom why will with would your').split(' '))
/** Letters no other language has: a word of Vietnamese is one to three syllables, each written apart. */
const VIETNAMESE = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i

/** [text] as it is said. None of one with a key in it, masked already or not: what is left of it says no more what it was. */
const said = (text: string): string => redact(text).includes('[secret]') ? '' : tidy(text.replace(/\S+@\S+/g, ' '))

/** An agent's title as Chief says it, and as it is asked for. */
export const saidName = (title: string): string => shorten(said(title))

function termsOf(text: string): string[] {
  const whole = said(text), words = whole.split(' ')
  if (words.length <= PHRASE_WORDS) return [whole]
  if (VIETNAMESE.test(whole)) return Array.from({ length: Math.ceil(words.length / 3) }, (_, i) => words.slice(i * 3, i * 3 + 3).join(' '))
  return words.filter((word) => word.length >= 4 && !PLAIN.has(word.toLowerCase()))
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
