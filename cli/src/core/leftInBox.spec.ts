import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession, WordsInBox } from '../lib/registry.js'
import { BOX_NOT_EMPTY, LEFT_IN_BOX, LEFT_UNKNOWN, LEFT_UNREAD, LEFT_UNREADABLE, LEFT_UNSURE, NOT_CONFIRMED, PANE_WAIT_MAX_MS, STOPPED_FIRST, type MessageReceipt, type StopSource } from '../lib/sessionInput.js'
import { messageBehindText, messageHoldText, messageStillWaitsText, messageUnreadableText, messageWaitsText, partBehindText, picturesLeftText, wordsBehindText } from '../lib/messageHolds.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import { terminalActionNotStarted, terminalEnterWithheld, TERMINAL_LEASE_REFUSED, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { MoveGate } from '../lib/hostMove/gate.js'
import { CLAUDE_REWIND_LIST } from '../lib/__fixtures__/rewindPickers.js'
import { sessionBinding } from './engines/sessionBinding.js'
import { createInput, createKeyRequest, messageWriter, type InputDeps } from './input.js'
import { LeftInBox, MARK_MAX_MS, MAX_STOPS } from './leftInBox.js'

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed', value: undefined } as never
const rule = '─'.repeat(60)
const screens = {
  claude: (...rows: string[]) => ['● Done.', '', '✻ Brewed for 3s · done 8:41 AM', '', rule, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  ? for shortcuts'].join('\n'),
  codex: (...rows: string[]) => ['• Done.', '', rule, `\u001b[1m›\u001b[22m ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  gpt-5.2 default · ~/work'].join('\n'),
  agy: (...rows: string[]) => ['  Done.', '', rule, `> ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, ...rows[0] ? [] : ['? for shortcuts      Gemini 4 Neon · high']].join('\n'),
}
/** What Codex draws over its box in a turn: its working line, its seconds and `to interrupt)` dim, and what it holds for the turn's next step
 *  (engines/codex/__fixtures__/stop-message-waiting-*): its Stop reads both (#6069). */
const codexAtWork = (waiting: string[]) => ['• Working \u001b[2m(2s • \u001b[0;1mesc\u001b[0;2m to interrupt)\u001b[0m · 1 background terminal running · /ps to view…', '', ...waiting.length
  ? ['• Messages to be submitted after next tool call (press esc to interrupt and send', '  immediately)', ...waiting.map((text) => `  ↳ ${text.replaceAll('\n', '\n    ')}`), ''] : [], ''].join('\n')
/** What each draws there: Claude Code's spinner a blank row over its box, agy's right on it, or on the rows of its queue. */
const atWorkOf = { codex: codexAtWork, claude: () => '✻ Working… (3s)\n\n', agy: (waiting: string[]) => ['⠋ Working…', ...waiting.map((text) => `▸ ${text.split('\n')[0]}`), ''].join('\n') }
const permission = ['● Bash(rm x)', '', rule, ' Bash command', '', '   rm x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n')
/** The permission an engine itself draws: agy's own, as its reader reads no other engine's dialog as one (#6060). */
const permissionOf = (engine: string): string => engine === 'agy'
  ? readFileSync(new URL('../engines/agy/__fixtures__/permission-1.6.3-80x30.txt', import.meta.url), 'utf8') : permission

/** An agent whose box is what is typed into it: an Enter sends it, as an engine's does, or queues it behind the turn it works on. */
function agent(engine: 'claude' | 'codex' | 'agy') {
  const t = { box: '', /** What a connected IDE has open, drawn before what the box holds. */ chip: '', dialog: null as string | null, readable: true, sent: [] as string[], keys: [] as string[], captures: 0,
    working: false, queue: [] as string[], began: undefined as ((text: string) => void) | undefined, stopped: undefined as ((key: string) => void) | undefined,
    session: { agentId: 'a1', engine, sessionId: 's1', boundAt: 1, processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [] } as unknown as RegisteredSession,
    /** A screen is read only for the record as it stands, as core/engines/screens.ts does. */ fenced: false, enterLease: true, deaf: false, leased: undefined as (() => void) | undefined, /** The box is read, before its one Enter as words sent again (#6394). */ sized: undefined as (() => void) | undefined,
    /** The transcript's lines not yet read, read now (Watcher.pollSession): the turn's record as the core sees it. */
    drain: async (_sessionId: string): Promise<void> => {},
    /** A message's paste gets the pane's lease. `at`: told of each step on its way there. */
    lease: true, at: undefined as ((step: 'checked' | 'read' | 'pasted') => void) | undefined, /** Pictures it numbered. */ pictures: 0,
    /** Its rows as they wrap in the box. */ wraps: (box: string): string => box }
  const press = (): void => {
    if (t.deaf) return
    const { box } = t
    t.box = ''
    if (box && t.working) t.queue.push(box)
    else if (box) { t.sent.push(box); t.began?.(box) }
  }
  const drawn = (): string => {
    const screen = screens[engine](...t.wraps(t.chip + t.box).split('\n'))
    // Between what it said and its box: its Stop reads up from the box, and a row of the conversation ends that read.
    return t.working ? screen.replace(/^(.*Done\.\n\n)(?:✻ Brewed.*\n\n)?/, (_all, said: string) => said + atWorkOf[engine](t.queue)) : screen
  }
  const deps = {
    readScreen: (async (session, capture) => t.fenced && sessionBinding(session) !== sessionBinding(t.session) ? null : readInlineScreen(session, capture)) as typeof readInlineScreen,
    submission: inlineSubmission, resolve: () => t.session,
    // As the registry keeps it (`setWordsInBox`): on the row alone, and only of the row's own process.
    mark: (_id: string, mark: WordsInBox | null): void => {
      if (!t.session || (mark && !sameProcessIdentity(mark.process, t.session.processIdentity))) return
      if (mark) t.session.wordsInBox = structuredClone(mark)
      else delete t.session.wordsInBox
    },
    terminal: {
      validateTerminal: async () => { t.at?.('checked'); return true },
      captureTerminal: async () => { t.captures++; t.at?.('read'); return !t.readable ? null : t.dialog ?? drawn() },
      captureSized: async () => { t.sized?.(); return !t.readable ? null : { text: t.dialog ?? drawn(), pane: { cols: 60, rows: 24, alternate: false } } },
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
        // Claude Code opens its label at the same paste (`paste again to expand`, pasted-lines-again-2.1.358).
        if (engine === 'claude' && t.box === `[Pasted text #1 +${text.split('\n').length - 1} lines]`) t.box = ''
        // Claude Code draws a picture's quoted path pasted alone as its next mark (#6162).
        t.box += engine === 'claude' && /^'\/.*'$/.test(text) ? `[Image #${++t.pictures}]` : text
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

  // The core's own reader answers for the record it is given, as it stands; the row a restart publishes is a new one (#6417).
  const restarting = (coming: Partial<RegisteredSession> = { launch: { state: 'ready' }, awaitsEngine: '4242:1766000000' }) => {
    const a = agent(engine)
    a.t.fenced = true
    const published = a.t.session
    a.t.session = { ...published, processIdentity: null, ...coming }
    const seen = (pid: number, bound: Partial<RegisteredSession> = {}): void => {
      a.t.session = { ...published, launch: { state: 'ready' }, processIdentity: { pid, startMarker: String(pid) } as never, ...bound }
    }
    return { ...a, seen }
  }

  // An agent restored after its computer or terminal server went keeps its conversation too, its launch starting.
  it.each<[string, Partial<RegisteredSession> | undefined, Partial<RegisteredSession>]>([
    ['a restart waits for its engine', undefined, {}],
    ['a restart waits for its engine, which opens a new conversation', undefined, { sessionId: 's2', boundAt: 2 }],
    ['a restored agent waits for its engine', { launch: { state: 'starting' } }, {}],
  ])('typed as %s, it is sent once that is seen, and the next message by itself', async (_what, coming, bound) => {
    vi.useFakeTimers()
    try {
      const a = restarting(coming)
      a.whileTyping(() => a.seen(2, bound))
      const send = async (text: string) => { const sent = a.write('a1', text); await vi.advanceTimersByTimeAsync(10_000); return sent }
      const first = await send('the first ask')
      a.whileTyping()
      // Its screen is never read as the old conversation's: the Enter waits for the next look, which sends the words first.
      if (bound.sessionId) expect(await send('the second ask')).toMatchObject({ dispatch: 'not_started', reason: LEFT_IN_BOX })
      else expect(first).toEqual(ok)
      await send('the second ask')
      expect(a.t.sent).toEqual(['the first ask', 'the second ask'])
    } finally { vi.useRealTimers() }
  })

  // A row changes in place: read under it as it now stands, the box another process drew took the Enter.
  it('typed into one process, its Enter never goes to another that took its place meanwhile', async () => {
    vi.useFakeTimers()
    try {
      const a = agent(engine)
      a.whileTyping(() => { a.t.session.processIdentity = { pid: 2, startMarker: 'two' } as never })
      const written = a.write('a1', 'the first ask')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await written).toMatchObject({ reason: 'enter_withheld:screen_unreadable' })
      expect(a.t.sent).toEqual([])
      // Claude Code's permission over a box with exactly these words lets their Enter in, in their own process alone.
      const over = agent(engine)
      over.whileTyping(() => {
        over.t.session.processIdentity = { pid: 2, startMarker: 'two' } as never
        over.t.dialog = readFileSync(new URL('../engines/claude/__fixtures__/draft-permission-2.1.358-80x24.txt', import.meta.url), 'utf8').replace('half a made-up sentence', 'the first ask')
      })
      const third = over.write('a1', 'the first ask')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await third).toMatchObject({ reason: expect.stringContaining('enter_withheld:') })
      expect(over.t.sent).toEqual([])
      const b = restarting()
      // Its first engine is seen, on a screen not read yet; then another's.
      b.t.readable = true
      b.whileTyping(() => { b.t.readable = false; b.seen(2); setTimeout(() => { b.t.readable = true; b.t.session.processIdentity = { pid: 3, startMarker: '3' } as never }, 1_000) })
      const second = b.write('a1', 'the first ask')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await second).toMatchObject({ reason: 'enter_withheld:screen_unreadable' })
      expect(b.t.sent).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it.each<[string, Partial<RegisteredSession> | undefined, Partial<RegisteredSession>]>([
    ['no engine was on its way', { launch: { state: 'ready' } }, {}],
    ['the agent is in another pane since', undefined, { tmuxPane: '%10' }],
  ])('typed with no process named, it is no later one\'s when %s', async (_what, coming, bound) => {
    const a = restarting(coming)
    a.t.box = 'the first ask'
    a.left.typed(a.t.session, 'the first ask')
    a.seen(2, bound)
    expect(await a.left.look('a1')).toEqual({ end: 'lost' })
    expect(a.t).toMatchObject({ box: 'the first ask', sent: [], keys: [] })
  })

  it('typed as a restart waits for its engine, it stays that engine\'s: never the next one\'s, nor sent there', async () => {
    const a = restarting()
    a.t.box = 'the first ask'
    a.left.typed(a.t.session, 'the first ask')
    a.t.enterLease = false
    a.seen(2)
    // Marked for the next daemon at once, whatever is open over the box.
    a.t.dialog = permission
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_IN_BOX })
    expect(a.t.session.wordsInBox).toMatchObject({ process: { pid: 2 } })
    a.t.dialog = null
    a.t.enterLease = true
    a.seen(3)
    expect(await a.left.look('a1')).toEqual({ end: 'lost' })
    expect(a.t).toMatchObject({ box: 'the first ask', sent: [], keys: [] })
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

  it('an Enter never seen taken marks the row, and no daemon after presses another', async () => {
    const a = agent(engine)
    a.left.keep('a1', 'go on')
    expect(a.t.session.wordsInBox).toEqual({ process: a.t.session.processIdentity, at: start, entered: true })
    const b = restarted()
    b.t.session.wordsInBox = a.t.session.wordsInBox
    b.t.box = 'go on'
    expect(await b.write('a1', 'go on')).toMatchObject({ dispatch: 'not_started', reason: LEFT_UNKNOWN })
    expect(b.t).toMatchObject({ box: 'go on', keys: [], sent: [] })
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

  it.each(['go on', 'a draft of the person\'s'])('after a restart, "%s" in the box makes any other message wait, and gets no Enter', async (box) => {
    const b = restarted()
    b.t.box = box
    expect(b.left.has('a1')).toBe(true)
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNKNOWN })
    expect(await b.write('a1', 'go on then')).toMatchObject({ dispatch: 'not_started' })
    // Neither a turn nor a message given up says whose they are.
    await b.left.turnStarted('a1', 'go on')
    expect(b.left.again('a1', 'go on')).toBe(false)
    b.left.keep('a1', 'go on')
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNKNOWN })
    expect(b.t).toMatchObject({ box, keys: [], sent: [] })
    expect(b.t.session.wordsInBox).toBeDefined()
  })

  it('after a restart, a message given up does not pass for the words already there', async () => {
    const b = restarted()
    b.left.keep('a1', 'go on')
    expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNKNOWN })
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
    expect(await a.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNKNOWN })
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

/** Whether what [left] keeps are a teammate's words that a Stop left there, which the next message sends. */
const back = (left: LeftInBox): boolean => left['left'].get('a1')?.back === true

it('what the box no longer holds gives way to the others, or to nothing; words the dial typed there since stay the ones kept', () => {
  const { t, left } = agent('claude')
  const kept = () => [left.has('a1'), back(left)]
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
    expect([fresh.has('a1'), back(fresh), t.session.wordsInBox]).toEqual([true, false, mark])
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
  expect([left.has('a1'), back(left), t.session.wordsInBox]).toEqual([true, false, expect.anything()])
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

it('an engine whose box is not read is not looked at for the same words: they are typed (#6394)', async () => {
  const r = agent('claude'), captures = vi.fn(async () => null)
  Object.assign(r.t.session, { engine: 'gemini' })
  r.deps.terminal.captureSized = captures
  const asked = r.left.enterSame(r.t.session, 'the words', { held: async () => null, pressing: () => {}, enters: () => true })
  expect(await asked).toBeNull()
  expect(captures).not.toHaveBeenCalled()
})

it('keeps nothing for an engine whose box is not read', () => {
  const left = new LeftInBox({ submission: inlineSubmission, resolve: () => undefined } as never)
  left.typed({ agentId: 'a1', engine: 'gemini' } as never, 'words')
  expect(left.has('a1')).toBe(false)
})

it('of the boxes something went into, past a bound only those of agents still here are kept (#6394)', () => {
  const session = { agentId: 'here', engine: 'claude', sessionId: 's', runtimes: [] } as unknown as RegisteredSession
  const left = new LeftInBox({ submission: inlineSubmission, resolve: (id: string) => id === 'here' ? session : undefined } as never)
  left.touch('here')
  for (let i = 1; i < MAX_STOPS; i++) left.touch(`gone ${i}`)
  expect([left.opensToTeam('here'), left.opensToTeam('gone 1')]).toEqual([false, false])
  left.touch('one more')
  expect([left.opensToTeam('here'), left.opensToTeam('gone 1')]).toEqual([false, true])
})

/** Both routes over one memory, as the core builds them: the person's messages and the dial's. */
const build = (engine: 'claude' | 'codex' | 'agy' = 'codex', a: ReturnType<typeof agent> = agent(engine), deliveries: object = {}) => {
  const said: string[] = [], events: string[] = [], outcomes: Array<{ messageId: string; state: string; message?: string }> = []
  const { input, deviceInput, messageRequest } = createInput({ ...a.deps, terminal: { ...a.deps.terminal, pinTerminalControl: () => () => {} },
    byAgent: () => a.t.session, markWordsInBox: a.deps.mark, drain: (sessionId: string) => a.t.drain(sessionId), deliveries: { settled: () => {}, canWrite: () => true, ...deliveries }, agentIdFor: (id: string) => id, emit: () => {}, openTurn: async () => [],
    device: () => ({ delivery: (e: { deliveryId: string; state: string }) => { events.push(`${e.deliveryId} ${e.state}`) }, inputDispatched: () => {}, inputStatus: () => {}, agentGone: () => {} }),
    clients: { send: (f: { type: string; payload: never }) => { f.type === 'message_outcome' ? outcomes.push(f.payload) : said.push((f.payload as { message: string }).message) }, sendCommander: () => {} },
  } as unknown as InputDeps)
  /** A message as an app sends it, with its own id (#6057): what it is told of it, and what it is counted as. [marksPuts]: from
   *  an app that marks its own puts (#6217), which alone a Stop's prompt is replaced for (#6252). */
  const ask = async (content: string, marksPuts = false) => {
    const messageId = randomUUID(), counted: string[] = []
    messageRequest({ agentId: 'a1', content, messageId, ...marksPuts && { marksPuts } }, (outcome) => { counted.push(outcome) }, marksPuts ? 'identity-app' : null)
    await pass(1_000)
    return { messageId, counted, told: () => outcomes.filter((outcome) => outcome.messageId === messageId).map(({ state, message }) => message ? [state, message] : [state]) }
  }
  return { ...a, input, deviceInput, messageRequest, said, events, outcomes, ask }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

// Real screens, their box holding what is sent again (#6394).
describe('words an earlier daemon left in the box, on a screen that says more', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const shown = (engine: 'claude' | 'codex', box: string, screen: string) => {
    const r = build(engine)
    Object.assign(r.t, { box, dialog: screen })
    return r
  }
  const end = (r: ReturnType<typeof build>) => { r.input.forget('a1'); r.deviceInput.forget('a1') }
  const claude = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}`, import.meta.url), 'utf8')

  // An Enter there ends the wait and runs on the limited account (#5661).
  it.each(['a teammate', 'a delivery', 'the dial'])('Claude Code waits for a limit\'s reset: no Enter for %s', async (from) => {
    const words = 'fix the login page', limit = claude('limit-wait-2.1.354-80x24.txt'), at = limit.lastIndexOf('❯')
    const r = shown('claude', words, `${limit.slice(0, at)}❯ ${words}${limit.slice(at + 1).replace(/^[^\n]*/, '')}`)
    if (from === 'the dial') r.deviceInput.submit('a1', words, 'd1')
    else r.input.submit('a1', words, from === 'a teammate' ? 'team:msg:1:1' : 'd9')
    await pass(5_000)
    expect(r.t).toMatchObject({ box: words, keys: [], sent: [] })
    end(r)
  })

  it.each(['a teammate', 'a delivery', 'the dial'])('nor where its first row is empty, for %s', async (from) => {
    const words = '\nfix the login page', limit = claude('limit-wait-2.1.354-80x24.txt'), at = limit.lastIndexOf('❯')
    const r = shown('claude', words, `${limit.slice(0, at)}❯ \n  fix the login page${limit.slice(at + 1).replace(/^[^\n]*/, '')}`)
    if (from === 'the dial') r.deviceInput.submit('a1', words, 'd1')
    else r.input.submit('a1', words, from === 'a teammate' ? 'team:msg:1:1' : 'd9')
    await pass(5_000)
    expect(r.t).toMatchObject({ box: words, keys: [], sent: [] })
    end(r)
  })

  // Nothing was typed there: the message is, as today.
  it.each(['claude', 'codex'] as const)('%s, a suggestion over two rows that reads as the message, or a part of it: it is typed', async (engine) => {
    for (const words of ['run the uploader tests and fix the ones that fail', 'please run the uploader tests and fix the ones that fail today']) for (const unseen of [false, true]) {
      const [marker, foot] = engine === 'claude' ? ['❯', '  ? for shortcuts'] : ['\u001b[1m›\u001b[22m', '  gpt-5.2 default · ~/work']
      const a = shown(engine, '', ['● Done.', '', '─'.repeat(32), `${marker} \u001b[2mrun the uploader tests and\u001b[22m`, '  \u001b[2mfix the ones that fail\u001b[22m', '─'.repeat(32), foot].join('\n'))
      const { submitTerminalAction, captureSized } = a.deps.terminal
      a.deps.terminal.submitTerminalAction = async (...args) => { a.t.dialog = null; return submitTerminalAction(...args) }
      if (unseen) a.deps.terminal.captureSized = async () => { a.deps.terminal.captureSized = captureSized; return null }
      const r = build(engine, a)
      await r.ask(words, true)
      await pass(3_000)
      expect(r.t).toMatchObject({ box: '', sent: [words] })
      end(r)
    }
  })

  it.each([true, false])('a message its box is too short to show whole: nothing is typed behind it (an app that marks its puts: %s)', async (marksPuts) => {
    const unit = 'Please review the retry change in the uploader, then run the tests for the queue and tell me which ones fail; kiểm tra lại giúp em phần thử lại → rồi báo kết quả. '
    const words = `${unit.repeat(12)}Please review the retry change in`, r = shown('claude', words, claude('capped-draft-2.1.339-100x27.txt'))
    // A look that fails says no more of it.
    const { captureSized } = r.deps.terminal
    let looks = 0
    r.deps.terminal.captureSized = async () => (looks++ ? captureSized() : null)
    const told = await build('claude', r).ask(words, marksPuts)
    await pass(5_000)
    expect(looks).toBeGreaterThan(1)
    expect(r.t).toMatchObject({ box: words, sent: [], keys: [] })
    expect(told.told()).toEqual([['waiting', wordsBehindText('claude')]])
    end(r)
  })

  it.each(['draft-permission', 'draft-question', 'draft-plan', 'draft-mcp-form'])('Claude Code\'s %s drawn over the box that holds the message: no Enter, nothing typed', async (name) => {
    for (const marksPuts of [true, false]) {
      const words = 'half a made-up sentence', r = shown('claude', words, claude(`${name}-2.1.358-80x24.txt`))
      await r.ask(words, marksPuts)
      await pass(10_000)
      expect(r.t).toMatchObject({ box: words, sent: [], keys: [] })
      end(r)
    }
  })

  // Words typed, though a row in sight is coloured or dim as a suggestion's is: a command's name in agy, and over a box cut
  // above its marker the last message's own rows.
  it.each(['agy, a command alone', 'Claude Code, a box cut short under an interrupted turn', 'Claude Code, a box cut short under a message drawn dim'])('%s: the message waits, and is told of the words', async (what) => {
    const rows = (engine: string, name: string) => readFileSync(new URL(`../engines/${engine}/__fixtures__/${name}`, import.meta.url), 'utf8').split('\n')
    const engine = what.startsWith('agy') ? 'agy' as const : 'claude' as const, r = build(engine)
    let words = '/btw'
    if (engine === 'agy') r.t.dialog = rows('agy', 'draft-slash-two-rows-1.6.3-110x40.txt').filter((row) => !row.includes('second row')).join('\n')
    else {
      const screen = rows('claude', 'capped-draft-renamed-2.1.339-100x27.txt'), plain = screen.map((row) => row.replace(/\u001b\[[0-9;:]*m/g, '').trimEnd())
      const last = plain.findLastIndex((row) => row.includes('❯'))
      if (what.endsWith('dim')) screen[last] = '❯ \u001b[2mMessage from @sender: the build is red\u001b[22m'
      else screen[last + 2] = '\u001b[2m∷ Interrupted · What should Claude do instead?\u001b[22m'
      const top = plain.findIndex((row) => /↑ \d+ more/.test(row)), bottom = plain.findIndex((row, i) => i > top && /^─{3,}/.test(row))
      words = `so ${plain.slice(top + 1, bottom).map((row) => row.trim()).join(' ')}`
      r.t.dialog = screen.join('\n')
    }
    r.t.box = words
    const told = await r.ask(words, false)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: words, sent: [], keys: [] })
    expect(told.told()).toEqual([['waiting', wordsBehindText(engine)]])
    end(r)
  })

  // Its pictures are sent as paths, and the box shows marks: which ones, nothing says.
  it.each(['claude', 'codex'] as const)('%s, a message with a picture, its mark and words in the box: nothing is typed behind them', async (engine) => {
    const r = agent(engine), pictures = { files: ['/kept/a.png'], words: 'look at it' }
    r.t.box = '[Image #1]look at it'
    expect(await r.write('a1', '[Image #]look at it', undefined, undefined, { goes: () => true, at: () => {}, pictures })).toMatchObject({ dispatch: 'not_started', reason: LEFT_UNKNOWN })
    expect(r.t).toMatchObject({ box: '[Image #1]look at it', keys: [] })
  })

  it('a person\'s message a No put back in Codex\'s box: a teammate\'s message does not send it', async () => {
    const r = build('codex')
    r.t.working = true
    r.input.onTurnStarted('a1', 'earlier work')
    await r.ask('fix the login page', true)
    Object.assign(r.t, { working: false, box: r.t.queue.join('\n'), queue: [] })
    r.input.onTurnEnded('a1', true, true)
    await pass(3_000)
    r.input.submit('a1', 'a note', 'team:msg:1:1')
    await pass(900)
    expect(r.t).toMatchObject({ box: 'fix the login page', sent: [] })
    end(r)
  })

  // Not finished when left from before a restart, such a prompt is still the app's own to take the place of (#6252).
  it.each(['use [...new Set(ids)] in the loader', 'why does it draw [Pasted text]?'])('Claude Code, "%s" put back by a Stop: the next message takes its place', async (prompt) => {
    const r = build('claude')
    let escaped: number | undefined
    r.t.began = (text) => { r.t.working = true; setTimeout(() => { r.input.onTurnStarted('a1', text); r.deviceInput.onTurnStarted('a1', text) }, 50) }
    r.t.stopped = (key) => {
      const last = escaped
      if (key === 'Escape') escaped = Date.now()
      if (r.t.working) Object.assign(r.t, { working: false, box: r.t.box || r.t.sent.at(-1)! })
      else if (last !== undefined && Date.now() - last < 800) r.t.box = ''
    }
    const send = async (text: string) => { r.input.submit('a1', text, undefined, undefined, { client: 'identity-app' }); await pass(1_000) }
    await send(prompt)
    r.input.cancel('a1')
    await pass(1_000)
    expect(r.t.box).toBe(prompt)
    await send('go on')
    await pass(5_000)
    expect(r.t.sent).toEqual([prompt, 'go on'])
    end(r)
  })

  // Codex draws a draft that starts with a number as it does a picker's row, and the last message over it as a box.
  it.each(['a teammate', 'an app', 'an older app'])('Codex, a draft that starts with a number under the same message sent before: no Enter for %s', async (from) => {
    const shade = '\u001b[38;2;245;245;245m\u001b[48;2;51;51;51m', blank = `${shade}${' '.repeat(40)}`, draft = '1. my own list'
    const r = shown('codex', draft, ['', blank, `\u001b[1;2m› \u001b[0m${shade}go on`, blank, '\u001b[39m\u001b[49m',
      blank, `\u001b[1m›\u001b[0m${shade} ${draft}`, blank, '\u001b[39m\u001b[49m  stub-model default · ~/work'].join('\n'))
    if (from === 'a teammate') r.input.submit('a1', 'go on', 'team:msg:1:1')
    else await r.ask('go on', from === 'an app')
    await pass(10_000)
    expect(r.t).toMatchObject({ box: draft, sent: [], keys: [] })
    end(r)
  })
})

// A daemon that goes between a message's paste and its Enter leaves it in the box: killed, with nothing said of it on the row;
// stopped, with the row's mark. Sent again, it waited behind its own words for ever, or went in twice in one message.
describe.each(['claude', 'codex', 'agy'] as const)('%s: words an earlier daemon left in the box, sent again (#6394)', (engine) => {
  const WORDS = 'fix the login page'
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const left = (box = WORDS, marked = false) => {
    const r = build(engine)
    r.t.box = box
    if (marked) r.t.session.wordsInBox = { process: r.t.session.processIdentity!, at: Date.now() - 60_000 }
    return r
  }
  const end = (r: ReturnType<typeof build>) => { r.input.forget('a1'); r.deviceInput.forget('a1') }
  /** As a teammate's: typed into an empty box alone. An app's goes behind a draft nobody has marked since the start (#6217). */
  const send = (r: ReturnType<typeof build>, text = WORDS) => { r.input.submit('a1', text, `team:msg:${randomUUID()}:1`) }

  it.each([['an app', false, true], ['an app, the row marked', true, true], ['an older app', false, false], ['an older app, the row marked', true, false]] as const)(
    'from %s: they go once, by their own Enter, and the next message after them', async (_from, marked, marksPuts) => {
    const r = left(WORDS, marked)
    r.t.began = (text) => { r.input.onTurnStarted('a1', text) }
    const sent = await r.ask(WORDS, marksPuts)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: '', sent: [WORDS], keys: ['Enter'] })
    expect(sent.told()).toEqual([['sent']])
    expect(r.t.session.wordsInBox).toBeUndefined()
    await r.ask('and the next one', marksPuts)
    await pass(5_000)
    expect(r.t.sent).toEqual([WORDS, 'and the next one'])
    end(r)
  })

  it.each([false, true])('from the dial, and a teammate\'s (the row marked: %s): once too', async (marked) => {
    const dial = left(WORDS, marked)
    dial.deviceInput.submit('a1', WORDS, 'd1')
    await pass(5_000)
    expect(dial.t.sent).toEqual([WORDS])
    end(dial)
    const mate = left(WORDS, marked)
    mate.input.submit('a1', WORDS, 'team:msg:1:1')
    await pass(5_000)
    expect(mate.t.sent).toEqual([WORDS])
    end(mate)
  })

  it.each([
    ['wrapped', 'please look at the deploy script before tomorrow, then run every test there is'],
    ['in paragraphs', 'the first line\n\nthe second one'],
  ])('%s over rows: once too', async (_what, words) => {
    // As each engine wraps them in a pane of 60 columns.
    const r = left(words)
    r.t.wraps = (box) => box.replace('then run every', 'then\nrun every')
    send(r, words)
    await pass(5_000)
    expect(r.t).toMatchObject({ sent: [words], keys: ['Enter'] })
    end(r)
  })

  // Whoever typed them: only the words being sent now ever go.
  it.each([
    ['one letter more', `${WORDS}s`], ['twice', WORDS + WORDS], ['a blank more', 'fix the  login page'], ['a blank less', 'fix thelogin page'],
    ['a line break for a blank', 'fix the\nlogin page'], ['their start alone', 'fix the login'], ['other words', 'my own draft'],
  ])('%s in the box: no Enter, nothing typed, and it stays', async (_what, box) => {
    for (const marked of [false, true]) {
      const r = left(box, marked)
      send(r)
      if (marked) await r.ask(WORDS, true)
      await pass(20_000)
      expect(r.t).toMatchObject({ box, sent: [], keys: [] })
      end(r)
    }
  })

  it.each<[string, (r: ReturnType<typeof build>) => void]>([
    ['a key on the computer', (r) => r.input.personTyped('a1')],
    ['a put of an app\'s', (r) => r.input.appPut('a1', 'another')],
    ['an arrow there', (r) => r.input.arrowPressed('a1')],
    ['a Stop', (r) => r.left.stop('a1')],
  ])('%s since this daemon started: no Enter', async (_what, comes) => {
    const r = left()
    // Kept by the input's own memory of the box, a Stop's too.
    if (_what === 'a Stop') r.input.cancel('a1'); else comes(r)
    await pass(20_000)
    send(r)
    await pass(20_000)
    expect(r.t).toMatchObject({ box: WORDS, sent: [], keys: [] })
    end(r)
  })

  // Harness stops with the box not read yet: the words are in it, and no Enter was pressed.
  it('typed as Harness stops, its Enter not pressed: sent again to the next one, it goes once', async () => {
    const first = build(engine)
    first.whileTyping(() => { first.t.readable = false })
    const told = await first.ask(WORDS, true)
    const answered = first.input.answerWaiting()
    await pass(2_000)
    await answered
    expect(told.told()).toEqual([['in_prompt', messageStillWaitsText(engine)]])
    expect(first.t).toMatchObject({ box: WORDS, keys: [] })
    expect(first.t.session.wordsInBox).toEqual({ process: first.t.session.processIdentity, at: expect.any(Number) })
    end(first)
    first.whileTyping()
    first.t.readable = true
    const second = build(engine, first)
    await second.ask(WORDS, true)
    await pass(5_000)
    expect(second.t).toMatchObject({ box: '', sent: [WORDS], keys: ['Enter'] })
    end(second)
  })

  it.each([false, true])('two restarts, the message given again after each (the row marked: %s): one Enter in all', async (marked) => {
    const first = left(WORDS, marked)
    // Its Enter goes in and Harness goes too, the box still showing the words.
    first.t.leased = () => { first.t.deaf = true }
    send(first)
    await pass(100)
    expect(first.t).toMatchObject({ box: WORDS, keys: ['Enter'], session: { wordsInBox: { entered: true } } })
    end(first)
    first.t.leased = undefined
    first.t.deaf = false
    const second = build(engine, first)
    send(second)
    await second.ask(WORDS, true)
    await pass(20_000)
    expect(second.t).toMatchObject({ box: WORDS, sent: [], keys: ['Enter'] })
    // The engine takes it after all: the box is empty, and the next message goes.
    second.t.box = ''
    await second.ask('and the next one', true)
    await pass(20_000)
    expect(second.t.keys).toEqual(['Enter'])
    expect(second.t.sent).toContain('and the next one')
    expect(second.t.session.wordsInBox).toBeUndefined()
    end(second)
  })

  it('its Enter refused by the pane: the row says what it said, and the next look presses it', async () => {
    for (const marked of [false, true]) {
      const r = left(WORDS, marked), before = structuredClone(r.t.session.wordsInBox)
      r.t.enterLease = false
      send(r)
      await pass(1)
      expect([r.t.keys, r.t.session.wordsInBox]).toEqual([[], before])
      r.t.enterLease = true
      send(r)
      await pass(20_000)
      expect(r.t).toMatchObject({ sent: [WORDS], keys: ['Enter'] })
      end(r)
    }
  })

  it('a key that comes between the look and the Enter: none is pressed', async () => {
    const r = left()
    r.t.leased = () => { r.input.personTyped('a1') }
    send(r)
    await pass(20_000)
    expect(r.t).toMatchObject({ box: WORDS, sent: [], keys: [] })
    end(r)
  })

  it('a look answered late: its Enter goes on a new one', async () => {
    const r = left(), now = vi.spyOn(performance, 'now')
    let clock = 1_000, looks = 0
    now.mockImplementation(() => clock)
    r.t.sized = () => { if (!looks++) clock += 1_000 }
    await r.ask(WORDS, true)
    await pass(5_000)
    expect([looks, r.t.keys, r.t.sent]).toEqual([2, ['Enter'], [WORDS]])
    now.mockRestore()
    end(r)
  })

  // An empty box may offer the very words: nothing was typed there, so no Enter is theirs, and they are typed as ever.
  it.each([1, 2])('offered as a hint in an empty box, over %s rows: no Enter on them', async (rows) => {
    for (const marked of [false, true]) {
      const r = left('', marked)
      r.t.wraps = (box) => box || `\u001b[2;90m${rows === 1 ? WORDS : WORDS.replace(' login', '\nlogin')}\u001b[0m`
      send(r)
      await pass(20_000)
      expect(r.t).toMatchObject({ box: '', keys: [] })
      // The hint of agy here has none of its idle footer, by which its box is read as empty.
      if (rows === 1 && engine !== 'agy') expect(r.t.sent).toEqual([WORDS])
      end(r)
    }
  })

  it('a dialog open over them: refused as ever, and sent once more after it they go once', async () => {
    const r = left()
    r.t.dialog = permissionOf(engine)
    const refused = await r.ask(WORDS, true)
    await pass(5_000)
    expect([refused.told()[0]![0], r.t.keys]).toEqual(['refused', []])
    r.t.dialog = null
    await r.ask(WORDS, true)
    await pass(5_000)
    expect(r.t).toMatchObject({ sent: [WORDS], keys: ['Enter'] })
    end(r)
  })

  /** A write as it ends: agy's looks for its next key after the Enter (#6050). */
  const written = async <T,>(write: Promise<T>): Promise<T> => { await pass(2_000); return write }
  // Not seen for sure, a box with words in it is never typed behind: they may be this message.
  it.each(['the capture gives nothing', 'the reader gives nothing', 'the reader fails'])('one look at which %s: asked again, and they go once', async (what) => {
    const a = agent(engine), { captureSized } = a.deps.terminal
    let failed = 0
    if (what === 'the capture gives nothing') a.deps.terminal.captureSized = async () => (failed++ ? captureSized() : null)
    else a.deps.submission = { ...inlineSubmission, read: async (...args) => {
      if (args[3] === undefined || failed++) return inlineSubmission.read(...args)
      if (what === 'the reader fails') throw new Error('gone')
      return null
    } }
    const r = build(engine, a)
    r.t.box = WORDS
    await r.ask(WORDS, true)
    await pass(5_000)
    expect(failed).toBeGreaterThan(1)
    expect(r.t).toMatchObject({ sent: [WORDS], keys: ['Enter'] })
    end(r)
  })

  it.each([true, false])('a dialog that opens as another draft is looked at: nothing is typed into it (an app that marks its puts: %s)', async (marksPuts) => {
    const r = left('half a draft')
    r.t.sized = () => { r.t.dialog = permissionOf(engine) }
    await r.ask(WORDS, marksPuts)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: 'half a draft', sent: [], keys: [] })
    end(r)
  })

  // Folded to a label, or with other blanks, they may be this message: never typed behind it, nor sent for it.
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1} of the long one`).join('\n')
  it('shown as a label, or with other blanks: the message waits, its sender told, and goes when the box is empty', async () => {
    const label = engine === 'codex' ? `[Pasted Content ${lines.length} chars]` : '[Pasted text #1 +12 lines]'
    for (const [box, text] of [...engine === 'claude' ? [] : [[label, lines]], ['fix the  login page', WORDS]] as const) {
      const r = left(box)
      const sent = await r.ask(text, true)
      await pass(5_000)
      // Codex's label counts the letters: its box is this message, but not read to the letter.
      expect(r.t).toMatchObject({ box, sent: [], keys: [] })
      expect(sent.told()).toEqual([['waiting', wordsBehindText(engine)]])
      r.t.box = ''
      await pass(5_000)
      expect(r.t.sent).toEqual([text])
      end(r)
    }
  })

  // The same paste opens it, so the message typed again is there once.
  it.runIf(engine === 'claude')('shown as Claude Code\'s label: it is typed again, which opens the label, and goes once', async () => {
    const label = '[Pasted text #1 +11 lines]', r = left(label)
    await r.ask(lines, true)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: '', sent: [lines], keys: [] })
    end(r)
    // Told by its row that words may be there, a Stop's say, it waits as before.
    const marked = left(label, true), told = await marked.ask(lines, true)
    await pass(5_000)
    expect(marked.t).toMatchObject({ box: label, sent: [], keys: [] })
    expect(told.told()).toEqual([['waiting', wordsBehindText(engine)]])
    end(marked)
  })
  // Letters that the message happens to hold are a person's draft: with nobody at the computer it waited for ever.
  it.each(['fix', 'a', 'the login'])('a draft of "%s", a part of the message: it is typed behind it as ever, a teammate\'s waits', async (draft) => {
    const r = left(draft)
    await r.ask(WORDS, true)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: '', sent: [`${draft}${WORDS}`], keys: [] })
    end(r)
    const team = left(draft)
    send(team)
    await pass(5_000)
    expect(team.t).toMatchObject({ box: draft, sent: [], keys: [] })
    end(team)
  })

  it.each(['process', 'conversation'] as const)('another %s in the pane by the time the key has its turn: no Enter', async (what) => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.leased = () => { if (what === 'process') r.t.session.processIdentity = { ...r.t.session.processIdentity!, pid: 2, startMarker: 'two' }; else r.t.session.sessionId = 's2' }
    expect(await written(r.write('a1', WORDS))).toMatchObject({ dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED })
    expect(r.t).toMatchObject({ box: WORDS, keys: [] })
  })

  it('no process known, so no row can say it: no Enter', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.session.processIdentity = null
    await written(r.write('a1', WORDS))
    expect(r.t.keys).toEqual([])
  })

  it('a Stop, then as many other agents stopped as are kept: still no Enter', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.left.stop('a1')
    for (let i = 0; i < MAX_STOPS; i++) r.left.stop(`other-${i}`)
    await written(r.write('a1', WORDS))
    expect(r.t.keys).toEqual([])
  })

  it('a sender refused for another reason: no Enter, and refused for it', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    expect(await written(r.write('a1', WORDS, () => 'team_waiting_control'))).toMatchObject({ dispatch: 'not_started', reason: 'team_waiting_control' })
    expect(r.t).toMatchObject({ box: WORDS, keys: [] })
  })

  // After its Enter it is a message as any this daemon typed.
  it('the question watcher and the quiet clock hear of its prompt, once', async () => {
    const r = agent(engine), promptTyped = vi.fn()
    r.t.box = WORDS
    await written(messageWriter({ ...r.deps, promptTyped } as never, r.left)('a1', WORDS))
    expect(r.t.sent).toEqual([WORDS])
    expect(promptTyped).toHaveBeenCalledOnce()
  })

  it('its Enter not taken and given up, then sent again: the one Enter sends it', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.deaf = true
    await written(r.write('a1', WORDS))
    r.left.keep('a1', WORDS)
    r.t.deaf = false
    await written(r.write('a1', WORDS))
    expect(r.t.sent).toEqual([WORDS])
  })

  it('sent into a running turn: a draft typed after it is the person\'s, no earlier daemon\'s', async () => {
    const r = left()
    r.t.working = true
    r.input.setTurnOpen('a1', true)
    await written(r.write('a1', WORDS))
    expect(r.t).toMatchObject({ box: '', queue: [WORDS], keys: ['Enter'] })
    r.t.box = 'my own draft'
    r.input.personTyped('a1')
    expect(await written(r.write('a1', 'and the next one', () => BOX_NOT_EMPTY))).toMatchObject({ dispatch: 'not_started', reason: BOX_NOT_EMPTY })
    end(r)
  })

  // Its turn begins after its write has ended, as an engine's does.
  it('its own turn begun, nothing is kept of it: the next message over a draft is held as after any other', async () => {
    const r = left()
    await r.ask(WORDS, true)
    r.input.onTurnStarted('a1', WORDS)
    await pass(1_000)
    expect(r.t.sent).toEqual([WORDS])
    expect([r.left.has('a1'), r.t.session.wordsInBox]).toEqual([false, undefined])
    r.input.onTurnEnded('a1', true)
    await pass(1_000)
    r.t.box = 'my draft'
    r.input.personTyped('a1')
    const next = await r.ask('the next', true)
    await pass(600_000)
    expect(next.counted).toEqual(['held'])
    end(r)
  })

  it('a Stop before its turn is seen is pressed again on that turn', async () => {
    const a = agent(engine), restop = vi.fn()
    Object.assign(a.deps, { restop })
    a.t.box = WORDS
    const r = build(engine, a)
    await r.ask(WORDS, true)
    r.input.cancel('a1')
    await pass(2_000)
    r.t.working = true
    r.input.onTurnStarted('a1', WORDS)
    await pass(6_000)
    expect(restop).toHaveBeenCalledTimes(1)
    end(r)
  })

  // What a box draws in place of what it holds: the message may be those very letters, and the box a person's paste.
  it.each(['[Pasted text #1 +31 lines]', '[Pasted Content 1247 chars]', '[Image #1] look', '[⧉ In .env] fix it', 'a [...Truncated text #1 +40 lines...] b'])('a message that reads as %s: no Enter', async (label) => {
    const r = left(label)
    r.input.submit('a1', label, 'team:msg:1:1')
    await pass(3_000)
    await r.ask(label, true)
    await pass(3_000)
    expect(r.t).toMatchObject({ box: label, sent: [], keys: [] })
    end(r)
  })

  it('Harness stops between the look and the key: no Enter', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.leased = () => { r.left.end() }
    await written(r.write('a1', WORDS))
    expect(r.t.keys).toEqual([])
  })

  // As for any message: asked again for three minutes, then answered, and nothing waits behind it for good.
  it('the pane\'s lease refused for longer than a message waits: it ends, told, and the person\'s next is typed', async () => {
    const r = left()
    r.t.enterLease = false
    r.t.lease = false
    r.input.submit('a1', WORDS, 'd9')
    await pass(400_000)
    expect(r.events).toEqual(['d9 queued', 'd9 rejected'])
    expect(r.t).toMatchObject({ box: WORDS, keys: [] })
    expect(r.t.session.wordsInBox).toBeUndefined()
    Object.assign(r.t, { enterLease: true, lease: true })
    await r.ask(WORDS, true)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: '', sent: [WORDS], keys: ['Enter'] })
    end(r)
  })

  it('the terminal refuses the key: it was not pressed, and the next one sends them', async () => {
    const a = agent(engine), { keyTerminalAction } = a.deps.terminal
    a.t.box = WORDS
    let refused = 0
    a.deps.terminal.keyTerminalAction = async (...args) => (refused++ ? keyTerminalAction(...args) : { state: 'failed', dispatch: 'rejected', reason: 'no' } as never)
    expect(await written(a.write('a1', WORDS))).toMatchObject({ dispatch: 'rejected' })
    expect(a.t.session.wordsInBox).toBeUndefined()
    await written(a.write('a1', WORDS))
    expect(a.t).toMatchObject({ sent: [WORDS], keys: ['Enter'] })
  })

  // The mark says that an Enter was pressed on words that may be there still: another turn says nothing of them, their box does.
  it('another turn begins as the key waits, and the words stay: the row says so, and the next daemon presses none', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.leased = () => { r.t.deaf = true; void r.left.turnStarted('a1', 'another, queued before') }
    await written(r.write('a1', WORDS))
    expect(r.t.session.wordsInBox).toMatchObject({ entered: true })
    r.t.leased = undefined
    await written(messageWriter(r.deps as never, new LeftInBox(r.deps as never))('a1', WORDS))
    expect(r.t).toMatchObject({ box: WORDS, keys: ['Enter'] })
  })
  it('taken into a running turn, with no turn after it: the row says nothing of them, nor the next daemon of a draft', async () => {
    const r = agent(engine)
    Object.assign(r.t, { box: WORDS, working: true })
    await written(r.write('a1', WORDS))
    expect(r.t).toMatchObject({ box: '', queue: [WORDS] })
    expect(r.t.session.wordsInBox).toBeUndefined()
  })

  it('so it does with the row marked before, read again by another turn as the key waits', async () => {
    const r = left(WORDS, true), { keyTerminalAction } = r.deps.terminal
    r.deps.terminal.keyTerminalAction = async (...args) => { r.t.deaf = true; await r.left.glance('a1'); return keyTerminalAction(...args) }
    await written(r.write('a1', WORDS))
    expect(r.t.keys).toEqual(['Enter'])
    expect(r.t.session.wordsInBox).toMatchObject({ entered: true })
    end(r)
  })
  // A person's own words, this daemon's to know: theirs to send, never a teammate's message's.
  it('a person\'s message given up in the box: a teammate\'s message does not press its Enter', async () => {
    const r = build(engine)
    r.t.deaf = true
    await r.ask(WORDS, true)
    await pass(120_000)
    const pressed = r.t.keys.length
    r.t.deaf = false
    send(r, 'a note')
    await pass(900)
    expect(r.t).toMatchObject({ box: WORDS, sent: [] })
    expect(r.t.keys.length).toBe(pressed)
    end(r)
  })

  it('a message its mailbox took back meanwhile: no Enter', async () => {
    const a = agent(engine)
    a.t.box = WORDS
    const r = build(engine, a, { canWrite: () => false })
    send(r)
    await pass(5_000)
    expect(r.t).toMatchObject({ box: WORDS, keys: [] })
    end(r)
  })
  it('its sender ends it between the look and the key: no Enter, and its step is told as an Enter\'s', async () => {
    for (const goes of [true, false]) {
      const r = agent(engine), steps: string[] = []
      r.t.box = WORDS
      await written(r.write('a1', WORDS, undefined, undefined, { goes: () => goes, at: (step) => { steps.push(step) } }))
      expect([r.t.keys, steps]).toEqual(goes ? [['Enter'], ['entering']] : [[], []])
    }
  })
  it('something goes into the box as its sender is asked about: no Enter', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    const asked = r.left.enterSame(r.t.session, WORDS, { held: async () => { r.left.touch('a1'); return null }, pressing: () => {}, enters: () => true })
    expect(await asked).toBe('unseen')
    expect(r.t.keys).toEqual([])
    expect(r.t.session.wordsInBox).toBeUndefined()
  })
  it('the box is seen empty as the key ends, or its mark is gone by then: the row is not marked again', async () => {
    const seen = left(WORDS, true), key = seen.deps.terminal.keyTerminalAction
    seen.deps.terminal.keyTerminalAction = async (...args) => { const result = await key(...args); await seen.left.glance('a1'); return result }
    expect(await written(seen.write('a1', WORDS))).toEqual(ok)
    expect(seen.t).toMatchObject({ box: '', sent: [WORDS], keys: ['Enter'] })
    expect(seen.t.session.wordsInBox).toBeUndefined()
    end(seen)
    const gone = agent(engine)
    gone.t.box = WORDS
    gone.deps.terminal.keyTerminalAction = async () => { gone.left.pasting('a1'); return terminalActionNotStarted('lease') }
    await written(gone.write('a1', WORDS))
    expect(gone.t.keys).toEqual([])
    expect(gone.t.session.wordsInBox).toBeUndefined()
  })
  it('the same words sent once more before the box is drawn without them: typed, with no second Enter on what is still seen there', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.deaf = true
    await written(r.write('a1', WORDS))
    expect(r.t.keys).toEqual(['Enter'])
    await written(r.write('a1', WORDS))
    expect(r.t.keys).toEqual(['Enter'])
    expect(r.t.box).toBe(WORDS + WORDS)
  })
  it('its words never seen to leave, the next message typed: the row says nothing of them any more', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.deaf = true
    await written(r.write('a1', WORDS))
    await pass(10_000)
    expect(r.t.session.wordsInBox).toMatchObject({ entered: true })
    await written(r.write('a1', 'another message'))
    expect(r.t.box).toBe(`${WORDS}another message`)
    expect(r.t.session.wordsInBox).toBeUndefined()
  })
  it('the pane fails as it is looked at after the key: the message went, and the row keeps its mark', async () => {
    const r = agent(engine), { keyTerminalAction } = r.deps.terminal, warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    r.t.box = WORDS
    r.deps.terminal.keyTerminalAction = async (...args) => {
      const result = await keyTerminalAction(...args)
      r.deps.terminal.captureTerminal = async () => { throw new Error('gone') }
      return result
    }
    expect(await written(r.write('a1', WORDS))).toEqual(ok)
    expect(r.t).toMatchObject({ sent: [WORDS], keys: ['Enter'] })
    expect(r.t.session.wordsInBox).toMatchObject({ entered: true })
    expect(warned.mock.calls.flat().filter((line) => String(line).includes('not looked at again'))).toHaveLength(1)
    warned.mockRestore()
  })
  it('a Stop as the key waits: not started, for that Stop', async () => {
    const r = agent(engine)
    r.t.box = WORDS
    r.t.leased = () => { r.left.stop('a1') }
    expect(await written(r.write('a1', WORDS))).toMatchObject({ dispatch: 'not_started', reason: STOPPED_FIRST })
    expect(r.t.keys).toEqual([])
  })

  it('typed by this daemon and still shown there, the same words sent twice are two messages', async () => {
    const r = build(engine)
    send(r)
    await pass(1_000)
    r.input.onTurnStarted('a1', WORDS)
    // Its Enter is in, the box not drawn empty yet.
    r.t.box = WORDS
    send(r)
    await pass(3_000)
    expect(r.t.sent).toEqual([WORDS])
    r.t.box = ''
    // Its mailbox tries one it has again.
    send(r)
    await pass(5_000)
    expect(r.t.sent).toEqual([WORDS, WORDS])
    end(r)
  })
})

describe('the two routes into one box', () => {
  beforeEach(() => { vi.useFakeTimers() })
  // A Stop presses nothing on a box no turn reads: the words stay there, unsent, and an idle engine is not quit (#6069, #6216).
  const stopping = ['claude', 'codex'] as const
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
    expect(r.t).toMatchObject({ box: 'from the dial', sent: [], keys: [] })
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
    expect(r.t.keys).toEqual([])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it.each(stopping)('%s: a Stop before the dial\'s second Enter ends its wait, so the Stop\'s key goes in at once', async (engine) => {
    const r = build(engine)
    r.t.deaf = true
    r.deviceInput.submit('a1', 'never taken', 'd1')
    await pass(100)
    r.input.cancel('a1')
    await pass(2_000)
    expect(r.t.keys).toEqual([])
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
    // The dialog stays open here, so the Stop says the turn goes on under it (#6069).
    expect(r.said.slice(2)).toEqual([inlineSubmission.stop('claude')!.notStoppedText, messageBehindText('claude', true)])
    r.t.dialog = null
    r.input.onTurnEnded('a1')
    await pass(1_000)
    expect(r.said.slice(4)).toEqual([messageBehindText('claude')])
    // Its Stop is Esc, as the person would press at the dialog (#6141), and again as this one stays; the words stay in the box
    // (a real Claude Code 2.1.358).
    expect(r.t).toMatchObject({ box: 'the first ask', sent: [], keys: ['Escape', 'Escape'] })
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
  /** agy's Esc: the queue is back in place of what the box held, which stays with none. */
  const replaces: StopKey = ({ t }) => {
    t.working = false
    if (t.queue.length) t.box = t.queue.splice(0).join('\n')
  }
  /** Claude Code's: what it queued goes as a turn of its own, and its box stays as it is. */
  const runs: StopKey = ({ t, input }) => {
    const queued = t.queue.splice(0).join('\n')
    t.working = false
    // The end it writes of the turn stopped comes first: what it draws next is another's (#6216).
    if (queued) { input.onTurnEnded('a1'); t.sent.push(queued); t.began!(queued) }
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
  /** Claude Code's keys (2.1.358): Esc stops a turn as [runs] says; at an idle box a second Esc right after the first (its double
   *  press, within 0.8 s) clears the box whole, whatever it holds. */
  const escaped = new WeakMap<object, number>()
  const claude: StopKey = (r, key) => {
    const last = escaped.get(r.t)
    if (key === 'Escape') escaped.set(r.t, Date.now())
    if (key !== 'Escape' || r.t.working) runs(r, key)
    else if (last !== undefined && Date.now() - last < 800) r.t.box = ''
  }
  const ways = { agy: replaces, claude, codex }
  /** The key of a Stop that finds nothing the engine holds for later: the box is kept by it (#6069, #6216). */
  const aloneKey = 'Escape'
  /** With a message waiting: Codex's Ctrl-C gives it back to the box, which agy's Esc does. */
  const queuedKey = { agy: 'Escape', claude: 'Escape', codex: 'C-c' }
  /** [a]'s agent under a daemon of its own, its engine queueing what it is sent in a turn. */
  const driven = (engine: keyof typeof ways, stopped: StopKey, a?: ReturnType<typeof agent>) => {
    const r = build(engine, a)
    let sent = 0
    const turn = (text: string): void => { r.input.onTurnStarted('a1', text); r.deviceInput.onTurnStarted('a1', text) }
    const send = async (text: string, from: From = 'teammate') => {
      if (from === 'dial') r.deviceInput.submit('a1', text, `d${++sent}`)
      // The app's marks its own puts (#6217): it is weighed against the box as such an app's is.
      else if (from === 'app') r.input.submit('a1', text, undefined, undefined, { client: 'identity-app' })
      else r.input.submit('a1', text, `team:${from === 'reply' ? 'reply' : 'msg'}:${++sent}`)
      await pass(1_000)
    }
    Object.assign(r.t, { began: (text: string) => { r.t.working = true; setTimeout(turn, 50, text) }, stopped: (key: string) => { stopped(r, key) } })
    // [source]: whose Stop it is; a person's, by default (#6252).
    return { ...r, turn, send, stop: async (source?: StopSource) => { r.input.cancel('a1', undefined, source); await pass(1_000) },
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
      expect(r.t).toMatchObject({ box: left, sent: [], keys: [queuedKey[engine]] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: [left], queue: ['go on'], keys: [queuedKey[engine], 'Enter'] })
      expect(r.said).toEqual([])
      r.done()
    })

    it.each(['app', 'teammate', 'dial'] as const)('the next message is from the %s: they go before it', async (from) => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.stop()
      await r.send('go on', from)
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1'], queue: ['go on'], keys: [queuedKey[engine], 'Enter'] })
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
      expect(r.t).toMatchObject({ sent: [`${box}go on`], keys: [queuedKey[engine]] })
      r.done()
    })

    // #6217: what a Stop put back of the app's own lets the app's next message in with it, known exactly; anything else
    // in the box since is a draft, which the next message waits for.
    // Whatever key on the computer came since, the box read exactly as the app's own words is the proof (#6217).
    it.each<[string, (r: ReturnType<typeof atWork>) => void]>([
      ['alone', () => {}],
      ['then a key on the computer, the words as they were', (r) => { r.input.personTyped('a1') }],
    ])('the app\'s own put back %s: the next goes in with it, as before', async (_what, since) => {
      const r = atWork(engine)
      await r.send('from the app', 'app')
      await r.stop()
      since(r)
      expect(r.t.box).toBe('from the app')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['from the appgo on'], keys: [queuedKey[engine]] })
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
      ['a turn begun and ended', (r) => { r.input.onTurnStarted('a1', 'something else'); r.input.onTurnEnded('a1') }],
    ])('the app\'s own put back, then %s: the next waits for the box', async (_what, since) => {
      const r = atWork(engine)
      await r.send('from the app', 'app')
      await r.stop()
      since(r)
      const box = r.t.box
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box, sent: [], keys: [queuedKey[engine]] })
      r.done()
    })

    it.each(['app', 'dial', 'reply'] as const)('the person\'s own from the %s is never sent for them', async (from) => {
      const r = atWork(engine)
      await r.send('from the person', from)
      await r.stop()
      await r.send('the build is red')
      await pass(60_000)
      expect(r.t).toMatchObject({ box: 'from the person', sent: [], keys: [queuedKey[engine]] })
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
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1 later. ', sent: [], keys: [queuedKey[engine]] })
      r.done()
    })

    it('a second Stop before that leaves them so', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      await r.send('the build is red')
      await r.stop()
      await r.stop()
      await pass(60_000)
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1\nthe build is red', sent: [], keys: [queuedKey[engine]] })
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
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], queue: [], keys: [aloneKey] })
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
        expect(r.t).toMatchObject({ box: others.join('\n'), sent: [], queue: [], keys: [queuedKey[engine]] })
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
          expect(r.t).toMatchObject({ box: '', sent: [others], queue: [LAST], keys: [queuedKey[engine], 'Enter'] })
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
        expect(r.t).toMatchObject({ box: '', sent: [others], queue: ['go on', LAST], keys: [queuedKey[engine], 'Enter'] })
        r.done()
      })
    })

    // Kept with those the engine still queued, it no longer read as the box did: the person's next message was typed behind it (#6050).
    it('a Stop whose key was refused left the last one alone in the box: nothing moved, and it goes before the person\'s next message', async () => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1')
      r.whileTyping(() => { r.t.dialog = permissionOf(engine) })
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
      expect(r.t).toMatchObject({ box: 'review 3f2a9c1\nsee the log', sent: [], queue: [], keys: [queuedKey[engine]] })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1\nsee the log'], queue: ['go on'], keys: [queuedKey[engine], 'Enter'] })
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
      expect(r.t).toMatchObject({ box: 'from the person', sent: [], keys: [aloneKey] })
      expect(r.said.at(-1)).toContain('prompt still holds an earlier one')
      r.done()
    })

    it('a dialog open since then: the next message is refused with its reason, as with nothing left there, and closed they go first', async () => {
      const r = atWork(engine, ({ t }) => { t.dialog = permissionOf(engine) })
      await r.send('review 3f2a9c1')
      await r.stop()
      await r.send('go on', 'app')
      await pass(5_000)
      // The turn went on under the dialog: the Stop says so first (#6069). Codex's queue would be sent by a second key; agy
      // gets one, as its turn still shows (#6216).
      expect(r.said).toEqual([inlineSubmission.stop(engine)!.notStoppedText, messageHoldText(engine, 'permission_open')])
      await pass(60_000)
      expect(r.t).toMatchObject({ box: '', sent: [], queue: ['review 3f2a9c1'], keys: engine === 'codex' ? ['C-c'] : ['Escape', 'Escape'] })
      Object.assign(r.t, { dialog: null, working: false, queue: [], box: 'review 3f2a9c1' })
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ sent: ['review 3f2a9c1'], queue: ['go on'] })
      expect(r.said).toHaveLength(2)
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
      expect(r.t).toMatchObject({ sent: ['review 3f2a9c1'], queue: ['go on'], keys: [queuedKey[engine], 'Enter'] })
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
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: [queuedKey[engine]] })
        r.done()
      })

      it.each([['process', other], ['conversation', cleared]])('another %s before the Stop: so are they, waited for', async (_what, now) => {
        const r = atWork(engine)
        await r.send('review 3f2a9c1')
        become(r, now)
        await r.stop()
        await r.send('. go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: [queuedKey[engine]] })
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
        expect(r.t).toMatchObject({ box: 'from the app', sent: [], keys: [queuedKey[engine]] })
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
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: [queuedKey[engine]] })
        expect(r.said).toEqual([wordsBehindText(engine)])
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
      expect(r.t).toMatchObject({ box: WORDS, keys: [queuedKey[engine]] })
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
      expect(r.t.session.wordsInBox).toEqual({ process: r.t.session.processIdentity, at: expect.any(Number), entered: true })
      const b = await restarted(r), next = await b.ask('go on')
      await pass(60_000)
      expect(b.t).toMatchObject({ box: WORDS, sent: [], keys: [queuedKey[engine]] })
      expect(next.told()).toEqual([['waiting', wordsBehindText(engine)]])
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
      expect(b.t).toMatchObject({ box: WORDS, sent: [], keys: [queuedKey[engine]] })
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

    // The key would put what waits in place of them.
    it('agy, the person\'s words behind it as the Stop comes: no key goes in, and they are told', async () => {
      const r = atWork('agy')
      await r.send(HELD.teammate)
      r.whileTyping(() => { r.t.box += ' and mine'; r.input.cancel('a1') })
      await r.send(LAST)
      r.whileTyping()
      await pass(3_000)
      expect(r.t).toMatchObject({ box: `${LAST} and mine`, queue: [HELD.teammate], sent: [], keys: [] })
      expect(r.said).toEqual([inlineSubmission.stop('agy')!.unsentText])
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
        key: (id, key) => r.deps.terminal.keyTerminalAction(id, key), alone: (id, until, write) => r.deviceInput.exclusiveWrite(id, until, write),
        typed: (id) => r.input.personTyped(id) })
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

    // Another agent's keys into the box (`agent_keys`) are no app's put: the app's next message waits for what they typed.
    it('words typed by harness keys make the next app message wait', async () => {
      const r = build(engine)
      const press = createKeyRequest({ resolve: () => r.t.session, held: (id) => r.input.controlHeld(id), moveGate: new MoveGate(),
        key: (id, key) => r.deps.terminal.keyTerminalAction(id, key), alone: (id, until, write) => r.deviceInput.exclusiveWrite(id, until, write),
        typed: (id) => r.input.personTyped(id) })
      r.input.submit('a1', 'first', undefined, undefined, { client: 'identity-app' })
      await pass(2_000)
      expect(r.t.sent).toEqual(['first'])
      // The app's own picture, then a digit another agent typed behind it.
      r.input.appPut('a1', 'identity-app')
      r.t.box = '[picture]'
      press({ agentId: 'a1', keys: ['1'], engine }, () => { r.t.box += '1' })
      await pass(1_000)
      r.input.submit('a1', 'go on', undefined, undefined, { client: 'identity-app' })
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '[picture]1', sent: ['first'] })
      r.input.forget('a1'); r.deviceInput.forget('a1')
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
      expect(r.t.keys).toEqual([queuedKey[engine]])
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
      expect(r.t.keys).toEqual([queuedKey[engine]])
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

    // The key put it back in the box, the message awaiting its turn: the person is told it waits there.
    it('queued when the Stop came, it was said to be sent as it was typed: said to wait in the box at most, and it is never sent by Harness', async () => {
      const r = atWork(engine), first = await r.ask('from the app')
      await r.stop()
      await pass(30 * 60_000)
      expect(first.told()).toEqual([['sent']])
      expect(first.counted).toEqual(['cancelled'])
      expect(r.t).toMatchObject({ box: 'from the app', sent: [], keys: [queuedKey[engine]] })
      // The next is typed into the box as it stands, and goes with it: its turn is what the box was read to hold, then the
      // message (#6124); agy's begins while the message is still being written.
      const next = await r.ask('what is wrong with this row?')
      expect(r.t.sent).toEqual(['from the appwhat is wrong with this row?'])
      expect(next.told()).toEqual([['sent']])
      expect(r.said).toEqual([messageStillWaitsText(engine)])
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
      expect(r.t).toMatchObject({ box: 'from the app', sent: [], keys: [aloneKey] })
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
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1'], queue: ['go on', 'the build is red', 'from the dial'], keys: [queuedKey[engine], 'Enter'] })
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
        expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: [queuedKey[engine]] })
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
    expect(r.t).toMatchObject({ box: '[Pasted text #1 +32 lines]', sent: [], keys: ['Escape'] })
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
    expect(r.t).toMatchObject({ box: 'review 3f2a9c1', sent: [], keys: ['Escape'] })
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

  describe.each(['agy', 'codex'] as const)('%s, which puts no prompt it stops back (#6252)', (engine) => {
    it('the app\'s own began the turn, a Stop: the next goes in alone, and nothing clears the box', async () => {
      const r = driven(engine, ways[engine])
      await r.send('from the app', 'app')
      await r.stop()
      const keys = [...r.t.keys]
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys })
      r.done()
    })

    it.each(['app', 'dial'] as const)('the app\'s own queued, put back by the %s\'s Stop: the next goes in with it', async (whose) => {
      const r = atWork(engine)
      await r.send('review 3f2a9c1', 'app')
      if (whose === 'app') await r.stop()
      else { void r.input.cancelConfirmed('a1'); await pass(1_000) }
      expect(r.t.box).toBe('review 3f2a9c1')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1go on'] })
      r.done()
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
      expect(r.t).toMatchObject({ box: '', sent: ['review 3f2a9c1\nthe build is red'], queue: ['go on'], keys: ['Escape'] })
      r.done()
    })

    // The person's own from an app began the turn, and a Stop before its first word put that prompt back in the box: the person's
    // next message from an app takes its place (#6252), the box cleared by Claude Code's two Escapes right after a read of exactly
    // those words, and read empty before the paste. The words stand in the chat, where the record of that turn holds them.
    describe('the app\'s own began the turn, a Stop before its first word put it back (#6252)', () => {
      /** Claude Code's agent whose keys ask [allowed] twice, as terminals/control.ts does, and its lease's write again. */
      const asksTwice = () => {
        const a = agent('claude'), { keyTerminalAction } = a.deps.terminal
        a.deps.terminal.keyTerminalAction = (id, key, allowed) => keyTerminalAction(id, key, allowed && (() => allowed() && allowed()))
        return a
      }
      const logged = (): string[] => vi.mocked(console.log).mock.calls.concat(vi.mocked(console.warn).mock.calls).map((call) => call.join(' '))
      /** The second of the clear Escapes, after the Stop's own Escape (#6216). */
      const clearedTwice = (r: ReturnType<typeof driven>): boolean => r.t.keys.filter((key) => key === 'Escape').length === 3
      const stopped = async (stop?: (r: ReturnType<typeof driven>) => Promise<unknown>, keys = ways.claude) => {
        const r = driven('claude', keys, asksTwice())
        await r.send('from the app', 'app')
        if (stop) { await stop(r); await pass(1_000) } else await r.stop()
        expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app'] })
        return r
      }

      it.each<[string, ((r: ReturnType<typeof driven>) => Promise<unknown>) | undefined]>([
        ['the app\'s', undefined],
        ['the dial\'s', (r) => r.input.cancelConfirmed('a1')],
      ])('%s Stop: the next takes its place, alone, once, and the log says so without a word of either', async (_whose, stop) => {
        const r = await stopped(stop)
        const at: number[] = []
        r.t.stopped = (key) => { if (key === 'Escape') at.push(Date.now()); ways.claude(r, key) }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(at[1] - at[0]).toBeGreaterThanOrEqual(150)
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/replaced · box empty$/)])
        expect(logged().filter((line) => line.includes('from the app') || line.includes('go on'))).toEqual([])
        expect(r.said).toEqual([])
        r.done()
      })

      // Claude Code 2.1.283+ records a bracketed paste in an envelope of its own (engines/claude/submission.ts): its payload is the
      // prompt, read as the delivery reads it.
      it('their record holding them in Claude Code\'s paste envelope: the next takes their place', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        r.t.began = (text) => { r.t.working = true; setTimeout(r.turn, 50, `<pasted_content id="ab">\n${text}\n</pasted_content id="ab">`) }
        await r.send('from the app', 'app')
        await r.stop()
        expect(r.t.box).toBe('from the app')
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        r.done()
      })

      // Their turn's start told out of order (Tester02's runs, Claude Code 2.1.358): each is of the very words the Stop put back, and
      // they stay the app's, as when it is told in order. As recorded, and in Claude Code's paste envelope.
      const records: Array<[string, (text: string) => string]> = [
        ['as typed', (text) => text],
        ['in its paste envelope', (text) => `<pasted_content id="ab">\n${text}\n</pasted_content id="ab">`],
      ]
      // A Stop of a turn whose start was told already: the next turn is another, though of the same words. The person sent them
      // again on the computer and stopped that turn before its first word: they are the person's now, put back by the person.
      it.each([['in Harness', 'lets the kept words go: the next app message waits', true], ['outside Harness', 'is never replaced', false]] as const)(
        'a Stop after the turn started, then a turn of the same words, with keys typed %s, %s', async (_where, _what, seen) => {
          const r = await stopped()
          if (seen) r.input.personTyped('a1')
          r.t.box = ''
          r.t.sent.push('from the app')
          r.t.working = true
          r.turn('from the app')
          await pass(300)
          if (seen) r.input.personTyped('a1')
          r.t.working = false
          r.t.box = 'from the app'
          r.input.onTurnEnded('a1', false, true)
          await pass(1_000)
          await r.send('go on', 'app')
          await pass(5_000)
          expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app', 'from the app'], keys: ['Escape'] })
          expect(logged().filter((line) => line.includes('replaced') || line.includes('hold ·'))).toEqual([expect.stringMatching(/hold · typed$/)])
          r.done()
        })

      // A Stop found its turn not started, and that start never came: a turn of the same words long after is the person's resend.
      it.each([['in Harness', true], ['outside Harness', false]] as const)(
        'a turn of the kept words that starts long after the Stop lets them go, with keys typed %s', async (_where, seen) => {
          const r = driven('claude', ways.claude, asksTwice())
          r.t.began = () => { r.t.working = true }
          r.input.submit('a1', 'from the app', undefined, undefined, { client: 'identity-app' })
          await pass(20)
          void r.input.cancel('a1')
          await pass(1_000)
          expect([r.t.box, r.t.keys]).toEqual(['from the app', ['Escape']])
          await pass(60_000)
          if (seen) r.input.personTyped('a1')
          r.t.box = ''
          r.t.sent.push('from the app')
          r.t.working = true
          r.turn('from the app')
          await pass(300)
          if (seen) r.input.personTyped('a1')
          r.t.working = false
          r.t.box = 'from the app'
          r.input.onTurnEnded('a1', false, true)
          await pass(1_000)
          await r.send('go on', 'app')
          await pass(5_000)
          expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app', 'from the app'], keys: ['Escape'] })
          expect(logged().filter((line) => line.includes('replaced') || line.includes('hold ·'))).toEqual([expect.stringMatching(/hold · typed$/)])
          r.done()
        })

      describe('a turn start told after the Stop for the words it kept', () => {
        // A Stop within 150 ms of the Enter goes in before the start, which Claude Code tells about 0.2 s after the Enter.
        const early = async (record: (text: string) => string, meanwhile?: (r: ReturnType<typeof driven>) => void) => {
          const a = asksTwice(), restop = vi.fn(), order: string[] = []
          let first = meanwhile
          Object.assign(a.deps, { restop })
          const r = driven('claude', ways.claude, a)
          r.t.began = (text) => { r.t.working = true; setTimeout(() => { first?.(r); first = undefined; order.push('start'); r.turn(record(text)) }, 200) }
          r.t.stopped = (key) => { order.push(key); ways.claude(r, key) }
          r.input.submit('a1', 'from the app', undefined, undefined, { client: 'identity-app' })
          await pass(20)
          expect(r.t.sent).toEqual(['from the app'])
          void r.input.cancel('a1')
          await pass(1_000)
          expect([order, r.t.box]).toEqual([['Escape', 'start'], meanwhile ? 'from the app[Image #1]' : 'from the app'])
          r.t.stopped = (key) => { ways.claude(r, key) }
          return { ...r, restop }
        }

        it.each(records)('%s, a turn start told after the Stop for the words it kept leaves them the person\'s app\'s: the next message replaces them',
          async (_how, record) => {
          const r = await early(record)
          await r.send('go on', 'app')
          await pass(5_000)
          expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
          expect(logged().filter((line) => line.includes('replaced') || line.includes('hold ·'))).toEqual([expect.stringMatching(/replaced · box empty$/)])
          // The late start's own Stop ([lateStop]) presses no key on words the Stop already ended: it tells that end alone.
          expect(r.restop.mock.calls).toEqual([['a1', 'app', true]])
          expect(r.said).toEqual([])
          r.done()
        })

        // Its start says nothing of whose puts came since its Enter: the app's own picture, put in behind them before it, keeps them
        // the app's, and the next goes in with both.
        it.each(records)('%s, the app\'s own put behind them before that start: the next goes in with them', async (_how, record) => {
          const r = await early(record, (at) => { at.input.appPut('a1', 'identity-app'); at.t.box += '[Image #1]' })
          await r.send('go on', 'app')
          await pass(5_000)
          expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'from the app[Image #1]go on'], keys: ['Escape'] })
          expect(logged().filter((line) => line.includes('hold ·'))).toEqual([expect.stringMatching(/hold · own$/)])
          r.done()
        })

        it.each(records)('%s, that first turn of other words lets them go: the next waits for the box', async (_how, record) => {
          const r = await early(() => record('typed by hand'))
          await r.send('go on', 'app')
          await pass(5_000)
          expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app'], keys: ['Escape'] })
          expect(logged().filter((line) => line.includes('replaced') || line.includes('hold ·'))).toEqual([expect.stringMatching(/hold · typed$/)])
          r.done()
        })

        // The first turn since the Stop alone may be the one it ended.
        const later = records.flatMap(([how, record]) => [['of other words', 'typed by hand'], ['of the same words again', 'from the app']]
          .map(([what, words]) => [how, what, record, words] as const))
        it.each(later)('%s, a later turn %s still lets them go: the next waits for the box', async (_how, _what, record, words) => {
          const r = await early(record)
          r.input.onTurnEnded('a1')
          r.turn(record(words))
          await pass(1_000)
          await r.send('go on', 'app')
          await pass(5_000)
          expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app'], keys: ['Escape'] })
          expect(logged().filter((line) => line.includes('replaced') || line.includes('hold ·'))).toEqual([expect.stringMatching(/hold · typed$/)])
          r.done()
        })
      })

      // With tmux's Enter slowed by 0.5 s, the start is told before the write returns: the turn is the message's own, not one it
      // was typed into.
      it.each(records)('%s, a turn start told before its write returned: a Stop, and the next message replaces them', async (_how, record) => {
        const a = asksTwice(), { submitTerminalAction } = a.deps.terminal, order: string[] = []
        a.deps.terminal.submitTerminalAction = async (...args) => {
          const done = await submitTerminalAction(...args)
          await new Promise((settle) => { setTimeout(settle, 500) })
          order.push('returned')
          return done
        }
        const r = driven('claude', ways.claude, a)
        r.t.began = (text) => { r.t.working = true; setTimeout(() => { order.push('start'); r.turn(record(text)) }, 200) }
        await r.send('from the app', 'app')
        expect(order).toEqual(['start', 'returned'])
        await r.stop()
        expect(r.t.box).toBe('from the app')
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(logged().filter((line) => line.includes('replaced') || line.includes('hold ·'))).toEqual([expect.stringMatching(/replaced · box empty$/)])
        r.done()
      })

      // Claude Code 2.1.358 draws its box empty a while after the second Escape: 3 ms after it the box held them still, 54 ms
      // after it was empty (Tester02's runs). The box is read again until it is, for 0.5 s at most.
      // Each key only on a box read as exactly them, nothing typed since: one Escape leaves it as it was, and the second on an
      // empty box opens Claude Code's rewind list.
      it.each<[string, (r: ReturnType<typeof driven>) => void]>([
        ['a key on the computer', (r) => { r.input.personTyped('a1') }],
        ['a letter in the box', (r) => { r.t.box += 'y' }],
      ])('%s between the Escapes: no Escape more, and nothing is typed', async (_what, between) => {
        const r = await stopped()
        r.t.stopped = (key) => { if (key === 'Escape') between(r) }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ sent: ['from the app'], keys: ['Escape', 'Escape'] })
        expect(r.t.box.startsWith('from the app')).toBe(true)
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · (typed|box changed) between keys$/)])
        r.done()
      })

      // A local tool's message (no client key) is no person's next message: what a Stop put back stays as #6217 has it.
      it('a tool\'s message never replaces a prompt a Stop put back', async () => {
        const r = await stopped()
        r.input.submit('a1', 'go on', undefined, undefined, { client: null })
        await pass(5_000)
        // No clear key: it goes in with the words, as #6217 has it.
        expect(r.t).toMatchObject({ sent: ['from the app', 'from the appgo on'], keys: ['Escape'] })
        expect(logged().filter((line) => line.includes('replaced · box empty'))).toEqual([])
        r.done()
      })

      it('another app\'s put between the exact read and a clear key stops the replacement', async () => {
        const r = await stopped()
        r.t.stopped = (key) => { if (key === 'Escape') r.input.appPut('a1', 'another-app') }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ sent: ['from the app'], keys: ['Escape', 'Escape'] })
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · typed between keys$/)])
        r.done()
      })

      it('the box not read between the Escapes: no Escape more, and the message waits for a screen it can read', async () => {
        const r = await stopped()
        r.t.stopped = (key) => { if (key === 'Escape') r.t.readable = false }
        await r.send('go on', 'app')
        await pass(100)
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · box unread between keys$/)])
        // Not held as a prompt in the box, which nothing read.
        expect(logged().filter((line) => line.includes('held · a prompt in its box'))).toEqual([])
        expect(r.t).toMatchObject({ sent: ['from the app'], keys: ['Escape', 'Escape'] })
        r.done()
      })

      it('the box drawn empty by the first Escape: no Escape more, and the next goes in alone', async () => {
        const r = await stopped()
        r.t.stopped = (key) => { if (key === 'Escape') r.t.box = '' }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape'] })
        r.done()
      })

      // The box read then is not the one the paste would go into: it waits for the key, as for the pane's lease, told nothing of a
      // draft that is not there, and goes in alone on the empty box.
      it('a key on the computer as the box is drawn empty: nothing is typed then, and nothing is said of a draft', async () => {
        const r = await stopped()
        r.t.stopped = (key) => {
          if (key === 'Escape' && clearedTwice(r)) setTimeout(() => { r.t.box = ''; r.input.personTyped('a1') }, 30)
        }
        const typed: number[] = [], from = Date.now()
        r.t.at = (step) => { if (step === 'pasted') typed.push(Date.now() - from) }
        const next = await r.ask('go on', true)
        await pass(5_000)
        expect(typed).toEqual([expect.any(Number)])
        expect(typed[0]).toBeGreaterThan(180)
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · typed after clear$/)])
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(next.told()).toEqual([['sent']])
        r.done()
      })

      // A Stop as the box is drawn empty stops the message that waited for it, as anywhere.
      it('a Stop as the box is drawn empty: nothing is typed, and the person is told they stopped it', async () => {
        const r = await stopped()
        r.t.stopped = (key) => {
          if (key === 'Escape' && clearedTwice(r)) setTimeout(() => { r.t.box = ''; void r.input.cancel('a1') }, 30)
        }
        const next = await r.ask('go on', true)
        await pass(5_000)
        expect(r.t.sent).toEqual(['from the app'])
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · stopped after clear$/)])
        expect(next.told()).toEqual([['refused', 'Not sent: you pressed Stop while it waited.']])
        r.done()
      })

      // Drawn empty after the read before the second, that Escape opens Claude Code's rewind list: the message's own read finds it,
      // and the person is told what holds the message there, as for any dialog (lib/messageHolds.ts).
      it('the rewind list open after the Escapes: nothing is typed, and the person is told it is open', async () => {
        const r = await stopped()
        r.t.stopped = (key) => { if (key === 'Escape' && clearedTwice(r)) { r.t.box = ''; r.t.dialog = CLAUDE_REWIND_LIST } }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ sent: ['from the app'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(r.said).toEqual([messageHoldText('claude', 'rewind_picker_open')])
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · dialog open after clear$/)])
        r.done()
      })

      // Past that the message waits, as for a draft, and goes in alone once the box reads empty.
      it.each([[3, 'replaced · box empty'], [60, 'replaced · box empty'], [480, 'replaced · box empty'], [600, 'not replaced · box not empty after clear']])('a box drawn empty %i ms after the Escapes: %s', async (ms, said) => {
        const r = await stopped()
        let typed = 0
        r.t.stopped = (key) => { if (key === 'Escape' && clearedTwice(r)) setTimeout(() => { typed = r.t.sent.length; r.t.box = '' }, ms) }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(typed).toBe(1)
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(new RegExp(`\\[inject\\] a1 ${said}$`))])
        r.done()
      })

      // A letter is the person's, as a list Claude Code opened is: nothing waits for the box to change from it.
      it('a letter in the box as it is read after the Escapes: it is not read again, and nothing is typed on it', async () => {
        const r = await stopped()
        r.t.stopped = (key) => { if (key === 'Escape' && clearedTwice(r)) { r.t.box = 'y'; setTimeout(() => { r.t.box = '' }, 50) } }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t.keys).toEqual(['Escape', 'Escape', 'Escape'])
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · box not empty after clear$/)])
        r.done()
      })

      // The stopped message's bubble says Stopped from the first day: once its words are cleared, its app is told so, with no
      // word of it (an older app takes a state it does not know as nothing: mobile/desktop lib/state/sent_messages.dart).
      it('cleared, the stopped message is told it is stopped, once and without words; one let go with the next, never', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        const first = await r.ask('from the app', true)
        await r.stop()
        const next = await r.ask('go on', true)
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(first.told()).toEqual([['sent'], ['stopped']])
        expect(next.told()).toEqual([['sent']])
        r.done()
        const u = driven('claude', ways.claude, asksTwice())
        const kept = await u.ask('from the app', true)
        u.input.cancel('a1', undefined, 'program')
        await pass(1_000)
        await u.ask('go on', true)
        await pass(5_000)
        expect(u.t.sent).toEqual(['from the app', 'from the appgo on'])
        expect(kept.told()).toEqual([['sent']])
        u.done()
      })

      // The second finds no turn, and presses nothing on an idle box (#6216).
      it('two Stops: the next takes its place once', async () => {
        const r = await stopped()
        await r.stop()
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        r.done()
      })

      it('another into it, two Stops: the next takes the second\'s place', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        await r.send('from the app', 'app')
        await r.send('and this', 'app')
        await r.stop()
        await r.stop()
        expect(r.t).toMatchObject({ box: 'and this', sent: ['from the app', 'and this'] })
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'and this', 'go on'], keys: ['Escape', 'Escape', 'Escape', 'Escape'] })
        r.done()
      })

      // Each of these leaves the box as it is, presses nothing, and the next message waits for the box, as for a draft (#6217).
      it.each<[string, (r: ReturnType<typeof driven>) => unknown]>([
        ['a letter before them', (r) => { r.t.box = `x${r.t.box}` }],
        ['a letter behind them', (r) => { r.t.box += 'x' }],
      ])('%s: the next waits, and nothing is pressed', async (_what, since) => {
        const r = await stopped()
        await since(r)
        const box = r.t.box
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box, sent: ['from the app'], keys: ['Escape'] })
        r.done()
      })

      // Each of these clears nothing and presses nothing: the next goes in with them, as #6217 has it, its words read as
      // the app's own with every space left out, whatever key came since.
      it.each<[string, (r: ReturnType<typeof driven>) => unknown]>([
        ['a space between them', (r) => { r.t.box = 'from  the app' }],
        ['a key on the computer since', (r) => { r.input.personTyped('a1') }],
        ['their record holding an answer or a tool call after them', (r) => { r.input.onTurnOutput('a1') }],
        ['their record\'s answer read only as the message comes', (r) => { r.t.drain = async () => { r.input.onTurnOutput('a1') } }],
        ['their record not read', (r) => { r.t.drain = async () => { throw new Error('EACCES') } }],
        ['their record never read in time', (r) => { r.t.drain = () => new Promise(() => {}) }],
      ])('%s: the next goes in with them, and nothing is pressed', async (_what, since) => {
        const r = await stopped()
        await since(r)
        const box = r.t.box
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', `${box}go on`], keys: ['Escape'] })
        r.done()
      })

      // Why nothing was cleared, once a Stop, and without a word of the box (#6252).
      it.each<[string, string, (r: ReturnType<typeof driven>) => Promise<unknown>]>([
        ['a program\'s Stop', 'not a person\'s Stop', async (r) => { r.input.cancel('a1', undefined, 'program'); await pass(1_000) }],
        ['a key on the computer since', 'typed since', async (r) => { await r.stop(); r.input.personTyped('a1') }],
        ['their record holding an answer', 'record answered', async (r) => { await r.stop(); r.input.onTurnOutput('a1') }],
        ['their record not read', 'record unread', async (r) => { await r.stop(); r.t.drain = async () => { throw new Error('EACCES') } }],
        ['a letter behind them', 'not exact', async (r) => { await r.stop(); r.t.box += 'x' }],
        ['their record without them', 'record differs', async (r) => { await r.stop() }],
      ])('%s: the log says %s, once', async (what, why, stop) => {
        const r = driven('claude', ways.claude, asksTwice())
        if (what === 'their record without them') r.t.began = () => { r.t.working = true }
        await r.send('from the app', 'app')
        await stop(r)
        await r.send('go on', 'app')
        await r.send('and more', 'app')
        await pass(5_000)
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(new RegExp(`\\[inject\\] a1 not replaced · ${why}$`))])
        expect(logged().filter((line) => /from the app|go on|and more/.test(line))).toEqual([])
        r.done()
      })

      // Wrapped at its words, as Claude Code wraps a prompt at the pane's width (56 columns at 60), it is them to the letter.
      it('a prompt its box wraps: the next takes its place', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        const long = 'Plimber the quaddle of zorvel, then fennick the ombrin vetch'
        await r.send(long, 'app')
        await r.stop()
        r.t.box = 'Plimber the quaddle of zorvel, then fennick the ombrin\nvetch'
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: [long, 'go on'], keys: ['Escape', 'Escape', 'Escape'] })
        r.done()
      })

      // A row broken where its next word would fit is not how Claude Code draws them: the next goes in with them, as #6217 has it.
      it('a prompt its box breaks short of its width: never cleared, and the next goes in with it', async () => {
        const r = await stopped()
        r.t.box = 'from the\napp'
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'from the\nappgo on'], keys: ['Escape'] })
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · not exact$/)])
        r.done()
      })

      it('a Stop as the first word came: its record holds the answer, and the next goes in with them', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        await r.send('from the app', 'app')
        r.input.onTurnOutput('a1')
        await r.stop()
        expect(r.t.box).toBe('from the app')
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'from the appgo on'], keys: ['Escape'] })
        r.done()
      })

      it('their record never had them: the next goes in with them, and nothing is pressed', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        r.t.began = () => { r.t.working = true }
        await r.send('from the app', 'app')
        await r.stop()
        expect(r.t.box).toBe('from the app')
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'from the appgo on'], keys: ['Escape'] })
        r.done()
      })

      it('shown as `[Pasted text]`: the next waits, and nothing is pressed', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        const long = 'one\ntwo\nthree\nfour'
        await r.send(long, 'app')
        await r.stop()
        r.t.box = '[Pasted text #1 +3 lines]'
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '[Pasted text #1 +3 lines]', sent: [long], keys: ['Escape'] })
        r.done()
      })

      it('a program\'s Stop: the next goes in with them, as #6217 has it, and nothing is pressed', async () => {
        const r = await stopped((r) => r.input.cancel('a1', undefined, 'program'))
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'from the appgo on'], keys: ['Escape'] })
        r.done()
      })

      // An Escape typed in the terminal reaches the engine past Harness: no Stop of Harness's put the words back, and nothing
      // clears them. Read exactly as the app's own, the next goes in with them, whatever key put them back (#6217).
      it('a Stop typed in the terminal: the next goes in with them, and nothing is pressed', async () => {
        const r = driven('claude', ways.claude, asksTwice())
        await r.send('from the app', 'app')
        r.input.personTyped('a1')
        r.t.working = false
        r.t.box = 'from the app'
        r.input.onTurnEnded('a1', false, true)
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: '', sent: ['from the app', 'from the appgo on'], keys: [] })
        r.done()
      })

      it('a teammate\'s message: it waits, and nothing is pressed', async () => {
        const r = await stopped()
        await r.send('go on', 'teammate')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app'], keys: ['Escape'] })
        r.done()
      })

      it('the box not empty after the Escapes: nothing is typed, the next waits, and no key is pressed again', async () => {
        const r = await stopped(undefined, runs)
        await r.send('go on', 'app')
        await pass(10_000)
        expect(r.t).toMatchObject({ box: 'from the app', sent: ['from the app'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · box not empty after clear$/)])
        expect(logged().filter((line) => line.includes('from the app') || line.includes('go on'))).toEqual([])
        r.done()
      })

      it('a letter typed between the Escapes and the paste: nothing is typed, and the log says the box is not empty', async () => {
        const r = await stopped()
        r.t.stopped = (key) => { ways.claude(r, key); if (key === 'Escape' && !r.t.box) r.t.box = 'y' }
        await r.send('go on', 'app')
        await pass(5_000)
        expect(r.t).toMatchObject({ box: 'y', sent: ['from the app'], keys: ['Escape', 'Escape', 'Escape'] })
        expect(logged().filter((line) => line.includes('replaced'))).toEqual([expect.stringMatching(/not replaced · box not empty after clear$/)])
        r.done()
      })
    })

    it('the app\'s own began the turn, a Stop, then a key on the computer, the words as they were: the next goes in with it', async () => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      await r.stop()
      r.input.personTyped('a1')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the app', 'from the appgo on'])
      r.done()
    })

    it.each<[string, (r: ReturnType<typeof driven>) => void]>([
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
  // #6217: words the box reads as exactly the app's own unsent or put-back words are the app's, whatever key put them back: a
  // No to an approval, an Escape typed on the computer or the phone, the app's own Stop. One letter changed, they are a draft.
  describe('the app\'s own words, put back by any key', () => {
    const logged = () => vi.mocked(console.log).mock.calls.map((line) => line.join(' ')).filter((line) => line.includes('hold · ')).map((line) => line.slice(line.indexOf('hold · ')))

    it('codex: the app\'s own queued, back in the box by a No to its approval: the next goes in with it', async () => {
      const r = atWork('codex')
      await r.send('from the app', 'app')
      expect(r.t.queue).toEqual(['from the app'])
      r.t.dialog = permissionOf('codex')
      // No, pressed on the computer: Codex ends the turn and gives what it queued back to the box.
      r.input.personTyped('a1')
      r.t.dialog = null
      replaces(r, 'C-c')
      r.input.onTurnEnded('a1')
      expect(r.t.box).toBe('from the app')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: '', sent: ['from the appgo on'] })
      expect(logged()).toContain('hold · own')
      expect(r.said).toEqual([])
      r.done()
    })

    it('claude: the app\'s own begun, back in the box by an Escape typed on the computer: the next goes in with it', async () => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      expect(r.t.sent).toEqual(['from the app'])
      // Escape before its first word, typed in the terminal: Claude Code puts the prompt back in its box.
      r.input.personTyped('a1')
      runs(r, 'Escape')
      r.input.onTurnEnded('a1')
      expect(r.t.box).toBe('from the app')
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the app', 'from the appgo on'])
      expect(logged()).toEqual(['hold · own'])
      r.done()
    })

    // Builder's review: the joined message's record held its own words alone, so a second Stop's put-back "AB" was nobody's.
    // A program's Stops: a person's lets the next take the prompt's place instead (#6252).
    it('the app\'s own put back, joined by the next, stopped again before its first word: the one after goes in with them', async () => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      await r.stop('program')
      expect(r.t.box).toBe('from the app')
      await r.send(' and more', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the app', 'from the app and more'])
      await r.stop('program')
      expect(r.t.box).toBe('from the app and more')
      await r.send(' go on', 'app')
      await pass(5_000)
      expect(r.t.sent).toEqual(['from the app', 'from the app and more', 'from the app and more go on'])
      r.done()
    })

    // Each join tells the messages whose words it took in that they were sent, and keeps only its own receipt with the joined
    // words: the next join tells none of them again, however many Stops come. A copy of one sent again still hears sent, by the
    // id it was taken under (lib/sessionInput.ts `take`). A program's Stops, as above (#6252).
    it('three Stop-and-join cycles keep one receipt each, and each earlier message hears sent once', async () => {
      const r = driven('claude', ways.claude)
      const take = r.input.take.bind(r.input)
      // Each kept receipt told sent, and at which message's write: the message's own index, or a later one's join.
      const told: Array<[id: string, at: number]> = []
      let at = 0
      vi.spyOn(r.input, 'take').mockImplementation((agentId, receipt) => {
        const taken = take(agentId, receipt)
        const became = taken?.became, id = receipt?.id
        if (taken && became && id) taken.became = (state, words) => { if (state === 'sent') told.push([id, at]); became(state, words) }
        return taken
      })
      const app = (id: string) => Object.assign(vi.fn(), { id, became: vi.fn() })
      const receipts = ['m0', 'm1', 'm2', 'm3'].map(app)
      const words = ['from the app', ' and more', ' go on', ' and done']
      for (const [i, text] of words.entries()) {
        at = i
        if (i > 0) await r.stop('program')
        r.input.submit('a1', text, undefined, receipts[i], { client: 'identity-app' })
        await pass(5_000)
      }
      expect(r.t.sent.at(-1)).toBe(words.join(''))
      expect(told.filter(([id, when]) => when > Number(id.slice(1)))).toEqual([['m0', 1], ['m1', 2], ['m2', 3]])
      // Each app hears one ending: its own turn started, which it is told as sent.
      for (const receipt of receipts) expect([receipt.mock.calls, receipt.became.mock.calls]).toEqual([[['started']], []])
      const copy: MessageReceipt = app('m0')
      expect(take('a1', copy)).toBeNull()
      expect(vi.mocked(copy.became!).mock.calls.map(([state]) => state)).toEqual(['sent'])
      r.done()
    })

    it('the app\'s own put back, one letter changed: the next waits', async () => {
      const r = driven('claude', ways.claude)
      await r.send('from the app', 'app')
      r.input.personTyped('a1')
      runs(r, 'Escape')
      r.input.onTurnEnded('a1')
      r.t.box = 'from the apq'
      await r.send('go on', 'app')
      await pass(5_000)
      expect(r.t).toMatchObject({ box: 'from the apq', sent: ['from the app'] })
      expect(logged()).toEqual(['hold · typed'])
      r.done()
    })
  })
})

// Restarted, the row's mark is all that is left of words in the box: whether they are a whole message nobody knows (#6058).
describe.each(['claude', 'codex'] as const)('%s: a mark from before a restart', (engine) => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('after a restart a left mark with no text is never told to press Enter', async () => {
    const a = agent(engine)
    a.t.box = 'words from before'
    a.t.session.wordsInBox = { process: structuredClone(a.t.session.processIdentity!), at: Date.now() }
    const r = build(engine, a)
    r.input.submit('a1', 'the next one')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.said).toEqual([wordsBehindText(engine)])
    expect(r.t).toMatchObject({ box: 'words from before', sent: [], keys: [] })
    r.t.dialog = permission
    r.input.submit('a1', 'one more')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.said.filter((text) => /Enter/.test(text))).toEqual([])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })
})

/** A message's pictures that left part of it in Claude Code's box (#6162): an Enter there sends that part alone, so Harness never
 *  presses it, and the person is told once, at once, that part of the message is left. */
describe('part of a message with pictures left in the box', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const pictures = ['/kept/picture-a.png', '/kept/picture-b.jpg']
  /** The person's message with [pictures], as an app sends it: what it is told. [after]: run after each paste, by its count. */
  const send = async (r: ReturnType<typeof build>, content: string, after: (pastes: number) => void) => {
    let pastes = 0
    r.whileTyping(() => after(++pastes))
    const messageId = randomUUID()
    r.messageRequest({ agentId: 'a1', content, messageId, pictures }, () => {}, null)
    await pass(60_000)
    r.whileTyping()
    return () => r.outcomes.filter((outcome) => outcome.messageId === messageId && outcome.message).map(({ message }) => message)
  }
  const pressEnter = /Press Enter|press Enter/

  it('pictures left in the box are never sent by Harness: no Enter, the person is told part of the message is left', async () => {
    const r = build('claude')
    const told = await send(r, 'hi', (pastes) => { if (pastes === 2) r.t.dialog = permission })
    expect(told()).toEqual([picturesLeftText('claude', 'permission_open')])
    r.input.submit('a1', 'the next one')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    r.t.dialog = null
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.t).toMatchObject({ box: '[Image #1][Image #2]', sent: [], keys: [] })
    expect(r.said.filter((text) => pressEnter.test(text))).toEqual([])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a command\'s words and some pictures left in the box are never sent by Harness', async () => {
    const r = build('claude')
    const told = await send(r, '/review hi', (pastes) => { if (pastes === 2) r.t.lease = false })
    expect(told()).toEqual([picturesLeftText('claude', null)])
    r.t.lease = true
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.t).toMatchObject({ box: '/review hi[Image #1]', sent: [], keys: [] })
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('the next message waits while a partial pictures box holds anything, and goes once it is empty', async () => {
    const r = build('claude')
    await send(r, 'hi', (pastes) => { if (pastes === 2) r.t.lease = false })
    r.t.lease = true
    r.input.submit('a1', 'the next one')
    await pass(5_000)
    expect(r.t).toMatchObject({ box: '[Image #1][Image #2]', sent: [], keys: [] })
    // The person cleared it in the terminal.
    r.t.box = ''
    await pass(5_000)
    expect(r.t.sent).toEqual(['the next one'])
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a partial pictures box that reads changed is held, never sent, never told press Enter', async () => {
    const r = build('claude')
    const told = await send(r, 'hi', (pastes) => { if (pastes === 2) r.t.lease = false })
    r.t.lease = true
    // The person typed behind the marks: still part of a message, never sent, and nothing is typed behind it.
    r.t.box += ' and mine'
    r.input.submit('a1', 'the next one')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(told()).toEqual([picturesLeftText('claude', null)])
    expect(r.said.filter((text) => pressEnter.test(text))).toEqual([])
    expect(r.t).toMatchObject({ box: '[Image #1][Image #2] and mine', sent: [], keys: [] })
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a message behind part of an earlier one is told it waits, with no Enter in the words', async () => {
    const r = build('claude')
    await send(r, 'hi', (pastes) => { if (pastes === 2) r.t.lease = false })
    r.t.lease = true
    r.input.submit('a1', 'the next one')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.said).toEqual([picturesLeftText('claude', null), partBehindText('claude')])
    expect(r.said.filter((text) => /Enter/.test(text))).toEqual([])
    expect(r.t).toMatchObject({ sent: [], keys: [] })
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a partial box that cannot be read ends at the unread bound, not a day', async () => {
    const r = build('claude')
    await send(r, 'hi', (pastes) => { if (pastes === 2) r.t.lease = false })
    r.t.lease = true
    r.t.readable = false
    r.input.submit('a1', 'the next one')
    await pass(PANE_WAIT_MAX_MS + 5_000)
    expect(r.said).toEqual([picturesLeftText('claude', null), messageUnreadableText('claude', false)])
    r.t.readable = true
    expect(r.t).toMatchObject({ box: '[Image #1][Image #2]', sent: [], keys: [] })
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })

  it('a lease lost after the marks went in is told as part of the message left, not press Enter', async () => {
    const r = build('claude')
    const told = await send(r, 'hi', (pastes) => { if (pastes === 2) r.t.lease = false })
    expect(told()).toEqual([picturesLeftText('claude', null)])
    expect(r.said.filter((text) => pressEnter.test(text))).toEqual([])
    expect(r.t).toMatchObject({ box: '[Image #1][Image #2]', sent: [], keys: [] })
    r.input.forget('a1'); r.deviceInput.forget('a1')
  })
})
