/**
 * Passwords and PINs as a person says them: "The password is sunflower", "I set it to …", "Log in with guest and …". No shape tells such a value from
 * a word, so it goes by where it stands: whatever follows a password's name and "is" is the value, but for the words below, which say something about
 * it. In doubt it is masked: a word too much is a small thing, a password said in a room is not (2026-12-31).
 *
 * A code, a key or a phrase that opens something is the same under another name, but those words mean other things as well: what a code of a door or of
 * the staff is may be any word, and of "the code" only what no word looks like.
 *
 * Only what stands within NEAR letters of such a name is looked at, so a long text costs its length.
 */
const NEAR = 240
const BEFORE = 160
/** How many words a value has at most. */
const VALUE_WORDS = 10

const words = (list: string): Set<string> => new Set(list.normalize('NFC').split(/\s+/).filter(Boolean))

/** A name whose value may be any word; one of digits alone; and one so short that only a value no word looks like counts. */
const NAMES = new RegExp(String.raw`(?<![\p{L}\d_./-])(?:(pass(?:words?|codes?|phrases?|wd)|mật khẩu|mat khau)|(pin(?:\s(?:code|number))?|otp|(?:door|gate|alarm|access|entry|security|verification|confirmation|login|unlock|one-time|2fa|lock|safe|your|the|my)\scode|mã\s(?:pin|otp|cửa|khoá|khóa|mở\s(?:cửa|khoá|khóa)|xác\s(?:nhận|minh|thực)|bảo\smật))|(pass|pwd|mk))(?![\p{L}\d_]|[-./(=]\S)`, 'giu')
const LOGIN = /(?<![\p{L}\d_-])(?:log(?:ged|ging)?[ -]?(?:in|on)|sign(?:ed|ing)?[ -]?(?:in|on)|login|cred(?:ential)?s|đăng nhập)(?![\p{L}\d_-])/giu
const USERS = /(?<![\p{L}\d_-])(?:log(?:ged|ging)?[ -]?(?:in|on)|sign(?:ed|ing)?[ -]?(?:in|on)|login|user(?:name)?|account|wi-?fi|ssid|network|router|đăng nhập|tài khoản|mạng)(?![\p{L}\d_-])/iu

/** Behind the name: a thing of a password's, and not the password. */
const THINGS = words(`box boxes field fields input inputs form forms page pages reset resets manager managers policy policies rule rules prompt prompts screen button
  label hash hashes hashing length file files check checks checker strength hint hints column row variable generator generation store storage change changes reuse recovery
  protection reminder email mail link flow dialog entry owner test tests logic error errors validation requirement requirements icon toggle section step placeholder name
  auth authentication authenticator setting settings parameter argument option key keys vault list history expiry rotation format type handling part text textbox value values
  managers' login logins dots stars screen's attempt attempts
  helper helpers module modules modal component components service library method methods function functions grant banner tooltip toast widget card endpoint`)
const VI_THINGS = /(?:^|[\s"'“(])(?:ô|trường|nút|khung|hộp|trang|form|màn hình|độ dài|quản lý|chính sách|quy tắc)(?:\snhập)?\s$/iu

/** How a password is, in one word. Before another word that says nothing here it is the first of a phrase ("correct horse …"). */
const STATES = words(`correct incorrect wrong right strong stronger weak short long simple secret safe good bad old new hidden empty visible plain missing private public random
  unique different same similar fine ready blank clear common easy hard important valid invalid open closed locked`)
/** What says something about a password and is none, or belongs to the sentence. */
const PLAIN = new Set([...STATES, ...words(`a an the this that these those it its my your our their his her what whatever which who whose where wherever when how why here there
  not no never none nothing something anything everything one ones some any all both each either neither enough too very so more most less least much quite rather
  also again only even already yet soon later today tomorrow yesterday tonight once twice always often sometimes usually
  if in on at of by for from with without within into onto over under after before behind between during since until till per via as about like than then or and but because while
  to be been being is was are were am do does did done has have had having can could will would shall should may might must need needs needed
  required requires optional set unset stored saved kept hashed encrypted masked redacted typed entered pasted copied sent shared shown displayed asked changed updated rotated reset
  generated created made given used reused accepted rejected refused denied checked verified validated tested found lost forgotten expired leaked exposed compromised removed deleted
  cleared written read printed logged sanitized supplied provided protected known unknown unchanged added configured defined expected ignored included mentioned moved passed picked
  placed remembered replaced revealed salted stripped trimmed truncated undefined null true false nil default missing sensitive temporary permanent
  last own held gone installed absent restarted committed filled rewritten place offline online queued split tempting inherited flushed
  persistent reusable revoked linked trusted pinned granted learned stopped said named chosen built pushed sorted fixed handled covered enabled disabled turned written
  working failing broken coming going getting expiring stopping blocking causing
  up out off down back away still now just use uses using try retry check look see ask enter type choose pick continue proceed login log sign get go wait run
  open test work works finish start match matches matters differ differs least longer shorter larger better best worse worst ok okay yes please thanks well maybe perhaps
  numeric alphanumeric boolean value word words phrase string text name number code variable placeholder character characters letters letter digits digit symbols sign minimum maximum mandatory
  me you us them him i we they he she someone somebody anyone everybody nobody people user users admin's
  gì một bắt cần của để do đúng sai đủ quá rất không chưa đã đang sẽ được bị như cái chuỗi mật bí riêng tạm mặc cũ mới xong cùng thứ tự duy ai sao thế nào vậy đây đó này
  có ít nhiều điều phần chỗ nơi bản số chữ trống yếu mạnh ngắn dài an khác giống dùng lấy và hoặc hay nhưng thì mà nên vì với từ ở trong ngoài trên dưới rồi nhé nha nhe ạ ơi
  cho đi luôn nó mình bạn em anh chị tôi tao mày là làm bằng lại nữa hết hiện màu kiểu dạng
  hỏng kẹt lỗi gi mot bat can cua de dung sai du qua rat khong chua da dang se duoc bi nhu cai rieng cu moi xong ai sao nao vay roi nhe o trong ngoai tren duoi`)])
/** With what one signs in, by name. */
const PROVIDERS = words(`google apple github gitlab bitbucket microsoft azure okta slack facebook twitter discord linkedin amazon aws autonomous claude codex openai anthropic sso saml oauth oidc
  ldap email mail phone sms password passwords passkey passkeys username token tokens key keys face touch id fingerprint 2fa mfa otp totp pin magic link links qr code codes cookie cookies credentials`)
const ARTICLES = words('a an the this that any every some same your my our his her their its')
const FILLERS = words('now still just actually currently simply probably maybe always only also set changed reset updated switched called again temporarily been hiện vẫn đang chỉ')
const NUMBERS = words('zero oh one two three four five six seven eight nine double không một hai ba bốn năm sáu bảy tám chín')
const UNITS = words(`character characters chars letters digits digit symbols words bytes bits long times days day hours hour minutes minute seconds weeks months years lines files tests commits errors % ký chữ số dòng lần ngày giờ phút`)
const IS = words("is was are were be 's ’s it's it’s equals as là thành la thanh")

/** A code of a place or of people, a key of a network, a phrase that brings an account back. */
const PLACES = String.raw`staff|employee|gate|(?:front |back |side )?door|alarm|garage|building|house|home|locker|vault|safe|elevator|lift|entrance|keypad|parking|burglar|disarm|shed|cabin|flat|apartment|office|lobby|cleaner['’]?s?|visitor|guest|wi-?fi|network|hotspot|master|emergency|bike|bicycle|padlock|mailbox|storage room|server room|meeting room`
/** A code that one signs in with, which is as well a piece of a program: how that is said to be is no value. */
const ACCESS = String.raw`access|entry|security|verification|confirmation|unlock|lock|one-time|2fa|login|log-in|sign-in|recovery|backup|secret|admin|invite|invitation|member|membership|activation|auth|authentication|authorization|reset|override|personal|private|pass|pairing`
const VI_PLACES = String.raw`nhân viên|cổng|báo động|cửa|khoá|khóa|két|nhà|toà nhà|tòa nhà|phòng|thang máy|gara|hầm|bãi xe|gửi xe|khách(?!\shàng)|thành viên|truy cập|đăng nhập|ra vào|vào|mở (?:cửa|cổng|khoá|khóa|két)|xác (?:nhận|minh|thực)|bảo (?:mật|vệ)|an ninh|bí mật|khôi phục|dự phòng|kích hoạt|mời|wi-?fi|văn phòng|tủ|cá nhân|quản trị|admin`
/** [list] without its marks too, as many type it. */
const bare = (list: string): string => list.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
const VI = `${VI_PLACES}|${bare(VI_PLACES)}`
const CODES = new RegExp(String.raw`(?<![\p{L}\d_./-])(?:((?:${PLACES})\s(?:code|key|combination)|(?:alarm|safe|gate|secret|magic)\sword|(?:mã|ma)\s(?:${VI})|(?:khoá|khóa)\s(?:cửa|cổng|két|tủ|nhà|kho|số|xe|phòng))|((?:${ACCESS})\scode)|((?:backup|recovery|seed|secret|security|safe|magic|access|unlock|emergency|mnemonic)\s(?:phrase|words?)|security\sanswer|answer\sto\s(?:the|your|my|a)\ssecurity\squestion|(?:cụm từ|cum tu|từ|tu|câu|cau|chuỗi|chuoi)\s(?:khôi phục|khoi phuc|dự phòng|du phong|bí mật|bi mat))|(code|combination|combo|secret|token|wi-?fi|hotspot|mã)|(key|khoá|khóa)|(pass|pwd?|mk))(?![\p{L}\d_]|[-./(=]\S)`, 'giu')
/** "The bike lock opens with 3 8 0 5.", "Office door: 7741#": digits beside what they open, with no name of their own. */
const OPENED = /(?<![\p{L}\d_-])(?:lock|padlock|door|gate|safe|vault|alarm|locker|garage|cửa|cổng|két|tủ|khoá|khóa|báo động)(?:\s(?:opens?|unlocks?|mở)\s(?:with|by|bằng)|:)\s(\d(?:[\s-]?\d){2,11})(?=[.,;!?#*)]|\s(?:to|for|and|on|at|và|để|nhé|nha)\s|\s*$)/gimu
/** Codes and keys of which none opens anything: by the word before, and in Vietnamese by the one behind. */
const HARMLESS = words(`color colour dress status error exit return response http country area zip postal post language locale source region currency bar qr product item sample example morse machine byte
  native legacy generated vs visual claude codex open test client server exception reason hex ascii unicode char character airport ticker sku style layout license-plate tax hs
  design css theme next cache primary foreign sort partition object index lookup json dict map react storage config arrow enter shift escape tab hot shortcut public group routing row column translation i18n query answer piano major minor`)
const VI_HARMLESS = words(`màu lỗi nguồn vạch bưu vùng quốc trạng hàng đơn sản qr thuế tiền ngôn số hoá hóa giảm trả thoát lệnh chứng máy nhị sinh từ chính ngoại`)
/** Between the name and its "is": of what, since when. */
const OF = words('for of to on at in now still from has have should will must would changed của cho ở đang mới new vẫn hiện để vào cua dang moi')
/** How a piece of a program is said to be. */
const HOW = /(?:ly|ed|ing|able|ible|ful|less|ous)$|['’]s$|^(?:messy|clean|cleaner|cleanest|simpler|faster|slower|fast|slow|tidy|tidier|buggy|dead|duplicate|identical|complex|solid|sound|flaky|brittle|stale|nested|scattered|spread|part|half|mostly|nearly|almost|fully|partly|legacy|native|async|green|red|ugly|nice|neat|great|perfect|terrible|awful|modular|generic|shorter|longer|smaller|bigger|written|broken|split|shared|live|merged|mine|yours|ours|theirs|code|clearer|worth|proof|robust)$/i
/** Joined words that are said of something: a small one stands among them. */
const JOINERS = /(?:^|-)(?:of|to|the|and|by|in|out|up|for|or|as|a|is|not|non|well|end|side|date|time)(?:-|$)/i

/** What a second value in the sentence is said of. */
const AGAIN = words('one ones it that this')
const SETTING = /(?<![\p{L}])(?:set|sets|setting|chang(?:e|ed|es|ing)|ma(?:ke|de|king)|updat(?:e|ed|ing)|reset(?:ting)?|switch(?:ed|ing)?|rotat(?:e|ed|ing)|turn(?:ed)?|đổi|đặt|chuyển)(?![\p{L}])/iu
/** Said of how something is, and no value though a hyphen joins it. */
const JOINED = /-(?:sensitive|insensitive|only|encoded|generated|supplied|provided|protected|hashed|encrypted|time|character|characters|digit|letter|word|side|based|free|in|out|up|on|off|to|set|safe|like|less|specific|length|long|lived|chosen|term|readable|strength|wide|level|service|entry|text|made)$/i
const CODE = /^(?:[$%<{@/~]|\.{1,2}\/|https?:|process\.|import\.|os\.|env\b|secrets?\.|vars\.|config\.|settings\.|options\.|this\.|self\.|req\.)|\w\(|^[\w./-]+\.(?:txt|json|ya?ml|env|md|tsx?|jsx?|dart|sh|py|toml|log)$|\[secret\]/i

interface Token { start: number; end: number; core: string; low: string; /** Its clause ends with it. */ ends: boolean; isListed: boolean; quote: boolean; closes: boolean; /** In brackets of its own: no part of what stands before it. */ opens: boolean; from: number; to: number }

function tokensIn(text: string, at: number): Token[] {
  const all: Token[] = []
  for (const { 0: raw, index } of text.matchAll(/\S+/g)) {
    const head = /^["'`“‘«([*_]*(?![’'`]s$)/.exec(raw)?.[0].length ?? 0, isMine = raw.includes('[secret]')
    const tail = isMine ? 0 : /["'`”’»)\]*_.,;:?…]*$/.exec(raw.slice(head))![0].length
    const from = isMine || /^['’]s$/.test(raw) ? 0 : head, inner = raw.slice(from, raw.length - tail), core = /[\p{L}\d]/u.test(inner) || raw === '/' ? inner : ''
    all.push({
      start: at + index, end: at + index + raw.length, core, low: core.toLowerCase(), ends: /[.,;:!?…]["'`”’»)\]*_]*$|[)\]”»]$/.test(raw), isListed: raw.endsWith(','), quote: /["'`“‘«]|\*\*/.test(raw.slice(0, from)), closes: /["'`”’»]|\*\*/.test(raw.slice(raw.length - tail)), opens: /^[([]/.test(raw),
      from: at + index + from, to: at + index + raw.length - tail,
    })
  }
  return all
}

/** One that no word looks like: a digit or a sign in it, or more than two words joined. */
const isMadeUp = (core: string): boolean => /\d|[^\p{L}'’-]/u.test(core) || (core.match(/\p{L}-(?=\p{L})/gu)?.length ?? 0) > 1
/** What an agent says of its work: a thing that somebody made up to be let in has none of these. */
const WORK = words(`router routers printer printers server servers network networks login logins tests test build builds deploy deploys page pages card cards draft drafts sign signs log logs disk
  rate limit timeout restart restarted rebooting rolled back lint pr prs branch branches merge merged commit commits vault key keys code codes till tills file files version versions
  says said agrees agree wants want asked asks got sent stored revoked deleted removed added moved made passed pass passes failed fail fails broken looks look left hit busy unreachable jammed full clean live
  online offline down up back off out denied blocked waiting first second third half almost change changes battery keypad low dead access
  máy thẻ trang bản lỗi hết mất khách giấy mạng gửi lưu xoá xóa thêm bỏ sửa hỏng chạy`)
/** [isPlain]: a word that says nothing of itself ("the", "bản"), and no other. */
export const isOfWork = (text: string, isPlain = false): boolean => text.normalize('NFC').toLowerCase().split(/[^\p{L}\d'’-]+/u).some((one) => PLAIN.has(one) || (!isPlain && (WORK.has(one) || THINGS.has(one))))
const isPlain = ({ core, low }: Token): boolean => !core || PLAIN.has(low) || JOINED.test(core) || CODE.test(core)

/** Where the value ends that begins at [i]: a quote's end, or the last word before one that goes on with the sentence. */
function valueEnd(all: Token[], i: number, isMany = false): number {
  const last = Math.min(all.length, i + VALUE_WORDS) - 1
  if (all[i]!.quote) for (let to = i; to <= last; to++) if (all[to]!.closes) return to
  let to = i
  while (to < last && !all[to]!.ends && !all[to + 1]!.opens) {
    const next = all[to + 1]!, isAnd = isMany && /^(?:and|và|or|hoặc)$/.test(next.low) && to + 2 <= last && !isPlain(all[to + 2]!)
    if (isAnd) { to += 2; continue }
    if (isPlain(next)) break
    to++
  }
  return to
}

/** Digits, alone or in groups, or three and more of them as words; -1 where none begins at [i]. */
function codeEnd(all: Token[], i: number, isBeside: boolean): number {
  let to = i - 1, signs = 0
  for (; to + 1 < all.length && (to < i || !all[to]!.ends && !all[to + 1]!.opens); to++) {
    const { core, low } = all[to + 1]!
    if (/^[\d-]{1,12}$/.test(core) && /\d/.test(core)) signs += core.replace(/-/g, '').length
    else if (NUMBERS.has(low)) signs++
    else if (!isBeside && to < i && /^(?=.*\d)(?=.*[A-Z])[A-Z\d-]{4,12}$/i.test(core)) return to + 1
    else break
  }
  return to >= i && signs >= 3 && !UNITS.has(all[to + 1]?.low ?? '') ? to : -1
}

/** The value that begins at [i] behind a password's name, as the places of its letters. */
function valueAt(all: Token[], i: number, kind: 'any' | 'code' | 'short', isMany = false, isBeside = false): [number, number] | null {
  const one = all[i]
  if (!one?.core) return null
  const upTo = (to: number): [number, number] => [one.from, all[to]!.to]
  if (kind === 'code') { const to = codeEnd(all, i, isBeside); return to < 0 ? null : upTo(to) }
  if (CODE.test(one.core) || JOINED.test(one.core)) return null
  if (NUMBERS.has(one.low)) {
    const to = codeEnd(all, i, true)
    if (to >= 0) return upTo(to)
    if (UNITS.has(all[i + 1]?.low ?? '')) return null
  }
  if (isMadeUp(one.core)) return /^\d+$/.test(one.core) && UNITS.has(all[i + 1]?.low ?? '') ? null : upTo(valueEnd(all, i, isMany))
  if (kind === 'short') return null
  const next = all[i + 1], isPhrase = STATES.has(one.low) && !one.ends && next !== undefined && !isPlain(next) && !isMadeUp(next.core)
  return isPlain(one) && !isPhrase && !one.quote ? null : upTo(valueEnd(all, i, isMany))
}

/** The sentence from [at] on, and the next one where it goes on about "it"; and the one before [at], from its start. */
function sentenceFrom(text: string, at: number): string {
  const near = text.slice(at, at + NEAR), line = near.split('\n', 1)[0]!, end = /[.!]["'`”’)]*(?=\s+(?!it\b|nó(?=\s)))|\?["'`”’)]*(?=\s|$)/i.exec(line)
  return end ? line.slice(0, end.index + end[0].length) : line
}
const sentenceTo = (text: string, at: number): string => /(?:^|[.!?](?=\s)|\n)([^\n]*)$/.exec(text.slice(Math.max(0, at - BEFORE), at).replace(/^.*(?:[.!?]\s|\n)/s, ''))?.[1] ?? ''

function near(text: string, at: number, name: string, kind: 'any' | 'code' | 'short', before = sentenceTo(text, at)): Array<[number, number]> {
  const found: Array<[number, number]> = [], end = at + name.length
  if (VI_THINGS.test(before)) return found
  const isInCode = /[{}()=;<>"'`]/.test(before.replace(/(?<=\p{L})['’]s(?=\s)/gu, ''))
  // In code and in what a machine wrote something else stands beside the name: its own patterns know those (redact.ts).
  const isSaid = /^(?:['’]s\s|[*_"”’)]{0,3}[,.;:!?]?(?:\s|$))/.test(text.slice(end, end + 8))
  const after = isSaid ? tokensIn(sentenceFrom(text, end), end).filter(({ core }) => core) : [], first = after[0], isMany = /s$/i.test(name)
  const isNext = !/^\s*[.,;!?)]/.test(text.slice(end, end + 8))
  if (first && isNext && (THINGS.has(first.low) || THINGS.has(after[1]?.low ?? '') && /^['’]s$/.test(first.low))) return found
  let upTo = 0
  for (let i = 0; i < after.length - 1; i++) {
    const { low } = after[i]!
    if (after[i]!.from < upTo) continue
    const isSet = /^(?:to|from|sang|từ)$/.test(low) && SETTING.test(`${before} ${text.slice(end, after[i]!.start)}`)
    if (kind === 'short' ? low !== 'là' : !isSet && !(IS.has(low) && (!found.length || /^it['’]s$/.test(low) || AGAIN.has(after[i - 1]?.low ?? '')))) continue
    let value = i + 1
    while (value < after.length - 1 && FILLERS.has(after[value]!.low) && !after[value]!.ends) value++
    if (after[value]!.low === 'to' && value < after.length - 1) value++
    if (/^(?:the|my|a)$/.test(after[value]!.low) && /^(?:word|phrase|number|string|code)$/.test(after[value + 1]?.low ?? '') && after[value + 2]) value += 2
    const its = valueAt(after, value, kind, isMany)
    if (its) { found.push(its); upTo = its[1] }
  }
  // "Here is the password: sunflower on staging."; what code writes so is a name, and the other patterns know the rest.
  // "Mật khẩu wifi khách: …": of what, before its colon.
  const ofWhat = /^((?:\s[\p{L}-]{1,12}){0,3})\s?:\s/u.exec(text.slice(end, end + 45))?.[1]?.trim().split(/\s+/).filter(Boolean)
  const listed = ofWhat?.length ?? 0, isListing = ofWhat !== undefined && (!listed || /^m[ậa]t/i.test(name) && ofWhat.every((one) => /^(?:mới|cũ|moi|cu|của|cua)$/i.test(one) || !PLAIN.has(one.toLowerCase())))
  if (kind === 'any' && first && !found.length && isListing && /^m[ậa]t/i.test(name)) {
    const its = valueAt(after, listed, kind)
    if (its) found.push(its)
  } else if (kind === 'any' && first && !found.length && isListing && !listed && /^[\p{L}-]+$/u.test(first.core) && !/\p{Ll}\p{Lu}/u.test(first.core) && !/pass|secret|token|key|cred/i.test(first.core)
    && !/^\s?[?(=[]/.test(text.slice(first.end, first.end + 2)) && !isPlain(first) && !isInCode && (/^\p{Lu}/u.test(name) || /\s$/.test(before)) && !ABOUT_IT.test(before)) {
    const its = valueAt(after, 0, kind)
    if (its) found.push(its)
  }
  // "PIN: 2580", "The PIN for the door: 2580".
  if (kind === 'code' && !found.length && !isInCode) {
    const its = /^(?:\s(?:mới|cũ|code|now)|\s(?:for|of|to|on|của|cho|vào)(?:\s[\p{L}-]{1,12}){1,4})?\s?:(?=\s)/iu.exec(text.slice(end, end + 60)), from = its ? end + its[0].length : 0
    const all = its ? tokensIn(text.slice(from, from + 60).split('\n', 1)[0]!, from).filter(({ core }) => core) : [], to = codeEnd(all, 0, true)
    if (to >= 0 && !/^,\s*$|^\s?[}\]]/.test(text.slice(all[to]!.to, all[to]!.to + 3))) found.push([all[0]!.from, all[to]!.to])
  }
  // "Is the password sunflower?", "with user guest and password sunflower", "PIN 2580".
  // "pass" is a word of its own ("a pass 5 s apart"): beside it only letters with digits are one.
  if (first && isNext && (kind !== 'short' || /^(?=.*\d)(?=.*[a-z])[a-z\d!@#$%^&*-]{6,}$/i.test(first.core)) && !/^["”*_]{0,3}\s?[:=<>|&?]/.test(text.slice(end, end + 5))) {
    const isAsked = /(?:^|\s)(?:is|was|are)\s(?:\S+\s){0,3}$/i.test(before) && !/\p{L}+\s(?:is|was|are)\s(?:\S+\s){0,3}$/iu.test(before)
    const isBare = !/^[(#[{]/.test(text.slice(first.start, first.end))
    const isListed = USERS.test(before) && /(?:[,;/]|\s(?:with|and|và|với)(?:\s(?:the|a|my))?)\s*$/i.test(before)
    const its = valueAt(after, 0, kind, false, true)
    if (its && (kind === 'code' && isBare && (isAsked || !/^pin$/.test(name)) || kind !== 'code' && isAsked || (isMadeUp(first.core) ? first.core.length >= 4 && isBare && !/^[\p{L}/]+$|-to-/u.test(first.core) : isListed && after[valueEnd(after, 0)]!.to <= its[1] && (after.length <= VALUE_WORDS && its[1] === after.at(-1)!.to || after.find(({ to }) => to === its[1])!.ends)))) found.push(its)
  }
  // "password sunflower", and nothing more on its line.
  if (kind === 'any' && first && !found.length && /^(?:\s(?:mới|cũ|moi|cu))?\s$/i.test(text.slice(end, after.at(-1)!.from)) && !/\n/.test(text.slice(end, after.at(-1)!.from)) && /^\s*(?:(?:the|my|your|our|new|old|admin|wi-?fi|and|và|user|guest)\s+)*$/i.test(before)) {
    const its = after.at(-1)!
    if (!isPlain(its) && !THINGS.has(its.low) && !HOW.test(its.core) && !/\p{L}s$/u.test(its.core) && /^[.!"'”’\s]*$/.test(text.slice(its.to).split('\n', 1)[0]!)) found.push([its.from, its.to])
  }
  // "Sunflower is the new password.", "Use sunflower as the password."
  if (kind !== 'short' && !THINGS.has(isNext ? first?.low ?? '' : '')) {
    const said = tokensIn(before, at - before.length).filter(({ core }) => core)
    let verb = said.length - 1
    while (verb >= Math.max(0, said.length - 5) && !/^(?:is|was|as|are|là|làm)$/.test(said[verb]!.low) && !said[verb]!.ends) verb--
    if (verb > 0 && verb >= said.length - 5 && /^(?:is|was|as|are|là|làm)$/.test(said[verb]!.low) && !said[verb - 1]!.ends) {
      let from = verb - 1
      const isValue = (one: Token): boolean => (kind === 'code' ? /^[\d-]{3,12}$/.test(one.core) : !isPlain(one))
      if (isValue(said[from]!)) {
        while (from > 0 && verb - from < VALUE_WORDS && !said[from - 1]!.ends && isValue(said[from - 1]!)) from--
        if (isMadeUp(said[from]!.core) || !ARTICLES.has(said[from - 1]?.low ?? '')) found.push([said[from]!.from, said[verb - 1]!.to])
      }
    }
  }
  return found
}

/** "Log in with guest and …": the second of two that are said beside each other, where neither is a way to sign in. */
function signedIn(text: string, at: number, name: string): [number, number] | null {
  const all = tokensIn(sentenceFrom(text, at), at).filter(({ core }) => core)
  const isLogin = /^(?:log-?in|đăng nhập)$/i.test(name) && /^\s?:/.test(text.slice(at, at + 2)), isGiven = /^cred/i.test(name) || isLogin, by = isGiven && /^\s?:/.test(text.slice(at, at + 2)) ? -1 : all.findIndex(({ low }) => /^(?:with|using|as|is|are|bằng|với|là)$/.test(low)), who = all[by + 1], and = all[by + 2], what = all[by + 3]
  if (by < 0 && !(isGiven && all.length) || by > 6 || !who || !and || !what || !/^(?:and|with|và|với|\/)$/.test(and.low)) return null
  if ([who, what].some((one) => isPlain(one) || PROVIDERS.has(one.low))) return null
  if (isLogin && !isMadeUp(what.core)) return null
  if (!isGiven && /^(?:is|are|là)$/.test(all[by]!.low) && !isMadeUp(what.core)) return null
  const to = valueEnd(all, by + 3)
  return isMadeUp(what.core) || all[to]!.ends || to === all.length - 1 ? [what.from, all[to]!.to] : null
}

/** Of whom or of what it is, which in Vietnamese stands behind it. */
const PARTS = words('wifi wi-fi khách hàng nhà quán tài khoản quản trị email máy chủ người dùng admin mạng của api cách loại kiểu mẫu phương nhất tuỳ tùy')
/** What gives one before its name, "with the password …", and what goes on behind it, "… works for the guests". */
const BY = /(?<!\p{L})(?:with|by|uses?|using|takes?|types?|enters?|say|says|bằng|dùng|nhập|gõ|với)\s(?:(?:the|a|this|our|their|guest|staff|wi-?fi|new)\s)*$/iu
/** What is said of it and no name for it: "left for the password: …". */
const ABOUT_IT = /(?<!(?:value|suggestion|choice|idea|proposal|pick|one|words?|giá trị|gợi ý|đề xuất)\s)(?<!\p{L})(?:for|of|about|on|của|cho|về)\s(?:(?:the|our|a|guest|staff|new|wi-?fi)\s)*$/iu
/** The name alone on its line, or in its cell. */
const ALONE = /^[\s*_>|-]*(?:(?:the|our|new|guest|staff|wi-?fi|router|network)\s)*$/iu
const IT_IS = /(?:^|[.!?:]\s|^[-*]\s)(?:(?:the|our|your|my|guest|staff|wi-?fi|new)\s)+$/iu, DOES = /^(?:works?|opens?|goes|went|lets?|gets?)$/
/** "The guest password stays …": as "is", where more than one word comes that says nothing of how it is. */
const STAYS = /^(?:stays|stayed|remains|became|becomes|giữ)$/
const CHOSE = /^(?:chose|chosen|choose|picked|pick|took|chọn|lấy)$/

/** The words from [i] on that are nothing but a value: [least] to five of them, up to the end of what they stand in, or to [goesOn]. */
function wordsAt(all: Token[], i: number, least: number, goesOn?: RegExp): [number, number] | null {
  let to = i
  for (; to < all.length; to++) {
    const one = all[to]!
    if (to > i && (one.opens || goesOn?.test(one.low))) { to--; break }
    if (isPlain(one) || /^\d+$/.test(one.core) || THINGS.has(one.low) || PARTS.has(one.low) || HOW.test(one.core) || to - i > 4) {
      // "marble otter for now": the sentence goes on.
      if (to > i && /^(?:for|as|on|at|from|to|until|cho|ở|từ|đã|để)$/.test(one.low)) { to--; break }
      return null
    }
    if (one.ends) break
  }
  to = Math.min(to, all.length - 1)
  if (to - i + 1 < least || goesOn && !goesOn.test(all[to + 1]?.low ?? '')) return null
  return [all[i]!.from, all[to]!.to]
}

/** So many letters behind its name are read for one: five words, and what stands before them. */
const BESIDE = 120
/** A password behind its name with no "is" between: "with the password …", "password (…)", "a new password, …", "password (for the guests): …". */
function beside(text: string, at: number, name: string, before: string): Array<[number, number]> {
  // In code and in data each value has its own rule (redact.ts).
  const end = at + name.length, rest = text.slice(end, end + NEAR)
  if (/[{}=<>]/.test(before) || /^["']\s?:\s*["'{[]/.test(rest)) return []
  const isVi = /^m[ậa]t/i.test(name), all = /^["”’*_]{0,3}[,\s]/.test(rest) ? tokensIn(sentenceFrom(text, end).slice(0, BESIDE), end).filter(({ core }) => core) : [], first = all[0]
  if (VI_THINGS.test(before) || (first && !/^["”’*_]{0,3}[,(]/.test(rest) && THINGS.has(first.low))) return []
  // What stands between its name and its colon says whose it is, or of what sort. [line]: what goes on behind that, on the same line or the next.
  const head = /^((?:\s\([^()\n]{1,40}\)|\s[\p{L}\d'’-]{1,16}){0,8})["”*_]{0,3}\s?:(\s*(?:```\w{0,12}\n)?)(?=\S)/u.exec(rest), from = end + (head?.[0].length ?? 0)
  const wordsIn = (from: number, to: number, least: number): [number, number] | null => { const own = tokensIn(text.slice(from, to), from).filter(({ core }) => core), its = own.length ? wordsAt(own, 0, least) : null; return its && its[1] >= own.at(-1)!.to ? its : null }
  const lineBefore = /[^\n]*$/.exec(text.slice(Math.max(0, at - BEFORE), at))![0]
  // "| Wi-Fi password | marble otter |", and under a line that is its name alone.
  const cell = /\|[^|\n]*$/.test(lineBefore) ? /^[*_]{0,2}\s{0,9}\|([^|\n]{3,60})\|/.exec(rest) : /^[*_]{0,3}\s?\n{1,2}([^|\n]{3,60})(?=\n|$)/.exec(rest)
  if (cell && ALONE.test(lineBefore.replace(/^.*\|/, '|'))) { const to = end + cell[0].length, its = wordsIn(to - cell[1]!.length - (cell[0].endsWith('|') ? 1 : 0), cell[0].endsWith('|') ? to - 1 : to, isVi ? 3 : 2); if (its) return [its] }
  const behind = head ? tokensIn(text.slice(from, from + BESIDE).split('\n', 1)[0]!, from).filter(({ core }) => core) : [], told = behind[0]
  if (head && told && !/[({[]/.test(text[told.start]!)) {
    if (told.core.length >= 6 && /\d/.test(told.core) && /\p{L}/u.test(told.core) && /^[\p{L}\d!@#$%^&*+?-]+$/u.test(told.core) && !CODE.test(told.core) && !JOINED.test(told.core) && !/^\d+\p{L}{1,3}$|^(?:sha|md|aes|rsa|utf|oauth|argon|base|hs|rs)-?\d+\w{0,4}$/iu.test(told.core) && (told.ends || told.closes || !behind[1] || isPlain(behind[1]))) return [[told.from, told.to]]
    const isOf = /^(?:\s(?:(?:for|of|to|on|cho|của|ở)(?:\s[\p{L}-]{1,16}){1,4}|(?:you|they|we) (?:asked for|wanted|need)))?(?:\s(?:mới|cũ|đây|khách))*(?:\s\([^()]*\))?$/u.test(head[1]!), isAlone = text.slice(from, from + NEAR).split('\n', 1)[0]!
    const its = isOf && !ABOUT_IT.test(before) ? wordsAt(behind, 0, /\)$/.test(head[1]!) && ALONE.test(lineBefore) ? 1 : isVi ? 3 : 2) : null
    if (its && /^["'`”’*_.!)\s]*(?:\(|$)/.test(isAlone.slice(its[1] - from))) return [its]
  }
  const gap = first && text.slice(end, first.from)
  if (first && /^(?:\s(?:mới|cũ))?\s["“«]$/.test(text.slice(end, all.find(({ quote }) => quote)?.from ?? end))) { const i = all.findIndex(({ quote }) => quote), to = valueEnd(all, i); return isPlain(all[i]!) ? [] : [[all[i]!.from, all[to]!.to]] }
  let its: [number, number] | null = null
  const inside = /^(?:\s(?:mới|cũ|khách|wifi))*\s\(([^()\n]{3,60})\)/u.exec(rest)
  if (inside) { const start = end + inside[0].length - 1 - inside[1]!.length, own = tokensIn(inside[1]!, start).filter(({ core }) => core); its = own.length ? wordsAt(own, 0, isVi ? 3 : 2) : null; if (its && its[1] < own.at(-1)!.to) its = null }
  else if (first && gap === ', ' && /(?<!\p{L})(?:a|one|một)?\s?new\s$/iu.test(before)) { its = wordsAt(all, 0, 2); if (its && !/^["”’.!\s]*$/.test(text.slice(its[1], its[1] + 40).split('\n', 1)[0]!)) its = null }
  // "The password, marble otter, is on the card."
  else if (first && gap === ', ' && IT_IS.test(before)) { its = wordsAt(all, 0, 2); if (its && text[its[1]] !== ',') its = null }
  else if (first && /^\s["“*]*$/.test(gap!)) its = BY.test(before) ? wordsAt(all, 0, isVi ? 3 : 2) : IT_IS.test(before) ? wordsAt(all, 0, 2, DOES) : null
  if (!its) { const i = all.findIndex(({ low }) => STAYS.test(low)); if (i >= 0 && i < 4) its = wordsAt(all, all[i + 1]?.low === 'là' ? i + 2 : i + 1, 2) }
  // "They chose marble otter for the guest password."
  if (!its && !/^\s?[\p{L}]/u.test(rest) || !its && isVi) {
    const said = tokensIn(before, at - before.length).filter(({ core }) => core), by = said.findLastIndex(({ low }) => CHOSE.test(low)), to = said.findLastIndex(({ low }) => /^(?:for|cho)$/.test(low))
    if (by >= 0 && to > by + 2 && said.slice(by + 1, to).every((one) => !isPlain(one) && !THINGS.has(one.low) && !PARTS.has(one.low) && !HOW.test(one.core))) its = [said[by + 1]!.from, said[to - 1]!.to]
  }
  return its ? [its] : []
}

type Opens = 'place' | 'access' | 'phrase' | 'code' | 'key' | 'short'
/** Tests pass too. */
const PASSES = /(?:^|[\s(])(?:tests?|ca|suite|build|ci|cases?|all|both|will|to|must|should|can|not|đều|đã|chưa|lần|check)\s$/iu

/** One that is no word, no version, no file and nothing said of a program: pieces joined, or letters with digits. */
function isKeyLike({ core }: Token, kind: Opens): boolean {
  if (CODE.test(core) || JOINED.test(core) || JOINERS.test(core) || /[_./:\\@#]/.test(core) || /^v?\d+(?:-\d+)*$/i.test(core)) return false
  const isMixed = /\d/.test(core) && /\p{L}/u.test(core), joins = core.match(/[\p{L}\d]-(?=[\p{L}\d])/gu)?.length ?? 0
  return joins > 1 || isMixed && (joins > 0 && core.length >= 6 || kind !== 'key' && core.length >= 4 && !/^\d+\p{L}{1,2}$/u.test(core))
}

/** Whose "pass" is a password. */
const OWNED = /(?:wi-?fi|router|network|email|mail|account|admin|server|login|bank|user)\s$/i
/** Of "the pass is …", which tests have too: only one that no word looks like. */
function passAt(all: Token[], i: number): [number, number] | null {
  const one = all[i]!, isMixed = /^(?=.*\p{L})(?=.*[\d!@#$%^&*+?])[\p{L}\d!@#$%^&*+?-]{6,}$/u.test(one.core)
  return isKeyLike(one, 'key') || isMixed && !CODE.test(one.core) && !JOINED.test(one.core) ? [one.from, one.to] : null
}

/** The value of a code that begins at [i]. */
function codeAt(all: Token[], i: number, kind: Opens): [number, number] | null {
  const one = all[i]
  if (!one?.core) return null
  const clause = (): number => { let to = i; while (to < all.length - 1 && !all[to + 1]!.opens && (!all[to]!.ends || all[to]!.isListed)) to++; return to }
  if (kind !== 'key') {
    const to = codeEnd(all, i, true)
    if (to >= 0 && (kind !== 'code' || all[to]!.to - one.from >= 4)) return [one.from, all[to]!.to]
  }
  if (isKeyLike(one, kind)) return [one.from, all[kind === 'code' || kind === 'key' ? i : valueEnd(all, i)]!.to]
  if (kind === 'key' || CODE.test(one.core) || JOINED.test(one.core) || JOINERS.test(one.core)) return null
  // Words that end on a number, as no sentence about a program does.
  const last = valueEnd(all, i), isCounted = last - i >= 2 && NUMBERS.has(all[last]!.low) && !isPlain(one) && !HOW.test(one.core)
  if (kind === 'code') return isCounted ? [one.from, all[last]!.to] : null
  if ((kind === 'access' || kind === 'short') && !one.quote && !isCounted && HOW.test(one.core)) return null
  const its = valueAt(all, i, 'any')
  return its && kind === 'phrase' ? [its[0], all[clause()]!.to] : its
}

/** "The staff code is …", "The key for the map service is …", "Mã cổng: …", "Use … as the gate code". */
function opens(text: string, at: number, name: string, kind: Opens): Array<[number, number]> {
  const end = at + name.length, before = sentenceTo(text, at), loose = kind === 'code' || kind === 'key', isShort = kind === 'short'
  if (isShort && PASSES.test(before)) return []
  if (loose && HARMLESS.has(/([\p{L}\d-]+)\s$/u.exec(before)?.[1]?.toLowerCase() ?? '')) return []
  // "The staff code? It's …" goes on behind its mark.
  const isSaid = /^(?:['’]s\s|[*_"”’)]{0,3}[,.;:!?]?(?:\s|$))/.test(text.slice(end, end + 8)), start = loose ? end : end + (/^\?\s+/.exec(text.slice(end, end + 4))?.[0].length ?? 0)
  const after = isSaid ? tokensIn(sentenceFrom(text, start), start).filter(({ core }) => core) : [], first = after[0]
  const isNext = start > end || !/^["'”’*_]*\s*[.,;!?)]/.test(text.slice(end, end + 8)), isListing = /^["'”’*_]*\s?:\s/.test(text.slice(end, end + 6))
  const isVi = /^(?:m[ãa]|kho[áa]|khóa|mk)(?:\s|$)/i.test(name) || after.slice(1, 5).some(({ low }) => low === 'là' || isShort && low === 'la')
  if (first && isNext && !isListing && THINGS.has(first.low)) return []
  // In code it is a field.
  if (isListing && isShort && /[{}()=;<>"'`[\]]/.test(before + text.slice(end, end + 60).split('\n', 1)[0]!)) return []
  // "All gates pass: 42 of them": of "pass:" only one word alone on its line.
  if (isListing && /^pass$/i.test(name) && (!/(?:^|wi-?fi\s)$/i.test(before) || after.length !== 1 || /^\d{1,3}$/.test(first!.core))) return []
  if (isListing && loose && (/[{}()=;<>"'`[\]]/.test(before) || !/^\p{Lu}/u.test(name) && !/\p{L}\s$/u.test(before))) return []
  if (isListing) { const its = first && (kind === 'place' || !HOW.test(first.core)) && codeAt(after, 0, kind === 'access' ? 'code' : kind); return its ? [its] : [] }
  const found: Array<[number, number]> = []
  // Its "is" follows at once, or behind what it is of.
  if (first && isNext && !(isVi && loose && VI_HARMLESS.has(first.low))) for (let i = 0; i < Math.min(after.length - 1, 9); i++) {
    const { low, ends } = after[i]!, isListed = ends && (isVi || i > 0) && text.slice(after[i]!.to, after[i]!.end) === ':'
    const isSet = /^(?:to|from|sang|từ|thành|thanh)$/.test(low) && SETTING.test(`${before} ${text.slice(end, after[i]!.start)}`)
    const isBegun = kind === 'phrase' && /^(?:starts?|begins?)$/.test(low) && after[i + 1]!.low === 'with' && i + 2 < after.length
    if (IS.has(low) || isSet || isListed || isBegun) {
      let value = i + (isBegun ? 2 : 1)
      while (value < after.length - 1 && FILLERS.has(after[value]!.low) && !after[value]!.ends) value++
      if (after[value]!.low === 'to' && value < after.length - 1) value++
      // "The pass is green" is said of tests.
      const its = isShort && /^pass$/i.test(name) && !/^l[àa]$/.test(low) && !OWNED.test(before) ? passAt(after, value) : codeAt(after, value, kind)
      if (its) found.push(its)
      if (/^(?:from|từ)$/.test(low)) continue
      break
    }
    if (ends || i === 0 && !OF.has(low) && !isVi || isVi && i > 4) break
  }
  if (first && isVi && kind === 'code' && isNext && /^\d{4,8}$/.test(first.core) && !UNITS.has(after[1]?.low ?? '')) found.push([first.from, first.to])
  if (first && kind === 'code' && isNext && /^\s\d{3}[\s-]?\d{3}(?!\d|\s\p{L})/u.test(text.slice(end, end + 10))) found.push([first.from, end + /^\s\d{3}[\s-]?\d{3}/.exec(text.slice(end, end + 10))![0].length])
  // "The staff code has changed: …", "I gave them the staff code, …": what no word looks like, but for where something is.
  if (!loose && !isShort && !found.length) {
    const i = after.findIndex((one) => isKeyLike(one, kind)), ahead = after[i - 1]
    if (i >= 0 && (!ahead || ahead.ends || IS.has(ahead.low) || kind === 'place' && !/^(?:in|on|at|by|with|of|via|from|and|or|branch|commit|file|see|ở|trong|trên)$/.test(ahead.low))) found.push([after[i]!.from, after[i]!.to])
  }
  // "Use … as the staff code.", "… is the staff code."
  if (!isNext || !first || isPlain(first) || /^m[ãa]\s/i.test(name)) {
    const said = tokensIn(before, at - before.length).filter(({ core }) => core)
    let verb = said.length - 1
    while (verb >= Math.max(0, said.length - 4) && !/^(?:is|was|as|là|làm|la|lam)$/.test(said[verb]!.low) && !said[verb]!.ends) verb--
    const what = said[verb - 1]
    if (what && verb >= said.length - 4 && /^(?:is|was|as|là|làm|la|lam)$/.test(said[verb]!.low) && !what.ends) {
      const isUsed = /^(?:as|làm|lam)$/.test(said[verb]!.low) && !loose && !isPlain(what) && !ARTICLES.has(said[verb - 2]?.low ?? '') && /^(?:use|using|used|take|set|dùng|lấy|đặt|dung|lay|dat)$/.test(said[verb - 2]?.low ?? '')
      if (isKeyLike(what, kind) || isUsed || !loose && /^\d{3,12}$/.test(what.core)) found.push([what.from, what.to])
    }
  }
  return found
}

/** So many passwords of one text are looked for again in it. */
const ONCE_MORE = 100
/** [text] with [mask] in place of each password and PIN that is said in it. */
export function maskSaid(text: string, mask: string): string {
  const found: Array<[number, number]> = [], ofPassword: Array<[number, number]> = []
  for (const { 0: name, 1: any, 2: code, index } of text.matchAll(NAMES)) {
    const before = sentenceTo(text, index), its = near(text, index, name, any ? 'any' : code ? 'code' : 'short', before)
    const all = its.length || !any ? its : beside(text, index, name, before)
    found.push(...all)
    if (any) ofPassword.push(...all)
  }
  for (const { 0: name, 1: place, 2: access, 3: phrase, 4: code, 5: key, index } of text.matchAll(CODES)) found.push(...opens(text, index, name, place ? 'place' : access ? 'access' : phrase ? 'phrase' : code ? 'code' : key ? 'key' : 'short'))
  for (const { 0: said, index } of text.matchAll(LOGIN)) { const its = signedIn(text, index + said.length, said); if (its) found.push(its) }
  for (const its of text.matchAll(OPENED)) if (!/[{}="`[\]]/.test(sentenceTo(text, its.index))) found.push([its.index + its[0].length - its[1]!.length, its.index + its[0].length])
  if (!found.length) return text
  // And where it stands once more in the same part of the text, where it is more than a word that stands anywhere. A heading is a name.
  const parts = [0, ...[...text.matchAll(/\n(?=#|===)/g)].map(({ index }) => index + 1), text.length]
  for (const [value, part] of new Map(ofPassword.map(([from, to]) => { const part = parts.findLastIndex((one) => one <= from); return [`${part} ${text.slice(from, to)}`, [text.slice(from, to), part]] as const }).slice(0, ONCE_MORE)).values()) {
    if (value.length < 6 || !/\d|\s/.test(value) || value.includes(mask)) continue
    const from = parts[part]!, line = text.indexOf('\n', from), to = parts[part + 1] ?? text.length
    for (let at = text.indexOf(value, /^(?:#|===)/.test(text.slice(from, from + 3)) && line >= 0 ? line : from); at >= 0 && at < to; at = text.indexOf(value, at + value.length)) found.push([at, at + value.length])
  }
  let out = '', at = 0
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
    if (from < at) { if (to > at) at = to; continue }
    out += text.slice(at, from) + mask
    at = to
  }
  return out + text.slice(at)
}
