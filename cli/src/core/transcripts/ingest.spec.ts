import { liveFor } from '../../engines/live.js'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import type { HistoryEvent, LineEvent, RefusedEvent, RewrittenEvent, Watcher } from '../../watcher/watcher.js'
import { createIngest, type IngestDeps } from './ingest.js'
import { createSessionNormalizers } from './normalizers.js'
import type { LiveFrame } from '../../engines/worker/liveProtocol.js'
import type { StreamFrame } from '../../engines/worker/otherStreamProtocol.js'
import { TRANSCRIPT_REPLACED } from '../../engines/kit/identityScan.js'
import { OPENCLAW_STATES } from '../../engines/openclaw/contract.js'
import { noOtherStreams } from '../../testing/otherStreams.js'

const CODEX_FAILED = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', error: { message: 'rate limited' } } })
const CLAUDE_PROMPT = JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' } })

function setup(engines: Record<string, string>, over: Partial<IngestDeps> = {}) {
  const sessions = new Map(Object.entries(engines).map(([sessionId, engine]) =>
    [sessionId, { agentId: `agent-${sessionId}`, sessionId, engine, transcriptPath: `/t/${sessionId}.jsonl` } as RegisteredSession]))
  const normalizers = createSessionNormalizers(noOtherStreams(), { held: () => false, closed: () => {}, forget: () => {} })
  const service = { needsTranscript: vi.fn(() => false), observeTranscript: vi.fn() }
  const deps: IngestDeps = {
    liveFor,
    has: (sessionId) => sessions.has(sessionId),
    bySession: (sessionId) => sessions.get(sessionId),
    tokenUsage: { changed: vi.fn() },
    device: () => service,
    runtimeProfiles: { ingest: vi.fn(), evidence: vi.fn() },
    normalizers,
    announceTurnAborted: vi.fn(),
    emit: vi.fn(),
    attachSession: vi.fn(async () => true),
    setIdentityHold: vi.fn(() => true),
    announceSession: vi.fn(),
    ...over,
  }
  return { deps, sessions, normalizers, service, ingest: createIngest(deps) }
}

const line = (sessionId: string, engine: string, text = '{}'): LineEvent => ({ sessionId, engine, text } as LineEvent)

describe('ingesting a transcript line', () => {
  afterEach(() => vi.restoreAllMocks())

  it('accepts worker events only for the bound engine, preserving replay and side reads without constructing a parser', () => {
    const p = setup({ s1: 'claude' }, { liveFor: () => { throw new Error('worker events are already normalized') } })
    const frame: LiveFrame = { raw: CLAUDE_PROMPT, events: [{ type: 'turn_started', payload: { userMessage: 'hello' } }],
      profile: true, observe: true, replay: true, turn: { identity: 'worker:turn', turnOpen: true, continued: false } }
    p.ingest.acceptFrame('unknown', 'claude', frame)
    p.ingest.acceptFrame('s1', 'codex', frame)
    expect(p.deps.emit).not.toHaveBeenCalled()
    p.ingest.acceptFrame('s1', 'claude', frame)
    expect(p.deps.emit).toHaveBeenCalledWith('s1', frame.events, { replay: true, turn: frame.turn })
    expect(p.deps.runtimeProfiles.ingest).toHaveBeenCalledWith(p.sessions.get('s1'), frame.raw)
    p.ingest.acceptFrame('s1', 'claude', { ...frame, replay: false, failure: 'rate limited' })
    expect(p.deps.announceTurnAborted).toHaveBeenCalledWith('s1', 'claude', 'rate limited')
    expect(vi.mocked(p.deps.announceTurnAborted).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(p.deps.emit).mock.invocationCallOrder[1])
    expect(p.deps.emit).toHaveBeenLastCalledWith('s1', frame.events, { replay: false, turn: frame.turn })
    expect(p.normalizers.hasState('s1')).toBe(false)
    vi.mocked(p.deps.runtimeProfiles.ingest).mockClear()
    p.ingest.acceptFrame('s1', 'claude', frame, true)
    expect(p.deps.runtimeProfiles.ingest).not.toHaveBeenCalled()
    expect(p.deps.tokenUsage.changed).toHaveBeenCalledWith(p.sessions.get('s1'))
    expect(p.deps.emit).toHaveBeenLastCalledWith('s1', frame.events, { replay: true, turn: frame.turn })
  })

  // The core's turn rules compare a read with the hooks' own times and hold its end (core/turns/turnHooks.ts).
  it('hands a worker frame\'s time, own end and turn on with its events', () => {
    const run = setup({ s1: 'claude' })
    const turn = { identity: 'worker:turn', turnOpen: false, continued: true, openedAt: 1_000 }
    const frame: LiveFrame = { raw: '{}', events: [{ type: 'turn_ended', payload: {} }], profile: false, observe: true,
      replay: false, at: 2_000, over: true, turn }
    run.ingest.acceptFrame('s1', 'claude', frame)
    expect(vi.mocked(run.deps.emit).mock.calls).toStrictEqual([['s1', frame.events, { replay: false, at: 2_000, over: true, turn }]])
  })

  it('takes lines only for a registered session of the engine that wrote them', () => {
    const { ingest, deps } = setup({ s1: 'claude', s2: 'codex' })
    expect(ingest.ingestLine(line('nobody', 'claude'))).toBeNull()
    expect(ingest.ingestLine(line('s1', 'codex'))).toBeNull()
    const ghost = setup({}, { has: () => true })
    expect(ghost.ingest.ingestLine(line('s9', 'claude'))).toBeNull()
    expect(deps.tokenUsage.changed).not.toHaveBeenCalled()
  })

  it('defers live interpretation, usage and profile effects while a saved binding is held', () => {
    const run = setup({ s1: 'claude' })
    run.sessions.get('s1')!.identityHold = 'header unavailable'
    expect(run.ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))).toBeNull()
    expect(run.normalizers.hasState('s1')).toBe(false)
    expect(run.deps.tokenUsage.changed).not.toHaveBeenCalled()
    expect(run.deps.runtimeProfiles.ingest).not.toHaveBeenCalled()
    expect(run.service.needsTranscript).not.toHaveBeenCalled()
  })

  it('counts tokens, shows the device its raw lines when it asks, and reads the runtime from each line', () => {
    const { ingest, deps, service, sessions } = setup({ s1: 'claude' })
    ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))
    expect(deps.tokenUsage.changed).toHaveBeenCalledWith(sessions.get('s1'))
    expect(service.observeTranscript).not.toHaveBeenCalled()
    service.needsTranscript.mockReturnValue(true)
    ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))
    expect(service.observeTranscript).toHaveBeenCalledWith('agent-s1', 's1', 'claude', CLAUDE_PROMPT)
    expect(deps.runtimeProfiles.ingest).toHaveBeenCalledWith(sessions.get('s1'), CLAUDE_PROMPT)
    const none = setup({ s1: 'claude' }, { device: () => undefined })
    expect(none.ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))).toEqual(expect.any(Array))
  })

  it('gives a line to its engine though the device or the runtime profile cannot take it in, and says so once a session by the error\'s kind', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const clean = setup({ s1: 'claude' })
    const expected = clean.ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))
    expect(expected).not.toEqual([])
    const { ingest, deps, service } = setup({ s1: 'claude', s2: 'claude' })
    service.needsTranscript.mockReturnValue(true)
    // A reader that parses the line throws an error quoting it: the person's words, never in the log.
    service.observeTranscript.mockImplementation(() => { JSON.parse('SECRET-LINE-MARKER') })
    vi.mocked(deps.runtimeProfiles.ingest).mockImplementation(() => { throw 'SECRET-PROFILE-MARKER' })
    // The line's events are the ones it has without the two readers: a turn's start, here.
    expect(ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))).toEqual(expected)
    ingest.ingestLine(line('s1', 'claude', '{}'))
    ingest.ingestLine(line('s2', 'claude', CLAUDE_PROMPT))
    expect(deps.runtimeProfiles.ingest).toHaveBeenCalledTimes(3)
    expect(error.mock.calls).toEqual([
      ['[transcripts] the device could not take in a line of s1; the line goes on to its engine: SyntaxError'],
      ['[transcripts] the runtime profile could not take in a line of s1; the line goes on to its engine: string'],
      ['[transcripts] the device could not take in a line of s2; the line goes on to its engine: SyntaxError'],
      ['[transcripts] the runtime profile could not take in a line of s2; the line goes on to its engine: string'],
    ])
  })

  it('keeps every line of a catch-up batch though a reader throws on the first', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = setup({ s1: 'claude' })
    const watcher = new EventEmitter()
    run.ingest.wireWatcher(watcher as unknown as Pick<Watcher, 'on'>)
    vi.mocked(run.deps.runtimeProfiles.ingest).mockImplementationOnce(() => { throw new Error('bad record') })
    const reply = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } })
    watcher.emit('history', { sessionId: 's1', lines: [line('s1', 'claude', CLAUDE_PROMPT), line('s1', 'claude', reply)] } as HistoryEvent)
    const clean = setup({ s1: 'claude' })
    const expected = [...clean.ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))!, ...clean.ingest.ingestLine(line('s1', 'claude', reply))!]
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['s1', expected, { replay: true }]])
  })

  it('creates a live parser once, preserving the terminal fallback', () => {
    const run = setup({ s1: 'claude', s2: 'terminal' })
    const events = run.ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))!
    expect(events.map((event) => event.type)).toContain('turn_started')
    const state = run.normalizers.liveParsers.get('s1')
    run.ingest.ingestLine(line('s1', 'claude', '{}'))
    expect(run.normalizers.liveParsers.get('s1')).toBe(state)
    run.ingest.ingestLine(line('s2', 'terminal', '{}'))
    expect(run.normalizers.liveParsers.has('s2')).toBe(true)
  })

  it('announces the reason a Codex turn failed', () => {
    const run = setup({ cx: 'codex' })
    run.ingest.ingestLine(line('cx', 'codex', CODEX_FAILED))
    run.ingest.ingestLine(line('cx', 'codex', '{}'))
    expect(vi.mocked(run.deps.announceTurnAborted).mock.calls).toEqual([['cx', 'codex', 'rate limited']])
  })

  it('reads nothing of another engine\'s line: its worker does (engines/others/streams.ts)', () => {
    const run = setup({ db: 'opencode', pi: 'pi' })
    expect(run.ingest.ingestLine(line('db', 'opencode', CLAUDE_PROMPT))).toEqual([])
    expect(run.ingest.ingestLine(line('pi', 'pi', CLAUDE_PROMPT))).toEqual([])
    expect(run.normalizers.hasState('pi')).toBe(false)
  })

  it('replaces a parser when the same session id is rebound to another engine', () => {
    const run = setup({ s1: 'claude' })
    run.ingest.ingestLine(line('s1', 'claude', CLAUDE_PROMPT))
    const previous = run.normalizers.liveParsers.get('s1')!
    run.sessions.get('s1')!.engine = 'codex'
    const prompt = JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'new engine' } })
    expect(run.ingest.ingestLine(line('s1', 'codex', prompt))?.find(event => event.type === 'turn_started')?.payload).toEqual({ userMessage: 'new engine' })
    expect(run.normalizers.liveParsers.get('s1')).not.toBe(previous)
    expect(run.normalizers.liveParsers.get('s1')!.engine).toBe('codex')
    expect(previous.turnOpen).toBe(true)
  })
})

describe('the watcher wiring', () => {
  afterEach(() => vi.restoreAllMocks())

  function wired(engines: Record<string, string>, over: Partial<IngestDeps> = {}) {
    const run = setup(engines, over)
    const watcher = new EventEmitter()
    run.ingest.wireWatcher(watcher as unknown as Pick<Watcher, 'on'>)
    return { ...run, watcher }
  }

  it('streams each live line, and contains a line that throws, said by the error\'s kind', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = wired({ s1: 'claude' })
    run.watcher.emit('line', line('s1', 'claude', CLAUDE_PROMPT))
    run.watcher.emit('line', line('nobody', 'claude', CLAUDE_PROMPT))
    expect(vi.mocked(run.deps.emit).mock.calls).toHaveLength(1)
    expect(vi.mocked(run.deps.emit).mock.calls[0][0]).toBe('s1')
    // A parser that throws on a line quotes it: the person's words, never in the log.
    vi.mocked(run.deps.tokenUsage.changed).mockImplementationOnce(() => { JSON.parse('SECRET-LINE-MARKER') })
    run.watcher.emit('line', line('s1', 'claude', CLAUDE_PROMPT))
    vi.mocked(run.deps.tokenUsage.changed).mockImplementationOnce(() => { throw 'SECRET-LINE-MARKER' })
    run.watcher.emit('line', line('s1', 'claude', CLAUDE_PROMPT))
    expect(error.mock.calls).toEqual([
      ['[cli] line handler error (session s1):', 'SyntaxError'],
      ['[cli] line handler error (session s1):', 'string'],
    ])
  })

  it('hands a live line\'s on, with the parser\'s turn after a line that ends one', () => {
    const run = wired({ s1: 'claude' })
    const record = (value: object, timestamp: string) => JSON.stringify({ ...value, timestamp })
    run.watcher.emit('line', line('s1', 'claude', record(JSON.parse(CLAUDE_PROMPT), '2026-11-17T01:00:00.000Z')))
    const parser = run.normalizers.liveParsers.get('s1')!
    const opened = parser.snapshot()
    expect(opened).toMatchObject({ turnOpen: true, openedAt: Date.parse('2026-11-17T01:00:00.000Z') })
    expect(vi.mocked(run.deps.emit).mock.calls[0][2]).toStrictEqual({ at: Date.parse('2026-11-17T01:00:00.000Z'), over: undefined, turn: undefined })
    // A paused `/goal` pass: its turn_duration is the engine's own end, with no Stop after it.
    run.watcher.emit('line', line('s1', 'claude', record({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }, '2026-11-17T01:00:00.500Z')))
    run.watcher.emit('line', line('s1', 'claude', record({ type: 'attachment', attachment: { type: 'goal_status', met: false, condition: 'finish' } }, '2026-11-17T01:00:01.000Z')))
    run.watcher.emit('line', line('s1', 'claude', record({ type: 'system', subtype: 'turn_duration', durationMs: 1 }, '2026-11-17T01:00:02.000Z')))
    const read = vi.mocked(run.deps.emit).mock.calls.at(-1)![2]
    expect(read).toEqual({ at: Date.parse('2026-11-17T01:00:02.000Z'), over: true, turn: parser.snapshot() })
    expect(read?.turn?.turnOpen).toBe(false)
  })

  it('a history batch and another engine\'s frame say neither', () => {
    const run = wired({ s1: 'claude', cc: 'commandcode' })
    run.watcher.emit('history', { sessionId: 's1', lines: [line('s1', 'claude', JSON.stringify({ ...JSON.parse(CLAUDE_PROMPT), timestamp: '2026-11-17T01:00:00.000Z' }))] } as HistoryEvent)
    run.ingest.acceptStreamFrame(run.sessions.get('cc')!, { serial: 1, events: [{ type: 'turn_ended', payload: {} }], turn: { identity: 't:1', turnOpen: false } })
    expect(vi.mocked(run.deps.emit).mock.calls.map((call) => call.slice(2))).toStrictEqual([[{ replay: true }], []])
  })

  it('emits a catch-up batch as one replay, and nothing when it holds no events', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = wired({ s1: 'claude' })
    const batch = (lines: LineEvent[]): HistoryEvent => ({ sessionId: 's1', lines } as HistoryEvent)
    run.watcher.emit('history', batch([line('s1', 'claude', CLAUDE_PROMPT), line('nobody', 'claude'), line('s1', 'claude', '{}')]))
    run.watcher.emit('history', batch([line('nobody', 'claude')]))
    expect(vi.mocked(run.deps.emit).mock.calls).toHaveLength(1)
    expect(vi.mocked(run.deps.emit).mock.calls[0][2]).toEqual({ replay: true })
    vi.mocked(run.deps.tokenUsage.changed).mockImplementationOnce(() => { JSON.parse('SECRET-LINE-MARKER') })
    run.watcher.emit('history', batch([line('s1', 'claude', CLAUDE_PROMPT)]))
    vi.mocked(run.deps.tokenUsage.changed).mockImplementationOnce(() => { throw 'SECRET-LINE-MARKER' })
    run.watcher.emit('history', batch([line('s1', 'claude', CLAUDE_PROMPT)]))
    expect(error.mock.calls).toEqual([
      ['[cli] history handler error (session s1):', 'SyntaxError'],
      ['[cli] history handler error (session s1):', 'string'],
    ])
  })

  it('attaches a transcript rewritten in place again, from its end, and only the session\'s own', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = wired({ s1: 'claude' })
    const rewritten = (sessionId: string, transcriptPath: string) => ({ sessionId, transcriptPath } as RewrittenEvent)
    run.watcher.emit('rewritten', rewritten('nobody', '/t/nobody.jsonl'))
    run.watcher.emit('rewritten', rewritten('s1', '/t/other.jsonl'))
    expect(run.deps.attachSession).not.toHaveBeenCalled()
    run.watcher.emit('rewritten', rewritten('s1', '/t/s1.jsonl'))
    expect(run.deps.attachSession).toHaveBeenCalledWith(run.sessions.get('s1'), true)
    expect(String(log.mock.calls[0][0])).toContain('transcript rewritten in place — attaching it again from its end')
    vi.mocked(run.deps.attachSession).mockRejectedValueOnce(new Error('pane gone')).mockRejectedValueOnce('tmux down')
    run.watcher.emit('rewritten', rewritten('s1', '/t/s1.jsonl'))
    run.watcher.emit('rewritten', rewritten('s1', '/t/s1.jsonl'))
    await new Promise((done) => setTimeout(done, 0))
    expect(error.mock.calls.map((call) => call[1])).toEqual(['Error', 'string'])
  })
})

describe('a transcript that is not a regular file', () => {
  afterEach(() => vi.restoreAllMocks())

  it('holds its row once, announced, in one line with no path', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = setup({ s1: 'claude', s2: 'codex' }, { setIdentityHold: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) })
    const row = run.sessions.get('s1')!
    run.ingest.holdTranscript(row); run.ingest.holdTranscript(row)
    expect(vi.mocked(run.deps.setIdentityHold).mock.calls).toEqual([['agent-s1', TRANSCRIPT_REPLACED], ['agent-s1', TRANSCRIPT_REPLACED]])
    expect(run.deps.announceSession).toHaveBeenCalledExactlyOnceWith(row)
    expect(warn.mock.calls).toEqual([['[transcript] refused · not-a-file · claude · s1']])
  })

  it('holds nothing for a session gone, taken by another agent, or while a Stop or Close owns it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const job = Promise.resolve()
    const stopping = vi.fn<NonNullable<IngestDeps['stopping']>>(() => job)
    const run = setup({ s1: 'claude' }, { stopping })
    run.ingest.holdTranscript({ agentId: 'agent-s1', sessionId: 'gone' })
    run.ingest.holdTranscript({ agentId: 'another', sessionId: 's1' })
    expect(stopping).not.toHaveBeenCalled()
    run.ingest.holdTranscript({ agentId: 'agent-s1', sessionId: 's1' })
    expect(stopping).toHaveBeenCalledExactlyOnceWith(run.sessions.get('s1'))
    expect(run.deps.setIdentityHold).not.toHaveBeenCalled()
    expect(run.deps.announceSession).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    stopping.mockReturnValue(undefined)
    run.ingest.holdTranscript({ agentId: 'agent-s1', sessionId: 's1' })
    expect(run.deps.setIdentityHold).toHaveBeenCalledExactlyOnceWith('agent-s1', TRANSCRIPT_REPLACED)
  })

  it.each(['set', 'announced', 'owned'] as const)('a hold that cannot be %s is said, and throws at no read', step => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), broken = vi.fn(() => { throw new TypeError('/t/s1.jsonl') })
    const run = setup({ s1: 'claude' }, step === 'set' ? { setIdentityHold: broken } : step === 'announced' ? { announceSession: broken } : { stopping: broken })
    run.ingest.holdTranscript(run.sessions.get('s1')!)
    expect(broken).toHaveBeenCalledOnce()
    expect(warn.mock.calls).toEqual([...(step === 'announced' ? [['[transcript] refused · not-a-file · claude · s1']] : []),
      ['[transcript] hold failed · claude · s1', 'TypeError']])
  })

  it('a tail in this process refused holds its session\'s row, only for the transcript it is bound to', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = setup({ s1: 'claude' }), watcher = new EventEmitter()
    run.ingest.wireWatcher(watcher as unknown as Pick<Watcher, 'on'>)
    const refused = (sessionId: string, transcriptPath: string): boolean =>
      watcher.emit('refused', { sessionId, engine: 'claude', transcriptPath } satisfies RefusedEvent)
    refused('s1', '/t/other.jsonl')
    refused('gone', '/t/s1.jsonl')
    expect(run.deps.setIdentityHold).not.toHaveBeenCalled()
    refused('s1', '/t/s1.jsonl')
    expect(run.deps.setIdentityHold).toHaveBeenCalledExactlyOnceWith('agent-s1', TRANSCRIPT_REPLACED)
  })
})

describe('a frame of another engine\'s stream', () => {
  const frame = (over: Partial<StreamFrame> = {}): StreamFrame => ({ serial: 1, events: [{ type: 'text_delta', payload: { content: 'hi' } }],
    turn: { identity: 't:1', turnOpen: true }, ...over })

  it('takes a file engine\'s as its lines were: counted, its evidence read, its failure said first, its replay kept', () => {
    const run = setup({ cc: 'commandcode' })
    const cc = run.sessions.get('cc')!
    run.ingest.acceptStreamFrame(cc, frame({ failure: 'Error: 500\nTrace ID: 932a', failureSummary: 'Error: 500', evidence: [{ model: 'm' }] }))
    run.ingest.acceptStreamFrame(cc, frame({ failure: 'plain', replay: true }))
    run.ingest.acceptStreamFrame(cc, frame({ events: [] }))
    expect(run.deps.tokenUsage.changed).toHaveBeenCalledTimes(3)
    expect(run.deps.runtimeProfiles.evidence).toHaveBeenCalledWith(cc, [{ model: 'm' }])
    expect(vi.mocked(run.deps.announceTurnAborted).mock.calls).toEqual([['cc', 'commandcode', 'Error: 500\nTrace ID: 932a', 'Error: 500'], ['cc', 'commandcode', 'plain']])
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['cc', frame().events], ['cc', frame().events, { replay: true }]])
  })

  it('takes nothing for a session gone, rebound, unregistered, or held, as a line would', () => {
    const run = setup({ pi: 'pi', held: 'pi', id: 'pi' }, { has: (id) => id !== 'gone' })
    run.sessions.get('held')!.interpretationHold = 'held'
    run.sessions.get('id')!.identityHold = 'held'
    run.ingest.acceptStreamFrame({ sessionId: 'nobody', engine: 'pi' } as RegisteredSession, frame())
    run.ingest.acceptStreamFrame({ ...run.sessions.get('pi')!, engine: 'grok' }, frame())
    run.ingest.acceptStreamFrame(run.sessions.get('held')!, frame())
    run.ingest.acceptStreamFrame(run.sessions.get('id')!, frame())
    run.sessions.set('gone', { ...run.sessions.get('pi')!, sessionId: 'gone' })
    run.ingest.acceptStreamFrame(run.sessions.get('gone')!, frame())
    expect(run.deps.emit).not.toHaveBeenCalled()
  })

  it('takes a database engine\'s events as its reader gave them, and sets and clears OpenClaw\'s own holds only', () => {
    const run = setup({ oc: 'openclaw' })
    const oc = run.sessions.get('oc')!
    run.ingest.acceptStreamFrame(oc, frame({ events: [], hold: OPENCLAW_STATES.unsupported }))
    expect(run.deps.setIdentityHold).toHaveBeenLastCalledWith('agent-oc', OPENCLAW_STATES.unsupported)
    expect(run.deps.announceSession).toHaveBeenCalledOnce()
    oc.identityHold = OPENCLAW_STATES.unsupported
    run.ingest.acceptStreamFrame(oc, frame({ hold: null }))
    expect(run.deps.setIdentityHold).toHaveBeenLastCalledWith('agent-oc', undefined)
    // A hold another reason set is that reason's to clear; with no hold there is nothing to clear.
    oc.identityHold = 'another reason'
    run.ingest.acceptStreamFrame(oc, frame({ events: [], hold: null }))
    oc.identityHold = undefined
    run.ingest.acceptStreamFrame(oc, frame({ events: [], hold: null }))
    vi.mocked(run.deps.setIdentityHold).mockReturnValueOnce(false)
    run.ingest.acceptStreamFrame(oc, frame({ events: [], hold: OPENCLAW_STATES.noSessions }))
    expect(run.deps.setIdentityHold).toHaveBeenCalledTimes(3)
    expect(run.deps.announceSession).toHaveBeenCalledTimes(2)
    expect(run.deps.tokenUsage.changed).not.toHaveBeenCalled()
    expect(vi.mocked(run.deps.emit).mock.calls).toEqual([['oc', frame().events]])
  })
})
