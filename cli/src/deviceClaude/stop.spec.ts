/**
 * The second look at a stop, and `runStop` as the plugin's Stop hook runs it: the hook's input handed as stdin, the
 * devices' answer injected, Codex's rollout heads (Codex 0.172.0's own first lines, paths cut to /home/person/project)
 * copied into throwaway Codex homes. No listener, engine or home of the person's is touched.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUOTA_CASES } from '../cable/__fixtures__/quotaStops.js'
import { REMIND_HEAD_MAX } from '../lib/dialReminder.js'
import { asksOf, codexHeadless, DIAL_STOP_REASON, NUDGE_ANSWER_MS, runStop, stopLine, stopOutput, type StopDeps } from './stop.js'

const REASON = 'Harness: if your question needs the person, ring their dial with harness device notify, then end your turn. If not, just end your turn.'
const EVALS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'evals', 'dial-skill')
const SESSION = '3f9c2a10-7d4e-4b8a-9c61-0e5b2d7f8a43'
const ASKING = 'Which database should the export use?'
const CARDS = [{ id: '0a1b2c3d', head: 'Waiting · Which database should the export use?' }, { id: '1b2c3d4e', head: 'Tests pass on main' }]
// The plan's words, typed out, so a change to the shared lib's words shows here too.
const REMINDER = 'Dial: you have open cards: 0a1b2c3d Waiting · Which database should the export use?; 1b2c3d4e Tests pass on main. Close each whose need is gone (`harness device notify --done <id>`), and ring any new need.'

// #5343: Claude Code's weekly stop, its reset in the zone it names; 2026-12-14T08:00Z.
const WEEKLY = "You've hit your weekly limit · resets Dec 17 at 3:50pm (UTC)"
const QUOTA_NOW = 1797235200000

const cleanup: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'stop-'))
  cleanup.push(dir)
  return dir
}

async function* chunks(...parts: string[]): AsyncIterable<string> {
  yield* parts
}

const STOP_INPUT = (fields: Record<string, unknown> = {}) => JSON.stringify({
  session_id: SESSION, transcript_path: '/home/person/.claude/projects/p/s.jsonl', cwd: '/repo', hook_event_name: 'Stop',
  stop_hook_active: false, last_assistant_message: ASKING, ...fields,
})

type Answer = Awaited<ReturnType<StopDeps['ask']>>

/** runStop with every check passing and the devices answering yes, unless [deps] says otherwise; what it printed. */
async function stop(stdin: AsyncIterable<string>, deps: Partial<StopDeps> = {}) {
  const out: string[] = []
  const ask = vi.fn<StopDeps['ask']>(async () => ({ nudge: true }))
  const report = vi.fn<NonNullable<StopDeps['report']>>(async () => null)
  const code = await runStop({
    stdin, dataDir: folder(), engine: 'claude', headless: () => false, acts: () => true, ask, report, now: () => QUOTA_NOW,
    out: (line) => { out.push(line) }, ...deps,
  })
  return { code, out, ask: (deps.ask ?? ask) as typeof ask, report: (deps.report ?? report) as typeof report }
}

describe('the second look', () => {
  it('the reason is the design\'s, word for word, one line of printable ASCII with no < or >, naming harness device notify', () => {
    expect(DIAL_STOP_REASON).toBe(REASON)
    expect(DIAL_STOP_REASON).toMatch(/^[\x20-\x7e]+$/)
    expect(DIAL_STOP_REASON).not.toMatch(/[<>]/)
    expect(DIAL_STOP_REASON).toContain('harness device notify')
  })

  // Claude Code shows a block to the person as a problem, and the hook's additional context as plain text.
  it('stopOutput for Claude Code is the Stop hook\'s additional context on one line', () => {
    expect(stopOutput('claude', DIAL_STOP_REASON)).not.toContain('\n')
    expect(JSON.parse(stopOutput('claude', REMINDER))).toStrictEqual({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: REMINDER } })
  })

  it('stopOutput for Codex is the block on one line', () => {
    expect(stopOutput('codex', DIAL_STOP_REASON)).not.toContain('\n')
    expect(JSON.parse(stopOutput('codex', REMINDER))).toStrictEqual({ decision: 'block', reason: REMINDER })
  })

  // Codex on Windows reads the hook's output through PowerShell in the console's code page (CP932 and CP936 too).
  it('the stop output is ASCII for a non-ASCII head, and parses back to the same text', () => {
    const line = 'Dial: you have open cards: 0a1b2c3d Waiting · Chọn cơ sở dữ liệu nào?; 1b2c3d4e テストは通りました 🎉.'
    for (const engine of ['claude', 'codex'] as const) {
      const output = stopOutput(engine, line)
      expect(output).toMatch(/^[\x20-\x7e]+$/)
      expect(JSON.parse(output)).toStrictEqual(engine === 'claude'
        ? { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: line } }
        : { decision: 'block', reason: line })
    }
  })
})

describe('stopLine', () => {
  it('the reason on an ask and a yes, the reminder on cards, both joined by one space, or nothing', () => {
    expect(stopLine({ nudge: true }, true)).toBe(DIAL_STOP_REASON)
    expect(stopLine({ nudge: true }, false)).toBe('')
    expect(stopLine({ nudge: false, cards: CARDS }, false)).toBe(REMINDER)
    expect(stopLine({ nudge: false, cards: CARDS }, true)).toBe(REMINDER)
    expect(stopLine({ nudge: true, cards: CARDS }, false)).toBe(REMINDER)
    expect(stopLine({ nudge: true, cards: CARDS }, true)).toBe(`${DIAL_STOP_REASON} ${REMINDER}`)
    expect(stopLine({ nudge: false }, true)).toBe('')
  })

  it.each<[string, Answer]>([
    ['a key it does not know', { nudge: true, reason: 'r' }],
    ['a key it does not know beside cards', { nudge: true, cards: CARDS, more: 1 }],
    ['cards with no nudge', { cards: CARDS }],
    ['a nudge that is not a boolean', { nudge: 'yes', cards: CARDS }],
    ['cards that are not a list', { nudge: true, cards: 'x' }],
    ['no cards', { nudge: true, cards: [] }],
    ['a status', 200],
    ['none', null],
  ])('nothing for %s', (_name, answer) => {
    expect(stopLine(answer, true)).toBe('')
  })
})

describe('asksOf', () => {
  const CASES = JSON.parse(readFileSync(join(EVALS, 'test-data', 'stop-inputs.json'), 'utf8')) as { name: string; input: Record<string, unknown>; asks: boolean }[]

  // The eval's fake harness reads the same file, so the two keep one rule.
  it.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(asksOf(c.input)).toBe(c.asks)
  })

  it('no ask carries a word of the answer, in any case of the eval\'s', async () => {
    for (const c of CASES) {
      const { ask } = await stop(chunks(JSON.stringify(c.input)))
      expect(ask.mock.calls.map(([sent]) => sent), c.name).toStrictEqual([{ type: 'nudge', engine: 'claude', sessionId: SESSION, ask: c.asks, again: c.input.stop_hook_active === true }])
      const message = c.input.last_assistant_message
      const words = typeof message === 'string' ? message.split(/\s+/).filter((word) => word.length > 3) : []
      for (const word of words) expect(JSON.stringify(ask.mock.calls), c.name).not.toContain(word)
    }
  })
})

describe('runStop', () => {
  it.each<['claude' | 'codex', Record<string, unknown>]>([
    ['claude', { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: REASON } }],
    ['codex', { decision: 'block', reason: REASON }],
  ])('%s: prints its engine\'s second look once on a yes, after one ask of the engine, the session and ask true', async (engine, printed) => {
    const { code, out, ask } = await stop(chunks(STOP_INPUT()), { engine })
    expect({ code, out: out.map((line) => JSON.parse(line) as unknown) }).toEqual({ code: 0, out: [printed] })
    expect(ask.mock.calls).toStrictEqual([[{ type: 'nudge', engine, sessionId: SESSION, ask: true, again: false }]])
    for (const word of ASKING.split(' ')) expect(JSON.stringify(ask.mock.calls)).not.toContain(word)
  })

  it.each<[string, Record<string, unknown>]>([
    ['stop_hook_active true', { stop_hook_active: true }],
    ['no message', { last_assistant_message: undefined }],
    ['an empty message', { last_assistant_message: '' }],
    ['a message that is not a string', { last_assistant_message: ['Which one?'] }],
    ['no question mark in the tail', { last_assistant_message: `Which one?${'x'.repeat(400)}` }],
  ])('reports every stop past step 1, with ask false and nothing printed: %s', async (_name, fields) => {
    const { code, out, ask } = await stop(chunks(STOP_INPUT(fields)))
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(ask.mock.calls).toStrictEqual([[{ type: 'nudge', engine: 'claude', sessionId: SESSION, ask: false, again: fields.stop_hook_active === true }]])
  })

  it('the report says again on stop_hook_active', async () => {
    const said = async (input: string) => (await stop(chunks(input))).ask.mock.calls.map(([sent]) => sent.again)
    expect(await said(STOP_INPUT({ stop_hook_active: true }))).toStrictEqual([true])
    expect(await said(STOP_INPUT({ stop_hook_active: false }))).toStrictEqual([false])
    expect(await said(STOP_INPUT({ stop_hook_active: undefined }))).toStrictEqual([false])
    expect(await said(STOP_INPUT({ stop_hook_active: 'true' }))).toStrictEqual([false])
  })

  it.each<['claude' | 'codex', Record<string, unknown>]>([
    ['claude', { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: REMINDER } }],
    ['codex', { decision: 'block', reason: REMINDER }],
  ])('an answer with cards prints the reminder for each engine, on one line: %s', async (engine, printed) => {
    const answer = vi.fn<StopDeps['ask']>(async () => ({ nudge: false, cards: CARDS }))
    const { code, out } = await stop(chunks(STOP_INPUT({ last_assistant_message: 'Done.' })), { engine, ask: answer })
    expect(out).toHaveLength(1)
    expect(out[0]).not.toContain('\n')
    expect({ code, out: out.map((line) => JSON.parse(line) as unknown) }).toEqual({ code: 0, out: [printed] })
  })

  it.each<['claude' | 'codex', (line: string) => Record<string, unknown>]>([
    ['claude', (line) => ({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: line } })],
    ['codex', (line) => ({ decision: 'block', reason: line })],
  ])('the ask nudge and the reminder at one stop are one line, the reason first: %s', async (engine, printed) => {
    const { out } = await stop(chunks(STOP_INPUT()), { engine, ask: vi.fn<StopDeps['ask']>(async () => ({ nudge: true, cards: CARDS })) })
    expect(out).toHaveLength(1)
    expect(out[0]).not.toContain('\n')
    expect(JSON.parse(out[0]) as unknown).toEqual(printed(`${REASON} ${REMINDER}`))
  })

  it.each<['claude' | 'codex', Record<string, unknown>]>([
    ['claude', { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: REASON } }],
    ['codex', { decision: 'block', reason: REASON }],
  ])('{ nudge: true } alone prints the ask line as before: %s', async (engine, printed) => {
    const asked = await stop(chunks(STOP_INPUT()), { engine, ask: vi.fn<StopDeps['ask']>(async () => ({ nudge: true })) })
    expect(asked.out.map((line) => JSON.parse(line) as unknown)).toEqual([printed])
    const told = await stop(chunks(STOP_INPUT({ last_assistant_message: 'Done.' })), { engine, ask: vi.fn<StopDeps['ask']>(async () => ({ nudge: true })) })
    expect(told.out).toEqual([])
  })

  it.each<[string, Answer]>([
    ['beside a yes', { nudge: true, reason: 'r' }],
    ['beside cards', { nudge: false, cards: CARDS, list: [] }],
    ['beside a yes and cards', { nudge: true, cards: CARDS, version: 2 }],
  ])('an answer with a key it does not know prints nothing: %s', async (_name, answer) => {
    const { code, out } = await stop(chunks(STOP_INPUT()), { ask: vi.fn<StopDeps['ask']>(async () => answer) })
    expect({ code, out }).toEqual({ code: 0, out: [] })
  })

  it.each<[string, unknown]>([
    ['eleven cards', Array.from({ length: 11 }, (_, i) => ({ id: `0000000${i.toString(16)}`, head: 'Tests pass' }))],
    ['a bad id', [{ id: '0A1B2C3D', head: 'Tests pass' }]],
    ['a head over 80', [{ id: '0a1b2c3d', head: 'x'.repeat(REMIND_HEAD_MAX + 1) }]],
  ])('eleven cards, a bad id or a head over 80 prints nothing: %s', async (_name, cards) => {
    const { code, out } = await stop(chunks(STOP_INPUT()), { ask: vi.fn<StopDeps['ask']>(async () => ({ nudge: true, cards })) })
    expect({ code, out }).toEqual({ code: 0, out: [] })
  })

  it.each<[string, (dataDir: string) => { stdin?: AsyncIterable<string>; deps?: Partial<StopDeps> }]>([
    ['a cwd that is the data folder', (dataDir) => ({ stdin: chunks(STOP_INPUT({ cwd: dataDir })) })],
    ['a cwd in the voice router\'s folder', (dataDir) => ({ stdin: chunks(STOP_INPUT({ cwd: join(dataDir, 'voice-route-scratch') })) })],
    ['no cwd', () => ({ stdin: chunks(STOP_INPUT({ cwd: undefined })) })],
    ['no session id', () => ({ stdin: chunks(STOP_INPUT({ session_id: undefined })) })],
    ['a session id with /', () => ({ stdin: chunks(STOP_INPUT({ session_id: '../s' })) })],
    ['a headless run', () => ({ deps: { headless: () => true } })],
    ['the skill not on', () => ({ deps: { acts: () => false } })],
    ['acts throwing', () => ({ deps: { acts: () => { throw new Error('unreadable') } } })],
    ['input that is not JSON', () => ({ stdin: chunks('{"session_id":') })],
    ['input that is a JSON array', () => ({ stdin: chunks(`[${STOP_INPUT()}]`) })],
    ['input over 256 KiB', () => ({ stdin: chunks(STOP_INPUT({ pad: 'x'.repeat(256 * 1024) })) })],
  ])('tells the devices nothing, prints nothing and returns 0: %s', async (_name, arrange) => {
    const dataDir = folder()
    const { stdin, deps } = arrange(dataDir)
    const { code, out, ask } = await stop(stdin ?? chunks(STOP_INPUT()), { dataDir, ...deps })
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(ask).not.toHaveBeenCalled()
  })

  it('the order of checks: no headless look before the session id and cwd pass, and no acts for a headless run', async () => {
    const dataDir = folder()
    for (const input of [STOP_INPUT({ session_id: 'a/b' }), STOP_INPUT({ cwd: dataDir })]) {
      const headless = vi.fn(() => false)
      const acts = vi.fn(() => true)
      await stop(chunks(input), { dataDir, headless, acts })
      expect(headless).not.toHaveBeenCalled()
      expect(acts).not.toHaveBeenCalled()
    }
    const acts = vi.fn(() => true)
    await stop(chunks(STOP_INPUT()), { headless: () => true, acts })
    expect(acts).not.toHaveBeenCalled()
  })

  it.each<[string, Answer]>([
    ['{ nudge: false }', { nudge: false }],
    ['{}', {}],
    ['{ nudge: \'yes\' }', { nudge: 'yes' }],
    ['a yes with more in it', { nudge: true, reason: 'r' }],
    ['429', 429],
    ['null', null],
  ])('prints nothing for the answer %s', async (_name, answer) => {
    const { code, out, ask } = await stop(chunks(STOP_INPUT()), { ask: vi.fn<StopDeps['ask']>(async () => answer) })
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(ask).toHaveBeenCalledOnce()
  })

  it('an ask that never answers: done within NUDGE_ANSWER_MS, nothing printed', async () => {
    vi.useFakeTimers()
    // As askDevices: its bound aborts a request with no answer, and an aborted request is null.
    const ask = vi.fn<StopDeps['ask']>(() => new Promise((resolve) => {
      const abort = new AbortController()
      abort.signal.addEventListener('abort', () => resolve(null))
      setTimeout(() => abort.abort(), NUDGE_ANSWER_MS)
    }))
    let settled = false
    const run = stop(chunks(STOP_INPUT()), { ask }).finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(NUDGE_ANSWER_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    const { code, out } = await run
    expect({ code, out }).toEqual({ code: 0, out: [] })
  })

  it('out throwing still returns 0', async () => {
    const { code } = await stop(chunks(STOP_INPUT()), { out: () => { throw new Error('EPIPE') } })
    expect(code).toBe(0)
  })
})

describe('a quota stop (#5343)', () => {
  const FAILURE_INPUT = (fields: Record<string, unknown> = {}) => JSON.stringify({
    session_id: SESSION, transcript_path: '/home/person/.claude/projects/p/s.jsonl', cwd: '/repo', hook_event_name: 'StopFailure',
    error: 'rate_limit', last_assistant_message: WEEKLY, ...fields,
  })

  it('StopFailure with quota text reports its kind and reset alone, sends no nudge and prints nothing', async () => {
    const { code, out, ask, report } = await stop(chunks(FAILURE_INPUT()))
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(report.mock.calls).toStrictEqual([[{ type: 'quota', engine: 'claude', sessionId: SESSION, kind: 'weekly', resets: 1797522600000 }]])
    expect(ask).not.toHaveBeenCalled()
    // The message's own words never leave: `resets` alone is the report's key.
    for (const words of ['weekly limit', 'resets Dec', 'Dec 17', 'UTC', 'rate_limit']) expect(JSON.stringify(report.mock.calls)).not.toContain(words)
  })

  it.each<[string, Record<string, unknown>]>([
    ['API Error: Rate limit reached', { last_assistant_message: 'API Error: Rate limit reached' }],
    ['Usage limit reached · wrapping up', { last_assistant_message: 'Usage limit reached · wrapping up' }],
    ['a missing last_assistant_message', { last_assistant_message: undefined }],
    ['a last_assistant_message that is not a string', { last_assistant_message: [WEEKLY] }],
  ])('StopFailure with no quota text reports nothing: %s', async (_name, fields) => {
    const { code, out, ask, report } = await stop(chunks(FAILURE_INPUT(fields)))
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(report).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
  })

  it('a Stop whose whole answer is a quota stop reports it, then its nudge as before', async () => {
    const { code, out, ask, report } = await stop(chunks(STOP_INPUT({ last_assistant_message: WEEKLY })))
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(report.mock.calls).toStrictEqual([[{ type: 'quota', engine: 'claude', sessionId: SESSION, kind: 'weekly', resets: 1797522600000 }]])
    expect(ask.mock.calls).toStrictEqual([[{ type: 'nudge', engine: 'claude', sessionId: SESSION, ask: false, again: false }]])
    // The devices hold the turn's end for the nudge, so the row is there before it.
    expect(report.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0])
  })

  it('a Stop answer that quotes the sentence mid-text reports nothing', async () => {
    const answer = `The recognizer now reads "${WEEKLY}" as a weekly stop. Want me to open the PR?`
    const { ask, report } = await stop(chunks(STOP_INPUT({ last_assistant_message: answer })))
    expect(report).not.toHaveBeenCalled()
    expect(ask.mock.calls).toStrictEqual([[{ type: 'nudge', engine: 'claude', sessionId: SESSION, ask: true, again: false }]])
  })

  it.each<[string, (dataDir: string) => { input?: Record<string, unknown>; deps?: Partial<StopDeps> }]>([
    ['a headless run', () => ({ deps: { headless: () => true } })],
    ['a data-folder session', (dataDir) => ({ input: { cwd: join(dataDir, 'voice-route-scratch') } })],
    ['a plugin that is off', () => ({ deps: { acts: () => false } })],
    ['a bad session id', () => ({ input: { session_id: '../s' } })],
  ])('a StopFailure of %s reports nothing', async (_name, arrange) => {
    const dataDir = folder()
    const { input, deps } = arrange(dataDir)
    const { code, out, ask, report } = await stop(chunks(FAILURE_INPUT(input)), { dataDir, ...deps })
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(report).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
  })

  // Codex's quota stop reaches the dial by its failed-turn card (the devices' toCable).
  it("Codex's Stop never reports a quota", async () => {
    const codexQuota = QUOTA_CASES.find((c) => c.engine === 'codex' && c.stop)!.text
    const { ask, report } = await stop(chunks(STOP_INPUT({ last_assistant_message: codexQuota })), { engine: 'codex' })
    expect(report).not.toHaveBeenCalled()
    expect(ask).toHaveBeenCalledOnce()
  })

  it.each<[string, NonNullable<StopDeps['report']>]>([
    ['rejecting', async () => { throw new Error('EPIPE') }],
    ['throwing', () => { throw new Error('EPIPE') }],
  ])('a report %s still sends the nudge and returns 0', async (_name, report) => {
    const { code, out, ask } = await stop(chunks(STOP_INPUT({ last_assistant_message: WEEKLY })), { report })
    expect({ code, out }).toEqual({ code: 0, out: [] })
    expect(ask).toHaveBeenCalledOnce()
  })
})

describe('codexHeadless', () => {
  const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__')
  const EXEC_HEAD = readFileSync(join(FIXTURES, 'codex-rollout-head-exec.jsonl'), 'utf8')
  /** The bound Codex's first record is read within (engines/codex/sessionStore.ts). */
  const HEAD_BYTES = 128 * 1024

  /** The session's Codex home, a throwaway folder each case. */
  let home: string
  beforeEach(() => { home = folder() })

  /** [name] from the fixtures, copied into the Codex home; its path. */
  function copied(name: string): string {
    const path = join(home, name)
    copyFileSync(join(FIXTURES, name), path)
    return path
  }

  /** [text] in a rollout in the Codex home; its path. */
  function rollout(text: string): string {
    const path = join(home, 'rollout.jsonl')
    writeFileSync(path, text)
    return path
  }

  const headless = (path: unknown): boolean => codexHeadless(path, home)

  /** exec's head with its `source` padded by spaces, so the line before its newline is [bytes] long. */
  function padded(bytes: number): string {
    const line = EXEC_HEAD.trimEnd()
    const pad = ' '.repeat(bytes - Buffer.byteLength(line))
    return `${line.replace('"source":"exec"', `"source":${pad}"exec"`)}\n`
  }

  it('the fixtures are Codex\'s session_meta lines of about 22 KB, one line each, their folders cut to /home/person/project', () => {
    for (const name of ['codex-rollout-head-tui.jsonl', 'codex-rollout-head-exec.jsonl']) {
      const text = readFileSync(join(FIXTURES, name), 'utf8')
      expect(text.indexOf('\n'), name).toBe(text.length - 1)
      expect(Buffer.byteLength(text), name).toBeGreaterThan(20_000)
      const { type, payload } = JSON.parse(text) as { type: string; payload: { cwd: string; runtime_workspace_roots: string[] } }
      expect({ type, cwd: payload.cwd, roots: payload.runtime_workspace_roots }, name)
        .toStrictEqual({ type: 'session_meta', cwd: '/home/person/project', roots: ['/home/person/project'] })
    }
  })

  it('the TUI\'s head is not exec', () => {
    expect(headless(copied('codex-rollout-head-tui.jsonl'))).toBe(false)
  })

  it('exec\'s head is exec', () => {
    expect(headless(copied('codex-rollout-head-exec.jsonl'))).toBe(true)
  })

  // Codex run as another agent's MCP tool: nobody is there to ring.
  it('an mcp head is headless', () => {
    expect(headless(rollout(EXEC_HEAD.replace('"source":"exec"', '"source":"mcp"')))).toBe(true)
  })

  it('exec\'s head with more rollout lines after it is exec', () => {
    const more = '{"type":"event_msg","payload":{"type":"task_started"}}\n'.repeat(4_000)
    expect(headless(rollout(`${EXEC_HEAD}${more}`))).toBe(true)
  })

  it('exec\'s head whose newline is the last byte read is exec; one byte longer is not', () => {
    expect(headless(rollout(padded(HEAD_BYTES - 1)))).toBe(true)
    expect(headless(rollout(padded(HEAD_BYTES)))).toBe(false)
  })

  // The path is the hook's input: a file elsewhere is not the session's rollout.
  it('exec\'s head outside the Codex home is not headless', () => {
    const outside = join(folder(), 'rollout.jsonl')
    copyFileSync(join(FIXTURES, 'codex-rollout-head-exec.jsonl'), outside)
    expect(headless(outside)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('a link in the Codex home to exec\'s head is not headless', () => {
    const path = join(home, 'link.jsonl')
    symlinkSync(copied('codex-rollout-head-exec.jsonl'), path)
    expect(headless(path)).toBe(false)
  })

  it.each<[string, () => string]>([
    ['a missing file', () => join(home, 'gone.jsonl')],
    ['a folder', () => { mkdirSync(join(home, 'sessions')); return join(home, 'sessions') }],
    ['an empty file', () => rollout('')],
    ['a first line that is not JSON', () => rollout(`not json\n${EXEC_HEAD}`)],
    ['a first line with no newline', () => rollout(EXEC_HEAD.trimEnd())],
    ['another type with source exec', () => rollout('{"type":"event_msg","payload":{"source":"exec"}}\n')],
    ['a session_meta with no payload', () => rollout('{"type":"session_meta"}\n')],
  ])('is false for %s', (_name, pathOf) => {
    expect(headless(pathOf())).toBe(false)
  })

  it.each([undefined, '', 42, null, ['/rollout.jsonl']])('is false for the path %j', (path) => {
    expect(headless(path)).toBe(false)
  })

  // Opening a FIFO for reading waits for a writer, so a return at all shows it was never opened.
  it.skipIf(process.platform === 'win32')('is false for a FIFO at the path, at once', () => {
    const path = join(home, 'rollout.jsonl')
    execFileSync('mkfifo', [path])
    expect(headless(path)).toBe(false)
  })
})
