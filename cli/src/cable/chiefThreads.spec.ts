import { describe, expect, it, vi } from 'vitest'
import { ChiefThreads, readThread } from './chiefThreads.js'
import type { PlayerSession } from './playerLibrary.js'

const roster: PlayerSession[] = Array.from({ length: 100 }, (_, i) =>
  ({ id: 'id' + i, machineId: i % 2 ? 'other' : 'here', name: 'Teammate ' + i, status: 'working', engine: 'codex', lastActivityAt: 0 }))
const clean = (s: string, n: number) => s.replace(/private-word/g, '[masked]').slice(0,n)
const user = (content: string) => ({ type: 'user_message', payload: { content } })
const said = (content: string) => ({ type: 'text_delta', payload: { content } })

describe('visible session context', () => {
  it('reads the actual worker on its machine and keeps the decision from the middle of a tool-heavy turn', async () => {
    const events = [user('Keep the hinge at 14 degrees.'), said('The hinge '), said('binds at 15. private-word'),
      { type: 'tool_end', payload: { content: 'sensitive output' } },
      { type: 'thinking_delta', payload: { content: 'sensitive reasoning' } },
      user('[Harness] injected boilerplate'), user('[m782r8mr from Maker · Claude · Mac]\nHinge fixture ready.'),
      said('Running another test.')]
    const close = vi.fn()
    const request = vi.fn(async () => ({ events }))
    const open = vi.fn(async () => ({ request, close }))
    const rows = await readThread(roster[1], new AbortController().signal, clean, open)
    expect(open).toHaveBeenCalledWith('other')
    expect(request).toHaveBeenCalledWith('session_get', { sessionId: 'id1', limit: 12 }, expect.any(Number))
    expect(rows).toContainEqual({ role: 'request', text: 'Keep the hinge at 14 degrees.' })
    expect(rows).toContainEqual({ role: 'agent', text: 'The hinge binds at 15. [masked]' })
    expect(rows).toContainEqual({ role: 'teammate', text: 'Hinge fixture ready.' })
    expect(JSON.stringify(rows)).not.toMatch(/sensitive|private-word|injected|m782r8mr/)
    expect(close).toHaveBeenCalledOnce()
  })

  it('retries a transient page once at a smaller size and respects a terminal refusal', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ error: 'ENGINE_UNAVAILABLE', retryable: true })
      .mockResolvedValueOnce({ events: [said('Team has the test results.')] })
      .mockResolvedValueOnce({ error: 'NOT_FOUND' })
    const open = async () => ({ request, close: vi.fn() })
    const signal = new AbortController().signal
    expect(await readThread(roster[0], signal, clean, open)).toHaveLength(1)
    expect(request.mock.calls[1][1].limit).toBeLessThan(12)
    await expect(readThread(roster[0], signal, clean, open)).rejects.toThrow('unavailable')
    expect(request).toHaveBeenCalledTimes(3)
  })
  it('bounds a hundred simultaneous sessions, coalesces live events and cancels outstanding reads on lock', async () => {
    const pending = new Map<string, (text: string) => void>()
    const read = vi.fn((worker: PlayerSession, signal: AbortSignal) =>
      new Promise<Array<{ role: 'agent'; text: string }>>(resolve => {
        pending.set(worker.id, text => resolve([{ role: 'agent', text }]))
        signal.addEventListener('abort', () => resolve([]))
      }))
    const book = new ChiefThreads(read, () => {})
    book.library(roster)
    book.library(roster)
    for (let i = 0; i < 50; i++) book.changed(roster[43].id, 'activity')
    expect(read).toHaveBeenCalledTimes(2)
    pending.get('id0')!('The hinge binds.')
    await vi.waitFor(() => expect(book.forWorker(roster[0])).toHaveLength(1))
    expect(read).toHaveBeenCalledTimes(3)
    expect(book.forWorker({ ...roster[0], machineId: 'elsewhere' })).toHaveLength(0)
    book.clear()
    expect(read.mock.calls[1][1].aborted).toBe(true)
    expect(book.forWorker(roster[0])).toEqual([])
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('keeps a personal constraint despite a flood of newer agent replies and does not append duplicates', async () => {
    const load = vi.fn(async () => [{ role: 'request' as const, text: 'Use matte aluminum.' },
      ...Array.from({length: 70}, (_,i) => ({ role: 'agent' as const, text: 'Iteration ' + i }))])
    const book = new ChiefThreads(load, () => {})
    book.library(roster.slice(0, 1))
    await vi.waitFor(() => expect(book.forWorker(roster[0])).toHaveLength(48))
    book.changed(roster[0].id, 'end')
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    const rows = book.forWorker(roster[0])
    expect(rows.some(row => row.text === 'Use matte aluminum.')).toBe(true)
    expect(rows.filter(row => row.text === 'Iteration 69')).toHaveLength(1)
    book.clear()
  })
})
