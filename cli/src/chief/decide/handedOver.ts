/** An answer that is a password, a key or a code and nothing else: no mask knows a plain word for one, so the whole of it is left out, before any model reads it. */
import { MASK } from '../listen/redact.js'

/** What opens something, by name. */
const NAMES = String.raw`(?:pass(?:word|code|phrase|wd)?s?|pwd?|mk|mật khẩu|mã|pin|otp|(?:api|ssh)?[ _-]?keys?|kho[áa]|khóa|tokens?|secrets?|codes?|credentials?|login)(?![\p{L}\d])`
/** An agent asks for one: it wants it given, asks what it is, or says little more than its name and a question mark. That it speaks of code, of a key or of tokens says nothing, as agents do that in
 *  every other message: "use the 4090" and "deploy" had been taken for passwords (2026-12-31). */
const ASKS = new RegExp(String.raw`(?<![\p{L}\d])(?:paste|send|give|enter|type in|share|provide|tell|need|what(?:['’]s| is| are)|gửi|dán|nhập|đưa|cho|cần)(?![\p{L}\d])[^.?!\n]{0,60}?(?<![\p{L}\d])${NAMES}`
  + String.raw`|(?<![\p{L}\d])which ${NAMES}|(?:^|[.?!:\n]\s*)(?:(?:the|your|and the) )?${NAMES}(?! (?:or|hay|hoặc) )[^.?!\n]{0,30}\?`, 'iu')
/** It asks at the end of what it wrote. */
const ASKED_LETTERS = 700
/** What people say round one as they hand it over, and what they say in place of one. */
const ROUND = new Set('here is it its it\'s this the my use you go please password pass key token code pin mk mã là đây nè nhé nha ạ của anh em tôi mật khẩu dùng cái này'.split(' '))
const PLAIN = new Set(('yes yep yeah no nope ok okay sure go do it both none neither all later now skip keep stop wait next done continue proceed fine good great approve approved agreed merge ship red blue '
  + 'có không ừ ừm ờ được rồi đúng sai làm tiếp chưa thôi xong vâng dạ cả hai giữ bỏ đồng ý chờ đợi sau').split(' '))
/** Whether [words] are a password or a key and nothing else that says anything. */
export function isSecretAlone(words: string): boolean {
  const said = words.toLowerCase().split(/\s+/).map((word) => word.replace(/^["'`(:,.]+|["'`),.:;!?]+$/g, '')).filter(Boolean)
  const left = said.filter((word) => !ROUND.has(word))
  if (left.length > 3) return false
  return left.some((word) => word.includes(MASK) || word.length > 3 && /\d/.test(word)) || (left.length === 1 && left[0]!.length > 3 && !PLAIN.has(left[0]!))
}
/** They gave an agent what it asked for: nobody learns from that, and the whole of it is left out. */
export const isHandedOver = (asked: string, words: string): boolean => ASKS.test(asked.slice(-ASKED_LETTERS)) && isSecretAlone(words)
