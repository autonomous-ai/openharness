import { readFileSync } from 'node:fs'
import { stripAnsi } from '../engines/kit/pane.js'
import { parseEngineQuestionPane, screenFor } from '../engines/screens.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAUNCH_READ_MS, questionRequestId, type QuestionView } from '../lib/questionController.js'
import type { PaneAsk, PersonDialog } from '../engines/facets/screen.js'
import { DIALOG_LINES } from '../lib/dialogLines.js'
import type { RegisteredSession } from '../lib/registry.js'
import { createQuestionResponse, createQuestions, type QuestionDeps } from './questions.js'

const agents = new Map<string, RegisteredSession>([
  ['s1', { agentId: 'a1', sessionId: 's1', engine: 'claude' } as RegisteredSession],
  ['a1', { agentId: 'a1', sessionId: 's1', engine: 'claude' } as RegisteredSession],
])

function setup(over: Partial<QuestionDeps> = {}) {
  const deps: QuestionDeps = {
    questionControlFor: () => undefined,
    readQuestion: (session, capture) => ({ question: parseEngineQuestionPane(session.engine, capture), dialog: null }),
    resolve: (id) => agents.get(id),
    terminal: {
      captureSized: vi.fn(async () => ({ text: 'pane' })),
      submitTerminal: vi.fn(async () => true),
      keyTerminal: vi.fn(async () => true),
    },
    acquireTerminalControl: vi.fn(() => () => {}),
    clients: { sendCommander: vi.fn(), sendLocal: vi.fn(), sendRemote: vi.fn() },
    agentIdFor: (sessionId) => agents.get(sessionId)?.agentId ?? sessionId,
    sessionTurnOpen: (sessionId) => sessionId === 'busy',
    someoneCanAnswer: () => true,
    followedByTool: () => false,
    deviceInput: { setUserAction: vi.fn() },
    waitOver: vi.fn(),
    liveTurn: () => undefined,
    caughtUp: vi.fn(async () => true),
    ...over,
  }
  return { deps, asking: createQuestions(deps) }
}

const REGION = 'Which region should the deploy use?'
const HOOK = [{ question: REGION, options: ['us-east-1', 'eu-west-1', 'ap-south-1', 'sa-east-1'] }]
const option = (number: string, label: string) => ({ number, label, checked: false })
// Rows 1-2 and the question scrolled off; Claude Code's own rows at the bottom.
const CUT: QuestionView = { kind: 'question', partial: true, question: '', multi: false, typeRow: null,
  rows: [option('3', 'ap-south-1'), option('4', 'sa-east-1'), option('5', 'Type something.'), option('6', 'Chat about this')] }

/** What a controller was constructed with. */
const given = (controller: object) => (controller as unknown as { deps: Record<string, (...args: unknown[]) => unknown> }).deps

const waiting = (sessionId: string, agentId = sessionId) => ({
  type: 'commander_event', agentId, dbSessionId: sessionId, payload: { kind: 'processing', text: 'Waiting for your answer' },
})

describe('questions', () => {
  afterEach(() => vi.restoreAllMocks())

  it('knows the AskUserQuestion open for a session, and since when; not a permission prompt, not one answered', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234)
    const { asking } = setup()
    const watcher = given(asking.questionWatcher)
    watcher.onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
    expect(asking.pendingQuestion('s1')).toEqual({ openedAt: 1234, text: 'Ship it?' })
    watcher.onQuestionGone('s1', 'r1')
    expect(asking.pendingQuestion('s1')).toBeNull()
    watcher.onQuestion('s1', 'r2', [], { permission: {}, dialog: 'Run printf hi?' })
    expect(asking.pendingQuestion('s1')).toBeNull()
  })

  it('says which question an agent has open by its id alone, and none once it closed (#5687)', () => {
    const { asking } = setup()
    const watcher = given(asking.questionWatcher)
    expect(asking.openRequestId('a1')).toBeNull()
    watcher.onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
    expect(asking.openRequestId('a1')).toBe('r1')
    watcher.onDialog('s1', 'd_1', 'account')
    expect(asking.openRequestId('a1')).toBe('d_1')
    watcher.onQuestionGone('s1', 'd_1')
    expect(asking.openRequestId('a1')).toBeNull()
  })

  it('says it for an agent not bound yet, and after its conversation bound (#5687)', () => {
    let session = { agentId: 'a7', engine: 'claude' } as RegisteredSession
    const { asking } = setup({ resolve: (id) => id === 'a7' || id === 's7' ? session : undefined })
    const watcher = given(asking.questionWatcher)
    watcher.onQuestion('a7', 'r7', [{ q: 'Ship it?', options: [] }])
    expect(asking.openRequestId('a7')).toBe('r7')
    session = { ...session, sessionId: 's7' } as RegisteredSession
    watcher.onRekey('a7', 's7')
    expect(asking.openRequestId('a7')).toBe('r7')
  })

  it('an answer asks the watcher whether its pane is drawn anew', () => {
    const { asking } = setup(), controller = given(asking.questions)
    const isDrawn = vi.spyOn(asking.questionWatcher, 'isDrawn').mockReturnValue(false)
    expect(controller.isDrawn('s1', { text: 'pane', at: 1 }, null)).toBe(false)
    expect(isDrawn).toHaveBeenCalledExactlyOnceWith('s1', { text: 'pane', at: 1 }, null)
  })

  it('drives the pane through the terminal it was given, holding it for the whole answer', () => {
    const { deps, asking } = setup()
    const controller = given(asking.questions)
    expect((controller.getSession('s1') as RegisteredSession).agentId).toBe('a1')
    expect(controller.capture).toBe(deps.terminal.captureSized)
    expect(controller.sendText).toBe(deps.terminal.submitTerminal)
    expect(controller.sendKey).toBe(deps.terminal.keyTerminal)
    expect(controller.acquireControl).toBe(deps.acquireTerminalControl)
    const watcher = given(asking.questionWatcher)
    expect((watcher.getSession('a1') as RegisteredSession).sessionId).toBe('s1')
    expect(watcher.capture).toBe(deps.terminal.captureSized)
    expect(watcher.hasDevice('s1')).toBe(true)
    const driving = vi.spyOn(asking.questions, 'isDriving').mockReturnValue(true)
    expect(watcher.isDriving('s1')).toBe(true)
    expect(driving).toHaveBeenCalledWith('s1')
  })

  // An agent's `harness wait` or `watch` follows a harness by what is pushed (core/toolWatches.ts): with no window, dial or
  // app here, its question was never looked for, and the wait read the screen itself every 3 s to see it.
  it('looks for a question on the screen of a harness a tool follows, though nobody else is here', () => {
    const followed = new Set<string>()
    const { asking } = setup({ someoneCanAnswer: () => false, followedByTool: (agentId) => followed.has(agentId) })
    const watcher = given(asking.questionWatcher)
    expect(watcher.hasDevice('s1')).toBe(false)
    followed.add('a1')
    expect(watcher.hasDevice('s1')).toBe(true)
    expect(watcher.hasDevice('s2')).toBe(false)
  })

  it('keeps the dial working while an answer is on its way, and returns the answer\'s result', async () => {
    const { deps, asking } = setup()
    const answer = vi.spyOn(asking.questions, 'answer').mockResolvedValue({ ok: true })
    expect(await asking.answer({ sessionId: 's1', requestId: 'r1', answers: {} })).toEqual({ ok: true })
    await asking.answer({ agentId: 'a2', requestId: 'r2' })
    await asking.answer({ sessionId: '', requestId: 'r3' })
    await asking.answer({ requestId: 'r4' })
    expect(vi.mocked(deps.clients.sendCommander).mock.calls).toEqual([[waiting('s1', 'a1')], [waiting('a2')]])
    expect(answer).toHaveBeenCalledTimes(4)
  })

  it('reports an agent as needing input while it asks, working while its turn is open, idle otherwise', () => {
    const { asking } = setup()
    asking.openQuestions.set('s1', {})
    expect(asking.monitorActivity('s1')).toBe('needsInput')
    expect(asking.monitorActivity('busy')).toBe('working')
    expect(asking.monitorActivity('quiet')).toBe('idle')
  })

  it('shows a question on the dial and the window on this computer, and remembers it for windows that come later', () => {
    const { deps, asking } = setup()
    const remember = vi.spyOn(asking.questions, 'remember')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const shaped = [{ q: 'Ship it?', options: [] }]
    // Before the recaps hear questions, one is nobody else's news; after, they hear each.
    given(asking.questionWatcher).onQuestion('s1', 'r0', shaped)
    vi.mocked(deps.clients.sendCommander).mockClear()
    vi.mocked(deps.clients.sendLocal).mockClear()
    log.mockClear()
    const heard = vi.fn()
    asking.hearQuestions(heard)
    given(asking.questionWatcher).onQuestion('s1', 'r1', shaped)
    expect(heard).toHaveBeenCalledWith('asked', 's1', 'r1')
    expect(deps.deviceInput.setUserAction).toHaveBeenCalledWith('a1', true)
    expect(remember).toHaveBeenCalledWith('r1', 's1')
    const asked = vi.mocked(deps.clients.sendLocal).mock.calls[0][0]
    expect(asked).toMatchObject({ type: 'commander_question', agentId: 'a1', dbSessionId: 's1', payload: { requestId: 'r1', questions: shaped } })
    // A question is always news: the person is needed.
    expect(asked.payload.notification).toEqual({ id: 'r1', kind: 'needsYou' })
    expect(vi.mocked(deps.clients.sendCommander).mock.calls).toEqual([[waiting('s1', 'a1')], [asked]])
    // The owner's apps away from this desk hear the same question, over the relay.
    expect(vi.mocked(deps.clients.sendRemote).mock.calls.at(-1)).toEqual([asked])
    expect(asking.openQuestions.get('s1')).toBe(asked)
    expect(log.mock.calls[0][0]).toContain('asking the user · question 8 chars · req=r1')
    // A question with nothing shaped still goes out, and still says so.
    given(asking.questionWatcher).onQuestion('s1', 'r2', [])
    expect(log.mock.calls[1][0]).toContain('asking the user · question 0 chars · req=r2')
  })

  it('logs the size of a question, never its words', () => {
    const { asking } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onQuestion('s1', 'r1', [{ q: 'SECRET-QUESTION-MARKER?', options: [] }])
    const line = log.mock.calls.map(([said]) => String(said)).find((said) => said.includes('asking the user'))
    expect(line).toContain('[question] s1 ')
    expect(line).toContain('req=r1')
    expect(line).not.toContain('SECRET')
  })

  it.each([true, false])('preserves permission metadata only for approval dialogs (%s)', permission => {
    const { deps, asking } = setup()
    given(asking.questionWatcher).onQuestion('s1', 'r1', [], { permission, dialog: 'Run printf hi?' })
    const frame = vi.mocked(deps.clients.sendCommander).mock.calls[1][0]
    expect(frame.payload.permission).toEqual(permission ? { dialog: 'Run printf hi?', resolution: 'desktop' } : undefined)
    expect(deps.clients.sendLocal).toHaveBeenCalledWith(frame)
    expect(asking.openQuestions.get('s1')).toBe(frame)
  })

  it('a command\'s card carries its command and whether it is whole, beside the dialog (#6063)', () => {
    const { deps, asking } = setup()
    given(asking.questionWatcher).onQuestion('s1', 'r1', [], { permission: true, dialog: 'Bash command', command: 'ls out', whole: false })
    const frame = vi.mocked(deps.clients.sendCommander).mock.calls[1][0]
    expect(frame.payload.permission).toEqual({ dialog: 'Bash command', resolution: 'desktop', command: 'ls out', whole: false })
  })

  // A question the agent asks while its turn goes on (#5520): every client shows it as a question with its own options,
  // but the agent waits on no answer to go on, so no message of the person's is held behind it.
  it('shows a queued question as a question with its own options, flagged queued, holding no message behind it (#5520)', async () => {
    const { deps, asking } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const remember = vi.spyOn(asking.questions, 'remember')
    const heard = vi.fn()
    asking.hearQuestions(heard)
    const shaped = [{ key: 'Ship it today?', q: 'Ship it today?', options: ['Yes', 'No'], multi: false }]
    given(asking.questionWatcher).onQuestion('s1', 'qu_1', shaped, { permission: false, dialog: 'Ship it today?', queued: true })
    const asked = { type: 'commander_question', agentId: 'a1', dbSessionId: 's1',
      payload: { requestId: 'qu_1', questions: shaped, notification: { id: 'qu_1', kind: 'needsYou' }, queued: true } }
    expect(vi.mocked(deps.clients.sendCommander).mock.calls).toEqual([[waiting('s1', 'a1')], [asked]])
    expect(vi.mocked(deps.clients.sendLocal).mock.calls).toEqual([[asked]])
    expect(vi.mocked(deps.clients.sendRemote).mock.calls).toEqual([[asked]])
    expect(asking.pendingQuestion('s1')).toBeNull()
    expect(asking.monitorActivity('s1')).toBe('needsInput')
    expect(asking.openQuestionFrames()).toEqual([asked])
    expect(remember).toHaveBeenCalledWith('qu_1', 's1')
    expect(heard).toHaveBeenCalledWith('asked', 's1', 'qu_1')
    expect(deps.deviceInput.setUserAction).toHaveBeenCalledWith('a1', true)
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/\[question\] .* asking the user · queued question 14 chars · req=qu_1$/)
    // An answer that names only the request goes to the agent that asked it, while the watcher holds it.
    const held = vi.spyOn(asking.questionWatcher, 'queuedQuestion')
      .mockReturnValue({ requestId: 'qu_1', callId: 'c1', index: 0, question: 'Ship it today?', options: ['Yes', 'No'] })
    await asking.answer({ requestId: 'qu_1', answers: { 'Ship it today?': 'Yes' } })
    expect(held).toHaveBeenCalledWith('s1', 'qu_1')
    expect(deps.acquireTerminalControl).toHaveBeenCalledWith('a1', { forAnswer: true })
  })

  it('a stopping question still holds a message behind it', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234)
    const { deps, asking } = setup()
    const shaped = [{ key: 'Ship it today?', q: 'Ship it today?', options: ['Yes', 'No'], multi: false }]
    given(asking.questionWatcher).onQuestion('s1', 'q_1', shaped, { permission: false, dialog: 'Ship it today?' })
    expect(asking.pendingQuestion('s1')).toEqual({ openedAt: 1234, text: 'Ship it today?' })
    expect(vi.mocked(deps.clients.sendLocal).mock.calls[0][0].payload).not.toHaveProperty('queued')
  })

  it('closes a question answered elsewhere on every client it was shown on', () => {
    const { deps, asking } = setup()
    const answered = vi.fn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // Before the recaps hear questions, an answer is closed all the same.
    given(asking.questionWatcher).onQuestionGone('s1', 'r0')
    vi.mocked(deps.clients.sendCommander).mockClear()
    vi.mocked(deps.clients.sendLocal).mockClear()
    vi.mocked(deps.deviceInput.setUserAction).mockClear()
    log.mockClear()
    asking.hearQuestions(answered)
    asking.openQuestions.set('s1', {})
    given(asking.questionWatcher).onQuestionGone('s1', 'r1')
    const closed = { type: 'commander_question_close', agentId: 'a1', dbSessionId: 's1', payload: { requestId: 'r1' } }
    expect(answered).toHaveBeenCalledWith('answered', 's1', 'r1')
    expect(deps.deviceInput.setUserAction).toHaveBeenCalledWith('a1', false)
    expect(deps.clients.sendCommander).toHaveBeenCalledWith(closed)
    expect(deps.clients.sendLocal).toHaveBeenCalledWith(closed)
    expect(deps.clients.sendRemote).toHaveBeenCalledWith(closed)
    expect(asking.openQuestions.has('s1')).toBe(false)
    expect(log.mock.calls[0][0]).toContain('answered elsewhere · closing on every client · req=r1')
  })

  // Moved to another conversation (/clear) while it was asked, the old session no longer names the agent: its close names
  // the agent it was asked of, which every client finds the question by (#6141).
  it('closes a question under the agent it was asked of, though its session no longer names that agent', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const session = agents.get('s1')!
    given(asking.questionWatcher).onQuestion('s1', 'r1', [{ q: REGION, options: ['us-east-1'] }])
    agents.delete('s1')
    try {
      given(asking.questionWatcher).onQuestionGone('s1', 'r1')
      const closed = { type: 'commander_question_close', agentId: 'a1', dbSessionId: 's1', payload: { requestId: 'r1' } }
      for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) expect(send).toHaveBeenLastCalledWith(closed)
      expect(deps.deviceInput.setUserAction).toHaveBeenLastCalledWith('a1', false)
    } finally { agents.set('s1', session) }
  })

  // A dialog the engine waits on the person to answer in its terminal (#5479): said as needs-you with its kind, a code;
  // never its words, which can name the person's accounts.
  it('shows a dialog on the dial, the windows here and the apps away as needs-you, with its kind and no words (#5479)', () => {
    const { deps, asking } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const remember = vi.spyOn(asking.questions, 'remember')
    const heard = vi.fn()
    asking.hearQuestions(heard)
    given(asking.questionWatcher).onDialog('s1', 'd_1', 'account')
    const asked = { type: 'commander_question', agentId: 'a1', dbSessionId: 's1',
      payload: { requestId: 'd_1', questions: [], dialog: 'account', line: 'Choose a Claude account', notification: { id: 'd_1', kind: 'needsYou' } } }
    for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) {
      expect(vi.mocked(send).mock.calls).toEqual([[asked]])
    }
    expect(asking.openQuestionFrames()).toEqual([asked])
    expect(asking.monitorActivity('s1')).toBe('needsInput')
    // Nothing to answer, and no AskUserQuestion: no answer is remembered for it, and a message is not held behind it.
    expect(remember).not.toHaveBeenCalled()
    expect(asking.pendingQuestion('s1')).toBeNull()
    // A dialog at a resume has no turn: the dial is not told it works.
    expect(vi.mocked(deps.clients.sendCommander).mock.calls).not.toContainEqual([waiting('s1', 'a1')])
    expect(heard).toHaveBeenCalledWith('asked', 's1', 'd_1')
    expect(deps.deviceInput.setUserAction).toHaveBeenCalledWith('a1', true)
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/\[question\] .* asking the user · dialog account · req=d_1$/)
    // An app that connects later is told it, as a question.
    vi.mocked(deps.clients.sendRemote).mockClear()
    asking.reannounceRemote('joined')
    expect(vi.mocked(deps.clients.sendRemote).mock.calls[0]).toEqual([asked, 'joined'])
  })

  // Each dialog goes with Harness's own fixed line for its kind, so an app shows a kind it has never heard of with no
  // release of its own (#5694). The log still names the kind alone.
  it.each(Object.entries(DIALOG_LINES) as [PersonDialog, string][])('says each dialog with its line, and again to an app that joins: %s (#5694)', (kind, line) => {
    const { deps, asking } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onDialog('s1', 'd_1', kind)
    const asked = { type: 'commander_question', agentId: 'a1', dbSessionId: 's1',
      payload: { requestId: 'd_1', questions: [], dialog: kind, line, notification: { id: 'd_1', kind: 'needsYou' } } }
    for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) {
      expect(vi.mocked(send).mock.calls).toEqual([[asked]])
    }
    expect(asking.openQuestionFrames()).toEqual([asked])
    const logged = String(log.mock.calls.at(-1)?.[0])
    expect(logged).toMatch(new RegExp(`· dialog ${kind} · req=d_1$`))
    expect(logged).not.toContain(line)
    vi.mocked(deps.clients.sendRemote).mockClear()
    asking.reannounceRemote('joined')
    expect(vi.mocked(deps.clients.sendRemote).mock.calls[0]).toEqual([asked, 'joined'])
  })

  it('closes a dialog on every client as a question', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onDialog('s1', 'd_1', 'account')
    given(asking.questionWatcher).onQuestionGone('s1', 'd_1')
    const closed = { type: 'commander_question_close', agentId: 'a1', dbSessionId: 's1', payload: { requestId: 'd_1' } }
    for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) {
      expect(vi.mocked(send).mock.calls.at(-1)).toEqual([closed])
    }
    expect(asking.openQuestionFrames()).toEqual([])
    expect(deps.deviceInput.setUserAction).toHaveBeenLastCalledWith('a1', false)
  })

  it('reads the pane once for both: the drive takes its question, the watcher its dialog', async () => {
    const pane = { question: null, dialog: 'account' as const }
    const readQuestion = vi.fn(async () => pane)
    const { asking } = setup({ readQuestion })
    const row = agents.get('s1')!
    expect(await given(asking.questions).readQuestion(row, 'pane', 43)).toBeNull()
    expect(await given(asking.questionWatcher).readPane(row, 'pane', 43)).toBe(pane)
    expect(readQuestion.mock.calls).toEqual([[row, 'pane', 43], [row, 'pane', 43]])
  })

  // Claude Code's view scrolled up over its dialog (#6144): the drive is told so, and types nothing there.
  it('tells the drive the view is scrolled up over its question', async () => {
    const { asking } = setup({ readQuestion: async () => ({ question: null, dialog: 'scrolled' as const }) })
    expect(await given(asking.questions).readQuestion(agents.get('s1')!, 'pane')).toBe('scrolled')
  })

  // A hook said the agent waits on the person (core/turns/turnHooks.ts): the watcher says when it no longer does.
  it('tells the turn hooks when a question closes and when the pane reads clear', async () => {
    vi.useFakeTimers()
    try {
      const waitOver = vi.fn()
      const { asking } = setup({ waitOver })
      vi.spyOn(console, 'log').mockImplementation(() => {})
      given(asking.questionWatcher).onQuestionGone('s1', 'r1')
      expect(waitOver).toHaveBeenCalledExactlyOnceWith('s1')
      // A dialog answered before any poll found it: two polls in a row read the pane with none.
      asking.questionWatcher.start('s1')
      asking.questionWatcher.awaitDialog('s1')
      await vi.advanceTimersByTimeAsync(1_500 * 2)
      expect(waitOver.mock.calls).toEqual([['s1'], ['s1']])
      asking.questionWatcher.stopAll()
    } finally { vi.useRealTimers() }
  })

  it('tells an app that connects, and it alone, every question still open, then which are open at all', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const remote = vi.mocked(deps.clients.sendRemote)
    // Nothing open: only the list, empty, so an app that was here before lets go of what it held.
    asking.reannounceRemote('joined')
    expect(remote.mock.calls).toEqual([[{ type: 'commander_questions_open', payload: { requestIds: [] } }, 'joined']])
    given(asking.questionWatcher).onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
    given(asking.questionWatcher).onQuestion('s2', 'r2', [{ q: 'Which branch?', options: [] }])
    given(asking.questionWatcher).onQuestionGone('s2', 'r2')
    const asked = asking.openQuestions.get('s1')
    remote.mockClear()
    asking.reannounceRemote('joined')
    expect(remote.mock.calls).toEqual([[asked, 'joined'], [{ type: 'commander_questions_open', payload: { requestIds: ['r1'] } }, 'joined']])
  })

  // An app that joins is told what is open; the apps already here were told each question as it opened, and are not
  // told again (#5300: every 10 min, a machine's trust-group sync joining told every app here the list).
  it('tells an app already joined a question that opens after another app joins, and its close', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const remote = vi.mocked(deps.clients.sendRemote)
    asking.reannounceRemote('joined')
    remote.mockClear()
    given(asking.questionWatcher).onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
    given(asking.questionWatcher).onQuestionGone('s1', 'r1')
    expect(remote.mock.calls.map((call) => [call[0].type, call.length])).toEqual([['commander_question', 1], ['commander_question_close', 1]])
  })

  it('never tells the relay a question it did not ask: a cloud agent\'s shares the open list, not the relay', () => {
    const { deps, asking } = setup()
    asking.openQuestions.set('cloud-a', { type: 'commander_question', agentId: 'cloud-a', payload: { requestId: 'cloud_q_1' } })
    asking.reannounceRemote('joined')
    expect(vi.mocked(deps.clients.sendRemote).mock.calls).toEqual([[{ type: 'commander_questions_open', payload: { requestIds: [] } }, 'joined']])
  })

  it('checks an answer against the id the watcher holds', () => {
    const { asking } = setup()
    const view = { kind: 'question' as const, question: 'Which drink?', rows: [], multi: false, dialog: 'Which drink?' }
    const held = vi.spyOn(asking.questionWatcher, 'heldRequestId').mockReturnValue('r1')
    expect(given(asking.questions).heldRequestId('s1', view)).toBe('r1')
    expect(held).toHaveBeenCalledWith('s1', view)
    const words = vi.spyOn(asking.questionWatcher, 'heldQuestion').mockReturnValue(view as never)
    expect(given(asking.questions).heldQuestion('s1', 'r1', view)).toBe(view)
    expect(words).toHaveBeenCalledWith('s1', 'r1', view)
    const choices = vi.spyOn(asking.questionWatcher, 'toldChoices').mockReturnValue(true)
    expect(given(asking.questions).toldChoices('s1', 'r1', ['Tea'])).toBe(true)
    expect(choices).toHaveBeenCalledWith('s1', 'r1', ['Tea'])
  })

  // A Claude Code dialog taller than its pane has lost its question off the top (#4874): the words its
  // AskUserQuestion hook sent make it whole.
  it('puts a cut Claude Code dialog in front of every client with its hook question\'s words', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, asking } = setup({ readQuestion: async () => ({ question: CUT, dialog: null }) })
    asking.questionWatcher.noteHookQuestions('s1', HOOK)
    await (asking.questionWatcher as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
    for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) {
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'commander_question', agentId: 'a1',
        payload: expect.objectContaining({ questions: [{ key: REGION, q: REGION, options: HOOK[0].options, multi: false, canText: true }] }) }))
    }
  })

  // What lets a turn's end, or a window's, close a dialog answered here but still drawn (QuestionWatcher.noteAnswered).
  it('tells the watcher of an answer\'s key and that it went in, under its session and request id', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const question: QuestionView = { kind: 'question', question: 'Drink?', multi: false, typeRow: null,
      rows: [option('1', 'Tea'), option('2', 'Coffee')] }
    const readQuestion = vi.fn(async (): Promise<PaneAsk> => ({ question: null, dialog: null }))
      .mockResolvedValueOnce({ question, dialog: null })
    const { asking } = setup({ readQuestion, questionControlFor: () => ({ apply: async () => true }) })
    const noteKeyed = vi.spyOn(asking.questionWatcher, 'noteKeyed'), noteAnswered = vi.spyOn(asking.questionWatcher, 'noteAnswered')
    const requestId = questionRequestId('s1', question)
    expect(await asking.answer({ requestId, sessionId: 's1', answers: { 'Drink?': 'Tea' } })).toEqual({ ok: true })
    expect(noteAnswered).toHaveBeenCalledExactlyOnceWith('s1', requestId)
    expect(noteKeyed).toHaveBeenCalledWith('s1', requestId)
    expect(noteKeyed.mock.invocationCallOrder[0]).toBeLessThan(noteAnswered.mock.invocationCallOrder[0])
  })

  // What an approval's id rests on (#6147): the watcher names it by this and an answer is checked by the same.
  it('says which asking an agent\'s turn is at by its live reader, in doubt when it can\'t, and nothing before the transcript is attached', () => {
    const row = (over: object) => ({ agentId: 'a1', sessionId: 's1', engine: 'claude', boundAt: 1, ...over }) as RegisteredSession
    const read = (turn: object, engine = 'claude') => ({ engine, snapshot: () => ({ identity: 't', turnOpen: true, continued: false, ...turn }) })
    const asked = (session: RegisteredSession | undefined, live: ReturnType<typeof read> | undefined) => {
      const { asking } = setup({ resolve: () => session, liveTurn: (sessionId) => sessionId === 's1' ? live : undefined })
      const said = given(asking.questionWatcher).asking('a1')
      expect(given(asking.questions).asking('a1')).toBe(said)
      return said
    }
    expect(asked(row({}), read({ asking: '7|c1' }))).toBe('7|c1')
    expect(asked(row({ engine: 'codex' }), read({ asking: '7|c1' }, 'codex'))).toBe('7|c1')
    expect(asked(row({}), read({}))).toBeNull()
    expect(asked(row({}), read({ asking: '7|c1', turnOpen: false }))).toBeNull()
    expect(asked(row({ boundAt: null }), read({ asking: '7|c1' }))).toBeNull()
    expect(asked(row({ engine: 'opencode' }), undefined)).toBeNull()
    expect(asked(undefined, undefined)).toBeNull()
    expect(asked(row({}), undefined)).toBeUndefined()
    expect(asked(row({ engine: 'codex' }), read({ asking: '7|c1' }))).toBeUndefined()
  })

  // A subagent's own dialog says so on the screen, so what the lead asks is told by the lead's records alone (#6153).
  it('says which asking it is, and its call, while a subagent runs', () => {
    const live = { engine: 'claude', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, asking: '7|c1', call: 'c2' }) } as const
    const { asking } = setup({ resolve: () => ({ agentId: 'a1', sessionId: 's1', engine: 'claude', boundAt: 1 }) as RegisteredSession,
      liveTurn: () => live })
    expect(given(asking.questionWatcher).asking('a1')).toBe('7|c1')
    expect(given(asking.questions).openCall('a1')).toBe('c2')
  })

  // What tells this turn's own dialog from one left drawn, and an answer taken from another call's end beside it (#6153).
  it('says the call open in an asking it knows, and none in doubt', () => {
    const call = (turn: object, bound = true) => {
      const { asking } = setup({ resolve: () => ({ agentId: 'a1', sessionId: 's1', engine: 'claude', boundAt: bound ? 1 : null }) as RegisteredSession,
        liveTurn: () => ({ engine: 'claude', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, call: 'c2', ...turn }) }) })
      const said = given(asking.questionWatcher).openCall('a1')
      expect(given(asking.questions).openCall('a1')).toBe(said)
      return said
    }
    expect(call({ asking: '7|c1' })).toBe('c2')
    expect(call({ asking: '7|c1', call: undefined })).toBeUndefined()
    expect(call({})).toBeUndefined()
    expect(call({ asking: '7|c1', turnOpen: false })).toBeUndefined()
    expect(call({ asking: '7|c1' }, false)).toBeUndefined()
  })

  it('says whether that call is a question of the model\'s own', () => {
    const open = (turn: object) => {
      const { asking } = setup({ resolve: () => ({ agentId: 'a1', sessionId: 's1', engine: 'claude', boundAt: 1 }) as RegisteredSession,
        liveTurn: () => ({ engine: 'claude', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, call: 'c2', ...turn }) }) })
      const said = given(asking.questionWatcher).questionOpen('a1')
      expect(given(asking.questions).questionOpen('a1')).toBe(said)
      return said
    }
    expect(open({ asking: '7|c1', question: true })).toBe(true)
    expect(open({ asking: '7|c1' })).toBe(false)
    expect(open({ asking: '7|c1', question: true, turnOpen: false })).toBe(false)
  })

  // A permission's rows as they are drawn (facets/screen.ts `drawn`) are not masked: they tell one request at two widths, in
  // this process alone. A plan's words are in no other field, so any sent or logged would have come from there (#6172).
  it('sends, logs and keeps in a file nothing of a permission\'s rows as drawn: over a draft, told, at a new width, told again, answered, closed', async () => {
    vi.useFakeTimers()
    const own = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    const key = ['sk-', 'F4keKey1'.repeat(4)].join('')
    const plan = (width: number) => stripAnsi(own('permission-ready-plan-2.1.358-100x40')).replace('1. Make a file', () => `1. Use ${key}`)
      .replace(/([\u2594\u254c\u2500])\1{90,}/g, (rule, one: string) => one.repeat(rule.length - 100 + width))
    const drawn = [100, 60].map((width) => (screenFor('claude').inspect(plan(width)).question as QuestionView).drawn!)
    expect(drawn.map(({ width }) => width)).toEqual([100, 60])
    for (const { rows } of drawn) expect(rows).toContain(key)

    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    let pane = own('draft-permission-2.1.358-100x30')
    const heard = vi.fn(), apply = vi.fn(async () => false)
    const { deps, asking } = setup({
      terminal: { captureSized: async () => ({ text: pane }), submitTerminal: vi.fn(async () => true), keyTerminal: vi.fn(async () => true) },
      resolve: () => ({ agentId: 'a1', sessionId: 's1', engine: 'claude', boundAt: 1 }) as RegisteredSession,
      liveTurn: () => ({ engine: 'claude', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, asking: '7|c1', call: 'c2' }) }),
      readQuestion: (_session, capture) => { const { question, dialog } = screenFor('claude').inspect(capture); return { question, dialog } },
      questionControlFor: () => ({ apply }),
    })
    asking.hearQuestions(heard)
    const polls = (count: number) => vi.advanceTimersByTimeAsync(1_500 * count)
    const sent = () => [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote].flatMap((send) => vi.mocked(send).mock.calls)
    const told = () => sent().map(([frame]) => frame as { type: string; payload: { requestId?: string; questions?: Array<{ q: string; options: string[] }> } })
      .filter((frame) => frame.type === 'commander_question')
    const answered: unknown[] = []
    const answer = async (): Promise<void> => {
      const { payload } = told().at(-1)!, [question] = payload.questions ?? []
      const result = asking.answer({ sessionId: 's1', requestId: payload.requestId!, answers: { [question?.q ?? 'any']: question?.options.at(-1) ?? 'No' } })
      await polls(8)
      answered.push(await result)
    }
    asking.questionWatcher.start('s1')
    await polls(2)
    await answer()
    for (const width of [100, 60]) { pane = plan(width); await polls(2) }
    await answer()
    asking.questionWatcher.reset()
    await polls(2)
    asking.reannounceRemote('app')
    const open = asking.openQuestionFrames()
    pane = ''
    await polls(3)
    // The draft's card, its words on its id, and the same at the new width: told on one id throughout.
    expect(new Set(told().map(({ payload }) => payload.requestId)).size).toBe(1)
    expect(open).toHaveLength(1)
    expect(answered).toEqual([{ ok: false, error: 'ANSWER_FAILED', detail: DIALOG_LINES.draft }, expect.objectContaining({ ok: false })])
    expect(sent().map(([frame]) => (frame as { type: string }).type)).toContain('commander_question_close')
    asking.questionWatcher.stopAll()
    const out = JSON.stringify([sent(), open, answered, heard.mock.calls, vi.mocked(deps.deviceInput.setUserAction).mock.calls,
      vi.mocked(deps.waitOver).mock.calls, logs.flatMap((log) => log.mock.calls)])
    expect(out).toContain('Would you like to proceed?')
    expect(out).not.toContain(key)
    expect(out).not.toContain('"drawn"')
    // Neither the watcher nor this module writes a file: a file is kept of the frames alone.
    for (const file of ['./questions.ts', '../lib/questionController.ts']) expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(/['"](?:node:)?fs(?:\/promises)?['"]/)
    vi.useRealTimers()
  })

  it('answers from the hook questions the watcher keeps', () => {
    const { asking } = setup()
    asking.questionWatcher.noteHookQuestions('s1', HOOK)
    expect(given(asking.questions).hookQuestions('s1')).toEqual(HOOK)
  })

  // An answer to a question queued while the turn goes on (#5520) is typed behind the pane's queued part, for the question
  // the watcher holds, which the drive's answer then drops.
  it('gives the controller the pane\'s whole reading and the watcher\'s queued question', () => {
    const { deps, asking } = setup()
    const controller = given(asking.questions)
    expect(controller.readPane).toBe(deps.readQuestion)
    const asked = { requestId: 'qu_1', callId: 'c1', index: 0, question: 'Ship it today?', options: ['Yes', 'No'] }
    const held = vi.spyOn(asking.questionWatcher, 'queuedQuestion').mockReturnValue(asked)
    expect(controller.queuedQuestion('s1', 'qu_1')).toBe(asked)
    expect(held).toHaveBeenCalledExactlyOnceWith('s1', 'qu_1')
    const answered = vi.spyOn(asking.questionWatcher, 'queuedAnswered').mockImplementation(() => {})
    controller.queuedAnswered('s1', 'qu_1')
    expect(answered).toHaveBeenCalledExactlyOnceWith('s1', 'qu_1')
  })

  // The engine writes a call before it draws its dialog, and its record is read a little behind the screen (#6258).
  describe('a command\'s card beside its engine\'s record', () => {
    const pane = readFileSync(new URL('../engines/codex/__fixtures__/approval-command-record-0.180.0-90x24.txt', import.meta.url), 'utf8')
    const command = 'cd sub && ls -la  notes\ncat "a b"'
    const codex = { agentId: 'a2', sessionId: 's2', engine: 'codex' } as RegisteredSession
    const beside = (commands: () => readonly string[] | null, over: Partial<QuestionDeps> = {}, turnOpen = true) => {
      const { deps, asking } = setup({ terminal: { captureSized: async () => ({ text: pane }), submitTerminal: async () => true, keyTerminal: async () => true },
        liveTurn: () => ({ engine: 'codex', snapshot: () => ({ identity: 't', turnOpen, continued: false, commands: commands() }) }), ...over })
      const said = (read: unknown) => {
        const question = read as QuestionView
        return { whole: question.whole, free: question.rows.filter((row) => !row.onComputer).map((row) => row.number) }
      }
      return { deps, told: async (session = codex) => said((await (given(asking.questionWatcher).readPane(session, pane) as Promise<PaneAsk>)).question),
        answered: async (session = codex) => said(await given(asking.questions).readQuestion(session, pane)) }
    }
    const YES = { whole: true, free: ['1', '2', '3'] }, HELD = { whole: false, free: ['3'] }

    it('is told with its yes where they are the same, by what is read already', async () => {
      const { deps, told } = beside(() => [command])
      expect(await told()).toEqual(YES)
      expect(await beside(() => [`${command} --all`]).told()).toEqual(HELD)
      expect(await beside(() => null).told()).toEqual(HELD)
      expect(await beside(() => [command], {}, false).told()).toEqual(HELD)
      expect(await beside(() => [command], { liveTurn: () => undefined }).told()).toEqual(HELD)
      expect(await told({ ...codex, boundAt: null } as RegisteredSession)).toEqual(HELD)
      expect(deps.caughtUp).not.toHaveBeenCalled()
    })

    // A phone draws a card anew by its id alone, so the first telling is the one it keeps.
    describe('told first', () => {
      const watched = (start: readonly string[] | null, caughtUp: (read: (commands: readonly string[]) => void) => Promise<boolean>) => {
        vi.useFakeTimers()
        let commands = start, drawn = pane
        const caught = vi.fn(() => caughtUp((read) => { commands = read }))
        const apply = vi.fn(async () => { drawn = '\n\n'; return true })
        const { deps, asking } = setup({ resolve: () => ({ ...codex, active: true, boundAt: 1 }) as RegisteredSession, caughtUp: caught, questionControlFor: (() => ({ apply })) as never,
          terminal: { captureSized: async () => ({ text: drawn }), submitTerminal: async () => true, keyTerminal: async () => true },
          liveTurn: () => ({ engine: 'codex', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, asking: '1|', call: 'c1', commands }) }) })
        const cards = () => vi.mocked(deps.clients.sendCommander).mock.calls.map(([frame]) => frame as { type: string; payload: { requestId: string; questions: { options: string[] }[] } })
          .filter((frame) => frame.type === 'commander_question').map(({ payload }) => ({ id: payload.requestId, yes: !payload.questions[0].options[0].endsWith('(answer on the computer)') }))
        /** As a phone answers: by the [nth] card told, with the choices that one had. */
        const tapped = async (nth: number, row: number) => {
          const { payload } = vi.mocked(deps.clients.sendCommander).mock.calls.map(([frame]) => frame as { type: string; payload: { requestId: string; questions: { key: string; options: string[] }[] } })
            .filter((frame) => frame.type === 'commander_question')[nth], [asked] = payload.questions
          const said = asking.answer({ agentId: 'a2', requestId: payload.requestId, answers: { [asked.key]: asked.options.at(row)! }, expectedQuestions: payload.questions } as never)
          await vi.advanceTimersByTimeAsync(20_000)
          return said
        }
        asking.questionWatcher.start('s2')
        return { cards, caught, tapped, apply, read: (now: readonly string[]) => { commands = now }, draw: (now: string) => { drawn = now }, stop: () => asking.questionWatcher.stopAll() }
      }
      afterEach(() => { vi.useRealTimers() })

      it('once, its record read to its end: with its yes', async () => {
        const { cards, caught, stop } = watched([], async (read) => { read([command]); return true })
        await vi.advanceTimersByTimeAsync(10_000)
        expect(cards()).toEqual([{ id: expect.any(String), yes: true }])
        expect(caught).toHaveBeenCalledOnce()
        stop()
      })

      it('at once where its record is read already', async () => {
        const { cards, caught, stop } = watched([command], async () => true)
        await vi.advanceTimersByTimeAsync(1500)
        expect(cards()).toEqual([{ id: expect.any(String), yes: true }])
        expect(caught).not.toHaveBeenCalled()
        stop()
      })

      it('after a second where its record is not read, and again on its id once it is', async () => {
        const { cards, caught, read, stop } = watched(null, () => new Promise(() => {}))
        await vi.advanceTimersByTimeAsync(2400)
        expect(cards()).toEqual([])
        await vi.advanceTimersByTimeAsync(200)
        expect(cards()).toEqual([{ id: expect.any(String), yes: false }])
        await vi.advanceTimersByTimeAsync(6000)
        expect(cards()).toHaveLength(1)
        expect(caught).toHaveBeenCalledOnce()
        read([command])
        await vi.advanceTimersByTimeAsync(3000)
        expect(cards()).toEqual([{ id: cards()[0].id, yes: false }, { id: cards()[0].id, yes: true }])
        stop()
      })

      it('without its yes, and again with it: a no by the first goes in, its yes is still the computer\'s', async () => {
        let late = true
        const { read, tapped, apply, stop } = watched(null, () => late ? new Promise(() => {}) : Promise.resolve(true))
        await vi.advanceTimersByTimeAsync(4000)
        late = false
        read([command])
        await vi.advanceTimersByTimeAsync(3000)
        expect(await tapped(0, 0)).toMatchObject({ ok: false, detail: 'Answer it on the computer.' })
        expect(apply).not.toHaveBeenCalled()
        expect(await tapped(0, -1)).toEqual({ ok: true })
        stop()
      })

      it('with its yes, its record not known since: a no goes in, its yes is the computer\'s', async () => {
        const { read, tapped, apply, stop } = watched([command], async () => true)
        await vi.advanceTimersByTimeAsync(4000)
        read(['ls'])
        expect(await tapped(0, 0)).toMatchObject({ ok: false, detail: 'Answer it on the computer.' })
        expect(apply).not.toHaveBeenCalled()
        expect(await tapped(0, -1)).toEqual({ ok: true })
        stop()
      })

      it('not at all where it went while its record was read', async () => {
        const { cards, draw, stop } = watched([], async () => { draw('\n\n'); return true })
        await vi.advanceTimersByTimeAsync(6000)
        expect(cards()).toEqual([])
        stop()
      })
    })

    it('is answered by the record read to its end first', async () => {
      let commands = [command]
      expect(await beside(() => commands).answered()).toEqual(YES)
      expect(await beside(() => commands, { caughtUp: async () => { commands = ['ls']; return true } }).answered()).toEqual(HELD)
      expect(await beside(() => commands, { caughtUp: async () => { commands = [command]; return true } }).answered()).toEqual(YES)
    })

    it('is the computer\'s to answer yes to where its record is not read to its end, within a second', async () => {
      expect(await beside(() => [command], { caughtUp: async () => false }).answered()).toEqual(HELD)
      expect(await beside(() => [command], { caughtUp: async () => { throw new Error('gone') } }).answered()).toEqual(HELD)
      vi.useFakeTimers()
      const answering = beside(() => [command], { caughtUp: () => new Promise(() => {}) }).answered()
      await vi.advanceTimersByTimeAsync(1000)
      expect(await answering).toEqual(HELD)
      vi.useRealTimers()
    })

    it('is answered as the pane is after that wait', async () => {
      let shown = pane
      const terminal = { captureSized: async () => ({ text: shown }), submitTerminal: async () => true, keyTerminal: async () => true }
      const { asking } = setup({ terminal, caughtUp: async () => { shown = pane.replace('  $ cd sub && ls -la  notes', '  $ cd sub && ls -la  other'); return true },
        liveTurn: () => ({ engine: 'codex', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, commands: [command, command.replace('notes', 'other')] }) }) })
      expect(await given(asking.questions).readQuestion(codex, pane)).toMatchObject({ command: command.replace('notes', 'other') })
    })

    // One not bound to its conversation yet has no id but its agent's.
    it('is read again by its agent, as its answer is typed', async () => {
      const captureSized = vi.fn(async (target: string) => target ? { text: pane } : null)
      const { answered } = beside(() => [command], { terminal: { captureSized, submitTerminal: async () => true, keyTerminal: async () => true } })
      expect(await answered({ ...codex, sessionId: '', boundAt: null } as RegisteredSession)).toEqual(HELD)
      expect(captureSized).toHaveBeenCalledWith('a2', expect.any(Number))
    })

    it('is not answered where the pane can\'t be read after that wait', async () => {
      const terminal = { captureSized: async () => null, submitTerminal: async () => true, keyTerminal: async () => true }
      await expect(beside(() => [command], { terminal }).answered()).rejects.toThrow()
    })

    it('is not answered where its pane has another width after that wait: how it is drawn was read before it', async () => {
      const at = (cols: number) => {
        const { asking } = setup({ terminal: { captureSized: async () => ({ text: pane, pane: { cols, rows: 24, alternate: false } }), submitTerminal: async () => true, keyTerminal: async () => true },
          liveTurn: () => ({ engine: 'codex', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, commands: [command] }) }) })
        return given(asking.questions).readQuestion(codex, pane, 90)
      }
      expect(await at(90)).toMatchObject({ command, whole: true })
      await expect(at(80)).rejects.toThrow()
    })

    it('reads no record for any other question', async () => {
      const question = { kind: 'question', question: 'Ship it?', rows: [] } as unknown as QuestionView
      const { deps, asking } = setup({ readQuestion: async () => ({ question, dialog: null }) })
      expect(await given(asking.questions).readQuestion(codex, pane)).toBe(question)
      expect(deps.caughtUp).not.toHaveBeenCalled()
    })
  })

  // Its call says whose the dialog is (#6172).
  describe('an answer to a card told at another width than its pane has', () => {
    const at = (cols: number, ...command: string[]) => stripAnsi(readFileSync(new URL(`../engines/claude/__fixtures__/permission-width-2.1.358-${cols}x40.txt`, import.meta.url), 'utf8'))
      .replace('\n touch made.txt\n', () => `\n${command.map((row) => command.length > 1 ? ` \u2502 ${row}` : ` ${row}`).join('\n')}\n`)
    const lead = { agentId: 'a2', sessionId: 's2', engine: 'claude', active: true, boundAt: 1 } as RegisteredSession
    /** The first command's card told at 100 columns; [now], and the call the record names once it is read to its end. */
    const told = async (now: { pane: string; cols: number }, call: string, caughtUp?: () => Promise<boolean>) => {
      vi.useFakeTimers()
      let open = 'c1', drawn = { pane: at(100, 'touch made.txt && echo done and dusted, all of it'), cols: 100 }
      const apply = vi.fn(async () => { drawn = { ...drawn, pane: '\n\n' }; return true })
      const caught = vi.fn(caughtUp ?? (async () => { open = call; return true }))
      const { deps, asking } = setup({ resolve: () => lead, questionControlFor: (() => ({ apply })) as never,
        terminal: { captureSized: async () => ({ text: drawn.pane, pane: { cols: drawn.cols, rows: 40, alternate: true, edge: true } }), submitTerminal: async () => true, keyTerminal: async () => true },
        readQuestion: async (_session, pane, cols) => { const read = screenFor('claude').inspect(pane, cols); return { question: read.question, dialog: null } },
        liveTurn: () => ({ engine: 'claude', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, asking: '1|', call: open }) }), caughtUp: caught })
      const frames = () => vi.mocked(deps.clients.sendCommander).mock.calls.map(([frame]) => frame as { type: string; payload: { requestId: string; questions: { q: string; options: string[] }[] } }).filter((frame) => frame.type === 'commander_question')
      asking.questionWatcher.start('s2')
      await vi.advanceTimersByTimeAsync(5000)
      const card = frames()[0].payload
      drawn = now
      const answer = async (pick: string, reviewed = false) => { const said = asking.answer({ agentId: 'a2', requestId: card.requestId, answers: { [card.questions[0].q]: pick }, ...(reviewed ? { expectedQuestions: card.questions } : {}) } as never); await vi.advanceTimersByTimeAsync(20_000); return said }
      return { answer, apply, caught }
    }
    const same = { pane: at(43, 'touch made.txt && echo done and dusted,', 'all of it'), cols: 43 }
    afterEach(() => { vi.useRealTimers() })

    it('is typed once the record, read to its end, names its call still', async () => {
      const { answer, apply, caught } = await told(same, 'c1')
      expect(await answer('Yes')).toEqual({ ok: true })
      expect(apply).toHaveBeenCalledOnce()
      expect(caught).toHaveBeenCalled()
    })

    it('is held to its own call', async () => {
      const { answer, apply } = await told(same, 'c2')
      expect(await answer('Yes')).toMatchObject({ ok: false })
      expect(apply).not.toHaveBeenCalled()
    })

    it.each<[string, () => Promise<boolean>]>([['not read to its end', async () => false], ['read too late', () => new Promise(() => {})]])('is the computer\'s where the record is %s, a no aside', async (_what, caughtUp) => {
      const yes = await told(same, 'c1', caughtUp)
      expect(await yes.answer('Yes')).toMatchObject({ ok: false })
      expect(yes.apply).not.toHaveBeenCalled()
      vi.useRealTimers()
      const no = await told(same, 'c1', caughtUp)
      expect(await no.answer('No')).toEqual({ ok: true })
      vi.useRealTimers()
      // As a phone answers: with the choices its card had.
      const phone = await told(same, 'c1', caughtUp)
      expect(await phone.answer('Yes', true)).toMatchObject({ ok: false })
      expect(await phone.answer('No', true)).toEqual({ ok: true })
    })

    it('waits for no record at the width it was told at', async () => {
      const { answer, caught } = await told({ pane: at(100, 'touch made.txt && echo done and dusted, all of it'), cols: 100 }, 'c1')
      expect(await answer('Yes')).toEqual({ ok: true })
      expect(caught).not.toHaveBeenCalled()
    })
  })

  it('hands a dial or window that attaches no question of an agent that is gone, and forgets it', () => {
    const { asking } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
    given(asking.questionWatcher).onQuestion('s9', 'r9', [{ q: 'Which branch?', options: [] }])
    const asked = asking.openQuestions.get('s1')
    expect(asking.openQuestionFrames()).toEqual([asked])
    expect(asking.openQuestions.has('s9')).toBe(false)
    expect(asking.pendingQuestion('s9')).toBeNull()
    expect(asking.monitorActivity('s9')).not.toBe('needsInput')
    expect(log.mock.calls.at(-1)?.[0]).toContain('s9 forgotten · its agent is gone · req=r9')
  })

  // A session that changed its id (a /clear) under a question kept past its turn: the clients already showing that
  // question are told it closed, or each would show it until restarted.
  it('tells every client that already shows a question of an agent that is gone that it closed', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onQuestion('s9', 'r9', [{ q: 'Which branch?', options: [] }])
    asking.openQuestionFrames()
    const closed = { type: 'commander_question_close', agentId: 's9', dbSessionId: 's9', payload: { requestId: 'r9' } }
    for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) expect(send).toHaveBeenCalledWith(closed)
  })

  // The window that attaches when none was here: a Desktop that reconnects, or a second window, starts nothing.
  it('has the watcher read again for a window that attaches when no other is here, and only then', () => {
    const { asking } = setup()
    const came = vi.spyOn(asking.questionWatcher, 'clientCame')
    asking.windowAttached(2)
    expect(came).not.toHaveBeenCalled()
    asking.windowAttached(1)
    expect(came).toHaveBeenCalledOnce()
  })

  // A window of reads with no client to tell ends unread (questionController.ts NO_CLIENT_MS), and the next client that
  // comes has it read: a device's join and a window's attach do that, and an app away from this desk is a client too.
  describe('an app that connects after 10 minutes with nobody here', () => {
    const SHIP: QuestionView = { kind: 'question', question: 'Ship it?', multi: false, typeRow: null, rows: [option('1', 'Yes'), option('2', 'No')] }
    const TEN_MINUTES = 10 * 60_000
    const POLL = 1_500
    beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'log').mockImplementation(() => {}) })
    afterEach(() => { vi.useRealTimers() })

    /** An agent whose pane shows a question, until `question` is null; `someone` is whether any client is here to be told. */
    const drawn = (someone: boolean) => {
      const here = { someone, question: SHIP as QuestionView | null }
      // Its transcript attached, as an agent's is by then: a question that offers a yes is told by its asking (#6147).
      const live = { engine: 'claude', snapshot: () => ({ identity: 't', turnOpen: true, continued: false, asking: '7|c1' }) } as const
      const { deps, asking } = setup({ readQuestion: async () => ({ question: here.question, dialog: null }), someoneCanAnswer: () => here.someone, liveTurn: () => live })
      const remote = vi.mocked(deps.clients.sendRemote)
      const questionsSent = () => remote.mock.calls.filter(([frame]) => frame.type === 'commander_question').map(([frame]) => frame.agentId)
      return { deps, asking, here, remote, questionsSent }
    }

    it('is told a question drawn meanwhile, once', async () => {
      const { asking, here, questionsSent } = drawn(false)
      asking.questionWatcher.linger('s1', 'attach')
      await vi.advanceTimersByTimeAsync(TEN_MINUTES + POLL)
      expect(questionsSent()).toEqual([])
      here.someone = true
      asking.reannounceRemote('joined')
      await vi.advanceTimersByTimeAsync(60_000)
      asking.questionWatcher.stopAll()
      expect(questionsSent()).toEqual(['a1'])
    })

    it('is told a question asked before they left once, and nobody who has it is told it again', async () => {
      const { deps, asking, here, remote, questionsSent } = drawn(true)
      asking.questionWatcher.linger('s1', 'attach')
      await vi.advanceTimersByTimeAsync(POLL)
      expect(questionsSent()).toEqual(['a1'])
      asking.questionWatcher.linger('s1', 'turn')
      here.someone = false
      await vi.advanceTimersByTimeAsync(TEN_MINUTES + POLL)
      remote.mockClear()
      const others = [vi.mocked(deps.clients.sendCommander), vi.mocked(deps.clients.sendLocal)]
      for (const send of others) send.mockClear()
      here.someone = true
      asking.reannounceRemote('joined')
      await vi.advanceTimersByTimeAsync(60_000)
      asking.questionWatcher.stopAll()
      expect(remote.mock.calls.map(([frame, connId]) => [frame.type, connId])).toEqual([['commander_question', 'joined'], ['commander_questions_open', 'joined']])
      // The devices and the windows here.
      expect(others.flatMap((send) => send.mock.calls)).toEqual([])
    })

    it('hears a question answered in the terminal meanwhile close, and the next app never hears of it', async () => {
      const { asking, here, remote } = drawn(true)
      asking.questionWatcher.linger('s1', 'attach')
      await vi.advanceTimersByTimeAsync(POLL)
      here.someone = false
      await vi.advanceTimersByTimeAsync(TEN_MINUTES + POLL)
      here.question = null
      here.someone = true
      remote.mockClear()
      asking.reannounceRemote('joined')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(remote.mock.calls.map(([frame]) => frame.type)).toEqual(['commander_question', 'commander_questions_open', 'commander_question_close'])
      remote.mockClear()
      asking.reannounceRemote('next')
      await vi.advanceTimersByTimeAsync(60_000)
      asking.questionWatcher.stopAll()
      expect(remote.mock.calls).toEqual([[{ type: 'commander_questions_open', payload: { requestIds: [] } }, 'next']])
    })

    // A linked machine joins as an app does: every 10 minutes, for its trust group's sync, its session held 3 minutes.
    it('costs one window of reads in all when it is a linked machine that comes again and again', async () => {
      const { deps, asking, here } = drawn(false)
      here.question = null
      const reads = vi.mocked(deps.terminal.captureSized)
      asking.questionWatcher.linger('s1', 'attach')
      await vi.advanceTimersByTimeAsync(TEN_MINUTES + POLL)
      const each: number[] = []
      for (let sync = 0; sync < 6; sync++) {
        reads.mockClear()
        here.someone = true
        asking.reannounceRemote(`sync-${sync}`)
        await vi.advanceTimersByTimeAsync(3 * 60_000)
        here.someone = false
        await vi.advanceTimersByTimeAsync(7 * 60_000)
        each.push(reads.mock.calls.length)
      }
      asking.questionWatcher.stopAll()
      expect(each).toEqual([7, 0, 0, 0, 0, 0])
    })

    it('costs no read when a window is here: nothing went unread', async () => {
      const { deps, asking, here } = drawn(true)
      here.question = null
      asking.questionWatcher.linger('s1', 'attach')
      await vi.advanceTimersByTimeAsync(TEN_MINUTES)
      const reads = vi.mocked(deps.terminal.captureSized)
      reads.mockClear()
      for (const app of ['phone', 'machine', 'phone-again']) {
        asking.reannounceRemote(app)
        await vi.advanceTimersByTimeAsync(TEN_MINUTES)
      }
      asking.questionWatcher.stopAll()
      expect(reads).not.toHaveBeenCalled()
    })
  })

  // With a window here nothing goes unread for want of a client, but a launch screen held past its cap is read on no clock,
  // only once as a client comes (questionController.ts `readPastCap`), an app away from this desk as any other.
  it('has a launch screen skipped in the terminal, past its cap, close for an app that connects while a window is here', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const row = { agentId: 'a5', sessionId: '', boundAt: null, engine: 'codex', active: true, registeredAt: 1, primaryRuntimeKey: 'tmux:%1' } as RegisteredSession
    let dialog: PersonDialog | null = 'update'
    const { deps, asking } = setup({ resolve: () => row, readQuestion: async () => ({ question: null, dialog }) })
    asking.questionWatcher.readLaunch(row)
    await vi.advanceTimersByTimeAsync(LAUNCH_READ_MS + 60_000)
    dialog = null
    const remote = vi.mocked(deps.clients.sendRemote)
    remote.mockClear()
    asking.reannounceRemote('joined')
    await vi.advanceTimersByTimeAsync(60_000)
    asking.questionWatcher.stopAll()
    vi.useRealTimers()
    expect(remote.mock.calls.map(([frame]) => frame.type)).toEqual(['commander_question', 'commander_questions_open', 'commander_question_close'])
  })

  it('closes it once when the watcher still held it, and the watcher lets go of the session', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onQuestion('s9', 'r9', [{ q: 'Which branch?', options: [] }])
    // As the watcher's stop closes a question it held: through the same close.
    const stop = vi.spyOn(asking.questionWatcher, 'stop').mockImplementation((sessionId) => { given(asking.questionWatcher).onQuestionGone(sessionId, 'r9') })
    asking.openQuestionFrames()
    expect(stop).toHaveBeenCalledExactlyOnceWith('s9')
    const closes = vi.mocked(deps.clients.sendCommander).mock.calls.filter(([frame]) => frame.type === 'commander_question_close')
    expect(closes).toEqual([[{ type: 'commander_question_close', agentId: 's9', dbSessionId: 's9', payload: { requestId: 'r9' } }]])
  })

  it('keeps a cloud agent\'s question, which the registry never knows', () => {
    const { asking } = setup()
    const cloud = { type: 'commander_question', agentId: 'cloud-a', payload: { requestId: 'cloud_q_1' } }
    asking.openQuestions.set('cloud-a', cloud)
    expect(asking.openQuestionFrames()).toEqual([cloud])
  })

  it('tells an app that connects no question of an agent that is gone', () => {
    const { deps, asking } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    given(asking.questionWatcher).onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
    given(asking.questionWatcher).onQuestion('s9', 'r9', [{ q: 'Which branch?', options: [] }])
    const asked = asking.openQuestions.get('s1')
    const remote = vi.mocked(deps.clients.sendRemote)
    remote.mockClear()
    asking.reannounceRemote('joined')
    // The gone agent's question is closed on every app that shows it, then the one that joined is told what is open.
    expect(remote.mock.calls).toEqual([
      [{ type: 'commander_question_close', agentId: 's9', dbSessionId: 's9', payload: { requestId: 'r9' } }],
      [asked, 'joined'], [{ type: 'commander_questions_open', payload: { requestIds: ['r1'] } }, 'joined'],
    ])
  })

  // A pane read from its launch rings under its agent id; at the bind the watcher moves it to the session (#5650), and
  // what this module holds of it moves too, so it is still open there and closes once, under the id it rang with.
  it('moves what it holds of a question asked before the bind to the session at the hand-over, and closes it once', () => {
    const bound = { agentId: 'a7', sessionId: 's7', engine: 'claude' } as RegisteredSession
    const { deps, asking } = setup({
      resolve: (id) => id === 'a7' || id === 's7' ? bound : agents.get(id),
      agentIdFor: (id) => id === 's7' ? 'a7' : agents.get(id)?.agentId ?? id,
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const watcher = given(asking.questionWatcher)
    watcher.onQuestion('a7', 'r7', [{ q: 'Ship it?', options: [] }])
    const asked = asking.openQuestions.get('a7')
    watcher.onRekey('a7', 's7')
    expect(asking.monitorActivity('s7')).toBe('needsInput')
    expect(asking.monitorActivity('a7')).toBe('idle')
    expect(asking.pendingQuestion('s7')).toMatchObject({ text: 'Ship it?' })
    expect(asking.pendingQuestion('a7')).toBeNull()
    expect(asking.openQuestionFrames()).toEqual([asked])
    // A hand-over with nothing left under the agent's id takes nothing from the session.
    watcher.onRekey('a7', 's7')
    expect(asking.monitorActivity('s7')).toBe('needsInput')
    const remote = vi.mocked(deps.clients.sendRemote)
    remote.mockClear()
    asking.reannounceRemote('joined')
    expect(remote.mock.calls).toEqual([[asked, 'joined'], [{ type: 'commander_questions_open', payload: { requestIds: ['r7'] } }, 'joined']])

    const local = vi.mocked(deps.clients.sendLocal)
    local.mockClear()
    watcher.onQuestionGone('s7', 'r7')
    expect(local.mock.calls).toEqual([[{ type: 'commander_question_close', agentId: 'a7', dbSessionId: 's7', payload: { requestId: 'r7' } }]])
    expect(asking.openQuestionFrames()).toEqual([])
    expect(asking.monitorActivity('s7')).toBe('idle')
  })

  // The recaps hold back a turn's "done" while a question waits in its session (lib/agentNotifications.ts): told the
  // hand-over, they hold it back for the session's first turn while the moved dialog still waits (#5650, review m2).
  it('tells the recaps the hand-over: the question is answered under the agent id and asked under the session, once', () => {
    const bound = { agentId: 'a7', sessionId: 's7', engine: 'claude' } as RegisteredSession
    const { asking } = setup({
      resolve: (id) => id === 'a7' || id === 's7' ? bound : agents.get(id),
      agentIdFor: (id) => id === 's7' ? 'a7' : agents.get(id)?.agentId ?? id,
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const heard = vi.fn()
    asking.hearQuestions(heard)
    const watcher = given(asking.questionWatcher)
    watcher.onDialog!('a7', 'd7', 'trust')
    watcher.onRekey!('a7', 's7')
    watcher.onRekey!('a7', 's7')
    expect(heard.mock.calls).toEqual([['asked', 'a7', 'd7'], ['answered', 'a7', 'd7'], ['asked', 's7', 'd7']])
  })
})

describe('question_response', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keys the answer through the questions\' own answer, and says what became of it once typed', async () => {
    const { asking } = setup()
    const typed = vi.spyOn(asking.questions, 'answer').mockResolvedValue({ ok: true })
    const replies: Array<Record<string, unknown>> = []
    asking.questionResponse({ agentId: 'a1', requestId: 'q_1', answers: { q: 'Tea' } }, (result) => { replies.push(result) })
    expect(typed).toHaveBeenCalledWith({ agentId: 'a1', requestId: 'q_1', answers: { q: 'Tea' } })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ ok: true }]))
  })

  it('answers outside the connection\'s line: a refusal, in its fields, or a failure, once the dialog is done', async () => {
    let finish!: (result: { ok: false; error: 'STALE_QUESTION'; detail: string }) => void
    const replies: Array<Record<string, unknown>> = []
    const respond = createQuestionResponse(() => new Promise((resolve) => { finish = resolve }))
    respond({ agentId: 'a1', requestId: 'q_0badf00d', answers: { q: 'Yes' } }, (result) => { replies.push(result) })
    expect(replies).toEqual([])
    finish({ ok: false, error: 'STALE_QUESTION', detail: 'That question changed before your answer arrived.' })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(replies[0]).toStrictEqual({ error: 'STALE_QUESTION', detail: 'That question changed before your answer arrived.' })
    expect(Object.keys(replies[0])).toEqual(['error', 'detail'])
    createQuestionResponse(async () => { throw new Error('tmux gone') })({ requestId: 'q_2' }, (result) => { replies.push(result) })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(replies[1]).toStrictEqual({ error: 'ANSWER_FAILED', detail: 'The answer could not be entered.' })
  })

  it('says nothing for an answer nobody took', async () => {
    const reply = vi.fn()
    createQuestionResponse(() => undefined)({ requestId: 'q_3' }, reply)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(reply).not.toHaveBeenCalled()
  })
})
