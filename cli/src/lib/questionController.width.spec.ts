import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuestionView } from '../engines/facets/screen.js'
import { besideRecord } from '../engines/kit/questionPane.js'
import { screenFor } from '../engines/screens.js'
import { screenReading } from '../engines/worker/screenProtocol.js'
import { narrowed } from '../testing/paneShapes.js'
import { AskQuestionController, QuestionWatcher } from './questionController.js'
import type { RegisteredSession } from './registry.js'

// Codex's command over two rows is read for the person's shell (engines/kit/questionPane.ts `blanksAlike`).
vi.mock('node:os', async (original) => { const os = await original<typeof import('node:os')>(); return { ...os, userInfo: () => ({ ...os.userInfo(), shell: '/bin/zsh' }) } })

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
const WIDTHS = { wide: screen('claude', 'permission-width-2.1.358-100x40'), narrow: screen('claude', 'permission-width-2.1.358-43x40') }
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
/** A command of 42 cells: two rows at 43 columns, though its one row is all there before it is drawn anew. */
const ONE_LONG = (() => {
  const command = 'touch made.txt && echo done and dusted now'
  const short = (pane: string) => choices(pane, '   2. Yes, and switch to auto mode').replace(' 4. No', ' 3. No')
  const wide = short(boxed(100, command)), old = narrowed(wide, 43)
  const narrow = short(boxed(43, 'touch made.txt')).replace('\n touch made.txt\n', '\n touch made.txt && echo done and dusted\n  now\n')
  return { command, wide, old, narrow }
})()

type Engine = 'claude' | 'codex'
/** [cols] undefined: a terminal that can't say how its pane is drawn. [dot]: a running dot, drawn otherwise at each read. [unread]:
 *  no read of the pane came before. [driving]: an
 *  answer is being driven. [commands]: those its engine's record has open, null for none known. */
interface State { commands?: readonly string[] | null; pane: string; cols?: number; rows?: number; alternate?: boolean; edge?: true; dot?: boolean; engine?: Engine; device?: boolean; driving?: boolean; asking?: string | null; call?: string | null; sessionId?: string; unread?: boolean }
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
    : { pane: { cols: state.cols, rows: state.rows ?? 40, alternate: state.alternate ?? true, ...(state.edge && { edge: state.edge }) } }) }))
  const records = { asking: () => state.asking === undefined ? '1766538000000|toolu_1' : state.asking, openCall: () => state.call === undefined ? 'toolu_2' : state.call ?? undefined }
  /** The columns each reading was given with its pane's text. */
  const given: Array<number | undefined> = []
  const readPane = async (_session: RegisteredSession, pane: string, cols?: number) => { given.push(cols); return screenFor(state.engine ?? 'claude').inspect(pane, cols) }
  /** A reading beside those commands, as core/questions.ts makes it for the watcher and for an answer. */
  const beside = async (session: RegisteredSession, pane: string, cols: number | undefined, answer = false) => {
    const read = await readPane(session, pane, cols), question = state.commands === undefined ? read.question : besideRecord(state.engine, read.question, state.commands)
    const unrecorded = question?.kind === 'question' && (answer ? state.commands === null && watcher.toldWiderOrNarrower('session', question) : question !== read.question)
    return { ...read, question: unrecorded ? { ...question, unrecorded: true as const } : question }
  }
  const watcher: QuestionWatcher = new QuestionWatcher({ getSession: row, capture: reads, hasDevice: () => state.device !== false, isDriving: () => state.driving === true, ...records,
    readPane: beside, onQuestion, onQuestionGone })
  let waits = 0
  const controller = new AskQuestionController({ getSession: row, capture: reads, acquireControl: () => () => {}, ...records,
    wait: async (ms) => { await vi.advanceTimersByTimeAsync(ms); onWait(++waits) }, readQuestion: async (session, pane, cols) => (await beside(session, pane, cols, true)).question,
    readPane, queuedQuestion: (_id, requestId) => requestId === 'qu_1' ? { requestId, callId: 'c1', index: 0, question: 'Which bed?', options: ['One'] } : undefined,
    sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), questionControlFor: () => ({ apply }),
    heldRequestId: (id, view) => watcher.heldRequestId(id, view), wasLetGo: (id, view) => watcher.wasLetGo(id, view),
    heldQuestion: (id, requestId, view) => watcher.heldQuestion(id, requestId, view), toldChoices: (id, requestId, options) => watcher.toldChoices(id, requestId, options), isDrawn: (id, pane, view) => watcher.isDrawn(id, pane, view),
    onKeyed: (id, requestId) => watcher.noteKeyed(id, requestId), onAnswered: (id, requestId) => watcher.noteAnswered(id, requestId) })
  watcher.start('session')
  // Read once already, with nothing on it.
  if (!state.unread && state.cols !== undefined) watcher.isDrawn('session', { text: '', at: 0, pane: { cols: state.cols, rows: state.rows ?? 40, alternate: state.alternate ?? true } }, null)
  /** An answer to the card told last; `named` false: with its words alone. */
  const answer = (choice: string, named = true) => {
    const [, requestId, asked] = onQuestion.mock.lastCall!
    return controller.answer({ sessionId: 'session', ...(named ? { requestId } : {}), answers: { [asked[0].key]: choice } })
  }
  /** A phone's answer to the [nth] card told, which it names by all it was told with; [options]: other choices than it had. */
  const tapped = (nth: number, choice: string, options?: string[]) => {
    const [, requestId, [card]] = onQuestion.mock.calls[nth]
    return controller.answer({ agentId: 'agent', requestId, answers: { [card.key]: choice }, expectedQuestions: [{ ...card, options: options ?? card.options }], selectedLabels: { [card.key]: [choice] } })
  }
  return { watcher, controller, onQuestion, onQuestionGone, apply, reads, given, answer, tapped, after: (ms: number) => vi.advanceTimersByTimeAsync(ms),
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

// Real runs: the second of two permissions, drawn as a phone opens the chat or leaves it, had every row it would have at
// the first read after, and nothing on the pane moved again.
describe('a card drawn anew before the first read after a change of size, and still since', () => {
  const second = (pane: string) => pane.replace('touch made.txt', 'touch more.txt')
  /** The first answered at [from] columns; its pane is [to] wide as the second is drawn, [at] ms after the change. */
  const run = async (from: [string, number], to: [string, number], state: Partial<State> = {}, at = 0) => {
    const now: State = { pane: from[0], cols: from[1], edge: true }, t = daemon(now)
    await t.after(POLL_MS)
    expect(await t.answer('Yes')).toEqual({ ok: true })
    await t.after(POLL_MS)
    Object.assign(now, { cols: to[1], call: 'toolu_3', asking: '1766538000001|toolu_2', ...(at === 0 && { pane: to[0] }) }, state)
    await t.after(POLL_MS)
    if (at > 0) { await t.after(at); now.pane = to[0] }
    await t.after(POLL_MS * 4)
    return t
  }
  const told = (t: Daemon) => t.cards().slice(1)

  it.each<[string, [string, number], [string, number], number]>([
    ['a phone opens the chat', [WIDE, 100], [second(NARROW), 43], 0],
    ['a phone leaves it', [NARROW, 43], [second(WIDE), 100], 0],
    ['drawn between that read and its look', [WIDE, 100], [second(NARROW), 43], LOOK_MS / 2],
  ])('has its Yes at once, in one ring: %s', async (_what, from, to, at) => {
    const t = await run(from, to, {}, at)
    expect(told(t)).toHaveLength(1)
    whole(t)
    t.apply.mockClear()
    expect(await t.answer('Yes')).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  const cut = narrowed(second(WIDE), 43)
  // The pane is read once with the old drawing on it, or with half of the new, and has the new one by the look.
  it.each([['the old drawing, cut', cut], ['half of the new one', second(NARROW).split('\n').slice(0, -6).join('\n')]])('drawn anew by its look alone, after %s: one ring, its Yes in it', async (_what, before) => {
    const now: State = { pane: EMPTY, cols: 100, edge: true }, t = daemon(now)
    await t.after(POLL_MS)
    Object.assign(now, { pane: before, cols: 43 })
    await t.after(POLL_MS)
    now.pane = second(NARROW)
    await t.after(POLL_MS * 4)
    expect(t.cards()).toHaveLength(1)
    whole(t)
    t.watcher.stopAll()
  })

  // tmux drops the top rows of a pane made lower, and its capture shows the normal screen's rows right over the rest.
  const underOld = () => {
    const box = boxed(43, 'rm -rf ~/beds &&', 'touch made.txt', 'touch seeds.txt').trimEnd().split('\n')
    const own = box.slice(box.findIndex((line) => line === ' \u2502 touch made.txt'))
    const old = box.slice(box.findLastIndex((line) => /^\u2500+$/.test(line)), box.findIndex((line) => line.includes('rm -rf')))
    const pane = [...old, ...own, ''].join('\n')
    expect(read(pane)).toMatchObject({ whole: true, frame: 43, command: 'touch made.txt\ntouch seeds.txt' })
    return { pane, rows: own.length, all: own.length + old.length }
  }
  // Its last rows are a card's told whole before it: the records still say that one's call, or none.
  it.each([['toolu_2'], [null]])('cut there, and drawn as the card open before it: the computer\'s, its call %s', async (call) => {
    const { pane, rows } = underOld(), whole43 = boxed(43, 'touch made.txt', 'touch seeds.txt')
    const now: State = { pane: whole43, cols: 43, rows: 40, edge: true, call }, t = daemon(now)
    await t.after(POLL_MS * 2)
    whole(t)
    Object.assign(now, { pane, rows })
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    await t.after(POLL_MS * 4)
    notWhole(t)
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
  it('cut at its top, under an earlier dialog\'s frame: the computer\'s', async () => {
    const { pane, rows } = underOld()
    const now: State = { pane: EMPTY, cols: 100, edge: true }, t = daemon(now)
    await t.after(POLL_MS)
    Object.assign(now, { pane, cols: 43, rows })
    await t.after(POLL_MS * 4)
    notWhole(t)
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it.each([['its watch\'s first read finds it', true], ['it comes up later', false]])('the same in a pane as low all the while, and whole in one that holds all its rows: %s', async (_when, first) => {
    const { pane, rows, all } = underOld()
    for (const edge of [true, undefined] as const) {
      const low: State = { pane: first ? pane : EMPTY, cols: 43, rows, edge, unread: first }, t = daemon(low)
      await t.after(POLL_MS)
      low.pane = pane
      await t.after(POLL_MS * 4)
      notWhole(t)
      expect(await t.answer('Yes')).toMatchObject({ ok: false })
      expect(t.apply).not.toHaveBeenCalled()
      expect(await t.answer('No')).toEqual({ ok: true })
      t.watcher.stopAll()
      vi.useRealTimers()
      const tall: State = { pane: first ? pane : EMPTY, cols: 43, rows: all, edge, unread: first }, held = daemon(tall)
      await held.after(POLL_MS)
      tall.pane = pane
      await held.after(POLL_MS * 4)
      whole(held)
      held.watcher.stopAll()
      vi.useRealTimers()
    }
  })

  // On its normal screen Claude Code draws no more rows than the pane has, and says how many of the dialog's stand over them:
  // `↑ 14 more lines`. A pane made lower leaves rows of the drawing before over it, not always all of them.
  const low = (name: string) => screen('claude', `low-history-${name}`), normal = { alternate: false, edge: true } as const
  const TALL: State = { pane: low('2.1.358-100x39'), cols: 100, rows: 39, ...normal }
  const LOWERED = { pane: low('lowered-2.1.358-100x14'), rows: 14 }, EDITED = { pane: low('edit-lowered-2.1.358-100x12'), rows: 12 }
  /** The card told last says it is the computer's, and only its No goes in from here. */
  const computers = async (t: Daemon) => {
    expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    expect(t.apply).not.toHaveBeenCalled()
    expect(await t.answer('No')).toEqual({ ok: true })
    t.watcher.stopAll()
  }

  it.each([['2.1.358-42x12', 42, 12], ['2.1.358-100x39', 100, 39]])('on the normal screen, as many rows over the pane as it says: whole, %s', async (name, cols, rows) => {
    const now: State = { pane: EMPTY, cols, rows, ...normal }, t = daemon(now)
    await t.after(POLL_MS)
    now.pane = low(name)
    await t.after(POLL_MS * 2)
    whole(t)
    expect(await t.answer('Yes')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it('there, told whole, its pane made lower and rows of it gone: the computer\'s', async () => {
    const now = { ...TALL }, t = daemon(now)
    await t.after(POLL_MS)
    whole(t)
    Object.assign(now, LOWERED)
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    await t.after(POLL_MS * 4)
    notWhole(t)
    await computers(t)
  })

  it.each([['a command', LOWERED], ['an edit', EDITED], ['more rows over the pane than it says', { ...LOWERED, pane: LOWERED.pane.replace('14 more', '6 more') }]])('there, found so by the first read: the computer\'s, %s', async (_what, state) => {
    const t = daemon({ ...TALL, ...state, unread: true })
    await t.after(POLL_MS * 4)
    await computers(t)
  })

  it('there, its pane made lower before its first read: told all the same, the computer\'s', async () => {
    const now: State = { ...TALL, pane: EMPTY }, t = daemon(now)
    await t.after(POLL_MS)
    Object.assign(now, LOWERED)
    await t.after(POLL_MS * 2)
    notWhole(t)
    await computers(t)
  })

  // A narrower pane's drawing has more rows for the same words: as many as are said to be over it, and not all of them its own.
  it('there, as many rows over the pane as it says, but of a drawing for another width: the computer\'s', async () => {
    const rows = LOWERED.pane.split('\n'), top = rows.findLastIndex((row) => /^\u2500+$/.test(row)), rest = rows.findIndex((row) => row.includes('touch v9'))
    const old = [...rows.slice(top, top + 5).map((row) => row.slice(0, 42)), ' \u2502 touch', ...[0, 1, 2, 3, 4, 5, 6, 7].map((n) => ` \u2502 touch v${n}.txt`)]
    const pane = [...rows.slice(0, top), ...old, ...rows.slice(rest)].join('\n')
    expect(read(pane)).toMatchObject({ whole: true, frame: 42, inPane: LOWERED.rows - 1 })
    const t = daemon({ ...TALL, pane, rows: LOWERED.rows, unread: true })
    await t.after(POLL_MS * 4)
    await computers(t)
  })

  it('there, more of it under the pane too: counted by those over it all the same', () => {
    expect(read(LOWERED.pane.replace(' tab to amend', ' \u2193 2 more lines\n tab to amend'))).toMatchObject({ inPane: 7 })
    // More than there are rows at all: none is left for the pane, and the reading still goes to the core.
    for (const count of ['1,014', '999999999']) {
      const pane = LOWERED.pane.replace('14 more', `${count} more`)
      expect(read(pane)).toMatchObject({ inPane: 0 })
      expect(screenReading(screenFor('claude').inspect(pane))).toBe(true)
    }
    expect(read(TALL.pane)).not.toHaveProperty('inPane')
  })

  // Another version may say it in other words: how many rows are over the pane isn't known then.
  it.each(['\u2191 14 lines above', '\u2191 14 more lines \u00b7 +2 more options', '\u2191 more', '\u2191 14 more lines\n \u2191 more', ' \u2191 14 above', '\u219114 more lines'])('there, rows over the pane said in words not known, %j: the computer\'s', async (words) => {
    const pane = LOWERED.pane.replace('\u2191 14 more lines', words)
    expect(pane).not.toBe(LOWERED.pane)
    expect(read(pane)).toMatchObject({ inPane: 0 })
    const t = daemon({ ...TALL, pane, rows: LOWERED.rows, unread: true })
    await t.after(POLL_MS * 4)
    await computers(t)
  })

  it('there, an arrow in the command\'s own rows says nothing of the pane', () => {
    const pane = TALL.pane.replace('touch v5-3x31.txt', '\u2191 2 lines up')
    expect(pane).not.toBe(TALL.pane)
    expect(read(pane)).not.toHaveProperty('inPane')
  })

  it('there, read between the change and its last rows, which say so: told only as those stand', async () => {
    const now = { ...TALL, pane: EMPTY }, t = daemon(now)
    await t.after(POLL_MS)
    Object.assign(now, LOWERED, { pane: LOWERED.pane.replace(/ \u2191 14 more lines\n/, '') })
    await t.after(POLL_MS)
    expect(t.cards()).toEqual([])
    now.pane = LOWERED.pane
    await t.after(POLL_MS * 4)
    expect(t.cards()).toHaveLength(1)
    notWhole(t)
    t.watcher.stopAll()
  })

  // No capture shows that a row is missing: the answer's own read of the pane is what holds it.
  it('told while half drawn and still, its Yes is refused once the pane is complete', async () => {
    const now: State = { pane: EMPTY, cols: 100, edge: true }, t = daemon(now)
    await t.after(POLL_MS)
    Object.assign(now, { pane: second(boxed(43, 'touch made.txt && echo done and dusted,')), cols: 43 })
    await t.after(POLL_MS * 4)
    expect(t.cards()).toHaveLength(1)
    whole(t)
    expect(t.cards()[0].question).not.toContain('all of it')
    now.pane = second(NARROW)
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  it('half drawn at its look is told once it stands still, by all its words', async () => {
    const now: State = { pane: EMPTY, cols: 100, edge: true }, t = daemon(now)
    await t.after(POLL_MS)
    Object.assign(now, { pane: cut, cols: 43 })
    await t.after(POLL_MS)
    now.pane = second(boxed(43, 'touch made.txt && echo done and dusted,'))
    await t.after(LOOK_MS + 100)
    now.pane = second(NARROW)
    await t.after(POLL_MS * 4)
    whole(t)
    for (const card of t.cards()) expect(card.question).toContain('all of it')
    t.watcher.stopAll()
  })

  it.each<[string, [string, number], [string, number], Partial<State>]>([
    ['a terminal whose capture may drop a blank at the edge', [WIDE, 100], [second(NARROW), 43], { edge: undefined }],
    ['the old drawing, cut', [WIDE, 100], [cut, 43], {}],
    ['a row cut at a blank', [WIDE, 100], [second(NARROW).replace('\n Make a file', `\n Make a file${' '.repeat(31)}`), 43], {}],
    ['a row that ends in a letter of more than one width', [WIDE, 100], [second(NARROW).replace('\n Make a file', `\n Make a file${' '.repeat(28)}\u00a4\u0301`), 43], {}],
    ['a row with a tab in it', [WIDE, 100], [second(NARROW).replace('\n Make a file', '\n Make a\tfile'), 43], {}],
    ['the old drawing in a wider pane', [NARROW, 43], [second(NARROW), 100], {}],
  ])('stays the computer\'s in doubt: %s', async (_what, from, to, state) => {
    const t = await run(from, to, state)
    expect(told(t)).toHaveLength(1)
    notWhole(t)
    expect(await t.answer('Yes')).toMatchObject({ ok: false })
    t.watcher.stopAll()
  })
})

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

  it('Codex on the normal screen: told at its look, as its engine may not have drawn it anew before', async () => {
    const state: State = { pane: EMPTY, cols: 100, engine: 'codex', alternate: false }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: CODEX.narrow, cols: 43 })
    await t.after(POLL_MS)
    expect(t.cards()).toEqual([])
    await t.after(LOOK_MS)
    whole(t)
    t.watcher.stopAll()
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

  // A person opens the chat on the phone while it waits: a folder's name parts there as the pane breaks it, so its choice
  // is the computer's at that width alone. Its rows say the same letters all the while.
  describe('a choice whose folder the narrow pane breaks inside its name', () => {
    const FOLDER = '/tmp/made-up-garden/projects/old/shed'
    const at = {
      100: stripVTControlCharacters(WIDTHS.wide).replace(/(access to )\S+/, `$1${FOLDER}`),
      43: stripVTControlCharacters(WIDTHS.narrow).replace(/ {6}\/tmp\/rec\/rz-main\/project from this\n {6}project\n/, `      ${FOLDER.slice(0, 36)}\n      ${FOLDER.slice(36)} from this project\n`),
    }
    const ALWAYS = `Yes, and always allow access to ${FOLDER} from this project`, CUT = 'Yes, and always allow access to\u2026 from this project (answer on the computer)'
    const opened = async (between?: string) => {
      const state: State = { pane: at[100], cols: 100, rows: 40 }, t = daemon(state)
      await t.after(POLL_MS)
      expect(t.cards().at(-1)!.options).toContain(ALWAYS)
      Object.assign(state, { pane: between ?? at[43], cols: 43, rows: 39 })
      await t.after(POLL_MS)
      state.pane = at[43]
      await t.after(LOOK_MS)
      return { state, t }
    }
    const one = (t: Daemon) => {
      expect(new Set(t.onQuestion.mock.calls.map((call) => call[1])).size).toBe(1)
      expect(t.onQuestionGone).not.toHaveBeenCalled()
      expect(t.cards().map((card) => card.whole)).not.toContain(false)
    }

    it.each([['drawn anew at that read', undefined], ['at the look alone', narrowed(at[100], 43)]])('one card all the while, whole, changed in its place; %s', async (_when, between) => {
      const { state, t } = await opened(between)
      one(t)
      expect(t.cards()).toHaveLength(2)
      expect(t.cards()[1].options).toEqual(['Yes', CUT, expect.stringMatching(/^Yes, and switch to auto mode/), 'No'])
      await t.after(POLL_MS * 4)
      expect(t.cards()).toHaveLength(2)
      Object.assign(state, { pane: at[100], cols: 100, rows: 40 })
      await t.after(POLL_MS * 4)
      one(t)
      expect(t.cards()).toHaveLength(3)
      expect(t.cards()[2].options).toContain(ALWAYS)
      expect(await t.answer(ALWAYS)).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('the folder\'s choice goes in for the folder it was told with', async () => {
      const state: State = { pane: at[43], cols: 43, rows: 40 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: at[100], cols: 100 })
      await t.after(POLL_MS * 3)
      one(t)
      const other = at[100].replace(FOLDER, `${FOLDER.slice(0, 36)} ${FOLDER.slice(36)}`).replace(/[─╌▔]{100}/g, (rule) => rule.slice(0, 96))
      Object.assign(state, { pane: other, cols: 96, dot: true })
      for (const answer of [t.answer, (choice: string) => reviewed(t, choice)]) expect(await answer(ALWAYS)).toMatchObject({ ok: false })
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it('answered there: its Yes goes in, the folder\'s choice does not, by its new words or by those told before', async () => {
      const { t } = await opened()
      for (const label of [ALWAYS, CUT]) expect(await t.answer(label), label).toMatchObject({ ok: false })
      expect(t.apply).not.toHaveBeenCalled()
      expect(await t.answer('Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    // Phones draw a card anew by its id alone, so the one a person taps may be the one told first.
    it.each(['Yes', 'No'])('answered by the card told first, its other choice changed since: %s goes in', async (choice) => {
      const { t } = await opened()
      expect(await t.tapped(0, choice)).toEqual({ ok: true })
      expect(t.apply).toHaveBeenCalledOnce()
      t.watcher.stopAll()
    })

    it('answered by the card told first, before the one at the new width is told', async () => {
      const state: State = { pane: at[100], cols: 100, rows: 40 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: at[43], cols: 43, rows: 39 })
      expect(await t.tapped(0, 'Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('answered by a card told since, the pane back as it was', async () => {
      const { state, t } = await opened()
      Object.assign(state, { pane: at[100], cols: 100, rows: 40 })
      await t.after(POLL_MS * 4)
      expect(await t.tapped(1, CUT)).toEqual(ON_COMPUTER)
      expect(await t.tapped(1, 'Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('answered by the card told first: not the choice that changed, nor by choices never told', async () => {
      const { t } = await opened(), [first, now] = t.cards()
      expect(await t.tapped(0, ALWAYS)).toEqual(ON_COMPUTER)
      for (const options of [first.options.slice(0, -1), [...first.options].reverse(), first.options.with(1, now.options[2]), ['Yes', 'No']]) {
        expect(await t.tapped(0, 'Yes', options), options.join('|')).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
      }
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it.each([
      ['another command', { pane: at[43].replace('\n touch made.txt\n', '\n touch more.txt\n') }],
      ['another folder', { pane: at[43].replace('garden', 'meadow') }],
      ['the same words, another call', { call: 'toolu_9', asking: '1766538000000|toolu_2' }],
      ['the same words asked again as the pane was', { pane: at[100], cols: 100, rows: 40, call: 'toolu_9', asking: '1766538000000|toolu_2' }],
    ])('answered by the card told first, another request under the pane: %s', async (_what, other) => {
      const { state, t } = await opened()
      Object.assign(state, other)
      expect(await t.tapped(0, 'Yes')).toMatchObject({ ok: false })
      await t.after(POLL_MS * 4)
      expect(await t.tapped(0, 'Yes')).toMatchObject({ ok: false })
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it('answered by the narrow card: not a choice it left to the computer, though the pane has it again', async () => {
      const { state, t } = await opened()
      Object.assign(state, { pane: at[100], cols: 100, rows: 40 })
      await t.after(POLL_MS * 4)
      expect(await t.tapped(1, ALWAYS)).toEqual(ON_COMPUTER)
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    // Two of the same words at once, the first still running: the records name its call yet.
    it('answered by the card told first, once a key went in: refused, the same words drawn again', async () => {
      const { state, t } = await opened()
      expect(await t.tapped(1, 'Yes')).toEqual({ ok: true })
      state.pane = at[43]
      expect(await t.tapped(0, 'Yes')).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
      await t.after(POLL_MS * 4)
      expect(await t.tapped(0, 'Yes')).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
      expect(t.apply).toHaveBeenCalledOnce()
      t.watcher.stopAll()
    })

    it('what a card was told with before a key counts no more once it is told again after it', async () => {
      const { state, t } = await opened(), id = t.onQuestion.mock.calls[0][1] as string, [first] = t.cards()
      expect(await t.tapped(1, 'Yes')).toEqual({ ok: true })
      state.pane = at[43]
      t.watcher.reset()
      await t.after(POLL_MS * 2)
      expect(t.watcher.toldChoices('session', id, first.options)).toBe(false)
      t.watcher.stopAll()
    })

    it('what a card was told with goes with it', async () => {
      const { state, t } = await opened(), id = t.onQuestion.mock.calls[0][1] as string, [first] = t.cards()
      expect(t.watcher.toldChoices('session', id, first.options)).toBe(true)
      expect(t.watcher.toldChoices('session', 'q_other', first.options)).toBe(false)
      for (let turn = 0; turn < 12; turn++) {
        const wide = turn % 2 === 0
        Object.assign(state, { pane: (wide ? at[100] : at[43]), cols: wide ? 100 : 43, rows: wide ? 40 : 39 })
        await t.after(POLL_MS * 3)
      }
      expect(t.watcher.toldChoices('session', id, first.options)).toBe(true)
      state.pane = EMPTY
      await t.after(POLL_MS * 4)
      expect(t.onQuestionGone).toHaveBeenCalled()
      expect(t.watcher.toldChoices('session', id, first.options)).toBe(false)
      t.watcher.stopAll()
    })

    it.each([CUT, CUT.replace(' (answer on the computer)', '')])('the narrow card\'s cut choice is not typed once the pane is wide: %s', async (label) => {
      const { state, t } = await opened()
      Object.assign(state, { pane: at[100], cols: 100, rows: 40 })
      expect(await t.answer(label)).toEqual(ON_COMPUTER)
      await t.after(POLL_MS * 3)
      expect(await t.answer(label)).toEqual(ON_COMPUTER)
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it.each([['garden', 1], ['meadow', 2]])('as the pane grows at that width, its folder in made-up-%s: %i of them', async (name, ids) => {
      const state: State = { pane: at[43], cols: 43, rows: 30 }, t = daemon(state)
      await t.after(POLL_MS * 3)
      Object.assign(state, { pane: at[43].replace('made-up-garden', `made-up-${name}`), rows: 39 })
      await t.after(POLL_MS * 4)
      expect(new Set(t.onQuestion.mock.calls.map((call) => call[1])).size).toBe(ids)
      t.watcher.stopAll()
    })

    it.each([
      ['another folder', { pane: at[43].replace('garden', 'meadow') }],
      ['another command', { pane: at[43].replace('\n touch made.txt\n', '\n touch more.txt\n') }],
      ['another call', { call: 'toolu_9' }],
      ['another choice', { pane: at[43].replace('switch to auto mode', 'switch to plan mode') }],
      ['a choice of another kind', { pane: at[43].replace('always allow access to', 'allow access to') }],
    ])('%s at that width is another request', async (_what, other) => {
      const state: State = { pane: at[100], cols: 100, rows: 40 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: at[43], cols: 43, rows: 39 }, other)
      await t.after(POLL_MS * 4)
      const ids = t.onQuestion.mock.calls.map((call) => call[1])
      expect(ids.at(-1)).not.toBe(ids[0])
      t.watcher.stopAll()
    })
  })

  it('the choices kept are the last eight a card was told with', () => {
    const told: string[] = [], state: State = { pane: EMPTY, cols: 100 }, t = daemon(state)
    const list = (n: number) => [`Yes ${n}`, 'No']
    const card = (n: number) => ({ kind: 'question', question: 'Run it?', multi: false, permission: true, typeRow: null, rows: list(n).map((label, i) => ({ number: `${i + 1}`, label, checked: false })) }) as unknown as QuestionView
    const announce = (id: string, n: number) => (t.watcher as unknown as { announce(...of: unknown[]): void }).announce('session', id, card(n), { asking: 'a' })
    for (let n = 1; n <= 10; n++) { announce('q_1', n); told.push(JSON.stringify(list(n))) }
    expect(told.map((options) => t.watcher.toldChoices('session', 'q_1', JSON.parse(options)))).toEqual([false, false, ...Array(8).fill(true)])
    announce('q_2', 1)
    expect(t.watcher.toldChoices('session', 'q_2', list(1))).toBe(true)
    expect(t.watcher.toldChoices('session', 'q_2', list(10))).toBe(false)
    t.watcher.stopAll()
  })

  it.each<[string, Partial<QuestionView>, string[], boolean]>([
    ['a permission', { permission: true }, ['Yes', 'Yes, always', 'No'], true],
    ['a question of the agent\'s own', {}, ['Yes', 'Yes, always', 'No'], false],
    ['a question with boxes to tick', { permission: true, multi: true }, ['Yes', 'Yes, always', 'No'], false],
    ['a choice left to the computer now', { permission: true, rows: [{ number: '1', label: 'Yes', checked: false, onComputer: true }, { number: '2', label: 'No', checked: false }] }, ['Yes', 'No'], false],
    ['a choice that stands twice', { permission: true, rows: ['Yes', 'Yes', 'No'].map((label, i) => ({ number: `${i + 1}`, label, checked: false })) }, ['Yes', 'No'], false],
  ])('choices told before are taken for a permission\'s own standing choice alone: %s', async (_what, over, options, taken) => {
    const view = { kind: 'question', question: 'Run it?', multi: false, typeRow: null, rows: [{ number: '1', label: 'Yes', checked: false }, { number: '2', label: 'No', checked: false }], ...over } as unknown as QuestionView
    let now: QuestionView | null = view
    const apply = vi.fn(async () => { now = null; return true })
    const controller = new AskQuestionController({ getSession: () => ({ agentId: 'agent', sessionId: 'session', engine: 'claude', active: true }) as RegisteredSession, capture: async () => 'pane', wait: async () => {},
      readQuestion: async () => now, sendKey: vi.fn(async () => true), sendText: vi.fn(async () => true), acquireControl: () => () => {}, questionControlFor: () => ({ apply }), heldRequestId: () => 'q_1', toldChoices: () => true })
    const said = await controller.answer({ agentId: 'agent', requestId: 'q_1', answers: { 'Run it?': 'Yes' }, expectedQuestions: [{ key: 'Run it?', q: 'Run it?', options, multi: view.multi }], selectedLabels: { 'Run it?': ['Yes'] } })
    expect(said.ok).toBe(taken)
    expect(apply).toHaveBeenCalledTimes(taken ? 1 : 0)
  })

  // #6258, real screens: the pane's own size told with each read.
  describe('one permission as its pane grows and shrinks', () => {
    const LOW = { pane: screen('claude', 'low-permission-2.1.358-80x10'), rows: 10 }, TALL = { pane: screen('claude', 'low-permission-2.1.358-80x14'), rows: 14 }
    const one = (t: Daemon) => {
      expect(new Set(t.onQuestion.mock.calls.map((call) => call[1])).size).toBe(1)
      expect(t.onQuestionGone).not.toHaveBeenCalled()
    }
    it('told whole first: its Yes goes while the pane is low, and is back with its answers', async () => {
      const state: State = { ...TALL, cols: 80 }, t = daemon(state)
      for (const [size, yes] of [[TALL, true], [LOW, false], [TALL, true], [LOW, false], [TALL, true]] as const) {
        Object.assign(state, size)
        await t.after(POLL_MS * 4)
        expect(free(t).includes('Yes'), `${size.rows}`).toBe(yes)
      }
      one(t)
      expect(await t.answer('Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    // The choice for a folder a phone's width breaks (#6258): cut on the card, known by its mark.
    describe('its choice cut before its folder', () => {
      const PHONE = screen('claude', 'permission-two-commands-2.1.358-42x39')
      const WIDE = PHONE.replace(/([\u2500\u254c])\1+/g, (rule, one: string) => one.repeat(100)).replace(/for mkdir\n +beds/, 'for mkdir beds')
        .replace(/commands\n +in (.*)\n +/, 'commands in\n      $1').replace(/auto\n +mode/, 'auto mode')
      const low = (pane: string) => pane.trimEnd().split('\n').slice(-14).join('\n')
      const other = (pane: string) => pane.replace('ojects/shed', 'ojects/barn')

      it('stays one card as the phone\'s keyboard makes the pane low, its Yes back after', async () => {
        const state: State = { pane: WIDE, cols: 100, rows: 40 }, t = daemon(state)
        await t.after(POLL_MS * 3)
        for (const [pane, cols, rows] of [[PHONE, 42, 39], [low(PHONE), 42, 14], [PHONE, 42, 39], [WIDE, 100, 40]] as const) {
          Object.assign(state, { pane, cols, rows })
          await t.after(POLL_MS * 4)
        }
        one(t)
        expect(free(t)).toContain('Yes')
        t.watcher.stopAll()
      })

      it.each([['low, then tall', low(PHONE), 14, other(PHONE), 39], ['tall, then low', PHONE, 39, low(other(PHONE)), 14]])(
        'another folder\'s is another card: %s', async (_what, before, rows, after, then) => {
          expect(after).toContain('barn')
          const state: State = { pane: before, cols: 42, rows }, t = daemon(state)
          await t.after(POLL_MS * 3)
          Object.assign(state, { pane: after, rows: then })
          expect(await t.answer('No')).toMatchObject({ ok: false })
          await t.after(POLL_MS * 4)
          expect(new Set(t.onQuestion.mock.calls.map((call) => call[1])).size).toBe(2)
          expect(t.apply).not.toHaveBeenCalled()
          t.watcher.stopAll()
        })
    })

    // A real run: the taller pane was drawn at once, and nothing on it moved after.
    it('told low first: its Yes is there once the pane is tall enough, though nothing more is drawn', async () => {
      const state: State = { ...LOW, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      Object.assign(state, TALL, { rows: 40 })
      await t.after(POLL_MS * 2)
      whole(t)
      one(t)
      expect(t.cards()).toHaveLength(2)
      expect(await t.answer('Yes')).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    // Drawn wide and cut as the pane went back, between two reads: a taller pane proves its own card alone drawn.
    it.each([['nothing on it', EMPTY], ['another card told', LONG.narrow]])('a pane made taller, %s before: what is drawn there waits as after any change', async (_what, before) => {
      const state: State = { pane: before, cols: 35, rows: 20 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: LONG_OLD, rows: 40 })
      await t.after(POLL_MS * 4)
      expect(t.cards().at(-1)).toMatchObject({ whole: false })
      state.dot = true
      await t.after(POLL_MS)
      whole(t)
      t.watcher.stopAll()
    })

    it('a pane made taller that still says more lines are over it is not drawn anew', async () => {
      const state: State = { ...LOW, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      Object.assign(state, { pane: TALL.pane.split('\n').map((row, i, all) => / 4\. /.test(stripVTControlCharacters(all[i - 1] ?? '')) ? ' \u2191 3 more lines ' : row).join('\n'), rows: 14 })
      expect(state.pane).toContain('3 more lines')
      await t.after(POLL_MS * 4)
      expect(free(t)).not.toContain('Yes')
      Object.assign(state, { pane: TALL.pane, dot: true })
      await t.after(POLL_MS)
      whole(t)
      t.watcher.stopAll()
    })

    // The call let go on stays open while it runs, and a subagent's cut dialog names no one.
    it.each([
      ['an empty pane at the read and its look', async (state: State, t: Daemon, then: Partial<State>) => { Object.assign(state, then, { pane: EMPTY }); await t.after(POLL_MS + LOOK_MS) }],
      ['no client for a while', async (state: State, t: Daemon) => { state.device = false; await t.after(POLL_MS * 3); state.device = undefined }],
      ['a pane that could not be read', async (_state: State, t: Daemon) => { t.reads.mockRejectedValueOnce(new Error('gone')); await t.after(POLL_MS) }],
    ])('past %s, what is drawn at another height is another request', async (_what, gap) => {
      for (const [from, to] of [[TALL, LOW], [LOW, TALL]]) {
        const state: State = { ...from, cols: 80 }, t = daemon(state)
        await t.after(POLL_MS * 2)
        const [, id] = t.onQuestion.mock.lastCall!, no = t.cards().at(-1)!.options.at(-1)!, first = t.onQuestion.mock.lastCall![2][0].key
        await gap(state, t, { rows: to.rows })
        Object.assign(state, to)
        await t.after(POLL_MS * 3)
        expect(t.onQuestion.mock.lastCall![1]).not.toBe(id)
        expect(await t.controller.answer({ sessionId: 'session', requestId: id, answers: { [first]: no } })).toMatchObject({ ok: false })
        expect(t.apply).not.toHaveBeenCalled()
        t.watcher.stopAll()
      }
    })

    it('past a slow read\'s wait, what is drawn at another height is another request', async () => {
      const state: State = { ...TALL, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      t.watcher.linger('session', 'turn')
      // Its quick window over: polls that read nothing, then a slow read of it.
      const poll = async () => { const reads = t.reads.mock.calls.length; await t.after(POLL_MS); return t.reads.mock.calls.length > reads }
      while (await poll());
      while (!await poll());
      const [, id] = t.onQuestion.mock.lastCall!
      Object.assign(state, LOW)
      await t.after(POLL_MS * 60)
      expect(t.onQuestion.mock.lastCall![1]).not.toBe(id)
      t.watcher.stopAll()
    })

    it('told low, then whole with others waiting beside it: another request', async () => {
      const state: State = { ...LOW, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      const [, id] = t.onQuestion.mock.lastCall!
      Object.assign(state, TALL, { pane: TALL.pane.replace('Bash command', `${'Bash command'.padEnd(72)}1 of 2`) })
      await t.after(POLL_MS * 3)
      expect(t.onQuestion.mock.lastCall![1]).not.toBe(id)
      t.watcher.stopAll()
    })

    it('back whole past a pane that could not be read: as any other\'s', async () => {
      const state: State = { ...TALL, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      Object.assign(state, LOW)
      await t.after(POLL_MS * 2)
      t.reads.mockRejectedValueOnce(new Error('gone'))
      await t.after(POLL_MS)
      Object.assign(state, TALL)
      await t.after(POLL_MS * 2)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })

    it('told low, then tall: what the low card left to the computer is not typed', async () => {
      const state: State = { ...LOW, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      const [, requestId, asked] = t.onQuestion.mock.lastCall!
      Object.assign(state, TALL)
      await t.after(POLL_MS * 2)
      whole(t)
      for (const label of asked[0].options.filter((one: string) => one.endsWith('(answer on the computer)'))) {
        expect(await t.controller.answer({ sessionId: 'session', requestId, answers: { [t.onQuestion.mock.lastCall![2][0].key]: label } }), label).toEqual(ON_COMPUTER)
      }
      // The same in other letters, or cut short: no choice of this dialog.
      for (const words of ['Yes (Answer on the computer)', 'Yes\u00a0(answer on the computer)', 'Yes (answer on the computer).', 'Yes (answer on the\u2026', 'Yes (', 'Yes (answer on the computer), No']) {
        expect(await t.controller.answer({ sessionId: 'session', requestId, answers: { [t.onQuestion.mock.lastCall![2][0].key]: words } }), words).toMatchObject({ ok: false })
      }
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it('made taller while a change of its width has had no look: its No alone is free, as before', async () => {
      const state: State = { pane: EMPTY, cols: 100, rows: 20 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: TALL.pane, cols: 80 })
      await t.after(POLL_MS)
      state.rows = 40
      await t.after(POLL_MS * 4)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })

    it('back whole past a read that missed it, it waits as any other\'s', async () => {
      const state: State = { ...TALL, cols: 80 }, t = daemon(state)
      await t.after(POLL_MS * 2)
      Object.assign(state, LOW)
      await t.after(POLL_MS * 2)
      state.pane = EMPTY
      await t.after(POLL_MS)
      Object.assign(state, TALL)
      await t.after(POLL_MS * 2)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })

    it.each([['narrower', 60, 40], ['wider', 100, 40], ['lower', 80, 14]])('first drawn in a pane made %s, and still: its No alone is free, as before', async (_how, cols, rows) => {
      const state: State = { pane: EMPTY, cols: 80, rows: 24 }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: TALL.pane.replace(/[─╌]{80}/g, (rule) => rule[0].repeat(cols)), cols, rows })
      await t.after(POLL_MS * 4)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      t.watcher.stopAll()
    })
  })

  // #6244: a command over two rows with no gutter.
  it('the open card of a command one cell too long for one row stays with its Yes, read once in between', async () => {
    const { command, wide, old, narrow } = ONE_LONG
    expect(read(old)).toMatchObject({ command, whole: true, undrawn: true })
    expect(read(narrow)).toMatchObject({ command, whole: true })
    const state: State = { pane: wide, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: old, cols: 43 })
    await t.after(POLL_MS)
    state.pane = narrow   // before its look
    await t.after(POLL_MS * 3)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    whole(t)
    expect(await t.answer('Yes')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  // Its rows are cut at a blank, as that dialog drawn at 53 columns stands on tmux 3.8 at 48.
  it('a command over two rows with no gutter, first drawn before the change: whole once drawn', async () => {
    const box = (cols: number, one: string, two: string) => narrowed(choices(boxed(60, 'touch made.txt'), '   2. Yes, and switch to auto mode').replace(' 4. No', ' 3. No')
      .replace('\n touch made.txt\n', () => `\n ${one}\n ${two}\n`), cols)
    const wide = box(53, 'cp abcde abcdefghijklmno abcdef abcdefghijklmn abcd', ' abcdefgh abcdefg'), old = narrowed(wide, 48)
    const narrow = box(48, 'cp abcde abcdefghijklmno abcdef abcdefghijklmn', ' abcd abcdefgh abcdefg')
    const command = 'cp abcde abcdefghijklmno abcdef abcdefghijklmn abcd abcdefgh abcdefg'
    for (const pane of [wide, narrow]) expect(read(pane)).toMatchObject({ command, whole: true })
    const state: State = { pane: EMPTY, cols: 53 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: old, cols: 48 })
    await t.after(POLL_MS + LOOK_MS)
    notWhole(t)
    state.pane = narrow
    await t.after(POLL_MS)
    whole(t)
    expect(t.cards().at(-1)!.question).toContain(command)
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

  describe('Codex, which draws no frame', () => {
    it('its open card keeps its Yes at the new width', async () => {
      const state: State = { pane: CODEX.wide, cols: 100, engine: 'codex' }, t = daemon(state)
      await t.after(POLL_MS)
      Object.assign(state, { pane: narrowed(CODEX.narrow, 80), cols: 80 })
      await t.after(POLL_MS * 4)
      expect(t.cards().every((card) => card.whole)).toBe(true)
      whole(t)
      expect(await t.answer(free(t)[0])).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    // Off row 1 its Yes is the computer's (#6258), and its card has it again once the cursor is back.
    it('the person\'s own cursor moved meanwhile: its No alone is free till the cursor is back', async () => {
      const state: State = { pane: CODEX.wide, cols: 100, engine: 'codex' }, t = daemon(state)
      await t.after(POLL_MS)
      const pane = narrowed(CODEX.narrow, 80), moved = pane.replace('› 1.', '  1.').replace('  2. Yes', '› 2. Yes')
      expect(read(moved, 'codex').dialog).toContain('› 2. Yes')
      Object.assign(state, { pane: moved, cols: 80 })
      await t.after(POLL_MS * 4)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      state.pane = pane
      await t.after(POLL_MS * 4)
      whole(t)
      expect(await t.answer(free(t)[0])).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('fewer of its dialog\'s rows above are there than it was told with, no call named: its No alone is free', async () => {
      const pane = screen('codex', 'approval-patch-0.180.0-80x24'), less = pane.split('\n').slice(10).join('\n')
      expect(read(pane, 'codex').dialog).toMatch(/^1 \+Release notes\n/)
      expect(read(less, 'codex')).toMatchObject({ question: read(pane, 'codex').question, rows: read(pane, 'codex').rows, dialog: expect.stringMatching(/^\+ Show details\n/) })
      const state: State = { pane, cols: 80, rows: 24, engine: 'codex', call: null }, t = daemon(state)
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

  it('its turn ends before it is drawn anew, its command one cell too long for one row: the card stays with its Yes', async () => {
    const state: State = { pane: ONE_LONG.wide, cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { pane: ONE_LONG.old, cols: 43 })
    t.watcher.linger('session', 'turn')
    await t.after(0)
    state.pane = ONE_LONG.narrow
    await t.after(POLL_MS * 3)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    expect(t.onQuestionGone).not.toHaveBeenCalled()
    expect(await t.answer('Yes')).toEqual({ ok: true })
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
    expect(t.apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ row: expect.objectContaining({ label: 'No' }) }), expect.any(String))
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

// #6253 with #6247: a line its terminal wrapped is one, wider than the pane, so its reader is told the pane's columns.
describe('a pane\'s columns go to its reader with its text', () => {
  const RUN = Array.from({ length: 7 }, (_, i) => `MadeUpValue${i}`).join(''), ROWS = [`curl https://me:${RUN.slice(0, 23)}`, RUN.slice(23, 62), `${RUN.slice(62)}@a.invalid/b`]
  const under = (pane: string) => `${'made up words '.repeat(9)}\n${pane}`

  it('at a turn\'s start, at a poll, at an answer and at a turn\'s end', async () => {
    for (const cols of [43, undefined]) {
      const state: State = { pane: under(EMPTY), cols }, t = daemon(state)
      const all = () => expect(t.given).toEqual(t.reads.mock.calls.map(() => cols))
      t.watcher.noteTurnStart('session')
      await t.after(1)
      expect(t.given).toHaveLength(1)
      all()
      state.pane = under(NARROW)
      await t.after(POLL_MS)
      expect(t.onQuestion).toHaveBeenCalledOnce()
      all()
      t.watcher.linger('session', 'turn')
      await t.after(1)
      expect(t.given).toHaveLength(3)
      all()
      expect(await t.controller.answer({ sessionId: 'session', requestId: 'qu_1', answers: { 'Which bed?': 'One' } })).toEqual(ON_COMPUTER)
      expect(t.given).toHaveLength(4)
      expect(await t.answer('Yes')).toEqual({ ok: true })
      expect(t.given.length).toBeGreaterThan(4)
      all()
      t.watcher.stopAll()
    }
  })

  it('a long run over rows under such a line: nothing of it on the card, whose Yes is the computer\'s', async () => {
    const t = daemon({ pane: under(boxed(43, 'touch made.txt', 'more', 'words').replace(' │ touch made.txt\n │ more\n │ words', () => ROWS.map((row) => ` │ ${row}`).join('\n'))), cols: 43 })
    await t.after(POLL_MS)
    notWhole(t)
    expect(t.cards()[0].question).not.toMatch(/MadeUp|Value/)
    expect((await t.answer('Yes', false)).ok).toBe(false)
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
})

// #6253 with #6247: Codex's own words and its command over two rows at the phone's width, on its real screens.
describe('Codex\'s permission of a command, its pane narrowed from 100 columns to a phone\'s', () => {
  const sweep = (name: string) => JSON.parse(readFileSync(new URL(`../engines/codex/__fixtures__/approval-sweep-${name}-0.180.0-36to200x40.json`, import.meta.url), 'utf8')) as Record<string, string>
  /** Told whole at 100 columns, then its pane made [cols] wide and not drawn anew: no card since has a Yes. */
  const changed = async (panes: Record<string, string>, cols: number) => {
    const state: State = { engine: 'codex', pane: panes[100], cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    whole(t)
    const told = t.cards().length
    Object.assign(state, { cols, pane: narrowed(panes[100], cols) })
    await t.after(POLL_MS + LOOK_MS)
    expect(t.cards().slice(told).flatMap(({ options }) => options).filter((label) => /^Yes/.test(label) && !label.endsWith('(answer on the computer)'))).toEqual([])
    return { ...t, state }
  }

  it.each([['cp', 42], ['cp', 46], ['python', 42], ['python', 48], ['touch', 36], ['touch', 48]] as const)('%s, to %i: no Yes from the change until it is drawn anew, then the same command whole, its Yes free', async (name, cols) => {
    const panes = sweep(name), t = await changed(panes, cols), told = t.cards().length
    expect((await t.answer('Yes, proceed (y)', false)).ok).toBe(false)
    expect(t.apply).not.toHaveBeenCalled()
    t.state.pane = panes[cols]
    await t.after(POLL_MS * 2 + LOOK_MS)
    expect(t.cards().length).toBeGreaterThan(told)
    whole(t)
    expect(read(panes[cols], 'codex').command).toBe(read(panes[100], 'codex').command)
    expect(t.cards().at(-1)!.question).toBe(t.cards()[0].question)
    expect(await t.answer('Yes, proceed (y)')).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledTimes(1)
  })

  it.each([48, 50, 58])('cp, to %i: no card of what the change left on the pane', async (cols) => {
    const t = await changed(sweep('cp'), cols)
    expect(read(t.state.pane, 'codex')).toMatchObject({ whole: true })
    expect(read(t.state.pane, 'codex').command).not.toBe(read(sweep('cp')[100], 'codex').command)
    expect((await t.answer('Yes, proceed (y)', false)).ok).toBe(false)
    expect(t.apply).not.toHaveBeenCalled()
  })
})

/** An answer to the card told last with all it showed, as the phone sends it. */
const reviewed = (t: Daemon, choice: string) => {
  const [, requestId, asked] = t.onQuestion.mock.lastCall!
  return t.controller.answer({ sessionId: 'session', requestId, answers: { [asked[0].key]: choice }, expectedQuestions: asked })
}

/** Codex's permission [name] at each width of its capture. */
const codexAt = (name: string) => JSON.parse(readFileSync(new URL(`../engines/codex/__fixtures__/approval-sweep-${name}-0.180.0-36to200x40.json`, import.meta.url), 'utf8')) as Record<string, string>

// #6255: a phone opens the agent, and the question it was told of is the one still there: one card, one notice.
describe('Codex\'s permission keeps its card over a change of width', () => {
  /** One notice, as a client counts them: a choice that is the computer's at one width alone is told in the card's place. */
  const one = (t: Daemon) => {
    expect(new Set(t.onQuestion.mock.calls.map(([, id]) => id)).size).toBe(1)
    expect(t.onQuestionGone).not.toHaveBeenCalled()
  }
  it.each([['cp', 100, 42], ['cp', 100, 64], ['python', 100, 42], ['python', 100, 48], ['touch', 100, 36], ['cp', 42, 100], ['touch', 48, 200]] as const)(
    '%s, %i to %i columns and back', async (name, from, to) => {
      const panes = codexAt(name), state: State = { engine: 'codex', pane: panes[from], cols: from }, t = daemon(state)
      await t.after(POLL_MS)
      whole(t)
      for (const cols of [to, from]) {
        Object.assign(state, { cols, pane: narrowed(state.pane, cols) })
        await t.after(POLL_MS)
        // Drawn anew before the look.
        state.pane = panes[cols]
        await t.after(POLL_MS * 4)
      }
      Object.assign(state, { cols: to, pane: panes[to] })
      await t.after(POLL_MS * 2)
      one(t)
      expect(await reviewed(t, 'Yes, proceed (y)')).toEqual({ ok: true })
      expect(t.apply).toHaveBeenCalledOnce()
      t.watcher.stopAll()
    })

  // Codex runs on the normal screen, where its pane breaks the old rows anew itself before Codex draws.
  it.each([['cp', 100, 42], ['cp', 42, 100], ['touch', 100, 36]] as const)('%s, %i to %i columns on the normal screen, read before Codex draws', async (name, from, to) => {
    const panes = codexAt(name), state: State = { engine: 'codex', pane: panes[from], cols: from, alternate: false }, t = daemon(state)
    await t.after(POLL_MS)
    const plain = panes[from].replace(/\x1b\[[0-9;]*m/g, '')
    Object.assign(state, { cols: to, pane: plain.split('\n').map((row) => row.trimEnd().replace(new RegExp(`(.{${to}})(?=.)`, 'g'), '$1\n')).join('\n') })
    await t.after(POLL_MS)
    state.pane = panes[to]
    await t.after(POLL_MS * 3)
    one(t)
    expect(await reviewed(t, 'Yes, proceed (y)')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  it.each([
    ['a plan', screen('codex', 'plan-implementation-0.178.0-100x30'), {}, true], ['a tool of a server', screen('codex', 'mcp-tool-approval-0.178.0-100x30'), {}, true],
    ['a command its records don\'t name', codexAt('touch')[100], { call: null }, true],
  ] as const)('the same rows in a pane of another size are the same card: %s', async (_what, pane, call, alternate) => {
    for (const size of [{ cols: 120 }, { cols: 140 }, { rows: 24 }]) {
      const state: State = { engine: 'codex', pane, cols: 100, alternate, ...call }, t = daemon(state)
      await t.after(POLL_MS)
      const yes = free(t)[0]
      Object.assign(state, size)
      await t.after(POLL_MS * 3)
      expect(t.onQuestion, JSON.stringify(size)).toHaveBeenCalledOnce()
      expect(await reviewed(t, yes)).toEqual({ ok: true })
      t.watcher.stopAll()
    }
  })

  it.each([['cp', 100, 42], ['cp', 42, 100]] as const)('an answer that finds the change of width before any poll goes in: %s, %i to %i columns', async (name, from, to) => {
    const panes = codexAt(name), state: State = { engine: 'codex', pane: panes[from], cols: from, alternate: false }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { cols: to, pane: panes[to] })
    expect(await reviewed(t, 'Yes, proceed (y)')).toEqual({ ok: true })
    expect(t.onQuestion).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  it.each([['python', 42, 100], ['python', 100, 42]] as const)('a choice that is the computer\'s at one width: %s, told at %i columns, now %i', async (name, from, to) => {
    const panes = codexAt(name), state: State = { engine: 'codex', pane: panes[from], cols: from }, t = daemon(state)
    await t.after(POLL_MS)
    const [, always] = t.cards()[0].options, mark = ' (answer on the computer)'
    expect(always.endsWith(mark)).toBe(from === 42)
    Object.assign(state, { cols: to, pane: panes[to] })
    // Before the card is told again, it is the computer's if either width has it so, its mark said or not.
    for (const answer of [t.answer, (choice: string) => reviewed(t, choice)]) expect(await answer(always)).toEqual(ON_COMPUTER)
    expect(await t.answer(always.replace(mark, ''))).toMatchObject({ ok: false })
    await t.after(POLL_MS * 3)
    one(t)
    expect(t.cards()).toHaveLength(2)
    const [, now] = t.cards()[1].options
    expect(now).toBe(from === 42 ? always.replace(mark, '') : `${always}${mark}`)
    expect(await t.answer(from === 42 ? always : now)).toEqual(ON_COMPUTER)
    expect(t.apply).not.toHaveBeenCalled()
    // A device that joins is told the card as it is now.
    t.watcher.reset()
    await t.after(POLL_MS)
    expect(t.onQuestion.mock.lastCall!.slice(1, 3)).toEqual(t.onQuestion.mock.calls[1].slice(1, 3))
    expect(await reviewed(t, from === 42 ? now : 'Yes, proceed (y)')).toEqual({ ok: true })
    t.watcher.stopAll()
  })

  // A phone draws a card anew by its id alone, so it can still show the choices told first (#6258).
  it('an answer by the choices it was told first, told again since', async () => {
    const panes = codexAt('python'), YES = 'Yes, proceed (y)'
    const run = async (pick: number, ...widths: number[]) => {
      const state: State = { engine: 'codex', pane: panes[100], cols: 100 }, t = daemon(state)
      await t.after(POLL_MS)
      const [, requestId, asked] = t.onQuestion.mock.lastCall!, choice = asked[0].options[pick]
      for (const cols of widths) {
        Object.assign(state, { cols, pane: panes[cols] })
        await t.after(POLL_MS * 3)
      }
      one(t)
      expect(t.cards()).toHaveLength(widths.length + 1)
      const answered = await t.controller.answer({ sessionId: 'session', requestId, answers: { [asked[0].key]: choice }, expectedQuestions: asked })
      expect(t.apply).toHaveBeenCalledTimes(answered.ok ? 1 : 0)
      t.watcher.stopAll()
      return [choice, answered]
    }
    expect(await run(0, 42)).toEqual([YES, { ok: true }])
    // The computer's at that width; free again where the pane shows it whole.
    expect(await run(1, 42)).toEqual([expect.stringMatching(/^Yes, and don't ask again/), ON_COMPUTER])
    expect(await run(1, 42, 100)).toEqual([expect.stringMatching(/^Yes, and don't ask again/), { ok: true }])
  })

  // The records are read a little behind the screen, so they may name the first card's call still.
  const patched = (pane: string) => { expect(pane).toContain(' 1 +Water the beds'); return pane.replace(' 1 +Water the beds', ' 1 +Flood the beds') }
  /** A command that Codex offers no `don't ask again` for. */
  const asks = (...rows: string[]) => (pane: string) => pane.replace(/^ {2}\$ touch notes\.txt *$/m, () => `  $ ${rows.join('\n  ')}`)
    .replace(/^ {2}2\. Yes, and[\s\S]*?\n {2}3\. No/m, '  2. No')
  const because = (...rows: string[]) => (pane: string) => asks('touch "$HOME"/a-', 'b')(pane).replace(/Reason: Make a made-up notes file\?/, `Reason: ${rows.join('\n  ')}?`)
  const beds = (first: string) => (pane: string) => pane.replace(/^ +1 \+Water.*\n +2 \+Cover.*$/m, () => [first, ...'abcdefg'].map((row, i) => `    ${i + 1} +${row}`).join('\n'))
  const parted = (pane: string) => { expect(pane).toMatch(/check\.py --all --verbose/); return pane.replace(/(\$ python3 scripts\/check\.py --all) (--verbose)/, '$1\n  $2') }
  it.each([
    ['another edit of the same file', 'edits', 100, 100, patched], ['another edit of the same file, over a change of width', 'edits', 100, 42, patched],
    // Neither its path nor its diff says, at another width, whether a row broke at a blank.
    ['an edit over a change of width', 'edits', 100, 42, (pane) => pane],
    ['a command of the same letters over two rows', 'touch', 100, 60, asks('touch "$HOME" then', 'rm -rf x'), asks('touch "$HOME" then rm -rf x')],
    ['a command of one word for one broken in it', 'touch', 100, 60, asks('touch "$HOME"/a-', 'b'), asks('touch "$HOME"/a-b')],
    ['a long edit with other rows over those on its pane', 'edits', 100, 120, beds('water'), beds('flood')],
    ['a command of two rows for one its pane broke there', 'touch', 60, 100, asks('touch "$HOME"/a # then', `rm -rf work-${'n'.repeat(40)}`), asks('touch "$HOME"/a # then', `rm -rf work-${'n'.repeat(40)}`)],
    ['a command its pane broke for one of two rows', 'touch', 100, 60, asks('rm -rf "$HOME"/x-', 'n'.repeat(44)), asks('rm -rf "$HOME"/x-', 'n'.repeat(44))],
    ['a command of two rows, its reason over more', 'touch', 100, 60, because('Make a made-up notes file', 'for the garden'), because('Make a made-up notes file for the garden')],
    ['a command of two rows for one of the same words', 'python', 100, 100, parted],
  ] as Array<[string, string, number, number, (pane: string) => string, ((pane: string) => string)?]>)('another card, its call not named yet: %s', async (_what, name, from, to, other, before = (pane: string) => pane) => {
    const panes = codexAt(name), state: State = { engine: 'codex', pane: before(panes[from]), cols: from }, t = daemon(state)
    await t.after(POLL_MS)
    const [, first, [{ key }]] = t.onQuestion.mock.lastCall!
    Object.assign(state, { cols: to, pane: other(panes[to]), dot: from !== to })
    expect((await t.controller.answer({ sessionId: 'session', requestId: first, answers: { [key]: 'Yes, proceed (y)' } })).ok).toBe(false)
    await t.after(POLL_MS * 3)
    expect(t.onQuestion.mock.lastCall![1]).not.toBe(first)
    expect((await t.controller.answer({ sessionId: 'session', requestId: first, answers: { [key]: 'Yes, proceed (y)' } })).ok).toBe(false)
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  // The records name the next call before a read said its own again.
  it.each([['touch', 100, 120], ['touch', 100, 42], ['edits', 100, 100], ['edits', 100, 120], ['touch', 100, 100, 'touch api_key=sk-ant-api03-made-up-made-up-made-up'], ['touch', 100, 120, 'touch api_key=sk-ant-api03-made-up-made-up-made-up']] as Array<[string, number, number, string?]>)('the next call\'s, its rows the same: %s, %i to %i columns %s', async (name, from, to, keyed) => {
    const sweep = codexAt(name), panes = keyed ? { [from]: asks(keyed)(sweep[from]), [to]: asks(keyed)(sweep[to]) } : sweep, state: State = { engine: 'codex', pane: panes[from], cols: from, asking: '1766538000000|', call: 'first' }, t = daemon(state)
    await t.after(POLL_MS * (from === to ? 2 : 1))
    const [, first, [{ key }]] = t.onQuestion.mock.lastCall!, no = free(t).at(-1)!
    if (keyed) expect(key).not.toContain('made-up')
    Object.assign(state, { cols: to, pane: panes[to], asking: '1766538000000|first', call: 'second', dot: from !== to })
    for (const wait of [0, POLL_MS * 3]) {
      await t.after(wait)
      expect((await t.controller.answer({ sessionId: 'session', requestId: first, answers: { [key]: no } })).ok).toBe(false)
    }
    expect(t.onQuestion.mock.lastCall![1]).not.toBe(first)
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })

  // Nothing but its rows says whose it is then, so they say it alone where they stay.
  const boxed = screen('claude', 'permission-width-2.1.358-100x40')
  it.each([
    ['Codex, its rows broken elsewhere', 'codex', 42, codexAt('touch')[100], codexAt('touch')[42]],
    ['Claude Code, its rows broken elsewhere', 'claude', 43, boxed, screen('claude', 'permission-width-2.1.358-43x40')],
    ['Claude Code, its rows the same', 'claude', 96, boxed, stripVTControlCharacters(boxed).replace(/[─╌▔]{100}/g, (rule) => rule.slice(0, 96))],
  ] as const)('no call named at either width: %s', async (_what, engine, cols, wide, other) => {
    const state: State = { engine, pane: wide, cols: 100, call: null }, t = daemon(state)
    await t.after(POLL_MS * 2)
    const [, first] = t.onQuestion.mock.lastCall!
    Object.assign(state, { cols, pane: other, dot: true })
    await t.after(POLL_MS * 4)
    expect(t.onQuestion.mock.lastCall![1]).not.toBe(first)
    t.watcher.stopAll()
  })

  // #6258: its yes needs the command its records name too, and over a width the card needs both.
  describe('beside the commands its records have open', () => {
    const YES = 'Yes, proceed (y)', TOUCH = 'touch notes.txt'
    const at = (cols: number, pane = codexAt('touch')[cols]) => ({ cols, pane })
    it.each([['read before it is told', [TOUCH]], ['read once it is told', null]])('one card over a change of width, its yes with it: %s', async (_when, first) => {
      const state: State = { engine: 'codex', ...at(100), commands: first }, t = daemon(state)
      await t.after(POLL_MS)
      expect(free(t).includes(YES)).toBe(first !== null)
      state.commands = [TOUCH]
      await t.after(POLL_MS * 2)
      expect(free(t)).toContain(YES)
      for (const cols of [42, 100, 42]) {
        Object.assign(state, at(cols))
        await t.after(POLL_MS * 3)
      }
      one(t)
      expect(free(t)).toContain(YES)
      expect(await reviewed(t, YES)).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it.each([['another command', ['touch other.txt']], ['none known', null]])('the same to the letter on both panes, the records say %s: its yes is the computer\'s', async (_what, commands) => {
      const state: State = { engine: 'codex', ...at(100), commands: [TOUCH] }, t = daemon(state)
      await t.after(POLL_MS * 2)
      const [, requestId, [{ key }]] = t.onQuestion.mock.lastCall!, first = () => t.controller.answer({ sessionId: 'session', requestId, answers: { [key]: YES } })
      Object.assign(state, at(42), { commands })
      expect((await first()).ok).toBe(false)
      await t.after(POLL_MS * 3)
      expect((await first()).ok).toBe(false)
      expect(free(t)).toEqual([expect.stringMatching(/^No\b/)])
      expect(t.apply).not.toHaveBeenCalled()
      t.watcher.stopAll()
    })

    it('its record not read as its pane changes: its no goes in, and the card is one, its yes back once it is read', async () => {
      const state: State = { engine: 'codex', ...at(100), commands: [TOUCH] }, t = daemon(state)
      await t.after(POLL_MS * 2)
      const no = free(t).at(-1)!
      Object.assign(state, at(42), { commands: null })
      expect(await t.tapped(0, YES)).toEqual(ON_COMPUTER)
      await t.after(POLL_MS * 2)
      expect(free(t)).toEqual([no])
      state.commands = [TOUCH]
      await t.after(POLL_MS * 2)
      one(t)
      expect(free(t)).toContain(YES)
      state.commands = null
      expect(await t.tapped(0, no)).toEqual({ ok: true })
      t.watcher.stopAll()
    })

    it('the records name it, its rows don\'t say it is the one told: a card of its own, with its own yes', async () => {
      const rows = asks('touch "$HOME"/a-', 'b'), state: State = { engine: 'codex', ...at(100, rows(codexAt('touch')[100])), commands: ['touch "$HOME"/a-\nb'] }, t = daemon(state)
      await t.after(POLL_MS * 2)
      const [, requestId, [{ key }]] = t.onQuestion.mock.lastCall!
      expect(free(t)).toContain(YES)
      Object.assign(state, at(60, rows(codexAt('touch')[60])), { dot: true })
      await t.after(POLL_MS * 3)
      expect(t.onQuestion.mock.lastCall![1]).not.toBe(requestId)
      expect((await t.controller.answer({ sessionId: 'session', requestId, answers: { [key]: YES } })).ok).toBe(false)
      expect(t.apply).not.toHaveBeenCalled()
      expect(await t.answer(YES)).toEqual({ ok: true })
      t.watcher.stopAll()
    })
  })

  it.each([['another command', 'python', 42], ['a command drawn over two rows', 'cp', 50], ['no call its records name', 'cp', 42, null], ['another call', 'cp', 42, 'toolu_3']] as const)('another card: %s', async (_what, name, cols, call?: string | null) => {
    const state: State = { engine: 'codex', pane: codexAt('cp')[100], cols: 100 }, t = daemon(state)
    await t.after(POLL_MS)
    const [, first] = t.onQuestion.mock.lastCall!
    Object.assign(state, { cols, pane: codexAt(name)[cols], ...(call !== undefined && { call }) })
    await t.after(POLL_MS * 3)
    expect(t.onQuestion.mock.lastCall![1]).not.toBe(first)
    expect((await t.controller.answer({ sessionId: 'session', requestId: first, answers: { [t.cards()[0].question]: 'Yes, proceed (y)' } })).ok).toBe(false)
    expect(t.apply).not.toHaveBeenCalled()
    t.watcher.stopAll()
  })
})

// #6255: the same words asked again by the engine's next call, the first answered at the computer between two reads.
describe('two equal permissions one after the other are two, each with its own answer', () => {
  const codex = codexAt('touch'), claude = { 100: screen('claude', 'permission-width-2.1.358-100x40'), 43: screen('claude', 'permission-width-2.1.358-43x40') } as Record<number, string>
  it.each([['codex', 100, 100], ['codex', 100, 42], ['codex', 42, 100], ['claude', 100, 100], ['claude', 100, 43], ['claude', 43, 100]] as const)('%s, at %i and at %i columns', async (engine, from, to) => {
    const panes = engine === 'codex' ? codex : claude, yes = engine === 'codex' ? 'Yes, proceed (y)' : 'Yes'
    const state: State = { engine, pane: panes[from], cols: from, asking: '1766538000000|', call: 'first' }, t = daemon(state)
    await t.after(POLL_MS * 2)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    const [, first, [{ key }]] = t.onQuestion.mock.lastCall!
    // Something else on the pane is drawn too, or no card at another size has a Yes (#6247).
    Object.assign(state, { pane: panes[to], cols: to, asking: '1766538000000|first', call: 'second', dot: from !== to })
    // Answered before the next read, the first card's answer is no answer to the second.
    expect((await t.controller.answer({ sessionId: 'session', requestId: first, answers: { [key]: yes } })).ok).toBe(false)
    await t.after(POLL_MS * 4)
    expect(t.onQuestion.mock.calls.slice(1).map(([, id]) => id)).toEqual(from === to ? [expect.not.stringMatching(first)] : expect.not.arrayContaining([first]))
    expect(await t.controller.answer({ sessionId: 'session', requestId: first, answers: { [key]: yes } })).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(t.apply).not.toHaveBeenCalled()
    expect(await t.answer(yes)).toEqual({ ok: true })
    expect(t.apply).toHaveBeenCalledOnce()
    t.watcher.stopAll()
  })

  // The records are read a little behind the screen: what they say as a card is told may be of the call before.
  it.each([['codex', codex[100]], ['claude', claude[100]]] as const)('%s: the call its records name only after it was told makes no second card', async (engine, pane) => {
    const state: State = { engine, pane, cols: 100, asking: '1766538000000|', call: 'before' }, t = daemon(state)
    await t.after(POLL_MS)
    Object.assign(state, { asking: '1766538000000|before', call: 'its own' })
    await t.after(POLL_MS * 4)
    expect(t.onQuestion).toHaveBeenCalledOnce()
    expect((await t.answer(engine === 'codex' ? 'Yes, proceed (y)' : 'Yes')).ok).toBe(true)
    t.watcher.stopAll()
  })
})
