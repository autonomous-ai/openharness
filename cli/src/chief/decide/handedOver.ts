/** An answer that is a password, a key or a code and nothing else: no mask knows a plain word for one, so the whole of it is left out, before any model reads it. */
import { MASK } from '../listen/redact.js'

/** An agent asks for one, or speaks of one. */
const SECRET = /(?<![\p{L}\d])(?:pass(?:word|code|phrase|wd)?s?|pwd?|mk|mật khẩu|mã|pin|otp|(?:api|ssh)?[ _-]?keys?|kho[áa]|khóa|tokens?|secrets?|codes?|credentials?|login)(?![\p{L}\d])/iu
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
export const isHandedOver = (asked: string, words: string): boolean => SECRET.test(asked) && isSecretAlone(words)
