/**
 * Secrets masked as `[secret]` in text that leaves the machine: an agent often pastes a command's output into
 * `harness device notify`, and a key in it would show on a dial. It masks, never refuses, so the agent's turn goes on.
 */

const MASK = '[secret]'

// Known shapes, masked wherever they stand. A private key (PEM, or PGP's `PRIVATE KEY BLOCK`) runs to its END line, or
// to the end of a text that cut it, over any rows. A GitHub token is 36 characters after its prefix today, and GitHub
// says it may grow.
// A prefixed key starts after any character but a letter or digit: `\b` wanted no `_` beside it, and missed
// `KEY_AKIA…`. An AWS key is all capitals and digits, so it may follow a lowercase letter and is its own 20 characters.
// A JWT starts where a run starts or after `_` (`ID_TOKEN_eyJ…`), and its header holds no `_eyJ`, so the scan from one
// start ends where the next could begin: with `\b`, each `-eyJ` inside one long run started a scan to the run's end, 6 s
// for 200 KB of `eyJ-` on a Mac, and a start after `_` with any header took as long on 200 KB of `_eyJ`.
// Stripe's secret (`sk_`) and restricted (`rk_`) keys are masked; its publishable `pk_` key is meant to be public.
const SHAPES = new RegExp([
  /-----BEGIN[A-Z\s]*PRIVATE\s+KEY(?:\s+BLOCK)?-----[\s\S]*?(?:-----END[A-Z\s]*PRIVATE\s+KEY(?:\s+BLOCK)?-----|$)/,
  /(?<![A-Za-z0-9])sk-[\w-]{20,}/,
  /(?<![A-Za-z0-9])gh[opsur]_[A-Za-z0-9]{36,}/,
  /(?<![A-Za-z0-9])github_pat_\w{22,}/,
  /(?<![A-Za-z0-9])xox[a-z]-[A-Za-z0-9-]{10,}/,
  /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/,
  /(?<![A-Za-z0-9])glpat-[\w-]{20,}/,
  /(?<![A-Za-z0-9])AIza[\w-]{35}/,
  /(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}/,
  /(?<![A-Za-z\d-])eyJ(?:[A-Za-z\d-]|_(?!eyJ))+\.eyJ[\w-]+\.[\w-]*/,
].map((shape) => shape.source).join('|'), 'g')

// The token after an auth scheme (`Bearer`, `Basic`) or an `Authorization:` header, with or without a scheme word,
// masked from 16 characters: an opaque bearer token or a `Basic` base64 pair is often shorter than the token rule's 32.
// The scheme word stays. A word after it (`Bearer of bad news`, `Basic internationalization`) is short or has no capital
// or digit after its first letter, and a class name (`Basic AuthenticationHandler`) has no digit and keeps a class for a
// word at a time, so they stay too. A key a shape masked inside the token (`<prefix>_[secret]`) makes it masked whole,
// and counted once.
const AUTH_TOKEN = /(\b(?:bearer|basic)\s+|\bauthorization:\s*(?:[a-z]+\s+)?)((?:[\w~+/-]|\[secret\])+(?:\.(?:[\w~+/-]|\[secret\])+)*={0,2})/gi
const MIN_AUTH_TOKEN = 16

// The password between a URL's `user:` and `@`; the rest of the URL stays. As a URL's own parser reads it: the user may
// be empty (`redis://:<password>@host`), the password ends at the last `@` before the host, and the host part ends at
// `/`, `?` or `#`.
const URL_PASSWORD = /(:\/\/[^\s:/?#]*:)([^\s/?#]+)(?=@)/g

// An AWS secret key: 40 characters of base64 standing alone, between spaces, quotes, `=` or `:`. `/` ends a run of the
// token rule, which so masked a part of such a key (`[secret]/6pAH+c`, still a leak) or none. A run that starts with `/`
// or holds `//` is a path or a URL, and some look random (a temporary folder, `/var/folders/7x/<22 characters>/T/`); a
// relative path stays as a name does. A sentence's end (`.`, `,`, `;`, `)`) closes a key when a space, a quote or the
// text's end follows it, so a key ending a sentence is masked and a `.` that starts a file's extension ends none.
const AWS_SECRET = /(?<![^\s"'`=:])[A-Za-z\d/+]{40}(?=[.,;)]*(?![^\s"'`=:]))/g

// Any other token: a run of 32 or more base64url-ish characters. `/` ends a run, so paths and URLs are split into
// their short parts. `=` is only a token's padding: in `NAME=<token>` a long name read as one run with the token made it
// look like a name (a 40-character token after `OPENAI_ORGANIZATION_PROJECT_SERVICE_ACCOUNT_TOKEN=` was left 4 times
// in 10). An integrity string (`sha512-<base64>`) is matched whole first, `/` included, and kept.
const TOKENS = /sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}|[\w+-]{32,}={0,2}/g
const INTEGRITY = /^sha(?:256|384|512)-/

// Bits a character: 32 random base62 characters have about 4.8, names and words about 4.2. Hex, hashes and UUIDs
// (at most 17 symbols, so at most 4.09) are always under it.
const MIN_ENTROPY = 4.3
// Share of neighbours that change class (lower, upper, digit, other): random base62 near 0.6, while a camelCase,
// snake_case or kebab-case name keeps a class for a word at a time (about 0.35) even when its entropy is high.
const MIN_CLASS_CHANGES = 0.4
// Share of neighbours that are a letter and a digit. A random token of one case (base36, base32) changes class no more
// often than a name, about 0.4 and 0.3, so the class rule alone left half of them; but it puts a letter beside a digit
// that often too, while a name keeps its digits together (`Windows2026`, `2026-11-23-dial-…`). On 6,042 runs of 32 or
// more from this repository it masked 3 more, ids and base64; on random 40-character tokens, base36 45% to 83%.
const MIN_LETTER_DIGIT = 0.2

function entropy(token: string): number {
  const counts = new Map<string, number>()
  for (const c of token) counts.set(c, (counts.get(c) ?? 0) + 1)
  let bits = 0
  for (const n of counts.values()) bits -= (n / token.length) * Math.log2(n / token.length)
  return bits
}

const DIGIT = 2
const OTHER = 3
const charClass = (c: string) => (/[a-z]/.test(c) ? 0 : /[A-Z]/.test(c) ? 1 : /\d/.test(c) ? DIGIT : OTHER)

/** The shares of neighbours that change class, and that are a letter and a digit. */
function changes(token: string): { classes: number; letterDigit: number } {
  let classes = 0
  let letterDigit = 0
  for (let i = 1; i < token.length; i++) {
    const [a, b] = [charClass(token[i - 1]), charClass(token[i])]
    if (a === b) continue
    classes++
    if (a !== OTHER && b !== OTHER && (a === DIGIT || b === DIGIT)) letterDigit++
  }
  return { classes: classes / (token.length - 1), letterDigit: letterDigit / (token.length - 1) }
}

function looksRandom(token: string): boolean {
  if (INTEGRITY.test(token) || !/[A-Za-z]/.test(token) || !/\d/.test(token) || entropy(token) < MIN_ENTROPY) return false
  const { classes, letterDigit } = changes(token)
  return classes >= MIN_CLASS_CHANGES || letterDigit >= MIN_LETTER_DIGIT
}

function looksLikeAuthToken(token: string): boolean {
  if (token.length < MIN_AUTH_TOKEN || !/[A-Z\d]/.test(token.slice(1))) return false
  return /\d/.test(token) || changes(token).classes >= MIN_CLASS_CHANGES
}

/** [text] with each secret replaced by `[secret]`, and how many were. */
export function maskSecrets(text: string): { text: string; count: number } {
  let count = 0
  const mask = () => {
    count++
    return MASK
  }
  // Shapes first, so a key the token rule would not take (an AWS key is 20 characters, `sk-…` may sit in a run that is
  // not random itself) is still found.
  const masked = text
    .replace(SHAPES, mask)
    .replace(AUTH_TOKEN, (match, scheme: string, token: string) =>
      token.includes(MASK) ? scheme + MASK : looksLikeAuthToken(token) ? scheme + mask() : match)
    // A password that holds a key a shape already masked is masked whole and counted once.
    .replace(URL_PASSWORD, (_match, user: string, password: string) => user + (password.includes(MASK) ? MASK : mask()))
    .replace(AWS_SECRET, (key) => (!key.startsWith('/') && !key.includes('//') && looksRandom(key) ? mask() : key))
    .replace(TOKENS, (token) => (looksRandom(token) ? mask() : token))
  return { text: masked, count }
}
