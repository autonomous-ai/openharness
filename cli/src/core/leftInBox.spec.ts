import { describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../lib/registry.js'
import { LEFT_IN_BOX, LEFT_UNSURE } from '../lib/sessionInput.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { terminalEnterWithheld, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { messageWriter } from './input.js'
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
    enterLease: true }
  const press = (): void => { if (t.box) t.sent.push(t.box); t.box = '' }
  const deps = {
    readScreen: readInlineScreen, submission: inlineSubmission, resolve: () => t.session,
    terminal: {
      validateTerminal: async () => true,
      captureTerminal: async () => !t.readable ? null : t.dialog ?? screens[engine](...t.box.split('\n')),
      keyTerminalAction: async (_id: string, key: string): Promise<TerminalActionResult> => {
        if (!t.enterLease) return { state: 'failed', dispatch: 'not_started', reason: 'lease' } as never
        t.keys.push(key); press(); return ok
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
  return { t, left, write, whileTyping: (run?: () => void) => { during = run } }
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
