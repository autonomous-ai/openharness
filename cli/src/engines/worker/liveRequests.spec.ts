import { mkdirSync, rmSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveFor } from '../live.js'
import { openTranscript } from '../kit/transcriptOpen.js'
import { inChild } from '../../testing/inChild.js'
import type { ServiceRequests } from '../../core/api.js'
import { createLiveTransport } from '../../core/engines/liveTransport.js'
import type { LivePage, LivePull, LiveSession } from './liveProtocol.js'
import { LIVE_CAPABILITIES, LIVE_CLOSE, LIVE_FORGET, LIVE_PAGE_BYTES, LIVE_PART, LIVE_PREPARE, LIVE_READ, LIVE_VERSION, LIVE_WAIT_MS } from './liveProtocol.js'
import { engineLiveRequests, type LiveRequestDeps } from './liveRequests.js'
import { slimRecord } from './liveStreams.js'
import { READER_SERVICES } from './protocol.js'

// Watched, and as it is: what is refused by name is not opened.
vi.mock('../kit/transcriptOpen.js', async (original) => {
  const real = await original<typeof import('../kit/transcriptOpen.js')>()
  return { ...real, openTranscript: vi.fn(real.openTranscript) }
})
vi.mock('../../lib/runtimeProfile.js', () => { throw new Error('Engine workers must not load the monolithic runtime profile manager') })

const dirs: string[] = []
const who = { owner: true, local: true }
const prompt = (engine: string, text: string) => JSON.stringify(engine === 'claude'
  ? { type: 'user', message: { role: 'user', content: text } }
  : { type: 'event_msg', payload: { type: 'user_message', message: text } }) + '\n'
const done = (engine: string) => JSON.stringify(engine === 'claude'
  ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }
  : { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'done' } }) + '\n'
async function setup(engine: 'claude' | 'codex' = 'claude', lines = '', limits?: LiveRequestDeps['limits']) {
  const dir = await mkdtemp(join(tmpdir(), 'engine-stream-')); dirs.push(dir)
  const file = join(dir, 'transcript.jsonl'); await writeFile(file, lines)
  const session: LiveSession = { agentId: 'agent', sessionId: 'session', engine, transcriptPath: file,
    cwd: dir, model: null, cliVersion: null, codexHome: dir }
  const fresh = () => engineLiveRequests(engine, { limits })
  let worker = fresh()
  const payload = { version: LIVE_VERSION, token: 'binding', session, cursor: null as LivePage['cursor'] | null, fromStart: false, replay: false }
  const send = (type = payload.cursor ? LIVE_READ : LIVE_PREPARE, overrides: Record<string, unknown> = {}) => worker[type]({ ...payload, ...overrides }, who) as Promise<Record<string, any>>
  const page = async (overrides: Record<string, unknown> = {}): Promise<LivePage> => {
    const reply = await send(undefined, overrides)
    expect(reply.error).toBeUndefined()
    expect(reply.answer).toBeDefined()
    payload.cursor = reply.answer.cursor
    return reply.answer
  }
  return { file, session, payload, fresh, send, page, worker: () => worker, restart: () => { worker = fresh() } }
}
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

describe('engine live checkpoints', () => {
  it('emits compact profile evidence without loading the shared runtime manager', async () => {
    const raw = JSON.stringify({ type: 'assistant', version: '2.1.209', message: { role: 'assistant', model: 'claude-opus-5',
      content: [{ type: 'text', text: 'x'.repeat(2_000_000) }], stop_reason: 'end_turn' } }) + '\n'
    const t = await setup('claude', raw)
    const page = await t.page()
    const evidence = page.frames.find(frame => frame.runtime?.model === 'claude-opus-5')?.runtime
    expect(evidence).toMatchObject({ model: 'claude-opus-5', version: '2.1.209' })
    expect(JSON.stringify(evidence).length).toBeLessThan(200)
  })
  it.each(['claude', 'codex'] as const)('%s preserves thinking identities and cross-turn state across a restart', async engine => {
    const thinking = (text: string) => JSON.stringify(engine === 'claude'
      ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: text }] } }
      : { type: 'response_item', payload: { type: 'reasoning', summary: [{ text }] } }) + '\n'
    const t = await setup(engine, prompt(engine, 'old') + thinking('earlier') + done(engine))
    const continuous = t.fresh()
    const firstAsk = { ...t.payload }
    await t.page()
    await continuous[LIVE_PREPARE](firstAsk, who)
    await appendFile(t.file, prompt(engine, 'current') + thinking('before restart'))
    const secondAsk = { ...t.payload }
    await t.page()
    await continuous[LIVE_READ](secondAsk, who)
    const finalAsk = { ...t.payload }
    t.restart()
    await appendFile(t.file, thinking('after restart') + done(engine))
    const recovered = await t.page()
    const expected = await continuous[LIVE_READ](finalAsk, who) as { answer: LivePage }
    expect(recovered.frames.flatMap(frame => frame.events)).toEqual(expected.answer.frames.flatMap(frame => frame.events))
    expect(recovered.cursor.turn).toEqual(expected.answer.cursor.turn)
  })

  // A daemon started again has no cursor: it reads the open turn from its start (#6147).
  it.each(['claude', 'codex'] as const)('%s: the asking of the turn open now reads the same in a reader started again, and moves with a result', async engine => {
    const at = (row: object) => JSON.stringify({ ...row, timestamp: '2026-12-24T01:00:00.000Z' }) + '\n'
    const asked = at(JSON.parse(prompt(engine, 'go')))
    const call = (id: string) => at(engine === 'claude'
      ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }], stop_reason: 'tool_use' } }
      : { type: 'response_item', payload: { type: 'function_call', call_id: id, name: 'exec_command', arguments: '{"cmd":"npm test"}' } })
    const result = (id: string) => at(engine === 'claude'
      ? { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }
      : { type: 'response_item', payload: { type: 'function_call_output', call_id: id, output: 'ok' } })
    const t = await setup(engine, prompt(engine, 'old') + done(engine))
    await t.page()
    await appendFile(t.file, asked + call('a') + result('a') + call('b'))
    const before = (await t.page()).cursor.turn
    expect(before.asking).toEqual(expect.any(String))
    t.restart()
    t.payload.cursor = null
    const after = (await t.page()).cursor.turn
    expect(after.turnOpen).toBe(true)
    expect(after.asking).toBe(before.asking)
    await appendFile(t.file, result('b'))
    const next = (await t.page()).cursor.turn.asking
    expect(next).toEqual(expect.any(String))
    expect(next).not.toBe(before.asking)
  })

  it('remembers a Codex goal across an ordinary turn and worker restart', async () => {
    const goal = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text',
      text: '<codex_internal_context source="goal"><objective>Finish the task</objective></codex_internal_context>' }] } }) + '\n'
    const t = await setup('codex', goal + done('codex'))
    await t.page()
    await appendFile(t.file, prompt('codex', 'ordinary') + done('codex'))
    await t.page()
    t.restart()
    await appendFile(t.file, goal)
    expect((await t.page()).frames.flatMap(frame => frame.events).find(event => event.type === 'turn_started')?.payload)
      .toEqual({ userMessage: 'Continuing goal: Finish the task' })
  })

  it.each(['claude', 'codex'] as const)('%s reconstructs after a worker restart without redelivering accepted turns', async engine => {
    const t = await setup(engine, prompt(engine, 'history') + done(engine))
    const first = await t.page()
    expect(first.prepared).toBe(true)
    expect(first.frames.flatMap(f => f.events)).toEqual([])
    expect(first.cursor.turn.turnOpen).toBe(false)
    await appendFile(t.file, prompt(engine, 'live'))
    const live = await t.page()
    expect(live.frames.flatMap(f => f.events).filter(e => e.type === 'turn_started')).toHaveLength(1)
    expect(live.cursor.turn.turnOpen).toBe(true)
    t.restart()
    const caughtUp = await t.page()
    expect(caughtUp.frames).toEqual([])
    expect(caughtUp.cursor.turn).toEqual(live.cursor.turn)
    await appendFile(t.file, done(engine))
    const end = await t.page()
    expect(end.frames.flatMap(f => f.events).filter(e => e.type === 'turn_ended')).toHaveLength(1)
    expect(end.cursor.turn.identity).toBe(live.cursor.turn.identity)
    expect(end.cursor.turn.turnOpen).toBe(false)
  })

  // The core's turn rules read both (core/turns/turnHooks.ts): the record's own time, and an end no Stop follows.
  it('a frame carries its record\'s at, and over when the engine said so', async () => {
    const t = await setup('claude')
    await t.page()
    const at = (line: string, timestamp: string) => JSON.stringify({ ...JSON.parse(line), timestamp }) + '\n'
    const continued = JSON.stringify({ type: 'attachment', attachment: { type: 'goal_status', met: false, condition: 'finish' } })
    const over = JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 1 })
    await appendFile(t.file, at(prompt('claude', 'go'), '2026-11-17T01:00:00.000Z') + done('claude')
      + at(continued, '2026-11-17T01:00:01.000Z') + at(over, '2026-11-17T01:00:02.000Z'))
    const frames = (await t.page()).frames
    expect(frames.map(frame => [frame.at, frame.over])).toEqual([[Date.parse('2026-11-17T01:00:00.000Z'), undefined], [undefined, undefined],
      [Date.parse('2026-11-17T01:00:01.000Z'), undefined], [Date.parse('2026-11-17T01:00:02.000Z'), true]])
    expect(frames.map(frame => 'at' in frame || 'over' in frame)).toEqual([true, false, true, true])
    // An Esc with no turn open has no event: the frame says it all the same.
    await appendFile(t.file, prompt('claude', '[Request interrupted by user]'))
    expect((await t.page()).frames.map(frame => [frame.events, frame.over])).toEqual([[[], true]])
  })

  it('returns the exact unacknowledged page on a retry, even after new file content arrives', async () => {
    const t = await setup('claude', prompt('claude', 'first'))
    t.payload.fromStart = true; t.payload.replay = true
    const first = await t.send()
    await appendFile(t.file, done('claude'))
    expect(await t.send()).toEqual(first)
    t.payload.cursor = first.answer.cursor
    const next = await t.page()
    expect(next.frames.flatMap(f => f.events).some(e => e.type === 'turn_ended')).toBe(true)
  })

  it('keeps a frozen attach end across pages and a worker restart, then delivers subsequent appends live', async () => {
    const t = await setup('claude', prompt('claude', 'x'.repeat(700_000)) + done('claude'))
    t.payload.fromStart = true; t.payload.replay = true
    const first = await t.page()
    expect(first.prepared).toBeUndefined()
    expect(first.cursor.prepareEnd).toBe(first.end)
    const frozen = first.end
    await appendFile(t.file, prompt('claude', 'after freeze'))
    t.restart()
    const final = await t.page()
    expect(final.prepared).toBe(true)
    expect(final.end).toBe(frozen)
    expect(final.frames.flatMap(f => f.events).some(e => e.type === 'turn_started')).toBe(false)
    const next = await t.page()
    expect(next.frames.flatMap(f => f.events).find(e => e.type === 'turn_started')?.payload).toEqual({ userMessage: 'after freeze' })
  })

  it('holds partial UTF-8 records on disk until a newline completes them', async () => {
    const t = await setup()
    await t.page()
    const record = Buffer.from(prompt('claude', '😺 partial'))
    const split = record.indexOf(Buffer.from('😺')) + 2
    await appendFile(t.file, record.subarray(0, split))
    const partial = await t.page()
    expect(partial.frames).toEqual([])
    expect(partial.cursor.offset).toBe(0)
    await appendFile(t.file, record.subarray(split))
    const whole = await t.page()
    expect(whole.frames.flatMap(f => f.events).find(e => e.type === 'turn_started')?.payload).toEqual({ userMessage: '😺 partial' })
    expect(whole.cursor.offset).toBe(record.length)
  })

  it.each(['claude', 'codex'] as const)('%s replays a small rewritten file as history across pages and restart, then resumes live delivery', async engine => {
    const t = await setup(engine, prompt(engine, 'x'.repeat(700_000)) + done(engine))
    const active = await t.page({ rewritten: true, end: 1 })
    expect(active.prepared).toBe(true)
    expect(active.frames).toEqual([])
    expect(active.cursor.historyUntil).toBe(active.end)
    const first = await t.page({ rewritten: true })
    expect(first.more).toBe(true)
    expect(first.frames.every(frame => frame.replay)).toBe(true)
    t.restart()
    await appendFile(t.file, prompt(engine, 'fresh'))
    const rest = await t.page({ rewritten: true })
    expect(rest.frames.flatMap(frame => frame.events.map(event => [event.type, frame.replay])))
      .toContainEqual(['turn_ended', true])
    expect(rest.frames.flatMap(frame => frame.events.map(event => [event.type, frame.replay])))
      .toContainEqual(['turn_started', false])
    expect(rest.cursor.historyUntil).toBeUndefined()
  })

  describe('a re-attach after a rewrite: history up to where the read found it, live after', () => {
    /** Attach, rewrite the file shorter, and let the old cursor's read find it; then `after` happens. */
    const rewritten = async (engine: 'claude' | 'codex', after: (t: Awaited<ReturnType<typeof setup>>) => Promise<void>) => {
      const t = await setup(engine, prompt(engine, 'a much longer original turn') + done(engine))
      await t.page()
      await writeFile(t.file, prompt(engine, 'history') + done(engine))
      expect(await t.send()).toMatchObject({ error: 'ENGINE_TRANSCRIPT_CHANGED' })
      await after(t)
      t.payload.token = 'next'
      t.payload.cursor = null
      const ask = { rewritten: true, rewrittenFrom: 'binding' }
      // Activation first, with nothing in it; then the pages, until one has nothing more.
      expect((await t.page(ask)).frames).toEqual([])
      const turns: Array<[string, string | null, boolean]> = []
      for (let page = await t.page(ask); page.frames.length; page = await t.page(ask)) {
        for (const frame of page.frames) for (const event of frame.events) {
          if (event.type.startsWith('turn_')) turns.push([event.type, (event.payload as { userMessage?: string } | undefined)?.userMessage ?? null, frame.replay])
        }
      }
      return turns
    }

    it.each(['claude', 'codex'] as const)('%s: a turn appended before the re-attach is live, however often the old cursor finds the change', async engine => {
      const turns = await rewritten(engine, async t => {
        await appendFile(t.file, prompt(engine, 'fresh') + done(engine))
        expect(await t.send()).toMatchObject({ error: 'ENGINE_TRANSCRIPT_CHANGED' })
      })
      expect(turns).toEqual([
        ['turn_started', 'history', true], ['turn_ended', null, true],
        ['turn_started', 'fresh', false], ['turn_ended', null, false],
      ])
    })

    it('a file rewritten again before the re-attach moves the boundary to where that was found', async () => {
      const turns = await rewritten('claude', async t => {
        await writeFile(t.file, prompt('claude', 'rewritten again') + done('claude'))
        expect(await t.send()).toMatchObject({ error: 'ENGINE_TRANSCRIPT_CHANGED' })
        await appendFile(t.file, prompt('claude', 'fresh') + done('claude'))
      })
      expect(turns).toEqual([
        ['turn_started', 'rewritten again', true], ['turn_ended', null, true],
        ['turn_started', 'fresh', false], ['turn_ended', null, false],
      ])
    })

    it('a worker that never saw the read, or whose token core forgot, keeps everything on disk as history', async () => {
      for (const lose of ['restart', 'forget'] as const) {
        const turns = await rewritten('claude', async t => {
          await appendFile(t.file, prompt('claude', 'fresh') + done('claude'))
          if (lose === 'restart') t.restart()
          else expect(await t.send(LIVE_FORGET)).toMatchObject({ forgotten: true })
        })
        expect(turns.map(([, , replay]) => replay), lose).toEqual([true, true, true, true])
      }
    })

    it('refuses a rewrittenFrom that is not a token', async () => {
      const t = await setup('claude', prompt('claude', 'one'))
      expect(await t.send(LIVE_PREPARE, { rewritten: true, rewrittenFrom: 7 })).toMatchObject({ error: 'ENGINE_INVALID_REQUEST' })
    })
  })

  it('accepts complete attach records without a trailing newline and finishes after trailing blank bytes', async () => {
    const t = await setup('claude', prompt('claude', 'attached').trimEnd())
    expect((await t.page()).prepared).toBe(true)
    const empty = await setup('claude', '  ')
    expect((await empty.page()).prepared).toBe(true)
  })

  it('detects replacement, truncation and a rewritten acknowledged boundary without acknowledging any new bytes', async () => {
    for (const change of ['replace', 'truncate', 'rewrite']) {
      const t = await setup('claude', prompt('claude', 'one'))
      const first = await t.page()
      if (change === 'replace') { await writeFile(t.file + '.new', await readFile(t.file)); await rename(t.file + '.new', t.file) }
      else await writeFile(t.file, change === 'truncate' ? '' : prompt('claude', 'two'))
      expect(await t.send()).toMatchObject({ error: 'ENGINE_TRANSCRIPT_CHANGED' })
      expect(t.payload.cursor).toEqual(first.cursor)
    }
  })

  // In a process of its own: a worker ends its own at LIVE_WAIT_MS.
  it.skipIf(process.platform === 'win32').each(['claude', 'codex'] as const)('%s: a transcript that is not a regular file is refused by every pull, its cursor unmoved', async engine => {
    const dir = await mkdtemp(join(tmpdir(), 'engine-stream-')); dirs.push(dir)
    const run = inChild(`
      const { engineLiveRequests } = await src('engines/worker/liveRequests.ts')
      const { LIVE_PREPARE, LIVE_READ, LIVE_VERSION } = await src('engines/worker/liveProtocol.ts')
      const { recoveryBoundary } = await src('lib/transcriptBoundary.ts')
      const { notAFile } = await src('testing/notAFile.ts')
      const { appendFileSync, renameSync, writeFileSync } = await import('node:fs')
      const [dir, engine, line] = args, out = {}
      const stream = (name, text) => {
        const file = dir + '/' + name + '.jsonl', worker = engineLiveRequests(engine, { recycle: () => {} })
        writeFileSync(file, text)
        const payload = { version: LIVE_VERSION, token: name, cursor: null, fromStart: false, replay: false, session: { agentId: 'agent',
          sessionId: 'session', engine, transcriptPath: file, cwd: dir, model: null, cliVersion: null, codexHome: dir } }
        return { file, payload, send: () => worker[payload.cursor ? LIVE_READ : LIVE_PREPARE](payload, { owner: true, local: true }) }
      }
      for (const [name, text] of [['read', line], ['empty', '']]) {
        const s = stream(name, text)
        s.payload.cursor = (await s.send()).answer.cursor
        renameSync(s.file, s.file + '.kept'); notAFile(s.file)
        out[name] = await within(s.send)
        renameSync(s.file + '.kept', s.file); appendFileSync(s.file, line)
        out[name + 'After'] = (await within(s.send)).value?.answer?.frames.length
      }
      const attach = stream('attach', line); notAFile(attach.file)
      out.attach = await within(attach.send)
      attach.payload.liveStart = true
      out.first = await within(attach.send)
      const closed = stream('closed', line)
      closed.payload.closes = [{ offset: line.length, reason: 'cancel', boundary: recoveryBoundary(closed.file) }]
      closed.payload.cursor = (await closed.send()).answer.cursor
      notAFile(closed.file)
      out.closed = await within(closed.send)
      say(out)`, [dir, engine, prompt(engine, 'one')])
    const refused = { value: { version: LIVE_VERSION, error: 'ENGINE_TRANSCRIPT_REFUSED', retryable: false } }
    expect({ ended: run.ended, said: run.said }).toEqual({ ended: true, said: { read: refused, readAfter: 1, empty: refused, emptyAfter: 1,
      attach: refused, first: refused, closed: refused } })
  })

  // A folder stands for whatever is not a regular file (kit/transcriptOpen.spec.ts has the rest).
  it('a transcript that is not a regular file is refused by the attach after a rewrite, before anything is opened', async () => {
    const t = await setup('claude', prompt('claude', 'a much longer original turn') + done('claude'))
    await t.page()
    await writeFile(t.file, prompt('claude', 'history'))
    expect(await t.send()).toMatchObject({ error: 'ENGINE_TRANSCRIPT_CHANGED' })
    await rm(t.file)
    await mkdir(t.file)
    vi.mocked(openTranscript).mockClear()
    expect(await t.send(LIVE_PREPARE, { token: 'next', cursor: null, rewritten: true, rewrittenFrom: 'binding' })).toMatchObject({ error: 'ENGINE_TRANSCRIPT_REFUSED' })
    expect(openTranscript).not.toHaveBeenCalled()
  })

  /** The next open, then a folder in the transcript's place. Windows replaces no open file. */
  const replacedOnceOpened = (file: string): void => {
    const real = vi.mocked(openTranscript).getMockImplementation()!
    vi.mocked(openTranscript).mockClear().mockImplementationOnce(async path => {
      const handle = await real(path)
      rmSync(file)
      mkdirSync(file)
      return handle
    })
  }

  it.skipIf(process.platform === 'win32')('a transcript found rewritten and then not a regular file is opened no more', async () => {
    const t = await setup('claude', prompt('claude', 'a much longer original turn') + done('claude'))
    await t.page()
    await writeFile(t.file, prompt('claude', 'history'))
    replacedOnceOpened(t.file)
    expect(await t.send()).toMatchObject({ error: 'ENGINE_TRANSCRIPT_CHANGED' })
    expect(openTranscript).toHaveBeenCalledOnce()
  })

  it.skipIf(process.platform === 'win32')('a transcript that is no regular file once its turn is found is refused, and opened no more', async () => {
    const t = await setup('claude', prompt('claude', 'one'))
    replacedOnceOpened(t.file)
    expect(await t.send(LIVE_PREPARE, { closes: [{ offset: 1, reason: 'cancel' }] })).toMatchObject({ error: 'ENGINE_TRANSCRIPT_REFUSED' })
    expect(openTranscript).toHaveBeenCalledOnce()
  })

  it.each(['empty', 'missing'])('a transcript with a turn closed before it is %s is an empty stream, never refused', async is => {
    const t = await setup('claude')
    if (is === 'missing') await rm(t.file)
    expect(await t.page({ closes: [{ offset: 0, reason: 'cancel' }] })).toMatchObject({ prepared: true, frames: [], cursor: { offset: 0 } })
  })

  // An engine has just created this file.
  it.each([['claude', false], ['claude', true], ['codex', false], ['codex', true]] as const)('%s: an empty transcript is read, never refused, and its first record is delivered (live start %s)', async (engine, liveStart) => {
    const t = await setup(engine)
    expect(await t.page({ liveStart })).toMatchObject({ prepared: true, end: 0, frames: [], cursor: { offset: 0 } })
    expect((await t.page()).frames).toEqual([])
    await appendFile(t.file, prompt(engine, 'one'))
    expect((await t.page()).frames.flatMap(frame => frame.events).some(event => event.type === 'turn_started')).toBe(true)
  })

  it.each([false, true])('a transcript not written yet is still an empty stream, and its first record is delivered (live start %s)', async liveStart => {
    const t = await setup('claude')
    await rm(t.file)
    expect(await t.page({ liveStart })).toMatchObject({ prepared: true, end: 0, frames: [], cursor: { offset: 0 } })
    expect((await t.page()).frames).toEqual([])
    await appendFile(t.file, prompt('claude', 'one'))
    expect((await t.page()).frames.flatMap(frame => frame.events).some(event => event.type === 'turn_started')).toBe(true)
  })

  it('closes only the expected turn and preserves explicit closure through restart', async () => {
    const t = await setup('claude', prompt('claude', 'one'))
    const first = await t.page()
    expect((await t.send(LIVE_CLOSE, { identity: 'stale', reason: 'hook' })).answer.closed).toBe(false)
    const close = await t.send(LIVE_CLOSE, { identity: first.cursor.turn.identity, reason: 'hook' })
    expect(close.answer.closed).toBe(true)
    expect(await t.send(LIVE_CLOSE, { identity: first.cursor.turn.identity, reason: 'hook' })).toEqual(close)
    t.payload.cursor = close.answer.cursor
    t.restart()
    expect((await t.page()).cursor.turn.turnOpen).toBe(false)
    await appendFile(t.file, prompt('claude', 'two'))
    const second = await t.page()
    expect(second.cursor.turn.identity).not.toBe(first.cursor.turn.identity)
    expect(second.cursor.closed).toBe(false)
    expect((await t.send(LIVE_CLOSE, { identity: first.cursor.turn.identity, reason: 'hook' })).answer.closed).toBe(false)
  })

  it('recovers evicted parser state from core checkpoints and forgets detached candidates', async () => {
    const t = await setup('claude', prompt('claude', 'one'), { sessions: 1 })
    const first = await t.page()
    await t.send(LIVE_PREPARE, { token: 'second', cursor: null })
    await appendFile(t.file, done('claude'))
    expect((await t.page()).frames.flatMap(f => f.events).filter(e => e.type === 'turn_ended')).toHaveLength(1)
    expect(await t.send(LIVE_FORGET)).toMatchObject({ forgotten: true })
    expect((await t.page()).cursor.turn.identity).toBe(first.cursor.turn.identity)
  })

  it('fragments large results with a stable digest and refuses expired or invalid fragments', async () => {
    const t = await setup('claude', prompt('claude', 'first'), { inline: 100, part: 123 })
    const first = await t.send()
    expect(first.part).toBeTypeOf('string')
    const chunks: Buffer[] = [Buffer.from(first.data, 'base64')]
    for (let offset = chunks[0].length; offset < first.bytes;) {
      const part = await t.send(LIVE_PART, { part: first.part, offset })
      expect(part.hash).toBe(first.hash)
      expect(part.offset).toBe(offset)
      const chunk = Buffer.from(part.data, 'base64'); chunks.push(chunk); offset += chunk.length
    }
    const decoded = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    expect(decoded.answer.prepared).toBe(true)
    expect(await t.send(LIVE_PART, { part: first.part, offset: -1 })).toMatchObject({ error: 'ENGINE_INVALID_REQUEST' })
    await t.send(LIVE_FORGET)
    expect(await t.send(LIVE_PART, { part: first.part, offset: 0 })).toMatchObject({ error: 'ENGINE_STALE_REPLY' })
  })

  it('rejects oversized results explicitly without advancing the caller checkpoint', async () => {
    const t = await setup('claude', prompt('claude', 'first'), { reply: 100 })
    expect(await t.send()).toMatchObject({ error: 'ENGINE_REPLY_TOO_LARGE', retryable: false })
    expect(t.payload.cursor).toBeNull()
  })

  it('limits work and recycles a hung worker, without any capability to kill core or an engine CLI', async () => {
    vi.useFakeTimers()
    let resolve!: (value: NonNullable<ReturnType<typeof liveFor>>) => void
    const adapter = new Promise<NonNullable<ReturnType<typeof liveFor>>>(r => { resolve = r })
    const recycle = vi.fn()
    const requests = engineLiveRequests('claude', { load: () => adapter, recycle })
    const payload = { version: LIVE_VERSION, token: 'one', cursor: null, fromStart: false, replay: false,
      session: { agentId: 'agent', sessionId: 'one', engine: 'claude', transcriptPath: null, cwd: null, model: null, cliVersion: null } }
    const first = requests[LIVE_PREPARE](payload, who)
    expect(await requests[LIVE_PREPARE](payload, who)).toMatchObject({ error: 'ENGINE_BUSY' })
    await vi.advanceTimersByTimeAsync(LIVE_WAIT_MS)
    expect(await first).toMatchObject({ error: 'ENGINE_UNAVAILABLE' })
    expect(recycle).toHaveBeenCalledOnce()
    resolve(liveFor('claude')!)
  })

  it('rejects public calls, wrong versions, wrong engines and malformed cursors before loading a parser', async () => {
    const t = await setup()
    const load = vi.fn(async () => liveFor('claude')!)
    const requests: ServiceRequests = engineLiveRequests('claude', { load })
    expect(await requests[LIVE_CAPABILITIES]({ version: LIVE_VERSION }, who)).toEqual({ version: LIVE_VERSION, live: LIVE_VERSION, engine: 'claude' })
    for (const caller of [{ ...who, owner: false }, { ...who, local: false }, { ...who, connection: 'public' }]) {
      expect(await requests[LIVE_PREPARE](t.payload, caller)).toMatchObject({ error: 'ENGINE_INVALID_REQUEST' })
    }
    for (const fields of [{ version: LIVE_VERSION + 1 }, { token: '' }, { cursor: {} }, { session: { ...t.session, engine: 'codex' } },
      { session: { ...t.session, transcriptPath: 'relative' } }, { fromStart: 'yes' }, { end: -1 },
      ...[null, {}, [null], [{ offset: -1, reason: 'cancel' }], [{ offset: 0, reason: 'unknown' }],
        [{ offset: 2, reason: 'cancel' }, { offset: 1, reason: 'cancel' }],
        Array.from({ length: 129 }, () => ({ offset: 0, reason: 'cancel' })),
        [{ offset: 1, reason: 'cancel', boundary: { offset: 2, device: '1', inode: '1', digest: 'a'.repeat(64) } }],
        [{ offset: 1, reason: 'cancel', boundary: { offset: 1, device: '1', inode: '1', digest: 'unknown' } }],
      ].map(closes => ({ closes }))]) {
      expect(await requests[LIVE_PREPARE]({ ...t.payload, ...fields }, who)).toMatchObject({ error: 'ENGINE_INVALID_REQUEST' })
    }
    expect(load).not.toHaveBeenCalled()
  })

  it('refuses a core that asks in live protocol 1, before a parser loads', async () => {
    const t = await setup()
    const load = vi.fn(async () => liveFor('claude')!)
    const requests: ServiceRequests = engineLiveRequests('claude', { load })
    expect(await requests[LIVE_CAPABILITIES]({ version: 1 }, who)).toMatchObject({ error: 'ENGINE_INVALID_REQUEST' })
    expect(await requests[LIVE_PREPARE]({ ...t.payload, version: 1 }, who)).toMatchObject({ error: 'ENGINE_INVALID_REQUEST' })
    expect(load).not.toHaveBeenCalled()
  })
})

// A record over a page went to core whole, and core hashed and parsed it on its loop: 25-28 ms a 20 MB record, every
// keystroke behind it (#5138). It goes slim: what core's readers take of it, its bodies emptied.
describe('a record over a page goes to core slim', () => {
  const MIB = 1024 * 1024
  const at = (n: number) => `2026-12-12T00:00:0${n}.000Z`
  const line = (row: unknown) => JSON.stringify(row) + '\n'
  const base = { isSidechain: false, isMeta: false, sessionId: 'session', version: '2.1.209', cwd: '/work' }
  const claudePrompt = { ...base, type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(1), message: { role: 'user', content: 'Read the log.' } }
  // A 5 MB tool_use input, a file of lines, beside the thinking and text of the same reply.
  const claudeCall = { ...base, type: 'assistant', uuid: 'u2', parentUuid: 'u1', timestamp: at(2), message: { id: 'msg_1', role: 'assistant',
    model: 'claude-opus-5', stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: 't'.repeat(2000), signature: 'sig' }, { type: 'text', text: 'Writing it.' },
      { type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: '/work/a', content: `${'w'.repeat(63)}\n`.repeat(5 * MIB / 64) } }] } }
  // A 20 MB tool_result: Claude Code writes its body twice, in the block and in `toolUseResult`.
  const claudeResult = { ...base, type: 'user', uuid: 'u3', parentUuid: 'u2', timestamp: at(3), toolUseResult: { stdout: 'r'.repeat(10 * MIB), stderr: '' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'r'.repeat(10 * MIB) }], is_error: false }] } }
  const claudeFinal = { ...base, type: 'assistant', uuid: 'u4', parentUuid: 'u3', timestamp: at(4), message: { id: 'msg_2', role: 'assistant',
    model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } }
  // Codex: a prompt with a 3 MB image beside its text, a 5 MB call and its 20 MB output.
  const codexRow = (ordinal: number, type: string, payload: Record<string, unknown>) => ({ timestamp: at(ordinal), ordinal, type, payload })
  const codexPrompt = codexRow(1, 'response_item', { type: 'message', id: 'input-1', role: 'user',
    content: [{ type: 'input_text', text: 'Read the log.' }, { type: 'input_image', image_url: `data:image/png;base64,${'i'.repeat(3 * MIB)}` }],
    internal_chat_message_metadata_passthrough: { turn_id: 'turn-1', content_item_kinds: ['user.text', 'user.image'] } })
  const codexCall = codexRow(2, 'response_item', { type: 'function_call', call_id: 'call-1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'w'.repeat(5 * MIB) }) })
  const codexOutput = codexRow(3, 'response_item', { type: 'function_call_output', call_id: 'call-1', output: 'r'.repeat(20 * MIB) })
  const codexDone = codexRow(4, 'event_msg', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: 'Done.' })
  const slim = {
    claude: new Map<unknown, unknown>([
      [claudeCall, { ...claudeCall, message: { ...claudeCall.message, content: [{ type: 'thinking', thinking: '', signature: '' },
        { type: 'text', text: 'Writing it.' }, { type: 'tool_use', id: 'toolu_1', name: 'Write', input: {} }] } }],
      [claudeResult, { ...claudeResult, toolUseResult: {},
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [], is_error: false }] } }]]),
    codex: new Map<unknown, unknown>([
      [codexPrompt, { ...codexPrompt, payload: { ...codexPrompt.payload,
        content: [{ type: 'input_text', text: 'Read the log.' }, { type: 'input_image', image_url: '' }] } }],
      [codexCall, { ...codexCall, payload: { ...codexCall.payload, arguments: '' } }],
      [codexOutput, { ...codexOutput, payload: { ...codexOutput.payload, output: '' } }]]),
  }
  const turns = { claude: [claudePrompt, claudeCall, claudeResult, claudeFinal], codex: [codexPrompt, codexCall, codexOutput, codexDone] }
  /** The core's own transport to a worker: the frames it receives, and each reply's size as it arrives. */
  const core = (engine: 'claude' | 'codex', session: LiveSession) => {
    const worker = engineLiveRequests(engine)
    const received: number[] = []
    const transport = createLiveTransport({ call: async (_service, method, payload) => {
      const reply = await worker[method](payload, who) as Record<string, unknown>
      received.push(typeof reply.bytes === 'number' ? reply.bytes : Buffer.byteLength(JSON.stringify(reply)))
      return reply
    } })
    transport.connected(READER_SERVICES[engine])
    const ask: LivePull = { token: 'binding', session, cursor: null, fromStart: false, replay: true }
    /** The attach, to its end; then what was appended since. */
    const read = async (): Promise<LivePage['frames']> => {
      const frames: LivePage['frames'] = []
      for (const attaching = !ask.cursor; ;) {
        const page = await transport.pull(ask)
        frames.push(...page.frames)
        ask.cursor = page.cursor
        if (attaching ? page.prepared : !page.more) return frames
      }
    }
    return { read, received }
  }

  it.each(['claude', 'codex'] as const)('%s: a frame over a page keeps what core reads, and its events, turn and runtime are the whole record\'s', async engine => {
    const t = await setup(engine, '')
    const c = core(engine, t.session)
    await c.read()
    await appendFile(t.file, turns[engine].map(line).join(''))
    const read = await c.read()
    expect(read).toHaveLength(4)
    // What the same parser and runtime profile make of the whole records.
    const parser = liveFor(engine)!.create(t.session)
    parser.windowStart(0)
    const { runtime } = engine === 'claude' ? await import('../claude/runtimeProfile.js') : await import('../codex/runtimeProfile.js')
    for (const [i, row] of turns[engine].entries()) {
      const whole = JSON.stringify(row)
      const { events } = parser.ingest(whole)
      // The open commands are said on the page's cursor alone.
      const { identity: _identity, commands: _commands, ...turn } = parser.snapshot()
      const { identity: _frameIdentity, ...frameTurn } = read[i].turn
      expect(read[i].events).toEqual(events)
      expect(frameTurn).toEqual(turn)
      expect(read[i].runtime).toEqual(runtime.decode(row))
      expect(Buffer.byteLength(read[i].raw)).toBeLessThanOrEqual(LIVE_PAGE_BYTES)
      // A record under a page goes as it is; one over it goes slim.
      if (slim[engine].has(row)) expect(JSON.parse(read[i].raw)).toEqual(slim[engine].get(row))
      else expect(read[i].raw).toBe(whole)
    }
  })

  it('says the open commands once a page, on its cursor (#6258)', async () => {
    const t = await setup('codex', '')
    await t.page()
    const begun = line({ type: 'event_msg', payload: { type: 'task_started' } })
    const turn = prompt('codex', 'go') + line({ type: 'response_item', payload: { type: 'function_call', call_id: 'a', name: 'exec_command', arguments: '{"cmd":"npm test"}' } })
    await appendFile(t.file, begun + turn)
    const { frames, cursor } = await t.page()
    expect(cursor.turn.commands).toEqual(['npm test'])
    expect(frames).toHaveLength(3)
    // One attached to in its middle, as after a restart, is read from its start, over words sent since.
    const over = line({ type: 'event_msg', payload: { type: 'task_complete' } })
    const attached = async (content: string) => (await (await setup('codex', content)).page()).cursor.turn.commands
    expect(await attached(begun + prompt('codex', 'before') + over + begun + turn + prompt('codex', 'and this'))).toEqual(['npm test'])
    expect(await attached(begun + prompt('codex', 'before') + over + turn + prompt('codex', 'and this'))).toBeNull()
    // A goal's next turn, whose name is read from the one before.
    const goal = line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<codex_internal_context source="goal">\n<objective>\nship it\n</objective>\n</codex_internal_context>' }] } })
    expect(await attached(begun + goal + over + begun + goal + turn.slice(prompt('codex', 'go').length))).toEqual(['npm test'])
    for (const frame of frames) expect(frame.turn).not.toHaveProperty('commands')
  })

  it('a record still over a page once slim goes whole', async () => {
    const big = { ...claudeCall, message: { ...claudeCall.message, content: [{ type: 'text', text: 'x'.repeat(2 * MIB) },
      { type: 'tool_use', id: 'toolu_1', name: 'Write', input: { content: 'w'.repeat(MIB) } }] } }
    const t = await setup('claude', '')
    const c = core('claude', t.session)
    await c.read()
    await appendFile(t.file, line(claudePrompt) + line(big))
    expect((await c.read()).map(frame => frame.raw)).toEqual([JSON.stringify(claudePrompt), JSON.stringify(big)])
  })

  it('what core receives for such a turn stays within a page, at a re-attach and live', async () => {
    const t = await setup('claude', turns.claude.map(line).join(''))
    const c = core('claude', t.session)
    const observed = (await c.read()).filter(frame => frame.observe)
    await appendFile(t.file, turns.claude.map(line).join(''))
    observed.push(...(await c.read()).filter(frame => frame.observe))
    expect(observed.map(frame => JSON.parse(frame.raw).uuid)).toEqual(['u1', 'u2', 'u3', 'u4', 'u1', 'u2', 'u3', 'u4'])
    expect(Math.max(...c.received)).toBeLessThanOrEqual(LIVE_PAGE_BYTES)
  })

  // A page counted only the slim record, so one read took every record over a page in a row off the disk, each parsed
  // three times, with no bound but the worker's LIVE_WAIT_MS, whose miss ends the worker. A record over a page ends its page.
  it('a record over a page still ends its page, slim or not', async () => {
    const result = (uuid: string) => ({ ...claudeResult, uuid, toolUseResult: { stdout: 'r'.repeat(1.5 * MIB), stderr: '' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok', is_error: false }] } })
    const t = await setup('claude', '')
    const c = core('claude', t.session)
    await c.read()
    await appendFile(t.file, ['r1', 'r2', 'r3'].map(uuid => line(result(uuid))).join(''))
    c.received.length = 0
    const read = await c.read()
    expect(read.map(frame => JSON.parse(frame.raw).uuid)).toEqual(['r1', 'r2', 'r3'])
    expect(c.received).toHaveLength(3)
  })

  // The head an attach sends first, the transcript's first record, was counted slim too: a head over a page let its page
  // go on through another page of records. It ends its page as any record over a page does.
  it('a head over a page still ends its page, slim or not', async () => {
    const head = { ...claudeResult, uuid: 'h0', parentUuid: null, toolUseResult: { stdout: 'r'.repeat(1.5 * MIB), stderr: '' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok', is_error: false }] } }
    const t = await setup('claude', [head, claudePrompt, claudeFinal].map(line).join(''))
    const c = core('claude', t.session)
    const read = await c.read()
    expect(read.map(frame => JSON.parse(frame.raw).uuid)).toEqual(['h0', 'u1', 'u4'])
    expect(read[0].observe).toBe(false)
    // The activation, then the head and the first record, then the rest.
    expect(c.received).toHaveLength(3)
  })

  // The walk that empties the bodies recurses: a record nested past its stack (an MCP server's structured result can be)
  // threw out of the read, and every read of the stream failed at that record. JSON.parse takes any depth.
  it('a record the worker cannot slim goes whole: not JSON, or nested past the walk', () => {
    const notJson = `{"uuid":"u1","text":"${'x'.repeat(2 * MIB)}`
    const depth = 100_000
    const deep = `{"uuid":"u1","pad":"${'x'.repeat(2 * MIB)}","mcpMeta":${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}}`
    expect(slimRecord(notJson)).toBe(notJson)
    expect(slimRecord(deep)).toBe(deep)
  })
})
