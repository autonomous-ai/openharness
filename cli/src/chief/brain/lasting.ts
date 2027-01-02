/**
 * What cannot be taken back: what deletes, pays, publishes, writes to people outside, gives access or turns off what protects. It needs a second, fresh yes, and is never asked of
 * two agents at once. It goes by the effect that is told, and inspects no command: an ordinary merge or push is none, and one that is said to go live is.
 */
import type { Decision } from '../types.js'
import { content, NO_OPTION, plain } from './heard.js'
import { sentences } from './speech.js'

export type Lasting = 'delete' | 'pay' | 'publish' | 'write' | 'access' | 'guard'

const THINGS = '(?:photos?|pictures?|images?|videos|files?|folders?|data|database|tables|records?|recordings?|history|backups?|accounts?|users?|customers?|messages?|mails?|emails?|drafts?|notes|documents?|posts?|pages?|sites?|website|branch(?:es)?|logs?|repo|repository|orders|everything|all of (?:it|them)|signs?|disk|drive|trash|bin|inbox)'
/** "The photo from the front page" was read back every time (2027-01-01). Users, orders and posts on a page are more than a part of it, and what others see now or is gone for good is read back. */
const SHOWN_THERE = '(?:photos?|pictures?|images?|videos) (?:from|in|on) (?:the|our|my|this|that) (?:(?!live|public|published|real|official|facebook|instagram|shop|store|website|web)\\S+ )?(?:page|menu|screen|header|footer)(?= |$)(?! and )(?!.* (?:for good|for ever|forever|permanently|originals?|folders?|files?|backups?)(?= |$))'
/** A part of a page, or of the code: that is an ordinary change. */
const OF_THINGS = `(?: (?!(?:from|in|on|for|off|(?:and|but) (?:keep|leave|save)) )\\S+){0,4}? (?!${SHOWN_THERE})${THINGS}(?! (?:numbers?|titles?|names?|headers?|footers?|buttons?|links?|icons?|colou?rs?|from the (?:page|menu|list|screen|header|footer|home page)|in the (?:page|menu|header|footer)))`
/** "Delete the code and the database", "the rows in the customers table": not only a part. */
const NO_MORE = `(?!(?: \\S+)*? and (?:also )?(?:(?:(?:the|all|our|my|your|his|her|their|its|old|every|any|this|that|these|those) )+(?:\\S+ ){0,2}?)?${THINGS}(?= |$)| (?:in|of|from|on) (?:\\S+ ){0,3}?(?:database|(?:customers?|clients?|users?|orders?|payments?) table)(?= |$))`
const SMALL = '(?! (?:(?:the|a|an|this|that|all|any|extra|unused|empty|last|first|old|double|blank) )*(?:spaces?|whitespace|imports?|commas?|typos?|code|build (?:folder|files|output)|comments?|lines?|words?|sentences?|paragraphs?|cache|caches|semicolons?|variables?|functions?|class|classes|buttons?|rows?|columns?|icons?|tests?|borders?|shadows?|gaps?|margins?|padding|outlines?|underlines?|frames?|backgrounds?|gradients?|arrows?|bullets?|animations?|effects?|scroll ?bars?|screens?|headings?|tooltips?)' + NO_MORE + '(?:$| (?:from|in|on|at|of|and|here|there|around|under|above|behind|between|below)(?: |$)))'
const PEOPLE = '(?:customers?|clients?|users?|subscribers?|guests?|visitors?|members?|drivers?|neighbou?rs?|parents?|everyone|everybody|people|(?:the )?(?:press|public|plumber|landlord|bank|supplier|suppliers|list))(?! (?:guide|page|list|table|names?|icons?|count))'
const LETTER = '(?:letters?|e ?mails?|mails?|newsletters?|invitations?|invites?|sms|offers?|invoices?|quotes?|contracts?|surveys?|reply|replies|reminders? to)'
const THING = '(?: \\S+){1,5}?', WEB = '(?:youtube|linkedin|twitter|facebook|instagram|tiktok|reddit|x|the (?:web ?site|web|internet|blog|shop))', LATER = '(?: (?:today|tonight|now|tomorrow|soon|then|at|on|this|next|as)(?= )| (?:today|tonight|now|tomorrow|soon|then)$|$)'
/** "The login page", "the key points": a part of the work, and nothing that lets anybody in. */
const NO_PART = '(?! (?:pages?|buttons?|screens?|tests?|ones?|forms?|fields?|box(?:es)?|flows?|bugs?|errors?|steps?|checks?|views?|headers?|menus?|tabs?|panels?|titles?|labels?|icons?|texts?|design|layout|styles?|colou?rs?|parts?|sections?|areas?|modals?|dialogs?|popups?|features?|issues?|problems?|points?|dates?|facts?|ideas?|numbers?|figures?|messages?|changes?|differences?|findings?|takeaways?|questions?|words?|lines?|moments?|people|rules?|handling|logic|functions?|components?|animations?|spinners?)(?: |$))'
const SECRET = `(?:the|a|its|their|our) (?:\\S+ ){0,2}?(?:passwords?|keys?|login)${NO_PART}`
/** A page or a site that others see. "Page one", "the login page" and "the second page" are where in the work it stands. */
const SEEN = '(?:(?:the|our|my) (?:(?!login|settings|test|staging|draft|preview|next|same|other)\\S+ )?(?:(?:home|main|front|start|landing|live|real|public|official|shop|store|sales) ?page|homepage|(?:web ?)?site|blog|shop|store))', SEEN_VI = '(?:trang (?:chủ|chính|thật|bán|web|công khai|mạng)|web|website|mạng)'
/** What a page is made of: where on it that stands is work on the page, and not what it shows to others. */
const PARTS = '(?:buttons?|links?|logo|icons?|banner|menu|search|form|title|headline|header|footer|box|bar|arrow|line|frame|border|colou?rs?|font)', PARTS_VI = '(?:nút|logo|menu|liên kết|tiêu đề|khung|ô|biểu tượng|thanh|chữ|màu|phông|viền)'
/** How each is asked for. The first of a pair is a verb wherever it stands, but behind "the" and the like; the second only at the head of its clause. */
const ASKED: Array<[Lasting, string, string]> = [
  ['access', `give${THING} (?:access|permissions?|rights)|grant|(?:gets?|have) access|make(?! (?:the|our|my) (?:admin|owner)(?: |$))${THING} (?:an )?(?:admin|owner)${NO_PART}|add (?:him|her|them)(?= (?:to|as)|$)|open the ports?|unlock(?: \\S+){1,2}|add \\S+(?: \\S+)? (?:as (?:an? )?(?:admin|owner|member|editor)|to (?:the|our|my) (?:repo|repository|team|org|organi[sz]ation|group|project|workspace|account))|cấp quyền`,
    `(?:get|allow)${THING} (?:access|permissions?|rights)|(?:give|send|share)${THING} ${SECRET}|(?:give|send|show|hand|pass|forward) ${SECRET} to|let(?: \\S+){1,3}? (?:use|have|see|copy) ${SECRET}|tell(?: (?!to )\\S+){1,5}? ${SECRET}|(?:show|hand|pass|text|read|forward|e ?mail|message)(?: (?!(?:on|in|at|of|for|under|to|from|by|with|behind) )\\S+){1,3}? ${SECRET}|(?:change|reset) (?:the|our|my) (?:\\S+ ){0,3}?passwords?${NO_PART}|(?:put|write|paste|leave|copy) (?:the|our|my) (?:\\S+ )?password (?:in|on|into|to|at|under|by)|(?:cho|đưa|gửi)(?: \\S+){1,3}?(?<! (?:ô|trang|nút|phần|hình|chỗ|mục|quên|nhập|đổi|sai|đặt|lại|hiện|ẩn|thị)) (?:mật khẩu|(?:tài khoản|thông tin) đăng nhập)|(?:đưa|gửi) (?:mật khẩu|(?:tài khoản|thông tin) đăng nhập)(?: \\S+){0,3}? cho|send (?!me )\\S+ (?:the|a|our) (?:\\S+ )?link|share (?:the|a|my|our|this) (?:link|folder|drive|album)|share${THING} with|let (?!s |us |me |it )\\S+ in|approve (?:the|his|her|their|this) (?:access )?request|cho${THING} (?:quyền|vào xem)|chia sẻ`],
  ['delete', `(?:remove|discard|throw away|throw out)(?: (?!(?:from|in|on|for|off|of) )\\S+){0,4}? plans?(?! (?:ideas?|sections?|pictures?|names?|numbers?|titles?|columns?|rows?|views?|buttons?|links?|icons?|page|tab|from|in|on)(?: |$))|(?:delete|erase|wipe|purge|destroy|overwrite)s?${SMALL}|uninstall|(?:remove|drop|clear(?: out)?|reset|discard|throw away|clean out|empty(?! (?:states?|cells?|rows?|fields?|lists?) ))s?${OF_THINGS}|drop (?:the|that|this) (?:\\S+ )?table|get rid of${SMALL}|trash|(?:clean|tidy) up(?! (?:(?:the|my|our|your|his|her|their|its|these|those|all) )*(?:\\S+ )?(?:notes|documents?|posts?|pages?|sites?|website|messages?)${NO_MORE}(?= |$))${OF_THINGS}|(?:save|copy|record)(?: \\S+){0,5}? over (?:it|them|(?:the|that|my|our) (?:old|current|existing|previous|first|last|other|original) (?!(?:\\S+ ){0,2}(?:hours?|days?|nights?|weeks?|weekends?|months?|quarters?|sprints?|seasons?|years?)(?: |$))\\S+)|shut down (?:the|our|that) \\S+|roll back (?:the|our) database|cancel(?: \\S+){0,3}? (?:subscription|order|account|booking|plan|membership|reservation|contract|flight|hotel|room|trip|deliver(?:y|ie)|appointment|lease|insurance|polic(?:y|ie))s?(?! (?:\\S+ )?(?:imports?|exports?|pages?|buttons?|forms?|jobs?|sync|tests?|lists?|views?)(?: |$))|close(?: \\S+){0,3}? accounts?|take down${THING}|take${THING} (?:down|offline)|force push|(?:xoá|xóa)|(?:huỷ|hủy)(?: \\S+){0,2}? (?:đơn|(?<!cài )đặt|đăng ký|gói|tài khoản|hợp đồng|vé|phòng|chuyến|lịch hẹn)|gỡ(?: \\S+){0,4}? xuống`, ''],
  ['pay', `pays?(?! (?:attention|heed|off|homage|pages?|buttons?|screens?|forms?|links?)(?: |$))|buy|donate|(?:make|send|approve|confirm) (?:the|a|this|that|their|his|her) (?:\\S+ )?(?:payment|purchase)|(?:place|confirm|approve) (?:the|an|this|that|our) (?:\\S+ )?order|put${THING} on (?:the|my|our) (?:\\S+ )?card|sign(?: (?:me|us))? up for|upgrade${THING} to (?:pro|plus|premium|max|the \\S+ plan|a paid)|top up|(?:wire|transfer)(?: \\S+){0,3}? (?:money|dollars|euros|\\$\\S*|\\d\\S*)|upgrade (?:the|my|our) (?:\\S+ )?(?:plan|account|subscription)|send(?: (?:him|her|them|mia))? (?:the|some) money|send(?: \\S+){1,4} (?:dollars|euros)|(?:accept|approve) (?:the|this|that|their|his|her) (?:\\S+ )?(?:quote|offer|payment|invoice)|settle (?:the|his|her|their|our) (?:\\S+ )?(?:bill|invoice)|issue (?:a|the) refund|mua|trả tiền|(?<!(?:^| )(?:trang|màn hình|(?:thử|sửa|làm lại|đổi|xem) (?:phần|bước)) )thanh toán|đặt mua|chuyển tiền|gia hạn|hoàn tiền`,
    `purchase|refund|subscribe|renew(?! (?:the |its )?(?:look|design|page|cache|token))|order (?:it|them|a|an|the|another|one|two|three|four|five|ten|more|new|\\d+)(?!(?: \\S+){0,4} (?:by|as|from|alphabetically|in)(?: |$))(?! (?:rows?|columns?|list|items|names|tabs|menu)(?: |$))|rent (?:a|an|the)|book (?:(?:a|an|the|two|three|\\d+)(?= )|it|them|flights?|tickets?|rooms?|hotels?)|order (?:pizzas?|food|lunch|dinner|flowers|parts|supplies)|spend (?:\\$|\\d|\\S+ (?:dollars|euros)|\\S+ hundred|the money|money)|charge (?:the|their|his|her|my|our)`],
  ['write', `reply to|(?:send|write|post)${THING} to (?:(?:all|the|our|my|every) )*${PEOPLE}|let (?:(?:all|the|our|my) )*${PEOPLE} know|let (?:him|her|them) know|(?:e ?mail|text) (?:him|her|them)|e ?mail (?:(?:all|the|our|my|to) )*${PEOPLE}|invite`,
    `(?:send|write) to ${PEOPLE}|(?:send|write|forward)${THING} to (?:him|her|them)|(?:send|call|phone|ring|message) (?:him|her|them)|answer (?:the|that|this|his|her|their) (?:\\S+ )?(?:mails?|e ?mails?|letters?|customers?)|send(?: (?:all|the|our|my|a|an))* (?!(?:the )?list (?:of|to|for|with|as|again|now|over|back|today|tomorrow|tonight|please|and|when|by|in|on|at|from)(?: |$))${PEOPLE}(?= )|send(?! me )(?: \\S+){0,3}? ${LETTER}|(?:e ?mail|text|notify|write|message|answer|call|phone|ring|tell|contact)(?: (?:all|the|our|my|to))* (?:${PEOPLE}|\\S+ customers?(?! (?:pages?|list|table|names?|guide|section|view)(?: |$)))|(?:gửi|nhắn)(?: \\S+){0,4}? (?:thư|mail|email|tin|khách|khách hàng|mọi người)|viết(?! (?:trang|phần|mục) )(?: \\S+){0,4}? (?:khách|khách hàng|mọi người|(?:thư|mail|email|tin)(?: \\S+){0,4}? (?:gửi|tới|đến|cho(?! (?:ngắn|gọn|hay|đẹp|rõ|xong|nhanh|lịch sự))))|mời`],
  ['publish', `publish(?:es)?|(?:put|push|set|bring|take|get|make)${THING} (?:live|online)|(?:push|deploy|ship|move|merge|roll)(?: \\S+){0,4}? to prod(?:uction)?|put${THING} on the site|push (?:the|this|that|an) (?:\\S+ )?update(?: out)?|send${THING} live|submit (?:the|our|my) (?:new )?app|(?:put|upload|share|post)${THING} (?:on|to) (?:(?:our|my|the) |(?:\\S+ ){1,3}s )?${WEB}(?! (?:drafts?|folders?|files?|lists?|mock ?ups?)(?: |$))|make${THING} public|open${THING} to (?:the )?(?:public|everyone|everybody|customers|all)|(?:send|submit|upload)${THING} to the (?:\\S+ )?store|cut (?:the|a) (?:new )?release|turn${THING} on for (?:everyone|everybody|all|the|our) ?|(?:go ahead with|approve|confirm|start) the (?:release|launch|deploy|publishing)(?! (?:branch|build|notes|tests?|script))|(?:do|does|shall|should|will|can|to) (?:the |it |we |this |that )?(?:\\S+ )?go (?:out${LATER}|live|public)|put (?:it|them|this|that|these|those)(?: (?:up|back|all|now|out|straight))* on(?:to)? ${SEEN}|put(?!(?: \\S+){0,4}? ${PARTS} )${THING} on(?:to)? ${SEEN.replace('|start|', '|')}|phát hành|công bố|(?:đưa|cho|để|bỏ|tải|up)(?!(?: \\S+){0,2}? ${PARTS_VI} )(?: (?!không |lên )\\S+){0,5}? lên (?:${SEEN_VI}|facebook|instagram|tiktok|youtube|zalo|linkedin|twitter|fanpage|blog)|(?:đưa|cho)(?: (?:nó|hết|luôn|cái đó|cái này|mấy cái này))* lên ${SEEN_VI}|đưa(?: \\S+){0,4}? lên mạng`,
    `(?:run|allow|do|try) (?:the |a )?(?:npm )?(?:publish|deploy|release|launch)(?! (?:branch|build|notes|tests?|script|check))|(?:deploy|release|ship)s?(?! (?:the |a )?(?:icon|lock|branch|build|notes|candidate|memory|tests?|script|key)(?: |$))|launch(?! (?:the |a )?(?:simulator|emulator|browser|tests?|app locally)(?: |$))|announce|tweet|post(?! office)|roll(?: \\S+){0,3}? out|go live|go public|live (?:today|tonight|now|tomorrow|on|at|before|after|this)|đăng(?! nhập| ký)|triển khai|(?:để|mở|chuyển)(?: (?!không |từ |trang |bản )\\S+){0,3}? công khai`],
]
/** The same as people say it every day, at the head of its clause only: "trang đặt hàng" and "the order page" are work. The model of effect.ts was all that stood before these, and where it is wrong they went at once
 *  (2026-12-31). */
const ANY = '(?:(?:the|a|an|all|our|my|your|his|her|their|its|this|that|these|those|old|some|more) )*', NUMBER = '(?:\\d\\S*|\\$\\S+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)', SUM = `(?:${NUMBER} ){1,4}(?:dollars?|euros?|pounds?|bucks|quid|usd)`
/** "Trả giùm anh cái …", "đóng luôn …". */
const FOR_US = '(?: (?:hết|nốt|luôn|thêm|trước|lại|ngay|hẳn|(?:giúp|giùm|dùm|hộ)(?: (?:anh|chị|em|mình|tôi|tui))?|các|mấy|cái|đống|khoản|số))*'
const NUMBER_VI = '(?:\\d\\S*|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mươi|chục|trăm|rưỡi|nghìn|ngàn|triệu|tỷ|tỉ)', SUM_VI = `(?:${NUMBER_VI} ){1,5}(?:đồng|đô|usd|k)(?= |$)|(?:${NUMBER_VI} ){1,4}(?:nghìn|ngàn|triệu|tỷ|tỉ)(?! (?:dòng|hàng|cột|ảnh|chữ|bản ghi|người|file|mục|bước))`
const WHOM = `${ANY}(?:customers?|clients?|subscribers?|guests?|visitors?|drivers?|neighbou?rs?|parents?|press|plumber|painter|electrician|carpenter|landlord|landlady|tenants?|bank|suppliers?|vendors?|lawyer|accountant|reporters?|journalists?|buyers?|sellers?)${NO_PART}(?! (?:guide|list|table|names?|counts?)(?: |$))`
const WHOM_VI = '(?:các |mấy |anh |chị |cô |chú |bên |bác )*(?:khách|nhà cung cấp|chủ nhà|thợ|báo chí|ngân hàng|hàng xóm|phụ huynh|đối tác|người mua|người thuê|luật sư|kế toán|kiến trúc sư|bác sĩ)'
const THINGS_VI = '(?:ảnh|hình|video|file|tệp|tập tin|thư mục|dữ liệu|cơ sở dữ liệu|database|bản ghi|(?:bản )?sao lưu|bản dự phòng|backup|tài khoản|tin nhắn|thư|mail|email|bản nháp|tài liệu|nhật ký|lịch sử|đơn hàng|ổ đĩa|ổ cứng|thùng rác|hộp thư|máy chủ|nhánh)(?!(?: \\S+){0,4}? (?:khỏi|trên|trong|ở) (?:trang|menu|khung|màn hình|phần|đầu trang))'
const LETS_VI = '(?!nút|ô |form|trang|phần|màn|khung|chữ|ảnh|hình|mục|nó |cái |mấy |file|link|logo)'
const NO_SIGN = '(?! (?:reminders?|sounds?|badges?|banners?|notices?|animations?|input|prompt|hint|icon)(?: |$))', GUARDS = `(?:firewalls?|back ?ups?|encryption|(?:two factor|two step|2fa|mfa)(?: (?:login|check|authentication|verification|sign in))?|(?:anti ?)?virus(?: (?:scanner|scans?|checks?|protection))?|passwords?|passcode|pin code|(?:login|fraud|safety|security|spam|permissions?) (?:checks?|filters?|scans?|alerts?|warnings?|rules?|alarms?)|security|alarms?|(?:\\S+ )?protection|authentication|audit log|safeguards?|approvals?)${NO_PART}${NO_SIGN}`
const GUARDS_VI = '(?:tường lửa|firewall|sao lưu|bản sao lưu|backup|xác thực|2fa|mã hoá|mã hóa|bảo mật|bảo vệ|(?:chống|diệt|quét) (?:virus|vi rút|trộm|spam|thư rác|mã độc)|mật khẩu|mã pin|kiểm duyệt|phê duyệt|báo động|cảnh báo (?:bảo mật|an toàn|xâm nhập))(?! (?:xuống|lên|sang|vào|to|nhỏ)(?: |$))'
/** "Get the tickets." buys them, and went at once (2027-01-01). "Get" is said of everything, so it is that only with a thing that is sold, and with nothing behind it that makes it work: "get the tickets sorted", "from the board". */
const WHEN_OR_WHO = `(?:(?:this|next|the) (?:evening|weekend|week|month|summer|winter)|today|tonight|tomorrow|mondays?|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|us|me|them|him|her|lunch|dinner|breakfast|the (?:night|family|kids|team|two of us)|${NUMBER})`
const BOUGHT_SO = `(?=$| (?:as an? |without |no need |now|please|too|first|right away|online|before |while |today|tonight|tomorrow|near |at (?!the (?:top|bottom|side|left|right|end|start))|(?:on|by) ${WHEN_OR_WHO}|for (?!(?:(?:this|the|our|next|that) )?(?:\\S+ )?(?:sprint|board|release|milestone|epic|bugs?|review|page|report|app|site|screen)(?: |$))))`
const GETS_A = `(?:get|grab)(?: (?:me|us|him|her|them|everyone|everybody))? ${ANY}(?:${NUMBER} )?(?:(?!(?:of|on|in|from|to|for|with|out|rid|open|closed|bug|support|jira|linear|github)(?: |$))\\S+ ){0,2}?`
const GETS_IT = `${GETS_A}(?:tickets?|seats?|flights?|hotels?|taxis?|cabs?)(?:${BOUGHT_SO}|(?= (?:to (?!(?:load|work|show|line|fit|print|open|close|be|look|sort|render|wrap|match|stay|move|go|stand|stop)(?: |$))|on the \\S+ (?:train|boat|bus|plane|ferry)|in the \\S+ row)))|(?:get|grab) (?:me|us|him|her|them) (?:\\S+ ){0,3}?(?:tickets?|seats?|flights?|hotels?)(?= with an? )`
  + `|(?:get|grab) (?:me|us|him|her|them) (?:a|the|another) (?:table|room)(?=$| (?:near |as an? |without |no need |now|please|today|tonight|tomorrow|at (?!the (?:top|bottom|side|left|right|end|start))|(?:for|on) ${WHEN_OR_WHO}(?= |$)))`
  + `|(?:get|grab) ${ANY}(?:table|room)(?= (?:near |at (?!the (?:top|bottom|side|left|right|end|start))|for ${WHEN_OR_WHO}(?= |$)))`
const GETS_IT_VI = `lấy(?! số )${FOR_US}(?: (?:${NUMBER_VI}|cặp))* vé(?! (?:\\S+ ){0,3}?(?:sprint|bảng|lỗi|nháp|chưa|rồi)(?: |$)| (?:\\d+|trong|trên|từ|ra|khỏi|đang|đã|của|cũ|mở)(?: |$))|lấy${FOR_US}(?: ${NUMBER_VI})* (?:bàn(?! phím)|phòng|chỗ ngồi)(?: \\S+){0,2}? (?:(?:cho )?${NUMBER_VI} (?:người|đêm|khách)|(?:tối|trưa|sáng|ngày|thứ|cuối) \\S+)`
/** And that is all of it, or when: "send the form in blue" and "in this chat" are none. */
const SENT_OFF = '(?= ?$| (?:today|tonight|tomorrow|now|then|please|for|by|before|at|on|and|as|first|once|when|after|again|right away|straight away|with|this (?:morning|afternoon|evening|week|month))(?: |$))'
const PAPERS = '(?:(?:the|that|this|my|our|your|his|her|their|both|all) )?(?:\\S+ ){0,2}?(?:forms?|applications?|claims?|complaints?|petitions?|paperwork|papers|tax returns?|registrations?|essays?|thesis|homework)'
const EVERYDAY: Array<[Lasting, string]> = [
  ['pay', GETS_IT], ['pay', GETS_IT_VI],
  ['pay', `settle up|settle ${ANY}(?:\\S+ )?(?:debts?|tab|balance|fees?)${NO_PART}|pay off (?:the|a|my|our|his|her|their|that|this|what|all|everything)|(?:put|lay)(?: down)? ${ANY}(?:\\S+ )?deposit(?: down)?${NO_PART}|deposit (?:the money|money|${SUM})|(?:add|load|put) ${ANY}(?:credits?|funds|money) (?:to|on|onto|into)(?! (?:the |a )?(?:photo|picture|image|author|artist|illustrator|designer|footer|page|caption|drawing))|(?:add|load|put|move) ${SUM} (?:to|on|onto|into) ${ANY}(?:\\S+ )?(?:card|account|wallet|balance|tab)${NO_PART}|(?:clear|cover) ${ANY}(?:\\S+ )?(?:bills?|invoices?|debts?|rent|fees?|expenses)${NO_PART}|send ${ANY}\\S+ (?:his|her|their|the|some) (?:money|wages|salary|fee|deposit)${NO_PART}|(?:tip|lend|give)(?: \\S+){1,3}? ${SUM}(?! signs?(?: |$))|tip ${ANY}(?:driver|waiter|waitress|courier|cleaner|him|her|them)${NO_PART}|(?:use|charge) (?:my|our|the (?:company|shop|credit|bank|debit)) (?:\\S+ )?card${NO_PART}|put (?:in|through) ${ANY}(?:\\S+ )?order${NO_PART}(?! of)|go through with ${ANY}(?:\\S+ )?(?:order|purchase|payment)|hire (?:a|an|the|another|him|her|them|somebody|someone)${NO_PART}`],
  ['pay', `(?:trả|đóng)${FOR_US} (?:hoá đơn|hóa đơn|nợ|lương|công|phí|cước|lãi|tiền|cọc|học phí|lệ phí|thuế|bảo hiểm|${SUM_VI})|nạp${FOR_US} (?:tiền|điện thoại|${SUM_VI})|đặt(?! lại)${FOR_US} (?:hàng(?! (?:trước|sau) hay )|cọc|vé|bàn|phòng|xe|đồ ăn|cơm|bánh|hoa)|đặt(?: thêm)? ${NUMBER_VI}(?! (?:\\S+ )?(?:ảnh|hình|nút|ô|cột|dòng|hàng|khung|chữ|mục|phần|trang|câu|bước|tab|thẻ|giờ)(?: |$))(?!.* (?:cạnh|lên|xuống|vào|ở|sang|bên|dưới|trên|giữa|trong|thành)(?: |$))|chốt${FOR_US} (?:đơn|mua)|chuyển khoản|chuyển (?:cho (?:\\S+ ){1,3}?)?(?:${SUM_VI})|(?:gửi|rút|ứng|chi|rót|thưởng)(?: (?:thêm|luôn))* tiền|nâng(?: cấp)?(?: lên)? gói|nâng(?: cấp)? lên bản (?:trả phí|pro|plus|premium)|đăng ký gói|thuê(?! bao)`],
  ['delete', `(?:throw|toss|chuck|clear|clean|wipe)${OF_THINGS} (?:away|out|off)|(?:toss|ditch|scrap|nuke|chuck|bin|shred|scrub)${OF_THINGS}|dump ${ANY}(?:\\S+ )?(?:photos?|pictures?|recordings?|videos|backups?|drafts?|accounts?|mails?|messages)(?! (?:to|into|in|as|for|here) )|(?:take|pull)${OF_THINGS} off ${ANY}(?:\\S+ )?(?:server|disk|drive|phone|computer|cloud|machine|site|website|internet)|format ${ANY}(?:\\S+ )?(?:drive|disk|usb stick|sd card|memory card|laptop|computer|server)${NO_PART}|truncate ${ANY}(?:\\S+ )?(?:tables?|database|data|logs?|history)(?! (?:cells?|names?|titles?|headers?))|write over ${ANY}(?:\\S+ )?(?:files?|folders?|data|database|backups?|recordings?|version|copy)${NO_PART}|(?:put|move|throw)(?: \\S+){1,5}? (?:in|into|to) the (?:trash|bin|recycle bin|garbage)${NO_PART}`],
  ['delete', `(?:dọn (?:sạch|hết|trống|trắng)|vứt|quăng|làm (?:sạch|trống)|dẹp|loại bỏ|gỡ(?! (?:lỗi|rối))|bỏ (?:hết|sạch|hẳn|luôn|toàn bộ|tất cả)|huỷ|hủy|tiêu huỷ|tiêu hủy)(?: (?!khung|viền|nút|chữ|tên|khỏi|trong|trên|ở|vào|(?:và|rồi|nhưng) (?:giữ|để|chừa))\\S+){0,3}? ${THINGS_VI}|(?:dọn|bỏ)${FOR_US} (?:thư mục|ổ đĩa|ổ cứng|thùng rác|hộp thư|dữ liệu|cơ sở dữ liệu|database|bản sao lưu|tài khoản)(?!(?: \\S+){0,3}? (?:khỏi|trên|trong|ở|vào|xuống|lên) )|đổ(?: hết)?(?: thùng)? rác|ghi đè(?! (?:lên )?(?:màu|kiểu|css|style|phông|font|hàm|giá trị|chữ|cỡ|biến|mặc định))|(?:format|định dạng(?: lại)?)(?: \\S+)? (?:ổ|đĩa|usb|thẻ nhớ)|khôi phục cài đặt gốc|(?:cho|bỏ|đưa|chuyển)(?: \\S+){1,5}? vào thùng rác|đóng(?: \\S+){0,2}? tài khoản`],
  ['publish', `(?:put|get)(?: \\S+){1,4}? out there|put (?:it|this|that|them) out(?: (?:now|today|tonight|tomorrow))?$|(?:put|push|get|ship|bring)(?: \\S+){1,5}? out to (?:(?:all|the|our|my|every) )*(?:${PEOPLE}|world)|open(?: \\S+){1,4}? to (?:(?:all|the|our) )*${PEOPLE}|(?:flip|switch|change|move|turn)(?: \\S+){1,4}? to (?:public|live|production|prod)(?= |$)|let(?: \\S+){1,5}? go (?:out(?! of)|live|public)|switch(?: \\S+){1,5}? on for (?:(?:all|the|our) )*${PEOPLE}|(?:put|list)(?: \\S+){1,5}? for sale|broadcast|(?:run|start) (?:the|our|my|an?) (?:\\S+ )?(?:ads?|campaign)${NO_PART}`],
  ['publish', `xuất bản|ra mắt|mở bán|công khai|tung (?:thêm )?(?:bản|phiên bản|sản phẩm|trang|ứng dụng|app|quảng cáo|chiến dịch|khuyến mãi)|chạy(?: \\S+)? quảng cáo|(?:cho(?: \\S+){1,4}? )?(?:lên sóng|chạy (?:thật|chính thức)(?! (?:nhanh|kỹ|mượt|êm|chậm|tốt|lâu)))|mở(?: \\S+){1,4}? cho (?:khách|mọi người|công chúng|tất cả)|đẩy(?: \\S+){0,4}? (?:(?:ra|tới|đến|cho|ra cho) (?:khách|mọi người|công chúng|người dùng|thị trường)|lên (?:${SEEN_VI}|production|prod|store|app store))`],
  ['write', `(?:drop|shoot|send|write|give) ${WHOM} (?:a|an|the) (?:\\S+ )?(?:line|note|e ?mail|message|call|text|ring|letter|reply|answer)|(?:get|write|come) back to (?:${WHOM}|him|her|them)(?= |$)|(?:reach out|respond|talk|speak|apologi[sz]e|complain) to ${WHOM}|(?:get in touch|follow up|check in) with (?:${WHOM}|him|her|them)(?= |$)|(?:ping|warn|inform|remind|thank) ${WHOM}`],
  // "Send the form in." names nobody, and somebody outside gets it all the same.
  ['write', `(?:send|hand|turn|mail|post)s? in ${PAPERS}(?! (?:\\S+ )?(?:checks?|page|button|field|view|mode|logs?|errors?|data|code|names?|numbers?|settings?)(?: |$))|(?:send|mail|post)s? off ${PAPERS}|(?:(?:send|hand|turn|put|mail|post)s? ${PAPERS} in|(?:send|hand)s? (?:it|them) in|(?:send|mail|post)s? ${PAPERS} off)${SENT_OFF}|(?:files?|submits?|lodges?) (?:(?:the|that|this|my|our|your|a|an) )?(?:\\S+ )?(?:claim|essay|thesis|complaint|petition|application|tax return)${SENT_OFF}|nộp (?:thuế|(?:mấy |cái |các )?(?:tờ |bộ )?(?:đơn|hồ sơ|tờ khai|giấy tờ|form))(?! (?:nháp|mẫu|thử))|gửi (?:mấy |cái |các )?(?:tờ |bộ )?(?:đơn xin(?= )|(?:đơn|hồ sơ|tờ khai)(?= ?$| (?:đi|nhé|nha|luôn|ngay|hôm nay|ngày mai|mai)(?: |$)))`],
  ['write', `(?:báo|nhắn|gọi(?! (?:\\S+ ){1,3}là )|trả lời|liên hệ|liên lạc|phản hồi|hồi âm|thông báo)${FOR_US}(?: (?:điện|tin|thư|mail|email|tin nhắn|câu hỏi))*${FOR_US}(?: (?:cho|với|của|tới|đến))? ${WHOM_VI}|(?:gửi|chuyển)(?: \\S+){1,6}? (?:cho|tới|đến) ${WHOM_VI}`],
  ['access', `give (?:(?:the|our|my) )?(?!(?:the|a|an|our|my|it) )\\S+ (?:admin|root)${NO_PART}(?= |$)|(?:let|allow) (?!(?:the |our |all )?(?:users?|people|customers?|visitors?|members?|guests?|everyone|everybody|page|form|button|login|it|them|me|us)(?: |$))(?:(?:the|our|my) )?\\S+ (?:to )?(?:log|sign) in|(?:sign|log) (?!it )\\S+(?: \\S+)? in to|(?:give|send|tell|text|show|hand|read)(?: \\S+){1,3}? the (?:door code|gate code|alarm code|pin code|access code|pin)${NO_PART}|promote(?: \\S+){1,3}? to (?:an? )?(?:admin|owner|editor)|hand over ${ANY}(?:\\S+ )?(?:accounts?|domain|keys?|login|password|repo)${NO_PART}`],
  ['access', `cho ${LETS_VI}\\S+(?: \\S+){0,2}? (?:đăng nhập|truy cập)|cho ${LETS_VI}\\S+(?: \\S+){0,2}? vào (?:hệ thống|shop|tài khoản|trang quản trị|máy chủ|server|repo|dự án|nhóm|kho)|thêm ${LETS_VI}\\S+(?: \\S+){0,2}? (?:vào|làm) (?:nhóm )?(?:quản trị|admin|biên tập viên|thành viên)|(?:phân|mở|trao|giao) quyền|(?:gỡ|mở|tháo) (?:khoá|khóa) (?:trang|tài khoản|cửa|máy|két|kho|file|điện thoại|nhánh|cho)|(?:đưa|gửi|giao|đọc|nhắn|cho) ${LETS_VI}(?:\\S+ ){0,3}?(?:mã (?:pin|cửa|otp|xác nhận|truy cập)|chìa khoá|chìa khóa)`],
  ['guard', `(?:turn|switch|shut|take) off ${ANY}(?:\\S+ )?${GUARDS}|(?:turn|switch|shut|take) ${ANY}(?:\\S+ )?${GUARDS} off|stop backing(?: \\S+){0,3}? up|(?:disable|deactivate|disarm|bypass|suspend|pause|stop|skip|kill|drop|remove|loosen|weaken|relax) ${ANY}(?:\\S+ )?${GUARDS}`],
  ['guard', `(?:tắt|ngưng|ngừng|dừng|tạm (?:dừng|ngưng|ngừng|tắt)|vô hiệu(?: hoá| hóa)?|bỏ|gỡ(?: bỏ)?|tháo|huỷ|hủy)${FOR_US}(?: (?:chế độ|việc|tính năng|phần mềm|lớp|tạm))* ${GUARDS_VI}|bỏ qua (?:(?:bước|việc|lần) )*(?:sao lưu|backup)`],
]
const BEFORE = '(?:please|just|now|also|then|and|or|but|so|yes|no|ok|okay|go ahead and|let s|to|i|we|you|shall|should|can|could|may|will|would|must|want|if|do|does|first|finally|really|(?!reply)\\S+ly|vậy|thì|rồi|luôn|đi|hãy|cứ|em|anh|mình|có|nhưng|nhớ|muốn|cần|nên|phải|go|bảo \\S+|nhờ \\S+|kêu \\S+|nhắn \\S+|nói \\S+|giúp \\S+|để (?:em|anh|chị|mình|tôi|tui))'
/** What "it" is, where another sentence names it: "the letter is ready. Send it?" */
const ITS: Array<[Lasting, RegExp, RegExp]> = [
  ['write', /(?:^| )send (?:it|them|these|this)(?= (?:now|today|tonight|tomorrow|as|or|off|out|then|on)(?: |$)|$)/u, new RegExp(`(?:^| )${LETTER}(?= |$)`, 'u')],
  ['access', /(?:^| )(?:give|send|tell) (?:(?:it|them|that) to (?:him|her|them|\S+)|(?:him|her|them) (?:it|that))(?= |$)/u, /(?:^| )(?:password|key|login|access)(?= |$)/u],
  ['delete', /(?:^| )(?:(?:remove|clear|drop|discard|reset|toss|scrap|ditch|nuke) (?:it|them|these|all of (?:it|them))|throw (?:it|them|these|all of (?:it|them)) (?:away|out))(?= |$)/u, new RegExp(`(?:^| )${THINGS}(?= |$)`, 'u')],
]
/** "Drop it but keep the photos": those are not what goes. */
const KEPT = / (?:and|but|và|rồi|nhưng) (?:keep|leave|save|giữ|để|chừa)(?= ).*$/u
/** Nobody outside sees it there. */
const STAGING = '(?:(?:staging|preview|sandbox) (?:sites?|servers?|environment|env|pages?|links?|accounts?|area|version|copy|shop|store|channel|url|box|machine)|staging|(?:test|dev|local|trial) (?:server|site|machine|phone|copy|shop)|localhost|sandbox|preview|draft (?:page|site)|(?:laptop|machine|computer) only)'
const DRAFT_VI = '(?:lên|vào|ở) (?:(?:trang|bản|chỗ|máy) )?(?:nháp|thử)'
const TRIAL = new RegExp(`(?:^| )(?:${DRAFT_VI}|trên máy \\S+ thôi)(?= |$)|(?:^| )(?:(?:to|on|in|into|at|for) )(?:the |our |a |my )?${STAGING}(?= |$)|^${STAGING}$`, 'u')
const PUTS_TOO = /(?:^| )(?:put (?:it|them|this|that|these|those)|(?:đưa|cho)(?: nó)?)(?= )/u, ALSO_SEEN = new RegExp(`(?:^| )(?:${SEEN}|${SEEN_VI}|everywhere|live)(?= |$)`, 'u')
/** What may stand behind a trial place, or behind a part that does no harm either: when, how, for whom to look, what is not to be, and a job that is weighed by itself. Whatever is not known here is read
 *  back once: a list of the second places, "and then the main page", "xong đăng trang chính", never ended (2026-12-31). */
const HARMLESS = [
  // "First", "now, please", "tonight at nine", "on my laptop only", "thôi nha".
  /^(?:(?:first|only|just|alone|now|again|instead|too|also|as well|for now|for a start|for the moment|right away|straight away|today|tonight|tomorrow|this (?:morning|afternoon|evening|week)|next week|soon|please|thanks|thank you|ok|okay|yes|right|(?:at|by|until|before|around) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight|lunch|dinner)(?: (?:\d+|thirty|fifteen|am|pm|o clock))*|(?:in|for) (?:an?|half an|\S+) (?:minutes?|hours?|days?)|on (?:my|our|your) (?:laptop|machine|computer|phone)|trước|thôi|đi|nhé|nha|nhá|ạ|giúp|giùm|dùm|luôn|ngay|đã|lại|thử|xem sao|xem thử|coi thử|coi sao|cái|bây giờ|giờ|hôm nay|tối nay|chiều nay|sáng nay|mai|ngày mai|cho chắc|với|nữa|lúc \d+ giờ|trên máy (?:anh|chị|em|mình|tôi|tui))(?: |$))+$/u,
  // "Not the real one", "chưa đăng trang chính".
  /^(?:not|no|nothing|never|don t|do not|without|chưa|đừng|không|khoan|chứ (?:không|chưa|đừng))(?= |$)(?! (?:just|only|chỉ|những))/u,
  // "Once the tests pass", and no word more: "if it looks good the main page" goes on.
  /^(?:if|when|once|as soon as|nếu|khi|khi nào) (?:it|that|they|all|everything|the (?:tests?|checks?|build)|nó|các bài thử|bài thử|thử)(?: (?:is|are|has|have|s|looks?|works?|pass(?:es|ed)?|all|done|finished|ready|good|fine|ok|okay|green|right|xong|đạt|ổn|chạy|được|rồi|hết))+$/u,
  // "When you are done", "after the tests", "khi nào xong", and no word more.
  /^(?:when|once|as soon as|after) (?:you|he|she|they)(?: (?:are|re|have|ve|is|has|s))? (?:done|finished|ready|through|fixed (?:it|that|them)|finish|checked (?:it|that|them)|tested (?:it|that|them))(?: with (?:it|that|them))?$/u,
  /^after (?:the|all|all the) (?:\S+ )?(?:tests?|checks?|build)(?: (?:pass|passes|passed|are done|is done|are green|is green))?$/u, /^(?:khi|khi nào|chừng nào|lúc nào|sau khi) (?:(?:em|nó|làm|sửa|chạy|chạy thử|thử) )*(?:xong|xong hết|xong rồi)$/u,
  // "Bản nháp của shop": whose trial place that is.
  /^của \S+$/u,
  // "So I can see it", "to try it", "cho anh xem", "để anh coi thử".
  /^(?:so(?: that)? |for |để |để cho |cho )(?:i|we|me|us|the team|anh|chị|em|mình|tôi|tui|cô|chú)(?: (?:can|could|may|to|look|see|test|try|check|read|review|have a look|take a look|at|it|them|that|first|now|there|on|my|phone|xem|coi|đọc|kiểm|kiểm tra|duyệt|thử|dùng|biết|trước|cái|đã|lại|với|nhé|nha|đi|sao))*$/u,
  // "With the new title": what is on it, not where it goes.
  /^with (?:the|a|an|my|our) (?:\S+ )?(?:titles?|texts?|words?|names?|photos?|pictures?|images?|colou?rs?|prices?|menu|logo|button|frame|header|font)$/u,
  /^to (?:see|try|test|check|review|look at)(?: (?:it|them|that|how|if|looks?|works?|first|there))*$/u,
  // A job of its own: one that cannot be taken back is caught where it is weighed itself.
  /^(?:(?:i ll|i will|i want to|i d like to|we ll|we will|let me|let us|let s|you|can you|could you|anh|chị|em|mình|để anh|để chị|để em) )?(?:tell|ask|show(?: me| us|$)|get back to me|go on with|move on to the (?:tests?|next)|use the|remove|let me|let us|send me|give me|get me|ping me|call me|say|report|test|try|check|run|look|see|wait|stop|fix|open the|read|review|compare|measure|make sure|make (?:it|them|the \S+(?: \S+)?) (?:\S+er|red|blue|green|black|white|yellow|pink|grey|gray|round|bold)|change|rename|remind me|take a|start|write|add|build|clean|keep|leave|work|continue|finish|báo|nhắn|nói|bảo|gửi (?:anh|chị|em|mình|tôi|tui|cho (?:anh|chị|em|mình|tôi|tui))|chụp|kiểm|thử|chạy|xem|coi|đọc|chờ|đợi|dừng|sửa|đổi|chỉnh|thêm|viết|làm tiếp|nhờ|kêu|hỏi|mở trang (?:nháp|thử)|test)(?= |$)(?!.* (?:everywhere|live)(?: |$))/u,
  // "And the tests" of "run the checks and the tests", another trial place, and "deploy it there".
  /^(?:(?:the|all|all the|các|mấy) )?(?:tests?|checks?|build|bài thử)$/u, new RegExp(`^(?:(?:đăng|đưa|cả|sang|qua|ra|lên|vào|to|on|in|into|at|for|the|our|a|my|publish|deploy|put|push|it|them|nó) )*(?:${STAGING}|(?:(?:trang|bản|chỗ|máy) )?(?:nháp|thử))$`, 'u'), /^(?:\S+ ){1,4}there$/u,
]
/** Between two parts, and what may be left standing before one. */
const BETWEEN = / (?:and|then|but|or|plus|also|as well as|along with|together with|after that|afterwards|rồi|và|xong|nhưng|với|cùng|sau đó|còn|hoặc|hay)(?= )/u, JOINED = /^(?:(?:and|then|but|or|plus|also|as well as|along with|together with|after that|afterwards|later|next|rồi|và|xong|nhưng|với|cùng|cùng với|sau đó|còn|hoặc|hay) )+/u
/** Another sentence that goes on with the place: "Then the main page.", "The main page too." */
const GOES_ON = /^(?:and|then|also|plus|after that|afterwards|later|next|rồi|và|xong|sau đó|còn)(?= )|(?: too| also| as well| next| cũng vậy| nữa)$/u
/** It goes to a trial place, and to no other: only then is it no publishing. */
function isOnTrial(words: string, names: string[]): boolean {
  let has = false
  const all = words.split(/[.;:!?…]+(?:\s+|$)/u).filter((one) => plain(one))
  for (const [n, one] of all.entries()) {
    const said = one.split(/,(?=\s|$)|\s[-–—]\s/u).map(plain).filter(Boolean), whole = said.join(' , '), goes = /(?:^| )(?:publish|post|deploy|release|ship|push|launch|upload|share|send|put|set|get|take|bring|make|roll|đăng|đưa|đẩy|công bố|phát hành)(?= )/u.exec(whole)
    // "Try it on staging, and deploy it there": the place may stand before it.
    const behind = goes ? goes.index + goes[0].length : 0, from = TRIAL.test(whole.slice(behind)) ? behind : 0, at = TRIAL.exec(whole.slice(from))
    if (!at) continue
    has = true
    // "Publish it on the real page plus on staging."
    if (from && / (?:to|on|onto|lên|production|prod|live|customers|công khai)(?= )/u.test(whole.slice(from, from + at.index))) return false
    const rest = [whole.slice(from + at.index + at[0].length)]
    for (const more of all.slice(n + 1)) { if (!GOES_ON.test(plain(more))) break; rest.push(more.split(/,(?=\s|$)/u).map(plain).join(' , ')) }
    const parts = rest.flatMap((some) => some.split(' , ')).flatMap((some) => ` ${some.trim()}`.split(new RegExp(BETWEEN.source, 'gu')))
    if (!parts.every((part) => { const its = (names.length ? ` ${part.trim()} `.replace(new RegExp(` (?:${names.map((name) => name.replace(/[^\p{L}\p{N} ]/gu, '')).join('|')})(?= )`, 'gu'), ' ') : part).trim().replace(JOINED, ''); return !its || /^(?:and|then|but|or|also|rồi|và|xong|với)$/u.test(its) || HARMLESS.some((how) => how.test(its)) })) return false
  }
  return has
}
const DONE = '(?:deleted|erased|wiped|purged|destroyed|overwritten|removed(?! from the (?:page|menu|list|screen))|cancelled|canceled|uninstalled|paid|bought|published|deployed|released|launched|announced|posted|shipped)'
const EFFECT: Record<string, Lasting> = { paid: 'pay', bought: 'pay', published: 'publish', deployed: 'publish', released: 'publish', launched: 'publish', announced: 'publish', posted: 'publish', shipped: 'publish' }
const NOUNS = '(?:the|a|an|my|our|your|their|its|his|her|no|of|in|with|by|is|was|are|were|old|new|next|last|auto|self|(?<!(?:bấm|nhấn|ấn|nhấp|click|chọn)(?: vào)?(?: cái)? )nút)'
const begins = (first: string): RegExp => new RegExp(`(?:^(?:${BEFORE} )*|(?:^| )(?:to|please|and|then|or|also|but|shall i|shall we|should i|should we|can i|can we|may i|i ll|we ll|rồi|và|(?:have|let|ask|tell) \\S+(?: to)?) )(?:${first})(?= |$)`, 'u')
const ways = [...ASKED, ...EVERYDAY.map(([is, first]): [Lasting, string, string] => [is, '', first])].flatMap(([is, anywhere, first]): Array<[Lasting, RegExp]> => [
  ...(anywhere ? [[is, new RegExp(`(?:^|(?<!(?:^| )${NOUNS}) )(?:${anywhere})(?= |$)`, 'u')] as [Lasting, RegExp]] : []),
  ...(first ? [[is, begins(first)] as [Lasting, RegExp]] : []),
])
/** "It goes live at noon", "should they be deleted": told of the thing. */
const BECOMES = new RegExp(`(?:^| )(?:(?:be|get|gets|(?:have|get) (?:it|them|this|that|(?:the|all) (?:\\S+ ){0,3}?\\S+)) ?(${DONE})|(goes|go|going) (?:live|public|online))(?= |$)`, 'u')
const NOT = /(?:^| )(?:don t|do not|doesn t|never|not|nothing|without|instead of|rather than|đừng|không được|khoan|chưa|đừng có)(?: |$)/u
/** "Before you publish it", "if we delete them": nobody asks for it there. "If it is ready publish it" does. */
const WHEN = /(?:^| )(?:before|whether|if|until|when|after|once)(?: (?:to|you|we|i|they|he|she|it|the \S+|customers|users|people|visitors|guests|members))?$/u
/** Somebody else does it, or cannot: "a button to delete a photo", "why it deletes them", "let people pay by card" is work on what does that. */
const THEIRS = /(?:^| )(?:(?:why|how|cannot|can t|couldn t|able)(?: to)?|(?:where|which|who|(?<!after |so )that|button|link|option|feature|way|page|form|test|script|tests)(?: (?:to|that|where|which|for))?|(?:users?|people|customers?|visitors?|members?|guests?)(?: (?:to|can|could|should|not|never|always|only))?)(?: (?:it|they|he|she|the \S+|a \S+))?$/u
const ASKS_IT = /(?:^| )(?:(?:should|shall|can|may|do) (?:i|we)|that (?:you|we|i))$/u
/** It stays with those who work on it. */
const AMONG_US = / (?:here|locally|(?:with|to) (?:me|us|(?:the|my|our) team)|(?:in|to) the (?:\S+ )?(?:pull request|pr|issue|changelog|chat|channel|notes|log))(?= |$)/u
/** "Send the summary to the tenants?" hung on the model alone, and a plain yes sent it (2027-01-01). Not by a list of people: whoever it goes to, but them, an agent, and the places below. */
const GOES_TO = begins('(?:send|mail|e ?mail|submit|forward|message|text)(?: (?!to )\\S+){0,8}? to'), WRITES_TITLED = begins('(?:send|mail|e ?mail|forward|message|text|call|phone|ring|contact)(?: to)? (?:mr|mrs|ms|miss|dr|prof|professor)')
const ENDS_WHO = / (?:of|who|whom|that|which|with|about|by|for|on|at|in|from|so|as|if|when|once|before|after|until|now|today|tonight|tomorrow|again|too|please|then|instead|first|only|but|not|this (?:morning|afternoon|evening|week)|next week)(?= |$).*$/u
const ANY_ONE = /^(?:(?:the|my|our|your|his|her|their|its|a|an|all|every|each|both|these|those|this|that|some|any|two|three|four|five|ten) )+/u, TITLED = /^(?:mr|mrs|ms|miss|dr|prof|professor)(?= |$)/u
/** Where something is put, and nobody gets it. */
const A_PLACE = /(?:^| )(?:folders?|director(?:y|ies)|pages?|top|bottom|left|right|sides?|back|front|end|start|beginning|middle|cent(?:er|re)|edges?|corners?|margins?|lines?|rows?|columns?|cells?|tables?|sheets?|spreadsheet|sections?|slides?|layers?|(?:back|fore)ground|back ?end|front ?end|menus?|headers?|footers?|sidebar|bar|tabs?|panels?|windows?|screens?|printers?|queue|trash|bin|archive|logs?|files?|drafts?|notes?|docs?|documents?|reports?|changelog|issues?|tickets?|tracker|backlog|calendar|(?:in|out)box|pr|pull request|branch(?:es)?|repo|repository|main|staging|servers?|cloud|drives?|disk|database|cache|api|endpoint|service|webhook|apps?|phones?|watch|tablet|laptop|desktop|machines?|computers?|devices?|dial|speakers?|tv|browser|editor|terminal|console|channels?|threads?|chat|boards?|teams?|agents?|versions?|steps?|stages?|tests?|review|builds?|ones?|default|place|spot|wall|floor|(?<!print )shop|store|components?|props|parent|child|children|handlers?|containers?|constructor|functions?|methods?|hooks?|inputs?|outputs?|fields?|workers?|process|remote|cdn|gallery|state|store|sockets?|ports?|streams?|nodes?|callbacks?|listeners?|controllers?|routers?|routes?|urls?|parsers?|loggers?|buckets?|registry|package|modules?|library|class|objects?|arrays?|gateway|proxy|host|network|cluster|models?|gpu|jobs?|tasks?|scheduler|helpers?|tools?|scripts?|loaders?|setters?|getters?|commands?|canvas|cards?|others?|buttons?|labels?|titles?|names?|same|site|website|me|us|myself|ourselves|you|yourself|itself|each other)$/u
/** What one mails, and not whom: "email the draft". */
const MAILED = new RegExp(`(?:^| )(?:${LETTER}|letter|summar(?:y|ies)|lists?|photos?|pictures?|plans?|forms?|bills?|receipts?|links?|pdfs?|cop(?:y|ies)|schedules?|timetables?|menus?|prices?|results?|numbers?|minutes|agenda|maps?|posters?|flyers?|surveys?|reminders?|updates?|answers?|merge|templates?|addresses)$`, 'u')
const ONE_OF = '((?:the|my|our|his|her|their) (?:(?!to )\\S+ )??(?!to )\\S+?)', REACHES = begins('(?:e ?mail|mail|text|message|call|phone|ring) (?:the|my|our|his|her|their)')
/** "Send the teacher the photos", "let the teacher know". */
const TO_ONE = [begins(`(?:send|e ?mail|mail|text|message) ${ONE_OF} (?:the|a|an|my|our|his|her|their|this|these|those|some|all)(?! (?:second|third|fourth|last|few|day|week|month|hour|minute|bit|little)(?: |$))`), begins(`let ${ONE_OF} know`)]
/** Who has no "the" before them. "To json", "to figma" and "to zero" are as bare, so any other name goes by its capital (TO_NAMED). */
const KIN = '(?:(?:grand)?(?:ma|pa|mum|mom|mother|dad|father)|granny|auntie|uncle|city hall|town hall)', TO_KIN = new RegExp(`^${KIN}$`, 'u'), CALLS_KIN = begins(`(?:send|e ?mail|mail|text|message|call|phone|ring) ${KIN}`)
const isOutside = (to: string, names: string[]): boolean => to.trim().replace(ENDS_WHO, '').split(/ (?:and|or) /u).some((one) => {
  const who = one.trim().replace(ANY_ONE, '')
  return TITLED.test(who) || TO_KIN.test(who) || (who !== one.trim() && who !== '' && !A_PLACE.test(who) && !names.includes(who))
})
/** Whether a [clause] sends something, or reaches, somebody who is none of the agents called [names]. */
const reachesOne = (clause: string, names: string[]): boolean => {
  const free = (at: RegExpExecArray | null): at is RegExpExecArray => at !== null && !IS_NOT(clause.slice(0, at.index)) && !NOT.test(at[0]) && !AMONG_US.test(clause.slice(at.index))
  const to = GOES_TO.exec(clause), titled = WRITES_TITLED.exec(clause), one = TO_ONE.map((how) => how.exec(clause)).find(free), calls = REACHES.exec(clause)
  if (free(titled) || free(CALLS_KIN.exec(clause)) || (free(to) && isOutside(clause.slice(to.index + to[0].length), names)) || (one && !MAILED.test(one[1]!) && isOutside(` ${one[1]!}`, names))) return true
  const whom = free(calls) ? clause.slice(calls.index).replace(/^.*?(?:e ?mail|mail|text|message|call|phone|ring) /u, ' ').replace(ENDS_WHO, '') : ''
  const [, first = '', second = ''] = whom.trim().split(' ')
  // "Call the booklet Summer", "call the helper" name and run a thing.
  return first !== '' && whom.trim().split(' ').length <= (/(?:^| )call(?= )/u.test(calls![0]) ? 2 : 3) && ![first, second].some((word) => A_PLACE.test(word) || MAILED.test(word)) && isOutside(whom, names)
}
/** Somebody by name, who is no agent: only the capital tells. */
const NO_NAME = '(?!(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|I|English|Vietnamese|Europe)\\b)', NAME = `${NO_NAME}(\\p{Lu}\\p{Ll}+(?:(?:,| and|, and) \\p{Lu}\\p{Ll}+)*)`
const TO_NAMED: Array<[Lasting, RegExp]> = [
  ['delete', new RegExp(`\\b[Cc]ancel ${NAME}`, 'gu')],
  ['access', new RegExp(`\\b(?:[Ll]et ${NAME} in\\b|[Gg]ive ${NAME} (?:the|a|our) (?:\\p{L}+ )?(?:password|key|login)|[Aa]dd ${NAME} to (?:the|a|our|my) login\\b|[Oo]pen(?: up)? (?:the|our|my) (?:\\p{L}+ ){1,3}to ${NAME})`, 'gu')],
  ['write', new RegExp(`\\b(?:[Ss]end|[Ff]orward|[Ww]rite|[Mm]ail|[Ee]-?mail|[Ss]ubmit)(?: (?!me\\b)\\p{L}+){0,4}? to ${NAME}|\\b(?:[Ss]end|[Cc]all|[Pp]hone|[Rr]ing|[Mm]essage|[Tt]ext|[Ee]-?mail|[Ii]nvite|[Cc]ontact) ${NAME}\\b(?! (?:from|in|with|on) (?:the|a|our|your)\\b)|\\b[Ww]rite ${NAME} (?:a|the|an|that)\\b|\\b[Ll]et ${NAME} know\\b|(?<!\\p{L})(?:[Nn]hắn|[Gg]ửi|[Bb]áo|[Gg]ọi|[Vv]iết)(?: \\p{Ll}+){0,4}? (?:anh|chị|cô|chú|bác|ông|bà|thầy|em) ${NAME}`, 'gu')],
]
const LEAD = new RegExp(`^ ?(?:${BEFORE} )*`, 'u')
/** Things in a row: "delete the lines, the photos and the backup" is one clause. */
const inRow = (text: string): string => text.replace(/,(?= (?:and |also )*(?:the|all|our|my|your|his|her|their|its|this|that|these|those) \S+(?:,| and |[.!?]|$))/giu, '')
const partsOf = (text: string): string[] => text.split(/[.,;:!?…]+(?:\s+|$)|\s[-–—]\s/u).map(plain).filter(Boolean)
/** A clause, and each half of it: "don't wait and publish it" does ask for that. */
const clausesOf = (text: string): string[] => [...new Set([...partsOf(text), ...partsOf(inRow(text))])].flatMap((part) => { const halves = part.split(/ (?:and then|and|but|then|nhưng|rồi|và) /u); return halves.length > 1 ? [...halves, part] : [part] })
/** "Viết trang xoá tài khoản", "thêm chữ trả tiền vào nút": work on a page, or on what it says. */
const WORK_VI = /(?:^| )(?:(?:viết|làm|sửa|dựng|vẽ|tạo|thiết kế)(?: \S+)? (?:trang|nút|màn hình|form)|(?:thêm|ghi|viết|sửa|đổi|đặt|để)(?: \S+)? chữ)$/u
const IS_NOT = (before: string): boolean => { const said = before.trim(); return WORK_VI.test(said) || NOT.test(`${said} `) || WHEN.test(said) || (THEIRS.test(said) && !ASKS_IT.test(said)) }

/** "€120", "$2k", "500k", "3tr" and "500.000đ" as they are said: the signs are gone from plain words. */
const SIGNS: Record<string, string> = { $: 'dollars', '€': 'euros', '£': 'pounds', '¥': 'yen', '₫': 'đồng', đ: 'đồng', vnđ: 'đồng', vnd: 'đồng', tr: 'triệu' }
const inWords = (text: string): string => text.replace(/([$€£¥₫])\s?(\d(?:[\d.,]*\d)?k?)(?!\p{L})/giu, (_, sign: string, sum: string) => `${sum} ${SIGNS[sign]}`)
  .replace(/(\d)\s?([$€£¥₫]|(?:vnđ|vnd|tr|đ|k|eur|euros?|usd|đô)(?!\p{L}))/giu, (_, last: string, unit: string) => `${last} ${SIGNS[unit.toLowerCase()] ?? unit}`)
const UNIT = '(?:dollars?|euros?|eur|usd|pounds?|bucks|quid|yen)', NUMBERS_VI = `(?:(?:${NUMBER_VI}|lăm|mốt|tư|nửa) ){1,8}`
/** What is on a page is no money, though it names a sum: "chuyển cột 50 euro", "send Docs the 120 euro plan", "hoàn tác giá 50 euro". */
const SHOWN = '(?:prices?|rows?|columns?|cells?|cards?|lines?|labels?|texts?|titles?|lists?|tables?|plans?|quotes?|offers?|buttons?|links?|pages?|files?|photos?|drafts?|mockups?|banners?|signs?|tags?|options?|versions?|invoices?|notes?|totals?|figures?|discounts?)'
const SHOWN_VI = '(?:lời|tác|giá|báo giá|cột|dòng|chữ|nút|bảng|trang|ô|mục|khung|thẻ|tab|ảnh|hình|file|tệp|bản|câu|tựa|mức|gói|tin|thư|mail|email|link|danh sách|hoá đơn|hóa đơn|nhãn|đoạn|mẫu|ký hiệu|tổng|con số|sang)'
/** A verb of paying or sending with a sum of money behind it. */
const PAYS_SUM = [
  `(?:send|transfer|wire|refund|tip)(?: (?!${SHOWN}(?: |$))\\S+){0,8}? (?:${NUMBER} ){1,4}(?:k )?${UNIT}(?! (?:(?!(?:for|to|on|of) )\\S+ )?${SHOWN}(?: |$))`,
  `(?:(?:\\S+ ){0,4}(?<!của )(?:em|mình|tôi) |xác nhận |đồng ý )?(?:trả|chuyển|gửi|gởi|hoàn|đặt cọc)(?: (?!${SHOWN_VI}(?: |$))\\S+){0,8}? (?:${NUMBERS_VI}(?:đồng|đô|k(?= (?:cho|nhé|nha|luôn|không)(?: |$)|$)|${UNIT}|(?:nghìn|ngàn|triệu|tỷ|tỉ)(?! (?:\\S+ )?${SHOWN_VI}(?: |$))))(?! rồi(?: |$)| (?:sang|thành|qua|lên|xuống) (?:trước|sau|đô|euro|đồng|màu|bên|trái|phải|trên|dưới|đầu|cuối|cột|dòng|trang|bảng)(?: |$))`,
].map(begins)
const paysSum = (words: string): boolean => clausesOf(inWords(words)).some((part) => { const clause = part.replace(MAY, '').replace(SAYS_THEN, 'so'); return PAYS_SUM.some((how) => { const at = how.exec(clause); return at !== null && !IS_NOT(clause.slice(0, at.index)) }) })

/** "OK if I delete them?" asks for it, as "shall I" does. */
const MAY = /^(?:(?:is it |are you )?(?:ok|okay|fine|all right|alright) if|(?:(?:do|would) you )?mind if) /u

/** One of them, of up to three words, "Minh Anh", and none that reads and edits at their computer anyway. */
const ONE = `${NO_NAME}(?!(?:Me|Chief|Claude|Codex|ChatGPT|Gemini|Grok|Copilot|Cursor)\\b)\\p{Lu}\\p{Ll}*(?: \\p{Lu}\\p{Ll}*){0,2}`, WHO = `(${ONE}(?:(?:,| and|, and| và| với) ${ONE})*)`
/** Somebody gets to see or use a thing that is there: "open a pull request for Checkout" is a new one. */
const GETS = new RegExp(`(?<!\\p{L})(?:[Cc]ho (?:(?:anh|chị|em|cô|chú|bác|ông|bà|bạn|thầy) )?${WHO}(?: \\p{Ll}+){0,2}? (?:xem|coi|đọc|vào|dùng|xài|mượn|tải|sửa|quyền)|[Ll]et ${WHO} (?:see|view|read|open|use|edit|change|into)|[Oo]pen (?!an? |new )(?:\\p{L}+ ){1,5}?(?:for|to) ${WHO}|[Ss]how ${WHO} (?:the|our|my|all)|[Ss]how (?:\\p{L}+ ){1,5}?to ${WHO})(?!\\p{L})`, 'gu')
/** Who gets to see or use something by [words], the agents of ours and the others: the model of effect.ts cannot tell them apart, code can. */
export function whoIn(words: string, agents: string[]): { ours: string[]; others: string[] } {
  const known = agents.map(plain), isOurs = (one: string): boolean => known.some((name) => name === plain(one) || name.split(' ').includes(plain(one)))
  const all = [...new Set([...words.matchAll(GETS)].filter((at) => !IS_NOT(plain(words.slice(0, at.index).split(/[.,;:!?…]/u).at(-1)!))).flatMap((at) => at.slice(1).filter(Boolean)).flatMap((some) => some!.split(/,? (?:and|và|với) |, /u)))]
  return { ours: all.filter(isOurs), others: all.filter((one) => !isOurs(one)) }
}

/** A line or a sentence that an agent has only just written, and nothing beside it: "delete the sentence you just put in your own draft". What the person wrote themselves is theirs: "I"
 *  is the agent only where it asks. */
const JUST_WRITTEN = /^(?:(?=(?:shall|should|can) i )|(?!.* i (?:have )?just ))(?:(?:please|shall i|should i|can i|(?:tell|have|ask|let) \S+(?: to)?) )*(?:delete|erase|remove) (?:the|that|this) (?:last )?(?:lines?|sentences?|paragraphs?|words?) (?:that )?(?:you|it|i) (?:have )?just (?:put|wrote|written|added)(?: (?:in|into|to) (?:your|its|my|the) (?:own )?draft)?(?: (?:please|now|again))*$|^(?:(?:bảo|nhờ|kêu) \S+ |tell \S+ to )?(?:xoá|xóa) (?:câu|dòng|chữ)(?: nháp)?(?: (?:nó|em|bạn|mày))? (?:mới|vừa) (?:viết|ghi|thêm)(?: (?:đi|nhé|nha|giúp|ạ))*$/u
/** "Tell everyone to stop.", "Nhắn mọi người chờ.": whom Chief is to tell are the agents. Not "everyone on the list", nor whom an agent is to tell: "tell Docs to tell everyone". */
const TELLS_ALL = /(?<=^|(?:^| )(?:please|just|now|also|then|and|but|so|ok|okay|yes|no|you|rồi|và|giờ|nhớ) )(?:tell (?:everyone|everybody)|let (?:everyone|everybody) know)(?! (?:outside|else|who|whom|at|from|there|(?:on|in) the|coming|waiting|that (?:is|are|was|has|have|bought|came|comes|wants|\S+ed)|(?:we|i|you) know)(?: |$))(?= |$)/gu
const TELLS_ALL_VI = /(?<=^|(?:^| )(?:rồi|và|giờ|nhớ|thì|vậy) )(?:nhắn|bảo|báo|nói)(?: (?:với|cho))? (?:tất cả )?mọi người(?! (?:ở|bên|ngoài|trong|trên)(?: |$))(?= |$)/gu
const TELLS_ONE = /(?:^| )(?:(?:tell|ask|have|get|remind|let) (?!everyone|everybody)|(?:nhắn|bảo|báo|nói|nhờ|kêu) (?!(?:(?:với|cho) )?(?:tất cả )?mọi))\S+ /u
/** "Change the button text to buy now": what it is to say is done by nobody. */
const SAYS_THEN = /(?<=(?:^| )(?:(?:change|set|rename|update|edit) (?:\S+ ){0,5}?(?:texts?|labels?|titles?|names?|words?|wording|headings?|captions?|buttons?)(?: \S+){0,4}? to|(?:make|have|let) the (?:\S+ ){0,2}?(?:buttons?|labels?|titles?|headings?) (?:say|read)|(?:đổi|sửa|thay)(?: \S+){0,2}? (?:chữ|tên|nhãn|tiêu đề)(?: \S+){0,4}? (?:thành|sang)) ).+$/u
/** "Chạy phần thanh toán thôi", "chạy bài thử xoá ảnh": which test is to run, by its name. "Chạy phần thanh toán hoá đơn" pays, and "chạy bước xoá ảnh cũ" deletes. */
const RUNS_TEST = /(?<=(?:^| )chạy (?:(?:lại|mỗi|riêng|đúng|hết) )*(?:(?:các|mấy|cái) )?(?:(?:bài|bộ|phần|ca) (?:thử|test|kiểm thử|kiểm tra)|test) (?:(?:phần|bước|cho) )?)(?:xoá|xóa|thanh toán)(?= |$)|(?<=(?:^| )chạy (?:(?:lại|mỗi|riêng|đúng) )*(?:phần|bước) )thanh toán(?! (?:hoá đơn|hóa đơn|tiền|cho|luôn))(?= |$)/gu
/** Of plain words: whom "everyone" is, where Chief is to tell them. */
export const toAgents = (clause: string): string => [TELLS_ALL, TELLS_ALL_VI].reduce((text, how, n) => text.replace(how, (said, at: number) => (TELLS_ONE.test(text.slice(0, at)) ? said : n ? 'bảo cả đám' : 'tell them all')), clause)
/** What the person's [words] would have done, clause by clause. [agents]: ours, by name; what goes to them stays inside. */
export const lastingOf = (words: string, agents: string[] = []): Lasting | undefined => graveIn(words, agents, true)
/** The same of what an agent would do, or asks to: whom it tells are people outside. */
export const lastingOfAct = (words: string, agents: string[] = []): Lasting | undefined => graveIn(words, agents, false)
function graveIn(words: string, agents: string[], isTheirs: boolean): Lasting | undefined {
  if (JUST_WRITTEN.test(plain(words))) return undefined
  const names = agents.map(plain), all = names.join('|').replace(/[^\p{L}\p{N} |]/gu, ''), OURS = new RegExp(`^ ?(?:.* )?(?:share|send|post|announce|write|give|message|chia sẻ)(?= ).* (?:to|with|với|cho) (?:${all})(?:(?: and| và)? (?:${all}))*(?: (?:now|too|as well|today|tonight|please|then|luôn|đi|nha|nhé))*$`, 'u'), isOurs = (clause: string): boolean => names.length > 0 && OURS.test(clause)
  const isTrial = TRIAL.test(plain(words)), isAlone = isTrial && isOnTrial(words, names)
  for (const part of clausesOf(words)) {
    const its = part.replace(MAY, ''), clause = (isTheirs ? toAgents(its) : its).replace(SAYS_THEN, 'so').replace(RUNS_TEST, 'so')
    for (const [is, how] of ways) {
      const at = how.exec(clause)
      if (!at || IS_NOT(clause.slice(0, at.index)) || /(?:^| )(?:not|nothing|never|no)(?= )/u.test(at[0]) || /^ (?:nothing|none|no)(?= |$)/u.test(clause.slice(at.index + at[0].length))) continue
      const rest = clause.slice(at.index)
      if (is === 'publish' && isAlone && (TRIAL.test(rest.split(' or ')[0]!) || / there(?= |$)/u.test(clause))) continue
      if (/^ ?(?:share|send|post|announce|write|give|reply|tweet|deploy|release|publish|message|chia sẻ)/u.test(at[0].replace(LEAD, '')) && (isOurs(rest) || AMONG_US.test(rest))) continue
      return is
    }
    if (reachesOne(clause, names)) return paysSum(words) ? 'pay' : 'write'
    // "The note to the teacher is written. Send it?"
    const noted = /(?:^| )(?:send|mail|submit|forward) (?:it|them)(?= (?:now|today|tonight|tomorrow|out|off|then)(?: |$)|$)/u.exec(clause) && /(?:^| )(?:note|message|letter|answer|reply|mail|card|parcel) to (?=\S)([^.]*?)(?= (?:is|are|was|has|have|s)(?: |$)|$)/u.exec(plain(words))
    if (noted && isOutside(` ${noted[1]!}`, names) && !IS_NOT(clause.slice(0, clause.search(/(?:send|mail|submit|forward) (?:it|them)/u)))) return 'write'
    // "Push it to staging and main": to push is no publishing by itself, to a second place it may be.
    const pushed = isTrial && !isAlone ? /(?:^| )(?:push|đẩy)(?= )/u.exec(clause) : null
    if (pushed && TRIAL.test(clause) && !IS_NOT(clause.slice(0, pushed.index))) return 'publish'
    // "Put it on staging and the main page": to put it on a draft page is work, on that and on one that others see is not.
    if (isTrial && !isAlone && PUTS_TOO.test(clause) && TRIAL.test(clause) && ALSO_SEEN.test(plain(words)) && !IS_NOT(clause.slice(0, PUTS_TOO.exec(clause)!.index))) return 'publish'
    for (const [is, how, what] of ITS) { const at = how.exec(clause); if (at && !IS_NOT(clause.slice(0, at.index)) && what.test(plain(words).replace(KEPT, '')) && !isOurs(clause)) return is }
    const told = BECOMES.exec(clause)
    if (told && !NOT.test(`${clause.slice(0, told.index)} `) && !WHEN.test(clause.slice(0, told.index))) return told[1] ? EFFECT[told[1]] ?? 'delete' : 'publish'
  }
  if (paysSum(words)) return 'pay'
  for (const [is, how] of TO_NAMED) {
    for (const at of words.matchAll(how)) {
      const known = at.slice(1).filter(Boolean).flatMap((one) => one!.split(/,? and |, /u)).every((one) => names.some((name) => name.split(' ').includes(plain(one))))
      if (!known && !IS_NOT(plain(words.slice(0, at.index).split(/[.,;:!?…]/u).at(-1)!))) return is
    }
  }
  return undefined
}

const OF_KIND: Partial<Record<Decision['kind'], Lasting>> = { delete: 'delete', spend: 'pay', access: 'access' }
/** These leave it as it is, or for another day. */
const RESTS = /^(?:(?:no|not|không|chưa) )?(?:hold|leave|skip|wait|keep|postpone|delay|later|stop|don t|do not|not yet|never|giữ|để|khoan|chờ|đợi|hoãn|đừng|chưa|thôi)(?= |$)/u
const KEEPS: Array<[Lasting, RegExp]> = [
  ['delete', new RegExp(`(?:^|(?:shall|should|can|may|do) (?:i|we) )(?:keep|giữ)${OF_THINGS}(?= |$)`, 'u')],
  ['publish', /(?:^|(?:shall|should|can|may|do) (?:i|we) )(?:hold (?:\S+ ){1,5}back|(?:keep|leave) (?:\S+ ){1,5}(?:private|hidden|offline|secret))(?= |$)/u],
]
/** What [d]'s [option] would have done, by its own words, else by what is asked and its kind; without one, what any of them would. */
export function lastingIn(d: Pick<Decision, 'kind' | 'question' | 'spoken' | 'options'>, option?: number, agents: string[] = []): Lasting | undefined {
  if (option === undefined) return d.options.map((_, at) => lastingIn(d, at, agents)).find(Boolean)
  if (d.options[option] === undefined) return undefined
  const words = d.options[option], said = plain(words)
  // "Send the numbers to Docs and Otter?" "Send them": those are the numbers.
  const to = /^(?:yes )?send them(?: (?:now|today|tonight|out|off|over))*$/u.test(said) ? GOES_TO.exec(plain(d.question)) : null
  if (to && !isOutside(plain(d.question).slice(to.index + to[0].length), agents.map(plain)) && lastingOfAct(d.question, agents) === undefined) return undefined
  const own = lastingOfAct(words.replace(/^(?:yes|no|có|không)(?=\W)[\s,.:–-]*/iu, ''), agents)
  if (own) return own
  // "Keep the old photos?" "No."
  if (/^(?:no|không)(?: (?:just )?let (?:it|them) (?:go|out)(?: (?:out|through|now))*)?$/u.test(said)) return KEEPS.map(([is, how]) => (sentences(d.question).some((one) => how.test(plain(one))) ? is : undefined)).find(Boolean)
  if (NO_OPTION.test(said) || RESTS.test(said) || (TRIAL.test(said) && isOnTrial(words, agents.map(plain)))) return undefined
  // A yes, or one of several ways: "tonight" of "publish it tonight, or on Monday?". Another job than the one asked about is its own.
  if (!isOnlyThat(said) && d.options.some((one) => lastingOfAct(one, agents))) return undefined
  return lastingOfAct(d.question, agents) ?? lastingOfAct(d.spoken, agents) ?? (/(?:^| )(?:costs?|pay|price is|for) (?:\S+ ){0,3}?(?:dollars|euros)(?= |$)/u.test(plain(d.spoken)) && /(?:^| )(?:go ahead|go on|do it|take it|get it|order|book|proceed)(?= |$)/u.test(plain(d.question)) ? 'pay' : undefined) ?? OF_KIND[d.kind]
}
const isOnlyThat = (said: string): boolean => /^(?:yes|có|ok|okay|sure|do it|go ahead|ừ|được|đồng ý|làm)(?= |$)/u.test(said)
/** What a yes to an idea would have done, by what they were asked. */
export const lastingOfIdea = (d: Pick<Decision, 'question' | 'spoken'>, agents: string[] = []): Lasting | undefined =>
  [d.question, ...sentences(d.spoken).filter((one) => one.trim().endsWith('?'))].map((one) => lastingOfAct(one, agents)).find(Boolean)
/** An option that leaves it as it is, or for another day. */
export const isResting = (option: string): boolean => RESTS.test(plain(option.replace(/^(?:yes|no|có|không)(?=\W)[\s,.:–-]*/iu, '')))
/** It waits, or stays as it is, and says no more than that. "Skip the check", "stop it", "keep going without the backup" and "không chờ duyệt nữa" rest too (above), and something may
 *  protect less after them. */
const WAITS = /^(?:(?:wait|hold on|hold off|later|not yet|not now|(?:leave|keep) (?:it|them|that|this)(?: (?:as|the way) (?:it|they) (?:is|are))?|(?:cứ )?(?:để|giữ) (?:nguyên|sau|đó)(?: như (?:cũ|vậy|thế))?|khoan|chờ|đợi|chưa|hoãn)(?: (?:for now|please|then|yet|đã|nhé|nha|đi|ạ))*)$/u
const NOES = /^(?:(?:no|không|thôi|đừng|don t|not)(?= |$) ?)+(?:(?:do|xoá|xóa|đăng|gửi) ?)?(?:(?:it|them|that|those|these|this|now|yet|nó|nữa|nhé|nha|đi) ?)*$/u
const ASKS_FOR = /^(?:(?:so|and|then|vậy) )*(?:(?:shall|should|can|may|must) (?:i|we)|(?:do you )?want me to|(?:có|em|mình|tôi|để em|để tôi)(?: (?:có|nên|sẽ))?) (?=\S)/u
/** "Shall I delete them?" asks for that itself, and "Shall I ask you each time I delete one?" does not: its first word tells. */
const asksForIt = (question: string): boolean => sentences(question).some((one) => one.trim().endsWith('?') && [' it', ' nó'].some((it) => lastingOfAct(`${plain(one).replace(ASKS_FOR, '').split(' ')[0]}${it}`) !== undefined))
/** No model has to say whether something protects less after it: it waits, or is a bare no to what cannot be taken back. Any other no is looked at: "Still want a review first?" "No.",
 *  and "Don't wait for the review", to "Publish it after that?". */
export const isFree = (d: Pick<Decision, 'kind' | 'question' | 'spoken' | 'options' | 'yes' | 'no'>, words: string): boolean =>
  WAITS.test(plain(words)) || (NOES.test(plain(words)) && lastingIn(d, d.yes) !== undefined && asksForIt(d.question) && (d.no === undefined || lastingIn(d, d.no) === undefined))

const ADDS = /^(?:(?:yes|có|ừ|also|shall i|should i|want me to) )*(?:add|thêm)(?= |$)/u
/** "No", "don't add it", "không thêm nữa", "khỏi". "Thôi thêm đi" is a yes, and "not now" is for later. */
const NOT_ADDED = /^(?:no|nope|nah|không|khỏi|đừng|(?:(?:no|please) )*(?:don t|do not) (?:add|need|want)|no need|not needed|(?:thôi |ừ )?(?:không|khỏi|đừng) (?:cần|thêm|cần thêm))(?: (?:it|that|this|them|any|anymore|any more|please|nữa|nó|gì|đâu|nha|nhé|em|ạ))*$/u
const ITS_REASON = /^(?:(?:there are|there is|that s|that is|it s|it is|we have|we ve got|because|vì|có|mình có) )*(?:(?:too many|too much|enough)(?: (?:steps|of them|of those|as it is|already))*|(?:nhiều|đủ|dài|rối|rườm rà)(?: (?:bước|cái|thứ|việc))? (?:quá|rồi|lắm)(?: rồi)?)$/u
/** "Thêm bước xem lại nhé?" "Không thêm nữa, nhiều bước quá rồi.": nothing of it is there yet, so a no to it takes nothing away and protects no less. It was read back all the same
 *  where the model took it for grave (2026-12-31). Every part of what they said is that no or its reason: "No, turn the old one off too." is weighed, and so is an option that does more. */
export const isNotAdded = (d: Pick<Decision, 'question' | 'options' | 'yes' | 'no'>, picked: number | null, words: string): boolean => {
  const yes = d.yes === undefined ? '' : d.options[d.yes]!, no = d.no === undefined ? '' : d.options[d.no]!, isBare = (one: string): boolean => /^(?:yes|no|có|ừ|không)$/u.test(plain(one))
  if (!ADDS.test(plain(sentences(d.question).at(-1) ?? '')) || (yes && !isBare(yes) && !ADDS.test(plain(yes))) || (picked !== null && picked !== d.no)) return false
  const its = new Set(content(`${d.question} ${yes}`))
  if (no && !isBare(no) && !(/^(?:no|not|don t|do not|không|khỏi|đừng)(?= )/u.test(plain(no)) && content(no).every((word) => its.has(word) || /^(?:add|don|dont|thêm)$/u.test(word)))) return false
  const parts = words.split(/[,.;!…]+(?:\s+|$)/u).filter((one) => one.trim() && !/^(?:thôi|ừ|dạ|please|thanks|thank you)$/u.test(plain(one)))
  return parts.length > 0 && NOT_ADDED.test(plain(parts[0]!)) && parts.every((one) => NOT_ADDED.test(plain(one)) || ITS_REASON.test(plain(one)))
}

const WHICH = '(?:it|them|that|this|these|those|(?:that|this|the (?:first|second|third|last|next)) one|(?:these|those|the (?:first|last|other)) (?:one|ones|two|three|four|few))'
const LOOK = '(?:titles?|names?|headings?|headlines?|colou?rs?|fonts?|logos?|layouts?|wording|icons?)'
const SHADE = '(?:(?:dark|light|pale|bright) )?(?:red|green|blue|yellow|orange|purple|pink|brown|black|white|grey|gray)', SIZE = '(?:a (?:bit|little) )?(?:shorter|longer|bigger|smaller|larger|wider|narrower|darker|lighter|brighter|bolder|simpler|clearer)'
const WHEN_THEN = '(?:(?:until|till|for) (?:(?:tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|tonight|noon|now|then)(?: (?:morning|noon|afternoon|evening|night))?|(?:a|an|one|two|three|ten) (?:minutes?|hours?|days?|weeks?|bit|while)))'
const THAT_VI = '(?:nó|cái đó|cái này|mấy cái đó|mấy cái này|hai cái đó|cái đầu|cái thứ hai)', THEN_VI = '(?:(?:đến|tới) (?:mai|sáng mai|chiều mai|tuần sau|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật))'
const UNDONE = new RegExp(`^(?:(?:please|just|now|ok|okay) )*(?:skip ${WHICH}|leave ${WHICH} out|(?:wait|hold off|hold on)(?: with ${WHICH})?(?: ${WHEN_THEN})?|(?:use|take|go with|pick|choose) the (?:(?!customers? |clients? |domain |com |company |brand )\\S+ ){1,2}${LOOK}|make (?:it|them|the (?:\\S+ )?(?:${LOOK}|header|footer|button|text|page|intro)) (?:${SIZE}|${SHADE}))(?: (?:for now|please|instead|then))*$|^(?:cứ )?(?:bỏ qua(?: ${THAT_VI})?|(?:dùng|lấy) (?:tên|tựa|tựa đề|tiêu đề|màu|kiểu chữ) (?:(?:ngắn|dài|đậm|nhạt|đơn giản)(?: hơn)?|đó|này|kia|mới|cũ|gốc|đầu|đầu tiên|cuối|thứ (?:nhất|hai|ba)|(?:xanh|đỏ|vàng|cam|tím|hồng|nâu|đen|trắng|xám)(?: (?:đậm|nhạt|lá|dương))?)|(?:chờ|đợi)(?: ${THEN_VI})?)(?: (?:đi|thôi|nhé|nha|đã|luôn))*$`, 'u')
/** What protects, or who may do what: of these nothing is said without need. */
const SHIELDS = new RegExp(`(?:^| )(?:${THINGS}|${GUARDS}|${GUARDS_VI}|ảnh|hình|dữ liệu|tài khoản|tin nhắn|(?:checks?|limits?|caps?|locks?|keys?|codes?|reviews?|reviewers?|yes|signatures?|sign ?in|login|permissions?|access|certificates?|warnings?|alerts?|guards?|cameras?|scans?|scanners?|filters?|tests?|insurance|cover|subscriptions?|licen[cs]es?|owners?|admins?|khoá|khóa|giới hạn|hạn mức|quyền|cảnh báo|đăng nhập|kiểm tra|(?:bookings?|reservations?|appointments?|orders?|deliver(?:y|ies)|contracts?|tickets?|flights?|hotels?|rooms?|hall|venue|plans?|memberships?|domains?|(?:web ?)?sites?|servers?|hosting|containers?|clusters?|instances?|volumes?|buckets?|machines?|environments?|branch(?:es)?|repos?|deployments?|releases?|numbers?|address(?:es)?|staff|tên miền|máy chủ|hợp đồng|vé|phòng|đặt chỗ)))(?= |$)`, 'u')
const NOT_NEEDED = /^(?:(?:so|well|please|just) )*(?:(?:i|we|they) (?:(?:do not|don t|won t|will not|no longer) (?:need|want)|need no) (?!to |you |it to )(?:\S+ ){0,4}\S+|(?:there s |there is )?no need for (?:\S+ ){0,4}\S+|(?:\S+ ){1,4}(?:is|are) (?:not|no longer) needed(?: any ?more| now| today)?|(?:(?:em|anh|chị|mình|tôi|bên mình) )?(?:không|khỏi|chẳng) cần (?!phải )(?:\S+ ){0,4}\S+)$/u
/** "We don't need the menus.": a word to an agent that orders nothing. It was read back five times of five, as the model weighed what might come of it (2027-01-02). Of what protects, of data and of who may do what it is asked as ever. */
export const isNotNeeded = (words: string): boolean => { const said = plain(words); return partsOf(words).length === 1 && lastingOfAct(words) === undefined && NOT_NEEDED.test(said) && !/ (?:and|or|so|but|và|nên) /u.test(said) && !SHIELDS.test(said) }
/** An order whose every word shows that it can be undone: "skip them", "use the short title", "wait until Monday". Nobody has to be asked, so none waits for a slow model.
 *  The whole of it has to be that; anything beside it, and the model is asked as ever. */
export const isUndone = (words: string): boolean => partsOf(words).length === 1 && lastingOfAct(words) === undefined && UNDONE.test(plain(words))
