import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuestionView } from '../engines/facets/screen.js'
import { screenFor } from '../engines/screens.js'
import { narrowed } from '../testing/paneShapes.js'
import { AskQuestionController, QuestionWatcher } from './questionController.js'
import type { RegisteredSession } from './registry.js'

// #6247: a permission's card waits until its pane is drawn anew: mostly some milliseconds, up to 260 ms after two changes of
// size in a row, longer where the engine is slow. After a change a permission is told whole only as the open card with every
// word it had, or once a read differs from the look taken 300 ms after the one that found the change.
const POLL_MS = 1_500, LOOK_MS = 301
const screen = (engine: string, name: string) => readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const read = (pane: string, engine: Engine = 'claude') => screenFor(engine).inspect(pane).question as QuestionView
/** The command dialog of the captures at [cols], with [rows] in its box: behind a gutter where they are more than one, or over 80 cells. */
const boxed = (cols: 100 | 60 | 43, ...rows: string[]) => {
  const pane = narrowed(screen('claude', `permission-width-2.1.358-${cols}x40`), cols)
    .replace('\n touch made.txt\n', () => `\n${rows.map((line) => rows.length > 1 || line.length > 80 ? ` │ ${line}` : ` ${line}`).join('\n')}\n`)
  expect(read(pane)).toMatchObject({ command: rows.join('\n'), whole: true })
  return pane
}
const WIDE = boxed(100, 'touch made.txt && echo done and dusted, all of it'), NARROW = boxed(43, 'touch made.txt && echo done and dusted,', 'all of it')
const OLD = narrowed(WIDE, 43)
const EDIT = { wide: screen('claude', 'permission-width-edit-2.1.358-100x40'), old: screen('claude', 'permission-redraw-edit-2.1.358-100to43x40'), narrow: screen('claude', 'permission-width-edit-2.1.358-43x40') }
const CODEX = { wide: screen('codex', 'approval-command-ordinary-0.180.0-100x30'), narrow: screen('codex', 'approval-command-ordinary-0.180.0-80x24') }
const EMPTY = '\n\n'
/** One that says nothing itself of being drawn anew at 35 columns. */
const choices = (pane: string, ...rows: string[]) => pane.replace(/( ❯ 1\. Yes\n)[\s\S]*?(\n +\d\. No)/, (_all, yes: string, no: string) => `${yes}${rows.join('\n')}${no}`)
const LONG = {
  wide: choices(boxed(100, 'touch made.txt &&', 'echo done and dusted, all of it and now some more of it'),
    '   2. Yes, and always allow access to /tmp from this project', '   3. Yes, and switch to auto mode'),
  narrow: choices(boxed(43, 'touch made.txt &&', 'echo done and dusted, all of it', 'and now some more of it'),
    '   2. Yes, and always allow access', '      to /tmp from this project', '   3. Yes, and switch to auto mode')
    .replace(/[─╌]{43}/g, (rule) => rule.slice(0, 35)),
}
const LONG_OLD = narrowed(LONG.wide, 35)

type Engine = 'claude' | 'codex'
/** [cols] undefined: a terminal that can't say how its pane is drawn. [dot]: a running dot, drawn otherwise at each read. [unread]:
 *  no read of the pane came before. [driving]: an
 *  answer is being driven. */
interface State { pane: string; cols?: number; rows?: number; alternate?: boolean; dot?: boolean; engine?: Engine; device?: boolean; driving?: boolean; asking?: string | null; call?: string | null; sessionId?: string; unread?: boolean }
/** A daemon over [state]'s pane, its watcher and its answers wired as core/questions.ts wires them. A key closes the
 *  dialog; [onWait]: what happens while an answer waits before it looks again. */
const daemon = (state: State, onWait: (nth: number) => void = () => {}) => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const row = () => ({ agentId: 'agent', sessionId: state.sessionId ?? 'session', engine: state.engine ?? 'claude', active: true, boundAt: 1 }) as RegisteredSession
  const onQuestion = vi.fn(), onQuestionGone = vi.fn(), apply = vi.fn(async () => { state.pane = EMPTY; return true })
  let dots = 0
  const reads = vi.fn(async (_target: string, _lines?: number) => ({ text: state.dot ? `● ${++dots}\n${state.pane}` : state.pane, ...(state.cols === undefined ? {}
    : { pane: { cols: state.cols, rows: state.rows ?? 40, alternate: state.alternate ?? true } }) }))
  const records = { asking: () => state.asking === undefined ? '1766538000000|toolu_1' : state.asking, openCall: () => state.call === undefined ? 'toolu_2' : state.call ?? undefined }
  const readPane = async (_session: RegisteredSession, pane: string) => screenFor(state.engine ?? 'claude').inspect(pane)
  const watcher = new QuestionWatcher({ getSession: row, capture: reads, hasDevice: () => state.device !== false, isDriving: () => state.driving === true, ...records,
    readPane, onQuestion, onQuestionGone })
  let waits = 0
  const controller = new AskQuestionController({ getSession: row, capture: reads, acquireControl: () => () => {}, ...records,
    wait: async (ms) => { await vi.advanceTimersByTimeAsync(ms); onWait(++waits) }, readQuestion: async (session, pane) => (await readPane(session, pane)).question,
    sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), questionControlFor: () => ({ apply }),
    heldRequestId: (id, view) => watcher.heldRequestId(id, view), wasLetGo: (id, view) => watcher.wasLetGo(id, view),
    heldQuestion: (id, requestId, view) => watcher.heldQuestion(id, requestId, view), isDrawn: (id, pane, view) => watcher.isDrawn(id, pane, view),
    onKeyed: (id, requestId) => watcher.noteKeyed(id, requestId), onAnswered: (id, requestId) => watcher.noteAnswered(id, requestId) })
  watcher.start('session')
  // Read once already, with nothing on it.
  if (!state.unread && state.cols !== undefined) watcher.isDrawn('session', { text: '', at: 0, pane: { cols: state.cols, rows: state.rows ?? 40, alternate: state.alternate ?? true } }, null)
  /** An answer to the card told last; `named` false: with its words alone. */
  const answer = (choice: string, named = true) => {
    const [, requestId, asked] = onQuestion.mock.lastCall!
    return controller.answer({ sessionId: 'session', ...(named ? { requestId } : {}), answers: { [asked[0].key]: choice } })
  }
  return { watcher, controller, onQuestion, onQuestionGone, apply, reads, answer, after: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    cards: () => onQuestion.mock.calls.map(([, , asked, detail]) => ({ question: asked[0].q as string, options: asked[0].options as string[], whole: detail.whole as boolean | undefined })) }
}
type Daemon = ReturnType<typeof daemon>
/** The choices of the card told last that can be answered from afar. */
const free = (t: Daemon) => t.cards().at(-1)!.options.filter((label) => !label.endsWith('(answer on the computer)'))
const notWhole = (t: Daemon) => {
  expect(t.cards().at(-1)).toMatchObject({ whole: false, question: expect.stringMatching(/^Not the whole command: /) })
  expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
}
const whole = (t: Daemon) => {
  expect(t.cards().at(-1)).toMatchObject({ whole: true })
  expect(free(t)).toEqual(expect.arrayContaining([expect.stringMatching(/^Yes/)]))
}
const ON_COMPUTER = { ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' }

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('a card waits until the pane is drawn anew', () => {
  it.each([
    ['how it is drawn known', 100, 43], ['not known: by the dialog\'s own frame', undefined, undefined],
  ])('the open card stays through a change of size, no other in between, though its pane draws nothing more; %s', async (_what, before, after) => {
    for (const [wide, old, narrow] of [[WIDE, OLD, NARROW], [EDIT.wide, EDIT.old, EDIT.narrow]]) {
      const state: State = { pane: wide, cols: before }, t = daemon(state)
      await t.after(POLL_MS)
      expect(t.cards()).toHaveLength(1)
      Object.assign(state, { pane: old, cols: after })
      await t.after(POLL_MS)
      state.pane = narrow
      await t.after(POLL_MS * 3)
      expect(t.onQuestion).toHaveBeenCalledOnce()
      expect(t.onQuestionGone).not.toHaveBeenCalled()
      expect(await t.answer('Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    }
  })

  it('the open card of a command over 80 cells, on one row at first, stays with its Yes at the new width', async () => {
    const words = ['touch notes/spring/beds.txt', ' notes/spring/seeds.txt', ' notes/autumn/beds.txt', ' notes/autumn/seeds.txt']
    const state: State = { pane: boxed(100, words.join('')), cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: boxed(43, ...words), cols: 43 })
    await t.after(POLL_MS * 4)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    whole(t)
    expect(await t.answer('Yes')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it('its captures are read as meant', () => {
    expect(read(LONG_OLD)).toMatchObject({ whole: true, frame: 35, command: 'touch made.txt &&\necho done and dusted, all of it' })
    expect(read(LONG.narrow)).toMatchObject({ whole: true, frame: 35, command: 'touch made.txt &&\necho done and dusted, all of it\nand now some more of it' })
    expect(read(LONG_OLD).undrawn).toBeUndefined()
  })

  it('first drawn during the change, and still: nothing at that read, not whole at the look 300 ms on, whole at the next read that differs', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    // Drawn for the new size or not: nothing says so yet.
    Object.assign(state, { pane: NARROW, cols: 43 })
    await t.after(POLL_MS + LOOK_MS - 1)
    expect(t.onQuestion).not.toHaveBeenCalled()
    await t.after(1)
    expect(t.cards()).toHaveLength(1)
    notWhole(t)
    await t.after(POLL_MS * 20)
    expect(t.cards()).toHaveLength(1)
    state.dot = true
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(2)
    whole(t)
    // Another card to every client, under an id of its own.
    const [first, second] = t.onQuestion.mock.calls.map(([, id]) => id)
    expect(second).not.toBe(first)
    t.watcher.stopAll()
  })

  it('comes up after the look: told whole at once', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    state.cols = 43
    await t.after(POLL_MS + LOOK_MS)
    expect(t.reads).toHaveBeenCalledTimes(3)
    state.pane = NARROW
    await t.after(POLL_MS - LOOK_MS)
    expect(t.cards()).toHaveLength(1)
    whole(t)
    t.watcher.stopAll()
  })

  it('an Edit\'s, which carries no command: its No alone is free until then, then its Yes too', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: EDIT.narrow, cols: 43 })
    await t.after(POLL_MS * 2)
    expect(free(t)).toEqual(['No'])
    state.dot = true
    await t.after(POLL_MS)
    expect(free(t)).toContain('Yes')
    t.watcher.stopAll()
  })

  it('what its pane draws before the look proves nothing', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: LONG_OLD, cols: 35 })
    await t.after(POLL_MS)
    state.pane = `● 1\n${LONG_OLD}`
    await t.after(LOOK_MS + POLL_MS * 4)
    expect(t.cards()).toHaveLength(1)
    notWhole(t)
    t.watcher.stopAll()
  })

  it('a blank row, or a row\'s blank end, is no drawing', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: LONG_OLD, cols: 35 })
    await t.after(POLL_MS * 2)
    state.pane = `${LONG_OLD.replace(/\n/g, '  \n')}\n \n\n`
    await t.after(POLL_MS * 2)
    expect(t.cards()).toHaveLength(1)
    notWhole(t)
    t.watcher.stopAll()
  })

  it.each([[1_000], [3_000], [60_000]])('drawn anew only %i ms on: no whole card before, the card as ever after', async (late) => {
    const state: State = { pane: LONG.wide, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: LONG_OLD, cols: 35 })
    await t.after(POLL_MS + late)
    expect(t.cards()).toHaveLength(2)
    notWhole(t)
    state.pane = LONG.narrow
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(3)
    whole(t)
    t.watcher.stopAll()
  })

  it.each([['narrower again', { cols: 34 }, narrowed(LONG_OLD, 34)], ['some rows lower', { rows: 30 }, LONG_OLD]])('another change of size begins the wait anew, with its own look: %s', async (_what, size, pane) => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: LONG_OLD, cols: 35 })
    await t.after(POLL_MS + LOOK_MS)
    expect(t.cards()).toHaveLength(1)
    // The pane alone took a row off what it shows: no drawing of the engine's.
    Object.assign(state, { pane: pane.replace(/^\s*\S.*\n/, '') }, size)
    await t.after(POLL_MS - LOOK_MS)
    await t.after(POLL_MS * 10)
    expect(t.cards().flatMap((card) => card.options).filter((label) => label === 'Yes')).toEqual([])
    notWhole(t)
    t.watcher.stopAll()
  })

  it.each([
    ['fewer rows', 'claude', LONG_OLD, 35, (pane: string) => pane.split('\n').map((row, i) => i < 6 ? '' : row).join('\n')],
    ['fewer columns', 'codex', narrowed(CODEX.wide, 50), 50, (pane: string) => narrowed(pane, 48)],
    ['fewer rows, its colours otherwise', 'claude', LONG_OLD, 35, (pane: string) => pane.split('\n').map((row, i) => i < 6 ? '' : row && `\u001b[39m${row}\u001b[0m`).join('\n')],
    ['fewer columns, a link among them', 'claude', `see \u001b]8;;https://example.com/a+b\u001b\\the release notes\u001b]8;;\u001b\\\n${LONG_OLD}`, 35, (pane: string) => pane.replace('release notes', 'rel')],
    ['fewer rows, the first half of a wrapped one', 'claude', `● a row its terminal wrapped, over two rows of this pane\n${LONG_OLD}`, 35, (pane: string) => pane.slice(pane.indexOf('● a row') + 35)],
  ] as const)('two changes between two reads, %s and back: what the pane lost is no drawing', async (_what, engine, old, cols, back) => {
    const state: State = { pane: EMPTY, cols: 100, engine }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: `● one row\n● and one\n${old}`, cols })
    await t.after(POLL_MS + LOOK_MS)
    notWhole(t)
    const less = back(state.pane)
    expect(less).not.toBe(state.pane)
    expect(read(less, engine).whole).toBe(true)
    state.pane = less
    await t.after(POLL_MS * 5)
    expect(t.cards().map((card) => card.whole)).not.toContain(true)
    // A drawing after them is one as any.
    state.dot = true
    await t.after(POLL_MS)
    whole(t)
    t.watcher.stopAll()
  })

  describe('a pane read no more for a while', () => {
    /** The card's turn is over, and its slow reads too. */
    const left = async (t: Daemon) => {
      t.watcher.linger('session', 'turn')
      await t.after(45 * 60_000)
      const reads = t.reads.mock.calls.length
      await t.after(60_000)
      expect(t.reads).toHaveBeenCalledTimes(reads)
    }

    it('another permission at the size its card was told at: one card more, whole, at its look', async () => {
      const state: State = { pane: LONG.narrow.replace('and now some more of it', 'and no more'), cols: 35 }, t = daemon(state)
      await t.after(POLL_MS + LOOK_MS)
      whole(t)
      await left(t)
      Object.assign(state, { pane: LONG_OLD, asking: '1766538000000|toolu_2', call: 'toolu_3' })
      t.watcher.reset()
      await t.after(POLL_MS + 18)
      state.pane = LONG.narrow
      await t.after(LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      whole(t)
      expect(t.cards()[1].question).toMatch(/and now some more of it$/)
      t.watcher.stopAll()
    })

    it('its size changed since its card was told: not whole until it is drawn', async () => {
      const state: State = { pane: LONG.wide, cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      whole(t)
      await left(t)
      Object.assign(state, { pane: LONG_OLD, cols: 35 })
      t.watcher.reset()
      await t.after(POLL_MS + LOOK_MS)
      notWhole(t)
      state.pane = LONG.narrow
      await t.after(POLL_MS)
      whole(t)
      t.watcher.stopAll()
    })

    it('its card was told not whole: so it stays, at the same size, until it is drawn', async () => {
      const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: LONG_OLD, cols: 35 })
      await t.after(POLL_MS + LOOK_MS)
      notWhole(t)
      await left(t)
      t.watcher.reset()
      await t.after(POLL_MS + LOOK_MS)
      notWhole(t)
      expect(await t.answer(t.cards()[0].options[0])).toEqual(ON_COMPUTER)
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })
  })

  describe('the first read of a pane', () => {
    it('tells no permission: the look 300 ms on does, whole at the same size, and no later one waits', async () => {
      const state: State = { pane: NARROW, cols: 43, unread: true }, t = daemon(state)
      await t.after(POLL_MS + LOOK_MS - 1)
      expect(t.onQuestion).not.toHaveBeenCalled()
      await t.after(1)
      expect(t.cards()).toHaveLength(1)
      whole(t)
      Object.assign(state, { pane: boxed(43, 'git push'), asking: '1766538000000|toolu_2', call: 'toolu_3' })
      await t.after(POLL_MS - LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      whole(t)
      expect(t.reads).toHaveBeenCalledTimes(3)
      t.watcher.stopAll()
    })

    it.each([
      [3, 'at that look', LOOK_MS], [277, 'at one more', LOOK_MS * 2],
    ])('another size at the look: one card, whole; drawn anew %i ms after the change, %s', async (late, _what, told) => {
      const state: State = { pane: LONG.wide, cols: 100, unread: true }, t = daemon(state)
      await t.after(POLL_MS + 100)
      Object.assign(state, { pane: LONG_OLD, cols: 35 })
      await t.after(late)
      state.pane = LONG.narrow
      await t.after(told - 100 - late - 1)
      expect(t.onQuestion).not.toHaveBeenCalled()
      await t.after(1)
      expect(t.cards()).toHaveLength(1)
      whole(t)
      expect(t.cards()[0].question).toMatch(/and now some more of it$/)
      await t.after(POLL_MS * 4)
      expect(t.onQuestion).toHaveBeenCalledOnce()
      // A change seen from here on is one as any.
      Object.assign(state, { pane: narrowed(boxed(43, 'git push'), 34), cols: 34, asking: '1766538000000|toolu_2', call: 'toolu_3' })
      await t.after(POLL_MS + LOOK_MS)
      notWhole(t)
      t.watcher.stopAll()
    })

    it('another size at the look: an Edit\'s, drawn anew by then, has its card at that look', async () => {
      const state: State = { pane: EDIT.wide, cols: 100, unread: true }, t = daemon(state)
      await t.after(POLL_MS + 100)
      Object.assign(state, { pane: EDIT.narrow, cols: 43 })
      await t.after(LOOK_MS + POLL_MS * 4)
      expect(t.cards()).toHaveLength(1)
      expect(free(t)).toContain('Yes')
      t.watcher.stopAll()
    })

    it.each([
      ['claude', LONG.wide, LONG_OLD, 35], ['codex', narrowed(CODEX.wide, 100), narrowed(CODEX.wide, 50), 50],
    ] as const)('another size at the look, drawn no more: never whole until it is drawn; %s', async (engine, pane, old, cols) => {
      expect(read(old, engine)).toMatchObject({ whole: true })
      const state: State = { pane, cols: 100, unread: true, engine }, t = daemon(state)
      await t.after(POLL_MS + 100)
      Object.assign(state, { pane: old, cols })
      await t.after(LOOK_MS * 2 + POLL_MS * 10)
      expect(t.cards()).toHaveLength(1)
      notWhole(t)
      state.dot = true
      await t.after(POLL_MS)
      whole(t)
      t.watcher.stopAll()
    })

    it('another size at the look, the next asking on it with the same words: told as any there', async () => {
      const state: State = { pane: LONG.wide, cols: 100, unread: true }, t = daemon(state)
      await t.after(POLL_MS + 100)
      Object.assign(state, { pane: LONG.narrow, cols: 35, asking: '1766538000000|toolu_2', call: 'toolu_3' })
      await t.after(LOOK_MS * 2)
      expect(t.cards()).toHaveLength(1)
      notWhole(t)
      t.watcher.stopAll()
    })

    it('after a while with no client: one card, whole, at its look', async () => {
      const state: State = { pane: EMPTY, cols: 35 }, t = daemon(state)
      await t.after(POLL_MS)
      state.device = false
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: LONG_OLD, device: true })
      await t.after(POLL_MS + 18)
      expect(t.reads).toHaveBeenCalledTimes(2)
      state.pane = LONG.narrow
      await t.after(LOOK_MS - 19)
      expect(t.onQuestion).not.toHaveBeenCalled()
      await t.after(1 + POLL_MS * 3)
      expect(t.cards()).toHaveLength(1)
      whole(t)
      expect(t.cards()[0].question).toMatch(/and now some more of it$/)
      t.watcher.stopAll()
    })

    it('after a while with no client, the card told not whole before: still so until it is drawn', async () => {
      const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: LONG_OLD, cols: 35 })
      await t.after(POLL_MS + LOOK_MS)
      notWhole(t)
      state.device = false
      await t.after(POLL_MS * 2)
      state.device = true
      await t.after(POLL_MS * 4)
      expect(t.cards()).toHaveLength(1)
      notWhole(t)
      t.watcher.stopAll()
    })

    it('after a while with no client, the open card on it as it was: it goes on at once, and nothing rings', async () => {
      const state: State = { pane: NARROW, cols: 43 }, t = daemon(state)
      await t.after(POLL_MS)
      expect(t.cards()).toHaveLength(1)
      const [[, id]] = t.onQuestion.mock.calls
      state.device = false
      await t.after(POLL_MS * 2)
      state.device = true
      const reads = t.reads.mock.calls.length
      await t.after(POLL_MS + LOOK_MS)
      expect(t.reads).toHaveBeenCalledTimes(reads + 1)
      t.watcher.reset()
      await t.after(POLL_MS)
      expect(t.onQuestion.mock.calls.map(([, told]) => told)).toEqual([id, id])
      whole(t)
      expect(t.onQuestionGone).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it('not drawn anew, as it says itself: its look vouches for nothing', async () => {
      const state: State = { pane: EDIT.old, cols: 43, unread: true }, t = daemon(state)
      await t.after(POLL_MS * 4)
      expect(t.cards()).toHaveLength(1)
      expect(free(t)).toEqual(['No'])
      t.watcher.stopAll()
    })

    it('what it found stands for nothing once its card is gone', async () => {
      const state: State = { pane: LONG.wide, cols: 100, unread: true, asking: null, call: null }, t = daemon(state)
      await t.after(POLL_MS + LOOK_MS)
      whole(t)
      state.pane = EMPTY
      await t.after(POLL_MS * 4)
      expect(t.onQuestionGone).toHaveBeenCalledOnce()
      Object.assign(state, { pane: LONG.narrow, cols: 35 })
      await t.after(POLL_MS + LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      notWhole(t)
      t.watcher.stopAll()
    })

    it('no client at its look: the next read is a first one again', async () => {
      const state: State = { pane: NARROW, cols: 43, unread: true }, t = daemon(state)
      await t.after(POLL_MS + 100)
      state.device = false
      await t.after(POLL_MS)
      expect(t.reads).toHaveBeenCalledOnce()
      state.device = true
      await t.after(POLL_MS)
      expect(t.reads).toHaveBeenCalledTimes(2)
      expect(t.onQuestion).not.toHaveBeenCalled()
      await t.after(LOOK_MS)
      whole(t)
      t.watcher.stopAll()
    })

    it('after a while with no client, drawn anew since a card told not whole: whole at its look, no other card before', async () => {
      const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: LONG_OLD, cols: 35 })
      await t.after(POLL_MS + LOOK_MS)
      notWhole(t)
      state.device = false
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: LONG.narrow, device: true })
      await t.after(POLL_MS + LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      whole(t)
      t.watcher.stopAll()
    })

    it('after a while with no client, another card open before: its look goes by what this read found', async () => {
      const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      state.device = false
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: LONG.wide, device: true, asking: '1766538000000|toolu_2', call: 'toolu_3' })
      await t.after(POLL_MS + 100)
      Object.assign(state, { pane: LONG.narrow, cols: 35 })
      await t.after(LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      whole(t)
      t.watcher.stopAll()
    })

    it('after a while with no client, at the size the open card stayed through: the next permission has its Yes at its look', async () => {
      const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: NARROW, cols: 43 })
      await t.after(POLL_MS * 2)
      state.device = false
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: boxed(43, 'git push'), device: true, asking: '1766538000000|toolu_2', call: 'toolu_3' })
      await t.after(POLL_MS + LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      whole(t)
      t.watcher.stopAll()
    })

    it('after a while with no client, an answer before any read: the next asking in the same words at another size is no open card', async () => {
      const state: State = { pane: narrowed(CODEX.wide, 100), cols: 100, engine: 'codex', asking: null, call: null }, t = daemon(state)
      await t.after(POLL_MS)
      state.device = false
      await t.after(POLL_MS * 2)
      state.device = true
      t.apply.mockImplementationOnce(async () => { Object.assign(state, { pane: narrowed(CODEX.narrow, 80), cols: 80 }); return true })
      await t.answer(free(t)[0])
      expect(t.apply).toHaveBeenCalledOnce()
      await t.after(POLL_MS + LOOK_MS)
      expect(t.cards()).toHaveLength(2)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })

    it('its size changed while an answer is driven: a change as any', async () => {
      const state: State = { pane: EMPTY, cols: 100, engine: 'codex', asking: null, call: null }, t = daemon(state)
      await t.after(POLL_MS)
      state.driving = true
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: narrowed(CODEX.narrow, 80), cols: 80, driving: false })
      await t.after(POLL_MS + LOOK_MS)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })

    it('nothing on it, then another size: a permission there is not whole until it is drawn', async () => {
      const state: State = { pane: EMPTY, cols: 100, unread: true }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: LONG_OLD, cols: 35 })
      await t.after(POLL_MS * 2)
      expect(t.cards()).toHaveLength(1)
      notWhole(t)
      t.watcher.stopAll()
    })

    it('tells it as before on the normal screen', async () => {
      const t = daemon({ pane: NARROW, cols: 43, alternate: false, unread: true })
      await t.after(POLL_MS)
      whole(t)
      t.watcher.stopAll()
    })
  })

  it('two changes in a row: each has its look before anything is told', async () => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: narrowed(WIDE, 60), cols: 60 })
    await t.after(POLL_MS)
    Object.assign(state, { pane: OLD, cols: 43 })
    await t.after(LOOK_MS)
    state.pane = NARROW
    await t.after(LOOK_MS + POLL_MS)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a look is one asked for 300 ms after the change was found, no sooner read', async () => {
    const t = daemon({ pane: EMPTY, cols: 100 })
    await t.after(POLL_MS)
    const from = performance.now(), asks = read(NARROW)
    const drawn = (text: string, at: number, view: QuestionView | null = asks) =>
      t.watcher.isDrawn('session', { text, at: from + at, pane: { cols: 43, rows: 40, alternate: true } }, view)
    expect(drawn('one', 0)).toBe(false)
    expect(drawn('one', 299)).toBe(false)
    expect(drawn('two', 299)).toBe(false)
    expect(drawn('two', 300)).toBe(false)
    expect(drawn('two', 400)).toBe(false)
    // Asked for before, answered after.
    expect(drawn('one', 0)).toBe(false)
    expect(drawn('three', 299)).toBe(false)
    // With no card open, a pane that asks nothing says so at any time.
    expect(drawn('two', 400, null)).toBe(true)
    expect(drawn('three', 400)).toBe(true)
    t.watcher.stopAll()
  })

  it('a phone\'s turn, three sizes and a drawing for the other one between two reads: one card, told once', async () => {
    for (const [stray, cols] of [[NARROW, 100], [WIDE, 43]] as const) {
      const [before, after] = cols === 100 ? [WIDE, WIDE] : [NARROW, NARROW], state: State = { pane: before, cols }, t = daemon(state)
      await t.after(POLL_MS)
      state.pane = stray
      await t.after(POLL_MS)
      state.pane = after
      await t.after(POLL_MS * 3)
      expect(t.onQuestion).toHaveBeenCalledOnce()
      expect(t.onQuestionGone).not.toHaveBeenCalled()
      t.watcher.stopAll()
    }
  })

  it('another request, its words the start of the last one\'s: its own card once drawn', async () => {
    const state: State = { pane: boxed(100, 'git push origin main'), cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: boxed(43, 'git push'), cols: 43, asking: '1766538000000|toolu_2', call: 'toolu_3' })
    await t.after(POLL_MS + LOOK_MS)
    notWhole(t)
    state.dot = true
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(3)
    whole(t)
    expect(t.cards()[2].question).toMatch(/git push$/)
    t.watcher.stopAll()
  })

  it.each([
    ['Claude Code', 'claude', () => [boxed(100, 'git push'), boxed(43, 'git push')], 43],
    ['an engine with no rows of its own to compare', 'codex', () => [CODEX.wide, CODEX.narrow], 80],
    ['Claude Code, another call of the same asking', 'claude', () => [boxed(100, 'git push'), boxed(43, 'git push')], 43, { call: 'toolu_3' }],
  ] as const)('the same words of another request are not the open card: %s', async (_what, engine, panes, cols, records: Partial<State> = { asking: '1766538000000|toolu_2', call: 'toolu_3' }) => {
    const [before, now] = panes(), state: State = { pane: before, cols: 100, engine }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: now, cols }, records)
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(1)
    await t.after(LOOK_MS)
    notWhole(t)
    t.watcher.stopAll()
  })

  const SUBAGENT = { wide: screen('claude', 'permission-subagent-width-2.1.358-100x40'), narrow: screen('claude', 'permission-subagent-width-2.1.358-43x40') }
  it.each([
    ['two calls open, an Edit', 'claude', EDIT, 43, null], ['two calls open, a command', 'claude', { wide: WIDE, narrow: NARROW }, 43, null],
    ['a subagent\'s', 'claude', SUBAGENT, 43, null], ['a subagent\'s, its lead\'s own asking known', 'claude', SUBAGENT, 43, undefined], ['Codex', 'codex', CODEX, 80, null],
  ] as const)('a card whose asking no record says keeps its Yes at the new width: %s', async (_what, engine, panes, cols, asking) => {
    const state: State = { pane: panes.wide, cols: 100, engine, asking, call: null }, t = daemon(state)
    await t.after(POLL_MS)
    const yes = free(t)[0]
    expect(yes).toMatch(/^Yes/)
    Object.assign(state, { pane: panes.narrow, cols })
    await t.after(POLL_MS * 4)
    expect(t.cards().every((card) => card.options.includes(yes))).toBe(true)
    expect(await t.answer(yes)).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it.each(['a key from here', 'a read that missed it'])('a card whose asking no record says is no word for the next size after %s', async (what) => {
    const state: State = { pane: CODEX.wide, cols: 100, engine: 'codex', asking: null }, t = daemon(state)
    await t.after(POLL_MS)
    whole(t)
    if (what === 'a key from here') t.watcher.noteKeyed('session', t.onQuestion.mock.lastCall![1])
    else {
      state.pane = EMPTY
      await t.after(POLL_MS)
      expect(t.onQuestionGone).not.toHaveBeenCalled()
    }
    Object.assign(state, { pane: CODEX.narrow, cols: 80 })
    await t.after(POLL_MS + LOOK_MS)
    notWhole(t)
    t.watcher.stopAll()
  })

  it('a read that missed a card says nothing of it while the records say its asking', async () => {
    const state: State = { pane: CODEX.wide, cols: 100, engine: 'codex' }, t = daemon(state)
    await t.after(POLL_MS)
    state.pane = EMPTY
    await t.after(POLL_MS)
    Object.assign(state, { pane: CODEX.narrow, cols: 80 })
    await t.after(POLL_MS + LOOK_MS)
    whole(t)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a card whose call no record names keeps its Yes at the new width', async () => {
    const state: State = { pane: WIDE, cols: 100, call: null }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: NARROW, cols: 43 })
    await t.after(POLL_MS * 4)
    whole(t)
    expect(t.cards().every((card) => card.whole)).toBe(true)
    expect(await t.answer('Yes')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it.each([
    'permission-ask-rule-fetch-2.1.358-43x30', 'permission-edit-path-cut-2.1.357-80x24', 'permission-run-workflow-2.1.358-100x40',
  ])('a card whose No alone is ever free is told once through a change of size: %s', async (name) => {
    const pane = screen('claude', name), cols = Number(/(\d+)x\d+$/.exec(name)![1]), state: State = { pane: EMPTY, cols: 120 }, t = daemon(state)
    expect(read(pane).rows.filter((row) => !row.onComputer)).toEqual([expect.objectContaining({ label: expect.stringMatching(/^No\b/) })])
    await t.after(POLL_MS)
    Object.assign(state, { pane, cols })
    await t.after(POLL_MS + LOOK_MS)
    state.dot = true
    await t.after(POLL_MS * 4)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a dialog of the turn before, still there, is told no more for a change of size', async () => {
    const state: State = { pane: WIDE, cols: 100, call: null }, t = daemon(state)
    t.watcher.stop('session')
    t.watcher.noteTurnStart('session')
    await t.after(1)
    t.watcher.start('session')
    await t.after(POLL_MS * 3)
    expect(t.onQuestion).not.toHaveBeenCalled()
    state.rows = 30
    await t.after(POLL_MS * 4)
    expect(t.onQuestion).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a card told not whole is no word for the next size', async () => {
    const state: State = { pane: EMPTY, cols: 101 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: EDIT.wide, cols: 100 })
    await t.after(POLL_MS * 2)
    Object.assign(state, { pane: EDIT.narrow, cols: 43 })
    await t.after(POLL_MS * 5)
    // The same request, so the same card.
    expect(t.cards()).toHaveLength(1)
    expect(free(t)).toEqual(['No'])
    t.watcher.stopAll()
  })

  it('the person\'s own cursor moved, and not drawn anew: not whole', async () => {
    const state: State = { pane: LONG.wide, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    const moved = LONG_OLD.replace('❯ 1. Yes', '  1. Yes').replace(/ {2}(\d\. No)/, '❯ $1')
    expect(moved).toMatch(/❯ \d\. No/)
    Object.assign(state, { pane: moved, cols: 35 })
    await t.after(POLL_MS * 4)
    notWhole(t)
    t.watcher.stopAll()
  })

  it('wide, narrow and wide again between two reads: a frame of another length than the pane is not drawn anew', async () => {
    const state: State = { pane: LONG.wide, cols: 100, dot: true }, t = daemon(state)
    await t.after(POLL_MS)
    state.pane = LONG_OLD
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(1)
    await t.after(LOOK_MS + POLL_MS * 4)
    expect(t.cards()).toHaveLength(2)
    notWhole(t)
    state.pane = LONG.wide
    await t.after(POLL_MS)
    expect(t.cards()[2]).toEqual(t.cards()[0])
    t.watcher.stopAll()
  })

  it('a letter in the last column holds it back, whatever else its pane draws', async () => {
    const state: State = { pane: EMPTY, cols: 43, dot: true }, t = daemon(state)
    await t.after(POLL_MS)
    state.pane = OLD
    await t.after(POLL_MS)
    expect(t.onQuestion).not.toHaveBeenCalled()
    await t.after(POLL_MS * 10)
    expect(t.cards()).toHaveLength(1)
    notWhole(t)
    t.watcher.stopAll()
  })

  it.each([
    ['the normal screen, whose rows a pane breaks anew itself', 'claude', NARROW, { alternate: false }],
    ['Codex on the normal screen', 'codex', CODEX.narrow, { alternate: false }],
    ['a terminal that can\'t say how its pane is drawn', 'claude', NARROW, { cols: undefined }],
  ] as const)('%s: told at once, as before', async (_what, engine, pane, drawn) => {
    const state: State = { pane: EMPTY, cols: 100, engine, ...drawn }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane, cols: 43, ...drawn })
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(1)
    whole(t)
    t.watcher.stopAll()
  })

  describe('an engine with no rows of its own to compare', () => {
    it('its open card keeps its Yes at the new width', async () => {
      const state: State = { pane: CODEX.wide, cols: 100, engine: 'codex' }, t = daemon(state)
      await t.after(POLL_MS)
      // The person's own cursor moved meanwhile.
      const moved = narrowed(CODEX.narrow, 80).replace('› 1.', '  1.').replace('  2. Yes', '› 2. Yes')
      expect(read(moved, 'codex').dialog).toContain('› 2. Yes')
      Object.assign(state, { pane: moved, cols: 80 })
      await t.after(POLL_MS * 4)
      expect(t.cards().every((card) => card.whole)).toBe(true)
      whole(t)
      expect(await t.answer(free(t)[0])).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('fewer of its dialog\'s rows above are there than it was told with: its No alone is free', async () => {
      const pane = screen('codex', 'approval-patch-0.180.0-80x24'), less = pane.split('\n').slice(10).join('\n')
      expect(read(pane, 'codex').dialog).toMatch(/^1 \+Release notes\n/)
      expect(read(less, 'codex')).toMatchObject({ question: read(pane, 'codex').question, rows: read(pane, 'codex').rows, dialog: expect.stringMatching(/^\+ Show details\n/) })
      const state: State = { pane, cols: 80, rows: 24, engine: 'codex' }, t = daemon(state)
      await t.after(POLL_MS)
      expect(free(t)).toContain(read(pane, 'codex').rows[0].label)
      Object.assign(state, { pane: less, rows: 14 })
      await t.after(POLL_MS + LOOK_MS)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })

    it.each([
      ['a choice', narrowed(CODEX.wide, 100), 50], ['a row above them alone', narrowed(CODEX.wide, 100).replace('Reason: Create the marker file', 'Reason: Create the marker file that the next step of this very long plan is to find again'), 90],
    ])('not drawn anew: no whole card, its No free; told by %s', async (_what, wide, cols) => {
      const state: State = { pane: wide, cols: 100, engine: 'codex' }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: narrowed(wide, cols), cols })
      await t.after(POLL_MS)
      expect(t.cards()).toHaveLength(1)
      await t.after(LOOK_MS + POLL_MS * 3)
      expect(t.cards()).toHaveLength(2)
      notWhole(t)
      t.watcher.stopAll()
    })
  })

  it('a permission with a row for one\'s own words waits as any', () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state), at = 1, pane = { cols: 100, rows: 40, alternate: true }
    const asks: QuestionView = { ...read(NARROW), frame: 43 }, typeRow = { ...asks.rows[0], number: '5' }
    expect(t.watcher.isDrawn('session', { text: '', at, pane }, { ...asks, typeRow })).toBe(false)
    expect(t.watcher.isDrawn('session', { text: '', at, pane }, { ...asks, typeRow, permission: undefined })).toBe(true)
    t.watcher.stopAll()
  })

  it('a dialog that offers no yes is told at the first read of the new width, as before', async () => {
    const state: State = { pane: EMPTY, cols: 100, engine: 'codex' }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: screen('codex', 'mcp-elicitation-0.178.0-60x20'), cols: 60 })
    await t.after(POLL_MS)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it.each([['claude', 'question-4opt-2.1.337-60x27'], ['codex', 'stop-question-0.180.0-80x24']] as const)('a question of the model\'s own is told at the first read of the new width, as before, though it offers a yes: %s', async (engine, name) => {
    const state: State = { pane: EMPTY, cols: 100, engine }, t = daemon(state)
    await t.after(POLL_MS)
    const pane = screen(engine, name).replaceAll(read(screen(engine, name), engine).rows[0].label, 'Yes')
    expect(read(pane, engine).rows[0].label).toMatch(/^Yes/)
    Object.assign(state, { pane, cols: 60 })
    await t.after(POLL_MS)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('a pane is read once a poll, as before, and once more for a change of size', async () => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS * 3)
    expect(t.reads).toHaveBeenCalledTimes(3)
    state.rows = 30
    await t.after(POLL_MS * 3)
    expect(t.reads).toHaveBeenCalledTimes(7)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('a pane with no dialog is read once more for each change of size, and never otherwise', async () => {
    const state: State = { pane: EMPTY, cols: 100, unread: true }, t = daemon(state)
    await t.after(POLL_MS * 3)
    expect(t.reads).toHaveBeenCalledTimes(3)
    let more = 0
    for (const size of [{ cols: 43 }, { rows: 30 }, { cols: 100, rows: 40 }]) {
      Object.assign(state, size)
      await t.after(POLL_MS * 4)
      expect(t.reads).toHaveBeenCalledTimes(3 + ++more * 5)
    }
    // Whatever it draws meanwhile, its last column too.
    const polled = t.reads.mock.calls.length
    for (const pane of ['x'.repeat(100), 'a row\n'.repeat(40), `${'─'.repeat(43)}\n text`, EMPTY]) {
      state.pane = pane
      await t.after(POLL_MS * 2)
    }
    state.dot = true
    await t.after(POLL_MS * 4)
    expect(t.reads).toHaveBeenCalledTimes(polled + 12)
    expect(t.onQuestion).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a pane that reads as nothing at the new width leaves the open card for the look', async () => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: EMPTY, cols: 43 })
    await t.after(POLL_MS)
    state.pane = NARROW
    await t.after(LOOK_MS + POLL_MS * 2)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(t.onQuestion).toHaveBeenCalledOnce()
    state.pane = EMPTY
    await t.after(POLL_MS * 3)
    expect(t.onQuestionGone).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('nor does the look, still nothing on it, count towards its close', async () => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: EMPTY, cols: 43 })
    await t.after(POLL_MS * 2)
    state.pane = NARROW
    await t.after(POLL_MS)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it.each(['stop', 'stopAll'] as const)('the look goes with the watch: %s', async (end) => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: OLD, cols: 43 })
    await t.after(POLL_MS)
    if (end === 'stop') t.watcher.stop('session')
    else t.watcher.stopAll()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a poll that comes before the look is no look', async () => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: OLD, cols: 43 })
    const asShown = t.reads.getMockImplementation()!
    // Its terminal answers late, just before the next poll.
    t.reads.mockImplementationOnce(async () => { const shown = await asShown('agent'); await new Promise((done) => { setTimeout(done, POLL_MS - 100) }); return shown })
    await t.after(POLL_MS * 2)
    expect(t.reads).toHaveBeenCalledTimes(2)
    state.pane = NARROW
    await t.after(LOOK_MS)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('each time a pane is found not drawn anew it has its look, and a card told since is an open one as any', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: NARROW, cols: 43 })
    await t.after(POLL_MS + LOOK_MS)
    state.dot = true
    await t.after(POLL_MS - LOOK_MS)
    expect(t.cards()).toHaveLength(2)
    whole(t)
    // No change of size: the pane's own sign.
    state.pane = OLD
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(2)
    state.pane = NARROW
    await t.after(LOOK_MS)
    Object.assign(state, { pane: WIDE, cols: 100 })
    await t.after(POLL_MS * 3)
    expect(t.cards()).toHaveLength(2)
    t.watcher.stopAll()
  })

  it('the read that waits spends none of the window after a turn', async () => {
    const state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    t.watcher.linger('session', 'turn')
    await t.after(POLL_MS * 6)
    Object.assign(state, { pane: NARROW, cols: 43 })
    await t.after(POLL_MS + LOOK_MS)
    expect(t.reads).toHaveBeenCalledTimes(8)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('a kept question read slowly is looked at 300 ms on too, not at the next slow read', async () => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    t.watcher.linger('session', 'turn')
    await t.after(60_000)
    Object.assign(state, { pane: OLD, cols: 43 })
    const before = t.reads.mock.calls.length
    for (let poll = 0; poll < 20 && t.reads.mock.calls.length === before; poll++) await t.after(POLL_MS)
    state.pane = NARROW
    await t.after(LOOK_MS)
    expect(t.reads).toHaveBeenCalledTimes(before + 2)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it.each([['a client is here', true], ['no client is here', false]])('its turn ends before it is drawn anew: the card stays, %s', async (_what, device) => {
    const state: State = { pane: WIDE, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: OLD, cols: 43, device })
    t.watcher.linger('session', 'turn')
    await t.after(0)
    Object.assign(state, { pane: NARROW, device: true })
    await t.after(POLL_MS * 3)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
})

describe('an answer waits until the pane is drawn anew', () => {
  /** A card told at 100 columns. */
  const told = async (pane: string, onWait?: (state: State, nth: number) => void) => {
    const state: State = { pane, cols: 100 }, t = daemon(state, (nth) => onWait?.(state, nth))
    await t.after(POLL_MS)
    expect(t.cards()).toHaveLength(1)
    return { t, state }
  }

  it.each([['the card\'s own width', WIDE, 100], ['drawn for another width already', NARROW, 43]])('%s: it goes in with no wait', async (_what, pane, cols) => {
    const waited = vi.fn(), { t, state } = await told(WIDE, waited)
    Object.assign(state, { pane, cols })
    t.apply.mockImplementationOnce(async () => { expect(waited).not.toHaveBeenCalled(); state.pane = EMPTY; return true })
    expect(await t.answer('Yes')).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it.each([1, 2])('nothing is typed until it is drawn anew, at look %i', async (nth) => {
    const { t, state } = await told(WIDE, (now, wait) => {
      if (wait > nth) return
      expect(t.apply).not.toHaveBeenCalled()
      if (wait === nth) now.pane = NARROW
    })
    Object.assign(state, { pane: OLD, cols: 43 })
    expect(await t.answer('Yes')).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it.each([
    ['a letter in the last column', WIDE, OLD, 43], ['a blank there', LONG.wide, LONG_OLD, 35], ['an Edit', EDIT.wide, EDIT.old, 43],
  ])('never drawn anew: Yes is answered on the computer, with no key; %s', async (_what, pane, old, cols) => {
    const { t, state } = await told(pane)
    Object.assign(state, { pane: old, cols })
    expect(await t.answer('Yes')).toEqual(ON_COMPUTER)
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it.each([
    ['another command', 'touch other.txt', {}], ['the same words of another request', 'touch made.txt', { asking: '1766538000000|toolu_2', call: 'toolu_3' }],
  ])('%s at the new width: nothing is typed', async (_what, command, records) => {
    for (const named of [true, false]) {
      const { t, state } = await told(boxed(100, 'touch made.txt'))
      Object.assign(state, { pane: boxed(43, command), cols: 43 }, records)
      expect(await t.answer('Yes', named)).toEqual(ON_COMPUTER)
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    }
  })

  it.each([
    ['another request', { asking: '1766538000000|toolu_2', call: 'toolu_3' }, ON_COMPUTER], ['the same one', {}, { ok: true }],
  ])('a card read no more is held to the width it was told at: %s', async (_what, records, result) => {
    const { t, state } = await told(boxed(100, 'touch made.txt'))
    t.watcher.linger('session', 'turn')
    await t.after(45 * 60_000)
    const reads = t.reads.mock.calls.length
    await t.after(60_000)
    expect(t.reads).toHaveBeenCalledTimes(reads)
    Object.assign(state, { pane: boxed(43, 'touch made.txt'), cols: 43 }, records)
    expect(await t.answer('Yes', false)).toEqual(result)
    expect(t.apply).toHaveBeenCalledTimes(result.ok ? 1 : 0)
    t.watcher.stopAll()
  })

  it('another request in its place once it went in: it went in, whatever that pane is drawn for', async () => {
    const { t, state } = await told(WIDE)
    t.apply.mockImplementationOnce(async () => { Object.assign(state, { pane: narrowed(boxed(100, 'touch other.txt && echo done and dusted, all of it'), 43), cols: 43 }); return true })
    expect(await t.answer('Yes')).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('another permission the same answer names, once the first went in: it takes no key', async () => {
    const wide = narrowed(CODEX.wide, 100), state: State = { pane: wide, cols: 100, engine: 'codex' }, t = daemon(state)
    await t.after(POLL_MS)
    const other = narrowed(wide.replace('$ touch ordinary.txt', '$ touch second.txt --one --two --three --four --five --six && echo done'), 62), next = read(other, 'codex')
    expect(next).toMatchObject({ whole: true, rows: expect.arrayContaining([expect.not.objectContaining({ onComputer: true })]) })
    t.apply.mockImplementationOnce(async () => { Object.assign(state, { pane: other, cols: 62 }); return true })
    const [, requestId, asked] = t.onQuestion.mock.lastCall!, answers = { [asked[0].key]: free(t)[0], [next.question]: next.rows[0].label }
    expect(await t.controller.answer({ sessionId: 'session', requestId, answers })).toEqual(ON_COMPUTER)
    expect(t.apply).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it('told not whole, then drawn anew before the next read: its Yes is refused, with no key', async () => {
    const { t, state } = await told(LONG.wide)
    Object.assign(state, { pane: LONG_OLD, cols: 35 })
    await t.after(POLL_MS + LOOK_MS)
    notWhole(t)
    state.pane = LONG.narrow
    expect(await t.answer('Yes')).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('a read that differs from the look does for an answer as for a card', async () => {
    const { t, state } = await told(boxed(100, 'touch made.txt'), (now, wait) => { if (wait > 2) return; expect(t.apply).not.toHaveBeenCalled(); now.dot = wait === 2 })
    Object.assign(state, { pane: boxed(43, 'touch made.txt'), cols: 43, asking: '1766538000000|toolu_2', call: 'toolu_3' })
    // The words alone name it, as an older client's answer does.
    t.apply.mockImplementationOnce(async () => { state.pane = EMPTY; return true })
    expect(await t.answer('Yes', false)).toMatchObject({ ok: true })
    t.watcher.stopAll()
  })

  it('a card told not whole: its Yes is answered on the computer, its No goes in', async () => {
    const { t, state } = await told(LONG.wide)
    Object.assign(state, { pane: LONG_OLD, cols: 35 })
    await t.after(POLL_MS + LOOK_MS)
    notWhole(t)
    expect(await t.answer(t.cards()[1].options[0])).toEqual(ON_COMPUTER)
    expect(t.apply).not.toHaveBeenCalled()
    expect(await t.answer('No')).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ row: expect.objectContaining({ label: 'No' }) }))
    t.watcher.stopAll()
  })

  it('an agent the watcher can\'t name: its Yes is answered on the computer, a question as before', async () => {
    const question = screen('codex', 'stop-question-0.180.0-80x24'), { question: words, rows } = read(question, 'codex')
    const { t, state } = await told(WIDE)
    state.sessionId = ''
    expect(await t.controller.answer({ agentId: 'agent', answers: { [t.cards()[0].question]: 'Yes' } })).toEqual(ON_COMPUTER)
    expect(t.apply).not.toHaveBeenCalled()
    Object.assign(state, { pane: question, engine: 'codex' })
    expect(await t.controller.answer({ agentId: 'agent', answers: { [words]: rows[0].label } })).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it('a card told before its agent was bound is asked of by the name it has now', async () => {
    const { t } = await told(WIDE)
    t.controller.remember(t.onQuestion.mock.lastCall![1], 'agent')
    expect(await t.answer('Yes')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it('a pane that reads as nothing at another width is looked at again', async () => {
    const { t, state } = await told(WIDE, (now, wait) => { if (wait === 1) now.pane = NARROW })
    Object.assign(state, { pane: EMPTY, cols: 43 })
    expect(await t.answer('Yes')).toEqual({ ok: true })
    t.watcher.stopAll()
  })
})
