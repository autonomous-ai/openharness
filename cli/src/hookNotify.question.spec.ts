/**
 * hook/notify.mjs's AskUserQuestion block (#4874). The hook runs with Node's built-ins only and ships as one file, so it
 * keeps a copy of the daemon's mask (lib/secretMask.ts) and of the screen mask's two prefix rules
 * (lib/paneQuestionMask.ts maskPaneView). The block is run here from the hook's own text, against the daemon's code: a
 * copy that drifted would send words the screen masks otherwise, which then never join, or, cut on screen before a key
 * the copy missed, join and show it. Every secret here is fake, joined at run time.
 */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import type { QuestionRow, QuestionView } from './engines/facets/screen.js'
import { HOOK_QUESTION_BOUNDS } from './hookServer.js'
import { maskPaneView } from './lib/paneQuestionMask.js'
import { maskSecrets } from './lib/secretMask.js'

const START = "// ---- AskUserQuestion's questions, as the daemon is told them (src/hookNotify.question.spec.ts) ----"
const END = "// ---- end of AskUserQuestion's questions ----"

interface Asked { question: string; options: string[] }
interface Block {
  QUESTION_BOUNDS: unknown
  maskSecrets: (text: string) => { text: string; count: number }
  askedQuestions: (toolInput: unknown) => Asked[] | null
  queuedQuestions: (toolInput: unknown) => Asked[] | null
}

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

/** The block's text, between its markers. */
function blockText(): string {
  const hook = source('../hook/notify.mjs')
  const start = hook.indexOf(START)
  const end = hook.indexOf(END)
  if (start < 0 || end < start) throw new Error('hook/notify.mjs has no AskUserQuestion block between its markers')
  return hook.slice(start + START.length, end)
}

/** The block run alone, with no global but Buffer: it uses nothing else of the hook. */
const hook = (): Block =>
  runInNewContext(`${blockText()};({ QUESTION_BOUNDS, maskSecrets, askedQuestions, queuedQuestions })`, { Buffer }) as Block

/** Code as esbuild prints it: no comments, no types, one layout. */
const code = (text: string) => transformSync(text, { loader: 'ts' }).code

const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const OTHER_KEY = fake('sk-', 'Other0Key'.repeat(3))
// 32 characters, every one different: as random as a token of that length gets.
const TOKEN = 'Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA'

/** One text for each rule of lib/secretMask.ts, and texts each keeps. */
const RULES = [
  fake('got\n-----BEGIN RSA ', 'PRIVATE KEY-----\nF4keF4ke\n-----END RSA ', 'PRIVATE KEY-----\nthen'),
  fake('got -----BEGIN\nRSA ', 'PRIVATE KEY-----\nF4keF4ke\n-----END RSA ', 'PRIVATE\nKEY-----\nthen'),
  fake('got -----BEGIN ', 'PRIVATE KEY-----\nF4keF4ke\nF4ke'),
  fake('got\n-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----\nF4keF4ke\n-----END PGP ', 'PRIVATE KEY BLOCK-----'),
  `key ${KEY} here`,
  `KEY_ghp_${'F4ke'.repeat(9)}`,
  `github_pat_${'F4ke_0'.repeat(14)}`,
  fake('xox', 'b-0000000000-0000000000000-FAKEfakeFAKEfake'),
  fake('keyIdAKIA', 'IOSFODNN7EXAMPLE'),
  fake('id ASIA', 'FAKEFAKE00000000'),
  `glpat-${'F4ke-'.repeat(5)}`,
  `AIza${'F4ke_'.repeat(7)}`,
  fake('sk_', 'live_', 'F4ke'.repeat(6)),
  fake('rk_', 'test_', 'F4ke'.repeat(6)),
  fake('ID_TOKEN_eyJhbGci_iJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.ZmFrZS1_aWduYXR1cmU'),
  'Authorization: Bearer F4keT0kenF4keT0ken',
  `curl -H 'Authorization: Basic dXNlcjpGNGtlUGFzc3cwcmQ='`,
  'Authorization: F4keT0kenF4keT0ken',
  fake('Authorization: Bearer abcdefGHIJ2026x_AKIA', 'IOSFODNN7EXAMPLE'),
  'Bearer short1, Bearer of bad news, keep Basic AuthenticationHandler',
  'postgres://admin:F4ke@Passw0rd@db.local:5432/app',
  'redis://:p@localhost:6379',
  `postgres://u:pre-${KEY}@db`,
  fake('aws_secret_access_key = TJycnl2QeVWkT4GAMfz0', 'vUwUmhpSqrm/1vA1GaUW'),
  fake('key TJycnl2QeVWkT4GAMfz0', 'vUwUmhpSqrm/1vA1GaUW. Next'),
  'in /var/folders/7x/k2bq9fz13qd5w8p0000gn/T/ and dist//Build2026/Win64/Release/x86/AppV3z',
  `token is ${TOKEN}.`,
  'token c7vcklr8tni2zmgho8y72dmankk2uzrqc3691014',
  'export OPENAI_ORGANIZATION_PROJECT_SERVICE_ACCOUNT_TOKEN=f0Q3kkEvhAGNupzktPXjTJpQWS2nq31BXCHw5RhI',
  'handleDialNotifySecretMaskForWindows2026 and HARNESS_DEVICE_NOTIFY_SECRET_MASK_V2_2026',
  '"integrity": "sha512-v2kDEa1m2Pq0vLMZ7xZ9cGJmXzS3hW0Hk5sJ3yQ+Kp4gN8yR7tB6aE2fU1oI9wQ0eLrTzXcVbNmA/sDfGhJkLq=="',
  'at 2f763076369915d929b540ab8ca302a45561769b, session 3f9a1c2e-7b4d-4e11-9c0a-5d6e7f8a9b0c',
  'Which database should the new service use?',
  '',
]

/** A generator of numbers in [0, 1) that gives the same run from the same seed (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** [count] texts of words, separators and token-like runs, glued at random, so each rule meets texts no table lists. */
function corpus(count: number): string[] {
  const random = seeded(4874)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]
  const WORDS = ['Use', 'deploy', 'the', 'key', 'region', 'Bearer', 'basic', 'Authorization:', 'token', 'export', 'NAME=',
    'https://', 'user:', '@host', '/var/', 'eyJ', '.eyJ', 'sk-', 'ghp_', 'github_pat_', 'xoxb-', 'AKIA', 'ASIA', 'glpat-',
    'AIza', fake('sk_', 'live_'), fake('rk_', 'test_'), 'sha512-', fake('-----BEGIN RSA ', 'PRIVATE KEY-----'),
    fake('-----END RSA ', 'PRIVATE KEY-----'), 'camelCaseName', 'snake_case_name', '2026-12-08']
  const SEPARATORS = [' ', '  ', '\n', '\t', '=', ':', '/', '//', '"', "'", '`', '.', ',', ';', ')', '(', '_', '-', '@', '+']
  const ALPHABETS = ['abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
    '0123456789abcdef', 'abcdefghijklmnopqrstuvwxyz0123456789', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-']
  const run = () => {
    const alphabet = pick(ALPHABETS)
    return Array.from({ length: pick([8, 12, 16, 20, 24, 32, 36, 40, 48]) }, () => pick([...alphabet])).join('')
  }
  return Array.from({ length: count }, () => Array.from({ length: 2 + Math.floor(random() * 10) }, () => {
    const roll = random()
    return roll < 0.35 ? pick(WORDS) : roll < 0.65 ? pick(SEPARATORS) : roll < 0.85 ? run() : pick(WORDS) + run()
  }).join(''))
}

const row = (number: string, label: string): QuestionRow => ({ number, label, checked: false })

/** A whole dialog of [question] and [labels], masked as the screen's mask masks it, off a pane that broke no run at its
 *  edge, at [place] among its call's questions. */
function screenMasked(question: string, labels: string[], place: number | null): Asked {
  const view: QuestionView = { kind: 'question', question, rows: labels.map((label, i) => row(String(i + 1), label)), multi: false, typeRow: null }
  const masked = maskPaneView(view, '', place) as QuestionView
  return { question: masked.question, options: masked.rows.map((r) => r.label) }
}

/** AskUserQuestion's input as Claude Code gives it: each question with a header, multiSelect and described options. */
const toolInput = (questions: Array<{ question: string; labels: string[] }>) => ({
  questions: questions.map(({ question, labels }) => ({
    question, header: 'Pick', multiSelect: false, options: labels.map((label) => ({ label, description: 'what it does' })),
  })),
})

describe('the hook\'s AskUserQuestion block', () => {
  it('keeps its bounds equal to the route\'s', () => {
    expect(hook().QUESTION_BOUNDS).toEqual(HOOK_QUESTION_BOUNDS)
  })

  it('holds the daemon\'s mask rules as their own code', () => {
    const block = code(blockText())
    // Every declaration of lib/secretMask.ts, in its order: a rule added there and not here fails this.
    expect(block).toContain(code(source('./lib/secretMask.ts').replace(/^export /gm, '')))
    // How the screen's mask reads a label, and when two read alike (the dial's cut too).
    const pane = /^function norm\([\s\S]*?^function alike\([\s\S]*?^\}$/m.exec(source('./lib/paneQuestionMask.ts'))?.[0]
    expect(pane, 'norm to alike in lib/paneQuestionMask.ts').toBeDefined()
    expect(block).toContain(code(pane!))
  })

  it('masks every text as the daemon does', () => {
    const { maskSecrets: hookMask } = hook()
    for (const text of RULES) expect(hookMask(text), text).toEqual(maskSecrets(text))
    const texts = corpus(500)
    for (const text of texts) expect(hookMask(text), text).toEqual(maskSecrets(text))
    // The generated texts reach the rules: many hold something masked, many hold nothing.
    const found = texts.filter((text) => maskSecrets(text).count > 0).length
    expect([found > 100, found < 400]).toEqual([true, true])
  })

  it.each([
    ['one question the mask changes, with options that read alike only once masked', [
      { question: `Deploy with ${KEY}?`, labels: [`Use ${KEY}`, `Use ${OTHER_KEY}`, 'No'] },
    ]],
    ['two questions the mask changes alike, and options alike before masking', [
      { question: `Deploy with ${KEY}?`, labels: [`Use ${KEY}`, `Use ${KEY}`] },
      { question: `Deploy with ${OTHER_KEY}?`, labels: [`Use ${KEY}.`, `use ${OTHER_KEY}`, 'Cancel'] },
    ]],
    ['a question the mask keeps beside one it changes, and a masked label the start of another', [
      { question: 'Which region should the deploy use?', labels: ['us-east-1', 'eu-west-1'] },
      { question: `Rotate ${TOKEN}?`, labels: [`Use ${KEY}`, `Use ${OTHER_KEY} today`, 'Yes', `Yes, and curl ${KEY}`] },
    ]],
    ['options that read the same up to the dial\'s 80-byte cut once masked', [
      { question: 'Which mug?', labels: [`Use ${KEY} with oat milk and no sugar, served hot in the tall blue mug by the door`,
        `Use ${OTHER_KEY} with oat milk and no sugar, served hot in the tall blue mug by the window`, '🍵 tea'] },
    ]],
  ])('shapes %s as the screen\'s mask shapes a whole dialog', (_name, questions) => {
    expect(hook().askedQuestions(toolInput(questions)))
      .toEqual(questions.map(({ question, labels }, i) => screenMasked(question, labels, questions.length >= 2 ? i + 1 : null)))
  })

  it('folds white space before it masks, and takes nothing with a control character', () => {
    const { askedQuestions } = hook()
    expect(askedQuestions(toolInput([{ question: ' Which\nregion\tshould  it use? ', labels: ['us-east-1\n(Virginia)', 'No'] }])))
      .toEqual([{ question: 'Which region should it use?', options: ['us-east-1 (Virginia)', 'No'] }])
    // C1 too: U+009B is a terminal's CSI, U+0085 a line break no fold takes out.
    for (const text of ['Which region\u001b[31m?', 'Which region\u0000?', 'Which region\u007f?', 'Which region\u009b31m?', 'Which\u0085region?',
      'Which region\u0080?', 'Which region\u009f?']) {
      expect(askedQuestions(toolInput([{ question: text, labels: ['Yes'] }])), JSON.stringify(text)).toBeNull()
      expect(askedQuestions(toolInput([{ question: 'Which region?', labels: ['Yes', text] }])), JSON.stringify(text)).toBeNull()
    }
    expect(askedQuestions(toolInput([{ question: ' \n\t', labels: ['Yes'] }]))).toBeNull()
    expect(askedQuestions(toolInput([{ question: 'Which region?', labels: ['Yes', ' '] }]))).toBeNull()
  })

  it('takes each bound exactly, and is null one unit past it, never cut', () => {
    const { askedQuestions } = hook()
    const question = '😀'.repeat(1000) // 2,000 UTF-16 units
    const label = '😀'.repeat(100) // 200
    const all = Array.from({ length: 4 }, () => ({ question, labels: Array.from({ length: 8 }, () => label) }))
    expect(askedQuestions(toolInput(all))).toEqual(all.map(() => ({ question, options: all[0].labels })))
    for (const over of [
      [...all, all[0]],
      [{ question, labels: [...all[0].labels, label] }],
      [{ question: `${question}a`, labels: ['Yes'] }],
      [{ question: 'Which?', labels: [`${label}a`] }],
    ]) expect(askedQuestions(toolInput(over))).toBeNull()
  })

  it('is null when a text shaped for the screen passes its bound: a password masked longer, a number put in front', () => {
    const { askedQuestions } = hook()
    // `://u:p@h` masks as `://u:[secret]@h`, 7 units longer; the two read alike only once masked, so each gains `(n) `.
    const labels = (length: number) => ['p', 'q'].map((password) => `Use ://u:${password}@h `.padEnd(length, 'x'))
    expect(askedQuestions(toolInput([{ question: 'Which?', labels: labels(189) }]))?.[0].options.map((l) => l.length)).toEqual([200, 200])
    expect(askedQuestions(toolInput([{ question: 'Which?', labels: labels(190) }]))).toBeNull()
    const question = (length: number) => 'Use ://u:p@h '.padEnd(length, 'x')
    expect(askedQuestions(toolInput([{ question: question(1989), labels: ['Yes'] }, { question: 'Next?', labels: ['No'] }]))?.[0].question)
      .toHaveLength(2000)
    expect(askedQuestions(toolInput([{ question: question(1990), labels: ['Yes'] }, { question: 'Next?', labels: ['No'] }]))).toBeNull()
  })

  it('is null for any other input', () => {
    const { askedQuestions } = hook()
    for (const input of [
      undefined, null, 'Which?', {}, { questions: [] }, { questions: 'Which?' }, { questions: [null] },
      { questions: [{ question: 7, options: [{ label: 'Yes' }] }] },
      { questions: [{ question: 'Which?' }] }, { questions: [{ question: 'Which?', options: [] }] },
      { questions: [{ question: 'Which?', options: ['Yes'] }] }, { questions: [{ question: 'Which?', options: [{ label: 7 }] }] },
      { questions: [{ question: 'Which?', options: [{ description: 'Yes' }] }] },
    ]) expect(askedQuestions(input), JSON.stringify(input)).toBeNull()
  })
})

/** A Codex call queued while it works, its input as its PostToolUse hook gives it: titles and options' labels (#5520). */
const queuedInput = (questions: Array<{ title: unknown; options: unknown }>) => ({ questions })

describe('the hook\'s questions of a Codex call queued while it works (#5520)', () => {
  const recorded = JSON.parse(source('./engines/codex/__fixtures__/async-question-hook-post-two-in-one-call-0.175.0.json')) as {
    tool_input: { questions: Array<{ title: string; options: string[] }> }
  }

  it('gives the recorded call\'s titles and options as AskUserQuestion\'s are shaped', () => {
    const { queuedQuestions, askedQuestions } = hook()
    const asked = recorded.tool_input.questions
    expect(queuedQuestions(recorded.tool_input)).toEqual([
      { question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] },
      { question: 'Ship it today?', options: ['Yes', 'No'] },
    ])
    expect(queuedQuestions(recorded.tool_input))
      .toEqual(askedQuestions(toolInput(asked.map(({ title, options }) => ({ question: title, labels: options })))))
  })

  it('masks a title and its options as the screen\'s mask shapes a whole call', () => {
    const questions = [
      { question: `Deploy with ${KEY}?`, labels: [`Use ${KEY}`, `Use ${OTHER_KEY}`, 'No'] },
      { question: 'Ship it today?', labels: ['Yes', 'No'] },
    ]
    expect(hook().queuedQuestions(queuedInput(questions.map(({ question, labels }) => ({ title: question, options: labels })))))
      .toEqual(questions.map(({ question, labels }, i) => screenMasked(question, labels, i + 1)))
  })

  it('is null past a bound, for a control character, and for any other input', () => {
    const { queuedQuestions } = hook()
    const ship = { title: 'Ship it today?', options: ['Yes', 'No'] }
    for (const input of [
      undefined, null, {}, queuedInput([]), { questions: 'Ship it today?' }, { questions: [null] },
      queuedInput([ship, ship, ship, ship, ship]),
      queuedInput([{ title: `${'😀'.repeat(1000)}a`, options: ['Yes'] }]),
      queuedInput([{ title: 'Ship it today?', options: ['Yes', 7] }]),
      queuedInput([{ title: 'Ship it today?', options: [{ label: 'Yes' }] }]),
      queuedInput([{ title: 'Ship it today?', options: [`${'😀'.repeat(100)}a`] }]),
      queuedInput([{ title: 'Ship it today?', options: Array.from({ length: 9 }, (_, i) => `Option ${i + 1}`) }]),
      queuedInput([{ title: 'Ship it today?', options: [] }]),
      queuedInput([{ title: 'Ship it today?', options: 'Yes' }]),
      queuedInput([{ title: 7, options: ['Yes'] }]),
      queuedInput([{ title: 'Ship it\u001b[31m today?', options: ['Yes'] }]),
      queuedInput([{ title: 'Ship it today?', options: ['Yes\u009b31m'] }]),
      // AskUserQuestion's own shape is not a queued call's.
      toolInput([{ question: 'Ship it today?', labels: ['Yes', 'No'] }]),
    ]) expect(queuedQuestions(input), JSON.stringify(input)).toBeNull()
  })
})
