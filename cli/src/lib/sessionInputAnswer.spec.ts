import { afterEach, describe, expect, it, vi } from 'vitest'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { SessionInputController, type MessageReceipt, type SessionInputDeps } from './sessionInput.js'
import type { RegisteredSession } from './registry.js'
import { TERMINAL_LEASE_REFUSED, type TerminalActionResult } from './terminalTypes.js'
import { PROCESS_ENGINES } from '../engines/types.js'
import { submissionPolicy } from '../engines/submissionPolicies.js'
import { uncapturedScreen } from '../engines/kit/screen.js'
import { readFileSync } from 'node:fs'
import type { ScreenReading } from '../engines/facets/screen.js'

// #6176: a message typed into a running turn waits for a turn of its own, and that turn may wait for a question the agent
// asks. The answer to it goes in once the message's own write is done; nothing more of the message is typed after it.

/** The engines that take typing while they work, by their own policies: a new one is in this table without a line here. */
const MID_TURN = PROCESS_ENGINES.filter((engine) => submissionPolicy(engine)?.typesWhileBusy === true)

const claudeBox = (draft: string) => `${'─'.repeat(40)}\n❯ ${draft}\n${'─'.repeat(40)}\n  ? for shortcuts`

function session(engine: RegisteredSession['engine']): RegisteredSession {
  return {
    schemaVersion: 2,
    active: true,
    sessionId: 's1', engine, launcherId: 'h1', agentId: 'h1', boundAt: 0, transcriptPath: '/tmp/s1.jsonl', projectDir: 'tmp', cwd: '/tmp',
    tmuxPane: '%1', source: null, title: null, model: null, cliVersion: null, processIdentity: null,
    runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux\u0000%1',
    registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function rig(engine: RegisteredSession['engine'], over: Partial<SessionInputDeps> = {}) {
  const said: string[] = []
  const inject = vi.fn(async (_target: string, _text: string): Promise<boolean | TerminalActionResult> => true)
  const sendKey = vi.fn(async (_target: string, _key: string, _allowed?: () => boolean): Promise<boolean | TerminalActionResult> => true)
  const onError = vi.fn()
  // Its engine says it took each paste a moment after, as Claude Code's prompt hook does (core/main.ts `onPromptHook`).
  const controller: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
    getSession: () => session(engine), validateRuntime: async () => true, sendKey, capture: async () => claudeBox(''), onError, ...over,
    inject: async (target, text) => { const typed = await (over.inject ?? inject)(target, text); setTimeout(() => controller.promptTaken('h1')); return typed } })
  const send = (text: string): void => {
    const receipt: MessageReceipt = Object.assign((outcome: string) => { said.push(outcome) },
      { became: (state: string) => { said.push(`became ${state}`) } })
    controller.submit('s1', text, undefined, receipt)
  }
  const answer = () => controller.acquireControl('s1', { forAnswer: true })
  const enters = () => (over.sendKey ? vi.mocked(over.sendKey) : sendKey).mock.calls.filter(([, key]) => key === 'Enter').length
  const pastes = () => (over.inject ? vi.mocked(over.inject) : inject).mock.calls.length
  return { controller, said, send, answer, enters, pastes, onError }
}

describe('an answer goes in whatever message was typed before it', () => {
  afterEach(() => vi.useRealTimers())

  describe.each(MID_TURN)('%s, a message typed into the running turn', (engine) => {
    const typedIntoTurn = async () => {
      vi.useFakeTimers()
      const r = rig(engine)
      r.controller.setTurnOpen('s1', true)
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(1)
      expect(r.pastes()).toBe(1)
      return r
    }

    it('takes the answer at once, and types nothing more of the message after it', async () => {
      const r = await typedIntoTurn()
      const release = r.answer()
      expect(release).not.toBeNull()
      await vi.advanceTimersByTimeAsync(30_000)
      release!()
      await vi.advanceTimersByTimeAsync(30_000)
      // The engine took it into the same turn: that turn's end settles it, once.
      r.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(30_000)
      expect([r.pastes(), r.enters()]).toEqual([1, 0])
      expect(r.said).toEqual(['became sent', 'taken'])
      r.controller.forget('s1')
    })

    it('settles it once when the turn ends while the answer goes in, and its own turn follows', async () => {
      const r = await typedIntoTurn()
      const release = r.answer()!
      r.controller.onTurnEnded('s1')
      await vi.advanceTimersByTimeAsync(30_000)
      release()
      r.controller.onTurnStarted('s1', 'look at the logs')
      await vi.advanceTimersByTimeAsync(30_000)
      expect([r.pastes(), r.enters()]).toEqual([1, 0])
      expect(r.said).toEqual(['became sent', 'taken'])
      r.controller.forget('s1')
    })

    it('still keeps every caller but an answer behind the message', async () => {
      const r = await typedIntoTurn()
      expect(r.controller.acquireControl('s1')).toBeNull()
      expect(r.controller.acquireControl('s1', { duringTurn: true })).toBeNull()
      expect(await r.controller.typeCommand('s1', '/session x')).toBe('refused')
      r.controller.forget('s1')
    })

    it('keeps the answer out while the message is in the pane, and takes it once that write returns', async () => {
      vi.useFakeTimers()
      const paste = deferred<boolean>()
      const r = rig(engine, { inject: vi.fn(async () => paste.promise) })
      r.controller.setTurnOpen('s1', true)
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(1)
      expect(r.pastes()).toBe(1)
      expect(r.answer()).toBeNull()
      paste.resolve(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(r.answer()).not.toBeNull()
      r.controller.forget('s1')
    })

    it('starts no write behind it while the answer holds the pane, and types it once after', async () => {
      vi.useFakeTimers()
      const checked = deferred<boolean>()
      let checks = 0
      const r = rig(engine, { validateRuntime: async () => ++checks === 2 ? checked.promise : true })
      r.controller.setTurnOpen('s1', true)
      r.send('first')
      r.send('second')
      await vi.advanceTimersByTimeAsync(1)
      expect(r.pastes()).toBe(1)
      const release = r.answer()
      expect(release).not.toBeNull()
      checked.resolve(true)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(r.pastes()).toBe(1)
      release!()
      await vi.advanceTimersByTimeAsync(1)
      expect(r.pastes()).toBe(2)
      r.controller.forget('s1')
    })
  })

  describe('a write that waits for the pane', () => {
    it('tries its paste again only once the answer that came between two tries lets go', async () => {
      vi.useFakeTimers()
      const tries: Array<boolean | TerminalActionResult> = [{ state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED }, true]
      const r = rig('claude', { inject: vi.fn(async () => tries.shift()!) })
      r.controller.setTurnOpen('s1', true)
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(1)
      expect(r.pastes()).toBe(1)
      const release = r.answer()
      expect(release).not.toBeNull()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(r.pastes()).toBe(1)
      release!()
      await vi.advanceTimersByTimeAsync(1)
      expect(r.pastes()).toBe(2)
      expect(r.said).toEqual(['became sent'])
      r.controller.forget('s1')
    })

    it('types nothing once the daemon stops while it waits, and is answered', async () => {
      vi.useFakeTimers()
      const checked = deferred<boolean>()
      let checks = 0
      const r = rig('claude', { validateRuntime: async () => ++checks === 2 ? checked.promise : true })
      r.controller.setTurnOpen('s1', true)
      r.send('first')
      r.send('second')
      await vi.advanceTimersByTimeAsync(1)
      const release = r.answer()!
      checked.resolve(true)
      await vi.advanceTimersByTimeAsync(1)
      const answered = r.controller.answerWaiting()
      release()
      await vi.advanceTimersByTimeAsync(10_000)
      await answered
      expect(r.pastes()).toBe(1)
    })

    it('is let go when the agent is forgotten while it waits', async () => {
      vi.useFakeTimers()
      const checked = deferred<boolean>()
      let checks = 0
      const r = rig('claude', { validateRuntime: async () => ++checks === 2 ? checked.promise : true })
      r.controller.setTurnOpen('s1', true)
      r.send('first')
      r.send('second')
      await vi.advanceTimersByTimeAsync(1)
      const release = r.answer()!
      checked.resolve(true)
      await vi.advanceTimersByTimeAsync(1)
      r.controller.forget('s1')
      await vi.advanceTimersByTimeAsync(1)
      release()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(r.pastes()).toBe(1)
      expect(r.said).toEqual(['became sent', 'ambiguous', 'agent_gone'])
    })
  })

  // From an idle pane: typed, its turn not seen yet, the check after its paste may press its Enter again.
  describe.each(PROCESS_ENGINES)('%s, a message awaiting its turn from an idle pane', (engine) => {
    const run = async (hold: boolean) => {
      vi.useFakeTimers()
      const r = rig(engine, { capture: async () => claudeBox('look at the logs') })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(1)
      if (hold) {
        const release = r.answer()
        expect(release).not.toBeNull()
        // An answer's keys take a moment; OpenClaw's pane wait counts from the paste.
        await vi.advanceTimersByTimeAsync(5_000)
        expect(r.enters()).toBe(0)
        release!()
      }
      await vi.advanceTimersByTimeAsync(120_000)
      const seen = { enters: r.enters(), said: r.said, errors: r.onError.mock.calls.length }
      r.controller.forget('s1')
      return seen
    }

    it('presses nothing while an answer holds the pane, and goes on after as it would have', async () => {
      const free = await run(false)
      expect(await run(true)).toEqual(free)
    })
  })

  // An engine that pressed its Enter again unread now reads its screen right before the key.
  describe.each(['opencode', 'kilo', 'pi', 'hermes', 'muse', 'amp', 'grok', 'copilot'] as const)('%s, the check right before its Enter', (engine) => {
    it('presses no Enter on a question asked there, and the message is taken', async () => {
      vi.useFakeTimers()
      const r = rig(engine, { readScreen: async () => ({ ...uncapturedScreen(), messageHold: 'permission_open' }) })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(r.enters()).toBe(0)
      expect(r.said).toEqual(['taken'])
      r.controller.forget('s1')
    })

    it('presses no Enter on a screen it could not read, and says so once it has looked enough', async () => {
      vi.useFakeTimers()
      const r = rig(engine, { capture: async () => null })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(r.enters()).toBe(0)
      expect(r.said.at(-1)).not.toBe('taken')
      expect(r.onError).toHaveBeenCalled()
      r.controller.forget('s1')
    })
  })

  it('reads and presses nothing while the next message is being written, and looks again after', async () => {
    vi.useFakeTimers()
    const paste = deferred<boolean>()
    let pastes = 0, captures = 0
    const r = rig('claude', { inject: vi.fn(async () => ++pastes === 2 ? paste.promise : true),
      capture: async () => { captures++; return claudeBox('look at the logs') } })
    r.send('look at the logs')
    await vi.advanceTimersByTimeAsync(1)
    r.send('and the tests')
    await vi.advanceTimersByTimeAsync(30_000)
    expect([pastes, captures, r.enters()]).toEqual([2, 0, 0])
    paste.resolve(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(captures).toBeGreaterThan(0)
    r.controller.forget('s1')
  })

  describe('the check right before its key', () => {
    it.each(['claude', 'codex', 'commandcode', 'opencode', 'pi', 'openclaw'] as const)('%s: presses no Enter on a question that opens while it looks for the agent', async (engine) => {
      vi.useFakeTimers()
      let open = false, reads = 0, intoQuestion = 0
      const r = rig(engine, {
        capture: async () => claudeBox('look at the logs'),
        readScreen: async (...asked) => { reads++; return open ? { ...uncapturedScreen(), messageHold: 'permission_open' } : readInlineScreen(...asked) },
        validateRuntime: async () => { if (reads > 0) open = true; return true },
        sendKey: vi.fn(async (_target: string, key: string) => { if (key === 'Enter' && open) intoQuestion++; return true }),
      })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(intoQuestion).toBe(0)
      r.controller.forget('s1')
    })

    it('presses no Enter while the next message is being written', async () => {
      vi.useFakeTimers()
      const read = deferred<string>(), paste = deferred<boolean>()
      let captures = 0, pastes = 0, writing = false, during = 0
      const r = rig('claude', {
        capture: async () => ++captures === 1 ? read.promise : claudeBox('look at the logs'),
        inject: vi.fn(async () => { if (++pastes !== 2) return true; writing = true; const done = await paste.promise; writing = false; return done }),
        sendKey: vi.fn(async (_target: string, key: string, allowed?: () => boolean) => { if (key === 'Enter' && writing && allowed?.() !== false) during++; return true }),
      })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(5_000)
      r.send('and the tests')
      await vi.advanceTimersByTimeAsync(1)
      read.resolve(claudeBox('look at the logs'))
      await vi.advanceTimersByTimeAsync(1)
      expect(during).toBe(0)
      paste.resolve(true)
      await vi.advanceTimersByTimeAsync(1)
      r.controller.forget('s1')
    })

    it('starts no second check while one reads, so an answer waits for both', async () => {
      vi.useFakeTimers()
      const first = deferred<string>(), second = deferred<string>()
      let captures = 0
      const r = rig('claude', { capture: async () => { captures++; return captures === 1 ? first.promise : captures === 2 ? second.promise : claudeBox('and the tests') } })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(5_000)
      r.send('and the tests')
      await vi.advanceTimersByTimeAsync(5_000)
      first.resolve(claudeBox(''))
      await vi.advanceTimersByTimeAsync(1)
      const release = r.answer()
      second.resolve(claudeBox('and the tests'))
      await vi.advanceTimersByTimeAsync(1)
      expect(release !== null && r.enters() > 0).toBe(false)
      release?.()
      r.controller.forget('s1')
    })

    // Whatever the screen holds there takes the box's place, and an Enter would go to it: a question drawn over the message's
    // words, a menu, a screen of the engine's own.
    it.each((['claude', 'codex', 'opencode'] as const).flatMap((engine) =>
      (['draft_open', 'auto_mode_open', 'account_open', 'menu_open', 'scrolled_open', 'popup_open'] as const).map((hold) => [engine, hold] as const)))(
      '%s: presses no Enter on %s opened while it looks for the agent, and does not call the message taken', async (engine, hold) => {
        vi.useFakeTimers()
        let checks = 0, open = false, onIt = 0
        const r = rig(engine, {
          capture: async () => claudeBox('look at the logs'),
          submission: { ...inlineSubmission, read: async () => ({ draft: true, composer: true, box: 'own' as const, nativeDraft: 'pending' as const }) },
          validateRuntime: async () => { if (++checks >= 2) open = true; return true },
          readScreen: async () => open ? { ...uncapturedScreen(), messageHold: hold } as ScreenReading : uncapturedScreen(),
          sendKey: vi.fn(async (_target: string, key: string) => { if (key === 'Enter' && open) onIt++; return true }),
        })
        r.send('look at the logs')
        await vi.advanceTimersByTimeAsync(60_000)
        expect(onIt).toBe(0)
        expect(r.said).not.toContain('taken')
        r.controller.forget('s1')
      })

    it.each(['opencode', 'pi'] as const)('%s: looks again when its reader answers nothing once, and is not given up for it', async (engine) => {
      vi.useFakeTimers()
      let reads = 0
      const r = rig(engine, { readScreen: async () => ++reads === 1 ? null : { ...uncapturedScreen(), messageHold: null } })
      r.send('look at the logs')
      await vi.advanceTimersByTimeAsync(7_000)
      expect(r.onError).not.toHaveBeenCalled()
      expect(r.enters()).toBe(1)
      r.controller.forget('s1')
    })
  })

  it.each(['claude', 'codex', 'agy', 'commandcode'] as const)('%s: a write behind an answer types nothing while a Stop\'s key goes in', async (engine) => {
    vi.useFakeTimers()
    const checked = deferred<boolean>(), key = deferred<boolean>()
    let checks = 0, pressing = false, typedUnderKey = 0
    const r = rig(engine, {
      validateRuntime: async () => ++checks === 2 ? checked.promise : true,
      inject: vi.fn(async () => { if (pressing) typedUnderKey++; return true }),
      sendKey: vi.fn(async (_target: string, k: string) => { if (k === 'C-c' || k === 'Escape') { pressing = true; const done = await key.promise; pressing = false; return done } return true }),
    })
    r.controller.setTurnOpen('s1', true)
    r.send('first')
    r.send('second')
    await vi.advanceTimersByTimeAsync(1)
    const release = r.answer()
    checked.resolve(true)
    await vi.advanceTimersByTimeAsync(1)
    void r.controller.cancel('s1')
    await vi.advanceTimersByTimeAsync(200)
    release?.()
    await vi.advanceTimersByTimeAsync(5)
    expect(typedUnderKey).toBe(0)
    key.resolve(true)
    await vi.advanceTimersByTimeAsync(5_000)
    r.controller.forget('s1')
  })

  // Claude Code 2.1.358 draws a permission or a question over a draft in its box, and keys go into the box (#6173): the
  // message's words seen there are not taken, and no Enter of the check falls on them while the dialog stands.
  it.each(['permission', 'question'])('presses nothing on its words under a %s drawn over them, and does not call them taken', async (kind) => {
    vi.useFakeTimers()
    const pane = readFileSync(new URL(`../engines/claude/__fixtures__/draft-${kind}-2.1.358-80x24.txt`, import.meta.url), 'utf8')
    const r = rig('claude', { capture: async () => pane })
    r.send('half a made-up sentence')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(r.enters()).toBe(0)
    // Not known to be sent: the person is told to look at the agent, and its words are kept as left in the box.
    expect(r.said).toEqual(['ambiguous'])
    r.controller.forget('s1')
  })

  it('presses nothing when a permission is drawn over its words between the check\'s two reads, and does not call them taken', async () => {
    vi.useFakeTimers()
    const drawn = readFileSync(new URL('../engines/claude/__fixtures__/draft-permission-2.1.358-80x24.txt', import.meta.url), 'utf8')
    let captures = 0
    const r = rig('claude', { capture: async () => ++captures === 1 ? claudeBox('half a made-up sentence') : drawn })
    r.send('half a made-up sentence')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(captures).toBeGreaterThan(1)
    expect(r.enters()).toBe(0)
    expect(r.said).toEqual(['ambiguous'])
    r.controller.forget('s1')
  })

  it('keeps the answer out while the check reads the screen, and presses its Enter on what it read', async () => {
    vi.useFakeTimers()
    const read = deferred<string>()
    let captures = 0
    const r = rig('claude', { capture: async () => ++captures === 1 ? read.promise : claudeBox('look at the logs') })
    r.send('look at the logs')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(captures).toBe(1)
    expect(r.answer()).toBeNull()
    read.resolve(claudeBox('look at the logs'))
    await vi.advanceTimersByTimeAsync(1)
    expect(r.enters()).toBe(1)
    expect(r.answer()).not.toBeNull()
    r.controller.forget('s1')
  })
})
