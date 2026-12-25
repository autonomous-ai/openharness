import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LINK_PROBE_AFTER_MS, LINK_PROBE_ASK_MS, LINK_PROBE_WAIT_MS, LinkProbe } from './linkProbe.js'

// #6191: a link whose TURN allocation was gone took ICE about 30 s to give up on, with every ask going into it
// meanwhile. An idle terminal sends nothing either, so silence alone says nothing: the link is asked.
describe('a quiet link is asked, not guessed', () => {
  let sent: number[]
  let quiet: number[]
  let answering: boolean
  let probe: LinkProbe
  const start = Date.parse('2026-12-25T03:00:00Z')
  const at = (): number => Date.now() - start

  beforeEach(() => {
    vi.useFakeTimers({ now: start })
    sent = []
    quiet = []
    answering = true
    probe = new LinkProbe({
      // The peer's echo is a byte heard, 40 ms later.
      send: () => { sent.push(at()); if (answering) setTimeout(() => probe.heard(), 40) },
      onQuiet: () => { quiet.push(at()) },
    })
  })
  afterEach(() => { probe.stop(); vi.useRealTimers() })

  it('the times are 2 s after a key with nothing back or 10 s of silence, then 6 s for the answer', () => {
    expect([LINK_PROBE_ASK_MS, LINK_PROBE_AFTER_MS, LINK_PROBE_WAIT_MS]).toEqual([2_000, 10_000, 6_000])
  })

  it('a silent terminal on a live link is left alone for minutes: one probe every 10 s, each answered', async () => {
    probe.start()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(quiet).toEqual([])
    expect(sent).toHaveLength(29)
  })

  it('a key with nothing back is asked after at 2 s, and a dead link is quiet 8 s after the key', async () => {
    answering = false
    probe.start()
    await vi.advanceTimersByTimeAsync(1_000)
    probe.asked()
    await vi.advanceTimersByTimeAsync(1_500)
    probe.asked() // typing on does not put it off
    await vi.advanceTimersByTimeAsync(500)
    expect(sent).toEqual([3_000])
    await vi.advanceTimersByTimeAsync(5_999)
    expect(quiet).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(quiet).toEqual([9_000])
  })

  it('a key that brings anything back is no question any more', async () => {
    probe.start()
    const typing = setInterval(() => { probe.asked(); setTimeout(() => probe.heard(), 30) }, 700)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual([])
    clearInterval(typing)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(sent).toEqual([])
  })

  it('a key that shows nothing (a password) costs one probe, which the link answers', async () => {
    probe.start()
    probe.asked()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(sent).toEqual([2_000])
    expect(quiet).toEqual([])
  })

  it('a key on a link nobody watches arms nothing', () => {
    probe.asked()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a link that carries bytes is sent no probe', async () => {
    probe.start()
    const busy = setInterval(() => probe.heard(), 500)
    await vi.advanceTimersByTimeAsync(60_000)
    clearInterval(busy)
    expect(sent).toEqual([])
    expect(quiet).toEqual([])
  })

  it('a link that stops answering is quiet 16 s after its last byte when nobody types', async () => {
    probe.start()
    await vi.advanceTimersByTimeAsync(1_700)
    probe.heard() // the last byte, at 1.7 s
    answering = false
    await vi.advanceTimersByTimeAsync(15_999)
    expect(sent).toEqual([11_700])
    expect(quiet).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(quiet).toEqual([17_700])
  })

  it('says when its probe went out, so the verdict can be weighed against the relay', async () => {
    const asked: number[] = []
    probe.stop()
    probe = new LinkProbe({ send: () => {}, onProbe: () => asked.push(at()), onQuiet: (probedAt) => quiet.push(probedAt - start) })
    probe.start()
    await vi.advanceTimersByTimeAsync(16_000)
    expect(asked).toEqual([10_000, 16_000])
    expect(quiet).toEqual([10_000])
  })

  it('a link left where it is goes on being asked', async () => {
    answering = false
    probe.start()
    await vi.advanceTimersByTimeAsync(28_000)
    expect(quiet).toEqual([16_000, 22_000, 28_000])
  })

  it('after a sleep the first thing is one probe, not a verdict on the silence slept through', async () => {
    answering = false // asleep, nothing is heard
    probe.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sent).toEqual([10_000])
    // The lid closes with the probe out. Node's clocks keep counting: its timer fires at the first turn after the wake.
    vi.setSystemTime(start + 40 * 60_000)
    answering = true
    await vi.advanceTimersByTimeAsync(6_000)
    expect(quiet).toEqual([])
    expect(sent).toEqual([10_000, 40 * 60_000 + 6_000])
    // A link that did not come back with the computer is quiet 6 s after that probe.
    answering = false
    await vi.advanceTimersByTimeAsync(10_040 + 6_000)
    expect(quiet).toHaveLength(1)
  })

  it('stopped, it holds no timer and says nothing', async () => {
    answering = false
    probe.start()
    await vi.advanceTimersByTimeAsync(11_000)
    probe.stop()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(quiet).toEqual([])
    expect(sent).toEqual([10_000])
  })

  it('the silence before it was started is not counted', async () => {
    await vi.advanceTimersByTimeAsync(60_000)
    probe.start()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual([70_000])
  })
})
