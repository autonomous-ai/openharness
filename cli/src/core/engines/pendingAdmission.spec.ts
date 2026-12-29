import { afterEach, describe, expect, it, vi } from 'vitest'
import { IdentityReadUnavailable, TRANSCRIPT_REPLACED } from '../../engines/kit/identityScan.js'
import { createPendingAdmissions, type AdmissionDecision, type PendingAdmission } from './pendingAdmission.js'

afterEach(() => vi.useRealTimers())
let arrival = 0
function request(overrides: Partial<PendingAdmission<string>> = {}): PendingAdmission<string> {
  const sequence = ++arrival
  return { order: { scope: 'process', firedAt: sequence, arrival: sequence }, current: () => true, inspect: vi.fn(async () => ({ kind: 'accept' as const, value: 'home' })),
    accept: vi.fn(), reject: vi.fn(), held: vi.fn(), ...overrides }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve() }

describe('pending hook admission', () => {
  it.each(['same', 'cancelled', 'new conversation', 'same conversation'] as const)(
    'rechecks admission authority after durable preparation: %s', async change => {
      const queue = createPendingAdmissions()
      let live = true, attempts = 0, finish!: () => void, entered!: () => void
      const started = new Promise<void>(resolve => { entered = resolve })
      const waiting = new Promise<void>(resolve => { finish = resolve })
      const original = request({ order: { scope: 'process', firedAt: 10, arrival: 1 }, conversationId: 'parent', current: () => live,
        commit: async (value, current) => {
          expect(current()).toBe(true)
          if (++attempts > 1) return { kind: 'accept', value }
          entered(); await waiting
          expect(current()).toBe(change === 'same' || change === 'same conversation')
          return { kind: 'accept', value }
        } })
      queue.submit('agent', 'first', original)
      await started
      if (change === 'cancelled') live = false
      const next = request({ order: { scope: 'process', firedAt: 20, arrival: 2 },
        conversationId: change === 'same conversation' ? 'parent' : 'child', inspect: async () => ({ kind: 'reject', reason: 'delegated' }) })
      if (change === 'new conversation' || change === 'same conversation') queue.submit('agent', 'next', next)
      finish(); await flush(); await flush(); await flush()
      if (change === 'cancelled') expect(original.reject).toHaveBeenCalledExactlyOnceWith('stale_hook')
      else if (change === 'new conversation') expect(next.reject).toHaveBeenCalledExactlyOnceWith('delegated')
      else expect(original.accept).toHaveBeenCalledExactlyOnceWith('home')
      queue.close()
    })
  it.each(['held', 'throws', 'throws a non-Error'] as const)('retains the exact candidate until its %s durable commit succeeds', async failure => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    let writable = false
    const commit = vi.fn((): AdmissionDecision<string> => {
      if (writable) return { kind: 'accept', value: 'committed' }
      if (failure === 'throws') throw new Error('durable registry unavailable')
      if (failure === 'throws a non-Error') throw 'unavailable'
      return { kind: 'hold', code: 'DURABLE_ADMISSION_WAIT', reason: 'durable registry unavailable' }
    })
    const held = request({ commit })
    queue.submit('agent', 'delivery', held); await flush()
    expect(held.accept).not.toHaveBeenCalled()
    // A hold the queue makes of a failure carries a fixed code and the failure's kind for the log; its reason keeps the words.
    expect(held.held).toHaveBeenCalledWith({ kind: 'hold', code: 'DURABLE_ADMISSION_WAIT', reason: expect.stringContaining('durable'),
      ...(failure === 'held' ? {} : { failure: failure === 'throws' ? 'Error' : 'string' }) })
    writable = true
    await vi.advanceTimersByTimeAsync(20)
    expect(commit).toHaveBeenCalledTimes(2)
    expect(held.accept).toHaveBeenCalledExactlyOnceWith('committed')
    queue.close()
  })

  it('a hook held for its transcript says the words its agent shows, as they are', async () => {
    const queue = createPendingAdmissions()
    const held = request({ commit: async () => { throw new IdentityReadUnavailable('', TRANSCRIPT_REPLACED) } })
    queue.submit('agent', 'one', held); await flush(); await flush(); await flush()
    expect(held.held).toHaveBeenCalledExactlyOnceWith({ kind: 'hold', code: 'DURABLE_ADMISSION_WAIT',
      failure: 'IdentityReadUnavailable IDENTITY_UNAVAILABLE', reason: TRANSCRIPT_REPLACED })
    queue.close()
  })

  it('does not advance order when the durable commit conclusively refuses admission', async () => {
    const queue = createPendingAdmissions()
    const refused = request({ order: { scope: 'process', firedAt: 20, arrival: 1 },
      commit: () => ({ kind: 'reject', reason: 'confirmed-invalid' }) })
    queue.submit('agent', 'invalid', refused); await flush()
    expect(refused.accept).not.toHaveBeenCalled()
    expect(refused.reject).toHaveBeenCalledExactlyOnceWith('confirmed-invalid')
    const older = request({ order: { scope: 'process', firedAt: 10, arrival: 2 } })
    queue.submit('agent', 'parent', older); await flush()
    expect(older.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it('rechecks an already-held equal-time child so its parent can recover', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    let readable = false
    const child = request({ order: { scope: 'process', firedAt: 10, arrival: 1 },
      inspect: async () => readable ? { kind: 'reject', reason: 'delegated' } : { kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' } })
    const parent = request({ order: { scope: 'process', firedAt: 10, arrival: 2 } })
    queue.submit('agent', 'child', child); await flush()
    queue.submit('agent', 'parent', parent); await flush()
    expect(parent.accept).not.toHaveBeenCalled()
    readable = true
    await vi.advanceTimersByTimeAsync(40)
    expect(child.reject).toHaveBeenCalledExactlyOnceWith('delegated')
    expect(parent.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it('keeps newer queued native evidence when an older or headerless duplicate arrives', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    let readable = false
    const b = request({ order: { scope: 'process', firedAt: 20, arrival: 1 },
      inspect: async () => readable ? { kind: 'accept', value: 'b20' } : { kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' } })
    const a = request({ order: { scope: 'process', firedAt: 15, arrival: 2 } })
    const oldB = request({ order: { scope: 'process', firedAt: 10, arrival: 3 } })
    const legacyB = request({ order: { scope: 'process', firedAt: undefined, arrival: 4 } })
    queue.submit('agent', 'b', b); await flush()
    queue.submit('agent', 'a', a); await flush()
    queue.submit('agent', 'b', oldB); queue.submit('agent', 'b', legacyB)
    await vi.advanceTimersByTimeAsync(20)
    expect(a.inspect).not.toHaveBeenCalled()
    expect(oldB.inspect).not.toHaveBeenCalled()
    expect(legacyB.inspect).not.toHaveBeenCalled()
    readable = true
    await vi.advanceTimersByTimeAsync(20)
    expect(b.accept).toHaveBeenCalledExactlyOnceWith('b20')
    expect(a.accept).not.toHaveBeenCalled()
    queue.close()
  })

  it.each([20, undefined])('refreshes stale authority for a same-delivery retry with timestamp %s', async firedAt => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions()
    let live = true
    const old = request({ order: { scope: 'process', firedAt, arrival: 1 }, current: () => live,
      inspect: async () => ({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' }) })
    queue.submit('agent', 'session', old); await flush()
    live = false
    const fresh = request({ order: { scope: 'process', firedAt, arrival: 2 } })
    queue.submit('agent', 'session', fresh); await flush()
    expect(fresh.accept).toHaveBeenCalledOnce()
    expect(old.accept).not.toHaveBeenCalled()
    queue.close()
  })

  it('never selects known-older intent through a headerless candidate, and still drains verified children', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    let readable = false
    const inspect = async (): Promise<AdmissionDecision<string>> => readable
      ? { kind: 'reject', reason: 'delegated' } : { kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' }
    const b = request({ order: { scope: 'process', firedAt: 20, arrival: 1 }, inspect })
    const legacy = request({ order: { scope: 'process', firedAt: undefined, arrival: 2 }, inspect })
    const a = request({ order: { scope: 'process', firedAt: 10, arrival: 3 } })
    queue.submit('agent', 'b', b); await flush()
    queue.submit('agent', 'legacy', legacy); await flush()
    queue.submit('agent', 'a', a); await flush()
    await vi.advanceTimersByTimeAsync(40)
    expect(a.inspect).not.toHaveBeenCalled()
    readable = true
    await vi.advanceTimersByTimeAsync(60)
    expect(b.reject).toHaveBeenCalledOnce()
    expect(legacy.reject).toHaveBeenCalledOnce()
    expect(a.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it('can finish rejecting an in-flight child before admitting its equal-time parent', async () => {
    const queue = createPendingAdmissions()
    let finish!: (answer: AdmissionDecision<string>) => void
    const child = request({ order: { scope: 'process', firedAt: 10, arrival: 1 },
      inspect: () => new Promise(resolve => { finish = resolve }) })
    const parent = request({ order: { scope: 'process', firedAt: 10, arrival: 2 } })
    queue.submit('agent', 'child', child)
    queue.submit('agent', 'parent', parent)
    finish({ kind: 'reject', reason: 'delegated' }); await flush(); await flush()
    expect(child.reject).toHaveBeenCalledExactlyOnceWith('delegated')
    expect(parent.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it.each(['same', 'different'])('scopes pending candidates and acceptance to a replacement process with a %s session id', async id => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions()
    let oldProcess = true
    const old = request({ order: { scope: 'old-process', firedAt: 100, arrival: 1 }, current: () => oldProcess,
      inspect: async () => ({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' }) })
    queue.submit('agent', 'old-session', old); await flush()
    oldProcess = false
    const replacement = request({ order: { scope: 'new-process', firedAt: 200, arrival: 2 } })
    queue.submit('agent', id === 'same' ? 'old-session' : 'new-session', replacement); await flush()
    expect(replacement.accept).toHaveBeenCalledOnce()
    expect(old.accept).not.toHaveBeenCalled()
    queue.close()
  })

  it('rejects older retries after the queue emptied and holds equal-time or unorderable conflicting intent', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    const b = request({ order: { scope: 'process', firedAt: 20, arrival: 2 } })
    queue.submit('agent', 'b', b); await flush()
    const older = request({ order: { scope: 'process', firedAt: 10, arrival: 3 } })
    queue.submit('agent', 'a', older); await flush()
    expect(older.reject).toHaveBeenCalledExactlyOnceWith('stale_hook')
    expect(older.accept).not.toHaveBeenCalled()
    const equal = request({ order: { scope: 'process', firedAt: 20, arrival: 4 } })
    queue.submit('agent', 'a', equal); await flush()
    expect(equal.held).toHaveBeenCalledWith(expect.objectContaining({ code: 'HOOK_ORDER_AMBIGUOUS', reason: expect.stringContaining('hook order') }))
    expect(equal.accept).not.toHaveBeenCalled()
    const noTimestamp = request({ order: { scope: 'process', firedAt: undefined, arrival: 5 } })
    queue.submit('agent', 'legacy', noTimestamp); await flush()
    await vi.advanceTimersByTimeAsync(20)
    expect(noTimestamp.held).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'HOOK_ORDER_UNTIMED', reason: expect.stringContaining('no native timestamp') }))
    queue.close()
  })

  it('does not promote an older delivery over newer pending intent, and holds equal-time candidates', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    const held = request({ order: { scope: 'process', firedAt: 20, arrival: 2 },
      inspect: async () => ({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'waiting' }) })
    queue.submit('agent', 'newer', held); await flush()
    const older = request({ order: { scope: 'process', firedAt: 10, arrival: 3 } })
    queue.submit('agent', 'older', older); await flush()
    expect(older.inspect).not.toHaveBeenCalled()
    const equal = request({ order: { scope: 'process', firedAt: 20, arrival: 4 } })
    queue.submit('agent', 'equal', equal); await flush()
    expect(equal.held).toHaveBeenCalledWith(expect.objectContaining({ code: 'HOOK_ORDER_AMBIGUOUS', reason: expect.stringContaining('hook order') }))
    expect(equal.accept).not.toHaveBeenCalled()
    // A fresh native hook disambiguates the intent and supersedes older candidates.
    const fresh = request({ order: { scope: 'process', firedAt: 30, arrival: 5 } })
    queue.submit('agent', 'newer', fresh); await flush()
    expect(fresh.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it('contains late async notifications without blocking reentrant admission or shutdown', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const queue = createPendingAdmissions()
    let reject!: (error: Error) => void
    const newer = request({ order: { scope: 'process', firedAt: 2, arrival: 2 } })
    const first = request({ order: { scope: 'process', firedAt: 1, arrival: 1 }, accept: () => {
      queue.submit('agent', 'newer', newer)
      return new Promise<void>((_, fail) => { reject = fail })
    } })
    queue.submit('agent', 'first', first); await flush(); await flush()
    expect(newer.accept).toHaveBeenCalledOnce()
    queue.close()
    reject(new Error('late attachment failed')); await flush()
    expect(warning).toHaveBeenCalledExactlyOnceWith('[hooks] pending admission callback failed', 'Error')
    expect(vi.getTimerCount()).toBe(0)
    warning.mockRestore()
  })

  it('keeps an unresolved parent behind a child and applies backpressure without eviction', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20, capacity: 2 })
    const parentInspect = vi.fn<PendingAdmission<string>['inspect']>()
      .mockResolvedValueOnce({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' })
      .mockResolvedValueOnce({ kind: 'accept', value: 'parent' })
    const parent = request({ inspect: parentInspect })
    expect(queue.submit('agent', 'parent', parent)).toBe(true); await flush()
    const childInspect = vi.fn<PendingAdmission<string>['inspect']>()
      .mockResolvedValueOnce({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' })
      .mockResolvedValueOnce({ kind: 'reject', reason: 'delegated' })
    const child = request({ inspect: childInspect })
    queue.submit('agent', 'child', child); await flush()
    const overflow = request()
    expect(queue.submit('agent', 'overflow', overflow)).toBe(false)
    expect(overflow.inspect).not.toHaveBeenCalled()
    // Repeating a delivery keeps its original place and timer without consuming another slot.
    expect(queue.submit('agent', 'child', child)).toBe('kept'); await flush(); await flush()
    await vi.advanceTimersByTimeAsync(20)
    expect(child.reject).toHaveBeenCalledExactlyOnceWith('delegated')
    expect(parent.accept).toHaveBeenCalledExactlyOnceWith('parent')
    expect(vi.getTimerCount()).toBe(0)
    queue.close()
  })

  it('pauses an in-flight older candidate and discards it only after verified newer acceptance', async () => {
    const queue = createPendingAdmissions()
    let finish!: (answer: AdmissionDecision<string>) => void
    const old = request({ inspect: () => new Promise(resolve => { finish = resolve }) })
    const newer = request()
    queue.submit('agent', 'old', old)
    queue.submit('agent', 'newer', newer)
    expect(newer.inspect).not.toHaveBeenCalled()
    finish({ kind: 'accept', value: 'old' }); await flush(); await flush()
    expect(old.accept).not.toHaveBeenCalled()
    expect(newer.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it('isolates a failed notification without repeating publication or losing a held retry', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const queue = createPendingAdmissions({ retryMs: 20 })
    const failure = () => { throw new Error('notification failed') }
    const accept = vi.fn(failure)
    queue.submit('accepted', 'session', request({ accept })); await flush()
    const inspect = vi.fn<PendingAdmission<string>['inspect']>()
      .mockResolvedValueOnce({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'accept', value: 'recovered' })
    const held = request({ inspect, held: failure })
    queue.submit('held', 'session', held); await flush()
    await vi.advanceTimersByTimeAsync(20)
    expect(held.accept).toHaveBeenCalledExactlyOnceWith('recovered')
    expect(accept).toHaveBeenCalledOnce()
    expect(warning).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    queue.close(); warning.mockRestore()
  })

  it('holds without publishing, logs a reason once, and automatically admits after recovery', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions()
    const inspect = vi.fn<PendingAdmission<string>['inspect']>()
      .mockResolvedValueOnce({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'store unavailable' })
      .mockResolvedValueOnce({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'store unavailable' })
      .mockResolvedValueOnce({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'waiting for its row' })
      .mockResolvedValueOnce({ kind: 'accept', value: 'own home' })
    const r = request({ inspect })
    queue.submit('agent', 'session', r); await flush()
    expect(r.accept).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(r.held).toHaveBeenCalledTimes(2)
    expect(r.accept).toHaveBeenCalledExactlyOnceWith('own home')
    expect(r.reject).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    queue.close()
  })

  it('rejects a verified child and keeps unexpected read failures pending', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions({ retryMs: 20 })
    const inspect = vi.fn<PendingAdmission<string>['inspect']>()
      .mockRejectedValueOnce(new Error('broken reader'))
      .mockResolvedValueOnce({ kind: 'reject', reason: 'delegated' })
    const r = request({ inspect })
    queue.submit('agent', 'session', r); await flush()
    expect(r.held).toHaveBeenCalledWith({ kind: 'hold', code: 'SOURCE_UNREADABLE', failure: 'Error', reason: 'The session source could not be read. broken reader' })
    await vi.advanceTimersByTimeAsync(20)
    expect(r.reject).toHaveBeenCalledExactlyOnceWith('delegated')
    expect(r.accept).not.toHaveBeenCalled()
    queue.close()
  })

  it('fences an old hook, a changed binding, and shutdown during the read', async () => {
    vi.useFakeTimers()
    for (const change of ['replace', 'binding', 'close'] as const) {
      const queue = createPendingAdmissions()
      let finish!: (value: AdmissionDecision<string>) => void
      let current = true
      const old = request({ current: () => current, inspect: () => new Promise(resolve => { finish = resolve }) })
      queue.submit('agent', 'session', old)
      const newer = request()
      if (change === 'replace') queue.submit('agent', 'session', newer)
      if (change === 'binding') current = false
      if (change === 'close') queue.close()
      finish({ kind: 'accept', value: 'stale' }); await flush()
      expect(old.accept).not.toHaveBeenCalled()
      expect(old.held).not.toHaveBeenCalled()
      if (change === 'replace') expect(newer.accept).toHaveBeenCalledOnce()
      queue.close()
    }
  })

  it('drops stale work before lookup and clears replaced or closed retry timers', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions()
    const stale = request({ current: () => false })
    queue.submit('stale', 'session', stale)
    expect(stale.inspect).not.toHaveBeenCalled()
    let active = true
    const held = request({ current: () => active, inspect: async () => ({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' }) })
    queue.submit('first', 'session', held); await flush()
    queue.submit('first', 'session', request()); await flush()
    expect(vi.getTimerCount()).toBe(0)
    queue.submit('first', 'session', held); await flush()
    active = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(vi.getTimerCount()).toBe(0)
    active = true
    queue.submit('first', 'session', held); await flush()
    queue.close()
    expect(vi.getTimerCount()).toBe(0)
    const after = request()
    queue.submit('after', 'session', after)
    expect(after.inspect).not.toHaveBeenCalled()
  })

  // The caller learns that the newer request's callbacks will never run: the kept job's end, whatever its reason, is the
  // delivery's end (hookServer.ts admissionJob).
  it('says when it keeps a delivery\'s older job in place of a newer request of it', async () => {
    vi.useFakeTimers()
    const queue = createPendingAdmissions()
    let live = true
    const held = request({ order: { scope: 'process', firedAt: 20, arrival: 1 }, current: () => live,
      inspect: async () => ({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' }) })
    expect(queue.submit('agent', 'd1', held)).toBe(true); await flush()
    const resent = [
      request({ order: { scope: 'process', firedAt: 20, arrival: 2 } }),
      request({ order: { scope: 'process', firedAt: 10, arrival: 3 } }),
      request({ order: { scope: 'process', firedAt: undefined, arrival: 4 } }),
    ]
    for (const each of resent) expect(queue.submit('agent', 'd1', each)).toBe('kept')
    await flush()
    for (const each of resent) expect(each.inspect).not.toHaveBeenCalled()
    // Replaced, not kept: the same time once the older job is no longer current, or a later one.
    live = false
    const fresh = request({ order: { scope: 'process', firedAt: 20, arrival: 5 },
      inspect: async () => ({ kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unreadable' }) })
    expect(queue.submit('agent', 'd1', fresh)).toBe(true); await flush()
    expect(fresh.held).toHaveBeenCalledOnce()
    const later = request({ order: { scope: 'process', firedAt: 30, arrival: 6 } })
    expect(queue.submit('agent', 'd1', later)).toBe(true); await flush()
    expect(later.accept).toHaveBeenCalledOnce()
    queue.close()
  })

  it("admits a new conversation's timed hook over a resumed row's untimed binding", async () => {
    const queue = createPendingAdmissions()
    const hook = request({ conversationId: 'new', binding: { id: 'old', at: null }, order: { scope: 'process', firedAt: 50, arrival: 1 } })
    queue.submit('agent', 'd1', hook); await flush()
    expect(hook.accept).toHaveBeenCalledOnce()
    expect(hook.held).not.toHaveBeenCalled()
    queue.close()
  })
})


it('retains distinct prompts for one conversation in order through source recovery', async () => {
  vi.useFakeTimers()
  const queue = createPendingAdmissions({ retryMs: 20 })
  let readable = false
  const accepted: string[] = []
  const first = request({ conversationId: 'conversation', binding: () => undefined,
    inspect: async () => { if (!readable) throw 'source unavailable'; return { kind: 'accept', value: 'first' } },
    accept: value => { accepted.push(value) } })
  const second = request({ conversationId: 'conversation', binding: () => ({ id: 'conversation', at: 1 }),
    inspect: async () => readable ? { kind: 'accept', value: 'second' } : { kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'source unavailable' },
    accept: value => { accepted.push(value) } })
  queue.submit('agent', 'delivery-one', first); await flush()
  queue.submit('agent', 'delivery-two', second); await flush()
  expect(accepted).toEqual([])
  expect(first.held).toHaveBeenCalledWith({ kind: 'hold', code: 'SOURCE_UNREADABLE', failure: 'string', reason: expect.stringContaining('Native evidence unavailable') })
  readable = true
  await vi.advanceTimersByTimeAsync(40)
  expect(accepted).toEqual(['first', 'second'])
  queue.close()
})


it('rotates conversation groups so a newer delegated candidate cannot starve two parent prompts', async () => {
  vi.useFakeTimers()
  const queue = createPendingAdmissions({ retryMs: 20 })
  let readable = false
  const accepted: string[] = []
  const a1 = request({ conversationId: 'parent', order: { scope: 'process', firedAt: 10, arrival: 1 },
    inspect: async () => readable ? { kind: 'accept', value: 'a1' } : { kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unavailable' }, accept: value => { accepted.push(value) } })
  const a2 = request({ conversationId: 'parent', order: { scope: 'process', firedAt: 20, arrival: 2 },
    accept: () => { accepted.push('a2') } })
  const b = request({ conversationId: 'child', order: { scope: 'process', firedAt: 20, arrival: 3 },
    inspect: async () => readable ? { kind: 'reject', reason: 'delegated' } : { kind: 'hold', code: 'SOURCE_UNREADABLE', reason: 'unavailable' } })
  queue.submit('agent', 'a1', a1); await flush()
  queue.submit('agent', 'a2', a2); await flush()
  queue.submit('agent', 'b', b); await flush()
  readable = true
  await vi.advanceTimersByTimeAsync(100)
  expect(b.reject).toHaveBeenCalledExactlyOnceWith('delegated')
  expect(accepted).toEqual(['a1', 'a2'])
  queue.close()
})
