import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView, CoreApi, TurnDelivery } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { BOX_NOT_EMPTY, SessionInputController, TYPED_MID_TURN } from '../lib/sessionInput.js'
import type { TerminalActionResult } from '../lib/terminalTypes.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import type { SendOutcome } from './cableSession.js'
import { PANE_QUEUED_MS, PANE_WAIT_MS, PaneDelivery, paneAgent } from './paneDelivery.js'

const REACHED: SendOutcome = { ok: true }
/** Held by the core, which types it once it can: ok, so the card goes, and said queued. */
const QUEUED: SendOutcome = { ok: true, queued: true }
const NOT_SENT: SendOutcome = { ok: false, message: 'Not sent. Try again.' }
const NO_ANSWER: SendOutcome = { ok: false, message: 'docs did not answer.' }
const PENDING = 'pending'

/** What a send answered by the time the microtasks and timers already due have run, or `pending`. */
const answered = (answer: Promise<SendOutcome>): Promise<SendOutcome | typeof PENDING> =>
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
    ['question_open', 'Not sent: docs is asking a question. Answer it on your computer.'],
    ['permission_open', 'Not sent: docs is asking for permission. Answer it on your computer.'],
    ...['menu_open', 'rewind_picker_open', 'transcript_open', 'search_open', 'trust_open', 'update_prompt_open',
      'model_prompt_open', 'sign_in_open', 'popup_open', 'prompt_hidden']
      .map((hold): [string, string] => [hold, 'Not sent: docs has a screen open. Finish it on your computer.']),
  ])('rejected for a screen open in its pane (%s) says what waits there', async (reason, message) => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'rejected', reason)
    expect(await answered(answer)).toStrictEqual({ ok: false, message })
    expect(r.logs).toStrictEqual(['[device] pane words · refused'])
  })

  // Typed, its Enter withheld: a screen opened between the two (lib/messageHolds.ts `messageWithheldText`), and the words
  // wait in the agent's prompt box, which a press again cannot pass: the core types into no box with words in it (#5324).
  it('rejected with its Enter withheld says the words wait in its prompt', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'rejected', 'enter_withheld')
    expect(await answered(answer)).toStrictEqual({ ok: false, message: 'Not sent: your words wait in docs\'s prompt. Send them on your computer.' })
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
    const controller = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
      getSession: () => agentRow(engine), validateRuntime: async () => true,
      inject: async (_target, text, delivery) => {
        if (delivery && now < draftFor) return DRAFT
        typed.push(text)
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
