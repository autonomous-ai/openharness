import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeliveryStatus } from './model.js'
import { PUSH_BATCH_MS, PUSH_MAX, PUSH_REFUSED_MS, StatusPush, type PushResult } from './statusPush.js'

function status(messageId: string, state: DeliveryStatus['state'] = 'delivered', agentId = 'a1'): DeliveryStatus {
  return { messageId, machineId: 'mHere', agentId, state, at: Date.now() }
}

describe('StatusPush', () => {
  let send: ReturnType<typeof vi.fn<(machineId: string, statuses: DeliveryStatus[]) => Promise<PushResult>>>
  let push: StatusPush
  beforeEach(() => {
    vi.useFakeTimers()
    send = vi.fn(async () => 'sent' as PushResult)
    push = new StatusPush({ send, now: () => Date.now() })
  })
  afterEach(() => {
    push.stop()
    vi.useRealTimers()
  })

  it("pushes a machine's changes once a second, one push per machine", async () => {
    push.changed('mA', status('m1'))
    push.changed('mB', status('m2'))
    await vi.advanceTimersByTimeAsync(500)
    push.changed('mA', status('m3'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS - 501)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledWith('mA', [status('m1'), status('m3')].map((s) => ({ ...s, at: expect.any(Number) })))
    expect(send).toHaveBeenCalledWith('mB', [{ ...status('m2'), at: expect.any(Number) }])
  })

  it('keeps only the last status of one recipient', async () => {
    push.changed('mA', status('m1', 'queued'))
    push.changed('mA', status('m1', 'delivered'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][1]).toEqual([expect.objectContaining({ messageId: 'm1', agentId: 'a1', state: 'delivered' })])
  })

  it('sends 250 changes as 200 then 50', async () => {
    for (let i = 0; i < 250; i++) push.changed('mA', status(`m${i}`))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send.mock.calls.map(([machineId, statuses]) => [machineId, statuses.length])).toEqual([['mA', PUSH_MAX], ['mA', 50]])
    expect(send.mock.calls[1][1][0].messageId).toBe('m200')
  })

  it('a refusal stops pushes to that machine for an hour', async () => {
    send.mockImplementation(async (machineId) => machineId === 'mA' ? 'refused' : 'sent')
    push.changed('mA', status('m1'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    send.mockClear()
    send.mockImplementation(async () => 'sent')

    await vi.advanceTimersByTimeAsync(59 * 60_000 - PUSH_BATCH_MS)
    push.changed('mA', status('m2'))
    push.changed('mB', status('m3'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send.mock.calls).toEqual([['mB', [expect.objectContaining({ messageId: 'm3' })]]])
    send.mockClear()

    await vi.advanceTimersByTimeAsync(PUSH_REFUSED_MS - 59 * 60_000)
    push.changed('mA', status('m4'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send.mock.calls).toEqual([['mA', [expect.objectContaining({ messageId: 'm4' })]]])
  })

  it('forgets a refusal whose hour is over at the next flush, whichever machine it pushes to', async () => {
    send.mockImplementation(async (machineId) => machineId === 'mA' ? 'refused' : 'sent')
    push.changed('mA', status('m1'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    // Memory alone shows it: a machine that refused and is never pushed to again was kept for good.
    const refusals = () => [...(push as unknown as { refusedAt: Map<string, number> }).refusedAt.keys()]
    expect(refusals()).toEqual(['mA'])
    await vi.advanceTimersByTimeAsync(PUSH_REFUSED_MS)
    push.changed('mB', status('m2'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(refusals()).toEqual([])
  })

  it('a refusal ends that flush for that machine', async () => {
    send.mockImplementation(async () => 'refused')
    for (let i = 0; i < 250; i++) push.changed('mA', status(`m${i}`))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a failed push is not tried again', async () => {
    send.mockImplementation(async () => 'failed')
    push.changed('mA', status('m1'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(send).toHaveBeenCalledTimes(1)
    // A failure is no refusal: the machine's next change is pushed.
    push.changed('mA', status('m2'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('sends a machine its next push only once the one under way ended, never another machine\'s behind it', async () => {
    let answer!: (r: PushResult) => void
    send.mockImplementationOnce(() => new Promise<PushResult>((done) => { answer = done }))
    push.changed('mA', { ...status('m1', 'queued'), reason: 'first' })
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    // The first push stalls: what changed since waits for it, so it can never land before it.
    push.changed('mA', { ...status('m1', 'queued'), reason: 'second' })
    push.changed('mB', status('m2'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS * 5)
    expect(send.mock.calls.map(([machineId]) => machineId)).toEqual(['mA', 'mB'])
    answer('failed')
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send.mock.calls.map(([machineId, statuses]) => [machineId, statuses.map((s) => s.reason)]))
      .toEqual([['mA', ['first']], ['mB', [undefined]], ['mA', ['second']]])
  })

  it('keeps what no way is known for yet for the next flush, a newer status of a recipient over it, with no timer of its own', async () => {
    send.mockImplementationOnce(async () => 'later' as PushResult)
    push.changed('mA', status('m1', 'queued'))
    push.changed('mA', status('m2', 'queued'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    // Not tried every second while no way is known: the directory may stay unread for good.
    expect(vi.getTimerCount()).toBe(0)
    push.changed('mA', status('m1', 'delivered'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send.mock.calls[1]).toEqual(['mA', [expect.objectContaining({ messageId: 'm1', state: 'delivered' }), expect.objectContaining({ messageId: 'm2', state: 'queued' })]])
  })

  it('flushSoon() sends what was kept at the next flush, and arms nothing when nothing waits', async () => {
    push.flushSoon()
    expect(vi.getTimerCount()).toBe(0)
    send.mockImplementationOnce(async () => 'later' as PushResult)
    push.changed('mA', status('m1'))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    push.flushSoon()
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send.mock.calls).toEqual([['mA', [expect.objectContaining({ messageId: 'm1' })]], ['mA', [expect.objectContaining({ messageId: 'm1' })]]])
  })

  it('stop() sends nothing after', async () => {
    push.changed('mA', status('m1'))
    push.stop()
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS * 10)
    expect(send).not.toHaveBeenCalled()
  })

  it('stop() during a push sends none of the rest', async () => {
    let answer!: (r: PushResult) => void
    send.mockImplementationOnce(() => new Promise<PushResult>((done) => { answer = done }))
    for (let i = 0; i < 250; i++) push.changed('mA', status(`m${i}`))
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    push.stop()
    answer('sent')
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
