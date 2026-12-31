/**
 * How loud Chief is, in the person's words: "louder", "max volume", "I can't hear you". Code does it, before anything is said,
 * so the answer is heard at the new level.
 */
import type { Decision, Devices } from '../types.js'
import { plain, saysNot, type Tongue } from './heard.js'
import { led } from './words.js'

/** `unheard`: they want the last thing again, louder. */
export type Loudness = 'louder' | 'quieter' | 'most' | 'least' | 'unheard' | { level: number }
type Kind = Exclude<Loudness, object>

const LOUDEST = 10
const QUIETEST = 1
/** One level is barely heard, two are clearly another (chief-cable, 2026-12-29). */
const STEP = 2

const whole = (...patterns: string[]): RegExp => new RegExp(`^(?:${patterns.join('|')})$`, 'u')
const inside = (...patterns: string[]): RegExp => new RegExp(`(?:^| )(?:${patterns.join('|')})(?= |$)`, 'u')
const HEAD = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops'], 'what|ơi')}`, 'u')
const ASKING = /^(?:(?:can|could|would|will) you|(?:i want|i need|i d like) you to|you (?:need|have) to|you should|làm ơn|hãy)(?: please)? /u
const TAIL = /(?: (?:a (?:bit|little|lot)|please|for me|now|then|more|again|thanks|thank you|chief|một chút|một tí|chút|tí|xíu|nữa|đi|nhé|nha|ạ|giúp|với|vậy|cái))+$/u
const MUCH = '(?:(?:just )?(?:a (?:bit|little|lot)|much|even|still|way|far) )?'
const IT = '(?:it|the volume|the sound|your volume|your voice|yourself)'
const SOUND = '(?:âm lượng|volume|tiếng|loa)'
const HEAR = '(?:can t|cant|can not|cannot|couldn t|could not|(?:can|could) (?:hardly|barely)|didn t|did not|hardly|barely) (?:really |quite |even )?hear'

/** Of the voice and of nothing else, whatever they were just asked. */
const VOICE: Array<[Kind, RegExp]> = [
  ['most', whole('(?:max|maximum|full|top) volume', `(?:turn |crank |put |set )?${IT} (?:all the way up|(?:up )?(?:to |at )?(?:the )?(?:max|maximum|full|top))`, 'volume (?:up )?(?:to |at )?(?:the )?(?:max|maximum|full|top)', 'as loud as (?:you can|possible|it goes|you go)', '(?:nói|mở|bật|vặn) (?:to|lớn) (?:nhất|hết cỡ|hết mức|tối đa)(?: có thể)?', `${SOUND} (?:to nhất|lớn nhất|cao nhất|tối đa|max|hết cỡ)`)],
  ['least', whole('(?:min|minimum|lowest) volume', 'volume (?:down )?(?:to |at )?(?:the )?(?:min|minimum|lowest)', `(?:turn |put )?${IT} all the way down`, 'as (?:quiet|quietly|soft|softly) as (?:you can|possible|it goes|you go)', '(?:nói|mở|vặn) (?:nhỏ|bé) nhất(?: có thể)?', `${SOUND} (?:nhỏ nhất|bé nhất|thấp nhất|tối thiểu)`)],
  ['unheard', whole(`(?:say|repeat) (?:it|that)(?: (?:again|once more|one more time))?(?: but)? ${MUCH}louder`, `(?:again|once more|one more time)(?: but)? ${MUCH}louder`, '(?:nói|nhắc|đọc) lại(?: cho)? (?:to|lớn)(?: tiếng)?(?: (?:lên|hơn|ra))*', `i (?:still |just |really )?${HEAR} (?:you|that|it|this|anything|a thing|what you (?:said|say|re saying))(?: (?:at all|very well|well|clearly|properly|any ?more))?`, '(?:you re|you are|your voice is|the volume is|the sound is) (?:way |far |much |so )?(?:too )?(?:quiet|soft|low|faint)', '(?:it s |it is |that s |that was )?too (?:quiet|faint)', '(?:(?:tôi|mình|anh|em|chị) )?(?:không|chẳng|chưa|ko) nghe(?: (?:thấy|được|rõ|ra))+(?: (?:gì|lắm|mấy))?(?: (?:cả|hết))?', '(?:(?:tôi|mình|anh|em|chị) )?nghe (?:không|chưa|chẳng) (?:rõ|thấy|được|ra)(?: (?:gì|lắm|mấy))?', `(?:nói|${SOUND}) (?:nhỏ|bé) quá`)],
  ['louder', whole(`${MUCH}louder`, `(?:speak|talk|go|be|get) ${MUCH}louder`, `speak ${MUCH}up`, `(?:turn|crank|bring|pump) ${IT} ${MUCH}up`, '(?:turn|crank|pump) up (?:the |your )?(?:volume|sound|voice)', '(?:raise|increase|boost) (?:the |your )?(?:volume|voice|sound)', '(?:more|higher) volume', 'volume (?:up|higher)', '(?:nói|đọc|mở|vặn|bật|chỉnh|cho) (?:to|lớn)(?: tiếng)?(?: (?:lên|hơn|ra))+', 'to tiếng(?: (?:lên|hơn|ra))*', `(?:tăng|mở|bật|vặn|chỉnh)(?: (?:to|lớn))? ${SOUND}(?: (?:to|lớn|lên|hơn))*`, `${SOUND} (?:to|lớn|cao)(?: (?:lên|hơn))+`)],
  ['quieter', whole(`${MUCH}quieter`, `(?:speak|talk|go|be|get) ${MUCH}(?:quieter|softer|more quietly|more softly|quietly|softly)`, `(?:turn|bring) (?:the volume|the sound|your volume|your voice|yourself) ${MUCH}down`, 'turn down (?:the |your )?(?:volume|sound|voice)', '(?:lower|reduce|decrease) (?:the |your )?(?:volume|voice|sound)', '(?:less|lower) volume', 'volume (?:down|lower)', '(?:(?:you re|you are|your voice is|the volume is|it s|it is|that s|that was) )?(?:way |far |much |a bit |a little )?(?:too|not so|less) loud', '(?:nói|đọc|mở|vặn|bật|chỉnh|cho) (?:nhỏ|bé|khẽ)(?: tiếng)?(?: (?:lại|thôi|hơn|xuống|bớt))*', `(?:giảm|hạ|bớt|vặn nhỏ) ${SOUND}(?: (?:nhỏ|bé|xuống|lại|hơn))*`, `(?:nói|${SOUND}) (?:to|lớn|ồn) quá`)],
]
/** Of a size, or of what they look at, as well: of the voice, unless a design is before them. */
const SIZE: Array<[Kind, RegExp]> = [
  ['most', whole('(?:to|lớn) (?:nhất|hết cỡ|hết mức)(?: có thể)?')], ['least', whole('(?:nhỏ|bé) nhất(?: có thể)?')], ['unheard', whole('(?:nhỏ|bé) quá')],
  ['louder', whole(`make (?:it|that) ${MUCH}louder`, '(?:to|lớn)(?: (?:lên|hơn|ra))+')], ['quieter', whole(`make (?:it|that) ${MUCH}(?:quieter|softer)`, `${MUCH}softer`, '(?:nhỏ|bé|khẽ)(?: (?:lại|thôi|hơn|xuống|bớt))+', '(?:to|lớn|ồn) quá')],
]
/** Not behind somebody else who does it, or is to: "it'll speak up", "let them speak up", "Mia should talk louder". "You" is Chief. */
const NOT_THEIRS = `(?<!(?:^| )(?:(?!(?:you|ll|will|would|should|must|may|might|can|could) )\\S+ (?:ll|will|would|should|must|may|might|can|could|has to|have to|had to|needs to|to)(?<!you (?:\\S+ )?(?:have|need|want|got) to)|it|he|she|they|we|him|her|them|us|who|somebody|someone|everybody|everyone|people|(?:nó|họ|ổng|bả)(?: (?:sẽ|phải|nên|cũng|tự|đang))?)(?: (?:not|t|just|also|soon|really|probably|never|always|to|that|this))* )`
/** Somewhere in a longer sentence, or in words that turn an offer down too: only with nothing before them that it could be about. */
const LONGER: Array<[Kind, RegExp]> = [
  ['unheard', inside(`${HEAR} you`, '(?:không|chẳng) nghe (?:thấy|rõ|được)')],
  ['louder', inside('be (?:\\S+ ){0,3}louder', `${NOT_THEIRS}(?:(?:speak|talk|say it|say that) (?:\\S+ ){0,3}louder|speak (?:\\S+ ){0,2}up|turn ${IT} (?:\\S+ ){0,2}up|(?:nói|đọc|mở|vặn) (?:to|lớn)(?: tiếng)? (?:lên|hơn))`)],
  ['quieter', inside('be (?:\\S+ ){0,3}(?:quieter|softer|quietly|softly)', 'you re (?:\\S+ ){0,2}too loud', `${NOT_THEIRS}(?:(?:speak|talk) (?:\\S+ ){0,3}(?:quieter|softer|quietly|softly)|(?:turn|keep) ${IT} (?:\\S+ ){0,2}down|(?:nói|đọc|mở|vặn) (?:nhỏ|bé|khẽ)(?: tiếng)? (?:lại|hơn|thôi|xuống))`)],
]
const DIGITS = new Map(['one một', 'two hai', 'three ba', 'four bốn', 'five năm', 'six sáu', 'seven bảy', 'eight tám', 'nine chín', 'ten mười'].flatMap((words, n) => words.split(' ').map((word): [string, number] => [word, n + 1])))
const LEVEL = /^(?:(?:set|put|turn|bring|để|chỉnh|đặt|mở|vặn) )?(?:the |your )?(?:volume|âm lượng)(?: (?:up|down|to|at|level|on|mức|số|lên|xuống|ở|thành|về))* (\p{L}+|\d{1,3})(?: (percent|phần trăm))?$/u

/** The words as they are, and without what only stands before or behind them. */
const formsOf = (text: string): string[] => {
  const said = plain(text), bare = said.replace(HEAD, '').replace(ASKING, '')
  return [...new Set([said, bare, bare.replace(TAIL, '')])]
}
const levelIn = (forms: string[]): { level: number } | undefined => {
  for (const form of forms) {
    const [, word = '', percent] = LEVEL.exec(form) ?? []
    const n = DIGITS.get(word) ?? (/^\d+$/.test(word) ? Number(word) : undefined)
    if (n !== undefined) return { level: Math.min(LOUDEST, Math.max(QUIETEST, percent || n > LOUDEST ? Math.round(n / 10) : n)) }
  }
}
/** They are an order of how loud Chief is to be, and can be nothing else. Whoever said it, it harms nobody: "Âm lượng mười", four times, was taken for somebody else's
 *  (2026-12-31). "I can't hear you" is said on any phone. [before], what Chief has just said, a question may follow it: "Volume 10." is what another Chief beside it answers too, and the two would go on
 *  for ever. */
export const setsLoudness = (text: string, before = ''): boolean => {
  const of = (words: string): string | undefined => { const forms = formsOf(words), level = levelIn(forms); return level ? String(level.level) : VOICE.find(([, one]) => forms.some((form) => one.test(form)))?.[0] }
  const wanted = of(text)
  return wanted !== undefined && wanted !== 'unheard' && wanted !== of(/^[^.!?]*/.exec(before.replace(/\[[^\]]*\]\s*/g, ''))![0])
}

/** They speak of how loud Chief is, and of nothing else. [asked]: the decision they were just asked. [isForAgent]: they name an
 *  agent or give an order, so a longer sentence is about that. */
export function loudness(text: string, asked?: Pick<Decision, 'kind'>, isForAgent = false): Loudness | undefined {
  const said = plain(text), forms = formsOf(text), level = levelIn(forms)
  if (level) return level
  const lists = [VOICE, ...(asked?.kind === 'design' ? [] : [SIZE])]
  for (const list of lists) for (const [kind, words] of list) if (forms.some((form) => words.test(form))) return kind
  const longer = asked || isForAgent || said.split(' ').length > 16 ? undefined : LONGER.find(([, words]) => words.test(said))?.[0]
  // "Don't turn it up" and "you're not too loud" want none of it.
  return longer !== 'unheard' && saysNot(said.replace(HEAD, '').replace(ASKING, '')) ? undefined : longer
}

/** What is said of it, once it is so. */
const SAID = {
  louder: { en: '[cheerful] Louder now.', vi: '[cheerful] To hơn rồi.' },
  quieter: { en: '[calm] Quieter now.', vi: '[calm] Nhỏ hơn rồi.' },
  loudest: { en: '[playful] That is as loud as I go.', vi: '[playful] Đây là to nhất rồi.' },
  quietest: { en: '[calm] That is as quiet as I go.', vi: '[calm] Đây là nhỏ nhất rồi.' },
  failed: { en: '[sorry] I could not change how loud I am.', vi: '[sorry] Chưa chỉnh được âm lượng.' },
} as const satisfies Record<string, Record<Tongue, string>>

/** Sets it, and says what it is now. [clear]: it is louder than it was, so what they could not hear is worth saying again as it is. */
export async function setLoudness(devices: Devices, wanted: Loudness, tongue: Tongue): Promise<{ said: string; clear: boolean; level?: number }> {
  try {
    const was = await devices.volume()
    if (was === undefined) return { said: SAID.failed[tongue], clear: false }
    const to = typeof wanted === 'object' ? wanted.level : { most: LOUDEST, least: QUIETEST, louder: was + STEP, unheard: was + STEP, quieter: was - STEP }[wanted]
    const level = await devices.volume(Math.min(LOUDEST, Math.max(QUIETEST, to)))
    if (level === undefined) return { said: SAID.failed[tongue], clear: false }
    if (typeof wanted === 'object') return { said: tongue === 'vi' ? `Âm lượng ${level}.` : `Volume ${level}.`, clear: true, level }
    const isUp = wanted !== 'quieter' && wanted !== 'least'
    const isEnd = wanted === 'most' || wanted === 'least' || level === was
    return { said: SAID[isUp ? isEnd ? 'loudest' : 'louder' : isEnd ? 'quietest' : 'quieter'][tongue], clear: level > was, level }
  } catch { return { said: SAID.failed[tongue], clear: false } }
}
