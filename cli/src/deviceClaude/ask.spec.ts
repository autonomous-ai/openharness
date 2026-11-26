/**
 * The AskUserQuestion hooks' clients: `ask` holds the question at the daemon and prints Claude Code's decision only for
 * the person's answer on the bar, and `answered` tells the daemon the question was answered, reading nothing back. The
 * questions `ask` prints are the ones Claude Code wrote to its stdin, never the daemon's. Every daemon here is a listener
 * on a throwaway socket.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HELD_QUESTION_BOUNDS } from '../core/deviceHookCalls.js'
import { hookTokenPath } from '../lib/hookAuth.js'
import { unixSocketPath } from '../lib/localSocket.js'
import {
  ASK_BOUNDS, ASK_HOLD_MS, daemonAnswered, daemonHold, runAnswered, runAsk, type AnsweredBody, type AskBody, type HoldReply,
} from './ask.js'

/** Names the daemon's socket only: every daemon here listens on a socket in a throwaway folder. */
const PORT = 4996

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const step of cleanup.splice(0).reverse()) await step()
})

const QUESTIONS = [{
  question: 'Which database for the tests?',
  header: 'Database',
  options: [{ label: 'SQLite', description: 'Fast, in memory' }, { label: 'Postgres', description: 'As in production' }],
  multiSelect: false,
}]

/** Claude Code's PermissionRequest hook input for AskUserQuestion, as it writes it to the hook's stdin. */
function hookInput(fields: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: 'sess-1', transcript_path: '/home/me/.claude/projects/repo/sess-1.jsonl', cwd: '/repo',
    permission_mode: 'default', prompt_id: 'prompt-1', hook_event_name: 'PermissionRequest',
    tool_name: 'AskUserQuestion', tool_input: { questions: QUESTIONS }, ...fields,
  })
}

/** The same input with [questions] in place of the tool's. */
const asking = (questions: unknown, fields: Record<string, unknown> = {}) => hookInput({ tool_input: { questions }, ...fields })

/** Claude Code's PostToolUse hook input for an answered AskUserQuestion. */
function answeredInput(fields: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: 'sess-1', transcript_path: '/home/me/.claude/projects/repo/sess-1.jsonl', cwd: '/repo',
    permission_mode: 'default', hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion',
    tool_input: { questions: QUESTIONS, answers: { 'Which database for the tests?': 'SQLite' } },
    tool_response: { answers: { 'Which database for the tests?': 'SQLite' } }, ...fields,
  })
}

async function* chunks(...parts: Array<Buffer | string>): AsyncIterable<Buffer | string> {
  yield* parts
}

const BODY: AskBody = { engine: 'claude', sessionId: 'sess-1', cwd: '/repo', questions: QUESTIONS }

const reply = (status: number, body: unknown): HoldReply => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) })

/** The decision Claude Code reads: allow, with the questions as read and each answer under its question's own text. */
function decision(questions: unknown, answers: Record<string, string>): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { questions, answers } } },
  })
}

/** `ask` run on [stdin] against a daemon whose hold gives [answer]: what it posted, what it printed and its exit code. */
async function ask(stdin: AsyncIterable<Buffer | string> | string, answer: HoldReply | (() => Promise<HoldReply>) = null) {
  const bodies: AskBody[] = []
  const printed: string[] = []
  const code = await runAsk({
    stdin: typeof stdin === 'string' ? chunks(stdin) : stdin,
    hold: async (body) => { bodies.push(body); return typeof answer === 'function' ? answer() : answer },
    print: (line) => { printed.push(line) },
  })
  return { code, bodies, printed }
}

/** `answered` run on [stdin]: what it posted and its exit code. */
async function answered(stdin: AsyncIterable<Buffer | string> | string) {
  const bodies: AnsweredBody[] = []
  const code = await runAnswered({ stdin: typeof stdin === 'string' ? chunks(stdin) : stdin, post: async (body) => { bodies.push(body) } })
  return { code, bodies }
}

/** The core's own bounds, read from the contract: a body past any of them it refuses whole. */
function withinBounds(body: AskBody): boolean {
  const b = HELD_QUESTION_BOUNDS
  const text = (value: string | undefined, max: number) => value === undefined || (value.length <= max && !/[\u0000-\u001f\u007f]/.test(value))
  return Buffer.byteLength(JSON.stringify(body)) <= b.bodyBytes && body.sessionId.length <= b.sessionId && text(body.cwd, b.cwd)
    && body.questions.length >= 1 && body.questions.length <= b.questions
    && body.questions.every((q) => text(q.question, b.question) && text(q.header, b.header) && typeof q.multiSelect === 'boolean'
      && q.options.length >= 1 && q.options.length <= b.options
      && q.options.every((o) => text(o.label, b.label) && text(o.description, b.description)))
}

describe('runAsk', () => {
  it('holds the question and prints the decision for the answer on the bar: allow, the questions as read, the answer under its question', async () => {
    const run = await ask(hookInput(), reply(200, { answers: ['SQLite'] }))
    expect(run).toEqual({ code: 0, bodies: [BODY], printed: [decision(QUESTIONS, { 'Which database for the tests?': 'SQLite' })] })
    expect(run.printed[0]).toBe('{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":'
      + `{"questions":${JSON.stringify(QUESTIONS)},"answers":{"Which database for the tests?":"SQLite"}}}}}`)
  })

  // The daemon answers with words only: what Claude Code is told was asked is what it wrote, every field, uncut.
  it('prints the questions exactly as stdin had them, fields it does not know and texts past the bounds too, never the posted ones', async () => {
    const long = `${'Which database should the integration tests run against? '.repeat(30)}\n(pick one)`
    const questions = [{
      question: long, header: 'Database', multiSelect: false, extra: { kept: [1, 2] },
      options: [{ label: 'SQLite', description: 'Fast', preview: 'sqlite://memory' }, { label: 'Postgres' }],
    }]
    const run = await ask(asking(questions), reply(200, { answers: ['Postgres'] }))
    expect(run.bodies[0].questions[0].question).toHaveLength(HELD_QUESTION_BOUNDS.question)
    expect(run.bodies[0].questions[0]).not.toHaveProperty('extra')
    expect(run.bodies[0].questions[0].options[0]).toEqual({ label: 'SQLite', description: 'Fast' })
    expect(run.printed).toEqual([decision(questions, { [long]: 'Postgres' })])
  })

  it('two questions: each answer under its own question, in the order asked, a multi-select\'s labels joined as the daemon sent them', async () => {
    const questions = [
      QUESTIONS[0],
      { question: 'Which checks?', header: 'Checks', multiSelect: true, options: [{ label: 'Lint' }, { label: 'Types' }, { label: 'Tests' }] },
    ]
    const run = await ask(asking(questions), reply(200, { answers: ['SQLite', 'Lint, Tests'] }))
    expect(run.bodies[0].questions).toEqual(questions)
    expect(run.printed).toEqual([decision(questions, { 'Which database for the tests?': 'SQLite', 'Which checks?': 'Lint, Tests' })])
  })

  it('reads stdin in strings as in buffers', async () => {
    const text = hookInput()
    const run = await ask(chunks(text.slice(0, 10), Buffer.from(text.slice(10))), reply(200, { answers: ['SQLite'] }))
    expect(run.bodies).toEqual([BODY])
    expect(run.printed).toHaveLength(1)
  })

  // The audited line: an answer becomes a decision for AskUserQuestion alone, whatever the daemon would say.
  it.each(['Bash', 'Write', 'ExitPlanMode', 'mcp__github__create_issue'])('holds nothing and prints nothing for %s', async (tool) => {
    const run = await ask(hookInput({ tool_name: tool }), reply(200, { answers: ['SQLite'] }))
    expect(run).toEqual({ code: 0, bodies: [], printed: [] })
  })

  const question = (fields: Record<string, unknown> = {}) => ({ ...QUESTIONS[0], ...fields })
  it.each([
    ['stdin that is not JSON', 'not json'],
    ['empty stdin', ''],
    ['JSON that is not an object', '["AskUserQuestion"]'],
    ['no hook_event_name', hookInput({ hook_event_name: undefined })],
    ['another hook event', hookInput({ hook_event_name: 'PreToolUse' })],
    ['no tool_name', hookInput({ tool_name: undefined })],
    ['no session_id', hookInput({ session_id: undefined })],
    ['an empty session_id', hookInput({ session_id: '' })],
    ['a session_id that is not a string', hookInput({ session_id: 7 })],
    // A session's id cut would be another session's: one the core cannot hold is not sent.
    ['a session_id of 129 characters', hookInput({ session_id: 's'.repeat(129) })],
    ['a session_id with a control character', hookInput({ session_id: 'sess-1\n' })],
    ['no tool_input', hookInput({ tool_input: undefined })],
    ['questions that are not an array', asking({ 0: QUESTIONS[0] })],
    ['no questions', asking([])],
    ['5 questions', asking([1, 2, 3, 4, 5].map((n) => question({ question: `Question ${n}?` })))],
    ['a question that is not an object', asking(['Which database?'])],
    ['a question with no text', asking([question({ question: undefined })])],
    ['a question with empty text', asking([question({ question: '' })])],
    ['a question whose text is not a string', asking([question({ question: 7 })])],
    ['options that are not an array', asking([question({ options: 'SQLite' })])],
    ['no options', asking([question({ options: [] })])],
    ['5 options', asking([question({ options: ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label })) })])],
    ['an option that is not an object', asking([question({ options: ['SQLite'] })])],
    ['an option with no label', asking([question({ options: [{ description: 'Fast' }] })])],
    ['an option with an empty label', asking([question({ options: [{ label: '' }] })])],
    // The answers go under each question's text: two of the same text could not both be answered.
    ['two questions of the same text', asking([question(), question({ header: 'Again' })])],
  ])('holds nothing and prints nothing for %s', async (_case, stdin) => {
    expect(await ask(stdin, reply(200, { answers: ['SQLite'] }))).toEqual({ code: 0, bodies: [], printed: [] })
  })

  it('holds nothing for 256 KB + 1 of stdin, and holds 256 KB', async () => {
    const padded = (bytes: number) => {
      const text = hookInput({ pad: 'x'.repeat(bytes - Buffer.byteLength(hookInput({ pad: '' }))) })
      expect(Buffer.byteLength(text)).toBe(bytes)
      const half = Buffer.from(text)
      return chunks(half.subarray(0, 100_000), half.subarray(100_000))
    }
    expect((await ask(padded(256 * 1024 + 1))).bodies).toEqual([])
    expect((await ask(padded(256 * 1024))).bodies).toEqual([BODY])
  })

  it('holds 4 questions of 4 options each', async () => {
    const questions = [1, 2, 3, 4].map((n) => question({ question: `Question ${n}?`, options: ['A', 'B', 'C', 'D'].map((label) => ({ label })) }))
    const run = await ask(asking(questions))
    expect(run.bodies).toEqual([{ ...BODY, questions }])
  })

  it('cuts every text to its bound, between characters: never between the two halves of one', async () => {
    const b = HELD_QUESTION_BOUNDS
    // An emoji is two code units: one that would straddle the bound is left out whole.
    const straddling = (max: number) => `${'a'.repeat(max - 1)}😀tail`
    const run = await ask(asking([{
      question: 'q'.repeat(b.question + 1), header: straddling(b.header), multiSelect: false,
      options: [{ label: 'l'.repeat(b.label + 5), description: straddling(b.description) }, { label: `${'b'.repeat(b.label - 2)}😀` }],
    }]))
    expect(run.bodies[0].questions).toEqual([{
      question: 'q'.repeat(b.question), header: 'a'.repeat(b.header - 1), multiSelect: false,
      options: [{ label: 'l'.repeat(b.label), description: 'a'.repeat(b.description - 1) }, { label: `${'b'.repeat(b.label - 2)}😀` }],
    }])
  })

  // The core refuses a field with one (core/observedHook.ts `bounded`): the question would not reach the bar at all.
  it('a control character becomes a space in every text, and the rest is kept as written', async () => {
    const odd = 'a\tb\nc\u0000d\u001fe\u007ff\u0085g'
    const run = await ask(asking([{ question: odd, header: odd, multiSelect: false, options: [{ label: odd, description: odd }] }]))
    const clean = 'a b c d e f\u0085g'
    expect(run.bodies[0].questions).toEqual([{ question: clean, header: clean, multiSelect: false, options: [{ label: clean, description: clean }] }])
  })

  it.each([
    [true, true], [false, false], [undefined, false], ['true', false], [1, false], [null, false],
  ])('multiSelect %j is posted as %j', async (multiSelect, posted) => {
    const run = await ask(asking([question({ multiSelect })]))
    expect(run.bodies[0].questions[0].multiSelect).toBe(posted)
  })

  it('a header or a description that is missing, empty or not a string is left out', async () => {
    const run = await ask(asking([
      { question: 'First?', options: [{ label: 'A' }, { label: 'B', description: '' }, { label: 'C', description: 7 }] },
      { question: 'Second?', header: '', options: [{ label: 'A' }] },
      { question: 'Third?', header: ['x'], options: [{ label: 'A' }] },
    ]))
    expect(run.bodies[0].questions).toStrictEqual([
      { question: 'First?', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], multiSelect: false },
      { question: 'Second?', options: [{ label: 'A' }], multiSelect: false },
      { question: 'Third?', options: [{ label: 'A' }], multiSelect: false },
    ])
  })

  // A cwd cut would be another folder: one the core would refuse is left out, and the question still goes.
  it.each([
    ['of 1025 characters', `/${'d'.repeat(1024)}`],
    ['with a newline', '/repo\n/other'],
    ['that is not a string', 7],
    ['that is missing', undefined],
  ])('a cwd %s is left out, and the rest is still held', async (_case, cwd) => {
    const { cwd: _cwd, ...noCwd } = BODY
    expect((await ask(hookInput({ cwd }))).bodies).toStrictEqual([noCwd])
  })

  it('a cwd of 1024 characters is held', async () => {
    const cwd = `/${'d'.repeat(1023)}`
    expect((await ask(hookInput({ cwd }))).bodies).toStrictEqual([{ ...BODY, cwd }])
  })

  // The core refuses a body past 16 KB of UTF-8 whole, while the fields' bounds count code units: Vietnamese or CJK text
  // at those bounds is some 40 KB. The question still goes, with less of it.
  describe('a body past 16 KB', () => {
    const b = HELD_QUESTION_BOUNDS
    const bytes = (body: AskBody) => Buffer.byteLength(JSON.stringify(body))
    /** 4 questions of 4 options, every text of [char] at its bound. */
    const full = (char: string) => [1, 2, 3, 4].map((n) => ({
      question: `${n}${char.repeat(b.question - 1)}`, header: char.repeat(b.header), multiSelect: false,
      options: [1, 2, 3, 4].map((m) => ({ label: `${m}${char.repeat(b.label - 1)}`, description: char.repeat(b.description) })),
    }))

    it('every text at its bound in plain letters is held whole', async () => {
      const run = await ask(asking(full('a')))
      expect(run.bodies[0].questions[0].question).toHaveLength(b.question)
      expect(run.bodies[0].questions[3].options[3].description).toHaveLength(b.description)
      expect(bytes(run.bodies[0])).toBeLessThanOrEqual(b.bodyBytes)
    })

    it('loses the options\' descriptions first, the questions, headers and labels kept whole', async () => {
      const questions = [1, 2, 3, 4].map((n) => ({
        question: `Câu hỏi số ${n}: chúng ta nên dùng cơ sở dữ liệu nào cho bộ kiểm thử?`, header: 'Dữ liệu', multiSelect: false,
        options: [1, 2, 3, 4].map((m) => ({ label: `Lựa chọn ${m}`, description: 'ữ'.repeat(b.description) })),
      }))
      const run = await ask(asking(questions), reply(200, { answers: ['Lựa chọn 1', 'Lựa chọn 2', 'Lựa chọn 3', 'Lựa chọn 4'] }))
      expect(run.bodies[0].questions).toStrictEqual(questions.map(({ options, ...question }) => ({ ...question, options: options.map(({ label }) => ({ label })) })))
      expect(bytes(run.bodies[0])).toBeLessThanOrEqual(b.bodyBytes)
      // What Claude Code is told was asked is still stdin's, descriptions and all.
      expect(run.printed).toEqual([decision(questions, Object.fromEntries(questions.map(({ question }, i) => [question, `Lựa chọn ${i + 1}`])))])
    })

    it('then cuts the question texts, as little as fits', async () => {
      const run = await ask(asking(full('日')))
      expect(run.bodies).toHaveLength(1)
      const [body] = run.bodies
      expect(bytes(body)).toBeLessThanOrEqual(b.bodyBytes)
      const cut = body.questions[0].question.length
      expect(cut).toBeLessThan(b.question)
      full('日').forEach((question, i) => {
        expect(body.questions[i]).toStrictEqual({
          question: question.question.slice(0, cut), header: question.header, multiSelect: false,
          options: question.options.map(({ label }) => ({ label })),
        })
      })
      // One more character each would not fit.
      const longer = { ...body, questions: body.questions.map((question, i) => ({ ...question, question: full('日')[i].question.slice(0, cut + 1) })) }
      expect(bytes(longer)).toBeGreaterThan(b.bodyBytes)
      expect(withinBounds(body)).toBe(true)
    })

    // A lone half of a surrogate pair is six bytes in JSON: labels of them leave little room.
    it('then leaves out the cwd, the questions whole again, when even the shortest questions do not fit with it', async () => {
      const questions = [1, 2, 3, 4].map((n) => ({
        question: `Question ${n}?`, multiSelect: false,
        options: [1, 2, 3, 4].map((m) => ({ label: m === 4 ? `Other ${m}` : `${m}${'\ud800'.repeat(b.label - 1)}` })),
      }))
      const cwd = `/${'日'.repeat(b.cwd - 1)}`
      const run = await ask(asking(questions, { cwd }))
      expect(run.bodies).toHaveLength(1)
      expect(run.bodies[0]).not.toHaveProperty('cwd')
      expect(run.bodies[0].questions.map(({ question }) => question)).toEqual(questions.map(({ question }) => question))
      expect(bytes(run.bodies[0])).toBeLessThanOrEqual(b.bodyBytes)
      expect(bytes({ ...run.bodies[0], cwd, questions: run.bodies[0].questions.map((question) => ({ ...question, question: question.question.slice(0, 2) })) }))
        .toBeGreaterThan(b.bodyBytes)
    })

    it('holds nothing when nothing fits', async () => {
      const questions = [1, 2, 3, 4].map((n) => ({
        question: `Question ${n}?`, multiSelect: false, options: [1, 2, 3, 4].map((m) => ({ label: `${m}${'\ud800'.repeat(b.label - 1)}` })),
      }))
      expect(await ask(asking(questions), reply(200, { answers: ['1', '2', '3', '4'] }))).toEqual({ code: 0, bodies: [], printed: [] })
    })
  })

  it('the core takes every body it holds, at each bound', async () => {
    const b = HELD_QUESTION_BOUNDS
    const bodies = [
      ...(await ask(hookInput())).bodies,
      ...(await ask(asking([question({ question: `${'😀'.repeat(b.question)}`, header: 'h\u0000'.repeat(b.header) })], { cwd: `/${'d'.repeat(1023)}` }))).bodies,
      ...(await ask(asking([1, 2, 3, 4].map((n) => question({ question: `${n}${'\n'.repeat(2000)}`, options: [1, 2, 3, 4].map((m) => ({ label: `${m}${'x'.repeat(300)}`, description: 'y'.repeat(500) })) }))))).bodies,
    ]
    expect(bodies).toHaveLength(3)
    for (const body of bodies) expect(withinBounds(body)).toBe(true)
  })

  it('a question named __proto__ is answered under its own key', async () => {
    const questions = [question({ question: '__proto__' })]
    const run = await ask(asking(questions), reply(200, { answers: ['SQLite'] }))
    expect(run.printed[0]).toContain('"answers":{"__proto__":"SQLite"}')
    expect(Object.keys(JSON.parse(run.printed[0]).hookSpecificOutput.decision.updatedInput.answers)).toEqual(['__proto__'])
  })

  it('an answer of 2000 characters is printed', async () => {
    const words = 'w'.repeat(HELD_QUESTION_BOUNDS.answer)
    expect((await ask(hookInput(), reply(200, { answers: [words] }))).printed).toEqual([decision(QUESTIONS, { 'Which database for the tests?': words })])
  })

  // Anything but one answer per question it posted leaves the terminal's dialog alone, as with no Max.
  it.each([
    ['no reply (no daemon, a socket error, the guard)', null],
    ['204', reply(204, '')],
    ['400', reply(400, { error: 'invalid' })],
    ['401', reply(401, { answers: ['SQLite'] })],
    ['503', reply(503, { answers: ['SQLite'] })],
    ['a 201 with answers', reply(201, { answers: ['SQLite'] })],
    ['a body that is not JSON', reply(200, 'SQLite')],
    ['a body that is not an object', reply(200, ['SQLite'])],
    ['no answers', reply(200, {})],
    ['answers that are not an array', reply(200, { answers: { 'Which database for the tests?': 'SQLite' } })],
    ['no answer', reply(200, { answers: [] })],
    ['one answer too many', reply(200, { answers: ['SQLite', 'Postgres'] })],
    ['an empty answer', reply(200, { answers: [''] })],
    ['an answer that is not a string', reply(200, { answers: [1] })],
    ['an answer that is null', reply(200, { answers: [null] })],
    ['an answer of 2001 characters', reply(200, { answers: ['w'.repeat(2001)] })],
    ['a decision of the daemon\'s own', reply(200, { hookSpecificOutput: { decision: { behavior: 'allow' } } })],
  ])('prints nothing for %s', async (_case, answer) => {
    const run = await ask(hookInput(), answer)
    expect(run).toEqual({ code: 0, bodies: [BODY], printed: [] })
  })

  it('two questions answered once prints nothing', async () => {
    const questions = [QUESTIONS[0], question({ question: 'Which checks?' })]
    expect((await ask(asking(questions), reply(200, { answers: ['SQLite'] }))).printed).toEqual([])
  })

  it('always exits 0 and prints nothing: a hold that throws, stdin that fails, a print that throws', async () => {
    expect(await ask(hookInput(), async () => { throw new Error('boom') })).toEqual({ code: 0, bodies: [BODY], printed: [] })
    async function* failing(): AsyncIterable<Buffer> { yield Buffer.from('{'); throw new Error('EIO') }
    expect(await ask(failing(), reply(200, { answers: ['SQLite'] }))).toEqual({ code: 0, bodies: [], printed: [] })
    const code = await runAsk({
      stdin: chunks(hookInput()), hold: async () => reply(200, { answers: ['SQLite'] }), print: () => { throw new Error('EPIPE') },
    })
    expect(code).toBe(0)
  })

  it('the client\'s bounds are the core\'s, and its hold outlasts the hook\'s 600 s', () => {
    expect(ASK_BOUNDS).toEqual(HELD_QUESTION_BOUNDS)
    expect(ASK_HOLD_MS).toBe(610_000)
  })
})

describe('runAnswered', () => {
  it('tells the daemon the session\'s question was answered, and nothing of the answer', async () => {
    const run = await answered(answeredInput())
    expect(run).toEqual({ code: 0, bodies: [{ engine: 'claude', sessionId: 'sess-1', answered: true }] })
    expect(JSON.stringify(run.bodies)).not.toContain('SQLite')
  })

  it.each([
    ['stdin that is not JSON', 'not json'],
    ['empty stdin', ''],
    ['JSON that is not an object', '["AskUserQuestion"]'],
    ['another tool', answeredInput({ tool_name: 'Bash' })],
    ['ExitPlanMode', answeredInput({ tool_name: 'ExitPlanMode' })],
    ['no tool_name', answeredInput({ tool_name: undefined })],
    ['no session_id', answeredInput({ session_id: undefined })],
    ['an empty session_id', answeredInput({ session_id: '' })],
    ['a session_id of 129 characters', answeredInput({ session_id: 's'.repeat(129) })],
  ])('sends nothing for %s', async (_case, stdin) => {
    expect(await answered(stdin)).toEqual({ code: 0, bodies: [] })
  })

  it('sends nothing for 256 KB + 1 of stdin', async () => {
    const text = answeredInput({ pad: 'x'.repeat(256 * 1024 + 1 - Buffer.byteLength(answeredInput({ pad: '' }))) })
    expect(Buffer.byteLength(text)).toBe(256 * 1024 + 1)
    expect(await answered(text)).toEqual({ code: 0, bodies: [] })
  })

  it('always exits 0: a post that throws, stdin that fails', async () => {
    expect(await runAnswered({ stdin: chunks(answeredInput()), post: async () => { throw new Error('boom') } })).toBe(0)
    async function* failing(): AsyncIterable<Buffer> { yield Buffer.from('{'); throw new Error('EIO') }
    expect(await answered(failing())).toEqual({ code: 0, bodies: [] })
  })
})

type Seen = { url?: string; headers: IncomingHttpHeaders; body: string }

/** A daemon on its socket in a throwaway data folder that hears each request whole, then [answer]s it. `gone` resolves
 *  once a client's connection closed. */
async function socketDaemon(answer: (res: ServerResponse, req: IncomingMessage) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-'))
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
  const seen: Seen[] = []
  let heard!: () => void
  let left!: () => void
  const first = new Promise<void>((resolve) => { heard = resolve })
  const gone = new Promise<void>((resolve) => { left = resolve })
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('end', () => { seen.push({ url: req.url, headers: req.headers, body }); heard(); answer(res, req) })
  })
  // A client that went first leaves the server's end of its socket to fail a late write.
  server.on('connection', (socket) => {
    socket.on('error', () => {})
    socket.on('close', () => left())
  })
  cleanup.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  await new Promise<void>((resolve) => { server.listen(unixSocketPath(dataDir, PORT)!, resolve) })
  return { seen, first, gone, dataDir }
}

const answers = (status: number, body: string) => (res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(body)
}

describe('daemonHold', () => {
  it('posts the body to /api/hook/question over the socket, with no credential, and gives back the reply', async () => {
    const daemon = await socketDaemon(answers(200, '{"answers":["SQLite"]}'))
    expect(await daemonHold(daemon.dataDir, PORT)(BODY)).toEqual({ status: 200, body: '{"answers":["SQLite"]}' })
    expect(daemon.seen).toHaveLength(1)
    expect(daemon.seen[0].url).toBe('/api/hook/question')
    expect(daemon.seen[0].headers['content-type']).toBe('application/json')
    expect(JSON.parse(daemon.seen[0].body)).toEqual(BODY)
    expect(daemon.seen[0].headers['x-harness-hook-token']).toBeUndefined()
    expect(existsSync(hookTokenPath(daemon.dataDir))).toBe(false)
  })

  // The hold is the point: the person answers on the bar whenever they do, and `asked`'s one second would drop it.
  it('holds past a second: the reply of a daemon that answers late is taken', async () => {
    const daemon = await socketDaemon((res) => { setTimeout(() => answers(200, '{"answers":["SQLite"]}')(res), 1_100) })
    const started = Date.now()
    expect(await daemonHold(daemon.dataDir, PORT)(BODY)).toEqual({ status: 200, body: '{"answers":["SQLite"]}' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_100)
  })

  it.each([[204, ''], [400, '{"error":"invalid"}'], [503, '{"error":"no devices"}']])('gives back a %i as it came', async (status, body) => {
    const daemon = await socketDaemon(answers(status, body))
    expect(await daemonHold(daemon.dataDir, PORT)(BODY)).toEqual({ status, body })
  })

  it('a daemon that closes the socket while it holds gives no reply', async () => {
    const daemon = await socketDaemon((_res, req) => { req.socket.destroy() })
    expect(await daemonHold(daemon.dataDir, PORT)(BODY)).toBeNull()
  })

  it('a daemon that closes the socket in the middle of its reply gives no reply', async () => {
    const daemon = await socketDaemon((res, req) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' })
      res.write('{"answers":', () => req.socket.destroy())
    })
    expect(await daemonHold(daemon.dataDir, PORT)(BODY)).toBeNull()
  })

  it('a reply past 64 KB is no reply', async () => {
    const daemon = await socketDaemon(answers(200, JSON.stringify({ answers: ['w'.repeat(64 * 1024)] })))
    expect(await daemonHold(daemon.dataDir, PORT)(BODY)).toBeNull()
  })

  // Claude Code ends the hook at its 600 s; the guard frees a client nothing ended, and its going ends the hold.
  it('gives up at its guard, and the daemon sees the request go', async () => {
    const daemon = await socketDaemon(() => {})
    const held = daemonHold(daemon.dataDir, PORT, 'darwin', 200)(BODY)
    await daemon.first
    expect(JSON.parse(daemon.seen[0].body)).toEqual(BODY)
    expect(await held).toBeNull()
    await daemon.gone
  })

  it('a daemon that is not running gives no reply, at once', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ak-'))
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
    expect(await daemonHold(dataDir, PORT)(BODY)).toBeNull()
  })

  // Over the port anyone holding it while the daemon restarts would hear the question and could answer it (audit H1).
  it('holds nothing and creates no hook token where there is no socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ak-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const dataDir = join(dir, 'd'.repeat(100))
    mkdirSync(dataDir, { mode: 0o700 })
    vi.stubEnv('HOME', join(dir, 'h'.repeat(100)))
    expect(unixSocketPath(dataDir, PORT)).toBeNull()
    expect(await daemonHold(dataDir, PORT)(BODY)).toBeNull()
    expect(existsSync(hookTokenPath(dataDir))).toBe(false)
  })

  it('on Windows it holds nothing this round: the terminal\'s dialog alone', async () => {
    const daemon = await socketDaemon(answers(200, '{"answers":["SQLite"]}'))
    expect(await daemonHold(daemon.dataDir, PORT, 'win32')(BODY)).toBeNull()
    expect(daemon.seen).toEqual([])
  })

  it('the held request never carries ORCA_PAIRING_CODE, ORCA_AGENT_SESSION_SPAWN_TOKEN or any other environment variable', async () => {
    vi.stubEnv('ORCA_PAIRING_CODE', 'pairing-4f1e9c')
    vi.stubEnv('ORCA_AGENT_SESSION_SPAWN_TOKEN', 'spawn-8b2d7a')
    vi.stubEnv('HARNESS_ASK_MARKER', 'marker-3c6a5e')
    const daemon = await socketDaemon(answers(204, ''))
    await runAsk({ stdin: chunks(hookInput()), hold: daemonHold(daemon.dataDir, PORT), print: () => {} })
    expect(daemon.seen).toHaveLength(1)
    for (const value of ['pairing-4f1e9c', 'spawn-8b2d7a', 'marker-3c6a5e']) expect(JSON.stringify(daemon.seen[0])).not.toContain(value)
  })
})

describe('daemonAnswered', () => {
  const ANSWERED: AnsweredBody = { engine: 'claude', sessionId: 'sess-1', answered: true }

  it('writes the body to /api/hook/question over the socket, with no credential', async () => {
    const daemon = await socketDaemon(answers(204, ''))
    await daemonAnswered(daemon.dataDir, PORT)(ANSWERED)
    await daemon.first
    expect(daemon.seen).toHaveLength(1)
    expect(daemon.seen[0].url).toBe('/api/hook/question')
    expect(JSON.parse(daemon.seen[0].body)).toEqual(ANSWERED)
    expect(daemon.seen[0].headers['x-harness-hook-token']).toBeUndefined()
  })

  // Claude Code goes on only once its PostToolUse hooks are done: written is done, whatever the daemon holds.
  it('is done once written, from a daemon that never answers', async () => {
    const daemon = await socketDaemon(() => {})
    const started = Date.now()
    await daemonAnswered(daemon.dataDir, PORT)(ANSWERED)
    expect(Date.now() - started).toBeLessThan(1_000)
    await daemon.first
    expect(JSON.parse(daemon.seen[0].body)).toEqual(ANSWERED)
  })

  it('a daemon that is not running is done at once', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ak-'))
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
    await expect(daemonAnswered(dataDir, PORT)(ANSWERED)).resolves.toBeUndefined()
  })

  it('on Windows it sends nothing this round', async () => {
    const daemon = await socketDaemon(answers(204, ''))
    await daemonAnswered(daemon.dataDir, PORT, 'win32')(ANSWERED)
    expect(daemon.seen).toEqual([])
  })
})
