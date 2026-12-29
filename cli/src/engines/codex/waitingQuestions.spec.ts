import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskQuestionController, QuestionWatcher, questionRequestId, type QuestionView } from '../../lib/askQuestion.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { isApprovalDialog } from '../kit/questionPane.js'
import { readCapture } from '../waitingScreens/readCapture.js'
import { screen } from './screen.js'

/**
 * Codex 0.178.0's approvals and questions (#5623), read by the parsers Harness already runs: real captures at 100x30,
 * 80x24 and 60x20, and from source where no fake reached the screen (__fixtures__/README.md). An approval is a
 * `permission` the dial answers; an MCP tool approval, an MCP form and request_user_input stay questions the dial
 * answers, never a dialog the person must answer in the terminal (the spec's rule A). A plugin's user verification is
 * answered on the computer: it is the verify dialog (waitingDialogs.spec.ts).
 */
const sizes = (name: string) => ['100x30', '80x24', '60x20'].map(size => `${name}-0.178.0-${size}.txt`)

// No fake reached the network approval: proxy policy refused the host before any prompt (README).
const PERMISSIONS = ['approval-network-0.178.0-from-source.txt', ...sizes('approval-terminal-input'),
  ...sizes('approval-patch'), ...sizes('permissions-request')]
const QUESTIONS = [...sizes('mcp-tool-approval'), ...sizes('mcp-elicitation'), ...sizes('request-user-input')]
// Plan mode's `Implement this plan?` (#5653): a permission too, its own describe below pins its three rows.
const PLAN = sizes('plan-implementation')
const CAPTURES = [...PERMISSIONS, ...QUESTIONS, ...PLAN]
const FIXTURES = 'engines/codex/__fixtures__/'
const dir = new URL('./__fixtures__/', import.meta.url)
const own = (name: string) => readFileSync(new URL(name, dir), 'utf8')
const prefixes = [...new Set(CAPTURES.map(file => file.replace(/-0\.178\.0-.*$/, '-0.178.0-')))]
const read = (file: string, kind: 'permission' | 'question') =>
  readCapture('codex', { file: FIXTURES + file, version: '0.178.0' }, kind)

/** A capture's rows and footer (its first row to its last line) above the composer of a ready idle pane, as a reply or
 *  the scrollback would show them once the approval is answered. */
const aboveReadyComposer = (capture: string) => {
  const lines = capture.replace(/\n+$/, '').split('\n')
  const first = lines.findIndex(line => /^\s*[›❯>]?\s*1\.\s/.test(stripVTControlCharacters(line)))
  const idle = own('codex-0.178.0-idle-100x30.txt').split('\n')
  const rule = idle.findIndex(line => /^─{3,}\s*$/.test(stripVTControlCharacters(line)))
  return [...idle.slice(0, rule), ...lines.slice(first), '', ...idle.slice(rule)].join('\n')
}

describe('Codex 0.178.0 approvals and questions', () => {
  it('reads every capture of these screens here', () => {
    expect([...CAPTURES].sort())
      .toEqual(readdirSync(dir).filter(name => prefixes.some(prefix => name.startsWith(prefix))).sort())
  })

  it.each(PERMISSIONS)('reads %s as a permission the dial answers', (file) => {
    const reading = screen.inspect(own(file))
    expect(reading).toMatchObject({ messageHold: 'permission_open', dialog: null, question: { kind: 'question' } })
    const question = reading.question!
    if (question.kind !== 'question') throw new Error('not a question')
    expect(isApprovalDialog(question)).toBe(true)
    expect(question.rows.length).toBeGreaterThanOrEqual(2)
    expect(read(file, 'permission')).toBe('reads')
  })

  it.each(QUESTIONS)('reads %s as a question the dial answers', (file) => {
    const reading = screen.inspect(own(file))
    expect(reading).toMatchObject({ messageHold: 'question_open', dialog: null, question: { kind: 'question' } })
    const question = reading.question!
    if (question.kind !== 'question') throw new Error('not a question')
    expect(isApprovalDialog(question)).toBe(false)
    expect(question.rows.length).toBeGreaterThanOrEqual(2)
    // A pane that cut the question's top would read it `partial`, joined to its hook's question (#4872): no capture
    // here is cut, 60x20 included, so each is whole.
    expect(question.partial).toBeFalsy()
    expect(read(file, 'question')).toBe('reads')
  })

  // A business workspace out of credits asks whether to tell its owner: a yes/no wait, its `Yes (y)` first.
  it('reads the workspace-owner nudge as a permission', () => {
    expect(screen.inspect(own('workspace-owner-nudge-0.178.0-from-source.txt')).messageHold).toBe('permission_open')
  })

  it.each(CAPTURES)('reads no question from %s\'s rows above a ready composer', (file) => {
    expect(screen.inspect(aboveReadyComposer(own(file))))
      .toMatchObject({ question: null, dialog: null, messageHold: null })
  })
})

/** A capture with each line its pattern first finds put in place of the lines given, none to drop it. */
const replaced = (capture: string, edits: Array<[from: RegExp, to: string[]]>) => {
  const lines = capture.split('\n')
  for (const [from, to] of edits) {
    const at = lines.findIndex(line => from.test(stripVTControlCharacters(line)))
    expect(at, String(from)).toBeGreaterThanOrEqual(0)
    lines.splice(at, 1, ...to)
  }
  return lines.join('\n')
}

/** Codex's usage upsell, its Luna Reserve form (from source, README): every row buys credits, upgrades or keeps the
 *  cheaper model, none of them a dial's to pick (#5653). */
describe('the Luna Reserve upsell (#5653)', () => {
  const upsell = own('luna-reserve-upsell-0.178.0-from-source.txt')
  // The usage-limit form of the same view: the server's title and description, a single CTA, the picker's footer.
  const usageLimit = replaced(upsell, [
    [/You’re now using Luna/, ['  Usage limit reached']],
    [/Add credits or upgrade to continue/, ['  Your included usage is exhausted. Choose an option below to continue.']],
    [/^\s*1\. Add credits\s*$/, ['› 1. Add credits']],
    [/^\s*› 2\. Upgrade\s*$/, []],
    [/Continue with Luna Reserve/, []],
    [/Press enter to confirm or esc to continue working/, ['  enter select · esc back']],
  ])

  it('offers the dial no row of the Luna Reserve upsell, which buys credits or upgrades', () => {
    expect(screen.inspect(upsell)).toMatchObject({ question: null, dialog: null, messageHold: 'menu_open' })
  })

  it.each<[string, string]>([
    ['its CTAs worded as an approval', replaced(upsell, [
      [/^\s*1\. Add credits\s*$/, ['  1. Yes, add credits']], [/^\s*› 2\. Upgrade\s*$/, ['› 2. No, keep Luna']]])],
    ['its first row picked', replaced(upsell, [
      [/^\s*1\. Add credits\s*$/, ['› 1. Add credits']], [/^\s*› 2\. Upgrade\s*$/, ['  2. Upgrade']]])],
    ['the usage-limit form', usageLimit],
    ['the usage-limit form, its CTAs worded as an approval', replaced(usageLimit, [
      [/^\s*› 1\. Add credits\s*$/, ['› 1. Continue with credits', '  2. Cancel']]])],
    // Any width a client opens, 40 columns up: a pane under 53 columns wraps the footer, one under 74 the usage-limit
    // form's description, and the server may send three CTAs.
    ['the Luna Reserve form wrapped at 40 columns', replaced(upsell, [
      [/You’re now using Luna/, ['  You’re now using Luna, a faster', '  model for simpler tasks.']],
      [/Add credits or upgrade/, ['  Add credits or upgrade to continue', '  using the most advanced models.']],
      [/Press enter to confirm/, ['  Press enter to confirm or esc to', '  continue working']],
    ])],
    ['the Luna Reserve form wrapped at 52 columns, one CTA', replaced(upsell, [
      [/You’re now using Luna/, ['  You’re now using Luna, a faster model for', '  simpler tasks.']],
      [/Add credits or upgrade/, ['  Add credits or upgrade to continue using the', '  most advanced models.']],
      [/^\s*1\. Add credits\s*$/, ['› 1. Add credits']], [/^\s*› 2\. Upgrade\s*$/, []],
      [/^\s*3\. Continue with Luna Reserve/, ['  2. Continue with Luna Reserve']],
      [/Press enter to confirm/, ['  Press enter to confirm or esc to continue', '  working']],
    ])],
    ['the usage-limit form wrapped at 40 columns, its CTAs worded as an approval', replaced(usageLimit, [
      [/Your included usage/, ['  Your included usage is exhausted.', '  Choose an option below to continue.']],
      [/^\s*› 1\. Add credits\s*$/, ['› 1. Yes, add credits', '  2. No, keep waiting']],
    ])],
    ['the usage-limit form wrapped at 60 columns, its CTAs worded as an approval', replaced(usageLimit, [
      [/Your included usage/, ['  Your included usage is exhausted. Choose an option below', '  to continue.']],
      [/^\s*› 1\. Add credits\s*$/, ['› 1. Yes, add credits', '  2. No, keep waiting']],
    ])],
    ['the usage-limit form with three CTAs worded as an approval', replaced(usageLimit, [
      [/^\s*› 1\. Add credits\s*$/, ['› 1. Yes, add credits', '  2. Yes, upgrade', '  3. No, keep waiting']],
    ])],
  ])('offers no row of the upsell with %s', (_, capture) => {
    const reading = screen.inspect(capture)
    expect(reading).toMatchObject({ question: null, dialog: null })
    expect(reading.messageHold).not.toBeNull()
  })

  // The upsell's last three lines, as a request_user_input question or a reply might quote them: the view under them,
  // or the composer, is what waits.
  const quoted = upsell.replace(/\n+$/, '').split('\n').filter(line => line.trim()).slice(-3)
  it('reads a request_user_input question under a reply quoting the upsell as the question', () => {
    const question = replaced(own('request-user-input-0.178.0-100x30.txt'),
      [[/^\s*Which colour should the button be\?/, ['  Which colour should the button be?', ...quoted]]])
    expect(screen.inspect(question))
      .toMatchObject({ dialog: null, messageHold: 'question_open', question: { kind: 'question' } })
    const idle = replaced(own('codex-0.178.0-idle-100x30.txt'), [[/^─{3,}\s*$/, [...quoted, '', '─'.repeat(100)]]])
    expect(screen.inspect(idle)).toMatchObject({ question: null, dialog: null, messageHold: null })
  })

  // The plan prompt ends in the picker's footer as the usage-limit form does: a plan quoting the upsell over it is
  // still the plan, its rows the dial's.
  it('reads the plan prompt under a plan quoting the upsell as the plan prompt', () => {
    const plan = replaced(own('plan-implementation-0.178.0-100x30.txt'),
      [[/^\s*• Fix the bug/, ['  • Fix the bug', ...quoted.map(line => `    ${line.trim()}`)]]])
    expect(screen.inspect(plan))
      .toMatchObject({ dialog: null, messageHold: 'permission_open', question: { kind: 'question' } })
  })

  // A pane under 43 columns wraps an approval's footer after `esc to` as it wraps the upsell's: a command quoting lines
  // of the upsell over it is still the approval, its three rows the dial's.
  it.each([
    [['Usage limit reached']], [['Your included usage is exhausted. Choose one.']], [['3. Continue with Luna Reserve']],
    [['Usage limit reached', 'Your included usage is exhausted. Choose one.']],
  ])('reads an approval wrapped at 40 columns, its command quoting %j, as the approval', (quoted) => {
    const approval = replaced(own('codex-0.178.0-approval-100x30.txt'), [
      [/^\s*Press enter to confirm or esc to cancel/, ['  Press enter to confirm or esc to', '  cancel']],
      [/^\s*\$ python3/, ['  $ cat > notes.txt <<\'EOF\'', ...quoted.map(line => `  ${line}`), '  EOF']],
    ])
    const reading = screen.inspect(approval)
    expect(reading).toMatchObject({ dialog: null, messageHold: 'permission_open', question: { kind: 'question' } })
    expect(reading.question?.kind === 'question' && reading.question.rows).toHaveLength(3)
  })
})

/** Plan mode's `Implement this plan?` (`chatwidget/plan_implementation.rs` at rust-v0.178.0): each row is the person's
 *  yes or no to the plan, so the dial answers all three as a permission (#5653). */
describe('the plan prompt (#5653)', () => {
  const capture = own('plan-implementation-0.178.0-100x30.txt')
  const yes = 'Yes, implement this plan'
  const clear = 'Yes, clear context and implement'
  const no = 'No, stay in Plan mode'
  const readsAsPermission = (pane: string, labels: string[]) => {
    const reading = screen.inspect(pane)
    expect(reading).toMatchObject({ messageHold: 'permission_open', dialog: null, question: { kind: 'question' } })
    const question = reading.question!
    if (question.kind !== 'question') throw new Error('not a question')
    expect(isApprovalDialog(question)).toBe(true)
    expect(question.rows.map(row => row.label)).toEqual(labels)
    expect(question.rows.some(row => row.onComputer)).toBe(false)
  }

  it.each(PLAN)('reads %s as a permission whose three rows the dial answers (#5653)', (file) => {
    readsAsPermission(own(file), [yes, clear, no])
    expect(read(file, 'permission')).toBe('reads')
  })

  // Row 2's description with the context's usage, wrapped under its column as snapshot
  // `plan_implementation_popup_context_usage` wraps it.
  it('reads the plan prompt with row 2\'s description wrapped', () => {
    readsAsPermission(replaced(capture, [[/^\s*2\. Yes, clear context and implement/, [
      `  2. ${clear}  Start a fresh thread (current context:`,
      `${' '.repeat(39)}89% used)`,
    ]]]), [yes, clear, no])
  })

  // With no approved plan Codex disables row 2: unnumbered, dim, its reason after the description
  // (`list_selection_view.rs`, `selection_row_layout.rs`), and row 3 numbered 2.
  it('reads the plan prompt with row 2 disabled', () => {
    readsAsPermission(replaced(capture, [
      [/^\s*› 1\. Yes, implement this plan/, [`› 1. ${yes}${' '.repeat(21)}Switch to Default and start coding`]],
      [/^\s*2\. Yes, clear context and implement/, [
        `\x1b[2m     ${clear} (disabled)  Fresh thread with this plan (disabled: No approved\x1b[0m`,
        `\x1b[2m${' '.repeat(50)}plan available)\x1b[0m`,
      ]],
      [/^\s*3\. No, stay in Plan mode/, [`  2. ${no}${' '.repeat(24)}Continue planning with the model`]],
    ]), [yes, no])
  })
})

/** Codex draws the bullet of its live `Running <command>` line, right above the approval, as `•` or `◦`, whichever it is
 *  at a redraw, as when the pane gets a row shorter (#6124): two real captures of one approval, which must stay one
 *  question, under one id. */
describe('an approval under a live line drawn with • or ◦ (#6124)', () => {
  const FILLED = own('approval-live-bullet-0.175.0-178x39.txt')
  const HOLLOW = own('approval-live-bullet-hollow-0.175.0-178x39.txt')
  const asked = (capture: string) => screen.inspect(capture).question as QuestionView
  const idOf = (capture: string) => questionRequestId('s1', asked(capture), '1|a')
  const session = { sessionId: 's1', agentId: 'a1', engine: 'codex', active: true, tmuxPane: '%1' } as RegisteredSession
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('is the same screen but for that bullet', () => {
    expect(FILLED).toContain('\n• Running touch /etc/made.txt\n')
    expect(HOLLOW).toBe(FILLED.replace('\n• Running', '\n◦ Running'))
  })

  it('reads the same question, under the same id', () => {
    expect(isApprovalDialog(asked(FILLED))).toBe(true)
    expect(asked(FILLED).dialog).toMatch(/^Would you like to run the following command\?/)
    expect(asked(HOLLOW)).toEqual(asked(FILLED))
    expect(idOf(HOLLOW)).toBe(idOf(FILLED))
  })

  it('is announced once while redraws change the bullet', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let reads = 0
    const onQuestion = vi.fn(), onQuestionGone = vi.fn()
    const watcher = new QuestionWatcher({ getSession: () => session, capture: async () => reads++ % 2 ? HOLLOW : FILLED,
      hasDevice: () => true, asking: () => '1|a', onQuestion, onQuestionGone })
    watcher.start('s1')
    await vi.advanceTimersByTimeAsync(9_000)
    watcher.stopAll()
    expect(reads).toBeGreaterThanOrEqual(4)
    expect(onQuestion.mock.calls.map(([, id]) => id)).toEqual([idOf(FILLED)])
    expect(onQuestionGone).not.toHaveBeenCalled()
  })

  it.each([['•', FILLED, '◦', HOLLOW], ['◦', HOLLOW, '•', FILLED]])(
    'types the answer to the approval announced with %s while the pane shows another bullet', async (_told, told, _shown, shown) => {
      const keys: string[] = []
      const controller = new AskQuestionController({ getSession: () => session, wait: async () => {}, asking: () => '1|a',
        capture: async () => keys.length ? own('codex-0.175.0-idle-100x30.txt') : shown,
        sendText: async () => true, sendKey: async (_pane, key) => { keys.push(key); return true } })
      const { question, rows } = asked(told)
      expect(await controller.answer({ requestId: idOf(told), sessionId: 's1', answers: { [question]: rows[0].label } }))
        .toEqual({ ok: true })
      expect(keys).toEqual(['1'])
    })
})

// request_user_input with its rows over row 2 out of a short pane: open, and cut. The same lines left in the scrollback
// over the ready composer are an answered one, which rang as a cut question (#6154).
describe('a cut request_user_input (#6154)', () => {
  const ask = own('request-user-input-0.178.0-60x20.txt').split('\n')
  const cut = ask.slice(ask.findIndex(line => /^\s*2\. Green/.test(stripVTControlCharacters(line)))).join('\n')
  const composer = own('stop-idle-0.180.0-80x24.txt').split('\n').filter(line => stripVTControlCharacters(line).trim()).slice(-6).join('\n')

  it('reads as a question cut at its top while it is live', () => {
    expect(screen.inspect(cut).question).toMatchObject({ kind: 'question', partial: true, question: '' })
  })

  it('reads as none over the ready composer', () => {
    expect(screen.inspect(`${cut}\n${composer}`).question).toBeNull()
  })
})

// Codex's record says which asking a question is, as it does an approval (#6153): the same words asked again while Harness
// was down kept the id, told nobody, and took the answer meant for the one before.
describe('a question of Codex is one asking (#6153)', () => {
  const FIRST = '1766538000000|call_1', SECOND = '1766538000000|call_2'
  // The capture draws two of its four answers (#6258): here those two are all.
  const ONE = readFileSync(new URL('../../lib/__fixtures__/question-codex.txt', import.meta.url), 'utf8').replace('option 1/4', 'option 1/2')
  const edit = (capture: string, from: string, to: string) => {
    expect(capture.split(from)).toHaveLength(2)
    return capture.replace(from, to)
  }
  /** The question on [place] of a call of two. */
  const ofTwo = (place: 1 | 2) => edit(ONE, 'Question 1/1 (1 unanswered)', `Question ${place}/2 (1 unanswered)`)
  const viewOf = (capture: string) => screen.inspect(capture).question as QuestionView
  const session = { sessionId: 's1', agentId: 'a1', engine: 'codex', active: true, tmuxPane: '%1' } as RegisteredSession
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  /** A daemon over [state]'s pane: its watcher, and the answers wired to it as core/questions.ts wires them. */
  const daemon = (state: { pane: string; asking: string | null }) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ids: string[] = [], keys: string[] = []
    const watcher = new QuestionWatcher({ getSession: () => session, capture: async () => state.pane, hasDevice: () => true,
      asking: () => state.asking, onQuestion: (_session, id) => { ids.push(id) } })
    const controller = new AskQuestionController({ getSession: () => session, wait: async () => {}, asking: () => state.asking,
      capture: async () => keys.length ? own('codex-0.175.0-idle-100x30.txt') : state.pane, sendText: async () => true,
      sendKey: async (_pane, key) => { keys.push(key); return true }, heldRequestId: (id, view) => watcher.heldRequestId(id, view),
      onAnswered: (id, requestId) => watcher.noteAnswered(id, requestId) })
    watcher.start('s1')
    return { watcher, ids, keys, polls: (count = 1) => vi.advanceTimersByTimeAsync(1_500 * count),
      answer: (requestId: string) => controller.answer({ requestId, sessionId: 's1', answers: { [viewOf(ONE).question]: 'Green' } }) }
  }
  const told = async (state: { pane: string; asking: string | null }) => {
    const { watcher, ids, polls } = daemon(state)
    await polls(3)
    watcher.stopAll()
    expect(ids).toHaveLength(1)
    return ids[0]
  }

  it('the same words after an answer are another question, and the old answer types nothing', async () => {
    const before = await told({ pane: ONE, asking: FIRST })
    const t = daemon({ pane: ONE, asking: SECOND })
    await t.polls(3)
    expect(t.ids).toHaveLength(1)
    expect(t.ids[0]).not.toBe(before)
    expect(await t.answer(before)).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    expect(t.keys).toEqual([])
    expect(await t.answer(t.ids[0])).toEqual({ ok: true })
    expect(t.keys).toEqual(['2'])
    t.watcher.stopAll()
  })

  it('one asking keeps its id in a daemon started again, its cursor on another option too', async () => {
    const before = await told({ pane: ONE, asking: FIRST })
    const moved = [['› 1. Red ', '  1. Red '], ['  2. Green ', '› 2. Green '], ['option 1/2', 'option 2/2']].reduce((pane, [from, to]) => edit(pane, from, to), ONE)
    expect(await told({ pane: ONE, asking: FIRST })).toBe(before)
    expect(await told({ pane: moved, asking: FIRST })).toBe(before)
  })

  it('two questions of one call that read alike are two, and an answer to the first types nothing into the second', async () => {
    const state = { pane: ofTwo(1), asking: FIRST }
    const t = daemon(state)
    await t.polls(2)
    // Answered in the terminal between two reads, so no read missed it.
    state.pane = ofTwo(2)
    expect(await t.answer(t.ids[0])).toMatchObject({ ok: false, error: 'STALE_QUESTION' })
    await t.polls(2)
    expect(new Set(t.ids).size).toBe(2)
    expect(t.keys).toEqual([])
    t.watcher.stopAll()
  })

  it('answered from here and still drawn, its call not settled yet, it does not ring again', async () => {
    const t = daemon({ pane: ONE, asking: FIRST })
    await t.polls(2)
    t.watcher.noteAnswered('s1', t.ids[0])
    await t.polls(3)
    expect(t.ids).toHaveLength(1)
    t.watcher.stopAll()
  })

  it('in doubt it is told again after a restart: no asking known, or its place in its call not on screen', async () => {
    expect(await told({ pane: ONE, asking: null })).not.toBe(await told({ pane: ONE, asking: null }))
    const counterCut = ONE.split('\n').slice(ONE.split('\n').findIndex((line) => line.includes('Question 1/1')) + 1).join('\n')
    expect(viewOf(counterCut).question).toBe('Which colour should the demo use?')
    expect(await told({ pane: counterCut, asking: FIRST })).not.toBe(await told({ pane: counterCut, asking: FIRST }))
  })

  it('is read with a mark and its place in its call, as every recorded one is', () => {
    const marked = (place: number) => ({ mark: expect.stringMatching(/^[0-9a-f]{8}$/), place })
    for (const file of sizes('request-user-input')) expect(viewOf(own(file)), file).toMatchObject(marked(0))
    expect([ONE, ofTwo(1), ofTwo(2)].map(viewOf)).toMatchObject([marked(0), marked(1), marked(2)])
    for (const file of sizes('mcp-elicitation')) expect(viewOf(own(file)), file).not.toHaveProperty('place')
  })
})
