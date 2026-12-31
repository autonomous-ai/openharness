/** "Ask me to confirm before telling Bakery to use lemon.": an order, and that they want to hear it once more before it goes. It got "I won't tell Bakery yet.", and
 *  nobody asked them anything (2026-12-31). */
const EVER = /(?:^|\s)(?:always|every time|each time|whenever|from now on|from here on|any ?time|luôn|mỗi (?:lần|khi)|từ (?:giờ|nay)|lần nào|về sau)(?=\s|[,.]|$)/iu
/** Asking them first, however they put it. */
const ASKS = String.raw`(?:(?:ask|check with|confirm with) me(?: (?:to confirm|for (?:a |my )?(?:yes|ok|okay|confirmation)))?|(?:get|wait for) my (?:yes|ok|okay|confirmation|go-ahead)|(?:have|let) me confirm|confirm|read|run|say)(?: (?:it|that|this))?(?: (?:back|by me|past me|with me|to me)){0,2}(?: (?:to|with) me)?(?: first)?`
const HOI = String.raw`(?:hỏi|xác nhận|đọc)(?: lại)?(?: (?:với|cho|ý))*(?: (?:tao|mình|tôi|tui|em|anh|chị))?(?: (?:nghe|xác nhận))?(?: lại)?`
const AHEAD = new RegExp(String.raw`^(?:please |just )?(?:${ASKS}),? before (?:you )?(tell|ask|send|have|get)(?:ing|ting)? (.+)$`, 'iu')
const AHEAD_VI = new RegExp(String.raw`^${HOI} trước khi (?:mày |em )?(bảo|nhắn|nói|nhờ|kêu|gửi) (.+)$`, 'iu')
const BEHIND = new RegExp(String.raw`^(.+?)[\s,.;!–-]+(?:(?:but|and|though|just) )*(?:please )?(?:${ASKS})(?:,? before (?:you )?(?:(?:send|tell|ask|do)(?:ing)?(?: (?:it|that|them))?))?(?:,? please)?$`, 'iu')
const BEHIND_VI = new RegExp(String.raw`^(.+?)[\s,.;!–-]+(?:(?:nhưng|mà|và|rồi|nhớ|thì) )*${HOI} (?:trước(?: (?:khi gửi|đã|nha|nhé))?|đã(?: (?:nha|nhé))?|rồi (?:hãy|mới) gửi)$`, 'iu')
/** It is they who are asked, or read to, and not that something is confirmed: "tell Docs to confirm it" is the order itself. */
const IS_THEM = /(?:^|\s)(?:me|my|tao|mình|tôi|tui|em|anh|chị)(?=\s|$)|\sfirst$|\strước(?=\s|$)/iu

/** The order without that. Undefined: they do not say so, or want it for whatever comes, which is a rule. */
export function toConfirm(heard: string): string | undefined {
  const said = heard.trim().replace(/[\s.!…]+$/u, '')
  if (said.endsWith('?') || EVER.test(said)) return undefined
  const [, verb, rest] = AHEAD.exec(said) ?? AHEAD_VI.exec(said) ?? []
  if (verb && rest && IS_THEM.test(said.slice(0, -rest.length))) return `${verb[0]!.toUpperCase()}${verb.slice(1).toLowerCase()} ${rest}.`
  const order = (BEHIND.exec(said) ?? BEHIND_VI.exec(said))?.[1]
  if (!order) return undefined
  const wish = said.slice(order.length)
  // "Tell Bakery to print it and ask me first." is Bakery's to ask, unless they say "before you send it".
  if (/^[\s,–-]*(?:and|và|rồi)\s/iu.test(wish) && !/ before you /iu.test(wish)) return undefined
  return IS_THEM.test(wish) ? `${order}.` : undefined
}

/** [message] without the [wish] to hear it first, which is Chief's to heed: as the model copied it into both. */
export function withoutWish(message: string, wish: string): string {
  const words = wish.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu)
  if (!words) return message
  const cut = new RegExp(String.raw`[\s,.;!–-]*(?:(?<![\p{L}\p{M}])(?:and|but|then|though|và|nhưng|rồi|mà)\s+)*(?<![\p{L}\p{N}\p{M}])${words.join(String.raw`[^\p{L}\p{N}\p{M}]+`)}(?![\p{L}\p{N}\p{M}])[\s,.;!–-]*`, 'iu')
  const [before, after] = message.normalize('NFC').split(cut), left = [before, after].filter(Boolean).map((one) => `${one![0]!.toUpperCase()}${one!.slice(1)}`)
  return after === undefined ? message : left.map((one) => (/[.!?…]$/u.test(one) ? one : `${one}.`)).join(' ')
}
