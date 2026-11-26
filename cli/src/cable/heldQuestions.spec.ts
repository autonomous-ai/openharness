import { describe, expect, it } from 'vitest'
import type { HeldQuestion, QuestionHold } from '../core/api.js'
import { HELD_QUESTION_BOUNDS } from '../core/deviceHookCalls.js'
import { HELD_QUESTION_MS, HeldQuestions, type HeldEvent } from './heldQuestions.js'

/**
 * A fake clock: `advance` runs each timer that falls due, and `pending` counts those still set. `unplug` and `plug` stand
 * for a Max's cable session leaving and coming; ids come out `held:u1`, `held:u2`, … in order. `events` is what one
 * listener, added first, heard: `open <id>` and `close <id> <reason>`.
 */
function setup(options: { max?: boolean } = {}) {
  let clock = 0
  let max = options.max ?? true
  let ids = 0
  const timers: Array<{ at: number; run: () => void; on: boolean }> = []
  const store = new HeldQuestions({
    now: () => clock,
    after: (ms, run) => {
      const timer = { at: clock + ms, run, on: true }
      timers.push(timer)
      return () => { timer.on = false }
    },
    uuid: () => `u${++ids}`,
    maxLinked: () => max,
  })
  const advance = (ms: number): void => {
    clock += ms
    for (const timer of timers) if (timer.on && timer.at <= clock) { timer.on = false; timer.run() }
  }
  const pending = (): number => timers.filter((timer) => timer.on).length
  const events: string[] = []
  store.listen((event) => { events.push(said(event)) })
  return { store, advance, pending, events, unplug: () => { max = false }, plug: () => { max = true } }
}

const said = (event: HeldEvent): string =>
  event.kind === 'open' ? `open ${event.entry.id}` : `close ${event.entry.id} ${event.reason}`

/** The promise's answer, read after the work it started has run; `undefined` while it waits. */
function track<T>(answer: Promise<T>) {
  const state: { value?: T } = {}
  void answer.then((value) => { state.value = value })
  return state
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

const DATABASE: HeldQuestion = {
  question: 'Which database for the tests?',
  header: 'Database',
  options: [{ label: 'SQLite' }, { label: 'Postgres', description: 'The one production runs' }],
  multiSelect: false,
}
const RUNNER: HeldQuestion = {
  question: 'Which test runner?',
  options: [{ label: 'vitest' }, { label: 'jest' }],
  multiSelect: false,
}

/** Claude Code's AskUserQuestion of one session, as the core forwards it; its hold id names the session. */
const asked = (sessionId: string, questions: HeldQuestion[] = [DATABASE], holdId = `hold-${sessionId}`): QuestionHold =>
  ({ holdId, engine: 'claude', sessionId, cwd: '/work/api', questions })

describe('HeldQuestions', () => {
  it('waits for the hook client the 600 s it waits itself', () => {
    expect(HELD_QUESTION_MS).toBe(600_000)
  })

  it('with no Max linked a hold is off at once: nothing opens and no timer is set', async () => {
    const t = setup({ max: false })
    const hold = track(t.store.hold(asked('s1')))
    await settle()
    expect(hold.value).toEqual({ off: true })
    expect(t.events).toEqual([])
    expect(t.store.open()).toEqual([])
    expect(t.store.bySession('s1')).toBeUndefined()
    expect(t.pending()).toBe(0)
  })

  it('with a Max a hold opens under its own id, found by id, by session and in the open list', async () => {
    const t = setup()
    t.advance(1_234)
    const hold = track(t.store.hold(asked('s1', [DATABASE, RUNNER])))
    await settle()
    expect(hold.value).toBeUndefined()
    const entry = {
      id: 'held:u1', holdId: 'hold-s1', engine: 'claude', sessionId: 's1', cwd: '/work/api', questions: [DATABASE, RUNNER],
      openedAt: 1_234,
    }
    expect(t.store.get('held:u1')).toEqual(entry)
    expect(t.store.bySession('s1')).toEqual(entry)
    expect(t.store.open()).toEqual([entry])
    expect(t.events).toEqual(['open held:u1'])
    expect(t.pending()).toBe(1)
    // A hold with no folder has none, rather than one set to undefined.
    void t.store.hold({ holdId: 'hold-s2', engine: 'claude', sessionId: 's2', questions: [DATABASE] })
    expect(Object.hasOwn(t.store.bySession('s2')!, 'cwd')).toBe(false)
  })

  it('a hold with no question is off at once: there is nothing for the Max to ask', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1', [])))
    await settle()
    expect(hold.value).toEqual({ off: true })
    expect(t.events).toEqual([])
    expect(t.pending()).toBe(0)
  })

  it('an answer from the Max resolves the hold with its answers and closes it answeredOnDevice', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1', [DATABASE, RUNNER])))
    const other = track(t.store.hold(asked('s2')))
    // Words that match no option are the person's own answer, taken as they are.
    expect(t.store.answer('held:u1', ['SQLite', 'whichever is faster'])).toBe(true)
    await settle()
    expect(hold.value).toEqual({ answers: ['SQLite', 'whichever is faster'] })
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 answeredOnDevice'])
    expect(t.store.get('held:u1')).toBeUndefined()
    expect(t.store.bySession('s1')).toBeUndefined()
    expect(t.store.open().map((entry) => entry.id)).toEqual(['held:u2'])
    expect(other.value).toBeUndefined()
    // Its timer went with it: the other's alone is left, and its 600 s close nothing more of this one.
    expect(t.pending()).toBe(1)
    expect(t.store.answer('held:u1', ['Postgres', 'jest'])).toBe(false)
    t.advance(HELD_QUESTION_MS)
    await settle()
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 answeredOnDevice', 'close held:u2 timedOut'])
  })

  it('an answer is refused for an unknown id, a wrong count, an empty answer or one past the bound, and the hold stays open', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1', [DATABASE, RUNNER])))
    expect(t.store.answer('held:nobody', ['SQLite', 'vitest'])).toBe(false)
    // The core's id for the HTTP hold is not the Max's id for the question.
    expect(t.store.answer('hold-s1', ['SQLite', 'vitest'])).toBe(false)
    expect(t.store.answer('held:u1', ['SQLite'])).toBe(false)
    expect(t.store.answer('held:u1', ['SQLite', 'vitest', 'jest'])).toBe(false)
    expect(t.store.answer('held:u1', [])).toBe(false)
    expect(t.store.answer('held:u1', ['SQLite', ''])).toBe(false)
    // Spaces alone say nothing Claude could act on.
    expect(t.store.answer('held:u1', ['  \n', 'vitest'])).toBe(false)
    expect(t.store.answer('held:u1', ['SQLite', 'x'.repeat(HELD_QUESTION_BOUNDS.answer + 1)])).toBe(false)
    // A frame from the device is not trusted to be what its type says.
    expect(t.store.answer('held:u1', ['SQLite', 42 as unknown as string])).toBe(false)
    expect(t.store.answer('held:u1', 'SQLite' as unknown as string[])).toBe(false)
    await settle()
    expect(hold.value).toBeUndefined()
    expect(t.events).toEqual(['open held:u1'])
    expect(t.store.get('held:u1')).toBeDefined()
    // The bound is the core's, counted as it counts: an answer of exactly that length is taken.
    expect(t.store.answer('held:u1', ['SQLite', 'x'.repeat(HELD_QUESTION_BOUNDS.answer)])).toBe(true)
    await settle()
    expect(hold.value).toEqual({ answers: ['SQLite', 'x'.repeat(HELD_QUESTION_BOUNDS.answer)] })
  })

  it('answered in the app closes that session\'s hold answeredInApp and lets its ask go off', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1')))
    const other = track(t.store.hold(asked('s2')))
    t.store.answered('s1')
    await settle()
    expect(hold.value).toEqual({ off: true })
    expect(other.value).toBeUndefined()
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 answeredInApp'])
    expect(t.store.bySession('s1')).toBeUndefined()
    expect(t.pending()).toBe(1)
    // A Max answer that comes after it finds nothing to answer.
    expect(t.store.answer('held:u1', ['SQLite'])).toBe(false)
  })

  it('answered after the Max answered does nothing: Claude Code reports every answer, the Max\'s too', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1')))
    expect(t.store.answer('held:u1', ['SQLite'])).toBe(true)
    t.store.answered('s1')
    t.store.answered('never-held')
    await settle()
    expect(hold.value).toEqual({ answers: ['SQLite'] })
    expect(t.events).toEqual(['open held:u1', 'close held:u1 answeredOnDevice'])
  })

  it('gone closes the hold whose client went, and does nothing for a hold id it does not hold', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1')))
    const other = track(t.store.hold(asked('s2')))
    t.store.gone('hold-s1')
    await settle()
    expect(hold.value).toEqual({ off: true })
    expect(other.value).toBeUndefined()
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 gone'])
    expect(t.store.get('held:u1')).toBeUndefined()
    expect(t.pending()).toBe(1)
    t.store.gone('hold-s1')
    t.store.gone('hold-never')
    // The Max's id is not the core's.
    t.store.gone('held:u2')
    await settle()
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 gone'])
    expect(t.store.get('held:u2')).toBeDefined()
  })

  it('a gone that comes before its own hold makes that hold off at once, never opened; the last 16 are kept', async () => {
    const t = setup()
    // The devices process handles a notice at once and a call a microtask later, so the two can come swapped.
    t.store.gone('hold-s1')
    const early = track(t.store.hold(asked('s1')))
    await settle()
    expect(early.value).toEqual({ off: true })
    expect(t.events).toEqual([])
    expect(t.pending()).toBe(0)
    // Used once: a later hold under the same id is held.
    void t.store.hold(asked('s1'))
    expect(t.events).toEqual(['open held:u1'])
    for (let i = 0; i <= 16; i++) t.store.gone(`g${i}`)
    const kept = track(t.store.hold(asked('s2', [DATABASE], 'g16')))
    // The oldest went: its hold opens.
    const forgotten = track(t.store.hold(asked('s3', [DATABASE], 'g0')))
    await settle()
    expect(kept.value).toEqual({ off: true })
    expect(forgotten.value).toBeUndefined()
    expect(t.events).toEqual(['open held:u1', 'open held:u2'])
  })

  it('a hold still open 600 s after it opened closes timedOut and its ask goes off', async () => {
    const t = setup()
    const hold = track(t.store.hold(asked('s1')))
    t.advance(HELD_QUESTION_MS - 1)
    await settle()
    expect(hold.value).toBeUndefined()
    expect(t.store.get('held:u1')).toBeDefined()
    t.advance(1)
    await settle()
    expect(hold.value).toEqual({ off: true })
    expect(t.events).toEqual(['open held:u1', 'close held:u1 timedOut'])
    expect(t.store.open()).toEqual([])
    expect(t.pending()).toBe(0)
  })

  it('a second hold of the same session replaces the first, whose ask goes off; other sessions keep theirs', async () => {
    const t = setup()
    const first = track(t.store.hold(asked('s1', [DATABASE], 'hold-a')))
    const other = track(t.store.hold(asked('s2')))
    t.advance(1_000)
    const second = track(t.store.hold(asked('s1', [RUNNER], 'hold-b')))
    await settle()
    expect(first.value).toEqual({ off: true })
    expect(second.value).toBeUndefined()
    expect(other.value).toBeUndefined()
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 replaced', 'open held:u3'])
    expect(t.store.bySession('s1')).toMatchObject({ id: 'held:u3', holdId: 'hold-b', questions: [RUNNER], openedAt: 1_000 })
    expect(t.store.get('held:u1')).toBeUndefined()
    // The first one's timer went with it; the second runs its own 600 s.
    expect(t.pending()).toBe(2)
    t.advance(HELD_QUESTION_MS - 1_000)
    await settle()
    expect(second.value).toBeUndefined()
    expect(t.store.bySession('s1')?.id).toBe('held:u3')
  })

  it('release, the Max unlinked, closes every open hold released; holds after it are off at once', async () => {
    const t = setup()
    const one = track(t.store.hold(asked('s1')))
    const two = track(t.store.hold(asked('s2')))
    t.unplug()
    t.store.release()
    await settle()
    expect(one.value).toEqual({ off: true })
    expect(two.value).toEqual({ off: true })
    expect(t.events).toEqual(['open held:u1', 'open held:u2', 'close held:u1 released', 'close held:u2 released'])
    expect(t.store.open()).toEqual([])
    expect(t.pending()).toBe(0)
    // Nothing left to release.
    t.store.release()
    const later = track(t.store.hold(asked('s3')))
    await settle()
    expect(later.value).toEqual({ off: true })
    expect(t.events).toHaveLength(4)
    // A Max linked again holds again.
    t.plug()
    void t.store.hold(asked('s3'))
    expect(t.events.at(-1)).toBe('open held:u3')
  })

  it('a close is told after the hold is gone from the store, and a listener stopped hears no more', async () => {
    const t = setup()
    const seen: Array<{ event: string; byId: boolean; bySession: boolean; open: number }> = []
    const stop = t.store.listen((event) => {
      seen.push({ event: said(event), byId: t.store.get(event.entry.id) !== undefined,
        bySession: t.store.bySession(event.entry.sessionId) !== undefined, open: t.store.open().length })
    })
    void t.store.hold(asked('s1'))
    t.store.answer('held:u1', ['SQLite'])
    expect(seen).toEqual([
      { event: 'open held:u1', byId: true, bySession: true, open: 1 },
      { event: 'close held:u1 answeredOnDevice', byId: false, bySession: false, open: 0 },
    ])
    stop()
    void t.store.hold(asked('s2'))
    t.store.gone('hold-s2')
    expect(seen).toHaveLength(2)
    expect(t.events).toEqual(['open held:u1', 'close held:u1 answeredOnDevice', 'open held:u2', 'close held:u2 gone'])
  })

  it('a listener that closes a hold as it opens: every listener hears its open before its close, each once', async () => {
    const t = setup()
    const second: string[] = []
    // The first listener answers each question the moment it is told of it.
    t.store.listen((event) => { if (event.kind === 'open') t.store.answer(event.entry.id, ['SQLite']) })
    t.store.listen((event) => { second.push(said(event)) })
    const hold = track(t.store.hold(asked('s1')))
    await settle()
    expect(hold.value).toEqual({ answers: ['SQLite'] })
    expect(t.events).toEqual(['open held:u1', 'close held:u1 answeredOnDevice'])
    expect(second).toEqual(['open held:u1', 'close held:u1 answeredOnDevice'])
    // Each hold's promise settles once: what closes it again is refused or does nothing.
    expect(t.store.answer('held:u1', ['Postgres'])).toBe(false)
    t.store.answered('s1')
    t.store.gone('hold-s1')
    t.store.release()
    t.advance(HELD_QUESTION_MS)
    await settle()
    expect(second).toHaveLength(2)
    expect(t.pending()).toBe(0)
  })

  it('a listener that throws breaks neither the store nor the listeners after it', async () => {
    const t = setup()
    const after: string[] = []
    t.store.listen(() => { throw new Error('the cable session failed') })
    t.store.listen((event) => { after.push(said(event)) })
    const hold = track(t.store.hold(asked('s1')))
    expect(t.store.get('held:u1')).toBeDefined()
    expect(t.store.answer('held:u1', ['SQLite'])).toBe(true)
    void t.store.hold(asked('s2'))
    t.store.release()
    await settle()
    expect(hold.value).toEqual({ answers: ['SQLite'] })
    expect(after).toEqual(['open held:u1', 'close held:u1 answeredOnDevice', 'open held:u2', 'close held:u2 released'])
    expect(t.events).toEqual(after)
    expect(t.store.open()).toEqual([])
  })
})
