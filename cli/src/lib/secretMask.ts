/**
 * Secrets masked as `[secret]` in text that leaves the machine: an agent often pastes a command's output into
 * `harness device notify`, and a key in it would show on a dial. It masks, never refuses, so the agent's turn goes on.
 */

const MASK = '[secret]'

// Known shapes, masked wherever they stand. A private key (PEM, or PGP's `PRIVATE KEY BLOCK`) runs to its END line, or
// to the end of a text that cut it. A GitHub token is 36 characters after its prefix today, and GitHub says it may grow.
// A JWT starts only where a run starts: with `\b`, each `-eyJ` inside one long run started a scan to the run's end,
// 6 s for 200 KB of `eyJ-` on a Mac.
const SHAPES = new RegExp([
  /-----BEGIN[A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END[A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/,
  /\bsk-[\w-]{20,}/,
  /\bgh[opsur]_[A-Za-z0-9]{36,}/,
  /\bgithub_pat_\w{22,}/,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bglpat-[\w-]{20,}/,
  /\bAIza[\w-]{35}/,
  /(?<![\w-])eyJ[\w-]+\.eyJ[\w-]+\.[\w-]*/,
].map((shape) => shape.source).join('|'), 'g')

// The password between a URL's `user:` and `@`; the rest of the URL stays. As a URL's own parser reads it: the user may
// be empty (`redis://:<password>@host`), the password ends at the last `@` before the host, and the host part ends at
// `/`, `?` or `#`.
const URL_PASSWORD = /(:\/\/[^\s:/?#]*:)([^\s/?#]+)(?=@)/g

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

function entropy(token: string): number {
  const counts = new Map<string, number>()
  for (const c of token) counts.set(c, (counts.get(c) ?? 0) + 1)
  let bits = 0
  for (const n of counts.values()) bits -= (n / token.length) * Math.log2(n / token.length)
  return bits
}

const charClass = (c: string) => (/[a-z]/.test(c) ? 0 : /[A-Z]/.test(c) ? 1 : /\d/.test(c) ? 2 : 3)

function classChanges(token: string): number {
  let changes = 0
  for (let i = 1; i < token.length; i++) if (charClass(token[i]) !== charClass(token[i - 1])) changes++
  return changes / (token.length - 1)
}

function looksRandom(token: string): boolean {
  return !INTEGRITY.test(token) && /[A-Za-z]/.test(token) && /\d/.test(token)
    && entropy(token) >= MIN_ENTROPY && classChanges(token) >= MIN_CLASS_CHANGES
}

/** [text] with each secret replaced by `[secret]`, and how many were. */
export function maskSecrets(text: string): { text: string; count: number } {
  let count = 0
  const mask = () => {
    count++
    return MASK
  }
  // Shapes first, so a key inside a longer run that is not random itself (`AWS_ACCESS_KEY_ID=AKIA…`) is still found.
  const masked = text
    .replace(SHAPES, mask)
    // A password that holds a key a shape already masked is masked whole and counted once.
    .replace(URL_PASSWORD, (_match, user: string, password: string) => user + (password.includes(MASK) ? MASK : mask()))
    .replace(TOKENS, (token) => (looksRandom(token) ? mask() : token))
  return { text: masked, count }
}
