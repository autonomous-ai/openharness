import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tellDevices } from '../devices/listenerClient.js'
import type { LiveEvent } from '../engines/kit/events.js'
import { ChiefReporter } from './chiefReporter.js'
import { chiefSignalHandler, type ChiefSignal } from './chiefSignal.js'

vi.mock('../devices/listenerClient.js', () => ({ tellDevices: vi.fn() }))

const a = { agentId: 'worker-1', sessionId: 'conversation-1', engine: 'claude', name: 'private name', transcriptPath: '/private/file' }
const b = { ...a, agentId: 'worker-2', sessionId: 'conversation-2', engine: 'codex' }
const request = (userMessage: string): LiveEvent => ({ type: 'turn_started', payload: { userMessage } })
const user = (content: string): LiveEvent => ({ type: 'user_message', payload: { content } })
const text = (content: string): LiveEvent => ({ type: 'text_delta', payload: { content, commentary: true } })
const start = (id: string, command = 'npm test -- wake'): LiveEvent =>
  ({ type: 'tool_start', payload: { tool: 'Bash', id, input: { command } } })
const end = (id: string, outputTail?: string, isError = false): LiveEvent => ({
  type: 'tool_end', payload: { tool: 'Bash', id, isError, summary: 'private summary', output: 'private output', outputTail },
})
const done: LiveEvent = { type: 'turn_ended', payload: {} }
const tick = (ms = 20) => vi.advanceTimersByTimeAsync(ms)
const send = vi.mocked(tellDevices)

function holdReceipt() {
  let answer!: (ok: boolean) => void
  send.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  return () => answer(false)
}

function setup() {
  const received: ChiefSignal[] = []
  const handler = chiefSignalHandler(events => received.push(...events))
  send.mockImplementation(async (_dir, body) => handler.handle(body, new AbortController().signal) === undefined)
  const reporter = new ChiefReporter('synthetic')
  const live = (events: LiveEvent[], session = a) => reporter.lifecycle({ kind: 'events', session, replay: false, events })
  return { reporter, live, received }
}

describe('Chief observations from one computer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.resetAllMocks() })

  it('carries comparison fingerprints only for complete test reports, without their metadata or test names',async()=>{
    const { live, received }=setup()
    const print = (settings:string, failed:string, board='prototype-board') => [
      'Build: '+'a'.repeat(40),'Hardware: '+board,'Settings: '+settings.repeat(64),
      'tests/test_wake.py::power_private '+(failed==='power'?'FAILED':'PASSED'),
      'tests/test_wake.py::speaker_private '+(failed==='speaker'?'FAILED':'PASSED'),
      failed?'1 failed, 1 passed in 0.12s':'2 passed in 0.13s',
    ].join('\n')
    const first = print('b','power')
    const reports=[first,first,print('b','speaker'),print('c',''),print('b','power','different-board'),
      first.replace('Build:', 'Missing:'),first.replace('1 passed','2 passed'),first.replace('speaker_private','power_private'),
      first+'\nHardware: duplicate',first.replace('Settings:','Unknown:'),first.replace('Hardware:','Unknown:')]
    for (const [i,s] of reports.entries()) {live([start('report'+i),end('report'+i,s)]);await tick()}
    const out = received.filter(r=>r.kind==='result')
    expect(out).toHaveLength(reports.length)
    const keys=out.map(r=>r.check!)
    expect(keys[0]).toMatch(/^tests:[a-f0-9]{32}:[a-f0-9]{32}:[a-f0-9]{24}:[a-f0-9]{24}$/)
    expect(keys[0]).toBe(keys[1])
    expect(new Set(keys.slice(1,5)).size).toBe(4)
    expect(keys.slice(5)).toEqual(Array(reports.length-5).fill(keys[0].split(':').slice(0,2).join(':')))
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/_private|prototype-board|different-board|a{40}|b{64}|c{64}|test_wake/)
  })

  it('recognizes verbose reports through the bounded shell output and tail used by Claude and Codex', async()=>{
    const {live,received}=setup()
    const report = [
      'Build: '+'a'.repeat(40),'Hardware: sample-board','Settings: '+'b'.repeat(64),
      ...Array.from({length:20},(_,i)=>('test_wake.py::test_tap['+i+'] '+(i<2?'FAILED':'PASSED')).padEnd(72)+' [  5%]'),
      '2 failed, 18 passed in 0.12s',
    ].join('\n')
    const clipped=(n:number,padding:string,missing=false):LiveEvent=>{
      const body=padding+'\n'+report
      const head=body.length>2000? body.slice(0,2000)+'\n…[truncated]' : body
      const tail=missing?body.slice(-600).replace('test_tap','different'):body.slice(-600)
      return {type:'tool_end',payload:{tool:'Bash',id:'run'+n,output:head,outputTail:tail,isError:true,summary:''}}
    }
    const cases=[clipped(0,''),clipped(1,'a'.repeat(460)),clipped(2,'a'.repeat(1400)),clipped(3,'a'.repeat(460),true)]
    for(const [i,reply] of cases.entries()){live([start('run'+i),reply]);await tick()}
    const runs=received.filter(e=>e.kind==='result').map(e=>e.check!)
    expect(runs.map(k=>k.length)).toEqual([121,121,38,38])
    expect(runs[0]).toEqual(runs[1])
  })

  it('keeps a plain check identity for oversized counts and unjoinable fragments', async () => {
    const { live, received } = setup()
    const clip = '\n…[truncated]'
    for (const [n, summary] of ['129 passed', '0 passed', '2 passed', '2 failed'].entries()) {
      const id = 'fragment' + n
      const result = end(id, 'Build: ' + 'a'.repeat(40) + '\n' + summary)
      if (result.type !== 'tool_end') throw Error('no result')
      result.payload.output = n > 1 ? 'x' + clip : result.payload.outputTail!
      if (n === 3) result.payload.outputTail = 'x\nsuite.py::test_color FAILED\n2 failed'
      live([start(id), result])
      await tick()
    }
    const rows = received.filter(e => e.kind === 'result')
    expect(rows).toHaveLength(4)
    expect(rows[0].check).toMatch(/^tests:[0-9a-f]{32}$/)
    expect(new Set(rows.map(e => e.check)).size).toBe(1)
  })

  it('reports the same test failing twice and passing, once for each invocation, before turn end', async () => {
    const { live, received } = setup()
    const failure = 'private output\nTests: 2 failed, 18 passed'
    const first = [start('call-private-a'), end('call-private-a', failure, true)]
    live([request('Check the microphone'), user('Check the microphone'), ...first])
    live([...first, end('call-private-a', failure, true), start('call-private-b'), start('call-private-c')])
    live([end('call-private-b', failure, true)])
    await tick()
    const results = () => received.filter(e => e.kind === 'result')
    expect(results()).toMatchObject([{ passed: 18, failed: 2, error: true }, { passed: 18, failed: 2, error: true }])
    live([end('call-private-c', 'Tests  20 passed (20)')])
    await tick()
    expect(received.map(e => e.kind)).toEqual(['request', 'attempt', 'result', 'attempt', 'attempt', 'result', 'result'])
    expect(results()[2]).toMatchObject({ passed: 20, failed: 0 })
    expect(results()[0].check).toBeTruthy()
    expect(new Set(received.slice(1).map(e => e.check)).size).toBe(1)
    expect(new Set(received.map(e => e.id)).size).toBe(received.length)
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/private|npm|-- wake|Bash/)
  })

  it('keeps parallel calls separate and only counts recognized test output, leaving an unknown result unknown', async () => {
    const { live, received } = setup()
    live([start('shared', 'cd cli && npx vitest run a.spec.ts'), start('shared', 'pytest')])
    live([start('shared', 'uv run pytest other.py'), end('shared', '1 failed in 2.1s')], b)
    live([end('shared', 'Tests  3 passed'), start('log', 'cat test.log'), end('log', 'Tests  90 passed')])
    live([start('unknown'), end('unknown'), end('orphan', 'Tests  200 passed')])
    live([start('huge'), end('huge', 'Tests: 99999999999999999999999999 failed', true)])
    live([{ type: 'tool_start', payload: { id: 'read', tool: 'Read', input: null } }, end('read', 'Tests 10 passed')])
    await tick()
    const results = received.filter(e => e.kind === 'result')
    expect(results.slice(0, 2)).toMatchObject([
      { agent: b.agentId, session: b.sessionId, engine: b.engine, passed: 0, failed: 1 },
      { agent: a.agentId, session: a.sessionId, engine: a.engine, passed: 3, failed: 0 },
    ])
    expect(results[0].check).not.toBe(results[1].check)
    expect(results[0].id).not.toBe(results[1].id)
    for (const event of results.slice(2)) {
      expect(event.passed).toBeUndefined()
      expect(event.failed).toBeUndefined()
    }
    expect(results).toContainEqual(expect.objectContaining({ check: expect.any(String), error: true, gap: true }))
    expect(results).toContainEqual(expect.objectContaining({ check: expect.any(String), text: '' }))
    expect(JSON.stringify(received)).not.toMatch(/vitest run|other.py|cat test|private|999999|Read/)
  })

  it('keeps two ordinary updates separate, groups deltas for at most 750 ms and flushes the last words before the end', async () => {
    const { live, received } = setup()
    const at = Date.now()
    live([text('I need the ')])
    live([text('Demo at 3.')], b)
    await tick(710)
    expect(send).not.toHaveBeenCalled()
    live([text('prototype at 2.')])
    await tick(40)
    await tick() // The socket send runs outside the lifecycle callback.
    expect(received).toMatchObject([
      { agent: a.agentId, text: 'I need the prototype at 2.', kind: 'progress' },
      { agent: b.agentId, text: 'Demo at 3.', kind: 'progress' },
    ])
    expect(received.every(e => e.at >= at && e.at <= at + 750)).toBe(true)
    live([text('Finished.'), done])
    await tick()
    expect(received.slice(2)).toMatchObject([{ kind: 'progress', text: 'Finished.' }, { kind: 'end', text: '' }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('can signal a real token limit without forwarding token fields or a partial credential', async () => {
    const { live, received } = setup()
    live([text('I hit my token '), text('limit.'), done])
    live([text('Token limit reached.'), done])
    live([text('token limit = private-value'), done])
    live([text('I hit my token limit. Token: private-value'), done])
    live([text('The docs describe the token limit.'), done])
    await tick()
    expect(received.filter(e => e.kind === 'progress').map(e => e.text))
      .toEqual(['Usage limit reached.', 'Usage limit reached.'])
    expect(JSON.stringify(send.mock.calls)).not.toContain('private-value')
  })

  it('takes a visible change of direction once, suppresses sensitive prompts and never forwards tools, routing or reasoning', async () => {
    const { live, received } = setup()
    for (const prompt of [
      'password is private123', 'token=privateword', 'OPENAI_API_KEY=private-value', 'Bearer private-value',
      'contact private@example.invalid', 'Lamp_private-id', 'look inside /Users/private/file', 'C:\\Users\\private\\file',
      '[Harness] private roster', '[m0abc123 from private · Claude · computer]\nGo', '[from private · machine]\nGo',
      '<system-reminder>private</system-reminder>', '<teammate-message>private', 'harness send team private',
      'Your browser is ready: run ' + '\x60harness browser --help\x60', 'Your person stopped your browser.',
    ]) live([request(prompt)])
    live([
      { type: 'thinking_delta', payload: { content: 'private reasoning' } },
      { type: 'thinking_title', payload: { title: 'private title' } },
      { type: 'context_compact', payload: { message: 'private context' } },
      { type: 'done', payload: { result: 'private terminal text' } },
      { type: 'tool_start', payload: { id: 'secret', tool: 'Bash', parentToolUseId: 'p', input: { command: 'npm test' } } },
      end('secret', 'Tests 42 passed'),
      { type: 'user_message', payload: { content: 'private image', images: [{ media_type: 'png', data: 'private bytes' }] }, hidden: true } as LiveEvent,
      { type: 'text_delta', payload: { content: 'private draft', visible: false } } as LiveEvent,
      { type: 'user_message', payload: { content: 'private role', role: 'system' } } as LiveEvent,
      { type: 'user_message', payload: { content: 'private routing' }, visibility: 'internal' } as LiveEvent,
      request('Do the build.'), user('Do the build.'), user('Use copper instead.'),
      text('Do not send to private@example.invalid. Bear'), text('er private-value.'), done,
    ])
    live([text('token='), text('private-word'), done])
    live([text('Lamp_private \\private\\folder and sk-' + 'abc'.repeat(10)), done])
    live([text('   '), done])
    live([request('Please check this https://example.invalid/?key=private-id'), text('Result at /Users/private/place'), done])
    await tick()
    expect(received.filter(e => e.kind === 'request').map(e => e.text)).toEqual(['Do the build.', 'Use copper instead.'])
    expect(received.some(e => e.kind === 'result')).toBe(false)
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/private|abcabc|Harness|harness|your browser|Bearer|Lamp_|teammate-message/)
  })

  it('keeps all visible paragraphs and the final line of a long request and answer',async () => {
    const { live, received } = setup()
    const body = 'Watch the display.\n\n' + 'Running the fixture. '.repeat(125) + '\nStill blocked.'
    live([request(body),text(body),done])
    await tick()
    expect(received).toMatchObject([{kind:'request',text:body},{kind:'progress',text:body},{kind:'end'}])
  })

  it('cuts long text at a character boundary, marks the gap and keeps the next update', async () => {
    const { live, received } = setup()
    live([request('x'.repeat(511) + '😀 continued'), text('z'.repeat(510) + 'ok ' + 'y'.repeat(20_000)), done])
    live([text('A new update'), done])
    await tick()
    expect(received).toMatchObject([
      { kind: 'request', text: 'x'.repeat(511) + '😀 continued' },
      { kind: 'progress', text: 'z'.repeat(510) + 'ok ' + 'y'.repeat(8192 - 513), gap: true, source:'partial' }, { kind: 'end' },
      { kind: 'progress', text: 'A new update' }, { kind: 'end' },
    ])
  })

  it('does not reveal the rest of a sensitive paragraph on a later tick, or keep an old command across turns', async () => {
    const { live, received } = setup()
    live([request('Check the battery'), start('old-call'), text('My API_KEY=')])
    await tick(1000)
    live([text('private-value')])
    await tick(1000)
    live([request('Switch direction'), end('old-call', 'Tests: 10 failed'), text('Building now.'), done])
    await tick()
    expect(received.map(e => e.kind)).toEqual(['request', 'attempt', 'request', 'progress', 'end'])
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/private-value|API_KEY|old-call/)
    expect(received.at(-2)?.text).toBe('Building now.')
  })

  it('keeps ordinary Harness updates while excluding pasted commands, tagged prompts and account details', async () => {
    const { live, received } = setup()
    for (const value of ['pytest -q', 'printenv', 'echo private', 'cat private.log', 'MY_TOKEN=abc',
      'path=/Users/private/notes', 'user: private', '<environment_context>private</environment_context>',
      '<thinking>private</thinking>', 'Working.\n$ run private', 'Here is the command:\npython3 private.py']) {
      live([user(value), text(value), done])
    }
    live([request('Fix the Harness tabs.'), text('Both Harness tabs work.'), done])
    await tick()
    expect(received.filter(e => e.text).map(e => e.text)).toEqual(['Fix the Harness tabs.', 'Both Harness tabs work.'])
  })

  it('withholds an unfinished key across grouping windows without losing a separate report', async () => {
    const { live, received } = setup()
    live([text('Waiting. ghp')])
    await tick(1000)
    live([text('_' + 'a'.repeat(40)), done, text('A separate report.'), done])
    await tick(1000)
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/ghp|aaaaaaaa/)
    expect(received.at(-2)).toMatchObject({ kind: 'progress', text: 'A separate report.' })
  })

  it('drops incomplete or unsafe bindings, and never attaches earlier text to a replacement', async () => {
    const { reporter, live, received } = setup()
    for (const extra of [{ engine: '' }, { agentId: 'bad/name' }, { sessionId: 'Lamp_hidden' },
      { agentId: 'sk-' + 'abc'.repeat(10) }, { agentId: 'ghp_' + 'a'.repeat(40) }]) {
      live([request('private')], { ...a, ...extra })
    }
    live([request('old'), text('private')])
    live([request('new')], { ...a, agentId: 'replacement' })
    reporter.lifecycle({ kind: 'events', session: a, replay: true, events: [request('replay'), done] })
    await tick(1000)
    expect(received).toMatchObject([{ agent: 'replacement', text: 'new' }])
    live([request('pending')])
    reporter.lifecycle({ kind: 'forgotten', session: { agentId: a.sessionId, sessionId: a.sessionId } })
    reporter.lifecycle({ kind: 'asked', sessionId: a.sessionId, requestId: 'q' })
    await tick()
    expect(received).toHaveLength(1)
    reporter.lifecycle({ kind: 'purged', sessionId: a.sessionId })
    await tick()
    expect(received.at(-1)).toMatchObject({ kind: 'purge', agent: a.agentId })
  })

  it('reads a bounded, colored shell tail even when the engine supplies only output', async () => {
    const { live, received } = setup()
    live([start('color', 'FOO=value .venv/bin/pytest -q'),
      { type: 'tool_end', payload: { id: 'color', tool: 'Bash', isError: false, summary: '', output: '\x1b[1m2\x1b[0m passed in 2s' } },
      { type: 'tool_start', payload: { id: 'read', tool: 'Read', input: { command: 'pytest' } } },
      end('read', 'Tests: 100 passed'),
    ])
    await tick()
    expect(received.filter(e => e.passed !== undefined)).toMatchObject([{ passed: 2, failed: 0 }])
  })

  it('keeps questions bound to a known conversation, with distinct opaque identities for open and close', async () => {
    const { reporter, received } = setup()
    const asked = { kind: 'asked', sessionId: a.sessionId, requestId: 'private choice' } as const
    reporter.lifecycle(asked)
    reporter.lifecycle({ kind: 'beat', session: a, working: true })
    reporter.lifecycle({ kind: 'beat', session: a, working: true })
    reporter.lifecycle({ kind: 'settled', session: b })
    reporter.lifecycle({ kind: 'rejoined', working: [a.sessionId] })
    expect(vi.getTimerCount()).toBe(0)
    reporter.lifecycle(asked)
    reporter.lifecycle(asked)
    reporter.lifecycle({ ...asked, kind: 'answered' })
    reporter.lifecycle({ ...asked, sessionId: b.sessionId })
    reporter.lifecycle({ ...asked, requestId: '' })
    await tick()
    expect(received).toMatchObject([
      { kind: 'question', agent: a.agentId, text: '' }, { kind: 'answered', agent: a.agentId, text: '' },
      { kind: 'question', agent: b.agentId, text: '' },
    ])
    expect(new Set(received.map(e => e.id)).size).toBe(3)
    expect(JSON.stringify(received)).not.toMatch(/private/)
  })

  it('does not replay, send a quiet batch or keep typing from a retired binding', async () => {
    const { reporter, live, received } = setup()
    reporter.lifecycle({ kind: 'forgotten', session: a })
    reporter.lifecycle({ kind: 'events', session: a, events: [request('old'), text('old'), done], replay: true })
    live([text('pending')])
    reporter.lifecycle({ kind: 'events', session: a, events: [request('quiet'), text('quiet'), done], replay: false, quiet: true })
    live([text('stale')], b)
    reporter.lifecycle({ kind: 'rebound', from: b.sessionId, to: 'fresh' })
    reporter.lifecycle({ kind: 'asked', sessionId: b.sessionId, requestId: 'old' })
    await tick(2000)
    expect(send).not.toHaveBeenCalled()
    live([text('new'), done])
    await tick()
    expect(received).toMatchObject([{ kind: 'progress', text: 'new' }, { kind: 'end' }])
    live([text('should disappear')])
    reporter.lifecycle({ kind: 'forgotten', session: a })
    reporter.lifecycle({ kind: 'purged', sessionId: a.sessionId })
    reporter.lifecycle({ kind: 'purged', sessionId: 'unknown' })
    await tick(1000)
    expect(received.slice(2)).toMatchObject([{ kind: 'purge', agent: a.agentId, text: '' }])
  })

  it('distinguishes a cancellation, a failed end, and a subagent finishing, with no raw summary', async () => {
    const { reporter, live, received } = setup()
    live([text('Last words')])
    reporter.lifecycle({ kind: 'stopped', sessionId: a.sessionId })
    reporter.lifecycle({ kind: 'cancelled', session: a })
    live([request('Try again.'), { type: 'turn_ended', payload: { aborted: true } }])
    live([{ type: 'subagent_finished', payload: { id: 'child', status: 'failed', summary: 'private' } },
      { type: 'subagent_finished', payload: { id: 'child', status: 'failed', summary: 'private' } },
      { type: 'subagent_finished', payload: { id: '', status: 'completed' } },
      { type: 'turn_ended', payload: { error: true, aborted: true } }])
    await tick()
    expect(received).toMatchObject([
      { kind: 'progress', text: 'Last words' }, { kind: 'cancel' }, { kind: 'request' }, { kind: 'cancel' },
      { kind: 'result', error: true, text: '' }, { kind: 'end', error: true },
    ])
  })

  it('retries a listener rejection with the same event identity and no error contents', async () => {
    const { live, received } = setup()
    send.mockRejectedValueOnce(Error('private listener failure'))
    live([text('Checking the amplifier.'), done])
    await tick(260)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][1]).toEqual(send.mock.calls[0][1])
    expect(received.map(e => e.kind)).toEqual(['progress', 'end'])
    expect(JSON.stringify(received)).not.toContain('private')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('serializes batches, reuses the same observations after a lost receipt and forgets a purged retry', async () => {
    const { reporter, live, received } = setup()
    const reject = holdReceipt()
    live([request('First')])
    await tick()
    live([request('Second')], b)
    await tick(1000)
    expect(send).toHaveBeenCalledTimes(1)
    reject()
    await tick(1000)
    expect(received).toMatchObject([{ text: 'First' }, { text: 'Second' }])
    expect(received[0]).toEqual((send.mock.calls[0][1].events as ChiefSignal[])[0])
    send.mockResolvedValueOnce(false)
    live([user('Retired')])
    await tick()
    reporter.lifecycle({ kind: 'purged', sessionId: a.sessionId })
    await tick(2000)
    expect(received.slice(2)).toMatchObject([{ kind: 'purge' }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('backs off when absent, stops retrying, and reveals the gap when live work resumes', async () => {
    const { reporter, live, received } = setup()
    const sendOk = send.getMockImplementation()!
    send.mockResolvedValue(false)
    live([request('Offline')])
    await tick(2000)
    expect(send).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    live([user('No listener yet')])
    reporter.lifecycle({ kind: 'cancelled', session: a })
    await tick(100)
    expect(send).toHaveBeenCalledTimes(3)
    await tick(60_000)
    expect(send).toHaveBeenCalledTimes(3)
    send.mockImplementation(sendOk)
    live([user('Online again')])
    await tick()
    expect(received).toMatchObject([{ text: 'Online again', gap: true }])
  })

  it('forgets pending work across disconnect even when an old receipt arrives later', async () => {
    const { reporter, live, received } = setup()
    const reject = holdReceipt()
    live([request('Earlier'), text('Later')])
    await tick()
    reporter.clear()
    reject()
    await tick(5000)
    expect(send).toHaveBeenCalledTimes(1)
    expect(received).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds idle state, invocation history and the queue, and makes a dropped observation visible', async () => {
    const { reporter, live, received } = setup()
    for (let i = 0; i < 600; i++) {
      reporter.lifecycle({ kind: 'beat', session: { ...a, sessionId: 's' + i }, working: false })
    }
    reporter.lifecycle({ kind: 'asked', sessionId: 's0', requestId: 'old' })
    expect(vi.getTimerCount()).toBe(0)
    reporter.lifecycle({ kind: 'settled', session: b })
    reporter.lifecycle({ kind: 'purged', sessionId: b.sessionId })
    for (let i = 0; i < 1200; i++) live([start('call' + i)])
    live([end('call0', 'Tests: 90 passed'), end('call1199', 'Tests: 1 passed'), done])
    await vi.runAllTimersAsync()
    expect(received.length).toBeLessThanOrEqual(1024)
    expect(received[0]).toMatchObject({ kind: 'purge', session: b.sessionId })
    expect(received.some(e => e.gap)).toBe(true)
    expect(received.filter(e => e.kind === 'result')).toMatchObject([{ passed: 1 }])
    expect(received.at(-1)?.kind).toBe('end')
    expect(send.mock.calls.every(([, m]) => (m.events as ChiefSignal[]).length <= 16)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reclaims completed invocations without losing data and caps work on a single giant batch', async () => {
    const { live, received } = setup()
    for (let i = 0; i < 130; i++) live([start(String(i)), end(String(i))])
    live([start('oversize', 'x'.repeat(4097)), end('oversize', 'Tests: 50 passed'),
      { type: 'tool_start', payload: { id: 'none', tool: 'Bash', input: null } }, end('none')])
    await vi.runAllTimersAsync()
    expect(received.filter(e => e.kind === 'result')).toHaveLength(132)
    expect(received.some(e => e.gap || e.passed)).toBe(false)
    live([request('Cut off'), ...Array(2048).fill({ type: 'thinking_delta', payload: { content: 'private' } }), done])
    await tick()
    expect(received.slice(264)).toMatchObject([{ kind: 'end', gap: true }])
  })

  it('keeps the last ordinary turn when a quiet turn arrives in the same event loop', async () => {
    const { reporter, live, received } = setup()
    live([request('Visible'), done])
    live([request('Late flag'), text('Pending')])
    reporter.lifecycle({ kind: 'events', session: a, events: [done], replay: false, quiet: true })
    await tick(1000)
    expect(received).toMatchObject([{ kind: 'request', text: 'Visible' }, { kind: 'end' }])
  })

  it('bounds even a flood of purges, with a visible gap and no old content', async () => {
    const { reporter, received } = setup()
    for (let i = 0; i <= 1024; i++) {
      const sessionId = 'thread-' + i
      reporter.lifecycle({ kind: 'settled', session: { ...a, sessionId } })
      reporter.lifecycle({ kind: 'purged', sessionId })
    }
    await vi.runAllTimersAsync()
    expect(received).toHaveLength(1024)
    expect(received.at(-1)).toMatchObject({ kind: 'purge', gap: true, text: '' })
  })

  it('delivers three ordered attempts for each of 100 workers in bounded batches', async () => {
    const { live, received } = setup()
    for (let i = 0; i < 100; i++) {
      const session = { ...a, agentId: 'agent-' + i, sessionId: 'session-' + i }
      live([request('Test the demo.'), start('a'), end('a', 'Tests: 2 failed'), start('b'), end('b', 'Tests: 1 failed'),
        start('c'), end('c', 'Tests: 20 passed'), text('Done.'), done], session)
    }
    await vi.runAllTimersAsync()
    expect(received).toHaveLength(900)
    expect(new Set(received.map(e => e.id)).size).toBe(900)
    expect(received.some(e => e.gap)).toBe(false)
    for (let i = 0; i < 100; i++) {
      expect(received.filter(e => e.agent === 'agent-' + i && e.kind === 'result').map(e => e.failed)).toEqual([2, 1, 0])
    }
  })
})
