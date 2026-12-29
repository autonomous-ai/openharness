/** Every secret here is fake, and joined as the test runs, so no line of source holds one for a scanner to flag. */
import { describe, expect, it } from 'vitest'
import { redact } from './redact.js'

const fake = (...parts: string[]): string => parts.join('')
const HEX = '8f14e45fceea167a5a36dedd4bea2543'
const MIXED = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY'

describe('a key by its own shape', () => {
  it.each([
    ['OpenAI', fake('sk-', 'proj-', MIXED)],
    ['Anthropic', fake('sk-', 'ant-api03-', MIXED, '-', MIXED)],
    ['ElevenLabs', fake('sk', '_', HEX, HEX.slice(0, 16))],
    ['xAI', fake('xai', '-', MIXED, MIXED)],
    ['Groq', fake('gsk', '_', MIXED, MIXED.slice(0, 20))],
    ['Hugging Face', fake('hf', '_', MIXED)],
    ['Replicate', fake('r8', '_', MIXED)],
    ['Google', fake('AI', 'za', MIXED, 'abc')],
    ['Google OAuth', fake('ya', '29.', MIXED, '-', MIXED)],
    ['a Google client', fake('GOC', 'SPX-', MIXED.slice(0, 28))],
    ['an AWS access key', fake('AK', 'IA', 'IOSFODNN7EXAMPLE')],
    ['an AWS secret key', fake('wJalrXUtnFEMI', '/K7MDENG/', 'bPxRfiCYEXAMPLEKEY')],
    ['DigitalOcean', fake('dop', '_v1_', HEX, HEX)],
    ['Databricks', fake('da', 'pi', HEX)],
    ['GitHub', fake('gh', 'p_', MIXED, 'abcd')],
    ['GitHub, fine-grained', fake('github', '_pat_', MIXED)],
    ['GitLab', fake('gl', 'pat-', MIXED.slice(0, 20))],
    ['a GitLab runner', fake('gl', 'rt-', MIXED.slice(0, 20))],
    ['Slack, a bot', fake('xo', 'xb-', '000000000000-0000000000000-', MIXED.slice(0, 24))],
    ['Slack, an app', fake('xa', 'pp-1-', 'A0000000000-0000000000000-', HEX)],
    ['npm', fake('np', 'm_', MIXED, 'abcd')],
    ['PyPI', fake('py', 'pi-', MIXED, MIXED)],
    ['SendGrid', fake('SG', '.', MIXED.slice(0, 22), '.', MIXED, 'abcdefghijk')],
    ['Stripe', fake('sk', '_live_', MIXED.slice(0, 24))],
    ['a Stripe webhook', fake('wh', 'sec_', MIXED)],
    ['Telegram', fake('123456789', ':AA', MIXED, 'x')],
    ['Tailscale', fake('ts', 'key-auth-', MIXED)],
    ['Vault', fake('hv', 's.', MIXED)],
    // How random it looks goes by the word before it: "shop" shares no letter with the hex, "decade" shares all of its own.
    ['a service of one\'s own', fake('shop', '_', HEX)],
    ['one of such a service whose name is like hex', fake('decade', '_', HEX)],
    ['a long one of such a service', fake('cafe', '_', HEX, HEX)],
    ['a JWT', fake('eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.', 'ZmFrZS1zaWduYXR1cmU')],
  ])('%s', (_name, key) => {
    for (const text of [`it is ${key} now`, `KEY=${key}`, `"${key}"`, `(${key})`]) {
      const clean = redact(text)
      expect(clean).toContain('[secret]')
      expect(clean).not.toContain(key.slice(-12))
    }
  })

  it('a private key, whole or cut', () => {
    const body = `${MIXED}\n${MIXED}`
    expect(redact(fake('see\n-----BEGIN OPENSSH ', `PRIVATE KEY-----\n${body}\n-----END OPENSSH `, 'PRIVATE KEY-----\nthen'))).toBe('see\n[secret]\nthen')
    expect(redact(fake('-----BEGIN RSA ', `PRIVATE KEY-----\n${body}`))).toBe('[secret]')
  })

  it('a Slack webhook\'s address', () => {
    expect(redact(fake('post to https://hooks.sl', 'ack.com/services/T00000000/B00000000/', MIXED.slice(0, 24)))).toBe('post to https://hooks.slack.com/services/[secret]')
  })
})

describe('a value under a name that says what it is', () => {
  it.each([
    ['password=hunter', 'password=[secret]'],
    ['password: hunter2', 'password: [secret]'],
    ['DB_PASSWORD=abc!23 psql', 'DB_PASSWORD=[secret] psql'],
    ['export PGPASSWORD="p@ss word"', 'export PGPASSWORD="[secret]"'],
    ['{"user":"me","password":"correct horse","n":1}', '{"user":"me","password":"[secret]","n":1}'],
    [`{"apiKey": "${HEX}"}`, '{"apiKey": "[secret]"}'],
    ['API_TOKEN=abcdefghij', 'API_TOKEN=[secret]'],
    [`client_secret: ${MIXED.slice(0, 20)}`, 'client_secret: [secret]'],
    [`X-Api-Key: ${MIXED.slice(0, 20)}`, 'X-Api-Key: [secret]'],
    ['Authorization: Bearer abc12345', 'Authorization: Bearer [secret]'],
    [`Authorization: Basic ${fake('dXNlcjpwYXNz', 'd29yZDE=')}`, 'Authorization: Basic [secret]'],
    ['postgres://app:s3cr3t@db.local:5432/app', 'postgres://app:[secret]@db.local:5432/app'],
    ['mongodb+srv://app:p%40ss1@cluster0.example.net', 'mongodb+srv://app:[secret]@cluster0.example.net'],
    ['redis://:s3cr3t@cache:6379', 'redis://:[secret]@cache:6379'],
    ['Server=db;User Id=sa;Password=Abc!23;Encrypt=true', 'Server=db;User Id=sa;Password=[secret];Encrypt=true'],
    [`AccountName=x;AccountKey=${MIXED}==;`, 'AccountName=x;AccountKey=[secret];'],
    [`https://x.example/cb?token=${HEX}&page=2`, 'https://x.example/cb?token=[secret]&page=2'],
    [`Cookie: sid=${HEX}; theme=dark`, 'Cookie: sid=[secret]; theme=dark'],
    ['mysql -u root -phunter2 app', 'mysql -u root -p[secret] app'],
    ['curl -u me:s3cret https://x', 'curl -u me:[secret] https://x'],
    ['login --password hunter2 --verbose', 'login --password [secret] --verbose'],
    ["CREATE USER app WITH PASSWORD 'abc123'", "CREATE USER app WITH PASSWORD '[secret]'"],
    ['the password is hunter2, tell nobody', 'the password is [secret] tell nobody'],
    ['mật khẩu là abc123', 'mật khẩu là [secret]'],
    [`here is the new key ${HEX}`, 'here is the new key [secret]'],
    [`the key is ${HEX}. try it`, 'the key is [secret]. try it'],
    [`use this token for the shop: ${MIXED.slice(0, 24)}`, 'use this token for the shop: [secret]'],
    [`khoá mới là ${HEX}`, 'khoá mới là [secret]'],
  ])('%s', (text, clean) => { expect(redact(text)).toBe(clean) })
})

/** The rest of each stays as it was, but for what [clean] says. */
describe('wherever it stands', () => {
  const basic = Buffer.from('me:abc12').toString('base64'), jwt = [fake('eyJhbGciOiJ', 'IUzI1NiJ9'), fake('eyJzdWIiOi', 'JmYWtlIn0'), fake('ZmFrZS1zaW', 'duYXR1cmVhYmM')]
  it.each([
    [`https://${HEX}@git.example/x.git`, 'https://[secret]@git.example/x.git'],
    [`https://${HEX}:x-oauth-basic@git.example/x`, 'https://[secret]:[secret]@git.example/x'],
    ['postgres://app:pa/hunter22x@db/x', 'postgres://app:[secret]@db/x'],
    ['postgres://app:pa#hunter22x@db/x', 'postgres://app:[secret]@db/x'],
    [`OPENAI_KEY=${HEX}`, 'OPENAI_KEY=[secret]'],
    ['MONGO_PASS=hunter22x', 'MONGO_PASS=[secret]'],
    ['export DB_PW="hunter22x"', 'export DB_PW="[secret]"'],
    [String.raw`{\"user\":\"me\",\"password\":\"hunter22x\",\"n\":1}`, String.raw`{\"user\":\"me\",\"password\":\"[secret]\",\"n\":1}`],
    [String.raw`{\"apiKey\": \"${HEX}\"}`, String.raw`{\"apiKey\": \"[secret]\"}`],
    ['password: |\n  hunter22x\n  and more\nuser: me', 'password: |\n  [secret]\nuser: me'],
    ['<password>hunter22x</password>', '<password>[secret]</password>'],
    ['| password | hunter22x |', '| password | [secret] |'],
    ['machine h login me password hunter22x', 'machine h login me password [secret]'],
    ['docker login -u me -p hunter22x', 'docker login -u me -p [secret]'],
    ['redis-cli -a hunter22x ping', 'redis-cli -a [secret] ping'],
    [`Authorization: Basic ${basic}`, 'Authorization: Basic [secret]'],
    [`${jwt[0]}\n.${jwt[1]}.\n${jwt[2]}`, '[secret]'],
    ['my password is: hunter22x', 'my password is: [secret]'],
    ['mật khẩu: hunter22x', 'mật khẩu: [secret]'],
    ['mật khẩu: hunter22x'.normalize('NFD'), 'mật khẩu: [secret]'],
  ])('%s', (text, clean) => { expect(redact(text)).toBe(clean) })
})

it('is one spelling, whatever way its accents were written', () => {
  expect(redact('mở bản thử'.normalize('NFD'))).toBe('mở bản thử'.normalize('NFC'))
})

it.each([
  'token: string', 'password?: string', 'apiKey: process.env.API_KEY', 'const password = getPassword()', 'password: hashedPassword',
  'const token = await getToken()', 'max_tokens=4096', 'tokens: 300,000', 'TOKEN_LIMIT=300000', 'token_expires: 2026-12-29T09:22:00Z',
  'secretName: my-app-secret-1', 'password: the field is empty', 'Password is required', 'Fix the password reset flow', 'needsPassword => \'Needs password\'',
  'harness remote-password status', 'const TOKEN_FLAG = \'--token-file\'', 'sig: Uint8Array): boolean', 'password=$DB_PASSWORD', 'password: ${{ secrets.DB }}',
  'if (user.password == null) return', 'tokenize=\'unicode61\'', 'signature: (a: string) => void', 'x.password = record', 'password: same ? old : next',
  'commit 28f23a7ce4e1b0c55aa1f0e4c3a9d1b2c3d4e5f6 is on the branch', `the agent shop-${HEX} is idle`, 'the key to it is internationalization-of-names', 'the key is in src/lib/brand-new-secret-store.ts', 'id 0b9c1f7e-2f64-4c1e-9a3b-0d5c7e8f9a10', '/var/folders/7x/abcdefgh/T/run.log',
  '31 of 31 checks pass: ship it tonight?', 'https://user@host.example/x', 'http://localhost:8080/path/@scope/pkg', 'https://registry.example:443/@types/node', 'git@github.com:me/x.git', 'ssh://git@host/x',
  'SORT_KEY=name', 'CACHE_KEY=users:list', 'TESTS_PASS=31', 'PRIMARY_KEY=id', 'FIRST_PASS=true', 'password: >-', '<password>required</password>', '| password | string |', '| Password | Reset flow |', '| token | what it is |', 'Basic information', 'basic knowledge of it',
  'docker login -u me --password-stdin', 'redis-cli -h host ping', 'mật khẩu: để trống', 'the password is: whatever you like', 'machine learning login page', String.raw`{\"password\":\"\"}`, 'const { data, error } = await fetch(`/api/keys/${id}`)', 'Merge gate: 31/31 xanh, em đẩy bản mới lên nhé anh.',
])('leaves ordinary words and code as they are: %s', (text) => { expect(redact(text)).toBe(text) })

it('says the same of a text it has been through', () => {
  const text = redact(`password=hunter2 and ${fake('gh', 'p_', MIXED, 'abcd')} and "apiKey": "${HEX}"`)
  expect(redact(text)).toBe(text)
})

it.each([['one long word', 'a'.repeat(300_000)], ['a name again and again', 'password='.repeat(30_000)], ['flags', '--password'.repeat(30_000)], ['a query', '?key'.repeat(75_000)],
  ['open quotes', '"password": "'.repeat(24_000)], ['cookies', 'cookie: a='.repeat(30_000)], ['curl', 'curl '.repeat(60_000)]])('costs a long text its length: %s', (_name, text) => {
  const started = performance.now()
  redact(text)
  expect(performance.now() - started).toBeLessThan(1_500)
})
