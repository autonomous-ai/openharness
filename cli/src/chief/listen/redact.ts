/**
 * Keys and tokens out of every text before Chief stores it or gives it to its model (devices/harness-pro/docs/chief.md,
 * "What code decides"). One function: the CLI's own mask (lib/secretMask.ts), then what it leaves on purpose because a
 * dial's line never holds it: a value under a name that says what it is (`password=…`, `"apiKey": "…"`, `--token …`),
 * and the keys only their prefix gives away. Ordinary words and code stay as they are: `token: string`,
 * `max_tokens=4096` and `password = getPassword()` say nothing secret.
 *
 * Every pattern starts at a word it looks for and is bounded, so a long text costs its length. What comes out is in one
 * spelling (NFC): Vietnamese has two, and a word is only found in the one it is looked for in.
 */
import { cutText } from '../../lib/cleanText.js'
import { maskSecrets } from '../../lib/secretMask.js'
import { maskSaid } from './saidSecret.js'

export const MASK = '[secret]'

// Keys the CLI's mask cannot tell from a hash or a name (hex, or short), or whose parts a dot or a slash divides.
const SHAPES = new RegExp([
  /(?<![A-Za-z0-9])xapp-\d-[\w-]{20,}/,
  /(?<![A-Za-z0-9])(?:npm|hf|gsk|xai|r8|ntn|figd|glsa|sbp|nvapi|tvly|lin_api|dckr_pat|sb_secret|shp(?:at|ca|pa|ss)|do[opr]_v1)[_-][A-Za-z0-9_-]{24,}/,
  /(?<![A-Za-z0-9])(?:sk|whsec|secret)_[A-Za-z0-9+/]{32,}={0,2}/,
  /(?<![A-Za-z0-9])(?:pplx|pypi|GOCSPX|NRAK|PMAK|gl(?:rt|ptt|dt|cbt|ft|soat|agent)|tskey-(?:auth|api|client))-[\w-]{20,}/,
  /(?<![A-Za-z0-9])(?:ya29|hv[bs]|AQ|dp\.(?:pt|st|ct|sa))\.[\w-]{20,}/,
  // Its second part looks made by itself, and is masked by then.
  /(?<![A-Za-z0-9])SG\.[\w-]{16,}\.(?:[\w-]{16,}|\[secret\])/,
  /(?<![A-Za-z0-9])1\/\/0[\w-]{30,}/,
  /(?<![A-Za-z0-9])ATATT3[\w=-]{50,}/,
  /(?<![A-Za-z0-9])dapi[a-f0-9]{32}/,
  /(?<![A-Za-z0-9])AGE-SECRET-KEY-1[0-9A-Z]{50,}/,
  /(?<![A-Za-z0-9])\d{8,10}:AA[\w-]{33}/,
  /(?<![A-Za-z0-9])[MNO][\w-]{23,25}\.[\w-]{6}\.[\w-]{27,}/,
  // `<whose>_` and 32 or more of hex, as a service of one's own makes them: how random it looks goes by the letters of the word
  // before it, and one of two such keys was kept as it was (2026-12-29). With a `-` it is an agent's name.
  /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{1,15}_(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{32,128}(?![A-Za-z0-9])/,
].map((shape) => shape.source).join('|'), 'g')

/** An AWS secret key in brackets, a list, or at the end of a sentence, which the CLI's mask takes only between spaces and quotes. */
const AWS_SECRET = /(?<=^|[\s"'`([<,;|])[A-Za-z\d+][A-Za-z\d/+]{39}(?=[)\]>,;|]|[.?!:…]{1,3}(?:[\s"'`)\]]|$))/gm
/** One joined to the word before it by a `-`; hex there is a commit's or an image's. */
const AWS_JOINED = /(?<=[A-Za-z\d]-)(?![\da-f]{40})[A-Za-z\d+][A-Za-z\d/+]{39}(?![\w/+-])/g
const SLACK_HOOK = /(hooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]{20,}/g

/** A signed token whose three parts were wrapped onto lines of their own. */
const JWT_APART = /(?<![A-Za-z\d])eyJ[\w-]{8,2000}\s{0,3}\.\s{0,3}eyJ[\w-]{6,4000}(?:\s{0,3}\.\s{0,3}[\w-]{10,1000})?/g
/** In an address: a token in the place of its user, and a password with a `/` or a `#` in it. A port is none. */
const URL_USER = /(\b[a-z][\w+.-]{1,20}:\/\/)([\w.~-]{20,400})(?=(?::[^\s/@"'<>]{0,100})?@[\w[])/gi
const URL_PASSWORD = /(\b[a-z][\w+.-]{1,20}:\/\/[^\s/:@"'<>]{0,100}:)(?!\d{1,5}(?:[/?#]|$)|\[secret\])([^\s"'<>`]{3,200})(?=@[\w[][\w.:[\]-]*(?:[/?#\s"'<>`),]|$))/gi
/** "Basic" and a user with a password, as base64. */
const BASIC = /(\bbasic\s{1,3})([A-Za-z\d+/]{6,}={0,2})(?![\w+/=])/gi

const QUOTED = String.raw`"(?:[^"\\\n]|\\.){3,400}"|'(?:[^'\\\n]|\\.){3,400}'|${'`[^`\\n]{3,400}`'}`
const PASSWORD = 'pass(?:word|wd|phrase|code)|pwd|\\bpsk'
const KEY = 'secret|token(?!i[sz])|credential|signature|(?:api|access|private|account|encryption|signing|master|auth|license|service|webhook|client|shared)[ _-]?(?:access[ _-]?)?key'
/** `<name> = <value>`, `"<name>": "<value>"`, `<name> => <value>`; the name may go on (`token_v2`, `PASSWORD_PROD`). */
const NAMED = new RegExp(String.raw`((?:${PASSWORD}|${KEY}|\bsig\b)\w{0,40})(["'${'`'}]?\]?\s{0,3}(?:=>|:=|[:=])\s{0,3})(${QUOTED}|[^\s"'${'`'},;<>{}()[\]]{3,400})`, 'gi')
/** `OPENAI_KEY=…`, `DB_PASS=…`, as a shell or an .env file sets it. */
const SET = new RegExp(String.raw`((?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{0,60}_(KEY|PASS|PW|PSW)=)(${QUOTED}|[^\s"'${'`'};|&<>()]{3,400})`, 'g')
/** `\"password\":\"…\"`: JSON inside a string, as a call's input holds it. */
const ESCAPED = new RegExp(String.raw`((?:${PASSWORD}|${KEY})\w{0,40})(\\{1,3}"\s{0,3}:\s{0,3}\\{1,3}")((?:[^"\\\n]|\\\\[^"]){3,400})(?=\\{1,3}")`, 'gi')
/** `password: |` and the lines under it; `<password>…</password>`; `| password | … |`; a line of a .netrc. */
const BLOCK = new RegExp(String.raw`((?:${PASSWORD}|${KEY})\w{0,40}["']?\s{0,3}:\s{0,3}[|>][+-]?\d?[^\S\n]{0,8}\n)((?:[^\S\n]{1,40}\S[^\n]{0,2000}(?:\n|$)){1,60})`, 'gi')
const TAG = new RegExp(String.raw`(<(?:[\w-]{1,30}:)?((?:${PASSWORD}|${KEY})\w{0,40})(?:\s[^<>]{0,200})?>)([^<>\s]{3,400})(?=</)`, 'gi')
const CELL = new RegExp(String.raw`(\|[^\S\n]{0,40}[*${'`'}]{0,2}((?:${PASSWORD}|${KEY})\w{0,40})[*${'`'}]{0,2}[^\S\n]{0,40}\|[^\S\n]{0,40}${'`'}?)([^|\s${'`'}]{3,400})(?=${'`'}?[^\S\n]{0,40}\|)`, 'gi')
const NETRC = /(\bmachine\s{1,3}\S{1,200}\s{1,3}login\s{1,3}\S{1,200}\s{1,3}password\s{1,3})(\S{3,200})/gi
/** `--password <value>`, `-token=<value>`. */
const FLAG = new RegExp(String.raw`((?<![\w-])--?[\w-]{0,30}(?:${PASSWORD}|token|secret|api-?key|access-?key)(?:\s{1,3}|=))(?!-)(${QUOTED}|[^\s"'|;&]{3,400})`, 'gi')
/** `IDENTIFIED BY '…'`, `PASSWORD '…'`. */
const SQL = /(\b(?:identified\s{1,3}by|password)\s{1,3})('[^'\n]{3,200}'|"[^"\n]{3,200}")/gi
/** And how it is said in Vietnamese: `pass là …`, `mk: …`, `mật khẩu wifi là …`. */
const SPOKEN_SHORT = /((?<![\p{L}\d_])(?:pass|pw|mk|mật khẩu(?:\s[\p{L}\d-]{1,20}){1,3})(?:\s{1,3}là(?:\s{0,3}:)?|\s{0,3}[:=])\s{0,3}["'`]?)([^\s"'`]{4,200})/giu
/** `here is the new key …`, `the token is …`, as a person says it before they paste one. */
const PASTED = /((?:\b(?:key|token|secret)\b|khoá|khóa)(?:\s{1,3}(?:is|was|for|to|là|này|mới|here|now|below|[\p{L}\w\-]{1,20})){0,4}\s{0,3}:?\s{1,3}["'`]?)([\w~+\/=\-]{20,400})(?![\w~+\/=\-])/giu
/** A user and a password on a command line: `curl -u name:…`, `mysql -p…`, `sshpass -p …`, `docker login -p …`, `redis-cli -a …`. */
const COMMANDS = /(\bdocker\b[^\n]{0,200}?\slogin\b[^\n]{0,200}?\s-p[ =]?|\bredis-cli\b[^\n]{0,200}?\s-a\s{0,3}|\bcurl\b[^\n]{0,300}?\s(?:-u|--user)[ =]?["']?[^\s:"']{1,100}:|\bmysql\w{0,8}\b[^\n]{0,200}?\s-p(?=\S)|\bsshpass\s{1,3}-p\s{0,3})("[^"\n]+"|'[^'\n]+'|[^\s"']{3,200})/g
const COOKIE = /(\bcookie["']?\s{0,3}:\s{0,3}["']?)([^\n"']{8,4000})/gi
const SHORT_BEARER = /(\bbearer\s{1,3})([\w.~+/=-]{8,15})(?![\w.~+/=-])/gi

/** A word a value is named by, not a value: a type, a state, a placeholder. */
const WORD = /^(?:true|false|null|none|nil|undefined|str(?:ing)?|text|number|int(?:eger)?|bool(?:ean)?|any|unknown|object|bytes?|\w*(?:array|buffer|string|token|key|secret|password)|char|varchar|\w*(?:base|sha|hmac|aes|rsa|utf|int|25519)-?\d*\w{0,8}|required|optional|hidden|redacted|masked|missing|invalid|empty|unset|input|field|prompt|reset|changed?|expired|wrong|[*x•.…]+|\[secret\].*)$/i
/** Where a value is kept, not the value: a variable, an environment, a placeholder. */
const REFERENCE = /^(?:[$%<{@/~?]|![A-Za-z_]+$|\.{1,2}\/|[A-Za-z]:\\|https?:|process\.|import\.|os\.|env\b|getenv|secrets?\.|vars\.|config|settings\.|options\.|opts\.|props\.|this\.|self\.|req\.|ctx\.|await\b|new\b|async\b|function\b)/i
const IDENTIFIER = /^[A-Za-z_$][\w$]*(?:(?:\.|\?\.|::|->)[A-Za-z_$][\w$]*)*$/
/** A name that says how a key is used and not what it is. */
const ABOUT = /(?:name|id|ids|url|uri|path|file|dir|type|kind|count|limit|len|length|size|max|min|ttl|age|expir\w*|header|prefix|suffix|field|param|flag|env|var|ms|timeout|seconds|minutes|hours|days?|usage|format|version|hint|label|text|title|message|error|status|state|s)$/i

const unquoted = (value: string): string => /^["'`]/.test(value) ? value.slice(1, -1) : value
const quote = (value: string): string => /^["'`]/.test(value) ? value[0] : ''

/** Whether a machine made [value]: hex, or letters and digits side by side more often than any name has them. */
function isMade(value: string, share: number): boolean {
  if (value.length < 8 || !/\d/.test(value) || !/[A-Za-z]/.test(value)) return false
  if (/^[0-9a-f-]{16,}$/i.test(value)) return true
  return (value.match(/[a-z](?=[A-Z\d])|[A-Z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0) / value.length >= share
}

/** A line of code up to a name it sets: a declaration, or a part of something. */
const SETS = /(?:\b(?:const|let|var|final|val|auto|export|readonly|static|private|public|String)\b[^=\n]*|[\w)\]]\.)\w*$/

/** Whether what stands beside a secret's name is the secret itself. [before] and [after] are the rest of its line. */
function isSecret(name: string, sign: string, given: string, before: string, after: string): boolean {
  const value = unquoted(given), isQuoted = value !== given
  if (WORD.test(value) || REFERENCE.test(value)) return false
  // `"password": …` is a key where its quote opens it, and else a string's end (`'Clear password' : 'Unlink'`).
  if (/^["'`]/.test(sign) && !new RegExp(`${sign[0]}[\\w.-]*$`).test(before)) return false
  if (!isQuoted && IDENTIFIER.test(value) && (/^\s?[([?]/.test(after) || /\.|::|->/.test(value) || value.startsWith('_') || !/\d/.test(value) && SETS.test(before))) return false
  // `host=db user=me password=…`, and nothing else on the way: what stands there is what it is.
  if (/^pass|^pwd|^psk/i.test(name) && sign === '=' && !isQuoted && (/(?:^|[\s;])\w+=[^\s;,()]+[ ;]\s?$/.test(before) || /^[ ;]\s?\w+=[^\s;,()]/.test(after))) return true
  // The name again (`password: hashedPassword`) is a variable's, and words with spaces are a label's or a sentence.
  if (IDENTIFIER.test(value) && !/\d/.test(value) && /pass|secret|token|key|cred/i.test(value)) return false
  if (/^-/.test(value) || isQuoted && !/^["'`]/.test(sign) && /^[\p{L}'’,.!?:…-]+(?:\s[\p{L}'’,.!?:…-]+)+$/u.test(value) && !/phrase/i.test(name)) return false
  if (/^[\d_.,]+$/.test(value) && (ABOUT.test(name) || !/^pass|^pwd|^psk/i.test(name))) return false
  if (/^pass|^pwd|^psk/i.test(name)) {
    // In a sentence (`password: the field is empty`) only a value no word looks like is one.
    return isQuoted || sign.includes('=') || !/^[^\S\n]+[\p{L}(]/u.test(after) || /[\d!@#$%^&*_+]/.test(value)
  }
  // `API_TOKEN=abcdefgh`, as a shell or an .env file sets it: whatever it looks like, it is set there.
  if (/^[A-Z][A-Z\d_ -]*$/.test(name) && sign.includes('=') && !ABOUT.test(name)) return value.length >= 6
  return isMade(value, isQuoted ? 0.1 : 0.2)
}

/** A value that stands under the name of a password: no word that says what goes there. */
const isPassword = (value: string): boolean => !WORD.test(value) && !REFERENCE.test(value) && !/^[\p{L}'’-]+$/u.test(value)
/** One under [name], where nothing else tells it from a word: a password's, or what a machine made. */
const isUnder = (name: string, value: string): boolean => (/^pass|^pwd|^psk/i.test(name) ? isPassword(value) : !WORD.test(value) && !REFERENCE.test(value) && isMade(value, 0.1))
/** Whether base64 [value] is a user and a password. */
const isPair = (value: string): boolean => /^[\x20-\x7e]{1,200}:[\x20-\x7e]{1,200}$/.test(Buffer.from(value, 'base64').toString('latin1'))
const masked = (given: string): string => `${quote(given)}${MASK}${quote(given)}`

/** The longest that a key is, and more: a signed token. */
const KEY_MOST = 4_000
/** What a key is written in: no letter of a language that puts no space between its words. */
const KEY_LETTER = /[!-~]/
/** The first [most] letters of [text], or its last, masked. A mask makes a text shorter, so what stood where it was cut may come into what is kept of it: the
 *  word there goes, as half a key is no shape that a mask knows. */
export function redactStart(text: string, most: number): string {
  if (text.length <= most) return redact(text)
  let to = most
  while (to > Math.max(0, most - KEY_MOST) && KEY_LETTER.test(text[to - 1]!)) to--
  return redact(cutText(text, to))
}
export function redactEnd(text: string, most: number): string {
  if (text.length <= most) return redact(text)
  let from = text.length - most
  while (from < Math.min(text.length, text.length - most + KEY_MOST) && KEY_LETTER.test(text[from]!)) from++
  return redact(text.slice(from))
}

/** [text] with each key, token and password in it replaced by `[secret]`. */
export function redact(text: string): string {
  const clean = maskSecrets(text.normalize('NFC').replace(JWT_APART, MASK).replace(URL_PASSWORD, `$1${MASK}`)).text
    .replace(SHAPES, MASK)
    .replace(URL_USER, (all, head: string, user: string) => (isMade(user, 0.1) ? head + MASK : all))
    .replace(BASIC, (all, head: string, value: string) => (isPair(value) ? head + MASK : all))
    .replace(BLOCK, (all, head: string, lines: string) => (/^\s*\[secret\]\s*$/.test(lines) ? all : `${head}${/^\s*/.exec(lines)![0]}${MASK}${lines.endsWith('\n') ? '\n' : ''}`))
    .replace(ESCAPED, (all, name: string, sign: string, value: string) => (isUnder(name, value) ? `${name}${sign}${MASK}` : all))
    .replace(TAG, (all, head: string, name: string, value: string) => (isUnder(name, value) ? head + MASK : all))
    .replace(CELL, (all, head: string, name: string, value: string) => (isUnder(name, value) ? head + MASK : all))
    .replace(NETRC, `$1${MASK}`)
    .replace(SET, (all, head: string, kind: string, given: string) => {
      const value = unquoted(given), isFree = !WORD.test(value) && !REFERENCE.test(value)
      return isFree && (kind === 'KEY' ? value.length >= 16 && isMade(value, 0.1) : !/^\d{1,4}$/.test(value)) ? head + masked(given) : all
    })
    .replace(AWS_SECRET, (key) => (isMade(key, 0.2) ? MASK : key))
    .replace(AWS_JOINED, (key) => (isMade(key, 0.2) ? MASK : key))
    .replace(SLACK_HOOK, `$1${MASK}`)
    .replace(COOKIE, (_all, head: string, cookies: string) => head + cookies.replace(/=([^;\s=]{8,})/g, (whole, value: string) => value.length >= 20 || isMade(value, 0.1) ? `=${MASK}` : whole))
    .replace(COMMANDS, (_all, head: string, value: string) => `${head}${quote(value)}${MASK}${quote(value)}`)
    .replace(SQL, (_all, head: string, value: string) => `${head}${quote(value)}${MASK}${quote(value)}`)
    .replace(SPOKEN_SHORT, (all, head: string, value: string) => (/\d/.test(value) && (/\p{L}/u.test(value) || /^\d{4,}\D?$/.test(value)) ? head + MASK : all))
    .replace(PASTED, (all, head: string, value: string) => (!REFERENCE.test(value) && isMade(value, 0.2) ? head + MASK : all))
    .replace(FLAG, (all, head: string, value: string) => {
      const plain = unquoted(value)
      const secret = !WORD.test(plain) && !REFERENCE.test(plain) && (/pass|pwd/i.test(head) || isMade(plain, 0.1))
      return secret ? `${head}${quote(value)}${MASK}${quote(value)}` : all
    })
    .replace(NAMED, (all, name: string, sign: string, given: string, at: number, whole: string) => {
      // "**two words**": half of it is none.
      if (/^\*\*[^*]*$/.test(given) && /^[^*\n]{1,60}\*\*/.test(whole.slice(at + all.length))) return all
      const before = whole.slice(Math.max(0, at - 80), at)
      // In an address the next part begins at `&`.
      const value = /[?&][\w.-]*$/.test(before) ? given.split('&', 1)[0] : given, rest = given.slice(value.length)
      const end = at + all.length, after = rest + whole.slice(end, end + 80)
      return isSecret(name, sign, value, before.slice(before.lastIndexOf('\n') + 1), after.split('\n', 1)[0])
        ? `${name}${sign}${quote(value)}${MASK}${quote(value)}${rest}` : all
    })
    .replace(SHORT_BEARER, (all, head: string, value: string) => /\d/.test(value) && /[A-Za-z]/.test(value) ? head + MASK : all)
  return maskSaid(clean, MASK)
}
