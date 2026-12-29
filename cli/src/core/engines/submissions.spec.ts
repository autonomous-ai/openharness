import { describe, expect, it, vi } from 'vitest'
import { submissionFor } from '../../engines/submissions.js'
import { seesTurns, stopPolicy, submissionPolicy } from '../../engines/submissionPolicies.js'
import type { NextKey, PromptSpan, SubmissionReading } from '../../engines/facets/submission.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createSubmissions } from './submissions.js'

const capture = '────────────\n❯ hello\n────────────\n? for shortcuts'
const row = () => ({ agentId: 'agent', sessionId: 'session', engine: 'claude', active: true,
  runtimes: [], processIdentity: { pid: 10, startMarker: 'one' } }) as unknown as RegisteredSession
function setup() {
  let current: RegisteredSession | undefined = row()
  const claude = submissionFor('claude')!
  const reading = claude.read(capture, 'hello'), span = { start: 0, end: 5 }
  const transport = { read: vi.fn(async (): Promise<SubmissionReading> => reading), echo: vi.fn(async (): Promise<PromptSpan> => span) }
  const inline = vi.fn(() => claude), handles = vi.fn(() => true)
  return { submissions: createSubmissions({ policy: submissionPolicy, stop: stopPolicy, seesTurns, resolve: () => current, transport, inline, handles }),
    transport, inline, handles, reading, span, row: current, replace: (next?: RegisteredSession) => { current = next } }
}

describe('core submission evidence', () => {
  // Each contract says it for its own engine; one with a Stop policy goes by its screen.
  it.each([
    ...(['hermes', 'devin', 'cursor', 'copilot', 'muse'] as const).map((engine) => [engine, true] as const),
    ...(['pi', 'omp', 'grok', 'commandcode', 'openclaw', 'amp', 'claude', 'codex', 'agy', 'opencode', 'kilo', 'toString'] as const).map((engine) => [engine, false] as const),
  ])('%s: its turns are surely seen: %s', (engine, seen) => {
    expect(setup().submissions.seesTurns(engine as never)).toBe(seen)
  })

  // OpenCode's and Kilo's messages are checked as before: a Stop of their own gives them no timing of messages.
  it('says each engine\'s Stop, one with no message timing too', () => {
    const { submissions } = setup()
    for (const engine of ['claude', 'codex', 'agy', 'opencode', 'kilo']) expect(submissions.stop(engine)).toMatchObject({ key: 'Escape' })
    for (const engine of ['hermes', 'devin', 'pi', 'toString']) expect(submissions.stop(engine)).toBeUndefined()
    expect([submissions.policy('opencode'), submissions.policy('kilo')]).toEqual([undefined, undefined])
  })

  it('quotes a picture\'s path for a shell\'s word, a quote in it too, for the engines that take one', () => {
    for (const engine of ['claude', 'codex'] as const) {
      expect(submissionPolicy(engine)?.pictures?.quote("/data/O'Brien/a b.png")).toBe(String.raw`'/data/O'\''Brien/a b.png'`)
    }
  })

  it('asks the bound worker, or the inline reader only in explicit inline mode, and keeps nothing', async () => {
    const t = setup()
    expect(t.submissions.policy('claude')).toEqual(submissionFor('claude')!.policy)
    expect(t.submissions.policy('cursor')).toBeUndefined()
    expect(await t.submissions.read(t.row, capture, 'hello')).toEqual(t.reading)
    expect(await t.submissions.echo(t.row, 'hello')).toEqual(t.span)
    expect(t.transport.read).toHaveBeenCalledWith('claude', capture, 'hello', undefined)
    expect(t.transport.echo).toHaveBeenCalledWith('claude', 'hello')
    expect(t.inline).not.toHaveBeenCalled()
    t.handles.mockReturnValue(false)
    expect(await t.submissions.read(t.row, capture, 'hello')).toEqual({ draft: true, composer: true, nativeDraft: 'pending', box: 'own', pictures: { marks: [], rest: '2cf24dba5fb0a30e' }, exact: true })
    const recorded = '<pasted_content id="ab">\nhello\n</pasted_content id="ab">'
    expect(await t.submissions.echo(t.row, recorded)).toEqual({ start: 25, end: 30 })
    expect(t.inline).toHaveBeenCalledWith('claude')
    // An engine with no reader inline is no reading, never an empty one.
    t.inline.mockReturnValue(undefined as never)
    expect(await t.submissions.read(t.row, capture, 'hello')).toBeNull()
    expect(await t.submissions.echo(t.row, 'hello')).toBeNull()
    expect(t.transport.read).toHaveBeenCalledOnce()
  })

  it('refuses text past the bounds, and a session that is not the one bound, before asking anyone', async () => {
    const t = setup()
    expect(await t.submissions.read(t.row, 'é'.repeat(256 * 1024), 'hello')).toBeNull()
    expect(await t.submissions.read(t.row, capture, 'x'.repeat(1024 * 1024 + 1))).toBeNull()
    expect(await t.submissions.echo(t.row, 'é'.repeat(512 * 1024 + 1))).toBeNull()
    expect(await t.submissions.read({ ...t.row, agentId: '' }, capture, 'hello')).toBeNull()
    expect(await t.submissions.echo({ ...t.row, sessionId: 'old' }, 'hello')).toBeNull()
    t.replace()
    expect(await t.submissions.read(t.row, capture, 'hello')).toBeNull()
    expect(t.transport.read).not.toHaveBeenCalled()
    expect(t.transport.echo).not.toHaveBeenCalled()
  })

  it('takes a failed worker as no reading, and never reads inline instead', async () => {
    const t = setup()
    t.transport.read.mockRejectedValue(new Error('worker stopped'))
    t.transport.echo.mockRejectedValue(new Error('worker stopped'))
    expect(await t.submissions.read(t.row, capture, 'hello')).toBeNull()
    expect(await t.submissions.echo(t.row, 'hello')).toBeNull()
    expect(t.inline).not.toHaveBeenCalled()
  })

  it.each(['sessionId', 'engine', 'active', 'processIdentity', 'runtimes'] as const)('discards a reading after an in-place %s change', async field => {
    const t = setup()
    let finish!: (value: SubmissionReading) => void
    t.transport.read.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const read = t.submissions.read(t.row, capture, 'hello')
    Object.assign(t.row, { [field]: field === 'active' ? false : field === 'processIdentity' ? { pid: 20 } : field === 'runtimes' ? [{ paneId: 'new' }] : 'changed' })
    finish(t.reading)
    expect(await read).toBeNull()
  })

  describe('the key after a message\'s Enter', () => {
    /** An engine read inline whose code names a key. */
    function naming() {
      const t = setup(), { policy, read, echo } = submissionFor('claude')!
      const nextKey = vi.fn((_capture: string, _text: string): NextKey | null => 'alt-m')
      t.handles.mockReturnValue(false)
      t.inline.mockReturnValue({ policy, read, echo, nextKey })
      return { ...t, nextKey }
    }

    it('is the one the engine\'s own code names from the capture and the text, or none', async () => {
      const t = naming()
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBe('alt-m')
      expect(t.nextKey).toHaveBeenCalledExactlyOnceWith(capture, 'hi')
      expect(t.inline).toHaveBeenCalledWith('claude')
      t.nextKey.mockReturnValue(null)
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBeNull()
    })

    it('is none, and nobody is asked, past a bound or under another binding', async () => {
      const t = naming()
      expect(await t.submissions.nextKey(t.row, 'é'.repeat(256 * 1024), 'hi')).toBeNull()
      expect(await t.submissions.nextKey(t.row, capture, 'x'.repeat(1024 * 1024 + 1))).toBeNull()
      expect(await t.submissions.nextKey({ ...t.row, sessionId: 'old' }, capture, 'hi')).toBeNull()
      expect(t.inline).not.toHaveBeenCalled()
      expect(t.nextKey).not.toHaveBeenCalled()
    })

    it('is none for an engine read in its worker, which is not asked', async () => {
      const t = naming()
      t.handles.mockReturnValue(true)
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBeNull()
      expect(t.transport.read).not.toHaveBeenCalled()
      expect(t.transport.echo).not.toHaveBeenCalled()
      expect(t.nextKey).not.toHaveBeenCalled()
    })

    it('is none with no reader, with a reader that names no key, and when the engine\'s code throws', async () => {
      const t = naming()
      t.nextKey.mockImplementation(() => { throw new Error('unreadable') })
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBeNull()
      t.inline.mockReturnValue(submissionFor('claude')!)
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBeNull()
      t.inline.mockReturnValue(undefined as never)
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBeNull()
    })

    it('is none when the session was bound again while the engine answered', async () => {
      const t = naming()
      t.nextKey.mockImplementation(() => { t.replace({ ...t.row, sessionId: 'new' }); return 'alt-m' })
      expect(await t.submissions.nextKey(t.row, capture, 'hi')).toBeNull()
      expect(t.nextKey).toHaveBeenCalledOnce()
    })
  })
})
