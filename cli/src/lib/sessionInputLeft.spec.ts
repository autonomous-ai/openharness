import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { appMessage } from '../testing/appMessage.js'
import type { RegisteredSession } from './registry.js'
import { LEFT_IN_BOX, LEFT_UNREADABLE, LEFT_UNSURE, PANE_WAIT_MAX_MS, SessionInputController, type LeftEnd, type SessionInputDeps } from './sessionInput.js'
import { terminalActionNotStarted, terminalEnterWithheld, type TerminalActionResult } from './terminalTypes.js'

const ok = { state: 'succeeded', dispatch: 'executed', value: undefined } as unknown as TerminalActionResult
const waiting: LeftEnd = { end: 'waits', reason: LEFT_IN_BOX }
const waits = 'Codex\'s screen could not be read, so your message waits in its prompt. It is sent once the screen can be read.'
const still = 'Your message still waits in Codex\'s prompt. Press Enter in its terminal to send it, or clear it there.'
const stillOpen = 'Your message still waits in Codex\'s prompt. Finish what\'s on its screen in its terminal, then press Enter there to send it, or clear it.'

/** The first message typed has its Enter held back; `look` says what becomes of it. */
function setup(over: Partial<SessionInputDeps> = {}) {
  let kept = false, stopped = false, refused = false
  const t = {
    refuse: () => { refused = true },
    look: vi.fn<() => Promise<LeftEnd>>(async () => waiting),
    inject: vi.fn<SessionInputDeps['inject']>(async () => ok),
    onError: vi.fn(), onDelivery: vi.fn(), onSubmitted: vi.fn(), keep: vi.fn(), stop: vi.fn(), forget: vi.fn(),
    sendKey: vi.fn(async () => true),
  }
  t.inject.mockImplementationOnce(async () => { kept = true; return terminalEnterWithheld('screen_unreadable') })
  const row = { agentId: 's1', sessionId: 's1', engine: 'codex', runtimes: [] } as unknown as RegisteredSession
  const controller = new SessionInputController({
    readScreen: readInlineScreen, submission: inlineSubmission, getSession: () => row, validateRuntime: async () => true, beforeTeamWrite: async () => null,
    moveGate: { holding: () => false, touch: () => {}, refused: () => refused } as unknown as SessionInputDeps['moveGate'],
    inject: t.inject, sendKey: t.sendKey, onError: t.onError, onDelivery: t.onDelivery, onSubmitted: t.onSubmitted,
    left: { look: async () => { const end = await t.look(); if (end.end !== 'waits') kept = false; return end }, touch: () => {}, taken: () => {}, has: () => kept, turnStarted: async () => {}, entered: () => true, keep: t.keep, stop: (id) => { stopped = true; t.stop(id) }, back: () => {}, holds: async () => null, going: () => { const before = stopped; return () => stopped === before }, stopped: () => stopped, forget: t.forget },
    ...over,
  })
  return { ...t, controller, typed: () => t.inject.mock.calls.map((call) => call[1]), told: () => t.onError.mock.calls.map((call) => call[1]) }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
// Codex's turn going on, as its Stop reads before its Esc, and once the key has ended it, as its Stop reads after (#6069).
const codexScreen = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'engines', 'codex',
  '__fixtures__', `stop-${name}-0.180.0-80x24.txt`), 'utf8')
const codexStops = (onKey: (key: string) => void = () => {}) => {
  let ended = false
  return {
    capture: async () => codexScreen(ended ? 'idle' : 'working-command'),
    sendKey: async (_id: string, key: string) => { onKey(key); ended = true; return true },
  }
}

describe('a message typed whose Enter waits (#5716)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('keeps its place: what is sent after it is typed once it is sent', async () => {
    const t = setup(), first = vi.fn()
    t.controller.submit('s1', 'first', undefined, first)
    t.controller.submit('s1', 'second')
    await pass(5_000)
    expect(t.typed()).toEqual(['first'])
    expect(t.look).toHaveBeenCalledTimes(5)
    expect(t.told()).toEqual([waits])
    expect(t.onSubmitted).not.toHaveBeenCalled()
    t.look.mockResolvedValueOnce({ end: 'sent', result: ok })
    await pass(1_000)
    expect(t.onSubmitted.mock.calls.map((call) => call[1])).toEqual(['first', 'second'])
    expect(t.typed()).toEqual(['first', 'second'])
    t.controller.onTurnStarted('s1', 'second')
    expect(first).toHaveBeenCalledWith('taken')
    t.controller.forget('s1')
  })

  it.each([true, false])('a turn of the same words is its own only when it begins as its Enter goes in (%s)', async (own) => {
    const t = setup(), first = vi.fn()
    t.controller.submit('s1', 'continue', undefined, first)
    await pass(1_500)
    // Queued before this one was typed, or entered by the person in the terminal.
    if (!own) t.controller.onTurnStarted('s1', 'continue')
    t.look.mockImplementationOnce(async () => {
      if (own) t.controller.onTurnStarted('s1', 'continue')
      return { end: 'sent', result: ok }
    })
    await pass(1_000)
    expect(t.onSubmitted).toHaveBeenCalledTimes(1)
    expect(first.mock.calls).toEqual(own ? [['started']] : [])
    expect(t.controller.awaitingConfirmation('s1')).toBe(!own)
    t.controller.forget('s1')
  })

  it('is said to wait still after 3 minutes, and looked at again only when something happens', async () => {
    const t = setup()
    t.controller.submit('s1', 'first')
    await pass(PANE_WAIT_MAX_MS + 2_000)
    expect(t.told()).toEqual([waits, stillOpen])
    const looks = t.look.mock.calls.length
    expect(looks).toBe(PANE_WAIT_MAX_MS / 1_000)
    await pass(30 * 60_000)
    expect(t.look).toHaveBeenCalledTimes(looks)
    t.controller.onTurnEnded('s1')
    await pass(0)
    expect(t.look).toHaveBeenCalledTimes(looks + 1)
    t.controller.acquireControl('s1', { forAnswer: true })!()
    await pass(0)
    expect(t.look).toHaveBeenCalledTimes(looks + 2)
    t.look.mockResolvedValueOnce({ end: 'sent', result: ok })
    t.controller.submit('s1', 'second')
    await pass(0)
    expect(t.typed()).toEqual(['first', 'second'])
    expect(t.told()).toEqual([waits, stillOpen])
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    t.controller.forget('s1')
  })

  it('is said to wait at once when only the person can send it', async () => {
    const t = setup()
    t.look.mockResolvedValue({ end: 'waits', reason: LEFT_UNSURE })
    t.controller.submit('s1', 'first')
    await pass(10_000)
    expect(t.told()).toEqual([waits, still])
    t.controller.forget('s1')
  })

  it('is cancelled by a Stop with what waits behind it, and what is sent after the Stop goes on', async () => {
    const t = setup(codexStops()), first = vi.fn(), second = vi.fn()
    t.controller.submit('s1', 'first', undefined, first)
    t.controller.submit('s1', 'second', undefined, second)
    await pass(1_500)
    const looks = t.look.mock.calls.length
    t.controller.cancel('s1')
    t.controller.submit('s1', 'third')
    await pass(2_000)
    expect(t.stop).toHaveBeenCalledWith('s1')
    expect(t.look).toHaveBeenCalledTimes(looks)
    for (const told of [first, second]) expect(told.mock.calls).toEqual([['cancelled']])
    expect(t.typed()).toEqual(['first', 'third'])
    expect(t.told()).toEqual([waits, 'Not sent: you pressed Stop while it waited.'])
    t.controller.forget('s1')
  })

  it('a teammate\'s is over at the Stop, and its mailbox cannot take it back from then on', async () => {
    const t = setup(codexStops())
    t.controller.submit('s1', 'first', 'team:1')
    await pass(1_500)
    t.controller.cancel('s1')
    await pass(0)
    const said = () => t.onDelivery.mock.calls.map(([event]) => event.reason ? `${event.state} ${event.reason}` : event.state)
    // Its box is asked what became of it, for a second at most, and does not say.
    expect(said()).toEqual(['queued', 'queued enter_withheld'])
    expect(t.controller.cancelDelivery('team:1')).toBe(false)
    await pass(10_000)
    expect(said()).toEqual(['queued', 'queued enter_withheld', 'unknown cancelled_after_paste'])
    expect(t.controller.cancelDelivery('team:1')).toBe(false)
    t.controller.forget('s1')
  })

  it('a teammate\'s behind words left there goes back to its mailbox at a Stop (#6050)', async () => {
    const t = setup(codexStops())
    t.inject.mockReset().mockResolvedValueOnce(terminalActionNotStarted(LEFT_IN_BOX)).mockResolvedValueOnce(terminalActionNotStarted(LEFT_IN_BOX)).mockResolvedValue(ok)
    t.controller.submit('s1', 'next', 'team:1')
    await pass(500)
    t.controller.cancel('s1')
    await pass(5_000)
    expect(t.typed()).toEqual(['next'])
    expect(t.onDelivery.mock.calls.map(([event]) => [event.state, event.reason])).toEqual([['queued', undefined], ['rejected', 'team_waiting_control']])
    expect(t.told()).toEqual([])
    t.controller.forget('s1')
  })

  it('is stopped before the Stop\'s key goes in, so that no look under way sends it meanwhile', async () => {
    const order: string[] = []
    const t = setup(codexStops((key) => order.push(key)))
    t.stop.mockImplementation(() => { order.push('stop') })
    t.controller.submit('s1', 'first')
    await pass(1_500)
    t.controller.cancel('s1')
    await pass(1_000)
    expect(order.slice(0, 2)).toEqual(['stop', 'Escape'])
    t.controller.forget('s1')
  })

  it.each([undefined, 'd1'])('is never held to be sent later when the Stop came while it was typed (%s)', async (deliveryId) => {
    const t = setup(), receipt = vi.fn()
    let typed!: () => void
    const withheld = t.inject.getMockImplementation()!
    t.inject.mockReset().mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => { typed = resolve })
      return withheld(...args)
    }).mockResolvedValue(ok)
    t.controller.submit('s1', 'first', deliveryId, receipt)
    await pass(0)
    t.controller.cancel('s1')
    await pass(500)
    t.stop.mockClear()
    typed()
    await pass(10_000)
    expect(t.look).not.toHaveBeenCalled()
    expect(t.onSubmitted).not.toHaveBeenCalled()
    expect(t.told()).not.toContain(waits)
    t.controller.forget('s1')
  })

  it('leaves the pane to the person answering the dialog it waits for, messages queued or not', async () => {
    const t = setup()
    t.controller.submit('s1', 'first', 'd1')
    t.controller.submit('s1', 'next', 'd2')
    await pass(1_500)
    const release = t.controller.acquireControl('s1', { forAnswer: true })
    expect(release).not.toBeNull()
    const looks = t.look.mock.calls.length
    await pass(5_000)
    expect(t.look).toHaveBeenCalledTimes(looks)
    release!()
    await pass(1_000)
    expect(t.look).toHaveBeenCalledTimes(looks + 1)
    t.controller.forget('s1')
  })

  it.each([
    ['gone', 'ambiguous', { state: 'unknown', reason: 'dispatch_ambiguous' }, null],
    ['theirs', 'withheld', { state: 'rejected', reason: 'enter_withheld' }, 'Your message was changed in Codex\'s prompt, so it was not sent. Press Enter in its terminal to send it.'],
    ['lost', 'not_submitted', { state: 'rejected', reason: 'enter_withheld' }, 'The agent did not accept the message. Please try again.'],
  ] as const)('ends once its box says %s, and the next message is typed', async (end, outcome, event, said) => {
    const t = setup(), receipt = vi.fn()
    t.look.mockResolvedValueOnce({ end })
    t.controller.submit('s1', 'first', undefined, receipt)
    await pass(1_000)
    expect(receipt).toHaveBeenCalledWith(outcome, ...(said ? [said] : []))
    expect(t.told()).toEqual([waits, ...(said ? [said] : [])])
    t.controller.submit('s1', 'second')
    await pass(0)
    expect(t.typed()).toEqual(['first', 'second'])
    const d = setup()
    d.look.mockResolvedValueOnce({ end })
    d.controller.submit('s1', 'first', 'd1')
    await pass(1_000)
    expect(d.onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'd1', ...event })
    t.controller.forget('s1'); d.controller.forget('s1')
  })

  it('a delivery says it waits typed, cannot be taken back, and is delivered once sent', async () => {
    const t = setup()
    t.controller.submit('s1', 'a team turn', 'team:1')
    await pass(2_000)
    expect(t.onDelivery.mock.calls.map((call) => [call[0].state, call[0].reason])).toEqual([['queued', undefined], ['queued', 'enter_withheld']])
    expect(t.controller.cancelDelivery('team:1')).toBe(false)
    t.look.mockResolvedValueOnce({ end: 'sent', result: ok })
    await pass(1_000)
    expect(t.onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'team:1', state: 'delivered' })
    expect(t.told()).toEqual([])
    t.controller.forget('s1')
  })

  it('a message behind words left there waits, and the person hears only they can clear them', async () => {
    const t = setup()
    t.inject.mockReset().mockResolvedValueOnce(terminalActionNotStarted(LEFT_IN_BOX)).mockResolvedValueOnce(terminalActionNotStarted(LEFT_UNSURE))
      .mockResolvedValueOnce(terminalActionNotStarted(LEFT_UNSURE)).mockResolvedValue(ok)
    t.controller.submit('s1', 'next')
    await pass(1_000)
    expect(t.told()).toEqual(['Your message waits: Codex\'s prompt still holds an earlier one. Press Enter in its terminal to send that one, or clear it there.'])
    await pass(2_000)
    expect(t.onSubmitted).toHaveBeenCalledOnce()
    expect(t.onError).toHaveBeenCalledOnce()
    t.controller.forget('s1')
  })

  it('is given back when its agent is refused while it waits, typed or behind words left there', async () => {
    let refused = false
    const moveGate = { holding: () => false, touch: () => {}, refused: () => refused } as unknown as SessionInputDeps['moveGate']
    const t = setup({ moveGate }), receipt = vi.fn()
    t.controller.submit('s1', 'first', 'd1', receipt)
    await pass(1_500)
    refused = true
    await pass(1_000)
    expect(receipt).toHaveBeenLastCalledWith('held', 'This harness is held until the daemon restarts.')
    expect(t.onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: 'd1', state: 'rejected', reason: 'enter_withheld' })
    refused = false
    const b = setup({ moveGate }), behind = vi.fn()
    b.inject.mockReset().mockResolvedValue(terminalActionNotStarted(LEFT_IN_BOX))
    b.controller.submit('s1', 'next', undefined, behind)
    await pass(1_500)
    refused = true
    await pass(1_000)
    expect(behind).toHaveBeenLastCalledWith('held', 'This harness is held until the daemon restarts.')
    t.controller.forget('s1'); b.controller.forget('s1')
  })

  // Its words are typed already: told as refused, with its text back in the app, it would be sent twice (#6057).
  it.each<[string, (t: ReturnType<typeof setup>) => void, string, string, string]>([
    ['its agent is refused by a move, something still open over it', (t) => { t.refuse() }, 'in_prompt', `This harness is held until the daemon restarts. ${stillOpen}`, 'held'],
    ['its process is gone', (t) => { t.look.mockResolvedValue({ end: 'lost' }) }, 'unknown', 'The message delivery could not be confirmed. Check the agent before trying again.', 'not_submitted'],
    ['its agent is closed', (t) => { t.controller.forget('s1') }, 'unknown', 'This harness is no longer available.', 'agent_gone'],
  ])('ended while its Enter waits, it is not told as refused: %s', async (_, end, state, words, count) => {
    const t = setup(), { told, counted, receipt } = appMessage()
    t.controller.submit('s1', 'first', undefined, receipt)
    await pass(1_500)
    end(t)
    await pass(1_000)
    expect(told).toEqual([['waiting', waits], [state, words]])
    expect(counted).toEqual([count])
    t.controller.forget('s1')
  })

  it('refused by a move with nothing open over it, it is told that Enter sends it', async () => {
    const t = setup(), { told, receipt } = appMessage()
    t.look.mockResolvedValue({ end: 'waits', reason: LEFT_UNSURE })
    t.controller.submit('s1', 'first', undefined, receipt)
    await pass(1_500)
    t.refuse()
    await pass(1_000)
    expect(told.at(-1)).toEqual(['in_prompt', `This harness is held until the daemon restarts. ${still}`])
    t.controller.forget('s1')
  })

  it('a message behind words left there ends with its agent, and lets the first task go first', async () => {
    const gone = setup()
    gone.inject.mockReset().mockResolvedValue(terminalActionNotStarted(LEFT_IN_BOX))
    gone.controller.submit('s1', 'next')
    await pass(1_500)
    gone.controller.forget('s1')
    const asked = gone.inject.mock.calls.length
    await pass(5_000)
    expect(gone.inject).toHaveBeenCalledTimes(asked)

    const t = setup()
    t.inject.mockReset().mockResolvedValueOnce(terminalActionNotStarted(LEFT_IN_BOX)).mockResolvedValue(ok)
    t.controller.submit('s1', 'next')
    await pass(500)
    t.controller.expectFirstTask('s1')
    t.controller.submitFirstTask('s1', 'the first task')
    await pass(2_000)
    t.controller.onTurnStarted('s1', 'the first task')
    t.controller.onTurnEnded('s1')
    await pass(2_000)
    expect(t.typed()).toEqual(['next', 'the first task', 'next'])
    t.controller.forget('s1')
  })

  it.each([['d1', 1], ['team:1', 0]] as const)('a delivery behind words left there waits too, and only a person is told (%s)', async (id, told) => {
    const t = setup()
    t.inject.mockReset().mockResolvedValueOnce(terminalActionNotStarted(LEFT_UNSURE)).mockResolvedValue(ok)
    t.controller.submit('s1', 'next', id)
    await pass(2_000)
    expect(t.onDelivery).toHaveBeenLastCalledWith({ sessionId: 's1', deliveryId: id, state: 'delivered' })
    expect(t.onError).toHaveBeenCalledTimes(told)
    t.controller.forget('s1')
  })

  it.each([['d1', 1], ['team:d1', 0]])('a delivery refused behind a box that cannot be read is rejected, and only a person is told: %s', async (id, told) => {
    const t = setup()
    t.inject.mockReset().mockResolvedValue(terminalActionNotStarted(LEFT_UNREADABLE))
    t.controller.submit('s1', 'one', id)
    await pass(1_000)
    expect(t.onDelivery.mock.calls.at(-1)![0]).toMatchObject({ deliveryId: id, state: 'rejected', reason: LEFT_UNREADABLE })
    expect(t.told()).toHaveLength(told)
    t.controller.forget('s1')
  })

  it('a message given up after its Enter is kept, as it may still be in the box', async () => {
    const t = setup({ capture: async () => null })
    t.inject.mockReset().mockResolvedValue(ok)
    t.controller.submit('s1', 'first')
    await pass(60_000)
    expect(t.told()).toEqual(['The message delivery could not be confirmed. Check the agent before trying again.'])
    expect(t.keep).toHaveBeenCalledWith('s1', 'first', undefined)
    t.controller.forget('s1')
    expect(t.forget).toHaveBeenCalledWith('s1')
  })

  // The registry changes a row's process in place, and what is awaited stays.
  it.each([['a person\'s', undefined], ['a delivery', 'd1']])('given up by the process it was typed into, not the one there by then: %s', async (_whose, id) => {
    const process = (pid: number) => ({ pid, executable: 'codex', startMarker: `${pid}` })
    const row = { agentId: 's1', sessionId: 's1', engine: 'codex', runtimes: [], processIdentity: process(1) } as unknown as RegisteredSession
    const t = setup({ capture: async () => null, getSession: () => row })
    t.inject.mockReset().mockImplementation(async (_id, _text, _delivery, typing) => { typing!.at('pasting', process(1)); return ok })
    t.controller.submit('s1', 'first', id)
    await pass(100)
    row.processIdentity = process(2)
    await pass(60_000)
    expect(t.keep).toHaveBeenCalledExactlyOnceWith('s1', 'first', process(1))
    t.controller.forget('s1')
  })

  it('a teammate\'s words that a Stop put back are of the process they were typed into', async () => {
    const process = (pid: number) => ({ pid, executable: 'codex', startMarker: `${pid}` }), back = vi.fn()
    const row = { agentId: 's1', sessionId: 's1', engine: 'codex', runtimes: [], processIdentity: process(1) } as unknown as RegisteredSession
    const t = setup({ ...codexStops(), getSession: () => row })
    Object.assign((t.controller as unknown as { deps: SessionInputDeps }).deps.left!, { back })
    t.inject.mockReset().mockImplementation(async (_id, _text, _delivery, typing) => { typing!.at('pasting', process(1)); row.processIdentity = process(2); return ok })
    t.controller.setTurnOpen('s1', true)
    t.controller.submit('s1', 'first', 'team:1')
    await pass(100)
    void t.controller.cancel('s1')
    await pass(10_000)
    expect(back.mock.calls.map(([session, texts]) => [session.processIdentity.pid, texts])).toEqual([[1, ['first']]])
    t.controller.forget('s1')
  })

  it('ends with its agent, however long it has waited', async () => {
    const t = setup(), receipt = vi.fn()
    t.controller.submit('s1', 'first', undefined, receipt)
    await pass(PANE_WAIT_MAX_MS + 2_000)
    t.controller.forget('s1')
    await pass(0)
    expect(receipt).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
