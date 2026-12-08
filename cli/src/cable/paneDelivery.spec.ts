import { describe, expect, it } from 'vitest'
import type { AgentView, CoreApi, TurnDelivery } from '../core/api.js'
import { TYPED_MID_TURN } from '../lib/sessionInput.js'
import type { SendOutcome } from './cableSession.js'
import { PANE_QUEUED_MS, PANE_WAIT_MS, PaneDelivery, paneAgent } from './paneDelivery.js'

const REACHED: SendOutcome = { ok: true }
const BUSY: SendOutcome = { ok: false, message: 'docs is busy. Say it when it is done.' }
const NOT_SENT: SendOutcome = { ok: false, message: 'Not sent. Try again.' }
const NO_ANSWER: SendOutcome = { ok: false, message: 'docs did not answer.' }
const PENDING = 'pending'

/** What a send answered by the time the microtasks and timers already due have run, or `pending`. */
const answered = (answer: Promise<SendOutcome>): Promise<SendOutcome | typeof PENDING> =>
  Promise.race([answer, new Promise<typeof PENDING>((resolve) => setImmediate(() => resolve(PENDING)))])

/** The core's delivery members as a test drives them, on a clock it moves by hand. [inProcess]: the core runs in this
 *  process, so `cancelDelivery` says whether it took the delivery back and tells `rejected` `cancelled` before it returns,
 *  as core/deliveries.ts does there; out of it the answer is always false and the event comes later (services/turnsLink.ts). */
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
    /** The pane takes [deliveryId] off the queue and starts writing it: nothing is said until it is written. A delivery a
     *  person's draft holds is written this way each second, as the core reads the pane again. */
    write(deliveryId: string): void { queued.delete(deliveryId) },
    /** That read found the draft still in the box: [deliveryId] waits again untyped, for its cancel to take back. */
    hold(deliveryId: string): void { queued.add(deliveryId) },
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

  it('queued changes nothing', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(1_000)
    expect(await answered(answer)).toBe(PENDING)
    expect(r.logs).toStrictEqual([])
  })

  it('still queued at 20 s is taken back, and the core\'s taking back answers busy', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(PANE_QUEUED_MS - 1)
    expect(r.cancels).toStrictEqual([])
    r.to(PANE_QUEUED_MS)
    expect(r.cancels).toStrictEqual([[r.id(1), PANE_QUEUED_MS]])
    expect(await answered(answer)).toBe(PENDING)
    // From the devices' own process the core is asked, and says it took the delivery back later, on the same link.
    r.tell(r.id(1), 'rejected', 'cancelled')
    expect(await answered(answer)).toStrictEqual(BUSY)
    expect(r.logs).toStrictEqual(['[device] pane words · busy'])
  })

  it('a core in this process that takes it back at 20 s, saying so before its cancel returns, answers busy', async () => {
    const r = rig(true)
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(PANE_QUEUED_MS)
    expect(await answered(answer)).toStrictEqual(BUSY)
    expect(r.timers.size).toBe(0)
  })

  it.each([[false], [true]])('taken back at 20 s but already being written: delivered at 30 s is reached (core in this process: %s)', async (inProcess) => {
    const r = rig(inProcess)
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    // The pane takes it off the queue as the 20 s come: the core's cancel finds nothing to take back, and says nothing.
    r.write(r.id(1))
    r.to(PANE_QUEUED_MS)
    expect(r.cancels).toStrictEqual([[r.id(1), PANE_QUEUED_MS]])
    r.to(30_000)
    expect(await answered(answer)).toBe(PENDING)
    r.tell(r.id(1), 'delivered')
    expect(await answered(answer)).toStrictEqual(REACHED)
    expect(r.logs).toStrictEqual(['[device] pane words · reached'])
    // Asked again while nothing was heard, refused each time, as one being written is never taken back; none once reached.
    const asked = r.cancels.length
    r.to(PANE_WAIT_MS * 3)
    expect(r.cancels.length).toBe(asked)
  })

  // A delivery a person's draft holds (#4843) waits untyped for an empty box, and the core reads the pane again each second
  // (lib/sessionInput.ts PANE_RETRY_MS): a take-back that lands during a read is refused, and says nothing. Asked once, the
  // words stayed on their way past the 65 s, the dial said its agent did not answer and kept the card, and once the
  // person cleared the draft they were typed: a press again sent them twice.
  it('a take-back the core refused during its read of a pane a draft holds is asked again until it takes it: busy, never typed later', async () => {
    const r = rig(true)
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.write(r.id(1))
    r.to(PANE_QUEUED_MS)
    expect(r.cancels).toStrictEqual([[r.id(1), PANE_QUEUED_MS]])
    expect(await answered(answer)).toBe(PENDING)
    r.hold(r.id(1))
    r.to(PANE_WAIT_MS - 1)
    expect(await answered(answer)).toStrictEqual(BUSY)
    expect(r.cancels).toHaveLength(2)
    expect(r.logs).toStrictEqual(['[device] pane words · busy'])
    expect(r.timers.size).toBe(0)
  })

  it('from the devices\' own process, a take-back the core said nothing of is asked again until it says it took it back', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.queue(r.id(1))
    r.to(PANE_QUEUED_MS)
    r.to(PANE_WAIT_MS - 1)
    expect(r.cancels.length).toBeGreaterThan(1)
    expect(r.cancels.every(([deliveryId, at]) => deliveryId === r.id(1) && at >= PANE_QUEUED_MS && at < PANE_WAIT_MS)).toBe(true)
    r.tell(r.id(1), 'rejected', 'cancelled')
    expect(await answered(answer)).toStrictEqual(BUSY)
    expect(r.timers.size).toBe(0)
  })

  it('a rejected that is not its own taking back is not sent, before the 20 s and after them', async () => {
    const r = rig()
    const early = r.pane.send('h', 'yes', 'docs')
    r.tell(r.id(1), 'rejected', 'cancelled')
    expect(await answered(early)).toStrictEqual(NOT_SENT)
    const late = r.pane.send('h', 'yes', 'docs')
    r.to(PANE_QUEUED_MS)
    r.tell(r.id(2), 'rejected', 'agent_gone')
    expect(await answered(late)).toStrictEqual(NOT_SENT)
  })

  it('nothing settled by 65 s did not answer, nothing more is taken back, and a late delivered changes nothing', async () => {
    const r = rig()
    const answer = r.pane.send('h', 'yes', 'docs')
    r.to(PANE_WAIT_MS - 1)
    expect(await answered(answer)).toBe(PENDING)
    r.to(PANE_WAIT_MS)
    expect(await answered(answer)).toStrictEqual(NO_ANSWER)
    expect(r.cancels[0]).toStrictEqual([r.id(1), PANE_QUEUED_MS])
    const asked = r.cancels.length
    r.to(PANE_WAIT_MS * 3)
    expect(r.cancels.length).toBe(asked)
    r.tell(r.id(1), 'delivered')
    expect(r.logs).toStrictEqual(['[device] pane words · unknown'])
    expect(r.timers.size).toBe(0)
  })

  it.each(['queue_full', 'no_core'])('rejected for another reason (%s) is not sent', async (reason) => {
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
