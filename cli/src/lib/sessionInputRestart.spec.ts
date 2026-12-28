/** What became of every message at a stop or an update, said once, before the controller goes (#6058). */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaneInbox } from '../messages/inbox.js'
import { Mailbox } from '../messages/mailbox.js'
import { deliveryLine, type Message } from '../messages/model.js'
import { MessageStore } from '../messages/store.js'
import { appMessage } from '../testing/appMessage.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { MoveGate } from './hostMove/gate.js'
import { messageStillWaitsText, picturesLeftText } from './messageHolds.js'
import type { RegisteredSession } from './registry.js'
import { ANSWER_WITHIN_MS, BOX_NOT_EMPTY, LEFT_IN_BOX, NOT_CONFIRMED, OPENCLAW_NOT_READY, SessionInputController, STOPPED_FIRST, TYPED_MID_TURN, type LeftEnd, type SessionInputDeps, type Typing } from './sessionInput.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, terminalActionPossiblyExecuted, terminalActionRejected, terminalEnterWithheld, type TerminalActionResult } from './terminalTypes.js'

type Paste = boolean | TerminalActionResult
type Engine = RegisteredSession['engine']
const REFUSED = 'Harness restarted before this message was sent. Send it again.'
const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
const STOPPED = 'Not sent: you pressed Stop while it waited.'
const withheld = terminalEnterWithheld('screen_unreadable')
const never = <T>() => new Promise<T>(() => {})
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const rule = '─'.repeat(40)

/** A pane that takes what is typed, each engine's agents by id: `a1`, `a2` and so on. */
function setup(engine: Engine = 'codex', over: Partial<SessionInputDeps> = {}) {
  const gate = new MoveGate()
  const left = new Set<string>()
  /** Each agent's last Stop, as core/leftInBox.ts keeps it. */
  const stops = new Map<string, object>()
  const t = {
    gate, left,
    /** What the pane took, whole: a try that typed nothing is not here. */
    typed: [] as string[], keys: [] as string[],
    deliveries: [] as unknown[], errors: [] as string[], leftCalls: [] as string[],
    paste: vi.fn<(agentId: string, text: string) => Promise<Paste>>(async () => ok),
    look: vi.fn<(agentId: string, enters?: () => boolean) => Promise<LeftEnd>>(() => never()),
    sendKey: vi.fn<SessionInputDeps['sendKey']>(async () => true),
    /** What each delivery was told since it was taken: `queued` says nothing of its end. */
    ends: () => t.deliveries.filter((event) => (event as { state: string }).state !== 'queued'),
  }
  const inject = async (agentId: string, text: string, _holds?: 'delivery' | 'person', typing?: Typing): Promise<Paste> => {
    typing?.at('pasting')
    const result = await t.paste(agentId, text)
    if (typeof result === 'boolean' ? result : result.state !== 'failed') t.typed.push(text)
    return result
  }
  const controller = new SessionInputController({
    readScreen: readInlineScreen, submission: inlineSubmission, moveGate: gate,
    getSession: (id) => ({ agentId: id, sessionId: id, engine, runtimes: [] }) as unknown as RegisteredSession,
    // Claude Code's Stop reads its turn off the screen (#6216), at work until a key is in.
    ...(engine === 'claude' && { capture: async () => `${t.keys.length ? '● Done.\n\n' : '✻ Working… (3s)\n\n'}${rule}\n❯\n${rule}\n  ? for shortcuts` }),
    validateRuntime: async () => true, beforeTeamWrite: async () => null, inject,
    sendKey: async (id, key, allowed) => { if (allowed?.() === false) return false; t.keys.push(key); return t.sendKey(id, key) },
    onError: (_id, words) => { t.errors.push(words) },
    onDelivery: ({ deliveryId, state, reason }) => { t.deliveries.push({ deliveryId, state, ...(reason ? { reason } : {}) }) },
    left: { look: t.look, touch: () => {}, has: (id) => left.has(id), stopped: () => false, entered: () => true, turnStarted: async () => {},
      keep: (id, text, _typedInto, entered) => { t.leftCalls.push(`keep ${id} ${text}${entered === false ? ' · not entered' : ''}`) }, stop: (id) => { t.leftCalls.push(`stop ${id}`); stops.set(id, {}) },
      going: (id) => { const last = stops.get(id); return () => stops.get(id) === last },
      back: (session, texts) => { t.leftCalls.push(`back ${session.agentId} ${texts.join('+')}`) }, holds: async () => null, forget: (id) => { t.leftCalls.push(`forget ${id}`) } },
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
  ['queued behind a turn', 'opencode', none, (t, send) => { t.controller.setTurnOpen('a1', true); send() }],
  ['behind another write', 'codex', none, (t, send) => {
    t.paste.mockImplementation(async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED))
    t.controller.submit('a1', 'the write ahead of it', 'team:ahead'); send()
  }],
  ['held by a cancel', 'claude', none, (t, send) => { t.sendKey.mockImplementation(() => never()); t.controller.cancel('a1'); send() }],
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

describe('a teammate\'s delivery that waits gets nothing: its mailbox takes it back', () => {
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
    ['taken', false, (paste: ReturnType<typeof pasting>) => paste.end(ok), { state: 'delivered' }, ['keep a1 from a teammate']],
    ['taken into a running turn', true, (paste: ReturnType<typeof pasting>) => paste.end(ok), { state: 'delivered' }, []],
    ['failed', false, (paste: ReturnType<typeof pasting>) => paste.fail(), { state: 'unknown', reason: 'dispatch_ambiguous' }, ['stop a1', 'keep a1 from a teammate']],
    ['withheld', false, (paste: ReturnType<typeof pasting>) => paste.end(withheld), { state: 'queued', reason: 'enter_withheld' }, ['stop a1']],
    ['not over within ANSWER_WITHIN_MS', false, () => {}, { state: 'unknown', reason: 'dispatch_ambiguous' }, ['stop a1', 'keep a1 from a teammate']],
  ] as const)('being pasted, then %s: its mailbox is told so, and nobody else', async (_how, turnOpen, end, told, leftCalls) => {
    const t = setup(), paste = pasting(t)
    t.controller.setTurnOpen('a1', turnOpen)
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    end(paste)
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.deliveries).toEqual([{ deliveryId: 'team:1', state: 'queued' }, { deliveryId: 'team:1', ...told }])
    expect([t.errors, t.leftCalls, logged()]).toEqual([[], leftCalls, []])
    await after(t)
  })
})

describe('a teammate\'s message over a restart, with its real mailbox', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'restart-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  /** One message in the mailbox, which goes on over the core's restart, as it does at an update. */
  function posted(before: (t: Rig) => void) {
    const store = new MessageStore(join(root, 'state')), inbox = new PaneInbox(join(root, 'inbox'))
    let core: Rig
    const mailbox = new Mailbox({
      store, inbox, agent: () => ({ pane: '%1', session: 'a1', available: true, engine: 'codex' }),
      deliver: (agentId, text, id) => { core.controller.submit(agentId, text, id) },
      refused: () => null, ready: () => true, text: (_delivery, message) => message.text, changed: () => {},
    })
    const start = (): Rig => core = setup('codex', { onDelivery: (event) => { mailbox.observe(event) } })
    const old = start()
    before(old)
    const message: Message = { id: 'm0000001', tabId: 'app', text: 'from a teammate', at: 1, from: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex', machine: 'studio' }, to: [{ machineId: 'm1', agentId: 'a1', name: 'api' }] }
    store.record(message)
    const delivery = mailbox.accept(message, 'a1')
    /** The new core is up, and the mailbox has met it: what it types. */
    const restarted = async () => {
      const fresh = start()
      mailbox.takeBackAttempts()
      mailbox.pump()
      await pass(0)
      return fresh.typed
    }
    return { old, delivery, inbox, restarted }
  }

  it.each([
    ['pasted as the stop comes', ok, 'delivered', undefined],
    ['pasted, its answer in doubt', terminalActionPossiblyExecuted('no answer'), 'delivered', undefined],
    ['its Enter held back as the stop comes', withheld, 'failed', deliveryLine('ENTER_WITHHELD')],
    ['its paste not over in time', null, 'delivered', deliveryLine('PANE_UNCONFIRMED')],
  ] as const)('%s: typed once', async (_how, result, state, reason) => {
    let paste!: ReturnType<typeof pasting>
    const t = posted((old) => { paste = pasting(old) })
    await pass(0)
    const answered = t.old.controller.answerWaiting()
    if (result) paste.end(result)
    await pass(ANSWER_WITHIN_MS)
    await answered
    paste.end(ok)
    await pass(0)
    expect(t.old.typed).toEqual(['from a teammate'])
    expect(await t.restarted()).toEqual([])
    expect(t.delivery).toMatchObject({ state, ...(reason ? { reason } : {}) })
    expect(t.inbox.waiting('%1', t.delivery.key)).toBe(false)
  })

  it('its Enter held back before the stop: typed once', async () => {
    const t = posted((old) => { old.left.add('a1'); old.paste.mockImplementationOnce(async () => withheld) })
    await pass(0)
    await t.old.controller.answerWaiting()
    expect(await t.restarted()).toEqual([])
    expect(t.delivery).toMatchObject({ state: 'failed', reason: deliveryLine('ENTER_WITHHELD') })
  })

  it.each([
    ['not typed yet', terminalActionNotStarted(STOPPED_FIRST), [], ['from a teammate'], undefined],
    ['typed, and sent', ok, ['from a teammate'], [], deliveryLine('PANE_UNCONFIRMED')],
    ['typed, its Enter held back', withheld, ['from a teammate'], [], deliveryLine('ENTER_WITHHELD')],
  ] as const)('stopped by the person as Harness stops, %s: typed once', async (_how, result, before, then, reason) => {
    let paste!: ReturnType<typeof pasting>
    const t = posted((old) => { paste = pasting(old) })
    await pass(0)
    t.old.controller.cancel('a1')
    await pass(0)
    const answered = t.old.controller.answerWaiting()
    paste.end(result)
    await answered
    await pass(60_000)
    expect(t.old.typed).toEqual(before)
    expect(await t.restarted()).toEqual(then)
    if (reason) expect(t.delivery.reason).toBe(reason)
  })

  it.each([
    ['waiting', (old: Rig) => { old.paste.mockImplementation(async () => terminalActionNotStarted(LEFT_IN_BOX)) }],
    ['its paste typing nothing as the stop comes', (old: Rig) => {
      old.paste.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, ANSWER_WITHIN_MS / 2, terminalActionNotStarted(LEFT_IN_BOX))))
    }],
  ] as const)('%s: typed after the restart, once', async (_how, before) => {
    const t = posted(before)
    await pass(0)
    const answered = t.old.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.old.typed).toEqual([])
    expect(await t.restarted()).toEqual(['from a teammate'])
  })
})

// An older app gives its message no id, and it may come with no receipt either: a first task is told by what it is, never by that.
describe('a person\'s message with neither an id nor a receipt', () => {
  it.each(WAITS)('waiting %s: refused in the error event, once, and never typed', async (_how, engine, over, wait) => {
    const t = setup(engine, over())
    wait(t, () => { t.controller.submit('a1', 'waiting') })
    await pass(0)
    await t.controller.answerWaiting()
    expect(t.errors).toEqual([REFUSED])
    await after(t)
    expect(t.typed).toEqual([])
  })

  it('sent after the step began: refused', async () => {
    const t = setup()
    await t.controller.answerWaiting()
    t.controller.submit('a1', 'too late')
    await after(t)
    expect([t.errors, t.typed]).toEqual([[REFUSED], []])
  })

  it.each([
    ['typed, its turn not seen', async () => ok, NOT_CONFIRMED],
    ['being pasted, not over within ANSWER_WITHIN_MS', () => never<Paste>(), NOT_CONFIRMED],
    ['its Enter held back', () => new Promise<Paste>((resolve) => setTimeout(resolve, 100, withheld)), messageStillWaitsText('codex')],
    ['its paste typing nothing', () => new Promise<Paste>((resolve) => setTimeout(resolve, 100, terminalActionRejected('no'))), REFUSED],
  ] as const)('%s: told in the error event, once', async (_how, paste, words) => {
    const t = setup()
    t.paste.mockImplementationOnce(paste)
    t.controller.submit('a1', 'go on')
    await pass(0)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.errors).toEqual([words])
    await after(t)
  })

  // An Enter there would send the part of it the box holds alone: never asked for (#6162).
  it.each([
    ['part of it left in the box', 'pictures_terminal lease refused', picturesLeftText('codex', null)],
    ['a dialog after a picture went in', 'pictures_permission_open', picturesLeftText('codex', 'permission_open')],
    ['cut short with its words or pictures pasted', null, picturesLeftText('codex', null)],
  ] as const)('a message with pictures, %s as Harness stops: told part of it is left, never to press Enter', async (_how, reason, words) => {
    const t = setup('codex', reason ? {} : { inject: async (_id, _text, _holds, typing) => { typing?.at('pasted'); return never() } })
    if (reason) t.paste.mockImplementationOnce(() => new Promise<Paste>((resolve) => setTimeout(resolve, 100, terminalEnterWithheld(reason))))
    t.controller.submit('a1', '[Image #]go on', undefined, undefined, undefined, { files: ['/kept/a.png'], words: 'go on' })
    await pass(0)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.errors).toEqual([words])
  })

  it('a Stop came before the step: told that, once', async () => {
    const t = setup(), paste = pasting(t)
    t.controller.submit('a1', 'being pasted')
    await pass(0)
    t.controller.submit('a1', 'behind it')
    t.sendKey.mockImplementation(() => never())
    t.controller.cancel('a1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    paste.end(terminalActionNotStarted(STOPPED_FIRST))
    await answered
    expect(t.errors.filter((words) => words !== 'Stop did not reach this agent.')).toEqual([STOPPED, STOPPED])
  })

  it('no stop, a delivery answered already: a check after its paste that fails tells nobody again', async () => {
    let screen: () => Promise<string> = async () => ''
    const t = setup('cursor', { capture: () => screen() })
    t.controller.submit('a1', 'go on', 'dial:1')
    await pass(0)
    screen = () => Promise.reject(new Error('the pane is gone'))
    await pass(60_000)
    expect([t.ends().filter((event) => (event as { state: string }).state === 'unknown').length, t.errors]).toEqual([1, [NOT_CONFIRMED]])
  })

  it('no stop: a check after its paste that fails tells its sender, as with a receipt', async () => {
    const t = setup('cursor', { capture: () => Promise.reject(new Error('the pane is gone')) })
    t.controller.submit('a1', 'go on')
    await pass(60_000)
    expect(t.errors).toEqual([NOT_CONFIRMED])
  })
})

describe('an agent\'s first task, off its row to be typed', () => {
  /** The row, which said typed as the task was handed over: each task it was given back. */
  const row = (saved: () => Promise<boolean> = async () => true) => {
    const back: string[][] = []
    return { back, over: { untypeFirstTask: (id: string, text: string) => { back.push([id, text]); return saved() } } }
  }
  const task = '/loop the first task'

  it.each([
    ['queued', (t: Rig) => { t.controller.setTurnOpen('a1', true) }],
    ['behind another write', (t: Rig) => {
      t.paste.mockImplementation(async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED))
      t.controller.submit('a1', 'from a teammate', 'team:1')
    }],
    ['waiting for its pane', (t: Rig) => { t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY)) }],
    ['its paste typing nothing as the stop comes', (t: Rig) => {
      t.paste.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, ANSWER_WITHIN_MS / 2, terminalActionNotStarted(OPENCLAW_NOT_READY))))
    }],
  ] as const)('%s: given back to its row, saved before the step is over', async (_how, before) => {
    let saved = false
    const { back, over } = row(() => new Promise((resolve) => setTimeout(() => { saved = true; resolve(true) }, 100)))
    const t = setup('openclaw', over)
    before(t)
    t.controller.submitFirstTask('a1', task)
    await pass(0)
    const answered = t.controller.answerWaiting().then(() => saved)
    await pass(ANSWER_WITHIN_MS)
    expect(await answered).toBe(true)
    expect(back).toEqual([['a1', task]])
    expect([t.ends(), t.errors, t.leftCalls, logged()]).toEqual([[], [], [], []])
    await after(t)
    expect(t.typed).toEqual([])
  })

  it('waiting for its engine to be checked: given back', async () => {
    const { back, over } = row(), t = setup('openclaw', { ...over, validateRuntime: () => never() })
    t.controller.submitFirstTask('a1', task)
    await pass(0)
    await t.controller.answerWaiting()
    expect(back).toEqual([['a1', task]])
  })

  it.each([
    ['sent, its turn not seen', async () => ok, ['keep']],
    ['being pasted, then taken', () => new Promise<Paste>((resolve) => setTimeout(resolve, 100, ok)), ['keep']],
    ['being pasted, not over within ANSWER_WITHIN_MS', () => never<Paste>(), ['stop', 'keep']],
    ['being pasted, then its Enter held back', () => new Promise<Paste>((resolve) => setTimeout(resolve, 100, withheld)), ['stop']],
  ] as const)('%s: never given back, as some of it may have been typed', async (_how, paste, leftCalls) => {
    const { back, over } = row(), t = setup('openclaw', over)
    t.paste.mockImplementationOnce(paste)
    t.controller.submitFirstTask('a1', task)
    await pass(0)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(back).toEqual([])
    expect([t.ends(), t.errors, t.leftCalls.map((call) => call.split(' ')[0]), logged()]).toEqual([[], [], leftCalls, []])
  })

  it.each([false, true])('typed and given up, with a message waiting after it: the task is not given back (its engine starting: %s)', async (starting) => {
    let up = true
    const { back, over } = row(), t = setup('openclaw', { ...over, engineStarting: () => up ? null : never<boolean>() })
    t.paste.mockImplementationOnce(async () => withheld)
    t.controller.submitFirstTask('a1', task)
    await pass(0)
    t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY))
    up = !starting
    const receipts = t.send('and then')
    await pass(0)
    await t.controller.answerWaiting()
    expect([back, receipts]).toEqual([[], [['held', REFUSED]]])
  })

  it.each([
    ['as it waited for its pane', (t: Rig) => { t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY)) }, () => ({})],
    ['as its engine started', () => {}, () => ({ engineStarting: () => never<boolean>() })],
  ] as const)('stopped by the person %s: not given back', async (_how, before, waits) => {
    const { back, over } = row(), t = setup('openclaw', { ...over, ...waits() })
    before(t)
    t.controller.submitFirstTask('a1', task)
    await pass(0)
    await t.controller.cancelConfirmed('a1')
    await t.controller.answerWaiting()
    expect(back).toEqual([])
  })

  it('typed and given up, then a message with no receipt typed after it: the message is told of, the task is not', async () => {
    const { back, over } = row(), t = setup('openclaw', over)
    t.controller.submitFirstTask('a1', task)
    await pass(0)
    t.controller.onTurnStarted('a1', 'another turn')
    t.controller.onTurnEnded('a1')
    await pass(5_000)
    expect(t.controller.firstTaskWaiting('a1')).toBe(true)
    t.controller.submit('a1', 'and then')
    await pass(0)
    expect(t.typed).toHaveLength(2)
    await t.controller.answerWaiting()
    expect([back, t.errors]).toEqual([[], [NOT_CONFIRMED]])
  })

  // The task is awaited while the message ahead of it in the writes only waits: each is told, or not, for what it is.
  it('an earlier daemon typed it, and a message waits for its pane: the message is refused, and nobody is told of the task', async () => {
    const { back, over } = row(), t = setup('openclaw', over)
    t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY))
    const receipts = t.send('and then')
    await pass(0)
    expect(t.controller.adoptTypedFirstTask('a1', task)).toBe(true)
    await t.controller.answerWaiting()
    await after(t)
    expect([back, receipts, t.errors]).toEqual([[], [['held', REFUSED]], [REFUSED]])
  })

  it('no stop: a check of it that fails, a message waiting for its pane, does not give it up', async () => {
    const { over } = row(), t = setup('openclaw', { ...over, capture: () => Promise.reject(new Error('the pane is gone')) })
    t.paste.mockImplementation(async () => terminalActionNotStarted(OPENCLAW_NOT_READY))
    t.controller.submit('a1', 'and then')
    await pass(0)
    expect(t.controller.adoptTypedFirstTask('a1', task)).toBe(true)
    await pass(10_000)
    expect([t.controller.firstTaskWaiting('a1'), t.errors]).toEqual([true, []])
  })

  it('an earlier daemon typed it, and it is awaited as Harness stops: nobody is told', async () => {
    const { back, over } = row(), t = setup('openclaw', over)
    expect(t.controller.adoptTypedFirstTask('a1', task)).toBe(true)
    await t.controller.answerWaiting()
    await after(t)
    expect([back, t.errors]).toEqual([[], []])
  })

  it('expected, and not handed over yet: its row has it still', async () => {
    const { back, over } = row(), t = setup('openclaw', over)
    t.controller.expectFirstTask('a1')
    await t.controller.answerWaiting()
    expect(back).toEqual([])
  })

  it('expected after the stop began: its row is to keep it, and nothing waits for it', async () => {
    const t = setup('openclaw')
    expect(t.controller.expectFirstTask('a1')).toBe(true)
    await t.controller.answerWaiting()
    expect(t.controller.expectFirstTask('a1')).toBe(false)
    expect(t.controller.firstTaskWaiting('a1')).toBe(false)
  })

  it('expected already, or stopped by the person before it was typed, with no stop of the daemon: its row still lets it go', async () => {
    const t = setup('openclaw')
    expect([t.controller.expectFirstTask('a1'), t.controller.expectFirstTask('a1')]).toEqual([true, true])
    await t.controller.cancelConfirmed('a1')
    expect(t.controller.firstTaskWaiting('a1')).toBe(false)
    expect(t.controller.expectFirstTask('a1')).toBe(true)
  })

  it('handed over after the stop began: given back, and never typed', async () => {
    const { back, over } = row(), t = setup('openclaw', over)
    await t.controller.answerWaiting()
    t.controller.submitFirstTask('a1', task)
    await pass(1_000)
    expect([back, t.typed, t.errors]).toEqual([[['a1', task]], [], []])
  })

  it('a row that never answers holds the step no longer than ANSWER_WITHIN_MS', async () => {
    const { over } = row(() => never()), t = setup('openclaw', over)
    t.controller.setTurnOpen('a1', true)
    t.controller.submitFirstTask('a1', task)
    let done = false
    void t.controller.answerWaiting().then(() => { done = true })
    await pass(ANSWER_WITHIN_MS)
    expect(done).toBe(true)
  })
})

describe('what is in the box when Harness stops', () => {
  it.each(['claude', 'codex'] as const)('%s, typed, its Enter held back: in the prompt, at once, and no Enter follows', async (engine) => {
    const t = setup(engine)
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    t.look.mockImplementationOnce(async () => ({ end: 'waits', reason: LEFT_IN_BOX }))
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

  it('sent into a running turn, and said so: nothing more, and not kept', async () => {
    const t = setup(), app = appMessage()
    t.controller.setTurnOpen('a1', true)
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

// Its Enter was held back, and Harness looks at the box to press it: a look on its way may have pressed it already.
describe('typed, its Enter held back, and the box being looked at when Harness stops', () => {
  const sent: LeftEnd = { end: 'sent', result: ok }
  const looking = async (send: (t: Rig) => void) => {
    const t = setup()
    let end!: (answer: LeftEnd) => void, enters!: () => boolean
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    t.look.mockImplementationOnce((_id, asked) => new Promise((resolve) => { end = resolve; enters = asked! }))
    send(t)
    await pass(1_000)
    expect(t.look).toHaveBeenCalledTimes(1)
    t.errors.length = t.deliveries.length = 0
    return { t, end: (answer: LeftEnd) => { end(answer) }, enters: () => enters() }
  }

  it.each([
    ['sent', sent, 'ambiguous', NOT_CONFIRMED],
    ['gone', { end: 'gone' }, 'ambiguous', NOT_CONFIRMED],
    ['still there', { end: 'waits', reason: LEFT_IN_BOX }, 'withheld', messageStillWaitsText('codex')],
    ['unreadable', { end: 'unreadable' }, 'withheld', messageStillWaitsText('codex')],
    ['never, its Enter not begun', null, 'withheld', messageStillWaitsText('codex')],
  ] as const)('the look ends %s: its sender is told that, once', async (_how, answer, outcome, words) => {
    let receipts!: unknown[][]
    const { t, end } = await looking((rig) => { receipts = rig.send('go on') })
    const answered = t.controller.answerWaiting()
    await pass(300)
    expect(t.errors).toEqual([])
    if (answer) end(answer)
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect([receipts, t.errors]).toEqual([[[outcome, words]], [words]])
    end(sent)
    await after(t)
    expect(receipts).toHaveLength(1)
  })

  it('the look never ends, its Enter not begun: it is never pressed after', async () => {
    let receipts!: unknown[][]
    const { t, enters } = await looking((rig) => { receipts = rig.send('go on') })
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect([enters(), receipts]).toEqual([false, [['withheld', messageStillWaitsText('codex')]]])
  })

  it('the look never ends, its Enter begun: in doubt, once', async () => {
    let receipts!: unknown[][]
    const { t, enters } = await looking((rig) => { receipts = rig.send('go on') })
    expect(enters()).toBe(true)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect([receipts, t.errors]).toEqual([[['ambiguous', NOT_CONFIRMED]], [NOT_CONFIRMED]])
  })

  it.each([
    ['the dial\'s words', 'dial:1', 'unknown'],
    ['a teammate\'s', 'team:1', 'queued'],
  ])('%s, the look never ends, its Enter not begun: told its Enter was held back', async (_whose, id, state) => {
    const { t } = await looking((rig) => { rig.controller.submit('a1', 'go on', id) })
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.deliveries.at(-1)).toEqual({ deliveryId: id, state, reason: 'enter_withheld' })
  })

  it.each([[false, 'withheld', messageStillWaitsText('codex')], [true, 'ambiguous', NOT_CONFIRMED]] as const)('the look fails, its Enter begun %s: %s, once', async (begun, outcome, words) => {
    const t = setup()
    let fail!: (error: Error) => void
    t.left.add('a1')
    t.paste.mockImplementationOnce(async () => withheld)
    t.look.mockImplementationOnce((_id, enters) => new Promise((_resolve, reject) => { if (begun) enters!(); fail = reject }))
    const receipts = t.send('go on')
    await pass(1_000)
    t.errors.length = 0
    const answered = t.controller.answerWaiting()
    fail(new Error('the pane is gone'))
    await answered
    await after(t)
    expect([receipts, t.errors]).toEqual([[[outcome, words]], [words]])
  })

  it('the dial\'s words, the look ends sent: unknown, once', async () => {
    const { t, end } = await looking((rig) => { rig.controller.submit('a1', 'go on', 'dial:1') })
    const answered = t.controller.answerWaiting()
    end(sent)
    await answered
    await after(t)
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', state: 'delivered' }, { deliveryId: 'dial:1', state: 'unknown', reason: 'dispatch_ambiguous' }])
  })

  it('a teammate\'s, the look ends sent: its mailbox hears it was delivered', async () => {
    const { t, end } = await looking((rig) => { rig.controller.submit('a1', 'go on', 'team:1') })
    const answered = t.controller.answerWaiting()
    end(sent)
    await answered
    await after(t)
    expect([t.ends(), t.errors]).toEqual([[{ deliveryId: 'team:1', state: 'delivered' }], []])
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
    ['taken', false, ok, [{ state: 'delivered' }, { state: 'unknown', reason: 'dispatch_ambiguous' }], [NOT_CONFIRMED]],
    ['taken into a running turn', true, ok, [{ state: 'delivered' }, { state: 'unknown', reason: TYPED_MID_TURN }], []],
    ['withheld', false, withheld, [{ state: 'unknown', reason: 'enter_withheld' }], [messageStillWaitsText('codex')]],
    ['not started', false, terminalActionNotStarted(TERMINAL_LEASE_REFUSED), [{ state: 'rejected', reason: 'restarting' }], [REFUSED]],
  ] as const)('the dial\'s words: %s', async (_how, turnOpen, result, end, told) => {
    const t = setup(), paste = pasting(t)
    t.controller.setTurnOpen('a1', turnOpen)
    t.controller.submit('a1', 'go on', 'dial:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    t.left.add('a1')
    paste.end(result)
    await answered
    expect(t.ends()).toEqual(end.map((event) => ({ deliveryId: 'dial:1', ...event })))
    // Said to be on its way as it was taken, and never again: its answer is its last word.
    expect(t.deliveries.filter((event) => (event as { state: string }).state === 'queued')).toHaveLength(1)
    expect(t.errors).toEqual(told)
    await after(t)
  })

  it('the dial\'s words, not over within ANSWER_WITHIN_MS: unknown, said once', async () => {
    const t = setup()
    t.paste.mockImplementationOnce(() => never())
    t.controller.submit('a1', 'go on', 'dial:1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.ends()).toEqual([{ deliveryId: 'dial:1', state: 'unknown', reason: 'dispatch_ambiguous' }])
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
    expect(t.leftCalls).toEqual(['stop a1', 'keep a1 go on'])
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
    // Stopped first: one still in its checks is typed no more, and no Enter goes in (core/leftInBox.ts `going`).
    expect(t.leftCalls).toEqual(['stop a1', 'keep a1 go on'])
    // It ends after all, and is typed: nothing more is said.
    const { errors, leftCalls } = structuredClone({ errors: t.errors, leftCalls: t.leftCalls })
    paste.end(ok)
    await pass(60_000)
    expect([receipts.length, t.errors, t.leftCalls, t.keys]).toEqual([1, errors, leftCalls, []])
  })

  /** A paste that waits for its pane, its first byte not in yet: `goes` lets it go, if it still may. */
  const notBegun = (over: Partial<SessionInputDeps> = {}) => {
    const pasted: string[] = []
    let goes!: () => void
    const waits = (text: string, typing?: Typing) => new Promise<Paste>((resolve) => {
      goes = () => { if (typing!.goes()) pasted.push(text); resolve(terminalActionNotStarted('terminal control revoked')) }
    })
    const t = setup('codex', { inject: (_id, text, _delivery, typing) => waits(text, typing), injectTeam: (_id, text, _delivery, typing) => waits(text, typing), ...over })
    return { t, pasted, goes: () => goes() }
  }
  const late = async (t: Rig) => {
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
  }

  it('a person\'s, not begun within ANSWER_WITHIN_MS: refused, and never pasted', async () => {
    const { t, pasted, goes } = notBegun(), receipts = t.send('go on')
    await pass(0)
    await late(t)
    goes()
    await pass(60_000)
    expect([receipts, t.errors, pasted, t.leftCalls]).toEqual([[['held', REFUSED]], [REFUSED], [], []])
  })

  // Asked early, before its pane is checked: that alone types nothing.
  it('asked whether it may go, and not begun: refused, not in doubt', async () => {
    const t = setup('codex', { inject: (_id, _text, _delivery, typing) => { typing!.goes(); return never() } }), receipts = t.send('go on')
    await pass(0)
    await late(t)
    expect(receipts).toEqual([['held', REFUSED]])
  })

  it('typed, its Enter not pressed within ANSWER_WITHIN_MS: told it waits in the box, and never pressed', async () => {
    let goes!: () => boolean
    const t = setup('codex', { inject: (_id, _text, _delivery, typing) => { typing!.at('pasting'); typing!.at('pasted'); goes = typing!.goes; return never() } }), receipts = t.send('go on')
    await pass(0)
    await late(t)
    expect([goes(), receipts]).toEqual([false, [['withheld', messageStillWaitsText('codex')]]])
  })

  // Its words are in the box whoever sent them, and whatever they are told: unmarked, the next daemon types behind them.
  it.each([
    ['a person\'s', undefined, false], ['a person\'s, after their Stop', undefined, true],
    ['a teammate\'s', 'team:1', false], ['a teammate\'s, after a Stop', 'team:1', true],
    ['the dial\'s, after a Stop', 'dial:1', true],
  ])('%s, typed and its Enter not pressed within ANSWER_WITHIN_MS: kept as left in the box', async (_whose, id, stop) => {
    const t = setup('codex', { inject: (_id, _text, _delivery, typing) => { typing!.at('pasting'); typing!.at('pasted'); return never() } }), receipts: unknown[][] = []
    t.controller.submit('a1', 'go on', id, (...said: unknown[]) => { receipts.push(said) })
    await pass(0)
    if (stop) void t.controller.cancel('a1')
    await pass(100)
    await late(t)
    expect(t.leftCalls).toContain('keep a1 go on · not entered')
    if (!id) expect(receipts.map(([outcome]) => outcome)).toEqual([stop ? 'cancelled' : 'withheld'])
  })

  it('a teammate\'s, not begun within ANSWER_WITHIN_MS: told nothing, so its mailbox hands it to the next daemon', async () => {
    const { t, pasted, goes } = notBegun()
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    await late(t)
    goes()
    await pass(60_000)
    expect([t.ends(), t.errors, pasted]).toEqual([[], [], []])
  })

  it('a first task, not begun within ANSWER_WITHIN_MS: back on its row, and never pasted', async () => {
    const untypeFirstTask = vi.fn(async () => true), { t, pasted, goes } = notBegun({ untypeFirstTask })
    t.controller.expectFirstTask('a1')
    t.controller.submitFirstTask('a1', 'the task')
    await pass(0)
    await late(t)
    goes()
    await pass(60_000)
    expect(untypeFirstTask).toHaveBeenCalledExactlyOnceWith('a1', 'the task')
    expect([pasted, t.errors]).toEqual([[], []])
  })

  // Its sender's app showed it as being sent for good: closed, its agent had no state left for the stop to answer from.
  it.each([
    ['taken', ok, ['ambiguous', NOT_CONFIRMED]],
    ['not typed', terminalActionNotStarted(TERMINAL_LEASE_REFUSED), ['held', REFUSED]],
    ['not over in time', null, ['ambiguous', NOT_CONFIRMED]],
  ] as const)('for an agent closed meanwhile: answered once, as it ended: %s', async (_how, result, answer) => {
    const t = setup(), paste = pasting(t), receipts = t.send('go on')
    await pass(0)
    t.controller.forget('a1')
    const answered = t.controller.answerWaiting()
    if (result) paste.end(result)
    await pass(ANSWER_WITHIN_MS)
    await answered
    paste.end(ok)
    await pass(60_000)
    expect([receipts, t.errors]).toEqual([[answer], answer.slice(1)])
  })

  // The registry changes a row's process in place (`updateProcessIdentity`), so the row alone can't say which it was typed into.
  it('kept by the process it was typed into: the one there as its paste began, not as it was sent or as the stop answers', async () => {
    const process = (pid: number) => ({ pid, executable: 'codex', startMarker: `${pid}` }), keep = vi.fn()
    const row = { agentId: 'a1', sessionId: 'a1', engine: 'codex', runtimes: [], processIdentity: process(1) } as unknown as RegisteredSession
    let begins!: () => void
    const t = setup('codex', { getSession: () => row, inject: (_id, _text, _delivery, typing) => { begins = () => typing!.at('pasting', row.processIdentity); return never() } })
    Object.assign((t.controller as unknown as { deps: SessionInputDeps }).deps.left!, { keep })
    t.send('go on')
    await pass(0)
    row.processIdentity = process(2)
    begins()
    row.processIdentity = process(3)
    await late(t)
    expect(keep).toHaveBeenCalledExactlyOnceWith('a1', 'go on', process(2))
  })

  it('sent again, its Enter alone going in: the process there as that Enter began, noted afresh by each try', async () => {
    const process = (pid: number) => ({ pid, executable: 'codex', startMarker: `${pid}` }), keep = vi.fn()
    const row = { agentId: 'a1', sessionId: 'a1', engine: 'codex', runtimes: [], processIdentity: process(1) } as unknown as RegisteredSession
    let tries = 0
    const t = setup('codex', { getSession: () => row, inject: async (_id, _text, _delivery, typing) => {
      typing!.at('entering', row.processIdentity)
      return ++tries === 1 ? terminalActionNotStarted(TERMINAL_LEASE_REFUSED) : never()
    } })
    Object.assign((t.controller as unknown as { deps: SessionInputDeps }).deps.left!, { keep })
    t.send('go on')
    await pass(0)
    row.processIdentity = process(2)
    await pass(1_000)
    expect(tries).toBe(2)
    row.processIdentity = process(3)
    await late(t)
    expect(keep).toHaveBeenCalledExactlyOnceWith('a1', 'go on', process(2))
  })

  it('held back, then its Enter going in at a look: still the process of its paste', async () => {
    const process = (pid: number) => ({ pid, executable: 'codex', startMarker: `${pid}` }), keep = vi.fn()
    const row = { agentId: 'a1', sessionId: 'a1', engine: 'codex', runtimes: [], processIdentity: process(1) } as unknown as RegisteredSession
    const t = setup('codex', { getSession: () => row, inject: async (_id, _text, _delivery, typing) => { typing!.at('pasting', process(1)); typing!.at('pasted', process(1)); return withheld } })
    Object.assign((t.controller as unknown as { deps: SessionInputDeps }).deps.left!, { keep })
    t.left.add('a1')
    t.look.mockImplementationOnce((_id, enters) => { row.processIdentity = process(2); enters!(); return never() })
    t.send('go on')
    await pass(1_000)
    expect(t.look).toHaveBeenCalledOnce()
    await late(t)
    expect(keep).toHaveBeenCalledExactlyOnceWith('a1', 'go on', process(1))
  })

  // The agent lives on, and its row says that the task was typed: dropped here, it would never be.
  it('a first task forgotten by a rebound while it waits for its paste is typed all the same', async () => {
    const typed: string[] = []
    let goes!: () => void
    const t = setup('openclaw', { inject: (_id, text, _delivery, typing) => new Promise((done) => {
      goes = () => { if (typing!.goes()) typed.push(text); done(typed.length ? ok : terminalActionNotStarted('terminal control revoked')) }
    }) })
    t.controller.submitFirstTask('a1', 'the task')
    await pass(0)
    t.controller.rebound('a1')
    goes()
    await pass(30_000)
    expect(typed).toEqual(['the task'])
  })

  it('for an agent closed meanwhile, over before the stop: answered then, and not again', async () => {
    const t = setup(), paste = pasting(t), receipts = t.send('go on')
    await pass(0)
    t.controller.forget('a1')
    paste.end(ok)
    await pass(0)
    await t.controller.answerWaiting()
    expect([receipts, t.errors]).toEqual([[['ambiguous', 'This harness is no longer available.']], []])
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

/** What a Stop found not typed is over with it, whatever comes next: its sender hears of the Stop, not of the restart (#6050). */
describe('a Stop of the person\'s before Harness stops', () => {
  const refusing = (t: Rig) => { t.paste.mockImplementation(async () => terminalActionNotStarted(TERMINAL_LEASE_REFUSED)) }
  /** Where the Stop finds the message, typed nowhere. */
  const places: Array<[string, () => Partial<SessionInputDeps>, (t: Rig) => void]> = [
    ['behind another write', none, (t) => { t.paste.mockImplementation(() => never()); t.controller.submit('a1', 'the write ahead of it', 'team:9') }],
    ['for the pane\'s lease', none, refusing],
    ['for its engine to be checked', () => ({ validateRuntime: () => new Promise((valid) => setTimeout(valid, 5_000, true)) }), () => {}],
    ['for its engine\'s reader', () => ({ engineStarting: () => never<boolean>() }), () => {}],
  ]

  it.each(places)('a message waiting %s: told once, that it was stopped', async (_how, over, before) => {
    const t = setup('claude', over()), app = appMessage()
    before(t)
    t.controller.submit('a1', 'waiting', undefined, app.receipt)
    await pass(0)
    t.controller.cancel('a1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(app).toMatchObject({ told: [['refused', STOPPED]], counted: ['cancelled'] })
    expect(t.errors.filter((words) => words !== 'Stop did not reach this agent.')).toEqual([STOPPED])
    t.errors.length = 0
    await pass(10 * 60_000)
    expect([app.told.length, t.typed, t.errors.filter((words) => words !== 'Stop did not reach this agent.')]).toEqual([1, [], []])
  })

  it.each(places)('the dial\'s words waiting %s: one end, and never typed', async (_how, over, before) => {
    const t = setup('claude', over())
    before(t)
    t.controller.submit('a1', 'waiting', 'dial:1')
    await pass(0)
    t.controller.cancel('a1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    await pass(ANSWER_WITHIN_MS)
    await answered
    await pass(10 * 60_000)
    expect(t.ends().filter((event) => (event as { deliveryId: string }).deliveryId === 'dial:1')).toHaveLength(1)
    expect(t.typed).toEqual([])
  })

  it.each([
    ['its paste refused for the Stop', terminalActionNotStarted(STOPPED_FIRST), ['refused', STOPPED], [STOPPED]],
    ['typed and sent', ok, ['cancelled'], []],
    ['typed, its Enter held back', withheld, ['cancelled'], []],
  ] as const)('a message being pasted, then %s: told once, as with no restart', async (_how, result, told, errors) => {
    const t = setup('claude'), paste = pasting(t), app = appMessage()
    t.controller.submit('a1', 'go on', undefined, app.receipt)
    await pass(0)
    t.controller.cancel('a1')
    await pass(0)
    const answered = t.controller.answerWaiting()
    paste.end(result)
    await answered
    await pass(60_000)
    expect(app).toMatchObject({ told: [told], counted: ['cancelled'] })
    expect(t.errors).toEqual(errors)
  })

  // Its words are in the engine's queue, which the key puts back in the box: that comes after the daemon that knew of them.
  it('its key on its way: a teammate\'s words it may put back are kept as left in the box, the one typed last too', async () => {
    const t = setup('claude')
    t.controller.setTurnOpen('a1', true)
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    const paste = pasting(t)
    t.controller.submit('a1', 'and another', 'team:2')
    await pass(0)
    t.sendKey.mockImplementation(() => never())
    t.controller.cancel('a1')
    await pass(0)
    t.leftCalls.length = 0
    const answered = t.controller.answerWaiting()
    paste.end(ok)
    await answered
    expect(t.leftCalls).toEqual(['back a1 from a teammate', 'keep a1 and another'])
  })

  it.each([
    ['reading its screen for a turn to stop', 'codex', (up: () => boolean) => ({
      capture: async () => 'a screen', readScreen: (async () => ({ busy: up(), waiting: false, messageHold: null, pane: { draft: false } })) as never }), 100],
    ['its engine being checked', 'claude', () => ({ validateRuntime: () => new Promise<boolean>((valid) => setTimeout(valid, 5_000, true)) }), 0],
  ] as const)('%s as Harness stops: no key goes in after the answer, and the person is told once', async (_how, engine, over, before) => {
    let busy = false
    const t = setup(engine, over(() => busy))
    t.controller.setTurnOpen('a1', true)
    t.controller.cancel('a1')
    await pass(before)
    await t.controller.answerWaiting()
    busy = true
    await pass(60_000)
    expect([t.keys, t.errors]).toEqual([[], ['Stop did not reach this agent.']])
  })

  /** A pane whose keys wait 2 s for another writer, each asked right before it goes in, as core/terminals/control.ts asks. */
  const slowKeys = (keys: string[]): Pick<SessionInputDeps, 'sendKey'> => ({
    sendKey: (_id, key, allowed) => new Promise((resolve) => setTimeout(() => {
      if (allowed?.() === false) { resolve(terminalActionNotStarted('terminal control revoked')); return }
      keys.push(key)
      resolve(ok)
    }, 2_000)),
  })

  it.each([
    ['claude', {}],
    ['commandcode', {}],
    ['codex', { capture: async (): Promise<string> => 'a screen', readScreen: (async () => ({ busy: true, waiting: false, messageHold: null, pane: { draft: false } })) as never }],
    ['codex, a list over its box', { capture: async (): Promise<string> => 'a screen', readScreen: (async () => ({ busy: true, waiting: false, messageHold: 'popup_open', pane: { draft: false } })) as never }],
  ] as const)('its key waiting for the pane as Harness stops goes in no more, and the person is told once: %s', async (engine, over) => {
    const keys: string[] = [], t = setup(engine.split(',')[0] as Engine, { ...over, ...slowKeys(keys) })
    t.controller.setTurnOpen('a1', true)
    t.controller.cancel('a1')
    await pass(100)
    await t.controller.answerWaiting()
    await pass(60_000)
    expect([keys, t.errors]).toEqual([[], ['Stop did not reach this agent.']])
  })

  it('the echo of the last prompt, its clear waiting for the pane as Harness stops, is left there', async () => {
    const keys: string[] = [], capture = vi.fn(async () => '\n  \u2192 go on\n')
    const t = setup('cursor', { ...slowKeys(keys), capture })
    t.controller.onTurnStarted('a1', 'go on')
    t.controller.onTurnEnded('a1')
    await pass(1_000)
    expect(capture).toHaveBeenCalled()
    await t.controller.answerWaiting()
    await pass(60_000)
    expect(keys).toEqual([])
  })

  /** Codex's screen, which the test changes, each reading taking [slow] ms from when the test says so. */
  const codexScreen = (over: Partial<SessionInputDeps>) => {
    const now = { busy: false, waiting: false, draft: false, background: 0, slow: 0, reads: 0 }
    const screen = () => ({ busy: now.busy, waiting: now.waiting, messageHold: null, pane: { draft: now.draft }, ...(now.background ? { background: now.background } : {}), ...(now.busy ? { commandRunning: true } : {}) })
    const t = setup('codex', { readScreen: (async () => screen()) as never,
      capture: () => ++now.reads && now.slow ? new Promise((read) => setTimeout(read, now.slow, 'a screen')) : Promise.resolve('a screen'), ...over })
    return { ...t, now }
  }

  it('a Stop pressed twice as Harness stops is told once', async () => {
    const t = codexScreen({})
    t.controller.setTurnOpen('a1', true)
    t.controller.cancel('a1')
    t.controller.cancel('a1')
    await pass(100)
    await t.controller.answerWaiting()
    t.now.busy = true
    await pass(60_000)
    expect([t.keys, t.errors]).toEqual([[], ['Stop did not reach this agent.']])
  })

  // #6069 part 2: the engine's own command ends what its key left running, and is typed as a message is.
  it('its key in, the command it left running looked at as Harness stops: nothing is typed, and the person is told how to end it', async () => {
    const injectCommand = vi.fn(async () => ok), t = codexScreen({ injectCommand })
    t.now.busy = true
    t.now.background = 1
    t.sendKey.mockImplementation(async () => { t.now.busy = false; t.now.slow = 200; return true })
    t.controller.cancel('a1')
    await pass(300)
    expect(t.keys).toEqual(['Escape'])
    await t.controller.answerWaiting()
    await pass(60_000)
    expect(injectCommand).not.toHaveBeenCalled()
    expect(t.errors).toEqual([expect.stringContaining('its command still runs')])
  })

  // #6069: Ctrl-C puts the person's waiting message back in Codex's box, which is watched for it past the Stop's own end.
  describe('Codex\'s Ctrl-C puts the person\'s message back in its box as Harness stops', () => {
    const waits = messageStillWaitsText('codex')
    /** One typed into a turn that runs, then the Stop, [keyMs] on its way: a read takes [slow] ms from its key on. */
    const stopped = async ({ slow = 0, keyMs = 0, draft = false }) => {
      const t = codexScreen({}), app = appMessage()
      Object.assign(t.now, { busy: true, waiting: true })
      t.sendKey.mockImplementation(async () => {
        if (keyMs) await new Promise((done) => setTimeout(done, keyMs))
        Object.assign(t.now, { busy: false, waiting: false, draft, slow })
        return true
      })
      t.controller.submit('a1', 'go on', undefined, app.receipt)
      await pass(0)
      t.controller.cancel('a1')
      return { t, app }
    }
    /** What the person was told, and the reads after the answer. */
    const stops = async (t: ReturnType<typeof codexScreen>) => {
      await t.controller.answerWaiting()
      const { reads } = t.now
      t.now.draft = true
      await pass(60_000)
      expect(t.keys).toEqual(['C-c'])
      return { errors: t.errors, reads: t.now.reads - reads }
    }

    it('its key on its way: in doubt, and told no more once the words show', async () => {
      const { t, app } = await stopped({ keyMs: 100, draft: true })
      await pass(50)
      expect((await stops(t)).errors).toEqual([NOT_CONFIRMED])
      expect(app.told.at(-1)).toEqual(['unknown', NOT_CONFIRMED])
    })

    it('its key on its way, the message said to be sent into the open turn: told no more, and kept as left in the box', async () => {
      const t = codexScreen({}), app = appMessage()
      t.controller.setTurnOpen('a1', true)
      Object.assign(t.now, { busy: true, waiting: true })
      t.sendKey.mockImplementation(async () => { await new Promise((done) => setTimeout(done, 100)); Object.assign(t.now, { busy: false, waiting: false }); return true })
      t.controller.submit('a1', 'go on', undefined, app.receipt)
      await pass(0)
      expect(app.told.at(-1)).toEqual(['sent'])
      t.controller.cancel('a1')
      await pass(50)
      await t.controller.answerWaiting()
      await pass(60_000)
      expect([app.told.length, t.errors]).toEqual([1, []])
      expect(t.leftCalls.filter((call) => call.startsWith('keep'))).toEqual(['keep a1 go on'])
    })

    it('its key in, the first read after it under way: in doubt, and told no more once that read shows the words', async () => {
      const { t, app } = await stopped({ slow: 200, draft: true })
      await pass(100)
      expect(await stops(t)).toEqual({ errors: [NOT_CONFIRMED], reads: 0 })
      expect(app.told.at(-1)).toEqual(['unknown', NOT_CONFIRMED])
    })

    it('the first read shows the words before it stops: told so once', async () => {
      const { t, app } = await stopped({ draft: true })
      await pass(0)
      expect(await stops(t)).toEqual({ errors: [waits], reads: 0 })
      expect(app.told.at(-1)).toEqual(['cancelled'])
    })

    it.each([['between two reads', 0, 50], ['while it reads', 200, 350]])('watched for them %s: nothing is read or said after', async (_when, slow, at) => {
      const { t, app } = await stopped({ slow })
      await pass(at)
      expect(app.told.at(-1)).toEqual(['cancelled'])
      expect(await stops(t)).toEqual({ errors: [], reads: 0 })
    })
  })

  it('a teammate\'s being typed, the Stop\'s key landing once Harness has answered: its mailbox hears of it once', async () => {
    const t = codexScreen({}), paste = pasting(t)
    let lands!: () => void
    t.now.busy = true
    t.sendKey.mockImplementation(() => new Promise((done) => { lands = () => done(true) }))
    t.controller.submit('a1', 'from a teammate', 'team:1')
    await pass(0)
    t.controller.cancel('a1')
    await pass(100)
    const answered = t.controller.answerWaiting()
    paste.end(ok)
    await answered
    const told = structuredClone(t.ends())
    t.now.busy = false
    lands()
    await pass(60_000)
    expect(told).toHaveLength(1)
    expect(t.ends()).toEqual(told)
  })

  it('a command of the engine\'s own that waits for the pane as Harness stops may not be typed after', async () => {
    let allowed: (() => boolean) | undefined
    const t = setup('openclaw', { injectCommand: (_id, _line, may) => { allowed = may; return never() } })
    void t.controller.typeCommand('a1', '/session main')
    expect(allowed?.()).toBe(true)
    await t.controller.answerWaiting()
    expect(allowed?.()).toBe(false)
  })

  it('a turn that shows late after its Stop, its screen being read as Harness stops, is not stopped again', async () => {
    const restop = vi.fn(), t = codexScreen({ restop })
    t.send('go on')
    await pass(0)
    t.controller.cancel('a1')
    await pass(5_000)
    expect(t.keys).toEqual([])
    Object.assign(t.now, { busy: true, slow: 200 })
    t.controller.onTurnStarted('a1', 'go on')
    await t.controller.answerWaiting()
    await pass(60_000)
    expect([restop.mock.calls, t.errors]).toEqual([[], []])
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

  it('nobody else takes the pane once it began, a paste under way or not', async () => {
    const injectCommand = vi.fn(async () => ok), t = setup('openclaw', { injectCommand })
    t.paste.mockImplementationOnce(() => never())
    t.send('being pasted')
    await pass(0)
    const answered = t.controller.answerWaiting()
    expect([t.controller.acquireControl('a1'), t.controller.acquireControl('a2', { forAnswer: true })]).toEqual([null, null])
    expect(await t.controller.typeCommand('a1', '/session main')).toBe('refused')
    expect(injectCommand).not.toHaveBeenCalled()
    await pass(ANSWER_WITHIN_MS)
    await answered
    expect(t.controller.acquireControl('a1', { forAnswer: true })).toBeNull()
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

// #6217: whose marked puts are in a box is kept in memory only. After a restart nothing knows what is there, and a message
// from an app that marks its puts goes, as before the first design: holding it on a box nobody can weigh would hold it on
// the app's own picture.
describe('the app\'s marked puts over a restart (#6217)', () => {
  it('after a restart of Harness, a marked message over a box nothing knows of goes, logged unknown', async () => {
    let box = '[Image #1] '
    const holds: unknown[] = []
    // The core's write (core/input.ts `personHold`): a draft is weighed by the record.
    const t: Rig = setup('claude', { inject: async (_agentId, text, hold, typing, puts) => {
      holds.push(hold)
      if (hold === 'person' && box && !await puts?.verdict(async () => false)) return terminalActionNotStarted(BOX_NOT_EMPTY)
      typing?.at('pasting')
      t.typed.push(box + text)
      box = ''
      return ok
    } })
    const receipts: unknown[][] = []
    t.controller.submit('a1', 'describe this', undefined, (...heard: unknown[]) => { receipts.push(heard) }, { client: 'identity-phone' })
    await pass(0)
    expect(t.typed).toEqual(['[Image #1] describe this'])
    expect(holds).toEqual(['person'])
    expect(said.filter((line) => line.includes('hold · ')).map((line) => line.slice(line.indexOf('hold · ')))).toEqual(['hold · unknown'])
    expect(receipts).toEqual([])
    t.controller.forget('a1')
  })
})
