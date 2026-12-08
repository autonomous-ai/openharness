import { describe, expect, it } from 'vitest'
import { Inbox } from './inbox.js'

/** A fake clock: `advance` runs each timer that falls due, and `pending` counts those still set. */
function setup() {
  let clock = 0
  const timers: Array<{ at: number; run: () => void; on: boolean }> = []
  const inbox = new Inbox({
    now: () => clock,
    after: (ms, run) => {
      const timer = { at: clock + ms, run, on: true }
      timers.push(timer)
      return () => { timer.on = false }
    },
  })
  const advance = (ms: number): void => {
    clock += ms
    for (const timer of timers) if (timer.on && timer.at <= clock) { timer.on = false; timer.run() }
  }
  const pending = (): number => timers.filter((timer) => timer.on).length
  return { inbox, advance, pending }
}

/** The promise's answer, read after the work it started has run; `undefined` while it waits. */
function track<T>(answer: Promise<T>) {
  const state: { value?: T } = {}
  void answer.then((value) => { state.value = value })
  return state
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A session whose poll ran its 25 s and closed just now. */
function polledOnce(t: ReturnType<typeof setup>, sessionId: string): void {
  void t.inbox.poll(`first-${sessionId}`, sessionId)
  t.advance(25_000)
}

describe('Inbox', () => {
  it('a poll is held 25 s and then answers {}', async () => {
    const t = setup()
    const poll = track(t.inbox.poll('p1', 's1'))
    t.advance(24_999)
    await settle()
    expect(poll.value).toBeUndefined()
    t.advance(1)
    await settle()
    expect(poll.value).toEqual({})
    expect(t.pending()).toBe(0)
  })

  it('a newer poll answers the older {}', async () => {
    const t = setup()
    const older = track(t.inbox.poll('p1', 's1'))
    const other = track(t.inbox.poll('p2', 's2'))
    const newer = track(t.inbox.poll('p3', 's1'))
    await settle()
    expect(older.value).toEqual({})
    // Held, not answered at once: the mod would ask again at once.
    expect(newer.value).toBeUndefined()
    expect(other.value).toBeUndefined()
    expect(t.pending()).toBe(2)
    // The core tells the older one gone too; the newer one stays held, and no session's open poll closed.
    expect(t.inbox.gone('p1')).toBeUndefined()
    await settle()
    expect(newer.value).toBeUndefined()
    t.advance(25_000)
    await settle()
    expect(newer.value).toEqual({})
  })

  it('gone ends the poll and names its session; one it finds no open poll for names none', async () => {
    const t = setup()
    const poll = track(t.inbox.poll('p1', 's1'))
    const other = track(t.inbox.poll('p2', 's2'))
    expect(t.inbox.gone('p1')).toBe('s1')
    expect(t.inbox.gone('never-opened')).toBeUndefined()
    await settle()
    expect(poll.value).toEqual({})
    expect(other.value).toBeUndefined()
    expect(t.pending()).toBe(1)
  })

  it('a transcript answers the open poll and deliver is taken', async () => {
    const t = setup()
    const poll = track(t.inbox.poll('p1', 's1'))
    const other = track(t.inbox.poll('p2', 's2'))
    expect(await t.inbox.deliver('s1', 'run the tests')).toBe('taken')
    await settle()
    expect(poll.value).toEqual({ text: 'run the tests' })
    expect(other.value).toBeUndefined()
    expect(t.pending()).toBe(1)
    // The mod opens its next poll at once.
    expect(t.inbox.ready('s1')).toBe(true)
  })

  it('a transcript waits for the poll that opens within 5 s', async () => {
    const t = setup()
    polledOnce(t, 's1')
    const sent = track(t.inbox.deliver('s1', 'hello'))
    t.advance(4_999)
    await settle()
    expect(sent.value).toBeUndefined()
    const next = track(t.inbox.poll('p2', 's1'))
    await settle()
    expect(next.value).toEqual({ text: 'hello' })
    expect(sent.value).toBe('taken')
    expect(t.pending()).toBe(0)
    // Taken once: the poll after it is held.
    const after = track(t.inbox.poll('p3', 's1'))
    await settle()
    expect(after.value).toBeUndefined()
  })

  it('no poll in 5 s is missed and the transcript is dropped', async () => {
    const t = setup()
    polledOnce(t, 's1')
    const sent = track(t.inbox.deliver('s1', 'hello'))
    t.advance(5_000)
    await settle()
    expect(sent.value).toBe('missed')
    const late = track(t.inbox.poll('p2', 's1'))
    await settle()
    expect(late.value).toBeUndefined()
  })

  it('a gone that comes before its own poll answers it {} at once, and it takes no transcript; the last 16 are kept', async () => {
    const t = setup()
    polledOnce(t, 's1')
    const sent = track(t.inbox.deliver('s1', 'hello'))
    t.inbox.gone('p2')
    const early = track(t.inbox.poll('p2', 's1'))
    await settle()
    expect(early.value).toEqual({})
    // The transcript waits for a poll whose client is there.
    expect(sent.value).toBeUndefined()
    const next = track(t.inbox.poll('p3', 's1'))
    await settle()
    expect(next.value).toEqual({ text: 'hello' })
    expect(t.pending()).toBe(0)
    for (let i = 0; i <= 16; i++) t.inbox.gone(`g${i}`)
    const kept = track(t.inbox.poll('g16', 's2'))
    // The oldest went: its poll is held.
    const forgotten = track(t.inbox.poll('g0', 's3'))
    await settle()
    expect(kept.value).toEqual({})
    expect(forgotten.value).toBeUndefined()
  })

  // The mod opens its next poll within a second of one closing. Counted ready for 35 s, a mod waiting out its minute
  // after a refused poll was offered words that then waited 5 s and were lost (Diego, CLI 0.6.90).
  it('ready: open, closed 4,999 ms ago, not closed 5 s ago, never polled', () => {
    const t = setup()
    void t.inbox.poll('p1', 's1')
    expect(t.inbox.ready('s1')).toBe(true)
    t.advance(25_000)
    t.advance(4_999)
    expect(t.inbox.ready('s1')).toBe(true)
    t.advance(1)
    expect(t.inbox.ready('s1')).toBe(false)
    expect(t.inbox.ready('never')).toBe(false)
  })

  // On Windows the mod's follower first proves the daemon by the process table, once a minute (deviceClaude/inbox.ts):
  // `harness-pty ps`, up to 3 s, between one poll and the next. A healthy mod is not refused meanwhile.
  it('words said 3 s after a poll closed wait for the next poll, which takes them', async () => {
    const t = setup()
    polledOnce(t, 's1')
    t.advance(3_000)
    const sent = track(t.inbox.deliver('s1', 'hello'))
    await settle()
    expect(sent.value).toBeUndefined()
    t.advance(500)
    expect(await t.inbox.poll('p2', 's1')).toEqual({ text: 'hello' })
    await settle()
    expect(sent.value).toBe('taken')
  })

  it('a transcript for a session whose poll closed 5 s ago is missed at once, without waiting', async () => {
    const t = setup()
    polledOnce(t, 's1')
    t.advance(5_000)
    const sent = track(t.inbox.deliver('s1', 'hello'))
    await settle()
    expect(sent.value).toBe('missed')
    expect(t.pending()).toBe(0)
  })

  it('a session never polled is missed at once, without waiting', async () => {
    const t = setup()
    const sent = track(t.inbox.deliver('never', 'hello'))
    await settle()
    expect(sent.value).toBe('missed')
    expect(t.pending()).toBe(0)
  })

  it('a second transcript while one waits is busy', async () => {
    const t = setup()
    polledOnce(t, 's1')
    const first = track(t.inbox.deliver('s1', 'one'))
    const second = track(t.inbox.deliver('s1', 'two'))
    await settle()
    expect(second.value).toBe('busy')
    const next = track(t.inbox.poll('p2', 's1'))
    await settle()
    expect(next.value).toEqual({ text: 'one' })
    expect(first.value).toBe('taken')
  })

  it('keeps at most 256 closed-poll times and drops those 5 s old', () => {
    const t = setup()
    const closeSession = (i: number): void => {
      void t.inbox.poll(`p${i}`, `s${i}`)
      t.inbox.gone(`p${i}`)
    }
    for (let i = 0; i < 256; i++) closeSession(i)
    expect(t.inbox.ready('s0')).toBe(true)
    // s0 closes again and is the newest: the next one in takes the place of s1, the oldest.
    closeSession(0)
    closeSession(256)
    expect(t.inbox.ready('s0')).toBe(true)
    expect(t.inbox.ready('s1')).toBe(false)
    expect(t.inbox.ready('s2')).toBe(true)
    expect(t.inbox.ready('s256')).toBe(true)
    t.advance(5_000)
    expect(t.inbox.ready('s256')).toBe(false)
  })

  it('onPoll hears each held poll once, with its session id, before poll() returns; its stop ends it', () => {
    const t = setup()
    const heard: string[] = []
    const stop = t.inbox.onPoll((id) => heard.push(id))
    void t.inbox.poll('p1', 's1')
    expect(heard).toEqual(['s1'])
    void t.inbox.poll('p2', 's1')
    expect(heard).toEqual(['s1', 's1'])
    stop()
    void t.inbox.poll('p3', 's2')
    expect(heard).toEqual(['s1', 's1'])
  })

  it('a deliver inside the listener is taken by that very poll', async () => {
    const t = setup()
    const taken: string[] = []
    t.inbox.onPoll((id) => { void t.inbox.deliver(id, 'hello').then((d) => taken.push(d)) })
    const poll = track(t.inbox.poll('p1', 's1'))
    await settle()
    expect(poll.value).toEqual({ text: 'hello' })
    expect(taken).toEqual(['taken'])
    expect(t.pending()).toBe(0)
  })

  it('a listener that throws harms neither the poll nor the next listener', async () => {
    const t = setup()
    const heard: string[] = []
    t.inbox.onPoll(() => { throw new Error('boom') })
    t.inbox.onPoll((id) => heard.push(id))
    const poll = track(t.inbox.poll('p1', 's1'))
    expect(heard).toEqual(['s1'])
    expect(t.inbox.ready('s1')).toBe(true)
    t.advance(25_000)
    await settle()
    expect(poll.value).toEqual({})
  })

  it('a poll answered at once is not heard: an early gone, a waiting transcript', () => {
    const t = setup()
    const heard: string[] = []
    t.inbox.onPoll((id) => heard.push(id))
    t.inbox.gone('p1')
    void t.inbox.poll('p1', 's1')
    polledOnce(t, 's2')
    heard.length = 0
    void t.inbox.deliver('s2', 'waiting')
    void t.inbox.poll('p2', 's2')
    expect(heard).toEqual([])
  })

  it('closeAll answers every poll {} and every waiting transcript missed, and leaves no timer', async () => {
    const t = setup()
    polledOnce(t, 's3')
    const a = track(t.inbox.poll('p1', 's1'))
    const b = track(t.inbox.poll('p2', 's2'))
    const sent = track(t.inbox.deliver('s3', 'hello'))
    t.inbox.closeAll()
    await settle()
    expect(a.value).toEqual({})
    expect(b.value).toEqual({})
    expect(sent.value).toBe('missed')
    expect(t.pending()).toBe(0)
    // The core that held them is gone, and the mod waits 60 s after a failed poll: none is ready.
    expect(t.inbox.ready('s1')).toBe(false)
    expect(t.inbox.ready('s3')).toBe(false)
    const next = track(t.inbox.poll('p3', 's3'))
    await settle()
    expect(next.value).toBeUndefined()
  })

  // A press on a card of a session whose mod has not asked yet, as right after the devices started, waits for its poll
  // (observed.ts routeSoon).
  describe('polled', () => {
    it('answers true as that session\'s poll is held, not another\'s, and leaves no timer of its own', async () => {
      const t = setup()
      const waited = track(t.inbox.polled('s1', 5_000))
      void t.inbox.poll('p1', 's2')
      t.advance(4_999)
      await settle()
      expect(waited.value).toBeUndefined()
      void t.inbox.poll('p2', 's1')
      await settle()
      expect(waited.value).toBe(true)
      // The two polls' holds alone.
      expect(t.pending()).toBe(2)
    })

    it('answers true at once while the session is ready', async () => {
      const t = setup()
      polledOnce(t, 's1')
      const waited = track(t.inbox.polled('s1', 5_000))
      await settle()
      expect(waited.value).toBe(true)
      expect(t.pending()).toBe(0)
    })

    it('answers false once its time passed with no poll, and a later poll changes nothing', async () => {
      const t = setup()
      const waited = track(t.inbox.polled('s1', 5_000))
      t.advance(5_000)
      await settle()
      expect(waited.value).toBe(false)
      void t.inbox.poll('p1', 's1')
      await settle()
      expect(waited.value).toBe(false)
      expect(t.pending()).toBe(1)
    })

    // The devices' stop clears every timer before it closes the inbox (devices.ts stop): a wait left to its timer would
    // never be answered, and its press would hold its card's claim. The core gone, no poll comes back soon either.
    it('closeAll answers false, and leaves no timer nor listener', async () => {
      const t = setup()
      const waited = track(t.inbox.polled('s1', 5_000))
      t.inbox.closeAll()
      await settle()
      expect(waited.value).toBe(false)
      expect(t.pending()).toBe(0)
      void t.inbox.poll('p1', 's1')
      await settle()
      expect(waited.value).toBe(false)
    })
  })
})
