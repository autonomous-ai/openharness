import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEngineLinks } from './engineLinks.js'

afterEach(() => vi.useRealTimers())

describe('engine worker links', () => {
  it('is ready at once for a linked worker, and for an engine with none', async () => {
    const links = createEngineLinks()
    links.connected('engine-codex')
    expect(await links.ready('codex', 10_000)).toBe(true)
    expect(await links.ready('cursor', 10_000)).toBe(true)
  })

  it('waits for the worker to link again, or for its bound, whichever comes first', async () => {
    vi.useFakeTimers()
    const links = createEngineLinks()
    links.connected('engine-codex'); links.disconnected('engine-codex')
    const woken = vi.fn(), timed = vi.fn()
    void links.ready('codex', 10_000).then(woken)
    void links.ready('claude', 10_000).then(timed)
    void links.ready('codex', 10_000).then(woken)
    links.connected('engine-codex')
    await vi.advanceTimersByTimeAsync(0)
    expect(woken).toHaveBeenCalledTimes(2)
    expect(woken).toHaveBeenCalledWith(true)
    expect(timed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(timed).toHaveBeenCalledExactlyOnceWith(false)
    // A worker linking with nobody waiting wakes nothing.
    links.connected('engine-claude')
  })

  it('counts the links an engine worker lost, a replaced one too, and none for a first link or another engine', () => {
    const links = createEngineLinks()
    expect(links.lost('codex')).toBe(0)
    links.connected('engine-codex')
    expect(links.lost('codex')).toBe(0)
    links.disconnected('engine-codex')
    expect(links.lost('codex')).toBe(1)
    links.connected('engine-codex')
    expect(links.lost('codex')).toBe(1)
    // A newer connection in place of a live one: the old one's answers are gone, and no disconnect is said.
    links.connected('engine-codex')
    expect(links.lost('codex')).toBe(2)
    links.disconnected('engine-others')
    expect(links.lost('claude')).toBe(0)
    expect(links.lost('cursor')).toBe(0)
  })
})
