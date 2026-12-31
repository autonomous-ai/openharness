/**
 * Passwords and PINs as a person says them: "The password is sunflower", "I set it to …", "Log in with guest and …". No shape tells such a value from
 * a word, so it goes by where it stands: whatever follows a password's name and "is" is the value, but for the words below, which say something about
 * it. In doubt it is masked: a word too much is a small thing, a password said in a room is not (2026-12-31).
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
  managers' login logins dots stars screen's attempt attempts`)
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
  value word words phrase string text name number code variable placeholder character characters letters letter digits digit symbols sign minimum maximum mandatory
  me you us them him i we they he she someone somebody anyone everybody nobody people user users admin's
  gì một bắt cần của để do đúng sai đủ quá rất không chưa đã đang sẽ được bị như cái chuỗi mật bí riêng tạm mặc cũ mới xong cùng thứ tự duy ai sao thế nào vậy đây đó này
  có ít nhiều điều phần chỗ nơi bản số chữ trống yếu mạnh ngắn dài an khác giống dùng lấy và hoặc hay nhưng thì mà nên vì với từ ở trong ngoài trên dưới rồi nhé nha nhe ạ ơi
  cho đi luôn nó mình bạn em anh chị tôi tao mày là làm bằng lại nữa hết hiện màu kiểu dạng`)])
/** With what one signs in, by name. */
const PROVIDERS = words(`google apple github gitlab bitbucket microsoft azure okta slack facebook twitter discord linkedin amazon aws autonomous claude codex openai anthropic sso saml oauth oidc
  ldap email mail phone sms password passwords passkey passkeys username token tokens key keys face touch id fingerprint 2fa mfa otp totp pin magic link links qr code codes cookie cookies credentials`)
const ARTICLES = words('a an the this that any every some same your my our his her their its')
const FILLERS = words('now still just actually currently simply probably maybe always only also set changed reset updated switched called again temporarily been hiện vẫn đang chỉ')
const NUMBERS = words('zero oh one two three four five six seven eight nine double không một hai ba bốn năm sáu bảy tám chín')
const UNITS = words(`character characters chars letters digits digit symbols words bytes bits long times days day hours hour minutes minute seconds weeks months years lines files tests commits errors % ký chữ số lần ngày giờ phút`)
const IS = words("is was are were be 's ’s it's it’s equals as là thành")
/** What a second value in the sentence is said of. */
const AGAIN = words('one ones it that this')
const SETTING = /(?<![\p{L}])(?:set|sets|setting|chang(?:e|ed|es|ing)|ma(?:ke|de|king)|updat(?:e|ed|ing)|reset(?:ting)?|switch(?:ed|ing)?|rotat(?:e|ed|ing)|turn(?:ed)?|đổi|đặt|chuyển)(?![\p{L}])/iu
/** Said of how something is, and no value though a hyphen joins it. */
const JOINED = /-(?:sensitive|insensitive|only|encoded|generated|supplied|provided|protected|hashed|encrypted|time|character|characters|digit|letter|word|side|based|free|in|out|up|on|off|to|set|safe|like|less|specific|length|long|lived|chosen|term|readable|strength|wide|level|service|entry|text|made)$/i
const CODE = /^(?:[$%<{@/~]|\.{1,2}\/|https?:|process\.|import\.|os\.|env\b|secrets?\.|vars\.|config\.|settings\.|options\.|this\.|self\.|req\.)|\w\(|^[\w./-]+\.(?:txt|json|ya?ml|env|md|tsx?|jsx?|dart|sh|py|toml|log)$|\[secret\]/i

interface Token { start: number; end: number; core: string; low: string; /** Its clause ends with it. */ ends: boolean; quote: boolean; closes: boolean; from: number; to: number }

function tokensIn(text: string, at: number): Token[] {
  const all: Token[] = []
  for (const { 0: raw, index } of text.matchAll(/\S+/g)) {
    const head = /^["'`“‘«([*_]*(?![’'`]s$)/.exec(raw)![0].length, isMine = raw.includes('[secret]')
    const tail = isMine ? 0 : /["'`”’»)\]*_.,;:?…]*$/.exec(raw.slice(head))![0].length
    const from = isMine || /^['’]s$/.test(raw) ? 0 : head, inner = raw.slice(from, raw.length - tail), core = /[\p{L}\d]/u.test(inner) || raw === '/' ? inner : ''
    all.push({
      start: at + index, end: at + index + raw.length, core, low: core.toLowerCase(), ends: /[.,;:!?…]["'`”’»)\]*_]*$|[)\]”»]$/.test(raw), quote: /["'`“‘«]/.test(raw.slice(0, from)), closes: /["'`”’»]/.test(raw.slice(raw.length - tail)),
      from: at + index + from, to: at + index + raw.length - tail,
    })
  }
  return all
}

/** One that no word looks like: a digit or a sign in it, or more than two words joined. */
const isMadeUp = (core: string): boolean => /\d|[^\p{L}'’-]/u.test(core) || (core.match(/\p{L}-(?=\p{L})/gu)?.length ?? 0) > 1
const isPlain = ({ core, low }: Token): boolean => !core || PLAIN.has(low) || JOINED.test(core) || CODE.test(core)

/** Where the value ends that begins at [i]: a quote's end, or the last word before one that goes on with the sentence. */
function valueEnd(all: Token[], i: number, isMany = false): number {
  const last = Math.min(all.length, i + VALUE_WORDS) - 1
  if (all[i]!.quote) for (let to = i; to <= last; to++) if (all[to]!.closes) return to
  let to = i
  while (to < last && !all[to]!.ends) {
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
  for (; to + 1 < all.length && (to < i || !all[to]!.ends); to++) {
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

function near(text: string, at: number, name: string, kind: 'any' | 'code' | 'short'): Array<[number, number]> {
  const found: Array<[number, number]> = [], end = at + name.length, before = sentenceTo(text, at)
  if (VI_THINGS.test(before)) return found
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
  const isListing = /^\s?:\s/.test(text.slice(end, end + 3))
  if (kind === 'any' && first && !found.length && isListing && /^mật/i.test(name)) {
    const its = valueAt(after, 0, kind)
    if (its) found.push(its)
  } else if (kind === 'any' && first && !found.length && isListing && /^[\p{L}-]+$/u.test(first.core) && !/\p{Ll}\p{Lu}/u.test(first.core) && !/pass|secret|token|key|cred/i.test(first.core)
    && !/^\s?[?(=[]/.test(text.slice(first.end, first.end + 2)) && !isPlain(first) && !/[{}()=;<>"'`]/.test(before) && (/^\p{Lu}/u.test(name) || /\s$/.test(before))) {
    const its = valueAt(after, 0, kind)
    if (its) found.push(its)
  }
  // "Is the password sunflower?", "with user guest and password sunflower", "PIN 2580".
  // "pass" is a word of its own ("a pass 5 s apart"): beside it only letters with digits are one.
  if (first && isNext && (kind !== 'short' || /^(?=.*\d)(?=.*[a-z])[a-z\d!@#$%^&*-]{6,}$/i.test(first.core)) && !/^["”*_]{0,3}\s?[:=<>|&?]/.test(text.slice(end, end + 5))) {
    const isAsked = /(?:^|\s)(?:is|was|are)\s(?:\S+\s){0,3}$/i.test(before) && !/\p{L}+\s(?:is|was|are)\s(?:\S+\s){0,3}$/iu.test(before)
    const isBare = !/^[(#[{]/.test(text.slice(first.start, first.end))
    const isListed = USERS.test(before) && /(?:[,;/]|\s(?:with|and|và|với))\s*$/i.test(before)
    const its = valueAt(after, 0, kind, false, true)
    if (its && (kind === 'code' && isBare && (isAsked || !/^pin$/.test(name)) || kind !== 'code' && isAsked || (isMadeUp(first.core) ? first.core.length >= 4 && isBare && !/^[\p{L}/]+$|-to-/u.test(first.core) : isListed && after[valueEnd(after, 0)]!.to <= its[1] && (after.length <= VALUE_WORDS && its[1] === after.at(-1)!.to || after.find(({ to }) => to === its[1])!.ends)))) found.push(its)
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
  const isGiven = /^cred/i.test(name), by = isGiven && /^\s?:/.test(text.slice(at, at + 2)) ? -1 : all.findIndex(({ low }) => /^(?:with|using|as|is|are|bằng|với|là)$/.test(low)), who = all[by + 1], and = all[by + 2], what = all[by + 3]
  if (by < 0 && !(isGiven && all.length) || by > 6 || !who || !and || !what || !/^(?:and|with|và|với|\/)$/.test(and.low)) return null
  if ([who, what].some((one) => isPlain(one) || PROVIDERS.has(one.low))) return null
  if (!isGiven && /^(?:is|are|là)$/.test(all[by]!.low) && !isMadeUp(what.core)) return null
  const to = valueEnd(all, by + 3)
  return isMadeUp(what.core) || all[to]!.ends || to === all.length - 1 ? [what.from, all[to]!.to] : null
}

/** [text] with [mask] in place of each password and PIN that is said in it. */
export function maskSaid(text: string, mask: string): string {
  const found: Array<[number, number]> = []
  for (const { 0: name, 1: any, 2: code, index } of text.matchAll(NAMES)) found.push(...near(text, index, name, any ? 'any' : code ? 'code' : 'short'))
  for (const { 0: said, index } of text.matchAll(LOGIN)) { const its = signedIn(text, index + said.length, said); if (its) found.push(its) }
  if (!found.length) return text
  let out = '', at = 0
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
    if (from < at) { if (to > at) at = to; continue }
    out += text.slice(at, from) + mask
    at = to
  }
  return out + text.slice(at)
}
