/**
 * Always voice, never UI (chief.md): no sentence of Chief's asks for a tap, a button or a look at a screen. The model's own reply is held
 * to it here, and byVoice.spec.ts holds every sentence in the code and the prompts to the same.
 */
import { sentences } from './speech.js'

const PLACE = "(?:the|your|its|my|another|\\p{L}+['’]s) (?:decisions |pro['’]?s? )?(?:screen|computer|keyboard|terminal|window|display|mac\\p{L}*|laptop|phone|pro|app)"
/** What stands before an order to the person: nothing, or little. "Docs wants to press on" and "Shall I open it?" have none. */
const TO_THEM = "^(?:(?:just|please|so|then|now|and|or|first|okay|ok|sorry|well),? )*(?:you (?:can|could|may|should|must|(?:['’]ll |will )?(?:have|need) to) (?:just |also |always )?|you['’]ll (?:have|need) to |(?:to|if|when|whenever|once|on|in) [^,]{2,60}, (?:just |please |then )?)?"
const ON = "(?:the|it|me|once|twice|to|on|that|this|them|allow|yes|no|here|again|my|your|enter|any)(?= |$)"
const ORDERS = [
  // "Tap the light", and no "Tap water is fine", nor "Press coverage was good".
  `${TO_THEM}(?:tap|press|swipe|click|double-tap) ${ON}`, `${TO_THEM}swipe (?:for|left|right|up|down|over)`, `${TO_THEM}(?:hold|touch) (?:down )?(?:the|my|your) (?:light|button|pro|screen)(?= |$|,)`, `${TO_THEM}touch me(?= |$)`,
  `[,.] (?:just |then |and |or )?(?:tap|swipe|press|click) ${ON}`, '^(?:just |only |with |after )*(?:one|a|another|a single) (?:tap|swipe|press|click)(?= |$|,)', 'one (?:tap|swipe|click) away',
  `${TO_THEM}(?:check|look at|look on|look|see|read|review|open|find|answer|approve|allow|finish|go to|press|type|use|do)(?= )[^,;:]*?(?: |(?<=^\\p{L}+ ))(?:(?:on|at|in|from) )?${PLACE}(?= |$|,)`,
  '^on (?:your|the|another) [^,]{2,40}, (?:please )?(?:check|look|see|read|review|open|answer|approve|allow)(?= )',
  `${TO_THEM}(?:check|look|see|open|go to)(?= )[^,;:]* in (?:harness|the settings|settings)(?= |$)`, `${TO_THEM}open \\S+(?: \\S+){0,3} to (?:read|see|look|hear|check|review|answer|find)(?= |$)`,
  // "It's on your screen", and no "The login screen is done".
  `^(?:it|that|this|they|these|those|the (?:rest|details|others?|question|answer)|(?:\\p{L}+ )?(?:\\p{L}+|\\d+) more)(?: is| are|['’]s|['’]re| waits?| stays?| stands?)[^,;:]* on (?:the|your) (?:\\p{L}+ )?screen(?= |$|,)`,
  '(?:is|are|be|gets?) (?:answered|approved|done|allowed) (?:at|on) the (?:keyboard|computer|screen)',
].map((one) => new RegExp(one, 'iu'))
/** The same as a question: "Want to look at it on your screen?", "Could you tap the light?" An order that an agent would get is none: "Check the screen sizes?" */
const ASKS = new RegExp(`^(?:(?:so|then|and|okay),? )*(?:(?:do you )?want to|would you(?: like to)?|(?:can|could|will) you) (?:please |just )?(?:(?:tap|press|swipe|click) ${ON}|(?:hold|touch) (?:the|my) light|(?:check|look at|look|see|read|open|review)(?= )[^,;:]* (?:on|at) ${PLACE})`, 'iu')
const TO_THEM_VI = '(?:^|[,.] |(?:^| )(?:thì|hãy|cứ|rồi|cần|để) )(?:chỉ cần |cần |hãy |cứ )?'
const ORDERS_VI = [
  `${TO_THEM_VI}(?:chạm|vuốt|bấm|nhấn|gõ)(?= (?:vào|để|một|nhẹ|sang|nút|đèn|lên|xuống|phím|đồng ý|cho phép))`, `${TO_THEM_VI}chạm(?= |$)`, `${TO_THEM_VI}giữ đèn(?= |$)`, 'sau một cái chạm', 'vuốt sang',
  `(?:^|[,.] |(?:^| )(?:hãy|thì) )(?:xem|nhìn|mở|kiểm tra|duyệt|đọc|trả lời)(?= )[^,;:]*(?:màn hình|(?:trên|ở) máy|bàn phím|trong Harness|để (?:xem|đọc|duyệt))`, '^trên [^,;:]+, (?:hãy )?(?:xem|mở|duyệt|kiểm tra|trả lời)(?= )',
  '(?:việc (?:đó|này|kia)|^nó|cái (?:đó|này)|^đã hiện|chi tiết|^còn [^,;:]*việc)[^,;:]*(?:trên|ở) màn hình',
].map((one) => new RegExp(one, 'iu'))

/** [sentence] sends the person to a tap, a button, a key or a screen. */
export function asksForHands(sentence: string): boolean {
  // A row on the Pro says two things in one: "Private · Tap to see".
  if (sentence.includes(' · ')) return sentence.split(' · ').some(asksForHands)
  const said = sentence.replace(/\[\w+\] ?/g, '').replace(/["“”]/g, '').replace(/[.!?…]+$/u, '').trim()
  if (/\?\s*$/u.test(sentence)) return ASKS.test(said) || ORDERS_VI.some((one) => one.test(said) && /(?:^| )(?:chạm|vuốt|đèn|màn hình)(?= |$)/iu.test(said) && !/^(?:nhắn|bảo|nói|hỏi) /iu.test(said))
  return [...ORDERS, ...ORDERS_VI].some((one) => one.test(said))
}
/** [text] without those sentences, and which they were. */
export function byVoice(text: string): { text: string; out: string[] } {
  const all = sentences(text), out = all.filter(asksForHands)
  return { text: out.length ? all.filter((one) => !out.includes(one)).join(' ') : text, out }
}
