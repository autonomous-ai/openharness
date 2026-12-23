import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession, WordsInBox } from '../lib/registry.js'
import { LEFT_IN_BOX, LEFT_UNREAD, LEFT_UNREADABLE, LEFT_UNSURE, PANE_WAIT_MAX_MS } from '../lib/sessionInput.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import { terminalEnterWithheld, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { createInput, messageWriter, type InputDeps } from './input.js'
import { LeftInBox, MARK_MAX_MS } from './leftInBox.js'

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed', value: undefined } as never
const rule = '─'.repeat(60)
const screens = {
  claude: (...rows: string[]) => ['● Done.', '', rule, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  ? for shortcuts'].join('\n'),
  codex: (...rows: string[]) => ['• Done.', '', rule, `\u001b[1m›\u001b[22m ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  gpt-5.2 default · ~/work'].join('\n'),
}
const permission = ['● Bash(rm x)', '', rule, ' Bash command', '', '   rm x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n')

/** An agent whose box is what is typed into it: an Enter sends it, as an engine's does. */
function agent(engine: 'claude' | 'codex') {
  const t = { box: '', dialog: null as string | null, readable: true, sent: [] as string[], keys: [] as string[], captures: 0,
    session: { agentId: 'a1', engine, sessionId: 's1', boundAt: 1, processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [] } as unknown as RegisteredSession,
    enterLease: true, deaf: false, leased: undefined as (() => void) | undefined }
  const press = (): void => { if (t.deaf) return; if (t.box) t.sent.push(t.box); t.box = '' }
  const deps = {
    readScreen: readInlineScreen, submission: inlineSubmission, resolve: () => t.session,
    // As the registry keeps it (`setWordsInBox`): on the row alone, and only of the row's own process.
    mark: (_id: string, mark: WordsInBox | null): void => {
      if (!t.session || (mark && !sameProcessIdentity(mark.process, t.session.processIdentity))) return
      if (mark) t.session.wordsInBox = structuredClone(mark)
      else delete t.session.wordsInBox
    },
    terminal: {
      validateTerminal: async () => true,
      captureTerminal: async () => ++t.captures && !t.readable ? null : t.dialog ?? screens[engine](...t.box.split('\n')),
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

it('keeps nothing for an engine whose box is not read', () => {
  const left = new LeftInBox({ submission: inlineSubmission, resolve: () => undefined } as never)
  left.typed({ agentId: 'a1', engine: 'gemini' } as never, 'words')
  expect(left.has('a1')).toBe(false)
})

/** Both routes over one memory, as the core builds them: the person's messages and the dial's. */
describe('the two routes into one box', () => {
  const build = (engine: 'claude' | 'codex' = 'codex') => {
    const a = agent(engine)
    const said: string[] = [], events: string[] = []
    const { input, deviceInput } = createInput({ ...a.deps, terminal: { ...a.deps.terminal, pinTerminalControl: () => () => {} },
      byAgent: () => a.t.session, markWordsInBox: a.deps.mark, deliveries: { settled: () => {}, canWrite: () => true }, agentIdFor: (id: string) => id, emit: () => {}, openTurn: async () => [],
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
