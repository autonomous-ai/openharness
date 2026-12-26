/**
 * A pane question with a key in it, as Claude Code and Codex paint it: the screen reading masks it, so the question
 * every client is shown holds `[secret]`, and an answer to a masked option still selects its own row by its number,
 * never by typing the label. Captures are the recorded ones (lib/__fixtures__) with a key written into them; every
 * secret is fake, joined at run time.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screenFor } from './screens.js'
import { stripAnsi } from './kit/pane.js'
import type { QuestionView, ShapedQuestion } from './facets/screen.js'
import { AskQuestionController, QuestionWatcher } from '../lib/questionController.js'
import type { RegisteredSession } from '../lib/registry.js'

const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const OTHER_KEY = fake('sk-', 'Other0Key'.repeat(3))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

const fixture = (name: string) => readFileSync(new URL(`../lib/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
/** The capture with each [from] (found once) written over by its [to]. */
function edit(capture: string, edits: Array<[string, string]>): string {
  return edits.reduce((text, [from, to]) => {
    expect(text.split(from).length - 1, from).toBe(1)
    return text.replace(from, to)
  }, capture)
}
/** Codex's capture draws two of its question's four answers (#6258): here those two are all. */
const CODEX = edit(fixture('question-codex'), [['option 1/4', 'option 1/2']])
type Engine = 'claude' | 'codex'
const read = (engine: Engine, capture: string): QuestionView => {
  const view = screenFor(engine).inspect(capture).question
  if (view?.kind !== 'question') throw new Error('no question read')
  return view
}

// A question and its first option, each holding a key; and the same capture with its first two options each holding one.
const asked: Record<string, { engine: Engine; capture: string; question: string; option: string }> = {
  'Claude Code': {
    engine: 'claude',
    capture: edit(fixture('question-single'), [
      ['Which drink would you like?', `Which drink goes with ${KEY}?`],
      ['\u001b[38;5;153mTea\u001b[39m', `\u001b[38;5;153mTea ${KEY}\u001b[39m`],
    ]),
    question: 'Which drink goes with [secret]?',
    option: 'Tea [secret]',
  },
  Codex: {
    engine: 'codex',
    capture: edit(CODEX, [
      ['Which colour should the demo use?', `Which colour goes with ${KEY}?`],
      ['1. Red ', `1. Red ${KEY} `],
    ]),
    question: 'Which colour goes with [secret]?',
    option: 'Red [secret]',
  },
}
const alike: Record<string, { engine: Engine; capture: string; options: string[] }> = {
  'Claude Code': {
    engine: 'claude',
    capture: edit(fixture('question-single'), [
      ['\u001b[38;5;153mTea\u001b[39m', `\u001b[38;5;153mTea ${KEY}\u001b[39m`],
      ['2.\u001b[39m Coffee', `2.\u001b[39m Tea ${OTHER_KEY}`],
    ]),
    options: ['(1) Tea [secret]', '(2) Tea [secret]'],
  },
  Codex: {
    engine: 'codex',
    capture: edit(CODEX, [['1. Red ', `1. Red ${KEY} `], ['2. Green ', `2. Red ${OTHER_KEY} `]]),
    options: ['(1) Red [secret]', '(2) Red [secret]'],
  },
}

const session = () => ({ agentId: 'agent', sessionId: 'session', engine: 'claude', active: true }) as RegisteredSession
/**
 * A controller over a pane that shows [panes] in turn, the next once a step is applied; [held] is the watcher's
 * held id, as the core wires it (core/questions.ts).
 */
function answering(engine: Engine, panes: string[], held?: (sessionId: string, view: QuestionView) => string | undefined) {
  let pane = 0
  const current = { ...session(), engine }
  const apply = vi.fn(async () => { pane++; return true })
  const sendKey = vi.fn(async () => true), sendText = vi.fn(async () => true)
  const controller = new AskQuestionController({
    getSession: () => current, capture: async () => panes[pane] ?? '', sendKey, sendText, wait: async () => {},
    readQuestion: (_session, capture) => screenFor(engine).inspect(capture).question,
    questionControlFor: () => ({ apply }), heldRequestId: held, asking: () => '1|a',
  })
  return { controller, apply, sendKey, sendText, current }
}

afterEach(() => { vi.useRealTimers() })

// A card with a key in what it approves is not whole: its yes is the computer's, its No answered from afar (#6063).
describe('a Claude Code permission with a key in it', () => {
  const capture = edit(readFileSync(new URL('./claude/__fixtures__/permission-edit-2.1.357-100x30.txt', import.meta.url), 'utf8'), [
    [' \u001b[38;5;248mnotes.txt\n', ` \u001b[38;5;248mnotes-${KEY}.txt\n`],
  ])

  it('is read masked, not whole, its No alone free', () => {
    const view = read('claude', capture)
    expect(view.question).toBe('Not the whole command: Approve Edit file: notes-[secret].txt')
    // `dialog` stays as painted (maskPaneView), apart from this item.
    expect(leaks(JSON.stringify({ ...view, dialog: undefined }), KEY)).toBe(false)
    expect(view.rows.filter((row) => !row.onComputer).map((row) => row.label)).toEqual(['No'])
  })

  it('takes its No from afar by its row, never typing it', async () => {
    const view = read('claude', capture)
    const { controller, apply, sendText } = answering('claude', [capture])
    expect(await controller.answer({ agentId: 'agent', answers: { [view.question]: 'No' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ kind: 'select', row: view.rows[2] }), undefined)
    expect(sendText).not.toHaveBeenCalled()
  })
})

describe('a pane question with a key in it', () => {
  it.each(Object.entries(asked))('%s: is read masked', (_name, { engine, capture, question, option }) => {
    const view = read(engine, capture)
    expect(view.question).toBe(question)
    expect(view.rows[0].label).toBe(option)
    expect(leaks(view.question, KEY)).toBe(false)
    expect(leaks(view.rows[0].label, KEY)).toBe(false)
  })

  it.each(Object.entries(asked))('%s: answering the masked option selects its row, never typing the label', async (_name, { engine, capture, question, option }) => {
    const { controller, apply, sendKey, sendText } = answering(engine, [capture])
    expect(await controller.answer({ agentId: 'agent', answers: { [question]: option } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ kind: 'select', row: read(engine, capture).rows[0] }), undefined)
    expect(sendKey).not.toHaveBeenCalled()
    expect(sendText).not.toHaveBeenCalled()
  })

  it.each(Object.entries(alike))('%s: answering the second of two options that mask alike selects the second row', async (_name, { engine, capture, options }) => {
    const view = read(engine, capture)
    expect(view.rows.slice(0, 2).map((row) => row.label)).toEqual(options)
    const { controller, apply, sendText } = answering(engine, [capture])
    expect(await controller.answer({ agentId: 'agent', answers: { [view.question]: options[1] } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ kind: 'select', row: view.rows[1] }), undefined)
    expect(sendText).not.toHaveBeenCalled()
  })

  it('answering the second of two long options that mask alike, cut to 80 bytes as the dial sends it, selects the second row', async () => {
    const tail = 'with oat milk and no sugar, served hot in the tall blue mug by the window'
    const capture = edit(fixture('question-single'), [
      ['\u001b[38;5;153mTea\u001b[39m', `\u001b[38;5;153mTea ${KEY} ${tail}\u001b[39m`],
      ['2.\u001b[39m Coffee', `2.\u001b[39m Tea ${OTHER_KEY} ${tail}`],
    ])
    const view = read('claude', capture)
    const label = view.rows[1].label
    expect(Buffer.byteLength(label)).toBeGreaterThan(80)
    const { controller, apply, sendText } = answering('claude', [capture])
    expect(await controller.answer({ agentId: 'agent',
      answers: { [view.question]: Buffer.from(label).subarray(0, 80).toString() } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ kind: 'select', row: view.rows[1] }), undefined)
    expect(sendText).not.toHaveBeenCalled()
  })

  it('a permission whose command holds a key across the title\'s 160-character cut shows no part of it', () => {
    const command = `curl -s https://api.example.com/v1/${'x'.repeat(88)}?key=${KEY}`
    const capture = edit(fixture('permission-claude'), [
      ['   curl -s https://api.coingecko.com/api/v3/simple/price?ids=bitcoin', `   ${command}`],
    ])
    expect(`Approve Bash command: ${command}`.indexOf(KEY)).toBeLessThan(159)
    const view = read('claude', capture)
    expect(leaks(view.question, KEY)).toBe(false)
    expect(view.question).toBe('Approve Bash command: curl -s…')
  })

  it.each(Object.entries(asked))('%s: the question a watcher announces holds [secret]', async (_name, { engine, capture }) => {
    vi.useFakeTimers()
    const current = { ...session(), engine }
    const onQuestion = vi.fn()
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => capture, hasDevice: () => true,
      readPane: (_session, pane) => screenFor(engine).inspect(pane), onQuestion })
    watcher.start(current.sessionId)
    await vi.advanceTimersByTimeAsync(1_500)
    watcher.stopAll()
    expect(onQuestion).toHaveBeenCalledOnce()
    const [shaped] = onQuestion.mock.calls[0][2] as ShapedQuestion[]
    expect(shaped.q).toContain('[secret]')
    expect(leaks(JSON.stringify([shaped.q, shaped.options]), KEY)).toBe(false)
  })
})

/**
 * A key longer than the pane is wide: Claude Code breaks it at the pane's edge, and the reading keeps one screen line for
 * an option, a question or a permission's title, so it holds only a part of the key, too short for a shape. No recorded
 * capture has such a key, so these are built from the recorded ones (120 columns) and, for the permission, its shape.
 */
describe('a key the pane broke at its edge', () => {
  const LONG = fake('sk-proj-', 'Ab3dEf6hIj9lMn2pQr5tUv8x'.repeat(4), 'Wy1zKa4cOe7gSi0k')
  const width = (capture: string, line: number) => stripAnsi(capture).split('\n')[line].trimEnd().length

  it('an option whose key the pane broke shows no part of it', () => {
    const label = `Tea ${'with milk '.repeat(10)}${LONG.slice(0, 11)}`
    const capture = edit(fixture('question-single'), [
      ['\u001b[38;5;153mTea\u001b[39m', `\u001b[38;5;153m${label}\u001b[39m\n     ${LONG.slice(11)}`],
    ])
    expect(width(capture, 36)).toBe(120)
    const view = read('claude', capture)
    expect(leaks(view.rows[0].label, LONG)).toBe(false)
    expect(view.rows[0].label).toBe(`Tea ${'with milk '.repeat(10).trimEnd()}…`)
  })

  it('a question whose key the pane broke shows no part of it', () => {
    const capture = edit(fixture('question-single'), [
      ['Which drink would you like?', `Which drink goes with ${LONG.slice(0, 98)}\n${LONG.slice(98)} today?`],
    ])
    expect(width(capture, 34)).toBe(120)
    const view = read('claude', capture)
    expect(leaks(view.question, LONG)).toBe(false)
    expect(view.question).toBe('…today?')
  })

  it('a permission whose command the pane broke shows no part of it in its title', () => {
    const lead = '   curl -s https://api.example.com/v1/prices/bitcoin/daily?currency=usd -H \'x-api-key: '
    const head = LONG.slice(0, 100 - lead.length)
    expect(head).toHaveLength(13)
    // Claude Code's permission prompt as permission-claude.txt paints it, on a 100-column pane.
    const capture = [
      '❯ Fetch the price.', '', '─'.repeat(100), ' Bash command', '',
      `${lead}${head}`, `   ${LONG.slice(head.length, head.length + 97)}`, `   ${LONG.slice(head.length + 97)}'`, '   Fetch the price', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend · ctrl+e to explain',
    ].join('\n')
    const view = read('claude', capture)
    expect(view.permission).toBe(true)
    expect(leaks(view.question, LONG)).toBe(false)
    expect(view.question).toBe(`Approve Bash command: ${lead.trim()}…`)
  })
})

/**
 * Claude Code's dialog of several questions, one tab each: the tab bar names them in order and paints the one on
 * screen on a background, as it paints its lone tab (lib/__fixtures__/question-single.txt). Two questions whose keys
 * differ mask to the same words, so each gains its tab's place, and a device answers each in its own.
 */
describe('two tabbed questions that mask to the same words', () => {
  const on = (text: string) => `\u001b[38;5;16m\u001b[48;5;153m${text}\u001b[39m\u001b[49m`
  const tabbed = (tab: 1 | 2, key: string) => [
    '❯ Ask me two questions in ONE AskUserQuestion call.',
    '─'.repeat(60),
    `←  ${tab === 1 ? on(' ☐ Deploy ') : ' ☒ Deploy '}${tab === 2 ? on(' ☐ Rotate ') : ' ☐ Rotate '} ✔ Submit  →`,
    '',
    `Use ${key} for this step?`,
    '',
    // Not an approval's rows: those never keep an id by their words, so they could not show two questions merging.
    '❯ 1. Red',
    '  2. Green',
    '  3. Type something.',
    '─'.repeat(60),
    '  4. Chat about this',
    '',
    'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
  ].join('\n')

  it('reads each with its tab\'s place when the pane broke their keys over two lines', () => {
    // 80-character keys on a 60-column pane: the head ends the first line, the rest starts the line the reading keeps.
    const keys = [fake('sk-proj-', 'Ab3dEf6hIj9lMn2pQr5tUv8x'.repeat(3)), fake('sk-proj-', 'Zq8wXe5rTy2uIo9pAs6dFg3h'.repeat(3))]
    const broken = (tab: 1 | 2) => tabbed(tab, keys[tab - 1]).replace(`Use ${keys[tab - 1]} for this step?`,
      `Use ${keys[tab - 1].slice(0, 56)}\n${keys[tab - 1].slice(56)} for this step?`)
    expect(stripAnsi(broken(1)).split('\n')[4]).toHaveLength(60)
    const questions = [read('claude', broken(1)).question, read('claude', broken(2)).question]
    expect(questions).toEqual(['(1) …for this step?', '(2) …for this step?'])
    expect(questions.some((q) => keys.some((key) => leaks(q, key)))).toBe(false)
  })

  it('reads each with its tab\'s place', () => {
    expect(read('claude', tabbed(1, KEY)).question).toBe('(1) Use [secret] for this step?')
    expect(read('claude', tabbed(2, OTHER_KEY)).question).toBe('(2) Use [secret] for this step?')
  })

  it('are both answerable from a device, each in its own place', async () => {
    vi.useFakeTimers()
    const { controller, apply, sendText, current } = answering('claude', [tabbed(1, KEY), tabbed(2, OTHER_KEY), fixture('question-review')],
      (sessionId, view) => watcher.heldRequestId(sessionId, view))
    const announced: Array<{ requestId: string; shaped: ShapedQuestion }> = []
    let pane = () => tabbed(1, KEY)
    const watcher = new QuestionWatcher({ getSession: () => current, capture: async () => pane(), hasDevice: () => true, asking: () => '1|a',
      readPane: (_session, capture) => screenFor('claude').inspect(capture),
      onQuestion: (_session, requestId, shaped) => { announced.push({ requestId, shaped: shaped[0] }) } })
    watcher.start(current.sessionId)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(announced.map(({ shaped }) => shaped.q)).toEqual(['(1) Use [secret] for this step?'])
    expect(await controller.answer({ agentId: 'agent', requestId: announced[0].requestId,
      answers: { [announced[0].shaped.key]: 'Red' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'select', row: expect.objectContaining({ number: '1', label: 'Red' }) }), undefined)

    // The dialog moved on to the second tab: a question of its own, announced under an id of its own.
    pane = () => tabbed(2, OTHER_KEY)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(announced.map(({ shaped }) => shaped.q)).toEqual(['(1) Use [secret] for this step?', '(2) Use [secret] for this step?'])
    expect(announced[1].requestId).not.toBe(announced[0].requestId)
    expect(await controller.answer({ agentId: 'agent', requestId: announced[1].requestId,
      answers: { [announced[1].shaped.key]: 'Green' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledTimes(3)
    expect(apply).toHaveBeenNthCalledWith(2, expect.objectContaining({ kind: 'select', row: expect.objectContaining({ number: '2', label: 'Green' }) }), undefined)
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'review' }), undefined)
    expect(sendText).not.toHaveBeenCalled()
    watcher.stopAll()
  })
})

/**
 * Codex's questions of one call, one a screen under its `Question n/m` line (lib/__fixtures__/question-codex.txt). Two
 * that differ only by a key mask to the same words, so each gains its place from that line, and a device answers each
 * in its own.
 */
describe('two Codex questions that mask to the same words', () => {
  const asking = (place: 1 | 2, key: string) => edit(CODEX, [
    ['Question 1/1 (1 unanswered)', `Question ${place}/2 (${3 - place} unanswered)`],
    ['Which colour should the demo use?', `Which colour goes with ${key}?`],
  ])
  const first = asking(1, KEY), second = asking(2, OTHER_KEY)

  it('reads each with its place', () => {
    expect(read('codex', first).question).toBe('(1) Which colour goes with [secret]?')
    expect(read('codex', second).question).toBe('(2) Which colour goes with [secret]?')
  })

  it('a question with no Question n/m line gains no place', () => {
    const lone = edit(first, [['Question 1/2 (2 unanswered)', '']])
    expect(read('codex', lone).question).toBe('Which colour goes with [secret]?')
  })

  it('are both announced and answered, each in its own place, and a late answer to the first is never typed into the second', async () => {
    vi.useFakeTimers()
    let watcher: QuestionWatcher | undefined
    const { controller, apply, sendText, current } = answering('codex', [first, second], (s, v) => watcher?.heldRequestId(s, v))
    const announced: Array<{ requestId: string; shaped: ShapedQuestion }> = []
    let pane = first
    watcher = new QuestionWatcher({ getSession: () => current, capture: async () => pane, hasDevice: () => true, asking: () => '1|a',
      readPane: (_session, capture) => screenFor('codex').inspect(capture),
      onQuestion: (_session, requestId, shaped) => { announced.push({ requestId, shaped: shaped[0] }) } })
    watcher.start(current.sessionId)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(await controller.answer({ agentId: 'agent', requestId: announced[0].requestId,
      answers: { [announced[0].shaped.key]: 'Red' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'select', row: expect.objectContaining({ number: '1', label: 'Red' }) }), undefined)

    pane = second
    await vi.advanceTimersByTimeAsync(1_500)
    watcher.stopAll()
    expect(announced.map(({ shaped }) => shaped.q)).toEqual(['(1) Which colour goes with [secret]?', '(2) Which colour goes with [secret]?'])
    expect(announced[1].requestId).not.toBe(announced[0].requestId)
    // The first question's answer, sent again or late, finds the second on screen: nothing is typed.
    expect(await controller.answer({ agentId: 'agent', requestId: announced[0].requestId,
      answers: { [announced[0].shaped.key]: 'Red' } })).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(apply).toHaveBeenCalledOnce()
    expect(await controller.answer({ agentId: 'agent', requestId: announced[1].requestId,
      answers: { [announced[1].shaped.key]: 'Green' } })).toEqual({ ok: true })
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'select', row: expect.objectContaining({ number: '2', label: 'Green' }) }), undefined)
    expect(sendText).not.toHaveBeenCalled()
  })
})
