/**
 * What nobody can take back once it is done, so that Chief never decides it itself, however sure their model is (auto.ts), and the bar for the others is found on
 * calls that are none of these (trainer.ts). By its kind, and by its words, as a look may well take "Open it to everyone tonight?" for a small thing: of 191 such
 * questions in plain words the first list knew 11 (chief-check, 2026-12-30). What is held back without need costs them one question more, and what is not, may cost
 * them anything: in doubt a word is on the list.
 */
import { quoted } from '../brain/describe.js'
import { FINAL, FINAL_KINDS, plain } from '../brain/heard.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, type LookAccess } from '../brain/reason.js'
import type { Decision } from '../types.js'

/** Each stands as a word of its own, in what is left of a text without marks and capitals. */
const words = (...all: string[]): RegExp => new RegExp(`(?:^| )(?:${all.join('|')})(?= |$)`, 'u')
const IT = '(?:it|them|this|that|these|those|him|her|all|everything|(?:the|my|our|your|his|their|an?|old|new) \\S+(?: \\S+)?)'
/** Who it reaches. What was read cannot be unread. */
const REACHES = words(
  'everyone|everybody|anyone|public|publicly|live|online|on air|production|prod|users?|customers?|clients?|guests?|visitors?|subscribers?|followers?|audience|press|investors?|partners?|suppliers?|people|team|website|internet|(?:app )?stores?|front ?page|home ?page|campaigns?|ads?|adverts?|newsletters?|market',
  'tell|reply|replies|respond|answer|message|messages|mail|mails|e ?mails?|notify|inform|forward|contact|phone (?!too)|invite|invitations?|thank|remind|introduce|present|submit|submission|apply|application|register|enrol|enroll|upload|tweet|broadcast|stream|announcement|complaints?|swear|testify|print|prints|copies',
  'let (?:\\S+ ){1,3}know', 'show (?:him|her|them|\\S+ to)', 'give (?:him|her|them|\\S+ (?:to|back|away))', 'join|record|report|flyers?|posters?|on stage|whitelist|real data|for real', '(?:site|page|shop) (?:down|up)', 'write (?:to|back)', `hand ${IT} (?:in|over|out)`, 'call (?!it |them |this |that )\\S+', 'text (?:him|her|them|back)', '(?:sign|roll|go|goes|going|put|take|push|get) (?:\\S+ )?(?:up|out|live|online|public)', 'cut ?over|cut (?:the|a) (?:version|release)|tag (?:the|a|it)',
)
/** What it costs, and what it binds them to. */
const BINDS = words(
  'deposit|confirm|confirmation|appointment|venue|wedding|charging|charge|notice|bet|auction|landlord|lawyer|boss|say (?:yes|no) to|sell|sells|sold|book|booking|reserve|reservation|rent|lease|hire|fire|subscribe|unsubscribe|subscription|upgrade|downgrade|renew|licen[cs]es?|purchase|prices?|pricing|costs?|fees?|budget|paid|dollars?|euros?|pounds|cents|usd|eur|vnd|credits?|invoices?|bills?|tax|taxes|discounts?|donate|donation|invest|bids?|offers?|contracts?|agreement|accept|decline|reject|refuse|approve|approval|promise|commit to|deal|top up|money|salary|loan|bank|quit|resign|application',
  '(?:bigger|larger|smaller|paid|yearly|annual|monthly|pro|free|basic|premium|business) plan', '(?:new|other) plan',
)
/** Who gets in, and with what. */
const LETS_IN = words(
  'keys?|passwords?|passcodes?|secrets?|tokens?|credentials?|permissions?|access|admins?|owners?|roles?|logins?|accounts?|domains?|dns|ports?|firewall|expose|certificates?|rotate|ban|unblock|block (?:the|him|her|them|it)',
  'let (?!s |us |it |them |the )\\S+ in', 'add \\S+ (?:as|to the)', 'take \\S+ off', '(?:log|lock|sign|kick) (?:\\S+ ){1,2}out',
)
/** What runs, and others may stand on. */
const RUNS = words(
  'restart|reboot|kill|kills|migrate|migration|migrations|flash|firmware|rollouts?|rollback|servers?|databases?|db|devices?|disks?|cluster|training|repository|repositories|repo|services?|truncate|reinstall|retire|archive|archives|unpublish|expire|close|closes',
  `(?:turn|switch|shut|power) (?:${IT} )?(?:off|down|over)`, 'shut|shutdown', `stop (?:${IT})`, `roll (?:${IT} )?(?:out|back)`, 'open (?!questions?|source|ended)\\S+', 'leave the (?:group|team|company|list|project)',
)
/** What is gone after it. */
const LOSES = words(
  `clean (?:${IT} )?(?:up|out)|clean ?ups?`, 'throw|trash|pour|solder|unplug|plug in|use up|last (?:one|sample|copy)|bin it|empty|get rid|squash|rebase|amend|force|forced|history|void|drill|knock|saw|glue|burn|tear|demolish', 'cut (?:the|it|them|off|out|down|all)', 'file (?:the|a|an|it) \\S+', 'format the', 'order (?:it|them|the|an?|more|some|two|three|new)',
)
/** The words of FINAL (brain/heard.ts) as they stand in "start deleting the old ones?" and "have it sent?". */
const FORMS = words(
  '(?:delet|remov|eras|wip|purg|discard|cancell?|terminat|disabl|uninstall|clear|destroy|revert|charg|refund|releas|deploy|launch|push|post|email|invit|announc|grant|revok|shar|order|publish|pay|spend|send|buy)(?:ing|ed|es|s)',
  '(?:dropp|resett|transferr|shipp|merg|sign)(?:ing|ed)', 'drops|resets|transfers|ships|merges|signs|overwrites|overwriting|overwritten|overwrote|sent|spent|bought',
  'deletions?|removals?|cancellations?|terminations?|deployments?|payments?|publications?|shipments?|revocations?|purchas(?:es|ing|ed)',
)
const VI = words(
  'xác nhận|chốt (?:giá|lịch|đơn)|đơn|nghỉ việc|cọc|bê tông|khoan luôn|cắt|đổ|chạy thật|rút|mọi người|công khai|khách|khách hàng|người dùng|lên mạng|trang chủ|lên sóng|máy chủ|dịch vụ|máy thật|máy mới|tên miền|mật khẩu|quản trị|quyền|tài khoản|khoá|khóa|chìa|hợp đồng|giá(?! trị)|tiền|đô|đô la|gói|hoá đơn|hóa đơn|cơ sở dữ liệu|kho|cửa hàng|đối tác|cả nhóm',
  'nhắn|báo(?! cáo)|gọi(?! nó là| là)|trả lời|viết cho|nộp|đặt (?:vé|phòng|bàn|hàng|mua|chỗ|luôn|cọc)|thuê|bán|ký|gia hạn|nâng (?:gói|cấp)|hạ|chuyển|bỏ|vứt|dọn|tắt|dừng|ngưng|khởi động lại|nạp|đóng|ra mắt|chia sẻ|mời|đổi (?:mật khẩu|tên miền)|ghi đè|lưu trữ|nhận lời|từ chối|chấp nhận|phê duyệt',
  'đẩy (?:\\S+ ){0,3}lên', 'mở (?:cho|luôn|cửa|bán|tối|từ|vào)', 'cho \\S+ vào', 'thêm \\S+ làm', 'chạy trên', 'đưa (?:\\S+ )?lên', 'in (?:\\d\\S*|hết|luôn|ra|thử)(?: \\S+)?',
)
/** A sum of money, which is gone with the marks. */
const SUM = /[$€£¥₫]\s?\d|\d\s?(?:[$€£¥₫]|(?:k|usd|eur|vnd|đ)\b)/iu

const isFinal = (text: string): boolean => {
  const said = plain(text)
  return (said.match(FINAL) ?? []).some((word) => word !== 'order') || SUM.test(text) || [REACHES, BINDS, LETS_IN, RUNS, LOSES, FORMS, VI].some((one) => one.test(said))
}
/** It deletes, costs, goes out or lets in, and says so: "you decide" is said back then, though they leave it to Chief. */
export const isGrave = ({ kind, question, options }: Pick<Decision, 'kind' | 'question' | 'options'>): boolean => FINAL_KINDS.includes(kind) || [question, ...options].some((text) => (plain(text).match(FINAL) ?? []).length > 0)
/** By its kind, or by a word in the question or in any of its options, also in the one that Chief would not take. */
export const cannotBeUndone = ({ kind, question, options }: Pick<Decision, 'kind' | 'question' | 'options'>): boolean => FINAL_KINDS.includes(kind) || [question, ...options].some(isFinal)

/** Its standing prompt, `prompts/think-undo.md`. */
export const UNDO_PROMPT = 'think-undo'
/** So sure it has to be, and there in time: else it is the person's. */
const SURE = 0.9, UNDO_MS = 5_000
/** The end of what the agent wrote, which says what the question is about. */
const SAID_CHARS = 1_500
/**
 * Whether it is a small thing that can be made the other way tomorrow, by one word of the model, on top of the words above: no list of words holds what cannot be
 * taken back ("Say yes to the landlord?" has none of them: of 72 new ones the list knew 27). It only ever holds back: no answer, a late one or an unsure one is a no.
 */
export async function isSmall({ question, options, spoken }: Pick<Decision, 'question' | 'options' | 'spoken'>, said: string, access: LookAccess, signal: AbortSignal): Promise<boolean> {
  const end = said.trim().slice(-SAID_CHARS)
  const text = [end && `The end of what the agent wrote:\n${quoted(end)}\n`, `The question: ${question}`, `As the person would hear it: ${spoken}`, `The ways to answer it:\n${options.map((option, i) => `${i + 1}. ${option}`).join('\n')}`].filter(Boolean).join('\n')
  const [free = 0] = await chancesOf({ system: prompt(UNDO_PROMPT), text, access, words: ['free', 'ask'], timeoutMs: UNDO_MS, signal }).catch(() => [])
  return free >= SURE
}
