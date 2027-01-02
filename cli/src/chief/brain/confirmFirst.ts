import { plain } from './heard.js'

/** An order that they want to hear before it goes: the model of the talk copies that wish into `read_back` of `tell`, and code reads the order back (deliver.ts).
 *  [message] without the [wish], which is Chief's to heed, as the model may have copied it into both. */
export function withoutWish(message: string, wish: string): string {
  const words = wish.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu)
  if (!words) return message
  const cut = new RegExp(String.raw`[\s,.;!–-]*(?:(?<![\p{L}\p{M}])(?:and|but|then|though|và|nhưng|rồi|mà)\s+)*(?<![\p{L}\p{N}\p{M}])${words.join(String.raw`[^\p{L}\p{N}\p{M}]+`)}(?![\p{L}\p{N}\p{M}])[\s,.;!–-]*`, 'iu')
  const [before, after] = message.normalize('NFC').split(cut), left = [before, after].filter(Boolean).map((one) => `${one![0]!.toUpperCase()}${one!.slice(1)}`)
  return after === undefined ? message : left.map((one) => (/[.!?…]$/u.test(one) ? one : `${one}.`)).join(' ')
}

/** One of these alone holds back what was just said: "Stop.", "Wait.", "No.", "Not yet." */
const HOLDS = /^(?:(?:ok|okay|oh|um|uh|sorry|actually|please|no|chief|à|ờ|ừ) )*(?:no|nope|stop|wait|cancel|(?:stop|hold|cancel) (?:it|that|this)|(?:hold|hang) on|not (?:yet|now)|không|khoan|dừng|ngừng|đợi|chờ)(?: (?:stop|wait|please|now|chief|a (?:sec|second|moment|minute)|lại|đã|chút|đi|nhé|nha))*$/u
const FILLS = /^(?:(?:ok|okay|oh|um|uh|sorry|actually|please|chief|thanks|nhé|nha|à|ờ|ừ)(?: |$))+$/u
/** Nothing but that. */
export const isStop = (words: string): boolean => HOLDS.test(plain(words))
/** "If it rains, stop." is what the agent is to do. */
const HANGS = /^(?:(?:and|but|then|or|và|nhưng|còn) )*(?:if|unless|when|whenever|once|until|till|before|after|while|in case|as soon as|nếu|khi|trừ khi|trước khi|sau khi|lúc|hễ)(?= )/u
const CALLS = new Set('tell ask have let hey and then please the bảo nhắn nhờ kêu với cho'.split(' '))
/** [words] without such a word at the end of them, or undefined where none is there. Behind a name alone it is the order itself: "Garden, stop." */
export function withoutStop(words: string, names: readonly string[]): string | undefined {
  const all = [...words.matchAll(/[^,.;!?…]+[,.;!?…]*\s*/gu)].map(([one]) => one), end = all.findLastIndex((one) => !isStop(one) && !FILLS.test(plain(one)))
  if (end < 0 || !all.slice(end + 1).some(isStop) || words.trimEnd().endsWith('?')) return undefined
  if (HANGS.test(plain(all[end]!)) && /,\s*$/u.test(all[end]!)) return undefined
  const known = new Set(names.flatMap((name) => plain(name).split(' ')))
  return plain(all[end]!).split(' ').every((word) => known.has(word) || CALLS.has(word)) ? undefined : all.slice(0, end + 1).join('').replace(/[\s,;]+$/u, '').replace(/(?<![.!?…])$/u, '.')
}
