// How many voice streams and uploads one account has running at once, counted across pods (#6105).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
vi.mock('../utils/logger.js', () => ({ logger: log }))

import { FakeSlotStore } from './voiceSlots.test-support.js'

type Pod = typeof import('./voiceSlots.js')
type Release = () => void

let store: FakeSlotStore
/** A process of its own: a fresh copy of the module, on the one shared store unless told otherwise. */
async function pod(shared: FakeSlotStore | null = store): Promise<Pod> {
  vi.resetModules()
  const module = await import('./voiceSlots.js')
  module.useSharedVoiceSlots(shared)
  return module
}
/** Takes [n] slots, each of which must be given. */
async function take(on: Pod, n: number, user = 'ken'): Promise<Release[]> {
  const releases: Release[] = []
  for (let i = 0; i < n; i++) {
    const release = await on.takeVoiceSlot(user)
    expect(release, `slot ${i + 1}`).not.toBeNull()
    releases.push(release!)
  }
  return releases
}
const logged = (level: 'info' | 'warn') => log[level].mock.calls.filter(([line]) => String(line).startsWith('[voice-slots]'))

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T12:00:00.000Z') })
  vi.clearAllMocks()
  store = new FakeSlotStore()
})
afterEach(() => { vi.useRealTimers() })

describe('voice slots', () => {
  it('gives an account 10 at once over two pods, one more when one of them ends, and another account its own', async () => {
    const [a, b] = [await pod(), await pod()]
    const held = [...await take(a, 6), ...await take(b, 4)]
    expect(await a.takeVoiceSlot('ken')).toBeNull()
    expect(await b.takeVoiceSlot('ken')).toBeNull()
    await take(a, 1, 'dee')
    held[9]!()
    await take(a, 1)
    expect(await b.takeVoiceSlot('ken')).toBeNull()
  })

  it('gives the last one to only one of two asked at the same moment', async () => {
    const [a, b] = [await pod(), await pod()]
    await take(a, 9)
    const both = await Promise.all([a.takeVoiceSlot('ken'), b.takeVoiceSlot('ken')])
    expect(both.filter(Boolean)).toHaveLength(1)
  })

  it('gives a slot back once, however often it is released', async () => {
    const on = await pod()
    const [first] = await take(on, 10)
    first!()
    first!()
    await take(on, 1)
    expect(await on.takeVoiceSlot('ken')).toBeNull()
  })

  it('holds a running one past 30 s, and frees a dead pod\'s after 30 s', async () => {
    const [dead, live] = [await pod(), await pod()]
    await take(dead, 6)
    // The pod dies: nothing of its own runs again.
    vi.clearAllTimers()
    await take(live, 4)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(await live.takeVoiceSlot('ken')).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(store.held('ken')).toBe(4)
    await take(live, 6)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(store.held('ken')).toBe(10)
  })

  it('leaves no timer once released', async () => {
    const held = await take(await pod(), 3)
    expect(vi.getTimerCount()).toBe(3)
    for (const release of held) release()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('with no shared store, counts in this process', async () => {
    const on = await pod(null)
    const [first] = await take(on, 10)
    expect(await on.takeVoiceSlot('ken')).toBeNull()
    first!()
    await take(on, 1)
  })

  it('while the store fails, serves 10 per process, and says so once each way', async () => {
    const [a, b] = [await pod(), await pod()]
    store.down = true
    const held = await take(a, 10)
    expect(await a.takeVoiceSlot('ken')).toBeNull()
    await take(b, 1)
    held[0]!()
    await take(a, 1)
    // One line a pod.
    expect(logged('warn')).toHaveLength(2)
    expect(logged('info')).toHaveLength(0)
    // Back: each running one is put in the shared count by its next renewal.
    store.down = false
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.held('ken')).toBe(11)
    expect(await b.takeVoiceSlot('ken')).toBeNull()
    expect(logged('warn')).toHaveLength(2)
    expect(logged('info')).toHaveLength(2)
  })

  it('keeps this process\'s count right when the store fails while some are running', async () => {
    const on = await pod()
    const held = await take(on, 7)
    store.down = true
    // A release and renewals that fail are nobody's error.
    held[0]!()
    await vi.advanceTimersByTimeAsync(40_000)
    await take(on, 4)
    expect(await on.takeVoiceSlot('ken')).toBeNull()
    store.down = false
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.held('ken')).toBe(10)
  })
})
