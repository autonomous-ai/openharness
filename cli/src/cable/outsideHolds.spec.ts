// Words to a busy agent outside a Harness pane, held in memory and typed once at its prompt (#5177).
import { describe, expect, it, vi } from 'vitest'

import { HOLD_MS, HOLDS_PER_AGENT, HOLDS_PER_DEVICE, OutsideHolds, type DeviceTell, type OutsideHoldsDeps } from './outsideHolds.js'
import type { HostAgent, HostSource, SendKind, SendResult } from './hosts/types.js'
import { hostDisplayName } from './hosts/hostDetect.js'
import { toastText } from './toastLine.js'

const NOW = 1_800_000_000_000
const BUSY = 'api is busy. Say it when it is done.'
/** A host adapter's own refusal, long and odd: never a device's words nor the log's (#5364). */
const OUTSIDE = 'ADAPTER-WORDS-5364 <img src=x onerror=alert(1)> sk-live-abc123 "q"\n    at type (/srv/x.js:42:13)\n'
  .repeat(30).slice(0, 2000)

/** The families of sources that refuse a busy agent: the observed one (Orca and terminal tabs), Herdr's app, herdr, cmux
 *  and opencode. Each fake goes from working to its prompt and tells it by its onChange, as the real ones do. */
const FAMILIES = ['observed', 'herdr-app', 'herdr', 'cmux', 'opencode'] as const

function fakeSource(id: string, over: Partial<HostAgent> = {}) {
  const listeners = new Set<() => void>()
  let agent: HostAgent | undefined = { id: 'a1', engine: 'claude', sessionId: 's1', name: 'api', host: id, app: id,
    state: 'working', lastActivityAt: 0, unseenDone: false, ...over }
  const typed: Array<[text: string, what: SendKind | undefined]> = []
  /** A send to answer by hand, when set: the next send waits for it. */
  let gate: Promise<void> | undefined
  /** The source's own answer for the next send, in place of its checks. */
  const answers: SendResult[] = []
  const send = vi.fn(async (to: HostAgent, text: string, what?: SendKind): Promise<SendResult> => {
    if (gate) await gate
    const given = answers.shift()
    if (given) return given
    // The source's own checks: the same session, then its state.
    if (!agent || agent.id !== to.id || agent.sessionId !== to.sessionId) return { ok: false, reason: 'api did not answer.' }
    if (agent.state === 'needs-you') return { ok: false, reason: `api is waiting for your answer in ${id}.` }
    if (agent.state === 'working') return { ok: false, reason: BUSY, busy: true }
    typed.push([text, what])
    return { ok: true }
  })
  const source: HostSource = {
    id,
    list: () => agent ? [{ ...agent }] : [],
    capabilities: () => ({ status: true, voice: true, focus: false, answer: false }),
    send,
    onChange: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const emit = () => { for (const listener of [...listeners]) listener() }
  return {
    source, send, typed, answers, listeners,
    agent: () => agent!,
    /** Its state, or another session in its place, told by a change. */
    set(change: Partial<HostAgent>) {
      agent = agent && { ...agent, ...change }
      emit()
    },
    gone() {
      agent = undefined
      emit()
    },
    emit,
    /** The next send waits until the returned function is called. */
    hold(): () => void {
      let open!: () => void
      gate = new Promise((resolve) => { open = resolve })
      return () => { gate = undefined; open() }
    },
  }
}

function rig(sending?: OutsideHoldsDeps['sending']) {
  const clock = { now: NOW }
  const armed: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
  const lines: string[] = []
  /** The sources that are on the device's list no more. */
  const unlisted = new Set<HostSource>()
  const holds = new OutsideHolds({
    isListed: (source) => !unlisted.has(source),
    now: () => clock.now,
    after: (ms, run) => {
      // Fired, it is no longer armed.
      const timer = { ms, run: () => { timer.cancelled = true; run() }, cancelled: false }
      armed.push(timer)
      return () => { timer.cancelled = true }
    },
    log: (line) => lines.push(line),
    sending,
  })
  const live = () => armed.filter((t) => !t.cancelled)
  /** The device's toasts, by device. */
  const said = new Map<string, string[]>()
  const tell = (device: string): DeviceTell => ({ device, say: (line) => said.set(device, [...said.get(device) ?? [], toastText(line)]) })
  return { holds, clock, armed, live, lines, unlisted, said, tell }
}

/** Lets the sends a change started answer. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

it('the limits are named', () => {
  expect([HOLDS_PER_AGENT, HOLDS_PER_DEVICE, HOLD_MS]).toEqual([1, 3, 10 * 60_000])
})

describe.each(FAMILIES)('%s: a busy agent\'s words', (family) => {
  it('are queued at once, typed nothing while it works, and sent once when its prompt shows', async () => {
    const r = rig()
    const s = fakeSource(family)
    expect(r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))).toEqual({ ok: true, queued: true })
    expect(r.said.get('d1')).toEqual(['Queued for api.'])
    expect(s.listeners.size).toBe(1)
    s.set({ lastActivityAt: 5 })
    s.set({ state: 'needs-you' })
    await settle()
    expect(s.send).not.toHaveBeenCalled()
    s.set({ state: 'idle' })
    await settle()
    expect(s.typed).toEqual([['run the tests', undefined]])
    expect(r.said.get('d1')).toEqual(['Queued for api.', 'Sent to api.'])
    // Gone before any later change, and nothing listens any more.
    expect(r.holds.has('a1')).toBe(false)
    expect(s.listeners.size).toBe(0)
    s.set({ state: 'done' })
    await settle()
    expect(s.send).toHaveBeenCalledTimes(1)
    expect(r.live()).toEqual([])
  })

  it('keep the id their device gave them, by which an agent takes them once', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, { ...r.tell('d1'), message: 'm-1' })
    s.answers.push({ ok: false, reason: BUSY, busy: true })
    s.set({ state: 'idle' })
    await settle()
    s.emit()
    await settle()
    expect(s.send.mock.calls.map((call) => (call as unknown[])[3])).toEqual(['m-1', 'm-1'])
  })

  it('a change while its send is under way sends nothing more', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', 'card', r.tell('d1'))
    const open = s.hold()
    s.set({ state: 'idle' })
    s.set({ lastActivityAt: 9 })
    s.emit()
    await settle()
    expect(s.send).toHaveBeenCalledTimes(1)
    open()
    await settle()
    s.emit()
    await settle()
    expect(s.typed).toEqual([['run the tests', 'card']])
    expect(s.send).toHaveBeenCalledTimes(1)
  })

  it('another session in its place drops them, tells the device, and types nothing', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    s.set({ sessionId: 's2', state: 'idle' })
    await settle()
    expect(s.send).not.toHaveBeenCalled()
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api is gone.')
    expect(r.holds.has('a1')).toBe(false)
    expect(s.listeners.size).toBe(0)
  })

  it('an agent gone from the list drops them, tells the device, and types nothing', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    s.gone()
    await settle()
    expect(s.send).not.toHaveBeenCalled()
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api is gone.')
  })

  it('a source that is on the list no more drops them, though its agent goes on', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    r.holds.listChanged()
    expect(r.holds.has('a1')).toBe(true)
    r.unlisted.add(s.source)
    r.holds.listChanged()
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api is gone.')
    expect(r.lines.at(-1)).toBe('cable: outside hold · dropped a1 · 13 chars · gone')
    expect([r.holds.has('a1'), s.listeners.size, r.live()]).toEqual([false, 0, []])
    s.set({ state: 'idle' })
    await settle()
    expect(s.send).not.toHaveBeenCalled()
  })

  it('a send under way as its source leaves the list is not tried again', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    const open = s.hold()
    s.answers.push({ ok: false, reason: BUSY, busy: true })
    s.set({ state: 'idle' })
    r.unlisted.add(s.source)
    r.holds.listChanged()
    expect(r.holds.has('a1')).toBe(true)
    open()
    await settle()
    s.emit()
    await settle()
    expect(s.send).toHaveBeenCalledTimes(1)
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api is gone.')
  })

  it('an agent whose session ended drops them too', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    s.set({ ended: true, state: 'idle' })
    await settle()
    expect(s.send).not.toHaveBeenCalled()
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api is gone.')
  })

  it('expire by the one timer, armed for the earliest, with no sleep', async () => {
    const r = rig()
    const s = fakeSource(family)
    const other = fakeSource(family, { id: 'a2', sessionId: 's9', name: 'web' })
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    r.clock.now += 1_000
    r.holds.hold({ agent: other.agent(), source: other.source }, 'deploy', undefined, r.tell('d1'))
    expect(r.live().map((t) => t.ms)).toEqual([HOLD_MS])
    r.live()[0].run()
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api stayed busy.')
    expect(r.holds.has('a1')).toBe(false)
    expect(r.holds.has('a2')).toBe(true)
    // Then the next, and only it.
    expect(r.live()).toHaveLength(1)
    r.clock.now = NOW + HOLD_MS
    r.live()[0].run()
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: web stayed busy.')
    expect(r.live()).toEqual([])
    s.set({ state: 'idle' })
    other.set({ state: 'idle' })
    await settle()
    expect([s.send.mock.calls, other.send.mock.calls]).toEqual([[], []])
  })

  it('newer words to it replace the held ones, and the older device is told', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    expect(r.holds.hold({ agent: s.agent(), source: s.source }, 'run the linter', undefined, r.tell('d2'))).toEqual({ ok: true, queued: true })
    expect(r.said.get('d1')?.at(-1)).toBe('Replaced by your newer words.')
    s.set({ state: 'idle' })
    await settle()
    expect(s.typed).toEqual([['run the linter', undefined]])
    expect(r.said.get('d2')?.at(-1)).toBe('Sent to api.')
  })

  it('a retry of the same words joins them, and they are sent once', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', 'card', r.tell('d1'))
    expect(r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', 'card', r.tell('d1'))).toEqual({ ok: true, queued: true })
    expect(r.said.get('d1')).not.toContain('Replaced by your newer words.')
    s.set({ state: 'idle' })
    await settle()
    expect(s.typed).toEqual([['run the tests', 'card']])
  })

  it('a device holding its share is refused', () => {
    const r = rig()
    const sources = [0, 1, 2, 3].map((n) => fakeSource(family, { id: `a${n}`, sessionId: `s${n}` }))
    for (const s of sources.slice(0, HOLDS_PER_DEVICE)) {
      expect(r.holds.hold({ agent: s.agent(), source: s.source }, 'go', undefined, r.tell('d1'))).toEqual({ ok: true, queued: true })
    }
    const last = sources[HOLDS_PER_DEVICE]
    expect(r.holds.hold({ agent: last.agent(), source: last.source }, 'go', undefined, r.tell('d1')))
      .toEqual({ ok: false, machine: '', reason: '3 answers are waiting already.', message: '3 answers are waiting already.' })
    expect(r.holds.has(last.agent().id)).toBe(false)
    // Another device has a share of its own.
    expect(r.holds.hold({ agent: last.agent(), source: last.source }, 'go', undefined, r.tell('d2'))).toEqual({ ok: true, queued: true })
  })

  it('still busy at its prompt keeps them; any other refusal drops them and says why', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    s.answers.push({ ok: false, reason: BUSY, busy: true })
    s.set({ state: 'idle' })
    await settle()
    expect(r.holds.has('a1')).toBe(true)
    s.answers.push({ ok: false, reason: 'Too long. Say it shorter.' })
    s.emit()
    await settle()
    expect(r.holds.has('a1')).toBe(false)
    expect(r.said.get('d1')?.at(-1)).toBe(`Not sent: ${hostDisplayName(family)} refused it.`)
    expect(s.typed).toEqual([])
  })

  it('an adapter\'s own refusal is never its words: the device hears its app refused, the log only that (#5364)', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    s.answers.push({ ok: false, reason: OUTSIDE })
    s.set({ state: 'idle' })
    await settle()
    expect(r.said.get('d1')).toEqual(['Queued for api.', `Not sent: ${hostDisplayName(family)} refused it.`])
    expect(r.lines.at(-1)).toBe('cable: outside hold · dropped a1 · 13 chars · refused')
    expect(JSON.stringify([...r.said, r.lines])).not.toContain('ADAPTER-WORDS-5364')
  })

  it('a long name is cut to 11 characters, an emoji at the cut kept whole (#5364)', () => {
    const r = rig()
    const s = fakeSource(family, { name: `${'n'.repeat(10)}😀😀 and more` })
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    expect(r.said.get('d1')).toEqual([`Queued for ${'n'.repeat(10)}😀….`])
  })

  it('a send that throws is never tried again', async () => {
    const r = rig()
    const s = fakeSource(family)
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    s.send.mockRejectedValueOnce(new Error(OUTSIDE))
    s.set({ state: 'idle' })
    await settle()
    s.emit()
    await settle()
    expect(s.send).toHaveBeenCalledTimes(1)
    expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api did not answer.')
    expect(JSON.stringify([...r.said, r.lines])).not.toContain('ADAPTER-WORDS-5364')
  })

  it('held with no device, under the device \'\'', async () => {
    const r = rig()
    const s = fakeSource(family)
    expect(r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined)).toEqual({ ok: true, queued: true })
    s.set({ state: 'idle' })
    await settle()
    expect(s.typed).toEqual([['run the tests', undefined]])
  })
})

it('words replaced while their send is under way: the device hears what came of them, and the newer go next', async () => {
  const r = rig()
  const s = fakeSource('herdr')
  r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
  const open = s.hold()
  s.set({ state: 'idle' })
  r.holds.hold({ agent: s.agent(), source: s.source }, 'run the linter', undefined, r.tell('d2'))
  // Typed by now, or not: said once its send answers.
  expect(r.said.get('d1')).toEqual(['Queued for api.'])
  s.answers.push({ ok: false, reason: BUSY, busy: true })
  open()
  await settle()
  expect(r.said.get('d1')?.at(-1)).toBe('Replaced by your newer words.')
  await settle()
  expect(s.typed).toEqual([['run the linter', undefined]])
  expect(s.send).toHaveBeenCalledTimes(2)
})

it('expiry while a send is under way waits for its answer', async () => {
  const r = rig()
  const s = fakeSource('cmux')
  r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
  const open = s.hold()
  s.set({ state: 'idle' })
  r.live()[0].run()
  expect(r.said.get('d1')).toEqual(['Queued for api.'])
  open()
  await settle()
  expect(r.said.get('d1')?.at(-1)).toBe('Sent to api.')
})

it('expiry while a send is under way that another refusal answers says that refusal, not busy', async () => {
  const r = rig()
  const s = fakeSource('herdr')
  r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
  const open = s.hold()
  s.set({ state: 'idle' })
  r.live()[0].run()
  s.answers.push({ ok: false, reason: 'api is waiting for your answer in herdr.' })
  open()
  await settle()
  expect(r.said.get('d1')?.at(-1)).toBe('Not sent: herdr refused it.')
  expect([r.holds.has('a1'), s.listeners.size, r.live()]).toEqual([false, 0, []])
})

it('expiry while a send is under way that is still busy says so', async () => {
  const r = rig()
  const s = fakeSource('herdr')
  r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
  const open = s.hold()
  s.set({ state: 'idle' })
  r.live()[0].run()
  s.answers.push({ ok: false, reason: BUSY, busy: true })
  open()
  await settle()
  expect(r.said.get('d1')?.at(-1)).toBe('Not sent: api stayed busy.')
  expect([r.holds.has('a1'), s.listeners.size, r.live()]).toEqual([false, 0, []])
})

// A source tells its listeners unguarded (observed.ts emit), and a held send's answer is awaited by no one: a throw out of
// either would stop the source's other listeners, or end the devices process as an unhandled rejection (lib/log.ts
// exitOnFatal).
describe('a throw', () => {
  it('while a change is told stops in the holds: the source\'s other listeners hear it, and the log names its kind', () => {
    const r = rig()
    const s = fakeSource('observed')
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
    const after = vi.fn()
    s.listeners.add(after)
    const list = s.source.list
    s.source.list = () => { throw new Error('the list') }
    expect(() => s.set({ state: 'idle' })).not.toThrow()
    expect(after).toHaveBeenCalledOnce()
    expect(r.lines.at(-1)).toBe('cable: outside hold · failed · Error')
    // The hold waits for the next change.
    s.source.list = list
    expect(r.holds.has('a1')).toBe(true)
  })

  it('from a device told what came of its words leaves nothing behind', async () => {
    const r = rig()
    const s = fakeSource('cmux')
    const tell: DeviceTell = { device: 'd1', say: (line) => { if (line.kind === 'sent') throw new Error('the port') } }
    r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, tell)
    s.set({ state: 'idle' })
    await settle()
    expect(s.typed).toEqual([['run the tests', undefined]])
    expect([r.holds.has('a1'), s.listeners.size, r.live()]).toEqual([false, 0, []])
    expect(r.lines.at(-1)).toBe('cable: outside hold · failed · Error')
  })

  // The mark is the observed source's, by the core's wiring: its throw neither stops the words nor leaves them under way,
  // where they would never be sent, never expire, and take every newer word to that agent with them.
  for (const at of ['start', 'end'] as const) {
    it(`from the mark of words on their way, at its ${at}, still sends once and leaves nothing behind`, async () => {
      const r = rig(() => {
        if (at === 'start') throw new Error('the mark')
        return () => { throw new Error('the mark') }
      })
      const s = fakeSource('cmux')
      r.holds.hold({ agent: s.agent(), source: s.source }, 'run the tests', undefined, r.tell('d1'))
      s.set({ state: 'idle' })
      await settle()
      expect(s.typed).toEqual([['run the tests', undefined]])
      expect(r.said.get('d1')?.at(-1)).toBe('Sent to api.')
      expect([r.holds.has('a1'), s.listeners.size, r.live()]).toEqual([false, 0, []])
      expect(r.lines).toContain('cable: outside hold · failed · Error')
    })
  }
})

it('the log gives ids, lengths and outcomes, never the words', async () => {
  const r = rig()
  const s = fakeSource('opencode')
  const t = fakeSource('opencode', { id: 'a2', sessionId: 's2' })
  r.holds.hold({ agent: s.agent(), source: s.source }, 'secret plan one', undefined, r.tell('d1'))
  r.holds.hold({ agent: s.agent(), source: s.source }, 'secret plan two', undefined, r.tell('d1'))
  r.holds.hold({ agent: t.agent(), source: t.source }, 'secret plan three', undefined, r.tell('d1'))
  s.set({ state: 'idle' })
  t.gone()
  await settle()
  expect(r.lines).toEqual([
    'cable: outside hold · held a1 · 15 chars · queued',
    'cable: outside hold · replaced a1 · 15 chars',
    'cable: outside hold · held a1 · 15 chars · queued',
    'cable: outside hold · held a2 · 17 chars · queued',
    'cable: outside hold · dropped a2 · 17 chars · gone',
    'cable: outside hold · sent a1 · 15 chars · ok',
  ])
  expect(r.lines.join('\n')).not.toContain('secret')
})
