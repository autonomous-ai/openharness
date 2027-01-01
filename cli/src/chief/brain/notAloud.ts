/**
 * What opens something (a password, a PIN, a key, a token, a code of a door, recovery words) is never said aloud, whoever asks for it: others may be in the
 * room. Its value may be any words ("Sunflower Mill"), and no mask tells these from a title. So it goes by what was asked for and by what the agent wrote
 * round it: where one of the two speaks of such a thing, they hear only that it is there. In doubt it is taken for one: to look at a screen is a small thing.
 */
import { MASK, redact } from '../listen/redact.js'
import { isOfWork } from '../listen/saidSecret.js'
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
  one('pins?') + FOR(DOORS), one('pin (?:codes?|numbers?)'), one('pins?') + FOR('(?:cards?|sim)'), one('(?:sim|card|bank|phone) pins?|puk(?: codes?)?|mã puk|cvv|cvc'),
  one('seed') + ` (?:of|for|to) ${THE}(?:[\\p{L}\\d-]+ ){0,2}wallet(?!\\p{L})`, one('access numbers?|dial-?in numbers?|security (?:question|answer)s?|serial (?:numbers?|keys?)|serial(?= (?:i|we) need| to activate| for(?! the (?:story|magazine)))'),
  one(String.raw`(?:make|create|set up|add) (?:me |us )?(?:a|an|the|another) (?:new )?(?:log-?in|sign-?in)`) + String.raw` for ${THE}(?![^.?!]*(?:page|site|app|form|screen|shop)(?!\p{L}))`, one('(?:(?:ba|bốn|3|4|các|mấy|dãy) )?số (?:ở )?(?:sau|mặt sau|trên)(?: mặt sau)?(?: của)? thẻ'), one('(?:four|five|six|[4-8])[ -]digit pin'),
  // An enamel pin and one on a map are drawn and counted: this one is asked for, changed, or said.
  one(String.raw`(?:what(?: is|['’]?s| was)|forg[eo]t|lost|need|change|reset|remember|(?:tell|give|send|show|read|remind|make|pick|set)(?: me| us)?) (?:of )?(?:the |my |our |your |a )?(?:new )?pin`) + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:is|was|again|please|now)(?!\p{L}))`, one('pin (?:is|was)') + String.raw`:? ?\d`, one(String.raw`(?:two|three|four|five|some|new|\d+) pins?`) + String.raw` (?:for|cho) ${THE}(?:cleaners?|guests?|staff|team|visitors?|painters?|new)(?!\p{L})`,
  one('(?:api|access|private|secret|ssh|gpg|signing|licen[sc]e|encryption|recovery|backup|security|master|auth|authentication|deploy|wi-?fi|network|activation|product|serial|unlock|webhook|admin) keys?') + THINGS,
  one('keys?') + FOR(SERVICES), one(MAKES + '(?:keys?|tokens?|secrets?)') + String.raw`(?=\s*(?:[.,!?;:]|$))`,
  // "The Stripe key": what stands before it is the name of a service, and no key of a keyboard, a song or a table.
  one(String.raw`(?:the|our|my|your) (?!(?:answer|arrow|enter|return|escape|shift|control|option|command|delete|space|tab|home|end|new|old|only|main|first|last|other|right|wrong|same|minor|major|primary|foreign|sort|cache|object|piano|house|car|front|spare|colou?r|design|chart|board|game|bus|blue|red|green|yellow|black|white|gold|silver|brass|big|small|little|long|high|low)(?!\p{L}))[\p{L}\d-]+ (?:key|token)`) + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:is|was|for)(?!\p{L}))`,
  one('(?:api|access|auth|bearer|refresh|session|login|secret|bot|deploy|security) tokens?') + THINGS, one('tokens?') + FOR('(?:api|server|service|account|bots?|app|cloud|login)'),
  one('(?:client|app|api|webhook|shared|signing) secrets?|secret (?:key|code|word|phrase)'),
  one('(?:door|gate|access|entry|security|verification|confirmation|unlock|one-time|2fa|lock|locker|padlock|keypad|garage|wi-?fi|recovery|backup|(?:four|five|six|eight|[4-8])[ -]digit) codes?|(?<!(?:memory|type|thread) )(?:alarm|safe|building) code'),
  '(?<!(?:memory|type|thread) )' + one(`${DOORS}(?:['’]s)? (?:code|combinations?)`), one('codes?|combinations?') + FOR(DOORS), one('locker number(?: code)?'), one('(?:từ|chữ) (?:của|trong|khôi phục)(?: cái)? ví'), one('(?:cho|xin|đọc)(?: (?:xin|tôi|em|anh|chị|mình))* wi-?fi') + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:nhà|khách|đi|nhé|với))`,
  one('(?:what(?: is|[\'’]?s)|(?:give|tell|send)(?: me| us)) (?:the |our |my |your )?(?:guest |office |home )?wi-?fi') + String.raw`(?=\s*(?:[.,!?;:]|$))`, one('which (?:log-?in|sign-?in)') + String.raw`(?! (?:page|screen|form|button|flow|test))`, one(`(?:the |my |our )?(?:alarm|safe|vault|lock|locker|gate|door|keypad|garage|lift|elevator)(?:['’]s)? (?:numbers?|digits)`), one('code') + ' to (?:get in|open|unlock|enter)(?![\\p{L}])',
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
/** "How many passwords are too short?" */
const HOW_MANY = /(?<!\p{L})(?:how many|bao nhiêu(?! là)|mấy (?:cái|mật khẩu|mã))(?!\p{L})/iu
/** "What is the test key for?" */
const WHAT_FOR = /^(?:\p{L}+,? )*what(?: .*)? for[\s?.!]*$/iu
export const ordersKey = (order: string): boolean => !WORKS_ON.test(order.trim()) && !WHAT_FOR.test(order.trim()) && !HOW_MANY.test(order) && isNotAloud(order)
/** What the model that talks reads in the place of an agent's words. */
const LEFT_OUT = '(a password, a key or a code is in this, so it is never said aloud: it is ready on its screen, and that is all there is to tell)'
const KIND = '(?:(?:api|access|guests?|wi-?fi|door|gate|client|login|old|new|right|secret|private|recovery|backup|wifi cho khách) )*', NOUN = '(?:pass ?(?:words?|phrases?|codes?|keys?)|pins?|keys?|tokens?|secrets?|codes?|credentials|combinations?|mật khẩu|mã(?: pin| cửa)?|kho[áa](?: api)?|khóa(?: api)?)'
const ITS = `(?:(?:the|a|an|any|your|our|its|no|this|that) )?${KIND}${NOUN}`
/** That it was changed, set or sent, and nothing more. */
const DONE = ['(?:all |it is |it’s |that is )?(?:done|finished|changed|updated|set|saved|sent|reset)(?= ?(?:[.,!;]|$))', `(?:I|we)(?: have|['’]ve)? (?:changed|updated|reset|set|sent|saved) (?:it|that|${ITS})(?= ?(?:[.,!;]|$))`, `${ITS} (?:is|has been|was) (?:changed|updated|reset|set|sent|saved)(?= ?(?:[.,!;]|$))`, '(?:đã )?(?:xong|đổi|gửi|đặt)(?: rồi| xong)*(?= ?(?:[.,!;]|$))']
/** That there is none, or that it does not work: no word of it is the thing itself. */
const NONE = [
  String.raw`(?:I|we) (?:do not|don['’]?t|did not|didn['’]?t) (?:yet )?(?:know|have)(?: (?:it|that|one|${ITS}))?(?: yet| either)?`, String.raw`(?:I|we) have no ${KIND}${NOUN}`, String.raw`there(?:['’]s| is| are) no ${KIND}${NOUN}(?: yet)?`, `(?:nobody|no one) (?:gave|told|sent) me(?: one| it| ${ITS})?`,
  String.raw`${ITS} (?:is|are|was|were|has|have)(?: been| still| now)? (?:missing|gone|needed|required|wrong|invalid|expired|refused|rejected|not (?:set|found|valid|there|here)(?: yet)?)`, String.raw`(?:I |we |it |still )*(?:needs?|needed|lacks?|miss(?:es|ing)?|without|waiting for|waits? for) ${ITS}`,
  ...DONE,
  `(?:thiếu|cần|chưa có|không có|không biết|chưa biết) ${NOUN}(?: wifi)?`, `${NOUN} (?:bị )?(?:sai|thiếu|hết hạn)`,
].map((words) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'giu'))
/** "Done.", "I changed the password.", to an order about one. */
export const isJustDone = (text: string): boolean => text.trim() !== '' && content(DONE.reduce((left, one) => left.replace(new RegExp(one, 'giu'), ' '), text.normalize('NFC'))).length === 0 && !/[\d"“`*]/u.test(text)
/** "How long should it be?" asks for what is to be made. "Shall I print it?" says nothing of what stands before it. */
const ASKS_HOW = /(?<=^|[.!?\n]\s*)(?:(?:and|so|ok|okay) )?(?:how (?:long|many|strong|often)|which|what|who|whom|when|where)(?![\p{L}])[^.!?\n]*\?|(?<=^|[.!?\n]\s*)[^.!?\n]*(?:bao nhiêu|mấy|gì|nào)[^.!?\n]*\?/giu
/** Where nobody had asked for one, what stands behind its name tells: "The new password is marble otter." gives it, "All tested with the test key." and "The key is in place again." do not. */
const SAYS_IT = new RegExp(String.raw`(?<![\p{L}\p{N}])${NOUN}(?![\p{L}\p{N}])(?:(?: (?:of|for|to|cho|của) (?:\p{L}+ ){0,3}?\p{L}+)?(?: now| đã)? ?(?:[:=]|(?:is|are|was|be|to|as|là|thành)(?= )) ?(?! ?(?:missing|needed|required|wrong|right|correct|invalid|expired|ready|set|there|here|in|on|off|up|at|not|still|gone|hidden|safe|stored|kept|saved|changed|updated|fine|ok|okay|too|never|only|now|the|a|an|no|work|be|được|sai|xong)(?!\p{L}))|(?! (?:of|for|to|in|on|at|and|or|but|so|is|are|was|were|be|has|have|had|now|works?|expired?s?|changed|that|from|again|with|too|before|after|by|as|which|when|where|if|will|would|can|could|should|must|needs?|cho|của|và|là|đã|sẽ|thì|mới|sai|hết|xong|rồi|khi|ở|trên|để|cũ|api|pin|wi-?fi|cửa|nên|này|đó)(?!\p{L})) \p{L}+)|(?<!\p{L})(?:you (?:need|want|use|type|enter)|type|enter) (?:the |a )?(?!to |${KIND}${NOUN}(?!\p{L}))(?:\p{L}+ ){1,4}${NOUN}(?!\p{L})`, 'iu')
const NEW_IS = /(?<!\p{L})(?:(?:new|other|right|current) one(?: is|['’]s)|(?:it['’]s|it is) (?:now )?|changed (?:it )?to|set (?:it )?to|là(?!\p{L}))(?! ?(?:missing|needed|wrong|right|ready|there|here|in|on|off|up|at|not|still|gone|safe|fine|ok|okay|done|changed|updated|set|reset|saved|sent|for|the|a|an|no)(?!\p{L}))/iu
/** Whether [text], of an agent, gives no such thing: "The key is missing", "I don't know", "How long should it be?". [isAsked]: it answers one who wants one, and whatever else stands there may be the thing itself. In doubt it gives one. */
export function holdsNone(text: string, isAsked = false): boolean {
  const all = text.normalize('NFC')
  if (/[\d"“`*]|\p{L}-\p{L}/u.test(all)) return false
  if (!isAsked) return !SAYS_IT.test(all) && !NEW_IS.test(all)
  const left = [ASKS_HOW, ...NONE].reduce((some, none) => some.replace(none, ' '), all)
  return left !== all && content(left).length === 0
}
/** All that such a thing opens, or is called. One of these in what was asked is enough: no list will ever hold every way to ask. */
// What people who write programs or play music call so opens nothing.
const TOPIC = /(?<![\p{L}\p{N}])(?:pass ?(?:words?|codes?|phrases?|keys?)|pins?|puk|codes?|(?<!(?:primary|foreign|sort|sorting|cache|object) )keys?(?! (?:(?:is|was) (?:the|that|this|our) (?:song|tune|piece)|of (?:the|a|that) (?:table|song|tune|list|chart)|[^.?!]*sort(?:s|ed|ing)?(?!\p{L})))|seed|log(?:s|ging)?[ -]?in|sign(?:s|ing)?[ -]?in|wi-?fi|router|doors?|gates?|garage|shed|cellar|gym|storage|lift|elevator|building|safe|vault|cash ?box|till|alarm|lock(?:er|box|s)?|padlock|keypad|wallet|accounts?|(?<!(?:gift|birthday|greeting|score) )cards?|sim|mật khẩu|mã|kho[áa]|khóa|đăng nhập|két|cửa|cổng|báo động|tài khoản|ví|thẻ(?! quà))(?![\p{L}\p{N}])/iu
/** "What does the painter need to get in?", with no door named. */
const INTO = /(?<![\p{L}\p{N}])(?:(?:need|needs|use|uses|have|take|takes) to (?:get|log|sign) in|(?:vào|mở) (?:nhà|văn phòng|kho|phòng|tiệm) (?:ban đêm|bằng gì|kiểu gì|làm sao))(?![\p{L}\p{N}])/iu
/** They want to be told something: nothing is to be made, painted or looked after, and no "check the code". */
const WANTS_IT = /\?\s*$| (?:gì|mấy|nào|bao nhiêu)[\s.!]*$|^(?:(?:please|can you|could you|and|so|now) )*(?:the|my|our|mã|pin|số|kho[áa]|khóa|what|which|how|has|did|get|read|find(?: out)?|look up|tell|give|show|send|remind|i need|press|enter|type|keys? (?:for|to)|codes?|wi-?fi|bấm|gõ|nhập|cho|đọc|tìm|xem|hỏi|làm sao|nhắc)(?= |[.!]?$)|(?<=,) please/iu
/** "Is the door locked?" wants a yes or a no, and a few words behind one are no odd ones. */
const YES_OR_NO = /^(?:(?:and|so) )*(?:is|are|was|were|did|does|do|has|have|can|could|will|should)(?= )/iu
/** A count, a price, a time, or the number of something that opens nothing. */
const HARMLESS = /(?<![\p{L}\p{N}])(?:how (?:many|much|long|big|wide|high|old|far|often)|when (?:is|are|was|does|do|did|will)|what (?:time|day|date|size|year)|(?:which|what) (?:\p{L}+ )?(?:branch|layout|song|tune|line(?! do (?:i|we|they) ))|buttons? says?|nút [^.?!]*ghi|count|costs?|price|paid|bill|ports?|version|phone number|address|(?:post|zip|area|error|status|discount|promo|source|qr|bar|country|tax|voucher) ?codes?|bao nhiêu (?:cái|mật khẩu|mã|người|thẻ|cửa|tiền)|mấy (?:cái|giờ|người|ngày)|khi nào|giá|tiền|số điện thoại|địa chỉ|mã (?:giảm|vạch|bưu|vùng))(?![\p{L}\p{N}])/iu
/** Who it is, what colour, what it is called: a few words are the answer, and a number is none. "Who" of the one who cleans, and in a second part ("What do I type, and who else knows it?"), asks for more. */
const WANTS_NAME = new RegExp([
  String.raw`^(?!.*(?<!\p{L})(?:what|how|where|which)(?!\p{L}))(?!.*\p{L},? (?:and|or) who)(?:.*(?<!(?<!\p{L})(?:one|ones|those|them|people|person|somebody|someone|anybody|anyone|everybody|everyone|child|children|kids?|nurse|guy|guest|boy|girl|lady|(?:\p{L}*)(?:man|men|woman|women|er|ers|or|ist))) )?who(?:se)?(?!\p{L})`,
  String.raw`^(?:(?:find|get me|name) the (?:person|man|woman|one)|which (?:of (?:them|us|these|those)|agent|person)(?: is the one)?) who(?!\p{L})|^which (?:agent|person|one of (?:them|us))(?!\p{L})`,
  String.raw`^(?!.*(?<!\p{L})(?:gì|mấy|bao nhiêu|số nào|thế nào|sao)(?!\p{L}))(?:.*(?<!(?:có|nếu|khi|lúc|hễ) )(?<!\p{L}))?ai(?! (?:đó|hỏi|gọi|tới|đến|cần)(?!\p{L}))(?!\p{L})`,
  String.raw`(?<!\p{L})(?:colou?rs?|made of|titles?|names? (?:for|of)|màu)(?!\p{L})`, String.raw`(?<!\p{L})called[\s?.!]*$`,
].join('|'), 'iu')
/** "When does it open, and with which number?" asks for two things, and the harmless one frees only itself. */
const SECOND = /[,;.?!]? +(?=(?:and|or|và|hay|rồi) (?:with |by |at |then |bằng )?(?:what|which|how|where|when|who|bấm|gõ|nhập|mã|số|dùng)(?!\p{L}))/iu
const isAll = (asked: string, ...kinds: RegExp[]): boolean => asked.split(SECOND).every((part) => kinds.some((kind) => kind.test(part.replace(/^(?:and|or|và|hay|rồi) /iu, ''))))
const isHarmless = (asked: string): boolean => isAll(asked, HARMLESS), wantsName = (asked: string): boolean => isAll(asked, WANTS_NAME, HARMLESS) && WANTS_NAME.test(asked)
/** How one gets in, or what the code is: "What do I type at the side door?", "Get me the code for the cleaners." */
const ASKS_IN = /(?<![\p{L}\p{N}])(?:what (?:do|does|should|must|can|to|i|we|they|opens?|unlocks?|gets?|lets?)|which (?:keys?|buttons?|numbers?|digits?)|how (?:do|can|could|should|would|to|i|we|you|they)|bằng gì|kiểu gì|thế nào|ra sao|bằng cách nào|làm sao|cách nào|(?:gõ|nhập|bấm) (?:gì|số (?:gì|nào|mấy)))(?![\p{L}\p{N}])/iu
const ENTERS = /(?<![\p{L}\p{N}])(?:types?|typing|enters?|press|dial|says? (?:at|to)|into|gets? (?:in|on|onto)|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in|unlocks?|opens?|(?:switch|turn)(?:es|s)? (?:off|on)|tắt|connects?|joins?|vào|mở|gõ|nhập|bấm|đăng nhập|kết nối)(?![\p{L}\p{N}])/iu
const ASKS_CODE = /(?<![\p{L}\p{N}])(?:what(?: is|['’]?s| was| are)|(?:get|read|give|tell|send|show) (?:me|us)|i (?:need|forgot|lost)) (?:the|that|my|our) (?:(?!(?:source|error|status)(?= ))\p{L}+ ){0,2}codes?(?=\s*(?:[.,!?;:]|$)| (?:again|please|now|there)(?!\p{L}))/iu
const asksIn = (heard: string): boolean => !isAll(heard, HARMLESS, WANTS_NAME) && (INTO.test(heard) || ASKS_CODE.test(heard) || (TOPIC.test(heard) && ASKS_IN.test(heard) && ENTERS.test(heard)))
/** "What do I press?" */
const KEYS_IN = /(?<![\p{L}\p{N}])(?:(?:what|which (?:numbers?|digits|keys?|buttons?)) (?:do|does|should|must|to)(?: [\p{L}'’]+){0,3} (?:type|press|dial|enter|key in|punch in)|(?:bấm|gõ|nhập) (?:gì|số (?:gì|nào|mấy)))(?![\p{L}\p{N}])/iu
const TYPES = /(?<![\p{L}\p{N}])(?:type|types|enter|press|dial|use|say|gõ|nhập|bấm|dùng)(?![\p{L}\p{N}])/iu
/** "Type 7314 and press the star.", "star 4906 hash": that opens something, whatever was asked. */
const KEYPAD = /(?<![\p{L}\p{N}])(?:type|types|enter|press|dial|key in|punch in|gõ|nhập|bấm)(?: (?:in|the|code|số|mã))* (?:\d[ -]?){4,}(?![\p{L}\d])|(?<!\p{L})(?:star|hash|pound|asterisk|sao|thăng)(?!\p{L})[^.?!]{0,12}\d{3,}|\d{3,}[^.?!]{0,8}(?<!\p{L})(?:star|hash|sao|thăng)(?!\p{L})/iu
/** A clock, a day, a price, a length, a page, "14 issues", "31 of 32 pass": a number with what it counts opens nothing. */
const COUNTS = /(?:as|commit|at) (?=[a-f]*\d)[0-9a-f]{7,12}(?![\p{L}\d])|\d{1,2}[:.h]\d{2}(?! ?\d)|\d{1,2} ?(?:am|pm|giờ|o['’]clock)(?!\p{L})|[$€£] ?[\d.,]+|[\d.,]+ ?(?:%|€|\$|£)|#\d+|\d{1,3} (?:of|out of|trên|trong) \d{1,3}|\d{1,3}(?:,\d{3})* (?:\p{L}+ )?(?!(?:is|was|this|works|opens|unlocks|expires|gets|lets|yes)(?!\p{L}))(?:\p{L}{2,}s|people|cm|mm|m|km|kg|percent|pass|fail|passed|failed|skipped|green|red|euro|đồng|ngàn|triệu|ngày|phút|tiếng|tuần|tháng|năm|người|trang|cái|cửa|lỗi|kiểm thử|dòng|file)(?!\p{L})|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:page|port|build|commit|version|photo|room|error|status|lines?|returns|trả về|dòng|trang|phòng|ngày|tháng|năm|bản|lỗi) [\d.]+/giu
const LEAD = /^(?:(?:here (?:it is|you go)|it is|it['’]s|they are|that is|the (?:code|number|numbers|pin|login|word|words|combination) (?:is|are)|yes|no|done|sure|ok|okay|got it|right|all right|understood|là|có|đây|nó là)[,.:!]? ?)+/iu
/** What a sentence has and a made-up word has not: "Dark green, and the handle is brass." */
const SENTENCE = /(?<![\p{L}\p{N}])(?:the|is|are|was|were|has|have|had|be|of|on|at|by|with|for|to|from|because|not|in|an?|it|they|we|i|you|nearly|soon|still|later|today|tomorrow|now|done|ready|open|opened|closed|shut|locked|unlocked|finished|works?|fixed|connected|pull|push|turn|slide|là|của|ở|đang|đã|chưa|cho|với|vẫn|xong|rồi|đóng|mở|được)(?![\p{L}\p{N}])/iu
/** Whether [words], to an order that names no such thing for sure, are one by their shape: a number that counts nothing, or a few odd words. */
export function looksLikeKey(order: string, words: string): boolean {
  const asked = order.trim(), said = words.trim().replace(LEAD, '')
  if (isHarmless(asked) || WORKS_ON.test(asked)) return false
  if (KEYPAD.test(words)) return true
  const bare = words.replace(COUNTS, ' '), digits = (bare.match(/\d/g) ?? []).length
  if (digits > 2 && KEYS_IN.test(asked)) return true
  if (!INTO.test(asked) && !(TOPIC.test(asked) && WANTS_IT.test(asked))) return false
  return digits > 2 || (digits > 0 && !/\p{L}/u.test(said)) || (TYPES.test(words) && asksIn(asked)) || (!YES_OR_NO.test(asked) && !wantsName(asked) && bare === words && !isYesOrNo(words) && said.split(/\s+/).length <= 8 && !SENTENCE.test(said) && !holdsNone(words, true))
}
/** Whether an agent's [words] to [order] may hold one. [isOf]: what was there before the order was of such a thing (wantsKey). */
export const givesKey = (order: string, isOf: boolean, ...words: string[]): boolean => {
  const wants = isOf || ordersKey(order)
  return words.some((some) => some.trim() !== '' && (wants || isNotAloud(some) ? !holdsNone(some, wants) : looksLikeKey(order, some)))
}

const ODD_WORDS = 8
/** They want the words that they or somebody of theirs has to say, give or show: "Which word do they use at the school?", "What do I tell the man downstairs?" What an agent, a test or a customer said is news. */
const FOR_WORDS = new RegExp([
  String.raw`(?:which|what) (?:\p{L}+ )?(?:words?|phrase|saying|numbers?) (?:do|does|did|should|must|can|to|they|he|she|i|we|goes|gets?|lets?|opens?|brings?|wakes?|stops?)(?!\p{L})(?! (?:\p{L}+ ){1,3}?(?:spell|spelt|spelled|misspell|misspelled|write|wrote|repeat|use most|mean|change|count|skip)(?!\p{L}))`,
  String.raw`(?:the|her|his|their|our|my|that) word (?:for (?:the|my|our|his|her|their|tonight|today)|(?:that )?(?:the|they|he|she|my|our|his|her) \p{L}+(?: \p{L}+)? (?:wants?|needs?|uses?|asks?|waits?)|(?:that )?(?:they|he|she) (?:wants?|needs?|uses?|asks?|waits?)|that (?:gets?|lets?|opens?|brings?))`,
  String.raw`(?:the|a|her|his|their|our|my) (?:\p{L}+ )?(?:phrase|code ?word|watch ?word)`, String.raw`(?:the|a|her|his|their|our|my) (?:magic|secret|agreed|right|family|school) words?`,
  String.raw`what (?:do|should|must|can|could|shall|would) (?:i|we) (?:have to |need to |\p{L}+ly )?(?:say|tell|answer|reply|give|show|read out|call out)`, String.raw`how (?:do|should|must|can) (?:i|we) (?:answer|reply)`, String.raw`what (?:do|does|should|must) (?:my|our) \p{L}+ (?:have to |need to )?(?:tell|(?:say|answer|reply) (?:to|when|if|at))`, String.raw`what (?:i|we) (?:have to |must |should )?(?:say|tell|answer|reply) (?:to|when|if|at)`, String.raw`(?:reply|answer) (?:when|if) (?:they|he|she|somebody|someone)`, String.raw`(?:what['’]s|what (?:is|was)) the word (?:at|for|we|they|that|to)`, String.raw`what (?:am i|are we|have i|have we) (?:supposed to|meant to|got to|to) (?:say|tell|answer|reply|give|show|read out|call out)`, 'what to (?:say|tell|answer|reply)',
  String.raw`what (?:do|does) (?:[\p{L}'’]+ ){1,12}?(?:(?:want|need|wait|expect|like)s? (?:me |us |them )?(?:to hear|to say|for (?:me|us) to say)|say (?:to (?:get|collect|enter|open|be|pass)|so that|when (?:she|he|they) (?:picks?|collects?|comes?|calls?)))`,
  String.raw`(?:thì|phải|cần)(?: mình| tôi| em| con)? (?:nói|đọc|đáp|trả lời|thưa|xưng|đưa) (?:gì|sao|thế nào|ra sao|câu (?:gì|nào)|từ (?:gì|nào)|số (?:gì|nào))`, String.raw`(?<=^|(?:mình|tôi|em|con|phải|cần|nên|thì) )(?:nói|đọc|đáp|trả lời|thưa|xưng) (?:gì|sao|thế nào|ra sao|câu (?:gì|nào)|từ (?:gì|nào)|số (?:gì|nào)) (?:để|với|cho|khi|lúc)`,
  String.raw`(?:đưa|nói|đọc) (?:từ|câu|số|chữ) (?:nào|gì)`, String.raw`(?:từ|câu|cụm từ) (?:nào|gì) (?:để|thì)`, String.raw`(?:muốn|cần) nghe (?:câu|từ)`, String.raw`muốn (?:mình|tôi|em|con) (?:nói|đọc|đáp) (?:gì|câu|từ)`, String.raw`(?:từ|câu)(?: nói)? để (?:vào|qua|nhận|lấy|đón|mở)`, 'từ hẹn', 'mật ngữ|ám hiệu|câu thần chú',
].map((words) => `(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`).join('|'), 'iu')
/** What a page, a program or a text of theirs is to say is work of an agent, and nobody is let in with it. */
const ON_A_THING = /(?<!\p{L})(?:git|commits?|releases?|functions?|arguments?|api|logs?|load time|pages?|screens?|buttons?|headlines?|titles?|captions?|slides?|lists?|readme|e-?mails?|trang|nút|tiêu đề|hàm|màn hình)(?!\p{L})/iu
/** "Make it longer", "find me another one": the same, in another shape. "Merge that" is work. */
const ANOTHER = /^(?:(?:and|now|please|ok|okay|so) )*(?:another(?: one| word)?[\s.!?]*$|(?:make|give|find|pick|take|use|try|get|read|say|repeat|spell|làm|đổi|cho|tìm|đọc|nói|lấy) (?:me |us |tôi |mình )?(?:it|that|another|one|nó|cái khác|câu khác|từ khác|lại)(?!\p{L})(?! (?:on|to (?!me|us)|in|into|onto|from|off|up|down|live)(?!\p{L})))/iu
/** What they said themselves stands behind an order that Chief has worded anew. */
const ALOUD = /What I said aloud to Chief: "([^]*)"/u
/** What is asked for words behind [order], where [was] was asked before it: "Make it longer" is of the same. */
const askedWords = (was: string | undefined, text: string): string | undefined => {
  const order = firstOf(text), said = ALOUD.exec(text)?.[1] ?? '', its = [order, said].find((one) => FOR_WORDS.test(one) && !ON_A_THING.test(one) && !HOW_MANY.test(one) && !WORKS_ON.test(one.trim()))
  return its ?? (was !== undefined && (ANOTHER.test(order) || (FORM.test(order) && order.trim().split(/\s+/).length <= ODD_WORDS)) ? `${was} ${order}` : undefined)
}
/** The question for words that the last of [messages], oldest first, is or goes on from; none where it asks for something else. */
export const wordsAsked = (messages: readonly Said[]): string | undefined => messages.reduce<string | undefined>((was, { from, text }) => (from === 'person' ? askedWords(was, text) : was), undefined)
/** "On it.", "Waiting for the school.", "Nothing found.": nothing is there yet, or at all. */
const STARTS = /^(?:(?:will do|on it|one moment|looking|searching|checking|working on it|got it|understood|noted|đang tìm|rõ rồi|đã hiểu|vâng|dạ)[\s.!,…]*)+$|^(?:waiting (?:for|on)|(?:looking|searching|checking|reading|asking|going|working) (?:for|at|in|on|up|through|the|my|your|their|her|his)|nothing|none|no (?:idea|word|words|phrase|answer|reply|luck|such|one)|không (?:có|thấy|tìm|biết|ai)|chưa|đợi|chờ|đang)(?!\p{L})|(?<!\p{L})(?:none|nothing|to check(?: first)?)[\s.!]*$/iu
/** What a whole sentence has, and words to be said have not. */
const TELLS = /(?<![\p{L}\p{N}])(?:is|are|was|were|has|have|had|be|been|it|they|we|i|not|nearly|soon|still|later|today|tomorrow|now|done|ready|finished|works?|fixed|là|đang|đã|chưa|vẫn|xong|rồi|được)(?![\p{L}\p{N}])/iu
/** Whether [text] is a number that counts nothing, or a few odd words: a title looks so, and so does what somebody has to say to be let in. */
export function isOdd(text: string): boolean {
  const said = text.trim().replace(LEAD, ''), bare = text.replace(COUNTS, ' '), digits = (bare.match(/\d/g) ?? []).length
  if (said === '' || STARTS.test(text.trim()) || said.split(/\s+/).length > ODD_WORDS) return false
  return digits > 2 || (digits > 0 && !/\p{L}/u.test(said)) || (bare === text && !isYesOrNo(text) && !TELLS.test(said) && !holdsNone(text, true))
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
/** How many messages are read for that: an order further back tells of its answer, too. */
export const VEILED_BY = 20
/** [messages], oldest first, as the model that talks may read them: it says what it has read. */
export function veiled<M extends Said>(messages: readonly M[]): M[] {
  let isOf = false, last = '', order = '', asked: string | undefined
  return messages.map((message) => {
    if (message.from === 'person') { isOf = goesOn(isOf, message, last); order = firstOf(message.text); asked = askedWords(asked, message.text); return message }
    const its = message.from === 'agent', { text } = message
    if (its) { last = text; isOf ||= looksLikeKey(order, text) }
    // What the mask finds it takes out by itself.
    // What only a model can tell, and may have told them (opens.ts), is not for the one that talks.
    if (its && asked !== undefined && isOdd(text)) return { ...message, text: LEFT_OUT }
    return (its && isOf) || isOfKey(text) ? holdsNone(text, its && isOf) ? message : { ...message, text: LEFT_OUT } : message
  })
}

/** What stands before the thing itself in an answer: "Done: …", "Here it is: …", "I picked …", "The new one is …". */
const GAVE = /^\s*(?:[-*>]\s+)?(?:dạ,? )?(?:(?:done|sure|ok|okay|yes|got it|generated|new|here (?:it is|you go|['’]s one)|xong|đây)(?: ạ)?\s?[:,]\s*(?:it is |it['’]s )?|(?:i|we)(?:['’]ve| have)? (?:picked|chose|made|took|used|went with) (?:it |you )?|(?:tôi|em|mình) (?:chọn|lấy|đặt)(?: là)? |nó là )/iu
const WENT = /(?:ed|ing)\s*$/iu
/** Whether [said], of an answer to one who wants it, is the thing itself and no word of what was done, or of how things are ("Router down.", "Anna said no."). */
const isIt = (said: string, /** What stands before it says that it was chosen. */ isChosen = false): boolean => {
  const all = said.replace(/[*_"“”`]/g, '').trim(), bare = all.replace(/^dạ,? /iu, '').replace(LEAD, '').replace(/ (?:now|nhé|ạ)$/iu, '')
  if (bare === '' || WENT.test(bare) || isJustDone(bare)) return false
  if (IN_DIGITS.test(bare) || IN_WORDS.test(bare)) return isOdd(bare) || !TELLS.test(bare)
  return !/^no \p{L}/iu.test(all) && !(isChosen ? isOfWork(bare.split(/\s/, 1)[0]!, true) : isOfWork(bare)) && isOdd(bare)
}
/** Three digits and more, or their words, with which it begins: "7419 from now on", "seven four one nine". */
const IN_DIGITS = /^\d(?:[ -]?\d){2,}(?![\d%]| ?(?:tests?|files?|lines?|cards?|rows?|ms|px|kb|mb|gb)(?!\p{L}))/iu
const IN_WORDS = /^(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|không|một|hai|ba|bốn|năm|sáu|bảy|tám|chín)(?!\p{L})[ ,-]*){3,}/iu
/** "New code 7419, old one is off.": digits behind what they are, or what is done with them. */
const CODE_IN = /(?<=(?<!\p{L})(?:(?<!(?:error|exit|status) )code|pin|mã|mã mới|press|dial|enter|type|bấm|nhập|gõ) )\d(?:[ -]?\d){2,7}(?![\d%])/giu
const CHOSEN = /(?:picked|chose|used|went with|new one|right one|chọn|đặt)/iu
/** "It is on the card." is of what stands before it. */
const OF_THAT = /^\s*(?:it|nó)(?!\p{L})/iu
/** [messages], oldest first, for a model that thinks over all that agents write: it has to hear what was done, so only what is the thing itself goes. What names it is
 *  masked already, wherever it stands (listen/saidSecret.ts). An answer names nothing ("Here it is: marble otter"), so what was asked before it tells. */
export function withoutKept<M extends Said>(messages: readonly M[]): M[] {
  const open = veiled(messages)
  // Two at most behind what they said last: "Flyer draft." looks like one, and what comes after it is the news of hours.
  let left = 0
  return messages.map((message, i) => {
    if (message.from === 'person') { left = 2; return message }
    if (message.from !== 'agent' || !left || !isLeftOut(open[i]!.text) || STARTS.test(message.text.trim())) return message
    // First what its name tells: "Username anna, password marble otter" without "anna" had nothing left to know the password by.
    const named = redact(message.text), said = named.split(/(?<=[.!?])(?=\s)|(?=\n)/u), isAlone = said.filter((one) => one.trim() && !one.trim().endsWith('?') && !isJustDone(one) && !OF_THAT.test(one)).length === 1
    const text = said.map((one) => {
      // What it asks is no answer.
      if (one.trim().endsWith('?') || one.includes(MASK)) return one
      const inDigits = one.replace(CODE_IN, MASK)
      if (inDigits !== one) return inDigits
      const by = (GAVE.exec(one) ?? NEW_IS.exec(one)), from = by ? by.index + by[0].length : isAlone ? 0 : -1
      if (from < 0) return one
      const [, space = '', its = ''] = /^([\s*_"“`]*)([^,;.!?\n]*)/u.exec(one.slice(from)) ?? []
      // "Updated: router, guest card, door sign."
      const isList = /^,(?!\s*(?:and|it|so|but|which|on|in|at|as|for|và|đã|ở|trên)(?!\p{L}))[^,.!?\n]*,/iu.test(one.slice(from + space.length + its.length))
      return isIt(its, by !== null && CHOSEN.test(by[0])) && !isList ? `${one.slice(0, from)}${space}${MASK}${one.slice(from + space.length + its.length)}` : one
    }).join('')
    if (text !== message.text) left--
    return text === message.text ? message : { ...message, text }
  })
}

export const isLeftOut = (text: string | undefined): boolean => text === LEFT_OUT
/** As withoutKept, of what a search found. */
export async function foundWithoutKept<F extends { agent: ChiefAgent; message: ChiefMessage }>(reader: Reader, found: readonly F[]): Promise<F[]> {
  return await Promise.all(found.map(async (one) => {
    const { agent: { id }, message } = one, its = withoutKept(await reader.read(id, { before: message.n + 1, limit: VEILED_BY })).find(({ n }) => n === message.n)
    return its ? { ...one, message: { ...message, text: its.text } } : one
  }))
}
/** As veiled, of what a search found: each stands alone there, and "Here it is: Early Rain" is told by what they had asked. */
export async function veiledFound<F extends { agent: ChiefAgent; message: ChiefMessage }>(reader: Reader, found: readonly F[]): Promise<F[]> {
  const ids = [...new Set(found.flatMap(({ agent, message }) => (message.from === 'agent' ? [agent.id] : [])))]
  const kept = new Set((await Promise.all(ids.map(async (id) => veiled(await reader.read(id, { limit: READ })).filter(({ text }) => isLeftOut(text)).map(({ n }) => `${id} ${n}`)))).flat())
  return found.map((one) => (kept.has(`${one.agent.id} ${one.message.n}`) ? { ...one, message: { ...one.message, text: LEFT_OUT } } : { ...one, message: veiled([one.message])[0]! }))
}

const LED = '(?:(?:so|and|ok|okay|hey|chief|please|well|sorry|now) )*'
const WANTS = new RegExp(`^${LED}(?:what(?: ?s| is| was| are)?|which|where(?: ?s| is)|(?:(?:can|could|would|will) you )?(?:please )?(?:(?:tell|give|send|show|remind) (?:me|us)|(?:read|say|spell)(?: me| us)?(?: it| that| out| the| our| my))|do (?:you|i|we) (?:know|have)|i (?:need|forgot|lost|want to hear)|đọc|nhắc|cho (?:tôi|em|anh|chị|mình|xin)|nói (?:tôi|em|anh|chị|mình|cho))(?= )|(?: là gì| là bao nhiêu| đâu| là sao)$`, 'u')
/** "A new password" is an order, and so is what is to be done with it; "what is a password?" is a question of anything. */
const ORDERS = /(?:^| )(?:new|another|an?|different|longer|shorter|stronger|change|reset|rotate|email|print|delete|remove|update|set|make|create|check|test|write|mới|khác|tạo|đổi|đặt|in|xoá|xóa|dài hơn|ngắn hơn)(?= |$)|(?:^| )(?:tell|ask|have|get|let|bảo|nhờ|hỏi|nhắn) (?!me |us |in(?: |$))/u
const KEPT_BEFORE = /on its screen\.|ở trên màn hình của /u
/** Of what was told to be there: "Read it to me.", "What do I type?", "What are the numbers?" */
const OF_IT = /(?:^| )(?:it|that|nó|cái đó|là gì|ra|lên|(?:i|we|they) (?:type|enter|press|dial|say|use)|(?:the|which|what) (?:numbers?|digits|codes?|words?|letters)|(?:bấm|gõ|nhập) (?:gì|số gì|số nào)|mã|số)(?= |$)/u
const OTHERS = /(?:^| )(?:time|day|date|page|colou?r)(?= |$)/u
/** Whether [one] says that it is there, and on which screen. */
export const saysKept = (one: string): boolean => /(?<!\p{L})on (?:its|the|that) (?:own )?screen|trên màn hình/iu.test(one)
export const hasLeftOut = (text: string): boolean => text.includes(LEFT_OUT)
/** They want to hear it: "What is the wifi password?", or "Read it to me." where [before], Chief's last words, told that it is there. */
export function wantsKept(heard: string, before: string): boolean {
  const said = plain(heard)
  return (WANTS.test(said) || (KEPT_BEFORE.test(before) && /(?:^| )(?:số gì|số nào|gì|là mấy)$/u.test(said))) && !ORDERS.test(said) && !(KEPT_BEFORE.test(before) && OTHERS.test(said)) && !WHAT_FOR.test(heard.trim()) && (!/^(?:\p{L}+ )*?what (?:did|does|should|will|would|about|happened|happens)(?= )/u.test(said) || asksIn(heard)) && (isOfKey(heard) || asksIn(heard) || (KEPT_BEFORE.test(before) && said.split(' ').length <= 8 && OF_IT.test(said)))
}
/** Whether message [n] of this agent is one that gives it. */
export const isKeptThere = async (reader: Reader, id: string, n: number, text: string): Promise<boolean> =>
  isLeftOut((veiled(await reader.read(id, { limit: READ }).catch(() => [])).find((message) => message.n === n) ?? veiled([{ from: 'agent', text }])[0]!).text)
const DAY_MS = 24 * 60 * 60_000, AGENTS = 24, READ = 60
/** The agent that wrote it last, of [ids] or of all: one that they asked for it, or that names it itself. */
export async function whoHasKept(reader: Reader, ids: readonly string[], now: number): Promise<ChiefAgent | undefined> {
  const agents = reader.agents().filter((agent) => (ids.length ? ids.includes(agent.id) : agent.person > 0) && agent.state !== 'gone').sort((a, b) => b.at.localeCompare(a.at)).slice(0, AGENTS)
  const all = await Promise.all(agents.map(async (agent) => ({ agent, at: veiled(await reader.read(agent.id, { limit: READ })).findLast(({ text }) => isLeftOut(text))?.at ?? '' })))
  return all.filter(({ at }) => now - Date.parse(at) < DAY_MS).sort((a, b) => b.at.localeCompare(a.at))[0]?.agent
}
