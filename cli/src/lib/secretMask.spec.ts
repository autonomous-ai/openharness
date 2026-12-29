/**
 * `maskSecrets`: what an agent pastes into `harness device notify` leaves the machine and shows on a dial, so a key in
 * it is masked as `[secret]` first. Every secret here is fake: built from repeated words or drawn at random, shaped only
 * to match.
 */
import { describe, expect, it } from 'vitest'
import { maskSecrets } from './secretMask.js'

// Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
const fake = (...parts: string[]) => parts.join('')

// 32 characters, every one different: as random as a token of that length gets.
const TOKEN = 'Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA'

describe('maskSecrets', () => {
  it.each([
    ['an OpenAI key', `key sk-${'F4keKey0'.repeat(4)} here`, 'key [secret] here'],
    ['an Anthropic key', `key sk-ant-api03-${'F4ke_Key-0'.repeat(4)} here`, 'key [secret] here'],
    ['a GitHub token', `ghp_${'F4ke'.repeat(9)}`, '[secret]'],
    ['a GitHub OAuth token', `gho_${'F4ke'.repeat(9)}`, '[secret]'],
    ['a GitHub token longer than today', `ghp_${'F4ke'.repeat(12)} here`, '[secret] here'],
    ['a fine-grained GitHub token', `github_pat_${'F4ke_0'.repeat(14)}`, '[secret]'],
    ['a Slack token', fake('xox', 'b-0000000000-0000000000000-FAKEfakeFAKEfake'), '[secret]'],
    ['an AWS access key', fake('id AKIA', 'IOSFODNN7EXAMPLE'), 'id [secret]'],
    ['an AWS session key', fake('id ASIA', 'FAKEFAKE00000000'), 'id [secret]'],
    // A key's prefix starts it, though a word character stands before or after it.
    ['an AWS key after a name and _', fake('KEY_AKIA', 'IOSFODNN7EXAMPLE'), 'KEY_[secret]'],
    ['an AWS key after a lowercase letter', fake('keyIdAKIA', 'IOSFODNN7EXAMPLE'), 'keyId[secret]'],
    ['an AWS key before _', fake('AKIA', 'IOSFODNN7EXAMPLE_OLD'), '[secret]_OLD'],
    ['an OpenAI key after _', `KEY_sk-${'F4keKey0'.repeat(4)}`, 'KEY_[secret]'],
    ['a GitHub token after _', `KEY_ghp_${'F4ke'.repeat(9)}`, 'KEY_[secret]'],
    ['a fine-grained GitHub token after _', `KEY_github_pat_${'F4ke_0'.repeat(14)}`, 'KEY_[secret]'],
    ['a Slack token after _', fake('KEY_xox', 'b-0000000000-0000000000000-FAKEfakeFAKEfake'), 'KEY_[secret]'],
    ['a GitLab token after _', `KEY_glpat-${'F4ke-'.repeat(5)}`, 'KEY_[secret]'],
    ['a Google API key after _', `KEY_AIza${'F4ke_'.repeat(7)}`, 'KEY_[secret]'],
    ['a GitLab token', `glpat-${'F4ke-'.repeat(5)}`, '[secret]'],
    ['a Google API key', `AIza${'F4ke_'.repeat(7)}`, '[secret]'],
    ['a Stripe secret key', fake('sk_', 'live_', 'F4ke'.repeat(6)), '[secret]'],
    ['a Stripe test key', fake('sk_', 'test_', 'F4ke'.repeat(6)), '[secret]'],
    ['a Stripe restricted key', fake('rk_', 'live_', 'F4ke'.repeat(6)), '[secret]'],
    ['a Stripe restricted test key', fake('rk_', 'test_', 'F4ke'.repeat(6)), '[secret]'],
    ['a Stripe key after _', fake('KEY_sk_', 'live_', 'F4ke'.repeat(6)), 'KEY_[secret]'],
    ['a private key', fake('got\n-----BEGIN RSA ', 'PRIVATE KEY-----\nF4keF4ke\nF4keF4ke\n-----END RSA ', 'PRIVATE KEY-----\nthen'), 'got\n[secret]\nthen'],
    ['a private key over more rows', fake('got -----BEGIN\nRSA ', 'PRIVATE KEY-----\nF4keF4ke\n-----END RSA ', 'PRIVATE\nKEY-----\nthen'), 'got [secret]\nthen'],
    ['a private key cut short', fake('got -----BEGIN ', 'PRIVATE KEY-----\nF4keF4ke\nF4ke'), 'got [secret]'],
    ['a PGP private key', fake('got\n-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----\nF4keF4ke\n-----END PGP ', 'PRIVATE KEY BLOCK-----\nthen'), 'got\n[secret]\nthen'],
    ['a JWT', fake('bearer eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.ZmFrZS1zaWduYXR1cmU ok'), 'bearer [secret] ok'],
    ['a JWT after a name and _', fake('X_eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.ZmFrZS1zaWduYXR1cmU'), 'X_[secret]'],
    ['a JWT after _ with _ in it', fake('ID_TOKEN_eyJhbGci_iJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.ZmFrZS1_aWduYXR1cmU'), 'ID_TOKEN_[secret]'],
    // After an auth scheme a token is masked from 16 characters, half what the token rule takes; the scheme word stays.
    ['a Bearer token', 'Authorization: Bearer F4keT0kenF4keT0ken', 'Authorization: Bearer [secret]'],
    ['a Basic credential', `curl -H 'Authorization: Basic dXNlcjpGNGtlUGFzc3cwcmQ='`, `curl -H 'Authorization: Basic [secret]'`],
    ['a token after Authorization: alone', 'Authorization: F4keT0kenF4keT0ken', 'Authorization: [secret]'],
    ['a token after another scheme', 'Authorization: Token F4keT0kenF4keT0ken', 'Authorization: Token [secret]'],
    ['a token after a scheme in any case', 'send BEARER F4keT0kenF4keT0ken.', 'send BEARER [secret].'],
    ['a long Bearer token', `Bearer ${TOKEN}`, 'Bearer [secret]'],
    // A key a shape masked inside the token: the token is masked whole and counted once.
    ['a key inside a Bearer token', fake('Authorization: Bearer abcdefGHIJ2026x_AKIA', 'IOSFODNN7EXAMPLE'), 'Authorization: Bearer [secret]'],
    ['a JWT inside a Bearer token', fake('Bearer my2026Prefix_eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.ZmFrZS1zaWduYXR1cmU'), 'Bearer [secret]'],
    ['the password in a URL', 'postgres://admin:F4kePassw0rd@db.local:5432/app', 'postgres://admin:[secret]@db.local:5432/app'],
    ['the password in a URL with no user', 'redis://:F4kePassw0rd@localhost:6379', 'redis://:[secret]@localhost:6379'],
    // A URL's own parser ends the password at the last `@` before the host.
    ['a password with an @ in it', 'postgres://admin:F4ke@Passw0rd@db.local/app', 'postgres://admin:[secret]@db.local/app'],
    ['a user with an @ in it', 'https://me@example.dev:F4kePassw0rd@git.local/repo', 'https://me@example.dev:[secret]@git.local/repo'],
    ['a key inside a URL password', `postgres://u:pre-sk-${'F4keKey0'.repeat(3)}@db`, 'postgres://u:[secret]@db'],
    ['a high-entropy token', TOKEN, '[secret]'],
    ['a token ending a sentence', `token is ${TOKEN}.`, 'token is [secret].'],
    ['a token before a comma', `${TOKEN}, then`, '[secret], then'],
    ['a key inside a long assignment', fake('MY_AWS_ACCESS_KEY_ID=AKIA', 'IOSFODNN7EXAMPLE'), 'MY_AWS_ACCESS_KEY_ID=[secret]'],
    // Read with its long name as one run, this token looked like a name.
    ['a token after a long name and =', 'export OPENAI_ORGANIZATION_PROJECT_SERVICE_ACCOUNT_TOKEN=f0Q3kkEvhAGNupzktPXjTJpQWS2nq31BXCHw5RhI',
      'export OPENAI_ORGANIZATION_PROJECT_SERVICE_ACCOUNT_TOKEN=[secret]'],
    ['a padded token after =', `key=${TOKEN}== then`, 'key=[secret] then'],
    // 40 characters of base64 standing alone: `/` split it for the token rule, which masked a part (`[secret]/6pAH+c`) or none.
    ['an AWS secret key', fake('aws_secret_access_key = TJycnl2QeVWkT4GAMfz0', 'vUwUmhpSqrm/1vA1GaUW'), 'aws_secret_access_key = [secret]'],
    ['an AWS secret key in quotes', fake('"SecretAccessKey": "j1Qlh9mxBFF3cdFALwX4', 'oJVoCSECsRlwH/6pAH+c"'), '"SecretAccessKey": "[secret]"'],
    ['an AWS secret key after =', fake('AWS_SECRET_ACCESS_KEY=LKxs6InI0/oNJZ5ZJazm', '0eaBjtOQMiavHUv6or6F'), 'AWS_SECRET_ACCESS_KEY=[secret]'],
    ['an AWS secret key in backticks', fake('secret `U+lTgnNiBy/TvGqJIkxv', 'iHGk0SaXpRMUhrkdUP86` here'), 'secret `[secret]` here'],
    // A sentence's end closes a key, though it opens none.
    ['an AWS secret key ending a sentence', fake('key TJycnl2QeVWkT4GAMfz0', 'vUwUmhpSqrm/1vA1GaUW. Next'), 'key [secret]. Next'],
    ['an AWS secret key before a comma', fake('keys j1Qlh9mxBFF3cdFALwX4', 'oJVoCSECsRlwH/6pAH+c, then'), 'keys [secret], then'],
    ['an AWS secret key before ;', fake('key LKxs6InI0/oNJZ5ZJazm', '0eaBjtOQMiavHUv6or6F; then'), 'key [secret]; then'],
    ['an AWS secret key in parentheses', fake('(key U+lTgnNiBy/TvGqJIkxv', 'iHGk0SaXpRMUhrkdUP86).'), '(key [secret]).'],
    // One case and digits: a letter beside a digit a third of the time, though its classes change no more than a name's.
    ['a lowercase token', 'token c7vcklr8tni2zmgho8y72dmankk2uzrqc3691014', 'token [secret]'],
  ])('masks %s', (_name, text, masked) => {
    expect(maskSecrets(text)).toEqual({ text: masked, count: 1 })
  })

  it.each([
    ['a 40-char hex hash', 'at 2f763076369915d929b540ab8ca302a45561769b'],
    ['a 64-char hex hash', 'sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
    ['a UUID', 'session 3f9a1c2e-7b4d-4e11-9c0a-5d6e7f8a9b0c'],
    ['a Mongo ObjectId', 'user 64b7f9c2e1a3d4f5b6c7d8e9'],
    ['a Unix path', 'see /Users/x/orca/workspaces/openharness/dial-notify-secret/cli/src/devices/notice.ts'],
    ['a Windows path', 'see C:\\Users\\someone\\AppData\\Local\\Programs\\harness\\resources\\harnessDeviceNotify2026.exe'],
    ['a version', 'CLI 1.4.99 and 0.7.23-beta.1'],
    ['a timestamp', 'at 2026-12-07T10:15:30.123456789Z'],
    ['a URL', 'https://github.com/autonomous-ai/openharness/pull/4770'],
    ['URL paths', 'https://github.com/autonomous-ai/openharness/blob/main/cli and github.com/autonomous-ai/openharness/pull/4770'],
    // 40 characters, as long as an AWS secret key.
    ['relative paths', 'cli/src/devices/notice.spec.ts/abcdefghi and cli/src/lib/secretMask/maskSecrets/specs'],
    // Over 4.3 bits a character, but its classes change at 0.385 and a letter is beside a digit at 0.077.
    ['a relative path with digits and capitals', 'package/lib/src/Windows2026/DialNotify4x'],
    // Both look random: an absolute path starts with `/`, and the other holds `//`.
    ['a temporary folder', 'in /var/folders/7x/k2bq9fz13qd5w8p0000gn/T/'],
    ['a path with //', 'dist//Build2026/Win64/Release/x86/AppV3z'],
    // Before a sentence's end: a path is no key, and a `.` that starts an extension ends no key.
    ['a relative path ending a sentence', 'see cli/src/lib/secretMask/maskSecrets/specs.'],
    ['a file name of 40 characters before its extension', 'open cache/v8/Qk9Lm2Xz7Pw4/Notice7xQ2b9Kd4Lm8.ts.'],
    ['a URL with a query', 'https://example.com/search?q=dial+notify&utm_source=newsletter_2026_december&page=2'],
    ['a URL with a user and no password', 'https://ken@github.com/org/repo.git and ssh://git@github.com:22/org/repo'],
    ['a URL with a port and an @ in its query', 'http://localhost:3000?to=a@b.dev and http://localhost:18473/api?to=a@b.dev'],
    // AKIA or ASIA and 16 more, but inside a run of capitals and digits.
    ['words with ASIA and sk- in them', fake('the ASIAN market, ASIA_PACIFIC_SOUTHEAST_REGION, EASIA', 'PACIFICREGIONS01, disk-usage-report-for-every-volume')],
    ['a camelCase name', 'createAgentSessionFromHandoffRequest'],
    ['a camelCase name with digits', 'handleDialNotifySecretMaskForWindows2026'],
    ['a snake_case name', 'fix_dial_notify_secret_mask_v2_2026'],
    ['a kebab-case name', 'feat-4770-dial-notify-secret-mask-for-windows-2026'],
    ['an upper snake_case name', 'HARNESS_DEVICE_NOTIFY_SECRET_MASK_V2_2026'],
    // Both score over 4.3 bits a character.
    ['a dated plan name', '2026-11-23-dial-wezterm-kitty-jump-back-design.md'],
    ['a model name', 'unsloth/models--unsloth--Qwen3-4B-Instruct-2507-GGUF'],
    // A short word, or a long one with no capital or digit after its first letter.
    ['words after Bearer and Basic', 'Bearer of bad news, Basic internationalization, Authorization: required'],
    // A class name has no digit and keeps a class for a word at a time.
    ['class names after Bearer and Basic', 'keep Basic AuthenticationHandler or the Bearer JwtBearerHandler?'],
    ['ordinary sk_ and rk_ words', 'sk_live_mode rk_test_helpers sk_test_fixture_for_payments_in_staging task_live_updates_for_every_customer_account sk_live_abc123'],
    ['an integrity string', '"integrity": "sha512-v2kDEa1m2Pq0vLMZ7xZ9cGJmXzS3hW0Hk5sJ3yQ+Kp4gN8yR7tB6aE2fU1oI9wQ0eLrTzXcVbNmA/sDfGhJkLq=="'],
  ])('leaves %s', (_name, text) => {
    expect(maskSecrets(text)).toEqual({ text, count: 0 })
  })

  it('counts each secret', () => {
    expect(maskSecrets(`a ${TOKEN} b ${fake('AKIA', 'IOSFODNN7EXAMPLE')} c https://u:F4kePassw0rd@x.dev`))
      .toEqual({ text: 'a [secret] b [secret] c https://u:[secret]@x.dev', count: 3 })
  })

  it.each([
    // Each `-eyJ` inside one run once started a JWT scan to the run's end: 6 s for 200 KB on a Mac.
    ['eyJ-'],
    // A JWT may start after `_`: a scan to the run's end from each would take as long.
    ['_eyJ'],
  ])('a long pasted run of %s is read in linear time', (unit) => {
    const pasted = unit.repeat(50_000)
    const started = performance.now()
    expect(maskSecrets(pasted).count).toBe(0)
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('returns the same text when there is no secret', () => {
    expect(maskSecrets('Which database should the new service use?')).toEqual({ text: 'Which database should the new service use?', count: 0 })
    expect(maskSecrets('')).toEqual({ text: '', count: 0 })
  })
})
