/**
 * A restart's read in the engine worker (#6038): the core's ask, checked, answered by the engine's own reader within the
 * restart's wait, and the answer checked as the core will check it before it becomes argv.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeRestartArgs } from '../claude/restartProfile.js'
import { codexRestartArgs } from '../codex/restartProfile.js'
import { RESTART_CAPABILITIES, RESTART_IN_FLIGHT, RESTART_READ, RESTART_WAIT_MS, type RestartAnswer, type RestartAsk } from './restartProtocol.js'
import { engineRestartRequests } from './restartRequests.js'

const who = { owner: true, local: true }
const fail = (error: string) => ({ version: 1, error })
const CLAUDE_SID = '7c6e2f10-6038-4000-8000-000000000001'
const CODEX_SID = '0000c0de-6038-4000-8000-000000000001'

let dir: string | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
})
/** The kit's fixture for [engine] at the session's own file name, in a folder of its own. */
function ownFile(engine: 'claude' | 'codex'): RestartAsk {
  dir = mkdtempSync(join(tmpdir(), 'restart-requests-'))
  const [source, name, sessionId] = engine === 'claude'
    ? ['../claude/__fixtures__/restart-effort-2.1.357.jsonl', `${CLAUDE_SID}.jsonl`, CLAUDE_SID]
    : ['../codex/__fixtures__/restart-turns-0.180.0.jsonl', `rollout-2026-12-23T00-00-00-${CODEX_SID}.jsonl`, CODEX_SID]
  const transcriptPath = join(dir, name)
  writeFileSync(transcriptPath, readFileSync(new URL(source, import.meta.url)))
  return { sessionId, transcriptPath, cliVersion: engine === 'claude' ? '2.1.357' : '0.180.0', launchMode: false }
}
const askFor = (engine: 'claude' | 'codex'): RestartAsk => engine === 'claude'
  ? { sessionId: CLAUDE_SID, transcriptPath: join(tmpdir(), `${CLAUDE_SID}.jsonl`), cliVersion: '2.1.357', launchMode: false }
  : { sessionId: CODEX_SID, transcriptPath: join(tmpdir(), `rollout-2026-12-23T00-00-00-${CODEX_SID}.jsonl`), cliVersion: null, launchMode: false }
const answers: Record<'claude' | 'codex', RestartAnswer> = {
  claude: { args: ['--effort', 'max', '--model', 'sonnet'], rule: 'command' },
  codex: { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="xhigh"'], rule: 'thread' },
}
function setup(engine: 'claude' | 'codex', read: (ask: RestartAsk, until: number) => Promise<RestartAnswer | null>) {
  const reader = vi.fn(read), load = vi.fn(async () => reader), recycle = vi.fn()
  return { reader, load, recycle, requests: engineRestartRequests(engine, { load, recycle }) }
}

describe('the restart read in the engine worker', () => {
  it.each(['claude', 'codex'] as const)('%s answers the read from the engine\'s reader, and its capability', async (engine) => {
    const ask = ownFile(engine)
    const requests = engineRestartRequests(engine)
    expect(await requests[RESTART_CAPABILITIES]({ version: 1 }, who)).toEqual({ version: 1, restart: 1, engine })
    const own = engine === 'claude' ? claudeRestartArgs : codexRestartArgs
    const expected = await own(ask, performance.now() + RESTART_WAIT_MS)
    expect(expected).not.toBeNull()
    expect(await requests[RESTART_READ]({ version: 1, ...ask }, who)).toEqual({ version: 1, answer: expected })
    // The link's routing id rides beside the ask.
    expect(await requests[RESTART_READ]({ version: 1, ...ask, requestId: 'core-route-1' }, who)).toEqual({ version: 1, answer: expected })
  })

  it.each(['claude', 'codex'] as const)('%s hands an older core\'s ask, with no wait, a deadline RESTART_WAIT_MS from now, on performance.now()', async (engine) => {
    vi.spyOn(performance, 'now').mockReturnValue(5_000)
    vi.spyOn(Date, 'now').mockReturnValue(9_000_000)
    const t = setup(engine, async () => answers[engine])
    const ask = askFor(engine)
    expect(await t.requests[RESTART_CAPABILITIES]({ version: 1 }, who)).toEqual({ version: 1, restart: 1, engine })
    expect(t.load).not.toHaveBeenCalled()
    expect(await t.requests[RESTART_READ]({ version: 1, ...ask }, who)).toEqual({ version: 1, answer: answers[engine] })
    expect(t.reader).toHaveBeenCalledWith(ask, 5_000 + RESTART_WAIT_MS)
  })

  it.each(['claude', 'codex'] as const)('%s reads for no longer than the core said it waits, and refuses an ask the core gave up on', async (engine) => {
    vi.spyOn(performance, 'now').mockReturnValue(5_000)
    const t = setup(engine, async () => answers[engine])
    const ask = askFor(engine)
    // The core's queue and the worker's start spent the rest of its wait: the reader stops when the core stops waiting.
    expect(await t.requests[RESTART_READ]({ version: 1, ...ask, waitMs: 700 }, who)).toEqual({ version: 1, answer: answers[engine] })
    expect(t.reader).toHaveBeenLastCalledWith(ask, 5_700)
    // Never longer than RESTART_WAIT_MS; one that is not a whole number of ms, as no core sends, is an older core's ask.
    for (const waitMs of [RESTART_WAIT_MS + 1, Number.MAX_SAFE_INTEGER, 1.5, '700', null, Number.NaN]) {
      expect(await t.requests[RESTART_READ]({ version: 1, ...ask, waitMs }, who), String(waitMs)).toEqual({ version: 1, answer: answers[engine] })
      expect(t.reader).toHaveBeenLastCalledWith(ask, 5_000 + RESTART_WAIT_MS)
    }
    // No time left: refused at once, unread.
    t.reader.mockClear()
    for (const waitMs of [0, -1]) {
      expect(await t.requests[RESTART_READ]({ version: 1, ...ask, waitMs }, who), String(waitMs)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    }
    expect(t.reader).not.toHaveBeenCalled()
  })

  it('refuses an ask from anyone but the core', async () => {
    const t = setup('claude', async () => answers.claude)
    const ask = askFor('claude')
    for (const asker of [{ owner: false, local: true }, { owner: true, local: false }, { ...who, connection: 'client' }]) {
      expect(await t.requests[RESTART_READ]({ version: 1, ...ask }, asker)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    }
    // An ask of another version, for another file, with a field more or less, or another engine's.
    for (const payload of [{ version: 2, ...ask }, { version: 1, ...ask, transcriptPath: join(tmpdir(), 'agent-a1.jsonl') },
      { version: 1, ...ask, codexHome: tmpdir() }, { version: 1, sessionId: ask.sessionId, transcriptPath: ask.transcriptPath },
      { version: 1, ...askFor('codex') }, { version: 1, ...ask, requestId: 7 }]) {
      expect(await t.requests[RESTART_READ](payload, who), JSON.stringify(payload)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    }
    expect(t.load).not.toHaveBeenCalled()
  })

  it('answers a reader\'s null as null', async () => {
    const t = setup('codex', async () => null)
    expect(await t.requests[RESTART_READ]({ version: 1, ...askFor('codex') }, who)).toEqual({ version: 1, answer: null })
  })

  it('refuses a reader\'s answer the core would refuse', async () => {
    for (const [engine, answer] of [['claude', { args: ['--permission-mode', 'auto'], rule: 'command' }],
      ['claude', { args: ['--effort', 'auto'], rule: 'auto' }], ['claude', answers.codex], ['codex', answers.claude],
      ['codex', { args: ['-c', 'model_reasoning_effort="high"'], rule: 'thread' }], ['codex', { args: [], rule: 'auto' }],
      ['claude', { args: [], rule: 'replies' }], ['claude', {}]] as const) {
      const t = setup(engine, async () => answer as RestartAnswer)
      expect(await t.requests[RESTART_READ]({ version: 1, ...askFor(engine) }, who), `${engine} ${JSON.stringify(answer)}`)
        .toEqual(fail('ENGINE_INVALID_REPLY'))
    }
    // `/effort auto` with no reply since is an answer, not a refusal.
    const auto = setup('claude', async () => ({ args: [], rule: 'auto' }))
    expect(await auto.requests[RESTART_READ]({ version: 1, ...askFor('claude') }, who)).toEqual({ version: 1, answer: { args: [], rule: 'auto' } })
  })

  it('holds RESTART_IN_FLIGHT reads at once, and recycles a worker whose read outlives its own bound', async () => {
    vi.useFakeTimers()
    const t = setup('claude', () => new Promise(() => {}))
    const read = () => t.requests[RESTART_READ]({ version: 1, ...askFor('claude') }, who)
    const pending = Array.from({ length: RESTART_IN_FLIGHT }, read)
    expect(await read()).toEqual(fail('ENGINE_BUSY'))
    await vi.advanceTimersByTimeAsync(10_000)
    for (const reply of pending) expect(await reply).toEqual(fail('ENGINE_UNAVAILABLE'))
    expect(t.recycle).toHaveBeenCalled()
  })
})
