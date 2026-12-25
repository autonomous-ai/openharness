import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession, WordsInBox } from '../lib/registry.js'
import { LEFT_IN_BOX, LEFT_UNREAD, LEFT_UNREADABLE, LEFT_UNSURE, NOT_CONFIRMED, PANE_WAIT_MAX_MS } from '../lib/sessionInput.js'
import { messageBehindText, messageHoldText, messageStillWaitsText, messageWaitsText } from '../lib/messageHolds.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import { terminalActionNotStarted, terminalEnterWithheld, TERMINAL_LEASE_REFUSED, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { MoveGate } from '../lib/hostMove/gate.js'
import { createInput, createKeyRequest, messageWriter, type InputDeps } from './input.js'
import { LeftInBox, MARK_MAX_MS, MAX_STOPS } from './leftInBox.js'

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed', value: undefined } as never
const rule = '─'.repeat(60)
const screens = {
  claude: (...rows: string[]) => ['● Done.', '', rule, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  ? for shortcuts'].join('\n'),
  codex: (...rows: string[]) => ['• Done.', '', rule, `\u001b[1m›\u001b[22m ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  gpt-5.2 default · ~/work'].join('\n'),
  agy: (...rows: string[]) => ['  Done.', '', rule, `> ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, ...rows[0] ? [] : ['? for shortcuts      Gemini 4 Neon · high']].join('\n'),
}
/** What Codex draws over its box in a turn: its working line, its seconds and `to interrupt)` dim, and what it holds for the turn's next step
 *  (engines/codex/__fixtures__/stop-message-waiting-*): its Stop reads both (#6069). */
const codexAtWork = (waiting: string[]) => ['• Working \u001b[2m(2s • \u001b[0;1mesc\u001b[0;2m to interrupt)\u001b[0m · 1 background terminal running · /ps to view…', '', ...waiting.length
  ? ['• Messages to be submitted after next tool call (press esc to interrupt and send', '  immediately)', ...waiting.map((text) => `  ↳ ${text.replaceAll('\n', '\n    ')}`), ''] : [], ''].join('\n')
const permission = ['● Bash(rm x)', '', rule, ' Bash command', '', '   rm x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n')
/** The permission an engine itself draws: agy's own, as its reader reads no other engine's dialog as one (#6060). */
const permissionOf = (engine: string): string => engine === 'agy'
  ? readFileSync(new URL('../engines/agy/__fixtures__/permission-1.6.3-80x30.txt', import.meta.url), 'utf8') : permission

/** An agent whose box is what is typed into it: an Enter sends it, as an engine's does, or queues it behind the turn it works on. */
function agent(engine: 'claude' | 'codex' | 'agy') {
  const t = { box: '', /** What a connected IDE has open, drawn before what the box holds. */ chip: '', dialog: null as string | null, readable: true, sent: [] as string[], keys: [] as string[], captures: 0,
    working: false, queue: [] as string[], began: undefined as ((text: string) => void) | undefined, stopped: undefined as ((key: string) => void) | undefined,
    session: { agentId: 'a1', engine, sessionId: 's1', boundAt: 1, processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [] } as unknown as RegisteredSession,
    enterLease: true, deaf: false, leased: undefined as (() => void) | undefined,
    /** A message's paste gets the pane's lease. `at`: told of each step on its way there. */
    lease: true, at: undefined as ((step: 'checked' | 'read' | 'pasted') => void) | undefined }
  const press = (): void => {
    if (t.deaf) return
    const { box } = t
    t.box = ''
    if (box && t.working) t.queue.push(box)
    else if (box) { t.sent.push(box); t.began?.(box) }
  }
  const drawn = (): string => {
    const screen = screens[engine](...(t.chip + t.box).split('\n'))
    // Between what it said and its box: its Stop reads up from the box, and a row of the conversation ends that read.
    return engine === 'codex' && t.working ? screen.replace('• Done.\n\n', (said) => said + codexAtWork(t.queue)) : screen
  }
  const deps = {
    readScreen: readInlineScreen, submission: inlineSubmission, resolve: () => t.session,
    // As the registry keeps it (`setWordsInBox`): on the row alone, and only of the row's own process.
    mark: (_id: string, mark: WordsInBox | null): void => {
      if (!t.session || (mark && !sameProcessIdentity(mark.process, t.session.processIdentity))) return
      if (mark) t.session.wordsInBox = structuredClone(mark)
      else delete t.session.wordsInBox
    },
    terminal: {
      validateTerminal: async () => { t.at?.('checked'); return true },
      captureTerminal: async () => { t.captures++; t.at?.('read'); return !t.readable ? null : t.dialog ?? drawn() },
      keyTerminalAction: async (_id: string, key: string, allowed?: () => boolean): Promise<TerminalActionResult> => {
        // The pane's lease is waited for, then [allowed] is asked, as terminals/control.ts does.
        if (key === 'Enter') t.leased?.()
        if (!t.enterLease || allowed?.() === false) return { state: 'failed', dispatch: 'not_started', reason: 'lease' } as never
        t.keys.push(key); if (key === 'Enter') press(); else t.stopped?.(key); return ok
      },
      submitTerminalAction: async (_id: string, text: string, options?: SubmitOptions): Promise<TerminalActionResult> => {
        if (!t.lease) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
        t.at?.('pasted')
        if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
        options?.at?.('pasting')
        t.box += text
        options?.at?.('pasted')
        during?.()
        const why = await options?.beforeEnter?.()
        if (why) return terminalEnterWithheld(why)
        options?.at?.('entering')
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
    expect(await a.write('a1', 'the second ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_UNREAD })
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

  // Claude Code's permission opened over the words in its box (2.1.358, #6173): the box holding them alone, their Enter goes in
  // as before, the permission then the devices'; with anything else there, nothing is pressed.
  it.runIf(engine === 'claude')('presses the Enter of its words under a dialog over the box, never of a box holding more', async () => {
    const over = (box: string) => readFileSync(new URL('../engines/claude/__fixtures__/draft-permission-2.1.358-80x24.txt', import.meta.url), 'utf8')
      .replace('half a made-up sentence', box)
    const a = await leave()
    a.t.readable = true
    a.t.dialog = over('the first ask and mine')
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(a.t.keys).toEqual([])
    a.t.dialog = over('the first ask')
    expect(await a.left.look('a1')).toEqual({ end: 'sent', result: ok })
    expect(a.t.keys).toEqual(['Enter'])
  })

  // The person was told that it had been changed, and what they sent next went in behind it.
  it.runIf(engine === 'claude')('is sent beside what an IDE has open, whatever that says by then, and is the person\'s once they changed it there', async () => {
    const a = await leave()
    Object.assign(a.t, { readable: true, chip: '[⧉ In notes.md] ' })
    expect(await a.write('a1', 'the second ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_IN_BOX })
    expect(a.t).toMatchObject({ box: '', sent: ['the first ask'] })
    const b = await leave()
    Object.assign(b.t, { readable: true, chip: '[⧉ 3 lines selected] ', box: 'the first ask, and mine' })
    expect(await b.left.look('a1')).toEqual({ end: 'theirs' })
    expect(b.t.keys).toEqual([])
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

  it('the same text sent again: whoever asked hears its Enter go in, and may still refuse it', async () => {
    const a = agent(engine), steps: string[] = []
    let goes = false
    const typing = { goes: () => goes, at: (step: string) => { steps.push(step) } }
    a.t.box = 'the first ask'
    a.t.began = () => { steps.push('sent') }
    a.left.keep('a1', 'the first ask')
    expect(await a.write('a1', 'the first ask', undefined, undefined, typing)).toMatchObject({ dispatch: 'not_started' })
    expect([steps, a.t.keys]).toEqual([[], []])
    goes = true
    expect(await a.write('a1', 'the first ask', undefined, undefined, typing)).toEqual(ok)
    expect(steps).toEqual(['entering', 'sent'])
    // Another's words sent first are none of its own.
    a.t.box = 'another'
    a.left.keep('a1', 'another')
    steps.length = 0
    expect(await a.write('a1', 'the next ask', undefined, undefined, typing)).toMatchObject({ reason: LEFT_IN_BOX })
    expect(steps).toEqual(['sent'])
  })

  it('waits while nothing reads its box, and while the engine folds it past proof', async () => {
    const a = await leave()
    a.t.readable = true
    const read = vi.spyOn(inlineSubmission, 'read')
    read.mockRejectedValueOnce(new Error('worker down')).mockResolvedValueOnce(null)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    read.mockResolvedValueOnce({ draft: false, composer: true, nativeDraft: 'clear', box: 'maybe' })
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    // Its agent forgotten while the box was read: nothing is pressed.
    read.mockImplementationOnce(async () => { a.left.forget('a1'); return { draft: true, composer: true, nativeDraft: 'pending', box: 'own' } })
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
    read.mockRestore()
    expect(a.t.keys).toEqual([])
  })

  it('given up, typed into a process the agent no longer has: the new one\'s box holds none of it', () => {
    const a = agent(engine), typed = a.t.session
    a.left.keep('a1', 'the first ask', typed.processIdentity)
    expect(a.t.session.wordsInBox?.process.pid).toBe(1)
    a.left.forget('a1')
    a.t.session = { ...typed, wordsInBox: undefined, processIdentity: { pid: 2, startMarker: 'two' } } as RegisteredSession
    a.left.keep('a1', 'the first ask', typed.processIdentity)
    expect([a.left.has('a1'), a.t.session.wordsInBox]).toEqual([false, undefined])
  })

  // The registry changes a row's process in place (`updateProcessIdentity`): the row alone can't say which was typed into.
  it.each([['as its Enter is held back', 1, false], ['as it is about to be pasted', 2, true]])('kept by the process it was typed into, the agent in a new one %s', async (when, into, kept) => {
    const a = agent(engine), told: unknown[] = []
    const renew = () => { a.t.session.processIdentity = { pid: 2, startMarker: 'two' } as never }
    a.t.at = (step) => { if (step === 'pasted' && into === 2) renew() }
    a.whileTyping(() => { if (into === 1) renew(); a.t.dialog = permission })
    const typing = { goes: () => true, at: (step: string, process?: { pid: number } | null) => { told.push([step, process?.pid]) } }
    expect(await a.write('a1', 'the first ask', undefined, undefined, typing), when).toMatchObject({ reason: 'enter_withheld:permission_open' })
    expect(a.t.session.wordsInBox?.process.pid).toBe(kept ? 2 : undefined)
    expect(told).toEqual([['pasting', into], ['pasted', into]])
    a.t.dialog = null
    expect(await a.left.look('a1')).toEqual(kept ? { end: 'sent', result: ok } : { end: 'lost' })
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

  /** Given up after its Enter, in a box whose words can no longer be read though its screen can, as when the worker fails. */
  const unread = (text = 'the first ask') => {
    const a = agent(engine)
    const read = vi.spyOn(a.deps.submission, 'read').mockResolvedValue(null as never)
    a.left.keep('a1', text)
    return { ...a, read }
  }
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('in a box that cannot be read, is let go once its own turn begins', async () => {
    const a = unread()
    expect(await a.write('a1', 'the next ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_UNREAD })
    await a.left.turnStarted('a1', 'the first ask')
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
    expect(a.t).toMatchObject({ sent: ['the next ask'], keys: [] })
    await a.left.turnStarted('a1', 'the next ask')
  })

  it('in a box that cannot be read, is let go by its turn recorded inside the engine\'s envelope, and by no other\'s', async () => {
    const a = unread()
    const echo = vi.spyOn(a.deps.submission, 'echo').mockResolvedValue(null)
    await a.left.turnStarted('a1', 'something the person typed')
    echo.mockRejectedValueOnce(new Error('the worker is gone'))
    await a.left.turnStarted('a1', 'something else')
    expect(a.left.has('a1')).toBe(true)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    echo.mockResolvedValue({ start: 3, end: 16 })
    await a.left.turnStarted('a1', '<p>the first ask</p>')
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
  })

  it('in a box that cannot be read, is let go by another conversation in the same process (/clear), never by its first', async () => {
    const a = unread()
    a.t.session = { ...a.t.session, sessionId: null, wordsInBox: undefined } as never
    a.left.forget('a1'); a.left.keep('a1', 'the first ask')
    a.t.session = { ...a.t.session, sessionId: 's1' } as never
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    a.t.session = { ...a.t.session, sessionId: 's2' } as never
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
  })

  it('typed as /clear ran, an empty box lets it go only once the engine had time to draw it, or drew it (#5757)', async () => {
    const a = await leave()
    vi.useFakeTimers()
    try {
      a.left.typed(a.t.session, 'the first ask')
      Object.assign(a.t, { session: { ...a.t.session, sessionId: 's2', boundAt: 2 }, box: '', readable: true })
      expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
      vi.advanceTimersByTime(4_000)
      expect(await a.left.look('a1')).toEqual({ end: 'gone' })
      a.left.typed({ ...a.t.session, sessionId: 's1' }, 'the first ask')
      Object.assign(a.t, { box: 'the first ask', enterLease: false })
      expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
      a.t.box = ''
      expect(await a.left.look('a1')).toEqual({ end: 'gone' })
      expect(a.t.sent).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('in a box that cannot be read, is lost with its process', async () => {
    const a = unread()
    a.t.session = { ...a.t.session, processIdentity: { pid: 2, startMarker: 'two' } } as RegisteredSession
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
  })

  it('with nothing to let it go, stops holding up the next after a while: refused, untyped, until the box is read', async () => {
    vi.useFakeTimers()
    const a = unread()
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    vi.advanceTimersByTime(PANE_WAIT_MAX_MS)
    expect(await a.write('a1', 'the next ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_UNREADABLE })
    expect(await a.write('a1', 'one more')).toMatchObject({ reason: LEFT_UNREADABLE })
    expect(a.t).toMatchObject({ sent: [], keys: [] })
    // Read once in between, the time starts again.
    a.read.mockResolvedValueOnce({ draft: true, composer: true, nativeDraft: 'pending', box: 'maybe' } as never)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    a.read.mockRestore()
    expect(await a.write('a1', 'one more')).toEqual(ok)
  })

  // Harness never pressed its Enter, so neither sign says that it left the box (Builder07's review of #5724).
  it.each([
    ['a turn with the same words, queued before it', async (a: Awaited<ReturnType<typeof leave>>) => { await a.left.turnStarted('a1', 'go on') }],
    ['its conversation bound as it was typed', async (a: Awaited<ReturnType<typeof leave>>) => { a.t.session = { ...a.t.session, sessionId: 's2' } as never }],
  ])('one whose Enter was held back is not let go by %s: it is sent first, alone', async (_what, happens) => {
    const a = await leave('go on')
    await happens(a)
    expect(await a.write('a1', 'the next ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_UNREAD })
    a.t.readable = true
    expect(await a.write('a1', 'the next ask')).toMatchObject({ reason: LEFT_IN_BOX })
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['go on', 'the next ask'])
  })

  it('a turn says nothing of a box that can be read: the box does', async () => {
    const a = agent(engine)
    a.t.box = 'go on'
    a.left.keep('a1', 'go on')
    await a.left.turnStarted('a1', 'go on')
    expect(await a.write('a1', 'the next ask')).toMatchObject({ reason: LEFT_IN_BOX })
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['go on', 'the next ask'])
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

describe.each(['claude', 'codex'] as const)('%s: the mark that words may be in the box (#6058)', (engine) => {
  const start = 1_800_000_000_000
  beforeEach(() => {
    vi.useFakeTimers({ now: start })
    for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
  /** Words left in the box, their Enter held back. */
  const left = () => {
    const a = agent(engine)
    a.t.box = 'go on'
    a.left.typed(a.t.session, 'go on')
    return a
  }
  /** The daemon after a restart: the same row, terminal and reader, and nothing in memory. */
  const restarted = (a = left()) => {
    const fresh = new LeftInBox(a.deps as never)
    return { ...a, left: fresh, write: messageWriter(a.deps as never, fresh) }
  }
  const process = (pid: number, more = {}) => ({ pid, startMarker: `${pid}`, ...more }) as never

  it('an Enter held back marks the row, with its process and the time alone', () => {
    const a = left()
    expect(a.t.session.wordsInBox).toEqual({ process: a.t.session.processIdentity, at: start })
  })

  it('an Enter never seen taken marks the row', () => {
    const a = agent(engine)
    a.left.keep('a1', 'go on')
    expect(a.t.session.wordsInBox).toEqual({ process: a.t.session.processIdentity, at: start })
  })

  it('a row with no process yet is not marked, its words known in memory and sent from there', async () => {
    const a = agent(engine)
    const mark = vi.spyOn(a.deps, 'mark')
    Object.assign(a.t, { box: 'go on', enterLease: false })
    a.t.session.processIdentity = null
    a.left.typed(a.t.session, 'go on')
    expect(a.left.has('a1')).toBe(true)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(mark).not.toHaveBeenCalled()
    a.t.enterLease = true
    expect(await a.left.look('a1')).toEqual({ end: 'sent', result: ok })
  })

  it('typed into a launch whose process was found since, marks that process', () => {
    const a = agent(engine)
    const typed = { ...a.t.session, launch: { state: 'starting' }, boundAt: null, processIdentity: null } as never
    a.left.typed(typed, 'go on')
    expect(a.t.session.wordsInBox).toEqual({ process: a.t.session.processIdentity, at: start })
  })

  it('goes once the words were sent, or are the person\'s', async () => {
    const a = left()
    expect(a.t.session.wordsInBox).toBeDefined()
    expect(await a.left.look('a1')).toEqual({ end: 'sent', result: ok })
    expect(a.t.session.wordsInBox).toBeUndefined()
    const b = left()
    b.t.box = 'go on, and my own words'
    expect(await b.left.look('a1')).toEqual({ end: 'theirs' })
    expect(b.t.session.wordsInBox).toBeUndefined()
  })

  it.each(['go on', 'a draft of the person\'s'])('after a restart, "%s" in the box makes the next message wait, and gets no Enter', async (box) => {
    const b = restarted()
    b.t.box = box
    expect(b.left.has('a1')).toBe(true)
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    expect(await b.write('a1', 'go on')).toMatchObject({ dispatch: 'not_started' })
    // Neither a turn nor the same words sent again says whose they are.
    await b.left.turnStarted('a1', 'go on')
    expect(b.left.again('a1', 'go on')).toBe(false)
    b.left.keep('a1', 'go on')
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    expect(b.t).toMatchObject({ box, keys: [], sent: [] })
    expect(b.t.session.wordsInBox).toBeDefined()
  })

  it('after a restart, a message given up does not pass for the words already there', async () => {
    const b = restarted()
    b.left.keep('a1', 'go on')
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    expect(b.t.keys).toEqual([])
  })

  it('after a restart, an empty box ends the mark', async () => {
    const b = restarted()
    b.t.box = ''
    expect(b.left.has('a1')).toBe(true)
    vi.setSystemTime(start + 4_000)
    expect(await b.left.look('a1')).toEqual({ end: 'gone' })
    expect(b.t.session.wordsInBox).toBeUndefined()
    expect(b.left.has('a1')).toBe(false)
  })

  it('after a restart, a box empty because the words are not drawn yet makes the next message wait', async () => {
    const b = restarted()
    b.t.box = ''
    vi.setSystemTime(start + 3_999)
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(b.t.session.wordsInBox).toBeDefined()
  })

  it.each<[string, () => ReturnType<typeof agent>]>([
    ['a restart', restarted],
    ['/clear', () => { const a = left(); a.t.session = { ...a.t.session, sessionId: 's2' } as never; return a }],
  ])('after %s, a box captured before the words were drawn and answered later is not empty', async (_what, made) => {
    const a = made()
    a.t.box = ''
    vi.setSystemTime(start + 3_999)
    const capture = a.deps.terminal.captureTerminal
    a.deps.terminal.captureTerminal = async () => { vi.setSystemTime(start + 4_000); return capture() }
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
  })

  it('after a restart, another process ends the mark', async () => {
    const b = restarted()
    expect(b.left.has('a1')).toBe(true)
    b.t.session = { ...b.t.session, processIdentity: process(2) }
    expect(await b.left.look('a1')).toEqual({ end: 'lost' })
    expect(b.t.session.wordsInBox).toBeUndefined()
  })

  it('the same process, its start time read otherwise since the clock moved, keeps it', async () => {
    const a = agent(engine)
    a.t.session.processIdentity = process(1, { startTicks: 7 })
    a.t.box = 'go on'
    a.left.typed(a.t.session, 'go on', { stopped: true })
    a.t.session = { ...a.t.session, processIdentity: { ...process(1, { startTicks: 7 }) as object, startMarker: 'moved' } as never }
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
  })

  it('after a restart, a Stop is known as before it', () => {
    const b = restarted()
    b.left.stop('a1')
    expect(b.left.stopped('a1')).toBe(true)
  })

  it('after a restart, a box unread for PANE_WAIT_MAX_MS refuses, and the mark stays', async () => {
    const b = restarted()
    b.t.readable = false
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNREAD })
    vi.setSystemTime(start + PANE_WAIT_MAX_MS)
    expect(await b.left.look('a1')).toEqual({ end: 'unreadable' })
    expect(b.t.session.wordsInBox).toBeDefined()
  })

  it.each<[string, Partial<ReturnType<typeof agent>['t']>, string]>([
    ['a draft', { box: 'a draft' }, 'waits'],
    ['an open dialog', { dialog: permission }, 'waits'],
    ['an unreadable box', { readable: false }, 'unreadable'],
  ])('%s, 24 hours on: the mark is over', async (_what, shows, before) => {
    const b = restarted()
    Object.assign(b.t, shows)
    vi.setSystemTime(start + MARK_MAX_MS - 1 - PANE_WAIT_MAX_MS)
    expect(await b.left.look('a1')).toMatchObject({ end: 'waits' })
    vi.setSystemTime(start + MARK_MAX_MS - 1)
    expect(await b.left.look('a1')).toMatchObject({ end: before })
    expect(b.t.session.wordsInBox).toBeDefined()
    vi.setSystemTime(start + MARK_MAX_MS)
    expect(await b.left.look('a1')).toEqual({ end: 'gone' })
    expect(b.t.session.wordsInBox).toBeUndefined()
    expect(b.t.keys).toEqual([])
  })

  it('a mark from a clock since moved back is over 24 hours after it is first read, however often the daemon restarts', async () => {
    const a = left()
    a.t.session.wordsInBox!.at = start + 7 * MARK_MAX_MS
    expect(restarted(a).left.has('a1')).toBe(true)
    expect(a.t.session.wordsInBox).toEqual({ process: a.t.session.processIdentity, at: start })
    vi.setSystemTime(start + MARK_MAX_MS)
    expect(await restarted(a).left.look('a1')).toEqual({ end: 'gone' })
  })

  it('a clock moved back while the daemon runs holds words no longer than 24 hours from then', async () => {
    const a = left()
    a.left.stop('a1')
    vi.setSystemTime(start - 7 * MARK_MAX_MS)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    expect(a.t.session.wordsInBox).toMatchObject({ at: start - 7 * MARK_MAX_MS })
    vi.setSystemTime(start - 6 * MARK_MAX_MS)
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
  })

  it.each<[string, (t: ReturnType<typeof agent>['t'], on: boolean) => void]>([
    ['a dialog', (t, on) => { t.dialog = on ? permission : null }],
    ['a blank capture', (t, on) => { t.readable = !on }],
    ['a refused lease', (t, on) => { t.enterLease = !on }],
  ])('own words behind %s for over a day are still sent, alone, once it is gone', async (_what, obstacle) => {
    const a = left()
    obstacle(a.t, true)
    vi.setSystemTime(start + MARK_MAX_MS + 1)
    expect(await a.left.look('a1')).toMatchObject({ end: 'waits' })
    expect(a.t.session.wordsInBox).toBeDefined()
    obstacle(a.t, false)
    expect(await a.write('a1', 'the next ask')).toMatchObject({ reason: LEFT_IN_BOX })
    expect(await a.write('a1', 'the next ask')).toEqual(ok)
    expect(a.t.sent).toEqual(['go on', 'the next ask'])
  })

  it.each<[string, (a: ReturnType<typeof agent>) => void]>([
    ['stopped', (a) => a.left.stop('a1')],
    ['not provably its own', (a) => { a.t.box = 'go' }],
  ])('own words that Harness may not send, %s, are over after 24 hours', async (_what, happens) => {
    const a = left()
    happens(a)
    vi.setSystemTime(start + MARK_MAX_MS - 1)
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
    vi.setSystemTime(start + MARK_MAX_MS)
    expect(await a.left.look('a1')).toEqual({ end: 'gone' })
    expect(a.t.session.wordsInBox).toBeUndefined()
    expect(a.t.keys).toEqual([])
  })

  it('own words that can be sent are sent, however old', async () => {
    const a = left()
    vi.setSystemTime(start + 2 * MARK_MAX_MS)
    expect(await a.left.look('a1')).toEqual({ end: 'sent', result: ok })
  })

  it('forget drops the entry in memory and leaves the row\'s mark', async () => {
    const a = left()
    a.left.forget('a1')
    expect(a.t.session.wordsInBox).toBeDefined()
    // Known by the mark alone from here, so not sent.
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
  })

  it('an old look that ends late leaves the mark of words typed since', async () => {
    const a = restarted()
    a.t.dialog = permission
    vi.setSystemTime(start + MARK_MAX_MS)
    const looking = a.left.look('a1')
    a.left.typed(a.t.session, 'newer words')
    await looking
    expect(a.left.has('a1')).toBe(true)
    expect(a.t.session.wordsInBox).toMatchObject({ at: start + MARK_MAX_MS })
  })

  // A home restart taken back gives the row its process again, not its mark.
  it.each(['look', 'glance'] as const)('a %s that finds words marks a row that lost its mark, as old as it was', async (how) => {
    const a = left()
    a.left.stop('a1')
    const mark = a.t.session.wordsInBox
    expect(mark).toBeDefined()
    delete a.t.session.wordsInBox
    vi.setSystemTime(start + 60_000)
    await a.left[how]('a1')
    expect(a.t.session.wordsInBox).toEqual(mark)
  })

  describe('glance, as a turn begins', () => {
    const drawn = () => vi.setSystemTime(start + 4_000)

    it('an empty box ends the mark', async () => {
      const b = restarted()
      b.t.box = ''
      drawn()
      await b.left.glance('a1')
      expect(b.t.session.wordsInBox).toBeUndefined()
      expect(b.left.has('a1')).toBe(false)
    })

    it.each([['known', left], ['known by the mark alone', restarted]])('words in the box, %s: the mark stays and nothing is pressed', async (_what, made) => {
      const a = made()
      drawn()
      await a.left.glance('a1')
      a.t.box = 'go on, and my own words'
      await a.left.glance('a1')
      expect(a.t.session.wordsInBox).toBeDefined()
      expect(a.left.has('a1')).toBe(true)
      expect(a.t.keys).toEqual([])
    })

    it('words typed before their launch had its process are marked once it has', async () => {
      const a = agent(engine)
      const known = a.t.session
      a.t.box = 'go on'
      a.t.session = { ...known, launch: { state: 'starting' }, boundAt: null, processIdentity: null } as never
      a.left.typed(a.t.session, 'go on')
      a.t.session = { ...a.t.session, processIdentity: known.processIdentity } as never
      await a.left.glance('a1')
      expect(a.t.session.wordsInBox).toEqual({ process: known.processIdentity, at: start })
    })

    it.each<[string, (a: ReturnType<typeof agent>) => void]>([
      ['a dialog in its place', (a) => { a.t.dialog = permission }],
      ['a box nothing reads', (a) => { vi.spyOn(a.deps.submission, 'read').mockResolvedValueOnce(null) }],
    ])('%s says nothing of the box, not even that the words were drawn', async (_what, happens) => {
      const a = left()
      a.t.box = ''
      happens(a)
      await a.left.glance('a1')
      a.t.dialog = null
      await a.left.glance('a1')
      expect(a.left.has('a1')).toBe(true)
      expect(a.t.session.wordsInBox).toBeDefined()
    })

    it('a box empty because the words are not drawn yet keeps it, until they had time to be or were', async () => {
      const a = left()
      a.t.box = ''
      vi.setSystemTime(start + 3_999)
      // Captured in time, answered late: what counts is when the box was looked at.
      const capture = a.deps.terminal.captureTerminal
      a.deps.terminal.captureTerminal = async () => { drawn(); return capture() }
      await a.left.glance('a1')
      expect(a.t.session.wordsInBox).toBeDefined()
      const b = left()
      vi.setSystemTime(start + 4_001)
      await b.left.glance('a1')
      b.t.box = ''
      await b.left.glance('a1')
      expect(b.t.session.wordsInBox).toBeUndefined()
    })

    it.each(['', 'go on'])('words typed while it read "%s" keep their own mark', async (box) => {
      const b = restarted()
      b.t.box = box
      drawn()
      const glancing = b.left.glance('a1')
      b.left.typed(b.t.session, 'newer words')
      await glancing
      expect(b.left.has('a1')).toBe(true)
      expect(b.t.session.wordsInBox).toMatchObject({ at: start + 4_000 })
    })

    it('another process\'s box, or none, says nothing: the next look tells that the words are lost', async () => {
      const a = left()
      a.t.box = ''
      drawn()
      a.t.session = { ...a.t.session, processIdentity: process(2) }
      await a.left.glance('a1')
      expect(a.t.captures).toBe(0)
      expect(await a.left.look('a1')).toEqual({ end: 'lost' })
      const b = left()
      b.t.session = undefined as never
      await b.left.glance('a1')
      expect(await b.left.look('a1')).toEqual({ end: 'lost' })
    })

    it('with no mark nothing is read', async () => {
      const a = agent(engine)
      await a.left.glance('a1')
      expect(a.t.captures).toBe(0)
    })

    it('a failed read keeps it, and does not throw', async () => {
      const b = restarted()
      b.t.box = ''
      drawn()
      const capture = vi.spyOn(b.deps.terminal, 'captureTerminal').mockRejectedValueOnce(new Error('the terminal is gone'))
      await b.left.glance('a1')
      capture.mockResolvedValueOnce(null)
      await b.left.glance('a1')
      vi.spyOn(b.deps.submission, 'read').mockRejectedValueOnce(new Error('the worker is gone'))
      await b.left.glance('a1')
      expect(b.t.session.wordsInBox).toBeDefined()
    })
  })
})

describe.each(['claude', 'codex', 'agy'] as const)('%s: which words typed and not entered its box still holds (#6050)', (engine) => {
  const A = 'review 3f2a9c1', B = 'see the log'
  afterEach(() => { vi.restoreAllMocks() })

  it.each<[string, string, string[]]>([
    ['them alone', B, [B]], ['them behind the others', `${A}\n${B}`, [A, B]],
    ['the others alone', A, []], ['the person\'s own', 'my own words', []], ['nothing', '', []],
  ])('%s: said on one look, nothing pressed, kept or let go', async (_what, box, held) => {
    const a = agent(engine), looks = vi.spyOn(a.deps.terminal, 'captureTerminal')
    a.t.box = box
    a.left.typed(a.t.session, B, { stopped: true })
    expect(await a.left.holds('a1', [A, B])).toEqual(held)
    expect(looks).toHaveBeenCalledTimes(1)
    expect(a.t).toMatchObject({ box, sent: [], keys: [] })
    expect(a.left.stopped('a1')).toBe(true)
  })

  it('a box that says nothing: not on screen, behind a dialog, unread by its code, or its agent gone', async () => {
    const a = agent(engine), said = () => a.left.holds('a1', [B])
    a.t.readable = false
    expect(await said()).toBeNull()
    Object.assign(a.t, { readable: true, dialog: permission })
    expect(await said()).toBeNull()
    a.t.dialog = null
    vi.spyOn(a.deps.submission, 'read').mockRejectedValueOnce(new Error('worker down'))
    expect(await said()).toBeNull()
    a.t.session = undefined as never
    expect(await said()).toBeNull()
  })

  it('a list of suggestions its own words opened hides nothing of it', async () => {
    const a = agent(engine), { readScreen } = a.deps
    a.t.box = B
    a.deps.readScreen = async (...of) => ({ ...(await readScreen(...of))!, messageHold: 'popup_open' })
    expect(await a.left.holds('a1', [B])).toEqual([B])
  })

  it('a label that could be theirs says nothing either', async () => {
    const a = agent(engine)
    vi.spyOn(a.deps.submission, 'read').mockResolvedValue({ draft: false, composer: true, nativeDraft: 'unreadable', box: 'maybe' })
    expect(await a.left.holds('a1', [A, B])).toBeNull()
  })
})

// Tried again then, they would be read twice once the person sent theirs.
it.each(['claude', 'codex'] as const)('%s: the person wrote on behind words not entered: the box is not said to have let them go', async (engine) => {
  const a = agent(engine)
  a.t.box = 'see the log, and my own words'
  expect(await a.left.holds('a1', ['see the log'])).toBeNull()
})

it('what the box no longer holds gives way to the others, or to nothing; words the dial typed there since stay the ones kept', () => {
  const { t, left } = agent('claude')
  const kept = () => [left.has('a1'), left.hasBack('a1')]
  left.typed(t.session, 'see the log', { stopped: true })
  left.back(t.session, ['review 3f2a9c1'], 'see the log')
  expect(kept()).toEqual([true, true])
  left.typed(t.session, 'see the log', { stopped: true })
  left.back(t.session, [], 'see the log')
  expect(kept()).toEqual([false, false])
  left.typed(t.session, 'from the dial')
  left.back(t.session, [], 'see the log')
  left.back(t.session, ['review 3f2a9c1'], 'see the log')
  expect(kept()).toEqual([true, false])
})

it('what a Stop put back or let go of never passes for words a daemon before this one left there', async () => {
  const { t, left, deps } = agent('claude')
  left.typed(t.session, 'the first ask')
  const mark = structuredClone(t.session.wordsInBox)
  for (const texts of [[], ['review 3f2a9c1']]) {
    const fresh = new LeftInBox(deps as never)
    fresh.back(t.session, texts)
    expect([fresh.has('a1'), fresh.hasBack('a1'), t.session.wordsInBox]).toEqual([true, false, mark])
  }
})

it('words the box let go of take their mark with them', () => {
  const { t, left } = agent('claude')
  left.typed(t.session, 'see the log', { stopped: true })
  expect(t.session.wordsInBox).toBeDefined()
  left.back(t.session, [], 'see the log')
  expect(t.session.wordsInBox).toBeUndefined()
})

// A turn begins while a Stop still waits to see what its key left in the box, and the box is read empty there first.
it('words the box let go of, found gone before the Stop says so: nothing is kept, and the next words typed there are', async () => {
  const { t, left } = agent('claude')
  left.typed(t.session, 'see the log', { stopped: true })
  t.box = 'see the log'
  await left.look('a1')
  t.box = ''
  await left.glance('a1')
  left.back(t.session, [], 'see the log')
  expect([left.has('a1'), t.session.wordsInBox]).toEqual([false, undefined])
  left.typed(t.session, 'from the dial')
  expect([left.has('a1'), left.hasBack('a1'), t.session.wordsInBox]).toEqual([true, false, expect.anything()])
})

it('a message stopped as it is typed gets no Enter though its agent is closed meanwhile', async () => {
  const a = agent('claude')
  a.whileTyping(() => { a.left.stop('a1'); a.left.forget('a1') })
  expect(await a.write('a1', 'stopped')).toMatchObject({ reason: 'enter_withheld:stopped' })
  expect(a.t).toMatchObject({ box: 'stopped', sent: [], keys: [] })
})

it('keeps the last Stop of so many agents, the ones stopped longest ago going first', () => {
  const { left } = agent('claude')
  left.stop('a1')
  const first = left.going('a1')
  for (let n = 1; n < MAX_STOPS; n++) left.stop(`b${n}`)
  const again = left.going('b1')
  left.stop('a1')
  left.stop('c1')
  expect([first(), again(), left.going('a1')()]).toEqual([false, false, true])
})

it('keeps nothing for an engine whose box is not read', () => {
  const left = new LeftInBox({ submission: inlineSubmission, resolve: () => undefined } as never)
  left.typed({ agentId: 'a1', engine: 'gemini' } as never, 'words')
  expect(left.has('a1')).toBe(false)
})

/** Both routes over one memory, as the core builds them: the person's messages and the dial's. */
const build = (engine: 'claude' | 'codex' | 'agy' = 'codex', a = agent(engine)) => {
  const said: string[] = [], events: string[] = [], outcomes: Array<{ messageId: string; state: string; message?: string }> = []
  const { input, deviceInput, messageRequest } = createInput({ ...a.deps, terminal: { ...a.deps.terminal, pinTerminalControl: () => () => {} },
    byAgent: () => a.t.session, markWordsInBox: a.deps.mark, deliveries: { settled: () => {}, canWrite: () => true }, agentIdFor: (id: string) => id, emit: () => {}, openTurn: async () => [],
    device: () => ({ delivery: (e: { deliveryId: string; state: string }) => { events.push(`${e.deliveryId} ${e.state}`) }, inputDispatched: () => {}, inputStatus: () => {}, agentGone: () => {} }),
    clients: { send: (f: { type: string; payload: never }) => { f.type === 'message_outcome' ? outcomes.push(f.payload) : said.push((f.payload as { message: string }).message) }, sendCommander: () => {} },
  } as unknown as InputDeps)
  /** A message as an app sends it, with its own id (#6057): what it is told of it, and what it is counted as. */
  const ask = async (content: string) => {
    const messageId = randomUUID(), counted: string[] = []
    messageRequest({ agentId: 'a1', content, messageId }, (outcome) => { counted.push(outcome) })
    await pass(1_000)
    return { messageId, counted, told: () => outcomes.filter((outcome) => outcome.messageId === messageId).map(({ state, message }) => message ? [state, message] : [state]) }
  }
  return { ...a, input, deviceInput, said, events, outcomes, ask }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('the two routes into one box', () => {
  beforeEach(() => { vi.useFakeTimers() })
  // Codex's Stop presses nothing on a box no turn reads: the words stay there, unsent, and an idle Codex is not quit (#6069).
  const stopping = ['claude', 'codex'] as const
  const stopKeys = { claude: ['C-c'], codex: [] }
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

  it.each(stopping.flatMap((engine) => [false, true].map((readable) => [engine, readable] as const)))(
    '%s: a Stop while the dial\'s is being typed sends nothing afterwards (screen read: %s)', async (engine, readable) => {
    const r = build(engine)
    r.whileTyping(() => { r.t.readable = readable; r.input.cancel('a1') })
    r.deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(5_000)
    r.whileTyping()
    r.t.readable = true
    await pass(5_000)
    expect(r.t).toMatchObject({ box: 'from the dial', sent: [], keys: stopKeys[engine] })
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

  it.each(stopping.flatMap((engine) => (['app', 'dial'] as const).map((from) => [engine, from] as const)))(
    '%s: a Stop on its way ends the %s\'s second Enter', async (engine, from) => {
    const r = build(engine)
    r.t.deaf = true
    if (from === 'app') r.input.submit('a1', 'never taken')
    else r.deviceInput.submit('a1', 'never taken', 'd1')
    await pass(100)
    r.t.leased = () => { r.input.cancel('a1') }
    await pass(20_000)
    expect(r.t.keys).toEqual(stopKeys[engine])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it.each(stopping)('%s: a Stop before the dial\'s second Enter ends its wait, so the Stop\'s key goes in at once', async (engine) => {
    const r = build(engine)
    r.t.deaf = true
    r.deviceInput.submit('a1', 'never taken', 'd1')
    await pass(100)
    r.input.cancel('a1')
    await pass(2_000)
    expect(r.t.keys).toEqual(stopKeys[engine])
    expect(r.events.at(-1)).toBe('d1 unknown')
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  describe.each(['claude', 'codex'] as const)('%s: in a box that can no longer be read', (engine) => {
    const name = engine === 'claude' ? 'Claude Code' : 'Codex'
    const unread = `Not sent: ${name}'s prompt can't be read and may hold an earlier message.`
    const refused = `${unread} Press Enter in its terminal or restart ${name}, then send again.`
    // Nothing proves what the person's own Enter sent there, so it lets nothing through (leftInBox.ts `unread`).
    const refusedHeldBack = `${unread} Restart ${name}, then send again.`
    afterEach(() => { vi.restoreAllMocks() })
    const leave = async () => {
      const r = build(engine)
      r.t.deaf = true
      r.input.submit('a1', 'the first ask')
      await pass(60_000)
      r.t.deaf = false
      const read = vi.spyOn(r.deps.submission, 'read').mockResolvedValue(null as never)
      r.said.length = 0
      return { ...r, read }
    }

    it.each(['app', 'dial'] as const)('the next from the %s is typed once the turn of the one given up begins', async (from) => {
      const r = await leave()
      r.t.box = ''
      if (from === 'app') r.input.submit('a1', 'the next ask')
      else r.deviceInput.submit('a1', 'the next ask', 'd1')
      await pass(5_000)
      expect(r.t.sent).toEqual([])
      r.input.onTurnStarted('a1', 'the first ask')
      r.input.onTurnEnded('a1')
      await pass(1_000)
      r.input.onTurnStarted('a1', 'the next ask')
      r.deviceInput.onTurnStarted('a1', 'the next ask')
      await pass(5_000)
      expect(r.t.sent).toEqual(['the next ask'])
      expect(r.said).toEqual([])
      r.input.forget('a1'); r.deviceInput.forget('a1')
    })

    it('with no turn to say so, every message after it is refused in the end, and nothing is typed behind it', async () => {
      const r = await leave()
      r.input.submit('a1', 'from the app')
      r.deviceInput.submit('a1', 'from the dial', 'd1')
      await pass(PANE_WAIT_MAX_MS + 5_000)
      expect(r.said).toEqual([refused])
      expect(r.events.at(-1)).toBe('d1 rejected')
      r.input.submit('a1', 'one more', 'app-2')
      await pass(2_000)
      expect(r.said).toEqual([refused, refused])
      expect(r.t).toMatchObject({ box: 'the first ask', sent: [] })
      r.input.forget('a1'); r.deviceInput.forget('a1')
    })

    it('the dial\'s, let go as the person sent it, is over at once: what comes after it is typed', async () => {
      const r = build(engine)
      r.whileTyping(() => { r.t.readable = false })
      r.deviceInput.submit('a1', 'from the dial', 'd1')
      await pass(5_000)
      r.whileTyping()
      r.t.box = ''
      vi.spyOn(r.deps.submission, 'read').mockResolvedValueOnce({ draft: false, composer: true, nativeDraft: 'clear', box: 'empty' } as never).mockResolvedValue(null as never)
      r.t.readable = true
      await pass(3_000)
      expect(r.events.at(-1)).toBe('d1 unknown')
      r.input.submit('a1', 'from the app')
      await pass(3_000)
      expect(r.t.sent).toEqual(['from the app'])
      r.input.forget('a1'); r.deviceInput.forget('a1')
    })

    it.each([true, false])('the dial\'s, sent and never confirmed, is over after its last look, and kept (its turn begins in the end: %s)', async (begins) => {
      const r = build(engine)
      vi.spyOn(r.deps.submission, 'read').mockResolvedValue(null as never)
      r.deviceInput.submit('a1', 'from the dial', 'd1')
      await pass(60_000)
      expect(r.events).toEqual(['d1 queued', 'd1 delivered', 'd1 unknown'])
      r.input.submit('a1', 'from the app')
      r.deviceInput.submit('a1', 'the dial\'s next', 'd2')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the dial'])
      if (begins) {
        const turn = async (text: string) => {
          r.input.onTurnStarted('a1', text); r.deviceInput.onTurnStarted('a1', text)
          r.input.onTurnEnded('a1'); r.deviceInput.onTurnEnded('a1')
          await pass(2_000)
        }
        await turn('from the dial')
        await turn('the dial\'s next')
        expect(r.t.sent).toEqual(['from the dial', 'the dial\'s next', 'from the app'])
      } else {
        await pass(PANE_WAIT_MAX_MS + 5_000)
        expect(r.t.sent).toEqual(['from the dial'])
        expect(r.said).toEqual([refused])
        expect(r.events.at(-1)).toBe('d2 rejected')
      }
      r.input.forget('a1'); r.deviceInput.forget('a1')
    })

    it.each(['app', 'dial'] as const)('one from the %s whose Enter was held back stops holding up the rest, and is sent if the box is read again', async (from) => {
      const r = build(engine)
      r.whileTyping(() => { r.t.readable = false })
      if (from === 'app') r.input.submit('a1', 'the first ask', 'd0')
      else r.deviceInput.submit('a1', 'the first ask', 'd0')
      await pass(PANE_WAIT_MAX_MS + 15_000)
      r.whileTyping()
      expect(r.events.at(-1)).toBe('d0 unknown')
      r.input.submit('a1', 'the next ask')
      r.input.submit('a1', 'and by delivery', 'd2')
      await pass(2_000)
      expect(r.said.slice(-2)).toEqual([refusedHeldBack, refusedHeldBack])
      r.t.readable = true
      r.input.submit('a1', 'one more')
      await pass(5_000)
      expect(r.t.sent).toEqual(['the first ask', 'one more'])
      r.input.forget('a1'); r.deviceInput.forget('a1')
    })
  })

  // Told to press Enter there after three minutes, the person would have allowed the command.
  it('behind an open dialog, nobody is told to press Enter; past it, words only the person can send say so', async () => {
    const r = build('claude')
    r.whileTyping(() => { r.t.dialog = permission })
    r.input.submit('a1', 'the first ask')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    r.whileTyping()
    expect(r.said).toEqual([messageWaitsText('claude', 'permission_open'), messageStillWaitsText('claude', true)])
    r.input.cancel('a1')
    r.input.submit('a1', 'by delivery', 'd1')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.said.slice(2)).toEqual([messageBehindText('claude', true)])
    r.t.dialog = null
    r.input.onTurnEnded('a1')
    await pass(1_000)
    expect(r.said.slice(3)).toEqual([messageBehindText('claude')])
    // Its Stop is Esc, as the person would press at the dialog (#6141); the words stay in the box (a real Claude Code 2.1.358).
    expect(r.t).toMatchObject({ box: 'the first ask', sent: [], keys: ['Escape'] })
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

// Told it was typed into the running turn, nobody remembered a teammate's message that a Stop put back in the box: the person's
// next one was typed behind it, and sent joined to it (a real agy, a Stop 0.8 s after the send, #6050).
describe('a teammate\'s words a Stop leaves in the box', () => {
  /** `reply`: a program's `harness reply` for the person, which Agent Messages types too (messages/mailbox.ts). */
  type From = 'app' | 'teammate' | 'dial' | 'reply'
  type StopKey = (r: ReturnType<typeof build>, key: string) => void
  /** agy's Ctrl-C: the queue is back in place of what the box held, which stays with none. */
  const replaces: StopKey = ({ t }) => {
    t.working = false
    if (t.queue.length) t.box = t.queue.splice(0).join('\n')
  }
  /** Claude Code's: what it queued goes as a turn of its own, and its box stays as it is. */
  const runs: StopKey = ({ t }) => {
    const queued = t.queue.splice(0).join('\n')
    t.working = false
    if (queued) { t.sent.push(queued); t.began!(queued) }
    // Stopped before it said anything, a prompt is put back in the box.
    else if (!t.box) t.box = t.sent.at(-1) ?? ''
  }
  /** Codex's as Harness starts it (engines/codex/submissionPolicy.ts). Ctrl-C with words in its box only clears them, and with
   *  none puts its queue back there; Esc leaves the box as it is, and runs its queue at once. */
  const codex: StopKey = (r, key) => {
    if (key === 'Escape') { r.t.working = false; if (r.t.queue.length) runs(r, key) }
    else if (r.t.box) r.t.box = ''
    else replaces(r, key)
  }
  const ways = { agy: replaces, claude: runs, codex }
  /** The key of a Stop that finds nothing the engine holds for later: Codex's box is kept by it (#6069). */
  const aloneKey = { agy: 'C-c', claude: 'C-c', codex: 'Escape' }
  /** [a]'s agent under a daemon of its own, its engine queueing what it is sent in a turn. */
  const driven = (engine: keyof typeof ways, stopped: StopKey, a?: ReturnType<typeof agent>) => {
    const r = build(engine, a)
    let sent = 0
    const turn = (text: string): void => { r.input.onTurnStarted('a1', text); r.deviceInput.onTurnStarted('a1', text) }
    const send = async (text: string, from: From = 'teammate') => {
      if (from === 'dial') r.deviceInput.submit('a1', text, `d${++sent}`)
      else r.input.submit('a1', text, from === 'app' ? undefined : `team:${from === 'reply' ? 'reply' : 'msg'}:${++sent}`)
      await pass(1_000)
    }
    Object.assign(r.t, { began: (text: string) => { r.t.working = true; setTimeout(turn, 50, text) }, stopped: (key: string) => { stopped(r, key) } })
    return { ...r, turn, send, stop: async () => { r.input.cancel('a1'); await pass(1_000) },
      done: () => { r.input.forget('a1'); r.deviceInput.forget('a1') } }
  }
  /** An agent in a turn. */
  const atWork = (engine: keyof typeof ways, stopped = ways[engine]) => {
    const r = driven(engine, stopped)
    r.t.working = true
    r.input.setTurnOpen('a1', true)
    return r
  }
  beforeEach(() => { vi.useFakeTimers(); for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  describe.each(['agy', 'codex'] as const)('%s', (engine) => {
    it.each<[string, string[], string]>([
      ['one', ['review 3f2a9c1'], 'review 3f2a9c1'],
      ['two', ['review 3f2a9c1', 'the build is red\nsee the log'], 'review 3f2a9c1\nthe build is red\nsee the log'],
    ])('%s: nothing is typed or pressed until a message comes; then they go first, on their own, and it after them', async (_what, words, left) => {
      const r = atWork(engine)
      for (const text of words) await r.send(text)
      expect(r.t.queue).toEqual(words)
      await r.stop()
      await pass(30 * 60_000)
      expect(r.t).toMatchObject({ box: left, sent: [], keys: ['C-c'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: [left], queue: ['go on'], keys: ['C-c', 'Enter'] })
      expect(r.said).toEqual([])
      r.done()
    })

    it.each(['app', 'teammate', 'dial'] as const)('the next message is from the %s: they go before it', async (from) => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.stop()
      await r.send('go on', from)
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1'], queue: ['go on'], keys: ['C-c', 'Enter'] })
      r.done()
    })

    it('the first was read, the second not: only the second goes first', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.send('the build is red')
      r.turn(r.t.queue.shift()!)
      await r.stop()
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['the build is red'], queue: ['go on'] })
      r.done()
    })

    // agy records a tab as four spaces: its turn was not known for that message's, and the box read as the person's own (#6050).
    it('one with a tab was read, the next not: only that one goes first', async () => {
      const r = atWork(engine)
      await r.send('review\t3f2a9c1')
      await r.send('the build is red')
      r.turn(r.t.queue.shift()!.replace('\t', '    '))
      await r.stop()
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['the build is red'], queue: ['go on'] })
      r.done()
    })

    it('two read as one turn are over: the next one a Stop puts back goes first', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.send('the build is red')
      r.input.onTurnEnded('a1')
      r.turn(r.t.queue.splice(0).join('\n'))
      await r.send('it is green')
      await r.stop()
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['it is green'], queue: ['go on'] })
      r.done()
    })

    it.each([['before', ['app', 'teammate']], ['after', ['teammate', 'app']]] as const)('the person\'s own was queued %s them: the box is left as it is', async (_when, froms) => {
      const r = atWork(engine)
      for (const from of froms) await r.send(`from the ${from}`, from)
      await r.stop()
      const box = froms.map((from) => `from the ${from}`).join('\n')
      expect(r.t.box).toBe(box)
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: [`${box}go on`], keys: ['C-c'] })
      r.done()
    })

    // #6217: what a Stop put back of the app's own lets the app's next message in with it, known exactly; anything else
    // in the box since is a draft, which the next message waits for.
    it('the app\'s own put back alone: the next goes in with it, as before', async () => {
      const r = atWork(engine)
      await r.send('from the app', 'app')
      await r.stop()
      expect(r.t.box).toBe('from the app')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['from the appgo on'], keys: ['C-c'] })
      r.done()
    })

    // Builder09's read: a second Stop forgot them at its key, and the next message waited behind the person's own words.
    it('the app\'s own put back, then a second Stop: the next goes in with them', async () => {
      const r = atWork(engine)
      await r.send('from the app', 'app')
      await r.stop()
      await r.stop()
      expect(r.t.box).toBe('from the app')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the appgo on'])
      r.done()
    })

    it.each<[string, (r: ReturnType<typeof atWork>) => void]>([
      ['a letter more', (r) => { r.t.box = 'from the app!' }],
      ['a letter less', (r) => { r.t.box = 'from the ap' }],
      ['a key on the computer, the words as they were', (r) => { r.input.personTyped('a1') }],
      ['a turn begun and ended', (r) => { r.input.onTurnStarted('a1', 'something else'); r.input.onTurnEnded('a1') }],
    ])('the app\'s own put back, then %s: the next waits for the box', async (_what, since) => {
      const r = atWork(engine)
      await r.send('from the app', 'app')
      await r.stop()
      since(r)
      const box = r.t.box
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box, sent: [], keys: ['C-c'] })
      r.done()
    })

    it.each(['app', 'dial', 'reply'] as const)('the person\'s own from the %s is never sent for them', async (from) => {
      const r = atWork(engine)
      await r.send('from the person', from)
      await r.stop()
      await r.send('the build is red')
      await pass(60_000)
      expect(r.t).toMatchObject({ box: 'from the person', sent: [], keys: ['C-c'] })
      r.done()
    })

    // A draft of the person's now: the app's message waits for it to be sent or cleared, where it was joined to it (#6217).
    it('the person changed them: they are the person\'s, which the app\'s next message waits for', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.stop()
      r.t.box = 'review 3f2a9c1 later. '
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1 later. ', sent: [], keys: ['C-c'] })
      r.done()
    })

    it('a second Stop before that leaves them so', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.send('the build is red')
      await r.stop()
      await r.stop()
      await pass(60_000)
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1\nthe build is red', sent: [], keys: engine === 'codex' ? ['C-c'] : ['C-c', 'C-c'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['review 3f2a9c1\nthe build is red'], queue: ['go on'] })
      expect(r.said).toEqual([])
      r.done()
    })

    it.each(['app', 'teammate'] as const)('the same words sent again from the %s are sent twice', async (from) => {
      const r = atWork(engine)
      await r.send('continue')
      await r.stop()
      await r.send('continue', from)
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['continue'], queue: ['continue'] })
      r.done()
    })

    it('the same words queued twice, the first read: the second goes first', async () => {
      const r = atWork(engine)
      await r.send('continue')
      await r.send('continue')
      r.turn(r.t.queue.shift()!)
      await r.stop()
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['continue'], queue: ['go on'] })
      r.done()
    })

    /** One message whose Enter a Stop held back, by when that Stop came. */
    const held: Array<[string, (r: ReturnType<typeof atWork>, text: string, from: From) => Promise<void>]> = [
      ['came as it was typed', async (r, text, from) => { r.whileTyping(() => { r.input.cancel('a1') }); await r.send(text, from); r.whileTyping() }],
      ['came while its Enter waited for a dialog', async (r, text, from) => {
        r.whileTyping(() => { r.t.dialog = permission })
        await r.send(text, from)
        r.whileTyping()
        await pass(5_000)
        expect(r.t).toMatchObject({ box: text, keys: [] })
        await r.stop()
        r.t.dialog = null
      }],
    ]
    it.each(held)('one whose Enter a Stop held back, which %s, goes first too', async (_what, hold) => {
      const r = atWork(engine)
      await hold(r, 'review 3f2a9c1', 'teammate')
      await pass(60_000)
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], queue: [], keys: [aloneKey[engine]] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['review 3f2a9c1'], queue: ['go on'] })
      expect(r.said).toEqual([])
      r.done()
    })

    // agy puts its queue back in place of what its box holds: remembered with the others, the box no longer read as theirs, the
    // person's next message was sent joined to them, and the one gone from the box was lost (#6050). Codex's Stop presses no key then.
    describe.runIf(engine === 'agy')('others queued before one whose Enter a Stop held back', () => {
      const OTHERS = ['review 3f2a9c1', 'the build is red'], LAST = 'see the log'
      const back = async (r: ReturnType<typeof atWork>, others: string[], hold: typeof held[number][1]): Promise<string> => {
        for (const text of others) await r.send(text)
        await hold(r, LAST, 'teammate')
        await pass(3_000)
        expect(r.t).toMatchObject({ box: others.join('\n'), sent: [], queue: [], keys: ['C-c'] })
        // Its mailbox has it again (messages/mailbox.ts), and tries it as a message of its own.
        const id = `team:msg:${others.length + 1}`
        expect(r.events.filter((event) => event.startsWith(id) && !event.endsWith('queued'))).toEqual([`${id} rejected`])
        return others.join('\n')
      }

      it.each(held.flatMap(([what, hold]) => [1, 2].map((count) => [what, count, hold] as const)))(
        'the Stop %s (%i before it): tried again, it goes after them, and they on their own', async (_what, count, hold) => {
          const r = atWork(engine)
          const others = await back(r, OTHERS.slice(0, count), hold)
          await r.send(LAST)
          await pass(5_000)
          expect(r.t).toMatchObject({ box: '', sent: [others], queue: [LAST], keys: ['C-c', 'Enter'] })
          expect(r.said).toEqual([])
          r.done()
        })

      it.each(['app', 'teammate', 'dial'] as const)('a message from the %s comes first: they go before it, and it is tried after both', async (from) => {
        const r = atWork(engine)
        const others = await back(r, OTHERS, held[0][1])
        await r.send('go on', from)
        await pass(5_000)
        await r.send(LAST)
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: [others], queue: ['go on', LAST], keys: ['C-c', 'Enter'] })
        r.done()
      })
    })

    // Kept with those the engine still queued, it no longer read as the box did: the person's next message was typed behind it (#6050).
    it('a Stop whose key was refused left the last one alone in the box: nothing moved, and it goes before the person\'s next message', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      r.whileTyping(() => { r.t.dialog = permission })
      await r.send('see the log')
      r.whileTyping()
      r.t.enterLease = false
      await r.stop()
      Object.assign(r.t, { enterLease: true, dialog: null })
      const next = await r.ask('go on')
      await pass(60_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: ['review 3f2a9c1', 'see the log', 'go on'], keys: ['Enter'] })
      expect(next.told()).toEqual([['sent']])
      r.done()
    })

    // Not seen on a real one.
    it.runIf(engine === 'agy')('an engine that keeps that one in its box beside the others: they are kept as it shows them, and go first together', async () => {
      const r = atWork(engine, ({ t }) => { t.working = false; t.box = [...t.queue.splice(0), t.box].filter(Boolean).join('\n') })
      await r.send('review 3f2a9c1')
      await held[0][1](r, 'see the log', 'teammate')
      await pass(30_000)
      expect(r.events.at(-1)).toBe('team:msg:2 unknown')
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1\nsee the log', sent: [], queue: [], keys: ['C-c'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1\nsee the log'], queue: ['go on'], keys: ['C-c', 'Enter'] })
      r.done()
    })

    it.each(held.flatMap(([what, hold]) => (['app', 'reply'] as const).map((from) => [from, what, hold] as const)))(
      'the person\'s own from the %s whose Enter a Stop held back, which %s, still waits for them, a teammate\'s before it or not', async (from, _what, hold) => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      r.t.queue = []
      await hold(r, 'from the person', from)
      await r.send('go on', 'app')
      await pass(60_000)
      expect(r.t).toMatchObject({ box: 'from the person', sent: [], keys: [aloneKey[engine]] })
      expect(r.said.at(-1)).toContain('prompt still holds an earlier one')
      r.done()
    })

    it('a dialog open since then: the next message is refused with its reason, as with nothing left there, and closed they go first', async () => {
      const r = atWork(engine, ({ t }) => { t.dialog = permissionOf(engine) })
      await r.send('review 3f2a9c1')
      await r.stop()
      await r.send('go on', 'app')
      // The turn went on under the dialog: the Stop says so first (#6069).
      const notStopped = engine === 'codex' ? [inlineSubmission.policy('codex')!.stop!.notStoppedText] : []
      expect(r.said).toEqual([...notStopped, messageHoldText(engine, 'permission_open')])
      await pass(60_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: ['review 3f2a9c1'], keys: ['C-c'] })
      Object.assign(r.t, { dialog: null, working: false, queue: [], box: 'review 3f2a9c1' })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['review 3f2a9c1'], queue: ['go on'] })
      expect(r.said).toHaveLength(notStopped.length + 1)
      r.done()
    })

    it('a pane that cannot be read: the next message waits a moment, then is refused with that reason, and read again they go first', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.stop()
      r.t.readable = false
      await r.send('go on', 'app')
      await pass(20_000)
      expect(r.said).toEqual([messageHoldText(engine, 'screen_unreadable')])
      r.t.readable = true
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['review 3f2a9c1'], queue: ['go on'], keys: ['C-c', 'Enter'] })
      r.done()
    })

    describe('never once the agent is another', () => {
      const other = { processIdentity: { pid: 2, startMarker: 'two' } }
      const cleared = { sessionId: 's2', boundAt: 2 }
      // In place, as the registry changes its records.
      const become = (r: ReturnType<typeof atWork>, now: object): void => {
        Object.assign(r.t.session, now)
        if (now === cleared) { r.input.rebound('a1'); r.deviceInput.rebound('a1') }
      }
      // A draft of the person's then, as no teammate's words are known there: the app's message waits for it (#6217).
      it.each([['process', other], ['conversation', cleared]])('another %s since the Stop: the same words there are the person\'s, which the next waits for', async (_what, now) => {
        const r = atWork(engine)
        await r.send('review 3f2a9c1')
        await r.stop()
        become(r, now)
        await r.send('. go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: ['C-c'] })
        r.done()
      })

      it.each([['process', other], ['conversation', cleared]])('another %s before the Stop: so are they, waited for', async (_what, now) => {
        const r = atWork(engine)
        await r.send('review 3f2a9c1')
        become(r, now)
        await r.stop()
        await r.send('. go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: ['C-c'] })
        r.done()
      })

      // The app's own put back are this process's and conversation's: in another, the same words are a draft (#6217).
      it.each([['process', other], ['conversation', cleared]])('the app\'s own put back, then another %s: the next waits for the box', async (_what, now) => {
        const r = atWork(engine)
        await r.send('from the app', 'app')
        await r.stop()
        become(r, now)
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'from the app', sent: [], keys: ['C-c'] })
        r.done()
      })

      // The engine runs on, its box as it was: its row still says that words of Harness's may be there (#6058).
      it('its agent forgotten: whose they are is not known any more, so they are not sent, and the next message waits', async () => {
        const r = atWork(engine)
        await r.send('review 3f2a9c1')
        await r.stop()
        r.done()
        await r.send('. go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: ['C-c'] })
        expect(r.said).toEqual([messageBehindText(engine)])
        r.done()
      })
    })
  })

  // Known by what one daemon remembers alone, they were a person's draft to the next: its first message was sent joined to them (#6058).
  describe.each(['agy', 'codex'] as const)('%s, over a restart of Harness', (engine) => {
    const WORDS = 'review 3f2a9c1'
    const putBack = async () => {
      const r = atWork(engine)
      await r.send(WORDS)
      await r.stop()
      expect(r.t).toMatchObject({ box: WORDS, keys: ['C-c'] })
      return r
    }
    /** The daemon that takes over: the same pane, row and terminal, and nothing in memory. */
    const restarted = async (r: ReturnType<typeof atWork>) => {
      void r.input.answerWaiting()
      await pass(1_000)
      return driven(engine, ways[engine], r)
    }

    it('their row says so, without a word of them; nothing is sent on them, and the next message waits until they are gone', async () => {
      const r = await putBack()
      expect(r.t.session.wordsInBox).toEqual({ process: r.t.session.processIdentity, at: expect.any(Number) })
      const b = await restarted(r), next = await b.ask('go on')
      await pass(60_000)
      expect(b.t).toMatchObject({ box: WORDS, sent: [], keys: ['C-c'] })
      expect(next.told()).toEqual([['waiting', messageBehindText(engine)]])
      b.t.box = ''
      await pass(2_000)
      expect(b.t).toMatchObject({ box: '', sent: ['go on'] })
      expect(b.t.session.wordsInBox).toBeUndefined()
      b.done()
    })

    it('a teammate\'s next message goes back to its mailbox meanwhile', async () => {
      const b = await restarted(await putBack())
      await b.send('see the log')
      expect(b.events).toEqual(['team:msg:1 queued', 'team:msg:1 rejected'])
      expect(b.t).toMatchObject({ box: WORDS, sent: [], keys: ['C-c'] })
      b.done()
    })

    it('sent before the next message: the mark is over with them', async () => {
      const r = await putBack()
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: [WORDS], queue: ['go on'] })
      expect(r.t.session.wordsInBox).toBeUndefined()
      r.done()
    })

    it('sent by the person\'s Enter: their turn says so, and the box is not read for it', async () => {
      const r = await putBack(), { captures } = r.t
      r.t.box = ''
      r.turn(WORDS)
      await pass(1_000)
      expect(r.t.session.wordsInBox).toBeUndefined()
      expect(r.t.captures).toBe(captures)
      r.done()
    })

    it('taken back by the person: the next turn reads the box once, and the mark is over', async () => {
      const r = await putBack()
      await pass(4_000)
      const { captures } = r.t
      r.t.box = ''
      r.turn('the person\'s own')
      await pass(1_000)
      expect(r.t.session.wordsInBox).toBeUndefined()
      expect(r.t.captures).toBe(captures + 1)
      r.done()
    })

    it('typed as the stop came, its box still not read when the stop has answered: no Enter goes in after that', async () => {
      const r = atWork(engine)
      r.whileTyping(() => { r.t.readable = false })
      const app = await r.ask('one more thing')
      const answered = r.input.answerWaiting()
      await pass(1_000)
      await answered
      expect(app.told()).toEqual([['in_prompt', messageStillWaitsText(engine)]])
      // Marked before Harness is gone, for the next daemon to find.
      expect(r.t.session.wordsInBox).toBeDefined()
      r.t.readable = true
      await pass(10_000)
      expect(r.t).toMatchObject({ box: 'one more thing', queue: [], keys: [] })
      r.done()
    })
  })

  // One engine's way was taken for all of them: behind a teammate's, Claude Code's was in the box and tried again too, to be read
  // twice; alone, or behind the person's own, one the box had let go was lost, its sender told to look for it there (#6050).
  describe('one whose Enter a Stop held back, by what each real engine did with it at that Stop\'s key', () => {
    const LAST = 'see the log', HELD = { teammate: 'review 3f2a9c1', app: 'from the person' }
    type Engine = keyof typeof ways
    /** [LAST] typed behind [before], a Stop as it is, and what its mailbox heard of it once that is over. */
    const stopped = async (engine: Engine, before: 'teammate' | 'app' | null, way = ways[engine], meanwhile?: (r: ReturnType<typeof atWork>) => Promise<void>) => {
      const r = atWork(engine)
      if (before) await r.send(HELD[before], before)
      r.whileTyping(() => { r.input.cancel('a1') })
      const id = `team:msg:${before === 'teammate' ? 2 : 1}`
      if (meanwhile) { r.input.submit('a1', LAST, id); await meanwhile(r) } else await r.send(LAST)
      r.whileTyping()
      await pass(3_000)
      return { r, heard: r.events.filter((event) => event.startsWith(id) && !event.endsWith('queued')).map((event) => event.slice(id.length + 1)) }
    }
    /** All the agent was given, in its order: read, or queued for its turn. */
    const given = (r: ReturnType<typeof atWork>): string[] => [...r.t.sent, ...r.t.queue]

    it.each<[Engine, 'teammate' | 'app' | null, string, 'unknown' | 'rejected', string[]]>([
      ['agy', null, LAST, 'unknown', [LAST, 'go on']],
      ['agy', 'teammate', HELD.teammate, 'rejected', [HELD.teammate, 'go on', LAST]],
      // The person's own words are back in their box, and theirs to go on with.
      ['agy', 'app', HELD.app, 'rejected', [`${HELD.app}go on`, LAST]],
      ['claude', null, LAST, 'unknown', [LAST, 'go on']],
      ['claude', 'teammate', LAST, 'unknown', [HELD.teammate, LAST, 'go on']],
      ['claude', 'app', LAST, 'unknown', [HELD.app, LAST, 'go on']],
      ['codex', null, LAST, 'unknown', [LAST, 'go on']],
    ])('%s, queued before it: %s\'s: each is read once, and the app\'s next message on its own', async (engine, before, box, becomes, read) => {
      const { r, heard } = await stopped(engine, before)
      expect(heard).toEqual([becomes])
      expect(r.t.box).toBe(box)
      await r.send('go on', 'app')
      await pass(5_000)
      // As its mailbox tries one it has again.
      if (becomes === 'rejected') await r.send(LAST)
      await pass(5_000)
      expect(given(r)).toEqual(read)
      expect(r.t.box).toBe('')
      expect(r.said).toEqual([])
      r.done()
    })

    it('agy, behind a teammate\'s, shows it a while yet as the key goes in: it is not taken for left there', async () => {
      const { r, heard } = await stopped('agy', 'teammate', (late, key) => { setTimeout(ways.agy, 600, late, key) })
      expect(heard).toEqual(['rejected'])
      expect(r.t.box).toBe(HELD.teammate)
      r.done()
    })

    // The dial's own route waits behind no message of the app's: what it types meanwhile, or sends first, is not taken for the Stop's doing.
    it.each<[Engine, 'teammate' | null, string[]]>([
      ['agy', null, [LAST, 'from the dial']], ['agy', 'teammate', [HELD.teammate, 'from the dial', LAST]],
      ['claude', null, [LAST, 'from the dial']], ['claude', 'teammate', [HELD.teammate, LAST, 'from the dial']],
      ['codex', null, [LAST, 'from the dial']],
    ])('%s, behind %s\'s, the dial\'s next message sent as the box is looked at: each is read once', async (engine, before, read) => {
      const { r, heard } = await stopped(engine, before, ways[engine], async (at) => {
        await pass(100)
        at.deviceInput.submit('a1', 'from the dial', 'd9')
      })
      await pass(10_000)
      if (heard[0] === 'rejected') await r.send(LAST)
      await pass(5_000)
      expect(given(r)).toEqual(read)
      r.done()
    })

    // Kept as the last one alone, its box was taken for the person's: the next message was typed behind what it showed (#6050).
    it('agy, its screen not read for two seconds: the others go first, alone, and it goes back', async () => {
      const { r, heard } = await stopped('agy', 'teammate', (at, key) => { replaces(at, key); at.t.readable = false; setTimeout(() => { at.t.readable = true }, 2_000) })
      expect(heard).toEqual(['rejected'])
      expect(r.t.box).toBe(HELD.teammate)
      await r.send('go on', 'app')
      await pass(5_000)
      await r.send(LAST)
      await pass(5_000)
      expect(given(r)).toEqual([HELD.teammate, 'go on', LAST])
      expect(r.said).toEqual([])
      r.done()
    })

    it.each([null, 'teammate'] as const)('its screen not read all that while, behind %s\'s: kept, never tried again, and read later it goes first', async (before) => {
      const { r, heard } = await stopped('claude', before, (at, key) => { runs(at, key); at.t.readable = false })
      expect(heard).toEqual(['unknown'])
      r.t.readable = true
      await r.send('go on', 'app')
      await pass(5_000)
      expect(given(r)).toEqual([...before ? [HELD.teammate] : [], LAST, 'go on'])
      r.done()
    })

    it('a second Stop leaves it so', async () => {
      const { r } = await stopped('claude', 'teammate')
      await r.stop()
      await r.send('go on', 'app')
      await pass(5_000)
      expect(given(r)).toEqual([HELD.teammate, LAST, 'go on'])
      expect(r.said).toEqual([])
      r.done()
    })
  })

  // Three messages of 200 letters take 11 rows at 80x24, and its working line was looked for in the last 16 rows alone: no turn was
  // seen going on, and the Stop pressed nothing (#6069).
  it('codex, long messages waiting on its real screen: Ctrl-C puts them back, and they go first with the next one', async () => {
    const captured = (name: string) => readFileSync(new URL(`../engines/codex/__fixtures__/stop-message-waiting-${name}-0.180.0-80x24.txt`, import.meta.url), 'utf8')
    const words = [1, 2, 3].map((n) => `later ${n} ${Array.from({ length: 40 }, (_, at) => `word${at + 1}`).join(' ')}`.slice(0, 200))
    const r = atWork('codex', (r, key) => { codex(r, key); r.t.dialog = captured('long-3-stopped') })
    for (const text of words) await r.send(text)
    r.t.dialog = captured('long-3')
    await r.stop()
    expect(r.t).toMatchObject({ working: false, box: words.join('\n'), sent: [], queue: [], keys: ['C-c'] })
    r.t.leased = () => { r.t.dialog = null }
    await r.send('go on', 'app')
    await pass(5_000)
    expect(r.t).toMatchObject({ box: '', sent: [words.join('\n')], queue: ['go on'], keys: ['C-c', 'Enter'] })
    expect(r.said).toEqual([])
    r.done()
  })

  // A Stop that presses nothing stops nothing. It left the Enter of a teammate's held back for good all the same, or that of those
  // an earlier Stop had put back, and every message after them waited for the person's hand (#6050).
  describe('codex, whose Stop presses no key', () => {
    const FIRST = 'review 3f2a9c1', LAST = 'see the log'
    const UNSENT = "Codex didn't stop: its prompt has unsent text. Clear it in Codex's terminal, then press Stop again."
    /** [LAST] typed as the Stop came, with one waiting for the turn's next step: Esc would send that one, Ctrl-C only clear the box. */
    const unsure = async ({ before = 'teammate', from = 'teammate' }: { before?: From; from?: From } = {}) => {
      const r = atWork('codex')
      await r.send(FIRST, before)
      r.whileTyping(() => { r.input.cancel('a1') })
      await r.send(LAST, from)
      r.whileTyping()
      await pass(5_000)
      expect(r.t).toMatchObject({ working: true, box: LAST, sent: [], queue: [FIRST], keys: [] })
      expect(r.said).toEqual([UNSENT])
      return r
    }

    it.each(['teammate', 'app'] as const)('unsent text over one that waits, the %s\'s: the turn goes on, and it goes before the next message, read once', async (before) => {
      const r = await unsure({ before })
      expect(r.events.at(-1)).toMatch(/^team:msg:\d unknown$/)
      const next = await r.ask('go on')
      await pass(5_000)
      expect(r.t).toMatchObject({ working: true, box: '', sent: [], queue: [FIRST, LAST, 'go on'], keys: ['Enter'] })
      expect(next.told()).toEqual([['sent']])
      expect(r.said).toEqual([UNSENT])
      r.done()
    })

    it('Stop pressed again with it there still: it is as it was', async () => {
      const r = await unsure()
      await r.stop()
      expect(r.said).toEqual([UNSENT, UNSENT])
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', queue: [FIRST, LAST, 'go on'], keys: ['Enter'] })
      r.done()
    })

    it('cleared by hand and Stop pressed again, as the person is told to: what waited is put back, and goes first alone', async () => {
      const r = await unsure()
      r.t.box = ''
      await r.stop()
      expect(r.t).toMatchObject({ working: false, box: FIRST, queue: [], keys: ['C-c'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: [FIRST], queue: ['go on'], keys: ['C-c', 'Enter'] })
      r.done()
    })

    it('the person\'s own there is theirs to send or clear: the next message waits, and is told why', async () => {
      const r = await unsure({ from: 'app' }), next = await r.ask('go on')
      await pass(60_000)
      expect(r.t).toMatchObject({ box: LAST, queue: [FIRST], keys: [] })
      expect(next.told()).toEqual([['waiting', messageBehindText('codex')]])
      r.t.box = ''
      await pass(2_000)
      expect(r.t.queue).toEqual([FIRST, 'go on'])
      expect(next.told().slice(1)).toEqual([['sent']])
      r.done()
    })

    // Its write waited for that Enter still, with nobody told, and all that was sent after it waited behind.
    it.each(['teammate', 'app'] as const)('its screen not read, as the %s\'s waits there for its Enter: what comes next is not held up unsaid', async (from) => {
      const r = atWork('codex')
      r.whileTyping(() => { r.t.readable = false })
      await r.send(LAST, from)
      r.whileTyping()
      await pass(15_000)
      await r.stop()
      expect(r.said.at(-1)).toBe('Stop did not reach this agent.')
      r.t.readable = true
      const next = await r.ask('go on')
      await pass(5_000)
      expect(r.t).toMatchObject(from === 'app' ? { box: LAST, queue: [], keys: [] } : { box: '', queue: [LAST, 'go on'], keys: ['Enter'] })
      expect(next.told()).toEqual([from === 'app' ? ['waiting', messageBehindText('codex')] : ['sent']])
      r.done()
    })

    it('nothing going on, one typed as the Stop came: it stays there, and goes before the next message', async () => {
      const r = atWork('codex')
      r.t.working = false
      r.input.onTurnEnded('a1')
      r.whileTyping(() => { r.input.cancel('a1') })
      await r.send(LAST)
      r.whileTyping()
      await pass(5_000)
      expect(r.t).toMatchObject({ box: LAST, sent: [], keys: [] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: [LAST], queue: ['go on'], keys: ['Enter'] })
      expect(r.said).toEqual([])
      r.done()
    })

    it('a Stop as a message sent before it is about to press the Enter of those put back: they are not sent for it, but for the next', async () => {
      const r = atWork('codex')
      await r.send(FIRST)
      await r.stop()
      r.t.leased = () => { r.t.leased = undefined; r.input.cancel('a1') }
      await r.ask('sent before the Stop')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: FIRST, sent: [], keys: ['C-c'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: [FIRST], queue: ['go on'], keys: ['C-c', 'Enter'] })
      r.done()
    })
  })

  // On a real agy it was pasted and sent after the Stop, and read 0.6 s later, by itself or joined to what the Stop had put back in
  // the box: the write asked for a Stop only from its last look at the pane on (#6050).
  describe.each(['agy', 'claude', 'codex'] as const)('%s: a message sent before a Stop, and not typed yet as it comes', (engine) => {
    type Run = ReturnType<typeof atWork>
    const STOPPED = 'Not sent: you pressed Stop while it waited.'
    /** The Stop comes at the [nth] [step] of the write from now. */
    const stopAt = (r: Run, step: 'checked' | 'read' | 'pasted', nth = 1): void => {
      r.t.at = (now) => { if (now === step && !--nth) { r.t.at = undefined; r.input.cancel('a1') } }
    }
    /** Where the Stop finds it: what is there before it is sent, and what comes a second after. */
    const places: Array<[string, (r: Run) => Promise<() => void> | (() => void) | void]> = [
      ['its process is checked', (r) => stopAt(r, 'checked')],
      ['its write checks the process', (r) => stopAt(r, 'checked', 2)],
      ['its write reads the pane', (r) => stopAt(r, 'read')],
      ['its paste is next', (r) => stopAt(r, 'pasted')],
      ['it waits for the pane\'s lease', (r) => { r.t.lease = false; return () => { r.input.cancel('a1'); r.t.lease = true } }],
      ['it waits for words left in the box', async (r) => {
        r.whileTyping(() => { r.t.dialog = permission })
        await r.send('from the dial', 'dial')
        r.whileTyping()
        return () => { r.input.cancel('a1'); r.t.dialog = null; r.t.box = '' }
      }],
      ['a caller holds the pane', (r) => { const release = r.input.acquireControl('a1', { forAnswer: true })!; return () => { r.input.cancel('a1'); release() } }],
    ]

    it.each(places)('as %s: it is never typed, and the app is told so once, to put its words back', async (_what, arrange) => {
      const r = atWork(engine), then = await arrange(r)
      const app = await r.ask('one more thing')
      then?.()
      await pass(30_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: [] })
      expect(r.t.keys).not.toContain('Enter')
      expect(app.counted).toEqual(['cancelled'])
      expect(app.told()).toEqual([['refused', STOPPED]])
      // An older app reads the same words as an error.
      expect(r.said).toEqual([STOPPED])
      // One sent after the Stop is typed.
      await r.send('go on', 'app')
      expect(r.t.sent).toEqual(['go on'])
      expect(r.said).toHaveLength(1)
      r.done()
    })

    // Codex's Stop presses nothing on an idle Codex, which its Ctrl-C would quit (#6069).
    it.runIf(engine === 'codex').each(places.filter(([what]) => what !== 'it waits for words left in the box'))(
      'as %s, nothing going on: never typed either, the person\'s back in the app and a teammate\'s in its mailbox', async (_what, arrange) => {
        for (const from of ['app', 'teammate'] as const) {
          const r = atWork(engine)
          r.t.working = false
          r.input.onTurnEnded('a1')
          const then = await arrange(r)
          const app = from === 'app' ? await r.ask('one more thing') : await r.send('one more thing')
          then?.()
          await pass(30_000)
          expect(r.t).toMatchObject({ box: '', sent: [], queue: [], keys: [] })
          if (app) expect(app.told()).toEqual([['refused', STOPPED]])
          else expect(r.events).toEqual(['team:msg:1 queued', 'team:msg:1 rejected'])
          expect(r.said).toEqual(app ? [STOPPED] : [])
          await r.send('go on', from)
          expect(r.t.sent).toEqual(['go on'])
          r.done()
        }
      })

    // At the first place the Stop comes as the first is sent.
    it.each(places.slice(1))('three of them, the first as %s: each is told once, in the order they were sent', async (_what, arrange) => {
      const r = atWork(engine), then = await arrange(r)
      const asked = await Promise.all(['one', 'two', 'three'].map((text) => r.ask(text)))
      then?.()
      await pass(30_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: [] })
      expect(r.outcomes).toEqual(asked.map(({ messageId }) => ({ messageId, state: 'refused', message: STOPPED })))
      expect(asked.map(({ counted }) => counted)).toEqual([['cancelled'], ['cancelled'], ['cancelled']])
      expect(r.said).toEqual([STOPPED, STOPPED, STOPPED])
      r.done()
    })

    // Harness presses it to move an agent to another account (accounts/coreDoor.ts `interrupt`): not the person's Stop.
    it('an Escape asked for by `agent_keys` takes none back: each is typed once after it', async () => {
      const r = atWork(engine)
      const press = createKeyRequest({ resolve: () => r.t.session, held: (id) => r.input.controlHeld(id), moveGate: new MoveGate(),
        key: (id, key) => r.deps.terminal.keyTerminalAction(id, key), alone: (id, until, write) => r.deviceInput.exclusiveWrite(id, until, write) })
      r.t.lease = false
      const asked = await Promise.all([r.ask('waits for its pane'), r.ask('behind it')])
      const answer = vi.fn()
      press({ agentId: 'a1', keys: ['Escape'], engine }, answer)
      await pass(2_000)
      expect(answer.mock.calls).toEqual([[{ ok: true, pressed: 1 }]])
      expect(r.t.keys).toEqual(['Escape'])
      expect(r.outcomes).toEqual([])
      r.t.lease = true
      await pass(5_000)
      expect([...r.t.sent, ...r.t.queue]).toEqual(['waits for its pane', 'behind it'])
      expect(asked.map((app) => app.told())).toEqual([[['sent']], [['sent']]])
      expect(r.said).toEqual([])
      r.done()
    })

    it.each(places)('as %s, a teammate\'s: it goes back to its mailbox, nothing of it typed', async (_what, arrange) => {
      const r = atWork(engine), then = await arrange(r)
      await r.send('review 3f2a9c1')
      then?.()
      await pass(30_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: [] })
      expect(r.events.filter((event) => event.startsWith('team:'))).toEqual([expect.stringMatching(/ queued$/), expect.stringMatching(/ rejected$/)])
      await r.send('review 3f2a9c1')
      expect(r.t.sent).toEqual(['review 3f2a9c1'])
      r.done()
    })

    it.each(places.slice(0, 4))('as %s, the dial\'s: it is never typed', async (_what, arrange) => {
      const r = atWork(engine)
      await arrange(r)
      await r.send('from the dial', 'dial')
      await pass(30_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: [] })
      expect(r.events).toEqual(['d1 queued', 'd1 rejected'])
      await r.send('go on', 'dial')
      expect(r.t.sent).toEqual(['go on'])
      r.done()
    })

    // The box holds the first by then, on an engine that puts its queue back there.
    it.each(places.slice(0, 4))('another queued by the engine, the Stop as %s: it is not typed behind that one, and nothing is sent', async (_what, arrange) => {
      const r = atWork(engine), first = await r.ask('one')
      await arrange(r)
      const second = await r.ask('two')
      await pass(30_000)
      expect(r.t).toMatchObject(engine === 'claude' ? { box: '', sent: ['one'] } : { box: 'one', sent: [] })
      expect(r.t.keys).toEqual(['C-c'])
      expect(first.told()).toEqual([['sent']])
      expect(second.told()).toEqual([['refused', STOPPED]])
      r.done()
    })

    // They would go before it, and it is not to be sent.
    it.each(places.slice(0, 4))('a teammate\'s queued by the engine, the Stop as %s: those words are not sent for it', async (_what, arrange) => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await arrange(r)
      await r.ask('two')
      await pass(30_000)
      expect(r.t).toMatchObject(engine === 'claude' ? { box: '', sent: ['review 3f2a9c1'] } : { box: 'review 3f2a9c1', sent: [] })
      expect(r.t.keys).toEqual(['C-c'])
      r.done()
    })

    it('typed as the Stop came it is cancelled; those behind its write are told so, in order, and a teammate\'s goes back', async () => {
      const r = atWork(engine)
      r.whileTyping(() => { r.input.cancel('a1') })
      const asked = ['one', 'two', 'three', 'four'].map((text) => r.ask(text))
      r.input.submit('a1', 'review 3f2a9c1', 'team:msg:9')
      await pass(5_000)
      r.whileTyping()
      const [one, ...behind] = await Promise.all(asked)
      expect(r.outcomes).toEqual([{ messageId: one!.messageId, state: 'cancelled' }, ...behind.map(({ messageId }) => ({ messageId, state: 'refused', message: STOPPED }))])
      expect(r.events).toEqual(['team:msg:9 queued', 'team:msg:9 rejected'])
      expect(r.t).toMatchObject({ box: 'one', sent: [], queue: [] })
      r.done()
    })
  })

  describe.each(['agy', 'codex'] as const)('%s: what the app that sent one is told (#6057)', (engine) => {
    const stopped = async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.stop()
      return r
    }

    // Codex's Ctrl-C put it back in the box, the message awaiting its turn: the person is told it waits there.
    it('queued when the Stop came, it was said to be sent as it was typed: said to wait in the box at most, and it is never sent by Harness', async () => {
      const r = atWork(engine), first = await r.ask('from the app')
      await r.stop()
      await pass(30 * 60_000)
      expect(first.told()).toEqual([['sent']])
      expect(first.counted).toEqual(['cancelled'])
      expect(r.t).toMatchObject({ box: 'from the app', sent: [], keys: ['C-c'] })
      // The next is typed into the box as it stands, and goes with it: its turn is what the box was read to hold, then the
      // message (#6124); agy's begins while the message is still being written.
      const next = await r.ask('what is wrong with this row?')
      expect(r.t.sent).toEqual(['from the appwhat is wrong with this row?'])
      expect(next.told()).toEqual([['sent']])
      expect(r.said).toEqual(engine === 'codex' ? [messageStillWaitsText('codex')] : [])
      r.done()
    })

    it('its Enter held back by the Stop, it is cancelled; the next is told once that it waits for it, and sent once it is cleared', async () => {
      const r = atWork(engine)
      r.whileTyping(() => { r.input.cancel('a1') })
      const first = await r.ask('from the app')
      r.whileTyping()
      const next = await r.ask('go on')
      await pass(60_000)
      expect(first.told()).toEqual([['cancelled']])
      expect(next.told()).toEqual([['waiting', messageBehindText(engine)]])
      expect(r.t).toMatchObject({ box: 'from the app', sent: [], keys: [aloneKey[engine]] })
      r.t.box = ''
      await pass(2_000)
      expect(next.told().slice(1)).toEqual([['sent']])
      expect(r.t.sent).toEqual(['go on'])
      expect(first.told()).toHaveLength(1)
      r.done()
    })

    it('behind a teammate\'s words a Stop put back, it is sent after them, once, and theirs and the dial\'s are told to no app', async () => {
      const r = await stopped(), next = await r.ask('go on')
      await pass(5_000)
      await r.send('the build is red')
      await r.send('from the dial', 'dial')
      r.input.onTurnEnded('a1'); r.deviceInput.onTurnEnded('a1')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1'], queue: ['go on', 'the build is red', 'from the dial'], keys: ['C-c', 'Enter'] })
      expect(next.told()).toEqual([['sent']])
      expect(r.outcomes).toHaveLength(1)
      r.done()
    })

    it.each([['a dialog open over them, at once', 'permission_open', 1_000], ['a pane that cannot be read, after 15 s', 'screen_unreadable', 16_000]] as const)(
      'behind them with %s: it is refused with that reason', async (_what, hold, ms) => {
        const r = await stopped()
        if (hold === 'permission_open') r.t.dialog = permissionOf(engine)
        else r.t.readable = false
        const next = await r.ask('go on')
        if (ms > 1_000) expect(next.told()).toEqual([])
        await pass(ms)
        expect(next.told()).toEqual([['refused', messageHoldText(engine, hold)]])
        expect(next.counted).toEqual(['held'])
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: ['C-c'] })
        r.done()
      })
  })

  it('agy folds them past proof: the app is told once that its message waits, and that it is sent once they are cleared (#6057)', async () => {
    const r = atWork('agy')
    r.whileTyping(() => { r.t.box = '[Pasted text #1 +32 lines]'; r.input.cancel('a1') })
    await r.send(Array.from({ length: 32 }, (_, row) => `row ${row}`).join('\n'))
    r.whileTyping()
    const next = await r.ask('go on')
    await pass(60_000)
    expect(next.told()).toEqual([['waiting', messageBehindText('agy')]])
    r.t.box = ''
    await pass(2_000)
    expect(next.told().slice(1)).toEqual([['sent']])
    r.done()
  })

  // On a real agy its list stayed open, as asked, and 10 s later the app was told that it could not be confirmed.
  it('agy opens the list a slash command asks for: it is sent, and the next is refused only while the list is open', async () => {
    const r = build('agy')
    r.t.began = () => { r.t.dialog = readFileSync(new URL('../engines/agy/__fixtures__/model-picker-1.6.3-110x32.txt', import.meta.url), 'utf8') }
    const command = await r.ask('/model')
    await pass(60_000)
    expect(command.told()).toEqual([['sent']])
    expect(r.said).toEqual([])
    const next = await r.ask('go on')
    await pass(20_000)
    expect(next.told()).toEqual([['refused', messageHoldText('agy', 'prompt_hidden')]])
    expect(r.t).toMatchObject({ box: '', sent: ['/model'], keys: [] })
    Object.assign(r.t, { dialog: null, began: undefined })
    await r.ask('go on')
    expect(r.t).toMatchObject({ sent: ['/model', 'go on'], keys: [] })
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  // A capture can fail once, around a re-attach say. With nothing left there these waited; behind a teammate's words each was lost.
  it('a screen not read once loses no message from the dial, nor a delivery (#6050)', async () => {
    for (const from of ['dial', 'delivery'] as const) {
      const r = atWork('agy')
      await r.send('review 3f2a9c1')
      await r.stop()
      let looks = 0
      // The dial looks for a dialog first: the second look is the one at the words.
      Object.defineProperty(r.t, 'readable', { get: () => ++looks !== (from === 'dial' ? 2 : 1) })
      if (from === 'dial') r.deviceInput.submit('a1', 'go on', 'd9')
      else r.input.submit('a1', 'go on', 'd9')
      await pass(10_000)
      expect(r.t, from).toMatchObject({ sent: ['review 3f2a9c1'], queue: ['go on'] })
      expect(r.events, from).not.toContain('d9 rejected')
      r.done()
    }
  })

  it('a screen not read once does not refuse a message that already waited long behind them', async () => {
    const r = atWork('agy')
    r.whileTyping(() => { r.t.box = '[Pasted text #1 +32 lines]'; r.input.cancel('a1') })
    await r.send(Array.from({ length: 32 }, (_, row) => `row ${row}`).join('\n'))
    r.whileTyping()
    await r.send('go on', 'app')
    await pass(60_000)
    r.t.readable = false
    await pass(1_000)
    r.t.readable = true
    await pass(5_000)
    expect(r.said).toEqual([messageBehindText('agy')])
    r.t.box = ''
    await pass(2_000)
    expect(r.t.sent).toEqual(['go on'])
    r.done()
  })

  // Waited for in the agent's own line of messages, it held up the person's for good, and nobody was told.
  it('folded past proof, they hold up no other teammate\'s: it goes back to its mailbox, and the person\'s next is told at once', async () => {
    const r = atWork('agy')
    // A Stop held back its Enter, and agy shows a long paste as a label.
    r.whileTyping(() => { r.t.box = '[Pasted text #1 +32 lines]'; r.input.cancel('a1') })
    await r.send(Array.from({ length: 32 }, (_, row) => `row ${row}`).join('\n'))
    r.whileTyping()
    // A label does not say whose words it holds, so the box is asked for the whole three seconds.
    await pass(3_000)
    await r.send('the build is red')
    expect(r.events.slice(-2)).toEqual(['team:msg:2 queued', 'team:msg:2 rejected'])
    await r.send('go on', 'app')
    await pass(1_000)
    expect(r.said).toEqual([messageBehindText('agy')])
    expect(r.t).toMatchObject({ box: '[Pasted text #1 +32 lines]', sent: [], keys: ['C-c'] })
    // Cleared by hand, it goes in.
    r.t.box = ''
    await pass(2_000)
    expect(r.t.sent).toEqual(['go on'])
    r.done()
  })

  it('in a box nothing reads, they hold up no other teammate\'s either', async () => {
    const r = atWork('agy')
    await r.send('review 3f2a9c1')
    await r.stop()
    vi.spyOn(r.deps.submission, 'read').mockResolvedValue(null as never)
    await r.send('the build is red')
    expect(r.events.slice(-2)).toEqual(['team:msg:2 queued', 'team:msg:2 rejected'])
    expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: ['C-c'] })
    r.done()
  })

  // A No or an Esc to what the agent asked ends its turn: Codex 0.180 puts what was typed into that turn back in its box, unsent
  // (engines/codex/__fixtures__/aborted-message-back-*), as its Stop's Ctrl-C does. Claude Code sends it on as the next turn.
  describe('a turn ended by the answer to what the agent asked', () => {
    const NOTE = 'a made-up note sent meanwhile', LAST = 'a last note, after it all'
    const captured = (name: 'open' | 'after') => readFileSync(new URL(`../engines/codex/__fixtures__/aborted-message-back-${name}-0.180.0-80x24.txt`, import.meta.url), 'utf8')
    /** Codex asks, its message typed into the turn; the No ends the turn, the message back in its box, before the answer lets
     *  the pane go (0.9 s in the run this is of). */
    const answeredNo = async (from: 'app' | 'teammate' = 'app', put = true) => {
      const r = atWork('codex')
      const first = from === 'app' ? await r.ask(NOTE) : (await r.send(NOTE), undefined)
      r.t.dialog = captured('open')
      const answer = r.input.acquireControl('a1', { forAnswer: true })!
      expect(answer).not.toBeNull()
      r.t.queue.splice(0)
      Object.assign(r.t, put ? { box: NOTE, working: false, dialog: captured('after') } : { working: false, dialog: null })
      r.input.onTurnEnded('a1', false, true)
      await pass(900)
      answer()
      return { r, first }
    }
    const reads = (r: { t: { captures: number } }) => r.t.captures

    it('a person\'s: told it waits in the box; the next message sends it first, alone, and is typed after it', async () => {
      const { r, first } = await answeredNo()
      await pass(3_000)
      // Its app heard it sent, its one ending: it is told as after a Stop.
      expect(first!.told()).toEqual([['sent']])
      expect(first!.counted).toEqual(['withheld'])
      expect(r.said).toEqual([messageStillWaitsText('codex')])
      expect(r.t).toMatchObject({ box: NOTE, sent: [], keys: [] })
      r.t.dialog = null
      await r.ask(LAST)
      await pass(5_000)
      // Its one Enter, then the next message's own, typed after it.
      expect(r.t).toMatchObject({ box: '', sent: [NOTE], queue: [LAST], keys: ['Enter'] })
      r.done()
    })

    it('a teammate\'s: the next message sends it first, alone, and is told to no app', async () => {
      const { r } = await answeredNo('teammate')
      await pass(3_000)
      expect(r.t).toMatchObject({ box: NOTE, sent: [], keys: [] })
      r.t.dialog = null
      await r.send(LAST, 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: [NOTE], queue: [LAST] })
      expect(r.said).toEqual([])
      r.done()
    })

    it('an answer to the next question, asked as the box is looked at, waits for the look and goes in', async () => {
      const { r } = await answeredNo()
      r.t.dialog = captured('open')
      let answer: (() => void) | null = null, waited = 0
      while (!answer && waited < 2_000) { answer = r.input.acquireControl('a1', { forAnswer: true }); if (!answer) { await pass(100); waited += 100 } }
      expect(answer).not.toBeNull()
      answer!()
      r.done()
    })

    it('the person typing at the computer as it looks: theirs, nothing kept or said', async () => {
      const { r, first } = await answeredNo()
      r.t.dialog = null
      r.t.box = ''
      r.input.personTyped('a1')
      r.t.box = NOTE
      await pass(3_000)
      expect(first!.told()).toEqual([['sent']])
      expect(r.said).toEqual([])
      r.done()
    })

    it('a box that never shows the words: taken as before, within the look\'s bound', async () => {
      const { r, first } = await answeredNo('app', false)
      await pass(2_000)
      expect(first!.counted).toEqual(['taken'])
      expect(first!.told()).toEqual([['sent']])
      expect(r.said).toEqual([])
      r.done()
    })

    it('the next message, sent before the answer lets the pane go, waits for the look and is typed after the words it kept', async () => {
      const r = atWork('codex'), first = await r.ask(NOTE)
      r.t.dialog = captured('open')
      const answer = r.input.acquireControl('a1', { forAnswer: true })!
      r.t.queue.splice(0)
      Object.assign(r.t, { box: NOTE, working: false, dialog: captured('after') })
      r.input.onTurnEnded('a1', false, true)
      await pass(400)
      r.t.dialog = null
      const sending = r.send(LAST, 'app')
      await pass(500)
      answer()
      await pass(6_000)
      await sending
      expect(first.counted).toEqual(['withheld'])
      expect(r.t).toMatchObject({ box: '', sent: [NOTE], queue: [LAST], keys: ['Enter'] })
      r.done()
    })

    it.each(['the question', 'the working line'])('%s still drawn as the look begins: read again until the words show', async (what) => {
      const r = atWork('codex'), first = await r.ask(NOTE)
      r.t.dialog = captured('open')
      const answer = r.input.acquireControl('a1', { forAnswer: true })!
      r.t.queue.splice(0)
      Object.assign(r.t, what === 'the question' ? { box: '', working: false } : { box: '', working: true, dialog: null })
      r.input.onTurnEnded('a1', false, true)
      await pass(900)
      answer()
      await pass(300)
      Object.assign(r.t, { box: NOTE, working: false, dialog: captured('after') })
      await pass(3_000)
      expect(first.counted).toEqual(['withheld'])
      expect(r.said).toEqual([messageStillWaitsText('codex')])
      r.done()
    })

    it('a Stop that came and went before the look: nothing kept, as after a Stop', async () => {
      const r = atWork('codex'), first = await r.ask(NOTE)
      r.t.dialog = captured('open')
      const answer = r.input.acquireControl('a1', { forAnswer: true })!
      r.t.queue.splice(0)
      Object.assign(r.t, { box: NOTE, working: false, dialog: captured('after') })
      r.input.onTurnEnded('a1', false, true)
      // The person's Stop, which finds the turn over: it presses nothing, and its mark stays.
      void r.input.cancel('a1')
      await pass(900)
      answer()
      await pass(3_000)
      expect(first.counted).toEqual(['taken'])
      expect(r.said).not.toContain(messageStillWaitsText('codex'))
      r.done()
    })

    it('a read of the box that never answers lets the pane go at the look\'s bound', async () => {
      const r = atWork('codex')
      await r.ask(NOTE)
      r.t.dialog = captured('open')
      const answer = r.input.acquireControl('a1', { forAnswer: true })!
      r.t.queue.splice(0)
      Object.assign(r.t, { box: NOTE, working: false, dialog: captured('after') })
      r.input.onTurnEnded('a1', false, true)
      vi.spyOn(r.deps.submission, 'read').mockReturnValue(new Promise(() => {}))
      answer()
      await pass(2_000)
      const next = r.input.acquireControl('a1', { forAnswer: true })
      expect(next).not.toBeNull()
      next?.()
      r.done()
    })

    it('words the box may hold, not provably: kept and told too, and the next message presses nothing on them', async () => {
      const r = atWork('codex'), first = await r.ask(NOTE)
      r.t.dialog = captured('open')
      const answer = r.input.acquireControl('a1', { forAnswer: true })!
      r.t.queue.splice(0)
      Object.assign(r.t, { box: NOTE, working: false, dialog: captured('after') })
      const read = r.deps.submission.read.bind(r.deps.submission)
      vi.spyOn(r.deps.submission, 'read').mockImplementation(async (...asked) => {
        const reading = await read(...asked)
        return reading?.box === 'own' ? { ...reading, box: 'maybe' } : reading
      })
      r.input.onTurnEnded('a1', false, true)
      answer()
      await pass(3_000)
      expect(first.counted).toEqual(['withheld'])
      expect(r.said).toEqual([messageStillWaitsText('codex')])
      r.t.dialog = null
      await r.ask(LAST)
      await pass(5_000)
      expect(r.t).toMatchObject({ box: NOTE, sent: [], keys: [] })
      r.done()
    })

    it('a turn that ends as ever, or Claude Code\'s, is not looked at', async () => {
      for (const [engine, aborted] of [['codex', false], ['claude', true]] as const) {
        const r = atWork(engine), first = await r.ask(NOTE)
        const before = reads(r)
        r.input.onTurnEnded('a1', false, aborted)
        expect(first.counted).toEqual(['taken'])
        await pass(3_000)
        expect(reads(r)).toBe(before)
        r.done()
      }
    })
  })

  describe('claude, which runs them itself', () => {
    it('lets them go: the next message is typed once, alone', async () => {
      const r = atWork('claude')
      await r.send('review 3f2a9c1')
      await r.send('the build is red')
      await r.stop()
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1\nthe build is red'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1\nthe build is red'], queue: ['go on'], keys: ['C-c'] })
      r.done()
    })

    // The person's own from an app began the turn, and a Stop before its first word put that prompt back in the box: the next
    // message goes in with it, as the queued ones a Stop put back do (Builder07's look at 071aa2ad76).
    it('the app\'s own began the turn, a Stop before its first word: the next goes in with it', async () => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      await r.stop()
      expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the app', 'from the appgo on'])
      r.done()
    })

    it('the app\'s own began the turn, another into it, two Stops: the next goes in with the second', async () => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      await r.send('and this', 'app')
      await r.stop()
      await r.stop()
      expect(r.t).toMatchObject({ box: 'and this', sent: ['from the app', 'and this'] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the app', 'and this', 'and thisgo on'])
      r.done()
    })

    it.each<[string, (r: ReturnType<typeof driven>) => void]>([
      ['a key on the computer', (r) => { r.input.personTyped('a1') }],
      ['a letter more', (r) => { r.t.box += '!' }],
    ])('the app\'s own began the turn, a Stop, then %s: the next waits for the box', async (_what, since) => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      await r.stop()
      since(r)
      const box = r.t.box
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box, sent: ['from the app'] })
      r.done()
    })

    // A teammate's words, which Claude Code ran as a turn of their own at the first Stop: the second puts that turn's prompt
    // back in the box. No Stop put them back from the queue, so nothing says they are Harness's as they stand: the app's
    // next message waits for the box, as for a draft (#6217), and nothing is typed onto them.
    it('a second Stop, of the turn they began: the app\'s next message waits for the box', async () => {
      const r = atWork('claude')
      await r.send('review 3f2a9c1')
      await r.stop()
      await r.stop()
      await r.send('. go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['review 3f2a9c1'])
      expect(r.t.box).toBe('review 3f2a9c1')
      expect(r.said).toEqual([])
      r.done()
    })
  })
})
