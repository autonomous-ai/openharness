/** What became of every message at a stop or an update, said once, before the controller goes (#6058). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appMessage } from '../testing/appMessage.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { MoveGate } from './hostMove/gate.js'
import { messageStillWaitsText } from './messageHolds.js'
import type { RegisteredSession } from './registry.js'
import { ANSWER_WITHIN_MS, BOX_NOT_EMPTY, LEFT_IN_BOX, NOT_CONFIRMED, OPENCLAW_NOT_READY, SessionInputController, TYPED_MID_TURN, type LeftEnd, type SessionInputDeps } from './sessionInput.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, terminalActionPossiblyExecuted, terminalActionRejected, terminalEnterWithheld, type TerminalActionResult } from './terminalTypes.js'

type Paste = boolean | TerminalActionResult
type Engine = RegisteredSession['engine']
const REFUSED = 'Harness restarted before this message was sent. Send it again.'
const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
const withheld = terminalEnterWithheld('screen_unreadable')
const never = <T>() => new Promise<T>(() => {})
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** A pane that takes what is typed, each engine's agents by id: `a1`, `a2` and so on. */
function setup(engine: Engine = 'codex', over: Partial<SessionInputDeps> = {}) {
  const gate = new MoveGate()
  const left = new Set<string>()
  const t = {
    gate, left,
    /** What the pane took, whole: a try that typed nothing is not here. */
    typed: [] as string[], keys: [] as string[],
    deliveries: [] as unknown[], errors: [] as string[], leftCalls: [] as string[],
    paste: vi.fn<(agentId: string, text: string) => Promise<Paste>>(async () => ok),
    look: vi.fn<() => Promise<LeftEnd>>(() => never()),
    sendKey: vi.fn<SessionInputDeps['sendKey']>(async () => true),
    /** What each delivery was told since it was taken: `queued` says nothing of its end. */
    ends: () => t.deliveries.filter((event) => (event as { state: string }).state !== 'queued'),
  }
  const inject = async (agentId: string, text: string): Promise<Paste> => {
    const result = await t.paste(agentId, text)
    if (typeof result === 'boolean' ? result : result.state !== 'failed') t.typed.push(text)
    return result
  }
  const controller = new SessionInputController({
    readScreen: readInlineScreen, submission: inlineSubmission, moveGate: gate,
    getSession: (id) => ({ agentId: id, sessionId: id, engine, runtimes: [] }) as unknown as RegisteredSession,
    validateRuntime: async () => true, beforeTeamWrite: async () => null, inject,
    sendKey: async (id, key, allowed) => { if (allowed?.() === false) return false; t.keys.push(key); return t.sendKey(id, key) },
    onError: (_id, words) => { t.errors.push(words) },
    onDelivery: ({ deliveryId, state, reason }) => { t.deliveries.push({ deliveryId, state, ...(reason ? { reason } : {}) }) },
    left: { look: t.look, has: (id) => left.has(id), stopped: () => false, entered: () => true, turnStarted: async () => {},
      keep: (id, text) => { t.leftCalls.push(`keep ${id} ${text}`) }, stop: (id) => { t.leftCalls.push(`stop ${id}`) }, forget: (id) => { t.leftCalls.push(`forget ${id}`) } },
    ...over,
  })
  /** A person's message, and each thing its receipt hears. */
  const send = (text: string, agentId = 'a1') => {
    const receipts: unknown[][] = []
    controller.submit(agentId, text, undefined, (...said: unknown[]) => { receipts.push(said) })
    return receipts
  }
  return { ...t, controller, send, inject }
}
type Rig = ReturnType<typeof setup>

/** A paste the test ends. */
function pasting(t: Rig) {
  let end!: (result: Paste) => void, fail!: (error: Error) => void
  t.paste.mockImplementationOnce(() => new Promise<Paste>((resolve, reject) => { end = resolve; fail = reject }))
  return { end: (result: Paste) => end(result), fail: () => fail(new Error('the pane is gone')) }
}

/** Everything a message could still wait for comes: nothing more is typed, pressed or said. */
async function after(t: Rig) {
  const before = structuredClone([t.typed, t.keys, t.ends(), t.errors, t.leftCalls])
  t.paste.mockImplementation(async () => ok)
  t.look.mockImplementation(async () => ({ end: 'gone' }))
  for (const id of ['a1', 'a2', 'a3']) { t.controller.onTurnEnded(id); await t.gate.release(id) }
  await pass(10 * 60_000)
  expect([t.typed, t.keys, t.ends(), t.errors, t.leftCalls]).toEqual(before)
}

const said: string[] = []
beforeEach(() => {
  vi.useFakeTimers()
  said.length = 0
  for (const to of ['log', 'warn', 'error'] as const) vi.spyOn(console, to).mockImplementation((...line: unknown[]) => { said.push(line.join(' ')) })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const logged = () => said.filter((line) => line.startsWith('[inject] stopping'))

const none = () => ({})
/** Each way a message waits, typed nowhere: the engine, and what makes it wait. `send` puts it there. */
const WAITS: Array<[string, Engine, () => Partial<SessionInputDeps>, (t: Rig, send: () => void) => void]> = [
  ['queued behind a turn', 'agy', none, (t, send) => { t.controller.setTurnOpen('a1', true); send() }],
  ['behind another write', 'codex', none, (t, send) => {
    t.paste.mockImplementation(async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED))
    t.controller.submit('a1', 'the write ahead of it'); send()
  }],
  ['held by a cancel', 'codex', none, (t, send) => { t.sendKey.mockImplementation(() => never()); t.controller.cancel('a1'); send() }],
  ['held by a move', 'codex', none, (t, send) => { t.gate.hold('a1'); send() }],
  ['behind words left in the box', 'codex', none, (t, send) => { t.paste.mockImplementation(async () => terminalActionNotStarted(LEFT_IN_BOX)); send() }],
  ['for its pane', 'openclaw', none, (t, send) => { t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY)); send() }],
  ['for the pane\'s lease', 'codex', none, (t, send) => { t.paste.mockImplementation(async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED)); send() }],
  ['for its engine\'s reader', 'codex', () => ({ engineStarting: () => new Promise((up) => setTimeout(up, 30_000, true)) }), (_t, send) => { send() }],
  ['for its engine to be checked', 'codex', () => ({ validateRuntime: () => new Promise((valid) => setTimeout(valid, 5_000, false)) }), (_t, send) => { send() }],
  ['for its engine to be checked again', 'codex', () => {
    // There as its reader starts, and gone once that is up.
    let up = false
    return { engineStarting: async () => up = true, validateRuntime: async () => up ? new Promise<boolean>((valid) => setTimeout(valid, 5_000, false)) : true }
  }, (_t, send) => { send() }],
  ['for a check of its engine that fails', 'codex', () => ({ validateRuntime: () => new Promise((_valid, fail) => setTimeout(fail, 5_000, new Error('no answer'))) }), (_t, send) => { send() }],
]
/** A delivery waits as a person's message does, and behind a draft too. */
const DELIVERY_WAITS: typeof WAITS = [...WAITS,
  ['behind a draft', 'codex', none, (t, send) => { t.paste.mockImplementation(async () => terminalActionNotStarted(BOX_NOT_EMPTY)); send() }]]

describe('what waits when Harness stops (#6058)', () => {
  it.each(WAITS)('a message waiting %s is refused once, and never typed', async (_how, engine, over, wait) => {
    const t = setup(engine, over())
    let receipts!: unknown[][]
    wait(t, () => { receipts = t.send('waiting') })
    await pass(0)
    await t.controller.answerWaiting()
    expect(receipts).toEqual([['held', REFUSED]])
    expect(t.errors).toEqual([REFUSED])
    await after(t)
    expect(receipts).toHaveLength(1)
    expect(t.typed).toEqual([])
  })

  it.each(['dial:1', 'program:1'].flatMap((id) => DELIVERY_WAITS.map(([how, ...rest]) => [id, how, ...rest] as const)))(
    '%s, waiting %s: its delivery is rejected', async (id, _how, engine, over, wait) => {
      const t = setup(engine, over())
      wait(t, () => { t.controller.submit('a1', 'waiting', id) })
      await pass(0)
      await t.controller.answerWaiting()
      expect(t.ends()).toEqual([{ deliveryId: id, state: 'rejected', reason: 'restarting' }])
      expect(t.errors).toEqual([REFUSED])
      await after(t)
      expect(t.typed).toEqual([])
    })

  it.each([
    ['waiting for the box', (t: Rig) => { t.paste.mockImplementation(async () => terminalActionNotStarted(BOX_NOT_EMPTY)) }],
    ['held by a move', (t: Rig) => { t.gate.hold('a1') }],
  ] as const)('a delivery taken back before the stop is not answered again: %s', async (_how, before) => {
    const t = setup()
    before(t)
    t.controller.submit('a1', 'waiting', 'dial:1')
    await pass(0)
    expect(t.controller.cancelDelivery('dial:1')).toBe(true)
    await t.controller.answerWaiting()
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', state: 'rejected', reason: 'cancelled' }])
    expect(t.errors).toEqual([])
  })
})

describe('a teammate\'s delivery gets nothing, wherever it is: its mailbox takes it back', () => {
  it.each(DELIVERY_WAITS)('waiting %s', async (_how, engine, over, wait) => {
    const t = setup(engine, over())
    wait(t, () => { t.controller.submit('a1', 'from a teammate', 'team:1') })
    await pass(0)
    await t.controller.answerWaiting()
    expect([t.ends(), t.errors, logged()]).toEqual([[], [], []])
    await after(t)
    expect(t.typed).toEqual([])
  })

  it('its Enter held back: Harness never presses it', async () => {
    const t = setup()
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    await t.controller.answerWaiting()
    expect([t.ends(), t.errors, t.leftCalls]).toEqual([[], [], ['stop a1']])
    await after(t)
  })

  it('sent, its turn not seen: kept as left in the box', async () => {
    const t = setup()
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    await t.controller.answerWaiting()
    expect([t.ends(), t.errors, t.leftCalls]).toEqual([[{ deliveryId: 'team:1', state: 'delivered' }], [], ['keep a1 from a teammate']])
    await after(t)
  })

  it.each([
    ['taken', false, (paste: ReturnType<typeof pasting>) => paste.end(ok), ['keep a1 from a teammate']],
    ['taken into a running turn', true, (paste: ReturnType<typeof pasting>) => paste.end(ok), []],
    ['failed', false, (paste: ReturnType<typeof pasting>) => paste.fail(), ['keep a1 from a teammate']],
  ] as const)('being pasted, then %s', async (_how, turnOpen, end, leftCalls) => {
    const t = setup(), paste = pasting(t)
    t.controller.setTurnOpen('a1', turnOpen)
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    end(paste)
    await answered
    expect([t.ends(), t.errors, t.leftCalls]).toEqual([[], [], leftCalls])
    await after(t)
  })
})

describe('an agent\'s first task gets nothing: its row keeps it', () => {
  it.each([
    ['queued', (t: Rig) => { t.controller.setTurnOpen('a1', true) }, []],
    ['behind another write', (t: Rig) => {
      t.paste.mockImplementation(async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED))
      t.controller.submit('a1', 'from a teammate', 'team:1')
    }, []],
    ['waiting for its pane', (t: Rig) => { t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY)) }, []],
    ['sent, its turn not seen', () => {}, ['keep a1 the first task']],
  ] as const)('%s', async (_how, before, leftCalls) => {
    const t = setup('openclaw')
    before(t)
    t.controller.submitFirstTask('a1', 'the first task')
    await pass(0)
    await t.controller.answerWaiting()
    expect([t.ends(), t.errors, t.leftCalls, logged()]).toEqual([[], [], leftCalls, []])
    await after(t)
  })

  it('handed over after the stop began: never typed', async () => {
    const t = setup('openclaw')
    await t.controller.answerWaiting()
    t.controller.submitFirstTask('a1', 'the first task')
    await pass(1_000)
    expect([t.typed, t.errors]).toEqual([[], []])
  })
})

describe('what is in the box when Harness stops', () => {
  it.each(['claude', 'codex'] as const)('%s, typed, its Enter held back: in the prompt, at once, and no Enter follows', async (engine) => {
    const t = setup(engine)
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    const receipts = t.send('go on')
    await pass(1_500)
    expect(t.look).toHaveBeenCalledOnce()
    t.errors.length = 0
    await t.controller.answerWaiting()
    expect(receipts).toEqual([['withheld', messageStillWaitsText(engine)]])
    expect(t.errors).toEqual([messageStillWaitsText(engine)])
    expect(t.leftCalls).toEqual(['stop a1'])
    await after(t)
    expect(receipts).toHaveLength(1)
    expect(t.keys).toEqual([])
  })

  it('the dial\'s words, their Enter held back: unknown, as when nobody waits for them any more', async () => {
    const t = setup()
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    t.controller.submit('a1', 'go on', 'dial:1')
    await pass(0)
    await t.controller.answerWaiting()
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', state: 'unknown', reason: 'enter_withheld' }])
    await after(t)
  })

  it('sent, its turn not seen: unknown, and kept as left in the box', async () => {
    const t = setup()
    const receipts = t.send('go on')
    await pass(0)
    await t.controller.answerWaiting()
    expect(receipts).toEqual([['ambiguous', NOT_CONFIRMED]])
    expect(t.errors).toEqual([NOT_CONFIRMED])
    expect(t.leftCalls).toEqual(['keep a1 go on'])
    await after(t)
    expect(t.keys).toEqual([])
  })

  it('the dial\'s words sent, their turn not seen: unknown', async () => {
    const t = setup()
    t.controller.submit('a1', 'go on', 'dial:1')
    await pass(0)
    await t.controller.answerWaiting()
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', state: 'delivered' }, { deliveryId: 'dial:1', state: 'unknown', reason: 'dispatch_ambiguous' }])
    expect(t.leftCalls).toEqual(['keep a1 go on'])
    await after(t)
  })

  it.each([undefined, 'dial:1'])('its box being read again as the stop comes, a read that fails after it says nothing more (%s)', async (deliveryId) => {
    let fail!: (error: Error) => void
    const t = setup('cursor', { capture: () => new Promise((_read, reject) => { fail = reject }) })
    t.controller.submit('a1', 'go on', deliveryId, deliveryId ? undefined : () => {})
    await pass(10_000)
    await t.controller.answerWaiting()
    fail(new Error('the pane is gone'))
    await after(t)
    expect(t.errors).toEqual([NOT_CONFIRMED])
  })

  it.each([['codex', true], ['terminal', false]] as const)('sent into a running turn, and said so: nothing more, and not kept (%s)', async (engine, turnOpen) => {
    const t = setup(engine), app = appMessage()
    t.controller.setTurnOpen('a1', turnOpen)
    t.controller.submit('a1', 'go on', undefined, app.receipt)
    await pass(0)
    expect(app.told).toEqual([['sent']])
    await t.controller.answerWaiting()
    expect(app).toMatchObject({ told: [['sent']], counted: ['taken'] })
    expect([t.errors, t.leftCalls, logged()]).toEqual([[], [], []])
    await after(t)
  })

  it('sent into a running turn, its paste in doubt: unknown, and kept', async () => {
    const t = setup(), app = appMessage()
    t.controller.setTurnOpen('a1', true)
    t.paste.mockImplementationOnce(async () => terminalActionPossiblyExecuted('no answer'))
    t.controller.submit('a1', 'go on', undefined, app.receipt)
    await pass(0)
    await t.controller.answerWaiting()
    expect(app.told).toEqual([['unknown', NOT_CONFIRMED]])
    expect(t.leftCalls).toEqual(['keep a1 go on'])
  })
})

describe('what is being pasted when Harness stops', () => {
  it.each([
    ['taken', false, ok, ['ambiguous', NOT_CONFIRMED], ['keep a1 go on']],
    ['taken into a running turn', true, ok, ['taken'], []],
    ['in doubt, into a running turn', true, terminalActionPossiblyExecuted('no answer'), ['ambiguous', NOT_CONFIRMED], ['keep a1 go on']],
    ['withheld', false, withheld, ['withheld', messageStillWaitsText('codex')], ['stop a1']],
    ['not started', false, terminalActionNotStarted(TERMINAL_LEASE_REFUSED), ['held', REFUSED], []],
    ['held by the screen', false, terminalActionNotStarted('permission_open'), ['held', REFUSED], []],
    ['refused by the terminal', false, terminalActionRejected('no'), ['held', REFUSED], []],
  ] as const)('waits for the paste, then answers as it ended: %s', async (_how, turnOpen, result, answer, leftCalls) => {
    const t = setup(), paste = pasting(t)
    t.controller.setTurnOpen('a1', turnOpen)
    const receipts = t.send('go on')
    await pass(ANSWER_WITHIN_MS)
    let over = false
    const answered = t.controller.answerWaiting().then(() => { over = true })
    await pass(ANSWER_WITHIN_MS - 1)
    expect([over, receipts]).toEqual([false, []])
    t.left.add('a1')
    paste.end(result)
    await answered
    expect(receipts).toEqual([answer])
    expect(t.errors).toEqual(answer.slice(1))
    expect(t.leftCalls).toEqual(leftCalls)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    await after(t)
    expect(receipts).toHaveLength(1)
  })

  it.each([
    ['taken', false, ok, { state: 'unknown', reason: 'dispatch_ambiguous' }, [NOT_CONFIRMED]],
    ['taken into a running turn', true, ok, { state: 'unknown', reason: TYPED_MID_TURN }, []],
    ['withheld', false, withheld, { state: 'unknown', reason: 'enter_withheld' }, [messageStillWaitsText('codex')]],
    ['not started', false, terminalActionNotStarted(TERMINAL_LEASE_REFUSED), { state: 'rejected', reason: 'restarting' }, [REFUSED]],
  ] as const)('the dial\'s words: %s', async (_how, turnOpen, result, end, told) => {
    const t = setup(), paste = pasting(t)
    t.controller.setTurnOpen('a1', turnOpen)
    t.controller.submit('a1', 'go on', 'dial:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    t.left.add('a1')
    paste.end(result)
    await answered
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', ...end }])
    // Said to be on its way as it was taken, and never again: its answer is its last word.
    expect(t.deliveries.filter((event) => (event as { state: string }).state === 'queued')).toHaveLength(1)
    expect(t.errors).toEqual(told)
    await after(t)
  })

  it.each([undefined, 'dial:1'])('a paste that fails: unknown, said once (%s)', async (deliveryId) => {
    const t = setup(), paste = pasting(t)
    t.controller.submit('a1', 'go on', deliveryId, deliveryId ? undefined : () => {})
    await pass(0)
    const answered = t.controller.answerWaiting()
    paste.fail()
    await answered
    await pass(0)
    expect(t.errors).toEqual([NOT_CONFIRMED])
    expect(t.leftCalls).toEqual(['keep a1 go on'])
  })

  it.each([false, true])('for longer than ANSWER_WITHIN_MS: unknown, kept, and the step is over (a turn open: %s)', async (turnOpen) => {
    const t = setup(), paste = pasting(t)
    t.controller.setTurnOpen('a1', turnOpen)
    const receipts = t.send('go on')
    await pass(0)
    let over = false
    void t.controller.answerWaiting().then(() => { over = true })
    await pass(ANSWER_WITHIN_MS)
    expect(over).toBe(true)
    expect(receipts).toEqual([['ambiguous', NOT_CONFIRMED]])
    expect(t.leftCalls).toEqual(['keep a1 go on'])
    // It ends after all, and is typed: nothing more is said.
    const { errors, leftCalls } = structuredClone({ errors: t.errors, leftCalls: t.leftCalls })
    paste.end(ok)
    await pass(60_000)
    expect([receipts.length, t.errors, t.leftCalls, t.keys]).toEqual([1, errors, leftCalls, []])
  })

  it('three agents, each being pasted: ANSWER_WITHIN_MS in all, not each', async () => {
    const t = setup()
    t.paste.mockImplementation(() => never())
    const receipts = ['a1', 'a2', 'a3'].map((id) => t.send('go on', id))
    await pass(0)
    let over = false
    void t.controller.answerWaiting().then(() => { over = true })
    await pass(ANSWER_WITHIN_MS)
    expect(over).toBe(true)
    expect(receipts).toEqual(Array(3).fill([['ambiguous', NOT_CONFIRMED]]))
  })

  it('a message awaiting its turn and the dial\'s being pasted behind it: each its own answer', async () => {
    const t = setup(), first = t.send('go on')
    await pass(0)
    const paste = pasting(t)
    t.controller.submit('a1', 'and then', 'dial:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    expect(first).toEqual([['ambiguous', NOT_CONFIRMED]])
    paste.end(terminalActionNotStarted(LEFT_IN_BOX))
    await answered
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', state: 'rejected', reason: 'restarting' }])
    await after(t)
  })
})

describe('the step itself', () => {
  it('a message that comes after is refused with the same words; a teammate\'s is ignored', async () => {
    const t = setup()
    t.paste.mockImplementationOnce(() => never())
    t.controller.submit('a2', 'being pasted', 'team:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    const during = t.send('while it answers')
    t.controller.submit('a1', 'the dial\'s', 'dial:1')
    t.controller.submit('a1', 'from a teammate', 'team:2')
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect([during, t.send('after it')]).toEqual([[['held', REFUSED]], [['held', REFUSED]]])
    expect(t.deliveries.filter((event) => (event as { deliveryId: string }).deliveryId !== 'team:1'))
      .toEqual([{ deliveryId: 'dial:1', state: 'rejected', reason: 'restarting' }])
    await after(t)
    expect(t.typed).toEqual([])
  })

  it('a copy of a message already sent, which comes after, is told so, never refused', async () => {
    const t = setup(), app = appMessage(), copy = appMessage()
    t.controller.setTurnOpen('a1', true)
    t.controller.submit('a1', 'go on', undefined, app.receipt)
    await pass(0)
    await t.controller.answerWaiting()
    t.controller.submit('a1', 'go on', undefined, copy.receipt)
    expect(copy.told).toEqual([['sent']])
  })

  it('nothing waiting: no timer, no delivery, no left call, no log line', async () => {
    const t = setup()
    t.controller.setTurnOpen('a1', true)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await t.controller.answerWaiting()
    expect(timers).not.toHaveBeenCalled()
    expect([t.deliveries, t.errors, t.leftCalls, said]).toEqual([[], [], [], []])
  })

  it('called twice, it answers once, and both wait for it', async () => {
    const t = setup(), paste = pasting(t), receipts = t.send('go on')
    await pass(0)
    const over: number[] = []
    const both = [1, 2].map((call) => t.controller.answerWaiting().then(() => { over.push(call) }))
    await pass(ANSWER_WITHIN_MS / 2)
    expect(over).toEqual([])
    paste.end(ok)
    await Promise.all(both)
    expect(receipts).toHaveLength(1)
    expect(logged()).toHaveLength(1)
  })

  it('logs how many of each, and never a word or an id', async () => {
    const t = setup(), words = 'words nobody may log'
    const app = () => Object.assign(() => {}, { id: 'id-nobody-may-log' })
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    t.controller.submit('a1', words, undefined, app())
    await pass(0)
    t.controller.submit('a2', words, undefined, app())
    await pass(0)
    t.gate.hold('a3')
    t.controller.submit('a3', words, undefined, app())
    said.length = 0
    await t.controller.answerWaiting()
    expect(said.join('\n')).not.toMatch(/nobody may log|id-nobody-may-log/)
    expect(said).toContain('[inject] stopping · refused=1 · in_prompt=1 · unknown=1')
  })
})
