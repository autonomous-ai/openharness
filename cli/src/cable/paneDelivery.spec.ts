import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView, CoreApi, TurnDelivery } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { BOX_NOT_EMPTY, LEFT_UNREADABLE, SessionInputController, TYPED_MID_TURN } from '../lib/sessionInput.js'
import type { TerminalActionResult } from '../lib/terminalTypes.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import type { SendOutcome } from './cableSession.js'
import type { Seen } from './chiefHeld.js'
import { PANE_QUEUED_MS, PANE_TAKEN_MS, PANE_TOLD_MAX, PANE_TOLD_MS, PANE_WAIT_MS, PaneDelivery, paneAgent, SETTLE_WITHIN_MS } from './paneDelivery.js'
import type { DeviceTell } from './outsideHolds.js'
import { toastText, type ToastLine } from './toastLine.js'

const REACHED: SendOutcome = { ok: true }
/** Held by the core, which types it once it can: ok, so the card goes, and said queued. */
const QUEUED: SendOutcome = { ok: true, queued: true }
const NOT_SENT: SendOutcome = { ok: false, message: 'Not sent. Try again.' }
const NO_ANSWER: SendOutcome = { ok: false, message: 'docs did not answer.' }
const PENDING = 'pending'

/** What a send answered by the time the microtasks and timers already due have run, or `pending`. */
const answered = <T>(answer: Promise<T>): Promise<T | typeof PENDING> =>
  Promise.race([answer, new Promise<typeof PENDING>((resolve) => setImmediate(() => resolve(PENDING)))])

/** The core's delivery members as a test drives them, on a clock it moves by hand. [inProcess]: the core runs in this
 *  process, so `cancelDelivery` says whether it took the delivery back and tells `rejected` `cancelled` before it returns,
 *  as core/deliveries.ts does there; out of it the answer is always false and the event comes later (services/turnsLink.ts).
 *  Each cancel is recorded, so a test can say none was asked. */
function rig(inProcess = false) {
  let now = 0
  const timers = new Set<{ at: number; run: () => void }>()
  const listeners = new Set<(event: TurnDelivery) => void>()
  const delivered: Array<[agentId: string, text: string, deliveryId: string]> = []
  const cancels: Array<[deliveryId: string, at: number]> = []
  const logs: string[] = []
  /** Whether the core, in this process, still holds each delivery queued: what its cancel can take back. */
  const queued = new Set<string>()
  let uuids = 0
  /** Run at each deliver, before it returns: a core in this process may say what became of it at once. */
  let onDeliver: (deliveryId: string) => void = () => {}
  const tell = (deliveryId: string, state: TurnDelivery['state'], reason?: string): void => {
    if (state !== 'queued') queued.delete(deliveryId)
    for (const listener of [...listeners]) listener({ deliveryId, sessionId: 'h', state, ...(reason ? { reason } : {}) })
  }
  const turns: Pick<CoreApi['turns'], 'deliver' | 'cancelDelivery' | 'onDelivery'> = {
    deliver: (agentId, text, deliveryId) => {
      delivered.push([agentId, text, deliveryId])
      onDeliver(deliveryId)
    },
    cancelDelivery: (deliveryId) => {
      cancels.push([deliveryId, now])
      if (!inProcess || !queued.has(deliveryId)) return false
      tell(deliveryId, 'rejected', 'cancelled')
      return true
    },
    onDelivery: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const pane = new PaneDelivery({
    turns,
    uuid: () => `0000000${++uuids}-1111-4111-8111-111111111111`,
    after: (ms, run) => {
      const timer = { at: now + ms, run }
      timers.add(timer)
      return () => { timers.delete(timer) }
    },
    log: (line) => logs.push(line),
  })
  return {
    pane,
    delivered,
    cancels,
    logs,
    listeners,
    timers,
    tell,
    /** The core holds [deliveryId] queued, as its input says `queued` when it takes one. */
    queue(deliveryId: string): void {
      queued.add(deliveryId)
      tell(deliveryId, 'queued')
    },
    set onDeliver(run: (deliveryId: string) => void) { onDeliver = run },
    /** Moves the clock to [at] ms from the start, running each timer due on the way, in order. */
    to(at: number): void {
      for (;;) {
        const due = [...timers].filter((timer) => timer.at <= at).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers.delete(due)
        now = due.at
        due.run()
      }
      now = at
    },
    /** The delivery id of the nth send, from 1. */
    id: (n: number): string => delivered[n - 1][2],
  }
}

describe('PaneDelivery', () => {
  it('delivers the words to the agent under a dial: id of its own', () => {
    const r = rig()
    void r.pane.send('h', '[Re: Merge it?] yes', 'docs')
    expect(r.delivered).toStrictEqual([['h', '[Re: Merge it?] yes', 'dial:00000001-1111-4111-8111-111111111111']])
  })

  it.each(['delivered', 'started'] as const)('%s is reached', async (state) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), state)
    expect(await answered(answer)).toStrictEqual(REACHED)
    expect(r.logs).toStrictEqual(['[device] pane words · reached'])
  })

  // The core says `queued` for a delivery it types at once as well as for one it holds (lib/sessionInput.ts `submitNow`,
  // `enqueue`): a short grace lets one being typed now settle as taken or refused first.
  it('queued and nothing more within the grace is answered queued, so the card goes', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(PANE_QUEUED_MS - 1)
    expect(await answered(answer)).toBe(PENDING)
    r.to(PANE_QUEUED_MS)
    expect(await answered(answer)).toStrictEqual(QUEUED)
    expect(r.logs).toStrictEqual(['[device] pane words · queued'])
    expect(r.timers.size).toBe(0)
  })

  it('answers within a few seconds of the core holding the words, as the Pro waits on its sending screen', () => {
    expect(PANE_QUEUED_MS).toBeLessThanOrEqual(5_000)
  })

  // #4859 took back a delivery the core still held at 20 s and answered "<name> is busy": a second busy check on top of the
  // core's delivery, which types into a working Claude Code's or Codex's turn or holds the words for it (#4840, #5173).
  it.each([[false], [true]])('a delivery the core still holds after any wait is never taken back nor answered busy, but queued (core in this process: %s)', async (inProcess) => {
    const r = rig(inProcess)
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(PANE_WAIT_MS * 3)
    expect(r.cancels).toStrictEqual([])
    expect(await answered(answer)).toStrictEqual(QUEUED)
    expect(r.logs).toStrictEqual(['[device] pane words · queued'])
    // The core types it once it can: heard after the answer, it changes nothing.
    r.tell(r.id(1), 'unknown', TYPED_MID_TURN)
    expect(r.logs).toStrictEqual(['[device] pane words · queued'])
  })

  it.each<[string, TurnDelivery['state'], string | undefined, SendOutcome, string]>([
    ['typed into its running turn', 'unknown', TYPED_MID_TURN, REACHED, 'reached'],
    ['written', 'delivered', undefined, REACHED, 'reached'],
    ['refused', 'rejected', 'paste_failed', NOT_SENT, 'refused'],
  ])('queued, then %s within the grace, is answered as it settled', async (_, state, reason, outcome, end) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(PANE_QUEUED_MS - 1)
    r.tell(r.id(1), state, reason)
    expect(await answered(answer)).toStrictEqual(outcome)
    expect(r.logs).toStrictEqual([`[device] pane words · ${end}`])
    expect(r.timers.size).toBe(0)
  })

  it('a rejected cancelled, which it never asks for, is not sent', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.tell(r.id(1), 'rejected', 'cancelled')
    expect(await answered(answer)).toStrictEqual(NOT_SENT)
    expect(r.logs).toStrictEqual(['[device] pane words · refused'])
  })

  it('nothing heard of by 65 s did not answer, nothing is taken back, and a late delivered changes nothing', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.to(PANE_WAIT_MS - 1)
    expect(await answered(answer)).toBe(PENDING)
    r.to(PANE_WAIT_MS)
    expect(await answered(answer)).toStrictEqual(NO_ANSWER)
    r.tell(r.id(1), 'delivered')
    expect(r.cancels).toStrictEqual([])
    expect(r.logs).toStrictEqual(['[device] pane words · unknown'])
    expect(r.timers.size).toBe(0)
  })

  // A screen in its pane that Enter would answer holds the words (lib/messageHolds.ts), as Claude Code's menu after a
  // turn that ended on a usage limit does (#5324): the dial says what waits and where it is answered, never a "Try
  // again" that cannot succeed until it is.
  it.each<[string, string]>([
    ['question_open', 'Not sent. Answer on the computer.'],
    ['resume_open', 'Not sent. Answer on the computer.'],
    ['permission_open', 'Not sent. Allow on the computer.'],
    ...['menu_open', 'rewind_picker_open', 'transcript_open', 'search_open', 'trust_open', 'update_prompt_open',
      'model_prompt_open', 'sign_in_open', 'popup_open', 'prompt_hidden', 'bypass_open', 'api_key_open',
      'org_settings_open', 'held_message_open', 'mcp_input_open', 'credits_open', 'auto_mode_open',
      'renderer_open', 'scrolled_open', 'daemon_open', 'sandbox_open', 'verify_open', 'safety_open']
      .map((hold): [string, string] => [hold, 'Not sent. Finish on the computer.']),
  ])('rejected for a screen open in its pane (%s) says what waits there', async (reason, message) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'rejected', reason)
    expect(await answered(answer)).toStrictEqual({ ok: false, message })
    expect(r.logs).toStrictEqual(['[device] pane words · refused'])
  })

  // Typed, its Enter withheld: a screen opened between the two (lib/messageHolds.ts `messageWithheldText`), and the words
  // wait in the agent's prompt box, which a press again cannot pass: the core types into no box with words in it (#5324).
  it.each(['enter_withheld', LEFT_UNREADABLE])('rejected with words in its prompt, or that may be (%s), says they wait there', async (reason) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'rejected', reason)
    expect(await answered(answer)).toStrictEqual({ ok: false, message: 'Not sent. Words wait in its prompt.' })
  })

  it.each(['queue_full', 'no_core', 'screen_unreadable'])('rejected for another reason (%s) is not sent', async (reason) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'rejected', reason)
    expect(await answered(answer)).toStrictEqual(NOT_SENT)
    expect(r.logs).toStrictEqual(['[device] pane words · refused'])
  })

  it.each(['The core did not confirm this delivery.', 'not_submitted', undefined])('unknown (%s) did not answer', async (reason) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'unknown', reason)
    expect(await answered(answer)).toStrictEqual(NO_ANSWER)
    expect(r.logs).toStrictEqual(['[device] pane words · unknown'])
  })

  // Typed into a working Claude Code's or Codex's turn, the words are that turn's follow-up and no turn of their own starts:
  // the core settles them `unknown` for that reason (#4850). Told they did not answer, the person would press again, and the
  // agent would get them twice.
  it('unknown typed into a running turn is reached, and the card goes', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'unknown', TYPED_MID_TURN)
    expect(await answered(answer)).toStrictEqual(REACHED)
    expect(r.logs).toStrictEqual(['[device] pane words · reached'])
  })

  it('an answer forgets its delivery: its timers go and a later event of it changes nothing', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'started')
    expect(r.timers.size).toBe(0)
    r.tell(r.id(1), 'rejected', 'cancelled')
    r.to(PANE_WAIT_MS)
    expect(await answered(answer)).toStrictEqual(REACHED)
    expect(r.cancels).toStrictEqual([])
    expect(r.logs).toStrictEqual(['[device] pane words · reached'])
  })

  it('a core in this process that settles it before deliver returns is heard', async () => {
    const r = rig(true)
    r.onDeliver = (deliveryId) => r.tell(deliveryId, 'rejected', 'agent_gone')
    expect(await answered(r.pane.send('h', 'yes', 'docs'))).toStrictEqual(NOT_SENT)
    expect(r.timers.size).toBe(0)
  })

  it('a deliver that throws is the caller\'s, and leaves nothing waiting', async () => {
    const r = rig()
    r.onDeliver = () => { throw new Error('the link') }
    await expect(r.pane.send('h', 'yes', 'docs')).rejects.toThrow('the link')
    expect(r.timers.size).toBe(0)
    r.to(PANE_WAIT_MS)
    expect(r.logs).toStrictEqual([])
  })

  it('each press a new dial: id, and another delivery\'s events settle none', async () => {
    const r = rig()
    const first = r.pane.send('h', 'yes', 'docs')
    const second = r.pane.send('h', 'no', 'docs')
    expect(r.id(1)).toMatch(/^dial:/)
    expect(r.id(2)).toMatch(/^dial:/)
    expect(r.id(2)).not.toBe(r.id(1))
    // Inside the core's process every service's deliveries are heard: Agent Messages' turn into the same agent.
    r.tell('team:00000009-1111-4111-8111-111111111111', 'started')
    r.tell('team:00000009-1111-4111-8111-111111111111', 'rejected', 'cancelled')
    expect(await answered(first)).toBe(PENDING)
    expect(await answered(second)).toBe(PENDING)
    r.tell(r.id(2), 'delivered')
    expect(await answered(first)).toBe(PENDING)
    expect(await answered(second)).toStrictEqual(REACHED)
  })

  it('stop answers what is pending and hears nothing more', async () => {
    const r = rig()
    const first = r.pane.send('h', 'yes', 'docs')
    const second = r.pane.send('h', 'no', 'docs')
    expect(r.listeners.size).toBe(1)
    r.pane.stop()
    expect(r.listeners.size).toBe(0)
    expect(await answered(first)).toStrictEqual(NO_ANSWER)
    expect(await answered(second)).toStrictEqual(NO_ANSWER)
    expect(r.timers.size).toBe(0)
    expect(r.logs).toStrictEqual(['[device] pane words · unknown', '[device] pane words · unknown'])
  })
})

// Plain words to a Harness agent with no card on the dials (#5497): `turns.send` answered them ok at once and told nothing
// more, so words that never reached the pane went nowhere unseen. By the delivery now, answered as at once, and the device
// told later only when they did not reach it, in a toast of its own lines: a failure shown late, never a slower reply.
describe('PaneDelivery.sendTold', () => {
  const told = () => {
    const lines: ToastLine[] = []
    return { lines, tell: { device: 'dial-1', say: (line: ToastLine) => { lines.push(line) } } satisfies DeviceTell }
  }

  // The counts hear it all, past the "reached" that answers the press (#6372).
  it.each<[string, Array<[TurnDelivery['state'], string?]>, string[]]>([
    ['its turn started', [['queued'], ['delivered'], ['started'], ['unknown', 'late']], ['typed', 'started']],
    ['typed into a running turn', [['delivered'], ['unknown', TYPED_MID_TURN]], ['typed', 'queued']],
    ['refused', [['rejected', 'question_open'], ['delivered']], ['refused']],
    ['its Enter withheld', [['rejected', 'enter_withheld']], ['refused']],
    ['never seen taken', [['delivered'], ['unknown', 'not_submitted']], ['typed', 'unknown']],
  ])('tells the counts what became of the words, to the end: %s', (_what, events, expected) => {
    for (const card of [false, true]) {
      const r = rig()
      const fates: string[] = []
      const fate = (said: string): void => { fates.push(said) }
      if (card) void r.pane.send('h', 'hello', 'docs', fate)
      else r.pane.sendTold('h', 'hello', 'docs', undefined, fate)
      for (const [state, reason] of events) r.tell(r.id(1), state, reason)
      expect(fates).toStrictEqual(expected)
      r.to(PANE_TOLD_MS)
      expect(r.timers.size).toBe(0)
      expect(fates).toStrictEqual(expected)
    }
  })

  it('tells the counts nobody knows of words the core never answered, at the bound, and nothing once stopped', () => {
    const r = rig()
    const fates: string[] = []
    r.pane.sendTold('h', 'hello', 'docs', undefined, (said) => { fates.push(said) })
    r.tell(r.id(1), 'delivered')
    r.to(PANE_TOLD_MS)
    expect(fates).toStrictEqual(['typed', 'unknown'])
    r.pane.sendTold('h', 'again', 'docs', undefined, (said) => { fates.push(said) })
    r.pane.stop()
    expect(fates).toStrictEqual(['typed', 'unknown'])
    expect(r.timers.size).toBe(0)
  })

  it('tells the counts of at most PANE_TOLD_MAX messages at once: nobody knows of the oldest', () => {
    const r = rig()
    const fates: string[] = []
    for (let i = 0; i <= PANE_TOLD_MAX; i++) r.pane.sendTold('h', `words ${i}`, 'docs', undefined, (said) => { fates.push(`${i} ${said}`) })
    expect(fates).toStrictEqual(['0 unknown'])
    r.tell(r.id(1), 'started')
    r.tell(r.id(2), 'started')
    expect(fates).toStrictEqual(['0 unknown', '1 started'])
  })

  it('answers ok at once and delivers the words once, under a dial: id', () => {
    const r = rig()
    const t = told()
    expect(r.pane.sendTold('h', 'hello', 'docs', t.tell)).toStrictEqual(REACHED)
    expect(r.delivered).toStrictEqual([['h', 'hello', r.id(1)]])
  })

  it.each<[string, TurnDelivery['state'], string | undefined]>([
    ['delivered', 'delivered', undefined],
    ['started', 'started', undefined],
    ['typed into a running turn', 'unknown', TYPED_MID_TURN],
  ])('tells nothing of words that reached the pane (%s)', (_what, state, reason) => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.tell(r.id(1), state, reason)
    r.to(PANE_WAIT_MS)
    expect(t.lines).toStrictEqual([])
  })

  it('tells nothing of words the core holds to type once it can, and nothing once it types them', () => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.queue(r.id(1))
    r.to(PANE_TOLD_MS - 1)
    r.tell(r.id(1), 'delivered')
    r.to(PANE_TOLD_MS)
    expect(t.lines).toStrictEqual([])
  })

  it('tells nothing of words in its prompt while the core waits to press their Enter, then that they wait there once it gives up', () => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.tell(r.id(1), 'queued', 'enter_withheld')
    r.to(60_000)
    expect(t.lines).toStrictEqual([])
    r.tell(r.id(1), 'rejected', 'enter_withheld')
    expect(t.lines).toStrictEqual([{ kind: 'withheld' }])
  })

  // The core's own reasons (lib/sessionInput.ts, core/deviceInput.ts): an agent or its engine gone is said gone; any other
  // refusal, refused.
  it.each<[string, ToastLine]>([
    ['agent_gone', { kind: 'gone', name: 'docs' }],
    ['runtime_gone_pre_paste', { kind: 'gone', name: 'docs' }],
    ['stopped', { kind: 'gone', name: 'docs' }],
    ['held', { kind: 'refused', app: 'harness' }],
    ['queue_full', { kind: 'refused', app: 'harness' }],
    ['permission_open', { kind: 'refused', app: 'harness' }],
    ['draft_open', { kind: 'refused', app: 'harness' }],
    ['queue_expired', { kind: 'refused', app: 'harness' }],
    // In its prompt box, their Enter withheld: said so, as the person who hears nothing believes them sent (#6372).
    ['enter_withheld', { kind: 'withheld' }],
  ])('tells words the core refused (%s) did not reach it', (reason, line) => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.tell(r.id(1), 'rejected', reason)
    expect(t.lines).toStrictEqual([line])
  })

  // Held behind the person's draft, the core refuses the words only when its own wait ends (up to 3 min); held behind a
  // turn of an engine that takes no typing mid-turn, only when that turn ends and its queue is next read (queue_expired):
  // long past the card's 3 s grace, which a told press does not take.
  it.each<[string, number]>([['draft_open', 180_000], ['queue_expired', 20 * 60_000]])(
    'tells words the core held and then refused (%s), however much later within its bound', (reason, at) => {
      const r = rig()
      const t = told()
      r.pane.sendTold('h', 'hello', 'docs', t.tell)
      r.queue(r.id(1))
      r.to(at)
      r.tell(r.id(1), 'rejected', reason)
      expect(t.lines).toStrictEqual([{ kind: 'refused', app: 'harness' }])
    })

  // `unknown` may be words already pasted (an Enter not seen taken, the engine gone after the paste): "Not sent" there would
  // have the person say them again, and they would land twice. So is a wait that ends with nothing heard.
  it.each<[TurnDelivery['state'], string]>([
    ['unknown', 'dispatch_ambiguous'], ['unknown', 'runtime_gone_post_paste'], ['unknown', 'prompt_mismatch'],
    ['unknown', 'enter_withheld'],
  ])('tells nothing of words that may be in its pane (%s %s)', (state, reason) => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.tell(r.id(1), state, reason)
    expect(t.lines).toStrictEqual([])
  })

  it('listens to at most PANE_TOLD_MAX at once: the oldest goes, telling nothing, and the card\'s words are kept', () => {
    const r = rig()
    const t = told()
    const card = r.pane.send('h', 'yes', 'docs')
    for (let i = 0; i <= PANE_TOLD_MAX; i++) r.pane.sendTold('h', `words ${i}`, 'docs', t.tell)
    r.tell(r.id(2), 'rejected', 'queue_full')
    expect(t.lines).toStrictEqual([])
    r.tell(r.id(3), 'rejected', 'queue_full')
    expect(t.lines).toStrictEqual([{ kind: 'refused', app: 'harness' }])
    r.tell(r.id(1), 'delivered')
    return expect(card).resolves.toStrictEqual(REACHED)
  })

  it('stops waiting at its bound, telling nothing, and a late event neither tells nor types them again', () => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.to(PANE_TOLD_MS)
    expect(r.timers.size).toBe(0)
    r.tell(r.id(1), 'rejected', 'agent_gone')
    expect(t.lines).toStrictEqual([])
    expect(r.delivered).toHaveLength(1)
    expect(r.cancels).toStrictEqual([])
  })

  it('the devices stopping ends it telling nothing: the core may still type the words', () => {
    const r = rig()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.pane.stop()
    expect(t.lines).toStrictEqual([])
  })

  it('a deliver that throws is the caller\'s, and tells nothing', () => {
    const t = told()
    const pane = new PaneDelivery({ turns: { cancelDelivery: () => false, deliver: () => { throw new Error('core gone') }, onDelivery: () => () => {} },
      uuid: () => 'u', after: () => () => {}, log: () => {} })
    expect(() => pane.sendTold('h', 'hello', 'docs', t.tell)).toThrow('core gone')
    expect(t.lines).toStrictEqual([])
  })
})

// `harness stop` signals the devices beside the core, which answers what waits before it goes (#6058). Ended at once, the
// dial's words were all `unknown`, which it does not show; so the devices wait for those answers, and only for them.
describe('PaneDelivery.settle', () => {
  const told = () => {
    const lines: ToastLine[] = []
    return { lines, tell: { device: 'dial-1', say: (line: ToastLine) => { lines.push(line) } } satisfies DeviceTell }
  }
  /** The devices in a process of their own, their link to the core up. */
  const linked = () => {
    const r = rig()
    r.pane.coreLinked(true)
    return r
  }
  /** Whether [settling] is over by the time what is already due has run. */
  const over = async (settling: Promise<void>): Promise<boolean> => {
    let done = false
    void settling.then(() => { done = true })
    // Two turns of the loop: settle takes one of its own after the last answer.
    for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve))
    return done
  }

  it('settle: over at once, with no timer, when no words are unanswered', async () => {
    const r = linked()
    r.pane.sendTold('h', 'hello', 'docs', undefined)
    r.tell(r.id(1), 'delivered')
    const turned = vi.fn()
    setImmediate(turned)
    await r.pane.settle()
    expect(r.timers.size).toBe(0)
    expect(turned).not.toHaveBeenCalled()
  })

  it('settle: waits for the core\'s answer to each, then is over', async () => {
    const r = linked()
    const t = told()
    const card = r.pane.send('h', 'yes', 'docs')
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    const settling = r.pane.settle()
    r.tell(r.id(1), 'rejected', 'restarting')
    expect(await over(settling)).toBe(false)
    r.tell(r.id(2), 'delivered')
    expect(await over(settling)).toBe(true)
    expect(await answered(card)).toStrictEqual(NOT_SENT)
    expect(t.lines).toStrictEqual([])
    expect(r.timers.size).toBe(0)
  })

  it('settle: over only once a card\'s answer has gone through the promises to its dial\'s session', async () => {
    const r = linked()
    let reached = false
    let answer: Promise<unknown> = r.pane.send('h', 'yes', 'docs')
    for (let hop = 0; hop < 20; hop++) answer = answer.then((outcome) => outcome)
    void answer.then(() => { reached = true })
    const settling = r.pane.settle()
    r.tell(r.id(1), 'rejected', 'restarting')
    await settling
    expect(reached).toBe(true)
  })

  it('settle: over after SETTLE_WITHIN_MS, and stop then ends the rest as unknown, telling nothing', async () => {
    const r = linked()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.queue(r.id(1))
    const settling = r.pane.settle()
    r.to(SETTLE_WITHIN_MS - 1)
    expect(await over(settling)).toBe(false)
    r.to(SETTLE_WITHIN_MS)
    expect(await over(settling)).toBe(true)
    r.pane.stop()
    expect(t.lines).toStrictEqual([])
    expect(r.logs).toStrictEqual(['[device] pane words · unknown'])
    expect(r.timers.size).toBe(0)
  })

  // The core says `queued` at once and nothing more until the Enter, so words being pasted look the same as words that
  // wait: "Not sent" for one it then sends would have the person say it twice.
  it('words queued, then delivered while it settles, are never "Not sent"', async () => {
    const r = linked()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.queue(r.id(1))
    const settling = r.pane.settle()
    r.to(SETTLE_WITHIN_MS - 1)
    r.tell(r.id(1), 'delivered')
    expect(await over(settling)).toBe(true)
    r.pane.stop()
    expect(t.lines).toEqual([])
    expect(r.logs).toStrictEqual(['[device] pane words · reached'])
  })

  // No answer comes over a link that is down (#6058): the wait is only for a core that is there to give one.
  it('settle: over at once, with no timer, when the link to the core is down', async () => {
    const r = linked()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.queue(r.id(1))
    const before = r.timers.size
    r.pane.coreLinked(false)
    const turned = vi.fn()
    setImmediate(turned)
    await r.pane.settle()
    expect(r.timers.size).toBe(before)
    expect(turned).not.toHaveBeenCalled()
    r.pane.stop()
    expect(t.lines).toStrictEqual([])
    expect(r.logs).toStrictEqual(['[device] pane words · unknown'])
  })

  // Devices inside the core's process have no link, and its shutdown does not await their stop: what they save must not wait.
  it('settle: over at once, with no timer, when no link to the core was ever up', async () => {
    const r = rig()
    r.pane.sendTold('h', 'hello', 'docs', undefined)
    r.queue(r.id(1))
    const before = r.timers.size
    const settling = r.pane.settle()
    expect(r.timers.size).toBe(before)
    await settling
  })

  it('settle: over when the link to the core drops while it settles', async () => {
    const r = linked()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.queue(r.id(1))
    const before = r.timers.size
    const settling = r.pane.settle()
    expect(await over(settling)).toBe(false)
    r.pane.coreLinked(false)
    expect(await over(settling)).toBe(true)
    expect(r.timers.size).toBe(before)
    r.pane.stop()
    expect(t.lines).toStrictEqual([])
  })

  it('words refused, and then the link drops, are told "Not sent"', async () => {
    const r = linked()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.pane.sendTold('h', 'and this', 'docs', t.tell)
    const settling = r.pane.settle()
    r.tell(r.id(1), 'rejected', 'restarting')
    r.pane.coreLinked(false)
    expect(await over(settling)).toBe(true)
    r.pane.stop()
    expect(t.lines.map(toastText)).toStrictEqual([expect.stringMatching(/^Not sent/)])
  })

  it('settle: waits again once the link to the core is back', async () => {
    const r = linked()
    r.pane.sendTold('h', 'hello', 'docs', undefined)
    r.pane.coreLinked(false)
    r.pane.coreLinked(true)
    const settling = r.pane.settle()
    expect(await over(settling)).toBe(false)
    r.tell(r.id(1), 'delivered')
    expect(await over(settling)).toBe(true)
  })

  it('words rejected as restarting are told "Not sent"', async () => {
    const r = linked()
    const t = told()
    r.pane.sendTold('h', 'hello', 'docs', t.tell)
    r.queue(r.id(1))
    const settling = r.pane.settle()
    r.tell(r.id(1), 'rejected', 'restarting')
    expect(await over(settling)).toBe(true)
    expect(t.lines).toHaveLength(1)
    expect(toastText(t.lines[0])).toMatch(/^Not sent/)
  })
})

/** A Harness agent's record as the core's input reads it: [engine] in pane %1. */
const agentRow = (engine: 'claude' | 'codex'): RegisteredSession => ({
  schemaVersion: 2,
  active: true,
  sessionId: 's1', engine, launcherId: 'h1', agentId: 'h1', boundAt: 0, transcriptPath: '/tmp/s1.jsonl', projectDir: 'tmp', cwd: '/tmp',
  tmuxPane: '%1', source: null, title: null, model: null, cliVersion: null, processIdentity: null,
  runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux\u0000%1',
  registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
})

/** The core's write (core/input.ts): a delivery is refused, nothing written, while the person's draft is in the box. */
const DRAFT: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: BOX_NOT_EMPTY }

// #4859 was tested against a stand-in for `core.turns` alone, which it had say `queued` and then take the delivery back at
// 20 s: the Pro said a working agent was busy. Here the core's own session input takes the press, as #4840 delivers it.
describe('PaneDelivery into the core\'s session input, with a working agent', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  const TEXT = '[Re: Merge it?] yes'

  /** A working [engine] (its turn open), its box holding the person's draft until [draftFor] ms, one clock for both sides:
   *  the input reads the pane again each second while the draft is there, and the press's timers move with it. */
  function wired(engine: 'claude' | 'codex', draftFor = 0) {
    let now = 0
    const timers = new Set<{ at: number; run: () => void }>()
    const listeners = new Set<(event: TurnDelivery) => void>()
    const typed: string[] = []
    const cancels: string[] = []
    const logs: string[] = []
    const to = (at: number): void => {
      for (;;) {
        const due = [...timers].filter((timer) => timer.at <= at).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers.delete(due)
        now = due.at
        due.run()
      }
      now = at
    }
    const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => agentRow(engine), validateRuntime: async () => true,
      inject: async (_target, text, delivery) => {
        if (delivery && now < draftFor) return DRAFT
        typed.push(text)
        // Claude Code's prompt hook says it took them a moment after (core/main.ts `onPromptHook`).
        if (engine === 'claude') setTimeout(() => controller.promptTaken('h1'))
        return true
      },
      sendKey: async () => true,
      onError: () => {},
      onDelivery: (event) => { for (const listener of [...listeners]) listener(event) },
      now: () => now,
      sleep: async (ms) => { to(now + ms) },
    })
    const turns: Pick<CoreApi['turns'], 'deliver' | 'cancelDelivery' | 'onDelivery'> = {
      deliver: (agentId, text, deliveryId) => controller.submit(agentId, text, deliveryId),
      cancelDelivery: (deliveryId) => {
        cancels.push(deliveryId)
        return controller.cancelDelivery(deliveryId)
      },
      onDelivery: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
    const pane = new PaneDelivery({
      turns,
      uuid: () => '00000001-1111-4111-8111-111111111111',
      after: (ms, run) => {
        const timer = { at: now + ms, run }
        timers.add(timer)
        return () => { timers.delete(timer) }
      },
      log: (line) => logs.push(line),
    })
    controller.setTurnOpen('h1', true)
    return { pane, controller, typed, cancels, logs, to }
  }

  it.each(['claude', 'codex'] as const)('%s: typed into its running turn at once, once, and the device told it was taken', async (engine) => {
    const w = wired(engine)
    const answer = w.pane.send('h1', TEXT, 'docs')
    await vi.waitFor(() => expect(w.logs).toHaveLength(1))
    expect(w.logs).toStrictEqual(['[device] pane words · reached'])
    expect(await answered(answer)).toStrictEqual(REACHED)
    w.to(PANE_WAIT_MS * 3)
    expect(w.typed).toStrictEqual([TEXT])
    expect(w.cancels).toStrictEqual([])
    w.controller.forget('h1')
  })

  it.each(['claude', 'codex'] as const)('%s with the person\'s draft in its box for 30 s: answered queued, never taken back nor busy, typed once the draft leaves', async (engine) => {
    const w = wired(engine, 30_000)
    const answer = w.pane.send('h1', TEXT, 'docs')
    await vi.waitFor(() => expect(w.logs).toHaveLength(1))
    expect(w.logs).toStrictEqual(['[device] pane words · queued'])
    expect(await answered(answer)).toStrictEqual(QUEUED)
    await vi.waitFor(() => expect(w.typed).toStrictEqual([TEXT]))
    w.to(PANE_WAIT_MS * 3)
    expect(w.typed).toStrictEqual([TEXT])
    expect(w.cancels).toStrictEqual([])
    expect(w.logs).toStrictEqual(['[device] pane words · queued'])
    w.controller.forget('h1')
  })
})

describe('paneAgent', () => {
  const view = (over: Partial<AgentView>): AgentView =>
    ({ agentId: 'h', engine: 'claude', active: true, runtimes: [{ backend: 'tmux', paneId: '%1' }], ...over }) as AgentView
  const agents = (...views: AgentView[]): Pick<CoreApi['agents'], 'byAgent'> =>
    ({ byAgent: (agentId) => views.find((one) => one.agentId === agentId) })

  it('is the listed agent whose engine runs in a pane', () => {
    const h = view({})
    expect(paneAgent(agents(h), 'h')).toBe(h)
  })

  it('is none for an agent whose engine stopped, a cloud agent with no pane, or one not listed', () => {
    expect(paneAgent(agents(view({ active: false })), 'h')).toBeUndefined()
    expect(paneAgent(agents(view({ runtimes: [] })), 'h')).toBeUndefined()
    expect(paneAgent(agents(view({})), 'other')).toBeUndefined()
  })
})

// Chief says "Sent" and lights the Pro green by it: an engine that hung had words typed into it, and never took them.
describe('deliver, for Chief', () => {
  type Does = () => Promise<Seen['state'] | undefined>
  /** Its screen as Chief's line reads it: [does], and nothing on its way to it. */
  const seen = (does: Does) => async (): Promise<Seen | undefined> => { const state = await does(); return state && { state } }
  const began = (state: Does = async () => 'working') => {
    const r = rig()
    const became = r.pane.deliver('h', 'Ship it.', seen(state))
    return { r, became, id: r.id(1) }
  }

  it('typed is not taken: its turn started is', async () => {
    const { r, became, id } = began()
    r.queue(id)
    r.tell(id, 'delivered')
    // Typed, it is held no more either.
    r.to(PANE_QUEUED_MS)
    expect(await answered(became)).toBe(PENDING)
    r.tell(id, 'started')
    expect(await answered(became)).toStrictEqual({ end: 'reached', reason: undefined })
    expect(r.timers.size).toBe(0)
  })

  it('refused minutes after it was held: whoever follows it hears that, with the core\'s reason', async () => {
    const r = rig(), fate = vi.fn(), became = r.pane.deliver('h', 'Ship it.', seen(async () => 'working'), false, fate), id = r.id(1)
    r.queue(id)
    r.to(PANE_QUEUED_MS)
    expect(await answered(became)).toStrictEqual({ end: 'queued', reason: undefined })
    expect(fate).not.toHaveBeenCalled()
    r.to(180_000)
    r.tell(id, 'rejected', 'draft_open')
    expect(fate.mock.calls).toStrictEqual([['refused', 'draft_open']])
    expect(r.timers.size).toBe(0)
  })

  // The person began to type their answer as Chief came to give one: theirs went first, and Chief's came right behind it.
  describe('that may not wait', () => {
    const nowBy = (look: Parameters<PaneDelivery['deliver']>[2]) => { const r = rig(); return { r, became: r.pane.deliver('h', 'Ship it.', look, true) } }
    const now = (state: Does) => nowBy(seen(state))

    it.each(['working', 'draft', 'waits', 'stopped', undefined] as const)('is not even handed over while its screen says %s', async (is) => {
      const { r, became } = now(async () => is)
      expect(await became).toStrictEqual({ end: 'refused', reason: 'not_resting' })
      expect(r.delivered).toStrictEqual([])
    })
    // They had sent "Cold, please." from a window: its screen still read at rest, and Chief's own answer was typed behind it.
    it('nor to one that rests while words are on their way to it', async () => {
      const { r, became } = nowBy(async () => ({ state: 'rests', coming: true }))
      expect(await became).toStrictEqual({ end: 'refused', reason: 'not_resting' })
      expect(r.delivered).toStrictEqual([])
    })
    it('and is not taken back for what is on its way once it was handed over: that is itself', async () => {
      let coming = false
      const { r, became } = nowBy(async () => ({ state: 'rests', ...(coming && { coming: true }) }))
      await vi.waitFor(() => expect(r.delivered).toHaveLength(1))
      coming = true
      r.queue(r.id(1))
      r.to(PANE_QUEUED_MS)
      expect(await answered(became)).toBe(PENDING)
      expect(r.cancels).toStrictEqual([])
      r.tell(r.id(1), 'started')
      expect(await became).toMatchObject({ end: 'reached' })
    })
    it('nor while nobody can say', async () => {
      const { r, became } = now(async () => { throw new Error('gone') })
      expect(await became).toMatchObject({ end: 'refused' })
      expect(r.delivered).toStrictEqual([])
    })
    it('is taken back as soon as the core holds it for a draft or a turn that began meanwhile', async () => {
      let is: 'rests' | 'draft' = 'rests'
      const { r, became } = now(async () => is)
      await vi.waitFor(() => expect(r.delivered).toHaveLength(1))
      is = 'draft'
      r.queue(r.id(1))
      r.to(1)
      await vi.waitFor(() => expect(r.cancels.map(([id]) => id)).toStrictEqual([r.id(1)]))
      expect(await answered(became)).toBe(PENDING)
      r.tell(r.id(1), 'rejected', 'cancelled')
      expect(await became).toStrictEqual({ end: 'refused', reason: 'cancelled' })
    })
    it('goes where the agent rests on, and where it was typed before it could be taken back', async () => {
      const { r, became } = now(async () => 'rests')
      await vi.waitFor(() => expect(r.delivered).toHaveLength(1))
      r.queue(r.id(1))
      r.to(1)
      expect(await answered(became)).toBe(PENDING)
      expect(r.cancels).toStrictEqual([])
      r.tell(r.id(1), 'delivered')
      r.tell(r.id(1), 'started')
      expect(await became).toMatchObject({ end: 'reached' })
    })
  })

  it('typed, and no turn starts in some seconds: nobody knows', async () => {
    const { r, became, id } = began()
    r.to(20_000)
    r.tell(id, 'delivered')
    r.to(20_000 + PANE_TAKEN_MS - 1)
    expect(await answered(became)).toBe(PENDING)
    r.to(20_000 + PANE_TAKEN_MS)
    expect(await answered(became)).toStrictEqual({ end: 'unknown', reason: undefined })
    // Its turn may start later still: that changes nothing that was said.
    r.tell(id, 'started')
    expect(r.logs).toStrictEqual(['[device] pane words · unknown'])
    expect(r.timers.size).toBe(0)
  })

  // On a loaded Mac the paste took 3.2 s, and Chief said of an agent at rest that it was busy.
  it('waits, and is not held, while an agent at rest is typed into for longer than that takes', async () => {
    let now: 'working' | 'rests' = 'rests'
    const state = vi.fn(async () => now)
    const { r, became, id } = began(state)
    r.queue(id)
    for (const at of [1, 2]) {
      r.to(at * PANE_QUEUED_MS)
      expect(await answered(became)).toBe(PENDING)
    }
    r.tell(id, 'delivered')
    r.tell(id, 'started')
    expect(await answered(became)).toMatchObject({ end: 'reached' })
    expect(state).toHaveBeenCalledTimes(2)
    // One that begins to work meanwhile holds them.
    const later = began(state)
    later.r.queue(later.id)
    later.r.to(PANE_QUEUED_MS)
    expect(await answered(later.became)).toBe(PENDING)
    now = 'working'
    later.r.to(2 * PANE_QUEUED_MS)
    expect(await answered(later.became)).toMatchObject({ end: 'queued' })
    // One answered while it was asked is answered once.
    const both = began(async () => 'rests')
    both.r.queue(both.id)
    both.r.to(PANE_QUEUED_MS)
    both.r.tell(both.id, 'rejected', 'draft_open')
    expect(await answered(both.became)).toMatchObject({ end: 'refused' })
    expect(both.r.logs).toHaveLength(1)
    expect(both.r.timers.size).toBe(0)
  })

  // As Harness had started again, an agent in the middle of its turn read as neither: Chief waited 40 s, and said that it did
  // not know whether the words had arrived.
  it.each<[string, Does]>([
    ['it waits for an answer', async () => 'waits'], ['its screen cannot be read', async () => undefined], ['it cannot be asked', async () => { throw new Error('no link') }],
  ])('is held at once where %s: only an agent known to rest is waited on', async (_name, state) => {
    const { r, became, id } = began(state)
    r.queue(id)
    r.to(PANE_QUEUED_MS)
    expect(await answered(became)).toMatchObject({ end: 'queued' })
  })

  // They may be these words, half typed; words that stand there still are a person's, which hold these.
  it('words in its box are waited on once, and then hold it', async () => {
    const { r, became, id } = began(async () => 'draft')
    r.queue(id)
    r.to(PANE_QUEUED_MS)
    expect(await answered(became)).toBe(PENDING)
    r.to(2 * PANE_QUEUED_MS)
    expect(await answered(became)).toMatchObject({ end: 'queued' })
  })

  it('typed into a running turn is that turn\'s follow-up, taken; held and refused are said so, with the core\'s reason', async () => {
    const taken = began()
    taken.r.tell(taken.id, 'unknown', TYPED_MID_TURN)
    expect(await answered(taken.became)).toMatchObject({ end: 'reached' })
    const held = began()
    held.r.queue(held.id)
    held.r.to(PANE_QUEUED_MS)
    expect(await answered(held.became)).toMatchObject({ end: 'queued' })
    const refused = began()
    refused.r.tell(refused.id, 'rejected', 'question_open')
    expect(await answered(refused.became)).toStrictEqual({ end: 'refused', reason: 'question_open' })
  })

  it('a deliver that throws is the caller\'s', async () => {
    const r = rig()
    r.onDeliver = () => { throw new Error('no link') }
    await expect(r.pane.deliver('h', 'Ship it.', seen(async () => 'working'))).rejects.toThrow('no link')
    expect(r.timers.size).toBe(0)
  })
})
