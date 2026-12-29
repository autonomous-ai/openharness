import { afterEach, describe, expect, it, vi } from 'vitest'
import { engineSubmissionRequests } from '../../engines/worker/submissionRequests.js'
import { SUBMISSION_CAPABILITIES, SUBMISSION_ECHO, SUBMISSION_READ, SUBMISSION_REPLY_BYTES, SUBMISSION_TEXT_BYTES, submissionReading } from '../../engines/worker/submissionProtocol.js'
import { createSubmissionTransport, type SubmissionTransport } from './submissionTransport.js'

const capture = '────────────\n❯ hello\n────────────\n? for shortcuts'
const recorded = '<pasted_content id="ab">\nhello\n</pasted_content id="ab">'
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('submission transport', () => {
  it('negotiates each connection, and decodes the real worker\'s readings', async () => {
    const requests = engineSubmissionRequests('claude')
    let transport: SubmissionTransport
    const call = vi.fn(async (service: string, method: string, payload: Record<string, unknown>) => {
      if (call.mock.calls.length === 1) transport.connected(service)
      return await requests[method]({ ...payload, requestId: `core-route-${call.mock.calls.length}` }, { owner: true, local: true })
    })
    transport = createSubmissionTransport({ call })
    // What else the box holds crosses as a hash alone.
    expect(await transport.read('claude', capture, 'hello')).toEqual({ draft: true, composer: true, nativeDraft: 'pending', box: 'own', pictures: { marks: [], rest: '2cf24dba5fb0a30e' }, exact: true })
    expect(await transport.echo('claude', recorded)).toEqual({ start: 25, end: 30 })
    expect(call.mock.calls.map(c => c[1])).toEqual([SUBMISSION_CAPABILITIES, SUBMISSION_READ, SUBMISSION_ECHO])
    transport.disconnected('engine-claude'); transport.connected('engine-claude')
    await transport.echo('claude', 'hello')
    expect(call.mock.calls.filter(c => c[1] === SUBMISSION_CAPABILITIES)).toHaveLength(2)
  })

  it('sends nothing past its bounds or for an engine with no worker', async () => {
    const call = vi.fn()
    const transport = createSubmissionTransport({ call }); transport.connected('engine-codex')
    await expect(transport.read('codex', 'x'.repeat(300_000), 'hello')).rejects.toThrow('ENGINE_INVALID_REQUEST')
    await expect(transport.read('codex', capture, 'x'.repeat(SUBMISSION_TEXT_BYTES + 1))).rejects.toThrow('ENGINE_INVALID_REQUEST')
    await expect(transport.echo('codex', 'x'.repeat(SUBMISSION_TEXT_BYTES + 1))).rejects.toThrow('ENGINE_INVALID_REQUEST')
    await expect(transport.echo('cursor', 'hello')).rejects.toThrow('ENGINE_INVALID_REQUEST')
    expect(call).not.toHaveBeenCalled()
  })

  it('takes no reading a worker could not have made: a span outside the text, malformed facts, an oversized reply', async () => {
    const capability = { version: 4, submission: 4, engine: 'codex' }
    const fine = { draft: true, composer: true, nativeDraft: 'clear', box: 'empty', pictures: null }
    for (const [method, answer] of [
      ['echo', { start: 0, end: 6 }], ['echo', { start: 3, end: 2 }], ['echo', { start: -1, end: 2 }], ['echo', { start: 0, end: 1.5 }],
      ['echo', { start: 0, end: 1, more: true }], ['read', { draft: true, composer: true }], ['read', { ...fine, draft: 'yes' }],
      ['read', { ...fine, nativeDraft: 'gone' }], ['read', { ...fine, box: undefined }], ['read', { ...fine, box: 'full' }],
      ['read', { ...fine, pictures: undefined }], ['read', { ...fine, box: 'own', exact: false }], ['read', { ...fine, note: 'x'.repeat(SUBMISSION_REPLY_BYTES) }],
    ] as const) {
      const transport = createSubmissionTransport({ call: async (_s, name) => name === SUBMISSION_CAPABILITIES ? capability : { version: 4, answer } })
      transport.connected('engine-codex')
      await expect(method === 'echo' ? transport.echo('codex', 'hello') : transport.read('codex', capture, 'hello')).rejects.toThrow('ENGINE_INVALID_REPLY')
    }
    // Pictures are numbers and a hash, field by field: no word of a box in their place.
    const pictures = { marks: [1, 2], rest: '2cf24dba5fb0a30e' }
    const passes = (value: unknown) => submissionReading({ ...fine, pictures: value })
    expect(submissionReading({ draft: true, composer: true, nativeDraft: 'clear', box: 'empty' })).toBe(false)
    for (const value of [null, pictures, { ...pictures, marks: [], rest: '' }, { ...pictures, marks: Array(64).fill(1) }]) expect(passes(value)).toBe(true)
    for (const value of [undefined, [], 'none', { marks: [1] }, { ...pictures, words: 'hello' }, { ...pictures, rest: 'the words' }, { ...pictures, rest: '2CF24DBA5FB0A30E' },
      { ...pictures, rest: null }, { ...pictures, marks: '1' }, { ...pictures, marks: ['1'] }, { ...pictures, marks: [1.5] }, { ...pictures, marks: [-1] }, { ...pictures, marks: Array(65).fill(1) },
      { ...pictures, marks: [Number.MAX_SAFE_INTEGER + 1] }]) expect(passes(value), JSON.stringify(value)).toBe(false)
    // A screen worker is not a submission worker: its capability names no submission reader.
    const screen = createSubmissionTransport({ call: async () => ({ version: 1, screen: 1, engine: 'codex' }) })
    screen.connected('engine-codex')
    await expect(screen.read('codex', capture, 'hello')).rejects.toThrow('ENGINE_INVALID_REPLY')
  })
})
