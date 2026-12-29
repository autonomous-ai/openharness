/**
 * Keys and tokens out of every text before Chief stores it or gives it to its model (devices/harness-pro/docs/chief.md,
 * "What code decides"). One function: the CLI's own mask (lib/secretMask.ts), then what it leaves on purpose because a
 * dial's line never holds it: a value under a name that says what it is (`password=…`, `"apiKey": "…"`, `--token …`),
 * and the keys only their prefix gives away. Ordinary words and code stay as they are: `token: string`,
 * `max_tokens=4096` and `password = getPassword()` say nothing secret.
 *
 * Every pattern starts at a word it looks for and is bounded, so a long text costs its length.
 */
import { maskSecrets } from '../../lib/secretMask.js'

const MASK = '[secret]'

// Keys the CLI's mask cannot tell from a hash or a name (hex, or short), or whose parts a dot or a slash divides.
const SHAPES = new RegExp([
  /(?<![A-Za-z0-9])xapp-\d-[\w-]{20,}/,
  /(?<![A-Za-z0-9])(?:npm|hf|gsk|xai|r8|ntn|figd|glsa|sbp|nvapi|tvly|lin_api|dckr_pat|sb_secret|shp(?:at|ca|pa|ss)|do[opr]_v1)[_-][A-Za-z0-9_-]{24,}/,
  /(?<![A-Za-z0-9])(?:sk|whsec|secret)_[A-Za-z0-9+/]{32,}={0,2}/,
  /(?<![A-Za-z0-9])(?:pplx|pypi|GOCSPX|NRAK|PMAK|gl(?:rt|ptt|dt|cbt|ft|soat|agent)|tskey-(?:auth|api|client))-[\w-]{20,}/,
  /(?<![A-Za-z0-9])(?:ya29|hv[bs]|AQ|dp\.(?:pt|st|ct|sa))\.[\w-]{20,}/,
  /(?<![A-Za-z0-9])SG\.[\w-]{16,}\.[\w-]{16,}/,
  /(?<![A-Za-z0-9])1\/\/0[\w-]{30,}/,
  /(?<![A-Za-z0-9])ATATT3[\w=-]{50,}/,
  /(?<![A-Za-z0-9])dapi[a-f0-9]{32}/,
  /(?<![A-Za-z0-9])AGE-SECRET-KEY-1[0-9A-Z]{50,}/,
  /(?<![A-Za-z0-9])\d{8,10}:AA[\w-]{33}/,
  /(?<![A-Za-z0-9])[MNO][\w-]{23,25}\.[\w-]{6}\.[\w-]{27,}/,
].map((shape) => shape.source).join('|'), 'g')

const SLACK_HOOK = /(hooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]{20,}/g

const QUOTED = String.raw`"(?:[^"\\\n]|\\.){3,400}"|'(?:[^'\\\n]|\\.){3,400}'|${'`[^`\\n]{3,400}`'}`
const PASSWORD = 'pass(?:word|wd|phrase|code)|pwd'
const KEY = 'secret|token|credential|signature|(?:api|access|private|account|encryption|signing|master|auth|license|service|webhook|client|shared)[ _-]?(?:access[ _-]?)?key'
/** `<name> = <value>`, `"<name>": "<value>"`, `<name> => <value>`; the name may go on (`token_v2`, `PASSWORD_PROD`). */
const NAMED = new RegExp(String.raw`((?:${PASSWORD}|${KEY}|\bsig)\w{0,40})(["'${'`'}]?\]?\s{0,3}(?:=>|:=|[:=])\s{0,3})(${QUOTED}|[^\s"'${'`'},;<>{}()[\]]{3,400})`, 'gi')
/** `--password <value>`, `-token=<value>`. */
const FLAG = new RegExp(String.raw`(--?[\w-]{0,30}(?:${PASSWORD}|token|secret|api-?key|access-?key)(?:\s{1,3}|=))(?!-)(${QUOTED}|[^\s"'|;&]{3,400})`, 'gi')
/** `IDENTIFIED BY '…'`, `PASSWORD '…'`; and what a person says: `the password is hunter2`, `mật khẩu là …`. */
const SQL = /(\b(?:identified\s{1,3}by|password)\s{1,3})('[^'\n]{3,200}'|"[^"\n]{3,200}")/gi
const SPOKEN = /((?:\b(?:password|passcode|passphrase)|mật khẩu)\s{1,3}(?:is|was|là)\s{1,3})(["'`]?[^\s"'`]*\d[^\s"'`]*)/gi
/** A user and a password on a command line: `curl -u name:…`, `mysql -p…`, `sshpass -p …`. */
const COMMANDS = /(\bcurl\b[^\n]{0,300}?\s(?:-u|--user)[ =]?["']?[^\s:"']{1,100}:|\bmysql\w{0,8}\b[^\n]{0,200}?\s-p(?=\S)|\bsshpass\s{1,3}-p\s{0,3})("[^"\n]+"|'[^'\n]+'|[^\s"']{3,200})/g
const COOKIE = /(\bcookie["']?\s{0,3}:\s{0,3}["']?)([^\n"']{8,4000})/gi
const SHORT_BEARER = /(\bbearer\s{1,3})([\w.~+/=-]{8,15})(?![\w.~+/=-])/gi

/** A word a value is named by, not a value: a type, a state, a placeholder. */
const WORD = /^(?:true|false|null|none|nil|undefined|str(?:ing)?|text|number|int(?:eger)?|bool(?:ean)?|any|unknown|object|bytes?|buffer|char|varchar|required|optional|hidden|redacted|masked|missing|invalid|empty|unset|input|field|prompt|reset|changed?|expired|wrong|[*x•.…]+|\[secret\].*)$/i
/** Where a value is kept, not the value: a variable, an environment, a placeholder. */
const REFERENCE = /^(?:[$%<{@/~]|\.{1,2}\/|[A-Za-z]:\\|https?:|process\.|import\.|os\.|env\b|getenv|secrets?\.|vars\.|config|settings\.|options\.|opts\.|props\.|this\.|self\.|req\.|ctx\.|await\b|new\b|async\b|function\b)/i
const IDENTIFIER = /^[A-Za-z_$][\w$]*(?:(?:\.|\?\.|::|->)[A-Za-z_$][\w$]*)*$/
/** A name that says how a key is used and not what it is. */
const ABOUT = /(?:name|id|ids|url|uri|path|file|dir|type|kind|count|limit|len|length|size|max|min|ttl|age|expir\w*|header|prefix|suffix|field|param|usage|format|version|hint|label|s)$/i

const unquoted = (value: string): string => /^["'`]/.test(value) ? value.slice(1, -1) : value
const quote = (value: string): string => /^["'`]/.test(value) ? value[0] : ''

/** Whether a machine made [value]: hex, or letters and digits side by side more often than any name has them. */
function isMade(value: string, share: number): boolean {
  if (value.length < 8 || !/\d/.test(value) || !/[A-Za-z]/.test(value)) return false
  if (/^[0-9a-f-]{16,}$/i.test(value)) return true
  return (value.match(/[a-z](?=[A-Z\d])|[A-Z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0) / value.length >= share
}

/** Whether what stands beside a secret's name is the secret itself. [next] is the character after it, [rest] its line's. */
function isSecret(name: string, sign: string, given: string, next: string, rest: string): boolean {
  const value = unquoted(given), isQuoted = value !== given
  if (WORD.test(value) || REFERENCE.test(value)) return false
  if (!isQuoted && IDENTIFIER.test(value) && (next === '(' || next === '[' || value.includes('.') || value.includes('::') || value.includes('->'))) return false
  // The name again (`password: hashedPassword`) is a variable's.
  if (IDENTIFIER.test(value) && !/\d/.test(value) && /pass|secret|token|key|cred/i.test(value)) return false
  if (/^pass|^pwd/i.test(name)) {
    // In a sentence (`password: the field is empty`) only a value no word looks like is one.
    return isQuoted || sign.includes('=') || !/^[^\S\n]+[\p{L}(]/u.test(rest) || /[\d!@#$%^&*_+]/.test(value)
  }
  if (/^\d+(?:[.,]\d+)*$/.test(value)) return false
  // `API_TOKEN=abcdefgh`, as a shell or an .env file sets it: whatever it looks like, it is set there.
  if (/^[A-Z][A-Z\d_ -]*$/.test(name) && sign.includes('=') && !ABOUT.test(name)) return value.length >= 6
  return isMade(value, isQuoted ? 0.1 : 0.2)
}

/** [text] with each key, token and password in it replaced by `[secret]`. */
export function redact(text: string): string {
  return maskSecrets(text).text
    .replace(SHAPES, MASK)
    .replace(SLACK_HOOK, `$1${MASK}`)
    .replace(COOKIE, (_all, head: string, cookies: string) => head + cookies.replace(/=([^;\s=]{8,})/g, (whole, value: string) => value.length >= 20 || isMade(value, 0.1) ? `=${MASK}` : whole))
    .replace(COMMANDS, (_all, head: string, value: string) => `${head}${quote(value)}${MASK}${quote(value)}`)
    .replace(SQL, (_all, head: string, value: string) => `${head}${quote(value)}${MASK}${quote(value)}`)
    .replace(SPOKEN, `$1${MASK}`)
    .replace(FLAG, (all, head: string, value: string) => {
      const plain = unquoted(value)
      const secret = !WORD.test(plain) && !REFERENCE.test(plain) && (/pass|pwd/i.test(head) || isMade(plain, 0.1))
      return secret ? `${head}${quote(value)}${MASK}${quote(value)}` : all
    })
    .replace(NAMED, (all, name: string, sign: string, value: string, at: number, whole: string) => {
      const end = at + all.length
      const line = whole.indexOf('\n', end)
      return isSecret(name, sign, value, whole[end] ?? '', whole.slice(end, line < 0 ? end + 80 : Math.min(line, end + 80)))
        ? `${name}${sign}${quote(value)}${MASK}${quote(value)}` : all
    })
    .replace(SHORT_BEARER, (all, head: string, value: string) => /\d/.test(value) && /[A-Za-z]/.test(value) ? head + MASK : all)
}
