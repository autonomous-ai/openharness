/**
 * What opens something (a password, a PIN, a key, a token, a code of a door, recovery words) is never said aloud, whoever asks for it: others may be in the
 * room. Its value may be any words ("Sunflower Mill"), and no mask tells these from a title. So it goes by what was asked for and by what the agent wrote
 * round it: where one of the two speaks of such a thing, they hear only that it is there. In doubt it is taken for one: to look at a screen is a small thing.
 */
import { redact } from '../listen/redact.js'
import type { ChiefAgent, ChiefMessage, Reader } from '../types.js'
import { content, isYes, isYesOrNo, plain } from './heard.js'

const one = (words: string): string => String.raw`(?<![\p{L}\p{N}_-])(?:${words})(?![\p{L}\p{N}_-])`
const THE = '(?:the |a |an |my |our |your |this |that )?'
/** What a code or a PIN lets them into. */
const DOORS = '(?:doors?|gate|garage|building|lift|elevator|safe|vault|lock|locker|lockbox|padlock|keypad|alarm|wi-?fi|apartment|flat|office|room|shed|gym|cellar|storage|parking|laptop|tablet|phone|computer)'
/** And what a key does. That of a car is no secret. */
const SERVICES = '(?:api|server|service|account|database|vault|safe|wi-?fi|network|router|bank|cloud|backups?|payments?|payment service|app|login|map|maps)'
const FOR = (what: string): string => String.raw`(?: (?:for|to|of|on) ${THE}(?:[\p{L}\d-]+ ){0,2}${what}(?![\p{L}]))`
/** A part of a page or a program that has the word in its name. */
const THINGS = String.raw`(?! (?:fields?|box(?:es)?|inputs?|forms?|pages?|screens?|buttons?|labels?|hints?|rules?|polic(?:y|ies)|managers?|resets?|strength|links?|flows?|prompts?|checks?|tests?|bugs?|errors?|issues?|messages?|columns?|steps?|dialogs?|reminders?|protection|hash(?:es|ing)?)(?!\p{L}))`
const MAKES = String.raw`(?:make|create|generate|give|send|issue|rotate|pick)(?: me| us)? (?:a|an|the|my|our|your)(?: new)? `
const OF_KEY = [
  one('pass(?:[ -]?words?|[ -]?phrases?|[ -]?codes?|[ -]?keys?|wd)|pwd|credentials|otp') + THINGS, one('wi-?fi pass'), one('(?:alarm|safe|gate|secret|magic) words?'),
  one('(?:tell|give|get|read|send|find|show|what(?: is|[\'’]?s| was)) (?:me |us )?(?:the|my|our) (?:[\\p{L}\\d-]+ )?(?:log-?in|sign-?in)') + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:for|to|of)(?!\p{L}))`,
  one('log-?in|sign-?in') + ' (?:details|data|codes?)', one('(?:log-?in|sign-?in)') + FOR('wi-?fi'), one('(?:get|log|sign)(?:ging|ning)? (?:on|onto|into|in to)') + String.raw` ${THE}(?:[\p{L}\d-]+ )?wi-?fi(?!\p{L})`,
  // "Pin it to the top", a pin board and a rolling pin.
  one('pins?') + FOR(DOORS), one('pin (?:codes?|numbers?)'), one('(?:four|five|six|[4-8])[ -]digit pin'),
  // An enamel pin and one on a map are drawn and counted: this one is asked for, changed, or said.
  one(String.raw`(?:what(?: is|['’]?s| was)|forg[eo]t|lost|need|change|reset|remember|(?:tell|give|send|show|read|remind|make|pick|set)(?: me| us)?) (?:of )?(?:the |my |our |your |a )?(?:new )?pin`) + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:is|was|again|please|now)(?!\p{L}))`, one('pin (?:is|was)') + String.raw`:? ?\d`, one(String.raw`(?:two|three|four|five|some|new|\d+) pins?`) + String.raw` (?:for|cho) ${THE}(?:cleaners?|guests?|staff|team|visitors?|painters?|new)(?!\p{L})`,
  one('(?:api|access|private|secret|ssh|gpg|signing|licen[sc]e|encryption|recovery|backup|security|master|auth|authentication|deploy|wi-?fi|network|activation|product|serial|unlock|webhook|admin) keys?') + THINGS,
  one('keys?') + FOR(SERVICES), one(MAKES + '(?:keys?|tokens?|secrets?)') + String.raw`(?=\s*(?:[.,!?;:]|$))`,
  // "The Stripe key": what stands before it is the name of a service, and no key of a keyboard, a song or a table.
  one(String.raw`(?:the|our|my|your) (?!(?:answer|arrow|enter|return|escape|shift|control|option|command|delete|space|tab|home|end|new|old|only|main|first|last|other|right|wrong|same|minor|major|primary|foreign|sort|cache|object|piano|house|car|front|spare|colou?r|design|chart|board|game|bus|blue|red|green|yellow|black|white|gold|silver|brass|big|small|little|long|high|low)(?!\p{L}))[\p{L}\d-]+ (?:key|token)`) + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:is|was|for)(?!\p{L}))`,
  one('(?:api|access|auth|bearer|refresh|session|login|secret|bot|deploy|security) tokens?') + THINGS, one('tokens?') + FOR('(?:api|server|service|account|bots?|app|cloud|login)'),
  one('(?:client|app|api|webhook|shared|signing) secrets?|secret (?:key|code|word|phrase)'),
  one('(?:door|gate|access|entry|security|verification|confirmation|unlock|one-time|2fa|lock|locker|padlock|keypad|garage|wi-?fi|recovery|backup|(?:four|five|six|eight|[4-8])[ -]digit) codes?|(?<!(?:memory|type|thread) )(?:alarm|safe|building) code'),
  '(?<!(?:memory|type|thread) )' + one(`${DOORS}(?:['’]s)? (?:code|combinations?)`), one('codes?|combinations?') + FOR(DOORS), one('code') + ' to (?:get in|open|unlock|enter)(?![\\p{L}])',
  one('(?:recovery|seed|backup|mnemonic|wallet) (?:words?|phrases?)|words (?:of|for|to) (?:the|my|our) (?:wallet|backup)'), one('(?:two|2)[ -]factor(?: codes?)?|unlock patterns?'), one('patterns?') + String.raw` (?:of|for|to|on) ${THE}(?:phone|tablet|lock|screen)(?!\p{L})`,
  one('codes?') + String.raw` (?:that|which|I|they|you)[^.?!\n]{0,20} (?:came|come|sent|got|texted|arrived)(?!\p{L})`, one('numbers?|digits') + String.raw` (?:for|of|to|on) ${THE}(?:back of ${THE})?(?:safe|vault|alarm|lock|locker|padlock|gate|garage|lift|elevator|keypad|(?:bank |credit )?card)(?!\p{L}| (?:shop|company|people|service|repair|firm|man)(?!\p{L}))`, one('wi-?fi log-?in|log-?in (?:name|name and)'),
  one('số (?:để )?(?:mở )?(?:két|khoá|khóa|báo động)|số mở (?:cửa|cổng)|mã[^.?!]{0,12} (?:nhắn|gửi)(?: tới| đến| về)?'),
  String.raw`(?<!(?:ô|trường|nút|khung|trang|form|màn hình) )` + one('mật khẩu'),
  one('mã (?:pin|otp|(?:mở )?(?:cửa|cổng|két|kho[áa]|khóa)|mở|xác (?:nhận|minh|thực)|bảo mật|khôi phục|truy cập|đăng nhập|báo động|token)'), one('pass(?: wi-?fi| đăng nhập| mới| là| của)'),
  one('(?:kho[áa]|khóa) (?:api|ssh|bí mật|riêng|truy cập|mã h[oó][áa]?|khôi phục|bản quyền|két|wi-?fi|(?:mới )?cho (?:api|máy chủ|dịch vụ|két|wi-?fi|tài khoản))'),
  one('(?:cụm từ|chuỗi|các từ|từ) khôi phục'), one('token (?:mới|là|cho|truy cập)'),
].map((words) => new RegExp(words, 'iu'))

/** Whether [text] speaks of one. */
export const isOfKey = (text: string): boolean => { const all = text.normalize('NFC').replace(/[*`]/g, '').replace(/[^\S\n]+/g, ' '); return OF_KEY.some((words) => words.test(all)) }
/** Whether what stands in or behind these words may be one, or the mask finds one in them. */
export const isNotAloud = (...texts: string[]): boolean => texts.some((text) => isOfKey(text) || redact(text) !== text)
/** "Make it longer", "another one", "go ahead": a few words that are of what was there before. */
const BACK = /(?<![\p{L}\p{N}])(?:it|that|this|one|ones|another|again|more|other|without|with|instead|(?!paper|water|number|order|letter|poster|flower|dinner|summer|winter|over|after|under|never|ever)\p{L}{3,}er|nó|cái (?:này|đó|kia|khác)|khác|lại|thêm|hơn)(?![\p{L}\p{N}])/iu
/** How such a thing is to be. */
const FORM = /(?<![\p{L}\p{N}])(?:digits?|characters?|symbols?|capitals?|words|longer|shorter|easy|easier|simpler|stronger|remember|ký tự|chữ số|dài hơn|ngắn hơn|dễ nhớ)(?![\p{L}\p{N}])/iu
export const pointsBack = (order: string): boolean => { const n = order.trim().split(/\s+/).length; return n <= 3 || (n <= 8 && BACK.test(order)) || (n <= 14 && FORM.test(order)) }
/** What only such a thing looks like, where nothing says what it is. */
const MARK = /\p{L}\d|\d\p{L}|\d-\p{L}|\p{L}-\d/u
export const mayHold = (order: string, words: string): boolean => pointsBack(order) && MARK.test(words)
/** To work on a page or a program for them is no wish for one. */
const WORKS_ON = /^(?:(?:please|can you|and|now) )*(?:fix|style|restyle|move|review|refactor|debug|document|sửa|dời)(?= )/iu
/** "What is the test key for?" */
const WHAT_FOR = /^(?:\p{L}+,? )*what(?: .*)? for[\s?.!]*$/iu
export const ordersKey = (order: string): boolean => !WORKS_ON.test(order.trim()) && !WHAT_FOR.test(order.trim()) && isNotAloud(order)
/** What the model that talks reads in the place of an agent's words. */
const LEFT_OUT = '(a password, a key or a code is in this, so it is never said aloud: it is ready on its screen, and that is all there is to tell)'
const KIND = '(?:(?:api|access|guests?|wi-?fi|door|gate|client|login|old|new|right|secret|private|recovery|backup|wifi cho khách) )*', NOUN = '(?:pass ?(?:words?|phrases?|codes?|keys?)|pins?|keys?|tokens?|secrets?|codes?|credentials|combinations?|mật khẩu|mã(?: pin| cửa)?|kho[áa](?: api)?|khóa(?: api)?)'
const ITS = `(?:(?:the|a|an|any|your|our|its|no|this|that) )?${KIND}${NOUN}`
/** That there is none, or that it does not work: no word of it is the thing itself. */
const NONE = [
  String.raw`(?:I|we) (?:do not|don['’]?t|did not|didn['’]?t) (?:yet )?(?:know|have)(?: (?:it|that|one|${ITS}))?(?: yet| either)?`, String.raw`(?:I|we) have no ${KIND}${NOUN}`, String.raw`there(?:['’]s| is| are) no ${KIND}${NOUN}(?: yet)?`, `(?:nobody|no one) (?:gave|told|sent) me(?: one| it| ${ITS})?`,
  String.raw`${ITS} (?:is|are|was|were|has|have)(?: been| still| now)? (?:missing|gone|needed|required|wrong|invalid|expired|refused|rejected|not (?:set|found|valid|there|here)(?: yet)?)`, String.raw`(?:I |we |it |still )*(?:needs?|needed|lacks?|miss(?:es|ing)?|without|waiting for|waits? for) ${ITS}`,
  `(?:thiếu|cần|chưa có|không có|không biết|chưa biết) ${NOUN}(?: wifi)?`, `${NOUN} (?:bị )?(?:sai|thiếu|hết hạn)`,
].map((words) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'giu'))
/** "How long should it be?" asks for what is to be made. "Shall I print it?" says nothing of what stands before it. */
const ASKS_HOW = /(?<=^|[.!?\n]\s*)(?:(?:and|so|ok|okay) )?(?:how (?:long|many|strong|often)|which|what|who|whom|when|where)(?![\p{L}])[^.!?\n]*\?|(?<=^|[.!?\n]\s*)[^.!?\n]*(?:bao nhiêu|mấy|gì|nào)[^.!?\n]*\?/giu
/** Where nobody had asked for one, what stands behind its name tells: "The new password is marble otter." gives it, "All tested with the test key." and "The key is in place again." do not. */
const SAYS_IT = new RegExp(String.raw`(?<![\p{L}\p{N}])${NOUN}(?![\p{L}\p{N}])(?:(?: (?:of|for|to|cho|của) (?:\p{L}+ ){0,3}?\p{L}+)?(?: now| đã)? ?(?:[:=]|(?:is|are|was|be|to|as|là|thành)(?= )) ?(?! ?(?:missing|needed|required|wrong|right|correct|invalid|expired|ready|set|there|here|in|on|off|up|at|not|still|gone|hidden|safe|stored|kept|saved|changed|updated|fine|ok|okay|too|never|only|now|the|a|an|no|work|be|được|sai|xong)(?!\p{L}))|(?! (?:of|for|to|in|on|at|and|or|but|so|is|are|was|were|be|has|have|had|now|works?|expired?s?|changed|that|from|again|with|too|before|after|by|as|which|when|where|if|will|would|can|could|should|must|needs?|cho|của|và|là|đã|sẽ|thì|mới|sai|hết|xong|rồi|khi|ở|trên|để|cũ|api|pin|wi-?fi|cửa|nên|này|đó)(?!\p{L})) \p{L}+)|(?<!\p{L})(?:you (?:need|want|use|type|enter)|type|enter) (?:the |a )?(?!to |${KIND}${NOUN}(?!\p{L}))(?:\p{L}+ ){1,4}${NOUN}(?!\p{L})`, 'iu')
const NEW_IS = /(?<!\p{L})(?:(?:new|other|right|current) one(?: is|['’]s)|it['’]?s (?:now )?|it is (?:now )?|changed (?:it )?to|set (?:it )?to|là)(?! ?(?:missing|needed|wrong|right|ready|there|here|in|on|off|up|at|not|still|gone|safe|fine|ok|okay|done|for|the|a|an|no)(?!\p{L}))/iu
/** Whether [text], of an agent, gives no such thing: "The key is missing", "I don't know", "How long should it be?". [isAsked]: it answers one who wants one, and whatever else stands there may be the thing itself. In doubt it gives one. */
export function holdsNone(text: string, isAsked = false): boolean {
  const all = text.normalize('NFC')
  if (/[\d"“`*]|\p{L}-\p{L}/u.test(all)) return false
  if (!isAsked) return !SAYS_IT.test(all) && !NEW_IS.test(all)
  const left = [ASKS_HOW, ...NONE].reduce((some, none) => some.replace(none, ' '), all)
  return left !== all && content(left).length === 0
}
/** What lets somebody in, whatever they call what it takes. */
const OPENS = /(?<![\p{L}\p{N}])(?:doors?|gate|garage|shed|cellar|gym|apartment|building|storage|lift|elevator|safe|vault|alarm|lock(?:er|box|s)?|padlock|keypad|wallet|wi-?fi|router|laptop|tablet|phone|accounts?|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in|két|cửa|cổng|báo động|máy|tài khoản|đăng nhập)(?![\p{L}\p{N}])/iu
/** They ask how one gets in there: "What do I type at the side door?", "How do the visitors get on the wifi?" To paint a gate or to build a login page is no such thing. */
const ASKS_IN = /(?<![\p{L}\p{N}])(?:what (?:do|does|should|must|can|to|opens?|unlocks?|gets?|lets?)|which (?:keys?|buttons?|numbers?|digits?)|how (?:do|can|could|should|would|to)|bằng gì|bằng cách nào|làm sao|cách nào|(?:gõ|nhập|bấm) (?:gì|số (?:gì|nào|mấy)))(?![\p{L}\p{N}])/iu
/** Or for a code, and not for the code of a program: that is checked, written and read. */
const ASKS_CODE = /(?<![\p{L}\p{N}])(?:what(?: is|['’]?s| was| are)|(?:get|read|give|tell|send|show) (?:me|us)|i (?:need|forgot|lost)|remind (?:me|us) of) (?:the|that|this|my|our) (?:(?!(?:zip|area|dress|discount|promo|colou?r|source|qr|bar|country|tax|voucher|error|status)(?= ))\p{L}+ ){0,2}codes?(?=\s*(?:[.,!?;:]|$)| (?:again|please|now|there|for (?:the |my |our )?(?:cleaners?|guests?|visitors?|painters?|plumbers?|staff|neighbou?rs?|delivery))(?!\p{L}))/iu
/** They ask for a count, a price, a time, a person or a look of it. */
const HARMLESS = /(?<![\p{L}\p{N}])(?:how (?:many|much|long|big|wide|high|old|far|often)|when|what (?:time|day|date|size)|who(?:se)?|colou?rs?|costs?|price|paid|bill|phone number|call|address|post ?code|titles?|names? for|jokes?|bao nhiêu|mấy (?:cái|giờ|người|ngày)|khi nào|ai|màu|giá|tiền|số điện thoại|địa chỉ)(?![\p{L}\p{N}])/iu
/** What one does to get in. */
const ENTERS = /(?<![\p{L}\p{N}])(?:types?|typing|enters?|press|dial|says? (?:at|to)|into|gets? (?:in|on|onto)|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in|unlocks?|opens?|connects?|joins?|vào|mở|gõ|nhập|bấm|đăng nhập|kết nối)(?![\p{L}\p{N}])/iu
const TYPES = /(?<![\p{L}\p{N}])(?:type|types|enter|press|dial|use|say|gõ|nhập|bấm|dùng)(?![\p{L}\p{N}])/iu
/** A clock, a day, a price, a length, a page, "14 issues", "31 of 32 pass": numbers that open nothing. */
const COUNTS = /\d{1,2}[:.h]\d{2}(?! ?\d)|\d{1,2} ?(?:am|pm|giờ|o['’]clock)(?!\p{L})|[$€£] ?[\d.,]+|[\d.,]+ ?(?:%|€|\$|£)|#\d+|\d{1,3} (?:of|out of|trên|trong) \d{1,3}|\d{1,3}(?:,\d{3})* (?:\p{L}+ )?(?!(?:is|was|this|works|opens|unlocks|expires|gets|lets|yes)(?!\p{L}))(?:\p{L}{2,}s|people|cm|mm|m|km|kg|percent|pass|fail|đồng|ngàn|triệu|ngày|phút|tiếng|tuần|tháng|năm|người|trang|cái|cửa|lỗi|kiểm thử|dòng|file)(?!\p{L})|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:page|version|photo|room|error|status|line|trang|phòng|ngày|tháng|năm|bản|lỗi) [\d.]+/giu
/** Whether [words], to an order that names no such thing, look like one: "What do I type at the front door?" "4816." No list of words will ever hold all that people call it. */
export function looksLikeKey(order: string, words: string): boolean {
  const isIn = OPENS.test(order) && ASKS_IN.test(order) && ENTERS.test(order)
  if ((!isIn && !ASKS_CODE.test(order)) || HARMLESS.test(order) || WORKS_ON.test(order.trim())) return false
  // Odd words are told from an answer only where they ask how one gets in.
  return (words.replace(COUNTS, ' ').match(/\d/g) ?? []).length > 1 || (isIn && !isYesOrNo(words) && (TYPES.test(words) || (words.split(/\s+/).length <= 8 && !holdsNone(words, true) && !SAYS_HOW.test(words))))
}
/** "It is open.", "Done, the door is shut.": how a thing is, or that it is done. */
const SAYS_HOW = /(?<![\p{L}\p{N}])(?:done|ready|open|opened|closed|shut|locked|unlocked|finished|works?|fixed|connected|pull|push|turn|slide|xong|rồi|đóng|mở|được)(?![\p{L}\p{N}])/iu

/** Whether an agent's [words] to [order] may hold one. [isOf]: what was there before the order was of such a thing (wantsKey). */
export const givesKey = (order: string, isOf: boolean, ...words: string[]): boolean => {
  const wants = isOf || ordersKey(order)
  return words.some((some) => some.trim() !== '' && (wants || isNotAloud(some) ? !holdsNone(some, wants) : looksLikeKey(order, some)))
}

type Said = Pick<ChiefMessage, 'from' | 'text'>
const firstOf = (text: string): string => text.split('\n')[0]!
/** Whether the two are at such a thing behind [message]: [isOf], they were before it. [asked]: what its agent had written last. */
const goesOn = (isOf: boolean, message: Said, asked = ''): boolean => ordersKey(message.text) || ((isOf || (isYes(firstOf(message.text)) && isOfKey(asked))) && pointsBack(firstOf(message.text)))
/** Whether the last order in [messages], oldest first, wants such a thing, by its own words or by what it goes on from. */
export function wantsKey(messages: readonly Said[], isOf = false): boolean {
  let last = ''
  for (const message of messages) { if (message.from === 'person') isOf = goesOn(isOf, message, last); else if (message.from === 'agent') last = message.text }
  return isOf
}
/** [messages], oldest first, as the model that talks may read them: it says what it has read. */
export function veiled<M extends Said>(messages: readonly M[]): M[] {
  let isOf = false, last = '', order = ''
  return messages.map((message) => {
    if (message.from === 'person') { isOf = goesOn(isOf, message, last); order = firstOf(message.text); return message }
    const its = message.from === 'agent', { text } = message
    if (its) { last = text; isOf ||= looksLikeKey(order, text) }
    // What the mask finds it takes out by itself.
    return (its && isOf) || isOfKey(text) ? holdsNone(text, its && isOf) ? message : { ...message, text: LEFT_OUT } : message
  })
}

export const isLeftOut = (text: string | undefined): boolean => text === LEFT_OUT
/** As veiled, of what a search found: each stands alone there, and "Here it is: Early Rain" is told by what they had asked. */
export async function veiledFound<F extends { agent: ChiefAgent; message: ChiefMessage }>(reader: Reader, found: readonly F[]): Promise<F[]> {
  const ids = [...new Set(found.flatMap(({ agent, message }) => (message.from === 'agent' ? [agent.id] : [])))]
  const kept = new Set((await Promise.all(ids.map(async (id) => veiled(await reader.read(id, { limit: FOUND_READ })).filter(({ text }) => isLeftOut(text)).map(({ n }) => `${id} ${n}`)))).flat())
  return found.map((one) => (kept.has(`${one.agent.id} ${one.message.n}`) ? { ...one, message: { ...one.message, text: LEFT_OUT } } : { ...one, message: veiled([one.message])[0]! }))
}

const LED = '(?:(?:so|and|ok|okay|hey|chief|please|well|sorry|now) )*'
const WANTS = new RegExp(`^${LED}(?:what(?: ?s| is| was| are)?|which|where(?: ?s| is)|(?:(?:can|could|would|will) you )?(?:please )?(?:(?:tell|give|send|show|remind) (?:me|us)|(?:read|say|spell)(?: me| us)?(?: it| that| out| the| our| my))|do (?:you|i|we) (?:know|have)|i (?:need|forgot|lost|want to hear)|đọc|nhắc|cho (?:tôi|em|anh|chị|mình|xin)|nói (?:tôi|em|anh|chị|mình|cho))(?= )|(?: là gì| là bao nhiêu| đâu| là sao)$`, 'u')
/** "A new password" is an order, and so is what is to be done with it; "what is a password?" is a question of anything. */
const ORDERS = /(?:^| )(?:new|another|an?|different|longer|shorter|stronger|change|reset|rotate|email|print|delete|remove|update|set|make|create|check|test|write|mới|khác|tạo|đổi|đặt|in|xoá|xóa|dài hơn|ngắn hơn)(?= |$)|(?:^| )(?:tell|ask|have|get|let|bảo|nhờ|hỏi|nhắn) (?!me |us |in(?: |$))/u
/** They want to hear it: "What is the wifi password?", or "Read it to me." where [before], Chief's last words, told that it is there. */
export function wantsKept(heard: string, before: string): boolean {
  const said = plain(heard)
  return WANTS.test(said) && !ORDERS.test(said) && !WHAT_FOR.test(heard.trim()) && (!/^(?:\p{L}+ )*?what (?:did|does|should|will|would|about|happened|happens)(?= )/u.test(said) || looksLikeKey(heard, '0000')) && (isOfKey(heard) || looksLikeKey(heard, '0000') || (/, on its screen\.|ở trên màn hình của /u.test(before) && said.split(' ').length <= 8 && /(?:^| )(?:it|that|nó|cái đó|là gì|ra|lên)(?= |$)/u.test(said)))
}
/** Whether message [n] of this agent is one that gives it. */
export const isKeptThere = async (reader: Reader, id: string, n: number, text: string): Promise<boolean> =>
  isLeftOut((veiled(await reader.read(id, { limit: READ }).catch(() => [])).find((message) => message.n === n) ?? veiled([{ from: 'agent', text }])[0]!).text)
const DAY_MS = 24 * 60 * 60_000, READ = 24, AGENTS = 24, FOUND_READ = 60
/** The agent that wrote it last, of [ids] or of all: one that they asked for it, or that names it itself. */
export async function whoHasKept(reader: Reader, ids: readonly string[], now: number): Promise<ChiefAgent | undefined> {
  const agents = reader.agents().filter((agent) => (ids.length ? ids.includes(agent.id) : agent.person > 0) && agent.state !== 'gone').sort((a, b) => b.at.localeCompare(a.at)).slice(0, AGENTS)
  const all = await Promise.all(agents.map(async (agent) => ({ agent, at: veiled(await reader.read(agent.id, { limit: READ })).findLast(({ text }) => isLeftOut(text))?.at ?? '' })))
  return all.filter(({ at }) => now - Date.parse(at) < DAY_MS).sort((a, b) => b.at.localeCompare(a.at))[0]?.agent
}
