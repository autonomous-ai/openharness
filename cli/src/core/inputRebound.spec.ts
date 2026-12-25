import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeImageToOsClipboard } from '../lib/osClipboard.js'
import { keepPicture } from '../lib/pasteDropFiles.js'
import type { RegisteredSession } from '../lib/registry.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { terminalEnterWithheld, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { createForgetSession, type ForgetDeps } from './agents/forget.js'
import { createInput, type InputDeps } from './input.js'

// No test here writes to the computer's own clipboard.
vi.mock('../lib/osClipboard.js', () => ({ writeImageToOsClipboard: vi.fn(), picturesProved: () => true }))

const ok = { state: 'succeeded', dispatch: 'executed', value: undefined } as never as TerminalActionResult
const rule = '─'.repeat(60)
const PASTE_MS = 100
/** How long a picture takes from its Ctrl+V to its mark. */
const MARK_MS = 45

/**
 * An agent whose `/clear` gives it another conversation in the same pane and process (#5748), with the daemon's own input and
 * its own way to let a conversation go. Its screen and its box are read only under the conversation it is in, as the reader's fence has it.
 */
function build() {
  const t = { box: '', drawMs: 0, drawnAt: 0, deaf: false, sent: [] as string[], said: [] as string[], outcomes: [] as string[], dial: [] as string[],
    /** Its row is gone; its screen can't be read; the keys pressed. */
    gone: false, unread: false, keys: [] as string[], marks: 0,
    session: { agentId: 'a1', engine: 'claude', sessionId: 's1', boundAt: 1, processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [] } as unknown as RegisteredSession }
  const enter = (): void => { if (t.deaf) return; if (t.box) t.sent.push(t.box); t.box = '' }
  const fence = ({ sessionId, engine, processIdentity }: RegisteredSession): string => JSON.stringify([sessionId, engine, processIdentity])
  const read = (session: RegisteredSession): boolean => !t.gone && fence(session) === fence(t.session)
  const { input, deviceInput, messageRequest } = createInput({
    readScreen: async (session: RegisteredSession, capture: string | null) => read(session) ? readInlineScreen(session, capture) : null,
    submission: { ...inlineSubmission, read: async (session: RegisteredSession, capture: string, prompt: string) => read(session) ? inlineSubmission.read(session, capture, prompt) : null },
    resolve: (id: string) => !t.gone && (id === 'a1' || id === t.session.sessionId) ? t.session : undefined, byAgent: () => t.session,
    terminal: {
      validateTerminal: async () => true,
      captureTerminal: async () => t.gone || t.unread ? null : ['● Done.', '', rule, `❯ ${Date.now() < t.drawnAt ? '' : t.box}`, rule, '  ? for shortcuts'].join('\n'),
      keyTerminalAction: async (_id: string, key: string, allowed?: () => boolean) => {
        if (allowed?.() === false) return { state: 'failed', dispatch: 'not_started', reason: 'lease' }
        t.keys.push(key)
        if (key === 'Enter') enter()
        if (key === 'C-v') setTimeout(() => { t.box += `[Image #${++t.marks}] ` }, MARK_MS)
        return ok
      },
      submitTerminalAction: async (_id: string, text: string, options?: SubmitOptions) => {
        t.box += text
        t.drawnAt = Date.now() + t.drawMs
        await new Promise((resolve) => setTimeout(resolve, PASTE_MS))
        const why = await options?.beforeEnter?.()
        if (why) return terminalEnterWithheld(why)
        enter(); return ok
      },
      pinTerminalControl: () => () => {},
    },
    deliveries: { settled: () => {}, canWrite: () => true }, agentIdFor: () => 'a1', emit: () => {}, openTurn: async () => [],
    device: () => ({ delivery: (e: { deliveryId: string; state: string }) => { t.dial.push(`${e.deliveryId} ${e.state}`) }, inputDispatched: () => {}, inputStatus: () => {}, agentGone: () => {} }),
    clients: { send: (f: { payload: { message: string; state?: string } }) => { f.payload.state ? t.outcomes.push(f.payload.state) : t.said.push(f.payload.message) }, sendCommander: () => {} },
  } as unknown as InputDeps)
  const nothing = { forget: () => {}, delete: () => {}, remove: () => {}, removeSession: async () => {} }
  const forgetSession = createForgetSession({
    registry: { resolve: () => t.session, bySession: () => undefined }, input, deviceInput, syncRecapPool: () => {}, forgetAttach: () => {},
    normalizers: nothing, turnStartedAt: nothing, neverFoldedHistory: nothing, replayedFirstTurn: nothing, runtimeProfiles: nothing,
    watcher: nothing, mirror: nothing, cursorDiscovery: nothing, clearWaitWatch: () => {}, stopHeartbeat: () => {},
  } as unknown as ForgetDeps)
  /** The engine's hook names its new conversation: the row is in it, then the old one is let go (core/agents/bind.ts). */
  const rebound = async (): Promise<void> => {
    t.session = { ...t.session, sessionId: 's2', boundAt: 2 }
    await forgetSession('s1', { force: true, keepAgent: true, keepInput: true, agentId: 'a1' })
  }
  return { t, input, deviceInput, messageRequest, rebound }
}

describe('messages sent as /clear gives the agent another conversation (#5748)', () => {
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => { vi.useFakeTimers(); for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('the next message waits for the one being typed, each its own turn', async () => {
    const { t, input, rebound } = build()
    input.submit('a1', 'the first ask')
    await pass(PASTE_MS / 2)
    await rebound()
    await pass(700)
    input.submit('a1', 'the second ask')
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
    expect(t.box).toBe('')
  })

  it('one that already waited behind the one being typed is sent too', async () => {
    const { t, input, rebound } = build()
    input.submit('a1', 'the first ask')
    input.submit('a1', 'the second ask')
    await pass(PASTE_MS / 2)
    await rebound()
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
  })

  it('one sent alone is sent, with nobody sending another', async () => {
    const { t, input, rebound } = build()
    input.submit('a1', 'the first ask')
    await pass(PASTE_MS / 2)
    await rebound()
    await pass(20_000)
    expect(t).toMatchObject({ sent: ['the first ask'], box: '' })
  })

  it.each([['a person\'s', undefined], ['a delivery', 'x1']])('%s, sent in the new conversation, is not said to be unconfirmed while its turn is slow to come', async (_, deliveryId) => {
    const { t, input, rebound } = build()
    input.submit('a1', 'the first ask', deliveryId)
    await pass(PASTE_MS / 2)
    await rebound()
    while (!t.sent.length) await pass(100)
    const said = [...t.said]
    await pass(8_000)
    expect(t.said).toEqual(said)
    expect(input.awaitingConfirmation('a1')).toBe(true)
    input.onTurnStarted('a1', 'the first ask')
    expect(t.dial.at(-1)).toBe(deliveryId && 'x1 started')
  })

  it('a dial\'s message waits for a person\'s being typed', async () => {
    const { t, input, deviceInput, rebound } = build()
    input.submit('a1', 'from the app')
    await pass(PASTE_MS / 2)
    await rebound()
    deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(20_000)
    expect(t.sent).toEqual(['from the app', 'from the dial'])
  })

  it('a person\'s message waits for a dial\'s being typed', async () => {
    const { t, input, deviceInput, rebound } = build()
    deviceInput.submit('a1', 'from the dial', 'd1')
    await pass(PASTE_MS / 2)
    await rebound()
    input.submit('a1', 'from the app')
    await pass(20_000)
    expect(t.sent).toEqual(['from the dial', 'from the app'])
  })

  it('a dial\'s messages are each their own turn', async () => {
    const { t, deviceInput, rebound } = build()
    deviceInput.submit('a1', 'the first ask', 'd1')
    await pass(PASTE_MS / 2)
    await rebound()
    deviceInput.submit('a1', 'the second ask', 'd2')
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
  })

  it('a dial\'s message sent alone is sent, and one that waited behind it too, each said to be on its way', async () => {
    const { t, deviceInput, rebound } = build()
    deviceInput.submit('a1', 'the first ask', 'd1')
    deviceInput.submit('a1', 'the second ask', 'd2')
    await pass(PASTE_MS / 2)
    await rebound()
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
    expect(t.dial.filter((said) => /rejected|unknown/.test(said))).toEqual([])
    expect(t.dial.filter((said) => said.endsWith('delivered'))).toEqual(['d1 delivered', 'd2 delivered'])
  })

  it('/clear itself, which no turn confirms, holds nothing up and is no error', async () => {
    const { t, input, deviceInput, rebound } = build()
    input.submit('a1', '/clear')
    await pass(PASTE_MS + 1)
    expect(input.awaitingConfirmation('a1')).toBe(true)
    await rebound()
    expect(input.awaitingConfirmation('a1')).toBe(false)
    input.submit('a1', 'the first ask')
    await pass(PASTE_MS + 1)
    expect(t.sent).toEqual(['/clear', 'the first ask'])
    input.onTurnStarted('a1', 'the first ask'); input.onTurnEnded('a1')
    deviceInput.submit('a1', '/clear', 'd1')
    await pass(PASTE_MS + 1)
    await rebound()
    expect(t.dial.at(-1)).toBe('d1 unknown')
    deviceInput.submit('a1', 'the second ask', 'd2')
    await pass(PASTE_MS + 1)
    expect(t.sent).toEqual(['/clear', 'the first ask', '/clear', 'the second ask'])
    expect(t.said).toEqual([])
  })

  it.each([['/clear', 'sent'], ['the first ask', 'unknown'], ['/some/path/a.ts is broken', 'unknown']])('the app that sent %s hears it is %s, and it is counted as before', async (content, state) => {
    const { t, messageRequest, rebound } = build(), counted = vi.fn()
    messageRequest({ agentId: 'a1', content, messageId: 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45' }, counted)
    await pass(PASTE_MS + 1)
    expect(t.outcomes).toEqual([])
    await rebound()
    expect(t.outcomes).toEqual([state])
    expect(counted.mock.calls).toEqual([['turn_ended']])
    expect(t.said).toEqual([])
  })

  it('the old conversation\'s open turn is over: a question or a picker may take the pane', async () => {
    const { input, rebound } = build()
    input.onTurnStarted('a1', 'an ask')
    expect(input.acquireControl('a1')).toBeNull()
    await rebound()
    expect(input.acquireControl('a1')).not.toBeNull()
  })

  it('one whose Enter the engine did not take is sent before the next, never joined with it', async () => {
    const { t, input, rebound } = build()
    t.deaf = true
    input.submit('a1', 'the first ask')
    await pass(PASTE_MS + 1)
    t.deaf = false
    await rebound()
    expect(t).toMatchObject({ sent: [], box: 'the first ask' })
    input.submit('a1', 'the second ask')
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
  })

  it.each(['the app', 'a dial'])('a message from %s is sent soon after: nothing looks for long at the conversation that is over (#5757)', async (from) => {
    const { t, input, deviceInput, rebound } = build()
    if (from === 'a dial') deviceInput.submit('a1', 'the first ask', 'd1')
    else input.submit('a1', 'the first ask')
    await pass(PASTE_MS / 2)
    await rebound()
    await pass(2_000)
    expect(t.sent).toEqual(['the first ask'])
  })

  it.each(['the app', 'a dial'].flatMap((from) => [1_500, 2_500, 3_500].map((ms) => [from, ms] as const)))('a message from %s the engine draws only %i ms later is sent, and not joined with the next (#5757)', async (from, ms) => {
    const { t, input, deviceInput, rebound } = build()
    const send = (text: string, id: string) => from === 'a dial' ? deviceInput.submit('a1', text, id) : input.submit('a1', text)
    t.drawMs = ms
    send('the first ask', 'd1')
    await pass(PASTE_MS / 2)
    await rebound()
    await pass(6_000)
    expect(t.sent).toEqual(['the first ask'])
    input.onTurnStarted('a1', 'the first ask')
    deviceInput.onTurnStarted('a1', 'the first ask')
    input.onTurnEnded('a1')
    deviceInput.onTurnEnded('a1')
    t.drawMs = 0
    send('the second ask', 'd2')
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
  })

  it('nor is a dial\'s, whose message is said to be unsure', async () => {
    const { t, input, deviceInput, rebound } = build()
    t.deaf = true
    deviceInput.submit('a1', 'the first ask', 'd1')
    await pass(PASTE_MS + 1)
    t.deaf = false
    await rebound()
    expect(t).toMatchObject({ sent: [], box: 'the first ask' })
    expect(t.dial.at(-1)).toBe('d1 unknown')
    input.submit('a1', 'the second ask')
    await pass(20_000)
    expect(t.sent).toEqual(['the first ask', 'the second ask'])
  })

  it('a first task not taken yet is let go, for the binding pass to hand over again', async () => {
    const { t, input, rebound } = build()
    input.expectFirstTask('a1')
    await rebound()
    expect(input.firstTaskWaiting('a1')).toBe(false)
    input.submit('a1', 'the first ask')
    await pass(PASTE_MS + 1)
    expect(t.sent).toEqual(['the first ask'])
  })

  it('an agent nothing was sent to has nothing to keep', async () => {
    const { t, rebound } = build()
    await rebound()
    expect(t).toMatchObject({ sent: [], box: '', dial: [] })
  })

  // Given back too, the person sent "never mind, keep it", and the agent got "delete the old table" first (#6057).
  describe('one whose Enter was never taken waits in the prompt, and the app is told so', () => {
    const never = async () => {
      const run = build(), counted = vi.fn()
      const send = () => run.messageRequest({ agentId: 'a1', content: 'delete the old table', messageId: 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45' }, counted)
      run.t.deaf = true
      send()
      await pass(20_000)
      expect(run.t).toMatchObject({ sent: [], box: 'delete the old table', outcomes: ['in_prompt'] })
      expect(run.t.said).toEqual(['The agent did not accept the message. Please try again.'])
      expect(counted.mock.calls).toEqual([['not_submitted']])
      run.t.deaf = false
      return { ...run, send }
    }

    it('the next message sends it first, as it was told', async () => {
      const { t, input } = await never()
      input.submit('a1', 'the next ask')
      await pass(20_000)
      expect(t.sent).toEqual(['delete the old table', 'the next ask'])
    })

    it('a copy of it, sent when that word was lost, sends it by its one Enter', async () => {
      const { t, input, send } = await never()
      send()
      await pass(2_000)
      expect(t).toMatchObject({ sent: ['delete the old table'], box: '' })
      input.onTurnStarted('a1', 'delete the old table')
      expect(t.outcomes).toEqual(['in_prompt', 'sent'])
    })
  })

  // Its pictures go in one by one before its words (core/messagePictures.ts), each behind a look at the box (#6162).
  describe('one with a picture', () => {
    const LEFT = 'The picture may still be in the agent\'s prompt. Check before adding it again.'
    const BEFORE_ITS_FIRST_KEY = 'before its first key', BEFORE_THE_MARK = 'before the mark shows', AS_IT_IS_PROVED = 'just as the last mark is proved'
    type Run = ReturnType<typeof build>

    /** Sent from the phone, and [happens] at [moment]. Answers how long after that it was over: sent, or its app told. */
    const send = async (run: Run, moment: string, happens: () => unknown): Promise<number> => {
      vi.useRealTimers()
      const picture = await keepPicture(new Uint8Array([1]))
      vi.useFakeTimers()
      let since = 0
      const now = (): void => { since = performance.now(); void happens() }
      vi.mocked(writeImageToOsClipboard).mockImplementation(async () => {
        if (moment === BEFORE_ITS_FIRST_KEY && !since) now()
        return { state: 'written', done: () => {}, stillOurs: async () => { if (moment === AS_IT_IS_PROVED) now(); return true } }
      })
      run.messageRequest({ agentId: 'a1', content: `the first ask\n${picture}`, messageId: 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45' }, undefined, true)
      if (moment === BEFORE_THE_MARK) { await pass(MARK_MS / 2); now() }
      if (moment === 'as its words are typed') { while (!run.t.box.includes('the first ask')) await pass(10); now() }
      for (let waited = 0; waited < 90_000 && !run.t.sent.length && run.t.outcomes.length < 2; waited += 10) await pass(10)
      return performance.now() - since
    }

    it.each([BEFORE_THE_MARK, AS_IT_IS_PROVED, 'as its words are typed'])('goes on in the new conversation and is sent: rebound %s', async (moment) => {
      const run = build(), { t, input } = run
      expect(await send(run, moment, run.rebound)).toBeLessThan(500)
      expect(t.sent).toEqual(['[Image #1] the first ask'])
      input.onTurnStarted('a1', t.sent[0]!)
      expect(t.outcomes).toEqual(['waiting', 'sent'])
      expect(t).toMatchObject({ keys: ['C-v'], said: [], box: '' })
    })

    // The registry gives a row its new process in place.
    const engineGoes = ({ t, input }: Run) => ({
      'the agent is closed': () => { t.gone = true; input.forget('a1') },
      'another process is in its pane': () => { t.session.processIdentity = { pid: 2, startMarker: 'two' } as RegisteredSession['processIdentity'] },
      'another engine is in its pane': () => { t.session = { ...t.session, engine: 'codex' } },
    })
    it.each((['the agent is closed', 'another process is in its pane', 'another engine is in its pane'] as const)
      .flatMap((what) => [BEFORE_THE_MARK, AS_IT_IS_PROVED].map((moment) => [what, moment] as const)))(
      '%s %s: ended at once, no key more, and told that a picture may be left', async (what, moment) => {
        const run = build(), { t } = run
        expect(await send(run, moment, engineGoes(run)[what])).toBeLessThan(500)
        expect(t).toMatchObject({ outcomes: ['waiting', 'refused'], said: [LEFT], keys: ['C-v'], sent: [] })
      })

    it.each([['the agent is closed', ['waiting', 'refused'], []],
      // Asked again of the engine that runs there by then.
      ['another process is in its pane', ['waiting'], ['[Image #1] the first ask']]] as const)(
      '%s before its first key: as with words alone, never that a picture may be left', async (what, outcomes, sent) => {
        const run = build(), { t } = run
        expect(await send(run, BEFORE_ITS_FIRST_KEY, engineGoes(run)[what])).toBeLessThan(1_500)
        expect(t).toMatchObject({ outcomes, said: [], sent })
      })

    it('its screen can\'t be read once its last mark was seen: 3 seconds, as before Enter, and told that a picture may be left', async () => {
      const run = build(), { t } = run
      const took = await send(run, AS_IT_IS_PROVED, () => { t.unread = true })
      expect(took).toBeGreaterThanOrEqual(3_000)
      expect(took).toBeLessThan(3_500)
      expect(t).toMatchObject({ outcomes: ['waiting', 'refused'], said: [LEFT], keys: ['C-v'], sent: [] })
    })
  })
})
