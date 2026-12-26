import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { live as codexLive } from '../../engines/codex/live.js'
import { live as claudeLive } from '../../engines/claude/live.js'
import { createQuestionControl as claudeControl } from '../../engines/claude/questionControl.js'
import { screenFor } from '../../engines/screens.js'
import { AskQuestionController, questionRequestId } from '../../lib/questionController.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { EngineQuestionControl, QuestionControlHost, QuestionStep } from '../../engines/facets/questionControl.js'
import { engineQuestionControlRequests } from '../../engines/worker/questionControlRequests.js'
import { createQuestionControl as codex } from '../../engines/codex/questionControl.js'
import { QUESTION_CONTROL_CAPABILITIES, QUESTION_CONTROL_HOST, QUESTION_CONTROL_IN_FLIGHT, QUESTION_CONTROL_WAIT_MS } from '../../engines/worker/questionControlProtocol.js'
import { createQuestionControls } from './questionControls.js'

const denied = { version: 1, error: 'ANSWER_FAILED' }
const row = { number: '2', label: 'Coffee', checked: false }
const step: QuestionStep = { kind: 'select', row }
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
function setup(engine: 'claude' | 'codex' = 'claude', isolated = true, connected = true) {
  let session = { agentId: 'agent', sessionId: 'session', engine, active: true, boundAt: 1, tmuxPane: '%1' } as RegisteredSession
  const service = `engine-${engine}`
  let token = ''
  const native: EngineQuestionControl = { standing: vi.fn(async () => 'open' as const), apply: vi.fn(async () => true) }
  const deps = {
    handles: () => isolated, resolve: () => session, inline: vi.fn(() => native as EngineQuestionControl | undefined),
    call: vi.fn(async (_service: string, method: string, payload: Record<string, unknown>, _ms: number): Promise<Record<string, unknown>> => {
      if (payload.token) token = payload.token as string
      if (!connected) { controls.connected(service); connected = true }
      return { ...await requests[method]({ ...payload, requestId: 'core-request' }, { owner: true, local: true }), requestId: 'worker-reply' }
    }),
    key: vi.fn(async (_target: string, _key: string, allowed: () => boolean) => allowed()),
    text: vi.fn(async (_target: string, _text: string, allowed: () => boolean) => allowed()),
  }
  const controls = createQuestionControls(deps)
  const request = (action: unknown, extra: Record<string, unknown> = {}, source = service) => controls.answer(source, QUESTION_CONTROL_HOST,
    { version: 1, query: QUESTION_CONTROL_HOST, requestId: 'worker-request', token, action, ...extra })!
  const requests = engineQuestionControlRequests(engine, { load: async () => native, recycle: vi.fn(),
    query: async (query, payload) => ({ ...await controls.answer(service, query, { ...payload, query, requestId: 'worker-request' })!, requestId: 'core-reply' }) })
  if (connected) controls.connected(service)
  return { controls, deps, native, service, request, session: () => session, replace: (value: RegisteredSession) => { session = value }, port: () => controls.forSession(session)! }
}

describe('question-control authority', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it.each(['claude', 'codex'] as const)('routes an approved %s step without giving the worker terminal identity', async engine => {
    const s = setup(engine, true, false), port = s.port()
    let host!: QuestionControlHost
    s.native.apply = vi.fn(async (value, ports) => {
      host = ports
      expect(value).toEqual({ kind: 'text', row, text: 'My answer' })
      expect(value).not.toHaveProperty('session')
      expect(await host.key('2')).toBe(true)
      expect(await host.text('My answer')).toBe(true)
      expect(await host.key('Enter')).toBe(true)
      return true
    })
    expect(await port.apply({ kind: 'text', row, text: 'My answer' })).toBe(true)
    expect(await port.apply({ kind: 'text', row, text: 'My answer' })).toBe(true)
    expect(s.deps.key).toHaveBeenCalledWith('agent', 'Enter', expect.any(Function))
    expect(s.deps.call.mock.calls.filter(c => c[1] === QUESTION_CONTROL_CAPABILITIES)).toHaveLength(1)
    expect(s.deps.inline).not.toHaveBeenCalled()
    await expect(host.key('Enter')).rejects.toThrow()
    expect(await s.request({ kind: 'key', key: 'Enter' })).toEqual(denied)
  })

  it('uses the grant in explicit inline mode, refuses a missing driver, and leaves other engines alone', async () => {
    const s = setup('claude', false)
    let host!: QuestionControlHost
    s.native.apply = vi.fn(async (_step, value) => { host = value; return value.key('2') })
    expect(await s.port().apply(step)).toBe(true)
    expect(s.deps.call).not.toHaveBeenCalled()
    await expect(host.key('Enter')).rejects.toThrow()
    s.native.apply = vi.fn(async () => false)
    expect(await s.port().apply(step)).toBe(false)
    s.deps.inline.mockReturnValue(undefined)
    expect(await s.port().apply(step)).toBe(false)
    expect(s.controls.forSession({ ...s.session(), engine: 'cursor' })).toBeUndefined()
    expect(s.controls.answer(s.service, 'live', {})).toBeNull()
  })

  it('lets an inline Codex control press Shift+Right once, as a step of its own (#5520)', async () => {
    const s = setup('codex', false)
    s.deps.inline.mockReturnValue(codex(async () => {}))
    expect(await s.port().apply({ kind: 'press', key: 'S-Right' })).toBe(true)
    expect(s.deps.key.mock.calls).toEqual([['agent', 'S-Right', expect.any(Function)]])
  })

  // A press opens or leaves a queued question's view (#5520): its grant is for that one key, once, and no other step's
  // grant is for a shifted key, so a worker handed a press cannot press Enter or a digit, nor one handed a select open a view.
  it('lets a press write its own key once and nothing else, and no other step a shifted key (#5520)', async () => {
    const s = setup('codex')
    const writes = async (approved: QuestionStep, keys: string[]) => {
      const replies: unknown[] = []
      s.native.apply = vi.fn(async () => { for (const key of keys) replies.push(await s.request({ kind: 'key', key })); return true })
      s.deps.key.mockClear()
      const applied = await s.port().apply(approved)
      return { applied, replies, typed: s.deps.key.mock.calls.map(call => call[1]) }
    }
    const press: QuestionStep = { kind: 'press', key: 'S-Left' }
    const ok = { version: 1, value: true }
    expect(await writes(press, ['S-Left'])).toEqual({ applied: true, replies: [ok], typed: ['S-Left'] })
    for (const other of ['Enter', '2', 'Down', 'Tab', 'S-Right']) expect(await writes(press, [other])).toEqual({ applied: false, replies: [denied], typed: [] })
    expect(await writes(press, ['S-Left', 'S-Left'])).toEqual({ applied: false, replies: [ok, denied], typed: ['S-Left'] })
    for (const shifted of ['S-Left', 'S-Right']) expect(await writes(step, ['2', shifted])).toEqual({ applied: false, replies: [ok, denied], typed: ['2'] })
    expect(await writes(step, ['2', 'Enter'])).toEqual({ applied: true, replies: [ok, ok], typed: ['2', 'Enter'] })
  })

  it.each(['version', 'engine', 'questionControl', 'extra'])('rejects an incompatible %s capability before any write', async field => {
    const s = setup()
    s.deps.call.mockResolvedValueOnce({ version: 1, engine: 'claude', questionControl: 1, [field]: 'wrong' })
    expect(await s.port().apply(step)).toBe(false)
    expect(s.native.apply).not.toHaveBeenCalled()
    expect(s.deps.inline).not.toHaveBeenCalled()
  })

  it('rejects failed, malformed and unexpected-field completion replies', async () => {
    const s = setup(), port = s.port()
    expect(await port.apply(step)).toBe(true)
    for (const reply of [{ version: 2, ok: true }, { version: 1, ok: true, extra: true }, { version: 1, error: 'ANSWER_FAILED' }, { version: 1, ok: false }]) {
      s.deps.call.mockResolvedValueOnce(reply)
      expect(await port.apply(step)).toBe(false)
    }
    expect(await port.apply({ ...step, terminal: '%9' } as any)).toBe(false)
  })

  it('takes the word that a call is over only where it was asked and no key went in', async () => {
    const s = setup()
    s.replace({ ...s.session(), transcriptPath: '/record.jsonl' })
    const port = s.port()
    s.native.standing = vi.fn(async () => 'over' as const)
    expect(await port.apply(step, 'mine')).toBe(false)
    expect([port.failure!(), port.standing!()]).toEqual(['over', 'over'])
    expect(s.native.apply).not.toHaveBeenCalled()
    const said = (reply: Record<string, unknown>, keyed = false) => s.deps.call.mockImplementationOnce(async (_service, _method, payload) => {
      if (keyed) await s.controls.answer(s.service, QUESTION_CONTROL_HOST, { version: 1, query: QUESTION_CONTROL_HOST, requestId: 'r', token: payload.token, action: { kind: 'key', key: '2' } })
      return { version: 1, ok: true, ...reply }
    })
    said({ standing: 'over' }, true)
    expect([await port.apply(step, 'mine'), port.failure!()]).toEqual([false, 'uncertain'])
    said({ standing: 'over' })
    expect([await port.apply(step), port.failure!()]).toEqual([false, 'refused'])
    said({ standing: 'gone' })
    expect([await port.apply(step, 'mine'), port.failure!()]).toEqual([false, 'refused'])
  })

  it("says a step's record didn't tell for the whole answer", async () => {
    const s = setup()
    s.replace({ ...s.session(), transcriptPath: '/record.jsonl' })
    const port = s.port()
    s.native.standing = vi.fn(async () => 'open' as const).mockResolvedValueOnce('unknown' as never)
    expect([await port.apply(step, 'mine'), await port.apply(step, 'mine'), port.standing!()]).toEqual([true, true, 'unknown'])
  })

  it('binds before the first await and never resumes a pre-reconnect answer', async () => {
    const s = setup(), port = s.port()
    expect(await port.apply(step)).toBe(true)
    s.controls.disconnected(s.service); s.controls.connected(s.service)
    expect(await port.apply(step)).toBe(false)
    const fresh = s.port()
    expect(await fresh.apply(step)).toBe(true)
    s.session().sessionId = 'replacement'
    expect(await fresh.apply(step)).toBe(false)
  })

  it('refuses other services and extra authority, and permits only the reviewed text', async () => {
    const s = setup()
    s.native.apply = vi.fn(async () => {
      expect(await s.request({ kind: 'key', key: '2' }, {}, 'engine-codex')).toEqual(denied)
      expect(await s.request({ kind: 'key', key: '2' }, { token: 'guess' })).toEqual(denied)
      expect(await s.request({ kind: 'key', key: '2', target: '%9' })).toEqual(denied)
      expect(await s.request({ kind: 'key', key: '2' }, { extra: true })).toEqual(denied)
      s.controls.disconnected('engine-codex') // another engine cannot revoke this answer
      expect(await s.request({ kind: 'key', key: '2' })).toEqual({ version: 1, value: true })
      expect(await s.request({ kind: 'text', text: 'unreviewed answer' })).toEqual(denied)
      expect(await s.request({ kind: 'key', key: 'Enter' })).toEqual(denied)
      return true
    })
    expect(await s.port().apply(step)).toBe(false)
    expect(s.deps.text).not.toHaveBeenCalled()
  })

  it('enters the approved text once: the same text again is refused and revokes the step', async () => {
    const s = setup()
    s.native.apply = vi.fn(async () => {
      expect(await s.request({ kind: 'key', key: '2' })).toEqual({ version: 1, value: true })
      expect(await s.request({ kind: 'text', text: 'My answer' })).toEqual({ version: 1, value: true })
      expect(await s.request({ kind: 'text', text: 'My answer' })).toEqual(denied)
      expect(await s.request({ kind: 'key', key: 'Enter' })).toEqual(denied)
      return true
    })
    expect(await s.port().apply({ kind: 'text', row, text: 'My answer' })).toBe(false)
    expect(s.deps.text).toHaveBeenCalledOnce()
  })

  it('says why a step failed: refused when it typed nothing, uncertain once a write had gone out', async () => {
    const s = setup(), port = s.port()
    expect(await port.apply(step)).toBe(true)
    expect(port.failure!()).toBeUndefined()
    s.native.apply = vi.fn(async () => false)
    expect(await port.apply(step)).toBe(false)
    expect(port.failure!()).toBe('refused')
    s.native.apply = vi.fn(async () => {
      expect(await s.request({ kind: 'key', key: '2' })).toEqual({ version: 1, value: true })
      throw new Error('worker killed after the key')
    })
    expect(await port.apply(step)).toBe(false)
    expect(port.failure!()).toBe('uncertain')
    // A write the terminal refused was still handed to it.
    s.deps.key.mockResolvedValueOnce(false)
    s.native.apply = vi.fn(async () => { await s.request({ kind: 'key', key: '2' }); return true })
    expect(await port.apply(step)).toBe(false)
    expect(port.failure!()).toBe('uncertain')
    // A step refused by the broker before it was admitted typed nothing.
    expect(await port.apply({ kind: 'select', row: { ...row, number: 'C-c' } } as never)).toBe(false)
    expect(port.failure!()).toBe('refused')
  })

  it('refuses a step past its engine\'s capacity as typing nothing', async () => {
    const s = setup(), gate = deferred<boolean>()
    s.native.apply = vi.fn(() => gate.promise)
    const ports = Array.from({ length: QUESTION_CONTROL_IN_FLIGHT }, () => s.port())
    const held = ports.map(port => port.apply(step))
    await vi.waitFor(() => expect(s.native.apply).toHaveBeenCalledTimes(QUESTION_CONTROL_IN_FLIGHT))
    const extra = s.port()
    expect(await extra.apply(step)).toBe(false)
    expect(extra.failure!()).toBe('refused')
    gate.resolve(true)
    expect(await Promise.all(held)).toEqual(Array(QUESTION_CONTROL_IN_FLIGHT).fill(true))
  })

  it('limits a granted step and revokes it after excess keys', async () => {
    const s = setup()
    s.native.apply = vi.fn(async () => {
      for (let i = 0; i < 128; i++) expect(await s.request({ kind: 'key', key: 'Down' })).toHaveProperty('value', true)
      expect(await s.request({ kind: 'key', key: 'Enter' })).toEqual(denied)
      return true
    })
    expect(await s.port().apply(step)).toBe(false)
  })

  it('refuses the first effect if the registered conversation changed after admission', async () => {
    const s = setup()
    s.native.apply = vi.fn(async () => {
      s.session().sessionId = 'replacement'
      expect(await s.request({ kind: 'key', key: '2' })).toEqual(denied)
      return true
    })
    expect(await s.port().apply(step)).toBe(false)
    expect(s.deps.key).not.toHaveBeenCalled()
  })

  it.each(['failed', 'throw', 'malformed'] as const)('revokes all later keys after a %s terminal write', async failure => {
    const s = setup()
    if (failure === 'failed') s.deps.key.mockResolvedValueOnce(false)
    else if (failure === 'throw') s.deps.key.mockRejectedValueOnce(new Error('gone'))
    else s.deps.key.mockResolvedValueOnce('yes' as any)
    s.native.apply = vi.fn(async () => {
      expect(await s.request({ kind: 'key', key: '2' })).toEqual(failure === 'failed' ? { version: 1, value: false } : denied)
      expect(await s.request({ kind: 'key', key: 'Enter' })).toEqual(denied)
      return true
    })
    expect(await s.port().apply(step)).toBe(false)
    expect(s.deps.key).toHaveBeenCalledOnce()
  })

  it.each(['disconnect', 'rebind', 'overlap', 'completed', 'timeout'] as const)('revokes queued effects on %s', async reason => {
    const s = setup(), gate = deferred<void>(), entered = deferred<void>(), effects: string[] = []
    let permitted!: () => boolean
    s.deps.key.mockImplementation(async (_target, key, allowed) => {
      permitted = allowed; entered.resolve(); await gate.promise
      if (allowed()) effects.push(key)
      return allowed()
    })
    s.deps.call.mockImplementation(async (_service, method, payload) => {
      if (method === QUESTION_CONTROL_CAPABILITIES) return { version: 1, questionControl: 1, engine: 'claude' }
      const effect = s.controls.answer(s.service, QUESTION_CONTROL_HOST, { version: 1, token: payload.token, action: { kind: 'key', key: 'Enter' } })!
      if (reason === 'completed') { void effect; return { version: 1, ok: true } }
      if (reason === 'overlap') expect(await s.controls.answer(s.service, QUESTION_CONTROL_HOST, { version: 1, token: payload.token, action: { kind: 'key', key: '2' } })).toEqual(denied)
      await effect
      return { version: 1, ok: true }
    })
    const outcome = s.port().apply(step)
    await entered.promise
    if (reason === 'disconnect') s.controls.disconnected(s.service)
    if (reason === 'rebind') s.session().boundAt = 2
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(QUESTION_CONTROL_WAIT_MS + 1)
    if (reason === 'completed') await outcome
    expect(permitted()).toBe(false)
    gate.resolve()
    expect(await outcome).toBe(false)
    expect(effects).toEqual([])
  })
})

// Real panes, with the engine's recorded call advanced between capture and key.
describe('an answer is checked once more just before it is typed', () => {
  const at = '2026-12-24T01:00:00.000Z'
  const codexRecord = (payload: object) => JSON.stringify({ timestamp: at, type: 'response_item', payload })
  const claude = (role: string, content: unknown) => JSON.stringify({ timestamp: at, type: role, message: { role, content } })
  const cases = [
    {
      engine: 'codex', file: 'approval-asked-twice-first-0.180.0-48x40', cols: 48,
      start: JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'user_message', message: 'go' } }),
      call: (id: string) => codexRecord({ type: 'function_call', name: 'exec_command', call_id: id, arguments: '{"cmd":"touch notes.txt"}' }),
      end: codexRecord({ type: 'function_call_output', call_id: 'first', output: 'ok' }),
      live: codexLive, control: codex,
    },
    {
      engine: 'claude', file: 'permission-width-2.1.358-100x40', cols: 100,
      start: claude('user', 'go'),
      call: (id: string) => claude('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'touch made.txt' } }]),
      end: claude('user', [{ type: 'tool_result', tool_use_id: 'first', content: 'ok' }]),
      live: claudeLive, control: claudeControl,
    },
  ] as const

  for (const { engine, file, cols, start, call, end, live, control } of cases) {
    for (const isolated of [false, true]) {
      it.each([['over', ', its call over'], ['open', ''], ['missing', ', record unknown']])(`${engine}, ${isolated ? 'its worker' : 'in line'}: the call's record says %s`, async (record, counted) => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        const dir = mkdtempSync(join(tmpdir(), 'question-'))
        try {
          const transcriptPath = join(dir, 'turn.jsonl')
          const s = setup(engine, isolated)
          const session = { ...s.session(), transcriptPath }
          s.replace(session)
          Object.assign(s.native, control(async () => {}))
          const pane = readFileSync(new URL(`../../engines/${engine}/__fixtures__/${file}.txt`, import.meta.url), 'utf8')
          const read = (text: string) => screenFor(engine).inspect(text, cols).question
          const view = read(pane)
          if (view?.kind !== 'question') throw new Error('no question in capture')
          const parser = live.create(session)
          const lines = [start, call('first')]
          for (const line of lines) parser.ingest(line)
          const turn = parser.snapshot()
          expect(turn.call).toBe('first')
          if (record !== 'missing') writeFileSync(transcriptPath, lines.join('\n') + '\n')
          const controller = new AskQuestionController({
            getSession: () => session, questionControlFor: s.controls.forSession,
            capture: async () => s.deps.key.mock.calls.length ? '' : pane,
            readQuestion: (_, text) => {
              if (text && record === 'over') appendFileSync(transcriptPath, end + '\n' + call('second') + '\n')
              return read(text)
            },
            asking: () => turn.asking, openCall: () => turn.call,
            wait: async () => {}, sendKey: async () => false, sendText: async () => false,
          })
          const result = await controller.answer({ agentId: session.agentId,
            requestId: questionRequestId(session.sessionId, view, turn.asking),
            answers: { [view.question]: view.rows[0].label } })
          expect(s.deps.key).toHaveBeenCalledTimes(record === 'over' ? 0 : 1)
          expect(result).toMatchObject(record === 'over' ? { ok: false, error: 'STALE_QUESTION' } : { ok: true })
          expect(log.mock.calls.flat().join('\n')).toContain(`${record === 'over' ? 'refused · STALE_QUESTION, nothing typed' : 'submitted'}${counted} (req=`)
        } finally { log.mockRestore(); rmSync(dir, { recursive: true, force: true }) }
      })
    }
  }
})
