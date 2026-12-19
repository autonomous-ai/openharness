import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../lib/registry.js'
import { LEFT_IN_BOX, LEFT_UNSURE } from '../lib/sessionInput.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { terminalEnterWithheld, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { createInput, messageWriter, type InputDeps } from './input.js'
import { LeftInBox } from './leftInBox.js'

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed', value: undefined } as never
const rule = '─'.repeat(60)
const screens = {
  claude: (...rows: string[]) => ['● Done.', '', rule, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  ? for shortcuts'].join('\n'),
  codex: (...rows: string[]) => ['• Done.', '', rule, `\u001b[1m›\u001b[22m ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  gpt-5.2 default · ~/work'].join('\n'),
}
const permission = ['● Bash(rm x)', '', rule, ' Bash command', '', '   rm x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n')

/** An agent whose box is what is typed into it: an Enter sends it, as an engine's does. */
function agent(engine: 'claude' | 'codex') {
  const t = { box: '', dialog: null as string | null, readable: true, sent: [] as string[], keys: [] as string[],
    session: { agentId: 'a1', engine, sessionId: 's1', boundAt: 1, processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [] } as unknown as RegisteredSession,
    enterLease: true, deaf: false, leased: undefined as (() => void) | undefined }
  const press = (): void => { if (t.deaf) return; if (t.box) t.sent.push(t.box); t.box = '' }
  const deps = {
    readScreen: readInlineScreen, submission: inlineSubmission, resolve: () => t.session,
    terminal: {
      validateTerminal: async () => true,
      captureTerminal: async () => !t.readable ? null : t.dialog ?? screens[engine](...t.box.split('\n')),
      keyTerminalAction: async (_id: string, key: string, allowed?: () => boolean): Promise<TerminalActionResult> => {
        // The pane's lease is waited for, then [allowed] is asked, as terminals/control.ts does.
        if (key === 'Enter') t.leased?.()
        if (!t.enterLease || allowed?.() === false) return { state: 'failed', dispatch: 'not_started', reason: 'lease' } as never
        t.keys.push(key); if (key === 'Enter') press(); return ok
      },
      submitTerminalAction: async (_id: string, text: string, options?: SubmitOptions): Promise<TerminalActionResult> => {
        t.box += text
        during?.()
        const why = await options?.beforeEnter?.()
        if (why) return terminalEnterWithheld(why)
        press(); return ok
      },
    },
  }
  let during: (() => void) | undefined
  const left = new LeftInBox(deps as never)
  const write = messageWriter(deps as never, left)
  return { t, left, write, deps, whileTyping: (run?: () => void) => { during = run } }
}

describe.each(['claude', 'codex'] as const)('%s: words left in the box (#5716)', (engine) => {
  const leave = async (text = 'the first ask') => {
    vi.useFakeTimers()
    try {
      const a = agent(engine)
      a.whileTyping(() => { a.t.readable = false })
      const written = a.write('a1', text)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await written).toMatchObject({ reason: 'enter_withheld:screen_unreadable' })
      a.whileTyping()
      expect(a.t).toMatchObject({ box: text, sent: [] })
      return a
    } finally { vi.useRealTimers() }
  }

  it('waits while the screen cannot be read, then is sent once, alone, before the next message', async () => {
    const a = await leave()
    expect(await a.write('a1', 'the second ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_IN_BOX })
    expect(a.t).toMatchObject({ box: 'the first ask', sent: [], keys: [] })
    a.t.readable = true
    // Its Enter pressed, the next is asked for again, so that the box is read empty first.
    expect(await a.write('a1', 'the second ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_IN_BOX })
    expect(a.t).toMatchObject({ box: '', sent: ['the first ask'] })
    expect(await a.write('a1', 'the second ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['the first ask', 'the second ask'])
  })

  it('waits for a dialog to close, pressing nothing into it', async () => {
    const a = await leave()
    a.t.readable = true
    a.t.dialog = permission
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(a.t.keys).toEqual([])
    a.t.dialog = null
    expect(await a.left.look('a1')).toEqual({ end: 'sent', result: ok })
    expect(a.t).toMatchObject({ sent: ['the first ask'], keys: ['Enter'] })
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
    expect(a.t.keys).toEqual(['Enter'])
  })

  it('is the person\'s once they changed it: never sent, never cleared', async () => {
    const a = await leave()
    a.t.readable = true
    a.t.box = 'the first ask, and my own words'
    expect(await a.left.look('a1')).toEqual({ end: 'theirs' })
    expect(a.t).toMatchObject({ box: 'the first ask, and my own words', sent: [], keys: [] })
    expect(a.left.has('a1')).toBe(false)
  })

  it('leaves a draft that was there before the message as it stands', async () => {
    vi.useFakeTimers()
    const a = agent(engine)
    a.t.box = 'my own draft '
    a.whileTyping(() => { a.t.readable = false })
    const written = a.write('a1', 'the first ask')
    await vi.advanceTimersByTimeAsync(10_000)
    await written
    vi.useRealTimers()
    a.t.readable = true
    expect(await a.left.look('a1')).toEqual({ end: 'theirs' })
    expect(a.t).toMatchObject({ box: 'my own draft the first ask', sent: [], keys: [] })
  })

  it('is over once the person sent or cleared it', async () => {
    const a = await leave()
    a.t.readable = true
    a.t.box = ''
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
    expect(a.t.keys).toEqual([])
  })

  it('is never sent behind a Stop, and what comes next waits until it is gone', async () => {
    const a = await leave()
    a.t.readable = true
    a.left.stop('a1')
    expect(await a.write('a1', 'the second ask')).toMatchObject({ reason: LEFT_UNSURE })
    expect(a.t).toMatchObject({ box: 'the first ask', keys: [] })
    a.t.box = ''
    expect(await a.write('a1', 'the second ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['the second ask'])
  })

  it('is lost with its process, and asked again without its pane\'s lease', async () => {
    const a = await leave()
    a.t.readable = true
    a.t.enterLease = false
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    a.t.session = { ...a.t.session, processIdentity: { pid: 2, startMarker: 'two' } } as RegisteredSession
    expect(await a.left.look('a1')).toEqual({ end: 'lost' })
  })

  it('given up after its Enter, is sent first; the same text sent again is sent once', async () => {
    const a = agent(engine)
    a.t.box = 'the first ask'
    a.left.keep('a1', 'the first ask')
    expect(await a.write('a1', 'the first ask')).toEqual(ok)
    expect(a.t).toMatchObject({ box: '', sent: ['the first ask'] })
    a.t.box = 'another'
    a.left.keep('a1', 'another')
    expect(await a.write('a1', 'the next ask')).toMatchObject({ reason: LEFT_IN_BOX })
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['the first ask', 'another', 'the next ask'])
  })

  it('waits while nothing reads its box, and while the engine folds it past proof', async () => {
    const a = await leave()
    a.t.readable = true
    const read = vi.spyOn(inlineSubmission, 'read')
    read.mockRejectedValueOnce(new Error('worker down')).mockResolvedValueOnce(null)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    read.mockResolvedValueOnce({ draft: false, composer: true, nativeDraft: 'clear', box: 'maybe' })
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    // Its agent forgotten while the box was read: nothing is pressed.
    read.mockImplementationOnce(async () => { a.left.forget('a1'); return { draft: true, composer: true, nativeDraft: 'pending', box: 'own' } })
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
    read.mockRestore()
    expect(a.t.keys).toEqual([])
  })

  it('is lost with its agent', async () => {
    const a = await leave()
    a.t.session = undefined as never
    expect(await a.left.look('a1')).toEqual({ end: 'lost' })
    a.left.stop('a1')
    a.left.keep('a1', 'nobody is there')
    expect(a.left.has('a1')).toBe(false)
  })

  it('gets no Enter for a Stop that came while the Enter waited for the pane', async () => {
    const a = await leave()
    a.t.readable = true
    a.t.leased = () => { a.left.stop('a1') }
    await a.left.look('a1')
    expect(a.t).toMatchObject({ box: 'the first ask', sent: [], keys: [] })
    a.t.leased = undefined
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
  })

  it('a message stopped while it is typed gets no Enter, its screen read or not, and one typed after the Stop does', async () => {
    const a = agent(engine)
    a.left.stop('a1')
    a.whileTyping(() => { a.left.stop('a1') })
    expect(await a.write('a1', 'stopped')).toMatchObject({ reason: 'enter_withheld:stopped' })
    expect(a.left.stopped('a1')).toBe(true)
    expect(a.t).toMatchObject({ box: 'stopped', sent: [], keys: [] })
    // The Stop's key cleared the box, as it does with no dialog open.
    a.t.box = ''
    a.whileTyping()
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['the next ask'])
  })

  it('logs each wait once, by its kind and never its text', async () => {
    const a = await leave('words nobody may log')
    const said: string[] = []
    const spies = (['log', 'warn'] as const).map((name) => vi.spyOn(console, name).mockImplementation((line: string) => { said.push(line) }))
    for (let i = 0; i < 5; i++) await a.left.look('a1')
    a.t.readable = true
    await a.left.look('a1')
    spies.forEach((spy) => spy.mockRestore())
    expect(said.map((line) => line.replace(/^.*left in box/, 'left in box'))).toEqual(['left in box · waits · screen_unreadable', 'left in box · sent'])
  })
})

it('keeps nothing for an engine whose box is not read', () => {
  const left = new LeftInBox({ submission: inlineSubmission } as never)
  left.typed({ agentId: 'a1', engine: 'gemini' } as never, 'words')
  expect(left.has('a1')).toBe(false)
})

/** Both routes over one memory, as the core builds them: the person's messages and the dial's. */
describe('the two routes into one box', () => {
  const build = () => {
    const a = agent('codex')
    const said: string[] = [], events: string[] = []
    const { input, deviceInput } = createInput({ ...a.deps, terminal: { ...a.deps.terminal, pinTerminalControl: () => () => {} },
      byAgent: () => a.t.session, deliveries: { settled: () => {}, canWrite: () => true }, agentIdFor: (id: string) => id, emit: () => {}, openTurn: async () => [],
      device: () => ({ delivery: (e: { deliveryId: string; state: string }) => { events.push(`${e.deliveryId} ${e.state}`) }, inputDispatched: () => {}, inputStatus: () => {}, agentGone: () => {} }),
      clients: { send: (f: { payload: { message: string } }) => { said.push(f.payload.message) }, sendCommander: () => {} },
    } as unknown as InputDeps)
    return { ...a, input, deviceInput, said, events }
  }
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('a person\'s message left there is sent before the dial\'s, each alone', async () => {
    const r = build()
    r.whileTyping(() => { r.t.readable = false })
    r.input.submit('a1', 'from the app')
    await pass(5_000)
    r.whileTyping()
    r.deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(3_000)
    expect(r.t).toMatchObject({ box: 'from the app', sent: [] })
    r.t.readable = true
    await pass(2_000)
    expect(r.t.sent).toEqual(['from the app'])
    // The engine took it up; the dial's goes in after it.
    r.input.onTurnStarted('a1', 'from the app')
    await pass(5_000)
    expect(r.t.sent).toEqual(['from the app', 'from the dial'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('the dial\'s left there is sent before a person\'s, each alone', async () => {
    const r = build()
    r.whileTyping(() => { r.t.readable = false })
    r.deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(5_000)
    r.whileTyping()
    r.input.submit('a1', 'from the app')
    await pass(3_000)
    expect(r.t).toMatchObject({ box: 'from the dial', sent: [] })
    r.t.readable = true
    await pass(5_000)
    expect(r.t.sent).toEqual(['from the dial', 'from the app'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a Stop ends the dial\'s too, and nothing is sent behind it', async () => {
    const r = build()
    r.whileTyping(() => { r.t.readable = false })
    r.deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(5_000)
    r.whileTyping()
    r.input.cancel('a1')
    r.t.readable = true
    await pass(5_000)
    expect(r.t).toMatchObject({ box: 'from the dial', sent: [] })
    expect(r.events.at(-1)).toBe('d1 unknown')
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it.each([false, true])('a Stop while the dial\'s is being typed sends nothing afterwards (screen read: %s)', async (readable) => {
    const r = build()
    r.whileTyping(() => { r.t.readable = readable; r.input.cancel('a1') })
    r.deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(5_000)
    r.whileTyping()
    r.t.readable = true
    await pass(5_000)
    expect(r.t).toMatchObject({ box: 'from the dial', sent: [], keys: ['C-c'] })
    expect(r.events).toEqual(['d1 queued', 'd1 unknown'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('the dial\'s is not taken back once typed: it is sent once, and never said to be cancelled', async () => {
    const r = build()
    r.whileTyping(() => { r.t.readable = false })
    r.deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(5_000)
    expect(r.deviceInput.cancelDelivery('d1')).toBe(false)
    r.whileTyping()
    r.t.readable = true
    await pass(5_000)
    expect(r.t.sent).toEqual(['from the dial'])
    expect(r.events).toEqual(['d1 queued', 'd1 delivered'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it.each(['app', 'dial'] as const)('a Stop on its way ends the %s\'s second Enter', async (from) => {
    const r = build()
    r.t.deaf = true
    if (from === 'app') r.input.submit('a1', 'never taken')
    else r.deviceInput.submit('a1', 'never taken', 'd1')
    await pass(100)
    r.t.leased = () => { r.input.cancel('a1') }
    await pass(20_000)
    expect(r.t.keys).toEqual(['C-c'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a Stop before the dial\'s second Enter ends its wait, so the Stop\'s key goes in at once', async () => {
    const r = build()
    r.t.deaf = true
    r.deviceInput.submit('a1', 'never taken', 'd1')
    await pass(100)
    r.input.cancel('a1')
    await pass(2_000)
    expect(r.t.keys).toEqual(['C-c'])
    expect(r.events.at(-1)).toBe('d1 unknown')
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('one the engine never took is kept, and its Enter goes before the next message', async () => {
    const r = build()
    r.t.deaf = true
    r.input.submit('a1', 'never taken')
    await pass(60_000)
    expect(r.said).toEqual(['The agent did not accept the message. Please try again.'])
    expect(r.t.box).toBe('never taken')
    r.t.deaf = false
    r.deviceInput.submit('a1', 'the next one', 'd1')
    await pass(5_000)
    expect(r.t.sent).toEqual(['never taken', 'the next one'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })
})
